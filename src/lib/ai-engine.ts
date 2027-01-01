import "server-only";
import {
  ALL_ADAPTERS,
  adapterById,
  type AdapterResult,
  type ChatMessage,
  type ProviderAdapter,
  type ProviderId,
  type TaskKind,
} from "@/lib/ai-adapters";
import { recordAiUsageEvent } from "@/lib/assistant-analytics";
import {
  classifyHttpStatus,
  decideRetry,
  recordInBackground,
  resolveTaskTimeout,
} from "@/lib/ai-stream";

/** Process-local counters for diagnostics. Reset on cold start. */
const metrics = {
  fallbacks: 0,
  streamedReplies: 0,
  cancelled: 0,
  timeouts: 0,
  lastFirstTokenMs: null as number | null,
};

export function getEngineMetrics(): Readonly<typeof metrics> {
  return { ...metrics };
}

/**
 * NEXTVO central AI engine.
 *
 * Responsibilities: task-based routing, free-only enforcement, bounded retries,
 * fallback across providers, daily/per-task usage limits, and in-memory
 * observability (latency, error counts, provider health).
 *
 * Both NEZUKO and Zenitsu call `runAiTask`. Neither knows which vendor served
 * the request.
 *
 * NOTE ON LIMITS: counters live in module memory. On Vercel each serverless
 * instance has its own, so the limits are a safety rail against runaway loops,
 * not a global quota ledger. Durable cross-instance accounting belongs in
 * Postgres (see `ai_usage_events` in migration 013) and is written on a
 * best-effort basis.
 */

export interface AiRunOptions {
  task: TaskKind;
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  jsonSchema?: { name: string; schema: Record<string, unknown> };
  /** Preferred order. Defaults to the task's routing policy. */
  prefer?: ProviderId[];
  /** Breadcrumb for logs and usage rows. */
  purpose?: string;
  /** Correlates the provider attempts belonging to one customer request. */
  requestId?: string;
  /** Which product surface made the call (analytics). */
  surface?: "storefront" | "admin" | "system";
  /** Which agent made the call (analytics). */
  agent?: "nezuko" | "zenitsu" | "system";
  /** Cancels the run at once: no retry and no failover after this fires. */
  signal?: AbortSignal;
  /** Receives text as it streams. Only providers with `streaming` send it live. */
  onDelta?: (text: string) => void;
}

export interface AiRunResult {
  ok: boolean;
  content: string | null;
  provider: ProviderId | null;
  model: string | null;
  usage: { promptTokens: number; completionTokens: number; totalTokens: number } | null;
  latencyMs: number;
  /** Why nothing worked, or an empty string on success. */
  reason: string;
  /** Every attempt made, in order. Safe to log — no keys. */
  attempts: { provider: ProviderId; model: string; ok: boolean; reason: string; latencyMs: number }[];
  /** Set when a usage limit stopped the call before any provider was tried. */
  limited?: "daily" | "task";
  /** True when the caller cancelled the run. */
  cancelled?: boolean;
  /** True when any text was delivered through onDelta. */
  streamed?: boolean;
}

/* ---------------------------------------------------------------- policies */

/**
 * Routing policy per task.
 *
 * NVIDIA leads on reasoning because Nemotron is the strongest of the free
 * options for grounded catalogue work. Gemini leads on latency for short
 * conversational turns. OpenRouter's free router is the last resort because its
 * daily cap (50 requests below $10 lifetime credit) is the tightest.
 */
const TASK_POLICY: Record<TaskKind, ProviderId[]> = {
  reasoning: ["nvidia", "gemini", "openrouter"],
  chat: ["gemini", "nvidia", "openrouter"],
  fast: ["gemini", "nvidia", "openrouter"],
  compare: ["nvidia", "gemini", "openrouter"],
  "voice-script": ["gemini", "nvidia", "openrouter"],
};

/** Per-task daily ceilings. Conservative: these are free tiers. */
const TASK_DAILY_LIMIT: Record<TaskKind, number> = {
  reasoning: 400,
  chat: 1200,
  fast: 1200,
  compare: 300,
  "voice-script": 400,
};

const GLOBAL_DAILY_LIMIT = Number(process.env.AI_DAILY_REQUEST_LIMIT ?? 2000);

const MAX_ATTEMPTS_PER_PROVIDER = 2;

/* ----------------------------------------------------------- usage counters */

interface Counter {
  day: string;
  total: number;
  byTask: Record<string, number>;
}

const counters: Counter = { day: "", total: 0, byTask: {} };

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function rollCounterIfNeeded(): Counter {
  const day = today();
  if (counters.day !== day) {
    counters.day = day;
    counters.total = 0;
    counters.byTask = {};
  }
  return counters;
}

export function getUsageSnapshot(): {
  day: string;
  total: number;
  globalLimit: number;
  byTask: Record<string, { used: number; limit: number }>;
} {
  const counter = rollCounterIfNeeded();
  return {
    day: counter.day,
    total: counter.total,
    globalLimit: GLOBAL_DAILY_LIMIT,
    byTask: Object.fromEntries(
      Object.entries(TASK_DAILY_LIMIT).map(([task, limit]) => [
        task,
        { used: counter.byTask[task] ?? 0, limit },
      ]),
    ),
  };
}

/** Test seam: reset counters between cases. */
export function resetUsageCounters(): void {
  counters.day = "";
  counters.total = 0;
  counters.byTask = {};
}

function checkLimits(task: TaskKind): "daily" | "task" | null {
  const counter = rollCounterIfNeeded();
  if (counter.total >= GLOBAL_DAILY_LIMIT) return "daily";
  if ((counter.byTask[task] ?? 0) >= TASK_DAILY_LIMIT[task]) return "task";
  return null;
}

function recordUsage(task: TaskKind): void {
  const counter = rollCounterIfNeeded();
  counter.total += 1;
  counter.byTask[task] = (counter.byTask[task] ?? 0) + 1;
}

/* ------------------------------------------------------------- health state */

interface HealthEntry {
  consecutiveFailures: number;
  lastError: string;
  lastFailureAt: number | null;
  lastSuccessAt: number | null;
  requests: number;
  errors: number;
  totalLatencyMs: number;
}

const health = new Map<ProviderId, HealthEntry>();

function healthOf(id: ProviderId): HealthEntry {
  let entry = health.get(id);
  if (!entry) {
    entry = {
      consecutiveFailures: 0,
      lastError: "",
      lastFailureAt: null,
      lastSuccessAt: null,
      requests: 0,
      errors: 0,
      totalLatencyMs: 0,
    };
    health.set(id, entry);
  }
  return entry;
}

/** A provider that has failed this many times in a row is skipped briefly. */
const CIRCUIT_THRESHOLD = 4;
const CIRCUIT_COOLDOWN_MS = 60_000;

function isCircuitOpen(id: ProviderId): boolean {
  const entry = healthOf(id);
  if (entry.consecutiveFailures < CIRCUIT_THRESHOLD) return false;
  return entry.lastFailureAt !== null && Date.now() - entry.lastFailureAt < CIRCUIT_COOLDOWN_MS;
}

export function resetHealth(): void {
  health.clear();
}

export interface ProviderHealthView {
  id: ProviderId;
  label: string;
  streaming: boolean;
  configured: boolean;
  paid: boolean;
  keyFingerprint: string | null;
  models: Record<string, string>;
  requests: number;
  errors: number;
  errorRate: number;
  avgLatencyMs: number;
  lastError: string;
  circuitOpen: boolean;
}

export function getProviderHealth(): ProviderHealthView[] {
  return ALL_ADAPTERS.map((adapter) => {
    const entry = healthOf(adapter.id);
    return {
      id: adapter.id,
      label: adapter.label,
      streaming: adapter.streaming,
      configured: adapter.isConfigured(),
      paid: adapter.paid,
      keyFingerprint: adapter.fingerprint(),
      models: Object.fromEntries(
        Object.entries(adapter.models).filter((pair): pair is [string, string] => Boolean(pair[1])),
      ),
      requests: entry.requests,
      errors: entry.errors,
      errorRate: entry.requests ? Math.round((entry.errors / entry.requests) * 100) / 100 : 0,
      avgLatencyMs: entry.requests ? Math.round(entry.totalLatencyMs / entry.requests) : 0,
      lastError: entry.lastError,
      circuitOpen: isCircuitOpen(adapter.id),
    };
  });
}

/* -------------------------------------------------------------- the router */

function orderProviders(task: TaskKind, prefer?: ProviderId[]): ProviderAdapter[] {
  const desired = prefer?.length ? prefer : TASK_POLICY[task];
  const ordered = desired
    .map((id) => adapterById(id))
    .filter((adapter): adapter is ProviderAdapter => Boolean(adapter));

  // Anything configured but not named in the policy is appended as a final
  // fallback rather than silently ignored.
  for (const adapter of ALL_ADAPTERS) {
    if (!ordered.some((candidate) => candidate.id === adapter.id)) ordered.push(adapter);
  }
  return ordered;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Run one AI task.
 *
 * Free-only guarantee: an adapter is skipped when `adapter.paid` is true, no
 * matter what the policy says. Paid fallback therefore cannot happen by
 * configuration accident.
 */
export async function runAiTask(options: AiRunOptions): Promise<AiRunResult> {
  const attempts: AiRunResult["attempts"] = [];
  const startedAll = Date.now();
  const budgetMs = resolveTaskTimeout(options.task, options.timeoutMs);

  const limit = checkLimits(options.task);
  if (limit) {
    return {
      ok: false,
      content: null,
      provider: null,
      model: null,
      usage: null,
      latencyMs: 0,
      reason:
        limit === "daily"
          ? "The assistant has reached today's free usage limit. Please try again tomorrow."
          : `The assistant has reached today's limit for this kind of request.`,
      attempts,
      limited: limit,
    };
  }

  const cancelledResult = (streamed: boolean): AiRunResult => {
    metrics.cancelled += 1;
    return {
      ok: false,
      content: null,
      provider: null,
      model: null,
      usage: null,
      latencyMs: Date.now() - startedAll,
      reason: "Cancelled.",
      attempts,
      cancelled: true,
      streamed,
    };
  };
  if (options.signal?.aborted) return cancelledResult(false);

  const candidates = orderProviders(options.task, options.prefer);

  // Text reaches the caller as it arrives. Once any text has gone out we never
  // retry or fail over: a second provider would repeat the answer from the top.
  let streamedAny = false;
  let firstTokenAt: number | null = null;
  const emit = options.onDelta
    ? (text: string) => {
        if (!text) return;
        if (!streamedAny) {
          streamedAny = true;
          firstTokenAt = Date.now() - startedAll;
          metrics.lastFirstTokenMs = firstTokenAt;
        }
        options.onDelta?.(text);
      }
    : undefined;

  let realCalls = 0;
  let stop: "none" | "cancelled" | "stream-broken" = "none";

  providers: for (const [index, adapter] of candidates.entries()) {
    if (adapter.paid) {
      attempts.push({
        provider: adapter.id,
        model: "(blocked)",
        ok: false,
        reason: "skipped — marked paid under the free-only policy",
        latencyMs: 0,
      });
      continue;
    }
    if (!adapter.isConfigured()) {
      attempts.push({
        provider: adapter.id,
        model: "(unconfigured)",
        ok: false,
        reason: "skipped — no API key in this deployment",
        latencyMs: 0,
      });
      continue;
    }
    if (isCircuitOpen(adapter.id)) {
      attempts.push({
        provider: adapter.id,
        model: "(circuit open)",
        ok: false,
        reason: "skipped — recent repeated failures",
        latencyMs: 0,
      });
      continue;
    }

    const model = adapter.models[options.task] ?? adapter.models.chat;
    if (!model) {
      attempts.push({
        provider: adapter.id,
        model: "(no model)",
        ok: false,
        reason: `skipped — no model mapped for task "${options.task}"`,
        latencyMs: 0,
      });
      continue;
    }

    // Fail over quickly: a provider that has a configured successor only gets
    // part of the remaining budget, so one hung provider cannot use it all.
    const laterAvailable = candidates
      .slice(index + 1)
      .some((candidate) => !candidate.paid && candidate.isConfigured());

    const entry = healthOf(adapter.id);
    for (let attempt = 1; attempt <= MAX_ATTEMPTS_PER_PROVIDER; attempt += 1) {
      if (options.signal?.aborted) {
        stop = "cancelled";
        break providers;
      }
      if (attempt === 1 && realCalls > 0) metrics.fallbacks += 1;

      // Each attempt gets what is left of the budget. When a successor exists,
      // this provider may use only part of it, so a hung provider cannot starve
      // failover.
      const remaining = budgetMs - (Date.now() - startedAll);
      const attemptTimeout = Math.max(1_000, Math.round(laterAvailable ? remaining * 0.65 : remaining));

      entry.requests += 1;
      recordUsage(options.task);
      realCalls += 1;

      const result: AdapterResult = await adapter.call({
        messages: options.messages,
        model,
        temperature: options.temperature,
        maxTokens: options.maxTokens,
        timeoutMs: attemptTimeout,
        jsonSchema: options.jsonSchema,
        signal: options.signal,
        onDelta: emit && adapter.streaming ? emit : undefined,
      });
      attempts.push({
        provider: adapter.id,
        model: result.ok ? result.model : model,
        ok: result.ok,
        reason: result.ok ? "ok" : result.reason,
        latencyMs: result.latencyMs,
      });

      // Off the critical path: the reply never waits on analytics, and any
      // failure is counted rather than becoming an unhandled rejection.
      recordInBackground(() =>
        recordAiUsageEvent({
          surface: options.surface ?? "storefront",
          agent: options.agent ?? "nezuko",
          task: options.task,
          provider: adapter.id,
          model: result.ok ? result.model : model,
          ok: result.ok,
          statusCode: result.ok ? null : result.status,
          reason: result.ok ? "" : result.reason,
          latencyMs: result.latencyMs,
          promptTokens: result.ok ? (result.usage?.promptTokens ?? null) : null,
          completionTokens: result.ok ? (result.usage?.completionTokens ?? null) : null,
          totalTokens: result.ok ? (result.usage?.totalTokens ?? null) : null,
          requestId: options.requestId ?? null,
        }),
      );

      // The caller gave up while the provider was answering: do not report a
      // reply as delivered, and do not persist it.
      if (options.signal?.aborted) {
        stop = "cancelled";
        break providers;
      }

      if (result.ok) {
        // Nothing streamed (no streaming, or the provider answered with plain
        // JSON): deliver the whole reply once so the customer still sees it.
        if (emit && !streamedAny) emit(result.content);
        entry.consecutiveFailures = 0;
        entry.lastSuccessAt = Date.now();
        entry.totalLatencyMs += result.latencyMs;
        if (streamedAny) metrics.streamedReplies += 1;
        return {
          ok: true,
          content: result.content,
          provider: adapter.id,
          model: result.model,
          usage: result.usage,
          latencyMs: Date.now() - startedAll,
          reason: "",
          attempts,
          streamed: streamedAny,
        };
      }

      if (options.signal?.aborted || result.reason === "cancelled by caller") {
        stop = "cancelled";
        break providers;
      }

      entry.errors += 1;
      entry.consecutiveFailures += 1;
      entry.lastError = result.reason;
      entry.lastFailureAt = Date.now();
      if (result.reason.startsWith("timed out")) metrics.timeouts += 1;

      if (streamedAny) {
        stop = "stream-broken";
        break providers;
      }

      // Retry only transient failures, once, within budget. Permanent errors
      // (401, 403, 404) go straight to the next provider.
      const decision = decideRetry({
        kind: result.retryable ? classifyHttpStatus(result.status ?? 0) : "bad_request",
        attempt,
        maxAttempts: MAX_ATTEMPTS_PER_PROVIDER,
        retryAfterMs: result.retryAfterMs ?? null,
        remainingBudgetMs: budgetMs - (Date.now() - startedAll),
      });
      if (!decision.retry) break;
      await sleep(decision.waitMs);
    }
  }

  if (stop === "cancelled") return cancelledResult(streamedAny);

  return {
    ok: false,
    content: null,
    provider: null,
    model: null,
    usage: null,
    latencyMs: Date.now() - startedAll,
    reason:
      stop === "stream-broken"
        ? "NEZUKO's reply was interrupted. Please try again, or order on WhatsApp."
        : "NEZUKO is temporarily unavailable — no free AI provider could answer. Please try again shortly, or order on WhatsApp.",
    attempts,
    streamed: streamedAny,
  };
}

/**
 * The provider and model that a chat request would use right now: the first
 * eligible adapter in routing order. Free-only and circuit state are applied.
 */
export function describeActiveRoute(task: TaskKind = "chat"): {
  provider: ProviderId | null;
  model: string | null;
  streaming: boolean;
} {
  for (const adapter of orderProviders(task)) {
    if (adapter.paid || !adapter.isConfigured() || isCircuitOpen(adapter.id)) continue;
    const model = adapter.models[task] ?? adapter.models.chat;
    if (model) return { provider: adapter.id, model, streaming: adapter.streaming };
  }
  return { provider: null, model: null, streaming: false };
}

export function isAssistantModelConfigured(): boolean {
  return ALL_ADAPTERS.some((adapter) => !adapter.paid && adapter.isConfigured());
}

/** Human-readable summary for the health endpoint. */
export function describeEngine(): {
  configured: boolean;
  freeOnly: boolean;
  providers: ProviderHealthView[];
  usage: ReturnType<typeof getUsageSnapshot>;
  metrics: ReturnType<typeof getEngineMetrics>;
  activeRoute: ReturnType<typeof describeActiveRoute>;
} {
  return {
    configured: isAssistantModelConfigured(),
    freeOnly: process.env.AI_ALLOW_PAID !== "true",
    providers: getProviderHealth(),
    usage: getUsageSnapshot(),
    metrics: getEngineMetrics(),
    activeRoute: describeActiveRoute("chat"),
  };
}

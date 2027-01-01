import "server-only";
import {
  ALL_ADAPTERS,
  adapterById,
  type AdapterRequest,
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

  for (const adapter of orderProviders(options.task, options.prefer)) {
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

    const request: AdapterRequest = {
      messages: options.messages,
      model,
      temperature: options.temperature,
      maxTokens: options.maxTokens,
      timeoutMs: budgetMs,
      jsonSchema: options.jsonSchema,
    };

    const entry = healthOf(adapter.id);

    for (let attempt = 1; attempt <= MAX_ATTEMPTS_PER_PROVIDER; attempt += 1) {
      entry.requests += 1;
      recordUsage(options.task);

      const result: AdapterResult = await adapter.call(request);
      attempts.push({
        provider: adapter.id,
        model: result.ok ? result.model : model,
        ok: result.ok,
        reason: result.ok ? "ok" : result.reason,
        latencyMs: result.latencyMs,
      });

      // Durable usage row per real provider attempt (migration 013). Written
      // best-effort: a logging failure must never stop NEZUKO from answering.
      // Off the critical path: the reply never waits on analytics, and any
      // failure is counted rather than becoming an unhandled rejection.
      recordInBackground(() => recordAiUsageEvent({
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
      }));

      if (result.ok) {
        entry.consecutiveFailures = 0;
        entry.lastSuccessAt = Date.now();
        entry.totalLatencyMs += result.latencyMs;
        return {
          ok: true,
          content: result.content,
          provider: adapter.id,
          model: result.model,
          usage: result.usage,
          latencyMs: Date.now() - startedAll,
          reason: "",
          attempts,
        };
      }

      entry.errors += 1;
      entry.consecutiveFailures += 1;
      entry.lastError = result.reason;
      entry.lastFailureAt = Date.now();

      // Only retry when the provider said the failure was transient, and only
      // once more. A 401 or 404 will never succeed on retry.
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

  return {
    ok: false,
    content: null,
    provider: null,
    model: null,
    usage: null,
    latencyMs: Date.now() - startedAll,
    reason:
      "NEZUKO is temporarily unavailable — no free AI provider could answer. Please try again shortly, or order on WhatsApp.",
    attempts,
  };
}

/** True when at least one free, configured provider exists. */
export function isAssistantModelConfigured(): boolean {
  return ALL_ADAPTERS.some((adapter) => !adapter.paid && adapter.isConfigured());
}

/** Human-readable summary for the health endpoint. */
export function describeEngine(): {
  configured: boolean;
  freeOnly: boolean;
  providers: ProviderHealthView[];
  usage: ReturnType<typeof getUsageSnapshot>;
} {
  return {
    configured: isAssistantModelConfigured(),
    freeOnly: process.env.AI_ALLOW_PAID !== "true",
    providers: getProviderHealth(),
    usage: getUsageSnapshot(),
  };
}

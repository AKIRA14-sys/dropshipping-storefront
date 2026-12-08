-- 013_nezuko_voice_and_usage.sql
--
-- Adds what NEZUKO's voice session and the shared AI engine need to persist:
--   * AI usage events, so provider spend and failures are auditable
--   * voice session metadata, so invitations and calls can be measured
--   * customer AI preferences, so voice can be turned off per customer
--
-- Non-destructive: only CREATE IF NOT EXISTS and additive ALTERs.
-- Idempotent: safe to re-run.
--
-- NOT APPLIED. Review and run manually.

begin;

-- ---------------------------------------------------------------------------
-- 1. Usage events
-- ---------------------------------------------------------------------------
-- One row per provider attempt. Deliberately stores no prompt or completion
-- text: the question is what the provider was asked and how much it cost, not
-- what the customer said.
create table if not exists public.ai_usage_events (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  -- Which surface made the call. Storefront and admin share this table.
  surface text not null default 'storefront' check (surface in ('storefront', 'admin', 'system')),
  agent text not null default 'nezuko' check (agent in ('nezuko', 'zenitsu', 'system')),
  task text not null check (length(btrim(task)) between 1 and 40),
  provider text not null check (length(btrim(provider)) between 1 and 40),
  model text not null default '',
  ok boolean not null default false,
  status_code integer,
  -- Key-free failure reason, same text the router logs.
  reason text not null default '',
  latency_ms integer,
  prompt_tokens integer check (prompt_tokens is null or prompt_tokens >= 0),
  completion_tokens integer check (completion_tokens is null or completion_tokens >= 0),
  total_tokens integer check (total_tokens is null or total_tokens >= 0),
  -- Correlates the attempts belonging to one customer request.
  request_id uuid,
  -- Never store message bodies here. This column exists only so abuse can be
  -- investigated without retaining what was actually said.
  flagged_abuse boolean not null default false
);

create index if not exists ai_usage_events_created_idx on public.ai_usage_events (created_at desc);
create index if not exists ai_usage_events_day_idx on public.ai_usage_events (date_trunc('day', created_at));
create index if not exists ai_usage_events_provider_idx on public.ai_usage_events (provider, created_at desc);
create index if not exists ai_usage_events_failures_idx on public.ai_usage_events (ok, created_at desc) where ok = false;

alter table public.ai_usage_events enable row level security;

-- Staff read only, via service_role. Never exposed to the storefront client.
drop policy if exists "Service role manages AI usage" on public.ai_usage_events;
create policy "Service role manages AI usage" on public.ai_usage_events
  for all to service_role using (true) with check (true);

revoke all on public.ai_usage_events from anon, authenticated;
grant all on public.ai_usage_events to service_role;

-- Aggregates for a dashboard. SECURITY DEFINER so an admin server call can read
-- it without granting table access, and restricted to service_role below.
create or replace function public.get_ai_usage_summary(p_days integer default 7)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with window_rows as (
    select *
    from public.ai_usage_events
    where created_at >= now() - make_interval(days => greatest(coalesce(p_days, 7), 1))
  )
  select jsonb_build_object(
    'days', greatest(coalesce(p_days, 7), 1),
    'total_requests', (select count(*) from window_rows),
    'failed_requests', (select count(*) from window_rows where ok = false),
    'total_tokens', (select coalesce(sum(total_tokens), 0) from window_rows),
    'avg_latency_ms', (select coalesce(round(avg(latency_ms)), 0) from window_rows where ok = true),
    'by_provider', coalesce((
      select jsonb_object_agg(provider, counts)
      from (
        select
          provider,
          jsonb_build_object(
            'requests', count(*),
            'failures', count(*) filter (where ok = false),
            'avg_latency_ms', coalesce(round(avg(latency_ms) filter (where ok = true)), 0),
            'tokens', coalesce(sum(total_tokens), 0)
          ) as counts
        from window_rows
        group by provider
      ) grouped
    ), '{}'::jsonb),
    'by_task', coalesce((
      select jsonb_object_agg(task, count(*))
      from window_rows
      group by task
    ), '{}'::jsonb)
  );
$$;

revoke all on function public.get_ai_usage_summary(integer) from anon, authenticated;
grant execute on function public.get_ai_usage_summary(integer) to service_role;

-- ---------------------------------------------------------------------------
-- 2. Voice sessions
-- ---------------------------------------------------------------------------
-- Metadata only. No audio is stored, and no transcript is stored here.
create table if not exists public.ai_voice_sessions (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Optional link to the assistant profile this device belongs to.
  profile_id uuid references public.ai_customer_profiles(id) on delete set null,
  user_id uuid references auth.users(id) on delete set null,
  -- Hashed device token: never store the raw token alongside call history.
  device_token_hash text,
  agent text not null default 'nezuko' check (agent in ('nezuko', 'zenitsu')),
  state text not null default 'offered'
    check (state in ('offered', 'declined', 'ignored', 'answered', 'ended', 'failed')),
  offered_at timestamptz not null default now(),
  answered_at timestamptz,
  ended_at timestamptz,
  -- Seconds between answering and ending.
  duration_seconds integer check (duration_seconds is null or duration_seconds >= 0),
  -- What went wrong, if anything. Key-free.
  failure_reason text not null default '',
  -- Percentages, mirroring the analytics the owner asked for.
  speech_to_text_provider text not null default 'browser',
  tts_provider text not null default 'fish-audio',
  tts_model text not null default '',
  yes_count integer not null default 0,
  no_count integer not null default 0,
  -- Explicit consent is required before any recording is retained. Default is
  -- false and the storefront never uploads audio.
  recording_consented boolean not null default false,
  check (ended_at is null or answered_at is null or ended_at >= answered_at)
);

create index if not exists ai_voice_sessions_created_idx on public.ai_voice_sessions (created_at desc);
create index if not exists ai_voice_sessions_state_idx on public.ai_voice_sessions (state, created_at desc);
create index if not exists ai_voice_sessions_profile_idx on public.ai_voice_sessions (profile_id, created_at desc);

drop trigger if exists ai_voice_sessions_updated_at on public.ai_voice_sessions;
create trigger ai_voice_sessions_updated_at
  before update on public.ai_voice_sessions
  for each row execute function public.set_updated_at();

alter table public.ai_voice_sessions enable row level security;

drop policy if exists "Service role manages voice sessions" on public.ai_voice_sessions;
create policy "Service role manages voice sessions" on public.ai_voice_sessions
  for all to service_role using (true) with check (true);

revoke all on public.ai_voice_sessions from anon, authenticated;
grant all on public.ai_voice_sessions to service_role;

-- ---------------------------------------------------------------------------
-- 3. Per-customer AI communication preferences
-- ---------------------------------------------------------------------------
-- The customer owns these. They can be read and cleared from the storefront,
-- which is why anon/authenticated get no direct access and the API mediates.
alter table public.ai_customer_profiles
  add column if not exists voice_calls_enabled boolean not null default true,
  add column if not exists call_invite_declined_at timestamptz,
  add column if not exists ai_consent_granted_at timestamptz,
  add column if not exists ai_consent_version text not null default '';

comment on column public.ai_customer_profiles.voice_calls_enabled is
  'Customer may switch off voice invitations entirely. The storefront must respect this before showing the incoming-call panel.';
comment on column public.ai_customer_profiles.ai_consent_granted_at is
  'When the customer agreed to preference storage. Null means do not persist inferred preferences.';

-- ---------------------------------------------------------------------------
-- 4. Retention helper
-- ---------------------------------------------------------------------------
-- Bounded retention keeps the table small and honours "do not keep data longer
-- than needed". Call manually or from a scheduled job; never automatic here.
create or replace function public.prune_ai_usage_events(p_keep_days integer default 90)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_deleted integer;
begin
  if p_keep_days is null or p_keep_days < 1 then
    raise exception 'p_keep_days must be at least 1' using errcode = '22023';
  end if;
  delete from public.ai_usage_events
  where created_at < now() - make_interval(days => p_keep_days);
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

revoke all on function public.prune_ai_usage_events(integer) from anon, authenticated;
grant execute on function public.prune_ai_usage_events(integer) to service_role;

commit;

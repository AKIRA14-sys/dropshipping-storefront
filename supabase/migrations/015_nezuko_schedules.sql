-- 015_nezuko_schedules.sql
-- PART 12 — NEZUKO customer schedules (reminders, follow-ups, scheduled
-- conversations, browser-call invitations and *scheduling* of outgoing
-- telephone calls) and PART 13 outbound-call records.
--
-- STATUS: PROPOSED — NOT APPLIED. Like migration 014, this file is prepared
-- for the database owner to review and apply by hand:
--     psql "$SUPABASE_DB_URL" -f supabase/migrations/015_nezuko_schedules.sql
-- Nothing in the app auto-applies it. The API degrades gracefully when the
-- table does not exist yet (schedules report "schema_unavailable").
--
-- Depends on 011 (ai_customer_profiles). If 011 is not applied yet, apply it
-- first — never re-run 011/013 blindly; check the migration history.

create table if not exists public.nezuko_schedules (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.ai_customer_profiles (id) on delete cascade,
  kind text not null check (
    kind in (
      'shopping_reminder',
      'product_follow_up',
      'scheduled_conversation',
      'call_invitation',
      'outgoing_call'
    )
  ),
  title text not null check (char_length(title) between 1 and 120),
  notes text not null default '',
  runs_at timestamptz not null,
  timezone text not null default 'Africa/Lagos',
  repeat text not null default 'none' check (repeat in ('none', 'daily', 'weekly', 'monthly')),
  end_at timestamptz,
  consent_voice boolean not null default false,
  consent_browser_call boolean not null default false,
  consent_outgoing_call boolean not null default false,
  quiet_hours_start text,
  quiet_hours_end text,
  status text not null default 'scheduled' check (
    status in ('scheduled', 'upcoming', 'processing', 'completed', 'failed', 'cancelled')
  ),
  attempts integer not null default 0,
  last_run_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint nezuko_schedules_end_after_start check (end_at is null or end_at > runs_at),
  constraint nezuko_schedules_quiet_format check (
    (quiet_hours_start is null or quiet_hours_start ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
    and (quiet_hours_end is null or quiet_hours_end ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
  )
);

create index if not exists nezuko_schedules_due_idx
  on public.nezuko_schedules (status, runs_at);
create index if not exists nezuko_schedules_profile_idx
  on public.nezuko_schedules (profile_id, created_at desc);

-- Outgoing telephone call attempts (Part 13). Provider statuses are copied
-- verbatim as they are confirmed; nothing here is ever simulated. Rows are
-- written only when a real telephony provider is configured.
create table if not exists public.nezuko_outgoing_calls (
  id uuid primary key default gen_random_uuid(),
  schedule_id uuid references public.nezuko_schedules (id) on delete set null,
  profile_id uuid not null references public.ai_customer_profiles (id) on delete cascade,
  recipient_name text not null,
  recipient_number text not null,
  purpose text not null default '',
  status text not null default 'scheduled' check (
    status in (
      'scheduled', 'ready', 'initiating', 'ringing', 'answered',
      'completed', 'no_answer', 'busy', 'failed', 'cancelled'
    )
  ),
  provider_call_sid text,
  provider_status_raw text,
  verified_at timestamptz,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists nezuko_outgoing_calls_profile_idx
  on public.nezuko_outgoing_calls (profile_id, created_at desc);

-- Schedule-executed reminders land in the existing in-app message inbox
-- (011's ai_customer_messages). Extend its kind check for the new kinds.
alter table public.ai_customer_messages
  drop constraint if exists ai_customer_messages_kind_check;
alter table public.ai_customer_messages
  add constraint ai_customer_messages_kind_check
  check (kind in (
    'birthday', 'restock', 'price_drop', 'win_back', 'promo',
    'shopping_reminder', 'product_follow_up', 'scheduled_conversation'
  ));

-- RLS: schedules are managed exclusively through the storefront API using the
-- service-role key (which bypasses RLS after checking profile ownership).
-- Customers never read or write these tables directly.
alter table public.nezuko_schedules enable row level security;
alter table public.nezuko_outgoing_calls enable row level security;

drop policy if exists nezuko_schedules_service on public.nezuko_schedules;
create policy nezuko_schedules_service on public.nezuko_schedules
  for all to service_role using (true) with check (true);

drop policy if exists nezuko_outgoing_calls_service on public.nezuko_outgoing_calls;
create policy nezuko_outgoing_calls_service on public.nezuko_outgoing_calls
  for all to service_role using (true) with check (true);

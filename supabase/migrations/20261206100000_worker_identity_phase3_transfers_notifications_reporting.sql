-- =============================================================================
-- Phase 3 Worker Identity: Cross-Project Transfers, Notifications, Attendance #75,
-- Recruitment Count ("Tuyen moi") Unification & Directory Deep-Link RPCs
--
-- Scope (strictly additive, single transaction):
--   1. Schema extensions:
--      - direct_entries: intake_confirmation_status, intake_confirmed_at,
--        transfer_source_entry_id, transfer_activation_pending + partial indexes
--      - direct_entry_entry_version_guard: narrow app.worker_identity_transfer_sync
--        exemption so transfer metadata updates do not corrupt OCC version
--      - worker_identity_review_holds: support AMBIGUOUS_MULTI_SOURCE_TRANSFER
--        (with worker_id, target_entry_id) without blocking existing worker_profiles
--      - worker_identity_transfer_notifications (FORCE RLS, 0 policies, 0 grants)
--   2. Transfer state machine, worker_account_entry_links auto-continuity,
--      future-start activation, multi-source A/B/C hold, auto-confirm on A -> OFF
--      or void/delete, PM reassignment notification re-sync, and updated
--      worker_identity_attach_project (identical signature + additive JSON fields)
--   3. Attendance #75 mid-shift transfer priority in
--      worker_attendance__internal_detect_mid_shift_project_change
--   4. Recruitment count ("Tuyen moi") gating (CONFIRMED + effective date) across
--      the 5 SQL reporting paths while leaving headcount/attendance/payroll unfiltered
--   5. Additive directory fields in direct_entry_list_workers_search +
--      6 new service_role worker_identity_* RPCs
--   6. Part D: Owner alignment and fail-closed RLS / SECURITY DEFINER / ACL postcheck
-- =============================================================================

begin;

-- ---------------------------------------------------------------------------
-- 1. Schema Extensions
-- ---------------------------------------------------------------------------

-- 1a. Additive transfer confirmation columns on public.direct_entries
alter table public.direct_entries
  add column if not exists intake_confirmation_status text not null default 'CONFIRMED',
  add column if not exists intake_confirmed_at timestamptz null,
  add column if not exists transfer_source_entry_id uuid null
    references public.direct_entries(entry_id) on delete restrict,
  add column if not exists transfer_activation_pending boolean not null default false;

do $add_direct_entries_transfer_constraints$
begin
  if not exists (
    select 1
      from pg_catalog.pg_constraint c
     where c.conrelid = 'public.direct_entries'::pg_catalog.regclass
       and c.conname = 'direct_entries_intake_confirmation_status_chk'
  ) then
    alter table public.direct_entries
      add constraint direct_entries_intake_confirmation_status_chk
      check (intake_confirmation_status in ('CONFIRMED', 'PENDING'));
  end if;

  if not exists (
    select 1
      from pg_catalog.pg_constraint c
     where c.conrelid = 'public.direct_entries'::pg_catalog.regclass
       and c.conname = 'direct_entries_transfer_source_not_self_chk'
  ) then
    alter table public.direct_entries
      add constraint direct_entries_transfer_source_not_self_chk
      check (transfer_source_entry_id is null or transfer_source_entry_id <> entry_id);
  end if;
end
$add_direct_entries_transfer_constraints$;

create index if not exists direct_entries_pending_transfer_source_idx
  on public.direct_entries (transfer_source_entry_id)
  where intake_confirmation_status = 'PENDING'
    and voided_at is null
    and deleted_at is null;

create index if not exists direct_entries_transfer_activation_due_idx
  on public.direct_entries (first_work_date)
  where transfer_activation_pending = true
    and voided_at is null
    and deleted_at is null;

create index if not exists direct_entries_worker_intake_conf_idx
  on public.direct_entries (worker_id, intake_confirmation_status)
  where voided_at is null
    and deleted_at is null;

-- 1b. Update direct_entry_entry_version_guard() with tightly scoped transfer-sync exemption
create or replace function public.direct_entry_entry_version_guard()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $function$
declare
  v_is_vendor_backfill boolean := false;
  v_is_worker_identity_link boolean := false;
  v_is_transfer_sync boolean := false;
begin
  v_is_vendor_backfill :=
    old.provider_type = 'vendor'
    and old.vendor_id is null
    and new.vendor_id is not null
    and new.vendor_id <> '__system_vendor__'
    and new.version = old.version
    and new.entry_id is not distinct from old.entry_id
    and new.submission_id is not distinct from old.submission_id
    and new.candidate_id is not distinct from old.candidate_id
    and new.created_by_user_id is not distinct from old.created_by_user_id
    and new.project_id is not distinct from old.project_id
    and new.first_work_date is not distinct from old.first_work_date
    and new.employee_code is not distinct from old.employee_code
    and new.worker_details is not distinct from old.worker_details
    and new.recruiter_id is not distinct from old.recruiter_id
    and new.team_id is not distinct from old.team_id
    and new.provider_type is not distinct from old.provider_type
    and new.labor_type is not distinct from old.labor_type
    and new.created_at is not distinct from old.created_at
    and new.deleted_at is not distinct from old.deleted_at
    and new.general_note is not distinct from old.general_note
    and new.voided_at is not distinct from old.voided_at
    and new.voided_by_user_id is not distinct from old.voided_by_user_id
    and new.void_reason_id is not distinct from old.void_reason_id
    and new.collaborator_id is not distinct from old.collaborator_id
    and new.worker_id is not distinct from old.worker_id
    and new.intake_confirmation_status is not distinct from old.intake_confirmation_status
    and new.intake_confirmed_at is not distinct from old.intake_confirmed_at
    and new.transfer_source_entry_id is not distinct from old.transfer_source_entry_id
    and new.transfer_activation_pending is not distinct from old.transfer_activation_pending;

  if v_is_vendor_backfill then
    new.updated_at := old.updated_at;
    return new;
  end if;

  v_is_worker_identity_link :=
    coalesce(pg_catalog.current_setting('app.worker_identity_linking', true), '') = 'true'
    and old.worker_id is null
    and new.worker_id is not null
    and new.version = old.version
    and new.entry_id is not distinct from old.entry_id
    and new.submission_id is not distinct from old.submission_id
    and new.candidate_id is not distinct from old.candidate_id
    and new.created_by_user_id is not distinct from old.created_by_user_id
    and new.project_id is not distinct from old.project_id
    and new.first_work_date is not distinct from old.first_work_date
    and new.employee_code is not distinct from old.employee_code
    and new.worker_details is not distinct from old.worker_details
    and new.recruiter_id is not distinct from old.recruiter_id
    and new.team_id is not distinct from old.team_id
    and new.provider_type is not distinct from old.provider_type
    and new.vendor_id is not distinct from old.vendor_id
    and new.collaborator_id is not distinct from old.collaborator_id
    and new.labor_type is not distinct from old.labor_type
    and new.created_at is not distinct from old.created_at
    and new.deleted_at is not distinct from old.deleted_at
    and new.general_note is not distinct from old.general_note
    and new.voided_at is not distinct from old.voided_at
    and new.voided_by_user_id is not distinct from old.voided_by_user_id
    and new.void_reason_id is not distinct from old.void_reason_id
    and new.intake_confirmation_status is not distinct from old.intake_confirmation_status
    and new.intake_confirmed_at is not distinct from old.intake_confirmed_at
    and new.transfer_source_entry_id is not distinct from old.transfer_source_entry_id
    and new.transfer_activation_pending is not distinct from old.transfer_activation_pending;

  if v_is_worker_identity_link then
    new.updated_at := old.updated_at;
    return new;
  end if;

  v_is_transfer_sync :=
    coalesce(pg_catalog.current_setting('app.worker_identity_transfer_sync', true), '') = 'true'
    and new.version = old.version
    and new.entry_id is not distinct from old.entry_id
    and new.submission_id is not distinct from old.submission_id
    and new.candidate_id is not distinct from old.candidate_id
    and new.created_by_user_id is not distinct from old.created_by_user_id
    and new.project_id is not distinct from old.project_id
    and new.first_work_date is not distinct from old.first_work_date
    and new.employee_code is not distinct from old.employee_code
    and new.worker_details is not distinct from old.worker_details
    and new.recruiter_id is not distinct from old.recruiter_id
    and new.team_id is not distinct from old.team_id
    and new.provider_type is not distinct from old.provider_type
    and new.vendor_id is not distinct from old.vendor_id
    and new.collaborator_id is not distinct from old.collaborator_id
    and new.labor_type is not distinct from old.labor_type
    and new.created_at is not distinct from old.created_at
    and new.deleted_at is not distinct from old.deleted_at
    and new.general_note is not distinct from old.general_note
    and new.voided_at is not distinct from old.voided_at
    and new.voided_by_user_id is not distinct from old.voided_by_user_id
    and new.void_reason_id is not distinct from old.void_reason_id
    and new.worker_id is not distinct from old.worker_id;

  if v_is_transfer_sync then
    new.updated_at := old.updated_at;
    return new;
  end if;

  if new.entry_id <> old.entry_id
     or new.submission_id <> old.submission_id
     or new.candidate_id <> old.candidate_id
     or new.created_by_user_id <> old.created_by_user_id
     or new.version <> old.version + 1 then
    raise exception 'invalid entry mutation or stale version' using errcode = '40001';
  end if;
  new.updated_at := now();
  return new;
end;
$function$;

revoke all on function public.direct_entry_entry_version_guard()
  from public, anon, authenticated, service_role;

-- 1c. Extend public.worker_identity_review_holds for AMBIGUOUS_MULTI_SOURCE_TRANSFER
--     without interfering with Phase 1/2 identity-creation holds on worker_profiles.
alter table public.worker_identity_review_holds
  add column if not exists worker_id uuid null
    references public.worker_profiles(worker_id) on delete restrict,
  add column if not exists target_entry_id uuid null
    references public.direct_entries(entry_id) on delete restrict;

alter table public.worker_identity_review_holds
  alter column national_id_normalized drop not null;

do $update_review_holds_constraints$
declare
  v_con record;
begin
  for v_con in
    select c.conname
      from pg_catalog.pg_constraint c
     where c.conrelid = 'public.worker_identity_review_holds'::pg_catalog.regclass
       and c.contype = 'c'
       and (
         pg_catalog.pg_get_constraintdef(c.oid) ilike '%hold_reason%'
         or pg_catalog.pg_get_constraintdef(c.oid) ilike '%national_id_normalized%'
       )
  loop
    execute pg_catalog.format(
      'alter table public.worker_identity_review_holds drop constraint %I',
      v_con.conname
    );
  end loop;

  alter table public.worker_identity_review_holds
    add constraint worker_identity_review_holds_hold_reason_chk
    check (
      hold_reason in (
        'LEGACY_IDENTITY_CONFLICT',
        'LEGACY_MISSING_DOB',
        'LEGACY_MULTI_ACTIVE',
        'LEGACY_DUPLICATE_EPISODE',
        'MANUAL_REVIEW',
        'AMBIGUOUS_MULTI_SOURCE_TRANSFER'
      )
    );

  alter table public.worker_identity_review_holds
    add constraint worker_identity_review_holds_subject_chk
    check (
      (
        hold_reason = 'AMBIGUOUS_MULTI_SOURCE_TRANSFER'
        and worker_id is not null
        and target_entry_id is not null
        and (
          national_id_normalized is null
          or (
            national_id_normalized ~ '^[0-9]{12}$'
            and national_id_normalized <> '000000000000'
          )
        )
      )
      or (
        hold_reason <> 'AMBIGUOUS_MULTI_SOURCE_TRANSFER'
        and national_id_normalized is not null
        and national_id_normalized ~ '^[0-9]{12}$'
        and national_id_normalized <> '000000000000'
      )
    );
end
$update_review_holds_constraints$;

drop index if exists public.worker_identity_review_holds_open_cccd12_uidx;
create unique index worker_identity_review_holds_open_cccd12_uidx
  on public.worker_identity_review_holds (national_id_normalized)
  where hold_status = 'OPEN'
    and hold_reason <> 'AMBIGUOUS_MULTI_SOURCE_TRANSFER';

create unique index if not exists worker_identity_review_holds_open_transfer_target_uidx
  on public.worker_identity_review_holds (target_entry_id)
  where hold_status = 'OPEN'
    and hold_reason = 'AMBIGUOUS_MULTI_SOURCE_TRANSFER'
    and target_entry_id is not null;

-- Update guards & inspect helper so AMBIGUOUS_MULTI_SOURCE_TRANSFER coexists with existing worker_profiles
-- while preserving 100% of Phase 1/2 mutual-exclusion guarantees for identity holds.
create or replace function public.worker_identity__trg_worker_profiles_guard()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if tg_op = 'UPDATE' and new.worker_code is distinct from old.worker_code then
    raise exception 'WORKER_CODE_IMMUTABLE' using errcode = '55000';
  end if;

  if new.national_id_kind = 'CCCD_12'
     and new.national_id_normalized is not null
     and new.merged_into_worker_id is null then
    perform pg_catalog.pg_advisory_xact_lock(
      public.worker_identity_cccd_lock_key(new.national_id_normalized)
    );

    if coalesce(pg_catalog.current_setting('app.worker_identity_resolving_hold', true), '') <> 'true'
       and exists (
         select 1
           from public.worker_identity_review_holds h
          where h.national_id_normalized = new.national_id_normalized
            and h.hold_status = 'OPEN'
            and h.hold_reason <> 'AMBIGUOUS_MULTI_SOURCE_TRANSFER'
       ) then
      raise exception 'WORKER_IDENTITY_REVIEW_REQUIRED' using errcode = 'PT409';
    end if;
  end if;

  return new;
end;
$function$;

revoke all on function public.worker_identity__trg_worker_profiles_guard()
  from public, anon, authenticated, service_role;

create or replace function public.worker_identity__trg_review_holds_guard()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if new.hold_status = 'OPEN'
     and new.hold_reason <> 'AMBIGUOUS_MULTI_SOURCE_TRANSFER' then
    perform pg_catalog.pg_advisory_xact_lock(
      public.worker_identity_cccd_lock_key(new.national_id_normalized)
    );

    if exists (
      select 1
        from public.worker_profiles wp
       where wp.national_id_normalized = new.national_id_normalized
         and wp.national_id_kind = 'CCCD_12'
         and wp.merged_into_worker_id is null
    ) then
      raise exception 'WORKER_IDENTITY_PROFILE_ALREADY_EXISTS' using errcode = 'PT409';
    end if;
  end if;

  return new;
end;
$function$;

revoke all on function public.worker_identity__trg_review_holds_guard()
  from public, anon, authenticated, service_role;

create or replace function public.worker_identity__internal_inspect_cccd(
  p_cccd_12 text,
  p_exclude_entry_id uuid default null,
  p_exclude_worker_id uuid default null,
  p_exclude_worker_account_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_cccd text := public.worker_identity_normalize_cccd_12(p_cccd_12);
  v_hold public.worker_identity_review_holds%rowtype;
  v_profile public.worker_profiles%rowtype;
  v_unmapped_count integer := 0;
  v_unmapped_ids uuid[] := '{}'::uuid[];
begin
  if v_cccd is null then
    raise exception 'WORKER_NATIONAL_ID_INVALID' using errcode = '22023';
  end if;

  select count(*)::integer,
         coalesce((pg_catalog.array_agg(e.entry_id order by e.created_at asc, e.entry_id asc))[1:20], '{}'::uuid[])
    into v_unmapped_count, v_unmapped_ids
    from public.direct_entries e
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
   where s.state = 'SUBMITTED'
     and e.deleted_at is null
     and e.voided_at is null
     and e.worker_id is null
     and (p_exclude_entry_id is null or e.entry_id <> p_exclude_entry_id)
     and (
       p_exclude_worker_account_id is null
       or not exists (
         select 1
           from public.worker_account_entry_links l
          where l.entry_id = e.entry_id
            and l.worker_account_id = p_exclude_worker_account_id
            and l.link_state = 'VERIFIED'
       )
     )
     and e.worker_details->'national_id'->>'state' = 'provided'
     and public.worker_identity_normalize_cccd_12(e.worker_details->'national_id'->>'value') = v_cccd;

  select h.*
    into v_hold
    from public.worker_identity_review_holds h
   where h.national_id_normalized = v_cccd
     and h.hold_status = 'OPEN'
     and h.hold_reason <> 'AMBIGUOUS_MULTI_SOURCE_TRANSFER'
   limit 1;

  if found then
    return pg_catalog.jsonb_build_object(
      'status', 'NEEDS_RECONCILIATION',
      'reason', 'HOLD_OPEN',
      'hold_id', v_hold.hold_id,
      'hold_reason', v_hold.hold_reason,
      'unmapped_entry_count', v_unmapped_count,
      'unmapped_entry_ids', pg_catalog.to_jsonb(v_unmapped_ids)
    );
  end if;

  if v_unmapped_count > 0 then
    return pg_catalog.jsonb_build_object(
      'status', 'NEEDS_RECONCILIATION',
      'reason', 'UNMAPPED_LEGACY_ENTRIES',
      'hold_id', null,
      'hold_reason', null,
      'unmapped_entry_count', v_unmapped_count,
      'unmapped_entry_ids', pg_catalog.to_jsonb(v_unmapped_ids)
    );
  end if;

  select wp.*
    into v_profile
    from public.worker_profiles wp
   where wp.national_id_normalized = v_cccd
     and wp.national_id_kind = 'CCCD_12'
     and wp.merged_into_worker_id is null
     and (p_exclude_worker_id is null or wp.worker_id <> p_exclude_worker_id)
   limit 1;

  if found then
    return pg_catalog.jsonb_build_object(
      'status', 'EXISTING_PROFILE',
      'worker_id', v_profile.worker_id,
      'worker_code', v_profile.worker_code,
      'identity_status', v_profile.identity_status,
      'display_name', v_profile.display_name,
      'version', v_profile.version,
      'unmapped_entry_count', v_unmapped_count
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'status', 'NOT_FOUND',
    'unmapped_entry_count', 0
  );
end;
$function$;

revoke all on function public.worker_identity__internal_inspect_cccd(text, uuid, uuid, uuid)
  from public, anon, authenticated, service_role;

-- 1d. Transfer notifications table (FORCE RLS, 0 policies, 0 grants incl. service_role)
create table public.worker_identity_transfer_notifications (
  notification_id uuid primary key default gen_random_uuid(),
  event_key text not null check (pg_catalog.length(pg_catalog.btrim(event_key)) between 1 and 200),
  worker_id uuid not null references public.worker_profiles(worker_id) on delete restrict,
  source_entry_id uuid not null references public.direct_entries(entry_id) on delete restrict,
  source_project_id text not null references public.direct_entry_projects(project_id) on delete restrict,
  target_entry_id uuid not null references public.direct_entries(entry_id) on delete restrict,
  target_project_id text not null references public.direct_entry_projects(project_id) on delete restrict,
  recipient_app_user_id uuid not null references public.direct_entry_app_users(app_user_id) on delete restrict,
  recipient_recruiter_id uuid null references public.recruiters(recruiter_id) on delete restrict,
  worker_display_name text not null check (pg_catalog.length(pg_catalog.btrim(worker_display_name)) between 1 and 256),
  source_project_name text not null check (pg_catalog.length(pg_catalog.btrim(source_project_name)) between 1 and 256),
  action_summary text not null check (pg_catalog.length(pg_catalog.btrim(action_summary)) between 1 and 1000),
  deep_link_path text not null check (pg_catalog.length(pg_catalog.btrim(deep_link_path)) between 1 and 512),
  channel_state text not null default 'OUTBOX_PENDING' check (
    channel_state in (
      'IN_APP_READY',
      'OUTBOX_PENDING',
      'DELIVERED',
      'FAILED',
      'SUPERSEDED_PM_CHANGED',
      'RESOLVED'
    )
  ),
  attempt_count integer not null default 0 check (attempt_count >= 0),
  max_attempts integer not null default 5 check (max_attempts >= 1),
  next_attempt_at timestamptz not null default now(),
  last_attempt_at timestamptz null,
  last_error text null,
  delivered_at timestamptz null,
  external_message_id text null,
  read_at timestamptz null,
  resolved_at timestamptz null,
  resolution_reason text null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (event_key, recipient_app_user_id)
);

create index worker_identity_transfer_notif_recipient_idx
  on public.worker_identity_transfer_notifications (recipient_app_user_id, resolved_at, created_at desc);

create index worker_identity_transfer_notif_outbox_idx
  on public.worker_identity_transfer_notifications (channel_state, next_attempt_at)
  where resolved_at is null;

create index worker_identity_transfer_notif_source_open_idx
  on public.worker_identity_transfer_notifications (source_entry_id)
  where resolved_at is null;

create index worker_identity_transfer_notif_target_open_idx
  on public.worker_identity_transfer_notifications (target_entry_id)
  where resolved_at is null;

create trigger worker_identity_transfer_notifications_set_updated_at
  before update on public.worker_identity_transfer_notifications
  for each row execute function public.set_updated_at();

alter table public.worker_identity_transfer_notifications enable row level security;
alter table public.worker_identity_transfer_notifications force row level security;
revoke all on table public.worker_identity_transfer_notifications
  from public, anon, authenticated, service_role;

comment on table public.worker_identity_transfer_notifications is
  'Per-PM transfer offboarding alerts and outbox delivery state. Strictly accessed through SECURITY DEFINER RPCs; stores zero raw CCCD.';

-- ---------------------------------------------------------------------------
-- 2. Transfer State Machine, Auto-Link Continuity, Notifications & Triggers
-- ---------------------------------------------------------------------------

-- 2a. Strict lock helper following global order:
--     advisory(worker_cccd:...) -> advisory(worker_identity:...) -> worker_profiles FOR UPDATE -> direct_entries ORDER BY entry_id ASC
create or replace function public.worker_identity__internal_lock_worker_transfer_scope(
  p_worker_id uuid,
  p_acquire_advisory boolean default false
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_worker_id uuid;
  v_cccd text := null;
begin
  if p_worker_id is null then
    return null;
  end if;

  v_worker_id := public.worker_identity__internal_resolve_canonical_worker_id(p_worker_id);
  if v_worker_id is null then
    return null;
  end if;

  if coalesce(p_acquire_advisory, false) then
    select case when wp.national_id_kind = 'CCCD_12' then wp.national_id_normalized else null end
      into v_cccd
      from public.worker_profiles wp
     where wp.worker_id = v_worker_id;

    if v_cccd is not null then
      perform pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended('worker_cccd:' || v_cccd, 0)
      );
      perform public.worker_identity__internal_lock_cccds(array[v_cccd]);
    else
      perform pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended('worker_identity_profile:' || v_worker_id::text, 0)
      );
    end if;

    perform 1
      from public.worker_profiles wp
     where wp.worker_id = v_worker_id
     for update;
  end if;

  perform 1
    from public.direct_entries e
   where e.worker_id = v_worker_id
   order by e.entry_id asc
   for update;

  return v_worker_id;
end;
$function$;

revoke all on function public.worker_identity__internal_lock_worker_transfer_scope(uuid, boolean)
  from public, anon, authenticated, service_role;

-- 2b. Auto-link new SUBMITTED episodes into public.worker_account_entry_links
--     when the canonical worker already owns an ACTIVE worker portal account,
--     so mid-shift transfer attendance works immediately at Project B.
create or replace function public.worker_identity__internal_auto_link_worker_account_entry(
  p_entry_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_entry public.direct_entries%rowtype;
  v_sub_state text;
  v_worker_id uuid;
  v_wp public.worker_profiles%rowtype;
  v_entry_cccd text;
  v_wa public.worker_accounts%rowtype;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_link_id uuid := null;
begin
  if p_entry_id is null then
    return false;
  end if;

  select e.*
    into v_entry
    from public.direct_entries e
   where e.entry_id = p_entry_id;

  if not found
     or v_entry.deleted_at is not null
     or v_entry.voided_at is not null
     or v_entry.worker_id is null then
    return false;
  end if;

  select s.state
    into v_sub_state
    from public.direct_entry_submissions s
   where s.submission_id = v_entry.submission_id;

  if v_sub_state is distinct from 'SUBMITTED' then
    return false;
  end if;

  v_worker_id := public.worker_identity__internal_resolve_canonical_worker_id(v_entry.worker_id);
  if v_worker_id is null then
    return false;
  end if;

  select wp.*
    into v_wp
    from public.worker_profiles wp
   where wp.worker_id = v_worker_id
     and wp.merged_into_worker_id is null;

  if not found
     or v_wp.national_id_kind <> 'CCCD_12'
     or v_wp.national_id_normalized is null then
    return false;
  end if;

  v_entry_cccd := case
    when v_entry.worker_details->'national_id'->>'state' = 'provided'
      then public.worker_account__internal_normalize_cccd(v_entry.worker_details->'national_id'->>'value')
    else null
  end;

  if v_entry_cccd is null or v_entry_cccd is distinct from v_wp.national_id_normalized then
    return false;
  end if;

  if exists (
    select 1
      from public.worker_account_entry_links l
     where l.entry_id = v_entry.entry_id
       and l.link_state in ('VERIFIED', 'NEEDS_RECONCILIATION')
  ) then
    return false;
  end if;

  if exists (
    select 1
      from public.worker_identity_review_holds h
     where h.national_id_normalized = v_entry_cccd
       and h.hold_status = 'OPEN'
       and h.hold_reason <> 'AMBIGUOUS_MULTI_SOURCE_TRANSFER'
  ) then
    return false;
  end if;

  select wa.*
    into v_wa
    from public.worker_accounts wa
   where wa.cccd_normalized = v_entry_cccd
     and wa.account_state = 'ACTIVE'
   limit 1;

  if not found then
    return false;
  end if;

  insert into public.worker_account_entry_links (
    worker_account_id,
    entry_id,
    link_state,
    verified_cccd_snapshot,
    verified_entry_version,
    verified_at,
    verified_by_app_user_id
  ) values (
    v_wa.worker_account_id,
    v_entry.entry_id,
    'VERIFIED',
    v_entry_cccd,
    v_entry.version,
    v_now,
    v_entry.created_by_user_id
  )
  on conflict (entry_id) where link_state = 'VERIFIED' do nothing
  returning link_id into v_link_id;

  if v_link_id is null then
    return false;
  end if;

  insert into public.worker_account_events (
    worker_account_id,
    entry_id,
    event_type,
    actor_app_user_id,
    cccd_masked,
    payload,
    reason,
    created_at
  ) values (
    v_wa.worker_account_id,
    v_entry.entry_id,
    'ENTRY_LINK_AUTO_VERIFIED',
    v_entry.created_by_user_id,
    public.worker_account__internal_mask_cccd(v_entry_cccd),
    pg_catalog.jsonb_build_object(
      'link_id', v_link_id,
      'worker_id', v_worker_id,
      'entry_version', v_entry.version
    ),
    'AUTO_LINK_EXISTING_WORKER_ACCOUNT',
    v_now
  );

  return true;
end;
$function$;

revoke all on function public.worker_identity__internal_auto_link_worker_account_entry(uuid)
  from public, anon, authenticated, service_role;

-- 2c. Sync per-PM transfer notifications for an active pending (source A -> target B) pair
create or replace function public.worker_identity__internal_sync_transfer_notifications(
  p_source_entry_id uuid,
  p_target_entry_id uuid
)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_src record;
  v_tgt record;
  v_event_key text;
  v_deep_link text;
  v_worker_display_name text;
  v_action_summary text;
  v_active_pm_users uuid[] := '{}'::uuid[];
  v_inserted_count integer := 0;
begin
  if p_source_entry_id is null or p_target_entry_id is null then
    return 0;
  end if;

  select e.entry_id, e.project_id, e.worker_id, p.display_name as project_name
    into v_src
    from public.direct_entries e
    join public.direct_entry_projects p
      on p.project_id = e.project_id
   where e.entry_id = p_source_entry_id;

  if not found then
    return 0;
  end if;

  select e.entry_id, e.project_id, e.worker_id, e.intake_confirmation_status,
         e.transfer_source_entry_id, e.deleted_at, e.voided_at,
         coalesce(nullif(pg_catalog.btrim(wp.display_name), ''), nullif(pg_catalog.btrim(e.worker_details->>'display_name'), ''), 'Người lao động') as display_name
    into v_tgt
    from public.direct_entries e
    left join public.worker_profiles wp
      on wp.worker_id = e.worker_id
   where e.entry_id = p_target_entry_id;

  if not found
     or v_tgt.worker_id is null
     or v_tgt.deleted_at is not null
     or v_tgt.voided_at is not null
     or v_tgt.intake_confirmation_status <> 'PENDING'
     or v_tgt.transfer_source_entry_id is distinct from p_source_entry_id then
    return 0;
  end if;

  v_event_key := 'transfer:' || p_source_entry_id::text || ':' || p_target_entry_id::text;
  v_deep_link := '/direct-entry/workers?scope=managed&project_id=' || v_src.project_id || '&entry_id=' || p_source_entry_id::text;
  v_worker_display_name := v_tgt.display_name;
  v_action_summary := 'NLĐ ' || v_worker_display_name
    || ' đã chuyển sang dự án mới. Vui lòng cập nhật trạng thái Nghỉ tại dự án '
    || v_src.project_name || '.';

  select coalesce(pg_catalog.array_agg(distinct pm.app_user_id order by pm.app_user_id), '{}'::uuid[])
    into v_active_pm_users
    from (
      select l.app_user_id
        from public.direct_entry_project_manager_assignments a
        join public.direct_entry_app_user_recruiter_links l
          on l.recruiter_id = a.manager_recruiter_id
         and l.verified
         and l.is_current
         and not l.suspended_by_account_disable
        join public.direct_entry_app_users u
          on u.app_user_id = l.app_user_id
         and u.enabled
        join public.recruiters r
          on r.recruiter_id = a.manager_recruiter_id
         and r.active
       where a.project_id = v_src.project_id
         and a.is_current
         and a.revoked_at is null
         and public.direct_entry_actor_is_assigned_project_manager(l.app_user_id, a.project_id)
    ) pm;

  update public.worker_identity_transfer_notifications n
     set channel_state = 'SUPERSEDED_PM_CHANGED',
         resolved_at = now(),
         resolution_reason = 'PM_REASSIGNED'
   where n.event_key = v_event_key
     and n.resolved_at is null
     and not (n.recipient_app_user_id = any(v_active_pm_users));

  with pm_recipients as (
    select distinct on (l.app_user_id)
           l.app_user_id,
           l.recruiter_id
      from public.direct_entry_project_manager_assignments a
      join public.direct_entry_app_user_recruiter_links l
        on l.recruiter_id = a.manager_recruiter_id
       and l.verified
       and l.is_current
       and not l.suspended_by_account_disable
      join public.direct_entry_app_users u
        on u.app_user_id = l.app_user_id
       and u.enabled
      join public.recruiters r
        on r.recruiter_id = a.manager_recruiter_id
       and r.active
     where a.project_id = v_src.project_id
       and a.is_current
       and a.revoked_at is null
       and public.direct_entry_actor_is_assigned_project_manager(l.app_user_id, a.project_id)
     order by l.app_user_id asc, l.recruiter_id asc
  ),
  upserted as (
    insert into public.worker_identity_transfer_notifications (
      event_key,
      worker_id,
      source_entry_id,
      source_project_id,
      target_entry_id,
      target_project_id,
      recipient_app_user_id,
      recipient_recruiter_id,
      worker_display_name,
      source_project_name,
      action_summary,
      deep_link_path,
      channel_state
    )
    select v_event_key,
           v_tgt.worker_id,
           p_source_entry_id,
           v_src.project_id,
           p_target_entry_id,
           v_tgt.project_id,
           pm.app_user_id,
           pm.recruiter_id,
           v_worker_display_name,
           v_src.project_name,
           v_action_summary,
           v_deep_link,
           'OUTBOX_PENDING'
      from pm_recipients pm
    on conflict (event_key, recipient_app_user_id) do update
      set recipient_recruiter_id = excluded.recipient_recruiter_id,
          worker_display_name = excluded.worker_display_name,
          source_project_name = excluded.source_project_name,
          action_summary = excluded.action_summary,
          deep_link_path = excluded.deep_link_path,
          channel_state = 'OUTBOX_PENDING',
          attempt_count = 0,
          next_attempt_at = now(),
          last_attempt_at = null,
          last_error = null,
          delivered_at = null,
          external_message_id = null,
          read_at = null,
          resolved_at = null,
          resolution_reason = null
     where public.worker_identity_transfer_notifications.channel_state = 'SUPERSEDED_PM_CHANGED'
    returning 1
  )
  select count(*)::integer into v_inserted_count from upserted;

  return coalesce(v_inserted_count, 0);
end;
$function$;

revoke all on function public.worker_identity__internal_sync_transfer_notifications(uuid, uuid)
  from public, anon, authenticated, service_role;

-- 2d. Evaluate cross-project transfer state when an episode starts or activates
create or replace function public.worker_identity__internal_evaluate_transfer_on_start(
  p_entry_id uuid,
  p_as_of_date date default null,
  p_acquire_advisory boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_today_vn date := coalesce(p_as_of_date, public.direct_entry_authorization_date());
  v_peek_worker_id uuid;
  v_worker_id uuid;
  v_entry public.direct_entries%rowtype;
  v_sub_state text;
  v_target_latest_status text;
  v_source_ids uuid[] := '{}'::uuid[];
  v_source_count integer := 0;
  v_single_source record;
  v_wp_cccd text := null;
  v_hold_id uuid := null;
  v_notified_count integer := 0;
  v_before_guc_key text;
  v_had_before_guc boolean;
begin
  if p_entry_id is null then
    return pg_catalog.jsonb_build_object('outcome', 'SKIPPED');
  end if;

  select e.worker_id
    into v_peek_worker_id
    from public.direct_entries e
   where e.entry_id = p_entry_id;

  if not found or v_peek_worker_id is null then
    return pg_catalog.jsonb_build_object('outcome', 'SKIPPED');
  end if;

  v_worker_id := public.worker_identity__internal_lock_worker_transfer_scope(
    v_peek_worker_id,
    p_acquire_advisory
  );
  if v_worker_id is null then
    return pg_catalog.jsonb_build_object('outcome', 'SKIPPED');
  end if;

  select e.*
    into v_entry
    from public.direct_entries e
   where e.entry_id = p_entry_id;

  if not found
     or v_entry.worker_id is null
     or v_entry.deleted_at is not null
     or v_entry.voided_at is not null then
    return pg_catalog.jsonb_build_object('outcome', 'SKIPPED');
  end if;

  select s.state
    into v_sub_state
    from public.direct_entry_submissions s
   where s.submission_id = v_entry.submission_id;

  if v_sub_state is distinct from 'SUBMITTED' then
    return pg_catalog.jsonb_build_object('outcome', 'SKIPPED');
  end if;

  -- Latest non-superseded status of target entry B (includes future effective_date for future starts)
  select ev.status
    into v_target_latest_status
    from public.direct_entry_employment_status_events ev
   where ev.entry_id = v_entry.entry_id
     and not exists (
       select 1
         from public.direct_entry_employment_status_events sup
        where sup.supersedes_event_id = ev.event_id
     )
   order by ev.effective_date desc, ev.version desc
   limit 1;

  if v_target_latest_status is distinct from 'ON' then
    return pg_catalog.jsonb_build_object('outcome', 'SKIPPED_NOT_ON');
  end if;

  v_before_guc_key := 'bi.worker_edit_history_before_' || pg_catalog.replace(v_entry.entry_id::text, '-', '');
  v_had_before_guc := nullif(pg_catalog.current_setting(v_before_guc_key, true), '') is not null;

  -- Future start: defer transfer evaluation & PM alert until first_work_date arrives
  if v_entry.first_work_date > v_today_vn then
    if v_entry.transfer_activation_pending is distinct from true
       or v_entry.intake_confirmation_status is distinct from 'CONFIRMED'
       or v_entry.transfer_source_entry_id is not null
       or v_entry.intake_confirmed_at is not null then
      perform pg_catalog.set_config('app.worker_identity_transfer_sync', 'true', true);
      update public.direct_entries
         set transfer_activation_pending = true,
             intake_confirmation_status = 'CONFIRMED',
             transfer_source_entry_id = null,
             intake_confirmed_at = null
       where entry_id = v_entry.entry_id;
      perform pg_catalog.set_config('app.worker_identity_transfer_sync', '', true);
      if not v_had_before_guc then
        perform pg_catalog.set_config(v_before_guc_key, '', true);
      end if;
    end if;

    update public.worker_identity_transfer_notifications n
       set channel_state = 'RESOLVED',
           resolved_at = now(),
           resolution_reason = 'TARGET_DEFERRED'
     where n.target_entry_id = v_entry.entry_id
       and n.resolved_at is null;

    return pg_catalog.jsonb_build_object(
      'outcome', 'DEFERRED_FUTURE',
      'notifications_enqueued_count', 0
    );
  end if;

  -- Started episode (first_work_date <= v_today_vn): collect other active effective-ON episodes on other projects
  select coalesce(pg_catalog.array_agg(cand.entry_id order by cand.entry_id asc), '{}'::uuid[]),
         count(*)::integer
    into v_source_ids, v_source_count
    from (
      select e.entry_id
        from public.direct_entries e
        join public.direct_entry_submissions s
          on s.submission_id = e.submission_id
       where e.worker_id = v_worker_id
         and e.entry_id <> v_entry.entry_id
         and s.state = 'SUBMITTED'
         and e.deleted_at is null
         and e.voided_at is null
         and e.first_work_date <= v_today_vn
         and e.project_id is distinct from v_entry.project_id
         and coalesce((
           select ev.status
             from public.direct_entry_employment_status_events ev
            where ev.entry_id = e.entry_id
              and ev.effective_date <= v_today_vn
              and not exists (
                select 1
                  from public.direct_entry_employment_status_events sup
                 where sup.supersedes_event_id = ev.event_id
              )
            order by ev.effective_date desc, ev.version desc
            limit 1
         ), 'UNCONFIRMED') = 'ON'
    ) cand;

  if v_source_count = 0 then
    if v_entry.transfer_activation_pending is distinct from false
       or v_entry.intake_confirmation_status is distinct from 'CONFIRMED'
       or (v_entry.intake_confirmation_status = 'PENDING' and v_entry.transfer_source_entry_id is not null) then
      perform pg_catalog.set_config('app.worker_identity_transfer_sync', 'true', true);
      update public.direct_entries
         set transfer_activation_pending = false,
             intake_confirmation_status = 'CONFIRMED',
             transfer_source_entry_id = case
               when intake_confirmation_status = 'CONFIRMED' and intake_confirmed_at is not null
                 then transfer_source_entry_id
               else null
             end,
             intake_confirmed_at = case
               when intake_confirmation_status = 'CONFIRMED' and intake_confirmed_at is not null
                 then intake_confirmed_at
               else null
             end
       where entry_id = v_entry.entry_id;
      perform pg_catalog.set_config('app.worker_identity_transfer_sync', '', true);
      if not v_had_before_guc then
        perform pg_catalog.set_config(v_before_guc_key, '', true);
      end if;
    end if;

    update public.worker_identity_transfer_notifications n
       set channel_state = 'RESOLVED',
           resolved_at = now(),
           resolution_reason = 'SOURCE_CLEARED'
     where n.target_entry_id = v_entry.entry_id
       and n.resolved_at is null;

    return pg_catalog.jsonb_build_object(
      'outcome', 'CONFIRMED',
      'notifications_enqueued_count', 0
    );
  end if;

  if v_source_count = 1 then
    select e.entry_id,
           e.intake_confirmation_status,
           e.transfer_source_entry_id,
           e.submission_id,
           e.transfer_activation_pending
      into v_single_source
      from public.direct_entries e
     where e.entry_id = v_source_ids[1];

    -- Prevent circular PENDING <-> PENDING 2-cycles on same-submission multi-project batches,
    -- same-day dual future activations, or chaining onto an already-PENDING episode.
    if v_single_source.intake_confirmation_status <> 'PENDING'
       and v_single_source.submission_id is distinct from v_entry.submission_id
       and not coalesce(v_single_source.transfer_activation_pending, false) then
      if v_entry.transfer_activation_pending is distinct from false
         or v_entry.intake_confirmation_status is distinct from 'PENDING'
         or v_entry.transfer_source_entry_id is distinct from v_single_source.entry_id
         or v_entry.intake_confirmed_at is not null then
        perform pg_catalog.set_config('app.worker_identity_transfer_sync', 'true', true);
        update public.direct_entries
           set transfer_activation_pending = false,
               intake_confirmation_status = 'PENDING',
               transfer_source_entry_id = v_single_source.entry_id,
               intake_confirmed_at = null
         where entry_id = v_entry.entry_id;
        perform pg_catalog.set_config('app.worker_identity_transfer_sync', '', true);
        if not v_had_before_guc then
          perform pg_catalog.set_config(v_before_guc_key, '', true);
        end if;
      end if;

      -- Resolve any stale notifications from a different prior source if project/date changed
      update public.worker_identity_transfer_notifications n
         set channel_state = 'RESOLVED',
             resolved_at = now(),
             resolution_reason = 'SOURCE_CHANGED'
       where n.target_entry_id = v_entry.entry_id
         and n.source_entry_id is distinct from v_single_source.entry_id
         and n.resolved_at is null;

      v_notified_count := public.worker_identity__internal_sync_transfer_notifications(
        v_single_source.entry_id,
        v_entry.entry_id
      );

      return pg_catalog.jsonb_build_object(
        'outcome', 'PENDING_TRANSFER',
        'source_entry_id', v_single_source.entry_id,
        'notifications_enqueued_count', v_notified_count
      );
    end if;
  end if;

  -- Ambiguous multi-source transfer (Count >= 2, or single candidate itself unlinked ambiguous):
  -- preserve all episodes, do NOT auto-link, do NOT notify any PM, open idempotent review hold.
  if v_entry.transfer_activation_pending is distinct from false
     or v_entry.intake_confirmation_status is distinct from 'PENDING'
     or v_entry.transfer_source_entry_id is not null
     or v_entry.intake_confirmed_at is not null then
    perform pg_catalog.set_config('app.worker_identity_transfer_sync', 'true', true);
    update public.direct_entries
       set transfer_activation_pending = false,
           intake_confirmation_status = 'PENDING',
           transfer_source_entry_id = null,
           intake_confirmed_at = null
     where entry_id = v_entry.entry_id;
    perform pg_catalog.set_config('app.worker_identity_transfer_sync', '', true);
    if not v_had_before_guc then
      perform pg_catalog.set_config(v_before_guc_key, '', true);
    end if;
  end if;

  update public.worker_identity_transfer_notifications n
     set channel_state = 'RESOLVED',
         resolved_at = now(),
         resolution_reason = 'AMBIGUOUS_HOLD'
   where n.target_entry_id = v_entry.entry_id
     and n.resolved_at is null;

  select case when wp.national_id_kind = 'CCCD_12' then wp.national_id_normalized else null end
    into v_wp_cccd
    from public.worker_profiles wp
   where wp.worker_id = v_worker_id;

  insert into public.worker_identity_review_holds (
    national_id_normalized,
    hold_status,
    hold_reason,
    source_entry_ids,
    worker_id,
    target_entry_id
  ) values (
    v_wp_cccd,
    'OPEN',
    'AMBIGUOUS_MULTI_SOURCE_TRANSFER',
    v_source_ids,
    v_worker_id,
    v_entry.entry_id
  )
  on conflict (target_entry_id)
    where hold_status = 'OPEN'
      and hold_reason = 'AMBIGUOUS_MULTI_SOURCE_TRANSFER'
      and target_entry_id is not null
  do update
    set source_entry_ids = excluded.source_entry_ids,
        national_id_normalized = coalesce(excluded.national_id_normalized, public.worker_identity_review_holds.national_id_normalized)
  returning hold_id into v_hold_id;

  return pg_catalog.jsonb_build_object(
    'outcome', 'AMBIGUOUS_HOLD',
    'hold_id', v_hold_id,
    'source_entry_ids', pg_catalog.to_jsonb(v_source_ids),
    'notifications_enqueued_count', 0
  );
end;
$function$;

revoke all on function public.worker_identity__internal_evaluate_transfer_on_start(uuid, date, boolean)
  from public, anon, authenticated, service_role;

-- 2e. Auto-confirm pending transfer targets when source entry A goes OFF or is voided/deleted
create or replace function public.worker_identity__internal_reconcile_source_off(
  p_source_entry_id uuid,
  p_resolution_reason text default 'SOURCE_OFF',
  p_acquire_advisory boolean default false
)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_today_vn date := public.direct_entry_authorization_date();
  v_peek_worker_id uuid;
  v_worker_id uuid;
  v_target record;
  v_confirmed_count integer := 0;
  v_before_guc_key text;
  v_had_before_guc boolean;
  v_reason text := coalesce(nullif(pg_catalog.btrim(p_resolution_reason), ''), 'SOURCE_OFF');
begin
  if p_source_entry_id is null then
    return 0;
  end if;

  select e.worker_id
    into v_peek_worker_id
    from public.direct_entries e
   where e.entry_id = p_source_entry_id;

  if not found then
    return 0;
  end if;

  if v_peek_worker_id is not null then
    v_worker_id := public.worker_identity__internal_lock_worker_transfer_scope(
      v_peek_worker_id,
      p_acquire_advisory
    );
  end if;

  -- Confirm every PENDING target B linked to source A (even if B already transitioned to OFF
  -- after having started ON — never mutates B's employment status).
  for v_target in
    select b.entry_id, b.first_work_date, b.deleted_at, b.voided_at
      from public.direct_entries b
     where b.transfer_source_entry_id = p_source_entry_id
       and b.intake_confirmation_status = 'PENDING'
     order by b.entry_id asc
     for update
  loop
    if v_target.deleted_at is null
       and v_target.voided_at is null
       and exists (
         select 1
           from public.direct_entry_employment_status_events se
          where se.entry_id = v_target.entry_id
            and se.status = 'ON'
            and not exists (
              select 1
                from public.direct_entry_employment_status_events sup
               where sup.supersedes_event_id = se.event_id
            )
       ) then
      v_before_guc_key := 'bi.worker_edit_history_before_' || pg_catalog.replace(v_target.entry_id::text, '-', '');
      v_had_before_guc := nullif(pg_catalog.current_setting(v_before_guc_key, true), '') is not null;

      perform pg_catalog.set_config('app.worker_identity_transfer_sync', 'true', true);
      update public.direct_entries
         set intake_confirmation_status = 'CONFIRMED',
             intake_confirmed_at = case
               when v_target.first_work_date <= v_today_vn then now()
               else null
             end,
             transfer_activation_pending = false
       where entry_id = v_target.entry_id
         and intake_confirmation_status = 'PENDING';
      perform pg_catalog.set_config('app.worker_identity_transfer_sync', '', true);

      if not v_had_before_guc then
        perform pg_catalog.set_config(v_before_guc_key, '', true);
      end if;

      v_confirmed_count := v_confirmed_count + 1;
    end if;

    update public.worker_identity_transfer_notifications n
       set channel_state = 'RESOLVED',
           resolved_at = now(),
           resolution_reason = v_reason
     where n.source_entry_id = p_source_entry_id
       and n.target_entry_id = v_target.entry_id
       and n.resolved_at is null;
  end loop;

  -- Safety sweep for any remaining open notifications referencing p_source_entry_id
  update public.worker_identity_transfer_notifications n
     set channel_state = 'RESOLVED',
         resolved_at = now(),
         resolution_reason = v_reason
   where n.source_entry_id = p_source_entry_id
     and n.resolved_at is null;

  return v_confirmed_count;
end;
$function$;

revoke all on function public.worker_identity__internal_reconcile_source_off(uuid, text, boolean)
  from public, anon, authenticated, service_role;

-- 2f. Triggers wiring ALL employment status writers, entry mutations, submission transitions,
--     and PM reassignments into the single transfer state machine.

create or replace function public.worker_identity__trg_status_event_transfer()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_sub_state text := null;
  v_transfer_activation_pending boolean := false;
  v_before_guc_key text;
  v_had_before_guc boolean;
begin
  if coalesce(pg_catalog.current_setting('app.worker_identity_skip_transfer_eval', true), '') = 'true' then
    return new;
  end if;

  select s.state, e.transfer_activation_pending
    into v_sub_state, v_transfer_activation_pending
    from public.direct_entries e
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
   where e.entry_id = new.entry_id;

  if not found then
    return new;
  end if;

  if new.status = 'OFF' then
    -- Clear future transfer activation if entry went OFF before first_work_date
    if coalesce(v_transfer_activation_pending, false) then
      v_before_guc_key := 'bi.worker_edit_history_before_' || pg_catalog.replace(new.entry_id::text, '-', '');
      v_had_before_guc := nullif(pg_catalog.current_setting(v_before_guc_key, true), '') is not null;

      perform pg_catalog.set_config('app.worker_identity_transfer_sync', 'true', true);
      update public.direct_entries
         set transfer_activation_pending = false
       where entry_id = new.entry_id
         and transfer_activation_pending = true;
      perform pg_catalog.set_config('app.worker_identity_transfer_sync', '', true);

      if not v_had_before_guc then
        perform pg_catalog.set_config(v_before_guc_key, '', true);
      end if;
    end if;

    if v_sub_state = 'SUBMITTED' then
      perform public.worker_identity__internal_reconcile_source_off(new.entry_id, 'SOURCE_OFF', false);
    end if;
  elsif new.status = 'ON' and v_sub_state = 'SUBMITTED' then
    perform public.worker_identity__internal_auto_link_worker_account_entry(new.entry_id);
    perform public.worker_identity__internal_evaluate_transfer_on_start(new.entry_id, null, false);
  end if;

  return new;
end;
$function$;

revoke all on function public.worker_identity__trg_status_event_transfer()
  from public, anon, authenticated, service_role;

drop trigger if exists worker_identity_status_event_transfer_trg on public.direct_entry_employment_status_events;
create trigger worker_identity_status_event_transfer_trg
  after insert on public.direct_entry_employment_status_events
  for each row execute function public.worker_identity__trg_status_event_transfer();

create or replace function public.worker_identity__trg_direct_entry_transfer()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_sub_state text;
  v_before_guc_key text;
  v_had_before_guc boolean;
begin
  if (new.voided_at is not null and old.voided_at is null)
     or (new.deleted_at is not null and old.deleted_at is null) then
    if new.transfer_activation_pending then
      v_before_guc_key := 'bi.worker_edit_history_before_' || pg_catalog.replace(new.entry_id::text, '-', '');
      v_had_before_guc := nullif(pg_catalog.current_setting(v_before_guc_key, true), '') is not null;

      perform pg_catalog.set_config('app.worker_identity_transfer_sync', 'true', true);
      update public.direct_entries
         set transfer_activation_pending = false
       where entry_id = new.entry_id
         and transfer_activation_pending = true;
      perform pg_catalog.set_config('app.worker_identity_transfer_sync', '', true);

      if not v_had_before_guc then
        perform pg_catalog.set_config(v_before_guc_key, '', true);
      end if;
    end if;

    update public.worker_identity_transfer_notifications n
       set channel_state = 'RESOLVED',
           resolved_at = now(),
           resolution_reason = 'TARGET_VOIDED'
     where n.target_entry_id = new.entry_id
       and n.resolved_at is null;

    update public.worker_identity_review_holds h
       set hold_status = 'RESOLVED',
           resolved_at = now(),
           resolution_note = 'TARGET_VOIDED'
     where h.target_entry_id = new.entry_id
       and h.hold_status = 'OPEN'
       and h.hold_reason = 'AMBIGUOUS_MULTI_SOURCE_TRANSFER';

    perform public.worker_identity__internal_reconcile_source_off(new.entry_id, 'SOURCE_VOIDED', false);
    return new;
  end if;

  if new.voided_at is null
     and new.deleted_at is null
     and new.worker_id is not null
     and (
       old.worker_id is distinct from new.worker_id
       or old.first_work_date is distinct from new.first_work_date
       or old.project_id is distinct from new.project_id
     ) then
    select s.state
      into v_sub_state
      from public.direct_entry_submissions s
     where s.submission_id = new.submission_id;

    if v_sub_state = 'SUBMITTED' then
      perform public.worker_identity__internal_auto_link_worker_account_entry(new.entry_id);
      perform public.worker_identity__internal_evaluate_transfer_on_start(new.entry_id, null, false);
    end if;
  end if;

  return new;
end;
$function$;

revoke all on function public.worker_identity__trg_direct_entry_transfer()
  from public, anon, authenticated, service_role;

drop trigger if exists worker_identity_direct_entry_transfer_trg on public.direct_entries;
create trigger worker_identity_direct_entry_transfer_trg
  after update of voided_at, deleted_at, first_work_date, project_id, worker_id on public.direct_entries
  for each row execute function public.worker_identity__trg_direct_entry_transfer();

create or replace function public.worker_identity__trg_submission_transfer()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_entry_id uuid;
begin
  if new.state = 'SUBMITTED' and old.state is distinct from 'SUBMITTED' then
    for v_entry_id in
      select e.entry_id
        from public.direct_entries e
       where e.submission_id = new.submission_id
         and e.deleted_at is null
         and e.voided_at is null
         and e.worker_id is not null
       order by e.entry_id asc
    loop
      perform public.worker_identity__internal_auto_link_worker_account_entry(v_entry_id);
      perform public.worker_identity__internal_evaluate_transfer_on_start(v_entry_id, null, false);
    end loop;
  end if;

  return new;
end;
$function$;

revoke all on function public.worker_identity__trg_submission_transfer()
  from public, anon, authenticated, service_role;

drop trigger if exists worker_identity_submission_transfer_trg on public.direct_entry_submissions;
create trigger worker_identity_submission_transfer_trg
  after update of state on public.direct_entry_submissions
  for each row execute function public.worker_identity__trg_submission_transfer();

create or replace function public.worker_identity__trg_pm_assignment_transfer_notify()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_pair record;
begin
  for v_pair in
    select b.transfer_source_entry_id as source_entry_id,
           b.entry_id as target_entry_id
      from public.direct_entries b
      join public.direct_entries a
        on a.entry_id = b.transfer_source_entry_id
     where b.intake_confirmation_status = 'PENDING'
       and b.transfer_source_entry_id is not null
       and b.deleted_at is null
       and b.voided_at is null
       and a.project_id = new.project_id
     order by b.entry_id asc
  loop
    perform public.worker_identity__internal_sync_transfer_notifications(
      v_pair.source_entry_id,
      v_pair.target_entry_id
    );
  end loop;

  return new;
end;
$function$;

revoke all on function public.worker_identity__trg_pm_assignment_transfer_notify()
  from public, anon, authenticated, service_role;

drop trigger if exists worker_identity_pm_assignment_transfer_notify_trg on public.direct_entry_project_manager_assignments;
create trigger worker_identity_pm_assignment_transfer_notify_trg
  after insert or update on public.direct_entry_project_manager_assignments
  for each row execute function public.worker_identity__trg_pm_assignment_transfer_notify();

-- 2g. Update worker_identity_attach_project (100% identical signature) to follow global lock order,
--     guard initial OFF insert, and return additive transfer confirmation metadata.
create or replace function public.worker_identity_attach_project(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_worker_id uuid,
  p_payload jsonb,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_key text := nullif(pg_catalog.btrim(coalesce(p_idempotency_key, '')), '');
  v_auth_date date := public.direct_entry_authorization_date();
  v_authz_managed boolean := false;
  v_worker_id uuid;
  v_wp public.worker_profiles%rowtype;
  v_peek_nid_kind text;
  v_peek_nid_norm text;
  v_peek_merged uuid;
  v_peek_cccd text;
  v_inspect jsonb;
  v_project_id text;
  v_first_work_date date;
  v_recruiter_id uuid;
  v_requested_team_id uuid := null;
  v_requested_provider text := null;
  v_labor_type text;
  v_provider_type text;
  v_team_id uuid;
  v_vendor_id text;
  v_collaborator_id text := null;
  v_employment_status text := 'ON';
  v_leave_date date := null;
  v_leave_reason_text text := null;
  v_submission_state text := 'SUBMITTED';
  v_general_note text := null;
  v_payment jsonb;
  v_payment_state text := null;
  v_account_number text := null;
  v_bank_id text := null;
  v_bank_name text := null;
  v_account_holder_name text := null;
  v_trim_chars text := E' \t\n\r' || chr(11) || chr(12) || chr(160) || chr(5760)
    || chr(8192) || chr(8193) || chr(8194) || chr(8195) || chr(8196) || chr(8197)
    || chr(8198) || chr(8199) || chr(8200) || chr(8201) || chr(8202) || chr(8232)
    || chr(8233) || chr(8239) || chr(8287) || chr(12288) || chr(65279);
  v_create_auth text;
  v_prior jsonb;
  v_canonical_payload jsonb;
  v_existing_ep record;
  v_visible boolean := false;
  v_year integer;
  v_sequence integer;
  v_employee_code text;
  v_worker_details jsonb;
  v_submission_id uuid := gen_random_uuid();
  v_candidate_id uuid;
  v_entry_id uuid;
  v_revision_id uuid;
  v_submission_revision_id uuid;
  v_entry_transfer record;
  v_conflicting_episode jsonb := null;
  v_reconciliation_hold_id uuid := null;
  v_result jsonb;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  if p_worker_id is null then
    raise exception 'WORKER_PROFILE_ID_REQUIRED' using errcode = '22023';
  end if;
  if v_key is null or pg_catalog.length(v_key) > 128 then
    raise exception 'IDEMPOTENCY_KEY_INVALID' using errcode = '22023';
  end if;
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'ATTACH_PAYLOAD_INVALID' using errcode = '22023';
  end if;
  if public.direct_entry_contains_authority(p_payload) then
    raise exception 'CLIENT_AUTHORITY_FIELD_FORBIDDEN' using errcode = '22023';
  end if;
  if (p_payload - array[
    'project_id', 'first_work_date', 'recruiter_id', 'team_id', 'provider_type',
    'collaborator_id', 'labor_type', 'employment_status', 'leave_date',
    'leave_reason_text', 'general_note', 'payment', 'submission_state'
  ]) <> '{}'::jsonb then
    raise exception 'ATTACH_PAYLOAD_INVALID' using errcode = '22023';
  end if;

  v_worker_id := public.worker_identity__internal_resolve_canonical_worker_id(p_worker_id);
  if v_worker_id is null then
    raise exception 'WORKER_PROFILE_NOT_FOUND' using errcode = 'P0002';
  end if;

  if jsonb_typeof(p_payload->'project_id') <> 'string' then
    raise exception 'PROJECT_NOT_ACTIVE' using errcode = '22023';
  end if;
  v_project_id := nullif(pg_catalog.btrim(p_payload->>'project_id'), '');
  if v_project_id is null
     or v_project_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
     or not exists (
       select 1 from public.direct_entry_projects p
        where p.project_id = v_project_id and p.active
     ) then
    raise exception 'PROJECT_NOT_ACTIVE' using errcode = '22023';
  end if;

  if jsonb_typeof(p_payload->'first_work_date') <> 'string' then
    raise exception 'PROFILE_DATE_INVALID' using errcode = '22023';
  end if;
  v_first_work_date := public.worker_identity__internal_parse_iso_date(
    p_payload->>'first_work_date', 'PROFILE_DATE_INVALID'
  );
  if v_first_work_date is null then
    raise exception 'PROFILE_DATE_INVALID' using errcode = '22023';
  end if;

  if not public.direct_entry_actor_can_access_project(p_app_user_id, v_project_id) then
    raise exception 'PROJECT_SCOPE_DENIED' using errcode = '42501';
  end if;

  v_create_auth := public.direct_entry_create_authority(
    p_auth_subject, p_app_user_id, v_project_id, v_first_work_date
  );

  if jsonb_typeof(p_payload->'recruiter_id') <> 'string'
     or coalesce(p_payload->>'recruiter_id', '') !~*
        '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
    raise exception 'RECRUITER_NOT_ACTIVE' using errcode = '22023';
  end if;
  v_recruiter_id := (p_payload->>'recruiter_id')::uuid;
  if not exists (
    select 1 from public.recruiters r
     where r.recruiter_id = v_recruiter_id and r.active
  ) then
    raise exception 'RECRUITER_NOT_ACTIVE' using errcode = '22023';
  end if;

  if p_payload ? 'team_id' and jsonb_typeof(p_payload->'team_id') <> 'null' then
    if jsonb_typeof(p_payload->'team_id') <> 'string'
       or coalesce(p_payload->>'team_id', '') !~*
          '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
      raise exception 'RECRUITER_MEMBERSHIP_INVALID' using errcode = '22023';
    end if;
    v_requested_team_id := (p_payload->>'team_id')::uuid;
  end if;

  if p_payload ? 'provider_type' and jsonb_typeof(p_payload->'provider_type') <> 'null' then
    if jsonb_typeof(p_payload->'provider_type') <> 'string' then
      raise exception 'PROVIDER_TYPE_INVALID' using errcode = '22023';
    end if;
    v_requested_provider := pg_catalog.lower(pg_catalog.btrim(p_payload->>'provider_type'));
    if v_requested_provider not in ('hrp', 'vendor', 'ctv') then
      raise exception 'PROVIDER_TYPE_INVALID' using errcode = '22023';
    end if;
  end if;

  if (p_payload ? 'collaborator_id')
     and jsonb_typeof(p_payload->'collaborator_id') not in ('string', 'null') then
    raise exception 'ATTACH_PAYLOAD_INVALID' using errcode = '22023';
  end if;

  select rs.provider_type, rs.team_id, rs.vendor_id
    into v_provider_type, v_team_id, v_vendor_id
    from public.direct_entry__internal_resolve_recruiter_source(
      v_recruiter_id, '22023', 'RECRUITER_MEMBERSHIP_INVALID', 'RECRUITER_MEMBERSHIP_INVALID'
    ) rs;

  if v_requested_team_id is not null and v_requested_team_id is distinct from v_team_id then
    raise exception 'RECRUITER_MEMBERSHIP_INVALID' using errcode = '22023';
  end if;

  if v_requested_provider = 'vendor' and v_provider_type <> 'vendor' then
    raise exception 'RECRUITER_MEMBERSHIP_INVALID' using errcode = '22023';
  elsif v_requested_provider in ('hrp', 'ctv') and v_provider_type <> 'hrp' then
    raise exception 'RECRUITER_MEMBERSHIP_INVALID' using errcode = '22023';
  end if;

  v_collaborator_id := public.direct_entry_resolve_entry_collaborator_id(
    case when jsonb_typeof(p_payload->'collaborator_id') = 'string'
      then p_payload->>'collaborator_id' else null end,
    v_provider_type,
    true
  );
  if v_requested_provider = 'ctv' and v_collaborator_id is null then
    raise exception 'COLLABORATOR_REQUIRED' using errcode = '22023';
  end if;

  if jsonb_typeof(p_payload->'labor_type') <> 'string' then
    raise exception 'LABOR_TYPE_INVALID' using errcode = '22023';
  end if;
  v_labor_type := nullif(pg_catalog.btrim(p_payload->>'labor_type'), '');
  if v_labor_type is null or not public.direct_entry_is_active_labor_type(v_labor_type) then
    raise exception 'LABOR_TYPE_INVALID' using errcode = '22023';
  end if;

  if p_payload ? 'submission_state' and jsonb_typeof(p_payload->'submission_state') <> 'null' then
    if jsonb_typeof(p_payload->'submission_state') <> 'string' then
      raise exception 'SUBMISSION_STATE_INVALID' using errcode = '22023';
    end if;
    v_submission_state := pg_catalog.upper(pg_catalog.btrim(p_payload->>'submission_state'));
    if v_submission_state not in ('SUBMITTED', 'DRAFT') then
      raise exception 'SUBMISSION_STATE_INVALID' using errcode = '22023';
    end if;
  end if;

  if p_payload ? 'employment_status' and jsonb_typeof(p_payload->'employment_status') <> 'null' then
    if jsonb_typeof(p_payload->'employment_status') <> 'string' then
      raise exception 'EMPLOYMENT_STATUS_INVALID' using errcode = '22023';
    end if;
    v_employment_status := pg_catalog.upper(pg_catalog.btrim(p_payload->>'employment_status'));
    if v_employment_status not in ('ON', 'UNCONFIRMED', 'OFF') then
      raise exception 'EMPLOYMENT_STATUS_INVALID' using errcode = '22023';
    end if;
  end if;

  if v_employment_status = 'OFF' then
    if v_create_auth <> 'manager' then
      select coalesce(u.authz_managed, false)
        into v_authz_managed
        from public.direct_entry_app_users u
       where u.app_user_id = p_app_user_id;

      if not coalesce(v_authz_managed, false) or not (
        public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'employment_status.apply', 'ALL', null)
        or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'employment_status.apply', 'OWN', null)
      ) then
        raise exception 'CAPABILITY_DENIED' using errcode = '42501';
      end if;
    end if;

    if jsonb_typeof(p_payload->'leave_date') <> 'string' then
      raise exception 'OFF_REQUIRES_DATE_AND_REASON' using errcode = '22023';
    end if;
    v_leave_date := public.worker_identity__internal_parse_iso_date(
      p_payload->>'leave_date', 'OFF_REQUIRES_DATE_AND_REASON'
    );
    v_leave_reason_text := case when jsonb_typeof(p_payload->'leave_reason_text') = 'string'
      then nullif(pg_catalog.btrim(p_payload->>'leave_reason_text'), '') else null end;
    if v_leave_date is null
       or v_leave_date < v_first_work_date
       or v_leave_date > v_auth_date
       or v_leave_reason_text is null
       or pg_catalog.length(v_leave_reason_text) > 4000 then
      raise exception 'OFF_REQUIRES_DATE_AND_REASON' using errcode = '22023';
    end if;
  elsif (p_payload ? 'leave_date' and jsonb_typeof(p_payload->'leave_date') <> 'null')
        or (p_payload ? 'leave_reason_text' and jsonb_typeof(p_payload->'leave_reason_text') <> 'null') then
    raise exception 'ATTACH_PAYLOAD_INVALID' using errcode = '22023';
  end if;

  if p_payload ? 'general_note' and jsonb_typeof(p_payload->'general_note') <> 'null' then
    if jsonb_typeof(p_payload->'general_note') <> 'string' then
      raise exception 'GENERAL_NOTE_TOO_LONG' using errcode = '22023';
    end if;
    v_general_note := nullif(pg_catalog.btrim(p_payload->>'general_note'), '');
    if v_general_note is not null and pg_catalog.length(v_general_note) > 4000 then
      raise exception 'GENERAL_NOTE_TOO_LONG' using errcode = '22023';
    end if;
  end if;

  v_payment := nullif(p_payload->'payment', 'null'::jsonb);
  if v_payment is not null then
    if jsonb_typeof(v_payment) <> 'object'
       or (v_payment - array['state', 'account_number', 'bank_id', 'bank_name', 'account_holder_name']) <> '{}'::jsonb
       or not (v_payment ? 'state') then
      raise exception 'PAYMENT_DETAILS_INVALID' using errcode = '22023';
    end if;
    v_payment_state := v_payment->>'state';
    if v_payment_state not in ('omitted', 'unknown', 'intentionally_blank', 'provided') then
      raise exception 'PAYMENT_DETAILS_INVALID' using errcode = '22023';
    end if;
    v_account_number := nullif(pg_catalog.btrim(v_payment->>'account_number', v_trim_chars), '');
    v_bank_id := nullif(pg_catalog.btrim(v_payment->>'bank_id'), '');
    v_bank_name := nullif(pg_catalog.btrim(v_payment->>'bank_name', v_trim_chars), '');
    v_account_holder_name := nullif(pg_catalog.btrim(v_payment->>'account_holder_name', v_trim_chars), '');
    if (v_payment ? 'account_number' and jsonb_typeof(v_payment->'account_number') not in ('string', 'null'))
       or (v_payment ? 'bank_id' and jsonb_typeof(v_payment->'bank_id') not in ('string', 'null'))
       or (v_payment ? 'bank_name' and jsonb_typeof(v_payment->'bank_name') not in ('string', 'null'))
       or (v_payment ? 'account_holder_name' and jsonb_typeof(v_payment->'account_holder_name') not in ('string', 'null'))
       or (v_account_number is not null and (pg_catalog.length(v_account_number) not between 1 and 64 or v_account_number ~ '[[:cntrl:]]'))
       or (v_bank_name is not null and (pg_catalog.length(v_bank_name) not between 1 and 256 or v_bank_name ~ '[[:cntrl:]]'))
       or (v_account_holder_name is not null and (pg_catalog.length(v_account_holder_name) not between 1 and 256 or v_account_holder_name ~ '[[:cntrl:]]'))
       or (v_bank_id is not null and v_bank_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$') then
      raise exception 'PAYMENT_DETAILS_INVALID' using errcode = '22023';
    end if;
    if v_bank_id is not null and not exists (
      select 1 from public.direct_entry_banks b
       where b.bank_id = v_bank_id and b.active
    ) then
      raise exception 'BANK_NOT_ACTIVE' using errcode = '22023';
    end if;
    if v_payment_state <> 'provided' then
      if v_account_number is not null or v_bank_id is not null or v_bank_name is not null or v_account_holder_name is not null then
        raise exception 'PAYMENT_DETAILS_INVALID' using errcode = '22023';
      end if;
    elsif v_account_number is null and v_bank_name is null and v_account_holder_name is null then
      if v_bank_id is not null then
        raise exception 'PAYMENT_DETAILS_INVALID' using errcode = '22023';
      end if;
      v_payment_state := 'omitted';
    end if;
  end if;

  v_canonical_payload := pg_catalog.jsonb_build_object(
    'worker_id', v_worker_id,
    'project_id', v_project_id,
    'first_work_date', pg_catalog.to_char(v_first_work_date, 'YYYY-MM-DD'),
    'recruiter_id', v_recruiter_id,
    'team_id', v_team_id,
    'provider_type', v_provider_type,
    'collaborator_id', v_collaborator_id,
    'labor_type', v_labor_type,
    'employment_status', v_employment_status,
    'leave_date', case when v_leave_date is null then null else pg_catalog.to_char(v_leave_date, 'YYYY-MM-DD') end,
    'leave_reason_text', v_leave_reason_text,
    'submission_state', v_submission_state,
    'general_note', v_general_note,
    'payment', v_payment
  );

  v_prior := public.direct_entry_idempotency_begin(
    p_app_user_id,
    'worker_identity_attach_project',
    v_key,
    public.direct_entry_payload_hash(v_canonical_payload)
  );
  if v_prior is not null then
    return v_prior || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  -- Global lock order: advisory(worker_cccd:...) -> advisory(worker_identity:...) -> worker_profiles FOR UPDATE -> direct_entries ORDER BY entry_id ASC
  select wp.national_id_kind, wp.national_id_normalized, wp.merged_into_worker_id
    into v_peek_nid_kind, v_peek_nid_norm, v_peek_merged
    from public.worker_profiles wp
   where wp.worker_id = v_worker_id;

  if not found or v_peek_merged is not null then
    raise exception 'WORKER_PROFILE_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_peek_cccd := case when v_peek_nid_kind = 'CCCD_12' then v_peek_nid_norm else null end;
  if v_peek_cccd is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('worker_cccd:' || v_peek_cccd, 0)
    );
    perform public.worker_identity__internal_lock_cccds(array[v_peek_cccd]);
  else
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('worker_identity_profile:' || v_worker_id::text, 0)
    );
  end if;

  select wp.*
    into v_wp
    from public.worker_profiles wp
   where wp.worker_id = v_worker_id
   for update;

  if not found or v_wp.merged_into_worker_id is not null then
    raise exception 'WORKER_PROFILE_NOT_FOUND' using errcode = 'P0002';
  end if;

  if (case when v_wp.national_id_kind = 'CCCD_12' then v_wp.national_id_normalized else null end)
     is distinct from v_peek_cccd then
    raise exception 'VERSION_CONFLICT' using errcode = '40001';
  end if;

  if v_wp.national_id_kind = 'CCCD_12' and v_wp.national_id_normalized is not null then
    v_inspect := public.worker_identity__internal_inspect_cccd(v_wp.national_id_normalized);
    if v_inspect->>'status' = 'NEEDS_RECONCILIATION' then
      raise exception 'WORKER_IDENTITY_REVIEW_REQUIRED' using errcode = 'PT409';
    end if;
  end if;

  -- Pre-lock existing worker episodes in deterministic ORDER BY entry_id ASC
  perform 1
    from public.direct_entries e
   where e.worker_id = v_worker_id
   order by e.entry_id asc
   for update;

  -- Duplicate (worker_id, project_id, first_work_date) idempotent guard across active states
  select e.entry_id,
         e.employee_code,
         e.submission_id,
         e.created_by_user_id,
         e.intake_confirmation_status,
         e.intake_confirmed_at,
         e.transfer_source_entry_id,
         s.state as submission_state
    into v_existing_ep
    from public.direct_entries e
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
   where e.worker_id = v_worker_id
     and e.project_id = v_project_id
     and e.first_work_date = v_first_work_date
     and e.deleted_at is null
     and e.voided_at is null
     and s.state in ('SUBMITTED', 'DRAFT', 'REVIEW')
   order by
     case when s.state = 'SUBMITTED' then 0 when s.state = 'REVIEW' then 1 else 2 end asc,
     e.created_at asc,
     e.entry_id asc
   limit 1;

  if found then
    v_visible := (v_existing_ep.submission_state <> 'DRAFT')
      or (v_existing_ep.created_by_user_id = p_app_user_id)
      or public.worker_identity__internal_has_global_view(p_app_user_id);

    v_result := pg_catalog.jsonb_build_object(
      'outcome', 'EXISTING_EPISODE',
      'created', false,
      'replayed', false,
      'worker_id', v_worker_id,
      'worker_code', v_wp.worker_code,
      'entry_id', case when v_visible then v_existing_ep.entry_id else null end,
      'employee_code', case when v_visible then v_existing_ep.employee_code else null end,
      'submission_id', case when v_visible then v_existing_ep.submission_id else null end,
      'submission_state', v_existing_ep.submission_state,
      'project_id', v_project_id,
      'first_work_date', pg_catalog.to_char(v_first_work_date, 'YYYY-MM-DD'),
      'visible', v_visible,
      'intake_confirmation_status', case when v_visible then v_existing_ep.intake_confirmation_status else null end,
      'intake_confirmed_at', case
        when v_visible and v_existing_ep.intake_confirmed_at is not null
          then pg_catalog.to_char(v_existing_ep.intake_confirmed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
        else null
      end,
      'transfer_source_entry_id', case when v_visible then v_existing_ep.transfer_source_entry_id else null end,
      'conflicting_episode', null,
      'reconciliation_hold_id', null
    );
    perform public.direct_entry_idempotency_finish(
      p_app_user_id, 'worker_identity_attach_project', v_key, v_result
    );
    return v_result;
  end if;

  v_year := extract(year from v_first_work_date)::integer;
  insert into public.direct_entry_employee_code_counters (employee_year, last_sequence)
    values (v_year, 0)
    on conflict (employee_year) do nothing;

  update public.direct_entry_employee_code_counters
     set last_sequence = last_sequence + 1
   where employee_year = v_year
     and last_sequence < 999999
   returning last_sequence into v_sequence;

  if not found then
    raise exception 'EMPLOYEE_CODE_SEQUENCE_EXHAUSTED' using errcode = '22023';
  end if;

  v_employee_code := 'hrp-' || v_year::text || '-' || pg_catalog.lpad(v_sequence::text, 6, '0');

  v_worker_details := pg_catalog.jsonb_build_object(
    'display_name', v_wp.display_name,
    'gender', case when v_wp.gender in ('MALE', 'FEMALE', 'OTHER')
      then pg_catalog.jsonb_build_object('state', 'provided', 'value', v_wp.gender)
      else '{"state":"omitted"}'::jsonb end,
    'date_of_birth', case when v_wp.date_of_birth is not null
      then pg_catalog.jsonb_build_object('state', 'provided', 'value', pg_catalog.to_char(v_wp.date_of_birth, 'YYYY-MM-DD'))
      else '{"state":"omitted"}'::jsonb end,
    'national_id', case when v_wp.national_id_normalized is not null
      then pg_catalog.jsonb_build_object('state', 'provided', 'value', v_wp.national_id_normalized)
      else '{"state":"omitted"}'::jsonb end,
    'national_id_issued_at', case when v_wp.national_id_issued_at is not null
      then pg_catalog.jsonb_build_object('state', 'provided', 'value', pg_catalog.to_char(v_wp.national_id_issued_at, 'YYYY-MM-DD'))
      else '{"state":"omitted"}'::jsonb end,
    'national_id_issued_place', pg_catalog.jsonb_build_object(
      'state', 'provided',
      'value', coalesce(nullif(pg_catalog.btrim(v_wp.national_id_issued_place), ''), 'Bộ Công An')
    ),
    'address', case when nullif(pg_catalog.btrim(coalesce(v_wp.address, '')), '') is not null
      then pg_catalog.jsonb_build_object('state', 'provided', 'value', pg_catalog.btrim(v_wp.address))
      else '{"state":"omitted"}'::jsonb end,
    'phone', case when nullif(pg_catalog.btrim(coalesce(v_wp.phone, '')), '') is not null
      then pg_catalog.jsonb_build_object('state', 'provided', 'value', pg_catalog.btrim(v_wp.phone))
      else '{"state":"omitted"}'::jsonb end
  );

  if not public.direct_entry_valid_worker_details(v_worker_details) then
    raise exception 'WORKER_PROFILE_SNAPSHOT_INVALID' using errcode = '22023';
  end if;

  insert into public.direct_entry_submissions (
    submission_id, created_by_user_id, state, submitted_at
  ) values (
    v_submission_id,
    p_app_user_id,
    v_submission_state,
    case when v_submission_state = 'SUBMITTED' then now() else null end
  );

  insert into public.direct_entry_candidates default values
    returning candidate_id into v_candidate_id;

  insert into public.direct_entries (
    submission_id, candidate_id, created_by_user_id, project_id, first_work_date,
    employee_code, worker_details, recruiter_id, team_id, provider_type,
    vendor_id, collaborator_id, labor_type, general_note, worker_id
  ) values (
    v_submission_id, v_candidate_id, p_app_user_id, v_project_id, v_first_work_date,
    v_employee_code, v_worker_details, v_recruiter_id, v_team_id, v_provider_type,
    v_vendor_id, v_collaborator_id, v_labor_type, v_general_note, v_worker_id
  ) returning entry_id into v_entry_id;

  -- Skip spurious transfer notification when attaching an already-OFF historical episode
  if v_employment_status = 'OFF' then
    perform pg_catalog.set_config('app.worker_identity_skip_transfer_eval', 'true', true);
  end if;

  insert into public.direct_entry_employment_status_events (
    entry_id, status, effective_date, version, actor_user_id, reason_id
  ) values (
    v_entry_id,
    case when v_employment_status = 'UNCONFIRMED' then 'UNCONFIRMED' else 'ON' end,
    v_first_work_date,
    1,
    p_app_user_id,
    null
  );

  if v_employment_status = 'OFF' then
    perform pg_catalog.set_config('app.worker_identity_skip_transfer_eval', '', true);

    insert into public.direct_entry_employment_status_events (
      entry_id, status, effective_date, leave_date, leave_reason_text,
      version, actor_user_id, reason_id
    ) values (
      v_entry_id, 'OFF', v_leave_date, v_leave_date, v_leave_reason_text,
      2, p_app_user_id, null
    );
  end if;

  if v_submission_state = 'SUBMITTED' then
    perform public.worker_identity__internal_auto_link_worker_account_entry(v_entry_id);
  end if;

  if v_payment_state is not null and v_payment_state <> 'omitted' then
    insert into public.direct_entry_payments (
      entry_id, state, account_number, bank_id, bank_name, account_holder_name
    ) values (
      v_entry_id, v_payment_state, v_account_number, v_bank_id, v_bank_name, v_account_holder_name
    );
  end if;

  if v_wp.national_id_kind = 'CCCD_12' and v_wp.national_id_normalized is not null then
    insert into public.direct_entry_cccd_reconciliations (
      entry_id, candidate_id, status, entered_national_id
    ) values (
      v_entry_id, v_candidate_id, 'PENDING', v_wp.national_id_normalized
    )
    on conflict (entry_id) do update
      set entered_national_id = excluded.entered_national_id,
          updated_at = pg_catalog.clock_timestamp();
  end if;

  perform public.worker_identity__internal_register_entry_alias(
    v_worker_id, v_entry_id, v_employee_code
  );

  v_revision_id := public.direct_entry_write_revision(
    v_entry_id, p_app_user_id, null, null,
    public.direct_entry_entry_snapshot(v_entry_id), 1
  );

  v_submission_revision_id := public.direct_entry_write_submission_revision(
    v_submission_id, p_app_user_id, null, null,
    pg_catalog.jsonb_build_object(
      'state', v_submission_state,
      'version', 1,
      'entry_count', 1,
      'submitted_at', case when v_submission_state = 'SUBMITTED' then now() else null end
    ),
    1
  );

  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref,
    scope_kind, outcome, reason_id, revision_id, submission_revision_id, changed_fields
  ) values (
    p_auth_subject,
    p_app_user_id,
    'worker_identity_attach_project',
    'entry_create',
    v_entry_id::text,
    case when v_create_auth = 'manager' then 'project' else 'own' end,
    'APPLIED',
    null,
    v_revision_id,
    v_submission_revision_id,
    array['entry_created', 'worker_id_linked']
  );

  select e.intake_confirmation_status,
         e.intake_confirmed_at,
         e.transfer_source_entry_id
    into v_entry_transfer
    from public.direct_entries e
   where e.entry_id = v_entry_id;

  if v_entry_transfer.transfer_source_entry_id is not null then
    select pg_catalog.jsonb_build_object(
             'entry_id', src.entry_id,
             'project_id', src.project_id,
             'project_name', p.display_name
           )
      into v_conflicting_episode
      from public.direct_entries src
      join public.direct_entry_projects p
        on p.project_id = src.project_id
     where src.entry_id = v_entry_transfer.transfer_source_entry_id;
  end if;

  select h.hold_id
    into v_reconciliation_hold_id
    from public.worker_identity_review_holds h
   where h.target_entry_id = v_entry_id
     and h.hold_status = 'OPEN'
     and h.hold_reason = 'AMBIGUOUS_MULTI_SOURCE_TRANSFER'
   limit 1;

  v_result := pg_catalog.jsonb_build_object(
    'outcome', 'CREATED',
    'created', true,
    'replayed', false,
    'worker_id', v_worker_id,
    'worker_code', v_wp.worker_code,
    'entry_id', v_entry_id,
    'employee_code', v_employee_code,
    'submission_id', v_submission_id,
    'submission_state', v_submission_state,
    'project_id', v_project_id,
    'first_work_date', pg_catalog.to_char(v_first_work_date, 'YYYY-MM-DD'),
    'visible', true,
    'intake_confirmation_status', v_entry_transfer.intake_confirmation_status,
    'intake_confirmed_at', case
      when v_entry_transfer.intake_confirmed_at is not null
        then pg_catalog.to_char(v_entry_transfer.intake_confirmed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      else null
    end,
    'transfer_source_entry_id', v_entry_transfer.transfer_source_entry_id,
    'conflicting_episode', v_conflicting_episode,
    'reconciliation_hold_id', v_reconciliation_hold_id
  );
  perform public.direct_entry_idempotency_finish(
    p_app_user_id, 'worker_identity_attach_project', v_key, v_result
  );
  return v_result;
end;
$function$;

revoke all on function public.worker_identity_attach_project(uuid, uuid, uuid, jsonb, text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_attach_project(uuid, uuid, uuid, jsonb, text)
  to service_role;

-- ---------------------------------------------------------------------------
-- 3. Attendance #75 Mid-Shift Transfer Priority
-- ---------------------------------------------------------------------------

create or replace function public.worker_attendance__internal_detect_mid_shift_project_change(
  p_worker_account_id uuid,
  p_open_entry_id uuid,
  p_open_project_id text,
  p_today_vn date
)
returns table (
  is_changed boolean,
  current_project_id text
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_open_entry_project_id text := null;
  v_open_sub_state text := null;
  v_open_deleted_at timestamptz := null;
  v_open_voided_at timestamptz := null;
  v_open_first_work_date date := null;
  v_open_proj_active boolean := false;
  v_open_link_id uuid := null;
  v_pending_transfer_project_id text := null;
  v_new_project_id text := null;
begin
  select
    e.project_id,
    s.state,
    e.deleted_at,
    e.voided_at,
    e.first_work_date,
    p.active,
    l.link_id
    into
      v_open_entry_project_id,
      v_open_sub_state,
      v_open_deleted_at,
      v_open_voided_at,
      v_open_first_work_date,
      v_open_proj_active,
      v_open_link_id
    from public.direct_entries e
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
    join public.direct_entry_projects p
      on p.project_id = e.project_id
    left join public.worker_account_entry_links l
      on l.entry_id = e.entry_id
     and l.worker_account_id = p_worker_account_id
     and l.link_state = 'VERIFIED'
   where e.entry_id = p_open_entry_id;

  -- Case A: Same entry_id edited to a different project
  if found and v_open_entry_project_id is distinct from p_open_project_id then
    return query select true, v_open_entry_project_id;
    return;
  end if;

  -- Case A2 (Phase 3 #75): Explicit active PENDING transfer target B from open entry A
  -- takes priority BEFORE Case B (while A is still ON awaiting PM A offboarding).
  select e2.project_id
    into v_pending_transfer_project_id
    from public.worker_account_entry_links l2
    join public.direct_entries e2
      on e2.entry_id = l2.entry_id
    join public.direct_entry_submissions s2
      on s2.submission_id = e2.submission_id
    join public.direct_entry_projects p2
      on p2.project_id = e2.project_id
   where l2.worker_account_id = p_worker_account_id
     and l2.link_state = 'VERIFIED'
     and s2.state = 'SUBMITTED'
     and e2.deleted_at is null
     and e2.voided_at is null
     and e2.first_work_date <= p_today_vn
     and p2.active = true
     and e2.transfer_source_entry_id = p_open_entry_id
     and e2.intake_confirmation_status = 'PENDING'
     and e2.project_id is distinct from p_open_project_id
     and public.worker_attendance__internal_episode_status(e2.entry_id, p_today_vn) = 'ON'
   order by e2.first_work_date desc, e2.created_at desc, e2.entry_id desc
   limit 1;

  if v_pending_transfer_project_id is not null then
    return query select true, v_pending_transfer_project_id;
    return;
  end if;

  -- Case B: Original entry_id is still verified, submitted, non-deleted/voided, started, ON, active project
  if found
     and v_open_link_id is not null
     and v_open_sub_state = 'SUBMITTED'
     and v_open_deleted_at is null
     and v_open_voided_at is null
     and v_open_first_work_date <= p_today_vn
     and coalesce(v_open_proj_active, false) = true
     and v_open_entry_project_id = p_open_project_id
     and public.worker_attendance__internal_episode_status(p_open_entry_id, p_today_vn) = 'ON' then
    return query select false, v_open_entry_project_id;
    return;
  end if;

  -- Case C: Another active ON verified/submitted/non-deleted/non-voided/started/active-project episode at open project
  if exists (
    select 1
      from public.worker_account_entry_links l2
      join public.direct_entries e2
        on e2.entry_id = l2.entry_id
      join public.direct_entry_submissions s2
        on s2.submission_id = e2.submission_id
      join public.direct_entry_projects p2
        on p2.project_id = e2.project_id
     where l2.worker_account_id = p_worker_account_id
       and l2.link_state = 'VERIFIED'
       and s2.state = 'SUBMITTED'
       and e2.deleted_at is null
       and e2.voided_at is null
       and e2.first_work_date <= p_today_vn
       and p2.active = true
       and e2.project_id = p_open_project_id
       and public.worker_attendance__internal_episode_status(e2.entry_id, p_today_vn) = 'ON'
  ) then
    return query select false, p_open_project_id;
    return;
  end if;

  -- Case D: Transferred to a new verified active ON episode at a different project (deterministic newest)
  select e2.project_id
    into v_new_project_id
    from public.worker_account_entry_links l2
    join public.direct_entries e2
      on e2.entry_id = l2.entry_id
    join public.direct_entry_submissions s2
      on s2.submission_id = e2.submission_id
    join public.direct_entry_projects p2
      on p2.project_id = e2.project_id
   where l2.worker_account_id = p_worker_account_id
     and l2.link_state = 'VERIFIED'
     and s2.state = 'SUBMITTED'
     and e2.deleted_at is null
     and e2.voided_at is null
     and e2.first_work_date <= p_today_vn
     and p2.active = true
     and e2.project_id is distinct from p_open_project_id
     and public.worker_attendance__internal_episode_status(e2.entry_id, p_today_vn) = 'ON'
   order by e2.first_work_date desc, e2.created_at desc, e2.entry_id desc
   limit 1;

  if v_new_project_id is not null then
    return query select true, v_new_project_id;
    return;
  end if;

  return query select false, v_open_entry_project_id;
end;
$function$;

revoke all on function public.worker_attendance__internal_detect_mid_shift_project_change(uuid, uuid, text, date)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Recruitment Count ("Tuyen moi") Unification (5 SQL Reporting Paths)
--    Gate ONLY recruitment counts on intake_confirmation_status = 'CONFIRMED'
--    + effective date coalesce((intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, first_work_date).
--    Headcount/workforce/facts_v01/attendance/payroll/directory stay UNFILTERED.
-- ---------------------------------------------------------------------------

-- 4a. direct_entry_reporting__internal_de_option_buckets (internal, revoked from all)
create or replace function public.direct_entry_reporting__internal_de_option_buckets(
  p_audience jsonb
)
returns table (
  dim_kind text,
  project_id text,
  recruiter_id uuid,
  provider_type text,
  labor_type text,
  collaborator_id text,
  cnt bigint
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_kind text := p_audience->>'audience';
  v_team_ids uuid[];
  v_recruiter_id uuid;
begin
  if v_kind = 'all' then
    return query
      select case
               when grouping(e.project_id) = 0 then 'project'
               when grouping(e.recruiter_id) = 0 then 'recruiter'
               when grouping(e.provider_type) = 0 then 'provider'
               when grouping(e.labor_type) = 0 then 'employment'
               else 'collaborator'
             end as dim_kind,
             e.project_id,
             e.recruiter_id,
             e.provider_type,
             e.labor_type,
             e.collaborator_id,
             count(*)::bigint as cnt
        from public.direct_entries e
        join public.direct_entry_submissions s
          on s.submission_id = e.submission_id
       where s.state = 'SUBMITTED'
         and e.deleted_at is null
         and e.voided_at is null
         and e.intake_confirmation_status = 'CONFIRMED'
       group by grouping sets (
         (e.project_id),
         (e.recruiter_id),
         (e.provider_type),
         (e.labor_type),
         (e.collaborator_id)
       );
  elsif v_kind = 'team' then
    v_team_ids := array(
      select jsonb_array_elements_text(p_audience->'team_ids')::uuid
    );
    return query
      select case
               when grouping(e.project_id) = 0 then 'project'
               when grouping(e.recruiter_id) = 0 then 'recruiter'
               when grouping(e.provider_type) = 0 then 'provider'
               when grouping(e.labor_type) = 0 then 'employment'
               else 'collaborator'
             end as dim_kind,
             e.project_id,
             e.recruiter_id,
             e.provider_type,
             e.labor_type,
             e.collaborator_id,
             count(*)::bigint as cnt
        from public.direct_entries e
        join public.direct_entry_submissions s
          on s.submission_id = e.submission_id
       where s.state = 'SUBMITTED'
         and e.deleted_at is null
         and e.voided_at is null
         and e.intake_confirmation_status = 'CONFIRMED'
         and e.team_id = any(v_team_ids)
       group by grouping sets (
         (e.project_id),
         (e.recruiter_id),
         (e.provider_type),
         (e.labor_type),
         (e.collaborator_id)
       );
  else
    v_recruiter_id := nullif(p_audience->>'recruiter_id', '')::uuid;
    if v_recruiter_id is null then
      return;
    end if;
    return query
      select case
               when grouping(e.project_id) = 0 then 'project'
               when grouping(e.recruiter_id) = 0 then 'recruiter'
               when grouping(e.provider_type) = 0 then 'provider'
               when grouping(e.labor_type) = 0 then 'employment'
               else 'collaborator'
             end as dim_kind,
             e.project_id,
             e.recruiter_id,
             e.provider_type,
             e.labor_type,
             e.collaborator_id,
             count(*)::bigint as cnt
        from public.direct_entries e
        join public.direct_entry_submissions s
          on s.submission_id = e.submission_id
       where s.state = 'SUBMITTED'
         and e.deleted_at is null
         and e.voided_at is null
         and e.intake_confirmation_status = 'CONFIRMED'
         and e.recruiter_id = v_recruiter_id
       group by grouping sets (
         (e.project_id),
         (e.recruiter_id),
         (e.provider_type),
         (e.labor_type),
         (e.collaborator_id)
       );
  end if;
end;
$function$;

revoke all on function public.direct_entry_reporting__internal_de_option_buckets(jsonb)
  from public, anon, authenticated, service_role;

-- 4b. direct_entry_reporting__internal_scoped_facts_entries (internal, revoked from all)
create or replace function public.direct_entry_reporting__internal_scoped_facts_entries(
  p_audience jsonb,
  p_from date,
  p_to date,
  p_provider text,
  p_collaborator text
)
returns table (
  entry_id uuid,
  submission_id uuid,
  project_id text,
  recruiter_id uuid,
  team_id uuid,
  first_work_date date,
  provider_type text,
  labor_type text,
  collaborator_id text
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_kind text := p_audience->>'audience';
  v_team_ids uuid[];
  v_recruiter_id uuid;
  v_from_bound date := coalesce(p_from, '0001-01-01'::date);
  v_to_bound date := coalesce(p_to, '9999-12-31'::date);
begin
  if v_kind = 'all' then
    return query
      select e.entry_id,
             e.submission_id,
             e.project_id,
             e.recruiter_id,
             e.team_id,
             e.first_work_date,
             e.provider_type,
             e.labor_type,
             e.collaborator_id
        from public.direct_entries e
        join public.direct_entry_submissions s
          on s.submission_id = e.submission_id
       where s.state = 'SUBMITTED'
         and e.deleted_at is null
         and e.voided_at is null
         and e.intake_confirmation_status = 'CONFIRMED'
         and coalesce((e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, e.first_work_date) >= v_from_bound
         and coalesce((e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, e.first_work_date) <= v_to_bound
         and (
           p_provider is null
           or (p_provider = 'hrp_direct' and e.provider_type = 'hrp' and e.collaborator_id is null)
           or (p_provider = 'hrp_ctv' and e.provider_type = 'hrp' and e.collaborator_id is not null)
           or (p_provider not in ('hrp_direct', 'hrp_ctv') and e.provider_type = p_provider)
         )
         and (p_collaborator is null or e.collaborator_id = p_collaborator);
  elsif v_kind = 'team' then
    v_team_ids := array(
      select jsonb_array_elements_text(p_audience->'team_ids')::uuid
    );
    return query
      select e.entry_id,
             e.submission_id,
             e.project_id,
             e.recruiter_id,
             e.team_id,
             e.first_work_date,
             e.provider_type,
             e.labor_type,
             e.collaborator_id
        from public.direct_entries e
        join public.direct_entry_submissions s
          on s.submission_id = e.submission_id
       where s.state = 'SUBMITTED'
         and e.deleted_at is null
         and e.voided_at is null
         and e.intake_confirmation_status = 'CONFIRMED'
         and e.team_id = any(v_team_ids)
         and coalesce((e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, e.first_work_date) >= v_from_bound
         and coalesce((e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, e.first_work_date) <= v_to_bound
         and (
           p_provider is null
           or (p_provider = 'hrp_direct' and e.provider_type = 'hrp' and e.collaborator_id is null)
           or (p_provider = 'hrp_ctv' and e.provider_type = 'hrp' and e.collaborator_id is not null)
           or (p_provider not in ('hrp_direct', 'hrp_ctv') and e.provider_type = p_provider)
         )
         and (p_collaborator is null or e.collaborator_id = p_collaborator);
  else
    v_recruiter_id := nullif(p_audience->>'recruiter_id', '')::uuid;
    if v_recruiter_id is null then
      return;
    end if;
    return query
      select e.entry_id,
             e.submission_id,
             e.project_id,
             e.recruiter_id,
             e.team_id,
             e.first_work_date,
             e.provider_type,
             e.labor_type,
             e.collaborator_id
        from public.direct_entries e
        join public.direct_entry_submissions s
          on s.submission_id = e.submission_id
       where s.state = 'SUBMITTED'
         and e.deleted_at is null
         and e.voided_at is null
         and e.intake_confirmation_status = 'CONFIRMED'
         and e.recruiter_id = v_recruiter_id
         and coalesce((e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, e.first_work_date) >= v_from_bound
         and coalesce((e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, e.first_work_date) <= v_to_bound
         and (
           p_provider is null
           or (p_provider = 'hrp_direct' and e.provider_type = 'hrp' and e.collaborator_id is null)
           or (p_provider = 'hrp_ctv' and e.provider_type = 'hrp' and e.collaborator_id is not null)
           or (p_provider not in ('hrp_direct', 'hrp_ctv') and e.provider_type = p_provider)
         )
         and (p_collaborator is null or e.collaborator_id = p_collaborator);
  end if;
end;
$function$;

revoke all on function public.direct_entry_reporting__internal_scoped_facts_entries(jsonb, date, date, text, text)
  from public, anon, authenticated, service_role;

-- 4c. direct_entry_reporting_scoped_facts (service_role ONLY, identical signature)
create or replace function public.direct_entry_reporting_scoped_facts(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_filters jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_audience jsonb := public.direct_entry_reporting_resolve_audience(
    p_auth_subject, p_app_user_id
  );
  v_from date;
  v_to date;
  v_project text;
  v_recruiter text;
  v_provider text;
  v_collaborator text;
  v_employment text;
  v_status text;
  v_status_as_of date;
  v_source_id text := public.direct_entry_reporting_source_id()::text;
  v_facts jsonb;
begin
  v_from := nullif(p_filters->>'from', '')::date;
  v_to := nullif(p_filters->>'to', '')::date;
  v_project := nullif(p_filters->>'project', '');
  v_recruiter := nullif(p_filters->>'recruiter', '');
  v_provider := nullif(p_filters->>'provider', '');
  v_collaborator := nullif(p_filters->>'collaborator', '');
  v_employment := nullif(p_filters->>'employment', '');
  v_status := nullif(p_filters->>'status', '');
  if v_status is not null and v_status not in ('ON', 'OFF', 'UNCONFIRMED') then
    raise exception 'invalid work status filter' using errcode = '22023';
  end if;
  v_status_as_of := coalesce(v_to, public.direct_entry_authorization_date());

  with proj as materialized (
    select p.project_id,
           p.display_name,
           public.direct_entry_reporting_dim_key(p.display_name) as project_key
      from public.direct_entry_projects p
  ),
  rec as materialized (
    select r.recruiter_id,
           r.display_name,
           public.direct_entry_reporting_dim_key(r.display_name) as recruiter_key
      from public.recruiters r
  ),
  lt as materialized (
    select l.labor_type_key,
           l.reporting_key,
           l.display_name
      from public.direct_entry_labor_types l
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'source_id', v_source_id,
           'business_date', to_char(eff.effective_recruitment_date, 'YYYY-MM-DD'),
           'project_key', p.project_key,
           'project_display', p.display_name,
           'recruiter_key', r.recruiter_key,
           'recruiter_display', r.display_name,
           'provider_type_key', e.provider_type,
           'provider_type_display', case e.provider_type
             when 'hrp' then 'HRP'
             when 'vendor' then 'Vendor'
             else 'Không xác định'
           end,
           'employment_type_key', coalesce(l.reporting_key, '__unknown__'),
           'employment_type_display', coalesce(l.display_name, 'Không xác định'),
           'recruited_count', 1::integer,
           'first_work_date', to_char(e.first_work_date, 'YYYY-MM-DD'),
           'entry_id', e.entry_id,
           'submission_id', e.submission_id,
           'cutoff_date', null,
           'team_id', t.team_id,
           'team_code', t.code,
           'team_display_name', t.display_name,
           'team_active', t.active,
           'collaborator_id', e.collaborator_id,
           'collaborator_display', c.display_name,
           'recruitment_channel', case
             when e.provider_type = 'vendor' then 'vendor'
             when e.collaborator_id is not null then 'hrp_ctv'
             else 'hrp_direct'
           end
         ) order by eff.effective_recruitment_date, p.project_key, r.recruiter_key,
                    e.provider_type, coalesce(l.reporting_key, '__unknown__'), e.entry_id), '[]'::jsonb)
    into v_facts
    from public.direct_entry_reporting__internal_scoped_facts_entries(
           v_audience, v_from, v_to, v_provider, v_collaborator
         ) e
    join public.direct_entries de_conf
      on de_conf.entry_id = e.entry_id
    cross join lateral (
      select coalesce((de_conf.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, e.first_work_date) as effective_recruitment_date
    ) eff
    join proj p
      on p.project_id = e.project_id
    join rec r
      on r.recruiter_id = e.recruiter_id
    left join lt l
      on l.labor_type_key = e.labor_type
    left join public.teams t
      on t.team_id = e.team_id
    left join public.collaborators c
      on c.collaborator_id = e.collaborator_id
   where (v_project is null or p.project_key = v_project)
     and (v_recruiter is null or r.recruiter_key = v_recruiter)
     and (v_employment is null or coalesce(l.reporting_key, '__unknown__') = v_employment)
     and (
       v_status is null
       or (
         e.first_work_date <= v_status_as_of
         and coalesce((
           select ev.status
             from public.direct_entry_employment_status_events ev
            where ev.entry_id = e.entry_id
              and ev.effective_date <= v_status_as_of
              and not exists (
                select 1
                  from public.direct_entry_employment_status_events replacement
                 where replacement.supersedes_event_id = ev.event_id
              )
            order by ev.effective_date desc, ev.version desc
            limit 1
         ), 'UNKNOWN') = v_status
       )
     );

  return jsonb_build_object(
    'audience', v_audience,
    'facts', v_facts,
    'sources', '[]'::jsonb,
    'latest_runs', '[]'::jsonb,
    'presence', '[]'::jsonb
  );
end;
$function$;

revoke all on function public.direct_entry_reporting_scoped_facts(uuid, uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_reporting_scoped_facts(uuid, uuid, jsonb)
  to service_role;

-- 4d. direct_entry_reporting_team_drill_down (service_role ONLY, identical signature, no legacy external aggregate)
create or replace function public.direct_entry_reporting_team_drill_down(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_bucket_key text,
  p_filters jsonb,
  p_cursor text,
  p_limit integer
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_audience jsonb;
  v_kind text;
  v_filters jsonb := coalesce(p_filters, '{}'::jsonb);
  v_from date;
  v_to date;
  v_project text;
  v_recruiter text;
  v_provider text;
  v_employment text;
  v_team_code text;
  v_bucket_display text;
  v_team_active boolean;
  v_team_id uuid;
  v_limit integer := coalesce(p_limit, 25);
  v_cursor jsonb;
  v_cursor_recruiter text;
  v_cursor_date date;
  v_cursor_entry_id uuid;
  v_rows jsonb;
  v_total bigint;
  v_has_more boolean;
  v_last_recruiter text;
  v_last_date date;
  v_last_entry_id uuid;
  v_legacy jsonb := null;
  v_token text;
  v_decoded text;
  v_padding integer;
begin
  if p_bucket_key is null or p_bucket_key = '' then
    raise exception 'bucket_key is required' using errcode = '22023';
  end if;
  if v_limit < 1 or v_limit > 100 then
    raise exception 'limit is invalid' using errcode = '22023';
  end if;
  if jsonb_typeof(v_filters) <> 'object' then
    raise exception 'filters must be an object' using errcode = '22023';
  end if;
  if exists (
    select 1
      from jsonb_object_keys(v_filters) k
     where k not in ('from', 'to', 'project', 'recruiter', 'provider', 'employment')
  ) then
    raise exception 'drill-down filter is not allowlisted' using errcode = '22023';
  end if;

  v_from := nullif(v_filters->>'from', '')::date;
  v_to := nullif(v_filters->>'to', '')::date;
  if v_from is not null and v_to is not null and v_from > v_to then
    raise exception 'from must not be greater than to' using errcode = '22023';
  end if;
  v_project := nullif(v_filters->>'project', '');
  v_recruiter := nullif(v_filters->>'recruiter', '');
  v_provider := nullif(v_filters->>'provider', '');
  v_employment := nullif(v_filters->>'employment', '');

  if p_cursor is not null then
    if p_cursor = '' or p_cursor !~ '^[A-Za-z0-9_-]+$' then
      raise exception 'cursor is invalid' using errcode = '22023';
    end if;
    v_token := replace(replace(p_cursor, '-', '+'), '_', '/');
    v_padding := (4 - (length(v_token) % 4)) % 4;
    begin
      v_decoded := convert_from(decode(v_token || repeat('=', v_padding), 'base64'), 'UTF8');
      v_cursor := v_decoded::jsonb;
    exception when others then
      raise exception 'cursor is invalid' using errcode = '22023';
    end;
    if jsonb_typeof(v_cursor) <> 'object'
       or (select count(*) from jsonb_object_keys(v_cursor)) <> 3
       or not (v_cursor ? 'recruiter_display')
       or not (v_cursor ? 'business_date')
       or not (v_cursor ? 'entry_id') then
      raise exception 'cursor is invalid' using errcode = '22023';
    end if;
    begin
      v_cursor_recruiter := v_cursor->>'recruiter_display';
      v_cursor_date := (v_cursor->>'business_date')::date;
      v_cursor_entry_id := (v_cursor->>'entry_id')::uuid;
    exception when others then
      raise exception 'cursor is invalid' using errcode = '22023';
    end;
    if v_cursor_recruiter is null or v_cursor_recruiter = '' then
      raise exception 'cursor is invalid' using errcode = '22023';
    end if;
  end if;

  v_audience := public.direct_entry_reporting_resolve_audience(
    p_auth_subject, p_app_user_id
  );
  v_kind := v_audience->>'audience';
  if v_kind <> 'all' then
    raise exception 'team drill-down requires all audience' using errcode = '42501';
  end if;

  if p_bucket_key = 'unknown' then
    v_bucket_display := 'Không xác định';
  elsif p_bucket_key = '__unknown__' or p_bucket_key !~ '^team\.[A-Za-z0-9_-]+$'
     or length(p_bucket_key) < 7 or length(p_bucket_key) > 688 then
    raise exception 'bucket_key is invalid' using errcode = '22023';
  else
    v_token := substring(p_bucket_key from 6);
    v_padding := (4 - (length(v_token) % 4)) % 4;
    begin
      v_decoded := convert_from(
        decode(replace(replace(v_token, '-', '+'), '_', '/') || repeat('=', v_padding), 'base64'),
        'UTF8'
      );
    exception when others then
      raise exception 'bucket_key is invalid' using errcode = '22023';
    end;
    if length(btrim(v_decoded)) not between 1 and 128
       or v_decoded <> btrim(v_decoded)
       or v_decoded ~ '[[:space:][:cntrl:]]'
       or rtrim(replace(replace(regexp_replace(encode(convert_to(v_decoded, 'UTF8'), 'base64'), '\s', '', 'g'), '+', '-'), '/', '_'), '=') <> v_token then
      raise exception 'bucket_key is invalid' using errcode = '22023';
    end if;
    select t.team_id, t.display_name, t.active, t.code
      into v_team_id, v_bucket_display, v_team_active, v_team_code
      from public.teams t
     where t.code = v_decoded;
    if not found then
      raise exception 'bucket_key is invalid' using errcode = '22023';
    end if;
    if not v_team_active then
      v_bucket_display := v_bucket_display || ' (Đã ngừng hoạt động)';
    end if;
  end if;

  with base_filtered as (
    select f.entry_id,
           coalesce((de.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, de.first_work_date) as business_date,
           f.project_display,
           f.recruiter_display,
           f.provider_type_display,
           f.employment_type_display,
           f.recruited_count,
           f.first_work_date
      from public.direct_entry_reporting_facts_v01 f
      join public.direct_entries de
        on de.entry_id = f.entry_id
     where de.deleted_at is null
       and de.voided_at is null
       and de.intake_confirmation_status = 'CONFIRMED'
       and (
         (p_bucket_key = 'unknown' and (f.team_id is null or f.team_code is null))
         or (p_bucket_key <> 'unknown' and f.team_code = v_team_code)
       )
       and (v_from is null or coalesce((de.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, de.first_work_date) >= v_from)
       and (v_to is null or coalesce((de.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, de.first_work_date) <= v_to)
       and (v_project is null or f.project_key = v_project)
       and (v_recruiter is null or f.recruiter_key = v_recruiter)
       and (v_provider is null or f.provider_type_key = v_provider)
       and (v_employment is null or f.employment_type_key = v_employment)
  ), filtered as (
    select f.*
      from base_filtered f
     where p_cursor is null
        or f.recruiter_display > v_cursor_recruiter
        or (f.recruiter_display = v_cursor_recruiter and f.business_date < v_cursor_date)
        or (f.recruiter_display = v_cursor_recruiter and f.business_date = v_cursor_date
            and f.entry_id > v_cursor_entry_id)
  ), ordered as (
    select f.*,
           row_number() over (
             order by f.recruiter_display asc, f.business_date desc, f.entry_id asc
           ) as row_number
      from filtered f
  ), page as (
    select * from ordered where row_number <= v_limit
  )
  select
    coalesce((select jsonb_agg(jsonb_build_object(
      'business_date', to_char(p.business_date, 'YYYY-MM-DD'),
      'project_display', p.project_display,
      'recruiter_display', p.recruiter_display,
      'provider_type_display', p.provider_type_display,
      'employment_type_display', p.employment_type_display,
      'recruited_count', p.recruited_count,
      'first_work_date', to_char(p.first_work_date, 'YYYY-MM-DD')
    ) order by p.row_number) from page p), '[]'::jsonb),
    (select count(*) from base_filtered),
    exists (select 1 from ordered where row_number > v_limit),
    (select p.recruiter_display from page p order by p.row_number desc limit 1),
    (select p.business_date from page p order by p.row_number desc limit 1),
    (select p.entry_id from page p order by p.row_number desc limit 1)
    into v_rows, v_total, v_has_more, v_last_recruiter, v_last_date, v_last_entry_id;

  return jsonb_build_object(
    'bucket', jsonb_build_object('key', p_bucket_key, 'display', v_bucket_display),
    'rows', v_rows,
    'nextCursor', case when v_has_more then
      rtrim(replace(replace(regexp_replace(encode(convert_to(jsonb_build_object(
        'recruiter_display', v_last_recruiter,
        'business_date', to_char(v_last_date, 'YYYY-MM-DD'),
        'entry_id', v_last_entry_id
      )::text, 'UTF8'), 'base64'), '\s', '', 'g'), '+', '-'), '/', '_'), '=')
      else null end,
    'total', v_total,
    'applied', jsonb_build_object(
      'from', v_filters->>'from', 'to', v_filters->>'to',
      'project', v_filters->>'project', 'recruiter', v_filters->>'recruiter',
      'provider', v_filters->>'provider', 'employment', v_filters->>'employment'
    ),
    'legacy_aggregate_total', v_legacy
  );
end;
$function$;

revoke all on function public.direct_entry_reporting_team_drill_down(uuid, uuid, text, jsonb, text, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_reporting_team_drill_down(uuid, uuid, text, jsonb, text, integer)
  to service_role;

-- 4e. direct_entry_reporting_overview (service_role ONLY, identical signature):
--     Keep scoped_base / snapshot_rows / retention_7d / period_balance UNFILTERED
--     (ON + PENDING stays in headcount and mobile arithmetic equations stay 100% exact).
--     Gate ONLY hired_period_rows on intake_confirmation_status = 'CONFIRMED' + effective date.
create or replace function public.direct_entry_reporting_overview(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_from_date date default null,
  p_to_date date default null,
  p_provider text default 'all'
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_today date := public.direct_entry_authorization_date();
  v_authz_managed boolean := false;
  v_has_all boolean := false;
  v_has_team boolean := false;
  v_has_managed boolean := false;
  v_has_recruited boolean := false;
  v_tl_team_id uuid := null;
  v_team_ids uuid[] := array[]::uuid[];
  v_managed_project_ids text[] := array[]::text[];
  v_has_own_cap boolean := false;
  v_link_count integer := 0;
  v_candidate_recruiter_id uuid := null;
  v_recruiter_id uuid := null;
  v_audience_kind text;
  v_granted_scopes text[] := array[]::text[];
  v_is_period_filtered boolean := false;
  v_as_of date;
  v_open_as_of date := null;
  v_period_days integer := null;
  v_provider text;
  v_result jsonb;
begin
  -- 1. Mandatory actor gate (42501 before parameter validation)
  if p_auth_subject is null or p_app_user_id is null then
    raise exception 'REPORTING_OVERVIEW_DENIED' using errcode = '42501';
  end if;

  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  select coalesce(u.authz_managed, false)
    into v_authz_managed
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id
     and u.auth_subject = p_auth_subject
     and u.enabled;

  if not coalesce(v_authz_managed, false) then
    raise exception 'REPORTING_OVERVIEW_DENIED' using errcode = '42501';
  end if;

  -- 2. Scope resolution: all vs union (team U managed U recruited)
  v_has_all :=
    public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_admin', 'ALL', null)
    or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'report_analytics_view', 'ALL', null);

  if v_has_all then
    v_audience_kind := 'all';
    v_granted_scopes := array['all']::text[];
  else
    begin
      v_tl_team_id := public.direct_entry_assert_team_leader_current_team(
        p_auth_subject, p_app_user_id, null
      );
    exception when insufficient_privilege then
      v_tl_team_id := null;
    end;

    select coalesce(array_agg(distinct team_id order by team_id), array[]::uuid[])
      into v_team_ids
      from (
        select v_tl_team_id as team_id
         where v_tl_team_id is not null
        union
        select t.team_id
          from public.teams t
         where t.active
           and t.code <> '__system_vendor__'
           and (
             public.direct_entry_authz__internal_has_paired_capability(
               p_app_user_id, 'entry_team', 'CONTEXT_TEAM', t.team_id::text
             )
             or public.direct_entry_authz__internal_has_paired_capability(
               p_app_user_id, 'report_analytics_view', 'CONTEXT_TEAM', t.team_id::text
             )
           )
      ) tm;

    v_has_team := coalesce(pg_catalog.cardinality(v_team_ids), 0) > 0;

    if public.direct_entry_actor_has_project_assignment(p_app_user_id) then
      select coalesce(array_agg(distinct a.project_id order by a.project_id), array[]::text[])
        into v_managed_project_ids
        from public.direct_entry_project_manager_assignments a
        join public.direct_entry_app_user_recruiter_links l
          on l.recruiter_id = a.manager_recruiter_id
         and l.app_user_id = p_app_user_id
         and l.verified
         and l.is_current
         and not l.suspended_by_account_disable
       where a.is_current
         and a.revoked_at is null
         and public.direct_entry_actor_is_assigned_project_manager(p_app_user_id, a.project_id);
    end if;

    v_has_managed := coalesce(pg_catalog.cardinality(v_managed_project_ids), 0) > 0;

    v_has_own_cap :=
      public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_own', 'OWN', null)
      or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'report_analytics_view', 'OWN', null);

    if v_has_own_cap then
      select count(*)::integer, (pg_catalog.array_agg(l.recruiter_id order by l.link_id))[1]
        into v_link_count, v_candidate_recruiter_id
        from public.direct_entry_app_user_recruiter_links l
       where l.app_user_id = p_app_user_id
         and l.verified
         and l.is_current;

      if v_link_count = 1
         and not exists (
           select 1
             from public.direct_entry_app_user_recruiter_links l2
             join public.direct_entry_app_users u2
               on u2.app_user_id = l2.app_user_id
              and u2.enabled
            where l2.recruiter_id = v_candidate_recruiter_id
              and l2.app_user_id <> p_app_user_id
              and l2.verified
              and l2.is_current
              and not l2.suspended_by_account_disable
         ) then
        select l.recruiter_id
          into v_recruiter_id
          from public.direct_entry_app_user_recruiter_links l
          join public.recruiters r
            on r.recruiter_id = l.recruiter_id
           and r.active
         where l.app_user_id = p_app_user_id
           and l.verified
           and l.is_current
           and not l.suspended_by_account_disable
           and l.valid_from <= v_today
           and (l.valid_to is null or (l.valid_to > l.valid_from and v_today < l.valid_to))
         limit 1;
      end if;
    end if;

    v_has_recruited := v_recruiter_id is not null;

    if not (v_has_team or v_has_managed or v_has_recruited) then
      raise exception 'REPORTING_OVERVIEW_DENIED' using errcode = '42501';
    end if;

    v_audience_kind := case when v_has_team then 'team' else 'own' end;
    if v_has_team then
      v_granted_scopes := pg_catalog.array_append(v_granted_scopes, 'team');
    end if;
    if v_has_managed then
      v_granted_scopes := pg_catalog.array_append(v_granted_scopes, 'managed');
    end if;
    if v_has_recruited then
      v_granted_scopes := pg_catalog.array_append(v_granted_scopes, 'recruited');
    end if;
  end if;

  -- 3. Parameter validation (22023)
  if (p_from_date is null) <> (p_to_date is null) then
    raise exception 'both from_date and to_date must be provided together' using errcode = '22023';
  end if;

  if p_from_date is not null and p_to_date is not null then
    if p_from_date > p_to_date then
      raise exception 'from_date must be <= to_date' using errcode = '22023';
    end if;
    v_is_period_filtered := true;
    v_open_as_of := (p_from_date - 1);
    v_period_days := (p_to_date - p_from_date + 1)::integer;
  end if;

  v_as_of := coalesce(p_to_date, v_today);

  v_provider := coalesce(nullif(pg_catalog.btrim(pg_catalog.lower(p_provider)), ''), 'all');
  if v_provider not in ('all', 'hrp_direct', 'hrp_ctv', 'vendor') then
    raise exception 'invalid provider filter' using errcode = '22023';
  end if;

  -- 4. Single-pass deduplicated aggregation
  with scoped_base as materialized (
    select distinct on (e.entry_id)
      e.entry_id,
      e.first_work_date,
      e.intake_confirmation_status,
      coalesce((e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, e.first_work_date) as effective_recruitment_date,
      e.project_id,
      p.display_name as project_display,
      public.direct_entry_reporting_dim_key(p.display_name) as project_key,
      e.team_id,
      t.code as team_code,
      t.display_name as team_display,
      t.active as team_active,
      e.recruiter_id,
      r.display_name as recruiter_display,
      public.direct_entry_reporting_dim_key(r.display_name) as recruiter_key,
      case
        when e.provider_type = 'vendor' then 'vendor'
        when e.provider_type = 'hrp' and e.collaborator_id is not null then 'hrp_ctv'
        else 'hrp_direct'
      end as channel_key,
      case
        when e.provider_type = 'vendor' then 'Vendor'
        when e.provider_type = 'hrp' and e.collaborator_id is not null then 'HRP CTV'
        else 'HRP Trực tiếp'
      end as channel_display,
      public.direct_entry_reporting_employment_key(e.labor_type) as employment_key,
      public.direct_entry_reporting_employment_display(e.labor_type) as employment_display,
      v_has_all as in_all,
      (not v_has_all and v_has_team and e.team_id = any(v_team_ids)) as in_team,
      (not v_has_all and v_has_managed and e.project_id = any(v_managed_project_ids)) as in_managed,
      (not v_has_all and v_has_recruited and e.recruiter_id = v_recruiter_id) as in_recruited,
      (
        e.intake_confirmation_status = 'CONFIRMED'
        and (
          not v_is_period_filtered
          or (
            coalesce((e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, e.first_work_date) >= p_from_date
            and coalesce((e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, e.first_work_date) <= p_to_date
          )
        )
      ) as is_hired_in_period
    from public.direct_entries e
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
    join public.direct_entry_projects p
      on p.project_id = e.project_id
    join public.recruiters r
      on r.recruiter_id = e.recruiter_id
    left join public.teams t
      on t.team_id = e.team_id
   where s.state = 'SUBMITTED'
     and e.deleted_at is null
     and e.voided_at is null
     and (
       v_has_all
       or (v_has_team and e.team_id = any(v_team_ids))
       or (v_has_managed and e.project_id = any(v_managed_project_ids))
       or (v_has_recruited and e.recruiter_id = v_recruiter_id)
     )
     and (
       v_provider = 'all'
       or (v_provider = 'hrp_direct' and e.provider_type = 'hrp' and e.collaborator_id is null)
       or (v_provider = 'hrp_ctv' and e.provider_type = 'hrp' and e.collaborator_id is not null)
       or (v_provider = 'vendor' and e.provider_type = 'vendor')
     )
   order by e.entry_id
  ),
  hired_period_rows as materialized (
    select *
      from scoped_base sb
     where sb.is_hired_in_period
  ),
  hiring_agg as (
    select
      count(*)::integer as hired_in_period_count,
      case when v_has_all then count(*)::integer else null::integer end as scope_all_count,
      case when v_has_team then count(*) filter (where h.in_team)::integer else null::integer end as scope_team_count,
      case when v_has_managed then count(*) filter (where h.in_managed)::integer else null::integer end as scope_managed_count,
      case when v_has_recruited then count(*) filter (where h.in_recruited)::integer else null::integer end as scope_recruited_count
    from hired_period_rows h
  ),
  daily_counts as (
    select
      h.effective_recruitment_date as hire_date,
      count(*)::integer as day_count
    from hired_period_rows h
    group by h.effective_recruitment_date
  ),
  hiring_pace_agg as (
    select
      ha.hired_in_period_count as total_hired,
      v_period_days as period_days,
      (select count(*)::integer from daily_counts) as active_days_count,
      case
        when v_is_period_filtered then
          round((ha.hired_in_period_count::numeric / v_period_days::numeric), 2)::double precision
        when (select count(*) from daily_counts) > 0 then
          round(
            (ha.hired_in_period_count::numeric / (select count(*)::numeric from daily_counts)),
            2
          )::double precision
        else null::double precision
      end as avg_daily_count,
      coalesce((select max(dc.day_count) from daily_counts dc), 0)::integer as peak_daily_count,
      (
        select pg_catalog.to_char(dc.hire_date, 'YYYY-MM-DD')
          from daily_counts dc
         order by dc.day_count desc, dc.hire_date asc
         limit 1
      ) as peak_date,
      coalesce((
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'date', pg_catalog.to_char(dc.hire_date, 'YYYY-MM-DD'),
            'count', dc.day_count
          )
          order by dc.hire_date asc
        )
          from daily_counts dc
      ), '[]'::jsonb) as daily_series
    from hiring_agg ha
  ),
  active_events as materialized (
    select
      ev.event_id,
      ev.entry_id,
      ev.status,
      ev.effective_date,
      ev.version,
      pg_catalog.lag(ev.status) over (
        partition by ev.entry_id
        order by ev.effective_date asc, ev.version asc
      ) as prev_status
    from public.direct_entry_employment_status_events ev
    join scoped_base ep on ep.entry_id = ev.entry_id
    where ev.effective_date <= v_as_of
      and not exists (
        select 1
          from public.direct_entry_employment_status_events r
         where r.supersedes_event_id = ev.event_id
      )
  ),
  latest_as_of_event as (
    select distinct on (ev.entry_id)
      ev.entry_id,
      ev.status
    from active_events ev
    where ev.effective_date <= v_as_of
    order by ev.entry_id, ev.effective_date desc, ev.version desc
  ),
  snapshot_rows as (
    select
      ep.entry_id,
      case
        when ep.first_work_date > v_as_of then 'FUTURE'
        when latest_ev.status in ('ON', 'UNCONFIRMED', 'OFF') then latest_ev.status
        else 'UNKNOWN'
      end as as_of_status
    from scoped_base ep
    left join latest_as_of_event latest_ev
      on latest_ev.entry_id = ep.entry_id
     and ep.first_work_date <= v_as_of
  ),
  snapshot_agg as (
    select
      count(*) filter (where sr.as_of_status <> 'FUTURE')::integer as eligible_episode_total,
      count(*) filter (where sr.as_of_status = 'ON')::integer as working_count,
      count(*) filter (where sr.as_of_status = 'UNCONFIRMED')::integer as waiting_count,
      count(*) filter (where sr.as_of_status = 'OFF')::integer as left_count,
      count(*) filter (where sr.as_of_status = 'UNKNOWN')::integer as unknown_count,
      count(*) filter (where sr.as_of_status = 'FUTURE')::integer as future_episode_count
    from snapshot_rows sr
  ),
  as_of_distinct_state_events as (
    select
      ev.event_id,
      ev.entry_id,
      ev.status,
      ev.effective_date,
      ev.version,
      pg_catalog.lead(ev.effective_date) over (
        partition by ev.entry_id
        order by ev.effective_date asc, ev.version asc
      ) as next_effective_date
    from active_events ev
    join scoped_base ep on ep.entry_id = ev.entry_id
    where ep.first_work_date <= v_as_of
      and ev.effective_date <= v_as_of
      and (ev.prev_status is null or ev.prev_status <> ev.status)
  ),
  cohort_episodes as (
    select distinct on (dse.entry_id)
      dse.entry_id,
      dse.effective_date as cohort_start_date,
      dse.next_effective_date as first_exit_date,
      (dse.effective_date + 7) as d7_date
    from as_of_distinct_state_events dse
    where dse.status = 'ON'
    order by dse.entry_id, dse.effective_date asc, dse.version asc
  ),
  retention_agg as (
    select
      count(*)::integer as cohort_episode_total,
      count(*) filter (where ce.d7_date <= v_as_of)::integer as matured_count,
      count(*) filter (where ce.d7_date > v_as_of)::integer as immature_count,
      count(*) filter (
        where ce.d7_date <= v_as_of
          and (ce.first_exit_date is null or ce.first_exit_date > ce.d7_date)
      )::integer as retained_count,
      count(*) filter (
        where ce.d7_date <= v_as_of
          and ce.first_exit_date is not null
          and ce.first_exit_date <= ce.d7_date
      )::integer as exited_count
    from cohort_episodes ce
  ),
  latest_open_event as (
    select distinct on (ev.entry_id)
      ev.entry_id,
      ev.status
    from active_events ev
    where v_is_period_filtered
      and ev.effective_date <= v_open_as_of
    order by ev.entry_id, ev.effective_date desc, ev.version desc
  ),
  opening_snapshot_rows as (
    select
      ep.entry_id,
      case
        when not v_is_period_filtered then null
        when ep.first_work_date > v_open_as_of then 'FUTURE'
        when open_ev.status in ('ON', 'UNCONFIRMED', 'OFF') then open_ev.status
        else 'UNKNOWN'
      end as open_status
    from scoped_base ep
    left join latest_open_event open_ev
      on open_ev.entry_id = ep.entry_id
     and v_is_period_filtered
     and ep.first_work_date <= v_open_as_of
  ),
  latest_close_event as (
    select distinct on (ev.entry_id)
      ev.entry_id,
      ev.status
    from active_events ev
    where v_is_period_filtered
      and ev.effective_date <= p_to_date
    order by ev.entry_id, ev.effective_date desc, ev.version desc
  ),
  closing_snapshot_rows as (
    select
      ep.entry_id,
      case
        when not v_is_period_filtered then null
        when ep.first_work_date > p_to_date then 'FUTURE'
        when close_ev.status in ('ON', 'UNCONFIRMED', 'OFF') then close_ev.status
        else 'UNKNOWN'
      end as close_status
    from scoped_base ep
    left join latest_close_event close_ev
      on close_ev.entry_id = ep.entry_id
     and v_is_period_filtered
     and ep.first_work_date <= p_to_date
  ),
  opening_snapshot_agg as (
    select
      count(*) filter (where osr.open_status is not null and osr.open_status <> 'FUTURE')::integer as eligible_episode_total,
      count(*) filter (where osr.open_status = 'ON')::integer as on_count,
      count(*) filter (where osr.open_status = 'UNCONFIRMED')::integer as unconfirmed_count,
      count(*) filter (where osr.open_status = 'OFF')::integer as off_count,
      count(*) filter (where osr.open_status = 'UNKNOWN')::integer as unknown_count
    from opening_snapshot_rows osr
  ),
  closing_snapshot_agg as (
    select
      count(*) filter (where csr.close_status is not null and csr.close_status <> 'FUTURE')::integer as eligible_episode_total,
      count(*) filter (where csr.close_status = 'ON')::integer as on_count,
      count(*) filter (where csr.close_status = 'UNCONFIRMED')::integer as unconfirmed_count,
      count(*) filter (where csr.close_status = 'OFF')::integer as off_count,
      count(*) filter (where csr.close_status = 'UNKNOWN')::integer as unknown_count
    from closing_snapshot_rows csr
  ),
  latest_pre_period_event as (
    select distinct on (ev.entry_id)
      ev.entry_id,
      ev.event_id,
      ev.status
    from active_events ev
    where v_is_period_filtered
      and ev.effective_date < p_from_date
    order by ev.entry_id, ev.effective_date desc, ev.version desc
  ),
  first_in_period_event as (
    select distinct on (ev.entry_id)
      ev.entry_id,
      ev.event_id,
      ev.status
    from active_events ev
    where v_is_period_filtered
      and ev.effective_date >= p_from_date
      and ev.effective_date <= p_to_date
    order by ev.entry_id, ev.effective_date asc, ev.version asc
  ),
  balance_episode_base as (
    select
      ep.entry_id,
      (ep.first_work_date >= p_from_date) as is_new_in_period,
      case
        when ep.first_work_date < p_from_date then null
        when pre_ev.status in ('ON', 'UNCONFIRMED', 'OFF') then pre_ev.status
        when first_in_period_ev.status in ('ON', 'UNCONFIRMED', 'OFF') then first_in_period_ev.status
        else 'UNKNOWN'
      end as new_entry_status,
      case
        when ep.first_work_date >= p_from_date
             and pre_ev.event_id is null
             and first_in_period_ev.event_id is not null then first_in_period_ev.event_id
        else null
      end as consumed_initial_event_id
    from scoped_base ep
    left join latest_pre_period_event pre_ev
      on pre_ev.entry_id = ep.entry_id
     and ep.first_work_date >= p_from_date
    left join first_in_period_event first_in_period_ev
      on first_in_period_ev.entry_id = ep.entry_id
     and ep.first_work_date >= p_from_date
    where v_is_period_filtered
      and ep.first_work_date <= p_to_date
  ),
  balance_new_agg as (
    select
      count(*) filter (where b.is_new_in_period)::integer as new_total_count,
      count(*) filter (where b.is_new_in_period and b.new_entry_status = 'ON')::integer as new_on_count,
      count(*) filter (where b.is_new_in_period and b.new_entry_status = 'UNCONFIRMED')::integer as new_unconfirmed_count,
      count(*) filter (where b.is_new_in_period and b.new_entry_status = 'OFF')::integer as new_off_count,
      count(*) filter (where b.is_new_in_period and b.new_entry_status = 'UNKNOWN')::integer as new_unknown_count
    from balance_episode_base b
  ),
  balance_transition_steps as (
    select
      case when ev.prev_status in ('ON', 'UNCONFIRMED', 'OFF') then ev.prev_status else 'UNKNOWN' end as from_status,
      case when ev.status in ('ON', 'UNCONFIRMED', 'OFF') then ev.status else 'UNKNOWN' end as to_status
    from balance_episode_base b
    join active_events ev on ev.entry_id = b.entry_id
    where ev.effective_date >= p_from_date
      and ev.effective_date <= p_to_date
      and (b.consumed_initial_event_id is null or ev.event_id <> b.consumed_initial_event_id)
  ),
  balance_flows_agg as (
    select
      count(*) filter (where s.from_status <> 'ON' and s.to_status = 'ON')::integer as on_trans_in,
      count(*) filter (where s.from_status = 'ON' and s.to_status <> 'ON')::integer as on_trans_out,
      count(*) filter (where s.from_status <> 'UNCONFIRMED' and s.to_status = 'UNCONFIRMED')::integer as unconfirmed_trans_in,
      count(*) filter (where s.from_status = 'UNCONFIRMED' and s.to_status <> 'UNCONFIRMED')::integer as unconfirmed_trans_out,
      count(*) filter (where s.from_status <> 'OFF' and s.to_status = 'OFF')::integer as off_trans_in,
      count(*) filter (where s.from_status = 'OFF' and s.to_status <> 'OFF')::integer as off_trans_out,
      count(*) filter (where s.from_status <> 'UNKNOWN' and s.to_status = 'UNKNOWN')::integer as unknown_trans_in,
      count(*) filter (where s.from_status = 'UNKNOWN' and s.to_status <> 'UNKNOWN')::integer as unknown_trans_out
    from balance_transition_steps s
  ),
  channel_breakdown as (
    select
      h.channel_key as key,
      max(h.channel_display) as display,
      count(*)::integer as cnt
    from hired_period_rows h
    group by h.channel_key
  ),
  project_breakdown as (
    select
      h.project_id,
      max(h.project_key) as key,
      max(h.project_display collate "C") as display,
      count(*)::integer as cnt
    from hired_period_rows h
    group by h.project_id
  ),
  team_breakdown as (
    select
      h.team_id,
      case
        when nullif(pg_catalog.btrim(coalesce(h.team_code, '')), '') is null then 'unknown'
        else pg_catalog.lower(pg_catalog.btrim(h.team_code))
      end as key,
      case
        when nullif(pg_catalog.btrim(coalesce(h.team_code, '')), '') is null then 'Chưa phân nhóm / Không xác định'
        else coalesce(nullif(pg_catalog.btrim(h.team_display), ''), pg_catalog.btrim(h.team_code))
      end as display,
      case
        when nullif(pg_catalog.btrim(coalesce(h.team_code, '')), '') is null then null::boolean
        else coalesce(h.team_active, true)
      end as active,
      count(*)::integer as cnt
    from hired_period_rows h
    group by
      h.team_id,
      case
        when nullif(pg_catalog.btrim(coalesce(h.team_code, '')), '') is null then 'unknown'
        else pg_catalog.lower(pg_catalog.btrim(h.team_code))
      end,
      case
        when nullif(pg_catalog.btrim(coalesce(h.team_code, '')), '') is null then 'Chưa phân nhóm / Không xác định'
        else coalesce(nullif(pg_catalog.btrim(h.team_display), ''), pg_catalog.btrim(h.team_code))
      end,
      case
        when nullif(pg_catalog.btrim(coalesce(h.team_code, '')), '') is null then null::boolean
        else coalesce(h.team_active, true)
      end
  ),
  recruiter_breakdown as (
    select
      h.recruiter_id,
      max(h.recruiter_key) as key,
      max(h.recruiter_display collate "C") as display,
      count(*)::integer as cnt
    from hired_period_rows h
    group by h.recruiter_id
  ),
  employment_breakdown as (
    select
      h.employment_key as key,
      max(h.employment_display collate "C") as display,
      count(*)::integer as cnt
    from hired_period_rows h
    group by h.employment_key
  )
  select pg_catalog.jsonb_build_object(
    'meta', pg_catalog.jsonb_build_object(
      'as_of_date', pg_catalog.to_char(v_as_of, 'YYYY-MM-DD'),
      'from_date', case when v_is_period_filtered then pg_catalog.to_char(p_from_date, 'YYYY-MM-DD') else null end,
      'to_date', case when v_is_period_filtered then pg_catalog.to_char(p_to_date, 'YYYY-MM-DD') else null end,
      'is_period_filtered', v_is_period_filtered,
      'provider', v_provider,
      'audience_kind', v_audience_kind,
      'granted_scopes', pg_catalog.to_jsonb(v_granted_scopes)
    ),
    'kpi', pg_catalog.jsonb_build_object(
      'hired_in_period_count', ha.hired_in_period_count,
      'scope_counts', pg_catalog.jsonb_build_object(
        'all', ha.scope_all_count,
        'team', ha.scope_team_count,
        'managed', ha.scope_managed_count,
        'recruited', ha.scope_recruited_count
      ),
      'eligible_episode_total', sa.eligible_episode_total,
      'working_count', sa.working_count,
      'waiting_count', sa.waiting_count,
      'left_count', sa.left_count,
      'unknown_count', sa.unknown_count,
      'future_episode_count', sa.future_episode_count,
      'working_rate_pct', case
        when sa.eligible_episode_total > 0 then
          round((sa.working_count::numeric * 100.0) / sa.eligible_episode_total::numeric, 1)::double precision
        else null::double precision
      end,
      'retention_7d', pg_catalog.jsonb_build_object(
        'checkpoint_days', 7,
        'cohort_episode_total', ra.cohort_episode_total,
        'matured_count', ra.matured_count,
        'immature_count', ra.immature_count,
        'retained_count', ra.retained_count,
        'exited_count', ra.exited_count,
        'rate_pct', case
          when ra.matured_count > 0 then
            round((ra.retained_count::numeric * 100.0) / ra.matured_count::numeric, 1)::double precision
          else null::double precision
        end
      )
    ),
    'period_balance', case
      when v_is_period_filtered then
        pg_catalog.jsonb_build_object(
          'applicable', true,
          'reason', null,
          'from_date', pg_catalog.to_char(p_from_date, 'YYYY-MM-DD'),
          'to_date', pg_catalog.to_char(p_to_date, 'YYYY-MM-DD'),
          'opening_as_of_date', pg_catalog.to_char(v_open_as_of, 'YYYY-MM-DD'),
          'closing_as_of_date', pg_catalog.to_char(p_to_date, 'YYYY-MM-DD'),
          'opening_eligible_total', osa.eligible_episode_total,
          'new_episode_total', bna.new_total_count,
          'transition_inflow_total', (bfa.on_trans_in + bfa.unconfirmed_trans_in + bfa.off_trans_in + bfa.unknown_trans_in),
          'transition_outflow_total', (bfa.on_trans_out + bfa.unconfirmed_trans_out + bfa.off_trans_out + bfa.unknown_trans_out),
          'net_eligible_change', bna.new_total_count,
          'closing_eligible_total', csa.eligible_episode_total,
          'by_status', pg_catalog.jsonb_build_object(
            'on', pg_catalog.jsonb_build_object(
              'opening_count', osa.on_count,
              'new_episode_inflow_count', bna.new_on_count,
              'transition_inflow_count', bfa.on_trans_in,
              'outflow_count', bfa.on_trans_out,
              'net_change', (bna.new_on_count + bfa.on_trans_in) - bfa.on_trans_out,
              'closing_count', csa.on_count
            ),
            'unconfirmed', pg_catalog.jsonb_build_object(
              'opening_count', osa.unconfirmed_count,
              'new_episode_inflow_count', bna.new_unconfirmed_count,
              'transition_inflow_count', bfa.unconfirmed_trans_in,
              'outflow_count', bfa.unconfirmed_trans_out,
              'net_change', (bna.new_unconfirmed_count + bfa.unconfirmed_trans_in) - bfa.unconfirmed_trans_out,
              'closing_count', csa.unconfirmed_count
            ),
            'off', pg_catalog.jsonb_build_object(
              'opening_count', osa.off_count,
              'new_episode_inflow_count', bna.new_off_count,
              'transition_inflow_count', bfa.off_trans_in,
              'outflow_count', bfa.off_trans_out,
              'net_change', (bna.new_off_count + bfa.off_trans_in) - bfa.off_trans_out,
              'closing_count', csa.off_count
            ),
            'unknown', pg_catalog.jsonb_build_object(
              'opening_count', osa.unknown_count,
              'new_episode_inflow_count', bna.new_unknown_count,
              'transition_inflow_count', bfa.unknown_trans_in,
              'outflow_count', bfa.unknown_trans_out,
              'net_change', (bna.new_unknown_count + bfa.unknown_trans_in) - bfa.unknown_trans_out,
              'closing_count', csa.unknown_count
            )
          )
        )
      else
        pg_catalog.jsonb_build_object(
          'applicable', false,
          'reason', 'all_time',
          'from_date', null,
          'to_date', null
        )
    end,
    'hiring_pace', pg_catalog.jsonb_build_object(
      'total_hired', hpa.total_hired,
      'period_days', hpa.period_days,
      'active_days_count', hpa.active_days_count,
      'avg_daily_count', hpa.avg_daily_count,
      'peak_daily_count', hpa.peak_daily_count,
      'peak_date', hpa.peak_date,
      'daily_series', hpa.daily_series
    ),
    'breakdowns', pg_catalog.jsonb_build_object(
      'by_channel', coalesce((
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'key', cb.key,
            'display', cb.display,
            'count', cb.cnt,
            'share_pct', case
              when ha.hired_in_period_count > 0 then
                round((cb.cnt::numeric * 100.0) / ha.hired_in_period_count::numeric, 1)::double precision
              else null::double precision
            end
          )
          order by cb.cnt desc, cb.key asc
        )
          from channel_breakdown cb
      ), '[]'::jsonb),
      'by_project', coalesce((
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'project_id', pb.project_id,
            'key', pb.key,
            'display', pb.display,
            'count', pb.cnt,
            'share_pct', case
              when ha.hired_in_period_count > 0 then
                round((pb.cnt::numeric * 100.0) / ha.hired_in_period_count::numeric, 1)::double precision
              else null::double precision
            end
          )
          order by pb.cnt desc, pb.display collate "C" asc, pb.project_id asc
        )
          from project_breakdown pb
      ), '[]'::jsonb),
      'by_team', coalesce((
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'team_id', tb.team_id,
            'key', tb.key,
            'display', tb.display,
            'active', tb.active,
            'count', tb.cnt,
            'share_pct', case
              when ha.hired_in_period_count > 0 then
                round((tb.cnt::numeric * 100.0) / ha.hired_in_period_count::numeric, 1)::double precision
              else null::double precision
            end
          )
          order by tb.cnt desc, tb.key collate "C" asc, tb.team_id asc nulls first
        )
          from team_breakdown tb
      ), '[]'::jsonb),
      'by_recruiter', coalesce((
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'recruiter_id', rb.recruiter_id,
            'key', rb.key,
            'display', rb.display,
            'count', rb.cnt,
            'share_pct', case
              when ha.hired_in_period_count > 0 then
                round((rb.cnt::numeric * 100.0) / ha.hired_in_period_count::numeric, 1)::double precision
              else null::double precision
            end
          )
          order by rb.cnt desc, rb.display collate "C" asc, rb.recruiter_id asc
        )
          from recruiter_breakdown rb
      ), '[]'::jsonb),
      'by_employment', coalesce((
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'key', eb.key,
            'display', eb.display,
            'count', eb.cnt,
            'share_pct', case
              when ha.hired_in_period_count > 0 then
                round((eb.cnt::numeric * 100.0) / ha.hired_in_period_count::numeric, 1)::double precision
              else null::double precision
            end
          )
          order by eb.cnt desc, eb.key collate "C" asc
        )
          from employment_breakdown eb
      ), '[]'::jsonb)
    )
  )
    into v_result
    from hiring_agg ha
    cross join hiring_pace_agg hpa
    cross join snapshot_agg sa
    cross join retention_agg ra
    cross join opening_snapshot_agg osa
    cross join closing_snapshot_agg csa
    cross join balance_new_agg bna
    cross join balance_flows_agg bfa;

  return v_result;
end;
$function$;

revoke all on function public.direct_entry_reporting_overview(uuid, uuid, date, date, text)
  from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_reporting_overview(uuid, uuid, date, date, text)
  to service_role;

-- 4f. partner_vendor_recruitment_summary (service_role ONLY, identical signature)
create or replace function public.partner_vendor_recruitment_summary(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_date_from date default null,
  p_date_to date default null,
  p_project_id text default null,
  p_group_by text default 'month'
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_pa public.partner_accounts%rowtype;
  v_vendor_id text;
  v_vendor_name text;
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_group_by text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_group_by, 'month')));
  v_total integer := 0;
  v_on integer := 0;
  v_off integer := 0;
  v_unconfirmed integer := 0;
  v_by_project jsonb := '[]'::jsonb;
  v_by_period jsonb := '[]'::jsonb;
  v_available_projects jsonb := '[]'::jsonb;
begin
  v_pa := public.partner__internal_assert_partner_session(p_auth_subject, p_app_user_id, true, 'VENDOR');
  v_vendor_id := v_pa.vendor_id;

  if v_group_by not in ('day', 'month') then
    raise exception 'PARTNER_GROUP_BY_INVALID' using errcode = '22023';
  end if;
  if p_date_from is not null and p_date_to is not null and p_date_from > p_date_to then
    raise exception 'PARTNER_DATE_RANGE_INVALID' using errcode = '22023';
  end if;

  select v.display_name
    into v_vendor_name
    from public.vendors v
   where v.vendor_id = v_vendor_id;

  with vendor_scope_all as (
    select
      e.entry_id,
      e.project_id,
      coalesce(pr.display_name, e.project_id) as project_name,
      e.first_work_date,
      coalesce((e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, e.first_work_date) as effective_recruitment_date,
      coalesce(st.status, 'UNCONFIRMED') as employment_status
    from public.direct_entries e
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
    left join public.direct_entry_projects pr
      on pr.project_id = e.project_id
    left join lateral (
      select ev.status
        from public.direct_entry_employment_status_events ev
       where ev.entry_id = e.entry_id
       order by ev.version desc
       limit 1
    ) st on true
    where e.provider_type = 'vendor'
      and e.vendor_id = v_vendor_id
      and e.vendor_id is not null
      and e.vendor_id <> '__system_vendor__'
      and s.state = 'SUBMITTED'
      and e.deleted_at is null
      and e.voided_at is null
      and e.intake_confirmation_status = 'CONFIRMED'
  ),
  filtered_entries as (
    select
      vs.*,
      case
        when v_group_by = 'day' then pg_catalog.to_char(vs.effective_recruitment_date, 'YYYY-MM-DD')
        else pg_catalog.to_char(pg_catalog.date_trunc('month', vs.effective_recruitment_date)::date, 'YYYY-MM')
      end as period_key
    from vendor_scope_all vs
    where (p_date_from is null or vs.effective_recruitment_date >= p_date_from)
      and (p_date_to is null or vs.effective_recruitment_date <= p_date_to)
      and (v_project_id is null or vs.project_id = v_project_id)
  )
  select
    count(*)::integer,
    count(*) filter (where fe.employment_status = 'ON')::integer,
    count(*) filter (where fe.employment_status = 'OFF')::integer,
    count(*) filter (where fe.employment_status = 'UNCONFIRMED')::integer,
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'project_id', bp.project_id,
          'project_name', bp.project_name,
          'total_workers', bp.total_workers,
          'on_count', bp.on_count,
          'off_count', bp.off_count,
          'unconfirmed_count', bp.unconfirmed_count
        )
        order by bp.total_workers desc, bp.project_name asc, bp.project_id asc
      )
      from (
        select
          fe2.project_id,
          fe2.project_name,
          count(*)::integer as total_workers,
          count(*) filter (where fe2.employment_status = 'ON')::integer as on_count,
          count(*) filter (where fe2.employment_status = 'OFF')::integer as off_count,
          count(*) filter (where fe2.employment_status = 'UNCONFIRMED')::integer as unconfirmed_count
        from filtered_entries fe2
        group by fe2.project_id, fe2.project_name
      ) bp
    ), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'period_key', per.period_key,
          'total_workers', per.total_workers,
          'on_count', per.on_count,
          'off_count', per.off_count,
          'unconfirmed_count', per.unconfirmed_count
        )
        order by per.period_key asc
      )
      from (
        select
          fe3.period_key,
          count(*)::integer as total_workers,
          count(*) filter (where fe3.employment_status = 'ON')::integer as on_count,
          count(*) filter (where fe3.employment_status = 'OFF')::integer as off_count,
          count(*) filter (where fe3.employment_status = 'UNCONFIRMED')::integer as unconfirmed_count
        from filtered_entries fe3
        group by fe3.period_key
      ) per
    ), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'project_id', ap.project_id,
          'project_name', ap.project_name,
          'worker_count', ap.worker_count
        )
        order by ap.project_name asc, ap.project_id asc
      )
      from (
        select
          vs2.project_id,
          vs2.project_name,
          count(*)::integer as worker_count
        from vendor_scope_all vs2
        group by vs2.project_id, vs2.project_name
      ) ap
    ), '[]'::jsonb)
  into
    v_total,
    v_on,
    v_off,
    v_unconfirmed,
    v_by_project,
    v_by_period,
    v_available_projects
  from filtered_entries fe;

  return pg_catalog.jsonb_build_object(
    'vendor_id', v_vendor_id,
    'vendor_name', v_vendor_name,
    'date_from', case when p_date_from is null then null else p_date_from::text end,
    'date_to', case when p_date_to is null then null else p_date_to::text end,
    'project_id', v_project_id,
    'group_by', v_group_by,
    'total_workers', coalesce(v_total, 0),
    'on_count', coalesce(v_on, 0),
    'off_count', coalesce(v_off, 0),
    'unconfirmed_count', coalesce(v_unconfirmed, 0),
    'by_project', v_by_project,
    'by_period', v_by_period,
    'available_projects', v_available_projects
  );
end;
$function$;

revoke all on function public.partner_vendor_recruitment_summary(uuid, uuid, date, date, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.partner_vendor_recruitment_summary(uuid, uuid, date, date, text, text)
  to service_role;

-- ---------------------------------------------------------------------------
-- 5. Additive Directory Fields + 6 New service_role worker_identity_* RPCs
-- ---------------------------------------------------------------------------

-- 5a. direct_entry_list_workers_search (internal, revoked from ALL incl. service_role, exact 13-arg signature)
create or replace function public.direct_entry_list_workers_search(
  p_search text,
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_scope text,
  p_project_id text,
  p_recruiter_id uuid,
  p_employment_status text,
  p_cursor text,
  p_page_size integer,
  p_first_work_date_from date,
  p_first_work_date_to date,
  p_provider_type text,
  p_labor_type text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_audience jsonb;
  v_scope text;
  v_recruiter_ids uuid[];
  v_project_ids text[];
  v_view_pii boolean;
  v_view_payment boolean;
  v_is_full_admin boolean := false;
  v_team_leader_team_id uuid;
  v_page_size integer;
  v_cursor_stamp timestamptz;
  v_cursor_id uuid;
  v_scanned integer;
  v_items jsonb;
  v_next_cursor text;
  v_summary jsonb;
  v_team_id uuid;
begin
  v_audience := public.direct_entry_worker_directory_audience(
    p_auth_subject, p_app_user_id, p_scope, p_project_id
  );
  begin
    perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);
    v_is_full_admin := true;
  exception when insufficient_privilege then
    null;
  end;
  begin
    v_team_leader_team_id := public.direct_entry_assert_team_leader_current_team(
      p_auth_subject, p_app_user_id, null
    );
  exception when insufficient_privilege then
    v_team_leader_team_id := null;
  end;
  v_scope := v_audience->>'scope';
  v_team_id := nullif(v_audience->>'team_id', '')::uuid;
  v_view_pii := true;
  v_view_payment := true;
  v_recruiter_ids := case
    when pg_catalog.jsonb_array_length(v_audience->'recruiter_ids') = 0 then null
    else array(select pg_catalog.jsonb_array_elements_text(v_audience->'recruiter_ids')::uuid)
  end;
  v_project_ids := case
    when pg_catalog.jsonb_array_length(v_audience->'project_ids') = 0 then null
    else array(select pg_catalog.jsonb_array_elements_text(v_audience->'project_ids'))
  end;

  v_page_size := coalesce(p_page_size, 25);
  if v_page_size < 1 or v_page_size > 100 then
    raise exception 'invalid page size' using errcode = '22023';
  end if;
  if p_employment_status is not null
     and p_employment_status not in ('UNCONFIRMED', 'ON', 'OFF') then
    raise exception 'invalid employment status filter' using errcode = '22023';
  end if;
  p_provider_type := nullif(pg_catalog.btrim(p_provider_type), '');
  if p_provider_type is not null
     and p_provider_type not in ('hrp', 'hrp_direct', 'hrp_ctv', 'vendor') then
    raise exception 'invalid provider type filter' using errcode = '22023';
  end if;
  p_labor_type := nullif(pg_catalog.btrim(p_labor_type), '');
  if p_labor_type is not null
     and p_labor_type !~ '^[A-Z][A-Z0-9_]{0,63}$' then
    raise exception 'invalid labor type filter' using errcode = '22023';
  end if;
  if p_first_work_date_from is not null
     and p_first_work_date_to is not null
     and p_first_work_date_from > p_first_work_date_to then
    raise exception 'invalid first work date range' using errcode = '22023';
  end if;
  if p_cursor is not null then
    if p_cursor !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}Z\|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'invalid cursor' using errcode = '22023';
    end if;
    v_cursor_stamp := pg_catalog.split_part(p_cursor, '|', 1)::timestamptz;
    v_cursor_id := pg_catalog.split_part(p_cursor, '|', 2)::uuid;
  end if;

  p_search := nullif(pg_catalog.btrim(p_search), '');
  if p_search is not null and
     (pg_catalog.char_length(p_search) > 100 or p_search ~ '[[:cntrl:]]') then
    raise exception 'invalid worker search' using errcode = '22023';
  end if;

  with candidates as (
    select e.entry_id,
           e.created_at,
           e.version,
           e.project_id,
           e.team_id,
           e.created_by_user_id,
           e.first_work_date,
           e.employee_code,
           e.worker_details,
           e.recruiter_id,
           e.provider_type,
           e.collaborator_id,
           col.display_name as collaborator_display_name,
           e.labor_type,
           (select lt.display_name from public.direct_entry_labor_types lt
             where lt.labor_type_key = e.labor_type) as labor_type_display,
           s.state,
           pr.display_name as project_display,
           rc.display_name as recruiter_display,
           st.status as employment_status,
           pay.state as payment_state,
           pay.account_number,
           pay.bank_id,
           pay.account_holder_name,
           pay.version as payment_version,
           e.worker_id,
           wp.worker_code,
           e.intake_confirmation_status,
           e.intake_confirmed_at,
           e.transfer_source_entry_id
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
      join public.direct_entry_projects pr
        on pr.project_id = e.project_id
      join public.recruiters rc
        on rc.recruiter_id = e.recruiter_id
      left join public.worker_profiles wp
        on wp.worker_id = e.worker_id
      left join public.collaborators col
        on col.collaborator_id = e.collaborator_id
      left join lateral (
        select ev.status
          from public.direct_entry_employment_status_events ev
         where ev.entry_id = e.entry_id
         order by ev.version desc
         limit 1
      ) st on true
      left join public.direct_entry_payments pay
        on pay.entry_id = e.entry_id
     where e.deleted_at is null and e.voided_at is null
       and s.state = 'SUBMITTED'
       and (
         v_scope = 'all'
         or (v_scope = 'recruited' and e.recruiter_id = any(v_recruiter_ids))
         or (v_scope = 'managed' and e.project_id = any(v_project_ids))
         or (v_scope = 'team' and e.team_id = v_team_id)
       )
       and (p_project_id is null or e.project_id = p_project_id)
       and (p_recruiter_id is null or e.recruiter_id = p_recruiter_id)
       and (p_employment_status is null or st.status = p_employment_status)
       and (p_first_work_date_from is null or e.first_work_date >= p_first_work_date_from)
       and (p_first_work_date_to is null or e.first_work_date <= p_first_work_date_to)
       and (
         p_provider_type is null
         or (p_provider_type = 'hrp' and e.provider_type = 'hrp')
         or (p_provider_type = 'hrp_direct' and e.provider_type = 'hrp' and e.collaborator_id is null)
         or (p_provider_type = 'hrp_ctv' and e.provider_type = 'hrp' and e.collaborator_id is not null)
         or (p_provider_type = 'vendor' and e.provider_type = 'vendor')
       )
       and (p_labor_type is null or e.labor_type = p_labor_type)
       and (p_search is null
         or pg_catalog.strpos(pg_catalog.lower(coalesce(e.worker_details->>'display_name', '')), pg_catalog.lower(p_search)) > 0
         or pg_catalog.strpos(pg_catalog.lower(coalesce(e.employee_code, '')), pg_catalog.lower(p_search)) > 0
         or pg_catalog.strpos(pg_catalog.lower(coalesce(wp.worker_code, '')), pg_catalog.lower(p_search)) > 0)
  ),
  summary as (
    select count(*)::bigint as total_workers,
           count(distinct project_id)::bigint as project_count,
           count(distinct recruiter_id)::bigint as recruiter_count
      from candidates
  ),
  page as (
    select c.*,
           pg_catalog.to_char(c.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
             || '|' || c.entry_id::text as cursor
      from candidates c
     where v_cursor_stamp is null
        or (c.created_at, c.entry_id) < (v_cursor_stamp, v_cursor_id)
     order by c.created_at desc, c.entry_id desc
     limit v_page_size + 1
  ),
  trimmed as (
    select * from page order by created_at desc, entry_id desc limit v_page_size
  )
  select
    (select count(*)::int from page),
    (
      select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'entry_id', t.entry_id,
               'entry_version', t.version,
               'submission_state', t.state,
               'employee_code', t.employee_code,
               'display_name', t.worker_details->>'display_name',
               'project_id', t.project_id,
               'project_display', t.project_display,
               'first_work_date', pg_catalog.to_char(t.first_work_date, 'YYYY-MM-DD'),
               'labor_type', t.labor_type,
               'labor_type_display', t.labor_type_display,
               'employment_status', t.employment_status,
               'recruiter_id', t.recruiter_id,
               'recruiter_display', t.recruiter_display,
               'provider_type', t.provider_type,
               'collaborator_id', t.collaborator_id,
               'collaborator_display_name', t.collaborator_display_name,
               'worker_id', t.worker_id,
               'worker_code', t.worker_code,
               'intake_confirmation_status', t.intake_confirmation_status,
               'intake_confirmed_at', case
                 when t.intake_confirmed_at is not null
                   then pg_catalog.to_char(t.intake_confirmed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
                 else null
               end,
               'transfer_source_entry_id', t.transfer_source_entry_id,
               'payment', case
                 when v_view_payment and t.payment_state is not null then pg_catalog.jsonb_build_object(
                   'state', t.payment_state,
                   'account_number', t.account_number,
                   'bank_id', t.bank_id,
                   'account_holder_name', t.account_holder_name,
                   'version', t.payment_version
                 )
                 else null
               end,
               'pending_request', case when pr.request_id is null then null else pg_catalog.jsonb_build_object(
                 'request_id', pr.request_id,
                 'state', 'PENDING',
                 'version', pr.version
               ) end,
               'last_decision', case when ld.state is null then null else pg_catalog.jsonb_build_object(
                 'state', ld.state,
                 'decided_at', pg_catalog.to_char(ld.decided_at at time zone 'UTC', 'YYYY-MM-DD')
                   || 'T' || pg_catalog.to_char(ld.decided_at at time zone 'UTC', 'HH24:MI:SS.US')
                   || 'Z'
               ) end,
               'is_project_manager',
                 public.direct_entry_actor_is_assigned_project_manager(p_app_user_id, t.project_id),
               'allowed_actions', pg_catalog.jsonb_build_object(
                 'view', true,
                 'view_pii', v_view_pii,
                 'view_payment', v_view_payment,
                 'direct_edit', public.direct_entry_resolve_direct_edit_authority(
                   p_auth_subject, p_app_user_id, t.created_by_user_id, t.team_id,
                   t.project_id, v_is_full_admin, v_team_leader_team_id
                 ) is not null,
                 'propose_change',
                   public.direct_entry_actor_is_assigned_project_manager(p_app_user_id, t.project_id),
                 'propose_change_code', case
                   when public.direct_entry_actor_is_assigned_project_manager(
                     p_app_user_id, t.project_id
                   ) then null
                   else 'NOT_PROJECT_MANAGER'
                 end
               )
             ) order by t.created_at desc, t.entry_id desc), '[]'::jsonb)
        from trimmed t
        left join lateral (
          select r.request_id, r.version
            from public.direct_entry_change_requests r
            join public.direct_entry_change_request_items i
              on i.request_id = r.request_id
           where i.entry_id = t.entry_id
             and r.state = 'PENDING'
           order by r.created_at desc, r.request_id desc
           limit 1
        ) pr on true
        left join lateral (
          select r.state, r.decided_at
            from public.direct_entry_change_requests r
            join public.direct_entry_change_request_items i
              on i.request_id = r.request_id
           where i.entry_id = t.entry_id
             and r.state in ('APPROVED', 'REJECTED')
           order by r.decided_at desc nulls last, r.request_id desc
           limit 1
        ) ld on true
    ),
    (
      select t.cursor from trimmed t
       order by t.created_at asc, t.entry_id asc
       limit 1
    ),
    (
      select pg_catalog.jsonb_build_object(
        'total_workers', s.total_workers,
        'project_count', s.project_count,
        'recruiter_count', s.recruiter_count
      ) from summary s
    )
  into v_scanned, v_items, v_next_cursor, v_summary;

  return pg_catalog.jsonb_build_object(
    'items', v_items,
    'scope', v_scope,
    'page_size', v_page_size,
    'has_more', v_scanned > v_page_size,
    'next_cursor', case when v_scanned > v_page_size then v_next_cursor else null end,
    'summary', v_summary,
    'authorization_date', public.direct_entry_authorization_date()
  );
end;
$function$;

revoke all on function public.direct_entry_list_workers_search(
  text, uuid, uuid, text, text, uuid, text, text, integer, date, date, text, text
) from public, anon, authenticated, service_role;

-- 5b. Exact 0-or-1 row scoped directory lookup for PM deep-link (/direct-entry/workers?scope=managed&project_id=A&entry_id=entryA)
create or replace function public.worker_identity_get_worker_directory_by_entry(
  p_actor_app_user_id uuid,
  p_scope text,
  p_entry_id uuid,
  p_project_id text default null,
  p_authorization_date date default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth_subject uuid;
  v_audience jsonb;
  v_scope text;
  v_team_id uuid;
  v_recruiter_ids uuid[];
  v_project_ids text[];
  v_is_full_admin boolean := false;
  v_can_provision boolean := false;
  v_team_leader_team_id uuid := null;
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_items jsonb := '[]'::jsonb;
  v_summary jsonb := pg_catalog.jsonb_build_object('total_workers', 0, 'project_count', 0, 'recruiter_count', 0);
begin
  if p_actor_app_user_id is null then
    raise exception 'actor mapping denied' using errcode = '42501';
  end if;
  if p_entry_id is null then
    raise exception 'invalid entry_id' using errcode = '22023';
  end if;

  select u.auth_subject
    into v_auth_subject
    from public.direct_entry_app_users u
   where u.app_user_id = p_actor_app_user_id
     and u.enabled;

  if not found or v_auth_subject is null then
    raise exception 'actor mapping denied' using errcode = '42501';
  end if;

  v_audience := public.direct_entry_worker_directory_audience(
    v_auth_subject, p_actor_app_user_id, p_scope, v_project_id
  );
  v_scope := v_audience->>'scope';
  v_team_id := nullif(v_audience->>'team_id', '')::uuid;
  v_recruiter_ids := case
    when pg_catalog.jsonb_array_length(v_audience->'recruiter_ids') = 0 then null
    else array(select pg_catalog.jsonb_array_elements_text(v_audience->'recruiter_ids')::uuid)
  end;
  v_project_ids := case
    when pg_catalog.jsonb_array_length(v_audience->'project_ids') = 0 then null
    else array(select pg_catalog.jsonb_array_elements_text(v_audience->'project_ids'))
  end;

  begin
    perform public.direct_entry_assert_actor_app_user_admin(v_auth_subject, p_actor_app_user_id);
    v_is_full_admin := true;
  exception when insufficient_privilege then
    v_is_full_admin := false;
  end;

  begin
    perform public.direct_entry_assert_actor_external_account_provisioner(v_auth_subject, p_actor_app_user_id);
    v_can_provision := true;
  exception when insufficient_privilege then
    v_can_provision := false;
  end;

  begin
    v_team_leader_team_id := public.direct_entry_assert_team_leader_current_team(
      v_auth_subject, p_actor_app_user_id, null
    );
  exception when insufficient_privilege then
    v_team_leader_team_id := null;
  end;

  with matched as (
    select e.entry_id,
           e.version,
           e.project_id,
           e.team_id,
           e.created_by_user_id,
           e.first_work_date,
           e.employee_code,
           e.worker_details,
           e.recruiter_id,
           e.provider_type,
           e.collaborator_id,
           col.display_name as collaborator_display_name,
           e.labor_type,
           (select lt.display_name from public.direct_entry_labor_types lt
             where lt.labor_type_key = e.labor_type) as labor_type_display,
           s.state,
           pr.display_name as project_display,
           rc.display_name as recruiter_display,
           st.status as employment_status,
           pay.state as payment_state,
           pay.account_number,
           pay.bank_id,
           pay.account_holder_name,
           pay.version as payment_version,
           e.worker_id,
           wp.worker_code,
           e.intake_confirmation_status,
           e.intake_confirmed_at,
           e.transfer_source_entry_id,
           public.worker_account__internal_entry_cccd_locked(e.entry_id) as is_linked,
           case when e.worker_details->'national_id'->>'state' = 'provided'
             then public.worker_account__internal_normalize_cccd(e.worker_details->'national_id'->>'value')
             else null
           end as normalized_cccd
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
      join public.direct_entry_projects pr
        on pr.project_id = e.project_id
      join public.recruiters rc
        on rc.recruiter_id = e.recruiter_id
      left join public.worker_profiles wp
        on wp.worker_id = e.worker_id
      left join public.collaborators col
        on col.collaborator_id = e.collaborator_id
      left join lateral (
        select ev.status
          from public.direct_entry_employment_status_events ev
         where ev.entry_id = e.entry_id
         order by ev.version desc
         limit 1
      ) st on true
      left join public.direct_entry_payments pay
        on pay.entry_id = e.entry_id
     where e.entry_id = p_entry_id
       and e.deleted_at is null
       and e.voided_at is null
       and s.state = 'SUBMITTED'
       and (
         v_scope = 'all'
         or (v_scope = 'recruited' and e.recruiter_id = any(v_recruiter_ids))
         or (v_scope = 'managed' and e.project_id = any(v_project_ids))
         or (v_scope = 'team' and e.team_id = v_team_id)
       )
       and (v_project_id is null or e.project_id = v_project_id)
     limit 1
  )
  select
    coalesce(pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'entry_id', t.entry_id,
        'entry_version', t.version,
        'submission_state', t.state,
        'employee_code', t.employee_code,
        'display_name', t.worker_details->>'display_name',
        'project_id', t.project_id,
        'project_display', t.project_display,
        'first_work_date', pg_catalog.to_char(t.first_work_date, 'YYYY-MM-DD'),
        'labor_type', t.labor_type,
        'labor_type_display', t.labor_type_display,
        'employment_status', t.employment_status,
        'recruiter_id', t.recruiter_id,
        'recruiter_display', t.recruiter_display,
        'provider_type', t.provider_type,
        'collaborator_id', t.collaborator_id,
        'collaborator_display_name', t.collaborator_display_name,
        'worker_id', t.worker_id,
        'worker_code', t.worker_code,
        'intake_confirmation_status', t.intake_confirmation_status,
        'intake_confirmed_at', case
          when t.intake_confirmed_at is not null
            then pg_catalog.to_char(t.intake_confirmed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
          else null
        end,
        'transfer_source_entry_id', t.transfer_source_entry_id,
        'worker_account_linked', t.is_linked,
        'can_reset_worker_password', (v_is_full_admin and t.is_linked),
        'cccd_locked', t.is_linked,
        'payment', case
          when t.payment_state is not null then pg_catalog.jsonb_build_object(
            'state', t.payment_state,
            'account_number', t.account_number,
            'bank_id', t.bank_id,
            'account_holder_name', t.account_holder_name,
            'version', t.payment_version
          )
          else null
        end,
        'pending_request', case when pr.request_id is null then null else pg_catalog.jsonb_build_object(
          'request_id', pr.request_id,
          'state', 'PENDING',
          'version', pr.version
        ) end,
        'last_decision', case when ld.state is null then null else pg_catalog.jsonb_build_object(
          'state', ld.state,
          'decided_at', pg_catalog.to_char(ld.decided_at at time zone 'UTC', 'YYYY-MM-DD')
            || 'T' || pg_catalog.to_char(ld.decided_at at time zone 'UTC', 'HH24:MI:SS.US')
            || 'Z'
        ) end,
        'is_project_manager',
          public.direct_entry_actor_is_assigned_project_manager(p_actor_app_user_id, t.project_id),
        'allowed_actions', pg_catalog.jsonb_build_object(
          'view', true,
          'view_pii', true,
          'view_payment', true,
          'direct_edit', public.direct_entry_resolve_direct_edit_authority(
            v_auth_subject, p_actor_app_user_id, t.created_by_user_id, t.team_id,
            t.project_id, v_is_full_admin, v_team_leader_team_id
          ) is not null,
          'propose_change',
            public.direct_entry_actor_is_assigned_project_manager(p_actor_app_user_id, t.project_id),
          'propose_change_code', case
            when public.direct_entry_actor_is_assigned_project_manager(
              p_actor_app_user_id, t.project_id
            ) then null
            else 'NOT_PROJECT_MANAGER'
          end
        )
      ) || case
        when v_can_provision then pg_catalog.jsonb_build_object(
          'worker_account_state', case
            when t.normalized_cccd is null then 'MISSING_CCCD'
            when wa.account_state in ('ACTIVE', 'LOCKED') then 'EXISTS'
            else 'AVAILABLE'
          end
        )
        else '{}'::jsonb
      end
    ), '[]'::jsonb),
    pg_catalog.jsonb_build_object(
      'total_workers', count(*)::bigint,
      'project_count', count(distinct t.project_id)::bigint,
      'recruiter_count', count(distinct t.recruiter_id)::bigint
    )
    into v_items, v_summary
    from matched t
    left join public.worker_accounts wa
      on wa.cccd_normalized = t.normalized_cccd
    left join lateral (
      select r.request_id, r.version
        from public.direct_entry_change_requests r
        join public.direct_entry_change_request_items i
          on i.request_id = r.request_id
       where i.entry_id = t.entry_id
         and r.state = 'PENDING'
       order by r.created_at desc, r.request_id desc
       limit 1
    ) pr on true
    left join lateral (
      select r.state, r.decided_at
        from public.direct_entry_change_requests r
        join public.direct_entry_change_request_items i
          on i.request_id = r.request_id
       where i.entry_id = t.entry_id
         and r.state in ('APPROVED', 'REJECTED')
       order by r.decided_at desc nulls last, r.request_id desc
       limit 1
    ) ld on true;

  return pg_catalog.jsonb_build_object(
    'items', v_items,
    'scope', v_scope,
    'page_size', 1,
    'has_more', false,
    'next_cursor', null,
    'summary', v_summary,
    'authorization_date', coalesce(p_authorization_date, public.direct_entry_authorization_date())
  );
end;
$function$;

revoke all on function public.worker_identity_get_worker_directory_by_entry(uuid, text, uuid, text, date)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_get_worker_directory_by_entry(uuid, text, uuid, text, date)
  to service_role;

-- 5c. Activate due future-start transfers (idempotent cron RPC)
create or replace function public.worker_identity_activate_due_transfers(
  p_as_of_date date default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_as_of_date date := coalesce(p_as_of_date, public.direct_entry_authorization_date());
  v_due_worker_ids uuid[] := '{}'::uuid[];
  v_due_cccds text[] := '{}'::text[];
  v_cccd text;
  v_null_wp_id uuid;
  v_locked_worker_ids uuid[] := '{}'::uuid[];
  v_due record;
  v_still_pending boolean;
  v_eval jsonb;
  v_processed_count integer := 0;
  v_pending_transfer_count integer := 0;
  v_confirmed_count integer := 0;
  v_ambiguous_hold_count integer := 0;
  v_notifications_enqueued_count integer := 0;
begin
  -- Snapshot due canonical worker_ids and pre-lock in strict global order BEFORE the loop:
  --   1. advisory(worker_cccd:...) in ascending CCCD COLLATE "C"
  --   2. advisory(worker_identity:...) in ascending CCCD COLLATE "C"
  --   3. advisory(worker_identity_profile:...) for null/non-CCCD_12 profiles in ascending worker_id
  --   4. worker_profiles FOR UPDATE in ascending worker_id
  --   5. direct_entries FOR UPDATE in ascending entry_id
  select coalesce(pg_catalog.array_agg(distinct d.canon_worker_id order by d.canon_worker_id asc), '{}'::uuid[])
    into v_due_worker_ids
    from (
      select public.worker_identity__internal_resolve_canonical_worker_id(e.worker_id) as canon_worker_id
        from public.direct_entries e
        join public.direct_entry_submissions s
          on s.submission_id = e.submission_id
       where e.transfer_activation_pending = true
         and e.deleted_at is null
         and e.voided_at is null
         and e.worker_id is not null
         and s.state = 'SUBMITTED'
         and e.first_work_date <= v_as_of_date
    ) d
   where d.canon_worker_id is not null;

  if pg_catalog.cardinality(v_due_worker_ids) > 0 then
    select coalesce(pg_catalog.array_agg(c.cccd order by c.cccd collate "C" asc), '{}'::text[])
      into v_due_cccds
      from (
        select distinct wp.national_id_normalized as cccd
          from public.worker_profiles wp
         where wp.worker_id = any(v_due_worker_ids)
           and wp.national_id_kind = 'CCCD_12'
           and wp.national_id_normalized is not null
      ) c;

    foreach v_cccd in array v_due_cccds loop
      perform pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended('worker_cccd:' || v_cccd, 0)
      );
    end loop;

    perform public.worker_identity__internal_lock_cccds(v_due_cccds);

    for v_null_wp_id in
      select wp.worker_id
        from public.worker_profiles wp
       where wp.worker_id = any(v_due_worker_ids)
         and (wp.national_id_kind is distinct from 'CCCD_12' or wp.national_id_normalized is null)
       order by wp.worker_id asc
    loop
      perform pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended('worker_identity_profile:' || v_null_wp_id::text, 0)
      );
    end loop;

    -- Lock worker_profiles in ascending worker_id order and keep only workers whose
    -- CCCD_12 (if any) was pre-locked above (deferring any mid-flight CCCD swap to next cron tick).
    select coalesce(pg_catalog.array_agg(locked.worker_id order by locked.worker_id asc), '{}'::uuid[])
      into v_locked_worker_ids
      from (
        select wp.worker_id, wp.national_id_kind, wp.national_id_normalized
          from public.worker_profiles wp
         where wp.worker_id = any(v_due_worker_ids)
         order by wp.worker_id asc
         for update
      ) locked
     where locked.national_id_kind is distinct from 'CCCD_12'
        or locked.national_id_normalized is null
        or locked.national_id_normalized = any(v_due_cccds);

    if pg_catalog.cardinality(v_locked_worker_ids) > 0 then
      perform 1
        from public.direct_entries e
       where e.worker_id = any(v_locked_worker_ids)
       order by e.entry_id asc
       for update;
    end if;
  end if;

  for v_due in
    select e.entry_id, e.worker_id
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
     where e.transfer_activation_pending = true
       and e.deleted_at is null
       and e.voided_at is null
       and s.state = 'SUBMITTED'
       and e.first_work_date <= v_as_of_date
       and e.worker_id is not null
       and public.worker_identity__internal_resolve_canonical_worker_id(e.worker_id) = any(v_locked_worker_ids)
     order by e.worker_id asc, e.first_work_date asc, e.entry_id asc
  loop
    select e.transfer_activation_pending
      into v_still_pending
      from public.direct_entries e
     where e.entry_id = v_due.entry_id
       and e.deleted_at is null
       and e.voided_at is null;

    if not coalesce(v_still_pending, false) then
      continue;
    end if;

    perform public.worker_identity__internal_auto_link_worker_account_entry(v_due.entry_id);
    v_eval := public.worker_identity__internal_evaluate_transfer_on_start(v_due.entry_id, v_as_of_date, false);
    v_processed_count := v_processed_count + 1;

    if v_eval->>'outcome' = 'PENDING_TRANSFER' then
      v_pending_transfer_count := v_pending_transfer_count + 1;
      v_notifications_enqueued_count := v_notifications_enqueued_count + coalesce((v_eval->>'notifications_enqueued_count')::integer, 0);
    elsif v_eval->>'outcome' = 'CONFIRMED' then
      v_confirmed_count := v_confirmed_count + 1;
    elsif v_eval->>'outcome' = 'AMBIGUOUS_HOLD' then
      v_ambiguous_hold_count := v_ambiguous_hold_count + 1;
    end if;
  end loop;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'as_of_date', pg_catalog.to_char(v_as_of_date, 'YYYY-MM-DD'),
    'processed_count', v_processed_count,
    'pending_transfer_count', v_pending_transfer_count,
    'confirmed_count', v_confirmed_count,
    'ambiguous_hold_count', v_ambiguous_hold_count,
    'notifications_enqueued_count', v_notifications_enqueued_count
  );
end;
$function$;

revoke all on function public.worker_identity_activate_due_transfers(date)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_activate_due_transfers(date)
  to service_role;

-- 5d. Claim due notification deliveries (FOR UPDATE SKIP LOCKED + 5m visibility lease)
create or replace function public.worker_identity_claim_notification_deliveries(
  p_limit integer default 25,
  p_worker_id text default 'cron'
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_limit integer := coalesce(p_limit, 25);
  v_worker text := nullif(pg_catalog.btrim(coalesce(p_worker_id, 'cron')), '');
  v_items jsonb := '[]'::jsonb;
begin
  if v_limit < 1 or v_limit > 100 then
    raise exception 'CLAIM_LIMIT_INVALID' using errcode = '22023';
  end if;
  if v_worker is null or pg_catalog.length(v_worker) > 128 then
    raise exception 'CLAIM_WORKER_ID_INVALID' using errcode = '22023';
  end if;

  with due as (
    select n.notification_id
      from public.worker_identity_transfer_notifications n
     where n.resolved_at is null
       and n.channel_state = 'OUTBOX_PENDING'
       and n.attempt_count < n.max_attempts
       and n.next_attempt_at <= now()
     order by n.next_attempt_at asc, n.created_at asc, n.notification_id asc
     limit v_limit
     for update skip locked
  ),
  claimed as (
    update public.worker_identity_transfer_notifications n
       set attempt_count = n.attempt_count + 1,
           last_attempt_at = now(),
           next_attempt_at = now() + interval '5 minutes'
      from due
     where n.notification_id = due.notification_id
    returning n.*
  )
  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'notification_id', c.notification_id,
        'event_key', c.event_key,
        'recipient_app_user_id', c.recipient_app_user_id,
        'recipient_recruiter_id', c.recipient_recruiter_id,
        'worker_id', c.worker_id,
        'worker_display_name', c.worker_display_name,
        'source_entry_id', c.source_entry_id,
        'source_project_id', c.source_project_id,
        'source_project_name', c.source_project_name,
        'target_entry_id', c.target_entry_id,
        'target_project_id', c.target_project_id,
        'action_summary', c.action_summary,
        'deep_link_path', c.deep_link_path,
        'attempt_count', c.attempt_count,
        'max_attempts', c.max_attempts
      )
      order by c.created_at asc, c.notification_id asc
    ),
    '[]'::jsonb
  )
    into v_items
    from claimed c;

  return pg_catalog.jsonb_build_object('items', v_items);
end;
$function$;

revoke all on function public.worker_identity_claim_notification_deliveries(integer, text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_claim_notification_deliveries(integer, text)
  to service_role;

-- 5e. Complete notification delivery (success, in-app-only degradation, or exponential-backoff retry/FAILED)
create or replace function public.worker_identity_complete_notification_delivery(
  p_notification_id uuid,
  p_success boolean,
  p_external_message_id text default null,
  p_error text default null,
  p_in_app_only boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_row public.worker_identity_transfer_notifications%rowtype;
  v_err text;
  v_backoff_mins integer;
begin
  if p_notification_id is null then
    raise exception 'NOTIFICATION_ID_REQUIRED' using errcode = '22023';
  end if;

  select n.*
    into v_row
    from public.worker_identity_transfer_notifications n
   where n.notification_id = p_notification_id
   for update;

  if not found then
    raise exception 'NOTIFICATION_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_row.resolved_at is not null then
    return pg_catalog.jsonb_build_object(
      'ok', true,
      'notification_id', v_row.notification_id,
      'channel_state', v_row.channel_state,
      'already_resolved', true,
      'attempt_count', v_row.attempt_count,
      'next_attempt_at', pg_catalog.to_char(v_row.next_attempt_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
    );
  end if;

  if coalesce(p_in_app_only, false) then
    update public.worker_identity_transfer_notifications
       set channel_state = 'IN_APP_READY',
           last_error = null
     where notification_id = p_notification_id
     returning * into v_row;
  elsif coalesce(p_success, false) then
    update public.worker_identity_transfer_notifications
       set channel_state = 'DELIVERED',
           delivered_at = now(),
           external_message_id = nullif(pg_catalog.btrim(coalesce(p_external_message_id, '')), ''),
           last_error = null
     where notification_id = p_notification_id
     returning * into v_row;
  else
    v_err := pg_catalog.left(coalesce(nullif(pg_catalog.btrim(p_error), ''), 'DELIVERY_FAILED'), 1000);
    if v_row.attempt_count >= v_row.max_attempts then
      update public.worker_identity_transfer_notifications
         set channel_state = 'FAILED',
             last_error = v_err
       where notification_id = p_notification_id
       returning * into v_row;
    else
      v_backoff_mins := least(60, greatest(2, (power(2, greatest(v_row.attempt_count - 1, 0))::integer) * 2));
      update public.worker_identity_transfer_notifications
         set channel_state = 'OUTBOX_PENDING',
             last_error = v_err,
             next_attempt_at = now() + pg_catalog.make_interval(mins => v_backoff_mins)
       where notification_id = p_notification_id
       returning * into v_row;
    end if;
  end if;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'notification_id', v_row.notification_id,
    'channel_state', v_row.channel_state,
    'already_resolved', false,
    'attempt_count', v_row.attempt_count,
    'next_attempt_at', pg_catalog.to_char(v_row.next_attempt_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
  );
end;
$function$;

revoke all on function public.worker_identity_complete_notification_delivery(uuid, boolean, text, text, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_complete_notification_delivery(uuid, boolean, text, text, boolean)
  to service_role;

-- 5f. List transfer notifications for the authenticated staff recipient
create or replace function public.worker_identity_list_transfer_notifications(
  p_actor_app_user_id uuid,
  p_include_resolved boolean default false,
  p_limit integer default 30
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_limit integer := coalesce(p_limit, 30);
  v_unread_count integer := 0;
  v_items jsonb := '[]'::jsonb;
begin
  if p_actor_app_user_id is null
     or public.direct_entry_authz__internal_is_external_account(p_actor_app_user_id)
     or not exists (
       select 1
         from public.direct_entry_app_users u
        where u.app_user_id = p_actor_app_user_id
          and u.enabled
     ) then
    raise exception 'actor mapping denied' using errcode = '42501';
  end if;

  if v_limit < 1 or v_limit > 100 then
    raise exception 'NOTIFICATION_LIMIT_INVALID' using errcode = '22023';
  end if;

  select count(*)::integer
    into v_unread_count
    from public.worker_identity_transfer_notifications n
   where n.recipient_app_user_id = p_actor_app_user_id
     and n.resolved_at is null
     and n.read_at is null
     and n.channel_state in ('IN_APP_READY', 'OUTBOX_PENDING', 'DELIVERED', 'FAILED');

  with selected as (
    select n.*
      from public.worker_identity_transfer_notifications n
     where n.recipient_app_user_id = p_actor_app_user_id
       and (coalesce(p_include_resolved, false) or n.resolved_at is null)
     order by (n.resolved_at is not null) asc,
              (n.read_at is not null) asc,
              n.created_at desc,
              n.notification_id desc
     limit v_limit
  )
  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'notification_id', s.notification_id,
        'event_key', s.event_key,
        'worker_id', s.worker_id,
        'source_entry_id', s.source_entry_id,
        'source_project_id', s.source_project_id,
        'source_project_name', s.source_project_name,
        'target_entry_id', s.target_entry_id,
        'target_project_id', s.target_project_id,
        'worker_display_name', s.worker_display_name,
        'action_summary', s.action_summary,
        'deep_link_path', s.deep_link_path,
        'channel_state', s.channel_state,
        'read_at', case
          when s.read_at is not null
            then pg_catalog.to_char(s.read_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
          else null
        end,
        'resolved_at', case
          when s.resolved_at is not null
            then pg_catalog.to_char(s.resolved_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
          else null
        end,
        'resolution_reason', s.resolution_reason,
        'created_at', pg_catalog.to_char(s.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      )
      order by (s.resolved_at is not null) asc,
               (s.read_at is not null) asc,
               s.created_at desc,
               s.notification_id desc
    ),
    '[]'::jsonb
  )
    into v_items
    from selected s;

  return pg_catalog.jsonb_build_object(
    'unread_count', v_unread_count,
    'items', v_items
  );
end;
$function$;

revoke all on function public.worker_identity_list_transfer_notifications(uuid, boolean, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_list_transfer_notifications(uuid, boolean, integer)
  to service_role;

-- 5g. Mark one or all open notifications read strictly for the authenticated recipient
create or replace function public.worker_identity_mark_transfer_notification_read(
  p_actor_app_user_id uuid,
  p_notification_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_updated_count integer := 0;
begin
  if p_actor_app_user_id is null
     or public.direct_entry_authz__internal_is_external_account(p_actor_app_user_id)
     or not exists (
       select 1
         from public.direct_entry_app_users u
        where u.app_user_id = p_actor_app_user_id
          and u.enabled
     ) then
    raise exception 'actor mapping denied' using errcode = '42501';
  end if;

  if p_notification_id is not null then
    update public.worker_identity_transfer_notifications n
       set read_at = now()
     where n.notification_id = p_notification_id
       and n.recipient_app_user_id = p_actor_app_user_id
       and n.read_at is null;
    get diagnostics v_updated_count = row_count;
  else
    update public.worker_identity_transfer_notifications n
       set read_at = now()
     where n.recipient_app_user_id = p_actor_app_user_id
       and n.read_at is null
       and n.resolved_at is null;
    get diagnostics v_updated_count = row_count;
  end if;

  return pg_catalog.jsonb_build_object('updated_count', v_updated_count);
end;
$function$;

revoke all on function public.worker_identity_mark_transfer_notification_read(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_mark_transfer_notification_read(uuid, uuid)
  to service_role;

-- ---------------------------------------------------------------------------
-- 6. Part D: Owner Alignment & Fail-Closed Security / RLS / ACL Postcheck
-- ---------------------------------------------------------------------------
do $align_and_verify_worker_identity_phase3$
declare
  v_service_rpcs text[] := array[
    'public.worker_identity_attach_project(uuid, uuid, uuid, jsonb, text)',
    'public.worker_identity_get_worker_directory_by_entry(uuid, text, uuid, text, date)',
    'public.worker_identity_activate_due_transfers(date)',
    'public.worker_identity_claim_notification_deliveries(integer, text)',
    'public.worker_identity_complete_notification_delivery(uuid, boolean, text, text, boolean)',
    'public.worker_identity_list_transfer_notifications(uuid, boolean, integer)',
    'public.worker_identity_mark_transfer_notification_read(uuid, uuid)',
    'public.direct_entry_reporting_scoped_facts(uuid, uuid, jsonb)',
    'public.direct_entry_reporting_team_drill_down(uuid, uuid, text, jsonb, text, integer)',
    'public.direct_entry_reporting_overview(uuid, uuid, date, date, text)',
    'public.partner_vendor_recruitment_summary(uuid, uuid, date, date, text, text)'
  ];
  v_internal_secdef_fns text[] := array[
    'public.worker_identity__trg_worker_profiles_guard()',
    'public.worker_identity__trg_review_holds_guard()',
    'public.worker_identity__internal_inspect_cccd(text, uuid, uuid, uuid)',
    'public.worker_identity__internal_lock_worker_transfer_scope(uuid, boolean)',
    'public.worker_identity__internal_auto_link_worker_account_entry(uuid)',
    'public.worker_identity__internal_sync_transfer_notifications(uuid, uuid)',
    'public.worker_identity__internal_evaluate_transfer_on_start(uuid, date, boolean)',
    'public.worker_identity__internal_reconcile_source_off(uuid, text, boolean)',
    'public.worker_identity__trg_status_event_transfer()',
    'public.worker_identity__trg_direct_entry_transfer()',
    'public.worker_identity__trg_submission_transfer()',
    'public.worker_identity__trg_pm_assignment_transfer_notify()',
    'public.worker_attendance__internal_detect_mid_shift_project_change(uuid, uuid, text, date)',
    'public.direct_entry_reporting__internal_de_option_buckets(jsonb)',
    'public.direct_entry_reporting__internal_scoped_facts_entries(jsonb, date, date, text, text)',
    'public.direct_entry_list_workers_search(text, uuid, uuid, text, text, uuid, text, text, integer, date, date, text, text)'
  ];
  v_internal_invoker_fns text[] := array[
    'public.direct_entry_entry_version_guard()'
  ];
  v_sig text;
  v_oid oid;
  v_proc_owner oid;
  v_base_owner_oid oid;
  v_base_owner name;
  v_base_owner_bypassrls boolean := false;
  v_can_set_owner boolean := false;
  v_rec record;
  v_notif_rls_forced boolean := false;
  v_notif_policy_count integer := -1;
begin
  select c.relowner, r.rolname, (r.rolsuper or r.rolbypassrls)
    into v_base_owner_oid, v_base_owner, v_base_owner_bypassrls
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entries'::pg_catalog.regclass;

  if v_base_owner is null or v_base_owner_oid is null or not coalesce(v_base_owner_bypassrls, false) then
    raise exception 'Worker Identity Phase 3 postcheck failed: base owner missing or lacks BYPASSRLS'
      using errcode = '55000';
  end if;

  v_can_set_owner := pg_catalog.pg_has_role(current_user, v_base_owner_oid, 'SET');

  if v_can_set_owner then
    execute pg_catalog.format('alter table public.worker_identity_transfer_notifications owner to %I', v_base_owner);
  end if;

  -- Verify worker_identity_transfer_notifications RLS + zero policies + zero grants
  select (c.relrowsecurity and c.relforcerowsecurity),
         (select count(*)::integer from pg_catalog.pg_policy pol where pol.polrelid = c.oid)
    into v_notif_rls_forced, v_notif_policy_count
    from pg_catalog.pg_class c
   where c.oid = 'public.worker_identity_transfer_notifications'::pg_catalog.regclass;

  if not coalesce(v_notif_rls_forced, false)
     or coalesce(v_notif_policy_count, -1) <> 0
     or pg_catalog.has_table_privilege('public', 'public.worker_identity_transfer_notifications', 'SELECT,INSERT,UPDATE,DELETE')
     or pg_catalog.has_table_privilege('anon', 'public.worker_identity_transfer_notifications', 'SELECT,INSERT,UPDATE,DELETE')
     or pg_catalog.has_table_privilege('authenticated', 'public.worker_identity_transfer_notifications', 'SELECT,INSERT,UPDATE,DELETE')
     or pg_catalog.has_table_privilege('service_role', 'public.worker_identity_transfer_notifications', 'SELECT,INSERT,UPDATE,DELETE') then
    raise exception 'Worker Identity Phase 3 postcheck failed: transfer notifications table RLS/ACL drift'
      using errcode = '55000';
  end if;

  foreach v_sig in array v_service_rpcs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Worker Identity Phase 3 postcheck failed: missing service RPC %', v_sig using errcode = '55000';
    end if;
    select p.proowner into v_proc_owner from pg_catalog.pg_proc p where p.oid = v_oid;
    if v_can_set_owner and v_proc_owner is distinct from v_base_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_base_owner);
    end if;
    execute pg_catalog.format('revoke all on function %s from public, anon, authenticated, service_role', v_sig);
    execute pg_catalog.format('grant execute on function %s to service_role', v_sig);

    select p.prosecdef, p.proconfig
      into v_rec
      from pg_catalog.pg_proc p
     where p.oid = v_oid;

    if not coalesce(v_rec.prosecdef, false)
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[]))) then
      raise exception 'Worker Identity Phase 3 postcheck failed: definer/search_path invalid on %', v_sig using errcode = '55000';
    end if;

    if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'Worker Identity Phase 3 postcheck failed: RPC ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_internal_secdef_fns loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Worker Identity Phase 3 postcheck failed: missing internal fn %', v_sig using errcode = '55000';
    end if;
    select p.proowner into v_proc_owner from pg_catalog.pg_proc p where p.oid = v_oid;
    if v_can_set_owner and v_proc_owner is distinct from v_base_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_base_owner);
    end if;
    execute pg_catalog.format('revoke all on function %s from public, anon, authenticated, service_role', v_sig);

    select p.prosecdef, p.proconfig
      into v_rec
      from pg_catalog.pg_proc p
     where p.oid = v_oid;

    if not coalesce(v_rec.prosecdef, false)
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[]))) then
      raise exception 'Worker Identity Phase 3 postcheck failed: internal definer/search_path invalid on %', v_sig using errcode = '55000';
    end if;

    if pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE') then
      raise exception 'Worker Identity Phase 3 postcheck failed: internal ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_internal_invoker_fns loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Worker Identity Phase 3 postcheck failed: missing internal helper %', v_sig using errcode = '55000';
    end if;
    select p.proowner into v_proc_owner from pg_catalog.pg_proc p where p.oid = v_oid;
    if v_can_set_owner and v_proc_owner is distinct from v_base_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_base_owner);
    end if;
    execute pg_catalog.format('revoke all on function %s from public, anon, authenticated, service_role', v_sig);

    select p.proconfig
      into v_rec
      from pg_catalog.pg_proc p
     where p.oid = v_oid;

    if not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[]))) then
      raise exception 'Worker Identity Phase 3 postcheck failed: helper search_path invalid on %', v_sig using errcode = '55000';
    end if;

    if pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE') then
      raise exception 'Worker Identity Phase 3 postcheck failed: helper ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;
end
$align_and_verify_worker_identity_phase3$;

commit;

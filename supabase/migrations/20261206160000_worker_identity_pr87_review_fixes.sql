-- =============================================================================
-- Worker Identity PR #87 Review Fixes (Findings #1, #2, #3)
-- =============================================================================
-- Purely additive migration (zero edits to frozen Phase 1-5 migrations):
--   1. Fix #1 (Multi-source transfer holds, KEPT_PENDING stays OPEN, SOURCE_ENTRY_VOIDED):
--      - Allow 'SOURCE_ENTRY_VOIDED' on worker_identity_review_holds without blocking
--        Phase 1/2 profile lookup/creation/updates or PM offboarding.
--      - Stop auto-confirming PENDING target B when source A is voided/deleted:
--        worker_identity__internal_handle_source_voided resolves PM notifications,
--        keeps B PENDING (+0 hire), clears transfer_source_entry_id, and opens an
--        idempotent OPEN 'SOURCE_ENTRY_VOIDED' review hold.
--      - Enrich worker_identity_list_review_holds (exact 3-arg signature) with
--        additive source_entries[], active_cross_project_on_count, can_confirm_target_now.
--      - Add service_role RPC worker_identity_assign_review_hold_source (deterministically
--        assigns source S -> notifies PM of S if still ON, or confirms immediately if S is OFF).
--      - Update worker_identity_resolve_review_hold (exact 5-arg signature):
--        KEPT_PENDING keeps hold_status='OPEN'; CONFIRMED_TARGET rejects with
--        PT409 REVIEW_HOLD_SOURCE_STILL_ACTIVE when any cross-project ON source remains;
--        DISMISSED/RESOLVED/MERGED reject with PT409 REVIEW_HOLD_TRANSFER_UNRESOLVED
--        while an unlinked PENDING transfer target is still active.
--   2. Fix #2 (Respect REVOKED worker account entry links):
--      - worker_identity__internal_auto_link_worker_account_entry refuses to auto-link
--        any entry with an existing VERIFIED, NEEDS_RECONCILIATION, or REVOKED link
--        (or non-null revoked_at).
--   3. Fix #3 (Zero CCCD in GET /api/direct-entry/workers?search= & safe profile search):
--      - Remove national_id matching from direct_entry_list_workers_search (13-arg)
--        and worker_identity_list_workers_filtered (16-arg).
--      - Extend worker_identity__internal_can_view_any & _can_view_profile to cover
--        active verified recruiters (scope='recruited'), mask phone/address alongside
--        national_id for non-intake viewers in worker_identity_search_profiles, and
--        support legacy 9-digit CMND matching via p_query.
-- =============================================================================

begin;

-- ---------------------------------------------------------------------------
-- 1. Fix #1: Widen worker_identity_review_holds for SOURCE_ENTRY_VOIDED
-- ---------------------------------------------------------------------------
do $widen_review_holds_source_voided$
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
        'AMBIGUOUS_MULTI_SOURCE_TRANSFER',
        'SOURCE_ENTRY_VOIDED'
      )
    );

  alter table public.worker_identity_review_holds
    add constraint worker_identity_review_holds_subject_chk
    check (
      (
        hold_reason in ('AMBIGUOUS_MULTI_SOURCE_TRANSFER', 'SOURCE_ENTRY_VOIDED')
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
        hold_reason not in ('AMBIGUOUS_MULTI_SOURCE_TRANSFER', 'SOURCE_ENTRY_VOIDED')
        and national_id_normalized is not null
        and national_id_normalized ~ '^[0-9]{12}$'
        and national_id_normalized <> '000000000000'
      )
    );
end
$widen_review_holds_source_voided$;

drop index if exists public.worker_identity_review_holds_open_cccd12_uidx;
create unique index worker_identity_review_holds_open_cccd12_uidx
  on public.worker_identity_review_holds (national_id_normalized)
  where hold_status = 'OPEN'
    and hold_reason not in ('AMBIGUOUS_MULTI_SOURCE_TRANSFER', 'SOURCE_ENTRY_VOIDED');

drop index if exists public.worker_identity_review_holds_open_transfer_target_uidx;
create unique index worker_identity_review_holds_open_transfer_target_uidx
  on public.worker_identity_review_holds (target_entry_id)
  where hold_status = 'OPEN'
    and hold_reason in ('AMBIGUOUS_MULTI_SOURCE_TRANSFER', 'SOURCE_ENTRY_VOIDED')
    and target_entry_id is not null;

-- Update profile & hold guards + CCCD inspection so SOURCE_ENTRY_VOIDED coexists
-- cleanly with active worker_profiles (matching AMBIGUOUS_MULTI_SOURCE_TRANSFER).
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
            and h.hold_reason not in ('AMBIGUOUS_MULTI_SOURCE_TRANSFER', 'SOURCE_ENTRY_VOIDED')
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
     and new.hold_reason not in ('AMBIGUOUS_MULTI_SOURCE_TRANSFER', 'SOURCE_ENTRY_VOIDED') then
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
     and h.hold_reason not in ('AMBIGUOUS_MULTI_SOURCE_TRANSFER', 'SOURCE_ENTRY_VOIDED')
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

-- ---------------------------------------------------------------------------
-- 2. Fix #2: Respect REVOKED worker_account_entry_links in auto-link helper
-- ---------------------------------------------------------------------------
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

  -- Never overwrite or re-link an entry that already has a VERIFIED, NEEDS_RECONCILIATION,
  -- or previously REVOKED link; only authorized manual verification RPC can re-verify.
  if exists (
    select 1
      from public.worker_account_entry_links l
     where l.entry_id = v_entry.entry_id
       and (
         l.link_state in ('VERIFIED', 'NEEDS_RECONCILIATION', 'REVOKED')
         or l.revoked_at is not null
       )
  ) then
    return false;
  end if;

  if exists (
    select 1
      from public.worker_identity_review_holds h
     where h.national_id_normalized = v_entry_cccd
       and h.hold_status = 'OPEN'
       and h.hold_reason not in ('AMBIGUOUS_MULTI_SOURCE_TRANSFER', 'SOURCE_ENTRY_VOIDED')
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

-- ---------------------------------------------------------------------------
-- 3. Fix #1: Transfer evaluation ON CONFLICT alignment, Source Void exception,
--    shared active-source counter & Review Hold RPCs
-- ---------------------------------------------------------------------------

-- Keep ON CONFLICT predicate aligned with unified worker_identity_review_holds_open_transfer_target_uidx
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
      and hold_reason in ('AMBIGUOUS_MULTI_SOURCE_TRANSFER', 'SOURCE_ENTRY_VOIDED')
      and target_entry_id is not null
  do update
    set hold_reason = 'AMBIGUOUS_MULTI_SOURCE_TRANSFER',
        source_entry_ids = excluded.source_entry_ids,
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

-- Internal helper: count other active effective-ON cross-project SUBMITTED episodes for a canonical worker
create or replace function public.worker_identity__internal_count_active_cross_project_on(
  p_worker_id uuid,
  p_target_entry_id uuid,
  p_target_project_id text,
  p_as_of_date date default null
)
returns integer
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_today_vn date := coalesce(p_as_of_date, public.direct_entry_authorization_date());
  v_canonical_worker_id uuid;
  v_count integer := 0;
begin
  if p_worker_id is null or p_target_entry_id is null then
    return 0;
  end if;

  v_canonical_worker_id := coalesce(
    public.worker_identity__internal_resolve_canonical_worker_id(p_worker_id),
    p_worker_id
  );

  select count(*)::integer
    into v_count
    from public.direct_entries e
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
   where e.worker_id = v_canonical_worker_id
     and e.entry_id <> p_target_entry_id
     and s.state = 'SUBMITTED'
     and e.deleted_at is null
     and e.voided_at is null
     and e.first_work_date <= v_today_vn
     and e.project_id is distinct from p_target_project_id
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
     ), 'UNCONFIRMED') = 'ON';

  return coalesce(v_count, 0);
end;
$function$;

revoke all on function public.worker_identity__internal_count_active_cross_project_on(uuid, uuid, text, date)
  from public, anon, authenticated, service_role;

-- Internal helper: handle source episode void/delete WITHOUT auto-confirming pending target B.
-- Resolves PM notifications for A, unlinks B (keeping B PENDING / +0 hire), and opens
-- an idempotent OPEN SOURCE_ENTRY_VOIDED review hold for Ops decision.
create or replace function public.worker_identity__internal_handle_source_voided(
  p_source_entry_id uuid
)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_today_vn date := public.direct_entry_authorization_date();
  v_peek_worker_id uuid := null;
  v_target record;
  v_target_worker_id uuid := null;
  v_wp_cccd text := null;
  v_source_ids uuid[] := '{}'::uuid[];
  v_hold_count integer := 0;
  v_before_guc_key text;
  v_had_before_guc boolean;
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
    perform public.worker_identity__internal_lock_worker_transfer_scope(v_peek_worker_id, false);
  end if;

  update public.worker_identity_transfer_notifications n
     set channel_state = 'RESOLVED',
         resolved_at = now(),
         resolution_reason = 'SOURCE_VOIDED'
   where n.source_entry_id = p_source_entry_id
     and n.resolved_at is null;

  for v_target in
    select b.entry_id, b.worker_id, b.project_id
      from public.direct_entries b
     where b.transfer_source_entry_id = p_source_entry_id
       and b.intake_confirmation_status = 'PENDING'
       and b.deleted_at is null
       and b.voided_at is null
     order by b.entry_id asc
     for update
  loop
    v_before_guc_key := 'bi.worker_edit_history_before_' || pg_catalog.replace(v_target.entry_id::text, '-', '');
    v_had_before_guc := nullif(pg_catalog.current_setting(v_before_guc_key, true), '') is not null;

    perform pg_catalog.set_config('app.worker_identity_transfer_sync', 'true', true);
    update public.direct_entries
       set transfer_source_entry_id = null,
           intake_confirmation_status = 'PENDING',
           intake_confirmed_at = null
     where entry_id = v_target.entry_id
       and intake_confirmation_status = 'PENDING';
    perform pg_catalog.set_config('app.worker_identity_transfer_sync', '', true);

    if not v_had_before_guc then
      perform pg_catalog.set_config(v_before_guc_key, '', true);
    end if;

    v_target_worker_id := coalesce(
      public.worker_identity__internal_resolve_canonical_worker_id(coalesce(v_target.worker_id, v_peek_worker_id)),
      v_target.worker_id,
      v_peek_worker_id
    );

    if v_target_worker_id is not null then
      select case when wp.national_id_kind = 'CCCD_12' then wp.national_id_normalized else null end
        into v_wp_cccd
        from public.worker_profiles wp
       where wp.worker_id = v_target_worker_id;

      select array[p_source_entry_id] || coalesce(
               pg_catalog.array_agg(cand.entry_id order by cand.entry_id asc),
               '{}'::uuid[]
             )
        into v_source_ids
        from (
          select e.entry_id
            from public.direct_entries e
            join public.direct_entry_submissions s
              on s.submission_id = e.submission_id
           where e.worker_id = v_target_worker_id
             and e.entry_id <> v_target.entry_id
             and e.entry_id <> p_source_entry_id
             and s.state = 'SUBMITTED'
             and e.deleted_at is null
             and e.voided_at is null
             and e.first_work_date <= v_today_vn
             and e.project_id is distinct from v_target.project_id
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
        'SOURCE_ENTRY_VOIDED',
        v_source_ids,
        v_target_worker_id,
        v_target.entry_id
      )
      on conflict (target_entry_id)
        where hold_status = 'OPEN'
          and hold_reason in ('AMBIGUOUS_MULTI_SOURCE_TRANSFER', 'SOURCE_ENTRY_VOIDED')
          and target_entry_id is not null
      do update
        set hold_reason = 'SOURCE_ENTRY_VOIDED',
            source_entry_ids = excluded.source_entry_ids,
            national_id_normalized = coalesce(excluded.national_id_normalized, public.worker_identity_review_holds.national_id_normalized);

      v_hold_count := v_hold_count + 1;
    end if;
  end loop;

  return v_hold_count;
end;
$function$;

revoke all on function public.worker_identity__internal_handle_source_voided(uuid)
  from public, anon, authenticated, service_role;

-- Update direct_entries transfer trigger: route void/delete to handle_source_voided
-- and auto-resolve target's OPEN SOURCE_ENTRY_VOIDED hold if target itself is voided.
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
       and h.hold_reason in ('AMBIGUOUS_MULTI_SOURCE_TRANSFER', 'SOURCE_ENTRY_VOIDED');

    perform public.worker_identity__internal_handle_source_voided(new.entry_id);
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

-- Enrich worker_identity_list_review_holds (exact 3-arg signature) with
-- live source_entries[], active_cross_project_on_count, and can_confirm_target_now.
create or replace function public.worker_identity_list_review_holds(
  p_actor_app_user_id uuid,
  p_status text default 'OPEN',
  p_limit integer default 50
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_status text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_status, 'OPEN')));
  v_limit integer := coalesce(p_limit, 50);
  v_today_vn date := public.direct_entry_authorization_date();
  v_items jsonb := '[]'::jsonb;
begin
  perform public.worker_identity__internal_assert_review_hold_ops(p_actor_app_user_id);

  if v_status not in ('OPEN', 'RESOLVED', 'ALL') then
    raise exception 'REVIEW_HOLD_QUERY_INVALID' using errcode = '22023';
  end if;
  if v_limit < 1 or v_limit > 100 then
    raise exception 'REVIEW_HOLD_QUERY_INVALID' using errcode = '22023';
  end if;

  with matched as (
    select h.hold_id,
           h.hold_status,
           h.hold_reason,
           h.national_id_normalized,
           h.worker_id,
           coalesce(
             public.worker_identity__internal_resolve_canonical_worker_id(coalesce(h.worker_id, te.worker_id)),
             h.worker_id,
             te.worker_id
           ) as canonical_worker_id,
           wp.worker_code,
           wp.display_name as worker_display_name,
           h.target_entry_id,
           te.employee_code as target_employee_code,
           te.project_id as target_project_id,
           tp.display_name as target_project_name,
           te.intake_confirmation_status as target_intake_confirmation_status,
           te.deleted_at as target_deleted_at,
           te.voided_at as target_voided_at,
           te.first_work_date as target_first_work_date,
           tsub.state as target_submission_state,
           h.source_entry_ids,
           h.source_reconciliation_ids,
           h.resolved_worker_id,
           h.resolved_by_user_id,
           ru.display_name as resolved_by_display_name,
           h.resolved_at,
           h.resolution_note,
           h.created_at,
           h.updated_at
      from public.worker_identity_review_holds h
      left join public.direct_entries te
        on te.entry_id = h.target_entry_id
      left join public.direct_entry_submissions tsub
        on tsub.submission_id = te.submission_id
      left join public.worker_profiles wp
        on wp.worker_id = coalesce(h.worker_id, h.resolved_worker_id, te.worker_id)
      left join public.direct_entry_projects tp
        on tp.project_id = te.project_id
      left join public.direct_entry_app_users ru
        on ru.app_user_id = h.resolved_by_user_id
     where v_status = 'ALL' or h.hold_status = v_status
     order by
       case when h.hold_status = 'OPEN' then 0 else 1 end asc,
       h.created_at desc,
       h.hold_id desc
     limit v_limit
  ),
  enriched as (
    select m.*,
           case
             when m.hold_reason in ('AMBIGUOUS_MULTI_SOURCE_TRANSFER', 'SOURCE_ENTRY_VOIDED')
              and m.target_entry_id is not null
              and m.canonical_worker_id is not null
              and m.target_project_id is not null
             then public.worker_identity__internal_count_active_cross_project_on(
               m.canonical_worker_id,
               m.target_entry_id,
               m.target_project_id,
               v_today_vn
             )
             else 0
           end as active_cross_project_on_count,
           (
             m.hold_status = 'OPEN'
             and m.hold_reason in ('AMBIGUOUS_MULTI_SOURCE_TRANSFER', 'SOURCE_ENTRY_VOIDED')
             and m.target_entry_id is not null
             and m.target_deleted_at is null
             and m.target_voided_at is null
             and m.target_submission_state = 'SUBMITTED'
             and m.target_intake_confirmation_status = 'PENDING'
             and m.target_first_work_date is not null
             and m.target_first_work_date <= v_today_vn
             and exists (
               select 1
                 from public.direct_entry_employment_status_events ev
                where ev.entry_id = m.target_entry_id
                  and ev.status = 'ON'
                  and ev.effective_date <= v_today_vn
                  and not exists (
                    select 1
                      from public.direct_entry_employment_status_events sup
                     where sup.supersedes_event_id = ev.event_id
                  )
             )
           ) as target_eligible_to_confirm,
           coalesce(
             (
               select pg_catalog.jsonb_agg(
                        pg_catalog.jsonb_build_object(
                          'entry_id', srow.entry_id,
                          'employee_code', srow.employee_code,
                          'project_id', srow.project_id,
                          'project_name', srow.project_name,
                          'first_work_date', pg_catalog.to_char(srow.first_work_date, 'YYYY-MM-DD'),
                          'latest_status', srow.latest_status,
                          'voided', srow.voided
                        )
                        order by
                          srow.voided asc,
                          case when srow.latest_status = 'ON' then 0 else 1 end asc,
                          srow.first_work_date desc,
                          srow.entry_id asc
                      )
                 from (
                   select distinct on (se.entry_id)
                          se.entry_id,
                          se.employee_code,
                          se.project_id,
                          sp.display_name as project_name,
                          se.first_work_date,
                          coalesce((
                            select ev.status
                              from public.direct_entry_employment_status_events ev
                             where ev.entry_id = se.entry_id
                               and ev.effective_date <= v_today_vn
                               and not exists (
                                 select 1
                                   from public.direct_entry_employment_status_events sup
                                  where sup.supersedes_event_id = ev.event_id
                               )
                             order by ev.effective_date desc, ev.version desc
                             limit 1
                          ), 'UNCONFIRMED') as latest_status,
                          (se.voided_at is not null or se.deleted_at is not null) as voided
                     from public.direct_entries se
                     join public.direct_entry_projects sp
                       on sp.project_id = se.project_id
                     left join public.direct_entry_submissions ssub
                       on ssub.submission_id = se.submission_id
                    where se.entry_id = any(coalesce(m.source_entry_ids, '{}'::uuid[]))
                       or (
                         m.hold_reason in ('AMBIGUOUS_MULTI_SOURCE_TRANSFER', 'SOURCE_ENTRY_VOIDED')
                         and m.canonical_worker_id is not null
                         and m.target_entry_id is not null
                         and se.worker_id = m.canonical_worker_id
                         and se.entry_id <> m.target_entry_id
                         and se.project_id is distinct from m.target_project_id
                         and ssub.state = 'SUBMITTED'
                         and se.deleted_at is null
                         and se.voided_at is null
                         and se.first_work_date <= v_today_vn
                         and coalesce((
                           select ev.status
                             from public.direct_entry_employment_status_events ev
                            where ev.entry_id = se.entry_id
                              and ev.effective_date <= v_today_vn
                              and not exists (
                                select 1
                                  from public.direct_entry_employment_status_events sup
                                 where sup.supersedes_event_id = ev.event_id
                              )
                            order by ev.effective_date desc, ev.version desc
                            limit 1
                         ), 'UNCONFIRMED') = 'ON'
                       )
                    order by se.entry_id asc
                 ) srow
             ),
             '[]'::jsonb
           ) as source_entries
      from matched m
  )
  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'hold_id', e.hold_id,
               'hold_status', e.hold_status,
               'hold_reason', e.hold_reason,
               'national_id', e.national_id_normalized,
               'national_id_masked', public.worker_identity__internal_mask_cccd(e.national_id_normalized),
               'cccd_ref', public.worker_identity__internal_cccd_ref(e.national_id_normalized),
               'worker_id', e.worker_id,
               'worker_code', e.worker_code,
               'worker_display_name', e.worker_display_name,
               'target_entry_id', e.target_entry_id,
               'target_employee_code', e.target_employee_code,
               'target_project_id', e.target_project_id,
               'target_project_name', e.target_project_name,
               'target_intake_confirmation_status', e.target_intake_confirmation_status,
               'source_entry_ids', pg_catalog.to_jsonb(e.source_entry_ids),
               'source_entries', e.source_entries,
               'active_cross_project_on_count', e.active_cross_project_on_count,
               'can_confirm_target_now', (e.target_eligible_to_confirm and e.active_cross_project_on_count = 0),
               'source_reconciliation_ids', pg_catalog.to_jsonb(e.source_reconciliation_ids),
               'resolved_worker_id', e.resolved_worker_id,
               'resolved_by_user_id', e.resolved_by_user_id,
               'resolved_by_display_name', e.resolved_by_display_name,
               'resolved_at', case
                 when e.resolved_at is not null
                   then pg_catalog.to_char(e.resolved_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
                 else null
               end,
               'resolution_note', e.resolution_note,
               'created_at', pg_catalog.to_char(e.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
               'updated_at', pg_catalog.to_char(e.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
             )
             order by
               case when e.hold_status = 'OPEN' then 0 else 1 end asc,
               e.created_at desc,
               e.hold_id desc
           ),
           '[]'::jsonb
         )
    into v_items
    from enriched e;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'items', v_items
  );
end;
$function$;

revoke all on function public.worker_identity_list_review_holds(uuid, text, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_list_review_holds(uuid, text, integer)
  to service_role;

-- New service_role RPC: deterministically assign transfer source episode S on an OPEN transfer hold.
-- If S is already effective OFF -> immediately confirms target (+1) & resolves hold.
-- If S is still effective ON -> links target -> S, keeps target PENDING (+0), notifies PM of S, & resolves hold.
create or replace function public.worker_identity_assign_review_hold_source(
  p_actor_app_user_id uuid,
  p_hold_id uuid,
  p_source_entry_id uuid,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth_subject uuid;
  v_note text := nullif(pg_catalog.btrim(coalesce(p_note, '')), '');
  v_stored_note text;
  v_today_vn date := public.direct_entry_authorization_date();
  v_peek record;
  v_lock_cccd text := null;
  v_canonical_worker_id uuid := null;
  v_hold public.worker_identity_review_holds%rowtype;
  v_target public.direct_entries%rowtype;
  v_target_sub_state text := null;
  v_target_had_on boolean := false;
  v_source record;
  v_source_canonical_worker_id uuid := null;
  v_source_status text := null;
  v_target_confirmed boolean := false;
  v_notified_count integer := 0;
  v_before_guc_key text;
  v_had_before_guc boolean;
begin
  v_auth_subject := public.worker_identity__internal_assert_review_hold_ops(p_actor_app_user_id);

  if p_hold_id is null then
    raise exception 'REVIEW_HOLD_ID_REQUIRED' using errcode = '22023';
  end if;

  if p_source_entry_id is null then
    raise exception 'REVIEW_HOLD_SOURCE_INVALID' using errcode = '22023';
  end if;

  if v_note is not null and (pg_catalog.length(v_note) > 1000 or v_note ~ '[[:cntrl:]]') then
    raise exception 'REVIEW_HOLD_NOTE_INVALID' using errcode = '22023';
  end if;

  select h.national_id_normalized, h.worker_id
    into v_peek
    from public.worker_identity_review_holds h
   where h.hold_id = p_hold_id;

  if not found then
    raise exception 'REVIEW_HOLD_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_peek.worker_id is not null then
    v_canonical_worker_id := coalesce(
      public.worker_identity__internal_resolve_canonical_worker_id(v_peek.worker_id),
      v_peek.worker_id
    );
  end if;

  v_lock_cccd := v_peek.national_id_normalized;
  if v_lock_cccd is null and v_canonical_worker_id is not null then
    select case when wp.national_id_kind = 'CCCD_12' then wp.national_id_normalized else null end
      into v_lock_cccd
      from public.worker_profiles wp
     where wp.worker_id = v_canonical_worker_id;
  end if;

  -- Strict global lock order: advisory -> worker_profiles -> direct_entries ASC -> review_holds
  if v_lock_cccd is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('worker_cccd:' || v_lock_cccd, 0)
    );
    perform public.worker_identity__internal_lock_cccds(array[v_lock_cccd]);
  elsif v_canonical_worker_id is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('worker_identity_profile:' || v_canonical_worker_id::text, 0)
    );
  end if;

  if v_canonical_worker_id is not null then
    perform 1
      from public.worker_profiles wp
     where wp.worker_id = v_canonical_worker_id
     for update;

    perform 1
      from public.direct_entries e
     where e.worker_id = v_canonical_worker_id
     order by e.entry_id asc
     for update;
  end if;

  select h.*
    into v_hold
    from public.worker_identity_review_holds h
   where h.hold_id = p_hold_id
   for update;

  if not found then
    raise exception 'REVIEW_HOLD_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_hold.hold_status <> 'OPEN' then
    raise exception 'REVIEW_HOLD_ALREADY_RESOLVED' using errcode = 'PT409';
  end if;

  if v_hold.hold_reason not in ('AMBIGUOUS_MULTI_SOURCE_TRANSFER', 'SOURCE_ENTRY_VOIDED')
     or v_hold.target_entry_id is null
     or v_canonical_worker_id is null then
    raise exception 'REVIEW_HOLD_RESOLUTION_INVALID' using errcode = '22023';
  end if;

  select e.*
    into v_target
    from public.direct_entries e
   where e.entry_id = v_hold.target_entry_id;

  if not found
     or v_target.deleted_at is not null
     or v_target.voided_at is not null
     or v_target.intake_confirmation_status <> 'PENDING' then
    raise exception 'REVIEW_HOLD_RESOLUTION_INVALID' using errcode = '22023';
  end if;

  select s.state
    into v_target_sub_state
    from public.direct_entry_submissions s
   where s.submission_id = v_target.submission_id;

  if v_target_sub_state is distinct from 'SUBMITTED' then
    raise exception 'REVIEW_HOLD_RESOLUTION_INVALID' using errcode = '22023';
  end if;

  select e.entry_id,
         e.worker_id,
         e.project_id,
         e.deleted_at,
         e.voided_at,
         e.transfer_source_entry_id,
         s.state as submission_state
    into v_source
    from public.direct_entries e
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
   where e.entry_id = p_source_entry_id;

  if not found
     or v_source.deleted_at is not null
     or v_source.voided_at is not null
     or v_source.submission_state is distinct from 'SUBMITTED'
     or v_source.worker_id is null
     or v_source.entry_id = v_target.entry_id
     or v_source.project_id is not distinct from v_target.project_id
     or v_source.transfer_source_entry_id = v_target.entry_id then
    raise exception 'REVIEW_HOLD_SOURCE_INVALID' using errcode = '22023';
  end if;

  v_source_canonical_worker_id := coalesce(
    public.worker_identity__internal_resolve_canonical_worker_id(v_source.worker_id),
    v_source.worker_id
  );
  if v_source_canonical_worker_id is distinct from v_canonical_worker_id then
    raise exception 'REVIEW_HOLD_SOURCE_INVALID' using errcode = '22023';
  end if;

  select coalesce((
           select ev.status
             from public.direct_entry_employment_status_events ev
            where ev.entry_id = v_source.entry_id
              and ev.effective_date <= v_today_vn
              and not exists (
                select 1
                  from public.direct_entry_employment_status_events sup
                 where sup.supersedes_event_id = ev.event_id
              )
            order by ev.effective_date desc, ev.version desc
            limit 1
         ), 'UNCONFIRMED')
    into v_source_status;

  if v_source_status not in ('ON', 'OFF') then
    raise exception 'REVIEW_HOLD_SOURCE_INVALID' using errcode = '22023';
  end if;

  select exists (
           select 1
             from public.direct_entry_employment_status_events ev
            where ev.entry_id = v_target.entry_id
              and ev.status = 'ON'
              and ev.effective_date <= v_today_vn
              and not exists (
                select 1
                  from public.direct_entry_employment_status_events sup
                 where sup.supersedes_event_id = ev.event_id
              )
         )
    into v_target_had_on;

  v_before_guc_key := 'bi.worker_edit_history_before_' || pg_catalog.replace(v_target.entry_id::text, '-', '');
  v_had_before_guc := nullif(pg_catalog.current_setting(v_before_guc_key, true), '') is not null;

  if v_source_status = 'OFF'
     and v_target.first_work_date <= v_today_vn
     and v_target_had_on then
    perform pg_catalog.set_config('app.worker_identity_transfer_sync', 'true', true);
    update public.direct_entries
       set transfer_source_entry_id = v_source.entry_id,
           intake_confirmation_status = 'CONFIRMED',
           intake_confirmed_at = now(),
           transfer_activation_pending = false
     where entry_id = v_target.entry_id
     returning * into v_target;
    perform pg_catalog.set_config('app.worker_identity_transfer_sync', '', true);
    if not v_had_before_guc then
      perform pg_catalog.set_config(v_before_guc_key, '', true);
    end if;

    update public.worker_identity_transfer_notifications n
       set channel_state = 'RESOLVED',
           resolved_at = now(),
           resolution_reason = 'HOLD_SOURCE_ASSIGNED_CONFIRMED'
     where n.target_entry_id = v_target.entry_id
       and n.resolved_at is null;

    v_target_confirmed := true;
    v_notified_count := 0;
  else
    perform pg_catalog.set_config('app.worker_identity_transfer_sync', 'true', true);
    update public.direct_entries
       set transfer_source_entry_id = v_source.entry_id,
           intake_confirmation_status = 'PENDING',
           intake_confirmed_at = null,
           transfer_activation_pending = false
     where entry_id = v_target.entry_id
     returning * into v_target;
    perform pg_catalog.set_config('app.worker_identity_transfer_sync', '', true);
    if not v_had_before_guc then
      perform pg_catalog.set_config(v_before_guc_key, '', true);
    end if;

    update public.worker_identity_transfer_notifications n
       set channel_state = 'RESOLVED',
           resolved_at = now(),
           resolution_reason = 'SOURCE_CHANGED'
     where n.target_entry_id = v_target.entry_id
       and n.source_entry_id is distinct from v_source.entry_id
       and n.resolved_at is null;

    if v_source_status = 'ON' then
      v_notified_count := public.worker_identity__internal_sync_transfer_notifications(
        v_source.entry_id,
        v_target.entry_id
      );
    end if;
    v_target_confirmed := false;
  end if;

  v_stored_note := case
    when v_note is not null then '[ASSIGN_SOURCE] ' || v_note
    else '[ASSIGN_SOURCE]'
  end;

  update public.worker_identity_review_holds
     set hold_status = 'RESOLVED',
         resolved_by_user_id = p_actor_app_user_id,
         resolved_at = now(),
         resolution_note = v_stored_note,
         resolved_worker_id = coalesce(resolved_worker_id, v_canonical_worker_id)
   where hold_id = v_hold.hold_id
   returning * into v_hold;

  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref,
    scope_kind, outcome, reason_id, changed_fields
  ) values (
    v_auth_subject,
    p_actor_app_user_id,
    'worker_identity_assign_review_hold_source',
    'entry_admin',
    v_hold.hold_id::text,
    'all',
    'APPLIED',
    null,
    case when v_target_confirmed
      then array['review_hold_source_assigned', 'intake_confirmation_confirmed']
      else array['review_hold_source_assigned']
    end
  );

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'hold_id', v_hold.hold_id,
    'hold_status', v_hold.hold_status,
    'hold_reason', v_hold.hold_reason,
    'resolution', 'ASSIGN_SOURCE',
    'resolution_note', v_hold.resolution_note,
    'resolved_by_user_id', v_hold.resolved_by_user_id,
    'resolved_at', case
      when v_hold.resolved_at is not null
        then pg_catalog.to_char(v_hold.resolved_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      else null
    end,
    'target_entry_id', v_hold.target_entry_id,
    'target_entry_confirmed', v_target_confirmed,
    'target_intake_confirmation_status', v_target.intake_confirmation_status,
    'target_intake_confirmed_at', case
      when v_target.intake_confirmed_at is not null
        then pg_catalog.to_char(v_target.intake_confirmed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      else null
    end,
    'assigned_source_entry_id', v_source.entry_id,
    'source_current_status', v_source_status,
    'notifications_enqueued_count', v_notified_count
  );
end;
$function$;

revoke all on function public.worker_identity_assign_review_hold_source(uuid, uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_assign_review_hold_source(uuid, uuid, uuid, text)
  to service_role;

-- Update worker_identity_resolve_review_hold (exact 5-arg signature):
--   - KEPT_PENDING keeps hold_status = 'OPEN' (never silently removes from OPEN queue).
--   - CONFIRMED_TARGET fails closed with PT409 REVIEW_HOLD_SOURCE_STILL_ACTIVE if any
--     cross-project ON source remains, or PT409 REVIEW_HOLD_TRANSFER_UNRESOLVED if target
--     cannot be confirmed.
--   - DISMISSED / RESOLVED / MERGED reject active unlinked PENDING transfer holds with
--     PT409 REVIEW_HOLD_TRANSFER_UNRESOLVED.
create or replace function public.worker_identity_resolve_review_hold(
  p_actor_app_user_id uuid,
  p_hold_id uuid,
  p_resolution text,
  p_note text default null,
  p_confirm_target_entry boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth_subject uuid;
  v_resolution text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_resolution, '')));
  v_note text := nullif(pg_catalog.btrim(coalesce(p_note, '')), '');
  v_stored_note text;
  v_today_vn date := public.direct_entry_authorization_date();
  v_peek record;
  v_lock_cccd text := null;
  v_canonical_worker_id uuid := null;
  v_hold public.worker_identity_review_holds%rowtype;
  v_is_transfer_hold boolean := false;
  v_target public.direct_entries%rowtype;
  v_has_target boolean := false;
  v_target_sub_state text := null;
  v_target_had_on boolean := false;
  v_active_cross_project_on_count integer := 0;
  v_target_confirmed boolean := false;
  v_before_guc_key text;
  v_had_before_guc boolean;
begin
  v_auth_subject := public.worker_identity__internal_assert_review_hold_ops(p_actor_app_user_id);

  if p_hold_id is null then
    raise exception 'REVIEW_HOLD_ID_REQUIRED' using errcode = '22023';
  end if;

  if v_resolution not in ('RESOLVED', 'CONFIRMED_TARGET', 'KEPT_PENDING', 'MERGED', 'DISMISSED') then
    raise exception 'REVIEW_HOLD_RESOLUTION_INVALID' using errcode = '22023';
  end if;

  if (v_resolution in ('KEPT_PENDING', 'DISMISSED') and coalesce(p_confirm_target_entry, false))
     or (v_resolution = 'CONFIRMED_TARGET' and not coalesce(p_confirm_target_entry, false)) then
    raise exception 'REVIEW_HOLD_RESOLUTION_INVALID' using errcode = '22023';
  end if;

  if v_note is not null and (pg_catalog.length(v_note) > 1000 or v_note ~ '[[:cntrl:]]') then
    raise exception 'REVIEW_HOLD_NOTE_INVALID' using errcode = '22023';
  end if;

  select h.national_id_normalized, h.worker_id
    into v_peek
    from public.worker_identity_review_holds h
   where h.hold_id = p_hold_id;

  if not found then
    raise exception 'REVIEW_HOLD_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_peek.worker_id is not null then
    v_canonical_worker_id := coalesce(
      public.worker_identity__internal_resolve_canonical_worker_id(v_peek.worker_id),
      v_peek.worker_id
    );
  end if;

  v_lock_cccd := v_peek.national_id_normalized;
  if v_lock_cccd is null and v_canonical_worker_id is not null then
    select case when wp.national_id_kind = 'CCCD_12' then wp.national_id_normalized else null end
      into v_lock_cccd
      from public.worker_profiles wp
     where wp.worker_id = v_canonical_worker_id;
  end if;

  -- Strict global lock order (#629) before locking hold & direct_entries
  if v_lock_cccd is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('worker_cccd:' || v_lock_cccd, 0)
    );
    perform public.worker_identity__internal_lock_cccds(array[v_lock_cccd]);
  elsif v_canonical_worker_id is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('worker_identity_profile:' || v_canonical_worker_id::text, 0)
    );
  end if;

  if v_canonical_worker_id is not null then
    perform 1
      from public.worker_profiles wp
     where wp.worker_id = v_canonical_worker_id
     for update;

    perform 1
      from public.direct_entries e
     where e.worker_id = v_canonical_worker_id
     order by e.entry_id asc
     for update;
  end if;

  select h.*
    into v_hold
    from public.worker_identity_review_holds h
   where h.hold_id = p_hold_id
   for update;

  if not found then
    raise exception 'REVIEW_HOLD_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_hold.hold_status <> 'OPEN' then
    raise exception 'REVIEW_HOLD_ALREADY_RESOLVED' using errcode = 'PT409';
  end if;

  v_is_transfer_hold := v_hold.hold_reason in ('AMBIGUOUS_MULTI_SOURCE_TRANSFER', 'SOURCE_ENTRY_VOIDED');

  if v_hold.target_entry_id is not null then
    select e.*
      into v_target
      from public.direct_entries e
     where e.entry_id = v_hold.target_entry_id;
    v_has_target := found;
  end if;

  v_stored_note := case
    when v_note is not null then '[' || v_resolution || '] ' || v_note
    else '[' || v_resolution || ']'
  end;

  -- KEPT_PENDING: record note & audit while keeping hold strictly OPEN in the active queue.
  if v_resolution = 'KEPT_PENDING' then
    update public.worker_identity_review_holds
       set hold_status = 'OPEN',
           resolved_by_user_id = null,
           resolved_at = null,
           resolution_note = v_stored_note,
           updated_at = now()
     where hold_id = v_hold.hold_id
     returning * into v_hold;

    insert into public.direct_entry_audit_events (
      auth_subject, app_user_id, action, capability, resource_ref,
      scope_kind, outcome, reason_id, changed_fields
    ) values (
      v_auth_subject,
      p_actor_app_user_id,
      'worker_identity_resolve_review_hold',
      'entry_admin',
      v_hold.hold_id::text,
      'all',
      'APPLIED',
      null,
      array['review_hold_kept_pending']
    );

    return pg_catalog.jsonb_build_object(
      'ok', true,
      'hold_id', v_hold.hold_id,
      'hold_status', v_hold.hold_status,
      'hold_reason', v_hold.hold_reason,
      'resolution', v_resolution,
      'resolution_note', v_hold.resolution_note,
      'resolved_by_user_id', null,
      'resolved_at', null,
      'target_entry_id', v_hold.target_entry_id,
      'target_entry_confirmed', false,
      'target_intake_confirmation_status', case when v_has_target then v_target.intake_confirmation_status else null end,
      'target_intake_confirmed_at', case
        when v_has_target and v_target.intake_confirmed_at is not null
          then pg_catalog.to_char(v_target.intake_confirmed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
        else null
      end
    );
  end if;

  -- Fail-closed checks BEFORE mutating hold_status to RESOLVED
  if coalesce(p_confirm_target_entry, false) then
    if not v_is_transfer_hold or not v_has_target then
      raise exception 'REVIEW_HOLD_RESOLUTION_INVALID' using errcode = '22023';
    end if;

    v_active_cross_project_on_count := public.worker_identity__internal_count_active_cross_project_on(
      coalesce(v_canonical_worker_id, v_target.worker_id),
      v_target.entry_id,
      v_target.project_id,
      v_today_vn
    );

    if v_active_cross_project_on_count > 0 then
      raise exception 'REVIEW_HOLD_SOURCE_STILL_ACTIVE' using errcode = 'PT409';
    end if;

    if v_target.deleted_at is not null
       or v_target.voided_at is not null
       or v_target.intake_confirmation_status <> 'PENDING'
       or v_target.first_work_date > v_today_vn then
      raise exception 'REVIEW_HOLD_TRANSFER_UNRESOLVED' using errcode = 'PT409';
    end if;

    select s.state
      into v_target_sub_state
      from public.direct_entry_submissions s
     where s.submission_id = v_target.submission_id;

    select exists (
             select 1
               from public.direct_entry_employment_status_events ev
              where ev.entry_id = v_target.entry_id
                and ev.status = 'ON'
                and ev.effective_date <= v_today_vn
                and not exists (
                  select 1
                    from public.direct_entry_employment_status_events sup
                   where sup.supersedes_event_id = ev.event_id
                )
           )
      into v_target_had_on;

    if v_target_sub_state is distinct from 'SUBMITTED' or not v_target_had_on then
      raise exception 'REVIEW_HOLD_TRANSFER_UNRESOLVED' using errcode = 'PT409';
    end if;

    v_before_guc_key := 'bi.worker_edit_history_before_' || pg_catalog.replace(v_target.entry_id::text, '-', '');
    v_had_before_guc := nullif(pg_catalog.current_setting(v_before_guc_key, true), '') is not null;

    perform pg_catalog.set_config('app.worker_identity_transfer_sync', 'true', true);
    update public.direct_entries
       set intake_confirmation_status = 'CONFIRMED',
           intake_confirmed_at = now(),
           transfer_activation_pending = false
     where entry_id = v_target.entry_id
     returning * into v_target;
    perform pg_catalog.set_config('app.worker_identity_transfer_sync', '', true);
    if not v_had_before_guc then
      perform pg_catalog.set_config(v_before_guc_key, '', true);
    end if;

    update public.worker_identity_transfer_notifications n
       set channel_state = 'RESOLVED',
           resolved_at = now(),
           resolution_reason = 'HOLD_RESOLVED_CONFIRMED'
     where n.target_entry_id = v_target.entry_id
       and n.resolved_at is null;

    v_target_confirmed := true;
  elsif v_is_transfer_hold
        and v_has_target
        and v_target.deleted_at is null
        and v_target.voided_at is null
        and v_target.intake_confirmation_status = 'PENDING'
        and v_target.transfer_source_entry_id is null then
    raise exception 'REVIEW_HOLD_TRANSFER_UNRESOLVED' using errcode = 'PT409';
  end if;

  update public.worker_identity_review_holds
     set hold_status = 'RESOLVED',
         resolved_by_user_id = p_actor_app_user_id,
         resolved_at = now(),
         resolution_note = v_stored_note,
         resolved_worker_id = coalesce(resolved_worker_id, v_canonical_worker_id)
   where hold_id = v_hold.hold_id
   returning * into v_hold;

  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref,
    scope_kind, outcome, reason_id, changed_fields
  ) values (
    v_auth_subject,
    p_actor_app_user_id,
    'worker_identity_resolve_review_hold',
    'entry_admin',
    v_hold.hold_id::text,
    'all',
    'APPLIED',
    null,
    case when v_target_confirmed
      then array['review_hold_resolved', 'intake_confirmation_confirmed']
      else array['review_hold_resolved']
    end
  );

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'hold_id', v_hold.hold_id,
    'hold_status', v_hold.hold_status,
    'hold_reason', v_hold.hold_reason,
    'resolution', v_resolution,
    'resolution_note', v_hold.resolution_note,
    'resolved_by_user_id', v_hold.resolved_by_user_id,
    'resolved_at', case
      when v_hold.resolved_at is not null
        then pg_catalog.to_char(v_hold.resolved_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      else null
    end,
    'target_entry_id', v_hold.target_entry_id,
    'target_entry_confirmed', v_target_confirmed,
    'target_intake_confirmation_status', case when v_has_target then v_target.intake_confirmation_status else null end,
    'target_intake_confirmed_at', case
      when v_has_target and v_target.intake_confirmed_at is not null
        then pg_catalog.to_char(v_target.intake_confirmed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      else null
    end
  );
end;
$function$;

revoke all on function public.worker_identity_resolve_review_hold(uuid, uuid, text, text, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_resolve_review_hold(uuid, uuid, text, text, boolean)
  to service_role;

-- ---------------------------------------------------------------------------
-- 4. Fix #3: Remove CCCD matching from GET /api/direct-entry/workers?search=
--    and harden POST /api/direct-entry/worker-profiles/search for all viewers
-- ---------------------------------------------------------------------------

-- 4a. direct_entry_list_workers_search (internal, revoked from ALL, exact 13-arg signature)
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
  v_authz_managed boolean := false;
  v_can_withdraw_all boolean := false;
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
  select coalesce(u.authz_managed, false)
    into v_authz_managed
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id;

  v_can_withdraw_all :=
    coalesce(v_authz_managed, false)
    and public.direct_entry_authz__internal_has_paired_capability(
      p_app_user_id, 'duplicate_cccd_withdraw', 'ALL', null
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
       and (
         p_search is null
         or pg_catalog.strpos(pg_catalog.lower(coalesce(e.worker_details->>'display_name', '')), pg_catalog.lower(p_search)) > 0
         or pg_catalog.strpos(pg_catalog.lower(coalesce(e.employee_code, '')), pg_catalog.lower(p_search)) > 0
         or pg_catalog.strpos(pg_catalog.lower(coalesce(wp.worker_code, '')), pg_catalog.lower(p_search)) > 0
         or (
           e.worker_id is not null
           and exists (
             select 1
               from public.worker_code_aliases wca
              where wca.worker_id = e.worker_id
                and wca.is_active
                and pg_catalog.strpos(pg_catalog.lower(wca.alias_code), pg_catalog.lower(p_search)) > 0
           )
         )
       )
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
               'can_self_withdraw', coalesce(
                 sw_ctx.cccd_canonical is not null
                 and (
                   t.created_by_user_id = p_app_user_id
                   or v_can_withdraw_all
                   or sw_ctx.is_pm
                 )
                 and exists (
                   select 1
                     from public.direct_entries dup
                     join public.direct_entry_submissions ds
                       on ds.submission_id = dup.submission_id
                     join lateral (
                       select ev.status
                         from public.direct_entry_employment_status_events ev
                        where ev.entry_id = dup.entry_id
                        order by ev.version desc
                        limit 1
                     ) dst on true
                    where dup.entry_id <> t.entry_id
                      and dup.deleted_at is null
                      and dup.voided_at is null
                      and ds.state = 'SUBMITTED'
                      and dup.project_id = t.project_id
                      and dup.first_work_date = t.first_work_date
                      and dst.status in ('ON', 'OFF')
                      and dup.worker_details->'national_id'->>'state' = 'provided'
                      and public.direct_entry_canonical_national_id(dup.worker_details->'national_id'->>'value') = sw_ctx.cccd_canonical
                 ),
                 false
               ),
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
               'is_project_manager', sw_ctx.is_pm,
               'allowed_actions', pg_catalog.jsonb_build_object(
                 'view', true,
                 'view_pii', v_view_pii,
                 'view_payment', v_view_payment,
                 'direct_edit', public.direct_entry_resolve_direct_edit_authority(
                   p_auth_subject, p_app_user_id, t.created_by_user_id, t.team_id,
                   t.project_id, v_is_full_admin, v_team_leader_team_id
                 ) is not null,
                 'propose_change', sw_ctx.is_pm,
                 'propose_change_code', case
                   when sw_ctx.is_pm then null
                   else 'NOT_PROJECT_MANAGER'
                 end
               )
             ) order by t.created_at desc, t.entry_id desc), '[]'::jsonb)
        from trimmed t
        cross join lateral (
          select coalesce(public.direct_entry_actor_is_assigned_project_manager(p_app_user_id, t.project_id), false) as is_pm,
                 case
                   when t.employment_status in ('ON', 'OFF')
                    and t.worker_details->'national_id'->>'state' = 'provided'
                   then public.direct_entry_canonical_national_id(t.worker_details->'national_id'->>'value')
                   else null
                 end as cccd_canonical
        ) sw_ctx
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

-- 4b. worker_identity_list_workers_filtered (exact 16-arg signature, CCCD matching removed)
create or replace function public.worker_identity_list_workers_filtered(
  p_actor_app_user_id uuid,
  p_scope text,
  p_worker_id uuid default null,
  p_intake_confirmation_status text default null,
  p_project_id text default null,
  p_search text default null,
  p_page_size integer default 25,
  p_authorization_date date default null,
  p_recruiter_id uuid default null,
  p_employment_status text default null,
  p_cursor text default null,
  p_first_work_date_from date default null,
  p_first_work_date_to date default null,
  p_provider_type text default null,
  p_labor_type text default null,
  p_include_worker_account_state boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth_subject uuid;
  v_authz_managed boolean := false;
  v_can_withdraw_all boolean := false;
  v_audience jsonb;
  v_scope text;
  v_recruiter_ids uuid[];
  v_project_ids text[];
  v_team_id uuid;
  v_is_full_admin boolean := false;
  v_can_provision boolean := false;
  v_team_leader_team_id uuid := null;
  v_page_size integer := coalesce(p_page_size, 25);
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_intake_status text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_intake_confirmation_status, ''))), '');
  v_provider_type text := nullif(pg_catalog.btrim(coalesce(p_provider_type, '')), '');
  v_labor_type text := nullif(pg_catalog.btrim(coalesce(p_labor_type, '')), '');
  v_search text := nullif(pg_catalog.btrim(coalesce(p_search, '')), '');
  v_target_worker_id uuid := null;
  v_cursor_stamp timestamptz := null;
  v_cursor_id uuid := null;
  v_scanned integer := 0;
  v_items jsonb := '[]'::jsonb;
  v_next_cursor text := null;
  v_summary jsonb := pg_catalog.jsonb_build_object('total_workers', 0, 'project_count', 0, 'recruiter_count', 0);
begin
  if p_actor_app_user_id is null then
    raise exception 'actor mapping denied' using errcode = '42501';
  end if;

  select u.auth_subject, coalesce(u.authz_managed, false)
    into v_auth_subject, v_authz_managed
    from public.direct_entry_app_users u
   where u.app_user_id = p_actor_app_user_id
     and u.enabled;

  if not found or v_auth_subject is null then
    raise exception 'actor mapping denied' using errcode = '42501';
  end if;

  v_can_withdraw_all :=
    coalesce(v_authz_managed, false)
    and public.direct_entry_authz__internal_has_paired_capability(
      p_actor_app_user_id, 'duplicate_cccd_withdraw', 'ALL', null
    );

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

  if v_page_size < 1 or v_page_size > 100 then
    raise exception 'invalid page size' using errcode = '22023';
  end if;
  if v_intake_status is not null and v_intake_status not in ('PENDING', 'CONFIRMED') then
    raise exception 'invalid intake confirmation status filter' using errcode = '22023';
  end if;
  if p_employment_status is not null and p_employment_status not in ('UNCONFIRMED', 'ON', 'OFF') then
    raise exception 'invalid employment status filter' using errcode = '22023';
  end if;
  if v_provider_type is not null and v_provider_type not in ('hrp', 'hrp_direct', 'hrp_ctv', 'vendor') then
    raise exception 'invalid provider type filter' using errcode = '22023';
  end if;
  if v_labor_type is not null and v_labor_type !~ '^[A-Z][A-Z0-9_]{0,63}$' then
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
  if v_search is not null then
    if pg_catalog.char_length(v_search) > 100 or v_search ~ '[[:cntrl:]]' then
      raise exception 'invalid worker search' using errcode = '22023';
    end if;
  end if;

  if p_worker_id is not null then
    v_target_worker_id := coalesce(
      public.worker_identity__internal_resolve_canonical_worker_id(p_worker_id),
      p_worker_id
    );
  end if;

  begin
    perform public.direct_entry_assert_actor_app_user_admin(v_auth_subject, p_actor_app_user_id);
    v_is_full_admin := true;
  exception when insufficient_privilege then
    v_is_full_admin := false;
  end;

  if coalesce(p_include_worker_account_state, false) then
    begin
      perform public.direct_entry_assert_actor_external_account_provisioner(v_auth_subject, p_actor_app_user_id);
      v_can_provision := true;
    exception when insufficient_privilege then
      v_can_provision := false;
    end;
  end if;

  begin
    v_team_leader_team_id := public.direct_entry_assert_team_leader_current_team(
      v_auth_subject, p_actor_app_user_id, null
    );
  exception when insufficient_privilege then
    v_team_leader_team_id := null;
  end;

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
       and (v_target_worker_id is null or e.worker_id = v_target_worker_id)
       and (v_intake_status is null or e.intake_confirmation_status = v_intake_status)
       and (v_project_id is null or e.project_id = v_project_id)
       and (p_recruiter_id is null or e.recruiter_id = p_recruiter_id)
       and (p_employment_status is null or st.status = p_employment_status)
       and (p_first_work_date_from is null or e.first_work_date >= p_first_work_date_from)
       and (p_first_work_date_to is null or e.first_work_date <= p_first_work_date_to)
       and (
         v_provider_type is null
         or (v_provider_type = 'hrp' and e.provider_type = 'hrp')
         or (v_provider_type = 'hrp_direct' and e.provider_type = 'hrp' and e.collaborator_id is null)
         or (v_provider_type = 'hrp_ctv' and e.provider_type = 'hrp' and e.collaborator_id is not null)
         or (v_provider_type = 'vendor' and e.provider_type = 'vendor')
       )
       and (v_labor_type is null or e.labor_type = v_labor_type)
       and (
         v_search is null
         or pg_catalog.strpos(pg_catalog.lower(coalesce(e.worker_details->>'display_name', '')), pg_catalog.lower(v_search)) > 0
         or pg_catalog.strpos(pg_catalog.lower(coalesce(e.employee_code, '')), pg_catalog.lower(v_search)) > 0
         or pg_catalog.strpos(pg_catalog.lower(coalesce(wp.worker_code, '')), pg_catalog.lower(v_search)) > 0
         or (
           e.worker_id is not null
           and exists (
             select 1
               from public.worker_code_aliases wca
              where wca.worker_id = e.worker_id
                and wca.is_active
                and pg_catalog.strpos(pg_catalog.lower(wca.alias_code), pg_catalog.lower(v_search)) > 0
           )
         )
       )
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
      select coalesce(pg_catalog.jsonb_agg(
               (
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
                   'can_self_withdraw', coalesce(
                     sw_ctx.cccd_canonical is not null
                     and (
                       t.created_by_user_id = p_actor_app_user_id
                       or v_can_withdraw_all
                       or sw_ctx.is_pm
                     )
                     and exists (
                       select 1
                         from public.direct_entries dup
                         join public.direct_entry_submissions ds
                           on ds.submission_id = dup.submission_id
                         join lateral (
                           select ev.status
                             from public.direct_entry_employment_status_events ev
                            where ev.entry_id = dup.entry_id
                            order by ev.version desc
                            limit 1
                         ) dst on true
                        where dup.entry_id <> t.entry_id
                          and dup.deleted_at is null
                          and dup.voided_at is null
                          and ds.state = 'SUBMITTED'
                          and dup.project_id = t.project_id
                          and dup.first_work_date = t.first_work_date
                          and dst.status in ('ON', 'OFF')
                          and dup.worker_details->'national_id'->>'state' = 'provided'
                          and public.direct_entry_canonical_national_id(dup.worker_details->'national_id'->>'value') = sw_ctx.cccd_canonical
                     ),
                     false
                   ),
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
                   'is_project_manager', sw_ctx.is_pm,
                   'allowed_actions', pg_catalog.jsonb_build_object(
                     'view', true,
                     'view_pii', true,
                     'view_payment', true,
                     'direct_edit', public.direct_entry_resolve_direct_edit_authority(
                       v_auth_subject, p_actor_app_user_id, t.created_by_user_id, t.team_id,
                       t.project_id, v_is_full_admin, v_team_leader_team_id
                     ) is not null,
                     'propose_change', sw_ctx.is_pm,
                     'propose_change_code', case
                       when sw_ctx.is_pm then null
                       else 'NOT_PROJECT_MANAGER'
                     end
                   )
                 ) || case
                   when coalesce(p_include_worker_account_state, false) then pg_catalog.jsonb_build_object(
                     'worker_account_linked', l.is_linked,
                     'can_reset_worker_password', (v_is_full_admin and l.is_linked),
                     'cccd_locked', l.is_linked
                   ) || case
                     when v_can_provision then pg_catalog.jsonb_build_object(
                       'worker_account_state', case
                         when c.cccd is null then 'MISSING_CCCD'
                         when wa.account_state in ('ACTIVE', 'LOCKED') then 'EXISTS'
                         else 'AVAILABLE'
                       end
                     )
                     else '{}'::jsonb
                   end
                   else '{}'::jsonb
                 end
               )
               order by t.created_at desc, t.entry_id desc
             ), '[]'::jsonb)
        from trimmed t
        cross join lateral (
          select coalesce(public.direct_entry_actor_is_assigned_project_manager(p_actor_app_user_id, t.project_id), false) as is_pm,
                 case
                   when t.employment_status in ('ON', 'OFF')
                    and t.worker_details->'national_id'->>'state' = 'provided'
                   then public.direct_entry_canonical_national_id(t.worker_details->'national_id'->>'value')
                   else null
                 end as cccd_canonical
        ) sw_ctx
        cross join lateral (
          select public.worker_account__internal_entry_cccd_locked(t.entry_id) as is_linked
        ) l
        cross join lateral (
          select case when t.worker_details->'national_id'->>'state' = 'provided'
            then public.worker_account__internal_normalize_cccd(t.worker_details->'national_id'->>'value')
          end as cccd
        ) c
        left join public.worker_accounts wa
          on wa.cccd_normalized = c.cccd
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
    'authorization_date', coalesce(p_authorization_date, public.direct_entry_authorization_date())
  );
end;
$function$;

revoke all on function public.worker_identity_list_workers_filtered(
  uuid, text, uuid, text, text, text, integer, date, uuid, text, text, date, date, text, text, boolean
) from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_list_workers_filtered(
  uuid, text, uuid, text, text, text, integer, date, uuid, text, text, date, date, text, text, boolean
) to service_role;

-- 4c. Align worker_identity__internal_can_view_any & _can_view_profile with
--     direct_entry_worker_directory_audience (including active verified recruiters),
--     and mask raw phone/address/national_id for non-intake viewers in search_profiles.
create or replace function public.worker_identity__internal_can_view_any(
  p_auth_subject uuid,
  p_app_user_id uuid
)
returns boolean
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_today date := public.direct_entry_authorization_date();
  v_authz_managed boolean := false;
  v_tl_team_id uuid := null;
  v_link_count integer := 0;
  v_grants jsonb;
begin
  if public.worker_identity__internal_can_intake(p_auth_subject, p_app_user_id) then
    return true;
  end if;

  if public.worker_identity__internal_has_global_view(p_app_user_id) then
    return true;
  end if;

  begin
    v_tl_team_id := public.direct_entry_assert_team_leader_current_team(
      p_auth_subject, p_app_user_id, null
    );
  exception when insufficient_privilege then
    v_tl_team_id := null;
  end;
  if v_tl_team_id is not null then
    return true;
  end if;

  -- Active verified recruiter link (matches direct_entry_worker_directory_audience 'recruited' scope)
  select count(*)::integer
    into v_link_count
    from public.direct_entry_app_user_recruiter_links l
   where l.app_user_id = p_app_user_id
     and l.verified
     and l.is_current;

  if v_link_count = 1 and exists (
    select 1
      from public.direct_entry_app_user_recruiter_links l
      join public.recruiters r
        on r.recruiter_id = l.recruiter_id
       and r.active
      join public.direct_entry_app_users u
        on u.app_user_id = l.app_user_id
       and u.enabled
     where l.app_user_id = p_app_user_id
       and l.verified
       and l.is_current
       and not l.suspended_by_account_disable
       and l.valid_from <= v_today
       and (l.valid_to is null or (l.valid_to > l.valid_from and v_today < l.valid_to))
  ) then
    return true;
  end if;

  select coalesce(u.authz_managed, false)
    into v_authz_managed
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id;

  if not coalesce(v_authz_managed, false) then
    return false;
  end if;

  v_grants := public.direct_entry_authz__internal_resolve_effective_grants(p_app_user_id);
  return exists (
    select 1
      from pg_catalog.jsonb_to_recordset(v_grants) as g(capability text, scope_kind text)
     where g.capability in ('entry_privileged_edit', 'entry_view', 'change_review')
       and g.scope_kind in ('OWN', 'CONTEXT_TEAM', 'ALL')
  );
end;
$function$;

revoke all on function public.worker_identity__internal_can_view_any(uuid, uuid)
  from public, anon, authenticated, service_role;

create or replace function public.worker_identity__internal_can_view_profile(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_worker_id uuid
)
returns boolean
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_today date := public.direct_entry_authorization_date();
  v_wp public.worker_profiles%rowtype;
  v_authz_managed boolean := false;
  v_tl_team_id uuid := null;
  v_link_count integer := 0;
  v_recruiter_id uuid := null;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  if p_worker_id is null then
    return false;
  end if;

  select wp.*
    into v_wp
    from public.worker_profiles wp
   where wp.worker_id = p_worker_id;

  if not found then
    return false;
  end if;

  if public.worker_identity__internal_has_global_view(p_app_user_id) then
    return true;
  end if;

  if v_wp.created_by_user_id = p_app_user_id then
    return true;
  end if;

  begin
    v_tl_team_id := public.direct_entry_assert_team_leader_current_team(
      p_auth_subject, p_app_user_id, null
    );
  exception when insufficient_privilege then
    v_tl_team_id := null;
  end;

  select count(*)::integer
    into v_link_count
    from public.direct_entry_app_user_recruiter_links l
   where l.app_user_id = p_app_user_id
     and l.verified
     and l.is_current;

  if v_link_count = 1 then
    select l.recruiter_id
      into v_recruiter_id
      from public.direct_entry_app_user_recruiter_links l
      join public.recruiters r
        on r.recruiter_id = l.recruiter_id
       and r.active
      join public.direct_entry_app_users u
        on u.app_user_id = l.app_user_id
       and u.enabled
     where l.app_user_id = p_app_user_id
       and l.verified
       and l.is_current
       and not l.suspended_by_account_disable
       and l.valid_from <= v_today
       and (l.valid_to is null or (l.valid_to > l.valid_from and v_today < l.valid_to));
  end if;

  select coalesce(u.authz_managed, false)
    into v_authz_managed
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id;

  return exists (
    select 1
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
     where e.worker_id = p_worker_id
       and e.deleted_at is null
       and e.voided_at is null
       and (
         e.created_by_user_id = p_app_user_id
         or (
           s.state <> 'DRAFT'
           and (
             public.direct_entry_actor_can_access_project(p_app_user_id, e.project_id)
             or (v_recruiter_id is not null and e.recruiter_id = v_recruiter_id)
             or (v_tl_team_id is not null and e.team_id = v_tl_team_id)
             or (
               coalesce(v_authz_managed, false)
               and e.team_id is not null
               and (
                 public.direct_entry_authz__internal_has_paired_capability(
                   p_app_user_id, 'entry_privileged_edit', 'CONTEXT_TEAM', e.team_id::text
                 )
                 or public.direct_entry_authz__internal_has_paired_capability(
                   p_app_user_id, 'change_review', 'CONTEXT_TEAM', e.team_id::text
                 )
               )
             )
           )
         )
       )
  );
end;
$function$;

revoke all on function public.worker_identity__internal_can_view_profile(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;

create or replace function public.worker_identity_search_profiles(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_query text default null,
  p_national_id text default null,
  p_code text default null,
  p_page_size integer default 20,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_page_size integer := coalesce(p_page_size, 20);
  v_offset integer := coalesce(p_offset, 0);
  v_query text := nullif(pg_catalog.btrim(coalesce(p_query, '')), '');
  v_raw_nid text := nullif(pg_catalog.btrim(coalesce(p_national_id, '')), '');
  v_raw_code text := nullif(pg_catalog.btrim(coalesce(p_code, '')), '');
  v_query_digits text := null;
  v_can_intake boolean := false;
  v_filter_cccd text := null;
  v_filter_nid_kind text := null;
  v_filter_code_mode boolean := false;
  v_code_resolved jsonb := null;
  v_filter_code_worker_id uuid := null;
  v_matched_entry_id uuid := null;
  v_filter_name_norm text := null;
  v_matched_via text := 'LIST';
  v_total integer := 0;
  v_items jsonb := '[]'::jsonb;
begin
  if not public.worker_identity__internal_can_view_any(p_auth_subject, p_app_user_id) then
    raise exception 'WORKER_IDENTITY_ACCESS_DENIED' using errcode = '42501';
  end if;

  if v_page_size < 1 or v_page_size > 50 or v_offset < 0 or v_offset > 5000 then
    raise exception 'WORKER_SEARCH_PAGE_INVALID' using errcode = '22023';
  end if;

  if (v_query is not null and (pg_catalog.char_length(v_query) > 200 or v_query ~ '[[:cntrl:]]'))
     or (v_raw_nid is not null and (pg_catalog.char_length(v_raw_nid) > 64 or v_raw_nid ~ '[[:cntrl:]]'))
     or (v_raw_code is not null and (pg_catalog.char_length(v_raw_code) > 64 or v_raw_code ~ '[[:cntrl:]]')) then
    raise exception 'WORKER_SEARCH_QUERY_INVALID' using errcode = '22023';
  end if;

  v_can_intake := public.worker_identity__internal_can_intake(p_auth_subject, p_app_user_id);

  if v_raw_nid is not null then
    v_filter_cccd := public.worker_identity_normalize_cccd_12(v_raw_nid);
    if v_filter_cccd is null then
      raise exception 'WORKER_NATIONAL_ID_INVALID' using errcode = '22023';
    end if;
    v_filter_nid_kind := 'CCCD_12';
    v_matched_via := 'CCCD';
  end if;

  if v_raw_code is not null then
    v_filter_code_mode := true;
    v_code_resolved := public.worker_identity_resolve_code(v_raw_code);
    if coalesce((v_code_resolved->>'found')::boolean, false)
       and nullif(v_code_resolved->>'worker_id', '') is not null then
      v_filter_code_worker_id := (v_code_resolved->>'worker_id')::uuid;
      v_matched_entry_id := nullif(v_code_resolved->>'entry_id', '')::uuid;
    end if;
    v_matched_via := 'CODE';
  end if;

  if v_query is not null then
    v_query_digits := pg_catalog.regexp_replace(v_query, '[\s\-]+', '', 'g');
    if not v_filter_code_mode and (v_query ~* '^NLD-[0-9]{7,}$' or v_query ~* '^hrp-[0-9]{4}-[0-9]{6}$') then
      v_filter_code_mode := true;
      v_code_resolved := public.worker_identity_resolve_code(v_query);
      if coalesce((v_code_resolved->>'found')::boolean, false)
         and nullif(v_code_resolved->>'worker_id', '') is not null then
        v_filter_code_worker_id := (v_code_resolved->>'worker_id')::uuid;
        v_matched_entry_id := nullif(v_code_resolved->>'entry_id', '')::uuid;
      end if;
      v_matched_via := 'CODE';
    elsif v_filter_cccd is null and public.worker_identity_normalize_cccd_12(v_query) is not null then
      v_filter_cccd := public.worker_identity_normalize_cccd_12(v_query);
      v_filter_nid_kind := 'CCCD_12';
      v_matched_via := 'CCCD';
    elsif v_filter_cccd is null
          and v_query_digits ~ '^[0-9]{9}$'
          and v_query_digits <> '000000000' then
      v_filter_cccd := v_query_digits;
      v_filter_nid_kind := 'CMND_9';
      v_matched_via := 'CCCD';
    else
      v_filter_name_norm := public.worker_identity_normalize_name(v_query);
      if v_matched_via = 'LIST' then
        v_matched_via := 'NAME';
      end if;
    end if;
  end if;

  if v_filter_code_mode and v_filter_code_worker_id is null then
    return pg_catalog.jsonb_build_object(
      'items', '[]'::jsonb,
      'total', 0,
      'page_size', v_page_size,
      'offset', v_offset
    );
  end if;

  with matched as (
    select wp.*
      from public.worker_profiles wp
     where wp.merged_into_worker_id is null
       and (
         v_filter_cccd is null
         or (wp.national_id_kind = v_filter_nid_kind and wp.national_id_normalized = v_filter_cccd)
       )
       and (v_filter_code_worker_id is null or wp.worker_id = v_filter_code_worker_id)
       and (v_filter_name_norm is null or pg_catalog.strpos(wp.display_name_norm, v_filter_name_norm) > 0)
       and public.worker_identity__internal_can_view_profile(p_auth_subject, p_app_user_id, wp.worker_id)
  ),
  counted as (
    select count(*)::integer as total from matched
  ),
  paged as (
    select m.*
      from matched m
     order by m.updated_at desc, m.worker_id desc
     limit v_page_size
    offset v_offset
  )
  select (select total from counted),
         coalesce(
           (
             select pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'worker_id', p.worker_id,
                        'worker_code', p.worker_code,
                        'identity_status', p.identity_status,
                        'display_name', p.display_name,
                        'date_of_birth', case when p.date_of_birth is null then null else pg_catalog.to_char(p.date_of_birth, 'YYYY-MM-DD') end,
                        'gender', p.gender,
                        'phone', case when v_can_intake then p.phone else null end,
                        'address', case when v_can_intake then p.address else null end,
                        'national_id_kind', p.national_id_kind,
                        'national_id_masked', public.worker_identity__internal_mask_cccd(p.national_id_normalized),
                        'national_id', case when v_can_intake then p.national_id_normalized else null end,
                        'cccd_ref', case when p.national_id_kind = 'CCCD_12' then public.worker_identity__internal_cccd_ref(p.national_id_normalized) else null end,
                        'version', p.version,
                        'cccd_locked', public.worker_identity__internal_profile_cccd_locked(p.worker_id),
                        'episode_count', (
                          select count(*)::integer
                            from public.direct_entries e
                           where e.worker_id = p.worker_id
                             and e.deleted_at is null
                             and e.voided_at is null
                        ),
                        'matched_via', v_matched_via,
                        'matched_entry_id', case when v_matched_via = 'CODE' then v_matched_entry_id else null end,
                        'created_at', p.created_at,
                        'updated_at', p.updated_at
                      )
                      order by p.updated_at desc, p.worker_id desc
                    )
               from paged p
           ),
           '[]'::jsonb
         )
    into v_total, v_items;

  return pg_catalog.jsonb_build_object(
    'items', v_items,
    'total', coalesce(v_total, 0),
    'page_size', v_page_size,
    'offset', v_offset
  );
end;
$function$;

revoke all on function public.worker_identity_search_profiles(uuid, uuid, text, text, text, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_search_profiles(uuid, uuid, text, text, text, integer, integer)
  to service_role;

-- ---------------------------------------------------------------------------
-- 5. Part D: Owner Alignment & Fail-Closed SECURITY DEFINER / ACL Postcheck
-- ---------------------------------------------------------------------------
do $align_and_verify_worker_identity_pr87_fixes$
declare
  v_service_rpcs text[] := array[
    'public.worker_identity_list_review_holds(uuid, text, integer)',
    'public.worker_identity_assign_review_hold_source(uuid, uuid, uuid, text)',
    'public.worker_identity_resolve_review_hold(uuid, uuid, text, text, boolean)',
    'public.worker_identity_list_workers_filtered(uuid, text, uuid, text, text, text, integer, date, uuid, text, text, date, date, text, text, boolean)',
    'public.worker_identity_search_profiles(uuid, uuid, text, text, text, integer, integer)'
  ];
  v_internal_secdef_fns text[] := array[
    'public.worker_identity__trg_worker_profiles_guard()',
    'public.worker_identity__trg_review_holds_guard()',
    'public.worker_identity__internal_inspect_cccd(text, uuid, uuid, uuid)',
    'public.worker_identity__internal_auto_link_worker_account_entry(uuid)',
    'public.worker_identity__internal_evaluate_transfer_on_start(uuid, date, boolean)',
    'public.worker_identity__internal_count_active_cross_project_on(uuid, uuid, text, date)',
    'public.worker_identity__internal_handle_source_voided(uuid)',
    'public.worker_identity__trg_direct_entry_transfer()',
    'public.direct_entry_list_workers_search(text, uuid, uuid, text, text, uuid, text, text, integer, date, date, text, text)',
    'public.worker_identity__internal_can_view_any(uuid, uuid)',
    'public.worker_identity__internal_can_view_profile(uuid, uuid, uuid)'
  ];
  v_sig text;
  v_oid oid;
  v_proc_owner oid;
  v_base_owner_oid oid;
  v_base_owner name;
  v_base_owner_bypassrls boolean := false;
  v_can_set_owner boolean := false;
  v_rec record;
  v_tbl text;
  v_rls_forced boolean;
begin
  select c.relowner, r.rolname, (r.rolsuper or r.rolbypassrls)
    into v_base_owner_oid, v_base_owner, v_base_owner_bypassrls
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entries'::pg_catalog.regclass;

  if v_base_owner is null or v_base_owner_oid is null or not coalesce(v_base_owner_bypassrls, false) then
    raise exception 'Worker Identity PR #87 review fixes postcheck failed: base owner missing or lacks BYPASSRLS'
      using errcode = '55000';
  end if;

  v_can_set_owner := pg_catalog.pg_has_role(current_user, v_base_owner_oid, 'SET');

  foreach v_tbl in array array[
    'public.worker_profiles',
    'public.worker_identity_review_holds',
    'public.worker_code_aliases',
    'public.worker_profile_revisions',
    'public.worker_identity_transfer_notifications'
  ] loop
    select (c.relrowsecurity and c.relforcerowsecurity)
      into v_rls_forced
      from pg_catalog.pg_class c
     where c.oid = v_tbl::pg_catalog.regclass;

    if not coalesce(v_rls_forced, false)
       or pg_catalog.has_table_privilege('public', v_tbl, 'SELECT,INSERT,UPDATE,DELETE')
       or pg_catalog.has_table_privilege('anon', v_tbl, 'SELECT,INSERT,UPDATE,DELETE')
       or pg_catalog.has_table_privilege('authenticated', v_tbl, 'SELECT,INSERT,UPDATE,DELETE') then
      raise exception 'Worker Identity PR #87 review fixes postcheck failed: table RLS/ACL drift on %', v_tbl
        using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_service_rpcs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Worker Identity PR #87 review fixes postcheck failed: missing service RPC %', v_sig using errcode = '55000';
    end if;
    select p.proowner into v_proc_owner from pg_catalog.pg_proc p where p.oid = v_oid;
    if v_can_set_owner and v_proc_owner is distinct from v_base_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_base_owner);
    end if;
    execute pg_catalog.format('revoke all on function %s from public, anon, authenticated, service_role', v_sig);
    execute pg_catalog.format('grant execute on function %s to service_role', v_sig);

    select p.prosecdef, p.proconfig, (r.rolsuper or r.rolbypassrls) as owner_bypassrls
      into v_rec
      from pg_catalog.pg_proc p
      join pg_catalog.pg_roles r on r.oid = p.proowner
     where p.oid = v_oid;

    if not coalesce(v_rec.prosecdef, false)
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[])))
       or not coalesce(v_rec.owner_bypassrls, false) then
      raise exception 'Worker Identity PR #87 review fixes postcheck failed: definer/search_path/BYPASSRLS invalid on %', v_sig using errcode = '55000';
    end if;

    if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'Worker Identity PR #87 review fixes postcheck failed: RPC ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_internal_secdef_fns loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Worker Identity PR #87 review fixes postcheck failed: missing internal fn %', v_sig using errcode = '55000';
    end if;
    select p.proowner into v_proc_owner from pg_catalog.pg_proc p where p.oid = v_oid;
    if v_can_set_owner and v_proc_owner is distinct from v_base_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_base_owner);
    end if;
    execute pg_catalog.format('revoke all on function %s from public, anon, authenticated, service_role', v_sig);

    select p.prosecdef, p.proconfig, (r.rolsuper or r.rolbypassrls) as owner_bypassrls
      into v_rec
      from pg_catalog.pg_proc p
      join pg_catalog.pg_roles r on r.oid = p.proowner
     where p.oid = v_oid;

    if not coalesce(v_rec.prosecdef, false)
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[])))
       or not coalesce(v_rec.owner_bypassrls, false) then
      raise exception 'Worker Identity PR #87 review fixes postcheck failed: internal definer/search_path/BYPASSRLS invalid on %', v_sig using errcode = '55000';
    end if;

    if pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE') then
      raise exception 'Worker Identity PR #87 review fixes postcheck failed: internal ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;
end
$align_and_verify_worker_identity_pr87_fixes$;

commit;

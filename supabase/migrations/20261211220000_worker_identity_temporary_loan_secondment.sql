-- =============================================================================
-- Worker Identity: Temporary Loan / Secondment ("Dieu dong tang cuong tam thoi")
--
-- Scope (strictly additive, single transaction, Mobile Lock #614 compliant):
--   1. Schema extensions:
--      - direct_entries: assignment_kind ('STANDARD' | 'TEMPORARY_LOAN'),
--        loan_home_entry_id, counts_for_recruitment_kpi + constraints + indexes
--      - worker_identity_transfer_notifications: notification_kind
--        ('PERMANENT_TRANSFER' | 'TEMPORARY_LOAN')
--      - direct_entry_entry_version_guard: preserve new columns on backfill/link,
--        allow counts_for_recruitment_kpi under app.worker_identity_transfer_sync
--   2. Temporary Loan state machine:
--      - worker_identity__internal_loan_kpi_eligible (30-day anti-duplicate KPI)
--      - worker_identity_attach_project (identical 5-arg signature + additive loan payload)
--      - worker_identity_confirm_temporary_loan (NEW service_role ONLY RPC for Home PM / Admin)
--      - worker_identity__internal_evaluate_transfer_on_start / sync_transfer_notifications /
--        reconcile_source_off updated so home entry stays ON while loan is approved/ended
--   3. Attendance #75, Profile Summary, Notifications, Directory & Entry Detail:
--      - worker_attendance__internal_detect_mid_shift_project_change: ignore TEMPORARY_LOAN
--        in Case A2 so worker can punch at either Project A or Project B freely
--      - worker_identity__internal_build_profile_summary: additive loan_home_candidates
--      - worker_identity_list_transfer_notifications: additive notification_kind & target_project_name
--      - direct_entry_read_projection / direct_entry_list_workers_search /
--        worker_identity_list_workers_filtered / worker_identity_get_worker_directory_by_entry:
--        additive loan metadata while keeping employment_status strictly ON|OFF|UNCONFIRMED
--   4. Unified Recruitment KPI Gate (counts_for_recruitment_kpi = true) across all 7 SQL paths
--      + additive temporary_loan_active_count / temporary_loan_hired_count / temporary_loan_on_count
--   5. Owner alignment & fail-closed ACL / schema / overload postcheck
-- =============================================================================

begin;

-- ---------------------------------------------------------------------------
-- 1. Schema Extensions
-- ---------------------------------------------------------------------------

alter table public.direct_entries
  add column if not exists assignment_kind text not null default 'STANDARD',
  add column if not exists loan_home_entry_id uuid null
    references public.direct_entries(entry_id) on delete restrict,
  add column if not exists counts_for_recruitment_kpi boolean not null default true,
  add column if not exists loan_rejected_at timestamptz null;

do $add_direct_entries_loan_constraints$
begin
  if not exists (
    select 1
      from pg_catalog.pg_constraint c
     where c.conrelid = 'public.direct_entries'::pg_catalog.regclass
       and c.conname = 'direct_entries_assignment_kind_chk'
  ) then
    alter table public.direct_entries
      add constraint direct_entries_assignment_kind_chk
      check (assignment_kind in ('STANDARD', 'TEMPORARY_LOAN'));
  end if;

  if not exists (
    select 1
      from pg_catalog.pg_constraint c
     where c.conrelid = 'public.direct_entries'::pg_catalog.regclass
       and c.conname = 'direct_entries_loan_home_consistency_chk'
  ) then
    alter table public.direct_entries
      add constraint direct_entries_loan_home_consistency_chk
      check (
        (assignment_kind = 'STANDARD' and loan_home_entry_id is null)
        or (
          assignment_kind = 'TEMPORARY_LOAN'
          and loan_home_entry_id is not null
          and loan_home_entry_id <> entry_id
        )
      );
  end if;

  if not exists (
    select 1
      from pg_catalog.pg_constraint c
     where c.conrelid = 'public.direct_entries'::pg_catalog.regclass
       and c.conname = 'direct_entries_loan_hrp_only_chk'
  ) then
    alter table public.direct_entries
      add constraint direct_entries_loan_hrp_only_chk
      check (
        assignment_kind <> 'TEMPORARY_LOAN'
        or (provider_type = 'hrp' and collaborator_id is null)
      );
  end if;

  if not exists (
    select 1
      from pg_catalog.pg_constraint c
     where c.conrelid = 'public.direct_entries'::pg_catalog.regclass
       and c.conname = 'direct_entries_loan_rejected_at_chk'
  ) then
    alter table public.direct_entries
      add constraint direct_entries_loan_rejected_at_chk
      check (loan_rejected_at is null or assignment_kind = 'TEMPORARY_LOAN');
  end if;
end
$add_direct_entries_loan_constraints$;

create index if not exists direct_entries_loan_home_active_idx
  on public.direct_entries (loan_home_entry_id)
  where assignment_kind = 'TEMPORARY_LOAN'
    and voided_at is null
    and deleted_at is null
    and loan_rejected_at is null;

create index if not exists direct_entries_worker_kpi_window_idx
  on public.direct_entries (worker_id, project_id, first_work_date desc)
  where voided_at is null
    and deleted_at is null
    and intake_confirmation_status = 'CONFIRMED'
    and counts_for_recruitment_kpi = true;

alter table public.worker_identity_transfer_notifications
  add column if not exists notification_kind text not null default 'PERMANENT_TRANSFER';

do $add_transfer_notif_kind_constraint$
begin
  if not exists (
    select 1
      from pg_catalog.pg_constraint c
     where c.conrelid = 'public.worker_identity_transfer_notifications'::pg_catalog.regclass
       and c.conname = 'worker_identity_transfer_notif_kind_chk'
  ) then
    alter table public.worker_identity_transfer_notifications
      add constraint worker_identity_transfer_notif_kind_chk
      check (notification_kind in ('PERMANENT_TRANSFER', 'TEMPORARY_LOAN'));
  end if;
end
$add_transfer_notif_kind_constraint$;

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
    and new.transfer_activation_pending is not distinct from old.transfer_activation_pending
    and new.assignment_kind is not distinct from old.assignment_kind
    and new.loan_home_entry_id is not distinct from old.loan_home_entry_id
    and new.counts_for_recruitment_kpi is not distinct from old.counts_for_recruitment_kpi
    and new.loan_rejected_at is not distinct from old.loan_rejected_at;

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
    and new.transfer_activation_pending is not distinct from old.transfer_activation_pending
    and new.assignment_kind is not distinct from old.assignment_kind
    and new.loan_home_entry_id is not distinct from old.loan_home_entry_id
    and new.counts_for_recruitment_kpi is not distinct from old.counts_for_recruitment_kpi
    and new.loan_rejected_at is not distinct from old.loan_rejected_at;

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
    and new.worker_id is not distinct from old.worker_id
    and new.assignment_kind is not distinct from old.assignment_kind
    and new.loan_home_entry_id is not distinct from old.loan_home_entry_id;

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

-- ---------------------------------------------------------------------------
-- 2. Temporary Loan KPI Dedup Helper, State Machine & Home PM Approval RPC
-- ---------------------------------------------------------------------------

-- 2a. Internal 30-day anti-duplicate recruitment KPI check per (worker_id, project_id)
create or replace function public.worker_identity__internal_loan_kpi_eligible(
  p_worker_id uuid,
  p_project_id text,
  p_exclude_entry_id uuid,
  p_effective_date date
)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select not exists (
    select 1
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
     where e.worker_id = p_worker_id
       and e.project_id = p_project_id
       and e.entry_id <> p_exclude_entry_id
       and s.state = 'SUBMITTED'
       and e.deleted_at is null
       and e.voided_at is null
       and e.intake_confirmation_status = 'CONFIRMED'
       and e.counts_for_recruitment_kpi = true
       and pg_catalog.abs(
         coalesce((e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, e.first_work_date)
         - p_effective_date
       ) <= 30
  );
$function$;

revoke all on function public.worker_identity__internal_loan_kpi_eligible(uuid, text, uuid, date)
  from public, anon, authenticated, service_role;

-- 2a-bis. Shared internal reader for active / pending temporary loans referencing a home entry
create or replace function public.worker_identity__internal_home_entry_loan_state(
  p_home_entry_id uuid
)
returns table (
  active_loan_out_project_name text,
  pending_loan_target_entry_id uuid,
  pending_loan_target_project_name text
)
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select
    (
      select lp_proj.display_name
        from public.direct_entries lp
        join public.direct_entry_submissions lps
          on lps.submission_id = lp.submission_id
         and lps.state = 'SUBMITTED'
        join public.direct_entry_projects lp_proj
          on lp_proj.project_id = lp.project_id
        left join lateral (
          select ev.status
            from public.direct_entry_employment_status_events ev
           where ev.entry_id = lp.entry_id
             and not exists (
               select 1
                 from public.direct_entry_employment_status_events sup
                where sup.supersedes_event_id = ev.event_id
             )
           order by ev.effective_date desc, ev.version desc
           limit 1
        ) lp_st on true
       where lp.assignment_kind = 'TEMPORARY_LOAN'
         and lp.loan_home_entry_id = p_home_entry_id
         and lp.deleted_at is null
         and lp.voided_at is null
         and lp.loan_rejected_at is null
         and lp_st.status = 'ON'
       order by lp.created_at desc, lp.entry_id desc
       limit 1
    ) as active_loan_out_project_name,
    pending_req.target_entry_id as pending_loan_target_entry_id,
    pending_req.target_project_name as pending_loan_target_project_name
  from (
    select lp.entry_id as target_entry_id,
           lp_proj.display_name as target_project_name
      from public.direct_entries lp
      join public.direct_entry_submissions lps
        on lps.submission_id = lp.submission_id
       and lps.state = 'SUBMITTED'
      join public.direct_entry_projects lp_proj
        on lp_proj.project_id = lp.project_id
     where lp.assignment_kind = 'TEMPORARY_LOAN'
       and lp.loan_home_entry_id = p_home_entry_id
       and lp.deleted_at is null
       and lp.voided_at is null
       and lp.loan_rejected_at is null
       and lp.intake_confirmation_status = 'PENDING'
     order by lp.created_at desc, lp.entry_id desc
     limit 1
  ) pending_req
  right join (select 1) anchor on true;
$function$;

revoke all on function public.worker_identity__internal_home_entry_loan_state(uuid)
  from public, anon, authenticated, service_role;

-- 2b. Updated notification sync supporting PERMANENT_TRANSFER & TEMPORARY_LOAN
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
  v_notif_kind text := 'PERMANENT_TRANSFER';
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
         e.transfer_source_entry_id, e.assignment_kind, e.loan_rejected_at,
         e.deleted_at, e.voided_at, s.state as submission_state,
         coalesce(tp.display_name, e.project_id) as target_project_name,
         coalesce(nullif(pg_catalog.btrim(wp.display_name), ''), nullif(pg_catalog.btrim(e.worker_details->>'display_name'), ''), 'Người lao động') as display_name
    into v_tgt
    from public.direct_entries e
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
    left join public.direct_entry_projects tp
      on tp.project_id = e.project_id
    left join public.worker_profiles wp
      on wp.worker_id = e.worker_id
   where e.entry_id = p_target_entry_id;

  if not found
     or v_tgt.worker_id is null
     or v_tgt.submission_state is distinct from 'SUBMITTED'
     or v_tgt.deleted_at is not null
     or v_tgt.voided_at is not null
     or v_tgt.loan_rejected_at is not null
     or v_tgt.intake_confirmation_status <> 'PENDING'
     or v_tgt.transfer_source_entry_id is distinct from p_source_entry_id then
    return 0;
  end if;

  v_event_key := 'transfer:' || p_source_entry_id::text || ':' || p_target_entry_id::text;
  v_deep_link := '/direct-entry/workers?scope=managed&project_id=' || v_src.project_id || '&entry_id=' || p_source_entry_id::text;
  v_worker_display_name := v_tgt.display_name;
  if v_tgt.assignment_kind = 'TEMPORARY_LOAN' then
    v_notif_kind := 'TEMPORARY_LOAN';
    v_action_summary := 'NLĐ ' || v_worker_display_name
      || ' được dự án ' || v_tgt.target_project_name
      || ' đề nghị đi làm tăng cường (giữ nguyên biên chế tại dự án '
      || v_src.project_name || '). Vui lòng xác nhận cho tăng cường hoặc từ chối.';
  else
    v_notif_kind := 'PERMANENT_TRANSFER';
    v_action_summary := 'NLĐ ' || v_worker_display_name
      || ' đã chuyển sang dự án mới. Vui lòng cập nhật trạng thái Nghỉ tại dự án '
      || v_src.project_name || '.';
  end if;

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
      channel_state,
      notification_kind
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
           'OUTBOX_PENDING',
           v_notif_kind
      from pm_recipients pm
    on conflict (event_key, recipient_app_user_id) do update
      set recipient_recruiter_id = excluded.recipient_recruiter_id,
          worker_display_name = excluded.worker_display_name,
          source_project_name = excluded.source_project_name,
          action_summary = excluded.action_summary,
          deep_link_path = excluded.deep_link_path,
          notification_kind = excluded.notification_kind,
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

-- 2c. Updated transfer state evaluation supporting TEMPORARY_LOAN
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
  v_has_open_transfer_hold boolean := false;
  v_want_activation_pending boolean := false;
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

  -- Never auto-confirm, defer-as-confirmed, or silently relink while an OPEN transfer review hold awaits Ops decision.
  select exists (
           select 1
             from public.worker_identity_review_holds h
            where h.target_entry_id = v_entry.entry_id
              and h.hold_status = 'OPEN'
              and h.hold_reason in ('AMBIGUOUS_MULTI_SOURCE_TRANSFER', 'SOURCE_ENTRY_VOIDED')
         )
    into v_has_open_transfer_hold;

  if v_has_open_transfer_hold then
    v_want_activation_pending := (v_entry.first_work_date > v_today_vn);
    if v_entry.intake_confirmation_status is distinct from 'PENDING'
       or v_entry.intake_confirmed_at is not null
       or v_entry.transfer_activation_pending is distinct from v_want_activation_pending then
      perform pg_catalog.set_config('app.worker_identity_transfer_sync', 'true', true);
      update public.direct_entries
         set intake_confirmation_status = 'PENDING',
             intake_confirmed_at = null,
             transfer_activation_pending = v_want_activation_pending
       where entry_id = v_entry.entry_id;
      perform pg_catalog.set_config('app.worker_identity_transfer_sync', '', true);
      if not v_had_before_guc then
        perform pg_catalog.set_config(v_before_guc_key, '', true);
      end if;
    end if;

    return pg_catalog.jsonb_build_object(
      'outcome', 'HELD_OPEN_REVIEW_HOLD',
      'notifications_enqueued_count', 0
    );
  end if;

  -- Temporary loan / secondment: never auto-confirms without home PM approval or home OFF,
  -- and notifies home PM immediately (even for future start dates) while keeping home entry ON.
  if v_entry.assignment_kind = 'TEMPORARY_LOAN' and v_entry.loan_home_entry_id is not null then
    -- Do not re-open or re-notify if home PM/Admin already explicitly rejected this loan target
    if v_entry.loan_rejected_at is not null then
      return pg_catalog.jsonb_build_object(
        'outcome', 'LOAN_REJECTED',
        'source_entry_id', v_entry.loan_home_entry_id,
        'notifications_enqueued_count', 0
      );
    end if;

    if v_entry.intake_confirmation_status = 'CONFIRMED' then
      if v_entry.transfer_activation_pending then
        perform pg_catalog.set_config('app.worker_identity_transfer_sync', 'true', true);
        update public.direct_entries
           set transfer_activation_pending = false
         where entry_id = v_entry.entry_id
           and transfer_activation_pending = true;
        perform pg_catalog.set_config('app.worker_identity_transfer_sync', '', true);
        if not v_had_before_guc then
          perform pg_catalog.set_config(v_before_guc_key, '', true);
        end if;
      end if;
      return pg_catalog.jsonb_build_object(
        'outcome', 'CONFIRMED',
        'assignment_kind', 'TEMPORARY_LOAN',
        'notifications_enqueued_count', 0
      );
    end if;

    if v_entry.transfer_activation_pending is distinct from false
       or v_entry.intake_confirmation_status is distinct from 'PENDING'
       or v_entry.transfer_source_entry_id is distinct from v_entry.loan_home_entry_id
       or v_entry.intake_confirmed_at is not null
       or v_entry.counts_for_recruitment_kpi is distinct from false then
      perform pg_catalog.set_config('app.worker_identity_transfer_sync', 'true', true);
      update public.direct_entries
         set transfer_activation_pending = false,
             intake_confirmation_status = 'PENDING',
             transfer_source_entry_id = v_entry.loan_home_entry_id,
             intake_confirmed_at = null,
             counts_for_recruitment_kpi = false
       where entry_id = v_entry.entry_id;
      perform pg_catalog.set_config('app.worker_identity_transfer_sync', '', true);
      if not v_had_before_guc then
        perform pg_catalog.set_config(v_before_guc_key, '', true);
      end if;
    end if;

    v_notified_count := public.worker_identity__internal_sync_transfer_notifications(
      v_entry.loan_home_entry_id,
      v_entry.entry_id
    );

    return pg_catalog.jsonb_build_object(
      'outcome', 'PENDING_TEMPORARY_LOAN',
      'source_entry_id', v_entry.loan_home_entry_id,
      'notifications_enqueued_count', v_notified_count
    );
  end if;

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
         and e.loan_rejected_at is null
         and not (e.assignment_kind = 'TEMPORARY_LOAN' and e.loan_home_entry_id = v_entry.entry_id)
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
       and not coalesce(v_single_source.transfer_activation_pending, false)
       and not public.worker_identity__internal_would_create_transfer_cycle(
         v_entry.entry_id,
         v_single_source.entry_id
       ) then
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

-- 2d. Updated source-OFF reconciliation respecting rejected loans & 30-day KPI dedup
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
  v_counts_kpi boolean := true;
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
    select b.entry_id, b.worker_id, b.project_id, b.first_work_date, b.assignment_kind, b.loan_rejected_at, b.deleted_at, b.voided_at
      from public.direct_entries b
      join public.direct_entry_submissions bs
        on bs.submission_id = b.submission_id
       and bs.state = 'SUBMITTED'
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

      -- Skip confirming a TEMPORARY_LOAN that home PM/Admin already explicitly rejected
      if v_target.loan_rejected_at is not null then
        continue;
      end if;

      if v_target.assignment_kind = 'TEMPORARY_LOAN' then
        v_counts_kpi := public.worker_identity__internal_loan_kpi_eligible(
          v_target.worker_id,
          v_target.project_id,
          v_target.entry_id,
          case when v_target.first_work_date <= v_today_vn then v_today_vn else v_target.first_work_date end
        );
      else
        v_counts_kpi := true;
      end if;

      perform pg_catalog.set_config('app.worker_identity_transfer_sync', 'true', true);
      update public.direct_entries
         set intake_confirmation_status = 'CONFIRMED',
             intake_confirmed_at = case
               when v_target.first_work_date <= v_today_vn then now()
               else null
             end,
             counts_for_recruitment_kpi = v_counts_kpi,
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

-- 2e. Updated worker_identity_attach_project (identical 5-arg signature)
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
  v_assignment_kind text := 'STANDARD';
  v_requested_loan_home_entry_id uuid := null;
  v_loan_home_entry_id uuid := null;
  v_loan_home_candidates uuid[] := '{}'::uuid[];
  v_loan_home_count integer := 0;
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
    'leave_reason_text', 'general_note', 'payment', 'submission_state',
    'assignment_kind', 'loan_home_entry_id'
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

  if p_payload ? 'assignment_kind' and jsonb_typeof(p_payload->'assignment_kind') <> 'null' then
    if jsonb_typeof(p_payload->'assignment_kind') <> 'string' then
      raise exception 'ASSIGNMENT_KIND_INVALID' using errcode = '22023';
    end if;
    v_assignment_kind := pg_catalog.upper(pg_catalog.btrim(p_payload->>'assignment_kind'));
    if v_assignment_kind not in ('STANDARD', 'TEMPORARY_LOAN') then
      raise exception 'ASSIGNMENT_KIND_INVALID' using errcode = '22023';
    end if;
  end if;

  if p_payload ? 'loan_home_entry_id' and jsonb_typeof(p_payload->'loan_home_entry_id') <> 'null' then
    if jsonb_typeof(p_payload->'loan_home_entry_id') <> 'string'
       or coalesce(p_payload->>'loan_home_entry_id', '') !~*
          '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
      raise exception 'LOAN_HOME_ENTRY_INVALID' using errcode = '22023';
    end if;
    v_requested_loan_home_entry_id := (p_payload->>'loan_home_entry_id')::uuid;
  end if;

  if v_assignment_kind = 'STANDARD' and v_requested_loan_home_entry_id is not null then
    raise exception 'ATTACH_PAYLOAD_INVALID' using errcode = '22023';
  end if;

  if v_assignment_kind = 'TEMPORARY_LOAN' then
    if v_provider_type <> 'hrp' or v_collaborator_id is not null then
      raise exception 'LOAN_INTERNAL_HRP_ONLY' using errcode = '22023';
    end if;
    if v_employment_status <> 'ON' then
      raise exception 'LOAN_REQUIRES_ACTIVE_STATUS' using errcode = '22023';
    end if;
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
    'payment', v_payment,
    'assignment_kind', v_assignment_kind,
    'loan_home_entry_id', v_requested_loan_home_entry_id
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
         e.assignment_kind,
         e.loan_home_entry_id,
         e.counts_for_recruitment_kpi,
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
      'assignment_kind', case when v_visible then v_existing_ep.assignment_kind else null end,
      'loan_home_entry_id', case when v_visible then v_existing_ep.loan_home_entry_id else null end,
      'counts_for_recruitment_kpi', case when v_visible then v_existing_ep.counts_for_recruitment_kpi else null end,
      'conflicting_episode', null,
      'reconciliation_hold_id', null
    );
    perform public.direct_entry_idempotency_finish(
      p_app_user_id, 'worker_identity_attach_project', v_key, v_result
    );
    return v_result;
  end if;

  if v_assignment_kind = 'TEMPORARY_LOAN' then
    -- Reject if worker already has an active ON episode (STANDARD or TEMPORARY_LOAN) at this same target project
    if exists (
      select 1
        from public.direct_entries e
        join public.direct_entry_submissions s
          on s.submission_id = e.submission_id
       where e.worker_id = v_worker_id
         and e.project_id = v_project_id
         and e.deleted_at is null
         and e.voided_at is null
         and s.state = 'SUBMITTED'
         and coalesce((
           select ev.status
             from public.direct_entry_employment_status_events ev
            where ev.entry_id = e.entry_id
              and not exists (
                select 1
                  from public.direct_entry_employment_status_events sup
                 where sup.supersedes_event_id = ev.event_id
              )
            order by ev.effective_date desc, ev.version desc
            limit 1
         ), 'UNCONFIRMED') = 'ON'
    ) then
      raise exception 'LOAN_ALREADY_ACTIVE_AT_PROJECT' using errcode = 'PT409';
    end if;

    -- Resolve active STANDARD ON home episode at another project (under worker episode FOR UPDATE lock)
    select coalesce(pg_catalog.array_agg(cand.entry_id order by cand.entry_id asc), '{}'::uuid[]),
           count(*)::integer
      into v_loan_home_candidates, v_loan_home_count
      from (
        select e.entry_id
          from public.direct_entries e
          join public.direct_entry_submissions s
            on s.submission_id = e.submission_id
         where e.worker_id = v_worker_id
           and e.deleted_at is null
           and e.voided_at is null
           and s.state = 'SUBMITTED'
           and e.assignment_kind = 'STANDARD'
           and e.project_id is distinct from v_project_id
           and e.first_work_date <= v_auth_date
           and coalesce((
             select ev.status
               from public.direct_entry_employment_status_events ev
              where ev.entry_id = e.entry_id
                and ev.effective_date <= v_auth_date
                and not exists (
                  select 1
                    from public.direct_entry_employment_status_events sup
                   where sup.supersedes_event_id = ev.event_id
                )
              order by ev.effective_date desc, ev.version desc
              limit 1
           ), 'UNCONFIRMED') = 'ON'
      ) cand;

    if v_requested_loan_home_entry_id is not null then
      if not (v_requested_loan_home_entry_id = any(v_loan_home_candidates)) then
        raise exception 'LOAN_HOME_ENTRY_NOT_ACTIVE' using errcode = '22023';
      end if;
      v_loan_home_entry_id := v_requested_loan_home_entry_id;
    elsif v_loan_home_count = 0 then
      raise exception 'LOAN_HOME_ENTRY_REQUIRED' using errcode = '22023';
    elsif v_loan_home_count > 1 then
      raise exception 'LOAN_HOME_ENTRY_AMBIGUOUS' using errcode = 'PT409';
    else
      v_loan_home_entry_id := v_loan_home_candidates[1];
    end if;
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
    vendor_id, collaborator_id, labor_type, general_note, worker_id,
    assignment_kind, loan_home_entry_id,
    intake_confirmation_status, transfer_source_entry_id, counts_for_recruitment_kpi
  ) values (
    v_submission_id, v_candidate_id, p_app_user_id, v_project_id, v_first_work_date,
    v_employee_code, v_worker_details, v_recruiter_id, v_team_id, v_provider_type,
    v_vendor_id, v_collaborator_id, v_labor_type, v_general_note, v_worker_id,
    v_assignment_kind, v_loan_home_entry_id,
    case when v_assignment_kind = 'TEMPORARY_LOAN' then 'PENDING' else 'CONFIRMED' end,
    case when v_assignment_kind = 'TEMPORARY_LOAN' then v_loan_home_entry_id else null end,
    case when v_assignment_kind = 'TEMPORARY_LOAN' then false else true end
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
         e.transfer_source_entry_id,
         e.assignment_kind,
         e.loan_home_entry_id,
         e.counts_for_recruitment_kpi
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
    'assignment_kind', v_entry_transfer.assignment_kind,
    'loan_home_entry_id', v_entry_transfer.loan_home_entry_id,
    'counts_for_recruitment_kpi', v_entry_transfer.counts_for_recruitment_kpi,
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

-- 2f. NEW service_role RPC: Home PM / Admin approves or rejects a TEMPORARY_LOAN request
create or replace function public.worker_identity_confirm_temporary_loan(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_target_entry_id uuid,
  p_decision text,
  p_note text default null,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_today_vn date := public.direct_entry_authorization_date();
  v_decision text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_decision, '')));
  v_note text := nullif(pg_catalog.btrim(coalesce(p_note, '')), '');
  v_key text := nullif(pg_catalog.btrim(coalesce(p_idempotency_key, '')), '');
  v_canonical_payload jsonb;
  v_prior jsonb;
  v_peek_worker_id uuid;
  v_worker_id uuid;
  v_target public.direct_entries%rowtype;
  v_target_sub_state text;
  v_home public.direct_entries%rowtype;
  v_home_project_name text;
  v_target_project_name text;
  v_is_home_pm boolean := false;
  v_is_full_admin boolean := false;
  v_already_rejected boolean := false;
  v_target_latest_status text := null;
  v_target_latest_version integer := 0;
  v_eff_date date;
  v_counts_kpi boolean := false;
  v_resolved_count integer := 0;
  v_void_reason_id uuid := null;
  v_before_guc_key text;
  v_had_before_guc boolean;
  v_result jsonb;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  if public.direct_entry_authz__internal_is_external_account(p_app_user_id) then
    raise exception 'LOAN_APPROVAL_DENIED' using errcode = '42501';
  end if;

  if p_target_entry_id is null then
    raise exception 'LOAN_TARGET_ENTRY_INVALID' using errcode = '22023';
  end if;
  if v_decision not in ('APPROVE', 'REJECT') then
    raise exception 'LOAN_DECISION_INVALID' using errcode = '22023';
  end if;
  if v_note is not null and (pg_catalog.length(v_note) > 1000 or v_note ~ '[[:cntrl:]]') then
    raise exception 'LOAN_NOTE_INVALID' using errcode = '22023';
  end if;
  if v_key is not null and (pg_catalog.length(v_key) > 128 or v_key ~ '[[:cntrl:]]') then
    raise exception 'IDEMPOTENCY_KEY_INVALID' using errcode = '22023';
  end if;

  if v_key is not null then
    v_canonical_payload := pg_catalog.jsonb_build_object(
      'target_entry_id', p_target_entry_id,
      'decision', v_decision,
      'note', v_note
    );
    v_prior := public.direct_entry_idempotency_begin(
      p_app_user_id,
      'worker_identity_confirm_temporary_loan',
      v_key,
      public.direct_entry_payload_hash(v_canonical_payload)
    );
    if v_prior is not null then
      return v_prior || pg_catalog.jsonb_build_object('replayed', true);
    end if;
  end if;

  select e.worker_id
    into v_peek_worker_id
    from public.direct_entries e
   where e.entry_id = p_target_entry_id
     and e.deleted_at is null;

  if not found or v_peek_worker_id is null then
    raise exception 'LOAN_TARGET_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_worker_id := public.worker_identity__internal_lock_worker_transfer_scope(
    v_peek_worker_id,
    true
  );
  if v_worker_id is null then
    raise exception 'LOAN_TARGET_NOT_FOUND' using errcode = 'P0002';
  end if;

  select e.*
    into v_target
    from public.direct_entries e
   where e.entry_id = p_target_entry_id
     and e.deleted_at is null;

  if not found or v_target.assignment_kind <> 'TEMPORARY_LOAN' or v_target.loan_home_entry_id is null then
    raise exception 'LOAN_TARGET_NOT_FOUND' using errcode = 'P0002';
  end if;

  select s.state
    into v_target_sub_state
    from public.direct_entry_submissions s
   where s.submission_id = v_target.submission_id;

  if v_target_sub_state is distinct from 'SUBMITTED' then
    raise exception 'LOAN_TARGET_NOT_FOUND' using errcode = 'P0002';
  end if;

  select e.*
    into v_home
    from public.direct_entries e
   where e.entry_id = v_target.loan_home_entry_id;

  if not found then
    raise exception 'LOAN_HOME_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_is_home_pm := coalesce(
    public.direct_entry_actor_is_assigned_project_manager(p_app_user_id, v_home.project_id),
    false
  );
  begin
    perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);
    v_is_full_admin := true;
  exception when insufficient_privilege then
    v_is_full_admin := false;
  end;
  if not v_is_full_admin then
    v_is_full_admin := coalesce(
      public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_admin', 'ALL', null),
      false
    );
  end if;
  if not (v_is_home_pm or v_is_full_admin) then
    raise exception 'LOAN_APPROVAL_DENIED' using errcode = '42501';
  end if;

  select p.display_name into v_home_project_name
    from public.direct_entry_projects p where p.project_id = v_home.project_id;
  select p.display_name into v_target_project_name
    from public.direct_entry_projects p where p.project_id = v_target.project_id;

  v_already_rejected := (v_target.loan_rejected_at is not null);

  if v_target.intake_confirmation_status = 'CONFIRMED' then
    if v_decision = 'APPROVE' then
      v_result := pg_catalog.jsonb_build_object(
        'decision', 'APPROVE',
        'changed', false,
        'replayed', false,
        'already_confirmed', true,
        'target_entry_id', v_target.entry_id,
        'home_entry_id', v_home.entry_id,
        'home_project_name', coalesce(v_home_project_name, v_home.project_id),
        'target_project_name', coalesce(v_target_project_name, v_target.project_id),
        'intake_confirmation_status', 'CONFIRMED',
        'counts_for_recruitment_kpi', v_target.counts_for_recruitment_kpi,
        'duplicate_kpi_suppressed', (not v_target.counts_for_recruitment_kpi),
        'notifications_resolved_count', 0
      );
      if v_key is not null then
        perform public.direct_entry_idempotency_finish(
          p_app_user_id, 'worker_identity_confirm_temporary_loan', v_key, v_result
        );
      end if;
      return v_result;
    end if;
    raise exception 'LOAN_ALREADY_CONFIRMED' using errcode = 'PT409';
  end if;

  if v_already_rejected or v_target.voided_at is not null then
    if v_decision = 'REJECT' then
      v_result := pg_catalog.jsonb_build_object(
        'decision', 'REJECT',
        'changed', false,
        'replayed', false,
        'already_rejected', true,
        'target_entry_id', v_target.entry_id,
        'home_entry_id', v_home.entry_id,
        'home_project_name', coalesce(v_home_project_name, v_home.project_id),
        'target_project_name', coalesce(v_target_project_name, v_target.project_id),
        'intake_confirmation_status', 'PENDING',
        'counts_for_recruitment_kpi', false,
        'duplicate_kpi_suppressed', false,
        'notifications_resolved_count', 0
      );
      if v_key is not null then
        perform public.direct_entry_idempotency_finish(
          p_app_user_id, 'worker_identity_confirm_temporary_loan', v_key, v_result
        );
      end if;
      return v_result;
    end if;
    raise exception 'LOAN_ALREADY_REJECTED' using errcode = 'PT409';
  end if;

  v_before_guc_key := 'bi.worker_edit_history_before_' || pg_catalog.replace(v_target.entry_id::text, '-', '');
  v_had_before_guc := nullif(pg_catalog.current_setting(v_before_guc_key, true), '') is not null;

  if v_decision = 'APPROVE' then
    v_eff_date := case
      when v_target.first_work_date <= v_today_vn then v_today_vn
      else v_target.first_work_date
    end;
    v_counts_kpi := public.worker_identity__internal_loan_kpi_eligible(
      v_target.worker_id,
      v_target.project_id,
      v_target.entry_id,
      v_eff_date
    );

    perform pg_catalog.set_config('app.worker_identity_transfer_sync', 'true', true);
    update public.direct_entries
       set intake_confirmation_status = 'CONFIRMED',
           intake_confirmed_at = case
             when v_target.first_work_date <= v_today_vn then now()
             else null
           end,
           counts_for_recruitment_kpi = v_counts_kpi,
           transfer_activation_pending = false
     where entry_id = v_target.entry_id
       and intake_confirmation_status = 'PENDING';
    perform pg_catalog.set_config('app.worker_identity_transfer_sync', '', true);
    if not v_had_before_guc then
      perform pg_catalog.set_config(v_before_guc_key, '', true);
    end if;

    update public.worker_identity_transfer_notifications n
       set channel_state = 'RESOLVED',
           resolved_at = now(),
           resolution_reason = 'LOAN_CONFIRMED'
     where n.target_entry_id = v_target.entry_id
       and n.resolved_at is null;
    get diagnostics v_resolved_count = row_count;

    insert into public.direct_entry_audit_events (
      auth_subject, app_user_id, action, capability, resource_ref,
      scope_kind, outcome, reason_id, changed_fields
    ) values (
      p_auth_subject,
      p_app_user_id,
      'worker_identity_confirm_temporary_loan',
      'entry_privileged_edit',
      v_target.entry_id::text,
      case when v_is_full_admin then 'all' else 'project' end,
      'APPLIED',
      public.direct_entry_reason(p_app_user_id, coalesce(v_note, 'Xác nhận điều động tăng cường')),
      array['intake_confirmation_status', 'counts_for_recruitment_kpi']
    );

    v_result := pg_catalog.jsonb_build_object(
      'decision', 'APPROVE',
      'changed', true,
      'replayed', false,
      'target_entry_id', v_target.entry_id,
      'home_entry_id', v_home.entry_id,
      'home_project_name', coalesce(v_home_project_name, v_home.project_id),
      'target_project_name', coalesce(v_target_project_name, v_target.project_id),
      'intake_confirmation_status', 'CONFIRMED',
      'counts_for_recruitment_kpi', v_counts_kpi,
      'duplicate_kpi_suppressed', (not v_counts_kpi),
      'notifications_resolved_count', v_resolved_count
    );
  else
    -- REJECT: Resolve open bell notifications FIRST (before voided_at trigger would label TARGET_VOIDED),
    -- persist loan_rejected_at = now() & clear transfer_source_entry_id on direct_entries,
    -- keep home entry ON untouched, and stop/void target loan with 0 KPI.
    update public.worker_identity_transfer_notifications n
       set channel_state = 'RESOLVED',
           resolved_at = now(),
           resolution_reason = 'LOAN_REJECTED'
     where n.target_entry_id = v_target.entry_id
       and n.resolved_at is null;
    get diagnostics v_resolved_count = row_count;

    perform pg_catalog.set_config('app.worker_identity_transfer_sync', 'true', true);
    update public.direct_entries
       set loan_rejected_at = now(),
           transfer_source_entry_id = null,
           transfer_activation_pending = false,
           counts_for_recruitment_kpi = false
     where entry_id = v_target.entry_id
       and loan_rejected_at is null;
    perform pg_catalog.set_config('app.worker_identity_transfer_sync', '', true);
    if not v_had_before_guc then
      perform pg_catalog.set_config(v_before_guc_key, '', true);
    end if;

    select ev.status
      into v_target_latest_status
      from public.direct_entry_employment_status_events ev
     where ev.entry_id = v_target.entry_id
       and not exists (
         select 1
           from public.direct_entry_employment_status_events sup
          where sup.supersedes_event_id = ev.event_id
       )
     order by ev.effective_date desc, ev.version desc
     limit 1;

    select coalesce(max(ev.version), 0)
      into v_target_latest_version
      from public.direct_entry_employment_status_events ev
     where ev.entry_id = v_target.entry_id;

    if v_target_latest_status = 'ON' and v_target.first_work_date <= v_today_vn then
      perform pg_catalog.set_config('app.worker_identity_skip_transfer_eval', 'true', true);
      insert into public.direct_entry_employment_status_events (
        entry_id, status, effective_date, leave_date, leave_reason_text,
        version, actor_user_id, reason_id
      ) values (
        v_target.entry_id,
        'OFF',
        v_today_vn,
        v_today_vn,
        coalesce(v_note, 'Dự án chính từ chối đề nghị tăng cường'),
        v_target_latest_version + 1,
        p_app_user_id,
        null
      );
      perform pg_catalog.set_config('app.worker_identity_skip_transfer_eval', '', true);
    elsif v_target.first_work_date > v_today_vn then
      v_void_reason_id := public.direct_entry_reason(
        p_app_user_id,
        coalesce(v_note, 'Dự án chính từ chối đề nghị tăng cường')
      );
      update public.direct_entries
         set voided_at = now(),
             voided_by_user_id = p_app_user_id,
             void_reason_id = v_void_reason_id,
             version = version + 1
       where entry_id = v_target.entry_id
         and voided_at is null;
    end if;

    insert into public.direct_entry_audit_events (
      auth_subject, app_user_id, action, capability, resource_ref,
      scope_kind, outcome, reason_id, changed_fields
    ) values (
      p_auth_subject,
      p_app_user_id,
      'worker_identity_confirm_temporary_loan',
      'entry_privileged_edit',
      v_target.entry_id::text,
      case when v_is_full_admin then 'all' else 'project' end,
      'APPLIED',
      public.direct_entry_reason(p_app_user_id, coalesce(v_note, 'Từ chối đề nghị tăng cường')),
      array['temporary_loan_rejected']
    );

    v_result := pg_catalog.jsonb_build_object(
      'decision', 'REJECT',
      'changed', true,
      'replayed', false,
      'target_entry_id', v_target.entry_id,
      'home_entry_id', v_home.entry_id,
      'home_project_name', coalesce(v_home_project_name, v_home.project_id),
      'target_project_name', coalesce(v_target_project_name, v_target.project_id),
      'intake_confirmation_status', 'PENDING',
      'counts_for_recruitment_kpi', false,
      'duplicate_kpi_suppressed', false,
      'notifications_resolved_count', v_resolved_count
    );
  end if;

  if v_key is not null then
    perform public.direct_entry_idempotency_finish(
      p_app_user_id, 'worker_identity_confirm_temporary_loan', v_key, v_result
    );
  end if;

  return v_result;
end;
$function$;

revoke all on function public.worker_identity_confirm_temporary_loan(uuid, uuid, uuid, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_confirm_temporary_loan(uuid, uuid, uuid, text, text, text)
  to service_role;

-- ---------------------------------------------------------------------------
-- 3. Notifications, Attendance #75 Guard, Profile Summary & Directory Readers
-- ---------------------------------------------------------------------------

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
    select n.*,
           coalesce(tp.display_name, n.target_project_id) as target_project_name
      from public.worker_identity_transfer_notifications n
      left join public.direct_entry_projects tp
        on tp.project_id = n.target_project_id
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
        'target_project_name', s.target_project_name,
        'notification_kind', s.notification_kind,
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
     and e2.assignment_kind = 'STANDARD'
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

create or replace function public.worker_identity__internal_build_profile_summary(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_worker_id uuid,
  p_active_only_episodes boolean default true
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_wp public.worker_profiles%rowtype;
  v_can_intake boolean := false;
  v_global_view boolean := false;
  v_authz_managed boolean := false;
  v_tl_team_id uuid := null;
  v_priv_auth text := null;
  v_cccd_locked boolean := false;
  v_episode_count integer := 0;
  v_episodes jsonb := '[]'::jsonb;
  v_loan_home_candidates jsonb := '[]'::jsonb;
  v_today_vn date := public.direct_entry_authorization_date();
begin
  select wp.*
    into v_wp
    from public.worker_profiles wp
   where wp.worker_id = p_worker_id;

  if not found then
    return null;
  end if;

  v_can_intake := public.worker_identity__internal_can_intake(p_auth_subject, p_app_user_id);
  v_global_view := public.worker_identity__internal_has_global_view(p_app_user_id);
  v_priv_auth := public.worker_identity__internal_can_privileged_edit_profile(p_auth_subject, p_app_user_id, p_worker_id);
  v_cccd_locked := public.worker_identity__internal_profile_cccd_locked(p_worker_id);

  select coalesce(u.authz_managed, false)
    into v_authz_managed
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id;

  begin
    v_tl_team_id := public.direct_entry_assert_team_leader_current_team(
      p_auth_subject, p_app_user_id, null
    );
  exception when insufficient_privilege then
    v_tl_team_id := null;
  end;

  with visible_episodes as (
    select e.entry_id,
           e.employee_code,
           e.project_id,
           coalesce(pr.display_name, e.project_id) as project_name,
           e.first_work_date,
           e.submission_id,
           s.state as submission_state,
           coalesce(st.status, 'ON') as employment_status,
           e.labor_type,
           e.provider_type,
           e.recruiter_id,
           e.team_id,
           e.version,
           e.created_at,
           e.assignment_kind,
           e.loan_home_entry_id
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
     where e.worker_id = p_worker_id
       and e.deleted_at is null
       and e.voided_at is null
       and (
         v_global_view
         or e.created_by_user_id = p_app_user_id
         or (
           s.state <> 'DRAFT'
           and (
             public.direct_entry_actor_can_access_project(p_app_user_id, e.project_id)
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
  )
  select count(*)::integer,
         coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'entry_id', ep.entry_id,
               'employee_code', ep.employee_code,
               'project_id', ep.project_id,
               'project_name', ep.project_name,
               'first_work_date', pg_catalog.to_char(ep.first_work_date, 'YYYY-MM-DD'),
               'submission_id', ep.submission_id,
               'submission_state', ep.submission_state,
               'employment_status', ep.employment_status,
               'labor_type', ep.labor_type,
               'provider_type', ep.provider_type,
               'recruiter_id', ep.recruiter_id,
               'team_id', ep.team_id,
               'version', ep.version,
               'created_at', ep.created_at,
               'assignment_kind', ep.assignment_kind,
               'loan_home_entry_id', ep.loan_home_entry_id
             )
             order by ep.first_work_date desc, ep.created_at desc, ep.entry_id desc
           ) filter (where not coalesce(p_active_only_episodes, true) or ep.employment_status <> 'OFF'),
           '[]'::jsonb
         )
    into v_episode_count, v_episodes
    from visible_episodes ep;

  -- Minimal privacy-safe active home-project candidates for authorized Step 2 intake staff
  if v_can_intake then
    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'entry_id', hc.entry_id,
                 'project_id', hc.project_id,
                 'project_name', hc.project_name,
                 'first_work_date', pg_catalog.to_char(hc.first_work_date, 'YYYY-MM-DD')
               )
               order by hc.first_work_date desc, hc.entry_id asc
             ),
             '[]'::jsonb
           )
      into v_loan_home_candidates
      from (
        select e.entry_id,
               e.project_id,
               coalesce(pr.display_name, e.project_id) as project_name,
               e.first_work_date
          from public.direct_entries e
          join public.direct_entry_submissions s
            on s.submission_id = e.submission_id
          left join public.direct_entry_projects pr
            on pr.project_id = e.project_id
         where e.worker_id = p_worker_id
           and e.deleted_at is null
           and e.voided_at is null
           and s.state = 'SUBMITTED'
           and e.assignment_kind = 'STANDARD'
           and e.first_work_date <= v_today_vn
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
      ) hc;
  end if;

  return pg_catalog.jsonb_build_object(
    'worker_id', v_wp.worker_id,
    'worker_code', v_wp.worker_code,
    'identity_status', v_wp.identity_status,
    'display_name', v_wp.display_name,
    'date_of_birth', case when v_wp.date_of_birth is null then null else pg_catalog.to_char(v_wp.date_of_birth, 'YYYY-MM-DD') end,
    'gender', v_wp.gender,
    'phone', v_wp.phone,
    'address', v_wp.address,
    'national_id_kind', v_wp.national_id_kind,
    'national_id', case when v_can_intake then v_wp.national_id_normalized else null end,
    'national_id_masked', public.worker_identity__internal_mask_cccd(v_wp.national_id_normalized),
    'cccd_ref', case when v_wp.national_id_kind = 'CCCD_12' then public.worker_identity__internal_cccd_ref(v_wp.national_id_normalized) else null end,
    'national_id_issued_at', case when v_wp.national_id_issued_at is null then null else pg_catalog.to_char(v_wp.national_id_issued_at, 'YYYY-MM-DD') end,
    'national_id_issued_place', v_wp.national_id_issued_place,
    'version', v_wp.version,
    'cccd_locked', v_cccd_locked,
    'created_at', v_wp.created_at,
    'updated_at', v_wp.updated_at,
    'allowed_actions', pg_catalog.jsonb_build_object(
      'can_intake_edit', (v_can_intake and v_wp.merged_into_worker_id is null),
      'can_privileged_edit', (v_priv_auth is not null and v_wp.merged_into_worker_id is null),
      'can_privileged_edit_cccd', (v_priv_auth is not null and not v_cccd_locked and v_wp.merged_into_worker_id is null),
      'can_attach_project', (v_can_intake and v_wp.merged_into_worker_id is null)
    ),
    'episode_count', v_episode_count,
    'active_episodes', v_episodes,
    'loan_home_candidates', v_loan_home_candidates
  );
end;
$function$;

revoke all on function public.worker_identity__internal_build_profile_summary(uuid, uuid, uuid, boolean)
  from public, anon, authenticated, service_role;

create or replace function public.direct_entry_read_projection(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_entry_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_authz_managed boolean := false;
  v_entry public.direct_entries%rowtype;
  v_sub_state text;
  v_worker_code text := null;
  v_loan_home_project_name text := null;
  v_active_loan_out_project_name text := null;
  v_pending_loan_target_entry_id uuid := null;
  v_pending_loan_target_project_name text := null;
  v_scope text;
  v_result jsonb;
  v_pii boolean;
  v_payment boolean;
  v_documents boolean;
begin
  select * into v_entry from public.direct_entries
   where entry_id = p_entry_id and deleted_at is null;
  if not found then
    raise exception 'entry not found' using errcode = 'P0002';
  end if;
  v_scope := public.direct_entry_resolve_submission_read_scope(
    p_auth_subject, p_app_user_id, v_entry.entry_id
  );
  if v_scope is null then
    v_scope := public.direct_entry_assert_entry_access(
      p_auth_subject, p_app_user_id, 'entry_privileged_edit',
      v_entry.created_by_user_id, v_entry.team_id, v_entry.first_work_date
    );
  end if;
  if v_scope is null then
    raise exception 'entry scope/capability denied' using errcode = '42501';
  end if;

  select coalesce(u.authz_managed, false)
    into v_authz_managed
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id;

  select s.state
    into v_sub_state
    from public.direct_entry_submissions s
   where s.submission_id = v_entry.submission_id;

  if v_entry.worker_id is not null then
    select wp.worker_code
      into v_worker_code
      from public.worker_profiles wp
     where wp.worker_id = v_entry.worker_id;
  end if;

  if v_entry.loan_home_entry_id is not null then
    select hp.display_name
      into v_loan_home_project_name
      from public.direct_entries he
      join public.direct_entry_projects hp
        on hp.project_id = he.project_id
     where he.entry_id = v_entry.loan_home_entry_id;
  end if;

  select hl.active_loan_out_project_name,
         hl.pending_loan_target_entry_id,
         hl.pending_loan_target_project_name
    into v_active_loan_out_project_name,
         v_pending_loan_target_entry_id,
         v_pending_loan_target_project_name
    from public.worker_identity__internal_home_entry_loan_state(v_entry.entry_id) hl;

  v_pii := true;
  v_payment := true;
  if coalesce(v_authz_managed, false) then
    v_documents :=
      public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'document_view', 'ALL', null)
      or (
        public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'document_view', 'OWN', null)
        and (
          v_entry.created_by_user_id = p_app_user_id
          or v_scope in ('project', 'team', 'team_review', 'recruited')
        )
      )
      or (
        v_entry.team_id is not null
        and public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'document_view', 'CONTEXT_TEAM', v_entry.team_id::text)
      )
      or (
        v_scope = 'project'
        and public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'document_view', 'CONTEXT_PROJECT', v_entry.project_id)
      )
      or (
        v_entry.created_by_user_id = p_app_user_id
        and v_scope = 'project'
        and v_sub_state = 'DRAFT'
      );
  else
    v_documents := false;
  end if;

  if v_scope = 'project' and v_sub_state = 'SUBMITTED' then
    v_pii := true;
    v_payment := true;
  end if;

  v_result := jsonb_build_object(
    'created_at', pg_catalog.to_char(v_entry.created_at at time zone 'UTC', 'YYYY-MM-DD')
      || 'T' || pg_catalog.to_char(v_entry.created_at at time zone 'UTC', 'HH24:MI:SS.US') || 'Z',
    'created_by', (
      select jsonb_build_object(
        'display_name', coalesce(
          recruiter.display_name,
          nullif(creator.display_name, login.login_id)
        ),
        'login_id', login.login_id
      )
        from public.direct_entry_app_users creator
        left join auth.users auth_user on auth_user.id = creator.auth_subject
        cross join lateral (
          select lower(nullif(split_part(to_jsonb(auth_user)->>'email', pg_catalog.chr(64), 1), '')) as login_id
        ) login
        left join lateral (
          select r.display_name
            from public.direct_entry_app_user_recruiter_links l
            join public.recruiters r on r.recruiter_id = l.recruiter_id
           where l.app_user_id = creator.app_user_id
             and l.verified
             and l.is_current
           order by l.valid_from desc, l.link_id desc
           limit 1
        ) recruiter on true
       where creator.app_user_id = v_entry.created_by_user_id
    ),
    'entry_id', v_entry.entry_id, 'submission_id', v_entry.submission_id,
    'project_id', v_entry.project_id, 'first_work_date', v_entry.first_work_date,
    'employee_code', v_entry.employee_code,
    'worker_id', v_entry.worker_id,
    'worker_code', v_worker_code,
    'intake_confirmation_status', v_entry.intake_confirmation_status,
    'intake_confirmed_at', case
      when v_entry.intake_confirmed_at is not null
        then pg_catalog.to_char(v_entry.intake_confirmed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      else null
    end,
    'transfer_source_entry_id', v_entry.transfer_source_entry_id,
    'assignment_kind', v_entry.assignment_kind,
    'loan_home_entry_id', v_entry.loan_home_entry_id,
    'loan_home_project_name', v_loan_home_project_name,
    'counts_for_recruitment_kpi', v_entry.counts_for_recruitment_kpi,
    'active_loan_out_project_name', v_active_loan_out_project_name,
    'pending_loan_target_entry_id', v_pending_loan_target_entry_id,
    'pending_loan_target_project_name', v_pending_loan_target_project_name,
    'can_self_withdraw', false,
    'worker_details', case when v_pii then v_entry.worker_details else jsonb_build_object(
      'display_name', jsonb_build_object('present', v_entry.worker_details ? 'display_name'),
      'gender', jsonb_build_object('state', v_entry.worker_details->'gender'->>'state'),
      'date_of_birth', jsonb_build_object('state', v_entry.worker_details->'date_of_birth'->>'state'),
      'national_id', jsonb_build_object('state', v_entry.worker_details->'national_id'->>'state'),
      'national_id_issued_at', jsonb_build_object(
        'state', v_entry.worker_details->'national_id_issued_at'->>'state'
      ),
      'national_id_issued_place', jsonb_build_object(
        'state', v_entry.worker_details->'national_id_issued_place'->>'state'
      ),
      'address', jsonb_build_object('state', v_entry.worker_details->'address'->>'state'),
      'phone', jsonb_build_object('state', v_entry.worker_details->'phone'->>'state')
    ) end,
    'general_note', case when v_entry.general_note is null then null
      when v_pii then to_jsonb(v_entry.general_note)
      else jsonb_build_object('present', true) end,
    'recruiter_id', v_entry.recruiter_id, 'team_id', v_entry.team_id,
    'provider_type', v_entry.provider_type,
    'collaborator_id', v_entry.collaborator_id,
    'collaborator_display_name', (select c.display_name from public.collaborators c where c.collaborator_id = v_entry.collaborator_id),
    'labor_type', v_entry.labor_type,
    'labor_type_display', (select lt.display_name from public.direct_entry_labor_types lt
      where lt.labor_type_key = v_entry.labor_type),
    'cccd_locked', public.worker_account__internal_entry_cccd_locked(p_entry_id),
    'version', v_entry.version, 'scope_kind', v_scope,
    'payment', (
      select case when v_payment then jsonb_build_object(
        'state', p.state, 'account_number', p.account_number, 'bank_id', p.bank_id,
        'bank_name', p.bank_name, 'account_holder_name', p.account_holder_name,
        'version', p.version
      ) else jsonb_build_object(
        'state', p.state,
        'account_number', case when p.account_number is null then null
          else repeat('•', greatest(length(p.account_number) - 4, 0)) ||
            right(p.account_number, 4) end,
        'version', p.version
      ) end
        from public.direct_entry_payments p
       where p.entry_id = p_entry_id
    ),
    'employment_status', (
      select jsonb_build_object(
        'status', st.status, 'effective_date', st.effective_date, 'version', st.version
      )
        from public.direct_entry_employment_status_events st
       where st.entry_id = p_entry_id
       order by st.version desc
       limit 1
    ),
    'worker_portrait', case when v_documents then (
      select jsonb_build_object(
        'origin', case
          when current_document.document_id is not null then c.worker_portrait_origin
          when inherited_portrait.document_id is not null then inherited_portrait.resolved_origin
          else c.worker_portrait_origin
        end,
        'added_at', case
          when current_document.document_id is not null then c.worker_portrait_added_at
          when inherited_portrait.document_id is not null then inherited_portrait.resolved_added_at
          else c.worker_portrait_added_at
        end,
        'status', case
          when current_document.document_id is not null then coalesce(latest.upload_status, 'READY')
          when inherited_portrait.document_id is not null then coalesce(latest.upload_status, 'READY')
          else coalesce(latest.upload_status, 'MISSING')
        end,
        'current', case
          when current_document.document_id is not null then jsonb_build_object(
            'document_id', current_document.document_id,
            'version', current_document.version,
            'checksum_sha256', current_document.checksum_sha256,
            'mime_type', current_document.mime_type,
            'size_bytes', current_document.size_bytes
          )
          when inherited_portrait.document_id is not null then jsonb_build_object(
            'document_id', inherited_portrait.document_id,
            'version', inherited_portrait.version,
            'checksum_sha256', inherited_portrait.checksum_sha256,
            'mime_type', inherited_portrait.mime_type,
            'size_bytes', inherited_portrait.size_bytes
          )
          else null
        end
      )
        from public.direct_entry_candidates c
        left join lateral (
          select e.upload_status
            from public.direct_entry_document_versions d
            join lateral (
              select ev.upload_status
                from public.direct_entry_document_events ev
               where ev.document_id = d.document_id
               order by ev.version desc
               limit 1
            ) e on true
           where d.candidate_id = c.candidate_id
             and d.document_type = 'WORKER_PORTRAIT'
           order by d.version desc
           limit 1
        ) latest on true
        left join lateral (
          select cd.document_id, cd.version, cd.checksum_sha256, cd.mime_type, cd.size_bytes
            from public.direct_entry_current_documents cd
           where cd.candidate_id = c.candidate_id
             and cd.document_type = 'WORKER_PORTRAIT'
        ) current_document on true
        left join lateral (
          select cd.document_id,
                 cd.version,
                 cd.checksum_sha256,
                 cd.mime_type,
                 cd.size_bytes,
                 coalesce(sc.worker_portrait_origin, 'ENROLLMENT') as resolved_origin,
                 case
                   when coalesce(sc.worker_portrait_origin, 'ENROLLMENT') = 'LEGACY_ADDED'
                     then coalesce(sc.worker_portrait_added_at, cd.updated_at)
                   else null
                 end as resolved_added_at
            from public.direct_entries se
            join public.direct_entry_candidates sc
              on sc.candidate_id = se.candidate_id
            join public.direct_entry_current_documents cd
              on cd.candidate_id = se.candidate_id
             and cd.document_type = 'WORKER_PORTRAIT'
           where v_entry.worker_id is not null
             and se.worker_id = v_entry.worker_id
             and se.entry_id <> v_entry.entry_id
             and se.deleted_at is null
             and se.voided_at is null
             and cd.checksum_sha256 is not null
           order by cd.updated_at desc, se.created_at desc, cd.document_id desc
           limit 1
        ) inherited_portrait on current_document.document_id is null
       where c.candidate_id = v_entry.candidate_id
    ) else null end,
    'documents', case when v_documents then (
      with own_docs as (
        select d.document_id,
               d.document_type,
               d.version,
               d.size_bytes,
               d.mime_type,
               d.upload_status,
               d.scan_status,
               d.validation_status,
               null::uuid as inherited_from_entry_id
          from public.direct_entry_current_documents d
         where d.candidate_id = v_entry.candidate_id
           and d.document_type <> 'WORKER_PORTRAIT'
      ),
      inherited_identity_docs as (
        select distinct on (cd.document_type)
               cd.document_id,
               cd.document_type,
               cd.version,
               cd.size_bytes,
               cd.mime_type,
               cd.upload_status,
               cd.scan_status,
               cd.validation_status,
               se.entry_id as inherited_from_entry_id
          from public.direct_entries se
          join public.direct_entry_current_documents cd
            on cd.candidate_id = se.candidate_id
         where v_entry.worker_id is not null
           and se.worker_id = v_entry.worker_id
           and se.entry_id <> v_entry.entry_id
           and se.deleted_at is null
           and se.voided_at is null
           and cd.document_type in ('CCCD_FRONT', 'CCCD_BACK')
           and not exists (
             select 1 from own_docs od where od.document_type = cd.document_type
           )
         order by cd.document_type, cd.updated_at desc, se.created_at desc, cd.document_id desc
      ),
      combined as (
        select * from own_docs
        union all
        select * from inherited_identity_docs
      )
      select coalesce(jsonb_agg(
        case
          when d.inherited_from_entry_id is null then jsonb_build_object(
            'document_id', d.document_id, 'document_type', d.document_type,
            'version', d.version, 'size_bytes', d.size_bytes, 'mime_type', d.mime_type,
            'upload_status', d.upload_status, 'scan_status', d.scan_status,
            'validation_status', d.validation_status
          )
          else jsonb_build_object(
            'document_id', d.document_id, 'document_type', d.document_type,
            'version', d.version, 'size_bytes', d.size_bytes, 'mime_type', d.mime_type,
            'upload_status', d.upload_status, 'scan_status', d.scan_status,
            'validation_status', d.validation_status,
            'inherited_from_entry_id', d.inherited_from_entry_id
          )
        end
        order by d.document_type, d.version
      ), '[]'::jsonb)
        from combined d
    ) else '[]'::jsonb end
  );
  return v_result;
end;
$function$;

revoke all on function public.direct_entry_read_projection(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_read_projection(uuid, uuid, uuid)
  to service_role;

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
           e.transfer_source_entry_id,
           e.assignment_kind,
           e.loan_home_entry_id,
           loan_hp.display_name as loan_home_project_name,
           e.counts_for_recruitment_kpi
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
      left join public.direct_entries loan_he
        on loan_he.entry_id = e.loan_home_entry_id
      left join public.direct_entry_projects loan_hp
        on loan_hp.project_id = loan_he.project_id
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
               'assignment_kind', t.assignment_kind,
               'loan_home_entry_id', t.loan_home_entry_id,
               'loan_home_project_name', t.loan_home_project_name,
               'counts_for_recruitment_kpi', t.counts_for_recruitment_kpi,
               'active_loan_out_project_name', home_loan.active_loan_out_project_name,
               'pending_loan_target_entry_id', home_loan.pending_loan_target_entry_id,
               'pending_loan_target_project_name', home_loan.pending_loan_target_project_name,
               'can_self_withdraw', false,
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
          select coalesce(public.direct_entry_actor_is_assigned_project_manager(p_app_user_id, t.project_id), false) as is_pm
        ) sw_ctx
        left join lateral public.worker_identity__internal_home_entry_loan_state(t.entry_id) home_loan on true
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
           wp.version as worker_profile_version,
           wp.national_id_kind as wp_national_id_kind,
           wp.national_id_normalized as wp_national_id_normalized,
           e.intake_confirmation_status,
           e.intake_confirmed_at,
           e.transfer_source_entry_id,
           e.assignment_kind,
           e.loan_home_entry_id,
           loan_hp.display_name as loan_home_project_name,
           e.counts_for_recruitment_kpi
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
      left join public.direct_entries loan_he
        on loan_he.entry_id = e.loan_home_entry_id
      left join public.direct_entry_projects loan_hp
        on loan_hp.project_id = loan_he.project_id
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
                   'assignment_kind', t.assignment_kind,
                   'loan_home_entry_id', t.loan_home_entry_id,
                   'loan_home_project_name', t.loan_home_project_name,
                   'counts_for_recruitment_kpi', t.counts_for_recruitment_kpi,
                   'active_loan_out_project_name', home_loan.active_loan_out_project_name,
                   'pending_loan_target_entry_id', home_loan.pending_loan_target_entry_id,
                   'pending_loan_target_project_name', home_loan.pending_loan_target_project_name,
                   'can_self_withdraw', false,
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
                     'worker_profile_version', t.worker_profile_version,
                     'worker_account_linked', l.is_linked,
                     'can_reset_worker_password', (v_is_full_admin and l.is_linked),
                     'cccd_locked', l.is_linked
                   ) || case
                     when v_can_provision then pg_catalog.jsonb_build_object(
                       'worker_account_state', case
                         when c.resolved_cccd is null then 'MISSING_CCCD'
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
          select coalesce(public.direct_entry_actor_is_assigned_project_manager(p_actor_app_user_id, t.project_id), false) as is_pm
        ) sw_ctx
        left join lateral public.worker_identity__internal_home_entry_loan_state(t.entry_id) home_loan on true
        cross join lateral (
          select coalesce(
                   case
                     when t.wp_national_id_kind = 'CCCD_12'
                       then public.worker_account__internal_normalize_cccd(t.wp_national_id_normalized)
                     else null
                   end,
                   case
                     when t.worker_details->'national_id'->>'state' = 'provided'
                       then public.worker_account__internal_normalize_cccd(t.worker_details->'national_id'->>'value')
                     else null
                   end
                 ) as resolved_cccd
        ) c
        left join lateral (
          select wa_row.*
            from public.worker_accounts wa_row
           where (t.worker_id is not null and wa_row.worker_id = t.worker_id)
              or (t.worker_id is null and c.resolved_cccd is not null and wa_row.cccd_normalized = c.resolved_cccd)
              or (t.worker_id is not null and wa_row.worker_id is null and c.resolved_cccd is not null and wa_row.cccd_normalized = c.resolved_cccd)
           order by (t.worker_id is not null and wa_row.worker_id = t.worker_id) desc,
                    wa_row.created_at asc
           limit 1
        ) wa on true
        cross join lateral (
          select (
            public.worker_account__internal_entry_cccd_locked(t.entry_id)
            or (
              t.worker_id is not null
              and wa.worker_account_id is not null
              and wa.worker_id = t.worker_id
              and wa.account_state in ('ACTIVE', 'LOCKED')
            )
          ) as is_linked
        ) l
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
           e.assignment_kind,
           e.loan_home_entry_id,
           loan_hp.display_name as loan_home_project_name,
           e.counts_for_recruitment_kpi,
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
      left join public.direct_entries loan_he
        on loan_he.entry_id = e.loan_home_entry_id
      left join public.direct_entry_projects loan_hp
        on loan_hp.project_id = loan_he.project_id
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
        'assignment_kind', t.assignment_kind,
        'loan_home_entry_id', t.loan_home_entry_id,
        'loan_home_project_name', t.loan_home_project_name,
        'counts_for_recruitment_kpi', t.counts_for_recruitment_kpi,
        'active_loan_out_project_name', home_loan.active_loan_out_project_name,
        'pending_loan_target_entry_id', home_loan.pending_loan_target_entry_id,
        'pending_loan_target_project_name', home_loan.pending_loan_target_project_name,
        'can_self_withdraw', false,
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
    cross join lateral (
      select coalesce(public.direct_entry_actor_is_assigned_project_manager(p_actor_app_user_id, t.project_id), false) as is_pm
    ) sw_ctx
        left join lateral public.worker_identity__internal_home_entry_loan_state(t.entry_id) home_loan on true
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

-- ---------------------------------------------------------------------------
-- 4. Unified Recruitment KPI Gate (counts_for_recruitment_kpi = true) & Snapshot
-- ---------------------------------------------------------------------------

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
         and e.counts_for_recruitment_kpi = true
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
         and e.counts_for_recruitment_kpi = true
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
         and e.counts_for_recruitment_kpi = true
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
         and e.counts_for_recruitment_kpi = true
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
         and e.counts_for_recruitment_kpi = true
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
         and e.counts_for_recruitment_kpi = true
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
       and de.counts_for_recruitment_kpi = true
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
      e.assignment_kind,
      e.counts_for_recruitment_kpi,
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
        and e.counts_for_recruitment_kpi = true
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
      case when v_has_recruited then count(*) filter (where h.in_recruited)::integer else null::integer end as scope_recruited_count,
      count(*) filter (where h.assignment_kind = 'TEMPORARY_LOAN')::integer as temporary_loan_hired_count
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
      ep.assignment_kind,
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
      count(*) filter (where sr.as_of_status = 'FUTURE')::integer as future_episode_count,
      count(*) filter (where sr.as_of_status = 'ON' and sr.assignment_kind = 'TEMPORARY_LOAN')::integer as temporary_loan_active_count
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
      'temporary_loan_active_count', sa.temporary_loan_active_count,
      'temporary_loan_hired_count', ha.temporary_loan_hired_count,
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
      and e.counts_for_recruitment_kpi = true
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

create or replace function public.hrp_profile__internal_build_unified(
  p_person_id uuid,
  p_unlinked_app_user_id uuid,
  p_viewer_mode text,
  p_can_edit_fields boolean,
  p_from_date date,
  p_to_date date,
  p_as_of_date date
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today date := public.direct_entry_authorization_date();
  v_as_of date := coalesce(p_as_of_date, v_today);
  v_from date;
  v_to date;

  v_person public.organization_persons%rowtype;
  v_has_person boolean := false;
  v_active_link public.organization_account_person_links%rowtype;
  v_has_active_link boolean := false;

  v_target_app_user_id uuid := null;
  v_target_user public.direct_entry_app_users%rowtype;
  v_has_target_user boolean := false;
  v_target_login_id text := null;
  v_all_linked_app_user_ids uuid[] := array[]::uuid[];

  v_profile_state text;
  v_guidance text := null;

  v_leave_json jsonb;
  v_leave_work_start date := null;
  v_leave_official_date date := null;
  v_leave_emp_status text := 'UNCONFIGURED';
  v_effective_joined_on date := null;
  v_date_sync_status text := 'BOTH_MISSING';
  v_missing_fields text[] := array[]::text[];

  v_person_json jsonb := null;
  v_employment_dates_json jsonb;
  v_account_json jsonb := null;
  v_account_link_history jsonb := '[]'::jsonb;

  v_active_dept_id uuid := null;
  v_active_dept_json jsonb := null;
  v_dept_history jsonb := '[]'::jsonb;
  v_dept_head_assignments jsonb := '[]'::jsonb;
  v_has_active_dept_head boolean := false;

  v_recruiter_id uuid := null;
  v_recruiter_row public.recruiters%rowtype;
  v_has_recruiter boolean := false;
  v_rec_link_verified boolean := false;
  v_rec_link_is_current boolean := false;
  v_rec_link_suspended boolean := false;
  v_recruiter_json jsonb := null;
  v_current_teams jsonb := '[]'::jsonb;
  v_team_history jsonb := '[]'::jsonb;

  v_tl_assignments jsonb := '[]'::jsonb;
  v_has_effective_tl boolean := false;
  v_pm_assignments jsonb := '[]'::jsonb;
  v_has_effective_pm boolean := false;
  v_pa_assignments jsonb := '[]'::jsonb;
  v_has_effective_pa boolean := false;
  v_business_roles text[] := array[]::text[];
  v_app_authz_groups jsonb := '[]'::jsonb;

  v_hired_confirmed integer := 0;
  v_hired_direct integer := 0;
  v_hired_ctv integer := 0;
  v_proxy_by_others integer := 0;
  v_entered_for_others integer := 0;
  v_pending_transfer integer := 0;
  v_kpi_by_project jsonb := '[]'::jsonb;
  v_kpi_by_team jsonb := '[]'::jsonb;
  v_hist_recruiter_links jsonb := '[]'::jsonb;
  v_recruitment_kpi_json jsonb;

  v_branch_name text := 'Trụ sở chính (HQ)';
  v_slot_policy_name text := 'Mặc định';
  v_checkin_days integer := 0;
  v_pending_explanations integer := 0;
  v_approved_explanations integer := 0;
  v_attendance_json jsonb;

  v_active_obligations integer := 0;
  v_overdue_obligations integer := 0;
  v_submitted_reports integer := 0;
  v_active_delegations integer := 0;
  v_work_reports_json jsonb;

  v_approval_duties jsonb := '[]'::jsonb;
  v_leave_auth jsonb := null;
  v_is_full_admin boolean := false;
  v_can_review_changes boolean := false;
  v_can_review_holds boolean := false;
  v_can_review_work_reports boolean := false;

  v_audit_history jsonb := '[]'::jsonb;
begin
  -- Resolve period bounds
  if p_from_date is null and p_to_date is null then
    v_from := pg_catalog.make_date(
      pg_catalog.date_part('year', v_today)::integer,
      pg_catalog.date_part('month', v_today)::integer,
      1
    );
    v_to := v_today;
  elsif p_from_date is not null and p_to_date is null then
    v_from := p_from_date;
    v_to := v_today;
  elsif p_from_date is null and p_to_date is not null then
    v_from := pg_catalog.make_date(
      pg_catalog.date_part('year', p_to_date)::integer,
      pg_catalog.date_part('month', p_to_date)::integer,
      1
    );
    v_to := p_to_date;
  else
    v_from := p_from_date;
    v_to := p_to_date;
  end if;

  if v_from > v_to then
    raise exception 'HRP_PROFILE_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  -- Resolve identity state: LINKED | PERSON_ONLY | UNLINKED_ACCOUNT
  if p_person_id is not null then
    select p.*
      into v_person
      from public.organization_persons p
     where p.person_id = p_person_id;

    if not found then
      raise exception 'PERSON_NOT_FOUND' using errcode = 'PT404';
    end if;
    v_has_person := true;

    select l.*
      into v_active_link
      from public.organization_account_person_links l
     where l.person_id = p_person_id
       and l.ended_at is null
       and not public.direct_entry_authz__internal_is_external_account(l.app_user_id)
     order by l.started_at desc, l.link_id desc
     limit 1;

    if found then
      v_has_active_link := true;
      v_target_app_user_id := v_active_link.app_user_id;
      v_profile_state := 'LINKED';
    else
      v_profile_state := 'PERSON_ONLY';
    end if;

    select coalesce(pg_catalog.array_agg(distinct l.app_user_id), array[]::uuid[])
      into v_all_linked_app_user_ids
      from public.organization_account_person_links l
     where l.person_id = p_person_id;
  else
    v_profile_state := 'UNLINKED_ACCOUNT';
    v_target_app_user_id := p_unlinked_app_user_id;
    v_guidance := 'Tài khoản HRP này chưa được liên kết với hồ sơ nhân sự (organization_persons). Vui lòng liên hệ Quản trị viên để liên kết tài khoản tại trang Quản lý nhân sự tổ chức (/admin/organization/persons).';
    if v_target_app_user_id is not null then
      v_all_linked_app_user_ids := array[v_target_app_user_id];
    end if;
  end if;

  if v_target_app_user_id is not null then
    select u.*
      into v_target_user
      from public.direct_entry_app_users u
     where u.app_user_id = v_target_app_user_id;

    if found then
      v_has_target_user := true;
      select pg_catalog.lower(
               nullif(
                 pg_catalog.btrim(
                   pg_catalog.split_part(
                     coalesce(pg_catalog.to_jsonb(au)->>'email', ''),
                     pg_catalog.chr(64),
                     1
                   )
                 ),
                 ''
               )
             )
        into v_target_login_id
        from auth.users au
       where au.id = v_target_user.auth_subject;
    end if;
  end if;

  -- Compute leave readonly early so unified joined_on & missing_fields stay 100% aligned
  v_leave_json := public.hrp_profile__internal_compute_leave_readonly(v_target_app_user_id, v_as_of);
  v_leave_emp_status := coalesce(v_leave_json->>'employment_status', 'UNCONFIGURED');
  v_leave_work_start := nullif(v_leave_json->>'work_start_date', '')::date;
  v_leave_official_date := nullif(v_leave_json->>'official_effective_date', '')::date;
  v_effective_joined_on := case
    when v_has_person then coalesce(v_person.joined_on, v_leave_work_start)
    else v_leave_work_start
  end;
  v_date_sync_status := case
    when v_effective_joined_on is not null then 'MATCH'
    else 'BOTH_MISSING'
  end;

  if v_has_person then
    if v_person.phone is null then v_missing_fields := pg_catalog.array_append(v_missing_fields, 'phone'); end if;
    if v_person.contact_email is null then v_missing_fields := pg_catalog.array_append(v_missing_fields, 'contact_email'); end if;
    if v_person.address is null then v_missing_fields := pg_catalog.array_append(v_missing_fields, 'address'); end if;
    if v_person.job_title is null then v_missing_fields := pg_catalog.array_append(v_missing_fields, 'job_title'); end if;
    if v_effective_joined_on is null then v_missing_fields := pg_catalog.array_append(v_missing_fields, 'joined_on'); end if;
    if v_leave_official_date is null then v_missing_fields := pg_catalog.array_append(v_missing_fields, 'leave_official_effective_date'); end if;

    v_person_json := pg_catalog.jsonb_build_object(
      'person_id', v_person.person_id,
      'employee_code', v_person.employee_code,
      'full_name', v_person.full_name,
      'status', v_person.status,
      'joined_on', case when v_effective_joined_on is null then null else v_effective_joined_on::text end,
      'phone', v_person.phone,
      'contact_email', v_person.contact_email,
      'address', v_person.address,
      'job_title', v_person.job_title,
      'recruiter_id', v_person.recruiter_id,
      'deactivated_at', public.org_department__internal_iso_utc(v_person.deactivated_at),
      'deactivate_reason', v_person.deactivate_reason,
      'version', v_person.version,
      'updated_at', public.org_department__internal_iso_utc(v_person.updated_at),
      'missing_fields', pg_catalog.to_jsonb(v_missing_fields)
    );
  end if;

  v_employment_dates_json := pg_catalog.jsonb_build_object(
    'joined_on', case when v_effective_joined_on is not null then v_effective_joined_on::text else null end,
    'org_joined_on', case when v_effective_joined_on is not null then v_effective_joined_on::text else null end,
    'leave_work_start_date', case when v_effective_joined_on is not null then v_effective_joined_on::text else null end,
    'leave_official_effective_date', case when v_leave_official_date is not null then v_leave_official_date::text else null end,
    'leave_employment_status', v_leave_emp_status,
    'date_sync_status', v_date_sync_status
  );

  -- Account & Account Link History
  if v_has_target_user then
    v_account_json := pg_catalog.jsonb_build_object(
      'app_user_id', v_target_user.app_user_id,
      'login_id', v_target_login_id,
      'display_name', v_target_user.display_name,
      'enabled', v_target_user.enabled,
      'started_at', case when v_has_active_link then public.org_department__internal_iso_utc(v_active_link.started_at) else null end,
      'source_kind', case when v_has_active_link then v_active_link.source_kind else null end,
      'evidence_date', case when v_has_active_link and v_active_link.evidence_date is not null then v_active_link.evidence_date::text else null end,
      'account_created_at', public.org_department__internal_iso_utc(v_target_user.created_at),
      'created_at', public.org_department__internal_iso_utc(v_target_user.created_at)
    );
  end if;

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'link_id', l.link_id,
               'person_id', l.person_id,
               'app_user_id', l.app_user_id,
               'login_id', pg_catalog.lower(
                 nullif(
                   pg_catalog.btrim(
                     pg_catalog.split_part(
                       coalesce(pg_catalog.to_jsonb(au)->>'email', ''),
                       pg_catalog.chr(64),
                       1
                     )
                   ),
                   ''
                 )
               ),
               'display_name', u.display_name,
               'enabled', u.enabled,
               'is_active', (l.ended_at is null),
               'started_at', public.org_department__internal_iso_utc(l.started_at),
               'ended_at', public.org_department__internal_iso_utc(l.ended_at),
               'source_kind', l.source_kind,
               'evidence_date', case when l.evidence_date is null then null else l.evidence_date::text end,
               'reason', l.reason,
               'ended_reason', l.ended_reason
             )
             order by l.started_at desc, l.link_id desc
           ),
           '[]'::jsonb
         )
    into v_account_link_history
    from public.organization_account_person_links l
    join public.direct_entry_app_users u
      on u.app_user_id = l.app_user_id
    left join auth.users au
      on au.id = u.auth_subject
   where (v_has_person and l.person_id = p_person_id)
      or (not v_has_person and v_target_app_user_id is not null and l.app_user_id = v_target_app_user_id);

  -- Organization Departments & Department Head Assignments
  if v_has_person then
    select m.department_id,
           pg_catalog.jsonb_build_object(
             'membership_id', m.membership_id,
             'department_id', d.department_id,
             'system_key', d.system_key,
             'code', d.code,
             'name', d.name,
             'started_at', public.org_department__internal_iso_utc(m.started_at),
             'source_kind', m.source_kind,
             'evidence_date', case when m.evidence_date is null then null else m.evidence_date::text end
           )
      into v_active_dept_id, v_active_dept_json
      from public.organization_person_department_memberships m
      join public.organization_departments d
        on d.department_id = m.department_id
     where m.person_id = p_person_id
       and m.ended_at is null
     order by m.started_at desc, m.membership_id desc
     limit 1;

    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'membership_id', m.membership_id,
                 'department_id', d.department_id,
                 'system_key', d.system_key,
                 'code', d.code,
                 'name', d.name,
                 'is_active', (m.ended_at is null),
                 'started_at', public.org_department__internal_iso_utc(m.started_at),
                 'ended_at', public.org_department__internal_iso_utc(m.ended_at),
                 'source_kind', m.source_kind,
                 'evidence_date', case when m.evidence_date is null then null else m.evidence_date::text end,
                 'reason', m.reason,
                 'ended_reason', m.ended_reason
               )
               order by m.started_at desc, m.membership_id desc
             ),
             '[]'::jsonb
           )
      into v_dept_history
      from public.organization_person_department_memberships m
      join public.organization_departments d
        on d.department_id = m.department_id
     where m.person_id = p_person_id;

    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'head_assignment_id', h.head_assignment_id,
                 'department_id', d.department_id,
                 'system_key', d.system_key,
                 'code', d.code,
                 'name', d.name,
                 'is_active', (h.ended_at is null and d.is_active),
                 'started_at', public.org_department__internal_iso_utc(h.started_at),
                 'ended_at', public.org_department__internal_iso_utc(h.ended_at),
                 'source_kind', h.source_kind,
                 'evidence_date', case when h.evidence_date is null then null else h.evidence_date::text end
               )
               order by h.started_at desc, h.head_assignment_id desc
             ),
             '[]'::jsonb
           ),
           coalesce(bool_or(h.ended_at is null and d.is_active), false)
      into v_dept_head_assignments, v_has_active_dept_head
      from public.organization_department_heads h
      join public.organization_departments d
        on d.department_id = h.department_id
     where h.person_id = p_person_id;
  end if;

  -- Recruiter & Teams
  if v_has_person and v_person.recruiter_id is not null then
    v_recruiter_id := v_person.recruiter_id;
  elsif v_target_app_user_id is not null then
    select rl.recruiter_id
      into v_recruiter_id
      from public.direct_entry_app_user_recruiter_links rl
     where rl.app_user_id = v_target_app_user_id
     order by (rl.verified and rl.is_current) desc,
              (rl.verified and rl.suspended_by_account_disable) desc,
              rl.valid_from desc,
              rl.created_at desc,
              rl.link_id desc
     limit 1;
  end if;

  if v_recruiter_id is not null then
    select r.*
      into v_recruiter_row
      from public.recruiters r
     where r.recruiter_id = v_recruiter_id;

    if found then
      v_has_recruiter := true;

      if v_target_app_user_id is not null then
        select coalesce(rl.verified, false),
               coalesce(rl.is_current, false),
               coalesce(rl.suspended_by_account_disable, false)
          into v_rec_link_verified, v_rec_link_is_current, v_rec_link_suspended
          from public.direct_entry_app_user_recruiter_links rl
         where rl.app_user_id = v_target_app_user_id
           and rl.recruiter_id = v_recruiter_id
         order by (rl.verified and rl.is_current) desc,
                  rl.valid_from desc,
                  rl.created_at desc,
                  rl.link_id desc
         limit 1;
      end if;

      select coalesce(
               pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object(
                   'membership_id', tm.membership_id,
                   'team_id', t.team_id,
                   'team_code', t.code,
                   'team_name', t.display_name,
                   'team_active', t.active,
                   'valid_from', tm.valid_from::text,
                   'valid_to', case when tm.valid_to is null then null else tm.valid_to::text end,
                   'is_current', tm.is_current
                 )
                 order by tm.valid_from desc, tm.created_at desc, tm.membership_id desc
               ) filter (where tm.is_current),
               '[]'::jsonb
             ),
             coalesce(
               pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object(
                   'membership_id', tm.membership_id,
                   'team_id', t.team_id,
                   'team_code', t.code,
                   'team_name', t.display_name,
                   'team_active', t.active,
                   'valid_from', tm.valid_from::text,
                   'valid_to', case when tm.valid_to is null then null else tm.valid_to::text end,
                   'is_current', tm.is_current
                 )
                 order by tm.valid_from desc, tm.created_at desc, tm.membership_id desc
               ),
               '[]'::jsonb
             )
        into v_current_teams, v_team_history
        from public.recruiter_team_memberships tm
        join public.teams t
          on t.team_id = tm.team_id
       where tm.recruiter_id = v_recruiter_id;

      v_recruiter_json := pg_catalog.jsonb_build_object(
        'recruiter_id', v_recruiter_row.recruiter_id,
        'personnel_code', v_recruiter_row.personnel_code,
        'display_name', v_recruiter_row.display_name,
        'personnel_position', v_recruiter_row.personnel_position,
        'active', v_recruiter_row.active,
        'link_verified', coalesce(v_rec_link_verified, false),
        'link_is_current', coalesce(v_rec_link_is_current, false),
        'link_suspended_by_disable', coalesce(v_rec_link_suspended, false),
        'current_teams', coalesce(v_current_teams, '[]'::jsonb),
        'team_history', coalesce(v_team_history, '[]'::jsonb)
      );
    end if;
  end if;

  -- Team Leader Assignments (current & historical across active/historical accounts or recruiter)
  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'assignment_id', row_data.assignment_id,
               'team_id', row_data.team_id,
               'team_code', row_data.team_code,
               'team_name', row_data.team_name,
               'team_active', row_data.team_active,
               'leader_app_user_id', row_data.leader_app_user_id,
               'leader_recruiter_id', row_data.leader_recruiter_id,
               'valid_from', row_data.valid_from::text,
               'valid_to', case when row_data.valid_to is null then null else row_data.valid_to::text end,
               'is_current', row_data.is_current,
               'suspended_by_account_disable', row_data.suspended_by_account_disable,
               'runtime_effective', row_data.runtime_effective
             )
             order by row_data.is_current desc, row_data.valid_from desc, row_data.created_at desc, row_data.assignment_id desc
           ),
           '[]'::jsonb
         ),
         coalesce(bool_or(row_data.runtime_effective and row_data.leader_app_user_id = v_target_app_user_id), false)
    into v_tl_assignments, v_has_effective_tl
    from (
      select tla.assignment_id,
             tla.team_id,
             t.code as team_code,
             t.display_name as team_name,
             t.active as team_active,
             tla.leader_app_user_id,
             tla.leader_recruiter_id,
             tla.valid_from,
             tla.valid_to,
             tla.is_current,
             tla.suspended_by_account_disable,
             tla.created_at,
             public.direct_entry__internal_team_leader_assignment_effective(tla.assignment_id, v_as_of) as runtime_effective
        from public.direct_entry_team_leader_assignments tla
        join public.teams t
          on t.team_id = tla.team_id
       where (
               pg_catalog.cardinality(v_all_linked_app_user_ids) > 0
               and tla.leader_app_user_id = any(v_all_linked_app_user_ids)
             )
          or (v_recruiter_id is not null and tla.leader_recruiter_id = v_recruiter_id)
    ) row_data;

  -- Project Manager Assignments (current & historical with runtime_effective + drift_reason)
  if v_recruiter_id is not null then
    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'assignment_id', pm.assignment_id,
                 'project_id', pm.project_id,
                 'project_name', pm.project_name,
                 'project_active', pm.project_active,
                 'valid_from', pm.valid_from::text,
                 'valid_to', case when pm.valid_to is null then null else pm.valid_to::text end,
                 'is_current', pm.is_current,
                 'revoked_at', public.org_department__internal_iso_utc(pm.revoked_at),
                 'runtime_effective', pm.runtime_effective,
                 'drift_reason', pm.drift_reason
               )
               order by pm.is_current desc, pm.valid_from desc, pm.created_at desc, pm.assignment_id desc
             ),
             '[]'::jsonb
           ),
           coalesce(bool_or(pm.runtime_effective), false)
      into v_pm_assignments, v_has_effective_pm
      from (
        select a.assignment_id,
               a.project_id,
               p.display_name as project_name,
               p.active as project_active,
               a.valid_from,
               a.valid_to,
               a.is_current,
               a.revoked_at,
               a.created_at,
               (
                 a.is_current
                 and a.revoked_at is null
                 and v_target_app_user_id is not null
                 and public.salary_advance__internal_is_effective_project_manager(
                   v_target_app_user_id, a.project_id, v_as_of
                 )
               ) as runtime_effective,
               case
                 when a.revoked_at is not null or a.valid_to is not null then null
                 when v_target_app_user_id is null then 'NO_ACTIVE_ACCOUNT_LINK'
                 when not coalesce(v_target_user.enabled, false) then 'ACCOUNT_DISABLED'
                 when not coalesce(v_recruiter_row.active, false) then 'RECRUITER_INACTIVE'
                 when not (coalesce(v_rec_link_verified, false) and coalesce(v_rec_link_is_current, false) and not coalesce(v_rec_link_suspended, false))
                   then 'RECRUITER_LINK_INACTIVE_OR_UNVERIFIED'
                 when a.valid_from > v_as_of
                   then 'OUTSIDE_EFFECTIVE_DATE'
                 when not a.is_current
                   then 'ASSIGNMENT_NOT_CURRENT'
                 when not public.salary_advance__internal_is_effective_project_manager(
                   v_target_app_user_id, a.project_id, v_as_of
                 ) then 'RECRUITER_LINK_CONFLICT'
                 when not p.active then 'PROJECT_INACTIVE'
                 else null
               end as drift_reason
          from public.direct_entry_project_manager_assignments a
          join public.direct_entry_projects p
            on p.project_id = a.project_id
         where a.manager_recruiter_id = v_recruiter_id
      ) pm;
  end if;

  -- Project Accountant Assignments (current & historical, with in_accounting_dept)
  if pg_catalog.cardinality(v_all_linked_app_user_ids) > 0 then
    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'assignment_id', pa_row.assignment_id,
                 'project_id', pa_row.project_id,
                 'project_name', pa_row.project_name,
                 'project_active', pa_row.project_active,
                 'accountant_user_id', pa_row.accountant_user_id,
                 'valid_from', pa_row.valid_from::text,
                 'valid_to', case when pa_row.valid_to is null then null else pa_row.valid_to::text end,
                 'is_current', pa_row.is_current,
                 'ended_at', public.org_department__internal_iso_utc(pa_row.ended_at),
                 'in_accounting_dept', pa_row.in_accounting_dept,
                 'runtime_effective', pa_row.runtime_effective
               )
               order by pa_row.is_current desc, pa_row.valid_from desc, pa_row.created_at desc, pa_row.assignment_id desc
             ),
             '[]'::jsonb
           ),
           coalesce(bool_or(pa_row.runtime_effective), false)
      into v_pa_assignments, v_has_effective_pa
      from (
        select pa.assignment_id,
               pa.project_id,
               p.display_name as project_name,
               p.active as project_active,
               pa.accountant_user_id,
               pa.valid_from,
               pa.valid_to,
               (pa.valid_to is null) as is_current,
               pa.ended_at,
               pa.created_at,
               public.org_department__internal_has_active_membership(
                 pa.accountant_user_id, 'ACCOUNTING', v_as_of
               ) as in_accounting_dept,
               (
                 pa.valid_to is null
                 and pa.valid_from <= v_as_of
                 and pa.accountant_user_id = v_target_app_user_id
                 and coalesce(v_target_user.enabled, false)
                 and public.org_department__internal_has_active_membership(
                   pa.accountant_user_id, 'ACCOUNTING', v_as_of
                 )
               ) as runtime_effective
          from public.vendor_finance_project_accountants pa
          join public.direct_entry_projects p
            on p.project_id = pa.project_id
         where pa.accountant_user_id = any(v_all_linked_app_user_ids)
      ) pa_row;
  end if;

  -- Business / contextual roles (explicitly separated from app_authz_groups)
  if v_has_active_dept_head then
    v_business_roles := pg_catalog.array_append(v_business_roles, 'DEPARTMENT_HEAD');
  end if;
  if v_has_effective_tl then
    v_business_roles := pg_catalog.array_append(v_business_roles, 'TEAM_LEADER');
  end if;
  if v_has_effective_pm then
    v_business_roles := pg_catalog.array_append(v_business_roles, 'PROJECT_MANAGER');
  end if;
  if v_has_effective_pa then
    v_business_roles := pg_catalog.array_append(v_business_roles, 'PROJECT_ACCOUNTANT');
  end if;

  -- App Authz Permission Groups (with cross_department_drift check)
  if v_target_app_user_id is not null then
    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'membership_id', gm.membership_id,
                 'group_id', g.group_id,
                 'group_code', g.code,
                 'group_name', g.name,
                 'is_system_admin', g.is_system_admin,
                 'group_active', g.active,
                 'department_id', g.department_id,
                 'department_code', gd.code,
                 'department_name', gd.name,
                 'department_system_key', gd.system_key,
                 'team_id', g.team_id,
                 'team_code', gt.code,
                 'team_name', gt.display_name,
                 'started_at', public.org_department__internal_iso_utc(gm.started_at),
                 'source_kind', gm.source_kind,
                 'is_protected', gm.is_protected,
                 'cross_department_drift', (
                   v_active_dept_id is not null
                   and g.department_id is distinct from v_active_dept_id
                 )
               )
               order by g.is_system_admin desc, g.code asc, gm.membership_id asc
             ),
             '[]'::jsonb
           )
      into v_app_authz_groups
      from public.authz_user_group_members gm
      join public.authz_user_groups g
        on g.group_id = gm.group_id
      join public.organization_departments gd
        on gd.department_id = g.department_id
      left join public.teams gt
        on gt.team_id = g.team_id
     where gm.app_user_id = v_target_app_user_id
       and gm.ended_at is null;
  end if;

  -- Recruitment KPI (strictly recruiter_id-keyed, 100% parity with Dashboard reporting)
  if v_recruiter_id is not null then
    with confirmed_entries as materialized (
      select e.entry_id,
             e.project_id,
             p.display_name as project_name,
             e.team_id,
             t.code as team_code,
             t.display_name as team_name,
             t.active as team_active,
             e.provider_type,
             e.collaborator_id,
             e.created_by_user_id
        from public.direct_entries e
        join public.direct_entry_submissions s
          on s.submission_id = e.submission_id
        join public.direct_entry_projects p
          on p.project_id = e.project_id
        left join public.teams t
          on t.team_id = e.team_id
       where s.state = 'SUBMITTED'
         and e.deleted_at is null
         and e.voided_at is null
         and e.recruiter_id = v_recruiter_id
         and e.intake_confirmation_status = 'CONFIRMED'
         and e.counts_for_recruitment_kpi = true
         and coalesce((e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, e.first_work_date) >= v_from
         and coalesce((e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, e.first_work_date) <= v_to
    )
    select count(*)::integer,
           count(*) filter (where ce.provider_type = 'hrp' and ce.collaborator_id is null)::integer,
           count(*) filter (where ce.provider_type = 'hrp' and ce.collaborator_id is not null)::integer,
           count(*) filter (where ce.created_by_user_id is distinct from v_target_app_user_id)::integer,
           coalesce((
             select pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'project_id', bp.project_id,
                        'project_name', bp.project_name,
                        'hired_confirmed_count', bp.hired_confirmed_count,
                        'hired_direct_count', bp.hired_direct_count,
                        'hired_ctv_count', bp.hired_ctv_count
                      )
                      order by bp.hired_confirmed_count desc, bp.project_id asc
                    )
               from (
                 select ce2.project_id,
                        ce2.project_name,
                        count(*)::integer as hired_confirmed_count,
                        count(*) filter (where ce2.provider_type = 'hrp' and ce2.collaborator_id is null)::integer as hired_direct_count,
                        count(*) filter (where ce2.provider_type = 'hrp' and ce2.collaborator_id is not null)::integer as hired_ctv_count
                   from confirmed_entries ce2
                  group by ce2.project_id, ce2.project_name
               ) bp
           ), '[]'::jsonb),
           coalesce((
             select pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'team_id', bt.team_id,
                        'team_code', bt.team_code,
                        'team_name', bt.team_name,
                        'team_active', bt.team_active,
                        'hired_confirmed_count', bt.hired_confirmed_count,
                        'hired_direct_count', bt.hired_direct_count,
                        'hired_ctv_count', bt.hired_ctv_count
                      )
                      order by bt.hired_confirmed_count desc, bt.team_code asc nulls last, bt.team_id asc nulls last
                    )
               from (
                 select ce3.team_id,
                        ce3.team_code,
                        ce3.team_name,
                        ce3.team_active,
                        count(*)::integer as hired_confirmed_count,
                        count(*) filter (where ce3.provider_type = 'hrp' and ce3.collaborator_id is null)::integer as hired_direct_count,
                        count(*) filter (where ce3.provider_type = 'hrp' and ce3.collaborator_id is not null)::integer as hired_ctv_count
                   from confirmed_entries ce3
                  group by ce3.team_id, ce3.team_code, ce3.team_name, ce3.team_active
               ) bt
           ), '[]'::jsonb)
      into v_hired_confirmed,
           v_hired_direct,
           v_hired_ctv,
           v_proxy_by_others,
           v_kpi_by_project,
           v_kpi_by_team
      from confirmed_entries ce;

    select count(*)::integer
      into v_pending_transfer
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
     where s.state = 'SUBMITTED'
       and e.deleted_at is null
       and e.voided_at is null
       and e.recruiter_id = v_recruiter_id
       and e.intake_confirmation_status = 'PENDING'
       and e.loan_rejected_at is null;
  end if;

  if v_target_app_user_id is not null then
    select count(*)::integer
      into v_entered_for_others
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
     where s.state = 'SUBMITTED'
       and e.deleted_at is null
       and e.voided_at is null
       and e.intake_confirmation_status = 'CONFIRMED'
       and e.counts_for_recruitment_kpi = true
       and e.created_by_user_id = v_target_app_user_id
       and e.recruiter_id is distinct from v_recruiter_id
       and coalesce((e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, e.first_work_date) >= v_from
       and coalesce((e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, e.first_work_date) <= v_to;
  end if;

  -- Historical account recruiter links (for account swaps with distinct recruiter_ids)
  if pg_catalog.cardinality(v_all_linked_app_user_ids) > 0 then
    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'app_user_id', hl.app_user_id,
                 'recruiter_id', hl.recruiter_id,
                 'personnel_code', hl.personnel_code,
                 'display_name', hl.display_name,
                 'valid_from', hl.valid_from::text,
                 'valid_to', case when hl.valid_to is null then null else hl.valid_to::text end,
                 'is_current', hl.is_current,
                 'hired_confirmed_count_in_period', hl.hired_confirmed_count_in_period
               )
               order by hl.valid_from desc, hl.recruiter_id asc
             ),
             '[]'::jsonb
           )
      into v_hist_recruiter_links
      from (
        select distinct on (rl.app_user_id, rl.recruiter_id)
               rl.app_user_id,
               rl.recruiter_id,
               r.personnel_code,
               r.display_name,
               rl.valid_from,
               rl.valid_to,
               rl.is_current,
               (
                 select count(*)::integer
                   from public.direct_entries e
                   join public.direct_entry_submissions s
                     on s.submission_id = e.submission_id
                  where s.state = 'SUBMITTED'
                    and e.deleted_at is null
                    and e.voided_at is null
                    and e.intake_confirmation_status = 'CONFIRMED'
                    and e.counts_for_recruitment_kpi = true
                    and e.recruiter_id = rl.recruiter_id
                    and coalesce((e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, e.first_work_date) >= v_from
                    and coalesce((e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, e.first_work_date) <= v_to
               ) as hired_confirmed_count_in_period
          from public.direct_entry_app_user_recruiter_links rl
          join public.recruiters r
            on r.recruiter_id = rl.recruiter_id
         where rl.app_user_id = any(v_all_linked_app_user_ids)
           and rl.recruiter_id is distinct from v_recruiter_id
         order by rl.app_user_id, rl.recruiter_id, rl.valid_from desc, rl.created_at desc
      ) hl;
  end if;

  v_recruitment_kpi_json := pg_catalog.jsonb_build_object(
    'recruiter_id', v_recruiter_id,
    'has_recruiter_profile', v_has_recruiter,
    'hired_confirmed_count', coalesce(v_hired_confirmed, 0),
    'hired_direct_count', coalesce(v_hired_direct, 0),
    'hired_ctv_count', coalesce(v_hired_ctv, 0),
    'proxy_entered_by_others_count', coalesce(v_proxy_by_others, 0),
    'entered_for_others_count', coalesce(v_entered_for_others, 0),
    'pending_transfer_count', coalesce(v_pending_transfer, 0),
    'by_project', coalesce(v_kpi_by_project, '[]'::jsonb),
    'by_team_snapshot', coalesce(v_kpi_by_team, '[]'::jsonb),
    'historical_account_recruiter_links', coalesce(v_hist_recruiter_links, '[]'::jsonb)
  );

  -- Attendance (strictly read-only)
  if v_target_app_user_id is not null then
    select coalesce(
             (
               select b.display_name
                 from public.attendance_branch_assignments ba
                 join public.attendance_branches b
                   on b.branch_id = ba.branch_id
                where ba.app_user_id = v_target_app_user_id
                  and ba.revoked_at is null
                  and ba.valid_from <= v_as_of
                  and (ba.valid_to is null or v_as_of < ba.valid_to)
                order by ba.valid_from desc, ba.created_at desc, ba.assignment_id desc
                limit 1
             ),
             'Trụ sở chính (HQ)'
           )
      into v_branch_name;

    select coalesce(
             (
               select sp.display_name
                 from public.attendance_slot_policy_assignments pa
                 join public.attendance_slot_policy_profiles sp
                   on sp.profile_id = pa.profile_id
                where pa.app_user_id = v_target_app_user_id
                  and not pa.superseded_same_day
                  and pa.revoked_at is null
                  and pa.valid_from <= v_as_of
                  and (pa.valid_to is null or v_as_of < pa.valid_to)
                order by pa.valid_from desc, pa.assigned_at desc, pa.assignment_id desc
                limit 1
             ),
             'Mặc định'
           )
      into v_slot_policy_name;

    select count(distinct c.business_date)::integer
      into v_checkin_days
      from public.attendance_checkins c
     where c.app_user_id = v_target_app_user_id
       and c.business_date >= v_from
       and c.business_date <= v_to;

    select count(*) filter (where ae.status = 'PENDING')::integer,
           count(*) filter (
             where ae.status = 'APPROVED'
               and ae.business_date >= v_from
               and ae.business_date <= v_to
           )::integer
      into v_pending_explanations, v_approved_explanations
      from public.attendance_explanations ae
     where ae.app_user_id = v_target_app_user_id;
  end if;

  v_attendance_json := pg_catalog.jsonb_build_object(
    'branch_name', v_branch_name,
    'slot_policy_name', v_slot_policy_name,
    'period_checkin_days_count', coalesce(v_checkin_days, 0),
    'pending_explanations_count', coalesce(v_pending_explanations, 0),
    'approved_explanations_count', coalesce(v_approved_explanations, 0),
    'deep_link', case when p_viewer_mode = 'ADMIN' then '/admin/attendance' else '/leave?tab=explanations' end
  );

  -- Work Reports (strictly read-only)
  if v_target_app_user_id is not null then
    select count(*) filter (
             where o.obligation_status = 'ACTIVE'
               and o.period_start_date <= v_to
               and o.period_end_date >= v_from
           )::integer,
           count(*) filter (
             where o.obligation_status = 'ACTIVE'
               and o.due_at < v_now
               and (o.reopened_until is null or o.reopened_until < v_now)
               and not exists (
                 select 1
                   from public.work_report_submissions ws
                  where ws.obligation_id = o.obligation_id
                    and ws.state in ('COMPLETED', 'PENDING_REVIEW', 'APPROVED')
               )
           )::integer
      into v_active_obligations, v_overdue_obligations
      from public.work_report_obligations o
     where o.assignee_app_user_id = v_target_app_user_id;

    select count(*)::integer
      into v_submitted_reports
      from public.work_report_submissions ws
     where ws.assignee_app_user_id = v_target_app_user_id
       and ws.state in ('COMPLETED', 'PENDING_REVIEW', 'APPROVED', 'REJECTED')
       and ws.first_submitted_at is not null
       and (ws.first_submitted_at at time zone 'Asia/Ho_Chi_Minh')::date >= v_from
       and (ws.first_submitted_at at time zone 'Asia/Ho_Chi_Minh')::date <= v_to;

    select count(*)::integer
      into v_active_delegations
      from public.work_report_delegations wd
     where (wd.delegate_app_user_id = v_target_app_user_id or wd.grantor_user_id = v_target_app_user_id)
       and wd.state = 'ACTIVE'
       and wd.is_current = true
       and wd.effective_from <= v_now
       and wd.effective_to >= v_now;
  end if;

  v_work_reports_json := pg_catalog.jsonb_build_object(
    'active_obligations_count', coalesce(v_active_obligations, 0),
    'overdue_obligations_count', coalesce(v_overdue_obligations, 0),
    'submitted_in_period_count', coalesce(v_submitted_reports, 0),
    'active_delegations_count', coalesce(v_active_delegations, 0),
    'deep_link', '/work-reports/my-reports'
  );

  -- Approval Responsibilities (read-only list of active duties with exact deep-link paths)
  if v_has_target_user
     and v_target_user.enabled
     and not public.direct_entry_authz__internal_is_external_account(v_target_user.app_user_id) then
    begin
      v_leave_auth := public.leave_management__internal_resolve_authority(
        v_target_user.auth_subject,
        v_target_user.app_user_id
      );
    exception when insufficient_privilege then
      v_leave_auth := null;
    end;

    if coalesce((v_leave_auth->>'can_approve_requests')::boolean, false) then
      v_approval_duties := v_approval_duties || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'code', 'LEAVE_AND_EXPLANATION_APPROVER',
          'label', 'Duyệt đơn nghỉ phép & giải trình chấm công',
          'scope_summary', case
            when coalesce((v_leave_auth->>'is_full_admin')::boolean, false) or coalesce((v_leave_auth->>'is_bod')::boolean, false)
              then 'Toàn công ty (Admin/BoD)'
            when coalesce((v_leave_auth->>'is_department_approver')::boolean, false)
              then 'Trưởng bộ phận'
            when coalesce((v_leave_auth->>'is_team_leader')::boolean, false)
              then 'Trưởng nhóm (Team Leader)'
            else 'Đơn chờ duyệt được chỉ định'
          end,
          'deep_link', '/leave?tab=approvals'
        )
      );
    end if;

    v_is_full_admin := (
      public.direct_entry_authz__internal_has_paired_capability(v_target_user.app_user_id, 'entry_admin', 'ALL', null)
      and public.direct_entry_authz__internal_has_paired_capability(v_target_user.app_user_id, 'recruiter_master_manage', 'ALL', null)
      and public.direct_entry_authz__internal_has_paired_capability(v_target_user.app_user_id, 'team_master_manage', 'ALL', null)
    );

    v_can_review_changes := (
      v_is_full_admin
      or v_has_effective_pm
      or public.direct_entry_authz__internal_has_paired_capability(v_target_user.app_user_id, 'change_review', 'ALL', null)
      or exists (
        select 1
          from public.teams t
         where t.active
           and t.code <> '__system_vendor__'
           and public.direct_entry_authz__internal_has_paired_capability(
             v_target_user.app_user_id, 'change_review', 'CONTEXT_TEAM', t.team_id::text
           )
      )
    );

    if v_can_review_changes then
      v_approval_duties := v_approval_duties || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'code', 'CHANGE_REQUEST_REVIEWER',
          'label', 'Duyệt yêu cầu thay đổi hồ sơ NLĐ',
          'scope_summary', case
            when v_is_full_admin or public.direct_entry_authz__internal_has_paired_capability(v_target_user.app_user_id, 'change_review', 'ALL', null)
              then 'Toàn hệ thống'
            when v_has_effective_pm
              then 'Dự án phụ trách (PM)'
            else 'Phạm vi nhóm (Team)'
          end,
          'deep_link', '/direct-entry/change-requests'
        )
      );
    end if;

    v_can_review_holds := (
      v_is_full_admin
      or public.direct_entry_authz__internal_has_paired_capability(v_target_user.app_user_id, 'entry_admin', 'ALL', null)
      or public.direct_entry_authz__internal_has_paired_capability(v_target_user.app_user_id, 'entry_privileged_edit', 'ALL', null)
      or public.direct_entry_authz__internal_has_paired_capability(v_target_user.app_user_id, 'change_review', 'ALL', null)
    );

    if v_can_review_holds then
      v_approval_duties := v_approval_duties || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'code', 'WORKER_REVIEW_HOLD_REVIEWER',
          'label', 'Xử lý hồ sơ NLĐ chờ duyệt định danh / trùng CCCD',
          'scope_summary', 'Toàn hệ thống',
          'deep_link', '/direct-entry'
        )
      );
    end if;

    if v_has_effective_pa then
      v_approval_duties := v_approval_duties || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'code', 'SALARY_ADVANCE_PROJECT_ACCOUNTANT',
          'label', 'Kế toán dự án duyệt ứng lương & quyết toán',
          'scope_summary', 'Dự án được phân công (Phòng Kế toán)',
          'deep_link', '/salary-advances'
        )
      );
    end if;

    v_can_review_work_reports := (
      v_is_full_admin
      or public.direct_entry_authz__internal_has_paired_capability(v_target_user.app_user_id, 'report_review', 'ALL', null)
      or exists (
        select 1
          from public.teams t
         where t.active
           and t.code <> '__system_vendor__'
           and public.direct_entry_authz__internal_has_paired_capability(
             v_target_user.app_user_id, 'report_review', 'CONTEXT_TEAM', t.team_id::text
           )
      )
      or exists (
        select 1
          from public.work_report_delegations wd
         where wd.delegate_app_user_id = v_target_user.app_user_id
           and wd.capability = 'report_review'
           and wd.state = 'ACTIVE'
           and wd.is_current = true
           and wd.effective_from <= v_now
           and wd.effective_to >= v_now
      )
    );

    if v_can_review_work_reports then
      v_approval_duties := v_approval_duties || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'code', 'WORK_REPORT_REVIEWER_OR_DELEGATE',
          'label', 'Duyệt báo cáo công việc (hoặc được ủy quyền duyệt)',
          'scope_summary', case
            when v_is_full_admin or public.direct_entry_authz__internal_has_paired_capability(v_target_user.app_user_id, 'report_review', 'ALL', null)
              then 'Toàn hệ thống'
            else 'Phạm vi nhóm / Ủy quyền'
          end,
          'deep_link', '/work-reports/reviews'
        )
      );
    end if;
  end if;

  -- Audit History (latest 30 org audit events for person_id; plus for ADMIN, latest 15 account revisions)
  if v_has_person then
    with org_audits as (
      select 'ORG_AUDIT'::text as source,
             ae.audit_event_id as event_id,
             ae.action,
             ae.reason,
             ae.actor_user_id as actor_app_user_id,
             actor_u.display_name as actor_display_name,
             null::uuid as target_app_user_id,
             null::integer as version,
             ae.before_snapshot,
             ae.after_snapshot,
             ae.created_at
        from public.organization_department_audit_events ae
        left join public.direct_entry_app_users actor_u
          on actor_u.app_user_id = ae.actor_user_id
       where ae.target_person_id = p_person_id
       order by ae.created_at desc, ae.audit_event_id desc
       limit 30
    ),
    account_revs as (
      select 'ACCOUNT_REVISION'::text as source,
             rev.revision_id as event_id,
             rev.action,
             rr.reason_text as reason,
             rev.actor_user_id as actor_app_user_id,
             actor_u.display_name as actor_display_name,
             rev.app_user_id as target_app_user_id,
             rev.version,
             rev.before_snapshot,
             rev.after_snapshot,
             rev.created_at
        from public.direct_entry_app_user_revisions rev
        left join public.direct_entry_restricted_reasons rr
          on rr.reason_id = rev.reason_id
        left join public.direct_entry_app_users actor_u
          on actor_u.app_user_id = rev.actor_user_id
       where p_viewer_mode = 'ADMIN'
         and pg_catalog.cardinality(v_all_linked_app_user_ids) > 0
         and rev.app_user_id = any(v_all_linked_app_user_ids)
       order by rev.created_at desc, rev.version desc, rev.revision_id desc
       limit 15
    ),
    combined_audit as (
      select * from org_audits
      union all
      select * from account_revs
    )
    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'source', ca.source,
                 'event_id', ca.event_id,
                 'action', ca.action,
                 'reason', ca.reason,
                 'actor_app_user_id', ca.actor_app_user_id,
                 'actor_display_name', ca.actor_display_name,
                 'target_app_user_id', ca.target_app_user_id,
                 'version', ca.version,
                 'before_snapshot', ca.before_snapshot,
                 'after_snapshot', ca.after_snapshot,
                 'created_at', public.org_department__internal_iso_utc(ca.created_at)
               )
               order by ca.created_at desc, ca.event_id desc
             ),
             '[]'::jsonb
           )
      into v_audit_history
      from combined_audit ca;
  end if;

  return pg_catalog.jsonb_build_object(
    'profile_state', v_profile_state,
    'viewer_mode', p_viewer_mode,
    'can_edit_fields', p_can_edit_fields,
    'guidance', v_guidance,
    'period', pg_catalog.jsonb_build_object(
      'from_date', v_from::text,
      'to_date', v_to::text,
      'as_of_date', v_as_of::text
    ),
    'person', v_person_json,
    'employment_dates', v_employment_dates_json,
    'account', v_account_json,
    'account_link_history', coalesce(v_account_link_history, '[]'::jsonb),
    'organization_and_projects', pg_catalog.jsonb_build_object(
      'active_department', v_active_dept_json,
      'department_history', coalesce(v_dept_history, '[]'::jsonb),
      'department_head_assignments', coalesce(v_dept_head_assignments, '[]'::jsonb),
      'recruiter', v_recruiter_json,
      'team_leader_assignments', coalesce(v_tl_assignments, '[]'::jsonb),
      'project_manager_assignments', coalesce(v_pm_assignments, '[]'::jsonb),
      'project_accountant_assignments', coalesce(v_pa_assignments, '[]'::jsonb),
      'business_roles', pg_catalog.to_jsonb(v_business_roles),
      'app_authz_groups', coalesce(v_app_authz_groups, '[]'::jsonb)
    ),
    'recruitment_kpi', v_recruitment_kpi_json,
    'attendance_leave_work', pg_catalog.jsonb_build_object(
      'leave', v_leave_json,
      'attendance', v_attendance_json,
      'work_reports', v_work_reports_json,
      'approval_responsibilities', coalesce(v_approval_duties, '[]'::jsonb)
    ),
    'audit_history', coalesce(v_audit_history, '[]'::jsonb)
  );
end;
$function$;

revoke all on function public.hrp_profile__internal_build_unified(uuid, uuid, text, boolean, date, date, date)
  from public, anon, authenticated, service_role;

create or replace function public.bi_home_get_summary_v1(
  p_auth_subject uuid,
  p_app_user_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today_vn date := (v_now at time zone 'Asia/Ho_Chi_Minh')::date;
  v_auth_date date := public.direct_entry_authorization_date();
  v_week_start date := pg_catalog.date_trunc('week', v_today_vn::timestamp)::date;
  v_month_start date := pg_catalog.date_trunc('month', v_today_vn::timestamp)::date;
  v_year integer := pg_catalog.date_part('year', v_today_vn)::integer;
  v_sla_cutoff timestamptz := v_now - interval '10 minutes';

  -- Actor identity
  v_user public.direct_entry_app_users%rowtype;
  v_person public.organization_persons%rowtype;
  v_has_person boolean := false;
  v_person_id uuid := null;
  v_employee_code text := null;
  v_recruiter_id uuid := null;
  v_recruiter_display_name text := null;
  v_actor_person_name text := null;
  v_actor_display_name text := null;
  v_link_count integer := 0;
  v_candidate_recruiter_id uuid := null;

  -- Grants & capabilities
  v_grants jsonb := '[]'::jsonb;
  v_is_full_admin boolean := false;
  v_is_bod boolean := false;
  v_has_all_reporting boolean := false;
  v_has_team_reporting boolean := false;
  v_has_own_reporting boolean := false;
  v_reporting_audience text := null;
  v_has_recruitment_reporting_scope boolean := false;
  v_team_ids uuid[] := array[]::uuid[];
  v_tl_team_id uuid := null;
  v_managed_project_ids text[] := array[]::text[];
  v_is_project_manager boolean := false;
  v_can_direct_entry boolean := false;
  v_allowed_worker_tabs jsonb := '[]'::jsonb;

  -- CRM access
  v_crm_access jsonb := '{}'::jsonb;
  v_can_operate_crm boolean := false;
  v_can_manage_crm boolean := false;
  v_can_resolve_crm_disputes boolean := false;
  v_can_admin_crm boolean := false;
  v_can_view_crm_bod boolean := false;

  -- Leave / Work report / Attendance
  v_leave_auth jsonb := '{}'::jsonb;
  v_can_access_leave boolean := false;
  v_can_approve_leave boolean := false;
  v_can_view_leave_admin boolean := false;
  v_can_review_work_reports boolean := false;
  v_has_work_report_obligations boolean := false;
  v_att_scope_kind text := null;
  v_att_scope_team_ids uuid[] := array[]::uuid[];
  v_att_scope_dept_ids uuid[] := array[]::uuid[];
  v_can_view_attendance_report boolean := false;

  -- Finance & Salary advance
  v_vfin_auth jsonb := '{}'::jsonb;
  v_can_view_vfin boolean := false;
  v_can_record_vfin boolean := false;
  v_can_reconcile_vfin boolean := false;
  v_can_view_shared_advance boolean := false;
  v_vfin_vis_scope text := null;
  v_sa_auth jsonb := '{}'::jsonb;
  v_is_project_accountant boolean := false;
  v_is_sa_supervisory boolean := false;
  v_accountant_project_ids text[] := array[]::text[];

  -- Card enable flags
  v_can_view_manager_people boolean := false;
  v_can_view_partner_finance boolean := false;
  v_can_view_bod_0pii boolean := false;
  v_can_view_admin boolean := false;

  -- Card statuses
  v_status_profile text := 'ok';
  v_status_crm_operate text := 'disabled';
  v_status_crm_manage text := 'disabled';
  v_status_recruit_ops text := 'disabled';
  v_status_manager_people text := 'disabled';
  v_status_attendance_self text := 'ok';
  v_status_partner_finance text := 'disabled';
  v_status_admin text := 'disabled';
  v_status_bod_0pii text := 'disabled';

  -- Card payloads
  v_profile_banner jsonb := null;
  v_card_crm_operate jsonb := null;
  v_card_crm_manage jsonb := null;
  v_card_recruit_ops jsonb := null;
  v_card_manager_people jsonb := null;
  v_card_attendance_self jsonb := null;
  v_card_partner_finance jsonb := null;
  v_card_admin jsonb := null;
  v_card_bod_0pii jsonb := null;
begin
  -- ---------------------------------------------------------------------------
  -- 1. Strict Actor Gate (fail closed with PT403)
  -- ---------------------------------------------------------------------------
  if p_auth_subject is null or p_app_user_id is null then
    raise exception 'BI_HOME_FORBIDDEN' using errcode = 'PT403';
  end if;

  select u.*
    into v_user
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id
     and u.auth_subject = p_auth_subject;

  if not found
     or not coalesce(v_user.enabled, false)
     or not coalesce(v_user.authz_managed, false)
     or exists (select 1 from public.partner_accounts pa where pa.app_user_id = p_app_user_id)
     or exists (select 1 from public.worker_accounts wa where wa.app_user_id = p_app_user_id)
     or public.direct_entry_authz__internal_is_external_account(p_app_user_id) then
    raise exception 'BI_HOME_FORBIDDEN' using errcode = 'PT403';
  end if;

  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  -- ---------------------------------------------------------------------------
  -- 2. Resolve Actor Identity, Person, Recruiter & Capabilities
  -- ---------------------------------------------------------------------------
  select l.person_id
    into v_person_id
    from public.organization_account_person_links l
   where l.app_user_id = p_app_user_id
     and l.ended_at is null
     and l.started_at <= v_now
   order by l.started_at desc, l.link_id desc
   limit 1;

  if v_person_id is not null then
    select p.*
      into v_person
      from public.organization_persons p
     where p.person_id = v_person_id;
    if found then
      v_has_person := true;
      v_employee_code := v_person.employee_code;
    end if;
  end if;

  v_grants := public.direct_entry_authz__internal_resolve_effective_grants(p_app_user_id);

  v_is_full_admin := (
    public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_admin', 'ALL', null)
    and public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'recruiter_master_manage', 'ALL', null)
    and public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'team_master_manage', 'ALL', null)
  );

  v_is_bod := (
    public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_privileged_edit', 'ALL', null)
    or (
      public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'report_analytics_view', 'ALL', null)
      and public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'report_view', 'ALL', null)
    )
  );

  -- Active single verified recruiter link
  select count(*)::integer, (pg_catalog.array_agg(l.recruiter_id order by l.link_id))[1]
    into v_link_count, v_candidate_recruiter_id
    from public.direct_entry_app_user_recruiter_links l
   where l.app_user_id = p_app_user_id
     and l.verified = true
     and l.is_current = true;

  if v_link_count = 1
     and not exists (
       select 1
         from public.direct_entry_app_user_recruiter_links l2
         join public.direct_entry_app_users u2
           on u2.app_user_id = l2.app_user_id
          and u2.enabled = true
        where l2.recruiter_id = v_candidate_recruiter_id
          and l2.app_user_id <> p_app_user_id
          and l2.verified = true
          and l2.is_current = true
          and not l2.suspended_by_account_disable
     ) then
    select l.recruiter_id
      into v_recruiter_id
      from public.direct_entry_app_user_recruiter_links l
      join public.recruiters r
        on r.recruiter_id = l.recruiter_id
       and r.active = true
     where l.app_user_id = p_app_user_id
       and l.verified = true
       and l.is_current = true
       and not l.suspended_by_account_disable
       and l.valid_from <= v_auth_date
       and (l.valid_to is null or (l.valid_to > l.valid_from and v_auth_date < l.valid_to))
     limit 1;
  end if;

  select nullif(pg_catalog.btrim(r.display_name), '')
    into v_recruiter_display_name
    from public.direct_entry_app_user_recruiter_links l
    join public.recruiters r
      on r.recruiter_id = l.recruiter_id
     and r.active = true
   where l.app_user_id = p_app_user_id
     and l.verified = true
     and l.is_current = true
     and not l.suspended_by_account_disable
   order by (case when l.recruiter_id = v_recruiter_id then 0 else 1 end), l.valid_from desc, l.link_id desc
   limit 1;

  v_actor_person_name := case when v_has_person then nullif(pg_catalog.btrim(v_person.full_name), '') else null end;
  v_actor_display_name := coalesce(
    case
      when v_actor_person_name is not null
           and v_actor_person_name !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
           and v_actor_person_name !~ pg_catalog.chr(64)
           and (v_actor_person_name ~ '\s' or v_actor_person_name !~* '^[a-z0-9._-]+$')
        then v_actor_person_name
      else null
    end,
    case
      when v_recruiter_display_name is not null
           and v_recruiter_display_name !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
           and v_recruiter_display_name !~ pg_catalog.chr(64)
           and (v_recruiter_display_name ~ '\s' or v_recruiter_display_name !~* '^[a-z0-9._-]+$')
        then v_recruiter_display_name
      else null
    end,
    v_actor_person_name,
    v_recruiter_display_name,
    nullif(pg_catalog.btrim(v_user.display_name), '')
  );

  -- Team Leader & Team scopes
  begin
    v_tl_team_id := public.direct_entry_assert_team_leader_current_team(p_auth_subject, p_app_user_id, null);
  exception when others then
    v_tl_team_id := null;
  end;

  select coalesce(pg_catalog.array_agg(distinct tm_id order by tm_id), array[]::uuid[])
    into v_team_ids
    from (
      select v_tl_team_id as tm_id where v_tl_team_id is not null
      union
      select t.team_id as tm_id
        from pg_catalog.jsonb_to_recordset(v_grants) as g(capability text, scope_kind text, scope_id text)
        join public.teams t
          on t.team_id::text = g.scope_id
         and t.active = true
         and t.code <> '__system_vendor__'
       where g.capability in ('entry_team', 'report_analytics_view')
         and g.scope_kind = 'CONTEXT_TEAM'
         and g.scope_id is not null
         and pg_catalog.btrim(g.scope_id) <> ''
    ) sub;

  -- Salary advance authority (resolves PM projects, PA projects, supervisory)
  v_sa_auth := public.salary_advance__internal_resolve_authority(p_auth_subject, p_app_user_id);
  v_is_project_manager := coalesce((v_sa_auth->>'is_project_manager')::boolean, false);
  v_is_project_accountant := coalesce((v_sa_auth->>'is_project_accountant')::boolean, false);
  v_is_sa_supervisory := coalesce((v_sa_auth->>'is_supervisory_viewer')::boolean, false);
  v_managed_project_ids := array(
    select pg_catalog.jsonb_array_elements_text(coalesce(v_sa_auth->'managed_project_ids', '[]'::jsonb))
  );
  v_accountant_project_ids := array(
    select pg_catalog.jsonb_array_elements_text(coalesce(v_sa_auth->'accountant_project_ids', '[]'::jsonb))
  );

  -- Direct Entry / Recruitment reporting scope
  v_can_direct_entry := exists (
    select 1
      from pg_catalog.jsonb_to_recordset(v_grants) as g(capability text, scope_kind text, scope_id text)
     where (g.capability = 'entry_own' and g.scope_kind in ('OWN', 'ALL') and g.scope_id is null)
        or (g.capability = 'entry_team' and g.scope_kind in ('CONTEXT_TEAM', 'ALL'))
        or (g.capability = 'entry_admin' and g.scope_kind = 'ALL' and g.scope_id is null)
  );

  v_has_all_reporting :=
    public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_admin', 'ALL', null)
    or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'report_analytics_view', 'ALL', null);
  v_has_team_reporting := coalesce(pg_catalog.cardinality(v_team_ids), 0) > 0;
  v_has_own_reporting := (
    v_is_project_manager
    or (
      v_recruiter_id is not null
      and (
        public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_own', 'OWN', null)
        or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'report_analytics_view', 'OWN', null)
      )
    )
  );

  if v_has_all_reporting then
    v_reporting_audience := 'all';
    v_has_recruitment_reporting_scope := true;
  elsif v_has_team_reporting then
    v_reporting_audience := 'team';
    v_has_recruitment_reporting_scope := true;
  elsif v_has_own_reporting then
    v_reporting_audience := 'own';
    v_has_recruitment_reporting_scope := true;
  else
    v_reporting_audience := null;
    v_has_recruitment_reporting_scope := false;
  end if;

  select coalesce(pg_catalog.jsonb_agg(t.tab_id order by t.ord), '[]'::jsonb)
    into v_allowed_worker_tabs
    from (
      select 'uploader'::text as tab_id, 1 as ord
       where public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'submission_create', 'OWN', null)
          or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'submission_create', 'ALL', null)
          or v_is_project_manager
      union all
      select 'recruited'::text as tab_id, 2 as ord
       where v_recruiter_id is not null
      union all
      select 'managed'::text as tab_id, 3 as ord
       where v_is_project_manager
      union all
      select 'team'::text as tab_id, 4 as ord
       where v_tl_team_id is not null
      union all
      select 'all'::text as tab_id, 5 as ord
       where public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_admin', 'ALL', null)
          or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'change_review', 'ALL', null)
    ) t;

  -- CRM access
  v_crm_access := public.crm_resolve_actor_access(p_auth_subject, p_app_user_id);
  v_can_operate_crm := v_is_full_admin or coalesce((v_crm_access->>'can_operate_leads')::boolean, false);
  v_can_manage_crm := v_is_full_admin or coalesce((v_crm_access->>'can_manage_crm')::boolean, false);
  v_can_resolve_crm_disputes := v_can_manage_crm or coalesce((v_crm_access->>'can_resolve_disputes')::boolean, false);
  v_can_admin_crm := coalesce((v_crm_access->>'can_admin_crm')::boolean, false);
  v_can_view_crm_bod := v_is_full_admin or coalesce((v_crm_access->>'can_view_bod_analytics')::boolean, false);

  -- Leave & Work Report & Attendance scope
  v_leave_auth := public.leave_management__internal_resolve_authority(p_auth_subject, p_app_user_id);
  v_can_access_leave := coalesce((v_leave_auth->>'can_submit_request')::boolean, false)
    or coalesce((v_leave_auth->>'can_approve_requests')::boolean, false)
    or coalesce((v_leave_auth->>'can_manage_config')::boolean, false)
    or coalesce((v_leave_auth->>'can_view_monthly_report')::boolean, false);
  v_can_approve_leave := coalesce((v_leave_auth->>'can_approve_requests')::boolean, false);
  v_can_view_leave_admin := v_is_full_admin
    or coalesce((v_leave_auth->>'can_manage_config')::boolean, false)
    or coalesce((v_leave_auth->>'can_view_monthly_report')::boolean, false);

  v_can_review_work_reports := v_is_full_admin
    or public.work_report__internal_has_any_capability_authority(p_app_user_id, 'report_review', v_now);

  select exists (
    select 1
      from public.work_report_obligations o
     where o.assignee_app_user_id = p_app_user_id
       and o.obligation_status = 'ACTIVE'
  ) into v_has_work_report_obligations;

  begin
    select s.scope_kind, s.team_ids, s.department_ids
      into v_att_scope_kind, v_att_scope_team_ids, v_att_scope_dept_ids
      from public.attendance__internal_resolve_report_scope_v2(p_auth_subject, p_app_user_id) s;
    v_can_view_attendance_report := true;
  exception when others then
    v_att_scope_kind := null;
    v_att_scope_team_ids := array[]::uuid[];
    v_att_scope_dept_ids := array[]::uuid[];
    v_can_view_attendance_report := false;
  end;

  -- Vendor Finance access
  begin
    v_vfin_auth := public.vendor_finance__internal_resolve_authority(p_auth_subject, p_app_user_id);
    v_can_view_vfin := coalesce((v_vfin_auth->>'can_view')::boolean, false);
    v_can_record_vfin := coalesce((v_vfin_auth->>'can_record')::boolean, false);
    v_can_reconcile_vfin := coalesce((v_vfin_auth->>'can_reconcile')::boolean, false);
    v_can_view_shared_advance := coalesce((v_vfin_auth->>'can_view_shared_advance')::boolean, false);
    v_vfin_vis_scope := v_vfin_auth->>'visibility_scope';
  exception when others then
    v_can_view_vfin := false;
    v_can_record_vfin := false;
    v_can_reconcile_vfin := false;
    v_can_view_shared_advance := false;
    v_vfin_vis_scope := null;
  end;

  -- Composite card enable predicates
  v_can_view_manager_people := (
    v_can_approve_leave
    or v_can_review_work_reports
    or v_can_view_attendance_report
    or v_can_view_leave_admin
  );
  v_can_view_partner_finance := (v_can_view_vfin or v_is_project_accountant);
  v_can_view_bod_0pii := (v_is_full_admin or v_is_bod or v_has_all_reporting or v_can_view_crm_bod);
  v_can_view_admin := v_is_full_admin;

  -- ---------------------------------------------------------------------------
  -- 3. Card 0: profile_banner (always evaluated, read-only /profile check)
  -- ---------------------------------------------------------------------------
  begin
    declare
      v_lp public.leave_employee_profiles%rowtype;
      v_has_lp boolean := false;
      v_missing text[] := array[]::text[];
    begin
      select lp.*
        into v_lp
        from public.leave_employee_profiles lp
       where lp.app_user_id = p_app_user_id;
      v_has_lp := found;

      if v_has_person then
        if v_person.phone is null then v_missing := pg_catalog.array_append(v_missing, 'phone'); end if;
        if v_person.contact_email is null then v_missing := pg_catalog.array_append(v_missing, 'contact_email'); end if;
        if v_person.address is null then v_missing := pg_catalog.array_append(v_missing, 'address'); end if;
        if v_person.job_title is null then v_missing := pg_catalog.array_append(v_missing, 'job_title'); end if;
        if v_person.joined_on is null then v_missing := pg_catalog.array_append(v_missing, 'joined_on'); end if;
        if not v_has_lp or v_lp.work_start_date is null then
          v_missing := pg_catalog.array_append(v_missing, 'leave_work_start_date');
        end if;
        if not v_has_lp or v_lp.official_effective_date is null then
          v_missing := pg_catalog.array_append(v_missing, 'leave_official_effective_date');
        end if;
      else
        v_missing := array['person_link', 'phone', 'contact_email', 'address', 'job_title', 'joined_on']::text[];
      end if;

      v_profile_banner := pg_catalog.jsonb_build_object(
        'profile_state', case when v_has_person then 'LINKED' else 'UNLINKED_ACCOUNT' end,
        'read_only', true,
        'href', '/profile',
        'missing_fields', pg_catalog.to_jsonb(v_missing),
        'missing_count', coalesce(pg_catalog.array_length(v_missing, 1), 0),
        'is_complete', (v_has_person and coalesce(pg_catalog.array_length(v_missing, 1), 0) = 0),
        'person_id', case when v_has_person then v_person.person_id else null end,
        'employee_code', v_employee_code,
        'job_title', case when v_has_person then v_person.job_title else null end
      );
      v_status_profile := 'ok';
    end;
  exception when others then
    v_status_profile := 'degraded';
    v_profile_banner := null;
  end;

  -- ---------------------------------------------------------------------------
  -- 4. Card 1: card_crm_operate (MINE-only; ZERO common_pool_queued / UNASSIGNED)
  -- ---------------------------------------------------------------------------
  if v_can_operate_crm then
    begin
      declare
        v_crm_overdue integer := 0;
        v_crm_due_today integer := 0;
        v_crm_today_appts integer := 0;
        v_crm_sla_breached integer := 0;
        v_crm_total_active integer := 0;
        v_crm_mismatch_dispute_cnt integer := 0;
        v_crm_items jsonb := '[]'::jsonb;
        v_crm_inbox_items jsonb := '[]'::jsonb;
        v_pm_appts jsonb := '[]'::jsonb;
        v_crm_dispute_attention jsonb := '[]'::jsonb;
      begin
        select
          pg_catalog.count(*) filter (
            where c.stage <> 'PENDING_INTAKE'
              and c.next_action_due_at is not null
              and c.next_action_due_at < v_now
          )::integer,
          pg_catalog.count(*) filter (
            where c.stage <> 'PENDING_INTAKE'
              and c.next_action_due_at is not null
              and (c.next_action_due_at at time zone 'Asia/Ho_Chi_Minh')::date = v_today_vn
          )::integer,
          pg_catalog.count(*)::integer
          into v_crm_overdue, v_crm_due_today, v_crm_total_active
          from public.crm_care_cycles c
         where c.queue_state = 'ASSIGNED'
           and not c.archived_to_stop_care
           and c.assigned_app_user_id = p_app_user_id;

        select pg_catalog.count(*)::integer
          into v_crm_today_appts
          from public.crm_appointments a
          join public.crm_care_cycles c on c.care_cycle_id = a.care_cycle_id
         where c.queue_state = 'ASSIGNED'
           and not c.archived_to_stop_care
           and c.assigned_app_user_id = p_app_user_id
           and a.appointment_kind = 'INTERVIEW'
           and a.status = 'SCHEDULED'
           and a.scheduled_date_vn = v_today_vn;

        select pg_catalog.count(*)::integer
          into v_crm_sla_breached
          from public.crm_conversations cv
          join lateral (
            select c0.care_cycle_id, c0.queue_state, c0.assigned_app_user_id, c0.archived_to_stop_care
              from public.crm_care_cycles c0
             where c0.contact_id = cv.contact_id
               and (c0.queue_state in ('ASSIGNED', 'QUEUED') or c0.care_cycle_id = cv.care_cycle_id)
             order by (c0.queue_state in ('ASSIGNED', 'QUEUED')) desc,
                      (c0.care_cycle_id = cv.care_cycle_id) desc,
                      c0.created_at desc
             limit 1
          ) c on true
         where c.queue_state = 'ASSIGNED'
           and not coalesce(c.archived_to_stop_care, false)
           and c.assigned_app_user_id = p_app_user_id
           and cv.waiting_agent_reply_since is not null
           and cv.waiting_agent_reply_since <= v_sla_cutoff;

        select coalesce(
          pg_catalog.jsonb_agg(sub.item order by sub.has_inbound desc, sub.due_sort asc nulls last, sub.created_at desc),
          '[]'::jsonb
        )
          into v_crm_items
          from (
            select
              c.has_new_inbound_touch as has_inbound,
              c.next_action_due_at as due_sort,
              c.created_at,
              pg_catalog.jsonb_build_object(
                'care_cycle_id', c.care_cycle_id,
                'contact_id', c.contact_id,
                'full_name', ct.full_name,
                'primary_phone', (
                  select cp.phone_normalized
                    from public.crm_contact_phones cp
                   where cp.contact_id = ct.contact_id
                     and cp.active = true
                   order by cp.is_primary desc, cp.created_at asc
                   limit 1
                ),
                'stage', c.stage,
                'latest_source_channel', c.latest_source_channel,
                'assignment_origin', c.assignment_origin,
                'protection_kind', case
                  when c.assignment_origin = 'PRIORITY_OFFBOARDING_RECRUITER'
                       and c.priority_reclaim_due_at is not null
                       and c.priority_reclaim_due_at > v_now
                    then 'OFFBOARDING'
                  when c.assignment_origin = 'PRIORITY_WEB_PROJECT_PM'
                       and c.priority_reclaim_due_at is not null
                       and c.priority_reclaim_due_at > v_now
                    then 'WEB'
                  else null
                end,
                'protection_expires_at', case
                  when c.assignment_origin in ('PRIORITY_OFFBOARDING_RECRUITER', 'PRIORITY_WEB_PROJECT_PM')
                       and c.priority_reclaim_due_at is not null
                       and c.priority_reclaim_due_at > v_now
                    then public.crm__internal_iso_utc(c.priority_reclaim_due_at)
                  else null
                end,
                'stop_care_proposed', (c.stop_care_proposed_at is not null),
                'stop_care_proposed_at', public.crm__internal_iso_utc(c.stop_care_proposed_at),
                'last_contact_at', public.crm__internal_iso_utc(coalesce(c.last_attempt_at, c.last_meaningful_touch_at)),
                'next_action_due_at', public.crm__internal_iso_utc(c.next_action_due_at),
                'has_new_inbound_touch', c.has_new_inbound_touch,
                'target_project_id', c.target_project_id,
                'target_project_name', prj.display_name,
                'version', c.version
              ) as item
            from public.crm_care_cycles c
            join public.crm_contacts ct on ct.contact_id = c.contact_id
            left join public.direct_entry_projects prj on prj.project_id = c.target_project_id
           where c.queue_state = 'ASSIGNED'
             and not c.archived_to_stop_care
             and c.assigned_app_user_id = p_app_user_id
           order by c.has_new_inbound_touch desc,
                    (c.stage <> 'PENDING_INTAKE' and c.next_action_due_at is not null and c.next_action_due_at < v_now) desc,
                    c.next_action_due_at asc nulls last,
                    c.created_at desc
           limit 6
          ) sub;

        select coalesce(
          pg_catalog.jsonb_agg(sub.item order by sub.sla_breached desc, sub.unread_gt0 desc, sub.last_message_at desc nulls last),
          '[]'::jsonb
        )
          into v_crm_inbox_items
          from (
            select
              (cv.waiting_agent_reply_since is not null and cv.waiting_agent_reply_since <= v_sla_cutoff) as sla_breached,
              (cv.unread_count > 0) as unread_gt0,
              cv.last_message_at,
              pg_catalog.jsonb_build_object(
                'conversation_id', cv.conversation_id,
                'channel_kind', ca.channel_kind,
                'external_display_name', cv.external_display_name,
                'contact_full_name', ct.full_name,
                'primary_phone', (
                  select cp.phone_normalized
                    from public.crm_contact_phones cp
                   where cp.contact_id = ct.contact_id
                     and cp.active = true
                   order by cp.is_primary desc, cp.created_at asc
                   limit 1
                ),
                'sla_breached', (cv.waiting_agent_reply_since is not null and cv.waiting_agent_reply_since <= v_sla_cutoff),
                'unread_count', cv.unread_count,
                'waiting_agent_reply_since', public.crm__internal_iso_utc(cv.waiting_agent_reply_since),
                'last_message_preview', cv.last_message_preview,
                'last_message_at', public.crm__internal_iso_utc(cv.last_message_at),
                'care_cycle_id', c.care_cycle_id
              ) as item
            from public.crm_conversations cv
            join public.crm_channel_accounts ca on ca.channel_account_id = cv.channel_account_id
            join public.crm_contacts ct on ct.contact_id = cv.contact_id
            join lateral (
              select c0.care_cycle_id, c0.queue_state, c0.assigned_app_user_id, c0.archived_to_stop_care
                from public.crm_care_cycles c0
               where c0.contact_id = cv.contact_id
                 and (c0.queue_state in ('ASSIGNED', 'QUEUED') or c0.care_cycle_id = cv.care_cycle_id)
               order by (c0.queue_state in ('ASSIGNED', 'QUEUED')) desc,
                        (c0.care_cycle_id = cv.care_cycle_id) desc,
                        c0.created_at desc
               limit 1
            ) c on true
           where c.queue_state = 'ASSIGNED'
             and not coalesce(c.archived_to_stop_care, false)
             and c.assigned_app_user_id = p_app_user_id
           order by (cv.waiting_agent_reply_since is not null and cv.waiting_agent_reply_since <= v_sla_cutoff) desc,
                    (cv.unread_count > 0) desc,
                    cv.last_message_at desc nulls last,
                    cv.conversation_id desc
           limit 4
          ) sub;

        -- Advisor's own open attribution disputes + un-disputed intake mismatches (PENDING_RECONCILE)
        with advisor_attention as (
          select
            'OPEN_DISPUTE'::text as item_kind,
            case when d.qlda_response_status = 'DECLINED' then 0 else 1 end as prio,
            d.created_at as sort_ts,
            d.dispute_id,
            d.care_cycle_id,
            d.entry_id,
            wp.worker_code,
            e.employee_code,
            coalesce(nullif(pg_catalog.btrim(wp.display_name), ''), e.worker_details->>'display_name', e.employee_code) as full_name,
            coalesce(prj.display_name, e.project_id) as project_name,
            tprj.display_name as target_project_name,
            case
              when e.provider_type = 'vendor' then coalesce(vnd.display_name, rec.display_name, 'Đối tác cung ứng')
              else coalesce(rec.display_name, 'Nội bộ HRP')
            end as actual_recruiter_name,
            d.qlda_response_status,
            d.qlda_response_note,
            d.reason
          from public.crm_attribution_disputes d
          join public.direct_entries e on e.entry_id = d.entry_id
          left join public.worker_profiles wp
            on wp.worker_id = public.crm__internal_resolve_root_worker_id(e.worker_id)
          left join public.direct_entry_projects prj on prj.project_id = e.project_id
          left join public.crm_care_cycles c on c.care_cycle_id = d.care_cycle_id
          left join public.direct_entry_projects tprj on tprj.project_id = c.target_project_id
          left join public.recruiters rec on rec.recruiter_id = e.recruiter_id
          left join public.vendors vnd on vnd.vendor_id = e.vendor_id
         where d.status = 'OPEN'
           and d.claimant_app_user_id = p_app_user_id
          union all
          select
            'INTAKE_MISMATCH'::text as item_kind,
            2 as prio,
            cv.created_at as sort_ts,
            null::uuid as dispute_id,
            c.care_cycle_id,
            coalesce(cv.entry_id, cv.candidate_entry_id) as entry_id,
            coalesce(wp_e.worker_code, wp_c.worker_code) as worker_code,
            ce.employee_code,
            coalesce(nullif(pg_catalog.btrim(wp_e.display_name), ''), ct.full_name) as full_name,
            coalesce(cprj.display_name, ce.project_id) as project_name,
            coalesce(tprj.display_name, cv.target_project_id, c.target_project_id) as target_project_name,
            case
              when ce.entry_id is null then null
              when ce.provider_type = 'vendor' then coalesce(cvnd.display_name, crec.display_name, 'Đối tác cung ứng')
              else coalesce(crec.display_name, 'Nội bộ HRP')
            end as actual_recruiter_name,
            null::text as qlda_response_status,
            null::text as qlda_response_note,
            public.crm__internal_format_match_confidence_note_vi(cv.match_confidence_note) as reason
          from public.crm_conversions cv
          join public.crm_care_cycles c on c.care_cycle_id = cv.care_cycle_id
          join public.crm_contacts ct on ct.contact_id = c.contact_id
          left join public.worker_profiles wp_c
            on wp_c.worker_id = public.crm__internal_resolve_root_worker_id(coalesce(cv.worker_id, ct.worker_id))
          left join public.direct_entries ce on ce.entry_id = coalesce(cv.entry_id, cv.candidate_entry_id)
          left join public.worker_profiles wp_e
            on wp_e.worker_id = public.crm__internal_resolve_root_worker_id(ce.worker_id)
          left join public.direct_entry_projects cprj on cprj.project_id = ce.project_id
          left join public.direct_entry_projects tprj on tprj.project_id = coalesce(cv.target_project_id, c.target_project_id)
          left join public.recruiters crec on crec.recruiter_id = ce.recruiter_id
          left join public.vendors cvnd on cvnd.vendor_id = ce.vendor_id
         where cv.status = 'PENDING_RECONCILE'
           and c.queue_state = 'ASSIGNED'
           and not c.archived_to_stop_care
           and c.assigned_app_user_id = p_app_user_id
           and not exists (
             select 1
               from public.crm_attribution_disputes d2
              where d2.status = 'OPEN'
                and d2.claimant_app_user_id = p_app_user_id
                and (
                  d2.care_cycle_id = c.care_cycle_id
                  or (ce.entry_id is not null and d2.entry_id = ce.entry_id)
                )
           )
        )
        select
          pg_catalog.count(*)::integer,
          coalesce((
            select pg_catalog.jsonb_agg(sub.item order by sub.prio asc, sub.sort_ts desc)
              from (
                select
                  aa.prio,
                  aa.sort_ts,
                  pg_catalog.jsonb_build_object(
                    'item_kind', aa.item_kind,
                    'dispute_id', aa.dispute_id,
                    'care_cycle_id', aa.care_cycle_id,
                    'entry_id', aa.entry_id,
                    'worker_code', aa.worker_code,
                    'employee_code', aa.employee_code,
                    'full_name', aa.full_name,
                    'project_name', aa.project_name,
                    'target_project_name', aa.target_project_name,
                    'actual_recruiter_name', aa.actual_recruiter_name,
                    'qlda_response_status', aa.qlda_response_status,
                    'qlda_response_note', aa.qlda_response_note,
                    'reason', aa.reason,
                    'created_at', public.crm__internal_iso_utc(aa.sort_ts)
                  ) as item
                from advisor_attention aa
                order by aa.prio asc, aa.sort_ts desc
                limit 4
              ) sub
          ), '[]'::jsonb)
          into v_crm_mismatch_dispute_cnt, v_crm_dispute_attention
          from advisor_attention;

        if coalesce(pg_catalog.array_length(v_managed_project_ids, 1), 0) > 0 then
          select coalesce(
            pg_catalog.jsonb_agg(sub.item order by sub.scheduled_at asc, sub.appointment_id asc),
            '[]'::jsonb
          )
            into v_pm_appts
            from (
              select
                a.scheduled_at,
                a.appointment_id,
                pg_catalog.jsonb_build_object(
                  'appointment_id', a.appointment_id,
                  'care_cycle_id', a.care_cycle_id,
                  'contact_id', a.contact_id,
                  'full_name', ct.full_name,
                  'phone_normalized', coalesce(
                    a.handoff_phone_normalized,
                    (
                      select cp.phone_normalized
                        from public.crm_contact_phones cp
                       where cp.contact_id = ct.contact_id
                         and cp.active = true
                       order by cp.is_primary desc, cp.created_at asc
                       limit 1
                    )
                  ),
                  'worker_code', wp.worker_code,
                  'scheduled_at', public.crm__internal_iso_utc(a.scheduled_at),
                  'project_id', coalesce(a.target_project_id, c.target_project_id),
                  'project_name', prj.display_name,
                  'assigned_app_user_id', c.assigned_app_user_id,
                  'assigned_display_name', public.crm__internal_resolve_user_display_name(c.assigned_app_user_id),
                  'location_text', ip.display_name
                ) as item
              from public.crm_appointments a
              join public.crm_care_cycles c on c.care_cycle_id = a.care_cycle_id
              join public.crm_contacts ct on ct.contact_id = a.contact_id
              left join public.worker_profiles wp on wp.worker_id = ct.worker_id
              left join public.direct_entry_projects prj
                on prj.project_id = coalesce(a.target_project_id, c.target_project_id)
              left join public.industrial_parks ip
                on ip.industrial_park_id = coalesce(a.target_industrial_park_id, c.target_industrial_park_id)
             where c.queue_state <> 'CLOSED'
               and not c.archived_to_stop_care
               and a.appointment_kind = 'INTERVIEW'
               and a.status = 'SCHEDULED'
               and a.scheduled_date_vn between v_today_vn and (v_today_vn + 7)
               and coalesce(a.target_project_id, c.target_project_id) = any(v_managed_project_ids)
             order by a.scheduled_at asc, a.appointment_id asc
             limit 6
            ) sub;
        end if;

        v_card_crm_operate := pg_catalog.jsonb_build_object(
          'scope_mode', 'MINE',
          'overdue_count', coalesce(v_crm_overdue, 0),
          'due_today_count', coalesce(v_crm_due_today, 0),
          'today_appointments_count', coalesce(v_crm_today_appts, 0),
          'sla_breached_count', coalesce(v_crm_sla_breached, 0),
          'total_active_count', coalesce(v_crm_total_active, 0),
          'mismatch_or_dispute_count', coalesce(v_crm_mismatch_dispute_cnt, 0),
          'items', coalesce(v_crm_items, '[]'::jsonb),
          'inbox_items', coalesce(v_crm_inbox_items, '[]'::jsonb),
          'managed_project_appointments', coalesce(v_pm_appts, '[]'::jsonb),
          'dispute_attention_items', coalesce(v_crm_dispute_attention, '[]'::jsonb)
        );
        v_status_crm_operate := 'ok';
      end;
    exception when others then
      v_status_crm_operate := 'degraded';
      v_card_crm_operate := null;
    end;
  end if;

  -- ---------------------------------------------------------------------------
  -- 5. Card 2: card_crm_manage (when can_manage_crm OR can_resolve_crm_disputes)
  -- ---------------------------------------------------------------------------
  if v_can_manage_crm or v_can_resolve_crm_disputes then
    begin
      declare
        v_pool_queued integer := 0;
        v_vendor_queued integer := 0;
        v_stop_care_proposed integer := 0;
        v_pending_reconcile integer := 0;
        v_open_disputes integer := 0;
        v_inbox_needs_assign integer := 0;
        v_inbox_team_sla integer := 0;
        v_reconcile_items jsonb := '[]'::jsonb;
        v_open_dispute_items jsonb := '[]'::jsonb;
        v_unassigned_inbox jsonb := '[]'::jsonb;
      begin
        if v_can_manage_crm then
          select
            pg_catalog.count(*) filter (where c.queue_state = 'QUEUED' and not c.archived_to_stop_care)::integer,
            pg_catalog.count(*) filter (where c.queue_state = 'QUEUED' and not c.archived_to_stop_care and c.offboarding_origin_kind = 'VENDOR')::integer,
            pg_catalog.count(*) filter (where c.queue_state = 'ASSIGNED' and not c.archived_to_stop_care and c.stop_care_proposed_at is not null)::integer
            into v_pool_queued, v_vendor_queued, v_stop_care_proposed
            from public.crm_care_cycles c;

          with conv_base as (
            select
              cv.conversation_id,
              ca.channel_kind,
              cv.external_display_name,
              ct.full_name as contact_full_name,
              cv.waiting_agent_reply_since,
              cv.last_message_at,
              (
                cv.waiting_agent_reply_since is not null
                and cv.waiting_agent_reply_since <= v_sla_cutoff
                and coalesce(c.queue_state, 'OPEN') <> 'CLOSED'
              ) as sla_breached,
              (
                not coalesce(c.archived_to_stop_care, false)
                and not (c.care_cycle_id is not null and c.queue_state = 'ASSIGNED')
                and (c.queue_state = 'QUEUED' or cv.needs_human_attention = true)
              ) as is_needs_assignment,
              (
                (c.care_cycle_id is not null and c.queue_state = 'ASSIGNED' and not coalesce(c.archived_to_stop_care, false))
                or (
                  not coalesce(c.archived_to_stop_care, false)
                  and cv.handover_mode = 'HUMAN_TALKING'
                  and cv.human_active_until is not null
                  and cv.human_active_until > v_now
                )
              ) as is_human_active
            from public.crm_conversations cv
            join public.crm_channel_accounts ca on ca.channel_account_id = cv.channel_account_id
            join public.crm_contacts ct on ct.contact_id = cv.contact_id
            left join lateral (
              select c0.care_cycle_id, c0.queue_state, c0.archived_to_stop_care
                from public.crm_care_cycles c0
               where c0.contact_id = cv.contact_id
                 and (c0.queue_state in ('ASSIGNED', 'QUEUED') or c0.care_cycle_id = cv.care_cycle_id)
               order by (c0.queue_state in ('ASSIGNED', 'QUEUED')) desc,
                        (c0.care_cycle_id = cv.care_cycle_id) desc,
                        c0.created_at desc
               limit 1
            ) c on true
          )
          select
            pg_catalog.count(*) filter (where cb.is_needs_assignment)::integer,
            pg_catalog.count(*) filter (where cb.is_human_active and cb.sla_breached)::integer,
            coalesce((
              select pg_catalog.jsonb_agg(sub.item order by sub.sla_breached desc, sub.last_message_at desc nulls last)
                from (
                  select
                    cb2.sla_breached,
                    cb2.last_message_at,
                    pg_catalog.jsonb_build_object(
                      'conversation_id', cb2.conversation_id,
                      'channel_kind', cb2.channel_kind,
                      'external_display_name', cb2.external_display_name,
                      'contact_full_name', cb2.contact_full_name,
                      'sla_breached', cb2.sla_breached,
                      'waiting_agent_reply_since', public.crm__internal_iso_utc(cb2.waiting_agent_reply_since),
                      'last_message_at', public.crm__internal_iso_utc(cb2.last_message_at)
                    ) as item
                  from conv_base cb2
                 where cb2.is_needs_assignment or (cb2.is_human_active and cb2.sla_breached)
                 order by cb2.sla_breached desc, cb2.last_message_at desc nulls last, cb2.conversation_id desc
                 limit 4
                ) sub
            ), '[]'::jsonb)
            into v_inbox_needs_assign, v_inbox_team_sla, v_unassigned_inbox
            from conv_base cb;
        end if;

        select pg_catalog.count(*)::integer
          into v_pending_reconcile
          from public.crm_conversions cv
         where cv.status = 'PENDING_RECONCILE';

        select pg_catalog.count(*)::integer
          into v_open_disputes
          from public.crm_attribution_disputes d
         where d.status = 'OPEN';

        select coalesce(
          pg_catalog.jsonb_agg(sub.item order by sub.is_declined desc, sub.created_at desc),
          '[]'::jsonb
        )
          into v_open_dispute_items
          from (
            select
              (d.qlda_response_status = 'DECLINED') as is_declined,
              d.created_at,
              pg_catalog.jsonb_build_object(
                'dispute_id', d.dispute_id,
                'care_cycle_id', d.care_cycle_id,
                'entry_id', d.entry_id,
                'worker_code', wp.worker_code,
                'employee_code', e.employee_code,
                'full_name', coalesce(nullif(pg_catalog.btrim(wp.display_name), ''), e.worker_details->>'display_name', e.employee_code),
                'project_name', coalesce(prj.display_name, e.project_id),
                'claimant_display_name', public.crm__internal_resolve_user_display_name(d.claimant_app_user_id),
                'live_entry_recruiter_name', case
                  when e.provider_type = 'vendor' then coalesce(vnd.display_name, rec.display_name, 'Đối tác cung ứng')
                  else coalesce(rec.display_name, 'Nội bộ HRP')
                end,
                'qlda_response_status', d.qlda_response_status,
                'qlda_response_note', d.qlda_response_note,
                'reason', d.reason,
                'version', d.version,
                'created_at', public.crm__internal_iso_utc(d.created_at)
              ) as item
            from public.crm_attribution_disputes d
            join public.direct_entries e on e.entry_id = d.entry_id
            left join public.worker_profiles wp
              on wp.worker_id = public.crm__internal_resolve_root_worker_id(e.worker_id)
            left join public.direct_entry_projects prj on prj.project_id = e.project_id
            left join public.recruiters rec on rec.recruiter_id = e.recruiter_id
            left join public.vendors vnd on vnd.vendor_id = e.vendor_id
           where d.status = 'OPEN'
           order by (d.qlda_response_status = 'DECLINED') desc, d.created_at desc, d.dispute_id desc
           limit 4
          ) sub;

        select coalesce(
          pg_catalog.jsonb_agg(sub.item order by sub.created_at desc),
          '[]'::jsonb
        )
          into v_reconcile_items
          from (
            select
              cv.created_at,
              pg_catalog.jsonb_build_object(
                'conversion_id', cv.conversion_id,
                'care_cycle_id', cv.care_cycle_id,
                'full_name', ct.full_name,
                'worker_code', wp.worker_code,
                'target_project_id', cv.target_project_id,
                'target_project_name', prj.display_name,
                'match_tier', cv.match_tier,
                'created_at', public.crm__internal_iso_utc(cv.created_at)
              ) as item
            from public.crm_conversions cv
            join public.crm_care_cycles c on c.care_cycle_id = cv.care_cycle_id
            join public.crm_contacts ct on ct.contact_id = c.contact_id
            left join public.worker_profiles wp
              on wp.worker_id = public.crm__internal_resolve_root_worker_id(coalesce(cv.worker_id, ct.worker_id))
            left join public.direct_entry_projects prj on prj.project_id = cv.target_project_id
           where cv.status = 'PENDING_RECONCILE'
           order by cv.created_at desc, cv.conversion_id desc
           limit 4
          ) sub;

        v_card_crm_manage := pg_catalog.jsonb_build_object(
          'resolver_only_mode', (not v_can_manage_crm and v_can_resolve_crm_disputes),
          'common_pool_queued', coalesce(v_pool_queued, 0),
          'vendor_queued_available', coalesce(v_vendor_queued, 0),
          'stop_care_proposed_count', coalesce(v_stop_care_proposed, 0),
          'pending_reconcile_count', coalesce(v_pending_reconcile, 0),
          'open_disputes_count', coalesce(v_open_disputes, 0),
          'inbox_needs_assignment_count', coalesce(v_inbox_needs_assign, 0),
          'inbox_sla_breached_count', coalesce(v_inbox_team_sla, 0),
          'reconcile_items', coalesce(v_reconcile_items, '[]'::jsonb),
          'open_dispute_items', coalesce(v_open_dispute_items, '[]'::jsonb),
          'unassigned_inbox_items', coalesce(v_unassigned_inbox, '[]'::jsonb)
        );
        v_status_crm_manage := 'ok';
      end;
    exception when others then
      v_status_crm_manage := 'degraded';
      v_card_crm_manage := null;
    end;
  end if;

  -- ---------------------------------------------------------------------------
  -- 6. Card 3: card_recruit_ops (NVTD + QLDA recruitment & worker operations)
  -- ---------------------------------------------------------------------------
  if v_can_direct_entry or v_is_project_manager or v_recruiter_id is not null then
    begin
      declare
        v_hired_week integer := 0;
        v_hired_month integer := 0;
        v_pending_confirm integer := 0;
        v_cccd_review integer := 0;
        v_open_posts integer := 0;
        v_my_open_posts integer := 0;
        v_transfer_unread integer := 0;
        v_pending_items jsonb := '[]'::jsonb;
        v_qlda_sa jsonb := null;
        v_wa_anomalies jsonb := null;
        v_crm_handoffs jsonb := null;
      begin
        if v_recruiter_id is not null or v_can_direct_entry then
          select
            pg_catalog.count(*) filter (
              where e.intake_confirmation_status = 'CONFIRMED'
                and e.counts_for_recruitment_kpi = true
                and coalesce((e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, e.first_work_date) >= v_week_start
                and coalesce((e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, e.first_work_date) <= v_today_vn
            )::integer,
            pg_catalog.count(*) filter (
              where e.intake_confirmation_status = 'CONFIRMED'
                and e.counts_for_recruitment_kpi = true
                and coalesce((e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, e.first_work_date) >= v_month_start
                and coalesce((e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, e.first_work_date) <= v_today_vn
            )::integer,
            pg_catalog.count(*) filter (
              where e.intake_confirmation_status = 'PENDING'
                and e.loan_rejected_at is null
            )::integer
            into v_hired_week, v_hired_month, v_pending_confirm
            from public.direct_entries e
            join public.direct_entry_submissions s on s.submission_id = e.submission_id
           where s.state = 'SUBMITTED'
             and e.deleted_at is null
             and e.voided_at is null
             and (
               (v_recruiter_id is not null and e.recruiter_id = v_recruiter_id)
               or (v_recruiter_id is null and e.created_by_user_id = p_app_user_id)
               or (v_is_project_manager and e.project_id = any(v_managed_project_ids))
             );

          select pg_catalog.count(*)::integer
            into v_cccd_review
            from public.direct_entry_cccd_reconciliations r
            join public.direct_entries e on e.entry_id = r.entry_id
           where e.deleted_at is null
             and e.voided_at is null
             and r.status in ('MISMATCH', 'QR_UNREADABLE', 'PENDING')
             and (
               v_is_full_admin
               or e.created_by_user_id = p_app_user_id
               or (v_is_project_manager and e.project_id = any(v_managed_project_ids))
               or (v_tl_team_id is not null and e.team_id = v_tl_team_id)
             );
        end if;

        select
          pg_catalog.count(*) filter (where b.status = 'PUBLISHED')::integer,
          pg_catalog.count(*) filter (where b.status = 'PUBLISHED' and b.created_by_app_user_id = p_app_user_id)::integer
          into v_open_posts, v_my_open_posts
          from public.recruitment_project_briefs b;

        select pg_catalog.count(*)::integer
          into v_transfer_unread
          from public.worker_identity_transfer_notifications n
         where n.recipient_app_user_id = p_app_user_id
           and n.resolved_at is null
           and n.read_at is null
           and n.channel_state in ('IN_APP_READY', 'OUTBOX_PENDING', 'DELIVERED', 'FAILED');

        select coalesce(
          pg_catalog.jsonb_agg(sub.item order by sub.prio asc, sub.sort_ts desc),
          '[]'::jsonb
        )
          into v_pending_items
          from (
            (
              select
                0 as prio,
                n.created_at as sort_ts,
                pg_catalog.jsonb_build_object(
                  'entry_id', n.target_entry_id,
                  'employee_code', coalesce(te.employee_code, ''),
                  'worker_name', n.worker_display_name,
                  'project_id', n.target_project_id,
                  'project_name', prj.display_name,
                  'issue_kind', 'TRANSFER_NOTIFICATION',
                  'notification_id', n.notification_id,
                  'first_work_date', case when te.first_work_date is not null then te.first_work_date::text else null end
                ) as item
              from public.worker_identity_transfer_notifications n
              left join public.direct_entries te on te.entry_id = n.target_entry_id
              left join public.direct_entry_projects prj on prj.project_id = n.target_project_id
             where n.recipient_app_user_id = p_app_user_id
               and n.resolved_at is null
             order by (n.read_at is not null) asc, n.created_at desc
             limit 2
            )
            union all
            (
              select
                1 as prio,
                r.updated_at as sort_ts,
                pg_catalog.jsonb_build_object(
                  'entry_id', e.entry_id,
                  'employee_code', e.employee_code,
                  'worker_name', coalesce(nullif(pg_catalog.btrim(e.worker_details->>'display_name'), ''), e.employee_code),
                  'project_id', e.project_id,
                  'project_name', prj.display_name,
                  'issue_kind', case r.status
                    when 'MISMATCH' then 'CCCD_MISMATCH'
                    when 'QR_UNREADABLE' then 'CCCD_QR_UNREADABLE'
                    else 'CCCD_PENDING'
                  end,
                  'notification_id', null,
                  'first_work_date', e.first_work_date::text
                ) as item
              from public.direct_entry_cccd_reconciliations r
              join public.direct_entries e on e.entry_id = r.entry_id
              left join public.direct_entry_projects prj on prj.project_id = e.project_id
             where e.deleted_at is null
               and e.voided_at is null
               and r.status in ('MISMATCH', 'QR_UNREADABLE', 'PENDING')
               and (
                 v_is_full_admin
                 or e.created_by_user_id = p_app_user_id
                 or (v_is_project_manager and e.project_id = any(v_managed_project_ids))
                 or (v_tl_team_id is not null and e.team_id = v_tl_team_id)
               )
             order by (r.status = 'MISMATCH') desc, r.updated_at desc
             limit 2
            )
            union all
            (
              select
                2 as prio,
                e.created_at as sort_ts,
                pg_catalog.jsonb_build_object(
                  'entry_id', e.entry_id,
                  'employee_code', e.employee_code,
                  'worker_name', coalesce(nullif(pg_catalog.btrim(e.worker_details->>'display_name'), ''), e.employee_code),
                  'project_id', e.project_id,
                  'project_name', prj.display_name,
                  'issue_kind', 'PENDING_CONFIRMATION',
                  'notification_id', null,
                  'first_work_date', e.first_work_date::text
                ) as item
              from public.direct_entries e
              join public.direct_entry_submissions s on s.submission_id = e.submission_id
              left join public.direct_entry_projects prj on prj.project_id = e.project_id
             where s.state = 'SUBMITTED'
               and e.deleted_at is null
               and e.voided_at is null
               and e.loan_rejected_at is null
               and e.intake_confirmation_status = 'PENDING'
               and (
                 (v_recruiter_id is not null and e.recruiter_id = v_recruiter_id)
                 or (v_recruiter_id is null and e.created_by_user_id = p_app_user_id)
                 or (v_is_project_manager and e.project_id = any(v_managed_project_ids))
               )
             order by e.created_at desc
             limit 2
            )
            limit 4
          ) sub;

        if v_is_project_manager then
          declare
            v_sa_needs_info integer := 0;
            v_sa_retake integer := 0;
            v_sa_not_uploaded integer := 0;
            v_sa_items jsonb := '[]'::jsonb;
            v_wa_open integer := 0;
            v_wa_missing integer := 0;
            v_wa_mid_shift integer := 0;
          begin
            select
              pg_catalog.count(*) filter (where r.request_state = 'NEEDS_INFO')::integer,
              pg_catalog.count(*) filter (where r.request_state = 'APPROVED' and r.evidence_review_state = 'RETAKE_REQUIRED')::integer,
              pg_catalog.count(*) filter (where r.request_state = 'APPROVED' and r.evidence_review_state = 'NOT_UPLOADED')::integer
              into v_sa_needs_info, v_sa_retake, v_sa_not_uploaded
              from public.salary_advance_requests r
             where r.created_by_user_id = p_app_user_id
               and r.project_id = any(v_managed_project_ids)
               and (
                 r.request_state = 'NEEDS_INFO'
                 or (r.request_state = 'APPROVED' and r.evidence_review_state in ('RETAKE_REQUIRED', 'NOT_UPLOADED'))
               );

            select coalesce(
              pg_catalog.jsonb_agg(sub.item order by sub.prio asc, sub.last_activity_at desc),
              '[]'::jsonb
            )
              into v_sa_items
              from (
                select
                  case
                    when r.request_state = 'NEEDS_INFO' then 0
                    when r.evidence_review_state = 'RETAKE_REQUIRED' then 1
                    else 2
                  end as prio,
                  r.last_activity_at,
                  pg_catalog.jsonb_build_object(
                    'request_id', r.request_id,
                    'project_id', r.project_id,
                    'project_name', prj.display_name,
                    'worker_name', public.salary_advance__internal_worker_display_name(e.worker_details),
                    'requested_amount_vnd', r.requested_amount_vnd,
                    'request_state', r.request_state,
                    'evidence_review_state', r.evidence_review_state,
                    'payment_method', coalesce(r.payment_method, 'CASH'),
                    'version', r.version
                  ) as item
                from public.salary_advance_requests r
                join public.direct_entries e on e.entry_id = r.worker_entry_id
                left join public.direct_entry_projects prj on prj.project_id = r.project_id
               where r.created_by_user_id = p_app_user_id
                 and r.project_id = any(v_managed_project_ids)
                 and (
                   r.request_state = 'NEEDS_INFO'
                   or (r.request_state = 'APPROVED' and r.evidence_review_state in ('RETAKE_REQUIRED', 'NOT_UPLOADED'))
                 )
               order by 1 asc, r.last_activity_at desc, r.request_id desc
               limit 4
              ) sub;

            v_qlda_sa := pg_catalog.jsonb_build_object(
              'needs_info_count', coalesce(v_sa_needs_info, 0),
              'retake_required_count', coalesce(v_sa_retake, 0),
              'not_uploaded_count', coalesce(v_sa_not_uploaded, 0),
              'items', coalesce(v_sa_items, '[]'::jsonb)
            );

            select
              pg_catalog.count(*) filter (where wr.shift_status = 'OPEN')::integer,
              pg_catalog.count(*) filter (where wr.shift_status = 'MISSING_CHECKOUT')::integer,
              pg_catalog.count(*) filter (where wr.shift_status = 'PROJECT_CHANGED_MID_SHIFT')::integer
              into v_wa_open, v_wa_missing, v_wa_mid_shift
              from public.worker_attendance__internal_reconciliation_rows(
                v_now,
                v_today_vn,
                v_today_vn - 7,
                v_today_vn,
                false,
                v_managed_project_ids,
                array[]::uuid[],
                array[]::uuid[],
                null,
                null,
                null,
                16
              ) wr;

            v_wa_anomalies := pg_catalog.jsonb_build_object(
              'open_count', coalesce(v_wa_open, 0),
              'missing_checkout_count', coalesce(v_wa_missing, 0),
              'project_changed_mid_shift_count', coalesce(v_wa_mid_shift, 0)
            );
          end;
        end if;

        if not public.crm__internal_is_bod_viewer_only(p_app_user_id) then
          declare
            v_is_handoff_global boolean := (
              v_is_full_admin
              or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_admin', 'ALL', null)
            );
            v_handoff_total integer := 0;
            v_handoff_items jsonb := '[]'::jsonb;
            v_qlda_dispute_total integer := 0;
            v_qlda_dispute_items jsonb := '[]'::jsonb;
          begin
            if v_is_handoff_global or coalesce(pg_catalog.array_length(v_managed_project_ids, 1), 0) > 0 then
              select pg_catalog.count(*)::integer
                into v_handoff_total
                from public.crm_conversions cv
                join public.crm_care_cycles c on c.care_cycle_id = cv.care_cycle_id
                join public.worker_profiles wp
                  on wp.worker_id = coalesce(public.crm__internal_resolve_root_worker_id(cv.worker_id), cv.worker_id)
               where cv.status = 'WAITING_ENTRY'
                 and cv.match_tier = 'TIER1_WORKER_ID'
                 and cv.candidate_entry_id is null
                 and cv.worker_id is not null
                 and cv.target_project_id is not null
                 and c.queue_state <> 'CLOSED'
                 and not coalesce(c.archived_to_stop_care, false)
                 and (v_is_handoff_global or cv.target_project_id = any(v_managed_project_ids));

              select coalesce(
                pg_catalog.jsonb_agg(sub.item order by sub.created_at desc, sub.conversion_id desc),
                '[]'::jsonb
              )
                into v_handoff_items
                from (
                  select
                    cv.created_at,
                    cv.conversion_id,
                    pg_catalog.jsonb_build_object(
                      'conversion_id', cv.conversion_id,
                      'care_cycle_id', cv.care_cycle_id,
                      'worker_id', wp.worker_id,
                      'worker_code', wp.worker_code,
                      'full_name', coalesce(nullif(pg_catalog.btrim(wp.display_name), ''), ct.full_name),
                      'phone', coalesce(
                        (
                          select cp.phone_normalized
                            from public.crm_contact_phones cp
                           where cp.contact_id = cv.contact_id
                             and cp.active = true
                           order by cp.is_primary desc, cp.created_at asc
                           limit 1
                        ),
                        public.crm__internal_normalize_phone(wp.phone),
                        nullif(pg_catalog.btrim(wp.phone), '')
                      ),
                      'target_project_id', cv.target_project_id,
                      'target_project_name', coalesce(prj.display_name, cv.target_project_id),
                      'advisor_app_user_id', cv.marketing_owner_app_user_id,
                      'advisor_display_name', public.crm__internal_resolve_user_display_name(cv.marketing_owner_app_user_id),
                      'advisor_recruiter_id', public.crm__internal_resolve_advisor_hrp_recruiter_id(cv.marketing_owner_app_user_id),
                      'handoff_note', cv.handoff_note,
                      'created_at', public.crm__internal_iso_utc(cv.created_at)
                    ) as item
                  from public.crm_conversions cv
                  join public.crm_care_cycles c on c.care_cycle_id = cv.care_cycle_id
                  join public.crm_contacts ct on ct.contact_id = cv.contact_id
                  join public.worker_profiles wp
                    on wp.worker_id = coalesce(public.crm__internal_resolve_root_worker_id(cv.worker_id), cv.worker_id)
                  left join public.direct_entry_projects prj on prj.project_id = cv.target_project_id
                 where cv.status = 'WAITING_ENTRY'
                   and cv.match_tier = 'TIER1_WORKER_ID'
                   and cv.candidate_entry_id is null
                   and cv.worker_id is not null
                   and cv.target_project_id is not null
                   and c.queue_state <> 'CLOSED'
                   and not coalesce(c.archived_to_stop_care, false)
                   and (v_is_handoff_global or cv.target_project_id = any(v_managed_project_ids))
                 order by cv.created_at desc, cv.conversion_id desc
                 limit 4
                ) sub;
            end if;

            select pg_catalog.count(*)::integer
              into v_qlda_dispute_total
              from public.crm_attribution_disputes d
              join public.direct_entries e
                on e.entry_id = d.entry_id
               and e.voided_at is null
               and e.deleted_at is null
              join public.direct_entry_submissions s
                on s.submission_id = e.submission_id
               and s.state = 'SUBMITTED'
             where d.status = 'OPEN'
               and d.qlda_response_status = 'PENDING'
               and (v_is_handoff_global or d.claimant_app_user_id <> p_app_user_id)
               and (
                 v_is_handoff_global
                 or e.created_by_user_id = p_app_user_id
                 or (
                   coalesce(pg_catalog.array_length(v_managed_project_ids, 1), 0) > 0
                   and e.project_id = any(v_managed_project_ids)
                 )
               );

            if coalesce(v_qlda_dispute_total, 0) > 0 then
              select coalesce(
                pg_catalog.jsonb_agg(sub.item order by sub.created_at desc, sub.dispute_id desc),
                '[]'::jsonb
              )
                into v_qlda_dispute_items
                from (
                  select
                    d.created_at,
                    d.dispute_id,
                    pg_catalog.jsonb_build_object(
                      'dispute_id', d.dispute_id,
                      'entry_id', d.entry_id,
                      'care_cycle_id', d.care_cycle_id,
                      'worker_id', wp.worker_id,
                      'worker_code', wp.worker_code,
                      'employee_code', e.employee_code,
                      'worker_name', coalesce(nullif(pg_catalog.btrim(wp.display_name), ''), e.worker_details->>'display_name', e.employee_code),
                      'full_name', coalesce(nullif(pg_catalog.btrim(wp.display_name), ''), e.worker_details->>'display_name', e.employee_code),
                      'project_id', e.project_id,
                      'project_name', coalesce(prj.display_name, e.project_id),
                      'target_project_id', c_disp.target_project_id,
                      'target_project_name', tprj.display_name,
                      'first_work_date', e.first_work_date::text,
                      'live_entry_recruiter_name', case
                        when e.provider_type = 'vendor' then coalesce(v_live.display_name, r_live.display_name, 'Đối tác cung ứng')
                        else coalesce(r_live.display_name, 'Nội bộ HRP')
                      end,
                      'claimant_app_user_id', d.claimant_app_user_id,
                      'claimant_display_name', public.crm__internal_resolve_user_display_name(d.claimant_app_user_id),
                      'reason', d.reason,
                      'qlda_response_status', d.qlda_response_status,
                      'version', d.version,
                      'created_at', public.crm__internal_iso_utc(d.created_at)
                    ) as item
                  from public.crm_attribution_disputes d
                  join public.direct_entries e
                    on e.entry_id = d.entry_id
                   and e.voided_at is null
                   and e.deleted_at is null
                  join public.direct_entry_submissions s
                    on s.submission_id = e.submission_id
                   and s.state = 'SUBMITTED'
                  join public.direct_entry_projects prj
                    on prj.project_id = e.project_id
                  left join public.crm_care_cycles c_disp
                    on c_disp.care_cycle_id = d.care_cycle_id
                  left join public.direct_entry_projects tprj
                    on tprj.project_id = c_disp.target_project_id
                  left join public.worker_profiles wp
                    on wp.worker_id = public.crm__internal_resolve_root_worker_id(e.worker_id)
                  left join public.recruiters r_live
                    on r_live.recruiter_id = e.recruiter_id
                  left join public.vendors v_live
                    on v_live.vendor_id = e.vendor_id
                 where d.status = 'OPEN'
                   and d.qlda_response_status = 'PENDING'
                   and (v_is_handoff_global or d.claimant_app_user_id <> p_app_user_id)
                   and (
                     v_is_handoff_global
                     or e.created_by_user_id = p_app_user_id
                     or (
                       coalesce(pg_catalog.array_length(v_managed_project_ids, 1), 0) > 0
                       and e.project_id = any(v_managed_project_ids)
                     )
                   )
                 order by d.created_at desc, d.dispute_id desc
                 limit 4
                ) sub;
            end if;

            if v_is_project_manager or v_is_handoff_global or coalesce(v_qlda_dispute_total, 0) > 0 then
              v_crm_handoffs := pg_catalog.jsonb_build_object(
                'total_count', coalesce(v_handoff_total, 0),
                'items', coalesce(v_handoff_items, '[]'::jsonb),
                'qlda_disputes_count', coalesce(v_qlda_dispute_total, 0),
                'qlda_disputes', coalesce(v_qlda_dispute_items, '[]'::jsonb),
                'actionable_total_count', (coalesce(v_handoff_total, 0) + coalesce(v_qlda_dispute_total, 0))
              );
            end if;
          end;
        end if;

        v_card_recruit_ops := pg_catalog.jsonb_build_object(
          'is_project_manager', v_is_project_manager,
          'my_hired_week_count', coalesce(v_hired_week, 0),
          'my_hired_month_count', coalesce(v_hired_month, 0),
          'pending_confirmation_count', coalesce(v_pending_confirm, 0),
          'cccd_needs_review_count', coalesce(v_cccd_review, 0),
          'open_posts_count', coalesce(v_open_posts, 0),
          'my_open_posts_count', coalesce(v_my_open_posts, 0),
          'transfer_unread_count', coalesce(v_transfer_unread, 0),
          'pending_items', coalesce(v_pending_items, '[]'::jsonb),
          'qlda_salary_advance_attention', v_qlda_sa,
          'worker_attendance_anomalies', v_wa_anomalies,
          'crm_pending_handoffs', v_crm_handoffs
        );
        v_status_recruit_ops := 'ok';
      end;
    exception when others then
      v_status_recruit_ops := 'degraded';
      v_card_recruit_ops := null;
    end;
  end if;

  -- ---------------------------------------------------------------------------
  -- 7. Card 4: card_manager_people (Hot indexes only, LIMIT 4, ZERO monthly matrix)
  -- ---------------------------------------------------------------------------
  if v_can_view_manager_people then
    begin
      declare
        v_leave_pending_count integer := 0;
        v_leave_pending_items jsonb := '[]'::jsonb;
        v_exp_pending_count integer := 0;
        v_exp_pending_items jsonb := '[]'::jsonb;
        v_wr_pending_count integer := 0;
        v_wr_pending_items jsonb := '[]'::jsonb;
        v_today_att jsonb := null;
      begin
        if v_can_approve_leave then
          select pg_catalog.count(*)::integer
            into v_leave_pending_count
            from public.leave_requests r
           where r.status = 'PENDING'
             and public.leave_management__internal_can_actor_decide_request(p_app_user_id, r, v_today_vn);

          select coalesce(
            pg_catalog.jsonb_agg(sub.item order by sub.submitted_at desc, sub.request_id desc),
            '[]'::jsonb
          )
            into v_leave_pending_items
            from (
              select
                r.submitted_at,
                r.request_id,
                pg_catalog.jsonb_build_object(
                  'request_id', r.request_id,
                  'employee_name', coalesce(ident.employee_display_name, u.display_name),
                  'employee_code', ident.personnel_code,
                  'requested_units', r.requested_units,
                  'pay_treatment', r.pay_treatment,
                  'start_date', (select pg_catalog.min(d.leave_date)::text from public.leave_request_days d where d.request_id = r.request_id),
                  'end_date', (select pg_catalog.max(d.leave_date)::text from public.leave_request_days d where d.request_id = r.request_id),
                  'submitted_at', public.crm__internal_iso_utc(r.submitted_at),
                  'row_version', r.row_version
                ) as item
              from public.leave_requests r
              join public.direct_entry_app_users u on u.app_user_id = r.app_user_id
              left join lateral public.attendance__internal_resolve_employee_identity(r.app_user_id) ident on true
             where r.status = 'PENDING'
               and public.leave_management__internal_can_actor_decide_request(p_app_user_id, r, v_today_vn)
             order by r.submitted_at desc, r.request_id desc
             limit 4
            ) sub;

          select pg_catalog.count(*)::integer
            into v_exp_pending_count
            from public.attendance_explanations ae
           where ae.status = 'PENDING'
             and public.attendance_explanation__internal_can_actor_decide(p_app_user_id, ae, v_today_vn);

          select coalesce(
            pg_catalog.jsonb_agg(sub.item order by sub.submitted_at desc, sub.explanation_id desc),
            '[]'::jsonb
          )
            into v_exp_pending_items
            from (
              select
                ae.submitted_at,
                ae.explanation_id,
                pg_catalog.jsonb_build_object(
                  'explanation_id', ae.explanation_id,
                  'employee_name', coalesce(ident.employee_display_name, u.display_name),
                  'employee_code', ident.personnel_code,
                  'business_date', ae.business_date::text,
                  'slot_code', ae.slot_code,
                  'slot_label', ae.slot_label,
                  'target_time', ae.target_time,
                  'original_slot_status', ae.original_slot_status,
                  'submitted_at', public.crm__internal_iso_utc(ae.submitted_at),
                  'row_version', ae.row_version
                ) as item
              from public.attendance_explanations ae
              join public.direct_entry_app_users u on u.app_user_id = ae.app_user_id
              left join lateral public.attendance__internal_resolve_employee_identity(ae.app_user_id) ident on true
             where ae.status = 'PENDING'
               and public.attendance_explanation__internal_can_actor_decide(p_app_user_id, ae, v_today_vn)
             order by ae.submitted_at desc, ae.explanation_id desc
             limit 4
            ) sub;
        end if;

        if v_can_review_work_reports then
          select pg_catalog.count(*)::integer
            into v_wr_pending_count
            from public.work_report_obligations o
            join public.work_report_submissions s on s.obligation_id = o.obligation_id
           where o.obligation_status = 'ACTIVE'
             and s.state = 'PENDING_REVIEW'
             and exists (
               select 1
                 from public.work_report__internal_resolve_capability_authority(
                   p_app_user_id, 'report_review', o.template_id, o.snapshot_team_id, v_now
                 ) auth
             );

          select coalesce(
            pg_catalog.jsonb_agg(sub.item order by sub.submitted_at desc, sub.obligation_id desc),
            '[]'::jsonb
          )
            into v_wr_pending_items
            from (
              select
                coalesce(s.latest_submitted_at, s.updated_at, s.created_at) as submitted_at,
                o.obligation_id,
                pg_catalog.jsonb_build_object(
                  'obligation_id', o.obligation_id,
                  'submission_id', s.submission_id,
                  'template_name', t.display_name,
                  'assignee_name', coalesce(public.work_report__internal_user_display_name(u.app_user_id), u.display_name),
                  'team_name', coalesce(o.snapshot_team_display_name, tm.display_name, o.snapshot_team_code, tm.code),
                  'period_key', o.period_key,
                  'submitted_at', public.crm__internal_iso_utc(coalesce(s.latest_submitted_at, s.updated_at, s.created_at)),
                  'is_late', s.is_late,
                  'version', s.version
                ) as item
              from public.work_report_obligations o
              join public.work_report_submissions s on s.obligation_id = o.obligation_id
              join public.work_report_templates t on t.template_id = o.template_id
              join public.direct_entry_app_users u on u.app_user_id = o.assignee_app_user_id
              left join public.teams tm on tm.team_id = o.snapshot_team_id
             where o.obligation_status = 'ACTIVE'
               and s.state = 'PENDING_REVIEW'
               and exists (
                 select 1
                   from public.work_report__internal_resolve_capability_authority(
                     p_app_user_id, 'report_review', o.template_id, o.snapshot_team_id, v_now
                   ) auth
               )
             order by coalesce(s.latest_submitted_at, s.updated_at, s.created_at) desc, o.obligation_id desc
             limit 4
            ) sub;
        end if;

        if v_can_view_attendance_report then
          declare
            v_checked_in_emps integer := 0;
            v_total_checkins integer := 0;
            v_approved_leave_today integer := 0;
            v_pending_leave_today integer := 0;
            v_att_preview jsonb := '[]'::jsonb;
          begin
            with scoped_today as (
              select c.checkin_id, c.app_user_id, c.sequence_in_day, c.captured_at, c.distance_status
                from public.attendance_checkins c
               where c.business_date = v_today_vn
                 and (
                   v_att_scope_kind = 'all'
                   or public.attendance__internal_is_employee_in_scope_on_date(
                     v_att_scope_kind,
                     v_att_scope_team_ids,
                     v_att_scope_dept_ids,
                     c.app_user_id,
                     v_today_vn,
                     v_today_vn,
                     v_now
                   )
                 )
            )
            select
              pg_catalog.count(distinct st.app_user_id)::integer,
              pg_catalog.count(*)::integer,
              coalesce((
                select pg_catalog.jsonb_agg(sub.item order by sub.captured_at desc, sub.checkin_id desc)
                  from (
                    select
                      st2.captured_at,
                      st2.checkin_id,
                      pg_catalog.jsonb_build_object(
                        'checkin_id', st2.checkin_id,
                        'app_user_id', st2.app_user_id,
                        'employee_name', coalesce(ident.employee_display_name, u.display_name),
                        'employee_code', ident.personnel_code,
                        'sequence_in_day', st2.sequence_in_day,
                        'captured_at', public.crm__internal_iso_utc(st2.captured_at),
                        'distance_status', st2.distance_status
                      ) as item
                    from scoped_today st2
                    join public.direct_entry_app_users u on u.app_user_id = st2.app_user_id
                    left join lateral public.attendance__internal_resolve_employee_identity(st2.app_user_id) ident on true
                    order by st2.captured_at desc, st2.checkin_id desc
                    limit 4
                  ) sub
              ), '[]'::jsonb)
              into v_checked_in_emps, v_total_checkins, v_att_preview
              from scoped_today st;

            select
              pg_catalog.count(distinct lr.app_user_id) filter (where lr.status = 'APPROVED')::integer,
              pg_catalog.count(distinct lr.app_user_id) filter (where lr.status = 'PENDING')::integer
              into v_approved_leave_today, v_pending_leave_today
              from public.leave_request_days d
              join public.leave_requests lr on lr.request_id = d.request_id
             where d.leave_date = v_today_vn
               and d.is_active = true
               and lr.status in ('APPROVED', 'PENDING')
               and (
                 v_att_scope_kind = 'all'
                 or public.attendance__internal_is_employee_in_scope_on_date(
                   v_att_scope_kind,
                   v_att_scope_team_ids,
                   v_att_scope_dept_ids,
                   lr.app_user_id,
                   v_today_vn,
                   v_today_vn,
                   v_now
                 )
               );

            v_today_att := pg_catalog.jsonb_build_object(
              'business_date', v_today_vn::text,
              'scope_kind', v_att_scope_kind,
              'checked_in_employees_count', coalesce(v_checked_in_emps, 0),
              'total_checkins_count', coalesce(v_total_checkins, 0),
              'approved_leave_today_count', coalesce(v_approved_leave_today, 0),
              'pending_leave_today_count', coalesce(v_pending_leave_today, 0),
              'preview_items', coalesce(v_att_preview, '[]'::jsonb)
            );
          end;
        end if;

        v_card_manager_people := pg_catalog.jsonb_build_object(
          'can_approve_leave', v_can_approve_leave,
          'can_approve_explanations', v_can_approve_leave,
          'can_review_work_reports', v_can_review_work_reports,
          'can_view_attendance_report', v_can_view_attendance_report,
          'can_view_leave_admin', v_can_view_leave_admin,
          'leave_pending_count', coalesce(v_leave_pending_count, 0),
          'leave_pending_items', coalesce(v_leave_pending_items, '[]'::jsonb),
          'explanation_pending_count', coalesce(v_exp_pending_count, 0),
          'explanation_pending_items', coalesce(v_exp_pending_items, '[]'::jsonb),
          'work_report_pending_count', coalesce(v_wr_pending_count, 0),
          'work_report_pending_items', coalesce(v_wr_pending_items, '[]'::jsonb),
          'today_attendance', v_today_att
        );
        v_status_manager_people := 'ok';
      end;
    exception when others then
      v_status_manager_people := 'degraded';
      v_card_manager_people := null;
    end;
  end if;

  -- ---------------------------------------------------------------------------
  -- 8. Card 5: card_attendance_self (Self check-in, leave, explanations, work reports, bulletins)
  -- ---------------------------------------------------------------------------
  begin
    declare
      v_self_checkin_cnt integer := 0;
      v_self_first_at timestamptz := null;
      v_self_last_at timestamptz := null;
      v_m_days integer := 0;
      v_m_checkins integer := 0;
      v_m_leave_units integer := 0;
      v_m_exp_approved integer := 0;
      v_leave_readonly jsonb := '{}'::jsonb;
      v_leave_pending_cnt integer := 0;
      v_carry_expiry date := null;
      v_exp_self_pending integer := 0;
      v_day_eval jsonb := '{}'::jsonb;
      v_today_eligible_cnt integer := 0;
      v_wr_active integer := 0;
      v_wr_overdue integer := 0;
      v_wr_rejected integer := 0;
      v_wr_items jsonb := '[]'::jsonb;
      v_bulletin_cutoff timestamptz := greatest(v_now - interval '7 days', v_user.created_at);
      v_bulletin_unread integer := 0;
      v_bulletin_items jsonb := '[]'::jsonb;
    begin
      select
        pg_catalog.count(*)::integer,
        pg_catalog.min(c.captured_at),
        pg_catalog.max(c.captured_at)
        into v_self_checkin_cnt, v_self_first_at, v_self_last_at
        from public.attendance_checkins c
       where c.app_user_id = p_app_user_id
         and c.business_date = v_today_vn;

      select
        pg_catalog.count(distinct c.business_date)::integer,
        pg_catalog.count(*)::integer
        into v_m_days, v_m_checkins
        from public.attendance_checkins c
       where c.app_user_id = p_app_user_id
         and c.business_date between v_month_start and v_today_vn;

      select coalesce(pg_catalog.sum(d.half_day_units), 0)::integer
        into v_m_leave_units
        from public.leave_request_days d
        join public.leave_requests r on r.request_id = d.request_id
       where d.app_user_id = p_app_user_id
         and d.is_active = true
         and r.status = 'APPROVED'
         and d.leave_date between v_month_start and (v_month_start + interval '1 month - 1 day')::date;

      select pg_catalog.count(*)::integer
        into v_m_exp_approved
        from public.attendance_explanations ae
       where ae.app_user_id = p_app_user_id
         and ae.status = 'APPROVED'
         and ae.business_date between v_month_start and v_today_vn;

      v_leave_readonly := public.hrp_profile__internal_compute_leave_readonly(p_app_user_id, v_today_vn);

      select pg_catalog.count(*)::integer
        into v_leave_pending_cnt
        from public.leave_requests r
       where r.app_user_id = p_app_user_id
         and r.status = 'PENDING';

      select pg_catalog.min(l.expires_after_date)
        into v_carry_expiry
        from public.leave_lots l
       where l.app_user_id = p_app_user_id
         and l.leave_year = v_year
         and l.lot_kind = 'CARRY_OVER'
         and l.expires_after_date is not null
         and l.expires_after_date >= v_today_vn
         and (l.granted_units - l.reserved_units - l.consumed_units - l.expired_units) > 0;

      select pg_catalog.count(*)::integer
        into v_exp_self_pending
        from public.attendance_explanations ae
       where ae.app_user_id = p_app_user_id
         and ae.status = 'PENDING';

      v_day_eval := public.attendance_explanation__internal_evaluate_employee_day_slots(p_app_user_id, v_today_vn);
      select pg_catalog.count(*)::integer
        into v_today_eligible_cnt
        from pg_catalog.jsonb_array_elements(coalesce(v_day_eval->'slots', '[]'::jsonb)) as sl
       where coalesce((sl->>'eligible_for_explanation')::boolean, false) = true;

      select
        pg_catalog.count(*) filter (where o.obligation_status = 'ACTIVE')::integer,
        pg_catalog.count(*) filter (
          where o.obligation_status = 'ACTIVE'
            and coalesce(s.state, 'NOT_STARTED') in ('NOT_STARTED', 'DRAFT')
            and v_now > o.due_at
            and coalesce(o.reopened_until < v_now, true)
        )::integer,
        pg_catalog.count(*) filter (
          where o.obligation_status = 'ACTIVE'
            and s.state = 'REJECTED'
        )::integer
        into v_wr_active, v_wr_overdue, v_wr_rejected
        from public.work_report_obligations o
        left join public.work_report_submissions s on s.obligation_id = o.obligation_id
       where o.assignee_app_user_id = p_app_user_id
         and o.obligation_status = 'ACTIVE';

      select coalesce(
        pg_catalog.jsonb_agg(sub.item order by sub.is_rej desc, sub.due_at asc),
        '[]'::jsonb
      )
        into v_wr_items
        from (
          select
            (s.state = 'REJECTED') as is_rej,
            o.due_at,
            pg_catalog.jsonb_build_object(
              'obligation_id', o.obligation_id,
              'template_name', t.display_name,
              'period_key', o.period_key,
              'due_at', public.crm__internal_iso_utc(o.due_at),
              'submission_state', coalesce(s.state, 'NOT_STARTED'),
              'is_overdue', (
                coalesce(s.state, 'NOT_STARTED') in ('NOT_STARTED', 'DRAFT')
                and v_now > o.due_at
                and coalesce(o.reopened_until < v_now, true)
              )
            ) as item
          from public.work_report_obligations o
          join public.work_report_templates t on t.template_id = o.template_id
          left join public.work_report_submissions s on s.obligation_id = o.obligation_id
         where o.assignee_app_user_id = p_app_user_id
           and o.obligation_status = 'ACTIVE'
         order by (s.state = 'REJECTED') desc,
                  (coalesce(s.state, 'NOT_STARTED') in ('NOT_STARTED', 'DRAFT')) desc,
                  o.due_at asc,
                  o.obligation_id desc
         limit 4
        ) sub;

      v_bulletin_unread := public.hr_bulletin__internal_count_unread(p_app_user_id, v_bulletin_cutoff);

      select coalesce(
        pg_catalog.jsonb_agg(sub.item order by sub.is_pinned desc, sub.published_at desc nulls last),
        '[]'::jsonb
      )
        into v_bulletin_items
        from (
          select
            b.is_pinned,
            b.published_at,
            pg_catalog.jsonb_build_object(
              'bulletin_id', b.bulletin_id,
              'title', b.title,
              'category', b.category,
              'is_pinned', b.is_pinned,
              'is_unread', (
                b.published_at >= v_bulletin_cutoff
                and not exists (
                  select 1
                    from public.hr_bulletin_reads rd
                   where rd.bulletin_id = b.bulletin_id
                     and rd.app_user_id = p_app_user_id
                )
              ),
              'published_at', public.crm__internal_iso_utc(b.published_at)
            ) as item
          from public.hr_bulletins b
         where b.status = 'PUBLISHED'
         order by b.is_pinned desc, b.published_at desc nulls last, b.bulletin_id desc
         limit 3
        ) sub;

      v_card_attendance_self := pg_catalog.jsonb_build_object(
        'today_vn', v_today_vn::text,
        'today_checkin', pg_catalog.jsonb_build_object(
          'checked_in', (v_self_checkin_cnt > 0),
          'checkin_count', coalesce(v_self_checkin_cnt, 0),
          'first_checkin_at', public.crm__internal_iso_utc(v_self_first_at),
          'last_checkin_at', public.crm__internal_iso_utc(v_self_last_at)
        ),
        'month_attendance', pg_catalog.jsonb_build_object(
          'year_month', pg_catalog.to_char(v_today_vn, 'YYYY-MM'),
          'checked_in_days', coalesce(v_m_days, 0),
          'total_checkins', coalesce(v_m_checkins, 0),
          'approved_leave_days_units', coalesce(v_m_leave_units, 0),
          'approved_explanations_count', coalesce(v_m_exp_approved, 0)
        ),
        'leave', pg_catalog.jsonb_build_object(
          'profile_configured', coalesce((v_leave_readonly->>'profile_configured')::boolean, false),
          'employment_status', coalesce(v_leave_readonly->>'employment_status', 'UNCONFIGURED'),
          'available_units', coalesce((v_leave_readonly->'balance'->>'available_units')::integer, 0),
          'reserved_units', coalesce((v_leave_readonly->'balance'->>'reserved_units')::integer, 0),
          'pending_requests_count', coalesce(v_leave_pending_cnt, 0),
          'carry_over_units', coalesce((v_leave_readonly->'balance'->>'carry_over_units')::integer, 0),
          'carry_over_expires_after_date', case when v_carry_expiry is not null then v_carry_expiry::text else null end
        ),
        'my_explanations', pg_catalog.jsonb_build_object(
          'pending_count', coalesce(v_exp_self_pending, 0),
          'today_eligible_missing_or_late_count', coalesce(v_today_eligible_cnt, 0)
        ),
        'my_work_reports', pg_catalog.jsonb_build_object(
          'has_obligations', v_has_work_report_obligations,
          'active_count', coalesce(v_wr_active, 0),
          'overdue_count', coalesce(v_wr_overdue, 0),
          'rejected_count', coalesce(v_wr_rejected, 0),
          'items', coalesce(v_wr_items, '[]'::jsonb)
        ),
        'bulletins', pg_catalog.jsonb_build_object(
          'unread_count', coalesce(v_bulletin_unread, 0),
          'items', coalesce(v_bulletin_items, '[]'::jsonb)
        )
      );
      v_status_attendance_self := 'ok';
    end;
  exception when others then
    v_status_attendance_self := 'degraded';
    v_card_attendance_self := null;
  end;

  -- ---------------------------------------------------------------------------
  -- 9. Card 6: card_partner_finance (Vendor Finance + Accountant Salary Advance)
  -- ---------------------------------------------------------------------------
  if v_can_view_partner_finance then
    begin
      declare
        v_vf_payload jsonb := null;
        v_sa_acct_payload jsonb := null;
      begin
        if v_can_view_vfin then
          declare
            v_vf_overdue_minor bigint := 0;
            v_vf_overdue_cnt integer := 0;
            v_vf_partners_overdue integer := 0;
            v_vf_due_today_minor bigint := 0;
            v_vf_due_today_cnt integer := 0;
            v_vf_shared_adv bigint := 0;
            v_vf_uninit integer := 0;
            v_vf_hot jsonb := '[]'::jsonb;
          begin
            with partner_cat as (
              select 'VENDOR'::text as partner_kind, v.vendor_id as partner_id, v.display_name, v.active
                from public.vendors v
               where v.vendor_id <> '__system_vendor__'
              union all
              select 'COLLABORATOR'::text as partner_kind, c.collaborator_id as partner_id, c.display_name, c.active
                from public.collaborators c
               where c.collaborator_id <> '__system_vendor__'
            ),
            active_entries as (
              select e.entry_id,
                     e.partner_kind,
                     coalesce(e.vendor_id, e.collaborator_id) as partner_id,
                     e.ledger_scope,
                     e.project_id,
                     e.responsible_accountant_user_id as accountant_ref,
                     e.contract_type,
                     e.vendor_sequence,
                     e.balance_delta_minor,
                     e.amount_minor,
                     e.effective_date,
                     e.due_date
                from public.vendor_finance_entries e
               where e.effective_date <= v_auth_date
                 and e.entry_type <> 'REVERSAL'
                 and not exists (
                   select 1
                     from public.vendor_finance_entries rev
                    where rev.reverses_entry_id = e.entry_id
                      and rev.effective_date <= v_auth_date
                 )
                 and (
                   v_vfin_vis_scope = 'ALL'
                   or (e.ledger_scope = 'PROJECT_ACCOUNTANT' and e.responsible_accountant_user_id = p_app_user_id)
                 )
            ),
            subledger_red as (
              select ae.partner_kind, ae.partner_id, ae.ledger_scope, ae.project_id, ae.accountant_ref, ae.contract_type,
                     coalesce(pg_catalog.sum(ae.amount_minor::numeric) filter (where ae.balance_delta_minor < 0), 0::numeric) as total_red
                from active_entries ae
               group by ae.partner_kind, ae.partner_id, ae.ledger_scope, ae.project_id, ae.accountant_ref, ae.contract_type
            ),
            fifo as (
              select ae.partner_kind, ae.partner_id, ae.ledger_scope, ae.project_id, ae.accountant_ref, ae.contract_type,
                     ae.due_date,
                     (
                       ae.amount_minor::numeric - greatest(
                         0::numeric,
                         least(
                           ae.amount_minor::numeric,
                           coalesce(sr.total_red, 0::numeric) - (
                             pg_catalog.sum(ae.amount_minor::numeric) over (
                               partition by ae.partner_kind, ae.partner_id, ae.ledger_scope, ae.project_id, ae.accountant_ref, ae.contract_type
                               order by ae.effective_date asc, ae.vendor_sequence asc
                               rows between unbounded preceding and current row
                             ) - ae.amount_minor::numeric
                           )
                         )
                       )
                     ) as rem_payable
                from active_entries ae
                left join subledger_red sr
                  on sr.partner_kind = ae.partner_kind
                 and sr.partner_id = ae.partner_id
                 and sr.ledger_scope = ae.ledger_scope
                 and sr.project_id is not distinct from ae.project_id
                 and sr.accountant_ref is not distinct from ae.accountant_ref
                 and sr.contract_type = ae.contract_type
               where ae.balance_delta_minor > 0
            ),
            sub_due as (
              select f.partner_kind, f.partner_id, f.ledger_scope, f.project_id, f.accountant_ref, f.contract_type,
                     coalesce(pg_catalog.sum(f.rem_payable) filter (where f.rem_payable > 0 and f.due_date is not null and f.due_date < v_auth_date), 0::numeric)::bigint as overdue_minor,
                     pg_catalog.count(*) filter (where f.rem_payable > 0 and f.due_date is not null and f.due_date < v_auth_date)::integer as overdue_cnt,
                     coalesce(pg_catalog.sum(f.rem_payable) filter (where f.rem_payable > 0 and f.due_date = v_auth_date), 0::numeric)::bigint as due_today_minor,
                     pg_catalog.count(*) filter (where f.rem_payable > 0 and f.due_date = v_auth_date)::integer as due_today_cnt
                from fifo f
               group by f.partner_kind, f.partner_id, f.ledger_scope, f.project_id, f.accountant_ref, f.contract_type
            ),
            sub_latest as (
              select distinct on (ae.partner_kind, ae.partner_id, ae.ledger_scope, ae.project_id, ae.accountant_ref, ae.contract_type)
                ae.partner_kind, ae.partner_id, ae.ledger_scope, ae.project_id, ae.accountant_ref, ae.contract_type,
                (
                  select e2.balance_after_minor
                    from public.vendor_finance_entries e2
                   where e2.partner_kind = ae.partner_kind
                     and coalesce(e2.vendor_id, e2.collaborator_id) = ae.partner_id
                     and e2.ledger_scope = ae.ledger_scope
                     and e2.project_id is not distinct from ae.project_id
                     and e2.responsible_accountant_user_id is not distinct from ae.accountant_ref
                     and e2.contract_type = ae.contract_type
                   order by e2.vendor_sequence desc
                   limit 1
                ) as current_balance_minor
              from active_entries ae
            )
            select
              coalesce(pg_catalog.sum(sd.overdue_minor), 0)::bigint,
              coalesce(pg_catalog.sum(sd.overdue_cnt), 0)::integer,
              pg_catalog.count(distinct (sd.partner_kind || ':' || sd.partner_id)) filter (where sd.overdue_minor > 0)::integer,
              coalesce(pg_catalog.sum(sd.due_today_minor), 0)::bigint,
              coalesce(pg_catalog.sum(sd.due_today_cnt), 0)::integer,
              coalesce((
                select pg_catalog.jsonb_agg(sub.item order by sub.ord_over desc, sub.ord_due desc, sub.ord_bal desc)
                  from (
                    select
                      coalesce(sd2.overdue_minor, 0) as ord_over,
                      coalesce(sd2.due_today_minor, 0) as ord_due,
                      sl.current_balance_minor as ord_bal,
                      pg_catalog.jsonb_build_object(
                        'partner_kind', sl.partner_kind,
                        'partner_id', sl.partner_id,
                        'partner_display_name', pc.display_name,
                        'project_id', sl.project_id,
                        'project_display_name', prj.display_name,
                        'contract_type', sl.contract_type,
                        'current_balance_minor', sl.current_balance_minor,
                        'overdue_payable_minor', coalesce(sd2.overdue_minor, 0),
                        'due_today_payable_minor', coalesce(sd2.due_today_minor, 0),
                        'due_status', case
                          when coalesce(sd2.overdue_minor, 0) > 0 then 'OVERDUE'
                          when coalesce(sd2.due_today_minor, 0) > 0 then 'DUE_TODAY'
                          else 'PAYABLE'
                        end
                      ) as item
                    from sub_latest sl
                    join partner_cat pc on pc.partner_kind = sl.partner_kind and pc.partner_id = sl.partner_id
                    left join public.direct_entry_projects prj on prj.project_id = sl.project_id
                    left join sub_due sd2
                      on sd2.partner_kind = sl.partner_kind
                     and sd2.partner_id = sl.partner_id
                     and sd2.ledger_scope = sl.ledger_scope
                     and sd2.project_id is not distinct from sl.project_id
                     and sd2.accountant_ref is not distinct from sl.accountant_ref
                     and sd2.contract_type = sl.contract_type
                    where sl.current_balance_minor > 0 or coalesce(sd2.overdue_minor, 0) > 0 or coalesce(sd2.due_today_minor, 0) > 0
                    order by coalesce(sd2.overdue_minor, 0) desc, coalesce(sd2.due_today_minor, 0) desc, sl.current_balance_minor desc
                    limit 4
                  ) sub
              ), '[]'::jsonb)
              into v_vf_overdue_minor, v_vf_overdue_cnt, v_vf_partners_overdue, v_vf_due_today_minor, v_vf_due_today_cnt, v_vf_hot
              from sub_due sd;

            if v_can_view_shared_advance then
              select coalesce(pg_catalog.sum(lat.balance_after_minor), 0)::bigint
                into v_vf_shared_adv
                from (
                  select distinct on (m.partner_kind, coalesce(m.vendor_id, m.collaborator_id))
                    m.balance_after_minor
                    from public.vendor_finance_shared_advance_movements m
                   order by m.partner_kind, coalesce(m.vendor_id, m.collaborator_id), m.vendor_advance_sequence desc
                ) lat;
            end if;

            select pg_catalog.count(*)::integer
              into v_vf_uninit
              from (
                select 'VENDOR'::text as partner_kind, v.vendor_id as partner_id from public.vendors v where v.vendor_id <> '__system_vendor__' and v.active = true
                union all
                select 'COLLABORATOR'::text as partner_kind, c.collaborator_id as partner_id from public.collaborators c where c.collaborator_id <> '__system_vendor__' and c.active = true
              ) p
             where not exists (
               select 1
                 from public.vendor_finance_entries e
                where e.partner_kind = p.partner_kind
                  and coalesce(e.vendor_id, e.collaborator_id) = p.partner_id
                  and (v_vfin_vis_scope = 'ALL' or (e.ledger_scope = 'PROJECT_ACCOUNTANT' and e.responsible_accountant_user_id = p_app_user_id))
             );

            v_vf_payload := pg_catalog.jsonb_build_object(
              'overdue_payable_minor', coalesce(v_vf_overdue_minor, 0),
              'overdue_entry_count', coalesce(v_vf_overdue_cnt, 0),
              'partners_with_overdue_count', coalesce(v_vf_partners_overdue, 0),
              'due_today_payable_minor', coalesce(v_vf_due_today_minor, 0),
              'due_today_entry_count', coalesce(v_vf_due_today_cnt, 0),
              'shared_advance_balance_minor', coalesce(v_vf_shared_adv, 0),
              'uninitialized_vendor_count', coalesce(v_vf_uninit, 0),
              'hot_subledgers', coalesce(v_vf_hot, '[]'::jsonb)
            );
          end;
        end if;

        if v_is_project_accountant then
          declare
            v_acct_open_cnt integer := 0;
            v_acct_open_amt bigint := 0;
            v_acct_pend_rev integer := 0;
            v_acct_wait_pm integer := 0;
            v_acct_items jsonb := '[]'::jsonb;
          begin
            select
              pg_catalog.count(*) filter (where r.request_state = 'OPEN')::integer,
              coalesce(pg_catalog.sum(r.requested_amount_vnd) filter (where r.request_state = 'OPEN'), 0)::bigint,
              pg_catalog.count(*) filter (where r.request_state = 'APPROVED' and r.evidence_review_state = 'PENDING_REVIEW')::integer,
              pg_catalog.count(*) filter (where r.request_state = 'NEEDS_INFO' or (r.request_state = 'APPROVED' and r.evidence_review_state = 'RETAKE_REQUIRED'))::integer
              into v_acct_open_cnt, v_acct_open_amt, v_acct_pend_rev, v_acct_wait_pm
              from public.salary_advance_requests r
             where r.project_id = any(v_accountant_project_ids);

            select coalesce(
              pg_catalog.jsonb_agg(sub.item order by sub.prio asc, sub.last_activity_at desc),
              '[]'::jsonb
            )
              into v_acct_items
              from (
                select
                  case when r.request_state = 'OPEN' then 0 else 1 end as prio,
                  r.last_activity_at,
                  pg_catalog.jsonb_build_object(
                    'request_id', r.request_id,
                    'project_id', r.project_id,
                    'project_name', prj.display_name,
                    'worker_name', public.salary_advance__internal_worker_display_name(e.worker_details),
                    'pm_display_name', public.salary_advance__internal_actor_display_name(r.created_by_user_id),
                    'requested_amount_vnd', r.requested_amount_vnd,
                    'request_state', r.request_state,
                    'evidence_review_state', r.evidence_review_state,
                    'payment_method', coalesce(r.payment_method, 'CASH'),
                    'has_validated_portrait', (public.salary_advance__internal_resolve_worker_portrait(e.candidate_id) is not null),
                    'can_decide', (r.created_by_user_id <> p_app_user_id),
                    'version', r.version
                  ) as item
                from public.salary_advance_requests r
                join public.direct_entries e on e.entry_id = r.worker_entry_id
                left join public.direct_entry_projects prj on prj.project_id = r.project_id
               where r.project_id = any(v_accountant_project_ids)
                 and (
                   r.request_state = 'OPEN'
                   or (r.request_state = 'APPROVED' and r.evidence_review_state = 'PENDING_REVIEW')
                 )
               order by 1 asc, r.last_activity_at desc, r.request_id desc
               limit 4
              ) sub;

            v_sa_acct_payload := pg_catalog.jsonb_build_object(
              'open_count', coalesce(v_acct_open_cnt, 0),
              'open_amount_vnd', coalesce(v_acct_open_amt, 0),
              'pending_review_count', coalesce(v_acct_pend_rev, 0),
              'waiting_pm_count', coalesce(v_acct_wait_pm, 0),
              'items', coalesce(v_acct_items, '[]'::jsonb)
            );
          end;
        end if;

        v_card_partner_finance := pg_catalog.jsonb_build_object(
          'can_view_vendor_finance', v_can_view_vfin,
          'can_record_vendor_finance', v_can_record_vfin,
          'can_reconcile_vendor_finance', v_can_reconcile_vfin,
          'can_view_shared_advance', v_can_view_shared_advance,
          'visibility_scope', v_vfin_vis_scope,
          'vendor_finance', v_vf_payload,
          'salary_advance_accountant', v_sa_acct_payload
        );
        v_status_partner_finance := 'ok';
      end;
    exception when others then
      v_status_partner_finance := 'degraded';
      v_card_partner_finance := null;
    end;
  end if;

  -- ---------------------------------------------------------------------------
  -- 10. Card 7: card_admin (Full Admin only)
  -- ---------------------------------------------------------------------------
  if v_can_view_admin then
    begin
      declare
        v_bi_enabled boolean := false;
        v_bi_message text := '';
        v_portal_enabled boolean := false;
        v_portal_message text := '';
        v_maint_version integer := 1;
        v_holds_open integer := 0;
        v_cccd_all integer := 0;
        v_users_total integer := 0;
        v_users_active integer := 0;
        v_users_disabled integer := 0;
        v_persons_active integer := 0;
        v_unlinked_active integer := 0;
      begin
        select m.bi_enabled, m.bi_message, m.portal_enabled, m.portal_message, m.version
          into v_bi_enabled, v_bi_message, v_portal_enabled, v_portal_message, v_maint_version
          from public.org_maintenance_settings m
         where m.id = 1;

        select pg_catalog.count(*)::integer
          into v_holds_open
          from public.worker_identity_review_holds h
         where h.hold_status = 'OPEN';

        select pg_catalog.count(*)::integer
          into v_cccd_all
          from public.direct_entry_cccd_reconciliations r
          join public.direct_entries e on e.entry_id = r.entry_id
         where e.deleted_at is null
           and e.voided_at is null
           and r.status in ('MISMATCH', 'QR_UNREADABLE', 'PENDING');

        select
          pg_catalog.count(*)::integer,
          pg_catalog.count(*) filter (where u.enabled)::integer,
          pg_catalog.count(*) filter (where not u.enabled)::integer,
          pg_catalog.count(*) filter (
            where u.enabled
              and not exists (
                select 1
                  from public.organization_account_person_links l
                 where l.app_user_id = u.app_user_id
                   and l.ended_at is null
              )
          )::integer
          into v_users_total, v_users_active, v_users_disabled, v_unlinked_active
          from public.direct_entry_app_users u
         where not exists (select 1 from public.partner_accounts pa where pa.app_user_id = u.app_user_id)
           and not exists (select 1 from public.worker_accounts wa where wa.app_user_id = u.app_user_id);

        select pg_catalog.count(*)::integer
          into v_persons_active
          from public.organization_persons p
         where p.status = 'ACTIVE';

        v_card_admin := pg_catalog.jsonb_build_object(
          'maintenance', pg_catalog.jsonb_build_object(
            'bi_enabled', coalesce(v_bi_enabled, false),
            'bi_message', coalesce(v_bi_message, ''),
            'portal_enabled', coalesce(v_portal_enabled, false),
            'portal_message', coalesce(v_portal_message, ''),
            'version', coalesce(v_maint_version, 1)
          ),
          'open_review_holds_count', coalesce(v_holds_open, 0),
          'cccd_needs_review_count', coalesce(v_cccd_all, 0),
          'total_users_count', coalesce(v_users_total, 0),
          'active_users_count', coalesce(v_users_active, 0),
          'disabled_users_count', coalesce(v_users_disabled, 0),
          'active_persons_count', coalesce(v_persons_active, 0),
          'unlinked_active_users_count', coalesce(v_unlinked_active, 0)
        );
        v_status_admin := 'ok';
      end;
    exception when others then
      v_status_admin := 'degraded';
      v_card_admin := null;
    end;
  end if;

  -- ---------------------------------------------------------------------------
  -- 11. Card 8: card_bod_0pii (STRICT 0-PII: zero names, phones, CCCD, emails, bank)
  -- ---------------------------------------------------------------------------
  if v_can_view_bod_0pii then
    begin
      declare
        v_wf_payload jsonb := null;
        v_crm_bod_payload jsonb := null;
        v_sa_sup_payload jsonb := null;
        v_vf_bod_payload jsonb := null;
      begin
        if v_has_all_reporting or v_is_bod or v_is_full_admin then
          declare
            v_wf_from date := v_today_vn - 29;
            v_hired_30d integer := 0;
            v_working_on integer := 0;
            v_waiting_pending integer := 0;
            v_off_total integer := 0;
            v_d7_matured integer := 0;
            v_d7_retained integer := 0;
            v_channels jsonb := '[]'::jsonb;
          begin
            with active_ev as materialized (
              select distinct on (ev.entry_id)
                ev.entry_id,
                ev.status
              from public.direct_entry_employment_status_events ev
              where ev.effective_date <= v_today_vn
                and not exists (
                  select 1
                    from public.direct_entry_employment_status_events r
                   where r.supersedes_event_id = ev.event_id
                )
              order by ev.entry_id, ev.effective_date desc, ev.version desc
            ),
            base_entries as materialized (
              select
                e.entry_id,
                e.first_work_date,
                e.intake_confirmation_status,
                e.counts_for_recruitment_kpi,
                coalesce((e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, e.first_work_date) as eff_date,
                case
                  when e.provider_type = 'vendor' then 'vendor'
                  when e.provider_type = 'hrp' and e.collaborator_id is not null then 'hrp_ctv'
                  else 'hrp_direct'
                end as channel_key,
                case
                  when e.first_work_date > v_today_vn then 'FUTURE'
                  when ae.status in ('ON', 'UNCONFIRMED', 'OFF') then ae.status
                  else 'UNKNOWN'
                end as cur_status
              from public.direct_entries e
              join public.direct_entry_submissions s on s.submission_id = e.submission_id
              left join active_ev ae on ae.entry_id = e.entry_id
             where s.state = 'SUBMITTED'
               and e.deleted_at is null
               and e.voided_at is null
            )
            select
              pg_catalog.count(*) filter (
                where be.intake_confirmation_status = 'CONFIRMED'
                  and be.counts_for_recruitment_kpi = true
                  and be.eff_date between v_wf_from and v_today_vn
              )::integer,
              pg_catalog.count(*) filter (where be.cur_status = 'ON')::integer,
              pg_catalog.count(*) filter (where be.cur_status = 'UNCONFIRMED')::integer,
              pg_catalog.count(*) filter (where be.cur_status = 'OFF')::integer,
              pg_catalog.count(*) filter (
                where be.cur_status in ('ON', 'OFF')
                  and be.first_work_date <= v_today_vn - 7
              )::integer,
              pg_catalog.count(*) filter (
                where be.cur_status = 'ON'
                  and be.first_work_date <= v_today_vn - 7
              )::integer,
              coalesce((
                select pg_catalog.jsonb_agg(
                  pg_catalog.jsonb_build_object(
                    'channel_key', ch.k,
                    'hired_30d', coalesce((
                      select pg_catalog.count(*)::integer
                        from base_entries b2
                       where b2.channel_key = ch.k
                         and b2.intake_confirmation_status = 'CONFIRMED'
                         and b2.eff_date between v_wf_from and v_today_vn
                    ), 0),
                    'working_on', coalesce((
                      select pg_catalog.count(*)::integer
                        from base_entries b2
                       where b2.channel_key = ch.k
                         and b2.cur_status = 'ON'
                    ), 0)
                  )
                  order by ch.ord asc
                )
                  from (values ('hrp_direct', 1), ('hrp_ctv', 2), ('vendor', 3)) as ch(k, ord)
              ), '[]'::jsonb)
              into v_hired_30d, v_working_on, v_waiting_pending, v_off_total, v_d7_matured, v_d7_retained, v_channels
              from base_entries be;

            v_wf_payload := pg_catalog.jsonb_build_object(
              'hired_30d_total', coalesce(v_hired_30d, 0),
              'working_on_count', coalesce(v_working_on, 0),
              'waiting_pending_count', coalesce(v_waiting_pending, 0),
              'off_total_count', coalesce(v_off_total, 0),
              'd7_retention_pct', case
                when v_d7_matured > 0 then pg_catalog.round((v_d7_retained::numeric * 100.0 / v_d7_matured::numeric), 2)
                else null
              end,
              'channels', coalesce(v_channels, '[]'::jsonb)
            );
          end;
        end if;

        if v_can_view_crm_bod then
          declare
            v_crm_from date := v_today_vn - 29;
            v_cyc_total integer := 0;
            v_cyc_contacted integer := 0;
            v_cyc_interview integer := 0;
            v_cyc_converted integer := 0;
            v_cyc_pending_rec integer := 0;
            v_conv_total integer := 0;
            v_conv_zalo integer := 0;
            v_conv_fb integer := 0;
            v_conv_phone integer := 0;
            v_conv_sla integer := 0;
            v_conv_avg_resp integer := null;
          begin
            with scoped_c as materialized (
              select c.care_cycle_id, c.stage, c.first_attempt_at
                from public.crm_care_cycles c
               where (c.created_at at time zone 'Asia/Ho_Chi_Minh')::date between v_crm_from and v_today_vn
            )
            select
              pg_catalog.count(*)::integer,
              pg_catalog.count(*) filter (where sc.first_attempt_at is not null)::integer,
              pg_catalog.count(*) filter (where sc.stage = 'INTERVIEW_SCHEDULED')::integer,
              pg_catalog.count(*) filter (
                where sc.stage = 'CONVERTED'
                   or exists (
                     select 1 from public.crm_conversions cv
                      where cv.care_cycle_id = sc.care_cycle_id and cv.status = 'CONFIRMED'
                   )
              )::integer,
              (select pg_catalog.count(*)::integer from public.crm_conversions cv where cv.status = 'PENDING_RECONCILE')
              into v_cyc_total, v_cyc_contacted, v_cyc_interview, v_cyc_converted, v_cyc_pending_rec
              from scoped_c sc;

            select
              pg_catalog.count(*)::integer,
              pg_catalog.count(*) filter (where ca.channel_kind = 'ZALO_OA')::integer,
              pg_catalog.count(*) filter (where ca.channel_kind = 'FACEBOOK_PAGE')::integer,
              pg_catalog.count(*) filter (where cv.has_phone = true)::integer,
              pg_catalog.count(*) filter (
                where cv.waiting_agent_reply_since is not null
                  and cv.waiting_agent_reply_since <= v_sla_cutoff
                  and coalesce(c.queue_state, 'OPEN') <> 'CLOSED'
              )::integer,
              pg_catalog.round(
                pg_catalog.avg(
                  greatest(0, extract(epoch from (cv.first_agent_reply_at - cv.created_at)))
                ) filter (where cv.first_agent_reply_at is not null)
              )::integer
              into v_conv_total, v_conv_zalo, v_conv_fb, v_conv_phone, v_conv_sla, v_conv_avg_resp
              from public.crm_conversations cv
              join public.crm_channel_accounts ca on ca.channel_account_id = cv.channel_account_id
              left join public.crm_care_cycles c on c.care_cycle_id = cv.care_cycle_id
             where (cv.created_at at time zone 'Asia/Ho_Chi_Minh')::date between v_crm_from and v_today_vn;

            v_crm_bod_payload := pg_catalog.jsonb_build_object(
              'total_cycles_30d', coalesce(v_cyc_total, 0),
              'contacted_30d', coalesce(v_cyc_contacted, 0),
              'interview_scheduled_30d', coalesce(v_cyc_interview, 0),
              'converted_30d', coalesce(v_cyc_converted, 0),
              'conversion_rate_pct', case
                when coalesce(v_cyc_total, 0) = 0 then 0
                else pg_catalog.round((v_cyc_converted::numeric * 100.0 / v_cyc_total::numeric), 2)
              end,
              'pending_reconcile_count', coalesce(v_cyc_pending_rec, 0),
              'can_edit_dispatch_weights', (
                v_is_full_admin
                or v_is_bod
                or v_can_admin_crm
              ),
              'omnichannel', pg_catalog.jsonb_build_object(
                'total_conversations_30d', coalesce(v_conv_total, 0),
                'zalo_conversations_30d', coalesce(v_conv_zalo, 0),
                'facebook_conversations_30d', coalesce(v_conv_fb, 0),
                'phone_captured_30d', coalesce(v_conv_phone, 0),
                'sla_breached_open_count', coalesce(v_conv_sla, 0),
                'avg_first_response_seconds', v_conv_avg_resp
              )
            );
          end;
        end if;

        if v_is_sa_supervisory then
          select pg_catalog.jsonb_build_object(
            'read_only', true,
            'open_count', pg_catalog.count(*) filter (where r.request_state = 'OPEN')::integer,
            'needs_info_count', pg_catalog.count(*) filter (where r.request_state = 'NEEDS_INFO')::integer,
            'pending_review_count', pg_catalog.count(*) filter (
              where r.request_state = 'APPROVED' and r.evidence_review_state = 'PENDING_REVIEW'
            )::integer,
            'approved_month_amount_vnd', coalesce(
              pg_catalog.sum(r.requested_amount_vnd) filter (
                where r.request_state in ('APPROVED', 'HANDLED_EXTERNALLY')
                  and r.decided_at is not null
                  and (r.decided_at at time zone 'Asia/Ho_Chi_Minh')::date between v_month_start and v_today_vn
              ),
              0
            )::bigint,
            'reviewed_month_amount_vnd', coalesce(
              pg_catalog.sum(r.requested_amount_vnd) filter (
                where r.evidence_review_state = 'REVIEWED'
                  and r.evidence_reviewed_at is not null
                  and (r.evidence_reviewed_at at time zone 'Asia/Ho_Chi_Minh')::date between v_month_start and v_today_vn
              ),
              0
            )::bigint
          )
            into v_sa_sup_payload
            from public.salary_advance_requests r;
        end if;

        if v_can_view_vfin and v_vfin_vis_scope = 'ALL' then
          with active_entries as (
            select e.entry_id,
                   e.partner_kind,
                   coalesce(e.vendor_id, e.collaborator_id) as partner_id,
                   e.ledger_scope,
                   e.project_id,
                   e.responsible_accountant_user_id as accountant_ref,
                   e.contract_type,
                   e.vendor_sequence,
                   e.balance_delta_minor,
                   e.amount_minor,
                   e.effective_date,
                   e.due_date
              from public.vendor_finance_entries e
             where e.effective_date <= v_auth_date
               and e.entry_type <> 'REVERSAL'
               and not exists (
                 select 1
                   from public.vendor_finance_entries rev
                  where rev.reverses_entry_id = e.entry_id
                    and rev.effective_date <= v_auth_date
               )
          ),
          sub_red as (
            select ae.partner_kind, ae.partner_id, ae.ledger_scope, ae.project_id, ae.accountant_ref, ae.contract_type,
                   coalesce(pg_catalog.sum(ae.amount_minor::numeric) filter (where ae.balance_delta_minor < 0), 0::numeric) as total_red
              from active_entries ae
             group by ae.partner_kind, ae.partner_id, ae.ledger_scope, ae.project_id, ae.accountant_ref, ae.contract_type
          ),
          fifo as (
            select ae.partner_kind, ae.partner_id, ae.due_date,
                   (
                     ae.amount_minor::numeric - greatest(
                       0::numeric,
                       least(
                         ae.amount_minor::numeric,
                         coalesce(sr.total_red, 0::numeric) - (
                           pg_catalog.sum(ae.amount_minor::numeric) over (
                             partition by ae.partner_kind, ae.partner_id, ae.ledger_scope, ae.project_id, ae.accountant_ref, ae.contract_type
                             order by ae.effective_date asc, ae.vendor_sequence asc
                             rows between unbounded preceding and current row
                           ) - ae.amount_minor::numeric
                         )
                       )
                     )
                   ) as rem_payable
              from active_entries ae
              left join sub_red sr
                on sr.partner_kind = ae.partner_kind
               and sr.partner_id = ae.partner_id
               and sr.ledger_scope = ae.ledger_scope
               and sr.project_id is not distinct from ae.project_id
               and sr.accountant_ref is not distinct from ae.accountant_ref
               and sr.contract_type = ae.contract_type
             where ae.balance_delta_minor > 0
          )
          select pg_catalog.jsonb_build_object(
            'total_overdue_payable_minor', coalesce(pg_catalog.sum(f.rem_payable) filter (where f.rem_payable > 0 and f.due_date is not null and f.due_date < v_auth_date), 0::numeric)::bigint,
            'overdue_entry_count', pg_catalog.count(*) filter (where f.rem_payable > 0 and f.due_date is not null and f.due_date < v_auth_date)::integer,
            'partners_with_overdue_count', pg_catalog.count(distinct (f.partner_kind || ':' || f.partner_id)) filter (where f.rem_payable > 0 and f.due_date is not null and f.due_date < v_auth_date)::integer
          )
            into v_vf_bod_payload
            from fifo f;
        end if;

        v_card_bod_0pii := pg_catalog.jsonb_build_object(
          'strict_zero_pii', true,
          'workforce_3_channels', v_wf_payload,
          'crm_30d_and_omnichannel', v_crm_bod_payload,
          'salary_advance_supervisory', v_sa_sup_payload,
          'vendor_finance_overdue', v_vf_bod_payload
        );
        v_status_bod_0pii := 'ok';
      end;
    exception when others then
      v_status_bod_0pii := 'degraded';
      v_card_bod_0pii := null;
    end;
  end if;

  -- ---------------------------------------------------------------------------
  -- 12. Return Unified Home Summary JSONB
  -- ---------------------------------------------------------------------------
  return pg_catalog.jsonb_build_object(
    'generated_at', public.crm__internal_iso_utc(v_now),
    'today_vn', v_today_vn::text,
    'actor', pg_catalog.jsonb_build_object(
      'app_user_id', v_user.app_user_id,
      'display_name', v_actor_display_name,
      'person_id', case when v_has_person then v_person.person_id else null end,
      'recruiter_id', v_recruiter_id,
      'employee_code', v_employee_code
    ),
    'capabilities', pg_catalog.jsonb_build_object(
      'has_recruitment_reporting_scope', v_has_recruitment_reporting_scope,
      'recruitment_reporting_audience', v_reporting_audience,
      'is_full_admin', v_is_full_admin,
      'is_bod', v_is_bod,
      'can_operate_crm', v_can_operate_crm,
      'can_manage_crm', v_can_manage_crm,
      'can_resolve_crm_disputes', v_can_resolve_crm_disputes,
      'can_admin_crm', v_can_admin_crm,
      'can_view_crm_bod_analytics', v_can_view_crm_bod,
      'can_direct_entry', v_can_direct_entry,
      'is_project_manager', v_is_project_manager,
      'is_project_accountant', v_is_project_accountant,
      'can_approve_leave_and_explanations', v_can_approve_leave,
      'can_review_work_reports', v_can_review_work_reports,
      'can_view_attendance_report', v_can_view_attendance_report,
      'can_view_leave_admin', v_can_view_leave_admin,
      'can_view_vendor_finance', v_can_view_vfin,
      'can_view_vendor_finance_all', (v_can_view_vfin and v_vfin_vis_scope = 'ALL'),
      'can_record_vendor_finance', v_can_record_vfin,
      'can_reconcile_vendor_finance', v_can_reconcile_vfin,
      'can_view_bod_0pii', v_can_view_bod_0pii,
      'can_view_admin', v_can_view_admin,
      'has_work_report_obligations', v_has_work_report_obligations,
      'can_access_leave', v_can_access_leave,
      'allowed_worker_tabs', v_allowed_worker_tabs
    ),
    'cards_status', pg_catalog.jsonb_build_object(
      'profile_banner', v_status_profile,
      'card_crm_operate', v_status_crm_operate,
      'card_crm_manage', v_status_crm_manage,
      'card_recruit_ops', v_status_recruit_ops,
      'card_manager_people', v_status_manager_people,
      'card_attendance_self', v_status_attendance_self,
      'card_partner_finance', v_status_partner_finance,
      'card_admin', v_status_admin,
      'card_bod_0pii', v_status_bod_0pii
    ),
    'profile_banner', v_profile_banner,
    'card_crm_operate', v_card_crm_operate,
    'card_crm_manage', v_card_crm_manage,
    'card_recruit_ops', v_card_recruit_ops,
    'card_manager_people', v_card_manager_people,
    'card_attendance_self', v_card_attendance_self,
    'card_partner_finance', v_card_partner_finance,
    'card_admin', v_card_admin,
    'card_bod_0pii', v_card_bod_0pii
  );
end;
$function$;

revoke all on function public.bi_home_get_summary_v1(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.bi_home_get_summary_v1(uuid, uuid)
  to service_role;

create or replace function public.direct_entry_workforce_reporting_scoped(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_filters jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_audience jsonb;
  v_filters jsonb := coalesce(p_filters, '{}'::jsonb);
  v_mode text;
  v_project_limit_text text;
  v_project_limit integer := 5;
  v_project_cursor_text text;
  v_project_cursor_json jsonb;
  v_cursor_is_unknown boolean;
  v_cursor_eligible integer;
  v_cursor_on integer;
  v_cursor_ever_on integer;
  v_cursor_key text;
  v_from_text text;
  v_to_text text;
  v_as_of_text text;
  v_from date;
  v_to date;
  v_open_as_of date;
  v_as_of_override date;
  v_today date;
  v_as_of date;
  v_as_of_source text;
  v_project text;
  v_recruiter text;
  v_provider text;
  v_employment text;
  v_team_bucket text;
  v_team_code text;
  v_result jsonb;
begin
  v_audience := public.direct_entry_reporting_resolve_audience(p_auth_subject, p_app_user_id);

  if jsonb_typeof(v_filters) <> 'object' then
    raise exception 'invalid reporting filters' using errcode = '22023';
  end if;

  v_mode := lower(coalesce(nullif(btrim(v_filters->>'mode'), ''), 'full'));
  if v_mode not in ('full', 'overview', 'deep', 'project_page') then
    raise exception 'invalid reporting mode' using errcode = '22023';
  end if;

  if v_mode in ('overview', 'deep', 'project_page') and (v_audience->>'audience') <> 'all' then
    raise exception 'workforce reporting mode requires all scope' using errcode = '42501';
  end if;

  v_project_limit_text := nullif(btrim(v_filters->>'project_limit'), '');
  if v_project_limit_text is not null then
    if v_project_limit_text !~ '^\d+$' then
      raise exception 'invalid project_limit' using errcode = '22023';
    end if;
    begin
      v_project_limit := v_project_limit_text::integer;
    exception when others then
      raise exception 'invalid project_limit' using errcode = '22023';
    end;
    if v_project_limit < 1 or v_project_limit > 50 then
      raise exception 'invalid project_limit' using errcode = '22023';
    end if;
  end if;

  v_project_cursor_text := nullif(btrim(v_filters->>'project_cursor'), '');
  if v_project_cursor_text is not null then
    begin
      v_project_cursor_json := pg_catalog.convert_from(pg_catalog.decode(v_project_cursor_text, 'base64'), 'UTF8')::jsonb;
    exception when others then
      raise exception 'invalid project_cursor' using errcode = '22023';
    end;
    if jsonb_typeof(v_project_cursor_json) <> 'object'
       or (v_project_cursor_json->>'u') not in ('0', '1')
       or coalesce(v_project_cursor_json->>'e', '') !~ '^\d+$'
       or coalesce(v_project_cursor_json->>'o', '') !~ '^\d+$'
       or coalesce(v_project_cursor_json->>'v', '') !~ '^\d+$'
       or nullif(btrim(coalesce(v_project_cursor_json->>'k', '')), '') is null then
      raise exception 'invalid project_cursor' using errcode = '22023';
    end if;
    v_cursor_is_unknown := (v_project_cursor_json->>'u') = '1';
    v_cursor_eligible := (v_project_cursor_json->>'e')::integer;
    v_cursor_on := (v_project_cursor_json->>'o')::integer;
    v_cursor_ever_on := (v_project_cursor_json->>'v')::integer;
    v_cursor_key := btrim(v_project_cursor_json->>'k');
  end if;

  v_from_text := nullif(btrim(v_filters->>'from'), '');
  if v_from_text is not null then
    if v_from_text !~ '^\d{4}-\d{2}-\d{2}$' then
      raise exception 'invalid from date' using errcode = '22023';
    end if;
    begin
      v_from := v_from_text::date;
    exception when others then
      raise exception 'invalid from date' using errcode = '22023';
    end;
    if to_char(v_from, 'YYYY-MM-DD') <> v_from_text then
      raise exception 'invalid from date' using errcode = '22023';
    end if;
  end if;

  v_to_text := nullif(btrim(v_filters->>'to'), '');
  if v_to_text is not null then
    if v_to_text !~ '^\d{4}-\d{2}-\d{2}$' then
      raise exception 'invalid to date' using errcode = '22023';
    end if;
    begin
      v_to := v_to_text::date;
    exception when others then
      raise exception 'invalid to date' using errcode = '22023';
    end;
    if to_char(v_to, 'YYYY-MM-DD') <> v_to_text then
      raise exception 'invalid to date' using errcode = '22023';
    end if;
  end if;

  if v_from is not null and v_to is not null and v_from > v_to then
    raise exception 'from must be <= to' using errcode = '22023';
  end if;

  if v_from is not null and v_to is not null then
    v_open_as_of := (v_from - 1);
  end if;

  v_as_of_text := nullif(btrim(v_filters->>'as_of'), '');
  if v_as_of_text is not null then
    if v_as_of_text !~ '^\d{4}-\d{2}-\d{2}$' then
      raise exception 'invalid as_of date' using errcode = '22023';
    end if;
    begin
      v_as_of_override := v_as_of_text::date;
    exception when others then
      raise exception 'invalid as_of date' using errcode = '22023';
    end;
    if to_char(v_as_of_override, 'YYYY-MM-DD') <> v_as_of_text then
      raise exception 'invalid as_of date' using errcode = '22023';
    end if;
  end if;

  v_today := public.direct_entry_authorization_date();
  v_as_of := coalesce(v_as_of_override, v_to, v_today);
  v_as_of_source := case
    when v_as_of_override is not null then 'explicit_as_of'
    when v_to is not null then 'filter_to'
    else 'current_hcm_date'
  end;

  v_project := nullif(btrim(v_filters->>'project'), '');
  v_recruiter := nullif(btrim(v_filters->>'recruiter'), '');
  v_provider := nullif(btrim(v_filters->>'provider'), '');
  v_employment := nullif(btrim(v_filters->>'employment'), '');

  v_team_bucket := nullif(btrim(v_filters->>'team_bucket'), '');
  if v_team_bucket is not null then
    if v_audience->>'audience' = 'own' then
      raise exception 'team bucket not allowed for own scope' using errcode = '42501';
    end if;
    if v_team_bucket = 'unknown' then
      if v_audience->>'audience' <> 'all' then
        raise exception 'unknown team bucket requires all scope' using errcode = '42501';
      end if;
    elsif v_team_bucket like 'team:%' and char_length(v_team_bucket) > 5 then
      v_team_code := substring(v_team_bucket from 6);
      if v_audience->>'audience' = 'team' then
        if not exists (
          select 1
          from public.teams t
          where t.code = v_team_code
            and t.team_id in (
              select (x#>>'{}')::uuid
              from jsonb_array_elements(coalesce(v_audience->'team_ids', '[]'::jsonb)) x
            )
        ) then
          raise exception 'team bucket out of scope' using errcode = '42501';
        end if;
      end if;
    else
      raise exception 'invalid team_bucket filter' using errcode = '22023';
    end if;
  end if;

  -- Lightweight path for `mode = 'overview'`: computes ONLY `snapshot` (2.1) and `transitions` (2.2)
  -- Caller already verified (v_audience->>'audience') = 'all' above, so read scoped episodes once via
  -- direct_entry__internal_workforce_overview_episodes without sorting facts_v01 or re-resolving audience.
  if v_mode = 'overview' then
    if v_from is not null and v_to is not null then
      with scoped_episodes as materialized (
        select ep.entry_id, ep.first_work_date, de.assignment_kind
        from public.direct_entry__internal_workforce_overview_episodes(
          v_project, v_recruiter, v_provider, v_employment, v_team_bucket, v_team_code
        ) ep
        join public.direct_entries de on de.entry_id = ep.entry_id
      ),
      active_events as materialized (
        select
          ev.event_id,
          ev.entry_id,
          ep.first_work_date,
          ev.status,
          ev.effective_date,
          ev.version,
          lag(ev.status) over (
            partition by ev.entry_id
            order by ev.effective_date asc, ev.version asc
          ) as prev_status
        from public.direct_entry_employment_status_events ev
        join scoped_episodes ep on ep.entry_id = ev.entry_id
        where ev.effective_date <= greatest(v_as_of, v_to)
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
          ep.assignment_kind,
          case
            when ep.first_work_date > v_as_of then 'FUTURE'
            when latest_ev.status in ('ON', 'UNCONFIRMED', 'OFF') then latest_ev.status
            else 'UNKNOWN'
          end as as_of_status
        from scoped_episodes ep
        left join latest_as_of_event latest_ev
          on latest_ev.entry_id = ep.entry_id
         and ep.first_work_date <= v_as_of
      ),
      snapshot_agg as (
        select
          count(*) filter (where sr.as_of_status <> 'FUTURE')::int as eligible_episode_total,
          count(*) filter (where sr.as_of_status = 'ON')::int as on_count,
          count(*) filter (where sr.as_of_status = 'UNCONFIRMED')::int as unconfirmed_count,
          count(*) filter (where sr.as_of_status = 'OFF')::int as off_count,
          count(*) filter (where sr.as_of_status = 'UNKNOWN')::int as unknown_count,
          count(*) filter (where sr.as_of_status = 'FUTURE')::int as future_episode_count,
          count(*) filter (where sr.as_of_status = 'ON' and sr.assignment_kind = 'TEMPORARY_LOAN')::int as temporary_loan_on_count
        from snapshot_rows sr
      ),
      period_events as (
        select
          ev.event_id,
          ev.entry_id,
          ev.prev_status,
          ev.status
        from active_events ev
        where ev.first_work_date <= v_to
          and ev.effective_date >= v_from
          and ev.effective_date <= v_to
      ),
      transitions_agg as (
        select
          count(*) filter (where pe.prev_status is null and pe.status in ('ON', 'UNCONFIRMED'))::int as initial_total_event_count,
          count(distinct pe.entry_id) filter (where pe.prev_status is null and pe.status in ('ON', 'UNCONFIRMED'))::int as initial_total_episode_count,
          count(*) filter (where pe.prev_status is null and pe.status = 'ON')::int as initial_on_event_count,
          count(distinct pe.entry_id) filter (where pe.prev_status is null and pe.status = 'ON')::int as initial_on_episode_count,
          count(*) filter (where pe.prev_status is null and pe.status = 'UNCONFIRMED')::int as initial_unconfirmed_event_count,
          count(distinct pe.entry_id) filter (where pe.prev_status is null and pe.status = 'UNCONFIRMED')::int as initial_unconfirmed_episode_count,
          count(*) filter (where pe.prev_status = 'UNCONFIRMED' and pe.status = 'ON')::int as unconfirmed_to_on_event_count,
          count(distinct pe.entry_id) filter (where pe.prev_status = 'UNCONFIRMED' and pe.status = 'ON')::int as unconfirmed_to_on_episode_count,
          count(*) filter (where pe.prev_status = 'UNCONFIRMED' and pe.status = 'OFF')::int as unconfirmed_to_off_event_count,
          count(distinct pe.entry_id) filter (where pe.prev_status = 'UNCONFIRMED' and pe.status = 'OFF')::int as unconfirmed_to_off_episode_count,
          count(*) filter (where pe.prev_status = 'ON' and pe.status = 'OFF')::int as on_to_off_event_count,
          count(distinct pe.entry_id) filter (where pe.prev_status = 'ON' and pe.status = 'OFF')::int as on_to_off_episode_count,
          count(*) filter (where pe.prev_status = 'OFF' and pe.status = 'ON')::int as off_to_on_event_count,
          count(distinct pe.entry_id) filter (where pe.prev_status = 'OFF' and pe.status = 'ON')::int as off_to_on_episode_count,
          count(*) filter (
            where pe.prev_status is not null
              and pe.prev_status <> pe.status
              and not (
                (pe.prev_status = 'UNCONFIRMED' and pe.status in ('ON', 'OFF'))
                or (pe.prev_status = 'ON' and pe.status = 'OFF')
                or (pe.prev_status = 'OFF' and pe.status = 'ON')
              )
          )::int as other_transition_event_count,
          count(distinct pe.entry_id) filter (
            where pe.prev_status is not null
              and pe.prev_status <> pe.status
              and not (
                (pe.prev_status = 'UNCONFIRMED' and pe.status in ('ON', 'OFF'))
                or (pe.prev_status = 'ON' and pe.status = 'OFF')
                or (pe.prev_status = 'OFF' and pe.status = 'ON')
              )
          )::int as other_transition_episode_count,
          count(*) filter (where pe.prev_status is not null and pe.prev_status <> pe.status)::int as total_transition_event_count,
          count(distinct pe.entry_id) filter (where pe.prev_status is not null and pe.prev_status <> pe.status)::int as total_transition_episode_count,
          count(*) filter (where pe.prev_status is not null and pe.prev_status = pe.status)::int as noop_repeat_event_count,
          count(distinct pe.entry_id) filter (where pe.prev_status is not null and pe.prev_status = pe.status)::int as noop_repeat_episode_count
        from period_events pe
      )
      select jsonb_build_object(
        'audience', v_audience,
        'mode', 'overview',
        'snapshot', jsonb_build_object(
          'as_of_date', to_char(v_as_of, 'YYYY-MM-DD'),
          'as_of_source', v_as_of_source,
          'eligible_episode_total', sa.eligible_episode_total,
          'on_count', sa.on_count,
          'unconfirmed_count', sa.unconfirmed_count,
          'off_count', sa.off_count,
          'unknown_count', sa.unknown_count,
          'future_episode_count', sa.future_episode_count,
          'temporary_loan_on_count', sa.temporary_loan_on_count
        ),
        'transitions', jsonb_build_object(
          'applicable', true,
          'reason', null,
          'from_date', to_char(v_from, 'YYYY-MM-DD'),
          'to_date', to_char(v_to, 'YYYY-MM-DD'),
          'initial', jsonb_build_object(
            'total', jsonb_build_object('event_count', ta.initial_total_event_count, 'episode_count', ta.initial_total_episode_count),
            'on', jsonb_build_object('event_count', ta.initial_on_event_count, 'episode_count', ta.initial_on_episode_count),
            'unconfirmed', jsonb_build_object('event_count', ta.initial_unconfirmed_event_count, 'episode_count', ta.initial_unconfirmed_episode_count)
          ),
          'pairs', jsonb_build_object(
            'unconfirmed_to_on', jsonb_build_object('event_count', ta.unconfirmed_to_on_event_count, 'episode_count', ta.unconfirmed_to_on_episode_count),
            'unconfirmed_to_off', jsonb_build_object('event_count', ta.unconfirmed_to_off_event_count, 'episode_count', ta.unconfirmed_to_off_episode_count),
            'on_to_off', jsonb_build_object('event_count', ta.on_to_off_event_count, 'episode_count', ta.on_to_off_episode_count),
            'off_to_on', jsonb_build_object('event_count', ta.off_to_on_event_count, 'episode_count', ta.off_to_on_episode_count),
            'other', jsonb_build_object('event_count', ta.other_transition_event_count, 'episode_count', ta.other_transition_episode_count)
          ),
          'totals', jsonb_build_object(
            'transition_event_count', ta.total_transition_event_count,
            'transition_episode_count', ta.total_transition_episode_count,
            'noop_repeat_event_count', ta.noop_repeat_event_count,
            'noop_repeat_episode_count', ta.noop_repeat_episode_count
          )
        )
      )
      into v_result
      from snapshot_agg sa
      cross join transitions_agg ta;
    else
      with scoped_episodes as materialized (
        select ep.entry_id, ep.first_work_date, de.assignment_kind
        from public.direct_entry__internal_workforce_overview_episodes(
          v_project, v_recruiter, v_provider, v_employment, v_team_bucket, v_team_code
        ) ep
        join public.direct_entries de on de.entry_id = ep.entry_id
      ),
      latest_as_of_event as (
        select distinct on (ev.entry_id)
          ev.entry_id,
          ev.status
        from public.direct_entry_employment_status_events ev
        join scoped_episodes ep on ep.entry_id = ev.entry_id
        where ep.first_work_date <= v_as_of
          and ev.effective_date <= v_as_of
          and not exists (
            select 1
            from public.direct_entry_employment_status_events r
            where r.supersedes_event_id = ev.event_id
          )
        order by ev.entry_id, ev.effective_date desc, ev.version desc
      ),
      snapshot_rows as (
        select
          ep.entry_id,
          ep.assignment_kind,
          case
            when ep.first_work_date > v_as_of then 'FUTURE'
            when latest_ev.status in ('ON', 'UNCONFIRMED', 'OFF') then latest_ev.status
            else 'UNKNOWN'
          end as as_of_status
        from scoped_episodes ep
        left join latest_as_of_event latest_ev
          on latest_ev.entry_id = ep.entry_id
         and ep.first_work_date <= v_as_of
      ),
      snapshot_agg as (
        select
          count(*) filter (where sr.as_of_status <> 'FUTURE')::int as eligible_episode_total,
          count(*) filter (where sr.as_of_status = 'ON')::int as on_count,
          count(*) filter (where sr.as_of_status = 'UNCONFIRMED')::int as unconfirmed_count,
          count(*) filter (where sr.as_of_status = 'OFF')::int as off_count,
          count(*) filter (where sr.as_of_status = 'UNKNOWN')::int as unknown_count,
          count(*) filter (where sr.as_of_status = 'FUTURE')::int as future_episode_count,
          count(*) filter (where sr.as_of_status = 'ON' and sr.assignment_kind = 'TEMPORARY_LOAN')::int as temporary_loan_on_count
        from snapshot_rows sr
      )
      select jsonb_build_object(
        'audience', v_audience,
        'mode', 'overview',
        'snapshot', jsonb_build_object(
          'as_of_date', to_char(v_as_of, 'YYYY-MM-DD'),
          'as_of_source', v_as_of_source,
          'eligible_episode_total', sa.eligible_episode_total,
          'on_count', sa.on_count,
          'unconfirmed_count', sa.unconfirmed_count,
          'off_count', sa.off_count,
          'unknown_count', sa.unknown_count,
          'future_episode_count', sa.future_episode_count,
          'temporary_loan_on_count', sa.temporary_loan_on_count
        ),
        'transitions', jsonb_build_object(
          'applicable', false,
          'reason', case when v_from is null and v_to is null then 'all_time' else 'one_sided' end,
          'from_date', case when v_from is not null then to_char(v_from, 'YYYY-MM-DD') else null end,
          'to_date', case when v_to is not null then to_char(v_to, 'YYYY-MM-DD') else null end
        )
      )
      into v_result
      from snapshot_agg sa;
    end if;

    return v_result;
  end if;
  with authorized as (
    select a.entry_id
    from public.direct_entry_reporting_authorized_entries(p_auth_subject, p_app_user_id) a
  ),
  scoped_episodes as (
    select
      f.entry_id,
      f.first_work_date,
      case
        when nullif(btrim(coalesce(f.recruiter_key, '')), '') is null
          or lower(btrim(f.recruiter_key)) = 'unknown'
        then 'unknown'
        else lower(btrim(f.recruiter_key))
      end as recruiter_dim_key,
      case
        when nullif(btrim(coalesce(f.recruiter_key, '')), '') is null
          or lower(btrim(f.recruiter_key)) = 'unknown'
        then 'Không xác định'
        else coalesce(nullif(btrim(f.recruiter_display), ''), lower(btrim(f.recruiter_key)))
      end as recruiter_dim_display,
      (
        nullif(btrim(coalesce(f.recruiter_key, '')), '') is null
        or lower(btrim(f.recruiter_key)) = 'unknown'
      ) as recruiter_is_unknown,

      case
        when nullif(btrim(coalesce(f.team_code, '')), '') is null
          or lower(btrim(f.team_code)) = 'unknown'
        then 'unknown'
        else lower(btrim(f.team_code))
      end as team_dim_key,
      case
        when nullif(btrim(coalesce(f.team_code, '')), '') is null
          or lower(btrim(f.team_code)) = 'unknown'
        then 'Chưa phân nhóm / Không xác định'
        when f.team_active is false
        then coalesce(nullif(btrim(f.team_display_name), ''), btrim(f.team_code)) || ' (Ngừng hoạt động)'
        else coalesce(nullif(btrim(f.team_display_name), ''), btrim(f.team_code))
      end as team_dim_display,
      (
        nullif(btrim(coalesce(f.team_code, '')), '') is null
        or lower(btrim(f.team_code)) = 'unknown'
      ) as team_is_unknown,
      case
        when nullif(btrim(coalesce(f.team_code, '')), '') is null
          or lower(btrim(f.team_code)) = 'unknown'
        then null::boolean
        else coalesce(f.team_active, true)
      end as team_dim_active,

      case
        when lower(btrim(coalesce(f.provider_type_key, ''))) in ('hrp', 'vendor')
        then lower(btrim(f.provider_type_key))
        else 'unknown'
      end as provider_dim_key,
      case
        when lower(btrim(coalesce(f.provider_type_key, ''))) = 'hrp' then 'HRP'
        when lower(btrim(coalesce(f.provider_type_key, ''))) = 'vendor' then 'Vendor'
        else 'Không xác định'
      end as provider_dim_display,
      (
        lower(btrim(coalesce(f.provider_type_key, ''))) not in ('hrp', 'vendor')
      ) as provider_is_unknown,

      case
        when nullif(btrim(coalesce(f.project_key, '')), '') is null
          or lower(btrim(f.project_key)) = 'unknown'
        then 'unknown'
        else lower(btrim(f.project_key))
      end as project_dim_key,
      case
        when nullif(btrim(coalesce(f.project_key, '')), '') is null
          or lower(btrim(f.project_key)) = 'unknown'
        then 'Không xác định'
        else coalesce(nullif(btrim(f.project_display), ''), lower(btrim(f.project_key)))
      end as project_dim_display,
      (
        nullif(btrim(coalesce(f.project_key, '')), '') is null
        or lower(btrim(f.project_key)) = 'unknown'
      ) as project_is_unknown,
      de.assignment_kind
    from authorized a
    join public.direct_entry_reporting_facts_v01 f on f.entry_id = a.entry_id
    join public.direct_entries de on de.entry_id = f.entry_id
    join public.direct_entry_submissions ds on ds.submission_id = de.submission_id
    where ds.state = 'SUBMITTED'
      and de.deleted_at is null
      and de.voided_at is null
      and (v_project is null or f.project_key = v_project)
      and (v_recruiter is null or f.recruiter_key = v_recruiter)
      and (
        v_provider is null
        or (v_provider = 'hrp_direct' and f.provider_type_key = 'hrp' and de.collaborator_id is null)
        or (v_provider = 'hrp_ctv' and f.provider_type_key = 'hrp' and de.collaborator_id is not null)
        or (v_provider not in ('hrp_direct', 'hrp_ctv') and f.provider_type_key = v_provider)
      )
      and (v_employment is null or f.employment_type_key = v_employment)
      and (
        v_team_bucket is null
        or (v_team_bucket = 'unknown' and f.team_code is null)
        or (v_team_bucket like 'team:%' and f.team_code = v_team_code)
      )
  ),
  active_events as (
    select
      ev.event_id,
      ev.entry_id,
      ev.status,
      ev.effective_date,
      ev.version,
      lag(ev.status) over (
        partition by ev.entry_id
        order by ev.effective_date asc, ev.version asc
      ) as prev_status,
      case
        when ev.status <> 'OFF' then null
        when nullif(btrim(coalesce(ev.leave_reason_text, '')), '') is null then 'missing_or_unknown'
        when lower(btrim(ev.leave_reason_text)) ~ '^(chưa rõ|chua ro|không rõ|khong ro|chưa xác định|chua xac dinh|không xác định|khong xac dinh|chưa biết|chua biet|không biết|khong biet|n/a|na|-|\?|\.+)$'
          or lower(btrim(ev.leave_reason_text)) ~ '(chưa rõ lý do|chua ro ly do|không rõ lý do|khong ro ly do)'
          then 'missing_or_unknown'
        when lower(btrim(ev.leave_reason_text)) ~ '(gia đình|gia dinh|cá nhân|ca nhan|việc riêng|viec rieng|con nhỏ|con nho|chăm con|cham con|chăm bố|cham bo|chăm mẹ|cham me|kết hôn|ket hon|đám cưới|dam cuoi|thai sản|thai san|sinh con|về quê|ve que)'
          then 'personal_or_family'
        when lower(btrim(ev.leave_reason_text)) ~ '(sức khỏe|suc khoe|ốm đau|om dau|bị ốm|bi om|bệnh|benh|tai nạn|tai nan|điều trị|dieu tri|nhập viện|nhap vien|khám bệnh|kham benh|đau lưng|dau lung|dị ứng|di ung|không đủ sức|khong du suc)'
          then 'health'
        when lower(btrim(ev.leave_reason_text)) ~ '(lương|luong|thu nhập|thu nhap|chế độ|che do|phụ cấp|phu cap|thưởng|thuong|bảo hiểm|bao hiem|bhxh|công nợ|cong no|chậm lương|cham luong)'
          then 'compensation_or_benefits'
        when lower(btrim(ev.leave_reason_text)) ~ '(ca đêm|ca dem|xoay ca|tăng ca|tang ca|áp lực|ap luc|nặng nhọc|nang nhoc|vất vả|vat va|môi trường|moi truong|không hợp việc|khong hop viec|không phù hợp|khong phu hop|tiếng ồn|tieng on|đứng nhiều|dung nhieu|công việc nặng|cong viec nang)'
          then 'work_conditions_or_shift'
        when lower(btrim(ev.leave_reason_text)) ~ '(xa nhà|xa nha|đi lại|di lai|chỗ ở|cho o|phòng trọ|phong tro|nhà trọ|nha tro|chuyển chỗ|chuyen cho|chuyển nhà|chuyen nha|xe đưa đón|xe dua don|tuyến xe|tuyen xe|khoảng cách|khoang cach)'
          then 'relocation_or_distance'
        when lower(btrim(ev.leave_reason_text)) ~ '(hết hạn|het han|hết hợp đồng|het hop dong|kết thúc dự án|ket thuc du an|kết thúc đợt|ket thuc dot|hết việc|het viec|giảm sản lượng|giam san luong|cắt giảm|cat giam|hoàn thành đợt|hoan thanh dot|hết thời vụ|het thoi vu)'
          then 'contract_or_project_end'
        when lower(btrim(ev.leave_reason_text)) ~ '(kỷ luật|ky luat|vi phạm|vi pham|tự ý nghỉ|tu y nghi|bỏ việc|bo viec|không báo trước|khong bao truoc|không đạt|khong dat|sa thải|sa thai|nghỉ quá ngày|nghi qua ngay|nội quy|noi quy)'
          then 'discipline_or_performance'
        when lower(btrim(ev.leave_reason_text)) ~ '(đi học|di hoc|nhập học|nhap hoc|nhập ngũ|nhap ngu|nghĩa vụ|nghia vu|chuyển công ty|chuyen cong ty|công việc mới|cong viec moi|tìm việc khác|tim viec khac|đổi nghề|doi nghe)'
          then 'other_career_or_study'
        else 'unclassified_free_text'
      end as leave_reason_category
    from public.direct_entry_employment_status_events ev
    join scoped_episodes ep on ep.entry_id = ev.entry_id
    where not exists (
      select 1
      from public.direct_entry_employment_status_events r
      where r.supersedes_event_id = ev.event_id
    )
  ),
  latest_as_of_event as (
    select distinct on (ev.entry_id)
      ev.entry_id,
      ev.status,
      ev.leave_reason_category
    from active_events ev
    where ev.effective_date <= v_as_of
    order by ev.entry_id, ev.effective_date desc, ev.version desc
  ),
  snapshot_rows as (
    select
      ep.entry_id,
      ep.assignment_kind,
      case
        when ep.first_work_date > v_as_of then 'FUTURE'
        when latest_ev.status in ('ON', 'UNCONFIRMED', 'OFF') then latest_ev.status
        else 'UNKNOWN'
      end as as_of_status,
      case
        when ep.first_work_date <= v_as_of and latest_ev.status = 'OFF'
        then coalesce(latest_ev.leave_reason_category, 'missing_or_unknown')
        else null
      end as as_of_leave_reason_category
    from scoped_episodes ep
    left join latest_as_of_event latest_ev
      on latest_ev.entry_id = ep.entry_id
     and ep.first_work_date <= v_as_of
  ),
  snapshot_agg as (
    select
      count(*) filter (where sr.as_of_status <> 'FUTURE')::int as eligible_episode_total,
      count(*) filter (where sr.as_of_status = 'ON')::int as on_count,
      count(*) filter (where sr.as_of_status = 'UNCONFIRMED')::int as unconfirmed_count,
      count(*) filter (where sr.as_of_status = 'OFF')::int as off_count,
      count(*) filter (where sr.as_of_status = 'UNKNOWN')::int as unknown_count,
      count(*) filter (where sr.as_of_status = 'FUTURE')::int as future_episode_count,
      count(*) filter (where sr.as_of_status = 'ON' and sr.assignment_kind = 'TEMPORARY_LOAN')::int as temporary_loan_on_count
    from snapshot_rows sr
  ),
  period_events as (
    select
      ev.event_id,
      ev.entry_id,
      ev.prev_status,
      ev.status,
      ev.leave_reason_category
    from active_events ev
    join scoped_episodes ep on ep.entry_id = ev.entry_id
    where v_from is not null
      and v_to is not null
      and ep.first_work_date <= v_to
      and ev.effective_date >= v_from
      and ev.effective_date <= v_to
  ),
  transitions_agg as (
    select
      count(*) filter (where pe.prev_status is null and pe.status in ('ON', 'UNCONFIRMED'))::int as initial_total_event_count,
      count(distinct pe.entry_id) filter (where pe.prev_status is null and pe.status in ('ON', 'UNCONFIRMED'))::int as initial_total_episode_count,
      count(*) filter (where pe.prev_status is null and pe.status = 'ON')::int as initial_on_event_count,
      count(distinct pe.entry_id) filter (where pe.prev_status is null and pe.status = 'ON')::int as initial_on_episode_count,
      count(*) filter (where pe.prev_status is null and pe.status = 'UNCONFIRMED')::int as initial_unconfirmed_event_count,
      count(distinct pe.entry_id) filter (where pe.prev_status is null and pe.status = 'UNCONFIRMED')::int as initial_unconfirmed_episode_count,
      count(*) filter (where pe.prev_status = 'UNCONFIRMED' and pe.status = 'ON')::int as unconfirmed_to_on_event_count,
      count(distinct pe.entry_id) filter (where pe.prev_status = 'UNCONFIRMED' and pe.status = 'ON')::int as unconfirmed_to_on_episode_count,
      count(*) filter (where pe.prev_status = 'UNCONFIRMED' and pe.status = 'OFF')::int as unconfirmed_to_off_event_count,
      count(distinct pe.entry_id) filter (where pe.prev_status = 'UNCONFIRMED' and pe.status = 'OFF')::int as unconfirmed_to_off_episode_count,
      count(*) filter (where pe.prev_status = 'ON' and pe.status = 'OFF')::int as on_to_off_event_count,
      count(distinct pe.entry_id) filter (where pe.prev_status = 'ON' and pe.status = 'OFF')::int as on_to_off_episode_count,
      count(*) filter (where pe.prev_status = 'OFF' and pe.status = 'ON')::int as off_to_on_event_count,
      count(distinct pe.entry_id) filter (where pe.prev_status = 'OFF' and pe.status = 'ON')::int as off_to_on_episode_count,
      count(*) filter (
        where pe.prev_status is not null
          and pe.prev_status <> pe.status
          and not (
            (pe.prev_status = 'UNCONFIRMED' and pe.status in ('ON', 'OFF'))
            or (pe.prev_status = 'ON' and pe.status = 'OFF')
            or (pe.prev_status = 'OFF' and pe.status = 'ON')
          )
      )::int as other_transition_event_count,
      count(distinct pe.entry_id) filter (
        where pe.prev_status is not null
          and pe.prev_status <> pe.status
          and not (
            (pe.prev_status = 'UNCONFIRMED' and pe.status in ('ON', 'OFF'))
            or (pe.prev_status = 'ON' and pe.status = 'OFF')
            or (pe.prev_status = 'OFF' and pe.status = 'ON')
          )
      )::int as other_transition_episode_count,
      count(*) filter (where pe.prev_status is not null and pe.prev_status <> pe.status)::int as total_transition_event_count,
      count(distinct pe.entry_id) filter (where pe.prev_status is not null and pe.prev_status <> pe.status)::int as total_transition_episode_count,
      count(*) filter (where pe.prev_status is not null and pe.prev_status = pe.status)::int as noop_repeat_event_count,
      count(distinct pe.entry_id) filter (where pe.prev_status is not null and pe.prev_status = pe.status)::int as noop_repeat_episode_count
    from period_events pe
  ),
  -- WF-02 (2.3): Opening (from - 1 day) & Closing (to) snapshots and per-status balance flows
  latest_open_event as (
    select distinct on (ev.entry_id)
      ev.entry_id,
      ev.status
    from active_events ev
    where v_open_as_of is not null
      and ev.effective_date <= v_open_as_of
    order by ev.entry_id, ev.effective_date desc, ev.version desc
  ),
  opening_snapshot_rows as (
    select
      ep.entry_id,
      ep.first_work_date,
      case
        when v_open_as_of is null then null
        when ep.first_work_date > v_open_as_of then 'FUTURE'
        when open_ev.status in ('ON', 'UNCONFIRMED', 'OFF') then open_ev.status
        else 'UNKNOWN'
      end as open_status
    from scoped_episodes ep
    left join latest_open_event open_ev
      on open_ev.entry_id = ep.entry_id
     and v_open_as_of is not null
     and ep.first_work_date <= v_open_as_of
  ),
  latest_close_event as (
    select distinct on (ev.entry_id)
      ev.entry_id,
      ev.status
    from active_events ev
    where v_to is not null
      and ev.effective_date <= v_to
    order by ev.entry_id, ev.effective_date desc, ev.version desc
  ),
  closing_snapshot_rows as (
    select
      ep.entry_id,
      ep.first_work_date,
      case
        when v_to is null then null
        when ep.first_work_date > v_to then 'FUTURE'
        when close_ev.status in ('ON', 'UNCONFIRMED', 'OFF') then close_ev.status
        else 'UNKNOWN'
      end as close_status
    from scoped_episodes ep
    left join latest_close_event close_ev
      on close_ev.entry_id = ep.entry_id
     and v_to is not null
     and ep.first_work_date <= v_to
  ),
  opening_snapshot_agg as (
    select
      count(*) filter (where osr.open_status is not null and osr.open_status <> 'FUTURE')::int as eligible_episode_total,
      count(*) filter (where osr.open_status = 'ON')::int as on_count,
      count(*) filter (where osr.open_status = 'UNCONFIRMED')::int as unconfirmed_count,
      count(*) filter (where osr.open_status = 'OFF')::int as off_count,
      count(*) filter (where osr.open_status = 'UNKNOWN')::int as unknown_count,
      count(*) filter (where osr.open_status = 'FUTURE')::int as future_episode_count
    from opening_snapshot_rows osr
  ),
  closing_snapshot_agg as (
    select
      count(*) filter (where csr.close_status is not null and csr.close_status <> 'FUTURE')::int as eligible_episode_total,
      count(*) filter (where csr.close_status = 'ON')::int as on_count,
      count(*) filter (where csr.close_status = 'UNCONFIRMED')::int as unconfirmed_count,
      count(*) filter (where csr.close_status = 'OFF')::int as off_count,
      count(*) filter (where csr.close_status = 'UNKNOWN')::int as unknown_count,
      count(*) filter (where csr.close_status = 'FUTURE')::int as future_episode_count
    from closing_snapshot_rows csr
  ),
  latest_pre_period_event as (
    select distinct on (ev.entry_id)
      ev.entry_id,
      ev.event_id,
      ev.status
    from active_events ev
    where v_from is not null
      and v_to is not null
      and ev.effective_date < v_from
    order by ev.entry_id, ev.effective_date desc, ev.version desc
  ),
  first_in_period_event as (
    select distinct on (ev.entry_id)
      ev.entry_id,
      ev.event_id,
      ev.status
    from active_events ev
    where v_from is not null
      and v_to is not null
      and ev.effective_date >= v_from
      and ev.effective_date <= v_to
    order by ev.entry_id, ev.effective_date asc, ev.version asc
  ),
  balance_episode_base as (
    select
      ep.entry_id,
      ep.first_work_date,
      (ep.first_work_date >= v_from) as is_new_in_period,
      case
        when ep.first_work_date < v_from then null
        when pre_ev.status in ('ON', 'UNCONFIRMED', 'OFF') then pre_ev.status
        when first_in_period_ev.status in ('ON', 'UNCONFIRMED', 'OFF') then first_in_period_ev.status
        else 'UNKNOWN'
      end as new_entry_status,
      case
        when ep.first_work_date >= v_from
             and pre_ev.event_id is null
             and first_in_period_ev.event_id is not null then first_in_period_ev.event_id
        else null
      end as consumed_initial_event_id
    from scoped_episodes ep
    left join latest_pre_period_event pre_ev
      on pre_ev.entry_id = ep.entry_id
     and ep.first_work_date >= v_from
    left join first_in_period_event first_in_period_ev
      on first_in_period_ev.entry_id = ep.entry_id
     and ep.first_work_date >= v_from
    where v_from is not null
      and v_to is not null
      and ep.first_work_date <= v_to
  ),
  balance_new_agg as (
    select
      count(*) filter (where b.is_new_in_period)::int as new_total_count,
      count(*) filter (where b.is_new_in_period and b.new_entry_status = 'ON')::int as new_on_count,
      count(*) filter (where b.is_new_in_period and b.new_entry_status = 'UNCONFIRMED')::int as new_unconfirmed_count,
      count(*) filter (where b.is_new_in_period and b.new_entry_status = 'OFF')::int as new_off_count,
      count(*) filter (where b.is_new_in_period and b.new_entry_status = 'UNKNOWN')::int as new_unknown_count
    from balance_episode_base b
  ),
  balance_transition_steps as (
    select
      ev.event_id,
      ev.entry_id,
      case
        when ev.prev_status in ('ON', 'UNCONFIRMED', 'OFF') then ev.prev_status
        else 'UNKNOWN'
      end as from_status,
      case
        when ev.status in ('ON', 'UNCONFIRMED', 'OFF') then ev.status
        else 'UNKNOWN'
      end as to_status
    from balance_episode_base b
    join active_events ev on ev.entry_id = b.entry_id
    where ev.effective_date >= v_from
      and ev.effective_date <= v_to
      and (b.consumed_initial_event_id is null or ev.event_id <> b.consumed_initial_event_id)
  ),
  balance_flows_agg as (
    select
      count(*) filter (where s.from_status <> 'ON' and s.to_status = 'ON')::int as on_trans_in,
      count(*) filter (where s.from_status = 'UNCONFIRMED' and s.to_status = 'ON')::int as on_in_from_unconfirmed,
      count(*) filter (where s.from_status = 'OFF' and s.to_status = 'ON')::int as on_in_from_off,
      count(*) filter (where s.from_status = 'UNKNOWN' and s.to_status = 'ON')::int as on_in_from_unknown,
      count(*) filter (where s.from_status = 'ON' and s.to_status <> 'ON')::int as on_trans_out,
      count(*) filter (where s.from_status = 'ON' and s.to_status = 'OFF')::int as on_out_to_off,
      count(*) filter (where s.from_status = 'ON' and s.to_status = 'UNCONFIRMED')::int as on_out_to_unconfirmed,

      count(*) filter (where s.from_status <> 'UNCONFIRMED' and s.to_status = 'UNCONFIRMED')::int as unconfirmed_trans_in,
      count(*) filter (where s.from_status = 'ON' and s.to_status = 'UNCONFIRMED')::int as unconfirmed_in_from_on,
      count(*) filter (where s.from_status = 'OFF' and s.to_status = 'UNCONFIRMED')::int as unconfirmed_in_from_off,
      count(*) filter (where s.from_status = 'UNKNOWN' and s.to_status = 'UNCONFIRMED')::int as unconfirmed_in_from_unknown,
      count(*) filter (where s.from_status = 'UNCONFIRMED' and s.to_status <> 'UNCONFIRMED')::int as unconfirmed_trans_out,
      count(*) filter (where s.from_status = 'UNCONFIRMED' and s.to_status = 'ON')::int as unconfirmed_out_to_on,
      count(*) filter (where s.from_status = 'UNCONFIRMED' and s.to_status = 'OFF')::int as unconfirmed_out_to_off,

      count(*) filter (where s.from_status <> 'OFF' and s.to_status = 'OFF')::int as off_trans_in,
      count(*) filter (where s.from_status = 'ON' and s.to_status = 'OFF')::int as off_in_from_on,
      count(*) filter (where s.from_status = 'UNCONFIRMED' and s.to_status = 'OFF')::int as off_in_from_unconfirmed,
      count(*) filter (where s.from_status = 'UNKNOWN' and s.to_status = 'OFF')::int as off_in_from_unknown,
      count(*) filter (where s.from_status = 'OFF' and s.to_status <> 'OFF')::int as off_trans_out,
      count(*) filter (where s.from_status = 'OFF' and s.to_status = 'ON')::int as off_out_to_on,
      count(*) filter (where s.from_status = 'OFF' and s.to_status = 'UNCONFIRMED')::int as off_out_to_unconfirmed,

      count(*) filter (where s.from_status <> 'UNKNOWN' and s.to_status = 'UNKNOWN')::int as unknown_trans_in,
      count(*) filter (where s.from_status = 'UNKNOWN' and s.to_status <> 'UNKNOWN')::int as unknown_trans_out,
      count(*) filter (where s.from_status = 'UNKNOWN' and s.to_status = 'ON')::int as unknown_out_to_on,
      count(*) filter (where s.from_status = 'UNKNOWN' and s.to_status = 'UNCONFIRMED')::int as unknown_out_to_unconfirmed,
      count(*) filter (where s.from_status = 'UNKNOWN' and s.to_status = 'OFF')::int as unknown_out_to_off
    from balance_transition_steps s
  ),
  -- WF-02 (2.4) & WF-03 (2.5, 2.6): Distinct state change chain up to v_as_of (collapsing no-op repeats)
  as_of_distinct_state_events as (
    select
      ev.event_id,
      ev.entry_id,
      ev.status,
      ev.effective_date,
      ev.version,
      ev.prev_status,
      lead(ev.effective_date) over (
        partition by ev.entry_id
        order by ev.effective_date asc, ev.version asc
      ) as next_effective_date,
      lead(ev.status) over (
        partition by ev.entry_id
        order by ev.effective_date asc, ev.version asc
      ) as next_status
    from active_events ev
    join scoped_episodes ep on ep.entry_id = ev.entry_id
    where ep.first_work_date <= v_as_of
      and ev.effective_date <= v_as_of
      and (ev.prev_status is null or ev.prev_status <> ev.status)
  ),
  as_of_waiting_intervals as (
    select
      dse.entry_id,
      dse.event_id,
      dse.effective_date as start_date,
      coalesce(dse.next_effective_date, v_as_of) as end_date,
      (dse.next_effective_date is not null) as is_completed,
      dse.next_status,
      greatest(0, (coalesce(dse.next_effective_date, v_as_of) - dse.effective_date)::int) as waiting_days
    from as_of_distinct_state_events dse
    where dse.status = 'UNCONFIRMED'
  ),
  as_of_waiting_episodes as (
    select
      wi.entry_id,
      sr.as_of_status,
      count(*)::int as interval_count,
      sum(wi.waiting_days)::int as total_waiting_days,
      bool_or(wi.is_completed and wi.next_status = 'ON') as placed_to_on
    from as_of_waiting_intervals wi
    join snapshot_rows sr on sr.entry_id = wi.entry_id
    group by wi.entry_id, sr.as_of_status
  ),
  first_as_of_distinct_event as (
    select distinct on (dse.entry_id)
      dse.entry_id,
      dse.status
    from as_of_distinct_state_events dse
    order by dse.entry_id, dse.effective_date asc, dse.version asc
  ),
  as_of_episode_entry_mode as (
    select
      sr.entry_id,
      sr.as_of_status,
      first_ev.status as initial_status,
      (we.entry_id is not null) as had_waiting
    from snapshot_rows sr
    left join first_as_of_distinct_event first_ev on first_ev.entry_id = sr.entry_id
    left join as_of_waiting_episodes we on we.entry_id = sr.entry_id
    where sr.as_of_status <> 'FUTURE'
  ),
  as_of_entry_mode_agg as (
    select
      count(*) filter (where em.had_waiting)::int as waiting_episode_total,
      count(*) filter (where not em.had_waiting and em.initial_status = 'ON')::int as direct_on_episode_count,
      count(*) filter (where not em.had_waiting and em.initial_status = 'OFF')::int as direct_off_episode_count,
      count(*) filter (where not em.had_waiting and em.as_of_status = 'UNKNOWN')::int as unknown_episode_count
    from as_of_episode_entry_mode em
  ),
  as_of_waiting_samples_agg as (
    select
      count(*)::int as all_ep_count,
      coalesce(sum(we.interval_count), 0)::int as all_interval_count,
      coalesce(sum(we.total_waiting_days), 0)::int as all_waiting_days,
      max(we.total_waiting_days)::int as all_max_waiting_days,

      count(*) filter (where we.as_of_status <> 'UNCONFIRMED')::int as completed_ep_count,
      coalesce(sum(we.interval_count) filter (where we.as_of_status <> 'UNCONFIRMED'), 0)::int as completed_interval_count,
      coalesce(sum(we.total_waiting_days) filter (where we.as_of_status <> 'UNCONFIRMED'), 0)::int as completed_waiting_days,
      max(we.total_waiting_days) filter (where we.as_of_status <> 'UNCONFIRMED')::int as completed_max_waiting_days,

      count(*) filter (where we.as_of_status <> 'UNCONFIRMED' and we.placed_to_on)::int as placed_ep_count,
      coalesce(sum(we.interval_count) filter (where we.as_of_status <> 'UNCONFIRMED' and we.placed_to_on), 0)::int as placed_interval_count,
      coalesce(sum(we.total_waiting_days) filter (where we.as_of_status <> 'UNCONFIRMED' and we.placed_to_on), 0)::int as placed_waiting_days,
      max(we.total_waiting_days) filter (where we.as_of_status <> 'UNCONFIRMED' and we.placed_to_on)::int as placed_max_waiting_days,

      count(*) filter (where we.as_of_status <> 'UNCONFIRMED' and not we.placed_to_on)::int as exited_ep_count,
      coalesce(sum(we.interval_count) filter (where we.as_of_status <> 'UNCONFIRMED' and not we.placed_to_on), 0)::int as exited_interval_count,
      coalesce(sum(we.total_waiting_days) filter (where we.as_of_status <> 'UNCONFIRMED' and not we.placed_to_on), 0)::int as exited_waiting_days,
      max(we.total_waiting_days) filter (where we.as_of_status <> 'UNCONFIRMED' and not we.placed_to_on)::int as exited_max_waiting_days,

      count(*) filter (where we.as_of_status = 'UNCONFIRMED')::int as current_ep_count,
      coalesce(sum(we.interval_count) filter (where we.as_of_status = 'UNCONFIRMED'), 0)::int as current_interval_count,
      coalesce(sum(we.total_waiting_days) filter (where we.as_of_status = 'UNCONFIRMED'), 0)::int as current_waiting_days,
      max(we.total_waiting_days) filter (where we.as_of_status = 'UNCONFIRMED')::int as current_max_waiting_days
    from as_of_waiting_episodes we
  ),
  period_distinct_state_events as (
    select
      ev.event_id,
      ev.entry_id,
      ev.status,
      ev.effective_date,
      ev.version,
      lead(ev.effective_date) over (
        partition by ev.entry_id
        order by ev.effective_date asc, ev.version asc
      ) as next_effective_date,
      lead(ev.status) over (
        partition by ev.entry_id
        order by ev.effective_date asc, ev.version asc
      ) as next_status
    from active_events ev
    join scoped_episodes ep on ep.entry_id = ev.entry_id
    where v_from is not null
      and v_to is not null
      and ep.first_work_date <= v_to
      and ev.effective_date <= v_to
      and (ev.prev_status is null or ev.prev_status <> ev.status)
  ),
  period_waiting_intervals as (
    select
      pdse.entry_id,
      pdse.effective_date as start_date,
      coalesce(pdse.next_effective_date, v_to) as end_date,
      pdse.next_effective_date,
      pdse.next_status,
      greatest(0, (coalesce(pdse.next_effective_date, v_to) - pdse.effective_date)::int) as full_interval_waiting_days,
      greatest(
        0,
        (least(coalesce(pdse.next_effective_date, v_to), v_to) - greatest(pdse.effective_date, v_from))::int
      ) as clipped_period_waiting_days,
      (pdse.effective_date <= v_to and coalesce(pdse.next_effective_date, v_to) >= v_from) as overlaps_period,
      (
        pdse.next_effective_date is not null
        and pdse.next_effective_date >= v_from
        and pdse.next_effective_date <= v_to
        and pdse.next_status = 'ON'
      ) as placed_in_period,
      (
        pdse.next_effective_date is not null
        and pdse.next_effective_date >= v_from
        and pdse.next_effective_date <= v_to
        and pdse.next_status = 'OFF'
      ) as exited_in_period
    from period_distinct_state_events pdse
    where pdse.status = 'UNCONFIRMED'
  ),
  period_waiting_agg as (
    select
      count(distinct pwi.entry_id) filter (where pwi.overlaps_period)::int as active_waiting_episode_count,
      coalesce(sum(pwi.clipped_period_waiting_days) filter (where pwi.overlaps_period), 0)::int as in_period_waiting_days,
      count(*) filter (where pwi.placed_in_period)::int as placed_event_count,
      count(distinct pwi.entry_id) filter (where pwi.placed_in_period)::int as placed_episode_count,
      coalesce(sum(pwi.full_interval_waiting_days) filter (where pwi.placed_in_period), 0)::int as placed_total_waiting_days,
      count(*) filter (where pwi.exited_in_period)::int as exited_event_count,
      count(distinct pwi.entry_id) filter (where pwi.exited_in_period)::int as exited_episode_count,
      coalesce(sum(pwi.full_interval_waiting_days) filter (where pwi.exited_in_period), 0)::int as exited_total_waiting_days
    from period_waiting_intervals pwi
  ),
  -- WF-03 (2.5): Active ON tenure / duration intervals and in-period status presence days
  as_of_on_intervals as (
    select
      dse.entry_id,
      dse.event_id,
      dse.effective_date as start_date,
      coalesce(dse.next_effective_date, (v_as_of + 1)) as end_exclusive_date,
      greatest(0, (coalesce(dse.next_effective_date, (v_as_of + 1)) - dse.effective_date)::int) as on_days
    from as_of_distinct_state_events dse
    where dse.status = 'ON'
  ),
  as_of_on_episodes as (
    select
      oi.entry_id,
      sr.as_of_status,
      count(*)::int as interval_count,
      sum(oi.on_days)::int as total_on_days
    from as_of_on_intervals oi
    join snapshot_rows sr on sr.entry_id = oi.entry_id
    group by oi.entry_id, sr.as_of_status
  ),
  as_of_duration_agg as (
    select
      count(*)::int as all_ep_count,
      coalesce(sum(oe.interval_count), 0)::int as all_interval_count,
      coalesce(sum(oe.total_on_days), 0)::int as all_on_days,
      max(oe.total_on_days)::int as all_max_on_days,

      count(*) filter (where oe.as_of_status = 'ON')::int as current_ep_count,
      coalesce(sum(oe.interval_count) filter (where oe.as_of_status = 'ON'), 0)::int as current_interval_count,
      coalesce(sum(oe.total_on_days) filter (where oe.as_of_status = 'ON'), 0)::int as current_on_days,
      max(oe.total_on_days) filter (where oe.as_of_status = 'ON')::int as current_max_on_days,

      count(*) filter (where oe.as_of_status <> 'ON')::int as exited_ep_count,
      coalesce(sum(oe.interval_count) filter (where oe.as_of_status <> 'ON'), 0)::int as exited_interval_count,
      coalesce(sum(oe.total_on_days) filter (where oe.as_of_status <> 'ON'), 0)::int as exited_on_days,
      max(oe.total_on_days) filter (where oe.as_of_status <> 'ON')::int as exited_max_on_days,

      count(*) filter (where oe.total_on_days <= 7)::int as days_0_to_7_count,
      count(*) filter (where oe.total_on_days >= 8 and oe.total_on_days <= 30)::int as days_8_to_30_count,
      count(*) filter (where oe.total_on_days >= 31 and oe.total_on_days <= 90)::int as days_31_to_90_count,
      count(*) filter (where oe.total_on_days >= 91)::int as days_91_plus_count
    from as_of_on_episodes oe
  ),
  period_on_intervals as (
    select
      pdse.entry_id,
      pdse.effective_date as start_date,
      coalesce(pdse.next_effective_date, (v_to + 1)) as end_exclusive_date,
      greatest(
        0,
        (least(coalesce(pdse.next_effective_date, (v_to + 1)), (v_to + 1)) - greatest(pdse.effective_date, v_from))::int
      ) as clipped_period_on_days,
      (
        least(coalesce(pdse.next_effective_date, (v_to + 1)), (v_to + 1))
        > greatest(pdse.effective_date, v_from)
      ) as overlaps_period
    from period_distinct_state_events pdse
    where pdse.status = 'ON'
  ),
  period_presence_agg as (
    select
      count(distinct poi.entry_id) filter (where poi.overlaps_period)::int as active_on_episode_count,
      coalesce(sum(poi.clipped_period_on_days) filter (where poi.overlaps_period), 0)::int as in_period_on_days
    from period_on_intervals poi
  ),
  -- WF-03 (2.6): Early attrition and continuous D7 / D30 / D90 cohort retention from first ON effective_date
  cohort_episodes as (
    select distinct on (dse.entry_id)
      dse.entry_id,
      dse.effective_date as cohort_start_date,
      dse.next_effective_date as first_exit_date,
      (dse.effective_date + 7) as d7_date,
      (dse.effective_date + 30) as d30_date,
      (dse.effective_date + 90) as d90_date
    from as_of_distinct_state_events dse
    where dse.status = 'ON'
    order by dse.entry_id, dse.effective_date asc, dse.version asc
  ),
  retention_agg as (
    select
      count(*)::int as cohort_episode_total,
      count(*) filter (where ce.first_exit_date is null)::int as continuously_retained_count,
      count(*) filter (where ce.first_exit_date is not null)::int as exited_from_on_total,

      count(*) filter (where ce.d7_date <= v_as_of)::int as d7_matured_count,
      count(*) filter (where ce.d7_date > v_as_of)::int as d7_immature_count,
      count(*) filter (
        where ce.d7_date <= v_as_of
          and (ce.first_exit_date is null or ce.first_exit_date > ce.d7_date)
      )::int as d7_retained_count,
      count(*) filter (
        where ce.d7_date <= v_as_of
          and ce.first_exit_date is not null
          and ce.first_exit_date <= ce.d7_date
      )::int as d7_exited_count,

      count(*) filter (where ce.d30_date <= v_as_of)::int as d30_matured_count,
      count(*) filter (where ce.d30_date > v_as_of)::int as d30_immature_count,
      count(*) filter (
        where ce.d30_date <= v_as_of
          and (ce.first_exit_date is null or ce.first_exit_date > ce.d30_date)
      )::int as d30_retained_count,
      count(*) filter (
        where ce.d30_date <= v_as_of
          and ce.first_exit_date is not null
          and ce.first_exit_date <= ce.d30_date
      )::int as d30_exited_count,

      count(*) filter (where ce.d90_date <= v_as_of)::int as d90_matured_count,
      count(*) filter (where ce.d90_date > v_as_of)::int as d90_immature_count,
      count(*) filter (
        where ce.d90_date <= v_as_of
          and (ce.first_exit_date is null or ce.first_exit_date > ce.d90_date)
      )::int as d90_retained_count,
      count(*) filter (
        where ce.d90_date <= v_as_of
          and ce.first_exit_date is not null
          and ce.first_exit_date <= ce.d90_date
      )::int as d90_exited_count
    from cohort_episodes ce
  ),
  period_cohort_episodes as (
    select distinct on (pdse.entry_id)
      pdse.entry_id,
      pdse.effective_date as cohort_start_date,
      pdse.next_effective_date as first_exit_by_to_date
    from period_distinct_state_events pdse
    where pdse.status = 'ON'
    order by pdse.entry_id, pdse.effective_date asc, pdse.version asc
  ),
  period_cohort_agg as (
    select
      count(*) filter (where pce.cohort_start_date >= v_from and pce.cohort_start_date <= v_to)::int as entered_on_count,
      count(*) filter (
        where pce.cohort_start_date >= v_from
          and pce.cohort_start_date <= v_to
          and pce.first_exit_by_to_date is null
      )::int as retained_at_to_count,
      count(*) filter (
        where pce.cohort_start_date >= v_from
          and pce.cohort_start_date <= v_to
          and pce.first_exit_by_to_date is not null
      )::int as exited_by_to_count
    from period_cohort_episodes pce
  ),
  -- WF-04 (2.7): Episode-level quality facts unpivoted across recruiter / team / provider / project
  episode_quality_facts as (
    select
      ep.entry_id,
      sr.as_of_status,
      ep.recruiter_dim_key,
      ep.recruiter_dim_display,
      ep.recruiter_is_unknown,
      ep.team_dim_key,
      ep.team_dim_display,
      ep.team_is_unknown,
      ep.team_dim_active,
      ep.provider_dim_key,
      ep.provider_dim_display,
      ep.provider_is_unknown,
      ep.project_dim_key,
      ep.project_dim_display,
      ep.project_is_unknown,

      (we.entry_id is not null) as had_waiting,
      (we.entry_id is not null and sr.as_of_status <> 'UNCONFIRMED') as completed_waiting,
      (we.entry_id is not null and sr.as_of_status <> 'UNCONFIRMED' and we.placed_to_on) as placed_to_on,
      (we.entry_id is not null and sr.as_of_status <> 'UNCONFIRMED' and not we.placed_to_on) as exited_without_on,
      (we.entry_id is not null and sr.as_of_status = 'UNCONFIRMED') as currently_waiting,
      coalesce(we.total_waiting_days, 0)::int as total_waiting_days,

      (oe.entry_id is not null) as ever_on,
      coalesce(oe.total_on_days, 0)::int as total_on_days,

      (ce.entry_id is not null and ce.first_exit_date is null) as continuously_retained,
      (ce.entry_id is not null and ce.first_exit_date is not null) as exited_from_on,

      (ce.entry_id is not null and ce.d7_date <= v_as_of) as d7_matured,
      (ce.entry_id is not null and ce.d7_date > v_as_of) as d7_immature,
      (
        ce.entry_id is not null
        and ce.d7_date <= v_as_of
        and (ce.first_exit_date is null or ce.first_exit_date > ce.d7_date)
      ) as d7_retained,
      (
        ce.entry_id is not null
        and ce.d7_date <= v_as_of
        and ce.first_exit_date is not null
        and ce.first_exit_date <= ce.d7_date
      ) as d7_exited,

      (ce.entry_id is not null and ce.d30_date <= v_as_of) as d30_matured,
      (ce.entry_id is not null and ce.d30_date > v_as_of) as d30_immature,
      (
        ce.entry_id is not null
        and ce.d30_date <= v_as_of
        and (ce.first_exit_date is null or ce.first_exit_date > ce.d30_date)
      ) as d30_retained,
      (
        ce.entry_id is not null
        and ce.d30_date <= v_as_of
        and ce.first_exit_date is not null
        and ce.first_exit_date <= ce.d30_date
      ) as d30_exited,

      (ce.entry_id is not null and ce.d90_date <= v_as_of) as d90_matured,
      (ce.entry_id is not null and ce.d90_date > v_as_of) as d90_immature,
      (
        ce.entry_id is not null
        and ce.d90_date <= v_as_of
        and (ce.first_exit_date is null or ce.first_exit_date > ce.d90_date)
      ) as d90_retained,
      (
        ce.entry_id is not null
        and ce.d90_date <= v_as_of
        and ce.first_exit_date is not null
        and ce.first_exit_date <= ce.d90_date
      ) as d90_exited
    from scoped_episodes ep
    join snapshot_rows sr on sr.entry_id = ep.entry_id
    left join as_of_waiting_episodes we on we.entry_id = ep.entry_id
    left join as_of_on_episodes oe on oe.entry_id = ep.entry_id
    left join cohort_episodes ce on ce.entry_id = ep.entry_id
    where sr.as_of_status <> 'FUTURE'
  ),
  dimension_episode_rows as (
    select
      dim.dim_kind,
      dim.dim_key,
      dim.dim_display,
      dim.is_unknown,
      dim.dim_active,
      eqf.as_of_status,
      eqf.had_waiting,
      eqf.completed_waiting,
      eqf.placed_to_on,
      eqf.exited_without_on,
      eqf.currently_waiting,
      eqf.total_waiting_days,
      eqf.ever_on,
      eqf.total_on_days,
      eqf.continuously_retained,
      eqf.exited_from_on,
      eqf.d7_matured,
      eqf.d7_immature,
      eqf.d7_retained,
      eqf.d7_exited,
      eqf.d30_matured,
      eqf.d30_immature,
      eqf.d30_retained,
      eqf.d30_exited,
      eqf.d90_matured,
      eqf.d90_immature,
      eqf.d90_retained,
      eqf.d90_exited
    from episode_quality_facts eqf
    cross join lateral (
      values
        ('recruiter', eqf.recruiter_dim_key, eqf.recruiter_dim_display, eqf.recruiter_is_unknown, null::boolean),
        ('team', eqf.team_dim_key, eqf.team_dim_display, eqf.team_is_unknown, eqf.team_dim_active),
        ('provider', eqf.provider_dim_key, eqf.provider_dim_display, eqf.provider_is_unknown, null::boolean),
        ('project', eqf.project_dim_key, eqf.project_dim_display, eqf.project_is_unknown, null::boolean)
    ) as dim(dim_kind, dim_key, dim_display, is_unknown, dim_active)
  ),
  dimension_bucket_agg as (
    select
      der.dim_kind,
      der.dim_key,
      max(der.dim_display collate "C") as dim_display,
      der.is_unknown,
      bool_and(der.dim_active) as dim_active,
      count(*)::int as eligible_episode_count,
      count(*) filter (where der.as_of_status = 'ON')::int as on_count,
      count(*) filter (where der.as_of_status = 'UNCONFIRMED')::int as unconfirmed_count,
      count(*) filter (where der.as_of_status = 'OFF')::int as off_count,
      count(*) filter (where der.as_of_status = 'UNKNOWN')::int as unknown_count,

      count(*) filter (where der.had_waiting)::int as waiting_episode_count,
      count(*) filter (where der.completed_waiting)::int as completed_waiting_episode_count,
      count(*) filter (where der.placed_to_on)::int as placed_to_on_episode_count,
      count(*) filter (where der.exited_without_on)::int as exited_without_on_episode_count,
      count(*) filter (where der.currently_waiting)::int as currently_waiting_episode_count,
      coalesce(sum(der.total_waiting_days) filter (where der.had_waiting), 0)::int as total_waiting_days,

      count(*) filter (where der.ever_on)::int as ever_on_episode_count,
      count(*) filter (where der.as_of_status <> 'UNKNOWN' and not der.ever_on)::int as never_on_episode_count,
      count(*) filter (where der.continuously_retained)::int as continuously_retained_count,
      count(*) filter (where der.exited_from_on)::int as exited_from_on_count,
      coalesce(sum(der.total_on_days) filter (where der.ever_on), 0)::int as total_on_days,

      count(*) filter (where der.d7_matured)::int as d7_matured_count,
      count(*) filter (where der.d7_immature)::int as d7_immature_count,
      count(*) filter (where der.d7_retained)::int as d7_retained_count,
      count(*) filter (where der.d7_exited)::int as d7_exited_count,

      count(*) filter (where der.d30_matured)::int as d30_matured_count,
      count(*) filter (where der.d30_immature)::int as d30_immature_count,
      count(*) filter (where der.d30_retained)::int as d30_retained_count,
      count(*) filter (where der.d30_exited)::int as d30_exited_count,

      count(*) filter (where der.d90_matured)::int as d90_matured_count,
      count(*) filter (where der.d90_immature)::int as d90_immature_count,
      count(*) filter (where der.d90_retained)::int as d90_retained_count,
      count(*) filter (where der.d90_exited)::int as d90_exited_count
    from dimension_episode_rows der
    group by der.dim_kind, der.dim_key, der.is_unknown
  ),
  dimension_bucket_json as (
    select
      dba.*,
      jsonb_build_object(
        'key', dba.dim_key,
        'display', dba.dim_display,
        'is_unknown', dba.is_unknown,
        'active', dba.dim_active,
        'eligible_episode_count', dba.eligible_episode_count,
        'on_count', dba.on_count,
        'unconfirmed_count', dba.unconfirmed_count,
        'off_count', dba.off_count,
        'unknown_count', dba.unknown_count,
        'waiting_episode_count', dba.waiting_episode_count,
        'completed_waiting_episode_count', dba.completed_waiting_episode_count,
        'placed_to_on_episode_count', dba.placed_to_on_episode_count,
        'exited_without_on_episode_count', dba.exited_without_on_episode_count,
        'currently_waiting_episode_count', dba.currently_waiting_episode_count,
        'total_waiting_days', dba.total_waiting_days,
        'ever_on_episode_count', dba.ever_on_episode_count,
        'never_on_episode_count', dba.never_on_episode_count,
        'continuously_retained_count', dba.continuously_retained_count,
        'exited_from_on_count', dba.exited_from_on_count,
        'total_on_days', dba.total_on_days,
        'checkpoints', jsonb_build_object(
          'd7', jsonb_build_object(
            'checkpoint_days', 7,
            'matured_count', dba.d7_matured_count,
            'immature_count', dba.d7_immature_count,
            'retained_count', dba.d7_retained_count,
            'exited_count', dba.d7_exited_count
          ),
          'd30', jsonb_build_object(
            'checkpoint_days', 30,
            'matured_count', dba.d30_matured_count,
            'immature_count', dba.d30_immature_count,
            'retained_count', dba.d30_retained_count,
            'exited_count', dba.d30_exited_count
          ),
          'd90', jsonb_build_object(
            'checkpoint_days', 90,
            'matured_count', dba.d90_matured_count,
            'immature_count', dba.d90_immature_count,
            'retained_count', dba.d90_retained_count,
            'exited_count', dba.d90_exited_count
          )
        )
      ) as bucket_json,
      pg_catalog.translate(
        pg_catalog.encode(
          pg_catalog.convert_to(
            jsonb_build_object(
              'u', case when dba.is_unknown then 1 else 0 end,
              'e', dba.eligible_episode_count,
              'o', dba.on_count,
              'v', dba.ever_on_episode_count,
              'k', dba.dim_key
            )::text,
            'UTF8'
          ),
          'base64'
        ),
        E'\n\r',
        ''
      ) as cursor_token
    from dimension_bucket_agg dba
  ),
  project_buckets_after_cursor as (
    select
      dbj.*,
      row_number() over (
        order by
          dbj.is_unknown asc,
          dbj.eligible_episode_count desc,
          dbj.on_count desc,
          dbj.ever_on_episode_count desc,
          dbj.dim_key collate "C" asc
      )::int as page_rn,
      count(*) over ()::int as remaining_count
    from dimension_bucket_json dbj
    where dbj.dim_kind = 'project'
      and (
        v_project_cursor_text is null
        or (dbj.is_unknown > v_cursor_is_unknown)
        or (dbj.is_unknown = v_cursor_is_unknown and dbj.eligible_episode_count < v_cursor_eligible)
        or (dbj.is_unknown = v_cursor_is_unknown and dbj.eligible_episode_count = v_cursor_eligible and dbj.on_count < v_cursor_on)
        or (
          dbj.is_unknown = v_cursor_is_unknown
          and dbj.eligible_episode_count = v_cursor_eligible
          and dbj.on_count = v_cursor_on
          and dbj.ever_on_episode_count < v_cursor_ever_on
        )
        or (
          dbj.is_unknown = v_cursor_is_unknown
          and dbj.eligible_episode_count = v_cursor_eligible
          and dbj.on_count = v_cursor_on
          and dbj.ever_on_episode_count = v_cursor_ever_on
          and (dbj.dim_key collate "C") > (v_cursor_key collate "C")
        )
      )
  ),
  project_attention_candidates as (
    select
      (
        select dbj.bucket_json
        from dimension_bucket_json dbj
        where dbj.dim_kind = 'project'
          and dbj.d30_matured_count >= 3
        order by
          (dbj.d30_retained_count::numeric / dbj.d30_matured_count::numeric) asc,
          dbj.d30_exited_count desc,
          dbj.d30_matured_count desc,
          dbj.dim_key collate "C" asc
        limit 1
      ) as lowest_d30_bucket,
      (
        select dbj.bucket_json
        from dimension_bucket_json dbj
        where dbj.dim_kind = 'project'
          and dbj.waiting_episode_count >= 3
        order by
          (dbj.total_waiting_days::numeric / dbj.waiting_episode_count::numeric) desc,
          dbj.total_waiting_days desc,
          dbj.currently_waiting_episode_count desc,
          dbj.dim_key collate "C" asc
        limit 1
      ) as highest_waiting_bucket
  ),
  project_page_agg as (
    select
      coalesce((select count(*)::int from dimension_bucket_json dbj where dbj.dim_kind = 'project'), 0) as total_count,
      coalesce(max(pbac.remaining_count), 0)::int > v_project_limit as has_more,
      max(pbac.cursor_token) filter (where pbac.remaining_count > v_project_limit and pbac.page_rn = v_project_limit) as next_cursor,
      coalesce(
        jsonb_agg(
          pbac.bucket_json
          order by
            pbac.is_unknown asc,
            pbac.eligible_episode_count desc,
            pbac.on_count desc,
            pbac.ever_on_episode_count desc,
            pbac.dim_key collate "C" asc
        ) filter (where pbac.page_rn <= v_project_limit),
        '[]'::jsonb
      ) as page_rows,
      (
        select jsonb_build_object(
          'known_episode_count', coalesce(sum(dbj.eligible_episode_count) filter (where not dbj.is_unknown), 0)::int,
          'unknown_episode_count', coalesce(sum(dbj.eligible_episode_count) filter (where dbj.is_unknown), 0)::int,
          'eligible_episode_count', coalesce(sum(dbj.eligible_episode_count), 0)::int,
          'on_count', coalesce(sum(dbj.on_count), 0)::int,
          'unconfirmed_count', coalesce(sum(dbj.unconfirmed_count), 0)::int,
          'off_count', coalesce(sum(dbj.off_count), 0)::int,
          'unknown_count', coalesce(sum(dbj.unknown_count), 0)::int,
          'waiting_episode_count', coalesce(sum(dbj.waiting_episode_count), 0)::int,
          'completed_waiting_episode_count', coalesce(sum(dbj.completed_waiting_episode_count), 0)::int,
          'placed_to_on_episode_count', coalesce(sum(dbj.placed_to_on_episode_count), 0)::int,
          'exited_without_on_episode_count', coalesce(sum(dbj.exited_without_on_episode_count), 0)::int,
          'currently_waiting_episode_count', coalesce(sum(dbj.currently_waiting_episode_count), 0)::int,
          'total_waiting_days', coalesce(sum(dbj.total_waiting_days), 0)::int,
          'ever_on_episode_count', coalesce(sum(dbj.ever_on_episode_count), 0)::int,
          'never_on_episode_count', coalesce(sum(dbj.never_on_episode_count), 0)::int,
          'continuously_retained_count', coalesce(sum(dbj.continuously_retained_count), 0)::int,
          'exited_from_on_count', coalesce(sum(dbj.exited_from_on_count), 0)::int,
          'total_on_days', coalesce(sum(dbj.total_on_days), 0)::int,
          'd7_matured_count', coalesce(sum(dbj.d7_matured_count), 0)::int,
          'd7_immature_count', coalesce(sum(dbj.d7_immature_count), 0)::int,
          'd7_retained_count', coalesce(sum(dbj.d7_retained_count), 0)::int,
          'd7_exited_count', coalesce(sum(dbj.d7_exited_count), 0)::int,
          'd30_matured_count', coalesce(sum(dbj.d30_matured_count), 0)::int,
          'd30_immature_count', coalesce(sum(dbj.d30_immature_count), 0)::int,
          'd30_retained_count', coalesce(sum(dbj.d30_retained_count), 0)::int,
          'd30_exited_count', coalesce(sum(dbj.d30_exited_count), 0)::int,
          'd90_matured_count', coalesce(sum(dbj.d90_matured_count), 0)::int,
          'd90_immature_count', coalesce(sum(dbj.d90_immature_count), 0)::int,
          'd90_retained_count', coalesce(sum(dbj.d90_retained_count), 0)::int,
          'd90_exited_count', coalesce(sum(dbj.d90_exited_count), 0)::int
        )
        from dimension_bucket_json dbj
        where dbj.dim_kind = 'project'
      ) as reconciliation_totals,
      (
        select jsonb_build_object(
          'lowest_d30_bucket', pac.lowest_d30_bucket,
          'highest_waiting_bucket', pac.highest_waiting_bucket
        )
        from project_attention_candidates pac
      ) as attention_candidates
    from project_buckets_after_cursor pbac
  ),
  dimension_json_agg as (
    select
      coalesce(
        jsonb_agg(
          dbj.bucket_json
          order by
            dbj.is_unknown asc,
            dbj.eligible_episode_count desc,
            dbj.on_count desc,
            dbj.ever_on_episode_count desc,
            dbj.dim_key collate "C" asc
        ) filter (where dbj.dim_kind = 'recruiter'),
        '[]'::jsonb
      ) as by_recruiter,
      coalesce(
        jsonb_agg(
          dbj.bucket_json
          order by
            dbj.is_unknown asc,
            dbj.eligible_episode_count desc,
            dbj.on_count desc,
            dbj.ever_on_episode_count desc,
            dbj.dim_key collate "C" asc
        ) filter (where dbj.dim_kind = 'team'),
        '[]'::jsonb
      ) as by_team,
      coalesce(
        jsonb_agg(
          dbj.bucket_json
          order by
            dbj.is_unknown asc,
            dbj.eligible_episode_count desc,
            dbj.on_count desc,
            dbj.ever_on_episode_count desc,
            dbj.dim_key collate "C" asc
        ) filter (where dbj.dim_kind = 'provider'),
        '[]'::jsonb
      ) as by_provider,
      coalesce(
        jsonb_agg(
          dbj.bucket_json
          order by
            dbj.is_unknown asc,
            dbj.eligible_episode_count desc,
            dbj.on_count desc,
            dbj.ever_on_episode_count desc,
            dbj.dim_key collate "C" asc
        ) filter (where dbj.dim_kind = 'project'),
        '[]'::jsonb
      ) as by_project_full
    from dimension_bucket_json dbj
  ),
  -- WF-04 (2.8): Leave reason analysis at as_of and in period [v_from, v_to]
  leave_reason_catalog(category_key, sort_order, kind) as (
    values
      ('personal_or_family', 1, 'standardized'),
      ('health', 2, 'standardized'),
      ('compensation_or_benefits', 3, 'standardized'),
      ('work_conditions_or_shift', 4, 'standardized'),
      ('relocation_or_distance', 5, 'standardized'),
      ('contract_or_project_end', 6, 'standardized'),
      ('discipline_or_performance', 7, 'standardized'),
      ('other_career_or_study', 8, 'standardized'),
      ('unclassified_free_text', 9, 'unclassified_free_text'),
      ('missing_or_unknown', 10, 'missing_or_unknown')
  ),
  as_of_off_episodes as (
    select
      sr.entry_id,
      coalesce(sr.as_of_leave_reason_category, 'missing_or_unknown') as category_key,
      (oe.entry_id is not null) as ever_on
    from snapshot_rows sr
    left join as_of_on_episodes oe on oe.entry_id = sr.entry_id
    where sr.as_of_status = 'OFF'
  ),
  as_of_leave_reason_by_cat as (
    select
      lrc.category_key,
      lrc.sort_order,
      lrc.kind,
      count(aoe.entry_id)::int as episode_count,
      count(aoe.entry_id) filter (where aoe.ever_on)::int as from_on_count,
      count(aoe.entry_id) filter (where not aoe.ever_on)::int as from_unconfirmed_without_on_count
    from leave_reason_catalog lrc
    left join as_of_off_episodes aoe on aoe.category_key = lrc.category_key
    group by lrc.category_key, lrc.sort_order, lrc.kind
  ),
  as_of_leave_reason_agg as (
    select
      coalesce(sum(c.episode_count), 0)::int as off_episode_total,
      coalesce(sum(c.episode_count) filter (where c.kind = 'standardized'), 0)::int as standardized_episode_count,
      coalesce(sum(c.episode_count) filter (where c.kind = 'unclassified_free_text'), 0)::int as unclassified_free_text_episode_count,
      coalesce(sum(c.episode_count) filter (where c.kind = 'missing_or_unknown'), 0)::int as missing_reason_episode_count,
      coalesce(
        jsonb_agg(
          jsonb_build_object(
            'key', c.category_key,
            'kind', c.kind,
            'episode_count', c.episode_count,
            'from_on_count', c.from_on_count,
            'from_unconfirmed_without_on_count', c.from_unconfirmed_without_on_count
          )
          order by c.sort_order asc
        ),
        '[]'::jsonb
      ) as by_category
    from as_of_leave_reason_by_cat c
  ),
  period_off_transitions as (
    select
      pe.event_id,
      pe.entry_id,
      pe.prev_status,
      coalesce(pe.leave_reason_category, 'missing_or_unknown') as category_key
    from period_events pe
    where pe.prev_status is not null
      and pe.prev_status <> pe.status
      and pe.status = 'OFF'
  ),
  period_leave_reason_by_cat as (
    select
      lrc.category_key,
      lrc.sort_order,
      lrc.kind,
      count(pot.event_id)::int as event_count,
      count(distinct pot.entry_id)::int as episode_count,
      count(pot.event_id) filter (where pot.prev_status = 'ON')::int as on_to_off_event_count,
      count(pot.event_id) filter (where pot.prev_status = 'UNCONFIRMED')::int as unconfirmed_to_off_event_count
    from leave_reason_catalog lrc
    left join period_off_transitions pot on pot.category_key = lrc.category_key
    group by lrc.category_key, lrc.sort_order, lrc.kind
  ),
  period_leave_reason_totals as (
    select
      count(*)::int as off_transition_event_total,
      count(distinct pot.entry_id)::int as off_transition_episode_total,
      count(*) filter (where pot.prev_status = 'ON')::int as on_to_off_event_total,
      count(*) filter (where pot.prev_status = 'UNCONFIRMED')::int as unconfirmed_to_off_event_total
    from period_off_transitions pot
  ),
  period_leave_reason_agg as (
    select
      coalesce(sum(c.event_count) filter (where c.kind = 'standardized'), 0)::int as standardized_event_count,
      coalesce(sum(c.event_count) filter (where c.kind = 'unclassified_free_text'), 0)::int as unclassified_free_text_event_count,
      coalesce(sum(c.event_count) filter (where c.kind = 'missing_or_unknown'), 0)::int as missing_reason_event_count,
      coalesce(
        jsonb_agg(
          jsonb_build_object(
            'key', c.category_key,
            'kind', c.kind,
            'event_count', c.event_count,
            'episode_count', c.episode_count,
            'on_to_off_event_count', c.on_to_off_event_count,
            'unconfirmed_to_off_event_count', c.unconfirmed_to_off_event_count
          )
          order by c.sort_order asc
        ),
        '[]'::jsonb
      ) as by_category
    from period_leave_reason_by_cat c
  )
  select case
    when v_mode = 'project_page' then
      jsonb_build_object(
        'audience', v_audience,
        'mode', 'project_page',
        'by_project_page', jsonb_build_object(
          'as_of_date', to_char(v_as_of, 'YYYY-MM-DD'),
          'as_of_source', v_as_of_source,
          'total_count', ppa_proj.total_count,
          'page_size', v_project_limit,
          'has_more', ppa_proj.has_more,
          'next_cursor', ppa_proj.next_cursor,
          'rows', ppa_proj.page_rows
        )
      )
    else
      jsonb_build_object(
        'audience', v_audience,
        'snapshot', jsonb_build_object(
          'as_of_date', to_char(v_as_of, 'YYYY-MM-DD'),
          'as_of_source', v_as_of_source,
          'eligible_episode_total', sa.eligible_episode_total,
          'on_count', sa.on_count,
          'unconfirmed_count', sa.unconfirmed_count,
          'off_count', sa.off_count,
          'unknown_count', sa.unknown_count,
          'future_episode_count', sa.future_episode_count,
          'temporary_loan_on_count', sa.temporary_loan_on_count
        ),
        'transitions', case
          when v_from is not null and v_to is not null then
            jsonb_build_object(
              'applicable', true,
              'reason', null,
              'from_date', to_char(v_from, 'YYYY-MM-DD'),
              'to_date', to_char(v_to, 'YYYY-MM-DD'),
              'initial', jsonb_build_object(
                'total', jsonb_build_object('event_count', ta.initial_total_event_count, 'episode_count', ta.initial_total_episode_count),
                'on', jsonb_build_object('event_count', ta.initial_on_event_count, 'episode_count', ta.initial_on_episode_count),
                'unconfirmed', jsonb_build_object('event_count', ta.initial_unconfirmed_event_count, 'episode_count', ta.initial_unconfirmed_episode_count)
              ),
              'pairs', jsonb_build_object(
                'unconfirmed_to_on', jsonb_build_object('event_count', ta.unconfirmed_to_on_event_count, 'episode_count', ta.unconfirmed_to_on_episode_count),
                'unconfirmed_to_off', jsonb_build_object('event_count', ta.unconfirmed_to_off_event_count, 'episode_count', ta.unconfirmed_to_off_episode_count),
                'on_to_off', jsonb_build_object('event_count', ta.on_to_off_event_count, 'episode_count', ta.on_to_off_episode_count),
                'off_to_on', jsonb_build_object('event_count', ta.off_to_on_event_count, 'episode_count', ta.off_to_on_episode_count),
                'other', jsonb_build_object('event_count', ta.other_transition_event_count, 'episode_count', ta.other_transition_episode_count)
              ),
              'totals', jsonb_build_object(
                'transition_event_count', ta.total_transition_event_count,
                'transition_episode_count', ta.total_transition_episode_count,
                'noop_repeat_event_count', ta.noop_repeat_event_count,
                'noop_repeat_episode_count', ta.noop_repeat_episode_count
              )
            )
          else
            jsonb_build_object(
              'applicable', false,
              'reason', case when v_from is null and v_to is null then 'all_time' else 'one_sided' end,
              'from_date', case when v_from is not null then to_char(v_from, 'YYYY-MM-DD') else null end,
              'to_date', case when v_to is not null then to_char(v_to, 'YYYY-MM-DD') else null end
            )
        end,
        'balance', case
          when v_from is not null and v_to is not null then
            jsonb_build_object(
              'applicable', true,
              'reason', null,
              'from_date', to_char(v_from, 'YYYY-MM-DD'),
              'to_date', to_char(v_to, 'YYYY-MM-DD'),
              'opening_as_of_date', to_char(v_open_as_of, 'YYYY-MM-DD'),
              'closing_as_of_date', to_char(v_to, 'YYYY-MM-DD'),
              'opening_snapshot', jsonb_build_object(
                'as_of_date', to_char(v_open_as_of, 'YYYY-MM-DD'),
                'as_of_source', 'explicit_as_of',
                'eligible_episode_total', osa.eligible_episode_total,
                'on_count', osa.on_count,
                'unconfirmed_count', osa.unconfirmed_count,
                'off_count', osa.off_count,
                'unknown_count', osa.unknown_count,
                'future_episode_count', osa.future_episode_count
              ),
              'closing_snapshot', jsonb_build_object(
                'as_of_date', to_char(v_to, 'YYYY-MM-DD'),
                'as_of_source', 'filter_to',
                'eligible_episode_total', csa.eligible_episode_total,
                'on_count', csa.on_count,
                'unconfirmed_count', csa.unconfirmed_count,
                'off_count', csa.off_count,
                'unknown_count', csa.unknown_count,
                'future_episode_count', csa.future_episode_count
              ),
              'new_episodes_in_period', jsonb_build_object(
                'total', bna.new_total_count,
                'initial_on', bna.new_on_count,
                'initial_unconfirmed', bna.new_unconfirmed_count,
                'initial_off', bna.new_off_count,
                'initial_unknown', bna.new_unknown_count
              ),
              'by_status', jsonb_build_object(
                'on', jsonb_build_object(
                  'opening_count', osa.on_count,
                  'new_episode_inflow_count', bna.new_on_count,
                  'transition_inflow_count', bfa.on_trans_in,
                  'transition_inflow_by_source', jsonb_build_object(
                    'from_on', 0,
                    'from_unconfirmed', bfa.on_in_from_unconfirmed,
                    'from_off', bfa.on_in_from_off,
                    'from_unknown', bfa.on_in_from_unknown
                  ),
                  'total_inflow_count', bna.new_on_count + bfa.on_trans_in,
                  'outflow_count', bfa.on_trans_out,
                  'outflow_by_target', jsonb_build_object(
                    'to_on', 0,
                    'to_unconfirmed', bfa.on_out_to_unconfirmed,
                    'to_off', bfa.on_out_to_off
                  ),
                  'net_change', (bna.new_on_count + bfa.on_trans_in) - bfa.on_trans_out,
                  'closing_count', csa.on_count
                ),
                'unconfirmed', jsonb_build_object(
                  'opening_count', osa.unconfirmed_count,
                  'new_episode_inflow_count', bna.new_unconfirmed_count,
                  'transition_inflow_count', bfa.unconfirmed_trans_in,
                  'transition_inflow_by_source', jsonb_build_object(
                    'from_on', bfa.unconfirmed_in_from_on,
                    'from_unconfirmed', 0,
                    'from_off', bfa.unconfirmed_in_from_off,
                    'from_unknown', bfa.unconfirmed_in_from_unknown
                  ),
                  'total_inflow_count', bna.new_unconfirmed_count + bfa.unconfirmed_trans_in,
                  'outflow_count', bfa.unconfirmed_trans_out,
                  'outflow_by_target', jsonb_build_object(
                    'to_on', bfa.unconfirmed_out_to_on,
                    'to_unconfirmed', 0,
                    'to_off', bfa.unconfirmed_out_to_off
                  ),
                  'net_change', (bna.new_unconfirmed_count + bfa.unconfirmed_trans_in) - bfa.unconfirmed_trans_out,
                  'closing_count', csa.unconfirmed_count
                ),
                'off', jsonb_build_object(
                  'opening_count', osa.off_count,
                  'new_episode_inflow_count', bna.new_off_count,
                  'transition_inflow_count', bfa.off_trans_in,
                  'transition_inflow_by_source', jsonb_build_object(
                    'from_on', bfa.off_in_from_on,
                    'from_unconfirmed', bfa.off_in_from_unconfirmed,
                    'from_off', 0,
                    'from_unknown', bfa.off_in_from_unknown
                  ),
                  'total_inflow_count', bna.new_off_count + bfa.off_trans_in,
                  'outflow_count', bfa.off_trans_out,
                  'outflow_by_target', jsonb_build_object(
                    'to_on', bfa.off_out_to_on,
                    'to_unconfirmed', bfa.off_out_to_unconfirmed,
                    'to_off', 0
                  ),
                  'net_change', (bna.new_off_count + bfa.off_trans_in) - bfa.off_trans_out,
                  'closing_count', csa.off_count
                ),
                'unknown', jsonb_build_object(
                  'opening_count', osa.unknown_count,
                  'new_episode_inflow_count', bna.new_unknown_count,
                  'transition_inflow_count', bfa.unknown_trans_in,
                  'transition_inflow_by_source', jsonb_build_object(
                    'from_on', 0,
                    'from_unconfirmed', 0,
                    'from_off', 0,
                    'from_unknown', 0
                  ),
                  'total_inflow_count', bna.new_unknown_count + bfa.unknown_trans_in,
                  'outflow_count', bfa.unknown_trans_out,
                  'outflow_by_target', jsonb_build_object(
                    'to_on', bfa.unknown_out_to_on,
                    'to_unconfirmed', bfa.unknown_out_to_unconfirmed,
                    'to_off', bfa.unknown_out_to_off
                  ),
                  'net_change', (bna.new_unknown_count + bfa.unknown_trans_in) - bfa.unknown_trans_out,
                  'closing_count', csa.unknown_count
                )
              ),
              'totals', jsonb_build_object(
                'opening_eligible_total', osa.eligible_episode_total,
                'new_episode_total', bna.new_total_count,
                'transition_inflow_total', bfa.on_trans_in + bfa.unconfirmed_trans_in + bfa.off_trans_in + bfa.unknown_trans_in,
                'transition_outflow_total', bfa.on_trans_out + bfa.unconfirmed_trans_out + bfa.off_trans_out + bfa.unknown_trans_out,
                'net_eligible_change', bna.new_total_count,
                'closing_eligible_total', csa.eligible_episode_total
              )
            )
          else
            jsonb_build_object(
              'applicable', false,
              'reason', case when v_from is null and v_to is null then 'all_time' else 'one_sided' end,
              'from_date', case when v_from is not null then to_char(v_from, 'YYYY-MM-DD') else null end,
              'to_date', case when v_to is not null then to_char(v_to, 'YYYY-MM-DD') else null end
            )
        end,
        'waiting', jsonb_build_object(
          'as_of_date', to_char(v_as_of, 'YYYY-MM-DD'),
          'as_of_source', v_as_of_source,
          'eligible_episode_total', sa.eligible_episode_total,
          'waiting_episode_total', ema.waiting_episode_total,
          'direct_on_episode_count', ema.direct_on_episode_count,
          'direct_off_episode_count', ema.direct_off_episode_count,
          'unknown_episode_count', ema.unknown_episode_count,
          'all_waiting', jsonb_build_object(
            'episode_count', wsa.all_ep_count,
            'interval_count', wsa.all_interval_count,
            'total_waiting_days', wsa.all_waiting_days,
            'max_waiting_days', wsa.all_max_waiting_days
          ),
          'completed_waiting', jsonb_build_object(
            'episode_count', wsa.completed_ep_count,
            'interval_count', wsa.completed_interval_count,
            'total_waiting_days', wsa.completed_waiting_days,
            'max_waiting_days', wsa.completed_max_waiting_days
          ),
          'placed_to_on', jsonb_build_object(
            'episode_count', wsa.placed_ep_count,
            'interval_count', wsa.placed_interval_count,
            'total_waiting_days', wsa.placed_waiting_days,
            'max_waiting_days', wsa.placed_max_waiting_days
          ),
          'exited_without_on', jsonb_build_object(
            'episode_count', wsa.exited_ep_count,
            'interval_count', wsa.exited_interval_count,
            'total_waiting_days', wsa.exited_waiting_days,
            'max_waiting_days', wsa.exited_max_waiting_days
          ),
          'currently_waiting', jsonb_build_object(
            'episode_count', wsa.current_ep_count,
            'interval_count', wsa.current_interval_count,
            'total_waiting_days', wsa.current_waiting_days,
            'max_waiting_days', wsa.current_max_waiting_days
          ),
          'period_waiting', case
            when v_from is not null and v_to is not null then
              jsonb_build_object(
                'applicable', true,
                'reason', null,
                'from_date', to_char(v_from, 'YYYY-MM-DD'),
                'to_date', to_char(v_to, 'YYYY-MM-DD'),
                'active_waiting_episode_count', pwa.active_waiting_episode_count,
                'in_period_waiting_days', pwa.in_period_waiting_days,
                'placed_in_period', jsonb_build_object(
                  'event_count', pwa.placed_event_count,
                  'episode_count', pwa.placed_episode_count,
                  'total_waiting_days', pwa.placed_total_waiting_days
                ),
                'exited_in_period', jsonb_build_object(
                  'event_count', pwa.exited_event_count,
                  'episode_count', pwa.exited_episode_count,
                  'total_waiting_days', pwa.exited_total_waiting_days
                )
              )
            else
              jsonb_build_object(
                'applicable', false,
                'reason', case when v_from is null and v_to is null then 'all_time' else 'one_sided' end,
                'from_date', case when v_from is not null then to_char(v_from, 'YYYY-MM-DD') else null end,
                'to_date', case when v_to is not null then to_char(v_to, 'YYYY-MM-DD') else null end
              )
          end
        ),
        'duration', jsonb_build_object(
          'as_of_date', to_char(v_as_of, 'YYYY-MM-DD'),
          'as_of_source', v_as_of_source,
          'eligible_episode_total', sa.eligible_episode_total,
          'known_status_episode_count', (sa.eligible_episode_total - sa.unknown_count),
          'unknown_status_episode_count', sa.unknown_count,
          'ever_on_episode_count', da.all_ep_count,
          'never_on_episode_count', greatest(0, (sa.eligible_episode_total - sa.unknown_count) - da.all_ep_count),
          'all_ever_on', jsonb_build_object(
            'episode_count', da.all_ep_count,
            'interval_count', da.all_interval_count,
            'total_on_days', da.all_on_days,
            'max_on_days', da.all_max_on_days
          ),
          'currently_on', jsonb_build_object(
            'episode_count', da.current_ep_count,
            'interval_count', da.current_interval_count,
            'total_on_days', da.current_on_days,
            'max_on_days', da.current_max_on_days
          ),
          'exited_after_on', jsonb_build_object(
            'episode_count', da.exited_ep_count,
            'interval_count', da.exited_interval_count,
            'total_on_days', da.exited_on_days,
            'max_on_days', da.exited_max_on_days
          ),
          'distribution', jsonb_build_object(
            'days_0_to_7_count', da.days_0_to_7_count,
            'days_8_to_30_count', da.days_8_to_30_count,
            'days_31_to_90_count', da.days_31_to_90_count,
            'days_91_plus_count', da.days_91_plus_count
          ),
          'period_presence', case
            when v_from is not null and v_to is not null then
              jsonb_build_object(
                'applicable', true,
                'reason', null,
                'from_date', to_char(v_from, 'YYYY-MM-DD'),
                'to_date', to_char(v_to, 'YYYY-MM-DD'),
                'active_on_episode_count', ppa.active_on_episode_count,
                'in_period_on_days', ppa.in_period_on_days
              )
            else
              jsonb_build_object(
                'applicable', false,
                'reason', case when v_from is null and v_to is null then 'all_time' else 'one_sided' end,
                'from_date', case when v_from is not null then to_char(v_from, 'YYYY-MM-DD') else null end,
                'to_date', case when v_to is not null then to_char(v_to, 'YYYY-MM-DD') else null end
              )
          end
        ),
        'retention', jsonb_build_object(
          'as_of_date', to_char(v_as_of, 'YYYY-MM-DD'),
          'as_of_source', v_as_of_source,
          'eligible_episode_total', sa.eligible_episode_total,
          'cohort_episode_total', ra.cohort_episode_total,
          'never_entered_on_count', greatest(0, (sa.eligible_episode_total - sa.unknown_count) - ra.cohort_episode_total),
          'unknown_status_episode_count', sa.unknown_count,
          'continuously_retained_count', ra.continuously_retained_count,
          'exited_from_on_total', ra.exited_from_on_total,
          'checkpoints', jsonb_build_object(
            'd7', jsonb_build_object(
              'checkpoint_days', 7,
              'matured_count', ra.d7_matured_count,
              'immature_count', ra.d7_immature_count,
              'retained_count', ra.d7_retained_count,
              'exited_count', ra.d7_exited_count
            ),
            'd30', jsonb_build_object(
              'checkpoint_days', 30,
              'matured_count', ra.d30_matured_count,
              'immature_count', ra.d30_immature_count,
              'retained_count', ra.d30_retained_count,
              'exited_count', ra.d30_exited_count
            ),
            'd90', jsonb_build_object(
              'checkpoint_days', 90,
              'matured_count', ra.d90_matured_count,
              'immature_count', ra.d90_immature_count,
              'retained_count', ra.d90_retained_count,
              'exited_count', ra.d90_exited_count
            )
          ),
          'period_cohort', case
            when v_from is not null and v_to is not null then
              jsonb_build_object(
                'applicable', true,
                'reason', null,
                'from_date', to_char(v_from, 'YYYY-MM-DD'),
                'to_date', to_char(v_to, 'YYYY-MM-DD'),
                'entered_on_count', pca.entered_on_count,
                'retained_at_to_count', pca.retained_at_to_count,
                'exited_by_to_count', pca.exited_by_to_count
              )
            else
              jsonb_build_object(
                'applicable', false,
                'reason', case when v_from is null and v_to is null then 'all_time' else 'one_sided' end,
                'from_date', case when v_from is not null then to_char(v_from, 'YYYY-MM-DD') else null end,
                'to_date', case when v_to is not null then to_char(v_to, 'YYYY-MM-DD') else null end
              )
          end
        ),
        'dimensions', case
          when v_mode = 'deep' then
            jsonb_build_object(
              'as_of_date', to_char(v_as_of, 'YYYY-MM-DD'),
              'as_of_source', v_as_of_source,
              'eligible_episode_total', sa.eligible_episode_total,
              'by_recruiter', dja.by_recruiter,
              'by_team', dja.by_team,
              'by_provider', dja.by_provider,
              'by_project', ppa_proj.page_rows,
              'by_project_page', jsonb_build_object(
                'total_count', ppa_proj.total_count,
                'page_size', v_project_limit,
                'has_more', ppa_proj.has_more,
                'next_cursor', ppa_proj.next_cursor,
                'reconciliation_totals', ppa_proj.reconciliation_totals,
                'attention_candidates', ppa_proj.attention_candidates
              )
            )
          else
            jsonb_build_object(
              'as_of_date', to_char(v_as_of, 'YYYY-MM-DD'),
              'as_of_source', v_as_of_source,
              'eligible_episode_total', sa.eligible_episode_total,
              'by_recruiter', dja.by_recruiter,
              'by_team', dja.by_team,
              'by_provider', dja.by_provider,
              'by_project', dja.by_project_full
            )
        end,
        'leave_reasons', jsonb_build_object(
          'as_of_date', to_char(v_as_of, 'YYYY-MM-DD'),
          'as_of_source', v_as_of_source,
          'off_episode_total', alra.off_episode_total,
          'with_reason_episode_count', (alra.standardized_episode_count + alra.unclassified_free_text_episode_count),
          'standardized_episode_count', alra.standardized_episode_count,
          'unclassified_free_text_episode_count', alra.unclassified_free_text_episode_count,
          'missing_reason_episode_count', alra.missing_reason_episode_count,
          'by_category', alra.by_category,
          'period_leave_reasons', case
            when v_from is not null and v_to is not null then
              jsonb_build_object(
                'applicable', true,
                'reason', null,
                'from_date', to_char(v_from, 'YYYY-MM-DD'),
                'to_date', to_char(v_to, 'YYYY-MM-DD'),
                'off_transition_event_total', plrt.off_transition_event_total,
                'off_transition_episode_total', plrt.off_transition_episode_total,
                'on_to_off_event_total', plrt.on_to_off_event_total,
                'unconfirmed_to_off_event_total', plrt.unconfirmed_to_off_event_total,
                'with_reason_event_count', (plra.standardized_event_count + plra.unclassified_free_text_event_count),
                'standardized_event_count', plra.standardized_event_count,
                'unclassified_free_text_event_count', plra.unclassified_free_text_event_count,
                'missing_reason_event_count', plra.missing_reason_event_count,
                'by_category', plra.by_category
              )
            else
              jsonb_build_object(
                'applicable', false,
                'reason', case when v_from is null and v_to is null then 'all_time' else 'one_sided' end,
                'from_date', case when v_from is not null then to_char(v_from, 'YYYY-MM-DD') else null end,
                'to_date', case when v_to is not null then to_char(v_to, 'YYYY-MM-DD') else null end
              )
          end
        )
      )
  end
  into v_result
  from snapshot_agg sa
  cross join transitions_agg ta
  cross join opening_snapshot_agg osa
  cross join closing_snapshot_agg csa
  cross join balance_new_agg bna
  cross join balance_flows_agg bfa
  cross join as_of_entry_mode_agg ema
  cross join as_of_waiting_samples_agg wsa
  cross join period_waiting_agg pwa
  cross join as_of_duration_agg da
  cross join period_presence_agg ppa
  cross join retention_agg ra
  cross join period_cohort_agg pca
  cross join dimension_json_agg dja
  cross join project_page_agg ppa_proj
  cross join as_of_leave_reason_agg alra
  cross join period_leave_reason_totals plrt
  cross join period_leave_reason_agg plra;

  return v_result;
end;
$function$;

revoke all on function public.direct_entry_workforce_reporting_scoped(uuid, uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_workforce_reporting_scoped(uuid, uuid, jsonb)
  to service_role;

-- ---------------------------------------------------------------------------
-- 4b. CRM Offboarding Guard: ignore explicitly rejected TEMPORARY_LOAN rows
-- ---------------------------------------------------------------------------

create or replace function public.crm__internal_trg_employment_status_offboarding()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_auth_date date := public.direct_entry_authorization_date();
  v_eval_date date;
  v_rec record;
  v_policy public.crm_policy_settings%rowtype;
  v_phone text;
  v_name text;
  v_name_norm text;
  v_name_folded text;
  v_leave_reason_trimmed text;
  v_leave_reason_folded text;
  v_last_off_date date;
  v_is_excluded boolean := false;
  v_has_other_active boolean := false;
  v_has_dnc boolean := false;
  v_has_open boolean := false;
  v_has_recent_closed boolean := false;
  v_origin_kind text;
  v_partner_name text;
  v_priority_user_id uuid;
  v_weighted_user_id uuid;
  v_ingested jsonb;
  v_cycle_id uuid;
  v_cycle public.crm_care_cycles%rowtype;
  v_contact public.crm_contacts%rowtype;
  v_phone_is_shared boolean := false;
  v_dnc_reason text;
  v_idem_key text;
  v_raw_context jsonb;
begin
  if new.status is distinct from 'OFF' then
    return null;
  end if;

  select
    e.entry_id,
    e.employee_code,
    e.project_id,
    prj.display_name as project_name,
    e.recruiter_id,
    e.provider_type,
    e.collaborator_id,
    col.display_name as collaborator_name,
    case when e.provider_type = 'vendor' then coalesce(e.vendor_id, vnd_rpm.vendor_id) else null end as vendor_id,
    case when e.provider_type = 'vendor' then coalesce(vnd_entry.display_name, vnd_rpm.vendor_name) else null end as vendor_name,
    e.intake_confirmation_status,
    e.transfer_activation_pending,
    e.voided_at,
    e.deleted_at,
    s.state as submission_state,
    public.crm__internal_resolve_root_worker_id(e.worker_id) as root_worker_id,
    coalesce(wp.display_name, e.worker_details->>'display_name') as display_name,
    coalesce(
      public.crm__internal_normalize_phone(wp.phone),
      case
        when e.worker_details->'phone'->>'state' = 'provided'
          then public.crm__internal_normalize_phone(e.worker_details->'phone'->>'value')
        else null
      end
    ) as phone_normalized,
    case
      when e.worker_details->'national_id'->>'state' = 'provided'
           and public.direct_entry_is_canonical_national_id(
             public.direct_entry_canonical_national_id(e.worker_details->'national_id'->>'value')
           )
        then public.direct_entry_canonical_national_id(e.worker_details->'national_id'->>'value')
      else null
    end as national_id_norm
  into v_rec
  from public.direct_entries e
  join public.direct_entry_submissions s
    on s.submission_id = e.submission_id
  left join public.worker_profiles wp
    on wp.worker_id = public.crm__internal_resolve_root_worker_id(e.worker_id)
  left join public.direct_entry_projects prj
    on prj.project_id = e.project_id
  left join public.collaborators col
    on col.collaborator_id = e.collaborator_id
  left join public.vendors vnd_entry
    on e.provider_type = 'vendor'
   and vnd_entry.vendor_id = e.vendor_id
  left join lateral (
    select rpm.vendor_id, vnd.display_name as vendor_name
      from public.recruiter_provider_memberships rpm
      left join public.vendors vnd
        on vnd.vendor_id = rpm.vendor_id
     where e.provider_type = 'vendor'
       and rpm.recruiter_id = e.recruiter_id
       and rpm.provider_type = 'vendor'
       and rpm.is_current = true
     order by rpm.valid_from desc
     limit 1
  ) vnd_rpm on e.provider_type = 'vendor'
  where e.entry_id = new.entry_id;

  if not found
     or v_rec.submission_state <> 'SUBMITTED'
     or v_rec.voided_at is not null
     or v_rec.deleted_at is not null then
    return null;
  end if;

  v_phone := v_rec.phone_normalized;
  v_name := coalesce(
    nullif(
      pg_catalog.left(
        pg_catalog.btrim(
          pg_catalog.regexp_replace(
            pg_catalog.regexp_replace(coalesce(v_rec.display_name, ''), '[\x00-\x1F\x7F]+', ' ', 'g'),
            '\s+', ' ', 'g'
          )
        ),
        160
      ),
      ''
    ),
    v_rec.employee_code
  );
  v_name_norm := coalesce(
    nullif(pg_catalog.left(pg_catalog.btrim(public.worker_identity_normalize_name(v_name)), 200), ''),
    v_name
  );
  v_name_folded := coalesce(
    nullif(pg_catalog.left(pg_catalog.btrim(public.crm__internal_fold_vietnamese(v_name)), 200), ''),
    pg_catalog.lower(v_name)
  );

  select p.*
    into v_policy
    from public.crm_policy_settings p
   where p.policy_key = 'DEFAULT';

  if not found then
    return null;
  end if;

  v_idem_key := 'offboarding_event:' || new.event_id::text;
  if exists (
    select 1 from public.crm_lead_sources ls where ls.idempotency_source_key = v_idem_key
  ) then
    return null;
  end if;

  v_last_off_date := coalesce(new.leave_date, new.effective_date);
  v_leave_reason_trimmed := pg_catalog.left(nullif(pg_catalog.btrim(new.leave_reason_text), ''), 500);
  v_leave_reason_folded := public.crm__internal_fold_vietnamese(coalesce(new.leave_reason_text, ''));
  v_is_excluded := exists (
    select 1
      from unnest(coalesce(v_policy.excluded_leave_reason_keywords, array[]::text[])) as kw
     where nullif(public.crm__internal_fold_vietnamese(kw), '') is not null
       and pg_catalog.strpos(v_leave_reason_folded, public.crm__internal_fold_vietnamese(kw)) > 0
  );

  v_eval_date := greatest(v_auth_date, coalesce(new.effective_date, v_auth_date));

  -- Check if worker has another active ON or PENDING entry (read-only)
  with peer_entries as (
    select e2.entry_id, e2.intake_confirmation_status, e2.transfer_activation_pending
      from public.direct_entries e2
      join public.direct_entry_submissions s2
        on s2.submission_id = e2.submission_id
       and s2.state = 'SUBMITTED'
     where e2.voided_at is null
       and e2.deleted_at is null
       and e2.loan_rejected_at is null
       and (
         e2.entry_id = v_rec.entry_id
         or (v_rec.root_worker_id is not null and public.crm__internal_resolve_root_worker_id(e2.worker_id) = v_rec.root_worker_id)
         or (
           v_rec.national_id_norm is not null
           and e2.worker_details->'national_id'->>'state' = 'provided'
           and public.direct_entry_canonical_national_id(e2.worker_details->'national_id'->>'value') = v_rec.national_id_norm
         )
       )
  )
  select (
    exists (
      select 1 from peer_entries pe
       where pe.intake_confirmation_status = 'PENDING'
          or pe.transfer_activation_pending = true
    )
    or exists (
      select 1
        from peer_entries pe
        cross join lateral (
          select ev.status
            from public.direct_entry_employment_status_events ev
           where ev.entry_id = pe.entry_id
             and ev.effective_date <= v_eval_date
             and not exists (
               select 1 from public.direct_entry_employment_status_events r
                where r.supersedes_event_id = ev.event_id
             )
           order by ev.effective_date desc, ev.version desc, ev.event_id desc
           limit 1
        ) st
       where st.status = 'ON'
    )
  ) into v_has_other_active;

  if v_has_other_active then
    return null;
  end if;

  with matched_contacts as (
    select distinct ct.contact_id, ct.do_not_contact
      from public.crm_contacts ct
      left join public.crm_contact_phones cp
        on cp.contact_id = ct.contact_id
       and cp.active = true
     where (v_rec.root_worker_id is not null and ct.worker_id = v_rec.root_worker_id)
        or (v_phone is not null and cp.phone_normalized = v_phone and cp.is_shared_phone = false)
        or (v_phone is not null and cp.phone_normalized = v_phone and cp.is_shared_phone = true and ct.full_name_folded = v_name_folded)
  )
  select
    coalesce(pg_catalog.bool_or(mc.do_not_contact), false),
    exists (
      select 1
        from public.crm_care_cycles c
        join matched_contacts mc2 on mc2.contact_id = c.contact_id
       where c.queue_state in ('QUEUED', 'ASSIGNED')
    ),
    (
      v_policy.recare_cooldown_after_closed_cycle_days > 0
      and exists (
        select 1
          from public.crm_care_cycles c
          join matched_contacts mc2 on mc2.contact_id = c.contact_id
         where c.queue_state = 'CLOSED'
           and c.closed_at is not null
           and c.closed_at > v_now - pg_catalog.make_interval(days => v_policy.recare_cooldown_after_closed_cycle_days)
      )
    )
    into v_has_dnc, v_has_open, v_has_recent_closed
    from matched_contacts mc;

  v_origin_kind := case
    when v_rec.provider_type = 'vendor' then 'VENDOR'
    when v_rec.provider_type = 'hrp' and v_rec.collaborator_id is not null then 'HRP_CTV'
    else 'HRP_DIRECT'
  end;

  v_partner_name := case
    when v_origin_kind = 'VENDOR' then pg_catalog.left(nullif(pg_catalog.btrim(v_rec.vendor_name), ''), 256)
    when v_origin_kind = 'HRP_CTV' then pg_catalog.left(nullif(pg_catalog.btrim(v_rec.collaborator_name), ''), 256)
    else null
  end;

  v_raw_context := pg_catalog.jsonb_build_object(
    'trigger_source', 'OFFBOARDING_EVENT_TRIGGER',
    'event_id', new.event_id,
    'entry_id', v_rec.entry_id,
    'old_project_id', v_rec.project_id,
    'previous_project_id', v_rec.project_id,
    'old_project_name', v_rec.project_name,
    'recruiter_id', v_rec.recruiter_id,
    'provider_type', v_rec.provider_type,
    'offboarding_origin_kind', v_origin_kind,
    'leave_date', v_last_off_date,
    'leave_reason_text', new.leave_reason_text,
    'auto_stop_care_excluded', v_is_excluded
  );
  if v_rec.collaborator_id is not null then
    v_raw_context := v_raw_context || pg_catalog.jsonb_build_object(
      'collaborator_id', v_rec.collaborator_id,
      'collaborator_name', v_rec.collaborator_name
    );
  end if;
  if v_origin_kind = 'VENDOR' then
    v_raw_context := v_raw_context || pg_catalog.jsonb_build_object(
      'vendor_id', v_rec.vendor_id,
      'vendor_name', v_rec.vendor_name
    );
  end if;

  -- Excluded leave-reason keywords -> route directly into Kho Ngung cham soc (if contact has no open cycle)
  if v_is_excluded then
    if v_has_open then
      return null;
    end if;

    v_dnc_reason := pg_catalog.left(
      'Tự động loại trừ theo lý do nghỉ: ' || coalesce(new.leave_reason_text, ''),
      500
    );

    if v_phone is not null then
      perform pg_catalog.pg_advisory_xact_lock(public.crm__internal_lock_key('phone:' || v_phone));
    end if;
    if v_rec.root_worker_id is not null then
      perform pg_catalog.pg_advisory_xact_lock(public.crm__internal_lock_key('worker:' || v_rec.root_worker_id::text));
    end if;
    perform pg_catalog.pg_advisory_xact_lock(public.crm__internal_lock_key('source:' || v_idem_key));

    if exists (select 1 from public.crm_lead_sources ls where ls.idempotency_source_key = v_idem_key) then
      return null;
    end if;

    if v_rec.root_worker_id is not null then
      select ct.*
        into v_contact
        from public.crm_contacts ct
       where ct.worker_id = v_rec.root_worker_id
       for update;
    end if;

    if v_contact.contact_id is null and v_phone is not null then
      select ct.*
        into v_contact
        from public.crm_contact_phones cp
        join public.crm_contacts ct on ct.contact_id = cp.contact_id
       where cp.phone_normalized = v_phone
         and cp.active = true
         and cp.is_shared_phone = false
       limit 1
       for update of ct;

      if v_contact.contact_id is null then
        select ct.*
          into v_contact
          from public.crm_contact_phones cp
          join public.crm_contacts ct on ct.contact_id = cp.contact_id
         where cp.phone_normalized = v_phone
           and cp.active = true
           and cp.is_shared_phone = true
           and ct.full_name_folded = v_name_folded
         order by ct.created_at asc
         limit 1
         for update of ct;
      end if;
    end if;

    if v_contact.contact_id is not null then
      if exists (
        select 1
          from public.crm_care_cycles c
         where c.contact_id = v_contact.contact_id
           and c.queue_state in ('QUEUED', 'ASSIGNED')
      ) then
        return null;
      end if;

      update public.crm_contacts ct
         set do_not_contact = true,
             dnc_reason = v_dnc_reason,
             dnc_marked_at = coalesce(ct.dnc_marked_at, v_now),
             worker_id = case
               when ct.worker_id is null
                    and v_rec.root_worker_id is not null
                    and not exists (select 1 from public.crm_contacts o where o.worker_id = v_rec.root_worker_id)
                 then v_rec.root_worker_id
               else ct.worker_id
             end,
             version = ct.version + 1
       where ct.contact_id = v_contact.contact_id
       returning * into v_contact;
    else
      insert into public.crm_contacts (
        full_name, full_name_norm, full_name_folded,
        do_not_contact, dnc_reason, dnc_marked_at,
        worker_id, created_at, updated_at
      ) values (
        v_name, v_name_norm, v_name_folded,
        true, v_dnc_reason, v_now,
        v_rec.root_worker_id, v_now, v_now
      ) returning * into v_contact;
    end if;

    if v_phone is not null then
      select exists (
        select 1
          from public.crm_contact_phones cp
         where cp.phone_normalized = v_phone
           and cp.active = true
           and cp.contact_id <> v_contact.contact_id
      ) into v_phone_is_shared;

      if v_phone_is_shared then
        update public.crm_contact_phones
           set is_shared_phone = true
         where phone_normalized = v_phone
           and active = true
           and is_shared_phone = false;
      end if;

      insert into public.crm_contact_phones (
        contact_id, phone_normalized, is_primary, is_shared_phone, active
      ) values (
        v_contact.contact_id,
        v_phone,
        not exists (
          select 1 from public.crm_contact_phones p
           where p.contact_id = v_contact.contact_id and p.active = true and p.is_primary = true
        ),
        v_phone_is_shared,
        true
      )
      on conflict (contact_id, phone_normalized) do update
        set active = true,
            is_shared_phone = public.crm_contact_phones.is_shared_phone or excluded.is_shared_phone;
    end if;

    insert into public.crm_care_cycles (
      contact_id, queue_state, stage,
      latest_source_channel, latest_source_at,
      target_project_id, target_industrial_park_id,
      offboarding_origin_kind, offboarding_partner_name,
      offboarding_last_project_id, offboarding_last_off_date, offboarding_leave_reason,
      archived_to_stop_care,
      closed_at, close_reason_code, close_note,
      stop_care_at, stop_care_by_app_user_id, stop_care_reason_code, stop_care_note,
      created_at, updated_at
    ) values (
      v_contact.contact_id, 'CLOSED', 'CLOSED_NO_CONVERT',
      'OFFBOARDING', v_now,
      null, null,
      v_origin_kind, v_partner_name,
      v_rec.project_id, v_last_off_date, v_leave_reason_trimmed,
      true,
      v_now, 'DISCIPLINARY_OR_INELIGIBLE', v_dnc_reason,
      v_now, null, 'DISCIPLINARY_OR_INELIGIBLE', v_dnc_reason,
      v_now, v_now
    ) returning * into v_cycle;

    insert into public.crm_lead_sources (
      contact_id, care_cycle_id, source_channel, idempotency_source_key,
      offboarding_entry_id, raw_context, captured_at
    ) values (
      v_contact.contact_id, v_cycle.care_cycle_id, 'OFFBOARDING', v_idem_key,
      v_rec.entry_id, v_raw_context, v_now
    ) on conflict (idempotency_source_key) do nothing;

    insert into public.crm_assignment_events (
      care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
      actor_app_user_id, reason, metadata, created_at
    ) values (
      v_cycle.care_cycle_id,
      'MOVE_TO_STOP_CARE',
      null,
      null,
      null,
      v_dnc_reason,
      pg_catalog.jsonb_build_object(
        'event_id', new.event_id,
        'entry_id', v_rec.entry_id,
        'offboarding_origin_kind', v_origin_kind,
        'reason_code', 'DISCIPLINARY_OR_INELIGIBLE',
        'auto_excluded', true
      ),
      v_now
    );

    return null;
  end if;

  if v_has_dnc or v_has_open or v_has_recent_closed then
    return null;
  end if;

  -- Normal OFF flow: HRP_DIRECT / HRP_CTV (with phone) -> X1 priority recruiter; VENDOR (or no-phone) -> Kho Lead chung
  v_priority_user_id := null;
  if v_origin_kind <> 'VENDOR'
     and v_phone is not null
     and v_policy.auto_assign_offboarding_to_recruiter then
    v_priority_user_id := public.crm__internal_resolve_offboarding_priority_recruiter(v_rec.recruiter_id);
  end if;

  v_ingested := public.crm__internal_ingest_lead(
    p_source_channel => 'OFFBOARDING',
    p_idempotency_source_key => v_idem_key,
    p_full_name => v_name,
    p_phone => v_phone,
    p_offboarding_entry_id => v_rec.entry_id,
    p_worker_id => v_rec.root_worker_id,
    p_desired_project_id => null,
    p_raw_context => v_raw_context,
    p_assign_to_app_user_id => v_priority_user_id,
    p_captured_at => v_now
  );

  v_cycle_id := (v_ingested->>'care_cycle_id')::uuid;

  select c.*
    into v_cycle
    from public.crm_care_cycles c
   where c.care_cycle_id = v_cycle_id
   for update;

  if found then
    -- Always populate offboarding metadata on the cycle
    update public.crm_care_cycles c
       set offboarding_origin_kind = coalesce(c.offboarding_origin_kind, v_origin_kind),
           offboarding_partner_name = coalesce(c.offboarding_partner_name, v_partner_name),
           offboarding_last_project_id = coalesce(v_rec.project_id, c.offboarding_last_project_id),
           offboarding_last_off_date = coalesce(v_last_off_date, c.offboarding_last_off_date),
           offboarding_leave_reason = coalesce(v_leave_reason_trimmed, c.offboarding_leave_reason)
     where c.care_cycle_id = v_cycle_id
     returning * into v_cycle;

    if (v_ingested->>'dedup_outcome') in ('NEW_CONTACT_AND_CYCLE', 'REUSED_CONTACT_NEW_CYCLE') then
      if v_origin_kind = 'VENDOR' then
        update public.crm_care_cycles c
           set queue_state = 'QUEUED',
               assigned_app_user_id = null,
               assigned_person_id = null,
               assigned_at = null,
               assignment_origin = null,
               priority_reclaim_due_at = null
         where c.care_cycle_id = v_cycle_id;
      elsif v_priority_user_id is not null and v_cycle.queue_state = 'ASSIGNED' then
        update public.crm_care_cycles c
           set assignment_origin = 'PRIORITY_OFFBOARDING_RECRUITER',
               priority_reclaim_due_at = v_now + pg_catalog.make_interval(days => v_policy.recruiter_offboarding_priority_days)
         where c.care_cycle_id = v_cycle_id;

        insert into public.crm_assignment_events (
          care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
          actor_app_user_id, reason, metadata, created_at
        ) values (
          v_cycle_id,
          'PRIORITY_AUTO_ASSIGN',
          null,
          v_priority_user_id,
          null,
          'PRIORITY_OFFBOARDING_RECRUITER',
          pg_catalog.jsonb_build_object(
            'event_id', new.event_id,
            'entry_id', v_rec.entry_id,
            'recruiter_id', v_rec.recruiter_id,
            'offboarding_origin_kind', v_origin_kind,
            'priority_days', v_policy.recruiter_offboarding_priority_days
          ),
          v_now
        );
      elsif v_phone is not null and v_cycle.queue_state = 'QUEUED' and v_policy.auto_weighted_dispatch_enabled then
        v_weighted_user_id := public.crm__internal_pick_weighted_agent(
          v_cycle.previous_assigned_app_user_id, null, '{}'::jsonb
        );
        if v_weighted_user_id is not null then
          update public.crm_care_cycles c
             set queue_state = 'ASSIGNED',
                 assigned_app_user_id = v_weighted_user_id,
                 assigned_person_id = public.crm__internal_resolve_active_person_id(v_weighted_user_id),
                 assigned_at = v_now,
                 assignment_origin = 'WEIGHTED_AUTO_DISPATCH',
                 priority_reclaim_due_at = null
           where c.care_cycle_id = v_cycle_id;

          insert into public.crm_assignment_events (
            care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
            actor_app_user_id, reason, metadata, created_at
          ) values (
            v_cycle_id,
            'WEIGHTED_AUTO_ASSIGN',
            null,
            v_weighted_user_id,
            null,
            'OFFBOARDING_FALLBACK_WEIGHTED_DISPATCH',
            pg_catalog.jsonb_build_object(
              'event_id', new.event_id,
              'entry_id', v_rec.entry_id,
              'offboarding_origin_kind', v_origin_kind
            ),
            v_now
          );
        end if;
      end if;
    end if;
  end if;

  return null;
exception
  -- Fail-open guarantee: CRM trigger must NEVER break operator OFF recording
  when others then
    return null;
end;
$function$;

revoke all on function public.crm__internal_trg_employment_status_offboarding()
  from public, anon, authenticated, service_role;

create or replace function public.crm_list_offboarding_candidates_v3(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_min_off_days integer default null,
  p_recare_cooldown_days integer default null,
  p_excluded_keywords text[] default null,
  p_project_id text default null,
  p_industrial_park_id uuid default null,
  p_search text default null,
  p_page integer default 1,
  p_page_size integer default 20,
  p_origin_kind text default null,
  p_only_with_phone boolean default true
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_policy public.crm_policy_settings%rowtype;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_auth_date date := public.direct_entry_authorization_date();
  v_min_off_days integer;
  v_recare_days integer;
  v_keywords text[];
  v_keywords_folded text[];
  v_project_id text := nullif(pg_catalog.btrim(p_project_id), '');
  v_origin_kind text := nullif(pg_catalog.upper(pg_catalog.btrim(p_origin_kind)), '');
  v_only_with_phone boolean := coalesce(p_only_with_phone, true);
  v_search_folded text := nullif(public.crm__internal_fold_vietnamese(p_search), '');
  v_search_digits text := nullif(pg_catalog.regexp_replace(coalesce(p_search, ''), '[^0-9]+', '', 'g'), '');
  v_page integer := coalesce(p_page, 1);
  v_page_size integer := coalesce(p_page_size, 20);
  v_offset bigint;
  v_total_count integer := 0;
  v_total_pages integer := 0;
  v_items jsonb := '[]'::jsonb;
begin
  perform public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'MANAGE');

  select * into v_policy from public.crm_policy_settings p where p.policy_key = 'DEFAULT';

  v_min_off_days := coalesce(p_min_off_days, v_policy.default_offboarding_cooldown_days);
  v_recare_days := coalesce(p_recare_cooldown_days, v_policy.recare_cooldown_after_closed_cycle_days);
  if v_min_off_days not between 0 and 365 or v_recare_days not between 0 and 365 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_origin_kind is not null and v_origin_kind not in ('HRP_DIRECT', 'HRP_CTV', 'VENDOR') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_page < 1 or v_page_size not between 1 and 100 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_keywords := coalesce(
    array(
      select distinct nullif(pg_catalog.btrim(x), '')
        from unnest(coalesce(p_excluded_keywords, v_policy.excluded_leave_reason_keywords)) as x
       where nullif(pg_catalog.btrim(x), '') is not null
       order by 1 asc
    ),
    array[]::text[]
  );
  v_keywords_folded := coalesce(
    array(
      select distinct public.crm__internal_fold_vietnamese(k)
        from unnest(v_keywords) as k
       where nullif(public.crm__internal_fold_vietnamese(k), '') is not null
    ),
    array[]::text[]
  );
  v_offset := (v_page::bigint - 1) * v_page_size::bigint;

  with active_entries as materialized (
    select
      e.entry_id,
      e.employee_code,
      e.project_id,
      e.first_work_date,
      e.created_at,
      e.intake_confirmation_status,
      e.transfer_activation_pending,
      e.provider_type,
      e.collaborator_id,
      col.display_name as collaborator_name,
      case when e.provider_type = 'vendor' then coalesce(e.vendor_id, vnd_rpm.vendor_id) else null end as vendor_id,
      case when e.provider_type = 'vendor' then coalesce(vnd_entry.display_name, vnd_rpm.vendor_name) else null end as vendor_name,
      case
        when e.provider_type = 'vendor' then 'VENDOR'
        when e.provider_type = 'hrp' and e.collaborator_id is not null then 'HRP_CTV'
        else 'HRP_DIRECT'
      end as offboarding_origin_kind,
      public.crm__internal_resolve_root_worker_id(e.worker_id) as root_worker_id,
      coalesce(wp.display_name, e.worker_details->>'display_name') as display_name,
      wp.worker_code,
      coalesce(
        public.crm__internal_normalize_phone(wp.phone),
        case
          when e.worker_details->'phone'->>'state' = 'provided'
            then public.crm__internal_normalize_phone(e.worker_details->'phone'->>'value')
          else null
        end
      ) as phone_normalized,
      coalesce(
        'w:' || public.crm__internal_resolve_root_worker_id(e.worker_id)::text,
        case
          when e.worker_details->'national_id'->>'state' = 'provided'
               and public.direct_entry_is_canonical_national_id(
                 public.direct_entry_canonical_national_id(e.worker_details->'national_id'->>'value')
               )
            then 'nid:' || public.direct_entry_canonical_national_id(e.worker_details->'national_id'->>'value')
          else 'e:' || e.entry_id::text
        end
      ) as person_key
    from public.direct_entries e
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
     and s.state = 'SUBMITTED'
    left join public.worker_profiles wp
      on wp.worker_id = public.crm__internal_resolve_root_worker_id(e.worker_id)
    left join public.collaborators col
      on col.collaborator_id = e.collaborator_id
    left join public.vendors vnd_entry
      on e.provider_type = 'vendor'
     and vnd_entry.vendor_id = e.vendor_id
    left join lateral (
      select rpm.vendor_id, vnd.display_name as vendor_name
        from public.recruiter_provider_memberships rpm
        left join public.vendors vnd
          on vnd.vendor_id = rpm.vendor_id
       where e.provider_type = 'vendor'
         and rpm.recruiter_id = e.recruiter_id
         and rpm.provider_type = 'vendor'
         and rpm.is_current = true
       order by rpm.valid_from desc
       limit 1
    ) vnd_rpm on e.provider_type = 'vendor'
    where e.deleted_at is null
      and e.voided_at is null
      and e.loan_rejected_at is null
  ),
  non_superseded_events as materialized (
    select ev.event_id, ev.entry_id, ev.status, ev.effective_date, ev.leave_reason_text, ev.version
      from public.direct_entry_employment_status_events ev
     where ev.effective_date <= v_auth_date
       and not exists (
         select 1 from public.direct_entry_employment_status_events r
          where r.supersedes_event_id = ev.event_id
       )
  ),
  latest_entry_status as (
    select distinct on (nse.entry_id)
      nse.entry_id,
      nse.status as latest_status
    from non_superseded_events nse
    order by nse.entry_id, nse.effective_date desc, nse.version desc, nse.event_id desc
  ),
  latest_entry_off as (
    select distinct on (nse.entry_id)
      nse.entry_id,
      nse.effective_date as last_off_date,
      nse.leave_reason_text
    from non_superseded_events nse
    where nse.status = 'OFF'
    order by nse.entry_id, nse.effective_date desc, nse.version desc, nse.event_id desc
  ),
  ep as (
    select
      ae.*,
      les.latest_status,
      leo.last_off_date,
      leo.leave_reason_text
    from active_entries ae
    left join latest_entry_status les on les.entry_id = ae.entry_id
    left join latest_entry_off leo on leo.entry_id = ae.entry_id
  ),
  person_pool as (
    select
      ep.person_key,
      pg_catalog.max(ep.last_off_date) as last_off_date,
      (pg_catalog.array_agg(ep.entry_id order by ep.last_off_date desc nulls last, ep.first_work_date desc, ep.entry_id desc))[1] as entry_id,
      (pg_catalog.array_agg(ep.root_worker_id order by ep.last_off_date desc nulls last, ep.first_work_date desc, ep.entry_id desc))[1] as worker_id,
      (pg_catalog.array_agg(ep.worker_code order by ep.last_off_date desc nulls last, ep.first_work_date desc, ep.entry_id desc))[1] as worker_code,
      (pg_catalog.array_agg(ep.employee_code order by ep.last_off_date desc nulls last, ep.first_work_date desc, ep.entry_id desc))[1] as employee_code,
      (pg_catalog.array_agg(ep.display_name order by ep.last_off_date desc nulls last, ep.first_work_date desc, ep.entry_id desc))[1] as full_name,
      (pg_catalog.array_agg(ep.phone_normalized order by (ep.phone_normalized is not null) desc, ep.last_off_date desc nulls last, ep.first_work_date desc))[1] as phone_normalized,
      (pg_catalog.array_agg(ep.project_id order by ep.last_off_date desc nulls last, ep.first_work_date desc, ep.entry_id desc))[1] as last_project_id,
      (pg_catalog.array_agg(ep.leave_reason_text order by ep.last_off_date desc nulls last, ep.first_work_date desc, ep.entry_id desc))[1] as leave_reason_text,
      (pg_catalog.array_agg(ep.provider_type order by ep.last_off_date desc nulls last, ep.first_work_date desc, ep.entry_id desc))[1] as provider_type,
      (pg_catalog.array_agg(ep.collaborator_id order by ep.last_off_date desc nulls last, ep.first_work_date desc, ep.entry_id desc))[1] as collaborator_id,
      (pg_catalog.array_agg(ep.collaborator_name order by ep.last_off_date desc nulls last, ep.first_work_date desc, ep.entry_id desc))[1] as collaborator_name,
      (pg_catalog.array_agg(ep.vendor_id order by ep.last_off_date desc nulls last, ep.first_work_date desc, ep.entry_id desc))[1] as vendor_id,
      (pg_catalog.array_agg(ep.vendor_name order by ep.last_off_date desc nulls last, ep.first_work_date desc, ep.entry_id desc))[1] as vendor_name,
      (pg_catalog.array_agg(ep.offboarding_origin_kind order by ep.last_off_date desc nulls last, ep.first_work_date desc, ep.entry_id desc))[1] as offboarding_origin_kind
    from ep
    group by ep.person_key
    having not coalesce(pg_catalog.bool_or(ep.latest_status = 'ON'), false)
       and not coalesce(pg_catalog.bool_or(ep.intake_confirmation_status = 'PENDING' or ep.transfer_activation_pending = true), false)
       and pg_catalog.max(ep.last_off_date) is not null
       and pg_catalog.max(ep.last_off_date) <= v_auth_date - v_min_off_days
  ),
  eligible as (
    select
      pp.*,
      (v_auth_date - pp.last_off_date)::integer as days_since_off,
      prj.display_name as last_project_name
    from person_pool pp
    join public.direct_entry_projects prj on prj.project_id = pp.last_project_id
    where (not v_only_with_phone or pp.phone_normalized is not null)
      and (v_project_id is null or pp.last_project_id = v_project_id)
      and (v_origin_kind is null or pp.offboarding_origin_kind = v_origin_kind)
      and (
        p_industrial_park_id is null
        or exists (
          select 1 from public.recruitment_project_briefs b
           where b.project_id = pp.last_project_id
             and b.industrial_park_id = p_industrial_park_id
        )
      )
      -- Excluded leave-reason keywords (folded Vietnamese comparison)
      and not exists (
        select 1
          from unnest(v_keywords_folded) as kw
         where public.crm__internal_fold_vietnamese(coalesce(pp.leave_reason_text, '')) like '%' || kw || '%'
      )
      -- Exclude do_not_contact contacts (by worker_id or phone)
      and not exists (
        select 1
          from public.crm_contacts ct
          left join public.crm_contact_phones cp
            on cp.contact_id = ct.contact_id and cp.active = true and cp.is_shared_phone = false
         where ct.do_not_contact = true
           and (
             (pp.worker_id is not null and ct.worker_id = pp.worker_id)
             or (pp.phone_normalized is not null and cp.phone_normalized = pp.phone_normalized)
           )
      )
      -- Exclude contacts with an open CRM care cycle
      and not exists (
        select 1
          from public.crm_care_cycles c
          join public.crm_contacts ct on ct.contact_id = c.contact_id
          left join public.crm_contact_phones cp
            on cp.contact_id = ct.contact_id and cp.active = true and cp.is_shared_phone = false
         where c.queue_state in ('QUEUED', 'ASSIGNED')
           and (
             (pp.worker_id is not null and ct.worker_id = pp.worker_id)
             or (pp.phone_normalized is not null and cp.phone_normalized = pp.phone_normalized)
           )
      )
      -- Exclude contacts within recare cooldown after a recently closed CRM cycle
      and (
        v_recare_days = 0
        or not exists (
          select 1
            from public.crm_care_cycles c
            join public.crm_contacts ct on ct.contact_id = c.contact_id
            left join public.crm_contact_phones cp
              on cp.contact_id = ct.contact_id and cp.active = true and cp.is_shared_phone = false
           where c.queue_state = 'CLOSED'
             and c.closed_at is not null
             and c.closed_at > v_now - pg_catalog.make_interval(days => v_recare_days)
             and (
               (pp.worker_id is not null and ct.worker_id = pp.worker_id)
               or (pp.phone_normalized is not null and cp.phone_normalized = pp.phone_normalized)
             )
        )
      )
      and (
        v_search_folded is null
        or public.crm__internal_fold_vietnamese(pp.full_name) like '%' || v_search_folded || '%'
        or pg_catalog.lower(pp.employee_code) like '%' || v_search_folded || '%'
        or (pp.worker_code is not null and pg_catalog.lower(pp.worker_code) like '%' || v_search_folded || '%')
        or (
          v_search_digits is not null
          and pg_catalog.char_length(v_search_digits) >= 3
          and pp.phone_normalized like '%' || v_search_digits || '%'
        )
      )
  )
  select
    (select pg_catalog.count(*)::integer from eligible),
    coalesce((
      select pg_catalog.jsonb_agg(sub.item order by sub.ord)
        from (
          select
            row_number() over (order by el.last_off_date desc, el.entry_id desc) as ord,
            pg_catalog.jsonb_build_object(
              'entry_id', el.entry_id,
              'worker_id', el.worker_id,
              'worker_code', el.worker_code,
              'employee_code', el.employee_code,
              'full_name', el.full_name,
              'phone_normalized', el.phone_normalized,
              'last_project_id', el.last_project_id,
              'last_project_name', el.last_project_name,
              'last_off_date', el.last_off_date,
              'days_since_off', el.days_since_off,
              'leave_reason_text', el.leave_reason_text,
              'provider_type', el.provider_type,
              'collaborator_id', el.collaborator_id,
              'collaborator_name', el.collaborator_name,
              'vendor_id', el.vendor_id,
              'vendor_name', el.vendor_name,
              'offboarding_origin_kind', el.offboarding_origin_kind
            ) as item
          from eligible el
          order by el.last_off_date desc, el.entry_id desc
          limit v_page_size
          offset v_offset
        ) sub
    ), '[]'::jsonb)
  into v_total_count, v_items;

  v_total_pages := case
    when v_total_count = 0 then 0
    else ((v_total_count + v_page_size - 1) / v_page_size)::integer
  end;

  return pg_catalog.jsonb_build_object(
    'items', v_items,
    'pagination', pg_catalog.jsonb_build_object(
      'page', v_page,
      'page_size', v_page_size,
      'total_count', coalesce(v_total_count, 0),
      'total_pages', coalesce(v_total_pages, 0)
    ),
    'applied_policy', pg_catalog.jsonb_build_object(
      'min_off_days', v_min_off_days,
      'recare_cooldown_days', v_recare_days,
      'excluded_keywords', pg_catalog.to_jsonb(v_keywords),
      'only_with_phone', v_only_with_phone
    )
  );
end;
$function$;

revoke all on function public.crm_list_offboarding_candidates_v3(
  uuid, uuid, integer, integer, text[], text, uuid, text, integer, integer, text, boolean
) from public, anon, authenticated, service_role;
grant execute on function public.crm_list_offboarding_candidates_v3(
  uuid, uuid, integer, integer, text[], text, uuid, text, integer, integer, text, boolean
) to service_role;

create or replace function public.crm_enqueue_offboarding_candidates_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_entry_ids uuid[],
  p_assign_to_self boolean default false,
  p_target_project_id text default null,
  p_target_industrial_park_id uuid default null,
  p_campaign_id uuid default null,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'ENQUEUE_OFFBOARDING';
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_auth_date date := public.direct_entry_authorization_date();
  v_policy public.crm_policy_settings%rowtype;
  v_campaign public.crm_campaigns%rowtype;
  v_entry_ids uuid[] := coalesce(
    array(select distinct x from unnest(coalesce(p_entry_ids, array[]::uuid[])) as x where x is not null order by 1 asc),
    array[]::uuid[]
  );
  v_assign_self boolean := coalesce(p_assign_to_self, false);
  v_project_id text := nullif(pg_catalog.btrim(p_target_project_id), '');
  v_effective_project_id text;
  v_effective_park_id uuid;
  v_entry_id uuid;
  v_rec record;
  v_has_on boolean;
  v_has_pending boolean;
  v_last_off record;
  v_has_dnc boolean;
  v_has_open boolean;
  v_origin_kind text;
  v_raw_context jsonb;
  v_priority_user_id uuid;
  v_weighted_user_id uuid;
  v_assign_target_id uuid;
  v_ingested jsonb;
  v_cycle_id uuid;
  v_cycle public.crm_care_cycles%rowtype;
  v_enqueued jsonb := '[]'::jsonb;
  v_skipped jsonb := '[]'::jsonb;
  v_hash text;
  v_replayed jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'MANAGE');

  if v_assign_self and not coalesce((v_access->>'can_self_claim_queue')::boolean, false) then
    raise exception 'CRM_SELF_CLAIM_DISABLED' using errcode = 'PT403';
  end if;
  if coalesce(pg_catalog.array_length(v_entry_ids, 1), 0) not between 1 and 50 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_project_id is not null and not exists (select 1 from public.direct_entry_projects p where p.project_id = v_project_id) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_target_industrial_park_id is not null and not exists (select 1 from public.industrial_parks ip where ip.industrial_park_id = p_target_industrial_park_id) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_campaign_id is not null then
    select cm.target_project_id, cm.target_industrial_park_id
      into v_campaign.target_project_id, v_campaign.target_industrial_park_id
      from public.crm_campaigns cm
     where cm.campaign_id = p_campaign_id;
    if not found then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
  end if;

  v_effective_project_id := coalesce(v_project_id, v_campaign.target_project_id);
  v_effective_park_id := coalesce(p_target_industrial_park_id, v_campaign.target_industrial_park_id);

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'entry_ids', pg_catalog.to_jsonb(v_entry_ids),
      'assign_to_self', v_assign_self,
      'target_project_id', v_project_id,
      'target_industrial_park_id', p_target_industrial_park_id,
      'campaign_id', p_campaign_id
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  select p.* into v_policy from public.crm_policy_settings p where p.policy_key = 'DEFAULT';

  foreach v_entry_id in array v_entry_ids loop
    select
      e.entry_id,
      e.project_id,
      prj.display_name as project_name,
      e.recruiter_id,
      e.provider_type,
      e.collaborator_id,
      col.display_name as collaborator_name,
      case when e.provider_type = 'vendor' then coalesce(e.vendor_id, vnd_rpm.vendor_id) else null end as vendor_id,
      case when e.provider_type = 'vendor' then coalesce(vnd_entry.display_name, vnd_rpm.vendor_name) else null end as vendor_name,
      public.crm__internal_resolve_root_worker_id(e.worker_id) as root_worker_id,
      coalesce(wp.display_name, e.worker_details->>'display_name') as display_name,
      coalesce(
        public.crm__internal_normalize_phone(wp.phone),
        case
          when e.worker_details->'phone'->>'state' = 'provided'
            then public.crm__internal_normalize_phone(e.worker_details->'phone'->>'value')
          else null
        end
      ) as phone_normalized,
      case
        when e.worker_details->'national_id'->>'state' = 'provided'
             and public.direct_entry_is_canonical_national_id(
               public.direct_entry_canonical_national_id(e.worker_details->'national_id'->>'value')
             )
          then public.direct_entry_canonical_national_id(e.worker_details->'national_id'->>'value')
        else null
      end as national_id_norm
    into v_rec
    from public.direct_entries e
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
     and s.state = 'SUBMITTED'
    left join public.worker_profiles wp
      on wp.worker_id = public.crm__internal_resolve_root_worker_id(e.worker_id)
    left join public.direct_entry_projects prj
      on prj.project_id = e.project_id
    left join public.collaborators col
      on col.collaborator_id = e.collaborator_id
    left join public.vendors vnd_entry
      on e.provider_type = 'vendor'
     and vnd_entry.vendor_id = e.vendor_id
    left join lateral (
      select rpm.vendor_id, vnd.display_name as vendor_name
        from public.recruiter_provider_memberships rpm
        left join public.vendors vnd
          on vnd.vendor_id = rpm.vendor_id
       where e.provider_type = 'vendor'
         and rpm.recruiter_id = e.recruiter_id
         and rpm.provider_type = 'vendor'
         and rpm.is_current = true
       order by rpm.valid_from desc
       limit 1
    ) vnd_rpm on e.provider_type = 'vendor'
    where e.entry_id = v_entry_id
      and e.voided_at is null
      and e.deleted_at is null;

    if not found then
      v_skipped := v_skipped || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('entry_id', v_entry_id, 'reason', 'NOT_FOUND')
      );
      continue;
    end if;

    with peer_entries as (
      select e2.entry_id, e2.intake_confirmation_status, e2.transfer_activation_pending
        from public.direct_entries e2
        join public.direct_entry_submissions s2
          on s2.submission_id = e2.submission_id
         and s2.state = 'SUBMITTED'
       where e2.voided_at is null
         and e2.deleted_at is null
         and e2.loan_rejected_at is null
         and (
           e2.entry_id = v_rec.entry_id
           or (v_rec.root_worker_id is not null and public.crm__internal_resolve_root_worker_id(e2.worker_id) = v_rec.root_worker_id)
           or (
             v_rec.national_id_norm is not null
             and e2.worker_details->'national_id'->>'state' = 'provided'
             and public.direct_entry_canonical_national_id(e2.worker_details->'national_id'->>'value') = v_rec.national_id_norm
           )
         )
    )
    select
      exists (
        select 1
          from peer_entries pe
          cross join lateral (
            select ev.status
              from public.direct_entry_employment_status_events ev
             where ev.entry_id = pe.entry_id
               and ev.effective_date <= v_auth_date
               and not exists (
                 select 1 from public.direct_entry_employment_status_events r
                  where r.supersedes_event_id = ev.event_id
               )
             order by ev.effective_date desc, ev.version desc, ev.event_id desc
             limit 1
          ) st
         where st.status = 'ON'
      ),
      exists (
        select 1 from peer_entries pe
         where pe.intake_confirmation_status = 'PENDING'
            or pe.transfer_activation_pending = true
      )
      into v_has_on, v_has_pending;

    select ev.effective_date as last_off_date, ev.leave_reason_text
      into v_last_off
      from public.direct_entry_employment_status_events ev
     where ev.entry_id = v_rec.entry_id
       and ev.status = 'OFF'
       and ev.effective_date <= v_auth_date
       and not exists (
         select 1 from public.direct_entry_employment_status_events r
          where r.supersedes_event_id = ev.event_id
       )
     order by ev.effective_date desc, ev.version desc, ev.event_id desc
     limit 1;

    if v_has_on then
      v_skipped := v_skipped || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('entry_id', v_entry_id, 'reason', 'CURRENTLY_ON')
      );
      continue;
    end if;
    if v_has_pending then
      v_skipped := v_skipped || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('entry_id', v_entry_id, 'reason', 'PENDING_INTAKE')
      );
      continue;
    end if;
    if v_last_off.last_off_date is null then
      v_skipped := v_skipped || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('entry_id', v_entry_id, 'reason', 'NOT_OFFBOARDED')
      );
      continue;
    end if;

    select
      exists (
        select 1
          from public.crm_contacts ct
          left join public.crm_contact_phones cp
            on cp.contact_id = ct.contact_id and cp.active = true and cp.is_shared_phone = false
         where ct.do_not_contact = true
           and (
             (v_rec.root_worker_id is not null and ct.worker_id = v_rec.root_worker_id)
             or (v_rec.phone_normalized is not null and cp.phone_normalized = v_rec.phone_normalized)
           )
      ),
      exists (
        select 1
          from public.crm_care_cycles c
          join public.crm_contacts ct on ct.contact_id = c.contact_id
          left join public.crm_contact_phones cp
            on cp.contact_id = ct.contact_id and cp.active = true and cp.is_shared_phone = false
         where c.queue_state in ('QUEUED', 'ASSIGNED')
           and (
             (v_rec.root_worker_id is not null and ct.worker_id = v_rec.root_worker_id)
             or (v_rec.phone_normalized is not null and cp.phone_normalized = v_rec.phone_normalized)
           )
      )
      into v_has_dnc, v_has_open;

    if v_has_dnc then
      v_skipped := v_skipped || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('entry_id', v_entry_id, 'reason', 'DO_NOT_CONTACT')
      );
      continue;
    end if;
    if v_has_open then
      v_skipped := v_skipped || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('entry_id', v_entry_id, 'reason', 'OPEN_CYCLE_EXISTS')
      );
      continue;
    end if;

    v_origin_kind := case
      when v_rec.provider_type = 'vendor' then 'VENDOR'
      when v_rec.provider_type = 'hrp' and v_rec.collaborator_id is not null then 'HRP_CTV'
      else 'HRP_DIRECT'
    end;

    v_raw_context := pg_catalog.jsonb_build_object(
      'entry_id', v_rec.entry_id,
      'old_project_id', v_rec.project_id,
      'previous_project_id', v_rec.project_id,
      'old_project_name', v_rec.project_name,
      'recruiter_id', v_rec.recruiter_id,
      'provider_type', v_rec.provider_type,
      'offboarding_origin_kind', v_origin_kind,
      'leave_date', v_last_off.last_off_date,
      'leave_reason_text', v_last_off.leave_reason_text
    );
    if v_rec.collaborator_id is not null then
      v_raw_context := v_raw_context || pg_catalog.jsonb_build_object(
        'collaborator_id', v_rec.collaborator_id,
        'collaborator_name', v_rec.collaborator_name
      );
    end if;
    if v_origin_kind = 'VENDOR' then
      v_raw_context := v_raw_context || pg_catalog.jsonb_build_object(
        'vendor_id', v_rec.vendor_id,
        'vendor_name', v_rec.vendor_name
      );
    end if;

    v_priority_user_id := null;
    v_weighted_user_id := null;
    if v_origin_kind = 'VENDOR' then
      v_assign_target_id := null;
    elsif v_assign_self then
      v_assign_target_id := p_app_user_id;
    elsif v_policy.auto_assign_offboarding_to_recruiter then
      v_priority_user_id := public.crm__internal_resolve_offboarding_priority_recruiter(v_rec.recruiter_id);
      v_assign_target_id := v_priority_user_id;
    else
      v_assign_target_id := null;
    end if;

    v_ingested := public.crm__internal_ingest_lead(
      p_source_channel => 'OFFBOARDING',
      p_idempotency_source_key => 'offboarding:' || v_rec.entry_id::text || ':' || pg_catalog.btrim(p_idempotency_key),
      p_full_name => v_rec.display_name,
      p_phone => v_rec.phone_normalized,
      p_campaign_id => p_campaign_id,
      p_offboarding_entry_id => v_rec.entry_id,
      p_worker_id => v_rec.root_worker_id,
      p_desired_project_id => v_effective_project_id,
      p_desired_industrial_park_id => v_effective_park_id,
      p_raw_context => v_raw_context,
      p_created_by_app_user_id => p_app_user_id,
      p_assign_to_app_user_id => v_assign_target_id,
      p_captured_at => v_now
    );

    v_cycle_id := (v_ingested->>'care_cycle_id')::uuid;
    select c.* into v_cycle
      from public.crm_care_cycles c
     where c.care_cycle_id = v_cycle_id
     for update;

    if (v_ingested->>'dedup_outcome') in ('NEW_CONTACT_AND_CYCLE', 'REUSED_CONTACT_NEW_CYCLE') then
      if v_origin_kind = 'VENDOR' then
        update public.crm_care_cycles c
           set queue_state = 'QUEUED',
               assigned_app_user_id = null,
               assigned_person_id = null,
               assigned_at = null,
               assignment_origin = null,
               priority_reclaim_due_at = null,
               offboarding_origin_kind = coalesce(c.offboarding_origin_kind, 'VENDOR')
         where c.care_cycle_id = v_cycle_id
         returning * into v_cycle;
      elsif v_assign_self and v_cycle.queue_state = 'ASSIGNED' then
        update public.crm_care_cycles c
           set assignment_origin = 'SELF_CLAIM',
               priority_reclaim_due_at = null,
               offboarding_origin_kind = coalesce(c.offboarding_origin_kind, v_origin_kind)
         where c.care_cycle_id = v_cycle_id
         returning * into v_cycle;

        insert into public.crm_assignment_events (
          care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
          actor_app_user_id, reason, metadata, created_at
        ) values (
          v_cycle_id, 'SELF_CLAIM', null, p_app_user_id, p_app_user_id,
          'OFFBOARDING_ENQUEUE_SELF',
          pg_catalog.jsonb_build_object(
            'entry_id', v_rec.entry_id,
            'offboarding_origin_kind', v_origin_kind
          ),
          v_now
        );
      elsif not v_assign_self and v_priority_user_id is not null and v_cycle.queue_state = 'ASSIGNED' then
        update public.crm_care_cycles c
           set assignment_origin = 'PRIORITY_OFFBOARDING_RECRUITER',
               priority_reclaim_due_at = v_now + pg_catalog.make_interval(days => v_policy.recruiter_offboarding_priority_days),
               offboarding_origin_kind = coalesce(c.offboarding_origin_kind, v_origin_kind)
         where c.care_cycle_id = v_cycle_id
         returning * into v_cycle;

        insert into public.crm_assignment_events (
          care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
          actor_app_user_id, reason, metadata, created_at
        ) values (
          v_cycle_id, 'PRIORITY_AUTO_ASSIGN', null, v_priority_user_id, p_app_user_id,
          'PRIORITY_OFFBOARDING_RECRUITER',
          pg_catalog.jsonb_build_object(
            'entry_id', v_rec.entry_id,
            'recruiter_id', v_rec.recruiter_id,
            'offboarding_origin_kind', v_origin_kind,
            'priority_days', v_policy.recruiter_offboarding_priority_days
          ),
          v_now
        );
      elsif not v_assign_self and v_cycle.queue_state = 'QUEUED' and v_policy.auto_weighted_dispatch_enabled then
        v_weighted_user_id := public.crm__internal_pick_weighted_agent(
          v_cycle.previous_assigned_app_user_id, null, '{}'::jsonb
        );
        if v_weighted_user_id is not null then
          update public.crm_care_cycles c
             set queue_state = 'ASSIGNED',
                 assigned_app_user_id = v_weighted_user_id,
                 assigned_person_id = public.crm__internal_resolve_active_person_id(v_weighted_user_id),
                 assigned_at = v_now,
                 assignment_origin = 'WEIGHTED_AUTO_DISPATCH',
                 priority_reclaim_due_at = null,
                 offboarding_origin_kind = coalesce(c.offboarding_origin_kind, v_origin_kind)
           where c.care_cycle_id = v_cycle_id
           returning * into v_cycle;

          insert into public.crm_assignment_events (
            care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
            actor_app_user_id, reason, metadata, created_at
          ) values (
            v_cycle_id, 'WEIGHTED_AUTO_ASSIGN', null, v_weighted_user_id, p_app_user_id,
            'OFFBOARDING_ENQUEUE_WEIGHTED_DISPATCH',
            pg_catalog.jsonb_build_object(
              'entry_id', v_rec.entry_id,
              'offboarding_origin_kind', v_origin_kind
            ),
            v_now
          );
        elsif v_cycle.offboarding_origin_kind is null then
          update public.crm_care_cycles c
             set offboarding_origin_kind = v_origin_kind
           where c.care_cycle_id = v_cycle_id
             and c.offboarding_origin_kind is null
           returning * into v_cycle;
        end if;
      elsif v_cycle.offboarding_origin_kind is null then
        update public.crm_care_cycles c
           set offboarding_origin_kind = v_origin_kind
         where c.care_cycle_id = v_cycle_id
           and c.offboarding_origin_kind is null
         returning * into v_cycle;
      end if;
    end if;

    v_enqueued := v_enqueued || pg_catalog.jsonb_build_array(
      v_ingested || pg_catalog.jsonb_build_object(
        'entry_id', v_entry_id,
        'queue_state', v_cycle.queue_state,
        'assigned_app_user_id', v_cycle.assigned_app_user_id,
        'assignment_origin', v_cycle.assignment_origin,
        'offboarding_origin_kind', v_cycle.offboarding_origin_kind,
        'priority_reclaim_due_at', public.crm__internal_iso_utc(v_cycle.priority_reclaim_due_at)
      )
    );
  end loop;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'enqueued_count', pg_catalog.jsonb_array_length(v_enqueued),
      'skipped_count', pg_catalog.jsonb_array_length(v_skipped),
      'enqueued', v_enqueued,
      'skipped', v_skipped
    )
  );
end;
$function$;

revoke all on function public.crm_enqueue_offboarding_candidates_v1(
  uuid, uuid, uuid[], boolean, text, uuid, uuid, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_enqueue_offboarding_candidates_v1(
  uuid, uuid, uuid[], boolean, text, uuid, uuid, text
) to service_role;

-- ---------------------------------------------------------------------------
-- 5. Owner Alignment & Fail-Closed Postcheck
-- ---------------------------------------------------------------------------

do $postcheck$
declare
  v_target_owner_oid oid;
  v_owner name;
  v_can_set_owner boolean := false;
  v_proc_owner oid;
  v_sig text;
  v_public_sigs text[] := array[
    'public.worker_identity_attach_project(uuid, uuid, uuid, jsonb, text)',
    'public.worker_identity_confirm_temporary_loan(uuid, uuid, uuid, text, text, text)',
    'public.worker_identity_list_transfer_notifications(uuid, boolean, integer)',
    'public.direct_entry_read_projection(uuid, uuid, uuid)',
    'public.worker_identity_list_workers_filtered(uuid, text, uuid, text, text, text, integer, date, uuid, text, text, date, date, text, text, boolean)',
    'public.worker_identity_get_worker_directory_by_entry(uuid, text, uuid, text, date)',
    'public.direct_entry_reporting_team_drill_down(uuid, uuid, text, jsonb, text, integer)',
    'public.direct_entry_reporting_overview(uuid, uuid, date, date, text)',
    'public.partner_vendor_recruitment_summary(uuid, uuid, date, date, text, text)',
    'public.bi_home_get_summary_v1(uuid, uuid)',
    'public.direct_entry_workforce_reporting_scoped(uuid, uuid, jsonb)',
    'public.crm_list_offboarding_candidates_v3(uuid, uuid, integer, integer, text[], text, uuid, text, integer, integer, text, boolean)',
    'public.crm_enqueue_offboarding_candidates_v1(uuid, uuid, uuid[], boolean, text, uuid, uuid, text)'
  ];
  v_internal_sigs text[] := array[
    'public.direct_entry_entry_version_guard()',
    'public.worker_identity__internal_loan_kpi_eligible(uuid, text, uuid, date)',
    'public.worker_identity__internal_home_entry_loan_state(uuid)',
    'public.worker_identity__internal_sync_transfer_notifications(uuid, uuid)',
    'public.worker_identity__internal_evaluate_transfer_on_start(uuid, date, boolean)',
    'public.worker_identity__internal_reconcile_source_off(uuid, text, boolean)',
    'public.worker_attendance__internal_detect_mid_shift_project_change(uuid, uuid, text, date)',
    'public.worker_identity__internal_build_profile_summary(uuid, uuid, uuid, boolean)',
    'public.direct_entry_list_workers_search(text, uuid, uuid, text, text, uuid, text, text, integer, date, date, text, text)',
    'public.direct_entry_reporting__internal_de_option_buckets(jsonb)',
    'public.direct_entry_reporting__internal_scoped_facts_entries(jsonb, date, date, text, text)',
    'public.hrp_profile__internal_build_unified(uuid, uuid, text, boolean, date, date, date)',
    'public.crm__internal_trg_employment_status_offboarding()'
  ];
  v_overload_count integer;
begin
  select c.relowner, r.rolname
    into v_target_owner_oid, v_owner
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entries'::pg_catalog.regclass;

  v_can_set_owner := pg_catalog.pg_has_role(current_user, v_target_owner_oid, 'SET');

  foreach v_sig in array (v_public_sigs || v_internal_sigs) loop
    select p.proowner into v_proc_owner
      from pg_catalog.pg_proc p
     where p.oid = v_sig::pg_catalog.regprocedure;
    if v_can_set_owner and v_proc_owner is distinct from v_target_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_owner);
    end if;
  end loop;

  -- Verify public RPCs: service_role EXECUTE ONLY, zero client/PUBLIC grants
  foreach v_sig in array v_public_sigs loop
    if not pg_catalog.has_function_privilege('service_role', v_sig, 'EXECUTE') then
      raise exception 'POSTCHECK_MISSING_SERVICE_ROLE_GRANT: %', v_sig;
    end if;
    if pg_catalog.has_function_privilege('anon', v_sig, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_sig, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_sig, 'EXECUTE') then
      raise exception 'POSTCHECK_BROAD_GRANT: %', v_sig;
    end if;
  end loop;

  -- Verify internal helpers: zero grants including service_role
  foreach v_sig in array v_internal_sigs loop
    if pg_catalog.has_function_privilege('service_role', v_sig, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_sig, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_sig, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_sig, 'EXECUTE') then
      raise exception 'POSTCHECK_INTERNAL_HELPER_GRANTED: %', v_sig;
    end if;
  end loop;

  -- Verify 0 PGRST203 overloads on worker_identity_confirm_temporary_loan and worker_identity_attach_project
  select count(*)::integer
    into v_overload_count
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname in (
       'worker_identity_confirm_temporary_loan',
       'worker_identity_attach_project',
       'worker_identity_list_transfer_notifications',
       'direct_entry_reporting_overview',
       'direct_entry_workforce_reporting_scoped'
     )
   group by p.proname
  having count(*) > 1
   limit 1;

  if coalesce(v_overload_count, 0) > 1 then
    raise exception 'POSTCHECK_PGRST203_OVERLOAD_DETECTED';
  end if;
end
$postcheck$;

commit;

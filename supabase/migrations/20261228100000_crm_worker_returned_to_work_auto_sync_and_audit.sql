-- =============================================================================
-- Migration #398: CRM Returned-to-Work Auto-Sync & Manual Audit RPC
--
-- Problem solved:
--   When a previously offboarded worker (or CRM lead) returns to work — either
--   via a newly CONFIRMED active ON direct_entry OR by flipping an existing
--   direct_entry back from OFF -> ON — open CRM cycles in Kho chung (QUEUED),
--   Kho Vendor (QUEUED), or ASSIGNED pre-Step-4 stages were NOT updated or
--   closed automatically, causing agents to call workers already on the job.
--
-- Changes:
--   1. Expand check constraints:
--      - public.crm_assignment_events.event_kind: add 'CLOSE_RETURNED_TO_WORK'
--      - public.crm_notifications.kind: add 'WORKER_RETURNED_TO_WORK'
--   2. Add internal helper
--      public.crm__internal_close_open_cycles_for_returned_worker(uuid, text, boolean):
--      - O(1) indexed lookup via crm_contacts_worker_uidx + merged worker family.
--      - Auto-closes QUEUED (Kho chung & Kho Vendor), ASSIGNED unworked (NEW,
--        first_attempt_at IS NULL), and OFFBOARDING cycles reopened OFF -> ON,
--        with close_reason_code = 'WORKER_RETURNED_TO_WORK', preserving
--        archived_to_stop_care = false & do_not_contact = false so future
--        offboarding remains eligible.
--      - For ASSIGNED worked cycles (CONTACTING / INTERVIEW_SCHEDULED) on a new
--        confirmed entry, preserves the open cycle (so agents can still enter
--        CCCD for attribution credit) and emits a WORKER_RETURNED_TO_WORK alert.
--      - NEVER touches Step-4 handoff cycles (PENDING_INTAKE or active
--        crm_conversions in WAITING_ENTRY / PENDING_RECONCILE / CONFIRMED).
--   3. Wire helper into:
--      - public.crm__internal_sync_entry_conversion(uuid)
--      - public.crm__internal_trg_employment_status_offboarding() (handles ON
--        events and excludes WORKER_RETURNED_TO_WORK from 30d recare cooldown)
--   4. Add manager-scoped manual audit & bulk close RPC:
--      - public.crm_audit_returned_to_work_leads_v1(...) with dry-run preview
--        (counts by bucket + up to 50 sample rows) and idempotent batched close.
-- (append-only forward migration; strict LF; zero PGRST203 overloads)
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Expand CHECK Constraints
-- =============================================================================

alter table public.crm_assignment_events
  drop constraint if exists crm_assignment_events_kind_chk;

alter table public.crm_assignment_events
  add constraint crm_assignment_events_kind_chk
  check (
    event_kind = any (array[
      'MANUAL_ASSIGN'::text,
      'MANUAL_REASSIGN'::text,
      'SELF_CLAIM'::text,
      'MANUAL_CREATE'::text,
      'INBOX_ASSIGN'::text,
      'PRIORITY_AUTO_ASSIGN'::text,
      'WEIGHTED_AUTO_ASSIGN'::text,
      'RECLAIM_PRIORITY_EXPIRED'::text,
      'RECLAIM_UNWORKED_EXPIRED'::text,
      'RELEASE_TO_POOL'::text,
      'PROPOSE_STOP_CARE'::text,
      'CANCEL_STOP_CARE_PROPOSAL'::text,
      'MOVE_TO_STOP_CARE'::text,
      'REJECT_STOP_CARE_PROPOSAL'::text,
      'RESTORE_FROM_STOP_CARE'::text,
      'CLOSE_RETURNED_TO_WORK'::text
    ])
  );

alter table public.crm_notifications
  drop constraint if exists crm_notifications_kind_chk;

alter table public.crm_notifications
  add constraint crm_notifications_kind_chk
  check (
    kind = any (array[
      'PROJECT_APPOINTMENT'::text,
      'ATTRIBUTION_DISPUTE_OPENED'::text,
      'ATTRIBUTION_DISPUTE_RESOLVED'::text,
      'PROJECT_HANDOFF'::text,
      'PROJECT_HANDOFF_REJECTED'::text,
      'INTAKE_MISMATCH_ALERT'::text,
      'WORKER_RETURNED_TO_WORK'::text
    ])
  );

-- =============================================================================
-- SECTION 2: Internal Helper — Close / Alert Open Cycles for Returned Worker
-- =============================================================================

create or replace function public.crm__internal_close_open_cycles_for_returned_worker(
  p_entry_id uuid,
  p_trigger_kind text default 'NEW_CONFIRMED_ENTRY',
  p_already_verified_on boolean default false
)
returns integer
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_entry record;
  v_root_worker_id uuid;
  v_worker_family uuid[];
  v_cycle record;
  v_project_label text;
  v_worker_label text;
  v_close_note text;
  v_should_auto_close boolean;
  v_closed_count integer := 0;
  v_notif_title text;
  v_notif_body text;
  v_notif_key text;
  v_can_notify_owner boolean;
begin
  if p_entry_id is null
     or p_trigger_kind not in ('NEW_CONFIRMED_ENTRY', 'REOPENED_ON_EVENT') then
    return 0;
  end if;

  select
    e.entry_id,
    e.employee_code,
    e.project_id,
    prj.display_name as project_name,
    e.worker_id,
    e.intake_confirmation_status,
    e.first_work_date,
    e.voided_at,
    e.deleted_at,
    e.loan_rejected_at,
    s.state as submission_state,
    wp.worker_code,
    coalesce(
      nullif(pg_catalog.btrim(wp.display_name), ''),
      nullif(pg_catalog.btrim(e.worker_details->>'display_name'), ''),
      e.employee_code
    ) as worker_display_name
  into v_entry
  from public.direct_entries e
  join public.direct_entry_submissions s
    on s.submission_id = e.submission_id
  left join public.worker_profiles wp
    on wp.worker_id = e.worker_id
  left join public.direct_entry_projects prj
    on prj.project_id = e.project_id
  where e.entry_id = p_entry_id;

  if not found
     or v_entry.submission_state <> 'SUBMITTED'
     or v_entry.voided_at is not null
     or v_entry.deleted_at is not null
     or v_entry.loan_rejected_at is not null
     or v_entry.worker_id is null then
    return 0;
  end if;

  if p_trigger_kind = 'NEW_CONFIRMED_ENTRY'
     and v_entry.intake_confirmation_status <> 'CONFIRMED' then
    return 0;
  end if;

  if not p_already_verified_on
     and public.crm__internal_entry_latest_status(p_entry_id) is distinct from 'ON' then
    return 0;
  end if;

  v_root_worker_id := public.crm__internal_resolve_root_worker_id(v_entry.worker_id);
  if v_root_worker_id is null then
    return 0;
  end if;

  with recursive worker_family(worker_id) as (
    select v_root_worker_id
    union
    select wp.worker_id
      from public.worker_profiles wp
      join worker_family wf
        on wp.merged_into_worker_id = wf.worker_id
  )
  select pg_catalog.array_agg(wf.worker_id)
    into v_worker_family
    from worker_family wf;

  if coalesce(pg_catalog.array_length(v_worker_family, 1), 0) = 0 then
    return 0;
  end if;

  v_project_label := coalesce(nullif(pg_catalog.btrim(v_entry.project_name), ''), v_entry.project_id);
  v_worker_label := coalesce(v_entry.worker_display_name, v_entry.employee_code)
    || case when v_entry.worker_code is not null then ' (' || v_entry.worker_code || ')' else '' end;

  if p_trigger_kind = 'REOPENED_ON_EVENT' then
    v_close_note := pg_catalog.left(
      'Tự động đóng: NLĐ đã được chuyển lại trạng thái đang làm việc (ON) tại '
      || v_project_label || ' (' || v_entry.employee_code || ')',
      1000
    );
  else
    v_close_note := pg_catalog.left(
      'Tự động đóng: NLĐ đã đi làm lại tại '
      || v_project_label || ' (' || v_entry.employee_code || ')',
      1000
    );
  end if;

  for v_cycle in
    select
      c.care_cycle_id,
      c.contact_id,
      c.queue_state,
      c.stage,
      c.latest_source_channel,
      c.assigned_app_user_id,
      c.first_attempt_at
    from public.crm_contacts ct
    join public.crm_care_cycles c
      on c.contact_id = ct.contact_id
    where ct.worker_id = any(v_worker_family)
      and c.queue_state in ('QUEUED', 'ASSIGNED')
      and not c.archived_to_stop_care
      and c.stage not in ('PENDING_INTAKE', 'CONVERTED', 'CLOSED_NO_CONVERT')
      and not exists (
        select 1
          from public.crm_conversions cv
         where cv.care_cycle_id = c.care_cycle_id
           and cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE', 'CONFIRMED')
      )
    order by c.care_cycle_id asc
    for update of c skip locked
  loop
    v_should_auto_close := (
      v_cycle.queue_state = 'QUEUED'
      or (
        v_cycle.queue_state = 'ASSIGNED'
        and v_cycle.stage = 'NEW'
        and v_cycle.first_attempt_at is null
      )
      or (
        p_trigger_kind = 'REOPENED_ON_EVENT'
        and v_cycle.latest_source_channel = 'OFFBOARDING'
      )
    );

    v_can_notify_owner := (
      v_cycle.assigned_app_user_id is not null
      and exists (
        select 1
          from public.direct_entry_app_users ru
         where ru.app_user_id = v_cycle.assigned_app_user_id
           and ru.enabled = true
           and not public.direct_entry_authz__internal_is_external_account(ru.app_user_id)
           and not public.crm__internal_is_bod_viewer_only(ru.app_user_id)
      )
    );

    if v_should_auto_close then
      update public.crm_care_cycles c
         set queue_state = 'CLOSED',
             stage = 'CLOSED_NO_CONVERT',
             next_action_due_at = null,
             priority_reclaim_due_at = null,
             stop_care_proposed_at = null,
             stop_care_proposed_by_app_user_id = null,
             stop_care_proposed_reason_code = null,
             stop_care_proposed_note = null,
             closed_at = coalesce(c.closed_at, v_now),
             close_reason_code = 'WORKER_RETURNED_TO_WORK',
             close_note = v_close_note,
             version = c.version + 1
       where c.care_cycle_id = v_cycle.care_cycle_id;

      insert into public.crm_assignment_events (
        care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
        actor_app_user_id, reason, metadata, created_at
      ) values (
        v_cycle.care_cycle_id,
        'CLOSE_RETURNED_TO_WORK',
        v_cycle.assigned_app_user_id,
        null,
        null,
        pg_catalog.left(v_close_note, 500),
        pg_catalog.jsonb_build_object(
          'trigger_kind', p_trigger_kind,
          'entry_id', v_entry.entry_id,
          'employee_code', v_entry.employee_code,
          'project_id', v_entry.project_id,
          'project_name', v_project_label,
          'previous_queue_state', v_cycle.queue_state,
          'previous_stage', v_cycle.stage
        ),
        v_now
      );

      v_closed_count := v_closed_count + 1;

      if v_can_notify_owner then
        v_notif_title := pg_catalog.left(
          'NLĐ đã đi làm lại — hồ sơ CRM tự động đóng: ' || v_worker_label,
          300
        );
        v_notif_body := pg_catalog.left(
          'NLĐ ' || v_worker_label
          || case
               when p_trigger_kind = 'REOPENED_ON_EVENT'
                 then ' đã được chuyển lại trạng thái đang làm việc (ON) tại dự án '
               else ' đã đi làm lại tại dự án '
             end
          || v_project_label || ' (mã đợt ' || v_entry.employee_code
          || '). Hồ sơ CRM đã được tự động đóng để tránh gọi nhầm.',
          2000
        );
        v_notif_key := 'worker_returned_closed:' || v_entry.entry_id::text || ':cycle:' || v_cycle.care_cycle_id::text;

        insert into public.crm_notifications (
          recipient_app_user_id, kind, event_key,
          care_cycle_id, project_id,
          title, body, deep_link_path
        ) values (
          v_cycle.assigned_app_user_id,
          'WORKER_RETURNED_TO_WORK',
          v_notif_key,
          v_cycle.care_cycle_id,
          v_entry.project_id,
          v_notif_title,
          v_notif_body,
          '/crm/leads?open_cycle_id=' || v_cycle.care_cycle_id::text
        )
        on conflict (recipient_app_user_id, event_key) do update
          set care_cycle_id = excluded.care_cycle_id,
              project_id = excluded.project_id,
              title = excluded.title,
              body = excluded.body,
              deep_link_path = excluded.deep_link_path,
              read_at = null;
      end if;
    elsif v_can_notify_owner then
      v_notif_title := pg_catalog.left(
        'NLĐ đang chăm sóc đã đi làm lại (ON): ' || v_worker_label,
        300
      );
      v_notif_body := pg_catalog.left(
        'NLĐ ' || v_worker_label
        || ' đã có đợt làm việc đang ON tại dự án ' || v_project_label
        || ' (mã đợt ' || v_entry.employee_code
        || '). Vui lòng kiểm tra trước khi gọi lại — nếu anh/chị đã tư vấn, hãy cập nhật CCCD để chốt ghi công hoặc đóng hồ sơ.',
        2000
      );
      v_notif_key := 'worker_returned_alert:' || v_entry.entry_id::text || ':cycle:' || v_cycle.care_cycle_id::text;

      insert into public.crm_notifications (
        recipient_app_user_id, kind, event_key,
        care_cycle_id, project_id,
        title, body, deep_link_path
      ) values (
        v_cycle.assigned_app_user_id,
        'WORKER_RETURNED_TO_WORK',
        v_notif_key,
        v_cycle.care_cycle_id,
        v_entry.project_id,
        v_notif_title,
        v_notif_body,
        '/crm/leads?open_cycle_id=' || v_cycle.care_cycle_id::text
      )
      on conflict (recipient_app_user_id, event_key) do update
        set care_cycle_id = excluded.care_cycle_id,
            project_id = excluded.project_id,
            title = excluded.title,
            body = excluded.body,
            deep_link_path = excluded.deep_link_path,
            read_at = null;
    end if;
  end loop;

  return v_closed_count;
exception
  when others then
    return v_closed_count;
end;
$function$;

revoke all on function public.crm__internal_close_open_cycles_for_returned_worker(uuid, text, boolean)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 3: Wire Auto-Sync into public.crm__internal_sync_entry_conversion
-- =============================================================================

create or replace function public.crm__internal_sync_entry_conversion(p_entry_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_entry record;
  v_latest_status text;
  v_root_worker_id uuid;
  v_worker_family uuid[];
  v_entry_ts timestamptz;
  v_conv public.crm_conversions%rowtype;
  v_cycle public.crm_care_cycles%rowtype;
  v_void_cycle_ids uuid[];
  v_cand_cycle_id uuid := null;
  v_cand_tier text := null;
  v_cand_status text := null;
  v_cand_close_reason text := null;
  v_cand_note text := null;
  v_cand_project_id text := null;
  v_owner_app_user_id uuid;
  v_expected_project_id text;
  v_already_reconciled boolean := false;
  v_project_matches boolean := false;
  v_source_matches boolean := false;
  v_is_dual_param_mismatch boolean := false;
  v_was_already_pending_same_entry boolean := false;
  v_cycle_protection timestamptz;
  v_eff_protection timestamptz;
  v_confirm_ts timestamptz;
  v_expected_project_name text;
  v_actual_project_name text;
  v_actual_recruiter_name text;
  v_worker_label text;
  v_notif_title text;
  v_notif_body text;
begin
  if p_entry_id is null then
    return;
  end if;

  select
    e.entry_id,
    e.employee_code,
    e.project_id,
    e.provider_type,
    e.vendor_id,
    e.recruiter_id,
    e.first_work_date,
    e.worker_id,
    e.worker_details,
    e.intake_confirmation_status,
    e.intake_confirmed_at,
    e.voided_at,
    e.deleted_at,
    e.loan_rejected_at,
    e.created_at,
    s.state as submission_state,
    s.submitted_at,
    wp.worker_code,
    wp.phone as wp_phone,
    wp.display_name as wp_display_name
  into v_entry
  from public.direct_entries e
  join public.direct_entry_submissions s
    on s.submission_id = e.submission_id
  left join public.worker_profiles wp
    on wp.worker_id = e.worker_id
  where e.entry_id = p_entry_id;

  if not found then
    return;
  end if;

  if v_entry.voided_at is not null or v_entry.deleted_at is not null then
    select array(
      select distinct cv.care_cycle_id
        from public.crm_conversions cv
       where cv.entry_id = p_entry_id
          or cv.candidate_entry_id = p_entry_id
       order by cv.care_cycle_id asc
    ) into v_void_cycle_ids;

    if coalesce(pg_catalog.array_length(v_void_cycle_ids, 1), 0) = 0 then
      return;
    end if;

    perform 1
      from public.crm_care_cycles c
     where c.care_cycle_id = any(v_void_cycle_ids)
     order by c.care_cycle_id asc
     for update;

    perform 1
      from public.crm_conversions cv
     where cv.care_cycle_id = any(v_void_cycle_ids)
       and (cv.entry_id = p_entry_id or cv.candidate_entry_id = p_entry_id)
     order by cv.conversion_id asc
     for update;

    perform pg_catalog.pg_advisory_xact_lock(public.crm__internal_lock_key('conv_entry:' || p_entry_id::text));

    update public.crm_conversions cv
       set status = case
             when cv.status = 'PENDING_RECONCILE' and cv.match_tier = 'TIER3_MANAGER_RECONCILED' then 'REJECTED'
             else cv.status
           end,
           candidate_entry_id = null,
           reconcile_reason = case
             when cv.status = 'PENDING_RECONCILE' and cv.match_tier = 'TIER3_MANAGER_RECONCILED'
               then coalesce(cv.reconcile_reason, 'Tự động đóng do đợt làm việc đã rút hoặc hủy')
             else cv.reconcile_reason
           end,
           reconciled_at = case
             when cv.status = 'PENDING_RECONCILE' and cv.match_tier = 'TIER3_MANAGER_RECONCILED'
               then coalesce(cv.reconciled_at, v_now)
             else cv.reconciled_at
           end,
           version = cv.version + 1
     where cv.candidate_entry_id = p_entry_id
       and cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE');

    for v_conv in
      select cv.*
        from public.crm_conversions cv
       where cv.entry_id = p_entry_id
         and cv.status = 'CONFIRMED'
       order by cv.conversion_id asc
    loop
      update public.crm_conversions cv
         set status = 'WAITING_ENTRY',
             entry_id = null,
             candidate_entry_id = null,
             confirmed_at = null,
             version = cv.version + 1
       where cv.conversion_id = v_conv.conversion_id;

      select c.*
        into v_cycle
        from public.crm_care_cycles c
       where c.care_cycle_id = v_conv.care_cycle_id;

      if found
         and v_cycle.queue_state = 'CLOSED'
         and v_cycle.stage = 'CONVERTED'
         and v_conv.protection_expires_at > v_now
         and not exists (
           select 1
             from public.crm_care_cycles o
            where o.contact_id = v_cycle.contact_id
              and o.queue_state in ('QUEUED', 'ASSIGNED')
         ) then
        update public.crm_care_cycles c
           set queue_state = case when c.assigned_app_user_id is not null then 'ASSIGNED' else 'QUEUED' end,
               stage = 'PENDING_INTAKE',
               next_action_due_at = null,
               priority_reclaim_due_at = null,
               closed_at = null,
               close_reason_code = null,
               version = c.version + 1
         where c.care_cycle_id = v_cycle.care_cycle_id;
      end if;
    end loop;

    return;
  end if;

  if v_entry.submission_state <> 'SUBMITTED' then
    return;
  end if;

  v_latest_status := public.crm__internal_entry_latest_status(p_entry_id);
  if v_latest_status is not distinct from 'OFF' then
    return;
  end if;

  -- Fast short-circuit: only active Step-4 handoffs can be matched for conversion;
  -- still auto-close / alert non-Step-4 open cycles if the worker is confirmed ON.
  if not exists (
    select 1
      from public.crm_conversions cv
     where cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE')
       and cv.match_tier <> 'TIER2_HANDOFF_PHONE'
     limit 1
  ) then
    if v_entry.intake_confirmation_status = 'CONFIRMED'
       and v_entry.loan_rejected_at is null
       and v_latest_status = 'ON' then
      perform public.crm__internal_close_open_cycles_for_returned_worker(
        p_entry_id, 'NEW_CONFIRMED_ENTRY', true
      );
    end if;
    return;
  end if;

  if exists (
    select 1
      from public.crm_conversions cv
     where cv.entry_id = p_entry_id
       and cv.status = 'CONFIRMED'
  ) then
    if v_entry.intake_confirmation_status = 'CONFIRMED'
       and v_entry.loan_rejected_at is null
       and v_latest_status = 'ON' then
      perform public.crm__internal_close_open_cycles_for_returned_worker(
        p_entry_id, 'NEW_CONFIRMED_ENTRY', true
      );
    end if;
    return;
  end if;

  v_root_worker_id := public.crm__internal_resolve_root_worker_id(v_entry.worker_id);
  if v_root_worker_id is null then
    return;
  end if;

  v_entry_ts := coalesce(v_entry.intake_confirmed_at, v_entry.submitted_at, v_entry.created_at, v_now);
  v_confirm_ts := coalesce(v_entry.intake_confirmed_at, v_now);

  -- Match ONLY existing Step-4 handoff conversions via root/merged worker_family
  with recursive worker_family(worker_id) as (
    select v_root_worker_id
    union
    select wp.worker_id
      from public.worker_profiles wp
      join worker_family wf
        on wp.merged_into_worker_id = wf.worker_id
  )
  select pg_catalog.array_agg(wf.worker_id)
    into v_worker_family
    from worker_family wf;

  with matched_conversions as materialized (
    select cv.care_cycle_id,
           coalesce(cv.target_project_id, c.target_project_id) as target_project_id,
           cv.protection_expires_at,
           cv.match_tier,
           cv.created_at
      from public.crm_conversions cv
      join public.crm_care_cycles c
        on c.care_cycle_id = cv.care_cycle_id
      join public.crm_contacts ct
        on ct.contact_id = cv.contact_id
     where cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE')
       and cv.match_tier <> 'TIER2_HANDOFF_PHONE'
       and (c.stage = 'PENDING_INTAKE' or cv.match_tier = 'TIER1_WORKER_ID')
       and c.queue_state <> 'CLOSED'
       and (
         cv.worker_id = any(v_worker_family)
         or ct.worker_id = any(v_worker_family)
       )
  )
  select mc.care_cycle_id, mc.target_project_id
    into v_cand_cycle_id, v_cand_project_id
    from matched_conversions mc
   where public.crm__internal_entry_eligible_for_cycle(p_entry_id, mc.care_cycle_id)
     and greatest(mc.protection_expires_at, public.crm__internal_cycle_protection_expires_at(mc.care_cycle_id)) >= v_entry_ts
   order by (mc.match_tier = 'TIER1_WORKER_ID') desc,
            (mc.target_project_id = v_entry.project_id) desc,
            mc.created_at asc
   limit 1;

  if v_cand_cycle_id is null then
    if v_entry.intake_confirmation_status = 'CONFIRMED'
       and v_entry.loan_rejected_at is null
       and v_latest_status = 'ON' then
      perform public.crm__internal_close_open_cycles_for_returned_worker(
        p_entry_id, 'NEW_CONFIRMED_ENTRY', true
      );
    end if;
    return;
  end if;

  v_cand_tier := 'TIER1_WORKER_ID';
  v_cand_close_reason := 'CONVERTED_TIER1';

  select c.*
    into v_cycle
    from public.crm_care_cycles c
   where c.care_cycle_id = v_cand_cycle_id
   for update;

  if not found or v_cycle.queue_state = 'CLOSED' then
    return;
  end if;

  if not public.crm__internal_entry_eligible_for_cycle(p_entry_id, v_cycle.care_cycle_id) then
    return;
  end if;

  select cv.*
    into v_conv
    from public.crm_conversions cv
   where cv.care_cycle_id = v_cand_cycle_id
     and cv.match_tier <> 'TIER2_HANDOFF_PHONE'
     and cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE', 'CONFIRMED')
   for update;

  if v_conv.conversion_id is null or v_conv.match_tier = 'TIER2_HANDOFF_PHONE' then
    return;
  end if;
  if v_conv.status = 'CONFIRMED' then
    return;
  end if;

  v_owner_app_user_id := coalesce(v_conv.marketing_owner_app_user_id, v_cycle.assigned_app_user_id);
  if v_owner_app_user_id is null then
    return;
  end if;

  v_cycle_protection := public.crm__internal_cycle_protection_expires_at(v_cycle.care_cycle_id);
  v_eff_protection := greatest(coalesce(v_conv.protection_expires_at, v_cycle_protection), v_cycle_protection);
  if v_eff_protection < v_entry_ts then
    return;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(public.crm__internal_lock_key('conv_entry:' || p_entry_id::text));

  if exists (
    select 1
      from public.crm_conversions cx
     where cx.entry_id = p_entry_id
       and cx.status = 'CONFIRMED'
  ) then
    return;
  end if;

  v_expected_project_id := coalesce(v_conv.target_project_id, v_cand_project_id, v_cycle.target_project_id);
  v_already_reconciled := (
    v_conv.reconciled_by_app_user_id is not null
    and v_conv.candidate_entry_id = p_entry_id
    and v_conv.status = 'WAITING_ENTRY'
  );
  v_was_already_pending_same_entry := (
    v_conv.status = 'PENDING_RECONCILE'
    and v_conv.candidate_entry_id = p_entry_id
  );

  if v_entry.intake_confirmation_status <> 'CONFIRMED' then
    v_cand_status := 'WAITING_ENTRY';
    v_cand_note := 'Đã khớp đợt làm việc chờ xác nhận đầu vào';
  else
    v_project_matches := (
      v_expected_project_id is null
      or v_entry.project_id = v_expected_project_id
    );
    v_source_matches := public.crm__internal_entry_matches_advisor_source(
      p_entry_id,
      v_owner_app_user_id
    );

    if v_already_reconciled or (v_project_matches and v_source_matches) then
      v_cand_status := 'CONFIRMED';
      v_cand_note := 'Tự động khớp theo hồ sơ NLĐ và nguồn tuyển';
    else
      v_is_dual_param_mismatch := true;
      v_cand_tier := 'TIER3_MANAGER_RECONCILED';
      v_cand_status := 'PENDING_RECONCILE';
      if (not v_project_matches) and (not v_source_matches) then
        v_cand_note := 'Ứng viên vào làm khác dự án tư vấn và đứng tên NVTD khác — cần đối soát ghi công';
      elsif not v_project_matches then
        v_cand_note := 'Ứng viên vào làm khác dự án chỉ định — chờ xác nhận hoặc khiếu nại';
      else
        v_cand_note := 'Ứng viên được ghi nhận khác nguồn tuyển CRM — chờ xác nhận hoặc khiếu nại';
      end if;
    end if;
  end if;

  update public.crm_conversions cv
     set match_tier = v_cand_tier,
         status = v_cand_status,
         protection_expires_at = v_eff_protection,
         worker_id = coalesce(v_root_worker_id, cv.worker_id),
         entry_id = case when v_cand_status = 'CONFIRMED' then p_entry_id else null end,
         candidate_entry_id = case when v_cand_status = 'CONFIRMED' then null else p_entry_id end,
         confirmed_at = case when v_cand_status = 'CONFIRMED' then v_confirm_ts else null end,
         match_confidence_note = v_cand_note,
         version = cv.version + 1
   where cv.conversion_id = v_conv.conversion_id
   returning * into v_conv;

  if v_cand_status = 'CONFIRMED' and v_cycle.queue_state <> 'CLOSED' then
    update public.crm_care_cycles c
       set queue_state = 'CLOSED',
           stage = 'CONVERTED',
           next_action_due_at = null,
           priority_reclaim_due_at = null,
           closed_at = coalesce(c.closed_at, v_confirm_ts),
           close_reason_code = coalesce(c.close_reason_code, v_cand_close_reason),
           version = c.version + 1
     where c.care_cycle_id = v_cycle.care_cycle_id;
  elsif v_cand_status in ('WAITING_ENTRY', 'PENDING_RECONCILE')
        and v_cycle.queue_state = 'ASSIGNED'
        and v_cycle.stage <> 'PENDING_INTAKE' then
    update public.crm_care_cycles c
       set stage = 'PENDING_INTAKE',
           next_action_due_at = null,
           version = c.version + 1
     where c.care_cycle_id = v_cycle.care_cycle_id;
  end if;

  if v_cand_status = 'PENDING_RECONCILE'
     and not v_was_already_pending_same_entry
     and v_is_dual_param_mismatch
     and exists (
       select 1
         from public.direct_entry_app_users ru
        where ru.app_user_id = v_owner_app_user_id
          and ru.enabled = true
          and not public.direct_entry_authz__internal_is_external_account(ru.app_user_id)
          and not public.crm__internal_is_bod_viewer_only(ru.app_user_id)
     ) then
    select coalesce(prj.display_name, v_expected_project_id, 'Chưa chỉ định')
      into v_expected_project_name
      from public.direct_entry_projects prj
     where prj.project_id = v_expected_project_id;

    select coalesce(prj.display_name, v_entry.project_id)
      into v_actual_project_name
      from public.direct_entry_projects prj
     where prj.project_id = v_entry.project_id;

    select case
      when v_entry.provider_type = 'vendor' then coalesce(vnd.display_name, r.display_name, 'Đối tác cung ứng')
      else coalesce(r.display_name, 'Nội bộ HRP')
    end
      into v_actual_recruiter_name
      from public.recruiters r
      left join public.vendors vnd on vnd.vendor_id = v_entry.vendor_id
     where r.recruiter_id = v_entry.recruiter_id;

    v_worker_label := coalesce(
      nullif(pg_catalog.btrim(v_entry.wp_display_name), ''),
      nullif(pg_catalog.btrim(v_entry.worker_details->>'display_name'), ''),
      (select ct.full_name from public.crm_contacts ct where ct.contact_id = v_cycle.contact_id),
      v_entry.employee_code
    );

    v_notif_title := pg_catalog.left(
      'Lệch thông tin tiếp nhận dự án: ' || coalesce(v_worker_label, 'NLĐ')
      || case when v_entry.worker_code is not null then ' (' || v_entry.worker_code || ')' else '' end,
      300
    );
    v_notif_body := pg_catalog.left(
      'NLĐ ' || coalesce(v_worker_label, 'NLĐ')
      || case when v_entry.worker_code is not null then ' (' || v_entry.worker_code || ')' else '' end
      || ' đã được tiếp nhận (mã đợt ' || v_entry.employee_code || ') tại dự án '
      || coalesce(v_actual_project_name, v_entry.project_id)
      || case
           when not v_project_matches and v_expected_project_id is not null
             then ' (khác dự án chỉ định: ' || coalesce(v_expected_project_name, v_expected_project_id) || ')'
           else ''
         end
      || ', nguồn tuyển ghi nhận: ' || coalesce(v_actual_recruiter_name, '—')
      || '. Vui lòng kiểm tra cột Chờ dự án tiếp nhận để bấm Đồng ý kết quả hoặc Khiếu nại ghi công.',
      2000
    );

    insert into public.crm_notifications (
      recipient_app_user_id, kind, event_key,
      care_cycle_id, project_id,
      title, body, deep_link_path
    ) values (
      v_owner_app_user_id,
      'INTAKE_MISMATCH_ALERT',
      'intake_mismatch:' || p_entry_id::text || ':cycle:' || v_cycle.care_cycle_id::text,
      v_cycle.care_cycle_id,
      v_entry.project_id,
      v_notif_title,
      v_notif_body,
      '/crm/leads?open_cycle_id=' || v_cycle.care_cycle_id::text
    )
    on conflict (recipient_app_user_id, event_key) do update
      set care_cycle_id = excluded.care_cycle_id,
          project_id = excluded.project_id,
          title = excluded.title,
          body = excluded.body,
          deep_link_path = excluded.deep_link_path,
          read_at = null;
  end if;
end;
$function$;

revoke all on function public.crm__internal_sync_entry_conversion(uuid)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 4: Wire OFF -> ON Sync & Cooldown Exclusion into Offboarding Trigger
-- =============================================================================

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
  v_lock_pm_id uuid;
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
  if new.status = 'ON' then
    perform public.crm__internal_close_open_cycles_for_returned_worker(
      new.entry_id, 'REOPENED_ON_EVENT', false
    );
    return null;
  end if;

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
           and c.close_reason_code is distinct from 'WORKER_RETURNED_TO_WORK'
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
      acquisition_source_channel, latest_source_channel, latest_source_at,
      target_project_id, target_industrial_park_id,
      offboarding_origin_kind, offboarding_partner_name,
      offboarding_last_project_id, offboarding_last_off_date, offboarding_leave_reason,
      archived_to_stop_care,
      closed_at, close_reason_code, close_note,
      stop_care_at, stop_care_by_app_user_id, stop_care_reason_code, stop_care_note,
      created_at, updated_at
    ) values (
      v_contact.contact_id, 'CLOSED', 'CLOSED_NO_CONVERT',
      'OFFBOARDING', 'OFFBOARDING', v_now,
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

  v_priority_user_id := null;
  if v_origin_kind <> 'VENDOR'
     and v_phone is not null
     and v_policy.auto_assign_offboarding_to_recruiter then
    v_priority_user_id := public.crm__internal_resolve_offboarding_priority_recruiter(v_rec.recruiter_id);
  elsif v_origin_kind = 'VENDOR'
     and v_phone is not null
     and v_policy.auto_assign_vendor_offboarding_to_pm
     and v_rec.project_id is not null then
    for v_lock_pm_id in
      select distinct u.app_user_id
        from public.direct_entry_project_manager_assignments a
        join public.direct_entry_app_user_recruiter_links rl
          on rl.recruiter_id = a.manager_recruiter_id
         and rl.is_current = true
         and rl.verified = true
         and not rl.suspended_by_account_disable
        join public.direct_entry_app_users u
          on u.app_user_id = rl.app_user_id
         and u.enabled = true
       where a.project_id = v_rec.project_id
         and a.is_current = true
         and a.revoked_at is null
         and public.salary_advance__internal_is_effective_project_manager(
               u.app_user_id,
               a.project_id,
               v_auth_date
             )
         and public.crm__internal_user_can_operate_leads(u.app_user_id)
       order by u.app_user_id asc
    loop
      perform pg_catalog.pg_advisory_xact_lock(
        public.crm__internal_lock_key('vendor_off_pm_cap_user:' || v_lock_pm_id::text)
      );
    end loop;

    v_priority_user_id := public.crm__internal_resolve_vendor_offboarding_priority_pm(
      v_rec.project_id,
      v_policy.vendor_offboarding_pm_daily_cap,
      '{}'::jsonb
    );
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
        if v_priority_user_id is not null and v_cycle.queue_state = 'ASSIGNED' then
          update public.crm_care_cycles c
             set assignment_origin = 'PRIORITY_OFFBOARDING_VENDOR_PM',
                 priority_reclaim_due_at = v_now + pg_catalog.make_interval(days => v_policy.vendor_offboarding_pm_priority_days)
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
            'PRIORITY_OFFBOARDING_VENDOR_PM',
            pg_catalog.jsonb_build_object(
              'event_id', new.event_id,
              'entry_id', v_rec.entry_id,
              'project_id', v_rec.project_id,
              'offboarding_origin_kind', 'VENDOR',
              'priority_days', v_policy.vendor_offboarding_pm_priority_days,
              'daily_cap', v_policy.vendor_offboarding_pm_daily_cap
            ),
            v_now
          );
        else
          update public.crm_care_cycles c
             set queue_state = 'QUEUED',
                 assigned_app_user_id = null,
                 assigned_person_id = null,
                 assigned_at = null,
                 assignment_origin = null,
                 priority_reclaim_due_at = null
           where c.care_cycle_id = v_cycle_id;
        end if;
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
  when others then
    return null;
end;
$function$;

revoke all on function public.crm__internal_trg_employment_status_offboarding()
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 5: Manual Audit & Bulk Close RPC (crm_audit_returned_to_work_leads_v1)
-- =============================================================================

create or replace function public.crm_audit_returned_to_work_leads_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_dry_run boolean default true,
  p_include_common_pool boolean default true,
  p_include_vendor_pool boolean default true,
  p_include_assigned_unworked boolean default true,
  p_include_assigned_worked boolean default false,
  p_include_phone_match boolean default false,
  p_batch_limit integer default 500,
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
  v_op text := 'AUDIT_RETURNED_TO_WORK_LEADS';
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_hash text;
  v_replayed jsonb;
  v_rec record;
  v_locked_id uuid;
  v_close_note text;
  v_worker_label text;
  v_notif_title text;
  v_notif_body text;
  v_notif_key text;

  v_common_pool_count integer := 0;
  v_vendor_pool_count integer := 0;
  v_assigned_unworked_count integer := 0;
  v_assigned_worked_count integer := 0;
  v_worker_id_match_count integer := 0;
  v_phone_match_count integer := 0;
  v_total_detected_count integer := 0;
  v_total_selected_count integer := 0;
  v_preview_items jsonb := '[]'::jsonb;

  v_closed_count integer := 0;
  v_closed_common_pool integer := 0;
  v_closed_vendor_pool integer := 0;
  v_closed_assigned_unworked integer := 0;
  v_closed_assigned_worked integer := 0;
  v_remaining_selected_count integer := 0;
  v_has_more boolean := false;
  v_result jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  if not coalesce((v_access->>'can_manage_crm')::boolean, false) then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  if p_dry_run is null
     or p_include_common_pool is null
     or p_include_vendor_pool is null
     or p_include_assigned_unworked is null
     or p_include_assigned_worked is null
     or p_include_phone_match is null
     or p_batch_limit is null
     or p_batch_limit not between 1 and 500 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if not p_dry_run then
    v_hash := public.crm__internal_hash_json(
      pg_catalog.jsonb_build_object(
        'dry_run', false,
        'include_common_pool', p_include_common_pool,
        'include_vendor_pool', p_include_vendor_pool,
        'include_assigned_unworked', p_include_assigned_unworked,
        'include_assigned_worked', p_include_assigned_worked,
        'include_phone_match', p_include_phone_match,
        'batch_limit', p_batch_limit
      )
    );

    v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
    if v_replayed is not null then
      return v_replayed;
    end if;
  end if;

  create temporary table if not exists pg_temp._crm_rtw_matches (
    care_cycle_id uuid primary key,
    contact_id uuid not null,
    full_name text not null,
    worker_code text,
    bucket text not null,
    match_kind text not null,
    queue_state text not null,
    stage text not null,
    latest_source_channel text,
    assigned_app_user_id uuid,
    assigned_display_name text,
    on_entry_id uuid not null,
    on_employee_code text not null,
    on_project_id text not null,
    on_project_name text not null,
    on_first_work_date date,
    lead_created_at timestamptz not null
  ) on commit drop;

  truncate table pg_temp._crm_rtw_matches;

  with active_on_entries as materialized (
    select distinct on (public.crm__internal_resolve_root_worker_id(e.worker_id))
      public.crm__internal_resolve_root_worker_id(e.worker_id) as root_worker_id,
      e.entry_id as on_entry_id,
      e.employee_code as on_employee_code,
      e.project_id as on_project_id,
      coalesce(nullif(pg_catalog.btrim(prj.display_name), ''), e.project_id) as on_project_name,
      e.first_work_date as on_first_work_date,
      wp.worker_code,
      public.crm__internal_normalize_phone(wp.phone) as wp_phone_norm
    from public.direct_entries e
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
     and s.state = 'SUBMITTED'
    left join public.worker_profiles wp
      on wp.worker_id = public.crm__internal_resolve_root_worker_id(e.worker_id)
    left join public.direct_entry_projects prj
      on prj.project_id = e.project_id
    where e.voided_at is null
      and e.deleted_at is null
      and e.loan_rejected_at is null
      and e.intake_confirmation_status = 'CONFIRMED'
      and e.worker_id is not null
      and public.crm__internal_entry_latest_status(e.entry_id) = 'ON'
    order by public.crm__internal_resolve_root_worker_id(e.worker_id), e.created_at desc, e.entry_id desc
  ),
  active_on_family as (
    select
      a.root_worker_id as match_worker_id,
      a.on_entry_id,
      a.on_employee_code,
      a.on_project_id,
      a.on_project_name,
      a.on_first_work_date,
      a.worker_code
    from active_on_entries a
    union all
    select
      wp.worker_id as match_worker_id,
      a.on_entry_id,
      a.on_employee_code,
      a.on_project_id,
      a.on_project_name,
      a.on_first_work_date,
      coalesce(a.worker_code, wp.worker_code) as worker_code
    from public.worker_profiles wp
    join active_on_entries a
      on wp.merged_into_worker_id = a.root_worker_id
  ),
  active_on_phones as (
    select distinct on (a.wp_phone_norm)
      a.wp_phone_norm,
      a.on_entry_id,
      a.on_employee_code,
      a.on_project_id,
      a.on_project_name,
      a.on_first_work_date,
      a.worker_code
    from active_on_entries a
    where p_include_phone_match
      and a.wp_phone_norm is not null
    order by a.wp_phone_norm, a.on_first_work_date desc nulls last, a.on_entry_id desc
  ),
  raw_matches as (
    select
      c.care_cycle_id,
      c.contact_id,
      ct.full_name,
      coalesce(af.worker_code, wp_ct.worker_code) as worker_code,
      case
        when c.queue_state = 'QUEUED' and c.offboarding_origin_kind = 'VENDOR' then 'VENDOR_POOL'
        when c.queue_state = 'QUEUED' then 'COMMON_POOL'
        when c.stage = 'NEW' and c.first_attempt_at is null then 'ASSIGNED_UNWORKED'
        else 'ASSIGNED_WORKED'
      end as bucket,
      'WORKER_ID'::text as match_kind,
      1 as match_priority,
      c.queue_state,
      c.stage,
      c.latest_source_channel,
      c.assigned_app_user_id,
      au.display_name as assigned_display_name,
      af.on_entry_id,
      af.on_employee_code,
      af.on_project_id,
      af.on_project_name,
      af.on_first_work_date,
      c.created_at as lead_created_at
    from public.crm_care_cycles c
    join public.crm_contacts ct
      on ct.contact_id = c.contact_id
    join active_on_family af
      on af.match_worker_id = ct.worker_id
    left join public.worker_profiles wp_ct
      on wp_ct.worker_id = ct.worker_id
    left join public.direct_entry_app_users au
      on au.app_user_id = c.assigned_app_user_id
    where c.queue_state in ('QUEUED', 'ASSIGNED')
      and not c.archived_to_stop_care
      and c.stage not in ('PENDING_INTAKE', 'CONVERTED', 'CLOSED_NO_CONVERT')
      and not exists (
        select 1
          from public.crm_conversions cv
         where cv.care_cycle_id = c.care_cycle_id
           and cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE', 'CONFIRMED')
      )

    union all

    select
      c.care_cycle_id,
      c.contact_id,
      ct.full_name,
      ap.worker_code,
      case
        when c.queue_state = 'QUEUED' and c.offboarding_origin_kind = 'VENDOR' then 'VENDOR_POOL'
        when c.queue_state = 'QUEUED' then 'COMMON_POOL'
        when c.stage = 'NEW' and c.first_attempt_at is null then 'ASSIGNED_UNWORKED'
        else 'ASSIGNED_WORKED'
      end as bucket,
      'PHONE'::text as match_kind,
      2 as match_priority,
      c.queue_state,
      c.stage,
      c.latest_source_channel,
      c.assigned_app_user_id,
      au.display_name as assigned_display_name,
      ap.on_entry_id,
      ap.on_employee_code,
      ap.on_project_id,
      ap.on_project_name,
      ap.on_first_work_date,
      c.created_at as lead_created_at
    from public.crm_care_cycles c
    join public.crm_contacts ct
      on ct.contact_id = c.contact_id
    join public.crm_contact_phones cp
      on cp.contact_id = ct.contact_id
     and cp.active = true
     and cp.is_shared_phone = false
    join active_on_phones ap
      on ap.wp_phone_norm = cp.phone_normalized
    left join public.direct_entry_app_users au
      on au.app_user_id = c.assigned_app_user_id
    where p_include_phone_match
      and ct.worker_id is null
      and c.queue_state in ('QUEUED', 'ASSIGNED')
      and not c.archived_to_stop_care
      and c.stage not in ('PENDING_INTAKE', 'CONVERTED', 'CLOSED_NO_CONVERT')
      and not exists (
        select 1
          from public.crm_conversions cv
         where cv.care_cycle_id = c.care_cycle_id
           and cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE', 'CONFIRMED')
      )
  )
  insert into pg_temp._crm_rtw_matches (
    care_cycle_id, contact_id, full_name, worker_code, bucket, match_kind,
    queue_state, stage, latest_source_channel, assigned_app_user_id, assigned_display_name,
    on_entry_id, on_employee_code, on_project_id, on_project_name, on_first_work_date, lead_created_at
  )
  select distinct on (rm.care_cycle_id)
    rm.care_cycle_id, rm.contact_id, rm.full_name, rm.worker_code, rm.bucket, rm.match_kind,
    rm.queue_state, rm.stage, rm.latest_source_channel, rm.assigned_app_user_id, rm.assigned_display_name,
    rm.on_entry_id, rm.on_employee_code, rm.on_project_id, rm.on_project_name, rm.on_first_work_date, rm.lead_created_at
  from raw_matches rm
  order by rm.care_cycle_id, rm.match_priority asc, rm.on_first_work_date desc nulls last;

  select
    pg_catalog.count(*) filter (where m.bucket = 'COMMON_POOL')::integer,
    pg_catalog.count(*) filter (where m.bucket = 'VENDOR_POOL')::integer,
    pg_catalog.count(*) filter (where m.bucket = 'ASSIGNED_UNWORKED')::integer,
    pg_catalog.count(*) filter (where m.bucket = 'ASSIGNED_WORKED')::integer,
    pg_catalog.count(*) filter (where m.match_kind = 'WORKER_ID')::integer,
    pg_catalog.count(*) filter (where m.match_kind = 'PHONE')::integer,
    pg_catalog.count(*)::integer,
    pg_catalog.count(*) filter (
      where (p_include_common_pool and m.bucket = 'COMMON_POOL')
         or (p_include_vendor_pool and m.bucket = 'VENDOR_POOL')
         or (p_include_assigned_unworked and m.bucket = 'ASSIGNED_UNWORKED')
         or (p_include_assigned_worked and m.bucket = 'ASSIGNED_WORKED')
    )::integer
  into
    v_common_pool_count,
    v_vendor_pool_count,
    v_assigned_unworked_count,
    v_assigned_worked_count,
    v_worker_id_match_count,
    v_phone_match_count,
    v_total_detected_count,
    v_total_selected_count
  from pg_temp._crm_rtw_matches m;

  if p_dry_run then
    select coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'care_cycle_id', s.care_cycle_id,
          'contact_id', s.contact_id,
          'full_name', s.full_name,
          'worker_code', s.worker_code,
          'bucket', s.bucket,
          'match_kind', s.match_kind,
          'queue_state', s.queue_state,
          'stage', s.stage,
          'latest_source_channel', s.latest_source_channel,
          'assigned_display_name', s.assigned_display_name,
          'on_project_id', s.on_project_id,
          'on_project_name', s.on_project_name,
          'on_employee_code', s.on_employee_code,
          'on_first_work_date', s.on_first_work_date,
          'lead_created_at', public.crm__internal_iso_utc(s.lead_created_at)
        )
      ),
      '[]'::jsonb
    )
    into v_preview_items
    from (
      select m.*
        from pg_temp._crm_rtw_matches m
       where (p_include_common_pool and m.bucket = 'COMMON_POOL')
          or (p_include_vendor_pool and m.bucket = 'VENDOR_POOL')
          or (p_include_assigned_unworked and m.bucket = 'ASSIGNED_UNWORKED')
          or (p_include_assigned_worked and m.bucket = 'ASSIGNED_WORKED')
       order by m.lead_created_at desc, m.care_cycle_id asc
       limit 50
    ) s;

    return pg_catalog.jsonb_build_object(
      'dry_run', true,
      'total_detected_count', v_total_detected_count,
      'total_selected_count', v_total_selected_count,
      'common_pool_count', v_common_pool_count,
      'vendor_pool_count', v_vendor_pool_count,
      'assigned_unworked_count', v_assigned_unworked_count,
      'assigned_worked_count', v_assigned_worked_count,
      'worker_id_match_count', v_worker_id_match_count,
      'phone_match_count', v_phone_match_count,
      'closed_count', 0,
      'closed_common_pool_count', 0,
      'closed_vendor_pool_count', 0,
      'closed_assigned_unworked_count', 0,
      'closed_assigned_worked_count', 0,
      'remaining_selected_count', v_total_selected_count,
      'has_more', v_total_selected_count > p_batch_limit,
      'preview_items', v_preview_items
    );
  end if;

  for v_rec in
    select m.*
      from pg_temp._crm_rtw_matches m
     where (p_include_common_pool and m.bucket = 'COMMON_POOL')
        or (p_include_vendor_pool and m.bucket = 'VENDOR_POOL')
        or (p_include_assigned_unworked and m.bucket = 'ASSIGNED_UNWORKED')
        or (p_include_assigned_worked and m.bucket = 'ASSIGNED_WORKED')
     order by m.lead_created_at desc, m.care_cycle_id asc
     limit p_batch_limit
  loop
    select c.care_cycle_id
      into v_locked_id
      from public.crm_care_cycles c
     where c.care_cycle_id = v_rec.care_cycle_id
       and c.queue_state in ('QUEUED', 'ASSIGNED')
       and not c.archived_to_stop_care
       and c.stage not in ('PENDING_INTAKE', 'CONVERTED', 'CLOSED_NO_CONVERT')
       and not exists (
         select 1
           from public.crm_conversions cv
          where cv.care_cycle_id = c.care_cycle_id
            and cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE', 'CONFIRMED')
       )
     for update skip locked;

    if v_locked_id is null then
      continue;
    end if;

    v_close_note := pg_catalog.left(
      'Rà soát thủ công: NLĐ đã đi làm lại tại '
      || v_rec.on_project_name || ' (' || v_rec.on_employee_code || ')',
      1000
    );

    update public.crm_care_cycles c
       set queue_state = 'CLOSED',
           stage = 'CLOSED_NO_CONVERT',
           next_action_due_at = null,
           priority_reclaim_due_at = null,
           stop_care_proposed_at = null,
           stop_care_proposed_by_app_user_id = null,
           stop_care_proposed_reason_code = null,
           stop_care_proposed_note = null,
           closed_at = coalesce(c.closed_at, v_now),
           close_reason_code = 'WORKER_RETURNED_TO_WORK',
           close_note = v_close_note,
           version = c.version + 1
     where c.care_cycle_id = v_locked_id;

    insert into public.crm_assignment_events (
      care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
      actor_app_user_id, reason, metadata, created_at
    ) values (
      v_locked_id,
      'CLOSE_RETURNED_TO_WORK',
      v_rec.assigned_app_user_id,
      null,
      p_app_user_id,
      pg_catalog.left(v_close_note, 500),
      pg_catalog.jsonb_build_object(
        'manual_audit', true,
        'bucket', v_rec.bucket,
        'match_kind', v_rec.match_kind,
        'entry_id', v_rec.on_entry_id,
        'employee_code', v_rec.on_employee_code,
        'project_id', v_rec.on_project_id,
        'project_name', v_rec.on_project_name,
        'previous_queue_state', v_rec.queue_state,
        'previous_stage', v_rec.stage
      ),
      v_now
    );

    if v_rec.assigned_app_user_id is not null
       and exists (
         select 1
           from public.direct_entry_app_users ru
          where ru.app_user_id = v_rec.assigned_app_user_id
            and ru.enabled = true
            and not public.direct_entry_authz__internal_is_external_account(ru.app_user_id)
            and not public.crm__internal_is_bod_viewer_only(ru.app_user_id)
       ) then
      v_worker_label := v_rec.full_name
        || case when v_rec.worker_code is not null then ' (' || v_rec.worker_code || ')' else '' end;
      v_notif_title := pg_catalog.left(
        'Hồ sơ CRM đã đóng qua rà soát NLĐ đi làm lại: ' || v_worker_label,
        300
      );
      v_notif_body := pg_catalog.left(
        'NLĐ ' || v_worker_label
        || ' đã đi làm lại (ON) tại dự án ' || v_rec.on_project_name
        || ' (mã đợt ' || v_rec.on_employee_code
        || '). Quản lý đã rà soát và đóng hồ sơ CRM để tránh gọi nhầm.',
        2000
      );
      v_notif_key := 'worker_returned_audit:' || v_rec.on_entry_id::text || ':cycle:' || v_locked_id::text;

      insert into public.crm_notifications (
        recipient_app_user_id, kind, event_key,
        care_cycle_id, project_id,
        title, body, deep_link_path
      ) values (
        v_rec.assigned_app_user_id,
        'WORKER_RETURNED_TO_WORK',
        v_notif_key,
        v_locked_id,
        v_rec.on_project_id,
        v_notif_title,
        v_notif_body,
        '/crm/leads?open_cycle_id=' || v_locked_id::text
      )
      on conflict (recipient_app_user_id, event_key) do update
        set care_cycle_id = excluded.care_cycle_id,
            project_id = excluded.project_id,
            title = excluded.title,
            body = excluded.body,
            deep_link_path = excluded.deep_link_path,
            read_at = null;
    end if;

    v_closed_count := v_closed_count + 1;
    if v_rec.bucket = 'COMMON_POOL' then
      v_closed_common_pool := v_closed_common_pool + 1;
    elsif v_rec.bucket = 'VENDOR_POOL' then
      v_closed_vendor_pool := v_closed_vendor_pool + 1;
    elsif v_rec.bucket = 'ASSIGNED_UNWORKED' then
      v_closed_assigned_unworked := v_closed_assigned_unworked + 1;
    else
      v_closed_assigned_worked := v_closed_assigned_worked + 1;
    end if;
  end loop;

  v_remaining_selected_count := greatest(v_total_selected_count - v_closed_count, 0);
  v_has_more := (v_remaining_selected_count > 0 and v_closed_count > 0);

  v_result := pg_catalog.jsonb_build_object(
    'dry_run', false,
    'total_detected_count', v_total_detected_count,
    'total_selected_count', v_total_selected_count,
    'common_pool_count', v_common_pool_count,
    'vendor_pool_count', v_vendor_pool_count,
    'assigned_unworked_count', v_assigned_unworked_count,
    'assigned_worked_count', v_assigned_worked_count,
    'worker_id_match_count', v_worker_id_match_count,
    'phone_match_count', v_phone_match_count,
    'closed_count', v_closed_count,
    'closed_common_pool_count', v_closed_common_pool,
    'closed_vendor_pool_count', v_closed_vendor_pool,
    'closed_assigned_unworked_count', v_closed_assigned_unworked,
    'closed_assigned_worked_count', v_closed_assigned_worked,
    'remaining_selected_count', v_remaining_selected_count,
    'has_more', v_has_more,
    'preview_items', '[]'::jsonb
  );

  return public.crm__internal_idem_save(v_scope, v_op, p_idempotency_key, v_hash, v_result);
end;
$function$;

revoke all on function public.crm_audit_returned_to_work_leads_v1(
  uuid, uuid, boolean, boolean, boolean, boolean, boolean, boolean, integer, text
) from public, anon, authenticated;

grant execute on function public.crm_audit_returned_to_work_leads_v1(
  uuid, uuid, boolean, boolean, boolean, boolean, boolean, boolean, integer, text
) to service_role;

commit;

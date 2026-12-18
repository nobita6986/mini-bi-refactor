-- 20261218150000_crm_step4_only_attribution_and_cleanup.sql
-- Enforce Step-4-only attribution, reconciliation, and attribution disputes:
--   - Step 3 INTERVIEW appointment no longer opens TIER2_HANDOFF_PHONE protection or syncs entries.
--   - Entry submission sync (crm__internal_sync_entry_conversion) matches ONLY existing Step-4 handoffs.
--   - Attribution disputes (crm_create_attribution_dispute_v1) require Step 4 (PENDING_INTAKE / non-TIER2 conversion).
--   - Idempotent cleanup of legacy Step-3 protection rows, false PENDING_RECONCILE rows, and 0-touch Step-1 CONFIRMED rows.

begin;

-- =============================================================================
-- 1. public.crm_upsert_appointment_v1: keep stage INTERVIEW_SCHEDULED & PM alerts,
--    stop creating TIER2_HANDOFF_PHONE protection rows or retroactive sync.
-- =============================================================================
create or replace function public.crm_upsert_appointment_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_care_cycle_id uuid,
  p_appointment_id uuid default null,
  p_expected_version integer default null,
  p_appointment_kind text default 'CALLBACK',
  p_status text default 'SCHEDULED',
  p_scheduled_at timestamptz default null,
  p_target_project_id text default null,
  p_target_industrial_park_id uuid default null,
  p_handoff_phone text default null,
  p_note text default null,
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
  v_can_manage boolean;
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'UPSERT_APPOINTMENT';
  v_auth_date date := public.direct_entry_authorization_date();
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_kind text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_appointment_kind, 'CALLBACK')));
  v_status text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_status, 'SCHEDULED')));
  v_project_id text := nullif(pg_catalog.btrim(p_target_project_id), '');
  v_handoff_phone text;
  v_effective_handoff_phone text;
  v_effective_project_id text;
  v_note text := nullif(pg_catalog.btrim(p_note), '');
  v_scheduled_date_vn date;
  v_cycle public.crm_care_cycles%rowtype;
  v_existing_appt public.crm_appointments%rowtype;
  v_saved_appt public.crm_appointments%rowtype;
  v_remaining_scheduled_at timestamptz;
  v_next_due_at timestamptz;
  v_protection_expires timestamptz;
  v_conv public.crm_conversions%rowtype;
  v_pm_app_user_id uuid;
  v_contact_name text;
  v_contact_phone text;
  v_project_name text;
  v_advisor_name text;
  v_vn_time_str text;
  v_notif_title text;
  v_notif_body text;
  v_notif_event_key text;
  v_hash text;
  v_replayed jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  if p_care_cycle_id is null or p_scheduled_at is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_kind not in ('CALLBACK', 'INTERVIEW') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_status not in ('SCHEDULED', 'COMPLETED', 'NO_SHOW', 'CANCELLED') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_handoff_phone is not null and pg_catalog.btrim(p_handoff_phone) <> '' then
    v_handoff_phone := public.crm__internal_normalize_phone(p_handoff_phone);
    if v_handoff_phone is null then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
  end if;
  if v_note is not null and pg_catalog.char_length(v_note) > 1000 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_project_id is not null and not exists (select 1 from public.direct_entry_projects p where p.project_id = v_project_id) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_target_industrial_park_id is not null and not exists (select 1 from public.industrial_parks ip where ip.industrial_park_id = p_target_industrial_park_id) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_scheduled_date_vn := (p_scheduled_at at time zone 'Asia/Ho_Chi_Minh')::date;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'care_cycle_id', p_care_cycle_id,
      'appointment_id', p_appointment_id,
      'expected_version', p_expected_version,
      'appointment_kind', v_kind,
      'status', v_status,
      'scheduled_at', p_scheduled_at,
      'target_project_id', v_project_id,
      'target_industrial_park_id', p_target_industrial_park_id,
      'handoff_phone', v_handoff_phone,
      'note', v_note
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  select c.*
    into v_cycle
    from public.crm_care_cycles c
   where c.care_cycle_id = p_care_cycle_id
   for update;

  if not found then
    raise exception 'CARE_CYCLE_NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_cycle.queue_state <> 'ASSIGNED' then
    raise exception 'CYCLE_MUST_BE_ASSIGNED' using errcode = 'PT409';
  end if;
  if not v_can_manage and v_cycle.assigned_app_user_id <> p_app_user_id then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  -- Default handoff_phone for INTERVIEW (SCHEDULED/COMPLETED) from contact primary phone when blank
  if v_kind = 'INTERVIEW' and v_status in ('SCHEDULED', 'COMPLETED') and v_handoff_phone is null then
    select cp.phone_normalized
      into v_handoff_phone
      from public.crm_contact_phones cp
     where cp.contact_id = v_cycle.contact_id
       and cp.active = true
     order by cp.is_primary desc, cp.created_at asc
     limit 1;
  end if;

  if p_appointment_id is null then
    insert into public.crm_appointments (
      care_cycle_id, contact_id, appointment_kind, status,
      scheduled_at, scheduled_date_vn,
      target_project_id, target_industrial_park_id,
      handoff_phone_normalized, note, created_by_app_user_id
    ) values (
      v_cycle.care_cycle_id, v_cycle.contact_id, v_kind, v_status,
      p_scheduled_at, v_scheduled_date_vn,
      coalesce(v_project_id, v_cycle.target_project_id),
      coalesce(p_target_industrial_park_id, v_cycle.target_industrial_park_id),
      v_handoff_phone, v_note, p_app_user_id
    ) returning * into v_saved_appt;
  else
    if p_expected_version is null or p_expected_version < 1 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;

    select a.*
      into v_existing_appt
      from public.crm_appointments a
     where a.appointment_id = p_appointment_id
       and a.care_cycle_id = p_care_cycle_id
     for update;

    if not found then
      raise exception 'APPOINTMENT_NOT_FOUND' using errcode = 'P0002';
    end if;
    if v_existing_appt.version <> p_expected_version then
      raise exception 'VERSION_CONFLICT'
        using errcode = 'PT409',
              detail = pg_catalog.jsonb_build_object('current_version', v_existing_appt.version)::text;
    end if;

    update public.crm_appointments a
       set appointment_kind = v_kind,
           status = v_status,
           scheduled_at = p_scheduled_at,
           scheduled_date_vn = v_scheduled_date_vn,
           target_project_id = coalesce(v_project_id, a.target_project_id),
           target_industrial_park_id = coalesce(p_target_industrial_park_id, a.target_industrial_park_id),
           handoff_phone_normalized = coalesce(v_handoff_phone, a.handoff_phone_normalized),
           note = v_note,
           version = a.version + 1
     where a.appointment_id = p_appointment_id
     returning * into v_saved_appt;
  end if;

  if v_status = 'SCHEDULED' then
    v_next_due_at := p_scheduled_at;
  else
    select pg_catalog.min(a.scheduled_at)
      into v_remaining_scheduled_at
      from public.crm_appointments a
     where a.care_cycle_id = v_cycle.care_cycle_id
       and a.status = 'SCHEDULED';

    if v_remaining_scheduled_at is not null then
      v_next_due_at := v_remaining_scheduled_at;
    elsif v_cycle.next_action_due_at is null then
      v_next_due_at := null;
    elsif (
      (v_existing_appt.appointment_id is not null and v_cycle.next_action_due_at = v_existing_appt.scheduled_at)
      or v_cycle.next_action_due_at = p_scheduled_at
      or v_cycle.next_action_due_at <= v_now
    ) then
      v_next_due_at := null;
    else
      v_next_due_at := v_cycle.next_action_due_at;
    end if;
  end if;

  update public.crm_care_cycles c
     set stage = case
           when v_kind = 'INTERVIEW' and v_status in ('SCHEDULED', 'COMPLETED') and c.stage in ('NEW', 'CONTACTING')
             then 'INTERVIEW_SCHEDULED'
           else c.stage
         end,
         target_project_id = coalesce(v_project_id, c.target_project_id),
         target_industrial_park_id = coalesce(p_target_industrial_park_id, c.target_industrial_park_id),
         next_action_due_at = v_next_due_at,
         version = c.version + 1
   where c.care_cycle_id = v_cycle.care_cycle_id
   returning * into v_cycle;

  v_effective_project_id := coalesce(v_project_id, v_saved_appt.target_project_id, v_cycle.target_project_id);
  v_effective_handoff_phone := coalesce(v_saved_appt.handoff_phone_normalized, v_handoff_phone);

  if v_kind = 'INTERVIEW' and v_status in ('SCHEDULED', 'COMPLETED') then
    v_protection_expires := public.crm__internal_cycle_protection_expires_at(v_cycle.care_cycle_id);

    select cv.*
      into v_conv
      from public.crm_conversions cv
     where cv.care_cycle_id = v_cycle.care_cycle_id
       and cv.match_tier <> 'TIER2_HANDOFF_PHONE'
       and cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE', 'CONFIRMED')
     for update;

    if found and v_conv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE') then
      update public.crm_conversions cv
         set protection_expires_at = greatest(cv.protection_expires_at, v_protection_expires),
             target_project_id = coalesce(v_effective_project_id, cv.target_project_id),
             version = cv.version + 1
       where cv.conversion_id = v_conv.conversion_id
       returning * into v_conv;
    end if;
  end if;

  -- PM Project Appointment Alert: notify active internal PMs of effective project
  if v_kind = 'INTERVIEW' and v_status = 'SCHEDULED' and v_effective_project_id is not null then
    select ct.full_name
      into v_contact_name
      from public.crm_contacts ct
     where ct.contact_id = v_cycle.contact_id;

    v_contact_phone := coalesce(
      v_effective_handoff_phone,
      (
        select cp.phone_normalized
          from public.crm_contact_phones cp
         where cp.contact_id = v_cycle.contact_id
           and cp.active = true
         order by cp.is_primary desc, cp.created_at asc
         limit 1
      ),
      'chưa có SĐT'
    );

    select coalesce(prj.display_name, v_effective_project_id)
      into v_project_name
      from public.direct_entry_projects prj
     where prj.project_id = v_effective_project_id;

    v_advisor_name := public.crm__internal_resolve_user_display_name(
      coalesce(v_cycle.assigned_app_user_id, p_app_user_id)
    );

    v_vn_time_str := pg_catalog.to_char(v_saved_appt.scheduled_at at time zone 'Asia/Ho_Chi_Minh', 'DD/MM/YYYY HH24:MI');
    v_notif_event_key := 'appt:' || v_saved_appt.appointment_id::text || ':v:' || v_saved_appt.version::text;
    v_notif_title := pg_catalog.left(
      'Lịch hẹn PV / ra cổng: ' || coalesce(v_contact_name, 'Ứng viên') || ' — ' || coalesce(v_project_name, v_effective_project_id),
      300
    );
    v_notif_body := pg_catalog.left(
      'Ứng viên ' || coalesce(v_contact_name, 'Ứng viên')
      || ' (SĐT: ' || v_contact_phone || ') hẹn phỏng vấn / ra cổng lúc ' || v_vn_time_str
      || ' tại dự án ' || coalesce(v_project_name, v_effective_project_id)
      || ' (NV tư vấn: ' || coalesce(v_advisor_name, 'NVTD')
      || '). Vui lòng chuẩn bị đón tiếp ứng viên tại cổng.'
      || case when v_saved_appt.note is not null then ' Ghi chú: ' || v_saved_appt.note else '' end,
      2000
    );

    for v_pm_app_user_id in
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
       where a.project_id = v_effective_project_id
         and a.is_current = true
         and a.revoked_at is null
         and public.salary_advance__internal_is_effective_project_manager(
               u.app_user_id,
               a.project_id,
               v_auth_date
             )
         and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
         and not public.crm__internal_is_bod_viewer_only(u.app_user_id)
         and u.app_user_id <> p_app_user_id
       order by u.app_user_id asc
    loop
      insert into public.crm_notifications (
        recipient_app_user_id, kind, event_key,
        care_cycle_id, appointment_id, project_id,
        title, body, deep_link_path
      ) values (
        v_pm_app_user_id,
        'PROJECT_APPOINTMENT',
        v_notif_event_key,
        v_cycle.care_cycle_id,
        v_saved_appt.appointment_id,
        v_effective_project_id,
        v_notif_title,
        v_notif_body,
        case
          when public.crm__internal_user_can_operate_leads(v_pm_app_user_id) then '/crm'
          else '/direct-entry/workers'
        end
      )
      on conflict (recipient_app_user_id, event_key) do update
        set care_cycle_id = excluded.care_cycle_id,
            appointment_id = excluded.appointment_id,
            project_id = excluded.project_id,
            title = excluded.title,
            body = excluded.body,
            deep_link_path = excluded.deep_link_path,
            read_at = null;
    end loop;
  end if;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'appointment_id', v_saved_appt.appointment_id,
      'care_cycle_id', v_cycle.care_cycle_id,
      'conversion_id', v_conv.conversion_id,
      'conversion_status', v_conv.status,
      'cycle_stage', v_cycle.stage,
      'cycle_queue_state', v_cycle.queue_state,
      'version', v_saved_appt.version
    )
  );
end;
$function$;

revoke all on function public.crm_upsert_appointment_v1(
  uuid, uuid, uuid, uuid, integer, text, text, timestamptz, text, uuid, text, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_upsert_appointment_v1(
  uuid, uuid, uuid, uuid, integer, text, text, timestamptz, text, uuid, text, text, text
) to service_role;

-- =============================================================================
-- 2. public.crm__internal_sync_entry_conversion: match ONLY existing Step-4 handoffs.
--    No pre-Step-4 worker/phone/name sweeps, no auto-creating crm_conversions rows,
--    and never promote Step 1/2/3 cycles to PENDING_INTAKE.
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

  if public.crm__internal_entry_latest_status(p_entry_id) is not distinct from 'OFF' then
    return;
  end if;

  -- Fast short-circuit: only active Step-4 handoffs can be matched
  if not exists (
    select 1
      from public.crm_conversions cv
     where cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE')
       and cv.match_tier <> 'TIER2_HANDOFF_PHONE'
     limit 1
  ) then
    return;
  end if;

  if exists (
    select 1
      from public.crm_conversions cv
     where cv.entry_id = p_entry_id
       and cv.status = 'CONFIRMED'
  ) then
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

do $owner_align$
declare
  v_target_owner name;
  v_target_owner_oid oid;
  v_current_owner_oid oid;
  v_oid oid := pg_catalog.to_regprocedure('public.crm__internal_sync_entry_conversion(uuid)');
begin
  select c.relowner, pg_catalog.pg_get_userbyid(c.relowner)
    into v_target_owner_oid, v_target_owner
    from pg_catalog.pg_class c
   where c.oid = 'public.direct_entry_projects'::pg_catalog.regclass;

  select p.proowner
    into v_current_owner_oid
    from pg_catalog.pg_proc p
   where p.oid = v_oid;

  if v_target_owner_oid is not null
     and v_current_owner_oid is distinct from v_target_owner_oid
     and pg_catalog.pg_has_role(current_user, v_target_owner_oid, 'SET') then
    execute pg_catalog.format(
      'alter function public.crm__internal_sync_entry_conversion(uuid) owner to %I',
      v_target_owner
    );
  end if;
end;
$owner_align$;

-- =============================================================================
-- 3. public.crm_create_attribution_dispute_v1: preserve IDOR PT403 checks,
--    then require Step-4 handoff (DISPUTE_REQUIRES_STEP4_HANDOFF PT409).
-- =============================================================================
create or replace function public.crm_create_attribution_dispute_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_entry_id uuid,
  p_reason text,
  p_care_cycle_id uuid default null,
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
  v_can_manage boolean;
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'CREATE_ATTRIBUTION_DISPUTE';
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_auth_date date := public.direct_entry_authorization_date();
  v_reason text := nullif(pg_catalog.btrim(p_reason), '');
  v_entry record;
  v_root_worker_id uuid;
  v_entry_phone text;
  v_entry_worker_name text;
  v_cycle public.crm_care_cycles%rowtype;
  v_effective_cycle_id uuid := null;
  v_effective_contact_id uuid := null;
  v_cycle_matches_entry boolean := false;
  v_cycle_reached_step4 boolean := false;
  v_has_nexus boolean := false;
  v_caller_sees_full_evidence boolean := false;
  v_current_conv public.crm_conversions%rowtype;
  v_evidence jsonb;
  v_returned_evidence jsonb;
  v_cycle_snapshot jsonb := null;
  v_attempts_json jsonb := '[]'::jsonb;
  v_attempts_count integer := 0;
  v_appts_json jsonb := '[]'::jsonb;
  v_appts_count integer := 0;
  v_msgs_json jsonb := '[]'::jsonb;
  v_msgs_count integer := 0;
  v_dispute public.crm_attribution_disputes%rowtype;
  v_claimant_name text;
  v_has_explicit_resolvers boolean := false;
  v_resolver_ids uuid[] := array[]::uuid[];
  v_mgr_id uuid;
  v_qlda_id uuid;
  v_notif_title text;
  v_notif_body text;
  v_qlda_notif_title text;
  v_qlda_notif_body text;
  v_hash text;
  v_replayed jsonb;
  v_result jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  if p_entry_id is null or v_reason is null or pg_catalog.char_length(v_reason) not between 10 and 1500 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'entry_id', p_entry_id,
      'reason', v_reason,
      'care_cycle_id', p_care_cycle_id
    )
  );

  if p_idempotency_key is not null then
    v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
    if v_replayed is not null then
      return v_replayed;
    end if;
  end if;

  select
    e.entry_id,
    e.employee_code,
    e.project_id,
    e.recruiter_id,
    e.created_by_user_id,
    e.first_work_date,
    e.worker_id,
    e.worker_details,
    e.voided_at,
    e.deleted_at,
    s.state as submission_state,
    prj.display_name as project_name,
    r.display_name as recruiter_name,
    wp.worker_code,
    wp.display_name as wp_display_name,
    wp.phone as wp_phone
  into v_entry
  from public.direct_entries e
  join public.direct_entry_submissions s
    on s.submission_id = e.submission_id
  join public.direct_entry_projects prj
    on prj.project_id = e.project_id
  join public.recruiters r
    on r.recruiter_id = e.recruiter_id
  left join public.worker_profiles wp
    on wp.worker_id = public.crm__internal_resolve_root_worker_id(e.worker_id)
  where e.entry_id = p_entry_id;

  if not found then
    raise exception 'ENTRY_NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_entry.submission_state <> 'SUBMITTED' or v_entry.voided_at is not null or v_entry.deleted_at is not null then
    raise exception 'ENTRY_NOT_ELIGIBLE' using errcode = 'PT409';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    public.crm__internal_lock_key('dispute_create:' || p_entry_id::text || ':' || p_app_user_id::text)
  );

  if exists (
    select 1
      from public.crm_attribution_disputes d
     where d.entry_id = p_entry_id
       and d.claimant_app_user_id = p_app_user_id
       and d.status = 'OPEN'
  ) then
    raise exception 'DISPUTE_ALREADY_OPEN' using errcode = 'PT409';
  end if;

  v_root_worker_id := public.crm__internal_resolve_root_worker_id(v_entry.worker_id);
  v_entry_worker_name := coalesce(v_entry.wp_display_name, v_entry.worker_details->>'display_name', v_entry.employee_code);
  v_entry_phone := coalesce(
    public.crm__internal_normalize_phone(v_entry.wp_phone),
    case
      when v_entry.worker_details->'phone'->>'state' = 'provided'
        then public.crm__internal_normalize_phone(v_entry.worker_details->'phone'->>'value')
      else null
    end
  );

  select cv.*
    into v_current_conv
    from public.crm_conversions cv
   where (cv.entry_id = p_entry_id and cv.status = 'CONFIRMED')
      or (cv.candidate_entry_id = p_entry_id and cv.status in ('PENDING_RECONCILE', 'WAITING_ENTRY'))
   order by (cv.status = 'CONFIRMED') desc,
            (cv.status = 'PENDING_RECONCILE') desc,
            cv.updated_at desc,
            cv.conversion_id desc
   limit 1;

  if p_care_cycle_id is not null then
    select c.*
      into v_cycle
      from public.crm_care_cycles c
     where c.care_cycle_id = p_care_cycle_id;

    if not found then
      raise exception 'CARE_CYCLE_NOT_FOUND' using errcode = 'P0002';
    end if;

    if not v_can_manage then
      if v_cycle.assigned_app_user_id is distinct from p_app_user_id
         and v_cycle.previous_assigned_app_user_id is distinct from p_app_user_id
         and not exists (
           select 1
             from public.crm_contact_attempts atp
            where atp.care_cycle_id = v_cycle.care_cycle_id
              and atp.actor_app_user_id = p_app_user_id
         )
         and not exists (
           select 1
             from public.crm_appointments a
            where a.care_cycle_id = v_cycle.care_cycle_id
              and a.created_by_app_user_id = p_app_user_id
         )
         and not exists (
           select 1
             from public.crm_conversation_messages m
             join public.crm_conversations cv on cv.conversation_id = m.conversation_id
            where cv.care_cycle_id = v_cycle.care_cycle_id
              and m.sender_app_user_id = p_app_user_id
         ) then
        raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
      end if;

      -- Verify p_care_cycle_id's contact matches p_entry_id (same root worker_id or active normalized phone)
      select exists (
        select 1
          from public.crm_contacts ct
         where ct.contact_id = v_cycle.contact_id
           and (
             (
               v_root_worker_id is not null
               and ct.worker_id is not null
               and coalesce(public.crm__internal_resolve_root_worker_id(ct.worker_id), ct.worker_id) = v_root_worker_id
             )
             or (
               v_entry_phone is not null
               and exists (
                 select 1
                   from public.crm_contact_phones cp
                  where cp.contact_id = ct.contact_id
                    and cp.phone_normalized = v_entry_phone
                    and cp.active = true
               )
             )
           )
      ) into v_cycle_matches_entry;

      if not v_cycle_matches_entry then
        raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
      end if;
    end if;

    v_cycle_reached_step4 := (
      v_cycle.stage = 'PENDING_INTAKE'
      or exists (
        select 1
          from public.crm_conversions cv
         where cv.care_cycle_id = v_cycle.care_cycle_id
           and cv.match_tier <> 'TIER2_HANDOFF_PHONE'
           and cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE', 'CONFIRMED')
      )
    );
    if not v_cycle_reached_step4 then
      raise exception 'DISPUTE_REQUIRES_STEP4_HANDOFF' using errcode = 'PT409';
    end if;

    v_effective_cycle_id := v_cycle.care_cycle_id;
    v_effective_contact_id := v_cycle.contact_id;
    v_has_nexus := true;
  else
    select c.*
      into v_cycle
      from public.crm_care_cycles c
      join public.crm_contacts ct on ct.contact_id = c.contact_id
     where (
             (
               v_root_worker_id is not null
               and ct.worker_id is not null
               and coalesce(public.crm__internal_resolve_root_worker_id(ct.worker_id), ct.worker_id) = v_root_worker_id
             )
             or (
               v_entry_phone is not null
               and exists (
                 select 1
                   from public.crm_contact_phones cp
                  where cp.contact_id = ct.contact_id
                    and cp.phone_normalized = v_entry_phone
                    and cp.active = true
               )
             )
           )
       and (
             v_can_manage
             or c.assigned_app_user_id = p_app_user_id
             or c.previous_assigned_app_user_id = p_app_user_id
             or exists (
               select 1
                 from public.crm_contact_attempts atp
                where atp.care_cycle_id = c.care_cycle_id
                  and atp.actor_app_user_id = p_app_user_id
             )
             or exists (
               select 1
                 from public.crm_appointments a
                where a.care_cycle_id = c.care_cycle_id
                  and a.created_by_app_user_id = p_app_user_id
             )
             or exists (
               select 1
                 from public.crm_conversation_messages m
                 join public.crm_conversations cv on cv.conversation_id = m.conversation_id
                where cv.care_cycle_id = c.care_cycle_id
                  and m.sender_app_user_id = p_app_user_id
             )
           )
     order by (
                c.stage = 'PENDING_INTAKE'
                or exists (
                  select 1
                    from public.crm_conversions cv
                   where cv.care_cycle_id = c.care_cycle_id
                     and cv.match_tier <> 'TIER2_HANDOFF_PHONE'
                     and cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE', 'CONFIRMED')
                )
              ) desc,
              (c.assigned_app_user_id = p_app_user_id) desc,
              (c.previous_assigned_app_user_id = p_app_user_id) desc,
              (c.queue_state = 'ASSIGNED') desc,
              c.created_at desc,
              c.care_cycle_id desc
     limit 1;

    if found then
      v_cycle_reached_step4 := (
        v_cycle.stage = 'PENDING_INTAKE'
        or exists (
          select 1
            from public.crm_conversions cv
           where cv.care_cycle_id = v_cycle.care_cycle_id
             and cv.match_tier <> 'TIER2_HANDOFF_PHONE'
             and cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE', 'CONFIRMED')
        )
      );
      if not v_cycle_reached_step4 then
        raise exception 'DISPUTE_REQUIRES_STEP4_HANDOFF' using errcode = 'PT409';
      end if;

      v_effective_cycle_id := v_cycle.care_cycle_id;
      v_effective_contact_id := v_cycle.contact_id;
      v_has_nexus := true;
    elsif v_current_conv.conversion_id is not null
       and (v_can_manage or v_current_conv.marketing_owner_app_user_id = p_app_user_id) then
      if v_current_conv.match_tier = 'TIER2_HANDOFF_PHONE' then
        raise exception 'DISPUTE_REQUIRES_STEP4_HANDOFF' using errcode = 'PT409';
      end if;
      v_effective_contact_id := v_current_conv.contact_id;
      v_has_nexus := true;
    elsif v_can_manage then
      raise exception 'DISPUTE_REQUIRES_STEP4_HANDOFF' using errcode = 'PT409';
    else
      -- Check secondary legitimate CRM/ad/intake nexus to p_entry_id for non-managers
      select (
        v_entry.created_by_user_id = p_app_user_id
        or exists (
          select 1
            from public.direct_entry_app_user_recruiter_links l
           where l.app_user_id = p_app_user_id
             and l.recruiter_id = v_entry.recruiter_id
             and l.verified = true
             and l.is_current = true
        )
        or exists (
          select 1
            from public.crm_contacts ct
           where (
             (
               v_root_worker_id is not null
               and ct.worker_id is not null
               and coalesce(public.crm__internal_resolve_root_worker_id(ct.worker_id), ct.worker_id) = v_root_worker_id
             )
             or (
               v_entry_phone is not null
               and exists (
                 select 1
                   from public.crm_contact_phones cp
                  where cp.contact_id = ct.contact_id
                    and cp.phone_normalized = v_entry_phone
                    and cp.active = true
               )
             )
           )
             and (
               exists (
                 select 1
                   from public.crm_lead_sources ls
                  where ls.contact_id = ct.contact_id
                    and ls.created_by_app_user_id = p_app_user_id
               )
               or exists (
                 select 1
                   from public.crm_contact_attempts atp
                  where atp.contact_id = ct.contact_id
                    and atp.actor_app_user_id = p_app_user_id
               )
               or exists (
                 select 1
                   from public.crm_appointments a
                  where a.contact_id = ct.contact_id
                    and a.created_by_app_user_id = p_app_user_id
               )
               or exists (
                 select 1
                   from public.crm_conversation_messages m
                   join public.crm_conversations cv on cv.conversation_id = m.conversation_id
                  where cv.contact_id = ct.contact_id
                    and m.sender_app_user_id = p_app_user_id
               )
             )
        )
      ) into v_has_nexus;

      if not coalesce(v_has_nexus, false) then
        raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
      end if;
      raise exception 'DISPUTE_REQUIRES_STEP4_HANDOFF' using errcode = 'PT409';
    end if;
  end if;

  if v_effective_cycle_id is not null then
    v_cycle_snapshot := pg_catalog.jsonb_build_object(
      'care_cycle_id', v_cycle.care_cycle_id,
      'contact_id', v_cycle.contact_id,
      'queue_state', v_cycle.queue_state,
      'stage', v_cycle.stage,
      'assigned_app_user_id', v_cycle.assigned_app_user_id,
      'previous_assigned_app_user_id', v_cycle.previous_assigned_app_user_id,
      'target_project_id', v_cycle.target_project_id,
      'latest_source_channel', v_cycle.latest_source_channel,
      'first_attempt_at', public.crm__internal_iso_utc(v_cycle.first_attempt_at),
      'last_meaningful_touch_at', public.crm__internal_iso_utc(v_cycle.last_meaningful_touch_at),
      'created_at', public.crm__internal_iso_utc(v_cycle.created_at)
    );
  end if;

  if v_effective_cycle_id is not null or v_effective_contact_id is not null then
    select
      pg_catalog.count(*)::integer,
      coalesce(
        (
          select pg_catalog.jsonb_agg(sub.item order by sub.ord)
            from (
              select
                row_number() over (order by atp.created_at desc, atp.attempt_id desc) as ord,
                pg_catalog.jsonb_build_object(
                  'attempt_id', atp.attempt_id,
                  'actor_app_user_id', atp.actor_app_user_id,
                  'actor_display_name', atp.actor_display_name,
                  'channel', atp.channel,
                  'direction', atp.direction,
                  'outcome_code', atp.outcome_code,
                  'is_meaningful_two_way', atp.is_meaningful_two_way,
                  'summary_note', pg_catalog.left(atp.summary_note, 300),
                  'created_at', public.crm__internal_iso_utc(atp.created_at)
                ) as item
              from public.crm_contact_attempts atp
             where (v_effective_cycle_id is not null and atp.care_cycle_id = v_effective_cycle_id)
                or (v_effective_cycle_id is null and atp.contact_id = v_effective_contact_id)
             order by atp.created_at desc, atp.attempt_id desc
             limit 20
            ) sub
        ),
        '[]'::jsonb
      )
      into v_attempts_count, v_attempts_json
      from public.crm_contact_attempts atp
     where (v_effective_cycle_id is not null and atp.care_cycle_id = v_effective_cycle_id)
        or (v_effective_cycle_id is null and atp.contact_id = v_effective_contact_id);

    select
      pg_catalog.count(*)::integer,
      coalesce(
        (
          select pg_catalog.jsonb_agg(sub.item order by sub.ord)
            from (
              select
                row_number() over (order by a.scheduled_at desc, a.appointment_id desc) as ord,
                pg_catalog.jsonb_build_object(
                  'appointment_id', a.appointment_id,
                  'appointment_kind', a.appointment_kind,
                  'status', a.status,
                  'scheduled_at', public.crm__internal_iso_utc(a.scheduled_at),
                  'target_project_id', a.target_project_id,
                  'handoff_phone_normalized', a.handoff_phone_normalized,
                  'note', pg_catalog.left(a.note, 300),
                  'created_by_app_user_id', a.created_by_app_user_id
                ) as item
              from public.crm_appointments a
             where (v_effective_cycle_id is not null and a.care_cycle_id = v_effective_cycle_id)
                or (v_effective_cycle_id is null and a.contact_id = v_effective_contact_id)
             order by a.scheduled_at desc, a.appointment_id desc
             limit 10
            ) sub
        ),
        '[]'::jsonb
      )
      into v_appts_count, v_appts_json
      from public.crm_appointments a
     where (v_effective_cycle_id is not null and a.care_cycle_id = v_effective_cycle_id)
        or (v_effective_cycle_id is null and a.contact_id = v_effective_contact_id);

    select
      pg_catalog.count(*)::integer,
      coalesce(
        (
          select pg_catalog.jsonb_agg(sub.item order by sub.ord)
            from (
              select
                row_number() over (order by m.created_at desc, m.message_id desc) as ord,
                pg_catalog.jsonb_build_object(
                  'message_id', m.message_id,
                  'conversation_id', m.conversation_id,
                  'sender_kind', m.sender_kind,
                  'sender_app_user_id', m.sender_app_user_id,
                  'sender_display_name', m.sender_display_name,
                  'content_type', m.content_type,
                  'body_text', pg_catalog.left(m.body_text, 300),
                  'created_at', public.crm__internal_iso_utc(m.created_at)
                ) as item
              from public.crm_conversation_messages m
              join public.crm_conversations cv on cv.conversation_id = m.conversation_id
             where (v_effective_cycle_id is not null and cv.care_cycle_id = v_effective_cycle_id)
                or (v_effective_contact_id is not null and cv.contact_id = v_effective_contact_id)
             order by m.created_at desc, m.message_id desc
             limit 20
            ) sub
        ),
        '[]'::jsonb
      )
      into v_msgs_count, v_msgs_json
      from public.crm_conversation_messages m
      join public.crm_conversations cv on cv.conversation_id = m.conversation_id
     where (v_effective_cycle_id is not null and cv.care_cycle_id = v_effective_cycle_id)
        or (v_effective_contact_id is not null and cv.contact_id = v_effective_contact_id);
  end if;

  v_evidence := pg_catalog.jsonb_build_object(
    'captured_at', public.crm__internal_iso_utc(v_now),
    'entry_summary', pg_catalog.jsonb_build_object(
      'entry_id', v_entry.entry_id,
      'employee_code', v_entry.employee_code,
      'worker_code', v_entry.worker_code,
      'worker_name', v_entry_worker_name,
      'project_id', v_entry.project_id,
      'project_name', v_entry.project_name,
      'first_work_date', v_entry.first_work_date,
      'recruiter_id', v_entry.recruiter_id,
      'recruiter_name', v_entry.recruiter_name
    ),
    'cycle', v_cycle_snapshot,
    'contact_attempts_count', coalesce(v_attempts_count, 0),
    'recent_attempts', coalesce(v_attempts_json, '[]'::jsonb),
    'appointments_count', coalesce(v_appts_count, 0),
    'appointments', coalesce(v_appts_json, '[]'::jsonb),
    'chat_messages_count', coalesce(v_msgs_count, 0),
    'recent_chat_messages', coalesce(v_msgs_json, '[]'::jsonb)
  );

  begin
    insert into public.crm_attribution_disputes (
      entry_id, care_cycle_id, conversion_id,
      claimant_app_user_id, current_entry_recruiter_id, current_crm_owner_app_user_id,
      status, reason, evidence_snapshot, qlda_response_status
    ) values (
      p_entry_id,
      v_effective_cycle_id,
      v_current_conv.conversion_id,
      p_app_user_id,
      v_entry.recruiter_id,
      v_current_conv.marketing_owner_app_user_id,
      'OPEN',
      v_reason,
      v_evidence,
      'PENDING'
    ) returning * into v_dispute;
  exception
    when unique_violation then
      raise exception 'DISPUTE_ALREADY_OPEN' using errcode = 'PT409';
  end;

  v_claimant_name := public.crm__internal_resolve_user_display_name(p_app_user_id);

  select exists (
    select 1
      from public.direct_entry_app_users u0
     where u0.enabled = true
       and u0.app_user_id <> p_app_user_id
       and public.crm__internal_user_has_explicit_dispute_or_manage_role(u0.app_user_id)
  ) into v_has_explicit_resolvers;

  v_notif_title := pg_catalog.left(
    'Khiếu nại ghi công mới: ' || v_entry_worker_name || ' (' || coalesce(v_entry.worker_code, v_entry.employee_code) || ')',
    300
  );
  v_notif_body := pg_catalog.left(
    coalesce(v_claimant_name, 'NVTD')
    || ' gửi khiếu nại ghi công hồ sơ ' || v_entry.employee_code
    || ' (' || v_entry_worker_name || ' — ' || coalesce(v_entry.project_name, v_entry.project_id)
    || '). Lý do: ' || pg_catalog.left(v_reason, 240),
    2000
  );

  for v_mgr_id in
    select u.app_user_id
      from public.direct_entry_app_users u
     where u.enabled = true
       and u.app_user_id <> p_app_user_id
       and (
         case
           when v_has_explicit_resolvers
             then public.crm__internal_user_has_explicit_dispute_or_manage_role(u.app_user_id)
           else public.crm__internal_user_can_resolve_disputes(u.app_user_id)
         end
       )
     order by u.app_user_id asc
  loop
    v_resolver_ids := pg_catalog.array_append(v_resolver_ids, v_mgr_id);

    insert into public.crm_notifications (
      recipient_app_user_id, kind, event_key,
      care_cycle_id, dispute_id, project_id,
      title, body, deep_link_path
    ) values (
      v_mgr_id,
      'ATTRIBUTION_DISPUTE_OPENED',
      'dispute:open:' || v_dispute.dispute_id::text,
      v_dispute.care_cycle_id,
      v_dispute.dispute_id,
      v_entry.project_id,
      v_notif_title,
      v_notif_body,
      '/crm/management?tab=reconcile'
    )
    on conflict (recipient_app_user_id, event_key) do nothing;
  end loop;

  v_qlda_notif_title := pg_catalog.left(
    'Khiếu nại nguồn tuyển từ CRM: ' || v_entry_worker_name || ' (' || coalesce(v_entry.worker_code, v_entry.employee_code) || ')',
    300
  );
  v_qlda_notif_body := pg_catalog.left(
    coalesce(v_claimant_name, 'Chuyên viên CRM')
    || ' phản ánh lệch thông tin tiếp nhận NLĐ ' || v_entry_worker_name
    || ' (' || coalesce(v_entry.worker_code || ' · ', '') || v_entry.employee_code
    || ' — ' || coalesce(v_entry.project_name, v_entry.project_id)
    || '). Vui lòng kiểm tra và bấm Đã xử lý hoặc Từ chối xử lý khiếu nại. Lý do: '
    || pg_catalog.left(v_reason, 240),
    2000
  );

  for v_qlda_id in
    select distinct u.app_user_id
      from public.direct_entry_app_users u
     where u.enabled = true
       and u.app_user_id <> p_app_user_id
       and not (u.app_user_id = any(v_resolver_ids))
       and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
       and not public.crm__internal_is_bod_viewer_only(u.app_user_id)
       and (
         u.app_user_id = v_entry.created_by_user_id
         or (
           v_entry.project_id is not null
           and public.salary_advance__internal_is_effective_project_manager(
                 u.app_user_id,
                 v_entry.project_id,
                 v_auth_date
               )
         )
       )
     order by u.app_user_id asc
  loop
    insert into public.crm_notifications (
      recipient_app_user_id, kind, event_key,
      care_cycle_id, dispute_id, project_id,
      title, body, deep_link_path
    ) values (
      v_qlda_id,
      'ATTRIBUTION_DISPUTE_OPENED',
      'dispute:open:qlda:' || v_dispute.dispute_id::text,
      v_dispute.care_cycle_id,
      v_dispute.dispute_id,
      v_entry.project_id,
      v_qlda_notif_title,
      v_qlda_notif_body,
      '/direct-entry/workers?tab=crm-handoff'
    )
    on conflict (recipient_app_user_id, event_key) do nothing;
  end loop;

  v_caller_sees_full_evidence := (
    v_can_manage
    or (
      v_effective_cycle_id is not null
      and v_cycle.queue_state = 'ASSIGNED'
      and not coalesce(v_cycle.archived_to_stop_care, false)
      and v_cycle.assigned_app_user_id = p_app_user_id
    )
  );
  v_returned_evidence := case
    when v_caller_sees_full_evidence then v_dispute.evidence_snapshot
    else public.crm__internal_filter_dispute_evidence(v_dispute.evidence_snapshot, p_app_user_id)
  end;

  v_result := pg_catalog.jsonb_build_object(
    'dispute_id', v_dispute.dispute_id,
    'entry_id', v_dispute.entry_id,
    'care_cycle_id', v_dispute.care_cycle_id,
    'conversion_id', v_dispute.conversion_id,
    'claimant_app_user_id', v_dispute.claimant_app_user_id,
    'current_entry_recruiter_id', v_dispute.current_entry_recruiter_id,
    'current_crm_owner_app_user_id', v_dispute.current_crm_owner_app_user_id,
    'status', v_dispute.status,
    'reason', v_dispute.reason,
    'evidence_snapshot', v_returned_evidence,
    'qlda_response_status', v_dispute.qlda_response_status,
    'version', v_dispute.version,
    'created_at', public.crm__internal_iso_utc(v_dispute.created_at)
  );

  if p_idempotency_key is not null then
    return public.crm__internal_idem_save(v_scope, v_op, p_idempotency_key, v_hash, v_result);
  end if;

  return v_result || pg_catalog.jsonb_build_object('replayed', false);
end;
$function$;

revoke all on function public.crm_create_attribution_dispute_v1(uuid, uuid, uuid, text, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_create_attribution_dispute_v1(uuid, uuid, uuid, text, uuid, text)
  to service_role;

-- =============================================================================
-- 4. Idempotent cleanup of pre-Step-4 protection, false reconcile & 0-touch CONFIRMED
-- =============================================================================
do $cleanup$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_false_reconcile_cycles uuid[];
  v_false_confirmed_cycles uuid[];
begin
  -- A. Reject non-confirmed Step-3 TIER2_HANDOFF_PHONE protection rows (keep cycles open)
  update public.crm_conversions cv
     set status = 'REJECTED',
         entry_id = null,
         candidate_entry_id = null,
         reconcile_reason = 'Gỡ bảo hộ Bước 3 hẹn phỏng vấn — chỉ tính ghi công từ Bước 4 bàn giao dự án',
         reconciled_at = coalesce(cv.reconciled_at, v_now),
         version = cv.version + 1
   where cv.match_tier = 'TIER2_HANDOFF_PHONE'
     and cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE');

  -- B. Reject false PENDING_RECONCILE rows auto-created on entry submission without Step-4 handoff
  select array(
    select distinct cv.care_cycle_id
      from public.crm_conversions cv
      join public.direct_entries de
        on de.entry_id = cv.candidate_entry_id
     where cv.status = 'PENDING_RECONCILE'
       and cv.handoff_note is null
       and cv.match_tier = 'TIER3_MANAGER_RECONCILED'
       and cv.match_confidence_note in (
         'Ứng viên được ghi nhận khác nguồn tuyển CRM — chờ xác nhận hoặc khiếu nại',
         'Ứng viên vào làm khác dự án tư vấn và đứng tên NVTD khác — cần đối soát ghi công',
         'Ứng viên vào làm khác dự án chỉ định — chờ xác nhận hoặc khiếu nại',
         'Số điện thoại dùng chung nhiều hồ sơ — cần Quản lý đối soát',
         'Trùng số điện thoại trên nhiều hồ sơ đang mở — cần Quản lý đối soát',
         'Trùng họ tên, dự án và lịch hẹn nhưng khác số điện thoại — cần Quản lý đối soát'
       )
       and cv.created_at >= de.created_at - interval '1 minute'
  ) into v_false_reconcile_cycles;

  if coalesce(pg_catalog.array_length(v_false_reconcile_cycles, 1), 0) > 0 then
    update public.crm_conversions cv
       set status = 'REJECTED',
           candidate_entry_id = null,
           reconcile_reason = 'Gỡ đối soát tự khớp sai quy tắc (chưa đạt Bước 4 bàn giao dự án)',
           reconciled_at = coalesce(cv.reconciled_at, v_now),
           version = cv.version + 1
     where cv.care_cycle_id = any(v_false_reconcile_cycles)
       and cv.status = 'PENDING_RECONCILE'
       and cv.handoff_note is null;

    update public.crm_notifications n
       set read_at = coalesce(n.read_at, v_now)
     where n.care_cycle_id = any(v_false_reconcile_cycles)
       and n.kind = 'INTAKE_MISMATCH_ALERT'
       and n.read_at is null;
  end if;

  -- Restore any open PENDING_INTAKE cycle that has zero non-rejected Step-4 conversions
  update public.crm_care_cycles c
     set stage = case
           when exists (
             select 1
               from public.crm_appointments ap
              where ap.care_cycle_id = c.care_cycle_id
                and ap.appointment_kind = 'INTERVIEW'
                and ap.status in ('SCHEDULED', 'COMPLETED')
           ) then 'INTERVIEW_SCHEDULED'
           when exists (
             select 1
               from public.crm_contact_attempts atp
              where atp.care_cycle_id = c.care_cycle_id
           ) then 'CONTACTING'
           else 'NEW'
         end,
         version = c.version + 1
   where c.queue_state <> 'CLOSED'
     and c.stage = 'PENDING_INTAKE'
     and not exists (
       select 1
         from public.crm_conversions cv
        where cv.care_cycle_id = c.care_cycle_id
          and cv.match_tier <> 'TIER2_HANDOFF_PHONE'
          and cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE', 'CONFIRMED')
     );

  -- C. Revoke false 0-touch Step-1 CONFIRMED offboarding conversions (preserve direct_entries.recruiter_id;
  --    trigger crm_conversions_ads_attribution_sync_trg clears source_crm_conversion_id & source_crm_care_cycle_id)
  select array(
    select distinct cv.care_cycle_id
      from public.crm_conversions cv
      join public.crm_care_cycles c
        on c.care_cycle_id = cv.care_cycle_id
      join public.direct_entries de
        on de.entry_id = cv.entry_id
     where cv.status = 'CONFIRMED'
       and cv.handoff_note is null
       and cv.match_confidence_note = 'Tự động khớp theo hồ sơ NLĐ và nguồn tuyển'
       and c.assignment_origin in (
         'PRIORITY_OFFBOARDING_RECRUITER',
         'PRIORITY_OFFBOARDING_VENDOR_PM',
         'MANUAL_ASSIGN',
         'WEIGHTED_AUTO_DISPATCH'
       )
       and cv.created_at >= de.created_at - interval '1 second'
       and not exists (
         select 1 from public.crm_contact_attempts a where a.care_cycle_id = cv.care_cycle_id
       )
       and not exists (
         select 1 from public.crm_appointments ap where ap.care_cycle_id = cv.care_cycle_id
       )
  ) into v_false_confirmed_cycles;

  if coalesce(pg_catalog.array_length(v_false_confirmed_cycles, 1), 0) > 0 then
    update public.crm_conversions cv
       set status = 'REJECTED',
           entry_id = null,
           candidate_entry_id = null,
           confirmed_at = null,
           reconcile_reason = 'Gỡ ghi công tự khớp sai quy tắc (chưa đạt Bước 4 bàn giao dự án)',
           reconciled_at = coalesce(cv.reconciled_at, v_now),
           version = cv.version + 1
     where cv.care_cycle_id = any(v_false_confirmed_cycles)
       and cv.status = 'CONFIRMED';

    update public.crm_care_cycles c
       set stage = 'CLOSED_NO_CONVERT',
           close_reason_code = 'REHIRED_OUTSIDE_CRM_STEP4',
           close_note = 'Gỡ ghi công CRM tự khớp khi chưa đạt Bước 4 bàn giao dự án',
           version = c.version + 1
     where c.care_cycle_id = any(v_false_confirmed_cycles)
       and c.queue_state = 'CLOSED'
       and c.stage = 'CONVERTED';
  end if;
end;
$cleanup$;

-- =============================================================================
-- 5. public.direct_entry_reporting_dim_key: locale-independent Vietnamese lowercase
--    (Fixes PostgreSQL C-locale lower() leaving uppercase Vietnamese diacritics like Đ/Á/Ô/Ư
--    unchanged, which caused split/zero rows and broken project/recruiter filters.)
-- =============================================================================
create or replace function public.direct_entry_reporting_dim_key(p_value text)
returns text
language sql
immutable
set search_path = pg_catalog
as $$
  select case
    when p_value is null then null
    when pg_catalog.btrim(pg_catalog.regexp_replace(normalize(p_value, NFC), '\s+', ' ', 'g')) = '' then null
    else pg_catalog.translate(
      pg_catalog.lower(
        pg_catalog.btrim(pg_catalog.regexp_replace(normalize(p_value, NFC), '\s+', ' ', 'g'))
      ),
      'ÀÁÂÃÈÉÊÌÍÒÓÔÕÙÚÝĂĐĨŨƠƯẠẢẤẦẨẪẬẮẰẲẴẶẸẺẼẾỀỂỄỆỈỊỌỎỐỒỔỖỘỚỜỞỠỢỤỦỨỪỬỮỰỲỴỶỸ',
      'àáâãèéêìíòóôõùúýăđĩũơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ'
    )
  end
$$;

revoke all on function public.direct_entry_reporting_dim_key(text)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- 6. public.direct_entry_reporting_scoped_facts: additive team_roster field
--    so Team reports include active team members with 0 hires and zero-streak metrics.
-- =============================================================================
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
  v_ads_source text;
  v_status_as_of date;
  v_source_id text := public.direct_entry_reporting_source_id()::text;
  v_facts jsonb;
  v_team_roster jsonb := '[]'::jsonb;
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
  v_ads_source := nullif(pg_catalog.lower(pg_catalog.btrim(p_filters->>'ads_source')), '');
  if v_ads_source = 'all' then
    v_ads_source := null;
  end if;
  if v_ads_source is not null and v_ads_source not in ('non_ads', 'ads', 'zalo_ads', 'fb_ads') then
    raise exception 'invalid ads source filter' using errcode = '22023';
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
           end,
           'is_ads_lead', coalesce(e.is_ads_lead, false),
           'ads_source_channel', e.ads_source_channel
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
       v_ads_source is null
       or (v_ads_source = 'non_ads' and e.provider_type = 'hrp' and e.collaborator_id is null and not coalesce(e.is_ads_lead, false))
       or (v_ads_source = 'ads' and e.provider_type = 'hrp' and e.collaborator_id is null and coalesce(e.is_ads_lead, false))
       or (v_ads_source = 'zalo_ads' and e.provider_type = 'hrp' and e.collaborator_id is null and coalesce(e.is_ads_lead, false) and e.ads_source_channel = 'ZALO_OA')
       or (v_ads_source = 'fb_ads' and e.provider_type = 'hrp' and e.collaborator_id is null and coalesce(e.is_ads_lead, false) and e.ads_source_channel = 'FACEBOOK')
     )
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

  if coalesce(v_audience->>'audience', '') in ('all', 'team') then
    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'team_code', t.code,
                 'team_display_name', t.display_name,
                 'recruiter_key', public.direct_entry_reporting_dim_key(r.display_name),
                 'recruiter_display', pg_catalog.btrim(r.display_name)
               )
               order by t.display_name asc, r.display_name asc, r.recruiter_id asc
             ),
             '[]'::jsonb
           )
      into v_team_roster
      from public.teams t
      join public.recruiter_team_memberships rtm
        on rtm.team_id = t.team_id
       and rtm.is_current = true
      join public.recruiters r
        on r.recruiter_id = rtm.recruiter_id
       and r.active = true
     where t.active = true
       and t.code <> '__system_vendor__'
       and (
         coalesce(v_audience->>'audience', '') = 'all'
         or exists (
           select 1
             from pg_catalog.jsonb_array_elements_text(coalesce(v_audience->'team_ids', '[]'::jsonb)) tid(val)
            where tid.val = t.team_id::text
         )
       )
       and (
         v_recruiter is null
         or public.direct_entry_reporting_dim_key(r.display_name) = v_recruiter
       );
  end if;

  return jsonb_build_object(
    'audience', v_audience,
    'facts', v_facts,
    'sources', '[]'::jsonb,
    'latest_runs', '[]'::jsonb,
    'presence', '[]'::jsonb,
    'team_roster', v_team_roster
  );
end;
$function$;

revoke all on function public.direct_entry_reporting_scoped_facts(uuid, uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_reporting_scoped_facts(uuid, uuid, jsonb)
  to service_role;

do $owner_align$
declare
  v_target_owner name;
  v_target_owner_oid oid;
  v_current_owner_oid oid;
  v_sig text;
  v_oid oid;
begin
  select c.relowner, pg_catalog.pg_get_userbyid(c.relowner)
    into v_target_owner_oid, v_target_owner
    from pg_catalog.pg_class c
   where c.oid = 'public.direct_entry_projects'::pg_catalog.regclass;

  foreach v_sig in array array[
    'public.direct_entry_reporting_dim_key(text)',
    'public.direct_entry_reporting_scoped_facts(uuid, uuid, jsonb)',
    'public.crm__internal_sync_entry_conversion(uuid)'
  ] loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is not null then
      select p.proowner
        into v_current_owner_oid
        from pg_catalog.pg_proc p
       where p.oid = v_oid;

      if v_target_owner_oid is not null
         and v_current_owner_oid is distinct from v_target_owner_oid
         and pg_catalog.pg_has_role(current_user, v_target_owner_oid, 'SET') then
        execute pg_catalog.format('alter function %s owner to %I', v_sig, v_target_owner);
      end if;
    end if;
  end loop;
end;
$owner_align$;

commit;

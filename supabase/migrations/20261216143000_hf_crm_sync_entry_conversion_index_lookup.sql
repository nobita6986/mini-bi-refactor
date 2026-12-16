-- Hotfix: Eliminate full-table crm_care_cycles scan + per-row SECURITY DEFINER
-- eligibility fanout inside public.crm__internal_sync_entry_conversion(uuid).
--
-- Root cause (Production incident 2026-12-16):
--   When submitting a multi-row direct_entry_submissions draft (e.g. 8 rows),
--   crm_direct_entry_submissions_conversion_trg calls
--   crm__internal_sync_entry_conversion(entry_id) per row.
--   Because the TIER 1 / TIER 2 / TIER 3 queries filtered crm_care_cycles with
--   LEFT JOIN OR + EXISTS(...) OR EXISTS(...), PostgreSQL pushed
--   crm__internal_entry_eligible_for_cycle() -> crm__internal_entry_latest_status()
--   directly into a Seq Scan over ALL crm_care_cycles (~665ms and ~105k buffer
--   hits per entry at ~2k cycles), exceeding authenticator statement_timeout (8s)
--   with SQLSTATE 57014 on >= 8-row submissions.
--
-- Fix:
--   Rewrite all 4 candidate lookup queries inside
--   public.crm__internal_sync_entry_conversion(uuid) to drive from existing
--   selective indexes first (worker_profiles_merged_into_idx,
--   crm_contacts_worker_uidx, crm_contact_phones_active_lookup_idx,
--   crm_appointments_handoff_phone_idx, crm_contacts_full_name_folded_idx)
--   inside MATERIALIZED CTEs, and evaluate crm__internal_entry_eligible_for_cycle
--   and crm__internal_cycle_protection_expires_at ONLY on the 0-2 matched
--   candidates. 100% behavior parity, zero schema/ACL/mobile contract changes.

begin;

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
  v_policy public.crm_policy_settings%rowtype;
  v_root_worker_id uuid;
  v_worker_family uuid[];
  v_entry_phone text;
  v_entry_name_folded text;
  v_entry_ts timestamptz;
  v_entry_date_vn date;
  v_conv public.crm_conversions%rowtype;
  v_cycle public.crm_care_cycles%rowtype;
  v_match record;
  v_contact_count integer := 0;
  v_is_shared_phone boolean := false;
  v_void_cycle_ids uuid[];
  v_cand_cycle_id uuid := null;
  v_cand_tier text := null;
  v_cand_status text := null;
  v_cand_close_reason text := null;
  v_cand_note text := null;
  v_cand_attach_worker boolean := false;
  v_cand_project_id text := null;
  v_owner_app_user_id uuid;
  v_owner_person_id uuid;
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
               stage = case
                 when v_conv.match_tier = 'TIER1_WORKER_ID' then 'PENDING_INTAKE'
                 else 'INTERVIEW_SCHEDULED'
               end,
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

  if not exists (
    select 1 from public.crm_care_cycles c where c.queue_state = 'ASSIGNED' limit 1
  ) and not exists (
    select 1 from public.crm_conversions cv where cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE') limit 1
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

  select * into v_policy
    from public.crm_policy_settings p
   where p.policy_key = 'DEFAULT';

  v_root_worker_id := public.crm__internal_resolve_root_worker_id(v_entry.worker_id);
  v_entry_phone := coalesce(
    public.crm__internal_normalize_phone(v_entry.wp_phone),
    case
      when v_entry.worker_details->'phone'->>'state' = 'provided'
        then public.crm__internal_normalize_phone(v_entry.worker_details->'phone'->>'value')
      else null
    end
  );
  v_entry_name_folded := public.crm__internal_fold_vietnamese(
    coalesce(v_entry.wp_display_name, v_entry.worker_details->>'display_name')
  );
  v_entry_ts := coalesce(v_entry.intake_confirmed_at, v_entry.submitted_at, v_entry.created_at, v_now);
  v_entry_date_vn := coalesce(v_entry.first_work_date, (v_entry_ts at time zone 'Asia/Ho_Chi_Minh')::date);
  v_confirm_ts := coalesce(v_entry.intake_confirmed_at, v_now);

  -- TIER 1: Match by worker_id (index-driven via worker_family before eligibility checks)
  if v_root_worker_id is not null then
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
             cv.target_project_id,
             cv.protection_expires_at,
             cv.match_tier,
             cv.created_at
        from public.crm_conversions cv
        join public.crm_contacts ct
          on ct.contact_id = cv.contact_id
       where cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE')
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
      with worker_cycles as materialized (
        select c.care_cycle_id,
               c.target_project_id,
               c.assigned_at
          from public.crm_contacts ct
          join public.crm_care_cycles c
            on c.contact_id = ct.contact_id
         where ct.worker_id = any(v_worker_family)
           and c.queue_state = 'ASSIGNED'
      )
      select wc.care_cycle_id, wc.target_project_id
        into v_cand_cycle_id, v_cand_project_id
        from worker_cycles wc
       where public.crm__internal_entry_eligible_for_cycle(p_entry_id, wc.care_cycle_id)
         and public.crm__internal_cycle_protection_expires_at(wc.care_cycle_id) >= v_entry_ts
       order by wc.assigned_at asc nulls last, wc.care_cycle_id asc
       limit 1;
    end if;

    if v_cand_cycle_id is not null then
      v_cand_tier := 'TIER1_WORKER_ID';
      v_cand_close_reason := 'CONVERTED_TIER1';
    end if;
  end if;

  -- TIER 2 (unique unshared phone) & TIER 3 (shared phone / multi-contact)
  -- Index-driven via crm_contact_phones_active_lookup_idx & crm_appointments_handoff_phone_idx first.
  if v_cand_cycle_id is null and v_entry_phone is not null then
    select exists (
      select 1
        from public.crm_contact_phones cp
       where cp.phone_normalized = v_entry_phone
         and cp.active = true
         and cp.is_shared_phone = true
    ) into v_is_shared_phone;

    with matched_phone_cycles as materialized (
      select c.care_cycle_id
        from public.crm_contact_phones cp
        join public.crm_care_cycles c
          on c.contact_id = cp.contact_id
       where cp.phone_normalized = v_entry_phone
         and cp.active = true
      union
      select a.care_cycle_id
        from public.crm_appointments a
       where a.handoff_phone_normalized = v_entry_phone
         and a.status in ('SCHEDULED', 'COMPLETED')
         and pg_catalog.abs(a.scheduled_date_vn - v_entry_date_vn) <= v_policy.handoff_auto_match_days
    ),
    active_phone_cycles as materialized (
      select c.care_cycle_id,
             c.contact_id,
             ct.full_name_folded,
             c.target_project_id as cycle_target_project_id,
             c.assigned_app_user_id,
             c.last_meaningful_touch_at,
             c.assigned_at,
             c.created_at,
             cv.conversion_id,
             cv.marketing_owner_app_user_id,
             cv.target_project_id as conv_target_project_id,
             cv.protection_expires_at as conv_protection_expires_at
        from matched_phone_cycles mpc
        join public.crm_care_cycles c
          on c.care_cycle_id = mpc.care_cycle_id
        join public.crm_contacts ct
          on ct.contact_id = c.contact_id
        left join public.crm_conversions cv
          on cv.care_cycle_id = c.care_cycle_id
         and cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE')
       where (
               c.queue_state = 'ASSIGNED'
               or cv.conversion_id is not null
             )
         and coalesce(cv.marketing_owner_app_user_id, c.assigned_app_user_id) is not null
    ),
    phone_candidates as materialized (
      select distinct
        apc.care_cycle_id,
        apc.contact_id,
        coalesce(apc.marketing_owner_app_user_id, apc.assigned_app_user_id) as owner_app_user_id,
        coalesce(apc.conv_target_project_id, apc.cycle_target_project_id) as target_project_id,
        (v_entry_name_folded is not null and v_entry_name_folded <> '' and apc.full_name_folded = v_entry_name_folded) as name_match,
        (coalesce(apc.conv_target_project_id, apc.cycle_target_project_id) = v_entry.project_id) as project_match,
        (apc.conversion_id is not null) as has_waiting_conv,
        coalesce(apc.last_meaningful_touch_at, apc.assigned_at, apc.created_at) as sort_ts
      from active_phone_cycles apc
     where public.crm__internal_entry_eligible_for_cycle(p_entry_id, apc.care_cycle_id)
       and greatest(
             coalesce(apc.conv_protection_expires_at, public.crm__internal_cycle_protection_expires_at(apc.care_cycle_id)),
             public.crm__internal_cycle_protection_expires_at(apc.care_cycle_id)
           ) >= v_entry_ts
    )
    select
      (select pg_catalog.count(distinct pc.contact_id)::integer from phone_candidates pc) as contact_count,
      top_pc.*
    into v_match
    from (
      select *
        from phone_candidates
       order by name_match desc,
                project_match desc nulls last,
                has_waiting_conv desc,
                sort_ts desc,
                care_cycle_id asc
       limit 1
    ) top_pc;

    v_contact_count := coalesce(v_match.contact_count, 0);

    if v_contact_count = 1 and not v_is_shared_phone then
      v_cand_cycle_id := v_match.care_cycle_id;
      v_cand_project_id := v_match.target_project_id;
      v_cand_tier := 'TIER2_HANDOFF_PHONE';
      v_cand_close_reason := 'CONVERTED_TIER2';
      v_cand_attach_worker := true;
    elsif v_contact_count >= 1 then
      v_cand_cycle_id := v_match.care_cycle_id;
      v_cand_project_id := v_match.target_project_id;
      v_cand_tier := 'TIER3_MANAGER_RECONCILED';
      v_cand_status := 'PENDING_RECONCILE';
      v_cand_note := case
        when v_is_shared_phone then 'Số điện thoại dùng chung nhiều hồ sơ — cần Quản lý đối soát'
        else 'Trùng số điện thoại trên nhiều hồ sơ đang mở — cần Quản lý đối soát'
      end;
    end if;
  end if;

  -- TIER 3 Fallback: Different phone, matched full_name_folded + project + INTERVIEW appointment
  -- Index-driven via crm_contacts_full_name_folded_idx -> crm_appointments_cycle_scheduled_idx first.
  if v_cand_cycle_id is null and v_entry_name_folded is not null and v_entry_name_folded <> '' then
    with name_appt_candidates as materialized (
      select c.care_cycle_id,
             coalesce(a.target_project_id, c.target_project_id) as target_project_id,
             pg_catalog.abs(a.scheduled_date_vn - v_entry_date_vn) as date_diff,
             c.assigned_at,
             cv.protection_expires_at as conv_protection_expires_at
        from public.crm_contacts ct
        join public.crm_care_cycles c
          on c.contact_id = ct.contact_id
        join public.crm_appointments a
          on a.care_cycle_id = c.care_cycle_id
         and a.appointment_kind = 'INTERVIEW'
         and a.status in ('SCHEDULED', 'COMPLETED')
         and coalesce(a.target_project_id, c.target_project_id) = v_entry.project_id
         and pg_catalog.abs(a.scheduled_date_vn - v_entry_date_vn) <= v_policy.handoff_auto_match_days
        left join public.crm_conversions cv
          on cv.care_cycle_id = c.care_cycle_id
         and cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE')
       where ct.full_name_folded = v_entry_name_folded
         and (c.queue_state = 'ASSIGNED' or cv.conversion_id is not null)
         and coalesce(cv.marketing_owner_app_user_id, c.assigned_app_user_id) is not null
    )
    select nac.care_cycle_id, nac.target_project_id
      into v_cand_cycle_id, v_cand_project_id
      from name_appt_candidates nac
     where public.crm__internal_entry_eligible_for_cycle(p_entry_id, nac.care_cycle_id)
       and greatest(
             coalesce(nac.conv_protection_expires_at, public.crm__internal_cycle_protection_expires_at(nac.care_cycle_id)),
             public.crm__internal_cycle_protection_expires_at(nac.care_cycle_id)
           ) >= v_entry_ts
     order by nac.date_diff asc,
              nac.assigned_at asc nulls last,
              nac.care_cycle_id asc
     limit 1;

    if v_cand_cycle_id is not null then
      v_cand_tier := 'TIER3_MANAGER_RECONCILED';
      v_cand_status := 'PENDING_RECONCILE';
      v_cand_note := 'Trùng họ tên, dự án và lịch hẹn nhưng khác số điện thoại — cần Quản lý đối soát';
    end if;
  end if;

  if v_cand_cycle_id is null then
    return;
  end if;

  select c.*
    into v_cycle
    from public.crm_care_cycles c
   where c.care_cycle_id = v_cand_cycle_id
   for update;

  if not found then
    return;
  end if;

  if not public.crm__internal_entry_eligible_for_cycle(p_entry_id, v_cycle.care_cycle_id) then
    return;
  end if;

  select cv.*
    into v_conv
    from public.crm_conversions cv
   where cv.care_cycle_id = v_cand_cycle_id
     and cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE', 'CONFIRMED')
   for update;

  if v_conv.conversion_id is not null and v_conv.status = 'CONFIRMED' then
    return;
  end if;

  v_owner_app_user_id := coalesce(v_conv.marketing_owner_app_user_id, v_cycle.assigned_app_user_id);
  v_owner_person_id := coalesce(v_conv.marketing_owner_person_id, v_cycle.assigned_person_id);
  if v_owner_app_user_id is null then
    return;
  end if;
  if v_conv.conversion_id is null and v_cycle.queue_state <> 'ASSIGNED' then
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
    v_conv.conversion_id is not null
    and v_conv.reconciled_by_app_user_id is not null
    and v_conv.candidate_entry_id = p_entry_id
    and v_conv.status = 'WAITING_ENTRY'
  );
  v_was_already_pending_same_entry := (
    v_conv.conversion_id is not null
    and v_conv.status = 'PENDING_RECONCILE'
    and v_conv.candidate_entry_id = p_entry_id
  );

  if v_cand_tier in ('TIER1_WORKER_ID', 'TIER2_HANDOFF_PHONE') then
    if v_entry.intake_confirmation_status <> 'CONFIRMED' then
      v_cand_status := 'WAITING_ENTRY';
      v_cand_note := case
        when v_cand_tier = 'TIER1_WORKER_ID' then 'Đã khớp đợt làm việc chờ xác nhận đầu vào'
        else 'Đã khớp số điện thoại với đợt làm việc chờ xác nhận đầu vào'
      end;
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
        v_cand_note := case
          when v_cand_tier = 'TIER1_WORKER_ID' then 'Tự động khớp theo hồ sơ NLĐ và nguồn tuyển'
          else 'Tự động khớp theo số điện thoại lịch hẹn phỏng vấn'
        end;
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
  end if;

  if v_cand_attach_worker and v_root_worker_id is not null then
    update public.crm_contacts ct
       set worker_id = v_root_worker_id,
           version = ct.version + 1
     where ct.contact_id = v_cycle.contact_id
       and ct.worker_id is null
       and not exists (
         select 1 from public.crm_contacts o where o.worker_id = v_root_worker_id
       );
  end if;

  if v_conv.conversion_id is not null then
    update public.crm_conversions cv
       set match_tier = case
             when v_cand_tier = 'TIER2_HANDOFF_PHONE' and cv.match_tier = 'TIER1_WORKER_ID' then 'TIER1_WORKER_ID'
             else v_cand_tier
           end,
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
  else
    insert into public.crm_conversions (
      care_cycle_id, contact_id, marketing_owner_app_user_id, marketing_owner_person_id,
      match_tier, status, protection_expires_at, worker_id,
      entry_id, candidate_entry_id, target_project_id,
      match_confidence_note, confirmed_at
    ) values (
      v_cycle.care_cycle_id, v_cycle.contact_id,
      v_owner_app_user_id, v_owner_person_id,
      v_cand_tier, v_cand_status, v_eff_protection, v_root_worker_id,
      case when v_cand_status = 'CONFIRMED' then p_entry_id else null end,
      case when v_cand_status = 'CONFIRMED' then null else p_entry_id end,
      coalesce(v_expected_project_id, v_entry.project_id),
      v_cand_note,
      case when v_cand_status = 'CONFIRMED' then v_confirm_ts else null end
    ) returning * into v_conv;
  end if;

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
        and (v_conv.match_tier = 'TIER1_WORKER_ID' or v_is_dual_param_mismatch)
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

do $postcheck$
declare
  v_oid oid := pg_catalog.to_regprocedure('public.crm__internal_sync_entry_conversion(uuid)');
  v_secdef boolean;
  v_cfg text[];
begin
  if v_oid is null then
    raise exception 'Hotfix postcheck failed: missing public.crm__internal_sync_entry_conversion(uuid)'
      using errcode = '55000';
  end if;

  select p.prosecdef, p.proconfig
    into v_secdef, v_cfg
    from pg_catalog.pg_proc p
   where p.oid = v_oid;

  if v_secdef is distinct from true
     or not ('search_path=pg_catalog, public' = any(coalesce(v_cfg, array[]::text[]))) then
    raise exception 'Hotfix postcheck failed: invalid SECURITY DEFINER / search_path on crm__internal_sync_entry_conversion'
      using errcode = '55000';
  end if;

  if pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
     or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
     or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
     or pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE') then
    raise exception 'Hotfix postcheck failed: crm__internal_sync_entry_conversion must have zero EXECUTE grants'
      using errcode = '55000';
  end if;
end;
$postcheck$;

commit;

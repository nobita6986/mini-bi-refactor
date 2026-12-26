-- =============================================================================
-- Migration #395: 3-Day Original Recruiter Priority (Day-4 Reclaim to Common Pool),
-- Reclaim Handover Context (previous_assigned_display_name) & Phone Re-Care Preservation
--
-- Changes:
--   1. public.crm_policy_settings:
--      - Set default & DEFAULT row of recruiter_offboarding_priority_days = 3
--        (HRP direct + HRP CTV offboarding: days 0..3 with original recruiter,
--         day 4 moves to Common Pool) and auto_weighted_dispatch_enabled = false
--        so reclaimed leads rest cleanly in Kho Lead chung unless explicitly enabled.
--      - Recalculate priority_reclaim_due_at = assigned_at + interval '3 days'
--        for currently open PRIORITY_OFFBOARDING_RECRUITER cycles.
--   2. public.crm_update_policy_settings_v3:
--      - Auto-recalculate priority_reclaim_due_at for open PRIORITY_OFFBOARDING_RECRUITER
--        cycles whenever recruiter_offboarding_priority_days changes.
--   3. public.crm_manage_stop_care_v1:
--      - Only set crm_contacts.do_not_contact = true for DISCIPLINARY_OR_INELIGIBLE.
--        Temporary stop-care reasons (NO_LONGER_INTERESTED, HAS_STABLE_JOB,
--        UNREACHABLE_OR_WRONG_NUMBER, OTHER) archive the cycle while keeping
--        do_not_contact = false so contacts with phone remain eligible for future re-care.
--      - One-time idempotent cleanup clearing do_not_contact = false for existing
--        non-disciplinary archived contacts with active phones (and no CONNECTED_DO_NOT_CONTACT).
--   4. public.crm_list_care_cycles_v5 & public.crm_get_care_cycle_detail_v1:
--      - Add additive previous_assigned_display_name so agents receiving a Day-4
--        reclaimed lead see both the previous owner name and reclaim reason.
-- (append-only forward migration; strict LF; zero PGRST203 overloads; zero new RPCs)
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: 3-Day X1 Default & Live Recalculation of Open X1 Deadlines
-- =============================================================================

alter table public.crm_policy_settings
  alter column recruiter_offboarding_priority_days set default 3;

update public.crm_policy_settings
   set recruiter_offboarding_priority_days = 3,
       auto_weighted_dispatch_enabled = false
 where policy_key = 'DEFAULT';

update public.crm_care_cycles c
   set priority_reclaim_due_at = c.assigned_at + interval '3 days'
 where c.queue_state = 'ASSIGNED'
   and not c.archived_to_stop_care
   and c.assignment_origin = 'PRIORITY_OFFBOARDING_RECRUITER'
   and c.assigned_at is not null
   and c.stage <> 'CONVERTED'
   and not exists (
     select 1
       from public.crm_conversions cv
      where cv.care_cycle_id = c.care_cycle_id
        and cv.status in ('CONFIRMED', 'WAITING_ENTRY')
   );

-- =============================================================================
-- SECTION 2: crm_update_policy_settings_v3 (baseline #352)
--   Sync open PRIORITY_OFFBOARDING_RECRUITER deadlines when X1 changes.
-- =============================================================================

create or replace function public.crm_update_policy_settings_v3(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_expected_version integer,
  p_lead_protection_window_days integer,
  p_appointment_protection_grace_days integer,
  p_handoff_auto_match_days integer,
  p_unworked_reclaim_hours integer,
  p_default_offboarding_cooldown_days integer,
  p_recare_cooldown_after_closed_cycle_days integer,
  p_excluded_leave_reason_keywords text[],
  p_allow_agent_self_claim_queue boolean,
  p_reason text default null,
  p_idempotency_key text default null,
  p_auto_assign_offboarding_to_recruiter boolean default true,
  p_recruiter_offboarding_priority_days integer default 3,
  p_auto_assign_web_lead_to_pm boolean default true,
  p_web_lead_pm_priority_days integer default 3,
  p_auto_weighted_dispatch_enabled boolean default false,
  p_auto_assign_vendor_offboarding_to_pm boolean default null,
  p_vendor_offboarding_pm_priority_days integer default null,
  p_vendor_offboarding_pm_daily_cap integer default null,
  p_auto_assign_ads_lead_to_telesale boolean default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'UPDATE_POLICY';
  v_reason text := nullif(pg_catalog.btrim(p_reason), '');
  v_keywords text[];
  v_hash text;
  v_replayed jsonb;
  v_before public.crm_policy_settings%rowtype;
  v_after public.crm_policy_settings%rowtype;
  v_auto_vendor_pm boolean;
  v_vendor_pm_days integer;
  v_vendor_pm_cap integer;
  v_auto_ads_telesale boolean;
  v_before_json jsonb;
  v_after_json jsonb;
begin
  perform public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'ADMIN');

  if p_expected_version is null or p_expected_version < 1
     or p_lead_protection_window_days is null or p_lead_protection_window_days not between 1 and 365
     or p_appointment_protection_grace_days is null or p_appointment_protection_grace_days not between 0 and 90
     or p_handoff_auto_match_days is null or p_handoff_auto_match_days not between 1 and 60
     or p_unworked_reclaim_hours is null or p_unworked_reclaim_hours not between 1 and 720
     or p_default_offboarding_cooldown_days is null or p_default_offboarding_cooldown_days not between 0 and 365
     or p_recare_cooldown_after_closed_cycle_days is null or p_recare_cooldown_after_closed_cycle_days not between 0 and 365
     or p_allow_agent_self_claim_queue is null
     or p_auto_assign_offboarding_to_recruiter is null
     or p_recruiter_offboarding_priority_days is null or p_recruiter_offboarding_priority_days not between 1 and 90
     or p_auto_assign_web_lead_to_pm is null
     or p_web_lead_pm_priority_days is null or p_web_lead_pm_priority_days not between 1 and 90
     or p_auto_weighted_dispatch_enabled is null
     or (p_vendor_offboarding_pm_priority_days is not null and p_vendor_offboarding_pm_priority_days not between 1 and 90)
     or (p_vendor_offboarding_pm_daily_cap is not null and p_vendor_offboarding_pm_daily_cap not between 1 and 200) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if v_reason is not null and pg_catalog.char_length(v_reason) > 500 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_keywords := coalesce(
    array(
      select distinct nullif(pg_catalog.btrim(x), '')
        from unnest(coalesce(p_excluded_leave_reason_keywords, array[]::text[])) as x
       where nullif(pg_catalog.btrim(x), '') is not null
       order by 1 asc
    ),
    array[]::text[]
  );
  if coalesce(pg_catalog.array_length(v_keywords, 1), 0) > 50 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'expected_version', p_expected_version,
      'lead_protection_window_days', p_lead_protection_window_days,
      'appointment_protection_grace_days', p_appointment_protection_grace_days,
      'handoff_auto_match_days', p_handoff_auto_match_days,
      'unworked_reclaim_hours', p_unworked_reclaim_hours,
      'default_offboarding_cooldown_days', p_default_offboarding_cooldown_days,
      'recare_cooldown_after_closed_cycle_days', p_recare_cooldown_after_closed_cycle_days,
      'excluded_leave_reason_keywords', pg_catalog.to_jsonb(v_keywords),
      'allow_agent_self_claim_queue', false,
      'auto_assign_offboarding_to_recruiter', p_auto_assign_offboarding_to_recruiter,
      'recruiter_offboarding_priority_days', p_recruiter_offboarding_priority_days,
      'auto_assign_web_lead_to_pm', p_auto_assign_web_lead_to_pm,
      'web_lead_pm_priority_days', p_web_lead_pm_priority_days,
      'auto_weighted_dispatch_enabled', p_auto_weighted_dispatch_enabled,
      'auto_assign_vendor_offboarding_to_pm', p_auto_assign_vendor_offboarding_to_pm,
      'vendor_offboarding_pm_priority_days', p_vendor_offboarding_pm_priority_days,
      'vendor_offboarding_pm_daily_cap', p_vendor_offboarding_pm_daily_cap,
      'auto_assign_ads_lead_to_telesale', p_auto_assign_ads_lead_to_telesale,
      'reason', v_reason
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  select p.*
    into v_before
    from public.crm_policy_settings p
   where p.policy_key = 'DEFAULT'
   for update;

  if v_before.version <> p_expected_version then
    raise exception 'VERSION_CONFLICT'
      using errcode = 'PT409',
            detail = pg_catalog.jsonb_build_object('current_version', v_before.version)::text;
  end if;

  v_auto_vendor_pm := coalesce(
    p_auto_assign_vendor_offboarding_to_pm,
    v_before.auto_assign_vendor_offboarding_to_pm
  );
  v_vendor_pm_days := coalesce(
    p_vendor_offboarding_pm_priority_days,
    v_before.vendor_offboarding_pm_priority_days
  );
  v_vendor_pm_cap := coalesce(
    p_vendor_offboarding_pm_daily_cap,
    v_before.vendor_offboarding_pm_daily_cap
  );
  v_auto_ads_telesale := coalesce(
    p_auto_assign_ads_lead_to_telesale,
    v_before.auto_assign_ads_lead_to_telesale
  );

  v_before_json := pg_catalog.jsonb_build_object(
    'policy_key', v_before.policy_key,
    'lead_protection_window_days', v_before.lead_protection_window_days,
    'appointment_protection_grace_days', v_before.appointment_protection_grace_days,
    'handoff_auto_match_days', v_before.handoff_auto_match_days,
    'unworked_reclaim_hours', v_before.unworked_reclaim_hours,
    'default_offboarding_cooldown_days', v_before.default_offboarding_cooldown_days,
    'recare_cooldown_after_closed_cycle_days', v_before.recare_cooldown_after_closed_cycle_days,
    'excluded_leave_reason_keywords', pg_catalog.to_jsonb(v_before.excluded_leave_reason_keywords),
    'allow_agent_self_claim_queue', v_before.allow_agent_self_claim_queue,
    'auto_assign_offboarding_to_recruiter', v_before.auto_assign_offboarding_to_recruiter,
    'recruiter_offboarding_priority_days', v_before.recruiter_offboarding_priority_days,
    'auto_assign_web_lead_to_pm', v_before.auto_assign_web_lead_to_pm,
    'web_lead_pm_priority_days', v_before.web_lead_pm_priority_days,
    'auto_weighted_dispatch_enabled', v_before.auto_weighted_dispatch_enabled,
    'auto_assign_vendor_offboarding_to_pm', v_before.auto_assign_vendor_offboarding_to_pm,
    'vendor_offboarding_pm_priority_days', v_before.vendor_offboarding_pm_priority_days,
    'vendor_offboarding_pm_daily_cap', v_before.vendor_offboarding_pm_daily_cap,
    'auto_assign_ads_lead_to_telesale', v_before.auto_assign_ads_lead_to_telesale,
    'version', v_before.version
  );

  update public.crm_policy_settings p
     set lead_protection_window_days = p_lead_protection_window_days,
         appointment_protection_grace_days = p_appointment_protection_grace_days,
         handoff_auto_match_days = p_handoff_auto_match_days,
         unworked_reclaim_hours = p_unworked_reclaim_hours,
         default_offboarding_cooldown_days = p_default_offboarding_cooldown_days,
         recare_cooldown_after_closed_cycle_days = p_recare_cooldown_after_closed_cycle_days,
         excluded_leave_reason_keywords = v_keywords,
         allow_agent_self_claim_queue = false,
         auto_assign_offboarding_to_recruiter = p_auto_assign_offboarding_to_recruiter,
         recruiter_offboarding_priority_days = p_recruiter_offboarding_priority_days,
         auto_assign_web_lead_to_pm = p_auto_assign_web_lead_to_pm,
         web_lead_pm_priority_days = p_web_lead_pm_priority_days,
         auto_weighted_dispatch_enabled = p_auto_weighted_dispatch_enabled,
         auto_assign_vendor_offboarding_to_pm = v_auto_vendor_pm,
         vendor_offboarding_pm_priority_days = v_vendor_pm_days,
         vendor_offboarding_pm_daily_cap = v_vendor_pm_cap,
         auto_assign_ads_lead_to_telesale = v_auto_ads_telesale,
         version = p.version + 1,
         updated_by_app_user_id = p_app_user_id
   where p.policy_key = 'DEFAULT'
   returning * into v_after;

  if p_recruiter_offboarding_priority_days is distinct from v_before.recruiter_offboarding_priority_days then
    update public.crm_care_cycles c
       set priority_reclaim_due_at = c.assigned_at + pg_catalog.make_interval(days => p_recruiter_offboarding_priority_days)
     where c.queue_state = 'ASSIGNED'
       and not c.archived_to_stop_care
       and c.assignment_origin = 'PRIORITY_OFFBOARDING_RECRUITER'
       and c.assigned_at is not null
       and c.stage <> 'CONVERTED'
       and not exists (
         select 1
           from public.crm_conversions cv
          where cv.care_cycle_id = c.care_cycle_id
            and cv.status in ('CONFIRMED', 'WAITING_ENTRY')
       );
  end if;

  v_after_json := pg_catalog.jsonb_build_object(
    'policy_key', v_after.policy_key,
    'lead_protection_window_days', v_after.lead_protection_window_days,
    'appointment_protection_grace_days', v_after.appointment_protection_grace_days,
    'handoff_auto_match_days', v_after.handoff_auto_match_days,
    'unworked_reclaim_hours', v_after.unworked_reclaim_hours,
    'default_offboarding_cooldown_days', v_after.default_offboarding_cooldown_days,
    'recare_cooldown_after_closed_cycle_days', v_after.recare_cooldown_after_closed_cycle_days,
    'excluded_leave_reason_keywords', pg_catalog.to_jsonb(v_after.excluded_leave_reason_keywords),
    'allow_agent_self_claim_queue', v_after.allow_agent_self_claim_queue,
    'auto_assign_offboarding_to_recruiter', v_after.auto_assign_offboarding_to_recruiter,
    'recruiter_offboarding_priority_days', v_after.recruiter_offboarding_priority_days,
    'auto_assign_web_lead_to_pm', v_after.auto_assign_web_lead_to_pm,
    'web_lead_pm_priority_days', v_after.web_lead_pm_priority_days,
    'auto_weighted_dispatch_enabled', v_after.auto_weighted_dispatch_enabled,
    'auto_assign_vendor_offboarding_to_pm', v_after.auto_assign_vendor_offboarding_to_pm,
    'vendor_offboarding_pm_priority_days', v_after.vendor_offboarding_pm_priority_days,
    'vendor_offboarding_pm_daily_cap', v_after.vendor_offboarding_pm_daily_cap,
    'auto_assign_ads_lead_to_telesale', v_after.auto_assign_ads_lead_to_telesale,
    'version', v_after.version,
    'updated_by_app_user_id', v_after.updated_by_app_user_id,
    'updated_at', public.crm__internal_iso_utc(v_after.updated_at)
  );

  insert into public.crm_policy_revisions (
    policy_key, version, actor_app_user_id, reason, before_snapshot, after_snapshot
  ) values (
    'DEFAULT', v_after.version, p_app_user_id, v_reason, v_before_json, v_after_json
  );

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object('policy', v_after_json)
  );
end;
$function$;

revoke all on function public.crm_update_policy_settings_v3(
  uuid, uuid, integer, integer, integer, integer, integer, integer, integer, text[], boolean, text, text, boolean, integer, boolean, integer, boolean, boolean, integer, integer, boolean
) from public, anon, authenticated, service_role;
grant execute on function public.crm_update_policy_settings_v3(
  uuid, uuid, integer, integer, integer, integer, integer, integer, integer, text[], boolean, text, text, boolean, integer, boolean, integer, boolean, boolean, integer, integer, boolean
) to service_role;

-- =============================================================================
-- SECTION 3: crm_manage_stop_care_v1 (Phone Re-Care Preservation)
--   Only set crm_contacts.do_not_contact = true for DISCIPLINARY_OR_INELIGIBLE.
--   Temporary reasons archive the cycle while preserving future re-care eligibility.
-- =============================================================================

create or replace function public.crm_manage_stop_care_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_action text,
  p_care_cycle_ids uuid[],
  p_reason_code text default null,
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
  v_op text := 'MANAGE_STOP_CARE';
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_action text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_action, '')));
  v_reason_code text := nullif(pg_catalog.upper(pg_catalog.btrim(p_reason_code)), '');
  v_note text := nullif(pg_catalog.btrim(p_note), '');
  v_req_ids uuid[] := coalesce(
    array(
      select distinct x
        from unnest(coalesce(p_care_cycle_ids, array[]::uuid[])) as x
       where x is not null
       order by 1 asc
    ),
    array[]::uuid[]
  );
  v_req_count integer := coalesce(pg_catalog.array_length(v_req_ids, 1), 0);
  v_locked_count integer := 0;
  v_cycle public.crm_care_cycles%rowtype;
  v_eff_reason text;
  v_eff_note text;
  v_mark_dnc boolean := false;
  v_old_owner_id uuid;
  v_processed uuid[] := array[]::uuid[];
  v_skipped uuid[] := array[]::uuid[];
  v_hash text;
  v_replayed jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  if v_action not in (
    'PROPOSE_STOP_CARE',
    'CANCEL_STOP_CARE_PROPOSAL',
    'MOVE_TO_STOP_CARE',
    'REJECT_STOP_CARE_PROPOSAL',
    'RESTORE_TO_POOL'
  ) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if v_reason_code is not null and v_reason_code not in (
    'UNREACHABLE_OR_WRONG_NUMBER',
    'NO_LONGER_INTERESTED',
    'HAS_STABLE_JOB',
    'DISCIPLINARY_OR_INELIGIBLE',
    'OTHER'
  ) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if v_note is not null and pg_catalog.char_length(v_note) > 500 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if v_action = 'PROPOSE_STOP_CARE' then
    if v_req_count not between 1 and 20 or v_reason_code is null then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
  elsif v_action = 'CANCEL_STOP_CARE_PROPOSAL' then
    if v_req_count not between 1 and (case when v_can_manage then 100 else 20 end) then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
  else
    if not v_can_manage then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
    if v_req_count not between 1 and 100 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'action', v_action,
      'care_cycle_ids', pg_catalog.to_jsonb(v_req_ids),
      'reason_code', v_reason_code,
      'note', v_note
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  select pg_catalog.count(*)::integer
    into v_locked_count
    from (
      select c.care_cycle_id
        from public.crm_care_cycles c
       where c.care_cycle_id = any(v_req_ids)
       order by c.care_cycle_id asc
       for update
    ) l;

  if v_locked_count <> v_req_count then
    raise exception 'CARE_CYCLE_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_action in ('MOVE_TO_STOP_CARE', 'RESTORE_TO_POOL') then
    perform ct.contact_id
      from public.crm_contacts ct
     where ct.contact_id in (
       select distinct c.contact_id
         from public.crm_care_cycles c
        where c.care_cycle_id = any(v_req_ids)
     )
     order by ct.contact_id asc
     for update;
  end if;

  for v_cycle in
    select c.*
      from public.crm_care_cycles c
     where c.care_cycle_id = any(v_req_ids)
     order by c.care_cycle_id asc
  loop
    if v_action = 'PROPOSE_STOP_CARE' then
      if v_cycle.assigned_app_user_id is distinct from p_app_user_id then
        raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
      end if;
      if v_cycle.queue_state <> 'ASSIGNED' or v_cycle.archived_to_stop_care then
        v_skipped := array_append(v_skipped, v_cycle.care_cycle_id);
        continue;
      end if;

      update public.crm_care_cycles c
         set stop_care_proposed_at = v_now,
             stop_care_proposed_by_app_user_id = p_app_user_id,
             stop_care_proposed_reason_code = v_reason_code,
             stop_care_proposed_note = v_note,
             version = c.version + 1
       where c.care_cycle_id = v_cycle.care_cycle_id;

      insert into public.crm_assignment_events (
        care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
        actor_app_user_id, reason, metadata, created_at
      ) values (
        v_cycle.care_cycle_id,
        'PROPOSE_STOP_CARE',
        v_cycle.assigned_app_user_id,
        v_cycle.assigned_app_user_id,
        p_app_user_id,
        pg_catalog.left(coalesce(v_note, v_reason_code), 500),
        pg_catalog.jsonb_build_object(
          'reason_code', v_reason_code,
          'note', v_note
        ),
        v_now
      );

      v_processed := array_append(v_processed, v_cycle.care_cycle_id);

    elsif v_action = 'CANCEL_STOP_CARE_PROPOSAL' then
      if not v_can_manage and v_cycle.assigned_app_user_id is distinct from p_app_user_id then
        raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
      end if;
      if v_cycle.queue_state <> 'ASSIGNED'
         or v_cycle.archived_to_stop_care
         or v_cycle.stop_care_proposed_at is null then
        v_skipped := array_append(v_skipped, v_cycle.care_cycle_id);
        continue;
      end if;

      update public.crm_care_cycles c
         set stop_care_proposed_at = null,
             stop_care_proposed_by_app_user_id = null,
             stop_care_proposed_reason_code = null,
             stop_care_proposed_note = null,
             version = c.version + 1
       where c.care_cycle_id = v_cycle.care_cycle_id;

      insert into public.crm_assignment_events (
        care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
        actor_app_user_id, reason, metadata, created_at
      ) values (
        v_cycle.care_cycle_id,
        'CANCEL_STOP_CARE_PROPOSAL',
        v_cycle.assigned_app_user_id,
        v_cycle.assigned_app_user_id,
        p_app_user_id,
        pg_catalog.left(coalesce(v_note, 'CANCEL_STOP_CARE_PROPOSAL'), 500),
        pg_catalog.jsonb_build_object(
          'previous_reason_code', v_cycle.stop_care_proposed_reason_code
        ),
        v_now
      );

      v_processed := array_append(v_processed, v_cycle.care_cycle_id);

    elsif v_action = 'MOVE_TO_STOP_CARE' then
      if v_cycle.queue_state not in ('QUEUED', 'ASSIGNED') or v_cycle.archived_to_stop_care then
        v_skipped := array_append(v_skipped, v_cycle.care_cycle_id);
        continue;
      end if;

      v_eff_reason := coalesce(v_reason_code, v_cycle.stop_care_proposed_reason_code, 'OTHER');
      v_eff_note := coalesce(v_note, v_cycle.stop_care_proposed_note);
      v_mark_dnc := (v_eff_reason = 'DISCIPLINARY_OR_INELIGIBLE');
      v_old_owner_id := v_cycle.assigned_app_user_id;

      update public.crm_care_cycles c
         set queue_state = 'CLOSED',
             stage = 'CLOSED_NO_CONVERT',
             archived_to_stop_care = true,
             previous_assigned_app_user_id = coalesce(v_old_owner_id, c.previous_assigned_app_user_id),
             assigned_app_user_id = null,
             assigned_person_id = null,
             assigned_at = null,
             assignment_origin = null,
             priority_reclaim_due_at = null,
             next_action_due_at = null,
             closed_at = v_now,
             close_reason_code = v_eff_reason,
             close_note = v_eff_note,
             stop_care_at = v_now,
             stop_care_by_app_user_id = p_app_user_id,
             stop_care_reason_code = v_eff_reason,
             stop_care_note = v_eff_note,
             stop_care_proposed_at = null,
             stop_care_proposed_by_app_user_id = null,
             stop_care_proposed_reason_code = null,
             stop_care_proposed_note = null,
             version = c.version + 1
       where c.care_cycle_id = v_cycle.care_cycle_id;

      -- Only permanently blacklist do_not_contact for DISCIPLINARY_OR_INELIGIBLE;
      -- temporary reasons preserve phone contacts for future re-care campaigns.
      if v_mark_dnc then
        update public.crm_contacts ct
           set do_not_contact = true,
               dnc_reason = pg_catalog.left(coalesce(v_eff_note, v_eff_reason), 500),
               dnc_marked_at = v_now,
               dnc_marked_by_app_user_id = p_app_user_id,
               version = ct.version + 1
         where ct.contact_id = v_cycle.contact_id;
      end if;

      insert into public.crm_assignment_events (
        care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
        actor_app_user_id, reason, metadata, created_at
      ) values (
        v_cycle.care_cycle_id,
        'MOVE_TO_STOP_CARE',
        v_old_owner_id,
        null,
        p_app_user_id,
        pg_catalog.left(coalesce(v_eff_note, v_eff_reason), 500),
        pg_catalog.jsonb_build_object(
          'reason_code', v_eff_reason,
          'note', v_eff_note,
          'do_not_contact', v_mark_dnc,
          'was_proposed', (v_cycle.stop_care_proposed_at is not null),
          'proposed_by_app_user_id', v_cycle.stop_care_proposed_by_app_user_id
        ),
        v_now
      );

      v_processed := array_append(v_processed, v_cycle.care_cycle_id);

    elsif v_action = 'REJECT_STOP_CARE_PROPOSAL' then
      if v_cycle.queue_state <> 'ASSIGNED'
         or v_cycle.archived_to_stop_care
         or v_cycle.stop_care_proposed_at is null then
        v_skipped := array_append(v_skipped, v_cycle.care_cycle_id);
        continue;
      end if;

      update public.crm_care_cycles c
         set stop_care_proposed_at = null,
             stop_care_proposed_by_app_user_id = null,
             stop_care_proposed_reason_code = null,
             stop_care_proposed_note = null,
             version = c.version + 1
       where c.care_cycle_id = v_cycle.care_cycle_id;

      insert into public.crm_assignment_events (
        care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
        actor_app_user_id, reason, metadata, created_at
      ) values (
        v_cycle.care_cycle_id,
        'REJECT_STOP_CARE_PROPOSAL',
        v_cycle.assigned_app_user_id,
        v_cycle.assigned_app_user_id,
        p_app_user_id,
        pg_catalog.left(coalesce(v_note, 'REJECT_STOP_CARE_PROPOSAL'), 500),
        pg_catalog.jsonb_build_object(
          'previous_reason_code', v_cycle.stop_care_proposed_reason_code,
          'proposed_by_app_user_id', v_cycle.stop_care_proposed_by_app_user_id
        ),
        v_now
      );

      v_processed := array_append(v_processed, v_cycle.care_cycle_id);

    else
      -- RESTORE_TO_POOL
      if not v_cycle.archived_to_stop_care then
        v_skipped := array_append(v_skipped, v_cycle.care_cycle_id);
        continue;
      end if;

      if exists (
        select 1
          from public.crm_care_cycles o
         where o.contact_id = v_cycle.contact_id
           and o.care_cycle_id <> v_cycle.care_cycle_id
           and o.queue_state in ('QUEUED', 'ASSIGNED')
      ) then
        v_skipped := array_append(v_skipped, v_cycle.care_cycle_id);
        continue;
      end if;

      update public.crm_care_cycles c
         set queue_state = 'QUEUED',
             stage = 'NEW',
             archived_to_stop_care = false,
             assigned_app_user_id = null,
             assigned_person_id = null,
             assigned_at = null,
             assignment_origin = null,
             priority_reclaim_due_at = null,
             closed_at = null,
             close_reason_code = null,
             close_note = null,
             stop_care_at = null,
             stop_care_by_app_user_id = null,
             stop_care_reason_code = null,
             stop_care_note = null,
             stop_care_proposed_at = null,
             stop_care_proposed_by_app_user_id = null,
             stop_care_proposed_reason_code = null,
             stop_care_proposed_note = null,
             version = c.version + 1
       where c.care_cycle_id = v_cycle.care_cycle_id;

      update public.crm_contacts ct
         set do_not_contact = false,
             dnc_reason = null,
             dnc_marked_at = null,
             dnc_marked_by_app_user_id = null,
             version = ct.version + 1
       where ct.contact_id = v_cycle.contact_id;

      insert into public.crm_assignment_events (
        care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
        actor_app_user_id, reason, metadata, created_at
      ) values (
        v_cycle.care_cycle_id,
        'RESTORE_FROM_STOP_CARE',
        null,
        null,
        p_app_user_id,
        pg_catalog.left(coalesce(v_note, 'RESTORE_TO_POOL'), 500),
        pg_catalog.jsonb_build_object(
          'previous_stop_care_reason_code', v_cycle.stop_care_reason_code
        ),
        v_now
      );

      v_processed := array_append(v_processed, v_cycle.care_cycle_id);
    end if;
  end loop;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'action', v_action,
      'processed_count', coalesce(pg_catalog.array_length(v_processed, 1), 0),
      'processed_cycle_ids', pg_catalog.to_jsonb(v_processed),
      'skipped_count', coalesce(pg_catalog.array_length(v_skipped, 1), 0),
      'skipped_cycle_ids', pg_catalog.to_jsonb(v_skipped)
    )
  );
end;
$function$;

revoke all on function public.crm_manage_stop_care_v1(
  uuid, uuid, text, uuid[], text, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_manage_stop_care_v1(
  uuid, uuid, text, uuid[], text, text, text
) to service_role;

-- One-time idempotent cleanup: un-blacklist non-disciplinary stop-care contacts that have an active phone
update public.crm_contacts ct
   set do_not_contact = false,
       dnc_reason = null,
       dnc_marked_at = null,
       dnc_marked_by_app_user_id = null,
       version = ct.version + 1
 where ct.do_not_contact = true
   and exists (
     select 1
       from public.crm_contact_phones cp
      where cp.contact_id = ct.contact_id
        and cp.active = true
   )
   and exists (
     select 1
       from public.crm_care_cycles c
      where c.contact_id = ct.contact_id
        and c.archived_to_stop_care = true
        and coalesce(c.stop_care_reason_code, '') <> 'DISCIPLINARY_OR_INELIGIBLE'
   )
   and not exists (
     select 1
       from public.crm_care_cycles c
      where c.contact_id = ct.contact_id
        and c.stop_care_reason_code = 'DISCIPLINARY_OR_INELIGIBLE'
   )
   and not exists (
     select 1
       from public.crm_contact_attempts a
       join public.crm_care_cycles c on c.care_cycle_id = a.care_cycle_id
      where c.contact_id = ct.contact_id
        and a.outcome_code = 'CONNECTED_DO_NOT_CONTACT'
   );

-- =============================================================================
-- SECTION 4: Surface previous_assigned_display_name in crm_list_care_cycles_v5
--            & crm_get_care_cycle_detail_v1 so next agents see handover context
-- =============================================================================

create or replace function public.crm_list_care_cycles_v5(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_queue_state text default null,
  p_stage text default null,
  p_source_channel text default null,
  p_assigned_app_user_id uuid default null,
  p_target_project_id text default null,
  p_target_industrial_park_id uuid default null,
  p_campaign_id uuid default null,
  p_search text default null,
  p_only_overdue boolean default false,
  p_only_new_inbound boolean default false,
  p_only_reapplied_dnc boolean default false,
  p_page integer default 1,
  p_page_size integer default 20,
  p_tag_ids uuid[] default null,
  p_schedule_filter text default null,
  p_pool_bucket text default 'ALL',
  p_pool_view text default null,
  p_offboarding_origin_kind text default null,
  p_min_off_days integer default null,
  p_only_with_phone boolean default null,
  p_only_stop_care_proposed boolean default false,
  p_stop_care_reason_code text default null,
  p_source_branch_id uuid default null,
  p_source_channel_account_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_can_manage boolean;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today_vn date := (v_now at time zone 'Asia/Ho_Chi_Minh')::date;
  v_auth_date date := public.direct_entry_authorization_date();
  v_queue_state text := nullif(pg_catalog.upper(pg_catalog.btrim(p_queue_state)), '');
  v_stage text := nullif(pg_catalog.upper(pg_catalog.btrim(p_stage)), '');
  v_source_channel text := nullif(pg_catalog.upper(pg_catalog.btrim(p_source_channel)), '');
  v_project_id text := nullif(pg_catalog.btrim(p_target_project_id), '');
  v_schedule_filter text := nullif(pg_catalog.upper(pg_catalog.btrim(p_schedule_filter)), '');
  v_pool_bucket text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_pool_bucket, 'ALL')));
  v_pool_view text := nullif(pg_catalog.upper(pg_catalog.btrim(p_pool_view)), '');
  v_offboarding_origin_kind text := nullif(pg_catalog.upper(pg_catalog.btrim(p_offboarding_origin_kind)), '');
  v_stop_care_reason_code text := nullif(pg_catalog.upper(pg_catalog.btrim(p_stop_care_reason_code)), '');
  v_only_with_phone boolean := coalesce(p_only_with_phone, false);
  v_only_stop_care_proposed boolean := coalesce(p_only_stop_care_proposed, false);
  v_tag_ids uuid[] := coalesce(
    array(select distinct x from unnest(coalesce(p_tag_ids, array[]::uuid[])) as x where x is not null),
    array[]::uuid[]
  );
  v_has_tag_filter boolean := coalesce(pg_catalog.array_length(v_tag_ids, 1), 0) > 0;
  v_search_folded text := nullif(public.crm__internal_fold_vietnamese(p_search), '');
  v_search_digits text := nullif(pg_catalog.regexp_replace(coalesce(p_search, ''), '[^0-9]+', '', 'g'), '');
  v_page integer := coalesce(p_page, 1);
  v_page_size integer := coalesce(p_page_size, 20);
  v_offset bigint;
  v_total_count integer := 0;
  v_total_pages integer := 0;
  v_items jsonb := '[]'::jsonb;
  v_pool_counts jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  if v_queue_state is not null and v_queue_state not in ('QUEUED', 'ASSIGNED', 'CLOSED', 'OPEN') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_stage is not null and v_stage not in ('NEW', 'CONTACTING', 'INTERVIEW_SCHEDULED', 'PENDING_INTAKE', 'CONVERTED', 'CLOSED_NO_CONVERT') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_source_channel is not null and v_source_channel not in ('MANUAL', 'WEB_PORTAL', 'ZALO_OA', 'FACEBOOK', 'OFFBOARDING', 'OTHER') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_schedule_filter is not null and v_schedule_filter not in ('OVERDUE', 'TODAY', 'TOMORROW', 'NEXT_7_DAYS', 'SCHEDULED', 'UNSCHEDULED', 'UNWORKED') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_pool_bucket not in ('GENERAL', 'VENDOR_OFFBOARDING', 'ALL') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_pool_view is not null and v_pool_view not in ('COMMON_POOL', 'ASSIGNED', 'STOP_CARE', 'MINE') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_offboarding_origin_kind is not null and v_offboarding_origin_kind not in ('HRP_DIRECT', 'HRP_CTV', 'VENDOR') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_min_off_days is not null and p_min_off_days not between 0 and 3650 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_stop_care_reason_code is not null and v_stop_care_reason_code not in (
    'UNREACHABLE_OR_WRONG_NUMBER',
    'NO_LONGER_INTERESTED',
    'HAS_STABLE_JOB',
    'DISCIPLINARY_OR_INELIGIBLE',
    'OTHER'
  ) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_page < 1 or v_page_size not between 1 and 100 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if not v_can_manage then
    if v_pool_bucket = 'VENDOR_OFFBOARDING'
       or v_pool_view in ('COMMON_POOL', 'STOP_CARE')
       or v_offboarding_origin_kind = 'VENDOR'
       or (p_assigned_app_user_id is not null and p_assigned_app_user_id is distinct from p_app_user_id) then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
  end if;

  v_offset := (v_page::bigint - 1) * v_page_size::bigint;

  if v_can_manage then
    select pg_catalog.jsonb_build_object(
      'common_pool_queued', pg_catalog.count(*) filter (where c.queue_state = 'QUEUED' and not c.archived_to_stop_care)::integer,
      'general_queued', pg_catalog.count(*) filter (where c.queue_state = 'QUEUED' and not c.archived_to_stop_care and c.offboarding_origin_kind is distinct from 'VENDOR')::integer,
      'vendor_offboarding_queued', pg_catalog.count(*) filter (where c.queue_state = 'QUEUED' and not c.archived_to_stop_care and c.offboarding_origin_kind = 'VENDOR')::integer,
      'assigned_active', pg_catalog.count(*) filter (where c.queue_state = 'ASSIGNED' and not c.archived_to_stop_care)::integer,
      'stop_care_proposed_count', pg_catalog.count(*) filter (where c.queue_state = 'ASSIGNED' and not c.archived_to_stop_care and c.stop_care_proposed_at is not null)::integer,
      'stop_care_archived', pg_catalog.count(*) filter (where c.archived_to_stop_care = true)::integer
    )
      into v_pool_counts
      from public.crm_care_cycles c;
  else
    v_pool_counts := pg_catalog.jsonb_build_object(
      'common_pool_queued', 0,
      'general_queued', 0,
      'vendor_offboarding_queued', 0,
      'assigned_active', 0,
      'stop_care_proposed_count', 0,
      'stop_care_archived', 0
    );
  end if;

  with filtered as (
    select
      c.care_cycle_id,
      c.contact_id,
      c.queue_state,
      c.stage,
      c.assigned_app_user_id,
      c.assigned_person_id,
      c.assigned_at,
      c.assignment_origin,
      c.priority_reclaim_due_at,
      c.previous_assigned_app_user_id,
      c.last_reclaim_reason,
      c.reclaimed_to_pool_count,
      c.offboarding_origin_kind,
      c.offboarding_partner_name,
      c.offboarding_last_project_id,
      c.offboarding_last_off_date,
      c.offboarding_leave_reason,
      c.stop_care_proposed_at,
      c.stop_care_proposed_by_app_user_id,
      c.stop_care_proposed_reason_code,
      c.stop_care_proposed_note,
      c.archived_to_stop_care,
      c.stop_care_at,
      c.stop_care_by_app_user_id,
      c.stop_care_reason_code,
      c.stop_care_note,
      c.first_attempt_at,
      c.last_attempt_at,
      c.last_meaningful_touch_at,
      c.last_outcome_code,
      c.next_action_due_at,
      c.latest_source_channel,
      c.latest_source_at,
      c.source_channel_account_id,
      c.source_branch_id,
      c.source_external_account_id,
      c.source_external_account_name,
      c.latest_entry_type,
      c.latest_ad_id,
      c.latest_ad_name,
      c.latest_fb_campaign_name,
      c.target_project_id,
      c.target_industrial_park_id,
      c.target_brief_id,
      c.has_new_inbound_touch,
      c.reapplied_after_dnc,
      c.close_reason_code,
      c.closed_at,
      c.version,
      c.created_at,
      ct.full_name,
      ct.do_not_contact,
      ct.worker_id,
      wp.worker_code,
      sca.display_name as channel_account_name,
      sbr.branch_code as source_branch_code,
      sbr.display_name as source_branch_name
    from public.crm_care_cycles c
    join public.crm_contacts ct
      on ct.contact_id = c.contact_id
    left join public.worker_profiles wp
      on wp.worker_id = ct.worker_id
    left join public.crm_channel_accounts sca
      on sca.channel_account_id = c.source_channel_account_id
    left join public.attendance_branches sbr
      on sbr.branch_id = c.source_branch_id
    where (
            v_can_manage
            or (c.assigned_app_user_id = p_app_user_id and not c.archived_to_stop_care)
          )
      and (
        (v_pool_view = 'COMMON_POOL' and c.queue_state = 'QUEUED' and not c.archived_to_stop_care)
        or (v_pool_view = 'ASSIGNED' and c.queue_state = 'ASSIGNED' and not c.archived_to_stop_care)
        or (v_pool_view = 'STOP_CARE' and c.archived_to_stop_care = true)
        or (v_pool_view = 'MINE' and c.assigned_app_user_id = p_app_user_id and not c.archived_to_stop_care)
        or (v_pool_view is null and not c.archived_to_stop_care)
      )
      and (
        v_pool_bucket = 'ALL'
        or (v_pool_bucket = 'VENDOR_OFFBOARDING' and c.offboarding_origin_kind = 'VENDOR')
        or (v_pool_bucket = 'GENERAL' and (c.queue_state <> 'QUEUED' or c.offboarding_origin_kind is distinct from 'VENDOR'))
      )
      and (
        v_queue_state is null
        or (v_queue_state = 'OPEN' and c.queue_state in ('QUEUED', 'ASSIGNED'))
        or (v_queue_state <> 'OPEN' and c.queue_state = v_queue_state)
      )
      and (v_stage is null or c.stage = v_stage)
      and (v_source_channel is null or c.latest_source_channel = v_source_channel)
      and (p_source_branch_id is null or c.source_branch_id = p_source_branch_id)
      and (p_source_channel_account_id is null or c.source_channel_account_id = p_source_channel_account_id)
      and (v_offboarding_origin_kind is null or c.offboarding_origin_kind = v_offboarding_origin_kind)
      and (p_assigned_app_user_id is null or c.assigned_app_user_id = p_assigned_app_user_id)
      and (
        v_project_id is null
        or c.target_project_id = v_project_id
        or c.offboarding_last_project_id = v_project_id
      )
      and (
        p_target_industrial_park_id is null
        or c.target_industrial_park_id = p_target_industrial_park_id
        or ct.desired_industrial_park_id = p_target_industrial_park_id
        or (
          c.target_project_id is not null
          and exists (
            select 1
              from public.recruitment_project_briefs b
             where b.project_id = c.target_project_id
               and b.industrial_park_id = p_target_industrial_park_id
          )
        )
        or (
          c.offboarding_last_project_id is not null
          and exists (
            select 1
              from public.recruitment_project_briefs b
             where b.project_id = c.offboarding_last_project_id
               and b.industrial_park_id = p_target_industrial_park_id
          )
        )
      )
      and (
        p_min_off_days is null
        or (
          c.offboarding_last_off_date is not null
          and c.offboarding_last_off_date <= v_auth_date - p_min_off_days
        )
      )
      and (
        not v_only_with_phone
        or exists (
          select 1
            from public.crm_contact_phones cp
           where cp.contact_id = c.contact_id
             and cp.active = true
        )
      )
      and (not v_only_stop_care_proposed or c.stop_care_proposed_at is not null)
      and (
        v_stop_care_reason_code is null
        or c.stop_care_reason_code = v_stop_care_reason_code
        or c.stop_care_proposed_reason_code = v_stop_care_reason_code
      )
      and (
        p_campaign_id is null
        or exists (
          select 1 from public.crm_lead_sources ls
           where ls.care_cycle_id = c.care_cycle_id
             and ls.campaign_id = p_campaign_id
        )
      )
      and (
        not coalesce(p_only_overdue, false)
        or (
          c.queue_state = 'ASSIGNED'
          and c.stage <> 'PENDING_INTAKE'
          and c.next_action_due_at is not null
          and c.next_action_due_at < v_now
        )
      )
      and (not coalesce(p_only_new_inbound, false) or c.has_new_inbound_touch = true)
      and (not coalesce(p_only_reapplied_dnc, false) or c.reapplied_after_dnc = true)
      and (
        not v_has_tag_filter
        or exists (
          select 1
            from public.crm_care_cycle_tags cct
           where cct.care_cycle_id = c.care_cycle_id
             and cct.tag_id = any(v_tag_ids)
        )
      )
      and (
        v_schedule_filter is null
        or (
          v_schedule_filter = 'OVERDUE'
          and c.queue_state = 'ASSIGNED'
          and c.stage <> 'PENDING_INTAKE'
          and c.next_action_due_at is not null
          and c.next_action_due_at < v_now
        )
        or (
          v_schedule_filter = 'TODAY'
          and c.queue_state <> 'CLOSED'
          and (
            (c.next_action_due_at at time zone 'Asia/Ho_Chi_Minh')::date = v_today_vn
            or exists (
              select 1 from public.crm_appointments a
               where a.care_cycle_id = c.care_cycle_id
                 and a.status = 'SCHEDULED'
                 and a.scheduled_date_vn = v_today_vn
            )
          )
        )
        or (
          v_schedule_filter = 'TOMORROW'
          and c.queue_state <> 'CLOSED'
          and (
            (c.next_action_due_at at time zone 'Asia/Ho_Chi_Minh')::date = v_today_vn + 1
            or exists (
              select 1 from public.crm_appointments a
               where a.care_cycle_id = c.care_cycle_id
                 and a.status = 'SCHEDULED'
                 and a.scheduled_date_vn = v_today_vn + 1
            )
          )
        )
        or (
          v_schedule_filter = 'NEXT_7_DAYS'
          and c.queue_state <> 'CLOSED'
          and (
            (c.next_action_due_at at time zone 'Asia/Ho_Chi_Minh')::date between v_today_vn and v_today_vn + 7
            or exists (
              select 1 from public.crm_appointments a
               where a.care_cycle_id = c.care_cycle_id
                 and a.status = 'SCHEDULED'
                 and a.scheduled_date_vn between v_today_vn and v_today_vn + 7
            )
          )
        )
        or (
          v_schedule_filter = 'SCHEDULED'
          and c.queue_state <> 'CLOSED'
          and (
            c.next_action_due_at is not null
            or exists (
              select 1 from public.crm_appointments a
               where a.care_cycle_id = c.care_cycle_id
                 and a.status = 'SCHEDULED'
            )
          )
        )
        or (
          v_schedule_filter = 'UNSCHEDULED'
          and c.queue_state <> 'CLOSED'
          and c.next_action_due_at is null
          and not exists (
            select 1 from public.crm_appointments a
             where a.care_cycle_id = c.care_cycle_id
               and a.status = 'SCHEDULED'
          )
        )
        or (
          v_schedule_filter = 'UNWORKED'
          and c.queue_state <> 'CLOSED'
          and c.first_attempt_at is null
        )
      )
      and (
        v_search_folded is null
        or ct.full_name_folded like '%' || v_search_folded || '%'
        or (
          wp.worker_code is not null
          and pg_catalog.lower(wp.worker_code) like '%' || v_search_folded || '%'
        )
        or (
          c.offboarding_leave_reason is not null
          and public.crm__internal_fold_vietnamese(c.offboarding_leave_reason) like '%' || v_search_folded || '%'
        )
        or (
          coalesce(sca.display_name, c.source_external_account_name) is not null
          and public.crm__internal_fold_vietnamese(coalesce(sca.display_name, c.source_external_account_name)) like '%' || v_search_folded || '%'
        )
        or (
          sbr.display_name is not null
          and public.crm__internal_fold_vietnamese(sbr.display_name) like '%' || v_search_folded || '%'
        )
        or (
          c.latest_ad_name is not null
          and public.crm__internal_fold_vietnamese(c.latest_ad_name) like '%' || v_search_folded || '%'
        )
        or (
          v_can_manage
          and (
            (
              c.offboarding_partner_name is not null
              and public.crm__internal_fold_vietnamese(c.offboarding_partner_name) like '%' || v_search_folded || '%'
            )
            or exists (
              select 1
                from public.crm_lead_sources ls
               where ls.care_cycle_id = c.care_cycle_id
                 and ls.source_channel = 'OFFBOARDING'
                 and public.crm__internal_fold_vietnamese(
                   coalesce(ls.raw_context->>'vendor_name', ls.raw_context->>'collaborator_name', '')
                 ) like '%' || v_search_folded || '%'
            )
          )
        )
        or (
          v_search_digits is not null
          and exists (
            select 1
              from public.crm_contact_phones cp
             where cp.contact_id = ct.contact_id
               and cp.active = true
               and (
                 case
                   when c.queue_state = 'QUEUED' and not v_can_manage then
                     pg_catalog.char_length(v_search_digits) = 4
                     and pg_catalog.right(cp.phone_normalized, 4) = v_search_digits
                   else
                     pg_catalog.char_length(v_search_digits) >= 3
                     and cp.phone_normalized like '%' || v_search_digits || '%'
                 end
               )
          )
        )
      )
  )
  select
    (select pg_catalog.count(*)::integer from filtered),
    coalesce((
      select pg_catalog.jsonb_agg(sub.item order by sub.ord)
        from (
          select
            row_number() over (
              order by
                case when v_pool_view = 'STOP_CARE' then f.stop_care_at else null end desc nulls last,
                case when v_only_stop_care_proposed then f.stop_care_proposed_at else null end desc nulls last,
                f.has_new_inbound_touch desc,
                f.reapplied_after_dnc desc,
                f.next_action_due_at asc nulls last,
                f.latest_source_at desc nulls last,
                f.created_at desc,
                f.care_cycle_id desc
            ) as ord,
            pg_catalog.jsonb_build_object(
              'care_cycle_id', f.care_cycle_id,
              'contact_id', f.contact_id,
              'full_name', f.full_name,
              'primary_phone', (
                select case
                  when not v_can_manage and f.queue_state = 'QUEUED'
                    then public.crm__internal_mask_phone(cp.phone_normalized)
                  else cp.phone_normalized
                end
                  from public.crm_contact_phones cp
                 where cp.contact_id = f.contact_id and cp.active = true
                 order by cp.is_primary desc, cp.created_at asc
                 limit 1
              ),
              'phone_masked', (not v_can_manage and f.queue_state = 'QUEUED'),
              'do_not_contact', f.do_not_contact,
              'worker_id', f.worker_id,
              'worker_code', f.worker_code,
              'queue_state', f.queue_state,
              'stage', f.stage,
              'assigned_app_user_id', f.assigned_app_user_id,
              'assigned_display_name', public.crm__internal_resolve_user_display_name(f.assigned_app_user_id),
              'assigned_person_id', f.assigned_person_id,
              'assigned_at', public.crm__internal_iso_utc(f.assigned_at),
              'assignment_origin', f.assignment_origin,
              'priority_reclaim_due_at', public.crm__internal_iso_utc(f.priority_reclaim_due_at),
              'previous_assigned_app_user_id', f.previous_assigned_app_user_id,
              'last_reclaim_reason', f.last_reclaim_reason,
              'reclaimed_to_pool_count', f.reclaimed_to_pool_count,
              'offboarding_origin_kind', case
                when not v_can_manage and f.offboarding_origin_kind = 'VENDOR' then null
                else f.offboarding_origin_kind
              end,
              'offboarding_partner_name', case
                when not v_can_manage and f.offboarding_origin_kind = 'VENDOR' then null
                else coalesce(
                  f.offboarding_partner_name,
                  (
                    select case
                      when not v_can_manage then ls.raw_context->>'collaborator_name'
                      else coalesce(ls.raw_context->>'vendor_name', ls.raw_context->>'collaborator_name')
                    end
                      from public.crm_lead_sources ls
                     where ls.care_cycle_id = f.care_cycle_id
                       and ls.source_channel = 'OFFBOARDING'
                     order by ls.captured_at desc, ls.lead_source_id desc
                     limit 1
                  )
                )
              end,
              'offboarding_last_project_id', f.offboarding_last_project_id,
              'offboarding_last_project_name', off_prj.display_name,
              'offboarding_last_off_date', f.offboarding_last_off_date,
              'days_since_off', case
                when f.offboarding_last_off_date is not null
                  then (v_auth_date - f.offboarding_last_off_date)::integer
                else null
              end,
              'offboarding_leave_reason', f.offboarding_leave_reason,
              'stop_care_proposed_at', public.crm__internal_iso_utc(f.stop_care_proposed_at),
              'stop_care_proposed_by_app_user_id', f.stop_care_proposed_by_app_user_id,
              'stop_care_proposed_by_display_name', public.crm__internal_resolve_user_display_name(f.stop_care_proposed_by_app_user_id),
              'stop_care_proposed_reason_code', f.stop_care_proposed_reason_code,
              'stop_care_proposed_note', f.stop_care_proposed_note,
              'archived_to_stop_care', f.archived_to_stop_care,
              'stop_care_at', public.crm__internal_iso_utc(f.stop_care_at),
              'stop_care_by_app_user_id', f.stop_care_by_app_user_id,
              'stop_care_by_display_name', public.crm__internal_resolve_user_display_name(f.stop_care_by_app_user_id),
              'stop_care_reason_code', f.stop_care_reason_code,
              'stop_care_note', f.stop_care_note
            ) || pg_catalog.jsonb_build_object(
              'previous_assigned_display_name', public.crm__internal_resolve_user_display_name(f.previous_assigned_app_user_id),
              'first_attempt_at', public.crm__internal_iso_utc(f.first_attempt_at),
              'last_attempt_at', public.crm__internal_iso_utc(f.last_attempt_at),
              'last_meaningful_touch_at', public.crm__internal_iso_utc(f.last_meaningful_touch_at),
              'last_outcome_code', f.last_outcome_code,
              'next_action_due_at', public.crm__internal_iso_utc(f.next_action_due_at),
              'latest_appointment_kind', case
                when not v_can_manage and f.queue_state = 'QUEUED' then null
                else la.appointment_kind
              end,
              'latest_appointment_status', case
                when not v_can_manage and f.queue_state = 'QUEUED' then null
                else la.status
              end,
              'latest_appointment_at', case
                when not v_can_manage and f.queue_state = 'QUEUED' then null
                else public.crm__internal_iso_utc(la.scheduled_at)
              end,
              'latest_source_channel', f.latest_source_channel,
              'latest_source_at', public.crm__internal_iso_utc(f.latest_source_at),
              'source_channel_account_id', f.source_channel_account_id,
              'source_channel_name', coalesce(f.channel_account_name, f.source_external_account_name),
              'source_external_account_id', f.source_external_account_id,
              'source_branch_id', f.source_branch_id,
              'source_branch_code', f.source_branch_code,
              'source_branch_name', f.source_branch_name,
              'latest_entry_type', f.latest_entry_type,
              'latest_ad_id', f.latest_ad_id,
              'latest_ad_name', f.latest_ad_name,
              'latest_fb_campaign_name', f.latest_fb_campaign_name,
              'unconfigured_facebook_page', (f.source_channel_account_id is null and f.source_external_account_id is not null),
              'target_project_id', f.target_project_id,
              'target_project_name', prj.display_name,
              'target_industrial_park_id', f.target_industrial_park_id,
              'target_industrial_park_name', ip.display_name,
              'target_brief_id', f.target_brief_id,
              'has_new_inbound_touch', f.has_new_inbound_touch,
              'reapplied_after_dnc', f.reapplied_after_dnc,
              'close_reason_code', f.close_reason_code,
              'closed_at', public.crm__internal_iso_utc(f.closed_at),
              'version', f.version,
              'created_at', public.crm__internal_iso_utc(f.created_at),
              'intake_status', case
                when not v_can_manage and f.queue_state = 'QUEUED' then null
                else public.crm__internal_build_cycle_intake_status(f.care_cycle_id)
              end,
              'tags', coalesce((
                select pg_catalog.jsonb_agg(
                  pg_catalog.jsonb_build_object(
                    'tag_id', t.tag_id,
                    'code', t.code,
                    'label', t.label,
                    'color_key', t.color_key,
                    'stage_hint', t.stage_hint
                  )
                  order by t.sort_order asc, t.label asc, t.tag_id asc
                )
                  from public.crm_care_cycle_tags cct
                  join public.crm_tags t on t.tag_id = cct.tag_id
                 where cct.care_cycle_id = f.care_cycle_id
              ), '[]'::jsonb)
            ) as item
          from filtered f
          left join lateral (
            select
              a.appointment_kind,
              a.status,
              a.scheduled_at
              from public.crm_appointments a
             where a.care_cycle_id = f.care_cycle_id
             order by
               (a.status = 'SCHEDULED') desc,
               a.scheduled_at desc,
               a.updated_at desc,
               a.appointment_id desc
             limit 1
          ) la on true
          left join public.direct_entry_projects prj on prj.project_id = f.target_project_id
          left join public.direct_entry_projects off_prj on off_prj.project_id = f.offboarding_last_project_id
          left join public.industrial_parks ip on ip.industrial_park_id = f.target_industrial_park_id
          order by
            case when v_pool_view = 'STOP_CARE' then f.stop_care_at else null end desc nulls last,
            case when v_only_stop_care_proposed then f.stop_care_proposed_at else null end desc nulls last,
            f.has_new_inbound_touch desc,
            f.reapplied_after_dnc desc,
            f.next_action_due_at asc nulls last,
            f.latest_source_at desc nulls last,
            f.created_at desc,
            f.care_cycle_id desc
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
    'pool_counts', v_pool_counts,
    'pagination', pg_catalog.jsonb_build_object(
      'page', v_page,
      'page_size', v_page_size,
      'total_count', v_total_count,
      'total_pages', v_total_pages
    )
  );
end;
$function$;

revoke all on function public.crm_list_care_cycles_v5(
  uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer, uuid[], text, text, text, text, integer, boolean, boolean, text, uuid, uuid
) from public, anon, authenticated, service_role;
grant execute on function public.crm_list_care_cycles_v5(
  uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer, uuid[], text, text, text, text, integer, boolean, boolean, text, uuid, uuid
) to service_role;

create or replace function public.crm_get_care_cycle_detail_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_care_cycle_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_can_manage boolean;
  v_auth_date date := public.direct_entry_authorization_date();
  v_mask_phone boolean;
  v_redact_vendor boolean;
  v_cycle public.crm_care_cycles%rowtype;
  v_contact public.crm_contacts%rowtype;
  v_tags jsonb := '[]'::jsonb;
  v_offboarding_partner_name text;
  v_linked_worker_profile jsonb := null;
  v_intake_status jsonb := null;
  v_root_worker_id uuid := null;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  if p_care_cycle_id is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  select c.*
    into v_cycle
    from public.crm_care_cycles c
   where c.care_cycle_id = p_care_cycle_id;

  if not found then
    raise exception 'CARE_CYCLE_NOT_FOUND' using errcode = 'P0002';
  end if;

  if not v_can_manage
     and (
       v_cycle.assigned_app_user_id is distinct from p_app_user_id
       or coalesce(v_cycle.archived_to_stop_care, false)
     ) then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  v_mask_phone := (not v_can_manage and v_cycle.queue_state = 'QUEUED');
  v_redact_vendor := (not v_can_manage and coalesce(v_cycle.offboarding_origin_kind = 'VENDOR', false));

  select ct.*
    into v_contact
    from public.crm_contacts ct
   where ct.contact_id = v_cycle.contact_id;

  if not v_mask_phone
     and not public.crm__internal_is_bod_viewer_only(p_app_user_id) then
    v_intake_status := public.crm__internal_build_cycle_intake_status(v_cycle.care_cycle_id);
  end if;

  if not v_mask_phone
     and not public.crm__internal_is_bod_viewer_only(p_app_user_id)
     and v_contact.worker_id is not null then
    v_root_worker_id := coalesce(public.crm__internal_resolve_root_worker_id(v_contact.worker_id), v_contact.worker_id);
    select pg_catalog.jsonb_build_object(
      'worker_id', wp.worker_id,
      'worker_code', wp.worker_code,
      'has_cccd_12', coalesce(wp.national_id_kind = 'CCCD_12' and wp.national_id_normalized ~ '^[0-9]{12}$', false),
      'national_id_12', case
        when coalesce(wp.national_id_kind = 'CCCD_12' and wp.national_id_normalized ~ '^[0-9]{12}$', false)
          then wp.national_id_normalized
        else null
      end,
      'display_name', wp.display_name,
      'date_of_birth', wp.date_of_birth,
      'gender', wp.gender,
      'address', wp.address
    )
      into v_linked_worker_profile
      from public.worker_profiles wp
     where wp.worker_id = v_root_worker_id;
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'tag_id', t.tag_id,
        'code', t.code,
        'label', t.label,
        'color_key', t.color_key,
        'stage_hint', t.stage_hint
      )
      order by t.sort_order asc, t.label asc, t.tag_id asc
    ),
    '[]'::jsonb
  )
    into v_tags
    from public.crm_care_cycle_tags cct
    join public.crm_tags t on t.tag_id = cct.tag_id
   where cct.care_cycle_id = v_cycle.care_cycle_id;

  if v_redact_vendor then
    v_offboarding_partner_name := null;
  else
    select coalesce(
      case
        when not v_can_manage and v_cycle.offboarding_origin_kind = 'VENDOR' then null
        else v_cycle.offboarding_partner_name
      end,
      (
        select case
          when not v_can_manage then ls.raw_context->>'collaborator_name'
          else coalesce(ls.raw_context->>'vendor_name', ls.raw_context->>'collaborator_name')
        end
          from public.crm_lead_sources ls
         where ls.care_cycle_id = v_cycle.care_cycle_id
           and ls.source_channel = 'OFFBOARDING'
         order by ls.captured_at desc, ls.lead_source_id desc
         limit 1
      )
    ) into v_offboarding_partner_name;
  end if;

  return pg_catalog.jsonb_build_object(
    'cycle', pg_catalog.jsonb_build_object(
      'care_cycle_id', v_cycle.care_cycle_id,
      'contact_id', v_cycle.contact_id,
      'queue_state', v_cycle.queue_state,
      'stage', v_cycle.stage,
      'phone_masked', v_mask_phone,
      'tags', v_tags,
      'assigned_app_user_id', v_cycle.assigned_app_user_id,
      'assigned_display_name', public.crm__internal_resolve_user_display_name(v_cycle.assigned_app_user_id),
      'assigned_person_id', v_cycle.assigned_person_id,
      'assigned_at', public.crm__internal_iso_utc(v_cycle.assigned_at),
      'assignment_origin', v_cycle.assignment_origin,
      'priority_reclaim_due_at', public.crm__internal_iso_utc(v_cycle.priority_reclaim_due_at),
      'previous_assigned_app_user_id', v_cycle.previous_assigned_app_user_id,
      'last_reclaim_reason', v_cycle.last_reclaim_reason,
      'reclaimed_to_pool_count', v_cycle.reclaimed_to_pool_count,
      'offboarding_origin_kind', case
        when v_redact_vendor then null
        else v_cycle.offboarding_origin_kind
      end,
      'offboarding_partner_name', case
        when v_redact_vendor then null
        else v_offboarding_partner_name
      end,
      'offboarding_last_project_id', v_cycle.offboarding_last_project_id,
      'offboarding_last_project_name', (
        select prj.display_name from public.direct_entry_projects prj where prj.project_id = v_cycle.offboarding_last_project_id
      ),
      'offboarding_last_off_date', v_cycle.offboarding_last_off_date,
      'days_since_off', case
        when v_cycle.offboarding_last_off_date is not null
          then (v_auth_date - v_cycle.offboarding_last_off_date)::integer
        else null
      end,
      'offboarding_leave_reason', v_cycle.offboarding_leave_reason,
      'stop_care_proposed_at', public.crm__internal_iso_utc(v_cycle.stop_care_proposed_at),
      'stop_care_proposed_by_app_user_id', v_cycle.stop_care_proposed_by_app_user_id,
      'stop_care_proposed_by_display_name', public.crm__internal_resolve_user_display_name(v_cycle.stop_care_proposed_by_app_user_id),
      'stop_care_proposed_reason_code', v_cycle.stop_care_proposed_reason_code,
      'stop_care_proposed_note', v_cycle.stop_care_proposed_note,
      'archived_to_stop_care', v_cycle.archived_to_stop_care,
      'stop_care_at', public.crm__internal_iso_utc(v_cycle.stop_care_at),
      'stop_care_by_app_user_id', v_cycle.stop_care_by_app_user_id,
      'stop_care_by_display_name', public.crm__internal_resolve_user_display_name(v_cycle.stop_care_by_app_user_id),
      'stop_care_reason_code', v_cycle.stop_care_reason_code,
      'stop_care_note', v_cycle.stop_care_note
    ) || pg_catalog.jsonb_build_object(
      'previous_assigned_display_name', public.crm__internal_resolve_user_display_name(v_cycle.previous_assigned_app_user_id),
      'first_attempt_at', public.crm__internal_iso_utc(v_cycle.first_attempt_at),
      'last_attempt_at', public.crm__internal_iso_utc(v_cycle.last_attempt_at),
      'last_meaningful_touch_at', public.crm__internal_iso_utc(v_cycle.last_meaningful_touch_at),
      'last_outcome_code', v_cycle.last_outcome_code,
      'next_action_due_at', public.crm__internal_iso_utc(v_cycle.next_action_due_at),
      'latest_source_channel', v_cycle.latest_source_channel,
      'latest_source_at', public.crm__internal_iso_utc(v_cycle.latest_source_at),
      'target_project_id', v_cycle.target_project_id,
      'target_project_name', (
        select prj.display_name from public.direct_entry_projects prj where prj.project_id = v_cycle.target_project_id
      ),
      'target_industrial_park_id', v_cycle.target_industrial_park_id,
      'target_industrial_park_name', (
        select ip.display_name from public.industrial_parks ip where ip.industrial_park_id = v_cycle.target_industrial_park_id
      ),
      'target_brief_id', v_cycle.target_brief_id,
      'has_new_inbound_touch', v_cycle.has_new_inbound_touch,
      'reapplied_after_dnc', v_cycle.reapplied_after_dnc,
      'close_reason_code', v_cycle.close_reason_code,
      'close_note', v_cycle.close_note,
      'closed_at', public.crm__internal_iso_utc(v_cycle.closed_at),
      'version', v_cycle.version,
      'created_at', public.crm__internal_iso_utc(v_cycle.created_at),
      'updated_at', public.crm__internal_iso_utc(v_cycle.updated_at)
    ),
    'protection_expires_at', public.crm__internal_iso_utc(
      public.crm__internal_cycle_protection_expires_at(v_cycle.care_cycle_id)
    ),
    'contact', pg_catalog.jsonb_build_object(
      'contact_id', v_contact.contact_id,
      'full_name', v_contact.full_name,
      'birth_year', v_contact.birth_year,
      'gender', v_contact.gender,
      'desired_province_id', v_contact.desired_province_id,
      'desired_industrial_park_id', v_contact.desired_industrial_park_id,
      'desired_project_id', v_contact.desired_project_id,
      'area_text', v_contact.area_text,
      'demand_note', v_contact.demand_note,
      'do_not_contact', v_contact.do_not_contact,
      'dnc_reason', v_contact.dnc_reason,
      'dnc_marked_at', public.crm__internal_iso_utc(v_contact.dnc_marked_at),
      'worker_id', v_contact.worker_id,
      'worker_code', (select wp.worker_code from public.worker_profiles wp where wp.worker_id = coalesce(v_root_worker_id, v_contact.worker_id)),
      'version', v_contact.version
    ),
    'linked_worker_profile', v_linked_worker_profile,
    'intake_status', v_intake_status,
    'phones', coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'contact_phone_id', cp.contact_phone_id,
          'phone_normalized', case
            when v_mask_phone then public.crm__internal_mask_phone(cp.phone_normalized)
            else cp.phone_normalized
          end,
          'is_primary', cp.is_primary,
          'is_shared_phone', cp.is_shared_phone,
          'active', cp.active
        )
        order by cp.is_primary desc, cp.created_at asc
      )
        from public.crm_contact_phones cp
       where cp.contact_id = v_contact.contact_id
         and cp.active = true
    ), '[]'::jsonb),
    'lead_sources', coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'lead_source_id', ls.lead_source_id,
          'source_channel', ls.source_channel,
          'campaign_id', ls.campaign_id,
          'campaign_code', cm.code,
          'campaign_name', cm.name,
          'brief_id', ls.brief_id,
          'application_id', ls.application_id,
          'offboarding_entry_id', ls.offboarding_entry_id,
          'external_ref', ls.external_ref,
          'raw_context', case
            when not v_can_manage and (
              v_redact_vendor
              or ls.raw_context->>'offboarding_origin_kind' = 'VENDOR'
              or ls.raw_context->>'provider_type' = 'vendor'
              or ls.raw_context ? 'vendor_id'
              or ls.raw_context ? 'vendor_name'
              or ls.raw_context ? 'vendor_code'
              or ls.raw_context ? 'vendor_display_name'
              or ls.raw_context ? 'offboarding_partner_name'
            ) then
              (
                case
                  when v_mask_phone then public.crm__internal_scrub_phone_context(ls.raw_context)
                  else ls.raw_context
                end
              ) - array[
                'vendor_id',
                'vendor_name',
                'vendor_code',
                'vendor_display_name',
                'provider_type',
                'offboarding_origin_kind',
                'offboarding_partner_name'
              ]
            when v_mask_phone then public.crm__internal_scrub_phone_context(ls.raw_context)
            else ls.raw_context
          end,
          'captured_at', public.crm__internal_iso_utc(ls.captured_at)
        )
        order by ls.captured_at desc, ls.lead_source_id desc
      )
        from public.crm_lead_sources ls
        left join public.crm_campaigns cm on cm.campaign_id = ls.campaign_id
       where ls.care_cycle_id = v_cycle.care_cycle_id
    ), '[]'::jsonb),
    'attempts', coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'attempt_id', atp.attempt_id,
          'actor_app_user_id', atp.actor_app_user_id,
          'actor_display_name', coalesce(public.crm__internal_resolve_user_display_name(atp.actor_app_user_id), atp.actor_display_name),
          'channel', atp.channel,
          'direction', atp.direction,
          'outcome_code', atp.outcome_code,
          'is_meaningful_two_way', atp.is_meaningful_two_way,
          'summary_note', atp.summary_note,
          'next_action_due_at', public.crm__internal_iso_utc(atp.next_action_due_at),
          'created_at', public.crm__internal_iso_utc(atp.created_at)
        )
        order by atp.created_at desc, atp.attempt_id desc
      )
        from public.crm_contact_attempts atp
       where atp.care_cycle_id = v_cycle.care_cycle_id
    ), '[]'::jsonb),
    'appointments', coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'appointment_id', a.appointment_id,
          'appointment_kind', a.appointment_kind,
          'status', a.status,
          'scheduled_at', public.crm__internal_iso_utc(a.scheduled_at),
          'scheduled_date_vn', a.scheduled_date_vn,
          'target_project_id', a.target_project_id,
          'target_industrial_park_id', a.target_industrial_park_id,
          'handoff_phone_normalized', case
            when v_mask_phone then public.crm__internal_mask_phone(a.handoff_phone_normalized)
            else a.handoff_phone_normalized
          end,
          'note', a.note,
          'version', a.version
        )
        order by a.scheduled_at desc, a.appointment_id desc
      )
        from public.crm_appointments a
       where a.care_cycle_id = v_cycle.care_cycle_id
    ), '[]'::jsonb),
    'conversions', coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'conversion_id', cv.conversion_id,
          'marketing_owner_app_user_id', cv.marketing_owner_app_user_id,
          'marketing_owner_person_id', cv.marketing_owner_person_id,
          'match_tier', cv.match_tier,
          'status', cv.status,
          'protection_expires_at', public.crm__internal_iso_utc(cv.protection_expires_at),
          'worker_id', cv.worker_id,
          'entry_id', cv.entry_id,
          'candidate_entry_id', cv.candidate_entry_id,
          'target_project_id', cv.target_project_id,
          'handoff_note', cv.handoff_note,
          'match_confidence_note', public.crm__internal_format_match_confidence_note_vi(cv.match_confidence_note),
          'reconcile_reason', public.crm__internal_format_match_confidence_note_vi(cv.reconcile_reason),
          'reconciled_at', public.crm__internal_iso_utc(cv.reconciled_at),
          'confirmed_at', public.crm__internal_iso_utc(cv.confirmed_at),
          'version', cv.version
        )
        order by cv.created_at desc, cv.conversion_id desc
      )
        from public.crm_conversions cv
       where cv.care_cycle_id = v_cycle.care_cycle_id
    ), '[]'::jsonb)
  );
end;
$function$;

revoke all on function public.crm_get_care_cycle_detail_v1(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_get_care_cycle_detail_v1(uuid, uuid, uuid)
  to service_role;

commit;

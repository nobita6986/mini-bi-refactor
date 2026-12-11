-- =============================================================================
-- Migration: 20261211120000_crm_qlda_handoff_retire_scheduled_and_cleanups.sql
-- Purpose:
--   1. Reuses hardened 6-tier `crm__internal_resolve_user_display_name(uuid)`
--      from `20261211020000` / `20261211030000` (without overwriting it).
--   2. Item 2: Additive `linked_worker_profile` on `crm_get_care_cycle_detail_v1`
--      and `crm_get_conversation_thread_v1` (NEVER for BoD-only or phone_masked).
--   3. Item 3:
--      - Extend `crm_notifications_kind_chk` with PROJECT_HANDOFF & PROJECT_HANDOFF_REJECTED.
--      - Add `crm_conversions.handoff_note` (<= 500 chars) + waiting handoff partial index.
--      - Prevent historical OFF / offboarding-source / pre-cycle entry false-matches
--        across `crm__internal_sync_entry_conversion`, `crm_upsert_appointment_v1`,
--        and `crm_link_tier1_worker_conversion_v1`.
--      - Idempotent data repair for false-matched historical OFF / pre-cycle conversions.
--      - Update `crm_convert_tier1_by_cccd_v1` & `crm_link_tier1_worker_conversion_v1`:
--        require effective `target_project_id` (TARGET_PROJECT_REQUIRED / PT400),
--        allow blank CCCD when contact already links a CCCD_12 profile, persist
--        `handoff_note`, and dispatch PROJECT_HANDOFF notifications to active PMs.
--      - Add 2 service_role-only public RPCs (56 -> 58 public crm_* RPCs, 0 overloads):
--          * `public.crm_list_pm_pending_handoffs_v1(uuid, uuid, text)`
--          * `public.crm_reject_pm_handoff_v1(uuid, uuid, uuid, text, text)`
--   4. Item 4.1: Safely close orphaned open PM assignments belonging to inactive recruiters.
--   5. Full security, overload, ACL, and data-hygiene postcheck.
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Schema & Constraint Extensions (Idempotent)
-- =============================================================================

-- 1A. Extend crm_notifications.kind CHECK with PROJECT_HANDOFF & PROJECT_HANDOFF_REJECTED
alter table public.crm_notifications
  drop constraint if exists crm_notifications_kind_chk;

alter table public.crm_notifications
  add constraint crm_notifications_kind_chk check (
    kind in (
      'PROJECT_APPOINTMENT',
      'ATTRIBUTION_DISPUTE_OPENED',
      'ATTRIBUTION_DISPUTE_RESOLVED',
      'PROJECT_HANDOFF',
      'PROJECT_HANDOFF_REJECTED'
    )
  );

-- 1B. Add crm_conversions.handoff_note (<= 500 chars) + partial index for PM handoff queue
alter table public.crm_conversions
  add column if not exists handoff_note text null;

alter table public.crm_conversions
  drop constraint if exists crm_conversions_handoff_note_chk;

alter table public.crm_conversions
  add constraint crm_conversions_handoff_note_chk check (
    handoff_note is null or pg_catalog.char_length(handoff_note) <= 500
  );

drop index if exists public.crm_conversions_waiting_handoff_project_idx;

create index crm_conversions_waiting_handoff_project_idx
  on public.crm_conversions (target_project_id, created_at desc, conversion_id desc)
  where status = 'WAITING_ENTRY'
    and match_tier = 'TIER1_WORKER_ID'
    and candidate_entry_id is null
    and worker_id is not null
    and target_project_id is not null;

-- =============================================================================
-- SECTION 2: Internal Helpers (ZERO Execute Grants)
-- =============================================================================

-- 2A. Canonical 6-tier `public.crm__internal_resolve_user_display_name(uuid)` is
--     already defined by `20261211020000` & `20261211030000`; reinforce zero grants.
revoke all on function public.crm__internal_resolve_user_display_name(uuid)
  from public, anon, authenticated, service_role;

-- 2B. Effective latest non-superseded employment status for an entry (NULL when no status event yet)
create or replace function public.crm__internal_entry_latest_status(p_entry_id uuid)
returns text
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select ev.status
    from public.direct_entry_employment_status_events ev
   where ev.entry_id = p_entry_id
     and not exists (
       select 1
         from public.direct_entry_employment_status_events r
        where r.supersedes_event_id = ev.event_id
     )
   order by ev.effective_date desc, ev.version desc, ev.event_id desc
   limit 1;
$function$;

revoke all on function public.crm__internal_entry_latest_status(uuid)
  from public, anon, authenticated, service_role;

-- 2C. Entry eligibility guard for CRM conversion matching:
--     a) Latest effective employment status is DISTINCT FROM 'OFF'
--     b) Entry is NOT an OFFBOARDING source entry of the care cycle
--     c) Time lower bound: coalesce(s.submitted_at, e.created_at) >= c.created_at - 24h
--        AND e.first_work_date >= (c.created_at in Asia/Ho_Chi_Minh)::date - 7
create or replace function public.crm__internal_entry_eligible_for_cycle(
  p_entry_id uuid,
  p_care_cycle_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select p_entry_id is not null
     and p_care_cycle_id is not null
     and exists (
       select 1
         from public.direct_entries e
         join public.direct_entry_submissions s
           on s.submission_id = e.submission_id
         join public.crm_care_cycles c
           on c.care_cycle_id = p_care_cycle_id
        where e.entry_id = p_entry_id
          and e.voided_at is null
          and e.deleted_at is null
          and s.state = 'SUBMITTED'
          and public.crm__internal_entry_latest_status(e.entry_id) is distinct from 'OFF'
          and not exists (
            select 1
              from public.crm_lead_sources ls
             where ls.care_cycle_id = c.care_cycle_id
               and (
                 ls.offboarding_entry_id = e.entry_id
                 or (
                   ls.source_channel = 'OFFBOARDING'
                   and ls.raw_context->>'entry_id' = e.entry_id::text
                 )
               )
          )
          and coalesce(s.submitted_at, e.created_at) >= c.created_at - interval '24 hours'
          and e.first_work_date is not null
          and e.first_work_date >= ((c.created_at at time zone 'Asia/Ho_Chi_Minh')::date - 7)
     );
$function$;

revoke all on function public.crm__internal_entry_eligible_for_cycle(uuid, uuid)
  from public, anon, authenticated, service_role;

-- 2D. crm__internal_sync_entry_conversion:
--     Preserves Hotfix 2 & Phase 4 behavior while enforcing historical OFF,
--     offboarding-source, and pre-cycle time lower-bound guards on all tiers.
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
  v_entry_phone text;
  v_entry_name_folded text;
  v_entry_ts timestamptz;
  v_entry_date_vn date;
  v_entry_recruiter_app_user_id uuid := null;
  v_match_owner_app_user_id uuid := null;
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
  v_cycle_protection timestamptz;
  v_eff_protection timestamptz;
  v_confirm_ts timestamptz;
begin
  if p_entry_id is null then
    return;
  end if;

  select
    e.entry_id,
    e.project_id,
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

  -- Branch 1: Entry voided or soft-deleted -> revert conversion & reopen to INTERVIEW_SCHEDULED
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
               then coalesce(cv.reconcile_reason, 'AUTO_CLEARED_ENTRY_VOIDED')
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
               stage = 'INTERVIEW_SCHEDULED',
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

  -- Never match an already-OFF historical episode as a new CRM conversion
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

  -- TIER 1: Match by worker_id (cross-project eligible, subject to entry eligibility guard)
  if v_root_worker_id is not null then
    select cv.care_cycle_id, cv.target_project_id
      into v_cand_cycle_id, v_cand_project_id
      from public.crm_conversions cv
      join public.crm_contacts ct
        on ct.contact_id = cv.contact_id
     where cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE')
       and (
         cv.worker_id = v_root_worker_id
         or ct.worker_id = v_root_worker_id
         or (cv.worker_id is not null and public.crm__internal_resolve_root_worker_id(cv.worker_id) = v_root_worker_id)
         or (ct.worker_id is not null and public.crm__internal_resolve_root_worker_id(ct.worker_id) = v_root_worker_id)
       )
       and public.crm__internal_entry_eligible_for_cycle(p_entry_id, cv.care_cycle_id)
       and greatest(cv.protection_expires_at, public.crm__internal_cycle_protection_expires_at(cv.care_cycle_id)) >= v_entry_ts
     order by (cv.match_tier = 'TIER1_WORKER_ID') desc,
              (cv.target_project_id = v_entry.project_id) desc,
              cv.created_at asc
     limit 1;

    if v_cand_cycle_id is null then
      select c.care_cycle_id, c.target_project_id
        into v_cand_cycle_id, v_cand_project_id
        from public.crm_care_cycles c
        join public.crm_contacts ct
          on ct.contact_id = c.contact_id
       where (
         ct.worker_id = v_root_worker_id
         or (ct.worker_id is not null and public.crm__internal_resolve_root_worker_id(ct.worker_id) = v_root_worker_id)
       )
         and c.queue_state = 'ASSIGNED'
         and public.crm__internal_entry_eligible_for_cycle(p_entry_id, c.care_cycle_id)
         and public.crm__internal_cycle_protection_expires_at(c.care_cycle_id) >= v_entry_ts
       order by c.assigned_at asc nulls last, c.care_cycle_id asc
       limit 1;
    end if;

    if v_cand_cycle_id is not null then
      v_cand_tier := 'TIER1_WORKER_ID';
      v_cand_status := case
        when v_entry.intake_confirmation_status = 'CONFIRMED' then 'CONFIRMED'
        else 'WAITING_ENTRY'
      end;
      v_cand_close_reason := 'CONVERTED_TIER1';
      v_cand_note := case
        when v_cand_status = 'CONFIRMED' then 'Tier 1 auto-matched by worker_id'
        else 'Tier 1 matched PENDING intake entry'
      end;
    end if;
  end if;

  -- TIER 2 (unique unshared phone) & TIER 3 (shared phone / multi-contact / cross-project different-recruiter)
  if v_cand_cycle_id is null and v_entry_phone is not null then
    select exists (
      select 1
        from public.crm_contact_phones cp
       where cp.phone_normalized = v_entry_phone
         and cp.active = true
         and cp.is_shared_phone = true
    ) into v_is_shared_phone;

    with phone_candidates as (
      select distinct
        c.care_cycle_id,
        c.contact_id,
        coalesce(cv.marketing_owner_app_user_id, c.assigned_app_user_id) as owner_app_user_id,
        coalesce(cv.target_project_id, c.target_project_id) as target_project_id,
        (cv.reconciled_by_app_user_id is not null and cv.candidate_entry_id = p_entry_id and cv.status = 'WAITING_ENTRY') as already_reconciled_for_entry,
        (v_entry_name_folded is not null and v_entry_name_folded <> '' and ct.full_name_folded = v_entry_name_folded) as name_match,
        (coalesce(cv.target_project_id, c.target_project_id) = v_entry.project_id) as project_match,
        (cv.conversion_id is not null) as has_waiting_conv,
        coalesce(c.last_meaningful_touch_at, c.assigned_at, c.created_at) as sort_ts
      from public.crm_care_cycles c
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
        and public.crm__internal_entry_eligible_for_cycle(p_entry_id, c.care_cycle_id)
        and greatest(
              coalesce(cv.protection_expires_at, public.crm__internal_cycle_protection_expires_at(c.care_cycle_id)),
              public.crm__internal_cycle_protection_expires_at(c.care_cycle_id)
            ) >= v_entry_ts
        and (
          exists (
            select 1
              from public.crm_contact_phones cp
             where cp.contact_id = c.contact_id
               and cp.phone_normalized = v_entry_phone
               and cp.active = true
          )
          or exists (
            select 1
              from public.crm_appointments a
             where a.care_cycle_id = c.care_cycle_id
               and a.handoff_phone_normalized = v_entry_phone
               and a.status in ('SCHEDULED', 'COMPLETED')
               and pg_catalog.abs(a.scheduled_date_vn - v_entry_date_vn) <= v_policy.handoff_auto_match_days
          )
        )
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
      v_match_owner_app_user_id := v_match.owner_app_user_id;
      v_entry_recruiter_app_user_id := null;
      if v_entry.recruiter_id is not null then
        select rl.app_user_id
          into v_entry_recruiter_app_user_id
          from public.direct_entry_app_user_recruiter_links rl
         where rl.recruiter_id = v_entry.recruiter_id
           and rl.is_current = true
           and rl.verified = true
         order by rl.valid_from desc, rl.created_at desc, rl.link_id asc
         limit 1;
      end if;

      -- Cross-project AND different-recruiter guard: send to manager reconciliation instead of auto-confirm
      if not coalesce(v_match.already_reconciled_for_entry, false)
         and v_entry_recruiter_app_user_id is not null
         and v_match_owner_app_user_id is not null
         and v_match_owner_app_user_id <> v_entry_recruiter_app_user_id
         and v_match.target_project_id is not null
         and v_match.target_project_id <> v_entry.project_id then
        v_cand_cycle_id := v_match.care_cycle_id;
        v_cand_project_id := v_match.target_project_id;
        v_cand_tier := 'TIER3_MANAGER_RECONCILED';
        v_cand_status := 'PENDING_RECONCILE';
        v_cand_attach_worker := false;
        v_cand_note := 'Ứng viên vào làm khác dự án tư vấn và đứng tên NVTD khác — cần đối soát ghi công';
      else
        v_cand_cycle_id := v_match.care_cycle_id;
        v_cand_project_id := v_match.target_project_id;
        v_cand_tier := 'TIER2_HANDOFF_PHONE';
        v_cand_status := case
          when v_entry.intake_confirmation_status = 'CONFIRMED' then 'CONFIRMED'
          else 'WAITING_ENTRY'
        end;
        v_cand_close_reason := 'CONVERTED_TIER2';
        v_cand_attach_worker := true;
        v_cand_note := case
          when v_cand_status = 'CONFIRMED' then 'Tier 2 auto-matched by unique handoff phone'
          else 'Tier 2 matched PENDING intake entry by unique handoff phone'
        end;
      end if;
    elsif v_contact_count >= 1 then
      v_cand_cycle_id := v_match.care_cycle_id;
      v_cand_project_id := v_match.target_project_id;
      v_cand_tier := 'TIER3_MANAGER_RECONCILED';
      v_cand_status := 'PENDING_RECONCILE';
      v_cand_note := case
        when v_is_shared_phone then 'Shared phone detected; requires manager reconciliation'
        else 'Multiple active contacts matched phone; requires manager reconciliation'
      end;
    end if;
  end if;

  -- TIER 3 Fallback: Different phone, matched full_name_folded + project + INTERVIEW appointment
  if v_cand_cycle_id is null and v_entry_name_folded is not null and v_entry_name_folded <> '' then
    select
      c.care_cycle_id,
      coalesce(a.target_project_id, c.target_project_id) as target_project_id
    into v_cand_cycle_id, v_cand_project_id
    from public.crm_care_cycles c
    join public.crm_contacts ct
      on ct.contact_id = c.contact_id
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
      and public.crm__internal_entry_eligible_for_cycle(p_entry_id, c.care_cycle_id)
      and greatest(
            coalesce(cv.protection_expires_at, public.crm__internal_cycle_protection_expires_at(c.care_cycle_id)),
            public.crm__internal_cycle_protection_expires_at(c.care_cycle_id)
          ) >= v_entry_ts
    order by pg_catalog.abs(a.scheduled_date_vn - v_entry_date_vn) asc,
             c.assigned_at asc nulls last,
             c.care_cycle_id asc
    limit 1;

    if v_cand_cycle_id is not null then
      v_cand_tier := 'TIER3_MANAGER_RECONCILED';
      v_cand_status := 'PENDING_RECONCILE';
      v_cand_note := 'Name + project + appointment matched (different phone); requires manager reconciliation';
    end if;
  end if;

  if v_cand_cycle_id is null then
    return;
  end if;

  -- Unified Lock-and-Upsert Tail: (1) crm_care_cycles -> (2) crm_conversions -> (3) conv_entry
  select c.*
    into v_cycle
    from public.crm_care_cycles c
   where c.care_cycle_id = v_cand_cycle_id
   for update;

  if not found then
    return;
  end if;

  -- Final fail-closed eligibility verification under lock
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
           entry_id = case when v_cand_status = 'CONFIRMED' then p_entry_id else cv.entry_id end,
           candidate_entry_id = case when v_cand_status = 'CONFIRMED' then null else p_entry_id end,
           confirmed_at = case when v_cand_status = 'CONFIRMED' then v_confirm_ts else cv.confirmed_at end,
           match_confidence_note = v_cand_note,
           version = cv.version + 1
     where cv.conversion_id = v_conv.conversion_id;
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
      coalesce(v_cand_project_id, v_cycle.target_project_id, v_entry.project_id),
      v_cand_note,
      case when v_cand_status = 'CONFIRMED' then v_confirm_ts else null end
    );
  end if;

  if v_cand_status = 'CONFIRMED' and v_cycle.queue_state <> 'CLOSED' then
    update public.crm_care_cycles c
       set queue_state = 'CLOSED',
           stage = 'CONVERTED',
           priority_reclaim_due_at = null,
           closed_at = coalesce(c.closed_at, v_confirm_ts),
           close_reason_code = coalesce(c.close_reason_code, v_cand_close_reason),
           version = c.version + 1
     where c.care_cycle_id = v_cycle.care_cycle_id;
  end if;
end;
$function$;

revoke all on function public.crm__internal_sync_entry_conversion(uuid)
  from public, anon, authenticated, service_role;

-- 2E. worker_identity__internal_can_view_profile:
--     Preserves 100% of 20261206160000 and additionally grants read access to an
--     active internal PM of cv.target_project_id while a pending Tier 1 CRM
--     handoff (WAITING_ENTRY, TIER1_WORKER_ID, candidate_entry_id IS NULL) is
--     open for that worker (never for external or CRM_BOD_VIEWER-only accounts).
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
  v_target_root_worker_id uuid := null;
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

  -- Active internal PM of a pending Tier 1 CRM handoff may inspect the root profile
  -- to open Xem chi tiết / Step 2 intake (episodes remain filtered to caller scope)
  if not public.direct_entry_authz__internal_is_external_account(p_app_user_id)
     and not public.crm__internal_is_bod_viewer_only(p_app_user_id) then
    v_target_root_worker_id := coalesce(
      public.crm__internal_resolve_root_worker_id(p_worker_id),
      p_worker_id
    );
    if exists (
      select 1
        from public.crm_conversions cv
        join public.crm_care_cycles c
          on c.care_cycle_id = cv.care_cycle_id
       where cv.status = 'WAITING_ENTRY'
         and cv.match_tier = 'TIER1_WORKER_ID'
         and cv.candidate_entry_id is null
         and cv.worker_id is not null
         and cv.target_project_id is not null
         and c.queue_state <> 'CLOSED'
         and not coalesce(c.archived_to_stop_care, false)
         and (
           cv.worker_id = v_target_root_worker_id
           or coalesce(public.crm__internal_resolve_root_worker_id(cv.worker_id), cv.worker_id) = v_target_root_worker_id
         )
         and public.salary_advance__internal_is_effective_project_manager(
               p_app_user_id,
               cv.target_project_id,
               v_today
             )
    ) then
      return true;
    end if;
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

-- =============================================================================
-- SECTION 3: Idempotent Data Repair (Item 3 & Item 4.1)
-- =============================================================================

-- 3A. Repair false-matched historical OFF / pre-cycle / offboarding-source CONFIRMED conversions
do $repair_false_matches$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_row record;
begin
  for v_row in
    select
      conv.conversion_id,
      conv.care_cycle_id,
      c.contact_id,
      c.queue_state,
      c.stage,
      c.assigned_app_user_id,
      c.archived_to_stop_care
    from public.crm_conversions conv
    join public.crm_care_cycles c
      on c.care_cycle_id = conv.care_cycle_id
    join public.direct_entries e
      on e.entry_id = conv.entry_id
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
   where conv.status = 'CONFIRMED'
     and conv.entry_id is not null
     and (
       coalesce(s.submitted_at, e.created_at) < c.created_at - interval '24 hours'
       or (
         public.crm__internal_entry_latest_status(e.entry_id) = 'OFF'
         and e.created_at < c.created_at
       )
       or exists (
         select 1
           from public.crm_lead_sources ls
          where ls.care_cycle_id = c.care_cycle_id
            and (
              ls.offboarding_entry_id = e.entry_id
              or (
                ls.source_channel = 'OFFBOARDING'
                and ls.raw_context->>'entry_id' = e.entry_id::text
              )
            )
       )
     )
   order by c.created_at desc, conv.conversion_id asc
  loop
    update public.crm_conversions cv
       set entry_id = null,
           candidate_entry_id = null,
           confirmed_at = null,
           status = 'WAITING_ENTRY',
           version = cv.version + 1,
           updated_at = v_now
     where cv.conversion_id = v_row.conversion_id
       and cv.status = 'CONFIRMED';

    if v_row.queue_state = 'CLOSED'
       and v_row.stage = 'CONVERTED'
       and not coalesce(v_row.archived_to_stop_care, false)
       and not exists (
         select 1
           from public.crm_care_cycles o
          where o.contact_id = v_row.contact_id
            and o.queue_state in ('QUEUED', 'ASSIGNED')
       ) then
      update public.crm_care_cycles cyc
         set queue_state = case when cyc.assigned_app_user_id is not null then 'ASSIGNED' else 'QUEUED' end,
             stage = 'INTERVIEW_SCHEDULED',
             priority_reclaim_due_at = null,
             closed_at = null,
             close_reason_code = null,
             version = cyc.version + 1,
             updated_at = v_now
       where cyc.care_cycle_id = v_row.care_cycle_id;
    end if;
  end loop;
end
$repair_false_matches$;

-- 3B. Item 4.1: Safely close orphaned open PM assignments where recruiter is inactive
update public.direct_entry_project_manager_assignments a
   set valid_to = greatest(a.valid_from, public.direct_entry_authorization_date()),
       revoked_at = pg_catalog.clock_timestamp(),
       is_current = false,
       version = a.version + 1
  from public.recruiters r
 where r.recruiter_id = a.manager_recruiter_id
   and r.active = false
   and a.valid_to is null
   and a.revoked_at is null;

-- =============================================================================
-- SECTION 4: Updated Existing Public CRM RPCs (Zero Overloads, service_role ONLY)
-- =============================================================================

-- 4A. crm_get_care_cycle_detail_v1 (3 args):
--     - Preserves 100% of 20261211010000
--     - Uses crm__internal_resolve_user_display_name for user display names
--     - Adds Item 2 `linked_worker_profile` (NEVER when masked or BoD-only)
--     - Adds additive `handoff_note` on `conversions` items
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

  -- Pillar 2: non-managers may ONLY view cycles assigned to themselves and not archived to stop-care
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
          'match_confidence_note', cv.match_confidence_note,
          'reconcile_reason', cv.reconcile_reason,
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

-- 4B. crm_get_conversation_thread_v1 (6 args):
--     - Preserves 100% of 20261211010000
--     - Uses crm__internal_resolve_user_display_name for cycle.assigned_display_name
--     - Adds Item 2 `linked_worker_profile` (NEVER when masked or BoD-only)
create or replace function public.crm_get_conversation_thread_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_conversation_id uuid default null,
  p_care_cycle_id uuid default null,
  p_contact_id uuid default null,
  p_limit integer default 60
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
  v_limit integer := coalesce(p_limit, 60);
  v_conv public.crm_conversations%rowtype;
  v_conv_found boolean := false;
  v_account public.crm_channel_accounts%rowtype;
  v_cycle public.crm_care_cycles%rowtype;
  v_cycle_found boolean := false;
  v_contact public.crm_contacts%rowtype;
  v_is_assigned_open boolean := false;
  v_is_assigned_to_me boolean := false;
  v_mask boolean := false;
  v_free_open boolean := false;
  v_api_open boolean := false;
  v_human_active boolean := false;
  v_sla_breached boolean := false;
  v_messages jsonb := '[]'::jsonb;
  v_tags jsonb := '[]'::jsonb;
  v_phones jsonb := '[]'::jsonb;
  v_linked_worker_profile jsonb := null;
  v_root_worker_id uuid := null;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  if p_conversation_id is null and p_care_cycle_id is null and p_contact_id is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_limit not between 1 and 200 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if p_conversation_id is not null then
    select cv.* into v_conv
      from public.crm_conversations cv
     where cv.conversation_id = p_conversation_id;
    if not found then
      raise exception 'CONVERSATION_NOT_FOUND' using errcode = 'P0002';
    end if;
    v_conv_found := true;

    select ct.* into v_contact
      from public.crm_contacts ct
     where ct.contact_id = v_conv.contact_id;

    select c.* into v_cycle
      from public.crm_care_cycles c
     where c.contact_id = v_conv.contact_id
       and (
         c.queue_state in ('ASSIGNED', 'QUEUED')
         or c.care_cycle_id = v_conv.care_cycle_id
       )
     order by (c.queue_state in ('ASSIGNED', 'QUEUED')) desc,
              (c.care_cycle_id = v_conv.care_cycle_id) desc,
              c.created_at desc
     limit 1;
    v_cycle_found := found;
  elsif p_care_cycle_id is not null then
    select c.* into v_cycle
      from public.crm_care_cycles c
     where c.care_cycle_id = p_care_cycle_id;
    if not found then
      raise exception 'CARE_CYCLE_NOT_FOUND' using errcode = 'P0002';
    end if;
    v_cycle_found := true;

    select ct.* into v_contact
      from public.crm_contacts ct
     where ct.contact_id = v_cycle.contact_id;

    select cv.* into v_conv
      from public.crm_conversations cv
     where cv.care_cycle_id = v_cycle.care_cycle_id
        or cv.contact_id = v_cycle.contact_id
     order by (cv.care_cycle_id = v_cycle.care_cycle_id) desc, cv.last_message_at desc, cv.conversation_id desc
     limit 1;
    v_conv_found := found;
  else
    select ct.* into v_contact
      from public.crm_contacts ct
     where ct.contact_id = p_contact_id;
    if not found then
      raise exception 'CONTACT_NOT_FOUND' using errcode = 'P0002';
    end if;

    select cv.* into v_conv
      from public.crm_conversations cv
     where cv.contact_id = v_contact.contact_id
     order by cv.last_message_at desc, cv.conversation_id desc
     limit 1;
    v_conv_found := found;

    select c.* into v_cycle
      from public.crm_care_cycles c
     where c.contact_id = v_contact.contact_id
     order by (c.queue_state in ('ASSIGNED', 'QUEUED')) desc,
              (v_conv_found and c.care_cycle_id = v_conv.care_cycle_id) desc,
              c.created_at desc
     limit 1;
    v_cycle_found := found;
  end if;

  v_is_assigned_open := (v_cycle_found and v_cycle.queue_state = 'ASSIGNED' and not coalesce(v_cycle.archived_to_stop_care, false));
  v_is_assigned_to_me := (v_cycle_found and v_cycle.assigned_app_user_id = p_app_user_id and not coalesce(v_cycle.archived_to_stop_care, false));

  -- Pillar 2: non-managers MUST only access threads whose cycle is assigned to them and not archived to stop-care
  if not v_can_manage then
    if not v_cycle_found
       or v_cycle.assigned_app_user_id is distinct from p_app_user_id
       or coalesce(v_cycle.archived_to_stop_care, false) then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
  end if;

  v_mask := (not v_can_manage and not v_is_assigned_to_me);

  if not v_mask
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
        'contact_phone_id', cp.contact_phone_id,
        'phone_normalized', case
          when v_mask then public.crm__internal_mask_phone(cp.phone_normalized)
          else cp.phone_normalized
        end,
        'is_primary', cp.is_primary,
        'is_shared_phone', cp.is_shared_phone,
        'active', cp.active
      )
      order by cp.is_primary desc, cp.created_at asc
    ),
    '[]'::jsonb
  )
    into v_phones
    from public.crm_contact_phones cp
   where cp.contact_id = v_contact.contact_id
     and cp.active = true;

  if v_cycle_found then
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
  end if;

  if v_conv_found then
    select ca.* into v_account
      from public.crm_channel_accounts ca
     where ca.channel_account_id = v_conv.channel_account_id;

    v_free_open := (v_conv.window_free_until is not null and v_conv.window_free_until > v_now);
    v_api_open := (v_conv.window_api_until is not null and v_conv.window_api_until > v_now);
    v_human_active := (
      v_conv.handover_mode = 'HUMAN_TALKING'
      and v_conv.human_active_until is not null
      and v_conv.human_active_until > v_now
    );
    v_sla_breached := (
      v_conv.waiting_agent_reply_since is not null
      and v_conv.waiting_agent_reply_since <= v_now - interval '10 minutes'
      and coalesce(case when v_cycle_found then v_cycle.queue_state else 'OPEN' end, 'OPEN') <> 'CLOSED'
    );

    select coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'message_id', m.message_id,
          'conversation_id', m.conversation_id,
          'provider_msg_id', m.provider_msg_id,
          'sender_kind', m.sender_kind,
          'sender_app_user_id', m.sender_app_user_id,
          'sender_display_name', case
            when m.sender_app_user_id is not null
              then coalesce(public.crm__internal_resolve_user_display_name(m.sender_app_user_id), m.sender_display_name)
            else m.sender_display_name
          end,
          'content_type', m.content_type,
          'body_text', case
            when v_mask then public.crm__internal_redact_phones_in_text(m.body_text)
            else m.body_text
          end,
          'attachment_meta', case
            when v_mask then public.crm__internal_scrub_phone_context(m.attachment_meta)
            else m.attachment_meta
          end,
          'extracted_phone_normalized', case
            when v_mask then null
            else m.extracted_phone_normalized
          end,
          'delivery_status', m.delivery_status,
          'error_code', m.error_code,
          'created_at', public.crm__internal_iso_utc(m.created_at)
        )
        order by m.created_at asc, m.message_id asc
      ),
      '[]'::jsonb
    )
      into v_messages
      from (
        select cm.*
          from public.crm_conversation_messages cm
         where cm.conversation_id = v_conv.conversation_id
         order by cm.created_at desc, cm.message_id desc
         limit v_limit
      ) m;
  end if;

  return pg_catalog.jsonb_build_object(
    'conversation', case
      when not v_conv_found then null
      else pg_catalog.jsonb_build_object(
        'conversation_id', v_conv.conversation_id,
        'channel_account_id', v_conv.channel_account_id,
        'channel_kind', v_account.channel_kind,
        'channel_display_name', v_account.display_name,
        'external_account_id', v_account.external_account_id,
        'oa_public_url', v_account.oa_public_url,
        'has_zns_template', (v_account.zns_invite_template_id is not null),
        'external_user_id', v_conv.external_user_id,
        'external_display_name', v_conv.external_display_name,
        'external_avatar_url', v_conv.external_avatar_url,
        'contact_id', v_conv.contact_id,
        'care_cycle_id', coalesce(case when v_cycle_found then v_cycle.care_cycle_id else null end, v_conv.care_cycle_id),
        'has_phone', v_conv.has_phone,
        'inbound_turn_count', v_conv.inbound_turn_count,
        'needs_human_attention', v_conv.needs_human_attention,
        'handover_mode', v_conv.handover_mode,
        'effective_handover_mode', case when v_human_active then 'HUMAN_TALKING' else 'BOT_ACTIVE' end,
        'human_active_until', public.crm__internal_iso_utc(v_conv.human_active_until),
        'window_free_until', public.crm__internal_iso_utc(v_conv.window_free_until),
        'window_api_until', public.crm__internal_iso_utc(v_conv.window_api_until),
        'unread_count', v_conv.unread_count,
        'last_customer_message_at', public.crm__internal_iso_utc(v_conv.last_customer_message_at),
        'last_outbound_at', public.crm__internal_iso_utc(v_conv.last_outbound_at),
        'first_agent_reply_at', public.crm__internal_iso_utc(v_conv.first_agent_reply_at),
        'waiting_agent_reply_since', public.crm__internal_iso_utc(v_conv.waiting_agent_reply_since),
        'last_message_preview', case
          when v_mask then public.crm__internal_redact_phones_in_text(v_conv.last_message_preview)
          else v_conv.last_message_preview
        end,
        'last_message_at', public.crm__internal_iso_utc(v_conv.last_message_at),
        'version', v_conv.version
      )
    end,
    'messages', v_messages,
    'contact', pg_catalog.jsonb_build_object(
      'contact_id', v_contact.contact_id,
      'full_name', v_contact.full_name,
      'desired_project_id', v_contact.desired_project_id,
      'desired_industrial_park_id', v_contact.desired_industrial_park_id,
      'do_not_contact', v_contact.do_not_contact,
      'worker_id', v_contact.worker_id,
      'phones', v_phones,
      'primary_phone', case
        when pg_catalog.jsonb_array_length(v_phones) > 0 then v_phones->0->>'phone_normalized'
        else null
      end
    ),
    'linked_worker_profile', v_linked_worker_profile,
    'cycle', case
      when not v_cycle_found then null
      else pg_catalog.jsonb_build_object(
        'care_cycle_id', v_cycle.care_cycle_id,
        'queue_state', v_cycle.queue_state,
        'stage', v_cycle.stage,
        'assigned_app_user_id', v_cycle.assigned_app_user_id,
        'assigned_display_name', public.crm__internal_resolve_user_display_name(v_cycle.assigned_app_user_id),
        'assignment_origin', v_cycle.assignment_origin,
        'priority_reclaim_due_at', public.crm__internal_iso_utc(v_cycle.priority_reclaim_due_at),
        'previous_assigned_app_user_id', v_cycle.previous_assigned_app_user_id,
        'last_reclaim_reason', v_cycle.last_reclaim_reason,
        'reclaimed_to_pool_count', v_cycle.reclaimed_to_pool_count,
        'target_project_id', v_cycle.target_project_id,
        'target_project_name', (
          select p.display_name from public.direct_entry_projects p where p.project_id = v_cycle.target_project_id
        ),
        'next_action_due_at', public.crm__internal_iso_utc(v_cycle.next_action_due_at),
        'has_new_inbound_touch', v_cycle.has_new_inbound_touch,
        'archived_to_stop_care', v_cycle.archived_to_stop_care,
        'stop_care_proposed_at', public.crm__internal_iso_utc(v_cycle.stop_care_proposed_at),
        'stop_care_proposed_reason_code', v_cycle.stop_care_proposed_reason_code,
        'version', v_cycle.version,
        'tags', v_tags
      )
    end,
    'free_window_open', v_free_open,
    'api_window_open', v_api_open,
    'human_active', v_human_active,
    'sla_breached', v_sla_breached,
    'phone_masked', v_mask
  );
end;
$function$;

revoke all on function public.crm_get_conversation_thread_v1(uuid, uuid, uuid, uuid, uuid, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_get_conversation_thread_v1(uuid, uuid, uuid, uuid, uuid, integer)
  to service_role;

-- 4C. crm_upsert_appointment_v1 (13 args):
--     - Preserves 100% of 20261210213000
--     - Applies crm__internal_entry_eligible_for_cycle to retroactive entry matching
--     - Uses crm__internal_resolve_user_display_name for advisor display name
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
  v_policy public.crm_policy_settings%rowtype;
  v_protection_expires timestamptz;
  v_conv public.crm_conversions%rowtype;
  v_retro_entry_id uuid;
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

  update public.crm_care_cycles c
     set stage = case
           when v_kind = 'INTERVIEW' and v_status in ('SCHEDULED', 'COMPLETED') and c.stage in ('NEW', 'CONTACTING')
             then 'INTERVIEW_SCHEDULED'
           else c.stage
         end,
         target_project_id = coalesce(v_project_id, c.target_project_id),
         target_industrial_park_id = coalesce(p_target_industrial_park_id, c.target_industrial_park_id),
         next_action_due_at = case
           when v_status = 'SCHEDULED' then p_scheduled_at
           else c.next_action_due_at
         end,
         version = c.version + 1
   where c.care_cycle_id = v_cycle.care_cycle_id
   returning * into v_cycle;

  v_effective_project_id := coalesce(v_project_id, v_saved_appt.target_project_id, v_cycle.target_project_id);
  v_effective_handoff_phone := coalesce(v_saved_appt.handoff_phone_normalized, v_handoff_phone);

  if v_kind = 'INTERVIEW' and v_status in ('SCHEDULED', 'COMPLETED') then
    select * into v_policy from public.crm_policy_settings p where p.policy_key = 'DEFAULT';
    v_protection_expires := public.crm__internal_cycle_protection_expires_at(v_cycle.care_cycle_id);

    select cv.*
      into v_conv
      from public.crm_conversions cv
     where cv.care_cycle_id = v_cycle.care_cycle_id
       and cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE', 'CONFIRMED')
     for update;

    if not found then
      insert into public.crm_conversions (
        care_cycle_id, contact_id,
        marketing_owner_app_user_id, marketing_owner_person_id,
        match_tier, status, protection_expires_at,
        worker_id, target_project_id, match_confidence_note
      ) values (
        v_cycle.care_cycle_id, v_cycle.contact_id,
        v_cycle.assigned_app_user_id, v_cycle.assigned_person_id,
        'TIER2_HANDOFF_PHONE', 'WAITING_ENTRY', v_protection_expires,
        (select ct.worker_id from public.crm_contacts ct where ct.contact_id = v_cycle.contact_id),
        v_effective_project_id,
        'Opened via INTERVIEW appointment'
      ) returning * into v_conv;
    elsif v_conv.status <> 'CONFIRMED' then
      update public.crm_conversions cv
         set protection_expires_at = greatest(cv.protection_expires_at, v_protection_expires),
             target_project_id = coalesce(v_effective_project_id, cv.target_project_id),
             version = cv.version + 1
       where cv.conversion_id = v_conv.conversion_id
       returning * into v_conv;
    end if;

    -- Retroactive match within +/- handoff_auto_match_days against eligible active submitted entries
    if v_conv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE') then
      for v_retro_entry_id in
        select e.entry_id
          from public.direct_entries e
          join public.direct_entry_submissions s
            on s.submission_id = e.submission_id
           and s.state = 'SUBMITTED'
          left join public.worker_profiles wp
            on wp.worker_id = e.worker_id
         where e.voided_at is null
           and e.deleted_at is null
           and public.crm__internal_entry_eligible_for_cycle(e.entry_id, v_cycle.care_cycle_id)
           and pg_catalog.abs(e.first_work_date - v_scheduled_date_vn) <= v_policy.handoff_auto_match_days
           and not exists (
             select 1 from public.crm_conversions cx
              where cx.entry_id = e.entry_id
                and cx.status = 'CONFIRMED'
           )
           and (
             (v_conv.worker_id is not null and e.worker_id = v_conv.worker_id)
             or (
               v_effective_handoff_phone is not null
               and coalesce(
                 public.crm__internal_normalize_phone(wp.phone),
                 case
                   when e.worker_details->'phone'->>'state' = 'provided'
                     then public.crm__internal_normalize_phone(e.worker_details->'phone'->>'value')
                   else null
                 end
               ) = v_effective_handoff_phone
             )
             or (
               v_effective_project_id = e.project_id
               and public.crm__internal_fold_vietnamese(
                     coalesce(wp.display_name, e.worker_details->>'display_name')
                   ) = (select ct.full_name_folded from public.crm_contacts ct where ct.contact_id = v_cycle.contact_id)
             )
           )
         order by (e.intake_confirmation_status = 'CONFIRMED') desc,
                  pg_catalog.abs(e.first_work_date - v_scheduled_date_vn) asc,
                  e.created_at desc
         limit 5
      loop
        perform public.crm__internal_sync_entry_conversion(v_retro_entry_id);
        select cv.* into v_conv
          from public.crm_conversions cv
         where cv.conversion_id = v_conv.conversion_id;
        exit when v_conv.status = 'CONFIRMED';
      end loop;
    end if;

    select c.* into v_cycle from public.crm_care_cycles c where c.care_cycle_id = v_cycle.care_cycle_id;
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

-- 4D. crm_link_tier1_worker_conversion_v1 (7 args, exact signature):
--     - Requires non-empty effective target_project_id (TARGET_PROJECT_REQUIRED / PT400)
--     - Persists target_project_id & handoff_note on crm_conversions
--     - Enforces crm__internal_entry_eligible_for_cycle during retroactive scan
--     - Dispatches PROJECT_HANDOFF notifications to all active internal PMs of target_project_id
create or replace function public.crm_link_tier1_worker_conversion_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_care_cycle_id uuid,
  p_worker_id uuid,
  p_target_project_id text default null,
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
  v_op text := 'LINK_TIER1_WORKER';
  v_auth_date date := public.direct_entry_authorization_date();
  v_project_id text := nullif(pg_catalog.btrim(p_target_project_id), '');
  v_effective_project_id text;
  v_note text := nullif(pg_catalog.btrim(p_note), '');
  v_handoff_note text := pg_catalog.left(nullif(pg_catalog.btrim(p_note), ''), 500);
  v_input_worker_id uuid := p_worker_id;
  v_root_worker_id uuid;
  v_contact_root_worker_id uuid := null;
  v_cycle public.crm_care_cycles%rowtype;
  v_contact public.crm_contacts%rowtype;
  v_conv public.crm_conversions%rowtype;
  v_protection_expires timestamptz;
  v_retro_entry_id uuid;
  v_pm_app_user_id uuid;
  v_worker_code text;
  v_worker_name text;
  v_worker_phone text;
  v_display_name text;
  v_contact_phone text;
  v_project_name text;
  v_advisor_name text;
  v_notif_event_key text;
  v_notif_title text;
  v_notif_body text;
  v_hash text;
  v_replayed jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  if p_care_cycle_id is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_note is not null and pg_catalog.char_length(v_note) > 1000 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_project_id is not null and not exists (select 1 from public.direct_entry_projects p where p.project_id = v_project_id) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if v_input_worker_id is null then
    select ct.worker_id
      into v_input_worker_id
      from public.crm_care_cycles c
      join public.crm_contacts ct on ct.contact_id = c.contact_id
     where c.care_cycle_id = p_care_cycle_id;
  end if;
  if v_input_worker_id is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_root_worker_id := public.crm__internal_resolve_root_worker_id(v_input_worker_id);
  if v_root_worker_id is null then
    raise exception 'WORKER_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'care_cycle_id', p_care_cycle_id,
      'worker_id', v_root_worker_id,
      'target_project_id', v_project_id,
      'note', v_note
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(public.crm__internal_lock_key('worker:' || v_root_worker_id::text));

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

  v_effective_project_id := coalesce(v_project_id, v_cycle.target_project_id);
  if v_effective_project_id is null then
    raise exception 'TARGET_PROJECT_REQUIRED' using errcode = 'PT400';
  end if;

  select ct.*
    into v_contact
    from public.crm_contacts ct
   where ct.contact_id = v_cycle.contact_id
   for update;

  v_contact_root_worker_id := case
    when v_contact.worker_id is null then null
    else coalesce(
      public.crm__internal_resolve_root_worker_id(v_contact.worker_id),
      v_contact.worker_id
    )
  end;

  if v_contact_root_worker_id is not null and v_contact_root_worker_id <> v_root_worker_id then
    raise exception 'CONTACT_ALREADY_LINKED_TO_OTHER_WORKER' using errcode = 'PT409';
  end if;
  if exists (
    select 1 from public.crm_contacts o
     where o.worker_id is not null
       and coalesce(public.crm__internal_resolve_root_worker_id(o.worker_id), o.worker_id) = v_root_worker_id
       and o.contact_id <> v_contact.contact_id
  ) then
    raise exception 'WORKER_ALREADY_LINKED_TO_OTHER_CONTACT' using errcode = 'PT409';
  end if;

  if v_contact.worker_id is null or v_contact.worker_id <> v_root_worker_id then
    update public.crm_contacts ct
       set worker_id = v_root_worker_id,
           version = ct.version + 1
     where ct.contact_id = v_contact.contact_id;
  end if;

  update public.crm_care_cycles c
     set stage = 'INTERVIEW_SCHEDULED',
         target_project_id = v_effective_project_id,
         version = c.version + 1
   where c.care_cycle_id = v_cycle.care_cycle_id
   returning * into v_cycle;

  v_protection_expires := public.crm__internal_cycle_protection_expires_at(v_cycle.care_cycle_id);

  select cv.*
    into v_conv
    from public.crm_conversions cv
   where cv.care_cycle_id = v_cycle.care_cycle_id
     and cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE', 'CONFIRMED')
   for update;

  if not found then
    insert into public.crm_conversions (
      care_cycle_id, contact_id,
      marketing_owner_app_user_id, marketing_owner_person_id,
      match_tier, status, protection_expires_at,
      worker_id, target_project_id, match_confidence_note, handoff_note
    ) values (
      v_cycle.care_cycle_id, v_cycle.contact_id,
      v_cycle.assigned_app_user_id, v_cycle.assigned_person_id,
      'TIER1_WORKER_ID', 'WAITING_ENTRY', v_protection_expires,
      v_root_worker_id, v_effective_project_id,
      coalesce(v_note, 'Linked directly via Tier 1 worker_id'),
      v_handoff_note
    ) returning * into v_conv;
  elsif v_conv.status <> 'CONFIRMED' then
    update public.crm_conversions cv
       set match_tier = 'TIER1_WORKER_ID',
           status = 'WAITING_ENTRY',
           worker_id = v_root_worker_id,
           protection_expires_at = greatest(cv.protection_expires_at, v_protection_expires),
           target_project_id = v_effective_project_id,
           match_confidence_note = coalesce(v_note, cv.match_confidence_note),
           handoff_note = coalesce(v_handoff_note, cv.handoff_note),
           version = cv.version + 1
     where cv.conversion_id = v_conv.conversion_id
     returning * into v_conv;
  end if;

  -- Immediate retroactive match against eligible active submitted entries for this worker
  if v_conv.status <> 'CONFIRMED' then
    for v_retro_entry_id in
      select e.entry_id
        from public.direct_entries e
        join public.direct_entry_submissions s
          on s.submission_id = e.submission_id
         and s.state = 'SUBMITTED'
       where e.voided_at is null
         and e.deleted_at is null
         and e.worker_id is not null
         and public.crm__internal_resolve_root_worker_id(e.worker_id) = v_root_worker_id
         and coalesce(e.intake_confirmed_at, s.submitted_at, e.created_at) <= v_conv.protection_expires_at
         and public.crm__internal_entry_eligible_for_cycle(e.entry_id, v_cycle.care_cycle_id)
         and not exists (
           select 1 from public.crm_conversions cx
            where cx.entry_id = e.entry_id
              and cx.status = 'CONFIRMED'
         )
       order by (e.intake_confirmation_status = 'CONFIRMED') desc,
                e.first_work_date desc,
                e.created_at desc
       limit 5
    loop
      perform public.crm__internal_sync_entry_conversion(v_retro_entry_id);
      select cv.* into v_conv from public.crm_conversions cv where cv.conversion_id = v_conv.conversion_id;
      exit when v_conv.status = 'CONFIRMED';
    end loop;
  end if;

  select c.* into v_cycle from public.crm_care_cycles c where c.care_cycle_id = v_cycle.care_cycle_id;

  -- Dispatch PROJECT_HANDOFF notifications to active internal PMs when still waiting for PM entry
  if v_conv.status = 'WAITING_ENTRY'
     and v_conv.match_tier = 'TIER1_WORKER_ID'
     and v_conv.candidate_entry_id is null
     and v_effective_project_id is not null then
    select wp.worker_code, wp.display_name, wp.phone
      into v_worker_code, v_worker_name, v_worker_phone
      from public.worker_profiles wp
     where wp.worker_id = v_root_worker_id;

    v_display_name := coalesce(
      nullif(pg_catalog.btrim(v_worker_name), ''),
      nullif(pg_catalog.btrim(v_contact.full_name), ''),
      'Ứng viên'
    );

    v_contact_phone := coalesce(
      (
        select cp.phone_normalized
          from public.crm_contact_phones cp
         where cp.contact_id = v_cycle.contact_id
           and cp.active = true
         order by cp.is_primary desc, cp.created_at asc
         limit 1
      ),
      public.crm__internal_normalize_phone(v_worker_phone),
      nullif(pg_catalog.btrim(v_worker_phone), ''),
      'chưa có SĐT'
    );

    select coalesce(prj.display_name, v_effective_project_id)
      into v_project_name
      from public.direct_entry_projects prj
     where prj.project_id = v_effective_project_id;

    v_advisor_name := coalesce(
      public.crm__internal_resolve_user_display_name(coalesce(v_cycle.assigned_app_user_id, p_app_user_id)),
      'NV tư vấn'
    );

    v_notif_event_key := 'handoff:' || v_conv.conversion_id::text || ':v:' || v_conv.version::text;
    v_notif_title := pg_catalog.left(
      'Bàn giao NLĐ từ CRM: ' || v_display_name
      || case when v_worker_code is not null then ' (' || v_worker_code || ')' else '' end
      || ' — ' || coalesce(v_project_name, v_effective_project_id),
      300
    );
    v_notif_body := pg_catalog.left(
      'Ứng viên ' || v_display_name
      || case when v_worker_code is not null then ' (' || v_worker_code || ')' else '' end
      || ' (SĐT: ' || v_contact_phone || ') được ' || v_advisor_name
      || ' bàn giao vào dự án ' || coalesce(v_project_name, v_effective_project_id)
      || '. Vui lòng kiểm tra mục Chờ tiếp nhận từ CRM để nhập lao động.'
      || case when v_conv.handoff_note is not null then ' Ghi chú: ' || v_conv.handoff_note else '' end,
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
        care_cycle_id, project_id,
        title, body, deep_link_path
      ) values (
        v_pm_app_user_id,
        'PROJECT_HANDOFF',
        v_notif_event_key,
        v_cycle.care_cycle_id,
        v_effective_project_id,
        v_notif_title,
        v_notif_body,
        '/workforce/workers?tab=crm-handoff'
      )
      on conflict (recipient_app_user_id, event_key) do update
        set care_cycle_id = excluded.care_cycle_id,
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
      'conversion_id', v_conv.conversion_id,
      'care_cycle_id', v_cycle.care_cycle_id,
      'contact_id', v_cycle.contact_id,
      'worker_id', v_root_worker_id,
      'conversion_status', v_conv.status,
      'entry_id', v_conv.entry_id,
      'candidate_entry_id', v_conv.candidate_entry_id,
      'cycle_queue_state', v_cycle.queue_state,
      'cycle_stage', v_cycle.stage,
      'target_project_id', v_conv.target_project_id,
      'handoff_note', v_conv.handoff_note
    )
  );
end;
$function$;

revoke all on function public.crm_link_tier1_worker_conversion_v1(
  uuid, uuid, uuid, uuid, text, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_link_tier1_worker_conversion_v1(
  uuid, uuid, uuid, uuid, text, text, text
) to service_role;

-- 4E. crm_convert_tier1_by_cccd_v1 (12 args, exact signature):
--     - Allows p_cccd (and p_display_name) to be NULL/blank when contact already
--       points to a worker_profiles row with valid 12-digit CCCD (CCCD_12)
--     - Requires non-empty effective target_project_id (TARGET_PROJECT_REQUIRED / PT400)
--     - Delegates to crm_link_tier1_worker_conversion_v1 (handoff_note + PM alerts)
create or replace function public.crm_convert_tier1_by_cccd_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_care_cycle_id uuid,
  p_cccd text default null,
  p_display_name text default null,
  p_date_of_birth date default null,
  p_gender text default null,
  p_phone text default null,
  p_address text default null,
  p_target_project_id text default null,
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
  v_op text := 'CONVERT_TIER1_BY_CCCD';
  v_raw_cccd text := nullif(pg_catalog.btrim(p_cccd), '');
  v_cccd text := null;
  v_display_name text := nullif(
    pg_catalog.regexp_replace(
      pg_catalog.btrim(normalize(coalesce(p_display_name, ''), NFC)),
      '\s+',
      ' ',
      'g'
    ),
    ''
  );
  v_gender text := nullif(pg_catalog.btrim(p_gender), '');
  v_phone text := null;
  v_address text := nullif(pg_catalog.btrim(p_address), '');
  v_project_id text := nullif(pg_catalog.btrim(p_target_project_id), '');
  v_effective_project_id text;
  v_note text := nullif(pg_catalog.btrim(p_note), '');
  v_cycle public.crm_care_cycles%rowtype;
  v_contact public.crm_contacts%rowtype;
  v_linked_root_id uuid := null;
  v_linked_wp public.worker_profiles%rowtype;
  v_linked_has_cccd_12 boolean := false;
  v_inspect jsonb;
  v_created_profile jsonb;
  v_worker_id uuid;
  v_worker_code text;
  v_created_new_worker boolean := false;
  v_link_idem text;
  v_conversion jsonb;
  v_hash text;
  v_replayed jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  if p_care_cycle_id is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_raw_cccd is not null then
    v_cccd := public.worker_identity_normalize_cccd_12(v_raw_cccd);
    if v_cccd is null then
      raise exception 'WORKER_CCCD_12_INVALID' using errcode = '22023';
    end if;
  end if;
  if coalesce(p_display_name, '') ~ '[\x00-\x1F\x7F]'
     or (v_display_name is not null and pg_catalog.char_length(v_display_name) > 256) then
    raise exception 'WORKER_DISPLAY_NAME_INVALID' using errcode = '22023';
  end if;
  if p_phone is not null and pg_catalog.btrim(p_phone) <> '' then
    v_phone := public.crm__internal_normalize_phone(p_phone);
    if v_phone is null then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
  end if;
  if v_gender is not null and (pg_catalog.char_length(v_gender) > 32 or v_gender ~ '[\x00-\x1F\x7F]') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_address is not null and (pg_catalog.char_length(v_address) > 500 or v_address ~ '[\x00-\x1F\x7F]') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_note is not null and pg_catalog.char_length(v_note) > 1000 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_project_id is not null and not exists (select 1 from public.direct_entry_projects p where p.project_id = v_project_id) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'care_cycle_id', p_care_cycle_id,
      'cccd', v_cccd,
      'display_name', v_display_name,
      'date_of_birth', p_date_of_birth,
      'gender', v_gender,
      'phone', v_phone,
      'address', v_address,
      'target_project_id', v_project_id,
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

  v_effective_project_id := coalesce(v_project_id, v_cycle.target_project_id);
  if v_effective_project_id is null then
    raise exception 'TARGET_PROJECT_REQUIRED' using errcode = 'PT400';
  end if;

  select ct.*
    into v_contact
    from public.crm_contacts ct
   where ct.contact_id = v_cycle.contact_id;

  if v_contact.worker_id is not null then
    v_linked_root_id := coalesce(
      public.crm__internal_resolve_root_worker_id(v_contact.worker_id),
      v_contact.worker_id
    );
    select wp.*
      into v_linked_wp
      from public.worker_profiles wp
     where wp.worker_id = v_linked_root_id;

    v_linked_has_cccd_12 := coalesce(
      v_linked_wp.worker_id is not null
      and v_linked_wp.national_id_kind = 'CCCD_12'
      and v_linked_wp.national_id_normalized ~ '^[0-9]{12}$',
      false
    );
  end if;

  if v_cccd is null then
    if not v_linked_has_cccd_12 then
      raise exception 'WORKER_CCCD_12_INVALID' using errcode = '22023';
    end if;
    v_cccd := v_linked_wp.national_id_normalized;
    v_display_name := coalesce(v_display_name, v_linked_wp.display_name);
    v_worker_id := v_linked_wp.worker_id;
    v_worker_code := v_linked_wp.worker_code;
    v_created_new_worker := false;
  else
    if v_display_name is null and v_linked_wp.worker_id is not null then
      v_display_name := v_linked_wp.display_name;
    end if;
    if v_display_name is null then
      raise exception 'WORKER_DISPLAY_NAME_INVALID' using errcode = '22023';
    end if;

    -- Serialize concurrent CCCD lookup/create on canonical worker_identity lock
    perform pg_catalog.pg_advisory_xact_lock(
      public.worker_identity_cccd_lock_key(v_cccd)
    );

    v_inspect := public.worker_identity__internal_inspect_cccd(p_cccd_12 => v_cccd);

    if v_inspect->>'status' = 'NEEDS_RECONCILIATION' then
      raise exception 'WORKER_IDENTITY_REVIEW_REQUIRED'
        using errcode = 'PT409',
              detail = v_inspect::text;
    elsif v_inspect->>'status' = 'EXISTING_PROFILE' then
      v_worker_id := (v_inspect->>'worker_id')::uuid;
      v_worker_code := v_inspect->>'worker_code';
      v_created_new_worker := false;
    else
      begin
        v_created_profile := public.worker_identity_create_profile_guarded(
          p_identity_status => 'VERIFIED',
          p_display_name => v_display_name,
          p_national_id => v_cccd,
          p_national_id_kind => 'CCCD_12',
          p_date_of_birth => p_date_of_birth,
          p_gender => v_gender,
          p_phone => v_phone,
          p_address => v_address,
          p_actor_user_id => p_app_user_id,
          p_source_flow => 'INTAKE_CREATE',
          p_reason_note => 'CRM Tier 1 CCCD conversion'
        );
        v_worker_id := (v_created_profile->>'worker_id')::uuid;
        v_worker_code := v_created_profile->>'worker_code';
        v_created_new_worker := true;
      exception
        when unique_violation then
          v_inspect := public.worker_identity__internal_inspect_cccd(p_cccd_12 => v_cccd);
          if v_inspect->>'status' <> 'EXISTING_PROFILE' then
            raise exception 'WORKER_IDENTITY_DUPLICATE_CCCD' using errcode = 'PT409';
          end if;
          v_worker_id := (v_inspect->>'worker_id')::uuid;
          v_worker_code := v_inspect->>'worker_code';
          v_created_new_worker := false;
      end;
    end if;
  end if;

  v_link_idem := 'c1_' || pg_catalog.encode(
    pg_catalog.sha256(
      pg_catalog.convert_to(v_scope || ':' || pg_catalog.btrim(p_idempotency_key), 'UTF8')
    ),
    'hex'
  );

  v_conversion := public.crm_link_tier1_worker_conversion_v1(
    p_auth_subject => p_auth_subject,
    p_app_user_id => p_app_user_id,
    p_care_cycle_id => p_care_cycle_id,
    p_worker_id => v_worker_id,
    p_target_project_id => v_effective_project_id,
    p_note => v_note,
    p_idempotency_key => v_link_idem
  );

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'conversion', v_conversion - 'replayed',
      'worker_id', v_worker_id,
      'worker_code', v_worker_code,
      'created_new_worker', v_created_new_worker
    )
  );
end;
$function$;

revoke all on function public.crm_convert_tier1_by_cccd_v1(
  uuid, uuid, uuid, text, text, date, text, text, text, text, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_convert_tier1_by_cccd_v1(
  uuid, uuid, uuid, text, text, date, text, text, text, text, text, text
) to service_role;

-- =============================================================================
-- SECTION 5: New Public CRM Handoff RPCs (2 NEW, service_role EXECUTE ONLY)
-- =============================================================================

-- 5A. crm_list_pm_pending_handoffs_v1 (3 args, STABLE):
--     - Rejects disabled / external / CRM_BOD_VIEWER-only with PT403
--     - Global admin (Full Admin or entry_admin + ALL) sees all pending handoffs
--     - Active internal PM sees ONLY pending handoffs for projects they actively manage
--     - Non-PM regular internal staff gets empty list (no 403 noise on /workforce/workers)
create or replace function public.crm_list_pm_pending_handoffs_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_project_id text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_user public.direct_entry_app_users%rowtype;
  v_auth_date date := public.direct_entry_authorization_date();
  v_project_id text := nullif(pg_catalog.btrim(p_project_id), '');
  v_is_global_admin boolean := false;
  v_managed_project_ids text[] := array[]::text[];
  v_items jsonb := '[]'::jsonb;
begin
  if p_auth_subject is null or p_app_user_id is null then
    perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
  end if;

  select u.*
    into v_user
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id
     and u.auth_subject = p_auth_subject;

  if not found then
    perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
  end if;

  if not v_user.enabled
     or public.direct_entry_authz__internal_is_external_account(p_app_user_id)
     or public.crm__internal_is_bod_viewer_only(p_app_user_id) then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  v_is_global_admin :=
    public.crm__internal_is_full_admin(p_app_user_id)
    or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_admin', 'ALL', null);

  if not v_is_global_admin then
    select coalesce(
      array(
        select distinct a.project_id
          from public.direct_entry_project_manager_assignments a
          join public.direct_entry_app_user_recruiter_links rl
            on rl.recruiter_id = a.manager_recruiter_id
           and rl.app_user_id = p_app_user_id
           and rl.is_current = true
           and rl.verified = true
           and not rl.suspended_by_account_disable
         where a.is_current = true
           and a.revoked_at is null
           and public.salary_advance__internal_is_effective_project_manager(
                 p_app_user_id,
                 a.project_id,
                 v_auth_date
               )
         order by a.project_id asc
      ),
      array[]::text[]
    ) into v_managed_project_ids;

    if coalesce(pg_catalog.array_length(v_managed_project_ids, 1), 0) = 0 then
      return pg_catalog.jsonb_build_object(
        'total_count', 0,
        'items', '[]'::jsonb
      );
    end if;
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(sub.item order by sub.created_at desc, sub.conversion_id desc),
    '[]'::jsonb
  )
    into v_items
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
          'national_id', wp.national_id_normalized,
          'national_id_masked', public.worker_identity__internal_mask_cccd(wp.national_id_normalized),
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
          'handoff_note', cv.handoff_note,
          'created_at', public.crm__internal_iso_utc(cv.created_at),
          'protection_expires_at', public.crm__internal_iso_utc(cv.protection_expires_at)
        ) as item
      from public.crm_conversions cv
      join public.crm_care_cycles c
        on c.care_cycle_id = cv.care_cycle_id
      join public.crm_contacts ct
        on ct.contact_id = cv.contact_id
      join public.worker_profiles wp
        on wp.worker_id = coalesce(public.crm__internal_resolve_root_worker_id(cv.worker_id), cv.worker_id)
      left join public.direct_entry_projects prj
        on prj.project_id = cv.target_project_id
     where cv.status = 'WAITING_ENTRY'
       and cv.match_tier = 'TIER1_WORKER_ID'
       and cv.candidate_entry_id is null
       and cv.worker_id is not null
       and cv.target_project_id is not null
       and c.queue_state <> 'CLOSED'
       and not coalesce(c.archived_to_stop_care, false)
       and (v_project_id is null or cv.target_project_id = v_project_id)
       and (v_is_global_admin or cv.target_project_id = any(v_managed_project_ids))
    ) sub;

  return pg_catalog.jsonb_build_object(
    'total_count', pg_catalog.jsonb_array_length(v_items),
    'items', v_items
  );
end;
$function$;

revoke all on function public.crm_list_pm_pending_handoffs_v1(uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_list_pm_pending_handoffs_v1(uuid, uuid, text)
  to service_role;

-- 5B. crm_reject_pm_handoff_v1 (5 args, VOLATILE):
--     - Strictly requires active internal PM of conv.target_project_id OR global entry_admin/Full Admin
--     - Rejects external, disabled, BoD-only, non-PM, or PM of a different project with PT403
--     - Lock order: (1) crm_care_cycles -> (2) crm_conversions
--     - Sets conversion status='REJECTED', reconcile_reason=v_reason, moves open cycle to CONTACTING,
--       and notifies assigned advisor with PROJECT_HANDOFF_REJECTED (/crm/leads)
create or replace function public.crm_reject_pm_handoff_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_conversion_id uuid,
  p_reason text,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_user public.direct_entry_app_users%rowtype;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_auth_date date := public.direct_entry_authorization_date();
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'REJECT_PM_HANDOFF';
  v_reason text := nullif(pg_catalog.btrim(p_reason), '');
  v_is_global_admin boolean := false;
  v_hash text;
  v_replayed jsonb;
  v_lock_cycle_id uuid;
  v_cycle public.crm_care_cycles%rowtype;
  v_conv public.crm_conversions%rowtype;
  v_recipient_app_user_id uuid;
  v_recipient_ok boolean := false;
  v_contact_name text;
  v_worker_code text;
  v_project_name text;
  v_pm_display_name text;
  v_notif_event_key text;
  v_notif_title text;
  v_notif_body text;
begin
  if p_auth_subject is null or p_app_user_id is null then
    perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
  end if;

  select u.*
    into v_user
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id
     and u.auth_subject = p_auth_subject;

  if not found then
    perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
  end if;

  if not v_user.enabled
     or public.direct_entry_authz__internal_is_external_account(p_app_user_id)
     or public.crm__internal_is_bod_viewer_only(p_app_user_id) then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  v_is_global_admin :=
    public.crm__internal_is_full_admin(p_app_user_id)
    or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_admin', 'ALL', null);

  if not v_is_global_admin
     and not public.crm__internal_is_any_active_project_manager(p_app_user_id, v_auth_date) then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  if p_conversion_id is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_reason is null
     or pg_catalog.char_length(v_reason) not between 3 and 500
     or v_reason ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]' then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'conversion_id', p_conversion_id,
      'reason', v_reason
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  select cv.care_cycle_id
    into v_lock_cycle_id
    from public.crm_conversions cv
   where cv.conversion_id = p_conversion_id;

  if not found then
    raise exception 'CONVERSION_NOT_FOUND' using errcode = 'P0002';
  end if;

  -- Canonical lock order: (1) crm_care_cycles -> (2) crm_conversions
  select c.*
    into v_cycle
    from public.crm_care_cycles c
   where c.care_cycle_id = v_lock_cycle_id
   for update;

  select cv.*
    into v_conv
    from public.crm_conversions cv
   where cv.conversion_id = p_conversion_id
   for update;

  if not found then
    raise exception 'CONVERSION_NOT_FOUND' using errcode = 'P0002';
  end if;

  -- Project-scoped PM authority check BEFORE status check (prevents cross-project state oracle)
  if not v_is_global_admin then
    if v_conv.target_project_id is null
       or not public.salary_advance__internal_is_effective_project_manager(
            p_app_user_id,
            v_conv.target_project_id,
            v_auth_date
          ) then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
  end if;

  if v_conv.status <> 'WAITING_ENTRY'
     or v_conv.match_tier <> 'TIER1_WORKER_ID'
     or v_conv.candidate_entry_id is not null then
    raise exception 'HANDOFF_NOT_PENDING' using errcode = 'PT409';
  end if;

  update public.crm_conversions cv
     set status = 'REJECTED',
         reconciled_by_app_user_id = p_app_user_id,
         reconcile_reason = v_reason,
         reconciled_at = v_now,
         version = cv.version + 1,
         updated_at = v_now
   where cv.conversion_id = p_conversion_id
   returning * into v_conv;

  if v_cycle.queue_state <> 'CLOSED' then
    update public.crm_care_cycles c
       set stage = 'CONTACTING',
           version = c.version + 1,
           updated_at = v_now
     where c.care_cycle_id = v_cycle.care_cycle_id
     returning * into v_cycle;
  end if;

  v_recipient_app_user_id := coalesce(v_cycle.assigned_app_user_id, v_conv.marketing_owner_app_user_id);
  if v_recipient_app_user_id is not null then
    select exists (
      select 1
        from public.direct_entry_app_users ru
       where ru.app_user_id = v_recipient_app_user_id
         and ru.enabled = true
         and not public.direct_entry_authz__internal_is_external_account(ru.app_user_id)
         and not public.crm__internal_is_bod_viewer_only(ru.app_user_id)
    ) into v_recipient_ok;
  end if;

  if v_recipient_ok then
    select
      coalesce(nullif(pg_catalog.btrim(wp.display_name), ''), nullif(pg_catalog.btrim(ct.full_name), ''), 'Ứng viên'),
      wp.worker_code
      into v_contact_name, v_worker_code
      from public.crm_contacts ct
      left join public.worker_profiles wp
        on wp.worker_id = coalesce(public.crm__internal_resolve_root_worker_id(v_conv.worker_id), v_conv.worker_id)
     where ct.contact_id = v_cycle.contact_id;

    select coalesce(prj.display_name, v_conv.target_project_id)
      into v_project_name
      from public.direct_entry_projects prj
     where prj.project_id = v_conv.target_project_id;

    v_pm_display_name := coalesce(
      public.crm__internal_resolve_user_display_name(p_app_user_id),
      'QLDA'
    );

    v_notif_event_key := 'handoff_rejected:' || v_conv.conversion_id::text || ':v:' || v_conv.version::text;
    v_notif_title := pg_catalog.left(
      'QLDA trả lại bàn giao: ' || coalesce(v_contact_name, 'Ứng viên')
      || case when v_worker_code is not null then ' (' || v_worker_code || ')' else '' end
      || ' — ' || coalesce(v_project_name, v_conv.target_project_id, 'Dự án'),
      300
    );
    v_notif_body := pg_catalog.left(
      v_pm_display_name || ' đã trả lại hồ sơ bàn giao của ứng viên '
      || coalesce(v_contact_name, 'Ứng viên')
      || case when v_worker_code is not null then ' (' || v_worker_code || ')' else '' end
      || ' tại dự án ' || coalesce(v_project_name, v_conv.target_project_id, 'Dự án')
      || '. Lý do: ' || v_reason,
      2000
    );

    insert into public.crm_notifications (
      recipient_app_user_id, kind, event_key,
      care_cycle_id, project_id,
      title, body, deep_link_path
    ) values (
      v_recipient_app_user_id,
      'PROJECT_HANDOFF_REJECTED',
      v_notif_event_key,
      v_cycle.care_cycle_id,
      v_conv.target_project_id,
      v_notif_title,
      v_notif_body,
      '/crm/leads'
    )
    on conflict (recipient_app_user_id, event_key) do update
      set care_cycle_id = excluded.care_cycle_id,
          project_id = excluded.project_id,
          title = excluded.title,
          body = excluded.body,
          deep_link_path = excluded.deep_link_path,
          read_at = null;
  end if;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'conversion_id', v_conv.conversion_id,
      'care_cycle_id', v_cycle.care_cycle_id,
      'status', 'REJECTED',
      'reason', v_reason,
      'cycle_stage', v_cycle.stage
    )
  );
end;
$function$;

revoke all on function public.crm_reject_pm_handoff_v1(uuid, uuid, uuid, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_reject_pm_handoff_v1(uuid, uuid, uuid, text, text)
  to service_role;

-- =============================================================================
-- SECTION 6: Strict Security, Schema, Overload & Data-Hygiene Postcheck
-- =============================================================================

do $postcheck$
declare
  v_target_owner_oid oid;
  v_target_owner text;
  v_can_set_owner boolean;
  v_overload_names text;
  v_actual_public_crm_rpc_count integer;
  v_sig text;
  v_oid oid;
  v_rec record;
  v_touched_public_rpcs text[] := array[
    'public.crm_get_care_cycle_detail_v1(uuid, uuid, uuid)',
    'public.crm_get_conversation_thread_v1(uuid, uuid, uuid, uuid, uuid, integer)',
    'public.crm_upsert_appointment_v1(uuid, uuid, uuid, uuid, integer, text, text, timestamp with time zone, text, uuid, text, text, text)',
    'public.crm_link_tier1_worker_conversion_v1(uuid, uuid, uuid, uuid, text, text, text)',
    'public.crm_convert_tier1_by_cccd_v1(uuid, uuid, uuid, text, text, date, text, text, text, text, text, text)',
    'public.crm_list_pm_pending_handoffs_v1(uuid, uuid, text)',
    'public.crm_reject_pm_handoff_v1(uuid, uuid, uuid, text, text)'
  ];
begin
  select c.relowner, r.rolname
    into v_target_owner_oid, v_target_owner
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entries'::pg_catalog.regclass;

  if v_target_owner_oid is null or v_target_owner is null then
    raise exception 'CRM QLDA Handoff postcheck failed: public.direct_entries owner missing' using errcode = '55000';
  end if;

  v_can_set_owner := pg_catalog.pg_has_role(current_user, v_target_owner_oid, 'SET');

  -- 1. Verify schema constraints & column additions
  if not exists (
    select 1
      from pg_catalog.pg_constraint con
     where con.conrelid = 'public.crm_notifications'::pg_catalog.regclass
       and con.conname = 'crm_notifications_kind_chk'
       and pg_catalog.pg_get_constraintdef(con.oid) like '%PROJECT_HANDOFF%'
       and pg_catalog.pg_get_constraintdef(con.oid) like '%PROJECT_HANDOFF_REJECTED%'
  ) then
    raise exception 'CRM QLDA Handoff postcheck failed: crm_notifications_kind_chk missing handoff kinds' using errcode = '55000';
  end if;

  if not exists (
    select 1
      from pg_catalog.pg_constraint con
     where con.conrelid = 'public.crm_conversions'::pg_catalog.regclass
       and con.conname = 'crm_conversions_status_chk'
       and pg_catalog.pg_get_constraintdef(con.oid) like '%REJECTED%'
  ) then
    raise exception 'CRM QLDA Handoff postcheck failed: crm_conversions_status_chk missing REJECTED' using errcode = '55000';
  end if;

  if not exists (
    select 1
      from pg_catalog.pg_attribute a
     where a.attrelid = 'public.crm_conversions'::pg_catalog.regclass
       and a.attname = 'handoff_note'
       and a.attnum > 0
       and not a.attisdropped
  ) then
    raise exception 'CRM QLDA Handoff postcheck failed: missing crm_conversions.handoff_note column' using errcode = '55000';
  end if;

  if not exists (
    select 1
      from pg_catalog.pg_constraint con
     where con.conrelid = 'public.crm_conversions'::pg_catalog.regclass
       and con.conname = 'crm_conversions_handoff_note_chk'
  ) then
    raise exception 'CRM QLDA Handoff postcheck failed: missing crm_conversions_handoff_note_chk' using errcode = '55000';
  end if;

  if pg_catalog.to_regclass('public.crm_conversions_waiting_handoff_project_idx') is null then
    raise exception 'CRM QLDA Handoff postcheck failed: missing crm_conversions_waiting_handoff_project_idx' using errcode = '55000';
  end if;

  -- 2. Verify Item 4.1 cleanup: ZERO open PM assignments for inactive recruiters
  if exists (
    select 1
      from public.direct_entry_project_manager_assignments a
      join public.recruiters r on r.recruiter_id = a.manager_recruiter_id
     where r.active = false
       and a.valid_to is null
       and a.revoked_at is null
  ) then
    raise exception 'CRM QLDA Handoff postcheck failed: orphaned inactive-recruiter PM assignment still open' using errcode = '55000';
  end if;

  -- 3. Verify ZERO PGRST203 overloads across ALL public.crm_* routines & EXACT 58 public crm_* RPCs
  select pg_catalog.string_agg(ov.proname, ', ' order by ov.proname)
    into v_overload_names
    from (
      select p.proname
        from pg_catalog.pg_proc p
        join pg_catalog.pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public'
         and p.proname like 'crm\_%' escape '\'
       group by p.proname
      having pg_catalog.count(*) > 1
    ) ov;

  if v_overload_names is not null then
    raise exception 'CRM QLDA Handoff postcheck failed: PGRST203 overloads detected on %', v_overload_names using errcode = '55000';
  end if;

  select pg_catalog.count(*)::integer
    into v_actual_public_crm_rpc_count
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname like 'crm\_%' escape '\'
     and p.proname not like 'crm\_\_internal\_%' escape '\';

  if v_actual_public_crm_rpc_count < 58 then
    raise exception 'CRM QLDA Handoff postcheck failed: expected at least 58 public crm_* RPCs, found %',
      v_actual_public_crm_rpc_count
      using errcode = '55000';
  end if;

  -- 4. Verify all touched/new public RPCs: owner aligned, SECURITY DEFINER, search_path, contract markers
  foreach v_sig in array v_touched_public_rpcs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'CRM QLDA Handoff postcheck failed: missing RPC %', v_sig using errcode = '55000';
    end if;

    select p.proowner, p.prosecdef, p.proconfig, p.proacl, p.prosrc
      into v_rec
      from pg_catalog.pg_proc p
     where p.oid = v_oid;

    if v_can_set_owner and v_rec.proowner is distinct from v_target_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_target_owner);
      select p.proowner, p.prosecdef, p.proconfig, p.proacl, p.prosrc
        into v_rec
        from pg_catalog.pg_proc p
       where p.oid = v_oid;
    end if;

    if v_can_set_owner and v_rec.proowner is distinct from v_target_owner_oid then
      raise exception 'CRM QLDA Handoff postcheck failed: owner mismatch on %', v_sig using errcode = '55000';
    end if;

    if not coalesce(v_rec.prosecdef, false)
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[]))) then
      raise exception 'CRM QLDA Handoff postcheck failed: SECURITY DEFINER / search_path invalid on %', v_sig using errcode = '55000';
    end if;

    if v_sig like 'public.crm_get_care_cycle_detail_v1(%'
       or v_sig like 'public.crm_get_conversation_thread_v1(%' then
      if v_rec.prosrc not like '%linked_worker_profile%'
         or v_rec.prosrc not like '%crm__internal_resolve_user_display_name%' then
        raise exception 'CRM QLDA Handoff postcheck failed: Item 2 / display-name marker missing on %', v_sig using errcode = '55000';
      end if;
    elsif v_sig like 'public.crm_link_tier1_worker_conversion_v1(%' then
      if v_rec.prosrc not like '%TARGET_PROJECT_REQUIRED%'
         or v_rec.prosrc not like '%PROJECT_HANDOFF%'
         or v_rec.prosrc not like '%crm__internal_entry_eligible_for_cycle%'
         or v_rec.prosrc not like '%crm__internal_resolve_user_display_name%' then
        raise exception 'CRM QLDA Handoff postcheck failed: handoff marker missing on %', v_sig using errcode = '55000';
      end if;
    end if;
  end loop;

  -- 5. Verify ALL 58 public crm_* RPCs have service_role EXECUTE ONLY
  for v_rec in
    select p.oid, p.oid::pg_catalog.regprocedure::text as sig, p.proowner, p.proacl
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname like 'crm\_%' escape '\'
       and p.proname not like 'crm\_\_internal\_%' escape '\'
     order by p.oid::pg_catalog.regprocedure::text asc
  loop
    if not pg_catalog.has_function_privilege('service_role', v_rec.oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_rec.oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_rec.oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_rec.oid, 'EXECUTE')
       or exists (
         select 1
           from pg_catalog.aclexplode(coalesce(v_rec.proacl, pg_catalog.acldefault('f', v_rec.proowner))) a
          where a.grantee = 0 and a.privilege_type = 'EXECUTE'
       ) then
      raise exception 'CRM QLDA Handoff postcheck failed: public RPC ACL invalid on %', v_rec.sig using errcode = '55000';
    end if;
  end loop;

  -- 6. Verify ALL crm__internal_* functions: owner aligned, safe search_path, ZERO execute grants
  for v_rec in
    select p.oid, p.oid::pg_catalog.regprocedure::text as sig, p.proowner, p.prosecdef, p.proconfig, p.proacl
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname like 'crm\_\_internal\_%' escape '\'
     order by p.oid::pg_catalog.regprocedure::text asc
  loop
    if v_can_set_owner and v_rec.proowner is distinct from v_target_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_rec.sig, v_target_owner);
      select p.proowner, p.proacl
        into v_rec.proowner, v_rec.proacl
        from pg_catalog.pg_proc p
       where p.oid = v_rec.oid;
    end if;

    if v_can_set_owner and v_rec.proowner is distinct from v_target_owner_oid then
      raise exception 'CRM QLDA Handoff postcheck failed: owner mismatch on internal %', v_rec.sig using errcode = '55000';
    end if;

    if v_rec.prosecdef
       and not (
         'search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[]))
         or 'search_path=pg_catalog' = any(coalesce(v_rec.proconfig, array[]::text[]))
       ) then
      raise exception 'CRM QLDA Handoff postcheck failed: unsafe search_path on internal %', v_rec.sig using errcode = '55000';
    end if;

    if pg_catalog.has_function_privilege('service_role', v_rec.oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_rec.oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_rec.oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_rec.oid, 'EXECUTE')
       or exists (
         select 1
           from pg_catalog.aclexplode(coalesce(v_rec.proacl, pg_catalog.acldefault('f', v_rec.proowner))) a
          where a.grantee = 0 and a.privilege_type = 'EXECUTE'
       ) then
      raise exception 'CRM QLDA Handoff postcheck failed: internal function % has non-zero EXECUTE grant', v_rec.sig using errcode = '55000';
    end if;
  end loop;

  -- 7. Verify worker_identity__internal_can_view_profile: owner aligned, SECURITY DEFINER, search_path, 0 grants
  v_oid := pg_catalog.to_regprocedure('public.worker_identity__internal_can_view_profile(uuid, uuid, uuid)');
  if v_oid is null then
    raise exception 'CRM QLDA Handoff postcheck failed: missing worker_identity__internal_can_view_profile' using errcode = '55000';
  end if;

  select p.proowner, p.prosecdef, p.proconfig, p.proacl, p.prosrc
    into v_rec
    from pg_catalog.pg_proc p
   where p.oid = v_oid;

  if v_can_set_owner and v_rec.proowner is distinct from v_target_owner_oid then
    execute pg_catalog.format(
      'alter function public.worker_identity__internal_can_view_profile(uuid, uuid, uuid) owner to %I',
      v_target_owner
    );
    select p.proowner, p.prosecdef, p.proconfig, p.proacl, p.prosrc
      into v_rec
      from pg_catalog.pg_proc p
     where p.oid = v_oid;
  end if;

  if v_can_set_owner and v_rec.proowner is distinct from v_target_owner_oid then
    raise exception 'CRM QLDA Handoff postcheck failed: owner mismatch on worker_identity__internal_can_view_profile' using errcode = '55000';
  end if;

  if not coalesce(v_rec.prosecdef, false)
     or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[])))
     or v_rec.prosrc not like '%TIER1_WORKER_ID%'
     or v_rec.prosrc not like '%candidate_entry_id is null%' then
    raise exception 'CRM QLDA Handoff postcheck failed: worker_identity__internal_can_view_profile definition invalid' using errcode = '55000';
  end if;

  if pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
     or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
     or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
     or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
     or exists (
       select 1
         from pg_catalog.aclexplode(coalesce(v_rec.proacl, pg_catalog.acldefault('f', v_rec.proowner))) a
        where a.grantee = 0 and a.privilege_type = 'EXECUTE'
     ) then
    raise exception 'CRM QLDA Handoff postcheck failed: worker_identity__internal_can_view_profile has non-zero EXECUTE grant' using errcode = '55000';
  end if;
end
$postcheck$;

commit;

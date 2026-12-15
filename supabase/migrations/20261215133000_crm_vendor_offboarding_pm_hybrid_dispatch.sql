-- =============================================================================
-- Migration #351: CRM Vendor Offboarding -> Nearest Project Manager Hybrid Dispatch
--   - Flow A (Real-time automatic with brake): Vendor OFF with valid phone ->
--     immediate priority assignment to active CRM-eligible PM of last project
--     (PRIORITY_OFFBOARDING_VENDOR_PM, priority window X3 default 7d [1..90],
--      daily auto-assign cap default 15/PM/day [1..200] Asia/Ho_Chi_Minh).
--     Missing phone / disabled toggle / 0 eligible PM / cap reached -> QUEUED.
--   - Flow B (1-click manual on Kho Lead): crm_assign_or_claim_cycles_v3 action
--     ASSIGN_TO_LAST_PROJECT_PM (manager-only, targeted IDs or filter-aware
--     batch 1..200, bypasses auto daily cap, load-balances across >=2 PMs).
--   - Policy read (crm_get_policy_and_presets_v1) + new crm_update_policy_settings_v2
--     (preserves v1 18-arg signature for backward compatibility).
-- (append-only forward migration, strict LF)
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Policy Settings Columns, Check Constraints & Supporting Index
-- =============================================================================

alter table public.crm_policy_settings
  add column if not exists auto_assign_vendor_offboarding_to_pm boolean not null default true,
  add column if not exists vendor_offboarding_pm_priority_days integer not null default 7,
  add column if not exists vendor_offboarding_pm_daily_cap integer not null default 15;

alter table public.crm_policy_settings
  drop constraint if exists crm_policy_settings_vendor_off_pm_priority_days_chk,
  drop constraint if exists crm_policy_settings_vendor_off_pm_daily_cap_chk;

alter table public.crm_policy_settings
  add constraint crm_policy_settings_vendor_off_pm_priority_days_chk
    check (vendor_offboarding_pm_priority_days between 1 and 90),
  add constraint crm_policy_settings_vendor_off_pm_daily_cap_chk
    check (vendor_offboarding_pm_daily_cap between 1 and 200);

alter table public.crm_care_cycles
  drop constraint if exists crm_care_cycles_assignment_origin_chk;

alter table public.crm_care_cycles
  add constraint crm_care_cycles_assignment_origin_chk check (
    assignment_origin is null
    or assignment_origin in (
      'MANUAL_ASSIGN',
      'SELF_CLAIM',
      'PRIORITY_OFFBOARDING_RECRUITER',
      'PRIORITY_WEB_PROJECT_PM',
      'PRIORITY_OFFBOARDING_VENDOR_PM',
      'WEIGHTED_AUTO_DISPATCH',
      'MANUAL_CREATE',
      'INBOX_ASSIGN'
    )
  );

create index if not exists crm_assignment_events_vendor_pm_daily_cap_idx
  on public.crm_assignment_events (to_app_user_id, created_at desc)
  where event_kind = 'PRIORITY_AUTO_ASSIGN'
    and reason = 'PRIORITY_OFFBOARDING_VENDOR_PM';

-- =============================================================================
-- SECTION 2: Internal Resolver for Vendor Offboarding Priority PM (0 grants)
-- =============================================================================

create or replace function public.crm__internal_resolve_vendor_offboarding_priority_pm(
  p_project_id text,
  p_daily_cap integer default null,
  p_in_batch_counts jsonb default '{}'::jsonb
)
returns uuid
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_project_id text := nullif(pg_catalog.btrim(p_project_id), '');
  v_auth_date date := public.direct_entry_authorization_date();
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_cutoff_7d timestamptz := v_now - interval '7 days';
  v_day_start timestamptz := (v_auth_date::timestamp at time zone 'Asia/Ho_Chi_Minh');
  v_day_end timestamptz := ((v_auth_date + 1)::timestamp at time zone 'Asia/Ho_Chi_Minh');
  v_batch jsonb := case
    when p_in_batch_counts is not null and pg_catalog.jsonb_typeof(p_in_batch_counts) = 'object'
      then p_in_batch_counts
    else '{}'::jsonb
  end;
  v_pm_ids uuid[];
  v_pm_count integer;
  v_picked uuid;
begin
  if v_project_id is null then
    return null;
  end if;
  if p_daily_cap is not null and p_daily_cap <= 0 then
    return null;
  end if;

  select coalesce(
    array(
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
       where a.project_id = v_project_id
         and a.is_current = true
         and a.revoked_at is null
         and public.salary_advance__internal_is_effective_project_manager(
               u.app_user_id,
               a.project_id,
               v_auth_date
             )
         and public.crm__internal_user_can_operate_leads(u.app_user_id)
         and (
           p_daily_cap is null
           or (
             (
               select pg_catalog.count(*)::integer
                 from public.crm_assignment_events ev
                where ev.to_app_user_id = u.app_user_id
                  and ev.event_kind = 'PRIORITY_AUTO_ASSIGN'
                  and ev.reason = 'PRIORITY_OFFBOARDING_VENDOR_PM'
                  and ev.created_at >= v_day_start
                  and ev.created_at < v_day_end
             )
             + coalesce(
               case
                 when pg_catalog.jsonb_typeof(v_batch->(u.app_user_id::text)) = 'number'
                   then greatest((v_batch->>(u.app_user_id::text))::integer, 0)
                 else 0
               end,
               0
             )
           ) < p_daily_cap
         )
       order by u.app_user_id asc
    ),
    array[]::uuid[]
  ) into v_pm_ids;

  v_pm_count := coalesce(pg_catalog.array_length(v_pm_ids, 1), 0);
  if v_pm_count = 0 then
    return null;
  end if;

  if v_pm_count = 1 then
    return v_pm_ids[1];
  end if;

  -- Multi-PM soft-load balance directly across eligible project PMs (consistent even if a PM opts out of general weighted pool)
  select pm.app_user_id
    into v_picked
    from (
      select
        uid as app_user_id,
        greatest(coalesce(w.allocation_weight, 1.00)::numeric, 0.01) as eff_weight,
        coalesce(
          case
            when pg_catalog.jsonb_typeof(v_batch->(uid::text)) = 'number'
              then greatest((v_batch->>(uid::text))::integer, 0)
            else 0
          end,
          0
        )::integer as batch_assigned,
        (
          select pg_catalog.count(*)::integer
            from public.crm_care_cycles c
           where c.queue_state = 'ASSIGNED'
             and c.assigned_app_user_id = uid
             and c.next_action_due_at is not null
             and c.next_action_due_at < v_now
        ) as overdue_open,
        (
          select pg_catalog.count(*)::integer
            from public.crm_care_cycles c
           where c.assigned_app_user_id = uid
             and c.assigned_at >= v_cutoff_7d
        ) as assigned_last_7d
      from unnest(v_pm_ids) as uid
      left join public.crm_agent_dispatch_weights w on w.app_user_id = uid
    ) pm
   order by (
     ((pm.assigned_last_7d + pm.batch_assigned)::numeric + 0.35 * pm.overdue_open::numeric) / pm.eff_weight
     + (pg_catalog.random()::numeric * 0.08)
   ) asc,
   pm.app_user_id asc
   limit 1;

  return v_picked;
end;
$function$;

revoke all on function public.crm__internal_resolve_vendor_offboarding_priority_pm(text, integer, jsonb)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 3: Updated Offboarding Trigger (baseline 20261212100000 + Vendor PM X3)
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

  -- Normal OFF flow:
  --   * HRP_DIRECT / HRP_CTV (with phone) -> X1 priority original recruiter
  --   * VENDOR (with phone & policy enabled & project_id present) -> X3 priority PM (with daily cap)
  --   * No phone / disabled / 0 eligible PM / cap reached -> Kho Lead chung (QUEUED)
  v_priority_user_id := null;
  if v_origin_kind <> 'VENDOR'
     and v_phone is not null
     and v_policy.auto_assign_offboarding_to_recruiter then
    v_priority_user_id := public.crm__internal_resolve_offboarding_priority_recruiter(v_rec.recruiter_id);
  elsif v_origin_kind = 'VENDOR'
     and v_phone is not null
     and v_policy.auto_assign_vendor_offboarding_to_pm
     and v_rec.project_id is not null then
    -- Lock every eligible project PM in strict ascending UUID order to prevent cross-project daily-cap races & deadlocks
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
          -- Never fall through to WEIGHTED_AUTO_DISPATCH for VENDOR offboarding leads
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
  -- Fail-open guarantee: CRM trigger must NEVER break operator OFF recording
  when others then
    return null;
end;
$function$;

revoke all on function public.crm__internal_trg_employment_status_offboarding()
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 4: Updated crm_assign_or_claim_cycles_v3 (same 16-arg signature)
--            Adds manager-only action ASSIGN_TO_LAST_PROJECT_PM
-- =============================================================================

create or replace function public.crm_assign_or_claim_cycles_v3(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_action text,
  p_care_cycle_ids uuid[] default null,
  p_target_app_user_id uuid default null,
  p_claim_count integer default null,
  p_reason text default null,
  p_idempotency_key text default null,
  p_pool_bucket text default 'ALL',
  p_source_channel text default null,
  p_offboarding_origin_kind text default null,
  p_project_id text default null,
  p_industrial_park_id uuid default null,
  p_min_off_days integer default null,
  p_only_with_phone boolean default true,
  p_search text default null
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
  v_op text := 'ASSIGN_OR_CLAIM_CYCLES';
  v_action text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_action, '')));
  v_pool_bucket text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_pool_bucket, 'ALL')));
  v_source_channel text := nullif(pg_catalog.upper(pg_catalog.btrim(p_source_channel)), '');
  v_offboarding_origin_kind text := nullif(pg_catalog.upper(pg_catalog.btrim(p_offboarding_origin_kind)), '');
  v_project_id text := nullif(pg_catalog.btrim(p_project_id), '');
  v_only_with_phone boolean := coalesce(p_only_with_phone, true);
  v_search_folded text := nullif(public.crm__internal_fold_vietnamese(p_search), '');
  v_search_digits text := nullif(pg_catalog.regexp_replace(coalesce(p_search, ''), '[^0-9]+', '', 'g'), '');
  v_reason text := nullif(pg_catalog.btrim(p_reason), '');
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_auth_date date := public.direct_entry_authorization_date();
  v_claim_count integer := coalesce(p_claim_count, 1);
  v_dispatch_limit integer := coalesce(p_claim_count, 20);
  v_req_ids uuid[] := coalesce(
    array(select distinct x from unnest(coalesce(p_care_cycle_ids, array[]::uuid[])) as x where x is not null order by 1 asc),
    array[]::uuid[]
  );
  v_req_count integer := coalesce(pg_catalog.array_length(v_req_ids, 1), 0);
  v_target_user_id uuid;
  v_target_person_id uuid;
  v_policy public.crm_policy_settings%rowtype;
  v_cycle public.crm_care_cycles%rowtype;
  v_old_owner_id uuid;
  v_picked_user_id uuid;
  v_proj_id text;
  v_reclaim_due_at timestamptz;
  v_affected uuid[] := array[]::uuid[];
  v_skipped uuid[] := array[]::uuid[];
  v_skipped_no_pm_count integer := 0;
  v_assignments jsonb := '[]'::jsonb;
  v_dispatched_count integer := 0;
  v_locked_count integer := 0;
  v_batch_map jsonb := '{}'::jsonb;
  v_plan_cycle_ids uuid[] := array[]::uuid[];
  v_plan_user_ids uuid[] := array[]::uuid[];
  v_plan_project_ids text[] := array[]::text[];
  v_plan_origin_kinds text[] := array[]::text[];
  v_unassigned_ids uuid[] := array[]::uuid[];
  v_idx integer;
  v_plan_cycle_id uuid;
  v_plan_user_id uuid;
  v_plan_project_id text;
  v_plan_origin_kind text;
  v_plan_origin text;
  v_reclaim_reason text;
  v_is_priority_expired boolean;
  v_hash text;
  v_replayed jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  if v_action not in (
    'CLAIM',
    'ASSIGN',
    'REASSIGN',
    'RECLAIM_EXPIRED',
    'RELEASE_TO_QUEUE',
    'AUTO_DISPATCH_WEIGHTED',
    'ASSIGN_TO_LAST_PROJECT_PM'
  ) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_pool_bucket not in ('ALL', 'GENERAL', 'VENDOR_OFFBOARDING') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_source_channel is not null and v_source_channel not in ('MANUAL', 'WEB_PORTAL', 'ZALO_OA', 'FACEBOOK', 'OFFBOARDING', 'OTHER') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_offboarding_origin_kind is not null and v_offboarding_origin_kind not in ('HRP_DIRECT', 'HRP_CTV', 'VENDOR') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_min_off_days is not null and p_min_off_days not between 0 and 3650 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_reason is not null and pg_catalog.char_length(v_reason) > 500 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  -- Pillar 2: CLAIM when not v_can_manage ALWAYS raises PT403 CRM_FORBIDDEN
  if v_action = 'CLAIM' then
    if not v_can_manage then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
    if v_req_count = 0 and v_claim_count not between 1 and 20 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
    if v_req_count > 50 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
    v_target_user_id := p_app_user_id;
  elsif v_action in ('ASSIGN', 'REASSIGN') then
    if not v_can_manage then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
    if p_target_app_user_id is null or v_req_count not between 1 and 100 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
    if not exists (
      select 1 from public.direct_entry_app_users u
       where u.app_user_id = p_target_app_user_id and u.enabled = true
    ) or public.direct_entry_authz__internal_is_external_account(p_target_app_user_id) then
      raise exception 'CRM_TARGET_USER_INVALID' using errcode = 'PT400';
    end if;
    v_target_user_id := p_target_app_user_id;
  elsif v_action = 'RELEASE_TO_QUEUE' then
    if v_reason is null or pg_catalog.char_length(v_reason) < 3 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
    if v_req_count not between 1 and 50 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
  elsif v_action in ('AUTO_DISPATCH_WEIGHTED', 'ASSIGN_TO_LAST_PROJECT_PM') then
    if not v_can_manage then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
    if v_req_count > 200 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
    if v_req_count = 0 and v_dispatch_limit not between 1 and 200 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
  else
    -- RECLAIM_EXPIRED
    if not v_can_manage then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'action', v_action,
      'pool_bucket', v_pool_bucket,
      'care_cycle_ids', pg_catalog.to_jsonb(v_req_ids),
      'target_app_user_id', v_target_user_id,
      'claim_count', case
        when v_action in ('AUTO_DISPATCH_WEIGHTED', 'ASSIGN_TO_LAST_PROJECT_PM') then v_dispatch_limit
        else v_claim_count
      end,
      'reason', v_reason,
      'source_channel', v_source_channel,
      'offboarding_origin_kind', v_offboarding_origin_kind,
      'project_id', v_project_id,
      'industrial_park_id', p_industrial_park_id,
      'min_off_days', p_min_off_days,
      'only_with_phone', v_only_with_phone,
      'search', v_search_folded
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  if v_target_user_id is not null then
    v_target_person_id := public.crm__internal_resolve_active_person_id(v_target_user_id);
  end if;

  if v_action = 'CLAIM' then
    -- Manager/Admin self-claim only
    if v_req_count > 0 then
      for v_cycle in
        select c.*
          from public.crm_care_cycles c
         where c.care_cycle_id = any(v_req_ids)
           and c.queue_state = 'QUEUED'
           and not c.archived_to_stop_care
           and (
             v_pool_bucket = 'ALL'
             or (v_pool_bucket = 'VENDOR_OFFBOARDING' and c.offboarding_origin_kind = 'VENDOR')
             or (v_pool_bucket = 'GENERAL' and c.offboarding_origin_kind is distinct from 'VENDOR')
           )
         order by c.care_cycle_id asc
         for update skip locked
      loop
        update public.crm_care_cycles c
           set queue_state = 'ASSIGNED',
               assigned_app_user_id = v_target_user_id,
               assigned_person_id = v_target_person_id,
               assigned_at = v_now,
               assignment_origin = 'SELF_CLAIM',
               priority_reclaim_due_at = null,
               version = c.version + 1
         where c.care_cycle_id = v_cycle.care_cycle_id;

        insert into public.crm_assignment_events (
          care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
          actor_app_user_id, reason, created_at
        ) values (
          v_cycle.care_cycle_id, 'SELF_CLAIM', null, v_target_user_id,
          p_app_user_id, v_reason, v_now
        );

        v_affected := array_append(v_affected, v_cycle.care_cycle_id);
      end loop;

      v_skipped := coalesce(
        array(select x from unnest(v_req_ids) as x where not (x = any(v_affected)) order by 1 asc),
        array[]::uuid[]
      );
    else
      for v_cycle in
        select c.*
          from public.crm_care_cycles c
         where c.queue_state = 'QUEUED'
           and not c.archived_to_stop_care
           and (
             v_pool_bucket = 'ALL'
             or (v_pool_bucket = 'VENDOR_OFFBOARDING' and c.offboarding_origin_kind = 'VENDOR')
             or (v_pool_bucket = 'GENERAL' and c.offboarding_origin_kind is distinct from 'VENDOR')
           )
         order by c.reapplied_after_dnc desc,
                  c.latest_source_at asc nulls last,
                  c.created_at asc,
                  c.care_cycle_id asc
         limit v_claim_count
         for update skip locked
      loop
        update public.crm_care_cycles c
           set queue_state = 'ASSIGNED',
               assigned_app_user_id = v_target_user_id,
               assigned_person_id = v_target_person_id,
               assigned_at = v_now,
               assignment_origin = 'SELF_CLAIM',
               priority_reclaim_due_at = null,
               version = c.version + 1
         where c.care_cycle_id = v_cycle.care_cycle_id;

        insert into public.crm_assignment_events (
          care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
          actor_app_user_id, reason, created_at
        ) values (
          v_cycle.care_cycle_id, 'SELF_CLAIM', null, v_target_user_id,
          p_app_user_id, v_reason, v_now
        );

        v_affected := array_append(v_affected, v_cycle.care_cycle_id);
      end loop;
    end if;

  elsif v_action = 'ASSIGN' then
    for v_cycle in
      select c.*
        from public.crm_care_cycles c
       where c.care_cycle_id = any(v_req_ids)
         and c.queue_state = 'QUEUED'
         and not c.archived_to_stop_care
       order by c.care_cycle_id asc
       for update
    loop
      update public.crm_care_cycles c
         set queue_state = 'ASSIGNED',
             assigned_app_user_id = v_target_user_id,
             assigned_person_id = v_target_person_id,
             assigned_at = v_now,
             assignment_origin = 'MANUAL_ASSIGN',
             priority_reclaim_due_at = null,
             version = c.version + 1
       where c.care_cycle_id = v_cycle.care_cycle_id;

      insert into public.crm_assignment_events (
        care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
        actor_app_user_id, reason, created_at
      ) values (
        v_cycle.care_cycle_id, 'MANUAL_ASSIGN', null, v_target_user_id,
        p_app_user_id, v_reason, v_now
      );

      v_affected := array_append(v_affected, v_cycle.care_cycle_id);
    end loop;

    v_skipped := coalesce(
      array(select x from unnest(v_req_ids) as x where not (x = any(v_affected)) order by 1 asc),
      array[]::uuid[]
    );

  elsif v_action = 'REASSIGN' then
    for v_cycle in
      select c.*
        from public.crm_care_cycles c
       where c.care_cycle_id = any(v_req_ids)
         and c.queue_state in ('QUEUED', 'ASSIGNED')
         and not c.archived_to_stop_care
       order by c.care_cycle_id asc
       for update
    loop
      v_old_owner_id := v_cycle.assigned_app_user_id;

      update public.crm_care_cycles c
         set queue_state = 'ASSIGNED',
             previous_assigned_app_user_id = case
               when v_old_owner_id is not null and v_old_owner_id is distinct from v_target_user_id
                 then v_old_owner_id
               else c.previous_assigned_app_user_id
             end,
             assigned_app_user_id = v_target_user_id,
             assigned_person_id = v_target_person_id,
             assigned_at = v_now,
             assignment_origin = 'MANUAL_ASSIGN',
             priority_reclaim_due_at = null,
             stop_care_proposed_at = case
               when v_old_owner_id is distinct from v_target_user_id then null
               else c.stop_care_proposed_at
             end,
             stop_care_proposed_by_app_user_id = case
               when v_old_owner_id is distinct from v_target_user_id then null
               else c.stop_care_proposed_by_app_user_id
             end,
             stop_care_proposed_reason_code = case
               when v_old_owner_id is distinct from v_target_user_id then null
               else c.stop_care_proposed_reason_code
             end,
             stop_care_proposed_note = case
               when v_old_owner_id is distinct from v_target_user_id then null
               else c.stop_care_proposed_note
             end,
             version = c.version + 1
       where c.care_cycle_id = v_cycle.care_cycle_id;

      insert into public.crm_assignment_events (
        care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
        actor_app_user_id, reason, created_at
      ) values (
        v_cycle.care_cycle_id, 'MANUAL_REASSIGN', v_old_owner_id, v_target_user_id,
        p_app_user_id, v_reason, v_now
      );

      v_affected := array_append(v_affected, v_cycle.care_cycle_id);
    end loop;

    v_skipped := coalesce(
      array(select x from unnest(v_req_ids) as x where not (x = any(v_affected)) order by 1 asc),
      array[]::uuid[]
    );

  elsif v_action = 'RELEASE_TO_QUEUE' then
    select p.* into v_policy from public.crm_policy_settings p where p.policy_key = 'DEFAULT';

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

    for v_cycle in
      select c.*
        from public.crm_care_cycles c
       where c.care_cycle_id = any(v_req_ids)
       order by c.care_cycle_id asc
    loop
      if not v_can_manage and v_cycle.assigned_app_user_id is distinct from p_app_user_id then
        raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
      end if;

      if v_cycle.queue_state <> 'ASSIGNED' or v_cycle.archived_to_stop_care then
        v_skipped := array_append(v_skipped, v_cycle.care_cycle_id);
        continue;
      end if;

      v_old_owner_id := v_cycle.assigned_app_user_id;

      update public.crm_care_cycles c
         set queue_state = 'QUEUED',
             previous_assigned_app_user_id = v_old_owner_id,
             assigned_app_user_id = null,
             assigned_person_id = null,
             assigned_at = null,
             assignment_origin = null,
             priority_reclaim_due_at = null,
             stop_care_proposed_at = null,
             stop_care_proposed_by_app_user_id = null,
             stop_care_proposed_reason_code = null,
             stop_care_proposed_note = null,
             last_reclaim_reason = v_reason,
             reclaimed_to_pool_count = c.reclaimed_to_pool_count + 1,
             version = c.version + 1
       where c.care_cycle_id = v_cycle.care_cycle_id;

      insert into public.crm_assignment_events (
        care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
        actor_app_user_id, reason, metadata, created_at
      ) values (
        v_cycle.care_cycle_id,
        'RELEASE_TO_POOL',
        v_old_owner_id,
        null,
        p_app_user_id,
        v_reason,
        pg_catalog.jsonb_build_object('previous_assignment_origin', v_cycle.assignment_origin),
        v_now
      );

      v_affected := array_append(v_affected, v_cycle.care_cycle_id);

      if v_policy.auto_weighted_dispatch_enabled
         and v_cycle.offboarding_origin_kind is distinct from 'VENDOR'
         and exists (
           select 1
             from public.crm_contact_phones cp
            where cp.contact_id = v_cycle.contact_id
              and cp.active = true
         ) then
        v_picked_user_id := public.crm__internal_pick_weighted_agent(v_old_owner_id, null, '{}'::jsonb);
        if v_picked_user_id is not null and v_picked_user_id is distinct from v_old_owner_id then
          update public.crm_care_cycles c
             set queue_state = 'ASSIGNED',
                 assigned_app_user_id = v_picked_user_id,
                 assigned_person_id = public.crm__internal_resolve_active_person_id(v_picked_user_id),
                 assigned_at = v_now,
                 assignment_origin = 'WEIGHTED_AUTO_DISPATCH',
                 priority_reclaim_due_at = null,
                 version = c.version + 1
           where c.care_cycle_id = v_cycle.care_cycle_id;

          insert into public.crm_assignment_events (
            care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
            actor_app_user_id, reason, metadata, created_at
          ) values (
            v_cycle.care_cycle_id,
            'WEIGHTED_AUTO_ASSIGN',
            null,
            v_picked_user_id,
            p_app_user_id,
            'POST_RELEASE_WEIGHTED_DISPATCH',
            pg_catalog.jsonb_build_object('excluded_previous_app_user_id', v_old_owner_id),
            v_now
          );

          v_dispatched_count := v_dispatched_count + 1;
          v_assignments := v_assignments || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object(
              'care_cycle_id', v_cycle.care_cycle_id,
              'from_app_user_id', v_old_owner_id,
              'assigned_app_user_id', v_picked_user_id
            )
          );
        end if;
      end if;
    end loop;

  elsif v_action = 'AUTO_DISPATCH_WEIGHTED' then
    -- Pillar 4: filter-aware dispatch on unified Kho Lead chung (including VENDOR when pool_bucket = 'ALL' or 'VENDOR_OFFBOARDING')
    if v_req_count > 0 then
      for v_cycle in
        select c.*
          from public.crm_care_cycles c
         where c.care_cycle_id = any(v_req_ids)
           and c.queue_state = 'QUEUED'
           and not c.archived_to_stop_care
           and (
             v_pool_bucket = 'ALL'
             or (v_pool_bucket = 'VENDOR_OFFBOARDING' and c.offboarding_origin_kind = 'VENDOR')
             or (v_pool_bucket = 'GENERAL' and c.offboarding_origin_kind is distinct from 'VENDOR')
           )
         order by c.care_cycle_id asc
         for update skip locked
      loop
        v_picked_user_id := public.crm__internal_pick_weighted_agent(
          v_cycle.previous_assigned_app_user_id, null, v_batch_map
        );
        if v_picked_user_id is null then
          v_unassigned_ids := array_append(v_unassigned_ids, v_cycle.care_cycle_id);
        else
          v_batch_map := v_batch_map || pg_catalog.jsonb_build_object(
            v_picked_user_id::text,
            coalesce((v_batch_map->>(v_picked_user_id::text))::integer, 0) + 1
          );
          v_plan_cycle_ids := array_append(v_plan_cycle_ids, v_cycle.care_cycle_id);
          v_plan_user_ids := array_append(v_plan_user_ids, v_picked_user_id);
        end if;
      end loop;
    else
      for v_cycle in
        select c.*
          from public.crm_care_cycles c
          join public.crm_contacts ct
            on ct.contact_id = c.contact_id
          left join public.worker_profiles wp
            on wp.worker_id = ct.worker_id
         where c.queue_state = 'QUEUED'
           and not c.archived_to_stop_care
           and (
             v_pool_bucket = 'ALL'
             or (v_pool_bucket = 'VENDOR_OFFBOARDING' and c.offboarding_origin_kind = 'VENDOR')
             or (v_pool_bucket = 'GENERAL' and c.offboarding_origin_kind is distinct from 'VENDOR')
           )
           and (v_source_channel is null or c.latest_source_channel = v_source_channel)
           and (v_offboarding_origin_kind is null or c.offboarding_origin_kind = v_offboarding_origin_kind)
           and (
             v_project_id is null
             or c.target_project_id = v_project_id
             or c.offboarding_last_project_id = v_project_id
           )
           and (
             p_industrial_park_id is null
             or c.target_industrial_park_id = p_industrial_park_id
             or ct.desired_industrial_park_id = p_industrial_park_id
             or (
               c.target_project_id is not null
               and exists (
                 select 1
                   from public.recruitment_project_briefs b
                  where b.project_id = c.target_project_id
                    and b.industrial_park_id = p_industrial_park_id
               )
             )
             or (
               c.offboarding_last_project_id is not null
               and exists (
                 select 1
                   from public.recruitment_project_briefs b
                  where b.project_id = c.offboarding_last_project_id
                    and b.industrial_park_id = p_industrial_park_id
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
             or (
               v_search_digits is not null
               and pg_catalog.char_length(v_search_digits) >= 3
               and exists (
                 select 1
                   from public.crm_contact_phones cp
                  where cp.contact_id = ct.contact_id
                    and cp.active = true
                    and cp.phone_normalized like '%' || v_search_digits || '%'
               )
             )
           )
         order by c.reapplied_after_dnc desc,
                  c.latest_source_at asc nulls last,
                  c.created_at asc,
                  c.care_cycle_id asc
         limit v_dispatch_limit
         for update of c skip locked
      loop
        v_picked_user_id := public.crm__internal_pick_weighted_agent(
          v_cycle.previous_assigned_app_user_id, null, v_batch_map
        );
        if v_picked_user_id is null then
          v_unassigned_ids := array_append(v_unassigned_ids, v_cycle.care_cycle_id);
        else
          v_batch_map := v_batch_map || pg_catalog.jsonb_build_object(
            v_picked_user_id::text,
            coalesce((v_batch_map->>(v_picked_user_id::text))::integer, 0) + 1
          );
          v_plan_cycle_ids := array_append(v_plan_cycle_ids, v_cycle.care_cycle_id);
          v_plan_user_ids := array_append(v_plan_user_ids, v_picked_user_id);
        end if;
      end loop;
    end if;

    for v_idx in 1..coalesce(pg_catalog.array_length(v_plan_cycle_ids, 1), 0) loop
      v_plan_cycle_id := v_plan_cycle_ids[v_idx];
      v_plan_user_id := v_plan_user_ids[v_idx];

      update public.crm_care_cycles c
         set queue_state = 'ASSIGNED',
             assigned_app_user_id = v_plan_user_id,
             assigned_person_id = public.crm__internal_resolve_active_person_id(v_plan_user_id),
             assigned_at = v_now,
             assignment_origin = 'WEIGHTED_AUTO_DISPATCH',
             priority_reclaim_due_at = null,
             version = c.version + 1
       where c.care_cycle_id = v_plan_cycle_id;

      insert into public.crm_assignment_events (
        care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
        actor_app_user_id, reason, created_at
      ) values (
        v_plan_cycle_id,
        'WEIGHTED_AUTO_ASSIGN',
        null,
        v_plan_user_id,
        p_app_user_id,
        coalesce(v_reason, 'AUTO_DISPATCH_WEIGHTED'),
        v_now
      );

      v_affected := array_append(v_affected, v_plan_cycle_id);
      v_dispatched_count := v_dispatched_count + 1;
      v_assignments := v_assignments || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'care_cycle_id', v_plan_cycle_id,
          'assigned_app_user_id', v_plan_user_id
        )
      );
    end loop;

    if v_req_count > 0 then
      v_skipped := coalesce(
        array(select x from unnest(v_req_ids) as x where not (x = any(v_affected)) order by 1 asc),
        array[]::uuid[]
      );
    else
      v_skipped := v_unassigned_ids;
    end if;

  elsif v_action = 'ASSIGN_TO_LAST_PROJECT_PM' then
    -- Manual 1-click dispatch to nearest project PM (bypasses auto daily_cap, balances across 2+ PMs via v_batch_map)
    select p.* into v_policy from public.crm_policy_settings p where p.policy_key = 'DEFAULT';
    v_reclaim_due_at := v_now + pg_catalog.make_interval(days => v_policy.vendor_offboarding_pm_priority_days);

    if v_req_count > 0 then
      for v_cycle in
        select c.*
          from public.crm_care_cycles c
         where c.care_cycle_id = any(v_req_ids)
           and c.queue_state = 'QUEUED'
           and not c.archived_to_stop_care
           and (
             v_pool_bucket = 'ALL'
             or (v_pool_bucket = 'VENDOR_OFFBOARDING' and c.offboarding_origin_kind = 'VENDOR')
             or (v_pool_bucket = 'GENERAL' and c.offboarding_origin_kind is distinct from 'VENDOR')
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
         order by c.care_cycle_id asc
         for update skip locked
      loop
        v_proj_id := coalesce(v_cycle.offboarding_last_project_id, v_cycle.target_project_id);
        v_picked_user_id := public.crm__internal_resolve_vendor_offboarding_priority_pm(
          v_proj_id, null, v_batch_map
        );
        if v_picked_user_id is null then
          v_unassigned_ids := array_append(v_unassigned_ids, v_cycle.care_cycle_id);
          v_skipped_no_pm_count := v_skipped_no_pm_count + 1;
        else
          v_batch_map := v_batch_map || pg_catalog.jsonb_build_object(
            v_picked_user_id::text,
            coalesce((v_batch_map->>(v_picked_user_id::text))::integer, 0) + 1
          );
          v_plan_cycle_ids := array_append(v_plan_cycle_ids, v_cycle.care_cycle_id);
          v_plan_user_ids := array_append(v_plan_user_ids, v_picked_user_id);
          v_plan_project_ids := array_append(v_plan_project_ids, v_proj_id);
          v_plan_origin_kinds := array_append(v_plan_origin_kinds, v_cycle.offboarding_origin_kind);
        end if;
      end loop;
    else
      for v_cycle in
        select c.*
          from public.crm_care_cycles c
          join public.crm_contacts ct
            on ct.contact_id = c.contact_id
          left join public.worker_profiles wp
            on wp.worker_id = ct.worker_id
         where c.queue_state = 'QUEUED'
           and not c.archived_to_stop_care
           and (
             v_pool_bucket = 'ALL'
             or (v_pool_bucket = 'VENDOR_OFFBOARDING' and c.offboarding_origin_kind = 'VENDOR')
             or (v_pool_bucket = 'GENERAL' and c.offboarding_origin_kind is distinct from 'VENDOR')
           )
           and (v_source_channel is null or c.latest_source_channel = v_source_channel)
           and (v_offboarding_origin_kind is null or c.offboarding_origin_kind = v_offboarding_origin_kind)
           and (
             v_project_id is null
             or c.target_project_id = v_project_id
             or c.offboarding_last_project_id = v_project_id
           )
           and (
             p_industrial_park_id is null
             or c.target_industrial_park_id = p_industrial_park_id
             or ct.desired_industrial_park_id = p_industrial_park_id
             or (
               c.target_project_id is not null
               and exists (
                 select 1
                   from public.recruitment_project_briefs b
                  where b.project_id = c.target_project_id
                    and b.industrial_park_id = p_industrial_park_id
               )
             )
             or (
               c.offboarding_last_project_id is not null
               and exists (
                 select 1
                   from public.recruitment_project_briefs b
                  where b.project_id = c.offboarding_last_project_id
                    and b.industrial_park_id = p_industrial_park_id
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
             or (
               v_search_digits is not null
               and pg_catalog.char_length(v_search_digits) >= 3
               and exists (
                 select 1
                   from public.crm_contact_phones cp
                  where cp.contact_id = ct.contact_id
                    and cp.active = true
                    and cp.phone_normalized like '%' || v_search_digits || '%'
               )
             )
           )
         order by c.reapplied_after_dnc desc,
                  c.latest_source_at asc nulls last,
                  c.created_at asc,
                  c.care_cycle_id asc
         limit greatest(v_dispatch_limit * 10, 500)
         for update of c skip locked
      loop
        v_proj_id := coalesce(v_cycle.offboarding_last_project_id, v_cycle.target_project_id);
        v_picked_user_id := public.crm__internal_resolve_vendor_offboarding_priority_pm(
          v_proj_id, null, v_batch_map
        );
        if v_picked_user_id is null then
          v_unassigned_ids := array_append(v_unassigned_ids, v_cycle.care_cycle_id);
          v_skipped_no_pm_count := v_skipped_no_pm_count + 1;
        else
          v_batch_map := v_batch_map || pg_catalog.jsonb_build_object(
            v_picked_user_id::text,
            coalesce((v_batch_map->>(v_picked_user_id::text))::integer, 0) + 1
          );
          v_plan_cycle_ids := array_append(v_plan_cycle_ids, v_cycle.care_cycle_id);
          v_plan_user_ids := array_append(v_plan_user_ids, v_picked_user_id);
          v_plan_project_ids := array_append(v_plan_project_ids, v_proj_id);
          v_plan_origin_kinds := array_append(v_plan_origin_kinds, v_cycle.offboarding_origin_kind);
          exit when coalesce(pg_catalog.array_length(v_plan_cycle_ids, 1), 0) >= v_dispatch_limit;
        end if;
      end loop;
    end if;

    for v_idx in 1..coalesce(pg_catalog.array_length(v_plan_cycle_ids, 1), 0) loop
      v_plan_cycle_id := v_plan_cycle_ids[v_idx];
      v_plan_user_id := v_plan_user_ids[v_idx];
      v_plan_project_id := v_plan_project_ids[v_idx];
      v_plan_origin_kind := v_plan_origin_kinds[v_idx];
      v_plan_origin := case
        when v_plan_origin_kind = 'VENDOR' then 'PRIORITY_OFFBOARDING_VENDOR_PM'
        else 'PRIORITY_WEB_PROJECT_PM'
      end;

      update public.crm_care_cycles c
         set queue_state = 'ASSIGNED',
             assigned_app_user_id = v_plan_user_id,
             assigned_person_id = public.crm__internal_resolve_active_person_id(v_plan_user_id),
             assigned_at = v_now,
             assignment_origin = v_plan_origin,
             priority_reclaim_due_at = v_reclaim_due_at,
             version = c.version + 1
       where c.care_cycle_id = v_plan_cycle_id;

      insert into public.crm_assignment_events (
        care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
        actor_app_user_id, reason, metadata, created_at
      ) values (
        v_plan_cycle_id,
        'MANUAL_ASSIGN',
        null,
        v_plan_user_id,
        p_app_user_id,
        coalesce(v_reason, 'MANUAL_ASSIGN_LAST_PROJECT_PM'),
        pg_catalog.jsonb_build_object(
          'project_id', v_plan_project_id,
          'priority_days', v_policy.vendor_offboarding_pm_priority_days,
          'assignment_origin', v_plan_origin,
          'offboarding_origin_kind', v_plan_origin_kind
        ),
        v_now
      );

      v_affected := array_append(v_affected, v_plan_cycle_id);
      v_dispatched_count := v_dispatched_count + 1;
      v_assignments := v_assignments || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'care_cycle_id', v_plan_cycle_id,
          'project_id', v_plan_project_id,
          'assigned_app_user_id', v_plan_user_id,
          'assignment_origin', v_plan_origin,
          'priority_reclaim_due_at', public.crm__internal_iso_utc(v_reclaim_due_at)
        )
      );
    end loop;

    if v_req_count > 0 then
      v_skipped := coalesce(
        array(select x from unnest(v_req_ids) as x where not (x = any(v_affected)) order by 1 asc),
        array[]::uuid[]
      );
    else
      v_skipped := v_unassigned_ids;
    end if;

  else
    -- RECLAIM_EXPIRED
    select p.* into v_policy from public.crm_policy_settings p where p.policy_key = 'DEFAULT';

    for v_cycle in
      select c.*
        from public.crm_care_cycles c
       where c.queue_state = 'ASSIGNED'
         and not c.archived_to_stop_care
         and c.stage <> 'CONVERTED'
         and (v_req_count = 0 or c.care_cycle_id = any(v_req_ids))
         and not exists (
           select 1 from public.crm_conversions cv
            where cv.care_cycle_id = c.care_cycle_id
              and cv.status in ('CONFIRMED', 'WAITING_ENTRY')
         )
         and (
           (c.priority_reclaim_due_at is not null and c.priority_reclaim_due_at <= v_now)
           or (
             c.priority_reclaim_due_at is null
             and c.first_attempt_at is null
             and c.assigned_at + pg_catalog.make_interval(hours => v_policy.unworked_reclaim_hours) <= v_now
           )
           or (
             c.priority_reclaim_due_at is null
             and public.crm__internal_cycle_protection_expires_at(c.care_cycle_id) <= v_now
           )
         )
       order by c.care_cycle_id asc
       for update skip locked
    loop
      v_old_owner_id := v_cycle.assigned_app_user_id;
      v_is_priority_expired := (
        v_cycle.priority_reclaim_due_at is not null
        and v_cycle.priority_reclaim_due_at <= v_now
      );
      v_reclaim_reason := pg_catalog.left(
        coalesce(
          v_reason,
          case
            when v_is_priority_expired
              then 'PRIORITY_WINDOW_EXPIRED:' || coalesce(v_cycle.assignment_origin, 'PRIORITY')
            else 'UNWORKED_OR_PROTECTION_EXPIRED'
          end
        ),
        500
      );

      update public.crm_care_cycles c
         set queue_state = 'QUEUED',
             previous_assigned_app_user_id = v_old_owner_id,
             assigned_app_user_id = null,
             assigned_person_id = null,
             assigned_at = null,
             assignment_origin = null,
             priority_reclaim_due_at = null,
             stop_care_proposed_at = null,
             stop_care_proposed_by_app_user_id = null,
             stop_care_proposed_reason_code = null,
             stop_care_proposed_note = null,
             last_reclaim_reason = v_reclaim_reason,
             reclaimed_to_pool_count = c.reclaimed_to_pool_count + 1,
             version = c.version + 1
       where c.care_cycle_id = v_cycle.care_cycle_id;

      insert into public.crm_assignment_events (
        care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
        actor_app_user_id, reason, metadata, created_at
      ) values (
        v_cycle.care_cycle_id,
        case when v_is_priority_expired then 'RECLAIM_PRIORITY_EXPIRED' else 'RECLAIM_UNWORKED_EXPIRED' end,
        v_old_owner_id,
        null,
        p_app_user_id,
        v_reclaim_reason,
        pg_catalog.jsonb_build_object(
          'previous_assignment_origin', v_cycle.assignment_origin,
          'priority_reclaim_due_at', public.crm__internal_iso_utc(v_cycle.priority_reclaim_due_at)
        ),
        v_now
      );

      v_affected := array_append(v_affected, v_cycle.care_cycle_id);

      if v_is_priority_expired
         and v_policy.auto_weighted_dispatch_enabled
         and v_cycle.offboarding_origin_kind is distinct from 'VENDOR'
         and exists (
           select 1
             from public.crm_contact_phones cp
            where cp.contact_id = v_cycle.contact_id
              and cp.active = true
         ) then
        v_picked_user_id := public.crm__internal_pick_weighted_agent(v_old_owner_id, null, '{}'::jsonb);
        if v_picked_user_id is not null and v_picked_user_id is distinct from v_old_owner_id then
          update public.crm_care_cycles c
             set queue_state = 'ASSIGNED',
                 assigned_app_user_id = v_picked_user_id,
                 assigned_person_id = public.crm__internal_resolve_active_person_id(v_picked_user_id),
                 assigned_at = v_now,
                 assignment_origin = 'WEIGHTED_AUTO_DISPATCH',
                 priority_reclaim_due_at = null,
                 version = c.version + 1
           where c.care_cycle_id = v_cycle.care_cycle_id;

          insert into public.crm_assignment_events (
            care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
            actor_app_user_id, reason, metadata, created_at
          ) values (
            v_cycle.care_cycle_id,
            'WEIGHTED_AUTO_ASSIGN',
            null,
            v_picked_user_id,
            p_app_user_id,
            'POST_PRIORITY_RECLAIM_WEIGHTED_DISPATCH',
            pg_catalog.jsonb_build_object('excluded_previous_app_user_id', v_old_owner_id),
            v_now
          );

          v_dispatched_count := v_dispatched_count + 1;
          v_assignments := v_assignments || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object(
              'care_cycle_id', v_cycle.care_cycle_id,
              'from_app_user_id', v_old_owner_id,
              'assigned_app_user_id', v_picked_user_id
            )
          );
        end if;
      end if;
    end loop;

    if v_req_count > 0 then
      v_skipped := coalesce(
        array(select x from unnest(v_req_ids) as x where not (x = any(v_affected)) order by 1 asc),
        array[]::uuid[]
      );
    end if;
  end if;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'action', v_action,
      'affected_count', coalesce(pg_catalog.array_length(v_affected, 1), 0),
      'affected_cycle_ids', pg_catalog.to_jsonb(v_affected),
      'skipped_cycle_ids', pg_catalog.to_jsonb(v_skipped),
      'dispatched_count', v_dispatched_count,
      'skipped_count', coalesce(pg_catalog.array_length(v_skipped, 1), 0),
      'skipped_no_pm_count', v_skipped_no_pm_count,
      'assignments', v_assignments
    )
  );
end;
$function$;

revoke all on function public.crm_assign_or_claim_cycles_v3(
  uuid, uuid, text, uuid[], uuid, integer, text, text, text, text, text, text, uuid, integer, boolean, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_assign_or_claim_cycles_v3(
  uuid, uuid, text, uuid[], uuid, integer, text, text, text, text, text, text, uuid, integer, boolean, text
) to service_role;

-- Update crm_reclaim_expired_priority_cycles_internal_v1 (same 1-arg signature, 0 overloads; baseline 20261211010000)
-- Guard post-reclaim WEIGHTED_AUTO_DISPATCH so phone-less leads NEVER auto-dispatch after priority expiry
create or replace function public.crm_reclaim_expired_priority_cycles_internal_v1(
  p_limit integer default 200
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_policy public.crm_policy_settings%rowtype;
  v_cycle public.crm_care_cycles%rowtype;
  v_prev_owner_id uuid;
  v_reason text;
  v_picked_user_id uuid;
  v_reclaimed_ids uuid[] := array[]::uuid[];
  v_dispatched jsonb := '[]'::jsonb;
begin
  if p_limit is null or p_limit not between 1 and 1000 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  select p.* into v_policy from public.crm_policy_settings p where p.policy_key = 'DEFAULT';

  for v_cycle in
    select c.*
      from public.crm_care_cycles c
     where c.queue_state = 'ASSIGNED'
       and not c.archived_to_stop_care
       and c.priority_reclaim_due_at is not null
       and c.priority_reclaim_due_at <= v_now
       and c.stage <> 'CONVERTED'
       and not exists (
         select 1
           from public.crm_conversions cv
          where cv.care_cycle_id = c.care_cycle_id
            and cv.status in ('CONFIRMED', 'WAITING_ENTRY')
       )
     order by c.priority_reclaim_due_at asc, c.care_cycle_id asc
     limit p_limit
     for update skip locked
  loop
    v_prev_owner_id := v_cycle.assigned_app_user_id;
    v_reason := pg_catalog.left(
      'PRIORITY_WINDOW_EXPIRED:' || coalesce(v_cycle.assignment_origin, 'PRIORITY'),
      500
    );

    update public.crm_care_cycles c
       set queue_state = 'QUEUED',
           previous_assigned_app_user_id = v_prev_owner_id,
           assigned_app_user_id = null,
           assigned_person_id = null,
           assigned_at = null,
           assignment_origin = null,
           priority_reclaim_due_at = null,
           stop_care_proposed_at = null,
           stop_care_proposed_by_app_user_id = null,
           stop_care_proposed_reason_code = null,
           stop_care_proposed_note = null,
           last_reclaim_reason = v_reason,
           reclaimed_to_pool_count = c.reclaimed_to_pool_count + 1,
           version = c.version + 1
     where c.care_cycle_id = v_cycle.care_cycle_id;

    insert into public.crm_assignment_events (
      care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
      actor_app_user_id, reason, metadata, created_at
    ) values (
      v_cycle.care_cycle_id,
      'RECLAIM_PRIORITY_EXPIRED',
      v_prev_owner_id,
      null,
      null,
      v_reason,
      pg_catalog.jsonb_build_object(
        'previous_assignment_origin', v_cycle.assignment_origin,
        'priority_reclaim_due_at', public.crm__internal_iso_utc(v_cycle.priority_reclaim_due_at)
      ),
      v_now
    );

    v_reclaimed_ids := array_append(v_reclaimed_ids, v_cycle.care_cycle_id);

    if v_policy.auto_weighted_dispatch_enabled
       and v_cycle.offboarding_origin_kind is distinct from 'VENDOR'
       and exists (
         select 1
           from public.crm_contact_phones cp
          where cp.contact_id = v_cycle.contact_id
            and cp.active = true
       ) then
      v_picked_user_id := public.crm__internal_pick_weighted_agent(v_prev_owner_id, null, '{}'::jsonb);
      if v_picked_user_id is not null and v_picked_user_id is distinct from v_prev_owner_id then
        update public.crm_care_cycles c
           set queue_state = 'ASSIGNED',
               assigned_app_user_id = v_picked_user_id,
               assigned_person_id = public.crm__internal_resolve_active_person_id(v_picked_user_id),
               assigned_at = v_now,
               assignment_origin = 'WEIGHTED_AUTO_DISPATCH',
               priority_reclaim_due_at = null,
               version = c.version + 1
         where c.care_cycle_id = v_cycle.care_cycle_id;

        insert into public.crm_assignment_events (
          care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
          actor_app_user_id, reason, metadata, created_at
        ) values (
          v_cycle.care_cycle_id,
          'WEIGHTED_AUTO_ASSIGN',
          null,
          v_picked_user_id,
          null,
          'POST_PRIORITY_RECLAIM_WEIGHTED_DISPATCH',
          pg_catalog.jsonb_build_object('excluded_previous_app_user_id', v_prev_owner_id),
          v_now
        );

        v_dispatched := v_dispatched || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'care_cycle_id', v_cycle.care_cycle_id,
            'from_app_user_id', v_prev_owner_id,
            'assigned_app_user_id', v_picked_user_id
          )
        );
      end if;
    end if;
  end loop;

  return pg_catalog.jsonb_build_object(
    'reclaimed_count', coalesce(pg_catalog.array_length(v_reclaimed_ids, 1), 0),
    'dispatched_count', pg_catalog.jsonb_array_length(v_dispatched),
    'reclaimed_cycle_ids', pg_catalog.to_jsonb(v_reclaimed_ids),
    'assignments', v_dispatched
  );
end;
$function$;

revoke all on function public.crm_reclaim_expired_priority_cycles_internal_v1(integer)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_reclaim_expired_priority_cycles_internal_v1(integer)
  to service_role;

-- =============================================================================
-- SECTION 5: Policy Read (v1) + Policy Update (NEW v2, preserving v1 untouched)
-- =============================================================================

create or replace function public.crm_get_policy_and_presets_v1(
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
  v_policy public.crm_policy_settings%rowtype;
  v_presets jsonb := '[]'::jsonb;
begin
  perform public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'ACCESS');

  select p.*
    into v_policy
    from public.crm_policy_settings p
   where p.policy_key = 'DEFAULT';

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'preset_id', fp.preset_id,
        'name', fp.name,
        'scope_kind', fp.scope_kind,
        'owner_app_user_id', fp.owner_app_user_id,
        'filter_payload', fp.filter_payload,
        'version', fp.version,
        'updated_at', public.crm__internal_iso_utc(fp.updated_at)
      )
      order by (fp.scope_kind = 'SHARED') desc, pg_catalog.lower(fp.name) asc, fp.preset_id asc
    ),
    '[]'::jsonb
  )
    into v_presets
    from public.crm_filter_presets fp
   where fp.active = true
     and (fp.scope_kind = 'SHARED' or fp.owner_app_user_id = p_app_user_id);

  return pg_catalog.jsonb_build_object(
    'policy', pg_catalog.jsonb_build_object(
      'policy_key', v_policy.policy_key,
      'lead_protection_window_days', v_policy.lead_protection_window_days,
      'appointment_protection_grace_days', v_policy.appointment_protection_grace_days,
      'handoff_auto_match_days', v_policy.handoff_auto_match_days,
      'unworked_reclaim_hours', v_policy.unworked_reclaim_hours,
      'default_offboarding_cooldown_days', v_policy.default_offboarding_cooldown_days,
      'recare_cooldown_after_closed_cycle_days', v_policy.recare_cooldown_after_closed_cycle_days,
      'excluded_leave_reason_keywords', coalesce(pg_catalog.to_jsonb(v_policy.excluded_leave_reason_keywords), '[]'::jsonb),
      'allow_agent_self_claim_queue', v_policy.allow_agent_self_claim_queue,
      'auto_assign_offboarding_to_recruiter', v_policy.auto_assign_offboarding_to_recruiter,
      'recruiter_offboarding_priority_days', v_policy.recruiter_offboarding_priority_days,
      'auto_assign_web_lead_to_pm', v_policy.auto_assign_web_lead_to_pm,
      'web_lead_pm_priority_days', v_policy.web_lead_pm_priority_days,
      'auto_weighted_dispatch_enabled', v_policy.auto_weighted_dispatch_enabled,
      'auto_assign_vendor_offboarding_to_pm', v_policy.auto_assign_vendor_offboarding_to_pm,
      'vendor_offboarding_pm_priority_days', v_policy.vendor_offboarding_pm_priority_days,
      'vendor_offboarding_pm_daily_cap', v_policy.vendor_offboarding_pm_daily_cap,
      'version', v_policy.version,
      'updated_by_app_user_id', v_policy.updated_by_app_user_id,
      'updated_at', public.crm__internal_iso_utc(v_policy.updated_at)
    ),
    'presets', v_presets
  );
end;
$function$;

revoke all on function public.crm_get_policy_and_presets_v1(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_get_policy_and_presets_v1(uuid, uuid)
  to service_role;

create or replace function public.crm_update_policy_settings_v2(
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
  p_recruiter_offboarding_priority_days integer default 7,
  p_auto_assign_web_lead_to_pm boolean default true,
  p_web_lead_pm_priority_days integer default 3,
  p_auto_weighted_dispatch_enabled boolean default false,
  p_auto_assign_vendor_offboarding_to_pm boolean default null,
  p_vendor_offboarding_pm_priority_days integer default null,
  p_vendor_offboarding_pm_daily_cap integer default null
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
    'version', v_before.version
  );

  -- Pillar 2: force allow_agent_self_claim_queue = false so agents can never self-claim from pool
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
         version = p.version + 1,
         updated_by_app_user_id = p_app_user_id
   where p.policy_key = 'DEFAULT'
   returning * into v_after;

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

revoke all on function public.crm_update_policy_settings_v2(
  uuid, uuid, integer, integer, integer, integer, integer, integer, integer, text[], boolean, text, text, boolean, integer, boolean, integer, boolean, boolean, integer, integer
) from public, anon, authenticated, service_role;
grant execute on function public.crm_update_policy_settings_v2(
  uuid, uuid, integer, integer, integer, integer, integer, integer, integer, text[], boolean, text, text, boolean, integer, boolean, integer, boolean, boolean, integer, integer
) to service_role;

-- =============================================================================
-- SECTION 6: Fail-Closed Schema, Overload, Ownership & ACL $postcheck$
-- =============================================================================

do $postcheck$
declare
  v_target_owner_oid oid;
  v_target_owner name;
  v_can_set_owner boolean := false;
  v_sig text;
  v_oid oid;
  v_rec record;
  v_col text;
  v_overload_names text;
  v_touched_public_rpcs text[] := array[
    'public.crm_get_policy_and_presets_v1(uuid, uuid)',
    'public.crm_update_policy_settings_v2(uuid, uuid, integer, integer, integer, integer, integer, integer, integer, text[], boolean, text, text, boolean, integer, boolean, integer, boolean, boolean, integer, integer)',
    'public.crm_assign_or_claim_cycles_v3(uuid, uuid, text, uuid[], uuid, integer, text, text, text, text, text, text, uuid, integer, boolean, text)',
    'public.crm_reclaim_expired_priority_cycles_internal_v1(integer)'
  ];
  v_touched_internals text[] := array[
    'public.crm__internal_resolve_vendor_offboarding_priority_pm(text, integer, jsonb)',
    'public.crm__internal_trg_employment_status_offboarding()'
  ];
begin
  select c.relowner, r.rolname
    into v_target_owner_oid, v_target_owner
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entries'::pg_catalog.regclass;

  if v_target_owner_oid is null or v_target_owner is null then
    raise exception 'Migration #351 postcheck failed: public.direct_entries owner missing' using errcode = '55000';
  end if;

  v_can_set_owner := pg_catalog.pg_has_role(current_user, v_target_owner_oid, 'SET');

  foreach v_col in array array[
    'auto_assign_vendor_offboarding_to_pm',
    'vendor_offboarding_pm_priority_days',
    'vendor_offboarding_pm_daily_cap'
  ] loop
    if not exists (
      select 1
        from pg_catalog.pg_attribute a
       where a.attrelid = 'public.crm_policy_settings'::pg_catalog.regclass
         and a.attname = v_col
         and a.attnum > 0
         and not a.attisdropped
    ) then
      raise exception 'Migration #351 postcheck failed: missing column crm_policy_settings.%', v_col using errcode = '55000';
    end if;
  end loop;

  if not exists (
    select 1
      from pg_catalog.pg_constraint con
     where con.conrelid = 'public.crm_care_cycles'::pg_catalog.regclass
       and con.conname = 'crm_care_cycles_assignment_origin_chk'
       and pg_catalog.pg_get_constraintdef(con.oid) like '%PRIORITY_OFFBOARDING_VENDOR_PM%'
  ) then
    raise exception 'Migration #351 postcheck failed: crm_care_cycles_assignment_origin_chk missing PRIORITY_OFFBOARDING_VENDOR_PM'
      using errcode = '55000';
  end if;

  if pg_catalog.to_regclass('public.crm_assignment_events_vendor_pm_daily_cap_idx') is null then
    raise exception 'Migration #351 postcheck failed: missing index crm_assignment_events_vendor_pm_daily_cap_idx'
      using errcode = '55000';
  end if;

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
    raise exception 'Migration #351 postcheck failed: PGRST203 overloads detected on %', v_overload_names
      using errcode = '55000';
  end if;

  foreach v_sig in array v_touched_public_rpcs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Migration #351 postcheck failed: missing public RPC %', v_sig using errcode = '55000';
    end if;

    select p.proowner, p.prosecdef, p.proconfig, p.proacl, r.rolsuper, r.rolbypassrls
      into v_rec
      from pg_catalog.pg_proc p
      join pg_catalog.pg_roles r on r.oid = p.proowner
     where p.oid = v_oid;

    if v_can_set_owner and v_rec.proowner is distinct from v_target_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_target_owner);
      select p.proowner, p.prosecdef, p.proconfig, p.proacl, r.rolsuper, r.rolbypassrls
        into v_rec
        from pg_catalog.pg_proc p
        join pg_catalog.pg_roles r on r.oid = p.proowner
       where p.oid = v_oid;
    end if;

    if (v_can_set_owner and v_rec.proowner is distinct from v_target_owner_oid)
       or not coalesce(v_rec.prosecdef, false)
       or not (coalesce(v_rec.rolsuper, false) or coalesce(v_rec.rolbypassrls, false))
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[])))
       or not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
       or exists (
         select 1
           from pg_catalog.aclexplode(coalesce(v_rec.proacl, pg_catalog.acldefault('f', v_rec.proowner))) a
          where a.grantee = 0 and a.privilege_type = 'EXECUTE'
       ) then
      raise exception 'Migration #351 postcheck failed: public RPC security/ACL drift on %', v_sig using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_touched_internals loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Migration #351 postcheck failed: missing internal function %', v_sig using errcode = '55000';
    end if;

    select p.proowner, p.prosecdef, p.proconfig, p.proacl
      into v_rec
      from pg_catalog.pg_proc p
     where p.oid = v_oid;

    if v_can_set_owner and v_rec.proowner is distinct from v_target_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_target_owner);
      select p.proowner, p.prosecdef, p.proconfig, p.proacl
        into v_rec
        from pg_catalog.pg_proc p
       where p.oid = v_oid;
    end if;

    if (v_can_set_owner and v_rec.proowner is distinct from v_target_owner_oid)
       or not coalesce(v_rec.prosecdef, false)
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[])))
       or pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
       or exists (
         select 1
           from pg_catalog.aclexplode(coalesce(v_rec.proacl, pg_catalog.acldefault('f', v_rec.proowner))) a
          where a.grantee = 0 and a.privilege_type = 'EXECUTE'
       ) then
      raise exception 'Migration #351 postcheck failed: internal function security/ACL drift on %', v_sig using errcode = '55000';
    end if;
  end loop;
end
$postcheck$;

commit;

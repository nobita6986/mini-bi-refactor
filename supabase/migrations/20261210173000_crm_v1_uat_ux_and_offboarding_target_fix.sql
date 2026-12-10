-- =============================================================================
-- CRM V1 UAT Fix: Offboarding target_project_id / target_industrial_park_id
-- Isolation & Campaign Fallback (append-only forward migration)
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: crm__internal_ingest_lead (do not inherit contact desired target on OFFBOARDING)
-- =============================================================================

create or replace function public.crm__internal_ingest_lead(
  p_source_channel text,
  p_idempotency_source_key text,
  p_full_name text,
  p_phone text default null,
  p_campaign_id uuid default null,
  p_brief_id uuid default null,
  p_application_id uuid default null,
  p_offboarding_entry_id uuid default null,
  p_worker_id uuid default null,
  p_desired_project_id text default null,
  p_desired_industrial_park_id uuid default null,
  p_desired_province_id uuid default null,
  p_area_text text default null,
  p_demand_note text default null,
  p_birth_year integer default null,
  p_gender text default null,
  p_external_ref text default null,
  p_raw_context jsonb default '{}'::jsonb,
  p_created_by_app_user_id uuid default null,
  p_assign_to_app_user_id uuid default null,
  p_is_shared_phone boolean default false,
  p_captured_at timestamptz default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := coalesce(p_captured_at, pg_catalog.clock_timestamp());
  v_name text;
  v_name_norm text;
  v_name_folded text;
  v_phone text;
  v_root_worker_id uuid;
  v_province_id uuid := p_desired_province_id;
  v_existing_src record;
  v_contact public.crm_contacts%rowtype;
  v_cycle public.crm_care_cycles%rowtype;
  v_created_contact boolean := false;
  v_phone_is_shared boolean := coalesce(p_is_shared_phone, false);
  v_phone_already_shared boolean := false;
  v_reapplied_after_dnc boolean := false;
  v_dedup_outcome text;
  v_lead_source_id uuid;
  v_assigned_person_id uuid;
  v_protection_expires timestamptz;
begin
  if p_source_channel not in ('MANUAL', 'WEB_PORTAL', 'ZALO_OA', 'FACEBOOK', 'OFFBOARDING', 'OTHER') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_idempotency_source_key is null or pg_catalog.char_length(pg_catalog.btrim(p_idempotency_source_key)) not between 1 and 200 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if p_full_name is null or p_full_name ~ '[\x00-\x1F\x7F]' then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  v_name := pg_catalog.regexp_replace(pg_catalog.btrim(p_full_name), '\s+', ' ', 'g');
  if pg_catalog.char_length(v_name) not between 1 and 160 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  v_name_norm := public.worker_identity_normalize_name(v_name);
  v_name_folded := public.crm__internal_fold_vietnamese(v_name);

  if p_phone is not null and pg_catalog.btrim(p_phone) <> '' then
    v_phone := public.crm__internal_normalize_phone(p_phone);
    if v_phone is null then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
  elsif p_source_channel <> 'OFFBOARDING' then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if p_worker_id is not null then
    v_root_worker_id := public.crm__internal_resolve_root_worker_id(p_worker_id);
  end if;

  if v_province_id is null and p_desired_industrial_park_id is not null then
    select ip.province_id
      into v_province_id
      from public.industrial_parks ip
     where ip.industrial_park_id = p_desired_industrial_park_id;
  end if;

  -- Deterministic advisory lock order: phone -> worker -> source key
  if v_phone is not null then
    perform pg_catalog.pg_advisory_xact_lock(public.crm__internal_lock_key('phone:' || v_phone));
  end if;
  if v_root_worker_id is not null then
    perform pg_catalog.pg_advisory_xact_lock(public.crm__internal_lock_key('worker:' || v_root_worker_id::text));
  end if;
  perform pg_catalog.pg_advisory_xact_lock(public.crm__internal_lock_key('source:' || p_idempotency_source_key));

  -- Fast idempotent return if this exact source key was already ingested
  select ls.lead_source_id, ls.contact_id, ls.care_cycle_id,
         c.queue_state, c.stage, c.reapplied_after_dnc
    into v_existing_src
    from public.crm_lead_sources ls
    join public.crm_care_cycles c
      on c.care_cycle_id = ls.care_cycle_id
   where ls.idempotency_source_key = p_idempotency_source_key;

  if found then
    return pg_catalog.jsonb_build_object(
      'contact_id', v_existing_src.contact_id,
      'care_cycle_id', v_existing_src.care_cycle_id,
      'lead_source_id', v_existing_src.lead_source_id,
      'queue_state', v_existing_src.queue_state,
      'stage', v_existing_src.stage,
      'dedup_outcome', case
        when v_existing_src.queue_state = 'ASSIGNED' then 'ATTACHED_TO_ASSIGNED_CYCLE'
        else 'ATTACHED_TO_QUEUED_CYCLE'
      end,
      'reapplied_after_dnc', v_existing_src.reapplied_after_dnc
    );
  end if;

  -- Resolve existing contact: 1) by worker_id, 2) by active unshared phone, 3) shared phone + folded name
  if v_root_worker_id is not null then
    select ct.*
      into v_contact
      from public.crm_contacts ct
     where ct.worker_id = v_root_worker_id
     for update;
  end if;

  if v_contact.contact_id is null and v_phone is not null then
    if not v_phone_is_shared then
      select ct.*
        into v_contact
        from public.crm_contact_phones cp
        join public.crm_contacts ct
          on ct.contact_id = cp.contact_id
       where cp.phone_normalized = v_phone
         and cp.active = true
         and cp.is_shared_phone = false
       limit 1
       for update of ct;
    end if;

    if v_contact.contact_id is null then
      select exists (
        select 1
          from public.crm_contact_phones cp
         where cp.phone_normalized = v_phone
           and cp.active = true
           and cp.is_shared_phone = true
      ) into v_phone_already_shared;

      if v_phone_is_shared or v_phone_already_shared then
        v_phone_is_shared := true;
        select ct.*
          into v_contact
          from public.crm_contact_phones cp
          join public.crm_contacts ct
            on ct.contact_id = cp.contact_id
         where cp.phone_normalized = v_phone
           and cp.active = true
           and ct.full_name_folded = v_name_folded
         order by ct.created_at asc
         limit 1
         for update of ct;
      end if;
    end if;
  end if;

  if v_contact.contact_id is null then
    insert into public.crm_contacts (
      full_name, full_name_norm, full_name_folded,
      birth_year, gender,
      desired_province_id, desired_industrial_park_id, desired_project_id,
      area_text, demand_note,
      worker_id, created_at, updated_at
    ) values (
      v_name, v_name_norm, v_name_folded,
      p_birth_year, nullif(pg_catalog.btrim(p_gender), ''),
      v_province_id, p_desired_industrial_park_id, p_desired_project_id,
      nullif(pg_catalog.btrim(p_area_text), ''), nullif(pg_catalog.btrim(p_demand_note), ''),
      v_root_worker_id, v_now, v_now
    ) returning * into v_contact;
    v_created_contact := true;
  else
    perform pg_catalog.pg_advisory_xact_lock(public.crm__internal_lock_key('contact:' || v_contact.contact_id::text));

    update public.crm_contacts ct
       set birth_year = coalesce(ct.birth_year, p_birth_year),
           gender = coalesce(ct.gender, nullif(pg_catalog.btrim(p_gender), '')),
           desired_province_id = coalesce(v_province_id, ct.desired_province_id),
           desired_industrial_park_id = coalesce(p_desired_industrial_park_id, ct.desired_industrial_park_id),
           desired_project_id = coalesce(p_desired_project_id, ct.desired_project_id),
           area_text = coalesce(nullif(pg_catalog.btrim(p_area_text), ''), ct.area_text),
           demand_note = coalesce(nullif(pg_catalog.btrim(p_demand_note), ''), ct.demand_note),
           worker_id = case
             when ct.worker_id is null and v_root_worker_id is not null
                  and not exists (select 1 from public.crm_contacts o where o.worker_id = v_root_worker_id)
               then v_root_worker_id
             else ct.worker_id
           end,
           version = ct.version + 1
     where ct.contact_id = v_contact.contact_id
     returning * into v_contact;
  end if;

  if v_phone is not null then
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

  if v_contact.do_not_contact and p_source_channel in ('WEB_PORTAL', 'ZALO_OA', 'FACEBOOK', 'OTHER') then
    v_reapplied_after_dnc := true;
  end if;

  select c.*
    into v_cycle
    from public.crm_care_cycles c
   where c.contact_id = v_contact.contact_id
     and c.queue_state in ('QUEUED', 'ASSIGNED')
   for update;

  if not found then
    if p_assign_to_app_user_id is not null then
      v_assigned_person_id := public.crm__internal_resolve_active_person_id(p_assign_to_app_user_id);
      insert into public.crm_care_cycles (
        contact_id, queue_state, stage,
        assigned_app_user_id, assigned_person_id, assigned_at,
        latest_source_channel, latest_source_at,
        target_project_id, target_industrial_park_id, target_brief_id,
        reapplied_after_dnc, created_at, updated_at
      ) values (
        v_contact.contact_id, 'ASSIGNED', 'NEW',
        p_assign_to_app_user_id, v_assigned_person_id, v_now,
        p_source_channel, v_now,
        case when p_source_channel = 'OFFBOARDING' then p_desired_project_id else coalesce(p_desired_project_id, v_contact.desired_project_id) end,
        case when p_source_channel = 'OFFBOARDING' then p_desired_industrial_park_id else coalesce(p_desired_industrial_park_id, v_contact.desired_industrial_park_id) end,
        p_brief_id,
        v_reapplied_after_dnc, v_now, v_now
      ) returning * into v_cycle;
    else
      insert into public.crm_care_cycles (
        contact_id, queue_state, stage,
        latest_source_channel, latest_source_at,
        target_project_id, target_industrial_park_id, target_brief_id,
        reapplied_after_dnc, created_at, updated_at
      ) values (
        v_contact.contact_id, 'QUEUED', 'NEW',
        p_source_channel, v_now,
        case when p_source_channel = 'OFFBOARDING' then p_desired_project_id else coalesce(p_desired_project_id, v_contact.desired_project_id) end,
        case when p_source_channel = 'OFFBOARDING' then p_desired_industrial_park_id else coalesce(p_desired_industrial_park_id, v_contact.desired_industrial_park_id) end,
        p_brief_id,
        v_reapplied_after_dnc, v_now, v_now
      ) returning * into v_cycle;
    end if;

    v_dedup_outcome := case
      when v_created_contact then 'NEW_CONTACT_AND_CYCLE'
      else 'REUSED_CONTACT_NEW_CYCLE'
    end;
  elsif v_cycle.queue_state = 'QUEUED' then
    update public.crm_care_cycles c
       set latest_source_channel = p_source_channel,
           latest_source_at = greatest(coalesce(c.latest_source_at, v_now), v_now),
           target_brief_id = coalesce(p_brief_id, c.target_brief_id),
           target_project_id = coalesce(p_desired_project_id, c.target_project_id),
           target_industrial_park_id = coalesce(p_desired_industrial_park_id, c.target_industrial_park_id),
           reapplied_after_dnc = c.reapplied_after_dnc or v_reapplied_after_dnc,
           version = c.version + 1
     where c.care_cycle_id = v_cycle.care_cycle_id
     returning * into v_cycle;
    v_dedup_outcome := 'ATTACHED_TO_QUEUED_CYCLE';
  else
    v_protection_expires := public.crm__internal_cycle_protection_expires_at(v_cycle.care_cycle_id);
    if v_protection_expires > v_now then
      update public.crm_care_cycles c
         set has_new_inbound_touch = true,
             next_action_due_at = least(coalesce(c.next_action_due_at, v_now), v_now),
             latest_source_channel = p_source_channel,
             latest_source_at = greatest(coalesce(c.latest_source_at, v_now), v_now),
             target_brief_id = coalesce(p_brief_id, c.target_brief_id),
             target_project_id = coalesce(p_desired_project_id, c.target_project_id),
             target_industrial_park_id = coalesce(p_desired_industrial_park_id, c.target_industrial_park_id),
             reapplied_after_dnc = c.reapplied_after_dnc or v_reapplied_after_dnc,
             version = c.version + 1
       where c.care_cycle_id = v_cycle.care_cycle_id
       returning * into v_cycle;
      v_dedup_outcome := 'ATTACHED_TO_ASSIGNED_CYCLE';
    else
      update public.crm_care_cycles c
         set queue_state = 'QUEUED',
             stage = 'NEW',
             previous_assigned_app_user_id = coalesce(c.assigned_app_user_id, c.previous_assigned_app_user_id),
             assigned_app_user_id = null,
             assigned_person_id = null,
             assigned_at = null,
             assignment_origin = null,
             priority_reclaim_due_at = null,
             has_new_inbound_touch = true,
             next_action_due_at = v_now,
             latest_source_channel = p_source_channel,
             latest_source_at = greatest(coalesce(c.latest_source_at, v_now), v_now),
             target_brief_id = coalesce(p_brief_id, c.target_brief_id),
             target_project_id = coalesce(p_desired_project_id, c.target_project_id),
             target_industrial_park_id = coalesce(p_desired_industrial_park_id, c.target_industrial_park_id),
             reapplied_after_dnc = c.reapplied_after_dnc or v_reapplied_after_dnc,
             version = c.version + 1
       where c.care_cycle_id = v_cycle.care_cycle_id
       returning * into v_cycle;
      v_dedup_outcome := 'REQUEUED_EXPIRED_ASSIGNED_CYCLE';
    end if;
  end if;

  insert into public.crm_lead_sources (
    contact_id, care_cycle_id, source_channel, idempotency_source_key,
    campaign_id, brief_id, application_id, offboarding_entry_id,
    external_ref, raw_context, captured_at, created_by_app_user_id
  ) values (
    v_contact.contact_id, v_cycle.care_cycle_id, p_source_channel, p_idempotency_source_key,
    p_campaign_id, p_brief_id, p_application_id, p_offboarding_entry_id,
    nullif(pg_catalog.btrim(p_external_ref), ''), coalesce(p_raw_context, '{}'::jsonb),
    v_now, p_created_by_app_user_id
  ) returning lead_source_id into v_lead_source_id;

  return pg_catalog.jsonb_build_object(
    'contact_id', v_contact.contact_id,
    'care_cycle_id', v_cycle.care_cycle_id,
    'lead_source_id', v_lead_source_id,
    'queue_state', v_cycle.queue_state,
    'stage', v_cycle.stage,
    'dedup_outcome', v_dedup_outcome,
    'reapplied_after_dnc', v_cycle.reapplied_after_dnc
  );
end;
$function$;

revoke all on function public.crm__internal_ingest_lead(
  text, text, text, text, uuid, uuid, uuid, uuid, uuid, text, uuid, uuid, text, text, integer, text, text, jsonb, uuid, uuid, boolean, timestamptz
) from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 2: crm__internal_trg_employment_status_offboarding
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
  v_name_folded text;
  v_leave_reason_folded text;
  v_has_other_active boolean := false;
  v_has_dnc boolean := false;
  v_has_open boolean := false;
  v_has_recent_closed boolean := false;
  v_priority_user_id uuid;
  v_weighted_user_id uuid;
  v_ingested jsonb;
  v_cycle_id uuid;
  v_cycle public.crm_care_cycles%rowtype;
  v_raw_context jsonb;
begin
  if new.status is distinct from 'OFF' then
    return null;
  end if;

  select
    e.entry_id,
    e.project_id,
    prj.display_name as project_name,
    e.recruiter_id,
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
  where e.entry_id = new.entry_id;

  if not found
     or v_rec.submission_state <> 'SUBMITTED'
     or v_rec.voided_at is not null
     or v_rec.deleted_at is not null then
    return null;
  end if;

  v_phone := v_rec.phone_normalized;
  if v_phone is null then
    return null;
  end if;

  if v_rec.display_name is null or v_rec.display_name ~ '[\x00-\x1F\x7F]' then
    return null;
  end if;
  v_name := pg_catalog.regexp_replace(pg_catalog.btrim(v_rec.display_name), '\s+', ' ', 'g');
  if pg_catalog.char_length(v_name) not between 1 and 160 then
    return null;
  end if;
  v_name_folded := public.crm__internal_fold_vietnamese(v_name);

  select p.*
    into v_policy
    from public.crm_policy_settings p
   where p.policy_key = 'DEFAULT';

  if not found then
    return null;
  end if;

  v_leave_reason_folded := public.crm__internal_fold_vietnamese(coalesce(new.leave_reason_text, ''));
  if exists (
    select 1
      from unnest(coalesce(v_policy.excluded_leave_reason_keywords, array[]::text[])) as kw
     where nullif(public.crm__internal_fold_vietnamese(kw), '') is not null
       and v_leave_reason_folded like '%' || public.crm__internal_fold_vietnamese(kw) || '%'
  ) then
    return null;
  end if;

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

  -- Check DNC, existing open cycle, and recare cooldown (does NOT block on default_offboarding_cooldown_days)
  with matched_contacts as (
    select distinct ct.contact_id, ct.do_not_contact
      from public.crm_contacts ct
      left join public.crm_contact_phones cp
        on cp.contact_id = ct.contact_id
       and cp.active = true
     where (v_rec.root_worker_id is not null and ct.worker_id = v_rec.root_worker_id)
        or (cp.phone_normalized = v_phone and cp.is_shared_phone = false)
        or (cp.phone_normalized = v_phone and cp.is_shared_phone = true and ct.full_name_folded = v_name_folded)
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

  if v_has_dnc or v_has_open or v_has_recent_closed then
    return null;
  end if;

  v_raw_context := pg_catalog.jsonb_build_object(
    'trigger_source', 'OFFBOARDING_EVENT_TRIGGER',
    'event_id', new.event_id,
    'entry_id', v_rec.entry_id,
    'old_project_id', v_rec.project_id,
    'previous_project_id', v_rec.project_id,
    'old_project_name', v_rec.project_name,
    'recruiter_id', v_rec.recruiter_id,
    'leave_date', new.leave_date,
    'leave_reason_text', new.leave_reason_text
  );

  v_priority_user_id := null;
  if v_policy.auto_assign_offboarding_to_recruiter then
    v_priority_user_id := public.crm__internal_resolve_offboarding_priority_recruiter(v_rec.recruiter_id);
  end if;

  v_ingested := public.crm__internal_ingest_lead(
    p_source_channel => 'OFFBOARDING',
    p_idempotency_source_key => 'offboarding_event:' || new.event_id::text,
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

  if (v_ingested->>'dedup_outcome') in ('NEW_CONTACT_AND_CYCLE', 'REUSED_CONTACT_NEW_CYCLE') then
    select c.*
      into v_cycle
      from public.crm_care_cycles c
     where c.care_cycle_id = v_cycle_id
     for update;

    if v_priority_user_id is not null and v_cycle.queue_state = 'ASSIGNED' then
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
          'priority_days', v_policy.recruiter_offboarding_priority_days
        ),
        v_now
      );
    elsif v_cycle.queue_state = 'QUEUED' and v_policy.auto_weighted_dispatch_enabled then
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
            'entry_id', v_rec.entry_id
          ),
          v_now
        );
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
-- SECTION 3: crm_enqueue_offboarding_candidates_v1 (campaign fallback, never v_rec.project_id)
-- =============================================================================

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
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');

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

    v_priority_user_id := null;
    v_weighted_user_id := null;
    if v_assign_self then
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
      p_raw_context => pg_catalog.jsonb_build_object(
        'entry_id', v_rec.entry_id,
        'old_project_id', v_rec.project_id,
        'previous_project_id', v_rec.project_id,
        'old_project_name', v_rec.project_name,
        'recruiter_id', v_rec.recruiter_id,
        'leave_date', v_last_off.last_off_date,
        'leave_reason_text', v_last_off.leave_reason_text
      ),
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
      if v_assign_self and v_cycle.queue_state = 'ASSIGNED' then
        update public.crm_care_cycles c
           set assignment_origin = 'SELF_CLAIM',
               priority_reclaim_due_at = null
         where c.care_cycle_id = v_cycle_id
         returning * into v_cycle;

        insert into public.crm_assignment_events (
          care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
          actor_app_user_id, reason, metadata, created_at
        ) values (
          v_cycle_id, 'SELF_CLAIM', null, p_app_user_id, p_app_user_id,
          'OFFBOARDING_ENQUEUE_SELF',
          pg_catalog.jsonb_build_object('entry_id', v_rec.entry_id),
          v_now
        );
      elsif not v_assign_self and v_priority_user_id is not null and v_cycle.queue_state = 'ASSIGNED' then
        update public.crm_care_cycles c
           set assignment_origin = 'PRIORITY_OFFBOARDING_RECRUITER',
               priority_reclaim_due_at = v_now + pg_catalog.make_interval(days => v_policy.recruiter_offboarding_priority_days)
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
                 priority_reclaim_due_at = null
           where c.care_cycle_id = v_cycle_id
           returning * into v_cycle;

          insert into public.crm_assignment_events (
            care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
            actor_app_user_id, reason, metadata, created_at
          ) values (
            v_cycle_id, 'WEIGHTED_AUTO_ASSIGN', null, v_weighted_user_id, p_app_user_id,
            'OFFBOARDING_ENQUEUE_WEIGHTED_DISPATCH',
            pg_catalog.jsonb_build_object('entry_id', v_rec.entry_id),
            v_now
          );
        end if;
      end if;
    end if;

    v_enqueued := v_enqueued || pg_catalog.jsonb_build_array(
      v_ingested || pg_catalog.jsonb_build_object(
        'entry_id', v_entry_id,
        'queue_state', v_cycle.queue_state,
        'assigned_app_user_id', v_cycle.assigned_app_user_id,
        'assignment_origin', v_cycle.assignment_origin,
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

-- =============================================================================
-- SECTION 4: Fail-Closed Ownership, ACL & Self-Check `$postcheck$`
-- =============================================================================

do $postcheck$
declare
  v_target_owner_oid oid;
  v_target_owner name;
  v_can_set_owner boolean := false;
  v_sig text := 'public.crm_enqueue_offboarding_candidates_v1(uuid, uuid, uuid[], boolean, text, uuid, uuid, text)';
  v_oid oid;
  v_rec record;
  v_actual_public_crm_rpc_count integer;
begin
  select c.relowner, r.rolname
    into v_target_owner_oid, v_target_owner
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entries'::pg_catalog.regclass;

  if v_target_owner_oid is null or v_target_owner is null then
    raise exception 'CRM V1 UAT Offboarding Fix postcheck failed: public.direct_entries owner missing' using errcode = '55000';
  end if;

  v_can_set_owner := pg_catalog.pg_has_role(current_user, v_target_owner_oid, 'SET');

  if not exists (
    select 1
      from pg_catalog.pg_trigger tg
     where tg.tgrelid = 'public.direct_entry_employment_status_events'::pg_catalog.regclass
       and tg.tgname = 'crm_direct_entry_employment_status_offboarding_trg'
       and not tg.tgisinternal
  ) then
    raise exception 'CRM V1 UAT Offboarding Fix postcheck failed: offboarding trigger missing on direct_entry_employment_status_events' using errcode = '55000';
  end if;

  select pg_catalog.count(*)::integer
    into v_actual_public_crm_rpc_count
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname like 'crm\_%' escape '\'
     and p.proname not like 'crm\_\_internal\_%' escape '\';

  if v_actual_public_crm_rpc_count <> 43 then
    raise exception 'CRM V1 UAT Offboarding Fix postcheck failed: expected 43 public crm_* RPCs, found %',
      v_actual_public_crm_rpc_count
      using errcode = '55000';
  end if;

  v_oid := pg_catalog.to_regprocedure(v_sig);
  if v_oid is null then
    raise exception 'CRM V1 UAT Offboarding Fix postcheck failed: missing RPC %', v_sig using errcode = '55000';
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

  if v_can_set_owner and v_rec.proowner is distinct from v_target_owner_oid then
    raise exception 'CRM V1 UAT Offboarding Fix postcheck failed: owner mismatch on %', v_sig using errcode = '55000';
  end if;

  if not coalesce(v_rec.prosecdef, false)
     or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[]))) then
    raise exception 'CRM V1 UAT Offboarding Fix postcheck failed: SECURITY DEFINER / search_path invalid on %', v_sig using errcode = '55000';
  end if;

  if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
     or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
     or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
     or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
     or exists (
       select 1
         from pg_catalog.aclexplode(coalesce(v_rec.proacl, pg_catalog.acldefault('f', v_rec.proowner))) a
        where a.grantee = 0 and a.privilege_type = 'EXECUTE'
     ) then
    raise exception 'CRM V1 UAT Offboarding Fix postcheck failed: RPC ACL invalid on %', v_sig using errcode = '55000';
  end if;

  for v_rec in
    select p.oid, p.oid::pg_catalog.regprocedure::text as sig, p.proowner, p.prosecdef, p.proconfig, p.proacl
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname in ('crm__internal_ingest_lead', 'crm__internal_trg_employment_status_offboarding')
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
      raise exception 'CRM V1 UAT Offboarding Fix postcheck failed: owner mismatch on internal %', v_rec.sig using errcode = '55000';
    end if;

    if v_rec.prosecdef
       and not (
         'search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[]))
         or 'search_path=pg_catalog' = any(coalesce(v_rec.proconfig, array[]::text[]))
       ) then
      raise exception 'CRM V1 UAT Offboarding Fix postcheck failed: unsafe search_path on internal %', v_rec.sig using errcode = '55000';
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
      raise exception 'CRM V1 UAT Offboarding Fix postcheck failed: internal function % has non-zero EXECUTE grant', v_rec.sig using errcode = '55000';
    end if;
  end loop;
end
$postcheck$;

commit;

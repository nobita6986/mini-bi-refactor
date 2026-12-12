-- =============================================================================
-- Migration #337: Automatic OA / Fanpage Ads Attribution & Track C Credit Fixes
-- (append-only forward migration)
--   1. public.crm_care_cycles.acquisition_source_channel + Tu tuyen protection
--      across all ingress & merge paths + idempotent backfill.
--   2. public.direct_entries: 4 attribution columns + CHECK constraints + indexes.
--   3. Automatic sync trigger on public.crm_conversions +
--      crm__internal_sync_entry_recruiter_on_approval + 2-way normalization &
--      immutability guard in direct_entry_entry_version_guard() + backfill.
--   4. Track C credit fixes: worker_identity_resolve_review_hold,
--      bi_home_get_summary_v1, reporting RPCs, direct_entry_export_workers.
--   Zero new service_role RPCs; zero columns added to crm_campaigns /
--   crm_conversations / crm_lead_sources.
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Schema Extensions, Constraints & Indexes
-- =============================================================================

alter table public.crm_care_cycles
  add column if not exists acquisition_source_channel text null;

do $add_cycle_acq_chk$
begin
  if not exists (
    select 1 from pg_catalog.pg_constraint
     where conname = 'crm_care_cycles_acquisition_source_channel_chk'
       and conrelid = 'public.crm_care_cycles'::regclass
  ) then
    alter table public.crm_care_cycles
      add constraint crm_care_cycles_acquisition_source_channel_chk
      check (
        acquisition_source_channel is null
        or acquisition_source_channel in ('MANUAL', 'WEB_PORTAL', 'ZALO_OA', 'FACEBOOK', 'OFFBOARDING', 'OTHER')
      );
  end if;
end
$add_cycle_acq_chk$;

alter table public.direct_entries
  add column if not exists is_ads_lead boolean not null default false,
  add column if not exists ads_source_channel text null,
  add column if not exists source_crm_conversion_id uuid null
    references public.crm_conversions(conversion_id) on delete set null,
  add column if not exists source_crm_care_cycle_id uuid null
    references public.crm_care_cycles(care_cycle_id) on delete set null;

do $add_entry_ads_chk$
begin
  if not exists (
    select 1 from pg_catalog.pg_constraint
     where conname = 'direct_entries_ads_source_channel_chk'
       and conrelid = 'public.direct_entries'::regclass
  ) then
    alter table public.direct_entries
      add constraint direct_entries_ads_source_channel_chk
      check (ads_source_channel is null or ads_source_channel in ('ZALO_OA', 'FACEBOOK'));
  end if;

  if not exists (
    select 1 from pg_catalog.pg_constraint
     where conname = 'direct_entries_ads_attribution_consistency_chk'
       and conrelid = 'public.direct_entries'::regclass
  ) then
    alter table public.direct_entries
      add constraint direct_entries_ads_attribution_consistency_chk
      check (
        (is_ads_lead = false and ads_source_channel is null)
        or (
          is_ads_lead = true
          and ads_source_channel in ('ZALO_OA', 'FACEBOOK')
          and provider_type = 'hrp'
          and collaborator_id is null
        )
      );
  end if;
end
$add_entry_ads_chk$;

create index if not exists direct_entries_is_ads_lead_idx
  on public.direct_entries (is_ads_lead, ads_source_channel)
  where deleted_at is null and voided_at is null;

create index if not exists direct_entries_source_crm_conversion_idx
  on public.direct_entries (source_crm_conversion_id)
  where source_crm_conversion_id is not null;

-- =============================================================================
-- SECTION 2: Cycle Acquisition Source Channel Helper & CRM Ingress Paths
-- =============================================================================

create or replace function public.crm__internal_resolve_cycle_acquisition_channel(
  p_existing_acq text,
  p_queue_state text,
  p_care_cycle_id uuid,
  p_incoming_channel text,
  p_now timestamptz,
  p_protection_expires_at timestamptz default null
)
returns text
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_prot timestamptz;
begin
  if p_queue_state = 'ASSIGNED'
     and p_existing_acq in ('MANUAL', 'OFFBOARDING', 'WEB_PORTAL', 'OTHER') then
    v_prot := coalesce(
      p_protection_expires_at,
      public.crm__internal_cycle_protection_expires_at(p_care_cycle_id)
    );
    if v_prot > p_now then
      return p_existing_acq;
    end if;
  end if;

  return p_incoming_channel;
end;
$function$;

revoke all on function public.crm__internal_resolve_cycle_acquisition_channel(
  text, text, uuid, text, timestamptz, timestamptz
) from public, anon, authenticated, service_role;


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
        acquisition_source_channel, latest_source_channel, latest_source_at,
        target_project_id, target_industrial_park_id, target_brief_id,
        reapplied_after_dnc, created_at, updated_at
      ) values (
        v_contact.contact_id, 'ASSIGNED', 'NEW',
        p_assign_to_app_user_id, v_assigned_person_id, v_now,
        p_source_channel, p_source_channel, v_now,
        case when p_source_channel = 'OFFBOARDING' then p_desired_project_id else coalesce(p_desired_project_id, v_contact.desired_project_id) end,
        case when p_source_channel = 'OFFBOARDING' then p_desired_industrial_park_id else coalesce(p_desired_industrial_park_id, v_contact.desired_industrial_park_id) end,
        p_brief_id,
        v_reapplied_after_dnc, v_now, v_now
      ) returning * into v_cycle;
    else
      insert into public.crm_care_cycles (
        contact_id, queue_state, stage,
        acquisition_source_channel, latest_source_channel, latest_source_at,
        target_project_id, target_industrial_park_id, target_brief_id,
        reapplied_after_dnc, created_at, updated_at
      ) values (
        v_contact.contact_id, 'QUEUED', 'NEW',
        p_source_channel, p_source_channel, v_now,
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
       set acquisition_source_channel = p_source_channel,
           latest_source_channel = p_source_channel,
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
             acquisition_source_channel = public.crm__internal_resolve_cycle_acquisition_channel(
               c.acquisition_source_channel, c.queue_state, c.care_cycle_id, p_source_channel, v_now, v_protection_expires
             ),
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
             acquisition_source_channel = p_source_channel,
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

create or replace function public.crm_ingest_webhook_event_v1(
  p_channel_kind text,
  p_external_account_id text,
  p_external_user_id text,
  p_sender_kind text,
  p_content_type text default 'TEXT',
  p_provider_msg_id text default null,
  p_body_text text default null,
  p_attachment_meta jsonb default '{}'::jsonb,
  p_external_display_name text default null,
  p_external_avatar_url text default null,
  p_explicit_phone text default null,
  p_tracking_ref text default null,
  p_echo_app_id text default null,
  p_event_at timestamptz default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_event_at timestamptz := coalesce(p_event_at, v_now);
  v_channel_kind text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_channel_kind, '')));
  v_ext_account_id text := nullif(pg_catalog.btrim(p_external_account_id), '');
  v_ext_user_id text := nullif(pg_catalog.btrim(p_external_user_id), '');
  v_sender_kind text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_sender_kind, '')));
  v_content_type text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_content_type, 'TEXT')));
  v_provider_msg_id text := nullif(pg_catalog.btrim(p_provider_msg_id), '');
  v_body_text text := nullif(pg_catalog.left(pg_catalog.btrim(p_body_text), 4000), '');
  v_attach jsonb := coalesce(p_attachment_meta, '{}'::jsonb);
  v_raw_display_name text;
  v_display_name text;
  v_avatar_url text := nullif(pg_catalog.left(pg_catalog.btrim(pg_catalog.regexp_replace(coalesce(p_external_avatar_url, ''), '[\x00-\x1F\x7F]+', '', 'g')), 1000), '');
  v_tracking_ref text := nullif(pg_catalog.btrim(p_tracking_ref), '');
  v_source_channel text;
  v_free_interval interval;
  v_account public.crm_channel_accounts%rowtype;
  v_conv public.crm_conversations%rowtype;
  v_existing_msg public.crm_conversation_messages%rowtype;
  v_extracted_phone text := null;
  v_ref_uuid_text text;
  v_ref_uuid uuid;
  v_ref_contact_id uuid := null;
  v_phone_contact_id uuid := null;
  v_phone_is_shared boolean := false;
  v_target_contact_id uuid := null;
  v_old_contact_id uuid := null;
  v_old_cycle public.crm_care_cycles%rowtype;
  v_target_cycle public.crm_care_cycles%rowtype;
  v_final_contact public.crm_contacts%rowtype;
  v_final_cycle public.crm_care_cycles%rowtype;
  v_merged_contact boolean := false;
  v_prot_expires timestamptz;
  v_has_phone boolean := false;
  v_phone_newly_captured boolean := false;
  v_body_folded text := '';
  v_keyword_hit boolean := false;
  v_new_turns integer := 0;
  v_trigger_attention boolean := false;
  v_preview text;
  v_msg_id uuid;
  v_stored_sender_kind text;
  v_stored_sender_name text;
  v_name_norm text;
  v_name_folded text;
  v_eff_mode text;
begin
  if v_channel_kind not in ('ZALO_OA', 'FACEBOOK_PAGE') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_ext_account_id is null or pg_catalog.char_length(v_ext_account_id) > 128 or v_ext_account_id ~ '[\x00-\x1F\x7F]' then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_ext_user_id is null or pg_catalog.char_length(v_ext_user_id) > 160 or v_ext_user_id ~ '[\x00-\x1F\x7F]' then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_sender_kind not in ('INBOUND_CUSTOMER', 'OUTBOUND_BOT', 'OUTBOUND_AGENT', 'SYSTEM_EVENT') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_content_type not in ('TEXT', 'IMAGE', 'FILE', 'STICKER', 'ZNS_INVITE', 'POSTBACK') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_provider_msg_id is not null and (pg_catalog.char_length(v_provider_msg_id) > 200 or v_provider_msg_id ~ '[\x00-\x1F\x7F]') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if pg_catalog.jsonb_typeof(v_attach) <> 'object' then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  select ca.*
    into v_account
    from public.crm_channel_accounts ca
   where ca.channel_kind = v_channel_kind
     and ca.external_account_id = v_ext_account_id;

  if not found then
    raise exception 'CHANNEL_ACCOUNT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if not v_account.active then
    return pg_catalog.jsonb_build_object(
      'deduplicated', false,
      'ignored', true,
      'reason', 'CHANNEL_INACTIVE',
      'channel_account_id', v_account.channel_account_id
    );
  end if;

  v_source_channel := case when v_channel_kind = 'ZALO_OA' then 'ZALO_OA' else 'FACEBOOK' end;
  v_free_interval := case when v_channel_kind = 'ZALO_OA' then interval '48 hours' else interval '24 hours' end;

  v_raw_display_name := nullif(
    pg_catalog.left(
      pg_catalog.btrim(
        pg_catalog.regexp_replace(
          pg_catalog.regexp_replace(coalesce(p_external_display_name, ''), '[\x00-\x1F\x7F]+', ' ', 'g'),
          '\s+',
          ' ',
          'g'
        )
      ),
      160
    ),
    ''
  );
  v_display_name := coalesce(
    v_raw_display_name,
    'Khách ' || case when v_channel_kind = 'ZALO_OA' then 'Zalo ' else 'Facebook ' end || pg_catalog.right(v_ext_user_id, 6)
  );

  v_preview := case
    when v_body_text is not null then
      pg_catalog.left(
        pg_catalog.btrim(
          pg_catalog.regexp_replace(
            pg_catalog.regexp_replace(v_body_text, '[\x00-\x1F\x7F]+', ' ', 'g'),
            '\s+',
            ' ',
            'g'
          )
        ),
        280
      )
    when v_content_type = 'IMAGE' then '[Hình ảnh]'
    when v_content_type = 'FILE' then '[Tệp đính kèm]'
    when v_content_type = 'STICKER' then '[Nhãn dán]'
    when v_content_type = 'ZNS_INVITE' then '[Lời mời ZNS]'
    when v_content_type = 'POSTBACK' then '[Tương tác nút bấm]'
    else '[Tin nhắn]'
  end;

  -- Extract phone & resolve tracking ref BEFORE locking so advisory lock order is deterministic
  if v_sender_kind in ('INBOUND_CUSTOMER', 'SYSTEM_EVENT') then
    v_extracted_phone := coalesce(
      public.crm__internal_normalize_phone(p_explicit_phone),
      case when v_sender_kind = 'INBOUND_CUSTOMER' then public.crm__internal_extract_first_vn_phone(v_body_text) else null end
    );

    if v_tracking_ref is not null then
      if v_tracking_ref ~* '^apply_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        v_ref_uuid_text := pg_catalog.substr(v_tracking_ref, 7);
        v_ref_uuid := v_ref_uuid_text::uuid;
        select ls.contact_id
          into v_ref_contact_id
          from public.crm_lead_sources ls
         where ls.application_id = v_ref_uuid
         order by ls.captured_at desc
         limit 1;
        if v_ref_contact_id is null and v_extracted_phone is null then
          select public.crm__internal_normalize_phone(a.applicant_phone)
            into v_extracted_phone
            from public.recruitment_job_applications a
           where a.application_id = v_ref_uuid;
        end if;
      elsif v_tracking_ref ~* '^contact_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        v_ref_uuid_text := pg_catalog.substr(v_tracking_ref, 9);
        v_ref_uuid := v_ref_uuid_text::uuid;
        select ct.contact_id
          into v_ref_contact_id
          from public.crm_contacts ct
         where ct.contact_id = v_ref_uuid;
      elsif v_tracking_ref ~* '^cycle_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        v_ref_uuid_text := pg_catalog.substr(v_tracking_ref, 7);
        v_ref_uuid := v_ref_uuid_text::uuid;
        select c.contact_id
          into v_ref_contact_id
          from public.crm_care_cycles c
         where c.care_cycle_id = v_ref_uuid;
      end if;
    end if;
  end if;

  -- Canonical Lock Order: (1) conv_ext -> (2) phone -> (3) crm_conversations -> (4) crm_contacts -> (5) crm_care_cycles
  perform pg_catalog.pg_advisory_xact_lock(
    public.crm__internal_lock_key('conv_ext:' || v_account.channel_account_id::text || ':' || v_ext_user_id)
  );
  if v_extracted_phone is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      public.crm__internal_lock_key('phone:' || v_extracted_phone)
    );
  end if;

  select cv.*
    into v_conv
    from public.crm_conversations cv
   where cv.channel_account_id = v_account.channel_account_id
     and cv.external_user_id = v_ext_user_id
   for update;

  -- Idempotent dedup & echo reconciliation on (conversation_id, provider_msg_id)
  if v_conv.conversation_id is not null and v_provider_msg_id is not null then
    select m.*
      into v_existing_msg
      from public.crm_conversation_messages m
     where m.conversation_id = v_conv.conversation_id
       and m.provider_msg_id = v_provider_msg_id;

    if found then
      if v_sender_kind in ('OUTBOUND_BOT', 'OUTBOUND_AGENT')
         and v_existing_msg.sender_kind in ('OUTBOUND_AGENT', 'OUTBOUND_ZNS') then
        if v_existing_msg.delivery_status = 'SENT' then
          update public.crm_conversation_messages m
             set delivery_status = 'DELIVERED',
                 error_code = null
           where m.message_id = v_existing_msg.message_id;
        end if;

        return pg_catalog.jsonb_build_object(
          'deduplicated', true,
          'echo_upgraded', (v_existing_msg.delivery_status = 'SENT'),
          'conversation_id', v_conv.conversation_id,
          'contact_id', v_conv.contact_id,
          'care_cycle_id', v_conv.care_cycle_id,
          'message_id', v_existing_msg.message_id,
          'sender_kind', v_existing_msg.sender_kind,
          'has_phone', v_conv.has_phone,
          'phone_captured', false,
          'merged_contact', false
        );
      end if;

      return pg_catalog.jsonb_build_object(
        'deduplicated', true,
        'echo_upgraded', false,
        'conversation_id', v_conv.conversation_id,
        'contact_id', v_conv.contact_id,
        'care_cycle_id', v_conv.care_cycle_id,
        'message_id', v_existing_msg.message_id,
        'sender_kind', v_existing_msg.sender_kind,
        'has_phone', v_conv.has_phone,
        'phone_captured', false,
        'merged_contact', false
      );
    end if;
  end if;

  -- Branch A: NEW Echo not written by BI CRM -> store as OUTBOUND_BOT
  if v_sender_kind in ('OUTBOUND_BOT', 'OUTBOUND_AGENT') then
    v_stored_sender_kind := 'OUTBOUND_BOT';
    v_stored_sender_name := 'Bot Trợ lý OA';

    if v_conv.conversation_id is null then
      v_name_norm := public.worker_identity_normalize_name(v_display_name);
      v_name_folded := public.crm__internal_fold_vietnamese(v_display_name);

      insert into public.crm_contacts (
        full_name, full_name_norm, full_name_folded, created_at, updated_at
      ) values (
        v_display_name, v_name_norm, v_name_folded, v_event_at, v_event_at
      ) returning * into v_final_contact;

      insert into public.crm_conversations (
        channel_account_id, external_user_id, contact_id, care_cycle_id,
        external_display_name, external_avatar_url, has_phone,
        handover_mode, last_outbound_at, last_message_preview, last_message_at,
        created_at, updated_at
      ) values (
        v_account.channel_account_id, v_ext_user_id, v_final_contact.contact_id, null,
        v_display_name, v_avatar_url, false,
        'BOT_ACTIVE', v_event_at, v_preview, v_event_at,
        v_event_at, v_event_at
      ) returning * into v_conv;
    else
      -- Preserve waiting_agent_reply_since, unread_count & HUMAN_TALKING handover
      update public.crm_conversations cv
         set last_outbound_at = greatest(coalesce(cv.last_outbound_at, v_event_at), v_event_at),
             last_message_preview = v_preview,
             last_message_at = greatest(cv.last_message_at, v_event_at),
             version = cv.version + 1
       where cv.conversation_id = v_conv.conversation_id
       returning * into v_conv;
    end if;

    insert into public.crm_conversation_messages (
      conversation_id, provider_msg_id, sender_kind, sender_display_name,
      content_type, body_text, attachment_meta, delivery_status, created_at
    ) values (
      v_conv.conversation_id, v_provider_msg_id, v_stored_sender_kind, v_stored_sender_name,
      v_content_type, v_body_text,
      case
        when p_echo_app_id is not null and pg_catalog.btrim(p_echo_app_id) <> ''
          then v_attach || pg_catalog.jsonb_build_object('echo_app_id', pg_catalog.btrim(p_echo_app_id))
        else v_attach
      end,
      'DELIVERED', v_event_at
    ) returning message_id into v_msg_id;

    v_eff_mode := case
      when v_conv.handover_mode = 'HUMAN_TALKING' and v_conv.human_active_until is not null and v_conv.human_active_until > v_now
        then 'HUMAN_TALKING'
      else 'BOT_ACTIVE'
    end;

    return pg_catalog.jsonb_build_object(
      'deduplicated', false,
      'echo_upgraded', false,
      'conversation_id', v_conv.conversation_id,
      'contact_id', v_conv.contact_id,
      'care_cycle_id', v_conv.care_cycle_id,
      'message_id', v_msg_id,
      'sender_kind', v_stored_sender_kind,
      'has_phone', v_conv.has_phone,
      'phone_captured', false,
      'merged_contact', false,
      'needs_human_attention', v_conv.needs_human_attention,
      'handover_mode', v_conv.handover_mode,
      'effective_handover_mode', v_eff_mode
    );
  end if;

  -- Branch B: INBOUND_CUSTOMER or SYSTEM_EVENT
  if v_extracted_phone is not null then
    -- Match active unshared owner first (preferring active ASSIGNED cycle in protection window)
    select cp.contact_id
      into v_phone_contact_id
      from public.crm_contact_phones cp
      left join public.crm_care_cycles c
        on c.contact_id = cp.contact_id
       and c.queue_state in ('QUEUED', 'ASSIGNED')
     where cp.phone_normalized = v_extracted_phone
       and cp.active = true
       and cp.is_shared_phone = false
     order by (c.queue_state = 'ASSIGNED') desc, (c.queue_state = 'QUEUED') desc, cp.created_at asc
     limit 1;

    if v_phone_contact_id is null then
      select exists (
        select 1 from public.crm_contact_phones cp
         where cp.phone_normalized = v_extracted_phone
           and cp.active = true
           and cp.is_shared_phone = true
      ) into v_phone_is_shared;

      if v_phone_is_shared then
        select cp.contact_id
          into v_phone_contact_id
          from public.crm_contact_phones cp
          join public.crm_contacts ct on ct.contact_id = cp.contact_id
          left join public.crm_care_cycles c
            on c.contact_id = cp.contact_id
           and c.queue_state in ('QUEUED', 'ASSIGNED')
         where cp.phone_normalized = v_extracted_phone
           and cp.active = true
           and ct.full_name_folded = public.crm__internal_fold_vietnamese(coalesce(v_conv.external_display_name, v_display_name))
         order by (c.queue_state = 'ASSIGNED') desc, (c.queue_state = 'QUEUED') desc, ct.created_at asc
         limit 1;
      end if;
    end if;
  end if;

  v_target_contact_id := coalesce(v_phone_contact_id, v_ref_contact_id);

  if v_conv.conversation_id is null then
    if v_target_contact_id is not null then
      select ct.*
        into v_final_contact
        from public.crm_contacts ct
       where ct.contact_id = v_target_contact_id
       for update;
      v_merged_contact := true;
    else
      v_name_norm := public.worker_identity_normalize_name(v_display_name);
      v_name_folded := public.crm__internal_fold_vietnamese(v_display_name);
      insert into public.crm_contacts (
        full_name, full_name_norm, full_name_folded, created_at, updated_at
      ) values (
        v_display_name, v_name_norm, v_name_folded, v_event_at, v_event_at
      ) returning * into v_final_contact;
    end if;

    select c.*
      into v_final_cycle
      from public.crm_care_cycles c
     where c.contact_id = v_final_contact.contact_id
       and c.queue_state in ('QUEUED', 'ASSIGNED')
     for update;
  else
    v_old_contact_id := v_conv.contact_id;
    if v_target_contact_id is not null and v_target_contact_id <> v_old_contact_id then
      -- Lock both contacts in ascending contact_id order
      perform 1
        from public.crm_contacts ct
       where ct.contact_id in (v_old_contact_id, v_target_contact_id)
       order by ct.contact_id asc
       for update;

      -- Lock any open cycles for both contacts in ascending care_cycle_id order
      perform 1
        from public.crm_care_cycles c
       where c.contact_id in (v_old_contact_id, v_target_contact_id)
         and c.queue_state in ('QUEUED', 'ASSIGNED')
       order by c.care_cycle_id asc
       for update;

      select ct.*
        into v_final_contact
        from public.crm_contacts ct
       where ct.contact_id = v_target_contact_id;

      select c.*
        into v_old_cycle
        from public.crm_care_cycles c
       where c.contact_id = v_old_contact_id
         and c.queue_state in ('QUEUED', 'ASSIGNED');

      select c.*
        into v_target_cycle
        from public.crm_care_cycles c
       where c.contact_id = v_target_contact_id
         and c.queue_state in ('QUEUED', 'ASSIGNED');

      if v_target_cycle.care_cycle_id is not null then
        -- Target contact already has an open cycle (e.g., Agent A's protected ASSIGNED or QUEUED)
        if v_old_cycle.care_cycle_id is not null then
          update public.crm_care_cycles c
             set queue_state = 'CLOSED',
                 stage = 'CLOSED_NO_CONVERT',
                 priority_reclaim_due_at = null,
                 close_reason_code = 'MERGED_INTO_EXISTING_CONTACT',
                 close_note = pg_catalog.left('Merged into contact ' || v_target_contact_id::text, 1000),
                 closed_at = v_event_at,
                 next_action_due_at = null,
                 version = c.version + 1
           where c.care_cycle_id = v_old_cycle.care_cycle_id;

          insert into public.crm_care_cycle_tags (care_cycle_id, tag_id, tagged_by_app_user_id, tagged_at)
          select v_target_cycle.care_cycle_id, cct.tag_id, cct.tagged_by_app_user_id, cct.tagged_at
            from public.crm_care_cycle_tags cct
           where cct.care_cycle_id = v_old_cycle.care_cycle_id
          on conflict (care_cycle_id, tag_id) do nothing;
        end if;

        if v_target_cycle.queue_state = 'ASSIGNED' then
          v_prot_expires := public.crm__internal_cycle_protection_expires_at(v_target_cycle.care_cycle_id);
          if v_old_cycle.care_cycle_id is not null
             and v_old_cycle.queue_state = 'ASSIGNED'
             and v_old_cycle.assigned_app_user_id is not null
             and v_target_cycle.assigned_app_user_id is distinct from v_old_cycle.assigned_app_user_id
             and v_prot_expires <= v_now then
            -- Protection expired: transfer open cycle to the active social-chat agent
            update public.crm_care_cycles c
               set previous_assigned_app_user_id = c.assigned_app_user_id,
                   assigned_app_user_id = v_old_cycle.assigned_app_user_id,
                   assigned_person_id = v_old_cycle.assigned_person_id,
                   assigned_at = v_event_at,
                   assignment_origin = 'INBOX_ASSIGN',
                   priority_reclaim_due_at = null,
                   stage = case when c.stage = 'NEW' then 'CONTACTING' else c.stage end,
                   acquisition_source_channel = v_source_channel,
                   version = c.version + 1
             where c.care_cycle_id = v_target_cycle.care_cycle_id
             returning * into v_target_cycle;
          elsif (v_old_cycle.care_cycle_id is null or v_old_cycle.queue_state <> 'ASSIGNED')
                and v_prot_expires <= v_now then
            -- Protection expired with no active social-chat agent: requeue rather than revive expired owner
            update public.crm_care_cycles c
               set queue_state = 'QUEUED',
                   stage = 'NEW',
                   previous_assigned_app_user_id = c.assigned_app_user_id,
                   assigned_app_user_id = null,
                   assigned_person_id = null,
                   assigned_at = null,
                   assignment_origin = null,
                   priority_reclaim_due_at = null,
                   acquisition_source_channel = v_source_channel,
                   version = c.version + 1
             where c.care_cycle_id = v_target_cycle.care_cycle_id
             returning * into v_target_cycle;
          end if;
        elsif v_target_cycle.queue_state = 'QUEUED'
              and v_old_cycle.care_cycle_id is not null
              and v_old_cycle.queue_state = 'ASSIGNED'
              and v_old_cycle.assigned_app_user_id is not null then
          -- Preserve active social-chat agent when merging onto an existing QUEUED cycle
          update public.crm_care_cycles c
             set queue_state = 'ASSIGNED',
                 stage = case when c.stage = 'NEW' then 'CONTACTING' else c.stage end,
                 assigned_app_user_id = v_old_cycle.assigned_app_user_id,
                 assigned_person_id = v_old_cycle.assigned_person_id,
                 assigned_at = v_event_at,
                 assignment_origin = 'INBOX_ASSIGN',
                 priority_reclaim_due_at = null,
                 acquisition_source_channel = v_source_channel,
                 version = c.version + 1
           where c.care_cycle_id = v_target_cycle.care_cycle_id
           returning * into v_target_cycle;
        end if;

        v_final_cycle := v_target_cycle;
      elsif v_old_cycle.care_cycle_id is not null then
        -- Target contact has no open cycle: close stub cycle cleanly & carry assignment onto target contact
        update public.crm_care_cycles c
           set queue_state = 'CLOSED',
               stage = 'CLOSED_NO_CONVERT',
               priority_reclaim_due_at = null,
               close_reason_code = 'MERGED_INTO_EXISTING_CONTACT',
               close_note = pg_catalog.left('Merged into contact ' || v_target_contact_id::text, 1000),
               closed_at = v_event_at,
               next_action_due_at = null,
               version = c.version + 1
         where c.care_cycle_id = v_old_cycle.care_cycle_id;

        insert into public.crm_care_cycles (
          contact_id, queue_state, stage,
          assigned_app_user_id, assigned_person_id, assigned_at,
          first_attempt_at, last_attempt_at, last_meaningful_touch_at,
          last_outcome_code, next_action_due_at,
          acquisition_source_channel, latest_source_channel, latest_source_at,
          target_project_id, target_industrial_park_id, target_brief_id,
          has_new_inbound_touch, reapplied_after_dnc, created_at, updated_at
        ) values (
          v_target_contact_id, v_old_cycle.queue_state, v_old_cycle.stage,
          v_old_cycle.assigned_app_user_id, v_old_cycle.assigned_person_id, v_old_cycle.assigned_at,
          v_old_cycle.first_attempt_at, v_old_cycle.last_attempt_at, v_old_cycle.last_meaningful_touch_at,
          v_old_cycle.last_outcome_code, v_old_cycle.next_action_due_at,
          coalesce(v_old_cycle.acquisition_source_channel, v_source_channel), v_source_channel, greatest(coalesce(v_old_cycle.latest_source_at, v_event_at), v_event_at),
          coalesce(v_old_cycle.target_project_id, v_final_contact.desired_project_id),
          coalesce(v_old_cycle.target_industrial_park_id, v_final_contact.desired_industrial_park_id),
          v_old_cycle.target_brief_id,
          true, v_old_cycle.reapplied_after_dnc or v_final_contact.do_not_contact,
          v_event_at, v_event_at
        ) returning * into v_final_cycle;

        insert into public.crm_care_cycle_tags (care_cycle_id, tag_id, tagged_by_app_user_id, tagged_at)
        select v_final_cycle.care_cycle_id, cct.tag_id, cct.tagged_by_app_user_id, cct.tagged_at
          from public.crm_care_cycle_tags cct
         where cct.care_cycle_id = v_old_cycle.care_cycle_id
        on conflict (care_cycle_id, tag_id) do nothing;
      end if;

      v_merged_contact := true;
    else
      select ct.*
        into v_final_contact
        from public.crm_contacts ct
       where ct.contact_id = v_old_contact_id
       for update;

      select c.*
        into v_final_cycle
        from public.crm_care_cycles c
       where c.contact_id = v_final_contact.contact_id
         and c.queue_state in ('QUEUED', 'ASSIGNED')
       for update;
    end if;
  end if;

  -- Attach extracted phone to final contact if not already attached
  if v_extracted_phone is not null then
    insert into public.crm_contact_phones (
      contact_id, phone_normalized, is_primary, is_shared_phone, active
    ) values (
      v_final_contact.contact_id,
      v_extracted_phone,
      not exists (
        select 1 from public.crm_contact_phones p
         where p.contact_id = v_final_contact.contact_id and p.active = true and p.is_primary = true
      ),
      v_phone_is_shared,
      true
    )
    on conflict (contact_id, phone_normalized) do update
      set active = true,
          is_shared_phone = public.crm_contact_phones.is_shared_phone or excluded.is_shared_phone;
  end if;

  select exists (
    select 1 from public.crm_contact_phones cp
     where cp.contact_id = v_final_contact.contact_id
       and cp.active = true
  ) into v_has_phone;

  v_phone_newly_captured := v_has_phone and not coalesce(v_conv.has_phone, false);

  -- Care cycle update or open when phone is captured
  if v_final_cycle.care_cycle_id is not null then
    if v_sender_kind = 'INBOUND_CUSTOMER' then
      update public.crm_care_cycles c
         set has_new_inbound_touch = true,
             last_meaningful_touch_at = case
               when c.queue_state = 'ASSIGNED'
                 then greatest(coalesce(c.last_meaningful_touch_at, v_event_at), v_event_at)
               else c.last_meaningful_touch_at
             end,
             acquisition_source_channel = public.crm__internal_resolve_cycle_acquisition_channel(
               c.acquisition_source_channel, c.queue_state, c.care_cycle_id, v_source_channel, v_now, null
             ),
             latest_source_channel = v_source_channel,
             latest_source_at = greatest(coalesce(c.latest_source_at, v_event_at), v_event_at),
             reapplied_after_dnc = c.reapplied_after_dnc or v_final_contact.do_not_contact,
             version = c.version + 1
       where c.care_cycle_id = v_final_cycle.care_cycle_id
       returning * into v_final_cycle;
    end if;
  elsif v_has_phone and v_sender_kind = 'INBOUND_CUSTOMER' then
    insert into public.crm_care_cycles (
      contact_id, queue_state, stage,
      acquisition_source_channel, latest_source_channel, latest_source_at,
      target_project_id, target_industrial_park_id,
      has_new_inbound_touch, reapplied_after_dnc,
      created_at, updated_at
    ) values (
      v_final_contact.contact_id, 'QUEUED', 'NEW',
      v_source_channel, v_source_channel, v_event_at,
      v_final_contact.desired_project_id, v_final_contact.desired_industrial_park_id,
      true, v_final_contact.do_not_contact,
      v_event_at, v_event_at
    ) returning * into v_final_cycle;
  end if;

  if v_sender_kind = 'INBOUND_CUSTOMER' then
    v_new_turns := coalesce(v_conv.inbound_turn_count, 0) + 1;
    v_body_folded := coalesce(public.crm__internal_fold_vietnamese(v_body_text), '');
    v_keyword_hit := (
      v_body_folded like '%nhan vien%'
      or v_body_folded like '%tu van%'
      or v_body_folded like '%nguoi that%'
      or v_body_folded like '%goi cho%'
    );
    v_trigger_attention := (
      (not v_has_phone and v_new_turns >= 2)
      or v_keyword_hit
      or v_phone_newly_captured
    );
  else
    v_new_turns := coalesce(v_conv.inbound_turn_count, 0);
  end if;

  if v_conv.conversation_id is null then
    insert into public.crm_conversations (
      channel_account_id, external_user_id, contact_id, care_cycle_id,
      external_display_name, external_avatar_url,
      has_phone, inbound_turn_count, needs_human_attention,
      handover_mode,
      window_free_until, window_api_until,
      unread_count,
      last_customer_message_at, waiting_agent_reply_since,
      last_message_preview, last_message_at,
      created_at, updated_at
    ) values (
      v_account.channel_account_id, v_ext_user_id, v_final_contact.contact_id, v_final_cycle.care_cycle_id,
      v_display_name, v_avatar_url,
      v_has_phone, v_new_turns, v_trigger_attention,
      'BOT_ACTIVE',
      case when v_sender_kind = 'INBOUND_CUSTOMER' then v_event_at + v_free_interval else null end,
      case when v_sender_kind = 'INBOUND_CUSTOMER' then v_event_at + interval '7 days' else null end,
      case when v_sender_kind = 'INBOUND_CUSTOMER' then 1 else 0 end,
      case when v_sender_kind = 'INBOUND_CUSTOMER' then v_event_at else null end,
      case when v_sender_kind = 'INBOUND_CUSTOMER' then v_event_at else null end,
      v_preview, v_event_at,
      v_event_at, v_event_at
    ) returning * into v_conv;
  else
    update public.crm_conversations cv
       set contact_id = v_final_contact.contact_id,
           care_cycle_id = coalesce(v_final_cycle.care_cycle_id, cv.care_cycle_id),
           external_display_name = coalesce(v_raw_display_name, cv.external_display_name),
           external_avatar_url = coalesce(v_avatar_url, cv.external_avatar_url),
           has_phone = v_has_phone,
           inbound_turn_count = v_new_turns,
           needs_human_attention = cv.needs_human_attention or v_trigger_attention,
           window_free_until = case
             when v_sender_kind = 'INBOUND_CUSTOMER'
               then greatest(coalesce(cv.window_free_until, v_event_at + v_free_interval), v_event_at + v_free_interval)
             else cv.window_free_until
           end,
           window_api_until = case
             when v_sender_kind = 'INBOUND_CUSTOMER'
               then greatest(coalesce(cv.window_api_until, v_event_at + interval '7 days'), v_event_at + interval '7 days')
             else cv.window_api_until
           end,
           unread_count = case
             when v_sender_kind = 'INBOUND_CUSTOMER' then cv.unread_count + 1
             else cv.unread_count
           end,
           last_customer_message_at = case
             when v_sender_kind = 'INBOUND_CUSTOMER'
               then greatest(coalesce(cv.last_customer_message_at, v_event_at), v_event_at)
             else cv.last_customer_message_at
           end,
           waiting_agent_reply_since = case
             when v_sender_kind = 'INBOUND_CUSTOMER'
               then coalesce(cv.waiting_agent_reply_since, v_event_at)
             else cv.waiting_agent_reply_since
           end,
           last_message_preview = v_preview,
           last_message_at = greatest(cv.last_message_at, v_event_at),
           version = cv.version + 1
     where cv.conversation_id = v_conv.conversation_id
     returning * into v_conv;
  end if;

  if v_final_cycle.care_cycle_id is not null and v_sender_kind = 'INBOUND_CUSTOMER' then
    insert into public.crm_lead_sources (
      contact_id, care_cycle_id, source_channel, idempotency_source_key,
      external_ref, raw_context, captured_at
    ) values (
      v_final_contact.contact_id,
      v_final_cycle.care_cycle_id,
      v_source_channel,
      'inbox:' || v_channel_kind || ':' || v_conv.conversation_id::text || ':' || v_final_cycle.care_cycle_id::text,
      pg_catalog.left(v_ext_user_id, 160),
      pg_catalog.jsonb_strip_nulls(
        pg_catalog.jsonb_build_object(
          'channel_account_id', v_account.channel_account_id,
          'conversation_id', v_conv.conversation_id,
          'tracking_ref', v_tracking_ref
        )
      ),
      v_event_at
    ) on conflict (idempotency_source_key) do nothing;
  end if;

  insert into public.crm_conversation_messages (
    conversation_id, provider_msg_id, sender_kind, sender_display_name,
    content_type, body_text, attachment_meta, extracted_phone_normalized,
    delivery_status, created_at
  ) values (
    v_conv.conversation_id,
    v_provider_msg_id,
    v_sender_kind,
    case when v_sender_kind = 'INBOUND_CUSTOMER' then v_conv.external_display_name else 'Hệ thống' end,
    v_content_type,
    v_body_text,
    case
      when v_tracking_ref is not null then v_attach || pg_catalog.jsonb_build_object('tracking_ref', v_tracking_ref)
      else v_attach
    end,
    v_extracted_phone,
    'DELIVERED',
    v_event_at
  ) returning message_id into v_msg_id;

  v_eff_mode := case
    when v_conv.handover_mode = 'HUMAN_TALKING' and v_conv.human_active_until is not null and v_conv.human_active_until > v_now
      then 'HUMAN_TALKING'
    else 'BOT_ACTIVE'
  end;

  return pg_catalog.jsonb_build_object(
    'deduplicated', false,
    'echo_upgraded', false,
    'conversation_id', v_conv.conversation_id,
    'contact_id', v_conv.contact_id,
    'care_cycle_id', v_conv.care_cycle_id,
    'message_id', v_msg_id,
    'sender_kind', v_sender_kind,
    'has_phone', v_conv.has_phone,
    'phone_captured', v_phone_newly_captured,
    'extracted_phone_normalized', v_extracted_phone,
    'merged_contact', v_merged_contact,
    'needs_human_attention', v_conv.needs_human_attention,
    'handover_mode', v_conv.handover_mode,
    'effective_handover_mode', v_eff_mode
  );
end;
$function$;

revoke all on function public.crm_ingest_webhook_event_v1(
  text, text, text, text, text, text, text, jsonb, text, text, text, text, text, timestamptz
) from public, anon, authenticated, service_role;
grant execute on function public.crm_ingest_webhook_event_v1(
  text, text, text, text, text, text, text, jsonb, text, text, text, text, text, timestamptz
) to service_role;

create or replace function public.crm_attach_phone_to_social_contact_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_conversation_id uuid,
  p_phone text,
  p_is_shared_phone boolean default false,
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
  v_op text := 'ATTACH_PHONE_SOCIAL_CONTACT';
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_phone text := public.crm__internal_normalize_phone(p_phone);
  v_is_shared boolean := coalesce(p_is_shared_phone, false);
  v_hash text;
  v_replayed jsonb;
  v_conv_meta record;
  v_conv public.crm_conversations%rowtype;
  v_conv_cycle public.crm_care_cycles%rowtype;
  v_conv_cycle_found boolean := false;
  v_existing_owner_id uuid := null;
  v_phone_already_shared boolean := false;
  v_owner_contact public.crm_contacts%rowtype;
  v_owner_cycle public.crm_care_cycles%rowtype;
  v_owner_cycle_found boolean := false;
  v_final_contact_id uuid;
  v_final_cycle public.crm_care_cycles%rowtype;
  v_merged boolean := false;
  v_reassigned_protected boolean := false;
  v_prot_expires timestamptz;
  v_channel_kind text;
  v_source_channel text;
  v_target_owner_user_id uuid;
  v_target_owner_person_id uuid;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  if p_conversation_id is null or v_phone is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'conversation_id', p_conversation_id,
      'phone', v_phone,
      'is_shared_phone', v_is_shared
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  -- Pre-read external key so canonical advisory lock order (conv_ext -> phone) matches webhook ingest
  select cv.channel_account_id, cv.external_user_id, ca.channel_kind
    into v_conv_meta
    from public.crm_conversations cv
    join public.crm_channel_accounts ca on ca.channel_account_id = cv.channel_account_id
   where cv.conversation_id = p_conversation_id;

  if not found then
    raise exception 'CONVERSATION_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_channel_kind := v_conv_meta.channel_kind;
  v_source_channel := case when v_channel_kind = 'ZALO_OA' then 'ZALO_OA' else 'FACEBOOK' end;

  perform pg_catalog.pg_advisory_xact_lock(
    public.crm__internal_lock_key('conv_ext:' || v_conv_meta.channel_account_id::text || ':' || v_conv_meta.external_user_id)
  );
  perform pg_catalog.pg_advisory_xact_lock(
    public.crm__internal_lock_key('phone:' || v_phone)
  );

  select cv.*
    into v_conv
    from public.crm_conversations cv
   where cv.conversation_id = p_conversation_id
   for update;

  select c.* into v_conv_cycle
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
  v_conv_cycle_found := found;

  if not v_can_manage then
    if not v_conv_cycle_found
       or v_conv_cycle.queue_state <> 'ASSIGNED'
       or v_conv_cycle.assigned_app_user_id is distinct from p_app_user_id then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
  end if;

  select exists (
    select 1 from public.crm_contact_phones cp
     where cp.phone_normalized = v_phone
       and cp.active = true
       and cp.is_shared_phone = true
  ) into v_phone_already_shared;

  if v_phone_already_shared then
    v_is_shared := true;
  end if;

  if not v_is_shared then
    select cp.contact_id
      into v_existing_owner_id
      from public.crm_contact_phones cp
     where cp.phone_normalized = v_phone
       and cp.active = true
       and cp.is_shared_phone = false
       and cp.contact_id <> v_conv.contact_id
     limit 1;
  end if;

  if v_existing_owner_id is not null and not v_is_shared then
    -- Lock both contacts ascending, then open cycles ascending
    perform 1
      from public.crm_contacts ct
     where ct.contact_id in (v_conv.contact_id, v_existing_owner_id)
     order by ct.contact_id asc
     for update;

    perform 1
      from public.crm_care_cycles c
     where c.contact_id in (v_conv.contact_id, v_existing_owner_id)
       and c.queue_state in ('QUEUED', 'ASSIGNED')
     order by c.care_cycle_id asc
     for update;

    select ct.* into v_owner_contact
      from public.crm_contacts ct
     where ct.contact_id = v_existing_owner_id;

    select c.* into v_conv_cycle
      from public.crm_care_cycles c
     where c.contact_id = v_conv.contact_id
       and c.queue_state in ('QUEUED', 'ASSIGNED');
    v_conv_cycle_found := found;

    select c.* into v_owner_cycle
      from public.crm_care_cycles c
     where c.contact_id = v_existing_owner_id
       and c.queue_state in ('QUEUED', 'ASSIGNED');
    v_owner_cycle_found := found;

    v_merged := true;
    v_final_contact_id := v_existing_owner_id;

    if v_owner_cycle_found then
      -- Close stub cycle on old social contact cleanly and preserve its tags
      if v_conv_cycle_found then
        update public.crm_care_cycles c
           set queue_state = 'CLOSED',
               stage = 'CLOSED_NO_CONVERT',
               priority_reclaim_due_at = null,
               close_reason_code = 'MERGED_INTO_EXISTING_CONTACT',
               close_note = pg_catalog.left('Merged into contact ' || v_existing_owner_id::text, 1000),
               closed_at = v_now,
               next_action_due_at = null,
               version = c.version + 1
         where c.care_cycle_id = v_conv_cycle.care_cycle_id;

        insert into public.crm_care_cycle_tags (care_cycle_id, tag_id, tagged_by_app_user_id, tagged_at)
        select v_owner_cycle.care_cycle_id, cct.tag_id, cct.tagged_by_app_user_id, cct.tagged_at
          from public.crm_care_cycle_tags cct
         where cct.care_cycle_id = v_conv_cycle.care_cycle_id
        on conflict (care_cycle_id, tag_id) do nothing;
      end if;

      if v_owner_cycle.queue_state = 'ASSIGNED' then
        v_target_owner_user_id := coalesce(
          case when v_conv_cycle_found then v_conv_cycle.assigned_app_user_id else null end,
          p_app_user_id
        );
        v_prot_expires := public.crm__internal_cycle_protection_expires_at(v_owner_cycle.care_cycle_id);
        if v_owner_cycle.assigned_app_user_id <> v_target_owner_user_id and v_prot_expires > v_now then
          -- Respect existing owner's active dynamic protection window
          v_reassigned_protected := true;
          update public.crm_care_cycles c
             set has_new_inbound_touch = true,
                 acquisition_source_channel = public.crm__internal_resolve_cycle_acquisition_channel(
                   c.acquisition_source_channel, c.queue_state, c.care_cycle_id, v_source_channel, v_now, v_prot_expires
                 ),
                 latest_source_channel = v_source_channel,
                 latest_source_at = greatest(coalesce(c.latest_source_at, v_now), v_now),
                 version = c.version + 1
           where c.care_cycle_id = v_owner_cycle.care_cycle_id
           returning * into v_final_cycle;
        elsif v_owner_cycle.assigned_app_user_id <> v_target_owner_user_id and v_prot_expires <= v_now then
          -- Protection expired: transfer open cycle to current conversation owner
          v_target_owner_person_id := public.crm__internal_resolve_active_person_id(v_target_owner_user_id);
          update public.crm_care_cycles c
             set previous_assigned_app_user_id = c.assigned_app_user_id,
                 assigned_app_user_id = v_target_owner_user_id,
                 assigned_person_id = v_target_owner_person_id,
                 assigned_at = v_now,
                 assignment_origin = 'INBOX_ASSIGN',
                 priority_reclaim_due_at = null,
                 stage = case when c.stage = 'NEW' then 'CONTACTING' else c.stage end,
                 acquisition_source_channel = v_source_channel,
                 latest_source_channel = v_source_channel,
                 latest_source_at = greatest(coalesce(c.latest_source_at, v_now), v_now),
                 version = c.version + 1
           where c.care_cycle_id = v_owner_cycle.care_cycle_id
           returning * into v_final_cycle;
        else
          update public.crm_care_cycles c
             set acquisition_source_channel = public.crm__internal_resolve_cycle_acquisition_channel(
                   c.acquisition_source_channel, c.queue_state, c.care_cycle_id, v_source_channel, v_now, v_prot_expires
                 ),
                 latest_source_channel = v_source_channel,
                 latest_source_at = greatest(coalesce(c.latest_source_at, v_now), v_now),
                 version = c.version + 1
           where c.care_cycle_id = v_owner_cycle.care_cycle_id
           returning * into v_final_cycle;
        end if;
      else
        -- Owner's cycle is QUEUED -> assign to current conversation owner (or keep QUEUED if manager unassigned)
        v_target_owner_user_id := case
          when v_conv_cycle_found and v_conv_cycle.assigned_app_user_id is not null then v_conv_cycle.assigned_app_user_id
          when not v_can_manage then p_app_user_id
          else null
        end;
        if v_target_owner_user_id is not null then
          v_target_owner_person_id := public.crm__internal_resolve_active_person_id(v_target_owner_user_id);
          update public.crm_care_cycles c
             set queue_state = 'ASSIGNED',
                 stage = case when c.stage = 'NEW' then 'CONTACTING' else c.stage end,
                 assigned_app_user_id = v_target_owner_user_id,
                 assigned_person_id = v_target_owner_person_id,
                 assigned_at = v_now,
                 assignment_origin = 'INBOX_ASSIGN',
                 priority_reclaim_due_at = null,
                 acquisition_source_channel = v_source_channel,
                 latest_source_channel = v_source_channel,
                 latest_source_at = greatest(coalesce(c.latest_source_at, v_now), v_now),
                 version = c.version + 1
           where c.care_cycle_id = v_owner_cycle.care_cycle_id
           returning * into v_final_cycle;
        else
          update public.crm_care_cycles c
             set acquisition_source_channel = v_source_channel,
                 latest_source_channel = v_source_channel,
                 latest_source_at = greatest(coalesce(c.latest_source_at, v_now), v_now),
                 version = c.version + 1
           where c.care_cycle_id = v_owner_cycle.care_cycle_id
           returning * into v_final_cycle;
        end if;
      end if;
    elsif v_conv_cycle_found then
      -- Owner has no open cycle: close stub cycle cleanly & open carried cycle on owner contact
      update public.crm_care_cycles c
         set queue_state = 'CLOSED',
             stage = 'CLOSED_NO_CONVERT',
             priority_reclaim_due_at = null,
             close_reason_code = 'MERGED_INTO_EXISTING_CONTACT',
             close_note = pg_catalog.left('Merged into contact ' || v_existing_owner_id::text, 1000),
             closed_at = v_now,
             next_action_due_at = null,
             version = c.version + 1
       where c.care_cycle_id = v_conv_cycle.care_cycle_id;

      insert into public.crm_care_cycles (
        contact_id, queue_state, stage,
        assigned_app_user_id, assigned_person_id, assigned_at,
        first_attempt_at, last_attempt_at, last_meaningful_touch_at,
        last_outcome_code, next_action_due_at,
        acquisition_source_channel, latest_source_channel, latest_source_at,
        target_project_id, target_industrial_park_id, target_brief_id,
        has_new_inbound_touch, reapplied_after_dnc, created_at, updated_at
      ) values (
        v_existing_owner_id, v_conv_cycle.queue_state, v_conv_cycle.stage,
        v_conv_cycle.assigned_app_user_id, v_conv_cycle.assigned_person_id, v_conv_cycle.assigned_at,
        v_conv_cycle.first_attempt_at, v_conv_cycle.last_attempt_at, v_conv_cycle.last_meaningful_touch_at,
        v_conv_cycle.last_outcome_code, v_conv_cycle.next_action_due_at,
        coalesce(v_conv_cycle.acquisition_source_channel, v_source_channel), v_source_channel, v_now,
        coalesce(v_conv_cycle.target_project_id, v_owner_contact.desired_project_id),
        coalesce(v_conv_cycle.target_industrial_park_id, v_owner_contact.desired_industrial_park_id),
        v_conv_cycle.target_brief_id,
        v_conv_cycle.has_new_inbound_touch, v_conv_cycle.reapplied_after_dnc or v_owner_contact.do_not_contact,
        v_now, v_now
      ) returning * into v_final_cycle;

      insert into public.crm_care_cycle_tags (care_cycle_id, tag_id, tagged_by_app_user_id, tagged_at)
      select v_final_cycle.care_cycle_id, cct.tag_id, cct.tagged_by_app_user_id, cct.tagged_at
        from public.crm_care_cycle_tags cct
       where cct.care_cycle_id = v_conv_cycle.care_cycle_id
      on conflict (care_cycle_id, tag_id) do nothing;
    else
      insert into public.crm_care_cycles (
        contact_id, queue_state, stage,
        acquisition_source_channel, latest_source_channel, latest_source_at,
        target_project_id, target_industrial_park_id,
        reapplied_after_dnc, created_at, updated_at
      ) values (
        v_existing_owner_id, 'QUEUED', 'NEW',
        v_source_channel, v_source_channel, v_now,
        v_owner_contact.desired_project_id, v_owner_contact.desired_industrial_park_id,
        v_owner_contact.do_not_contact, v_now, v_now
      ) returning * into v_final_cycle;
    end if;

    update public.crm_conversations cv
       set contact_id = v_final_contact_id,
           care_cycle_id = v_final_cycle.care_cycle_id,
           has_phone = true,
           version = cv.version + 1
     where cv.conversation_id = v_conv.conversation_id
     returning * into v_conv;
  else
    -- Attach phone directly to conversation's current contact
    select ct.* into v_owner_contact
      from public.crm_contacts ct
     where ct.contact_id = v_conv.contact_id
     for update;

    select c.* into v_final_cycle
      from public.crm_care_cycles c
     where c.contact_id = v_conv.contact_id
       and c.queue_state in ('QUEUED', 'ASSIGNED')
     for update;

    if v_is_shared then
      update public.crm_contact_phones
         set is_shared_phone = true
       where phone_normalized = v_phone
         and active = true
         and is_shared_phone = false;
    end if;

    insert into public.crm_contact_phones (
      contact_id, phone_normalized, is_primary, is_shared_phone, active
    ) values (
      v_conv.contact_id,
      v_phone,
      not exists (
        select 1 from public.crm_contact_phones p
         where p.contact_id = v_conv.contact_id and p.active = true and p.is_primary = true
      ),
      v_is_shared,
      true
    )
    on conflict (contact_id, phone_normalized) do update
      set active = true,
          is_shared_phone = public.crm_contact_phones.is_shared_phone or excluded.is_shared_phone;

    v_final_contact_id := v_conv.contact_id;

    if v_final_cycle.care_cycle_id is null then
      insert into public.crm_care_cycles (
        contact_id, queue_state, stage,
        acquisition_source_channel, latest_source_channel, latest_source_at,
        target_project_id, target_industrial_park_id,
        reapplied_after_dnc, created_at, updated_at
      ) values (
        v_conv.contact_id, 'QUEUED', 'NEW',
        v_source_channel, v_source_channel, v_now,
        v_owner_contact.desired_project_id, v_owner_contact.desired_industrial_park_id,
        v_owner_contact.do_not_contact, v_now, v_now
      ) returning * into v_final_cycle;
    else
      update public.crm_care_cycles c
         set acquisition_source_channel = public.crm__internal_resolve_cycle_acquisition_channel(
               c.acquisition_source_channel, c.queue_state, c.care_cycle_id, v_source_channel, v_now, null
             ),
             latest_source_channel = v_source_channel,
             latest_source_at = greatest(coalesce(c.latest_source_at, v_now), v_now),
             version = c.version + 1
       where c.care_cycle_id = v_final_cycle.care_cycle_id
       returning * into v_final_cycle;
    end if;

    update public.crm_conversations cv
       set care_cycle_id = v_final_cycle.care_cycle_id,
           has_phone = true,
           version = cv.version + 1
     where cv.conversation_id = v_conv.conversation_id
     returning * into v_conv;
  end if;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'conversation_id', v_conv.conversation_id,
      'contact_id', v_final_contact_id,
      'care_cycle_id', v_final_cycle.care_cycle_id,
      'phone_normalized', v_phone,
      'is_shared_phone', v_is_shared,
      'has_phone', true,
      'merged_contact', v_merged,
      'reassigned_to_protected_owner', v_reassigned_protected,
      'assigned_app_user_id', v_final_cycle.assigned_app_user_id,
      'queue_state', v_final_cycle.queue_state,
      'stage', v_final_cycle.stage
    )
  );
end;
$function$;

revoke all on function public.crm_attach_phone_to_social_contact_v1(
  uuid, uuid, uuid, text, boolean, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_attach_phone_to_social_contact_v1(
  uuid, uuid, uuid, text, boolean, text
) to service_role;

create or replace function public.crm_assign_or_claim_conversation_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_action text,
  p_conversation_id uuid default null,
  p_target_app_user_id uuid default null,
  p_reason text default null,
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
  v_op text := 'ASSIGN_OR_CLAIM_CONVERSATION';
  v_action text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_action, '')));
  v_reason text := nullif(pg_catalog.btrim(p_reason), '');
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_target_user_id uuid;
  v_target_person_id uuid;
  v_target_display_name text;
  v_old_owner_id uuid := null;
  v_hash text;
  v_replayed jsonb;
  v_conv public.crm_conversations%rowtype;
  v_contact public.crm_contacts%rowtype;
  v_cycle public.crm_care_cycles%rowtype;
  v_channel_kind text;
  v_source_channel text;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  if v_action not in ('CLAIM', 'ASSIGN', 'REASSIGN') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  -- Pillar 2: CLAIM is strictly forbidden for non-managers (PT403 CRM_FORBIDDEN)
  if v_action = 'CLAIM' then
    if not v_can_manage then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
    v_target_user_id := p_app_user_id;
  else
    if not v_can_manage then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
    if p_conversation_id is null or p_target_app_user_id is null then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
    if not exists (
      select 1 from public.direct_entry_app_users u
       where u.app_user_id = p_target_app_user_id and u.enabled = true
    ) or public.direct_entry_authz__internal_is_external_account(p_target_app_user_id) then
      raise exception 'CRM_TARGET_USER_INVALID' using errcode = 'PT400';
    end if;
    v_target_user_id := p_target_app_user_id;
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'action', v_action,
      'conversation_id', p_conversation_id,
      'target_app_user_id', v_target_user_id,
      'reason', v_reason
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  v_target_person_id := public.crm__internal_resolve_active_person_id(v_target_user_id);
  v_target_display_name := public.crm__internal_resolve_user_display_name(v_target_user_id);

  -- Canonical lock order: (3) crm_conversations -> (4) crm_contacts -> (5) crm_care_cycles
  if v_action = 'CLAIM' then
    if p_conversation_id is not null then
      select cv.*
        into v_conv
        from public.crm_conversations cv
       where cv.conversation_id = p_conversation_id
       for update skip locked;

      if not found then
        if not exists (select 1 from public.crm_conversations x where x.conversation_id = p_conversation_id) then
          raise exception 'CONVERSATION_NOT_FOUND' using errcode = 'P0002';
        end if;
        raise exception 'CONVERSATION_ALREADY_CLAIMED' using errcode = 'PT409';
      end if;
    else
      select cv.*
        into v_conv
        from public.crm_conversations cv
       where not exists (
               select 1 from public.crm_care_cycles oc
                where oc.contact_id = cv.contact_id
                  and oc.queue_state = 'ASSIGNED'
             )
         and (
               cv.needs_human_attention = true
               or exists (
                 select 1 from public.crm_care_cycles oc
                  where oc.contact_id = cv.contact_id
                    and oc.queue_state = 'QUEUED'
                    and not oc.archived_to_stop_care
               )
             )
       order by cv.needs_human_attention desc,
                (cv.waiting_agent_reply_since is not null) desc,
                cv.waiting_agent_reply_since asc nulls last,
                cv.last_message_at asc,
                cv.conversation_id asc
       limit 1
       for update of cv skip locked;

      if not found then
        return public.crm__internal_idem_save(
          v_scope, v_op, p_idempotency_key, v_hash,
          pg_catalog.jsonb_build_object(
            'claimed', false,
            'action', v_action,
            'conversation_id', null,
            'care_cycle_id', null
          )
        );
      end if;
    end if;
  else
    select cv.*
      into v_conv
      from public.crm_conversations cv
     where cv.conversation_id = p_conversation_id
     for update;

    if not found then
      raise exception 'CONVERSATION_NOT_FOUND' using errcode = 'P0002';
    end if;
  end if;

  select ct.*
    into v_contact
    from public.crm_contacts ct
   where ct.contact_id = v_conv.contact_id
   for update;

  select ca.channel_kind
    into v_channel_kind
    from public.crm_channel_accounts ca
   where ca.channel_account_id = v_conv.channel_account_id;

  v_source_channel := case when v_channel_kind = 'ZALO_OA' then 'ZALO_OA' else 'FACEBOOK' end;

  select c.*
    into v_cycle
    from public.crm_care_cycles c
   where c.contact_id = v_conv.contact_id
     and c.queue_state in ('QUEUED', 'ASSIGNED')
   for update;

  if found then
    if v_cycle.queue_state = 'ASSIGNED'
       and v_cycle.assigned_app_user_id is distinct from v_target_user_id
       and v_action in ('CLAIM', 'ASSIGN') then
      raise exception 'CONVERSATION_ALREADY_ASSIGNED' using errcode = 'PT409';
    end if;

    v_old_owner_id := v_cycle.assigned_app_user_id;

    update public.crm_care_cycles c
       set queue_state = 'ASSIGNED',
           stage = case when c.stage = 'NEW' then 'CONTACTING' else c.stage end,
           previous_assigned_app_user_id = case
             when v_old_owner_id is not null and v_old_owner_id is distinct from v_target_user_id
               then v_old_owner_id
             else c.previous_assigned_app_user_id
           end,
           assigned_app_user_id = v_target_user_id,
           assigned_person_id = v_target_person_id,
           assigned_at = v_now,
           assignment_origin = 'INBOX_ASSIGN',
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
     where c.care_cycle_id = v_cycle.care_cycle_id
     returning * into v_cycle;
  else
    insert into public.crm_care_cycles (
      contact_id, queue_state, stage,
      assigned_app_user_id, assigned_person_id, assigned_at,
      assignment_origin, priority_reclaim_due_at,
      acquisition_source_channel, latest_source_channel, latest_source_at,
      target_project_id, target_industrial_park_id,
      has_new_inbound_touch, reapplied_after_dnc,
      created_at, updated_at
    ) values (
      v_conv.contact_id, 'ASSIGNED', 'CONTACTING',
      v_target_user_id, v_target_person_id, v_now,
      'INBOX_ASSIGN', null,
      v_source_channel, v_source_channel, coalesce(v_conv.last_customer_message_at, v_now),
      v_contact.desired_project_id, v_contact.desired_industrial_park_id,
      (v_conv.waiting_agent_reply_since is not null), v_contact.do_not_contact,
      v_now, v_now
    ) returning * into v_cycle;

    insert into public.crm_lead_sources (
      contact_id, care_cycle_id, source_channel, idempotency_source_key,
      external_ref, raw_context, captured_at, created_by_app_user_id
    ) values (
      v_conv.contact_id,
      v_cycle.care_cycle_id,
      v_source_channel,
      'inbox_assign:' || v_conv.conversation_id::text || ':' || v_cycle.care_cycle_id::text,
      pg_catalog.left(v_conv.external_user_id, 160),
      pg_catalog.jsonb_build_object(
        'channel_account_id', v_conv.channel_account_id,
        'conversation_id', v_conv.conversation_id,
        'has_phone', v_conv.has_phone
      ),
      v_now,
      p_app_user_id
    ) on conflict (idempotency_source_key) do nothing;
  end if;

  insert into public.crm_assignment_events (
    care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
    actor_app_user_id, reason, metadata, created_at
  ) values (
    v_cycle.care_cycle_id,
    'INBOX_ASSIGN',
    v_old_owner_id,
    v_target_user_id,
    p_app_user_id,
    pg_catalog.left(v_reason, 500),
    pg_catalog.jsonb_build_object(
      'action', v_action,
      'conversation_id', v_conv.conversation_id
    ),
    v_now
  );

  update public.crm_conversations cv
     set care_cycle_id = v_cycle.care_cycle_id,
         handover_mode = 'HUMAN_TALKING',
         human_active_until = v_now + interval '15 minutes',
         needs_human_attention = false,
         version = cv.version + 1
   where cv.conversation_id = v_conv.conversation_id
   returning * into v_conv;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'claimed', true,
      'action', v_action,
      'conversation_id', v_conv.conversation_id,
      'contact_id', v_conv.contact_id,
      'care_cycle_id', v_cycle.care_cycle_id,
      'assigned_app_user_id', v_cycle.assigned_app_user_id,
      'assigned_display_name', v_target_display_name,
      'assignment_origin', v_cycle.assignment_origin,
      'priority_reclaim_due_at', public.crm__internal_iso_utc(v_cycle.priority_reclaim_due_at),
      'queue_state', v_cycle.queue_state,
      'stage', v_cycle.stage,
      'has_phone', v_conv.has_phone,
      'handover_mode', v_conv.handover_mode,
      'human_active_until', public.crm__internal_iso_utc(v_conv.human_active_until),
      'version', v_conv.version
    )
  );
end;
$function$;

revoke all on function public.crm_assign_or_claim_conversation_v1(
  uuid, uuid, text, uuid, uuid, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_assign_or_claim_conversation_v1(
  uuid, uuid, text, uuid, uuid, text, text
) to service_role;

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

-- =============================================================================
-- SECTION 3: Automatic Sync Trigger on crm_conversions + Approval Sync + Guard
-- =============================================================================

create or replace function public.crm__internal_trg_conversion_ads_sync()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_prev_sync text := pg_catalog.current_setting('app.crm_ads_attribution_sync', true);
  v_acq text := null;
  v_entry record;
  v_is_ads boolean := false;
  v_ads_channel text := null;
  v_before_guc_key text;
  v_had_before_guc boolean;
begin
  if tg_op = 'UPDATE'
     and old.status = 'CONFIRMED'
     and old.entry_id is not null
     and (new.status <> 'CONFIRMED' or new.entry_id is distinct from old.entry_id) then
    if not exists (
      select 1
        from public.crm_conversions cx
       where cx.entry_id = old.entry_id
         and cx.status = 'CONFIRMED'
         and cx.conversion_id <> new.conversion_id
    ) then
      v_before_guc_key := 'bi.worker_edit_history_before_' || pg_catalog.replace(old.entry_id::text, '-', '');
      v_had_before_guc := nullif(pg_catalog.current_setting(v_before_guc_key, true), '') is not null;

      perform pg_catalog.set_config('app.crm_ads_attribution_sync', '1', true);
      update public.direct_entries e
         set is_ads_lead = false,
             ads_source_channel = null,
             source_crm_conversion_id = null,
             source_crm_care_cycle_id = null
       where e.entry_id = old.entry_id
         and (
           e.is_ads_lead is distinct from false
           or e.ads_source_channel is not null
           or e.source_crm_conversion_id is not null
           or e.source_crm_care_cycle_id is not null
         );
      perform pg_catalog.set_config('app.crm_ads_attribution_sync', coalesce(v_prev_sync, ''), true);
      if not v_had_before_guc then
        perform pg_catalog.set_config(v_before_guc_key, '', true);
      end if;
    end if;
  end if;

  if new.status = 'CONFIRMED' and new.entry_id is not null then
    select c.acquisition_source_channel
      into v_acq
      from public.crm_care_cycles c
     where c.care_cycle_id = new.care_cycle_id;

    select e.entry_id, e.provider_type, e.collaborator_id,
           e.is_ads_lead, e.ads_source_channel,
           e.source_crm_conversion_id, e.source_crm_care_cycle_id
      into v_entry
      from public.direct_entries e
     where e.entry_id = new.entry_id;

    if found then
      v_is_ads := (
        coalesce(v_acq, '') in ('ZALO_OA', 'FACEBOOK')
        and v_entry.provider_type = 'hrp'
        and v_entry.collaborator_id is null
      );
      v_ads_channel := case when v_is_ads then v_acq else null end;

      if v_entry.is_ads_lead is distinct from v_is_ads
         or v_entry.ads_source_channel is distinct from v_ads_channel
         or v_entry.source_crm_conversion_id is distinct from new.conversion_id
         or v_entry.source_crm_care_cycle_id is distinct from new.care_cycle_id then
        v_before_guc_key := 'bi.worker_edit_history_before_' || pg_catalog.replace(new.entry_id::text, '-', '');
        v_had_before_guc := nullif(pg_catalog.current_setting(v_before_guc_key, true), '') is not null;

        perform pg_catalog.set_config('app.crm_ads_attribution_sync', '1', true);
        update public.direct_entries e
           set is_ads_lead = v_is_ads,
               ads_source_channel = v_ads_channel,
               source_crm_conversion_id = new.conversion_id,
               source_crm_care_cycle_id = new.care_cycle_id
         where e.entry_id = new.entry_id;
        perform pg_catalog.set_config('app.crm_ads_attribution_sync', coalesce(v_prev_sync, ''), true);
        if not v_had_before_guc then
          perform pg_catalog.set_config(v_before_guc_key, '', true);
        end if;
      end if;
    end if;
  end if;

  return null;
end;
$function$;

revoke all on function public.crm__internal_trg_conversion_ads_sync()
  from public, anon, authenticated, service_role;

drop trigger if exists crm_conversions_ads_attribution_sync_trg on public.crm_conversions;
create trigger crm_conversions_ads_attribution_sync_trg
  after insert or update on public.crm_conversions
  for each row execute function public.crm__internal_trg_conversion_ads_sync();


create or replace function public.crm__internal_sync_entry_recruiter_on_approval(
  p_entry_id uuid,
  p_winner_app_user_id uuid,
  p_actor_auth_subject uuid,
  p_actor_app_user_id uuid,
  p_reason text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth_date date := public.direct_entry_authorization_date();
  v_target_recruiter_id uuid := null;
  v_provider_count integer := 0;
  v_provider_type text := null;
  v_vendor_id text := null;
  v_team_count integer := 0;
  v_target_team_id uuid := null;
  v_recruiter_eligible boolean := false;
  v_recruiter_skip_reason text := 'NO_LINKED_HRP_RECRUITER';
  v_recruiter_needs_change boolean := false;
  v_claimed_project_id text := null;
  v_project_needs_change boolean := false;
  v_project_skip_reason text := null;
  v_submission_id uuid := null;
  v_submission_state text := null;
  v_entry public.direct_entries%rowtype;
  v_root_worker_id uuid := null;
  v_canon_nid text := null;
  v_eff_actor_app_user_id uuid;
  v_eff_auth_subject uuid;
  v_reason_text text;
  v_reason_id uuid;
  v_winning_conv_id uuid := null;
  v_winning_conv_status text := null;
  v_winning_cycle_id uuid := null;
  v_winning_acq_channel text := null;
  v_winning_is_oa_fb boolean := false;
  v_collaborator_needs_clear boolean := false;
  v_sync_ads_cols boolean := false;
  v_prev_ads_sync_guc text := null;
  v_before jsonb;
  v_after jsonb;
  v_revision_id uuid;
  v_changed_fields text[];
begin
  if p_entry_id is null or p_winner_app_user_id is null then
    return pg_catalog.jsonb_build_object(
      'updated', false,
      'recruiter_updated', false,
      'project_updated', false,
      'reason', 'MISSING_INPUT'
    );
  end if;

  v_target_recruiter_id := public.crm__internal_resolve_advisor_hrp_recruiter_id(p_winner_app_user_id);
  if v_target_recruiter_id is not null then
    if not exists (
      select 1
        from public.recruiters r
       where r.recruiter_id = v_target_recruiter_id
         and r.active = true
    ) then
      v_recruiter_skip_reason := 'RECRUITER_INACTIVE';
    else
      select pg_catalog.count(*)::integer,
             pg_catalog.min(m.provider_type),
             pg_catalog.min(m.vendor_id)
        into v_provider_count, v_provider_type, v_vendor_id
        from public.recruiter_provider_memberships m
       where m.recruiter_id = v_target_recruiter_id
         and m.valid_from <= v_auth_date
         and (m.valid_to is null or v_auth_date < m.valid_to)
         and (m.valid_to is null or m.valid_to > m.valid_from);

      if v_provider_count <> 1 or v_provider_type is distinct from 'hrp' or v_vendor_id is not null then
        v_recruiter_skip_reason := 'PROVIDER_MEMBERSHIP_NOT_ELIGIBLE';
      else
        select pg_catalog.count(*)::integer,
               (pg_catalog.array_agg(m.team_id order by m.team_id))[1]
          into v_team_count, v_target_team_id
          from public.recruiter_team_memberships m
          join public.teams t
            on t.team_id = m.team_id
           and t.active = true
         where m.recruiter_id = v_target_recruiter_id
           and m.valid_from <= v_auth_date
           and (m.valid_to is null or v_auth_date < m.valid_to)
           and (m.valid_to is null or m.valid_to > m.valid_from);

        if v_team_count <> 1 or v_target_team_id is null then
          v_recruiter_skip_reason := 'TEAM_MEMBERSHIP_NOT_ELIGIBLE';
        else
          v_recruiter_eligible := true;
        end if;
      end if;
    end if;
  end if;

  -- Resolve CRM claimed target project (from matched conversion first, else dispute cycle)
  select coalesce(cv.target_project_id, c.target_project_id)
    into v_claimed_project_id
    from public.crm_conversions cv
    left join public.crm_care_cycles c on c.care_cycle_id = cv.care_cycle_id
   where cv.marketing_owner_app_user_id = p_winner_app_user_id
     and (cv.entry_id = p_entry_id or cv.candidate_entry_id = p_entry_id)
     and coalesce(cv.target_project_id, c.target_project_id) is not null
   order by (cv.status = 'CONFIRMED') desc, cv.updated_at desc, cv.conversion_id desc
   limit 1;

  if v_claimed_project_id is null then
    select c.target_project_id
      into v_claimed_project_id
      from public.crm_attribution_disputes d
      join public.crm_care_cycles c on c.care_cycle_id = d.care_cycle_id
     where d.entry_id = p_entry_id
       and d.claimant_app_user_id = p_winner_app_user_id
       and c.target_project_id is not null
     order by d.updated_at desc, d.dispute_id desc
     limit 1;
  end if;

  select cv.conversion_id, cv.status, cv.care_cycle_id, c.acquisition_source_channel
    into v_winning_conv_id, v_winning_conv_status, v_winning_cycle_id, v_winning_acq_channel
    from public.crm_conversions cv
    left join public.crm_care_cycles c on c.care_cycle_id = cv.care_cycle_id
   where cv.marketing_owner_app_user_id = p_winner_app_user_id
     and (cv.entry_id = p_entry_id or cv.candidate_entry_id = p_entry_id)
   order by (cv.status = 'CONFIRMED') desc, cv.updated_at desc, cv.conversion_id desc
   limit 1;

  if v_winning_cycle_id is null then
    select c.care_cycle_id, c.acquisition_source_channel
      into v_winning_cycle_id, v_winning_acq_channel
      from public.crm_attribution_disputes d
      join public.crm_care_cycles c on c.care_cycle_id = d.care_cycle_id
     where d.entry_id = p_entry_id
       and d.claimant_app_user_id = p_winner_app_user_id
     order by d.updated_at desc, d.dispute_id desc
     limit 1;
  end if;

  v_winning_is_oa_fb := coalesce(v_winning_acq_channel, '') in ('ZALO_OA', 'FACEBOOK');

  select e.submission_id
    into v_submission_id
    from public.direct_entries e
   where e.entry_id = p_entry_id;

  if v_submission_id is null then
    return pg_catalog.jsonb_build_object(
      'updated', false,
      'recruiter_updated', false,
      'project_updated', false,
      'reason', 'ENTRY_NOT_FOUND'
    );
  end if;

  select s.state
    into v_submission_state
    from public.direct_entry_submissions s
   where s.submission_id = v_submission_id
   for update;

  select e.*
    into v_entry
    from public.direct_entries e
   where e.entry_id = p_entry_id
   for update;

  if not found
     or v_submission_state is distinct from 'SUBMITTED'
     or v_entry.voided_at is not null
     or v_entry.deleted_at is not null
     or not exists (
       select 1
         from public.direct_entry_projects p
        where p.project_id = v_entry.project_id
          and p.active = true
     ) then
    return pg_catalog.jsonb_build_object(
      'updated', false,
      'recruiter_updated', false,
      'project_updated', false,
      'reason', 'ENTRY_NOT_ELIGIBLE'
    );
  end if;

  if v_recruiter_eligible then
    v_collaborator_needs_clear := (
      v_entry.collaborator_id is not null
      and (
        v_winning_is_oa_fb
        or v_entry.recruiter_id is distinct from v_target_recruiter_id
        or v_entry.provider_type is distinct from 'hrp'
      )
    );
    v_recruiter_needs_change := (
      v_entry.recruiter_id is distinct from v_target_recruiter_id
      or v_entry.provider_type is distinct from 'hrp'
      or v_entry.team_id is distinct from v_target_team_id
      or v_entry.vendor_id is not null
      or v_collaborator_needs_clear
    );
  end if;

  if v_claimed_project_id is not null and v_claimed_project_id is distinct from v_entry.project_id then
    if not exists (
      select 1
        from public.direct_entry_projects p
       where p.project_id = v_claimed_project_id
         and p.active = true
    ) then
      v_project_skip_reason := 'CLAIMED_PROJECT_INACTIVE';
    else
      v_root_worker_id := coalesce(
        public.crm__internal_resolve_root_worker_id(v_entry.worker_id),
        v_entry.worker_id
      );
      v_canon_nid := case
        when v_entry.worker_details->'national_id'->>'state' = 'provided'
          then public.direct_entry_canonical_national_id(v_entry.worker_details->'national_id'->>'value')
        else null
      end;

      if exists (
        select 1
          from public.direct_entries e2
          join public.direct_entry_submissions s2 on s2.submission_id = e2.submission_id
         where e2.entry_id <> v_entry.entry_id
           and s2.state = 'SUBMITTED'
           and e2.deleted_at is null
           and e2.voided_at is null
           and e2.project_id = v_claimed_project_id
           and e2.first_work_date = v_entry.first_work_date
           and (
             (
               v_root_worker_id is not null
               and coalesce(public.crm__internal_resolve_root_worker_id(e2.worker_id), e2.worker_id) = v_root_worker_id
             )
             or (
               v_canon_nid is not null
               and e2.worker_details->'national_id'->>'state' = 'provided'
               and public.direct_entry_canonical_national_id(e2.worker_details->'national_id'->>'value') = v_canon_nid
             )
           )
      ) then
        v_project_skip_reason := 'TARGET_PROJECT_DUPLICATE_EPISODE';
      else
        v_project_needs_change := true;
      end if;
    end if;
  end if;

  if not v_recruiter_needs_change and not v_project_needs_change then
    return pg_catalog.jsonb_build_object(
      'updated', false,
      'recruiter_updated', false,
      'project_updated', false,
      'reason', case
        when v_project_skip_reason is not null then v_project_skip_reason
        when v_recruiter_eligible then 'ALREADY_MATCHED'
        else v_recruiter_skip_reason
      end,
      'recruiter_id', coalesce(v_target_recruiter_id, v_entry.recruiter_id),
      'project_id', v_entry.project_id
    );
  end if;

  v_eff_actor_app_user_id := coalesce(p_actor_app_user_id, v_entry.created_by_user_id);
  v_eff_auth_subject := coalesce(
    p_actor_auth_subject,
    (
      select u.auth_subject
        from public.direct_entry_app_users u
       where u.app_user_id = v_eff_actor_app_user_id
    )
  );

  v_reason_text := pg_catalog.left(
    'Đồng bộ Dự án / Người tuyển theo phê duyệt đối soát CRM: '
    || coalesce(nullif(pg_catalog.btrim(p_reason), ''), 'Phê duyệt đối soát / khiếu nại ghi công'),
    1000
  );

  select pg_catalog.array_agg(k order by k)
    into v_changed_fields
    from (
      select 'project_id'::text as k
       where v_project_needs_change
      union
      select 'recruiter_id'::text as k
       where v_recruiter_needs_change and v_entry.recruiter_id is distinct from v_target_recruiter_id
      union
      select 'team_id'::text as k
       where v_recruiter_needs_change and v_entry.team_id is distinct from v_target_team_id
      union
      select 'provider_type'::text as k
       where v_recruiter_needs_change and v_entry.provider_type is distinct from 'hrp'
      union
      select 'vendor_id'::text as k
       where v_recruiter_needs_change and v_entry.vendor_id is not null
      union
      select 'collaborator_id'::text as k
       where v_recruiter_needs_change
         and v_collaborator_needs_clear
    ) chg;

  v_before := public.direct_entry_entry_snapshot(p_entry_id);
  v_reason_id := public.direct_entry_reason(v_eff_actor_app_user_id, v_reason_text);
  v_sync_ads_cols := (v_winning_conv_status = 'CONFIRMED' and v_winning_cycle_id is not null);
  v_prev_ads_sync_guc := pg_catalog.current_setting('app.crm_ads_attribution_sync', true);
  if v_sync_ads_cols then
    perform pg_catalog.set_config('app.crm_ads_attribution_sync', '1', true);
  end if;

  update public.direct_entries
     set project_id = case when v_project_needs_change then v_claimed_project_id else project_id end,
         recruiter_id = case when v_recruiter_needs_change then v_target_recruiter_id else recruiter_id end,
         team_id = case when v_recruiter_needs_change then v_target_team_id else team_id end,
         provider_type = case when v_recruiter_needs_change then 'hrp' else provider_type end,
         vendor_id = case when v_recruiter_needs_change then null else vendor_id end,
         collaborator_id = case
           when not v_recruiter_needs_change then collaborator_id
           when v_winning_is_oa_fb then null
           when v_entry.provider_type = 'hrp' and v_entry.recruiter_id = v_target_recruiter_id then collaborator_id
           else null
         end,
         source_crm_conversion_id = case
           when v_sync_ads_cols then v_winning_conv_id
           else source_crm_conversion_id
         end,
         source_crm_care_cycle_id = case
           when v_sync_ads_cols then v_winning_cycle_id
           else source_crm_care_cycle_id
         end,
         is_ads_lead = case
           when v_sync_ads_cols
                and (case when v_recruiter_needs_change then 'hrp' else provider_type end) = 'hrp'
                and (
                  case
                    when not v_recruiter_needs_change then collaborator_id
                    when v_winning_is_oa_fb then null
                    when v_entry.provider_type = 'hrp' and v_entry.recruiter_id = v_target_recruiter_id then collaborator_id
                    else null
                  end
                ) is null
             then v_winning_is_oa_fb
           when v_sync_ads_cols then false
           else is_ads_lead
         end,
         ads_source_channel = case
           when v_sync_ads_cols
                and v_winning_is_oa_fb
                and (case when v_recruiter_needs_change then 'hrp' else provider_type end) = 'hrp'
                and (
                  case
                    when not v_recruiter_needs_change then collaborator_id
                    when v_winning_is_oa_fb then null
                    when v_entry.provider_type = 'hrp' and v_entry.recruiter_id = v_target_recruiter_id then collaborator_id
                    else null
                  end
                ) is null
             then v_winning_acq_channel
           when v_sync_ads_cols then null
           else ads_source_channel
         end,
         version = v_entry.version + 1
   where entry_id = p_entry_id;

  if v_sync_ads_cols then
    perform pg_catalog.set_config('app.crm_ads_attribution_sync', coalesce(v_prev_ads_sync_guc, ''), true);
  end if;

  v_after := public.direct_entry_entry_snapshot(p_entry_id);
  v_revision_id := public.direct_entry_write_revision(
    p_entry_id,
    v_eff_actor_app_user_id,
    v_reason_id,
    v_before,
    v_after,
    v_entry.version + 1
  );

  if v_eff_auth_subject is not null and v_eff_actor_app_user_id is not null then
    insert into public.direct_entry_audit_events (
      auth_subject,
      app_user_id,
      action,
      capability,
      resource_ref,
      scope_kind,
      scope_team_id,
      outcome,
      reason_id,
      revision_id,
      changed_fields
    ) values (
      v_eff_auth_subject,
      v_eff_actor_app_user_id,
      'entry_privileged_edit',
      'entry_privileged_edit',
      p_entry_id::text,
      'all',
      null,
      'APPLIED',
      v_reason_id,
      v_revision_id,
      coalesce(v_changed_fields, array['recruiter_id']::text[])
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'updated', true,
    'recruiter_updated', v_recruiter_needs_change,
    'project_updated', v_project_needs_change,
    'recruiter_id', case when v_recruiter_needs_change then v_target_recruiter_id else v_entry.recruiter_id end,
    'previous_recruiter_id', v_entry.recruiter_id,
    'project_id', case when v_project_needs_change then v_claimed_project_id else v_entry.project_id end,
    'previous_project_id', v_entry.project_id,
    'entry_version', v_entry.version + 1
  );
end;
$function$;

revoke all on function public.crm__internal_sync_entry_recruiter_on_approval(
  uuid, uuid, uuid, uuid, text
) from public, anon, authenticated, service_role;

create or replace function public.direct_entry_entry_version_guard()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_is_vendor_backfill boolean := false;
  v_is_worker_identity_link boolean := false;
  v_is_transfer_sync boolean := false;
  v_is_crm_ads_sync boolean := false;
  v_cycle_acq_channel text := null;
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
    and new.loan_rejected_at is not distinct from old.loan_rejected_at
    and new.is_ads_lead is not distinct from old.is_ads_lead
    and new.ads_source_channel is not distinct from old.ads_source_channel
    and new.source_crm_conversion_id is not distinct from old.source_crm_conversion_id
    and new.source_crm_care_cycle_id is not distinct from old.source_crm_care_cycle_id;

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
    and new.loan_rejected_at is not distinct from old.loan_rejected_at
    and new.is_ads_lead is not distinct from old.is_ads_lead
    and new.ads_source_channel is not distinct from old.ads_source_channel
    and new.source_crm_conversion_id is not distinct from old.source_crm_conversion_id
    and new.source_crm_care_cycle_id is not distinct from old.source_crm_care_cycle_id;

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
    and new.loan_home_entry_id is not distinct from old.loan_home_entry_id
    and new.is_ads_lead is not distinct from old.is_ads_lead
    and new.ads_source_channel is not distinct from old.ads_source_channel
    and new.source_crm_conversion_id is not distinct from old.source_crm_conversion_id
    and new.source_crm_care_cycle_id is not distinct from old.source_crm_care_cycle_id;

  if v_is_transfer_sync then
    new.updated_at := old.updated_at;
    return new;
  end if;

  v_is_crm_ads_sync :=
    coalesce(pg_catalog.current_setting('app.crm_ads_attribution_sync', true), '') = '1'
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
    and new.intake_confirmation_status is not distinct from old.intake_confirmation_status
    and new.intake_confirmed_at is not distinct from old.intake_confirmed_at
    and new.transfer_source_entry_id is not distinct from old.transfer_source_entry_id
    and new.transfer_activation_pending is not distinct from old.transfer_activation_pending
    and new.assignment_kind is not distinct from old.assignment_kind
    and new.loan_home_entry_id is not distinct from old.loan_home_entry_id
    and new.counts_for_recruitment_kpi is not distinct from old.counts_for_recruitment_kpi
    and new.loan_rejected_at is not distinct from old.loan_rejected_at;

  if v_is_crm_ads_sync then
    new.updated_at := old.updated_at;
    return new;
  end if;

  if coalesce(pg_catalog.current_setting('app.crm_ads_attribution_sync', true), '') <> '1'
     and (
       new.is_ads_lead is distinct from old.is_ads_lead
       or new.ads_source_channel is distinct from old.ads_source_channel
       or new.source_crm_conversion_id is distinct from old.source_crm_conversion_id
       or new.source_crm_care_cycle_id is distinct from old.source_crm_care_cycle_id
     ) then
    raise exception 'CRM_ADS_ATTRIBUTION_IMMUTABLE' using errcode = '42501';
  end if;

  if new.entry_id <> old.entry_id
     or new.submission_id <> old.submission_id
     or new.candidate_id <> old.candidate_id
     or new.created_by_user_id <> old.created_by_user_id
     or new.version <> old.version + 1 then
    raise exception 'invalid entry mutation or stale version' using errcode = '40001';
  end if;

  if new.provider_type is distinct from old.provider_type
     or new.collaborator_id is distinct from old.collaborator_id then
    if new.provider_type <> 'hrp' or new.collaborator_id is not null then
      new.is_ads_lead := false;
      new.ads_source_channel := null;
    elsif new.source_crm_care_cycle_id is not null then
      select c.acquisition_source_channel
        into v_cycle_acq_channel
        from public.crm_care_cycles c
       where c.care_cycle_id = new.source_crm_care_cycle_id;

      if v_cycle_acq_channel in ('ZALO_OA', 'FACEBOOK')
         and (
           new.source_crm_conversion_id is null
           or exists (
             select 1
               from public.crm_conversions cv
              where cv.conversion_id = new.source_crm_conversion_id
                and cv.status = 'CONFIRMED'
           )
         ) then
        new.is_ads_lead := true;
        new.ads_source_channel := v_cycle_acq_channel;
      else
        new.is_ads_lead := false;
        new.ads_source_channel := null;
      end if;
    end if;
  end if;

  new.updated_at := now();
  return new;
end;
$function$;

revoke all on function public.direct_entry_entry_version_guard()
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 4: Track C Credit Fixes & Reporting / Export RPCs
-- =============================================================================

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
  v_unlinked_legacy_count integer := 0;
  v_auto_link_worker_id uuid := null;
  v_eid uuid;
  v_target_confirmed boolean := false;
  v_eff_date date;
  v_counts_kpi boolean := true;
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

  select h.national_id_normalized, h.worker_id, h.source_entry_ids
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
  end if;

  if v_canonical_worker_id is not null
     or coalesce(pg_catalog.cardinality(v_peek.source_entry_ids), 0) > 0 then
    perform 1
      from public.direct_entries e
     where (v_canonical_worker_id is not null and e.worker_id = v_canonical_worker_id)
        or (
          coalesce(pg_catalog.cardinality(v_peek.source_entry_ids), 0) > 0
          and e.entry_id = any(v_peek.source_entry_ids)
        )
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

  -- Legacy conflict/missing-DOB merges must create/link a canonical profile atomically.
  if v_resolution = 'MERGED'
     and v_hold.hold_reason in ('LEGACY_IDENTITY_CONFLICT', 'LEGACY_MISSING_DOB') then
    raise exception 'REVIEW_HOLD_LEGACY_MERGE_REQUIRED' using errcode = '22023';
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
  -- Allow resolving_hold GUC so KEPT_PENDING also works on partially-reconciled OPEN holds.
  if v_resolution = 'KEPT_PENDING' then
    perform pg_catalog.set_config('app.worker_identity_resolving_hold', 'true', true);
    update public.worker_identity_review_holds
       set hold_status = 'OPEN',
           resolved_by_user_id = null,
           resolved_at = null,
           resolution_note = v_stored_note,
           updated_at = now()
     where hold_id = v_hold.hold_id
     returning * into v_hold;
    perform pg_catalog.set_config('app.worker_identity_resolving_hold', '', true);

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

    if v_target.assignment_kind = 'TEMPORARY_LOAN'
       and v_target.loan_rejected_at is not null then
      raise exception 'LOAN_ALREADY_REJECTED' using errcode = 'PT409';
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

    if v_target.assignment_kind = 'TEMPORARY_LOAN' then
      v_eff_date := case
        when v_target.first_work_date <= v_today_vn then v_today_vn
        else v_target.first_work_date
      end;
      v_counts_kpi := public.worker_identity__internal_loan_kpi_eligible(
        coalesce(v_canonical_worker_id, v_target.worker_id),
        v_target.project_id,
        v_target.entry_id,
        v_eff_date
      );
    else
      v_counts_kpi := coalesce(v_target.counts_for_recruitment_kpi, true);
    end if;

    perform pg_catalog.set_config('app.worker_identity_transfer_sync', 'true', true);
    update public.direct_entries
       set intake_confirmation_status = 'CONFIRMED',
           intake_confirmed_at = now(),
           counts_for_recruitment_kpi = v_counts_kpi,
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
  elsif not v_is_transfer_hold
        and (
          v_hold.hold_reason in (
            'LEGACY_IDENTITY_CONFLICT',
            'LEGACY_MISSING_DOB',
            'LEGACY_MULTI_ACTIVE',
            'LEGACY_DUPLICATE_EPISODE'
          )
          or coalesce(pg_catalog.cardinality(v_hold.source_entry_ids), 0) > 0
        ) then
    -- Block direct close (RESOLVED/DISMISSED/MERGED) while active unlinked episodes remain.
    select count(*)::integer
      into v_unlinked_legacy_count
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
     where e.entry_id = any(coalesce(v_hold.source_entry_ids, '{}'::uuid[]))
       and e.deleted_at is null
       and e.voided_at is null
       and s.state = 'SUBMITTED'
       and e.worker_id is null;

    if v_unlinked_legacy_count > 0 then
      raise exception 'REVIEW_HOLD_LEGACY_UNRESOLVED' using errcode = 'PT409';
    end if;
  end if;

  update public.worker_identity_review_holds
     set hold_status = 'RESOLVED',
         resolved_by_user_id = p_actor_app_user_id,
         resolved_at = now(),
         resolution_note = v_stored_note,
         resolved_worker_id = coalesce(resolved_worker_id, v_canonical_worker_id)
   where hold_id = v_hold.hold_id
   returning * into v_hold;

  -- Post-resolve worker account auto-link for partially-reconciled legacy holds whose
  -- remaining episode(s) were voided before closing via RESOLVED/DISMISSED.
  if v_hold.hold_reason in ('LEGACY_IDENTITY_CONFLICT', 'LEGACY_MISSING_DOB') then
    v_auto_link_worker_id := coalesce(
      public.worker_identity__internal_resolve_canonical_worker_id(
        coalesce(v_hold.resolved_worker_id, v_hold.worker_id, v_canonical_worker_id)
      ),
      v_hold.resolved_worker_id,
      v_hold.worker_id,
      v_canonical_worker_id
    );
    if v_auto_link_worker_id is not null then
      for v_eid in
        select e.entry_id
          from public.direct_entries e
          join public.direct_entry_submissions s
            on s.submission_id = e.submission_id
         where e.worker_id = v_auto_link_worker_id
           and e.deleted_at is null
           and e.voided_at is null
           and s.state = 'SUBMITTED'
         order by e.entry_id asc
      loop
        perform public.worker_identity__internal_auto_link_worker_account_entry(v_eid);
      end loop;
    end if;
  end if;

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
             and e.loan_rejected_at is null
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
                  'entry_id', n.source_entry_id,
                  'employee_code', coalesce(se.employee_code, te.employee_code, ''),
                  'worker_name', n.worker_display_name,
                  'project_id', n.source_project_id,
                  'project_name', coalesce(tprj.display_name, n.target_project_id),
                  'source_project_name', coalesce(sprj.display_name, n.source_project_id),
                  'target_entry_id', n.target_entry_id,
                  'target_project_id', n.target_project_id,
                  'target_project_name', coalesce(tprj.display_name, n.target_project_id),
                  'notification_kind', coalesce(n.notification_kind, 'PERMANENT_TRANSFER'),
                  'deep_link_path', n.deep_link_path,
                  'issue_kind', case
                    when n.notification_kind = 'TEMPORARY_LOAN' then 'TEMPORARY_LOAN_NOTIFICATION'
                    else 'TRANSFER_NOTIFICATION'
                  end,
                  'notification_id', n.notification_id,
                  'first_work_date', case when te.first_work_date is not null then te.first_work_date::text else null end
                ) as item
              from public.worker_identity_transfer_notifications n
              left join public.direct_entries se on se.entry_id = n.source_entry_id
              left join public.direct_entries te on te.entry_id = n.target_entry_id
              left join public.direct_entry_projects sprj on sprj.project_id = n.source_project_id
              left join public.direct_entry_projects tprj on tprj.project_id = n.target_project_id
             where n.recipient_app_user_id = p_app_user_id
               and n.resolved_at is null
             order by (n.read_at is not null) asc, n.created_at desc
             limit 4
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
            v_hrp_direct_self_30d integer := 0;
            v_hrp_direct_ads_30d integer := 0;
            v_ads_zalo_oa_30d integer := 0;
            v_ads_facebook_30d integer := 0;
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
                coalesce(e.is_ads_lead, false) as is_ads_lead,
                e.ads_source_channel,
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
               and e.loan_rejected_at is null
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
                         and b2.counts_for_recruitment_kpi = true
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
              ), '[]'::jsonb),
              pg_catalog.count(*) filter (
                where be.channel_key = 'hrp_direct'
                  and not be.is_ads_lead
                  and be.intake_confirmation_status = 'CONFIRMED'
                  and be.counts_for_recruitment_kpi = true
                  and be.eff_date between v_wf_from and v_today_vn
              )::integer,
              pg_catalog.count(*) filter (
                where be.channel_key = 'hrp_direct'
                  and be.is_ads_lead
                  and be.intake_confirmation_status = 'CONFIRMED'
                  and be.counts_for_recruitment_kpi = true
                  and be.eff_date between v_wf_from and v_today_vn
              )::integer,
              pg_catalog.count(*) filter (
                where be.channel_key = 'hrp_direct'
                  and be.is_ads_lead
                  and be.ads_source_channel = 'ZALO_OA'
                  and be.intake_confirmation_status = 'CONFIRMED'
                  and be.counts_for_recruitment_kpi = true
                  and be.eff_date between v_wf_from and v_today_vn
              )::integer,
              pg_catalog.count(*) filter (
                where be.channel_key = 'hrp_direct'
                  and be.is_ads_lead
                  and be.ads_source_channel = 'FACEBOOK'
                  and be.intake_confirmation_status = 'CONFIRMED'
                  and be.counts_for_recruitment_kpi = true
                  and be.eff_date between v_wf_from and v_today_vn
              )::integer
              into v_hired_30d, v_working_on, v_waiting_pending, v_off_total, v_d7_matured, v_d7_retained, v_channels,
                   v_hrp_direct_self_30d, v_hrp_direct_ads_30d, v_ads_zalo_oa_30d, v_ads_facebook_30d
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
              'channels', coalesce(v_channels, '[]'::jsonb),
              'hrp_direct_self_30d', coalesce(v_hrp_direct_self_30d, 0),
              'hrp_direct_ads_30d', coalesce(v_hrp_direct_ads_30d, 0),
              'ads_zalo_oa_30d', coalesce(v_ads_zalo_oa_30d, 0),
              'ads_facebook_30d', coalesce(v_ads_facebook_30d, 0)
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

drop function if exists public.direct_entry_reporting__internal_scoped_facts_entries(jsonb, date, date, text, text);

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
  collaborator_id text,
  is_ads_lead boolean,
  ads_source_channel text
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
             e.collaborator_id,
             coalesce(e.is_ads_lead, false) as is_ads_lead,
             e.ads_source_channel
        from public.direct_entries e
        join public.direct_entry_submissions s
          on s.submission_id = e.submission_id
       where s.state = 'SUBMITTED'
         and e.deleted_at is null
         and e.voided_at is null
         and e.loan_rejected_at is null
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
             e.collaborator_id,
             coalesce(e.is_ads_lead, false) as is_ads_lead,
             e.ads_source_channel
        from public.direct_entries e
        join public.direct_entry_submissions s
          on s.submission_id = e.submission_id
       where s.state = 'SUBMITTED'
         and e.deleted_at is null
         and e.voided_at is null
         and e.loan_rejected_at is null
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
             e.collaborator_id,
             coalesce(e.is_ads_lead, false) as is_ads_lead,
             e.ads_source_channel
        from public.direct_entries e
        join public.direct_entry_submissions s
          on s.submission_id = e.submission_id
       where s.state = 'SUBMITTED'
         and e.deleted_at is null
         and e.voided_at is null
         and e.loan_rejected_at is null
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
  v_ads_source text;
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
     where k not in ('from', 'to', 'project', 'recruiter', 'provider', 'employment', 'ads_source')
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
  v_ads_source := nullif(pg_catalog.lower(pg_catalog.btrim(v_filters->>'ads_source')), '');
  if v_ads_source = 'all' then
    v_ads_source := null;
  end if;
  if v_ads_source is not null and v_ads_source not in ('non_ads', 'ads', 'zalo_ads', 'fb_ads') then
    raise exception 'invalid ads source filter' using errcode = '22023';
  end if;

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
       and de.loan_rejected_at is null
       and de.intake_confirmation_status = 'CONFIRMED'
       and de.counts_for_recruitment_kpi = true
       and (
         v_ads_source is null
         or (v_ads_source = 'non_ads' and de.provider_type = 'hrp' and de.collaborator_id is null and not coalesce(de.is_ads_lead, false))
         or (v_ads_source = 'ads' and de.provider_type = 'hrp' and de.collaborator_id is null and coalesce(de.is_ads_lead, false))
         or (v_ads_source = 'zalo_ads' and de.provider_type = 'hrp' and de.collaborator_id is null and coalesce(de.is_ads_lead, false) and de.ads_source_channel = 'ZALO_OA')
         or (v_ads_source = 'fb_ads' and de.provider_type = 'hrp' and de.collaborator_id is null and coalesce(de.is_ads_lead, false) and de.ads_source_channel = 'FACEBOOK')
       )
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
      coalesce(e.is_ads_lead, false) as is_ads_lead,
      e.ads_source_channel,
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
     and e.loan_rejected_at is null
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
      count(*) filter (where h.assignment_kind = 'TEMPORARY_LOAN')::integer as temporary_loan_hired_count,
      count(*) filter (where h.channel_key = 'hrp_direct' and not h.is_ads_lead)::integer as hrp_direct_self_count,
      count(*) filter (where h.channel_key = 'hrp_direct' and h.is_ads_lead)::integer as hrp_direct_ads_count,
      count(*) filter (where h.channel_key = 'hrp_direct' and h.is_ads_lead and h.ads_source_channel = 'ZALO_OA')::integer as ads_zalo_oa_count,
      count(*) filter (where h.channel_key = 'hrp_direct' and h.is_ads_lead and h.ads_source_channel = 'FACEBOOK')::integer as ads_facebook_count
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
      count(*)::integer as cnt,
      count(*) filter (where h.channel_key = 'hrp_direct' and not h.is_ads_lead)::integer as self_cnt,
      count(*) filter (where h.channel_key = 'hrp_direct' and h.is_ads_lead)::integer as ads_cnt,
      count(*) filter (where h.channel_key = 'hrp_direct' and h.is_ads_lead and h.ads_source_channel = 'ZALO_OA')::integer as ads_zalo_oa_cnt,
      count(*) filter (where h.channel_key = 'hrp_direct' and h.is_ads_lead and h.ads_source_channel = 'FACEBOOK')::integer as ads_facebook_cnt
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
      'hrp_direct_self_count', ha.hrp_direct_self_count,
      'hrp_direct_ads_count', ha.hrp_direct_ads_count,
      'ads_zalo_oa_count', ha.ads_zalo_oa_count,
      'ads_facebook_count', ha.ads_facebook_count,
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
            'self_count', cb.self_cnt,
            'ads_count', cb.ads_cnt,
            'ads_zalo_oa_count', cb.ads_zalo_oa_cnt,
            'ads_facebook_count', cb.ads_facebook_cnt,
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

create or replace function public.direct_entry_export_workers(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_scope text,
  p_project_id text,
  p_recruiter_id uuid,
  p_employment_status text,
  p_reason text,
  p_search text,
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
  v_scope_kind text;
  v_reason_id uuid;
  v_filter_hash text;
  v_total integer;
  v_rows jsonb;
  v_team_id uuid;
begin
  if p_reason is not null and pg_catalog.length(p_reason) > 4000 then
    raise exception 'reason exceeds maximum length' using errcode = '22023';
  end if;
  p_reason := nullif(pg_catalog.btrim(p_reason), '');

  if p_scope is null or p_scope not in ('recruited', 'managed', 'team', 'all') then
    raise exception 'worker export scope denied' using errcode = '42501';
  end if;

  v_audience := public.direct_entry_worker_directory_audience(
    p_auth_subject, p_app_user_id, p_scope, p_project_id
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

  p_search := nullif(pg_catalog.btrim(p_search), '');
  if p_search is not null and
     (pg_catalog.char_length(p_search) > 100 or p_search ~ '[[:cntrl:]]') then
    raise exception 'invalid worker search' using errcode = '22023';
  end if;

  v_reason_id := public.direct_entry_reason(p_app_user_id, p_reason);

  with candidates as (
    select e.entry_id,
           e.first_work_date,
           wp.worker_code,
           e.employee_code,
           e.worker_details,
           e.provider_type,
           e.collaborator_id,
           coalesce(e.is_ads_lead, false) as is_ads_lead,
           e.ads_source_channel,
           c.display_name as collaborator_display_name,
           e.general_note,
           pr.display_name as project_display,
           rc.display_name as recruiter_display,
           (select lt.display_name from public.direct_entry_labor_types lt
             where lt.labor_type_key = e.labor_type) as labor_type_display,
           st.status as employment_status,
           st.leave_date,
           st.leave_reason_text,
           pay.account_number,
           pay.bank_name,
           pay.account_holder_name
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
      join public.direct_entry_projects pr
        on pr.project_id = e.project_id
      join public.recruiters rc
        on rc.recruiter_id = e.recruiter_id
      left join public.worker_profiles wp
        on wp.worker_id = e.worker_id
      left join public.collaborators c
        on c.collaborator_id = e.collaborator_id
      left join lateral (
        select ev.status, ev.leave_date, ev.leave_reason_text
          from public.direct_entry_employment_status_events ev
         where ev.entry_id = e.entry_id
           and not exists (
             select 1
               from public.direct_entry_employment_status_events sup
              where sup.supersedes_event_id = ev.event_id
           )
         order by ev.effective_date desc, ev.version desc
         limit 1
      ) st on true
      left join public.direct_entry_payments pay
        on pay.entry_id = e.entry_id
     where e.deleted_at is null and e.voided_at is null
       and e.loan_rejected_at is null
       and s.state = 'SUBMITTED'
       and (
         (v_scope = 'recruited' and e.recruiter_id = any(v_recruiter_ids))
         or (v_scope = 'managed' and e.project_id = any(v_project_ids))
         or (v_scope = 'team' and e.team_id = v_team_id)
         or (v_scope = 'all')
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
         or pg_catalog.strpos(pg_catalog.lower(coalesce(e.employee_code, '')), pg_catalog.lower(p_search)) > 0)
  ),
  bounded as (
    select * from candidates
     order by first_work_date desc, entry_id desc
     limit 10001
  )
  select coalesce((select count(*)::int from bounded), 0),
         coalesce((
           select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'worker_code', b.worker_code,
             'employee_code', b.employee_code,
             'display_name', b.worker_details->>'display_name',
             'date_of_birth', case
               when b.worker_details->'date_of_birth'->>'state' = 'provided'
               then b.worker_details->'date_of_birth'->>'value' else null end,
             'national_id', case
               when b.worker_details->'national_id'->>'state' = 'provided'
               then b.worker_details->'national_id'->>'value' else null end,
             'national_id_issued_at', case
               when b.worker_details->'national_id_issued_at'->>'state' = 'provided'
               then b.worker_details->'national_id_issued_at'->>'value' else null end,
             'phone', case
               when b.worker_details->'phone'->>'state' = 'provided'
               then b.worker_details->'phone'->>'value' else null end,
             'address', case
               when b.worker_details->'address'->>'state' = 'provided'
               then b.worker_details->'address'->>'value' else null end,
             'gender', case
               when b.worker_details->'gender'->>'state' = 'provided'
                and (b.worker_details->'gender'->>'value') in ('MALE', 'FEMALE', 'OTHER')
               then b.worker_details->'gender'->>'value' else null end,
             'project_display', b.project_display,
             'first_work_date', pg_catalog.to_char(b.first_work_date, 'YYYY-MM-DD'),
             'labor_type_display', b.labor_type_display,
             'recruiter_display', b.recruiter_display,
             'provider_type', case
               when b.collaborator_id is not null then 'CTV'
               else public.recruitment_provider_type_display(b.provider_type)
             end,
             'collaborator_id', b.collaborator_id,
             'collaborator_display_name', b.collaborator_display_name,
             'worker_login_account_status', case
               when nc.cccd is null then 'Thiếu CCCD'
               when wa.worker_account_id is not null then 'Đã có tài khoản'
               else 'Chưa có tài khoản'
             end,
             'employment_status', b.employment_status,
             'leave_date', case when b.leave_date is null then null
               else pg_catalog.to_char(b.leave_date, 'YYYY-MM-DD') end,
             'leave_reason', b.leave_reason_text,
             'account_number', b.account_number,
             'bank_name', b.bank_name,
             'account_holder_name', b.account_holder_name,
             'payment_note', null,
             'general_note', b.general_note,
             'is_ads_lead', b.is_ads_lead,
             'ads_source_channel', b.ads_source_channel
           ) order by b.first_work_date desc, b.entry_id desc)
           from bounded b
           cross join lateral (
             select case
               when b.worker_details->'national_id'->>'state' = 'provided'
               then public.worker_account__internal_normalize_cccd(b.worker_details->'national_id'->>'value')
             end as cccd
           ) nc
           left join public.worker_accounts wa
             on wa.cccd_normalized = nc.cccd
            and wa.account_state in ('ACTIVE', 'LOCKED')
         ), '[]'::jsonb)
    into v_total, v_rows;

  v_filter_hash := public.direct_entry_payload_hash(
    pg_catalog.jsonb_build_object(
      'scope', p_scope,
      'project_id', p_project_id,
      'recruiter_id', p_recruiter_id,
      'employment_status', p_employment_status
    ) || pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
      'search', p_search,
      'first_work_date_from', p_first_work_date_from,
      'first_work_date_to', p_first_work_date_to,
      'provider_type', p_provider_type,
      'labor_type', p_labor_type
    ))
  );
  v_scope_kind := case
    when p_scope = 'recruited' then 'own'
    when p_scope = 'managed' then 'project'
    when p_scope = 'team' then 'team'
    else 'all'
  end;

  if v_total > 10000 then
    insert into public.direct_entry_audit_events (
      auth_subject, app_user_id, action, capability, resource_ref,
      scope_kind, outcome, denial_code, reason_id, changed_fields
    ) values (
      p_auth_subject, p_app_user_id, 'worker_export', null,
      'worker-export:' || p_scope || ':' || v_total::text || ':' || v_filter_hash,
      v_scope_kind, 'REJECTED', 'EXPORT_ROW_LIMIT_EXCEEDED', v_reason_id,
      array[]::text[]
    );
    return pg_catalog.jsonb_build_object('status', 'too_many_rows', 'limit', 10000);
  end if;

  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref,
    scope_kind, outcome, denial_code, reason_id, changed_fields
  ) values (
    p_auth_subject, p_app_user_id, 'worker_export', null,
    'worker-export:' || p_scope || ':' || v_total::text || ':' || v_filter_hash,
    v_scope_kind, 'ALLOW', null, v_reason_id, array[]::text[]
  );

  return pg_catalog.jsonb_build_object('status', 'ok', 'rows', v_rows);
end;
$function$;

revoke all on function public.direct_entry_export_workers(
  uuid, uuid, text, text, uuid, text, text, text, date, date, text, text
) from public, anon, authenticated, service_role;

grant execute on function public.direct_entry_export_workers(
  uuid, uuid, text, text, uuid, text, text, text, date, date, text, text
) to service_role;

-- =============================================================================
-- SECTION 5: Idempotent Backfill & Fail-Closed Owner / ACL Postcheck
-- =============================================================================

-- 5A. Backfill crm_care_cycles.acquisition_source_channel
with derived as (
  select
    c.care_cycle_id,
    coalesce(
      (
        select ls.source_channel
          from public.crm_lead_sources ls
         where ls.care_cycle_id = c.care_cycle_id
         order by ls.captured_at asc, ls.lead_source_id asc
         limit 1
      ),
      (
        select case when ca.channel_kind = 'ZALO_OA' then 'ZALO_OA' else 'FACEBOOK' end
          from public.crm_conversations cv
          join public.crm_channel_accounts ca
            on ca.channel_account_id = cv.channel_account_id
         where cv.care_cycle_id = c.care_cycle_id
         order by cv.created_at asc, cv.conversation_id asc
         limit 1
      ),
      c.latest_source_channel
    ) as acq_channel
  from public.crm_care_cycles c
  where c.acquisition_source_channel is null
)
update public.crm_care_cycles c
   set acquisition_source_channel = d.acq_channel
  from derived d
 where c.care_cycle_id = d.care_cycle_id
   and d.acq_channel is not null
   and c.acquisition_source_channel is distinct from d.acq_channel;

-- 5B. Backfill direct_entries joined to CONFIRMED crm_conversions
do $backfill_direct_entries_ads$
declare
  v_prev_sync text := pg_catalog.current_setting('app.crm_ads_attribution_sync', true);
begin
  perform pg_catalog.set_config('app.crm_ads_attribution_sync', '1', true);

  with latest_confirmed as (
    select distinct on (cv.entry_id)
      cv.entry_id,
      cv.conversion_id,
      cv.care_cycle_id,
      c.acquisition_source_channel
    from public.crm_conversions cv
    join public.crm_care_cycles c
      on c.care_cycle_id = cv.care_cycle_id
    where cv.status = 'CONFIRMED'
      and cv.entry_id is not null
    order by cv.entry_id asc, cv.confirmed_at desc nulls last, cv.conversion_id desc
  ),
  computed as (
    select
      e.entry_id,
      lc.conversion_id as target_conv_id,
      lc.care_cycle_id as target_cycle_id,
      (
        coalesce(lc.acquisition_source_channel, '') in ('ZALO_OA', 'FACEBOOK')
        and e.provider_type = 'hrp'
        and e.collaborator_id is null
      ) as target_is_ads,
      case
        when coalesce(lc.acquisition_source_channel, '') in ('ZALO_OA', 'FACEBOOK')
             and e.provider_type = 'hrp'
             and e.collaborator_id is null
          then lc.acquisition_source_channel
        else null
      end as target_ads_channel
    from public.direct_entries e
    join latest_confirmed lc
      on lc.entry_id = e.entry_id
  )
  update public.direct_entries e
     set source_crm_conversion_id = cp.target_conv_id,
         source_crm_care_cycle_id = cp.target_cycle_id,
         is_ads_lead = cp.target_is_ads,
         ads_source_channel = cp.target_ads_channel
    from computed cp
   where e.entry_id = cp.entry_id
     and (
       e.source_crm_conversion_id is distinct from cp.target_conv_id
       or e.source_crm_care_cycle_id is distinct from cp.target_cycle_id
       or e.is_ads_lead is distinct from cp.target_is_ads
       or e.ads_source_channel is distinct from cp.target_ads_channel
     );

  perform pg_catalog.set_config('app.crm_ads_attribution_sync', coalesce(v_prev_sync, ''), true);
end
$backfill_direct_entries_ads$;

-- 5C. Owner Alignment & Fail-Closed ACL Postcheck
do $postcheck_pr104_oa_fb_ads_credit$
declare
  v_target_owner_oid oid;
  v_owner name;
  v_base_bypassrls boolean := false;
  v_can_set_owner boolean := false;
  v_proc_owner oid;
  v_sig text;
  v_public_sigs text[] := array[
    'public.crm_ingest_webhook_event_v1(text, text, text, text, text, text, text, jsonb, text, text, text, text, text, timestamp with time zone)',
    'public.crm_attach_phone_to_social_contact_v1(uuid, uuid, uuid, text, boolean, text)',
    'public.crm_assign_or_claim_conversation_v1(uuid, uuid, text, uuid, uuid, text, text)',
    'public.worker_identity_resolve_review_hold(uuid, uuid, text, text, boolean)',
    'public.bi_home_get_summary_v1(uuid, uuid)',
    'public.direct_entry_reporting_scoped_facts(uuid, uuid, jsonb)',
    'public.direct_entry_reporting_team_drill_down(uuid, uuid, text, jsonb, text, integer)',
    'public.direct_entry_reporting_overview(uuid, uuid, date, date, text)',
    'public.direct_entry_export_workers(uuid, uuid, text, text, uuid, text, text, text, date, date, text, text)'
  ];
  v_internal_sigs text[] := array[
    'public.crm__internal_resolve_cycle_acquisition_channel(text, text, uuid, text, timestamp with time zone, timestamp with time zone)',
    'public.crm__internal_ingest_lead(text, text, text, text, uuid, uuid, uuid, uuid, uuid, text, uuid, uuid, text, text, integer, text, text, jsonb, uuid, uuid, boolean, timestamp with time zone)',
    'public.crm__internal_trg_employment_status_offboarding()',
    'public.crm__internal_trg_conversion_ads_sync()',
    'public.crm__internal_sync_entry_recruiter_on_approval(uuid, uuid, uuid, uuid, text)',
    'public.direct_entry_entry_version_guard()',
    'public.direct_entry_reporting__internal_scoped_facts_entries(jsonb, date, date, text, text)'
  ];
begin
  select c.relowner, r.rolname, (r.rolsuper or r.rolbypassrls)
    into v_target_owner_oid, v_owner, v_base_bypassrls
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entries'::pg_catalog.regclass;

  if v_owner is null or not coalesce(v_base_bypassrls, false) then
    raise exception 'POSTCHECK_BASE_OWNER_INVALID' using errcode = '55000';
  end if;

  v_can_set_owner := pg_catalog.pg_has_role(current_user, v_target_owner_oid, 'SET');

  foreach v_sig in array (v_public_sigs || v_internal_sigs) loop
    select p.proowner into v_proc_owner
      from pg_catalog.pg_proc p
     where p.oid = v_sig::pg_catalog.regprocedure;
    if v_proc_owner is null then
      raise exception 'POSTCHECK_MISSING_FUNCTION: %', v_sig using errcode = '55000';
    end if;
    if v_can_set_owner and v_proc_owner is distinct from v_target_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_owner);
    end if;
  end loop;

  foreach v_sig in array v_public_sigs loop
    if not pg_catalog.has_function_privilege('service_role', v_sig, 'EXECUTE') then
      raise exception 'POSTCHECK_MISSING_SERVICE_ROLE_GRANT: %', v_sig using errcode = '55000';
    end if;
    if pg_catalog.has_function_privilege('anon', v_sig, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_sig, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_sig, 'EXECUTE') then
      raise exception 'POSTCHECK_BROAD_GRANT: %', v_sig using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_internal_sigs loop
    if pg_catalog.has_function_privilege('service_role', v_sig, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_sig, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_sig, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_sig, 'EXECUTE') then
      raise exception 'POSTCHECK_INTERNAL_HELPER_GRANTED: %', v_sig using errcode = '55000';
    end if;
  end loop;
end
$postcheck_pr104_oa_fb_ads_credit$;

commit;

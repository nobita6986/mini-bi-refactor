-- =============================================================================
-- Migration #385: Legacy n8n raw_context fallback for Facebook Page & Ads
-- metadata in crm_ingest_external_lead_v1 + idempotent historical backfill.
--
-- Why:
--   While Meta App Review for the new App is pending, the live n8n chatbot
--   (v91571dec) continues sending Facebook Page & Ad attribution inside
--   raw_context using Vietnamese legacy keys:
--     - page_id, page_ten, nguoi_gui, quang_cao, quang_cao_id
--   instead of top-level Phase 1 keys (facebook_page_id, ad_name, etc.).
--   Falling back to these legacy raw_context keys on ingest and backfilling
--   existing FACEBOOK rows ensures crm_list_care_cycles (Web & Mobile)
--   immediately surfaces Fanpage, Branch, Entry Type, and Ad Name on every
--   lead card without waiting for App Review cutover.
-- =============================================================================

create or replace function public.crm_ingest_external_lead_v1(
  p_idempotency_key text,
  p_source_channel text,
  p_full_name text,
  p_phone text,
  p_campaign_code text default null,
  p_desired_project_id text default null,
  p_desired_industrial_park_id uuid default null,
  p_desired_province_id uuid default null,
  p_area_text text default null,
  p_demand_note text default null,
  p_birth_year integer default null,
  p_gender text default null,
  p_external_ref text default null,
  p_raw_context jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_scope text := 'external_ingest';
  v_op text := 'INGEST_EXTERNAL_LEAD';
  v_idem text := pg_catalog.btrim(coalesce(p_idempotency_key, ''));
  v_channel text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_source_channel, '')));
  v_name text := pg_catalog.regexp_replace(pg_catalog.btrim(coalesce(p_full_name, '')), '\s+', ' ', 'g');
  v_phone text := public.crm__internal_normalize_phone(p_phone);
  v_campaign_code text := nullif(pg_catalog.btrim(p_campaign_code), '');
  v_project_id text := nullif(pg_catalog.btrim(p_desired_project_id), '');
  v_area text := nullif(pg_catalog.btrim(p_area_text), '');
  v_note text := nullif(pg_catalog.btrim(p_demand_note), '');
  v_gender text := nullif(pg_catalog.btrim(p_gender), '');
  v_ext_ref text := nullif(pg_catalog.btrim(p_external_ref), '');
  v_raw jsonb := coalesce(p_raw_context, '{}'::jsonb);
  v_meta jsonb := '{}'::jsonb;
  v_clean_raw jsonb := '{}'::jsonb;
  v_campaign_id uuid := null;
  v_brief_id uuid := null;
  v_brief_project_id text := null;
  v_fb_page_id text := null;
  v_fb_page_name text := null;
  v_entry_type text := null;
  v_psid text := null;
  v_form_id text := null;
  v_ad_id text := null;
  v_ad_name text := null;
  v_legacy_qc text := null;
  v_adset_id text := null;
  v_adset_name text := null;
  v_fb_campaign_id text := null;
  v_fb_campaign_name text := null;
  v_metadata_confidence text := null;
  v_occurred_at timestamptz := null;
  v_raw_brief_id text := null;
  v_raw_occurred text := null;
  v_ca public.crm_channel_accounts%rowtype;
  v_channel_account_id uuid := null;
  v_source_branch_id uuid := null;
  v_unconfigured_page boolean := false;
  v_routing jsonb := null;
  v_routing_mode text := 'GLOBAL_TELESALE';
  v_candidate_ids uuid[] := null;
  v_hash text;
  v_replayed jsonb;
  v_ingested jsonb;
  v_policy public.crm_policy_settings%rowtype;
  v_cycle public.crm_care_cycles%rowtype;
  v_lead_source_id uuid;
  v_cycle_id uuid;
  v_telesale_id uuid;
begin
  if pg_catalog.char_length(v_idem) not between 16 and 128 or v_idem !~ '^[A-Za-z0-9._:-]+$' then
    raise exception 'IDEMPOTENCY_KEY_INVALID' using errcode = 'PT400';
  end if;
  if v_channel not in ('ZALO_OA', 'FACEBOOK', 'OTHER') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_full_name is null or p_full_name ~ '[\x00-\x1F\x7F]' or pg_catalog.char_length(v_name) not between 1 and 160 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_phone is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_campaign_code is not null and pg_catalog.char_length(v_campaign_code) > 64 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_area is not null and pg_catalog.char_length(v_area) > 200 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_note is not null and pg_catalog.char_length(v_note) > 1000 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_birth_year is not null and p_birth_year not between 1940 and 2020 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_gender is not null and pg_catalog.char_length(v_gender) > 32 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_ext_ref is not null and pg_catalog.char_length(v_ext_ref) > 160 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if pg_catalog.jsonb_typeof(v_raw) <> 'object' then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  -- Extract Phase 1 multi-fanpage & ads metadata from _bi_ingest_meta, raw_context,
  -- or legacy n8n Vietnamese raw_context keys (page_id, page_ten, nguoi_gui, quang_cao, quang_cao_id).
  if pg_catalog.jsonb_typeof(v_raw->'_bi_ingest_meta') = 'object' then
    v_meta := v_raw->'_bi_ingest_meta';
  end if;
  v_clean_raw := v_raw - '_bi_ingest_meta';

  v_fb_page_id := nullif(pg_catalog.btrim(coalesce(
    v_meta->>'facebook_page_id',
    v_clean_raw->>'facebook_page_id',
    case when v_channel = 'FACEBOOK' then v_clean_raw->>'page_id' else null end,
    ''
  )), '');
  v_fb_page_name := nullif(pg_catalog.btrim(coalesce(
    v_meta->>'facebook_page_name',
    v_clean_raw->>'facebook_page_name',
    case when v_channel = 'FACEBOOK' then v_clean_raw->>'page_ten' else null end,
    ''
  )), '');
  v_entry_type := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(
    v_meta->>'entry_type',
    v_clean_raw->>'entry_type',
    ''
  ))), '');
  v_psid := nullif(pg_catalog.btrim(coalesce(
    v_meta->>'psid',
    v_clean_raw->>'psid',
    case when v_channel = 'FACEBOOK' then v_clean_raw->>'nguoi_gui' else null end,
    ''
  )), '');
  v_form_id := nullif(pg_catalog.btrim(coalesce(v_meta->>'form_id', v_clean_raw->>'form_id', '')), '');
  v_ad_id := nullif(pg_catalog.btrim(coalesce(
    v_meta->>'ad_id',
    v_clean_raw->>'ad_id',
    case when v_channel = 'FACEBOOK' then v_clean_raw->>'quang_cao_id' else null end,
    ''
  )), '');
  v_legacy_qc := case
    when v_channel = 'FACEBOOK' then nullif(
      pg_catalog.btrim(
        pg_catalog.regexp_replace(coalesce(v_clean_raw->>'quang_cao', ''), '\s*\(ad_id:\s*[^)]*\)\s*$', '', 'i')
      ),
      ''
    )
    else null
  end;
  v_ad_name := nullif(pg_catalog.btrim(coalesce(
    v_meta->>'ad_name',
    v_clean_raw->>'ad_name',
    v_legacy_qc,
    ''
  )), '');
  v_adset_id := nullif(pg_catalog.btrim(coalesce(v_meta->>'adset_id', v_clean_raw->>'adset_id', '')), '');
  v_adset_name := nullif(pg_catalog.btrim(coalesce(v_meta->>'adset_name', v_clean_raw->>'adset_name', '')), '');
  v_fb_campaign_id := nullif(pg_catalog.btrim(coalesce(v_meta->>'fb_campaign_id', v_clean_raw->>'fb_campaign_id', '')), '');
  v_fb_campaign_name := nullif(pg_catalog.btrim(coalesce(v_meta->>'fb_campaign_name', v_clean_raw->>'fb_campaign_name', '')), '');
  v_metadata_confidence := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(
    v_meta->>'metadata_confidence',
    v_clean_raw->>'metadata_confidence',
    ''
  ))), '');
  v_raw_brief_id := nullif(pg_catalog.btrim(coalesce(v_meta->>'desired_brief_id', v_clean_raw->>'desired_brief_id', '')), '');
  v_raw_occurred := nullif(pg_catalog.btrim(coalesce(v_meta->>'occurred_at', v_clean_raw->>'occurred_at', '')), '');

  if v_entry_type is not null and v_entry_type not in ('LEAD_FORM', 'CLICK_TO_MESSENGER', 'COMMENT', 'ORGANIC_INBOX') then
    v_entry_type := null;
  end if;
  if v_entry_type is null and v_channel = 'FACEBOOK' then
    if v_ad_id is not null or v_ad_name is not null then
      v_entry_type := 'CLICK_TO_MESSENGER';
    elsif v_fb_page_id is not null then
      v_entry_type := 'ORGANIC_INBOX';
    end if;
  end if;

  if v_metadata_confidence is not null and v_metadata_confidence not in ('FULL', 'ID_ONLY', 'NONE') then
    v_metadata_confidence := null;
  end if;
  if v_metadata_confidence is null and v_channel = 'FACEBOOK' then
    if v_fb_campaign_name is not null then
      v_metadata_confidence := 'FULL';
    elsif v_ad_id is not null or v_ad_name is not null then
      v_metadata_confidence := 'ID_ONLY';
    elsif v_fb_page_id is not null then
      v_metadata_confidence := 'NONE';
    end if;
  end if;

  if v_raw_brief_id is not null
     and v_raw_brief_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
    select b.brief_id, b.project_id
      into v_brief_id, v_brief_project_id
      from public.recruitment_project_briefs b
     where b.brief_id = v_raw_brief_id::uuid;
    if v_brief_project_id is not null and v_project_id is null then
      v_project_id := v_brief_project_id;
    end if;
  end if;

  if v_raw_occurred is not null then
    begin
      v_occurred_at := v_raw_occurred::timestamptz;
    exception when others then
      v_occurred_at := null;
    end;
  end if;

  if v_project_id is not null and not exists (select 1 from public.direct_entry_projects p where p.project_id = v_project_id) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_desired_industrial_park_id is not null and not exists (select 1 from public.industrial_parks ip where ip.industrial_park_id = p_desired_industrial_park_id) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_desired_province_id is not null and not exists (select 1 from public.administrative_provinces pr where pr.province_id = p_desired_province_id) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'source_channel', v_channel,
      'full_name', v_name,
      'phone', v_phone,
      'campaign_code', v_campaign_code,
      'desired_project_id', p_desired_project_id,
      'desired_industrial_park_id', p_desired_industrial_park_id,
      'desired_province_id', p_desired_province_id,
      'area_text', v_area,
      'demand_note', v_note,
      'birth_year', p_birth_year,
      'gender', v_gender,
      'external_ref', v_ext_ref,
      'raw_context', v_raw
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, v_idem, v_hash, true);
  if v_replayed is not null then
    return v_replayed;
  end if;

  -- Lookup Facebook Page in crm_channel_accounts (fail-open: unconfigured page still ingests with 200 OK!)
  if v_channel = 'FACEBOOK' and v_fb_page_id is not null then
    select ca.*
      into v_ca
      from public.crm_channel_accounts ca
     where ca.channel_kind = 'FACEBOOK_PAGE'
       and ca.external_account_id = v_fb_page_id
     limit 1;

    if found then
      v_channel_account_id := v_ca.channel_account_id;
      v_source_branch_id := v_ca.branch_id;
      if v_fb_page_name is null then
        v_fb_page_name := v_ca.display_name;
      end if;
      if v_project_id is null and v_ca.default_project_id is not null then
        v_project_id := v_ca.default_project_id;
      end if;
    else
      v_unconfigured_page := true;
      v_clean_raw := v_clean_raw || pg_catalog.jsonb_build_object(
        'unconfigured_facebook_page_id', v_fb_page_id,
        'unconfigured_facebook_page_name', v_fb_page_name
      );
    end if;
  end if;

  if v_campaign_code is not null then
    select cm.campaign_id
      into v_campaign_id
      from public.crm_campaigns cm
     where cm.code = v_campaign_code;

    if v_campaign_id is null then
      v_clean_raw := v_clean_raw || pg_catalog.jsonb_build_object('unmatched_campaign_code', v_campaign_code);
    end if;
  end if;

  v_ingested := public.crm__internal_ingest_lead(
    p_source_channel => v_channel,
    p_idempotency_source_key => 'ext:' || v_channel || ':' || v_idem,
    p_full_name => v_name,
    p_phone => v_phone,
    p_campaign_id => v_campaign_id,
    p_brief_id => v_brief_id,
    p_desired_project_id => v_project_id,
    p_desired_industrial_park_id => p_desired_industrial_park_id,
    p_desired_province_id => p_desired_province_id,
    p_area_text => v_area,
    p_demand_note => v_note,
    p_birth_year => p_birth_year,
    p_gender => v_gender,
    p_external_ref => v_ext_ref,
    p_raw_context => v_clean_raw,
    p_captured_at => coalesce(v_occurred_at, v_now)
  );

  v_lead_source_id := (v_ingested->>'lead_source_id')::uuid;
  v_cycle_id := (v_ingested->>'care_cycle_id')::uuid;

  -- Resolve effective branch & routing candidates for this channel
  if v_unconfigured_page then
    v_routing_mode := 'UNCONFIGURED_PAGE';
  elsif v_channel_account_id is not null then
    v_routing := public.crm__internal_resolve_channel_routing(v_channel_account_id, v_project_id);
    v_routing_mode := coalesce(v_routing->>'mode', 'GLOBAL_TELESALE');
    if (v_routing->>'effective_branch_id') is not null then
      v_source_branch_id := (v_routing->>'effective_branch_id')::uuid;
    end if;
    if pg_catalog.jsonb_typeof(v_routing->'candidate_user_ids') = 'array' then
      v_candidate_ids := coalesce(
        array(select (pg_catalog.jsonb_array_elements_text(v_routing->'candidate_user_ids'))::uuid),
        array[]::uuid[]
      );
    end if;
  end if;

  -- Persist structured provenance onto crm_lead_sources
  if v_channel_account_id is not null
     or v_source_branch_id is not null
     or v_fb_page_id is not null
     or v_entry_type is not null
     or v_ad_id is not null
     or v_ad_name is not null
     or v_form_id is not null then
    update public.crm_lead_sources ls
       set channel_account_id = v_channel_account_id,
           source_branch_id = v_source_branch_id,
           external_account_id = left(v_fb_page_id, 128),
           external_account_name = left(v_fb_page_name, 160),
           entry_type = v_entry_type,
           psid = left(v_psid, 128),
           form_id = left(v_form_id, 128),
           ad_id = left(v_ad_id, 128),
           ad_name = left(v_ad_name, 240),
           adset_id = left(v_adset_id, 128),
           adset_name = left(v_adset_name, 240),
           fb_campaign_id = left(v_fb_campaign_id, 128),
           fb_campaign_name = left(v_fb_campaign_name, 240),
           metadata_confidence = v_metadata_confidence
     where ls.lead_source_id = v_lead_source_id;

    -- Persist source metadata onto care_cycle (protect existing branch ownership on already-assigned cycles)
    update public.crm_care_cycles c
       set source_channel_account_id = case
             when c.source_channel_account_id is null
               or (v_ingested->>'dedup_outcome') in ('NEW_CONTACT_AND_CYCLE', 'REUSED_CONTACT_NEW_CYCLE', 'REQUEUED_EXPIRED_ASSIGNED_CYCLE')
               then coalesce(v_channel_account_id, c.source_channel_account_id)
             else c.source_channel_account_id
           end,
           source_branch_id = case
             when c.source_branch_id is null
               or (v_ingested->>'dedup_outcome') in ('NEW_CONTACT_AND_CYCLE', 'REUSED_CONTACT_NEW_CYCLE', 'REQUEUED_EXPIRED_ASSIGNED_CYCLE')
               then coalesce(v_source_branch_id, c.source_branch_id)
             else c.source_branch_id
           end,
           source_external_account_id = case
             when c.source_external_account_id is null
               or (v_ingested->>'dedup_outcome') in ('NEW_CONTACT_AND_CYCLE', 'REUSED_CONTACT_NEW_CYCLE', 'REQUEUED_EXPIRED_ASSIGNED_CYCLE')
               then coalesce(left(v_fb_page_id, 128), c.source_external_account_id)
             else c.source_external_account_id
           end,
           source_external_account_name = case
             when c.source_external_account_name is null
               or (v_ingested->>'dedup_outcome') in ('NEW_CONTACT_AND_CYCLE', 'REUSED_CONTACT_NEW_CYCLE', 'REQUEUED_EXPIRED_ASSIGNED_CYCLE')
               then coalesce(left(v_fb_page_name, 160), c.source_external_account_name)
             else c.source_external_account_name
           end,
           latest_entry_type = coalesce(v_entry_type, c.latest_entry_type),
           latest_ad_id = coalesce(left(v_ad_id, 128), c.latest_ad_id),
           latest_ad_name = coalesce(left(v_ad_name, 240), c.latest_ad_name),
           latest_fb_campaign_name = coalesce(left(v_fb_campaign_name, 240), c.latest_fb_campaign_name)
     where c.care_cycle_id = v_cycle_id;
  end if;

  if (v_ingested->>'dedup_outcome') in (
       'NEW_CONTACT_AND_CYCLE',
       'REUSED_CONTACT_NEW_CYCLE',
       'REQUEUED_EXPIRED_ASSIGNED_CYCLE',
       'ATTACHED_TO_QUEUED_CYCLE'
     )
     and (v_ingested->>'queue_state') = 'QUEUED'
     and v_channel in ('ZALO_OA', 'FACEBOOK', 'OTHER') then
    select p.*
      into v_policy
      from public.crm_policy_settings p
     where p.policy_key = 'DEFAULT';

    if coalesce(v_policy.auto_assign_ads_lead_to_telesale, false)
       and v_routing_mode not in ('UNCONFIGURED_PAGE', 'BRANCH_QUEUE_ONLY') then
      select c.*
        into v_cycle
        from public.crm_care_cycles c
       where c.care_cycle_id = v_cycle_id
       for update;

      if found and v_cycle.queue_state = 'QUEUED' and not coalesce(v_cycle.archived_to_stop_care, false) then
        if v_routing_mode = 'GLOBAL_TELESALE' then
          v_telesale_id := public.crm__internal_pick_weighted_agent(
            v_cycle.previous_assigned_app_user_id, null, '{}'::jsonb
          );
        elsif coalesce(pg_catalog.array_length(v_candidate_ids, 1), 0) > 0 then
          v_telesale_id := public.crm__internal_pick_weighted_agent(
            v_cycle.previous_assigned_app_user_id, v_candidate_ids, '{}'::jsonb
          );
        else
          -- Strict branch guard: NEVER leak to another branch when branch has 0 eligible agents
          v_telesale_id := null;
        end if;

        if v_telesale_id is not null then
          update public.crm_care_cycles c
             set queue_state = 'ASSIGNED',
                 assigned_app_user_id = v_telesale_id,
                 assigned_person_id = public.crm__internal_resolve_active_person_id(v_telesale_id),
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
            v_telesale_id,
            null,
            case
              when v_routing_mode in ('BRANCH_WEIGHTED_POOL', 'CUSTOM_AGENT_POOL')
                then 'ADS_AUTO_DISPATCH_BRANCH_CHANNEL'
              else 'ADS_AUTO_DISPATCH_TELESALE'
            end,
            pg_catalog.jsonb_strip_nulls(
              pg_catalog.jsonb_build_object(
                'source_channel', v_channel,
                'campaign_code', v_campaign_code,
                'channel_account_id', v_channel_account_id,
                'source_branch_id', v_source_branch_id,
                'facebook_page_id', v_fb_page_id,
                'routing_mode', v_routing_mode
              )
            ),
            v_now
          );

          v_ingested := v_ingested || pg_catalog.jsonb_build_object(
            'queue_state', 'ASSIGNED',
            'assigned_app_user_id', v_telesale_id
          );
        end if;
      end if;
    end if;
  end if;

  if v_unconfigured_page then
    v_ingested := v_ingested || pg_catalog.jsonb_build_object(
      'unconfigured_page', true,
      'facebook_page_id', v_fb_page_id
    );
  end if;

  return public.crm__internal_idem_save(
    v_scope, v_op, v_idem, v_hash,
    v_ingested || pg_catalog.jsonb_build_object('replayed', false)
  );
end;
$function$;

revoke all on function public.crm_ingest_external_lead_v1(
  text, text, text, text, text, text, uuid, uuid, text, text, integer, text, text, jsonb
) from public, anon, authenticated, service_role;
grant execute on function public.crm_ingest_external_lead_v1(
  text, text, text, text, text, text, uuid, uuid, text, text, integer, text, text, jsonb
) to service_role;

-- =============================================================================
-- SECTION 2: Idempotent backfill of historical FACEBOOK crm_lead_sources &
-- crm_care_cycles from legacy raw_context keys (page_id, page_ten, nguoi_gui,
-- quang_cao, quang_cao_id). Existing populated columns are preserved.
-- =============================================================================

with extracted as (
  select
    ls.lead_source_id,
    nullif(pg_catalog.btrim(coalesce(ls.external_account_id, ls.raw_context->>'facebook_page_id', ls.raw_context->>'page_id', '')), '') as page_id,
    nullif(pg_catalog.btrim(coalesce(ls.external_account_name, ls.raw_context->>'facebook_page_name', ls.raw_context->>'page_ten', '')), '') as page_name,
    nullif(pg_catalog.btrim(coalesce(ls.psid, ls.raw_context->>'psid', ls.raw_context->>'nguoi_gui', '')), '') as psid_val,
    nullif(pg_catalog.btrim(coalesce(ls.ad_id, ls.raw_context->>'ad_id', ls.raw_context->>'quang_cao_id', '')), '') as ad_id_val,
    nullif(pg_catalog.btrim(coalesce(
      ls.ad_name,
      ls.raw_context->>'ad_name',
      nullif(
        pg_catalog.btrim(
          pg_catalog.regexp_replace(coalesce(ls.raw_context->>'quang_cao', ''), '\s*\(ad_id:\s*[^)]*\)\s*$', '', 'i')
        ),
        ''
      ),
      ''
    )), '') as ad_name_val,
    nullif(pg_catalog.btrim(coalesce(ls.fb_campaign_name, ls.raw_context->>'fb_campaign_name', '')), '') as fb_camp_name_val,
    case
      when ls.entry_type is not null then ls.entry_type
      when upper(pg_catalog.btrim(coalesce(ls.raw_context->>'entry_type', ''))) in ('LEAD_FORM', 'CLICK_TO_MESSENGER', 'COMMENT', 'ORGANIC_INBOX')
        then upper(pg_catalog.btrim(ls.raw_context->>'entry_type'))
      else null
    end as explicit_entry_type
  from public.crm_lead_sources ls
  where ls.source_channel = 'FACEBOOK'
    and (
      ls.channel_account_id is null
      or ls.external_account_id is null
      or ls.external_account_name is null
      or ls.ad_id is null
      or ls.ad_name is null
      or ls.entry_type is null
      or ls.metadata_confidence is null
    )
),
resolved as (
  select
    e.lead_source_id,
    ca.channel_account_id as matched_ca_id,
    ca.branch_id as matched_branch_id,
    e.page_id,
    coalesce(e.page_name, ca.display_name) as page_name,
    e.psid_val,
    e.ad_id_val,
    e.ad_name_val,
    e.fb_camp_name_val,
    coalesce(
      e.explicit_entry_type,
      case
        when e.ad_id_val is not null or e.ad_name_val is not null then 'CLICK_TO_MESSENGER'
        when e.page_id is not null then 'ORGANIC_INBOX'
        else null
      end
    ) as entry_type_val,
    case
      when e.fb_camp_name_val is not null then 'FULL'
      when e.ad_id_val is not null or e.ad_name_val is not null then 'ID_ONLY'
      when e.page_id is not null then 'NONE'
      else null
    end as confidence_val
  from extracted e
  left join lateral (
    select ca0.channel_account_id, ca0.branch_id, ca0.display_name
      from public.crm_channel_accounts ca0
     where ca0.channel_kind = 'FACEBOOK_PAGE'
       and ca0.external_account_id = e.page_id
     limit 1
  ) ca on e.page_id is not null
  where e.page_id is not null
     or e.page_name is not null
     or e.ad_id_val is not null
     or e.ad_name_val is not null
     or e.fb_camp_name_val is not null
     or e.explicit_entry_type is not null
)
update public.crm_lead_sources ls
   set channel_account_id = coalesce(ls.channel_account_id, r.matched_ca_id),
       source_branch_id = coalesce(ls.source_branch_id, r.matched_branch_id),
       external_account_id = coalesce(ls.external_account_id, left(r.page_id, 128)),
       external_account_name = coalesce(ls.external_account_name, left(r.page_name, 160)),
       psid = coalesce(ls.psid, left(r.psid_val, 128)),
       ad_id = coalesce(ls.ad_id, left(r.ad_id_val, 128)),
       ad_name = coalesce(ls.ad_name, left(r.ad_name_val, 240)),
       fb_campaign_name = coalesce(ls.fb_campaign_name, left(r.fb_camp_name_val, 240)),
       entry_type = coalesce(ls.entry_type, r.entry_type_val),
       metadata_confidence = coalesce(ls.metadata_confidence, r.confidence_val)
  from resolved r
 where ls.lead_source_id = r.lead_source_id;

with latest_fb_source as (
  select distinct on (ls.care_cycle_id)
    ls.care_cycle_id,
    ls.channel_account_id,
    ls.source_branch_id,
    ls.external_account_id,
    ls.external_account_name,
    ls.entry_type
  from public.crm_lead_sources ls
  where ls.source_channel = 'FACEBOOK'
    and (
      ls.channel_account_id is not null
      or ls.external_account_id is not null
      or ls.external_account_name is not null
      or ls.entry_type is not null
    )
  order by ls.care_cycle_id, ls.captured_at desc, ls.lead_source_id desc
),
latest_fb_ad as (
  select distinct on (ls.care_cycle_id)
    ls.care_cycle_id,
    ls.ad_id,
    ls.ad_name,
    ls.fb_campaign_name,
    ls.entry_type
  from public.crm_lead_sources ls
  where ls.source_channel = 'FACEBOOK'
    and (
      ls.ad_name is not null
      or ls.ad_id is not null
      or ls.fb_campaign_name is not null
    )
  order by ls.care_cycle_id, ls.captured_at desc, ls.lead_source_id desc
)
update public.crm_care_cycles c
   set source_channel_account_id = coalesce(c.source_channel_account_id, fs.channel_account_id),
       source_branch_id = coalesce(c.source_branch_id, fs.source_branch_id),
       source_external_account_id = coalesce(c.source_external_account_id, fs.external_account_id),
       source_external_account_name = coalesce(c.source_external_account_name, fs.external_account_name),
       latest_entry_type = coalesce(c.latest_entry_type, fa.entry_type, fs.entry_type),
       latest_ad_id = coalesce(c.latest_ad_id, fa.ad_id),
       latest_ad_name = coalesce(c.latest_ad_name, fa.ad_name),
       latest_fb_campaign_name = coalesce(c.latest_fb_campaign_name, fa.fb_campaign_name)
  from latest_fb_source fs
  left join latest_fb_ad fa on fa.care_cycle_id = fs.care_cycle_id
 where c.care_cycle_id = fs.care_cycle_id
   and (
     c.source_channel_account_id is null
     or c.source_branch_id is null
     or c.source_external_account_id is null
     or c.source_external_account_name is null
     or c.latest_entry_type is null
     or c.latest_ad_id is null
     or c.latest_ad_name is null
     or c.latest_fb_campaign_name is null
   );

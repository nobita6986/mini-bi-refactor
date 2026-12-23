-- =============================================================================
-- Migration #383: CRM Phase 1 Multi-Fanpage Facebook Ads Source Attribution
--                 & Branch-Scoped Weighted Lead Routing
-- (append-only forward migration, strict LF, 0 CR, 0 AT)
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Schema Extensions on crm_channel_accounts, crm_lead_sources,
--            and crm_care_cycles
-- =============================================================================

alter table public.crm_channel_accounts
  add column if not exists branch_id uuid null
    references public.attendance_branches(branch_id) on delete set null,
  add column if not exists routing_mode text not null default 'BRANCH_WEIGHTED_POOL',
  add column if not exists custom_pool_user_ids uuid[] not null default array[]::uuid[],
  add column if not exists route_by_project_branch boolean not null default false,
  add column if not exists default_project_id text null
    references public.direct_entry_projects(project_id) on delete set null;

alter table public.crm_channel_accounts
  drop constraint if exists crm_channel_accounts_routing_mode_chk;

alter table public.crm_channel_accounts
  add constraint crm_channel_accounts_routing_mode_chk
  check (routing_mode in ('BRANCH_WEIGHTED_POOL', 'CUSTOM_AGENT_POOL', 'BRANCH_QUEUE_ONLY'));

create index if not exists crm_channel_accounts_branch_idx
  on public.crm_channel_accounts (branch_id)
  where branch_id is not null;

alter table public.crm_lead_sources
  add column if not exists channel_account_id uuid null
    references public.crm_channel_accounts(channel_account_id) on delete set null,
  add column if not exists source_branch_id uuid null
    references public.attendance_branches(branch_id) on delete set null,
  add column if not exists external_account_id text null,
  add column if not exists external_account_name text null,
  add column if not exists entry_type text null,
  add column if not exists psid text null,
  add column if not exists form_id text null,
  add column if not exists ad_id text null,
  add column if not exists ad_name text null,
  add column if not exists adset_id text null,
  add column if not exists adset_name text null,
  add column if not exists fb_campaign_id text null,
  add column if not exists fb_campaign_name text null,
  add column if not exists metadata_confidence text null;

alter table public.crm_lead_sources
  drop constraint if exists crm_lead_sources_entry_type_chk,
  drop constraint if exists crm_lead_sources_metadata_confidence_chk;

alter table public.crm_lead_sources
  add constraint crm_lead_sources_entry_type_chk
    check (entry_type is null or entry_type in ('LEAD_FORM', 'CLICK_TO_MESSENGER', 'COMMENT', 'ORGANIC_INBOX')),
  add constraint crm_lead_sources_metadata_confidence_chk
    check (metadata_confidence is null or metadata_confidence in ('FULL', 'ID_ONLY', 'NONE'));

create index if not exists crm_lead_sources_channel_account_idx
  on public.crm_lead_sources (channel_account_id, captured_at desc)
  where channel_account_id is not null;

create index if not exists crm_lead_sources_source_branch_idx
  on public.crm_lead_sources (source_branch_id, captured_at desc)
  where source_branch_id is not null;

alter table public.crm_care_cycles
  add column if not exists source_channel_account_id uuid null
    references public.crm_channel_accounts(channel_account_id) on delete set null,
  add column if not exists source_branch_id uuid null
    references public.attendance_branches(branch_id) on delete set null,
  add column if not exists source_external_account_id text null,
  add column if not exists source_external_account_name text null,
  add column if not exists latest_entry_type text null,
  add column if not exists latest_ad_id text null,
  add column if not exists latest_ad_name text null,
  add column if not exists latest_fb_campaign_name text null;

create index if not exists crm_care_cycles_source_channel_account_idx
  on public.crm_care_cycles (source_channel_account_id, created_at desc)
  where source_channel_account_id is not null;

create index if not exists crm_care_cycles_source_branch_idx
  on public.crm_care_cycles (source_branch_id, created_at desc)
  where source_branch_id is not null;

-- =============================================================================
-- SECTION 2: Internal Branch-Scoped Channel Routing Resolver (0 external grants)
-- =============================================================================

create or replace function public.crm__internal_resolve_channel_routing(
  p_channel_account_id uuid,
  p_project_id text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_today_vn date := public.direct_entry_authorization_date();
  v_ca public.crm_channel_accounts%rowtype;
  v_effective_branch_id uuid := null;
  v_project_branch_id uuid := null;
  v_candidates uuid[] := array[]::uuid[];
begin
  if p_channel_account_id is null then
    return pg_catalog.jsonb_build_object(
      'mode', 'GLOBAL_TELESALE',
      'effective_branch_id', null,
      'candidate_user_ids', null
    );
  end if;

  select ca.*
    into v_ca
    from public.crm_channel_accounts ca
   where ca.channel_account_id = p_channel_account_id;

  if not found then
    return pg_catalog.jsonb_build_object(
      'mode', 'UNCONFIGURED_PAGE',
      'effective_branch_id', null,
      'candidate_user_ids', '[]'::jsonb
    );
  end if;

  v_effective_branch_id := v_ca.branch_id;
  if v_ca.route_by_project_branch and p_project_id is not null then
    select p.branch_id
      into v_project_branch_id
      from public.direct_entry_projects p
     where p.project_id = p_project_id;
    if v_project_branch_id is not null then
      v_effective_branch_id := v_project_branch_id;
    end if;
  end if;

  if v_ca.routing_mode = 'BRANCH_QUEUE_ONLY' then
    return pg_catalog.jsonb_build_object(
      'mode', 'BRANCH_QUEUE_ONLY',
      'effective_branch_id', v_effective_branch_id,
      'candidate_user_ids', '[]'::jsonb
    );
  end if;

  if v_ca.routing_mode = 'CUSTOM_AGENT_POOL' then
    select coalesce(
      array(
        select distinct u.app_user_id
          from unnest(coalesce(v_ca.custom_pool_user_ids, array[]::uuid[])) as uid
          join public.direct_entry_app_users u
            on u.app_user_id = uid
           and u.enabled = true
          left join public.crm_agent_dispatch_weights w
            on w.app_user_id = u.app_user_id
         where not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
           and public.crm__internal_user_can_operate_leads(u.app_user_id)
           and coalesce(w.auto_dispatch_enabled, true) = true
           and coalesce(w.allocation_weight, 1.00) > 0
         order by u.app_user_id asc
      ),
      array[]::uuid[]
    )
      into v_candidates;

    return pg_catalog.jsonb_build_object(
      'mode', 'CUSTOM_AGENT_POOL',
      'effective_branch_id', v_effective_branch_id,
      'candidate_user_ids', pg_catalog.to_jsonb(v_candidates)
    );
  end if;

  -- BRANCH_WEIGHTED_POOL: if channel has a branch, restrict strictly to telesales in that branch
  if v_effective_branch_id is not null then
    select coalesce(
      array(
        select distinct u.app_user_id
          from public.attendance_branch_assignments aba
          join public.direct_entry_app_users u
            on u.app_user_id = aba.app_user_id
           and u.enabled = true
          join public.crm_agent_dispatch_weights w
            on w.app_user_id = u.app_user_id
           and w.is_telesale = true
           and w.auto_dispatch_enabled = true
           and w.allocation_weight > 0
         where aba.branch_id = v_effective_branch_id
           and aba.revoked_at is null
           and aba.valid_from <= v_today_vn
           and (aba.valid_to is null or v_today_vn <= aba.valid_to)
           and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
           and public.crm__internal_user_can_operate_leads(u.app_user_id)
         order by u.app_user_id asc
      ),
      array[]::uuid[]
    )
      into v_candidates;

    return pg_catalog.jsonb_build_object(
      'mode', 'BRANCH_WEIGHTED_POOL',
      'effective_branch_id', v_effective_branch_id,
      'candidate_user_ids', pg_catalog.to_jsonb(v_candidates)
    );
  end if;

  -- Channel exists with no branch assigned -> preserve global telesale dispatch
  return pg_catalog.jsonb_build_object(
    'mode', 'GLOBAL_TELESALE',
    'effective_branch_id', null,
    'candidate_user_ids', null
  );
end;
$function$;

revoke all on function public.crm__internal_resolve_channel_routing(uuid, text)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 3: Upgrade crm_ingest_external_lead_v1 (exact 14-arg signature)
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

  -- Extract Phase 1 multi-fanpage & ads metadata from _bi_ingest_meta or raw_context fallback
  if pg_catalog.jsonb_typeof(v_raw->'_bi_ingest_meta') = 'object' then
    v_meta := v_raw->'_bi_ingest_meta';
  end if;
  v_clean_raw := v_raw - '_bi_ingest_meta';

  v_fb_page_id := nullif(pg_catalog.btrim(coalesce(v_meta->>'facebook_page_id', v_clean_raw->>'facebook_page_id', '')), '');
  v_fb_page_name := nullif(pg_catalog.btrim(coalesce(v_meta->>'facebook_page_name', v_clean_raw->>'facebook_page_name', '')), '');
  v_entry_type := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(v_meta->>'entry_type', v_clean_raw->>'entry_type', ''))), '');
  v_psid := nullif(pg_catalog.btrim(coalesce(v_meta->>'psid', v_clean_raw->>'psid', '')), '');
  v_form_id := nullif(pg_catalog.btrim(coalesce(v_meta->>'form_id', v_clean_raw->>'form_id', '')), '');
  v_ad_id := nullif(pg_catalog.btrim(coalesce(v_meta->>'ad_id', v_clean_raw->>'ad_id', '')), '');
  v_ad_name := nullif(pg_catalog.btrim(coalesce(v_meta->>'ad_name', v_clean_raw->>'ad_name', '')), '');
  v_adset_id := nullif(pg_catalog.btrim(coalesce(v_meta->>'adset_id', v_clean_raw->>'adset_id', '')), '');
  v_adset_name := nullif(pg_catalog.btrim(coalesce(v_meta->>'adset_name', v_clean_raw->>'adset_name', '')), '');
  v_fb_campaign_id := nullif(pg_catalog.btrim(coalesce(v_meta->>'fb_campaign_id', v_clean_raw->>'fb_campaign_id', '')), '');
  v_fb_campaign_name := nullif(pg_catalog.btrim(coalesce(v_meta->>'fb_campaign_name', v_clean_raw->>'fb_campaign_name', '')), '');
  v_metadata_confidence := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(v_meta->>'metadata_confidence', v_clean_raw->>'metadata_confidence', ''))), '');
  v_raw_brief_id := nullif(pg_catalog.btrim(coalesce(v_meta->>'desired_brief_id', v_clean_raw->>'desired_brief_id', '')), '');
  v_raw_occurred := nullif(pg_catalog.btrim(coalesce(v_meta->>'occurred_at', v_clean_raw->>'occurred_at', '')), '');

  if v_entry_type is not null and v_entry_type not in ('LEAD_FORM', 'CLICK_TO_MESSENGER', 'COMMENT', 'ORGANIC_INBOX') then
    v_entry_type := null;
  end if;
  if v_metadata_confidence is not null and v_metadata_confidence not in ('FULL', 'ID_ONLY', 'NONE') then
    v_metadata_confidence := null;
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
-- SECTION 4: Channel Accounts List (v1 enriched) & Upsert v2 (with branch/routing)
-- =============================================================================

create or replace function public.crm_list_channel_accounts_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_include_inactive boolean default false
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_can_admin boolean;
  v_include_inactive boolean;
  v_items jsonb := '[]'::jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_admin := coalesce((v_access->>'can_admin_crm')::boolean, false);
  v_include_inactive := v_can_admin and coalesce(p_include_inactive, false);

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'channel_account_id', ca.channel_account_id,
        'channel_kind', ca.channel_kind,
        'external_account_id', ca.external_account_id,
        'display_name', ca.display_name,
        'app_id', case when v_can_admin then ca.app_id else null end,
        'bot_app_id', case when v_can_admin then ca.bot_app_id else null end,
        'has_access_token', case when v_can_admin then (ca.encrypted_access_token is not null) else null end,
        'has_refresh_token', case when v_can_admin then (ca.encrypted_refresh_token is not null) else null end,
        'token_expires_at', case when v_can_admin then public.crm__internal_iso_utc(ca.token_expires_at) else null end,
        'refresh_expires_at', case when v_can_admin then public.crm__internal_iso_utc(ca.refresh_expires_at) else null end,
        'last_refreshed_at', case when v_can_admin then public.crm__internal_iso_utc(ca.last_refreshed_at) else null end,
        'last_refresh_error', case when v_can_admin then ca.last_refresh_error else null end,
        'zns_invite_template_id', case when v_can_admin then ca.zns_invite_template_id else null end,
        'has_zns_template', (ca.zns_invite_template_id is not null),
        'oa_public_url', ca.oa_public_url,
        'branch_id', ca.branch_id,
        'branch_code', br.branch_code,
        'branch_name', br.display_name,
        'routing_mode', ca.routing_mode,
        'custom_pool_user_ids', case when v_can_admin then pg_catalog.to_jsonb(coalesce(ca.custom_pool_user_ids, array[]::uuid[])) else '[]'::jsonb end,
        'route_by_project_branch', ca.route_by_project_branch,
        'default_project_id', ca.default_project_id,
        'default_project_name', prj.display_name,
        'active', ca.active,
        'version', ca.version,
        'created_at', public.crm__internal_iso_utc(ca.created_at),
        'updated_at', public.crm__internal_iso_utc(ca.updated_at)
      )
      order by ca.active desc, ca.channel_kind asc, pg_catalog.lower(ca.display_name) asc, ca.channel_account_id asc
    ),
    '[]'::jsonb
  )
    into v_items
    from public.crm_channel_accounts ca
    left join public.attendance_branches br
      on br.branch_id = ca.branch_id
    left join public.direct_entry_projects prj
      on prj.project_id = ca.default_project_id
   where v_include_inactive or ca.active = true;

  return pg_catalog.jsonb_build_object(
    'items', v_items,
    'is_admin_view', v_can_admin
  );
end;
$function$;

revoke all on function public.crm_list_channel_accounts_v1(uuid, uuid, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_list_channel_accounts_v1(uuid, uuid, boolean)
  to service_role;

create or replace function public.crm_upsert_channel_account_v2(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_channel_account_id uuid default null,
  p_expected_version integer default null,
  p_channel_kind text default null,
  p_external_account_id text default null,
  p_display_name text default null,
  p_app_id text default null,
  p_bot_app_id text default null,
  p_encrypted_access_token text default null,
  p_encrypted_refresh_token text default null,
  p_token_expires_at timestamptz default null,
  p_refresh_expires_at timestamptz default null,
  p_zns_invite_template_id text default null,
  p_oa_public_url text default null,
  p_active boolean default true,
  p_idempotency_key text default null,
  p_branch_id uuid default null,
  p_routing_mode text default 'BRANCH_WEIGHTED_POOL',
  p_custom_pool_user_ids uuid[] default null,
  p_route_by_project_branch boolean default false,
  p_default_project_id text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'UPSERT_CHANNEL_ACCOUNT';
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_kind text := nullif(pg_catalog.upper(pg_catalog.btrim(p_channel_kind)), '');
  v_ext_id text := nullif(pg_catalog.btrim(p_external_account_id), '');
  v_name text := nullif(pg_catalog.btrim(p_display_name), '');
  v_app_id text := nullif(pg_catalog.btrim(p_app_id), '');
  v_bot_app_id text := nullif(pg_catalog.btrim(p_bot_app_id), '');
  v_enc_access text := nullif(pg_catalog.btrim(p_encrypted_access_token), '');
  v_enc_refresh text := nullif(pg_catalog.btrim(p_encrypted_refresh_token), '');
  v_zns_tpl text := nullif(pg_catalog.btrim(p_zns_invite_template_id), '');
  v_oa_url text := nullif(pg_catalog.btrim(p_oa_public_url), '');
  v_active boolean := coalesce(p_active, true);
  v_routing_mode text := coalesce(nullif(pg_catalog.upper(pg_catalog.btrim(p_routing_mode)), ''), 'BRANCH_WEIGHTED_POOL');
  v_custom_pool uuid[] := coalesce(
    array(select distinct x from unnest(coalesce(p_custom_pool_user_ids, array[]::uuid[])) as x where x is not null order by 1 asc),
    array[]::uuid[]
  );
  v_route_by_prj boolean := coalesce(p_route_by_project_branch, false);
  v_default_project_id text := nullif(pg_catalog.btrim(p_default_project_id), '');
  v_hash text;
  v_replayed jsonb;
  v_existing public.crm_channel_accounts%rowtype;
  v_saved public.crm_channel_accounts%rowtype;
  v_branch_code text := null;
  v_branch_name text := null;
  v_default_project_name text := null;
begin
  perform public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'ADMIN');

  if v_kind is not null and v_kind not in ('ZALO_OA', 'FACEBOOK_PAGE') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_routing_mode not in ('BRANCH_WEIGHTED_POOL', 'CUSTOM_AGENT_POOL', 'BRANCH_QUEUE_ONLY') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_ext_id is not null and (pg_catalog.char_length(v_ext_id) > 128 or v_ext_id ~ '[\x00-\x1F\x7F]') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_name is not null and (pg_catalog.char_length(v_name) > 160 or v_name ~ '[\x00-\x1F\x7F]') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_app_id is not null and (pg_catalog.char_length(v_app_id) > 128 or v_app_id ~ '[\x00-\x1F\x7F]') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_bot_app_id is not null and (pg_catalog.char_length(v_bot_app_id) > 128 or v_bot_app_id ~ '[\x00-\x1F\x7F]') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_enc_access is not null and (pg_catalog.char_length(v_enc_access) > 4096 or v_enc_access ~ '[\x00-\x1F\x7F]') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_enc_refresh is not null and (pg_catalog.char_length(v_enc_refresh) > 4096 or v_enc_refresh ~ '[\x00-\x1F\x7F]') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_zns_tpl is not null and (pg_catalog.char_length(v_zns_tpl) > 128 or v_zns_tpl ~ '[\x00-\x1F\x7F]') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_oa_url is not null and (
    pg_catalog.char_length(v_oa_url) > 500
    or v_oa_url !~ '^https://'
    or v_oa_url ~ '[\x00-\x1F\x7F]'
  ) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_branch_id is not null and not exists (
    select 1 from public.attendance_branches b where b.branch_id = p_branch_id
  ) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_default_project_id is not null and not exists (
    select 1 from public.direct_entry_projects p where p.project_id = v_default_project_id
  ) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if coalesce(pg_catalog.array_length(v_custom_pool, 1), 0) > 100 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  -- For FACEBOOK_PAGE in Phase 1 (n8n edge mode), app_id can default to Meta App ID when omitted
  if p_channel_account_id is null then
    if v_kind = 'FACEBOOK_PAGE' and v_app_id is null then
      v_app_id := '1306132111728002';
    end if;
    if v_kind is null or v_ext_id is null or v_name is null or v_app_id is null then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
  else
    if p_expected_version is null or p_expected_version < 1 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'channel_account_id', p_channel_account_id,
      'expected_version', p_expected_version,
      'channel_kind', v_kind,
      'external_account_id', v_ext_id,
      'display_name', v_name,
      'app_id', v_app_id,
      'bot_app_id', v_bot_app_id,
      'has_new_access_token', (v_enc_access is not null),
      'has_new_refresh_token', (v_enc_refresh is not null),
      'token_expires_at', p_token_expires_at,
      'refresh_expires_at', p_refresh_expires_at,
      'zns_invite_template_id', v_zns_tpl,
      'oa_public_url', v_oa_url,
      'active', v_active,
      'branch_id', p_branch_id,
      'routing_mode', v_routing_mode,
      'custom_pool_user_ids', pg_catalog.to_jsonb(v_custom_pool),
      'route_by_project_branch', v_route_by_prj,
      'default_project_id', v_default_project_id
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  if p_channel_account_id is null then
    if exists (
      select 1 from public.crm_channel_accounts ca
       where ca.channel_kind = v_kind
         and ca.external_account_id = v_ext_id
    ) then
      raise exception 'CHANNEL_ACCOUNT_CONFLICT' using errcode = 'PT409';
    end if;

    insert into public.crm_channel_accounts (
      channel_kind, external_account_id, display_name, app_id, bot_app_id,
      encrypted_access_token, encrypted_refresh_token,
      token_expires_at, refresh_expires_at, last_refreshed_at,
      zns_invite_template_id, oa_public_url, active,
      branch_id, routing_mode, custom_pool_user_ids, route_by_project_branch, default_project_id
    ) values (
      v_kind, v_ext_id, v_name, v_app_id, v_bot_app_id,
      v_enc_access, v_enc_refresh,
      p_token_expires_at, p_refresh_expires_at,
      case when v_enc_access is not null then v_now else null end,
      v_zns_tpl, v_oa_url, v_active,
      p_branch_id, v_routing_mode, v_custom_pool, v_route_by_prj, v_default_project_id
    ) returning * into v_saved;
  else
    select ca.*
      into v_existing
      from public.crm_channel_accounts ca
     where ca.channel_account_id = p_channel_account_id
     for update;

    if not found then
      raise exception 'CHANNEL_ACCOUNT_NOT_FOUND' using errcode = 'P0002';
    end if;
    if v_existing.version <> p_expected_version then
      raise exception 'VERSION_CONFLICT'
        using errcode = 'PT409',
              detail = pg_catalog.jsonb_build_object('current_version', v_existing.version)::text;
    end if;

    v_kind := coalesce(v_kind, v_existing.channel_kind);
    v_ext_id := coalesce(v_ext_id, v_existing.external_account_id);
    v_name := coalesce(v_name, v_existing.display_name);
    v_app_id := coalesce(v_app_id, v_existing.app_id);

    if exists (
      select 1 from public.crm_channel_accounts ca
       where ca.channel_kind = v_kind
         and ca.external_account_id = v_ext_id
         and ca.channel_account_id <> p_channel_account_id
    ) then
      raise exception 'CHANNEL_ACCOUNT_CONFLICT' using errcode = 'PT409';
    end if;

    update public.crm_channel_accounts ca
       set channel_kind = v_kind,
           external_account_id = v_ext_id,
           display_name = v_name,
           app_id = v_app_id,
           bot_app_id = v_bot_app_id,
           encrypted_access_token = coalesce(v_enc_access, ca.encrypted_access_token),
           encrypted_refresh_token = coalesce(v_enc_refresh, ca.encrypted_refresh_token),
           token_expires_at = coalesce(p_token_expires_at, ca.token_expires_at),
           refresh_expires_at = coalesce(p_refresh_expires_at, ca.refresh_expires_at),
           last_refreshed_at = case when v_enc_access is not null then v_now else ca.last_refreshed_at end,
           last_refresh_error = case when v_enc_access is not null then null else ca.last_refresh_error end,
           zns_invite_template_id = v_zns_tpl,
           oa_public_url = v_oa_url,
           active = v_active,
           branch_id = p_branch_id,
           routing_mode = v_routing_mode,
           custom_pool_user_ids = v_custom_pool,
           route_by_project_branch = v_route_by_prj,
           default_project_id = v_default_project_id,
           version = ca.version + 1
     where ca.channel_account_id = p_channel_account_id
     returning * into v_saved;
  end if;

  if v_saved.branch_id is not null then
    select b.branch_code, b.display_name
      into v_branch_code, v_branch_name
      from public.attendance_branches b
     where b.branch_id = v_saved.branch_id;
  end if;
  if v_saved.default_project_id is not null then
    select p.display_name
      into v_default_project_name
      from public.direct_entry_projects p
     where p.project_id = v_saved.default_project_id;
  end if;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'channel_account', pg_catalog.jsonb_build_object(
        'channel_account_id', v_saved.channel_account_id,
        'channel_kind', v_saved.channel_kind,
        'external_account_id', v_saved.external_account_id,
        'display_name', v_saved.display_name,
        'app_id', v_saved.app_id,
        'bot_app_id', v_saved.bot_app_id,
        'has_access_token', (v_saved.encrypted_access_token is not null),
        'has_refresh_token', (v_saved.encrypted_refresh_token is not null),
        'token_expires_at', public.crm__internal_iso_utc(v_saved.token_expires_at),
        'refresh_expires_at', public.crm__internal_iso_utc(v_saved.refresh_expires_at),
        'last_refreshed_at', public.crm__internal_iso_utc(v_saved.last_refreshed_at),
        'last_refresh_error', v_saved.last_refresh_error,
        'zns_invite_template_id', v_saved.zns_invite_template_id,
        'has_zns_template', (v_saved.zns_invite_template_id is not null),
        'oa_public_url', v_saved.oa_public_url,
        'branch_id', v_saved.branch_id,
        'branch_code', v_branch_code,
        'branch_name', v_branch_name,
        'routing_mode', v_saved.routing_mode,
        'custom_pool_user_ids', pg_catalog.to_jsonb(coalesce(v_saved.custom_pool_user_ids, array[]::uuid[])),
        'route_by_project_branch', v_saved.route_by_project_branch,
        'default_project_id', v_saved.default_project_id,
        'default_project_name', v_default_project_name,
        'active', v_saved.active,
        'version', v_saved.version,
        'created_at', public.crm__internal_iso_utc(v_saved.created_at),
        'updated_at', public.crm__internal_iso_utc(v_saved.updated_at)
      )
    )
  );
end;
$function$;

revoke all on function public.crm_upsert_channel_account_v2(
  uuid, uuid, uuid, integer, text, text, text, text, text, text, text,
  timestamptz, timestamptz, text, text, boolean, text, uuid, text, uuid[], boolean, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_upsert_channel_account_v2(
  uuid, uuid, uuid, integer, text, text, text, text, text, text, text,
  timestamptz, timestamptz, text, text, boolean, text, uuid, text, uuid[], boolean, text
) to service_role;

-- =============================================================================
-- SECTION 5: Enrich crm_get_reference_catalogs_v1 (add branches & channels)
-- =============================================================================

create or replace function public.crm_get_reference_catalogs_v1(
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
  v_access jsonb;
  v_can_manage boolean;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_projects jsonb := '[]'::jsonb;
  v_parks jsonb := '[]'::jsonb;
  v_provinces jsonb := '[]'::jsonb;
  v_campaigns jsonb := '[]'::jsonb;
  v_tags jsonb := '[]'::jsonb;
  v_assignees jsonb := '[]'::jsonb;
  v_branches jsonb := '[]'::jsonb;
  v_channels jsonb := '[]'::jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'ACCESS');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'project_id', p.project_id,
        'display_name', p.display_name,
        'branch_id', p.branch_id
      )
      order by p.display_name asc, p.project_id asc
    ),
    '[]'::jsonb
  )
    into v_projects
    from public.direct_entry_projects p
   where p.active = true;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'province_id', pr.province_id,
        'province_code', pr.province_code,
        'display_name', pr.display_name
      )
      order by pr.display_name asc, pr.province_code asc
    ),
    '[]'::jsonb
  )
    into v_provinces
    from public.administrative_provinces pr
   where pr.active = true;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'industrial_park_id', ip.industrial_park_id,
        'industrial_park_code', ip.industrial_park_code,
        'province_id', ip.province_id,
        'province_name', pr.display_name,
        'display_name', ip.display_name
      )
      order by ip.display_name asc, ip.industrial_park_code asc
    ),
    '[]'::jsonb
  )
    into v_parks
    from public.industrial_parks ip
    join public.administrative_provinces pr on pr.province_id = ip.province_id
   where ip.active = true;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'campaign_id', cm.campaign_id,
        'code', cm.code,
        'name', cm.name,
        'channel_hint', cm.channel_hint,
        'target_project_id', cm.target_project_id,
        'target_industrial_park_id', cm.target_industrial_park_id
      )
      order by pg_catalog.lower(cm.name) asc, cm.campaign_id asc
    ),
    '[]'::jsonb
  )
    into v_campaigns
    from public.crm_campaigns cm
   where cm.active = true;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'tag_id', t.tag_id,
        'code', t.code,
        'label', t.label,
        'color_key', t.color_key,
        'stage_hint', t.stage_hint,
        'sort_order', t.sort_order,
        'is_system_seed', t.is_system_seed,
        'active', t.active
      )
      order by t.sort_order asc, t.label asc, t.tag_id asc
    ),
    '[]'::jsonb
  )
    into v_tags
    from public.crm_tags t
   where t.active = true;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'branch_id', b.branch_id,
        'branch_code', b.branch_code,
        'display_name', b.display_name,
        'branch_kind', b.branch_kind
      )
      order by (b.branch_kind = 'HO') desc, pg_catalog.lower(b.display_name) asc, b.branch_code asc
    ),
    '[]'::jsonb
  )
    into v_branches
    from public.attendance_branches b
   where b.active = true;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'channel_account_id', ca.channel_account_id,
        'channel_kind', ca.channel_kind,
        'external_account_id', ca.external_account_id,
        'display_name', ca.display_name,
        'branch_id', ca.branch_id,
        'branch_code', b.branch_code,
        'branch_name', b.display_name,
        'routing_mode', ca.routing_mode,
        'active', ca.active
      )
      order by ca.active desc, ca.channel_kind asc, pg_catalog.lower(ca.display_name) asc, ca.channel_account_id asc
    ),
    '[]'::jsonb
  )
    into v_channels
    from public.crm_channel_accounts ca
    left join public.attendance_branches b
      on b.branch_id = ca.branch_id;

  if v_can_manage then
    select coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'app_user_id', r.app_user_id,
          'display_name', r.display_name,
          'roles', pg_catalog.to_jsonb(r.roles),
          'is_telesale', r.is_telesale
        )
        order by r.display_name asc, r.app_user_id asc
      ),
      '[]'::jsonb
    )
      into v_assignees
      from (
        select
          u.app_user_id,
          public.crm__internal_resolve_user_display_name(u.app_user_id) as display_name,
          coalesce(
            array(
              select distinct mr.role_code
                from public.authz_user_group_members m
                join public.authz_user_groups g
                  on g.group_id = m.group_id
                 and g.active = true
                 and g.team_id is null
                 and g.is_system_admin = false
                join public.organization_departments d
                  on d.department_id = g.department_id
                 and d.is_active = true
                join public.authz_user_group_module_roles mr
                  on mr.group_id = g.group_id
                 and mr.module_code = 'crm'
                 and mr.role_code in ('CRM_AGENT', 'CRM_MANAGER', 'CRM_ADMIN')
                 and mr.ended_at is null
                 and mr.started_at <= v_now
               where m.app_user_id = u.app_user_id
                 and m.ended_at is null
                 and m.started_at <= v_now
               order by mr.role_code asc
            ),
            array[]::text[]
          ) as roles,
          coalesce(w.is_telesale, false) as is_telesale
        from public.direct_entry_app_users u
        left join public.crm_agent_dispatch_weights w
          on w.app_user_id = u.app_user_id
       where u.enabled = true
         and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
         and (
           coalesce(w.is_telesale, false) = true
           or exists (
             select 1
               from public.authz_user_group_members m
               join public.authz_user_groups g
                 on g.group_id = m.group_id
                and g.active = true
                and g.team_id is null
                and g.is_system_admin = false
               join public.organization_departments d
                 on d.department_id = g.department_id
                and d.is_active = true
               join public.authz_user_group_module_roles mr
                 on mr.group_id = g.group_id
                and mr.module_code = 'crm'
                and mr.role_code in ('CRM_AGENT', 'CRM_MANAGER', 'CRM_ADMIN')
                and mr.ended_at is null
                and mr.started_at <= v_now
              where m.app_user_id = u.app_user_id
                and m.ended_at is null
                and m.started_at <= v_now
           )
         )
      ) r;
  end if;

  return pg_catalog.jsonb_build_object(
    'projects', v_projects,
    'industrial_parks', v_parks,
    'provinces', v_provinces,
    'active_campaigns', v_campaigns,
    'tags', v_tags,
    'crm_assignees', v_assignees,
    'branches', v_branches,
    'channels', v_channels
  );
end;
$function$;

revoke all on function public.crm_get_reference_catalogs_v1(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_get_reference_catalogs_v1(uuid, uuid)
  to service_role;

-- =============================================================================
-- SECTION 6: Enrich crm_list_care_cycles_v5 (adds source_branch_id &
--            source_channel_account_id filters + Fanpage/Branch/Ads fields)
--            and delegate crm_list_care_cycles_v4 -> v5 for zero duplication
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

create or replace function public.crm_list_care_cycles_v4(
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
  p_stop_care_reason_code text default null
)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select public.crm_list_care_cycles_v5(
    p_auth_subject, p_app_user_id, p_queue_state, p_stage, p_source_channel,
    p_assigned_app_user_id, p_target_project_id, p_target_industrial_park_id,
    p_campaign_id, p_search, p_only_overdue, p_only_new_inbound, p_only_reapplied_dnc,
    p_page, p_page_size, p_tag_ids, p_schedule_filter, p_pool_bucket, p_pool_view,
    p_offboarding_origin_kind, p_min_off_days, p_only_with_phone,
    p_only_stop_care_proposed, p_stop_care_reason_code, null, null
  );
$function$;

revoke all on function public.crm_list_care_cycles_v4(
  uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer, uuid[], text, text, text, text, integer, boolean, boolean, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_list_care_cycles_v4(
  uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer, uuid[], text, text, text, text, integer, boolean, boolean, text
) to service_role;

-- =============================================================================
-- SECTION 7: Enrich crm_get_analytics_summary_v1 (add by_channel_account & by_branch)
-- =============================================================================

create or replace function public.crm_get_analytics_summary_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_date_from date default null,
  p_date_to date default null,
  p_source_channel text default null,
  p_campaign_id uuid default null,
  p_project_id text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today_vn date := public.direct_entry_authorization_date();
  v_date_to date := coalesce(p_date_to, v_today_vn);
  v_date_from date := coalesce(p_date_from, v_date_to - 29);
  v_channel text := nullif(pg_catalog.upper(pg_catalog.btrim(p_source_channel)), '');
  v_project_id text := nullif(pg_catalog.btrim(p_project_id), '');
  v_funnel jsonb;
  v_by_channel jsonb := '[]'::jsonb;
  v_by_campaign jsonb := '[]'::jsonb;
  v_by_staff jsonb := '[]'::jsonb;
  v_by_project jsonb := '[]'::jsonb;
  v_by_tag jsonb := '[]'::jsonb;
  v_by_channel_account jsonb := '[]'::jsonb;
  v_by_branch jsonb := '[]'::jsonb;
  v_omnichannel jsonb;
begin
  perform public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'BOD_ANALYTICS');

  if v_date_from > v_date_to then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_channel is not null and v_channel not in ('MANUAL', 'WEB_PORTAL', 'ZALO_OA', 'FACEBOOK', 'OFFBOARDING', 'OTHER') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  with scoped_cycles as materialized (
    select
      c.care_cycle_id,
      c.queue_state,
      c.stage,
      c.assigned_app_user_id,
      c.first_attempt_at,
      c.last_meaningful_touch_at,
      c.next_action_due_at,
      c.latest_source_channel,
      c.source_channel_account_id,
      c.source_branch_id,
      c.source_external_account_id,
      c.source_external_account_name,
      c.target_project_id,
      coalesce(
        (
          select ls0.source_channel
            from public.crm_lead_sources ls0
           where ls0.care_cycle_id = c.care_cycle_id
           order by ls0.captured_at asc, ls0.lead_source_id asc
           limit 1
        ),
        c.latest_source_channel
      ) as origin_channel
    from public.crm_care_cycles c
    where (c.created_at at time zone 'Asia/Ho_Chi_Minh')::date between v_date_from and v_date_to
      and (v_channel is null or c.latest_source_channel = v_channel)
      and (v_project_id is null or c.target_project_id = v_project_id)
      and (
        p_campaign_id is null
        or exists (
          select 1 from public.crm_lead_sources ls
           where ls.care_cycle_id = c.care_cycle_id
             and ls.campaign_id = p_campaign_id
        )
      )
  ),
  confirmed_cycles as materialized (
    select distinct cv.care_cycle_id, cv.marketing_owner_app_user_id
      from public.crm_conversions cv
     where cv.status = 'CONFIRMED'
       and cv.care_cycle_id in (select sc.care_cycle_id from scoped_cycles sc)
  ),
  scoped_sources as materialized (
    select ls.lead_source_id, ls.care_cycle_id, ls.source_channel, ls.campaign_id,
           ls.channel_account_id, ls.source_branch_id, ls.external_account_id, ls.external_account_name
      from public.crm_lead_sources ls
     where ls.care_cycle_id in (select sc.care_cycle_id from scoped_cycles sc)
       and (v_channel is null or ls.source_channel = v_channel)
       and (p_campaign_id is null or ls.campaign_id = p_campaign_id)
  ),
  cycle_attempt_counts as materialized (
    select
      atp.care_cycle_id,
      pg_catalog.count(*)::integer as attempt_count
    from public.crm_contact_attempts atp
    where atp.care_cycle_id in (select sc.care_cycle_id from scoped_cycles sc)
    group by atp.care_cycle_id
  ),
  cycle_appt_counts as materialized (
    select
      a.care_cycle_id,
      pg_catalog.count(*)::integer as scheduled_count
    from public.crm_appointments a
    where a.care_cycle_id in (select sc.care_cycle_id from scoped_cycles sc)
      and a.status = 'SCHEDULED'
    group by a.care_cycle_id
  ),
  scoped_conversations as materialized (
    select
      cv.conversation_id,
      ca.channel_kind,
      cv.has_phone,
      cv.waiting_agent_reply_since,
      cv.first_agent_reply_at,
      cv.created_at,
      c.queue_state
    from public.crm_conversations cv
    join public.crm_channel_accounts ca
      on ca.channel_account_id = cv.channel_account_id
    left join lateral (
      select c0.*
        from public.crm_care_cycles c0
       where c0.contact_id = cv.contact_id
         and (
           c0.queue_state in ('ASSIGNED', 'QUEUED')
           or c0.care_cycle_id = cv.care_cycle_id
         )
       order by (c0.queue_state in ('ASSIGNED', 'QUEUED')) desc,
                (c0.care_cycle_id = cv.care_cycle_id) desc,
                c0.created_at desc
       limit 1
    ) c on true
    where (cv.created_at at time zone 'Asia/Ho_Chi_Minh')::date between v_date_from and v_date_to
      and (
        v_channel is null
        or (case when ca.channel_kind = 'ZALO_OA' then 'ZALO_OA' else 'FACEBOOK' end) = v_channel
      )
      and (v_project_id is null or c.target_project_id = v_project_id)
      and (
        p_campaign_id is null
        or exists (
          select 1 from public.crm_lead_sources ls
           where ls.care_cycle_id = coalesce(c.care_cycle_id, cv.care_cycle_id)
             and ls.campaign_id = p_campaign_id
        )
      )
  )
  select
    (
      select pg_catalog.jsonb_build_object(
        'total_cycles', pg_catalog.count(*)::integer,
        'queued_count', pg_catalog.count(*) filter (where sc.queue_state = 'QUEUED')::integer,
        'assigned_count', pg_catalog.count(*) filter (where sc.queue_state = 'ASSIGNED')::integer,
        'contacting_count', pg_catalog.count(*) filter (where sc.stage = 'CONTACTING')::integer,
        'interview_scheduled_count', pg_catalog.count(*) filter (where sc.stage = 'INTERVIEW_SCHEDULED')::integer,
        'pending_intake_count', pg_catalog.count(*) filter (where sc.stage = 'PENDING_INTAKE')::integer,
        'waiting_intake_count', 0,
        'converted_count', pg_catalog.count(*) filter (where sc.stage = 'CONVERTED' or cc.care_cycle_id is not null)::integer,
        'closed_no_convert_count', pg_catalog.count(*) filter (where sc.stage = 'CLOSED_NO_CONVERT')::integer,
        'pending_reconcile_count', (
          select pg_catalog.count(*)::integer
            from public.crm_conversions cv
           where cv.status = 'PENDING_RECONCILE'
             and cv.care_cycle_id in (select x.care_cycle_id from scoped_cycles x)
        ),
        'conversion_rate_pct', case
          when pg_catalog.count(*) = 0 then 0
          else pg_catalog.round(
            (pg_catalog.count(*) filter (where sc.stage = 'CONVERTED' or cc.care_cycle_id is not null))::numeric * 100.0
            / pg_catalog.count(*)::numeric,
            2
          )
        end,
        'first_contacted_count', pg_catalog.count(*) filter (where sc.first_attempt_at is not null)::integer,
        'total_attempts_count', coalesce(pg_catalog.sum(coalesce(cac.attempt_count, 0)), 0)::integer,
        'scheduled_appointments_count', coalesce(pg_catalog.sum(coalesce(cap.scheduled_count, 0)), 0)::integer,
        'overdue_open_count', pg_catalog.count(*) filter (
          where sc.queue_state = 'ASSIGNED'
            and sc.next_action_due_at is not null
            and sc.next_action_due_at < v_now
        )::integer,
        'converted_new_lead_count', pg_catalog.count(*) filter (
          where (sc.stage = 'CONVERTED' or cc.care_cycle_id is not null)
            and sc.origin_channel in ('MANUAL', 'WEB_PORTAL', 'ZALO_OA', 'FACEBOOK', 'OTHER')
        )::integer,
        'converted_recare_off_count', pg_catalog.count(*) filter (
          where (sc.stage = 'CONVERTED' or cc.care_cycle_id is not null)
            and sc.origin_channel = 'OFFBOARDING'
        )::integer
      )
      from scoped_cycles sc
      left join confirmed_cycles cc on cc.care_cycle_id = sc.care_cycle_id
      left join cycle_attempt_counts cac on cac.care_cycle_id = sc.care_cycle_id
      left join cycle_appt_counts cap on cap.care_cycle_id = sc.care_cycle_id
    ),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'source_channel', ch.source_channel,
          'lead_source_count', ch.lead_source_count,
          'cycle_count', ch.cycle_count,
          'converted_count', ch.converted_count,
          'conversion_rate_pct', case
            when ch.cycle_count = 0 then 0
            else pg_catalog.round(ch.converted_count::numeric * 100.0 / ch.cycle_count::numeric, 2)
          end
        )
        order by ch.cycle_count desc, ch.source_channel asc
      )
      from (
        select
          ss.source_channel,
          pg_catalog.count(ss.lead_source_id)::integer as lead_source_count,
          pg_catalog.count(distinct ss.care_cycle_id)::integer as cycle_count,
          pg_catalog.count(distinct cc.care_cycle_id)::integer as converted_count
        from scoped_sources ss
        left join confirmed_cycles cc on cc.care_cycle_id = ss.care_cycle_id
        group by ss.source_channel
      ) ch
    ), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'campaign_id', cp.campaign_id,
          'campaign_code', cp.code,
          'campaign_name', cp.name,
          'lead_source_count', cp.lead_source_count,
          'cycle_count', cp.cycle_count,
          'converted_count', cp.converted_count,
          'conversion_rate_pct', case
            when cp.cycle_count = 0 then 0
            else pg_catalog.round(cp.converted_count::numeric * 100.0 / cp.cycle_count::numeric, 2)
          end
        )
        order by cp.cycle_count desc, cp.code asc
      )
      from (
        select
          cm.campaign_id,
          cm.code,
          cm.name,
          pg_catalog.count(ss.lead_source_id)::integer as lead_source_count,
          pg_catalog.count(distinct ss.care_cycle_id)::integer as cycle_count,
          pg_catalog.count(distinct cc.care_cycle_id)::integer as converted_count
        from scoped_sources ss
        join public.crm_campaigns cm on cm.campaign_id = ss.campaign_id
        left join confirmed_cycles cc on cc.care_cycle_id = ss.care_cycle_id
        group by cm.campaign_id, cm.code, cm.name
      ) cp
    ), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'app_user_id', st.staff_app_user_id,
          'display_name', st.display_name,
          'assigned_cycle_count', st.assigned_cycle_count,
          'meaningful_touched_count', st.meaningful_touched_count,
          'converted_count', st.converted_count,
          'conversion_rate_pct', case
            when st.assigned_cycle_count = 0 then 0
            else pg_catalog.round(st.converted_count::numeric * 100.0 / st.assigned_cycle_count::numeric, 2)
          end,
          'first_contacted_count', st.first_contacted_count,
          'total_attempts_count', st.total_attempts_count,
          'scheduled_appointments_count', st.scheduled_appointments_count,
          'overdue_open_count', st.overdue_open_count,
          'converted_new_lead_count', st.converted_new_lead_count,
          'converted_recare_off_count', st.converted_recare_off_count
        )
        order by st.converted_count desc, st.assigned_cycle_count desc, st.display_name asc
      )
      from (
        select
          coalesce(cc.marketing_owner_app_user_id, sc.assigned_app_user_id) as staff_app_user_id,
          public.crm__internal_resolve_user_display_name(u.app_user_id) as display_name,
          pg_catalog.count(distinct sc.care_cycle_id)::integer as assigned_cycle_count,
          pg_catalog.count(distinct sc.care_cycle_id) filter (where sc.last_meaningful_touch_at is not null)::integer as meaningful_touched_count,
          pg_catalog.count(distinct cc.care_cycle_id)::integer as converted_count,
          pg_catalog.count(distinct sc.care_cycle_id) filter (where sc.first_attempt_at is not null)::integer as first_contacted_count,
          coalesce(pg_catalog.sum(coalesce(cac.attempt_count, 0)), 0)::integer as total_attempts_count,
          coalesce(pg_catalog.sum(coalesce(cap.scheduled_count, 0)), 0)::integer as scheduled_appointments_count,
          pg_catalog.count(distinct sc.care_cycle_id) filter (
            where sc.queue_state = 'ASSIGNED'
              and sc.next_action_due_at is not null
              and sc.next_action_due_at < v_now
          )::integer as overdue_open_count,
          pg_catalog.count(distinct sc.care_cycle_id) filter (
            where (sc.stage = 'CONVERTED' or cc.care_cycle_id is not null)
              and sc.origin_channel in ('MANUAL', 'WEB_PORTAL', 'ZALO_OA', 'FACEBOOK', 'OTHER')
          )::integer as converted_new_lead_count,
          pg_catalog.count(distinct sc.care_cycle_id) filter (
            where (sc.stage = 'CONVERTED' or cc.care_cycle_id is not null)
              and sc.origin_channel = 'OFFBOARDING'
          )::integer as converted_recare_off_count
        from scoped_cycles sc
        left join confirmed_cycles cc on cc.care_cycle_id = sc.care_cycle_id
        left join cycle_attempt_counts cac on cac.care_cycle_id = sc.care_cycle_id
        left join cycle_appt_counts cap on cap.care_cycle_id = sc.care_cycle_id
        join public.direct_entry_app_users u
          on u.app_user_id = coalesce(cc.marketing_owner_app_user_id, sc.assigned_app_user_id)
        where coalesce(cc.marketing_owner_app_user_id, sc.assigned_app_user_id) is not null
        group by coalesce(cc.marketing_owner_app_user_id, sc.assigned_app_user_id), u.app_user_id
      ) st
    ), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'project_id', pr.project_id,
          'project_name', pr.display_name,
          'cycle_count', pr.cycle_count,
          'converted_count', pr.converted_count,
          'conversion_rate_pct', case
            when pr.cycle_count = 0 then 0
            else pg_catalog.round(pr.converted_count::numeric * 100.0 / pr.cycle_count::numeric, 2)
          end
        )
        order by pr.cycle_count desc, pr.project_id asc
      )
      from (
        select
          sc.target_project_id as project_id,
          coalesce(p.display_name, sc.target_project_id) as display_name,
          pg_catalog.count(distinct sc.care_cycle_id)::integer as cycle_count,
          pg_catalog.count(distinct cc.care_cycle_id)::integer as converted_count
        from scoped_cycles sc
        left join confirmed_cycles cc on cc.care_cycle_id = sc.care_cycle_id
        left join public.direct_entry_projects p on p.project_id = sc.target_project_id
        where sc.target_project_id is not null
        group by sc.target_project_id, p.display_name
      ) pr
    ), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'tag_id', tg.tag_id,
          'code', tg.code,
          'label', tg.label,
          'color_key', tg.color_key,
          'cycle_count', tg.cycle_count,
          'converted_count', tg.converted_count,
          'conversion_rate_pct', case
            when tg.cycle_count = 0 then 0
            else pg_catalog.round(tg.converted_count::numeric * 100.0 / tg.cycle_count::numeric, 2)
          end
        )
        order by tg.cycle_count desc, tg.sort_order asc, tg.code asc
      )
      from (
        select
          t.tag_id,
          t.code,
          t.label,
          t.color_key,
          t.sort_order,
          pg_catalog.count(distinct cct.care_cycle_id)::integer as cycle_count,
          pg_catalog.count(distinct sc.care_cycle_id) filter (
            where sc.stage = 'CONVERTED' or cc.care_cycle_id is not null
          )::integer as converted_count
        from public.crm_care_cycle_tags cct
        join public.crm_tags t on t.tag_id = cct.tag_id
        join scoped_cycles sc on sc.care_cycle_id = cct.care_cycle_id
        left join confirmed_cycles cc on cc.care_cycle_id = sc.care_cycle_id
        group by t.tag_id, t.code, t.label, t.color_key, t.sort_order
      ) tg
    ), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'channel_account_id', caa.channel_account_id,
          'external_account_id', caa.external_account_id,
          'channel_name', caa.channel_name,
          'branch_id', caa.branch_id,
          'branch_name', caa.branch_name,
          'lead_source_count', caa.lead_source_count,
          'cycle_count', caa.cycle_count,
          'converted_count', caa.converted_count,
          'conversion_rate_pct', case
            when caa.cycle_count = 0 then 0
            else pg_catalog.round(caa.converted_count::numeric * 100.0 / caa.cycle_count::numeric, 2)
          end
        )
        order by caa.cycle_count desc, caa.channel_name asc
      )
      from (
        select
          ss.channel_account_id,
          coalesce(ca.external_account_id, ss.external_account_id) as external_account_id,
          coalesce(ca.display_name, ss.external_account_name, ss.external_account_id) as channel_name,
          coalesce(ca.branch_id, ss.source_branch_id) as branch_id,
          br.display_name as branch_name,
          pg_catalog.count(ss.lead_source_id)::integer as lead_source_count,
          pg_catalog.count(distinct ss.care_cycle_id)::integer as cycle_count,
          pg_catalog.count(distinct cc.care_cycle_id)::integer as converted_count
        from scoped_sources ss
        left join public.crm_channel_accounts ca
          on ca.channel_account_id = ss.channel_account_id
        left join public.attendance_branches br
          on br.branch_id = coalesce(ca.branch_id, ss.source_branch_id)
        left join confirmed_cycles cc
          on cc.care_cycle_id = ss.care_cycle_id
        where ss.channel_account_id is not null or ss.external_account_id is not null
        group by
          ss.channel_account_id,
          coalesce(ca.external_account_id, ss.external_account_id),
          coalesce(ca.display_name, ss.external_account_name, ss.external_account_id),
          coalesce(ca.branch_id, ss.source_branch_id),
          br.display_name
      ) caa
    ), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'branch_id', brr.branch_id,
          'branch_code', brr.branch_code,
          'branch_name', brr.branch_name,
          'cycle_count', brr.cycle_count,
          'converted_count', brr.converted_count,
          'conversion_rate_pct', case
            when brr.cycle_count = 0 then 0
            else pg_catalog.round(brr.converted_count::numeric * 100.0 / brr.cycle_count::numeric, 2)
          end
        )
        order by brr.cycle_count desc, brr.branch_name asc
      )
      from (
        select
          sc.source_branch_id as branch_id,
          br.branch_code,
          coalesce(br.display_name, 'Chưa gắn chi nhánh') as branch_name,
          pg_catalog.count(distinct sc.care_cycle_id)::integer as cycle_count,
          pg_catalog.count(distinct cc.care_cycle_id)::integer as converted_count
        from scoped_cycles sc
        left join public.attendance_branches br on br.branch_id = sc.source_branch_id
        left join confirmed_cycles cc on cc.care_cycle_id = sc.care_cycle_id
        where sc.source_branch_id is not null
        group by sc.source_branch_id, br.branch_code, br.display_name
      ) brr
    ), '[]'::jsonb),
    (
      select pg_catalog.jsonb_build_object(
        'total_conversations', pg_catalog.count(*)::integer,
        'zalo_conversations', pg_catalog.count(*) filter (where sv.channel_kind = 'ZALO_OA')::integer,
        'facebook_conversations', pg_catalog.count(*) filter (where sv.channel_kind = 'FACEBOOK_PAGE')::integer,
        'phone_captured_count', pg_catalog.count(*) filter (where sv.has_phone = true)::integer,
        'sla_breached_open_count', pg_catalog.count(*) filter (
          where sv.waiting_agent_reply_since is not null
            and sv.waiting_agent_reply_since <= v_now - interval '10 minutes'
            and coalesce(sv.queue_state, 'OPEN') <> 'CLOSED'
        )::integer,
        'avg_first_response_seconds', pg_catalog.round(
          pg_catalog.avg(
            greatest(0, extract(epoch from (sv.first_agent_reply_at - sv.created_at)))
          ) filter (where sv.first_agent_reply_at is not null)
        )::integer
      )
      from scoped_conversations sv
    )
  into v_funnel, v_by_channel, v_by_campaign, v_by_staff, v_by_project, v_by_tag, v_by_channel_account, v_by_branch, v_omnichannel;

  return pg_catalog.jsonb_build_object(
    'date_from', v_date_from,
    'date_to', v_date_to,
    'funnel', v_funnel,
    'by_source_channel', v_by_channel,
    'by_campaign', v_by_campaign,
    'by_mkt_staff', v_by_staff,
    'by_project', v_by_project,
    'by_tag', v_by_tag,
    'by_channel_account', v_by_channel_account,
    'by_branch', v_by_branch,
    'omnichannel', v_omnichannel
  );
end;
$function$;

revoke all on function public.crm_get_analytics_summary_v1(
  uuid, uuid, date, date, text, uuid, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_get_analytics_summary_v1(
  uuid, uuid, date, date, text, uuid, text
) to service_role;

commit;

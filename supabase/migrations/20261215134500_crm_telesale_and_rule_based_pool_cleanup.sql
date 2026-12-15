-- =============================================================================
-- Migration #352: CRM Telesale Opt-In Role, Auto-Dispatch Channels &
-- Rule-Based Pool Cleanup (PA A)
-- (append-only forward migration; strict LF; zero PGRST203 overloads)
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Additive Schema Extensions
-- =============================================================================

alter table public.crm_agent_dispatch_weights
  add column if not exists is_telesale boolean not null default false;

alter table public.crm_policy_settings
  add column if not exists auto_assign_ads_lead_to_telesale boolean not null default true;

create index if not exists crm_agent_dispatch_weights_telesale_active_idx
  on public.crm_agent_dispatch_weights (app_user_id)
  where is_telesale = true
    and auto_dispatch_enabled = true
    and allocation_weight > 0;

-- =============================================================================
-- SECTION 2: CRM Access & Opt-In Telesale Picker
-- =============================================================================

-- 2.1 Active internal CRM operator check: includes any active internal user with is_telesale = true
create or replace function public.crm__internal_user_can_operate_leads(p_app_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select p_app_user_id is not null
     and exists (
       select 1
         from public.direct_entry_app_users u
        where u.app_user_id = p_app_user_id
          and u.enabled = true
     )
     and not public.direct_entry_authz__internal_is_external_account(p_app_user_id)
     and (
       public.crm__internal_is_full_admin(p_app_user_id)
       or exists (
         select 1
           from public.crm_agent_dispatch_weights w
          where w.app_user_id = p_app_user_id
            and w.is_telesale = true
       )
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
            and mr.started_at <= pg_catalog.clock_timestamp()
          where m.app_user_id = p_app_user_id
            and m.ended_at is null
            and m.started_at <= pg_catalog.clock_timestamp()
       )
     );
$function$;

revoke all on function public.crm__internal_user_can_operate_leads(uuid)
  from public, anon, authenticated, service_role;

-- 2.2 crm_resolve_actor_access: grant lead operation + additive is_telesale flag to active internal Telesale users
--     without granting any management/admin/dispute/BoD privileges.
create or replace function public.crm_resolve_actor_access(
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
  v_user public.direct_entry_app_users%rowtype;
  v_is_full_admin boolean := false;
  v_roles text[] := array[]::text[];
  v_actor_person_id uuid := null;
  v_has_admin boolean := false;
  v_has_manager boolean := false;
  v_has_agent boolean := false;
  v_has_bod boolean := false;
  v_has_dispute_resolver boolean := false;
  v_is_telesale boolean := false;
  v_can_manage boolean := false;
  v_can_resolve_disputes boolean := false;
  v_can_access boolean := false;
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

  if not v_user.enabled or public.direct_entry_authz__internal_is_external_account(p_app_user_id) then
    return pg_catalog.jsonb_build_object(
      'can_access', false,
      'is_full_admin', false,
      'roles', '[]'::jsonb,
      'can_operate_leads', false,
      'can_self_claim_queue', false,
      'can_manage_crm', false,
      'can_resolve_disputes', false,
      'can_admin_crm', false,
      'can_view_bod_analytics', false,
      'is_telesale', false,
      'actor_person_id', null
    );
  end if;

  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  v_is_full_admin := public.crm__internal_is_full_admin(p_app_user_id);

  select coalesce(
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
         and mr.ended_at is null
         and mr.started_at <= pg_catalog.clock_timestamp()
       where m.app_user_id = p_app_user_id
         and m.ended_at is null
         and m.started_at <= pg_catalog.clock_timestamp()
       order by mr.role_code asc
    ),
    array[]::text[]
  ) into v_roles;

  select exists (
    select 1
      from public.crm_agent_dispatch_weights w
     where w.app_user_id = p_app_user_id
       and w.is_telesale = true
  ) into v_is_telesale;

  v_actor_person_id := public.crm__internal_resolve_active_person_id(p_app_user_id);

  v_has_admin := v_is_full_admin or ('CRM_ADMIN' = any(v_roles));
  v_has_manager := ('CRM_MANAGER' = any(v_roles));
  v_has_agent := ('CRM_AGENT' = any(v_roles));
  v_has_bod := ('CRM_BOD_VIEWER' = any(v_roles));
  v_has_dispute_resolver := ('CRM_DISPUTE_RESOLVER' = any(v_roles));
  v_can_manage := v_has_admin or v_has_manager;
  v_can_resolve_disputes := v_can_manage or v_has_dispute_resolver;
  v_can_access := v_can_manage or v_has_agent or v_is_telesale or v_has_bod or v_has_dispute_resolver;

  return pg_catalog.jsonb_build_object(
    'can_access', v_can_access,
    'is_full_admin', v_is_full_admin,
    'roles', coalesce(pg_catalog.to_jsonb(v_roles), '[]'::jsonb),
    'can_operate_leads', (v_can_manage or v_has_agent or v_is_telesale),
    'can_self_claim_queue', v_can_manage,
    'can_manage_crm', v_can_manage,
    'can_resolve_disputes', v_can_resolve_disputes,
    'can_admin_crm', v_has_admin,
    'can_view_bod_analytics', (v_can_manage or v_has_bod),
    'is_telesale', v_is_telesale,
    'actor_person_id', v_actor_person_id
  );
end;
$function$;

revoke all on function public.crm_resolve_actor_access(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_resolve_actor_access(uuid, uuid)
  to service_role;

-- 2.3 crm_get_reference_catalogs_v1: include active internal Telesale operators in crm_assignees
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
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'ACCESS');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'project_id', p.project_id,
        'display_name', p.display_name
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
    'crm_assignees', v_assignees
  );
end;
$function$;

revoke all on function public.crm_get_reference_catalogs_v1(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_get_reference_catalogs_v1(uuid, uuid)
  to service_role;

-- 2.4 crm__internal_pick_weighted_agent:
--     When p_candidate_user_ids IS NULL (general pool / Ads / reclaim / Telesale dispatch):
--     STRICT opt-in Telesale ONLY (w.is_telesale = true AND w.auto_dispatch_enabled = true AND w.allocation_weight > 0).
--     When p_candidate_user_ids IS NOT NULL (explicit multi-PM tie-breaking): preserves existing behavior.
create or replace function public.crm__internal_pick_weighted_agent(
  p_exclude_app_user_id uuid default null,
  p_candidate_user_ids uuid[] default null,
  p_batch_assigned jsonb default '{}'::jsonb
)
returns uuid
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_cutoff_7d timestamptz := v_now - interval '7 days';
  v_batch jsonb := case
    when p_batch_assigned is not null and pg_catalog.jsonb_typeof(p_batch_assigned) = 'object'
      then p_batch_assigned
    else '{}'::jsonb
  end;
  v_picked uuid;
begin
  with eligible as materialized (
    select
      u.app_user_id,
      coalesce(w.allocation_weight, 1.00)::numeric as allocation_weight,
      coalesce(w.max_open_assigned, 2147483647)::integer as max_open_assigned,
      coalesce(
        case
          when pg_catalog.jsonb_typeof(v_batch->(u.app_user_id::text)) = 'number'
            then greatest((v_batch->>(u.app_user_id::text))::integer, 0)
          else 0
        end,
        0
      )::integer as batch_assigned,
      (
        select pg_catalog.count(*)::integer
          from public.crm_care_cycles c
         where c.queue_state = 'ASSIGNED'
           and c.assigned_app_user_id = u.app_user_id
      ) as open_assigned_count,
      (
        select pg_catalog.count(*)::integer
          from public.crm_care_cycles c
         where c.queue_state = 'ASSIGNED'
           and c.assigned_app_user_id = u.app_user_id
           and c.next_action_due_at is not null
           and c.next_action_due_at < v_now
      ) as overdue_open,
      (
        select pg_catalog.count(*)::integer
          from public.crm_care_cycles c
         where c.assigned_app_user_id = u.app_user_id
           and c.assigned_at >= v_cutoff_7d
      ) as assigned_last_7d
    from public.direct_entry_app_users u
    left join public.crm_agent_dispatch_weights w
      on w.app_user_id = u.app_user_id
   where u.enabled = true
     and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
     and public.crm__internal_user_can_operate_leads(u.app_user_id)
     and (
       (
         p_candidate_user_ids is null
         and coalesce(w.is_telesale, false) = true
         and coalesce(w.auto_dispatch_enabled, false) = true
         and coalesce(w.allocation_weight, 0) > 0
       )
       or (
         p_candidate_user_ids is not null
         and u.app_user_id = any(p_candidate_user_ids)
         and coalesce(w.auto_dispatch_enabled, true) = true
         and coalesce(w.allocation_weight, 1.00) > 0
       )
     )
  ),
  capped as materialized (
    select e.*
      from eligible e
     where (e.open_assigned_count + e.batch_assigned) < e.max_open_assigned
  ),
  filtered as (
    select c.*
      from capped c
     where p_exclude_app_user_id is null
        or c.app_user_id <> p_exclude_app_user_id
        or not exists (
          select 1 from capped o where o.app_user_id <> p_exclude_app_user_id
        )
  )
  select f.app_user_id
    into v_picked
    from filtered f
   order by (
     ((f.assigned_last_7d + f.batch_assigned)::numeric + 0.35 * f.overdue_open::numeric)
     / greatest(f.allocation_weight, 0.01)
     + (pg_catalog.random()::numeric * 0.08)
   ) asc,
   (f.open_assigned_count + f.batch_assigned) asc,
   f.app_user_id asc
   limit 1;

  return v_picked;
end;
$function$;

revoke all on function public.crm__internal_pick_weighted_agent(uuid, uuid[], jsonb)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 3: 4 Automatic Telesale Dispatch Flows
-- =============================================================================

-- 3.1 n8n / External Ads Lead Ingest -> auto-dispatch to Telesale when enabled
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
  v_campaign_id uuid := null;
  v_hash text;
  v_replayed jsonb;
  v_ingested jsonb;
  v_policy public.crm_policy_settings%rowtype;
  v_cycle public.crm_care_cycles%rowtype;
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
      'desired_project_id', v_project_id,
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

  if v_campaign_code is not null then
    select cm.campaign_id
      into v_campaign_id
      from public.crm_campaigns cm
     where cm.code = v_campaign_code;

    if v_campaign_id is null then
      v_raw := v_raw || pg_catalog.jsonb_build_object('unmatched_campaign_code', v_campaign_code);
    end if;
  end if;

  v_ingested := public.crm__internal_ingest_lead(
    p_source_channel => v_channel,
    p_idempotency_source_key => 'ext:' || v_channel || ':' || v_idem,
    p_full_name => v_name,
    p_phone => v_phone,
    p_campaign_id => v_campaign_id,
    p_desired_project_id => v_project_id,
    p_desired_industrial_park_id => p_desired_industrial_park_id,
    p_desired_province_id => p_desired_province_id,
    p_area_text => v_area,
    p_demand_note => v_note,
    p_birth_year => p_birth_year,
    p_gender => v_gender,
    p_external_ref => v_ext_ref,
    p_raw_context => v_raw
  );

  if (v_ingested->>'dedup_outcome') in ('NEW_CONTACT_AND_CYCLE', 'REUSED_CONTACT_NEW_CYCLE', 'REQUEUED_EXPIRED_ASSIGNED_CYCLE')
     and (v_ingested->>'queue_state') = 'QUEUED'
     and v_channel in ('ZALO_OA', 'FACEBOOK', 'OTHER') then
    select p.*
      into v_policy
      from public.crm_policy_settings p
     where p.policy_key = 'DEFAULT';

    if coalesce(v_policy.auto_assign_ads_lead_to_telesale, false) then
      select c.*
        into v_cycle
        from public.crm_care_cycles c
       where c.care_cycle_id = (v_ingested->>'care_cycle_id')::uuid
       for update;

      if found and v_cycle.queue_state = 'QUEUED' and not coalesce(v_cycle.archived_to_stop_care, false) then
        v_telesale_id := public.crm__internal_pick_weighted_agent(
          v_cycle.previous_assigned_app_user_id, null, '{}'::jsonb
        );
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
            'ADS_AUTO_DISPATCH_TELESALE',
            pg_catalog.jsonb_strip_nulls(
              pg_catalog.jsonb_build_object(
                'source_channel', v_channel,
                'campaign_code', v_campaign_code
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

  return public.crm__internal_idem_save(v_scope, v_op, v_idem, v_hash, v_ingested);
end;
$function$;

revoke all on function public.crm_ingest_external_lead_v1(
  text, text, text, text, text, text, uuid, uuid, text, text, integer, text, text, jsonb
) from public, anon, authenticated, service_role;
grant execute on function public.crm_ingest_external_lead_v1(
  text, text, text, text, text, text, uuid, uuid, text, text, integer, text, text, jsonb
) to service_role;

-- 3.2 Zalo OA / Facebook Page Webhook Ingest (baseline 20261214100000 SEC-12 hardened):
--     Auto-dispatch inbound unassigned customer conversations/cycles to active Telesale team
--     when auto_assign_ads_lead_to_telesale = true; returns additive assigned_app_user_id.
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
  v_explicit_phone text := null;
  v_freetext_phone text := null;
  v_extracted_phone text := null;
  v_phone_from_freetext boolean := false;
  v_freetext_phone_isolated boolean := false;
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
  v_policy public.crm_policy_settings%rowtype;
  v_telesale_id uuid := null;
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
    v_explicit_phone := public.crm__internal_normalize_phone(p_explicit_phone);
    if v_explicit_phone is null and v_sender_kind = 'INBOUND_CUSTOMER' then
      v_freetext_phone := public.crm__internal_extract_first_vn_phone(v_body_text);
    end if;
    v_extracted_phone := coalesce(v_explicit_phone, v_freetext_phone);
    v_phone_from_freetext := (v_explicit_phone is null and v_freetext_phone is not null);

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
          if v_extracted_phone is not null then
            v_phone_from_freetext := false;
          end if;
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

    -- SEC-12: Unverified free-text phone MUST NOT auto-supersede/hijack a contact
    -- that already has a different external_user_id conversation or an active ASSIGNED cycle.
    if v_phone_from_freetext
       and v_phone_contact_id is not null
       and (v_conv.conversation_id is null or v_conv.contact_id <> v_phone_contact_id) then
      if exists (
        select 1
          from public.crm_conversations cv_other
         where cv_other.contact_id = v_phone_contact_id
           and (
             cv_other.external_user_id is distinct from v_ext_user_id
             or cv_other.channel_account_id is distinct from v_account.channel_account_id
           )
      ) or exists (
        select 1
          from public.crm_care_cycles cy_act
         where cy_act.contact_id = v_phone_contact_id
           and cy_act.queue_state = 'ASSIGNED'
           and not coalesce(cy_act.archived_to_stop_care, false)
      ) then
        v_freetext_phone_isolated := true;
        v_phone_contact_id := null;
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
      perform 1
        from public.crm_contacts ct
       where ct.contact_id in (v_old_contact_id, v_target_contact_id)
       order by ct.contact_id asc
       for update;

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

  -- Attach extracted phone to final contact only when NOT isolated for human review
  if v_extracted_phone is not null and not v_freetext_phone_isolated then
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

  if v_sender_kind = 'INBOUND_CUSTOMER' then
    select p.*
      into v_policy
      from public.crm_policy_settings p
     where p.policy_key = 'DEFAULT';
  end if;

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

      if v_final_cycle.queue_state = 'QUEUED'
         and not coalesce(v_final_cycle.archived_to_stop_care, false)
         and not v_freetext_phone_isolated
         and coalesce(v_policy.auto_assign_ads_lead_to_telesale, false) then
        v_telesale_id := public.crm__internal_pick_weighted_agent(
          v_final_cycle.previous_assigned_app_user_id, null, '{}'::jsonb
        );
        if v_telesale_id is not null then
          update public.crm_care_cycles c
             set queue_state = 'ASSIGNED',
                 assigned_app_user_id = v_telesale_id,
                 assigned_person_id = public.crm__internal_resolve_active_person_id(v_telesale_id),
                 assigned_at = v_now,
                 assignment_origin = 'WEIGHTED_AUTO_DISPATCH',
                 priority_reclaim_due_at = null,
                 version = c.version + 1
           where c.care_cycle_id = v_final_cycle.care_cycle_id
           returning * into v_final_cycle;

          insert into public.crm_assignment_events (
            care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
            actor_app_user_id, reason, metadata, created_at
          ) values (
            v_final_cycle.care_cycle_id,
            'WEIGHTED_AUTO_ASSIGN',
            null,
            v_telesale_id,
            null,
            'ADS_AUTO_DISPATCH_TELESALE',
            pg_catalog.jsonb_build_object(
              'source_channel', v_source_channel,
              'channel_kind', v_channel_kind,
              'channel_account_id', v_account.channel_account_id
            ),
            v_now
          );
        end if;
      end if;
    end if;
  elsif v_sender_kind = 'INBOUND_CUSTOMER' then
    if not v_freetext_phone_isolated and coalesce(v_policy.auto_assign_ads_lead_to_telesale, false) then
      v_telesale_id := public.crm__internal_pick_weighted_agent(null, null, '{}'::jsonb);
    end if;

    if v_has_phone or v_telesale_id is not null then
      insert into public.crm_care_cycles (
        contact_id, queue_state, stage,
        assigned_app_user_id, assigned_person_id, assigned_at,
        assignment_origin, priority_reclaim_due_at,
        acquisition_source_channel, latest_source_channel, latest_source_at,
        target_project_id, target_industrial_park_id,
        has_new_inbound_touch, reapplied_after_dnc,
        created_at, updated_at
      ) values (
        v_final_contact.contact_id,
        case when v_telesale_id is not null then 'ASSIGNED' else 'QUEUED' end,
        'NEW',
        v_telesale_id,
        case when v_telesale_id is not null then public.crm__internal_resolve_active_person_id(v_telesale_id) else null end,
        case when v_telesale_id is not null then v_event_at else null end,
        case when v_telesale_id is not null then 'WEIGHTED_AUTO_DISPATCH' else null end,
        null,
        v_source_channel, v_source_channel, v_event_at,
        v_final_contact.desired_project_id, v_final_contact.desired_industrial_park_id,
        true, v_final_contact.do_not_contact,
        v_event_at, v_event_at
      ) returning * into v_final_cycle;

      if v_telesale_id is not null then
        insert into public.crm_assignment_events (
          care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
          actor_app_user_id, reason, metadata, created_at
        ) values (
          v_final_cycle.care_cycle_id,
          'WEIGHTED_AUTO_ASSIGN',
          null,
          v_telesale_id,
          null,
          'ADS_AUTO_DISPATCH_TELESALE',
          pg_catalog.jsonb_build_object(
            'source_channel', v_source_channel,
            'channel_kind', v_channel_kind,
            'channel_account_id', v_account.channel_account_id
          ),
          v_now
        );
      end if;
    end if;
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
      or v_freetext_phone_isolated
    );
  else
    v_new_turns := coalesce(v_conv.inbound_turn_count, 0);
    v_trigger_attention := v_freetext_phone_isolated;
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
    'assigned_app_user_id', case when v_final_cycle.queue_state = 'ASSIGNED' then v_final_cycle.assigned_app_user_id else null end,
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

-- 3.3 Offboarding Trigger (baseline #351):
--     Preserves Priority #1 for original HRP recruiter (X1) and nearest project PM (X3 with daily_cap).
--     When priority assignment is unavailable (no recruiter, 0 PM, PM cap reached) AND lead has active phone
--     AND auto_weighted_dispatch_enabled = true: falls through to Telesale team (including VENDOR!).
--     If no active Telesale exists, stays QUEUED cleanly in Kho Lead chung.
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
  --   * Fallback (with phone & auto_weighted_dispatch_enabled = true) -> opt-in Telesale team
  --   * No phone / no Telesale -> Kho Lead chung (QUEUED)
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
      if v_origin_kind = 'VENDOR' and v_priority_user_id is not null and v_cycle.queue_state = 'ASSIGNED' then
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
      elsif v_origin_kind <> 'VENDOR' and v_priority_user_id is not null and v_cycle.queue_state = 'ASSIGNED' then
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
        -- Overflow / no recruiter / no PM / PM cap reached (including VENDOR) -> opt-in Telesale team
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

-- 3.4 crm_assign_or_claim_cycles_v3 (baseline #351):
--     Allow expired X1, X2, AND X3 (including VENDOR) and released cycles with active phone
--     to flow automatically into opt-in Telesale team when auto_weighted_dispatch_enabled = true.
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
    -- RECLAIM_EXPIRED (X1, X2, AND X3 including VENDOR -> opt-in Telesale when has active phone)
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

-- 3.5 crm_reclaim_expired_priority_cycles_internal_v1 (baseline #351):
--     Include X1, X2, AND X3 (including VENDOR) when cycling expired leads with active phone to Telesale team.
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
-- SECTION 4: Telesale Team & Dispatch Weights Management + Policy Read/Update v3
--            (Preserves crm_upsert_dispatch_weight_v1, crm_update_policy_settings_v1 & v2 untouched)
-- =============================================================================

-- 4.1 crm_list_dispatch_weights_v1:
--     Lists all active internal users (with is_telesale & has_base_crm_role flags, 0 PII).
--     Grants can_manage_telesale & can_edit_weights to Full Admin, CRM_ADMIN, and CRM_MANAGER;
--     keeps can_edit_weights = true (can_manage_telesale = false) for CRM_BOD_VIEWER.
create or replace function public.crm_list_dispatch_weights_v1(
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
  v_is_full_admin boolean;
  v_roles text[];
  v_can_view boolean;
  v_can_manage_telesale boolean;
  v_can_edit_weights boolean;
  v_auto_dispatch boolean := false;
  v_auto_assign_ads boolean := true;
  v_active_telesale_count integer := 0;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_cutoff_7d timestamptz := v_now - interval '7 days';
  v_items jsonb := '[]'::jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'ACCESS');
  v_is_full_admin := coalesce((v_access->>'is_full_admin')::boolean, false);
  v_roles := coalesce(
    array(
      select pg_catalog.jsonb_array_elements_text(coalesce(v_access->'roles', '[]'::jsonb))
    ),
    array[]::text[]
  );

  v_can_view := coalesce((v_access->>'can_view_bod_analytics')::boolean, false)
             or coalesce((v_access->>'can_manage_crm')::boolean, false)
             or coalesce((v_access->>'can_admin_crm')::boolean, false);
  if not v_can_view then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  v_can_manage_telesale := v_is_full_admin
                        or ('CRM_ADMIN' = any(v_roles))
                        or ('CRM_MANAGER' = any(v_roles));
  v_can_edit_weights := v_can_manage_telesale
                     or ('CRM_BOD_VIEWER' = any(v_roles));

  select coalesce(p.auto_weighted_dispatch_enabled, false),
         coalesce(p.auto_assign_ads_lead_to_telesale, true)
    into v_auto_dispatch, v_auto_assign_ads
    from public.crm_policy_settings p
   where p.policy_key = 'DEFAULT';

  select pg_catalog.count(*)::integer
    into v_active_telesale_count
    from public.direct_entry_app_users u
    join public.crm_agent_dispatch_weights w
      on w.app_user_id = u.app_user_id
   where u.enabled = true
     and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
     and w.is_telesale = true
     and w.auto_dispatch_enabled = true
     and w.allocation_weight > 0;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'app_user_id', r.app_user_id,
        'employee_code', r.employee_code,
        'display_name', r.display_name,
        'department_name', r.department_name,
        'is_telesale', r.is_telesale,
        'has_base_crm_role', r.has_base_crm_role,
        'allocation_weight', r.allocation_weight,
        'auto_dispatch_enabled', r.auto_dispatch_enabled,
        'max_open_assigned', r.max_open_assigned,
        'weight_source', r.weight_source,
        'note', r.note,
        'version', r.version,
        'open_assigned_count', r.open_assigned_count,
        'overdue_open_count', r.overdue_open_count,
        'assigned_last_7d_count', r.assigned_last_7d_count,
        'converted_last_7d_count', r.converted_last_7d_count
      )
      order by r.is_telesale desc, r.display_name asc, r.app_user_id asc
    ),
    '[]'::jsonb
  )
    into v_items
    from (
      select
        u.app_user_id,
        op.employee_code,
        public.crm__internal_resolve_user_display_name(u.app_user_id) as display_name,
        coalesce(
          (
            select d.name
              from public.organization_person_department_memberships opdm
              join public.organization_departments d
                on d.department_id = opdm.department_id
               and d.is_active = true
             where opdm.person_id = op.person_id
               and opdm.ended_at is null
               and opdm.started_at <= v_now
             order by opdm.started_at desc, opdm.membership_id desc
             limit 1
          ),
          (
            select d.name
              from public.authz_user_group_members m
              join public.authz_user_groups g
                on g.group_id = m.group_id
               and g.active = true
               and g.team_id is null
               and g.is_system_admin = false
              join public.organization_departments d
                on d.department_id = g.department_id
               and d.is_active = true
             where m.app_user_id = u.app_user_id
               and m.ended_at is null
               and m.started_at <= v_now
             order by d.name asc
             limit 1
          )
        ) as department_name,
        coalesce(w.is_telesale, false) as is_telesale,
        (
          public.crm__internal_is_full_admin(u.app_user_id)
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
        ) as has_base_crm_role,
        coalesce(w.allocation_weight, 1.00) as allocation_weight,
        coalesce(w.auto_dispatch_enabled, true) as auto_dispatch_enabled,
        w.max_open_assigned,
        coalesce(w.weight_source, 'MANUAL_BOD') as weight_source,
        w.note,
        coalesce(w.version, 0) as version,
        (
          select pg_catalog.count(*)::integer
            from public.crm_care_cycles c
           where c.queue_state = 'ASSIGNED'
             and c.assigned_app_user_id = u.app_user_id
        ) as open_assigned_count,
        (
          select pg_catalog.count(*)::integer
            from public.crm_care_cycles c
           where c.queue_state = 'ASSIGNED'
             and c.assigned_app_user_id = u.app_user_id
             and c.next_action_due_at is not null
             and c.next_action_due_at < v_now
        ) as overdue_open_count,
        (
          select pg_catalog.count(*)::integer
            from public.crm_care_cycles c
           where c.assigned_app_user_id = u.app_user_id
             and c.assigned_at >= v_cutoff_7d
        ) as assigned_last_7d_count,
        (
          select pg_catalog.count(*)::integer
            from public.crm_conversions cv
           where cv.marketing_owner_app_user_id = u.app_user_id
             and cv.status = 'CONFIRMED'
             and cv.confirmed_at >= v_cutoff_7d
        ) as converted_last_7d_count
      from public.direct_entry_app_users u
      left join public.crm_agent_dispatch_weights w
        on w.app_user_id = u.app_user_id
      left join public.organization_persons op
        on op.person_id = public.crm__internal_resolve_active_person_id(u.app_user_id)
     where u.enabled = true
       and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
    ) r;

  return pg_catalog.jsonb_build_object(
    'items', v_items,
    'can_edit_weights', v_can_edit_weights,
    'can_manage_telesale', v_can_manage_telesale,
    'auto_weighted_dispatch_enabled', v_auto_dispatch,
    'auto_assign_ads_lead_to_telesale', v_auto_assign_ads,
    'active_telesale_count', v_active_telesale_count
  );
end;
$function$;

revoke all on function public.crm_list_dispatch_weights_v1(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_list_dispatch_weights_v1(uuid, uuid)
  to service_role;

-- 4.2 NEW crm_upsert_dispatch_weight_v2 (10 args; preserves v1 untouched, 0 PGRST203 overload)
--     Allows Full Admin, CRM_ADMIN, and CRM_MANAGER to toggle is_telesale & weights on any active internal user.
--     Allows CRM_BOD_VIEWER to edit weights on CRM-operable/Telesale users ONLY; rejects any is_telesale toggle with PT403.
create or replace function public.crm_upsert_dispatch_weight_v2(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_target_app_user_id uuid,
  p_allocation_weight numeric,
  p_auto_dispatch_enabled boolean default true,
  p_max_open_assigned integer default null,
  p_note text default null,
  p_expected_version integer default null,
  p_idempotency_key text default null,
  p_is_telesale boolean default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_is_full_admin boolean;
  v_roles text[];
  v_can_manage_telesale boolean;
  v_can_edit_weights boolean;
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'UPSERT_DISPATCH_WEIGHT';
  v_weight numeric(5,2);
  v_enabled boolean := p_auto_dispatch_enabled;
  v_note text := nullif(pg_catalog.btrim(p_note), '');
  v_hash text;
  v_replayed jsonb;
  v_existing public.crm_agent_dispatch_weights%rowtype;
  v_saved public.crm_agent_dispatch_weights%rowtype;
  v_current_is_telesale boolean := false;
  v_next_is_telesale boolean := false;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'ACCESS');
  v_is_full_admin := coalesce((v_access->>'is_full_admin')::boolean, false);
  v_roles := coalesce(
    array(
      select pg_catalog.jsonb_array_elements_text(coalesce(v_access->'roles', '[]'::jsonb))
    ),
    array[]::text[]
  );

  v_can_manage_telesale := v_is_full_admin
                        or ('CRM_ADMIN' = any(v_roles))
                        or ('CRM_MANAGER' = any(v_roles));
  v_can_edit_weights := v_can_manage_telesale
                     or ('CRM_BOD_VIEWER' = any(v_roles));

  if not v_can_edit_weights then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  if p_target_app_user_id is null
     or p_allocation_weight is null
     or p_allocation_weight < 0
     or p_allocation_weight > 10.00
     or v_enabled is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_weight := pg_catalog.round(p_allocation_weight, 2);
  if v_weight < 0 or v_weight > 10.00 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if p_max_open_assigned is not null and p_max_open_assigned not between 1 and 5000 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_note is not null and (pg_catalog.char_length(v_note) > 300 or v_note ~ '[\x00-\x1F\x7F]') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_expected_version is not null and p_expected_version < 0 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  -- Strictly require active internal employee (never Partner/Worker or disabled accounts)
  if not exists (
    select 1
      from public.direct_entry_app_users u
     where u.app_user_id = p_target_app_user_id
       and u.enabled = true
  ) or public.direct_entry_authz__internal_is_external_account(p_target_app_user_id) then
    raise exception 'CRM_TARGET_USER_INVALID' using errcode = 'PT400';
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'target_app_user_id', p_target_app_user_id,
      'allocation_weight', v_weight,
      'auto_dispatch_enabled', v_enabled,
      'max_open_assigned', p_max_open_assigned,
      'note', v_note,
      'expected_version', p_expected_version,
      'is_telesale', p_is_telesale
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    public.crm__internal_lock_key('dispatch_weight:' || p_target_app_user_id::text)
  );

  select w.*
    into v_existing
    from public.crm_agent_dispatch_weights w
   where w.app_user_id = p_target_app_user_id
   for update;

  v_current_is_telesale := coalesce(v_existing.is_telesale, false);
  v_next_is_telesale := coalesce(p_is_telesale, v_current_is_telesale);

  -- CRM_BOD_VIEWER cannot toggle is_telesale or onboard non-CRM employees
  if not v_can_manage_telesale then
    if p_is_telesale is not null and p_is_telesale is distinct from v_current_is_telesale then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
    if not public.crm__internal_user_can_operate_leads(p_target_app_user_id) then
      raise exception 'CRM_TARGET_USER_INVALID' using errcode = 'PT400';
    end if;
  end if;

  if v_existing.app_user_id is null then
    if p_expected_version is not null and p_expected_version <> 0 then
      raise exception 'VERSION_CONFLICT'
        using errcode = 'PT409',
              detail = pg_catalog.jsonb_build_object('current_version', 0)::text;
    end if;

    insert into public.crm_agent_dispatch_weights (
      app_user_id, allocation_weight, auto_dispatch_enabled,
      max_open_assigned, weight_source, note, is_telesale, updated_by_app_user_id
    ) values (
      p_target_app_user_id, v_weight, v_enabled,
      p_max_open_assigned, 'MANUAL_BOD', v_note, v_next_is_telesale, p_app_user_id
    ) returning * into v_saved;
  else
    if p_expected_version is not null and v_existing.version <> p_expected_version then
      raise exception 'VERSION_CONFLICT'
        using errcode = 'PT409',
              detail = pg_catalog.jsonb_build_object('current_version', v_existing.version)::text;
    end if;

    update public.crm_agent_dispatch_weights w
       set allocation_weight = v_weight,
           auto_dispatch_enabled = v_enabled,
           max_open_assigned = p_max_open_assigned,
           weight_source = 'MANUAL_BOD',
           note = v_note,
           is_telesale = v_next_is_telesale,
           updated_by_app_user_id = p_app_user_id,
           version = w.version + 1
     where w.app_user_id = p_target_app_user_id
     returning * into v_saved;
  end if;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'weight', pg_catalog.jsonb_build_object(
        'app_user_id', v_saved.app_user_id,
        'is_telesale', v_saved.is_telesale,
        'allocation_weight', v_saved.allocation_weight,
        'auto_dispatch_enabled', v_saved.auto_dispatch_enabled,
        'max_open_assigned', v_saved.max_open_assigned,
        'weight_source', v_saved.weight_source,
        'note', v_saved.note,
        'updated_by_app_user_id', v_saved.updated_by_app_user_id,
        'version', v_saved.version,
        'created_at', public.crm__internal_iso_utc(v_saved.created_at),
        'updated_at', public.crm__internal_iso_utc(v_saved.updated_at)
      )
    )
  );
end;
$function$;

revoke all on function public.crm_upsert_dispatch_weight_v2(
  uuid, uuid, uuid, numeric, boolean, integer, text, integer, text, boolean
) from public, anon, authenticated, service_role;
grant execute on function public.crm_upsert_dispatch_weight_v2(
  uuid, uuid, uuid, numeric, boolean, integer, text, integer, text, boolean
) to service_role;

-- 4.3 crm_get_policy_and_presets_v1: include additive auto_assign_ads_lead_to_telesale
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
      'auto_assign_ads_lead_to_telesale', v_policy.auto_assign_ads_lead_to_telesale,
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

-- 4.4 NEW crm_update_policy_settings_v3 (22 args; preserves v1 & v2 untouched, 0 PGRST203 overload)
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
  p_recruiter_offboarding_priority_days integer default 7,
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
-- SECTION 5: One-Click Standard Rule Pool Cleanup (PA A)
--            Dry-run full preview (0 DB writes) + Batched idempotent execution
-- =============================================================================

create or replace function public.crm_cleanup_pool_by_standard_rules_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_dry_run boolean default true,
  p_dispatch_residual_to_telesale boolean default true,
  p_archive_no_phone boolean default true,
  p_batch_limit integer default 500,
  p_idempotency_key text default null,
  p_pool_bucket text default 'ALL',
  p_source_channel text default null,
  p_offboarding_origin_kind text default null,
  p_project_id text default null,
  p_industrial_park_id uuid default null,
  p_min_off_days integer default null,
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
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'CLEANUP_POOL_STANDARD';
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_auth_date date := public.direct_entry_authorization_date();
  v_pool_bucket text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_pool_bucket, 'ALL')));
  v_source_channel text := nullif(pg_catalog.upper(pg_catalog.btrim(p_source_channel)), '');
  v_offboarding_origin_kind text := nullif(pg_catalog.upper(pg_catalog.btrim(p_offboarding_origin_kind)), '');
  v_project_id text := nullif(pg_catalog.btrim(p_project_id), '');
  v_search_folded text := nullif(public.crm__internal_fold_vietnamese(p_search), '');
  v_search_digits text := nullif(pg_catalog.regexp_replace(coalesce(p_search, ''), '[^0-9]+', '', 'g'), '');
  v_policy public.crm_policy_settings%rowtype;
  v_active_telesale_count integer := 0;
  v_hash text;
  v_replayed jsonb;
  v_cycle public.crm_care_cycles%rowtype;
  v_has_phone boolean;
  v_recruiter_id uuid;
  v_proj_id text;
  v_target_user_id uuid;
  v_route_kind text;
  v_pm_batch_map jsonb := '{}'::jsonb;
  v_telesale_batch_map jsonb := '{}'::jsonb;

  v_total_matching integer := 0;
  v_to_original_recruiter_count integer := 0;
  v_to_vendor_pm_count integer := 0;
  v_to_web_pm_count integer := 0;
  v_to_telesale_count integer := 0;
  v_archive_no_phone_count integer := 0;
  v_skipped_no_phone_count integer := 0;
  v_remaining_queued_count integer := 0;
  v_remaining_actionable_count integer := 0;
  v_processed_count integer := 0;

  v_plan_cycle_ids uuid[] := array[]::uuid[];
  v_plan_route_kinds text[] := array[]::text[];
  v_plan_user_ids uuid[] := array[]::uuid[];
  v_plan_project_ids text[] := array[]::text[];
  v_plan_recruiter_ids uuid[] := array[]::uuid[];
  v_idx integer;
  v_plan_cycle_id uuid;
  v_plan_route text;
  v_plan_user_id uuid;
  v_plan_project_id text;
  v_plan_recruiter_id uuid;
  v_reclaim_due_at timestamptz;
  v_result jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  if not coalesce((v_access->>'can_manage_crm')::boolean, false) then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  if p_dry_run is null
     or p_dispatch_residual_to_telesale is null
     or p_archive_no_phone is null
     or p_batch_limit is null
     or p_batch_limit not between 1 and 1000 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_pool_bucket not in ('ALL', 'GENERAL', 'VENDOR_OFFBOARDING') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_source_channel is not null
     and v_source_channel not in ('MANUAL', 'WEB_PORTAL', 'ZALO_OA', 'FACEBOOK', 'OFFBOARDING', 'OTHER') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_offboarding_origin_kind is not null
     and v_offboarding_origin_kind not in ('HRP_DIRECT', 'HRP_CTV', 'VENDOR') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_min_off_days is not null and p_min_off_days not between 0 and 3650 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if not p_dry_run then
    v_hash := public.crm__internal_hash_json(
      pg_catalog.jsonb_build_object(
        'dry_run', false,
        'dispatch_residual_to_telesale', p_dispatch_residual_to_telesale,
        'archive_no_phone', p_archive_no_phone,
        'batch_limit', p_batch_limit,
        'pool_bucket', v_pool_bucket,
        'source_channel', v_source_channel,
        'offboarding_origin_kind', v_offboarding_origin_kind,
        'project_id', v_project_id,
        'industrial_park_id', p_industrial_park_id,
        'min_off_days', p_min_off_days,
        'search', v_search_folded
      )
    );

    v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
    if v_replayed is not null then
      return v_replayed;
    end if;
  end if;

  select p.*
    into v_policy
    from public.crm_policy_settings p
   where p.policy_key = 'DEFAULT';

  select pg_catalog.count(*)::integer
    into v_active_telesale_count
    from public.direct_entry_app_users u
    join public.crm_agent_dispatch_weights w
      on w.app_user_id = u.app_user_id
   where u.enabled = true
     and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
     and w.is_telesale = true
     and w.auto_dispatch_enabled = true
     and w.allocation_weight > 0;

  if p_dry_run then
    -- Dry-run: scan ALL matching QUEUED rows with 0 DB writes and exact in-memory capacity tracking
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
    loop
      v_total_matching := v_total_matching + 1;
      v_route_kind := null;
      v_target_user_id := null;
      v_recruiter_id := null;
      v_proj_id := null;

      select exists (
        select 1
          from public.crm_contact_phones cp
         where cp.contact_id = v_cycle.contact_id
           and cp.active = true
      ) into v_has_phone;

      if not v_has_phone then
        if p_archive_no_phone then
          v_archive_no_phone_count := v_archive_no_phone_count + 1;
        else
          v_skipped_no_phone_count := v_skipped_no_phone_count + 1;
          v_remaining_queued_count := v_remaining_queued_count + 1;
        end if;
        continue;
      end if;

      if v_cycle.offboarding_origin_kind in ('HRP_DIRECT', 'HRP_CTV')
         and v_cycle.reclaimed_to_pool_count = 0 then
        select e.recruiter_id
          into v_recruiter_id
          from public.crm_lead_sources ls
          join public.direct_entries e
            on e.entry_id = ls.offboarding_entry_id
         where ls.care_cycle_id = v_cycle.care_cycle_id
           and ls.offboarding_entry_id is not null
         order by ls.captured_at desc, ls.lead_source_id desc
         limit 1;

        if v_recruiter_id is not null then
          v_target_user_id := public.crm__internal_resolve_offboarding_priority_recruiter(v_recruiter_id);
        end if;

        if v_target_user_id is not null then
          v_route_kind := 'ORIGINAL_RECRUITER';
          v_to_original_recruiter_count := v_to_original_recruiter_count + 1;
        end if;
      elsif v_cycle.offboarding_origin_kind = 'VENDOR'
         and v_cycle.reclaimed_to_pool_count = 0 then
        v_proj_id := coalesce(v_cycle.offboarding_last_project_id, v_cycle.target_project_id);
        v_target_user_id := public.crm__internal_resolve_vendor_offboarding_priority_pm(
          v_proj_id, null, v_pm_batch_map
        );
        if v_target_user_id is not null then
          v_pm_batch_map := v_pm_batch_map || pg_catalog.jsonb_build_object(
            v_target_user_id::text,
            coalesce((v_pm_batch_map->>(v_target_user_id::text))::integer, 0) + 1
          );
          v_route_kind := 'VENDOR_PM';
          v_to_vendor_pm_count := v_to_vendor_pm_count + 1;
        end if;
      elsif v_cycle.offboarding_origin_kind is null
         and coalesce(v_cycle.acquisition_source_channel, v_cycle.latest_source_channel) = 'WEB_PORTAL'
         and v_cycle.reclaimed_to_pool_count = 0
         and v_cycle.target_project_id is not null then
        v_target_user_id := public.crm__internal_resolve_web_lead_priority_pm(
          v_cycle.target_project_id, null
        );
        if v_target_user_id is not null then
          v_route_kind := 'WEB_PM';
          v_to_web_pm_count := v_to_web_pm_count + 1;
        end if;
      end if;

      if v_route_kind is null then
        if p_dispatch_residual_to_telesale then
          v_target_user_id := public.crm__internal_pick_weighted_agent(
            v_cycle.previous_assigned_app_user_id, null, v_telesale_batch_map
          );
          if v_target_user_id is not null
             and (v_cycle.previous_assigned_app_user_id is null
                  or v_target_user_id is distinct from v_cycle.previous_assigned_app_user_id) then
            v_telesale_batch_map := v_telesale_batch_map || pg_catalog.jsonb_build_object(
              v_target_user_id::text,
              coalesce((v_telesale_batch_map->>(v_target_user_id::text))::integer, 0) + 1
            );
            v_to_telesale_count := v_to_telesale_count + 1;
          else
            v_remaining_queued_count := v_remaining_queued_count + 1;
          end if;
        else
          v_remaining_queued_count := v_remaining_queued_count + 1;
        end if;
      end if;
    end loop;

    return pg_catalog.jsonb_build_object(
      'dry_run', true,
      'total_matching', v_total_matching,
      'processed_count', 0,
      'to_original_recruiter_count', v_to_original_recruiter_count,
      'to_vendor_pm_count', v_to_vendor_pm_count,
      'to_web_pm_count', v_to_web_pm_count,
      'to_telesale_count', v_to_telesale_count,
      'archive_no_phone_count', v_archive_no_phone_count,
      'skipped_no_phone_count', v_skipped_no_phone_count,
      'remaining_queued_count', v_remaining_queued_count,
      'remaining_actionable_count', (
        v_to_original_recruiter_count
        + v_to_vendor_pm_count
        + v_to_web_pm_count
        + v_to_telesale_count
        + v_archive_no_phone_count
      ),
      'has_more', (
        (
          v_to_original_recruiter_count
          + v_to_vendor_pm_count
          + v_to_web_pm_count
          + v_to_telesale_count
          + v_archive_no_phone_count
        ) > 0
      ),
      'active_telesale_count', v_active_telesale_count
    );
  end if;

  -- Execute Phase 1: lock & plan up to p_batch_limit actionable rows via FOR UPDATE SKIP LOCKED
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
     for update of c skip locked
  loop
    v_route_kind := null;
    v_target_user_id := null;
    v_recruiter_id := null;
    v_proj_id := null;

    select exists (
      select 1
        from public.crm_contact_phones cp
       where cp.contact_id = v_cycle.contact_id
         and cp.active = true
    ) into v_has_phone;

    if not v_has_phone then
      if p_archive_no_phone then
        v_route_kind := 'ARCHIVE_NO_PHONE';
      else
        v_skipped_no_phone_count := v_skipped_no_phone_count + 1;
        continue;
      end if;
    else
      if v_cycle.offboarding_origin_kind in ('HRP_DIRECT', 'HRP_CTV')
         and v_cycle.reclaimed_to_pool_count = 0 then
        select e.recruiter_id
          into v_recruiter_id
          from public.crm_lead_sources ls
          join public.direct_entries e
            on e.entry_id = ls.offboarding_entry_id
         where ls.care_cycle_id = v_cycle.care_cycle_id
           and ls.offboarding_entry_id is not null
         order by ls.captured_at desc, ls.lead_source_id desc
         limit 1;

        if v_recruiter_id is not null then
          v_target_user_id := public.crm__internal_resolve_offboarding_priority_recruiter(v_recruiter_id);
        end if;

        if v_target_user_id is not null then
          v_route_kind := 'ORIGINAL_RECRUITER';
        end if;
      elsif v_cycle.offboarding_origin_kind = 'VENDOR'
         and v_cycle.reclaimed_to_pool_count = 0 then
        v_proj_id := coalesce(v_cycle.offboarding_last_project_id, v_cycle.target_project_id);
        v_target_user_id := public.crm__internal_resolve_vendor_offboarding_priority_pm(
          v_proj_id, null, v_pm_batch_map
        );
        if v_target_user_id is not null then
          v_pm_batch_map := v_pm_batch_map || pg_catalog.jsonb_build_object(
            v_target_user_id::text,
            coalesce((v_pm_batch_map->>(v_target_user_id::text))::integer, 0) + 1
          );
          v_route_kind := 'VENDOR_PM';
        end if;
      elsif v_cycle.offboarding_origin_kind is null
         and coalesce(v_cycle.acquisition_source_channel, v_cycle.latest_source_channel) = 'WEB_PORTAL'
         and v_cycle.reclaimed_to_pool_count = 0
         and v_cycle.target_project_id is not null then
        v_proj_id := v_cycle.target_project_id;
        v_target_user_id := public.crm__internal_resolve_web_lead_priority_pm(
          v_proj_id, null
        );
        if v_target_user_id is not null then
          v_route_kind := 'WEB_PM';
        end if;
      end if;

      if v_route_kind is null and p_dispatch_residual_to_telesale then
        v_target_user_id := public.crm__internal_pick_weighted_agent(
          v_cycle.previous_assigned_app_user_id, null, v_telesale_batch_map
        );
        if v_target_user_id is not null
           and (v_cycle.previous_assigned_app_user_id is null
                or v_target_user_id is distinct from v_cycle.previous_assigned_app_user_id) then
          v_telesale_batch_map := v_telesale_batch_map || pg_catalog.jsonb_build_object(
            v_target_user_id::text,
            coalesce((v_telesale_batch_map->>(v_target_user_id::text))::integer, 0) + 1
          );
          v_route_kind := 'TELESALE';
        end if;
      end if;
    end if;

    if v_route_kind is not null then
      v_plan_cycle_ids := array_append(v_plan_cycle_ids, v_cycle.care_cycle_id);
      v_plan_route_kinds := array_append(v_plan_route_kinds, v_route_kind);
      v_plan_user_ids := array_append(v_plan_user_ids, v_target_user_id);
      v_plan_project_ids := array_append(v_plan_project_ids, v_proj_id);
      v_plan_recruiter_ids := array_append(v_plan_recruiter_ids, v_recruiter_id);
      exit when coalesce(pg_catalog.array_length(v_plan_cycle_ids, 1), 0) >= p_batch_limit;
    end if;
  end loop;

  -- Execute Phase 2: apply all planned updates & append-only assignment events
  for v_idx in 1..coalesce(pg_catalog.array_length(v_plan_cycle_ids, 1), 0) loop
    v_plan_cycle_id := v_plan_cycle_ids[v_idx];
    v_plan_route := v_plan_route_kinds[v_idx];
    v_plan_user_id := v_plan_user_ids[v_idx];
    v_plan_project_id := v_plan_project_ids[v_idx];
    v_plan_recruiter_id := v_plan_recruiter_ids[v_idx];

    if v_plan_route = 'ARCHIVE_NO_PHONE' then
      -- Move to Stop Care WITHOUT setting crm_contacts.do_not_contact so future phone leads reopen cleanly
      update public.crm_care_cycles c
         set queue_state = 'CLOSED',
             stage = 'CLOSED_NO_CONVERT',
             archived_to_stop_care = true,
             assigned_app_user_id = null,
             assigned_person_id = null,
             assigned_at = null,
             assignment_origin = null,
             priority_reclaim_due_at = null,
             next_action_due_at = null,
             closed_at = v_now,
             close_reason_code = 'UNREACHABLE_OR_WRONG_NUMBER',
             close_note = 'Tự động dọn Kho Lead: hồ sơ thiếu SĐT',
             stop_care_at = v_now,
             stop_care_by_app_user_id = p_app_user_id,
             stop_care_reason_code = 'UNREACHABLE_OR_WRONG_NUMBER',
             stop_care_note = 'Tự động dọn Kho Lead: hồ sơ thiếu SĐT',
             stop_care_proposed_at = null,
             stop_care_proposed_by_app_user_id = null,
             stop_care_proposed_reason_code = null,
             stop_care_proposed_note = null,
             version = c.version + 1
       where c.care_cycle_id = v_plan_cycle_id;

      insert into public.crm_assignment_events (
        care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
        actor_app_user_id, reason, metadata, created_at
      ) values (
        v_plan_cycle_id,
        'MOVE_TO_STOP_CARE',
        null,
        null,
        p_app_user_id,
        'STANDARD_RULE_CLEANUP_NO_PHONE',
        pg_catalog.jsonb_build_object(
          'reason_code', 'UNREACHABLE_OR_WRONG_NUMBER',
          'do_not_contact', false,
          'cleanup_standard', true
        ),
        v_now
      );

      v_archive_no_phone_count := v_archive_no_phone_count + 1;
      v_processed_count := v_processed_count + 1;

    elsif v_plan_route = 'ORIGINAL_RECRUITER' then
      v_reclaim_due_at := v_now + pg_catalog.make_interval(days => v_policy.recruiter_offboarding_priority_days);

      update public.crm_care_cycles c
         set queue_state = 'ASSIGNED',
             assigned_app_user_id = v_plan_user_id,
             assigned_person_id = public.crm__internal_resolve_active_person_id(v_plan_user_id),
             assigned_at = v_now,
             assignment_origin = 'PRIORITY_OFFBOARDING_RECRUITER',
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
        'STANDARD_RULE_CLEANUP_RECRUITER',
        pg_catalog.jsonb_build_object(
          'recruiter_id', v_plan_recruiter_id,
          'priority_days', v_policy.recruiter_offboarding_priority_days,
          'assignment_origin', 'PRIORITY_OFFBOARDING_RECRUITER'
        ),
        v_now
      );

      v_to_original_recruiter_count := v_to_original_recruiter_count + 1;
      v_processed_count := v_processed_count + 1;

    elsif v_plan_route = 'VENDOR_PM' then
      v_reclaim_due_at := v_now + pg_catalog.make_interval(days => v_policy.vendor_offboarding_pm_priority_days);

      update public.crm_care_cycles c
         set queue_state = 'ASSIGNED',
             assigned_app_user_id = v_plan_user_id,
             assigned_person_id = public.crm__internal_resolve_active_person_id(v_plan_user_id),
             assigned_at = v_now,
             assignment_origin = 'PRIORITY_OFFBOARDING_VENDOR_PM',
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
        'STANDARD_RULE_CLEANUP_VENDOR_PM',
        pg_catalog.jsonb_build_object(
          'project_id', v_plan_project_id,
          'priority_days', v_policy.vendor_offboarding_pm_priority_days,
          'assignment_origin', 'PRIORITY_OFFBOARDING_VENDOR_PM'
        ),
        v_now
      );

      v_to_vendor_pm_count := v_to_vendor_pm_count + 1;
      v_processed_count := v_processed_count + 1;

    elsif v_plan_route = 'WEB_PM' then
      v_reclaim_due_at := v_now + pg_catalog.make_interval(days => v_policy.web_lead_pm_priority_days);

      update public.crm_care_cycles c
         set queue_state = 'ASSIGNED',
             assigned_app_user_id = v_plan_user_id,
             assigned_person_id = public.crm__internal_resolve_active_person_id(v_plan_user_id),
             assigned_at = v_now,
             assignment_origin = 'PRIORITY_WEB_PROJECT_PM',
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
        'STANDARD_RULE_CLEANUP_WEB_PM',
        pg_catalog.jsonb_build_object(
          'project_id', v_plan_project_id,
          'priority_days', v_policy.web_lead_pm_priority_days,
          'assignment_origin', 'PRIORITY_WEB_PROJECT_PM'
        ),
        v_now
      );

      v_to_web_pm_count := v_to_web_pm_count + 1;
      v_processed_count := v_processed_count + 1;

    elsif v_plan_route = 'TELESALE' then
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
        actor_app_user_id, reason, metadata, created_at
      ) values (
        v_plan_cycle_id,
        'WEIGHTED_AUTO_ASSIGN',
        null,
        v_plan_user_id,
        p_app_user_id,
        'STANDARD_RULE_CLEANUP_TELESALE',
        pg_catalog.jsonb_build_object('cleanup_standard', true),
        v_now
      );

      v_to_telesale_count := v_to_telesale_count + 1;
      v_processed_count := v_processed_count + 1;
    end if;
  end loop;

  -- Execute Phase 3: read-only post-batch scan to compute exact remaining_actionable_count & has_more
  v_pm_batch_map := '{}'::jsonb;
  v_telesale_batch_map := '{}'::jsonb;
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
  loop
    v_remaining_queued_count := v_remaining_queued_count + 1;
    v_route_kind := null;
    v_target_user_id := null;
    v_recruiter_id := null;
    v_proj_id := null;

    select exists (
      select 1
        from public.crm_contact_phones cp
       where cp.contact_id = v_cycle.contact_id
         and cp.active = true
    ) into v_has_phone;

    if not v_has_phone then
      if p_archive_no_phone then
        v_route_kind := 'ARCHIVE_NO_PHONE';
      end if;
    else
      if v_cycle.offboarding_origin_kind in ('HRP_DIRECT', 'HRP_CTV')
         and v_cycle.reclaimed_to_pool_count = 0 then
        select e.recruiter_id
          into v_recruiter_id
          from public.crm_lead_sources ls
          join public.direct_entries e
            on e.entry_id = ls.offboarding_entry_id
         where ls.care_cycle_id = v_cycle.care_cycle_id
           and ls.offboarding_entry_id is not null
         order by ls.captured_at desc, ls.lead_source_id desc
         limit 1;
        if v_recruiter_id is not null
           and public.crm__internal_resolve_offboarding_priority_recruiter(v_recruiter_id) is not null then
          v_route_kind := 'ORIGINAL_RECRUITER';
        end if;
      elsif v_cycle.offboarding_origin_kind = 'VENDOR'
         and v_cycle.reclaimed_to_pool_count = 0 then
        v_proj_id := coalesce(v_cycle.offboarding_last_project_id, v_cycle.target_project_id);
        v_target_user_id := public.crm__internal_resolve_vendor_offboarding_priority_pm(
          v_proj_id, null, v_pm_batch_map
        );
        if v_target_user_id is not null then
          v_pm_batch_map := v_pm_batch_map || pg_catalog.jsonb_build_object(
            v_target_user_id::text,
            coalesce((v_pm_batch_map->>(v_target_user_id::text))::integer, 0) + 1
          );
          v_route_kind := 'VENDOR_PM';
        end if;
      elsif v_cycle.offboarding_origin_kind is null
         and coalesce(v_cycle.acquisition_source_channel, v_cycle.latest_source_channel) = 'WEB_PORTAL'
         and v_cycle.reclaimed_to_pool_count = 0
         and v_cycle.target_project_id is not null then
        if public.crm__internal_resolve_web_lead_priority_pm(v_cycle.target_project_id, null) is not null then
          v_route_kind := 'WEB_PM';
        end if;
      end if;

      if v_route_kind is null and p_dispatch_residual_to_telesale then
        v_target_user_id := public.crm__internal_pick_weighted_agent(
          v_cycle.previous_assigned_app_user_id, null, v_telesale_batch_map
        );
        if v_target_user_id is not null
           and (v_cycle.previous_assigned_app_user_id is null
                or v_target_user_id is distinct from v_cycle.previous_assigned_app_user_id) then
          v_telesale_batch_map := v_telesale_batch_map || pg_catalog.jsonb_build_object(
            v_target_user_id::text,
            coalesce((v_telesale_batch_map->>(v_target_user_id::text))::integer, 0) + 1
          );
          v_route_kind := 'TELESALE';
        end if;
      end if;
    end if;

    if v_route_kind is not null then
      v_remaining_actionable_count := v_remaining_actionable_count + 1;
    end if;
  end loop;

  v_result := pg_catalog.jsonb_build_object(
    'dry_run', false,
    'total_matching', v_processed_count + v_remaining_queued_count,
    'processed_count', v_processed_count,
    'to_original_recruiter_count', v_to_original_recruiter_count,
    'to_vendor_pm_count', v_to_vendor_pm_count,
    'to_web_pm_count', v_to_web_pm_count,
    'to_telesale_count', v_to_telesale_count,
    'archive_no_phone_count', v_archive_no_phone_count,
    'skipped_no_phone_count', v_skipped_no_phone_count,
    'remaining_queued_count', v_remaining_queued_count,
    'remaining_actionable_count', v_remaining_actionable_count,
    'has_more', (v_remaining_actionable_count > 0),
    'active_telesale_count', v_active_telesale_count
  );

  return public.crm__internal_idem_save(v_scope, v_op, p_idempotency_key, v_hash, v_result);
end;
$function$;

revoke all on function public.crm_cleanup_pool_by_standard_rules_v1(
  uuid, uuid, boolean, boolean, boolean, integer, text, text, text, text, text, uuid, integer, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_cleanup_pool_by_standard_rules_v1(
  uuid, uuid, boolean, boolean, boolean, integer, text, text, text, text, text, uuid, integer, text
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
  v_overload_names text;
  v_touched_public_rpcs text[] := array[
    'public.crm_resolve_actor_access(uuid, uuid)',
    'public.crm_get_reference_catalogs_v1(uuid, uuid)',
    'public.crm_ingest_external_lead_v1(text, text, text, text, text, text, uuid, uuid, text, text, integer, text, text, jsonb)',
    'public.crm_ingest_webhook_event_v1(text, text, text, text, text, text, text, jsonb, text, text, text, text, text, timestamp with time zone)',
    'public.crm_assign_or_claim_cycles_v3(uuid, uuid, text, uuid[], uuid, integer, text, text, text, text, text, text, uuid, integer, boolean, text)',
    'public.crm_reclaim_expired_priority_cycles_internal_v1(integer)',
    'public.crm_list_dispatch_weights_v1(uuid, uuid)',
    'public.crm_upsert_dispatch_weight_v2(uuid, uuid, uuid, numeric, boolean, integer, text, integer, text, boolean)',
    'public.crm_get_policy_and_presets_v1(uuid, uuid)',
    'public.crm_update_policy_settings_v3(uuid, uuid, integer, integer, integer, integer, integer, integer, integer, text[], boolean, text, text, boolean, integer, boolean, integer, boolean, boolean, integer, integer, boolean)',
    'public.crm_cleanup_pool_by_standard_rules_v1(uuid, uuid, boolean, boolean, boolean, integer, text, text, text, text, text, uuid, integer, text)'
  ];
  v_touched_internals text[] := array[
    'public.crm__internal_user_can_operate_leads(uuid)',
    'public.crm__internal_pick_weighted_agent(uuid, uuid[], jsonb)',
    'public.crm__internal_trg_employment_status_offboarding()'
  ];
begin
  select c.relowner, r.rolname
    into v_target_owner_oid, v_target_owner
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entries'::pg_catalog.regclass;

  if v_target_owner_oid is null or v_target_owner is null then
    raise exception 'Migration #352 postcheck failed: public.direct_entries owner missing' using errcode = '55000';
  end if;

  v_can_set_owner := pg_catalog.pg_has_role(current_user, v_target_owner_oid, 'SET');

  if not exists (
    select 1
      from pg_catalog.pg_attribute a
     where a.attrelid = 'public.crm_agent_dispatch_weights'::pg_catalog.regclass
       and a.attname = 'is_telesale'
       and a.attnum > 0
       and not a.attisdropped
  ) then
    raise exception 'Migration #352 postcheck failed: missing column crm_agent_dispatch_weights.is_telesale' using errcode = '55000';
  end if;

  if not exists (
    select 1
      from pg_catalog.pg_attribute a
     where a.attrelid = 'public.crm_policy_settings'::pg_catalog.regclass
       and a.attname = 'auto_assign_ads_lead_to_telesale'
       and a.attnum > 0
       and not a.attisdropped
  ) then
    raise exception 'Migration #352 postcheck failed: missing column crm_policy_settings.auto_assign_ads_lead_to_telesale' using errcode = '55000';
  end if;

  if pg_catalog.to_regclass('public.crm_agent_dispatch_weights_telesale_active_idx') is null then
    raise exception 'Migration #352 postcheck failed: missing index crm_agent_dispatch_weights_telesale_active_idx' using errcode = '55000';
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
    raise exception 'Migration #352 postcheck failed: PGRST203 overloads detected on %', v_overload_names
      using errcode = '55000';
  end if;

  foreach v_sig in array v_touched_public_rpcs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Migration #352 postcheck failed: missing public RPC %', v_sig using errcode = '55000';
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
      raise exception 'Migration #352 postcheck failed: public RPC security/ACL drift on %', v_sig using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_touched_internals loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Migration #352 postcheck failed: missing internal function %', v_sig using errcode = '55000';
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
      raise exception 'Migration #352 postcheck failed: internal function security/ACL drift on %', v_sig using errcode = '55000';
    end if;
  end loop;
end
$postcheck$;

commit;

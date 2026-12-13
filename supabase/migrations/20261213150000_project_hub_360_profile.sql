-- =============================================================================
-- Migration #344: Project Hub 360 Profile, Lifecycle Sync, RBAC & 8 v1 RPCs
-- (100% forward-only additive migration; zero edits to historical migrations
--  <= 20261213120000; preserves all existing direct_entry_* RPC signatures
--  and return contracts; zero Point System tables/columns.)
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1.1: Schema Extensions on public.direct_entry_projects
-- =============================================================================

alter table public.direct_entry_projects
  add column if not exists lifecycle_status text not null default 'ACTIVE',
  add column if not exists priority_level text not null default 'NORMAL',
  add column if not exists customer_name text null,
  add column if not exists manufacturing_industry text null,
  add column if not exists default_province_id uuid null
    references public.administrative_provinces(province_id) on delete restrict,
  add column if not exists default_industrial_park_id uuid null
    references public.industrial_parks(industrial_park_id) on delete restrict,
  add column if not exists rehire_policy text not null default 'ALLOWED',
  add column if not exists rehire_cooldown_days integer null,
  add column if not exists operational_notes text null;

alter table public.direct_entry_projects
  drop constraint if exists direct_entry_projects_lifecycle_status_chk,
  drop constraint if exists direct_entry_projects_priority_level_chk,
  drop constraint if exists direct_entry_projects_customer_name_chk,
  drop constraint if exists direct_entry_projects_manufacturing_industry_chk,
  drop constraint if exists direct_entry_projects_rehire_policy_chk,
  drop constraint if exists direct_entry_projects_rehire_cooldown_chk,
  drop constraint if exists direct_entry_projects_operational_notes_chk,
  drop constraint if exists direct_entry_projects_lifecycle_active_chk;

-- Idempotent backfill before adding lifecycle_active_chk
update public.direct_entry_projects
   set lifecycle_status = case when active then 'ACTIVE' else 'PAUSED' end
 where (active = false and lifecycle_status = 'ACTIVE')
    or (active = true and lifecycle_status <> 'ACTIVE');

alter table public.direct_entry_projects
  add constraint direct_entry_projects_lifecycle_status_chk
    check (lifecycle_status in ('PREPARING', 'ACTIVE', 'PAUSED', 'CLOSED')),
  add constraint direct_entry_projects_priority_level_chk
    check (priority_level in ('URGENT', 'HIGH', 'NORMAL')),
  add constraint direct_entry_projects_customer_name_chk
    check (
      customer_name is null
      or (
        pg_catalog.length(pg_catalog.btrim(customer_name)) between 1 and 256
        and customer_name !~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
      )
    ),
  add constraint direct_entry_projects_manufacturing_industry_chk
    check (
      manufacturing_industry is null
      or (
        pg_catalog.length(pg_catalog.btrim(manufacturing_industry)) between 1 and 256
        and manufacturing_industry !~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
      )
    ),
  add constraint direct_entry_projects_rehire_policy_chk
    check (rehire_policy in ('ALLOWED', 'AFTER_COOLDOWN', 'NOT_ALLOWED')),
  add constraint direct_entry_projects_rehire_cooldown_chk
    check (
      (rehire_policy = 'AFTER_COOLDOWN' and rehire_cooldown_days between 1 and 3650)
      or (rehire_policy <> 'AFTER_COOLDOWN' and rehire_cooldown_days is null)
    ),
  add constraint direct_entry_projects_operational_notes_chk
    check (
      operational_notes is null
      or (
        pg_catalog.length(pg_catalog.btrim(operational_notes)) between 1 and 4000
        and operational_notes !~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
      )
    ),
  add constraint direct_entry_projects_lifecycle_active_chk
    check (
      (active = true and lifecycle_status = 'ACTIVE')
      or (active = false and lifecycle_status in ('PREPARING', 'PAUSED', 'CLOSED'))
    );

create index if not exists direct_entry_projects_lifecycle_priority_idx
  on public.direct_entry_projects (lifecycle_status, priority_level, project_id);

create index if not exists direct_entry_projects_default_location_idx
  on public.direct_entry_projects (default_province_id, default_industrial_park_id);

-- =============================================================================
-- SECTION 1.2: Triggers & Snapshot Updates
-- =============================================================================

create or replace function public.direct_entry__internal_sync_project_lifecycle_and_location()
returns trigger
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_park_province_id uuid;
begin
  -- 1. Bidirectional sync: lifecycle_status <-> active
  if tg_op = 'INSERT' then
    if new.lifecycle_status <> 'ACTIVE' then
      new.active := false;
    elsif not coalesce(new.active, true) then
      new.lifecycle_status := 'PAUSED';
      new.active := false;
    else
      new.active := true;
      new.lifecycle_status := 'ACTIVE';
    end if;
  elsif tg_op = 'UPDATE' then
    if new.lifecycle_status is distinct from old.lifecycle_status then
      new.active := (new.lifecycle_status = 'ACTIVE');
    elsif new.active is distinct from old.active then
      new.lifecycle_status := case when new.active then 'ACTIVE' else 'PAUSED' end;
    end if;
  end if;

  -- 2. Industrial park <-> province consistency
  if new.default_industrial_park_id is not null then
    select ip.province_id
      into v_park_province_id
      from public.industrial_parks ip
     where ip.industrial_park_id = new.default_industrial_park_id;

    if not found then
      raise exception 'INDUSTRIAL_PARK_NOT_FOUND' using errcode = 'P0002';
    end if;

    if new.default_province_id is null then
      new.default_province_id := v_park_province_id;
    elsif new.default_province_id is distinct from v_park_province_id then
      raise exception 'PROJECT_INDUSTRIAL_PARK_PROVINCE_MISMATCH' using errcode = '22023';
    end if;
  end if;

  return new;
end;
$function$;

revoke all on function public.direct_entry__internal_sync_project_lifecycle_and_location()
  from public, anon, authenticated, service_role;

drop trigger if exists direct_entry_projects_lifecycle_location_sync_trg
  on public.direct_entry_projects;
create trigger direct_entry_projects_lifecycle_location_sync_trg
  before insert or update on public.direct_entry_projects
  for each row execute function public.direct_entry__internal_sync_project_lifecycle_and_location();

-- Update direct_entry_clear_authority_on_disable from base 20261127020000:3262-3412
create or replace function public.direct_entry_clear_authority_on_disable()
returns trigger
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_lock_key text;
begin
  if tg_op = 'UPDATE' then
    if tg_table_name = 'direct_entry_app_users' then
      if old.enabled and not new.enabled then
        perform l.link_id
          from public.direct_entry_app_user_recruiter_links l
         where l.app_user_id = new.app_user_id
         order by l.link_id asc
         for update;

        perform pg_advisory_xact_lock(hashtextextended('recruiter-link:' || new.app_user_id::text, 0));
        for v_lock_key in
          select distinct 'recruiter-link-recruiter:' || l.recruiter_id::text as k
            from public.direct_entry_app_user_recruiter_links l
           where l.app_user_id = new.app_user_id
           order by k asc
        loop
          perform pg_advisory_xact_lock(hashtextextended(v_lock_key, 0));
        end loop;

        perform a.assignment_id
          from public.direct_entry_team_leader_assignments a
         where a.leader_app_user_id = new.app_user_id
         order by a.assignment_id asc
         for update;

        update public.direct_entry_app_user_recruiter_links
           set is_current = false,
               suspended_by_account_disable = true
         where app_user_id = new.app_user_id
           and is_current = true;
        update public.direct_entry_team_leader_assignments
           set is_current = false,
               suspended_by_account_disable = true
         where leader_app_user_id = new.app_user_id
           and is_current = true;
      end if;
    elsif tg_table_name = 'recruiters' then
      if old.active and not new.active then
        perform m.membership_id
          from public.recruiter_provider_memberships m
         where m.recruiter_id = new.recruiter_id
         order by m.membership_id asc
         for update;
        perform pg_advisory_xact_lock(hashtextextended('provider:' || new.recruiter_id::text, 0));

        perform m.membership_id
          from public.recruiter_team_memberships m
         where m.recruiter_id = new.recruiter_id
         order by m.membership_id asc
         for update;
        perform pg_advisory_xact_lock(hashtextextended('team-membership:' || new.recruiter_id::text, 0));

        perform l.link_id
          from public.direct_entry_app_user_recruiter_links l
         where l.recruiter_id = new.recruiter_id
         order by l.link_id asc
         for update;
        for v_lock_key in
          select distinct 'recruiter-link:' || l.app_user_id::text as k
            from public.direct_entry_app_user_recruiter_links l
           where l.recruiter_id = new.recruiter_id
           order by k asc
        loop
          perform pg_advisory_xact_lock(hashtextextended(v_lock_key, 0));
        end loop;
        perform pg_advisory_xact_lock(hashtextextended('recruiter-link-recruiter:' || new.recruiter_id::text, 0));

        perform a.assignment_id
          from public.direct_entry_project_manager_assignments a
         where a.manager_recruiter_id = new.recruiter_id
         order by a.assignment_id asc
         for update;

        perform a.assignment_id
          from public.direct_entry_team_leader_assignments a
         where a.leader_recruiter_id = new.recruiter_id
         order by a.assignment_id asc
         for update;

        update public.recruiter_provider_memberships set is_current = false where recruiter_id = new.recruiter_id;
        update public.recruiter_team_memberships set is_current = false where recruiter_id = new.recruiter_id;
        update public.direct_entry_app_user_recruiter_links set is_current = false, suspended_by_account_disable = false where recruiter_id = new.recruiter_id;
        update public.direct_entry_project_manager_assignments set is_current = false where manager_recruiter_id = new.recruiter_id;
        update public.direct_entry_team_leader_assignments set is_current = false, suspended_by_account_disable = false where leader_recruiter_id = new.recruiter_id;
      elsif not old.active and new.active then
        perform m.membership_id
          from public.recruiter_provider_memberships m
         where m.recruiter_id = new.recruiter_id
         order by m.membership_id asc
         for update;
        perform pg_advisory_xact_lock(hashtextextended('provider:' || new.recruiter_id::text, 0));
        update public.recruiter_provider_memberships set is_current = true
         where recruiter_id = new.recruiter_id and valid_to is null
           and (select count(*) from public.recruiter_provider_memberships m
                 where m.recruiter_id = new.recruiter_id and m.valid_to is null) = 1;
      end if;
    elsif tg_table_name = 'teams' then
      if old.active and not new.active then
        perform m.membership_id
          from public.recruiter_team_memberships m
         where m.team_id = new.team_id
         order by m.membership_id asc
         for update;
        for v_lock_key in
          select distinct 'team-membership:' || m.recruiter_id::text as k
            from public.recruiter_team_memberships m
           where m.team_id = new.team_id
           order by k asc
        loop
          perform pg_advisory_xact_lock(hashtextextended(v_lock_key, 0));
        end loop;

        perform p.mapping_id
          from public.direct_entry_project_team_scopes p
         where p.team_id = new.team_id
         order by p.mapping_id asc
         for update;

        perform a.assignment_id
          from public.direct_entry_team_leader_assignments a
         where a.team_id = new.team_id
         order by a.assignment_id asc
         for update;

        update public.recruiter_team_memberships set is_current = false where team_id = new.team_id;
        update public.direct_entry_project_team_scopes set is_current = false where team_id = new.team_id;
        update public.direct_entry_team_leader_assignments set is_current = false, suspended_by_account_disable = false where team_id = new.team_id;
      end if;
    elsif tg_table_name = 'direct_entry_projects' then
      if old.active and not new.active then
        update public.direct_entry_project_team_scopes set is_current = false where project_id = new.project_id;
      elsif not old.active and new.active then
        update public.direct_entry_project_team_scopes s
           set is_current = true
         where s.project_id = new.project_id
           and s.valid_to is null
           and s.revoked_at is null
           and exists (
             select 1
               from public.teams t
              where t.team_id = s.team_id
                and t.active = true
           );
      end if;
    elsif tg_table_name = 'vendors' then
      if old.active and not new.active then
        update public.recruiter_provider_memberships set is_current = false where vendor_id = new.vendor_id;
      end if;
    end if;
  end if;
  return new;
end;
$function$;

revoke all on function public.direct_entry_clear_authority_on_disable()
  from public, anon, authenticated, service_role;

drop trigger if exists direct_entry_clear_authority_on_disable
  on public.direct_entry_projects;
create trigger direct_entry_clear_authority_on_disable
  after update of active, lifecycle_status on public.direct_entry_projects
  for each row execute function public.direct_entry_clear_authority_on_disable();

-- Update direct_entry_project_snapshot from 20261102120000:1864-1891
create or replace function public.direct_entry_project_snapshot(
  p_project public.direct_entry_projects
)
returns jsonb
language sql
immutable
security definer
set search_path = pg_catalog, public
as $$
  select jsonb_build_object(
    'project_id', p_project.project_id,
    'display_name', p_project.display_name,
    'active', p_project.active,
    'version', p_project.version,
    'lifecycle_status', p_project.lifecycle_status,
    'priority_level', p_project.priority_level,
    'customer_name', p_project.customer_name,
    'manufacturing_industry', p_project.manufacturing_industry,
    'default_province_id', p_project.default_province_id,
    'default_industrial_park_id', p_project.default_industrial_park_id,
    'rehire_policy', p_project.rehire_policy,
    'rehire_cooldown_days', p_project.rehire_cooldown_days,
    'operational_notes', p_project.operational_notes,
    'location', case
      when p_project.location_latitude is not null and p_project.location_longitude is not null then
        jsonb_build_object(
          'address', p_project.location_address,
          'latitude', p_project.location_latitude::double precision,
          'longitude', p_project.location_longitude::double precision,
          'radius_meters', p_project.location_radius_meters,
          'confirmed_at', p_project.location_confirmed_at,
          'confirmed_by_user_id', p_project.location_confirmed_by_user_id
        )
      else null
    end
  );
$$;

revoke all on function public.direct_entry_project_snapshot(public.direct_entry_projects)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 1.3: Internal Helpers (ZERO execute grants)
-- =============================================================================

create or replace function public.project_hub__internal_iso_utc(
  p_ts timestamptz
)
returns text
language sql
immutable
security definer
set search_path = pg_catalog, public
as $$
  select case
    when p_ts is null then null
    else pg_catalog.to_char(p_ts at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  end;
$$;

revoke all on function public.project_hub__internal_iso_utc(timestamp with time zone)
  from public, anon, authenticated, service_role;

create or replace function public.project_hub__internal_normalize_revision_snapshot(
  p_snap jsonb
)
returns jsonb
language sql
immutable
security definer
set search_path = pg_catalog, public
as $$
  select case
    when p_snap is null then null
    when pg_catalog.jsonb_typeof(p_snap) = 'object'
         and (p_snap ? 'location')
         and pg_catalog.jsonb_typeof(p_snap->'location') = 'object'
         and nullif(p_snap->'location'->>'confirmed_at', '') is not null
      then pg_catalog.jsonb_set(
        p_snap,
        '{location,confirmed_at}',
        pg_catalog.to_jsonb(
          public.project_hub__internal_iso_utc((p_snap->'location'->>'confirmed_at')::timestamptz)
        ),
        true
      )
    else p_snap
  end;
$$;

revoke all on function public.project_hub__internal_normalize_revision_snapshot(jsonb)
  from public, anon, authenticated, service_role;

create or replace function public.project_hub__internal_assert_internal_actor(
  p_auth_subject uuid,
  p_app_user_id uuid
)
returns public.direct_entry_app_users
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_user public.direct_entry_app_users%rowtype;
begin
  if p_auth_subject is null or p_app_user_id is null then
    raise exception 'PROJECT_HUB_FORBIDDEN' using errcode = 'PT403';
  end if;

  select u.*
    into v_user
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id
     and u.auth_subject = p_auth_subject;

  if not found
     or not coalesce(v_user.enabled, false)
     or not coalesce(v_user.authz_managed, false)
     or public.partner__internal_is_partner_app_user(p_app_user_id)
     or public.worker_account__internal_is_worker_app_user(p_app_user_id)
     or exists (select 1 from public.partner_accounts pa where pa.app_user_id = p_app_user_id)
     or exists (select 1 from public.worker_accounts wa where wa.app_user_id = p_app_user_id)
     or public.direct_entry_authz__internal_is_external_account(p_app_user_id) then
    raise exception 'PROJECT_HUB_FORBIDDEN' using errcode = 'PT403';
  end if;

  begin
    perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
  exception
    when sqlstate '42501' then
      raise exception 'PROJECT_HUB_FORBIDDEN' using errcode = 'PT403';
  end;

  return v_user;
end;
$function$;

revoke all on function public.project_hub__internal_assert_internal_actor(uuid, uuid)
  from public, anon, authenticated, service_role;

create or replace function public.project_hub__internal_resolve_display_name(
  p_app_user_id uuid,
  p_fallback text default null
)
returns text
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_resolved text;
begin
  if p_app_user_id is not null then
    v_resolved := nullif(pg_catalog.btrim(coalesce(public.crm__internal_resolve_user_display_name(p_app_user_id), '')), '');
  end if;
  if v_resolved is not null then
    return v_resolved;
  end if;
  return nullif(pg_catalog.btrim(coalesce(p_fallback, '')), '');
end;
$function$;

revoke all on function public.project_hub__internal_resolve_display_name(uuid, text)
  from public, anon, authenticated, service_role;

create or replace function public.project_hub__internal_resolve_permissions(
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
  v_today_vn date := public.direct_entry_authorization_date();
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_is_entry_admin boolean := false;
  v_can_edit_master boolean := false;
  v_is_effective_pm boolean := false;
  v_can_edit_gps boolean := false;
  v_op_authority text := null;
  v_tl_team_id uuid := null;
  v_can_manage_pms boolean := false;
  v_can_manage_team_scopes boolean := false;
  v_vfin_auth jsonb := '{}'::jsonb;
  v_can_manage_accountants boolean := false;
  v_has_crm_bod_viewer boolean := false;
  v_tl_has_project_scope boolean := false;
  v_can_view_workforce_stats boolean := false;
  v_can_view_finance_summary boolean := false;
  v_has_active_park boolean := false;
  v_has_active_labor_type boolean := false;
  v_can_create_recruitment_brief boolean := false;
begin
  v_is_entry_admin := public.direct_entry_authz__internal_has_paired_capability(
    p_app_user_id, 'entry_admin', 'ALL', null
  );
  v_can_edit_master := v_is_entry_admin
    or public.direct_entry_authz__internal_has_paired_capability(
      p_app_user_id, 'catalog_master_manage', 'ALL', null
    );

  if v_project_id is not null then
    v_is_effective_pm := public.salary_advance__internal_is_effective_project_manager(
      p_app_user_id, v_project_id, v_today_vn
    );
  end if;
  v_can_edit_gps := v_can_edit_master or v_is_effective_pm;

  begin
    select a.authority, a.team_id
      into v_op_authority, v_tl_team_id
      from public.direct_entry_assert_project_operation_authority(
        p_auth_subject, p_app_user_id
      ) a;
  exception
    when sqlstate '42501' then
      v_op_authority := null;
      v_tl_team_id := null;
  end;

  if v_op_authority is not null and v_op_authority <> 'team_manager_assign' then
    v_can_manage_pms := true;
  elsif v_op_authority = 'team_manager_assign' and v_project_id is not null and v_tl_team_id is not null then
    v_can_manage_pms := public.direct_entry_project_team_scope_effective(v_project_id, v_tl_team_id);
  else
    v_can_manage_pms := false;
  end if;

  v_can_manage_team_scopes := v_is_entry_admin;

  v_vfin_auth := public.vendor_finance__internal_resolve_authority(p_auth_subject, p_app_user_id);
  v_can_manage_accountants := coalesce((v_vfin_auth->>'can_manage_project_assignments')::boolean, false);

  if v_tl_team_id is null then
    begin
      v_tl_team_id := public.direct_entry_assert_team_leader_current_team(
        p_auth_subject, p_app_user_id, null
      );
    exception
      when sqlstate '42501' then
        v_tl_team_id := null;
    end;
  end if;

  if v_project_id is not null and v_tl_team_id is not null then
    select exists (
             select 1
               from public.direct_entry_project_team_scopes s
               join public.teams t
                 on t.team_id = s.team_id
                and t.active = true
              where s.project_id = v_project_id
                and s.team_id = v_tl_team_id
                and s.valid_to is null
                and s.revoked_at is null
                and s.valid_from <= v_today_vn
           )
      into v_tl_has_project_scope;
  end if;

  select exists (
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
              and mr.role_code = 'CRM_BOD_VIEWER'
              and mr.ended_at is null
              and mr.started_at <= v_now
            where m.app_user_id = p_app_user_id
              and m.ended_at is null
              and m.started_at <= v_now
         )
    into v_has_crm_bod_viewer;

  v_can_view_workforce_stats := v_can_edit_master
    or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'report_view', 'ALL', null)
    or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_privileged_edit', 'ALL', null)
    or v_has_crm_bod_viewer
    or (v_project_id is not null and (v_is_effective_pm or v_tl_has_project_scope));

  v_can_view_finance_summary := (
    coalesce(v_vfin_auth->>'visibility_scope', 'NONE') = 'ALL'
    or (
      v_project_id is not null
      and coalesce(v_vfin_auth->>'visibility_scope', 'NONE') = 'PROJECT_SCOPED'
      and exists (
        select 1
          from public.vendor_finance_project_accountants pa
         where pa.project_id = v_project_id
           and pa.accountant_user_id = p_app_user_id
           and pa.valid_from <= v_today_vn
           and (pa.valid_to is null or pa.valid_to > v_today_vn)
           and (pa.valid_to is null or pa.valid_to > pa.valid_from)
      )
    )
  );

  select exists (
           select 1
             from public.industrial_parks ip
             join public.administrative_provinces prov
               on prov.province_id = ip.province_id
            where ip.active = true
              and prov.active = true
         )
    into v_has_active_park;

  select exists (
           select 1
             from public.direct_entry_labor_types lt
            where lt.active = true
         )
    into v_has_active_labor_type;

  if v_has_active_park and v_has_active_labor_type then
    if v_project_id is not null then
      select exists (
               select 1
                 from public.direct_entry_projects p
                where p.project_id = v_project_id
                  and p.active = true
                  and public.direct_entry_actor_is_assigned_project_manager(p_app_user_id, p.project_id)
             )
        into v_can_create_recruitment_brief;
    else
      select exists (
               select 1
                 from public.direct_entry_projects p
                where p.active = true
                  and public.direct_entry_actor_is_assigned_project_manager(p_app_user_id, p.project_id)
             )
        into v_can_create_recruitment_brief;
    end if;
  end if;

  return pg_catalog.jsonb_build_object(
    'can_create_project', v_can_edit_master,
    'can_edit_master', v_can_edit_master,
    'can_edit_gps', v_can_edit_gps,
    'can_manage_pms', v_can_manage_pms,
    'can_manage_team_scopes', v_can_manage_team_scopes,
    'can_manage_accountants', v_can_manage_accountants,
    'can_view_workforce_stats', v_can_view_workforce_stats,
    'can_view_finance_summary', v_can_view_finance_summary,
    'can_create_recruitment_brief', v_can_create_recruitment_brief
  );
end;
$function$;

revoke all on function public.project_hub__internal_resolve_permissions(uuid, uuid, text)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 1.4: Eight Public service_role-only RPCs
-- =============================================================================

-- 1. public.project_hub_get_filter_catalogs_v1
create or replace function public.project_hub_get_filter_catalogs_v1(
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
  v_today_vn date := public.direct_entry_authorization_date();
  v_provinces jsonb := '[]'::jsonb;
  v_industrial_parks jsonb := '[]'::jsonb;
  v_manager_candidates jsonb := '[]'::jsonb;
  v_accountant_candidates jsonb := '[]'::jsonb;
  v_teams jsonb := '[]'::jsonb;
  v_permissions jsonb;
begin
  perform public.project_hub__internal_assert_internal_actor(p_auth_subject, p_app_user_id);

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'province_id', prov.province_id,
               'province_code', prov.province_code,
               'display_name', prov.display_name,
               'active', prov.active
             )
             order by (not prov.active) asc, pg_catalog.lower(prov.display_name) asc, prov.province_code asc
           ),
           '[]'::jsonb
         )
    into v_provinces
    from public.administrative_provinces prov;

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'industrial_park_id', ip.industrial_park_id,
               'industrial_park_code', ip.industrial_park_code,
               'province_id', ip.province_id,
               'display_name', ip.display_name,
               'active', (ip.active and prov.active)
             )
             order by (not (ip.active and prov.active)) asc, pg_catalog.lower(ip.display_name) asc, ip.industrial_park_code asc
           ),
           '[]'::jsonb
         )
    into v_industrial_parks
    from public.industrial_parks ip
    join public.administrative_provinces prov
      on prov.province_id = ip.province_id;

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'recruiter_id', mc.recruiter_id,
               'display_name', mc.canonical_name,
               'personnel_code', mc.personnel_code,
               'personnel_position', mc.personnel_position
             )
             order by pg_catalog.lower(mc.canonical_name) asc, mc.recruiter_id asc
           ),
           '[]'::jsonb
         )
    into v_manager_candidates
    from (
      select r.recruiter_id,
             coalesce(
               public.project_hub__internal_resolve_display_name(lnk.app_user_id, r.display_name),
               r.display_name
             ) as canonical_name,
             r.personnel_code,
             r.personnel_position
        from public.recruiters r
        join lateral (
          select l.app_user_id
            from public.direct_entry_app_user_recruiter_links l
            join public.direct_entry_app_users u
              on u.app_user_id = l.app_user_id
           where l.recruiter_id = r.recruiter_id
             and l.verified = true
             and l.is_current = true
             and not coalesce(l.suspended_by_account_disable, false)
             and l.valid_from <= v_today_vn
             and (l.valid_to is null or l.valid_to > v_today_vn)
             and u.enabled = true
             and u.auth_subject is not null
           order by l.valid_from desc, l.link_id desc
           limit 1
        ) lnk on true
       where r.active = true
    ) mc;

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'app_user_id', ac.app_user_id,
               'display_name', ac.canonical_name,
               'employee_code', ac.employee_code,
               'in_accounting_department', true
             )
             order by pg_catalog.lower(ac.canonical_name) asc, ac.app_user_id asc
           ),
           '[]'::jsonb
         )
    into v_accountant_candidates
    from (
      select u.app_user_id,
             coalesce(
               public.project_hub__internal_resolve_display_name(u.app_user_id, u.display_name),
               u.display_name,
               u.app_user_id::text
             ) as canonical_name,
             per.employee_code
        from public.direct_entry_app_users u
        left join lateral (
          select p.employee_code
            from public.organization_account_person_links l
            join public.organization_persons p
              on p.person_id = l.person_id
           where l.app_user_id = u.app_user_id
             and l.ended_at is null
             and l.started_at <= pg_catalog.clock_timestamp()
           order by l.started_at desc, l.link_id desc
           limit 1
        ) per on true
       where u.enabled = true
         and not public.partner__internal_is_partner_app_user(u.app_user_id)
         and not public.worker_account__internal_is_worker_app_user(u.app_user_id)
         and public.org_department__internal_has_active_membership(u.app_user_id, 'ACCOUNTING', v_today_vn)
    ) ac;

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'team_id', t.team_id,
               'code', t.code,
               'display_name', t.display_name,
               'active', t.active
             )
             order by pg_catalog.lower(t.display_name) asc, t.team_id asc
           ),
           '[]'::jsonb
         )
    into v_teams
    from public.teams t
   where t.active = true
     and t.code <> '__system_vendor__';

  v_permissions := public.project_hub__internal_resolve_permissions(
    p_auth_subject, p_app_user_id, null
  );

  return pg_catalog.jsonb_build_object(
    'provinces', v_provinces,
    'industrial_parks', v_industrial_parks,
    'manager_candidates', v_manager_candidates,
    'accountant_candidates', v_accountant_candidates,
    'teams', v_teams,
    'permissions', v_permissions
  );
end;
$function$;

revoke all on function public.project_hub_get_filter_catalogs_v1(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.project_hub_get_filter_catalogs_v1(uuid, uuid)
  to service_role;

-- 2. public.project_hub_list_projects_v1
create or replace function public.project_hub_list_projects_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_search text default null,
  p_lifecycle_group text default 'ALL',
  p_priority_level text default null,
  p_province_id uuid default null,
  p_industrial_park_id uuid default null,
  p_manager_recruiter_id uuid default null,
  p_accountant_user_id uuid default null,
  p_missing_gps_only boolean default false,
  p_only_my_projects boolean default false,
  p_limit integer default 50,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_today_vn date := public.direct_entry_authorization_date();
  v_search_raw text := nullif(pg_catalog.btrim(coalesce(p_search, '')), '');
  v_search_folded text := null;
  v_lifecycle_group text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_lifecycle_group, 'ALL')));
  v_priority_level text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_priority_level, ''))), '');
  v_missing_gps_only boolean := coalesce(p_missing_gps_only, false);
  v_only_my_projects boolean := coalesce(p_only_my_projects, false);
  v_limit integer := coalesce(p_limit, 50);
  v_offset integer := coalesce(p_offset, 0);
  v_tl_team_id uuid := null;
  v_permissions jsonb;
  v_facets jsonb;
  v_items jsonb;
begin
  perform public.project_hub__internal_assert_internal_actor(p_auth_subject, p_app_user_id);

  if v_search_raw is not null then
    if pg_catalog.char_length(v_search_raw) > 120 or v_search_raw ~ '[\x00-\x1F\x7F]' then
      raise exception 'PROJECT_HUB_FILTER_INVALID' using errcode = '22023';
    end if;
    v_search_folded := nullif(public.crm__internal_fold_vietnamese(v_search_raw), '');
  end if;

  if v_lifecycle_group not in ('ALL', 'ACTIVE', 'PREPARING', 'INACTIVE_OR_CLOSED', 'PAUSED', 'CLOSED') then
    raise exception 'PROJECT_HUB_FILTER_INVALID' using errcode = '22023';
  end if;

  if v_priority_level is not null and v_priority_level not in ('URGENT', 'HIGH', 'NORMAL') then
    raise exception 'PROJECT_HUB_FILTER_INVALID' using errcode = '22023';
  end if;

  if v_limit < 1 or v_limit > 100 or v_offset < 0 then
    raise exception 'PROJECT_HUB_FILTER_INVALID' using errcode = '22023';
  end if;

  begin
    v_tl_team_id := public.direct_entry_assert_team_leader_current_team(
      p_auth_subject, p_app_user_id, null
    );
  exception
    when sqlstate '42501' then
      v_tl_team_id := null;
  end;

  v_permissions := public.project_hub__internal_resolve_permissions(
    p_auth_subject, p_app_user_id, null
  );

  -- Single CTE query: project base, facets, filtered slice, managers/accountants/counts (no N+1)
  with project_base as (
    select p.*,
           prov.display_name as default_province_name,
           ip.display_name as default_industrial_park_name,
           (p.location_latitude is not null and p.location_longitude is not null) as has_gps,
           (
             public.salary_advance__internal_is_effective_project_manager(p_app_user_id, p.project_id, v_today_vn)
             or exists (
               select 1
                 from public.vendor_finance_project_accountants pa
                where pa.project_id = p.project_id
                  and pa.accountant_user_id = p_app_user_id
                  and pa.valid_from <= v_today_vn
                  and (pa.valid_to is null or pa.valid_to > v_today_vn)
                  and (pa.valid_to is null or pa.valid_to > pa.valid_from)
             )
             or (
               v_tl_team_id is not null
               and exists (
                 select 1
                   from public.direct_entry_project_team_scopes s
                  where s.project_id = p.project_id
                    and s.team_id = v_tl_team_id
                    and s.valid_to is null
                    and s.revoked_at is null
                    and s.valid_from <= v_today_vn
               )
             )
           ) as is_my_project
      from public.direct_entry_projects p
      left join public.administrative_provinces prov
        on prov.province_id = p.default_province_id
      left join public.industrial_parks ip
        on ip.industrial_park_id = p.default_industrial_park_id
  ),
  filtered_projects as (
    select pb.*
      from project_base pb
     where (
       v_search_folded is null
       or pg_catalog.strpos(
            public.crm__internal_fold_vietnamese(
              pb.project_id
              || ' ' || pb.display_name
              || ' ' || coalesce(pb.customer_name, '')
              || ' ' || coalesce(pb.manufacturing_industry, '')
              || ' ' || coalesce(pb.default_province_name, '')
              || ' ' || coalesce(pb.default_industrial_park_name, '')
            ),
            v_search_folded
          ) > 0
     )
       and (
         v_lifecycle_group = 'ALL'
         or (v_lifecycle_group = 'ACTIVE' and pb.lifecycle_status = 'ACTIVE')
         or (v_lifecycle_group = 'PREPARING' and pb.lifecycle_status = 'PREPARING')
         or (v_lifecycle_group = 'PAUSED' and pb.lifecycle_status = 'PAUSED')
         or (v_lifecycle_group = 'CLOSED' and pb.lifecycle_status = 'CLOSED')
         or (v_lifecycle_group = 'INACTIVE_OR_CLOSED' and pb.lifecycle_status in ('PAUSED', 'CLOSED'))
       )
       and (v_priority_level is null or pb.priority_level = v_priority_level)
       and (p_province_id is null or pb.default_province_id = p_province_id)
       and (p_industrial_park_id is null or pb.default_industrial_park_id = p_industrial_park_id)
       and (
         p_manager_recruiter_id is null
         or exists (
           select 1
             from public.direct_entry_project_manager_assignments a
             join public.recruiters r
               on r.recruiter_id = a.manager_recruiter_id
            where a.project_id = pb.project_id
              and a.manager_recruiter_id = p_manager_recruiter_id
              and a.is_current = true
              and a.revoked_at is null
              and a.valid_to is null
              and a.valid_from <= v_today_vn
              and coalesce(r.active, false) = true
         )
       )
       and (
         p_accountant_user_id is null
         or exists (
           select 1
             from public.vendor_finance_project_accountants pa
            where pa.project_id = pb.project_id
              and pa.accountant_user_id = p_accountant_user_id
              and pa.valid_from <= v_today_vn
              and (pa.valid_to is null or pa.valid_to > v_today_vn)
              and (pa.valid_to is null or pa.valid_to > pa.valid_from)
         )
       )
       and (not v_missing_gps_only or not pb.has_gps)
       and (not v_only_my_projects or pb.is_my_project)
  ),
  paged_projects as (
    select fp.*
      from filtered_projects fp
     order by
       (case fp.lifecycle_status
          when 'ACTIVE' then 0
          when 'PREPARING' then 1
          when 'PAUSED' then 2
          else 3
        end) asc,
       (case fp.priority_level
          when 'URGENT' then 0
          when 'HIGH' then 1
          else 2
        end) asc,
       pg_catalog.lower(fp.display_name) asc,
       fp.project_id asc
     limit v_limit offset v_offset
  ),
  active_mgrs as (
    select a.project_id,
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'recruiter_id', a.manager_recruiter_id,
               'display_name', coalesce(
                 public.project_hub__internal_resolve_display_name(lnk.app_user_id, r.display_name),
                 r.display_name
               )
             )
             order by pg_catalog.lower(r.display_name) asc, a.manager_recruiter_id asc
           ) as managers_json
      from public.direct_entry_project_manager_assignments a
      join paged_projects pp
        on pp.project_id = a.project_id
      join public.recruiters r
        on r.recruiter_id = a.manager_recruiter_id
       and r.active = true
      left join lateral (
        select l.app_user_id
          from public.direct_entry_app_user_recruiter_links l
          join public.direct_entry_app_users u
            on u.app_user_id = l.app_user_id
         where l.recruiter_id = a.manager_recruiter_id
           and l.verified = true
           and l.is_current = true
           and not coalesce(l.suspended_by_account_disable, false)
           and l.valid_from <= v_today_vn
           and (l.valid_to is null or l.valid_to > v_today_vn)
           and u.enabled = true
         order by l.valid_from desc, l.link_id desc
         limit 1
      ) lnk on true
     where a.is_current = true
       and a.revoked_at is null
       and a.valid_to is null
       and a.valid_from <= v_today_vn
       and lnk.app_user_id is not null
     group by a.project_id
  ),
  active_accts as (
    select pa.project_id,
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'app_user_id', pa.accountant_user_id,
               'display_name', coalesce(
                 public.project_hub__internal_resolve_display_name(pa.accountant_user_id, u.display_name),
                 u.display_name,
                 pa.accountant_user_id::text
               )
             )
             order by pa.valid_from desc, pa.assignment_id asc
           ) as accountants_json
      from public.vendor_finance_project_accountants pa
      join paged_projects pp
        on pp.project_id = pa.project_id
      join public.direct_entry_app_users u
        on u.app_user_id = pa.accountant_user_id
     where pa.valid_from <= v_today_vn
       and (pa.valid_to is null or pa.valid_to > v_today_vn)
       and (pa.valid_to is null or pa.valid_to > pa.valid_from)
     group by pa.project_id
  ),
  team_counts as (
    select s.project_id,
           pg_catalog.count(*)::integer as active_team_count
      from public.direct_entry_project_team_scopes s
      join paged_projects pp
        on pp.project_id = s.project_id
      join public.teams t
        on t.team_id = s.team_id
       and t.active = true
     where s.valid_to is null
       and s.revoked_at is null
       and s.valid_from <= v_today_vn
     group by s.project_id
  ),
  worker_counts as (
    select de.project_id,
           pg_catalog.count(*)::integer as active_on_worker_count
      from public.direct_entries de
      join paged_projects pp
        on pp.project_id = de.project_id
      join public.direct_entry_submissions sub
        on sub.submission_id = de.submission_id
       and sub.state = 'SUBMITTED'
      join lateral (
        select ev.status
          from public.direct_entry_employment_status_events ev
         where ev.entry_id = de.entry_id
           and not exists (
             select 1
               from public.direct_entry_employment_status_events r
              where r.supersedes_event_id = ev.event_id
           )
         order by ev.effective_date desc, ev.version desc, ev.applied_at desc, ev.event_id desc
         limit 1
      ) st on st.status = 'ON'
     where de.deleted_at is null
       and de.voided_at is null
     group by de.project_id
  ),
  brief_counts as (
    select b.project_id,
           pg_catalog.count(*) filter (where b.status = 'PUBLISHED')::integer as published_brief_count
      from public.recruitment_project_briefs b
      join paged_projects pp
        on pp.project_id = b.project_id
     group by b.project_id
  ),
  facet_agg as (
    select pg_catalog.count(*)::integer as total_count,
           pg_catalog.count(*) filter (where pb.lifecycle_status = 'ACTIVE')::integer as active_count,
           pg_catalog.count(*) filter (where pb.lifecycle_status = 'PREPARING')::integer as preparing_count,
           pg_catalog.count(*) filter (where pb.lifecycle_status = 'PAUSED')::integer as paused_count,
           pg_catalog.count(*) filter (where pb.lifecycle_status = 'CLOSED')::integer as closed_count,
           pg_catalog.count(*) filter (where pb.lifecycle_status in ('PAUSED', 'CLOSED'))::integer as inactive_or_closed_count,
           pg_catalog.count(*) filter (where pb.is_my_project)::integer as my_projects_count,
           pg_catalog.count(*) filter (where not pb.has_gps)::integer as missing_gps_count,
           (select pg_catalog.count(*)::integer from filtered_projects) as filtered_count,
           (select pg_catalog.count(*)::integer from paged_projects) as page_count
      from project_base pb
  ),
  items_agg as (
    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'project_id', pp.project_id,
                 'display_name', pp.display_name,
                 'active', pp.active,
                 'version', pp.version,
                 'lifecycle_status', pp.lifecycle_status,
                 'priority_level', pp.priority_level,
                 'customer_name', pp.customer_name,
                 'manufacturing_industry', pp.manufacturing_industry,
                 'default_province_id', pp.default_province_id,
                 'default_province_name', pp.default_province_name,
                 'default_industrial_park_id', pp.default_industrial_park_id,
                 'default_industrial_park_name', pp.default_industrial_park_name,
                 'rehire_policy', pp.rehire_policy,
                 'rehire_cooldown_days', pp.rehire_cooldown_days,
                 'has_gps', pp.has_gps,
                 'location_address', pp.location_address,
                 'location_radius_meters', pp.location_radius_meters,
                 'location_confirmed_at', public.project_hub__internal_iso_utc(pp.location_confirmed_at),
                 'active_managers', coalesce(am.managers_json, '[]'::jsonb),
                 'active_accountants', coalesce(aa.accountants_json, '[]'::jsonb),
                 'active_team_count', coalesce(tc.active_team_count, 0),
                 'active_on_worker_count', coalesce(wc.active_on_worker_count, 0),
                 'published_brief_count', coalesce(bc.published_brief_count, 0),
                 'is_my_project', pp.is_my_project,
                 'updated_at', public.project_hub__internal_iso_utc(pp.updated_at)
               )
               order by
                 (case pp.lifecycle_status
                    when 'ACTIVE' then 0
                    when 'PREPARING' then 1
                    when 'PAUSED' then 2
                    else 3
                  end) asc,
                 (case pp.priority_level
                    when 'URGENT' then 0
                    when 'HIGH' then 1
                    else 2
                  end) asc,
                 pg_catalog.lower(pp.display_name) asc,
                 pp.project_id asc
             ),
             '[]'::jsonb
           ) as items_json
      from paged_projects pp
      left join active_mgrs am on am.project_id = pp.project_id
      left join active_accts aa on aa.project_id = pp.project_id
      left join team_counts tc on tc.project_id = pp.project_id
      left join worker_counts wc on wc.project_id = pp.project_id
      left join brief_counts bc on bc.project_id = pp.project_id
  )
  select pg_catalog.jsonb_build_object(
           'total_count', fa.total_count,
           'active_count', fa.active_count,
           'preparing_count', fa.preparing_count,
           'paused_count', fa.paused_count,
           'closed_count', fa.closed_count,
           'inactive_or_closed_count', fa.inactive_or_closed_count,
           'my_projects_count', fa.my_projects_count,
           'missing_gps_count', fa.missing_gps_count,
           'filtered_count', fa.filtered_count,
           'limit', v_limit,
           'offset', v_offset,
           'has_more', ((v_offset + fa.page_count) < fa.filtered_count)
         ),
         ia.items_json
    into v_facets, v_items
    from facet_agg fa
    cross join items_agg ia;

  return pg_catalog.jsonb_build_object(
    'facets', v_facets,
    'permissions', v_permissions,
    'items', v_items
  );
end;
$function$;

revoke all on function public.project_hub_list_projects_v1(
  uuid, uuid, text, text, text, uuid, uuid, uuid, uuid, boolean, boolean, integer, integer
) from public, anon, authenticated, service_role;
grant execute on function public.project_hub_list_projects_v1(
  uuid, uuid, text, text, text, uuid, uuid, uuid, uuid, boolean, boolean, integer, integer
) to service_role;

-- 3. public.project_hub_get_project_detail_v1
create or replace function public.project_hub_get_project_detail_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_project_id text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_today_vn date := public.direct_entry_authorization_date();
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_project public.direct_entry_projects%rowtype;
  v_prov_code text := null;
  v_prov_name text := null;
  v_park_code text := null;
  v_park_name text := null;
  v_first_rev_at timestamptz := null;
  v_permissions jsonb;
  v_profile jsonb;
  v_managers jsonb := '[]'::jsonb;
  v_accountants jsonb := '[]'::jsonb;
  v_next_acct_version integer := 1;
  v_team_scopes jsonb := '[]'::jsonb;
  v_organization jsonb;
  v_workforce_summary jsonb := null;
  v_recruitment_crm_summary jsonb;
  v_finance_summary jsonb := null;
begin
  perform public.project_hub__internal_assert_internal_actor(p_auth_subject, p_app_user_id);

  if v_project_id is null then
    raise exception 'PROJECT_NOT_FOUND' using errcode = 'P0002';
  end if;

  select p.*
    into v_project
    from public.direct_entry_projects p
   where p.project_id = v_project_id;

  if not found then
    raise exception 'PROJECT_NOT_FOUND' using errcode = 'P0002';
  end if;

  select prov.province_code, prov.display_name
    into v_prov_code, v_prov_name
    from public.administrative_provinces prov
   where prov.province_id = v_project.default_province_id;

  select ip.industrial_park_code, ip.display_name
    into v_park_code, v_park_name
    from public.industrial_parks ip
   where ip.industrial_park_id = v_project.default_industrial_park_id;

  select min(r.created_at)
    into v_first_rev_at
    from public.direct_entry_project_revisions r
   where r.project_id = v_project.project_id;

  v_permissions := public.project_hub__internal_resolve_permissions(
    p_auth_subject, p_app_user_id, v_project.project_id
  );

  v_profile := pg_catalog.jsonb_build_object(
    'project_id', v_project.project_id,
    'display_name', v_project.display_name,
    'active', v_project.active,
    'version', v_project.version,
    'lifecycle_status', v_project.lifecycle_status,
    'priority_level', v_project.priority_level,
    'customer_name', v_project.customer_name,
    'manufacturing_industry', v_project.manufacturing_industry,
    'default_province_id', v_project.default_province_id,
    'default_province_code', v_prov_code,
    'default_province_name', v_prov_name,
    'default_industrial_park_id', v_project.default_industrial_park_id,
    'default_industrial_park_code', v_park_code,
    'default_industrial_park_name', v_park_name,
    'rehire_policy', v_project.rehire_policy,
    'rehire_cooldown_days', v_project.rehire_cooldown_days,
    'operational_notes', v_project.operational_notes,
    'location', case
      when v_project.location_latitude is not null and v_project.location_longitude is not null then
        pg_catalog.jsonb_build_object(
          'address', v_project.location_address,
          'latitude', v_project.location_latitude::double precision,
          'longitude', v_project.location_longitude::double precision,
          'radius_meters', v_project.location_radius_meters,
          'confirmed_at', public.project_hub__internal_iso_utc(v_project.location_confirmed_at),
          'confirmed_by_user_id', v_project.location_confirmed_by_user_id,
          'confirmed_by_display_name', case
            when v_project.location_confirmed_by_user_id is not null
              then public.project_hub__internal_resolve_display_name(v_project.location_confirmed_by_user_id, null)
            else null
          end
        )
      else null
    end,
    'created_at', public.project_hub__internal_iso_utc(coalesce(v_first_rev_at, v_project.updated_at)),
    'updated_at', public.project_hub__internal_iso_utc(v_project.updated_at)
  );

  -- Organization: PMs, Accountants, Team Scopes
  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'assignment_id', a.assignment_id,
               'project_id', a.project_id,
               'project_version', v_project.version,
               'manager_recruiter_id', a.manager_recruiter_id,
               'display_name', coalesce(
                 public.project_hub__internal_resolve_display_name(lnk.app_user_id, r.display_name),
                 r.display_name
               ),
               'personnel_code', r.personnel_code,
               'personnel_position', r.personnel_position,
               'valid_from', a.valid_from::text,
               'valid_to', case when a.valid_to is null then null else a.valid_to::text end,
               'effective', (
                 a.is_current = true
                 and a.revoked_at is null
                 and a.valid_to is null
                 and a.valid_from <= v_today_vn
                 and coalesce(r.active, false) = true
                 and lnk.app_user_id is not null
               ),
               'version', a.version,
               'revoked_at', public.project_hub__internal_iso_utc(a.revoked_at),
               'created_at', public.project_hub__internal_iso_utc(a.created_at),
               'updated_at', public.project_hub__internal_iso_utc(a.updated_at)
             )
             order by (a.is_current and a.revoked_at is null) desc, a.valid_from desc, a.assignment_id asc
           ),
           '[]'::jsonb
         )
    into v_managers
    from public.direct_entry_project_manager_assignments a
    left join public.recruiters r
      on r.recruiter_id = a.manager_recruiter_id
    left join lateral (
      select l.app_user_id
        from public.direct_entry_app_user_recruiter_links l
        join public.direct_entry_app_users u
          on u.app_user_id = l.app_user_id
       where l.recruiter_id = a.manager_recruiter_id
         and l.verified = true
         and l.is_current = true
         and not coalesce(l.suspended_by_account_disable, false)
         and l.valid_from <= v_today_vn
         and (l.valid_to is null or l.valid_to > v_today_vn)
         and u.enabled = true
         and u.auth_subject is not null
       order by l.valid_from desc, l.link_id desc
       limit 1
    ) lnk on true
   where a.project_id = v_project.project_id;

  select coalesce(max(pa.version), 0)::integer + 1
    into v_next_acct_version
    from public.vendor_finance_project_accountants pa
   where pa.project_id = v_project.project_id;

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'assignment_id', pa.assignment_id,
               'project_id', pa.project_id,
               'version', pa.version,
               'accountant_user_id', pa.accountant_user_id,
               'display_name', coalesce(
                 public.project_hub__internal_resolve_display_name(pa.accountant_user_id, u.display_name),
                 u.display_name,
                 pa.accountant_user_id::text
               ),
               'employee_code', per.employee_code,
               'in_accounting_department', public.org_department__internal_has_active_membership(
                 pa.accountant_user_id, 'ACCOUNTING', v_today_vn
               ),
               'valid_from', pa.valid_from::text,
               'valid_to', case when pa.valid_to is null then null else pa.valid_to::text end,
               'state', case
                 when pa.valid_to is not null and pa.valid_to = pa.valid_from then 'CANCELLED'
                 when pa.valid_to is not null and pa.valid_to <= v_today_vn then 'ENDED'
                 when pa.valid_from > v_today_vn then 'SCHEDULED'
                 else 'ACTIVE'
               end,
               'ended_at', public.project_hub__internal_iso_utc(pa.ended_at),
               'created_at', public.project_hub__internal_iso_utc(pa.created_at),
               'updated_at', public.project_hub__internal_iso_utc(pa.updated_at)
             )
             order by (pa.valid_to is null) desc, pa.valid_from desc, pa.version desc, pa.assignment_id asc
           ),
           '[]'::jsonb
         )
    into v_accountants
    from public.vendor_finance_project_accountants pa
    join public.direct_entry_app_users u
      on u.app_user_id = pa.accountant_user_id
    left join lateral (
      select p.employee_code
        from public.organization_account_person_links l
        join public.organization_persons p
          on p.person_id = l.person_id
       where l.app_user_id = pa.accountant_user_id
         and l.ended_at is null
         and l.started_at <= v_now
       order by l.started_at desc, l.link_id desc
       limit 1
    ) per on true
   where pa.project_id = v_project.project_id;

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'mapping_id', s.mapping_id,
               'project_id', s.project_id,
               'team_id', s.team_id,
               'team_code', t.code,
               'team_display_name', t.display_name,
               'team_active', t.active,
               'valid_from', s.valid_from::text,
               'valid_to', case when s.valid_to is null then null else s.valid_to::text end,
               'is_current', s.is_current,
               'effective', (s.is_current and s.revoked_at is null and v_project.active and t.active),
               'version', s.version,
               'revoked_at', public.project_hub__internal_iso_utc(s.revoked_at),
               'created_at', public.project_hub__internal_iso_utc(s.created_at),
               'updated_at', public.project_hub__internal_iso_utc(s.updated_at)
             )
             order by (s.valid_to is null and s.revoked_at is null) desc, s.valid_from desc, pg_catalog.lower(t.display_name) asc, s.mapping_id asc
           ),
           '[]'::jsonb
         )
    into v_team_scopes
    from public.direct_entry_project_team_scopes s
    join public.teams t
      on t.team_id = s.team_id
   where s.project_id = v_project.project_id;

  v_organization := pg_catalog.jsonb_build_object(
    'managers', v_managers,
    'accountants', v_accountants,
    'next_accountant_version', v_next_acct_version,
    'team_scopes', v_team_scopes
  );

  -- Workforce Summary (0-PII, STRICTLY null unless can_view_workforce_stats)
  if coalesce((v_permissions->>'can_view_workforce_stats')::boolean, false) then
    declare
      v_active_on integer := 0;
      v_unconfirmed integer := 0;
      v_off_count integer := 0;
      v_pending_confirm integer := 0;
      v_hrp_self_on integer := 0;
      v_hrp_ads_on integer := 0;
      v_hrp_ctv_on integer := 0;
      v_vendor_on integer := 0;
      v_temp_loan_in_on integer := 0;
      v_temp_loan_out_on integer := 0;
      v_hired_30d integer := 0;
      v_off_30d integer := 0;
      v_early_off_7d integer := 0;
      v_avg_off_lag double precision := null;
      v_missing_checkout_7d integer := 0;
      v_mid_shift_7d integer := 0;
      v_open_shift_7d integer := 0;
      v_out_of_radius_7d integer := 0;
      v_att_anomalies_7d integer := 0;
    begin
      with entry_current as (
        select de.entry_id,
               de.provider_type,
               de.collaborator_id,
               de.is_ads_lead,
               de.assignment_kind,
               de.loan_rejected_at,
               de.intake_confirmation_status,
               de.intake_confirmed_at,
               de.first_work_date,
               st.status as current_status
          from public.direct_entries de
          join public.direct_entry_submissions sub
            on sub.submission_id = de.submission_id
           and sub.state = 'SUBMITTED'
          left join lateral (
            select ev.status
              from public.direct_entry_employment_status_events ev
             where ev.entry_id = de.entry_id
               and not exists (
                 select 1
                   from public.direct_entry_employment_status_events r
                  where r.supersedes_event_id = ev.event_id
               )
             order by ev.effective_date desc, ev.version desc, ev.applied_at desc, ev.event_id desc
             limit 1
          ) st on true
         where de.project_id = v_project.project_id
           and de.deleted_at is null
           and de.voided_at is null
      )
      select pg_catalog.count(*) filter (where ec.current_status = 'ON')::integer,
             pg_catalog.count(*) filter (where ec.current_status = 'UNCONFIRMED')::integer,
             pg_catalog.count(*) filter (where ec.current_status = 'OFF')::integer,
             pg_catalog.count(*) filter (where ec.intake_confirmation_status = 'PENDING')::integer,
             pg_catalog.count(*) filter (
               where ec.current_status = 'ON'
                 and ec.assignment_kind = 'STANDARD'
                 and ec.provider_type = 'hrp'
                 and ec.collaborator_id is null
                 and not coalesce(ec.is_ads_lead, false)
             )::integer,
             pg_catalog.count(*) filter (
               where ec.current_status = 'ON'
                 and ec.assignment_kind = 'STANDARD'
                 and ec.provider_type = 'hrp'
                 and ec.collaborator_id is null
                 and coalesce(ec.is_ads_lead, false) = true
             )::integer,
             pg_catalog.count(*) filter (
               where ec.current_status = 'ON'
                 and ec.assignment_kind = 'STANDARD'
                 and ec.provider_type = 'hrp'
                 and ec.collaborator_id is not null
             )::integer,
             pg_catalog.count(*) filter (
               where ec.current_status = 'ON'
                 and ec.provider_type = 'vendor'
             )::integer,
             pg_catalog.count(*) filter (
               where ec.current_status = 'ON'
                 and ec.assignment_kind = 'TEMPORARY_LOAN'
                 and ec.loan_rejected_at is null
             )::integer,
             pg_catalog.count(*) filter (
               where ec.intake_confirmation_status = 'CONFIRMED'
                 and coalesce((ec.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, ec.first_work_date)
                     between (v_today_vn - 30) and v_today_vn
             )::integer
        into v_active_on, v_unconfirmed, v_off_count, v_pending_confirm,
             v_hrp_self_on, v_hrp_ads_on, v_hrp_ctv_on, v_vendor_on,
             v_temp_loan_in_on, v_hired_30d
        from entry_current ec;

      select pg_catalog.count(*)::integer
        into v_temp_loan_out_on
        from public.direct_entries out_e
        join public.direct_entry_submissions out_sub
          on out_sub.submission_id = out_e.submission_id
         and out_sub.state = 'SUBMITTED'
        join public.direct_entries home_e
          on home_e.entry_id = out_e.loan_home_entry_id
         and home_e.project_id = v_project.project_id
         and home_e.deleted_at is null
         and home_e.voided_at is null
        join lateral (
          select ev.status
            from public.direct_entry_employment_status_events ev
           where ev.entry_id = out_e.entry_id
             and not exists (
               select 1
                 from public.direct_entry_employment_status_events r
                where r.supersedes_event_id = ev.event_id
             )
           order by ev.effective_date desc, ev.version desc, ev.applied_at desc, ev.event_id desc
           limit 1
        ) st on st.status = 'ON'
       where out_e.assignment_kind = 'TEMPORARY_LOAN'
         and out_e.loan_rejected_at is null
         and out_e.project_id <> v_project.project_id
         and out_e.deleted_at is null
         and out_e.voided_at is null;

      select pg_catalog.count(distinct ev.entry_id) filter (
               where ev.effective_date between (v_today_vn - 30) and v_today_vn
             )::integer,
             pg_catalog.count(distinct ev.entry_id) filter (
               where ev.effective_date between (v_today_vn - 30) and v_today_vn
                 and (ev.effective_date - de.first_work_date) < 7
             )::integer,
             pg_catalog.round(
               pg_catalog.avg(((ev.applied_at at time zone 'Asia/Ho_Chi_Minh')::date - ev.effective_date)::numeric)
                 filter (where ev.effective_date between (v_today_vn - 60) and v_today_vn),
               2
             )::double precision
        into v_off_30d, v_early_off_7d, v_avg_off_lag
        from public.direct_entry_employment_status_events ev
        join public.direct_entries de
          on de.entry_id = ev.entry_id
        join public.direct_entry_submissions sub
          on sub.submission_id = de.submission_id
         and sub.state = 'SUBMITTED'
       where de.project_id = v_project.project_id
         and de.deleted_at is null
         and de.voided_at is null
         and ev.status = 'OFF'
         and not exists (
           select 1
             from public.direct_entry_employment_status_events r
            where r.supersedes_event_id = ev.event_id
         );

      select pg_catalog.count(*) filter (where wr.shift_status = 'MISSING_CHECKOUT')::integer,
             pg_catalog.count(*) filter (where wr.shift_status = 'PROJECT_CHANGED_MID_SHIFT')::integer,
             pg_catalog.count(*) filter (where wr.shift_status = 'OPEN')::integer
        into v_missing_checkout_7d, v_mid_shift_7d, v_open_shift_7d
        from public.worker_attendance__internal_reconciliation_rows(
          v_now,
          v_today_vn,
          v_today_vn - 7,
          v_today_vn,
          true,
          array[]::text[],
          array[]::uuid[],
          array[]::uuid[],
          v_project.project_id,
          null,
          null,
          16
        ) wr;

      select pg_catalog.count(*)::integer
        into v_out_of_radius_7d
        from public.worker_attendance_events wae
       where wae.project_id = v_project.project_id
         and wae.shift_business_date between (v_today_vn - 7) and v_today_vn
         and wae.distance_meters_exact > wae.radius_meters_used::double precision;

      v_att_anomalies_7d := v_missing_checkout_7d + v_mid_shift_7d + v_out_of_radius_7d;

      v_workforce_summary := pg_catalog.jsonb_build_object(
        'active_on_count', v_active_on,
        'unconfirmed_count', v_unconfirmed,
        'off_count', v_off_count,
        'pending_confirm_count', v_pending_confirm,
        'channel_split', pg_catalog.jsonb_build_object(
          'hrp_self_on', v_hrp_self_on,
          'hrp_ads_on', v_hrp_ads_on,
          'hrp_ctv_on', v_hrp_ctv_on,
          'vendor_on', v_vendor_on,
          'temp_loan_in_on', v_temp_loan_in_on,
          'temp_loan_out_on', v_temp_loan_out_on
        ),
        'hired_30d_count', v_hired_30d,
        'off_30d_count', v_off_30d,
        'early_off_lt_7d_30d_count', v_early_off_7d,
        'avg_off_reporting_lag_days_60d', v_avg_off_lag,
        'attendance_anomalies_7d', v_att_anomalies_7d,
        'attendance_anomalies_breakdown', pg_catalog.jsonb_build_object(
          'missing_checkout_count', v_missing_checkout_7d,
          'project_changed_mid_shift_count', v_mid_shift_7d,
          'out_of_radius_count', v_out_of_radius_7d,
          'open_shift_count', v_open_shift_7d
        )
      );
    end;
  end if;

  -- Recruitment & CRM Summary (0-PII)
  declare
    v_pub_briefs integer := 0;
    v_withdrawn_briefs integer := 0;
    v_total_apps integer := 0;
    v_unread_apps integer := 0;
    v_crm_open_total integer := 0;
    v_crm_new integer := 0;
    v_crm_contacting integer := 0;
    v_crm_interview integer := 0;
    v_crm_converted integer := 0;
    v_crm_closed_no_conv integer := 0;
    v_crm_waiting_entry integer := 0;
    v_crm_pending_reconcile integer := 0;
    v_crm_active_desired integer := 0;
    v_crm_open_disputes integer := 0;
    v_briefs_json jsonb := '[]'::jsonb;
  begin
    select pg_catalog.count(*) filter (where b.status = 'PUBLISHED')::integer,
           pg_catalog.count(*) filter (where b.status = 'WITHDRAWN')::integer
      into v_pub_briefs, v_withdrawn_briefs
      from public.recruitment_project_briefs b
     where b.project_id = v_project.project_id;

    select pg_catalog.count(*)::integer,
           pg_catalog.count(*) filter (where a.read_at is null)::integer
      into v_total_apps, v_unread_apps
      from public.recruitment_job_applications a
      join public.recruitment_project_briefs b
        on b.brief_id = a.brief_id
     where b.project_id = v_project.project_id;

    select pg_catalog.count(*) filter (where cc.queue_state in ('QUEUED', 'ASSIGNED') and not coalesce(cc.archived_to_stop_care, false))::integer,
           pg_catalog.count(*) filter (where cc.stage = 'NEW')::integer,
           pg_catalog.count(*) filter (where cc.stage = 'CONTACTING')::integer,
           pg_catalog.count(*) filter (where cc.stage = 'INTERVIEW_SCHEDULED')::integer,
           pg_catalog.count(*) filter (where cc.stage = 'CONVERTED')::integer,
           pg_catalog.count(*) filter (where cc.stage = 'CLOSED_NO_CONVERT')::integer
      into v_crm_open_total, v_crm_new, v_crm_contacting,
           v_crm_interview, v_crm_converted, v_crm_closed_no_conv
      from public.crm_care_cycles cc
     where cc.target_project_id = v_project.project_id;

    select pg_catalog.count(*) filter (where cv.status = 'WAITING_ENTRY')::integer,
           pg_catalog.count(*) filter (where cv.status = 'PENDING_RECONCILE')::integer
      into v_crm_waiting_entry, v_crm_pending_reconcile
      from public.crm_conversions cv
      left join public.crm_care_cycles cc
        on cc.care_cycle_id = cv.care_cycle_id
     where cv.target_project_id = v_project.project_id
        or cc.target_project_id = v_project.project_id;

    select pg_catalog.count(distinct cc.care_cycle_id)::integer
      into v_crm_active_desired
      from public.crm_care_cycles cc
      join public.crm_contacts ct
        on ct.contact_id = cc.contact_id
     where cc.queue_state in ('QUEUED', 'ASSIGNED')
       and not coalesce(cc.archived_to_stop_care, false)
       and (
         cc.target_project_id = v_project.project_id
         or ct.desired_project_id = v_project.project_id
       );

    select pg_catalog.count(*)::integer
      into v_crm_open_disputes
      from public.crm_attribution_disputes d
      join public.direct_entries de
        on de.entry_id = d.entry_id
     where d.status = 'OPEN'
       and de.project_id = v_project.project_id
       and de.deleted_at is null
       and de.voided_at is null;

    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'brief_id', b.brief_id,
                 'status', b.status,
                 'version', b.version,
                 'customer_name', b.customer_name,
                 'shift_pattern', b.shift_pattern,
                 'expected_headcount', b.expected_headcount,
                 'base_salary_vnd', b.base_salary_vnd,
                 'average_income_min_vnd', b.average_income_min_vnd,
                 'average_income_max_vnd', b.average_income_max_vnd,
                 'industrial_park_id', b.industrial_park_id,
                 'industrial_park_name', ip.display_name,
                 'published_at', public.project_hub__internal_iso_utc(b.published_at),
                 'updated_at', public.project_hub__internal_iso_utc(b.updated_at),
                 'withdrawn_at', public.project_hub__internal_iso_utc(b.withdrawn_at),
                 'application_count', coalesce(app_cnt.total_count, 0),
                 'unread_application_count', coalesce(app_cnt.unread_count, 0)
               )
               order by (b.status = 'PUBLISHED') desc, b.published_at desc, b.brief_id desc
             ),
             '[]'::jsonb
           )
      into v_briefs_json
      from (
        select b0.*
          from public.recruitment_project_briefs b0
         where b0.project_id = v_project.project_id
         order by (b0.status = 'PUBLISHED') desc, b0.published_at desc, b0.brief_id desc
         limit 50
      ) b
      join public.industrial_parks ip
        on ip.industrial_park_id = b.industrial_park_id
      left join lateral (
        select pg_catalog.count(*)::integer as total_count,
               pg_catalog.count(*) filter (where a.read_at is null)::integer as unread_count
          from public.recruitment_job_applications a
         where a.brief_id = b.brief_id
      ) app_cnt on true;

    v_recruitment_crm_summary := pg_catalog.jsonb_build_object(
      'published_brief_count', v_pub_briefs,
      'withdrawn_brief_count', v_withdrawn_briefs,
      'total_applications_count', v_total_apps,
      'unread_applications_count', v_unread_apps,
      'crm_funnel', pg_catalog.jsonb_build_object(
        'open_total', v_crm_open_total,
        'new_count', v_crm_new,
        'contacting_count', v_crm_contacting,
        'interview_scheduled_count', v_crm_interview,
        'converted_count', v_crm_converted,
        'closed_no_convert_count', v_crm_closed_no_conv,
        'waiting_entry_handoffs_count', v_crm_waiting_entry,
        'pending_reconcile_conversions', v_crm_pending_reconcile,
        'active_desired_leads_count', v_crm_active_desired,
        'open_attribution_disputes_count', v_crm_open_disputes
      ),
      'briefs', v_briefs_json
    );
  end;

  -- Finance Summary (STRICTLY null unless can_view_finance_summary)
  if coalesce((v_permissions->>'can_view_finance_summary')::boolean, false) then
    declare
      v_total_payable_num numeric := 0::numeric;
      v_total_advance_num numeric := 0::numeric;
      v_net_balance_num numeric := 0::numeric;
      v_overdue_payable_num numeric := 0::numeric;
      v_overdue_entry_count integer := 0;
      v_due_today_payable_num numeric := 0::numeric;
      v_due_today_entry_count integer := 0;
      v_open_periods jsonb := '[]'::jsonb;
      v_sa_open_count integer := 0;
      v_sa_open_vnd numeric := 0::numeric;
      v_sa_approved_count integer := 0;
      v_sa_approved_vnd numeric := 0::numeric;
      v_sa_pending_evidence integer := 0;
    begin
      with project_subledgers as (
        select distinct e.partner_kind,
               coalesce(e.vendor_id, e.collaborator_id) as partner_id,
               e.ledger_scope,
               e.project_id,
               e.responsible_accountant_user_id as accountant_ref,
               e.contract_type
          from public.vendor_finance_entries e
         where e.project_id = v_project.project_id
      ),
      subledger_balances as (
        select ps.*,
               coalesce(lat.balance_after_minor, 0)::bigint as current_balance_minor
          from project_subledgers ps
          left join lateral (
            select e.balance_after_minor
              from public.vendor_finance_entries e
             where e.partner_kind = ps.partner_kind
               and coalesce(e.vendor_id, e.collaborator_id) = ps.partner_id
               and e.ledger_scope = ps.ledger_scope
               and e.project_id is not distinct from ps.project_id
               and e.responsible_accountant_user_id is not distinct from ps.accountant_ref
               and e.contract_type = ps.contract_type
             order by e.vendor_sequence desc
             limit 1
          ) lat on true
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
               e.amount_minor,
               e.balance_delta_minor,
               e.effective_date,
               e.due_date
          from public.vendor_finance_entries e
         where e.project_id = v_project.project_id
           and e.effective_date <= v_today_vn
           and e.entry_type <> 'REVERSAL'
           and not exists (
             select 1
               from public.vendor_finance_entries rev
              where rev.reverses_entry_id = e.entry_id
                and rev.effective_date <= v_today_vn
           )
      ),
      subledger_reductions as (
        select ae.partner_kind,
               ae.partner_id,
               ae.ledger_scope,
               ae.project_id,
               ae.accountant_ref,
               ae.contract_type,
               coalesce(sum(ae.amount_minor::numeric) filter (where ae.balance_delta_minor < 0), 0::numeric) as total_reduction_num
          from active_entries ae
         group by ae.partner_kind, ae.partner_id, ae.ledger_scope, ae.project_id, ae.accountant_ref, ae.contract_type
      ),
      charge_fifo as (
        select ae.entry_id,
               ae.due_date,
               (
                 ae.amount_minor::numeric - greatest(
                   0::numeric,
                   least(
                     ae.amount_minor::numeric,
                     coalesce(sr.total_reduction_num, 0::numeric) - (
                       sum(ae.amount_minor::numeric) over (
                         partition by ae.partner_kind, ae.partner_id, ae.ledger_scope, ae.project_id, ae.accountant_ref, ae.contract_type
                         order by ae.effective_date asc, ae.vendor_sequence asc
                         rows between unbounded preceding and current row
                       ) - ae.amount_minor::numeric
                     )
                   )
                 )
               ) as remaining_payable_num
          from active_entries ae
          left join subledger_reductions sr
            on sr.partner_kind = ae.partner_kind
           and sr.partner_id = ae.partner_id
           and sr.ledger_scope = ae.ledger_scope
           and sr.project_id is not distinct from ae.project_id
           and sr.accountant_ref is not distinct from ae.accountant_ref
           and sr.contract_type = ae.contract_type
         where ae.balance_delta_minor > 0
      )
      select coalesce((select sum(sb.current_balance_minor::numeric) from subledger_balances sb where sb.current_balance_minor > 0), 0::numeric),
             coalesce((select sum((-sb.current_balance_minor::numeric)) from subledger_balances sb where sb.current_balance_minor < 0), 0::numeric),
             coalesce((select sum(sb.current_balance_minor::numeric) from subledger_balances sb), 0::numeric),
             coalesce((select sum(cf.remaining_payable_num) from charge_fifo cf where cf.remaining_payable_num > 0 and cf.due_date is not null and cf.due_date < v_today_vn), 0::numeric),
             coalesce((select pg_catalog.count(*)::integer from charge_fifo cf where cf.remaining_payable_num > 0 and cf.due_date is not null and cf.due_date < v_today_vn), 0),
             coalesce((select sum(cf.remaining_payable_num) from charge_fifo cf where cf.remaining_payable_num > 0 and cf.due_date = v_today_vn), 0::numeric),
             coalesce((select pg_catalog.count(*)::integer from charge_fifo cf where cf.remaining_payable_num > 0 and cf.due_date = v_today_vn), 0)
        into v_total_payable_num, v_total_advance_num, v_net_balance_num,
             v_overdue_payable_num, v_overdue_entry_count,
             v_due_today_payable_num, v_due_today_entry_count;

      select coalesce(
               pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object(
                   'period_id', fp.period_id,
                   'period_code', fp.period_code,
                   'label', fp.label,
                   'start_date', fp.start_date::text,
                   'end_date', fp.end_date::text,
                   'status', fp.status
                 )
                 order by fp.start_date asc, fp.period_id asc
               ),
               '[]'::jsonb
             )
        into v_open_periods
        from public.finance_accounting_periods fp
       where fp.status = 'OPEN';

      select pg_catalog.count(*) filter (where r.request_state in ('OPEN', 'NEEDS_INFO'))::integer,
             coalesce(sum(r.requested_amount_vnd::numeric) filter (where r.request_state in ('OPEN', 'NEEDS_INFO')), 0::numeric),
             pg_catalog.count(*) filter (where r.request_state = 'APPROVED')::integer,
             coalesce(sum(r.requested_amount_vnd::numeric) filter (where r.request_state = 'APPROVED'), 0::numeric),
             pg_catalog.count(*) filter (
               where r.request_state = 'APPROVED'
                 and r.evidence_review_state in ('NOT_UPLOADED', 'RETAKE_REQUIRED')
             )::integer
        into v_sa_open_count, v_sa_open_vnd,
             v_sa_approved_count, v_sa_approved_vnd,
             v_sa_pending_evidence
        from public.salary_advance_requests r
       where r.project_id = v_project.project_id;

      v_finance_summary := pg_catalog.jsonb_build_object(
        'total_payable_minor', pg_catalog.trunc(v_total_payable_num, 0)::text,
        'total_advance_minor', pg_catalog.trunc(v_total_advance_num, 0)::text,
        'net_balance_minor', pg_catalog.trunc(v_net_balance_num, 0)::text,
        'overdue_payable_minor', pg_catalog.trunc(v_overdue_payable_num, 0)::text,
        'overdue_entry_count', v_overdue_entry_count,
        'due_today_payable_minor', pg_catalog.trunc(v_due_today_payable_num, 0)::text,
        'due_today_entry_count', v_due_today_entry_count,
        'open_periods', v_open_periods,
        'salary_advance_summary', pg_catalog.jsonb_build_object(
          'open_count', v_sa_open_count,
          'open_amount_vnd', pg_catalog.trunc(v_sa_open_vnd, 0)::text,
          'approved_count', v_sa_approved_count,
          'approved_amount_vnd', pg_catalog.trunc(v_sa_approved_vnd, 0)::text,
          'pending_evidence_count', v_sa_pending_evidence
        )
      );
    end;
  end if;

  return pg_catalog.jsonb_build_object(
    'profile', v_profile,
    'permissions', v_permissions,
    'organization', v_organization,
    'workforce_summary', v_workforce_summary,
    'recruitment_crm_summary', v_recruitment_crm_summary,
    'finance_summary', v_finance_summary
  );
end;
$function$;

revoke all on function public.project_hub_get_project_detail_v1(uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.project_hub_get_project_detail_v1(uuid, uuid, text)
  to service_role;

-- 4. public.project_hub_create_project_v1
create or replace function public.project_hub_create_project_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_project_id text,
  p_display_name text,
  p_lifecycle_status text default 'ACTIVE',
  p_priority_level text default 'NORMAL',
  p_customer_name text default null,
  p_manufacturing_industry text default null,
  p_default_province_id uuid default null,
  p_default_industrial_park_id uuid default null,
  p_rehire_policy text default 'ALLOWED',
  p_rehire_cooldown_days integer default null,
  p_operational_notes text default null,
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
  v_authority text;
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_display_name text := nullif(pg_catalog.btrim(coalesce(p_display_name, '')), '');
  v_lifecycle text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_lifecycle_status, 'ACTIVE')));
  v_priority text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_priority_level, 'NORMAL')));
  v_customer text := nullif(pg_catalog.btrim(coalesce(p_customer_name, '')), '');
  v_industry text := nullif(pg_catalog.btrim(coalesce(p_manufacturing_industry, '')), '');
  v_rehire_policy text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_rehire_policy, 'ALLOWED')));
  v_cooldown integer := p_rehire_cooldown_days;
  v_notes text := nullif(pg_catalog.btrim(coalesce(p_operational_notes, '')), '');
  v_reason text := nullif(pg_catalog.btrim(coalesce(p_reason, '')), '');
  v_idem text := nullif(pg_catalog.btrim(coalesce(p_idempotency_key, '')), '');
  v_prior jsonb;
  v_reason_id uuid;
  v_project public.direct_entry_projects%rowtype;
  v_revision_id uuid;
  v_result jsonb;
begin
  perform public.project_hub__internal_assert_internal_actor(p_auth_subject, p_app_user_id);

  if public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_admin', 'ALL', null) then
    v_authority := 'entry_admin';
  elsif public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'catalog_master_manage', 'ALL', null) then
    v_authority := 'catalog_master_manage';
  else
    raise exception 'PROJECT_ADMIN_DENIED' using errcode = '42501';
  end if;

  if v_project_id is null or v_project_id !~ '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$' then
    raise exception 'PROJECT_ID_INVALID' using errcode = '22023';
  end if;
  if v_display_name is null
     or pg_catalog.length(v_display_name) not between 1 and 256
     or v_display_name ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]' then
    raise exception 'PROJECT_DISPLAY_NAME_INVALID' using errcode = '22023';
  end if;
  if v_lifecycle not in ('PREPARING', 'ACTIVE', 'PAUSED', 'CLOSED') then
    raise exception 'PROJECT_LIFECYCLE_STATUS_INVALID' using errcode = '22023';
  end if;
  if v_priority not in ('URGENT', 'HIGH', 'NORMAL') then
    raise exception 'PROJECT_PRIORITY_LEVEL_INVALID' using errcode = '22023';
  end if;
  if v_customer is not null and (
    pg_catalog.length(v_customer) not between 1 and 256
    or v_customer ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
  ) then
    raise exception 'PROJECT_CUSTOMER_NAME_INVALID' using errcode = '22023';
  end if;
  if v_industry is not null and (
    pg_catalog.length(v_industry) not between 1 and 256
    or v_industry ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
  ) then
    raise exception 'PROJECT_INDUSTRY_INVALID' using errcode = '22023';
  end if;
  if v_rehire_policy not in ('ALLOWED', 'AFTER_COOLDOWN', 'NOT_ALLOWED') then
    raise exception 'PROJECT_REHIRE_POLICY_INVALID' using errcode = '22023';
  end if;
  if v_rehire_policy = 'AFTER_COOLDOWN' then
    if v_cooldown is null or v_cooldown not between 1 and 3650 then
      raise exception 'PROJECT_REHIRE_COOLDOWN_INVALID' using errcode = '22023';
    end if;
  else
    if v_cooldown is not null then
      raise exception 'PROJECT_REHIRE_COOLDOWN_INVALID' using errcode = '22023';
    end if;
  end if;
  if v_notes is not null and (
    pg_catalog.length(v_notes) not between 1 and 4000
    or v_notes ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
  ) then
    raise exception 'PROJECT_OPERATIONAL_NOTES_INVALID' using errcode = '22023';
  end if;
  if v_reason is null
     or pg_catalog.length(v_reason) not between 1 and 4000
     or v_reason ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]' then
    raise exception 'REASON_REQUIRED' using errcode = '22023';
  end if;
  if v_idem is null or pg_catalog.length(v_idem) not between 1 and 128 then
    raise exception 'IDEMPOTENCY_KEY_REQUIRED' using errcode = '22023';
  end if;

  v_prior := public.direct_entry_idempotency_begin(
    p_app_user_id,
    'project_hub_create',
    v_idem,
    public.direct_entry_payload_hash(
      pg_catalog.jsonb_build_object(
        'project_id', v_project_id,
        'display_name', v_display_name,
        'lifecycle_status', v_lifecycle,
        'priority_level', v_priority,
        'customer_name', v_customer,
        'manufacturing_industry', v_industry,
        'default_province_id', p_default_province_id,
        'default_industrial_park_id', p_default_industrial_park_id,
        'rehire_policy', v_rehire_policy,
        'rehire_cooldown_days', v_cooldown,
        'operational_notes', v_notes,
        'reason', v_reason
      )
    )
  );
  if v_prior is not null then
    return v_prior;
  end if;

  if exists (select 1 from public.direct_entry_projects p where p.project_id = v_project_id) then
    raise exception 'PROJECT_ALREADY_EXISTS' using errcode = '23505';
  end if;

  if p_default_province_id is not null and not exists (
    select 1 from public.administrative_provinces ap where ap.province_id = p_default_province_id
  ) then
    raise exception 'PROVINCE_NOT_FOUND' using errcode = 'P0002';
  end if;

  if p_default_industrial_park_id is not null and not exists (
    select 1 from public.industrial_parks ip where ip.industrial_park_id = p_default_industrial_park_id
  ) then
    raise exception 'INDUSTRIAL_PARK_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_reason_id := public.direct_entry_reason(p_app_user_id, v_reason);

  insert into public.direct_entry_projects (
    project_id,
    display_name,
    active,
    version,
    lifecycle_status,
    priority_level,
    customer_name,
    manufacturing_industry,
    default_province_id,
    default_industrial_park_id,
    rehire_policy,
    rehire_cooldown_days,
    operational_notes,
    updated_at
  )
  values (
    v_project_id,
    v_display_name,
    (v_lifecycle = 'ACTIVE'),
    1,
    v_lifecycle,
    v_priority,
    v_customer,
    v_industry,
    p_default_province_id,
    p_default_industrial_park_id,
    v_rehire_policy,
    v_cooldown,
    v_notes,
    pg_catalog.clock_timestamp()
  )
  returning * into v_project;

  v_revision_id := public.direct_entry_write_project_revision(
    v_project.project_id,
    v_project.version,
    p_app_user_id,
    v_reason_id,
    null,
    public.direct_entry_project_snapshot(v_project)
  );

  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref, scope_kind,
    outcome, reason_id, changed_fields, project_revision_id
  ) values (
    p_auth_subject, p_app_user_id, 'project_hub_create', v_authority,
    v_project.project_id, 'all', 'APPLIED', v_reason_id,
    array['project_id', 'display_name', 'active', 'lifecycle_status', 'priority_level'],
    v_revision_id
  );

  v_result := pg_catalog.jsonb_build_object(
    'project_id', v_project.project_id,
    'display_name', v_project.display_name,
    'active', v_project.active,
    'version', v_project.version,
    'revision_id', v_revision_id,
    'lifecycle_status', v_project.lifecycle_status,
    'priority_level', v_project.priority_level,
    'customer_name', v_project.customer_name,
    'manufacturing_industry', v_project.manufacturing_industry,
    'default_province_id', v_project.default_province_id,
    'default_industrial_park_id', v_project.default_industrial_park_id,
    'rehire_policy', v_project.rehire_policy,
    'rehire_cooldown_days', v_project.rehire_cooldown_days,
    'operational_notes', v_project.operational_notes,
    'created', true
  );

  perform public.direct_entry_idempotency_finish(
    p_app_user_id, 'project_hub_create', v_idem, v_result
  );

  return v_result;
end;
$function$;

revoke all on function public.project_hub_create_project_v1(
  uuid, uuid, text, text, text, text, text, text, uuid, uuid, text, integer, text, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.project_hub_create_project_v1(
  uuid, uuid, text, text, text, text, text, text, uuid, uuid, text, integer, text, text, text
) to service_role;

-- 5. public.project_hub_update_profile_v1
create or replace function public.project_hub_update_profile_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_project_id text,
  p_expected_version integer,
  p_patch jsonb,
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
  v_authority text;
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_reason text := nullif(pg_catalog.btrim(coalesce(p_reason, '')), '');
  v_idem text := nullif(pg_catalog.btrim(coalesce(p_idempotency_key, '')), '');
  v_prior jsonb;
  v_current public.direct_entry_projects%rowtype;
  v_after public.direct_entry_projects%rowtype;
  v_before_snap jsonb;
  v_reason_id uuid;
  v_project_version integer;
  v_revision_id uuid;
  v_changed_fields text[] := '{}'::text[];
  v_next_display_name text;
  v_next_lifecycle text;
  v_next_priority text;
  v_next_customer text;
  v_next_industry text;
  v_next_province_id uuid;
  v_next_park_id uuid;
  v_next_rehire_policy text;
  v_next_cooldown integer;
  v_next_notes text;
  v_raw text;
  v_result jsonb;
begin
  perform public.project_hub__internal_assert_internal_actor(p_auth_subject, p_app_user_id);

  if public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_admin', 'ALL', null) then
    v_authority := 'entry_admin';
  elsif public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'catalog_master_manage', 'ALL', null) then
    v_authority := 'catalog_master_manage';
  else
    raise exception 'PROJECT_ADMIN_DENIED' using errcode = '42501';
  end if;

  if v_project_id is null then
    raise exception 'PROJECT_NOT_FOUND' using errcode = 'P0002';
  end if;
  if p_expected_version is null or p_expected_version < 1 then
    raise exception 'EXPECTED_VERSION_REQUIRED' using errcode = '22023';
  end if;
  if p_patch is null
     or pg_catalog.jsonb_typeof(p_patch) <> 'object'
     or p_patch = '{}'::jsonb then
    raise exception 'PROJECT_PROFILE_PATCH_INVALID' using errcode = '22023';
  end if;
  if (p_patch - array[
    'display_name',
    'lifecycle_status',
    'priority_level',
    'customer_name',
    'manufacturing_industry',
    'default_province_id',
    'default_industrial_park_id',
    'rehire_policy',
    'rehire_cooldown_days',
    'operational_notes'
  ]) <> '{}'::jsonb then
    raise exception 'PROJECT_PROFILE_PATCH_INVALID' using errcode = '22023';
  end if;
  if v_reason is null
     or pg_catalog.length(v_reason) not between 1 and 4000
     or v_reason ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]' then
    raise exception 'REASON_REQUIRED' using errcode = '22023';
  end if;
  if v_idem is null or pg_catalog.length(v_idem) not between 1 and 128 then
    raise exception 'IDEMPOTENCY_KEY_REQUIRED' using errcode = '22023';
  end if;

  v_prior := public.direct_entry_idempotency_begin(
    p_app_user_id,
    'project_hub_update_profile',
    v_idem,
    public.direct_entry_payload_hash(
      pg_catalog.jsonb_build_object(
        'project_id', v_project_id,
        'expected_version', p_expected_version,
        'patch', p_patch,
        'reason', v_reason
      )
    )
  );
  if v_prior is not null then
    return v_prior;
  end if;

  begin
    v_current := public.direct_entry_lock_project(v_project_id, p_expected_version);
  exception
    when sqlstate 'P0002' then
      raise exception 'PROJECT_NOT_FOUND' using errcode = 'P0002';
    when sqlstate '40001' or sqlstate 'PT409' then
      raise exception 'VERSION_CONFLICT' using errcode = '40001';
  end;

  v_next_display_name := v_current.display_name;
  v_next_lifecycle := v_current.lifecycle_status;
  v_next_priority := v_current.priority_level;
  v_next_customer := v_current.customer_name;
  v_next_industry := v_current.manufacturing_industry;
  v_next_province_id := v_current.default_province_id;
  v_next_park_id := v_current.default_industrial_park_id;
  v_next_rehire_policy := v_current.rehire_policy;
  v_next_cooldown := v_current.rehire_cooldown_days;
  v_next_notes := v_current.operational_notes;

  if p_patch ? 'display_name' then
    if pg_catalog.jsonb_typeof(p_patch->'display_name') <> 'string' then
      raise exception 'PROJECT_DISPLAY_NAME_INVALID' using errcode = '22023';
    end if;
    v_next_display_name := nullif(pg_catalog.btrim(p_patch->>'display_name'), '');
    if v_next_display_name is null
       or pg_catalog.length(v_next_display_name) not between 1 and 256
       or v_next_display_name ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]' then
      raise exception 'PROJECT_DISPLAY_NAME_INVALID' using errcode = '22023';
    end if;
  end if;

  if p_patch ? 'lifecycle_status' then
    if pg_catalog.jsonb_typeof(p_patch->'lifecycle_status') <> 'string' then
      raise exception 'PROJECT_LIFECYCLE_STATUS_INVALID' using errcode = '22023';
    end if;
    v_next_lifecycle := pg_catalog.upper(pg_catalog.btrim(p_patch->>'lifecycle_status'));
    if v_next_lifecycle not in ('PREPARING', 'ACTIVE', 'PAUSED', 'CLOSED') then
      raise exception 'PROJECT_LIFECYCLE_STATUS_INVALID' using errcode = '22023';
    end if;
  end if;

  if p_patch ? 'priority_level' then
    if pg_catalog.jsonb_typeof(p_patch->'priority_level') <> 'string' then
      raise exception 'PROJECT_PRIORITY_LEVEL_INVALID' using errcode = '22023';
    end if;
    v_next_priority := pg_catalog.upper(pg_catalog.btrim(p_patch->>'priority_level'));
    if v_next_priority not in ('URGENT', 'HIGH', 'NORMAL') then
      raise exception 'PROJECT_PRIORITY_LEVEL_INVALID' using errcode = '22023';
    end if;
  end if;

  if p_patch ? 'customer_name' then
    if pg_catalog.jsonb_typeof(p_patch->'customer_name') = 'null' then
      v_next_customer := null;
    elsif pg_catalog.jsonb_typeof(p_patch->'customer_name') = 'string' then
      v_next_customer := nullif(pg_catalog.btrim(p_patch->>'customer_name'), '');
      if v_next_customer is not null and (
        pg_catalog.length(v_next_customer) not between 1 and 256
        or v_next_customer ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
      ) then
        raise exception 'PROJECT_CUSTOMER_NAME_INVALID' using errcode = '22023';
      end if;
    else
      raise exception 'PROJECT_CUSTOMER_NAME_INVALID' using errcode = '22023';
    end if;
  end if;

  if p_patch ? 'manufacturing_industry' then
    if pg_catalog.jsonb_typeof(p_patch->'manufacturing_industry') = 'null' then
      v_next_industry := null;
    elsif pg_catalog.jsonb_typeof(p_patch->'manufacturing_industry') = 'string' then
      v_next_industry := nullif(pg_catalog.btrim(p_patch->>'manufacturing_industry'), '');
      if v_next_industry is not null and (
        pg_catalog.length(v_next_industry) not between 1 and 256
        or v_next_industry ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
      ) then
        raise exception 'PROJECT_INDUSTRY_INVALID' using errcode = '22023';
      end if;
    else
      raise exception 'PROJECT_INDUSTRY_INVALID' using errcode = '22023';
    end if;
  end if;

  if p_patch ? 'default_province_id' then
    if pg_catalog.jsonb_typeof(p_patch->'default_province_id') = 'null' then
      v_next_province_id := null;
    elsif pg_catalog.jsonb_typeof(p_patch->'default_province_id') = 'string' then
      v_raw := nullif(pg_catalog.btrim(p_patch->>'default_province_id'), '');
      if v_raw is null then
        v_next_province_id := null;
      else
        begin
          v_next_province_id := v_raw::uuid;
        exception when others then
          raise exception 'PROVINCE_ID_INVALID' using errcode = '22023';
        end;
        if not exists (select 1 from public.administrative_provinces ap where ap.province_id = v_next_province_id) then
          raise exception 'PROVINCE_NOT_FOUND' using errcode = 'P0002';
        end if;
      end if;
    else
      raise exception 'PROVINCE_ID_INVALID' using errcode = '22023';
    end if;
  end if;

  if p_patch ? 'default_industrial_park_id' then
    if pg_catalog.jsonb_typeof(p_patch->'default_industrial_park_id') = 'null' then
      v_next_park_id := null;
    elsif pg_catalog.jsonb_typeof(p_patch->'default_industrial_park_id') = 'string' then
      v_raw := nullif(pg_catalog.btrim(p_patch->>'default_industrial_park_id'), '');
      if v_raw is null then
        v_next_park_id := null;
      else
        begin
          v_next_park_id := v_raw::uuid;
        exception when others then
          raise exception 'INDUSTRIAL_PARK_ID_INVALID' using errcode = '22023';
        end;
        if not exists (select 1 from public.industrial_parks ip where ip.industrial_park_id = v_next_park_id) then
          raise exception 'INDUSTRIAL_PARK_NOT_FOUND' using errcode = 'P0002';
        end if;
      end if;
    else
      raise exception 'INDUSTRIAL_PARK_ID_INVALID' using errcode = '22023';
    end if;
  end if;

  if p_patch ? 'rehire_policy' then
    if pg_catalog.jsonb_typeof(p_patch->'rehire_policy') <> 'string' then
      raise exception 'PROJECT_REHIRE_POLICY_INVALID' using errcode = '22023';
    end if;
    v_next_rehire_policy := pg_catalog.upper(pg_catalog.btrim(p_patch->>'rehire_policy'));
    if v_next_rehire_policy not in ('ALLOWED', 'AFTER_COOLDOWN', 'NOT_ALLOWED') then
      raise exception 'PROJECT_REHIRE_POLICY_INVALID' using errcode = '22023';
    end if;
  end if;

  if p_patch ? 'rehire_cooldown_days' then
    if pg_catalog.jsonb_typeof(p_patch->'rehire_cooldown_days') = 'null' then
      v_next_cooldown := null;
    elsif pg_catalog.jsonb_typeof(p_patch->'rehire_cooldown_days') = 'number' then
      if (p_patch->>'rehire_cooldown_days') !~ '^-?[0-9]+$' then
        raise exception 'PROJECT_REHIRE_COOLDOWN_INVALID' using errcode = '22023';
      end if;
      v_next_cooldown := (p_patch->>'rehire_cooldown_days')::integer;
    else
      raise exception 'PROJECT_REHIRE_COOLDOWN_INVALID' using errcode = '22023';
    end if;
  elsif v_next_rehire_policy <> 'AFTER_COOLDOWN' then
    v_next_cooldown := null;
  end if;

  if v_next_rehire_policy = 'AFTER_COOLDOWN' then
    if v_next_cooldown is null or v_next_cooldown not between 1 and 3650 then
      raise exception 'PROJECT_REHIRE_COOLDOWN_INVALID' using errcode = '22023';
    end if;
  elsif v_next_cooldown is not null then
    raise exception 'PROJECT_REHIRE_COOLDOWN_INVALID' using errcode = '22023';
  end if;

  if p_patch ? 'operational_notes' then
    if pg_catalog.jsonb_typeof(p_patch->'operational_notes') = 'null' then
      v_next_notes := null;
    elsif pg_catalog.jsonb_typeof(p_patch->'operational_notes') = 'string' then
      v_next_notes := nullif(pg_catalog.btrim(p_patch->>'operational_notes'), '');
      if v_next_notes is not null and (
        pg_catalog.length(v_next_notes) not between 1 and 4000
        or v_next_notes ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
      ) then
        raise exception 'PROJECT_OPERATIONAL_NOTES_INVALID' using errcode = '22023';
      end if;
    else
      raise exception 'PROJECT_OPERATIONAL_NOTES_INVALID' using errcode = '22023';
    end if;
  end if;

  if v_next_display_name is not distinct from v_current.display_name
     and v_next_lifecycle is not distinct from v_current.lifecycle_status
     and v_next_priority is not distinct from v_current.priority_level
     and v_next_customer is not distinct from v_current.customer_name
     and v_next_industry is not distinct from v_current.manufacturing_industry
     and v_next_province_id is not distinct from v_current.default_province_id
     and v_next_park_id is not distinct from v_current.default_industrial_park_id
     and v_next_rehire_policy is not distinct from v_current.rehire_policy
     and v_next_cooldown is not distinct from v_current.rehire_cooldown_days
     and v_next_notes is not distinct from v_current.operational_notes then
    raise exception 'PROJECT_PROFILE_UNCHANGED' using errcode = '22023';
  end if;

  if v_next_display_name is distinct from v_current.display_name then
    v_changed_fields := pg_catalog.array_append(v_changed_fields, 'display_name');
  end if;
  if v_next_lifecycle is distinct from v_current.lifecycle_status then
    v_changed_fields := pg_catalog.array_append(v_changed_fields, 'lifecycle_status');
    if (v_next_lifecycle = 'ACTIVE') is distinct from v_current.active then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'active');
    end if;
  end if;
  if v_next_priority is distinct from v_current.priority_level then
    v_changed_fields := pg_catalog.array_append(v_changed_fields, 'priority_level');
  end if;
  if v_next_customer is distinct from v_current.customer_name then
    v_changed_fields := pg_catalog.array_append(v_changed_fields, 'customer_name');
  end if;
  if v_next_industry is distinct from v_current.manufacturing_industry then
    v_changed_fields := pg_catalog.array_append(v_changed_fields, 'manufacturing_industry');
  end if;
  if v_next_province_id is distinct from v_current.default_province_id then
    v_changed_fields := pg_catalog.array_append(v_changed_fields, 'default_province_id');
  end if;
  if v_next_park_id is distinct from v_current.default_industrial_park_id then
    v_changed_fields := pg_catalog.array_append(v_changed_fields, 'default_industrial_park_id');
  end if;
  if v_next_rehire_policy is distinct from v_current.rehire_policy then
    v_changed_fields := pg_catalog.array_append(v_changed_fields, 'rehire_policy');
  end if;
  if v_next_cooldown is distinct from v_current.rehire_cooldown_days then
    v_changed_fields := pg_catalog.array_append(v_changed_fields, 'rehire_cooldown_days');
  end if;
  if v_next_notes is distinct from v_current.operational_notes then
    v_changed_fields := pg_catalog.array_append(v_changed_fields, 'operational_notes');
  end if;

  v_before_snap := public.direct_entry_project_snapshot(v_current);
  v_reason_id := public.direct_entry_reason(p_app_user_id, v_reason);

  update public.direct_entry_projects
     set display_name = v_next_display_name,
         active = (v_next_lifecycle = 'ACTIVE'),
         lifecycle_status = v_next_lifecycle,
         priority_level = v_next_priority,
         customer_name = v_next_customer,
         manufacturing_industry = v_next_industry,
         default_province_id = v_next_province_id,
         default_industrial_park_id = v_next_park_id,
         rehire_policy = v_next_rehire_policy,
         rehire_cooldown_days = v_next_cooldown,
         operational_notes = v_next_notes,
         updated_at = pg_catalog.clock_timestamp()
   where project_id = v_project_id
  returning * into v_after;

  select b.project_version, b.revision_id
    into v_project_version, v_revision_id
    from public.direct_entry_bump_project_version(
      v_project_id,
      p_app_user_id,
      v_reason_id,
      v_before_snap,
      public.direct_entry_project_snapshot(v_after)
    ) b;

  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref, scope_kind,
    outcome, reason_id, changed_fields, project_revision_id
  ) values (
    p_auth_subject, p_app_user_id, 'project_hub_update_profile', v_authority,
    v_project_id, 'all', 'APPLIED', v_reason_id,
    pg_catalog.array_append(v_changed_fields, 'version'),
    v_revision_id
  );

  v_result := pg_catalog.jsonb_build_object(
    'project_id', v_after.project_id,
    'display_name', v_after.display_name,
    'active', v_after.active,
    'version', v_project_version,
    'revision_id', v_revision_id,
    'lifecycle_status', v_after.lifecycle_status,
    'priority_level', v_after.priority_level,
    'customer_name', v_after.customer_name,
    'manufacturing_industry', v_after.manufacturing_industry,
    'default_province_id', v_after.default_province_id,
    'default_industrial_park_id', v_after.default_industrial_park_id,
    'rehire_policy', v_after.rehire_policy,
    'rehire_cooldown_days', v_after.rehire_cooldown_days,
    'operational_notes', v_after.operational_notes
  );

  perform public.direct_entry_idempotency_finish(
    p_app_user_id, 'project_hub_update_profile', v_idem, v_result
  );

  return v_result;
end;
$function$;

revoke all on function public.project_hub_update_profile_v1(
  uuid, uuid, text, integer, jsonb, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.project_hub_update_profile_v1(
  uuid, uuid, text, integer, jsonb, text, text
) to service_role;

-- 6. public.project_hub_update_location_v1
create or replace function public.project_hub_update_location_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_project_id text,
  p_expected_version integer,
  p_address text default null,
  p_latitude numeric default null,
  p_longitude numeric default null,
  p_radius_meters integer default 200,
  p_clear boolean default false,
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
  v_today_vn date := public.direct_entry_authorization_date();
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_authority text;
  v_can_edit_master boolean := false;
  v_is_effective_pm boolean := false;
  v_clear boolean := coalesce(p_clear, false);
  v_address text := nullif(pg_catalog.btrim(coalesce(p_address, '')), '');
  v_lat numeric(10,7);
  v_lon numeric(10,7);
  v_radius integer := coalesce(p_radius_meters, 200);
  v_reason text := nullif(pg_catalog.btrim(coalesce(p_reason, '')), '');
  v_idem text := nullif(pg_catalog.btrim(coalesce(p_idempotency_key, '')), '');
  v_prior jsonb;
  v_current public.direct_entry_projects%rowtype;
  v_after public.direct_entry_projects%rowtype;
  v_before jsonb;
  v_reason_id uuid;
  v_project_version integer;
  v_revision_id uuid;
  v_result jsonb;
begin
  perform public.project_hub__internal_assert_internal_actor(p_auth_subject, p_app_user_id);

  if v_project_id is null then
    raise exception 'PROJECT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_admin', 'ALL', null) then
    v_can_edit_master := true;
    v_authority := 'entry_admin';
  elsif public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'catalog_master_manage', 'ALL', null) then
    v_can_edit_master := true;
    v_authority := 'catalog_master_manage';
  end if;

  if not v_can_edit_master then
    v_is_effective_pm := public.salary_advance__internal_is_effective_project_manager(
      p_app_user_id, v_project_id, v_today_vn
    );
    if not v_is_effective_pm then
      raise exception 'PROJECT_GPS_DENIED' using errcode = '42501';
    end if;
    v_authority := 'project_manager';
  end if;

  if p_expected_version is null or p_expected_version < 1 then
    raise exception 'EXPECTED_VERSION_REQUIRED' using errcode = '22023';
  end if;
  if v_reason is null
     or pg_catalog.length(v_reason) not between 1 and 4000
     or v_reason ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]' then
    raise exception 'REASON_REQUIRED' using errcode = '22023';
  end if;
  if v_idem is null or pg_catalog.length(v_idem) not between 1 and 128 then
    raise exception 'IDEMPOTENCY_KEY_REQUIRED' using errcode = '22023';
  end if;

  if v_clear then
    if p_latitude is not null or p_longitude is not null or v_address is not null then
      raise exception 'PROJECT_LOCATION_INVALID' using errcode = '22023';
    end if;
    v_lat := null;
    v_lon := null;
    v_radius := 200;
  else
    if p_latitude is null or p_longitude is null then
      raise exception 'PROJECT_LOCATION_INVALID' using errcode = '22023';
    end if;
    v_lat := pg_catalog.round(p_latitude, 7);
    v_lon := pg_catalog.round(p_longitude, 7);
    if v_lat < -90 or v_lat > 90 or v_lon < -180 or v_lon > 180 then
      raise exception 'PROJECT_LOCATION_INVALID' using errcode = '22023';
    end if;
    if v_radius < 50 or v_radius > 2000 then
      raise exception 'PROJECT_LOCATION_INVALID' using errcode = '22023';
    end if;
    if v_address is not null and (
      pg_catalog.length(v_address) > 500
      or v_address ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
    ) then
      raise exception 'PROJECT_LOCATION_INVALID' using errcode = '22023';
    end if;
  end if;

  v_prior := public.direct_entry_idempotency_begin(
    p_app_user_id,
    'project_hub_location_update',
    v_idem,
    public.direct_entry_payload_hash(
      pg_catalog.jsonb_build_object(
        'project_id', v_project_id,
        'expected_version', p_expected_version,
        'clear', v_clear,
        'address', v_address,
        'latitude', v_lat,
        'longitude', v_lon,
        'radius_meters', v_radius,
        'reason', v_reason
      )
    )
  );
  if v_prior is not null then
    return v_prior;
  end if;

  begin
    v_current := public.direct_entry_lock_project(v_project_id, p_expected_version);
  exception
    when sqlstate 'P0002' then
      raise exception 'PROJECT_NOT_FOUND' using errcode = 'P0002';
    when sqlstate '40001' or sqlstate 'PT409' then
      raise exception 'VERSION_CONFLICT' using errcode = '40001';
  end;

  if v_clear then
    if v_current.location_latitude is null and v_current.location_longitude is null then
      raise exception 'PROJECT_LOCATION_ALREADY_EMPTY' using errcode = '22023';
    end if;
  else
    if v_current.location_latitude is not distinct from v_lat
       and v_current.location_longitude is not distinct from v_lon
       and v_current.location_address is not distinct from v_address
       and v_current.location_radius_meters is not distinct from v_radius then
      raise exception 'PROJECT_LOCATION_UNCHANGED' using errcode = '22023';
    end if;
  end if;

  v_before := public.direct_entry_project_snapshot(v_current);
  v_reason_id := public.direct_entry_reason(p_app_user_id, v_reason);

  update public.direct_entry_projects
     set location_address = case when v_clear then null else v_address end,
         location_latitude = v_lat,
         location_longitude = v_lon,
         location_radius_meters = v_radius,
         location_confirmed_at = case when v_clear then null else v_now end,
         location_confirmed_by_user_id = case when v_clear then null else p_app_user_id end,
         updated_at = v_now
   where project_id = v_project_id
  returning * into v_after;

  select b.project_version, b.revision_id
    into v_project_version, v_revision_id
    from public.direct_entry_bump_project_version(
      v_project_id,
      p_app_user_id,
      v_reason_id,
      v_before,
      public.direct_entry_project_snapshot(v_after)
    ) b;

  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref, scope_kind,
    outcome, reason_id, changed_fields, project_revision_id
  ) values (
    p_auth_subject, p_app_user_id, 'project_hub_location_update', v_authority,
    v_project_id, 'all', 'APPLIED', v_reason_id,
    array[
      'location_address',
      'location_latitude',
      'location_longitude',
      'location_radius_meters',
      'location_confirmed_at',
      'version'
    ],
    v_revision_id
  );

  v_result := pg_catalog.jsonb_build_object(
    'project_id', v_after.project_id,
    'display_name', v_after.display_name,
    'active', v_after.active,
    'version', v_project_version,
    'revision_id', v_revision_id,
    'location', case
      when v_after.location_latitude is not null and v_after.location_longitude is not null then
        pg_catalog.jsonb_build_object(
          'address', v_after.location_address,
          'latitude', v_after.location_latitude::double precision,
          'longitude', v_after.location_longitude::double precision,
          'radius_meters', v_after.location_radius_meters,
          'confirmed_at', public.project_hub__internal_iso_utc(v_after.location_confirmed_at),
          'confirmed_by_user_id', v_after.location_confirmed_by_user_id
        )
      else null
    end
  );

  perform public.direct_entry_idempotency_finish(
    p_app_user_id, 'project_hub_location_update', v_idem, v_result
  );

  return v_result;
end;
$function$;

revoke all on function public.project_hub_update_location_v1(
  uuid, uuid, text, integer, text, numeric, numeric, integer, boolean, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.project_hub_update_location_v1(
  uuid, uuid, text, integer, text, numeric, numeric, integer, boolean, text, text
) to service_role;

-- 7. public.project_hub_grant_team_scope_v1
create or replace function public.project_hub_grant_team_scope_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_project_id text,
  p_team_id uuid,
  p_expected_pair_version integer default 0,
  p_effective_from date default null,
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
  v_today_vn date := public.direct_entry_authorization_date();
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_effective_from date;
  v_reason text := nullif(pg_catalog.btrim(coalesce(p_reason, '')), '');
  v_idem text := nullif(pg_catalog.btrim(coalesce(p_idempotency_key, '')), '');
  v_payload_hash text;
  v_prior jsonb;
  v_project public.direct_entry_projects%rowtype;
  v_team public.teams%rowtype;
  v_current_version integer;
  v_reason_id uuid;
  v_mapping public.direct_entry_project_team_scopes%rowtype;
  v_result jsonb;
begin
  perform public.project_hub__internal_assert_internal_actor(p_auth_subject, p_app_user_id);

  if not public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_admin', 'ALL', null) then
    raise exception 'PROJECT_TEAM_SCOPE_DENIED' using errcode = '42501';
  end if;

  if v_project_id is null then
    raise exception 'PROJECT_ID_INVALID' using errcode = '22023';
  end if;
  if p_team_id is null then
    raise exception 'TEAM_ID_REQUIRED' using errcode = '22023';
  end if;
  if p_expected_pair_version is null or p_expected_pair_version < 0 then
    raise exception 'EXPECTED_PAIR_VERSION_INVALID' using errcode = '22023';
  end if;
  if v_reason is null
     or pg_catalog.length(v_reason) not between 1 and 4000
     or v_reason ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]' then
    raise exception 'REASON_REQUIRED' using errcode = '22023';
  end if;
  if v_idem is null or pg_catalog.length(v_idem) not between 1 and 128 then
    raise exception 'IDEMPOTENCY_KEY_REQUIRED' using errcode = '22023';
  end if;

  v_payload_hash := public.direct_entry_payload_hash(
    pg_catalog.jsonb_build_object(
      'project_id', v_project_id,
      'team_id', p_team_id,
      'expected_pair_version', p_expected_pair_version,
      'valid_from', p_effective_from,
      'reason', v_reason
    )
  );
  v_prior := public.direct_entry_idempotency_begin(
    p_app_user_id, 'project_hub_team_scope_grant', v_idem, v_payload_hash
  );
  if v_prior is not null then
    return v_prior;
  end if;

  v_effective_from := coalesce(p_effective_from, v_today_vn);
  if v_effective_from <> v_today_vn then
    raise exception 'PROJECT_TEAM_SCOPE_EFFECTIVE_DATE_INVALID' using errcode = '22023';
  end if;

  -- Lock order: project row first, then target team row
  select p.*
    into v_project
    from public.direct_entry_projects p
   where p.project_id = v_project_id
   for update;
  if not found then
    raise exception 'PROJECT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_project.lifecycle_status not in ('ACTIVE', 'PREPARING') then
    raise exception 'PROJECT_TEAM_SCOPE_STATUS_FORBIDDEN' using errcode = '22023';
  end if;

  select t.*
    into v_team
    from public.teams t
   where t.team_id = p_team_id
   for update;
  if not found then
    raise exception 'TEAM_NOT_FOUND' using errcode = 'P0002';
  end if;
  if not v_team.active or v_team.code = '__system_vendor__' then
    raise exception 'TEAM_NOT_ACTIVE' using errcode = '22023';
  end if;

  select coalesce(max(s.version), 0)::integer
    into v_current_version
    from public.direct_entry_project_team_scopes s
   where s.project_id = v_project_id
     and s.team_id = p_team_id;

  if v_current_version <> p_expected_pair_version then
    raise exception 'PROJECT_TEAM_MAPPING_CONFLICT' using errcode = 'PT409';
  end if;

  if exists (
    select 1
      from public.direct_entry_project_team_scopes s
     where s.project_id = v_project_id
       and s.team_id = p_team_id
       and s.valid_to is null
  ) then
    raise exception 'PROJECT_TEAM_MAPPING_CONFLICT' using errcode = 'PT409';
  end if;

  v_reason_id := public.direct_entry_reason(p_app_user_id, v_reason);

  insert into public.direct_entry_project_team_scopes (
    project_id,
    team_id,
    valid_from,
    valid_to,
    version,
    granted_by_user_id,
    reason_id,
    is_current
  ) values (
    v_project_id,
    p_team_id,
    v_effective_from,
    null,
    v_current_version + 1,
    p_app_user_id,
    v_reason_id,
    (v_project.active and v_team.active)
  )
  returning * into v_mapping;

  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref, scope_kind,
    outcome, reason_id, changed_fields
  ) values (
    p_auth_subject, p_app_user_id, 'project_hub_team_scope_grant', 'entry_admin',
    v_mapping.mapping_id::text, 'all', 'APPLIED', v_reason_id,
    array['project_id', 'team_id', 'valid_from', 'is_current']
  );

  v_result := pg_catalog.jsonb_build_object(
    'mapping_id', v_mapping.mapping_id,
    'project_id', v_mapping.project_id,
    'team_id', v_mapping.team_id,
    'valid_from', v_mapping.valid_from::text,
    'valid_to', null,
    'version', v_mapping.version,
    'is_current', v_mapping.is_current,
    'created_at', public.project_hub__internal_iso_utc(v_mapping.created_at)
  );

  perform public.direct_entry_idempotency_finish(
    p_app_user_id, 'project_hub_team_scope_grant', v_idem, v_result
  );

  return v_result;
end;
$function$;

revoke all on function public.project_hub_grant_team_scope_v1(
  uuid, uuid, text, uuid, integer, date, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.project_hub_grant_team_scope_v1(
  uuid, uuid, text, uuid, integer, date, text, text
) to service_role;

-- 8. public.project_hub_list_timeline_v1
create or replace function public.project_hub_list_timeline_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_project_id text,
  p_limit integer default 30,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_limit integer := coalesce(p_limit, 30);
  v_offset integer := coalesce(p_offset, 0);
  v_perms jsonb;
  v_can_view_finance boolean := false;
  v_total integer := 0;
  v_items jsonb := '[]'::jsonb;
begin
  perform public.project_hub__internal_assert_internal_actor(p_auth_subject, p_app_user_id);

  if v_project_id is null or not exists (
    select 1 from public.direct_entry_projects p where p.project_id = v_project_id
  ) then
    raise exception 'PROJECT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_limit < 1 or v_limit > 100 or v_offset < 0 then
    raise exception 'PROJECT_HUB_FILTER_INVALID' using errcode = '22023';
  end if;

  v_perms := public.project_hub__internal_resolve_permissions(
    p_auth_subject, p_app_user_id, v_project_id
  );
  v_can_view_finance := coalesce((v_perms->>'can_view_finance_summary')::boolean, false);

  with events_all as (
    select r.revision_id::text as event_id,
           'PROJECT_REVISION'::text as event_kind,
           r.created_at as occurred_at,
           r.actor_user_id,
           coalesce(
             public.project_hub__internal_resolve_display_name(r.actor_user_id, au.display_name),
             au.display_name,
             r.actor_user_id::text
           ) as actor_display_name,
           rr.reason_text as reason,
           case
             when r.before_snapshot is null then 'Tạo hồ sơ dự án'
             when (r.after_snapshot ? 'assignment_change') then 'Cập nhật phân công QLDA (v' || r.version || ')'
             else 'Cập nhật hồ sơ dự án (v' || r.version || ')'
           end as summary,
           pg_catalog.jsonb_build_object(
             'version', r.version,
             'before_snapshot', public.project_hub__internal_normalize_revision_snapshot(r.before_snapshot),
             'after_snapshot', public.project_hub__internal_normalize_revision_snapshot(r.after_snapshot)
           ) as metadata
      from public.direct_entry_project_revisions r
      join public.direct_entry_app_users au
        on au.app_user_id = r.actor_user_id
      left join public.direct_entry_restricted_reasons rr
        on rr.reason_id = r.reason_id
     where r.project_id = v_project_id

    union all

    select (s.mapping_id::text || ':grant') as event_id,
           'TEAM_SCOPE_GRANTED'::text as event_kind,
           s.created_at as occurred_at,
           s.granted_by_user_id as actor_user_id,
           coalesce(
             public.project_hub__internal_resolve_display_name(s.granted_by_user_id, gu.display_name),
             gu.display_name,
             s.granted_by_user_id::text
           ) as actor_display_name,
           gr.reason_text as reason,
           'Phân quyền tổ đội: ' || t.display_name as summary,
           pg_catalog.jsonb_build_object(
             'mapping_id', s.mapping_id,
             'team_id', s.team_id,
             'team_code', t.code,
             'team_display_name', t.display_name,
             'valid_from', s.valid_from::text,
             'version', s.version
           ) as metadata
      from public.direct_entry_project_team_scopes s
      join public.teams t
        on t.team_id = s.team_id
      join public.direct_entry_app_users gu
        on gu.app_user_id = s.granted_by_user_id
      left join public.direct_entry_restricted_reasons gr
        on gr.reason_id = s.reason_id
     where s.project_id = v_project_id

    union all

    select (s.mapping_id::text || ':revoke') as event_id,
           'TEAM_SCOPE_REVOKED'::text as event_kind,
           s.revoked_at as occurred_at,
           s.revoked_by_user_id as actor_user_id,
           coalesce(
             public.project_hub__internal_resolve_display_name(s.revoked_by_user_id, ru.display_name),
             ru.display_name,
             s.revoked_by_user_id::text
           ) as actor_display_name,
           rr.reason_text as reason,
           'Thu hồi tổ đội: ' || t.display_name as summary,
           pg_catalog.jsonb_build_object(
             'mapping_id', s.mapping_id,
             'team_id', s.team_id,
             'team_code', t.code,
             'team_display_name', t.display_name,
             'valid_to', case when s.valid_to is null then null else s.valid_to::text end,
             'version', s.version
           ) as metadata
      from public.direct_entry_project_team_scopes s
      join public.teams t
        on t.team_id = s.team_id
      join public.direct_entry_app_users ru
        on ru.app_user_id = s.revoked_by_user_id
      left join public.direct_entry_restricted_reasons rr
        on rr.reason_id = s.revoke_reason_id
     where s.project_id = v_project_id
       and s.revoked_at is not null

    union all

    select (pa.assignment_id::text || ':assign') as event_id,
           'ACCOUNTANT_ASSIGNED'::text as event_kind,
           pa.created_at as occurred_at,
           pa.assigned_by_user_id as actor_user_id,
           coalesce(
             public.project_hub__internal_resolve_display_name(pa.assigned_by_user_id, aby.display_name),
             aby.display_name,
             pa.assigned_by_user_id::text
           ) as actor_display_name,
           case when v_can_view_finance then pa.assign_reason else null end as reason,
           'Phân công kế toán dự án: ' || coalesce(
             public.project_hub__internal_resolve_display_name(pa.accountant_user_id, acc.display_name),
             acc.display_name,
             pa.accountant_user_id::text
           ) as summary,
           pg_catalog.jsonb_build_object(
             'assignment_id', pa.assignment_id,
             'accountant_user_id', pa.accountant_user_id,
             'accountant_display_name', coalesce(
               public.project_hub__internal_resolve_display_name(pa.accountant_user_id, acc.display_name),
               acc.display_name,
               pa.accountant_user_id::text
             ),
             'valid_from', pa.valid_from::text,
             'version', pa.version
           ) as metadata
      from public.vendor_finance_project_accountants pa
      join public.direct_entry_app_users aby
        on aby.app_user_id = pa.assigned_by_user_id
      join public.direct_entry_app_users acc
        on acc.app_user_id = pa.accountant_user_id
     where pa.project_id = v_project_id

    union all

    select (pa.assignment_id::text || ':end') as event_id,
           'ACCOUNTANT_ENDED'::text as event_kind,
           pa.ended_at as occurred_at,
           pa.ended_by_user_id as actor_user_id,
           coalesce(
             public.project_hub__internal_resolve_display_name(pa.ended_by_user_id, eby.display_name),
             eby.display_name,
             pa.ended_by_user_id::text
           ) as actor_display_name,
           case when v_can_view_finance then pa.end_reason else null end as reason,
           'Kết thúc kế toán dự án: ' || coalesce(
             public.project_hub__internal_resolve_display_name(pa.accountant_user_id, acc.display_name),
             acc.display_name,
             pa.accountant_user_id::text
           ) as summary,
           pg_catalog.jsonb_build_object(
             'assignment_id', pa.assignment_id,
             'accountant_user_id', pa.accountant_user_id,
             'accountant_display_name', coalesce(
               public.project_hub__internal_resolve_display_name(pa.accountant_user_id, acc.display_name),
               acc.display_name,
               pa.accountant_user_id::text
             ),
             'valid_to', case when pa.valid_to is null then null else pa.valid_to::text end,
             'version', pa.version
           ) as metadata
      from public.vendor_finance_project_accountants pa
      join public.direct_entry_app_users eby
        on eby.app_user_id = pa.ended_by_user_id
      join public.direct_entry_app_users acc
        on acc.app_user_id = pa.accountant_user_id
     where pa.project_id = v_project_id
       and pa.ended_at is not null
  ),
  paged_events as (
    select ea.*
      from events_all ea
     order by ea.occurred_at desc, ea.event_id desc
     limit v_limit offset v_offset
  )
  select (select pg_catalog.count(*)::integer from events_all),
         coalesce(
           (
             select pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'event_id', pe.event_id,
                        'event_kind', pe.event_kind,
                        'occurred_at', public.project_hub__internal_iso_utc(pe.occurred_at),
                        'actor_user_id', pe.actor_user_id,
                        'actor_display_name', pe.actor_display_name,
                        'reason', pe.reason,
                        'summary', pe.summary,
                        'metadata', pe.metadata
                      )
                      order by pe.occurred_at desc, pe.event_id desc
                    )
               from paged_events pe
           ),
           '[]'::jsonb
         )
    into v_total, v_items;

  return pg_catalog.jsonb_build_object(
    'project_id', v_project_id,
    'total_count', v_total,
    'limit', v_limit,
    'offset', v_offset,
    'has_more', ((v_offset + pg_catalog.jsonb_array_length(v_items)) < v_total),
    'items', v_items
  );
end;
$function$;

revoke all on function public.project_hub_list_timeline_v1(uuid, uuid, text, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.project_hub_list_timeline_v1(uuid, uuid, text, integer, integer)
  to service_role;

-- =============================================================================
-- SECTION 1.5: Owner Alignment & Fail-Closed Postcheck
-- =============================================================================

do $owner_align$
declare
  v_base_owner_oid oid;
  v_base_owner name;
  v_base_owner_bypassrls boolean := false;
  v_can_set_owner boolean := false;
  v_sig text;
  v_oid oid;
  v_proc_owner oid;
  v_all_sigs text[] := array[
    'public.direct_entry__internal_sync_project_lifecycle_and_location()',
    'public.direct_entry_clear_authority_on_disable()',
    'public.direct_entry_project_snapshot(public.direct_entry_projects)',
    'public.project_hub__internal_iso_utc(timestamp with time zone)',
    'public.project_hub__internal_normalize_revision_snapshot(jsonb)',
    'public.project_hub__internal_assert_internal_actor(uuid, uuid)',
    'public.project_hub__internal_resolve_display_name(uuid, text)',
    'public.project_hub__internal_resolve_permissions(uuid, uuid, text)',
    'public.project_hub_get_filter_catalogs_v1(uuid, uuid)',
    'public.project_hub_list_projects_v1(uuid, uuid, text, text, text, uuid, uuid, uuid, uuid, boolean, boolean, integer, integer)',
    'public.project_hub_get_project_detail_v1(uuid, uuid, text)',
    'public.project_hub_create_project_v1(uuid, uuid, text, text, text, text, text, text, uuid, uuid, text, integer, text, text, text)',
    'public.project_hub_update_profile_v1(uuid, uuid, text, integer, jsonb, text, text)',
    'public.project_hub_update_location_v1(uuid, uuid, text, integer, text, numeric, numeric, integer, boolean, text, text)',
    'public.project_hub_grant_team_scope_v1(uuid, uuid, text, uuid, integer, date, text, text)',
    'public.project_hub_list_timeline_v1(uuid, uuid, text, integer, integer)'
  ];
begin
  select c.relowner, r.rolname, (r.rolsuper or r.rolbypassrls)
    into v_base_owner_oid, v_base_owner, v_base_owner_bypassrls
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entry_projects'::pg_catalog.regclass;

  if v_base_owner is null or v_base_owner_oid is null or not coalesce(v_base_owner_bypassrls, false) then
    raise exception 'Migration 20261213150000 owner_align failed: base owner missing or lacks BYPASSRLS'
      using errcode = '55000';
  end if;

  v_can_set_owner := pg_catalog.pg_has_role(current_user, v_base_owner_oid, 'SET');
  if not v_can_set_owner then
    return;
  end if;

  foreach v_sig in array v_all_sigs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Migration 20261213150000 owner_align failed: missing function %', v_sig
        using errcode = '55000';
    end if;
    select p.proowner into v_proc_owner from pg_catalog.pg_proc p where p.oid = v_oid;
    if v_proc_owner is distinct from v_base_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_base_owner);
    end if;
  end loop;
end
$owner_align$;

do $postcheck$
declare
  v_unique_fn_names text[] := array[
    'direct_entry__internal_sync_project_lifecycle_and_location',
    'direct_entry_clear_authority_on_disable',
    'direct_entry_project_snapshot',
    'project_hub__internal_iso_utc',
    'project_hub__internal_normalize_revision_snapshot',
    'project_hub__internal_assert_internal_actor',
    'project_hub__internal_resolve_display_name',
    'project_hub__internal_resolve_permissions',
    'project_hub_get_filter_catalogs_v1',
    'project_hub_list_projects_v1',
    'project_hub_get_project_detail_v1',
    'project_hub_create_project_v1',
    'project_hub_update_profile_v1',
    'project_hub_update_location_v1',
    'project_hub_grant_team_scope_v1',
    'project_hub_list_timeline_v1'
  ];
  v_service_rpcs text[] := array[
    'public.project_hub_get_filter_catalogs_v1(uuid, uuid)',
    'public.project_hub_list_projects_v1(uuid, uuid, text, text, text, uuid, uuid, uuid, uuid, boolean, boolean, integer, integer)',
    'public.project_hub_get_project_detail_v1(uuid, uuid, text)',
    'public.project_hub_create_project_v1(uuid, uuid, text, text, text, text, text, text, uuid, uuid, text, integer, text, text, text)',
    'public.project_hub_update_profile_v1(uuid, uuid, text, integer, jsonb, text, text)',
    'public.project_hub_update_location_v1(uuid, uuid, text, integer, text, numeric, numeric, integer, boolean, text, text)',
    'public.project_hub_grant_team_scope_v1(uuid, uuid, text, uuid, integer, date, text, text)',
    'public.project_hub_list_timeline_v1(uuid, uuid, text, integer, integer)'
  ];
  v_internal_fns text[] := array[
    'public.direct_entry__internal_sync_project_lifecycle_and_location()',
    'public.direct_entry_clear_authority_on_disable()',
    'public.direct_entry_project_snapshot(public.direct_entry_projects)',
    'public.project_hub__internal_iso_utc(timestamp with time zone)',
    'public.project_hub__internal_normalize_revision_snapshot(jsonb)',
    'public.project_hub__internal_assert_internal_actor(uuid, uuid)',
    'public.project_hub__internal_resolve_display_name(uuid, text)',
    'public.project_hub__internal_resolve_permissions(uuid, uuid, text)'
  ];
  v_fn_name text;
  v_sig text;
  v_overload_count integer;
  v_oid oid;
  v_rec record;
  v_bad_internal_count integer := 0;
  v_col_count integer := 0;
begin
  select pg_catalog.count(*)::integer
    into v_col_count
    from information_schema.columns c
   where c.table_schema = 'public'
     and c.table_name = 'direct_entry_projects'
     and c.column_name in (
       'lifecycle_status',
       'priority_level',
       'customer_name',
       'manufacturing_industry',
       'default_province_id',
       'default_industrial_park_id',
       'rehire_policy',
       'rehire_cooldown_days',
       'operational_notes'
     );

  if v_col_count <> 9 then
    raise exception 'Migration 20261213150000 postcheck failed: expected 9 project hub columns, got %', v_col_count
      using errcode = '55000';
  end if;

  if not exists (
    select 1
      from pg_catalog.pg_trigger tg
     where tg.tgrelid = 'public.direct_entry_projects'::pg_catalog.regclass
       and tg.tgname = 'direct_entry_projects_lifecycle_location_sync_trg'
       and not tg.tgisinternal
  ) then
    raise exception 'Migration 20261213150000 postcheck failed: missing trigger direct_entry_projects_lifecycle_location_sync_trg'
      using errcode = '55000';
  end if;

  foreach v_fn_name in array v_unique_fn_names loop
    select pg_catalog.count(*)::integer
      into v_overload_count
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname = v_fn_name;

    if v_overload_count <> 1 then
      raise exception 'Migration 20261213150000 postcheck failed: expected exactly 1 overload for %, got %', v_fn_name, v_overload_count
        using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_service_rpcs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Migration 20261213150000 postcheck failed: missing service RPC %', v_sig
        using errcode = '55000';
    end if;

    select p.prosecdef, p.proconfig, (r.rolsuper or r.rolbypassrls) as owner_bypassrls
      into v_rec
      from pg_catalog.pg_proc p
      join pg_catalog.pg_roles r on r.oid = p.proowner
     where p.oid = v_oid;

    if not coalesce(v_rec.prosecdef, false)
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[])))
       or not coalesce(v_rec.owner_bypassrls, false) then
      raise exception 'Migration 20261213150000 postcheck failed: definer/search_path/BYPASSRLS invalid on %', v_sig
        using errcode = '55000';
    end if;

    if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'Migration 20261213150000 postcheck failed: RPC ACL invalid on %', v_sig
        using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_internal_fns loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Migration 20261213150000 postcheck failed: missing internal fn %', v_sig
        using errcode = '55000';
    end if;

    select p.prosecdef, p.proconfig, (r.rolsuper or r.rolbypassrls) as owner_bypassrls
      into v_rec
      from pg_catalog.pg_proc p
      join pg_catalog.pg_roles r on r.oid = p.proowner
     where p.oid = v_oid;

    if not coalesce(v_rec.prosecdef, false)
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[])))
       or not coalesce(v_rec.owner_bypassrls, false) then
      raise exception 'Migration 20261213150000 postcheck failed: internal definer/search_path/BYPASSRLS invalid on %', v_sig
        using errcode = '55000';
    end if;

    if pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE') then
      raise exception 'Migration 20261213150000 postcheck failed: internal ACL invalid on %', v_sig
        using errcode = '55000';
    end if;
  end loop;

  select pg_catalog.count(*)::integer
    into v_bad_internal_count
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and pg_catalog.strpos(p.proname, '__internal_') > 0
     and (
       pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE')
     );

  if v_bad_internal_count <> 0 then
    raise exception 'Migration 20261213150000 postcheck failed: % *__internal_* function(s) have unexpected EXECUTE grants', v_bad_internal_count
      using errcode = '55000';
  end if;
end
$postcheck$;

commit;

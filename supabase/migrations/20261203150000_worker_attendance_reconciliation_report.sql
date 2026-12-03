-- =============================================================================
-- Worker Attendance Reconciliation Report v2:
--   - Expands reconciliation access to union of:
--       1) entry_admin @ ALL
--       2) assigned PROJECT_MANAGER (direct_entry_actor_is_assigned_project_manager)
--       3) HRP Attendance Report scopes (attendance__internal_resolve_report_scope_v2):
--          ALL (BoD / Attendance Admin), TEAM (Team Leader), DEPARTMENT (Dept Head)
--   - Adds worker_attendance_has_reconciliation_access(uuid, uuid)
--   - Adds worker_attendance_reconciliation_list_v2(...) with search, status,
--     worker_full_name, scope_sources, and available_projects
--   - Preserves worker_attendance_reconciliation_list(8 args) via delegation
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Internal Scope Resolver (revoked from ALL incl. service_role)
-- =============================================================================

create or replace function public.worker_attendance__internal_resolve_reconciliation_scope(
  p_auth_subject uuid,
  p_app_user_id uuid
)
returns table (
  actor_scope text,
  scope_sources text[],
  has_all boolean,
  managed_project_ids text[],
  team_ids uuid[],
  department_ids uuid[]
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare
  v_is_entry_admin boolean := false;
  v_managed_project_ids text[] := array[]::text[];
  v_hrp_scope_kind text := null;
  v_team_ids uuid[] := array[]::uuid[];
  v_department_ids uuid[] := array[]::uuid[];
  v_has_all boolean := false;
  v_scope_sources text[] := array[]::text[];
  v_actor_scope text;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  v_is_entry_admin := public.direct_entry_authz__internal_has_paired_capability(
    p_app_user_id, 'entry_admin', 'ALL', null
  );

  select coalesce(pg_catalog.array_agg(distinct p.project_id order by p.project_id), array[]::text[])
    into v_managed_project_ids
    from public.direct_entry_projects p
   where public.direct_entry_actor_is_assigned_project_manager(p_app_user_id, p.project_id);

  begin
    select s.scope_kind,
           coalesce(s.team_ids, array[]::uuid[]),
           coalesce(s.department_ids, array[]::uuid[])
      into v_hrp_scope_kind, v_team_ids, v_department_ids
      from public.attendance__internal_resolve_report_scope_v2(p_auth_subject, p_app_user_id) s
     limit 1;
  exception
    when sqlstate '42501' then
      v_hrp_scope_kind := null;
      v_team_ids := array[]::uuid[];
      v_department_ids := array[]::uuid[];
  end;

  v_has_all := coalesce(v_is_entry_admin, false) or coalesce(v_hrp_scope_kind = 'all', false);

  if not coalesce(v_has_all, false)
     and coalesce(pg_catalog.cardinality(v_managed_project_ids), 0) = 0
     and coalesce(pg_catalog.cardinality(v_team_ids), 0) = 0
     and coalesce(pg_catalog.cardinality(v_department_ids), 0) = 0 then
    raise exception 'WORKER_ATTENDANCE_ACCESS_DENIED' using errcode = '42501';
  end if;

  if coalesce(v_is_entry_admin, false) then
    v_scope_sources := pg_catalog.array_append(v_scope_sources, 'ENTRY_ADMIN');
  end if;
  if coalesce(v_hrp_scope_kind = 'all', false) then
    v_scope_sources := pg_catalog.array_append(v_scope_sources, 'ATTENDANCE_ALL');
  end if;
  if coalesce(pg_catalog.cardinality(v_managed_project_ids), 0) > 0 then
    v_scope_sources := pg_catalog.array_append(v_scope_sources, 'PROJECT_MANAGER');
  end if;
  if coalesce(pg_catalog.cardinality(v_team_ids), 0) > 0 then
    v_scope_sources := pg_catalog.array_append(v_scope_sources, 'TEAM_LEADER');
  end if;
  if coalesce(pg_catalog.cardinality(v_department_ids), 0) > 0 then
    v_scope_sources := pg_catalog.array_append(v_scope_sources, 'DEPARTMENT_HEAD');
  end if;

  if v_has_all then
    v_actor_scope := 'HR_ALL';
  elsif coalesce(pg_catalog.cardinality(v_managed_project_ids), 0) > 0
    and coalesce(pg_catalog.cardinality(v_team_ids), 0) = 0
    and coalesce(pg_catalog.cardinality(v_department_ids), 0) = 0 then
    v_actor_scope := 'PROJECT_MANAGER';
  elsif coalesce(pg_catalog.cardinality(v_managed_project_ids), 0) = 0
    and coalesce(pg_catalog.cardinality(v_team_ids), 0) > 0
    and coalesce(pg_catalog.cardinality(v_department_ids), 0) = 0 then
    v_actor_scope := 'TEAM_LEADER';
  elsif coalesce(pg_catalog.cardinality(v_managed_project_ids), 0) = 0
    and coalesce(pg_catalog.cardinality(v_team_ids), 0) = 0
    and coalesce(pg_catalog.cardinality(v_department_ids), 0) > 0 then
    v_actor_scope := 'DEPARTMENT_HEAD';
  else
    v_actor_scope := 'COMBINED';
  end if;

  return query
  select
    v_actor_scope,
    v_scope_sources,
    v_has_all,
    v_managed_project_ids,
    v_team_ids,
    v_department_ids;
end;
$$;

revoke all on function public.worker_attendance__internal_resolve_reconciliation_scope(uuid, uuid)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 2: Service-role RPCs
-- =============================================================================

create or replace function public.worker_attendance_has_reconciliation_access(
  p_auth_subject uuid,
  p_app_user_id uuid
)
returns boolean
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
begin
  perform 1
     from public.worker_attendance__internal_resolve_reconciliation_scope(p_auth_subject, p_app_user_id);
  return found;
exception
  when sqlstate '42501' then
    return false;
end;
$$;

revoke all on function public.worker_attendance_has_reconciliation_access(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_attendance_has_reconciliation_access(uuid, uuid)
  to service_role;

create or replace function public.worker_attendance_reconciliation_list_v2(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_from_date date,
  p_to_date date,
  p_project_id text default null,
  p_search text default null,
  p_status text default null,
  p_page integer default 1,
  p_page_size integer default 25,
  p_max_shift_hours integer default 16
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today_vn date := (v_now at time zone 'Asia/Ho_Chi_Minh')::date;
  v_from_date date := coalesce(p_from_date, v_today_vn - 6);
  v_to_date date := coalesce(p_to_date, v_today_vn);
  v_page integer := coalesce(p_page, 1);
  v_page_size integer := coalesce(p_page_size, 25);
  v_offset integer;
  v_max_hours integer := coalesce(p_max_shift_hours, 16);
  v_project_id text := nullif(pg_catalog.btrim(p_project_id), '');
  v_search text := null;
  v_status text := nullif(pg_catalog.btrim(p_status), '');
  v_actor_scope text;
  v_scope_sources text[];
  v_has_all boolean := false;
  v_managed_project_ids text[] := array[]::text[];
  v_team_ids uuid[] := array[]::uuid[];
  v_department_ids uuid[] := array[]::uuid[];
  v_available_projects jsonb := '[]'::jsonb;
  v_total_count integer := 0;
  v_total_pages integer := 0;
  v_summary jsonb;
  v_items jsonb := '[]'::jsonb;
begin
  select s.actor_scope,
         s.scope_sources,
         s.has_all,
         s.managed_project_ids,
         s.team_ids,
         s.department_ids
    into v_actor_scope,
         v_scope_sources,
         v_has_all,
         v_managed_project_ids,
         v_team_ids,
         v_department_ids
    from public.worker_attendance__internal_resolve_reconciliation_scope(p_auth_subject, p_app_user_id) s;

  if v_max_hours < 1 or v_max_hours > 48 then
    raise exception 'WORKER_ATTENDANCE_INVALID_SHIFT_WINDOW' using errcode = '22023';
  end if;

  if v_actor_scope = 'PROJECT_MANAGER'
     and v_project_id is not null
     and not (v_project_id = any(v_managed_project_ids)) then
    raise exception 'WORKER_ATTENDANCE_ACCESS_DENIED' using errcode = '42501';
  end if;

  if v_from_date > v_to_date or (v_to_date - v_from_date) > 366 then
    raise exception 'WORKER_ATTENDANCE_RANGE_INVALID' using errcode = '22023';
  end if;

  if p_search is not null then
    v_search := pg_catalog.btrim(p_search);
    if v_search ~ E'[\\x00-\\x1F\\x7F]' or pg_catalog.char_length(v_search) > 100 then
      raise exception 'WORKER_ATTENDANCE_SEARCH_INVALID' using errcode = '22023';
    end if;
    v_search := nullif(v_search, '');
  end if;

  if v_status is not null
     and v_status not in ('COMPLETED', 'OPEN', 'MISSING_CHECKOUT', 'PROJECT_CHANGED_MID_SHIFT') then
    raise exception 'WORKER_ATTENDANCE_STATUS_INVALID' using errcode = '22023';
  end if;

  if v_page < 1 or v_page > 10000 or v_page_size < 1 or v_page_size > 100 then
    raise exception 'WORKER_ATTENDANCE_PAGINATION_INVALID' using errcode = '22023';
  end if;

  v_offset := (v_page - 1) * v_page_size;

  with scoped_shifts_raw as materialized (
    select
      ci.event_id as checkin_event_id,
      co.event_id as checkout_event_id,
      ci.worker_account_id,
      ci.entry_id,
      coalesce(
        nullif(pg_catalog.btrim(de.worker_details->>'display_name'), ''),
        ci.employee_code_snapshot
      ) as worker_full_name,
      ci.employee_code_snapshot,
      ci.project_id,
      prj.display_name as project_display_name,
      ci.project_version_snapshot,
      de.project_id as current_entry_project_id,
      curr_prj.display_name as current_entry_project_display_name,
      (co.event_id is null and de.project_id is distinct from ci.project_id) as project_changed_mid_shift,
      ci.shift_business_date,
      ci.recorded_at as checkin_at,
      co.recorded_at as checkout_at,
      ci.distance_meters_exact as checkin_distance_meters_exact,
      co.distance_meters_exact as checkout_distance_meters_exact,
      nx.event_id as auto_closed_by_checkin_id,
      (nx.event_id is not null) as auto_closed,
      case
        when co.event_id is not null then 'COMPLETED'
        when de.project_id is distinct from ci.project_id then 'PROJECT_CHANGED_MID_SHIFT'
        when nx.event_id is not null
          or (v_now - ci.recorded_at) > pg_catalog.make_interval(hours => v_max_hours)
          then 'MISSING_CHECKOUT'
        else 'OPEN'
      end as shift_status,
      ci_ph.photo_id as checkin_photo_id,
      case when ci_ph.photo_id is not null and not public.worker_attendance__internal_photo_expired(ci.recorded_at, v_now) then 'AVAILABLE' end as checkin_photo_status,
      co_ph.photo_id as checkout_photo_id,
      case when co_ph.photo_id is not null and not public.worker_attendance__internal_photo_expired(ci.recorded_at, v_now) then 'AVAILABLE' end as checkout_photo_status
    from public.worker_attendance_events ci
    join public.direct_entries de
      on de.entry_id = ci.entry_id
    join public.direct_entry_projects prj
      on prj.project_id = ci.project_id
    left join public.direct_entry_projects curr_prj
      on curr_prj.project_id = de.project_id
    left join public.teams t
      on t.team_id = de.team_id
    left join public.worker_attendance_events co
      on co.paired_checkin_id = ci.event_id
     and co.punch_type = 'CHECK_OUT'
    left join public.worker_attendance_events nx
      on nx.auto_closed_prior_checkin_id = ci.event_id
    left join public.worker_attendance_photos ci_ph
      on ci_ph.event_id = ci.event_id
    left join public.worker_attendance_photos co_ph
      on co_ph.event_id = co.event_id
    where ci.punch_type = 'CHECK_IN'
      and ci.shift_business_date between v_from_date and v_to_date
      and (
        v_has_all
        or (pg_catalog.cardinality(v_managed_project_ids) > 0 and ci.project_id = any(v_managed_project_ids))
        or (pg_catalog.cardinality(v_team_ids) > 0 and de.team_id is not null and de.team_id = any(v_team_ids))
        or (pg_catalog.cardinality(v_department_ids) > 0 and t.department_id is not null and t.department_id = any(v_department_ids))
      )
  ),
  available_projects_cte as (
    select
      case
        when v_has_all then coalesce(
          (
            select pg_catalog.jsonb_agg(
              pg_catalog.jsonb_build_object(
                'project_id', p.project_id,
                'display_name', p.display_name
              )
              order by p.display_name asc, p.project_id asc
            )
            from public.direct_entry_projects p
          ),
          '[]'::jsonb
        )
        else coalesce(
          (
            select pg_catalog.jsonb_agg(
              pg_catalog.jsonb_build_object(
                'project_id', ap.project_id,
                'display_name', ap.display_name
              )
              order by ap.display_name asc, ap.project_id asc
            )
            from (
              select p.project_id, p.display_name
                from public.direct_entry_projects p
               where pg_catalog.cardinality(v_managed_project_ids) > 0
                 and p.project_id = any(v_managed_project_ids)
              union
              select distinct sr.project_id, sr.project_display_name as display_name
                from scoped_shifts_raw sr
            ) ap
          ),
          '[]'::jsonb
        )
      end as projects_json
  ),
  filtered_shifts as materialized (
    select *
      from scoped_shifts_raw sr
     where (v_project_id is null or sr.project_id = v_project_id)
       and (
         v_search is null
         or pg_catalog.strpos(pg_catalog.lower(sr.worker_full_name), pg_catalog.lower(v_search)) > 0
         or pg_catalog.strpos(pg_catalog.lower(sr.employee_code_snapshot), pg_catalog.lower(v_search)) > 0
       )
       and (v_status is null or sr.shift_status = v_status)
  ),
  agg as (
    select
      count(*)::integer as total_count,
      count(*) filter (where shift_status = 'COMPLETED')::integer as completed_count,
      count(*) filter (where shift_status = 'OPEN')::integer as open_count,
      count(*) filter (where shift_status = 'MISSING_CHECKOUT')::integer as missing_checkout_count,
      count(*) filter (where shift_status = 'PROJECT_CHANGED_MID_SHIFT')::integer as project_changed_mid_shift_count
    from filtered_shifts
  ),
  paged as (
    select *
    from filtered_shifts
    order by shift_business_date desc, checkin_at desc, checkin_event_id desc
    offset v_offset
    limit v_page_size
  )
  select
    ap.projects_json,
    a.total_count,
    pg_catalog.jsonb_build_object(
      'total_shifts', a.total_count,
      'completed_count', a.completed_count,
      'open_count', a.open_count,
      'missing_checkout_count', a.missing_checkout_count,
      'project_changed_mid_shift_count', a.project_changed_mid_shift_count
    ),
    coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'checkin_event_id', p.checkin_event_id,
            'checkout_event_id', p.checkout_event_id,
            'worker_account_id', p.worker_account_id,
            'entry_id', p.entry_id,
            'worker_full_name', p.worker_full_name,
            'employee_code_snapshot', p.employee_code_snapshot,
            'project_id', p.project_id,
            'project_display_name', p.project_display_name,
            'project_version_snapshot', p.project_version_snapshot,
            'current_entry_project_id', p.current_entry_project_id,
            'current_entry_project_display_name', p.current_entry_project_display_name,
            'project_changed_mid_shift', p.project_changed_mid_shift,
            'needs_reconciliation', (p.shift_status in ('MISSING_CHECKOUT', 'PROJECT_CHANGED_MID_SHIFT')),
            'shift_business_date', p.shift_business_date::text,
            'checkin_at', pg_catalog.to_char(p.checkin_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
            'checkout_at', case
              when p.checkout_at is not null then
                pg_catalog.to_char(p.checkout_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
              else null
            end,
            'checkin_distance_meters_exact', p.checkin_distance_meters_exact,
            'checkout_distance_meters_exact', p.checkout_distance_meters_exact,
            'shift_status', p.shift_status,
            'auto_closed', p.auto_closed,
            'auto_closed_by_checkin_id', p.auto_closed_by_checkin_id,
            'checkin_photo_id', p.checkin_photo_id,
            'checkin_photo_status', p.checkin_photo_status,
            'checkout_photo_id', p.checkout_photo_id,
            'checkout_photo_status', p.checkout_photo_status
          )
          order by p.shift_business_date desc, p.checkin_at desc, p.checkin_event_id desc
        )
        from paged p
      ),
      '[]'::jsonb
    )
  into v_available_projects, v_total_count, v_summary, v_items
  from available_projects_cte ap
  cross join agg a;

  v_total_pages := case when v_total_count = 0 then 0 else ((v_total_count + v_page_size - 1) / v_page_size) end;

  return pg_catalog.jsonb_build_object(
    'actor_scope', v_actor_scope,
    'scope_sources', pg_catalog.to_jsonb(v_scope_sources),
    'from_date', v_from_date::text,
    'to_date', v_to_date::text,
    'project_id', v_project_id,
    'search', v_search,
    'status', v_status,
    'available_projects', v_available_projects,
    'summary', v_summary,
    'pagination', pg_catalog.jsonb_build_object(
      'page', v_page,
      'page_size', v_page_size,
      'total_count', v_total_count,
      'total_pages', v_total_pages
    ),
    'items', v_items
  );
end;
$$;

revoke all on function public.worker_attendance_reconciliation_list_v2(
  uuid, uuid, date, date, text, text, text, integer, integer, integer
) from public, anon, authenticated, service_role;
grant execute on function public.worker_attendance_reconciliation_list_v2(
  uuid, uuid, date, date, text, text, text, integer, integer, integer
) to service_role;

-- Keep legacy 8-argument signature compatible by delegating to v2
create or replace function public.worker_attendance_reconciliation_list(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_from_date date,
  p_to_date date,
  p_project_id text default null,
  p_page integer default 1,
  p_page_size integer default 25,
  p_max_shift_hours integer default 16
)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select public.worker_attendance_reconciliation_list_v2(
    p_auth_subject,
    p_app_user_id,
    p_from_date,
    p_to_date,
    p_project_id,
    null::text,
    null::text,
    p_page,
    p_page_size,
    p_max_shift_hours
  );
$$;

revoke all on function public.worker_attendance_reconciliation_list(
  uuid, uuid, date, date, text, integer, integer, integer
) from public, anon, authenticated, service_role;
grant execute on function public.worker_attendance_reconciliation_list(
  uuid, uuid, date, date, text, integer, integer, integer
) to service_role;

-- =============================================================================
-- SECTION 3: Fail-Closed Postcheck (Role-safe owner alignment & ACLs)
-- =============================================================================

do $postcheck$
declare
  v_service_rpcs text[] := array[
    'public.worker_attendance_has_reconciliation_access(uuid, uuid)',
    'public.worker_attendance_reconciliation_list_v2(uuid, uuid, date, date, text, text, text, integer, integer, integer)',
    'public.worker_attendance_reconciliation_list(uuid, uuid, date, date, text, integer, integer, integer)'
  ];
  v_internal_fns text[] := array[
    'public.worker_attendance__internal_resolve_reconciliation_scope(uuid, uuid)'
  ];
  v_sig text;
  v_oid oid;
  v_proc_owner oid;
  v_base_owner_oid oid;
  v_base_owner name;
  v_can_set_owner boolean := false;
  v_rec record;
begin
  select c.relowner, r.rolname
    into v_base_owner_oid, v_base_owner
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entry_app_users'::pg_catalog.regclass;

  if v_base_owner is null or v_base_owner_oid is null then
    raise exception 'Worker attendance reconciliation report postcheck failed: base owner missing' using errcode = '55000';
  end if;

  v_can_set_owner := pg_catalog.pg_has_role(current_user, v_base_owner_oid, 'SET');

  foreach v_sig in array v_service_rpcs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Worker attendance reconciliation report postcheck failed: missing RPC %', v_sig using errcode = '55000';
    end if;
    select p.proowner into v_proc_owner from pg_catalog.pg_proc p where p.oid = v_oid;
    if v_can_set_owner and v_proc_owner is distinct from v_base_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_base_owner);
    end if;
    execute pg_catalog.format('revoke all on function %s from public, anon, authenticated, service_role', v_sig);
    execute pg_catalog.format('grant execute on function %s to service_role', v_sig);

    select p.prosecdef, p.proconfig
      into v_rec
      from pg_catalog.pg_proc p
     where p.oid = v_oid;

    if not coalesce(v_rec.prosecdef, false)
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[]))) then
      raise exception 'Worker attendance reconciliation report postcheck failed: definer/search_path invalid on %', v_sig using errcode = '55000';
    end if;

    if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'Worker attendance reconciliation report postcheck failed: RPC ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_internal_fns loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Worker attendance reconciliation report postcheck failed: missing internal fn %', v_sig using errcode = '55000';
    end if;
    select p.proowner into v_proc_owner from pg_catalog.pg_proc p where p.oid = v_oid;
    if v_can_set_owner and v_proc_owner is distinct from v_base_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_base_owner);
    end if;
    execute pg_catalog.format('revoke all on function %s from public, anon, authenticated, service_role', v_sig);

    select p.prosecdef, p.proconfig
      into v_rec
      from pg_catalog.pg_proc p
     where p.oid = v_oid;

    if not coalesce(v_rec.prosecdef, false)
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[]))) then
      raise exception 'Worker attendance reconciliation report postcheck failed: internal definer/search_path invalid on %', v_sig using errcode = '55000';
    end if;

    if pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE') then
      raise exception 'Worker attendance reconciliation report postcheck failed: internal ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;
end
$postcheck$;

commit;

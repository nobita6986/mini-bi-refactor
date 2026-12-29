-- =============================================================================
-- Migration #403: Leave Approval Inbox Filters (v2) & Employee Leave History +
--                 Remaining Balance RPC
--
-- Scope (purely additive — preserves existing 5-arg
-- `leave_management_list_approval_inbox` signature for backward compatibility):
--   1. `public.leave_management__internal_normalize_search(text)`:
--      Immutable Vietnamese diacritics folding + lowercase helper.
--   2. `public.leave_management_list_approval_inbox_v2(...)`:
--      Extends approval inbox filtering with accent-insensitive employee/team/
--      reason search, leave_type, unit_kind, and leave_date range (from/to)
--      while enforcing the exact same approver scope authorization.
--   3. `public.leave_management_get_employee_history(...)`:
--      Returns an employee's remaining leave balance summary for the target
--      year plus paginated leave request history filtered by year / YYYY-MM
--      month and request status, strictly fail-closed to authorized approvers,
--      HR/Admin/BoD, or the employee themselves.
-- =============================================================================

-- 1. Vietnamese diacritics-folding search normalizer
create or replace function public.leave_management__internal_normalize_search(
  p_text text
)
returns text
language sql
immutable
set search_path = pg_catalog, public
as $function$
  select pg_catalog.translate(
    pg_catalog.lower(coalesce(p_text, '')),
    'àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ',
    'aaaaaaaaaaaaaaaaaeeeeeeeeeeeiiiiiooooooooooooooooouuuuuuuuuuuyyyyyd'
  );
$function$;

revoke all on function public.leave_management__internal_normalize_search(text)
  from public, anon, authenticated;

-- 2. Approval Inbox v2 with search, leave_type, unit_kind, and date range filters
create or replace function public.leave_management_list_approval_inbox_v2(
  p_actor_auth_subject uuid,
  p_actor_app_user_id uuid,
  p_status_filter text default 'PENDING',
  p_limit integer default 50,
  p_offset integer default 0,
  p_search text default null,
  p_leave_type text default null,
  p_unit_kind text default null,
  p_from_date date default null,
  p_to_date date default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_today date := public.leave_management__internal_business_date();
  v_auth jsonb;
  v_status text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_status_filter, 'PENDING')));
  v_limit integer := greatest(1, least(coalesce(p_limit, 50), 200));
  v_offset integer := greatest(0, coalesce(p_offset, 0));
  v_search_raw text := nullif(pg_catalog.btrim(coalesce(p_search, '')), '');
  v_search_norm text := nullif(public.leave_management__internal_normalize_search(v_search_raw), '');
  v_leave_type text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_leave_type, ''))), '');
  v_unit_kind text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_unit_kind, ''))), '');
  v_items jsonb := '[]'::jsonb;
  v_total integer := 0;
begin
  v_auth := public.leave_management__internal_resolve_authority(p_actor_auth_subject, p_actor_app_user_id);
  if not coalesce((v_auth->>'can_approve_requests')::boolean, false) then
    raise exception 'LEAVE_APPROVAL_FORBIDDEN'
      using errcode = '42501';
  end if;

  if v_status not in ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED', 'WITHDRAWN', 'ALL') then
    raise exception 'LEAVE_FILTER_INVALID'
      using errcode = '22023';
  end if;

  if v_leave_type is not null
     and v_leave_type not in ('ANNUAL', 'BEREAVEMENT', 'MARRIAGE', 'SICK', 'UNPAID') then
    raise exception 'LEAVE_TYPE_INVALID'
      using errcode = '22023';
  end if;

  if v_unit_kind is not null
     and v_unit_kind not in ('UNCLASSIFIED', 'RECRUITMENT', 'MARKETING', 'IT', 'ACCOUNTING', 'MANAGEMENT_BOD') then
    raise exception 'LEAVE_UNIT_KIND_INVALID'
      using errcode = '22023';
  end if;

  if p_from_date is not null and p_to_date is not null and p_from_date > p_to_date then
    raise exception 'LEAVE_FILTER_INVALID'
      using errcode = '22023';
  end if;

  with filtered as (
    select r,
           r.submitted_at,
           r.request_id
      from public.leave_requests r
      left join lateral (
        select public.leave_management__internal_account_summary(r.app_user_id) as acct
      ) a on v_search_norm is not null
     where (v_status = 'ALL' or r.status = v_status)
       and (
         public.leave_management__internal_can_actor_decide_request(p_actor_app_user_id, r, v_today)
         or r.decided_by_app_user_id = p_actor_app_user_id
       )
       and (v_unit_kind is null or r.unit_kind_snapshot = v_unit_kind)
       and (
         v_leave_type is null
         or exists (
           select 1
             from public.leave_request_days d
            where d.request_id = r.request_id
              and d.leave_type = v_leave_type
         )
       )
       and (
         (p_from_date is null and p_to_date is null)
         or exists (
           select 1
             from public.leave_request_days d
            where d.request_id = r.request_id
              and (p_from_date is null or d.leave_date >= p_from_date)
              and (p_to_date is null or d.leave_date <= p_to_date)
         )
       )
       and (
         v_search_norm is null
         or public.leave_management__internal_normalize_search(coalesce(a.acct->>'display_name', '')) like ('%' || v_search_norm || '%')
         or public.leave_management__internal_normalize_search(coalesce(a.acct->>'personnel_code', '')) like ('%' || v_search_norm || '%')
         or public.leave_management__internal_normalize_search(coalesce(a.acct->>'login_id', '')) like ('%' || v_search_norm || '%')
         or public.leave_management__internal_normalize_search(coalesce(r.routed_team_name, '')) like ('%' || v_search_norm || '%')
         or public.leave_management__internal_normalize_search(coalesce(r.reason, '')) like ('%' || v_search_norm || '%')
       )
  )
  select count(*)::integer
    into v_total
    from filtered;

  with filtered as (
    select r,
           r.submitted_at,
           r.request_id
      from public.leave_requests r
      left join lateral (
        select public.leave_management__internal_account_summary(r.app_user_id) as acct
      ) a on v_search_norm is not null
     where (v_status = 'ALL' or r.status = v_status)
       and (
         public.leave_management__internal_can_actor_decide_request(p_actor_app_user_id, r, v_today)
         or r.decided_by_app_user_id = p_actor_app_user_id
       )
       and (v_unit_kind is null or r.unit_kind_snapshot = v_unit_kind)
       and (
         v_leave_type is null
         or exists (
           select 1
             from public.leave_request_days d
            where d.request_id = r.request_id
              and d.leave_type = v_leave_type
         )
       )
       and (
         (p_from_date is null and p_to_date is null)
         or exists (
           select 1
             from public.leave_request_days d
            where d.request_id = r.request_id
              and (p_from_date is null or d.leave_date >= p_from_date)
              and (p_to_date is null or d.leave_date <= p_to_date)
         )
       )
       and (
         v_search_norm is null
         or public.leave_management__internal_normalize_search(coalesce(a.acct->>'display_name', '')) like ('%' || v_search_norm || '%')
         or public.leave_management__internal_normalize_search(coalesce(a.acct->>'personnel_code', '')) like ('%' || v_search_norm || '%')
         or public.leave_management__internal_normalize_search(coalesce(a.acct->>'login_id', '')) like ('%' || v_search_norm || '%')
         or public.leave_management__internal_normalize_search(coalesce(r.routed_team_name, '')) like ('%' || v_search_norm || '%')
         or public.leave_management__internal_normalize_search(coalesce(r.reason, '')) like ('%' || v_search_norm || '%')
       )
     order by r.submitted_at desc, r.request_id desc
     limit v_limit
    offset v_offset
  )
  select coalesce(
           pg_catalog.jsonb_agg(
             public.leave_management__internal_project_request(filtered.r)
             order by filtered.submitted_at desc, filtered.request_id desc
           ),
           '[]'::jsonb
         )
    into v_items
    from filtered;

  return pg_catalog.jsonb_build_object(
    'as_of_date', v_today,
    'status_filter', v_status,
    'search', v_search_raw,
    'leave_type', v_leave_type,
    'unit_kind', v_unit_kind,
    'from_date', p_from_date,
    'to_date', p_to_date,
    'total', v_total,
    'limit', v_limit,
    'offset', v_offset,
    'items', v_items
  );
end;
$function$;

revoke all on function public.leave_management_list_approval_inbox_v2(uuid, uuid, text, integer, integer, text, text, text, date, date)
  from public, anon, authenticated;
grant execute on function public.leave_management_list_approval_inbox_v2(uuid, uuid, text, integer, integer, text, text, text, date, date)
  to service_role;

-- 3. Employee Leave History & Remaining Balance RPC (for approver inspection popup)
create or replace function public.leave_management_get_employee_history(
  p_actor_auth_subject uuid,
  p_actor_app_user_id uuid,
  p_target_app_user_id uuid,
  p_leave_year integer default null,
  p_year_month text default null,
  p_status_filter text default 'ALL',
  p_limit integer default 10,
  p_offset integer default 0
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_today date := public.leave_management__internal_business_date();
  v_auth jsonb;
  v_year integer;
  v_year_month text := nullif(pg_catalog.btrim(coalesce(p_year_month, '')), '');
  v_month_start date := null;
  v_month_end date := null;
  v_status text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_status_filter, 'ALL')));
  v_limit integer := greatest(1, least(coalesce(p_limit, 10), 100));
  v_offset integer := greatest(0, coalesce(p_offset, 0));
  v_target_account jsonb;
  v_target_routing jsonb;
  v_balance jsonb;
  v_can_view boolean := false;
  v_total integer := 0;
  v_total_approved_units integer := 0;
  v_items jsonb := '[]'::jsonb;
begin
  v_auth := public.leave_management__internal_resolve_authority(p_actor_auth_subject, p_actor_app_user_id);

  if p_target_app_user_id is null then
    raise exception 'LEAVE_TARGET_USER_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  if v_status not in ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED', 'WITHDRAWN', 'ALL') then
    raise exception 'LEAVE_FILTER_INVALID'
      using errcode = '22023';
  end if;

  if v_year_month is not null then
    if v_year_month !~ '^\d{4}-(0[1-9]|1[0-2])$' then
      raise exception 'LEAVE_REPORT_YEAR_MONTH_INVALID'
        using errcode = '22023';
    end if;
    v_month_start := pg_catalog.to_date(v_year_month || '-01', 'YYYY-MM-DD');
    v_month_end := (v_month_start + interval '1 month - 1 day')::date;
    v_year := pg_catalog.date_part('year', v_month_start)::integer;
  else
    v_year := coalesce(p_leave_year, pg_catalog.date_part('year', v_today)::integer);
  end if;

  if v_year < 2020 or v_year > 2100 then
    raise exception 'LEAVE_YEAR_INVALID'
      using errcode = '22023';
  end if;

  v_target_account := public.leave_management__internal_account_summary(p_target_app_user_id);
  if v_target_account is null then
    raise exception 'LEAVE_TARGET_USER_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  v_target_routing := public.leave_management__internal_resolve_routing(p_target_app_user_id, v_today);

  if p_actor_app_user_id = p_target_app_user_id
     or coalesce((v_auth->>'is_full_admin')::boolean, false)
     or coalesce((v_auth->>'is_bod')::boolean, false)
     or coalesce((v_auth->>'is_hr_operator')::boolean, false)
     or coalesce((v_auth->>'is_hr_report_viewer')::boolean, false) then
    v_can_view := true;
  elsif coalesce((v_auth->>'can_approve_requests')::boolean, false) then
    if coalesce(v_target_routing->>'primary_approver_app_user_id', '') = p_actor_app_user_id::text then
      v_can_view := true;
    elsif exists (
      select 1
        from public.leave_requests r
       where r.app_user_id = p_target_app_user_id
         and (
           public.leave_management__internal_can_actor_decide_request(p_actor_app_user_id, r, v_today)
           or r.decided_by_app_user_id = p_actor_app_user_id
         )
    ) then
      v_can_view := true;
    end if;
  end if;

  if not v_can_view then
    raise exception 'LEAVE_APPROVAL_FORBIDDEN'
      using errcode = '42501';
  end if;

  v_balance := public.leave_management__internal_compute_balance_summary(
    p_target_app_user_id,
    v_year,
    v_today
  );

  select count(*)::integer
    into v_total
    from public.leave_requests r
   where r.app_user_id = p_target_app_user_id
     and (v_status = 'ALL' or r.status = v_status)
     and (
       (
         v_month_start is not null
         and exists (
           select 1
             from public.leave_request_days d
            where d.request_id = r.request_id
              and d.leave_date >= v_month_start
              and d.leave_date <= v_month_end
         )
       )
       or (
         v_month_start is null
         and exists (
           select 1
             from public.leave_request_days d
            where d.request_id = r.request_id
              and pg_catalog.date_part('year', d.leave_date)::integer = v_year
         )
       )
     );

  select coalesce(sum(d.half_day_units), 0)::integer
    into v_total_approved_units
    from public.leave_requests r
    join public.leave_request_days d
      on d.request_id = r.request_id
   where r.app_user_id = p_target_app_user_id
     and r.status = 'APPROVED'
     and d.is_active = true
     and (
       (v_month_start is not null and d.leave_date >= v_month_start and d.leave_date <= v_month_end)
       or (v_month_start is null and pg_catalog.date_part('year', d.leave_date)::integer = v_year)
     );

  select coalesce(
           pg_catalog.jsonb_agg(
             public.leave_management__internal_project_request(sub.r)
             order by sub.submitted_at desc, sub.request_id desc
           ),
           '[]'::jsonb
         )
    into v_items
    from (
      select r,
             r.submitted_at,
             r.request_id
        from public.leave_requests r
       where r.app_user_id = p_target_app_user_id
         and (v_status = 'ALL' or r.status = v_status)
         and (
           (
             v_month_start is not null
             and exists (
               select 1
                 from public.leave_request_days d
                where d.request_id = r.request_id
                  and d.leave_date >= v_month_start
                  and d.leave_date <= v_month_end
             )
           )
           or (
             v_month_start is null
             and exists (
               select 1
                 from public.leave_request_days d
                where d.request_id = r.request_id
                  and pg_catalog.date_part('year', d.leave_date)::integer = v_year
             )
           )
         )
       order by r.submitted_at desc, r.request_id desc
       limit v_limit
      offset v_offset
    ) sub;

  return pg_catalog.jsonb_build_object(
    'as_of_date', v_today,
    'leave_year', v_year,
    'year_month', v_year_month,
    'status_filter', v_status,
    'account', v_target_account,
    'routing', v_target_routing,
    'balance', v_balance,
    'total', v_total,
    'total_approved_units', v_total_approved_units,
    'limit', v_limit,
    'offset', v_offset,
    'items', v_items
  );
end;
$function$;

revoke all on function public.leave_management_get_employee_history(uuid, uuid, uuid, integer, text, text, integer, integer)
  from public, anon, authenticated;
grant execute on function public.leave_management_get_employee_history(uuid, uuid, uuid, integer, text, text, integer, integer)
  to service_role;

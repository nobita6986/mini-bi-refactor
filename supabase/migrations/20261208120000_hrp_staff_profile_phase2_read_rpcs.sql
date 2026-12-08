-- =============================================================================
-- HRP Staff Profile Phase 2: Read-Only Unified Profile RPCs
--
-- Scope (100% forward, strictly read-only, single transaction):
--   1. Internal STABLE helper (revoked from ALL incl. service_role):
--      - `public.hrp_profile__internal_compute_leave_readonly(uuid, date)`
--        Pure in-memory/read-only replica of `leave_management__internal_sync_employee_accruals`
--        + `leave_management__internal_compute_balance_summary` + routing + recent requests
--        with ZERO INSERT/UPDATE/DELETE mutations on `leave_lots` or `leave_ledger_entries`.
--   2. Internal STABLE helper (revoked from ALL incl. service_role):
--      - `public.hrp_profile__internal_build_unified(uuid, uuid, text, boolean, date, date, date)`
--        Builds the canonical unified profile payload across `LINKED`, `PERSON_ONLY`,
--        and `UNLINKED_ACCOUNT` states.
--   3. Public service-role STABLE RPCs (`service_role` ONLY, `hrp_profile_*` namespace):
--      - `public.hrp_profile_get_me(uuid, uuid, date, date, date)`
--      - `public.hrp_profile_get_detail_admin(uuid, uuid, uuid, date, date, date)`
--   4. Owner alignment & fail-closed `$postcheck$` enforcing STABLE volatility,
--      SECURITY DEFINER, `search_path=pg_catalog, public`, BYPASSRLS owner, and ACL.
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Strictly Read-Only Leave Calculation Helper (Zero Writes)
-- =============================================================================

create or replace function public.hrp_profile__internal_compute_leave_readonly(
  p_app_user_id uuid,
  p_as_of_date date
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_as_of date := coalesce(p_as_of_date, public.leave_management__internal_business_date());
  v_year integer := pg_catalog.date_part('year', v_as_of)::integer;
  v_current_month integer := pg_catalog.date_part('month', v_as_of)::integer;
  v_profile public.leave_employee_profiles%rowtype;
  v_policy public.leave_policy_configs%rowtype;
  v_has_profile boolean := false;
  v_profile_configured boolean := false;
  v_official_date date;
  v_start_year integer;
  v_start_month integer;
  v_m integer;
  v_month_first date;
  v_usable_from date;
  v_month_grant integer := 2;
  v_unmat_monthly integer := 0;
  v_unmat_seniority integer := 0;
  v_unmat_usable integer := 0;
  v_sen_units integer := 0;
  v_sen_date date := null;
  v_existing_sen_units integer := 0;
  v_diff_sen integer := 0;
  v_full_years integer := 0;
  v_anniv_date date;
  v_total_granted integer := 0;
  v_carry_over_units integer := 0;
  v_accrued_units integer := 0;
  v_seniority_units integer := 0;
  v_reserved_units integer := 0;
  v_consumed_units integer := 0;
  v_expired_units integer := 0;
  v_available_units integer := 0;
  v_recent_requests jsonb := '[]'::jsonb;
  v_routing_summary jsonb := null;
begin
  if p_app_user_id is null then
    return pg_catalog.jsonb_build_object(
      'profile_configured', false,
      'employment_status', 'UNCONFIGURED',
      'work_start_date', null,
      'official_effective_date', null,
      'next_seniority_effective_date', null,
      'next_seniority_units', 0,
      'balance', pg_catalog.jsonb_build_object(
        'year', v_year,
        'total_granted_units', 0,
        'carry_over_units', 0,
        'accrued_units', 0,
        'seniority_units', 0,
        'reserved_units', 0,
        'consumed_units', 0,
        'expired_units', 0,
        'available_units', 0,
        'unmaterialized_accrual_units', 0
      ),
      'recent_requests', '[]'::jsonb,
      'routing_summary', null,
      'deep_link', '/leave',
      'admin_deep_link', '/leave/admin'
    );
  end if;

  select c.*
    into v_policy
    from public.leave_policy_configs c
   where c.config_key = 'default';

  v_month_grant := coalesce(v_policy.monthly_accrual_units, 2);

  select p.*
    into v_profile
    from public.leave_employee_profiles p
   where p.app_user_id = p_app_user_id;

  if found then
    v_has_profile := true;
    v_profile_configured := (
      v_profile.employment_status in ('PROBATION', 'OFFICIAL')
      and v_profile.work_start_date is not null
      and (
        v_profile.employment_status <> 'OFFICIAL'
        or v_profile.official_effective_date is not null
      )
    );
  end if;

  -- Step 1 & 2 (pure read-only): virtually settle due RESERVED allocations (<= v_as_of)
  -- and virtually expire remaining available units on expired lots (< v_as_of).
  with settled_allocs as (
    select a.lot_id,
           coalesce(sum(a.allocated_units), 0)::integer as settled_units
      from public.leave_request_lot_allocations a
      join public.leave_requests r
        on r.request_id = a.request_id
     where r.app_user_id = p_app_user_id
       and r.status = 'APPROVED'
       and a.status = 'RESERVED'
       and a.leave_date <= v_as_of
     group by a.lot_id
  ),
  lot_step1 as (
    select l.lot_id,
           l.lot_kind,
           l.granted_units,
           l.metadata,
           l.usable_from_date,
           l.expires_after_date,
           greatest(0, l.reserved_units - coalesce(sa.settled_units, 0))::integer as eff_reserved,
           (l.consumed_units + coalesce(sa.settled_units, 0))::integer as eff_consumed,
           l.expired_units
      from public.leave_lots l
      left join settled_allocs sa
        on sa.lot_id = l.lot_id
     where l.app_user_id = p_app_user_id
       and l.leave_year = v_year
  ),
  lot_step2 as (
    select s1.lot_kind,
           s1.granted_units,
           s1.metadata,
           s1.usable_from_date,
           s1.expires_after_date,
           s1.eff_reserved,
           s1.eff_consumed,
           (
             s1.expired_units
             + case
                 when s1.expires_after_date is not null
                      and s1.expires_after_date < v_as_of
                      and (s1.granted_units - s1.eff_reserved - s1.eff_consumed - s1.expired_units) > 0
                   then (s1.granted_units - s1.eff_reserved - s1.eff_consumed - s1.expired_units)
                 else 0
               end
           )::integer as eff_expired
      from lot_step1 s1
  )
  select coalesce(sum(ls.granted_units), 0)::integer,
         coalesce(sum(ls.granted_units) filter (where ls.lot_kind = 'CARRY_OVER'), 0)::integer,
         coalesce(
           sum(coalesce((ls.metadata->>'initial_granted_units')::integer, ls.granted_units))
             filter (where ls.lot_kind in ('MONTHLY_ACCRUAL', 'PROBATION_CATCHUP')),
           0
         )::integer,
         coalesce(sum(ls.granted_units) filter (where ls.lot_kind = 'SENIORITY_GRANT'), 0)::integer,
         coalesce(sum(ls.eff_reserved), 0)::integer,
         coalesce(sum(ls.eff_consumed), 0)::integer,
         coalesce(sum(ls.eff_expired), 0)::integer,
         coalesce(
           sum(ls.granted_units - ls.eff_reserved - ls.eff_consumed - ls.eff_expired)
             filter (
               where ls.usable_from_date <= v_as_of
                 and (ls.expires_after_date is null or v_as_of <= ls.expires_after_date)
             ),
           0
         )::integer
    into v_total_granted,
         v_carry_over_units,
         v_accrued_units,
         v_seniority_units,
         v_reserved_units,
         v_consumed_units,
         v_expired_units,
         v_available_units
    from lot_step2 ls;

  -- Step 3 & 4 (pure read-only): virtual unmaterialized monthly/probation catch-up
  -- and seniority grants matching `leave_management__internal_sync_employee_accruals`.
  if v_has_profile
     and v_profile.employment_status = 'OFFICIAL'
     and v_profile.work_start_date is not null then
    v_official_date := coalesce(v_profile.official_effective_date, v_profile.work_start_date);

    if v_as_of >= v_official_date then
      v_start_year := pg_catalog.date_part('year', v_profile.work_start_date)::integer;
      if v_start_year <= v_year then
        if v_start_year = v_year then
          v_start_month := pg_catalog.date_part('month', v_profile.work_start_date)::integer;
        else
          v_start_month := 1;
        end if;

        for v_m in v_start_month..v_current_month loop
          if not exists (
            select 1
              from public.leave_lots l
             where l.app_user_id = p_app_user_id
               and l.leave_year = v_year
               and l.accrual_month = v_m
               and l.lot_kind in ('MONTHLY_ACCRUAL', 'PROBATION_CATCHUP')
          ) then
            v_month_first := pg_catalog.make_date(v_year, v_m, 1);
            v_usable_from := greatest(v_month_first, v_profile.work_start_date, v_official_date);
            v_unmat_monthly := v_unmat_monthly + v_month_grant;
            if v_usable_from <= v_as_of and v_as_of <= pg_catalog.make_date(v_year, 12, 31) then
              v_unmat_usable := v_unmat_usable + v_month_grant;
            end if;
          end if;
        end loop;

        if v_profile.next_seniority_effective_date is not null
           and v_profile.next_seniority_units > 0 then
          if pg_catalog.date_part('year', v_profile.next_seniority_effective_date)::integer = v_year
             and v_as_of >= v_profile.next_seniority_effective_date then
            v_sen_units := v_profile.next_seniority_units;
            v_sen_date := greatest(
              pg_catalog.make_date(v_year, 1, 1),
              v_profile.next_seniority_effective_date,
              v_official_date
            );
          end if;
        else
          v_full_years := pg_catalog.date_part('year', pg_catalog.age(v_as_of, v_profile.work_start_date))::integer;
          if v_full_years >= 5 and (v_full_years % 5) = 0 then
            v_anniv_date := (v_profile.work_start_date + pg_catalog.make_interval(years => v_full_years))::date;
            if pg_catalog.date_part('year', v_anniv_date)::integer = v_year
               and v_as_of >= v_anniv_date then
              v_sen_units := (v_full_years / 5) * coalesce(v_policy.default_seniority_step_units, 2);
              v_sen_date := greatest(
                pg_catalog.make_date(v_year, 1, 1),
                v_anniv_date,
                v_official_date
              );
            end if;
          end if;
        end if;

        if v_sen_units > 0 and v_sen_date is not null and v_as_of >= v_sen_date then
          v_existing_sen_units := v_seniority_units;
          v_diff_sen := v_sen_units - v_existing_sen_units;
          if v_diff_sen > 0 then
            v_unmat_seniority := v_diff_sen;
            if v_sen_date <= v_as_of and v_as_of <= pg_catalog.make_date(v_year, 12, 31) then
              v_unmat_usable := v_unmat_usable + v_diff_sen;
            end if;
          end if;
        end if;
      end if;
    end if;
  end if;

  v_total_granted := v_total_granted + v_unmat_monthly + v_unmat_seniority;
  v_accrued_units := v_accrued_units + v_unmat_monthly;
  v_seniority_units := v_seniority_units + v_unmat_seniority;
  v_available_units := v_available_units + v_unmat_usable;

  -- Recent/upcoming requests (up to 10, read-only)
  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'request_id', req.request_id,
               'status', req.status,
               'pay_treatment', req.pay_treatment,
               'requested_units', req.requested_units,
               'start_date', case when req.start_date is null then null else req.start_date::text end,
               'end_date', case when req.end_date is null then null else req.end_date::text end,
               'leave_types', req.leave_types,
               'submitted_at', public.org_department__internal_iso_utc(req.submitted_at),
               'decided_at', public.org_department__internal_iso_utc(req.decided_at)
             )
             order by req.submitted_at desc, req.request_id desc
           ),
           '[]'::jsonb
         )
    into v_recent_requests
    from (
      select r.request_id,
             r.status,
             r.pay_treatment,
             r.requested_units,
             r.submitted_at,
             r.decided_at,
             min(d.leave_date) as start_date,
             max(d.leave_date) as end_date,
             coalesce(
               pg_catalog.jsonb_agg(distinct d.leave_type order by d.leave_type asc)
                 filter (where d.leave_type is not null),
               '[]'::jsonb
             ) as leave_types
        from public.leave_requests r
        left join public.leave_request_days d
          on d.request_id = r.request_id
       where r.app_user_id = p_app_user_id
       group by r.request_id, r.status, r.pay_treatment, r.requested_units, r.submitted_at, r.decided_at
       order by r.submitted_at desc, r.request_id desc
       limit 10
    ) req;

  v_routing_summary := public.leave_management__internal_resolve_routing(p_app_user_id, v_as_of);

  return pg_catalog.jsonb_build_object(
    'profile_configured', v_profile_configured,
    'employment_status', case when v_has_profile then v_profile.employment_status else 'UNCONFIGURED' end,
    'work_start_date', case when v_has_profile and v_profile.work_start_date is not null then v_profile.work_start_date::text else null end,
    'official_effective_date', case when v_has_profile and v_profile.official_effective_date is not null then v_profile.official_effective_date::text else null end,
    'next_seniority_effective_date', case when v_has_profile and v_profile.next_seniority_effective_date is not null then v_profile.next_seniority_effective_date::text else null end,
    'next_seniority_units', case when v_has_profile then v_profile.next_seniority_units else 0 end,
    'balance', pg_catalog.jsonb_build_object(
      'year', v_year,
      'total_granted_units', v_total_granted,
      'carry_over_units', v_carry_over_units,
      'accrued_units', v_accrued_units,
      'seniority_units', v_seniority_units,
      'reserved_units', v_reserved_units,
      'consumed_units', v_consumed_units,
      'expired_units', v_expired_units,
      'available_units', v_available_units,
      'unmaterialized_accrual_units', (v_unmat_monthly + v_unmat_seniority)
    ),
    'recent_requests', coalesce(v_recent_requests, '[]'::jsonb),
    'routing_summary', v_routing_summary,
    'deep_link', '/leave',
    'admin_deep_link', '/leave/admin'
  );
end;
$function$;

revoke all on function public.hrp_profile__internal_compute_leave_readonly(uuid, date)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 2: Unified Read-Only Profile Builder Helper
-- =============================================================================

create or replace function public.hrp_profile__internal_build_unified(
  p_person_id uuid,
  p_unlinked_app_user_id uuid,
  p_viewer_mode text,
  p_can_edit_fields boolean,
  p_from_date date,
  p_to_date date,
  p_as_of_date date
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today date := public.direct_entry_authorization_date();
  v_as_of date := coalesce(p_as_of_date, v_today);
  v_from date;
  v_to date;

  v_person public.organization_persons%rowtype;
  v_has_person boolean := false;
  v_active_link public.organization_account_person_links%rowtype;
  v_has_active_link boolean := false;

  v_target_app_user_id uuid := null;
  v_target_user public.direct_entry_app_users%rowtype;
  v_has_target_user boolean := false;
  v_target_login_id text := null;
  v_all_linked_app_user_ids uuid[] := array[]::uuid[];

  v_profile_state text;
  v_guidance text := null;

  v_leave_json jsonb;
  v_leave_work_start date := null;
  v_leave_official_date date := null;
  v_leave_emp_status text := 'UNCONFIGURED';
  v_date_sync_status text := 'BOTH_MISSING';
  v_missing_fields text[] := array[]::text[];

  v_person_json jsonb := null;
  v_employment_dates_json jsonb;
  v_account_json jsonb := null;
  v_account_link_history jsonb := '[]'::jsonb;

  v_active_dept_id uuid := null;
  v_active_dept_json jsonb := null;
  v_dept_history jsonb := '[]'::jsonb;
  v_dept_head_assignments jsonb := '[]'::jsonb;
  v_has_active_dept_head boolean := false;

  v_recruiter_id uuid := null;
  v_recruiter_row public.recruiters%rowtype;
  v_has_recruiter boolean := false;
  v_rec_link_verified boolean := false;
  v_rec_link_is_current boolean := false;
  v_rec_link_suspended boolean := false;
  v_recruiter_json jsonb := null;
  v_current_teams jsonb := '[]'::jsonb;
  v_team_history jsonb := '[]'::jsonb;

  v_tl_assignments jsonb := '[]'::jsonb;
  v_has_effective_tl boolean := false;
  v_pm_assignments jsonb := '[]'::jsonb;
  v_has_effective_pm boolean := false;
  v_pa_assignments jsonb := '[]'::jsonb;
  v_has_effective_pa boolean := false;
  v_business_roles text[] := array[]::text[];
  v_app_authz_groups jsonb := '[]'::jsonb;

  v_hired_confirmed integer := 0;
  v_hired_direct integer := 0;
  v_hired_ctv integer := 0;
  v_proxy_by_others integer := 0;
  v_entered_for_others integer := 0;
  v_pending_transfer integer := 0;
  v_kpi_by_project jsonb := '[]'::jsonb;
  v_kpi_by_team jsonb := '[]'::jsonb;
  v_hist_recruiter_links jsonb := '[]'::jsonb;
  v_recruitment_kpi_json jsonb;

  v_branch_name text := 'Trụ sở chính (HQ)';
  v_slot_policy_name text := 'Mặc định';
  v_checkin_days integer := 0;
  v_pending_explanations integer := 0;
  v_approved_explanations integer := 0;
  v_attendance_json jsonb;

  v_active_obligations integer := 0;
  v_overdue_obligations integer := 0;
  v_submitted_reports integer := 0;
  v_active_delegations integer := 0;
  v_work_reports_json jsonb;

  v_approval_duties jsonb := '[]'::jsonb;
  v_leave_auth jsonb := null;
  v_is_full_admin boolean := false;
  v_can_review_changes boolean := false;
  v_can_review_holds boolean := false;
  v_can_review_work_reports boolean := false;

  v_audit_history jsonb := '[]'::jsonb;
begin
  -- Resolve period bounds
  if p_from_date is null and p_to_date is null then
    v_from := pg_catalog.make_date(
      pg_catalog.date_part('year', v_today)::integer,
      pg_catalog.date_part('month', v_today)::integer,
      1
    );
    v_to := v_today;
  elsif p_from_date is not null and p_to_date is null then
    v_from := p_from_date;
    v_to := v_today;
  elsif p_from_date is null and p_to_date is not null then
    v_from := pg_catalog.make_date(
      pg_catalog.date_part('year', p_to_date)::integer,
      pg_catalog.date_part('month', p_to_date)::integer,
      1
    );
    v_to := p_to_date;
  else
    v_from := p_from_date;
    v_to := p_to_date;
  end if;

  if v_from > v_to then
    raise exception 'HRP_PROFILE_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  -- Resolve identity state: LINKED | PERSON_ONLY | UNLINKED_ACCOUNT
  if p_person_id is not null then
    select p.*
      into v_person
      from public.organization_persons p
     where p.person_id = p_person_id;

    if not found then
      raise exception 'PERSON_NOT_FOUND' using errcode = 'PT404';
    end if;
    v_has_person := true;

    select l.*
      into v_active_link
      from public.organization_account_person_links l
     where l.person_id = p_person_id
       and l.ended_at is null
       and not public.direct_entry_authz__internal_is_external_account(l.app_user_id)
     order by l.started_at desc, l.link_id desc
     limit 1;

    if found then
      v_has_active_link := true;
      v_target_app_user_id := v_active_link.app_user_id;
      v_profile_state := 'LINKED';
    else
      v_profile_state := 'PERSON_ONLY';
    end if;

    select coalesce(pg_catalog.array_agg(distinct l.app_user_id), array[]::uuid[])
      into v_all_linked_app_user_ids
      from public.organization_account_person_links l
     where l.person_id = p_person_id;
  else
    v_profile_state := 'UNLINKED_ACCOUNT';
    v_target_app_user_id := p_unlinked_app_user_id;
    v_guidance := 'Tài khoản HRP này chưa được liên kết với hồ sơ nhân sự (organization_persons). Vui lòng liên hệ Quản trị viên để liên kết tài khoản tại trang Quản lý nhân sự tổ chức (/admin/organization/persons).';
    if v_target_app_user_id is not null then
      v_all_linked_app_user_ids := array[v_target_app_user_id];
    end if;
  end if;

  if v_target_app_user_id is not null then
    select u.*
      into v_target_user
      from public.direct_entry_app_users u
     where u.app_user_id = v_target_app_user_id;

    if found then
      v_has_target_user := true;
      select pg_catalog.lower(
               nullif(
                 pg_catalog.btrim(
                   pg_catalog.split_part(
                     coalesce(pg_catalog.to_jsonb(au)->>'email', ''),
                     pg_catalog.chr(64),
                     1
                   )
                 ),
                 ''
               )
             )
        into v_target_login_id
        from auth.users au
       where au.id = v_target_user.auth_subject;
    end if;
  end if;

  -- Compute leave readonly early so employment_dates and person.missing_fields stay 100% aligned
  v_leave_json := public.hrp_profile__internal_compute_leave_readonly(v_target_app_user_id, v_as_of);
  v_leave_emp_status := coalesce(v_leave_json->>'employment_status', 'UNCONFIGURED');
  v_leave_work_start := nullif(v_leave_json->>'work_start_date', '')::date;
  v_leave_official_date := nullif(v_leave_json->>'official_effective_date', '')::date;

  if v_has_person then
    if v_person.joined_on is null and v_leave_work_start is null then
      v_date_sync_status := 'BOTH_MISSING';
    elsif v_person.joined_on is not null and v_leave_work_start is null then
      v_date_sync_status := 'ONLY_ORG_DATE';
    elsif v_person.joined_on is null and v_leave_work_start is not null then
      v_date_sync_status := 'ONLY_LEAVE_DATE';
    elsif v_person.joined_on = v_leave_work_start then
      v_date_sync_status := 'MATCH';
    else
      v_date_sync_status := 'MISMATCH';
    end if;

    if v_person.phone is null then v_missing_fields := pg_catalog.array_append(v_missing_fields, 'phone'); end if;
    if v_person.contact_email is null then v_missing_fields := pg_catalog.array_append(v_missing_fields, 'contact_email'); end if;
    if v_person.address is null then v_missing_fields := pg_catalog.array_append(v_missing_fields, 'address'); end if;
    if v_person.job_title is null then v_missing_fields := pg_catalog.array_append(v_missing_fields, 'job_title'); end if;
    if v_person.joined_on is null then v_missing_fields := pg_catalog.array_append(v_missing_fields, 'joined_on'); end if;
    if v_leave_work_start is null then v_missing_fields := pg_catalog.array_append(v_missing_fields, 'leave_work_start_date'); end if;
    if v_leave_official_date is null then v_missing_fields := pg_catalog.array_append(v_missing_fields, 'leave_official_effective_date'); end if;

    v_person_json := pg_catalog.jsonb_build_object(
      'person_id', v_person.person_id,
      'employee_code', v_person.employee_code,
      'full_name', v_person.full_name,
      'status', v_person.status,
      'joined_on', case when v_person.joined_on is null then null else v_person.joined_on::text end,
      'phone', v_person.phone,
      'contact_email', v_person.contact_email,
      'address', v_person.address,
      'job_title', v_person.job_title,
      'recruiter_id', v_person.recruiter_id,
      'deactivated_at', public.org_department__internal_iso_utc(v_person.deactivated_at),
      'deactivate_reason', v_person.deactivate_reason,
      'version', v_person.version,
      'updated_at', public.org_department__internal_iso_utc(v_person.updated_at),
      'missing_fields', pg_catalog.to_jsonb(v_missing_fields)
    );
  else
    if v_leave_work_start is not null then
      v_date_sync_status := 'ONLY_LEAVE_DATE';
    else
      v_date_sync_status := 'BOTH_MISSING';
    end if;
  end if;

  v_employment_dates_json := pg_catalog.jsonb_build_object(
    'org_joined_on', case when v_has_person and v_person.joined_on is not null then v_person.joined_on::text else null end,
    'leave_work_start_date', case when v_leave_work_start is not null then v_leave_work_start::text else null end,
    'leave_official_effective_date', case when v_leave_official_date is not null then v_leave_official_date::text else null end,
    'leave_employment_status', v_leave_emp_status,
    'date_sync_status', v_date_sync_status
  );

  -- Account & Account Link History
  if v_has_target_user then
    v_account_json := pg_catalog.jsonb_build_object(
      'app_user_id', v_target_user.app_user_id,
      'login_id', v_target_login_id,
      'display_name', v_target_user.display_name,
      'enabled', v_target_user.enabled,
      'started_at', case when v_has_active_link then public.org_department__internal_iso_utc(v_active_link.started_at) else null end,
      'source_kind', case when v_has_active_link then v_active_link.source_kind else null end,
      'evidence_date', case when v_has_active_link and v_active_link.evidence_date is not null then v_active_link.evidence_date::text else null end,
      'account_created_at', public.org_department__internal_iso_utc(v_target_user.created_at),
      'created_at', public.org_department__internal_iso_utc(v_target_user.created_at)
    );
  end if;

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'link_id', l.link_id,
               'person_id', l.person_id,
               'app_user_id', l.app_user_id,
               'login_id', pg_catalog.lower(
                 nullif(
                   pg_catalog.btrim(
                     pg_catalog.split_part(
                       coalesce(pg_catalog.to_jsonb(au)->>'email', ''),
                       pg_catalog.chr(64),
                       1
                     )
                   ),
                   ''
                 )
               ),
               'display_name', u.display_name,
               'enabled', u.enabled,
               'is_active', (l.ended_at is null),
               'started_at', public.org_department__internal_iso_utc(l.started_at),
               'ended_at', public.org_department__internal_iso_utc(l.ended_at),
               'source_kind', l.source_kind,
               'evidence_date', case when l.evidence_date is null then null else l.evidence_date::text end,
               'reason', l.reason,
               'ended_reason', l.ended_reason
             )
             order by l.started_at desc, l.link_id desc
           ),
           '[]'::jsonb
         )
    into v_account_link_history
    from public.organization_account_person_links l
    join public.direct_entry_app_users u
      on u.app_user_id = l.app_user_id
    left join auth.users au
      on au.id = u.auth_subject
   where (v_has_person and l.person_id = p_person_id)
      or (not v_has_person and v_target_app_user_id is not null and l.app_user_id = v_target_app_user_id);

  -- Organization Departments & Department Head Assignments
  if v_has_person then
    select m.department_id,
           pg_catalog.jsonb_build_object(
             'membership_id', m.membership_id,
             'department_id', d.department_id,
             'system_key', d.system_key,
             'code', d.code,
             'name', d.name,
             'started_at', public.org_department__internal_iso_utc(m.started_at),
             'source_kind', m.source_kind,
             'evidence_date', case when m.evidence_date is null then null else m.evidence_date::text end
           )
      into v_active_dept_id, v_active_dept_json
      from public.organization_person_department_memberships m
      join public.organization_departments d
        on d.department_id = m.department_id
     where m.person_id = p_person_id
       and m.ended_at is null
     order by m.started_at desc, m.membership_id desc
     limit 1;

    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'membership_id', m.membership_id,
                 'department_id', d.department_id,
                 'system_key', d.system_key,
                 'code', d.code,
                 'name', d.name,
                 'is_active', (m.ended_at is null),
                 'started_at', public.org_department__internal_iso_utc(m.started_at),
                 'ended_at', public.org_department__internal_iso_utc(m.ended_at),
                 'source_kind', m.source_kind,
                 'evidence_date', case when m.evidence_date is null then null else m.evidence_date::text end,
                 'reason', m.reason,
                 'ended_reason', m.ended_reason
               )
               order by m.started_at desc, m.membership_id desc
             ),
             '[]'::jsonb
           )
      into v_dept_history
      from public.organization_person_department_memberships m
      join public.organization_departments d
        on d.department_id = m.department_id
     where m.person_id = p_person_id;

    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'head_assignment_id', h.head_assignment_id,
                 'department_id', d.department_id,
                 'system_key', d.system_key,
                 'code', d.code,
                 'name', d.name,
                 'is_active', (h.ended_at is null and d.is_active),
                 'started_at', public.org_department__internal_iso_utc(h.started_at),
                 'ended_at', public.org_department__internal_iso_utc(h.ended_at),
                 'source_kind', h.source_kind,
                 'evidence_date', case when h.evidence_date is null then null else h.evidence_date::text end
               )
               order by h.started_at desc, h.head_assignment_id desc
             ),
             '[]'::jsonb
           ),
           coalesce(bool_or(h.ended_at is null and d.is_active), false)
      into v_dept_head_assignments, v_has_active_dept_head
      from public.organization_department_heads h
      join public.organization_departments d
        on d.department_id = h.department_id
     where h.person_id = p_person_id;
  end if;

  -- Recruiter & Teams
  if v_has_person and v_person.recruiter_id is not null then
    v_recruiter_id := v_person.recruiter_id;
  elsif v_target_app_user_id is not null then
    select rl.recruiter_id
      into v_recruiter_id
      from public.direct_entry_app_user_recruiter_links rl
     where rl.app_user_id = v_target_app_user_id
     order by (rl.verified and rl.is_current) desc,
              (rl.verified and rl.suspended_by_account_disable) desc,
              rl.valid_from desc,
              rl.created_at desc,
              rl.link_id desc
     limit 1;
  end if;

  if v_recruiter_id is not null then
    select r.*
      into v_recruiter_row
      from public.recruiters r
     where r.recruiter_id = v_recruiter_id;

    if found then
      v_has_recruiter := true;

      if v_target_app_user_id is not null then
        select coalesce(rl.verified, false),
               coalesce(rl.is_current, false),
               coalesce(rl.suspended_by_account_disable, false)
          into v_rec_link_verified, v_rec_link_is_current, v_rec_link_suspended
          from public.direct_entry_app_user_recruiter_links rl
         where rl.app_user_id = v_target_app_user_id
           and rl.recruiter_id = v_recruiter_id
         order by (rl.verified and rl.is_current) desc,
                  rl.valid_from desc,
                  rl.created_at desc,
                  rl.link_id desc
         limit 1;
      end if;

      select coalesce(
               pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object(
                   'membership_id', tm.membership_id,
                   'team_id', t.team_id,
                   'team_code', t.code,
                   'team_name', t.display_name,
                   'team_active', t.active,
                   'valid_from', tm.valid_from::text,
                   'valid_to', case when tm.valid_to is null then null else tm.valid_to::text end,
                   'is_current', tm.is_current
                 )
                 order by tm.valid_from desc, tm.created_at desc, tm.membership_id desc
               ) filter (where tm.is_current),
               '[]'::jsonb
             ),
             coalesce(
               pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object(
                   'membership_id', tm.membership_id,
                   'team_id', t.team_id,
                   'team_code', t.code,
                   'team_name', t.display_name,
                   'team_active', t.active,
                   'valid_from', tm.valid_from::text,
                   'valid_to', case when tm.valid_to is null then null else tm.valid_to::text end,
                   'is_current', tm.is_current
                 )
                 order by tm.valid_from desc, tm.created_at desc, tm.membership_id desc
               ),
               '[]'::jsonb
             )
        into v_current_teams, v_team_history
        from public.recruiter_team_memberships tm
        join public.teams t
          on t.team_id = tm.team_id
       where tm.recruiter_id = v_recruiter_id;

      v_recruiter_json := pg_catalog.jsonb_build_object(
        'recruiter_id', v_recruiter_row.recruiter_id,
        'personnel_code', v_recruiter_row.personnel_code,
        'display_name', v_recruiter_row.display_name,
        'personnel_position', v_recruiter_row.personnel_position,
        'active', v_recruiter_row.active,
        'link_verified', coalesce(v_rec_link_verified, false),
        'link_is_current', coalesce(v_rec_link_is_current, false),
        'link_suspended_by_disable', coalesce(v_rec_link_suspended, false),
        'current_teams', coalesce(v_current_teams, '[]'::jsonb),
        'team_history', coalesce(v_team_history, '[]'::jsonb)
      );
    end if;
  end if;

  -- Team Leader Assignments (current & historical across active/historical accounts or recruiter)
  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'assignment_id', row_data.assignment_id,
               'team_id', row_data.team_id,
               'team_code', row_data.team_code,
               'team_name', row_data.team_name,
               'team_active', row_data.team_active,
               'leader_app_user_id', row_data.leader_app_user_id,
               'leader_recruiter_id', row_data.leader_recruiter_id,
               'valid_from', row_data.valid_from::text,
               'valid_to', case when row_data.valid_to is null then null else row_data.valid_to::text end,
               'is_current', row_data.is_current,
               'suspended_by_account_disable', row_data.suspended_by_account_disable,
               'runtime_effective', row_data.runtime_effective
             )
             order by row_data.is_current desc, row_data.valid_from desc, row_data.created_at desc, row_data.assignment_id desc
           ),
           '[]'::jsonb
         ),
         coalesce(bool_or(row_data.runtime_effective and row_data.leader_app_user_id = v_target_app_user_id), false)
    into v_tl_assignments, v_has_effective_tl
    from (
      select tla.assignment_id,
             tla.team_id,
             t.code as team_code,
             t.display_name as team_name,
             t.active as team_active,
             tla.leader_app_user_id,
             tla.leader_recruiter_id,
             tla.valid_from,
             tla.valid_to,
             tla.is_current,
             tla.suspended_by_account_disable,
             tla.created_at,
             public.direct_entry__internal_team_leader_assignment_effective(tla.assignment_id, v_as_of) as runtime_effective
        from public.direct_entry_team_leader_assignments tla
        join public.teams t
          on t.team_id = tla.team_id
       where (
               pg_catalog.cardinality(v_all_linked_app_user_ids) > 0
               and tla.leader_app_user_id = any(v_all_linked_app_user_ids)
             )
          or (v_recruiter_id is not null and tla.leader_recruiter_id = v_recruiter_id)
    ) row_data;

  -- Project Manager Assignments (current & historical with runtime_effective + drift_reason)
  if v_recruiter_id is not null then
    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'assignment_id', pm.assignment_id,
                 'project_id', pm.project_id,
                 'project_name', pm.project_name,
                 'project_active', pm.project_active,
                 'valid_from', pm.valid_from::text,
                 'valid_to', case when pm.valid_to is null then null else pm.valid_to::text end,
                 'is_current', pm.is_current,
                 'revoked_at', public.org_department__internal_iso_utc(pm.revoked_at),
                 'runtime_effective', pm.runtime_effective,
                 'drift_reason', pm.drift_reason
               )
               order by pm.is_current desc, pm.valid_from desc, pm.created_at desc, pm.assignment_id desc
             ),
             '[]'::jsonb
           ),
           coalesce(bool_or(pm.runtime_effective), false)
      into v_pm_assignments, v_has_effective_pm
      from (
        select a.assignment_id,
               a.project_id,
               p.display_name as project_name,
               p.active as project_active,
               a.valid_from,
               a.valid_to,
               a.is_current,
               a.revoked_at,
               a.created_at,
               (
                 a.is_current
                 and a.revoked_at is null
                 and v_target_app_user_id is not null
                 and public.salary_advance__internal_is_effective_project_manager(
                   v_target_app_user_id, a.project_id, v_as_of
                 )
               ) as runtime_effective,
               case
                 when a.revoked_at is not null or a.valid_to is not null then null
                 when v_target_app_user_id is null then 'NO_ACTIVE_ACCOUNT_LINK'
                 when not coalesce(v_target_user.enabled, false) then 'ACCOUNT_DISABLED'
                 when not coalesce(v_recruiter_row.active, false) then 'RECRUITER_INACTIVE'
                 when not (coalesce(v_rec_link_verified, false) and coalesce(v_rec_link_is_current, false) and not coalesce(v_rec_link_suspended, false))
                   then 'RECRUITER_LINK_INACTIVE_OR_UNVERIFIED'
                 when a.valid_from > v_as_of
                   then 'OUTSIDE_EFFECTIVE_DATE'
                 when not a.is_current
                   then 'ASSIGNMENT_NOT_CURRENT'
                 when not public.salary_advance__internal_is_effective_project_manager(
                   v_target_app_user_id, a.project_id, v_as_of
                 ) then 'RECRUITER_LINK_CONFLICT'
                 when not p.active then 'PROJECT_INACTIVE'
                 else null
               end as drift_reason
          from public.direct_entry_project_manager_assignments a
          join public.direct_entry_projects p
            on p.project_id = a.project_id
         where a.manager_recruiter_id = v_recruiter_id
      ) pm;
  end if;

  -- Project Accountant Assignments (current & historical, with in_accounting_dept)
  if pg_catalog.cardinality(v_all_linked_app_user_ids) > 0 then
    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'assignment_id', pa_row.assignment_id,
                 'project_id', pa_row.project_id,
                 'project_name', pa_row.project_name,
                 'project_active', pa_row.project_active,
                 'accountant_user_id', pa_row.accountant_user_id,
                 'valid_from', pa_row.valid_from::text,
                 'valid_to', case when pa_row.valid_to is null then null else pa_row.valid_to::text end,
                 'is_current', pa_row.is_current,
                 'ended_at', public.org_department__internal_iso_utc(pa_row.ended_at),
                 'in_accounting_dept', pa_row.in_accounting_dept,
                 'runtime_effective', pa_row.runtime_effective
               )
               order by pa_row.is_current desc, pa_row.valid_from desc, pa_row.created_at desc, pa_row.assignment_id desc
             ),
             '[]'::jsonb
           ),
           coalesce(bool_or(pa_row.runtime_effective), false)
      into v_pa_assignments, v_has_effective_pa
      from (
        select pa.assignment_id,
               pa.project_id,
               p.display_name as project_name,
               p.active as project_active,
               pa.accountant_user_id,
               pa.valid_from,
               pa.valid_to,
               (pa.valid_to is null) as is_current,
               pa.ended_at,
               pa.created_at,
               public.org_department__internal_has_active_membership(
                 pa.accountant_user_id, 'ACCOUNTING', v_as_of
               ) as in_accounting_dept,
               (
                 pa.valid_to is null
                 and pa.valid_from <= v_as_of
                 and pa.accountant_user_id = v_target_app_user_id
                 and coalesce(v_target_user.enabled, false)
                 and public.org_department__internal_has_active_membership(
                   pa.accountant_user_id, 'ACCOUNTING', v_as_of
                 )
               ) as runtime_effective
          from public.vendor_finance_project_accountants pa
          join public.direct_entry_projects p
            on p.project_id = pa.project_id
         where pa.accountant_user_id = any(v_all_linked_app_user_ids)
      ) pa_row;
  end if;

  -- Business / contextual roles (explicitly separated from app_authz_groups)
  if v_has_active_dept_head then
    v_business_roles := pg_catalog.array_append(v_business_roles, 'DEPARTMENT_HEAD');
  end if;
  if v_has_effective_tl then
    v_business_roles := pg_catalog.array_append(v_business_roles, 'TEAM_LEADER');
  end if;
  if v_has_effective_pm then
    v_business_roles := pg_catalog.array_append(v_business_roles, 'PROJECT_MANAGER');
  end if;
  if v_has_effective_pa then
    v_business_roles := pg_catalog.array_append(v_business_roles, 'PROJECT_ACCOUNTANT');
  end if;

  -- App Authz Permission Groups (with cross_department_drift check)
  if v_target_app_user_id is not null then
    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'membership_id', gm.membership_id,
                 'group_id', g.group_id,
                 'group_code', g.code,
                 'group_name', g.name,
                 'is_system_admin', g.is_system_admin,
                 'group_active', g.active,
                 'department_id', g.department_id,
                 'department_code', gd.code,
                 'department_name', gd.name,
                 'department_system_key', gd.system_key,
                 'team_id', g.team_id,
                 'team_code', gt.code,
                 'team_name', gt.display_name,
                 'started_at', public.org_department__internal_iso_utc(gm.started_at),
                 'source_kind', gm.source_kind,
                 'is_protected', gm.is_protected,
                 'cross_department_drift', (
                   v_active_dept_id is not null
                   and g.department_id is distinct from v_active_dept_id
                 )
               )
               order by g.is_system_admin desc, g.code asc, gm.membership_id asc
             ),
             '[]'::jsonb
           )
      into v_app_authz_groups
      from public.authz_user_group_members gm
      join public.authz_user_groups g
        on g.group_id = gm.group_id
      join public.organization_departments gd
        on gd.department_id = g.department_id
      left join public.teams gt
        on gt.team_id = g.team_id
     where gm.app_user_id = v_target_app_user_id
       and gm.ended_at is null;
  end if;

  -- Recruitment KPI (strictly recruiter_id-keyed, 100% parity with Dashboard reporting)
  if v_recruiter_id is not null then
    with confirmed_entries as materialized (
      select e.entry_id,
             e.project_id,
             p.display_name as project_name,
             e.team_id,
             t.code as team_code,
             t.display_name as team_name,
             t.active as team_active,
             e.provider_type,
             e.collaborator_id,
             e.created_by_user_id
        from public.direct_entries e
        join public.direct_entry_submissions s
          on s.submission_id = e.submission_id
        join public.direct_entry_projects p
          on p.project_id = e.project_id
        left join public.teams t
          on t.team_id = e.team_id
       where s.state = 'SUBMITTED'
         and e.deleted_at is null
         and e.voided_at is null
         and e.recruiter_id = v_recruiter_id
         and e.intake_confirmation_status = 'CONFIRMED'
         and coalesce((e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, e.first_work_date) >= v_from
         and coalesce((e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, e.first_work_date) <= v_to
    )
    select count(*)::integer,
           count(*) filter (where ce.provider_type = 'hrp' and ce.collaborator_id is null)::integer,
           count(*) filter (where ce.provider_type = 'hrp' and ce.collaborator_id is not null)::integer,
           count(*) filter (where ce.created_by_user_id is distinct from v_target_app_user_id)::integer,
           coalesce((
             select pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'project_id', bp.project_id,
                        'project_name', bp.project_name,
                        'hired_confirmed_count', bp.hired_confirmed_count,
                        'hired_direct_count', bp.hired_direct_count,
                        'hired_ctv_count', bp.hired_ctv_count
                      )
                      order by bp.hired_confirmed_count desc, bp.project_id asc
                    )
               from (
                 select ce2.project_id,
                        ce2.project_name,
                        count(*)::integer as hired_confirmed_count,
                        count(*) filter (where ce2.provider_type = 'hrp' and ce2.collaborator_id is null)::integer as hired_direct_count,
                        count(*) filter (where ce2.provider_type = 'hrp' and ce2.collaborator_id is not null)::integer as hired_ctv_count
                   from confirmed_entries ce2
                  group by ce2.project_id, ce2.project_name
               ) bp
           ), '[]'::jsonb),
           coalesce((
             select pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'team_id', bt.team_id,
                        'team_code', bt.team_code,
                        'team_name', bt.team_name,
                        'team_active', bt.team_active,
                        'hired_confirmed_count', bt.hired_confirmed_count,
                        'hired_direct_count', bt.hired_direct_count,
                        'hired_ctv_count', bt.hired_ctv_count
                      )
                      order by bt.hired_confirmed_count desc, bt.team_code asc nulls last, bt.team_id asc nulls last
                    )
               from (
                 select ce3.team_id,
                        ce3.team_code,
                        ce3.team_name,
                        ce3.team_active,
                        count(*)::integer as hired_confirmed_count,
                        count(*) filter (where ce3.provider_type = 'hrp' and ce3.collaborator_id is null)::integer as hired_direct_count,
                        count(*) filter (where ce3.provider_type = 'hrp' and ce3.collaborator_id is not null)::integer as hired_ctv_count
                   from confirmed_entries ce3
                  group by ce3.team_id, ce3.team_code, ce3.team_name, ce3.team_active
               ) bt
           ), '[]'::jsonb)
      into v_hired_confirmed,
           v_hired_direct,
           v_hired_ctv,
           v_proxy_by_others,
           v_kpi_by_project,
           v_kpi_by_team
      from confirmed_entries ce;

    select count(*)::integer
      into v_pending_transfer
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
     where s.state = 'SUBMITTED'
       and e.deleted_at is null
       and e.voided_at is null
       and e.recruiter_id = v_recruiter_id
       and e.intake_confirmation_status = 'PENDING';
  end if;

  if v_target_app_user_id is not null then
    select count(*)::integer
      into v_entered_for_others
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
     where s.state = 'SUBMITTED'
       and e.deleted_at is null
       and e.voided_at is null
       and e.intake_confirmation_status = 'CONFIRMED'
       and e.created_by_user_id = v_target_app_user_id
       and e.recruiter_id is distinct from v_recruiter_id
       and coalesce((e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, e.first_work_date) >= v_from
       and coalesce((e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, e.first_work_date) <= v_to;
  end if;

  -- Historical account recruiter links (for account swaps with distinct recruiter_ids)
  if pg_catalog.cardinality(v_all_linked_app_user_ids) > 0 then
    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'app_user_id', hl.app_user_id,
                 'recruiter_id', hl.recruiter_id,
                 'personnel_code', hl.personnel_code,
                 'display_name', hl.display_name,
                 'valid_from', hl.valid_from::text,
                 'valid_to', case when hl.valid_to is null then null else hl.valid_to::text end,
                 'is_current', hl.is_current,
                 'hired_confirmed_count_in_period', hl.hired_confirmed_count_in_period
               )
               order by hl.valid_from desc, hl.recruiter_id asc
             ),
             '[]'::jsonb
           )
      into v_hist_recruiter_links
      from (
        select distinct on (rl.app_user_id, rl.recruiter_id)
               rl.app_user_id,
               rl.recruiter_id,
               r.personnel_code,
               r.display_name,
               rl.valid_from,
               rl.valid_to,
               rl.is_current,
               (
                 select count(*)::integer
                   from public.direct_entries e
                   join public.direct_entry_submissions s
                     on s.submission_id = e.submission_id
                  where s.state = 'SUBMITTED'
                    and e.deleted_at is null
                    and e.voided_at is null
                    and e.intake_confirmation_status = 'CONFIRMED'
                    and e.recruiter_id = rl.recruiter_id
                    and coalesce((e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, e.first_work_date) >= v_from
                    and coalesce((e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, e.first_work_date) <= v_to
               ) as hired_confirmed_count_in_period
          from public.direct_entry_app_user_recruiter_links rl
          join public.recruiters r
            on r.recruiter_id = rl.recruiter_id
         where rl.app_user_id = any(v_all_linked_app_user_ids)
           and rl.recruiter_id is distinct from v_recruiter_id
         order by rl.app_user_id, rl.recruiter_id, rl.valid_from desc, rl.created_at desc
      ) hl;
  end if;

  v_recruitment_kpi_json := pg_catalog.jsonb_build_object(
    'recruiter_id', v_recruiter_id,
    'has_recruiter_profile', v_has_recruiter,
    'hired_confirmed_count', coalesce(v_hired_confirmed, 0),
    'hired_direct_count', coalesce(v_hired_direct, 0),
    'hired_ctv_count', coalesce(v_hired_ctv, 0),
    'proxy_entered_by_others_count', coalesce(v_proxy_by_others, 0),
    'entered_for_others_count', coalesce(v_entered_for_others, 0),
    'pending_transfer_count', coalesce(v_pending_transfer, 0),
    'by_project', coalesce(v_kpi_by_project, '[]'::jsonb),
    'by_team_snapshot', coalesce(v_kpi_by_team, '[]'::jsonb),
    'historical_account_recruiter_links', coalesce(v_hist_recruiter_links, '[]'::jsonb)
  );

  -- Attendance (strictly read-only)
  if v_target_app_user_id is not null then
    select coalesce(
             (
               select b.display_name
                 from public.attendance_branch_assignments ba
                 join public.attendance_branches b
                   on b.branch_id = ba.branch_id
                where ba.app_user_id = v_target_app_user_id
                  and ba.revoked_at is null
                  and ba.valid_from <= v_as_of
                  and (ba.valid_to is null or v_as_of < ba.valid_to)
                order by ba.valid_from desc, ba.created_at desc, ba.assignment_id desc
                limit 1
             ),
             'Trụ sở chính (HQ)'
           )
      into v_branch_name;

    select coalesce(
             (
               select sp.display_name
                 from public.attendance_slot_policy_assignments pa
                 join public.attendance_slot_policy_profiles sp
                   on sp.profile_id = pa.profile_id
                where pa.app_user_id = v_target_app_user_id
                  and not pa.superseded_same_day
                  and pa.revoked_at is null
                  and pa.valid_from <= v_as_of
                  and (pa.valid_to is null or v_as_of < pa.valid_to)
                order by pa.valid_from desc, pa.assigned_at desc, pa.assignment_id desc
                limit 1
             ),
             'Mặc định'
           )
      into v_slot_policy_name;

    select count(distinct c.business_date)::integer
      into v_checkin_days
      from public.attendance_checkins c
     where c.app_user_id = v_target_app_user_id
       and c.business_date >= v_from
       and c.business_date <= v_to;

    select count(*) filter (where ae.status = 'PENDING')::integer,
           count(*) filter (
             where ae.status = 'APPROVED'
               and ae.business_date >= v_from
               and ae.business_date <= v_to
           )::integer
      into v_pending_explanations, v_approved_explanations
      from public.attendance_explanations ae
     where ae.app_user_id = v_target_app_user_id;
  end if;

  v_attendance_json := pg_catalog.jsonb_build_object(
    'branch_name', v_branch_name,
    'slot_policy_name', v_slot_policy_name,
    'period_checkin_days_count', coalesce(v_checkin_days, 0),
    'pending_explanations_count', coalesce(v_pending_explanations, 0),
    'approved_explanations_count', coalesce(v_approved_explanations, 0),
    'deep_link', case when p_viewer_mode = 'ADMIN' then '/admin/attendance' else '/leave?tab=explanations' end
  );

  -- Work Reports (strictly read-only)
  if v_target_app_user_id is not null then
    select count(*) filter (
             where o.obligation_status = 'ACTIVE'
               and o.period_start_date <= v_to
               and o.period_end_date >= v_from
           )::integer,
           count(*) filter (
             where o.obligation_status = 'ACTIVE'
               and o.due_at < v_now
               and (o.reopened_until is null or o.reopened_until < v_now)
               and not exists (
                 select 1
                   from public.work_report_submissions ws
                  where ws.obligation_id = o.obligation_id
                    and ws.state in ('COMPLETED', 'PENDING_REVIEW', 'APPROVED')
               )
           )::integer
      into v_active_obligations, v_overdue_obligations
      from public.work_report_obligations o
     where o.assignee_app_user_id = v_target_app_user_id;

    select count(*)::integer
      into v_submitted_reports
      from public.work_report_submissions ws
     where ws.assignee_app_user_id = v_target_app_user_id
       and ws.state in ('COMPLETED', 'PENDING_REVIEW', 'APPROVED', 'REJECTED')
       and ws.first_submitted_at is not null
       and (ws.first_submitted_at at time zone 'Asia/Ho_Chi_Minh')::date >= v_from
       and (ws.first_submitted_at at time zone 'Asia/Ho_Chi_Minh')::date <= v_to;

    select count(*)::integer
      into v_active_delegations
      from public.work_report_delegations wd
     where (wd.delegate_app_user_id = v_target_app_user_id or wd.grantor_user_id = v_target_app_user_id)
       and wd.state = 'ACTIVE'
       and wd.is_current = true
       and wd.effective_from <= v_now
       and wd.effective_to >= v_now;
  end if;

  v_work_reports_json := pg_catalog.jsonb_build_object(
    'active_obligations_count', coalesce(v_active_obligations, 0),
    'overdue_obligations_count', coalesce(v_overdue_obligations, 0),
    'submitted_in_period_count', coalesce(v_submitted_reports, 0),
    'active_delegations_count', coalesce(v_active_delegations, 0),
    'deep_link', '/work-reports/my-reports'
  );

  -- Approval Responsibilities (read-only list of active duties with exact deep-link paths)
  if v_has_target_user
     and v_target_user.enabled
     and not public.direct_entry_authz__internal_is_external_account(v_target_user.app_user_id) then
    begin
      v_leave_auth := public.leave_management__internal_resolve_authority(
        v_target_user.auth_subject,
        v_target_user.app_user_id
      );
    exception when insufficient_privilege then
      v_leave_auth := null;
    end;

    if coalesce((v_leave_auth->>'can_approve_requests')::boolean, false) then
      v_approval_duties := v_approval_duties || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'code', 'LEAVE_AND_EXPLANATION_APPROVER',
          'label', 'Duyệt đơn nghỉ phép & giải trình chấm công',
          'scope_summary', case
            when coalesce((v_leave_auth->>'is_full_admin')::boolean, false) or coalesce((v_leave_auth->>'is_bod')::boolean, false)
              then 'Toàn công ty (Admin/BoD)'
            when coalesce((v_leave_auth->>'is_department_approver')::boolean, false)
              then 'Trưởng bộ phận'
            when coalesce((v_leave_auth->>'is_team_leader')::boolean, false)
              then 'Trưởng nhóm (Team Leader)'
            else 'Đơn chờ duyệt được chỉ định'
          end,
          'deep_link', '/leave?tab=approvals'
        )
      );
    end if;

    v_is_full_admin := (
      public.direct_entry_authz__internal_has_paired_capability(v_target_user.app_user_id, 'entry_admin', 'ALL', null)
      and public.direct_entry_authz__internal_has_paired_capability(v_target_user.app_user_id, 'recruiter_master_manage', 'ALL', null)
      and public.direct_entry_authz__internal_has_paired_capability(v_target_user.app_user_id, 'team_master_manage', 'ALL', null)
    );

    v_can_review_changes := (
      v_is_full_admin
      or v_has_effective_pm
      or public.direct_entry_authz__internal_has_paired_capability(v_target_user.app_user_id, 'change_review', 'ALL', null)
      or exists (
        select 1
          from public.teams t
         where t.active
           and t.code <> '__system_vendor__'
           and public.direct_entry_authz__internal_has_paired_capability(
             v_target_user.app_user_id, 'change_review', 'CONTEXT_TEAM', t.team_id::text
           )
      )
    );

    if v_can_review_changes then
      v_approval_duties := v_approval_duties || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'code', 'CHANGE_REQUEST_REVIEWER',
          'label', 'Duyệt yêu cầu thay đổi hồ sơ NLĐ',
          'scope_summary', case
            when v_is_full_admin or public.direct_entry_authz__internal_has_paired_capability(v_target_user.app_user_id, 'change_review', 'ALL', null)
              then 'Toàn hệ thống'
            when v_has_effective_pm
              then 'Dự án phụ trách (PM)'
            else 'Phạm vi nhóm (Team)'
          end,
          'deep_link', '/direct-entry/change-requests'
        )
      );
    end if;

    v_can_review_holds := (
      v_is_full_admin
      or public.direct_entry_authz__internal_has_paired_capability(v_target_user.app_user_id, 'entry_admin', 'ALL', null)
      or public.direct_entry_authz__internal_has_paired_capability(v_target_user.app_user_id, 'entry_privileged_edit', 'ALL', null)
      or public.direct_entry_authz__internal_has_paired_capability(v_target_user.app_user_id, 'change_review', 'ALL', null)
    );

    if v_can_review_holds then
      v_approval_duties := v_approval_duties || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'code', 'WORKER_REVIEW_HOLD_REVIEWER',
          'label', 'Xử lý hồ sơ NLĐ chờ duyệt định danh / trùng CCCD',
          'scope_summary', 'Toàn hệ thống',
          'deep_link', '/direct-entry'
        )
      );
    end if;

    if v_has_effective_pa then
      v_approval_duties := v_approval_duties || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'code', 'SALARY_ADVANCE_PROJECT_ACCOUNTANT',
          'label', 'Kế toán dự án duyệt ứng lương & quyết toán',
          'scope_summary', 'Dự án được phân công (Phòng Kế toán)',
          'deep_link', '/salary-advances'
        )
      );
    end if;

    v_can_review_work_reports := (
      v_is_full_admin
      or public.direct_entry_authz__internal_has_paired_capability(v_target_user.app_user_id, 'report_review', 'ALL', null)
      or exists (
        select 1
          from public.teams t
         where t.active
           and t.code <> '__system_vendor__'
           and public.direct_entry_authz__internal_has_paired_capability(
             v_target_user.app_user_id, 'report_review', 'CONTEXT_TEAM', t.team_id::text
           )
      )
      or exists (
        select 1
          from public.work_report_delegations wd
         where wd.delegate_app_user_id = v_target_user.app_user_id
           and wd.capability = 'report_review'
           and wd.state = 'ACTIVE'
           and wd.is_current = true
           and wd.effective_from <= v_now
           and wd.effective_to >= v_now
      )
    );

    if v_can_review_work_reports then
      v_approval_duties := v_approval_duties || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'code', 'WORK_REPORT_REVIEWER_OR_DELEGATE',
          'label', 'Duyệt báo cáo công việc (hoặc được ủy quyền duyệt)',
          'scope_summary', case
            when v_is_full_admin or public.direct_entry_authz__internal_has_paired_capability(v_target_user.app_user_id, 'report_review', 'ALL', null)
              then 'Toàn hệ thống'
            else 'Phạm vi nhóm / Ủy quyền'
          end,
          'deep_link', '/work-reports/reviews'
        )
      );
    end if;
  end if;

  -- Audit History (latest 30 org audit events for person_id; plus for ADMIN, latest 15 account revisions)
  if v_has_person then
    with org_audits as (
      select 'ORG_AUDIT'::text as source,
             ae.audit_event_id as event_id,
             ae.action,
             ae.reason,
             ae.actor_user_id as actor_app_user_id,
             actor_u.display_name as actor_display_name,
             null::uuid as target_app_user_id,
             null::integer as version,
             ae.before_snapshot,
             ae.after_snapshot,
             ae.created_at
        from public.organization_department_audit_events ae
        left join public.direct_entry_app_users actor_u
          on actor_u.app_user_id = ae.actor_user_id
       where ae.target_person_id = p_person_id
       order by ae.created_at desc, ae.audit_event_id desc
       limit 30
    ),
    account_revs as (
      select 'ACCOUNT_REVISION'::text as source,
             rev.revision_id as event_id,
             rev.action,
             rr.reason_text as reason,
             rev.actor_user_id as actor_app_user_id,
             actor_u.display_name as actor_display_name,
             rev.app_user_id as target_app_user_id,
             rev.version,
             rev.before_snapshot,
             rev.after_snapshot,
             rev.created_at
        from public.direct_entry_app_user_revisions rev
        left join public.direct_entry_restricted_reasons rr
          on rr.reason_id = rev.reason_id
        left join public.direct_entry_app_users actor_u
          on actor_u.app_user_id = rev.actor_user_id
       where p_viewer_mode = 'ADMIN'
         and pg_catalog.cardinality(v_all_linked_app_user_ids) > 0
         and rev.app_user_id = any(v_all_linked_app_user_ids)
       order by rev.created_at desc, rev.version desc, rev.revision_id desc
       limit 15
    ),
    combined_audit as (
      select * from org_audits
      union all
      select * from account_revs
    )
    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'source', ca.source,
                 'event_id', ca.event_id,
                 'action', ca.action,
                 'reason', ca.reason,
                 'actor_app_user_id', ca.actor_app_user_id,
                 'actor_display_name', ca.actor_display_name,
                 'target_app_user_id', ca.target_app_user_id,
                 'version', ca.version,
                 'before_snapshot', ca.before_snapshot,
                 'after_snapshot', ca.after_snapshot,
                 'created_at', public.org_department__internal_iso_utc(ca.created_at)
               )
               order by ca.created_at desc, ca.event_id desc
             ),
             '[]'::jsonb
           )
      into v_audit_history
      from combined_audit ca;
  end if;

  return pg_catalog.jsonb_build_object(
    'profile_state', v_profile_state,
    'viewer_mode', p_viewer_mode,
    'can_edit_fields', p_can_edit_fields,
    'guidance', v_guidance,
    'period', pg_catalog.jsonb_build_object(
      'from_date', v_from::text,
      'to_date', v_to::text,
      'as_of_date', v_as_of::text
    ),
    'person', v_person_json,
    'employment_dates', v_employment_dates_json,
    'account', v_account_json,
    'account_link_history', coalesce(v_account_link_history, '[]'::jsonb),
    'organization_and_projects', pg_catalog.jsonb_build_object(
      'active_department', v_active_dept_json,
      'department_history', coalesce(v_dept_history, '[]'::jsonb),
      'department_head_assignments', coalesce(v_dept_head_assignments, '[]'::jsonb),
      'recruiter', v_recruiter_json,
      'team_leader_assignments', coalesce(v_tl_assignments, '[]'::jsonb),
      'project_manager_assignments', coalesce(v_pm_assignments, '[]'::jsonb),
      'project_accountant_assignments', coalesce(v_pa_assignments, '[]'::jsonb),
      'business_roles', pg_catalog.to_jsonb(v_business_roles),
      'app_authz_groups', coalesce(v_app_authz_groups, '[]'::jsonb)
    ),
    'recruitment_kpi', v_recruitment_kpi_json,
    'attendance_leave_work', pg_catalog.jsonb_build_object(
      'leave', v_leave_json,
      'attendance', v_attendance_json,
      'work_reports', v_work_reports_json,
      'approval_responsibilities', coalesce(v_approval_duties, '[]'::jsonb)
    ),
    'audit_history', coalesce(v_audit_history, '[]'::jsonb)
  );
end;
$function$;

revoke all on function public.hrp_profile__internal_build_unified(uuid, uuid, text, boolean, date, date, date)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 3: Public Service-Role STABLE RPCs
-- =============================================================================

create or replace function public.hrp_profile_get_me(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_from_date date default null,
  p_to_date date default null,
  p_as_of_date date default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_actor_enabled boolean := false;
  v_person_id uuid := null;
begin
  if p_auth_subject is null or p_app_user_id is null then
    raise exception 'ACTOR_NOT_AVAILABLE' using errcode = '42501';
  end if;

  select u.enabled
    into v_actor_enabled
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id
     and u.auth_subject = p_auth_subject;

  if not found or not coalesce(v_actor_enabled, false) then
    raise exception 'ACTOR_NOT_AVAILABLE' using errcode = '42501';
  end if;

  if public.direct_entry_authz__internal_is_external_account(p_app_user_id) then
    raise exception 'EXTERNAL_ACCOUNT_FORBIDDEN' using errcode = 'PT403';
  end if;

  select l.person_id
    into v_person_id
    from public.organization_account_person_links l
   where l.app_user_id = p_app_user_id
     and l.ended_at is null
   order by l.started_at desc, l.link_id desc
   limit 1;

  if v_person_id is not null then
    return public.hrp_profile__internal_build_unified(
      v_person_id,
      null,
      'SELF',
      false,
      p_from_date,
      p_to_date,
      p_as_of_date
    );
  end if;

  return public.hrp_profile__internal_build_unified(
    null,
    p_app_user_id,
    'SELF',
    false,
    p_from_date,
    p_to_date,
    p_as_of_date
  );
end;
$function$;

revoke all on function public.hrp_profile_get_me(uuid, uuid, date, date, date)
  from public, anon, authenticated, service_role;

grant execute on function public.hrp_profile_get_me(uuid, uuid, date, date, date)
  to service_role;

create or replace function public.hrp_profile_get_detail_admin(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_person_id uuid,
  p_from_date date default null,
  p_to_date date default null,
  p_as_of_date date default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_actor_enabled boolean := false;
  v_is_admin boolean := false;
  v_actor_person_id uuid := null;
  v_viewer_mode text;
  v_can_edit boolean := false;
begin
  if p_auth_subject is null or p_app_user_id is null then
    raise exception 'ACTOR_NOT_AVAILABLE' using errcode = '42501';
  end if;

  select u.enabled
    into v_actor_enabled
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id
     and u.auth_subject = p_auth_subject;

  if not found or not coalesce(v_actor_enabled, false) then
    raise exception 'ACTOR_NOT_AVAILABLE' using errcode = '42501';
  end if;

  if public.direct_entry_authz__internal_is_external_account(p_app_user_id) then
    raise exception 'EXTERNAL_ACCOUNT_FORBIDDEN' using errcode = 'PT403';
  end if;

  if p_person_id is null then
    raise exception 'HRP_PROFILE_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  begin
    perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);
    v_is_admin := true;
  exception when insufficient_privilege then
    v_is_admin := false;
  end;

  if v_is_admin then
    v_viewer_mode := 'ADMIN';
    v_can_edit := true;
  else
    select l.person_id
      into v_actor_person_id
      from public.organization_account_person_links l
     where l.app_user_id = p_app_user_id
       and l.ended_at is null
     order by l.started_at desc, l.link_id desc
     limit 1;

    if v_actor_person_id is not null and v_actor_person_id = p_person_id then
      v_viewer_mode := 'SELF';
      v_can_edit := false;
    else
      raise exception 'FORBIDDEN' using errcode = 'PT403';
    end if;
  end if;

  if not exists (
    select 1
      from public.organization_persons p
     where p.person_id = p_person_id
  ) then
    raise exception 'PERSON_NOT_FOUND' using errcode = 'PT404';
  end if;

  return public.hrp_profile__internal_build_unified(
    p_person_id,
    null,
    v_viewer_mode,
    v_can_edit,
    p_from_date,
    p_to_date,
    p_as_of_date
  );
end;
$function$;

revoke all on function public.hrp_profile_get_detail_admin(uuid, uuid, uuid, date, date, date)
  from public, anon, authenticated, service_role;

grant execute on function public.hrp_profile_get_detail_admin(uuid, uuid, uuid, date, date, date)
  to service_role;

-- =============================================================================
-- SECTION 4: Owner Alignment & Fail-Closed STABLE / Security / ACL Postcheck
-- =============================================================================

do $postcheck$
declare
  v_service_rpcs text[] := array[
    'public.hrp_profile_get_me(uuid, uuid, date, date, date)',
    'public.hrp_profile_get_detail_admin(uuid, uuid, uuid, date, date, date)'
  ];
  v_internal_fns text[] := array[
    'public.hrp_profile__internal_compute_leave_readonly(uuid, date)',
    'public.hrp_profile__internal_build_unified(uuid, uuid, text, boolean, date, date, date)'
  ];
  v_unique_fn_names text[] := array[
    'hrp_profile__internal_compute_leave_readonly',
    'hrp_profile__internal_build_unified',
    'hrp_profile_get_me',
    'hrp_profile_get_detail_admin'
  ];
  v_fn_name text;
  v_overload_count integer;
  v_sig text;
  v_oid oid;
  v_proc_owner oid;
  v_base_owner_oid oid;
  v_base_owner name;
  v_base_owner_bypassrls boolean := false;
  v_can_set_owner boolean := false;
  v_rec record;
begin
  select c.relowner, r.rolname, (r.rolsuper or r.rolbypassrls)
    into v_base_owner_oid, v_base_owner, v_base_owner_bypassrls
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entries'::pg_catalog.regclass;

  if v_base_owner is null or v_base_owner_oid is null or not coalesce(v_base_owner_bypassrls, false) then
    raise exception 'HRP staff profile phase 2 postcheck failed: base owner missing or lacks BYPASSRLS'
      using errcode = '55000';
  end if;

  v_can_set_owner := pg_catalog.pg_has_role(current_user, v_base_owner_oid, 'SET');

  foreach v_fn_name in array v_unique_fn_names loop
    select count(*)::integer
      into v_overload_count
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname = v_fn_name;

    if v_overload_count <> 1 then
      raise exception 'HRP staff profile phase 2 postcheck failed: expected 1 overload for %, got %', v_fn_name, v_overload_count
        using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_service_rpcs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'HRP staff profile phase 2 postcheck failed: missing service RPC %', v_sig
        using errcode = '55000';
    end if;
    select p.proowner into v_proc_owner from pg_catalog.pg_proc p where p.oid = v_oid;
    if v_can_set_owner and v_proc_owner is distinct from v_base_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_base_owner);
    end if;
    execute pg_catalog.format('revoke all on function %s from public, anon, authenticated, service_role', v_sig);
    execute pg_catalog.format('grant execute on function %s to service_role', v_sig);

    select p.prosecdef, p.provolatile, p.proconfig, (r.rolsuper or r.rolbypassrls) as owner_bypassrls
      into v_rec
      from pg_catalog.pg_proc p
      join pg_catalog.pg_roles r on r.oid = p.proowner
     where p.oid = v_oid;

    if not coalesce(v_rec.prosecdef, false)
       or v_rec.provolatile <> 's'
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[])))
       or not coalesce(v_rec.owner_bypassrls, false) then
      raise exception 'HRP staff profile phase 2 postcheck failed: definer/STABLE/search_path/BYPASSRLS invalid on %', v_sig
        using errcode = '55000';
    end if;

    if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'HRP staff profile phase 2 postcheck failed: RPC ACL invalid on %', v_sig
        using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_internal_fns loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'HRP staff profile phase 2 postcheck failed: missing internal fn %', v_sig
        using errcode = '55000';
    end if;
    select p.proowner into v_proc_owner from pg_catalog.pg_proc p where p.oid = v_oid;
    if v_can_set_owner and v_proc_owner is distinct from v_base_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_base_owner);
    end if;
    execute pg_catalog.format('revoke all on function %s from public, anon, authenticated, service_role', v_sig);

    select p.prosecdef, p.provolatile, p.proconfig, (r.rolsuper or r.rolbypassrls) as owner_bypassrls
      into v_rec
      from pg_catalog.pg_proc p
      join pg_catalog.pg_roles r on r.oid = p.proowner
     where p.oid = v_oid;

    if not coalesce(v_rec.prosecdef, false)
       or v_rec.provolatile <> 's'
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[])))
       or not coalesce(v_rec.owner_bypassrls, false) then
      raise exception 'HRP staff profile phase 2 postcheck failed: internal definer/STABLE/search_path/BYPASSRLS invalid on %', v_sig
        using errcode = '55000';
    end if;

    if pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE') then
      raise exception 'HRP staff profile phase 2 postcheck failed: internal ACL invalid on %', v_sig
        using errcode = '55000';
    end if;
  end loop;
end
$postcheck$;

commit;

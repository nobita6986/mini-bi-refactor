-- =============================================================================
-- Migration #341: HRP Self-Profile Edit, Optional Bio, Home Banner & Recruitment Phone
-- =============================================================================
begin;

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
  v_effective_joined_on date := null;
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

  -- Compute leave readonly early so unified joined_on & missing_fields stay 100% aligned
  v_leave_json := public.hrp_profile__internal_compute_leave_readonly(v_target_app_user_id, v_as_of);
  v_leave_emp_status := coalesce(v_leave_json->>'employment_status', 'UNCONFIGURED');
  v_leave_work_start := nullif(v_leave_json->>'work_start_date', '')::date;
  v_leave_official_date := nullif(v_leave_json->>'official_effective_date', '')::date;
  v_effective_joined_on := case
    when v_has_person then coalesce(v_person.joined_on, v_leave_work_start)
    else v_leave_work_start
  end;
  v_date_sync_status := case
    when v_effective_joined_on is not null then 'MATCH'
    else 'BOTH_MISSING'
  end;

  if v_has_person then
    if v_person.phone is null then v_missing_fields := pg_catalog.array_append(v_missing_fields, 'phone'); end if;
    if v_person.contact_email is null then v_missing_fields := pg_catalog.array_append(v_missing_fields, 'contact_email'); end if;
    if v_person.address is null then v_missing_fields := pg_catalog.array_append(v_missing_fields, 'address'); end if;
    if v_effective_joined_on is null then v_missing_fields := pg_catalog.array_append(v_missing_fields, 'joined_on'); end if;
    if v_leave_official_date is null then v_missing_fields := pg_catalog.array_append(v_missing_fields, 'leave_official_effective_date'); end if;

    v_person_json := pg_catalog.jsonb_build_object(
      'person_id', v_person.person_id,
      'employee_code', v_person.employee_code,
      'full_name', v_person.full_name,
      'status', v_person.status,
      'joined_on', case when v_effective_joined_on is null then null else v_effective_joined_on::text end,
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
  end if;

  v_employment_dates_json := pg_catalog.jsonb_build_object(
    'joined_on', case when v_effective_joined_on is not null then v_effective_joined_on::text else null end,
    'org_joined_on', case when v_effective_joined_on is not null then v_effective_joined_on::text else null end,
    'leave_work_start_date', case when v_effective_joined_on is not null then v_effective_joined_on::text else null end,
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
         and e.counts_for_recruitment_kpi = true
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
       and e.intake_confirmation_status = 'PENDING'
       and e.loan_rejected_at is null;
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
       and e.counts_for_recruitment_kpi = true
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
                    and e.counts_for_recruitment_kpi = true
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
  v_person_status text := null;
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
    select p.status
      into v_person_status
      from public.organization_persons p
     where p.person_id = v_person_id;

    return public.hrp_profile__internal_build_unified(
      v_person_id,
      null,
      'SELF',
      (v_person_id is not null and v_person_status = 'ACTIVE'),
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
  v_person_status text := null;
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
    else
      raise exception 'FORBIDDEN' using errcode = 'PT403';
    end if;
  end if;

  select p.status
    into v_person_status
    from public.organization_persons p
   where p.person_id = p_person_id;

  if not found then
    raise exception 'PERSON_NOT_FOUND' using errcode = 'PT404';
  end if;

  v_can_edit := (
    v_is_admin
    or (v_actor_person_id is not null and v_actor_person_id = p_person_id and v_person_status = 'ACTIVE')
  );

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

create or replace function public.hrp_profile_update_fields_admin(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_person_id uuid,
  p_expected_version integer,
  p_phone text,
  p_contact_email text,
  p_address text,
  p_job_title text,
  p_reason text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_actor_enabled boolean := false;
  v_is_admin boolean := false;
  v_self_person_id uuid := null;
  v_action text := 'PERSON_UPDATED';
  v_reason text;
  v_idempotency_key text;
  v_idem_uuid uuid;
  v_target_ref text;
  v_request_fingerprint text;
  v_phone text;
  v_contact_email text;
  v_address text;
  v_job_title text;
  v_existing_idem public.organization_department_idempotency%rowtype;
  v_person public.organization_persons%rowtype;
  v_updated public.organization_persons%rowtype;
  v_now timestamptz;
  v_before jsonb;
  v_after jsonb;
  v_audit_event_id uuid;
  v_result jsonb;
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
    raise exception 'EXTERNAL_ACCOUNT_FORBIDDEN' using errcode = '42501';
  end if;

  begin
    perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);
    v_is_admin := true;
  exception when sqlstate '42501' then
    v_is_admin := false;
  end;

  select l.person_id
    into v_self_person_id
    from public.organization_account_person_links l
   where l.app_user_id = p_app_user_id
     and l.ended_at is null
   order by l.started_at desc, l.link_id desc
   limit 1;

  if not v_is_admin then
    if v_self_person_id is null
       or p_person_id is null
       or v_self_person_id <> p_person_id
       or not exists (
         select 1
           from public.organization_persons p
          where p.person_id = p_person_id
            and p.status = 'ACTIVE'
       ) then
      raise exception 'FORBIDDEN' using errcode = '42501';
    end if;
  end if;

  if p_person_id is null
     or p_expected_version is null
     or p_expected_version < 1 then
    raise exception 'ORG_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_reason := nullif(pg_catalog.btrim(coalesce(p_reason, '')), '');
  if v_reason is null and v_self_person_id is not null and v_self_person_id = p_person_id then
    v_reason := 'Tự cập nhật thông tin cá nhân';
  end if;
  if v_reason is null
     or pg_catalog.length(v_reason) < 1
     or pg_catalog.length(v_reason) > 500
     or v_reason ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]' then
    raise exception 'ORG_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_idempotency_key := nullif(pg_catalog.btrim(coalesce(p_idempotency_key, '')), '');
  if v_idempotency_key is null
     or pg_catalog.length(v_idempotency_key) < 1
     or pg_catalog.length(v_idempotency_key) > 128
     or v_idempotency_key ~ '[\x00-\x1F\x7F]' then
    raise exception 'ORG_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_phone := nullif(pg_catalog.btrim(coalesce(p_phone, '')), '');
  v_contact_email := nullif(pg_catalog.btrim(coalesce(p_contact_email, '')), '');
  v_address := nullif(pg_catalog.btrim(coalesce(p_address, '')), '');
  v_job_title := nullif(pg_catalog.btrim(coalesce(p_job_title, '')), '');

  if v_phone is not null and (
    pg_catalog.length(v_phone) < 8
    or pg_catalog.length(v_phone) > 32
    or v_phone !~ '^[0-9+() .-]+$'
    or pg_catalog.char_length(pg_catalog.regexp_replace(v_phone, '[^0-9]', '', 'g')) < 8
    or v_phone ~ '[\x00-\x1F\x7F]'
  ) then
    raise exception 'ORG_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if v_contact_email is not null and (
    pg_catalog.length(v_contact_email) < 3
    or pg_catalog.length(v_contact_email) > 254
    or v_contact_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
    or v_contact_email ~ '[\x00-\x1F\x7F]'
  ) then
    raise exception 'ORG_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if v_address is not null and (
    pg_catalog.length(v_address) < 1
    or pg_catalog.length(v_address) > 400
    or v_address ~ '[\x00-\x1F\x7F]'
  ) then
    raise exception 'ORG_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if v_job_title is not null and (
    pg_catalog.length(v_job_title) < 1
    or pg_catalog.length(v_job_title) > 120
    or v_job_title ~ '[\x00-\x1F\x7F]'
  ) then
    raise exception 'ORG_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  -- Map arbitrary trimmed 1..128 text key deterministically onto organization_department_idempotency.idempotency_key (uuid).
  if v_idempotency_key ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    v_idem_uuid := v_idempotency_key::uuid;
  else
    v_idem_uuid := (
      pg_catalog.substr(
        pg_catalog.encode(
          pg_catalog.sha256(pg_catalog.convert_to('hrp_profile_idem_v1:' || v_idempotency_key, 'UTF8')),
          'hex'
        ),
        1,
        32
      )
    )::uuid;
  end if;

  v_target_ref := 'hrp_profile:' || p_person_id::text;
  v_request_fingerprint := pg_catalog.encode(
    pg_catalog.sha256(
      pg_catalog.convert_to(
        pg_catalog.jsonb_build_object(
          'op', 'hrp_profile_update_fields_admin',
          'person_id', p_person_id,
          'expected_version', p_expected_version,
          'phone', v_phone,
          'contact_email', v_contact_email,
          'address', v_address,
          'job_title', v_job_title,
          'reason', v_reason,
          'idempotency_key', v_idempotency_key
        )::text,
        'UTF8'
      )
    ),
    'hex'
  );

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('org_department_idem_v1'),
    pg_catalog.hashtext(p_app_user_id::text)
  );

  select i.*
    into v_existing_idem
    from public.organization_department_idempotency i
   where i.actor_user_id = p_app_user_id
     and i.idempotency_key = v_idem_uuid
   for update;

  if found then
    if v_existing_idem.action is distinct from v_action
       or v_existing_idem.target_ref is distinct from v_target_ref
       or v_existing_idem.request_fingerprint is distinct from v_request_fingerprint then
      raise exception 'IDEMPOTENCY_CONFLICT' using errcode = 'PT409';
    end if;

    return pg_catalog.jsonb_set(v_existing_idem.result_payload, '{replayed}', 'true'::jsonb, true);
  end if;

  perform public.org_department__internal_lock_person(p_person_id);

  select p.*
    into v_person
    from public.organization_persons p
   where p.person_id = p_person_id
   for update;

  if not found then
    raise exception 'PERSON_NOT_FOUND' using errcode = 'PT404';
  end if;

  if not v_is_admin and v_person.status is distinct from 'ACTIVE' then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;

  if v_person.version <> p_expected_version then
    raise exception 'VERSION_CONFLICT' using errcode = 'PT409';
  end if;

  v_now := pg_catalog.clock_timestamp();

  v_before := pg_catalog.jsonb_build_object(
    'person_id', v_person.person_id,
    'employee_code', v_person.employee_code,
    'full_name', v_person.full_name,
    'status', v_person.status,
    'version', v_person.version,
    'phone', v_person.phone,
    'contact_email', v_person.contact_email,
    'address', v_person.address,
    'job_title', v_person.job_title,
    'updated_at', public.org_department__internal_iso_utc(v_person.updated_at)
  );

  update public.organization_persons
     set phone = v_phone,
         contact_email = v_contact_email,
         address = v_address,
         job_title = v_job_title,
         version = v_person.version + 1,
         updated_by_app_user_id = p_app_user_id,
         updated_at = v_now
   where person_id = p_person_id
   returning * into v_updated;

  v_after := pg_catalog.jsonb_build_object(
    'person_id', v_updated.person_id,
    'employee_code', v_updated.employee_code,
    'full_name', v_updated.full_name,
    'status', v_updated.status,
    'version', v_updated.version,
    'phone', v_updated.phone,
    'contact_email', v_updated.contact_email,
    'address', v_updated.address,
    'job_title', v_updated.job_title,
    'updated_at', public.org_department__internal_iso_utc(v_updated.updated_at)
  );

  insert into public.organization_department_audit_events (
    target_person_id,
    actor_user_id,
    action,
    reason,
    before_snapshot,
    after_snapshot,
    idempotency_key,
    created_at
  )
  values (
    p_person_id,
    p_app_user_id,
    v_action,
    v_reason,
    v_before,
    v_after,
    v_idem_uuid,
    v_now
  )
  returning audit_event_id into v_audit_event_id;

  v_result := pg_catalog.jsonb_build_object(
    'replayed', false,
    'person_id', v_updated.person_id,
    'version', v_updated.version,
    'phone', v_updated.phone,
    'contact_email', v_updated.contact_email,
    'address', v_updated.address,
    'job_title', v_updated.job_title,
    'updated_at', public.org_department__internal_iso_utc(v_updated.updated_at),
    'audit_event_id', v_audit_event_id
  );

  insert into public.organization_department_idempotency (
    actor_user_id,
    idempotency_key,
    action,
    target_ref,
    request_fingerprint,
    result_payload,
    created_at
  )
  values (
    p_app_user_id,
    v_idem_uuid,
    v_action,
    v_target_ref,
    v_request_fingerprint,
    v_result,
    v_now
  );

  return v_result;
end;
$function$;

revoke all on function public.hrp_profile_update_fields_admin(
  uuid, uuid, uuid, integer, text, text, text, text, text, text
) from public, anon, authenticated, service_role;

grant execute on function public.hrp_profile_update_fields_admin(
  uuid, uuid, uuid, integer, text, text, text, text, text, text
) to service_role;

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
  -- 3. Card 0: profile_banner (always evaluated; 3 self-editable contact fields)
  -- ---------------------------------------------------------------------------
  begin
    declare
      v_missing text[] := array[]::text[];
    begin
      if v_has_person then
        if v_person.phone is null then v_missing := pg_catalog.array_append(v_missing, 'phone'); end if;
        if v_person.contact_email is null then v_missing := pg_catalog.array_append(v_missing, 'contact_email'); end if;
        if v_person.address is null then v_missing := pg_catalog.array_append(v_missing, 'address'); end if;
      else
        v_missing := array['person_link', 'phone', 'contact_email', 'address']::text[];
      end if;

      v_profile_banner := pg_catalog.jsonb_build_object(
        'profile_state', case when v_has_person then 'LINKED' else 'UNLINKED_ACCOUNT' end,
        'read_only', not (v_has_person and v_person.status = 'ACTIVE'),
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

-- Helper: Canonical actor phone from active organization_persons link (null if unlinked/missing/invalid).
create or replace function public.recruitment_post__internal_actor_phone(
  p_app_user_id uuid
)
returns text
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_phone text;
begin
  if p_app_user_id is null then
    return null;
  end if;

  select nullif(pg_catalog.btrim(coalesce(p.phone, '')), '')
    into v_phone
    from public.organization_account_person_links l
    join public.organization_persons p
      on p.person_id = l.person_id
   where l.app_user_id = p_app_user_id
     and l.ended_at is null
   order by l.started_at desc, l.link_id desc
   limit 1;

  if v_phone is null
     or v_phone ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
     or v_phone !~ '^[0-9+(). -]{6,32}$'
     or pg_catalog.char_length(pg_catalog.regexp_replace(v_phone, '[^0-9]', '', 'g')) < 6 then
    return null;
  end if;

  return v_phone;
end;
$function$;

revoke all on function public.recruitment_post__internal_actor_phone(uuid)
  from public, anon, authenticated, service_role;

create or replace function public.recruitment_post__internal_actor_label(
  p_app_user_id uuid
)
returns text
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_label text;
begin
  if p_app_user_id is null then
    return null;
  end if;

  select coalesce(
           case
             when person_linked.full_name is not null
                  and person_linked.full_name !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               then person_linked.full_name
             else null
           end,
           case
             when linked.display_name is not null
                  and linked.display_name !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               then linked.display_name
             else null
           end,
           case
             when nullif(pg_catalog.btrim(coalesce(u.display_name, '')), '') is not null
                  and pg_catalog.btrim(u.display_name) !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               then pg_catalog.btrim(u.display_name)
             else null
           end,
           'Chưa cập nhật tên'
         )
    into v_label
    from public.direct_entry_app_users u
    left join lateral (
      select nullif(pg_catalog.btrim(coalesce(p.full_name, '')), '') as full_name
        from public.organization_account_person_links opl
        join public.organization_persons p
          on p.person_id = opl.person_id
       where opl.app_user_id = u.app_user_id
         and opl.ended_at is null
       order by opl.started_at desc, opl.link_id desc
       limit 1
    ) person_linked on true
    left join lateral (
      select nullif(pg_catalog.btrim(coalesce(r.display_name, '')), '') as display_name
        from public.direct_entry_app_user_recruiter_links l
        join public.recruiters r
          on r.recruiter_id = l.recruiter_id
       where l.app_user_id = u.app_user_id
         and l.verified = true
         and l.is_current = true
       order by l.valid_from desc, l.link_id desc
       limit 1
    ) linked on true
   where u.app_user_id = p_app_user_id;

  return coalesce(v_label, 'Chưa cập nhật tên');
end;
$function$;

revoke all on function public.recruitment_post__internal_actor_label(uuid)
  from public, anon, authenticated, service_role;

create or replace function public.recruitment_post__internal_projection(
  p_brief public.recruitment_project_briefs,
  p_actor_app_user_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_project_name text;
  v_park record;
  v_labor_types jsonb;
  v_can_mutate boolean;
begin
  select p.display_name
    into v_project_name
    from public.direct_entry_projects p
   where p.project_id = p_brief.project_id;

  select ip.industrial_park_id,
         ip.industrial_park_code,
         ip.display_name as park_display_name,
         (ip.active and prov.active) as park_active,
         prov.province_id,
         prov.province_code,
         prov.display_name as province_display_name
    into v_park
    from public.industrial_parks ip
    join public.administrative_provinces prov
      on prov.province_id = ip.province_id
   where ip.industrial_park_id = p_brief.industrial_park_id;

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'labor_type_key', lt.labor_type_key,
               'display_name', lt.display_name
             )
             order by lt.sort_order asc, lt.labor_type_key asc
           ),
           '[]'::jsonb
         )
    into v_labor_types
    from public.recruitment_project_brief_labor_types blt
    join public.direct_entry_labor_types lt
      on lt.labor_type_key = blt.labor_type_key
   where blt.brief_id = p_brief.brief_id;

  v_can_mutate := (
    p_brief.status = 'PUBLISHED'
    and p_actor_app_user_id is not null
    and (
      p_brief.created_by_app_user_id = p_actor_app_user_id
      or public.recruitment_post__internal_actor_is_full_admin_or_bod(p_actor_app_user_id)
    )
  );

  return pg_catalog.jsonb_build_object(
    'brief_id', p_brief.brief_id,
    'version', p_brief.version,
    'status', p_brief.status,
    'project', pg_catalog.jsonb_build_object(
      'project_id', p_brief.project_id,
      'display_name', coalesce(v_project_name, p_brief.project_id)
    ),
    'industrial_park', pg_catalog.jsonb_build_object(
      'industrial_park_id', v_park.industrial_park_id,
      'industrial_park_code', v_park.industrial_park_code,
      'display_name', v_park.park_display_name,
      'active', v_park.park_active
    ),
    'province', pg_catalog.jsonb_build_object(
      'province_id', v_park.province_id,
      'province_code', v_park.province_code,
      'display_name', v_park.province_display_name
    ),
    'published_at', pg_catalog.to_char(p_brief.published_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'updated_at', pg_catalog.to_char(p_brief.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'withdrawn_at', case
      when p_brief.withdrawn_at is null then null
      else pg_catalog.to_char(p_brief.withdrawn_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
    end,
    'created_by_display_name', public.recruitment_post__internal_actor_label(p_brief.created_by_app_user_id),
    'updated_by_display_name', public.recruitment_post__internal_actor_label(p_brief.updated_by_app_user_id),
    'withdrawn_by_display_name', case
      when p_brief.withdrawn_by_app_user_id is null then null
      else public.recruitment_post__internal_actor_label(p_brief.withdrawn_by_app_user_id)
    end,
    'general', pg_catalog.jsonb_build_object(
      'customer_name', p_brief.customer_name,
      'investment_origin', p_brief.investment_origin,
      'manufacturing_industry', p_brief.manufacturing_industry,
      'job_description', p_brief.job_description,
      'environment_types', pg_catalog.to_jsonb(p_brief.environment_types),
      'work_postures', pg_catalog.to_jsonb(p_brief.work_postures),
      'shift_pattern', p_brief.shift_pattern,
      'shift_details', p_brief.shift_details,
      'manager_name', p_brief.manager_name,
      'manager_phone', coalesce(public.recruitment_post__internal_actor_phone(p_brief.created_by_app_user_id), p_brief.manager_phone),
      'labor_types', v_labor_types,
      'supply_schedule_text', p_brief.supply_schedule_text,
      'expected_headcount', p_brief.expected_headcount
    ),
    'candidate', pg_catalog.jsonb_build_object(
      'age_min', p_brief.age_min,
      'age_max', p_brief.age_max,
      'gender_requirement', p_brief.gender_requirement,
      'education_requirement', p_brief.education_requirement,
      'experience_required', p_brief.experience_required,
      'experience_details', p_brief.experience_details,
      'accept_former_customer_workers', p_brief.accept_former_customer_workers,
      'entry_assessment_text', p_brief.entry_assessment_text,
      'other_requirements_text', p_brief.other_requirements_text
    ),
    'compensation', pg_catalog.jsonb_build_object(
      'base_salary_vnd', p_brief.base_salary_vnd::text,
      'base_salary_conditions', p_brief.base_salary_conditions,
      'attendance_bonus_vnd', p_brief.attendance_bonus_vnd::text,
      'attendance_bonus_conditions', p_brief.attendance_bonus_conditions,
      'living_allowance_vnd', p_brief.living_allowance_vnd::text,
      'living_allowance_conditions', p_brief.living_allowance_conditions,
      'seniority_allowance_vnd', p_brief.seniority_allowance_vnd::text,
      'seniority_allowance_conditions', p_brief.seniority_allowance_conditions,
      'eyesight_allowance_vnd', p_brief.eyesight_allowance_vnd::text,
      'eyesight_allowance_conditions', p_brief.eyesight_allowance_conditions,
      'other_allowance_text', p_brief.other_allowance_text,
      'average_income_min_vnd', p_brief.average_income_min_vnd::text,
      'average_income_max_vnd', p_brief.average_income_max_vnd::text,
      'salary_payment_schedule', p_brief.salary_payment_schedule,
      'salary_advance_available', p_brief.salary_advance_available,
      'salary_advance_amount_vnd', p_brief.salary_advance_amount_vnd::text,
      'salary_advance_schedule', p_brief.salary_advance_schedule,
      'weekly_salary_available', p_brief.weekly_salary_available,
      'weekly_salary_payment_schedule', p_brief.weekly_salary_payment_schedule,
      'day_shift_8h_vnd', p_brief.day_shift_8h_vnd::text,
      'day_shift_11h_vnd', p_brief.day_shift_11h_vnd::text,
      'night_shift_8h_vnd', p_brief.night_shift_8h_vnd::text,
      'night_shift_11h_vnd', p_brief.night_shift_11h_vnd::text,
      'sunday_day_11h_vnd', p_brief.sunday_day_11h_vnd::text,
      'sunday_night_11h_vnd', p_brief.sunday_night_11h_vnd::text,
      'holiday_day_11h_vnd', p_brief.holiday_day_11h_vnd::text,
      'holiday_night_11h_vnd', p_brief.holiday_night_11h_vnd::text,
      'ppe_provided', p_brief.ppe_provided,
      'ppe_details', p_brief.ppe_details,
      'other_benefits', p_brief.other_benefits
    ),
    'documents', pg_catalog.jsonb_build_object(
      'require_original_cccd_and_copy', p_brief.require_original_cccd_and_copy,
      'require_certified_resume', p_brief.require_certified_resume,
      'require_health_certificate_within_6_months', p_brief.require_health_certificate_within_6_months,
      'require_photo_3x4', p_brief.require_photo_3x4,
      'require_degree_or_certificate', p_brief.require_degree_or_certificate,
      'require_social_insurance_book', p_brief.require_social_insurance_book,
      'require_other_documents', p_brief.require_other_documents,
      'other_documents_text', p_brief.other_documents_text
    ),
    'allowed_actions', pg_catalog.jsonb_build_object(
      'can_edit', v_can_mutate,
      'can_withdraw', v_can_mutate
    )
  );
end;
$function$;

revoke all on function public.recruitment_post__internal_projection(public.recruitment_project_briefs, uuid)
  from public, anon, authenticated, service_role;

create or replace function public.recruitment_post_get_context(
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
  v_managed_projects jsonb;
  v_filter_projects jsonb;
  v_provinces jsonb;
  v_industrial_parks jsonb;
  v_labor_types jsonb;
  v_has_active_park boolean;
  v_has_active_labor_type boolean;
  v_can_create boolean;
begin
  begin
    perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
  exception
    when sqlstate '42501' then
      raise exception 'RECRUITMENT_POST_ACCESS_DENIED' using errcode = '42501';
  end;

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
    into v_managed_projects
    from public.direct_entry_projects p
   where p.active = true
     and public.direct_entry_actor_is_assigned_project_manager(p_app_user_id, p.project_id);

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
    into v_filter_projects
    from public.direct_entry_projects p
   where p.active = true
      or exists (
        select 1
          from public.recruitment_project_briefs b
         where b.project_id = p.project_id
           and b.status = 'PUBLISHED'
      );

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'province_id', prov.province_id,
               'province_code', prov.province_code,
               'display_name', prov.display_name,
               'active', prov.active
             )
             order by prov.display_name asc, prov.province_code asc
           ),
           '[]'::jsonb
         )
    into v_provinces
    from public.administrative_provinces prov
   where prov.active = true
      or exists (
        select 1
          from public.industrial_parks ip
          join public.recruitment_project_briefs b
            on b.industrial_park_id = ip.industrial_park_id
         where ip.province_id = prov.province_id
           and b.status = 'PUBLISHED'
      );

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'industrial_park_id', ip.industrial_park_id,
               'industrial_park_code', ip.industrial_park_code,
               'province_id', ip.province_id,
               'display_name', ip.display_name,
               'active', (ip.active and prov.active)
             )
             order by ip.display_name asc, ip.industrial_park_code asc
           ),
           '[]'::jsonb
         )
    into v_industrial_parks
    from public.industrial_parks ip
    join public.administrative_provinces prov
      on prov.province_id = ip.province_id
   where (ip.active = true and prov.active = true)
      or exists (
        select 1
          from public.recruitment_project_briefs b
         where b.industrial_park_id = ip.industrial_park_id
           and b.status = 'PUBLISHED'
      );

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'labor_type_key', lt.labor_type_key,
               'display_name', lt.display_name,
               'active', lt.active
             )
             order by lt.sort_order asc, lt.labor_type_key asc
           ),
           '[]'::jsonb
         )
    into v_labor_types
    from public.direct_entry_labor_types lt
   where lt.active = true
      or exists (
        select 1
          from public.recruitment_project_brief_labor_types blt
          join public.recruitment_project_briefs b
            on b.brief_id = blt.brief_id
         where blt.labor_type_key = lt.labor_type_key
           and b.status = 'PUBLISHED'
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

  v_can_create := (
    pg_catalog.jsonb_array_length(v_managed_projects) > 0
    and v_has_active_park
    and v_has_active_labor_type
  );

  return pg_catalog.jsonb_build_object(
    'can_create', v_can_create,
    'actor_phone', public.recruitment_post__internal_actor_phone(p_app_user_id),
    'managed_projects', v_managed_projects,
    'filter_projects', v_filter_projects,
    'provinces', v_provinces,
    'industrial_parks', v_industrial_parks,
    'labor_types', v_labor_types
  );
end;
$function$;

revoke all on function public.recruitment_post_get_context(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.recruitment_post_get_context(uuid, uuid)
  to service_role;

create or replace function public.recruitment_post_create(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_payload jsonb,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_idem_key text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_idempotency_key, '')));
  v_norm jsonb;
  v_project_id text;
  v_industrial_park_id uuid;
  v_labor_type_keys text[];
  v_fingerprint text;
  v_prior jsonb;
  v_project public.direct_entry_projects%rowtype;
  v_park public.industrial_parks%rowtype;
  v_province public.administrative_provinces%rowtype;
  v_lt_count integer;
  v_lt_inactive_count integer;
  v_now timestamptz;
  v_effective_manager_phone text;
  v_brief public.recruitment_project_briefs%rowtype;
  v_after_snapshot jsonb;
  v_revision_id uuid;
  v_result jsonb;
begin
  -- Step 1: Structural validation & resolve actor
  begin
    perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
  exception
    when sqlstate '42501' then
      raise exception 'RECRUITMENT_POST_ACCESS_DENIED' using errcode = '42501';
  end;

  if v_idem_key !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception 'RECRUITMENT_POST_IDEMPOTENCY_INVALID' using errcode = '22023';
  end if;

  v_norm := public.recruitment_post__internal_normalize_payload('CREATE', p_payload);
  v_project_id := v_norm->>'project_id';
  v_industrial_park_id := (v_norm->>'industrial_park_id')::uuid;
  select pg_catalog.array_agg(e order by e asc)
    into v_labor_type_keys
    from pg_catalog.jsonb_array_elements_text(v_norm->'labor_type_keys') e;

  v_fingerprint := public.direct_entry_payload_hash(
    pg_catalog.jsonb_build_object(
      'op', 'recruitment_post_create',
      'payload', v_norm
    )
  );

  -- Step 2: Claim / Replay Idempotency
  v_prior := public.recruitment_post__internal_idempotency_begin(
    p_app_user_id,
    'recruitment_post_create',
    v_idem_key,
    v_fingerprint
  );
  if v_prior is not null then
    return v_prior || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  -- Step 3: Business authority check (PM of project_id only; Full Admin/BOD not PM is denied)
  if not exists (
    select 1
      from public.direct_entry_projects p
     where p.project_id = v_project_id
  ) then
    raise exception 'RECRUITMENT_POST_NOT_FOUND' using errcode = 'P0002';
  end if;

  if not public.direct_entry_actor_is_assigned_project_manager(p_app_user_id, v_project_id) then
    raise exception 'RECRUITMENT_POST_ACCESS_DENIED' using errcode = '42501';
  end if;

  -- Step 4: Global advisory write lock (serializes revision_seq & prevents deadlock)
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('recruitment_post:write', 0)
  );

  -- Step 5: Lock & read business rows in fixed global order:
  --         (5a) direct_entry_projects -> (5b) industrial_parks -> (5c) administrative_provinces -> (5d) direct_entry_labor_types
  select p.*
    into v_project
    from public.direct_entry_projects p
   where p.project_id = v_project_id
     for share;
  if not found then
    raise exception 'RECRUITMENT_POST_NOT_FOUND' using errcode = 'P0002';
  end if;

  -- Re-verify PM assignment under project lock to close TOCTOU with concurrent unassign PM
  if not public.direct_entry_actor_is_assigned_project_manager(p_app_user_id, v_project_id) then
    raise exception 'RECRUITMENT_POST_ACCESS_DENIED' using errcode = '42501';
  end if;

  select ip.*
    into v_park
    from public.industrial_parks ip
   where ip.industrial_park_id = v_industrial_park_id
     for share;
  if not found then
    raise exception 'RECRUITMENT_POST_NOT_FOUND' using errcode = 'P0002';
  end if;

  select prov.*
    into v_province
    from public.administrative_provinces prov
   where prov.province_id = v_park.province_id
     for share;
  if not found then
    raise exception 'RECRUITMENT_POST_NOT_FOUND' using errcode = 'P0002';
  end if;

  perform 1
    from public.direct_entry_labor_types lt
   where lt.labor_type_key = any(v_labor_type_keys)
   order by lt.labor_type_key asc
     for share;

  select count(*)::integer,
         count(*) filter (where not lt.active)::integer
    into v_lt_count, v_lt_inactive_count
    from public.direct_entry_labor_types lt
   where lt.labor_type_key = any(v_labor_type_keys);

  -- Step 6: Validate catalog state (multiple PUBLISHED briefs per project-park are allowed)
  if v_lt_count <> pg_catalog.cardinality(v_labor_type_keys) then
    raise exception 'RECRUITMENT_POST_NOT_FOUND' using errcode = 'P0002';
  end if;

  if not v_project.active or not v_park.active or not v_province.active or v_lt_inactive_count > 0 then
    raise exception 'RECRUITMENT_POST_CONTENT_INVALID' using errcode = '22023';
  end if;

  -- Step 7: Persist brief, labor_types, revision, audit, and finish idempotency
  perform pg_catalog.set_config('recruitment_post.write_marker', 'on', true);
  v_now := pg_catalog.clock_timestamp();
  v_effective_manager_phone := coalesce(
    public.recruitment_post__internal_actor_phone(p_app_user_id),
    v_norm->'general'->>'manager_phone'
  );

  insert into public.recruitment_project_briefs (
    project_id,
    industrial_park_id,
    status,
    version,
    published_at,
    updated_at,
    created_by_app_user_id,
    updated_by_app_user_id,
    customer_name,
    investment_origin,
    manufacturing_industry,
    job_description,
    environment_types,
    work_postures,
    shift_pattern,
    shift_details,
    manager_name,
    manager_phone,
    supply_schedule_text,
    expected_headcount,
    age_min,
    age_max,
    gender_requirement,
    education_requirement,
    experience_required,
    experience_details,
    accept_former_customer_workers,
    entry_assessment_text,
    other_requirements_text,
    base_salary_vnd,
    base_salary_conditions,
    attendance_bonus_vnd,
    attendance_bonus_conditions,
    living_allowance_vnd,
    living_allowance_conditions,
    seniority_allowance_vnd,
    seniority_allowance_conditions,
    eyesight_allowance_vnd,
    eyesight_allowance_conditions,
    other_allowance_text,
    average_income_min_vnd,
    average_income_max_vnd,
    salary_payment_schedule,
    salary_advance_available,
    salary_advance_amount_vnd,
    salary_advance_schedule,
    weekly_salary_available,
    weekly_salary_payment_schedule,
    day_shift_8h_vnd,
    day_shift_11h_vnd,
    night_shift_8h_vnd,
    night_shift_11h_vnd,
    sunday_day_11h_vnd,
    sunday_night_11h_vnd,
    holiday_day_11h_vnd,
    holiday_night_11h_vnd,
    ppe_provided,
    ppe_details,
    other_benefits,
    require_original_cccd_and_copy,
    require_certified_resume,
    require_health_certificate_within_6_months,
    require_photo_3x4,
    require_degree_or_certificate,
    require_social_insurance_book,
    require_other_documents,
    other_documents_text
  )
  values (
    v_project_id,
    v_industrial_park_id,
    'PUBLISHED',
    1,
    v_now,
    v_now,
    p_app_user_id,
    p_app_user_id,
    v_norm->'general'->>'customer_name',
    v_norm->'general'->>'investment_origin',
    v_norm->'general'->>'manufacturing_industry',
    v_norm->'general'->>'job_description',
    array(select pg_catalog.jsonb_array_elements_text(v_norm->'general'->'environment_types')),
    array(select pg_catalog.jsonb_array_elements_text(v_norm->'general'->'work_postures')),
    v_norm->'general'->>'shift_pattern',
    v_norm->'general'->>'shift_details',
    v_norm->'general'->>'manager_name',
    v_effective_manager_phone,
    v_norm->'general'->>'supply_schedule_text',
    (v_norm->'general'->>'expected_headcount')::integer,
    (v_norm->'candidate'->>'age_min')::smallint,
    (v_norm->'candidate'->>'age_max')::smallint,
    v_norm->'candidate'->>'gender_requirement',
    v_norm->'candidate'->>'education_requirement',
    (v_norm->'candidate'->'experience_required')::boolean,
    v_norm->'candidate'->>'experience_details',
    (v_norm->'candidate'->'accept_former_customer_workers')::boolean,
    v_norm->'candidate'->>'entry_assessment_text',
    v_norm->'candidate'->>'other_requirements_text',
    (v_norm->'compensation'->>'base_salary_vnd')::bigint,
    v_norm->'compensation'->>'base_salary_conditions',
    (v_norm->'compensation'->>'attendance_bonus_vnd')::bigint,
    v_norm->'compensation'->>'attendance_bonus_conditions',
    (v_norm->'compensation'->>'living_allowance_vnd')::bigint,
    v_norm->'compensation'->>'living_allowance_conditions',
    (v_norm->'compensation'->>'seniority_allowance_vnd')::bigint,
    v_norm->'compensation'->>'seniority_allowance_conditions',
    (v_norm->'compensation'->>'eyesight_allowance_vnd')::bigint,
    v_norm->'compensation'->>'eyesight_allowance_conditions',
    v_norm->'compensation'->>'other_allowance_text',
    (v_norm->'compensation'->>'average_income_min_vnd')::bigint,
    (v_norm->'compensation'->>'average_income_max_vnd')::bigint,
    v_norm->'compensation'->>'salary_payment_schedule',
    (v_norm->'compensation'->'salary_advance_available')::boolean,
    (v_norm->'compensation'->>'salary_advance_amount_vnd')::bigint,
    v_norm->'compensation'->>'salary_advance_schedule',
    (v_norm->'compensation'->'weekly_salary_available')::boolean,
    v_norm->'compensation'->>'weekly_salary_payment_schedule',
    (v_norm->'compensation'->>'day_shift_8h_vnd')::bigint,
    (v_norm->'compensation'->>'day_shift_11h_vnd')::bigint,
    (v_norm->'compensation'->>'night_shift_8h_vnd')::bigint,
    (v_norm->'compensation'->>'night_shift_11h_vnd')::bigint,
    (v_norm->'compensation'->>'sunday_day_11h_vnd')::bigint,
    (v_norm->'compensation'->>'sunday_night_11h_vnd')::bigint,
    (v_norm->'compensation'->>'holiday_day_11h_vnd')::bigint,
    (v_norm->'compensation'->>'holiday_night_11h_vnd')::bigint,
    (v_norm->'compensation'->'ppe_provided')::boolean,
    v_norm->'compensation'->>'ppe_details',
    v_norm->'compensation'->>'other_benefits',
    (v_norm->'documents'->'require_original_cccd_and_copy')::boolean,
    (v_norm->'documents'->'require_certified_resume')::boolean,
    (v_norm->'documents'->'require_health_certificate_within_6_months')::boolean,
    (v_norm->'documents'->'require_photo_3x4')::boolean,
    (v_norm->'documents'->'require_degree_or_certificate')::boolean,
    (v_norm->'documents'->'require_social_insurance_book')::boolean,
    (v_norm->'documents'->'require_other_documents')::boolean,
    v_norm->'documents'->>'other_documents_text'
  )
  returning * into v_brief;

  insert into public.recruitment_project_brief_labor_types (brief_id, labor_type_key)
  select v_brief.brief_id, k
    from unnest(v_labor_type_keys) as k;

  v_after_snapshot := public.recruitment_post__internal_snapshot(v_brief, v_labor_type_keys);

  insert into public.recruitment_project_brief_revisions (
    brief_id,
    version,
    action,
    actor_app_user_id,
    before_snapshot,
    after_snapshot,
    brief_updated_at,
    idempotency_key,
    request_fingerprint
  )
  values (
    v_brief.brief_id,
    1,
    'CREATE',
    p_app_user_id,
    null,
    v_after_snapshot,
    v_brief.updated_at,
    v_idem_key,
    v_fingerprint
  )
  returning revision_id into v_revision_id;

  insert into public.direct_entry_audit_events (
    auth_subject,
    app_user_id,
    action,
    capability,
    resource_ref,
    scope_kind,
    outcome,
    changed_fields,
    reason_id,
    recruitment_post_revision_id
  )
  values (
    p_auth_subject,
    p_app_user_id,
    'recruitment_post_create',
    'recruitment_post_pm',
    v_brief.brief_id::text,
    'own',
    'APPLIED',
    array['create']::text[],
    null,
    v_revision_id
  );

  v_result := pg_catalog.jsonb_build_object(
    'post', public.recruitment_post__internal_projection(v_brief, p_app_user_id),
    'changed', true
  );

  perform public.direct_entry_idempotency_finish(
    p_app_user_id,
    'recruitment_post_create',
    v_idem_key,
    v_result
  );

  return v_result || pg_catalog.jsonb_build_object('replayed', false);
end;
$function$;

revoke all on function public.recruitment_post_create(uuid, uuid, jsonb, text)
  from public, anon, authenticated, service_role;
grant execute on function public.recruitment_post_create(uuid, uuid, jsonb, text)
  to service_role;

create or replace function public.recruitment_post_update(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_brief_id uuid,
  p_expected_version integer,
  p_payload jsonb,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_idem_key text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_idempotency_key, '')));
  v_norm jsonb;
  v_labor_type_keys text[];
  v_old_labor_type_keys text[];
  v_fingerprint text;
  v_prior jsonb;
  v_brief public.recruitment_project_briefs%rowtype;
  v_candidate_brief public.recruitment_project_briefs%rowtype;
  v_lt_count integer;
  v_lt_disallowed_inactive_count integer;
  v_before_snapshot jsonb;
  v_candidate_snapshot jsonb;
  v_after_snapshot jsonb;
  v_old_flat jsonb;
  v_new_flat jsonb;
  v_changed_fields text[];
  v_now timestamptz;
  v_revision_id uuid;
  v_is_creator boolean;
  v_result jsonb;
begin
  -- Step 1: Structural validation & resolve actor
  begin
    perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
  exception
    when sqlstate '42501' then
      raise exception 'RECRUITMENT_POST_ACCESS_DENIED' using errcode = '42501';
  end;

  if p_brief_id is null or p_expected_version is null or p_expected_version < 1 then
    raise exception 'RECRUITMENT_POST_INPUT_INVALID' using errcode = '22023';
  end if;

  if v_idem_key !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception 'RECRUITMENT_POST_IDEMPOTENCY_INVALID' using errcode = '22023';
  end if;

  v_norm := public.recruitment_post__internal_normalize_payload('UPDATE', p_payload);
  select pg_catalog.array_agg(e order by e asc)
    into v_labor_type_keys
    from pg_catalog.jsonb_array_elements_text(v_norm->'labor_type_keys') e;

  v_fingerprint := public.direct_entry_payload_hash(
    pg_catalog.jsonb_build_object(
      'op', 'recruitment_post_update',
      'brief_id', p_brief_id,
      'expected_version', p_expected_version,
      'payload', v_norm
    )
  );

  -- Step 2: Claim / Replay Idempotency
  v_prior := public.recruitment_post__internal_idempotency_begin(
    p_app_user_id,
    'recruitment_post_update',
    v_idem_key,
    v_fingerprint
  );
  if v_prior is not null then
    return v_prior || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  -- Step 3: Business authority check before global advisory write lock
  select b.*
    into v_brief
    from public.recruitment_project_briefs b
   where b.brief_id = p_brief_id;
  if not found then
    raise exception 'RECRUITMENT_POST_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_brief.created_by_app_user_id <> p_app_user_id
     and not public.recruitment_post__internal_actor_is_full_admin_or_bod(p_app_user_id) then
    if v_brief.status = 'WITHDRAWN' then
      raise exception 'RECRUITMENT_POST_NOT_FOUND' using errcode = 'P0002';
    end if;
    raise exception 'RECRUITMENT_POST_ACCESS_DENIED' using errcode = '42501';
  end if;

  -- Step 4: Global advisory write lock
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('recruitment_post:write', 0)
  );

  -- Step 5: Lock & read business rows in fixed global order:
  --         (5d) direct_entry_labor_types -> (5e) recruitment_project_briefs
  perform 1
    from public.direct_entry_labor_types lt
   where lt.labor_type_key = any(v_labor_type_keys)
   order by lt.labor_type_key asc
     for share;

  select b.*
    into v_brief
    from public.recruitment_project_briefs b
   where b.brief_id = p_brief_id
     for update;
  if not found then
    raise exception 'RECRUITMENT_POST_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_is_creator := (v_brief.created_by_app_user_id = p_app_user_id);
  if not v_is_creator
     and not public.recruitment_post__internal_actor_is_full_admin_or_bod(p_app_user_id) then
    if v_brief.status = 'WITHDRAWN' then
      raise exception 'RECRUITMENT_POST_NOT_FOUND' using errcode = 'P0002';
    end if;
    raise exception 'RECRUITMENT_POST_ACCESS_DENIED' using errcode = '42501';
  end if;

  -- Step 6: Validate OCC expected_version, status, and labor_type catalog rules
  if v_brief.version <> p_expected_version then
    raise exception 'RECRUITMENT_POST_STALE' using errcode = 'PT409';
  end if;

  if v_brief.status = 'WITHDRAWN' then
    raise exception 'RECRUITMENT_POST_ALREADY_WITHDRAWN' using errcode = 'PT409';
  end if;

  select coalesce(pg_catalog.array_agg(blt.labor_type_key order by blt.labor_type_key asc), '{}'::text[])
    into v_old_labor_type_keys
    from public.recruitment_project_brief_labor_types blt
   where blt.brief_id = v_brief.brief_id;

  select count(*)::integer,
         count(*) filter (
           where not lt.active
             and not (lt.labor_type_key = any(v_old_labor_type_keys))
         )::integer
    into v_lt_count, v_lt_disallowed_inactive_count
    from public.direct_entry_labor_types lt
   where lt.labor_type_key = any(v_labor_type_keys);

  if v_lt_count <> pg_catalog.cardinality(v_labor_type_keys) then
    raise exception 'RECRUITMENT_POST_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_lt_disallowed_inactive_count > 0 then
    raise exception 'RECRUITMENT_POST_CONTENT_INVALID' using errcode = '22023';
  end if;

  -- Step 7: Diff against current snapshot; handle no-op vs applied mutation
  v_before_snapshot := public.recruitment_post__internal_snapshot(v_brief, v_old_labor_type_keys);

  v_candidate_brief := v_brief;
  v_candidate_brief.customer_name := v_norm->'general'->>'customer_name';
  v_candidate_brief.investment_origin := v_norm->'general'->>'investment_origin';
  v_candidate_brief.manufacturing_industry := v_norm->'general'->>'manufacturing_industry';
  v_candidate_brief.job_description := v_norm->'general'->>'job_description';
  v_candidate_brief.environment_types := array(select pg_catalog.jsonb_array_elements_text(v_norm->'general'->'environment_types'));
  v_candidate_brief.work_postures := array(select pg_catalog.jsonb_array_elements_text(v_norm->'general'->'work_postures'));
  v_candidate_brief.shift_pattern := v_norm->'general'->>'shift_pattern';
  v_candidate_brief.shift_details := v_norm->'general'->>'shift_details';
  v_candidate_brief.manager_name := v_norm->'general'->>'manager_name';
  v_candidate_brief.manager_phone := coalesce(
    public.recruitment_post__internal_actor_phone(v_brief.created_by_app_user_id),
    v_brief.manager_phone
  );
  v_candidate_brief.supply_schedule_text := v_norm->'general'->>'supply_schedule_text';
  v_candidate_brief.expected_headcount := (v_norm->'general'->>'expected_headcount')::integer;
  v_candidate_brief.age_min := (v_norm->'candidate'->>'age_min')::smallint;
  v_candidate_brief.age_max := (v_norm->'candidate'->>'age_max')::smallint;
  v_candidate_brief.gender_requirement := v_norm->'candidate'->>'gender_requirement';
  v_candidate_brief.education_requirement := v_norm->'candidate'->>'education_requirement';
  v_candidate_brief.experience_required := (v_norm->'candidate'->'experience_required')::boolean;
  v_candidate_brief.experience_details := v_norm->'candidate'->>'experience_details';
  v_candidate_brief.accept_former_customer_workers := (v_norm->'candidate'->'accept_former_customer_workers')::boolean;
  v_candidate_brief.entry_assessment_text := v_norm->'candidate'->>'entry_assessment_text';
  v_candidate_brief.other_requirements_text := v_norm->'candidate'->>'other_requirements_text';
  v_candidate_brief.base_salary_vnd := (v_norm->'compensation'->>'base_salary_vnd')::bigint;
  v_candidate_brief.base_salary_conditions := v_norm->'compensation'->>'base_salary_conditions';
  v_candidate_brief.attendance_bonus_vnd := (v_norm->'compensation'->>'attendance_bonus_vnd')::bigint;
  v_candidate_brief.attendance_bonus_conditions := v_norm->'compensation'->>'attendance_bonus_conditions';
  v_candidate_brief.living_allowance_vnd := (v_norm->'compensation'->>'living_allowance_vnd')::bigint;
  v_candidate_brief.living_allowance_conditions := v_norm->'compensation'->>'living_allowance_conditions';
  v_candidate_brief.seniority_allowance_vnd := (v_norm->'compensation'->>'seniority_allowance_vnd')::bigint;
  v_candidate_brief.seniority_allowance_conditions := v_norm->'compensation'->>'seniority_allowance_conditions';
  v_candidate_brief.eyesight_allowance_vnd := (v_norm->'compensation'->>'eyesight_allowance_vnd')::bigint;
  v_candidate_brief.eyesight_allowance_conditions := v_norm->'compensation'->>'eyesight_allowance_conditions';
  v_candidate_brief.other_allowance_text := v_norm->'compensation'->>'other_allowance_text';
  v_candidate_brief.average_income_min_vnd := (v_norm->'compensation'->>'average_income_min_vnd')::bigint;
  v_candidate_brief.average_income_max_vnd := (v_norm->'compensation'->>'average_income_max_vnd')::bigint;
  v_candidate_brief.salary_payment_schedule := v_norm->'compensation'->>'salary_payment_schedule';
  v_candidate_brief.salary_advance_available := (v_norm->'compensation'->'salary_advance_available')::boolean;
  v_candidate_brief.salary_advance_amount_vnd := (v_norm->'compensation'->>'salary_advance_amount_vnd')::bigint;
  v_candidate_brief.salary_advance_schedule := v_norm->'compensation'->>'salary_advance_schedule';
  v_candidate_brief.weekly_salary_available := (v_norm->'compensation'->'weekly_salary_available')::boolean;
  v_candidate_brief.weekly_salary_payment_schedule := v_norm->'compensation'->>'weekly_salary_payment_schedule';
  v_candidate_brief.day_shift_8h_vnd := (v_norm->'compensation'->>'day_shift_8h_vnd')::bigint;
  v_candidate_brief.day_shift_11h_vnd := (v_norm->'compensation'->>'day_shift_11h_vnd')::bigint;
  v_candidate_brief.night_shift_8h_vnd := (v_norm->'compensation'->>'night_shift_8h_vnd')::bigint;
  v_candidate_brief.night_shift_11h_vnd := (v_norm->'compensation'->>'night_shift_11h_vnd')::bigint;
  v_candidate_brief.sunday_day_11h_vnd := (v_norm->'compensation'->>'sunday_day_11h_vnd')::bigint;
  v_candidate_brief.sunday_night_11h_vnd := (v_norm->'compensation'->>'sunday_night_11h_vnd')::bigint;
  v_candidate_brief.holiday_day_11h_vnd := (v_norm->'compensation'->>'holiday_day_11h_vnd')::bigint;
  v_candidate_brief.holiday_night_11h_vnd := (v_norm->'compensation'->>'holiday_night_11h_vnd')::bigint;
  v_candidate_brief.ppe_provided := (v_norm->'compensation'->'ppe_provided')::boolean;
  v_candidate_brief.ppe_details := v_norm->'compensation'->>'ppe_details';
  v_candidate_brief.other_benefits := v_norm->'compensation'->>'other_benefits';
  v_candidate_brief.require_original_cccd_and_copy := (v_norm->'documents'->'require_original_cccd_and_copy')::boolean;
  v_candidate_brief.require_certified_resume := (v_norm->'documents'->'require_certified_resume')::boolean;
  v_candidate_brief.require_health_certificate_within_6_months := (v_norm->'documents'->'require_health_certificate_within_6_months')::boolean;
  v_candidate_brief.require_photo_3x4 := (v_norm->'documents'->'require_photo_3x4')::boolean;
  v_candidate_brief.require_degree_or_certificate := (v_norm->'documents'->'require_degree_or_certificate')::boolean;
  v_candidate_brief.require_social_insurance_book := (v_norm->'documents'->'require_social_insurance_book')::boolean;
  v_candidate_brief.require_other_documents := (v_norm->'documents'->'require_other_documents')::boolean;
  v_candidate_brief.other_documents_text := v_norm->'documents'->>'other_documents_text';

  v_candidate_snapshot := public.recruitment_post__internal_snapshot(v_candidate_brief, v_labor_type_keys);

  v_old_flat := (v_before_snapshot->'general')
    || (v_before_snapshot->'candidate')
    || (v_before_snapshot->'compensation')
    || (v_before_snapshot->'documents')
    || pg_catalog.jsonb_build_object('labor_type_keys', v_before_snapshot->'labor_type_keys');

  v_new_flat := (v_candidate_snapshot->'general')
    || (v_candidate_snapshot->'candidate')
    || (v_candidate_snapshot->'compensation')
    || (v_candidate_snapshot->'documents')
    || pg_catalog.jsonb_build_object('labor_type_keys', v_candidate_snapshot->'labor_type_keys');

  select coalesce(pg_catalog.array_agg(n.k order by n.k asc), '{}'::text[])
    into v_changed_fields
    from pg_catalog.jsonb_each(v_new_flat) as n(k, v)
    join pg_catalog.jsonb_each(v_old_flat) as o(k, v)
      on o.k = n.k
   where n.v is distinct from o.v;

  if pg_catalog.cardinality(v_changed_fields) = 0 then
    v_result := pg_catalog.jsonb_build_object(
      'post', public.recruitment_post__internal_projection(v_brief, p_app_user_id),
      'changed', false
    );

    perform public.direct_entry_idempotency_finish(
      p_app_user_id,
      'recruitment_post_update',
      v_idem_key,
      v_result
    );

    return v_result || pg_catalog.jsonb_build_object('replayed', false);
  end if;

  perform pg_catalog.set_config('recruitment_post.write_marker', 'on', true);
  v_now := greatest(pg_catalog.clock_timestamp(), v_brief.updated_at + interval '1 microsecond');

  update public.recruitment_project_briefs
     set version = v_brief.version + 1,
         updated_at = v_now,
         updated_by_app_user_id = p_app_user_id,
         customer_name = v_candidate_brief.customer_name,
         investment_origin = v_candidate_brief.investment_origin,
         manufacturing_industry = v_candidate_brief.manufacturing_industry,
         job_description = v_candidate_brief.job_description,
         environment_types = v_candidate_brief.environment_types,
         work_postures = v_candidate_brief.work_postures,
         shift_pattern = v_candidate_brief.shift_pattern,
         shift_details = v_candidate_brief.shift_details,
         manager_name = v_candidate_brief.manager_name,
         manager_phone = v_candidate_brief.manager_phone,
         supply_schedule_text = v_candidate_brief.supply_schedule_text,
         expected_headcount = v_candidate_brief.expected_headcount,
         age_min = v_candidate_brief.age_min,
         age_max = v_candidate_brief.age_max,
         gender_requirement = v_candidate_brief.gender_requirement,
         education_requirement = v_candidate_brief.education_requirement,
         experience_required = v_candidate_brief.experience_required,
         experience_details = v_candidate_brief.experience_details,
         accept_former_customer_workers = v_candidate_brief.accept_former_customer_workers,
         entry_assessment_text = v_candidate_brief.entry_assessment_text,
         other_requirements_text = v_candidate_brief.other_requirements_text,
         base_salary_vnd = v_candidate_brief.base_salary_vnd,
         base_salary_conditions = v_candidate_brief.base_salary_conditions,
         attendance_bonus_vnd = v_candidate_brief.attendance_bonus_vnd,
         attendance_bonus_conditions = v_candidate_brief.attendance_bonus_conditions,
         living_allowance_vnd = v_candidate_brief.living_allowance_vnd,
         living_allowance_conditions = v_candidate_brief.living_allowance_conditions,
         seniority_allowance_vnd = v_candidate_brief.seniority_allowance_vnd,
         seniority_allowance_conditions = v_candidate_brief.seniority_allowance_conditions,
         eyesight_allowance_vnd = v_candidate_brief.eyesight_allowance_vnd,
         eyesight_allowance_conditions = v_candidate_brief.eyesight_allowance_conditions,
         other_allowance_text = v_candidate_brief.other_allowance_text,
         average_income_min_vnd = v_candidate_brief.average_income_min_vnd,
         average_income_max_vnd = v_candidate_brief.average_income_max_vnd,
         salary_payment_schedule = v_candidate_brief.salary_payment_schedule,
         salary_advance_available = v_candidate_brief.salary_advance_available,
         salary_advance_amount_vnd = v_candidate_brief.salary_advance_amount_vnd,
         salary_advance_schedule = v_candidate_brief.salary_advance_schedule,
         weekly_salary_available = v_candidate_brief.weekly_salary_available,
         weekly_salary_payment_schedule = v_candidate_brief.weekly_salary_payment_schedule,
         day_shift_8h_vnd = v_candidate_brief.day_shift_8h_vnd,
         day_shift_11h_vnd = v_candidate_brief.day_shift_11h_vnd,
         night_shift_8h_vnd = v_candidate_brief.night_shift_8h_vnd,
         night_shift_11h_vnd = v_candidate_brief.night_shift_11h_vnd,
         sunday_day_11h_vnd = v_candidate_brief.sunday_day_11h_vnd,
         sunday_night_11h_vnd = v_candidate_brief.sunday_night_11h_vnd,
         holiday_day_11h_vnd = v_candidate_brief.holiday_day_11h_vnd,
         holiday_night_11h_vnd = v_candidate_brief.holiday_night_11h_vnd,
         ppe_provided = v_candidate_brief.ppe_provided,
         ppe_details = v_candidate_brief.ppe_details,
         other_benefits = v_candidate_brief.other_benefits,
         require_original_cccd_and_copy = v_candidate_brief.require_original_cccd_and_copy,
         require_certified_resume = v_candidate_brief.require_certified_resume,
         require_health_certificate_within_6_months = v_candidate_brief.require_health_certificate_within_6_months,
         require_photo_3x4 = v_candidate_brief.require_photo_3x4,
         require_degree_or_certificate = v_candidate_brief.require_degree_or_certificate,
         require_social_insurance_book = v_candidate_brief.require_social_insurance_book,
         require_other_documents = v_candidate_brief.require_other_documents,
         other_documents_text = v_candidate_brief.other_documents_text
   where brief_id = p_brief_id
   returning * into v_brief;

  if v_labor_type_keys is distinct from v_old_labor_type_keys then
    delete from public.recruitment_project_brief_labor_types
     where brief_id = v_brief.brief_id
       and not (labor_type_key = any(v_labor_type_keys));

    insert into public.recruitment_project_brief_labor_types (brief_id, labor_type_key)
    select v_brief.brief_id, k
      from unnest(v_labor_type_keys) as k
    on conflict (brief_id, labor_type_key) do nothing;
  end if;

  v_after_snapshot := public.recruitment_post__internal_snapshot(v_brief, v_labor_type_keys);

  insert into public.recruitment_project_brief_revisions (
    brief_id,
    version,
    action,
    actor_app_user_id,
    before_snapshot,
    after_snapshot,
    brief_updated_at,
    idempotency_key,
    request_fingerprint
  )
  values (
    v_brief.brief_id,
    v_brief.version,
    'UPDATE',
    p_app_user_id,
    v_before_snapshot,
    v_after_snapshot,
    v_brief.updated_at,
    v_idem_key,
    v_fingerprint
  )
  returning revision_id into v_revision_id;

  insert into public.direct_entry_audit_events (
    auth_subject,
    app_user_id,
    action,
    capability,
    resource_ref,
    scope_kind,
    outcome,
    changed_fields,
    reason_id,
    recruitment_post_revision_id
  )
  values (
    p_auth_subject,
    p_app_user_id,
    'recruitment_post_update',
    case when v_is_creator then 'recruitment_post_creator' else 'recruitment_post_admin' end,
    v_brief.brief_id::text,
    case when v_is_creator then 'own' else 'all' end,
    'APPLIED',
    v_changed_fields,
    null,
    v_revision_id
  );

  v_result := pg_catalog.jsonb_build_object(
    'post', public.recruitment_post__internal_projection(v_brief, p_app_user_id),
    'changed', true
  );

  perform public.direct_entry_idempotency_finish(
    p_app_user_id,
    'recruitment_post_update',
    v_idem_key,
    v_result
  );

  return v_result || pg_catalog.jsonb_build_object('replayed', false);
end;
$function$;

revoke all on function public.recruitment_post_update(uuid, uuid, uuid, integer, jsonb, text)
  from public, anon, authenticated, service_role;
grant execute on function public.recruitment_post_update(uuid, uuid, uuid, integer, jsonb, text)
  to service_role;

do $postcheck$
declare
  v_service_rpcs text[] := array[
    'public.hrp_profile_get_me(uuid, uuid, date, date, date)',
    'public.hrp_profile_get_detail_admin(uuid, uuid, uuid, date, date, date)',
    'public.hrp_profile_update_fields_admin(uuid, uuid, uuid, integer, text, text, text, text, text, text)',
    'public.bi_home_get_summary_v1(uuid, uuid)',
    'public.recruitment_post_get_context(uuid, uuid)',
    'public.recruitment_post_create(uuid, uuid, jsonb, text)',
    'public.recruitment_post_update(uuid, uuid, uuid, integer, jsonb, text)'
  ];
  v_internal_fns text[] := array[
    'public.hrp_profile__internal_build_unified(uuid, uuid, text, boolean, date, date, date)',
    'public.recruitment_post__internal_actor_phone(uuid)',
    'public.recruitment_post__internal_actor_label(uuid)',
    'public.recruitment_post__internal_projection(public.recruitment_project_briefs, uuid)'
  ];
  v_unique_fn_names text[] := array[
    'hrp_profile__internal_build_unified',
    'hrp_profile_get_me',
    'hrp_profile_get_detail_admin',
    'hrp_profile_update_fields_admin',
    'bi_home_get_summary_v1',
    'recruitment_post__internal_actor_phone',
    'recruitment_post__internal_actor_label',
    'recruitment_post__internal_projection',
    'recruitment_post_get_context',
    'recruitment_post_create',
    'recruitment_post_update'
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
  v_def text;
begin
  select c.relowner, r.rolname, (r.rolsuper or r.rolbypassrls)
    into v_base_owner_oid, v_base_owner, v_base_owner_bypassrls
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entries'::pg_catalog.regclass;

  if v_base_owner is null or v_base_owner_oid is null or not coalesce(v_base_owner_bypassrls, false) then
    raise exception 'Migration 20261213083000 postcheck failed: base owner missing or lacks BYPASSRLS'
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
      raise exception 'Migration 20261213083000 postcheck failed: expected exactly 1 overload for %, got %', v_fn_name, v_overload_count
        using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_service_rpcs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Migration 20261213083000 postcheck failed: missing service RPC %', v_sig
        using errcode = '55000';
    end if;

    select p.proowner into v_proc_owner from pg_catalog.pg_proc p where p.oid = v_oid;
    if v_can_set_owner and v_proc_owner is distinct from v_base_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_base_owner);
    end if;
    execute pg_catalog.format('revoke all on function %s from public, anon, authenticated, service_role', v_sig);
    execute pg_catalog.format('grant execute on function %s to service_role', v_sig);

    select p.prosecdef, p.proconfig, (r.rolsuper or r.rolbypassrls) as owner_bypassrls
      into v_rec
      from pg_catalog.pg_proc p
      join pg_catalog.pg_roles r on r.oid = p.proowner
     where p.oid = v_oid;

    if not coalesce(v_rec.prosecdef, false)
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[])))
       or not coalesce(v_rec.owner_bypassrls, false) then
      raise exception 'Migration 20261213083000 postcheck failed: definer/search_path/BYPASSRLS invalid on %', v_sig
        using errcode = '55000';
    end if;

    if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'Migration 20261213083000 postcheck failed: RPC ACL invalid on %', v_sig
        using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_internal_fns loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Migration 20261213083000 postcheck failed: missing internal fn %', v_sig
        using errcode = '55000';
    end if;

    select p.proowner into v_proc_owner from pg_catalog.pg_proc p where p.oid = v_oid;
    if v_can_set_owner and v_proc_owner is distinct from v_base_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_base_owner);
    end if;
    execute pg_catalog.format('revoke all on function %s from public, anon, authenticated, service_role', v_sig);

    select p.prosecdef, p.proconfig, (r.rolsuper or r.rolbypassrls) as owner_bypassrls
      into v_rec
      from pg_catalog.pg_proc p
      join pg_catalog.pg_roles r on r.oid = p.proowner
     where p.oid = v_oid;

    if not coalesce(v_rec.prosecdef, false)
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[])))
       or not coalesce(v_rec.owner_bypassrls, false) then
      raise exception 'Migration 20261213083000 postcheck failed: internal definer/search_path/BYPASSRLS invalid on %', v_sig
        using errcode = '55000';
    end if;

    if pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE') then
      raise exception 'Migration 20261213083000 postcheck failed: internal ACL invalid on %', v_sig
        using errcode = '55000';
    end if;
  end loop;

  -- Behavioral smoke checks against live definitions
  v_def := pg_catalog.pg_get_functiondef('public.hrp_profile__internal_build_unified(uuid, uuid, text, boolean, date, date, date)'::pg_catalog.regprocedure);
  if pg_catalog.strpos(v_def, '''job_title'')') > 0 then
    raise exception 'Migration 20261213083000 postcheck failed: build_unified still appends job_title to missing_fields'
      using errcode = '55000';
  end if;

  v_def := pg_catalog.pg_get_functiondef('public.bi_home_get_summary_v1(uuid, uuid)'::pg_catalog.regprocedure);
  if pg_catalog.strpos(v_def, 'leave_official_effective_date') > 0
     or pg_catalog.strpos(v_def, 'v_person.status = ''ACTIVE''') = 0 then
    raise exception 'Migration 20261213083000 postcheck failed: bi_home_get_summary_v1 profile_banner patch incomplete'
      using errcode = '55000';
  end if;

  v_def := pg_catalog.pg_get_functiondef('public.recruitment_post_get_context(uuid, uuid)'::pg_catalog.regprocedure);
  if pg_catalog.strpos(v_def, '''actor_phone''') = 0 then
    raise exception 'Migration 20261213083000 postcheck failed: recruitment_post_get_context missing actor_phone'
      using errcode = '55000';
  end if;

  v_def := pg_catalog.pg_get_functiondef('public.recruitment_post__internal_projection(public.recruitment_project_briefs, uuid)'::pg_catalog.regprocedure);
  if pg_catalog.strpos(v_def, 'recruitment_post__internal_actor_phone(p_brief.created_by_app_user_id)') = 0 then
    raise exception 'Migration 20261213083000 postcheck failed: projection missing live actor phone'
      using errcode = '55000';
  end if;
end
$postcheck$;

commit;

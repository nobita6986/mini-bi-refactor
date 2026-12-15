-- =============================================================================
-- Migration #351: Approval Hub Phase 1 — Inbox Facade (Read-Only Adapter)
--
-- Scope:
--   1. Internal helpers (*__internal_*, 0 EXECUTE grants):
--        - `public.approval__internal_assert_internal_actor(text, uuid)`
--        - `public.approval__internal_user_summary(uuid)`
--        - `public.approval__internal_inbox_rows(uuid, uuid, text, text, text)`
--   2. 2 SECURITY DEFINER service_role-only RPCs (`search_path = pg_catalog, public`):
--        - `public.approval_hub_list_inbox_v1(text, uuid, text, text, text, text, integer, integer)`
--        - `public.approval_hub_get_counts_v1(text, uuid)`
--   3. Owner alignment (`$owner_align$`) & fail-closed `$postcheck$`.
--   4. Zero modifications to historical migrations, legacy tables, or 42 Mobile APIs.
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Internal Helpers (ZERO execute grants)
-- =============================================================================

create or replace function public.approval__internal_assert_internal_actor(
  p_auth_subject text,
  p_app_user_id uuid
)
returns public.direct_entry_app_users
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth_subject_trimmed text := pg_catalog.btrim(coalesce(p_auth_subject, ''));
  v_auth_subject uuid;
  v_user public.direct_entry_app_users%rowtype;
begin
  if p_app_user_id is null
     or v_auth_subject_trimmed !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception 'APPROVAL_FORBIDDEN' using errcode = '42501';
  end if;

  v_auth_subject := v_auth_subject_trimmed::uuid;

  select u.*
    into v_user
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id
     and u.auth_subject = v_auth_subject;

  if not found
     or not coalesce(v_user.enabled, false)
     or public.partner__internal_is_partner_app_user(p_app_user_id)
     or public.worker_account__internal_is_worker_app_user(p_app_user_id)
     or exists (select 1 from public.partner_accounts pa where pa.app_user_id = p_app_user_id)
     or exists (select 1 from public.worker_accounts wa where wa.app_user_id = p_app_user_id)
     or public.direct_entry_authz__internal_is_external_account(p_app_user_id) then
    raise exception 'APPROVAL_FORBIDDEN' using errcode = '42501';
  end if;

  perform public.direct_entry_assert_actor_mapping(v_auth_subject, p_app_user_id);

  return v_user;
end;
$function$;

revoke all on function public.approval__internal_assert_internal_actor(text, uuid)
  from public, anon, authenticated, service_role;

create or replace function public.approval__internal_user_summary(
  p_app_user_id uuid
)
returns table(
  display_name text,
  employee_code text
)
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  with base as (
    select u.app_user_id,
           nullif(pg_catalog.btrim(u.display_name), '') as user_display_name
      from public.direct_entry_app_users u
     where u.app_user_id = p_app_user_id
  ),
  person_link as (
    select nullif(pg_catalog.btrim(op.full_name), '') as full_name,
           nullif(pg_catalog.btrim(op.employee_code), '') as employee_code
      from public.organization_account_person_links l
      join public.organization_persons op
        on op.person_id = l.person_id
     where l.app_user_id = p_app_user_id
       and l.started_at <= pg_catalog.clock_timestamp()
       and (l.ended_at is null or (l.ended_at > l.started_at and pg_catalog.clock_timestamp() < l.ended_at))
     order by l.started_at desc, l.link_id desc
     limit 1
  ),
  recruiter_link as (
    select nullif(pg_catalog.btrim(r.display_name), '') as display_name,
           nullif(pg_catalog.btrim(r.personnel_code), '') as personnel_code
      from public.direct_entry_app_user_recruiter_links l
      join public.recruiters r
        on r.recruiter_id = l.recruiter_id
     where l.app_user_id = p_app_user_id
       and l.verified = true
       and l.is_current = true
     order by l.valid_from desc, l.link_id desc
     limit 1
  )
  select coalesce(
           (select pl.full_name from person_link pl),
           (select rl.display_name from recruiter_link rl),
           b.user_display_name
         ) as display_name,
         coalesce(
           (select pl.employee_code from person_link pl),
           (select rl.personnel_code from recruiter_link rl)
         ) as employee_code
    from base b;
$function$;

revoke all on function public.approval__internal_user_summary(uuid)
  from public, anon, authenticated, service_role;

create or replace function public.approval__internal_inbox_rows(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_source_kind text default null,
  p_project_id text default null,
  p_search text default null
)
returns table(
  item_uid text,
  source_kind text,
  source_id text,
  title text,
  subtitle text,
  requester_name text,
  requester_code text,
  project_id text,
  project_name text,
  status_code text,
  status_label text,
  amount_vnd text,
  action_required boolean,
  in_action_required boolean,
  in_my_submitted boolean,
  in_monitoring boolean,
  is_open_submitted boolean,
  deep_link_path text,
  quick_actions jsonb,
  version integer,
  created_at_ts timestamptz,
  updated_at_ts timestamptz,
  meta jsonb
)
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today date := public.leave_management__internal_business_date();
  v_sa_auth jsonb;
  v_sa_sup boolean := false;
  v_sa_acct_ids text[] := array[]::text[];
  v_sa_pm_ids text[] := array[]::text[];
  v_lv_auth jsonb;
  v_lv_can_approve boolean := false;
  v_lv_is_admin_or_bod boolean := false;
  v_lv_is_hr_viewer boolean := false;
  v_crm_auth jsonb;
  v_crm_can_resolve boolean := false;
  v_crm_can_operate boolean := false;
  v_crm_is_bod_viewer_only boolean := false;
  v_wr_is_full_admin boolean := false;
  v_cr_full_reviewer boolean := false;
  v_search_like text := null;
begin
  v_sa_auth := public.salary_advance__internal_resolve_authority(p_auth_subject, p_app_user_id);
  v_sa_sup := coalesce((v_sa_auth->>'is_supervisory_viewer')::boolean, false);
  v_sa_acct_ids := coalesce(
    array(select pg_catalog.jsonb_array_elements_text(v_sa_auth->'accountant_project_ids')),
    array[]::text[]
  );
  v_sa_pm_ids := coalesce(
    array(select pg_catalog.jsonb_array_elements_text(v_sa_auth->'managed_project_ids')),
    array[]::text[]
  );

  v_lv_auth := public.leave_management__internal_resolve_authority(p_auth_subject, p_app_user_id);
  v_lv_can_approve := coalesce((v_lv_auth->>'can_approve_requests')::boolean, false);
  v_lv_is_admin_or_bod := coalesce((v_lv_auth->>'is_full_admin')::boolean, false)
    or coalesce((v_lv_auth->>'is_bod')::boolean, false);
  v_lv_is_hr_viewer := coalesce((v_lv_auth->>'can_view_monthly_report')::boolean, false);

  v_crm_auth := public.crm_resolve_actor_access(p_auth_subject, p_app_user_id);
  v_crm_can_resolve := coalesce((v_crm_auth->>'can_resolve_disputes')::boolean, false);
  v_crm_can_operate := coalesce((v_crm_auth->>'can_operate_leads')::boolean, false);
  v_crm_is_bod_viewer_only := public.crm__internal_is_bod_viewer_only(p_app_user_id);

  v_wr_is_full_admin := public.work_report__internal_is_full_admin(p_app_user_id);

  v_cr_full_reviewer := public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_admin', 'ALL', null)
    or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'change_review', 'ALL', null);

  if p_search is not null then
    v_search_like := '%' || pg_catalog.replace(
      pg_catalog.replace(
        pg_catalog.replace(pg_catalog.lower(p_search), '\', '\\'),
        '%', '\%'
      ),
      '_', '\_'
    ) || '%';
  end if;

  -- 1. SALARY_ADVANCE
  if p_source_kind is null or p_source_kind = 'SALARY_ADVANCE' then
    return query
    with base as (
      select
        'SALARY_ADVANCE:' || r.request_id::text as item_uid,
        'SALARY_ADVANCE'::text as source_kind,
        r.request_id::text as source_id,
        'Ứng lương CN: ' || coalesce(
          nullif(pg_catalog.btrim(public.salary_advance__internal_worker_display_name(e.worker_details)), ''),
          e.employee_code
        ) as title,
        coalesce(prj.display_name, r.project_id) || ' · ' || e.employee_code as subtitle,
        req.display_name as requester_name,
        req.employee_code as requester_code,
        r.project_id as project_id,
        coalesce(prj.display_name, r.project_id) as project_name,
        r.request_state as status_code,
        case
          when r.request_state = 'OPEN' then 'Chờ duyệt'
          when r.request_state = 'NEEDS_INFO' then 'Cần bổ sung'
          when r.request_state = 'APPROVED' and r.evidence_review_state = 'PENDING_REVIEW' then 'Chờ duyệt chứng từ'
          when r.request_state = 'APPROVED' then 'Đã duyệt'
          when r.request_state = 'REJECTED' then 'Từ chối'
          when r.request_state = 'WITHDRAWN' then 'Đã rút'
          when r.request_state = 'HANDLED_EXTERNALLY' then 'Xử lý ngoài hệ thống'
          else r.request_state
        end as status_label,
        r.requested_amount_vnd::text as amount_vnd,
        (
          r.created_by_user_id is distinct from p_app_user_id
          and r.project_id = any(v_sa_acct_ids)
          and (
            r.request_state in ('OPEN', 'NEEDS_INFO')
            or (
              r.request_state = 'APPROVED'
              and r.evidence_review_state = 'PENDING_REVIEW'
              and r.current_evidence_version >= 1
            )
          )
        ) as is_action_req,
        (r.created_by_user_id = p_app_user_id) as is_my_sub,
        (
          v_sa_sup
          or r.project_id = any(v_sa_acct_ids)
          or (r.created_by_user_id = p_app_user_id and r.project_id = any(v_sa_pm_ids))
        ) as is_mon,
        (r.request_state in ('OPEN', 'NEEDS_INFO')) as is_open_sub,
        '/salary-advances?requestId=' || r.request_id::text as deep_link_path,
        case
          when r.created_by_user_id is distinct from p_app_user_id
               and r.project_id = any(v_sa_acct_ids)
               and r.request_state in ('OPEN', 'NEEDS_INFO')
            then '["APPROVE","REJECT"]'::jsonb
          else '[]'::jsonb
        end as quick_actions,
        r.version as version,
        r.created_at as created_at_ts,
        coalesce(r.last_activity_at, r.updated_at, r.created_at) as updated_at_ts,
        pg_catalog.jsonb_build_object(
          'request_id', r.request_id,
          'worker_entry_id', r.worker_entry_id,
          'employee_code', e.employee_code,
          'worker_name', public.salary_advance__internal_worker_display_name(e.worker_details),
          'evidence_review_state', r.evidence_review_state,
          'initial_content', pg_catalog.left(r.initial_content, 300)
        ) as meta
      from public.salary_advance_requests r
      join public.direct_entries e
        on e.entry_id = r.worker_entry_id
      join public.direct_entry_projects prj
        on prj.project_id = r.project_id
      left join lateral public.approval__internal_user_summary(r.created_by_user_id) req
        on true
     where (p_project_id is null or r.project_id = p_project_id)
    )
    select b.item_uid, b.source_kind, b.source_id, b.title, b.subtitle,
           b.requester_name, b.requester_code, b.project_id, b.project_name,
           b.status_code, b.status_label, b.amount_vnd,
           b.is_action_req, b.is_action_req, b.is_my_sub, b.is_mon, b.is_open_sub,
           b.deep_link_path, b.quick_actions, b.version, b.created_at_ts, b.updated_at_ts, b.meta
      from base b
     where (b.is_action_req or b.is_my_sub or b.is_mon)
       and (
         v_search_like is null
         or pg_catalog.lower(b.title) like v_search_like escape '\'
         or pg_catalog.lower(coalesce(b.subtitle, '')) like v_search_like escape '\'
         or pg_catalog.lower(coalesce(b.requester_name, '')) like v_search_like escape '\'
         or pg_catalog.lower(coalesce(b.requester_code, '')) like v_search_like escape '\'
         or pg_catalog.lower(coalesce(b.project_id, '')) like v_search_like escape '\'
         or pg_catalog.lower(coalesce(b.project_name, '')) like v_search_like escape '\'
         or pg_catalog.lower(b.status_label) like v_search_like escape '\'
       );
  end if;

  -- 2. LEAVE_REQUEST (no project_id)
  if (p_source_kind is null or p_source_kind = 'LEAVE_REQUEST') and p_project_id is null then
    return query
    with base as (
      select
        'LEAVE_REQUEST:' || r.request_id::text as item_uid,
        'LEAVE_REQUEST'::text as source_kind,
        r.request_id::text as source_id,
        'Đơn xin nghỉ phép (' || pg_catalog.rtrim(pg_catalog.rtrim(pg_catalog.to_char(r.requested_units::numeric / 2.0, 'FM990.0'), '0'), '.') || ' ngày)' as title,
        coalesce(nullif(pg_catalog.btrim(r.routed_team_name), ''), nullif(pg_catalog.btrim(r.routed_department_name), ''), r.unit_kind_snapshot)
          || ' · ' || pg_catalog.left(r.reason, 120) as subtitle,
        req.display_name as requester_name,
        req.employee_code as requester_code,
        null::text as project_id,
        null::text as project_name,
        r.status as status_code,
        case r.status
          when 'PENDING' then 'Chờ duyệt'
          when 'APPROVED' then 'Đã duyệt'
          when 'REJECTED' then 'Từ chối'
          when 'WITHDRAWN' then 'Đã rút'
          when 'CANCELLED' then 'Đã hủy'
          else r.status
        end as status_label,
        null::text as amount_vnd,
        (
          r.status = 'PENDING'
          and v_lv_can_approve
          and public.leave_management__internal_can_actor_decide_request(p_app_user_id, r, v_today)
        ) as is_action_req,
        (r.app_user_id = p_app_user_id) as is_my_sub,
        (
          v_lv_is_admin_or_bod
          or v_lv_is_hr_viewer
          or public.leave_management__internal_can_actor_decide_request(p_app_user_id, r, v_today)
          or r.decided_by_app_user_id = p_app_user_id
        ) as is_mon,
        (r.status = 'PENDING') as is_open_sub,
        '/leave?requestId=' || r.request_id::text as deep_link_path,
        case
          when r.status = 'PENDING'
               and v_lv_can_approve
               and public.leave_management__internal_can_actor_decide_request(p_app_user_id, r, v_today)
            then '["APPROVE","REJECT"]'::jsonb
          else '[]'::jsonb
        end as quick_actions,
        r.row_version as version,
        r.submitted_at as created_at_ts,
        coalesce(r.updated_at, r.submitted_at) as updated_at_ts,
        pg_catalog.jsonb_build_object(
          'request_id', r.request_id,
          'requested_units', r.requested_units,
          'pay_treatment', r.pay_treatment,
          'route_kind', r.route_kind,
          'routed_team_name', r.routed_team_name,
          'routed_department_name', r.routed_department_name,
          'reason', pg_catalog.left(r.reason, 300)
        ) as meta
      from public.leave_requests r
      left join lateral public.approval__internal_user_summary(r.app_user_id) req
        on true
    )
    select b.item_uid, b.source_kind, b.source_id, b.title, b.subtitle,
           b.requester_name, b.requester_code, b.project_id, b.project_name,
           b.status_code, b.status_label, b.amount_vnd,
           b.is_action_req, b.is_action_req, b.is_my_sub, b.is_mon, b.is_open_sub,
           b.deep_link_path, b.quick_actions, b.version, b.created_at_ts, b.updated_at_ts, b.meta
      from base b
     where (b.is_action_req or b.is_my_sub or b.is_mon)
       and (
         v_search_like is null
         or pg_catalog.lower(b.title) like v_search_like escape '\'
         or pg_catalog.lower(coalesce(b.subtitle, '')) like v_search_like escape '\'
         or pg_catalog.lower(coalesce(b.requester_name, '')) like v_search_like escape '\'
         or pg_catalog.lower(coalesce(b.requester_code, '')) like v_search_like escape '\'
         or pg_catalog.lower(b.status_label) like v_search_like escape '\'
       );
  end if;

  -- 3. ATTENDANCE_EXPLANATION (no project_id)
  if (p_source_kind is null or p_source_kind = 'ATTENDANCE_EXPLANATION') and p_project_id is null then
    return query
    with base as (
      select
        'ATTENDANCE_EXPLANATION:' || ae.explanation_id::text as item_uid,
        'ATTENDANCE_EXPLANATION'::text as source_kind,
        ae.explanation_id::text as source_id,
        'Giải trình chấm công: ' || ae.slot_label as title,
        pg_catalog.to_char(ae.business_date, 'DD/MM/YYYY')
          || coalesce(' · ' || coalesce(nullif(pg_catalog.btrim(ae.routed_team_name), ''), nullif(pg_catalog.btrim(ae.routed_department_name), '')), '')
          || ' · ' || pg_catalog.left(ae.reason, 100) as subtitle,
        req.display_name as requester_name,
        req.employee_code as requester_code,
        null::text as project_id,
        null::text as project_name,
        ae.status as status_code,
        case ae.status
          when 'PENDING' then 'Chờ duyệt'
          when 'APPROVED' then 'Đã duyệt'
          when 'REJECTED' then 'Từ chối'
          else ae.status
        end as status_label,
        null::text as amount_vnd,
        (
          ae.status = 'PENDING'
          and v_lv_can_approve
          and public.attendance_explanation__internal_can_actor_decide(p_app_user_id, ae, v_today)
        ) as is_action_req,
        (ae.app_user_id = p_app_user_id) as is_my_sub,
        (
          v_lv_is_admin_or_bod
          or v_lv_is_hr_viewer
          or public.attendance_explanation__internal_can_actor_decide(p_app_user_id, ae, v_today)
          or ae.decided_by_app_user_id = p_app_user_id
        ) as is_mon,
        (ae.status = 'PENDING') as is_open_sub,
        '/attendance/workers?explanationId=' || ae.explanation_id::text as deep_link_path,
        case
          when ae.status = 'PENDING'
               and v_lv_can_approve
               and public.attendance_explanation__internal_can_actor_decide(p_app_user_id, ae, v_today)
            then '["APPROVE","REJECT"]'::jsonb
          else '[]'::jsonb
        end as quick_actions,
        ae.row_version as version,
        ae.submitted_at as created_at_ts,
        coalesce(ae.updated_at, ae.submitted_at) as updated_at_ts,
        pg_catalog.jsonb_build_object(
          'explanation_id', ae.explanation_id,
          'business_date', ae.business_date::text,
          'slot_code', ae.slot_code,
          'slot_label', ae.slot_label,
          'session_code', ae.session_code,
          'original_slot_status', ae.original_slot_status,
          'route_kind', ae.route_kind,
          'reason', pg_catalog.left(ae.reason, 300)
        ) as meta
      from public.attendance_explanations ae
      left join lateral public.approval__internal_user_summary(ae.app_user_id) req
        on true
    )
    select b.item_uid, b.source_kind, b.source_id, b.title, b.subtitle,
           b.requester_name, b.requester_code, b.project_id, b.project_name,
           b.status_code, b.status_label, b.amount_vnd,
           b.is_action_req, b.is_action_req, b.is_my_sub, b.is_mon, b.is_open_sub,
           b.deep_link_path, b.quick_actions, b.version, b.created_at_ts, b.updated_at_ts, b.meta
      from base b
     where (b.is_action_req or b.is_my_sub or b.is_mon)
       and (
         v_search_like is null
         or pg_catalog.lower(b.title) like v_search_like escape '\'
         or pg_catalog.lower(coalesce(b.subtitle, '')) like v_search_like escape '\'
         or pg_catalog.lower(coalesce(b.requester_name, '')) like v_search_like escape '\'
         or pg_catalog.lower(coalesce(b.requester_code, '')) like v_search_like escape '\'
         or pg_catalog.lower(b.status_label) like v_search_like escape '\'
       );
  end if;

  -- 4. CRM_DISPUTE
  if p_source_kind is null or p_source_kind = 'CRM_DISPUTE' then
    return query
    with base as (
      select
        'CRM_DISPUTE:' || d.dispute_id::text as item_uid,
        'CRM_DISPUTE'::text as source_kind,
        d.dispute_id::text as source_id,
        'Khiếu nại ghi nhận NLĐ: ' || coalesce(
          nullif(pg_catalog.btrim(wp.display_name), ''),
          nullif(pg_catalog.btrim(e.worker_details->>'display_name'), ''),
          e.employee_code
        ) as title,
        coalesce(prj.display_name, e.project_id) || ' · ' || e.employee_code as subtitle,
        req.display_name as requester_name,
        req.employee_code as requester_code,
        e.project_id as project_id,
        coalesce(prj.display_name, e.project_id) as project_name,
        d.status as status_code,
        case d.status
          when 'OPEN' then
            case d.qlda_response_status
              when 'PENDING' then 'Chờ QLDA phản hồi'
              when 'DECLINED' then 'QLDA từ chối · Chờ phân xử'
              else 'Đang xử lý'
            end
          when 'APPROVED_FOR_CLAIMANT' then 'Chấp nhận khiếu nại'
          when 'REJECTED' then 'Từ chối khiếu nại'
          when 'CANCELLED' then 'Đã hủy'
          else d.status
        end as status_label,
        null::text as amount_vnd,
        (
          d.status = 'OPEN'
          and d.claimant_app_user_id is distinct from p_app_user_id
          and (
            v_crm_can_resolve
            or (
              not v_crm_is_bod_viewer_only
              and d.qlda_response_status = 'PENDING'
              and e.voided_at is null
              and e.deleted_at is null
              and (e.created_by_user_id = p_app_user_id or e.project_id = any(v_sa_pm_ids))
            )
          )
        ) as is_action_req,
        (d.claimant_app_user_id = p_app_user_id) as is_my_sub,
        (
          v_crm_can_resolve
          or (
            v_crm_can_operate
            and (
              d.claimant_app_user_id = p_app_user_id
              or d.current_crm_owner_app_user_id = p_app_user_id
              or cv.marketing_owner_app_user_id = p_app_user_id
            )
          )
          or (
            not v_crm_is_bod_viewer_only
            and (e.created_by_user_id = p_app_user_id or e.project_id = any(v_sa_pm_ids))
          )
        ) as is_mon,
        (d.status = 'OPEN') as is_open_sub,
        case
          when not v_crm_can_resolve and not v_crm_can_operate
            then '/direct-entry/workers?tab=crm-handoff'
          else '/crm/management?disputeId=' || d.dispute_id::text
        end as deep_link_path,
        case
          when d.status = 'OPEN'
               and d.claimant_app_user_id is distinct from p_app_user_id
               and v_crm_can_resolve
            then '["APPROVE","REJECT"]'::jsonb
          when d.status = 'OPEN'
               and d.claimant_app_user_id is distinct from p_app_user_id
               and not v_crm_is_bod_viewer_only
               and d.qlda_response_status = 'PENDING'
               and e.voided_at is null
               and e.deleted_at is null
               and (e.created_by_user_id = p_app_user_id or e.project_id = any(v_sa_pm_ids))
            then '["QLDA_HANDLED","QLDA_DECLINED"]'::jsonb
          else '[]'::jsonb
        end as quick_actions,
        d.version as version,
        d.created_at as created_at_ts,
        coalesce(d.updated_at, d.created_at) as updated_at_ts,
        pg_catalog.jsonb_build_object(
          'dispute_id', d.dispute_id,
          'entry_id', d.entry_id,
          'employee_code', e.employee_code,
          'worker_code', wp.worker_code,
          'qlda_response_status', d.qlda_response_status,
          'reason', pg_catalog.left(d.reason, 300)
        ) as meta
      from public.crm_attribution_disputes d
      join public.direct_entries e
        on e.entry_id = d.entry_id
      join public.direct_entry_projects prj
        on prj.project_id = e.project_id
      left join public.crm_conversions cv
        on cv.conversion_id = d.conversion_id
      left join public.worker_profiles wp
        on wp.worker_id = public.crm__internal_resolve_root_worker_id(e.worker_id)
      left join lateral public.approval__internal_user_summary(d.claimant_app_user_id) req
        on true
     where (p_project_id is null or e.project_id = p_project_id)
    )
    select b.item_uid, b.source_kind, b.source_id, b.title, b.subtitle,
           b.requester_name, b.requester_code, b.project_id, b.project_name,
           b.status_code, b.status_label, b.amount_vnd,
           b.is_action_req, b.is_action_req, b.is_my_sub, b.is_mon, b.is_open_sub,
           b.deep_link_path, b.quick_actions, b.version, b.created_at_ts, b.updated_at_ts, b.meta
      from base b
     where (b.is_action_req or b.is_my_sub or b.is_mon)
       and (
         v_search_like is null
         or pg_catalog.lower(b.title) like v_search_like escape '\'
         or pg_catalog.lower(coalesce(b.subtitle, '')) like v_search_like escape '\'
         or pg_catalog.lower(coalesce(b.requester_name, '')) like v_search_like escape '\'
         or pg_catalog.lower(coalesce(b.requester_code, '')) like v_search_like escape '\'
         or pg_catalog.lower(coalesce(b.project_id, '')) like v_search_like escape '\'
         or pg_catalog.lower(coalesce(b.project_name, '')) like v_search_like escape '\'
         or pg_catalog.lower(b.status_label) like v_search_like escape '\'
       );
  end if;

  -- 5. CHANGE_REQUEST
  if p_source_kind is null or p_source_kind = 'CHANGE_REQUEST' then
    return query
    with base as (
      select
        'CHANGE_REQUEST:' || r.request_id::text as item_uid,
        'CHANGE_REQUEST'::text as source_kind,
        r.request_id::text as source_id,
        coalesce(nullif(item_agg.kind_summary, ''), 'Yêu cầu thay đổi hồ sơ') as title,
        coalesce(item_agg.primary_project_name, 'Dự án') || ' · ' || coalesce(item_agg.item_count, 0)::text || ' mục' as subtitle,
        req.display_name as requester_name,
        req.employee_code as requester_code,
        item_agg.primary_project_id as project_id,
        item_agg.primary_project_name as project_name,
        r.state as status_code,
        case r.state
          when 'PENDING' then 'Chờ duyệt'
          when 'APPROVED' then 'Đã duyệt'
          when 'REJECTED' then 'Từ chối'
          when 'WITHDRAWN' then 'Đã rút'
          else r.state
        end as status_label,
        null::text as amount_vnd,
        (
          r.state = 'PENDING'
          and r.proposer_user_id is distinct from p_app_user_id
          and public.direct_entry_change_request_audience(p_app_user_id, r.proposer_user_id, r.request_id) = 'REVIEWER'
        ) as is_action_req,
        (r.proposer_user_id = p_app_user_id) as is_my_sub,
        (
          v_cr_full_reviewer
          or (
            r.proposer_user_id is distinct from p_app_user_id
            and (
              public.direct_entry_change_request_audience(p_app_user_id, r.proposer_user_id, r.request_id) = 'REVIEWER'
              or r.decided_by_user_id = p_app_user_id
              or public.direct_entry_team_leader_request_team(p_app_user_id, r.request_id) is not null
            )
          )
          or (coalesce(item_agg.project_ids, array[]::text[]) && v_sa_pm_ids)
        ) as is_mon,
        (r.state = 'PENDING') as is_open_sub,
        '/direct-entry/change-requests?requestId=' || r.request_id::text as deep_link_path,
        case
          when r.state = 'PENDING'
               and r.proposer_user_id is distinct from p_app_user_id
               and public.direct_entry_change_request_audience(p_app_user_id, r.proposer_user_id, r.request_id) = 'REVIEWER'
            then '["APPROVE","REJECT"]'::jsonb
          else '[]'::jsonb
        end as quick_actions,
        r.version as version,
        r.created_at as created_at_ts,
        coalesce(r.decided_at, r.created_at) as updated_at_ts,
        pg_catalog.jsonb_build_object(
          'request_id', r.request_id,
          'item_count', coalesce(item_agg.item_count, 0),
          'entry_ids', coalesce(item_agg.entry_ids, '[]'::jsonb),
          'summary', item_agg.kind_summary
        ) as meta
      from public.direct_entry_change_requests r
      left join lateral (
        select pg_catalog.count(*)::integer as item_count,
               pg_catalog.min(e.project_id) as primary_project_id,
               pg_catalog.min(prj.display_name) as primary_project_name,
               pg_catalog.array_agg(distinct e.project_id) as project_ids,
               pg_catalog.jsonb_agg(i.entry_id order by i.entry_id) as entry_ids,
               pg_catalog.string_agg(
                 distinct case i.target_kind
                   when 'ENTRY_FIELD' then 'Thông tin người lao động'
                   when 'WORKER' then 'Thông tin người lao động'
                   when 'PAYMENT' then 'Thông tin ngân hàng'
                   when 'WORK_STATUS' then 'Trạng thái làm việc'
                   when 'DOCUMENT' then 'Tài liệu hồ sơ'
                   when 'ENTRY_VOID' then 'Đề nghị hủy hồ sơ trùng'
                   else 'Yêu cầu thay đổi'
                 end,
                 ' · '
                 order by case i.target_kind
                   when 'ENTRY_FIELD' then 'Thông tin người lao động'
                   when 'WORKER' then 'Thông tin người lao động'
                   when 'PAYMENT' then 'Thông tin ngân hàng'
                   when 'WORK_STATUS' then 'Trạng thái làm việc'
                   when 'DOCUMENT' then 'Tài liệu hồ sơ'
                   when 'ENTRY_VOID' then 'Đề nghị hủy hồ sơ trùng'
                   else 'Yêu cầu thay đổi'
                 end
               ) as kind_summary
          from public.direct_entry_change_request_items i
          join public.direct_entries e on e.entry_id = i.entry_id
          join public.direct_entry_projects prj on prj.project_id = e.project_id
         where i.request_id = r.request_id
      ) item_agg on true
      left join lateral public.approval__internal_user_summary(r.proposer_user_id) req
        on true
     where (
       p_project_id is null
       or p_project_id = any(coalesce(item_agg.project_ids, array[]::text[]))
     )
    )
    select b.item_uid, b.source_kind, b.source_id, b.title, b.subtitle,
           b.requester_name, b.requester_code, b.project_id, b.project_name,
           b.status_code, b.status_label, b.amount_vnd,
           b.is_action_req, b.is_action_req, b.is_my_sub, b.is_mon, b.is_open_sub,
           b.deep_link_path, b.quick_actions, b.version, b.created_at_ts, b.updated_at_ts, b.meta
      from base b
     where (b.is_action_req or b.is_my_sub or b.is_mon)
       and (
         v_search_like is null
         or pg_catalog.lower(b.title) like v_search_like escape '\'
         or pg_catalog.lower(coalesce(b.subtitle, '')) like v_search_like escape '\'
         or pg_catalog.lower(coalesce(b.requester_name, '')) like v_search_like escape '\'
         or pg_catalog.lower(coalesce(b.requester_code, '')) like v_search_like escape '\'
         or pg_catalog.lower(coalesce(b.project_id, '')) like v_search_like escape '\'
         or pg_catalog.lower(coalesce(b.project_name, '')) like v_search_like escape '\'
         or pg_catalog.lower(b.status_label) like v_search_like escape '\'
       );
  end if;

  -- 6. WORK_REPORT (no project_id)
  if (p_source_kind is null or p_source_kind = 'WORK_REPORT') and p_project_id is null then
    return query
    with base as (
      select
        'WORK_REPORT:' || o.obligation_id::text as item_uid,
        'WORK_REPORT'::text as source_kind,
        o.obligation_id::text as source_id,
        t.display_name || ' (' || o.period_key || ')' as title,
        coalesce(o.snapshot_team_display_name, tm.display_name, 'Báo cáo công việc') as subtitle,
        req.display_name as requester_name,
        req.employee_code as requester_code,
        null::text as project_id,
        null::text as project_name,
        s.state as status_code,
        case s.state
          when 'PENDING_REVIEW' then 'Chờ duyệt'
          when 'APPROVED' then 'Đã duyệt'
          when 'REJECTED' then 'Từ chối'
          when 'COMPLETED' then 'Đã hoàn thành'
          else s.state
        end as status_label,
        null::text as amount_vnd,
        (
          o.obligation_status = 'ACTIVE'
          and s.state = 'PENDING_REVIEW'
          and o.assignee_app_user_id is distinct from p_app_user_id
          and s.submitted_by_user_id is distinct from p_app_user_id
          and exists (
            select 1
              from public.work_report__internal_resolve_capability_authority(
                p_app_user_id, 'report_review', o.template_id, o.snapshot_team_id, v_now
              )
          )
        ) as is_action_req,
        (o.assignee_app_user_id = p_app_user_id) as is_my_sub,
        (
          v_wr_is_full_admin
          or s.reviewed_by_user_id = p_app_user_id
          or exists (
            select 1
              from public.work_report__internal_resolve_capability_authority(
                p_app_user_id, 'report_review', o.template_id, o.snapshot_team_id, v_now
              )
          )
          or exists (
            select 1
              from public.work_report__internal_resolve_capability_authority(
                p_app_user_id, 'report_view', o.template_id, o.snapshot_team_id, v_now
              )
          )
        ) as is_mon,
        (s.state = 'PENDING_REVIEW') as is_open_sub,
        case
          when o.assignee_app_user_id = p_app_user_id
               and not v_wr_is_full_admin
               and not exists (
                 select 1
                   from public.work_report__internal_resolve_capability_authority(
                     p_app_user_id, 'report_review', o.template_id, o.snapshot_team_id, v_now
                   )
               )
            then '/work-reports/my-reports?obligationId=' || o.obligation_id::text
          else '/work-reports/reviews?obligationId=' || o.obligation_id::text
        end as deep_link_path,
        case
          when o.obligation_status = 'ACTIVE'
               and s.state = 'PENDING_REVIEW'
               and o.assignee_app_user_id is distinct from p_app_user_id
               and s.submitted_by_user_id is distinct from p_app_user_id
               and exists (
                 select 1
                   from public.work_report__internal_resolve_capability_authority(
                     p_app_user_id, 'report_review', o.template_id, o.snapshot_team_id, v_now
                   )
               )
            then '["APPROVE","REJECT"]'::jsonb
          else '[]'::jsonb
        end as quick_actions,
        s.version as version,
        coalesce(s.first_submitted_at, s.created_at, o.created_at) as created_at_ts,
        coalesce(s.latest_submitted_at, s.updated_at, o.updated_at) as updated_at_ts,
        pg_catalog.jsonb_build_object(
          'obligation_id', o.obligation_id,
          'submission_id', s.submission_id,
          'template_id', o.template_id,
          'template_code', t.template_code,
          'period_key', o.period_key,
          'period_type', o.period_type,
          'is_late', s.is_late
        ) as meta
      from public.work_report_obligations o
      join public.work_report_submissions s
        on s.obligation_id = o.obligation_id
       and s.state in ('PENDING_REVIEW', 'APPROVED', 'REJECTED', 'COMPLETED')
      join public.work_report_templates t
        on t.template_id = o.template_id
      left join public.teams tm
        on tm.team_id = o.snapshot_team_id
      left join lateral public.approval__internal_user_summary(o.assignee_app_user_id) req
        on true
    )
    select b.item_uid, b.source_kind, b.source_id, b.title, b.subtitle,
           b.requester_name, b.requester_code, b.project_id, b.project_name,
           b.status_code, b.status_label, b.amount_vnd,
           b.is_action_req, b.is_action_req, b.is_my_sub, b.is_mon, b.is_open_sub,
           b.deep_link_path, b.quick_actions, b.version, b.created_at_ts, b.updated_at_ts, b.meta
      from base b
     where (b.is_action_req or b.is_my_sub or b.is_mon)
       and (
         v_search_like is null
         or pg_catalog.lower(b.title) like v_search_like escape '\'
         or pg_catalog.lower(coalesce(b.subtitle, '')) like v_search_like escape '\'
         or pg_catalog.lower(coalesce(b.requester_name, '')) like v_search_like escape '\'
         or pg_catalog.lower(coalesce(b.requester_code, '')) like v_search_like escape '\'
         or pg_catalog.lower(b.status_label) like v_search_like escape '\'
       );
  end if;
end;
$function$;

revoke all on function public.approval__internal_inbox_rows(uuid, uuid, text, text, text)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 2: Service RPCs (SECURITY DEFINER, service_role ONLY)
-- =============================================================================

create or replace function public.approval_hub_list_inbox_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_tab text default 'ACTION_REQUIRED',
  p_source_kind text default null,
  p_project_id text default null,
  p_search text default null,
  p_limit integer default 50,
  p_offset integer default 0
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_user public.direct_entry_app_users%rowtype;
  v_tab text := pg_catalog.upper(coalesce(nullif(pg_catalog.btrim(p_tab), ''), 'ACTION_REQUIRED'));
  v_source_kind text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_source_kind, ''))), '');
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_search text := nullif(pg_catalog.btrim(coalesce(p_search, '')), '');
  v_limit integer := coalesce(p_limit, 50);
  v_offset integer := coalesce(p_offset, 0);
  v_total_count integer := 0;
  v_items jsonb := '[]'::jsonb;
begin
  v_user := public.approval__internal_assert_internal_actor(p_auth_subject, p_app_user_id);

  if v_tab not in ('ACTION_REQUIRED', 'MY_SUBMITTED', 'MONITORING') then
    raise exception 'APPROVAL_INVALID_QUERY' using errcode = '22023';
  end if;

  if v_source_kind is not null and v_source_kind not in (
    'SALARY_ADVANCE',
    'LEAVE_REQUEST',
    'ATTENDANCE_EXPLANATION',
    'CRM_DISPUTE',
    'CHANGE_REQUEST',
    'WORK_REPORT'
  ) then
    raise exception 'APPROVAL_INVALID_QUERY' using errcode = '22023';
  end if;

  if v_project_id is not null and v_project_id !~ '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$' then
    raise exception 'APPROVAL_INVALID_QUERY' using errcode = '22023';
  end if;

  if v_search is not null and (
    pg_catalog.char_length(v_search) > 200
    or v_search ~ '[\x00-\x1F\x7F]'
  ) then
    raise exception 'APPROVAL_INVALID_QUERY' using errcode = '22023';
  end if;

  if v_limit < 1 or v_limit > 100 or v_offset < 0 or v_offset > 100000 then
    raise exception 'APPROVAL_INVALID_QUERY' using errcode = '22023';
  end if;

  with tab_rows as (
    select r.*
      from public.approval__internal_inbox_rows(
             v_user.auth_subject,
             v_user.app_user_id,
             v_source_kind,
             v_project_id,
             v_search
           ) r
     where (
       (v_tab = 'ACTION_REQUIRED' and r.in_action_required)
       or (v_tab = 'MY_SUBMITTED' and r.in_my_submitted)
       or (v_tab = 'MONITORING' and r.in_monitoring)
     )
  ),
  paged as (
    select t.*
      from tab_rows t
     order by t.action_required desc,
              t.updated_at_ts desc,
              t.created_at_ts desc,
              t.item_uid desc
     limit v_limit
    offset v_offset
  )
  select
    (select pg_catalog.count(*)::integer from tab_rows),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'item_uid', p.item_uid,
          'source_kind', p.source_kind,
          'source_id', p.source_id,
          'title', p.title,
          'subtitle', p.subtitle,
          'requester_name', p.requester_name,
          'requester_code', p.requester_code,
          'project_id', p.project_id,
          'project_name', p.project_name,
          'status_code', p.status_code,
          'status_label', p.status_label,
          'amount_vnd', p.amount_vnd,
          'action_required', p.action_required,
          'deep_link_path', p.deep_link_path,
          'quick_actions', p.quick_actions,
          'version', p.version,
          'created_at', public.project_hub__internal_iso_utc(p.created_at_ts),
          'updated_at', public.project_hub__internal_iso_utc(p.updated_at_ts),
          'meta', p.meta
        )
        order by p.action_required desc,
                 p.updated_at_ts desc,
                 p.created_at_ts desc,
                 p.item_uid desc
      )
      from paged p
    ), '[]'::jsonb)
  into v_total_count, v_items;

  v_total_count := coalesce(v_total_count, 0);

  return pg_catalog.jsonb_build_object(
    'total_count', v_total_count,
    'limit', v_limit,
    'offset', v_offset,
    'has_more', (v_offset + pg_catalog.jsonb_array_length(v_items)) < v_total_count,
    'items', v_items
  );
end;
$function$;

revoke all on function public.approval_hub_list_inbox_v1(text, uuid, text, text, text, text, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.approval_hub_list_inbox_v1(text, uuid, text, text, text, text, integer, integer)
  to service_role;

create or replace function public.approval_hub_get_counts_v1(
  p_auth_subject text,
  p_app_user_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_user public.direct_entry_app_users%rowtype;
  v_action_required_total integer := 0;
  v_my_submitted_open integer := 0;
  v_monitoring_total integer := 0;
  v_sa_count integer := 0;
  v_lv_count integer := 0;
  v_ae_count integer := 0;
  v_crm_count integer := 0;
  v_cr_count integer := 0;
  v_wr_count integer := 0;
begin
  v_user := public.approval__internal_assert_internal_actor(p_auth_subject, p_app_user_id);

  select
    pg_catalog.count(*) filter (where r.in_action_required)::integer,
    pg_catalog.count(*) filter (where r.in_my_submitted and r.is_open_submitted)::integer,
    pg_catalog.count(*) filter (where r.in_monitoring)::integer,
    pg_catalog.count(*) filter (where r.in_action_required and r.source_kind = 'SALARY_ADVANCE')::integer,
    pg_catalog.count(*) filter (where r.in_action_required and r.source_kind = 'LEAVE_REQUEST')::integer,
    pg_catalog.count(*) filter (where r.in_action_required and r.source_kind = 'ATTENDANCE_EXPLANATION')::integer,
    pg_catalog.count(*) filter (where r.in_action_required and r.source_kind = 'CRM_DISPUTE')::integer,
    pg_catalog.count(*) filter (where r.in_action_required and r.source_kind = 'CHANGE_REQUEST')::integer,
    pg_catalog.count(*) filter (where r.in_action_required and r.source_kind = 'WORK_REPORT')::integer
  into
    v_action_required_total,
    v_my_submitted_open,
    v_monitoring_total,
    v_sa_count,
    v_lv_count,
    v_ae_count,
    v_crm_count,
    v_cr_count,
    v_wr_count
  from public.approval__internal_inbox_rows(
    v_user.auth_subject,
    v_user.app_user_id,
    null,
    null,
    null
  ) r;

  return pg_catalog.jsonb_build_object(
    'action_required_total', coalesce(v_action_required_total, 0),
    'my_submitted_open', coalesce(v_my_submitted_open, 0),
    'monitoring_total', coalesce(v_monitoring_total, 0),
    'by_source', pg_catalog.jsonb_build_object(
      'SALARY_ADVANCE', coalesce(v_sa_count, 0),
      'LEAVE_REQUEST', coalesce(v_lv_count, 0),
      'ATTENDANCE_EXPLANATION', coalesce(v_ae_count, 0),
      'CRM_DISPUTE', coalesce(v_crm_count, 0),
      'CHANGE_REQUEST', coalesce(v_cr_count, 0),
      'WORK_REPORT', coalesce(v_wr_count, 0)
    )
  );
end;
$function$;

revoke all on function public.approval_hub_get_counts_v1(text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.approval_hub_get_counts_v1(text, uuid)
  to service_role;

-- =============================================================================
-- SECTION 3: Owner Alignment & Fail-Closed Postcheck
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
    'public.approval__internal_assert_internal_actor(text, uuid)',
    'public.approval__internal_user_summary(uuid)',
    'public.approval__internal_inbox_rows(uuid, uuid, text, text, text)',
    'public.approval_hub_list_inbox_v1(text, uuid, text, text, text, text, integer, integer)',
    'public.approval_hub_get_counts_v1(text, uuid)'
  ];
begin
  select c.relowner, r.rolname, (r.rolsuper or r.rolbypassrls)
    into v_base_owner_oid, v_base_owner, v_base_owner_bypassrls
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entries'::pg_catalog.regclass;

  if v_base_owner is null or v_base_owner_oid is null or not coalesce(v_base_owner_bypassrls, false) then
    raise exception 'Migration 20261215140000 owner_align failed: base owner missing or lacks BYPASSRLS'
      using errcode = '55000';
  end if;

  v_can_set_owner := pg_catalog.pg_has_role(current_user, v_base_owner_oid, 'SET');
  if not v_can_set_owner then
    return;
  end if;

  foreach v_sig in array v_all_sigs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Migration 20261215140000 owner_align failed: missing function %', v_sig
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
  v_bad_proc text;
  v_service_rpcs text[] := array[
    'public.approval_hub_list_inbox_v1(text, uuid, text, text, text, text, integer, integer)',
    'public.approval_hub_get_counts_v1(text, uuid)'
  ];
  v_internal_fns text[] := array[
    'public.approval__internal_assert_internal_actor(text, uuid)',
    'public.approval__internal_user_summary(uuid)',
    'public.approval__internal_inbox_rows(uuid, uuid, text, text, text)'
  ];
begin
  select sig
    into v_bad_proc
    from unnest(v_service_rpcs) as t(sig)
    left join pg_catalog.pg_proc p on p.oid = pg_catalog.to_regprocedure(t.sig)
    left join pg_catalog.pg_roles r on r.oid = p.proowner
   where p.oid is null
      or not p.prosecdef
      or not (r.rolsuper or r.rolbypassrls)
      or not ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[])))
      or pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE')
      or pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
      or pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
      or not pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE')
      or exists (
        select 1
          from pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
         where a.grantee = 0 and a.privilege_type = 'EXECUTE'
      )
   limit 1;

  if v_bad_proc is not null then
    raise exception 'Migration #351 postcheck failed: service RPC ACL/owner/search_path drift on %', v_bad_proc
      using errcode = '55000';
  end if;

  select sig
    into v_bad_proc
    from unnest(v_internal_fns) as t(sig)
    left join pg_catalog.pg_proc p on p.oid = pg_catalog.to_regprocedure(t.sig)
   where p.oid is null
      or not p.prosecdef
      or not ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[])))
      or pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE')
      or pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
      or pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
      or pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE')
      or exists (
        select 1
          from pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
         where a.grantee = 0 and a.privilege_type = 'EXECUTE'
      )
   limit 1;

  if v_bad_proc is not null then
    raise exception 'Migration #351 postcheck failed: internal helper ACL drift on %', v_bad_proc
      using errcode = '55000';
  end if;
end
$postcheck$;

commit;

-- =============================================================================
-- Hotfix: Approval Hub Inbox Performance Optimization
--
-- Eliminates N+1 per-row PL/pgSQL authority fanout, redundant subtransactions,
-- and pre-filter lateral aggregations inside:
--   1. public.approval__internal_inbox_rows(uuid, uuid, text, text, text)
--   2. public.approval__internal_dynamic_inbox_rows(uuid, uuid, text, text, text)
--
-- Preserves 100% business semantics, output schema, SECURITY DEFINER,
-- search_path = pg_catalog, public, owner alignment, and 0 EXECUTE grants.
-- =============================================================================

begin;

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
  v_has_pm_projects boolean := false;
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
  v_cr_has_priv_edit_all boolean := false;
  v_cr_tl_team_id uuid := null;
  v_cr_actor_auth_subject uuid := null;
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
  v_has_pm_projects := (pg_catalog.cardinality(v_sa_pm_ids) > 0);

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
    with scoped as (
      select
        r.request_id,
        r.project_id,
        r.worker_entry_id,
        r.created_by_user_id,
        r.request_state,
        r.evidence_review_state,
        r.requested_amount_vnd,
        r.initial_content,
        r.version,
        r.created_at,
        r.updated_at,
        r.last_activity_at,
        e.employee_code,
        e.worker_details,
        prj.display_name as prj_display_name,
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
        case
          when r.created_by_user_id is distinct from p_app_user_id
               and r.project_id = any(v_sa_acct_ids)
               and r.request_state in ('OPEN', 'NEEDS_INFO')
            then '["APPROVE","REJECT"]'::jsonb
          else '[]'::jsonb
        end as quick_actions
      from public.salary_advance_requests r
      join public.direct_entries e
        on e.entry_id = r.worker_entry_id
      join public.direct_entry_projects prj
        on prj.project_id = r.project_id
     where (p_project_id is null or r.project_id = p_project_id)
    ),
    visible as materialized (
      select s.*,
             public.salary_advance__internal_worker_display_name(s.worker_details) as worker_name
        from scoped s
       where (s.is_action_req or s.is_my_sub or s.is_mon)
    ),
    user_map as materialized (
      select du.app_user_id,
             req.display_name,
             req.employee_code
        from (
          select distinct v.created_by_user_id as app_user_id
            from visible v
           where v.created_by_user_id is not null
        ) du
        left join lateral public.approval__internal_user_summary(du.app_user_id) req
          on true
    ),
    projected as (
      select
        'SALARY_ADVANCE:' || v.request_id::text as item_uid,
        'SALARY_ADVANCE'::text as source_kind,
        v.request_id::text as source_id,
        'Ứng lương CN: ' || coalesce(
          nullif(pg_catalog.btrim(v.worker_name), ''),
          v.employee_code
        ) as title,
        coalesce(v.prj_display_name, v.project_id) || ' · ' || v.employee_code as subtitle,
        req.display_name as requester_name,
        req.employee_code as requester_code,
        v.project_id as project_id,
        coalesce(v.prj_display_name, v.project_id) as project_name,
        v.request_state as status_code,
        case
          when v.request_state = 'OPEN' then 'Chờ duyệt'
          when v.request_state = 'NEEDS_INFO' then 'Cần bổ sung'
          when v.request_state = 'APPROVED' and v.evidence_review_state = 'PENDING_REVIEW' then 'Chờ duyệt chứng từ'
          when v.request_state = 'APPROVED' then 'Đã duyệt'
          when v.request_state = 'REJECTED' then 'Từ chối'
          when v.request_state = 'WITHDRAWN' then 'Đã rút'
          when v.request_state = 'HANDLED_EXTERNALLY' then 'Xử lý ngoài hệ thống'
          else v.request_state
        end as status_label,
        v.requested_amount_vnd::text as amount_vnd,
        v.is_action_req,
        v.is_my_sub,
        v.is_mon,
        v.is_open_sub,
        '/salary-advances?requestId=' || v.request_id::text as deep_link_path,
        v.quick_actions,
        v.version as version,
        v.created_at as created_at_ts,
        coalesce(v.last_activity_at, v.updated_at, v.created_at) as updated_at_ts,
        pg_catalog.jsonb_build_object(
          'request_id', v.request_id,
          'worker_entry_id', v.worker_entry_id,
          'employee_code', v.employee_code,
          'worker_name', v.worker_name,
          'evidence_review_state', v.evidence_review_state,
          'initial_content', pg_catalog.left(v.initial_content, 300)
        ) as meta
      from visible v
      left join user_map req
        on req.app_user_id = v.created_by_user_id
    )
    select b.item_uid, b.source_kind, b.source_id, b.title, b.subtitle,
           b.requester_name, b.requester_code, b.project_id, b.project_name,
           b.status_code, b.status_label, b.amount_vnd,
           b.is_action_req, b.is_action_req, b.is_my_sub, b.is_mon, b.is_open_sub,
           b.deep_link_path, b.quick_actions, b.version, b.created_at_ts, b.updated_at_ts, b.meta
      from projected b
     where (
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
    with with_dec as materialized (
      select
        r.request_id,
        r.app_user_id,
        r.decided_by_app_user_id,
        r.status,
        r.requested_units,
        r.pay_treatment,
        r.route_kind,
        r.routed_team_name,
        r.routed_department_name,
        r.unit_kind_snapshot,
        r.reason,
        r.row_version,
        r.submitted_at,
        r.updated_at,
        case
          when r.app_user_id = p_app_user_id then false
          when v_lv_is_admin_or_bod then (p_app_user_id is not null and r.request_id is not null)
          when r.primary_approver_app_user_id is distinct from p_app_user_id then false
          when (r.status = 'PENDING' and v_lv_can_approve)
               or not (v_lv_is_hr_viewer or coalesce(r.decided_by_app_user_id = p_app_user_id, false))
            then public.leave_management__internal_can_actor_decide_request(p_app_user_id, r, v_today)
          else false
        end as can_decide
      from public.leave_requests r
    ),
    scoped as (
      select
        d.*,
        (
          d.status = 'PENDING'
          and v_lv_can_approve
          and d.can_decide
        ) as is_action_req,
        (d.app_user_id = p_app_user_id) as is_my_sub,
        (
          v_lv_is_admin_or_bod
          or v_lv_is_hr_viewer
          or d.can_decide
          or d.decided_by_app_user_id = p_app_user_id
        ) as is_mon,
        (d.status = 'PENDING') as is_open_sub
      from with_dec d
    ),
    visible as materialized (
      select s.*
        from scoped s
       where (s.is_action_req or s.is_my_sub or s.is_mon)
    ),
    user_map as materialized (
      select du.app_user_id,
             req.display_name,
             req.employee_code
        from (
          select distinct v.app_user_id
            from visible v
           where v.app_user_id is not null
        ) du
        left join lateral public.approval__internal_user_summary(du.app_user_id) req
          on true
    ),
    projected as (
      select
        'LEAVE_REQUEST:' || v.request_id::text as item_uid,
        'LEAVE_REQUEST'::text as source_kind,
        v.request_id::text as source_id,
        'Đơn xin nghỉ phép (' || pg_catalog.rtrim(pg_catalog.rtrim(pg_catalog.to_char(v.requested_units::numeric / 2.0, 'FM990.0'), '0'), '.') || ' ngày)' as title,
        coalesce(nullif(pg_catalog.btrim(v.routed_team_name), ''), nullif(pg_catalog.btrim(v.routed_department_name), ''), v.unit_kind_snapshot)
          || ' · ' || pg_catalog.left(v.reason, 120) as subtitle,
        req.display_name as requester_name,
        req.employee_code as requester_code,
        null::text as project_id,
        null::text as project_name,
        v.status as status_code,
        case v.status
          when 'PENDING' then 'Chờ duyệt'
          when 'APPROVED' then 'Đã duyệt'
          when 'REJECTED' then 'Từ chối'
          when 'WITHDRAWN' then 'Đã rút'
          when 'CANCELLED' then 'Đã hủy'
          else v.status
        end as status_label,
        null::text as amount_vnd,
        v.is_action_req,
        v.is_my_sub,
        v.is_mon,
        v.is_open_sub,
        '/leave?requestId=' || v.request_id::text as deep_link_path,
        case
          when v.is_action_req then '["APPROVE","REJECT"]'::jsonb
          else '[]'::jsonb
        end as quick_actions,
        v.row_version as version,
        v.submitted_at as created_at_ts,
        coalesce(v.updated_at, v.submitted_at) as updated_at_ts,
        pg_catalog.jsonb_build_object(
          'request_id', v.request_id,
          'requested_units', v.requested_units,
          'pay_treatment', v.pay_treatment,
          'route_kind', v.route_kind,
          'routed_team_name', v.routed_team_name,
          'routed_department_name', v.routed_department_name,
          'reason', pg_catalog.left(v.reason, 300)
        ) as meta
      from visible v
      left join user_map req
        on req.app_user_id = v.app_user_id
    )
    select b.item_uid, b.source_kind, b.source_id, b.title, b.subtitle,
           b.requester_name, b.requester_code, b.project_id, b.project_name,
           b.status_code, b.status_label, b.amount_vnd,
           b.is_action_req, b.is_action_req, b.is_my_sub, b.is_mon, b.is_open_sub,
           b.deep_link_path, b.quick_actions, b.version, b.created_at_ts, b.updated_at_ts, b.meta
      from projected b
     where (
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
    with with_dec as materialized (
      select
        ae.explanation_id,
        ae.app_user_id,
        ae.decided_by_app_user_id,
        ae.business_date,
        ae.slot_code,
        ae.slot_label,
        ae.session_code,
        ae.original_slot_status,
        ae.route_kind,
        ae.routed_team_name,
        ae.routed_department_name,
        ae.reason,
        ae.status,
        ae.row_version,
        ae.submitted_at,
        ae.updated_at,
        case
          when ae.app_user_id = p_app_user_id then false
          when v_lv_is_admin_or_bod then (p_app_user_id is not null and ae.explanation_id is not null)
          when ae.primary_approver_app_user_id is distinct from p_app_user_id then false
          when (ae.status = 'PENDING' and v_lv_can_approve)
               or not (v_lv_is_hr_viewer or coalesce(ae.decided_by_app_user_id = p_app_user_id, false))
            then public.attendance_explanation__internal_can_actor_decide(p_app_user_id, ae, v_today)
          else false
        end as can_decide
      from public.attendance_explanations ae
    ),
    scoped as (
      select
        d.*,
        (
          d.status = 'PENDING'
          and v_lv_can_approve
          and d.can_decide
        ) as is_action_req,
        (d.app_user_id = p_app_user_id) as is_my_sub,
        (
          v_lv_is_admin_or_bod
          or v_lv_is_hr_viewer
          or d.can_decide
          or d.decided_by_app_user_id = p_app_user_id
        ) as is_mon,
        (d.status = 'PENDING') as is_open_sub
      from with_dec d
    ),
    visible as materialized (
      select s.*
        from scoped s
       where (s.is_action_req or s.is_my_sub or s.is_mon)
    ),
    user_map as materialized (
      select du.app_user_id,
             req.display_name,
             req.employee_code
        from (
          select distinct v.app_user_id
            from visible v
           where v.app_user_id is not null
        ) du
        left join lateral public.approval__internal_user_summary(du.app_user_id) req
          on true
    ),
    projected as (
      select
        'ATTENDANCE_EXPLANATION:' || v.explanation_id::text as item_uid,
        'ATTENDANCE_EXPLANATION'::text as source_kind,
        v.explanation_id::text as source_id,
        'Giải trình chấm công: ' || v.slot_label as title,
        pg_catalog.to_char(v.business_date, 'DD/MM/YYYY')
          || coalesce(' · ' || coalesce(nullif(pg_catalog.btrim(v.routed_team_name), ''), nullif(pg_catalog.btrim(v.routed_department_name), '')), '')
          || ' · ' || pg_catalog.left(v.reason, 100) as subtitle,
        req.display_name as requester_name,
        req.employee_code as requester_code,
        null::text as project_id,
        null::text as project_name,
        v.status as status_code,
        case v.status
          when 'PENDING' then 'Chờ duyệt'
          when 'APPROVED' then 'Đã duyệt'
          when 'REJECTED' then 'Từ chối'
          else v.status
        end as status_label,
        null::text as amount_vnd,
        v.is_action_req,
        v.is_my_sub,
        v.is_mon,
        v.is_open_sub,
        '/attendance/workers?explanationId=' || v.explanation_id::text as deep_link_path,
        case
          when v.is_action_req then '["APPROVE","REJECT"]'::jsonb
          else '[]'::jsonb
        end as quick_actions,
        v.row_version as version,
        v.submitted_at as created_at_ts,
        coalesce(v.updated_at, v.submitted_at) as updated_at_ts,
        pg_catalog.jsonb_build_object(
          'explanation_id', v.explanation_id,
          'business_date', v.business_date::text,
          'slot_code', v.slot_code,
          'slot_label', v.slot_label,
          'session_code', v.session_code,
          'original_slot_status', v.original_slot_status,
          'route_kind', v.route_kind,
          'reason', pg_catalog.left(v.reason, 300)
        ) as meta
      from visible v
      left join user_map req
        on req.app_user_id = v.app_user_id
    )
    select b.item_uid, b.source_kind, b.source_id, b.title, b.subtitle,
           b.requester_name, b.requester_code, b.project_id, b.project_name,
           b.status_code, b.status_label, b.amount_vnd,
           b.is_action_req, b.is_action_req, b.is_my_sub, b.is_mon, b.is_open_sub,
           b.deep_link_path, b.quick_actions, b.version, b.created_at_ts, b.updated_at_ts, b.meta
      from projected b
     where (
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
    with scoped as (
      select
        d.dispute_id,
        d.entry_id,
        d.claimant_app_user_id,
        d.status,
        d.qlda_response_status,
        d.reason,
        d.version,
        d.created_at,
        d.updated_at,
        e.project_id,
        e.employee_code,
        e.worker_id,
        e.worker_details,
        e.created_by_user_id as entry_created_by_user_id,
        e.voided_at,
        e.deleted_at,
        prj.display_name as prj_display_name,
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
        (d.status = 'OPEN') as is_open_sub
      from public.crm_attribution_disputes d
      join public.direct_entries e
        on e.entry_id = d.entry_id
      join public.direct_entry_projects prj
        on prj.project_id = e.project_id
      left join public.crm_conversions cv
        on cv.conversion_id = d.conversion_id
     where (p_project_id is null or e.project_id = p_project_id)
    ),
    visible as materialized (
      select s.*
        from scoped s
       where (s.is_action_req or s.is_my_sub or s.is_mon)
    ),
    user_map as materialized (
      select du.app_user_id,
             req.display_name,
             req.employee_code
        from (
          select distinct v.claimant_app_user_id as app_user_id
            from visible v
           where v.claimant_app_user_id is not null
        ) du
        left join lateral public.approval__internal_user_summary(du.app_user_id) req
          on true
    ),
    projected as (
      select
        'CRM_DISPUTE:' || v.dispute_id::text as item_uid,
        'CRM_DISPUTE'::text as source_kind,
        v.dispute_id::text as source_id,
        'Khiếu nại ghi nhận NLĐ: ' || coalesce(
          nullif(pg_catalog.btrim(wp.display_name), ''),
          nullif(pg_catalog.btrim(v.worker_details->>'display_name'), ''),
          v.employee_code
        ) as title,
        coalesce(v.prj_display_name, v.project_id) || ' · ' || v.employee_code as subtitle,
        req.display_name as requester_name,
        req.employee_code as requester_code,
        v.project_id as project_id,
        coalesce(v.prj_display_name, v.project_id) as project_name,
        v.status as status_code,
        case v.status
          when 'OPEN' then
            case v.qlda_response_status
              when 'PENDING' then 'Chờ QLDA phản hồi'
              when 'DECLINED' then 'QLDA từ chối · Chờ phân xử'
              else 'Đang xử lý'
            end
          when 'APPROVED_FOR_CLAIMANT' then 'Chấp nhận khiếu nại'
          when 'REJECTED' then 'Từ chối khiếu nại'
          when 'CANCELLED' then 'Đã hủy'
          else v.status
        end as status_label,
        null::text as amount_vnd,
        v.is_action_req,
        v.is_my_sub,
        v.is_mon,
        v.is_open_sub,
        case
          when not v_crm_can_resolve and not v_crm_can_operate
            then '/direct-entry/workers?tab=crm-handoff'
          else '/crm/management?disputeId=' || v.dispute_id::text
        end as deep_link_path,
        case
          when v.status = 'OPEN'
               and v.claimant_app_user_id is distinct from p_app_user_id
               and v_crm_can_resolve
            then '["APPROVE","REJECT"]'::jsonb
          when v.status = 'OPEN'
               and v.claimant_app_user_id is distinct from p_app_user_id
               and not v_crm_is_bod_viewer_only
               and v.qlda_response_status = 'PENDING'
               and v.voided_at is null
               and v.deleted_at is null
               and (v.entry_created_by_user_id = p_app_user_id or v.project_id = any(v_sa_pm_ids))
            then '["QLDA_HANDLED","QLDA_DECLINED"]'::jsonb
          else '[]'::jsonb
        end as quick_actions,
        v.version as version,
        v.created_at as created_at_ts,
        coalesce(v.updated_at, v.created_at) as updated_at_ts,
        pg_catalog.jsonb_build_object(
          'dispute_id', v.dispute_id,
          'entry_id', v.entry_id,
          'employee_code', v.employee_code,
          'worker_code', wp.worker_code,
          'qlda_response_status', v.qlda_response_status,
          'reason', pg_catalog.left(v.reason, 300)
        ) as meta
      from visible v
      left join public.worker_profiles wp
        on wp.worker_id = (
          case
            when v.worker_id is not null then public.crm__internal_resolve_root_worker_id(v.worker_id)
            else null
          end
        )
      left join user_map req
        on req.app_user_id = v.claimant_app_user_id
    )
    select b.item_uid, b.source_kind, b.source_id, b.title, b.subtitle,
           b.requester_name, b.requester_code, b.project_id, b.project_name,
           b.status_code, b.status_label, b.amount_vnd,
           b.is_action_req, b.is_action_req, b.is_my_sub, b.is_mon, b.is_open_sub,
           b.deep_link_path, b.quick_actions, b.version, b.created_at_ts, b.updated_at_ts, b.meta
      from projected b
     where (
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
    v_cr_has_priv_edit_all := public.direct_entry_authz__internal_has_paired_capability(
      p_app_user_id, 'entry_privileged_edit', 'ALL', null
    );
    v_cr_tl_team_id := null;
    if not v_cr_full_reviewer
       and exists (
         select 1
           from public.direct_entry_team_leader_assignments tla
          where tla.leader_app_user_id = p_app_user_id
       ) then
      select u.auth_subject
        into v_cr_actor_auth_subject
        from public.direct_entry_app_users u
       where u.app_user_id = p_app_user_id
         and u.enabled
         and u.auth_subject is not null;
      if v_cr_actor_auth_subject is not null then
        begin
          v_cr_tl_team_id := public.direct_entry_assert_team_leader_current_team(
            v_cr_actor_auth_subject, p_app_user_id, null
          );
        exception when insufficient_privilege then
          v_cr_tl_team_id := null;
        end;
      end if;
    end if;

    return query
    with with_rev as materialized (
      select
        r.request_id,
        r.proposer_user_id,
        r.decided_by_user_id,
        r.state,
        r.version,
        r.created_at,
        r.decided_at,
        case
          when r.proposer_user_id is not distinct from p_app_user_id then false
          when r.state is distinct from 'PENDING'
               and (v_cr_full_reviewer or coalesce(r.decided_by_user_id = p_app_user_id, false))
            then false
          when v_cr_full_reviewer
               or (
                 v_cr_has_priv_edit_all
                 and exists (
                   select 1
                     from public.direct_entry_change_request_items i
                    where i.request_id = r.request_id
                      and i.target_kind = 'ENTRY_VOID'
                 )
               )
               or (
                 v_cr_tl_team_id is not null
                 and exists (
                   select 1
                     from public.direct_entry_change_request_items i
                     join public.direct_entries e on e.entry_id = i.entry_id
                    where i.request_id = r.request_id
                      and e.team_id = v_cr_tl_team_id
                 )
               )
            then (public.direct_entry_change_request_audience(p_app_user_id, r.proposer_user_id, r.request_id) = 'REVIEWER')
          else false
        end as is_reviewer
      from public.direct_entry_change_requests r
     where (
       p_project_id is null
       or exists (
         select 1
           from public.direct_entry_change_request_items i
           join public.direct_entries e on e.entry_id = i.entry_id
           join public.direct_entry_projects prj on prj.project_id = e.project_id
          where i.request_id = r.request_id
            and e.project_id = p_project_id
       )
     )
    ),
    scoped as (
      select
        d.request_id,
        d.proposer_user_id,
        d.state,
        d.version,
        d.created_at,
        d.decided_at,
        (
          d.state = 'PENDING'
          and d.proposer_user_id is distinct from p_app_user_id
          and d.is_reviewer
        ) as is_action_req,
        (d.proposer_user_id = p_app_user_id) as is_my_sub,
        (
          v_cr_full_reviewer
          or (
            d.proposer_user_id is distinct from p_app_user_id
            and (
              d.is_reviewer
              or d.decided_by_user_id = p_app_user_id
              or (
                not v_cr_full_reviewer
                and not d.is_reviewer
                and not coalesce(d.decided_by_user_id = p_app_user_id, false)
                and v_cr_tl_team_id is not null
                and exists (
                  select 1
                    from public.direct_entry_change_request_items i
                    join public.direct_entries e on e.entry_id = i.entry_id
                   where i.request_id = d.request_id
                     and e.team_id = v_cr_tl_team_id
                )
                and public.direct_entry_team_leader_request_team(p_app_user_id, d.request_id) is not null
              )
            )
          )
          or (
            v_has_pm_projects
            and exists (
              select 1
                from public.direct_entry_change_request_items i
                join public.direct_entries e on e.entry_id = i.entry_id
                join public.direct_entry_projects prj on prj.project_id = e.project_id
               where i.request_id = d.request_id
                 and e.project_id = any(v_sa_pm_ids)
            )
          )
        ) as is_mon,
        (d.status_open) as is_open_sub
      from (
        select wr.*, (wr.state = 'PENDING') as status_open
          from with_rev wr
      ) d
    ),
    visible as materialized (
      select s.*
        from scoped s
       where (s.is_action_req or s.is_my_sub or s.is_mon)
    ),
    user_map as materialized (
      select du.app_user_id,
             req.display_name,
             req.employee_code
        from (
          select distinct v.proposer_user_id as app_user_id
            from visible v
           where v.proposer_user_id is not null
        ) du
        left join lateral public.approval__internal_user_summary(du.app_user_id) req
          on true
    ),
    projected as (
      select
        'CHANGE_REQUEST:' || v.request_id::text as item_uid,
        'CHANGE_REQUEST'::text as source_kind,
        v.request_id::text as source_id,
        coalesce(nullif(item_agg.kind_summary, ''), 'Yêu cầu thay đổi hồ sơ') as title,
        coalesce(item_agg.primary_project_name, 'Dự án') || ' · ' || coalesce(item_agg.item_count, 0)::text || ' mục' as subtitle,
        req.display_name as requester_name,
        req.employee_code as requester_code,
        item_agg.primary_project_id as project_id,
        item_agg.primary_project_name as project_name,
        v.state as status_code,
        case v.state
          when 'PENDING' then 'Chờ duyệt'
          when 'APPROVED' then 'Đã duyệt'
          when 'REJECTED' then 'Từ chối'
          when 'WITHDRAWN' then 'Đã rút'
          else v.state
        end as status_label,
        null::text as amount_vnd,
        v.is_action_req,
        v.is_my_sub,
        v.is_mon,
        v.is_open_sub,
        '/direct-entry/change-requests?requestId=' || v.request_id::text as deep_link_path,
        case
          when v.is_action_req then '["APPROVE","REJECT"]'::jsonb
          else '[]'::jsonb
        end as quick_actions,
        v.version as version,
        v.created_at as created_at_ts,
        coalesce(v.decided_at, v.created_at) as updated_at_ts,
        pg_catalog.jsonb_build_object(
          'request_id', v.request_id,
          'item_count', coalesce(item_agg.item_count, 0),
          'entry_ids', coalesce(item_agg.entry_ids, '[]'::jsonb),
          'summary', item_agg.kind_summary
        ) as meta
      from visible v
      left join lateral (
        select pg_catalog.count(*)::integer as item_count,
               pg_catalog.min(e.project_id) as primary_project_id,
               pg_catalog.min(prj.display_name) as primary_project_name,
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
         where i.request_id = v.request_id
      ) item_agg on true
      left join user_map req
        on req.app_user_id = v.proposer_user_id
    )
    select b.item_uid, b.source_kind, b.source_id, b.title, b.subtitle,
           b.requester_name, b.requester_code, b.project_id, b.project_name,
           b.status_code, b.status_label, b.amount_vnd,
           b.is_action_req, b.is_action_req, b.is_my_sub, b.is_mon, b.is_open_sub,
           b.deep_link_path, b.quick_actions, b.version, b.created_at_ts, b.updated_at_ts, b.meta
      from projected b
     where (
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
    with distinct_wr_scopes as materialized (
      select distinct
        o.template_id,
        o.snapshot_team_id
      from public.work_report_obligations o
      join public.work_report_submissions s
        on s.obligation_id = o.obligation_id
       and s.state in ('PENDING_REVIEW', 'APPROVED', 'REJECTED', 'COMPLETED')
    ),
    wr_review_perms as materialized (
      select
        d.template_id,
        d.snapshot_team_id,
        exists (
          select 1
            from public.work_report__internal_resolve_capability_authority(
              p_app_user_id, 'report_review', d.template_id, d.snapshot_team_id, v_now
            )
        ) as can_review
      from distinct_wr_scopes d
    ),
    wr_scope_perms as materialized (
      select
        r.template_id,
        r.snapshot_team_id,
        r.can_review,
        (
          case
            when v_wr_is_full_admin or r.can_review then true
            else exists (
              select 1
                from public.work_report__internal_resolve_capability_authority(
                  p_app_user_id, 'report_view', r.template_id, r.snapshot_team_id, v_now
                )
            )
          end
        ) as can_view
      from wr_review_perms r
    ),
    scoped as (
      select
        o.obligation_id,
        o.template_id,
        o.assignee_app_user_id,
        o.snapshot_team_id,
        o.snapshot_team_display_name,
        o.period_key,
        o.period_type,
        o.created_at as o_created_at,
        o.updated_at as o_updated_at,
        s.submission_id,
        s.state,
        s.version,
        s.first_submitted_at,
        s.latest_submitted_at,
        s.created_at as s_created_at,
        s.updated_at as s_updated_at,
        s.is_late,
        t.template_code,
        t.display_name as template_display_name,
        p.can_review,
        (
          o.obligation_status = 'ACTIVE'
          and s.state = 'PENDING_REVIEW'
          and o.assignee_app_user_id is distinct from p_app_user_id
          and s.submitted_by_user_id is distinct from p_app_user_id
          and p.can_review
        ) as is_action_req,
        (o.assignee_app_user_id = p_app_user_id) as is_my_sub,
        (
          v_wr_is_full_admin
          or s.reviewed_by_user_id = p_app_user_id
          or p.can_review
          or p.can_view
        ) as is_mon,
        (s.state = 'PENDING_REVIEW') as is_open_sub
      from public.work_report_obligations o
      join public.work_report_submissions s
        on s.obligation_id = o.obligation_id
       and s.state in ('PENDING_REVIEW', 'APPROVED', 'REJECTED', 'COMPLETED')
      join public.work_report_templates t
        on t.template_id = o.template_id
      join wr_scope_perms p
        on p.template_id = o.template_id
       and p.snapshot_team_id is not distinct from o.snapshot_team_id
    ),
    visible as materialized (
      select sc.*
        from scoped sc
       where (sc.is_action_req or sc.is_my_sub or sc.is_mon)
    ),
    user_map as materialized (
      select du.app_user_id,
             req.display_name,
             req.employee_code
        from (
          select distinct v.assignee_app_user_id as app_user_id
            from visible v
           where v.assignee_app_user_id is not null
        ) du
        left join lateral public.approval__internal_user_summary(du.app_user_id) req
          on true
    ),
    projected as (
      select
        'WORK_REPORT:' || v.obligation_id::text as item_uid,
        'WORK_REPORT'::text as source_kind,
        v.obligation_id::text as source_id,
        v.template_display_name || ' (' || v.period_key || ')' as title,
        coalesce(v.snapshot_team_display_name, tm.display_name, 'Báo cáo công việc') as subtitle,
        req.display_name as requester_name,
        req.employee_code as requester_code,
        null::text as project_id,
        null::text as project_name,
        v.state as status_code,
        case v.state
          when 'PENDING_REVIEW' then 'Chờ duyệt'
          when 'APPROVED' then 'Đã duyệt'
          when 'REJECTED' then 'Từ chối'
          when 'COMPLETED' then 'Đã hoàn thành'
          else v.state
        end as status_label,
        null::text as amount_vnd,
        v.is_action_req,
        v.is_my_sub,
        v.is_mon,
        v.is_open_sub,
        case
          when v.assignee_app_user_id = p_app_user_id
               and not v_wr_is_full_admin
               and not v.can_review
            then '/work-reports/my-reports?obligationId=' || v.obligation_id::text
          else '/work-reports/reviews?obligationId=' || v.obligation_id::text
        end as deep_link_path,
        case
          when v.is_action_req then '["APPROVE","REJECT"]'::jsonb
          else '[]'::jsonb
        end as quick_actions,
        v.version as version,
        coalesce(v.first_submitted_at, v.s_created_at, v.o_created_at) as created_at_ts,
        coalesce(v.latest_submitted_at, v.s_updated_at, v.o_updated_at) as updated_at_ts,
        pg_catalog.jsonb_build_object(
          'obligation_id', v.obligation_id,
          'submission_id', v.submission_id,
          'template_id', v.template_id,
          'template_code', v.template_code,
          'period_key', v.period_key,
          'period_type', v.period_type,
          'is_late', v.is_late
        ) as meta
      from visible v
      left join public.teams tm
        on tm.team_id = v.snapshot_team_id
      left join user_map req
        on req.app_user_id = v.assignee_app_user_id
    )
    select b.item_uid, b.source_kind, b.source_id, b.title, b.subtitle,
           b.requester_name, b.requester_code, b.project_id, b.project_name,
           b.status_code, b.status_label, b.amount_vnd,
           b.is_action_req, b.is_action_req, b.is_my_sub, b.is_mon, b.is_open_sub,
           b.deep_link_path, b.quick_actions, b.version, b.created_at_ts, b.updated_at_ts, b.meta
      from projected b
     where (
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

create or replace function public.approval__internal_dynamic_inbox_rows(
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
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb := public.approval__internal_actor_access(p_app_user_id);
  v_can_view_all boolean := coalesce((v_access->>'can_view_all_monitoring')::boolean, false);
  v_is_finance boolean := coalesce((v_access->>'is_finance_reviewer')::boolean, false);
  v_sa_auth jsonb := public.salary_advance__internal_resolve_authority(p_auth_subject, p_app_user_id);
  v_sa_acct_ids text[] := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_sa_auth->'accountant_project_ids')), array[]::text[]);
  v_sa_pm_ids text[] := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_sa_auth->'managed_project_ids')), array[]::text[]);
  v_search_like text := null;
begin
  if p_search is not null then
    v_search_like := '%' || pg_catalog.replace(
      pg_catalog.replace(pg_catalog.replace(pg_catalog.lower(p_search), '\', '\\'), '%', '\%'),
      '_', '\_'
    ) || '%';
  end if;

  return query
  with req_base as (
    select r.*,
           t.name as template_name,
           t.category as template_category,
           u.display_name as user_display_name,
           p.display_name as proj_name,
           mt.my_task_id,
           mt.my_task_type,
           (r.status = 'IN_PROGRESS' and mt.my_task_id is not null) as flag_action_req,
           (r.requester_app_user_id = p_app_user_id) as flag_my_sub,
           (
             v_can_view_all
             or (v_is_finance and t.category in ('FINANCE_SPENDING', 'STAFF_ADVANCE'))
             or r.requester_app_user_id = p_app_user_id
             or mt.my_task_id is not null
             or (r.project_id is not null and (r.project_id = any(v_sa_pm_ids) or r.project_id = any(v_sa_acct_ids)))
             or exists (
               select 1
                 from public.approval_tasks tk2
                where tk2.request_id = r.request_id
                  and (
                    tk2.assignee_app_user_id = p_app_user_id
                    or tk2.original_assignee_app_user_id = p_app_user_id
                  )
             )
           ) as flag_monitoring
      from public.approval_requests r
      join public.approval_templates t
        on t.template_id = r.template_id
      join public.direct_entry_app_users u
        on u.app_user_id = r.requester_app_user_id
      left join public.direct_entry_projects p
        on p.project_id = r.project_id
      left join lateral (
        select tk.task_id as my_task_id,
               tk.node_type as my_task_type
          from public.approval_tasks tk
         where tk.request_id = r.request_id
           and tk.iteration_number = r.current_iteration
           and tk.status = 'PENDING'
           and tk.assignee_app_user_id = p_app_user_id
         order by tk.created_at asc, tk.task_id asc
         limit 1
      ) mt on true
     where (p_source_kind is null or r.template_code = p_source_kind)
       and (p_project_id is null or r.project_id = p_project_id)
  ),
  visible as materialized (
    select rb.*
      from req_base rb
     where rb.flag_action_req or rb.flag_my_sub or rb.flag_monitoring
  ),
  user_map as materialized (
    select du.app_user_id,
           us.display_name,
           us.employee_code
      from (
        select distinct v.requester_app_user_id as app_user_id
          from visible v
         where v.requester_app_user_id is not null
      ) du
      left join lateral public.approval__internal_user_summary(du.app_user_id) us
        on true
  )
  select
    (s.template_code || ':' || s.request_id::text)::text as item_uid,
    s.template_code::text as source_kind,
    s.request_id::text as source_id,
    ('[' || s.request_code || '] ' || s.title)::text as title,
    coalesce(nullif(s.current_node_title, ''), s.template_name)::text as subtitle,
    coalesce(us.display_name, s.user_display_name)::text as requester_name,
    us.employee_code::text as requester_code,
    s.project_id::text as project_id,
    s.proj_name::text as project_name,
    s.status::text as status_code,
    (
      case s.status
        when 'DRAFT' then 'Nhap'
        when 'IN_PROGRESS' then 'Dang xu ly'
        when 'CHANGES_REQUESTED' then 'Yeu cau bo sung'
        when 'COMPLETED' then 'Hoan tat'
        when 'REJECTED' then 'Tu choi'
        else 'Da rut'
      end
    )::text as status_label,
    s.amount_vnd::text as amount_vnd,
    s.flag_action_req as action_required,
    s.flag_action_req as in_action_required,
    s.flag_my_sub as in_my_submitted,
    s.flag_monitoring as in_monitoring,
    (s.flag_my_sub and s.status in ('DRAFT', 'IN_PROGRESS', 'CHANGES_REQUESTED')) as is_open_submitted,
    ('/approvals/' || s.request_id::text)::text as deep_link_path,
    (
      case
        when not s.flag_action_req then '[]'::jsonb
        when s.my_task_type in ('APPROVAL', 'REVIEW') then '["APPROVE","REQUEST_CHANGES","REJECT"]'::jsonb
        when s.my_task_type = 'ACTION_DISBURSE' then '["DISBURSE","REQUEST_CHANGES","REJECT"]'::jsonb
        when s.my_task_type = 'ACTION_SUBMIT_EVIDENCE' then '["SUBMIT_EVIDENCE"]'::jsonb
        else '[]'::jsonb
      end
    ) as quick_actions,
    s.version as version,
    s.created_at as created_at_ts,
    s.updated_at as updated_at_ts,
    pg_catalog.jsonb_build_object(
      'request_code', s.request_code,
      'template_name', s.template_name,
      'current_iteration', s.current_iteration,
      'current_node_key', s.current_node_key,
      'current_node_title', s.current_node_title,
      'current_node_type', s.current_node_type,
      'pending_task_id', s.my_task_id,
      'parent_request_id', s.parent_request_id,
      'settlement_mode', s.settlement_mode,
      'early_close_on_disburse', s.early_close_on_disburse
    ) as meta
    from visible s
    left join user_map us
      on us.app_user_id = s.requester_app_user_id
   where (
     v_search_like is null
     or pg_catalog.lower(s.request_code) like v_search_like escape '\'
     or pg_catalog.lower(s.title) like v_search_like escape '\'
     or pg_catalog.lower(coalesce(s.summary, '')) like v_search_like escape '\'
     or pg_catalog.lower(coalesce(us.display_name, s.user_display_name)) like v_search_like escape '\'
     or pg_catalog.lower(coalesce(us.employee_code, '')) like v_search_like escape '\'
     or pg_catalog.lower(coalesce(s.proj_name, '')) like v_search_like escape '\'
   );
end;
$function$;

revoke all on function public.approval__internal_dynamic_inbox_rows(uuid, uuid, text, text, text)
  from public, anon, authenticated, service_role;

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
    'public.approval__internal_inbox_rows(uuid, uuid, text, text, text)',
    'public.approval__internal_dynamic_inbox_rows(uuid, uuid, text, text, text)'
  ];
begin
  select c.relowner, r.rolname, (r.rolsuper or r.rolbypassrls)
    into v_base_owner_oid, v_base_owner, v_base_owner_bypassrls
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entries'::pg_catalog.regclass;

  if v_base_owner is null or v_base_owner_oid is null or not coalesce(v_base_owner_bypassrls, false) then
    raise exception 'Migration 20261217205500 owner_align failed: base owner missing or lacks BYPASSRLS'
      using errcode = '55000';
  end if;

  v_can_set_owner := pg_catalog.pg_has_role(current_user, v_base_owner_oid, 'SET');
  if not v_can_set_owner then
    return;
  end if;

  foreach v_sig in array v_all_sigs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Migration 20261217205500 owner_align failed: missing function %', v_sig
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
  v_target_fns text[] := array[
    'public.approval__internal_inbox_rows(uuid, uuid, text, text, text)',
    'public.approval__internal_dynamic_inbox_rows(uuid, uuid, text, text, text)'
  ];
begin
  select sig
    into v_bad_proc
    from unnest(v_target_fns) as t(sig)
    left join pg_catalog.pg_proc p on p.oid = pg_catalog.to_regprocedure(t.sig)
    left join pg_catalog.pg_roles r on r.oid = p.proowner
   where p.oid is null
      or not p.prosecdef
      or not (r.rolsuper or r.rolbypassrls)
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
    raise exception 'Hotfix 20261217205500 postcheck failed: internal helper ACL/owner/search_path drift on %', v_bad_proc
      using errcode = '55000';
  end if;

  select p.oid::pg_catalog.regprocedure::text
    into v_bad_proc
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname like 'approval\_\_internal\_%' escape '\'
     and (
       pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE')
       or exists (
         select 1
           from pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
          where a.grantee = 0 and a.privilege_type = 'EXECUTE'
       )
     )
   limit 1;

  if v_bad_proc is not null then
    raise exception 'Hotfix 20261217205500 postcheck failed: unexpected grant on %', v_bad_proc
      using errcode = '55000';
  end if;
end
$postcheck$;

commit;

-- =============================================================================
-- Migration #381:
--   1. Fix approval deep_link_path from '/approvals/<uuid>' (404) to
--      '/approvals?requestId=<uuid>' in approval__internal_notify_users &
--      approval__internal_dynamic_inbox_rows_v2
--   2. Polish Vietnamese diacritics for approval notification titles/bodies
--      and dynamic inbox status_label
--   3. Backfill existing public.approval_notifications rows in place
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Fix deep_link_path & normalize Vietnamese diacritics in notify fn
-- =============================================================================

create or replace function public.approval__internal_notify_users(
  p_request_id uuid,
  p_task_id uuid,
  p_recipient_ids uuid[],
  p_type text,
  p_title text,
  p_body text,
  p_exclude_actor_id uuid default null
)
returns void
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_uid uuid;
  v_seen uuid[] := array[]::uuid[];
  v_path text := '/approvals?requestId=' || p_request_id::text;
  v_title text := coalesce(p_title, '');
  v_body text := p_body;
begin
  if p_recipient_ids is null then
    return;
  end if;

  v_title := pg_catalog.regexp_replace(v_title, '^Yeu cau duyet moi:\s*', 'Yêu cầu duyệt mới: ', 'i');
  v_title := pg_catalog.regexp_replace(v_title, '^Den luot duyet cua ban:\s*', 'Đến lượt duyệt của bạn: ', 'i');
  v_title := pg_catalog.regexp_replace(v_title, '^Hoan tat phe duyet:\s*', 'Hoàn tất phê duyệt: ', 'i');
  v_title := pg_catalog.regexp_replace(v_title, '^Tu choi de xuat:\s*', 'Từ chối đề xuất: ', 'i');
  v_title := pg_catalog.regexp_replace(v_title, '^Yeu cau bo sung:\s*', 'Yêu cầu bổ sung: ', 'i');
  v_title := pg_catalog.regexp_replace(v_title, '^Da giai ngan:\s*', 'Đã giải ngân: ', 'i');
  v_title := pg_catalog.regexp_replace(v_title, '^Binh luan moi tren\s+', 'Bình luận mới trên ', 'i');
  v_title := pg_catalog.regexp_replace(v_title, '^Qua han xu ly SLA:\s*', 'Quá hạn xử lý: ', 'i');

  if v_body is not null then
    v_body := pg_catalog.regexp_replace(v_body, '\s*-\s*Buoc:\s*', ' — Bước: ', 'g');
    v_body := pg_catalog.regexp_replace(v_body, '^So tien:\s*', 'Số tiền: ', 'i');
  end if;

  foreach v_uid in array p_recipient_ids
  loop
    if v_uid is null or (p_exclude_actor_id is not null and v_uid = p_exclude_actor_id) then
      continue;
    end if;
    if v_uid = any(v_seen) then
      continue;
    end if;
    v_seen := v_seen || v_uid;

    insert into public.approval_notifications (
      recipient_app_user_id,
      request_id,
      task_id,
      notification_type,
      title,
      body,
      deep_link_path
    )
    values (
      v_uid,
      p_request_id,
      p_task_id,
      p_type,
      v_title,
      v_body,
      v_path
    );
  end loop;
end;
$function$;

revoke all on function public.approval__internal_notify_users(uuid, uuid, uuid[], text, text, text, uuid)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 2: Fix deep_link_path & accented status_label in dynamic inbox rows
-- =============================================================================

create or replace function public.approval__internal_dynamic_inbox_rows_v2(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_source_kind text default null,
  p_project_id text default null,
  p_search text default null,
  p_branch_id uuid default null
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
  v_today date := coalesce(
    nullif(pg_catalog.current_setting('direct_entry.test_authorization_date', true), '')::date,
    public.leave_management__internal_business_date()
  );
  v_access jsonb := public.approval__internal_actor_access(p_app_user_id);
  v_can_view_all boolean := coalesce((v_access->>'can_view_all_monitoring')::boolean, false);
  v_is_finance boolean := coalesce((v_access->>'is_finance_reviewer')::boolean, false);
  v_sa_auth jsonb := public.salary_advance__internal_resolve_authority(p_auth_subject, p_app_user_id);
  v_sa_acct_ids text[] := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_sa_auth->'accountant_project_ids')), array[]::text[]);
  v_sa_pm_ids text[] := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_sa_auth->'managed_project_ids')), array[]::text[]);
  v_managed_branch_ids uuid[] := array[]::uuid[];
  v_search_like text := null;
begin
  select coalesce(pg_catalog.array_agg(distinct a.branch_id), array[]::uuid[])
    into v_managed_branch_ids
    from public.branch_manager_assignments a
   where a.app_user_id = p_app_user_id
     and a.role_kind in ('MANAGER', 'CUSTODIAN')
     and a.revoked_at is null
     and a.valid_from <= v_today
     and (a.valid_to is null or v_today <= a.valid_to);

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
           br.branch_code as br_code,
           br.display_name as br_name,
           mt.my_task_id,
           mt.my_task_type,
           (r.status = 'IN_PROGRESS' and mt.my_task_id is not null) as flag_action_req,
           (r.requester_app_user_id = p_app_user_id) as flag_my_sub,
           (
             v_can_view_all
             or (v_is_finance and (t.category in ('FINANCE_SPENDING', 'STAFF_ADVANCE') or r.template_code in ('ASSET_TRANSFER', 'ASSET_DISPOSAL')))
             or r.requester_app_user_id = p_app_user_id
             or mt.my_task_id is not null
             or (r.branch_id is not null and r.branch_id = any(v_managed_branch_ids))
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
      left join public.attendance_branches br
        on br.branch_id = r.branch_id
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
       and (p_branch_id is null or r.branch_id = p_branch_id)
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
        when 'DRAFT' then 'Bản nháp'
        when 'IN_PROGRESS' then 'Đang xử lý'
        when 'CHANGES_REQUESTED' then 'Yêu cầu bổ sung'
        when 'COMPLETED' then 'Hoàn thành'
        when 'REJECTED' then 'Từ chối'
        else 'Đã rút'
      end
    )::text as status_label,
    s.amount_vnd::text as amount_vnd,
    s.flag_action_req as action_required,
    s.flag_action_req as in_action_required,
    s.flag_my_sub as in_my_submitted,
    s.flag_monitoring as in_monitoring,
    (s.flag_my_sub and s.status in ('DRAFT', 'IN_PROGRESS', 'CHANGES_REQUESTED')) as is_open_submitted,
    ('/approvals?requestId=' || s.request_id::text)::text as deep_link_path,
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
      'early_close_on_disburse', s.early_close_on_disburse,
      'branch_id', s.branch_id,
      'branch_code', s.br_code,
      'branch_name', s.br_name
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
     or pg_catalog.lower(coalesce(s.br_name, '')) like v_search_like escape '\'
     or pg_catalog.lower(coalesce(s.br_code, '')) like v_search_like escape '\'
   );
end;
$function$;

revoke all on function public.approval__internal_dynamic_inbox_rows_v2(uuid, uuid, text, text, text, uuid)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 3: Idempotent backfill of existing approval_notifications rows
-- =============================================================================

update public.approval_notifications
   set deep_link_path = '/approvals?requestId=' || request_id::text
 where request_id is not null
   and deep_link_path ~* '^/approvals/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/?$';

update public.approval_notifications
   set title = pg_catalog.regexp_replace(
         pg_catalog.regexp_replace(
           pg_catalog.regexp_replace(
             pg_catalog.regexp_replace(
               pg_catalog.regexp_replace(
                 pg_catalog.regexp_replace(
                   pg_catalog.regexp_replace(
                     pg_catalog.regexp_replace(title, '^Yeu cau duyet moi:\s*', 'Yêu cầu duyệt mới: ', 'i'),
                     '^Den luot duyet cua ban:\s*', 'Đến lượt duyệt của bạn: ', 'i'
                   ),
                   '^Hoan tat phe duyet:\s*', 'Hoàn tất phê duyệt: ', 'i'
                 ),
                 '^Tu choi de xuat:\s*', 'Từ chối đề xuất: ', 'i'
               ),
               '^Yeu cau bo sung:\s*', 'Yêu cầu bổ sung: ', 'i'
             ),
             '^Da giai ngan:\s*', 'Đã giải ngân: ', 'i'
           ),
           '^Binh luan moi tren\s+', 'Bình luận mới trên ', 'i'
         ),
         '^Qua han xu ly SLA:\s*', 'Quá hạn xử lý: ', 'i'
       ),
       body = case
         when body is null then null
         else pg_catalog.regexp_replace(
           pg_catalog.regexp_replace(body, '\s*-\s*Buoc:\s*', ' — Bước: ', 'g'),
           '^So tien:\s*', 'Số tiền: ', 'i'
         )
       end
 where title ~* '^(Yeu cau duyet moi:|Den luot duyet cua ban:|Hoan tat phe duyet:|Tu choi de xuat:|Yeu cau bo sung:|Da giai ngan:|Binh luan moi tren |Qua han xu ly SLA:)'
    or (body is not null and (body ~ '\s*-\s*Buoc:\s*' or body ~* '^So tien:\s*'));

commit;

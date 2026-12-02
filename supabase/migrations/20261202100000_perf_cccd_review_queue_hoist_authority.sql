-- =============================================================================
-- Migration #278: Perf fix for direct_entry_list_cccd_review_queue timeout
--
-- Hoists all actor-level authority lookups once per call instead of calling
-- direct_entry__internal_resolve_cccd_review_authority per row, preserves exact
-- precedence, signature, STABLE SECURITY DEFINER, search_path, and service_role
-- ACLs, and computes counts + total_items in a single pass.
-- =============================================================================

begin;

create or replace function public.direct_entry_list_cccd_review_queue(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_status_filter text default 'NEEDS_REVIEW'::text,
  p_page integer default 1,
  p_page_size integer default 25
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_authz_managed boolean := false;
  v_enabled boolean := false;
  v_grants jsonb;
  v_filter text := coalesce(nullif(pg_catalog.btrim(p_status_filter), ''), 'NEEDS_REVIEW');
  v_page integer := coalesce(p_page, 1);
  v_page_size integer := coalesce(p_page_size, 25);
  v_offset integer;
  v_is_full_admin boolean := false;
  v_team_leader_team_id uuid := null;
  v_has_project_assignment boolean := false;
  v_has_any_role boolean := false;
  v_priv_edit_all boolean := false;
  v_priv_edit_own boolean := false;
  v_priv_edit_team_ids uuid[] := '{}'::uuid[];
  v_managed_project_ids text[] := '{}'::text[];
  v_review_all boolean := false;
  v_review_team_ids uuid[] := '{}'::uuid[];
  v_is_global_actor boolean := false;
  v_counts jsonb;
  v_total integer := 0;
  v_rows jsonb := '[]'::jsonb;
  v_items jsonb := '[]'::jsonb;
  v_has_more boolean := false;
begin
  if v_filter not in ('NEEDS_REVIEW', 'MISMATCH', 'QR_UNREADABLE', 'PENDING', 'RESOLVED', 'ALL') then
    raise exception 'invalid cccd review status filter' using errcode = '22023';
  end if;
  if v_page < 1 or v_page > 1000 then
    raise exception 'invalid cccd review page' using errcode = '22023';
  end if;
  if v_page_size < 1 or v_page_size > 100 then
    raise exception 'invalid cccd review page size' using errcode = '22023';
  end if;
  v_offset := (v_page - 1) * v_page_size;

  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  begin
    perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);
    v_is_full_admin := true;
  exception when insufficient_privilege then
    v_is_full_admin := false;
  end;

  begin
    v_team_leader_team_id := public.direct_entry_assert_team_leader_current_team(
      p_auth_subject, p_app_user_id, null
    );
  exception when insufficient_privilege then
    v_team_leader_team_id := null;
  end;

  select coalesce(u.enabled, false), coalesce(u.authz_managed, false)
    into v_enabled, v_authz_managed
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id
     and u.auth_subject = p_auth_subject;

  if not coalesce(v_authz_managed, false) then
    raise exception 'cccd review queue denied' using errcode = '42501';
  end if;

  v_grants := public.direct_entry_authz__internal_resolve_effective_grants(p_app_user_id);
  v_has_project_assignment := public.direct_entry_actor_has_project_assignment(p_app_user_id);

  v_has_any_role := v_is_full_admin
    or v_team_leader_team_id is not null
    or exists (
      select 1
        from pg_catalog.jsonb_to_recordset(v_grants) as g(
          capability text,
          scope_kind text,
          scope_id text
        )
       where g.capability in (
         'entry_create',
         'entry_own',
         'submission_create',
         'document_upload',
         'document_view',
         'entry_privileged_edit',
         'entry_admin',
         'change_review',
         'change_request_create'
       )
         and (
           (g.scope_kind = 'ALL' and g.scope_id is null)
           or (g.scope_kind = 'OWN' and g.scope_id is null)
           or (g.scope_kind = 'CONTEXT_TEAM' and g.scope_id is not null)
           or (g.scope_kind = 'CONTEXT_PROJECT' and g.scope_id is not null)
         )
    )
    or v_has_project_assignment;

  if not v_has_any_role then
    raise exception 'cccd review queue denied' using errcode = '42501';
  end if;

  if not v_is_full_admin then
    if v_enabled and v_authz_managed then
      select coalesce(bool_or(g.scope_kind = 'ALL' and (g.scope_id is null or pg_catalog.btrim(g.scope_id) = '')), false),
             coalesce(bool_or(g.scope_kind = 'OWN' and (g.scope_id is null or pg_catalog.btrim(g.scope_id) = '')), false)
        into v_priv_edit_all, v_priv_edit_own
        from pg_catalog.jsonb_to_recordset(v_grants) as g(
          capability text,
          scope_kind text,
          scope_id text
        )
       where g.capability = 'entry_privileged_edit';

      if not v_priv_edit_all then
        select coalesce(pg_catalog.array_agg(distinct t.team_id), '{}'::uuid[])
          into v_priv_edit_team_ids
          from pg_catalog.jsonb_to_recordset(v_grants) as g(
            capability text,
            scope_kind text,
            scope_id text
          )
          join public.teams t
            on t.team_id::text = g.scope_id
         where g.capability = 'entry_privileged_edit'
           and g.scope_kind = 'CONTEXT_TEAM'
           and t.active
           and t.code <> '__system_vendor__';
      end if;
    end if;

    if not v_priv_edit_all then
      if v_has_project_assignment then
        select coalesce(pg_catalog.array_agg(distinct p.project_id), '{}'::text[])
          into v_managed_project_ids
          from (
            select distinct a.project_id
              from public.direct_entry_project_manager_assignments a
              join public.direct_entry_app_user_recruiter_links l
                on l.recruiter_id = a.manager_recruiter_id
               and l.app_user_id = p_app_user_id
               and l.verified
               and l.is_current
               and not l.suspended_by_account_disable
             where a.is_current
               and a.revoked_at is null
          ) p
         where public.direct_entry_actor_is_assigned_project_manager(p_app_user_id, p.project_id);
      end if;

      select coalesce(bool_or(g.scope_kind = 'ALL' and g.scope_id is null), false)
        into v_review_all
        from pg_catalog.jsonb_to_recordset(v_grants) as g(
          capability text,
          scope_kind text,
          scope_id text
        )
       where g.capability in ('entry_admin', 'change_review');

      if not v_review_all then
        select coalesce(pg_catalog.array_agg(distinct t.team_id), '{}'::uuid[])
          into v_review_team_ids
          from pg_catalog.jsonb_to_recordset(v_grants) as g(
            capability text,
            scope_kind text,
            scope_id text
          )
          join public.teams t
            on t.team_id::text = g.scope_id
         where g.capability in ('entry_admin', 'change_review')
           and g.scope_kind = 'CONTEXT_TEAM'
           and g.scope_id is not null
           and pg_catalog.btrim(g.scope_id) <> '';
      end if;
    end if;
  end if;

  v_is_global_actor := v_is_full_admin or v_priv_edit_all or v_review_all;

  with authorized as (
    select r.entry_id,
           r.candidate_id,
           r.status,
           r.entered_national_id,
           r.qr_national_id,
           r.extracted_fields,
           r.auto_applied_fields,
           r.matched_document_id,
           r.matched_document_type,
           r.matched_document_version,
           r.last_error_code,
           r.last_error_field,
           r.resolved_at,
           r.resolved_by_user_id,
           r.resolution_action,
           r.resolution_note,
           r.updated_at,
           e.version as entry_version,
           e.submission_id,
           e.project_id,
           e.first_work_date,
           e.employee_code,
           e.worker_details,
           e.recruiter_id,
           e.team_id,
           e.provider_type,
           e.labor_type,
           e.created_by_user_id,
           case
             when v_is_full_admin then 'admin_all'
             when v_priv_edit_all then 'privileged_all'
             when v_priv_edit_own and e.created_by_user_id = p_app_user_id then 'privileged_own'
             when e.team_id = any(v_priv_edit_team_ids) then 'privileged_team'
             when e.project_id = any(v_managed_project_ids) then 'project_manager'
             when e.team_id = v_team_leader_team_id then 'team_leader'
             when e.created_by_user_id = p_app_user_id then 'creator_own'
             when v_review_all then 'all'
             when e.team_id = any(v_review_team_ids) then 'team'
             else null
           end as actor_authority
      from public.direct_entry_cccd_reconciliations r
      join public.direct_entries e
        on e.entry_id = r.entry_id
     where e.deleted_at is null
       and e.voided_at is null
       and (
         v_is_global_actor
         or e.created_by_user_id = p_app_user_id
         or e.project_id = any(v_managed_project_ids)
         or (
           e.team_id is not null
           and (
             e.team_id = v_team_leader_team_id
             or e.team_id = any(v_priv_edit_team_ids)
             or e.team_id = any(v_review_team_ids)
           )
         )
       )
  ),
  filtered as (
    select a.*
      from authorized a
     where (
       (v_filter = 'NEEDS_REVIEW' and a.status in ('MISMATCH', 'QR_UNREADABLE'))
       or (v_filter = 'MISMATCH' and a.status = 'MISMATCH')
       or (v_filter = 'QR_UNREADABLE' and a.status = 'QR_UNREADABLE')
       or (v_filter = 'PENDING' and a.status = 'PENDING')
       or (v_filter = 'RESOLVED' and a.status in ('MATCHED_INITIAL', 'RESOLVED_FROM_QR', 'RESOLVED_EDITED_CCCD'))
       or v_filter = 'ALL'
     )
  ),
  paged as (
    select f.*
      from filtered f
     order by
       case f.status
         when 'MISMATCH' then 0
         when 'QR_UNREADABLE' then 1
         when 'PENDING' then 2
         else 3
       end asc,
       f.updated_at desc,
       f.entry_id asc
     limit v_page_size + 1
    offset v_offset
  )
  select jsonb_build_object(
           'needs_review', count(*) filter (where a.status in ('MISMATCH', 'QR_UNREADABLE'))::int,
           'mismatch', count(*) filter (where a.status = 'MISMATCH')::int,
           'qr_unreadable', count(*) filter (where a.status = 'QR_UNREADABLE')::int,
           'pending', count(*) filter (where a.status = 'PENDING')::int,
           'resolved', count(*) filter (where a.status in ('MATCHED_INITIAL', 'RESOLVED_FROM_QR', 'RESOLVED_EDITED_CCCD'))::int,
           'all', count(*)::int
         ),
         coalesce(
           case v_filter
             when 'NEEDS_REVIEW' then count(*) filter (where a.status in ('MISMATCH', 'QR_UNREADABLE'))::int
             when 'MISMATCH' then count(*) filter (where a.status = 'MISMATCH')::int
             when 'QR_UNREADABLE' then count(*) filter (where a.status = 'QR_UNREADABLE')::int
             when 'PENDING' then count(*) filter (where a.status = 'PENDING')::int
             when 'RESOLVED' then count(*) filter (where a.status in ('MATCHED_INITIAL', 'RESOLVED_FROM_QR', 'RESOLVED_EDITED_CCCD'))::int
             else count(*)::int
           end,
           0
         ),
         coalesce((
           select jsonb_agg(item_row.item_json order by item_row.ord)
             from (
               select row_number() over (
                        order by
                          case p.status
                            when 'MISMATCH' then 0
                            when 'QR_UNREADABLE' then 1
                            when 'PENDING' then 2
                            else 3
                          end asc,
                          p.updated_at desc,
                          p.entry_id asc
                      ) as ord,
                      jsonb_build_object(
                        'entry_id', p.entry_id,
                        'entry_version', p.entry_version,
                        'submission_state', coalesce(sub.state, 'DRAFT'),
                        'employee_code', p.employee_code,
                        'project_id', p.project_id,
                        'project_display', coalesce(pj.display_name, p.project_id),
                        'recruiter_id', p.recruiter_id,
                        'recruiter_display', coalesce(rec.display_name, ''),
                        'team_id', case when p.provider_type = 'vendor' then null else p.team_id end,
                        'team_display', case
                          when p.provider_type = 'vendor' then 'Không áp dụng'
                          else coalesce(tm.display_name, '')
                        end,
                        'provider_type', p.provider_type,
                        'labor_type', p.labor_type,
                        'first_work_date', to_char(p.first_work_date, 'YYYY-MM-DD'),
                        'created_by_user_id', p.created_by_user_id,
                        'created_by_display', coalesce(creator.display_name, ''),
                        'actor_authority', p.actor_authority,
                        'reconciliation_status', p.status,
                        'entered_national_id', p.entered_national_id,
                        'entered_national_id_masked', case
                          when p.entered_national_id is not null and length(p.entered_national_id) >= 4
                            then '••••••••' || right(p.entered_national_id, 4)
                          else null
                        end,
                        'qr_national_id', p.qr_national_id,
                        'qr_national_id_masked', case
                          when p.qr_national_id is not null and length(p.qr_national_id) >= 4
                            then '••••••••' || right(p.qr_national_id, 4)
                          else null
                        end,
                        'worker_details', jsonb_build_object(
                          'display_name', coalesce(p.worker_details->>'display_name', ''),
                          'date_of_birth', coalesce(p.worker_details->'date_of_birth', '{"state":"omitted"}'::jsonb),
                          'gender', coalesce(p.worker_details->'gender', '{"state":"omitted"}'::jsonb),
                          'address', coalesce(p.worker_details->'address', '{"state":"omitted"}'::jsonb),
                          'phone', coalesce(p.worker_details->'phone', '{"state":"omitted"}'::jsonb),
                          'national_id_issued_at', coalesce(p.worker_details->'national_id_issued_at', '{"state":"omitted"}'::jsonb),
                          'national_id_issued_place', coalesce(p.worker_details->'national_id_issued_place', '{"state":"omitted"}'::jsonb)
                        ),
                        'extracted_fields', coalesce(p.extracted_fields, '{}'::jsonb),
                        'auto_applied_fields', to_jsonb(coalesce(p.auto_applied_fields, '{}'::text[])),
                        'matched_document_id', p.matched_document_id,
                        'matched_document_type', p.matched_document_type,
                        'matched_document_version', p.matched_document_version,
                        'last_error_code', p.last_error_code,
                        'last_error_field', p.last_error_field,
                        'resolved_at', case
                          when p.resolved_at is null then null
                          else to_char(p.resolved_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
                        end,
                        'resolved_by_user_id', p.resolved_by_user_id,
                        'resolved_by_display', resolver.display_name,
                        'resolution_action', p.resolution_action,
                        'resolution_note', p.resolution_note,
                        'updated_at', to_char(p.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                        'documents', coalesce((
                          select jsonb_agg(
                                   jsonb_build_object(
                                     'document_id', cd.document_id,
                                     'document_type', cd.document_type,
                                     'document_version', cd.version,
                                     'mime_type', cd.mime_type,
                                     'size_bytes', cd.size_bytes,
                                     'qr_status', q.status,
                                     'qr_reconciliation_status', q.reconciliation_status,
                                     'qr_error_code', q.error_code,
                                     'qr_error_field', q.error_field,
                                     'qr_candidate_data', q.candidate_data
                                   )
                                   order by
                                     case when cd.document_type = 'CCCD_FRONT' then 0 else 1 end asc,
                                     cd.version desc
                                 )
                            from public.direct_entry_current_documents cd
                            left join public.direct_entry_cccd_qr_extractions q
                              on q.document_id = cd.document_id
                           where cd.candidate_id = p.candidate_id
                             and cd.document_type in ('CCCD_FRONT', 'CCCD_BACK')
                             and cd.mime_type in ('image/jpeg', 'image/png')
                        ), '[]'::jsonb)
                      ) as item_json
                 from paged p
                 left join public.direct_entry_submissions sub on sub.submission_id = p.submission_id
                 left join public.direct_entry_projects pj on pj.project_id = p.project_id
                 left join public.recruiters rec on rec.recruiter_id = p.recruiter_id
                 left join public.teams tm on tm.team_id = p.team_id
                 left join public.direct_entry_app_users creator on creator.app_user_id = p.created_by_user_id
                 left join public.direct_entry_app_users resolver on resolver.app_user_id = p.resolved_by_user_id
             ) item_row
         ), '[]'::jsonb)
    into v_counts, v_total, v_rows
    from authorized a;

  v_has_more := jsonb_array_length(v_rows) > v_page_size;
  if v_has_more then
    select coalesce(jsonb_agg(t.value order by t.ord), '[]'::jsonb)
      into v_items
      from jsonb_array_elements(v_rows) with ordinality as t(value, ord)
     where t.ord <= v_page_size;
  else
    v_items := v_rows;
  end if;

  return jsonb_build_object(
    'status_filter', v_filter,
    'page', v_page,
    'page_size', v_page_size,
    'total_items', v_total,
    'has_more', v_has_more,
    'counts', v_counts,
    'items', v_items
  );
end;
$function$;

revoke all on function public.direct_entry_list_cccd_review_queue(uuid, uuid, text, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_list_cccd_review_queue(uuid, uuid, text, integer, integer)
  to service_role;

do $postcheck$
declare
  v_oid oid := 'public.direct_entry_list_cccd_review_queue(uuid, uuid, text, integer, integer)'::pg_catalog.regprocedure;
  v_secdef boolean;
  v_config text[];
begin
  select p.prosecdef, p.proconfig
    into v_secdef, v_config
    from pg_catalog.pg_proc p
   where p.oid = v_oid;

  if not coalesce(v_secdef, false)
     or not ('search_path=pg_catalog, public' = any(coalesce(v_config, array[]::text[])))
     or not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
     or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
     or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
     or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
    raise exception 'CCCD review queue perf migration postcheck failed: security or ACL invalid'
      using errcode = '55000';
  end if;
end
$postcheck$;

commit;

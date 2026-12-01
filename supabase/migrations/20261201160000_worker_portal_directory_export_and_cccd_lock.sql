-- PR #67 Wave 1 BE extension (#275):
-- 1) Excel export column ("Tài khoản đăng nhập") computed in batch via same CCCD + account rule.
-- 2) Paginated worker directory account-link / Full Admin reset-password / CCCD-lock signals.
-- 3) Lock CCCD edits in normal flows (privileged_edit, create_change_request, apply_change_item)
--    once an entry has a VERIFIED link to an ACTIVE/LOCKED worker account, and expose cccd_locked
--    on entry read projection while keeping Full Admin worker_account_correct_cccd_admin intact.

-- Internal helper: true iff entry has a VERIFIED link to an ACTIVE/LOCKED worker account.
create or replace function public.worker_account__internal_entry_cccd_locked(
  p_entry_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select exists (
    select 1
      from public.worker_account_entry_links l
      join public.worker_accounts wa
        on wa.worker_account_id = l.worker_account_id
     where l.entry_id = p_entry_id
       and l.link_state = 'VERIFIED'
       and wa.account_state in ('ACTIVE', 'LOCKED')
  );
$function$;

revoke all on function public.worker_account__internal_entry_cccd_locked(uuid)
  from public, anon, authenticated, service_role;

-- Internal helper: blocks changing national_id on verified-linked entries outside owner correction.
create or replace function public.worker_account__internal_assert_entry_cccd_unchanged(
  p_entry_id uuid,
  p_current_worker_details jsonb,
  p_next_worker_details jsonb
)
returns void
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_cur_state text;
  v_next_state text;
  v_cur_raw text;
  v_next_raw text;
  v_cur_val text;
  v_next_val text;
begin
  if p_next_worker_details is null then
    return;
  end if;

  v_cur_state := coalesce(p_current_worker_details->'national_id'->>'state', 'omitted');
  v_next_state := coalesce(p_next_worker_details->'national_id'->>'state', 'omitted');

  v_cur_raw := case
    when v_cur_state = 'provided' then p_current_worker_details->'national_id'->>'value'
    else null
  end;
  v_next_raw := case
    when v_next_state = 'provided' then p_next_worker_details->'national_id'->>'value'
    else null
  end;

  v_cur_val := coalesce(
    public.worker_account__internal_normalize_cccd(v_cur_raw),
    nullif(pg_catalog.btrim(v_cur_raw), '')
  );
  v_next_val := coalesce(
    public.worker_account__internal_normalize_cccd(v_next_raw),
    nullif(pg_catalog.btrim(v_next_raw), '')
  );

  if v_cur_state is not distinct from v_next_state
     and v_cur_val is not distinct from v_next_val then
    return;
  end if;

  if public.worker_account__internal_entry_cccd_locked(p_entry_id) then
    raise exception 'WORKER_CCCD_LOCKED_BY_ACCOUNT' using errcode = 'PT409';
  end if;
end;
$function$;

revoke all on function public.worker_account__internal_assert_entry_cccd_unchanged(uuid, jsonb, jsonb)
  from public, anon, authenticated, service_role;

-- Extend paginated directory wrapper with verified-link, Full Admin reset-password, and CCCD lock signals.
create or replace function public.direct_entry_list_workers_with_account_state(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_scope text,
  p_project_id text,
  p_recruiter_id uuid,
  p_employment_status text,
  p_cursor text,
  p_page_size integer,
  p_search text,
  p_first_work_date_from date,
  p_first_work_date_to date,
  p_provider_type text,
  p_labor_type text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_page jsonb;
  v_items jsonb;
  v_can_provision boolean := false;
  v_is_full_admin boolean := false;
begin
  v_page := public.direct_entry_list_workers(
    p_auth_subject, p_app_user_id, p_scope, p_project_id, p_recruiter_id,
    p_employment_status, p_cursor, p_page_size, p_search, p_first_work_date_from,
    p_first_work_date_to, p_provider_type, p_labor_type
  );

  begin
    perform public.direct_entry_assert_actor_external_account_provisioner(p_auth_subject, p_app_user_id);
    v_can_provision := true;
  exception when insufficient_privilege then
    v_can_provision := false;
  end;

  begin
    perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);
    v_is_full_admin := true;
  exception when insufficient_privilege then
    v_is_full_admin := false;
  end;

  select coalesce(pg_catalog.jsonb_agg(
    case
      when e.entry_id is null or e.version is distinct from (r.item->>'entry_version')::integer then r.item
      else r.item || pg_catalog.jsonb_build_object(
        'worker_account_linked', l.is_linked,
        'can_reset_worker_password', (v_is_full_admin and l.is_linked),
        'cccd_locked', l.is_linked
      ) || case
        when v_can_provision then pg_catalog.jsonb_build_object(
          'worker_account_state', case
            when c.cccd is null then 'MISSING_CCCD'
            when a.account_state in ('ACTIVE', 'LOCKED') then 'EXISTS'
            else 'AVAILABLE'
          end
        )
        else '{}'::jsonb
      end
    end
    order by r.ordinality
  ), '[]'::jsonb)
  into v_items
  from pg_catalog.jsonb_array_elements(v_page->'items') with ordinality as r(item, ordinality)
  left join public.direct_entries e
    on e.entry_id = (r.item->>'entry_id')::uuid
   and e.deleted_at is null and e.voided_at is null
  cross join lateral (
    select public.worker_account__internal_entry_cccd_locked(e.entry_id) as is_linked
  ) l
  cross join lateral (
    select case when e.worker_details->'national_id'->>'state' = 'provided'
      then public.worker_account__internal_normalize_cccd(e.worker_details->'national_id'->>'value')
    end as cccd
  ) c
  left join public.worker_accounts a on a.cccd_normalized = c.cccd;

  return pg_catalog.jsonb_set(v_page, '{items}', v_items);
end;
$function$;

revoke all on function public.direct_entry_list_workers_with_account_state(
  uuid, uuid, text, text, uuid, text, text, integer, text, date, date, text, text
) from public, anon, authenticated, service_role;

grant execute on function public.direct_entry_list_workers_with_account_state(
  uuid, uuid, text, text, uuid, text, text, integer, text, date, date, text, text
) to service_role;

-- Extend worker Excel export RPC with batch-computed "Tài khoản đăng nhập" status.
create or replace function public.direct_entry_export_workers(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_scope text,
  p_project_id text,
  p_recruiter_id uuid,
  p_employment_status text,
  p_reason text,
  p_search text,
  p_first_work_date_from date,
  p_first_work_date_to date,
  p_provider_type text,
  p_labor_type text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_audience jsonb;
  v_scope text;
  v_recruiter_ids uuid[];
  v_project_ids text[];
  v_scope_kind text;
  v_reason_id uuid;
  v_filter_hash text;
  v_total integer;
  v_rows jsonb;
  v_team_id uuid;
begin
  if p_reason is not null and pg_catalog.length(p_reason) > 4000 then
    raise exception 'reason exceeds maximum length' using errcode = '22023';
  end if;
  p_reason := nullif(pg_catalog.btrim(p_reason), '');

  if p_scope is null or p_scope not in ('recruited', 'managed', 'team', 'all') then
    raise exception 'worker export scope denied' using errcode = '42501';
  end if;

  v_audience := public.direct_entry_worker_directory_audience(
    p_auth_subject, p_app_user_id, p_scope, p_project_id
  );
  v_scope := v_audience->>'scope';
  v_team_id := nullif(v_audience->>'team_id', '')::uuid;
  v_recruiter_ids := case
    when pg_catalog.jsonb_array_length(v_audience->'recruiter_ids') = 0 then null
    else array(select pg_catalog.jsonb_array_elements_text(v_audience->'recruiter_ids')::uuid)
  end;
  v_project_ids := case
    when pg_catalog.jsonb_array_length(v_audience->'project_ids') = 0 then null
    else array(select pg_catalog.jsonb_array_elements_text(v_audience->'project_ids'))
  end;

  if p_employment_status is not null
     and p_employment_status not in ('UNCONFIRMED', 'ON', 'OFF') then
    raise exception 'invalid employment status filter' using errcode = '22023';
  end if;

  p_provider_type := nullif(pg_catalog.btrim(p_provider_type), '');
  if p_provider_type is not null
     and p_provider_type not in ('hrp', 'hrp_direct', 'hrp_ctv', 'vendor') then
    raise exception 'invalid provider type filter' using errcode = '22023';
  end if;

  p_labor_type := nullif(pg_catalog.btrim(p_labor_type), '');
  if p_labor_type is not null
     and p_labor_type !~ '^[A-Z][A-Z0-9_]{0,63}$' then
    raise exception 'invalid labor type filter' using errcode = '22023';
  end if;

  if p_first_work_date_from is not null
     and p_first_work_date_to is not null
     and p_first_work_date_from > p_first_work_date_to then
    raise exception 'invalid first work date range' using errcode = '22023';
  end if;

  p_search := nullif(pg_catalog.btrim(p_search), '');
  if p_search is not null and
     (pg_catalog.char_length(p_search) > 100 or p_search ~ '[[:cntrl:]]') then
    raise exception 'invalid worker search' using errcode = '22023';
  end if;

  v_reason_id := public.direct_entry_reason(p_app_user_id, p_reason);

  with candidates as (
    select e.entry_id,
           e.first_work_date,
           e.employee_code,
           e.worker_details,
           e.provider_type,
           e.collaborator_id,
           c.display_name as collaborator_display_name,
           e.general_note,
           pr.display_name as project_display,
           rc.display_name as recruiter_display,
           (select lt.display_name from public.direct_entry_labor_types lt
             where lt.labor_type_key = e.labor_type) as labor_type_display,
           st.status as employment_status,
           st.leave_date,
           st.leave_reason_text,
           pay.account_number,
           pay.bank_name,
           pay.account_holder_name
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
      join public.direct_entry_projects pr
        on pr.project_id = e.project_id
      join public.recruiters rc
        on rc.recruiter_id = e.recruiter_id
      left join public.collaborators c
        on c.collaborator_id = e.collaborator_id
      left join lateral (
        select ev.status, ev.leave_date, ev.leave_reason_text
          from public.direct_entry_employment_status_events ev
         where ev.entry_id = e.entry_id
         order by ev.version desc
         limit 1
      ) st on true
      left join public.direct_entry_payments pay
        on pay.entry_id = e.entry_id
     where e.deleted_at is null and e.voided_at is null
       and s.state = 'SUBMITTED'
       and (
         (v_scope = 'recruited' and e.recruiter_id = any(v_recruiter_ids))
         or (v_scope = 'managed' and e.project_id = any(v_project_ids))
         or (v_scope = 'team' and e.team_id = v_team_id)
         or (v_scope = 'all')
       )
       and (p_project_id is null or e.project_id = p_project_id)
       and (p_recruiter_id is null or e.recruiter_id = p_recruiter_id)
       and (p_employment_status is null or st.status = p_employment_status)
       and (p_first_work_date_from is null or e.first_work_date >= p_first_work_date_from)
       and (p_first_work_date_to is null or e.first_work_date <= p_first_work_date_to)
       and (
         p_provider_type is null
         or (p_provider_type = 'hrp' and e.provider_type = 'hrp')
         or (p_provider_type = 'hrp_direct' and e.provider_type = 'hrp' and e.collaborator_id is null)
         or (p_provider_type = 'hrp_ctv' and e.provider_type = 'hrp' and e.collaborator_id is not null)
         or (p_provider_type = 'vendor' and e.provider_type = 'vendor')
       )
       and (p_labor_type is null or e.labor_type = p_labor_type)
       and (p_search is null
         or pg_catalog.strpos(pg_catalog.lower(coalesce(e.worker_details->>'display_name', '')), pg_catalog.lower(p_search)) > 0
         or pg_catalog.strpos(pg_catalog.lower(coalesce(e.employee_code, '')), pg_catalog.lower(p_search)) > 0)
  ),
  bounded as (
    select * from candidates
     order by first_work_date desc, entry_id desc
     limit 10001
  )
  select coalesce((select count(*)::int from bounded), 0),
         coalesce((
           select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'employee_code', b.employee_code,
             'display_name', b.worker_details->>'display_name',
             'date_of_birth', case
               when b.worker_details->'date_of_birth'->>'state' = 'provided'
               then b.worker_details->'date_of_birth'->>'value' else null end,
             'national_id', case
               when b.worker_details->'national_id'->>'state' = 'provided'
               then b.worker_details->'national_id'->>'value' else null end,
             'national_id_issued_at', case
               when b.worker_details->'national_id_issued_at'->>'state' = 'provided'
               then b.worker_details->'national_id_issued_at'->>'value' else null end,
             'phone', case
               when b.worker_details->'phone'->>'state' = 'provided'
               then b.worker_details->'phone'->>'value' else null end,
             'address', case
               when b.worker_details->'address'->>'state' = 'provided'
               then b.worker_details->'address'->>'value' else null end,
             'project_display', b.project_display,
             'first_work_date', pg_catalog.to_char(b.first_work_date, 'YYYY-MM-DD'),
             'labor_type_display', b.labor_type_display,
             'recruiter_display', b.recruiter_display,
             'provider_type', case
               when b.collaborator_id is not null then 'CTV'
               else public.recruitment_provider_type_display(b.provider_type)
             end,
             'collaborator_id', b.collaborator_id,
             'collaborator_display_name', b.collaborator_display_name,
             'worker_login_account_status', case
               when nc.cccd is null then 'Thiếu CCCD'
               when wa.worker_account_id is not null then 'Đã có tài khoản'
               else 'Chưa có tài khoản'
             end,
             'employment_status', b.employment_status,
             'leave_date', case when b.leave_date is null then null
               else pg_catalog.to_char(b.leave_date, 'YYYY-MM-DD') end,
             'leave_reason', b.leave_reason_text,
             'account_number', b.account_number,
             'bank_name', b.bank_name,
             'account_holder_name', b.account_holder_name,
             'payment_note', null,
             'general_note', b.general_note
           ) order by b.first_work_date desc, b.entry_id desc)
           from bounded b
           cross join lateral (
             select case
               when b.worker_details->'national_id'->>'state' = 'provided'
               then public.worker_account__internal_normalize_cccd(b.worker_details->'national_id'->>'value')
             end as cccd
           ) nc
           left join public.worker_accounts wa
             on wa.cccd_normalized = nc.cccd
            and wa.account_state in ('ACTIVE', 'LOCKED')
         ), '[]'::jsonb)
    into v_total, v_rows;

  v_filter_hash := public.direct_entry_payload_hash(
    pg_catalog.jsonb_build_object(
      'scope', p_scope,
      'project_id', p_project_id,
      'recruiter_id', p_recruiter_id,
      'employment_status', p_employment_status
    ) || pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
      'search', p_search,
      'first_work_date_from', p_first_work_date_from,
      'first_work_date_to', p_first_work_date_to,
      'provider_type', p_provider_type,
      'labor_type', p_labor_type
    ))
  );
  v_scope_kind := case
    when p_scope = 'recruited' then 'own'
    when p_scope = 'managed' then 'project'
    when p_scope = 'team' then 'team'
    else 'all'
  end;

  if v_total > 10000 then
    insert into public.direct_entry_audit_events (
      auth_subject, app_user_id, action, capability, resource_ref,
      scope_kind, outcome, denial_code, reason_id, changed_fields
    ) values (
      p_auth_subject, p_app_user_id, 'worker_export', null,
      'worker-export:' || p_scope || ':' || v_total::text || ':' || v_filter_hash,
      v_scope_kind, 'REJECTED', 'EXPORT_ROW_LIMIT_EXCEEDED', v_reason_id,
      array[]::text[]
    );
    return pg_catalog.jsonb_build_object('status', 'too_many_rows', 'limit', 10000);
  end if;

  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref,
    scope_kind, outcome, denial_code, reason_id, changed_fields
  ) values (
    p_auth_subject, p_app_user_id, 'worker_export', null,
    'worker-export:' || p_scope || ':' || v_total::text || ':' || v_filter_hash,
    v_scope_kind, 'ALLOW', null, v_reason_id, array[]::text[]
  );

  return pg_catalog.jsonb_build_object('status', 'ok', 'rows', v_rows);
end;
$function$;

revoke all on function public.direct_entry_export_workers(
  uuid, uuid, text, text, uuid, text, text, text, date, date, text, text
) from public, anon, authenticated, service_role;

grant execute on function public.direct_entry_export_workers(
  uuid, uuid, text, text, uuid, text, text, text, date, date, text, text
) to service_role;

-- Patch normal edit / change-request / read projection RPCs with fail-fast guards.
do $patch_cccd_lock_and_read_projection$
declare
  v_def text;
  v_updated text;
begin
  -- 1) direct_entry_privileged_edit
  v_def := replace(
    pg_get_functiondef('public.direct_entry_privileged_edit(uuid,uuid,uuid,integer,jsonb,text,text)'::regprocedure),
    chr(13) || chr(10),
    chr(10)
  );
  v_updated := replace(
    v_def,
$old$  end if;
  update public.direct_entries set$old$,
$new$  end if;
  if p_patch ? 'worker_details' then
    perform public.worker_account__internal_assert_entry_cccd_unchanged(
      p_entry_id, v_entry.worker_details, p_patch->'worker_details'
    );
  end if;
  update public.direct_entries set$new$
  );
  if v_updated = v_def then
    raise exception 'failed to patch direct_entry_privileged_edit for CCCD lock' using errcode = '55000';
  end if;
  execute v_updated;

  -- 2) direct_entry_create_change_request
  v_def := replace(
    pg_get_functiondef('public.direct_entry_create_change_request(uuid,uuid,jsonb,text,text)'::regprocedure),
    chr(13) || chr(10),
    chr(10)
  );
  v_updated := replace(
    v_def,
$old$    insert into public.direct_entry_change_request_items (
      request_id, entry_id, target_kind, expected_version, proposal
    ) values ($old$,
$new$    if v_item->>'target_kind' = 'ENTRY_FIELD'
       and (v_item->'proposal') ? 'worker_details' then
      perform public.worker_account__internal_assert_entry_cccd_unchanged(
        v_entry.entry_id, v_entry.worker_details, v_item->'proposal'->'worker_details'
      );
    end if;
    insert into public.direct_entry_change_request_items (
      request_id, entry_id, target_kind, expected_version, proposal
    ) values ($new$
  );
  if v_updated = v_def then
    raise exception 'failed to patch direct_entry_create_change_request for CCCD lock' using errcode = '55000';
  end if;
  execute v_updated;

  -- 3) direct_entry_apply_change_item
  v_def := replace(
    pg_get_functiondef('public.direct_entry_apply_change_item(uuid,uuid,uuid,public.direct_entries,text,jsonb,uuid)'::regprocedure),
    chr(13) || chr(10),
    chr(10)
  );
  v_updated := replace(
    v_def,
$old$    update public.direct_entries set
      project_id = v_target_project_id,$old$,
$new$    if p_proposal ? 'worker_details' then
      perform public.worker_account__internal_assert_entry_cccd_unchanged(
        p_entry.entry_id, p_entry.worker_details, p_proposal->'worker_details'
      );
    end if;
    update public.direct_entries set
      project_id = v_target_project_id,$new$
  );
  if v_updated = v_def then
    raise exception 'failed to patch direct_entry_apply_change_item for CCCD lock' using errcode = '55000';
  end if;
  execute v_updated;

  -- 4) direct_entry_read_projection
  v_def := replace(
    pg_get_functiondef('public.direct_entry_read_projection(uuid,uuid,uuid)'::regprocedure),
    chr(13) || chr(10),
    chr(10)
  );
  v_updated := replace(
    v_def,
$old$    'version', v_entry.version, 'scope_kind', v_scope,$old$,
$new$    'cccd_locked', public.worker_account__internal_entry_cccd_locked(p_entry_id),
    'version', v_entry.version, 'scope_kind', v_scope,$new$
  );
  if v_updated = v_def then
    raise exception 'failed to patch direct_entry_read_projection for cccd_locked' using errcode = '55000';
  end if;
  execute v_updated;
end
$patch_cccd_lock_and_read_projection$;

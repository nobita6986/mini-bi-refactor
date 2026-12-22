-- =============================================================================
-- Migration #379:
--   1. approval_admin_set_template_active_v1: allow Config Admin to enable or
--      hide non-system approval templates cleanly without deleting history.
--   2. approval_admin_delete_version_v1: allow Config Admin to delete DRAFT or
--      ARCHIVED workflow versions that have zero referencing approval_requests.
-- =============================================================================

begin;

create or replace function public.approval_admin_set_template_active_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_template_id uuid,
  p_active boolean
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_tpl public.approval_templates%rowtype;
  v_pub public.approval_workflow_versions%rowtype;
begin
  perform public.approval__internal_assert_config_admin(p_auth_subject, p_app_user_id);

  if p_template_id is null or p_active is null then
    raise exception 'APPROVAL_INPUT_INVALID' using errcode = '22023';
  end if;

  select t.*
    into v_tpl
    from public.approval_templates t
   where t.template_id = p_template_id
   for update;

  if not found then
    raise exception 'APPROVAL_TEMPLATE_NOT_FOUND' using errcode = '22023';
  end if;

  if p_active = false
     and v_tpl.code in ('WORKDAY_RECONCILIATION', 'WORKER_DISPUTE') then
    raise exception 'APPROVAL_TEMPLATE_SYSTEM_LOCKED' using errcode = '22023';
  end if;

  update public.approval_templates
     set active = p_active,
         updated_by_app_user_id = p_app_user_id,
         updated_at = v_now
   where template_id = v_tpl.template_id
   returning * into v_tpl;

  select v.*
    into v_pub
    from public.approval_workflow_versions v
   where v.template_id = v_tpl.template_id
     and v.status = 'PUBLISHED'
   order by v.version_number desc
   limit 1;

  return pg_catalog.jsonb_build_object(
    'template', pg_catalog.jsonb_build_object(
      'template_id', v_tpl.template_id,
      'code', v_tpl.code,
      'name', v_tpl.name,
      'description', v_tpl.description,
      'category', v_tpl.category,
      'requires_bod_approval', v_tpl.requires_bod_approval,
      'supports_settlement', v_tpl.supports_settlement,
      'supports_project_scope', v_tpl.supports_project_scope,
      'supports_branch_scope', v_tpl.supports_branch_scope,
      'requires_branch_scope', v_tpl.requires_branch_scope,
      'active', v_tpl.active,
      'published_version', case
        when v_pub.version_id is not null then pg_catalog.jsonb_build_object(
          'version_id', v_pub.version_id,
          'version_number', v_pub.version_number,
          'title', v_pub.title,
          'blueprint_json', v_pub.blueprint_json,
          'published_at', public.project_hub__internal_iso_utc(v_pub.published_at)
        )
        else null
      end,
      'created_at', public.project_hub__internal_iso_utc(v_tpl.created_at),
      'updated_at', public.project_hub__internal_iso_utc(v_tpl.updated_at)
    )
  );
end;
$function$;

revoke all on function public.approval_admin_set_template_active_v1(text, uuid, uuid, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.approval_admin_set_template_active_v1(text, uuid, uuid, boolean)
  to service_role;

create or replace function public.approval_admin_delete_version_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_template_id uuid,
  p_version_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_ver public.approval_workflow_versions%rowtype;
begin
  perform public.approval__internal_assert_config_admin(p_auth_subject, p_app_user_id);

  if p_template_id is null or p_version_id is null then
    raise exception 'APPROVAL_INPUT_INVALID' using errcode = '22023';
  end if;

  select v.*
    into v_ver
    from public.approval_workflow_versions v
   where v.version_id = p_version_id
     and v.template_id = p_template_id
   for update;

  if not found then
    raise exception 'APPROVAL_VERSION_NOT_FOUND' using errcode = '22023';
  end if;

  if v_ver.status = 'PUBLISHED' then
    raise exception 'APPROVAL_VERSION_PUBLISHED_CANNOT_DELETE' using errcode = '22023';
  end if;

  if exists (
    select 1
      from public.approval_requests r
     where r.workflow_version_id = v_ver.version_id
  ) then
    raise exception 'APPROVAL_VERSION_IN_USE' using errcode = '22023';
  end if;

  delete from public.approval_workflow_versions
   where version_id = v_ver.version_id;

  return pg_catalog.jsonb_build_object(
    'deleted', true,
    'version_id', v_ver.version_id,
    'version_number', v_ver.version_number
  );
end;
$function$;

revoke all on function public.approval_admin_delete_version_v1(text, uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.approval_admin_delete_version_v1(text, uuid, uuid, uuid)
  to service_role;

commit;

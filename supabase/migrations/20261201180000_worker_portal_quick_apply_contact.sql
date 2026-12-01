-- =============================================================================
-- Migration #277: Worker Portal Quick-Apply Verified Contact Reader
--
-- Returns the signed-in worker's display_name and latest verified episode
-- phone (plus masked display) strictly to service_role, bound to the verified
-- auth_subject/app_user_id session via worker_account__internal_assert_worker_session.
-- =============================================================================

begin;

create or replace function public.worker_portal_get_apply_contact(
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
  v_wa public.worker_accounts%rowtype;
  v_phone_raw text := null;
  v_phone_masked text := null;
  v_display_name text := null;
begin
  v_wa := public.worker_account__internal_assert_worker_session(p_auth_subject, p_app_user_id);

  select
    case
      when e.worker_details->'phone'->>'state' = 'provided'
        then nullif(pg_catalog.btrim(e.worker_details->'phone'->>'value'), '')
      else null
    end as phone_raw,
    coalesce(
      nullif(pg_catalog.btrim(v_wa.display_name), ''),
      nullif(pg_catalog.btrim(e.worker_details->>'display_name'), '')
    ) as resolved_name
    into v_phone_raw, v_display_name
    from public.worker_account_entry_links l
    join public.direct_entries e on e.entry_id = l.entry_id
    join public.direct_entry_submissions s on s.submission_id = e.submission_id
   where l.worker_account_id = v_wa.worker_account_id
     and l.link_state = 'VERIFIED'
     and s.state = 'SUBMITTED'
     and e.deleted_at is null
     and e.voided_at is null
   order by
     (
       e.worker_details->'phone'->>'state' = 'provided'
       and nullif(pg_catalog.btrim(e.worker_details->'phone'->>'value'), '') is not null
     ) desc,
     e.first_work_date desc nulls last,
     e.created_at desc,
     e.entry_id asc
   limit 1;

  v_display_name := coalesce(v_display_name, nullif(pg_catalog.btrim(v_wa.display_name), ''));
  if v_phone_raw is not null then
    v_phone_masked := public.worker_account__internal_mask_phone(v_phone_raw);
  end if;

  return pg_catalog.jsonb_build_object(
    'display_name', v_display_name,
    'phone_raw', v_phone_raw,
    'phone_masked', v_phone_masked
  );
end;
$function$;

revoke all on function public.worker_portal_get_apply_contact(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_get_apply_contact(uuid, uuid)
  to service_role;

do $postcheck$
declare
  v_sig text := 'public.worker_portal_get_apply_contact(uuid, uuid)';
  v_oid oid;
  v_proc_owner oid;
  v_base_owner_oid oid;
  v_base_owner name;
  v_rec record;
begin
  select c.relowner, r.rolname
    into v_base_owner_oid, v_base_owner
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entry_app_users'::pg_catalog.regclass;

  if v_base_owner is null or v_base_owner_oid is null then
    raise exception 'Worker quick-apply contact migration postcheck failed: base owner missing' using errcode = '55000';
  end if;

  v_oid := pg_catalog.to_regprocedure(v_sig);
  if v_oid is null then
    raise exception 'Worker quick-apply contact migration postcheck failed: missing RPC %', v_sig using errcode = '55000';
  end if;

  select p.proowner into v_proc_owner from pg_catalog.pg_proc p where p.oid = v_oid;
  if pg_catalog.pg_has_role(current_user, v_base_owner_oid, 'SET')
     and v_proc_owner is distinct from v_base_owner_oid then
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
    raise exception 'Worker quick-apply contact migration postcheck failed: definer/search_path invalid' using errcode = '55000';
  end if;

  if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
     or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
     or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
     or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
    raise exception 'Worker quick-apply contact migration postcheck failed: RPC ACL invalid' using errcode = '55000';
  end if;
end
$postcheck$;

commit;

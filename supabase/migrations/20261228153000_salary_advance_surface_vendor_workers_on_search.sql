-- =============================================================================
-- Migration #401: Surface Vendor-recruited workers in Salary Advance worker
-- search (when p_search is provided) with explicit WORKER_VENDOR_RECRUITED
-- ineligibility so QLDA immediately understands why they cannot advance salary.
--
-- Behavior:
--   - Browse mode (v_search IS NULL): continues excluding vendor-recruited
--     workers to keep the default browse list compact and relevant.
--   - Active search mode (v_search IS NOT NULL): includes matching vendor-
--     recruited workers in `salary_advance_list_project_workers` so the picker
--     can display them with red "Không đủ ĐK" + exact vendor reason
--     (`ineligible_reasons: ["WORKER_VENDOR_RECRUITED"]`, `is_eligible: false`)
--     instead of a misleading "Không tìm thấy NLĐ phù hợp".
--   - `salary_advance_create_request` remains strictly unchanged and continues
--     blocking vendor-recruited workers with SALARY_ADVANCE_WORKER_VENDOR_RECRUITED.
-- (append-only forward migration; strict LF; zero new RPCs; zero overloads)
-- =============================================================================

begin;

do $patch_list_workers_surface_vendor_search$
declare
  v_signature regprocedure :=
    'public.salary_advance_list_project_workers(uuid,uuid,text,text,text,integer)'::regprocedure;
  v_before_owner oid;
  v_before_acl aclitem[];
  v_before_secdef boolean;
  v_before_config text[];
  v_source text;
  v_definition text;
  v_next text;
  v_old text := $old$       and coalesce(e.provider_type, '') <> 'vendor'
       and not exists (
         select 1
           from public.recruiter_provider_memberships m
          where m.recruiter_id = e.recruiter_id
            and m.is_current = true
            and (m.provider_type = 'vendor' or m.vendor_id is not null)
       )$old$;
  v_new text := $new$       and (
         v_search is not null
         or (
           coalesce(e.provider_type, '') <> 'vendor'
           and not exists (
             select 1
               from public.recruiter_provider_memberships m
              where m.recruiter_id = e.recruiter_id
                and m.is_current = true
                and (m.provider_type = 'vendor' or m.vendor_id is not null)
           )
         )
       )$new$;
begin
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_signature;

  v_next := replace(v_source, E'\r\n', E'\n');

  if position('v_search is not null' || E'\n' || '         or (' in v_next) = 0 then
    if position(v_old in v_next) = 0 then
      raise exception 'VENDOR_SEARCH_SURFACE patch drift in salary_advance_list_project_workers'
        using errcode = '55000';
    end if;
    v_next := replace(v_next, v_old, v_new);
    execute replace(replace(v_definition, E'\r\n', E'\n'), replace(v_source, E'\r\n', E'\n'), v_next);
  end if;

  if not exists (
    select 1
      from pg_catalog.pg_proc p
     where p.oid = v_signature
       and p.proowner = v_before_owner
       and p.proacl is not distinct from v_before_acl
       and p.prosecdef is not distinct from v_before_secdef
       and p.proconfig is not distinct from v_before_config
  ) then
    raise exception 'VENDOR_SEARCH_SURFACE patch changed security metadata on salary_advance_list_project_workers'
      using errcode = '55000';
  end if;
end;
$patch_list_workers_surface_vendor_search$;

commit;

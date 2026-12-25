-- =============================================================================
-- Migration #387: Worker Bank Account QR Image (`BANK_QR`) Document Type &
--                 Salary Advance Bank QR Preview Context
--
-- Scope:
--   1. Extend `public.direct_entry_document_versions` constraints
--      (`document_type` and `storage_key`) to allow `'BANK_QR'` (JPEG/PNG image
--      of worker's bank / ZaloPay / MoMo transfer QR code).
--   2. Extend `public.direct_entry_document_staging` constraint (if present)
--      to allow `'BANK_QR'`.
--   3. Patch `public.direct_entry_reserve_document_direct_upload` in-place
--      (preserving owner, ACL, prosecdef, proconfig) to accept `'BANK_QR'`
--      (image-only, rejecting PDF).
--   4. Add internal helper `public.salary_advance__internal_resolve_worker_bank_qr`
--      and patch `public.salary_advance__internal_project_request_summary`
--      to include `worker_bank_qr` metadata on Salary Advance requests.
--   5. Add `service_role`-only RPC
--      `public.salary_advance_get_worker_bank_qr_context(uuid, uuid, uuid)`
--      so Accountants / BoD / PMs with request view access can stream the
--      private `BANK_QR` image securely from R2.
-- =============================================================================

-- 1. Extend `direct_entry_document_versions` check constraints for `BANK_QR`.
do $extend_doc_versions_bank_qr$
declare
  v_constraint record;
begin
  for v_constraint in
    select conname
      from pg_catalog.pg_constraint
     where conrelid = 'public.direct_entry_document_versions'::regclass
       and contype = 'c'
       and (
         pg_catalog.pg_get_constraintdef(oid) like '%document_type%'
         or pg_catalog.pg_get_constraintdef(oid) like '%storage_key%'
       )
  loop
    execute pg_catalog.format(
      'alter table public.direct_entry_document_versions drop constraint %I',
      v_constraint.conname
    );
  end loop;
end;
$extend_doc_versions_bank_qr$;

alter table public.direct_entry_document_versions
  add constraint direct_entry_document_versions_document_type_check
    check (document_type in (
      'CCCD_FRONT', 'CCCD_BACK', 'EMPLOYMENT_CONTRACT', 'WORKER_PORTRAIT', 'BANK_QR'
    )),
  add constraint direct_entry_document_versions_storage_key_check
    check (storage_key ~
      '^p1\.6/[0-9a-f-]{36}/(CCCD_FRONT|CCCD_BACK|EMPLOYMENT_CONTRACT|WORKER_PORTRAIT|BANK_QR)/[0-9]+/[0-9a-f-]{36}$');

-- 2. Extend `direct_entry_document_staging` check constraint if present.
do $extend_doc_staging_bank_qr$
declare
  v_constraint record;
begin
  if pg_catalog.to_regclass('public.direct_entry_document_staging') is not null then
    for v_constraint in
      select conname
        from pg_catalog.pg_constraint
       where conrelid = 'public.direct_entry_document_staging'::regclass
         and contype = 'c'
         and pg_catalog.pg_get_constraintdef(oid) like '%document_type%'
    loop
      execute pg_catalog.format(
        'alter table public.direct_entry_document_staging drop constraint %I',
        v_constraint.conname
      );
    end loop;

    alter table public.direct_entry_document_staging
      add constraint direct_entry_document_staging_document_type_check
        check (document_type in (
          'WORKER_PORTRAIT', 'CCCD_FRONT', 'CCCD_BACK', 'EMPLOYMENT_CONTRACT', 'BANK_QR'
        ));
  end if;
end;
$extend_doc_staging_bank_qr$;

-- 3. Patch `direct_entry_reserve_document_direct_upload` in-place to allow `BANK_QR` (image-only).
do $patch_reserve_document_bank_qr$
declare
  v_signature regprocedure :=
    'public.direct_entry_reserve_document_direct_upload(uuid,uuid,uuid,integer,text,text,bigint,text,text)'::regprocedure;
  v_before_owner oid;
  v_before_acl aclitem[];
  v_before_secdef boolean;
  v_before_config text[];
  v_source text;
  v_definition text;
  v_next text;
  v_old text := $old$  if p_document_type not in (
       'CCCD_FRONT', 'CCCD_BACK', 'EMPLOYMENT_CONTRACT', 'WORKER_PORTRAIT'
     )
     or (p_document_type = 'WORKER_PORTRAIT' and p_mime_type = 'application/pdf')$old$;
  v_new text := $new$  if p_document_type not in (
       'CCCD_FRONT', 'CCCD_BACK', 'EMPLOYMENT_CONTRACT', 'WORKER_PORTRAIT', 'BANK_QR'
     )
     or (p_document_type in ('WORKER_PORTRAIT', 'BANK_QR') and p_mime_type = 'application/pdf')$new$;
begin
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_signature;

  v_next := replace(v_source, E'\r\n', E'\n');

  if position('''BANK_QR''' in v_next) = 0 then
    if position(v_old in v_next) = 0 then
      raise exception 'BANK_QR patch drift in direct_entry_reserve_document_direct_upload'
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
    raise exception 'BANK_QR patch changed security metadata on direct_entry_reserve_document_direct_upload'
      using errcode = '55000';
  end if;
end;
$patch_reserve_document_bank_qr$;

-- 4. Internal helper: resolve latest validated `BANK_QR` for a worker entry/candidate
--    (direct candidate match first, falling back to latest sibling episode of same worker_id).
create or replace function public.salary_advance__internal_resolve_worker_bank_qr(
  p_worker_entry_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_entry public.direct_entries%rowtype;
  v_doc record;
begin
  if p_worker_entry_id is null then
    return null;
  end if;

  select e.*
    into v_entry
    from public.direct_entries e
   where e.entry_id = p_worker_entry_id;

  if not found then
    return null;
  end if;

  select cd.document_id,
         cd.version,
         cd.mime_type,
         cd.size_bytes,
         cd.updated_at
    into v_doc
    from public.direct_entry_current_documents cd
   where cd.candidate_id = v_entry.candidate_id
     and cd.document_type = 'BANK_QR'
     and cd.upload_status = 'READY'
     and cd.validation_status = 'VALIDATED'
     and cd.scan_status in ('CLEAN', 'NOT_REQUIRED')
   limit 1;

  if not found and v_entry.worker_id is not null then
    select cd.document_id,
           cd.version,
           cd.mime_type,
           cd.size_bytes,
           cd.updated_at
      into v_doc
      from public.direct_entries de2
      join public.direct_entry_current_documents cd
        on cd.candidate_id = de2.candidate_id
       and cd.document_type = 'BANK_QR'
     where de2.worker_id = v_entry.worker_id
       and de2.deleted_at is null
       and de2.voided_at is null
       and cd.upload_status = 'READY'
       and cd.validation_status = 'VALIDATED'
       and cd.scan_status in ('CLEAN', 'NOT_REQUIRED')
     order by cd.updated_at desc, cd.version desc
     limit 1;
  end if;

  if not found then
    return null;
  end if;

  return pg_catalog.jsonb_build_object(
    'document_id', v_doc.document_id,
    'version', v_doc.version,
    'mime_type', v_doc.mime_type,
    'size_bytes', v_doc.size_bytes
  );
end;
$function$;

revoke all on function public.salary_advance__internal_resolve_worker_bank_qr(uuid)
  from public, anon, authenticated, service_role;

-- Patch `salary_advance__internal_project_request_summary` in-place to include `worker_bank_qr`.
do $patch_project_summary_bank_qr$
declare
  v_signature regprocedure :=
    'public.salary_advance__internal_project_request_summary(public.salary_advance_requests,jsonb,uuid)'::regprocedure;
  v_before_owner oid;
  v_before_acl aclitem[];
  v_before_secdef boolean;
  v_before_config text[];
  v_source text;
  v_definition text;
  v_next text;
  v_old text := $old$    'worker_portrait', v_portrait,$old$;
  v_new text := $new$    'worker_portrait', v_portrait,
    'worker_bank_qr', public.salary_advance__internal_resolve_worker_bank_qr(p_req.worker_entry_id),$new$;
begin
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_signature;

  v_next := replace(v_source, E'\r\n', E'\n');

  if position('''worker_bank_qr''' in v_next) = 0 then
    if position(v_old in v_next) = 0 then
      raise exception 'worker_bank_qr patch drift in salary_advance__internal_project_request_summary'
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
    raise exception 'worker_bank_qr patch changed security metadata on salary_advance__internal_project_request_summary'
      using errcode = '55000';
  end if;
end;
$patch_project_summary_bank_qr$;

-- 5. Public `service_role`-only RPC: resolve private R2 context for worker's `BANK_QR`
--    Strictly enforces Salary Advance `can_view` authorization on the request.
create or replace function public.salary_advance_get_worker_bank_qr_context(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_request_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth jsonb;
  v_req public.salary_advance_requests%rowtype;
  v_access jsonb;
  v_entry public.direct_entries%rowtype;
  v_doc record;
begin
  v_auth := public.salary_advance__internal_resolve_authority(p_auth_subject, p_app_user_id);
  if not coalesce((v_auth->>'allowed')::boolean, false) then
    raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
      using errcode = '42501';
  end if;

  if p_request_id is null then
    raise exception 'SALARY_ADVANCE_REQUEST_INVALID'
      using errcode = '22023';
  end if;

  select r.*
    into v_req
    from public.salary_advance_requests r
   where r.request_id = p_request_id;

  if not found then
    raise exception 'SALARY_ADVANCE_REQUEST_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  v_access := public.salary_advance__internal_request_access(v_auth, p_app_user_id, v_req);
  if not coalesce((v_access->>'can_view')::boolean, false) then
    raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
      using errcode = '42501';
  end if;

  select e.*
    into v_entry
    from public.direct_entries e
   where e.entry_id = v_req.worker_entry_id;

  if not found then
    raise exception 'SALARY_ADVANCE_EVIDENCE_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  select cd.document_id,
         cd.version,
         dv.storage_key,
         cd.mime_type,
         cd.size_bytes,
         cd.checksum_sha256
    into v_doc
    from public.direct_entry_current_documents cd
    join public.direct_entry_document_versions dv
      on dv.document_id = cd.document_id
     and dv.candidate_id = cd.candidate_id
     and dv.document_type = 'BANK_QR'
   where cd.candidate_id = v_entry.candidate_id
     and cd.document_type = 'BANK_QR'
     and cd.upload_status = 'READY'
     and cd.validation_status = 'VALIDATED'
     and cd.scan_status in ('CLEAN', 'NOT_REQUIRED')
   limit 1;

  if not found and v_entry.worker_id is not null then
    select cd.document_id,
           cd.version,
           dv.storage_key,
           cd.mime_type,
           cd.size_bytes,
           cd.checksum_sha256
      into v_doc
      from public.direct_entries de2
      join public.direct_entry_current_documents cd
        on cd.candidate_id = de2.candidate_id
       and cd.document_type = 'BANK_QR'
      join public.direct_entry_document_versions dv
        on dv.document_id = cd.document_id
       and dv.candidate_id = cd.candidate_id
       and dv.document_type = 'BANK_QR'
     where de2.worker_id = v_entry.worker_id
       and de2.deleted_at is null
       and de2.voided_at is null
       and cd.upload_status = 'READY'
       and cd.validation_status = 'VALIDATED'
       and cd.scan_status in ('CLEAN', 'NOT_REQUIRED')
     order by cd.updated_at desc, cd.version desc
     limit 1;
  end if;

  if not found or v_doc.storage_key is null or v_doc.checksum_sha256 is null then
    raise exception 'SALARY_ADVANCE_EVIDENCE_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  return pg_catalog.jsonb_build_object(
    'request_id', v_req.request_id,
    'worker_entry_id', v_req.worker_entry_id,
    'document_id', v_doc.document_id,
    'version', v_doc.version,
    'storage_key', v_doc.storage_key,
    'mime_type', v_doc.mime_type,
    'size_bytes', v_doc.size_bytes,
    'checksum_sha256', v_doc.checksum_sha256
  );
end;
$function$;

revoke all on function public.salary_advance_get_worker_bank_qr_context(uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.salary_advance_get_worker_bank_qr_context(uuid, uuid, uuid)
  to service_role;

-- Align owner with `public.direct_entries` so BYPASSRLS/RLS posture stays identical.
do $align_bank_qr_owners$
declare
  v_base_owner_oid oid;
  v_base_owner name;
  v_fn pg_catalog.regprocedure;
  v_proc_owner_oid oid;
begin
  select c.relowner, r.rolname
    into v_base_owner_oid, v_base_owner
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entries'::pg_catalog.regclass;

  for v_fn, v_proc_owner_oid in
    select p.oid::pg_catalog.regprocedure, p.proowner
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname in (
         'salary_advance__internal_resolve_worker_bank_qr',
         'salary_advance_get_worker_bank_qr_context'
       )
  loop
    if v_proc_owner_oid is distinct from v_base_owner_oid
       and pg_catalog.pg_has_role(current_user, v_base_owner_oid, 'SET') then
      execute pg_catalog.format('alter function %s owner to %I', v_fn, v_base_owner);
    end if;
  end loop;
end;
$align_bank_qr_owners$;

-- 6. Patch `salary_advance_get_actor_context` in-place to include `request_creators`
--    (distinct `{ user_id, display_name }` of creators visible within actor scope)
--    so the UI can render a searchable "Người tạo phiếu ứng" filter.
do $patch_actor_context_request_creators$
declare
  v_signature regprocedure :=
    'public.salary_advance_get_actor_context(uuid,uuid)'::regprocedure;
  v_before_owner oid;
  v_before_acl aclitem[];
  v_before_secdef boolean;
  v_before_config text[];
  v_source text;
  v_definition text;
  v_next text;
  v_old text := $old$    'supervisory_projects', v_supervisory_projects,
    'authorization_date', v_auth->>'authorization_date'$old$;
  v_new text := $new$    'supervisory_projects', v_supervisory_projects,
    'request_creators', coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'user_id', c.created_by_user_id,
            'display_name', c.creator_name
          )
          order by c.creator_name asc, c.created_by_user_id asc
        )
          from (
            select distinct r.created_by_user_id,
                   public.salary_advance__internal_actor_display_name(r.created_by_user_id) as creator_name
              from public.salary_advance_requests r
             where r.created_by_user_id is not null
               and (
                 coalesce((v_auth->>'is_supervisory_viewer')::boolean, false)
                 or r.project_id = any(v_managed_ids)
                 or r.project_id = any(v_accountant_ids)
               )
          ) c
      ),
      '[]'::jsonb
    ),
    'authorization_date', v_auth->>'authorization_date'$new$;
begin
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_signature;

  v_next := replace(v_source, E'\r\n', E'\n');

  if position('''request_creators''' in v_next) = 0 then
    if position(v_old in v_next) = 0 then
      raise exception 'request_creators patch drift in salary_advance_get_actor_context'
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
    raise exception 'request_creators patch changed security metadata on salary_advance_get_actor_context'
      using errcode = '55000';
  end if;
end;
$patch_actor_context_request_creators$;

-- 7. Fuzzy / diacritic-insensitive & multi-identifier worker search for Salary Advance
--    Supports:
--      - Vietnamese diacritic-insensitive & multi-token partial names ("do hieu", "hieu", "do hoanh hieu")
--      - Canonical worker code (`worker_profiles.worker_code`, e.g. "NLD-0000867", "nld 867", "867")
--      - Worker code aliases (`worker_code_aliases.alias_code`)
--      - Episode employee code (`direct_entries.employee_code`, e.g. "hrp-2026-005676", "5676")
--      - Borrowed-ID holder name & borrowed CCCD digits (>= 4 digits)
--      - Worker's own CCCD digits or phone digits (>= 4 digits, server-side match only; never exposed)
--    Applied to BOTH `salary_advance_list_project_workers` and `salary_advance_list_requests`
--    so Web, Android, and iOS benefit immediately with full backward compatibility.

create or replace function public.salary_advance__internal_matches_worker_search(
  p_search text,
  p_employee_code text,
  p_worker_code text,
  p_display_name text,
  p_worker_id uuid,
  p_worker_details jsonb,
  p_worker_profile_phone text,
  p_is_borrowed_id boolean,
  p_borrowed_holder_full_name text,
  p_borrowed_holder_cccd_normalized text
)
returns boolean
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_search_trimmed text;
  v_search_lower text;
  v_search_norm text;
  v_search_compact text;
  v_search_digits text;
  v_haystack_norm text;
  v_haystack_compact text;
  v_token text;
  v_all_tokens_match boolean;
  v_own_cccd_digits text;
  v_entry_phone_digits text;
  v_profile_phone_digits text;
begin
  v_search_trimmed := pg_catalog.btrim(coalesce(p_search, ''));
  if v_search_trimmed = '' then
    return true;
  end if;

  v_search_lower := pg_catalog.lower(v_search_trimmed);

  -- 1. Direct case-insensitive substring match on raw identifiers & names
  if pg_catalog.strpos(pg_catalog.lower(coalesce(p_employee_code, '')), v_search_lower) > 0
     or pg_catalog.strpos(pg_catalog.lower(coalesce(p_worker_code, '')), v_search_lower) > 0
     or pg_catalog.strpos(pg_catalog.lower(coalesce(p_display_name, '')), v_search_lower) > 0
     or (
       coalesce(p_is_borrowed_id, false)
       and p_borrowed_holder_full_name is not null
       and pg_catalog.strpos(pg_catalog.lower(p_borrowed_holder_full_name), v_search_lower) > 0
     ) then
    return true;
  end if;

  -- 2. Diacritic-insensitive NFC-normalized compact & multi-token fuzzy match
  v_search_norm := public.salary_advance__internal_normalize_person_name(
    normalize(v_search_trimmed, NFC)
  );
  v_search_compact := pg_catalog.replace(v_search_norm, ' ', '');

  if v_search_norm <> '' then
    v_haystack_norm := public.salary_advance__internal_normalize_person_name(
      normalize(
        coalesce(p_display_name, '')
        || ' ' || coalesce(p_employee_code, '')
        || ' ' || coalesce(p_worker_code, '')
        || ' ' || case
          when coalesce(p_is_borrowed_id, false) then coalesce(p_borrowed_holder_full_name, '')
          else ''
        end,
        NFC
      )
    );
    v_haystack_compact := pg_catalog.replace(v_haystack_norm, ' ', '');

    if v_search_compact <> ''
       and pg_catalog.strpos(v_haystack_compact, v_search_compact) > 0 then
      return true;
    end if;

    v_all_tokens_match := true;
    foreach v_token in array pg_catalog.string_to_array(v_search_norm, ' ') loop
      if v_token <> '' and pg_catalog.strpos(v_haystack_norm, v_token) = 0 then
        v_all_tokens_match := false;
        exit;
      end if;
    end loop;
    if v_all_tokens_match then
      return true;
    end if;
  end if;

  -- 3. Active canonical worker code aliases
  if p_worker_id is not null and exists (
    select 1
      from public.worker_code_aliases wca
     where wca.worker_id = p_worker_id
       and wca.is_active
       and (
         pg_catalog.strpos(pg_catalog.lower(wca.alias_code), v_search_lower) > 0
         or (
           v_search_compact <> ''
           and pg_catalog.strpos(
             pg_catalog.replace(
               public.salary_advance__internal_normalize_person_name(normalize(wca.alias_code, NFC)),
               ' ',
               ''
             ),
             v_search_compact
           ) > 0
         )
       )
  ) then
    return true;
  end if;

  -- 4. Digits-only match (>= 4 digits): borrowed CCCD, own CCCD, entry phone, profile phone
  v_search_digits := nullif(pg_catalog.regexp_replace(v_search_trimmed, '[^0-9]+', '', 'g'), '');
  if v_search_digits is not null and pg_catalog.length(v_search_digits) >= 4 then
    if coalesce(p_is_borrowed_id, false)
       and p_borrowed_holder_cccd_normalized is not null
       and pg_catalog.strpos(p_borrowed_holder_cccd_normalized, v_search_digits) > 0 then
      return true;
    end if;

    if p_worker_details is not null
       and coalesce(p_worker_details->'national_id'->>'state', '') = 'provided' then
      v_own_cccd_digits := pg_catalog.regexp_replace(
        coalesce(p_worker_details->'national_id'->>'value', ''),
        '[^0-9]+',
        '',
        'g'
      );
      if v_own_cccd_digits <> '' and pg_catalog.strpos(v_own_cccd_digits, v_search_digits) > 0 then
        return true;
      end if;
    end if;

    if p_worker_details is not null
       and coalesce(p_worker_details->'phone'->>'state', '') = 'provided' then
      v_entry_phone_digits := pg_catalog.regexp_replace(
        coalesce(p_worker_details->'phone'->>'value', ''),
        '[^0-9]+',
        '',
        'g'
      );
      if v_entry_phone_digits <> '' and pg_catalog.strpos(v_entry_phone_digits, v_search_digits) > 0 then
        return true;
      end if;
    end if;

    if p_worker_profile_phone is not null then
      v_profile_phone_digits := pg_catalog.regexp_replace(p_worker_profile_phone, '[^0-9]+', '', 'g');
      if v_profile_phone_digits <> '' and pg_catalog.strpos(v_profile_phone_digits, v_search_digits) > 0 then
        return true;
      end if;
    end if;
  end if;

  return false;
end;
$function$;

revoke all on function public.salary_advance__internal_matches_worker_search(
  text, text, text, text, uuid, jsonb, text, boolean, text, text
)
  from public, anon, authenticated, service_role;

create or replace function public.salary_advance_list_project_workers(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_project_id text,
  p_search text default null,
  p_cursor text default null,
  p_page_size integer default 25
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth jsonb;
  v_managed_project_ids text[] := array[]::text[];
  v_today date;
  v_page_size integer;
  v_search text;
  v_cursor_code text := null;
  v_cursor_id uuid := null;
  v_items jsonb := '[]'::jsonb;
  v_total_fetched integer := 0;
  v_next_cursor text := null;
begin
  v_auth := public.salary_advance__internal_resolve_authority(p_auth_subject, p_app_user_id);

  if p_project_id is null or p_project_id !~ '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$' then
    raise exception 'SALARY_ADVANCE_PROJECT_INVALID'
      using errcode = '22023';
  end if;

  v_today := coalesce(
    (v_auth->>'authorization_date')::date,
    public.direct_entry_authorization_date()
  );

  if not public.salary_advance__internal_is_effective_project_manager(p_app_user_id, p_project_id, v_today) then
    raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
      using errcode = '42501';
  end if;

  v_managed_project_ids := array(
    select pg_catalog.jsonb_array_elements_text(coalesce(v_auth->'managed_project_ids', '[]'::jsonb))
  );

  v_page_size := coalesce(p_page_size, 25);
  if v_page_size < 1 or v_page_size > 100 then
    raise exception 'SALARY_ADVANCE_QUERY_INVALID'
      using errcode = '22023';
  end if;

  v_search := public.salary_advance__internal_validate_text(
    p_search,
    1,
    120,
    true,
    'SALARY_ADVANCE_QUERY_INVALID'
  );

  if p_cursor is not null and pg_catalog.btrim(p_cursor) <> '' then
    if p_cursor !~ '^[^|]+\|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'SALARY_ADVANCE_QUERY_INVALID'
        using errcode = '22023';
    end if;
    v_cursor_code := pg_catalog.split_part(p_cursor, '|', 1);
    v_cursor_id := pg_catalog.split_part(p_cursor, '|', 2)::uuid;
  end if;

  with eligible as (
    select e.entry_id as worker_entry_id,
           e.worker_id,
           wp.worker_code,
           wp.phone as worker_profile_phone,
           e.employee_code,
           e.worker_details,
           public.salary_advance__internal_worker_display_name(e.worker_details) as display_name,
           pg_catalog.to_char(e.first_work_date, 'YYYY-MM-DD') as first_work_date,
           (public.salary_advance__internal_resolve_worker_portrait(e.candidate_id) is not null) as has_portrait,
           e.is_borrowed_id,
           e.borrowed_holder_full_name,
           e.borrowed_holder_cccd_normalized
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
      left join public.worker_profiles wp
        on wp.worker_id = e.worker_id
     where e.project_id = p_project_id
       and e.deleted_at is null
       and e.voided_at is null
       and s.state = 'SUBMITTED'
       and coalesce(e.provider_type, '') <> 'vendor'
       and not exists (
         select 1
           from public.recruiter_provider_memberships m
          where m.recruiter_id = e.recruiter_id
            and m.is_current = true
            and (m.provider_type = 'vendor' or m.vendor_id is not null)
       )
  ),
  filtered as (
    select w.*
      from eligible w
     where (
       v_search is null
       or public.salary_advance__internal_matches_worker_search(
         v_search,
         w.employee_code,
         w.worker_code,
         w.display_name,
         w.worker_id,
         w.worker_details,
         w.worker_profile_phone,
         w.is_borrowed_id,
         w.borrowed_holder_full_name,
         w.borrowed_holder_cccd_normalized
       )
     )
       and (
         v_cursor_code is null
         or (w.employee_code, w.worker_entry_id::text) > (v_cursor_code, v_cursor_id::text)
       )
     order by w.employee_code asc, w.worker_entry_id asc
     limit v_page_size + 1
  ),
  trimmed as (
    select t.*,
           public.salary_advance__internal_evaluate_worker(t.worker_entry_id) as eval,
           public.salary_advance__internal_compute_worker_30d_summary(
             t.worker_entry_id,
             false,
             v_managed_project_ids,
             v_today
           ) as advance_30d_summary
      from (
        select *
          from filtered
         order by employee_code asc, worker_entry_id asc
         limit v_page_size
      ) t
  )
  select (select count(*)::integer from filtered),
         coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'worker_entry_id', t.worker_entry_id,
               'employee_code', t.employee_code,
               'worker_code', t.worker_code,
               'display_name', t.display_name,
               'first_work_date', t.first_work_date,
               'provider_type', coalesce(t.eval->>'provider_type', 'hrp'),
               'recruiter_display_name', t.eval->>'recruiter_display_name',
               'recruiter_code', t.eval->'recruiter_code',
               'has_portrait', t.has_portrait,
               'employment_status', t.eval->>'employment_status',
               'active_on_project_count', (t.eval->>'active_on_project_count')::integer,
               'has_duplicate_cccd', (t.eval->>'has_duplicate_cccd')::boolean,
               'is_eligible', (t.eval->>'is_eligible')::boolean,
               'ineligible_reasons', t.eval->'ineligible_reasons',
               'bank_transfer_eligible', (t.eval->>'bank_transfer_eligible')::boolean,
               'bank_ineligible_reason', t.eval->'bank_ineligible_reason',
               'is_borrowed_id', t.is_borrowed_id,
               'borrowed_holder_full_name', t.borrowed_holder_full_name,
               'borrowed_holder_cccd_masked', public.direct_entry__internal_mask_borrowed_cccd(t.borrowed_holder_cccd_normalized),
               'bank_account', case
                 when t.eval->'bank_account' is not null
                      and pg_catalog.jsonb_typeof(t.eval->'bank_account') = 'object' then
                   pg_catalog.jsonb_build_object(
                     'bank_id', t.eval->'bank_account'->'bank_id',
                     'institution_name', t.eval->'bank_account'->'institution_name',
                     'account_number', t.eval->'bank_account'->'account_number',
                     'account_number_masked', t.eval->'bank_account'->'account_number_masked',
                     'account_holder_name', t.eval->'bank_account'->'account_holder_name',
                     'has_bank_account', t.eval->'bank_account'->'has_bank_account',
                     'is_self_owned', t.eval->'bank_account'->'is_self_owned'
                   )
                 else null
               end,
               'advance_30d_summary', t.advance_30d_summary
             )
             order by t.employee_code asc, t.worker_entry_id asc
           ),
           '[]'::jsonb
         ),
         (
           select t2.employee_code || '|' || t2.worker_entry_id::text
             from trimmed t2
            order by t2.employee_code desc, t2.worker_entry_id desc
            limit 1
         )
    into v_total_fetched, v_items, v_next_cursor
    from trimmed t;

  return pg_catalog.jsonb_build_object(
    'project_id', p_project_id,
    'workers', v_items,
    'has_more', (v_total_fetched > v_page_size),
    'next_cursor', case when v_total_fetched > v_page_size then v_next_cursor else null end
  );
end;
$function$;

revoke all on function public.salary_advance_list_project_workers(uuid, uuid, text, text, text, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.salary_advance_list_project_workers(uuid, uuid, text, text, text, integer)
  to service_role;

create or replace function public.salary_advance_list_requests(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_queue text default null,
  p_project_id text default null,
  p_request_state text default null,
  p_evidence_review_state text default null,
  p_search text default null,
  p_cursor text default null,
  p_page_size integer default 25
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth jsonb;
  v_is_pm boolean;
  v_is_acct boolean;
  v_is_sup boolean;
  v_managed_ids text[];
  v_accountant_ids text[];
  v_queue text;
  v_page_size integer;
  v_search text;
  v_cursor_ts timestamptz := null;
  v_cursor_id uuid := null;
  v_total_fetched integer := 0;
  v_items jsonb := '[]'::jsonb;
  v_next_cursor text := null;
begin
  v_auth := public.salary_advance__internal_resolve_authority(p_auth_subject, p_app_user_id);
  if not coalesce((v_auth->>'allowed')::boolean, false) then
    raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
      using errcode = '42501';
  end if;

  v_is_pm := (v_auth->>'is_project_manager')::boolean;
  v_is_acct := (v_auth->>'is_project_accountant')::boolean;
  v_is_sup := (v_auth->>'is_supervisory_viewer')::boolean;
  v_managed_ids := array(select pg_catalog.jsonb_array_elements_text(v_auth->'managed_project_ids'));
  v_accountant_ids := array(select pg_catalog.jsonb_array_elements_text(v_auth->'accountant_project_ids'));

  v_queue := coalesce(nullif(pg_catalog.btrim(coalesce(p_queue, '')), ''), 'ALL');
  if v_queue not in ('ALL', 'PM', 'ACCOUNTANT', 'SUPERVISORY') then
    raise exception 'SALARY_ADVANCE_QUERY_INVALID'
      using errcode = '22023';
  end if;

  if v_queue = 'PM' and not v_is_pm then
    raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
      using errcode = '42501';
  end if;
  if v_queue = 'ACCOUNTANT' and not v_is_acct then
    raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
      using errcode = '42501';
  end if;
  if v_queue = 'SUPERVISORY' and not v_is_sup then
    raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
      using errcode = '42501';
  end if;

  if p_project_id is not null and pg_catalog.btrim(p_project_id) <> '' then
    if p_project_id !~ '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$' then
      raise exception 'SALARY_ADVANCE_PROJECT_INVALID'
        using errcode = '22023';
    end if;

    if v_queue = 'PM' and not (p_project_id = any(v_managed_ids)) then
      raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
        using errcode = '42501';
    elsif v_queue = 'ACCOUNTANT' and not (p_project_id = any(v_accountant_ids)) then
      raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
        using errcode = '42501';
    elsif v_queue = 'ALL'
          and not v_is_sup
          and not (p_project_id = any(v_managed_ids))
          and not (p_project_id = any(v_accountant_ids)) then
      raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
        using errcode = '42501';
    end if;
  end if;

  if p_request_state is not null
     and p_request_state not in (
       'OPEN',
       'NEEDS_INFO',
       'APPROVED',
       'REJECTED',
       'WITHDRAWN',
       'HANDLED_EXTERNALLY'
     ) then
    raise exception 'SALARY_ADVANCE_QUERY_INVALID'
      using errcode = '22023';
  end if;

  if p_evidence_review_state is not null
     and p_evidence_review_state not in (
       'NOT_UPLOADED',
       'PENDING_REVIEW',
       'REVIEWED',
       'RETAKE_REQUIRED'
     ) then
    raise exception 'SALARY_ADVANCE_QUERY_INVALID'
      using errcode = '22023';
  end if;

  v_page_size := coalesce(p_page_size, 25);
  if v_page_size < 1 or v_page_size > 100 then
    raise exception 'SALARY_ADVANCE_QUERY_INVALID'
      using errcode = '22023';
  end if;

  v_search := public.salary_advance__internal_validate_text(
    p_search,
    1,
    120,
    true,
    'SALARY_ADVANCE_QUERY_INVALID'
  );

  if p_cursor is not null and pg_catalog.btrim(p_cursor) <> '' then
    if p_cursor !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?Z\|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'SALARY_ADVANCE_QUERY_INVALID'
        using errcode = '22023';
    end if;
    v_cursor_ts := pg_catalog.split_part(p_cursor, '|', 1)::timestamptz;
    v_cursor_id := pg_catalog.split_part(p_cursor, '|', 2)::uuid;
  end if;

  with visible as (
    select r.*
      from public.salary_advance_requests r
      join public.direct_entries e
        on e.entry_id = r.worker_entry_id
      left join public.worker_profiles wp
        on wp.worker_id = e.worker_id
     where (
       (v_queue = 'PM' and r.created_by_user_id = p_app_user_id and r.project_id = any(v_managed_ids))
       or (v_queue = 'ACCOUNTANT' and r.project_id = any(v_accountant_ids))
       or (v_queue = 'SUPERVISORY' and v_is_sup)
       or (
         v_queue = 'ALL'
         and (
           v_is_sup
           or r.project_id = any(v_accountant_ids)
           or (r.created_by_user_id = p_app_user_id and r.project_id = any(v_managed_ids))
         )
       )
     )
       and (p_project_id is null or r.project_id = p_project_id)
       and (p_request_state is null or r.request_state = p_request_state)
       and (p_evidence_review_state is null or r.evidence_review_state = p_evidence_review_state)
       and (
         v_search is null
         or public.salary_advance__internal_matches_worker_search(
           v_search,
           e.employee_code,
           wp.worker_code,
           public.salary_advance__internal_worker_display_name(e.worker_details),
           e.worker_id,
           e.worker_details,
           wp.phone,
           e.is_borrowed_id,
           e.borrowed_holder_full_name,
           e.borrowed_holder_cccd_normalized
         )
       )
       and (
         v_cursor_ts is null
         or (r.last_activity_at, r.request_id::text) < (v_cursor_ts, v_cursor_id::text)
       )
     order by r.last_activity_at desc, r.request_id desc
     limit v_page_size + 1
  ),
  trimmed as (
    select *
      from visible
     order by last_activity_at desc, request_id desc
     limit v_page_size
  )
  select (select count(*)::integer from visible),
         coalesce(
           pg_catalog.jsonb_agg(
             public.salary_advance__internal_project_request_summary(t, v_auth, p_app_user_id)
             order by t.last_activity_at desc, t.request_id desc
           ),
           '[]'::jsonb
         ),
         (
           select pg_catalog.to_char(t2.last_activity_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
                  || '|' || t2.request_id::text
             from trimmed t2
            order by t2.last_activity_at asc, t2.request_id asc
            limit 1
         )
    into v_total_fetched, v_items, v_next_cursor
    from trimmed t;

  return pg_catalog.jsonb_build_object(
    'requests', v_items,
    'has_more', (v_total_fetched > v_page_size),
    'next_cursor', case when v_total_fetched > v_page_size then v_next_cursor else null end
  );
end;
$function$;

revoke all on function public.salary_advance_list_requests(uuid, uuid, text, text, text, text, text, text, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.salary_advance_list_requests(uuid, uuid, text, text, text, text, text, text, integer)
  to service_role;

-- Align owners of newly created/replaced fuzzy-search functions with `public.direct_entries`.
do $align_fuzzy_search_owners$
declare
  v_base_owner_oid oid;
  v_base_owner name;
  v_fn pg_catalog.regprocedure;
  v_proc_owner_oid oid;
begin
  select c.relowner, r.rolname
    into v_base_owner_oid, v_base_owner
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entries'::pg_catalog.regclass;

  for v_fn, v_proc_owner_oid in
    select p.oid::pg_catalog.regprocedure, p.proowner
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname in (
         'salary_advance__internal_matches_worker_search',
         'salary_advance_list_project_workers',
         'salary_advance_list_requests'
       )
  loop
    if v_proc_owner_oid is distinct from v_base_owner_oid
       and pg_catalog.pg_has_role(current_user, v_base_owner_oid, 'SET') then
      execute pg_catalog.format('alter function %s owner to %I', v_fn, v_base_owner);
    end if;
  end loop;
end;
$align_fuzzy_search_owners$;

-- =============================================================================
-- Migration #360: Worker Complaints Intake Refinements (Owner UAT PR #118)
-- =============================================================================
-- Forward-only migration layered on top of #359 (already applied on UAT):
--   1. Disallow category 'OTHER' on new complaint creation (keep table CHECK
--      untouched so any historical row continues to decode safely).
--   2. Lock deterministic routing on creation:
--        - PROJECT_MANAGER -> is_confidential_to_pm = true, routing_tier = 'HR_BOD_ONLY'
--        - ATTENDANCE / PAYROLL_ADVANCE / WORKPLACE_ENVIRONMENT -> false, 'PROJECT_AND_HR'
--      Client cannot override confidentiality flag on creation.
--   3. Auto-generate canonical complaint title server-side:
--        `<Tên NLĐ> - Khiếu nại <Loại>` (capped to 200 chars), ignoring client p_title.
--   4. Expand evidence photo limit from 3 to 10 (table CHECK + RPC validation).
-- =============================================================================

begin;

-- 1. Expand worker_complaint_photos sort_order check from 1..3 to 1..10
alter table public.worker_complaint_photos
  drop constraint worker_complaint_photos_sort_order_chk;

alter table public.worker_complaint_photos
  add constraint worker_complaint_photos_sort_order_chk
  check (sort_order between 1 and 10);

-- 2. Replace worker_portal_create_complaint_v1 (exact 10-param signature preserved)
create or replace function public.worker_portal_create_complaint_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_category text,
  p_title text,
  p_description text,
  p_entry_id uuid default null,
  p_is_confidential_to_pm boolean default false,
  p_photos jsonb default '[]'::jsonb,
  p_idempotency_key text default null,
  p_complaint_id uuid default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_wa public.worker_accounts%rowtype;
  v_worker_id uuid;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_idem text;
  v_category text;
  v_category_label text;
  v_worker_name text := null;
  v_entry_display_name text := null;
  v_title text;
  v_desc text;
  v_confidential boolean;
  v_routing_tier text;
  v_project_id text := null;
  v_photos jsonb := coalesce(p_photos, '[]'::jsonb);
  v_fingerprint text;
  v_existing public.worker_complaints%rowtype;
  v_inserted public.worker_complaints%rowtype;
  v_complaint_id uuid := coalesce(p_complaint_id, gen_random_uuid());
  v_seq bigint;
  v_code text;
  v_photo jsonb;
  v_photo_id uuid;
  v_sort_order integer;
  v_bucket text;
  v_key text;
  v_mime text;
  v_size integer;
  v_sha text;
  v_expected_key_re text;
begin
  v_wa := public.worker_account__internal_assert_worker_session(p_auth_subject, p_app_user_id);
  v_worker_id := coalesce(v_wa.worker_id, public.worker_portal__internal_resolve_worker_id(v_wa));

  if p_idempotency_key is null then
    raise exception 'WORKER_COMPLAINT_IDEMPOTENCY_INVALID' using errcode = '22023';
  end if;
  v_idem := pg_catalog.btrim(p_idempotency_key);
  if pg_catalog.char_length(v_idem) not between 16 and 128
     or v_idem !~ '^[A-Za-z0-9._:-]+$' then
    raise exception 'WORKER_COMPLAINT_IDEMPOTENCY_INVALID' using errcode = '22023';
  end if;

  -- Only the 4 active categories are permitted on new complaint creation ('OTHER' rejected)
  v_category := pg_catalog.upper(pg_catalog.btrim(coalesce(p_category, '')));
  if v_category not in ('ATTENDANCE', 'PAYROLL_ADVANCE', 'PROJECT_MANAGER', 'WORKPLACE_ENVIRONMENT') then
    raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
  end if;

  if p_description is null then
    raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
  end if;
  v_desc := pg_catalog.btrim(pg_catalog.regexp_replace(p_description, E'\r\n?', E'\n', 'g'));
  if pg_catalog.char_length(v_desc) not between 10 and 4000
     or v_desc ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]' then
    raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
  end if;

  if pg_catalog.jsonb_typeof(v_photos) <> 'array' then
    raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
  end if;
  if pg_catalog.jsonb_array_length(v_photos) > 10 then
    raise exception 'WORKER_COMPLAINT_TOO_MANY_PHOTOS' using errcode = '22023';
  end if;

  -- Deterministic routing: client cannot override p_is_confidential_to_pm
  v_confidential := (v_category = 'PROJECT_MANAGER');
  v_routing_tier := case when v_confidential then 'HR_BOD_ONLY' else 'PROJECT_AND_HR' end;

  if p_entry_id is not null then
    select e.project_id,
           nullif(pg_catalog.btrim(coalesce(e.worker_details->>'display_name', '')), '')
      into v_project_id, v_entry_display_name
      from public.worker_account_entry_links l
      join public.direct_entries e
        on e.entry_id = l.entry_id
       and e.deleted_at is null
       and e.voided_at is null
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
       and s.state = 'SUBMITTED'
     where l.worker_account_id = v_wa.worker_account_id
       and l.entry_id = p_entry_id
       and l.link_state = 'VERIFIED'
       and (v_wa.worker_id is null or e.worker_id = v_wa.worker_id);

    if not found then
      raise exception 'WORKER_COMPLAINT_ENTRY_INVALID' using errcode = '22023';
    end if;
  end if;

  -- Resolve canonical worker display name server-side (4-tier fallback)
  if v_worker_id is not null then
    select nullif(
             pg_catalog.btrim(pg_catalog.regexp_replace(coalesce(wp.display_name, ''), '[\x00-\x1F\x7F]+', ' ', 'g')),
             ''
           )
      into v_worker_name
      from public.worker_profiles wp
     where wp.worker_id = v_worker_id;
  end if;

  if v_worker_name is null and v_entry_display_name is not null then
    v_worker_name := nullif(
      pg_catalog.btrim(pg_catalog.regexp_replace(v_entry_display_name, '[\x00-\x1F\x7F]+', ' ', 'g')),
      ''
    );
  end if;

  if v_worker_name is null then
    select nullif(
             pg_catalog.btrim(
               pg_catalog.regexp_replace(coalesce(e.worker_details->>'display_name', ''), '[\x00-\x1F\x7F]+', ' ', 'g')
             ),
             ''
           )
      into v_worker_name
      from public.worker_account_entry_links l
      join public.direct_entries e
        on e.entry_id = l.entry_id
       and e.deleted_at is null
       and e.voided_at is null
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
       and s.state = 'SUBMITTED'
     where l.worker_account_id = v_wa.worker_account_id
       and l.link_state = 'VERIFIED'
     order by l.verified_at desc nulls last, e.created_at desc, e.entry_id desc
     limit 1;
  end if;

  if v_worker_name is null and v_wa.app_user_id is not null then
    select nullif(
             pg_catalog.btrim(pg_catalog.regexp_replace(coalesce(u.display_name, ''), '[\x00-\x1F\x7F]+', ' ', 'g')),
             ''
           )
      into v_worker_name
      from public.direct_entry_app_users u
     where u.app_user_id = v_wa.app_user_id;
  end if;

  v_worker_name := coalesce(v_worker_name, 'NLĐ');

  v_category_label := case v_category
    when 'ATTENDANCE' then 'Chấm công'
    when 'PAYROLL_ADVANCE' then 'Lương & Ứng lương'
    when 'PROJECT_MANAGER' then 'Quản lý dự án'
    when 'WORKPLACE_ENVIRONMENT' then 'Môi trường làm việc'
  end;

  v_title := pg_catalog.btrim(
    pg_catalog.left(v_worker_name || ' - Khiếu nại ' || v_category_label, 200)
  );

  v_fingerprint := pg_catalog.encode(
    pg_catalog.sha256(
      pg_catalog.convert_to(
        v_category || '|' || v_title || '|' || v_desc || '|'
          || coalesce(p_entry_id::text, '') || '|' || v_confidential::text,
        'UTF8'
      )
    ),
    'hex'
  );

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('worker_complaint:' || v_wa.worker_account_id::text || ':' || v_idem, 0)
  );

  select c.*
    into v_existing
    from public.worker_complaints c
   where c.worker_account_id = v_wa.worker_account_id
     and c.idempotency_key = v_idem;

  if found then
    if v_existing.request_fingerprint <> v_fingerprint then
      raise exception 'WORKER_COMPLAINT_IDEMPOTENCY_CONFLICT' using errcode = 'PT409';
    end if;
    return pg_catalog.jsonb_build_object(
      'idempotent_replay', true,
      'complaint', public.worker_portal__internal_complaint_detail_json(v_existing, 'WORKER')
    );
  end if;

  v_seq := pg_catalog.nextval('public.worker_complaint_code_seq');
  v_code := 'KN-'
    || pg_catalog.to_char(v_now at time zone 'Asia/Ho_Chi_Minh', 'YYYYMM')
    || '-'
    || pg_catalog.lpad(v_seq::text, greatest(4, pg_catalog.char_length(v_seq::text)), '0');

  insert into public.worker_complaints (
    complaint_id,
    complaint_code,
    worker_account_id,
    worker_id,
    entry_id,
    project_id,
    category,
    is_confidential_to_pm,
    routing_tier,
    title,
    description,
    status,
    version,
    idempotency_key,
    request_fingerprint,
    created_at,
    updated_at
  ) values (
    v_complaint_id,
    v_code,
    v_wa.worker_account_id,
    v_worker_id,
    p_entry_id,
    v_project_id,
    v_category,
    v_confidential,
    v_routing_tier,
    v_title,
    v_desc,
    'OPEN',
    1,
    v_idem,
    v_fingerprint,
    v_now,
    v_now
  )
  returning * into v_inserted;

  v_expected_key_re := '^(preview|production)/worker-complaints/'
    || pg_catalog.lower(v_wa.worker_account_id::text)
    || '/'
    || pg_catalog.lower(v_inserted.complaint_id::text)
    || '/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(jpg|png|webp)$';

  for v_photo in
    select elem from pg_catalog.jsonb_array_elements(v_photos) as elem
  loop
    if pg_catalog.jsonb_typeof(v_photo) <> 'object' then
      raise exception 'WORKER_COMPLAINT_PHOTO_INVALID' using errcode = '22023';
    end if;

    begin
      v_photo_id := nullif(pg_catalog.btrim(coalesce(v_photo->>'photo_id', '')), '')::uuid;
      v_sort_order := (v_photo->>'sort_order')::integer;
      v_size := (v_photo->>'size_bytes')::integer;
    exception
      when invalid_text_representation or numeric_value_out_of_range then
        raise exception 'WORKER_COMPLAINT_PHOTO_INVALID' using errcode = '22023';
    end;

    v_bucket := pg_catalog.btrim(coalesce(v_photo->>'storage_bucket', ''));
    v_key := pg_catalog.btrim(coalesce(v_photo->>'storage_key', ''));
    v_mime := pg_catalog.lower(pg_catalog.btrim(coalesce(v_photo->>'mime_type', '')));
    v_sha := pg_catalog.lower(pg_catalog.btrim(coalesce(v_photo->>'sha256', '')));

    if v_photo_id is null
       or v_sort_order is null or v_sort_order not between 1 and 10
       or v_bucket !~ '^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$'
       or v_key !~ v_expected_key_re
       or v_mime not in ('image/jpeg', 'image/png', 'image/webp')
       or v_size is null or v_size not between 1 and 10485760
       or v_sha !~ '^[0-9a-f]{64}$' then
      raise exception 'WORKER_COMPLAINT_PHOTO_INVALID' using errcode = '22023';
    end if;

    insert into public.worker_complaint_photos (
      photo_id,
      complaint_id,
      sort_order,
      storage_bucket,
      storage_key,
      mime_type,
      size_bytes,
      sha256,
      created_at
    ) values (
      v_photo_id,
      v_inserted.complaint_id,
      v_sort_order,
      v_bucket,
      v_key,
      v_mime,
      v_size,
      v_sha,
      v_now
    );
  end loop;

  return pg_catalog.jsonb_build_object(
    'idempotent_replay', false,
    'complaint', public.worker_portal__internal_complaint_detail_json(v_inserted, 'WORKER')
  );
end;
$function$;

revoke all on function public.worker_portal_create_complaint_v1(
  uuid, uuid, text, text, text, uuid, boolean, jsonb, text, uuid
) from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_create_complaint_v1(
  uuid, uuid, text, text, text, uuid, boolean, jsonb, text, uuid
) to service_role;

-- 3. Ownership alignment
do $owner_align$
declare
  v_base_owner_oid oid;
  v_base_owner name;
  v_sig constant text := 'public.worker_portal_create_complaint_v1(uuid, uuid, text, text, text, uuid, boolean, jsonb, text, uuid)';
  v_oid oid;
  v_proc_owner oid;
begin
  select c.relowner, r.rolname
    into v_base_owner_oid, v_base_owner
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entry_app_users'::pg_catalog.regclass;

  v_oid := pg_catalog.to_regprocedure(v_sig);
  if v_oid is null then
    raise exception 'Migration 360 owner_align failed: missing RPC %', v_sig using errcode = '55000';
  end if;

  select p.proowner into v_proc_owner from pg_catalog.pg_proc p where p.oid = v_oid;
  if v_base_owner is not null
     and pg_catalog.pg_has_role(current_user, v_base_owner_oid, 'SET')
     and v_proc_owner is distinct from v_base_owner_oid then
    execute pg_catalog.format('alter function %s owner to %I', v_sig, v_base_owner);
  end if;
end
$owner_align$;

-- 4. Fail-closed postcheck
do $postcheck$
declare
  v_sig constant text := 'public.worker_portal_create_complaint_v1(uuid, uuid, text, text, text, uuid, boolean, jsonb, text, uuid)';
  v_oid oid;
  v_rec record;
  v_condef text;
begin
  select pg_catalog.pg_get_constraintdef(con.oid)
    into v_condef
    from pg_catalog.pg_constraint con
   where con.conrelid = 'public.worker_complaint_photos'::pg_catalog.regclass
     and con.conname = 'worker_complaint_photos_sort_order_chk';

  if v_condef is null or v_condef not like '%10%' then
    raise exception 'Migration 360 postcheck failed: worker_complaint_photos_sort_order_chk invalid (%)' , coalesce(v_condef, 'NULL')
      using errcode = '55000';
  end if;

  select c.relrowsecurity, c.relforcerowsecurity,
         (select count(*)::integer from pg_catalog.pg_policy p where p.polrelid = c.oid) as pol_count
    into v_rec
    from pg_catalog.pg_class c
   where c.oid = 'public.worker_complaint_photos'::pg_catalog.regclass;

  if not v_rec.relrowsecurity or not v_rec.relforcerowsecurity or v_rec.pol_count <> 0 then
    raise exception 'Migration 360 postcheck failed: RLS invalid on worker_complaint_photos' using errcode = '55000';
  end if;

  if pg_catalog.has_table_privilege('public', 'public.worker_complaint_photos'::pg_catalog.regclass, 'SELECT, INSERT, UPDATE, DELETE')
     or pg_catalog.has_table_privilege('anon', 'public.worker_complaint_photos'::pg_catalog.regclass, 'SELECT, INSERT, UPDATE, DELETE')
     or pg_catalog.has_table_privilege('authenticated', 'public.worker_complaint_photos'::pg_catalog.regclass, 'SELECT, INSERT, UPDATE, DELETE')
     or pg_catalog.has_table_privilege('service_role', 'public.worker_complaint_photos'::pg_catalog.regclass, 'SELECT, INSERT, UPDATE, DELETE') then
    raise exception 'Migration 360 postcheck failed: table privileges leaked on worker_complaint_photos' using errcode = '55000';
  end if;

  v_oid := pg_catalog.to_regprocedure(v_sig);
  if v_oid is null then
    raise exception 'Migration 360 postcheck failed: missing RPC %', v_sig using errcode = '55000';
  end if;

  select p.prosecdef, p.proconfig
    into v_rec
    from pg_catalog.pg_proc p
   where p.oid = v_oid;

  if not coalesce(v_rec.prosecdef, false)
     or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[]))) then
    raise exception 'Migration 360 postcheck failed: definer/search_path invalid on %', v_sig using errcode = '55000';
  end if;

  if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
     or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
     or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
     or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
    raise exception 'Migration 360 postcheck failed: ACL invalid on %', v_sig using errcode = '55000';
  end if;
end
$postcheck$;

commit;

-- =============================================================================
-- Migration #408: Multi-Bill Support for Salary Advance Disbursement Batches
--
-- Problem addressed:
--   Disbursing Accountants often split a large disbursement batch across
--   multiple bank transfers or need to attach several payment slips / receipts
--   (up to 10 images) to one disbursement batch (`Bill gộp`).
--
-- Scope (forward-only, Group B RLS + FORCE RLS, +0 new RPCs; preserves
-- owner/ACL/SECDEF/config on all patched functions):
--   1. Create `public.salary_advance_disbursement_batch_bills` with RLS + FORCE
--      RLS, write-marker guard trigger, and zero grants to client roles.
--   2. Backfill existing single `bill_storage_key` rows from
--      `public.salary_advance_disbursement_batches` into the new table.
--   3. Patch in-place:
--      - `public.salary_advance_create_disbursement_batch`: also insert the
--        initial bill row when `v_has_bill` is true.
--      - `public.salary_advance_attach_disbursement_batch_bill`: append a new
--        bill row (enforcing max 10 bills per batch) while keeping the latest
--        bill summary columns on `salary_advance_disbursement_batches` synced.
--      - `public.salary_advance__internal_project_disbursement_batch`: expose
--        additive `bill_count` and `bills` array alongside legacy fields.
--      - `public.salary_advance__internal_project_request_summary`: expose
--        additive `bill_count` and `bills` array on `disbursement_batch`.
--      - `public.salary_advance_get_disbursement_batch_bill_context`: return
--        additive `bills` array alongside top-level latest bill metadata so
--        `GET .../bill?bill_id=<uuid>` can stream any attached bill privately.
-- =============================================================================

-- 1. Table + index + RLS + write-marker guard trigger
create table if not exists public.salary_advance_disbursement_batch_bills (
  bill_id uuid primary key default gen_random_uuid(),
  batch_id uuid not null
    references public.salary_advance_disbursement_batches(batch_id) on delete cascade,
  bill_storage_key text not null
    constraint salary_advance_disbursement_batch_bills_key_chk
    check (
      bill_storage_key ~ '^salary-advance/disbursement-batches/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/bill/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    ),
  bill_mime_type text not null
    constraint salary_advance_disbursement_batch_bills_mime_chk
    check (bill_mime_type in ('image/jpeg', 'image/png')),
  bill_size_bytes integer not null
    constraint salary_advance_disbursement_batch_bills_size_chk
    check (bill_size_bytes between 1 and 10485760),
  bill_checksum_sha256 text not null
    constraint salary_advance_disbursement_batch_bills_sha_chk
    check (bill_checksum_sha256 ~ '^[0-9a-f]{64}$'),
  uploaded_by_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  uploaded_at timestamptz not null default now(),
  constraint salary_advance_disbursement_batch_bills_batch_key_uniq
    unique (batch_id, bill_storage_key)
);

create index if not exists salary_advance_disbursement_batch_bills_batch_idx
  on public.salary_advance_disbursement_batch_bills (batch_id, uploaded_at asc, bill_id asc);

alter table public.salary_advance_disbursement_batch_bills enable row level security;
alter table public.salary_advance_disbursement_batch_bills force row level security;

revoke all on table public.salary_advance_disbursement_batch_bills
  from public, anon, authenticated, service_role;

drop trigger if exists salary_advance_disbursement_batch_bills_guard
  on public.salary_advance_disbursement_batch_bills;
create trigger salary_advance_disbursement_batch_bills_guard
  before insert or update or delete on public.salary_advance_disbursement_batch_bills
  for each row execute function public.salary_advance__internal_disbursement_batch_guard();

-- 2. Backfill existing single bills into the new table safely
do $backfill_sa_batch_bills$
begin
  perform pg_catalog.set_config('salary_advance.write_marker', 'on', true);

  insert into public.salary_advance_disbursement_batch_bills (
    batch_id,
    bill_storage_key,
    bill_mime_type,
    bill_size_bytes,
    bill_checksum_sha256,
    uploaded_by_user_id,
    uploaded_at
  )
  select b.batch_id,
         b.bill_storage_key,
         b.bill_mime_type,
         b.bill_size_bytes,
         b.bill_checksum_sha256,
         b.bill_uploaded_by_user_id,
         b.bill_uploaded_at
    from public.salary_advance_disbursement_batches b
   where b.bill_storage_key is not null
     and b.bill_mime_type is not null
     and b.bill_size_bytes is not null
     and b.bill_checksum_sha256 is not null
     and b.bill_uploaded_by_user_id is not null
     and b.bill_uploaded_at is not null
  on conflict (batch_id, bill_storage_key) do nothing;
end;
$backfill_sa_batch_bills$;

-- 3. Patch `salary_advance_create_disbursement_batch` in-place
do $patch_sa_create_batch_multi_bill$
declare
  v_sig regprocedure :=
    'public.salary_advance_create_disbursement_batch(uuid,uuid,uuid,uuid[],text,text,text,text,integer,text,text,text)'::regprocedure;
  v_before_owner oid;
  v_before_acl aclitem[];
  v_before_secdef boolean;
  v_before_config text[];
  v_source text;
  v_definition text;
  v_next text;
  v_old text := $old$  returning * into v_batch;

  v_disburse_note := pg_catalog.left($old$;
  v_new text := $new$  returning * into v_batch;

  if v_has_bill then
    insert into public.salary_advance_disbursement_batch_bills (
      batch_id,
      bill_storage_key,
      bill_mime_type,
      bill_size_bytes,
      bill_checksum_sha256,
      uploaded_by_user_id,
      uploaded_at
    )
    values (
      v_batch.batch_id,
      v_bill_key,
      v_bill_mime,
      v_bill_size,
      v_bill_sha,
      p_app_user_id,
      v_now
    )
    on conflict (batch_id, bill_storage_key) do nothing;
  end if;

  v_disburse_note := pg_catalog.left($new$;
begin
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_sig;

  v_next := replace(v_source, E'\r\n', E'\n');
  if position('salary_advance_disbursement_batch_bills' in v_next) = 0 then
    if position(v_old in v_next) = 0 then
      raise exception 'multi-bill patch drift in salary_advance_create_disbursement_batch'
        using errcode = '55000';
    end if;
    v_next := replace(v_next, v_old, v_new);
    execute replace(replace(v_definition, E'\r\n', E'\n'), replace(v_source, E'\r\n', E'\n'), v_next);
  end if;

  if not exists (
    select 1 from pg_catalog.pg_proc p
     where p.oid = v_sig
       and p.proowner = v_before_owner
       and p.proacl is not distinct from v_before_acl
       and p.prosecdef is not distinct from v_before_secdef
       and p.proconfig is not distinct from v_before_config
  ) then
    raise exception 'patch changed security metadata on salary_advance_create_disbursement_batch'
      using errcode = '55000';
  end if;
end;
$patch_sa_create_batch_multi_bill$;

-- 4. Patch `salary_advance_attach_disbursement_batch_bill` in-place (append up to 10 bills)
do $patch_sa_attach_batch_multi_bill$
declare
  v_sig regprocedure :=
    'public.salary_advance_attach_disbursement_batch_bill(uuid,uuid,uuid,text,text,integer,text)'::regprocedure;
  v_before_owner oid;
  v_before_acl aclitem[];
  v_before_secdef boolean;
  v_before_config text[];
  v_source text;
  v_definition text;
  v_next text;
  v_old text := $old$  perform pg_catalog.set_config('salary_advance.write_marker', 'on', true);

  update public.salary_advance_disbursement_batches
     set bill_storage_key = v_bill_key,
         bill_mime_type = v_bill_mime,
         bill_size_bytes = p_bill_size_bytes,
         bill_checksum_sha256 = v_bill_sha,
         bill_uploaded_at = v_now,
         bill_uploaded_by_user_id = p_app_user_id,
         updated_at = v_now
   where batch_id = v_batch.batch_id
   returning * into v_batch;$old$;
  v_new text := $new$  if (
    select count(*)
      from public.salary_advance_disbursement_batch_bills bb
     where bb.batch_id = v_batch.batch_id
  ) >= 10 then
    raise exception 'SALARY_ADVANCE_STATE_CONFLICT'
      using errcode = 'PT409';
  end if;

  perform pg_catalog.set_config('salary_advance.write_marker', 'on', true);

  insert into public.salary_advance_disbursement_batch_bills (
    batch_id,
    bill_storage_key,
    bill_mime_type,
    bill_size_bytes,
    bill_checksum_sha256,
    uploaded_by_user_id,
    uploaded_at
  )
  values (
    v_batch.batch_id,
    v_bill_key,
    v_bill_mime,
    p_bill_size_bytes,
    v_bill_sha,
    p_app_user_id,
    v_now
  )
  on conflict (batch_id, bill_storage_key) do nothing;

  update public.salary_advance_disbursement_batches
     set bill_storage_key = v_bill_key,
         bill_mime_type = v_bill_mime,
         bill_size_bytes = p_bill_size_bytes,
         bill_checksum_sha256 = v_bill_sha,
         bill_uploaded_at = v_now,
         bill_uploaded_by_user_id = p_app_user_id,
         updated_at = v_now
   where batch_id = v_batch.batch_id
   returning * into v_batch;$new$;
begin
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_sig;

  v_next := replace(v_source, E'\r\n', E'\n');
  if position('salary_advance_disbursement_batch_bills' in v_next) = 0 then
    if position(v_old in v_next) = 0 then
      raise exception 'multi-bill patch drift in salary_advance_attach_disbursement_batch_bill'
        using errcode = '55000';
    end if;
    v_next := replace(v_next, v_old, v_new);
    execute replace(replace(v_definition, E'\r\n', E'\n'), replace(v_source, E'\r\n', E'\n'), v_next);
  end if;

  if not exists (
    select 1 from pg_catalog.pg_proc p
     where p.oid = v_sig
       and p.proowner = v_before_owner
       and p.proacl is not distinct from v_before_acl
       and p.prosecdef is not distinct from v_before_secdef
       and p.proconfig is not distinct from v_before_config
  ) then
    raise exception 'patch changed security metadata on salary_advance_attach_disbursement_batch_bill'
      using errcode = '55000';
  end if;
end;
$patch_sa_attach_batch_multi_bill$;

-- 5. Patch `salary_advance__internal_project_disbursement_batch` in-place
do $patch_sa_project_batch_multi_bill$
declare
  v_sig regprocedure :=
    'public.salary_advance__internal_project_disbursement_batch(public.salary_advance_disbursement_batches,jsonb,uuid)'::regprocedure;
  v_before_owner oid;
  v_before_acl aclitem[];
  v_before_secdef boolean;
  v_before_config text[];
  v_source text;
  v_definition text;
  v_next text;
  v_old_decl text := $old$  v_items jsonb := '[]'::jsonb;
begin$old$;
  v_new_decl text := $new$  v_items jsonb := '[]'::jsonb;
  v_bills jsonb := '[]'::jsonb;
  v_bill_count integer := 0;
begin$new$;
  v_old_ret text := $old$  return pg_catalog.jsonb_build_object(
    'batch_id', p_batch.batch_id,$old$;
  v_new_ret text := $new$  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'bill_id', bb.bill_id,
               'bill_mime_type', bb.bill_mime_type,
               'bill_size_bytes', bb.bill_size_bytes,
               'uploaded_at', pg_catalog.to_char(bb.uploaded_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
               'uploaded_by_user_id', bb.uploaded_by_user_id,
               'uploaded_by_display_name', public.salary_advance__internal_actor_display_name(bb.uploaded_by_user_id)
             )
             order by bb.uploaded_at asc, bb.bill_id asc
           ),
           '[]'::jsonb
         ),
         count(*)::integer
    into v_bills, v_bill_count
    from public.salary_advance_disbursement_batch_bills bb
   where bb.batch_id = p_batch.batch_id;

  return pg_catalog.jsonb_build_object(
    'batch_id', p_batch.batch_id,$new$;
  v_old_has text := $old$    'has_bill', (p_batch.bill_storage_key is not null),$old$;
  v_new_has text := $new$    'has_bill', (v_bill_count > 0 or p_batch.bill_storage_key is not null),
    'bill_count', case
      when v_bill_count > 0 then v_bill_count
      when p_batch.bill_storage_key is not null then 1
      else 0
    end,
    'bills', v_bills,$new$;
begin
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_sig;

  v_next := replace(v_source, E'\r\n', E'\n');
  if position('salary_advance_disbursement_batch_bills' in v_next) = 0 then
    if position(v_old_decl in v_next) = 0
       or position(v_old_ret in v_next) = 0
       or position(v_old_has in v_next) = 0 then
      raise exception 'multi-bill patch drift in salary_advance__internal_project_disbursement_batch'
        using errcode = '55000';
    end if;
    v_next := replace(v_next, v_old_decl, v_new_decl);
    v_next := replace(v_next, v_old_ret, v_new_ret);
    v_next := replace(v_next, v_old_has, v_new_has);
    execute replace(replace(v_definition, E'\r\n', E'\n'), replace(v_source, E'\r\n', E'\n'), v_next);
  end if;

  if not exists (
    select 1 from pg_catalog.pg_proc p
     where p.oid = v_sig
       and p.proowner = v_before_owner
       and p.proacl is not distinct from v_before_acl
       and p.prosecdef is not distinct from v_before_secdef
       and p.proconfig is not distinct from v_before_config
  ) then
    raise exception 'patch changed security metadata on salary_advance__internal_project_disbursement_batch'
      using errcode = '55000';
  end if;
end;
$patch_sa_project_batch_multi_bill$;

-- 6. Patch `salary_advance__internal_project_request_summary` in-place
do $patch_sa_request_summary_batch_bills$
declare
  v_sig regprocedure :=
    'public.salary_advance__internal_project_request_summary(public.salary_advance_requests,jsonb,uuid)'::regprocedure;
  v_before_owner oid;
  v_before_acl aclitem[];
  v_before_secdef boolean;
  v_before_config text[];
  v_source text;
  v_definition text;
  v_next text;
  v_old text := $old$        'has_bill', (b.bill_storage_key is not null),
        'note', b.note,$old$;
  v_new text := $new$        'has_bill', (
          b.bill_storage_key is not null
          or exists (
            select 1
              from public.salary_advance_disbursement_batch_bills bb
             where bb.batch_id = b.batch_id
          )
        ),
        'bill_count', coalesce(
          (
            select count(*)::integer
              from public.salary_advance_disbursement_batch_bills bb
             where bb.batch_id = b.batch_id
          ),
          case when b.bill_storage_key is not null then 1 else 0 end
        ),
        'bills', coalesce(
          (
            select pg_catalog.jsonb_agg(
              pg_catalog.jsonb_build_object(
                'bill_id', bb.bill_id,
                'bill_mime_type', bb.bill_mime_type,
                'bill_size_bytes', bb.bill_size_bytes,
                'uploaded_at', pg_catalog.to_char(bb.uploaded_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
                'uploaded_by_user_id', bb.uploaded_by_user_id,
                'uploaded_by_display_name', public.salary_advance__internal_actor_display_name(bb.uploaded_by_user_id)
              )
              order by bb.uploaded_at asc, bb.bill_id asc
            )
              from public.salary_advance_disbursement_batch_bills bb
             where bb.batch_id = b.batch_id
          ),
          '[]'::jsonb
        ),
        'note', b.note,$new$;
begin
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_sig;

  v_next := replace(v_source, E'\r\n', E'\n');
  if position('salary_advance_disbursement_batch_bills' in v_next) = 0 then
    if position(v_old in v_next) = 0 then
      raise exception 'multi-bill patch drift in salary_advance__internal_project_request_summary'
        using errcode = '55000';
    end if;
    v_next := replace(v_next, v_old, v_new);
    execute replace(replace(v_definition, E'\r\n', E'\n'), replace(v_source, E'\r\n', E'\n'), v_next);
  end if;

  if not exists (
    select 1 from pg_catalog.pg_proc p
     where p.oid = v_sig
       and p.proowner = v_before_owner
       and p.proacl is not distinct from v_before_acl
       and p.prosecdef is not distinct from v_before_secdef
       and p.proconfig is not distinct from v_before_config
  ) then
    raise exception 'patch changed security metadata on salary_advance__internal_project_request_summary'
      using errcode = '55000';
  end if;
end;
$patch_sa_request_summary_batch_bills$;

-- 7. Patch `salary_advance_get_disbursement_batch_bill_context` in-place
do $patch_sa_get_batch_bill_ctx_multi$
declare
  v_sig regprocedure :=
    'public.salary_advance_get_disbursement_batch_bill_context(uuid,uuid,uuid)'::regprocedure;
  v_before_owner oid;
  v_before_acl aclitem[];
  v_before_secdef boolean;
  v_before_config text[];
  v_source text;
  v_definition text;
  v_next text;
  v_old text := $old$  return pg_catalog.jsonb_build_object(
    'batch_id', v_batch.batch_id,
    'storage_key', v_batch.bill_storage_key,
    'mime_type', v_batch.bill_mime_type,
    'size_bytes', v_batch.bill_size_bytes,
    'checksum_sha256', v_batch.bill_checksum_sha256
  );$old$;
  v_new text := $new$  return pg_catalog.jsonb_build_object(
    'batch_id', v_batch.batch_id,
    'storage_key', v_batch.bill_storage_key,
    'mime_type', v_batch.bill_mime_type,
    'size_bytes', v_batch.bill_size_bytes,
    'checksum_sha256', v_batch.bill_checksum_sha256,
    'bills', coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'bill_id', bb.bill_id,
            'storage_key', bb.bill_storage_key,
            'mime_type', bb.bill_mime_type,
            'size_bytes', bb.bill_size_bytes,
            'checksum_sha256', bb.bill_checksum_sha256
          )
          order by bb.uploaded_at asc, bb.bill_id asc
        )
          from public.salary_advance_disbursement_batch_bills bb
         where bb.batch_id = v_batch.batch_id
      ),
      '[]'::jsonb
    )
  );$new$;
begin
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_sig;

  v_next := replace(v_source, E'\r\n', E'\n');
  if position('salary_advance_disbursement_batch_bills' in v_next) = 0 then
    if position(v_old in v_next) = 0 then
      raise exception 'multi-bill patch drift in salary_advance_get_disbursement_batch_bill_context'
        using errcode = '55000';
    end if;
    v_next := replace(v_next, v_old, v_new);
    execute replace(replace(v_definition, E'\r\n', E'\n'), replace(v_source, E'\r\n', E'\n'), v_next);
  end if;

  if not exists (
    select 1 from pg_catalog.pg_proc p
     where p.oid = v_sig
       and p.proowner = v_before_owner
       and p.proacl is not distinct from v_before_acl
       and p.prosecdef is not distinct from v_before_secdef
       and p.proconfig is not distinct from v_before_config
  ) then
    raise exception 'patch changed security metadata on salary_advance_get_disbursement_batch_bill_context'
      using errcode = '55000';
  end if;
end;
$patch_sa_get_batch_bill_ctx_multi$;

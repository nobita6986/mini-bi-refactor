-- =============================================================================
-- Migration #393: Salary Advance Disbursement Batches (Gom chi & Gom bill)
--
-- Scope:
--   1. Create `public.salary_advance_disbursement_batch_seq`,
--      `public.salary_advance_disbursement_batches`, and
--      `public.salary_advance_disbursement_batch_items` with RLS + FORCE RLS,
--      dedicated write-marker guard trigger, and zero grants to client roles.
--   2. Extend `salary_advance_idempotency_action_chk` with
--      `'CREATE_DISBURSEMENT_BATCH'`.
--   3. Patch `public.salary_advance__internal_project_request_summary` in-place
--      to expose additive top-level `can_add_to_disbursement_batch` and
--      `disbursement_batch` while keeping `allowed_actions` exact 9 keys.
--   4. Create 7 `service_role`-only RPCs:
--      - `public.salary_advance_create_disbursement_batch`
--      - `public.salary_advance_list_disbursement_batches`
--      - `public.salary_advance_get_disbursement_batch`
--      - `public.salary_advance_update_disbursement_batch`
--      - `public.salary_advance_attach_disbursement_batch_bill`
--      - `public.salary_advance_get_disbursement_batch_bill_context`
--      - `public.salary_advance_delete_disbursement_batch`
-- =============================================================================

-- 1. Sequence, tables, RLS, write-marker trigger
create sequence if not exists public.salary_advance_disbursement_batch_seq
  start with 1
  increment by 1
  no minvalue
  no maxvalue
  cache 1;

revoke all on sequence public.salary_advance_disbursement_batch_seq
  from public, anon, authenticated, service_role;

create table if not exists public.salary_advance_disbursement_batches (
  batch_id uuid primary key default gen_random_uuid(),
  batch_code text not null unique
    constraint salary_advance_disbursement_batches_code_chk
    check (
      pg_catalog.char_length(pg_catalog.btrim(batch_code)) between 4 and 64
      and batch_code !~ '[\x00-\x1F\x7F]'
    ),
  recipient_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  recipient_display_name text not null
    constraint salary_advance_disbursement_batches_recipient_chk
    check (
      pg_catalog.char_length(pg_catalog.btrim(recipient_display_name)) between 1 and 200
      and recipient_display_name !~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
    ),
  total_amount_vnd bigint not null
    constraint salary_advance_disbursement_batches_total_chk
    check (total_amount_vnd > 0),
  request_count integer not null
    constraint salary_advance_disbursement_batches_count_chk
    check (request_count between 1 and 100),
  note text null
    constraint salary_advance_disbursement_batches_note_chk
    check (
      note is null
      or (
        pg_catalog.char_length(pg_catalog.btrim(note)) between 1 and 1000
        and note !~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
      )
    ),
  bill_storage_key text null
    constraint salary_advance_disbursement_batches_bill_key_chk
    check (
      bill_storage_key is null
      or bill_storage_key ~ '^salary-advance/disbursement-batches/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/bill/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    ),
  bill_mime_type text null
    constraint salary_advance_disbursement_batches_bill_mime_chk
    check (
      bill_mime_type is null
      or bill_mime_type in ('image/jpeg', 'image/png')
    ),
  bill_size_bytes integer null
    constraint salary_advance_disbursement_batches_bill_size_chk
    check (
      bill_size_bytes is null
      or bill_size_bytes between 1 and 10485760
    ),
  bill_checksum_sha256 text null
    constraint salary_advance_disbursement_batches_bill_sha_chk
    check (
      bill_checksum_sha256 is null
      or bill_checksum_sha256 ~ '^[0-9a-f]{64}$'
    ),
  bill_uploaded_at timestamptz null,
  bill_uploaded_by_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  disbursed_by_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  disbursed_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint salary_advance_disbursement_batches_bill_tuple_chk check (
    (
      bill_storage_key is null
      and bill_mime_type is null
      and bill_size_bytes is null
      and bill_checksum_sha256 is null
      and bill_uploaded_at is null
      and bill_uploaded_by_user_id is null
    )
    or (
      bill_storage_key is not null
      and bill_mime_type is not null
      and bill_size_bytes is not null
      and bill_checksum_sha256 is not null
      and bill_uploaded_at is not null
      and bill_uploaded_by_user_id is not null
    )
  )
);

create table if not exists public.salary_advance_disbursement_batch_items (
  batch_id uuid not null
    references public.salary_advance_disbursement_batches(batch_id) on delete cascade,
  request_id uuid not null unique
    references public.salary_advance_requests(request_id) on delete restrict,
  amount_vnd bigint not null
    constraint salary_advance_disbursement_batch_items_amount_chk
    check (amount_vnd > 0),
  created_at timestamptz not null default now(),
  primary key (batch_id, request_id)
);

create index if not exists salary_advance_disbursement_batches_disbursed_at_idx
  on public.salary_advance_disbursement_batches (disbursed_at desc, batch_id desc);

create index if not exists salary_advance_disbursement_batches_recipient_idx
  on public.salary_advance_disbursement_batches (recipient_user_id)
  where recipient_user_id is not null;

create index if not exists salary_advance_disbursement_batch_items_batch_idx
  on public.salary_advance_disbursement_batch_items (batch_id, created_at asc);

alter table public.salary_advance_disbursement_batches enable row level security;
alter table public.salary_advance_disbursement_batches force row level security;

alter table public.salary_advance_disbursement_batch_items enable row level security;
alter table public.salary_advance_disbursement_batch_items force row level security;

revoke all on table
  public.salary_advance_disbursement_batches,
  public.salary_advance_disbursement_batch_items
from public, anon, authenticated, service_role;

create or replace function public.salary_advance__internal_disbursement_batch_guard()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if coalesce(pg_catalog.current_setting('salary_advance.write_marker', true), '') <> 'on' then
    raise exception 'SALARY_ADVANCE_DIRECT_WRITE_FORBIDDEN'
      using errcode = '42501';
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$function$;

revoke all on function public.salary_advance__internal_disbursement_batch_guard()
  from public, anon, authenticated, service_role;

do $attach_batch_guards$
begin
  if not exists (
    select 1
      from pg_catalog.pg_trigger
     where tgrelid = 'public.salary_advance_disbursement_batches'::regclass
       and tgname = 'salary_advance_disbursement_batches_write_guard'
  ) then
    create trigger salary_advance_disbursement_batches_write_guard
      before insert or update or delete on public.salary_advance_disbursement_batches
      for each row execute function public.salary_advance__internal_disbursement_batch_guard();
  end if;

  if not exists (
    select 1
      from pg_catalog.pg_trigger
     where tgrelid = 'public.salary_advance_disbursement_batch_items'::regclass
       and tgname = 'salary_advance_disbursement_batch_items_write_guard'
  ) then
    create trigger salary_advance_disbursement_batch_items_write_guard
      before insert or update or delete on public.salary_advance_disbursement_batch_items
      for each row execute function public.salary_advance__internal_disbursement_batch_guard();
  end if;
end;
$attach_batch_guards$;

-- 2. Extend idempotency action constraint
alter table public.salary_advance_idempotency
  drop constraint if exists salary_advance_idempotency_action_chk;

alter table public.salary_advance_idempotency
  add constraint salary_advance_idempotency_action_chk
    check (
      action in (
        'CREATE_REQUEST',
        'POST_MESSAGE',
        'REQUEST_INFO',
        'PROVIDE_INFO',
        'APPROVE_REQUEST',
        'REJECT_REQUEST',
        'WITHDRAW_REQUEST',
        'MARK_HANDLED_EXTERNALLY',
        'CONFIRM_DISBURSED',
        'ADMIN_EDIT_REQUEST',
        'CREATE_DISBURSEMENT_BATCH',
        'RESERVE_EVIDENCE',
        'FINALIZE_EVIDENCE',
        'REVIEW_EVIDENCE'
      )
    );

-- 3. Internal helper to check view/manage permissions & project a batch payload
create or replace function public.salary_advance__internal_disbursement_batch_access(
  p_batch public.salary_advance_disbursement_batches,
  p_auth jsonb,
  p_app_user_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_is_sup boolean := coalesce((p_auth->>'is_supervisory_viewer')::boolean, false);
  v_is_disbursing boolean := coalesce((p_auth->>'is_disbursing_accountant')::boolean, false);
  v_accountant_ids text[];
  v_has_acct_project boolean := false;
  v_has_pm_item boolean := false;
  v_is_creator boolean := (p_batch.disbursed_by_user_id = p_app_user_id);
  v_is_recipient boolean := (p_batch.recipient_user_id = p_app_user_id);
  v_can_view boolean := false;
  v_can_manage boolean := false;
  v_can_view_all_items boolean := false;
begin
  select coalesce(array_agg(x), array[]::text[])
    into v_accountant_ids
    from pg_catalog.jsonb_array_elements_text(coalesce(p_auth->'accountant_project_ids', '[]'::jsonb)) x;

  if coalesce(pg_catalog.array_length(v_accountant_ids, 1), 0) > 0 then
    select exists (
      select 1
        from public.salary_advance_disbursement_batch_items bi
        join public.salary_advance_requests r
          on r.request_id = bi.request_id
       where bi.batch_id = p_batch.batch_id
         and r.project_id = any(v_accountant_ids)
    ) into v_has_acct_project;
  end if;

  select exists (
    select 1
      from public.salary_advance_disbursement_batch_items bi
      join public.salary_advance_requests r
        on r.request_id = bi.request_id
     where bi.batch_id = p_batch.batch_id
       and r.created_by_user_id = p_app_user_id
  ) into v_has_pm_item;

  v_can_manage := v_is_sup or v_is_disbursing or v_is_creator or v_has_acct_project;
  v_can_view_all_items := v_can_manage;
  v_can_view := v_can_manage or v_is_recipient or v_has_pm_item;

  return pg_catalog.jsonb_build_object(
    'can_view', v_can_view,
    'can_manage', v_can_manage,
    'can_view_all_items', v_can_view_all_items
  );
end;
$function$;

revoke all on function public.salary_advance__internal_disbursement_batch_access(
  public.salary_advance_disbursement_batches,
  jsonb,
  uuid
) from public, anon, authenticated, service_role;

create or replace function public.salary_advance__internal_project_disbursement_batch(
  p_batch public.salary_advance_disbursement_batches,
  p_auth jsonb,
  p_app_user_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_can_view_all boolean;
  v_items jsonb := '[]'::jsonb;
begin
  v_access := public.salary_advance__internal_disbursement_batch_access(
    p_batch,
    p_auth,
    p_app_user_id
  );
  v_can_view_all := coalesce((v_access->>'can_view_all_items')::boolean, false);

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'request_id', r.request_id,
               'project_id', r.project_id,
               'project_display_name', coalesce(pr.display_name, r.project_id),
               'worker_entry_id', r.worker_entry_id,
               'worker_employee_code', e.employee_code,
               'worker_display_name', public.salary_advance__internal_worker_display_name(e.worker_details),
               'payment_method', coalesce(r.payment_method, 'CASH'),
               'initial_content', r.initial_content,
               'created_by_user_id', r.created_by_user_id,
               'created_by_display_name', public.salary_advance__internal_actor_display_name(r.created_by_user_id),
               'amount_vnd', bi.amount_vnd::text,
               'request_state', r.request_state,
               'evidence_review_state', r.evidence_review_state,
               'disbursed_at', case
                 when r.disbursed_at is not null
                   then pg_catalog.to_char(r.disbursed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
                 else null
               end,
               'created_at', pg_catalog.to_char(r.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
             )
             order by r.created_at asc, r.request_id asc
           ),
           '[]'::jsonb
         )
    into v_items
    from public.salary_advance_disbursement_batch_items bi
    join public.salary_advance_requests r
      on r.request_id = bi.request_id
    join public.direct_entries e
      on e.entry_id = r.worker_entry_id
    left join public.direct_entry_projects pr
      on pr.project_id = r.project_id
   where bi.batch_id = p_batch.batch_id
     and (
       v_can_view_all
       or p_batch.recipient_user_id = p_app_user_id
       or r.created_by_user_id = p_app_user_id
     );

  return pg_catalog.jsonb_build_object(
    'batch_id', p_batch.batch_id,
    'batch_code', p_batch.batch_code,
    'recipient_user_id', p_batch.recipient_user_id,
    'recipient_display_name', p_batch.recipient_display_name,
    'total_amount_vnd', p_batch.total_amount_vnd::text,
    'request_count', p_batch.request_count,
    'note', p_batch.note,
    'has_bill', (p_batch.bill_storage_key is not null),
    'bill_mime_type', p_batch.bill_mime_type,
    'bill_size_bytes', p_batch.bill_size_bytes,
    'bill_uploaded_at', case
      when p_batch.bill_uploaded_at is not null
        then pg_catalog.to_char(p_batch.bill_uploaded_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      else null
    end,
    'bill_uploaded_by_user_id', p_batch.bill_uploaded_by_user_id,
    'bill_uploaded_by_display_name', case
      when p_batch.bill_uploaded_by_user_id is not null
        then public.salary_advance__internal_actor_display_name(p_batch.bill_uploaded_by_user_id)
      else null
    end,
    'disbursed_by_user_id', p_batch.disbursed_by_user_id,
    'disbursed_by_display_name', public.salary_advance__internal_actor_display_name(p_batch.disbursed_by_user_id),
    'disbursed_at', pg_catalog.to_char(p_batch.disbursed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'created_at', pg_catalog.to_char(p_batch.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'updated_at', pg_catalog.to_char(p_batch.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'can_manage', coalesce((v_access->>'can_manage')::boolean, false),
    'items', v_items
  );
end;
$function$;

revoke all on function public.salary_advance__internal_project_disbursement_batch(
  public.salary_advance_disbursement_batches,
  jsonb,
  uuid
) from public, anon, authenticated, service_role;

-- 4. Patch `salary_advance__internal_project_request_summary` in-place
do $patch_sa_project_summary_disbursement_batch$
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
  v_old text := $old$    'updated_at', pg_catalog.to_char(p_req.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
  );$old$;
  v_new text := $new$    'updated_at', pg_catalog.to_char(p_req.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
  ) || pg_catalog.jsonb_build_object(
    'can_add_to_disbursement_batch', (
      (
        coalesce((v_access->>'is_assigned_project_accountant')::boolean, false)
        or coalesce((v_access->>'can_act_as_disburser')::boolean, false)
      )
      and p_req.created_by_user_id is distinct from p_app_user_id
      and p_req.request_state = 'APPROVED'
      and not exists (
        select 1
          from public.salary_advance_disbursement_batch_items sbi
         where sbi.request_id = p_req.request_id
      )
    ),
    'disbursement_batch', (
      select pg_catalog.jsonb_build_object(
        'batch_id', b.batch_id,
        'batch_code', b.batch_code,
        'recipient_user_id', b.recipient_user_id,
        'recipient_display_name', b.recipient_display_name,
        'total_amount_vnd', b.total_amount_vnd::text,
        'request_count', b.request_count,
        'has_bill', (b.bill_storage_key is not null),
        'note', b.note,
        'disbursed_by_user_id', b.disbursed_by_user_id,
        'disbursed_by_display_name', public.salary_advance__internal_actor_display_name(b.disbursed_by_user_id),
        'disbursed_at', pg_catalog.to_char(b.disbursed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      )
      from public.salary_advance_disbursement_batch_items bi
      join public.salary_advance_disbursement_batches b
        on b.batch_id = bi.batch_id
     where bi.request_id = p_req.request_id
     limit 1
    )
  );$new$;
begin
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_sig;

  v_next := replace(v_source, E'\r\n', E'\n');
  if position('''disbursement_batch''' in v_next) = 0 then
    if position(v_old in v_next) = 0 then
      raise exception 'disbursement_batch patch drift in salary_advance__internal_project_request_summary'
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
$patch_sa_project_summary_disbursement_batch$;

-- 5. RPC 1: Create Disbursement Batch
create or replace function public.salary_advance_create_disbursement_batch(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_batch_id uuid,
  p_request_ids uuid[],
  p_recipient_display_name text,
  p_note text,
  p_bill_storage_key text,
  p_bill_mime_type text,
  p_bill_size_bytes integer,
  p_bill_checksum_sha256 text,
  p_idempotency_key text,
  p_request_fingerprint text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth jsonb;
  v_is_disbursing boolean;
  v_is_project_acct boolean;
  v_accountant_ids text[];
  v_idem_key text;
  v_fingerprint text;
  v_existing_idem public.salary_advance_idempotency%rowtype;
  v_clean_ids uuid[];
  v_req_count integer;
  v_found_count integer := 0;
  v_total_amount bigint := 0;
  v_distinct_creators uuid[];
  v_recipient_user_id uuid := null;
  v_recipient_name text;
  v_note text;
  v_has_bill boolean := false;
  v_bill_key text := null;
  v_bill_mime text := null;
  v_bill_size integer := null;
  v_bill_sha text := null;
  v_now timestamptz := now();
  v_batch_id uuid;
  v_batch_code text;
  v_batch public.salary_advance_disbursement_batches%rowtype;
  v_req public.salary_advance_requests%rowtype;
  v_next_seq integer;
  v_disburse_note text;
  v_payload jsonb;
begin
  v_auth := public.salary_advance__internal_resolve_authority(p_auth_subject, p_app_user_id);
  v_is_disbursing := coalesce((v_auth->>'is_disbursing_accountant')::boolean, false);
  v_is_project_acct := coalesce((v_auth->>'is_project_accountant')::boolean, false);

  if not (v_is_disbursing or v_is_project_acct) then
    raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
      using errcode = '42501';
  end if;

  select coalesce(array_agg(x), array[]::text[])
    into v_accountant_ids
    from pg_catalog.jsonb_array_elements_text(coalesce(v_auth->'accountant_project_ids', '[]'::jsonb)) x;

  v_idem_key := public.salary_advance__internal_validate_text(
    p_idempotency_key,
    8,
    128,
    false,
    'SALARY_ADVANCE_IDEMPOTENCY_INVALID'
  );
  v_fingerprint := public.salary_advance__internal_validate_text(
    p_request_fingerprint,
    16,
    512,
    false,
    'SALARY_ADVANCE_IDEMPOTENCY_INVALID'
  );

  if p_request_ids is null or coalesce(pg_catalog.array_length(p_request_ids, 1), 0) not between 1 and 100 then
    raise exception 'SALARY_ADVANCE_REQUEST_INVALID'
      using errcode = '22023';
  end if;

  if exists (select 1 from unnest(p_request_ids) u(id) where u.id is null) then
    raise exception 'SALARY_ADVANCE_REQUEST_INVALID'
      using errcode = '22023';
  end if;

  select array_agg(distinct u.id order by u.id asc)
    into v_clean_ids
    from unnest(p_request_ids) u(id);

  v_req_count := coalesce(pg_catalog.array_length(v_clean_ids, 1), 0);
  if v_req_count <> pg_catalog.array_length(p_request_ids, 1) then
    raise exception 'SALARY_ADVANCE_REQUEST_INVALID'
      using errcode = '22023';
  end if;

  v_note := public.salary_advance__internal_validate_text(
    p_note,
    1,
    1000,
    true,
    'SALARY_ADVANCE_NOTE_INVALID'
  );

  v_recipient_name := public.salary_advance__internal_validate_text(
    p_recipient_display_name,
    1,
    200,
    true,
    'SALARY_ADVANCE_NOTE_INVALID'
  );

  if p_bill_storage_key is not null
     or p_bill_mime_type is not null
     or p_bill_size_bytes is not null
     or p_bill_checksum_sha256 is not null then
    v_bill_key := pg_catalog.btrim(coalesce(p_bill_storage_key, ''));
    v_bill_mime := pg_catalog.lower(pg_catalog.btrim(coalesce(p_bill_mime_type, '')));
    v_bill_size := p_bill_size_bytes;
    v_bill_sha := pg_catalog.lower(pg_catalog.btrim(coalesce(p_bill_checksum_sha256, '')));

    if v_bill_mime not in ('image/jpeg', 'image/png') then
      raise exception 'SALARY_ADVANCE_EVIDENCE_MIME_INVALID'
        using errcode = '22023';
    end if;
    if v_bill_size is null or v_bill_size not between 1 and 10485760 then
      raise exception 'SALARY_ADVANCE_EVIDENCE_SIZE_INVALID'
        using errcode = '22023';
    end if;
    if v_bill_sha !~ '^[0-9a-f]{64}$' then
      raise exception 'SALARY_ADVANCE_EVIDENCE_CHECKSUM_INVALID'
        using errcode = '22023';
    end if;
    if v_bill_key !~ '^salary-advance/disbursement-batches/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/bill/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
      raise exception 'SALARY_ADVANCE_REQUEST_INVALID'
        using errcode = '22023';
    end if;
    v_has_bill := true;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('sal_adv_idem:' || p_app_user_id::text || ':' || v_idem_key, 0)
  );

  select i.*
    into v_existing_idem
    from public.salary_advance_idempotency i
   where i.actor_user_id = p_app_user_id
     and i.idempotency_key = v_idem_key;

  if found then
    if v_existing_idem.action <> 'CREATE_DISBURSEMENT_BATCH'
       or v_existing_idem.request_fingerprint <> v_fingerprint then
      raise exception 'SALARY_ADVANCE_IDEMPOTENCY_CONFLICT'
        using errcode = '23505';
    end if;
    return v_existing_idem.result_payload || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  -- Lock all target requests in deterministic request_id order (deadlock-free)
  v_distinct_creators := array[]::uuid[];
  for v_req in
    select r.*
      from public.salary_advance_requests r
     where r.request_id = any(v_clean_ids)
     order by r.request_id asc
     for update
  loop
    v_found_count := v_found_count + 1;

    if v_req.created_by_user_id = p_app_user_id then
      raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
        using errcode = '42501';
    end if;

    if not v_is_disbursing and not (v_req.project_id = any(v_accountant_ids)) then
      raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
        using errcode = '42501';
    end if;

    if v_req.request_state <> 'APPROVED' then
      raise exception 'SALARY_ADVANCE_STATE_CONFLICT'
        using errcode = 'PT409';
    end if;

    if exists (
      select 1
        from public.salary_advance_disbursement_batch_items bi
       where bi.request_id = v_req.request_id
    ) then
      raise exception 'SALARY_ADVANCE_STATE_CONFLICT'
        using errcode = 'PT409';
    end if;

    v_total_amount := v_total_amount + v_req.requested_amount_vnd;
    if not (v_req.created_by_user_id = any(v_distinct_creators)) then
      v_distinct_creators := array_append(v_distinct_creators, v_req.created_by_user_id);
    end if;
  end loop;

  if v_found_count <> v_req_count then
    raise exception 'SALARY_ADVANCE_REQUEST_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  if coalesce(pg_catalog.array_length(v_distinct_creators, 1), 0) = 1 then
    v_recipient_user_id := v_distinct_creators[1];
  end if;

  if v_recipient_name is null then
    if v_recipient_user_id is not null then
      v_recipient_name := public.salary_advance__internal_actor_display_name(v_recipient_user_id);
    else
      v_recipient_name := 'Nhiều QLDA';
    end if;
  end if;

  v_batch_id := coalesce(p_batch_id, gen_random_uuid());
  v_batch_code :=
    'CHI-'
    || pg_catalog.to_char(v_now at time zone 'Asia/Ho_Chi_Minh', 'YYYYMMDD')
    || '-'
    || pg_catalog.lpad(nextval('public.salary_advance_disbursement_batch_seq')::text, 4, '0');

  perform pg_catalog.set_config('salary_advance.write_marker', 'on', true);

  insert into public.salary_advance_disbursement_batches (
    batch_id,
    batch_code,
    recipient_user_id,
    recipient_display_name,
    total_amount_vnd,
    request_count,
    note,
    bill_storage_key,
    bill_mime_type,
    bill_size_bytes,
    bill_checksum_sha256,
    bill_uploaded_at,
    bill_uploaded_by_user_id,
    disbursed_by_user_id,
    disbursed_at,
    created_at,
    updated_at
  )
  values (
    v_batch_id,
    v_batch_code,
    v_recipient_user_id,
    v_recipient_name,
    v_total_amount,
    v_req_count,
    v_note,
    case when v_has_bill then v_bill_key else null end,
    case when v_has_bill then v_bill_mime else null end,
    case when v_has_bill then v_bill_size else null end,
    case when v_has_bill then v_bill_sha else null end,
    case when v_has_bill then v_now else null end,
    case when v_has_bill then p_app_user_id else null end,
    p_app_user_id,
    v_now,
    v_now,
    v_now
  )
  returning * into v_batch;

  v_disburse_note := pg_catalog.left(
    'Chi gộp ' || v_batch_code || ' cho ' || v_recipient_name
    || case when v_note is not null then ' — ' || v_note else '' end,
    1000
  );

  for v_req in
    select r.*
      from public.salary_advance_requests r
     where r.request_id = any(v_clean_ids)
     order by r.request_id asc
  loop
    insert into public.salary_advance_disbursement_batch_items (
      batch_id,
      request_id,
      amount_vnd,
      created_at
    )
    values (
      v_batch.batch_id,
      v_req.request_id,
      v_req.requested_amount_vnd,
      v_now
    );

    if v_req.disbursed_at is null then
      update public.salary_advance_requests
         set disbursed_at = v_now,
             disbursed_by_user_id = p_app_user_id,
             disbursed_note = v_disburse_note,
             version = version + 1,
             last_activity_at = v_now,
             updated_at = v_now
       where request_id = v_req.request_id;

      select coalesce(max(e.event_seq), 0) + 1
        into v_next_seq
        from public.salary_advance_events e
       where e.request_id = v_req.request_id;

      insert into public.salary_advance_events (
        request_id,
        event_seq,
        event_type,
        actor_user_id,
        actor_role,
        from_request_state,
        to_request_state,
        from_evidence_review_state,
        to_evidence_review_state,
        message_text,
        created_at
      )
      values (
        v_req.request_id,
        v_next_seq,
        'DISBURSEMENT_CONFIRMED',
        p_app_user_id,
        'PROJECT_ACCOUNTANT',
        v_req.request_state,
        v_req.request_state,
        v_req.evidence_review_state,
        v_req.evidence_review_state,
        v_disburse_note,
        v_now
      );
    else
      update public.salary_advance_requests
         set disbursed_note = coalesce(disbursed_note, v_disburse_note),
             version = version + 1,
             updated_at = v_now
       where request_id = v_req.request_id;
    end if;
  end loop;

  v_payload := pg_catalog.jsonb_build_object(
    'batch', public.salary_advance__internal_project_disbursement_batch(v_batch, v_auth, p_app_user_id),
    'replayed', false
  );

  insert into public.salary_advance_idempotency (
    actor_user_id,
    idempotency_key,
    action,
    request_fingerprint,
    result_payload,
    created_at
  )
  values (
    p_app_user_id,
    v_idem_key,
    'CREATE_DISBURSEMENT_BATCH',
    v_fingerprint,
    v_payload,
    v_now
  );

  return v_payload;
end;
$function$;

-- 6. RPC 2: List Disbursement Batches
create or replace function public.salary_advance_list_disbursement_batches(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_search text default null,
  p_limit integer default 50
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth jsonb;
  v_search text;
  v_limit integer;
  v_batches jsonb := '[]'::jsonb;
begin
  v_auth := public.salary_advance__internal_resolve_authority(p_auth_subject, p_app_user_id);
  if not coalesce((v_auth->>'allowed')::boolean, false) then
    raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
      using errcode = '42501';
  end if;

  v_search := pg_catalog.nullif(pg_catalog.btrim(coalesce(p_search, '')), '');
  if v_search is not null and (pg_catalog.char_length(v_search) > 120 or v_search ~ '[\x00-\x1F\x7F]') then
    raise exception 'SALARY_ADVANCE_QUERY_INVALID'
      using errcode = '22023';
  end if;

  v_limit := coalesce(p_limit, 50);
  if v_limit not between 1 and 100 then
    raise exception 'SALARY_ADVANCE_QUERY_INVALID'
      using errcode = '22023';
  end if;

  with visible_batches as (
    select b.*
      from public.salary_advance_disbursement_batches b
     where coalesce(
             (public.salary_advance__internal_disbursement_batch_access(b, v_auth, p_app_user_id)->>'can_view')::boolean,
             false
           ) = true
       and (
         v_search is null
         or b.batch_code ilike '%' || v_search || '%'
         or b.recipient_display_name ilike '%' || v_search || '%'
         or coalesce(b.note, '') ilike '%' || v_search || '%'
         or exists (
           select 1
             from public.salary_advance_disbursement_batch_items bi
             join public.salary_advance_requests r
               on r.request_id = bi.request_id
             join public.direct_entries e
               on e.entry_id = r.worker_entry_id
             left join public.direct_entry_projects pr
               on pr.project_id = r.project_id
            where bi.batch_id = b.batch_id
              and (
                e.employee_code ilike '%' || v_search || '%'
                or public.salary_advance__internal_worker_display_name(e.worker_details) ilike '%' || v_search || '%'
                or coalesce(pr.display_name, r.project_id) ilike '%' || v_search || '%'
                or public.salary_advance__internal_actor_display_name(r.created_by_user_id) ilike '%' || v_search || '%'
              )
         )
       )
     order by b.disbursed_at desc, b.batch_id desc
     limit v_limit
  )
  select coalesce(
           pg_catalog.jsonb_agg(
             public.salary_advance__internal_project_disbursement_batch(vb, v_auth, p_app_user_id)
             order by vb.disbursed_at desc, vb.batch_id desc
           ),
           '[]'::jsonb
         )
    into v_batches
    from visible_batches vb;

  return pg_catalog.jsonb_build_object(
    'batches', v_batches
  );
end;
$function$;

-- 7. RPC 3: Get Single Disbursement Batch (for detail & print view)
create or replace function public.salary_advance_get_disbursement_batch(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_batch_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth jsonb;
  v_batch public.salary_advance_disbursement_batches%rowtype;
  v_access jsonb;
begin
  v_auth := public.salary_advance__internal_resolve_authority(p_auth_subject, p_app_user_id);
  if not coalesce((v_auth->>'allowed')::boolean, false) then
    raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
      using errcode = '42501';
  end if;

  if p_batch_id is null then
    raise exception 'SALARY_ADVANCE_REQUEST_INVALID'
      using errcode = '22023';
  end if;

  select b.*
    into v_batch
    from public.salary_advance_disbursement_batches b
   where b.batch_id = p_batch_id;

  if not found then
    raise exception 'SALARY_ADVANCE_REQUEST_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  v_access := public.salary_advance__internal_disbursement_batch_access(
    v_batch,
    v_auth,
    p_app_user_id
  );
  if not coalesce((v_access->>'can_view')::boolean, false) then
    raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
      using errcode = '42501';
  end if;

  return pg_catalog.jsonb_build_object(
    'batch', public.salary_advance__internal_project_disbursement_batch(v_batch, v_auth, p_app_user_id)
  );
end;
$function$;

-- 8. RPC 4: Update Disbursement Batch (edit requests / recipient / note)
create or replace function public.salary_advance_update_disbursement_batch(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_batch_id uuid,
  p_request_ids uuid[],
  p_recipient_display_name text,
  p_note text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth jsonb;
  v_is_sup boolean;
  v_is_disbursing boolean;
  v_accountant_ids text[];
  v_batch public.salary_advance_disbursement_batches%rowtype;
  v_access jsonb;
  v_clean_ids uuid[];
  v_req_count integer;
  v_existing_ids uuid[];
  v_all_lock_ids uuid[];
  v_removed_ids uuid[];
  v_added_ids uuid[];
  v_found_count integer := 0;
  v_total_amount bigint := 0;
  v_distinct_creators uuid[];
  v_recipient_user_id uuid := null;
  v_recipient_name text;
  v_note text;
  v_now timestamptz := now();
  v_req public.salary_advance_requests%rowtype;
  v_next_seq integer;
  v_disburse_note text;
  v_batch_prefix text;
begin
  v_auth := public.salary_advance__internal_resolve_authority(p_auth_subject, p_app_user_id);
  v_is_sup := coalesce((v_auth->>'is_supervisory_viewer')::boolean, false);
  v_is_disbursing := coalesce((v_auth->>'is_disbursing_accountant')::boolean, false);

  select coalesce(array_agg(x), array[]::text[])
    into v_accountant_ids
    from pg_catalog.jsonb_array_elements_text(coalesce(v_auth->'accountant_project_ids', '[]'::jsonb)) x;

  if p_batch_id is null then
    raise exception 'SALARY_ADVANCE_REQUEST_INVALID'
      using errcode = '22023';
  end if;

  if p_request_ids is null or coalesce(pg_catalog.array_length(p_request_ids, 1), 0) not between 1 and 100 then
    raise exception 'SALARY_ADVANCE_REQUEST_INVALID'
      using errcode = '22023';
  end if;

  if exists (select 1 from unnest(p_request_ids) u(id) where u.id is null) then
    raise exception 'SALARY_ADVANCE_REQUEST_INVALID'
      using errcode = '22023';
  end if;

  select array_agg(distinct u.id order by u.id asc)
    into v_clean_ids
    from unnest(p_request_ids) u(id);

  v_req_count := coalesce(pg_catalog.array_length(v_clean_ids, 1), 0);
  if v_req_count <> pg_catalog.array_length(p_request_ids, 1) then
    raise exception 'SALARY_ADVANCE_REQUEST_INVALID'
      using errcode = '22023';
  end if;

  v_note := public.salary_advance__internal_validate_text(
    p_note,
    1,
    1000,
    true,
    'SALARY_ADVANCE_NOTE_INVALID'
  );

  v_recipient_name := public.salary_advance__internal_validate_text(
    p_recipient_display_name,
    1,
    200,
    true,
    'SALARY_ADVANCE_NOTE_INVALID'
  );

  select b.*
    into v_batch
    from public.salary_advance_disbursement_batches b
   where b.batch_id = p_batch_id
   for update;

  if not found then
    raise exception 'SALARY_ADVANCE_REQUEST_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  v_access := public.salary_advance__internal_disbursement_batch_access(
    v_batch,
    v_auth,
    p_app_user_id
  );
  if not coalesce((v_access->>'can_manage')::boolean, false) then
    raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
      using errcode = '42501';
  end if;

  select coalesce(array_agg(bi.request_id order by bi.request_id asc), array[]::uuid[])
    into v_existing_ids
    from public.salary_advance_disbursement_batch_items bi
   where bi.batch_id = v_batch.batch_id;

  select coalesce(array_agg(distinct x order by x asc), array[]::uuid[])
    into v_all_lock_ids
    from unnest(v_existing_ids || v_clean_ids) x;

  select coalesce(array_agg(x order by x asc), array[]::uuid[])
    into v_removed_ids
    from unnest(v_existing_ids) x
   where not (x = any(v_clean_ids));

  select coalesce(array_agg(x order by x asc), array[]::uuid[])
    into v_added_ids
    from unnest(v_clean_ids) x
   where not (x = any(v_existing_ids));

  -- Lock all involved requests in deterministic order
  v_distinct_creators := array[]::uuid[];
  for v_req in
    select r.*
      from public.salary_advance_requests r
     where r.request_id = any(v_all_lock_ids)
     order by r.request_id asc
     for update
  loop
    if v_req.request_id = any(v_clean_ids) then
      v_found_count := v_found_count + 1;

      if v_req.request_id = any(v_added_ids) then
        if not v_is_sup and v_req.created_by_user_id = p_app_user_id then
          raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
            using errcode = '42501';
        end if;
        if not (v_is_sup or v_is_disbursing or (v_req.project_id = any(v_accountant_ids))) then
          raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
            using errcode = '42501';
        end if;
        if v_req.request_state <> 'APPROVED' then
          raise exception 'SALARY_ADVANCE_STATE_CONFLICT'
            using errcode = 'PT409';
        end if;
        if exists (
          select 1
            from public.salary_advance_disbursement_batch_items bi
           where bi.request_id = v_req.request_id
             and bi.batch_id <> v_batch.batch_id
        ) then
          raise exception 'SALARY_ADVANCE_STATE_CONFLICT'
            using errcode = 'PT409';
        end if;
      end if;

      v_total_amount := v_total_amount + v_req.requested_amount_vnd;
      if not (v_req.created_by_user_id = any(v_distinct_creators)) then
        v_distinct_creators := array_append(v_distinct_creators, v_req.created_by_user_id);
      end if;
    end if;
  end loop;

  if v_found_count <> v_req_count then
    raise exception 'SALARY_ADVANCE_REQUEST_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  if coalesce(pg_catalog.array_length(v_distinct_creators, 1), 0) = 1 then
    v_recipient_user_id := v_distinct_creators[1];
  end if;

  if v_recipient_name is null then
    if v_recipient_user_id is not null then
      v_recipient_name := public.salary_advance__internal_actor_display_name(v_recipient_user_id);
    else
      v_recipient_name := 'Nhiều QLDA';
    end if;
  end if;

  perform pg_catalog.set_config('salary_advance.write_marker', 'on', true);

  v_batch_prefix := 'Chi gộp ' || v_batch.batch_code;
  v_disburse_note := pg_catalog.left(
    v_batch_prefix || ' cho ' || v_recipient_name
    || case when v_note is not null then ' — ' || v_note else '' end,
    1000
  );

  -- Unlink removed requests; revert disbursed_at only if it was set solely by this batch
  -- and has no uploaded evidence yet.
  if coalesce(pg_catalog.array_length(v_removed_ids, 1), 0) > 0 then
    delete from public.salary_advance_disbursement_batch_items
     where batch_id = v_batch.batch_id
       and request_id = any(v_removed_ids);

    for v_req in
      select r.*
        from public.salary_advance_requests r
       where r.request_id = any(v_removed_ids)
       order by r.request_id asc
    loop
      if v_req.evidence_review_state = 'NOT_UPLOADED'
         and v_req.disbursed_note is not null
         and pg_catalog.left(v_req.disbursed_note, pg_catalog.char_length(v_batch_prefix)) = v_batch_prefix then
        update public.salary_advance_requests
           set disbursed_at = null,
               disbursed_by_user_id = null,
               disbursed_note = null,
               version = version + 1,
               updated_at = v_now
         where request_id = v_req.request_id;
      else
        update public.salary_advance_requests
           set version = version + 1,
               updated_at = v_now
         where request_id = v_req.request_id;
      end if;
    end loop;
  end if;

  -- Link newly added requests
  if coalesce(pg_catalog.array_length(v_added_ids, 1), 0) > 0 then
    for v_req in
      select r.*
        from public.salary_advance_requests r
       where r.request_id = any(v_added_ids)
       order by r.request_id asc
    loop
      insert into public.salary_advance_disbursement_batch_items (
        batch_id,
        request_id,
        amount_vnd,
        created_at
      )
      values (
        v_batch.batch_id,
        v_req.request_id,
        v_req.requested_amount_vnd,
        v_now
      );

      if v_req.disbursed_at is null then
        update public.salary_advance_requests
           set disbursed_at = v_now,
               disbursed_by_user_id = p_app_user_id,
               disbursed_note = v_disburse_note,
               version = version + 1,
               last_activity_at = v_now,
               updated_at = v_now
         where request_id = v_req.request_id;

        select coalesce(max(e.event_seq), 0) + 1
          into v_next_seq
          from public.salary_advance_events e
         where e.request_id = v_req.request_id;

        insert into public.salary_advance_events (
          request_id,
          event_seq,
          event_type,
          actor_user_id,
          actor_role,
          from_request_state,
          to_request_state,
          from_evidence_review_state,
          to_evidence_review_state,
          message_text,
          created_at
        )
        values (
          v_req.request_id,
          v_next_seq,
          'DISBURSEMENT_CONFIRMED',
          p_app_user_id,
          case when v_is_sup and not v_is_disbursing then 'ADMIN_BOD' else 'PROJECT_ACCOUNTANT' end,
          v_req.request_state,
          v_req.request_state,
          v_req.evidence_review_state,
          v_req.evidence_review_state,
          v_disburse_note,
          v_now
        );
      else
        update public.salary_advance_requests
           set disbursed_note = coalesce(disbursed_note, v_disburse_note),
               version = version + 1,
               updated_at = v_now
         where request_id = v_req.request_id;
      end if;
    end loop;
  end if;

  update public.salary_advance_disbursement_batches
     set recipient_user_id = v_recipient_user_id,
         recipient_display_name = v_recipient_name,
         total_amount_vnd = v_total_amount,
         request_count = v_req_count,
         note = v_note,
         updated_at = v_now
   where batch_id = v_batch.batch_id
   returning * into v_batch;

  return pg_catalog.jsonb_build_object(
    'batch', public.salary_advance__internal_project_disbursement_batch(v_batch, v_auth, p_app_user_id)
  );
end;
$function$;

-- 9. RPC 5: Attach or Replace Shared Bill Image on Existing Batch
create or replace function public.salary_advance_attach_disbursement_batch_bill(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_batch_id uuid,
  p_bill_storage_key text,
  p_bill_mime_type text,
  p_bill_size_bytes integer,
  p_bill_checksum_sha256 text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth jsonb;
  v_batch public.salary_advance_disbursement_batches%rowtype;
  v_access jsonb;
  v_bill_key text;
  v_bill_mime text;
  v_bill_sha text;
  v_now timestamptz := now();
begin
  v_auth := public.salary_advance__internal_resolve_authority(p_auth_subject, p_app_user_id);

  if p_batch_id is null then
    raise exception 'SALARY_ADVANCE_REQUEST_INVALID'
      using errcode = '22023';
  end if;

  v_bill_key := pg_catalog.btrim(coalesce(p_bill_storage_key, ''));
  v_bill_mime := pg_catalog.lower(pg_catalog.btrim(coalesce(p_bill_mime_type, '')));
  v_bill_sha := pg_catalog.lower(pg_catalog.btrim(coalesce(p_bill_checksum_sha256, '')));

  if v_bill_mime not in ('image/jpeg', 'image/png') then
    raise exception 'SALARY_ADVANCE_EVIDENCE_MIME_INVALID'
      using errcode = '22023';
  end if;
  if p_bill_size_bytes is null or p_bill_size_bytes not between 1 and 10485760 then
    raise exception 'SALARY_ADVANCE_EVIDENCE_SIZE_INVALID'
      using errcode = '22023';
  end if;
  if v_bill_sha !~ '^[0-9a-f]{64}$' then
    raise exception 'SALARY_ADVANCE_EVIDENCE_CHECKSUM_INVALID'
      using errcode = '22023';
  end if;
  if v_bill_key !~ '^salary-advance/disbursement-batches/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/bill/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
    raise exception 'SALARY_ADVANCE_REQUEST_INVALID'
      using errcode = '22023';
  end if;

  select b.*
    into v_batch
    from public.salary_advance_disbursement_batches b
   where b.batch_id = p_batch_id
   for update;

  if not found then
    raise exception 'SALARY_ADVANCE_REQUEST_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  v_access := public.salary_advance__internal_disbursement_batch_access(
    v_batch,
    v_auth,
    p_app_user_id
  );
  if not coalesce((v_access->>'can_manage')::boolean, false) then
    raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
      using errcode = '42501';
  end if;

  perform pg_catalog.set_config('salary_advance.write_marker', 'on', true);

  update public.salary_advance_disbursement_batches
     set bill_storage_key = v_bill_key,
         bill_mime_type = v_bill_mime,
         bill_size_bytes = p_bill_size_bytes,
         bill_checksum_sha256 = v_bill_sha,
         bill_uploaded_at = v_now,
         bill_uploaded_by_user_id = p_app_user_id,
         updated_at = v_now
   where batch_id = v_batch.batch_id
   returning * into v_batch;

  return pg_catalog.jsonb_build_object(
    'batch', public.salary_advance__internal_project_disbursement_batch(v_batch, v_auth, p_app_user_id)
  );
end;
$function$;

-- 10. RPC 6: Get Batch Bill Context (for private image streaming)
create or replace function public.salary_advance_get_disbursement_batch_bill_context(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_batch_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth jsonb;
  v_batch public.salary_advance_disbursement_batches%rowtype;
  v_access jsonb;
begin
  v_auth := public.salary_advance__internal_resolve_authority(p_auth_subject, p_app_user_id);
  if not coalesce((v_auth->>'allowed')::boolean, false) then
    raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
      using errcode = '42501';
  end if;

  if p_batch_id is null then
    raise exception 'SALARY_ADVANCE_REQUEST_INVALID'
      using errcode = '22023';
  end if;

  select b.*
    into v_batch
    from public.salary_advance_disbursement_batches b
   where b.batch_id = p_batch_id;

  if not found then
    raise exception 'SALARY_ADVANCE_REQUEST_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  v_access := public.salary_advance__internal_disbursement_batch_access(
    v_batch,
    v_auth,
    p_app_user_id
  );
  if not coalesce((v_access->>'can_view')::boolean, false) then
    raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
      using errcode = '42501';
  end if;

  if v_batch.bill_storage_key is null then
    raise exception 'SALARY_ADVANCE_EVIDENCE_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  return pg_catalog.jsonb_build_object(
    'batch_id', v_batch.batch_id,
    'storage_key', v_batch.bill_storage_key,
    'mime_type', v_batch.bill_mime_type,
    'size_bytes', v_batch.bill_size_bytes,
    'checksum_sha256', v_batch.bill_checksum_sha256
  );
end;
$function$;

-- 11. RPC 7: Delete / Cancel an Erroneous Disbursement Batch
create or replace function public.salary_advance_delete_disbursement_batch(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_batch_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth jsonb;
  v_batch public.salary_advance_disbursement_batches%rowtype;
  v_access jsonb;
  v_existing_ids uuid[];
  v_req public.salary_advance_requests%rowtype;
  v_batch_prefix text;
  v_now timestamptz := now();
begin
  v_auth := public.salary_advance__internal_resolve_authority(p_auth_subject, p_app_user_id);

  if p_batch_id is null then
    raise exception 'SALARY_ADVANCE_REQUEST_INVALID'
      using errcode = '22023';
  end if;

  select b.*
    into v_batch
    from public.salary_advance_disbursement_batches b
   where b.batch_id = p_batch_id
   for update;

  if not found then
    raise exception 'SALARY_ADVANCE_REQUEST_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  v_access := public.salary_advance__internal_disbursement_batch_access(
    v_batch,
    v_auth,
    p_app_user_id
  );
  if not coalesce((v_access->>'can_manage')::boolean, false) then
    raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
      using errcode = '42501';
  end if;

  select coalesce(array_agg(bi.request_id order by bi.request_id asc), array[]::uuid[])
    into v_existing_ids
    from public.salary_advance_disbursement_batch_items bi
   where bi.batch_id = v_batch.batch_id;

  perform pg_catalog.set_config('salary_advance.write_marker', 'on', true);

  v_batch_prefix := 'Chi gộp ' || v_batch.batch_code;

  if coalesce(pg_catalog.array_length(v_existing_ids, 1), 0) > 0 then
    for v_req in
      select r.*
        from public.salary_advance_requests r
       where r.request_id = any(v_existing_ids)
       order by r.request_id asc
       for update
    loop
      if v_req.evidence_review_state = 'NOT_UPLOADED'
         and v_req.disbursed_note is not null
         and pg_catalog.left(v_req.disbursed_note, pg_catalog.char_length(v_batch_prefix)) = v_batch_prefix then
        update public.salary_advance_requests
           set disbursed_at = null,
               disbursed_by_user_id = null,
               disbursed_note = null,
               version = version + 1,
               updated_at = v_now
         where request_id = v_req.request_id;
      else
        update public.salary_advance_requests
           set version = version + 1,
               updated_at = v_now
         where request_id = v_req.request_id;
      end if;
    end loop;
  end if;

  delete from public.salary_advance_disbursement_batches
   where batch_id = v_batch.batch_id;

  return pg_catalog.jsonb_build_object(
    'deleted_batch_id', v_batch.batch_id,
    'deleted_batch_code', v_batch.batch_code,
    'unlinked_request_count', coalesce(pg_catalog.array_length(v_existing_ids, 1), 0)
  );
end;
$function$;

-- 12. Strict function ACLs (service_role only)
revoke all on function
  public.salary_advance_create_disbursement_batch(uuid, uuid, uuid, uuid[], text, text, text, text, integer, text, text, text),
  public.salary_advance_list_disbursement_batches(uuid, uuid, text, integer),
  public.salary_advance_get_disbursement_batch(uuid, uuid, uuid),
  public.salary_advance_update_disbursement_batch(uuid, uuid, uuid, uuid[], text, text),
  public.salary_advance_attach_disbursement_batch_bill(uuid, uuid, uuid, text, text, integer, text),
  public.salary_advance_get_disbursement_batch_bill_context(uuid, uuid, uuid),
  public.salary_advance_delete_disbursement_batch(uuid, uuid, uuid)
from public, anon, authenticated, service_role;

grant execute on function
  public.salary_advance_create_disbursement_batch(uuid, uuid, uuid, uuid[], text, text, text, text, integer, text, text, text),
  public.salary_advance_list_disbursement_batches(uuid, uuid, text, integer),
  public.salary_advance_get_disbursement_batch(uuid, uuid, uuid),
  public.salary_advance_update_disbursement_batch(uuid, uuid, uuid, uuid[], text, text),
  public.salary_advance_attach_disbursement_batch_bill(uuid, uuid, uuid, text, text, integer, text),
  public.salary_advance_get_disbursement_batch_bill_context(uuid, uuid, uuid),
  public.salary_advance_delete_disbursement_batch(uuid, uuid, uuid)
to service_role;

-- 13. Allow Disbursing Accountant (`can_act_as_disburser`) to reject (`Từ chối duyệt chi`)
--     on APPROVED undisbursed requests (with zero uploaded evidence & non-self guard).
do $patch_sa_disburser_reject_approved$
declare
  v_sig regprocedure;
  v_before_owner oid;
  v_before_acl aclitem[];
  v_before_secdef boolean;
  v_before_config text[];
  v_source text;
  v_definition text;
  v_next text;
  v_old_acc_reject text := $old$      'can_reject', (
        v_can_act_as_accountant
        and (
          p_req.request_state in ('OPEN', 'NEEDS_INFO')
          or (
            p_req.request_state = 'APPROVED'
            and p_req.disbursed_at is null
            and p_req.evidence_review_state <> 'REVIEWED'
            and coalesce(p_req.current_evidence_version, 0) = 0
          )
        )
      ),$old$;
  v_new_acc_reject text := $new$      'can_reject', (
        (
          v_can_act_as_accountant
          and p_req.request_state in ('OPEN', 'NEEDS_INFO')
        )
        or (
          (v_can_act_as_accountant or v_can_act_as_disburser)
          and p_req.request_state = 'APPROVED'
          and p_req.disbursed_at is null
          and p_req.evidence_review_state <> 'REVIEWED'
          and coalesce(p_req.current_evidence_version, 0) = 0
        )
      ),$new$;
  v_old_tr_reject text := $old$  elsif v_action in ('REQUEST_INFO', 'APPROVE', 'REJECT', 'MARK_HANDLED_EXTERNALLY') then
    -- Self-approval guard: assigned accountant cannot act on a request they created.
    if not v_is_acct or v_req.created_by_user_id = p_app_user_id then
      raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
        using errcode = '42501';
    end if;
    v_actor_role := 'PROJECT_ACCOUNTANT';$old$;
  v_new_tr_reject text := $new$  elsif v_action = 'REJECT' then
    if not (
         v_is_acct
         or (
           coalesce((v_access->>'can_act_as_disburser')::boolean, false)
           and v_req.request_state = 'APPROVED'
         )
       )
       or v_req.created_by_user_id = p_app_user_id then
      raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
        using errcode = '42501';
    end if;
    v_actor_role := 'PROJECT_ACCOUNTANT';
  elsif v_action in ('REQUEST_INFO', 'APPROVE', 'MARK_HANDLED_EXTERNALLY') then
    -- Self-approval guard: assigned accountant cannot act on a request they created.
    if not v_is_acct or v_req.created_by_user_id = p_app_user_id then
      raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
        using errcode = '42501';
    end if;
    v_actor_role := 'PROJECT_ACCOUNTANT';$new$;
begin
  -- A. salary_advance__internal_request_access
  v_sig := 'public.salary_advance__internal_request_access(jsonb,uuid,public.salary_advance_requests)'::regprocedure;
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_sig;

  v_next := replace(v_source, E'\r\n', E'\n');
  if position(v_old_acc_reject in v_next) > 0 then
    v_next := replace(v_next, v_old_acc_reject, v_new_acc_reject);
    execute replace(replace(v_definition, E'\r\n', E'\n'), replace(v_source, E'\r\n', E'\n'), v_next);
  elsif position('(v_can_act_as_accountant or v_can_act_as_disburser)' || E'\n          and p_req.request_state = ''APPROVED''' in v_next) = 0 then
    raise exception 'disburser reject patch drift in salary_advance__internal_request_access'
      using errcode = '55000';
  end if;

  if not exists (
    select 1 from pg_catalog.pg_proc p
     where p.oid = v_sig
       and p.proowner = v_before_owner
       and p.proacl is not distinct from v_before_acl
       and p.prosecdef is not distinct from v_before_secdef
       and p.proconfig is not distinct from v_before_config
  ) then
    raise exception 'patch changed security metadata on salary_advance__internal_request_access'
      using errcode = '55000';
  end if;

  -- B. salary_advance_transition_request
  v_sig := 'public.salary_advance_transition_request(uuid,uuid,uuid,text,integer,text,text,text)'::regprocedure;
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_sig;

  v_next := replace(v_source, E'\r\n', E'\n');
  if position(v_old_tr_reject in v_next) > 0 then
    v_next := replace(v_next, v_old_tr_reject, v_new_tr_reject);
    execute replace(replace(v_definition, E'\r\n', E'\n'), replace(v_source, E'\r\n', E'\n'), v_next);
  elsif position('elsif v_action = ''REJECT'' then' in v_next) = 0 then
    raise exception 'disburser reject patch drift in salary_advance_transition_request'
      using errcode = '55000';
  end if;

  if not exists (
    select 1 from pg_catalog.pg_proc p
     where p.oid = v_sig
       and p.proowner = v_before_owner
       and p.proacl is not distinct from v_before_acl
       and p.prosecdef is not distinct from v_before_secdef
       and p.proconfig is not distinct from v_before_config
  ) then
    raise exception 'patch changed security metadata on salary_advance_transition_request'
      using errcode = '55000';
  end if;
end;
$patch_sa_disburser_reject_approved$;

-- =============================================================================
-- Quick Apply on Public Jobs Portal (Việc làm miền Bắc)
--
-- Scope:
--   1. Table `public.recruitment_job_applications` backing both the BI inbox
--      and personal unread notifications (scoped strictly by
--      `recipient_app_user_id = recruitment_project_briefs.created_by_app_user_id`).
--   2. 5 `SECURITY DEFINER` RPCs granted ONLY to `service_role`:
--      - `public.recruitment_post_public_portal_apply_v1(text, text, text, text)`
--      - `public.recruitment_job_application_notifications_v1(uuid, uuid, integer)`
--      - `public.recruitment_job_application_list_v1(uuid, uuid, uuid, date, date, text, integer, integer)`
--      - `public.recruitment_job_application_open_v1(uuid, uuid, uuid)`
--      - `public.recruitment_job_application_export_v1(uuid, uuid, uuid, date, date, text)`
--   3. Align table/function ownership to `public.direct_entries` owner and run
--      fail-closed `$owner_align$` postchecks.
-- =============================================================================

begin;

create table public.recruitment_job_applications (
  application_id uuid primary key default gen_random_uuid(),
  brief_id uuid not null
    references public.recruitment_project_briefs(brief_id) on delete restrict,
  recipient_app_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  applicant_name text not null
    constraint recruitment_job_applications_applicant_name_chk check (
      applicant_name = pg_catalog.btrim(applicant_name)
      and pg_catalog.char_length(applicant_name) between 2 and 120
      and applicant_name !~ '[\x00-\x1F\x7F]'
    ),
  applicant_phone text not null
    constraint recruitment_job_applications_applicant_phone_chk check (
      applicant_phone ~ '^0[0-9]{9,10}$'
    ),
  idempotency_key text not null unique
    constraint recruitment_job_applications_idempotency_key_chk check (
      pg_catalog.char_length(idempotency_key) between 16 and 128
      and idempotency_key ~ '^[A-Za-z0-9._:-]+$'
    ),
  request_fingerprint text not null
    constraint recruitment_job_applications_fingerprint_chk check (
      request_fingerprint ~ '^[0-9a-f]{64}$'
    ),
  submitted_at timestamptz not null default now(),
  read_at timestamptz null
);

create index recruitment_job_applications_recipient_submitted_idx
  on public.recruitment_job_applications (recipient_app_user_id, submitted_at desc, application_id desc);

create index recruitment_job_applications_recipient_unread_idx
  on public.recruitment_job_applications (recipient_app_user_id, submitted_at desc, application_id desc)
  where read_at is null;

create index recruitment_job_applications_recipient_brief_submitted_idx
  on public.recruitment_job_applications (recipient_app_user_id, brief_id, submitted_at desc);

alter table public.recruitment_job_applications enable row level security;
alter table public.recruitment_job_applications force row level security;
revoke all on public.recruitment_job_applications from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 1. Public Portal Quick-Apply RPC (anonymous candidate submit, zero PII out)
-- -----------------------------------------------------------------------------
create function public.recruitment_post_public_portal_apply_v1(
  p_slug_or_code text,
  p_applicant_name text,
  p_applicant_phone text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_idem text;
  v_name text;
  v_phone text;
  v_slug text;
  v_brief_id uuid;
  v_fingerprint text;
  v_existing record;
  v_brief record;
  v_inserted record;
begin
  if p_idempotency_key is null then
    raise exception 'APPLICATION_IDEMPOTENCY_INVALID' using errcode = '22023';
  end if;
  v_idem := pg_catalog.btrim(p_idempotency_key);
  if pg_catalog.char_length(v_idem) not between 16 and 128
     or v_idem !~ '^[A-Za-z0-9._:-]+$' then
    raise exception 'APPLICATION_IDEMPOTENCY_INVALID' using errcode = '22023';
  end if;

  if p_applicant_name is null or p_applicant_name ~ '[\x00-\x1F\x7F]' then
    raise exception 'APPLICATION_INPUT_INVALID' using errcode = '22023';
  end if;
  v_name := pg_catalog.regexp_replace(pg_catalog.btrim(p_applicant_name), ' {2,}', ' ', 'g');
  if pg_catalog.char_length(v_name) not between 2 and 120 then
    raise exception 'APPLICATION_INPUT_INVALID' using errcode = '22023';
  end if;

  if p_applicant_phone is null or p_applicant_phone ~ '[\x00-\x1F\x7F]' then
    raise exception 'APPLICATION_INPUT_INVALID' using errcode = '22023';
  end if;
  v_phone := pg_catalog.regexp_replace(pg_catalog.btrim(p_applicant_phone), '[\s.-]+', '', 'g');
  if v_phone ~ '^\+84' then
    v_phone := '0' || pg_catalog.substr(v_phone, 4);
  elsif v_phone ~ '^84[0-9]{8,10}$' then
    v_phone := '0' || pg_catalog.substr(v_phone, 3);
  end if;
  if v_phone !~ '^0[0-9]{9,10}$' then
    raise exception 'APPLICATION_INPUT_INVALID' using errcode = '22023';
  end if;

  v_slug := pg_catalog.lower(pg_catalog.btrim(coalesce(p_slug_or_code, '')));
  if v_slug = '' then
    raise exception 'APPLICATION_JOB_UNAVAILABLE' using errcode = 'P0002';
  end if;

  select sa.brief_id
    into v_brief_id
    from public.recruitment_project_brief_slug_aliases sa
   where sa.alias_slug = v_slug;

  if v_brief_id is null
     and v_slug ~ '^(bi-)?[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' then
    v_brief_id := pg_catalog.regexp_replace(v_slug, '^bi-', '')::uuid;
  end if;

  if v_brief_id is null then
    raise exception 'APPLICATION_JOB_UNAVAILABLE' using errcode = 'P0002';
  end if;

  v_fingerprint := pg_catalog.encode(
    pg_catalog.sha256(
      pg_catalog.convert_to(
        v_brief_id::text || '|' || pg_catalog.lower(v_name) || '|' || v_phone,
        'UTF8'
      )
    ),
    'hex'
  );

  -- Check idempotency key FIRST so retries return ACCEPTED even if post was later withdrawn.
  select a.application_id, a.request_fingerprint, a.submitted_at
    into v_existing
    from public.recruitment_job_applications a
   where a.idempotency_key = v_idem;

  if found then
    if v_existing.request_fingerprint <> v_fingerprint then
      raise exception 'APPLICATION_IDEMPOTENCY_CONFLICT' using errcode = 'PT409';
    end if;
    return pg_catalog.jsonb_build_object(
      'status', 'ACCEPTED',
      'application_id', v_existing.application_id,
      'submitted_at', pg_catalog.to_char(v_existing.submitted_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'idempotent_replay', true
    );
  end if;

  select b.status, b.created_by_app_user_id
    into v_brief
    from public.recruitment_project_briefs b
   where b.brief_id = v_brief_id
     for share;

  if not found or v_brief.status <> 'PUBLISHED' then
    raise exception 'APPLICATION_JOB_UNAVAILABLE' using errcode = 'P0002';
  end if;

  insert into public.recruitment_job_applications (
    brief_id,
    recipient_app_user_id,
    applicant_name,
    applicant_phone,
    idempotency_key,
    request_fingerprint
  )
  values (
    v_brief_id,
    v_brief.created_by_app_user_id,
    v_name,
    v_phone,
    v_idem,
    v_fingerprint
  )
  on conflict (idempotency_key) do nothing
  returning application_id, submitted_at
  into v_inserted;

  if found then
    return pg_catalog.jsonb_build_object(
      'status', 'ACCEPTED',
      'application_id', v_inserted.application_id,
      'submitted_at', pg_catalog.to_char(v_inserted.submitted_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'idempotent_replay', false
    );
  end if;

  select a.application_id, a.request_fingerprint, a.submitted_at
    into strict v_existing
    from public.recruitment_job_applications a
   where a.idempotency_key = v_idem;

  if v_existing.request_fingerprint <> v_fingerprint then
    raise exception 'APPLICATION_IDEMPOTENCY_CONFLICT' using errcode = 'PT409';
  end if;

  return pg_catalog.jsonb_build_object(
    'status', 'ACCEPTED',
    'application_id', v_existing.application_id,
    'submitted_at', pg_catalog.to_char(v_existing.submitted_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'idempotent_replay', true
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 2. Personal Notifications Bell RPC (zero PII)
-- -----------------------------------------------------------------------------
create function public.recruitment_job_application_notifications_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_limit integer default 10
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_limit integer;
  v_unread_count integer;
  v_items jsonb;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  v_limit := coalesce(p_limit, 10);
  if v_limit < 1 or v_limit > 50 then
    raise exception 'APPLICATION_INPUT_INVALID' using errcode = '22023';
  end if;

  select pg_catalog.count(*)::integer
    into v_unread_count
    from public.recruitment_job_applications a
   where a.recipient_app_user_id = p_app_user_id
     and a.read_at is null;

  select coalesce(
           pg_catalog.jsonb_agg(
             sub.item_json
             order by sub.is_unread desc, sub.submitted_at desc, sub.application_id desc
           ),
           '[]'::jsonb
         )
    into v_items
    from (
      select (a.read_at is null) as is_unread,
             a.submitted_at,
             a.application_id,
             pg_catalog.jsonb_build_object(
               'application_id', a.application_id,
               'brief_id', a.brief_id,
               'customer_name', b.customer_name,
               'industrial_park_name', ip.display_name,
               'province_name', prov.display_name,
               'post_status', b.status,
               'submitted_at', pg_catalog.to_char(a.submitted_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
               'read_at', case
                 when a.read_at is not null
                   then pg_catalog.to_char(a.read_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
                 else null
               end
             ) as item_json
        from public.recruitment_job_applications a
        join public.recruitment_project_briefs b
          on b.brief_id = a.brief_id
        join public.industrial_parks ip
          on ip.industrial_park_id = b.industrial_park_id
        join public.administrative_provinces prov
          on prov.province_id = ip.province_id
       where a.recipient_app_user_id = p_app_user_id
       order by (a.read_at is null) desc, a.submitted_at desc, a.application_id desc
       limit v_limit
    ) sub;

  return pg_catalog.jsonb_build_object(
    'unread_count', coalesce(v_unread_count, 0),
    'items', v_items
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 3. Inbox List RPC (strict recipient scope, unread PII masked until open)
-- -----------------------------------------------------------------------------
create function public.recruitment_job_application_list_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_brief_id uuid default null,
  p_date_from date default null,
  p_date_to date default null,
  p_read_status text default 'ALL',
  p_page integer default 1,
  p_page_size integer default 20
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_read_status text;
  v_page integer;
  v_page_size integer;
  v_offset bigint;
  v_total_count integer;
  v_total_pages integer;
  v_unread_count integer;
  v_items jsonb;
  v_post_options jsonb;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  v_read_status := pg_catalog.upper(pg_catalog.btrim(coalesce(p_read_status, 'ALL')));
  if v_read_status not in ('ALL', 'UNREAD', 'READ') then
    raise exception 'APPLICATION_INPUT_INVALID' using errcode = '22023';
  end if;

  if p_date_from is not null and p_date_to is not null and p_date_from > p_date_to then
    raise exception 'APPLICATION_INPUT_INVALID' using errcode = '22023';
  end if;

  v_page := coalesce(p_page, 1);
  v_page_size := coalesce(p_page_size, 20);
  if v_page < 1 or v_page_size < 1 or v_page_size > 50 then
    raise exception 'APPLICATION_INPUT_INVALID' using errcode = '22023';
  end if;
  v_offset := (v_page::bigint - 1) * v_page_size::bigint;

  select pg_catalog.count(*)::integer
    into v_unread_count
    from public.recruitment_job_applications a
   where a.recipient_app_user_id = p_app_user_id
     and a.read_at is null;

  select pg_catalog.count(*)::integer
    into v_total_count
    from public.recruitment_job_applications a
   where a.recipient_app_user_id = p_app_user_id
     and (p_brief_id is null or a.brief_id = p_brief_id)
     and (p_date_from is null or (a.submitted_at at time zone 'Asia/Ho_Chi_Minh')::date >= p_date_from)
     and (p_date_to is null or (a.submitted_at at time zone 'Asia/Ho_Chi_Minh')::date <= p_date_to)
     and (
       v_read_status = 'ALL'
       or (v_read_status = 'UNREAD' and a.read_at is null)
       or (v_read_status = 'READ' and a.read_at is not null)
     );

  v_total_pages := case
    when v_total_count = 0 then 0
    else ((v_total_count + v_page_size - 1) / v_page_size)::integer
  end;

  select coalesce(
           pg_catalog.jsonb_agg(
             sub.item_json
             order by sub.submitted_at desc, sub.application_id desc
           ),
           '[]'::jsonb
         )
    into v_items
    from (
      select a.submitted_at,
             a.application_id,
             pg_catalog.jsonb_build_object(
               'application_id', a.application_id,
               'brief_id', a.brief_id,
               'customer_name', b.customer_name,
               'industrial_park_name', ip.display_name,
               'province_name', prov.display_name,
               'post_status', b.status,
               'applicant_name', case when a.read_at is not null then a.applicant_name else null end,
               'applicant_phone', case when a.read_at is not null then a.applicant_phone else null end,
               'submitted_at', pg_catalog.to_char(a.submitted_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
               'read_at', case
                 when a.read_at is not null
                   then pg_catalog.to_char(a.read_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
                 else null
               end
             ) as item_json
        from public.recruitment_job_applications a
        join public.recruitment_project_briefs b
          on b.brief_id = a.brief_id
        join public.industrial_parks ip
          on ip.industrial_park_id = b.industrial_park_id
        join public.administrative_provinces prov
          on prov.province_id = ip.province_id
       where a.recipient_app_user_id = p_app_user_id
         and (p_brief_id is null or a.brief_id = p_brief_id)
         and (p_date_from is null or (a.submitted_at at time zone 'Asia/Ho_Chi_Minh')::date >= p_date_from)
         and (p_date_to is null or (a.submitted_at at time zone 'Asia/Ho_Chi_Minh')::date <= p_date_to)
         and (
           v_read_status = 'ALL'
           or (v_read_status = 'UNREAD' and a.read_at is null)
           or (v_read_status = 'READ' and a.read_at is not null)
         )
       order by a.submitted_at desc, a.application_id desc
       limit v_page_size
       offset v_offset
    ) sub;

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'brief_id', po.brief_id,
               'customer_name', po.customer_name,
               'industrial_park_name', po.industrial_park_name,
               'province_name', po.province_name,
               'status', po.status,
               'application_count', po.application_count
             )
             order by po.latest_submitted_at desc, po.brief_id desc
           ),
           '[]'::jsonb
         )
    into v_post_options
    from (
      select b.brief_id,
             b.customer_name,
             ip.display_name as industrial_park_name,
             prov.display_name as province_name,
             b.status,
             pg_catalog.count(*)::integer as application_count,
             pg_catalog.max(a.submitted_at) as latest_submitted_at
        from public.recruitment_job_applications a
        join public.recruitment_project_briefs b
          on b.brief_id = a.brief_id
        join public.industrial_parks ip
          on ip.industrial_park_id = b.industrial_park_id
        join public.administrative_provinces prov
          on prov.province_id = ip.province_id
       where a.recipient_app_user_id = p_app_user_id
       group by b.brief_id, b.customer_name, ip.display_name, prov.display_name, b.status
    ) po;

  return pg_catalog.jsonb_build_object(
    'items', v_items,
    'pagination', pg_catalog.jsonb_build_object(
      'page', v_page,
      'page_size', v_page_size,
      'total_count', coalesce(v_total_count, 0),
      'total_pages', coalesce(v_total_pages, 0)
    ),
    'unread_count', coalesce(v_unread_count, 0),
    'post_options', v_post_options
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 4. Open Application RPC (atomic mark-read + reveal PII + decrement unread)
-- -----------------------------------------------------------------------------
create function public.recruitment_job_application_open_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_application_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_app record;
  v_unread_count integer;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  if p_application_id is null then
    raise exception 'APPLICATION_INPUT_INVALID' using errcode = '22023';
  end if;

  update public.recruitment_job_applications a
     set read_at = coalesce(a.read_at, pg_catalog.clock_timestamp())
   where a.application_id = p_application_id
     and a.recipient_app_user_id = p_app_user_id
  returning a.application_id,
            a.brief_id,
            a.applicant_name,
            a.applicant_phone,
            a.submitted_at,
            a.read_at
    into v_app;

  if not found then
    raise exception 'APPLICATION_NOT_FOUND' using errcode = 'P0002';
  end if;

  select pg_catalog.count(*)::integer
    into v_unread_count
    from public.recruitment_job_applications a
   where a.recipient_app_user_id = p_app_user_id
     and a.read_at is null;

  return (
    select pg_catalog.jsonb_build_object(
             'application', pg_catalog.jsonb_build_object(
               'application_id', v_app.application_id,
               'brief_id', v_app.brief_id,
               'customer_name', b.customer_name,
               'industrial_park_name', ip.display_name,
               'province_name', prov.display_name,
               'post_status', b.status,
               'applicant_name', v_app.applicant_name,
               'applicant_phone', v_app.applicant_phone,
               'submitted_at', pg_catalog.to_char(v_app.submitted_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
               'read_at', pg_catalog.to_char(v_app.read_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
             ),
             'unread_count', coalesce(v_unread_count, 0)
           )
      from public.recruitment_project_briefs b
      join public.industrial_parks ip
        on ip.industrial_park_id = b.industrial_park_id
      join public.administrative_provinces prov
        on prov.province_id = ip.province_id
     where b.brief_id = v_app.brief_id
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 5. Export Applications RPC (recipient-scoped, filter-matched, 10k row cap)
-- -----------------------------------------------------------------------------
create function public.recruitment_job_application_export_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_brief_id uuid default null,
  p_date_from date default null,
  p_date_to date default null,
  p_read_status text default 'ALL'
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_read_status text;
  v_probe_count integer;
  v_rows jsonb;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  v_read_status := pg_catalog.upper(pg_catalog.btrim(coalesce(p_read_status, 'ALL')));
  if v_read_status not in ('ALL', 'UNREAD', 'READ') then
    raise exception 'APPLICATION_INPUT_INVALID' using errcode = '22023';
  end if;

  if p_date_from is not null and p_date_to is not null and p_date_from > p_date_to then
    raise exception 'APPLICATION_INPUT_INVALID' using errcode = '22023';
  end if;

  select pg_catalog.count(*)::integer
    into v_probe_count
    from (
      select 1
        from public.recruitment_job_applications a
       where a.recipient_app_user_id = p_app_user_id
         and (p_brief_id is null or a.brief_id = p_brief_id)
         and (p_date_from is null or (a.submitted_at at time zone 'Asia/Ho_Chi_Minh')::date >= p_date_from)
         and (p_date_to is null or (a.submitted_at at time zone 'Asia/Ho_Chi_Minh')::date <= p_date_to)
         and (
           v_read_status = 'ALL'
           or (v_read_status = 'UNREAD' and a.read_at is null)
           or (v_read_status = 'READ' and a.read_at is not null)
         )
       limit 10001
    ) probe;

  if v_probe_count > 10000 then
    return pg_catalog.jsonb_build_object(
      'status', 'too_many_rows',
      'limit', 10000
    );
  end if;

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'customer_name', b.customer_name,
               'industrial_park_name', ip.display_name,
               'province_name', prov.display_name,
               'post_status', b.status,
               'applicant_name', a.applicant_name,
               'applicant_phone', a.applicant_phone,
               'submitted_at', pg_catalog.to_char(a.submitted_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
               'read_at', case
                 when a.read_at is not null
                   then pg_catalog.to_char(a.read_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
                 else null
               end
             )
             order by a.submitted_at desc, a.application_id desc
           ),
           '[]'::jsonb
         )
    into v_rows
    from public.recruitment_job_applications a
    join public.recruitment_project_briefs b
      on b.brief_id = a.brief_id
    join public.industrial_parks ip
      on ip.industrial_park_id = b.industrial_park_id
    join public.administrative_provinces prov
      on prov.province_id = ip.province_id
   where a.recipient_app_user_id = p_app_user_id
     and (p_brief_id is null or a.brief_id = p_brief_id)
     and (p_date_from is null or (a.submitted_at at time zone 'Asia/Ho_Chi_Minh')::date >= p_date_from)
     and (p_date_to is null or (a.submitted_at at time zone 'Asia/Ho_Chi_Minh')::date <= p_date_to)
     and (
       v_read_status = 'ALL'
       or (v_read_status = 'UNREAD' and a.read_at is null)
       or (v_read_status = 'READ' and a.read_at is not null)
     );

  return pg_catalog.jsonb_build_object(
    'status', 'ok',
    'rows', v_rows
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 6. Explicit Revoke / Service-Role-Only Grant & Owner Alignment Postchecks
-- -----------------------------------------------------------------------------
revoke all on function public.recruitment_post_public_portal_apply_v1(text, text, text, text) from public, anon, authenticated, service_role;
revoke all on function public.recruitment_job_application_notifications_v1(uuid, uuid, integer) from public, anon, authenticated, service_role;
revoke all on function public.recruitment_job_application_list_v1(uuid, uuid, uuid, date, date, text, integer, integer) from public, anon, authenticated, service_role;
revoke all on function public.recruitment_job_application_open_v1(uuid, uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.recruitment_job_application_export_v1(uuid, uuid, uuid, date, date, text) from public, anon, authenticated, service_role;

grant execute on function public.recruitment_post_public_portal_apply_v1(text, text, text, text) to service_role;
grant execute on function public.recruitment_job_application_notifications_v1(uuid, uuid, integer) to service_role;
grant execute on function public.recruitment_job_application_list_v1(uuid, uuid, uuid, date, date, text, integer, integer) to service_role;
grant execute on function public.recruitment_job_application_open_v1(uuid, uuid, uuid) to service_role;
grant execute on function public.recruitment_job_application_export_v1(uuid, uuid, uuid, date, date, text) to service_role;

do $owner_align$
declare
  v_service_rpcs text[] := array[
    'public.recruitment_post_public_portal_apply_v1(text, text, text, text)',
    'public.recruitment_job_application_notifications_v1(uuid, uuid, integer)',
    'public.recruitment_job_application_list_v1(uuid, uuid, uuid, date, date, text, integer, integer)',
    'public.recruitment_job_application_open_v1(uuid, uuid, uuid)',
    'public.recruitment_job_application_export_v1(uuid, uuid, uuid, date, date, text)'
  ];
  v_sig text;
  v_oid oid;
  v_proc_owner oid;
  v_rel_owner oid;
  v_target_owner_oid oid;
  v_target_owner name;
  v_can_set_owner boolean := false;
  v_rec record;
begin
  select c.relowner, r.rolname
    into v_target_owner_oid, v_target_owner
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entries'::pg_catalog.regclass;

  if v_target_owner_oid is null or v_target_owner is null then
    raise exception 'Public job applications postcheck failed: base owner missing' using errcode = '55000';
  end if;

  v_can_set_owner := pg_catalog.pg_has_role(current_user, v_target_owner_oid, 'SET');

  select c.relowner
    into v_rel_owner
    from pg_catalog.pg_class c
   where c.oid = 'public.recruitment_job_applications'::pg_catalog.regclass;

  if v_rel_owner is null then
    raise exception 'Public job applications postcheck failed: table missing' using errcode = '55000';
  end if;

  if v_can_set_owner and v_rel_owner is distinct from v_target_owner_oid then
    execute pg_catalog.format('alter table public.recruitment_job_applications owner to %I', v_target_owner);
  end if;

  foreach v_sig in array v_service_rpcs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Public job applications postcheck failed: missing service RPC %', v_sig using errcode = '55000';
    end if;

    select p.proowner into v_proc_owner from pg_catalog.pg_proc p where p.oid = v_oid;
    if v_can_set_owner and v_proc_owner is distinct from v_target_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_target_owner);
    end if;

    select p.prosecdef, p.proconfig
      into v_rec
      from pg_catalog.pg_proc p
     where p.oid = v_oid;

    if not coalesce(v_rec.prosecdef, false)
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[]))) then
      raise exception 'Public job applications postcheck failed: definer/search_path invalid on %', v_sig using errcode = '55000';
    end if;

    if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'Public job applications postcheck failed: RPC ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;
end
$owner_align$;

commit;

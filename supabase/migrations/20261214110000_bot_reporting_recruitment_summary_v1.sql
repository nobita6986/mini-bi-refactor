-- =============================================================================
-- Bot Telegram BI-Auto PostgreSQL DB Gate (Option B2)
--
-- Architecture:
--   1. Dedicated least-privilege owner role `bot_reporting_owner`
--      (NOLOGIN NOINHERIT NOBYPASSRLS) owning schema `bot_reporting` and
--      `bot_reporting.recruitment_summary_v1(date, date, text)`.
--      Granted strictly column-level SELECT on 11 non-PII columns of
--      `public.direct_entries` and 2 columns of `public.direct_entry_submissions`,
--      bounded by two narrow FOR SELECT RLS policies.
--   2. Dedicated reader role `n8n_bi_reader` created in NOLOGIN state (ops
--      activates LOGIN + password out-of-band per environment) with strict
--      read-only and timeout role GUCs, CONNECTION LIMIT 5, zero role
--      memberships, USAGE on schema `bot_reporting` only, and EXECUTE on
--      `bot_reporting.recruitment_summary_v1(date, date, text)` only.
--   3. Pure aggregate JSON v1 contract matching `direct_entry_reporting_overview`
--      `hiring_pace` KPI semantics 100% with zero PII, UUIDs, or entity names.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. Create roles idempotently (no hardcoded passwords, NOLOGIN by default)
-- -----------------------------------------------------------------------------

do $create_bot_reporting_roles$
begin
  if not exists (
    select 1
      from pg_catalog.pg_roles r
     where r.rolname = 'bot_reporting_owner'
  ) then
    create role bot_reporting_owner
      nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
  end if;

  if not exists (
    select 1
      from pg_catalog.pg_roles r
     where r.rolname = 'n8n_bi_reader'
  ) then
    create role n8n_bi_reader
      nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls
      connection limit 5;
  end if;
end
$create_bot_reporting_roles$;

-- -----------------------------------------------------------------------------
-- 2. Role GUC defaults on n8n_bi_reader (defense-in-depth read-only & timeouts)
-- -----------------------------------------------------------------------------

alter role n8n_bi_reader set default_transaction_read_only = on;
alter role n8n_bi_reader set statement_timeout = '10s';
alter role n8n_bi_reader set lock_timeout = '2s';
alter role n8n_bi_reader set idle_in_transaction_session_timeout = '15s';
alter role n8n_bi_reader set search_path = '';

do $set_pg17_role_gucs$
begin
  if pg_catalog.current_setting('server_version_num')::integer >= 170000 then
    execute 'alter role n8n_bi_reader set transaction_timeout = ''15s''';
  end if;
end
$set_pg17_role_gucs$;

-- -----------------------------------------------------------------------------
-- 3. Minimal non-PII column grants and narrow RLS policies for bot_reporting_owner
-- -----------------------------------------------------------------------------

grant usage on schema public to bot_reporting_owner;

revoke all on table public.direct_entries from bot_reporting_owner;
revoke all on table public.direct_entry_submissions from bot_reporting_owner;

grant select (
  entry_id,
  submission_id,
  first_work_date,
  provider_type,
  collaborator_id,
  deleted_at,
  voided_at,
  loan_rejected_at,
  intake_confirmation_status,
  intake_confirmed_at,
  counts_for_recruitment_kpi
) on public.direct_entries to bot_reporting_owner;

grant select (
  submission_id,
  state
) on public.direct_entry_submissions to bot_reporting_owner;

drop policy if exists bot_reporting_owner_select_eligible_direct_entries
  on public.direct_entries;
create policy bot_reporting_owner_select_eligible_direct_entries
  on public.direct_entries
  for select
  to bot_reporting_owner
  using (
    deleted_at is null
    and voided_at is null
    and loan_rejected_at is null
    and intake_confirmation_status = 'CONFIRMED'
    and counts_for_recruitment_kpi = true
  );

drop policy if exists bot_reporting_owner_select_submitted_direct_entry_submissions
  on public.direct_entry_submissions;
create policy bot_reporting_owner_select_submitted_direct_entry_submissions
  on public.direct_entry_submissions
  for select
  to bot_reporting_owner
  using (state = 'SUBMITTED');

-- -----------------------------------------------------------------------------
-- 4. Provision schema `bot_reporting` and transfer ownership safely under both
--    superuser and PG16/17/18 non-superuser CREATEROLE installers
-- -----------------------------------------------------------------------------

do $prepare_bot_reporting_ownership$
declare
  v_installer name := current_user;
  v_is_superuser boolean := false;
  v_added_set_membership boolean := false;
  v_granted_db_create boolean := false;
  v_schema_owner name;
  v_db_name name := pg_catalog.current_database();
begin
  perform pg_catalog.set_config('mini_bi.bot_reporting_prev_role', v_installer, true);
  perform pg_catalog.set_config('mini_bi.bot_reporting_added_set_membership', 'false', true);

  select r.rolsuper
    into v_is_superuser
    from pg_catalog.pg_roles r
   where r.rolname = v_installer;

  if not coalesce(v_is_superuser, false) and v_installer <> 'bot_reporting_owner' then
    if not pg_catalog.pg_has_role(v_installer, 'bot_reporting_owner', 'SET') then
      if exists (
        select 1
          from pg_catalog.pg_auth_members m
         where m.member = v_installer::pg_catalog.regrole
           and m.roleid = 'bot_reporting_owner'::pg_catalog.regrole
           and m.grantor = v_installer::pg_catalog.regrole
      ) then
        raise exception 'bot_reporting migration cannot temporarily elevate existing self-granted membership on bot_reporting_owner'
          using errcode = '55000';
      end if;

      execute pg_catalog.format(
        'grant bot_reporting_owner to %I with admin false, inherit false, set true',
        v_installer
      );
      v_added_set_membership := true;
      perform pg_catalog.set_config('mini_bi.bot_reporting_added_set_membership', 'true', true);
    end if;
  end if;

  select pg_catalog.pg_get_userbyid(n.nspowner)
    into v_schema_owner
    from pg_catalog.pg_namespace n
   where n.nspname = 'bot_reporting';

  if v_schema_owner is null then
    execute 'create schema bot_reporting authorization bot_reporting_owner';
  elsif v_schema_owner <> 'bot_reporting_owner' then
    if not coalesce(v_is_superuser, false)
       and not pg_catalog.has_database_privilege('bot_reporting_owner', v_db_name, 'CREATE') then
      execute pg_catalog.format(
        'grant create on database %I to bot_reporting_owner',
        v_db_name
      );
      v_granted_db_create := true;
    end if;

    execute 'alter schema bot_reporting owner to bot_reporting_owner';

    if v_granted_db_create then
      execute pg_catalog.format(
        'revoke create on database %I from bot_reporting_owner',
        v_db_name
      );
    end if;
  end if;
end
$prepare_bot_reporting_ownership$;

set local role bot_reporting_owner;

revoke all on schema bot_reporting from public, anon, authenticated, service_role;
grant usage on schema bot_reporting to bot_reporting_owner, n8n_bi_reader;

-- -----------------------------------------------------------------------------
-- 5. Create bot_reporting.recruitment_summary_v1(date, date, text)
--    Owned directly by bot_reporting_owner (NOBYPASSRLS + column-scoped SELECT)
-- -----------------------------------------------------------------------------

create or replace function bot_reporting.recruitment_summary_v1(
  p_from_date date,
  p_to_date date,
  p_provider text default 'all'
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog
set statement_timeout = '10s'
set lock_timeout = '2s'
as $function$
declare
  v_period_days integer;
  v_provider text;
  v_result jsonb;
begin
  if p_from_date is null or p_to_date is null or p_from_date > p_to_date then
    raise exception 'BOT_INVALID_DATE_RANGE' using errcode = '22023';
  end if;

  if ((p_to_date - p_from_date)::bigint + 1) > 366 then
    raise exception 'BOT_DATE_RANGE_EXCEEDED' using errcode = '22023';
  end if;

  v_period_days := (p_to_date - p_from_date + 1)::integer;

  v_provider := pg_catalog.lower(pg_catalog.btrim(coalesce(p_provider, 'all')));
  if v_provider not in ('all', 'hrp_direct', 'hrp_ctv', 'vendor') then
    raise exception 'BOT_INVALID_PROVIDER' using errcode = '22023';
  end if;

  with eligible_rows as (
    select
      coalesce(
        (e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date,
        e.first_work_date
      ) as effective_recruitment_date
    from public.direct_entries e
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
   where s.state = 'SUBMITTED'
     and e.deleted_at is null
     and e.voided_at is null
     and e.loan_rejected_at is null
     and e.intake_confirmation_status = 'CONFIRMED'
     and e.counts_for_recruitment_kpi = true
     and (
       v_provider = 'all'
       or (v_provider = 'hrp_direct' and e.provider_type = 'hrp' and e.collaborator_id is null)
       or (v_provider = 'hrp_ctv' and e.provider_type = 'hrp' and e.collaborator_id is not null)
       or (v_provider = 'vendor' and e.provider_type = 'vendor')
     )
     and coalesce(
       (e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date,
       e.first_work_date
     ) >= p_from_date
     and coalesce(
       (e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date,
       e.first_work_date
     ) <= p_to_date
  ),
  daily_counts as (
    select
      er.effective_recruitment_date as hire_date,
      pg_catalog.count(*)::integer as day_count
    from eligible_rows er
    group by er.effective_recruitment_date
  ),
  summary_agg as (
    select
      coalesce(pg_catalog.sum(dc.day_count), 0)::integer as total_hired,
      pg_catalog.count(*)::integer as active_days_count,
      pg_catalog.round(
        (coalesce(pg_catalog.sum(dc.day_count), 0)::numeric / v_period_days::numeric),
        2
      )::double precision as avg_daily_count,
      coalesce(pg_catalog.max(dc.day_count), 0)::integer as peak_daily_count,
      (
        select pg_catalog.to_char(dc2.hire_date, 'YYYY-MM-DD')
          from daily_counts dc2
         order by dc2.day_count desc, dc2.hire_date asc
         limit 1
      ) as peak_date,
      coalesce(
        (
          select pg_catalog.jsonb_agg(
            pg_catalog.jsonb_build_object(
              'date', pg_catalog.to_char(dc3.hire_date, 'YYYY-MM-DD'),
              'count', dc3.day_count
            )
            order by dc3.hire_date asc
          )
            from daily_counts dc3
        ),
        '[]'::jsonb
      ) as daily_series
    from daily_counts dc
  )
  select pg_catalog.jsonb_build_object(
    'schema_version', 'bot_reporting.recruitment_summary.v1',
    'period', pg_catalog.jsonb_build_object(
      'from_date', pg_catalog.to_char(p_from_date, 'YYYY-MM-DD'),
      'to_date', pg_catalog.to_char(p_to_date, 'YYYY-MM-DD'),
      'period_days', v_period_days,
      'timezone', 'Asia/Ho_Chi_Minh',
      'provider', v_provider
    ),
    'kpi_definition', pg_catalog.jsonb_build_object(
      'entity', 'eligible_submitted_direct_entries',
      'hired_rule', 'confirmed_and_counts_for_recruitment_kpi_v2'
    ),
    'summary', pg_catalog.jsonb_build_object(
      'total_hired', sa.total_hired,
      'active_days_count', sa.active_days_count,
      'avg_daily_count', sa.avg_daily_count,
      'peak_daily_count', sa.peak_daily_count,
      'peak_date', sa.peak_date
    ),
    'daily_series', sa.daily_series
  )
    into v_result
    from summary_agg sa;

  return v_result;
end;
$function$;

revoke all on function bot_reporting.recruitment_summary_v1(date, date, text)
  from public, anon, authenticated, service_role;
grant execute on function bot_reporting.recruitment_summary_v1(date, date, text)
  to n8n_bi_reader;

-- -----------------------------------------------------------------------------
-- 6. Restore installer role and remove temporary SET membership
-- -----------------------------------------------------------------------------

do $cleanup_bot_reporting_ownership$
declare
  v_prev_role name := pg_catalog.current_setting('mini_bi.bot_reporting_prev_role', true);
  v_added_set boolean := pg_catalog.current_setting('mini_bi.bot_reporting_added_set_membership', true) = 'true';
begin
  if v_prev_role is null or v_prev_role = session_user then
    execute 'reset role';
  else
    execute pg_catalog.format('set local role %I', v_prev_role);
  end if;

  if v_added_set then
    execute pg_catalog.format(
      'revoke bot_reporting_owner from %I granted by %I',
      current_user,
      current_user
    );
  end if;
end
$cleanup_bot_reporting_ownership$;

-- -----------------------------------------------------------------------------
-- 7. Fail-closed inline postcheck (OID-based so non-superuser installers pass)
-- -----------------------------------------------------------------------------

do $postcheck$
declare
  v_owner record;
  v_reader record;
  v_reader_gucs text[];
  v_schema record;
  v_fn record;
  v_overload_count integer;
  v_entry_cols text[];
  v_sub_cols text[];
  v_expected_entry_cols constant text[] := array[
    'collaborator_id',
    'counts_for_recruitment_kpi',
    'deleted_at',
    'entry_id',
    'first_work_date',
    'intake_confirmation_status',
    'intake_confirmed_at',
    'loan_rejected_at',
    'provider_type',
    'submission_id',
    'voided_at'
  ];
  v_expected_sub_cols constant text[] := array[
    'state',
    'submission_id'
  ];
  v_tbl text;
  v_tbl_oid oid;
  v_overview_oid oid;
  v_policy_count integer;
begin
  -- 7.1 Verify bot_reporting_owner role attributes and isolation
  select r.oid,
         r.rolcanlogin,
         r.rolinherit,
         r.rolsuper,
         r.rolcreatedb,
         r.rolcreaterole,
         r.rolreplication,
         r.rolbypassrls
    into v_owner
    from pg_catalog.pg_roles r
   where r.rolname = 'bot_reporting_owner';

  if not found
     or v_owner.rolcanlogin
     or v_owner.rolinherit
     or v_owner.rolsuper
     or v_owner.rolcreatedb
     or v_owner.rolcreaterole
     or v_owner.rolreplication
     or v_owner.rolbypassrls then
    raise exception 'Migration 20261214110000 postcheck failed: invalid bot_reporting_owner attributes'
      using errcode = '55000';
  end if;

  if exists (
       select 1
         from pg_catalog.pg_auth_members m
        where m.member = v_owner.oid
     ) then
    raise exception 'Migration 20261214110000 postcheck failed: bot_reporting_owner must not inherit any role'
      using errcode = '55000';
  end if;

  if exists (
       select 1
         from pg_catalog.pg_auth_members m
        where m.roleid = v_owner.oid
          and m.member = current_user::pg_catalog.regrole
          and m.grantor = current_user::pg_catalog.regrole
     ) then
    raise exception 'Migration 20261214110000 postcheck failed: temporary self-granted SET membership on bot_reporting_owner survived'
      using errcode = '55000';
  end if;

  if pg_catalog.pg_has_role('n8n_bi_reader', v_owner.oid, 'MEMBER')
     or pg_catalog.pg_has_role('anon', v_owner.oid, 'MEMBER')
     or pg_catalog.pg_has_role('authenticated', v_owner.oid, 'MEMBER')
     or pg_catalog.pg_has_role('service_role', v_owner.oid, 'MEMBER') then
    raise exception 'Migration 20261214110000 postcheck failed: runtime role must not be a member of bot_reporting_owner'
      using errcode = '55000';
  end if;

  if pg_catalog.has_database_privilege(v_owner.oid, pg_catalog.current_database(), 'CREATE') then
    raise exception 'Migration 20261214110000 postcheck failed: bot_reporting_owner must not retain CREATE on database'
      using errcode = '55000';
  end if;

  -- 7.2 Verify n8n_bi_reader role attributes, memberships, and GUCs
  select r.oid,
         r.rolcanlogin,
         r.rolinherit,
         r.rolsuper,
         r.rolcreatedb,
         r.rolcreaterole,
         r.rolreplication,
         r.rolbypassrls,
         r.rolconnlimit
    into v_reader
    from pg_catalog.pg_roles r
   where r.rolname = 'n8n_bi_reader';

  if not found
     or v_reader.rolcanlogin
     or v_reader.rolinherit
     or v_reader.rolsuper
     or v_reader.rolcreatedb
     or v_reader.rolcreaterole
     or v_reader.rolreplication
     or v_reader.rolbypassrls
     or v_reader.rolconnlimit <> 5 then
    raise exception 'Migration 20261214110000 postcheck failed: invalid n8n_bi_reader attributes'
      using errcode = '55000';
  end if;

  if exists (
       select 1
         from pg_catalog.pg_auth_members m
        where m.member = v_reader.oid
     ) then
    raise exception 'Migration 20261214110000 postcheck failed: n8n_bi_reader must have zero role memberships'
      using errcode = '55000';
  end if;

  select coalesce(s.setconfig, array[]::text[])
    into v_reader_gucs
    from pg_catalog.pg_db_role_setting s
   where s.setrole = v_reader.oid
     and s.setdatabase = 0;

  v_reader_gucs := coalesce(v_reader_gucs, array[]::text[]);

  if not ('default_transaction_read_only=on' = any(v_reader_gucs))
     or not ('statement_timeout=10s' = any(v_reader_gucs))
     or not ('lock_timeout=2s' = any(v_reader_gucs))
     or not ('idle_in_transaction_session_timeout=15s' = any(v_reader_gucs))
     or not ('search_path=""' = any(v_reader_gucs) or 'search_path=' = any(v_reader_gucs)) then
    raise exception 'Migration 20261214110000 postcheck failed: missing required role GUC defaults on n8n_bi_reader (%)' , v_reader_gucs
      using errcode = '55000';
  end if;

  if pg_catalog.current_setting('server_version_num')::integer >= 170000
     and not ('transaction_timeout=15s' = any(v_reader_gucs)) then
    raise exception 'Migration 20261214110000 postcheck failed: missing transaction_timeout=15s on PG17+ for n8n_bi_reader'
      using errcode = '55000';
  end if;

  -- 7.3 Verify bot_reporting schema ownership and ACLs
  select n.oid, n.nspowner
    into v_schema
    from pg_catalog.pg_namespace n
   where n.nspname = 'bot_reporting';

  if not found or v_schema.nspowner <> v_owner.oid then
    raise exception 'Migration 20261214110000 postcheck failed: bot_reporting schema missing or wrong owner'
      using errcode = '55000';
  end if;

  if not pg_catalog.has_schema_privilege(v_reader.oid, v_schema.oid, 'USAGE')
     or pg_catalog.has_schema_privilege(v_reader.oid, v_schema.oid, 'CREATE')
     or pg_catalog.has_schema_privilege('public', v_schema.oid, 'USAGE')
     or pg_catalog.has_schema_privilege('public', v_schema.oid, 'CREATE')
     or pg_catalog.has_schema_privilege('anon', v_schema.oid, 'USAGE')
     or pg_catalog.has_schema_privilege('authenticated', v_schema.oid, 'USAGE')
     or pg_catalog.has_schema_privilege('service_role', v_schema.oid, 'USAGE') then
    raise exception 'Migration 20261214110000 postcheck failed: bot_reporting schema ACL mismatch'
      using errcode = '55000';
  end if;

  -- 7.4 Verify function signature, owner, SECURITY DEFINER, proconfig, and ACLs
  select pg_catalog.count(*)::integer
    into v_overload_count
    from pg_catalog.pg_proc p
   where p.pronamespace = v_schema.oid
     and p.proname = 'recruitment_summary_v1';

  if v_overload_count <> 1 then
    raise exception 'Migration 20261214110000 postcheck failed: expected exactly 1 overload for bot_reporting.recruitment_summary_v1, got %', v_overload_count
      using errcode = '55000';
  end if;

  select p.oid,
         p.proowner,
         p.prosecdef,
         p.provolatile,
         coalesce(p.proconfig, array[]::text[]) as proconfig,
         p.proacl,
         pg_catalog.pg_get_function_identity_arguments(p.oid) as identity_args
    into v_fn
    from pg_catalog.pg_proc p
   where p.pronamespace = v_schema.oid
     and p.proname = 'recruitment_summary_v1';

  if not found
     or v_fn.identity_args <> 'p_from_date date, p_to_date date, p_provider text'
     or v_fn.proowner <> v_owner.oid
     or not v_fn.prosecdef
     or v_fn.provolatile <> 's'
     or not ('search_path=pg_catalog' = any(v_fn.proconfig))
     or not ('statement_timeout=10s' = any(v_fn.proconfig))
     or not ('lock_timeout=2s' = any(v_fn.proconfig)) then
    raise exception 'Migration 20261214110000 postcheck failed: bot_reporting.recruitment_summary_v1 security contract mismatch'
      using errcode = '55000';
  end if;

  if not pg_catalog.has_function_privilege(v_reader.oid, v_fn.oid, 'EXECUTE')
     or pg_catalog.has_function_privilege('public', v_fn.oid, 'EXECUTE')
     or pg_catalog.has_function_privilege('anon', v_fn.oid, 'EXECUTE')
     or pg_catalog.has_function_privilege('authenticated', v_fn.oid, 'EXECUTE')
     or pg_catalog.has_function_privilege('service_role', v_fn.oid, 'EXECUTE')
     or exists (
       select 1
         from pg_catalog.aclexplode(
           coalesce(v_fn.proacl, pg_catalog.acldefault('f', v_fn.proowner))
         ) a
        where a.grantee = 0
          and a.privilege_type = 'EXECUTE'
     ) then
    raise exception 'Migration 20261214110000 postcheck failed: bot_reporting.recruitment_summary_v1 EXECUTE ACL mismatch'
      using errcode = '55000';
  end if;

  -- 7.5 Verify minimal column-level SELECT and narrow RLS on direct_entries & submissions
  if not exists (
       select 1
         from pg_catalog.pg_class c
        where c.oid = 'public.direct_entries'::pg_catalog.regclass
          and c.relrowsecurity
          and c.relforcerowsecurity
     )
     or not exists (
       select 1
         from pg_catalog.pg_class c
        where c.oid = 'public.direct_entry_submissions'::pg_catalog.regclass
          and c.relrowsecurity
          and c.relforcerowsecurity
     ) then
    raise exception 'Migration 20261214110000 postcheck failed: FORCE ROW LEVEL SECURITY must remain enabled on direct_entries and direct_entry_submissions'
      using errcode = '55000';
  end if;

  if pg_catalog.has_table_privilege(
       v_owner.oid,
       'public.direct_entries'::pg_catalog.regclass,
       'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER'
     )
     or pg_catalog.has_table_privilege(
       v_owner.oid,
       'public.direct_entry_submissions'::pg_catalog.regclass,
       'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER'
     ) then
    raise exception 'Migration 20261214110000 postcheck failed: bot_reporting_owner must not hold table-level privileges on direct_entries or direct_entry_submissions'
      using errcode = '55000';
  end if;

  select coalesce(pg_catalog.array_agg(a.attname::text order by a.attname), array[]::text[])
    into v_entry_cols
    from pg_catalog.pg_attribute a
   where a.attrelid = 'public.direct_entries'::pg_catalog.regclass
     and a.attnum > 0
     and not a.attisdropped
     and pg_catalog.has_column_privilege(v_owner.oid, a.attrelid, a.attname, 'SELECT');

  if v_entry_cols <> v_expected_entry_cols
     or pg_catalog.has_column_privilege(v_owner.oid, 'public.direct_entries'::pg_catalog.regclass, 'worker_details', 'SELECT') then
    raise exception 'Migration 20261214110000 postcheck failed: bot_reporting_owner column grants on direct_entries mismatch (%)' , v_entry_cols
      using errcode = '55000';
  end if;

  select coalesce(pg_catalog.array_agg(a.attname::text order by a.attname), array[]::text[])
    into v_sub_cols
    from pg_catalog.pg_attribute a
   where a.attrelid = 'public.direct_entry_submissions'::pg_catalog.regclass
     and a.attnum > 0
     and not a.attisdropped
     and pg_catalog.has_column_privilege(v_owner.oid, a.attrelid, a.attname, 'SELECT');

  if v_sub_cols <> v_expected_sub_cols then
    raise exception 'Migration 20261214110000 postcheck failed: bot_reporting_owner column grants on direct_entry_submissions mismatch (%)' , v_sub_cols
      using errcode = '55000';
  end if;

  select pg_catalog.count(*)::integer
    into v_policy_count
    from pg_catalog.pg_policies pol
   where pol.schemaname = 'public'
     and (
       (pol.tablename = 'direct_entries'
        and pol.policyname = 'bot_reporting_owner_select_eligible_direct_entries'
        and pol.cmd = 'SELECT'
        and pol.roles = array['bot_reporting_owner']::name[])
       or
       (pol.tablename = 'direct_entry_submissions'
        and pol.policyname = 'bot_reporting_owner_select_submitted_direct_entry_submissions'
        and pol.cmd = 'SELECT'
        and pol.roles = array['bot_reporting_owner']::name[])
     );

  if v_policy_count <> 2 then
    raise exception 'Migration 20261214110000 postcheck failed: expected 2 narrow bot_reporting_owner RLS policies, got %', v_policy_count
      using errcode = '55000';
  end if;

  -- 7.6 Verify negative table and function privileges on n8n_bi_reader & bot_reporting_owner
  foreach v_tbl in array array[
    'public.direct_entries',
    'public.direct_entry_submissions',
    'public.direct_entry_app_users',
    'public.worker_profiles',
    'public.direct_entry_payments',
    'public.schema_migrations'
  ] loop
    v_tbl_oid := pg_catalog.to_regclass(v_tbl);
    if v_tbl_oid is not null then
      if pg_catalog.has_table_privilege(
           v_reader.oid,
           v_tbl_oid,
           'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER'
         )
         or pg_catalog.has_any_column_privilege(
           v_reader.oid,
           v_tbl_oid,
           'SELECT, INSERT, UPDATE, REFERENCES'
         ) then
        raise exception 'Migration 20261214110000 postcheck failed: n8n_bi_reader has unexpected privilege on %', v_tbl
          using errcode = '55000';
      end if;

      if v_tbl not in ('public.direct_entries', 'public.direct_entry_submissions')
         and (
           pg_catalog.has_table_privilege(
             v_owner.oid,
             v_tbl_oid,
             'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER'
           )
           or pg_catalog.has_any_column_privilege(
             v_owner.oid,
             v_tbl_oid,
             'SELECT, INSERT, UPDATE, REFERENCES'
           )
         ) then
        raise exception 'Migration 20261214110000 postcheck failed: bot_reporting_owner has unexpected privilege on %', v_tbl
          using errcode = '55000';
      end if;
    end if;
  end loop;

  v_overview_oid := pg_catalog.to_regprocedure('public.direct_entry_reporting_overview(uuid, uuid, date, date, text)');
  if v_overview_oid is not null then
    if pg_catalog.has_function_privilege(v_reader.oid, v_overview_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege(v_owner.oid, v_overview_oid, 'EXECUTE') then
      raise exception 'Migration 20261214110000 postcheck failed: bot roles must not hold EXECUTE on public.direct_entry_reporting_overview'
        using errcode = '55000';
    end if;
  end if;
end
$postcheck$;

commit;

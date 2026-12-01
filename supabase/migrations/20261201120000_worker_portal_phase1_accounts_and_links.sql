-- =============================================================================
-- Worker Portal Phase 1: Worker Accounts, Verified Episode Links, Isolation & RPCs
--
-- Scope (100% forward migration):
--   1. Tables (`ENABLE + FORCE ROW LEVEL SECURITY`, 0 policies, REVOKE ALL):
--      - `public.worker_accounts` (1:1 normalized 12-digit CCCD, opaque
--        `nld_<32hex>` login code, lifecycle state PROVISIONING/ACTIVE/LOCKED,
--        `session_revoked_before`, lock metadata).
--      - `public.worker_account_entry_links` (episode provenance links with
--        partial UNIQUE `(entry_id) WHERE link_state = 'VERIFIED'`).
--      - `public.worker_account_events` (append-only immutable audit log storing
--        only `cccd_masked`, NEVER raw CCCD or password).
--   2. Internal helpers & triggers:
--      - `worker_account__internal_normalize_cccd(text)` (preserves leading 0)
--      - `worker_account__internal_mask_cccd(text)` (`********` + last 4)
--      - `worker_account__internal_is_worker_app_user(uuid)`
--      - `worker_account__internal_assert_worker_session(uuid, uuid)`
--      - `worker_account__internal_entry_reconciliation_reasons(uuid)`
--      - `worker_account_entry_links_sync_trg` (AFTER UPDATE on `direct_entries`:
--        auto-revokes `VERIFIED` links on `ENTRY_DELETED`, `ENTRY_VOIDED`, or
--        `ENTRY_CCCD_MISMATCH` unless `app.worker_cccd_owner_correction` matches)
--      - Bidirectional isolation triggers with `authz_user_group_members`
--   3. 4-Way Isolation Updates:
--      - `direct_entry_authz__internal_is_external_account(uuid)`
--      - `direct_entry_authz__internal_resolve_effective_grants(uuid)`
--      - `direct_entry_resolve_actor_context(uuid)` (+ `worker_account` branch)
--      - `direct_entry_assert_actor_mapping(uuid, uuid)`
--      - `direct_entry_assert_actor_external_account_provisioner(uuid, uuid)`
--      - `hr_bulletin__internal_assert_active_actor(uuid, uuid)`
--      - `attendance__internal_is_non_employee_account(uuid, timestamptz)`
--      - `work_report_assert_actor(uuid, uuid, text)`
--      - `partner__internal_assert_partner_session(uuid, uuid, boolean, text)`
--      - `direct_entry_authz_assign_group_member_admin(...)`
--   4. Exact 14 `service_role` RPCs (`SECURITY DEFINER`, `search_path=pg_catalog, public`).
--   5. Fail-closed `$postcheck$` aligning owner, definer, search_path, RLS & ACLs.
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Tables, Indexes & RLS Hardening
-- =============================================================================

create table public.worker_accounts (
  worker_account_id uuid primary key default gen_random_uuid(),
  cccd_normalized text not null unique
    constraint worker_accounts_cccd_chk check (cccd_normalized ~ '^[0-9]{12}$'),
  cccd_last4 text not null
    constraint worker_accounts_cccd_last4_chk check (
      cccd_last4 ~ '^[0-9]{4}$' and cccd_last4 = pg_catalog.right(cccd_normalized, 4)
    ),
  internal_login_code text not null unique
    constraint worker_accounts_login_code_chk check (internal_login_code ~ '^nld_[a-f0-9]{32}$'),
  app_user_id uuid unique
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  provision_intent_id uuid unique
    references public.direct_entry_account_operation_intents(intent_id) on delete restrict,
  display_name text not null
    constraint worker_accounts_display_name_chk check (
      pg_catalog.btrim(display_name) = display_name
      and pg_catalog.length(display_name) between 1 and 256
    ),
  account_state text not null default 'PROVISIONING'
    constraint worker_accounts_state_chk check (account_state in ('PROVISIONING', 'ACTIVE', 'LOCKED')),
  must_change_password boolean not null default false,
  activated_at timestamptz,
  password_changed_at timestamptz,
  session_revoked_before timestamptz not null default pg_catalog.clock_timestamp(),
  locked_at timestamptz,
  locked_by_app_user_id uuid
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  lock_reason text
    constraint worker_accounts_lock_reason_chk check (
      lock_reason is null or (pg_catalog.btrim(lock_reason) = lock_reason and pg_catalog.length(lock_reason) between 1 and 500)
    ),
  version integer not null default 1
    constraint worker_accounts_version_chk check (version >= 1),
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint worker_accounts_state_invariants_chk check (
    (
      account_state = 'PROVISIONING'
      and app_user_id is null
      and activated_at is null
      and locked_at is null
      and locked_by_app_user_id is null
      and lock_reason is null
    )
    or (
      account_state = 'ACTIVE'
      and app_user_id is not null
      and activated_at is not null
      and locked_at is null
      and locked_by_app_user_id is null
      and lock_reason is null
    )
    or (
      account_state = 'LOCKED'
      and app_user_id is not null
      and activated_at is not null
      and locked_at is not null
    )
  )
);

create trigger worker_accounts_set_updated_at
  before update on public.worker_accounts
  for each row execute function public.set_updated_at();

alter table public.worker_accounts enable row level security;
alter table public.worker_accounts force row level security;
revoke all on table public.worker_accounts
  from public, anon, authenticated, service_role;

comment on table public.worker_accounts is
  'Worker portal accounts keyed 1:1 by normalized 12-digit CCCD with opaque internal_login_code. Never stores plaintext passwords.';

create table public.worker_account_entry_links (
  link_id uuid primary key default gen_random_uuid(),
  worker_account_id uuid not null
    references public.worker_accounts(worker_account_id) on delete restrict,
  entry_id uuid not null
    references public.direct_entries(entry_id) on delete restrict,
  link_state text not null
    constraint worker_account_entry_links_state_chk check (
      link_state in ('VERIFIED', 'NEEDS_RECONCILIATION', 'REVOKED')
    ),
  verified_cccd_snapshot text
    constraint worker_account_entry_links_cccd_chk check (
      verified_cccd_snapshot is null or verified_cccd_snapshot ~ '^[0-9]{12}$'
    ),
  verified_entry_version integer
    constraint worker_account_entry_links_version_chk check (
      verified_entry_version is null or verified_entry_version >= 1
    ),
  verified_at timestamptz,
  verified_by_app_user_id uuid
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  revoked_at timestamptz,
  revoked_by_app_user_id uuid
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  revocation_reason text
    constraint worker_account_entry_links_revocation_reason_chk check (
      revocation_reason is null or pg_catalog.length(pg_catalog.btrim(revocation_reason)) between 1 and 500
    ),
  reconciliation_reason text
    constraint worker_account_entry_links_reconciliation_reason_chk check (
      reconciliation_reason is null or pg_catalog.length(pg_catalog.btrim(reconciliation_reason)) between 1 and 500
    ),
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint worker_account_entry_links_state_invariants_chk check (
    (
      link_state = 'VERIFIED'
      and verified_cccd_snapshot is not null
      and verified_entry_version is not null
      and verified_at is not null
      and revoked_at is null
    )
    or (
      link_state = 'NEEDS_RECONCILIATION'
      and revoked_at is null
    )
    or (
      link_state = 'REVOKED'
      and revoked_at is not null
      and revocation_reason is not null
    )
  )
);

create unique index worker_account_entry_links_verified_entry_uidx
  on public.worker_account_entry_links (entry_id)
  where link_state = 'VERIFIED';

create index worker_account_entry_links_account_state_idx
  on public.worker_account_entry_links (worker_account_id, link_state, entry_id);

create index worker_account_entry_links_entry_created_idx
  on public.worker_account_entry_links (entry_id, created_at desc, link_id desc);

create trigger worker_account_entry_links_set_updated_at
  before update on public.worker_account_entry_links
  for each row execute function public.set_updated_at();

alter table public.worker_account_entry_links enable row level security;
alter table public.worker_account_entry_links force row level security;
revoke all on table public.worker_account_entry_links
  from public, anon, authenticated, service_role;

comment on table public.worker_account_entry_links is
  'Verified provenance links between public.worker_accounts and public.direct_entries episodes.';

create table public.worker_account_events (
  event_id uuid primary key default gen_random_uuid(),
  worker_account_id uuid
    references public.worker_accounts(worker_account_id) on delete restrict,
  entry_id uuid
    references public.direct_entries(entry_id) on delete restrict,
  event_type text not null
    constraint worker_account_events_type_chk check (
      pg_catalog.length(pg_catalog.btrim(event_type)) between 1 and 96
    ),
  actor_auth_subject uuid,
  actor_app_user_id uuid
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  cccd_masked text not null
    constraint worker_account_events_cccd_masked_chk check (
      cccd_masked ~ '^(\*{8}[0-9]{4}|\*{12})$'
    ),
  payload jsonb not null default '{}'::jsonb,
  reason text,
  created_at timestamptz not null default pg_catalog.clock_timestamp()
);

create index worker_account_events_account_idx
  on public.worker_account_events (worker_account_id, created_at desc, event_id asc);

create index worker_account_events_entry_idx
  on public.worker_account_events (entry_id, created_at desc, event_id asc)
  where entry_id is not null;

create trigger worker_account_events_immutable_trg
  before update or delete on public.worker_account_events
  for each row execute function public.direct_entry_reject_immutable_change();

alter table public.worker_account_events enable row level security;
alter table public.worker_account_events force row level security;
revoke all on table public.worker_account_events
  from public, anon, authenticated, service_role;

comment on table public.worker_account_events is
  'Append-only worker account lifecycle and link audit events. Stores masked CCCD only; never raw CCCD or passwords.';

-- =============================================================================
-- SECTION 2: Internal Helpers & Isolation / Sync Triggers
-- =============================================================================

create or replace function public.worker_account__internal_normalize_cccd(
  p_raw text
)
returns text
language sql
immutable
set search_path = pg_catalog
as $function$
  select case
    when p_raw is null then null::text
    else (
      select case
        when v_cleaned ~ '^[0-9]{12}$' then v_cleaned
        else null::text
      end
      from (
        select pg_catalog.regexp_replace(p_raw, '[\s.\-]+', '', 'g') as v_cleaned
      ) s
    )
  end
$function$;

revoke all on function public.worker_account__internal_normalize_cccd(text)
  from public, anon, authenticated, service_role;

create or replace function public.worker_account__internal_mask_cccd(
  p_cccd text
)
returns text
language sql
immutable
set search_path = pg_catalog
as $function$
  select case
    when p_cccd is not null and p_cccd ~ '^[0-9]{12}$'
      then '********' || pg_catalog.right(p_cccd, 4)
    else '************'
  end
$function$;

revoke all on function public.worker_account__internal_mask_cccd(text)
  from public, anon, authenticated, service_role;

create or replace function public.worker_account__internal_mask_phone(
  p_raw text
)
returns text
language sql
immutable
set search_path = pg_catalog
as $function$
  select case
    when p_raw is null or pg_catalog.btrim(p_raw) = '' then null::text
    else (
      select case
        when pg_catalog.length(v_digits) >= 7
          then pg_catalog.repeat('*', greatest(pg_catalog.length(v_digits) - 4, 3))
               || pg_catalog.right(v_digits, 4)
        when pg_catalog.length(v_digits) >= 4
          then pg_catalog.repeat('*', pg_catalog.length(v_digits) - 2)
               || pg_catalog.right(v_digits, 2)
        else '****'::text
      end
      from (
        select pg_catalog.regexp_replace(pg_catalog.btrim(p_raw), '[^0-9]', '', 'g') as v_digits
      ) s
    )
  end
$function$;

revoke all on function public.worker_account__internal_mask_phone(text)
  from public, anon, authenticated, service_role;

create or replace function public.worker_account__internal_mask_address(
  p_raw text
)
returns text
language sql
immutable
set search_path = pg_catalog
as $function$
  select case
    when p_raw is null or pg_catalog.btrim(p_raw) = '' then null::text
    else (
      select case
        when coalesce(pg_catalog.array_length(v_parts, 1), 0) >= 2
          then '***, ' || v_parts[pg_catalog.array_length(v_parts, 1)]
        else '***'::text
      end
      from (
        select array(
          select pg_catalog.btrim(seg)
            from pg_catalog.unnest(pg_catalog.string_to_array(p_raw, ',')) as seg
           where pg_catalog.btrim(seg) <> ''
        ) as v_parts
      ) s
    )
  end
$function$;

revoke all on function public.worker_account__internal_mask_address(text)
  from public, anon, authenticated, service_role;

create or replace function public.worker_account__internal_is_worker_app_user(
  p_app_user_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select p_app_user_id is not null
     and exists (
       select 1
         from public.worker_accounts wa
        where wa.app_user_id = p_app_user_id
     )
$function$;

revoke all on function public.worker_account__internal_is_worker_app_user(uuid)
  from public, anon, authenticated, service_role;

create or replace function public.worker_account__internal_assert_worker_session(
  p_auth_subject uuid,
  p_app_user_id uuid
)
returns public.worker_accounts
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_user public.direct_entry_app_users%rowtype;
  v_wa public.worker_accounts%rowtype;
begin
  if p_auth_subject is null or p_app_user_id is null then
    raise exception 'WORKER_PORTAL_FORBIDDEN' using errcode = '42501';
  end if;

  select u.*
    into v_user
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id
     and u.auth_subject = p_auth_subject;

  if not found or not coalesce(v_user.enabled, false) or not coalesce(v_user.authz_managed, false) then
    raise exception 'WORKER_PORTAL_FORBIDDEN' using errcode = '42501';
  end if;

  select wa.*
    into v_wa
    from public.worker_accounts wa
   where wa.app_user_id = p_app_user_id;

  if not found
     or v_wa.activated_at is null
     or v_wa.account_state <> 'ACTIVE' then
    raise exception 'WORKER_PORTAL_FORBIDDEN' using errcode = '42501';
  end if;

  return v_wa;
end;
$function$;

revoke all on function public.worker_account__internal_assert_worker_session(uuid, uuid)
  from public, anon, authenticated, service_role;

create or replace function public.worker_account__internal_entry_reconciliation_reasons(
  p_entry_id uuid
)
returns text[]
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_entry public.direct_entries%rowtype;
  v_submission_state text := null;
  v_reasons text[] := array[]::text[];
  v_cccd text := null;
  v_display_name text;
  v_dob text := null;
  v_today_vn date := public.direct_entry_authorization_date();
  v_entry_status text := 'UNCONFIRMED';
begin
  if p_entry_id is null then
    return array['ENTRY_NOT_FOUND']::text[];
  end if;

  select e.*
    into v_entry
    from public.direct_entries e
   where e.entry_id = p_entry_id;

  if not found then
    return array['ENTRY_NOT_FOUND']::text[];
  end if;

  select s.state
    into v_submission_state
    from public.direct_entry_submissions s
   where s.submission_id = v_entry.submission_id;

  if v_submission_state is distinct from 'SUBMITTED' then
    v_reasons := array_append(v_reasons, 'ENTRY_NOT_SUBMITTED');
  end if;

  if v_entry.deleted_at is not null then
    v_reasons := array_append(v_reasons, 'ENTRY_DELETED');
  end if;

  if v_entry.voided_at is not null then
    v_reasons := array_append(v_reasons, 'ENTRY_VOIDED');
  end if;

  if v_entry.worker_details->'national_id'->>'state' is distinct from 'provided' then
    v_reasons := array_append(v_reasons, 'MISSING_CCCD');
  else
    v_cccd := public.worker_account__internal_normalize_cccd(
      v_entry.worker_details->'national_id'->>'value'
    );
    if v_cccd is null then
      v_reasons := array_append(v_reasons, 'INVALID_CCCD');
    end if;
  end if;

  if v_cccd is not null and v_entry.deleted_at is null and v_entry.voided_at is null then
    v_display_name := nullif(
      pg_catalog.lower(
        pg_catalog.regexp_replace(
          pg_catalog.btrim(coalesce(v_entry.worker_details->>'display_name', '')),
          '\s+',
          ' ',
          'g'
        )
      ),
      ''
    );

    if v_entry.worker_details->'date_of_birth'->>'state' = 'provided' then
      v_dob := nullif(pg_catalog.btrim(v_entry.worker_details->'date_of_birth'->>'value'), '');
    end if;

    select coalesce((
      select st.status
        from public.direct_entry_employment_status_events st
       where st.entry_id = v_entry.entry_id
         and (st.effective_date is null or st.effective_date <= v_today_vn)
         and not exists (
           select 1
             from public.direct_entry_employment_status_events sup
            where sup.supersedes_event_id = st.event_id
         )
       order by st.effective_date desc nulls last, st.version desc
       limit 1
    ), 'UNCONFIRMED')
      into v_entry_status;

    if v_display_name is not null and exists (
      select 1
        from public.direct_entries o
        join public.direct_entry_submissions os on os.submission_id = o.submission_id
       where o.entry_id <> v_entry.entry_id
         and os.state = 'SUBMITTED'
         and o.deleted_at is null
         and o.voided_at is null
         and o.worker_details->'national_id'->>'state' = 'provided'
         and public.worker_account__internal_normalize_cccd(o.worker_details->'national_id'->>'value') = v_cccd
         and nullif(
           pg_catalog.lower(
             pg_catalog.regexp_replace(
               pg_catalog.btrim(coalesce(o.worker_details->>'display_name', '')),
               '\s+',
               ' ',
               'g'
             )
           ),
           ''
         ) is distinct from v_display_name
    ) then
      v_reasons := array_append(v_reasons, 'CONFLICTING_DISPLAY_NAME');
    end if;

    if v_dob is not null and exists (
      select 1
        from public.direct_entries o
        join public.direct_entry_submissions os on os.submission_id = o.submission_id
       where o.entry_id <> v_entry.entry_id
         and os.state = 'SUBMITTED'
         and o.deleted_at is null
         and o.voided_at is null
         and o.worker_details->'national_id'->>'state' = 'provided'
         and public.worker_account__internal_normalize_cccd(o.worker_details->'national_id'->>'value') = v_cccd
         and o.worker_details->'date_of_birth'->>'state' = 'provided'
         and nullif(pg_catalog.btrim(o.worker_details->'date_of_birth'->>'value'), '') is distinct from v_dob
    ) then
      v_reasons := array_append(v_reasons, 'CONFLICTING_BIRTH_DATE');
    end if;

    if v_entry_status <> 'OFF' and exists (
      select 1
        from public.direct_entries o
        join public.direct_entry_submissions os on os.submission_id = o.submission_id
       where o.entry_id <> v_entry.entry_id
         and os.state = 'SUBMITTED'
         and o.deleted_at is null
         and o.voided_at is null
         and o.project_id = v_entry.project_id
         and o.worker_details->'national_id'->>'state' = 'provided'
         and public.worker_account__internal_normalize_cccd(o.worker_details->'national_id'->>'value') = v_cccd
         and coalesce((
           select st.status
             from public.direct_entry_employment_status_events st
            where st.entry_id = o.entry_id
              and (st.effective_date is null or st.effective_date <= v_today_vn)
              and not exists (
                select 1
                  from public.direct_entry_employment_status_events sup
                 where sup.supersedes_event_id = st.event_id
              )
            order by st.effective_date desc nulls last, st.version desc
            limit 1
         ), 'UNCONFIRMED') <> 'OFF'
    ) then
      v_reasons := array_append(v_reasons, 'SAME_PROJECT_ACTIVE_DUPLICATE');
    end if;
  end if;

  return v_reasons;
end;
$function$;

revoke all on function public.worker_account__internal_entry_reconciliation_reasons(uuid)
  from public, anon, authenticated, service_role;

create or replace function public.worker_account__internal_sync_entry_links_trg()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_link public.worker_account_entry_links%rowtype;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_new_cccd text;
  v_reason text;
  v_bypass text := nullif(pg_catalog.current_setting('app.worker_cccd_owner_correction', true), '');
begin
  v_new_cccd := case
    when new.worker_details->'national_id'->>'state' = 'provided'
      then public.worker_account__internal_normalize_cccd(new.worker_details->'national_id'->>'value')
    else null::text
  end;

  for v_link in
    select l.*
      from public.worker_account_entry_links l
     where l.entry_id = new.entry_id
       and l.link_state = 'VERIFIED'
     for update
  loop
    if v_bypass is not null and v_bypass = v_link.worker_account_id::text then
      continue;
    end if;

    v_reason := null;
    if new.deleted_at is not null then
      v_reason := 'ENTRY_DELETED';
    elsif new.voided_at is not null then
      v_reason := 'ENTRY_VOIDED';
    elsif v_new_cccd is distinct from v_link.verified_cccd_snapshot then
      v_reason := 'ENTRY_CCCD_MISMATCH';
    end if;

    if v_reason is not null then
      update public.worker_account_entry_links
         set link_state = 'REVOKED',
             revoked_at = v_now,
             revocation_reason = v_reason,
             reconciliation_reason = case when v_reason = 'ENTRY_CCCD_MISMATCH' then 'ENTRY_CCCD_MISMATCH' else reconciliation_reason end
       where link_id = v_link.link_id;

      insert into public.worker_account_events (
        worker_account_id, entry_id, event_type, cccd_masked, payload, reason, created_at
      ) values (
        v_link.worker_account_id,
        new.entry_id,
        'ENTRY_LINK_AUTO_REVOKED',
        public.worker_account__internal_mask_cccd(v_link.verified_cccd_snapshot),
        pg_catalog.jsonb_build_object(
          'link_id', v_link.link_id,
          'revocation_reason', v_reason,
          'entry_version', new.version
        ),
        v_reason,
        v_now
      );
    end if;
  end loop;

  return new;
end;
$function$;

revoke all on function public.worker_account__internal_sync_entry_links_trg()
  from public, anon, authenticated, service_role;

drop trigger if exists worker_account_entry_links_sync_trg on public.direct_entries;
create trigger worker_account_entry_links_sync_trg
  after update on public.direct_entries
  for each row execute function public.worker_account__internal_sync_entry_links_trg();

-- Bidirectional internal group <-> worker account isolation triggers
create or replace function public.worker_account__internal_guard_group_membership()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if new.app_user_id is not null
     and public.worker_account__internal_is_worker_app_user(new.app_user_id) then
    raise exception 'WORKER_INTERNAL_GROUP_FORBIDDEN' using errcode = '42501';
  end if;
  return new;
end;
$function$;

revoke all on function public.worker_account__internal_guard_group_membership()
  from public, anon, authenticated, service_role;

drop trigger if exists authz_user_group_members_forbid_worker_account on public.authz_user_group_members;
create trigger authz_user_group_members_forbid_worker_account
  before insert or update of app_user_id, ended_at on public.authz_user_group_members
  for each row execute function public.worker_account__internal_guard_group_membership();

create or replace function public.worker_account__internal_guard_worker_account_user()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if new.app_user_id is not null
     and exists (
       select 1
         from public.authz_user_group_members m
        where m.app_user_id = new.app_user_id
          and m.ended_at is null
     ) then
    raise exception 'WORKER_INTERNAL_GROUP_FORBIDDEN' using errcode = '42501';
  end if;
  return new;
end;
$function$;

revoke all on function public.worker_account__internal_guard_worker_account_user()
  from public, anon, authenticated, service_role;

drop trigger if exists worker_accounts_forbid_internal_group_user on public.worker_accounts;
create trigger worker_accounts_forbid_internal_group_user
  before insert or update of app_user_id on public.worker_accounts
  for each row execute function public.worker_account__internal_guard_worker_account_user();

-- =============================================================================
-- SECTION 3: 4-Way Actor & Authz Isolation Updates
-- =============================================================================

create or replace function public.direct_entry_authz__internal_is_external_account(
  p_app_user_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select public.partner__internal_is_partner_app_user(p_app_user_id)
      or public.worker_account__internal_is_worker_app_user(p_app_user_id)
$function$;

revoke all on function public.direct_entry_authz__internal_is_external_account(uuid)
  from public, anon, authenticated, service_role;

create or replace function public.direct_entry_assert_actor_mapping(
  p_auth_subject uuid,
  p_app_user_id uuid
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if p_auth_subject is null or p_app_user_id is null then
    raise exception 'actor mapping denied' using errcode = '42501';
  end if;
  if public.partner__internal_is_partner_app_user(p_app_user_id)
     or public.worker_account__internal_is_worker_app_user(p_app_user_id) then
    raise exception 'actor mapping denied' using errcode = '42501';
  end if;
  if not exists (
    select 1
      from public.direct_entry_app_users u
     where u.app_user_id = p_app_user_id
       and u.auth_subject = p_auth_subject
       and u.enabled
  ) then
    raise exception 'actor mapping denied' using errcode = '42501';
  end if;
end;
$function$;

revoke all on function public.direct_entry_assert_actor_mapping(uuid, uuid)
  from public, anon, authenticated, service_role;

create or replace function public.direct_entry_assert_actor_external_account_provisioner(
  p_auth_subject uuid,
  p_app_user_id uuid
)
returns text
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if p_auth_subject is null or p_app_user_id is null then
    raise exception 'actor is not authorized for external account provisioning' using errcode = '42501';
  end if;

  if public.partner__internal_is_partner_app_user(p_app_user_id)
     or public.worker_account__internal_is_worker_app_user(p_app_user_id) then
    raise exception 'actor is not authorized for external account provisioning' using errcode = '42501';
  end if;

  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  if public.direct_entry_authz__internal_has_paired_capability(
       p_app_user_id, 'worker_account_provision', 'ALL', null
     )
     or public.direct_entry_authz__internal_has_paired_capability(
       p_app_user_id, 'vendor_account_provision', 'ALL', null
     ) then
    return 'external_account_provision';
  end if;

  raise exception 'actor is not authorized for external account provisioning' using errcode = '42501';
end;
$function$;

revoke all on function public.direct_entry_assert_actor_external_account_provisioner(uuid, uuid)
  from public, anon, authenticated, service_role;

create or replace function public.hr_bulletin__internal_assert_active_actor(
  p_auth_subject uuid,
  p_app_user_id uuid
)
returns timestamptz
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_created_at timestamptz;
begin
  if p_auth_subject is null or p_app_user_id is null then
    raise exception 'BULLETIN_ACTOR_FORBIDDEN' using errcode = '42501';
  end if;

  if public.partner__internal_is_partner_app_user(p_app_user_id)
     or public.worker_account__internal_is_worker_app_user(p_app_user_id) then
    raise exception 'BULLETIN_ACTOR_FORBIDDEN' using errcode = '42501';
  end if;

  select u.created_at
    into v_created_at
    from public.direct_entry_app_users u
   where u.auth_subject = p_auth_subject
     and u.app_user_id = p_app_user_id
     and u.enabled = true
     and coalesce(u.authz_managed, false) = true;

  if not found then
    raise exception 'BULLETIN_ACTOR_FORBIDDEN' using errcode = '42501';
  end if;

  return greatest(pg_catalog.clock_timestamp() - interval '7 days', v_created_at);
end;
$function$;

revoke all on function public.hr_bulletin__internal_assert_active_actor(uuid, uuid)
  from public, anon, authenticated, service_role;

create or replace function public.attendance__internal_is_non_employee_account(
  p_app_user_id uuid,
  p_as_of timestamp with time zone default null::timestamp with time zone
)
returns boolean
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
begin
  return public.partner__internal_is_partner_app_user(p_app_user_id)
      or public.worker_account__internal_is_worker_app_user(p_app_user_id);
end;
$function$;

revoke all on function public.attendance__internal_is_non_employee_account(uuid, timestamp with time zone)
  from public, anon, authenticated, service_role;

create or replace function public.work_report_assert_actor(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_capability text default null::text
)
returns void
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
begin
  if p_auth_subject is null or p_app_user_id is null then
    raise exception 'WORK_REPORT_ACTOR_DENIED' using errcode = '42501';
  end if;

  if public.partner__internal_is_partner_app_user(p_app_user_id)
     or public.worker_account__internal_is_worker_app_user(p_app_user_id) then
    raise exception 'WORK_REPORT_ACTOR_DENIED' using errcode = '42501';
  end if;

  if not exists (
    select 1
      from public.direct_entry_app_users u
     where u.app_user_id = p_app_user_id
       and u.auth_subject = p_auth_subject
       and u.enabled
       and not public.attendance__internal_is_non_employee_account(p_app_user_id, pg_catalog.clock_timestamp())
  ) then
    raise exception 'WORK_REPORT_ACTOR_DENIED' using errcode = '42501';
  end if;

  if p_capability is not null
     and not public.work_report__internal_has_direct_capability(p_app_user_id, p_capability) then
    raise exception 'WORK_REPORT_CAPABILITY_DENIED' using errcode = '42501';
  end if;
end;
$function$;

revoke all on function public.work_report_assert_actor(uuid, uuid, text)
  from public, anon, authenticated, service_role;

create or replace function public.partner__internal_assert_partner_session(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_require_password_changed boolean default false,
  p_require_kind text default null
)
returns public.partner_accounts
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_user public.direct_entry_app_users%rowtype;
  v_pa public.partner_accounts%rowtype;
  v_parent_active boolean := false;
begin
  if p_auth_subject is null or p_app_user_id is null then
    raise exception 'PARTNER_PORTAL_FORBIDDEN' using errcode = '42501';
  end if;

  if public.worker_account__internal_is_worker_app_user(p_app_user_id) then
    raise exception 'PARTNER_PORTAL_FORBIDDEN' using errcode = '42501';
  end if;

  select u.*
    into v_user
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id
     and u.auth_subject = p_auth_subject;
  if not found or not coalesce(v_user.enabled, false) or not coalesce(v_user.authz_managed, false) then
    raise exception 'PARTNER_PORTAL_FORBIDDEN' using errcode = '42501';
  end if;

  select pa.*
    into v_pa
    from public.partner_accounts pa
   where pa.app_user_id = p_app_user_id;
  if not found then
    raise exception 'PARTNER_PORTAL_FORBIDDEN' using errcode = '42501';
  end if;

  if v_pa.partner_kind = 'VENDOR' then
    select v.active into v_parent_active
      from public.vendors v
     where v.vendor_id = v_pa.vendor_id;
  else
    select c.active into v_parent_active
      from public.collaborators c
     where c.collaborator_id = v_pa.collaborator_id;
  end if;

  if not coalesce(v_parent_active, false)
     or v_pa.activated_at is null
     or v_pa.account_state not in ('ACTIVE_MUST_CHANGE_PASSWORD', 'ACTIVE') then
    raise exception 'PARTNER_PORTAL_FORBIDDEN' using errcode = '42501';
  end if;

  if p_require_kind is not null and v_pa.partner_kind <> p_require_kind then
    raise exception 'PARTNER_PORTAL_FORBIDDEN' using errcode = '42501';
  end if;

  return v_pa;
end;
$function$;

revoke all on function public.partner__internal_assert_partner_session(uuid, uuid, boolean, text)
  from public, anon, authenticated, service_role;

create or replace function public.direct_entry_authz_assign_group_member_admin(
  p_auth_subject uuid,
  p_actor_app_user_id uuid,
  p_target_app_user_id uuid,
  p_group_id uuid,
  p_expected_account_version integer,
  p_reason text,
  p_idempotency_key uuid,
  p_request_hash text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_op text := 'AUTHZ_GROUP_MEMBER_ASSIGNED';
  v_reason text := nullif(pg_catalog.btrim(p_reason), '');
  v_locked_id uuid;
  v_group public.authz_user_groups%rowtype;
  v_target public.direct_entry_app_users%rowtype;
  v_existing_idem public.authz_group_idempotency%rowtype;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_inserted public.authz_user_group_members%rowtype;
  v_new_version integer;
  v_result jsonb;
begin
  if p_auth_subject is null or p_actor_app_user_id is null then
    raise exception 'AUTHZ_FORBIDDEN' using errcode = '42501';
  end if;
  if p_target_app_user_id is null
     or p_group_id is null
     or p_expected_account_version is null
     or p_expected_account_version < 1
     or p_idempotency_key is null
     or p_request_hash is null
     or p_request_hash !~ '^[a-f0-9]{64}$' then
    raise exception 'AUTHZ_VALIDATION_ERROR' using errcode = '22023';
  end if;
  if v_reason is not null and pg_catalog.length(v_reason) not between 3 and 500 then
    raise exception 'AUTHZ_REASON_INVALID' using errcode = '22023';
  end if;

  perform public.direct_entry_authz__internal_assert_full_admin(p_auth_subject, p_actor_app_user_id);

  if public.worker_account__internal_is_worker_app_user(p_target_app_user_id) then
    raise exception 'WORKER_INTERNAL_GROUP_FORBIDDEN' using errcode = '42501';
  end if;

  select g.* into v_group
    from public.authz_user_groups g
   where g.group_id = p_group_id
   for share;

  if not found then
    raise exception 'GROUP_NOT_FOUND' using errcode = 'P0002';
  end if;
  if not v_group.active then
    raise exception 'GROUP_INACTIVE' using errcode = 'PT409';
  end if;

  for v_locked_id in
    select u.app_user_id
      from public.direct_entry_app_users u
     where u.app_user_id in (p_actor_app_user_id, p_target_app_user_id)
     order by u.app_user_id asc
     for update
  loop
    null;
  end loop;

  perform public.direct_entry_authz__internal_assert_full_admin(p_auth_subject, p_actor_app_user_id);

  if public.worker_account__internal_is_worker_app_user(p_target_app_user_id) then
    raise exception 'WORKER_INTERNAL_GROUP_FORBIDDEN' using errcode = '42501';
  end if;

  select u.* into v_target
    from public.direct_entry_app_users u
   where u.app_user_id = p_target_app_user_id;
  if not found then
    raise exception 'ACCOUNT_NOT_FOUND' using errcode = 'P0002';
  end if;

  select i.* into v_existing_idem
    from public.authz_group_idempotency i
   where i.actor_app_user_id = p_actor_app_user_id
     and i.operation_name = v_op
     and i.target_key = p_target_app_user_id::text || ':' || p_group_id::text
     and i.idempotency_key = p_idempotency_key::text
   for update;

  if found then
    if v_existing_idem.request_hash <> p_request_hash then
      raise exception 'IDEMPOTENCY_CONFLICT' using errcode = 'PT409';
    end if;
    return v_existing_idem.response_payload || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  if v_target.version <> p_expected_account_version then
    raise exception 'VERSION_CONFLICT'
      using errcode = 'PT409',
            detail = pg_catalog.jsonb_build_object('current_version', v_target.version)::text;
  end if;

  if not v_target.enabled then
    raise exception 'ACCOUNT_DISABLED' using errcode = 'PT409';
  end if;

  if exists (
    select 1
      from public.authz_user_group_members m
     where m.group_id = p_group_id
       and m.app_user_id = p_target_app_user_id
       and m.ended_at is null
  ) then
    raise exception 'GROUP_MEMBER_ALREADY_ASSIGNED' using errcode = 'PT409';
  end if;

  insert into public.authz_user_group_members (
    group_id,
    app_user_id,
    source_kind,
    reason,
    started_at,
    assigned_by_app_user_id,
    is_protected,
    protected_reason,
    created_at
  ) values (
    p_group_id,
    p_target_app_user_id,
    'ADMIN_ASSIGNMENT',
    v_reason,
    v_now,
    p_actor_app_user_id,
    false,
    null,
    v_now
  ) returning * into v_inserted;

  update public.direct_entry_app_users u
     set authz_managed = true,
         version = u.version + 1,
         updated_at = v_now
   where u.app_user_id = p_target_app_user_id
  returning u.version into v_new_version;

  v_result := pg_catalog.jsonb_build_object(
    'membership_id', v_inserted.membership_id,
    'group_id', v_group.group_id,
    'group_code', v_group.code,
    'group_name', v_group.name,
    'account_ref', p_target_app_user_id,
    'account_version', v_new_version,
    'is_protected', v_inserted.is_protected,
    'started_at', public.org_department__internal_iso_utc(v_inserted.started_at),
    'replayed', false
  );

  insert into public.authz_group_audit_events (
    actor_auth_subject, actor_app_user_id, group_id, target_app_user_id,
    membership_id, operation_name, before_payload, after_payload, reason, created_at
  ) values (
    p_auth_subject, p_actor_app_user_id, v_group.group_id, p_target_app_user_id,
    v_inserted.membership_id, v_op,
    pg_catalog.jsonb_build_object('account_version', v_target.version),
    v_result, v_reason, v_now
  );

  insert into public.authz_group_idempotency (
    actor_app_user_id, operation_name, target_key, idempotency_key,
    request_hash, response_payload, created_at
  ) values (
    p_actor_app_user_id, v_op,
    p_target_app_user_id::text || ':' || p_group_id::text,
    p_idempotency_key::text, p_request_hash, v_result, v_now
  );

  return v_result;
end;
$function$;

revoke all on function public.direct_entry_authz_assign_group_member_admin(uuid, uuid, uuid, uuid, integer, text, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_authz_assign_group_member_admin(uuid, uuid, uuid, uuid, integer, text, uuid, text)
  to service_role;

create or replace function public.direct_entry_authz__internal_resolve_effective_grants(
  p_app_user_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_user public.direct_entry_app_users%rowtype;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today date := public.direct_entry_authorization_date();
  v_result jsonb := '[]'::jsonb;
begin
  if p_app_user_id is null then
    return '[]'::jsonb;
  end if;

  if public.partner__internal_is_partner_app_user(p_app_user_id)
     or public.worker_account__internal_is_worker_app_user(p_app_user_id) then
    return '[]'::jsonb;
  end if;

  select u.* into v_user
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id;

  if not found or not v_user.enabled or not coalesce(v_user.authz_managed, false) then
    return '[]'::jsonb;
  end if;

  with
  group_bundle_grants as (
    select
      gc.capability,
      case
        when g.is_system_admin then
          case when gc.capability = 'entry_own' then 'OWN'::text else 'ALL'::text end
        when g.team_id is not null then
          case
            when gc.capability in (
              'entry_create',
              'entry_own',
              'submission_create',
              'document_upload',
              'document_view',
              'change_request_create',
              'employment_status.request'
            ) then 'OWN'::text
            else 'CONTEXT_TEAM'::text
          end
        else
          case
            when gc.capability in (
              'entry_create',
              'entry_own',
              'submission_create',
              'document_upload',
              'change_request_create',
              'employment_status.request'
            ) then 'OWN'::text
            when gc.capability = 'document_view' then
              case
                when exists (
                  select 1
                    from public.authz_user_group_capabilities gc2
                   where gc2.group_id = g.group_id
                     and gc2.ended_at is null
                     and gc2.started_at <= v_now
                     and gc2.capability in (
                       'recruiter_master_manage',
                       'team_master_manage',
                       'catalog_master_manage',
                       'audit_view'
                     )
                ) then 'ALL'::text
                else 'OWN'::text
              end
            else 'ALL'::text
          end
      end as scope_kind,
      case
        when g.team_id is not null
             and gc.capability not in (
               'entry_create',
               'entry_own',
               'submission_create',
               'document_upload',
               'document_view',
               'change_request_create',
               'employment_status.request'
             ) then g.team_id::text
        else null::text
      end as scope_id,
      case
        when g.team_id is not null
             and gc.capability not in (
               'entry_create',
               'entry_own',
               'submission_create',
               'document_upload',
               'document_view',
               'change_request_create',
               'employment_status.request'
             ) then 'CONTEXTUAL_ASSIGNMENT'::text
        else 'ROLE_BUNDLE'::text
      end as source_type,
      m.membership_id::text as source_id,
      case
        when g.team_id is not null
             and gc.capability not in (
               'entry_create',
               'entry_own',
               'submission_create',
               'document_upload',
               'document_view',
               'change_request_create',
               'employment_status.request'
             ) then coalesce(t.display_name, t.code)
        when g.is_system_admin then
          case when gc.capability = 'entry_own' then 'OWN'::text else 'ALL'::text end
        when gc.capability in (
          'entry_create',
          'entry_own',
          'submission_create',
          'document_upload',
          'change_request_create',
          'employment_status.request'
        ) then 'OWN'::text
        when gc.capability = 'document_view' then
          case
            when exists (
              select 1
                from public.authz_user_group_capabilities gc2
               where gc2.group_id = g.group_id
                 and gc2.ended_at is null
                 and gc2.started_at <= v_now
                 and gc2.capability in (
                   'recruiter_master_manage',
                   'team_master_manage',
                   'catalog_master_manage',
                   'audit_view'
                 )
            ) then 'ALL'::text
            else 'OWN'::text
          end
        else 'ALL'::text
      end as scope_label
    from public.authz_user_group_members m
    join public.authz_user_groups g
      on g.group_id = m.group_id
     and g.active = true
    join public.organization_departments d
      on d.department_id = g.department_id
     and d.is_active = true
    left join public.teams t
      on t.team_id = g.team_id
     and t.active = true
     and t.code <> '__system_vendor__'
    join public.authz_user_group_capabilities gc
      on gc.group_id = g.group_id
     and gc.ended_at is null
     and gc.started_at <= v_now
    where m.app_user_id = p_app_user_id
      and m.ended_at is null
      and m.started_at <= v_now
      and (g.team_id is null or t.team_id is not null)
      and gc.capability <> 'vendor_referrer_manage'
  ),
  contextual_tl_grants as (
    select
      rc.capability,
      'CONTEXT_TEAM'::text as scope_kind,
      t.team_id::text as scope_id,
      'CONTEXTUAL_ASSIGNMENT'::text as source_type,
      tla.assignment_id::text as source_id,
      coalesce(t.display_name, t.code) as scope_label
    from public.direct_entry_team_leader_assignments tla
    join public.teams t
      on t.team_id = tla.team_id
     and t.active
     and t.code <> '__system_vendor__'
    join public.authz_role_capabilities rc
      on rc.role_code = 'TEAM_LEADER'
    where tla.leader_app_user_id = p_app_user_id
      and public.direct_entry__internal_team_leader_assignment_effective(tla.assignment_id, v_today)
  ),
  contextual_tl_wr_review_grants as (
    select
      'report_review'::text as capability,
      'CONTEXT_TEAM'::text as scope_kind,
      t.team_id::text as scope_id,
      'CONTEXTUAL_ASSIGNMENT'::text as source_type,
      tla.assignment_id::text as source_id,
      coalesce(t.display_name, t.code) as scope_label
    from public.direct_entry_team_leader_assignments tla
    join public.teams t
      on t.team_id = tla.team_id
     and t.active
     and t.code <> '__system_vendor__'
    where tla.leader_app_user_id = p_app_user_id
      and public.direct_entry__internal_team_leader_assignment_effective(tla.assignment_id, v_today)
  ),
  contextual_pa_grants as (
    select
      rc.capability,
      'CONTEXT_PROJECT'::text as scope_kind,
      pa.project_id as scope_id,
      'CONTEXTUAL_ASSIGNMENT'::text as source_type,
      pa.assignment_id::text as source_id,
      coalesce(pr.display_name, pa.project_id) as scope_label
    from public.vendor_finance_project_accountants pa
    join public.direct_entry_projects pr
      on pr.project_id = pa.project_id
     and pr.active
    join public.authz_role_capabilities rc
      on rc.role_code = 'PROJECT_ACCOUNTANT'
    where pa.accountant_user_id = p_app_user_id
      and pa.ended_at is null
      and pa.valid_from <= v_today
      and (pa.valid_to is null or (pa.valid_to > pa.valid_from and v_today < pa.valid_to))
  ),
  direct_account_grants as (
    select
      dg.capability,
      'ALL'::text as scope_kind,
      null::text as scope_id,
      'DIRECT_GRANT'::text as source_type,
      dg.direct_grant_id::text as source_id,
      'ALL'::text as scope_label
    from public.authz_direct_capability_grants dg
    where dg.app_user_id = p_app_user_id
      and dg.source_kind = 'DIRECT_ACCOUNT_GRANT'
      and dg.capability in ('worker_account_provision', 'vendor_account_provision')
      and dg.scope_kind = 'ALL'
      and dg.scope_id is null
      and dg.ended_at is null
      and dg.started_at <= v_now
  ),
  all_grants as (
    select * from group_bundle_grants
    union all
    select * from contextual_tl_grants
    union all
    select * from contextual_tl_wr_review_grants
    union all
    select * from contextual_pa_grants
    union all
    select * from direct_account_grants
  )
  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'capability', g.capability,
        'scope_kind', g.scope_kind,
        'scope_id', g.scope_id,
        'source_type', g.source_type,
        'source_id', g.source_id,
        'scope_label', g.scope_label
      )
      order by g.capability, g.scope_kind, g.scope_id nulls first, g.source_type, g.source_id
    ),
    '[]'::jsonb
  )
    into v_result
    from all_grants g;

  return coalesce(v_result, '[]'::jsonb);
end;
$function$;

revoke all on function public.direct_entry_authz__internal_resolve_effective_grants(uuid)
  from public, anon, authenticated, service_role;

create or replace function public.direct_entry_resolve_actor_context(
  p_auth_subject uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_app_user_id uuid;
  v_enabled boolean;
  v_authz_managed boolean := false;
  v_capabilities jsonb := '[]'::jsonb;
  v_recruiter_links jsonb := '[]'::jsonb;
  v_teams jsonb := '[]'::jsonb;
  v_team_scope_grants jsonb := '[]'::jsonb;
  v_all_scope_grants jsonb := '[]'::jsonb;
  v_review_scopes jsonb := '[]'::jsonb;
  v_team_leader_team_id uuid := null;
  v_allowed_worker_tabs jsonb := '[]'::jsonb;
  v_effective_grants jsonb := '[]'::jsonb;
  v_assigned_roles jsonb := '[]'::jsonb;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today date := public.direct_entry_authorization_date();
  v_has_active_person boolean := false;
  v_is_non_employee boolean := false;
  v_has_tl_effective_grant boolean := false;
  v_partner public.partner_accounts%rowtype;
  v_partner_active boolean := false;
  v_partner_display_name text := null;
  v_partner_enabled boolean := false;
  v_partner_context jsonb := null;
  v_worker public.worker_accounts%rowtype;
  v_worker_verified_count integer := 0;
  v_worker_enabled boolean := false;
  v_worker_context jsonb := null;
begin
  select u.app_user_id, u.enabled, coalesce(u.authz_managed, false)
    into v_app_user_id, v_enabled, v_authz_managed
    from public.direct_entry_app_users u
   where u.auth_subject = p_auth_subject;
  if not found then return null; end if;

  if not v_authz_managed then
    raise exception 'actor account is not authz managed' using errcode = '42501';
  end if;

  select pa.*
    into v_partner
    from public.partner_accounts pa
   where pa.app_user_id = v_app_user_id;

  if found then
    if v_partner.partner_kind = 'VENDOR' then
      select v.active, v.display_name
        into v_partner_active, v_partner_display_name
        from public.vendors v
       where v.vendor_id = v_partner.vendor_id;
    else
      select c.active, c.display_name
        into v_partner_active, v_partner_display_name
        from public.collaborators c
       where c.collaborator_id = v_partner.collaborator_id;
    end if;

    v_partner_enabled := coalesce(v_enabled, false)
      and coalesce(v_partner_active, false)
      and v_partner.activated_at is not null
      and v_partner.account_state in ('ACTIVE_MUST_CHANGE_PASSWORD', 'ACTIVE');

    v_partner_context := pg_catalog.jsonb_build_object(
      'partner_account_id', v_partner.partner_account_id,
      'partner_kind', v_partner.partner_kind,
      'vendor_id', v_partner.vendor_id,
      'collaborator_id', v_partner.collaborator_id,
      'partner_id', coalesce(v_partner.vendor_id, v_partner.collaborator_id),
      'partner_display_name', v_partner_display_name,
      'partner_active', coalesce(v_partner_active, false),
      'canonical_code', v_partner.canonical_code,
      'username', v_partner.username,
      'account_state', v_partner.account_state,
      'activated_at', v_partner.activated_at,
      'must_change_password', v_partner.must_change_password,
      'password_changed_at', v_partner.password_changed_at
    );

    return (
      select pg_catalog.jsonb_build_object(
        'auth_subject', u.auth_subject,
        'app_user_id', u.app_user_id,
        'display_name', u.display_name,
        'enabled', v_partner_enabled,
        'capabilities', '[]'::jsonb,
        'recruiter_links', '[]'::jsonb,
        'teams', '[]'::jsonb,
        'team_scope_grants', '[]'::jsonb,
        'all_scope_grants', '[]'::jsonb,
        'allowed_worker_tabs', '[]'::jsonb,
        'effective_grants', '[]'::jsonb,
        'assigned_roles', '[]'::jsonb,
        'partner_account', v_partner_context
      )
      from public.direct_entry_app_users u
      where u.app_user_id = v_app_user_id
    );
  end if;

  select wa.*
    into v_worker
    from public.worker_accounts wa
   where wa.app_user_id = v_app_user_id;

  if found then
    select count(*)::integer
      into v_worker_verified_count
      from public.worker_account_entry_links l
      join public.direct_entries e on e.entry_id = l.entry_id
      join public.direct_entry_submissions s on s.submission_id = e.submission_id
     where l.worker_account_id = v_worker.worker_account_id
       and l.link_state = 'VERIFIED'
       and s.state = 'SUBMITTED'
       and e.deleted_at is null
       and e.voided_at is null;

    v_worker_enabled := coalesce(v_enabled, false)
      and v_worker.activated_at is not null
      and v_worker.account_state = 'ACTIVE';

    v_worker_context := pg_catalog.jsonb_build_object(
      'worker_account_id', v_worker.worker_account_id,
      'cccd_masked', public.worker_account__internal_mask_cccd(v_worker.cccd_normalized),
      'cccd_last4', v_worker.cccd_last4,
      'account_state', v_worker.account_state,
      'activated_at', v_worker.activated_at,
      'must_change_password', v_worker.must_change_password,
      'password_changed_at', v_worker.password_changed_at,
      'verified_episode_count', coalesce(v_worker_verified_count, 0)
    );

    return (
      select pg_catalog.jsonb_build_object(
        'auth_subject', u.auth_subject,
        'app_user_id', u.app_user_id,
        'display_name', u.display_name,
        'enabled', v_worker_enabled,
        'capabilities', '[]'::jsonb,
        'recruiter_links', '[]'::jsonb,
        'teams', '[]'::jsonb,
        'team_scope_grants', '[]'::jsonb,
        'all_scope_grants', '[]'::jsonb,
        'allowed_worker_tabs', '[]'::jsonb,
        'effective_grants', '[]'::jsonb,
        'assigned_roles', '[]'::jsonb,
        'worker_account', v_worker_context
      )
      from public.direct_entry_app_users u
      where u.app_user_id = v_app_user_id
    );
  end if;

  if v_enabled then
    v_effective_grants := public.direct_entry_authz__internal_resolve_effective_grants(v_app_user_id);

    with valid_paired_grants as (
      select
        g.capability,
        g.scope_kind,
        g.scope_id
      from pg_catalog.jsonb_to_recordset(v_effective_grants) as g(
        capability text,
        scope_kind text,
        scope_id text
      )
      where (
        (
          g.capability in ('entry_create', 'submission_create', 'employment_status.request')
          and g.scope_kind in ('OWN', 'ALL')
          and g.scope_id is null
        )
        or (
          g.capability = 'entry_own'
          and g.scope_kind = 'OWN'
          and g.scope_id is null
        )
        or (
          g.capability in (
            'entry_team',
            'change_review',
            'report_assign',
            'report_view',
            'report_analytics_view',
            'report_review',
            'report_delegate'
          )
          and (
            (g.scope_kind = 'ALL' and g.scope_id is null)
            or (
              g.scope_kind = 'CONTEXT_TEAM'
              and g.scope_id is not null
              and pg_catalog.btrim(g.scope_id) <> ''
            )
          )
        )
        or (
          g.capability in (
            'entry_admin',
            'employment_status.review',
            'recruiter_master_manage',
            'team_master_manage',
            'audit_view',
            'entry_restore',
            'catalog_master_manage',
            'report_form_manage',
            'vendor_finance_view',
            'vendor_finance_record',
            'duplicate_cccd_withdraw',
            'worker_edit_history_view',
            'bulletin_manage',
            'worker_account_provision',
            'vendor_account_provision'
          )
          and g.scope_kind = 'ALL'
          and g.scope_id is null
        )
        or (
          g.capability in ('change_request_create', 'document_upload', 'document_view')
          and (
            (g.scope_kind in ('OWN', 'ALL') and g.scope_id is null)
            or (
              g.scope_kind in ('CONTEXT_TEAM', 'CONTEXT_PROJECT')
              and g.scope_id is not null
              and pg_catalog.btrim(g.scope_id) <> ''
            )
          )
        )
        or (
          g.capability in ('entry_privileged_edit', 'employment_status.apply')
          and (
            (g.scope_kind in ('OWN', 'ALL') and g.scope_id is null)
            or (
              g.scope_kind = 'CONTEXT_TEAM'
              and g.scope_id is not null
              and pg_catalog.btrim(g.scope_id) <> ''
            )
          )
        )
        or (
          g.capability = 'team_manager_assign'
          and g.scope_kind = 'CONTEXT_TEAM'
          and g.scope_id is not null
          and pg_catalog.btrim(g.scope_id) <> ''
        )
      )
    ),
    valid_active_teams as (
      select distinct
        t.team_id,
        t.code,
        t.display_name,
        t.active
      from valid_paired_grants pg
      join public.teams t
        on t.team_id::text = pg.scope_id
       and t.active
       and t.code <> '__system_vendor__'
      where pg.scope_kind = 'CONTEXT_TEAM'
    )
    select
      coalesce((
        select pg_catalog.jsonb_agg(distinct pg.capability order by pg.capability)
          from valid_paired_grants pg
      ), '[]'::jsonb),
      coalesce((
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'team_id', vt.team_id,
            'code', vt.code,
            'display', vt.display_name,
            'active', vt.active
          )
          order by vt.team_id
        )
          from valid_active_teams vt
      ), '[]'::jsonb),
      coalesce((
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'team_id', vt.team_id,
            'valid_from', v_today::text,
            'valid_to', null
          )
          order by vt.team_id
        )
          from valid_active_teams vt
      ), '[]'::jsonb),
      case
        when exists (
          select 1
            from valid_paired_grants pg
           where pg.scope_kind = 'ALL'
             and pg.scope_id is null
        )
        then pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'valid_from', v_today::text,
            'valid_to', null
          )
        )
        else '[]'::jsonb
      end
    into v_capabilities, v_teams, v_team_scope_grants, v_all_scope_grants;

    select coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'app_user_id', l.app_user_id,
          'recruiter_id', l.recruiter_id,
          'verified', l.verified,
          'valid_from', l.valid_from,
          'valid_to', l.valid_to
        )
        order by l.valid_from, l.recruiter_id
      )
        from public.direct_entry_app_user_recruiter_links l
        join public.recruiters r
          on r.recruiter_id = l.recruiter_id
         and r.active
       where l.app_user_id = v_app_user_id
         and l.verified
         and l.is_current
    ), '[]'::jsonb)
      into v_recruiter_links;

    select coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'kind', s.kind,
        'team_id', s.team_id,
        'label', s.label
      ) order by case when s.kind = 'all' then 0 else 1 end, s.label, s.team_id)
        from (
          select distinct
            raw_scopes.kind,
            raw_scopes.team_id,
            raw_scopes.label
          from (
            select 'all'::text as kind, null::uuid as team_id, 'Toàn công ty'::text as label
             where exists (
               select 1
                 from pg_catalog.jsonb_to_recordset(v_effective_grants) as g(capability text, scope_kind text, scope_id text)
                where g.capability = 'report_review'
                  and g.scope_kind = 'ALL'
                  and g.scope_id is null
             )
            union all
            select 'team'::text as kind, t.team_id, coalesce(t.display_name, t.code) as label
              from pg_catalog.jsonb_to_recordset(v_effective_grants) as g(capability text, scope_kind text, scope_id text)
              join public.teams t
                on t.team_id::text = g.scope_id
               and t.active
               and t.code <> '__system_vendor__'
             where g.capability = 'report_review'
               and g.scope_kind = 'CONTEXT_TEAM'
               and g.scope_id is not null
               and pg_catalog.btrim(g.scope_id) <> ''
            union all
            select d.scope_kind as kind,
                   case when d.scope_kind = 'team' then d.scope_team_id else null end as team_id,
                   case when d.scope_kind = 'all' then 'Toàn công ty' else coalesce(tm.display_name, tm.code, 'Nhóm') end as label
              from public.work_report_delegations d
              left join public.teams tm on tm.team_id = d.scope_team_id
             where d.delegate_app_user_id = v_app_user_id
               and d.capability = 'report_review'
               and d.state = 'ACTIVE'
               and d.is_current
               and statement_timestamp() >= d.effective_from
               and (d.effective_to is null or statement_timestamp() <= d.effective_to)
               and public.work_report__internal_is_delegation_effective(d.delegation_id, statement_timestamp())
          ) raw_scopes
        ) s
    ), '[]'::jsonb)
      into v_review_scopes;

    select exists (
      select 1
        from pg_catalog.jsonb_to_recordset(v_effective_grants) as g(capability text, scope_kind text, scope_id text)
       where g.capability = 'team_manager_assign'
         and g.scope_kind = 'CONTEXT_TEAM'
         and g.scope_id is not null
         and pg_catalog.btrim(g.scope_id) <> ''
    ) into v_has_tl_effective_grant;

    if coalesce(v_has_tl_effective_grant, false) then
      begin
        v_team_leader_team_id := public.direct_entry_assert_team_leader_current_team(
          p_auth_subject, v_app_user_id, null
        );
      exception when insufficient_privilege then
        v_team_leader_team_id := null;
      end;
    end if;

    select coalesce(
      jsonb_agg(t.tab_id order by t.ord),
      '[]'::jsonb
    )
    into v_allowed_worker_tabs
    from (
      select 'uploader'::text as tab_id, 1 as ord
       where public.direct_entry_authz__internal_has_paired_capability(v_app_user_id, 'submission_create', 'OWN', null)
          or public.direct_entry_authz__internal_has_paired_capability(v_app_user_id, 'submission_create', 'ALL', null)
          or public.direct_entry_actor_has_project_assignment(v_app_user_id)
      union all
      select 'recruited'::text as tab_id, 2 as ord
       where (
         select count(*)::integer
           from public.direct_entry_app_user_recruiter_links l
          where l.app_user_id = v_app_user_id
            and l.verified
            and l.is_current
       ) = 1
       and exists (
         select 1
           from public.direct_entry_app_user_recruiter_links l
           join public.recruiters r
             on r.recruiter_id = l.recruiter_id
            and r.active
           join public.direct_entry_app_users u
             on u.app_user_id = l.app_user_id
            and u.enabled
          where l.app_user_id = v_app_user_id
            and l.verified
            and l.is_current
            and not l.suspended_by_account_disable
            and l.valid_from <= v_today
            and (l.valid_to is null or (l.valid_to > l.valid_from and v_today < l.valid_to))
       )
      union all
      select 'managed'::text as tab_id, 3 as ord
       where public.direct_entry_actor_has_project_assignment(v_app_user_id)
      union all
      select 'team'::text as tab_id, 4 as ord
       where v_team_leader_team_id is not null
      union all
      select 'all'::text as tab_id, 5 as ord
       where public.direct_entry_authz__internal_has_paired_capability(v_app_user_id, 'entry_admin', 'ALL', null)
          or public.direct_entry_authz__internal_has_paired_capability(v_app_user_id, 'change_review', 'ALL', null)
    ) t;

    v_is_non_employee := public.attendance__internal_is_non_employee_account(v_app_user_id, v_now);

    select exists (
      select 1
        from public.organization_account_person_links l
        join public.organization_persons p on p.person_id = l.person_id and p.status = 'ACTIVE'
       where l.app_user_id = v_app_user_id
         and l.ended_at is null
         and l.started_at <= v_now
    ) into v_has_active_person;

    select coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'role_code', ar.role_code,
          'display_name', ar.display_name,
          'assignment_mode', ar.assignment_mode,
          'scope_kind', ar.scope_kind,
          'scope_id', ar.scope_id,
          'assignment_id', ar.assignment_id,
          'is_protected', ar.is_protected,
          'can_revoke', ar.can_revoke,
          'cannot_revoke_reason', ar.cannot_revoke_reason
        )
        order by ar.sort_order, ar.role_code, ar.scope_id nulls first
      ),
      '[]'::jsonb
    )
      into v_assigned_roles
      from (
        select
          case
            when g.is_system_admin then 4
            when g.code = 'HR_CATALOG_OPERATOR' then 3
            when g.code = 'RECRUITER_OPERATIONS' then 2
            else 1
          end as sort_order,
          case
            when g.is_system_admin then 'ADMIN'::text
            when g.code = 'HR_CATALOG_OPERATOR' then 'HR_OPERATOR'::text
            when g.code = 'RECRUITER_OPERATIONS' then 'RECRUITER'::text
          end as role_code,
          g.name as display_name,
          case when g.team_id is not null then 'CONTEXTUAL'::text else 'GLOBAL'::text end as assignment_mode,
          case when g.team_id is not null then 'CONTEXT_TEAM'::text else null::text end as scope_kind,
          g.team_id::text as scope_id,
          m.membership_id::text as assignment_id,
          m.is_protected,
          (not m.is_protected) as can_revoke,
          case when m.is_protected then 'PROTECTED_OWNER_ADMIN' else null end as cannot_revoke_reason
        from public.authz_user_group_members m
        join public.authz_user_groups g
          on g.group_id = m.group_id
         and g.active = true
        join public.organization_departments d
          on d.department_id = g.department_id
         and d.is_active = true
        left join public.teams t
          on t.team_id = g.team_id
         and t.active = true
         and t.code <> '__system_vendor__'
        where m.app_user_id = v_app_user_id
          and m.ended_at is null
          and m.started_at <= v_now
          and (g.team_id is null or t.team_id is not null)
        union all
        select
          5 as sort_order,
          'TEAM_LEADER'::text as role_code,
          'Trưởng nhóm (Team Leader)'::text as display_name,
          'CONTEXTUAL'::text as assignment_mode,
          'CONTEXT_TEAM'::text as scope_kind,
          t.team_id::text as scope_id,
          tla.assignment_id::text as assignment_id,
          false as is_protected,
          false as can_revoke,
          null::text as cannot_revoke_reason
        from public.direct_entry_team_leader_assignments tla
        join public.teams t on t.team_id = tla.team_id and t.active and t.code <> '__system_vendor__'
        where tla.leader_app_user_id = v_app_user_id
          and public.direct_entry__internal_team_leader_assignment_effective(tla.assignment_id, v_today)
        union all
        select
          6 as sort_order,
          'DEPARTMENT_HEAD'::text as role_code,
          'Trưởng phòng ban'::text as display_name,
          'CONTEXTUAL'::text as assignment_mode,
          'CONTEXT_DEPARTMENT'::text as scope_kind,
          dh.department_id::text as scope_id,
          dh.head_assignment_id::text as assignment_id,
          false as is_protected,
          false as can_revoke,
          null::text as cannot_revoke_reason
        from public.organization_account_person_links apl
        join public.organization_department_heads dh
          on dh.person_id = apl.person_id
         and dh.ended_at is null
         and dh.started_at <= v_now
        join public.organization_departments dm
          on dm.department_id = dh.department_id
         and dm.is_active
        join public.organization_person_department_memberships pm
          on pm.person_id = apl.person_id
         and pm.department_id = dh.department_id
         and pm.ended_at is null
         and pm.started_at <= v_now
        where apl.app_user_id = v_app_user_id
          and apl.ended_at is null
          and apl.started_at <= v_now
          and coalesce(v_has_active_person, false)
          and not v_is_non_employee
        union all
        select
          7 as sort_order,
          'PROJECT_MANAGER'::text as role_code,
          'Quản lý dự án (PM)'::text as display_name,
          'CONTEXTUAL'::text as assignment_mode,
          'CONTEXT_PROJECT'::text as scope_kind,
          pma.project_id as scope_id,
          pma.assignment_id::text as assignment_id,
          false as is_protected,
          false as can_revoke,
          null::text as cannot_revoke_reason
        from public.direct_entry_project_manager_assignments pma
        join public.direct_entry_projects pr on pr.project_id = pma.project_id and pr.active
        join public.recruiters r on r.recruiter_id = pma.manager_recruiter_id and r.active
        join public.direct_entry_app_user_recruiter_links rl
          on rl.recruiter_id = pma.manager_recruiter_id
         and rl.app_user_id = v_app_user_id
         and rl.verified = true
         and rl.is_current = true
         and not rl.suspended_by_account_disable
         and (rl.valid_to is null or v_today < rl.valid_to)
        where pma.is_current = true
          and pma.revoked_at is null
          and (pma.valid_to is null or (pma.valid_to > pma.valid_from and v_today < pma.valid_to))
          and pma.valid_from <= v_today
          and rl.valid_from <= v_today
          and (rl.valid_to > rl.valid_from or rl.valid_to is null)
          and public.direct_entry_actor_is_assigned_project_manager(v_app_user_id, pr.project_id)
        union all
        select
          8 as sort_order,
          'PROJECT_ACCOUNTANT'::text as role_code,
          'Kế toán dự án'::text as display_name,
          'CONTEXTUAL'::text as assignment_mode,
          'CONTEXT_PROJECT'::text as scope_kind,
          pa.project_id as scope_id,
          pa.assignment_id::text as assignment_id,
          false as is_protected,
          false as can_revoke,
          null::text as cannot_revoke_reason
        from public.vendor_finance_project_accountants pa
        join public.direct_entry_projects pr on pr.project_id = pa.project_id and pr.active
        where pa.accountant_user_id = v_app_user_id
          and pa.ended_at is null
          and pa.valid_from <= v_today
          and (pa.valid_to is null or (pa.valid_to > pa.valid_from and v_today < pa.valid_to))
      ) ar
      where ar.role_code is not null;
  end if;

  return (
    select pg_catalog.jsonb_build_object(
      'auth_subject', u.auth_subject,
      'app_user_id', u.app_user_id,
      'display_name', u.display_name,
      'enabled', u.enabled,
      'capabilities', coalesce(v_capabilities, '[]'::jsonb),
      'recruiter_links', coalesce(v_recruiter_links, '[]'::jsonb),
      'teams', coalesce(v_teams, '[]'::jsonb),
      'team_scope_grants', coalesce(v_team_scope_grants, '[]'::jsonb),
      'all_scope_grants', coalesce(v_all_scope_grants, '[]'::jsonb),
      'allowed_worker_tabs', coalesce(v_allowed_worker_tabs, '[]'::jsonb),
      'effective_grants', coalesce(v_effective_grants, '[]'::jsonb),
      'assigned_roles', coalesce(v_assigned_roles, '[]'::jsonb)
    ) || case
      when pg_catalog.jsonb_array_length(v_review_scopes) > 0
        then pg_catalog.jsonb_build_object('effective_report_review_scopes', v_review_scopes)
      else '{}'::jsonb
    end
    from public.direct_entry_app_users u
    where u.app_user_id = v_app_user_id
  );
end;
$function$;

revoke all on function public.direct_entry_resolve_actor_context(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_resolve_actor_context(uuid)
  to service_role;

-- =============================================================================
-- SECTION 4: 13 Worker Account & Worker Portal Service RPCs
-- =============================================================================

-- 4.1 Resolve opaque login email by normalized 12-digit CCCD (server-only)
create or replace function public.worker_account_resolve_login_identifier(
  p_cccd text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_cccd text := public.worker_account__internal_normalize_cccd(p_cccd);
  v_wa public.worker_accounts%rowtype;
  v_user_enabled boolean := false;
begin
  if v_cccd is null then
    return pg_catalog.jsonb_build_object('found', false);
  end if;

  select wa.*, u.enabled
    into v_wa.worker_account_id,
         v_wa.cccd_normalized,
         v_wa.cccd_last4,
         v_wa.internal_login_code,
         v_wa.app_user_id,
         v_wa.provision_intent_id,
         v_wa.display_name,
         v_wa.account_state,
         v_wa.must_change_password,
         v_wa.activated_at,
         v_wa.password_changed_at,
         v_wa.session_revoked_before,
         v_wa.locked_at,
         v_wa.locked_by_app_user_id,
         v_wa.lock_reason,
         v_wa.version,
         v_wa.created_at,
         v_wa.updated_at,
         v_user_enabled
    from public.worker_accounts wa
    left join public.direct_entry_app_users u
      on u.app_user_id = wa.app_user_id
   where wa.cccd_normalized = v_cccd;

  if not found or v_wa.account_state = 'PROVISIONING' or v_wa.app_user_id is null then
    return pg_catalog.jsonb_build_object('found', false);
  end if;

  return pg_catalog.jsonb_build_object(
    'found', true,
    'internal_login_code', v_wa.internal_login_code,
    'auth_email', v_wa.internal_login_code || '@hrpartner.vn',
    'account_state', v_wa.account_state,
    'enabled', coalesce(v_user_enabled, false)
  );
end;
$function$;

revoke all on function public.worker_account_resolve_login_identifier(text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_account_resolve_login_identifier(text)
  to service_role;

-- 4.2 Per-session worker verification (session_revoked_before + expiry + ACTIVE)
create or replace function public.worker_account_verify_session(
  p_auth_subject uuid,
  p_session_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_app_user_id uuid;
  v_user_enabled boolean;
  v_wa public.worker_accounts%rowtype;
  v_session_created_at timestamptz;
  v_session_not_after timestamptz;
begin
  if p_auth_subject is null or p_session_id is null then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'reason', 'UNAUTHENTICATED'
    );
  end if;

  select u.app_user_id, u.enabled
    into v_app_user_id, v_user_enabled
    from public.direct_entry_app_users u
   where u.auth_subject = p_auth_subject;

  if not found then
    return pg_catalog.jsonb_build_object(
      'ok', true,
      'is_worker', false
    );
  end if;

  select wa.*
    into v_wa
    from public.worker_accounts wa
   where wa.app_user_id = v_app_user_id;

  if not found then
    return pg_catalog.jsonb_build_object(
      'ok', true,
      'is_worker', false
    );
  end if;

  if not coalesce(v_user_enabled, false)
     or v_wa.account_state <> 'ACTIVE'
     or v_wa.activated_at is null then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'reason', 'ACTOR_DISABLED'
    );
  end if;

  if pg_catalog.to_regclass('auth.sessions') is null then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'reason', 'UNAUTHENTICATED'
    );
  end if;

  execute 'select s.created_at, s.not_after from auth.sessions s where s.id = $1 and s.user_id = $2'
     into v_session_created_at, v_session_not_after
    using p_session_id, p_auth_subject;

  if v_session_created_at is null
     or (v_session_not_after is not null and v_session_not_after <= pg_catalog.clock_timestamp())
     or v_session_created_at < v_wa.session_revoked_before then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'reason', 'UNAUTHENTICATED'
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'is_worker', true,
    'worker_account_id', v_wa.worker_account_id,
    'session_created_at', v_session_created_at
  );
end;
$function$;

revoke all on function public.worker_account_verify_session(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_account_verify_session(uuid, uuid)
  to service_role;

-- 4.3 Record voluntary password change
create or replace function public.worker_account_mark_password_changed(
  p_auth_subject uuid,
  p_app_user_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_wa public.worker_accounts%rowtype;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_masked text;
begin
  v_wa := public.worker_account__internal_assert_worker_session(p_auth_subject, p_app_user_id);

  select wa.*
    into v_wa
    from public.worker_accounts wa
   where wa.worker_account_id = v_wa.worker_account_id
   for update;

  update public.worker_accounts
     set must_change_password = false,
         password_changed_at = v_now,
         version = version + 1
   where worker_account_id = v_wa.worker_account_id
   returning * into v_wa;

  v_masked := public.worker_account__internal_mask_cccd(v_wa.cccd_normalized);

  insert into public.worker_account_events (
    worker_account_id, event_type, actor_auth_subject, actor_app_user_id,
    cccd_masked, payload, created_at
  ) values (
    v_wa.worker_account_id,
    'PASSWORD_CHANGED',
    p_auth_subject,
    p_app_user_id,
    v_masked,
    pg_catalog.jsonb_build_object('password_changed_at', v_wa.password_changed_at),
    v_now
  );

  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref, scope_kind,
    outcome, changed_fields
  ) values (
    p_auth_subject, p_app_user_id, 'worker_account_password_changed', null,
    v_wa.internal_login_code, 'own', 'APPLIED',
    array['must_change_password', 'password_changed_at']
  );

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'worker_account_id', v_wa.worker_account_id,
    'cccd_masked', v_masked,
    'cccd_last4', v_wa.cccd_last4,
    'account_state', v_wa.account_state,
    'must_change_password', v_wa.must_change_password,
    'password_changed_at', v_wa.password_changed_at
  );
end;
$function$;

revoke all on function public.worker_account_mark_password_changed(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_account_mark_password_changed(uuid, uuid)
  to service_role;

-- 4.4 Entry worker account status (T1B)
create or replace function public.worker_account_get_entry_status(
  p_auth_subject uuid,
  p_actor_app_user_id uuid,
  p_entry_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_entry public.direct_entries%rowtype;
  v_can_provision boolean := false;
  v_can_read boolean := false;
  v_scope text := null;
  v_cccd text := null;
  v_cccd_masked text := '************';
  v_cccd_last4 text := null;
  v_reasons text[];
  v_wa public.worker_accounts%rowtype;
  v_wa_found boolean := false;
  v_verified_episode_count integer := 0;
  v_verified_link_exists boolean := false;
  v_needs_reconcile_link boolean := false;
  v_links jsonb := '[]'::jsonb;
  v_ui_state text;
  v_existing_account jsonb := null;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_actor_app_user_id);

  if p_entry_id is null then
    raise exception 'WORKER_ENTRY_REQUIRED' using errcode = '22023';
  end if;

  begin
    perform public.direct_entry_assert_actor_external_account_provisioner(
      p_auth_subject, p_actor_app_user_id
    );
    v_can_provision := true;
  exception when insufficient_privilege then
    v_can_provision := false;
  end;

  select e.*
    into v_entry
    from public.direct_entries e
   where e.entry_id = p_entry_id;

  if not found then
    raise exception 'ENTRY_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_entry.deleted_at is null then
    v_scope := public.direct_entry_resolve_submission_read_scope(
      p_auth_subject, p_actor_app_user_id, v_entry.entry_id
    );
    if v_scope is not null then
      v_can_read := true;
    else
      begin
        v_scope := public.direct_entry_assert_entry_access(
          p_auth_subject, p_actor_app_user_id, 'entry_privileged_edit',
          v_entry.created_by_user_id, v_entry.team_id, v_entry.first_work_date
        );
        v_can_read := (v_scope is not null);
      exception when insufficient_privilege then
        v_can_read := false;
      end;
    end if;
  end if;

  if not v_can_provision and not v_can_read then
    raise exception 'WORKER_ENTRY_ACCESS_DENIED' using errcode = '42501';
  end if;

  if v_entry.worker_details->'national_id'->>'state' = 'provided' then
    v_cccd := public.worker_account__internal_normalize_cccd(
      v_entry.worker_details->'national_id'->>'value'
    );
  end if;

  if v_cccd is not null then
    v_cccd_masked := public.worker_account__internal_mask_cccd(v_cccd);
    v_cccd_last4 := pg_catalog.right(v_cccd, 4);
  end if;

  v_reasons := public.worker_account__internal_entry_reconciliation_reasons(p_entry_id);

  select exists (
    select 1
      from public.worker_account_entry_links l
     where l.entry_id = p_entry_id
       and l.link_state = 'VERIFIED'
  ) into v_verified_link_exists;

  select exists (
    select 1
      from public.worker_account_entry_links l
     where l.entry_id = p_entry_id
       and l.link_state = 'NEEDS_RECONCILIATION'
  ) into v_needs_reconcile_link;

  if v_needs_reconcile_link and not ('LINK_NEEDS_RECONCILIATION' = any(v_reasons)) then
    v_reasons := array_append(v_reasons, 'LINK_NEEDS_RECONCILIATION');
  end if;

  if v_cccd is not null then
    select wa.*
      into v_wa
      from public.worker_accounts wa
     where wa.cccd_normalized = v_cccd;
    v_wa_found := found;
  end if;

  if not v_wa_found then
    select wa.*
      into v_wa
      from public.worker_account_entry_links l
      join public.worker_accounts wa
        on wa.worker_account_id = l.worker_account_id
     where l.entry_id = p_entry_id
     order by case l.link_state when 'VERIFIED' then 0 when 'NEEDS_RECONCILIATION' then 1 else 2 end,
              l.created_at desc, l.link_id desc
     limit 1;
    v_wa_found := found;
  end if;

  if v_wa_found then
    select count(*)::integer
      into v_verified_episode_count
      from public.worker_account_entry_links l
      join public.direct_entries e on e.entry_id = l.entry_id
      join public.direct_entry_submissions s on s.submission_id = e.submission_id
     where l.worker_account_id = v_wa.worker_account_id
       and l.link_state = 'VERIFIED'
       and s.state = 'SUBMITTED'
       and e.deleted_at is null
       and e.voided_at is null;

    v_existing_account := pg_catalog.jsonb_build_object(
      'worker_account_id', v_wa.worker_account_id,
      'app_user_id', v_wa.app_user_id,
      'display_name', v_wa.display_name,
      'cccd_masked', public.worker_account__internal_mask_cccd(v_wa.cccd_normalized),
      'cccd_last4', v_wa.cccd_last4,
      'account_state', v_wa.account_state,
      'must_change_password', v_wa.must_change_password,
      'activated_at', v_wa.activated_at,
      'password_changed_at', v_wa.password_changed_at,
      'locked_at', v_wa.locked_at,
      'lock_reason', v_wa.lock_reason,
      'version', v_wa.version,
      'verified_episode_count', coalesce(v_verified_episode_count, 0)
    );
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'link_id', l.link_id,
        'worker_account_id', l.worker_account_id,
        'link_state', l.link_state,
        'verified_entry_version', l.verified_entry_version,
        'verified_at', l.verified_at,
        'revoked_at', l.revoked_at,
        'revocation_reason', l.revocation_reason,
        'reconciliation_reason', l.reconciliation_reason
      )
      order by l.created_at desc, l.link_id desc
    ),
    '[]'::jsonb
  )
    into v_links
    from public.worker_account_entry_links l
   where l.entry_id = p_entry_id;

  if coalesce(array_length(v_reasons, 1), 0) > 0 then
    v_ui_state := 'NEEDS_RECONCILIATION';
  elsif v_verified_link_exists or v_wa_found then
    v_ui_state := 'ALREADY_CREATED';
  else
    v_ui_state := 'NOT_CREATED';
  end if;

  return pg_catalog.jsonb_build_object(
    'entry_id', v_entry.entry_id,
    'entry_version', v_entry.version,
    'display_name', coalesce(nullif(pg_catalog.btrim(v_entry.worker_details->>'display_name'), ''), v_entry.employee_code),
    'project_id', v_entry.project_id,
    'employee_code', v_entry.employee_code,
    'cccd_masked', v_cccd_masked,
    'cccd_last4', v_cccd_last4,
    'cccd_valid', (v_cccd is not null),
    'ui_state', v_ui_state,
    'can_provision', v_can_provision,
    'entry_linked', v_verified_link_exists,
    'reconciliation_reasons', pg_catalog.to_jsonb(coalesce(v_reasons, array[]::text[])),
    'existing_account', v_existing_account,
    'links', v_links
  );
end;
$function$;

revoke all on function public.worker_account_get_entry_status(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_account_get_entry_status(uuid, uuid, uuid)
  to service_role;

-- 4.5 Begin worker account provisioning (or link existing ACTIVE account)
create or replace function public.worker_account_provision_begin(
  p_auth_subject uuid,
  p_actor_app_user_id uuid,
  p_entry_id uuid,
  p_expected_entry_version integer,
  p_reason text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_entry public.direct_entries%rowtype;
  v_submission_state text;
  v_cccd text;
  v_cccd_masked text;
  v_display_name text;
  v_reason text;
  v_reason_id uuid;
  v_reasons text[];
  v_wa public.worker_accounts%rowtype;
  v_existing_link public.worker_account_entry_links%rowtype;
  v_intent public.direct_entry_account_operation_intents%rowtype;
  v_login_code text;
  v_auth_email text;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_prior jsonb;
  v_result jsonb;
begin
  perform public.direct_entry_assert_actor_external_account_provisioner(
    p_auth_subject, p_actor_app_user_id
  );

  if p_entry_id is null then
    raise exception 'WORKER_ENTRY_REQUIRED' using errcode = '22023';
  end if;
  if p_expected_entry_version is null or p_expected_entry_version < 1 then
    raise exception 'WORKER_ENTRY_VERSION_REQUIRED' using errcode = '22023';
  end if;
  if p_reason is not null and pg_catalog.length(p_reason) > 4000 then
    raise exception 'reason exceeds maximum length' using errcode = '22023';
  end if;
  v_reason := nullif(pg_catalog.btrim(p_reason), '');
  if p_idempotency_key is null or pg_catalog.length(pg_catalog.btrim(p_idempotency_key)) = 0
     or pg_catalog.length(p_idempotency_key) > 128 then
    raise exception 'idempotency key required' using errcode = '22023';
  end if;

  v_prior := public.direct_entry_idempotency_begin(
    p_actor_app_user_id,
    'worker_account_provision_begin',
    p_idempotency_key,
    public.direct_entry_payload_hash(pg_catalog.jsonb_build_object(
      'entry_id', p_entry_id,
      'expected_entry_version', p_expected_entry_version,
      'reason', v_reason
    ))
  );
  if v_prior is not null then
    return v_prior;
  end if;

  select e.*
    into v_entry
    from public.direct_entries e
   where e.entry_id = p_entry_id
   for update;

  if not found then
    raise exception 'ENTRY_NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_entry.deleted_at is not null then
    raise exception 'WORKER_ENTRY_DELETED' using errcode = 'PT409';
  end if;
  if v_entry.voided_at is not null then
    raise exception 'WORKER_ENTRY_VOIDED' using errcode = 'PT409';
  end if;
  select s.state
    into v_submission_state
    from public.direct_entry_submissions s
   where s.submission_id = v_entry.submission_id
   for share;
  if v_submission_state is distinct from 'SUBMITTED' then
    raise exception 'WORKER_ENTRY_NOT_SUBMITTED' using errcode = 'PT409';
  end if;
  if v_entry.version <> p_expected_entry_version then
    raise exception 'WORKER_PROFILE_CHANGED'
      using errcode = 'PT409',
            detail = pg_catalog.jsonb_build_object('current_version', v_entry.version)::text;
  end if;

  if v_entry.worker_details->'national_id'->>'state' is distinct from 'provided' then
    raise exception 'WORKER_CCCD_INVALID' using errcode = '22023';
  end if;
  v_cccd := public.worker_account__internal_normalize_cccd(
    v_entry.worker_details->'national_id'->>'value'
  );
  if v_cccd is null then
    raise exception 'WORKER_CCCD_INVALID' using errcode = '22023';
  end if;

  v_cccd_masked := public.worker_account__internal_mask_cccd(v_cccd);
  v_display_name := coalesce(
    nullif(pg_catalog.btrim(v_entry.worker_details->>'display_name'), ''),
    v_entry.employee_code
  );

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('worker_cccd:' || v_cccd, 0)
  );

  v_reasons := public.worker_account__internal_entry_reconciliation_reasons(p_entry_id);
  if coalesce(array_length(v_reasons, 1), 0) > 0
     or exists (
       select 1
         from public.worker_account_entry_links l
        where l.entry_id = p_entry_id
          and l.link_state = 'NEEDS_RECONCILIATION'
     ) then
    raise exception 'WORKER_RECONCILIATION_REQUIRED'
      using errcode = 'PT409',
            detail = pg_catalog.jsonb_build_object('reasons', coalesce(v_reasons, array[]::text[]))::text;
  end if;

  select l.*
    into v_existing_link
    from public.worker_account_entry_links l
   where l.entry_id = p_entry_id
     and l.link_state = 'VERIFIED'
   for update;

  select wa.*
    into v_wa
    from public.worker_accounts wa
   where wa.cccd_normalized = v_cccd
   for update;

  if found then
    if v_wa.account_state = 'LOCKED' then
      raise exception 'WORKER_ACCOUNT_LOCKED' using errcode = 'PT409';
    end if;

    if v_wa.account_state = 'ACTIVE' then
      if v_existing_link.link_id is not null then
        raise exception 'WORKER_ACCOUNT_ALREADY_PROVISIONED' using errcode = 'PT409';
      end if;

      insert into public.worker_account_entry_links (
        worker_account_id,
        entry_id,
        link_state,
        verified_cccd_snapshot,
        verified_entry_version,
        verified_at,
        verified_by_app_user_id
      ) values (
        v_wa.worker_account_id,
        p_entry_id,
        'VERIFIED',
        v_cccd,
        v_entry.version,
        v_now,
        p_actor_app_user_id
      ) returning * into v_existing_link;

      insert into public.worker_account_events (
        worker_account_id, entry_id, event_type, actor_auth_subject, actor_app_user_id,
        cccd_masked, payload, reason, created_at
      ) values (
        v_wa.worker_account_id,
        p_entry_id,
        'ENTRY_LINKED_TO_EXISTING_ACCOUNT',
        p_auth_subject,
        p_actor_app_user_id,
        v_cccd_masked,
        pg_catalog.jsonb_build_object(
          'link_id', v_existing_link.link_id,
          'entry_version', v_entry.version
        ),
        v_reason,
        v_now
      );

      v_result := pg_catalog.jsonb_build_object(
        'mode', 'ALREADY_ACTIVE',
        'internal_login_code', v_wa.internal_login_code,
        'auth_email', v_wa.internal_login_code || '@hrpartner.vn',
        'intent_id', v_wa.provision_intent_id,
        'intent_token', null,
        'worker_account_id', v_wa.worker_account_id,
        'app_user_id', v_wa.app_user_id,
        'link_id', v_existing_link.link_id,
        'cccd_masked', v_cccd_masked,
        'cccd_last4', v_wa.cccd_last4,
        'display_name', v_wa.display_name,
        'account_state', v_wa.account_state,
        'resumed', false
      );

      perform public.direct_entry_idempotency_finish(
        p_actor_app_user_id, 'worker_account_provision_begin', p_idempotency_key, v_result
      );
      return v_result;
    end if;

    -- Safe resume when an unresolved PROVISIONING intent already exists
    if v_wa.provision_intent_id is not null then
      select i.*
        into v_intent
        from public.direct_entry_account_operation_intents i
       where i.intent_id = v_wa.provision_intent_id
       for update;

      if found and v_intent.kind = 'CREATE_ACCOUNT' and v_intent.login_id = v_wa.internal_login_code then
        if v_intent.state in ('BLOCKED', 'CONFLICT') then
          raise exception 'WORKER_PROVISION_INTENT_BLOCKED' using errcode = 'PT409';
        end if;
        if v_intent.state in ('PENDING', 'IN_FLIGHT', 'INDETERMINATE') then
          update public.direct_entry_account_operation_intents
             set state = case when state = 'PENDING' then 'IN_FLIGHT' else state end,
                 claimed_at = coalesce(claimed_at, v_now),
                 updated_at = v_now
           where intent_id = v_intent.intent_id
           returning * into v_intent;

          v_result := pg_catalog.jsonb_build_object(
            'mode', 'PROVISION_AUTH',
            'internal_login_code', v_wa.internal_login_code,
            'auth_email', v_wa.internal_login_code || '@hrpartner.vn',
            'intent_id', v_intent.intent_id,
            'intent_token', v_intent.intent_token,
            'worker_account_id', v_wa.worker_account_id,
            'app_user_id', null,
            'link_id', null,
            'cccd_masked', v_cccd_masked,
            'cccd_last4', v_wa.cccd_last4,
            'display_name', v_wa.display_name,
            'account_state', v_wa.account_state,
            'resumed', true
          );

          perform public.direct_entry_idempotency_finish(
            p_actor_app_user_id, 'worker_account_provision_begin', p_idempotency_key, v_result
          );
          return v_result;
        end if;
      end if;
    end if;

    raise exception 'WORKER_PROVISION_INTENT_BLOCKED' using errcode = 'PT409';
  end if;

  if v_existing_link.link_id is not null then
    raise exception 'WORKER_ACCOUNT_ALREADY_PROVISIONED' using errcode = 'PT409';
  end if;

  v_login_code := 'nld_' || pg_catalog.replace(gen_random_uuid()::text, '-', '');
  v_auth_email := v_login_code || '@hrpartner.vn';

  if exists (
    select 1
      from public.direct_entry_account_operation_intents i
     where i.kind = 'CREATE_ACCOUNT'
       and i.login_id = v_login_code
       and i.state in ('PENDING', 'IN_FLIGHT', 'INDETERMINATE', 'BLOCKED', 'CONFLICT')
  ) then
    raise exception 'WORKER_LOGIN_CONFLICT' using errcode = 'PT409';
  end if;

  if public.partner__internal_auth_email_exists(v_auth_email) then
    raise exception 'WORKER_AUTH_EMAIL_CONFLICT' using errcode = 'PT409';
  end if;

  v_reason_id := public.direct_entry_reason(
    p_actor_app_user_id,
    coalesce(v_reason, 'Cấp tài khoản Người lao động')
  );

  insert into public.direct_entry_account_operation_intents (
    kind,
    state,
    login_id,
    display_name,
    account_ref,
    auth_subject,
    idempotency_key,
    reason_id,
    claimed_at
  ) values (
    'CREATE_ACCOUNT',
    'IN_FLIGHT',
    v_login_code,
    v_display_name,
    null,
    null,
    p_idempotency_key,
    v_reason_id,
    v_now
  ) returning * into v_intent;

  insert into public.worker_accounts (
    cccd_normalized,
    cccd_last4,
    internal_login_code,
    app_user_id,
    provision_intent_id,
    display_name,
    account_state,
    must_change_password,
    session_revoked_before
  ) values (
    v_cccd,
    pg_catalog.right(v_cccd, 4),
    v_login_code,
    null,
    v_intent.intent_id,
    v_display_name,
    'PROVISIONING',
    false,
    v_now
  ) returning * into v_wa;

  insert into public.worker_account_events (
    worker_account_id, entry_id, event_type, actor_auth_subject, actor_app_user_id,
    cccd_masked, payload, reason, created_at
  ) values (
    v_wa.worker_account_id,
    p_entry_id,
    'PROVISION_BEGUN',
    p_auth_subject,
    p_actor_app_user_id,
    v_cccd_masked,
    pg_catalog.jsonb_build_object(
      'intent_id', v_intent.intent_id,
      'entry_version', v_entry.version
    ),
    v_reason,
    v_now
  );

  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref, scope_kind,
    outcome, reason_id, changed_fields
  ) values (
    p_auth_subject, p_actor_app_user_id, 'worker_account_provision_begin', 'worker_account_provision',
    v_wa.internal_login_code, 'all', 'APPLIED', v_reason_id,
    array['provision_intent_id']
  );

  v_result := pg_catalog.jsonb_build_object(
    'mode', 'PROVISION_AUTH',
    'internal_login_code', v_wa.internal_login_code,
    'auth_email', v_auth_email,
    'intent_id', v_intent.intent_id,
    'intent_token', v_intent.intent_token,
    'worker_account_id', v_wa.worker_account_id,
    'app_user_id', null,
    'link_id', null,
    'cccd_masked', v_cccd_masked,
    'cccd_last4', v_wa.cccd_last4,
    'display_name', v_wa.display_name,
    'account_state', v_wa.account_state,
    'resumed', false
  );

  perform public.direct_entry_idempotency_finish(
    p_actor_app_user_id, 'worker_account_provision_begin', p_idempotency_key, v_result
  );
  return v_result;
end;
$function$;

revoke all on function public.worker_account_provision_begin(uuid, uuid, uuid, integer, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_account_provision_begin(uuid, uuid, uuid, integer, text, text)
  to service_role;

-- 4.6 Finalize worker account provisioning
create or replace function public.worker_account_provision_finalize(
  p_auth_subject uuid,
  p_actor_app_user_id uuid,
  p_entry_id uuid,
  p_intent_id uuid,
  p_intent_token uuid,
  p_created_auth_subject uuid,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_entry public.direct_entries%rowtype;
  v_submission_state text;
  v_cccd text;
  v_cccd_masked text;
  v_reasons text[];
  v_intent public.direct_entry_account_operation_intents%rowtype;
  v_wa public.worker_accounts%rowtype;
  v_app_user public.direct_entry_app_users%rowtype;
  v_link public.worker_account_entry_links%rowtype;
  v_revision_id uuid;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_prior jsonb;
  v_result jsonb;
begin
  perform public.direct_entry_assert_actor_external_account_provisioner(
    p_auth_subject, p_actor_app_user_id
  );

  if p_entry_id is null or p_intent_id is null or p_intent_token is null or p_created_auth_subject is null then
    raise exception 'WORKER_PROVISION_PARAMS_REQUIRED' using errcode = '22023';
  end if;
  if p_idempotency_key is null or pg_catalog.length(pg_catalog.btrim(p_idempotency_key)) = 0
     or pg_catalog.length(p_idempotency_key) > 128 then
    raise exception 'idempotency key required' using errcode = '22023';
  end if;

  v_prior := public.direct_entry_idempotency_begin(
    p_actor_app_user_id,
    'worker_account_provision_finalize',
    p_idempotency_key,
    public.direct_entry_payload_hash(pg_catalog.jsonb_build_object(
      'entry_id', p_entry_id,
      'intent_id', p_intent_id,
      'intent_token', p_intent_token,
      'created_auth_subject', p_created_auth_subject
    ))
  );
  if v_prior is not null then
    return v_prior;
  end if;

  select e.*
    into v_entry
    from public.direct_entries e
   where e.entry_id = p_entry_id
   for update;

  if not found then
    raise exception 'ENTRY_NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_entry.deleted_at is not null then
    raise exception 'WORKER_ENTRY_DELETED' using errcode = 'PT409';
  end if;
  if v_entry.voided_at is not null then
    raise exception 'WORKER_ENTRY_VOIDED' using errcode = 'PT409';
  end if;
  select s.state
    into v_submission_state
    from public.direct_entry_submissions s
   where s.submission_id = v_entry.submission_id
   for share;
  if v_submission_state is distinct from 'SUBMITTED' then
    raise exception 'WORKER_ENTRY_NOT_SUBMITTED' using errcode = 'PT409';
  end if;

  v_cccd := public.worker_account__internal_normalize_cccd(
    v_entry.worker_details->'national_id'->>'value'
  );
  if v_cccd is null then
    raise exception 'WORKER_CCCD_INVALID' using errcode = '22023';
  end if;
  v_cccd_masked := public.worker_account__internal_mask_cccd(v_cccd);

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('worker_cccd:' || v_cccd, 0)
  );

  v_intent := public.direct_entry_lock_account_operation(p_intent_id);

  select wa.*
    into v_wa
    from public.worker_accounts wa
   where wa.provision_intent_id = p_intent_id
   for update;

  if not found then
    raise exception 'WORKER_ACCOUNT_NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_wa.cccd_normalized <> v_cccd then
    raise exception 'WORKER_CCCD_MISMATCH' using errcode = 'PT409';
  end if;
  if v_wa.account_state <> 'PROVISIONING' or v_wa.app_user_id is not null then
    raise exception 'WORKER_ACCOUNT_ALREADY_PROVISIONED' using errcode = 'PT409';
  end if;
  if v_intent.kind <> 'CREATE_ACCOUNT' or v_intent.login_id <> v_wa.internal_login_code then
    raise exception 'WORKER_PROVISION_INTENT_MISMATCH' using errcode = '22023';
  end if;
  if v_intent.state not in ('PENDING', 'IN_FLIGHT', 'INDETERMINATE') then
    raise exception 'WORKER_PROVISION_INTENT_NOT_CLAIMABLE' using errcode = 'PT409';
  end if;
  if v_intent.intent_token <> p_intent_token then
    update public.direct_entry_account_operation_intents
       set state = 'BLOCKED',
           resolved_at = v_now,
           updated_at = v_now
     where intent_id = p_intent_id;
    raise exception 'WORKER_PROVISION_PROVENANCE_MISMATCH' using errcode = 'PT409';
  end if;

  v_reasons := public.worker_account__internal_entry_reconciliation_reasons(p_entry_id);
  if coalesce(array_length(v_reasons, 1), 0) > 0 then
    raise exception 'WORKER_RECONCILIATION_REQUIRED'
      using errcode = 'PT409',
            detail = pg_catalog.jsonb_build_object('reasons', v_reasons)::text;
  end if;

  if exists (
    select 1
      from public.direct_entry_app_users u
     where u.auth_subject = p_created_auth_subject
  ) then
    raise exception 'WORKER_AUTH_SUBJECT_ALREADY_LINKED' using errcode = 'PT409';
  end if;

  insert into public.direct_entry_app_users (
    auth_subject, enabled, display_name, authz_managed
  ) values (
    p_created_auth_subject, true, v_wa.display_name, true
  ) returning * into v_app_user;

  insert into public.direct_entry_app_user_revisions (
    app_user_id, version, actor_user_id, action, before_snapshot, after_snapshot, reason_id
  ) values (
    v_app_user.app_user_id,
    v_app_user.version,
    p_actor_app_user_id,
    'account_created',
    null,
    pg_catalog.jsonb_build_object('display_name', v_app_user.display_name, 'enabled', true),
    v_intent.reason_id
  ) returning revision_id into v_revision_id;

  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref, scope_kind,
    outcome, reason_id, changed_fields, app_user_revision_id
  ) values (
    p_auth_subject, p_actor_app_user_id, 'worker_account_provision_finalize', 'worker_account_provision',
    v_wa.internal_login_code, 'all', 'APPLIED', v_intent.reason_id,
    array['app_user_id', 'account_state', 'activated_at'], v_revision_id
  );

  update public.direct_entry_account_operation_intents
     set state = 'APPLIED',
         resolved_at = v_now,
         updated_at = v_now,
         auth_subject = p_created_auth_subject,
         account_ref = v_app_user.app_user_id
   where intent_id = p_intent_id;

  update public.worker_accounts
     set app_user_id = v_app_user.app_user_id,
         account_state = 'ACTIVE',
         must_change_password = false,
         activated_at = v_now,
         session_revoked_before = v_now,
         version = version + 1
   where worker_account_id = v_wa.worker_account_id
   returning * into v_wa;

  insert into public.worker_account_entry_links (
    worker_account_id,
    entry_id,
    link_state,
    verified_cccd_snapshot,
    verified_entry_version,
    verified_at,
    verified_by_app_user_id
  ) values (
    v_wa.worker_account_id,
    p_entry_id,
    'VERIFIED',
    v_cccd,
    v_entry.version,
    v_now,
    p_actor_app_user_id
  ) returning * into v_link;

  insert into public.worker_account_events (
    worker_account_id, entry_id, event_type, actor_auth_subject, actor_app_user_id,
    cccd_masked, payload, created_at
  ) values (
    v_wa.worker_account_id,
    p_entry_id,
    'PROVISION_FINALIZED',
    p_auth_subject,
    p_actor_app_user_id,
    v_cccd_masked,
    pg_catalog.jsonb_build_object(
      'app_user_id', v_app_user.app_user_id,
      'link_id', v_link.link_id,
      'entry_version', v_entry.version
    ),
    v_now
  );

  v_result := pg_catalog.jsonb_build_object(
    'worker_account_id', v_wa.worker_account_id,
    'app_user_id', v_app_user.app_user_id,
    'auth_subject', p_created_auth_subject,
    'cccd_masked', v_cccd_masked,
    'cccd_last4', v_wa.cccd_last4,
    'display_name', v_wa.display_name,
    'account_state', v_wa.account_state,
    'must_change_password', v_wa.must_change_password,
    'activated_at', v_wa.activated_at,
    'version', v_wa.version,
    'link_id', v_link.link_id,
    'entry_id', p_entry_id,
    'revision_id', v_revision_id,
    'intent_id', p_intent_id
  );

  perform public.direct_entry_idempotency_finish(
    p_actor_app_user_id, 'worker_account_provision_finalize', p_idempotency_key, v_result
  );
  return v_result;
end;
$function$;

revoke all on function public.worker_account_provision_finalize(uuid, uuid, uuid, uuid, uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_account_provision_finalize(uuid, uuid, uuid, uuid, uuid, uuid, text)
  to service_role;

-- 4.7 Reconcile entry link (VERIFY_LINK / REVOKE_LINK)
create or replace function public.worker_account_reconcile_entry_link(
  p_auth_subject uuid,
  p_actor_app_user_id uuid,
  p_entry_id uuid,
  p_action text,
  p_expected_entry_version integer,
  p_cccd_confirmed boolean,
  p_worker_account_id uuid,
  p_reason text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_action text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_action, '')));
  v_reason text := nullif(pg_catalog.btrim(coalesce(p_reason, '')), '');
  v_entry public.direct_entries%rowtype;
  v_submission_state text;
  v_cccd text;
  v_cccd_masked text := '************';
  v_reasons text[];
  v_wa public.worker_accounts%rowtype;
  v_link public.worker_account_entry_links%rowtype;
  v_revoked_id uuid := null;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_prior jsonb;
  v_result jsonb;
begin
  perform public.direct_entry_assert_actor_external_account_provisioner(
    p_auth_subject, p_actor_app_user_id
  );

  if p_entry_id is null
     or v_action not in ('VERIFY_LINK', 'REVOKE_LINK')
     or p_expected_entry_version is null
     or p_expected_entry_version < 1 then
    raise exception 'WORKER_RECONCILE_INVALID' using errcode = '22023';
  end if;
  if p_reason is not null and pg_catalog.length(p_reason) > 4000 then
    raise exception 'reason exceeds maximum length' using errcode = '22023';
  end if;
  if p_idempotency_key is null or pg_catalog.length(pg_catalog.btrim(p_idempotency_key)) = 0
     or pg_catalog.length(p_idempotency_key) > 128 then
    raise exception 'idempotency key required' using errcode = '22023';
  end if;

  v_prior := public.direct_entry_idempotency_begin(
    p_actor_app_user_id,
    'worker_account_reconcile_entry_link',
    p_idempotency_key,
    public.direct_entry_payload_hash(pg_catalog.jsonb_build_object(
      'entry_id', p_entry_id,
      'action', v_action,
      'expected_entry_version', p_expected_entry_version,
      'cccd_confirmed', p_cccd_confirmed,
      'worker_account_id', p_worker_account_id,
      'reason', v_reason
    ))
  );
  if v_prior is not null then
    return v_prior;
  end if;

  select e.*
    into v_entry
    from public.direct_entries e
   where e.entry_id = p_entry_id
   for update;

  if not found then
    raise exception 'ENTRY_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_entry.version <> p_expected_entry_version then
    raise exception 'WORKER_PROFILE_CHANGED'
      using errcode = 'PT409',
            detail = pg_catalog.jsonb_build_object('current_version', v_entry.version)::text;
  end if;

  if v_action = 'VERIFY_LINK' then
    if p_cccd_confirmed is distinct from true then
      raise exception 'WORKER_CCCD_CONFIRMATION_REQUIRED' using errcode = '22023';
    end if;
    if v_entry.deleted_at is not null then
      raise exception 'WORKER_ENTRY_DELETED' using errcode = 'PT409';
    end if;
    if v_entry.voided_at is not null then
      raise exception 'WORKER_ENTRY_VOIDED' using errcode = 'PT409';
    end if;
    select s.state
      into v_submission_state
      from public.direct_entry_submissions s
     where s.submission_id = v_entry.submission_id
     for share;
    if v_submission_state is distinct from 'SUBMITTED' then
      raise exception 'WORKER_ENTRY_NOT_SUBMITTED' using errcode = 'PT409';
    end if;

    v_reasons := public.worker_account__internal_entry_reconciliation_reasons(p_entry_id);
    if coalesce(array_length(v_reasons, 1), 0) > 0 then
      raise exception 'WORKER_RECONCILIATION_REQUIRED'
        using errcode = 'PT409',
              detail = pg_catalog.jsonb_build_object('reasons', v_reasons)::text;
    end if;

    v_cccd := public.worker_account__internal_normalize_cccd(
      v_entry.worker_details->'national_id'->>'value'
    );
    if v_cccd is null then
      raise exception 'WORKER_CCCD_INVALID' using errcode = '22023';
    end if;
    v_cccd_masked := public.worker_account__internal_mask_cccd(v_cccd);

    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('worker_cccd:' || v_cccd, 0)
    );

    if p_worker_account_id is not null then
      select wa.* into v_wa
        from public.worker_accounts wa
       where wa.worker_account_id = p_worker_account_id
       for update;
    else
      select wa.* into v_wa
        from public.worker_accounts wa
       where wa.cccd_normalized = v_cccd
       for update;
    end if;

    if not found then
      raise exception 'WORKER_ACCOUNT_NOT_FOUND' using errcode = 'P0002';
    end if;
    if v_wa.cccd_normalized <> v_cccd then
      raise exception 'WORKER_CCCD_MISMATCH' using errcode = 'PT409';
    end if;
    if v_wa.account_state = 'LOCKED' then
      raise exception 'WORKER_ACCOUNT_LOCKED' using errcode = 'PT409';
    end if;
    if v_wa.account_state <> 'ACTIVE' then
      raise exception 'WORKER_ACCOUNT_NOT_ACTIVE' using errcode = 'PT409';
    end if;

    update public.worker_account_entry_links l
       set link_state = 'REVOKED',
           revoked_at = v_now,
           revoked_by_app_user_id = p_actor_app_user_id,
           revocation_reason = coalesce(v_reason, 'SUPERSEDED_BY_RECONCILIATION')
     where l.entry_id = p_entry_id
       and l.link_state = 'VERIFIED'
       and l.worker_account_id <> v_wa.worker_account_id;

    select l.*
      into v_link
      from public.worker_account_entry_links l
     where l.entry_id = p_entry_id
       and l.worker_account_id = v_wa.worker_account_id
       and l.link_state in ('VERIFIED', 'NEEDS_RECONCILIATION')
     order by case l.link_state when 'VERIFIED' then 0 else 1 end, l.created_at desc
     limit 1
     for update;

    if found then
      update public.worker_account_entry_links
         set link_state = 'VERIFIED',
             verified_cccd_snapshot = v_cccd,
             verified_entry_version = v_entry.version,
             verified_at = v_now,
             verified_by_app_user_id = p_actor_app_user_id,
             reconciliation_reason = null
       where link_id = v_link.link_id
       returning * into v_link;
    else
      insert into public.worker_account_entry_links (
        worker_account_id, entry_id, link_state, verified_cccd_snapshot,
        verified_entry_version, verified_at, verified_by_app_user_id
      ) values (
        v_wa.worker_account_id, p_entry_id, 'VERIFIED', v_cccd,
        v_entry.version, v_now, p_actor_app_user_id
      ) returning * into v_link;
    end if;

    insert into public.worker_account_events (
      worker_account_id, entry_id, event_type, actor_auth_subject, actor_app_user_id,
      cccd_masked, payload, reason, created_at
    ) values (
      v_wa.worker_account_id,
      p_entry_id,
      'ENTRY_LINK_VERIFIED',
      p_auth_subject,
      p_actor_app_user_id,
      v_cccd_masked,
      pg_catalog.jsonb_build_object(
        'link_id', v_link.link_id,
        'verified_entry_version', v_entry.version
      ),
      v_reason,
      v_now
    );

    v_result := pg_catalog.jsonb_build_object(
      'ok', true,
      'action', 'VERIFY_LINK',
      'entry_id', p_entry_id,
      'worker_account_id', v_wa.worker_account_id,
      'link_id', v_link.link_id,
      'link_state', v_link.link_state,
      'verified_entry_version', v_link.verified_entry_version,
      'cccd_masked', v_cccd_masked
    );
  else
    select l.*
      into v_link
      from public.worker_account_entry_links l
     where l.entry_id = p_entry_id
       and l.link_state in ('VERIFIED', 'NEEDS_RECONCILIATION')
       and (p_worker_account_id is null or l.worker_account_id = p_worker_account_id)
     order by case l.link_state when 'VERIFIED' then 0 else 1 end, l.created_at desc
     limit 1
     for update;

    if not found then
      raise exception 'WORKER_LINK_NOT_FOUND' using errcode = 'P0002';
    end if;

    select wa.*
      into v_wa
      from public.worker_accounts wa
     where wa.worker_account_id = v_link.worker_account_id;

    if found then
      v_cccd_masked := public.worker_account__internal_mask_cccd(v_wa.cccd_normalized);
    elsif v_link.verified_cccd_snapshot is not null then
      v_cccd_masked := public.worker_account__internal_mask_cccd(v_link.verified_cccd_snapshot);
    end if;

    update public.worker_account_entry_links
       set link_state = 'REVOKED',
           revoked_at = v_now,
           revoked_by_app_user_id = p_actor_app_user_id,
           revocation_reason = coalesce(v_reason, 'MANUAL_REVOKE')
     where link_id = v_link.link_id
     returning * into v_link;

    v_revoked_id := v_link.link_id;

    insert into public.worker_account_events (
      worker_account_id, entry_id, event_type, actor_auth_subject, actor_app_user_id,
      cccd_masked, payload, reason, created_at
    ) values (
      v_link.worker_account_id,
      p_entry_id,
      'ENTRY_LINK_REVOKED',
      p_auth_subject,
      p_actor_app_user_id,
      v_cccd_masked,
      pg_catalog.jsonb_build_object(
        'link_id', v_revoked_id,
        'revocation_reason', v_link.revocation_reason
      ),
      v_reason,
      v_now
    );

    v_result := pg_catalog.jsonb_build_object(
      'ok', true,
      'action', 'REVOKE_LINK',
      'entry_id', p_entry_id,
      'worker_account_id', v_link.worker_account_id,
      'link_id', v_link.link_id,
      'link_state', v_link.link_state,
      'revoked_at', v_link.revoked_at,
      'cccd_masked', v_cccd_masked
    );
  end if;

  perform public.direct_entry_idempotency_finish(
    p_actor_app_user_id, 'worker_account_reconcile_entry_link', p_idempotency_key, v_result
  );
  return v_result;
end;
$function$;

revoke all on function public.worker_account_reconcile_entry_link(uuid, uuid, uuid, text, integer, boolean, uuid, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_account_reconcile_entry_link(uuid, uuid, uuid, text, integer, boolean, uuid, text, text)
  to service_role;

-- 4.8 Admin lock / unlock worker account (Full Admin)
create or replace function public.worker_account_set_locked_admin(
  p_auth_subject uuid,
  p_actor_app_user_id uuid,
  p_worker_account_id uuid,
  p_locked boolean,
  p_reason text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_reason text := nullif(pg_catalog.btrim(coalesce(p_reason, '')), '');
  v_wa public.worker_accounts%rowtype;
  v_user public.direct_entry_app_users%rowtype;
  v_reason_id uuid;
  v_revision_id uuid;
  v_cccd_masked text;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_prior jsonb;
  v_result jsonb;
begin
  perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_actor_app_user_id);

  if p_worker_account_id is null or p_locked is null then
    raise exception 'WORKER_LOCK_PARAMS_REQUIRED' using errcode = '22023';
  end if;
  if v_reason is not null and pg_catalog.length(v_reason) > 500 then
    raise exception 'reason exceeds maximum length' using errcode = '22023';
  end if;
  if p_idempotency_key is null or pg_catalog.length(pg_catalog.btrim(p_idempotency_key)) = 0
     or pg_catalog.length(p_idempotency_key) > 128 then
    raise exception 'idempotency key required' using errcode = '22023';
  end if;

  v_prior := public.direct_entry_idempotency_begin(
    p_actor_app_user_id,
    'worker_account_set_locked_admin',
    p_idempotency_key,
    public.direct_entry_payload_hash(pg_catalog.jsonb_build_object(
      'worker_account_id', p_worker_account_id,
      'locked', p_locked,
      'reason', v_reason
    ))
  );
  if v_prior is not null then
    return v_prior;
  end if;

  select wa.*
    into v_wa
    from public.worker_accounts wa
   where wa.worker_account_id = p_worker_account_id
   for update;

  if not found then
    raise exception 'WORKER_ACCOUNT_NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_wa.account_state = 'PROVISIONING' or v_wa.app_user_id is null then
    raise exception 'WORKER_ACCOUNT_NOT_PROVISIONED' using errcode = 'PT409';
  end if;

  select u.*
    into v_user
    from public.direct_entry_app_users u
   where u.app_user_id = v_wa.app_user_id
   for update;

  v_cccd_masked := public.worker_account__internal_mask_cccd(v_wa.cccd_normalized);
  v_reason_id := public.direct_entry_reason(
    p_actor_app_user_id,
    coalesce(v_reason, case when p_locked then 'Khóa tài khoản NLĐ' else 'Mở khóa tài khoản NLĐ' end)
  );

  if p_locked then
    update public.worker_accounts
       set account_state = 'LOCKED',
           locked_at = coalesce(locked_at, v_now),
           locked_by_app_user_id = p_actor_app_user_id,
           lock_reason = coalesce(v_reason, 'LOCKED_BY_ADMIN'),
           session_revoked_before = v_now,
           version = version + 1
     where worker_account_id = v_wa.worker_account_id
     returning * into v_wa;

    if v_user.enabled then
      update public.direct_entry_app_users
         set enabled = false,
             version = version + 1,
             updated_at = v_now
       where app_user_id = v_user.app_user_id
       returning * into v_user;

      insert into public.direct_entry_app_user_revisions (
        app_user_id, version, actor_user_id, action, before_snapshot, after_snapshot, reason_id
      ) values (
        v_user.app_user_id, v_user.version, p_actor_app_user_id, 'disable',
        public.direct_entry_app_user_snapshot(v_user.app_user_id, true, p_actor_app_user_id),
        public.direct_entry_app_user_snapshot(v_user.app_user_id, false, p_actor_app_user_id),
        v_reason_id
      ) returning revision_id into v_revision_id;
    end if;
  else
    update public.worker_accounts
       set account_state = 'ACTIVE',
           locked_at = null,
           locked_by_app_user_id = null,
           lock_reason = null,
           version = version + 1
     where worker_account_id = v_wa.worker_account_id
     returning * into v_wa;

    if not v_user.enabled then
      update public.direct_entry_app_users
         set enabled = true,
             version = version + 1,
             updated_at = v_now
       where app_user_id = v_user.app_user_id
       returning * into v_user;

      insert into public.direct_entry_app_user_revisions (
        app_user_id, version, actor_user_id, action, before_snapshot, after_snapshot, reason_id
      ) values (
        v_user.app_user_id, v_user.version, p_actor_app_user_id, 'enable',
        public.direct_entry_app_user_snapshot(v_user.app_user_id, false, p_actor_app_user_id),
        public.direct_entry_app_user_snapshot(v_user.app_user_id, true, p_actor_app_user_id),
        v_reason_id
      ) returning revision_id into v_revision_id;
    end if;
  end if;

  insert into public.worker_account_events (
    worker_account_id, event_type, actor_auth_subject, actor_app_user_id,
    cccd_masked, payload, reason, created_at
  ) values (
    v_wa.worker_account_id,
    case when p_locked then 'ACCOUNT_LOCKED' else 'ACCOUNT_UNLOCKED' end,
    p_auth_subject,
    p_actor_app_user_id,
    v_cccd_masked,
    pg_catalog.jsonb_build_object(
      'account_state', v_wa.account_state,
      'enabled', v_user.enabled,
      'session_revoked_before', v_wa.session_revoked_before
    ),
    v_reason,
    v_now
  );

  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref, scope_kind,
    outcome, reason_id, changed_fields, app_user_revision_id
  ) values (
    p_auth_subject, p_actor_app_user_id,
    case when p_locked then 'worker_account_lock' else 'worker_account_unlock' end,
    'entry_admin', v_wa.internal_login_code, 'all', 'APPLIED', v_reason_id,
    array['account_state', 'enabled', 'session_revoked_before'], v_revision_id
  );

  v_result := pg_catalog.jsonb_build_object(
    'ok', true,
    'worker_account_id', v_wa.worker_account_id,
    'app_user_id', v_wa.app_user_id,
    'cccd_masked', v_cccd_masked,
    'cccd_last4', v_wa.cccd_last4,
    'account_state', v_wa.account_state,
    'enabled', v_user.enabled,
    'locked_at', v_wa.locked_at,
    'lock_reason', v_wa.lock_reason,
    'session_revoked_before', v_wa.session_revoked_before,
    'version', v_wa.version
  );

  perform public.direct_entry_idempotency_finish(
    p_actor_app_user_id, 'worker_account_set_locked_admin', p_idempotency_key, v_result
  );
  return v_result;
end;
$function$;

revoke all on function public.worker_account_set_locked_admin(uuid, uuid, uuid, boolean, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_account_set_locked_admin(uuid, uuid, uuid, boolean, text, text)
  to service_role;

-- 4.9a Begin intent-backed admin password reset (Full Admin, prevents replay overwrite)
create or replace function public.worker_account_password_reset_begin(
  p_auth_subject uuid,
  p_actor_app_user_id uuid,
  p_worker_account_id uuid,
  p_reason text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_reason text := nullif(pg_catalog.btrim(coalesce(p_reason, '')), '');
  v_wa public.worker_accounts%rowtype;
  v_target_auth_subject uuid;
  v_intent public.direct_entry_account_operation_intents%rowtype;
  v_blocking public.direct_entry_account_operation_intents%rowtype;
  v_reason_id uuid;
  v_cccd_masked text;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_prior jsonb;
  v_fin_result jsonb;
  v_result jsonb;
begin
  perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_actor_app_user_id);

  if p_worker_account_id is null then
    raise exception 'WORKER_ACCOUNT_REQUIRED' using errcode = '22023';
  end if;
  if v_reason is not null and pg_catalog.length(v_reason) > 4000 then
    raise exception 'reason exceeds maximum length' using errcode = '22023';
  end if;
  if p_idempotency_key is null or pg_catalog.length(pg_catalog.btrim(p_idempotency_key)) = 0
     or pg_catalog.length(p_idempotency_key) > 128 then
    raise exception 'idempotency key required' using errcode = '22023';
  end if;

  v_prior := public.direct_entry_idempotency_begin(
    p_actor_app_user_id,
    'worker_account_password_reset_begin',
    p_idempotency_key,
    public.direct_entry_payload_hash(pg_catalog.jsonb_build_object(
      'worker_account_id', p_worker_account_id,
      'reason', v_reason
    ))
  );

  select wa.*
    into v_wa
    from public.worker_accounts wa
   where wa.worker_account_id = p_worker_account_id
   for update;

  if not found then
    raise exception 'WORKER_ACCOUNT_NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_wa.account_state = 'PROVISIONING' or v_wa.app_user_id is null then
    raise exception 'WORKER_ACCOUNT_NOT_PROVISIONED' using errcode = 'PT409';
  end if;

  select u.auth_subject
    into v_target_auth_subject
    from public.direct_entry_app_users u
   where u.app_user_id = v_wa.app_user_id;

  v_cccd_masked := public.worker_account__internal_mask_cccd(v_wa.cccd_normalized);

  if v_prior is not null then
    select i.*
      into v_intent
      from public.direct_entry_account_operation_intents i
     where i.intent_id = (v_prior->>'intent_id')::uuid
     for update;

    if not found then
      raise exception 'WORKER_PASSWORD_RESET_NOT_CLAIMABLE' using errcode = 'PT409';
    end if;

    if v_intent.state = 'APPLIED' then
      select r.result
        into v_fin_result
        from public.direct_entry_rpc_idempotency r
       where r.action = 'worker_account_password_reset_finalize'
         and r.idempotency_key = p_idempotency_key
         and (r.result->>'intent_id') = v_intent.intent_id::text
       limit 1;

      return pg_catalog.jsonb_build_object(
        'ok', true,
        'mode', 'ALREADY_APPLIED',
        'replayed', true,
        'intent_id', v_intent.intent_id,
        'intent_token', v_intent.intent_token,
        'worker_account_id', v_wa.worker_account_id,
        'app_user_id', v_wa.app_user_id,
        'auth_subject', v_target_auth_subject,
        'cccd_masked', coalesce(v_fin_result->>'cccd_masked', v_cccd_masked),
        'cccd_last4', coalesce(v_fin_result->>'cccd_last4', v_wa.cccd_last4),
        'account_state', coalesce(v_fin_result->>'account_state', v_wa.account_state),
        'session_revoked_before', coalesce((v_fin_result->>'session_revoked_before')::timestamptz, v_wa.session_revoked_before),
        'version', coalesce((v_fin_result->>'version')::integer, v_wa.version)
      );
    end if;

    if v_intent.state = 'INDETERMINATE' then
      raise exception 'WORKER_PASSWORD_RESET_INDETERMINATE'
        using errcode = 'PT409',
              detail = pg_catalog.jsonb_build_object(
                'intent_id', v_intent.intent_id,
                'intent_token', v_intent.intent_token,
                'idempotency_key', v_intent.idempotency_key,
                'auth_subject', v_target_auth_subject
              )::text;
    end if;

    if v_intent.state in ('PENDING', 'IN_FLIGHT') then
      raise exception 'WORKER_PASSWORD_RESET_IN_FLIGHT' using errcode = 'PT409';
    end if;

    raise exception 'WORKER_PASSWORD_RESET_NOT_CLAIMABLE' using errcode = 'PT409';
  end if;

  select i.*
    into v_blocking
    from public.direct_entry_account_operation_intents i
   where i.kind = 'RESET_PASSWORD'
     and i.account_ref = v_wa.app_user_id
     and i.state in ('PENDING', 'IN_FLIGHT', 'INDETERMINATE')
   order by i.created_at desc, i.intent_id desc
   limit 1
   for update;

  if found then
    if v_blocking.state = 'INDETERMINATE' then
      raise exception 'WORKER_PASSWORD_RESET_INDETERMINATE'
        using errcode = 'PT409',
              detail = pg_catalog.jsonb_build_object(
                'intent_id', v_blocking.intent_id,
                'intent_token', v_blocking.intent_token,
                'idempotency_key', v_blocking.idempotency_key,
                'auth_subject', v_target_auth_subject
              )::text;
    end if;
    raise exception 'WORKER_PASSWORD_RESET_IN_FLIGHT' using errcode = 'PT409';
  end if;

  v_reason_id := public.direct_entry_reason(
    p_actor_app_user_id,
    coalesce(v_reason, 'Đặt lại mật khẩu tài khoản NLĐ')
  );

  insert into public.direct_entry_account_operation_intents (
    kind, state, account_ref, auth_subject, idempotency_key, reason_id, claimed_at
  ) values (
    'RESET_PASSWORD',
    'IN_FLIGHT',
    v_wa.app_user_id,
    v_target_auth_subject,
    p_idempotency_key,
    v_reason_id,
    v_now
  ) returning * into v_intent;

  v_result := pg_catalog.jsonb_build_object(
    'ok', true,
    'mode', 'RESET_AUTH',
    'replayed', false,
    'intent_id', v_intent.intent_id,
    'intent_token', v_intent.intent_token,
    'worker_account_id', v_wa.worker_account_id,
    'app_user_id', v_wa.app_user_id,
    'auth_subject', v_target_auth_subject,
    'cccd_masked', v_cccd_masked,
    'cccd_last4', v_wa.cccd_last4,
    'account_state', v_wa.account_state,
    'session_revoked_before', v_wa.session_revoked_before,
    'version', v_wa.version
  );

  perform public.direct_entry_idempotency_finish(
    p_actor_app_user_id, 'worker_account_password_reset_begin', p_idempotency_key, v_result
  );
  return v_result;
end;
$function$;

revoke all on function public.worker_account_password_reset_begin(uuid, uuid, uuid, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_account_password_reset_begin(uuid, uuid, uuid, text, text)
  to service_role;

-- 4.9b Finalize intent-backed admin password reset & revoke sessions on APPLIED (Full Admin)
create or replace function public.worker_account_password_reset_finalize(
  p_auth_subject uuid,
  p_actor_app_user_id uuid,
  p_worker_account_id uuid,
  p_intent_id uuid,
  p_intent_token uuid,
  p_outcome text,
  p_failure_code text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_outcome text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_outcome, '')));
  v_failure_code text := nullif(pg_catalog.btrim(coalesce(p_failure_code, '')), '');
  v_wa public.worker_accounts%rowtype;
  v_target_auth_subject uuid;
  v_intent public.direct_entry_account_operation_intents%rowtype;
  v_reason_text text;
  v_cccd_masked text;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_prior jsonb;
  v_result jsonb;
begin
  perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_actor_app_user_id);

  if p_worker_account_id is null or p_intent_id is null or p_intent_token is null then
    raise exception 'WORKER_RESET_PARAMS_REQUIRED' using errcode = '22023';
  end if;
  if v_outcome not in ('APPLIED', 'FAILED', 'INDETERMINATE') then
    raise exception 'WORKER_RESET_OUTCOME_INVALID' using errcode = '22023';
  end if;
  if v_failure_code is not null and v_failure_code !~ '^[a-z0-9_]{1,64}$' then
    raise exception 'WORKER_RESET_FAILURE_CODE_INVALID' using errcode = '22023';
  end if;
  if p_idempotency_key is null or pg_catalog.length(pg_catalog.btrim(p_idempotency_key)) = 0
     or pg_catalog.length(p_idempotency_key) > 128 then
    raise exception 'idempotency key required' using errcode = '22023';
  end if;

  if v_outcome in ('APPLIED', 'FAILED') then
    v_prior := public.direct_entry_idempotency_begin(
      p_actor_app_user_id,
      'worker_account_password_reset_finalize',
      p_idempotency_key,
      public.direct_entry_payload_hash(pg_catalog.jsonb_build_object(
        'worker_account_id', p_worker_account_id,
        'intent_id', p_intent_id,
        'intent_token', p_intent_token,
        'outcome', v_outcome,
        'failure_code', v_failure_code
      ))
    );
    if v_prior is not null then
      return v_prior;
    end if;
  end if;

  select wa.*
    into v_wa
    from public.worker_accounts wa
   where wa.worker_account_id = p_worker_account_id
   for update;

  if not found then
    raise exception 'WORKER_ACCOUNT_NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_wa.account_state = 'PROVISIONING' or v_wa.app_user_id is null then
    raise exception 'WORKER_ACCOUNT_NOT_PROVISIONED' using errcode = 'PT409';
  end if;

  select u.auth_subject
    into v_target_auth_subject
    from public.direct_entry_app_users u
   where u.app_user_id = v_wa.app_user_id;

  select i.*
    into v_intent
    from public.direct_entry_account_operation_intents i
   where i.intent_id = p_intent_id
   for update;

  if not found
     or v_intent.kind <> 'RESET_PASSWORD'
     or v_intent.account_ref is distinct from v_wa.app_user_id
     or v_intent.intent_token is distinct from p_intent_token
     or v_intent.idempotency_key is distinct from p_idempotency_key then
    raise exception 'WORKER_PASSWORD_RESET_NOT_CLAIMABLE' using errcode = 'PT409';
  end if;

  v_cccd_masked := public.worker_account__internal_mask_cccd(v_wa.cccd_normalized);

  if v_outcome = 'INDETERMINATE' then
    if v_intent.state = 'INDETERMINATE' then
      return pg_catalog.jsonb_build_object(
        'ok', true,
        'outcome', 'INDETERMINATE',
        'intent_id', v_intent.intent_id,
        'worker_account_id', v_wa.worker_account_id,
        'app_user_id', v_wa.app_user_id,
        'auth_subject', v_target_auth_subject,
        'cccd_masked', v_cccd_masked,
        'cccd_last4', v_wa.cccd_last4,
        'account_state', v_wa.account_state,
        'session_revoked_before', v_wa.session_revoked_before,
        'version', v_wa.version
      );
    end if;
    if v_intent.state <> 'IN_FLIGHT' then
      raise exception 'WORKER_PASSWORD_RESET_NOT_CLAIMABLE' using errcode = 'PT409';
    end if;
  elsif v_intent.state not in ('IN_FLIGHT', 'INDETERMINATE') then
    raise exception 'WORKER_PASSWORD_RESET_NOT_CLAIMABLE' using errcode = 'PT409';
  end if;

  update public.direct_entry_account_operation_intents
     set state = v_outcome,
         resolved_at = v_now,
         updated_at = v_now
   where intent_id = p_intent_id
   returning * into v_intent;

  select nullif(pg_catalog.btrim(r.reason_text), '')
    into v_reason_text
    from public.direct_entry_restricted_reasons r
   where r.reason_id = v_intent.reason_id;

  if v_outcome = 'APPLIED' then
    update public.worker_accounts
       set session_revoked_before = v_now,
           must_change_password = false,
           version = version + 1
     where worker_account_id = v_wa.worker_account_id
     returning * into v_wa;

    insert into public.worker_account_events (
      worker_account_id, event_type, actor_auth_subject, actor_app_user_id,
      cccd_masked, payload, reason, created_at
    ) values (
      v_wa.worker_account_id,
      'PASSWORD_RESET_BY_ADMIN',
      p_auth_subject,
      p_actor_app_user_id,
      v_cccd_masked,
      pg_catalog.jsonb_build_object(
        'session_revoked_before', v_wa.session_revoked_before,
        'intent_id', v_intent.intent_id
      ),
      v_reason_text,
      v_now
    );

    insert into public.direct_entry_audit_events (
      auth_subject, app_user_id, action, capability, resource_ref, scope_kind,
      outcome, reason_id, changed_fields
    ) values (
      p_auth_subject, p_actor_app_user_id, 'worker_account_password_reset', 'entry_admin',
      v_wa.internal_login_code, 'all', 'APPLIED', v_intent.reason_id,
      array['session_revoked_before']
    );
  else
    insert into public.direct_entry_audit_events (
      auth_subject, app_user_id, action, capability, resource_ref, scope_kind,
      outcome, denial_code, reason_id
    ) values (
      p_auth_subject, p_actor_app_user_id, 'worker_account_password_reset', 'entry_admin',
      v_wa.internal_login_code, 'all', 'REJECTED',
      coalesce(v_failure_code, pg_catalog.lower(v_outcome)),
      v_intent.reason_id
    );
  end if;

  v_result := pg_catalog.jsonb_build_object(
    'ok', true,
    'outcome', v_outcome,
    'intent_id', v_intent.intent_id,
    'worker_account_id', v_wa.worker_account_id,
    'app_user_id', v_wa.app_user_id,
    'auth_subject', v_target_auth_subject,
    'cccd_masked', v_cccd_masked,
    'cccd_last4', v_wa.cccd_last4,
    'account_state', v_wa.account_state,
    'session_revoked_before', v_wa.session_revoked_before,
    'version', v_wa.version
  );

  if v_outcome in ('APPLIED', 'FAILED') then
    perform public.direct_entry_idempotency_finish(
      p_actor_app_user_id, 'worker_account_password_reset_finalize', p_idempotency_key, v_result
    );
  end if;
  return v_result;
end;
$function$;

revoke all on function public.worker_account_password_reset_finalize(uuid, uuid, uuid, uuid, uuid, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_account_password_reset_finalize(uuid, uuid, uuid, uuid, uuid, text, text, text)
  to service_role;

-- 4.10 Correct worker CCCD preserving all VERIFIED episode links (Full Admin)
create or replace function public.worker_account_correct_cccd_admin(
  p_auth_subject uuid,
  p_actor_app_user_id uuid,
  p_worker_account_id uuid,
  p_new_cccd text,
  p_reason text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_new_cccd text := public.worker_account__internal_normalize_cccd(p_new_cccd);
  v_reason text := nullif(pg_catalog.btrim(coalesce(p_reason, '')), '');
  v_wa public.worker_accounts%rowtype;
  v_old_cccd text;
  v_old_masked text;
  v_new_masked text;
  v_reason_id uuid;
  v_preserved_count integer := 0;
  v_entry_rec record;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_prior jsonb;
  v_result jsonb;
begin
  perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_actor_app_user_id);

  if p_worker_account_id is null then
    raise exception 'WORKER_ACCOUNT_REQUIRED' using errcode = '22023';
  end if;
  if v_new_cccd is null then
    raise exception 'WORKER_CCCD_INVALID' using errcode = '22023';
  end if;
  if v_reason is not null and pg_catalog.length(v_reason) > 4000 then
    raise exception 'reason exceeds maximum length' using errcode = '22023';
  end if;
  if p_idempotency_key is null or pg_catalog.length(pg_catalog.btrim(p_idempotency_key)) = 0
     or pg_catalog.length(p_idempotency_key) > 128 then
    raise exception 'idempotency key required' using errcode = '22023';
  end if;

  v_prior := public.direct_entry_idempotency_begin(
    p_actor_app_user_id,
    'worker_account_correct_cccd_admin',
    p_idempotency_key,
    public.direct_entry_payload_hash(pg_catalog.jsonb_build_object(
      'worker_account_id', p_worker_account_id,
      'new_cccd', v_new_cccd,
      'reason', v_reason
    ))
  );
  if v_prior is not null then
    return v_prior;
  end if;

  select wa.cccd_normalized
    into v_old_cccd
    from public.worker_accounts wa
   where wa.worker_account_id = p_worker_account_id;

  if not found then
    raise exception 'WORKER_ACCOUNT_NOT_FOUND' using errcode = 'P0002';
  end if;

  -- Deterministic lock order on old & new CCCD keys to avoid deadlocks
  if v_old_cccd < v_new_cccd then
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('worker_cccd:' || v_old_cccd, 0));
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('worker_cccd:' || v_new_cccd, 0));
  elsif v_new_cccd < v_old_cccd then
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('worker_cccd:' || v_new_cccd, 0));
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('worker_cccd:' || v_old_cccd, 0));
  else
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('worker_cccd:' || v_new_cccd, 0));
  end if;

  select wa.*
    into v_wa
    from public.worker_accounts wa
   where wa.worker_account_id = p_worker_account_id
   for update;

  if v_wa.account_state = 'PROVISIONING' then
    raise exception 'WORKER_ACCOUNT_NOT_PROVISIONED' using errcode = 'PT409';
  end if;

  if exists (
    select 1
      from public.worker_accounts other
     where other.cccd_normalized = v_new_cccd
       and other.worker_account_id <> v_wa.worker_account_id
  ) then
    raise exception 'WORKER_CCCD_CONFLICT' using errcode = 'PT409';
  end if;

  v_old_masked := public.worker_account__internal_mask_cccd(v_wa.cccd_normalized);
  v_new_masked := public.worker_account__internal_mask_cccd(v_new_cccd);
  v_reason_id := public.direct_entry_reason(
    p_actor_app_user_id,
    coalesce(v_reason, 'Hiệu chỉnh CCCD chủ sở hữu tài khoản NLĐ')
  );

  perform pg_catalog.set_config('app.worker_cccd_owner_correction', v_wa.worker_account_id::text, true);

  update public.worker_accounts
     set cccd_normalized = v_new_cccd,
         cccd_last4 = pg_catalog.right(v_new_cccd, 4),
         version = version + 1
   where worker_account_id = v_wa.worker_account_id
   returning * into v_wa;

  for v_entry_rec in
    select l.link_id, e.entry_id, e.version, e.worker_details
      from public.worker_account_entry_links l
      join public.direct_entries e on e.entry_id = l.entry_id
      join public.direct_entry_submissions s on s.submission_id = e.submission_id
     where l.worker_account_id = v_wa.worker_account_id
       and l.link_state = 'VERIFIED'
       and s.state = 'SUBMITTED'
       and e.deleted_at is null
       and e.voided_at is null
     order by e.entry_id asc
     for update of l, e
  loop
    v_preserved_count := v_preserved_count + 1;

    if public.worker_account__internal_normalize_cccd(v_entry_rec.worker_details->'national_id'->>'value')
       is distinct from v_new_cccd then
      update public.direct_entries e
         set worker_details = pg_catalog.jsonb_set(
               e.worker_details,
               '{national_id}',
               pg_catalog.jsonb_build_object('state', 'provided', 'value', v_new_cccd),
               true
             ),
             version = e.version + 1
       where e.entry_id = v_entry_rec.entry_id
      returning e.version into v_entry_rec.version;

      insert into public.direct_entry_revisions (
        entry_id, version, actor_user_id, reason_id, before_snapshot, after_snapshot
      ) values (
        v_entry_rec.entry_id,
        v_entry_rec.version,
        p_actor_app_user_id,
        v_reason_id,
        pg_catalog.jsonb_build_object('cccd_masked', v_old_masked),
        pg_catalog.jsonb_build_object('cccd_masked', v_new_masked)
      );
    end if;

    update public.worker_account_entry_links l
       set verified_cccd_snapshot = v_new_cccd,
           verified_entry_version = v_entry_rec.version
     where l.link_id = v_entry_rec.link_id;
  end loop;

  perform pg_catalog.set_config('app.worker_cccd_owner_correction', '', true);

  insert into public.worker_account_events (
    worker_account_id, event_type, actor_auth_subject, actor_app_user_id,
    cccd_masked, payload, reason, created_at
  ) values (
    v_wa.worker_account_id,
    'CCCD_CORRECTED',
    p_auth_subject,
    p_actor_app_user_id,
    v_new_masked,
    pg_catalog.jsonb_build_object(
      'previous_cccd_masked', v_old_masked,
      'new_cccd_masked', v_new_masked,
      'preserved_verified_link_count', v_preserved_count
    ),
    v_reason,
    v_now
  );

  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref, scope_kind,
    outcome, reason_id, changed_fields
  ) values (
    p_auth_subject, p_actor_app_user_id, 'worker_account_correct_cccd', 'entry_admin',
    v_wa.internal_login_code, 'all', 'APPLIED', v_reason_id,
    array['cccd_normalized', 'cccd_last4']
  );

  v_result := pg_catalog.jsonb_build_object(
    'ok', true,
    'worker_account_id', v_wa.worker_account_id,
    'cccd_masked', v_new_masked,
    'cccd_last4', v_wa.cccd_last4,
    'previous_cccd_masked', v_old_masked,
    'preserved_verified_link_count', v_preserved_count,
    'version', v_wa.version
  );

  perform public.direct_entry_idempotency_finish(
    p_actor_app_user_id, 'worker_account_correct_cccd_admin', p_idempotency_key, v_result
  );
  return v_result;
end;
$function$;

revoke all on function public.worker_account_correct_cccd_admin(uuid, uuid, uuid, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_account_correct_cccd_admin(uuid, uuid, uuid, text, text, text)
  to service_role;

-- 4.11 Worker Portal: get own profile (strictly worker session ONLY)
create or replace function public.worker_portal_get_profile(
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
  v_verified_count integer := 0;
begin
  v_wa := public.worker_account__internal_assert_worker_session(p_auth_subject, p_app_user_id);

  select count(*)::integer
    into v_verified_count
    from public.worker_account_entry_links l
    join public.direct_entries e on e.entry_id = l.entry_id
    join public.direct_entry_submissions s on s.submission_id = e.submission_id
   where l.worker_account_id = v_wa.worker_account_id
     and l.link_state = 'VERIFIED'
     and s.state = 'SUBMITTED'
     and e.deleted_at is null
     and e.voided_at is null;

  return pg_catalog.jsonb_build_object(
    'worker_account_id', v_wa.worker_account_id,
    'app_user_id', v_wa.app_user_id,
    'display_name', v_wa.display_name,
    'cccd_masked', public.worker_account__internal_mask_cccd(v_wa.cccd_normalized),
    'cccd_last4', v_wa.cccd_last4,
    'account_state', v_wa.account_state,
    'activated_at', v_wa.activated_at,
    'must_change_password', v_wa.must_change_password,
    'password_changed_at', v_wa.password_changed_at,
    'verified_episode_count', coalesce(v_verified_count, 0),
    'version', v_wa.version
  );
end;
$function$;

revoke all on function public.worker_portal_get_profile(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_get_profile(uuid, uuid)
  to service_role;

-- 4.12 Worker Portal: list own VERIFIED non-deleted/non-voided episodes
create or replace function public.worker_portal_list_episodes(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_page integer default 1,
  p_page_size integer default 25
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_wa public.worker_accounts%rowtype;
  v_page integer := coalesce(p_page, 1);
  v_page_size integer := coalesce(p_page_size, 25);
  v_today_vn date := public.direct_entry_authorization_date();
  v_total integer := 0;
  v_episodes jsonb := '[]'::jsonb;
begin
  v_wa := public.worker_account__internal_assert_worker_session(p_auth_subject, p_app_user_id);

  if v_page < 1 or v_page > 1000 then
    raise exception 'WORKER_PAGE_INVALID' using errcode = '22023';
  end if;
  if v_page_size < 1 or v_page_size > 100 then
    raise exception 'WORKER_PAGE_SIZE_INVALID' using errcode = '22023';
  end if;

  select count(*)::integer
    into v_total
    from public.worker_account_entry_links l
    join public.direct_entries e on e.entry_id = l.entry_id
    join public.direct_entry_submissions s on s.submission_id = e.submission_id
   where l.worker_account_id = v_wa.worker_account_id
     and l.link_state = 'VERIFIED'
     and s.state = 'SUBMITTED'
     and e.deleted_at is null
     and e.voided_at is null;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'entry_id', t.entry_id,
        'link_id', t.link_id,
        'employee_code', t.employee_code,
        'project_id', t.project_id,
        'project_name', t.project_name,
        'first_work_date', t.first_work_date,
        'labor_type', t.labor_type,
        'labor_type_display', t.labor_type_display,
        'provider_type', t.provider_type,
        'employment_status', t.employment_status,
        'employment_status_effective_date', t.employment_status_effective_date,
        'leave_date', t.leave_date,
        'verified_at', t.verified_at,
        'entry_version', t.entry_version
      )
      order by t.first_work_date desc, t.created_at desc, t.entry_id asc
    ),
    '[]'::jsonb
  )
    into v_episodes
    from (
      select
        e.entry_id,
        l.link_id,
        e.employee_code,
        e.project_id,
        coalesce(pr.display_name, e.project_id) as project_name,
        e.first_work_date,
        e.labor_type,
        coalesce(lt.display_name, e.labor_type) as labor_type_display,
        e.provider_type,
        coalesce(st.status, 'UNCONFIRMED') as employment_status,
        st.effective_date as employment_status_effective_date,
        st.leave_date,
        l.verified_at,
        e.version as entry_version,
        e.created_at
      from public.worker_account_entry_links l
      join public.direct_entries e
        on e.entry_id = l.entry_id
       and e.deleted_at is null
       and e.voided_at is null
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
       and s.state = 'SUBMITTED'
      join public.direct_entry_projects pr
        on pr.project_id = e.project_id
      left join public.direct_entry_labor_types lt
        on lt.labor_type_key = e.labor_type
      left join lateral (
        select es.status, es.effective_date, es.leave_date
          from public.direct_entry_employment_status_events es
         where es.entry_id = e.entry_id
           and (es.effective_date is null or es.effective_date <= v_today_vn)
           and not exists (
             select 1
               from public.direct_entry_employment_status_events sup
              where sup.supersedes_event_id = es.event_id
           )
         order by es.effective_date desc nulls last, es.version desc
         limit 1
      ) st on true
      where l.worker_account_id = v_wa.worker_account_id
        and l.link_state = 'VERIFIED'
      order by e.first_work_date desc, e.created_at desc, e.entry_id asc
      limit v_page_size offset (v_page - 1) * v_page_size
    ) t;

  return pg_catalog.jsonb_build_object(
    'worker_account_id', v_wa.worker_account_id,
    'page', v_page,
    'page_size', v_page_size,
    'total', v_total,
    'episodes', v_episodes
  );
end;
$function$;

revoke all on function public.worker_portal_list_episodes(uuid, uuid, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_list_episodes(uuid, uuid, integer, integer)
  to service_role;

-- 4.13 Worker Portal: get one VERIFIED episode detail (Phase 1 strict scope & masked contact)
create or replace function public.worker_portal_get_episode_detail(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_entry_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_wa public.worker_accounts%rowtype;
  v_link public.worker_account_entry_links%rowtype;
  v_entry public.direct_entries%rowtype;
  v_today_vn date := public.direct_entry_authorization_date();
  v_project_name text;
  v_labor_type_display text;
  v_team_name text;
  v_recruiter_name text;
  v_current_status text := 'UNCONFIRMED';
  v_current_effective_date date := null;
  v_current_leave_date date := null;
  v_status_history jsonb := '[]'::jsonb;
  v_cccd_masked text;
  v_address_masked text;
  v_phone_masked text;
begin
  v_wa := public.worker_account__internal_assert_worker_session(p_auth_subject, p_app_user_id);

  if p_entry_id is null then
    raise exception 'WORKER_ENTRY_REQUIRED' using errcode = '22023';
  end if;

  select l.*
    into v_link
    from public.worker_account_entry_links l
    join public.direct_entries e on e.entry_id = l.entry_id
    join public.direct_entry_submissions s on s.submission_id = e.submission_id
   where l.worker_account_id = v_wa.worker_account_id
     and l.entry_id = p_entry_id
     and l.link_state = 'VERIFIED'
     and s.state = 'SUBMITTED'
     and e.deleted_at is null
     and e.voided_at is null;

  if not found then
    raise exception 'WORKER_EPISODE_NOT_FOUND' using errcode = 'P0002';
  end if;

  select e.*
    into v_entry
    from public.direct_entries e
   where e.entry_id = p_entry_id;

  select pr.display_name into v_project_name
    from public.direct_entry_projects pr
   where pr.project_id = v_entry.project_id;

  select lt.display_name into v_labor_type_display
    from public.direct_entry_labor_types lt
   where lt.labor_type_key = v_entry.labor_type;

  select coalesce(t.display_name, t.code) into v_team_name
    from public.teams t
   where t.team_id = v_entry.team_id;

  select r.display_name into v_recruiter_name
    from public.recruiters r
   where r.recruiter_id = v_entry.recruiter_id;

  v_cccd_masked := public.worker_account__internal_mask_cccd(v_wa.cccd_normalized);
  v_address_masked := case
    when v_entry.worker_details->'address'->>'state' = 'provided'
      then public.worker_account__internal_mask_address(v_entry.worker_details->'address'->>'value')
    else null
  end;
  v_phone_masked := case
    when v_entry.worker_details->'phone'->>'state' = 'provided'
      then public.worker_account__internal_mask_phone(v_entry.worker_details->'phone'->>'value')
    else null
  end;

  select es.status, es.effective_date, es.leave_date
    into v_current_status, v_current_effective_date, v_current_leave_date
    from public.direct_entry_employment_status_events es
   where es.entry_id = v_entry.entry_id
     and (es.effective_date is null or es.effective_date <= v_today_vn)
     and not exists (
       select 1
         from public.direct_entry_employment_status_events sup
        where sup.supersedes_event_id = es.event_id
     )
   order by es.effective_date desc nulls last, es.version desc
   limit 1;

  v_current_status := coalesce(v_current_status, 'UNCONFIRMED');

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'event_id', es.event_id,
        'status', es.status,
        'effective_date', es.effective_date,
        'leave_date', es.leave_date,
        'version', es.version,
        'applied_at', es.applied_at
      )
      order by es.effective_date desc nulls last, es.version desc
    ),
    '[]'::jsonb
  )
    into v_status_history
    from public.direct_entry_employment_status_events es
   where es.entry_id = v_entry.entry_id
     and (es.effective_date is null or es.effective_date <= v_today_vn)
     and not exists (
       select 1
         from public.direct_entry_employment_status_events sup
        where sup.supersedes_event_id = es.event_id
     );

  return pg_catalog.jsonb_build_object(
    'worker_account_id', v_wa.worker_account_id,
    'entry_id', v_entry.entry_id,
    'link_id', v_link.link_id,
    'verified_at', v_link.verified_at,
    'employee_code', v_entry.employee_code,
    'project_id', v_entry.project_id,
    'project_name', coalesce(v_project_name, v_entry.project_id),
    'first_work_date', v_entry.first_work_date,
    'labor_type', v_entry.labor_type,
    'labor_type_display', coalesce(v_labor_type_display, v_entry.labor_type),
    'provider_type', v_entry.provider_type,
    'team_name', v_team_name,
    'recruiter_name', v_recruiter_name,
    'employment_status', v_current_status,
    'employment_status_effective_date', v_current_effective_date,
    'leave_date', v_current_leave_date,
    'display_name', coalesce(nullif(pg_catalog.btrim(v_entry.worker_details->>'display_name'), ''), v_wa.display_name),
    'gender', v_entry.worker_details->'gender'->>'value',
    'date_of_birth', v_entry.worker_details->'date_of_birth'->>'value',
    'cccd_masked', v_cccd_masked,
    'cccd_last4', v_wa.cccd_last4,
    'address_masked', v_address_masked,
    'phone_masked', v_phone_masked,
    'entry_version', v_entry.version,
    'employment_status_history', v_status_history
  );
end;
$function$;

revoke all on function public.worker_portal_get_episode_detail(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_get_episode_detail(uuid, uuid, uuid)
  to service_role;

-- =============================================================================
-- SECTION 5: Fail-Closed Postcheck
-- =============================================================================

do $postcheck$
declare
  v_service_rpcs text[] := array[
    'public.direct_entry_resolve_actor_context(uuid)',
    'public.direct_entry_authz_assign_group_member_admin(uuid, uuid, uuid, uuid, integer, text, uuid, text)',
    'public.worker_account_resolve_login_identifier(text)',
    'public.worker_account_verify_session(uuid, uuid)',
    'public.worker_account_mark_password_changed(uuid, uuid)',
    'public.worker_account_get_entry_status(uuid, uuid, uuid)',
    'public.worker_account_provision_begin(uuid, uuid, uuid, integer, text, text)',
    'public.worker_account_provision_finalize(uuid, uuid, uuid, uuid, uuid, uuid, text)',
    'public.worker_account_reconcile_entry_link(uuid, uuid, uuid, text, integer, boolean, uuid, text, text)',
    'public.worker_account_set_locked_admin(uuid, uuid, uuid, boolean, text, text)',
    'public.worker_account_password_reset_begin(uuid, uuid, uuid, text, text)',
    'public.worker_account_password_reset_finalize(uuid, uuid, uuid, uuid, uuid, text, text, text)',
    'public.worker_account_correct_cccd_admin(uuid, uuid, uuid, text, text, text)',
    'public.worker_portal_get_profile(uuid, uuid)',
    'public.worker_portal_list_episodes(uuid, uuid, integer, integer)',
    'public.worker_portal_get_episode_detail(uuid, uuid, uuid)'
  ];
  v_internal_fns text[] := array[
    'public.worker_account__internal_normalize_cccd(text)',
    'public.worker_account__internal_mask_cccd(text)',
    'public.worker_account__internal_mask_phone(text)',
    'public.worker_account__internal_mask_address(text)',
    'public.worker_account__internal_is_worker_app_user(uuid)',
    'public.worker_account__internal_assert_worker_session(uuid, uuid)',
    'public.worker_account__internal_entry_reconciliation_reasons(uuid)',
    'public.worker_account__internal_sync_entry_links_trg()',
    'public.worker_account__internal_guard_group_membership()',
    'public.worker_account__internal_guard_worker_account_user()',
    'public.direct_entry_authz__internal_is_external_account(uuid)',
    'public.direct_entry_assert_actor_mapping(uuid, uuid)',
    'public.direct_entry_assert_actor_external_account_provisioner(uuid, uuid)',
    'public.hr_bulletin__internal_assert_active_actor(uuid, uuid)',
    'public.attendance__internal_is_non_employee_account(uuid, timestamp with time zone)',
    'public.work_report_assert_actor(uuid, uuid, text)',
    'public.partner__internal_assert_partner_session(uuid, uuid, boolean, text)',
    'public.direct_entry_authz__internal_resolve_effective_grants(uuid)'
  ];
  v_tables text[] := array[
    'public.worker_accounts',
    'public.worker_account_entry_links',
    'public.worker_account_events'
  ];
  v_sig text;
  v_oid oid;
  v_proc_owner oid;
  v_base_owner_oid oid;
  v_base_owner name;
  v_can_set_owner boolean := false;
  v_rec record;
  v_tbl text;
  v_tbl_oid oid;
  v_tbl_rec record;
begin
  select c.relowner, r.rolname
    into v_base_owner_oid, v_base_owner
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entry_app_users'::pg_catalog.regclass;

  if v_base_owner is null or v_base_owner_oid is null then
    raise exception 'Worker portal migration postcheck failed: base owner missing' using errcode = '55000';
  end if;

  v_can_set_owner := pg_catalog.pg_has_role(current_user, v_base_owner_oid, 'SET');

  foreach v_tbl in array v_tables loop
    v_tbl_oid := pg_catalog.to_regclass(v_tbl);
    if v_tbl_oid is null then
      raise exception 'Worker portal migration postcheck failed: missing table %', v_tbl using errcode = '55000';
    end if;

    select
      c.relrowsecurity,
      c.relforcerowsecurity,
      (select count(*)::integer from pg_catalog.pg_policy pol where pol.polrelid = c.oid) as policy_count,
      pg_catalog.has_table_privilege('public', c.oid, 'SELECT, INSERT, UPDATE, DELETE') as pub_priv,
      pg_catalog.has_table_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, DELETE') as anon_priv,
      pg_catalog.has_table_privilege('authenticated', c.oid, 'SELECT, INSERT, UPDATE, DELETE') as auth_priv,
      pg_catalog.has_table_privilege('service_role', c.oid, 'SELECT, INSERT, UPDATE, DELETE') as svc_priv
      into v_tbl_rec
      from pg_catalog.pg_class c
     where c.oid = v_tbl_oid;

    if not coalesce(v_tbl_rec.relrowsecurity, false)
       or not coalesce(v_tbl_rec.relforcerowsecurity, false)
       or coalesce(v_tbl_rec.policy_count, -1) <> 0
       or v_tbl_rec.pub_priv
       or v_tbl_rec.anon_priv
       or v_tbl_rec.auth_priv
       or v_tbl_rec.svc_priv then
      raise exception 'Worker portal migration postcheck failed: RLS/ACL drift on %', v_tbl using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_service_rpcs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Worker portal migration postcheck failed: missing RPC %', v_sig using errcode = '55000';
    end if;
    select p.proowner into v_proc_owner from pg_catalog.pg_proc p where p.oid = v_oid;
    if v_can_set_owner and v_proc_owner is distinct from v_base_owner_oid then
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
      raise exception 'Worker portal migration postcheck failed: definer/search_path invalid on %', v_sig using errcode = '55000';
    end if;

    if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'Worker portal migration postcheck failed: RPC ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_internal_fns loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Worker portal migration postcheck failed: missing internal fn %', v_sig using errcode = '55000';
    end if;
    select p.proowner into v_proc_owner from pg_catalog.pg_proc p where p.oid = v_oid;
    if v_can_set_owner and v_proc_owner is distinct from v_base_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_base_owner);
    end if;
    execute pg_catalog.format('revoke all on function %s from public, anon, authenticated, service_role', v_sig);

    if v_sig not in (
      'public.worker_account__internal_normalize_cccd(text)',
      'public.worker_account__internal_mask_cccd(text)',
      'public.worker_account__internal_mask_phone(text)',
      'public.worker_account__internal_mask_address(text)'
    ) then
      select p.prosecdef, p.proconfig
        into v_rec
        from pg_catalog.pg_proc p
       where p.oid = v_oid;

      if not coalesce(v_rec.prosecdef, false)
         or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[]))) then
        raise exception 'Worker portal migration postcheck failed: internal definer/search_path invalid on %', v_sig using errcode = '55000';
      end if;
    end if;

    if pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE') then
      raise exception 'Worker portal migration postcheck failed: internal ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;
end
$postcheck$;

commit;

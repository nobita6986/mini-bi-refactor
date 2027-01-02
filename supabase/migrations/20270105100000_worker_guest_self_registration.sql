-- =============================================================================
-- Migration #425: Worker Guest Self-Registration (No CRM Lead, Optional CCCD)
--
-- Scope (strictly additive, forward-only, Group B FORCE RLS preserved):
--   1. Extends public.worker_accounts:
--        - account_origin ('ADMIN_PROVISIONED' | 'SELF_REGISTERED', default 'ADMIN_PROVISIONED')
--        - registration_phone (text NULL, CHECK '^0[0-9]{9}$') + unique partial index
--        - Drops NOT NULL on cccd_normalized, cccd_last4, provision_intent_id
--        - Replaces CCCD CHECK constraints with origin-aware invariants
--          (ADMIN_PROVISIONED keeps 100% existing 12-digit CCCD & provision_intent_id rules)
--        - Enforces login_username & registration_phone required for SELF_REGISTERED
--   2. Creates Group B table public.worker_self_registration_intents
--      (FORCE RLS, 0 client policies, REVOKE ALL from public/anon/authenticated/service_role).
--   3. Adds 3 service_role-only SECURITY DEFINER 2-phase self-registration saga RPCs:
--        - public.worker_account_self_register_begin(text, text, text, text, text)
--        - public.worker_account_self_register_finalize(uuid, text, uuid)
--        - public.worker_account_self_register_fail(uuid, text, text)
--      Creates ZERO CRM leads. Auto-generates referral_code (GT-XXXXXXXX) via existing trigger.
--      Creates LEGACY_UNVERIFIED worker_profiles row when CCCD omitted (respects
--      worker_profiles_active_status_cccd_check), PENDING_VERIFICATION when CCCD provided.
--   4. Updates phone login resolution, session/profile/referral/directory null-safety
--      and projections (exact existing signatures preserved):
--        - worker_portal__internal_worker_matches_phone(uuid, uuid, text)
--        - worker_account_resolve_login_identifier(text)
--        - worker_account_verify_session(uuid, uuid)
--        - worker_portal_get_profile(uuid, uuid)
--        - worker_portal_get_referrals_v1(uuid, uuid, integer, integer)
--        - worker_portal_bi_list_referrals_v1(uuid, uuid, text, text, text, text, integer, integer)
--        - worker_account_get_profile_status(uuid, uuid, uuid)
--        - worker_account_get_entry_status(uuid, uuid, uuid)
--        - worker_identity_list_workers_filtered (18 args)
--        - worker_account_correct_cccd_admin(uuid, uuid, uuid, text, text, text)
--          (Admin/BoD may backfill NULL -> 12-digit CCCD and upgrade LEGACY_UNVERIFIED -> PENDING_VERIFICATION)
--   5. Owner alignment ($owner_align$) and strict postchecks ($postcheck$).
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Extend public.worker_accounts with Origin, Phone & Nullable CCCD
-- =============================================================================

alter table public.worker_accounts
  add column if not exists account_origin text not null default 'ADMIN_PROVISIONED',
  add column if not exists registration_phone text null;

alter table public.worker_accounts
  drop constraint if exists worker_accounts_origin_chk;

alter table public.worker_accounts
  add constraint worker_accounts_origin_chk check (
    account_origin in ('ADMIN_PROVISIONED', 'SELF_REGISTERED')
  );

alter table public.worker_accounts
  drop constraint if exists worker_accounts_registration_phone_chk;

alter table public.worker_accounts
  add constraint worker_accounts_registration_phone_chk check (
    registration_phone is null or registration_phone ~ '^0[0-9]{9}$'
  );

create unique index if not exists worker_accounts_registration_phone_uidx
  on public.worker_accounts (registration_phone)
  where registration_phone is not null
    and account_state <> 'PROVISIONING';

alter table public.worker_accounts
  alter column cccd_normalized drop not null,
  alter column cccd_last4 drop not null,
  alter column provision_intent_id drop not null;

alter table public.worker_accounts
  drop constraint if exists worker_accounts_cccd_chk,
  drop constraint if exists worker_accounts_cccd_last4_chk,
  drop constraint if exists worker_accounts_origin_intent_chk,
  drop constraint if exists worker_accounts_self_reg_required_chk;

alter table public.worker_accounts
  add constraint worker_accounts_cccd_chk check (
    (
      cccd_normalized is null
      and cccd_last4 is null
      and account_origin = 'SELF_REGISTERED'
      and login_username is not null
      and registration_phone is not null
    )
    or (
      cccd_normalized is not null
      and cccd_last4 is not null
      and cccd_normalized ~ '^[0-9]{12}$'
      and cccd_last4 ~ '^[0-9]{4}$'
      and cccd_last4 = pg_catalog.right(cccd_normalized, 4)
    )
  );

alter table public.worker_accounts
  add constraint worker_accounts_origin_intent_chk check (
    account_origin = 'SELF_REGISTERED'
    or provision_intent_id is not null
  );

alter table public.worker_accounts
  add constraint worker_accounts_self_reg_required_chk check (
    account_origin <> 'SELF_REGISTERED'
    or (login_username is not null and registration_phone is not null)
  );

comment on column public.worker_accounts.account_origin is
  'Account creation origin: ADMIN_PROVISIONED (requires 12-digit CCCD & provision_intent_id) or SELF_REGISTERED (requires login_username & registration_phone; CCCD optional).';
comment on column public.worker_accounts.registration_phone is
  'Normalized 10-digit Vietnam mobile number (^0[0-9]{9}$) provided at worker self-registration; unique among non-PROVISIONING accounts.';

-- =============================================================================
-- SECTION 2: Group B Table public.worker_self_registration_intents
-- =============================================================================

create table public.worker_self_registration_intents (
  intent_id uuid primary key default gen_random_uuid(),
  intent_token_hash text not null
    constraint worker_self_reg_intents_token_hash_chk check (
      intent_token_hash ~ '^[a-f0-9]{64}$'
    ),
  idempotency_key text null
    constraint worker_self_reg_intents_idempotency_key_chk check (
      idempotency_key is null
      or (
        pg_catalog.btrim(idempotency_key) = idempotency_key
        and pg_catalog.char_length(idempotency_key) between 1 and 128
        and idempotency_key !~ '[\x00-\x1F\x7F]'
      )
    ),
  display_name text not null
    constraint worker_self_reg_intents_display_name_chk check (
      pg_catalog.btrim(display_name) = display_name
      and pg_catalog.char_length(display_name) between 2 and 120
      and display_name !~ '[\x00-\x1F\x7F]'
    ),
  registration_phone text not null
    constraint worker_self_reg_intents_phone_chk check (
      registration_phone ~ '^0[0-9]{9}$'
    ),
  login_username text not null
    constraint worker_self_reg_intents_username_chk check (
      login_username ~ '^[a-z0-9][a-z0-9._-]{2,31}$'
      and login_username !~ '^[0-9]{12}$'
      and login_username !~ '^0[0-9]{9}$'
      and login_username !~ '^nld_'
      and login_username <> '__system_vendor__'
    ),
  cccd_normalized text null
    constraint worker_self_reg_intents_cccd_chk check (
      cccd_normalized is null
      or (cccd_normalized ~ '^[0-9]{12}$' and cccd_normalized <> '000000000000')
    ),
  internal_login_code text not null
    constraint worker_self_reg_intents_login_code_chk check (
      internal_login_code ~ '^nld_[a-f0-9]{32}$'
    ),
  state text not null default 'PENDING'
    constraint worker_self_reg_intents_state_chk check (
      state in ('PENDING', 'APPLIED', 'FAILED', 'EXPIRED')
    ),
  worker_account_id uuid null
    references public.worker_accounts(worker_account_id) on delete restrict,
  worker_id uuid null
    references public.worker_profiles(worker_id) on delete restrict,
  auth_subject uuid null,
  error_code text null
    constraint worker_self_reg_intents_error_code_chk check (
      error_code is null or pg_catalog.char_length(pg_catalog.btrim(error_code)) between 1 and 96
    ),
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  expires_at timestamptz not null,
  completed_at timestamptz null,
  constraint worker_self_reg_intents_state_invariants_chk check (
    (
      state = 'PENDING'
      and completed_at is null
      and worker_account_id is null
      and auth_subject is null
    )
    or (
      state = 'APPLIED'
      and completed_at is not null
      and worker_account_id is not null
      and worker_id is not null
      and auth_subject is not null
    )
    or (
      state in ('FAILED', 'EXPIRED')
      and completed_at is not null
      and worker_account_id is null
    )
  )
);

create unique index worker_self_reg_intents_idempotency_uidx
  on public.worker_self_registration_intents (idempotency_key)
  where idempotency_key is not null
    and state in ('PENDING', 'APPLIED');

create unique index worker_self_reg_intents_login_code_uidx
  on public.worker_self_registration_intents (internal_login_code)
  where state in ('PENDING', 'APPLIED');

create index worker_self_reg_intents_pending_phone_idx
  on public.worker_self_registration_intents (registration_phone)
  where state = 'PENDING';

create index worker_self_reg_intents_pending_username_idx
  on public.worker_self_registration_intents (pg_catalog.lower(login_username))
  where state = 'PENDING';

create index worker_self_reg_intents_pending_cccd_idx
  on public.worker_self_registration_intents (cccd_normalized)
  where state = 'PENDING' and cccd_normalized is not null;

alter table public.worker_self_registration_intents enable row level security;
alter table public.worker_self_registration_intents force row level security;
revoke all on table public.worker_self_registration_intents
  from public, anon, authenticated, service_role;

comment on table public.worker_self_registration_intents is
  'Group B 2-phase saga intent ledger for guest worker self-registration. Never stores plaintext passwords or plaintext intent tokens.';

-- =============================================================================
-- SECTION 3: 2-Phase Self-Registration Saga RPCs (service_role ONLY)
-- =============================================================================

create or replace function public.worker_account_self_register_begin(
  p_display_name text,
  p_phone text,
  p_username text,
  p_cccd text default null,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_display_name text;
  v_phone text;
  v_username text;
  v_raw_cccd text;
  v_cccd text := null;
  v_idem text := null;
  v_internal_login_code text;
  v_internal_email text;
  v_intent_token text;
  v_intent_token_hash text;
  v_intent public.worker_self_registration_intents%rowtype;
begin
  -- 1. Validate display_name (2..120 chars, no control chars)
  if p_display_name is null or p_display_name ~ '[\x00-\x1F\x7F]' then
    raise exception 'WORKER_DISPLAY_NAME_INVALID' using errcode = '22023';
  end if;
  v_display_name := pg_catalog.regexp_replace(pg_catalog.btrim(p_display_name), '\s+', ' ', 'g');
  if pg_catalog.char_length(v_display_name) not between 2 and 120 then
    raise exception 'WORKER_DISPLAY_NAME_INVALID' using errcode = '22023';
  end if;

  -- 2. Validate phone (^0[0-9]{9}$)
  if p_phone is null or p_phone ~ '[\x00-\x1F\x7F]' then
    raise exception 'WORKER_PHONE_INVALID' using errcode = '22023';
  end if;
  v_phone := pg_catalog.regexp_replace(pg_catalog.btrim(p_phone), '[\s.\-()]+', '', 'g');
  if v_phone ~ '^\+84[0-9]{9}$' then
    v_phone := '0' || pg_catalog.substr(v_phone, 4);
  elsif v_phone ~ '^84[0-9]{9}$' then
    v_phone := '0' || pg_catalog.substr(v_phone, 3);
  end if;
  if v_phone !~ '^0[0-9]{9}$' then
    raise exception 'WORKER_PHONE_INVALID' using errcode = '22023';
  end if;

  -- 3. Validate username (forbid 10-digit phone shape before shared check)
  v_username := nullif(pg_catalog.lower(pg_catalog.btrim(coalesce(p_username, ''))), '');
  if v_username is null or v_username ~ '^0[0-9]{9}$' then
    raise exception 'WORKER_USERNAME_INVALID' using errcode = '22023';
  end if;

  -- 4. Validate optional CCCD (12 digits, not all zeros)
  v_raw_cccd := nullif(pg_catalog.btrim(coalesce(p_cccd, '')), '');
  if v_raw_cccd is not null then
    v_cccd := public.worker_identity_normalize_cccd_12(v_raw_cccd);
    if v_cccd is null then
      raise exception 'WORKER_CCCD_INVALID' using errcode = '22023';
    end if;
  end if;

  -- 5. Validate optional idempotency key
  if p_idempotency_key is not null then
    v_idem := nullif(pg_catalog.btrim(p_idempotency_key), '');
    if v_idem is not null and (
      pg_catalog.char_length(v_idem) > 128
      or v_idem ~ '[\x00-\x1F\x7F]'
    ) then
      raise exception 'WORKER_SELF_REG_IDEMPOTENCY_INVALID' using errcode = '22023';
    end if;
  end if;

  -- 6. Deterministic advisory xact locks
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('worker_reg_phone:' || v_phone, 0)
  );
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('worker_username:' || v_username, 0)
  );
  if v_cccd is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('worker_cccd:' || v_cccd, 0)
    );
    perform public.worker_identity__internal_lock_cccds(array[v_cccd]);
  end if;
  if v_idem is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('worker_self_reg_idem:' || v_idem, 0)
    );
  end if;

  -- 7. Expire stale PENDING intents matching any of our keys
  update public.worker_self_registration_intents
     set state = 'EXPIRED',
         completed_at = v_now,
         error_code = coalesce(error_code, 'INTENT_EXPIRED')
   where state = 'PENDING'
     and expires_at <= v_now
     and (
       registration_phone = v_phone
       or pg_catalog.lower(login_username) = v_username
       or (v_cccd is not null and cccd_normalized = v_cccd)
       or (v_idem is not null and idempotency_key = v_idem)
     );

  -- 8. Check idempotency key uniqueness among active/applied intents
  if v_idem is not null and exists (
    select 1
      from public.worker_self_registration_intents i
     where i.idempotency_key = v_idem
       and i.state in ('PENDING', 'APPLIED')
  ) then
    raise exception 'WORKER_SELF_REG_IDEMPOTENCY_CONFLICT' using errcode = 'PT409';
  end if;

  -- 9. Username format & cross-table availability check (raises INVALID/TAKEN)
  perform public.worker_account__internal_assert_username_available(v_username, null, null);

  if exists (
    select 1
      from public.worker_self_registration_intents i
     where i.state = 'PENDING'
       and i.expires_at > v_now
       and pg_catalog.lower(i.login_username) = v_username
  ) then
    raise exception 'WORKER_USERNAME_TAKEN' using errcode = 'PT409';
  end if;

  -- 10. Phone availability check
  if exists (
    select 1
      from public.worker_accounts wa
     where wa.registration_phone = v_phone
       and wa.account_state <> 'PROVISIONING'
  ) or exists (
    select 1
      from public.worker_self_registration_intents i
     where i.state = 'PENDING'
       and i.expires_at > v_now
       and i.registration_phone = v_phone
  ) then
    raise exception 'WORKER_PHONE_TAKEN' using errcode = 'PT409';
  end if;

  -- 11. Optional CCCD availability check
  if v_cccd is not null then
    if exists (
      select 1
        from public.worker_accounts wa
       where wa.cccd_normalized = v_cccd
    ) or exists (
      select 1
        from public.worker_self_registration_intents i
       where i.state = 'PENDING'
         and i.expires_at > v_now
         and i.cccd_normalized = v_cccd
    ) then
      raise exception 'WORKER_CCCD_TAKEN' using errcode = 'PT409';
    end if;
  end if;

  -- 12. Generate internal login code, worker auth email, and intent token hash
  v_internal_login_code := 'nld_' || pg_catalog.replace(gen_random_uuid()::text, '-', '');
  v_internal_email := v_internal_login_code || pg_catalog.chr(64) || 'hrpartner.vn';

  if exists (
    select 1
      from public.direct_entry_account_operation_intents i
     where i.kind = 'CREATE_ACCOUNT'
       and i.login_id = v_internal_login_code
       and i.state in ('PENDING', 'IN_FLIGHT', 'INDETERMINATE', 'BLOCKED', 'CONFLICT')
  ) or public.partner__internal_auth_email_exists(v_internal_email) then
    raise exception 'WORKER_LOGIN_CONFLICT' using errcode = 'PT409';
  end if;

  v_intent_token := pg_catalog.replace(gen_random_uuid()::text, '-', '')
    || pg_catalog.replace(gen_random_uuid()::text, '-', '');
  v_intent_token_hash := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_intent_token, 'UTF8')),
    'hex'
  );

  insert into public.worker_self_registration_intents (
    intent_token_hash,
    idempotency_key,
    display_name,
    registration_phone,
    login_username,
    cccd_normalized,
    internal_login_code,
    state,
    created_at,
    expires_at
  ) values (
    v_intent_token_hash,
    v_idem,
    v_display_name,
    v_phone,
    v_username,
    v_cccd,
    v_internal_login_code,
    'PENDING',
    v_now,
    v_now + interval '15 minutes'
  ) returning * into v_intent;

  return pg_catalog.jsonb_build_object(
    'intent_id', v_intent.intent_id,
    'intent_token', v_intent_token,
    'internal_login_code', v_intent.internal_login_code,
    'internal_email', v_internal_email,
    'display_name', v_intent.display_name,
    'registration_phone', v_intent.registration_phone,
    'login_username', v_intent.login_username,
    'cccd_normalized', v_intent.cccd_normalized,
    'expires_at', v_intent.expires_at
  );
end;
$function$;

revoke all on function public.worker_account_self_register_begin(text, text, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_account_self_register_begin(text, text, text, text, text)
  to service_role;

create or replace function public.worker_account_self_register_finalize(
  p_intent_id uuid,
  p_intent_token text,
  p_created_auth_subject uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_token_hash text;
  v_intent public.worker_self_registration_intents%rowtype;
  v_app_user public.direct_entry_app_users%rowtype;
  v_wp public.worker_profiles%rowtype;
  v_worker_id uuid := null;
  v_worker_code text := null;
  v_wa public.worker_accounts%rowtype;
begin
  if p_intent_id is null
     or p_intent_token is null
     or pg_catalog.btrim(p_intent_token) = ''
     or p_created_auth_subject is null then
    raise exception 'WORKER_SELF_REG_PARAMS_REQUIRED' using errcode = '22023';
  end if;

  v_token_hash := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(p_intent_token, 'UTF8')),
    'hex'
  );

  select i.*
    into v_intent
    from public.worker_self_registration_intents i
   where i.intent_id = p_intent_id
   for update;

  if not found then
    raise exception 'WORKER_SELF_REG_INTENT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_intent.intent_token_hash is distinct from v_token_hash then
    raise exception 'WORKER_SELF_REG_PROVENANCE_MISMATCH' using errcode = '42501';
  end if;

  if v_intent.state <> 'PENDING' then
    raise exception 'WORKER_SELF_REG_INTENT_NOT_PENDING' using errcode = 'PT409';
  end if;

  if v_intent.expires_at <= v_now then
    raise exception 'WORKER_SELF_REG_INTENT_EXPIRED' using errcode = 'PT409';
  end if;

  -- Re-acquire deterministic advisory xact locks
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('worker_reg_phone:' || v_intent.registration_phone, 0)
  );
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('worker_username:' || v_intent.login_username, 0)
  );
  if v_intent.cccd_normalized is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('worker_cccd:' || v_intent.cccd_normalized, 0)
    );
    perform public.worker_identity__internal_lock_cccds(array[v_intent.cccd_normalized]);
  end if;

  -- Re-verify uniqueness invariants before persisting
  perform public.worker_account__internal_assert_username_available(v_intent.login_username, null, null);

  if exists (
    select 1
      from public.worker_accounts wa
     where wa.registration_phone = v_intent.registration_phone
       and wa.account_state <> 'PROVISIONING'
  ) then
    raise exception 'WORKER_PHONE_TAKEN' using errcode = 'PT409';
  end if;

  if v_intent.cccd_normalized is not null and exists (
    select 1
      from public.worker_accounts wa
     where wa.cccd_normalized = v_intent.cccd_normalized
  ) then
    raise exception 'WORKER_CCCD_TAKEN' using errcode = 'PT409';
  end if;

  if exists (
    select 1
      from public.direct_entry_app_users u
     where u.auth_subject = p_created_auth_subject
  ) then
    raise exception 'WORKER_AUTH_SUBJECT_ALREADY_LINKED' using errcode = 'PT409';
  end if;

  -- 1. Create app user (authz_managed = true required by worker session assertion)
  insert into public.direct_entry_app_users (
    auth_subject,
    enabled,
    display_name,
    authz_managed
  ) values (
    p_created_auth_subject,
    true,
    v_intent.display_name,
    true
  ) returning * into v_app_user;

  -- 2. Link existing canonical unlinked worker_profiles (when CCCD matches) or create new profile
  if v_intent.cccd_normalized is not null then
    select wp.*
      into v_wp
      from public.worker_profiles wp
     where wp.national_id_kind = 'CCCD_12'
       and wp.national_id_normalized = v_intent.cccd_normalized
       and wp.merged_into_worker_id is null
       and wp.voided_at is null
     for update;

    if found then
      if exists (
        select 1
          from public.worker_accounts wa
         where wa.worker_id = v_wp.worker_id
      ) then
        raise exception 'WORKER_CCCD_TAKEN' using errcode = 'PT409';
      end if;
      v_worker_id := v_wp.worker_id;
      v_worker_code := v_wp.worker_code;
      if v_wp.phone is null or pg_catalog.btrim(v_wp.phone) = '' then
        update public.worker_profiles
           set phone = v_intent.registration_phone,
               version = version + 1
         where worker_id = v_wp.worker_id
         returning * into v_wp;
      end if;
    end if;
  end if;

  if v_worker_id is null then
    v_worker_code := public.worker_identity_allocate_worker_code();
    insert into public.worker_profiles (
      worker_code,
      identity_status,
      national_id_normalized,
      national_id_kind,
      display_name,
      display_name_norm,
      phone,
      version,
      created_by_user_id,
      updated_by_user_id
    ) values (
      v_worker_code,
      case when v_intent.cccd_normalized is null then 'LEGACY_UNVERIFIED' else 'PENDING_VERIFICATION' end,
      v_intent.cccd_normalized,
      case when v_intent.cccd_normalized is null then null else 'CCCD_12' end,
      v_intent.display_name,
      public.worker_identity_normalize_name(v_intent.display_name),
      v_intent.registration_phone,
      1,
      null,
      null
    ) returning * into v_wp;
    v_worker_id := v_wp.worker_id;
    v_worker_code := v_wp.worker_code;
  end if;

  -- 3. Create ACTIVE SELF_REGISTERED worker_accounts row
  --    (trigger worker_accounts_referral_code_guard_trg auto-generates GT-XXXXXXXX)
  insert into public.worker_accounts (
    worker_id,
    cccd_normalized,
    cccd_last4,
    internal_login_code,
    app_user_id,
    provision_intent_id,
    login_username,
    registration_phone,
    account_origin,
    display_name,
    account_state,
    must_change_password,
    activated_at,
    session_revoked_before
  ) values (
    v_worker_id,
    v_intent.cccd_normalized,
    case when v_intent.cccd_normalized is null then null else pg_catalog.right(v_intent.cccd_normalized, 4) end,
    v_intent.internal_login_code,
    v_app_user.app_user_id,
    null,
    v_intent.login_username,
    v_intent.registration_phone,
    'SELF_REGISTERED',
    v_intent.display_name,
    'ACTIVE',
    false,
    v_now,
    v_now
  ) returning * into v_wa;

  -- 4. Append-only audit event (masked CCCD uses '************' when NULL to satisfy NOT NULL CHECK)
  insert into public.worker_account_events (
    worker_account_id,
    entry_id,
    event_type,
    actor_auth_subject,
    actor_app_user_id,
    cccd_masked,
    payload,
    reason,
    created_at
  ) values (
    v_wa.worker_account_id,
    null,
    'SELF_REGISTERED',
    p_created_auth_subject,
    v_app_user.app_user_id,
    public.worker_account__internal_mask_cccd(v_wa.cccd_normalized),
    pg_catalog.jsonb_build_object(
      'intent_id', v_intent.intent_id,
      'worker_id', v_worker_id,
      'worker_code', v_worker_code,
      'account_origin', v_wa.account_origin,
      'login_username', v_wa.login_username,
      'has_cccd', (v_wa.cccd_normalized is not null)
    ),
    null,
    v_now
  );

  -- 5. ZERO CRM lead creation by design.

  -- 6. Mark intent APPLIED
  update public.worker_self_registration_intents
     set state = 'APPLIED',
         worker_account_id = v_wa.worker_account_id,
         worker_id = v_worker_id,
         auth_subject = p_created_auth_subject,
         completed_at = v_now
   where intent_id = v_intent.intent_id;

  return pg_catalog.jsonb_build_object(
    'worker_account_id', v_wa.worker_account_id,
    'app_user_id', v_app_user.app_user_id,
    'worker_id', v_worker_id,
    'worker_code', v_worker_code,
    'login_username', v_wa.login_username,
    'registration_phone', v_wa.registration_phone,
    'referral_code', v_wa.referral_code,
    'account_origin', v_wa.account_origin,
    'cccd_masked', case
      when v_wa.cccd_normalized is null then null
      else public.worker_account__internal_mask_cccd(v_wa.cccd_normalized)
    end,
    'cccd_last4', v_wa.cccd_last4
  );
end;
$function$;

revoke all on function public.worker_account_self_register_finalize(uuid, text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_account_self_register_finalize(uuid, text, uuid)
  to service_role;

create or replace function public.worker_account_self_register_fail(
  p_intent_id uuid,
  p_intent_token text,
  p_error_code text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_token_hash text;
  v_intent public.worker_self_registration_intents%rowtype;
  v_err text := pg_catalog.left(coalesce(nullif(pg_catalog.btrim(p_error_code), ''), 'UNKNOWN'), 96);
begin
  if p_intent_id is null or p_intent_token is null or pg_catalog.btrim(p_intent_token) = '' then
    raise exception 'WORKER_SELF_REG_PARAMS_REQUIRED' using errcode = '22023';
  end if;

  v_token_hash := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(p_intent_token, 'UTF8')),
    'hex'
  );

  select i.*
    into v_intent
    from public.worker_self_registration_intents i
   where i.intent_id = p_intent_id
   for update;

  if not found then
    raise exception 'WORKER_SELF_REG_INTENT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_intent.intent_token_hash is distinct from v_token_hash then
    raise exception 'WORKER_SELF_REG_PROVENANCE_MISMATCH' using errcode = '42501';
  end if;

  if v_intent.state = 'APPLIED' then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'intent_id', v_intent.intent_id,
      'state', v_intent.state
    );
  end if;

  if v_intent.state = 'PENDING' then
    update public.worker_self_registration_intents
       set state = 'FAILED',
           error_code = v_err,
           completed_at = v_now
     where intent_id = v_intent.intent_id
     returning * into v_intent;
  end if;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'intent_id', v_intent.intent_id,
    'state', v_intent.state
  );
end;
$function$;

revoke all on function public.worker_account_self_register_fail(uuid, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_account_self_register_fail(uuid, text, text)
  to service_role;

-- =============================================================================
-- SECTION 4: Phone Login, Null-Safety, Directory/Referral Projections & Admin CCCD Backfill
-- =============================================================================

-- 4.1 Internal self-referral phone guard: also match worker_accounts.registration_phone
create or replace function public.worker_portal__internal_worker_matches_phone(
  p_worker_account_id uuid,
  p_worker_id uuid,
  p_phone_normalized text
)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select p_phone_normalized is not null
     and (
       exists (
         select 1
           from public.worker_accounts wa
          where wa.worker_account_id = p_worker_account_id
            and wa.registration_phone is not null
            and public.crm__internal_normalize_phone(wa.registration_phone) = p_phone_normalized
       )
       or (
         p_worker_id is not null
         and exists (
           select 1
             from public.worker_profiles wp
            where (wp.worker_id = p_worker_id or wp.merged_into_worker_id = p_worker_id)
              and public.crm__internal_normalize_phone(wp.phone) = p_phone_normalized
         )
       )
       or exists (
         select 1
           from public.worker_account_entry_links l
           join public.direct_entries e
             on e.entry_id = l.entry_id
            and e.deleted_at is null
            and e.voided_at is null
          where l.worker_account_id = p_worker_account_id
            and l.link_state = 'VERIFIED'
            and e.worker_details->'phone'->>'state' = 'provided'
            and public.crm__internal_normalize_phone(e.worker_details->'phone'->>'value') = p_phone_normalized
       )
     );
$function$;

revoke all on function public.worker_portal__internal_worker_matches_phone(uuid, uuid, text)
  from public, anon, authenticated, service_role;

-- 4.2 Multi-identifier login resolution: CCCD, 10-digit VN phone, login_username, worker_code, aliases, employee_code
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
  v_raw text := nullif(pg_catalog.btrim(coalesce(p_cccd, '')), '');
  v_cccd text := null;
  v_phone text := null;
  v_ident_lower text := null;
  v_worker_account_id uuid;
  v_internal_login_code text;
  v_app_user_id uuid;
  v_account_state text;
  v_user_enabled boolean := false;
  v_matched boolean := false;
begin
  if v_raw is null then
    return pg_catalog.jsonb_build_object('found', false);
  end if;

  v_cccd := public.worker_account__internal_normalize_cccd(v_raw);

  -- (1) 12-digit CCCD match
  if v_cccd is not null then
    select wa.worker_account_id,
           wa.internal_login_code,
           wa.app_user_id,
           wa.account_state,
           u.enabled
      into v_worker_account_id,
           v_internal_login_code,
           v_app_user_id,
           v_account_state,
           v_user_enabled
      from public.worker_accounts wa
      left join public.direct_entry_app_users u
        on u.app_user_id = wa.app_user_id
     where wa.cccd_normalized = v_cccd;
    v_matched := found;
  else
    -- (2) 10-digit Vietnam mobile phone match (registration_phone)
    v_phone := public.crm__internal_normalize_phone(v_raw);
    if v_phone is not null and v_phone ~ '^0[0-9]{9}$' then
      select wa.worker_account_id,
             wa.internal_login_code,
             wa.app_user_id,
             wa.account_state,
             u.enabled
        into v_worker_account_id,
             v_internal_login_code,
             v_app_user_id,
             v_account_state,
             v_user_enabled
        from public.worker_accounts wa
        left join public.direct_entry_app_users u
          on u.app_user_id = wa.app_user_id
       where wa.registration_phone = v_phone
         and wa.account_state <> 'PROVISIONING'
         and wa.app_user_id is not null
       limit 1;
      v_matched := found;
    end if;

    if not v_matched then
      v_ident_lower := pg_catalog.lower(v_raw);
      if v_ident_lower !~ '^[a-z0-9][a-z0-9._-]{2,47}$'
         or v_ident_lower ~ '^nld_[a-f0-9]{32}$'
         or v_ident_lower = '__system_vendor__' then
        return pg_catalog.jsonb_build_object('found', false);
      end if;

      -- (3) Custom UID username match
      select wa.worker_account_id,
             wa.internal_login_code,
             wa.app_user_id,
             wa.account_state,
             u.enabled
        into v_worker_account_id,
             v_internal_login_code,
             v_app_user_id,
             v_account_state,
             v_user_enabled
        from public.worker_accounts wa
        left join public.direct_entry_app_users u
          on u.app_user_id = wa.app_user_id
       where wa.login_username is not null
         and pg_catalog.lower(wa.login_username) = v_ident_lower
         and wa.account_state <> 'PROVISIONING'
         and wa.app_user_id is not null
       limit 1;
      v_matched := found;

      -- (4a) Canonical worker_profiles.worker_code match (e.g. NLD-0003433)
      if not v_matched then
        select wa.worker_account_id,
               wa.internal_login_code,
               wa.app_user_id,
               wa.account_state,
               u.enabled
          into v_worker_account_id,
               v_internal_login_code,
               v_app_user_id,
               v_account_state,
               v_user_enabled
          from public.worker_profiles wp
          join public.worker_accounts wa
            on wa.account_state <> 'PROVISIONING'
           and wa.app_user_id is not null
           and (
             wa.worker_id = coalesce(wp.merged_into_worker_id, wp.worker_id)
             or wa.worker_id = wp.worker_id
             or (
               wp.national_id_kind = 'CCCD_12'
               and wp.national_id_normalized is not null
               and wa.cccd_normalized = wp.national_id_normalized
             )
             or exists (
               select 1
                 from public.worker_account_entry_links l
                 join public.direct_entries e on e.entry_id = l.entry_id
                where l.worker_account_id = wa.worker_account_id
                  and l.link_state = 'VERIFIED'
                  and e.deleted_at is null
                  and e.voided_at is null
                  and e.worker_id in (wp.worker_id, coalesce(wp.merged_into_worker_id, wp.worker_id))
             )
           )
          left join public.direct_entry_app_users u
            on u.app_user_id = wa.app_user_id
         where pg_catalog.lower(wp.worker_code) = v_ident_lower
         order by (wa.worker_id = coalesce(wp.merged_into_worker_id, wp.worker_id)) desc,
                  (wa.account_state = 'ACTIVE') desc,
                  wa.created_at asc
         limit 1;
        v_matched := found;
      end if;

      -- (4b) Active worker_code_aliases match
      if not v_matched then
        select wa.worker_account_id,
               wa.internal_login_code,
               wa.app_user_id,
               wa.account_state,
               u.enabled
          into v_worker_account_id,
               v_internal_login_code,
               v_app_user_id,
               v_account_state,
               v_user_enabled
          from public.worker_code_aliases wca
          join public.worker_profiles wp
            on wp.worker_id = coalesce(
                 public.worker_identity__internal_resolve_canonical_worker_id(wca.worker_id),
                 wca.worker_id
               )
          join public.worker_accounts wa
            on wa.account_state <> 'PROVISIONING'
           and wa.app_user_id is not null
           and (
             wa.worker_id = wp.worker_id
             or (
               wp.national_id_kind = 'CCCD_12'
               and wp.national_id_normalized is not null
               and wa.cccd_normalized = wp.national_id_normalized
             )
             or exists (
               select 1
                 from public.worker_account_entry_links l
                 join public.direct_entries e on e.entry_id = l.entry_id
                where l.worker_account_id = wa.worker_account_id
                  and l.link_state = 'VERIFIED'
                  and e.deleted_at is null
                  and e.voided_at is null
                  and (e.worker_id = wp.worker_id or e.entry_id = wca.entry_id)
             )
           )
          left join public.direct_entry_app_users u
            on u.app_user_id = wa.app_user_id
         where wca.is_active = true
           and pg_catalog.lower(wca.alias_code) = v_ident_lower
         order by (wa.worker_id = wp.worker_id) desc,
                  (wa.account_state = 'ACTIVE') desc,
                  wa.created_at asc
         limit 1;
        v_matched := found;
      end if;

      -- (4c) Submitted episode direct_entries.employee_code match
      if not v_matched then
        select wa.worker_account_id,
               wa.internal_login_code,
               wa.app_user_id,
               wa.account_state,
               u.enabled
          into v_worker_account_id,
               v_internal_login_code,
               v_app_user_id,
               v_account_state,
               v_user_enabled
          from public.direct_entries e
          join public.direct_entry_submissions s
            on s.submission_id = e.submission_id
           and s.state = 'SUBMITTED'
          join public.worker_accounts wa
            on wa.account_state <> 'PROVISIONING'
           and wa.app_user_id is not null
           and (
             exists (
               select 1
                 from public.worker_account_entry_links l
                where l.entry_id = e.entry_id
                  and l.worker_account_id = wa.worker_account_id
                  and l.link_state = 'VERIFIED'
             )
             or (
               e.worker_id is not null
               and wa.worker_id = coalesce(
                 public.worker_identity__internal_resolve_canonical_worker_id(e.worker_id),
                 e.worker_id
               )
             )
             or (
               e.worker_details->'national_id'->>'state' = 'provided'
               and wa.cccd_normalized = public.worker_account__internal_normalize_cccd(
                 e.worker_details->'national_id'->>'value'
               )
             )
           )
          left join public.direct_entry_app_users u
            on u.app_user_id = wa.app_user_id
         where e.deleted_at is null
           and e.voided_at is null
           and pg_catalog.lower(e.employee_code) = v_ident_lower
         order by (wa.account_state = 'ACTIVE') desc,
                  e.created_at desc,
                  wa.created_at asc
         limit 1;
        v_matched := found;
      end if;
    end if;
  end if;

  if not v_matched or v_account_state = 'PROVISIONING' or v_app_user_id is null then
    return pg_catalog.jsonb_build_object('found', false);
  end if;

  return pg_catalog.jsonb_build_object(
    'found', true,
    'internal_login_code', v_internal_login_code,
    'auth_email', v_internal_login_code || pg_catalog.chr(64) || 'hrpartner.vn',
    'account_state', v_account_state,
    'enabled', coalesce(v_user_enabled, false)
  );
end;
$function$;

revoke all on function public.worker_account_resolve_login_identifier(text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_account_resolve_login_identifier(text)
  to service_role;

-- 4.3 worker_account_verify_session: return origin, phone, username, referral_code, nullable cccd_*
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
  v_user_revoked_before timestamptz;
  v_wa public.worker_accounts%rowtype;
  v_session_created_at timestamptz;
  v_session_not_after timestamptz;
  v_effective_cutoff timestamptz;
begin
  if p_auth_subject is null or p_session_id is null then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'reason', 'UNAUTHENTICATED'
    );
  end if;

  select u.app_user_id, u.enabled, u.session_revoked_before
    into v_app_user_id, v_user_enabled, v_user_revoked_before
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

  v_effective_cutoff := greatest(
    coalesce(v_wa.session_revoked_before, '-infinity'::timestamptz),
    coalesce(v_user_revoked_before, '-infinity'::timestamptz)
  );

  if v_session_created_at is null
     or (v_session_not_after is not null and v_session_not_after <= pg_catalog.clock_timestamp())
     or v_session_created_at < v_effective_cutoff then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'reason', 'UNAUTHENTICATED'
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'is_worker', true,
    'worker_account_id', v_wa.worker_account_id,
    'session_created_at', v_session_created_at,
    'account_origin', v_wa.account_origin,
    'registration_phone', v_wa.registration_phone,
    'login_username', v_wa.login_username,
    'referral_code', v_wa.referral_code,
    'cccd_masked', case
      when v_wa.cccd_normalized is null then null
      else public.worker_account__internal_mask_cccd(v_wa.cccd_normalized)
    end,
    'cccd_last4', v_wa.cccd_last4
  );
end;
$function$;

revoke all on function public.worker_account_verify_session(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_account_verify_session(uuid, uuid)
  to service_role;

-- 4.4 worker_portal_get_profile: null-safe CCCD + origin/phone/username/referral_code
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
  v_wp public.worker_profiles%rowtype;
  v_has_wp boolean := false;
  v_verified_count integer := 0;
begin
  v_wa := public.worker_account__internal_assert_worker_session(p_auth_subject, p_app_user_id);

  if v_wa.worker_id is not null then
    select wp.*
      into v_wp
      from public.worker_profiles wp
     where wp.worker_id = v_wa.worker_id;
    v_has_wp := found;
  end if;

  select count(*)::integer
    into v_verified_count
    from public.worker_account_entry_links l
    join public.direct_entries e on e.entry_id = l.entry_id
    join public.direct_entry_submissions s on s.submission_id = e.submission_id
   where l.worker_account_id = v_wa.worker_account_id
     and l.link_state = 'VERIFIED'
     and s.state = 'SUBMITTED'
     and e.deleted_at is null
     and e.voided_at is null
     and (v_wa.worker_id is null or e.worker_id = v_wa.worker_id);

  return pg_catalog.jsonb_build_object(
    'worker_account_id', v_wa.worker_account_id,
    'worker_id', case when v_has_wp then v_wp.worker_id else v_wa.worker_id end,
    'worker_code', case when v_has_wp then v_wp.worker_code else null end,
    'app_user_id', v_wa.app_user_id,
    'display_name', coalesce(
      case when v_has_wp then nullif(pg_catalog.btrim(v_wp.display_name), '') else null end,
      v_wa.display_name
    ),
    'account_origin', v_wa.account_origin,
    'registration_phone', v_wa.registration_phone,
    'login_username', v_wa.login_username,
    'referral_code', v_wa.referral_code,
    'cccd_masked', case
      when v_wa.cccd_normalized is null then null
      else public.worker_account__internal_mask_cccd(v_wa.cccd_normalized)
    end,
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

-- 4.5 worker_portal_get_referrals_v1: project origin/phone/username/nullable cccd_*
create or replace function public.worker_portal_get_referrals_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_limit integer default 30,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_wa public.worker_accounts%rowtype;
  v_limit integer := coalesce(p_limit, 30);
  v_offset integer := coalesce(p_offset, 0);
  v_counts jsonb;
  v_total integer := 0;
  v_items jsonb := '[]'::jsonb;
  v_active_jobs jsonb := '[]'::jsonb;
  v_cccd_masked text := null;
begin
  v_wa := public.worker_account__internal_assert_worker_session(p_auth_subject, p_app_user_id);

  if v_limit < 0 or v_limit > 100 or v_offset < 0 or (v_limit = 0 and v_offset <> 0) then
    raise exception 'WORKER_REFERRAL_INVALID_INPUT' using errcode = '22023';
  end if;

  if v_wa.cccd_normalized is not null then
    v_cccd_masked := public.worker_account__internal_mask_cccd(v_wa.cccd_normalized);
  end if;

  if v_limit = 0 then
    return pg_catalog.jsonb_build_object(
      'worker_account_id', v_wa.worker_account_id,
      'referral_code', v_wa.referral_code,
      'account_origin', v_wa.account_origin,
      'registration_phone', v_wa.registration_phone,
      'login_username', v_wa.login_username,
      'cccd_masked', v_cccd_masked,
      'cccd_last4', v_wa.cccd_last4,
      'counts', pg_catalog.jsonb_build_object(
        'total', 0,
        'submitted', 0,
        'contacting', 0,
        'hired', 0,
        'not_eligible', 0
      ),
      'total', 0,
      'limit', 0,
      'offset', 0,
      'items', '[]'::jsonb,
      'active_jobs', '[]'::jsonb
    );
  end if;

  with my_refs as (
    select
      r.referral_id,
      r.source_mode,
      r.candidate_name,
      r.candidate_phone_masked,
      r.brief_id,
      case
        when b.brief_id is null then null
        else b.customer_name || ' — ' || ip.display_name
      end as job_title,
      r.project_id,
      prj.display_name as project_name,
      public.worker_portal__internal_derive_referral_progress(r.crm_care_cycle_id) as progress_status,
      r.note,
      r.created_at,
      r.updated_at
    from public.worker_job_referrals r
    left join public.recruitment_project_briefs b
      on b.brief_id = r.brief_id
    left join public.industrial_parks ip
      on ip.industrial_park_id = b.industrial_park_id
    left join public.direct_entry_projects prj
      on prj.project_id = r.project_id
    where r.referred_by_worker_account_id = v_wa.worker_account_id
  )
  select
    count(*)::integer,
    pg_catalog.jsonb_build_object(
      'total', count(*)::integer,
      'submitted', count(*) filter (where progress_status = 'SUBMITTED')::integer,
      'contacting', count(*) filter (where progress_status = 'CONTACTING')::integer,
      'hired', count(*) filter (where progress_status = 'HIRED')::integer,
      'not_eligible', count(*) filter (where progress_status = 'NOT_ELIGIBLE')::integer
    )
    into v_total, v_counts
    from my_refs;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'referral_id', t.referral_id,
        'source_mode', t.source_mode,
        'candidate_name', t.candidate_name,
        'candidate_phone_masked', t.candidate_phone_masked,
        'brief_id', t.brief_id,
        'job_title', t.job_title,
        'project_id', t.project_id,
        'project_name', t.project_name,
        'progress_status', t.progress_status,
        'note', t.note,
        'created_at', public.project_hub__internal_iso_utc(t.created_at),
        'updated_at', public.project_hub__internal_iso_utc(t.updated_at)
      )
      order by t.created_at desc, t.referral_id desc
    ),
    '[]'::jsonb
  )
    into v_items
    from (
      select
        r.referral_id,
        r.source_mode,
        r.candidate_name,
        r.candidate_phone_masked,
        r.brief_id,
        case
          when b.brief_id is null then null
          else b.customer_name || ' — ' || ip.display_name
        end as job_title,
        r.project_id,
        prj.display_name as project_name,
        public.worker_portal__internal_derive_referral_progress(r.crm_care_cycle_id) as progress_status,
        r.note,
        r.created_at,
        r.updated_at
      from public.worker_job_referrals r
      left join public.recruitment_project_briefs b
        on b.brief_id = r.brief_id
      left join public.industrial_parks ip
        on ip.industrial_park_id = b.industrial_park_id
      left join public.direct_entry_projects prj
        on prj.project_id = r.project_id
      where r.referred_by_worker_account_id = v_wa.worker_account_id
      order by r.created_at desc, r.referral_id desc
      limit v_limit offset v_offset
    ) t;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'brief_id', aj.brief_id,
        'public_slug', aj.public_slug,
        'job_title', aj.job_title,
        'project_id', aj.project_id,
        'project_name', aj.project_name
      )
      order by aj.updated_at desc, aj.brief_id asc
    ),
    '[]'::jsonb
  )
    into v_active_jobs
    from (
      select
        b.brief_id,
        sa.alias_slug as public_slug,
        b.customer_name || ' — ' || ip.display_name as job_title,
        b.project_id,
        coalesce(prj.display_name, b.customer_name) as project_name,
        b.updated_at
      from public.recruitment_project_briefs b
      join public.recruitment_project_brief_slug_aliases sa
        on sa.brief_id = b.brief_id
       and sa.is_canonical = true
      join public.industrial_parks ip
        on ip.industrial_park_id = b.industrial_park_id
      join public.direct_entry_projects prj
        on prj.project_id = b.project_id
      where b.status = 'PUBLISHED'
      order by b.updated_at desc, b.brief_id asc
      limit 100
    ) aj;

  return pg_catalog.jsonb_build_object(
    'worker_account_id', v_wa.worker_account_id,
    'referral_code', v_wa.referral_code,
    'account_origin', v_wa.account_origin,
    'registration_phone', v_wa.registration_phone,
    'login_username', v_wa.login_username,
    'cccd_masked', v_cccd_masked,
    'cccd_last4', v_wa.cccd_last4,
    'counts', v_counts,
    'total', v_total,
    'limit', v_limit,
    'offset', v_offset,
    'items', v_items,
    'active_jobs', v_active_jobs
  );
end;
$function$;

revoke all on function public.worker_portal_get_referrals_v1(uuid, uuid, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_get_referrals_v1(uuid, uuid, integer, integer)
  to service_role;

-- 4.6 worker_portal_bi_list_referrals_v1: project referrer origin/phone/username/nullable cccd_* & search phone/username
create or replace function public.worker_portal_bi_list_referrals_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_status text default null::text,
  p_source_mode text default null::text,
  p_project_id text default null::text,
  p_search text default null::text,
  p_limit integer default 30,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_can_view_referrals boolean;
  v_status text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_status, ''))), '');
  v_source_mode text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_source_mode, ''))), '');
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_search text := nullif(pg_catalog.btrim(coalesce(p_search, '')), '');
  v_limit integer := coalesce(p_limit, 30);
  v_offset integer := coalesce(p_offset, 0);
  v_counts jsonb;
  v_total integer := 0;
  v_items jsonb := '[]'::jsonb;
begin
  v_access := public.worker_portal__internal_resolve_bi_actor_access(p_auth_subject, p_app_user_id);
  v_can_view_referrals := coalesce((v_access->>'can_view_referrals')::boolean, false);

  if not v_can_view_referrals then
    raise exception 'WORKER_REFERRAL_FORBIDDEN' using errcode = '42501';
  end if;

  if v_status is not null and v_status not in ('SUBMITTED', 'CONTACTING', 'HIRED', 'NOT_ELIGIBLE') then
    raise exception 'WORKER_REFERRAL_INVALID_INPUT' using errcode = '22023';
  end if;
  if v_source_mode is not null and v_source_mode not in ('DIRECT_FORM', 'REFERRAL_LINK') then
    raise exception 'WORKER_REFERRAL_INVALID_INPUT' using errcode = '22023';
  end if;
  if v_limit < 1 or v_limit > 100 or v_offset < 0 then
    raise exception 'WORKER_REFERRAL_INVALID_INPUT' using errcode = '22023';
  end if;

  with all_refs as (
    select
      r.referral_id,
      public.worker_portal__internal_derive_referral_progress(r.crm_care_cycle_id) as progress_status
    from public.worker_job_referrals r
    join public.worker_accounts wa
      on wa.worker_account_id = r.referred_by_worker_account_id
  )
  select pg_catalog.jsonb_build_object(
    'total', count(*)::integer,
    'submitted', count(*) filter (where progress_status = 'SUBMITTED')::integer,
    'contacting', count(*) filter (where progress_status = 'CONTACTING')::integer,
    'hired', count(*) filter (where progress_status = 'HIRED')::integer,
    'not_eligible', count(*) filter (where progress_status = 'NOT_ELIGIBLE')::integer
  )
    into v_counts
    from all_refs;

  with filtered as (
    select
      r.referral_id,
      r.crm_contact_id,
      r.crm_care_cycle_id,
      r.application_id,
      r.referred_by_worker_account_id,
      r.referred_by_worker_id,
      wa.display_name as referred_by_worker_name,
      wp.worker_code as referred_by_worker_code,
      wa.account_origin as referred_by_account_origin,
      wa.registration_phone as referred_by_registration_phone,
      wa.login_username as referred_by_login_username,
      case
        when wa.cccd_normalized is null then null
        else public.worker_account__internal_mask_cccd(wa.cccd_normalized)
      end as referred_by_cccd_masked,
      wa.cccd_last4 as referred_by_cccd_last4,
      r.referral_code_used,
      r.candidate_name,
      r.candidate_phone_masked,
      r.source_mode,
      r.brief_id,
      r.project_id,
      prj.display_name as project_name,
      case
        when b.brief_id is null then null
        else b.customer_name || ' — ' || ip.display_name
      end as job_title,
      public.worker_portal__internal_derive_referral_progress(r.crm_care_cycle_id) as progress_status,
      r.note,
      r.created_at,
      r.updated_at
    from public.worker_job_referrals r
    join public.worker_accounts wa
      on wa.worker_account_id = r.referred_by_worker_account_id
    left join public.worker_profiles wp
      on wp.worker_id = r.referred_by_worker_id
    left join public.recruitment_project_briefs b
      on b.brief_id = r.brief_id
    left join public.industrial_parks ip
      on ip.industrial_park_id = b.industrial_park_id
    left join public.direct_entry_projects prj
      on prj.project_id = r.project_id
   where (v_source_mode is null or r.source_mode = v_source_mode)
     and (v_project_id is null or r.project_id = v_project_id)
     and (v_status is null or public.worker_portal__internal_derive_referral_progress(r.crm_care_cycle_id) = v_status)
     and (
       v_search is null
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(r.candidate_name), public.worker_identity_fold_vietnamese(v_search)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(r.candidate_phone_masked), public.worker_identity_fold_vietnamese(v_search)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(r.referral_code_used), public.worker_identity_fold_vietnamese(v_search)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(wa.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(wp.worker_code, '')), public.worker_identity_fold_vietnamese(v_search)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(wa.registration_phone, '')), public.worker_identity_fold_vietnamese(v_search)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(wa.login_username, '')), public.worker_identity_fold_vietnamese(v_search)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(prj.display_name, '')), public.worker_identity_fold_vietnamese(v_search)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(b.customer_name, '')), public.worker_identity_fold_vietnamese(v_search)) > 0
     )
  )
  select
    (select count(*)::integer from filtered),
    coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'referral_id', t.referral_id,
            'crm_contact_id', t.crm_contact_id,
            'crm_care_cycle_id', t.crm_care_cycle_id,
            'application_id', t.application_id,
            'referred_by_worker_account_id', t.referred_by_worker_account_id,
            'referred_by_worker_id', t.referred_by_worker_id,
            'referred_by_worker_name', t.referred_by_worker_name,
            'referred_by_worker_code', t.referred_by_worker_code,
            'referred_by_account_origin', t.referred_by_account_origin,
            'referred_by_registration_phone', t.referred_by_registration_phone,
            'referred_by_login_username', t.referred_by_login_username,
            'referred_by_cccd_masked', t.referred_by_cccd_masked,
            'referred_by_cccd_last4', t.referred_by_cccd_last4,
            'referral_code_used', t.referral_code_used,
            'candidate_name', t.candidate_name,
            'candidate_phone_masked', t.candidate_phone_masked,
            'source_mode', t.source_mode,
            'brief_id', t.brief_id,
            'project_id', t.project_id,
            'project_name', t.project_name,
            'job_title', t.job_title,
            'progress_status', t.progress_status,
            'note', t.note,
            'created_at', public.project_hub__internal_iso_utc(t.created_at),
            'updated_at', public.project_hub__internal_iso_utc(t.updated_at)
          )
          order by t.created_at desc, t.referral_id desc
        )
        from (
          select *
            from filtered
           order by created_at desc, referral_id desc
           limit v_limit offset v_offset
        ) t
      ),
      '[]'::jsonb
    )
    into v_total, v_items;

  return pg_catalog.jsonb_build_object(
    'total', v_total,
    'limit', v_limit,
    'offset', v_offset,
    'counts', v_counts,
    'items', v_items
  );
end;
$function$;

revoke all on function public.worker_portal_bi_list_referrals_v1(uuid, uuid, text, text, text, text, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_bi_list_referrals_v1(uuid, uuid, text, text, text, text, integer, integer)
  to service_role;

-- 4.7 worker_account_get_profile_status: project origin/phone/referral_code/nullable cccd_* on existing_account
create or replace function public.worker_account_get_profile_status(
  p_auth_subject uuid,
  p_actor_app_user_id uuid,
  p_worker_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_worker_id uuid;
  v_wp public.worker_profiles%rowtype;
  v_can_provision boolean := false;
  v_can_manage_username boolean := false;
  v_can_read boolean := false;
  v_cccd text := null;
  v_cccd_masked text := null;
  v_cccd_last4 text := null;
  v_reasons text[];
  v_wa public.worker_accounts%rowtype;
  v_wa_found boolean := false;
  v_verified_episode_count integer := 0;
  v_total_episode_count integer := 0;
  v_ui_state text;
  v_existing_account jsonb := null;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_actor_app_user_id);

  if p_worker_id is null then
    raise exception 'WORKER_PROFILE_ID_REQUIRED' using errcode = '22023';
  end if;

  begin
    perform public.direct_entry_assert_actor_external_account_provisioner(
      p_auth_subject, p_actor_app_user_id
    );
    v_can_provision := true;
  exception when insufficient_privilege then
    v_can_provision := false;
  end;

  v_can_manage_username := public.direct_entry__internal_is_admin_or_bod(p_actor_app_user_id);
  if not v_can_manage_username then
    begin
      perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_actor_app_user_id);
      v_can_manage_username := true;
    exception when insufficient_privilege then
      v_can_manage_username := false;
    end;
  end if;

  v_worker_id := public.worker_identity__internal_resolve_canonical_worker_id(p_worker_id);
  if v_worker_id is null then
    raise exception 'WORKER_PROFILE_NOT_FOUND' using errcode = 'P0002';
  end if;

  select wp.*
    into v_wp
    from public.worker_profiles wp
   where wp.worker_id = v_worker_id
     and wp.merged_into_worker_id is null;

  if not found then
    raise exception 'WORKER_PROFILE_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_can_read := public.worker_identity__internal_can_view_profile(
    p_auth_subject, p_actor_app_user_id, v_worker_id
  );

  if not v_can_provision and not v_can_read then
    raise exception 'WORKER_IDENTITY_ACCESS_DENIED' using errcode = '42501';
  end if;

  if v_wp.national_id_kind = 'CCCD_12' and v_wp.national_id_normalized is not null then
    v_cccd := public.worker_account__internal_normalize_cccd(v_wp.national_id_normalized);
  end if;

  if v_cccd is not null then
    v_cccd_masked := public.worker_account__internal_mask_cccd(v_cccd);
    v_cccd_last4 := pg_catalog.right(v_cccd, 4);
  end if;

  v_reasons := public.worker_account__internal_profile_provision_reasons(v_worker_id);

  select wa.*
    into v_wa
    from public.worker_accounts wa
   where wa.worker_id = v_worker_id
   limit 1;
  v_wa_found := found;

  select count(*)::integer
    into v_total_episode_count
    from public.direct_entries e
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
   where e.worker_id = v_worker_id
     and s.state = 'SUBMITTED'
     and e.deleted_at is null
     and e.voided_at is null;

  if v_wa_found then
    select count(*)::integer
      into v_verified_episode_count
      from public.worker_account_entry_links l
      join public.direct_entries e
        on e.entry_id = l.entry_id
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
     where l.worker_account_id = v_wa.worker_account_id
       and l.link_state = 'VERIFIED'
       and e.worker_id = v_worker_id
       and s.state = 'SUBMITTED'
       and e.deleted_at is null
       and e.voided_at is null;

    v_existing_account := pg_catalog.jsonb_build_object(
      'worker_account_id', v_wa.worker_account_id,
      'worker_id', v_wa.worker_id,
      'app_user_id', v_wa.app_user_id,
      'display_name', v_wa.display_name,
      'account_origin', v_wa.account_origin,
      'registration_phone', v_wa.registration_phone,
      'login_username', v_wa.login_username,
      'referral_code', v_wa.referral_code,
      'cccd_masked', case
        when v_wa.cccd_normalized is null then null
        else public.worker_account__internal_mask_cccd(v_wa.cccd_normalized)
      end,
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

  if coalesce(pg_catalog.array_length(v_reasons, 1), 0) > 0 then
    v_ui_state := 'NEEDS_RECONCILIATION';
  elsif v_wa_found then
    v_ui_state := 'ALREADY_CREATED';
  else
    v_ui_state := 'NOT_CREATED';
  end if;

  return pg_catalog.jsonb_build_object(
    'worker_id', v_wp.worker_id,
    'worker_code', v_wp.worker_code,
    'profile_version', v_wp.version,
    'identity_status', v_wp.identity_status,
    'display_name', v_wp.display_name,
    'cccd_masked', v_cccd_masked,
    'cccd_last4', v_cccd_last4,
    'cccd_valid', (v_cccd is not null),
    'ui_state', v_ui_state,
    'can_provision', v_can_provision,
    'can_manage_username', v_can_manage_username,
    'account_linked', (v_wa_found and v_wa.account_state in ('ACTIVE', 'LOCKED')),
    'reconciliation_reasons', pg_catalog.to_jsonb(coalesce(v_reasons, array[]::text[])),
    'eligible_episode_count', coalesce(v_total_episode_count, 0),
    'verified_episode_count', coalesce(v_verified_episode_count, 0),
    'existing_account', v_existing_account
  );
end;
$function$;

revoke all on function public.worker_account_get_profile_status(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_account_get_profile_status(uuid, uuid, uuid)
  to service_role;

-- 4.8 worker_account_get_entry_status: project origin/phone/referral_code/nullable cccd_* on existing_account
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
  v_worker_id uuid := null;
  v_wp public.worker_profiles%rowtype;
  v_has_wp boolean := false;
  v_can_provision boolean := false;
  v_can_manage_username boolean := false;
  v_can_read boolean := false;
  v_scope text := null;
  v_cccd text := null;
  v_cccd_masked text := null;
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

  v_can_manage_username := public.direct_entry__internal_is_admin_or_bod(p_actor_app_user_id);
  if not v_can_manage_username then
    begin
      perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_actor_app_user_id);
      v_can_manage_username := true;
    exception when insufficient_privilege then
      v_can_manage_username := false;
    end;
  end if;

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

  if v_entry.worker_id is not null then
    v_worker_id := public.worker_identity__internal_resolve_canonical_worker_id(v_entry.worker_id);
    if v_worker_id is not null then
      select wp.*
        into v_wp
        from public.worker_profiles wp
       where wp.worker_id = v_worker_id
         and wp.merged_into_worker_id is null;
      v_has_wp := found;
    end if;
  end if;

  if v_has_wp and v_wp.national_id_kind = 'CCCD_12' and v_wp.national_id_normalized is not null then
    v_cccd := public.worker_account__internal_normalize_cccd(v_wp.national_id_normalized);
  elsif v_entry.worker_details->'national_id'->>'state' = 'provided' then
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

  if v_has_wp then
    select wa.*
      into v_wa
      from public.worker_accounts wa
     where wa.worker_id = v_wp.worker_id;
    v_wa_found := found;
  end if;

  if not v_wa_found and v_cccd is not null then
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
       and e.voided_at is null
       and (v_wa.worker_id is null or e.worker_id = v_wa.worker_id);

    v_existing_account := pg_catalog.jsonb_build_object(
      'worker_account_id', v_wa.worker_account_id,
      'worker_id', v_wa.worker_id,
      'app_user_id', v_wa.app_user_id,
      'display_name', v_wa.display_name,
      'account_origin', v_wa.account_origin,
      'registration_phone', v_wa.registration_phone,
      'login_username', v_wa.login_username,
      'referral_code', v_wa.referral_code,
      'cccd_masked', case
        when v_wa.cccd_normalized is null then null
        else public.worker_account__internal_mask_cccd(v_wa.cccd_normalized)
      end,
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

  if coalesce(pg_catalog.array_length(v_reasons, 1), 0) > 0 then
    v_ui_state := 'NEEDS_RECONCILIATION';
  elsif v_verified_link_exists or v_wa_found then
    v_ui_state := 'ALREADY_CREATED';
  else
    v_ui_state := 'NOT_CREATED';
  end if;

  return pg_catalog.jsonb_build_object(
    'entry_id', v_entry.entry_id,
    'entry_version', v_entry.version,
    'worker_id', case when v_has_wp then v_wp.worker_id else null end,
    'worker_code', case when v_has_wp then v_wp.worker_code else null end,
    'profile_version', case when v_has_wp then v_wp.version else null end,
    'identity_status', case when v_has_wp then v_wp.identity_status else null end,
    'display_name', coalesce(
      case when v_has_wp then nullif(pg_catalog.btrim(v_wp.display_name), '') else null end,
      nullif(pg_catalog.btrim(v_entry.worker_details->>'display_name'), ''),
      v_entry.employee_code
    ),
    'project_id', v_entry.project_id,
    'employee_code', v_entry.employee_code,
    'cccd_masked', v_cccd_masked,
    'cccd_last4', v_cccd_last4,
    'cccd_valid', (v_cccd is not null),
    'ui_state', v_ui_state,
    'can_provision', v_can_provision,
    'can_manage_username', v_can_manage_username,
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

-- 4.9 worker_identity_list_workers_filtered (exact 18-arg signature preserved)
create or replace function public.worker_identity_list_workers_filtered(
  p_actor_app_user_id uuid,
  p_scope text,
  p_worker_id uuid default null::uuid,
  p_intake_confirmation_status text default null::text,
  p_project_id text default null::text,
  p_search text default null::text,
  p_page_size integer default 25,
  p_authorization_date date default null::date,
  p_recruiter_id uuid default null::uuid,
  p_employment_status text default null::text,
  p_cursor text default null::text,
  p_first_work_date_from date default null::date,
  p_first_work_date_to date default null::date,
  p_provider_type text default null::text,
  p_labor_type text default null::text,
  p_include_worker_account_state boolean default false,
  p_borrowed_id_only boolean default false,
  p_has_worker_account_only boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth_subject uuid;
  v_audience jsonb;
  v_scope text;
  v_recruiter_ids uuid[];
  v_project_ids text[];
  v_team_id uuid;
  v_is_full_admin boolean := false;
  v_can_own_submission boolean := false;
  v_can_provision boolean := false;
  v_team_leader_team_id uuid := null;
  v_page_size integer := coalesce(p_page_size, 25);
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_intake_status text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_intake_confirmation_status, ''))), '');
  v_provider_type text := nullif(pg_catalog.btrim(coalesce(p_provider_type, '')), '');
  v_labor_type text := nullif(pg_catalog.btrim(coalesce(p_labor_type, '')), '');
  v_search text := nullif(pg_catalog.btrim(coalesce(p_search, '')), '');
  v_search_digits text := null;
  v_filter_phone text := null;
  v_target_worker_id uuid := null;
  v_cursor_stamp timestamp with time zone := null;
  v_cursor_id uuid := null;
  v_scanned integer := 0;
  v_items jsonb := '[]'::jsonb;
  v_next_cursor text := null;
  v_summary jsonb := pg_catalog.jsonb_build_object('total_workers', 0, 'project_count', 0, 'recruiter_count', 0);
begin
  if p_actor_app_user_id is null then
    raise exception 'actor mapping denied' using errcode = '42501';
  end if;

  select u.auth_subject
    into v_auth_subject
    from public.direct_entry_app_users u
   where u.app_user_id = p_actor_app_user_id
     and u.enabled;

  if not found or v_auth_subject is null then
    raise exception 'actor mapping denied' using errcode = '42501';
  end if;

  v_audience := public.direct_entry_worker_directory_audience(
    v_auth_subject, p_actor_app_user_id, p_scope, v_project_id
  );
  v_scope := v_audience->>'scope';
  v_team_id := nullif(v_audience->>'team_id', '')::uuid;
  v_recruiter_ids := case
    when pg_catalog.jsonb_array_length(v_audience->'recruiter_ids') = 0 then null
    else array(select pg_catalog.jsonb_array_elements_text(v_audience->'recruiter_ids')::uuid)
  end;
  v_project_ids := case
    when pg_catalog.jsonb_array_length(v_audience->'project_ids') = 0 then null
    else array(select pg_catalog.jsonb_array_elements_text(v_audience->'project_ids'))
  end;

  if v_page_size < 1 or v_page_size > 100 then
    raise exception 'invalid page size' using errcode = '22023';
  end if;
  if v_intake_status is not null and v_intake_status not in ('PENDING', 'CONFIRMED') then
    raise exception 'invalid intake confirmation status filter' using errcode = '22023';
  end if;
  if p_employment_status is not null and p_employment_status not in ('UNCONFIRMED', 'ON', 'OFF') then
    raise exception 'invalid employment status filter' using errcode = '22023';
  end if;
  if v_provider_type is not null and v_provider_type not in ('hrp', 'hrp_direct', 'hrp_ctv', 'vendor') then
    raise exception 'invalid provider type filter' using errcode = '22023';
  end if;
  if v_labor_type is not null and v_labor_type !~ '^[A-Z][A-Z0-9_]{0,63}$' then
    raise exception 'invalid labor type filter' using errcode = '22023';
  end if;
  if p_first_work_date_from is not null
     and p_first_work_date_to is not null
     and p_first_work_date_from > p_first_work_date_to then
    raise exception 'invalid first work date range' using errcode = '22023';
  end if;
  if p_cursor is not null then
    if p_cursor !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}Z\|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'invalid cursor' using errcode = '22023';
    end if;
    v_cursor_stamp := pg_catalog.split_part(p_cursor, '|', 1)::timestamp with time zone;
    v_cursor_id := pg_catalog.split_part(p_cursor, '|', 2)::uuid;
  end if;
  if v_search is not null then
    if pg_catalog.char_length(v_search) > 100 or v_search ~ '[[:cntrl:]]' then
      raise exception 'invalid worker search' using errcode = '22023';
    end if;
    v_search_digits := nullif(pg_catalog.regexp_replace(v_search, '[^0-9]+', '', 'g'), '');
    if public.worker_identity_normalize_cccd_12(v_search) is null then
      v_filter_phone := public.crm__internal_normalize_phone(v_search);
    end if;
  end if;

  if p_worker_id is not null then
    v_target_worker_id := coalesce(
      public.worker_identity__internal_resolve_canonical_worker_id(p_worker_id),
      p_worker_id
    );
  end if;

  begin
    perform public.direct_entry_assert_actor_app_user_admin(v_auth_subject, p_actor_app_user_id);
    v_is_full_admin := true;
  exception when insufficient_privilege then
    v_is_full_admin := false;
  end;

  v_can_own_submission :=
    public.direct_entry_authz__internal_has_paired_capability(p_actor_app_user_id, 'submission_create', 'OWN', null)
    or public.direct_entry_authz__internal_has_paired_capability(p_actor_app_user_id, 'submission_create', 'ALL', null);

  if coalesce(p_include_worker_account_state, false) then
    begin
      perform public.direct_entry_assert_actor_external_account_provisioner(v_auth_subject, p_actor_app_user_id);
      v_can_provision := true;
    exception when insufficient_privilege then
      v_can_provision := false;
    end;
  end if;

  begin
    v_team_leader_team_id := public.direct_entry_assert_team_leader_current_team(
      v_auth_subject, p_actor_app_user_id, null
    );
  exception when insufficient_privilege then
    v_team_leader_team_id := null;
  end;

  with candidates as (
    select e.entry_id,
           e.submission_id,
           s.created_by_user_id as submission_created_by_user_id,
           e.created_at,
           e.version,
           e.project_id,
           e.team_id,
           e.created_by_user_id,
           e.first_work_date,
           e.employee_code,
           e.worker_details,
           e.recruiter_id,
           e.provider_type,
           e.collaborator_id,
           col.display_name as collaborator_display_name,
           e.labor_type,
           (select lt.display_name from public.direct_entry_labor_types lt
             where lt.labor_type_key = e.labor_type) as labor_type_display,
           s.state,
           pr.display_name as project_display,
           rc.display_name as recruiter_display,
           st.status as employment_status,
           pay.state as payment_state,
           pay.account_number,
           pay.bank_id,
           pay.account_holder_name,
           pay.version as payment_version,
           e.worker_id,
           wp.worker_code,
           wp.version as worker_profile_version,
           wp.national_id_kind as wp_national_id_kind,
           wp.national_id_normalized as wp_national_id_normalized,
           e.intake_confirmation_status,
           e.intake_confirmed_at,
           e.transfer_source_entry_id,
           e.assignment_kind,
           e.loan_home_entry_id,
           loan_hp.display_name as loan_home_project_name,
           e.counts_for_recruitment_kpi,
           e.loan_counts_for_recruitment_kpi,
           e.is_borrowed_id,
           e.borrowed_holder_full_name,
           e.borrowed_holder_cccd_normalized
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
      join public.direct_entry_projects pr
        on pr.project_id = e.project_id
      join public.recruiters rc
        on rc.recruiter_id = e.recruiter_id
      left join public.worker_profiles wp
        on wp.worker_id = e.worker_id
      left join public.collaborators col
        on col.collaborator_id = e.collaborator_id
      left join lateral (
        select ev.status
          from public.direct_entry_employment_status_events ev
         where ev.entry_id = e.entry_id
         order by ev.version desc
         limit 1
      ) st on true
      left join public.direct_entries loan_he
        on loan_he.entry_id = e.loan_home_entry_id
      left join public.direct_entry_projects loan_hp
        on loan_hp.project_id = loan_he.project_id
      left join public.direct_entry_payments pay
        on pay.entry_id = e.entry_id
      cross join lateral (
        select coalesce(
                 case
                   when wp.national_id_kind = 'CCCD_12'
                     then public.worker_account__internal_normalize_cccd(wp.national_id_normalized)
                   else null
                 end,
                 case
                   when e.worker_details->'national_id'->>'state' = 'provided'
                     then public.worker_account__internal_normalize_cccd(e.worker_details->'national_id'->>'value')
                   else null
                 end
               ) as resolved_cccd
      ) acc_cccd
      left join lateral (
        select wa_row.account_state
          from public.worker_accounts wa_row
         where (e.worker_id is not null and wa_row.worker_id = e.worker_id)
            or (e.worker_id is null and acc_cccd.resolved_cccd is not null and wa_row.cccd_normalized = acc_cccd.resolved_cccd)
            or (e.worker_id is not null and wa_row.worker_id is null and acc_cccd.resolved_cccd is not null and wa_row.cccd_normalized = acc_cccd.resolved_cccd)
         order by (e.worker_id is not null and wa_row.worker_id = e.worker_id) desc,
                  wa_row.created_at asc
         limit 1
      ) acc_wa on coalesce(p_has_worker_account_only, false)
     where e.deleted_at is null and e.voided_at is null
       and s.state = 'SUBMITTED'
       and (
         v_scope = 'all'
         or (v_scope = 'recruited' and e.recruiter_id = any(v_recruiter_ids))
         or (v_scope = 'managed' and e.project_id = any(v_project_ids))
         or (v_scope = 'team' and e.team_id = v_team_id)
       )
       and (v_target_worker_id is null or e.worker_id = v_target_worker_id)
       and (v_intake_status is null or e.intake_confirmation_status = v_intake_status)
       and (v_project_id is null or e.project_id = v_project_id)
       and (p_recruiter_id is null or e.recruiter_id = p_recruiter_id)
       and (p_employment_status is null or st.status = p_employment_status)
       and (p_first_work_date_from is null or e.first_work_date >= p_first_work_date_from)
       and (p_first_work_date_to is null or e.first_work_date <= p_first_work_date_to)
       and (
         v_provider_type is null
         or (v_provider_type = 'hrp' and e.provider_type = 'hrp')
         or (v_provider_type = 'hrp_direct' and e.provider_type = 'hrp' and e.collaborator_id is null)
         or (v_provider_type = 'hrp_ctv' and e.provider_type = 'hrp' and e.collaborator_id is not null)
         or (v_provider_type = 'vendor' and e.provider_type = 'vendor')
       )
       and (v_labor_type is null or e.labor_type = v_labor_type)
       and (not coalesce(p_borrowed_id_only, false) or e.is_borrowed_id = true)
       and (
         not coalesce(p_has_worker_account_only, false)
         or acc_wa.account_state in ('ACTIVE', 'LOCKED')
       )
       and (
         v_search is null
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(e.worker_details->>'display_name', '')), public.worker_identity_fold_vietnamese(v_search)) > 0
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(e.employee_code, '')), public.worker_identity_fold_vietnamese(v_search)) > 0
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(wp.worker_code, '')), public.worker_identity_fold_vietnamese(v_search)) > 0
         or (
           e.is_borrowed_id
           and e.borrowed_holder_full_name is not null
           and pg_catalog.strpos(public.worker_identity_fold_vietnamese(e.borrowed_holder_full_name), public.worker_identity_fold_vietnamese(v_search)) > 0
         )
         or (
           v_search_digits is not null
           and pg_catalog.length(v_search_digits) >= 4
           and e.is_borrowed_id
           and e.borrowed_holder_cccd_normalized is not null
           and pg_catalog.strpos(e.borrowed_holder_cccd_normalized, v_search_digits) > 0
         )
         or (
           e.worker_id is not null
           and exists (
             select 1
               from public.worker_code_aliases wca
              where wca.worker_id = e.worker_id
                and wca.is_active
                and pg_catalog.strpos(public.worker_identity_fold_vietnamese(wca.alias_code), public.worker_identity_fold_vietnamese(v_search)) > 0
           )
         )
         or (
           v_filter_phone is not null
           and (
             public.crm__internal_normalize_phone(
               case
                 when e.worker_details->'phone'->>'state' = 'provided'
                   then e.worker_details->'phone'->>'value'
                 else null
               end
             ) = v_filter_phone
             or (
               e.worker_id is not null
               and public.crm__internal_normalize_phone(wp.phone) = v_filter_phone
             )
           )
         )
       )
  ),
  summary as (
    select count(*)::bigint as total_workers,
           count(distinct project_id)::bigint as project_count,
           count(distinct recruiter_id)::bigint as recruiter_count
      from candidates
  ),
  page as (
    select c.*,
           pg_catalog.to_char(c.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
             || '|' || c.entry_id::text as cursor
      from candidates c
     where v_cursor_stamp is null
        or (c.created_at, c.entry_id) < (v_cursor_stamp, v_cursor_id)
     order by c.created_at desc, c.entry_id desc
     limit v_page_size + 1
  ),
  trimmed as (
    select * from page order by created_at desc, entry_id desc limit v_page_size
  )
  select
    (select count(*)::int from page),
    (
      select coalesce(pg_catalog.jsonb_agg(
               (
                 pg_catalog.jsonb_build_object(
                   'entry_id', t.entry_id,
                   'submission_id', t.submission_id,
                   'entry_version', t.version,
                   'submission_state', t.state,
                   'employee_code', t.employee_code,
                   'display_name', t.worker_details->>'display_name',
                   'project_id', t.project_id,
                   'project_display', t.project_display,
                   'first_work_date', pg_catalog.to_char(t.first_work_date, 'YYYY-MM-DD'),
                   'labor_type', t.labor_type,
                   'labor_type_display', t.labor_type_display,
                   'employment_status', t.employment_status,
                   'recruiter_id', t.recruiter_id,
                   'recruiter_display', t.recruiter_display,
                   'provider_type', t.provider_type,
                   'collaborator_id', t.collaborator_id,
                   'collaborator_display_name', t.collaborator_display_name,
                   'worker_id', t.worker_id,
                   'worker_code', t.worker_code,
                   'intake_confirmation_status', t.intake_confirmation_status,
                   'intake_confirmed_at', case
                     when t.intake_confirmed_at is not null
                       then pg_catalog.to_char(t.intake_confirmed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
                     else null
                   end,
                   'transfer_source_entry_id', t.transfer_source_entry_id,
                   'assignment_kind', t.assignment_kind,
                   'loan_home_entry_id', t.loan_home_entry_id,
                   'loan_home_project_name', t.loan_home_project_name,
                   'counts_for_recruitment_kpi', t.counts_for_recruitment_kpi,
                   'loan_counts_for_recruitment_kpi', t.loan_counts_for_recruitment_kpi,
                   'active_loan_out_project_name', home_loan.active_loan_out_project_name,
                   'pending_loan_target_entry_id', home_loan.pending_loan_target_entry_id,
                   'pending_loan_target_project_name', home_loan.pending_loan_target_project_name,
                   'is_borrowed_id', t.is_borrowed_id,
                   'borrowed_holder_full_name', t.borrowed_holder_full_name,
                   'borrowed_holder_cccd_masked', public.direct_entry__internal_mask_borrowed_cccd(t.borrowed_holder_cccd_normalized),
                   'can_self_withdraw', false,
                   'can_admin_delete_episode', (v_is_full_admin or public.direct_entry__internal_is_admin_or_bod(p_actor_app_user_id)),
                   'can_cancel_pending_intake', (
                     t.intake_confirmation_status = 'PENDING'
                     and (
                       v_is_full_admin
                       or (
                         v_can_own_submission
                         and (
                           t.created_by_user_id = p_actor_app_user_id
                           or t.submission_created_by_user_id = p_actor_app_user_id
                         )
                       )
                     )
                   ),
                   'sibling_pending_intake_count', case
                     when t.intake_confirmation_status = 'PENDING'
                       and (
                         v_is_full_admin
                         or (
                           v_can_own_submission
                           and (
                             t.created_by_user_id = p_actor_app_user_id
                             or t.submission_created_by_user_id = p_actor_app_user_id
                           )
                         )
                       )
                       then coalesce(sib_pend.sibling_pending_count, 0)
                     else 0
                   end,
                   'payment', case
                     when t.payment_state is not null then pg_catalog.jsonb_build_object(
                       'state', t.payment_state,
                       'account_number', t.account_number,
                       'bank_id', t.bank_id,
                       'account_holder_name', t.account_holder_name,
                       'version', t.payment_version
                     )
                     else null
                   end,
                   'pending_request', case when pr.request_id is null then null else pg_catalog.jsonb_build_object(
                     'request_id', pr.request_id,
                     'state', 'PENDING',
                     'version', pr.version
                   ) end,
                   'last_decision', case when ld.state is null then null else pg_catalog.jsonb_build_object(
                     'state', ld.state,
                     'decided_at', pg_catalog.to_char(ld.decided_at at time zone 'UTC', 'YYYY-MM-DD')
                       || 'T' || pg_catalog.to_char(ld.decided_at at time zone 'UTC', 'HH24:MI:SS.US')
                       || 'Z'
                   ) end,
                   'is_project_manager', sw_ctx.is_pm,
                   'allowed_actions', pg_catalog.jsonb_build_object(
                     'view', true,
                     'view_pii', true,
                     'view_payment', true,
                     'direct_edit', public.direct_entry_resolve_direct_edit_authority(
                       v_auth_subject, p_actor_app_user_id, t.created_by_user_id, t.team_id,
                       t.project_id, v_is_full_admin, v_team_leader_team_id
                     ) is not null,
                     'propose_change', sw_ctx.is_pm,
                     'propose_change_code', case
                       when sw_ctx.is_pm then null
                       else 'NOT_PROJECT_MANAGER'
                     end
                   )
                 ) || case
                   when coalesce(p_include_worker_account_state, false) then pg_catalog.jsonb_build_object(
                     'worker_profile_version', t.worker_profile_version,
                     'worker_account_linked', l.is_linked,
                     'can_reset_worker_password', (v_is_full_admin and l.is_linked),
                     'cccd_locked', l.is_linked,
                     'worker_account_id', wa.worker_account_id,
                     'worker_account_origin', wa.account_origin,
                     'worker_registration_phone', wa.registration_phone,
                     'worker_login_username', wa.login_username,
                     'worker_account_has_cccd', case
                       when wa.worker_account_id is null then null
                       else (wa.cccd_normalized is not null)
                     end
                   ) || case
                     when v_can_provision then pg_catalog.jsonb_build_object(
                       'worker_account_state', case
                         when wa.account_state in ('ACTIVE', 'LOCKED') then 'EXISTS'
                         when c.resolved_cccd is null then 'MISSING_CCCD'
                         else 'AVAILABLE'
                       end
                     )
                     else '{}'::jsonb
                   end
                   else '{}'::jsonb
                 end
               )
               order by t.created_at desc, t.entry_id desc
             ), '[]'::jsonb)
        from trimmed t
        cross join lateral (
          select coalesce(public.direct_entry_actor_is_assigned_project_manager(p_actor_app_user_id, t.project_id), false) as is_pm
        ) sw_ctx
        left join lateral public.worker_identity__internal_home_entry_loan_state(t.entry_id) home_loan on true
        left join lateral (
          select count(*)::integer as sibling_pending_count
            from public.direct_entries sib
           where sib.submission_id = t.submission_id
             and sib.entry_id <> t.entry_id
             and sib.deleted_at is null
             and sib.voided_at is null
             and sib.intake_confirmation_status = 'PENDING'
        ) sib_pend on (t.intake_confirmation_status = 'PENDING')
        cross join lateral (
          select coalesce(
                   case
                     when t.wp_national_id_kind = 'CCCD_12'
                       then public.worker_account__internal_normalize_cccd(t.wp_national_id_normalized)
                     else null
                   end,
                   case
                     when t.worker_details->'national_id'->>'state' = 'provided'
                       then public.worker_account__internal_normalize_cccd(t.worker_details->'national_id'->>'value')
                     else null
                   end
                 ) as resolved_cccd
        ) c
        left join lateral (
          select wa_row.*
            from public.worker_accounts wa_row
           where (t.worker_id is not null and wa_row.worker_id = t.worker_id)
              or (t.worker_id is null and c.resolved_cccd is not null and wa_row.cccd_normalized = c.resolved_cccd)
              or (t.worker_id is not null and wa_row.worker_id is null and c.resolved_cccd is not null and wa_row.cccd_normalized = c.resolved_cccd)
           order by (t.worker_id is not null and wa_row.worker_id = t.worker_id) desc,
                    wa_row.created_at asc
           limit 1
        ) wa on true
        cross join lateral (
          select (
            public.worker_account__internal_entry_cccd_locked(t.entry_id)
            or (
              t.worker_id is not null
              and wa.worker_account_id is not null
              and wa.worker_id = t.worker_id
              and wa.account_state in ('ACTIVE', 'LOCKED')
              and not exists (
                select 1
                  from public.worker_account_entry_links el
                 where el.worker_account_id = wa.worker_account_id
              )
            )
          ) as is_linked
        ) l
        left join lateral (
          select r.request_id, r.version
            from public.direct_entry_change_requests r
            join public.direct_entry_change_request_items i
              on i.request_id = r.request_id
           where i.entry_id = t.entry_id
             and r.state = 'PENDING'
           order by r.created_at desc, r.request_id desc
           limit 1
        ) pr on true
        left join lateral (
          select r.state, r.decided_at
            from public.direct_entry_change_requests r
            join public.direct_entry_change_request_items i
              on i.request_id = r.request_id
           where i.entry_id = t.entry_id
             and r.state in ('APPROVED', 'REJECTED')
           order by r.decided_at desc nulls last, r.request_id desc
           limit 1
        ) ld on true
    ),
    (
      select t.cursor from trimmed t
       order by t.created_at asc, t.entry_id asc
       limit 1
    ),
    (
      select pg_catalog.jsonb_build_object(
        'total_workers', s.total_workers,
        'project_count', s.project_count,
        'recruiter_count', s.recruiter_count
      ) from summary s
    )
  into v_scanned, v_items, v_next_cursor, v_summary;

  return pg_catalog.jsonb_build_object(
    'items', v_items,
    'scope', v_scope,
    'page_size', v_page_size,
    'has_more', v_scanned > v_page_size,
    'next_cursor', case when v_scanned > v_page_size then v_next_cursor else null end,
    'summary', v_summary,
    'authorization_date', coalesce(p_authorization_date, public.direct_entry_authorization_date())
  );
end;
$function$;

revoke all on function public.worker_identity_list_workers_filtered(
  uuid, text, uuid, text, text, text, integer, date, uuid, text, text, date, date, text, text, boolean, boolean, boolean
) from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_list_workers_filtered(
  uuid, text, uuid, text, text, text, integer, date, uuid, text, text, date, date, text, text, boolean, boolean, boolean
) to service_role;

-- 4.10 worker_account_correct_cccd_admin: allow Admin/BoD & backfill NULL -> 12 digits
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
  v_peek_worker_id uuid := null;
  v_old_masked text;
  v_new_masked text;
  v_reason_id uuid;
  v_preserved_count integer := 0;
  v_entry_rec record;
  v_entry_before jsonb;
  v_entry_after jsonb;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_prior jsonb;
  v_result jsonb;
  v_wp public.worker_profiles%rowtype;
  v_profile_id uuid := null;
  v_wp_before jsonb;
  v_inspect jsonb;
  v_sib record;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_actor_app_user_id);
  if not public.direct_entry__internal_is_admin_or_bod(p_actor_app_user_id) then
    perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_actor_app_user_id);
  end if;

  if p_worker_account_id is null then
    raise exception 'WORKER_ACCOUNT_REQUIRED' using errcode = '22023';
  end if;
  if v_new_cccd is null or v_new_cccd = '000000000000' then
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

  select wa.cccd_normalized, wa.worker_id
    into v_old_cccd, v_peek_worker_id
    from public.worker_accounts wa
   where wa.worker_account_id = p_worker_account_id;

  if not found then
    raise exception 'WORKER_ACCOUNT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_peek_worker_id is not null then
    v_peek_worker_id := public.worker_identity__internal_resolve_canonical_worker_id(v_peek_worker_id);
    if v_peek_worker_id is not null then
      perform pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended('worker_identity_profile:' || v_peek_worker_id::text, 0)
      );
    end if;
  end if;

  if v_old_cccd is null then
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('worker_cccd:' || v_new_cccd, 0));
    perform public.worker_identity__internal_lock_cccds(array[v_new_cccd]);
  elsif v_old_cccd < v_new_cccd then
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('worker_cccd:' || v_old_cccd, 0));
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('worker_cccd:' || v_new_cccd, 0));
    perform public.worker_identity__internal_lock_cccd_pair(v_old_cccd, v_new_cccd);
  elsif v_new_cccd < v_old_cccd then
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('worker_cccd:' || v_new_cccd, 0));
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('worker_cccd:' || v_old_cccd, 0));
    perform public.worker_identity__internal_lock_cccd_pair(v_old_cccd, v_new_cccd);
  else
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('worker_cccd:' || v_new_cccd, 0));
    perform public.worker_identity__internal_lock_cccd_pair(v_old_cccd, v_new_cccd);
  end if;

  select wa.*
    into v_wa
    from public.worker_accounts wa
   where wa.worker_account_id = p_worker_account_id
   for update;

  if not found then
    raise exception 'WORKER_ACCOUNT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_wa.cccd_normalized is distinct from v_old_cccd then
    raise exception 'VERSION_CONFLICT' using errcode = 'PT409';
  end if;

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

  if v_wa.worker_id is not null then
    v_profile_id := public.worker_identity__internal_resolve_canonical_worker_id(v_wa.worker_id);
    if v_profile_id is not null then
      select wp.*
        into v_wp
        from public.worker_profiles wp
       where wp.worker_id = v_profile_id
         and wp.merged_into_worker_id is null
         and wp.voided_at is null
       for update;
      if not found then
        v_profile_id := null;
      end if;
    end if;
  end if;

  if v_profile_id is null and v_wa.cccd_normalized is not null then
    select wp.*
      into v_wp
      from public.worker_profiles wp
     where wp.national_id_normalized = v_wa.cccd_normalized
       and wp.national_id_kind = 'CCCD_12'
       and wp.merged_into_worker_id is null
       and wp.voided_at is null
     for update;

    if found then
      v_profile_id := v_wp.worker_id;
    end if;
  end if;

  if v_new_cccd is distinct from v_wa.cccd_normalized then
    v_inspect := public.worker_identity__internal_inspect_cccd(
      v_new_cccd,
      p_exclude_worker_id => v_profile_id,
      p_exclude_worker_account_id => v_wa.worker_account_id
    );
    if v_inspect->>'status' = 'NEEDS_RECONCILIATION' then
      raise exception 'WORKER_IDENTITY_REVIEW_REQUIRED' using errcode = 'PT409';
    elsif v_inspect->>'status' = 'EXISTING_PROFILE' then
      raise exception 'WORKER_CCCD_CONFLICT' using errcode = 'PT409';
    end if;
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
         worker_id = coalesce(worker_id, v_profile_id),
         version = version + 1
   where worker_account_id = v_wa.worker_account_id
   returning * into v_wa;

  if v_profile_id is not null and (v_wp.national_id_normalized is distinct from v_new_cccd or v_wp.national_id_kind is distinct from 'CCCD_12') then
    v_wp_before := pg_catalog.to_jsonb(v_wp);

    update public.worker_profiles
       set national_id_normalized = v_new_cccd,
           national_id_kind = 'CCCD_12',
           identity_status = case
             when identity_status = 'LEGACY_UNVERIFIED' and national_id_normalized is null
               then 'PENDING_VERIFICATION'
             else identity_status
           end,
           version = version + 1,
           updated_by_user_id = p_actor_app_user_id
     where worker_id = v_profile_id
     returning * into v_wp;

    insert into public.worker_profile_revisions (
      worker_id, version, source_flow, actor_user_id, changed_fields,
      before_snapshot, after_snapshot, reason_id, reason_note
    ) values (
      v_wp.worker_id, v_wp.version, 'ADMIN_CCCD_CORRECT', p_actor_app_user_id,
      array['national_id_normalized'],
      v_wp_before, pg_catalog.to_jsonb(v_wp), v_reason_id, v_reason
    );
  end if;

  perform 1
    from public.direct_entries e
   where e.deleted_at is null
     and e.voided_at is null
     and (
       (v_profile_id is not null and e.worker_id = v_profile_id)
       or exists (
         select 1
           from public.worker_account_entry_links l
           join public.direct_entry_submissions s
             on s.submission_id = e.submission_id
          where l.entry_id = e.entry_id
            and l.worker_account_id = v_wa.worker_account_id
            and l.link_state = 'VERIFIED'
            and s.state = 'SUBMITTED'
       )
     )
   order by e.entry_id asc
   for update;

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
      v_entry_before := public.direct_entry_entry_snapshot(v_entry_rec.entry_id);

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

      v_entry_after := public.direct_entry_entry_snapshot(v_entry_rec.entry_id);
      perform public.direct_entry_write_revision(
        v_entry_rec.entry_id,
        p_actor_app_user_id,
        v_reason_id,
        v_entry_before,
        v_entry_after,
        v_entry_rec.version
      );

      update public.direct_entry_cccd_reconciliations
         set entered_national_id = v_new_cccd,
             updated_at = pg_catalog.clock_timestamp()
       where entry_id = v_entry_rec.entry_id;
    end if;

    update public.worker_account_entry_links l
       set verified_cccd_snapshot = v_new_cccd,
           verified_entry_version = v_entry_rec.version
     where l.link_id = v_entry_rec.link_id;
  end loop;

  if v_profile_id is not null and v_new_cccd is distinct from v_old_cccd then
    for v_sib in
      select e.entry_id, e.version, e.worker_details
        from public.direct_entries e
       where e.worker_id = v_profile_id
         and e.deleted_at is null
         and e.voided_at is null
         and (
           coalesce(e.worker_details->'national_id'->>'state', 'omitted') <> 'provided'
           or public.worker_identity_normalize_cccd_12(e.worker_details->'national_id'->>'value') is distinct from v_new_cccd
         )
       order by e.entry_id asc
       for update
    loop
      v_entry_before := public.direct_entry_entry_snapshot(v_sib.entry_id);

      update public.direct_entries e
         set worker_details = pg_catalog.jsonb_set(
               e.worker_details,
               '{national_id}',
               pg_catalog.jsonb_build_object('state', 'provided', 'value', v_new_cccd),
               true
             ),
             version = e.version + 1
       where e.entry_id = v_sib.entry_id;

      v_entry_after := public.direct_entry_entry_snapshot(v_sib.entry_id);
      perform public.direct_entry_write_revision(
        v_sib.entry_id,
        p_actor_app_user_id,
        v_reason_id,
        v_entry_before,
        v_entry_after,
        v_sib.version + 1
      );

      update public.direct_entry_cccd_reconciliations
         set entered_national_id = v_new_cccd,
             updated_at = pg_catalog.clock_timestamp()
       where entry_id = v_sib.entry_id;
    end loop;
  end if;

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
      'worker_id', v_profile_id,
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
    'worker_id', v_profile_id,
    'cccd_masked', v_new_masked,
    'cccd_last4', v_wa.cccd_last4,
    'previous_cccd_masked', case when v_old_cccd is null then null else v_old_masked end,
    'identity_status', case when v_profile_id is not null then v_wp.identity_status else null end,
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

-- =============================================================================
-- SECTION 5: Owner Alignment & Strict Postchecks
-- =============================================================================

do $owner_align$
declare
  v_owner name;
  v_owner_oid oid;
  v_owner_bypassrls boolean;
  v_obj record;
begin
  select r.rolname, r.oid, (r.rolsuper or r.rolbypassrls)
    into v_owner, v_owner_oid, v_owner_bypassrls
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.worker_accounts'::pg_catalog.regclass;

  if v_owner is null or v_owner_oid is null or not coalesce(v_owner_bypassrls, false) then
    raise exception 'MIGRATION_425_OWNER_LOOKUP_FAILED';
  end if;

  if not pg_catalog.pg_has_role(current_user, v_owner_oid, 'SET') then
    return;
  end if;

  if exists (
    select 1
      from pg_catalog.pg_class c
     where c.oid = 'public.worker_self_registration_intents'::pg_catalog.regclass
       and c.relowner is distinct from v_owner_oid
  ) then
    execute pg_catalog.format('alter table public.worker_self_registration_intents owner to %I', v_owner);
  end if;

  for v_obj in
    select p.oid::regprocedure as sig
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proowner is distinct from v_owner_oid
       and p.proname in (
         'worker_account_self_register_begin',
         'worker_account_self_register_finalize',
         'worker_account_self_register_fail',
         'worker_portal__internal_worker_matches_phone',
         'worker_account_resolve_login_identifier',
         'worker_account_verify_session',
         'worker_portal_get_profile',
         'worker_portal_get_referrals_v1',
         'worker_portal_bi_list_referrals_v1',
         'worker_account_get_profile_status',
         'worker_account_get_entry_status',
         'worker_identity_list_workers_filtered',
         'worker_account_correct_cccd_admin'
       )
  loop
    execute pg_catalog.format('alter function %s owner to %I', v_obj.sig, v_owner);
  end loop;
end;
$owner_align$;

do $postcheck$
declare
  v_fn text;
  v_has_grant boolean;
  v_has_svc_grant boolean;
  v_secdef boolean;
  v_sp_ok boolean;
  v_rls boolean;
  v_force_rls boolean;
  v_policy_count integer;
begin
  -- Table columns & constraints on worker_accounts
  if not exists (
    select 1 from pg_catalog.pg_attribute a
     where a.attrelid = 'public.worker_accounts'::pg_catalog.regclass
       and a.attname = 'account_origin' and not a.attisdropped
  ) or not exists (
    select 1 from pg_catalog.pg_attribute a
     where a.attrelid = 'public.worker_accounts'::pg_catalog.regclass
       and a.attname = 'registration_phone' and not a.attisdropped
  ) then
    raise exception 'MIGRATION_425_WORKER_ACCOUNTS_COLUMNS_FAILED';
  end if;

  if not exists (
    select 1 from pg_catalog.pg_constraint con
     where con.conrelid = 'public.worker_accounts'::pg_catalog.regclass
       and con.conname in ('worker_accounts_origin_chk', 'worker_accounts_registration_phone_chk',
                           'worker_accounts_cccd_chk', 'worker_accounts_origin_intent_chk',
                           'worker_accounts_self_reg_required_chk')
     having count(*) = 5
  ) then
    raise exception 'MIGRATION_425_WORKER_ACCOUNTS_CONSTRAINTS_FAILED';
  end if;

  if not exists (
    select 1 from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relname = 'worker_accounts_registration_phone_uidx'
       and c.relkind = 'i'
  ) then
    raise exception 'MIGRATION_425_WORKER_ACCOUNTS_PHONE_INDEX_FAILED';
  end if;

  -- Group B hardening on worker_self_registration_intents
  select c.relrowsecurity, c.relforcerowsecurity
    into v_rls, v_force_rls
    from pg_catalog.pg_class c
   where c.oid = 'public.worker_self_registration_intents'::pg_catalog.regclass;

  if not coalesce(v_rls, false) or not coalesce(v_force_rls, false) then
    raise exception 'MIGRATION_425_INTENTS_RLS_POSTCHECK_FAILED';
  end if;

  select count(*)::integer
    into v_policy_count
    from pg_catalog.pg_policy p
   where p.polrelid = 'public.worker_self_registration_intents'::pg_catalog.regclass;

  if v_policy_count <> 0 then
    raise exception 'MIGRATION_425_INTENTS_POLICIES_POSTCHECK_FAILED';
  end if;

  if exists (
    select 1
      from pg_catalog.unnest(array['public', 'anon', 'authenticated', 'service_role']) as r
     where pg_catalog.has_table_privilege(r, 'public.worker_self_registration_intents', 'SELECT')
        or pg_catalog.has_table_privilege(r, 'public.worker_self_registration_intents', 'INSERT')
        or pg_catalog.has_table_privilege(r, 'public.worker_self_registration_intents', 'UPDATE')
        or pg_catalog.has_table_privilege(r, 'public.worker_self_registration_intents', 'DELETE')
  ) then
    raise exception 'MIGRATION_425_INTENTS_GRANTS_POSTCHECK_FAILED';
  end if;

  -- Internal helper: 0 EXECUTE grants
  select exists (
    select 1
      from pg_catalog.unnest(array['public', 'anon', 'authenticated', 'service_role']) as r
     where pg_catalog.has_function_privilege(
       r, 'public.worker_portal__internal_worker_matches_phone(uuid,uuid,text)'::regprocedure, 'EXECUTE'
     )
  ) into v_has_grant;
  if v_has_grant then
    raise exception 'MIGRATION_425_INTERNAL_GRANT_POSTCHECK_FAILED';
  end if;

  -- service_role-only SECURITY DEFINER RPCs
  foreach v_fn in array array[
    'worker_account_self_register_begin(text,text,text,text,text)',
    'worker_account_self_register_finalize(uuid,text,uuid)',
    'worker_account_self_register_fail(uuid,text,text)',
    'worker_account_resolve_login_identifier(text)',
    'worker_account_verify_session(uuid,uuid)',
    'worker_portal_get_profile(uuid,uuid)',
    'worker_portal_get_referrals_v1(uuid,uuid,integer,integer)',
    'worker_portal_bi_list_referrals_v1(uuid,uuid,text,text,text,text,integer,integer)',
    'worker_account_get_profile_status(uuid,uuid,uuid)',
    'worker_account_get_entry_status(uuid,uuid,uuid)',
    'worker_identity_list_workers_filtered(uuid,text,uuid,text,text,text,integer,date,uuid,text,text,date,date,text,text,boolean,boolean,boolean)',
    'worker_account_correct_cccd_admin(uuid,uuid,uuid,text,text,text)'
  ]
  loop
    select p.prosecdef,
           ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[])))
      into v_secdef, v_sp_ok
      from pg_catalog.pg_proc p
     where p.oid = ('public.' || v_fn)::regprocedure;

    if not coalesce(v_secdef, false) or not coalesce(v_sp_ok, false) then
      raise exception 'MIGRATION_425_RPC_SECDEF_POSTCHECK_FAILED: %', v_fn;
    end if;

    select exists (
      select 1
        from pg_catalog.unnest(array['public', 'anon', 'authenticated']) as r
       where pg_catalog.has_function_privilege(r, ('public.' || v_fn)::regprocedure, 'EXECUTE')
    ) into v_has_grant;

    v_has_svc_grant := pg_catalog.has_function_privilege('service_role', ('public.' || v_fn)::regprocedure, 'EXECUTE');

    if v_has_grant or not v_has_svc_grant then
      raise exception 'MIGRATION_425_RPC_ACL_POSTCHECK_FAILED: %', v_fn;
    end if;
  end loop;
end;
$postcheck$;

commit;

-- =============================================================================
-- Partner Direct Login Migration (Milestone 268)
--
-- Scope (100% forward migration; NEVER edits 20261128190000):
--   1. Update `partner_account_provision_finalize` (same 10-arg signature) so
--      newly provisioned Partner accounts are enabled immediately (`enabled=true`,
--      `account_state='ACTIVE'`, `activated_at=now()`, `must_change_password=false`)
--      and ready to sign in directly with their partner code + initial password.
--   2. Update `partner__internal_assert_partner_session` so active partners can
--      use all authorized portal endpoints immediately (voluntary password change).
--   3. Update `partner_account_mark_password_changed` to record `password_changed_at`
--      and audit every voluntary password change for active partners as well.
--   4. Safely promote any pre-existing `ACTIVE_MUST_CHANGE_PASSWORD` rows
--      (preserving existing passwords/timestamps) and unclaimed
--      `PENDING_ACTIVATION` rows (`activation_claim_id is null`), while NEVER
--      disturbing rows with an active/indeterminate `activation_claim_id` so the
--      existing reconcile flow keeps working cleanly.
--   5. Fail-closed `$postcheck$` aligning owner, definer, search_path & ACLs.
-- =============================================================================

begin;

-- 1. Provision finalize: activate directly on admin provisioning (no OTP step).
create or replace function public.partner_account_provision_finalize(
  p_auth_subject uuid,
  p_actor_app_user_id uuid,
  p_partner_kind text,
  p_partner_id text,
  p_intent_id uuid,
  p_intent_token uuid,
  p_created_auth_subject uuid,
  p_activation_code_hash text,
  p_activation_expires_at timestamp with time zone,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_partner_kind text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_partner_kind, '')));
  v_partner_id text := pg_catalog.btrim(coalesce(p_partner_id, ''));
  v_canonical_code text;
  v_hash text := nullif(pg_catalog.lower(pg_catalog.btrim(coalesce(p_activation_code_hash, ''))), '');
  v_intent public.direct_entry_account_operation_intents%rowtype;
  v_pa public.partner_accounts%rowtype;
  v_parent_display_name text;
  v_parent_active boolean := false;
  v_app_user public.direct_entry_app_users%rowtype;
  v_revision_id uuid;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_prior jsonb;
  v_result jsonb;
begin
  perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_actor_app_user_id);

  if v_partner_kind not in ('VENDOR', 'COLLABORATOR') or v_partner_id = '' then
    raise exception 'PARTNER_TARGET_INVALID' using errcode = '22023';
  end if;
  if p_intent_id is null or p_intent_token is null or p_created_auth_subject is null then
    raise exception 'PARTNER_PROVISION_PARAMS_REQUIRED' using errcode = '22023';
  end if;
  if v_hash is not null and v_hash !~ '^[a-f0-9]{64}$' then
    raise exception 'PARTNER_ACTIVATION_HASH_INVALID' using errcode = '22023';
  end if;
  if p_activation_expires_at is not null and p_activation_expires_at <= v_now then
    raise exception 'PARTNER_ACTIVATION_EXPIRY_INVALID' using errcode = '22023';
  end if;
  if p_idempotency_key is null or pg_catalog.length(pg_catalog.btrim(p_idempotency_key)) = 0
     or pg_catalog.length(p_idempotency_key) > 128 then
    raise exception 'idempotency key required' using errcode = '22023';
  end if;

  v_canonical_code := pg_catalog.lower(v_partner_id);

  v_prior := public.direct_entry_idempotency_begin(
    p_actor_app_user_id,
    'partner_account_provision_finalize',
    p_idempotency_key,
    public.direct_entry_payload_hash(pg_catalog.jsonb_build_object(
      'partner_kind', v_partner_kind,
      'partner_id', v_partner_id,
      'intent_id', p_intent_id,
      'intent_token', p_intent_token,
      'created_auth_subject', p_created_auth_subject,
      'activation_code_hash', v_hash,
      'activation_expires_at', p_activation_expires_at
    ))
  );
  if v_prior is not null then
    return v_prior;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('partner_code:' || v_canonical_code, 0)
  );

  v_intent := public.direct_entry_lock_account_operation(p_intent_id);
  if v_intent.kind <> 'CREATE_ACCOUNT' or v_intent.login_id <> v_canonical_code then
    raise exception 'PARTNER_PROVISION_INTENT_MISMATCH' using errcode = '22023';
  end if;

  select pa.*
    into v_pa
    from public.partner_accounts pa
   where pa.canonical_code = v_canonical_code
     and pa.partner_kind = v_partner_kind
     and (
       (v_partner_kind = 'VENDOR' and pa.vendor_id = v_partner_id)
       or
       (v_partner_kind = 'COLLABORATOR' and pa.collaborator_id = v_partner_id)
     )
   for update;

  if not found then
    raise exception 'PARTNER_ACCOUNT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_pa.provision_intent_id is distinct from p_intent_id then
    raise exception 'PARTNER_PROVISION_INTENT_MISMATCH' using errcode = 'PT409';
  end if;

  if v_pa.account_state <> 'UNPROVISIONED' or v_pa.app_user_id is not null then
    raise exception 'PARTNER_ACCOUNT_ALREADY_PROVISIONED' using errcode = 'PT409';
  end if;

  if v_intent.state not in ('PENDING', 'IN_FLIGHT', 'INDETERMINATE') then
    raise exception 'PARTNER_PROVISION_INTENT_NOT_CLAIMABLE' using errcode = 'PT409';
  end if;

  if v_intent.intent_token <> p_intent_token then
    update public.direct_entry_account_operation_intents
       set state = 'BLOCKED',
           resolved_at = v_now,
           updated_at = v_now
     where intent_id = p_intent_id;
    raise exception 'PARTNER_PROVISION_PROVENANCE_MISMATCH' using errcode = 'PT409';
  end if;

  if v_partner_kind = 'VENDOR' then
    select v.display_name, v.active
      into v_parent_display_name, v_parent_active
      from public.vendors v
     where v.vendor_id = v_partner_id
     for share;
  else
    select c.display_name, c.active
      into v_parent_display_name, v_parent_active
      from public.collaborators c
     where c.collaborator_id = v_partner_id
     for share;
  end if;

  if not found then
    raise exception 'PARTNER_NOT_FOUND' using errcode = 'P0002';
  end if;
  if not coalesce(v_parent_active, false) then
    raise exception 'PARTNER_PARENT_INACTIVE' using errcode = 'PT409';
  end if;

  if exists (
    select 1
      from public.direct_entry_app_users u
     where u.auth_subject = p_created_auth_subject
  ) then
    raise exception 'PARTNER_AUTH_SUBJECT_ALREADY_LINKED' using errcode = 'PT409';
  end if;

  -- Direct activation upon admin provisioning; zero internal permission groups/capabilities/links.
  insert into public.direct_entry_app_users (
    auth_subject, enabled, display_name, authz_managed
  ) values (
    p_created_auth_subject, true, pg_catalog.btrim(v_parent_display_name), true
  ) returning * into v_app_user;

  insert into public.direct_entry_app_user_revisions (
    app_user_id, version, actor_user_id, action, before_snapshot, after_snapshot, reason_id
  ) values (
    v_app_user.app_user_id,
    v_app_user.version,
    p_actor_app_user_id,
    'account_created',
    null,
    jsonb_build_object('display_name', v_app_user.display_name, 'enabled', true),
    v_intent.reason_id
  ) returning revision_id into v_revision_id;

  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref, scope_kind,
    outcome, reason_id, changed_fields, app_user_revision_id
  ) values (
    p_auth_subject, p_actor_app_user_id, 'partner_account_provision_finalize', 'entry_admin',
    v_canonical_code, 'all', 'APPLIED', v_intent.reason_id,
    array['app_user_id', 'username', 'account_state', 'activated_at'], v_revision_id
  );

  update public.direct_entry_account_operation_intents
     set state = 'APPLIED',
         resolved_at = v_now,
         updated_at = v_now,
         auth_subject = p_created_auth_subject,
         account_ref = v_app_user.app_user_id
   where intent_id = p_intent_id;

  update public.partner_accounts
     set app_user_id = v_app_user.app_user_id,
         username = v_canonical_code,
         account_state = 'ACTIVE',
         activation_code_hash = null,
         activation_expires_at = null,
         activation_attempts = 0,
         activated_at = v_now,
         must_change_password = false,
         version = version + 1
   where partner_account_id = v_pa.partner_account_id
   returning * into v_pa;

  v_result := pg_catalog.jsonb_build_object(
    'partner_account_id', v_pa.partner_account_id,
    'partner_kind', v_pa.partner_kind,
    'partner_id', v_partner_id,
    'canonical_code', v_pa.canonical_code,
    'username', v_pa.username,
    'app_user_id', v_app_user.app_user_id,
    'auth_subject', p_created_auth_subject,
    'account_state', v_pa.account_state,
    'activated_at', v_pa.activated_at,
    'activation_expires_at', v_pa.activation_expires_at,
    'must_change_password', v_pa.must_change_password,
    'version', v_pa.version,
    'revision_id', v_revision_id,
    'intent_id', p_intent_id
  );

  perform public.direct_entry_idempotency_finish(
    p_actor_app_user_id, 'partner_account_provision_finalize', p_idempotency_key, v_result
  );
  return v_result;
end;
$function$;
revoke all on function public.partner_account_provision_finalize(uuid, uuid, text, text, uuid, uuid, uuid, text, timestamp with time zone, text)
  from public, anon, authenticated, service_role;
grant execute on function public.partner_account_provision_finalize(uuid, uuid, text, text, uuid, uuid, uuid, text, timestamp with time zone, text)
  to service_role;

-- 2. Allow active partners immediate portal access without mandatory password-change gate.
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

-- 3. Record password_changed_at and audit every voluntary password change for active partners.
create or replace function public.partner_account_mark_password_changed(
  p_auth_subject uuid,
  p_app_user_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_pa public.partner_accounts%rowtype;
  v_now timestamptz := pg_catalog.clock_timestamp();
begin
  v_pa := public.partner__internal_assert_partner_session(p_auth_subject, p_app_user_id, false, null);

  select pa.*
    into v_pa
    from public.partner_accounts pa
   where pa.partner_account_id = v_pa.partner_account_id
   for update;

  if v_pa.account_state in ('ACTIVE_MUST_CHANGE_PASSWORD', 'ACTIVE') then
    update public.partner_accounts
       set account_state = 'ACTIVE',
           must_change_password = false,
           password_changed_at = v_now,
           version = version + 1
     where partner_account_id = v_pa.partner_account_id
     returning * into v_pa;

    insert into public.direct_entry_audit_events (
      auth_subject, app_user_id, action, capability, resource_ref, scope_kind,
      outcome, changed_fields
    ) values (
      p_auth_subject, p_app_user_id, 'partner_account_password_changed', null,
      v_pa.canonical_code, 'own', 'APPLIED',
      array['account_state', 'must_change_password', 'password_changed_at']
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'partner_account_id', v_pa.partner_account_id,
    'partner_kind', v_pa.partner_kind,
    'vendor_id', v_pa.vendor_id,
    'collaborator_id', v_pa.collaborator_id,
    'partner_id', coalesce(v_pa.vendor_id, v_pa.collaborator_id),
    'canonical_code', v_pa.canonical_code,
    'username', v_pa.username,
    'account_state', v_pa.account_state,
    'must_change_password', v_pa.must_change_password,
    'password_changed_at', v_pa.password_changed_at
  );
end;
$function$;
revoke all on function public.partner_account_mark_password_changed(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.partner_account_mark_password_changed(uuid, uuid)
  to service_role;

-- 4. Safe idempotent state transition for any pre-existing provisioned accounts:
--    - Keep existing Auth passwords and timestamps untouched.
--    - NEVER touch PENDING_ACTIVATION rows that hold an active/indeterminate
--      activation_claim_id so existing Auth-claim reconciliation stays intact.
do $transition$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_rec record;
  v_parent_active boolean;
begin
  update public.partner_accounts
     set account_state = 'ACTIVE',
         must_change_password = false,
         version = version + 1
   where account_state = 'ACTIVE_MUST_CHANGE_PASSWORD';

  for v_rec in
    select pa.*
      from public.partner_accounts pa
     where pa.account_state = 'PENDING_ACTIVATION'
       and pa.activation_claim_id is null
       and pa.app_user_id is not null
     order by pa.partner_account_id
     for update
  loop
    v_parent_active := false;
    if v_rec.partner_kind = 'VENDOR' then
      select coalesce(v.active, false)
        into v_parent_active
        from public.vendors v
       where v.vendor_id = v_rec.vendor_id;
    else
      select coalesce(c.active, false)
        into v_parent_active
        from public.collaborators c
       where c.collaborator_id = v_rec.collaborator_id;
    end if;

    if v_parent_active then
      update public.direct_entry_app_users
         set enabled = true,
             version = version + 1,
             updated_at = v_now
       where app_user_id = v_rec.app_user_id
         and enabled = false;

      update public.partner_accounts
         set account_state = 'ACTIVE',
             activated_at = coalesce(activated_at, v_now),
             must_change_password = false,
             activation_code_hash = null,
             activation_expires_at = null,
             activation_attempts = 0,
             version = version + 1
       where partner_account_id = v_rec.partner_account_id;
    else
      update public.direct_entry_app_users
         set enabled = false,
             version = version + 1,
             updated_at = v_now
       where app_user_id = v_rec.app_user_id
         and enabled = true;

      update public.partner_accounts
         set account_state = 'SUSPENDED',
             activated_at = coalesce(activated_at, v_now),
             must_change_password = false,
             activation_code_hash = null,
             activation_expires_at = null,
             activation_attempts = 0,
             version = version + 1
       where partner_account_id = v_rec.partner_account_id;
    end if;
  end loop;
end
$transition$;

-- 5. Fail-closed postcheck: owner alignment, definer/search_path, ACLs & transition invariants.
do $postcheck$
declare
  v_service_rpcs text[] := array[
    'public.partner_account_provision_finalize(uuid, uuid, text, text, uuid, uuid, uuid, text, timestamp with time zone, text)',
    'public.partner_account_mark_password_changed(uuid, uuid)'
  ];
  v_internal_fns text[] := array[
    'public.partner__internal_assert_partner_session(uuid, uuid, boolean, text)'
  ];
  v_sig text;
  v_oid oid;
  v_proc_owner oid;
  v_base_owner_oid oid;
  v_base_owner name;
  v_can_set_owner boolean := false;
  v_rec record;
  v_leftover integer := 0;
begin
  select c.relowner, r.rolname
    into v_base_owner_oid, v_base_owner
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entries'::pg_catalog.regclass;

  if v_base_owner is null or v_base_owner_oid is null then
    raise exception 'Partner direct-login postcheck failed: base owner missing' using errcode = '55000';
  end if;

  v_can_set_owner := pg_catalog.pg_has_role(current_user, v_base_owner_oid, 'SET');

  foreach v_sig in array v_service_rpcs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Partner direct-login postcheck failed: missing RPC %', v_sig using errcode = '55000';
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
      raise exception 'Partner direct-login postcheck failed: definer/search_path invalid on %', v_sig using errcode = '55000';
    end if;

    if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'Partner direct-login postcheck failed: ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_internal_fns loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Partner direct-login postcheck failed: missing internal fn %', v_sig using errcode = '55000';
    end if;
    select p.proowner into v_proc_owner from pg_catalog.pg_proc p where p.oid = v_oid;
    if v_can_set_owner and v_proc_owner is distinct from v_base_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_base_owner);
    end if;
    execute pg_catalog.format('revoke all on function %s from public, anon, authenticated, service_role', v_sig);

    select p.prosecdef, p.proconfig
      into v_rec
      from pg_catalog.pg_proc p
     where p.oid = v_oid;

    if not coalesce(v_rec.prosecdef, false)
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[]))) then
      raise exception 'Partner direct-login postcheck failed: internal definer/search_path invalid on %', v_sig using errcode = '55000';
    end if;

    if pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE') then
      raise exception 'Partner direct-login postcheck failed: internal ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;

  select count(*)::integer
    into v_leftover
    from public.partner_accounts pa
   where pa.account_state = 'ACTIVE_MUST_CHANGE_PASSWORD'
      or (pa.account_state = 'PENDING_ACTIVATION' and pa.activation_claim_id is null);

  if v_leftover <> 0 then
    raise exception 'Partner direct-login postcheck failed: % unconverted rows remain', v_leftover using errcode = '55000';
  end if;
end
$postcheck$;

commit;

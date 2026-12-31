-- Migration #419: Worker Account Custom Username, Multi-Identifier Login & Directory Account Filter
-- Forward-only, strict-LF, Group B FORCE RLS preserved, service_role-only SECURITY DEFINER RPCs.

begin;

-- =============================================================================
-- 1. Schema: public.worker_accounts.login_username + strict UID constraint & index
-- =============================================================================

alter table public.worker_accounts
  add column if not exists login_username text null;

alter table public.worker_accounts
  add constraint worker_accounts_login_username_chk check (
    login_username is null
    or (
      login_username ~ '^[a-z0-9][a-z0-9._-]{2,31}$'
      and login_username !~ '^[0-9]{12}$'
      and login_username !~ '^nld_'
      and login_username <> '__system_vendor__'
    )
  );

create unique index worker_accounts_login_username_uidx
  on public.worker_accounts (pg_catalog.lower(login_username))
  where login_username is not null;

comment on column public.worker_accounts.login_username is
  'Optional admin-assigned lowercase ASCII UID username for worker login (3-32 chars, no spaces/diacritics, distinct from CCCD/worker_code/staff/partner logins).';

-- =============================================================================
-- 2. Internal Helpers: Admin/BoD Guard & Username Format/Collision Validation
-- =============================================================================

create or replace function public.worker_account__internal_assert_admin_or_bod_actor(
  p_actor_app_user_id uuid
)
returns uuid
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth_subject uuid;
begin
  if p_actor_app_user_id is null then
    raise exception 'WORKER_ADMIN_FORBIDDEN' using errcode = '42501';
  end if;

  select u.auth_subject
    into v_auth_subject
    from public.direct_entry_app_users u
   where u.app_user_id = p_actor_app_user_id
     and u.enabled = true;

  if not found or v_auth_subject is null then
    raise exception 'WORKER_ADMIN_FORBIDDEN' using errcode = '42501';
  end if;

  perform public.direct_entry_assert_actor_mapping(v_auth_subject, p_actor_app_user_id);

  if not public.direct_entry__internal_is_admin_or_bod(p_actor_app_user_id) then
    begin
      perform public.direct_entry_assert_actor_app_user_admin(v_auth_subject, p_actor_app_user_id);
    exception when insufficient_privilege then
      raise exception 'WORKER_ADMIN_FORBIDDEN' using errcode = '42501';
    end;
  end if;

  return v_auth_subject;
end;
$function$;

revoke all on function public.worker_account__internal_assert_admin_or_bod_actor(uuid)
  from public, anon, authenticated, service_role;

create or replace function public.worker_account__internal_assert_username_available(
  p_username text,
  p_exclude_worker_id uuid default null,
  p_exclude_worker_account_id uuid default null
)
returns void
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_canonical_exclude_worker_id uuid := null;
begin
  if p_username is null
     or p_username !~ '^[a-z0-9][a-z0-9._-]{2,31}$'
     or p_username ~ '^[0-9]{12}$'
     or p_username ~ '^nld_'
     or p_username = '__system_vendor__' then
    raise exception 'WORKER_USERNAME_INVALID' using errcode = '22023';
  end if;

  if p_exclude_worker_id is not null then
    v_canonical_exclude_worker_id := coalesce(
      public.worker_identity__internal_resolve_canonical_worker_id(p_exclude_worker_id),
      p_exclude_worker_id
    );
  end if;

  -- 1) Collision against another worker account's login_username
  if exists (
    select 1
      from public.worker_accounts wa
     where wa.login_username is not null
       and pg_catalog.lower(wa.login_username) = p_username
       and (p_exclude_worker_account_id is null or wa.worker_account_id <> p_exclude_worker_account_id)
  ) then
    raise exception 'WORKER_USERNAME_TAKEN' using errcode = 'PT409';
  end if;

  -- 2) Collision against any worker_profiles.worker_code belonging to a different worker
  if exists (
    select 1
      from public.worker_profiles wp
     where pg_catalog.lower(wp.worker_code) = p_username
       and (
         v_canonical_exclude_worker_id is null
         or (
           wp.worker_id <> v_canonical_exclude_worker_id
           and coalesce(wp.merged_into_worker_id, wp.worker_id) <> v_canonical_exclude_worker_id
         )
       )
  ) then
    raise exception 'WORKER_USERNAME_TAKEN' using errcode = 'PT409';
  end if;

  -- 3) Collision against any active worker_code_aliases belonging to a different worker
  if exists (
    select 1
      from public.worker_code_aliases wca
     where wca.is_active = true
       and pg_catalog.lower(wca.alias_code) = p_username
       and (
         v_canonical_exclude_worker_id is null
         or coalesce(
              public.worker_identity__internal_resolve_canonical_worker_id(wca.worker_id),
              wca.worker_id
            ) <> v_canonical_exclude_worker_id
       )
  ) then
    raise exception 'WORKER_USERNAME_TAKEN' using errcode = 'PT409';
  end if;

  -- 4) Collision against any non-deleted/non-voided direct_entries.employee_code belonging to a different worker
  if exists (
    select 1
      from public.direct_entries e
     where e.deleted_at is null
       and e.voided_at is null
       and pg_catalog.lower(e.employee_code) = p_username
       and (
         v_canonical_exclude_worker_id is null
         or e.worker_id is null
         or coalesce(
              public.worker_identity__internal_resolve_canonical_worker_id(e.worker_id),
              e.worker_id
            ) <> v_canonical_exclude_worker_id
       )
       and (
         p_exclude_worker_account_id is null
         or not exists (
           select 1
             from public.worker_account_entry_links l
            where l.entry_id = e.entry_id
              and l.worker_account_id = p_exclude_worker_account_id
              and l.link_state = 'VERIFIED'
         )
       )
  ) then
    raise exception 'WORKER_USERNAME_TAKEN' using errcode = 'PT409';
  end if;

  -- 5) Collision against partner codes / partner usernames
  if exists (
    select 1
      from public.partner_code_registry r
     where r.canonical_code = p_username
  ) or exists (
    select 1
      from public.partner_accounts pa
     where pa.username is not null
       and pg_catalog.lower(pa.username) = p_username
  ) then
    raise exception 'WORKER_USERNAME_TAKEN' using errcode = 'PT409';
  end if;

  -- 6) Collision against internal staff/partner account operation login IDs or auth.users emails
  if exists (
    select 1
      from public.direct_entry_account_operation_intents i
     where i.kind = 'CREATE_ACCOUNT'
       and i.state in ('PENDING', 'IN_FLIGHT', 'INDETERMINATE', 'APPLIED')
       and pg_catalog.lower(i.login_id) = p_username
  ) or public.partner__internal_auth_email_exists(p_username || '@hrpartner.vn') then
    raise exception 'WORKER_USERNAME_TAKEN' using errcode = 'PT409';
  end if;
end;
$function$;

revoke all on function public.worker_account__internal_assert_username_available(text, uuid, uuid)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- 3. Service RPCs: Pre-check & Set Worker Account Username (Admin / BoD only)
-- =============================================================================

create or replace function public.worker_account_check_username_available_admin(
  p_actor_app_user_id uuid,
  p_username text,
  p_exclude_worker_id uuid default null,
  p_exclude_worker_account_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_username text := nullif(pg_catalog.lower(pg_catalog.btrim(coalesce(p_username, ''))), '');
begin
  perform public.worker_account__internal_assert_admin_or_bod_actor(p_actor_app_user_id);

  if v_username is null then
    return pg_catalog.jsonb_build_object(
      'available', true,
      'normalized_username', null
    );
  end if;

  perform public.worker_account__internal_assert_username_available(
    v_username,
    p_exclude_worker_id,
    p_exclude_worker_account_id
  );

  return pg_catalog.jsonb_build_object(
    'available', true,
    'normalized_username', v_username
  );
end;
$function$;

revoke all on function public.worker_account_check_username_available_admin(uuid, text, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_account_check_username_available_admin(uuid, text, uuid, uuid)
  to service_role;

create or replace function public.worker_account_set_username_admin(
  p_actor_app_user_id uuid,
  p_worker_account_id uuid,
  p_username text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth_subject uuid;
  v_username text := nullif(pg_catalog.lower(pg_catalog.btrim(coalesce(p_username, ''))), '');
  v_wa public.worker_accounts%rowtype;
  v_old_username text;
  v_effective_worker_id uuid := null;
  v_cccd_masked text;
  v_now timestamptz := pg_catalog.clock_timestamp();
begin
  v_auth_subject := public.worker_account__internal_assert_admin_or_bod_actor(p_actor_app_user_id);

  if p_worker_account_id is null then
    raise exception 'WORKER_ACCOUNT_REQUIRED' using errcode = '22023';
  end if;

  if v_username is not null then
    if v_username !~ '^[a-z0-9][a-z0-9._-]{2,31}$'
       or v_username ~ '^[0-9]{12}$'
       or v_username ~ '^nld_'
       or v_username = '__system_vendor__' then
      raise exception 'WORKER_USERNAME_INVALID' using errcode = '22023';
    end if;
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('worker_username:' || v_username, 0)
    );
  end if;

  select wa.*
    into v_wa
    from public.worker_accounts wa
   where wa.worker_account_id = p_worker_account_id
   for update;

  if not found then
    raise exception 'WORKER_ACCOUNT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_wa.account_state = 'PROVISIONING' then
    raise exception 'WORKER_ACCOUNT_NOT_PROVISIONED' using errcode = 'PT409';
  end if;

  v_old_username := v_wa.login_username;
  if v_wa.worker_id is not null then
    v_effective_worker_id := coalesce(
      public.worker_identity__internal_resolve_canonical_worker_id(v_wa.worker_id),
      v_wa.worker_id
    );
  end if;

  if v_username is not null then
    perform public.worker_account__internal_assert_username_available(
      v_username,
      v_effective_worker_id,
      v_wa.worker_account_id
    );
  end if;

  if v_wa.login_username is distinct from v_username then
    update public.worker_accounts
       set login_username = v_username,
           version = version + 1
     where worker_account_id = v_wa.worker_account_id
     returning * into v_wa;

    v_cccd_masked := public.worker_account__internal_mask_cccd(v_wa.cccd_normalized);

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
      case when v_username is null then 'USERNAME_CLEARED' else 'USERNAME_UPDATED' end,
      v_auth_subject,
      p_actor_app_user_id,
      v_cccd_masked,
      pg_catalog.jsonb_build_object(
        'previous_login_username', v_old_username,
        'login_username', v_wa.login_username
      ),
      null,
      v_now
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'worker_account_id', v_wa.worker_account_id,
    'login_username', v_wa.login_username
  );
end;
$function$;

revoke all on function public.worker_account_set_username_admin(uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_account_set_username_admin(uuid, uuid, text)
  to service_role;

-- =============================================================================
-- 4. Multi-Identifier Worker Login Resolution (1-arg signature preserved)
-- =============================================================================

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
    v_ident_lower := pg_catalog.lower(v_raw);
    if v_ident_lower !~ '^[a-z0-9][a-z0-9._-]{2,47}$'
       or v_ident_lower ~ '^nld_[a-f0-9]{32}$'
       or v_ident_lower = '__system_vendor__' then
      return pg_catalog.jsonb_build_object('found', false);
    end if;

    -- (2) Custom UID username match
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

    -- (3a) Canonical worker_profiles.worker_code match (e.g. NLD-0003433)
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

    -- (3b) Active worker_code_aliases match (merged NLD-* or legacy hrp-* codes)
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

    -- (3c) Submitted episode direct_entries.employee_code match (e.g. hrp-2026-005362)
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

  if not v_matched or v_account_state = 'PROVISIONING' or v_app_user_id is null then
    return pg_catalog.jsonb_build_object('found', false);
  end if;

  return pg_catalog.jsonb_build_object(
    'found', true,
    'internal_login_code', v_internal_login_code,
    'auth_email', v_internal_login_code || '@hrpartner.vn',
    'account_state', v_account_state,
    'enabled', coalesce(v_user_enabled, false)
  );
end;
$function$;

revoke all on function public.worker_account_resolve_login_identifier(text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_account_resolve_login_identifier(text)
  to service_role;

-- =============================================================================
-- 5. Update Status & Provisioning RPCs to Project login_username & worker_code
-- =============================================================================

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
  v_cccd_masked text := '************';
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
      'login_username', v_wa.login_username,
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

create or replace function public.worker_account_provision_profile_begin(
  p_auth_subject uuid,
  p_actor_app_user_id uuid,
  p_worker_id uuid,
  p_expected_profile_version integer,
  p_reason text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_worker_id uuid;
  v_peek_nid_kind text;
  v_peek_nid_norm text;
  v_peek_cccd text := null;
  v_wp public.worker_profiles%rowtype;
  v_cccd text;
  v_cccd_masked text;
  v_display_name text;
  v_reason text;
  v_reason_id uuid;
  v_reasons text[];
  v_wa public.worker_accounts%rowtype;
  v_intent public.direct_entry_account_operation_intents%rowtype;
  v_login_code text;
  v_auth_email text;
  v_eid uuid;
  v_linked boolean;
  v_auto_links_created integer := 0;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_prior jsonb;
  v_result jsonb;
begin
  perform public.direct_entry_assert_actor_external_account_provisioner(
    p_auth_subject, p_actor_app_user_id
  );

  if p_worker_id is null then
    raise exception 'WORKER_PROFILE_ID_REQUIRED' using errcode = '22023';
  end if;
  if p_expected_profile_version is null or p_expected_profile_version < 1 then
    raise exception 'WORKER_PROFILE_VERSION_REQUIRED' using errcode = '22023';
  end if;
  if p_reason is not null and pg_catalog.length(p_reason) > 4000 then
    raise exception 'reason exceeds maximum length' using errcode = '22023';
  end if;
  v_reason := nullif(pg_catalog.btrim(p_reason), '');
  if p_idempotency_key is null or pg_catalog.length(pg_catalog.btrim(p_idempotency_key)) = 0
     or pg_catalog.length(p_idempotency_key) > 128 then
    raise exception 'idempotency key required' using errcode = '22023';
  end if;

  v_worker_id := public.worker_identity__internal_resolve_canonical_worker_id(p_worker_id);
  if v_worker_id is null then
    raise exception 'WORKER_PROFILE_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_prior := public.direct_entry_idempotency_begin(
    p_actor_app_user_id,
    'worker_account_provision_profile_begin',
    p_idempotency_key,
    public.direct_entry_payload_hash(pg_catalog.jsonb_build_object(
      'worker_id', v_worker_id,
      'expected_profile_version', p_expected_profile_version,
      'reason', v_reason
    ))
  );
  if v_prior is not null then
    return v_prior;
  end if;

  select wp.national_id_kind, wp.national_id_normalized
    into v_peek_nid_kind, v_peek_nid_norm
    from public.worker_profiles wp
   where wp.worker_id = v_worker_id
     and wp.merged_into_worker_id is null;

  if not found then
    raise exception 'WORKER_PROFILE_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_peek_nid_kind = 'CCCD_12' and v_peek_nid_norm is not null then
    v_peek_cccd := public.worker_account__internal_normalize_cccd(v_peek_nid_norm);
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('worker_identity_profile:' || v_worker_id::text, 0)
  );
  if v_peek_cccd is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('worker_cccd:' || v_peek_cccd, 0)
    );
    perform public.worker_identity__internal_lock_cccds(array[v_peek_cccd]);
  end if;

  select wp.*
    into v_wp
    from public.worker_profiles wp
   where wp.worker_id = v_worker_id
   for update;

  if not found or v_wp.merged_into_worker_id is not null then
    raise exception 'WORKER_PROFILE_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_wp.version <> p_expected_profile_version then
    raise exception 'WORKER_PROFILE_CHANGED'
      using errcode = 'PT409',
            detail = pg_catalog.jsonb_build_object('current_version', v_wp.version)::text;
  end if;

  v_cccd := case
    when v_wp.national_id_kind = 'CCCD_12'
      then public.worker_account__internal_normalize_cccd(v_wp.national_id_normalized)
    else null
  end;

  if v_cccd is distinct from v_peek_cccd then
    raise exception 'VERSION_CONFLICT' using errcode = 'PT409';
  end if;

  v_reasons := public.worker_account__internal_profile_provision_reasons(v_worker_id);
  if coalesce(pg_catalog.array_length(v_reasons, 1), 0) > 0 then
    raise exception 'WORKER_RECONCILIATION_REQUIRED'
      using errcode = 'PT409',
            detail = pg_catalog.jsonb_build_object('reasons', v_reasons)::text;
  end if;

  v_cccd_masked := public.worker_account__internal_mask_cccd(v_cccd);
  v_display_name := coalesce(nullif(pg_catalog.btrim(v_wp.display_name), ''), v_wp.worker_code);

  select wa.*
    into v_wa
    from public.worker_accounts wa
   where wa.worker_id = v_worker_id
      or wa.cccd_normalized = v_cccd
   order by (wa.worker_id = v_worker_id) desc, wa.worker_account_id asc
   limit 1
   for update;

  if found then
    if v_wa.worker_id is not null and v_wa.worker_id is distinct from v_worker_id then
      raise exception 'WORKER_RECONCILIATION_REQUIRED'
        using errcode = 'PT409',
              detail = pg_catalog.jsonb_build_object('reasons', array['ACCOUNT_MAPPING_REVIEW_REQUIRED'])::text;
    end if;

    if v_wa.account_state = 'LOCKED' then
      raise exception 'WORKER_ACCOUNT_LOCKED' using errcode = 'PT409';
    end if;

    if v_wa.account_state = 'ACTIVE' then
      if v_wa.worker_id is null then
        update public.worker_accounts
           set worker_id = v_worker_id,
               version = version + 1
         where worker_account_id = v_wa.worker_account_id
         returning * into v_wa;
      end if;

      for v_eid in
        select e.entry_id
          from public.direct_entries e
          join public.direct_entry_submissions s
            on s.submission_id = e.submission_id
         where e.worker_id = v_worker_id
           and e.deleted_at is null
           and e.voided_at is null
           and s.state = 'SUBMITTED'
         order by e.entry_id asc
      loop
        v_linked := public.worker_identity__internal_auto_link_worker_account_entry(v_eid);
        if coalesce(v_linked, false) then
          v_auto_links_created := v_auto_links_created + 1;
        end if;
      end loop;

      v_result := pg_catalog.jsonb_build_object(
        'mode', 'ALREADY_ACTIVE',
        'internal_login_code', v_wa.internal_login_code,
        'auth_email', v_wa.internal_login_code || '@hrpartner.vn',
        'intent_id', v_wa.provision_intent_id,
        'intent_token', null,
        'worker_account_id', v_wa.worker_account_id,
        'worker_id', v_worker_id,
        'worker_code', v_wp.worker_code,
        'login_username', v_wa.login_username,
        'profile_version', v_wp.version,
        'identity_status', v_wp.identity_status,
        'app_user_id', v_wa.app_user_id,
        'cccd_masked', v_cccd_masked,
        'cccd_last4', v_wa.cccd_last4,
        'display_name', v_wa.display_name,
        'account_state', v_wa.account_state,
        'auto_links_created_count', v_auto_links_created,
        'resumed', false
      );

      perform public.direct_entry_idempotency_finish(
        p_actor_app_user_id, 'worker_account_provision_profile_begin', p_idempotency_key, v_result
      );
      return v_result;
    end if;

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
            'worker_id', v_worker_id,
            'worker_code', v_wp.worker_code,
            'login_username', v_wa.login_username,
            'profile_version', v_wp.version,
            'identity_status', v_wp.identity_status,
            'app_user_id', null,
            'cccd_masked', v_cccd_masked,
            'cccd_last4', v_wa.cccd_last4,
            'display_name', v_wa.display_name,
            'account_state', v_wa.account_state,
            'resumed', true
          );

          perform public.direct_entry_idempotency_finish(
            p_actor_app_user_id, 'worker_account_provision_profile_begin', p_idempotency_key, v_result
          );
          return v_result;
        end if;
      end if;
    end if;

    raise exception 'WORKER_PROVISION_INTENT_BLOCKED' using errcode = 'PT409';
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
    coalesce(v_reason, 'Cấp tài khoản Người lao động từ hồ sơ gốc')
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
    worker_id,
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
    v_worker_id,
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
    null,
    'PROVISION_BEGUN',
    p_auth_subject,
    p_actor_app_user_id,
    v_cccd_masked,
    pg_catalog.jsonb_build_object(
      'intent_id', v_intent.intent_id,
      'worker_id', v_worker_id,
      'worker_code', v_wp.worker_code,
      'profile_version', v_wp.version
    ),
    v_reason,
    v_now
  );

  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref, scope_kind,
    outcome, reason_id, changed_fields
  ) values (
    p_auth_subject, p_actor_app_user_id, 'worker_account_provision_profile_begin', 'worker_account_provision',
    v_wa.internal_login_code, 'all', 'APPLIED', v_reason_id,
    array['provision_intent_id', 'worker_id']
  );

  v_result := pg_catalog.jsonb_build_object(
    'mode', 'PROVISION_AUTH',
    'internal_login_code', v_wa.internal_login_code,
    'auth_email', v_auth_email,
    'intent_id', v_intent.intent_id,
    'intent_token', v_intent.intent_token,
    'worker_account_id', v_wa.worker_account_id,
    'worker_id', v_worker_id,
    'worker_code', v_wp.worker_code,
    'login_username', v_wa.login_username,
    'profile_version', v_wp.version,
    'identity_status', v_wp.identity_status,
    'app_user_id', null,
    'cccd_masked', v_cccd_masked,
    'cccd_last4', v_wa.cccd_last4,
    'display_name', v_wa.display_name,
    'account_state', v_wa.account_state,
    'resumed', false
  );

  perform public.direct_entry_idempotency_finish(
    p_actor_app_user_id, 'worker_account_provision_profile_begin', p_idempotency_key, v_result
  );
  return v_result;
end;
$function$;

revoke all on function public.worker_account_provision_profile_begin(uuid, uuid, uuid, integer, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_account_provision_profile_begin(uuid, uuid, uuid, integer, text, text)
  to service_role;

create or replace function public.worker_account_provision_profile_finalize(
  p_auth_subject uuid,
  p_actor_app_user_id uuid,
  p_worker_id uuid,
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
  v_worker_id uuid;
  v_peek_nid_kind text;
  v_peek_nid_norm text;
  v_peek_cccd text := null;
  v_wp public.worker_profiles%rowtype;
  v_cccd text;
  v_cccd_masked text;
  v_reasons text[];
  v_intent public.direct_entry_account_operation_intents%rowtype;
  v_wa public.worker_accounts%rowtype;
  v_app_user public.direct_entry_app_users%rowtype;
  v_revision_id uuid := null;
  v_eid uuid;
  v_linked boolean;
  v_auto_links_created integer := 0;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_prior jsonb;
  v_result jsonb;
begin
  perform public.direct_entry_assert_actor_external_account_provisioner(
    p_auth_subject, p_actor_app_user_id
  );

  if p_worker_id is null or p_intent_id is null or p_intent_token is null or p_created_auth_subject is null then
    raise exception 'WORKER_PROVISION_PARAMS_REQUIRED' using errcode = '22023';
  end if;
  if p_idempotency_key is null or pg_catalog.length(pg_catalog.btrim(p_idempotency_key)) = 0
     or pg_catalog.length(p_idempotency_key) > 128 then
    raise exception 'idempotency key required' using errcode = '22023';
  end if;

  v_worker_id := public.worker_identity__internal_resolve_canonical_worker_id(p_worker_id);
  if v_worker_id is null then
    raise exception 'WORKER_PROFILE_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_prior := public.direct_entry_idempotency_begin(
    p_actor_app_user_id,
    'worker_account_provision_profile_finalize',
    p_idempotency_key,
    public.direct_entry_payload_hash(pg_catalog.jsonb_build_object(
      'worker_id', v_worker_id,
      'intent_id', p_intent_id,
      'intent_token', p_intent_token,
      'created_auth_subject', p_created_auth_subject
    ))
  );
  if v_prior is not null then
    return v_prior;
  end if;

  select wp.national_id_kind, wp.national_id_normalized
    into v_peek_nid_kind, v_peek_nid_norm
    from public.worker_profiles wp
   where wp.worker_id = v_worker_id
     and wp.merged_into_worker_id is null;

  if not found then
    raise exception 'WORKER_PROFILE_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_peek_nid_kind = 'CCCD_12' and v_peek_nid_norm is not null then
    v_peek_cccd := public.worker_account__internal_normalize_cccd(v_peek_nid_norm);
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('worker_identity_profile:' || v_worker_id::text, 0)
  );
  if v_peek_cccd is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('worker_cccd:' || v_peek_cccd, 0)
    );
    perform public.worker_identity__internal_lock_cccds(array[v_peek_cccd]);
  end if;

  select wp.*
    into v_wp
    from public.worker_profiles wp
   where wp.worker_id = v_worker_id
   for update;

  if not found or v_wp.merged_into_worker_id is not null then
    raise exception 'WORKER_PROFILE_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_cccd := case
    when v_wp.national_id_kind = 'CCCD_12'
      then public.worker_account__internal_normalize_cccd(v_wp.national_id_normalized)
    else null
  end;
  if v_cccd is null then
    raise exception 'WORKER_CCCD_INVALID' using errcode = '22023';
  end if;
  if v_cccd is distinct from v_peek_cccd then
    raise exception 'VERSION_CONFLICT' using errcode = 'PT409';
  end if;
  v_cccd_masked := public.worker_account__internal_mask_cccd(v_cccd);

  v_intent := public.direct_entry_lock_account_operation(p_intent_id);

  select wa.*
    into v_wa
    from public.worker_accounts wa
   where wa.provision_intent_id = p_intent_id
   for update;

  if not found then
    raise exception 'WORKER_ACCOUNT_NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_wa.worker_id is not null and v_wa.worker_id is distinct from v_worker_id then
    raise exception 'WORKER_ACCOUNT_PROFILE_MISMATCH' using errcode = 'PT409';
  end if;
  if v_wa.cccd_normalized <> v_cccd then
    raise exception 'WORKER_CCCD_MISMATCH' using errcode = 'PT409';
  end if;

  if v_wa.account_state = 'ACTIVE'
     and v_wa.app_user_id is not null
     and v_intent.state = 'APPLIED'
     and v_intent.intent_token = p_intent_token
     and v_intent.auth_subject = p_created_auth_subject then
    if v_wa.worker_id is null then
      update public.worker_accounts
         set worker_id = v_worker_id,
             version = version + 1
       where worker_account_id = v_wa.worker_account_id
       returning * into v_wa;
    end if;

    for v_eid in
      select e.entry_id
        from public.direct_entries e
        join public.direct_entry_submissions s
          on s.submission_id = e.submission_id
       where e.worker_id = v_worker_id
         and e.deleted_at is null
         and e.voided_at is null
         and s.state = 'SUBMITTED'
       order by e.entry_id asc
    loop
      v_linked := public.worker_identity__internal_auto_link_worker_account_entry(v_eid);
      if coalesce(v_linked, false) then
        v_auto_links_created := v_auto_links_created + 1;
      end if;
    end loop;

    v_result := pg_catalog.jsonb_build_object(
      'worker_account_id', v_wa.worker_account_id,
      'worker_id', v_worker_id,
      'worker_code', v_wp.worker_code,
      'login_username', v_wa.login_username,
      'profile_version', v_wp.version,
      'identity_status', v_wp.identity_status,
      'app_user_id', v_wa.app_user_id,
      'auth_subject', p_created_auth_subject,
      'cccd_masked', v_cccd_masked,
      'cccd_last4', v_wa.cccd_last4,
      'display_name', v_wa.display_name,
      'account_state', v_wa.account_state,
      'must_change_password', v_wa.must_change_password,
      'activated_at', v_wa.activated_at,
      'version', v_wa.version,
      'revision_id', null,
      'intent_id', p_intent_id,
      'auto_links_created_count', v_auto_links_created,
      'resumed', true
    );

    perform public.direct_entry_idempotency_finish(
      p_actor_app_user_id, 'worker_account_provision_profile_finalize', p_idempotency_key, v_result
    );
    return v_result;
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

  v_reasons := public.worker_account__internal_profile_provision_reasons(v_worker_id);
  if coalesce(pg_catalog.array_length(v_reasons, 1), 0) > 0 then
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
    p_auth_subject, p_actor_app_user_id, 'worker_account_provision_profile_finalize', 'worker_account_provision',
    v_wa.internal_login_code, 'all', 'APPLIED', v_intent.reason_id,
    array['app_user_id', 'worker_id', 'account_state', 'activated_at'], v_revision_id
  );

  update public.direct_entry_account_operation_intents
     set state = 'APPLIED',
         resolved_at = v_now,
         updated_at = v_now,
         auth_subject = p_created_auth_subject,
         account_ref = v_app_user.app_user_id
   where intent_id = p_intent_id;

  update public.worker_accounts
     set worker_id = v_worker_id,
         app_user_id = v_app_user.app_user_id,
         account_state = 'ACTIVE',
         must_change_password = false,
         activated_at = v_now,
         session_revoked_before = v_now,
         version = version + 1
   where worker_account_id = v_wa.worker_account_id
   returning * into v_wa;

  for v_eid in
    select e.entry_id
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
     where e.worker_id = v_worker_id
       and e.deleted_at is null
       and e.voided_at is null
       and s.state = 'SUBMITTED'
     order by e.entry_id asc
  loop
    v_linked := public.worker_identity__internal_auto_link_worker_account_entry(v_eid);
    if coalesce(v_linked, false) then
      v_auto_links_created := v_auto_links_created + 1;
    end if;
  end loop;

  insert into public.worker_account_events (
    worker_account_id, entry_id, event_type, actor_auth_subject, actor_app_user_id,
    cccd_masked, payload, created_at
  ) values (
    v_wa.worker_account_id,
    null,
    'PROVISION_FINALIZED',
    p_auth_subject,
    p_actor_app_user_id,
    v_cccd_masked,
    pg_catalog.jsonb_build_object(
      'app_user_id', v_app_user.app_user_id,
      'worker_id', v_worker_id,
      'worker_code', v_wp.worker_code,
      'auto_links_created_count', v_auto_links_created
    ),
    v_now
  );

  v_result := pg_catalog.jsonb_build_object(
    'worker_account_id', v_wa.worker_account_id,
    'worker_id', v_worker_id,
    'worker_code', v_wp.worker_code,
    'login_username', v_wa.login_username,
    'profile_version', v_wp.version,
    'identity_status', v_wp.identity_status,
    'app_user_id', v_app_user.app_user_id,
    'auth_subject', p_created_auth_subject,
    'cccd_masked', v_cccd_masked,
    'cccd_last4', v_wa.cccd_last4,
    'display_name', v_wa.display_name,
    'account_state', v_wa.account_state,
    'must_change_password', v_wa.must_change_password,
    'activated_at', v_wa.activated_at,
    'version', v_wa.version,
    'revision_id', v_revision_id,
    'intent_id', p_intent_id,
    'auto_links_created_count', v_auto_links_created,
    'resumed', false
  );

  perform public.direct_entry_idempotency_finish(
    p_actor_app_user_id, 'worker_account_provision_profile_finalize', p_idempotency_key, v_result
  );
  return v_result;
end;
$function$;

revoke all on function public.worker_account_provision_profile_finalize(uuid, uuid, uuid, uuid, uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_account_provision_profile_finalize(uuid, uuid, uuid, uuid, uuid, uuid, text)
  to service_role;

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
      'login_username', v_wa.login_username,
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
  v_peek_entry record;
  v_peek_worker_id uuid := null;
  v_peek_cccd text := null;
  v_entry public.direct_entries%rowtype;
  v_submission_state text;
  v_worker_id uuid := null;
  v_wp public.worker_profiles%rowtype;
  v_has_wp boolean := false;
  v_cccd text := null;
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

  select e.entry_id, e.worker_id, e.worker_details
    into v_peek_entry
    from public.direct_entries e
   where e.entry_id = p_entry_id;

  if not found then
    raise exception 'ENTRY_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_peek_entry.worker_id is not null then
    v_peek_worker_id := public.worker_identity__internal_resolve_canonical_worker_id(v_peek_entry.worker_id);
    if v_peek_worker_id is not null then
      select case
               when wp.national_id_kind = 'CCCD_12'
                 then public.worker_account__internal_normalize_cccd(wp.national_id_normalized)
               else null
             end
        into v_peek_cccd
        from public.worker_profiles wp
       where wp.worker_id = v_peek_worker_id
         and wp.merged_into_worker_id is null;
    end if;
  end if;
  if v_peek_cccd is null and v_peek_entry.worker_details->'national_id'->>'state' = 'provided' then
    v_peek_cccd := public.worker_account__internal_normalize_cccd(
      v_peek_entry.worker_details->'national_id'->>'value'
    );
  end if;

  if v_peek_worker_id is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('worker_identity_profile:' || v_peek_worker_id::text, 0)
    );
  end if;
  if v_peek_cccd is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('worker_cccd:' || v_peek_cccd, 0)
    );
    perform public.worker_identity__internal_lock_cccds(array[v_peek_cccd]);
  end if;

  if v_peek_worker_id is not null then
    select wp.*
      into v_wp
      from public.worker_profiles wp
     where wp.worker_id = v_peek_worker_id
     for update;
    v_has_wp := found and v_wp.merged_into_worker_id is null;
  end if;

  if v_peek_worker_id is not null or v_peek_cccd is not null then
    perform 1
      from public.worker_accounts wa
     where (v_peek_worker_id is not null and wa.worker_id = v_peek_worker_id)
        or (v_peek_cccd is not null and wa.cccd_normalized = v_peek_cccd)
     order by wa.worker_account_id asc
     for update;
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

  if v_entry.worker_id is not null then
    v_worker_id := public.worker_identity__internal_resolve_canonical_worker_id(v_entry.worker_id);
  end if;
  if v_worker_id is distinct from v_peek_worker_id then
    raise exception 'VERSION_CONFLICT' using errcode = 'PT409';
  end if;

  v_reasons := public.worker_account__internal_entry_reconciliation_reasons(p_entry_id);
  if coalesce(pg_catalog.array_length(v_reasons, 1), 0) > 0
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

  if not v_has_wp then
    raise exception 'WORKER_RECONCILIATION_REQUIRED'
      using errcode = 'PT409',
            detail = pg_catalog.jsonb_build_object('reasons', array['PROFILE_NOT_LINKED'])::text;
  end if;

  v_cccd := case
    when v_wp.national_id_kind = 'CCCD_12'
      then public.worker_account__internal_normalize_cccd(v_wp.national_id_normalized)
    else null
  end;
  if v_cccd is null then
    raise exception 'WORKER_CCCD_INVALID' using errcode = '22023';
  end if;
  if v_cccd is distinct from v_peek_cccd then
    raise exception 'VERSION_CONFLICT' using errcode = 'PT409';
  end if;

  v_cccd_masked := public.worker_account__internal_mask_cccd(v_cccd);
  v_display_name := coalesce(
    nullif(pg_catalog.btrim(v_wp.display_name), ''),
    nullif(pg_catalog.btrim(v_entry.worker_details->>'display_name'), ''),
    v_entry.employee_code
  );

  select l.*
    into v_existing_link
    from public.worker_account_entry_links l
   where l.entry_id = p_entry_id
     and l.link_state = 'VERIFIED'
   for update;

  select wa.*
    into v_wa
    from public.worker_accounts wa
   where wa.worker_id = v_worker_id
      or wa.cccd_normalized = v_cccd
   order by (wa.worker_id = v_worker_id) desc, wa.worker_account_id asc
   limit 1
   for update;

  if found then
    if v_wa.worker_id is not null and v_wa.worker_id is distinct from v_worker_id then
      raise exception 'WORKER_RECONCILIATION_REQUIRED'
        using errcode = 'PT409',
              detail = pg_catalog.jsonb_build_object('reasons', array['ACCOUNT_MAPPING_REVIEW_REQUIRED'])::text;
    end if;

    if v_wa.account_state = 'LOCKED' then
      raise exception 'WORKER_ACCOUNT_LOCKED' using errcode = 'PT409';
    end if;

    if v_wa.account_state = 'ACTIVE' then
      if v_existing_link.link_id is not null then
        raise exception 'WORKER_ACCOUNT_ALREADY_PROVISIONED' using errcode = 'PT409';
      end if;

      if v_wa.worker_id is null then
        update public.worker_accounts
           set worker_id = v_worker_id,
               version = version + 1
         where worker_account_id = v_wa.worker_account_id
         returning * into v_wa;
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
          'worker_id', v_worker_id,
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
        'worker_id', v_worker_id,
        'worker_code', v_wp.worker_code,
        'login_username', v_wa.login_username,
        'profile_version', v_wp.version,
        'identity_status', v_wp.identity_status,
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
            'worker_id', v_worker_id,
            'worker_code', v_wp.worker_code,
            'login_username', v_wa.login_username,
            'profile_version', v_wp.version,
            'identity_status', v_wp.identity_status,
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
    worker_id,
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
    v_worker_id,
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
      'worker_id', v_worker_id,
      'worker_code', v_wp.worker_code,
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
    array['provision_intent_id', 'worker_id']
  );

  v_result := pg_catalog.jsonb_build_object(
    'mode', 'PROVISION_AUTH',
    'internal_login_code', v_wa.internal_login_code,
    'auth_email', v_auth_email,
    'intent_id', v_intent.intent_id,
    'intent_token', v_intent.intent_token,
    'worker_account_id', v_wa.worker_account_id,
    'worker_id', v_worker_id,
    'worker_code', v_wp.worker_code,
    'login_username', v_wa.login_username,
    'profile_version', v_wp.version,
    'identity_status', v_wp.identity_status,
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
  v_peek_entry record;
  v_peek_worker_id uuid := null;
  v_peek_cccd text := null;
  v_entry public.direct_entries%rowtype;
  v_submission_state text;
  v_worker_id uuid := null;
  v_wp public.worker_profiles%rowtype;
  v_has_wp boolean := false;
  v_cccd text;
  v_cccd_masked text;
  v_reasons text[];
  v_intent public.direct_entry_account_operation_intents%rowtype;
  v_wa public.worker_accounts%rowtype;
  v_app_user public.direct_entry_app_users%rowtype;
  v_link public.worker_account_entry_links%rowtype;
  v_revision_id uuid := null;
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

  select e.entry_id, e.worker_id, e.worker_details
    into v_peek_entry
    from public.direct_entries e
   where e.entry_id = p_entry_id;

  if not found then
    raise exception 'ENTRY_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_peek_entry.worker_id is not null then
    v_peek_worker_id := public.worker_identity__internal_resolve_canonical_worker_id(v_peek_entry.worker_id);
    if v_peek_worker_id is not null then
      select case
               when wp.national_id_kind = 'CCCD_12'
                 then public.worker_account__internal_normalize_cccd(wp.national_id_normalized)
               else null
             end
        into v_peek_cccd
        from public.worker_profiles wp
       where wp.worker_id = v_peek_worker_id
         and wp.merged_into_worker_id is null;
    end if;
  end if;
  if v_peek_cccd is null and v_peek_entry.worker_details->'national_id'->>'state' = 'provided' then
    v_peek_cccd := public.worker_account__internal_normalize_cccd(
      v_peek_entry.worker_details->'national_id'->>'value'
    );
  end if;

  if v_peek_worker_id is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('worker_identity_profile:' || v_peek_worker_id::text, 0)
    );
  end if;
  if v_peek_cccd is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('worker_cccd:' || v_peek_cccd, 0)
    );
    perform public.worker_identity__internal_lock_cccds(array[v_peek_cccd]);
  end if;

  if v_peek_worker_id is not null then
    select wp.*
      into v_wp
      from public.worker_profiles wp
     where wp.worker_id = v_peek_worker_id
     for update;
    v_has_wp := found and v_wp.merged_into_worker_id is null;
  end if;

  v_intent := public.direct_entry_lock_account_operation(p_intent_id);

  select wa.*
    into v_wa
    from public.worker_accounts wa
   where wa.provision_intent_id = p_intent_id
   for update;

  if not found then
    raise exception 'WORKER_ACCOUNT_NOT_FOUND' using errcode = 'P0002';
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

  if v_entry.worker_id is not null then
    v_worker_id := public.worker_identity__internal_resolve_canonical_worker_id(v_entry.worker_id);
  end if;
  if v_worker_id is distinct from v_peek_worker_id then
    raise exception 'VERSION_CONFLICT' using errcode = 'PT409';
  end if;

  v_reasons := public.worker_account__internal_entry_reconciliation_reasons(p_entry_id);
  if coalesce(pg_catalog.array_length(v_reasons, 1), 0) > 0 then
    raise exception 'WORKER_RECONCILIATION_REQUIRED'
      using errcode = 'PT409',
            detail = pg_catalog.jsonb_build_object('reasons', v_reasons)::text;
  end if;

  if not v_has_wp then
    raise exception 'WORKER_RECONCILIATION_REQUIRED'
      using errcode = 'PT409',
            detail = pg_catalog.jsonb_build_object('reasons', array['PROFILE_NOT_LINKED'])::text;
  end if;

  v_cccd := case
    when v_wp.national_id_kind = 'CCCD_12'
      then public.worker_account__internal_normalize_cccd(v_wp.national_id_normalized)
    else null
  end;
  if v_cccd is null then
    raise exception 'WORKER_CCCD_INVALID' using errcode = '22023';
  end if;
  if v_cccd is distinct from v_peek_cccd then
    raise exception 'VERSION_CONFLICT' using errcode = 'PT409';
  end if;
  v_cccd_masked := public.worker_account__internal_mask_cccd(v_cccd);

  if v_wa.worker_id is not null and v_wa.worker_id is distinct from v_worker_id then
    raise exception 'WORKER_ACCOUNT_PROFILE_MISMATCH' using errcode = 'PT409';
  end if;
  if v_wa.cccd_normalized <> v_cccd then
    raise exception 'WORKER_CCCD_MISMATCH' using errcode = 'PT409';
  end if;

  if v_wa.account_state = 'ACTIVE'
     and v_wa.app_user_id is not null
     and v_intent.state = 'APPLIED'
     and v_intent.intent_token = p_intent_token
     and v_intent.auth_subject = p_created_auth_subject then
    if v_wa.worker_id is null then
      update public.worker_accounts
         set worker_id = v_worker_id,
             version = version + 1
       where worker_account_id = v_wa.worker_account_id
       returning * into v_wa;
    end if;

    select l.*
      into v_link
      from public.worker_account_entry_links l
     where l.entry_id = p_entry_id
       and l.worker_account_id = v_wa.worker_account_id
       and l.link_state = 'VERIFIED'
     limit 1;

    if not found and not exists (
      select 1
        from public.worker_account_entry_links l
       where l.entry_id = p_entry_id
         and (l.link_state in ('VERIFIED', 'NEEDS_RECONCILIATION', 'REVOKED') or l.revoked_at is not null)
    ) then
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
    end if;

    v_result := pg_catalog.jsonb_build_object(
      'worker_account_id', v_wa.worker_account_id,
      'worker_id', v_worker_id,
      'worker_code', v_wp.worker_code,
      'login_username', v_wa.login_username,
      'profile_version', v_wp.version,
      'identity_status', v_wp.identity_status,
      'app_user_id', v_wa.app_user_id,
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
      'revision_id', null,
      'intent_id', p_intent_id,
      'resumed', true
    );

    perform public.direct_entry_idempotency_finish(
      p_actor_app_user_id, 'worker_account_provision_finalize', p_idempotency_key, v_result
    );
    return v_result;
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
    array['app_user_id', 'worker_id', 'account_state', 'activated_at'], v_revision_id
  );

  update public.direct_entry_account_operation_intents
     set state = 'APPLIED',
         resolved_at = v_now,
         updated_at = v_now,
         auth_subject = p_created_auth_subject,
         account_ref = v_app_user.app_user_id
   where intent_id = p_intent_id;

  update public.worker_accounts
     set worker_id = v_worker_id,
         app_user_id = v_app_user.app_user_id,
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
      'worker_id', v_worker_id,
      'link_id', v_link.link_id,
      'entry_version', v_entry.version
    ),
    v_now
  );

  v_result := pg_catalog.jsonb_build_object(
    'worker_account_id', v_wa.worker_account_id,
    'worker_id', v_worker_id,
    'worker_code', v_wp.worker_code,
    'login_username', v_wa.login_username,
    'profile_version', v_wp.version,
    'identity_status', v_wp.identity_status,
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

-- =============================================================================
-- 6. Directory Filter: Replace worker_identity_list_workers_filtered (17 -> 18 args)
-- =============================================================================

drop function public.worker_identity_list_workers_filtered(
  uuid, text, uuid, text, text, text, integer, date, uuid, text, text, date, date, text, text, boolean, boolean
);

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
         or (
           acc_cccd.resolved_cccd is not null
           and acc_wa.account_state in ('ACTIVE', 'LOCKED')
         )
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
                     'cccd_locked', l.is_linked
                   ) || case
                     when v_can_provision then pg_catalog.jsonb_build_object(
                       'worker_account_state', case
                         when c.resolved_cccd is null then 'MISSING_CCCD'
                         when wa.account_state in ('ACTIVE', 'LOCKED') then 'EXISTS'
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

commit;

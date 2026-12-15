-- =============================================================================
-- Migration #349: CRM Push Notification Devices (FCM/APNs) & Cross-Device Inbox
-- Read Watermarks (append-only forward migration)
--
-- Scope:
--   1. Table `public.user_push_devices` (`ENABLE` + `FORCE ROW LEVEL SECURITY`,
--      0 table grants to `public, anon, authenticated, service_role`).
--   2. Table `public.crm_inbox_read_watermarks` (`ENABLE` + `FORCE ROW LEVEL SECURITY`,
--      0 table grants to `public, anon, authenticated, service_role`).
--   3. Internal helpers (`__internal_*`, 0 EXECUTE grants).
--   4. 5 new `SECURITY DEFINER` RPCs (`service_role` EXECUTE ONLY, locked
--      `search_path = pg_catalog, public`):
--        - `public.push_device_upsert_v1`
--        - `public.push_device_delete_v1`
--        - `public.push_device_deactivate_tokens_internal_v1`
--        - `public.crm_inbox_mark_conversation_read_v1`
--        - `public.crm_inbox_resolve_push_targets_internal_v1`
--   5. Update `public.crm_list_conversations_v1` (preserving exact signature,
--      JSON keys, and `sla_breached` semantics) to compute per-actor
--      `unread_count` after subtracting `crm_inbox_read_watermarks`.
--   6. Fail-closed inline `$postcheck$`.
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Tables (ENABLE + FORCE RLS, ZERO Table Grants)
-- =============================================================================

create table public.user_push_devices (
  device_registration_id uuid primary key default gen_random_uuid(),
  app_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete cascade,
  platform text not null
    constraint user_push_devices_platform_chk check (platform in ('android_fcm', 'ios_apns')),
  device_id text not null
    constraint user_push_devices_device_id_chk check (
      pg_catalog.char_length(pg_catalog.btrim(device_id)) between 8 and 128
      and device_id = pg_catalog.btrim(device_id)
      and device_id !~ '[\x00-\x1F\x7F]'
    ),
  push_token text not null
    constraint user_push_devices_push_token_chk check (
      pg_catalog.char_length(pg_catalog.btrim(push_token)) between 32 and 512
      and push_token = pg_catalog.btrim(push_token)
      and push_token !~ '[\s\x00-\x1F\x7F]'
    ),
  apns_environment text not null default 'production'
    constraint user_push_devices_apns_env_chk check (apns_environment in ('production', 'sandbox')),
  app_bundle_id text null
    constraint user_push_devices_bundle_id_chk check (
      app_bundle_id is null
      or (
        pg_catalog.char_length(pg_catalog.btrim(app_bundle_id)) between 1 and 200
        and app_bundle_id = pg_catalog.btrim(app_bundle_id)
        and app_bundle_id !~ '[\x00-\x1F\x7F]'
      )
    ),
  app_version text null
    constraint user_push_devices_app_version_chk check (
      app_version is null
      or (
        pg_catalog.char_length(pg_catalog.btrim(app_version)) between 1 and 64
        and app_version = pg_catalog.btrim(app_version)
        and app_version !~ '[\x00-\x1F\x7F]'
      )
    ),
  active boolean not null default true,
  last_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index user_push_devices_user_platform_device_uidx
  on public.user_push_devices (app_user_id, platform, device_id);

create index user_push_devices_platform_token_idx
  on public.user_push_devices (platform, push_token);

create index user_push_devices_active_user_idx
  on public.user_push_devices (app_user_id)
  where active = true;

create trigger user_push_devices_set_updated_at
  before update on public.user_push_devices
  for each row execute function public.set_updated_at();

alter table public.user_push_devices enable row level security;
alter table public.user_push_devices force row level security;
revoke all on table public.user_push_devices from public, anon, authenticated, service_role;

create table public.crm_inbox_read_watermarks (
  app_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete cascade,
  conversation_id uuid not null
    references public.crm_conversations(conversation_id) on delete cascade,
  read_through_at timestamptz not null,
  updated_at timestamptz not null default now(),
  primary key (app_user_id, conversation_id)
);

create index crm_inbox_read_watermarks_conv_idx
  on public.crm_inbox_read_watermarks (conversation_id);

create trigger crm_inbox_read_watermarks_set_updated_at
  before update on public.crm_inbox_read_watermarks
  for each row execute function public.set_updated_at();

alter table public.crm_inbox_read_watermarks enable row level security;
alter table public.crm_inbox_read_watermarks force row level security;
revoke all on table public.crm_inbox_read_watermarks from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 2: Internal Helpers (ZERO execute grants)
-- =============================================================================

create or replace function public.push_device__internal_assert_active_hrp_actor(
  p_auth_subject text,
  p_app_user_id uuid
)
returns uuid
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth_subject_trimmed text := pg_catalog.btrim(coalesce(p_auth_subject, ''));
  v_auth_subject uuid;
  v_user public.direct_entry_app_users%rowtype;
begin
  if p_app_user_id is null
     or v_auth_subject_trimmed !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception 'PUSH_FORBIDDEN' using errcode = '42501';
  end if;

  v_auth_subject := v_auth_subject_trimmed::uuid;

  select u.*
    into v_user
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id
     and u.auth_subject = v_auth_subject;

  if not found
     or not coalesce(v_user.enabled, false)
     or public.partner__internal_is_partner_app_user(p_app_user_id)
     or public.worker_account__internal_is_worker_app_user(p_app_user_id)
     or exists (select 1 from public.partner_accounts pa where pa.app_user_id = p_app_user_id)
     or exists (select 1 from public.worker_accounts wa where wa.app_user_id = p_app_user_id)
     or public.direct_entry_authz__internal_is_external_account(p_app_user_id) then
    raise exception 'PUSH_FORBIDDEN' using errcode = '42501';
  end if;

  perform public.direct_entry_assert_actor_mapping(v_auth_subject, p_app_user_id);

  return v_auth_subject;
end;
$function$;

revoke all on function public.push_device__internal_assert_active_hrp_actor(text, uuid)
  from public, anon, authenticated, service_role;

create or replace function public.crm__internal_effective_unread_count(
  p_raw_unread integer,
  p_read_through_at timestamptz,
  p_conversation_id uuid,
  p_last_customer_message_at timestamptz,
  p_last_message_at timestamptz
)
returns integer
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select case
    when coalesce(p_raw_unread, 0) <= 0 then 0
    when p_read_through_at is null then p_raw_unread
    when p_last_customer_message_at is not null and p_read_through_at >= p_last_customer_message_at then 0
    when p_last_customer_message_at is null and p_last_message_at is not null and p_read_through_at >= p_last_message_at then 0
    else least(
      p_raw_unread,
      (
        select pg_catalog.count(*)::integer
          from public.crm_conversation_messages cm
         where cm.conversation_id = p_conversation_id
           and cm.sender_kind = 'INBOUND_CUSTOMER'
           and cm.created_at > p_read_through_at
      )
    )
  end;
$function$;

revoke all on function public.crm__internal_effective_unread_count(integer, timestamptz, uuid, timestamptz, timestamptz)
  from public, anon, authenticated, service_role;

create or replace function public.crm__internal_count_unread_conversations_for_user(
  p_app_user_id uuid,
  p_can_manage boolean
)
returns integer
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  with scoped as (
    select cv.conversation_id,
           cv.unread_count as raw_unread_count,
           cv.last_customer_message_at,
           cv.last_message_at,
           w.read_through_at
      from public.crm_conversations cv
      left join lateral (
        select c0.care_cycle_id,
               c0.queue_state,
               c0.assigned_app_user_id,
               coalesce(c0.archived_to_stop_care, false) as archived_to_stop_care
          from public.crm_care_cycles c0
         where c0.contact_id = cv.contact_id
           and (
             c0.queue_state in ('ASSIGNED', 'QUEUED')
             or c0.care_cycle_id = cv.care_cycle_id
           )
         order by (c0.queue_state in ('ASSIGNED', 'QUEUED')) desc,
                  (c0.care_cycle_id = cv.care_cycle_id) desc,
                  c0.created_at desc
         limit 1
      ) c on true
      left join public.crm_inbox_read_watermarks w
        on w.app_user_id = p_app_user_id
       and w.conversation_id = cv.conversation_id
     where cv.unread_count > 0
       and (
         (
           c.care_cycle_id is not null
           and c.queue_state = 'ASSIGNED'
           and c.assigned_app_user_id = p_app_user_id
           and not coalesce(c.archived_to_stop_care, false)
         )
         or (
           coalesce(p_can_manage, false)
           and not coalesce(c.archived_to_stop_care, false)
           and not (c.care_cycle_id is not null and c.queue_state = 'ASSIGNED')
           and (
             c.queue_state = 'QUEUED'
             or cv.needs_human_attention = true
             or (
               cv.handover_mode = 'HUMAN_TALKING'
               and cv.human_active_until is not null
               and cv.human_active_until > pg_catalog.clock_timestamp()
             )
           )
         )
       )
  )
  select pg_catalog.count(*)::integer
    from scoped s
   where public.crm__internal_effective_unread_count(
           s.raw_unread_count,
           s.read_through_at,
           s.conversation_id,
           s.last_customer_message_at,
           s.last_message_at
         ) > 0;
$function$;

revoke all on function public.crm__internal_count_unread_conversations_for_user(uuid, boolean)
  from public, anon, authenticated, service_role;

create or replace function public.crm__internal_scrub_push_text(
  p_text text,
  p_max_len integer default 120
)
returns text
language sql
immutable
set search_path = pg_catalog
as $function$
  select case
    when p_text is null then null
    else nullif(
      pg_catalog.left(
        pg_catalog.btrim(
          pg_catalog.regexp_replace(
            pg_catalog.regexp_replace(
              pg_catalog.regexp_replace(
                pg_catalog.regexp_replace(
                  pg_catalog.regexp_replace(p_text, '[\x00-\x1F\x7F]+', ' ', 'g'),
                  '(?<![0-9])[0-9]{9,}(?![0-9])',
                  '***',
                  'g'
                ),
                '(?<![0-9])(?:\(\s*\+?84\s*\)|\+?84|\(\s*0\s*\)|0)(?:[\s.\-()]{0,2}[35789](?:[\s.\-()]{0,2}[0-9]){8}|[\s.\-()]{0,2}2(?:[\s.\-()]{0,2}[0-9]){9})(?![0-9])',
                '***',
                'g'
              ),
              '(?<![0-9])0(?:[\s.\-]?[0-9]){11}(?![0-9])',
              '***',
              'g'
            ),
            '\s+',
            ' ',
            'g'
          )
        ),
        greatest(1, coalesce(p_max_len, 120))
      ),
      ''
    )
  end;
$function$;

revoke all on function public.crm__internal_scrub_push_text(text, integer)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 3: Push Device & Read Watermark Public RPCs (service_role ONLY)
-- =============================================================================

-- 3.1 push_device_upsert_v1
create or replace function public.push_device_upsert_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_platform text,
  p_device_id text,
  p_push_token text,
  p_apns_environment text default 'production',
  p_app_bundle_id text default null,
  p_app_version text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_platform text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_platform, '')));
  v_device_id text := pg_catalog.btrim(coalesce(p_device_id, ''));
  v_push_token text := pg_catalog.btrim(coalesce(p_push_token, ''));
  v_apns_env text := pg_catalog.lower(pg_catalog.btrim(coalesce(nullif(p_apns_environment, ''), 'production')));
  v_bundle_id text := nullif(pg_catalog.btrim(coalesce(p_app_bundle_id, '')), '');
  v_app_version text := nullif(pg_catalog.btrim(coalesce(p_app_version, '')), '');
  v_row public.user_push_devices%rowtype;
begin
  perform public.push_device__internal_assert_active_hrp_actor(p_auth_subject, p_app_user_id);

  if v_platform not in ('android_fcm', 'ios_apns') then
    raise exception 'PUSH_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if pg_catalog.char_length(v_device_id) not between 8 and 128 or v_device_id ~ '[\x00-\x1F\x7F]' then
    raise exception 'PUSH_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if pg_catalog.char_length(v_push_token) not between 32 and 512 or v_push_token ~ '[\s\x00-\x1F\x7F]' then
    raise exception 'PUSH_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_apns_env not in ('production', 'sandbox') then
    raise exception 'PUSH_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_bundle_id is not null and (pg_catalog.char_length(v_bundle_id) > 200 or v_bundle_id ~ '[\x00-\x1F\x7F]') then
    raise exception 'PUSH_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_app_version is not null and (pg_catalog.char_length(v_app_version) > 64 or v_app_version ~ '[\x00-\x1F\x7F]') then
    raise exception 'PUSH_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  -- Prevent cross-account push leaks and duplicate physical tokens when switching accounts or reinstalling.
  delete from public.user_push_devices d
   where d.platform = v_platform
     and d.push_token = v_push_token
     and (d.app_user_id <> p_app_user_id or d.device_id <> v_device_id);

  insert into public.user_push_devices (
    app_user_id,
    platform,
    device_id,
    push_token,
    apns_environment,
    app_bundle_id,
    app_version,
    active,
    last_seen_at,
    created_at,
    updated_at
  ) values (
    p_app_user_id,
    v_platform,
    v_device_id,
    v_push_token,
    v_apns_env,
    v_bundle_id,
    v_app_version,
    true,
    v_now,
    v_now,
    v_now
  )
  on conflict (app_user_id, platform, device_id) do update
    set push_token = excluded.push_token,
        apns_environment = excluded.apns_environment,
        app_bundle_id = excluded.app_bundle_id,
        app_version = excluded.app_version,
        active = true,
        last_seen_at = v_now,
        updated_at = v_now
  returning * into v_row;

  return pg_catalog.jsonb_build_object(
    'device_registration_id', v_row.device_registration_id,
    'platform', v_row.platform,
    'device_id', v_row.device_id,
    'apns_environment', v_row.apns_environment,
    'app_bundle_id', v_row.app_bundle_id,
    'app_version', v_row.app_version,
    'active', v_row.active,
    'last_seen_at', public.crm__internal_iso_utc(v_row.last_seen_at),
    'updated_at', public.crm__internal_iso_utc(v_row.updated_at)
  );
end;
$function$;

revoke all on function public.push_device_upsert_v1(text, uuid, text, text, text, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.push_device_upsert_v1(text, uuid, text, text, text, text, text, text)
  to service_role;

-- 3.2 push_device_delete_v1
create or replace function public.push_device_delete_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_platform text,
  p_device_id text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_platform text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_platform, '')));
  v_device_id text := pg_catalog.btrim(coalesce(p_device_id, ''));
  v_deleted integer := 0;
begin
  perform public.push_device__internal_assert_active_hrp_actor(p_auth_subject, p_app_user_id);

  if v_platform not in ('android_fcm', 'ios_apns') then
    raise exception 'PUSH_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if pg_catalog.char_length(v_device_id) not between 8 and 128 or v_device_id ~ '[\x00-\x1F\x7F]' then
    raise exception 'PUSH_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  delete from public.user_push_devices d
   where d.app_user_id = p_app_user_id
     and d.platform = v_platform
     and d.device_id = v_device_id;

  get diagnostics v_deleted = row_count;

  return pg_catalog.jsonb_build_object(
    'deleted', (v_deleted > 0),
    'deleted_count', v_deleted,
    'platform', v_platform,
    'device_id', v_device_id
  );
end;
$function$;

revoke all on function public.push_device_delete_v1(text, uuid, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.push_device_delete_v1(text, uuid, text, text)
  to service_role;

-- 3.3 push_device_deactivate_tokens_internal_v1
create or replace function public.push_device_deactivate_tokens_internal_v1(
  p_tokens text[]
)
returns integer
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_updated integer := 0;
begin
  if p_tokens is null or coalesce(pg_catalog.cardinality(p_tokens), 0) = 0 then
    return 0;
  end if;

  update public.user_push_devices d
     set active = false,
         updated_at = pg_catalog.clock_timestamp()
   where d.active = true
     and d.push_token = any(p_tokens);

  get diagnostics v_updated = row_count;
  return v_updated;
end;
$function$;

revoke all on function public.push_device_deactivate_tokens_internal_v1(text[])
  from public, anon, authenticated, service_role;
grant execute on function public.push_device_deactivate_tokens_internal_v1(text[])
  to service_role;

-- 3.4 crm_inbox_mark_conversation_read_v1
create or replace function public.crm_inbox_mark_conversation_read_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_conversation_id uuid,
  p_read_through_at timestamptz default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth_subject uuid;
  v_access jsonb;
  v_can_operate boolean := false;
  v_can_manage boolean := false;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_conv public.crm_conversations%rowtype;
  v_cycle public.crm_care_cycles%rowtype;
  v_cycle_found boolean := false;
  v_is_assigned_to_me boolean := false;
  v_max_read_at timestamptz;
  v_target_read_at timestamptz;
  v_final_read_at timestamptz;
  v_unread_count integer := 0;
begin
  v_auth_subject := public.push_device__internal_assert_active_hrp_actor(p_auth_subject, p_app_user_id);

  v_access := public.crm_resolve_actor_access(v_auth_subject, p_app_user_id);
  v_can_operate := coalesce((v_access->>'can_operate_leads')::boolean, false);
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  if not v_can_operate then
    raise exception 'CRM_FORBIDDEN' using errcode = '42501';
  end if;

  if p_conversation_id is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  select cv.*
    into v_conv
    from public.crm_conversations cv
   where cv.conversation_id = p_conversation_id;

  if not found then
    raise exception 'CONVERSATION_NOT_FOUND' using errcode = 'P0002';
  end if;

  select c.*
    into v_cycle
    from public.crm_care_cycles c
   where c.contact_id = v_conv.contact_id
     and (
       c.queue_state in ('ASSIGNED', 'QUEUED')
       or c.care_cycle_id = v_conv.care_cycle_id
     )
   order by (c.queue_state in ('ASSIGNED', 'QUEUED')) desc,
            (c.care_cycle_id = v_conv.care_cycle_id) desc,
            c.created_at desc
   limit 1;
  v_cycle_found := found;

  v_is_assigned_to_me := (
    v_cycle_found
    and v_cycle.queue_state = 'ASSIGNED'
    and not coalesce(v_cycle.archived_to_stop_care, false)
    and v_cycle.assigned_app_user_id = p_app_user_id
  );

  if not v_can_manage and not v_is_assigned_to_me then
    raise exception 'CRM_FORBIDDEN' using errcode = '42501';
  end if;

  v_max_read_at := greatest(
    v_now,
    v_conv.last_message_at,
    coalesce(v_conv.last_customer_message_at, v_conv.last_message_at)
  );

  if p_read_through_at is null then
    v_target_read_at := coalesce(
      greatest(v_conv.last_message_at, coalesce(v_conv.last_customer_message_at, v_conv.last_message_at)),
      v_now
    );
  else
    v_target_read_at := least(p_read_through_at, v_max_read_at);
  end if;

  insert into public.crm_inbox_read_watermarks (
    app_user_id,
    conversation_id,
    read_through_at,
    updated_at
  ) values (
    p_app_user_id,
    v_conv.conversation_id,
    v_target_read_at,
    v_now
  )
  on conflict (app_user_id, conversation_id) do update
    set read_through_at = greatest(public.crm_inbox_read_watermarks.read_through_at, excluded.read_through_at),
        updated_at = v_now
  returning read_through_at into v_final_read_at;

  v_unread_count := public.crm__internal_count_unread_conversations_for_user(p_app_user_id, v_can_manage);

  return pg_catalog.jsonb_build_object(
    'conversation_id', v_conv.conversation_id,
    'read_through_at', public.crm__internal_iso_utc(v_final_read_at),
    'unread_count', coalesce(v_unread_count, 0)
  );
end;
$function$;

revoke all on function public.crm_inbox_mark_conversation_read_v1(text, uuid, uuid, timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_inbox_mark_conversation_read_v1(text, uuid, uuid, timestamptz)
  to service_role;

-- 3.5 crm_inbox_resolve_push_targets_internal_v1
create or replace function public.crm_inbox_resolve_push_targets_internal_v1(
  p_conversation_id uuid,
  p_event_type text,
  p_actor_app_user_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_event_type text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_event_type, '')));
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_conv public.crm_conversations%rowtype;
  v_account public.crm_channel_accounts%rowtype;
  v_cycle public.crm_care_cycles%rowtype;
  v_cycle_found boolean := false;
  v_is_assigned_open boolean := false;
  v_assigned_user_id uuid := null;
  v_effective_handover_mode text := 'BOT_ACTIVE';
  v_window_open boolean := false;
  v_should_alert_managers boolean := false;
  v_targets jsonb := '[]'::jsonb;
begin
  if p_conversation_id is null
     or v_event_type not in ('crm_inbox_message', 'crm_inbox_assigned', 'crm_inbox_sync') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  select cv.*
    into v_conv
    from public.crm_conversations cv
   where cv.conversation_id = p_conversation_id;

  if not found then
    return pg_catalog.jsonb_build_object(
      'found', false,
      'event_type', v_event_type,
      'conversation', null,
      'targets', '[]'::jsonb
    );
  end if;

  select ca.*
    into v_account
    from public.crm_channel_accounts ca
   where ca.channel_account_id = v_conv.channel_account_id;

  select c.*
    into v_cycle
    from public.crm_care_cycles c
   where c.contact_id = v_conv.contact_id
     and (
       c.queue_state in ('ASSIGNED', 'QUEUED')
       or c.care_cycle_id = v_conv.care_cycle_id
     )
   order by (c.queue_state in ('ASSIGNED', 'QUEUED')) desc,
            (c.care_cycle_id = v_conv.care_cycle_id) desc,
            c.created_at desc
   limit 1;
  v_cycle_found := found;

  v_is_assigned_open := (
    v_cycle_found
    and v_cycle.queue_state = 'ASSIGNED'
    and v_cycle.assigned_app_user_id is not null
    and not coalesce(v_cycle.archived_to_stop_care, false)
  );
  v_assigned_user_id := case when v_is_assigned_open then v_cycle.assigned_app_user_id else null end;

  v_effective_handover_mode := case
    when v_conv.handover_mode = 'HUMAN_TALKING'
         and v_conv.human_active_until is not null
         and v_conv.human_active_until > v_now
      then 'HUMAN_TALKING'
    else 'BOT_ACTIVE'
  end;

  v_window_open := (
    (v_conv.window_free_until is not null and v_conv.window_free_until > v_now)
    or (v_conv.window_api_until is not null and v_conv.window_api_until > v_now)
  );

  v_should_alert_managers := (
    v_assigned_user_id is null
    and not coalesce(case when v_cycle_found then v_cycle.archived_to_stop_care else false end, false)
    and (
      v_conv.needs_human_attention = true
      or v_effective_handover_mode = 'HUMAN_TALKING'
      or (v_cycle_found and v_cycle.queue_state = 'QUEUED')
    )
  );

  with recipient_users as (
    select u.app_user_id,
           public.crm__internal_user_can_manage_crm(u.app_user_id) as can_manage,
           (v_is_assigned_open and v_window_open) as can_quick_reply
      from public.direct_entry_app_users u
     where v_event_type = 'crm_inbox_message'
       and v_assigned_user_id is not null
       and u.app_user_id = v_assigned_user_id
       and public.crm__internal_user_can_operate_leads(u.app_user_id)
       and not public.partner__internal_is_partner_app_user(u.app_user_id)
       and not public.worker_account__internal_is_worker_app_user(u.app_user_id)
    union all
    select u.app_user_id,
           true as can_manage,
           false as can_quick_reply
      from public.direct_entry_app_users u
     where v_event_type = 'crm_inbox_message'
       and v_should_alert_managers
       and u.enabled = true
       and exists (
         select 1
           from public.user_push_devices d0
          where d0.app_user_id = u.app_user_id
            and d0.active = true
       )
       and public.crm__internal_user_can_manage_crm(u.app_user_id)
       and not public.partner__internal_is_partner_app_user(u.app_user_id)
       and not public.worker_account__internal_is_worker_app_user(u.app_user_id)
    union all
    select u.app_user_id,
           public.crm__internal_user_can_manage_crm(u.app_user_id) as can_manage,
           (v_is_assigned_open and v_window_open) as can_quick_reply
      from public.direct_entry_app_users u
     where v_event_type = 'crm_inbox_assigned'
       and v_assigned_user_id is not null
       and (p_actor_app_user_id is null or v_assigned_user_id <> p_actor_app_user_id)
       and u.app_user_id = v_assigned_user_id
       and public.crm__internal_user_can_operate_leads(u.app_user_id)
       and not public.partner__internal_is_partner_app_user(u.app_user_id)
       and not public.worker_account__internal_is_worker_app_user(u.app_user_id)
    union all
    select u.app_user_id,
           public.crm__internal_user_can_manage_crm(u.app_user_id) as can_manage,
           false as can_quick_reply
      from public.direct_entry_app_users u
     where v_event_type = 'crm_inbox_sync'
       and p_actor_app_user_id is not null
       and u.app_user_id = p_actor_app_user_id
       and public.crm__internal_user_can_operate_leads(u.app_user_id)
       and not public.partner__internal_is_partner_app_user(u.app_user_id)
       and not public.worker_account__internal_is_worker_app_user(u.app_user_id)
  ),
  recipient_metrics as (
    select r.app_user_id,
           r.can_quick_reply,
           public.crm__internal_count_unread_conversations_for_user(r.app_user_id, r.can_manage) as unread_count,
           public.crm__internal_effective_unread_count(
             v_conv.unread_count,
             w.read_through_at,
             v_conv.conversation_id,
             v_conv.last_customer_message_at,
             v_conv.last_message_at
           ) as conversation_unread_count
      from recipient_users r
      left join public.crm_inbox_read_watermarks w
        on w.app_user_id = r.app_user_id
       and w.conversation_id = v_conv.conversation_id
  )
  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'app_user_id', d.app_user_id,
        'platform', d.platform,
        'device_id', d.device_id,
        'push_token', d.push_token,
        'apns_environment', d.apns_environment,
        'unread_count', rm.unread_count,
        'conversation_unread_count', rm.conversation_unread_count,
        'can_quick_reply', rm.can_quick_reply
      )
      order by d.app_user_id asc, d.platform asc, d.device_id asc
    ),
    '[]'::jsonb
  )
    into v_targets
    from recipient_metrics rm
    join public.user_push_devices d
      on d.app_user_id = rm.app_user_id
     and d.active = true;

  return pg_catalog.jsonb_build_object(
    'found', true,
    'event_type', v_event_type,
    'conversation', pg_catalog.jsonb_build_object(
      'conversation_id', v_conv.conversation_id,
      'care_cycle_id', coalesce(case when v_cycle_found then v_cycle.care_cycle_id else null end, v_conv.care_cycle_id),
      'channel_kind', v_account.channel_kind,
      'channel_display_name', v_account.display_name,
      'sender_name', coalesce(public.crm__internal_scrub_push_text(v_conv.external_display_name, 80), 'Khách hàng'),
      'last_message_preview', public.crm__internal_scrub_push_text(v_conv.last_message_preview, 120),
      'last_message_at', public.crm__internal_iso_utc(v_conv.last_message_at),
      'queue_state', case when v_cycle_found then v_cycle.queue_state else null end,
      'assigned_app_user_id', v_assigned_user_id,
      'needs_human_attention', v_conv.needs_human_attention,
      'effective_handover_mode', v_effective_handover_mode,
      'window_open', v_window_open
    ),
    'targets', v_targets
  );
end;
$function$;

revoke all on function public.crm_inbox_resolve_push_targets_internal_v1(uuid, text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_inbox_resolve_push_targets_internal_v1(uuid, text, uuid)
  to service_role;

-- =============================================================================
-- SECTION 4: Update crm_list_conversations_v1 to Subtract Actor Read Watermarks
-- (Preserves 100% of function signature, JSON keys, and sla_breached semantics)
-- =============================================================================

-- Updated from 20261211020000_crm_v1_resolve_user_display_name.sql:376-742
create or replace function public.crm_list_conversations_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_bucket text default null,
  p_channel_kind text default null,
  p_assigned_app_user_id uuid default null,
  p_only_sla_breached boolean default false,
  p_search text default null,
  p_page integer default 1,
  p_page_size integer default 20
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_can_manage boolean;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_sla_cutoff timestamptz := v_now - interval '10 minutes';
  v_bucket text := nullif(pg_catalog.upper(pg_catalog.btrim(p_bucket)), '');
  v_channel_kind text := nullif(pg_catalog.upper(pg_catalog.btrim(p_channel_kind)), '');
  v_search_folded text := nullif(public.crm__internal_fold_vietnamese(p_search), '');
  v_search_digits text := nullif(pg_catalog.regexp_replace(coalesce(p_search, ''), '[^0-9]+', '', 'g'), '');
  v_page integer := coalesce(p_page, 1);
  v_page_size integer := coalesce(p_page_size, 20);
  v_offset bigint;
  v_total_count integer := 0;
  v_total_pages integer := 0;
  v_items jsonb := '[]'::jsonb;
  v_bucket_counts jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  if v_channel_kind is not null and v_channel_kind not in ('ZALO_OA', 'FACEBOOK_PAGE') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_page < 1 or v_page_size not between 1 and 100 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if v_can_manage then
    v_bucket := coalesce(v_bucket, 'ALL');
    if v_bucket not in (
      'ALL', 'NEEDS_ASSIGNMENT', 'BOT_ACTIVE', 'HUMAN_ACTIVE',
      'CAPTURED_OR_CONVERTED', 'MY_ASSIGNED', 'CLAIMABLE_QUEUE'
    ) then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
  else
    v_bucket := coalesce(v_bucket, 'MY_ASSIGNED');
    if v_bucket not in ('MY_ASSIGNED', 'CLAIMABLE_QUEUE') then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
    if p_assigned_app_user_id is not null and p_assigned_app_user_id is distinct from p_app_user_id then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
  end if;

  v_offset := (v_page::bigint - 1) * v_page_size::bigint;

  with base as (
    select
      cv.conversation_id,
      cv.channel_account_id,
      ca.channel_kind,
      ca.display_name as channel_display_name,
      ca.external_account_id,
      cv.external_user_id,
      cv.external_display_name,
      cv.external_avatar_url,
      cv.contact_id,
      ct.full_name as contact_full_name,
      ct.full_name_folded,
      ct.do_not_contact,
      coalesce(c.care_cycle_id, cv.care_cycle_id) as care_cycle_id,
      c.queue_state,
      c.stage,
      c.assigned_app_user_id,
      c.assignment_origin,
      c.priority_reclaim_due_at,
      c.previous_assigned_app_user_id,
      c.last_reclaim_reason,
      c.reclaimed_to_pool_count,
      c.target_project_id,
      coalesce(c.archived_to_stop_care, false) as archived_to_stop_care,
      cv.has_phone,
      cv.inbound_turn_count,
      cv.needs_human_attention,
      cv.handover_mode,
      case
        when cv.handover_mode = 'HUMAN_TALKING'
             and cv.human_active_until is not null
             and cv.human_active_until > v_now
          then 'HUMAN_TALKING'
        else 'BOT_ACTIVE'
      end as effective_handover_mode,
      cv.human_active_until,
      cv.window_free_until,
      cv.window_api_until,
      (cv.window_free_until is not null and cv.window_free_until > v_now) as free_window_open,
      (cv.window_api_until is not null and cv.window_api_until > v_now) as api_window_open,
      public.crm__internal_effective_unread_count(
        cv.unread_count,
        rw.read_through_at,
        cv.conversation_id,
        cv.last_customer_message_at,
        cv.last_message_at
      ) as unread_count,
      cv.last_customer_message_at,
      cv.last_outbound_at,
      cv.first_agent_reply_at,
      cv.waiting_agent_reply_since,
      (
        cv.waiting_agent_reply_since is not null
        and cv.waiting_agent_reply_since <= v_sla_cutoff
        and coalesce(c.queue_state, 'OPEN') <> 'CLOSED'
      ) as sla_breached,
      cv.last_message_preview,
      cv.last_message_at,
      cv.version,
      (c.care_cycle_id is not null and c.queue_state = 'ASSIGNED' and not coalesce(c.archived_to_stop_care, false)) as is_assigned_open,
      (
        c.care_cycle_id is not null
        and c.queue_state = 'ASSIGNED'
        and c.assigned_app_user_id = p_app_user_id
        and not coalesce(c.archived_to_stop_care, false)
      ) as is_assigned_to_me,
      (
        not coalesce(c.archived_to_stop_care, false)
        and not (c.care_cycle_id is not null and c.queue_state = 'ASSIGNED')
        and (c.queue_state = 'QUEUED' or cv.needs_human_attention = true)
      ) as is_needs_assignment,
      (
        not coalesce(c.archived_to_stop_care, false)
        and not (c.care_cycle_id is not null and c.queue_state = 'ASSIGNED')
        and coalesce(c.queue_state, 'NONE') <> 'CLOSED'
        and not (
          cv.handover_mode = 'HUMAN_TALKING'
          and cv.human_active_until is not null
          and cv.human_active_until > v_now
        )
      ) as is_bot_active,
      (
        (c.care_cycle_id is not null and c.queue_state = 'ASSIGNED' and not coalesce(c.archived_to_stop_care, false))
        or (
          not coalesce(c.archived_to_stop_care, false)
          and cv.handover_mode = 'HUMAN_TALKING'
          and cv.human_active_until is not null
          and cv.human_active_until > v_now
        )
      ) as is_human_active,
      (cv.has_phone = true or c.stage = 'CONVERTED') as is_captured_or_converted
    from public.crm_conversations cv
    join public.crm_channel_accounts ca
      on ca.channel_account_id = cv.channel_account_id
    join public.crm_contacts ct
      on ct.contact_id = cv.contact_id
    left join public.crm_inbox_read_watermarks rw
      on rw.app_user_id = p_app_user_id
     and rw.conversation_id = cv.conversation_id
    left join lateral (
      select c0.*
        from public.crm_care_cycles c0
       where c0.contact_id = cv.contact_id
         and (
           c0.queue_state in ('ASSIGNED', 'QUEUED')
           or c0.care_cycle_id = cv.care_cycle_id
         )
       order by (c0.queue_state in ('ASSIGNED', 'QUEUED')) desc,
                (c0.care_cycle_id = cv.care_cycle_id) desc,
                c0.created_at desc
       limit 1
    ) c on true
   where (v_channel_kind is null or ca.channel_kind = v_channel_kind)
     and (
       v_can_manage
       or (
         c.care_cycle_id is not null
         and c.assigned_app_user_id = p_app_user_id
         and not coalesce(c.archived_to_stop_care, false)
       )
     )
  ),
  filtered as (
    select
      b.*,
      (not v_can_manage and not b.is_assigned_to_me) as must_mask
    from base b
    where (
            (v_bucket = 'ALL' and v_can_manage)
            or (v_bucket = 'NEEDS_ASSIGNMENT' and v_can_manage and b.is_needs_assignment)
            or (v_bucket = 'BOT_ACTIVE' and v_can_manage and b.is_bot_active)
            or (v_bucket = 'HUMAN_ACTIVE' and v_can_manage and b.is_human_active)
            or (v_bucket = 'CAPTURED_OR_CONVERTED' and v_can_manage and b.is_captured_or_converted)
            or (v_bucket = 'MY_ASSIGNED' and b.is_assigned_to_me)
            or (v_bucket = 'CLAIMABLE_QUEUE' and v_can_manage and b.is_needs_assignment)
          )
      and (p_assigned_app_user_id is null or b.assigned_app_user_id = p_assigned_app_user_id)
      and (not coalesce(p_only_sla_breached, false) or b.sla_breached = true)
      and (
        v_search_folded is null
        or b.full_name_folded like '%' || v_search_folded || '%'
        or public.crm__internal_fold_vietnamese(b.external_display_name) like '%' || v_search_folded || '%'
        or (
          v_search_digits is not null
          and exists (
            select 1
              from public.crm_contact_phones cp
             where cp.contact_id = b.contact_id
               and cp.active = true
               and (
                 case
                   when not v_can_manage and not b.is_assigned_to_me then
                     pg_catalog.char_length(v_search_digits) = 4
                     and pg_catalog.right(cp.phone_normalized, 4) = v_search_digits
                   else
                     pg_catalog.char_length(v_search_digits) >= 3
                     and cp.phone_normalized like '%' || v_search_digits || '%'
                 end
               )
          )
        )
      )
  )
  select
    (
      select case
        when v_can_manage then pg_catalog.jsonb_build_object(
          'all', pg_catalog.count(*)::integer,
          'needs_assignment', pg_catalog.count(*) filter (where b.is_needs_assignment)::integer,
          'bot_active', pg_catalog.count(*) filter (where b.is_bot_active)::integer,
          'human_active', pg_catalog.count(*) filter (where b.is_human_active)::integer,
          'sla_breached', pg_catalog.count(*) filter (where b.is_human_active and b.sla_breached)::integer,
          'captured_or_converted', pg_catalog.count(*) filter (where b.is_captured_or_converted)::integer,
          'my_assigned', pg_catalog.count(*) filter (where b.is_assigned_to_me)::integer,
          'claimable_queue', pg_catalog.count(*) filter (where b.is_needs_assignment)::integer
        )
        else pg_catalog.jsonb_build_object(
          'my_assigned', pg_catalog.count(*) filter (where b.is_assigned_to_me)::integer,
          'claimable_queue', 0,
          'sla_breached', pg_catalog.count(*) filter (where b.is_assigned_to_me and b.sla_breached)::integer
        )
      end
      from base b
    ),
    (select pg_catalog.count(*)::integer from filtered),
    coalesce((
      select pg_catalog.jsonb_agg(sub.item order by sub.ord)
        from (
          select
            row_number() over (
              order by f.sla_breached desc,
                       f.needs_human_attention desc,
                       (f.unread_count > 0) desc,
                       f.last_message_at desc,
                       f.conversation_id desc
            ) as ord,
            pg_catalog.jsonb_build_object(
              'conversation_id', f.conversation_id,
              'channel_account_id', f.channel_account_id,
              'channel_kind', f.channel_kind,
              'channel_display_name', f.channel_display_name,
              'external_account_id', f.external_account_id,
              'external_user_id', f.external_user_id,
              'external_display_name', f.external_display_name,
              'external_avatar_url', f.external_avatar_url,
              'contact_id', f.contact_id,
              'contact_full_name', f.contact_full_name,
              'primary_phone', (
                select case
                  when f.must_mask then public.crm__internal_mask_phone(cp.phone_normalized)
                  else cp.phone_normalized
                end
                  from public.crm_contact_phones cp
                 where cp.contact_id = f.contact_id and cp.active = true
                 order by cp.is_primary desc, cp.created_at asc
                 limit 1
              ),
              'phone_masked', f.must_mask,
              'has_phone', f.has_phone,
              'do_not_contact', f.do_not_contact,
              'care_cycle_id', f.care_cycle_id,
              'queue_state', f.queue_state,
              'stage', f.stage,
              'assigned_app_user_id', f.assigned_app_user_id,
              'assigned_display_name', public.crm__internal_resolve_user_display_name(f.assigned_app_user_id),
              'assignment_origin', f.assignment_origin,
              'priority_reclaim_due_at', public.crm__internal_iso_utc(f.priority_reclaim_due_at),
              'previous_assigned_app_user_id', f.previous_assigned_app_user_id,
              'last_reclaim_reason', f.last_reclaim_reason,
              'reclaimed_to_pool_count', f.reclaimed_to_pool_count,
              'target_project_id', f.target_project_id,
              'target_project_name', prj.display_name,
              'inbound_turn_count', f.inbound_turn_count,
              'needs_human_attention', f.needs_human_attention,
              'handover_mode', f.handover_mode,
              'effective_handover_mode', f.effective_handover_mode,
              'human_active_until', public.crm__internal_iso_utc(f.human_active_until),
              'window_free_until', public.crm__internal_iso_utc(f.window_free_until),
              'window_api_until', public.crm__internal_iso_utc(f.window_api_until),
              'free_window_open', f.free_window_open,
              'api_window_open', f.api_window_open,
              'unread_count', f.unread_count,
              'last_customer_message_at', public.crm__internal_iso_utc(f.last_customer_message_at),
              'last_outbound_at', public.crm__internal_iso_utc(f.last_outbound_at),
              'first_agent_reply_at', public.crm__internal_iso_utc(f.first_agent_reply_at),
              'waiting_agent_reply_since', public.crm__internal_iso_utc(f.waiting_agent_reply_since),
              'sla_breached', f.sla_breached,
              'last_message_preview', case
                when f.must_mask then public.crm__internal_redact_phones_in_text(f.last_message_preview)
                else f.last_message_preview
              end,
              'last_message_at', public.crm__internal_iso_utc(f.last_message_at),
              'version', f.version,
              'tags', case
                when f.care_cycle_id is null then '[]'::jsonb
                else coalesce((
                  select pg_catalog.jsonb_agg(
                    pg_catalog.jsonb_build_object(
                      'tag_id', t.tag_id,
                      'code', t.code,
                      'label', t.label,
                      'color_key', t.color_key,
                      'stage_hint', t.stage_hint
                    )
                    order by t.sort_order asc, t.label asc, t.tag_id asc
                  )
                    from public.crm_care_cycle_tags cct
                    join public.crm_tags t on t.tag_id = cct.tag_id
                   where cct.care_cycle_id = f.care_cycle_id
                ), '[]'::jsonb)
              end
            ) as item
          from filtered f
          left join public.direct_entry_app_users au on au.app_user_id = f.assigned_app_user_id
          left join public.direct_entry_projects prj on prj.project_id = f.target_project_id
          order by f.sla_breached desc,
                   f.needs_human_attention desc,
                   (f.unread_count > 0) desc,
                   f.last_message_at desc,
                   f.conversation_id desc
          limit v_page_size
          offset v_offset
        ) sub
    ), '[]'::jsonb)
  into v_bucket_counts, v_total_count, v_items;

  v_total_pages := case
    when v_total_count = 0 then 0
    else ((v_total_count + v_page_size - 1) / v_page_size)::integer
  end;

  return pg_catalog.jsonb_build_object(
    'bucket', v_bucket,
    'bucket_counts', v_bucket_counts,
    'items', v_items,
    'pagination', pg_catalog.jsonb_build_object(
      'page', v_page,
      'page_size', v_page_size,
      'total_count', coalesce(v_total_count, 0),
      'total_pages', coalesce(v_total_pages, 0)
    )
  );
end;
$function$;

revoke all on function public.crm_list_conversations_v1(
  uuid, uuid, text, text, uuid, boolean, text, integer, integer
) from public, anon, authenticated, service_role;
grant execute on function public.crm_list_conversations_v1(
  uuid, uuid, text, text, uuid, boolean, text, integer, integer
) to service_role;

-- =============================================================================
-- SECTION 5: Fail-Closed Security & ACL Postcheck
-- =============================================================================

do $postcheck$
declare
  v_bad_table text;
  v_bad_proc text;
begin
  select c.relname
    into v_bad_table
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public'
     and c.relname in ('user_push_devices', 'crm_inbox_read_watermarks')
     and (
       not c.relrowsecurity
       or not c.relforcerowsecurity
       or exists (select 1 from pg_catalog.pg_policy pol where pol.polrelid = c.oid)
       or pg_catalog.has_table_privilege('public', c.oid, 'SELECT, INSERT, UPDATE, DELETE')
       or pg_catalog.has_table_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, DELETE')
       or pg_catalog.has_table_privilege('authenticated', c.oid, 'SELECT, INSERT, UPDATE, DELETE')
       or pg_catalog.has_table_privilege('service_role', c.oid, 'SELECT, INSERT, UPDATE, DELETE')
     )
   limit 1;

  if v_bad_table is not null then
    raise exception 'Migration #349 postcheck failed: table RLS/grant drift on public.%', v_bad_table
      using errcode = '55000';
  end if;

  if (
    select pg_catalog.count(*)
      from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relkind = 'r'
       and c.relname in ('user_push_devices', 'crm_inbox_read_watermarks')
  ) <> 2 then
    raise exception 'Migration #349 postcheck failed: missing required push/watermark tables'
      using errcode = '55000';
  end if;

  select sig
    into v_bad_proc
    from unnest(array[
      'public.push_device_upsert_v1(text, uuid, text, text, text, text, text, text)',
      'public.push_device_delete_v1(text, uuid, text, text)',
      'public.push_device_deactivate_tokens_internal_v1(text[])',
      'public.crm_inbox_mark_conversation_read_v1(text, uuid, uuid, timestamp with time zone)',
      'public.crm_inbox_resolve_push_targets_internal_v1(uuid, text, uuid)',
      'public.crm_list_conversations_v1(uuid, uuid, text, text, uuid, boolean, text, integer, integer)'
    ]) as t(sig)
    left join pg_catalog.pg_proc p on p.oid = pg_catalog.to_regprocedure(t.sig)
    left join pg_catalog.pg_roles r on r.oid = p.proowner
   where p.oid is null
      or not p.prosecdef
      or not (r.rolsuper or r.rolbypassrls)
      or not ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[])))
      or pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE')
      or pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
      or pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
      or not pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE')
      or exists (
        select 1
          from pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
         where a.grantee = 0 and a.privilege_type = 'EXECUTE'
      )
   limit 1;

  if v_bad_proc is not null then
    raise exception 'Migration #349 postcheck failed: public RPC ACL/owner/search_path drift on %', v_bad_proc
      using errcode = '55000';
  end if;

  select sig
    into v_bad_proc
    from unnest(array[
      'public.push_device__internal_assert_active_hrp_actor(text, uuid)',
      'public.crm__internal_effective_unread_count(integer, timestamp with time zone, uuid, timestamp with time zone, timestamp with time zone)',
      'public.crm__internal_count_unread_conversations_for_user(uuid, boolean)',
      'public.crm__internal_scrub_push_text(text, integer)'
    ]) as t(sig)
    left join pg_catalog.pg_proc p on p.oid = pg_catalog.to_regprocedure(t.sig)
   where p.oid is null
      or pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE')
      or pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
      or pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
      or pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE')
      or exists (
        select 1
          from pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
         where a.grantee = 0 and a.privilege_type = 'EXECUTE'
      )
   limit 1;

  if v_bad_proc is not null then
    raise exception 'Migration #349 postcheck failed: internal helper ACL drift on %', v_bad_proc
      using errcode = '55000';
  end if;
end
$postcheck$;

commit;

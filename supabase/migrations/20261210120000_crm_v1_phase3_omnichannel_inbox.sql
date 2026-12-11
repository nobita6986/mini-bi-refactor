-- =============================================================================
-- CRM V1 Phase 3: Omnichannel Inbox (Zalo OA + Facebook Messenger),
-- Bot/Human Handover, Encrypted Channel Credentials, Phone Redaction,
-- Dynamic Project Quick-Replies, and Additive 0-PII Omnichannel Analytics
-- (append-only forward migration)
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Three Omnichannel Tables (FORCE RLS + ZERO Table Grants)
-- =============================================================================

-- 1. crm_channel_accounts
create table public.crm_channel_accounts (
  channel_account_id uuid primary key default gen_random_uuid(),
  channel_kind text not null
    constraint crm_channel_accounts_kind_chk check (channel_kind in ('ZALO_OA', 'FACEBOOK_PAGE')),
  external_account_id text not null
    constraint crm_channel_accounts_ext_id_chk check (
      external_account_id = pg_catalog.btrim(external_account_id)
      and pg_catalog.char_length(external_account_id) between 1 and 128
      and external_account_id !~ '[\x00-\x1F\x7F]'
    ),
  display_name text not null
    constraint crm_channel_accounts_name_chk check (
      display_name = pg_catalog.btrim(display_name)
      and pg_catalog.char_length(display_name) between 1 and 160
      and display_name !~ '[\x00-\x1F\x7F]'
    ),
  app_id text not null
    constraint crm_channel_accounts_app_id_chk check (
      app_id = pg_catalog.btrim(app_id)
      and pg_catalog.char_length(app_id) between 1 and 128
      and app_id !~ '[\x00-\x1F\x7F]'
    ),
  bot_app_id text null
    constraint crm_channel_accounts_bot_app_id_chk check (
      bot_app_id is null
      or (
        bot_app_id = pg_catalog.btrim(bot_app_id)
        and pg_catalog.char_length(bot_app_id) between 1 and 128
        and bot_app_id !~ '[\x00-\x1F\x7F]'
      )
    ),
  encrypted_access_token text null
    constraint crm_channel_accounts_enc_access_chk check (
      encrypted_access_token is null
      or (
        pg_catalog.char_length(encrypted_access_token) between 1 and 4096
        and encrypted_access_token !~ '[\x00-\x1F\x7F]'
      )
    ),
  encrypted_refresh_token text null
    constraint crm_channel_accounts_enc_refresh_chk check (
      encrypted_refresh_token is null
      or (
        pg_catalog.char_length(encrypted_refresh_token) between 1 and 4096
        and encrypted_refresh_token !~ '[\x00-\x1F\x7F]'
      )
    ),
  token_expires_at timestamptz null,
  refresh_expires_at timestamptz null,
  last_refreshed_at timestamptz null,
  last_refresh_error text null
    constraint crm_channel_accounts_refresh_err_chk check (
      last_refresh_error is null or pg_catalog.char_length(last_refresh_error) <= 1000
    ),
  zns_invite_template_id text null
    constraint crm_channel_accounts_zns_tpl_chk check (
      zns_invite_template_id is null
      or (
        zns_invite_template_id = pg_catalog.btrim(zns_invite_template_id)
        and pg_catalog.char_length(zns_invite_template_id) between 1 and 128
        and zns_invite_template_id !~ '[\x00-\x1F\x7F]'
      )
    ),
  oa_public_url text null
    constraint crm_channel_accounts_oa_url_chk check (
      oa_public_url is null
      or (
        oa_public_url = pg_catalog.btrim(oa_public_url)
        and pg_catalog.char_length(oa_public_url) between 1 and 500
        and oa_public_url ~ '^https://'
        and oa_public_url !~ '[\x00-\x1F\x7F]'
      )
    ),
  active boolean not null default true,
  version integer not null default 1
    constraint crm_channel_accounts_version_chk check (version >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (channel_kind, external_account_id)
);

create index crm_channel_accounts_active_exp_idx
  on public.crm_channel_accounts (active, channel_kind, token_expires_at nulls last);

create trigger crm_channel_accounts_set_updated_at
  before update on public.crm_channel_accounts
  for each row execute function public.set_updated_at();

-- 2. crm_conversations
create table public.crm_conversations (
  conversation_id uuid primary key default gen_random_uuid(),
  channel_account_id uuid not null
    references public.crm_channel_accounts(channel_account_id) on delete restrict,
  external_user_id text not null
    constraint crm_conversations_ext_user_chk check (
      external_user_id = pg_catalog.btrim(external_user_id)
      and pg_catalog.char_length(external_user_id) between 1 and 160
      and external_user_id !~ '[\x00-\x1F\x7F]'
    ),
  contact_id uuid not null
    references public.crm_contacts(contact_id) on delete restrict,
  care_cycle_id uuid null
    references public.crm_care_cycles(care_cycle_id) on delete set null,
  external_display_name text not null
    constraint crm_conversations_ext_name_chk check (
      external_display_name = pg_catalog.btrim(external_display_name)
      and pg_catalog.char_length(external_display_name) between 1 and 160
      and external_display_name !~ '[\x00-\x1F\x7F]'
    ),
  external_avatar_url text null
    constraint crm_conversations_avatar_chk check (
      external_avatar_url is null
      or (
        pg_catalog.char_length(external_avatar_url) <= 1000
        and external_avatar_url !~ '[\x00-\x1F\x7F]'
      )
    ),
  has_phone boolean not null default false,
  inbound_turn_count integer not null default 0
    constraint crm_conversations_inbound_turn_chk check (inbound_turn_count >= 0),
  needs_human_attention boolean not null default false,
  handover_mode text not null default 'BOT_ACTIVE'
    constraint crm_conversations_handover_chk check (handover_mode in ('BOT_ACTIVE', 'HUMAN_TALKING')),
  human_active_until timestamptz null,
  window_free_until timestamptz null,
  window_api_until timestamptz null,
  unread_count integer not null default 0
    constraint crm_conversations_unread_chk check (unread_count >= 0),
  last_customer_message_at timestamptz null,
  last_outbound_at timestamptz null,
  first_agent_reply_at timestamptz null,
  waiting_agent_reply_since timestamptz null,
  last_message_preview text null
    constraint crm_conversations_preview_chk check (
      last_message_preview is null or pg_catalog.char_length(last_message_preview) <= 300
    ),
  last_message_at timestamptz not null default now(),
  version integer not null default 1
    constraint crm_conversations_version_chk check (version >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (channel_account_id, external_user_id)
);

create index crm_conversations_contact_idx
  on public.crm_conversations (contact_id, last_message_at desc);

create index crm_conversations_cycle_idx
  on public.crm_conversations (care_cycle_id, last_message_at desc)
  where care_cycle_id is not null;

create index crm_conversations_last_msg_idx
  on public.crm_conversations (last_message_at desc, conversation_id desc);

create index crm_conversations_waiting_sla_idx
  on public.crm_conversations (waiting_agent_reply_since asc)
  where waiting_agent_reply_since is not null;

create index crm_conversations_bucket_idx
  on public.crm_conversations (needs_human_attention, handover_mode, has_phone, last_message_at desc);

create trigger crm_conversations_set_updated_at
  before update on public.crm_conversations
  for each row execute function public.set_updated_at();

-- 3. crm_conversation_messages (append-only audit trail)
create table public.crm_conversation_messages (
  message_id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null
    references public.crm_conversations(conversation_id) on delete restrict,
  provider_msg_id text null
    constraint crm_conversation_messages_provider_id_chk check (
      provider_msg_id is null
      or (
        provider_msg_id = pg_catalog.btrim(provider_msg_id)
        and pg_catalog.char_length(provider_msg_id) between 1 and 200
        and provider_msg_id !~ '[\x00-\x1F\x7F]'
      )
    ),
  sender_kind text not null
    constraint crm_conversation_messages_sender_kind_chk check (
      sender_kind in ('INBOUND_CUSTOMER', 'OUTBOUND_AGENT', 'OUTBOUND_BOT', 'OUTBOUND_ZNS', 'SYSTEM_EVENT')
    ),
  sender_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  sender_display_name text null
    constraint crm_conversation_messages_sender_name_chk check (
      sender_display_name is null
      or (
        pg_catalog.char_length(pg_catalog.btrim(sender_display_name)) between 1 and 160
        and sender_display_name !~ '[\x00-\x1F\x7F]'
      )
    ),
  content_type text not null
    constraint crm_conversation_messages_content_type_chk check (
      content_type in ('TEXT', 'IMAGE', 'FILE', 'STICKER', 'ZNS_INVITE', 'POSTBACK')
    ),
  body_text text null
    constraint crm_conversation_messages_body_chk check (
      body_text is null or pg_catalog.char_length(body_text) <= 4000
    ),
  attachment_meta jsonb not null default '{}'::jsonb
    constraint crm_conversation_messages_attach_chk check (pg_catalog.jsonb_typeof(attachment_meta) = 'object'),
  extracted_phone_normalized text null
    constraint crm_conversation_messages_phone_chk check (
      extracted_phone_normalized is null or extracted_phone_normalized ~ '^0[0-9]{9,10}$'
    ),
  delivery_status text not null default 'DELIVERED'
    constraint crm_conversation_messages_delivery_chk check (
      delivery_status in ('SENT', 'DELIVERED', 'FAILED')
    ),
  error_code text null
    constraint crm_conversation_messages_error_chk check (
      error_code is null or pg_catalog.char_length(error_code) <= 200
    ),
  created_at timestamptz not null default now()
);

create unique index crm_conversation_messages_provider_uidx
  on public.crm_conversation_messages (conversation_id, provider_msg_id)
  where provider_msg_id is not null;

create index crm_conversation_messages_conv_created_idx
  on public.crm_conversation_messages (conversation_id, created_at desc, message_id desc);

-- Enable + FORCE RLS and revoke ALL table grants across the 3 new tables
alter table public.crm_channel_accounts enable row level security;
alter table public.crm_channel_accounts force row level security;
revoke all on table public.crm_channel_accounts from public, anon, authenticated, service_role;

alter table public.crm_conversations enable row level security;
alter table public.crm_conversations force row level security;
revoke all on table public.crm_conversations from public, anon, authenticated, service_role;

alter table public.crm_conversation_messages enable row level security;
alter table public.crm_conversation_messages force row level security;
revoke all on table public.crm_conversation_messages from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 2: Core Internal Helpers & Append-Only Trigger (ZERO execute grants)
-- =============================================================================

create or replace function public.crm__internal_trg_conversation_messages_append_only()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog
as $function$
begin
  if tg_op = 'DELETE' then
    raise exception 'CRM_CONVERSATION_MESSAGE_IMMUTABLE' using errcode = '42501';
  end if;

  -- Only allow delivery_status/error_code transition from SENT -> DELIVERED | FAILED
  if old.delivery_status = 'SENT'
     and new.delivery_status in ('DELIVERED', 'FAILED')
     and new.message_id is not distinct from old.message_id
     and new.conversation_id is not distinct from old.conversation_id
     and new.provider_msg_id is not distinct from old.provider_msg_id
     and new.sender_kind is not distinct from old.sender_kind
     and new.sender_app_user_id is not distinct from old.sender_app_user_id
     and new.sender_display_name is not distinct from old.sender_display_name
     and new.content_type is not distinct from old.content_type
     and new.body_text is not distinct from old.body_text
     and new.attachment_meta is not distinct from old.attachment_meta
     and new.extracted_phone_normalized is not distinct from old.extracted_phone_normalized
     and new.created_at is not distinct from old.created_at then
    return new;
  end if;

  raise exception 'CRM_CONVERSATION_MESSAGE_IMMUTABLE' using errcode = '42501';
end;
$function$;

revoke all on function public.crm__internal_trg_conversation_messages_append_only()
  from public, anon, authenticated, service_role;

create trigger crm_conversation_messages_append_only
  before update or delete on public.crm_conversation_messages
  for each row execute function public.crm__internal_trg_conversation_messages_append_only();

-- Extract first valid VN phone from free text while rejecting 12-digit CCCDs / longer numeric strings
create or replace function public.crm__internal_extract_first_vn_phone(p_text text)
returns text
language plpgsql
immutable
set search_path = pg_catalog
as $function$
declare
  v_pattern constant text :=
    '(?<![0-9])(?:'
    || '(?:\(\s*\+?84\s*\)|\+?84|\(\s*0\s*\)|0)[\s.\-()]*[35789](?:[\s.\-()]*[0-9]){8}'
    || '|(?:\(\s*\+?84\s*\)|\+?84|\(\s*0\s*\)|0)[\s.\-()]*2(?:[\s.\-()]*[0-9]){9}'
    || ')(?![0-9])';
  v_raw text;
begin
  if p_text is null or pg_catalog.btrim(p_text) = '' then
    return null;
  end if;

  v_raw := pg_catalog.regexp_substr(p_text, v_pattern);
  if v_raw is null then
    return null;
  end if;

  return public.crm__internal_normalize_phone(v_raw);
end;
$function$;

revoke all on function public.crm__internal_extract_first_vn_phone(text)
  from public, anon, authenticated, service_role;

-- Single-pass positional redaction of EVERY VN phone substring inside free text -> 0<2nd>****<last4>
create or replace function public.crm__internal_redact_phones_in_text(p_text text)
returns text
language plpgsql
immutable
set search_path = pg_catalog
as $function$
declare
  v_pattern constant text :=
    '(?<![0-9])(?:'
    || '(?:\(\s*\+?84\s*\)|\+?84|\(\s*0\s*\)|0)[\s.\-()]*[35789](?:[\s.\-()]*[0-9]){8}'
    || '|(?:\(\s*\+?84\s*\)|\+?84|\(\s*0\s*\)|0)[\s.\-()]*2(?:[\s.\-()]*[0-9]){9}'
    || ')(?![0-9])';
  v_pos integer := 1;
  v_start integer;
  v_end integer;
  v_raw text;
  v_norm text;
  v_masked text;
  v_out text := '';
begin
  if p_text is null or p_text = '' then
    return p_text;
  end if;

  loop
    v_start := pg_catalog.regexp_instr(p_text, v_pattern, v_pos, 1, 0);
    exit when v_start is null or v_start = 0;

    v_end := pg_catalog.regexp_instr(p_text, v_pattern, v_pos, 1, 1);
    exit when v_end is null or v_end <= v_start;

    v_raw := pg_catalog.substr(p_text, v_start, v_end - v_start);
    v_norm := public.crm__internal_normalize_phone(v_raw);
    v_masked := case
      when v_norm is not null then public.crm__internal_mask_phone(v_norm)
      else v_raw
    end;

    v_out := v_out || pg_catalog.substr(p_text, v_pos, v_start - v_pos) || v_masked;
    v_pos := v_end;
  end loop;

  return v_out || pg_catalog.substr(p_text, v_pos);
end;
$function$;

revoke all on function public.crm__internal_redact_phones_in_text(text)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 3: 11 New Public Omnichannel RPCs (service_role EXECUTE ONLY)
-- Universal Lock Order (compatible with Foundation & Phase 2):
--   (1) advisory conv_ext -> (2) advisory phone -> (3) crm_conversations ->
--   (4) crm_contacts (asc) -> (5) crm_care_cycles (asc) ->
--   (6) crm_conversions -> (7) advisory conv_entry
-- =============================================================================

-- 1. crm_list_channel_accounts_v1
-- Requires OPERATE (blocks BOD-only). Returns full non-secret health metadata
-- for can_admin_crm, and minimal active channel metadata for non-admin operators.
-- NEVER returns encrypted_access_token or encrypted_refresh_token.
create or replace function public.crm_list_channel_accounts_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_include_inactive boolean default false
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_can_admin boolean;
  v_include_inactive boolean;
  v_items jsonb := '[]'::jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_admin := coalesce((v_access->>'can_admin_crm')::boolean, false);
  v_include_inactive := v_can_admin and coalesce(p_include_inactive, false);

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'channel_account_id', ca.channel_account_id,
        'channel_kind', ca.channel_kind,
        'external_account_id', ca.external_account_id,
        'display_name', ca.display_name,
        'app_id', case when v_can_admin then ca.app_id else null end,
        'bot_app_id', case when v_can_admin then ca.bot_app_id else null end,
        'has_access_token', case when v_can_admin then (ca.encrypted_access_token is not null) else null end,
        'has_refresh_token', case when v_can_admin then (ca.encrypted_refresh_token is not null) else null end,
        'token_expires_at', case when v_can_admin then public.crm__internal_iso_utc(ca.token_expires_at) else null end,
        'refresh_expires_at', case when v_can_admin then public.crm__internal_iso_utc(ca.refresh_expires_at) else null end,
        'last_refreshed_at', case when v_can_admin then public.crm__internal_iso_utc(ca.last_refreshed_at) else null end,
        'last_refresh_error', case when v_can_admin then ca.last_refresh_error else null end,
        'zns_invite_template_id', case when v_can_admin then ca.zns_invite_template_id else null end,
        'has_zns_template', (ca.zns_invite_template_id is not null),
        'oa_public_url', ca.oa_public_url,
        'active', ca.active,
        'version', ca.version,
        'created_at', public.crm__internal_iso_utc(ca.created_at),
        'updated_at', public.crm__internal_iso_utc(ca.updated_at)
      )
      order by ca.active desc, ca.channel_kind asc, pg_catalog.lower(ca.display_name) asc, ca.channel_account_id asc
    ),
    '[]'::jsonb
  )
    into v_items
    from public.crm_channel_accounts ca
   where v_include_inactive or ca.active = true;

  return pg_catalog.jsonb_build_object(
    'items', v_items,
    'is_admin_view', v_can_admin
  );
end;
$function$;

revoke all on function public.crm_list_channel_accounts_v1(uuid, uuid, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_list_channel_accounts_v1(uuid, uuid, boolean)
  to service_role;

-- 2. crm_upsert_channel_account_v1 (can_admin_crm ONLY; OCC + idempotency; never returns ciphertext)
create or replace function public.crm_upsert_channel_account_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_channel_account_id uuid default null,
  p_expected_version integer default null,
  p_channel_kind text default null,
  p_external_account_id text default null,
  p_display_name text default null,
  p_app_id text default null,
  p_bot_app_id text default null,
  p_encrypted_access_token text default null,
  p_encrypted_refresh_token text default null,
  p_token_expires_at timestamptz default null,
  p_refresh_expires_at timestamptz default null,
  p_zns_invite_template_id text default null,
  p_oa_public_url text default null,
  p_active boolean default true,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'UPSERT_CHANNEL_ACCOUNT';
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_kind text := nullif(pg_catalog.upper(pg_catalog.btrim(p_channel_kind)), '');
  v_ext_id text := nullif(pg_catalog.btrim(p_external_account_id), '');
  v_name text := nullif(pg_catalog.btrim(p_display_name), '');
  v_app_id text := nullif(pg_catalog.btrim(p_app_id), '');
  v_bot_app_id text := nullif(pg_catalog.btrim(p_bot_app_id), '');
  v_enc_access text := nullif(pg_catalog.btrim(p_encrypted_access_token), '');
  v_enc_refresh text := nullif(pg_catalog.btrim(p_encrypted_refresh_token), '');
  v_zns_tpl text := nullif(pg_catalog.btrim(p_zns_invite_template_id), '');
  v_oa_url text := nullif(pg_catalog.btrim(p_oa_public_url), '');
  v_active boolean := coalesce(p_active, true);
  v_hash text;
  v_replayed jsonb;
  v_existing public.crm_channel_accounts%rowtype;
  v_saved public.crm_channel_accounts%rowtype;
begin
  perform public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'ADMIN');

  if v_kind is not null and v_kind not in ('ZALO_OA', 'FACEBOOK_PAGE') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_ext_id is not null and (pg_catalog.char_length(v_ext_id) > 128 or v_ext_id ~ '[\x00-\x1F\x7F]') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_name is not null and (pg_catalog.char_length(v_name) > 160 or v_name ~ '[\x00-\x1F\x7F]') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_app_id is not null and (pg_catalog.char_length(v_app_id) > 128 or v_app_id ~ '[\x00-\x1F\x7F]') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_bot_app_id is not null and (pg_catalog.char_length(v_bot_app_id) > 128 or v_bot_app_id ~ '[\x00-\x1F\x7F]') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_enc_access is not null and (pg_catalog.char_length(v_enc_access) > 4096 or v_enc_access ~ '[\x00-\x1F\x7F]') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_enc_refresh is not null and (pg_catalog.char_length(v_enc_refresh) > 4096 or v_enc_refresh ~ '[\x00-\x1F\x7F]') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_zns_tpl is not null and (pg_catalog.char_length(v_zns_tpl) > 128 or v_zns_tpl ~ '[\x00-\x1F\x7F]') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_oa_url is not null and (
    pg_catalog.char_length(v_oa_url) > 500
    or v_oa_url !~ '^https://'
    or v_oa_url ~ '[\x00-\x1F\x7F]'
  ) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if p_channel_account_id is null then
    if v_kind is null or v_ext_id is null or v_name is null or v_app_id is null then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
  else
    if p_expected_version is null or p_expected_version < 1 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'channel_account_id', p_channel_account_id,
      'expected_version', p_expected_version,
      'channel_kind', v_kind,
      'external_account_id', v_ext_id,
      'display_name', v_name,
      'app_id', v_app_id,
      'bot_app_id', v_bot_app_id,
      'has_new_access_token', (v_enc_access is not null),
      'has_new_refresh_token', (v_enc_refresh is not null),
      'token_expires_at', p_token_expires_at,
      'refresh_expires_at', p_refresh_expires_at,
      'zns_invite_template_id', v_zns_tpl,
      'oa_public_url', v_oa_url,
      'active', v_active
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  if p_channel_account_id is null then
    if exists (
      select 1 from public.crm_channel_accounts ca
       where ca.channel_kind = v_kind
         and ca.external_account_id = v_ext_id
    ) then
      raise exception 'CHANNEL_ACCOUNT_CONFLICT' using errcode = 'PT409';
    end if;

    insert into public.crm_channel_accounts (
      channel_kind, external_account_id, display_name, app_id, bot_app_id,
      encrypted_access_token, encrypted_refresh_token,
      token_expires_at, refresh_expires_at, last_refreshed_at,
      zns_invite_template_id, oa_public_url, active
    ) values (
      v_kind, v_ext_id, v_name, v_app_id, v_bot_app_id,
      v_enc_access, v_enc_refresh,
      p_token_expires_at, p_refresh_expires_at,
      case when v_enc_access is not null then v_now else null end,
      v_zns_tpl, v_oa_url, v_active
    ) returning * into v_saved;
  else
    select ca.*
      into v_existing
      from public.crm_channel_accounts ca
     where ca.channel_account_id = p_channel_account_id
     for update;

    if not found then
      raise exception 'CHANNEL_ACCOUNT_NOT_FOUND' using errcode = 'P0002';
    end if;
    if v_existing.version <> p_expected_version then
      raise exception 'VERSION_CONFLICT'
        using errcode = 'PT409',
              detail = pg_catalog.jsonb_build_object('current_version', v_existing.version)::text;
    end if;

    v_kind := coalesce(v_kind, v_existing.channel_kind);
    v_ext_id := coalesce(v_ext_id, v_existing.external_account_id);
    v_name := coalesce(v_name, v_existing.display_name);
    v_app_id := coalesce(v_app_id, v_existing.app_id);

    if exists (
      select 1 from public.crm_channel_accounts ca
       where ca.channel_kind = v_kind
         and ca.external_account_id = v_ext_id
         and ca.channel_account_id <> p_channel_account_id
    ) then
      raise exception 'CHANNEL_ACCOUNT_CONFLICT' using errcode = 'PT409';
    end if;

    update public.crm_channel_accounts ca
       set channel_kind = v_kind,
           external_account_id = v_ext_id,
           display_name = v_name,
           app_id = v_app_id,
           bot_app_id = v_bot_app_id,
           encrypted_access_token = coalesce(v_enc_access, ca.encrypted_access_token),
           encrypted_refresh_token = coalesce(v_enc_refresh, ca.encrypted_refresh_token),
           token_expires_at = coalesce(p_token_expires_at, ca.token_expires_at),
           refresh_expires_at = coalesce(p_refresh_expires_at, ca.refresh_expires_at),
           last_refreshed_at = case when v_enc_access is not null then v_now else ca.last_refreshed_at end,
           last_refresh_error = case when v_enc_access is not null then null else ca.last_refresh_error end,
           zns_invite_template_id = v_zns_tpl,
           oa_public_url = v_oa_url,
           active = v_active,
           version = ca.version + 1
     where ca.channel_account_id = p_channel_account_id
     returning * into v_saved;
  end if;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'channel_account', pg_catalog.jsonb_build_object(
        'channel_account_id', v_saved.channel_account_id,
        'channel_kind', v_saved.channel_kind,
        'external_account_id', v_saved.external_account_id,
        'display_name', v_saved.display_name,
        'app_id', v_saved.app_id,
        'bot_app_id', v_saved.bot_app_id,
        'has_access_token', (v_saved.encrypted_access_token is not null),
        'has_refresh_token', (v_saved.encrypted_refresh_token is not null),
        'token_expires_at', public.crm__internal_iso_utc(v_saved.token_expires_at),
        'refresh_expires_at', public.crm__internal_iso_utc(v_saved.refresh_expires_at),
        'last_refreshed_at', public.crm__internal_iso_utc(v_saved.last_refreshed_at),
        'last_refresh_error', v_saved.last_refresh_error,
        'zns_invite_template_id', v_saved.zns_invite_template_id,
        'has_zns_template', (v_saved.zns_invite_template_id is not null),
        'oa_public_url', v_saved.oa_public_url,
        'active', v_saved.active,
        'version', v_saved.version,
        'created_at', public.crm__internal_iso_utc(v_saved.created_at),
        'updated_at', public.crm__internal_iso_utc(v_saved.updated_at)
      )
    )
  );
end;
$function$;

revoke all on function public.crm_upsert_channel_account_v1(
  uuid, uuid, uuid, integer, text, text, text, text, text, text, text, timestamptz, timestamptz, text, text, boolean, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_upsert_channel_account_v1(
  uuid, uuid, uuid, integer, text, text, text, text, text, text, text, timestamptz, timestamptz, text, text, boolean, text
) to service_role;

-- 3. crm_get_channel_credentials_internal_v1 (server-only adapter/cron lookup)
create or replace function public.crm_get_channel_credentials_internal_v1(
  p_channel_account_id uuid default null,
  p_channel_kind text default null,
  p_external_account_id text default null,
  p_expiring_within_minutes integer default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_kind text := nullif(pg_catalog.upper(pg_catalog.btrim(p_channel_kind)), '');
  v_ext_id text := nullif(pg_catalog.btrim(p_external_account_id), '');
  v_items jsonb := '[]'::jsonb;
begin
  if v_kind is not null and v_kind not in ('ZALO_OA', 'FACEBOOK_PAGE') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_expiring_within_minutes is not null and p_expiring_within_minutes not between 0 and 43200 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'channel_account_id', ca.channel_account_id,
        'channel_kind', ca.channel_kind,
        'external_account_id', ca.external_account_id,
        'display_name', ca.display_name,
        'app_id', ca.app_id,
        'bot_app_id', ca.bot_app_id,
        'encrypted_access_token', ca.encrypted_access_token,
        'encrypted_refresh_token', ca.encrypted_refresh_token,
        'token_expires_at', public.crm__internal_iso_utc(ca.token_expires_at),
        'refresh_expires_at', public.crm__internal_iso_utc(ca.refresh_expires_at),
        'last_refreshed_at', public.crm__internal_iso_utc(ca.last_refreshed_at),
        'last_refresh_error', ca.last_refresh_error,
        'zns_invite_template_id', ca.zns_invite_template_id,
        'oa_public_url', ca.oa_public_url,
        'active', ca.active,
        'version', ca.version
      )
      order by ca.channel_kind asc, ca.channel_account_id asc
    ),
    '[]'::jsonb
  )
    into v_items
    from public.crm_channel_accounts ca
   where (p_channel_account_id is null or ca.channel_account_id = p_channel_account_id)
     and (v_kind is null or ca.channel_kind = v_kind)
     and (v_ext_id is null or ca.external_account_id = v_ext_id)
     and (
       p_expiring_within_minutes is null
       or (
         ca.active = true
         and ca.encrypted_refresh_token is not null
         and (
           ca.token_expires_at is null
           or ca.token_expires_at <= v_now + pg_catalog.make_interval(mins => p_expiring_within_minutes)
         )
       )
     )
     and (p_channel_account_id is not null or ca.active = true);

  return pg_catalog.jsonb_build_object('items', v_items);
end;
$function$;

revoke all on function public.crm_get_channel_credentials_internal_v1(uuid, text, text, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_get_channel_credentials_internal_v1(uuid, text, text, integer)
  to service_role;

-- 4. crm_update_channel_token_refresh_v1 (server-only cron token refresh updater)
create or replace function public.crm_update_channel_token_refresh_v1(
  p_channel_account_id uuid,
  p_encrypted_access_token text default null,
  p_encrypted_refresh_token text default null,
  p_token_expires_at timestamptz default null,
  p_refresh_expires_at timestamptz default null,
  p_error text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_enc_access text := nullif(pg_catalog.btrim(p_encrypted_access_token), '');
  v_enc_refresh text := nullif(pg_catalog.btrim(p_encrypted_refresh_token), '');
  v_error text := nullif(pg_catalog.left(pg_catalog.btrim(p_error), 1000), '');
  v_saved public.crm_channel_accounts%rowtype;
begin
  if p_channel_account_id is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_enc_access is not null and (pg_catalog.char_length(v_enc_access) > 4096 or v_enc_access ~ '[\x00-\x1F\x7F]') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_enc_refresh is not null and (pg_catalog.char_length(v_enc_refresh) > 4096 or v_enc_refresh ~ '[\x00-\x1F\x7F]') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if v_error is not null then
    update public.crm_channel_accounts ca
       set last_refresh_error = v_error,
           version = ca.version + 1
     where ca.channel_account_id = p_channel_account_id
     returning * into v_saved;
  else
    if v_enc_access is null and v_enc_refresh is null and p_token_expires_at is null and p_refresh_expires_at is null then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;

    update public.crm_channel_accounts ca
       set encrypted_access_token = coalesce(v_enc_access, ca.encrypted_access_token),
           encrypted_refresh_token = coalesce(v_enc_refresh, ca.encrypted_refresh_token),
           token_expires_at = coalesce(p_token_expires_at, ca.token_expires_at),
           refresh_expires_at = coalesce(p_refresh_expires_at, ca.refresh_expires_at),
           last_refreshed_at = v_now,
           last_refresh_error = null,
           version = ca.version + 1
     where ca.channel_account_id = p_channel_account_id
     returning * into v_saved;
  end if;

  if not found then
    raise exception 'CHANNEL_ACCOUNT_NOT_FOUND' using errcode = 'P0002';
  end if;

  return pg_catalog.jsonb_build_object(
    'channel_account_id', v_saved.channel_account_id,
    'has_access_token', (v_saved.encrypted_access_token is not null),
    'has_refresh_token', (v_saved.encrypted_refresh_token is not null),
    'token_expires_at', public.crm__internal_iso_utc(v_saved.token_expires_at),
    'refresh_expires_at', public.crm__internal_iso_utc(v_saved.refresh_expires_at),
    'last_refreshed_at', public.crm__internal_iso_utc(v_saved.last_refreshed_at),
    'last_refresh_error', v_saved.last_refresh_error,
    'version', v_saved.version
  );
end;
$function$;

revoke all on function public.crm_update_channel_token_refresh_v1(
  uuid, text, text, timestamptz, timestamptz, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_update_channel_token_refresh_v1(
  uuid, text, text, timestamptz, timestamptz, text
) to service_role;

-- 5. crm_ingest_webhook_event_v1 (atomic webhook processor with echo dedup & contact merge)
create or replace function public.crm_ingest_webhook_event_v1(
  p_channel_kind text,
  p_external_account_id text,
  p_external_user_id text,
  p_sender_kind text,
  p_content_type text default 'TEXT',
  p_provider_msg_id text default null,
  p_body_text text default null,
  p_attachment_meta jsonb default '{}'::jsonb,
  p_external_display_name text default null,
  p_external_avatar_url text default null,
  p_explicit_phone text default null,
  p_tracking_ref text default null,
  p_echo_app_id text default null,
  p_event_at timestamptz default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_event_at timestamptz := coalesce(p_event_at, v_now);
  v_channel_kind text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_channel_kind, '')));
  v_ext_account_id text := nullif(pg_catalog.btrim(p_external_account_id), '');
  v_ext_user_id text := nullif(pg_catalog.btrim(p_external_user_id), '');
  v_sender_kind text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_sender_kind, '')));
  v_content_type text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_content_type, 'TEXT')));
  v_provider_msg_id text := nullif(pg_catalog.btrim(p_provider_msg_id), '');
  v_body_text text := nullif(pg_catalog.left(pg_catalog.btrim(p_body_text), 4000), '');
  v_attach jsonb := coalesce(p_attachment_meta, '{}'::jsonb);
  v_raw_display_name text;
  v_display_name text;
  v_avatar_url text := nullif(pg_catalog.left(pg_catalog.btrim(pg_catalog.regexp_replace(coalesce(p_external_avatar_url, ''), '[\x00-\x1F\x7F]+', '', 'g')), 1000), '');
  v_tracking_ref text := nullif(pg_catalog.btrim(p_tracking_ref), '');
  v_source_channel text;
  v_free_interval interval;
  v_account public.crm_channel_accounts%rowtype;
  v_conv public.crm_conversations%rowtype;
  v_existing_msg public.crm_conversation_messages%rowtype;
  v_extracted_phone text := null;
  v_ref_uuid_text text;
  v_ref_uuid uuid;
  v_ref_contact_id uuid := null;
  v_phone_contact_id uuid := null;
  v_phone_is_shared boolean := false;
  v_target_contact_id uuid := null;
  v_old_contact_id uuid := null;
  v_old_cycle public.crm_care_cycles%rowtype;
  v_target_cycle public.crm_care_cycles%rowtype;
  v_final_contact public.crm_contacts%rowtype;
  v_final_cycle public.crm_care_cycles%rowtype;
  v_merged_contact boolean := false;
  v_prot_expires timestamptz;
  v_has_phone boolean := false;
  v_phone_newly_captured boolean := false;
  v_body_folded text := '';
  v_keyword_hit boolean := false;
  v_new_turns integer := 0;
  v_trigger_attention boolean := false;
  v_preview text;
  v_msg_id uuid;
  v_stored_sender_kind text;
  v_stored_sender_name text;
  v_name_norm text;
  v_name_folded text;
  v_eff_mode text;
begin
  if v_channel_kind not in ('ZALO_OA', 'FACEBOOK_PAGE') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_ext_account_id is null or pg_catalog.char_length(v_ext_account_id) > 128 or v_ext_account_id ~ '[\x00-\x1F\x7F]' then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_ext_user_id is null or pg_catalog.char_length(v_ext_user_id) > 160 or v_ext_user_id ~ '[\x00-\x1F\x7F]' then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_sender_kind not in ('INBOUND_CUSTOMER', 'OUTBOUND_BOT', 'OUTBOUND_AGENT', 'SYSTEM_EVENT') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_content_type not in ('TEXT', 'IMAGE', 'FILE', 'STICKER', 'ZNS_INVITE', 'POSTBACK') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_provider_msg_id is not null and (pg_catalog.char_length(v_provider_msg_id) > 200 or v_provider_msg_id ~ '[\x00-\x1F\x7F]') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if pg_catalog.jsonb_typeof(v_attach) <> 'object' then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  select ca.*
    into v_account
    from public.crm_channel_accounts ca
   where ca.channel_kind = v_channel_kind
     and ca.external_account_id = v_ext_account_id;

  if not found then
    raise exception 'CHANNEL_ACCOUNT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if not v_account.active then
    return pg_catalog.jsonb_build_object(
      'deduplicated', false,
      'ignored', true,
      'reason', 'CHANNEL_INACTIVE',
      'channel_account_id', v_account.channel_account_id
    );
  end if;

  v_source_channel := case when v_channel_kind = 'ZALO_OA' then 'ZALO_OA' else 'FACEBOOK' end;
  v_free_interval := case when v_channel_kind = 'ZALO_OA' then interval '48 hours' else interval '24 hours' end;

  v_raw_display_name := nullif(
    pg_catalog.left(
      pg_catalog.btrim(
        pg_catalog.regexp_replace(
          pg_catalog.regexp_replace(coalesce(p_external_display_name, ''), '[\x00-\x1F\x7F]+', ' ', 'g'),
          '\s+',
          ' ',
          'g'
        )
      ),
      160
    ),
    ''
  );
  v_display_name := coalesce(
    v_raw_display_name,
    'Khách ' || case when v_channel_kind = 'ZALO_OA' then 'Zalo ' else 'Facebook ' end || pg_catalog.right(v_ext_user_id, 6)
  );

  v_preview := case
    when v_body_text is not null then
      pg_catalog.left(
        pg_catalog.btrim(
          pg_catalog.regexp_replace(
            pg_catalog.regexp_replace(v_body_text, '[\x00-\x1F\x7F]+', ' ', 'g'),
            '\s+',
            ' ',
            'g'
          )
        ),
        280
      )
    when v_content_type = 'IMAGE' then '[Hình ảnh]'
    when v_content_type = 'FILE' then '[Tệp đính kèm]'
    when v_content_type = 'STICKER' then '[Nhãn dán]'
    when v_content_type = 'ZNS_INVITE' then '[Lời mời ZNS]'
    when v_content_type = 'POSTBACK' then '[Tương tác nút bấm]'
    else '[Tin nhắn]'
  end;

  -- Extract phone & resolve tracking ref BEFORE locking so advisory lock order is deterministic
  if v_sender_kind in ('INBOUND_CUSTOMER', 'SYSTEM_EVENT') then
    v_extracted_phone := coalesce(
      public.crm__internal_normalize_phone(p_explicit_phone),
      case when v_sender_kind = 'INBOUND_CUSTOMER' then public.crm__internal_extract_first_vn_phone(v_body_text) else null end
    );

    if v_tracking_ref is not null then
      if v_tracking_ref ~* '^apply_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        v_ref_uuid_text := pg_catalog.substr(v_tracking_ref, 7);
        v_ref_uuid := v_ref_uuid_text::uuid;
        select ls.contact_id
          into v_ref_contact_id
          from public.crm_lead_sources ls
         where ls.application_id = v_ref_uuid
         order by ls.captured_at desc
         limit 1;
        if v_ref_contact_id is null and v_extracted_phone is null then
          select public.crm__internal_normalize_phone(a.applicant_phone)
            into v_extracted_phone
            from public.recruitment_job_applications a
           where a.application_id = v_ref_uuid;
        end if;
      elsif v_tracking_ref ~* '^contact_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        v_ref_uuid_text := pg_catalog.substr(v_tracking_ref, 9);
        v_ref_uuid := v_ref_uuid_text::uuid;
        select ct.contact_id
          into v_ref_contact_id
          from public.crm_contacts ct
         where ct.contact_id = v_ref_uuid;
      elsif v_tracking_ref ~* '^cycle_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        v_ref_uuid_text := pg_catalog.substr(v_tracking_ref, 7);
        v_ref_uuid := v_ref_uuid_text::uuid;
        select c.contact_id
          into v_ref_contact_id
          from public.crm_care_cycles c
         where c.care_cycle_id = v_ref_uuid;
      end if;
    end if;
  end if;

  -- Canonical Lock Order: (1) conv_ext -> (2) phone -> (3) crm_conversations -> (4) crm_contacts -> (5) crm_care_cycles
  perform pg_catalog.pg_advisory_xact_lock(
    public.crm__internal_lock_key('conv_ext:' || v_account.channel_account_id::text || ':' || v_ext_user_id)
  );
  if v_extracted_phone is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      public.crm__internal_lock_key('phone:' || v_extracted_phone)
    );
  end if;

  select cv.*
    into v_conv
    from public.crm_conversations cv
   where cv.channel_account_id = v_account.channel_account_id
     and cv.external_user_id = v_ext_user_id
   for update;

  -- Idempotent dedup & echo reconciliation on (conversation_id, provider_msg_id)
  if v_conv.conversation_id is not null and v_provider_msg_id is not null then
    select m.*
      into v_existing_msg
      from public.crm_conversation_messages m
     where m.conversation_id = v_conv.conversation_id
       and m.provider_msg_id = v_provider_msg_id;

    if found then
      if v_sender_kind in ('OUTBOUND_BOT', 'OUTBOUND_AGENT')
         and v_existing_msg.sender_kind in ('OUTBOUND_AGENT', 'OUTBOUND_ZNS') then
        if v_existing_msg.delivery_status = 'SENT' then
          update public.crm_conversation_messages m
             set delivery_status = 'DELIVERED',
                 error_code = null
           where m.message_id = v_existing_msg.message_id;
        end if;

        return pg_catalog.jsonb_build_object(
          'deduplicated', true,
          'echo_upgraded', (v_existing_msg.delivery_status = 'SENT'),
          'conversation_id', v_conv.conversation_id,
          'contact_id', v_conv.contact_id,
          'care_cycle_id', v_conv.care_cycle_id,
          'message_id', v_existing_msg.message_id,
          'sender_kind', v_existing_msg.sender_kind,
          'has_phone', v_conv.has_phone,
          'phone_captured', false,
          'merged_contact', false
        );
      end if;

      return pg_catalog.jsonb_build_object(
        'deduplicated', true,
        'echo_upgraded', false,
        'conversation_id', v_conv.conversation_id,
        'contact_id', v_conv.contact_id,
        'care_cycle_id', v_conv.care_cycle_id,
        'message_id', v_existing_msg.message_id,
        'sender_kind', v_existing_msg.sender_kind,
        'has_phone', v_conv.has_phone,
        'phone_captured', false,
        'merged_contact', false
      );
    end if;
  end if;

  -- Branch A: NEW Echo not written by BI CRM -> store as OUTBOUND_BOT
  if v_sender_kind in ('OUTBOUND_BOT', 'OUTBOUND_AGENT') then
    v_stored_sender_kind := 'OUTBOUND_BOT';
    v_stored_sender_name := 'Bot Trợ lý OA';

    if v_conv.conversation_id is null then
      v_name_norm := public.worker_identity_normalize_name(v_display_name);
      v_name_folded := public.crm__internal_fold_vietnamese(v_display_name);

      insert into public.crm_contacts (
        full_name, full_name_norm, full_name_folded, created_at, updated_at
      ) values (
        v_display_name, v_name_norm, v_name_folded, v_event_at, v_event_at
      ) returning * into v_final_contact;

      insert into public.crm_conversations (
        channel_account_id, external_user_id, contact_id, care_cycle_id,
        external_display_name, external_avatar_url, has_phone,
        handover_mode, last_outbound_at, last_message_preview, last_message_at,
        created_at, updated_at
      ) values (
        v_account.channel_account_id, v_ext_user_id, v_final_contact.contact_id, null,
        v_display_name, v_avatar_url, false,
        'BOT_ACTIVE', v_event_at, v_preview, v_event_at,
        v_event_at, v_event_at
      ) returning * into v_conv;
    else
      -- Preserve waiting_agent_reply_since, unread_count & HUMAN_TALKING handover
      update public.crm_conversations cv
         set last_outbound_at = greatest(coalesce(cv.last_outbound_at, v_event_at), v_event_at),
             last_message_preview = v_preview,
             last_message_at = greatest(cv.last_message_at, v_event_at),
             version = cv.version + 1
       where cv.conversation_id = v_conv.conversation_id
       returning * into v_conv;
    end if;

    insert into public.crm_conversation_messages (
      conversation_id, provider_msg_id, sender_kind, sender_display_name,
      content_type, body_text, attachment_meta, delivery_status, created_at
    ) values (
      v_conv.conversation_id, v_provider_msg_id, v_stored_sender_kind, v_stored_sender_name,
      v_content_type, v_body_text,
      case
        when p_echo_app_id is not null and pg_catalog.btrim(p_echo_app_id) <> ''
          then v_attach || pg_catalog.jsonb_build_object('echo_app_id', pg_catalog.btrim(p_echo_app_id))
        else v_attach
      end,
      'DELIVERED', v_event_at
    ) returning message_id into v_msg_id;

    v_eff_mode := case
      when v_conv.handover_mode = 'HUMAN_TALKING' and v_conv.human_active_until is not null and v_conv.human_active_until > v_now
        then 'HUMAN_TALKING'
      else 'BOT_ACTIVE'
    end;

    return pg_catalog.jsonb_build_object(
      'deduplicated', false,
      'echo_upgraded', false,
      'conversation_id', v_conv.conversation_id,
      'contact_id', v_conv.contact_id,
      'care_cycle_id', v_conv.care_cycle_id,
      'message_id', v_msg_id,
      'sender_kind', v_stored_sender_kind,
      'has_phone', v_conv.has_phone,
      'phone_captured', false,
      'merged_contact', false,
      'needs_human_attention', v_conv.needs_human_attention,
      'handover_mode', v_conv.handover_mode,
      'effective_handover_mode', v_eff_mode
    );
  end if;

  -- Branch B: INBOUND_CUSTOMER or SYSTEM_EVENT
  if v_extracted_phone is not null then
    -- Match active unshared owner first (preferring active ASSIGNED cycle in protection window)
    select cp.contact_id
      into v_phone_contact_id
      from public.crm_contact_phones cp
      left join public.crm_care_cycles c
        on c.contact_id = cp.contact_id
       and c.queue_state in ('QUEUED', 'ASSIGNED')
     where cp.phone_normalized = v_extracted_phone
       and cp.active = true
       and cp.is_shared_phone = false
     order by (c.queue_state = 'ASSIGNED') desc, (c.queue_state = 'QUEUED') desc, cp.created_at asc
     limit 1;

    if v_phone_contact_id is null then
      select exists (
        select 1 from public.crm_contact_phones cp
         where cp.phone_normalized = v_extracted_phone
           and cp.active = true
           and cp.is_shared_phone = true
      ) into v_phone_is_shared;

      if v_phone_is_shared then
        select cp.contact_id
          into v_phone_contact_id
          from public.crm_contact_phones cp
          join public.crm_contacts ct on ct.contact_id = cp.contact_id
          left join public.crm_care_cycles c
            on c.contact_id = cp.contact_id
           and c.queue_state in ('QUEUED', 'ASSIGNED')
         where cp.phone_normalized = v_extracted_phone
           and cp.active = true
           and ct.full_name_folded = public.crm__internal_fold_vietnamese(coalesce(v_conv.external_display_name, v_display_name))
         order by (c.queue_state = 'ASSIGNED') desc, (c.queue_state = 'QUEUED') desc, ct.created_at asc
         limit 1;
      end if;
    end if;
  end if;

  v_target_contact_id := coalesce(v_phone_contact_id, v_ref_contact_id);

  if v_conv.conversation_id is null then
    if v_target_contact_id is not null then
      select ct.*
        into v_final_contact
        from public.crm_contacts ct
       where ct.contact_id = v_target_contact_id
       for update;
      v_merged_contact := true;
    else
      v_name_norm := public.worker_identity_normalize_name(v_display_name);
      v_name_folded := public.crm__internal_fold_vietnamese(v_display_name);
      insert into public.crm_contacts (
        full_name, full_name_norm, full_name_folded, created_at, updated_at
      ) values (
        v_display_name, v_name_norm, v_name_folded, v_event_at, v_event_at
      ) returning * into v_final_contact;
    end if;

    select c.*
      into v_final_cycle
      from public.crm_care_cycles c
     where c.contact_id = v_final_contact.contact_id
       and c.queue_state in ('QUEUED', 'ASSIGNED')
     for update;
  else
    v_old_contact_id := v_conv.contact_id;
    if v_target_contact_id is not null and v_target_contact_id <> v_old_contact_id then
      -- Lock both contacts in ascending contact_id order
      perform 1
        from public.crm_contacts ct
       where ct.contact_id in (v_old_contact_id, v_target_contact_id)
       order by ct.contact_id asc
       for update;

      -- Lock any open cycles for both contacts in ascending care_cycle_id order
      perform 1
        from public.crm_care_cycles c
       where c.contact_id in (v_old_contact_id, v_target_contact_id)
         and c.queue_state in ('QUEUED', 'ASSIGNED')
       order by c.care_cycle_id asc
       for update;

      select ct.*
        into v_final_contact
        from public.crm_contacts ct
       where ct.contact_id = v_target_contact_id;

      select c.*
        into v_old_cycle
        from public.crm_care_cycles c
       where c.contact_id = v_old_contact_id
         and c.queue_state in ('QUEUED', 'ASSIGNED');

      select c.*
        into v_target_cycle
        from public.crm_care_cycles c
       where c.contact_id = v_target_contact_id
         and c.queue_state in ('QUEUED', 'ASSIGNED');

      if v_target_cycle.care_cycle_id is not null then
        -- Target contact already has an open cycle (e.g., Agent A's protected ASSIGNED or QUEUED)
        if v_old_cycle.care_cycle_id is not null then
          update public.crm_care_cycles c
             set queue_state = 'CLOSED',
                 stage = 'CLOSED_NO_CONVERT',
                 close_reason_code = 'MERGED_INTO_EXISTING_CONTACT',
                 close_note = pg_catalog.left('Merged into contact ' || v_target_contact_id::text, 1000),
                 closed_at = v_event_at,
                 next_action_due_at = null,
                 version = c.version + 1
           where c.care_cycle_id = v_old_cycle.care_cycle_id;

          insert into public.crm_care_cycle_tags (care_cycle_id, tag_id, tagged_by_app_user_id, tagged_at)
          select v_target_cycle.care_cycle_id, cct.tag_id, cct.tagged_by_app_user_id, cct.tagged_at
            from public.crm_care_cycle_tags cct
           where cct.care_cycle_id = v_old_cycle.care_cycle_id
          on conflict (care_cycle_id, tag_id) do nothing;
        end if;

        if v_target_cycle.queue_state = 'ASSIGNED' then
          v_prot_expires := public.crm__internal_cycle_protection_expires_at(v_target_cycle.care_cycle_id);
          if v_old_cycle.care_cycle_id is not null
             and v_old_cycle.queue_state = 'ASSIGNED'
             and v_old_cycle.assigned_app_user_id is not null
             and v_target_cycle.assigned_app_user_id is distinct from v_old_cycle.assigned_app_user_id
             and v_prot_expires <= v_now then
            -- Protection expired: transfer open cycle to the active social-chat agent
            update public.crm_care_cycles c
               set assigned_app_user_id = v_old_cycle.assigned_app_user_id,
                   assigned_person_id = v_old_cycle.assigned_person_id,
                   assigned_at = v_event_at,
                   stage = case when c.stage = 'NEW' then 'CONTACTING' else c.stage end,
                   version = c.version + 1
             where c.care_cycle_id = v_target_cycle.care_cycle_id
             returning * into v_target_cycle;
          elsif (v_old_cycle.care_cycle_id is null or v_old_cycle.queue_state <> 'ASSIGNED')
                and v_prot_expires <= v_now then
            -- Protection expired with no active social-chat agent: requeue rather than revive expired owner
            update public.crm_care_cycles c
               set queue_state = 'QUEUED',
                   stage = 'NEW',
                   assigned_app_user_id = null,
                   assigned_person_id = null,
                   assigned_at = null,
                   version = c.version + 1
             where c.care_cycle_id = v_target_cycle.care_cycle_id
             returning * into v_target_cycle;
          end if;
        elsif v_target_cycle.queue_state = 'QUEUED'
              and v_old_cycle.care_cycle_id is not null
              and v_old_cycle.queue_state = 'ASSIGNED'
              and v_old_cycle.assigned_app_user_id is not null then
          -- Preserve active social-chat agent when merging onto an existing QUEUED cycle
          update public.crm_care_cycles c
             set queue_state = 'ASSIGNED',
                 stage = case when c.stage = 'NEW' then 'CONTACTING' else c.stage end,
                 assigned_app_user_id = v_old_cycle.assigned_app_user_id,
                 assigned_person_id = v_old_cycle.assigned_person_id,
                 assigned_at = v_event_at,
                 version = c.version + 1
           where c.care_cycle_id = v_target_cycle.care_cycle_id
           returning * into v_target_cycle;
        end if;

        v_final_cycle := v_target_cycle;
      elsif v_old_cycle.care_cycle_id is not null then
        -- Target contact has no open cycle: close stub cycle cleanly & carry assignment onto target contact
        update public.crm_care_cycles c
           set queue_state = 'CLOSED',
               stage = 'CLOSED_NO_CONVERT',
               close_reason_code = 'MERGED_INTO_EXISTING_CONTACT',
               close_note = pg_catalog.left('Merged into contact ' || v_target_contact_id::text, 1000),
               closed_at = v_event_at,
               next_action_due_at = null,
               version = c.version + 1
         where c.care_cycle_id = v_old_cycle.care_cycle_id;

        insert into public.crm_care_cycles (
          contact_id, queue_state, stage,
          assigned_app_user_id, assigned_person_id, assigned_at,
          first_attempt_at, last_attempt_at, last_meaningful_touch_at,
          last_outcome_code, next_action_due_at,
          latest_source_channel, latest_source_at,
          target_project_id, target_industrial_park_id, target_brief_id,
          has_new_inbound_touch, reapplied_after_dnc, created_at, updated_at
        ) values (
          v_target_contact_id, v_old_cycle.queue_state, v_old_cycle.stage,
          v_old_cycle.assigned_app_user_id, v_old_cycle.assigned_person_id, v_old_cycle.assigned_at,
          v_old_cycle.first_attempt_at, v_old_cycle.last_attempt_at, v_old_cycle.last_meaningful_touch_at,
          v_old_cycle.last_outcome_code, v_old_cycle.next_action_due_at,
          v_source_channel, greatest(coalesce(v_old_cycle.latest_source_at, v_event_at), v_event_at),
          coalesce(v_old_cycle.target_project_id, v_final_contact.desired_project_id),
          coalesce(v_old_cycle.target_industrial_park_id, v_final_contact.desired_industrial_park_id),
          v_old_cycle.target_brief_id,
          true, v_old_cycle.reapplied_after_dnc or v_final_contact.do_not_contact,
          v_event_at, v_event_at
        ) returning * into v_final_cycle;

        insert into public.crm_care_cycle_tags (care_cycle_id, tag_id, tagged_by_app_user_id, tagged_at)
        select v_final_cycle.care_cycle_id, cct.tag_id, cct.tagged_by_app_user_id, cct.tagged_at
          from public.crm_care_cycle_tags cct
         where cct.care_cycle_id = v_old_cycle.care_cycle_id
        on conflict (care_cycle_id, tag_id) do nothing;
      end if;

      v_merged_contact := true;
    else
      select ct.*
        into v_final_contact
        from public.crm_contacts ct
       where ct.contact_id = v_old_contact_id
       for update;

      select c.*
        into v_final_cycle
        from public.crm_care_cycles c
       where c.contact_id = v_final_contact.contact_id
         and c.queue_state in ('QUEUED', 'ASSIGNED')
       for update;
    end if;
  end if;

  -- Attach extracted phone to final contact if not already attached
  if v_extracted_phone is not null then
    insert into public.crm_contact_phones (
      contact_id, phone_normalized, is_primary, is_shared_phone, active
    ) values (
      v_final_contact.contact_id,
      v_extracted_phone,
      not exists (
        select 1 from public.crm_contact_phones p
         where p.contact_id = v_final_contact.contact_id and p.active = true and p.is_primary = true
      ),
      v_phone_is_shared,
      true
    )
    on conflict (contact_id, phone_normalized) do update
      set active = true,
          is_shared_phone = public.crm_contact_phones.is_shared_phone or excluded.is_shared_phone;
  end if;

  select exists (
    select 1 from public.crm_contact_phones cp
     where cp.contact_id = v_final_contact.contact_id
       and cp.active = true
  ) into v_has_phone;

  v_phone_newly_captured := v_has_phone and not coalesce(v_conv.has_phone, false);

  -- Care cycle update or open when phone is captured
  if v_final_cycle.care_cycle_id is not null then
    if v_sender_kind = 'INBOUND_CUSTOMER' then
      update public.crm_care_cycles c
         set has_new_inbound_touch = true,
             last_meaningful_touch_at = case
               when c.queue_state = 'ASSIGNED'
                 then greatest(coalesce(c.last_meaningful_touch_at, v_event_at), v_event_at)
               else c.last_meaningful_touch_at
             end,
             latest_source_channel = v_source_channel,
             latest_source_at = greatest(coalesce(c.latest_source_at, v_event_at), v_event_at),
             reapplied_after_dnc = c.reapplied_after_dnc or v_final_contact.do_not_contact,
             version = c.version + 1
       where c.care_cycle_id = v_final_cycle.care_cycle_id
       returning * into v_final_cycle;
    end if;
  elsif v_has_phone and v_sender_kind = 'INBOUND_CUSTOMER' then
    insert into public.crm_care_cycles (
      contact_id, queue_state, stage,
      latest_source_channel, latest_source_at,
      target_project_id, target_industrial_park_id,
      has_new_inbound_touch, reapplied_after_dnc,
      created_at, updated_at
    ) values (
      v_final_contact.contact_id, 'QUEUED', 'NEW',
      v_source_channel, v_event_at,
      v_final_contact.desired_project_id, v_final_contact.desired_industrial_park_id,
      true, v_final_contact.do_not_contact,
      v_event_at, v_event_at
    ) returning * into v_final_cycle;
  end if;

  if v_sender_kind = 'INBOUND_CUSTOMER' then
    v_new_turns := coalesce(v_conv.inbound_turn_count, 0) + 1;
    v_body_folded := coalesce(public.crm__internal_fold_vietnamese(v_body_text), '');
    v_keyword_hit := (
      v_body_folded like '%nhan vien%'
      or v_body_folded like '%tu van%'
      or v_body_folded like '%nguoi that%'
      or v_body_folded like '%goi cho%'
    );
    v_trigger_attention := (
      (not v_has_phone and v_new_turns >= 2)
      or v_keyword_hit
      or v_phone_newly_captured
    );
  else
    v_new_turns := coalesce(v_conv.inbound_turn_count, 0);
  end if;

  if v_conv.conversation_id is null then
    insert into public.crm_conversations (
      channel_account_id, external_user_id, contact_id, care_cycle_id,
      external_display_name, external_avatar_url,
      has_phone, inbound_turn_count, needs_human_attention,
      handover_mode,
      window_free_until, window_api_until,
      unread_count,
      last_customer_message_at, waiting_agent_reply_since,
      last_message_preview, last_message_at,
      created_at, updated_at
    ) values (
      v_account.channel_account_id, v_ext_user_id, v_final_contact.contact_id, v_final_cycle.care_cycle_id,
      v_display_name, v_avatar_url,
      v_has_phone, v_new_turns, v_trigger_attention,
      'BOT_ACTIVE',
      case when v_sender_kind = 'INBOUND_CUSTOMER' then v_event_at + v_free_interval else null end,
      case when v_sender_kind = 'INBOUND_CUSTOMER' then v_event_at + interval '7 days' else null end,
      case when v_sender_kind = 'INBOUND_CUSTOMER' then 1 else 0 end,
      case when v_sender_kind = 'INBOUND_CUSTOMER' then v_event_at else null end,
      case when v_sender_kind = 'INBOUND_CUSTOMER' then v_event_at else null end,
      v_preview, v_event_at,
      v_event_at, v_event_at
    ) returning * into v_conv;
  else
    update public.crm_conversations cv
       set contact_id = v_final_contact.contact_id,
           care_cycle_id = coalesce(v_final_cycle.care_cycle_id, cv.care_cycle_id),
           external_display_name = coalesce(v_raw_display_name, cv.external_display_name),
           external_avatar_url = coalesce(v_avatar_url, cv.external_avatar_url),
           has_phone = v_has_phone,
           inbound_turn_count = v_new_turns,
           needs_human_attention = cv.needs_human_attention or v_trigger_attention,
           window_free_until = case
             when v_sender_kind = 'INBOUND_CUSTOMER'
               then greatest(coalesce(cv.window_free_until, v_event_at + v_free_interval), v_event_at + v_free_interval)
             else cv.window_free_until
           end,
           window_api_until = case
             when v_sender_kind = 'INBOUND_CUSTOMER'
               then greatest(coalesce(cv.window_api_until, v_event_at + interval '7 days'), v_event_at + interval '7 days')
             else cv.window_api_until
           end,
           unread_count = case
             when v_sender_kind = 'INBOUND_CUSTOMER' then cv.unread_count + 1
             else cv.unread_count
           end,
           last_customer_message_at = case
             when v_sender_kind = 'INBOUND_CUSTOMER'
               then greatest(coalesce(cv.last_customer_message_at, v_event_at), v_event_at)
             else cv.last_customer_message_at
           end,
           waiting_agent_reply_since = case
             when v_sender_kind = 'INBOUND_CUSTOMER'
               then coalesce(cv.waiting_agent_reply_since, v_event_at)
             else cv.waiting_agent_reply_since
           end,
           last_message_preview = v_preview,
           last_message_at = greatest(cv.last_message_at, v_event_at),
           version = cv.version + 1
     where cv.conversation_id = v_conv.conversation_id
     returning * into v_conv;
  end if;

  if v_final_cycle.care_cycle_id is not null and v_sender_kind = 'INBOUND_CUSTOMER' then
    insert into public.crm_lead_sources (
      contact_id, care_cycle_id, source_channel, idempotency_source_key,
      external_ref, raw_context, captured_at
    ) values (
      v_final_contact.contact_id,
      v_final_cycle.care_cycle_id,
      v_source_channel,
      'inbox:' || v_channel_kind || ':' || v_conv.conversation_id::text || ':' || v_final_cycle.care_cycle_id::text,
      pg_catalog.left(v_ext_user_id, 160),
      pg_catalog.jsonb_strip_nulls(
        pg_catalog.jsonb_build_object(
          'channel_account_id', v_account.channel_account_id,
          'conversation_id', v_conv.conversation_id,
          'tracking_ref', v_tracking_ref
        )
      ),
      v_event_at
    ) on conflict (idempotency_source_key) do nothing;
  end if;

  insert into public.crm_conversation_messages (
    conversation_id, provider_msg_id, sender_kind, sender_display_name,
    content_type, body_text, attachment_meta, extracted_phone_normalized,
    delivery_status, created_at
  ) values (
    v_conv.conversation_id,
    v_provider_msg_id,
    v_sender_kind,
    case when v_sender_kind = 'INBOUND_CUSTOMER' then v_conv.external_display_name else 'Hệ thống' end,
    v_content_type,
    v_body_text,
    case
      when v_tracking_ref is not null then v_attach || pg_catalog.jsonb_build_object('tracking_ref', v_tracking_ref)
      else v_attach
    end,
    v_extracted_phone,
    'DELIVERED',
    v_event_at
  ) returning message_id into v_msg_id;

  v_eff_mode := case
    when v_conv.handover_mode = 'HUMAN_TALKING' and v_conv.human_active_until is not null and v_conv.human_active_until > v_now
      then 'HUMAN_TALKING'
    else 'BOT_ACTIVE'
  end;

  return pg_catalog.jsonb_build_object(
    'deduplicated', false,
    'echo_upgraded', false,
    'conversation_id', v_conv.conversation_id,
    'contact_id', v_conv.contact_id,
    'care_cycle_id', v_conv.care_cycle_id,
    'message_id', v_msg_id,
    'sender_kind', v_sender_kind,
    'has_phone', v_conv.has_phone,
    'phone_captured', v_phone_newly_captured,
    'extracted_phone_normalized', v_extracted_phone,
    'merged_contact', v_merged_contact,
    'needs_human_attention', v_conv.needs_human_attention,
    'handover_mode', v_conv.handover_mode,
    'effective_handover_mode', v_eff_mode
  );
end;
$function$;

revoke all on function public.crm_ingest_webhook_event_v1(
  text, text, text, text, text, text, text, jsonb, text, text, text, text, text, timestamptz
) from public, anon, authenticated, service_role;
grant execute on function public.crm_ingest_webhook_event_v1(
  text, text, text, text, text, text, text, jsonb, text, text, text, text, text, timestamptz
) to service_role;

-- 6. crm_list_conversations_v1 (role-scoped inbox with live bucket_counts, SLA & phone redaction)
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
  v_can_self_claim boolean;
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
  v_can_self_claim := coalesce((v_access->>'can_self_claim_queue')::boolean, false);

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
    if v_bucket = 'CLAIMABLE_QUEUE' and not v_can_self_claim then
      raise exception 'CRM_SELF_CLAIM_DISABLED' using errcode = 'PT403';
    end if;
    if p_assigned_app_user_id is not null and p_assigned_app_user_id <> p_app_user_id then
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
      c.target_project_id,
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
      cv.unread_count,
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
      (c.care_cycle_id is not null and c.queue_state = 'ASSIGNED') as is_assigned_open,
      (c.care_cycle_id is not null and c.queue_state = 'ASSIGNED' and c.assigned_app_user_id = p_app_user_id) as is_assigned_to_me,
      (
        not (c.care_cycle_id is not null and c.queue_state = 'ASSIGNED')
        and (c.queue_state = 'QUEUED' or cv.needs_human_attention = true)
      ) as is_needs_assignment,
      (
        not (c.care_cycle_id is not null and c.queue_state = 'ASSIGNED')
        and coalesce(c.queue_state, 'NONE') <> 'CLOSED'
        and not (
          cv.handover_mode = 'HUMAN_TALKING'
          and cv.human_active_until is not null
          and cv.human_active_until > v_now
        )
      ) as is_bot_active,
      (
        (c.care_cycle_id is not null and c.queue_state = 'ASSIGNED')
        or (
          cv.handover_mode = 'HUMAN_TALKING'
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
       or (c.care_cycle_id is not null and c.queue_state = 'ASSIGNED' and c.assigned_app_user_id = p_app_user_id)
       or (
         v_can_self_claim
         and not (c.care_cycle_id is not null and c.queue_state = 'ASSIGNED')
         and (c.queue_state = 'QUEUED' or cv.needs_human_attention = true)
       )
     )
  ),
  filtered as (
    select
      b.*,
      (not v_can_manage and not b.is_assigned_to_me) as must_mask
    from base b
    where (
            (v_bucket = 'ALL')
            or (v_bucket = 'NEEDS_ASSIGNMENT' and b.is_needs_assignment)
            or (v_bucket = 'BOT_ACTIVE' and b.is_bot_active)
            or (v_bucket = 'HUMAN_ACTIVE' and b.is_human_active)
            or (v_bucket = 'CAPTURED_OR_CONVERTED' and b.is_captured_or_converted)
            or (v_bucket = 'MY_ASSIGNED' and b.is_assigned_to_me)
            or (v_bucket = 'CLAIMABLE_QUEUE' and b.is_needs_assignment)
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
          'claimable_queue', case
            when v_can_self_claim then pg_catalog.count(*) filter (where b.is_needs_assignment)::integer
            else 0
          end,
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
              'assigned_display_name', au.display_name,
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

-- 7. crm_get_conversation_thread_v1 (thread + redaction + clean null fallback for ZNS Invite CTA)
create or replace function public.crm_get_conversation_thread_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_conversation_id uuid default null,
  p_care_cycle_id uuid default null,
  p_contact_id uuid default null,
  p_limit integer default 60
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
  v_can_self_claim boolean;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_limit integer := coalesce(p_limit, 60);
  v_conv public.crm_conversations%rowtype;
  v_conv_found boolean := false;
  v_account public.crm_channel_accounts%rowtype;
  v_cycle public.crm_care_cycles%rowtype;
  v_cycle_found boolean := false;
  v_contact public.crm_contacts%rowtype;
  v_is_assigned_open boolean := false;
  v_is_assigned_to_me boolean := false;
  v_mask boolean := false;
  v_free_open boolean := false;
  v_api_open boolean := false;
  v_human_active boolean := false;
  v_sla_breached boolean := false;
  v_messages jsonb := '[]'::jsonb;
  v_tags jsonb := '[]'::jsonb;
  v_phones jsonb := '[]'::jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);
  v_can_self_claim := coalesce((v_access->>'can_self_claim_queue')::boolean, false);

  if p_conversation_id is null and p_care_cycle_id is null and p_contact_id is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_limit not between 1 and 200 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if p_conversation_id is not null then
    select cv.* into v_conv
      from public.crm_conversations cv
     where cv.conversation_id = p_conversation_id;
    if not found then
      raise exception 'CONVERSATION_NOT_FOUND' using errcode = 'P0002';
    end if;
    v_conv_found := true;

    select ct.* into v_contact
      from public.crm_contacts ct
     where ct.contact_id = v_conv.contact_id;

    select c.* into v_cycle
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
  elsif p_care_cycle_id is not null then
    select c.* into v_cycle
      from public.crm_care_cycles c
     where c.care_cycle_id = p_care_cycle_id;
    if not found then
      raise exception 'CARE_CYCLE_NOT_FOUND' using errcode = 'P0002';
    end if;
    v_cycle_found := true;

    select ct.* into v_contact
      from public.crm_contacts ct
     where ct.contact_id = v_cycle.contact_id;

    select cv.* into v_conv
      from public.crm_conversations cv
     where cv.care_cycle_id = v_cycle.care_cycle_id
        or cv.contact_id = v_cycle.contact_id
     order by (cv.care_cycle_id = v_cycle.care_cycle_id) desc, cv.last_message_at desc, cv.conversation_id desc
     limit 1;
    v_conv_found := found;
  else
    select ct.* into v_contact
      from public.crm_contacts ct
     where ct.contact_id = p_contact_id;
    if not found then
      raise exception 'CONTACT_NOT_FOUND' using errcode = 'P0002';
    end if;

    select cv.* into v_conv
      from public.crm_conversations cv
     where cv.contact_id = v_contact.contact_id
     order by cv.last_message_at desc, cv.conversation_id desc
     limit 1;
    v_conv_found := found;

    select c.* into v_cycle
      from public.crm_care_cycles c
     where c.contact_id = v_contact.contact_id
     order by (c.queue_state in ('ASSIGNED', 'QUEUED')) desc,
              (v_conv_found and c.care_cycle_id = v_conv.care_cycle_id) desc,
              c.created_at desc
     limit 1;
    v_cycle_found := found;
  end if;

  v_is_assigned_open := (v_cycle_found and v_cycle.queue_state = 'ASSIGNED');
  v_is_assigned_to_me := (v_is_assigned_open and v_cycle.assigned_app_user_id = p_app_user_id);

  if not v_can_manage then
    if v_is_assigned_open and not v_is_assigned_to_me then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
    if not v_is_assigned_open and not v_can_self_claim then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
  end if;

  v_mask := (not v_can_manage and not v_is_assigned_to_me);

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'contact_phone_id', cp.contact_phone_id,
        'phone_normalized', case
          when v_mask then public.crm__internal_mask_phone(cp.phone_normalized)
          else cp.phone_normalized
        end,
        'is_primary', cp.is_primary,
        'is_shared_phone', cp.is_shared_phone,
        'active', cp.active
      )
      order by cp.is_primary desc, cp.created_at asc
    ),
    '[]'::jsonb
  )
    into v_phones
    from public.crm_contact_phones cp
   where cp.contact_id = v_contact.contact_id
     and cp.active = true;

  if v_cycle_found then
    select coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'tag_id', t.tag_id,
          'code', t.code,
          'label', t.label,
          'color_key', t.color_key,
          'stage_hint', t.stage_hint
        )
        order by t.sort_order asc, t.label asc, t.tag_id asc
      ),
      '[]'::jsonb
    )
      into v_tags
      from public.crm_care_cycle_tags cct
      join public.crm_tags t on t.tag_id = cct.tag_id
     where cct.care_cycle_id = v_cycle.care_cycle_id;
  end if;

  if v_conv_found then
    select ca.* into v_account
      from public.crm_channel_accounts ca
     where ca.channel_account_id = v_conv.channel_account_id;

    v_free_open := (v_conv.window_free_until is not null and v_conv.window_free_until > v_now);
    v_api_open := (v_conv.window_api_until is not null and v_conv.window_api_until > v_now);
    v_human_active := (
      v_conv.handover_mode = 'HUMAN_TALKING'
      and v_conv.human_active_until is not null
      and v_conv.human_active_until > v_now
    );
    v_sla_breached := (
      v_conv.waiting_agent_reply_since is not null
      and v_conv.waiting_agent_reply_since <= v_now - interval '10 minutes'
      and coalesce(case when v_cycle_found then v_cycle.queue_state else 'OPEN' end, 'OPEN') <> 'CLOSED'
    );

    select coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'message_id', m.message_id,
          'conversation_id', m.conversation_id,
          'provider_msg_id', m.provider_msg_id,
          'sender_kind', m.sender_kind,
          'sender_app_user_id', m.sender_app_user_id,
          'sender_display_name', m.sender_display_name,
          'content_type', m.content_type,
          'body_text', case
            when v_mask then public.crm__internal_redact_phones_in_text(m.body_text)
            else m.body_text
          end,
          'attachment_meta', case
            when v_mask then public.crm__internal_scrub_phone_context(m.attachment_meta)
            else m.attachment_meta
          end,
          'extracted_phone_normalized', case
            when v_mask then null
            else m.extracted_phone_normalized
          end,
          'delivery_status', m.delivery_status,
          'error_code', m.error_code,
          'created_at', public.crm__internal_iso_utc(m.created_at)
        )
        order by m.created_at asc, m.message_id asc
      ),
      '[]'::jsonb
    )
      into v_messages
      from (
        select cm.*
          from public.crm_conversation_messages cm
         where cm.conversation_id = v_conv.conversation_id
         order by cm.created_at desc, cm.message_id desc
         limit v_limit
      ) m;
  end if;

  return pg_catalog.jsonb_build_object(
    'conversation', case
      when not v_conv_found then null
      else pg_catalog.jsonb_build_object(
        'conversation_id', v_conv.conversation_id,
        'channel_account_id', v_conv.channel_account_id,
        'channel_kind', v_account.channel_kind,
        'channel_display_name', v_account.display_name,
        'external_account_id', v_account.external_account_id,
        'oa_public_url', v_account.oa_public_url,
        'has_zns_template', (v_account.zns_invite_template_id is not null),
        'external_user_id', v_conv.external_user_id,
        'external_display_name', v_conv.external_display_name,
        'external_avatar_url', v_conv.external_avatar_url,
        'contact_id', v_conv.contact_id,
        'care_cycle_id', coalesce(case when v_cycle_found then v_cycle.care_cycle_id else null end, v_conv.care_cycle_id),
        'has_phone', v_conv.has_phone,
        'inbound_turn_count', v_conv.inbound_turn_count,
        'needs_human_attention', v_conv.needs_human_attention,
        'handover_mode', v_conv.handover_mode,
        'effective_handover_mode', case when v_human_active then 'HUMAN_TALKING' else 'BOT_ACTIVE' end,
        'human_active_until', public.crm__internal_iso_utc(v_conv.human_active_until),
        'window_free_until', public.crm__internal_iso_utc(v_conv.window_free_until),
        'window_api_until', public.crm__internal_iso_utc(v_conv.window_api_until),
        'unread_count', v_conv.unread_count,
        'last_customer_message_at', public.crm__internal_iso_utc(v_conv.last_customer_message_at),
        'last_outbound_at', public.crm__internal_iso_utc(v_conv.last_outbound_at),
        'first_agent_reply_at', public.crm__internal_iso_utc(v_conv.first_agent_reply_at),
        'waiting_agent_reply_since', public.crm__internal_iso_utc(v_conv.waiting_agent_reply_since),
        'last_message_preview', case
          when v_mask then public.crm__internal_redact_phones_in_text(v_conv.last_message_preview)
          else v_conv.last_message_preview
        end,
        'last_message_at', public.crm__internal_iso_utc(v_conv.last_message_at),
        'version', v_conv.version
      )
    end,
    'messages', v_messages,
    'contact', pg_catalog.jsonb_build_object(
      'contact_id', v_contact.contact_id,
      'full_name', v_contact.full_name,
      'desired_project_id', v_contact.desired_project_id,
      'desired_industrial_park_id', v_contact.desired_industrial_park_id,
      'do_not_contact', v_contact.do_not_contact,
      'worker_id', v_contact.worker_id,
      'phones', v_phones,
      'primary_phone', case
        when pg_catalog.jsonb_array_length(v_phones) > 0 then v_phones->0->>'phone_normalized'
        else null
      end
    ),
    'cycle', case
      when not v_cycle_found then null
      else pg_catalog.jsonb_build_object(
        'care_cycle_id', v_cycle.care_cycle_id,
        'queue_state', v_cycle.queue_state,
        'stage', v_cycle.stage,
        'assigned_app_user_id', v_cycle.assigned_app_user_id,
        'assigned_display_name', (
          select u.display_name from public.direct_entry_app_users u where u.app_user_id = v_cycle.assigned_app_user_id
        ),
        'target_project_id', v_cycle.target_project_id,
        'target_project_name', (
          select p.display_name from public.direct_entry_projects p where p.project_id = v_cycle.target_project_id
        ),
        'next_action_due_at', public.crm__internal_iso_utc(v_cycle.next_action_due_at),
        'has_new_inbound_touch', v_cycle.has_new_inbound_touch,
        'version', v_cycle.version,
        'tags', v_tags
      )
    end,
    'free_window_open', v_free_open,
    'api_window_open', v_api_open,
    'human_active', v_human_active,
    'sla_breached', v_sla_breached,
    'phone_masked', v_mask
  );
end;
$function$;

revoke all on function public.crm_get_conversation_thread_v1(uuid, uuid, uuid, uuid, uuid, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_get_conversation_thread_v1(uuid, uuid, uuid, uuid, uuid, integer)
  to service_role;

-- 8. crm_assign_or_claim_conversation_v1 (works even with has_phone = false; sets 15m HUMAN_TALKING)
create or replace function public.crm_assign_or_claim_conversation_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_action text,
  p_conversation_id uuid default null,
  p_target_app_user_id uuid default null,
  p_reason text default null,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_can_manage boolean;
  v_can_self_claim boolean;
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'ASSIGN_OR_CLAIM_CONVERSATION';
  v_action text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_action, '')));
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_target_user_id uuid;
  v_target_person_id uuid;
  v_target_display_name text;
  v_hash text;
  v_replayed jsonb;
  v_conv public.crm_conversations%rowtype;
  v_contact public.crm_contacts%rowtype;
  v_cycle public.crm_care_cycles%rowtype;
  v_channel_kind text;
  v_source_channel text;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);
  v_can_self_claim := coalesce((v_access->>'can_self_claim_queue')::boolean, false);

  if v_action not in ('CLAIM', 'ASSIGN', 'REASSIGN') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if v_action = 'CLAIM' then
    if not v_can_self_claim then
      raise exception 'CRM_SELF_CLAIM_DISABLED' using errcode = 'PT403';
    end if;
    v_target_user_id := p_app_user_id;
  else
    if not v_can_manage then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
    if p_conversation_id is null or p_target_app_user_id is null then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
    if not exists (
      select 1 from public.direct_entry_app_users u
       where u.app_user_id = p_target_app_user_id and u.enabled = true
    ) or public.direct_entry_authz__internal_is_external_account(p_target_app_user_id) then
      raise exception 'CRM_TARGET_USER_INVALID' using errcode = 'PT400';
    end if;
    v_target_user_id := p_target_app_user_id;
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'action', v_action,
      'conversation_id', p_conversation_id,
      'target_app_user_id', v_target_user_id,
      'reason', nullif(pg_catalog.btrim(p_reason), '')
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  v_target_person_id := public.crm__internal_resolve_active_person_id(v_target_user_id);
  select u.display_name into v_target_display_name
    from public.direct_entry_app_users u
   where u.app_user_id = v_target_user_id;

  -- Canonical lock order: (3) crm_conversations -> (4) crm_contacts -> (5) crm_care_cycles
  if v_action = 'CLAIM' then
    if p_conversation_id is not null then
      select cv.*
        into v_conv
        from public.crm_conversations cv
       where cv.conversation_id = p_conversation_id
       for update skip locked;

      if not found then
        if not exists (select 1 from public.crm_conversations x where x.conversation_id = p_conversation_id) then
          raise exception 'CONVERSATION_NOT_FOUND' using errcode = 'P0002';
        end if;
        raise exception 'CONVERSATION_ALREADY_CLAIMED' using errcode = 'PT409';
      end if;
    else
      select cv.*
        into v_conv
        from public.crm_conversations cv
       where not exists (
               select 1 from public.crm_care_cycles oc
                where oc.contact_id = cv.contact_id
                  and oc.queue_state = 'ASSIGNED'
             )
         and (
               cv.needs_human_attention = true
               or exists (
                 select 1 from public.crm_care_cycles oc
                  where oc.contact_id = cv.contact_id
                    and oc.queue_state = 'QUEUED'
               )
             )
       order by cv.needs_human_attention desc,
                (cv.waiting_agent_reply_since is not null) desc,
                cv.waiting_agent_reply_since asc nulls last,
                cv.last_message_at asc,
                cv.conversation_id asc
       limit 1
       for update of cv skip locked;

      if not found then
        return public.crm__internal_idem_save(
          v_scope, v_op, p_idempotency_key, v_hash,
          pg_catalog.jsonb_build_object(
            'claimed', false,
            'action', v_action,
            'conversation_id', null,
            'care_cycle_id', null
          )
        );
      end if;
    end if;
  else
    select cv.*
      into v_conv
      from public.crm_conversations cv
     where cv.conversation_id = p_conversation_id
     for update;

    if not found then
      raise exception 'CONVERSATION_NOT_FOUND' using errcode = 'P0002';
    end if;
  end if;

  select ct.*
    into v_contact
    from public.crm_contacts ct
   where ct.contact_id = v_conv.contact_id
   for update;

  select ca.channel_kind
    into v_channel_kind
    from public.crm_channel_accounts ca
   where ca.channel_account_id = v_conv.channel_account_id;

  v_source_channel := case when v_channel_kind = 'ZALO_OA' then 'ZALO_OA' else 'FACEBOOK' end;

  select c.*
    into v_cycle
    from public.crm_care_cycles c
   where c.contact_id = v_conv.contact_id
     and c.queue_state in ('QUEUED', 'ASSIGNED')
   for update;

  if found then
    if v_cycle.queue_state = 'ASSIGNED'
       and v_cycle.assigned_app_user_id <> v_target_user_id
       and v_action in ('CLAIM', 'ASSIGN') then
      raise exception 'CONVERSATION_ALREADY_ASSIGNED' using errcode = 'PT409';
    end if;

    update public.crm_care_cycles c
       set queue_state = 'ASSIGNED',
           stage = case when c.stage = 'NEW' then 'CONTACTING' else c.stage end,
           assigned_app_user_id = v_target_user_id,
           assigned_person_id = v_target_person_id,
           assigned_at = v_now,
           version = c.version + 1
     where c.care_cycle_id = v_cycle.care_cycle_id
     returning * into v_cycle;
  else
    -- Auto-open an ASSIGNED care cycle even when has_phone = false
    insert into public.crm_care_cycles (
      contact_id, queue_state, stage,
      assigned_app_user_id, assigned_person_id, assigned_at,
      latest_source_channel, latest_source_at,
      target_project_id, target_industrial_park_id,
      has_new_inbound_touch, reapplied_after_dnc,
      created_at, updated_at
    ) values (
      v_conv.contact_id, 'ASSIGNED', 'CONTACTING',
      v_target_user_id, v_target_person_id, v_now,
      v_source_channel, coalesce(v_conv.last_customer_message_at, v_now),
      v_contact.desired_project_id, v_contact.desired_industrial_park_id,
      (v_conv.waiting_agent_reply_since is not null), v_contact.do_not_contact,
      v_now, v_now
    ) returning * into v_cycle;

    insert into public.crm_lead_sources (
      contact_id, care_cycle_id, source_channel, idempotency_source_key,
      external_ref, raw_context, captured_at, created_by_app_user_id
    ) values (
      v_conv.contact_id,
      v_cycle.care_cycle_id,
      v_source_channel,
      'inbox_assign:' || v_conv.conversation_id::text || ':' || v_cycle.care_cycle_id::text,
      pg_catalog.left(v_conv.external_user_id, 160),
      pg_catalog.jsonb_build_object(
        'channel_account_id', v_conv.channel_account_id,
        'conversation_id', v_conv.conversation_id,
        'has_phone', v_conv.has_phone
      ),
      v_now,
      p_app_user_id
    ) on conflict (idempotency_source_key) do nothing;
  end if;

  update public.crm_conversations cv
     set care_cycle_id = v_cycle.care_cycle_id,
         handover_mode = 'HUMAN_TALKING',
         human_active_until = v_now + interval '15 minutes',
         needs_human_attention = false,
         version = cv.version + 1
   where cv.conversation_id = v_conv.conversation_id
   returning * into v_conv;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'claimed', true,
      'action', v_action,
      'conversation_id', v_conv.conversation_id,
      'contact_id', v_conv.contact_id,
      'care_cycle_id', v_cycle.care_cycle_id,
      'assigned_app_user_id', v_cycle.assigned_app_user_id,
      'assigned_display_name', v_target_display_name,
      'queue_state', v_cycle.queue_state,
      'stage', v_cycle.stage,
      'has_phone', v_conv.has_phone,
      'handover_mode', v_conv.handover_mode,
      'human_active_until', public.crm__internal_iso_utc(v_conv.human_active_until),
      'version', v_conv.version
    )
  );
end;
$function$;

revoke all on function public.crm_assign_or_claim_conversation_v1(
  uuid, uuid, text, uuid, uuid, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_assign_or_claim_conversation_v1(
  uuid, uuid, text, uuid, uuid, text, text
) to service_role;

-- 9. crm_record_outbound_message_v1 (OUTBOUND_AGENT extends 30m handover & clears SLA; OUTBOUND_ZNS logs attempt)
create or replace function public.crm_record_outbound_message_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_conversation_id uuid default null,
  p_care_cycle_id uuid default null,
  p_contact_id uuid default null,
  p_channel_account_id uuid default null,
  p_sender_kind text default 'OUTBOUND_AGENT',
  p_content_type text default 'TEXT',
  p_body_text text default null,
  p_provider_msg_id text default null,
  p_attachment_meta jsonb default '{}'::jsonb,
  p_delivery_status text default 'SENT',
  p_error_code text default null,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_can_manage boolean;
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'RECORD_OUTBOUND_MESSAGE';
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_sender_kind text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_sender_kind, 'OUTBOUND_AGENT')));
  v_content_type text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_content_type, 'TEXT')));
  v_delivery_status text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_delivery_status, 'SENT')));
  v_body_text text := nullif(pg_catalog.left(pg_catalog.btrim(p_body_text), 4000), '');
  v_provider_msg_id text := nullif(pg_catalog.btrim(p_provider_msg_id), '');
  v_error_code text := nullif(pg_catalog.left(pg_catalog.btrim(p_error_code), 200), '');
  v_attach jsonb := coalesce(p_attachment_meta, '{}'::jsonb);
  v_actor_name text;
  v_hash text;
  v_replayed jsonb;
  v_conv public.crm_conversations%rowtype;
  v_conv_found boolean := false;
  v_cycle public.crm_care_cycles%rowtype;
  v_cycle_found boolean := false;
  v_resolved_cycle_id uuid;
  v_resolved_contact_id uuid;
  v_msg_id uuid := null;
  v_attempt_id uuid := null;
  v_preview text;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  if v_sender_kind not in ('OUTBOUND_AGENT', 'OUTBOUND_ZNS') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_content_type not in ('TEXT', 'IMAGE', 'FILE', 'STICKER', 'ZNS_INVITE', 'POSTBACK') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_delivery_status not in ('SENT', 'DELIVERED', 'FAILED') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_conversation_id is null and p_care_cycle_id is null and p_contact_id is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_sender_kind = 'OUTBOUND_AGENT' and v_content_type = 'TEXT' and v_body_text is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_provider_msg_id is not null and (pg_catalog.char_length(v_provider_msg_id) > 200 or v_provider_msg_id ~ '[\x00-\x1F\x7F]') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if pg_catalog.jsonb_typeof(v_attach) <> 'object' then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if p_channel_account_id is not null then
    v_attach := v_attach || pg_catalog.jsonb_build_object('channel_account_id', p_channel_account_id);
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'conversation_id', p_conversation_id,
      'care_cycle_id', p_care_cycle_id,
      'contact_id', p_contact_id,
      'channel_account_id', p_channel_account_id,
      'sender_kind', v_sender_kind,
      'content_type', v_content_type,
      'body_text', v_body_text,
      'provider_msg_id', v_provider_msg_id,
      'attachment_meta', v_attach,
      'delivery_status', v_delivery_status,
      'error_code', v_error_code
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  -- Canonical lock order: (3) crm_conversations -> (5) crm_care_cycles
  if p_conversation_id is not null then
    select cv.* into v_conv
      from public.crm_conversations cv
     where cv.conversation_id = p_conversation_id
     for update;
    if not found then
      raise exception 'CONVERSATION_NOT_FOUND' using errcode = 'P0002';
    end if;
    v_conv_found := true;
  elsif p_care_cycle_id is not null then
    select cv.* into v_conv
      from public.crm_conversations cv
     where cv.care_cycle_id = p_care_cycle_id
        or cv.contact_id = (select c.contact_id from public.crm_care_cycles c where c.care_cycle_id = p_care_cycle_id)
     order by (cv.care_cycle_id = p_care_cycle_id) desc, cv.last_message_at desc, cv.conversation_id desc
     limit 1
     for update;
    v_conv_found := found;
  elsif p_contact_id is not null then
    select cv.* into v_conv
      from public.crm_conversations cv
     where cv.contact_id = p_contact_id
     order by cv.last_message_at desc, cv.conversation_id desc
     limit 1
     for update;
    v_conv_found := found;
  end if;

  if v_sender_kind = 'OUTBOUND_AGENT' and not v_conv_found then
    raise exception 'CONVERSATION_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_resolved_cycle_id := p_care_cycle_id;
  v_resolved_contact_id := coalesce(case when v_conv_found then v_conv.contact_id else null end, p_contact_id);

  if v_resolved_cycle_id is not null then
    select c.* into v_cycle
      from public.crm_care_cycles c
     where c.care_cycle_id = v_resolved_cycle_id
     for update;
    v_cycle_found := found;
    if v_cycle_found then
      v_resolved_contact_id := coalesce(v_resolved_contact_id, v_cycle.contact_id);
    end if;
  elsif v_resolved_contact_id is not null then
    -- Prefer contact's active open cycle over stale crm_conversations.care_cycle_id
    select c.* into v_cycle
      from public.crm_care_cycles c
     where c.contact_id = v_resolved_contact_id
       and (
         c.queue_state in ('ASSIGNED', 'QUEUED')
         or (v_conv_found and c.care_cycle_id = v_conv.care_cycle_id)
       )
     order by (c.queue_state in ('ASSIGNED', 'QUEUED')) desc,
              (v_conv_found and c.care_cycle_id = v_conv.care_cycle_id) desc,
              c.created_at desc
     limit 1
     for update;
    v_cycle_found := found;
  end if;

  if not v_conv_found and not v_cycle_found then
    raise exception 'CARE_CYCLE_NOT_FOUND' using errcode = 'P0002';
  end if;

  -- Agent must own an active ASSIGNED cycle (claim/assign first); Manager/Admin allowed
  if not v_can_manage then
    if not v_cycle_found
       or v_cycle.queue_state <> 'ASSIGNED'
       or v_cycle.assigned_app_user_id is distinct from p_app_user_id then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
  end if;

  select u.display_name into v_actor_name
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id;

  v_preview := case
    when v_body_text is not null then
      pg_catalog.left(
        pg_catalog.btrim(
          pg_catalog.regexp_replace(
            pg_catalog.regexp_replace(v_body_text, '[\x00-\x1F\x7F]+', ' ', 'g'),
            '\s+',
            ' ',
            'g'
          )
        ),
        280
      )
    when v_sender_kind = 'OUTBOUND_ZNS' or v_content_type = 'ZNS_INVITE' then '[Lời mời ZNS]'
    when v_content_type = 'IMAGE' then '[Hình ảnh]'
    when v_content_type = 'FILE' then '[Tệp đính kèm]'
    else '[Tin nhắn]'
  end;

  if v_sender_kind = 'OUTBOUND_AGENT' then
    -- Handle rare fast-echo race where provider_msg_id landed 50ms earlier
    if v_provider_msg_id is not null then
      select m.message_id into v_msg_id
        from public.crm_conversation_messages m
       where m.conversation_id = v_conv.conversation_id
         and m.provider_msg_id = v_provider_msg_id;
    end if;

    if v_msg_id is null then
      insert into public.crm_conversation_messages (
        conversation_id, provider_msg_id, sender_kind, sender_app_user_id, sender_display_name,
        content_type, body_text, attachment_meta, delivery_status, error_code, created_at
      ) values (
        v_conv.conversation_id, v_provider_msg_id, 'OUTBOUND_AGENT', p_app_user_id, v_actor_name,
        v_content_type, v_body_text, v_attach, v_delivery_status, v_error_code, v_now
      ) returning message_id into v_msg_id;
    end if;

    if v_delivery_status <> 'FAILED' then
      update public.crm_conversations cv
         set care_cycle_id = case
               when v_cycle_found and v_cycle.queue_state in ('ASSIGNED', 'QUEUED') then v_cycle.care_cycle_id
               else cv.care_cycle_id
             end,
             unread_count = 0,
             waiting_agent_reply_since = null,
             needs_human_attention = false,
             first_agent_reply_at = coalesce(cv.first_agent_reply_at, v_now),
             last_outbound_at = v_now,
             handover_mode = 'HUMAN_TALKING',
             human_active_until = v_now + interval '30 minutes',
             last_message_preview = v_preview,
             last_message_at = greatest(cv.last_message_at, v_now),
             version = cv.version + 1
       where cv.conversation_id = v_conv.conversation_id
       returning * into v_conv;

      if v_cycle_found and v_cycle.queue_state <> 'CLOSED' then
        update public.crm_care_cycles c
           set first_attempt_at = coalesce(c.first_attempt_at, v_now),
               last_attempt_at = v_now,
               last_meaningful_touch_at = case
                 when v_conv.last_customer_message_at is not null
                   then greatest(coalesce(c.last_meaningful_touch_at, v_now), v_now)
                 else c.last_meaningful_touch_at
               end,
               has_new_inbound_touch = false,
               stage = case when c.stage = 'NEW' then 'CONTACTING' else c.stage end,
               version = c.version + 1
         where c.care_cycle_id = v_cycle.care_cycle_id;
      end if;
    end if;
  else
    -- OUTBOUND_ZNS
    if v_conv_found then
      if v_provider_msg_id is not null then
        select m.message_id into v_msg_id
          from public.crm_conversation_messages m
         where m.conversation_id = v_conv.conversation_id
           and m.provider_msg_id = v_provider_msg_id;
      end if;

      if v_msg_id is null then
        insert into public.crm_conversation_messages (
          conversation_id, provider_msg_id, sender_kind, sender_app_user_id, sender_display_name,
          content_type, body_text, attachment_meta, delivery_status, error_code, created_at
        ) values (
          v_conv.conversation_id,
          v_provider_msg_id,
          'OUTBOUND_ZNS',
          p_app_user_id,
          v_actor_name,
          'ZNS_INVITE',
          coalesce(v_body_text, 'Đã gửi lời mời kết nối Zalo OA (ZNS)'),
          v_attach,
          v_delivery_status,
          v_error_code,
          v_now
        ) returning message_id into v_msg_id;
      end if;

      if v_delivery_status <> 'FAILED' then
        update public.crm_conversations cv
           set last_outbound_at = v_now,
               last_message_preview = v_preview,
               last_message_at = greatest(cv.last_message_at, v_now),
               version = cv.version + 1
         where cv.conversation_id = v_conv.conversation_id
         returning * into v_conv;
      end if;
    end if;

    if v_cycle_found then
      insert into public.crm_contact_attempts (
        care_cycle_id, contact_id, actor_app_user_id, actor_display_name,
        channel, direction, outcome_code, is_meaningful_two_way,
        summary_note, created_at
      ) values (
        v_cycle.care_cycle_id,
        v_cycle.contact_id,
        p_app_user_id,
        v_actor_name,
        'ZALO',
        'OUTBOUND',
        'OTHER',
        false,
        pg_catalog.left(
          coalesce(v_body_text, 'Gửi lời mời kết nối Zalo OA (ZNS)')
          || case when v_delivery_status = 'FAILED' then ' [FAILED: ' || coalesce(v_error_code, 'UNKNOWN') || ']' else '' end,
          2000
        ),
        v_now
      ) returning attempt_id into v_attempt_id;

      if v_delivery_status <> 'FAILED' and v_cycle.queue_state <> 'CLOSED' then
        update public.crm_care_cycles c
           set first_attempt_at = coalesce(c.first_attempt_at, v_now),
               last_attempt_at = v_now,
               stage = case when c.stage = 'NEW' then 'CONTACTING' else c.stage end,
               version = c.version + 1
         where c.care_cycle_id = v_cycle.care_cycle_id;
      end if;
    end if;
  end if;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'message_id', v_msg_id,
      'attempt_id', v_attempt_id,
      'conversation_id', case when v_conv_found then v_conv.conversation_id else null end,
      'care_cycle_id', case when v_cycle_found then v_cycle.care_cycle_id else null end,
      'contact_id', v_resolved_contact_id,
      'sender_kind', v_sender_kind,
      'content_type', case when v_sender_kind = 'OUTBOUND_ZNS' then 'ZNS_INVITE' else v_content_type end,
      'delivery_status', v_delivery_status,
      'error_code', v_error_code,
      'handover_mode', case when v_conv_found then v_conv.handover_mode else null end,
      'human_active_until', case when v_conv_found then public.crm__internal_iso_utc(v_conv.human_active_until) else null end,
      'created_at', public.crm__internal_iso_utc(v_now)
    )
  );
end;
$function$;

revoke all on function public.crm_record_outbound_message_v1(
  uuid, uuid, uuid, uuid, uuid, uuid, text, text, text, text, jsonb, text, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_record_outbound_message_v1(
  uuid, uuid, uuid, uuid, uuid, uuid, text, text, text, text, jsonb, text, text, text
) to service_role;

-- 10. crm_attach_phone_to_social_contact_v1 (attaches phone or merges/re-links respecting protection & shared phone)
create or replace function public.crm_attach_phone_to_social_contact_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_conversation_id uuid,
  p_phone text,
  p_is_shared_phone boolean default false,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_can_manage boolean;
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'ATTACH_PHONE_SOCIAL_CONTACT';
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_phone text := public.crm__internal_normalize_phone(p_phone);
  v_is_shared boolean := coalesce(p_is_shared_phone, false);
  v_hash text;
  v_replayed jsonb;
  v_conv_meta record;
  v_conv public.crm_conversations%rowtype;
  v_conv_cycle public.crm_care_cycles%rowtype;
  v_conv_cycle_found boolean := false;
  v_existing_owner_id uuid := null;
  v_phone_already_shared boolean := false;
  v_owner_contact public.crm_contacts%rowtype;
  v_owner_cycle public.crm_care_cycles%rowtype;
  v_owner_cycle_found boolean := false;
  v_final_contact_id uuid;
  v_final_cycle public.crm_care_cycles%rowtype;
  v_merged boolean := false;
  v_reassigned_protected boolean := false;
  v_prot_expires timestamptz;
  v_channel_kind text;
  v_source_channel text;
  v_target_owner_user_id uuid;
  v_target_owner_person_id uuid;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  if p_conversation_id is null or v_phone is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'conversation_id', p_conversation_id,
      'phone', v_phone,
      'is_shared_phone', v_is_shared
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  -- Pre-read external key so canonical advisory lock order (conv_ext -> phone) matches webhook ingest
  select cv.channel_account_id, cv.external_user_id, ca.channel_kind
    into v_conv_meta
    from public.crm_conversations cv
    join public.crm_channel_accounts ca on ca.channel_account_id = cv.channel_account_id
   where cv.conversation_id = p_conversation_id;

  if not found then
    raise exception 'CONVERSATION_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_channel_kind := v_conv_meta.channel_kind;
  v_source_channel := case when v_channel_kind = 'ZALO_OA' then 'ZALO_OA' else 'FACEBOOK' end;

  perform pg_catalog.pg_advisory_xact_lock(
    public.crm__internal_lock_key('conv_ext:' || v_conv_meta.channel_account_id::text || ':' || v_conv_meta.external_user_id)
  );
  perform pg_catalog.pg_advisory_xact_lock(
    public.crm__internal_lock_key('phone:' || v_phone)
  );

  select cv.*
    into v_conv
    from public.crm_conversations cv
   where cv.conversation_id = p_conversation_id
   for update;

  select c.* into v_conv_cycle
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
  v_conv_cycle_found := found;

  if not v_can_manage then
    if not v_conv_cycle_found
       or v_conv_cycle.queue_state <> 'ASSIGNED'
       or v_conv_cycle.assigned_app_user_id is distinct from p_app_user_id then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
  end if;

  select exists (
    select 1 from public.crm_contact_phones cp
     where cp.phone_normalized = v_phone
       and cp.active = true
       and cp.is_shared_phone = true
  ) into v_phone_already_shared;

  if v_phone_already_shared then
    v_is_shared := true;
  end if;

  if not v_is_shared then
    select cp.contact_id
      into v_existing_owner_id
      from public.crm_contact_phones cp
     where cp.phone_normalized = v_phone
       and cp.active = true
       and cp.is_shared_phone = false
       and cp.contact_id <> v_conv.contact_id
     limit 1;
  end if;

  if v_existing_owner_id is not null and not v_is_shared then
    -- Lock both contacts ascending, then open cycles ascending
    perform 1
      from public.crm_contacts ct
     where ct.contact_id in (v_conv.contact_id, v_existing_owner_id)
     order by ct.contact_id asc
     for update;

    perform 1
      from public.crm_care_cycles c
     where c.contact_id in (v_conv.contact_id, v_existing_owner_id)
       and c.queue_state in ('QUEUED', 'ASSIGNED')
     order by c.care_cycle_id asc
     for update;

    select ct.* into v_owner_contact
      from public.crm_contacts ct
     where ct.contact_id = v_existing_owner_id;

    select c.* into v_conv_cycle
      from public.crm_care_cycles c
     where c.contact_id = v_conv.contact_id
       and c.queue_state in ('QUEUED', 'ASSIGNED');
    v_conv_cycle_found := found;

    select c.* into v_owner_cycle
      from public.crm_care_cycles c
     where c.contact_id = v_existing_owner_id
       and c.queue_state in ('QUEUED', 'ASSIGNED');
    v_owner_cycle_found := found;

    v_merged := true;
    v_final_contact_id := v_existing_owner_id;

    if v_owner_cycle_found then
      -- Close stub cycle on old social contact cleanly and preserve its tags
      if v_conv_cycle_found then
        update public.crm_care_cycles c
           set queue_state = 'CLOSED',
               stage = 'CLOSED_NO_CONVERT',
               close_reason_code = 'MERGED_INTO_EXISTING_CONTACT',
               close_note = pg_catalog.left('Merged into contact ' || v_existing_owner_id::text, 1000),
               closed_at = v_now,
               next_action_due_at = null,
               version = c.version + 1
         where c.care_cycle_id = v_conv_cycle.care_cycle_id;

        insert into public.crm_care_cycle_tags (care_cycle_id, tag_id, tagged_by_app_user_id, tagged_at)
        select v_owner_cycle.care_cycle_id, cct.tag_id, cct.tagged_by_app_user_id, cct.tagged_at
          from public.crm_care_cycle_tags cct
         where cct.care_cycle_id = v_conv_cycle.care_cycle_id
        on conflict (care_cycle_id, tag_id) do nothing;
      end if;

      if v_owner_cycle.queue_state = 'ASSIGNED' then
        v_target_owner_user_id := coalesce(
          case when v_conv_cycle_found then v_conv_cycle.assigned_app_user_id else null end,
          p_app_user_id
        );
        v_prot_expires := public.crm__internal_cycle_protection_expires_at(v_owner_cycle.care_cycle_id);
        if v_owner_cycle.assigned_app_user_id <> v_target_owner_user_id and v_prot_expires > v_now then
          -- Respect existing owner's active dynamic protection window
          v_reassigned_protected := true;
          update public.crm_care_cycles c
             set has_new_inbound_touch = true,
                 latest_source_channel = v_source_channel,
                 latest_source_at = greatest(coalesce(c.latest_source_at, v_now), v_now),
                 version = c.version + 1
           where c.care_cycle_id = v_owner_cycle.care_cycle_id
           returning * into v_final_cycle;
        elsif v_owner_cycle.assigned_app_user_id <> v_target_owner_user_id and v_prot_expires <= v_now then
          -- Protection expired: transfer open cycle to current conversation owner
          v_target_owner_person_id := public.crm__internal_resolve_active_person_id(v_target_owner_user_id);
          update public.crm_care_cycles c
             set assigned_app_user_id = v_target_owner_user_id,
                 assigned_person_id = v_target_owner_person_id,
                 assigned_at = v_now,
                 stage = case when c.stage = 'NEW' then 'CONTACTING' else c.stage end,
                 latest_source_channel = v_source_channel,
                 latest_source_at = greatest(coalesce(c.latest_source_at, v_now), v_now),
                 version = c.version + 1
           where c.care_cycle_id = v_owner_cycle.care_cycle_id
           returning * into v_final_cycle;
        else
          update public.crm_care_cycles c
             set latest_source_channel = v_source_channel,
                 latest_source_at = greatest(coalesce(c.latest_source_at, v_now), v_now),
                 version = c.version + 1
           where c.care_cycle_id = v_owner_cycle.care_cycle_id
           returning * into v_final_cycle;
        end if;
      else
        -- Owner's cycle is QUEUED -> assign to current conversation owner (or keep QUEUED if manager unassigned)
        v_target_owner_user_id := case
          when v_conv_cycle_found and v_conv_cycle.assigned_app_user_id is not null then v_conv_cycle.assigned_app_user_id
          when not v_can_manage then p_app_user_id
          else null
        end;
        if v_target_owner_user_id is not null then
          v_target_owner_person_id := public.crm__internal_resolve_active_person_id(v_target_owner_user_id);
          update public.crm_care_cycles c
             set queue_state = 'ASSIGNED',
                 stage = case when c.stage = 'NEW' then 'CONTACTING' else c.stage end,
                 assigned_app_user_id = v_target_owner_user_id,
                 assigned_person_id = v_target_owner_person_id,
                 assigned_at = v_now,
                 latest_source_channel = v_source_channel,
                 latest_source_at = greatest(coalesce(c.latest_source_at, v_now), v_now),
                 version = c.version + 1
           where c.care_cycle_id = v_owner_cycle.care_cycle_id
           returning * into v_final_cycle;
        else
          update public.crm_care_cycles c
             set latest_source_channel = v_source_channel,
                 latest_source_at = greatest(coalesce(c.latest_source_at, v_now), v_now),
                 version = c.version + 1
           where c.care_cycle_id = v_owner_cycle.care_cycle_id
           returning * into v_final_cycle;
        end if;
      end if;
    elsif v_conv_cycle_found then
      -- Owner has no open cycle: close stub cycle cleanly & open carried cycle on owner contact
      update public.crm_care_cycles c
         set queue_state = 'CLOSED',
             stage = 'CLOSED_NO_CONVERT',
             close_reason_code = 'MERGED_INTO_EXISTING_CONTACT',
             close_note = pg_catalog.left('Merged into contact ' || v_existing_owner_id::text, 1000),
             closed_at = v_now,
             next_action_due_at = null,
             version = c.version + 1
       where c.care_cycle_id = v_conv_cycle.care_cycle_id;

      insert into public.crm_care_cycles (
        contact_id, queue_state, stage,
        assigned_app_user_id, assigned_person_id, assigned_at,
        first_attempt_at, last_attempt_at, last_meaningful_touch_at,
        last_outcome_code, next_action_due_at,
        latest_source_channel, latest_source_at,
        target_project_id, target_industrial_park_id, target_brief_id,
        has_new_inbound_touch, reapplied_after_dnc, created_at, updated_at
      ) values (
        v_existing_owner_id, v_conv_cycle.queue_state, v_conv_cycle.stage,
        v_conv_cycle.assigned_app_user_id, v_conv_cycle.assigned_person_id, v_conv_cycle.assigned_at,
        v_conv_cycle.first_attempt_at, v_conv_cycle.last_attempt_at, v_conv_cycle.last_meaningful_touch_at,
        v_conv_cycle.last_outcome_code, v_conv_cycle.next_action_due_at,
        v_source_channel, v_now,
        coalesce(v_conv_cycle.target_project_id, v_owner_contact.desired_project_id),
        coalesce(v_conv_cycle.target_industrial_park_id, v_owner_contact.desired_industrial_park_id),
        v_conv_cycle.target_brief_id,
        v_conv_cycle.has_new_inbound_touch, v_conv_cycle.reapplied_after_dnc or v_owner_contact.do_not_contact,
        v_now, v_now
      ) returning * into v_final_cycle;

      insert into public.crm_care_cycle_tags (care_cycle_id, tag_id, tagged_by_app_user_id, tagged_at)
      select v_final_cycle.care_cycle_id, cct.tag_id, cct.tagged_by_app_user_id, cct.tagged_at
        from public.crm_care_cycle_tags cct
       where cct.care_cycle_id = v_conv_cycle.care_cycle_id
      on conflict (care_cycle_id, tag_id) do nothing;
    else
      insert into public.crm_care_cycles (
        contact_id, queue_state, stage,
        latest_source_channel, latest_source_at,
        target_project_id, target_industrial_park_id,
        reapplied_after_dnc, created_at, updated_at
      ) values (
        v_existing_owner_id, 'QUEUED', 'NEW',
        v_source_channel, v_now,
        v_owner_contact.desired_project_id, v_owner_contact.desired_industrial_park_id,
        v_owner_contact.do_not_contact, v_now, v_now
      ) returning * into v_final_cycle;
    end if;

    update public.crm_conversations cv
       set contact_id = v_final_contact_id,
           care_cycle_id = v_final_cycle.care_cycle_id,
           has_phone = true,
           version = cv.version + 1
     where cv.conversation_id = v_conv.conversation_id
     returning * into v_conv;
  else
    -- Attach phone directly to conversation's current contact
    select ct.* into v_owner_contact
      from public.crm_contacts ct
     where ct.contact_id = v_conv.contact_id
     for update;

    select c.* into v_final_cycle
      from public.crm_care_cycles c
     where c.contact_id = v_conv.contact_id
       and c.queue_state in ('QUEUED', 'ASSIGNED')
     for update;

    if v_is_shared then
      update public.crm_contact_phones
         set is_shared_phone = true
       where phone_normalized = v_phone
         and active = true
         and is_shared_phone = false;
    end if;

    insert into public.crm_contact_phones (
      contact_id, phone_normalized, is_primary, is_shared_phone, active
    ) values (
      v_conv.contact_id,
      v_phone,
      not exists (
        select 1 from public.crm_contact_phones p
         where p.contact_id = v_conv.contact_id and p.active = true and p.is_primary = true
      ),
      v_is_shared,
      true
    )
    on conflict (contact_id, phone_normalized) do update
      set active = true,
          is_shared_phone = public.crm_contact_phones.is_shared_phone or excluded.is_shared_phone;

    v_final_contact_id := v_conv.contact_id;

    if v_final_cycle.care_cycle_id is null then
      insert into public.crm_care_cycles (
        contact_id, queue_state, stage,
        latest_source_channel, latest_source_at,
        target_project_id, target_industrial_park_id,
        reapplied_after_dnc, created_at, updated_at
      ) values (
        v_conv.contact_id, 'QUEUED', 'NEW',
        v_source_channel, v_now,
        v_owner_contact.desired_project_id, v_owner_contact.desired_industrial_park_id,
        v_owner_contact.do_not_contact, v_now, v_now
      ) returning * into v_final_cycle;
    end if;

    update public.crm_conversations cv
       set care_cycle_id = v_final_cycle.care_cycle_id,
           has_phone = true,
           version = cv.version + 1
     where cv.conversation_id = v_conv.conversation_id
     returning * into v_conv;
  end if;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'conversation_id', v_conv.conversation_id,
      'contact_id', v_final_contact_id,
      'care_cycle_id', v_final_cycle.care_cycle_id,
      'phone_normalized', v_phone,
      'is_shared_phone', v_is_shared,
      'has_phone', true,
      'merged_contact', v_merged,
      'reassigned_to_protected_owner', v_reassigned_protected,
      'assigned_app_user_id', v_final_cycle.assigned_app_user_id,
      'queue_state', v_final_cycle.queue_state,
      'stage', v_final_cycle.stage
    )
  );
end;
$function$;

revoke all on function public.crm_attach_phone_to_social_contact_v1(
  uuid, uuid, uuid, text, boolean, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_attach_phone_to_social_contact_v1(
  uuid, uuid, uuid, text, boolean, text
) to service_role;

-- 11. crm_list_quick_replies_v1 (dynamic /luong, /phucap, /ca, /hoso, /cong from recruitment_project_briefs)
create or replace function public.crm_list_quick_replies_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_project_id text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_project_id text := nullif(pg_catalog.btrim(p_project_id), '');
  v_items jsonb := '[]'::jsonb;
begin
  perform public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');

  with latest_briefs as (
    select distinct on (b.project_id)
      b.*,
      prj.display_name as project_name,
      prj.location_address as project_location_address,
      ip.display_name as park_name,
      prov.display_name as province_name
    from public.recruitment_project_briefs b
    join public.direct_entry_projects prj
      on prj.project_id = b.project_id
     and prj.active = true
    join public.industrial_parks ip
      on ip.industrial_park_id = b.industrial_park_id
    join public.administrative_provinces prov
      on prov.province_id = ip.province_id
   where b.status = 'PUBLISHED'
     and (v_project_id is null or b.project_id = v_project_id)
   order by b.project_id asc, b.published_at desc, b.brief_id desc
  )
  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'project_id', lb.project_id,
        'project_name', lb.project_name,
        'brief_id', lb.brief_id,
        'customer_name', lb.customer_name,
        'industrial_park_name', lb.park_name,
        'province_name', lb.province_name,
        'snippets', pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'command', '/luong',
            'title', 'Lương & Thu nhập',
            'body', pg_catalog.concat_ws(
              E'\n',
              '[' || lb.project_name || '] Thông tin lương & thu nhập:',
              case when lb.base_salary_vnd is not null then '- Lương cơ bản: ' || pg_catalog.btrim(pg_catalog.to_char(lb.base_salary_vnd, 'FM999,999,999,999')) || 'đ' || coalesce(' (' || lb.base_salary_conditions || ')', '') end,
              case
                when lb.average_income_min_vnd is not null and lb.average_income_max_vnd is not null then
                  '- Thu nhập trung bình: ' || pg_catalog.btrim(pg_catalog.to_char(lb.average_income_min_vnd, 'FM999,999,999,999')) || 'đ - ' || pg_catalog.btrim(pg_catalog.to_char(lb.average_income_max_vnd, 'FM999,999,999,999')) || 'đ/tháng'
                when lb.average_income_min_vnd is not null then
                  '- Thu nhập trung bình từ: ' || pg_catalog.btrim(pg_catalog.to_char(lb.average_income_min_vnd, 'FM999,999,999,999')) || 'đ/tháng'
                when lb.average_income_max_vnd is not null then
                  '- Thu nhập trung bình đến: ' || pg_catalog.btrim(pg_catalog.to_char(lb.average_income_max_vnd, 'FM999,999,999,999')) || 'đ/tháng'
              end,
              case when lb.day_shift_8h_vnd is not null then '- Ca ngày 8h: ' || pg_catalog.btrim(pg_catalog.to_char(lb.day_shift_8h_vnd, 'FM999,999,999,999')) || 'đ' end,
              case when lb.day_shift_11h_vnd is not null then '- Ca ngày 11h: ' || pg_catalog.btrim(pg_catalog.to_char(lb.day_shift_11h_vnd, 'FM999,999,999,999')) || 'đ' end,
              case when lb.night_shift_8h_vnd is not null then '- Ca đêm 8h: ' || pg_catalog.btrim(pg_catalog.to_char(lb.night_shift_8h_vnd, 'FM999,999,999,999')) || 'đ' end,
              case when lb.night_shift_11h_vnd is not null then '- Ca đêm 11h: ' || pg_catalog.btrim(pg_catalog.to_char(lb.night_shift_11h_vnd, 'FM999,999,999,999')) || 'đ' end,
              case when lb.salary_payment_schedule is not null then '- Lịch trả lương: ' || lb.salary_payment_schedule end,
              case when lb.salary_advance_available then '- Có ứng lương' || coalesce(' (' || pg_catalog.btrim(pg_catalog.to_char(lb.salary_advance_amount_vnd, 'FM999,999,999,999')) || 'đ)', '') || coalesce(' - ' || lb.salary_advance_schedule, '') end,
              case when lb.weekly_salary_available then '- Có lương tuần' || coalesce(': ' || lb.weekly_salary_payment_schedule, '') end
            )
          ),
          pg_catalog.jsonb_build_object(
            'command', '/phucap',
            'title', 'Phụ cấp & Phúc lợi',
            'body', pg_catalog.concat_ws(
              E'\n',
              '[' || lb.project_name || '] Phụ cấp & phúc lợi:',
              case when lb.attendance_bonus_vnd is not null then '- Chuyên cần: ' || pg_catalog.btrim(pg_catalog.to_char(lb.attendance_bonus_vnd, 'FM999,999,999,999')) || 'đ' || coalesce(' (' || lb.attendance_bonus_conditions || ')', '') end,
              case when lb.living_allowance_vnd is not null then '- Đời sống/đi lại/nhà ở: ' || pg_catalog.btrim(pg_catalog.to_char(lb.living_allowance_vnd, 'FM999,999,999,999')) || 'đ' || coalesce(' (' || lb.living_allowance_conditions || ')', '') end,
              case when lb.seniority_allowance_vnd is not null then '- Thâm niên: ' || pg_catalog.btrim(pg_catalog.to_char(lb.seniority_allowance_vnd, 'FM999,999,999,999')) || 'đ' || coalesce(' (' || lb.seniority_allowance_conditions || ')', '') end,
              case when lb.eyesight_allowance_vnd is not null then '- Thị lực: ' || pg_catalog.btrim(pg_catalog.to_char(lb.eyesight_allowance_vnd, 'FM999,999,999,999')) || 'đ' || coalesce(' (' || lb.eyesight_allowance_conditions || ')', '') end,
              case when lb.other_allowance_text is not null then '- Phụ cấp khác: ' || lb.other_allowance_text end,
              case when lb.ppe_provided then '- Bảo hộ lao động: Có cấp phát' || coalesce(' (' || lb.ppe_details || ')', '') end,
              case when lb.other_benefits is not null then '- Phúc lợi khác: ' || lb.other_benefits end
            )
          ),
          pg_catalog.jsonb_build_object(
            'command', '/ca',
            'title', 'Ca làm việc & Yêu cầu',
            'body', pg_catalog.concat_ws(
              E'\n',
              '[' || lb.project_name || '] Ca làm việc & yêu cầu:',
              '- Chế độ ca: ' || case lb.shift_pattern
                when 'DAY_ONLY' then 'Chỉ ca ngày'
                when 'TWO_SHIFTS' then '2 ca (ngày / đêm)'
                when 'THREE_SHIFTS' then '3 ca xoay'
                else 'Theo lịch nhà máy'
              end || coalesce(' - ' || lb.shift_details, ''),
              case
                when lb.age_min is not null and lb.age_max is not null then '- Độ tuổi: ' || lb.age_min::text || ' - ' || lb.age_max::text || ' tuổi'
                when lb.age_min is not null then '- Độ tuổi từ: ' || lb.age_min::text || ' tuổi'
                when lb.age_max is not null then '- Độ tuổi đến: ' || lb.age_max::text || ' tuổi'
              end,
              '- Giới tính: ' || case lb.gender_requirement when 'FEMALE' then 'Nữ' when 'MALE' then 'Nam' else 'Nam / Nữ' end,
              '- Trình độ: ' || case lb.education_requirement when 'SECONDARY' then 'THCS trở lên' when 'HIGH_SCHOOL' then 'THPT trở lên' else 'Không yêu cầu bằng cấp' end,
              case when lb.experience_required then '- Kinh nghiệm: Yêu cầu (' || coalesce(lb.experience_details, 'Trao đổi khi phỏng vấn') || ')' else '- Kinh nghiệm: Không yêu cầu, được đào tạo' end
            )
          ),
          pg_catalog.jsonb_build_object(
            'command', '/hoso',
            'title', 'Hồ sơ cần mang',
            'body', pg_catalog.concat_ws(
              E'\n',
              '[' || lb.project_name || '] Hồ sơ cần chuẩn bị khi đi phỏng vấn / nhận việc:',
              case when lb.require_original_cccd_and_copy then '- CCCD gốc + bản photo' end,
              case when lb.require_certified_resume then '- Sơ yếu lý lịch có xác nhận địa phương' end,
              case when lb.require_health_certificate_within_6_months then '- Giấy khám sức khỏe (trong vòng 6 tháng)' end,
              case when lb.require_photo_3x4 then '- Ảnh thẻ 3x4' end,
              case when lb.require_degree_or_certificate then '- Bằng cấp / chứng chỉ liên quan' end,
              case when lb.require_social_insurance_book then '- Sổ BHXH (nếu có)' end,
              case when lb.require_other_documents and lb.other_documents_text is not null then '- Khác: ' || lb.other_documents_text end,
              case
                when not (
                  lb.require_original_cccd_and_copy
                  or lb.require_certified_resume
                  or lb.require_health_certificate_within_6_months
                  or lb.require_photo_3x4
                  or lb.require_degree_or_certificate
                  or lb.require_social_insurance_book
                  or lb.require_other_documents
                ) then '- Mang theo CCCD gốc để đối chiếu thông tin'
              end
            )
          ),
          pg_catalog.jsonb_build_object(
            'command', '/cong',
            'title', 'Địa điểm & Lịch đón cổng',
            'body', pg_catalog.concat_ws(
              E'\n',
              '[' || lb.project_name || '] Địa điểm & lịch đón cổng:',
              '- Nhà máy / Dự án: ' || lb.customer_name || ' (' || lb.project_name || ')',
              '- Khu công nghiệp: ' || lb.park_name || ', ' || lb.province_name,
              case when lb.project_location_address is not null then '- Địa chỉ cổng: ' || lb.project_location_address end,
              case when lb.supply_schedule_text is not null then '- Lịch tuyển / đón cổng: ' || lb.supply_schedule_text end,
              '- Khi đến cổng, anh/chị nhắn trực tiếp tại đây hoặc để lại SĐT để nhân sự HRPartner đón ngay nhé!'
            )
          )
        )
      )
      order by lb.project_name asc, lb.project_id asc
    ),
    '[]'::jsonb
  )
    into v_items
    from latest_briefs lb;

  return pg_catalog.jsonb_build_object('items', v_items);
end;
$function$;

revoke all on function public.crm_list_quick_replies_v1(uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_list_quick_replies_v1(uuid, uuid, text)
  to service_role;

-- =============================================================================
-- SECTION 4: Additive Update to crm_get_analytics_summary_v1 (Exact 7-Arg, 0-PII)
-- =============================================================================

create or replace function public.crm_get_analytics_summary_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_date_from date default null,
  p_date_to date default null,
  p_source_channel text default null,
  p_campaign_id uuid default null,
  p_project_id text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today_vn date := public.direct_entry_authorization_date();
  v_date_to date := coalesce(p_date_to, v_today_vn);
  v_date_from date := coalesce(p_date_from, v_date_to - 29);
  v_channel text := nullif(pg_catalog.upper(pg_catalog.btrim(p_source_channel)), '');
  v_project_id text := nullif(pg_catalog.btrim(p_project_id), '');
  v_funnel jsonb;
  v_by_channel jsonb := '[]'::jsonb;
  v_by_campaign jsonb := '[]'::jsonb;
  v_by_staff jsonb := '[]'::jsonb;
  v_by_project jsonb := '[]'::jsonb;
  v_by_tag jsonb := '[]'::jsonb;
  v_omnichannel jsonb;
begin
  perform public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'BOD_ANALYTICS');

  if v_date_from > v_date_to then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_channel is not null and v_channel not in ('MANUAL', 'WEB_PORTAL', 'ZALO_OA', 'FACEBOOK', 'OFFBOARDING', 'OTHER') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  with scoped_cycles as materialized (
    select
      c.care_cycle_id,
      c.queue_state,
      c.stage,
      c.assigned_app_user_id,
      c.first_attempt_at,
      c.last_meaningful_touch_at,
      c.next_action_due_at,
      c.latest_source_channel,
      c.target_project_id,
      coalesce(
        (
          select ls0.source_channel
            from public.crm_lead_sources ls0
           where ls0.care_cycle_id = c.care_cycle_id
           order by ls0.captured_at asc, ls0.lead_source_id asc
           limit 1
        ),
        c.latest_source_channel
      ) as origin_channel
    from public.crm_care_cycles c
    where (c.created_at at time zone 'Asia/Ho_Chi_Minh')::date between v_date_from and v_date_to
      and (v_channel is null or c.latest_source_channel = v_channel)
      and (v_project_id is null or c.target_project_id = v_project_id)
      and (
        p_campaign_id is null
        or exists (
          select 1 from public.crm_lead_sources ls
           where ls.care_cycle_id = c.care_cycle_id
             and ls.campaign_id = p_campaign_id
        )
      )
  ),
  confirmed_cycles as materialized (
    select distinct cv.care_cycle_id, cv.marketing_owner_app_user_id
      from public.crm_conversions cv
     where cv.status = 'CONFIRMED'
       and cv.care_cycle_id in (select sc.care_cycle_id from scoped_cycles sc)
  ),
  scoped_sources as materialized (
    select ls.lead_source_id, ls.care_cycle_id, ls.source_channel, ls.campaign_id
      from public.crm_lead_sources ls
     where ls.care_cycle_id in (select sc.care_cycle_id from scoped_cycles sc)
       and (v_channel is null or ls.source_channel = v_channel)
       and (p_campaign_id is null or ls.campaign_id = p_campaign_id)
  ),
  cycle_attempt_counts as materialized (
    select
      atp.care_cycle_id,
      pg_catalog.count(*)::integer as attempt_count
    from public.crm_contact_attempts atp
    where atp.care_cycle_id in (select sc.care_cycle_id from scoped_cycles sc)
    group by atp.care_cycle_id
  ),
  cycle_appt_counts as materialized (
    select
      a.care_cycle_id,
      pg_catalog.count(*)::integer as scheduled_count
    from public.crm_appointments a
    where a.care_cycle_id in (select sc.care_cycle_id from scoped_cycles sc)
      and a.status = 'SCHEDULED'
    group by a.care_cycle_id
  ),
  scoped_conversations as materialized (
    select
      cv.conversation_id,
      ca.channel_kind,
      cv.has_phone,
      cv.waiting_agent_reply_since,
      cv.first_agent_reply_at,
      cv.created_at,
      c.queue_state
    from public.crm_conversations cv
    join public.crm_channel_accounts ca
      on ca.channel_account_id = cv.channel_account_id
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
    where (cv.created_at at time zone 'Asia/Ho_Chi_Minh')::date between v_date_from and v_date_to
      and (
        v_channel is null
        or (case when ca.channel_kind = 'ZALO_OA' then 'ZALO_OA' else 'FACEBOOK' end) = v_channel
      )
      and (v_project_id is null or c.target_project_id = v_project_id)
      and (
        p_campaign_id is null
        or exists (
          select 1 from public.crm_lead_sources ls
           where ls.care_cycle_id = coalesce(c.care_cycle_id, cv.care_cycle_id)
             and ls.campaign_id = p_campaign_id
        )
      )
  )
  select
    (
      select pg_catalog.jsonb_build_object(
        'total_cycles', pg_catalog.count(*)::integer,
        'queued_count', pg_catalog.count(*) filter (where sc.queue_state = 'QUEUED')::integer,
        'assigned_count', pg_catalog.count(*) filter (where sc.queue_state = 'ASSIGNED')::integer,
        'contacting_count', pg_catalog.count(*) filter (where sc.stage = 'CONTACTING')::integer,
        'interview_scheduled_count', pg_catalog.count(*) filter (where sc.stage = 'INTERVIEW_SCHEDULED')::integer,
        'waiting_intake_count', pg_catalog.count(*) filter (where sc.stage = 'WAITING_INTAKE')::integer,
        'converted_count', pg_catalog.count(*) filter (where sc.stage = 'CONVERTED' or cc.care_cycle_id is not null)::integer,
        'closed_no_convert_count', pg_catalog.count(*) filter (where sc.stage = 'CLOSED_NO_CONVERT')::integer,
        'pending_reconcile_count', (
          select pg_catalog.count(*)::integer
            from public.crm_conversions cv
           where cv.status = 'PENDING_RECONCILE'
             and cv.care_cycle_id in (select x.care_cycle_id from scoped_cycles x)
        ),
        'conversion_rate_pct', case
          when pg_catalog.count(*) = 0 then 0
          else pg_catalog.round(
            (pg_catalog.count(*) filter (where sc.stage = 'CONVERTED' or cc.care_cycle_id is not null))::numeric * 100.0
            / pg_catalog.count(*)::numeric,
            2
          )
        end,
        'first_contacted_count', pg_catalog.count(*) filter (where sc.first_attempt_at is not null)::integer,
        'total_attempts_count', coalesce(pg_catalog.sum(coalesce(cac.attempt_count, 0)), 0)::integer,
        'scheduled_appointments_count', coalesce(pg_catalog.sum(coalesce(cap.scheduled_count, 0)), 0)::integer,
        'overdue_open_count', pg_catalog.count(*) filter (
          where sc.queue_state = 'ASSIGNED'
            and sc.next_action_due_at is not null
            and sc.next_action_due_at < v_now
        )::integer,
        'converted_new_lead_count', pg_catalog.count(*) filter (
          where (sc.stage = 'CONVERTED' or cc.care_cycle_id is not null)
            and sc.origin_channel in ('MANUAL', 'WEB_PORTAL', 'ZALO_OA', 'FACEBOOK', 'OTHER')
        )::integer,
        'converted_recare_off_count', pg_catalog.count(*) filter (
          where (sc.stage = 'CONVERTED' or cc.care_cycle_id is not null)
            and sc.origin_channel = 'OFFBOARDING'
        )::integer
      )
      from scoped_cycles sc
      left join confirmed_cycles cc on cc.care_cycle_id = sc.care_cycle_id
      left join cycle_attempt_counts cac on cac.care_cycle_id = sc.care_cycle_id
      left join cycle_appt_counts cap on cap.care_cycle_id = sc.care_cycle_id
    ),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'source_channel', ch.source_channel,
          'lead_source_count', ch.lead_source_count,
          'cycle_count', ch.cycle_count,
          'converted_count', ch.converted_count,
          'conversion_rate_pct', case
            when ch.cycle_count = 0 then 0
            else pg_catalog.round(ch.converted_count::numeric * 100.0 / ch.cycle_count::numeric, 2)
          end
        )
        order by ch.cycle_count desc, ch.source_channel asc
      )
      from (
        select
          ss.source_channel,
          pg_catalog.count(ss.lead_source_id)::integer as lead_source_count,
          pg_catalog.count(distinct ss.care_cycle_id)::integer as cycle_count,
          pg_catalog.count(distinct cc.care_cycle_id)::integer as converted_count
        from scoped_sources ss
        left join confirmed_cycles cc on cc.care_cycle_id = ss.care_cycle_id
        group by ss.source_channel
      ) ch
    ), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'campaign_id', cp.campaign_id,
          'campaign_code', cp.code,
          'campaign_name', cp.name,
          'lead_source_count', cp.lead_source_count,
          'cycle_count', cp.cycle_count,
          'converted_count', cp.converted_count,
          'conversion_rate_pct', case
            when cp.cycle_count = 0 then 0
            else pg_catalog.round(cp.converted_count::numeric * 100.0 / cp.cycle_count::numeric, 2)
          end
        )
        order by cp.cycle_count desc, cp.code asc
      )
      from (
        select
          cm.campaign_id,
          cm.code,
          cm.name,
          pg_catalog.count(ss.lead_source_id)::integer as lead_source_count,
          pg_catalog.count(distinct ss.care_cycle_id)::integer as cycle_count,
          pg_catalog.count(distinct cc.care_cycle_id)::integer as converted_count
        from scoped_sources ss
        join public.crm_campaigns cm on cm.campaign_id = ss.campaign_id
        left join confirmed_cycles cc on cc.care_cycle_id = ss.care_cycle_id
        group by cm.campaign_id, cm.code, cm.name
      ) cp
    ), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'app_user_id', st.staff_app_user_id,
          'display_name', st.display_name,
          'assigned_cycle_count', st.assigned_cycle_count,
          'meaningful_touched_count', st.meaningful_touched_count,
          'converted_count', st.converted_count,
          'conversion_rate_pct', case
            when st.assigned_cycle_count = 0 then 0
            else pg_catalog.round(st.converted_count::numeric * 100.0 / st.assigned_cycle_count::numeric, 2)
          end,
          'first_contacted_count', st.first_contacted_count,
          'total_attempts_count', st.total_attempts_count,
          'scheduled_appointments_count', st.scheduled_appointments_count,
          'overdue_open_count', st.overdue_open_count,
          'converted_new_lead_count', st.converted_new_lead_count,
          'converted_recare_off_count', st.converted_recare_off_count
        )
        order by st.converted_count desc, st.assigned_cycle_count desc, st.display_name asc
      )
      from (
        select
          coalesce(cc.marketing_owner_app_user_id, sc.assigned_app_user_id) as staff_app_user_id,
          u.display_name,
          pg_catalog.count(distinct sc.care_cycle_id)::integer as assigned_cycle_count,
          pg_catalog.count(distinct sc.care_cycle_id) filter (where sc.last_meaningful_touch_at is not null)::integer as meaningful_touched_count,
          pg_catalog.count(distinct cc.care_cycle_id)::integer as converted_count,
          pg_catalog.count(distinct sc.care_cycle_id) filter (where sc.first_attempt_at is not null)::integer as first_contacted_count,
          coalesce(pg_catalog.sum(coalesce(cac.attempt_count, 0)), 0)::integer as total_attempts_count,
          coalesce(pg_catalog.sum(coalesce(cap.scheduled_count, 0)), 0)::integer as scheduled_appointments_count,
          pg_catalog.count(distinct sc.care_cycle_id) filter (
            where sc.queue_state = 'ASSIGNED'
              and sc.next_action_due_at is not null
              and sc.next_action_due_at < v_now
          )::integer as overdue_open_count,
          pg_catalog.count(distinct sc.care_cycle_id) filter (
            where (sc.stage = 'CONVERTED' or cc.care_cycle_id is not null)
              and sc.origin_channel in ('MANUAL', 'WEB_PORTAL', 'ZALO_OA', 'FACEBOOK', 'OTHER')
          )::integer as converted_new_lead_count,
          pg_catalog.count(distinct sc.care_cycle_id) filter (
            where (sc.stage = 'CONVERTED' or cc.care_cycle_id is not null)
              and sc.origin_channel = 'OFFBOARDING'
          )::integer as converted_recare_off_count
        from scoped_cycles sc
        left join confirmed_cycles cc on cc.care_cycle_id = sc.care_cycle_id
        left join cycle_attempt_counts cac on cac.care_cycle_id = sc.care_cycle_id
        left join cycle_appt_counts cap on cap.care_cycle_id = sc.care_cycle_id
        join public.direct_entry_app_users u
          on u.app_user_id = coalesce(cc.marketing_owner_app_user_id, sc.assigned_app_user_id)
        where coalesce(cc.marketing_owner_app_user_id, sc.assigned_app_user_id) is not null
        group by coalesce(cc.marketing_owner_app_user_id, sc.assigned_app_user_id), u.display_name
      ) st
    ), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'project_id', pr.project_id,
          'project_name', pr.display_name,
          'cycle_count', pr.cycle_count,
          'converted_count', pr.converted_count,
          'conversion_rate_pct', case
            when pr.cycle_count = 0 then 0
            else pg_catalog.round(pr.converted_count::numeric * 100.0 / pr.cycle_count::numeric, 2)
          end
        )
        order by pr.cycle_count desc, pr.project_id asc
      )
      from (
        select
          sc.target_project_id as project_id,
          coalesce(p.display_name, sc.target_project_id) as display_name,
          pg_catalog.count(distinct sc.care_cycle_id)::integer as cycle_count,
          pg_catalog.count(distinct cc.care_cycle_id)::integer as converted_count
        from scoped_cycles sc
        left join confirmed_cycles cc on cc.care_cycle_id = sc.care_cycle_id
        left join public.direct_entry_projects p on p.project_id = sc.target_project_id
        where sc.target_project_id is not null
        group by sc.target_project_id, p.display_name
      ) pr
    ), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'tag_id', tg.tag_id,
          'code', tg.code,
          'label', tg.label,
          'color_key', tg.color_key,
          'cycle_count', tg.cycle_count,
          'converted_count', tg.converted_count,
          'conversion_rate_pct', case
            when tg.cycle_count = 0 then 0
            else pg_catalog.round(tg.converted_count::numeric * 100.0 / tg.cycle_count::numeric, 2)
          end
        )
        order by tg.cycle_count desc, tg.sort_order asc, tg.code asc
      )
      from (
        select
          t.tag_id,
          t.code,
          t.label,
          t.color_key,
          t.sort_order,
          pg_catalog.count(distinct cct.care_cycle_id)::integer as cycle_count,
          pg_catalog.count(distinct sc.care_cycle_id) filter (
            where sc.stage = 'CONVERTED' or cc.care_cycle_id is not null
          )::integer as converted_count
        from public.crm_care_cycle_tags cct
        join public.crm_tags t on t.tag_id = cct.tag_id
        join scoped_cycles sc on sc.care_cycle_id = cct.care_cycle_id
        left join confirmed_cycles cc on cc.care_cycle_id = sc.care_cycle_id
        group by t.tag_id, t.code, t.label, t.color_key, t.sort_order
      ) tg
    ), '[]'::jsonb),
    (
      select pg_catalog.jsonb_build_object(
        'total_conversations', pg_catalog.count(*)::integer,
        'zalo_conversations', pg_catalog.count(*) filter (where sv.channel_kind = 'ZALO_OA')::integer,
        'facebook_conversations', pg_catalog.count(*) filter (where sv.channel_kind = 'FACEBOOK_PAGE')::integer,
        'phone_captured_count', pg_catalog.count(*) filter (where sv.has_phone = true)::integer,
        'sla_breached_open_count', pg_catalog.count(*) filter (
          where sv.waiting_agent_reply_since is not null
            and sv.waiting_agent_reply_since <= v_now - interval '10 minutes'
            and coalesce(sv.queue_state, 'OPEN') <> 'CLOSED'
        )::integer,
        'avg_first_response_seconds', pg_catalog.round(
          pg_catalog.avg(
            greatest(0, extract(epoch from (sv.first_agent_reply_at - sv.created_at)))
          ) filter (where sv.first_agent_reply_at is not null)
        )::integer
      )
      from scoped_conversations sv
    )
  into v_funnel, v_by_channel, v_by_campaign, v_by_staff, v_by_project, v_by_tag, v_omnichannel;

  return pg_catalog.jsonb_build_object(
    'date_from', v_date_from,
    'date_to', v_date_to,
    'funnel', v_funnel,
    'by_source_channel', v_by_channel,
    'by_campaign', v_by_campaign,
    'by_mkt_staff', v_by_staff,
    'by_project', v_by_project,
    'by_tag', v_by_tag,
    'omnichannel', v_omnichannel
  );
end;
$function$;

revoke all on function public.crm_get_analytics_summary_v1(
  uuid, uuid, date, date, text, uuid, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_get_analytics_summary_v1(
  uuid, uuid, date, date, text, uuid, text
) to service_role;

-- =============================================================================
-- SECTION 5: Fail-Closed Ownership, RLS, ACL & Self-Check `$postcheck$`
-- =============================================================================

do $postcheck$
declare
  v_all_crm_tables text[] := array[
    'crm_policy_settings',
    'crm_policy_revisions',
    'crm_filter_presets',
    'crm_contacts',
    'crm_contact_phones',
    'crm_campaigns',
    'crm_care_cycles',
    'crm_lead_sources',
    'crm_contact_attempts',
    'crm_appointments',
    'crm_conversions',
    'crm_idempotency_ledger',
    'crm_tags',
    'crm_care_cycle_tags',
    'crm_channel_accounts',
    'crm_conversations',
    'crm_conversation_messages'
  ];
  v_phase3_tables text[] := array[
    'crm_channel_accounts',
    'crm_conversations',
    'crm_conversation_messages'
  ];
  v_phase3_public_rpcs text[] := array[
    'public.crm_list_channel_accounts_v1(uuid, uuid, boolean)',
    'public.crm_upsert_channel_account_v1(uuid, uuid, uuid, integer, text, text, text, text, text, text, text, timestamp with time zone, timestamp with time zone, text, text, boolean, text)',
    'public.crm_get_channel_credentials_internal_v1(uuid, text, text, integer)',
    'public.crm_update_channel_token_refresh_v1(uuid, text, text, timestamp with time zone, timestamp with time zone, text)',
    'public.crm_ingest_webhook_event_v1(text, text, text, text, text, text, text, jsonb, text, text, text, text, text, timestamp with time zone)',
    'public.crm_list_conversations_v1(uuid, uuid, text, text, uuid, boolean, text, integer, integer)',
    'public.crm_get_conversation_thread_v1(uuid, uuid, uuid, uuid, uuid, integer)',
    'public.crm_assign_or_claim_conversation_v1(uuid, uuid, text, uuid, uuid, text, text)',
    'public.crm_record_outbound_message_v1(uuid, uuid, uuid, uuid, uuid, uuid, text, text, text, text, jsonb, text, text, text)',
    'public.crm_attach_phone_to_social_contact_v1(uuid, uuid, uuid, text, boolean, text)',
    'public.crm_list_quick_replies_v1(uuid, uuid, text)',
    'public.crm_get_analytics_summary_v1(uuid, uuid, date, date, text, uuid, text)'
  ];
  v_target_owner_oid oid;
  v_target_owner name;
  v_can_set_owner boolean := false;
  v_tbl text;
  v_sig text;
  v_oid oid;
  v_rec record;
  v_actual_table_count integer;
  v_actual_public_crm_rpc_count integer;
begin
  select c.relowner, r.rolname
    into v_target_owner_oid, v_target_owner
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entries'::pg_catalog.regclass;

  if v_target_owner_oid is null or v_target_owner is null then
    raise exception 'CRM V1 Phase 3 postcheck failed: public.direct_entries owner missing' using errcode = '55000';
  end if;

  v_can_set_owner := pg_catalog.pg_has_role(current_user, v_target_owner_oid, 'SET');

  select pg_catalog.count(*)::integer
    into v_actual_table_count
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public'
     and c.relkind = 'r'
     and c.relname like 'crm\_%' escape '\';

  if v_actual_table_count <> pg_catalog.array_length(v_all_crm_tables, 1) then
    raise exception 'CRM V1 Phase 3 postcheck failed: expected % crm_* tables, found %',
      pg_catalog.array_length(v_all_crm_tables, 1), v_actual_table_count
      using errcode = '55000';
  end if;

  foreach v_tbl in array v_phase3_tables loop
    v_oid := pg_catalog.to_regclass('public.' || v_tbl);
    if v_oid is null then
      raise exception 'CRM V1 Phase 3 postcheck failed: table public.% missing', v_tbl using errcode = '55000';
    end if;

    select c.relowner, c.relrowsecurity, c.relforcerowsecurity, c.relacl
      into v_rec
      from pg_catalog.pg_class c
     where c.oid = v_oid;

    if v_can_set_owner and v_rec.relowner is distinct from v_target_owner_oid then
      execute pg_catalog.format('alter table public.%I owner to %I', v_tbl, v_target_owner);
      select c.relowner, c.relrowsecurity, c.relforcerowsecurity, c.relacl
        into v_rec
        from pg_catalog.pg_class c
       where c.oid = v_oid;
    end if;

    if v_can_set_owner and v_rec.relowner is distinct from v_target_owner_oid then
      raise exception 'CRM V1 Phase 3 postcheck failed: owner mismatch on public.%', v_tbl using errcode = '55000';
    end if;

    if not coalesce(v_rec.relrowsecurity, false) or not coalesce(v_rec.relforcerowsecurity, false) then
      raise exception 'CRM V1 Phase 3 postcheck failed: FORCE RLS missing on public.%', v_tbl using errcode = '55000';
    end if;

    if exists (
      select 1
        from pg_catalog.aclexplode(coalesce(v_rec.relacl, pg_catalog.acldefault('r', v_rec.relowner))) a
        left join pg_catalog.pg_roles r on r.oid = a.grantee
       where a.grantee = 0
          or r.rolname in ('anon', 'authenticated', 'service_role')
    ) then
      raise exception 'CRM V1 Phase 3 postcheck failed: non-zero table grants on public.%', v_tbl using errcode = '55000';
    end if;

    if exists (
      select 1 from pg_catalog.pg_policy pol where pol.polrelid = v_oid
    ) then
      raise exception 'CRM V1 Phase 3 postcheck failed: unexpected RLS policy on public.%', v_tbl using errcode = '55000';
    end if;
  end loop;

  if not exists (
    select 1
      from pg_catalog.pg_trigger tg
     where tg.tgrelid = 'public.crm_conversation_messages'::pg_catalog.regclass
       and tg.tgname = 'crm_conversation_messages_append_only'
       and not tg.tgisinternal
  ) then
    raise exception 'CRM V1 Phase 3 postcheck failed: append-only trigger missing on crm_conversation_messages' using errcode = '55000';
  end if;

  select pg_catalog.count(*)::integer
    into v_actual_public_crm_rpc_count
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname like 'crm\_%' escape '\'
     and p.proname not like 'crm\_\_internal\_%' escape '\';

  if v_actual_public_crm_rpc_count <> 39 then
    raise exception 'CRM V1 Phase 3 postcheck failed: expected 39 public crm_* RPCs, found %',
      v_actual_public_crm_rpc_count
      using errcode = '55000';
  end if;

  foreach v_sig in array v_phase3_public_rpcs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'CRM V1 Phase 3 postcheck failed: missing RPC %', v_sig using errcode = '55000';
    end if;

    select p.proowner, p.prosecdef, p.proconfig, p.proacl
      into v_rec
      from pg_catalog.pg_proc p
     where p.oid = v_oid;

    if v_can_set_owner and v_rec.proowner is distinct from v_target_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_target_owner);
      select p.proowner, p.prosecdef, p.proconfig, p.proacl
        into v_rec
        from pg_catalog.pg_proc p
       where p.oid = v_oid;
    end if;

    if v_can_set_owner and v_rec.proowner is distinct from v_target_owner_oid then
      raise exception 'CRM V1 Phase 3 postcheck failed: owner mismatch on %', v_sig using errcode = '55000';
    end if;

    if not coalesce(v_rec.prosecdef, false)
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[]))) then
      raise exception 'CRM V1 Phase 3 postcheck failed: SECURITY DEFINER / search_path invalid on %', v_sig using errcode = '55000';
    end if;

    if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
       or exists (
         select 1
           from pg_catalog.aclexplode(coalesce(v_rec.proacl, pg_catalog.acldefault('f', v_rec.proowner))) a
          where a.grantee = 0 and a.privilege_type = 'EXECUTE'
       ) then
      raise exception 'CRM V1 Phase 3 postcheck failed: RPC ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;

  for v_rec in
    select p.oid, p.oid::pg_catalog.regprocedure::text as sig, p.proowner, p.prosecdef, p.proconfig, p.proacl
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname like 'crm\_\_internal\_%' escape '\'
     order by p.oid::pg_catalog.regprocedure::text asc
  loop
    if v_can_set_owner and v_rec.proowner is distinct from v_target_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_rec.sig, v_target_owner);
      select p.proowner, p.proacl
        into v_rec.proowner, v_rec.proacl
        from pg_catalog.pg_proc p
       where p.oid = v_rec.oid;
    end if;

    if v_rec.prosecdef
       and not (
         'search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[]))
         or 'search_path=pg_catalog' = any(coalesce(v_rec.proconfig, array[]::text[]))
       ) then
      raise exception 'CRM V1 Phase 3 postcheck failed: unsafe search_path on internal %', v_rec.sig using errcode = '55000';
    end if;

    if pg_catalog.has_function_privilege('service_role', v_rec.oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_rec.oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_rec.oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_rec.oid, 'EXECUTE')
       or exists (
         select 1
           from pg_catalog.aclexplode(coalesce(v_rec.proacl, pg_catalog.acldefault('f', v_rec.proowner))) a
          where a.grantee = 0 and a.privilege_type = 'EXECUTE'
       ) then
      raise exception 'CRM V1 Phase 3 postcheck failed: internal function % has non-zero EXECUTE grant', v_rec.sig using errcode = '55000';
    end if;
  end loop;

  -- Functional self-checks on phone extractor & free-text phone redactor
  if public.crm__internal_extract_first_vn_phone('Alo số mình là +84 912-345.678 nhé') <> '0912345678'
     or public.crm__internal_extract_first_vn_phone('Liên hệ 84 987 654 321') <> '0987654321'
     or public.crm__internal_extract_first_vn_phone('CCCD 038095012345 không có sdt') is not null then
    raise exception 'CRM V1 Phase 3 postcheck failed: phone extractor mismatch' using errcode = '55000';
  end if;

  if public.crm__internal_redact_phones_in_text('Gọi 0912 345 678 hoặc +84.987-654-321, CCCD 038095012345')
       <> 'Gọi 09****5678 hoặc 09****4321, CCCD 038095012345'
     or public.crm__internal_redact_phones_in_text('0912345678,0889991111')
       <> '09****5678,08****1111'
     or public.crm__internal_redact_phones_in_text('0912345678 và 091234567899')
       <> '09****5678 và 091234567899' then
    raise exception 'CRM V1 Phase 3 postcheck failed: phone redactor mismatch' using errcode = '55000';
  end if;
end
$postcheck$;

commit;

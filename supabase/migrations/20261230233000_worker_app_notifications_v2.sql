-- =============================================================================
-- Migration #418: Worker App Push Notifications V2 (Devices, Campaigns, Inbox,
--                 Deliveries, Analytics, Hot-Job Picker & 7 Auto-Push Resolvers)
--
-- Forward-only, strict-LF additive migration:
--   1. Creates 6 Group B tables (ENABLE + FORCE RLS, 0 client policies,
--      REVOKE ALL from public/anon/authenticated/service_role):
--        - public.worker_app_push_devices
--        - public.worker_notification_campaigns
--        - public.worker_notifications
--        - public.worker_notification_deliveries
--        - public.worker_notification_campaign_opens
--        - public.worker_notification_campaign_applies
--   2. Creates 4 internal helpers (`worker_notification__internal_*`, 0 EXECUTE grants).
--   3. Creates 22 service_role-only SECURITY DEFINER RPCs (locked search_path)
--      using public.worker_identity_fold_vietnamese(...) for Vietnamese search.
--   4. Aligns ownership to public.direct_entries owner and runs fail-closed
--      `$postcheck$` asserting RLS, FORCE RLS, 0 policies, 0 table grants, and
--      strict service_role-only EXECUTE ACLs.
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Internal Validation & Authz Helpers (ZERO EXECUTE Grants)
-- =============================================================================

create or replace function public.worker_notification__internal_is_valid_deep_link(
  p_path text
)
returns boolean
language sql
immutable
set search_path = pg_catalog
as $function$
  select p_path is not null
    and p_path = pg_catalog.btrim(p_path)
    and pg_catalog.char_length(p_path) between 1 and 240
    and p_path !~ '[\x00-\x1F\x7F\s]'
    and (
      p_path ~ '^/viec-lam(?:/[a-z0-9][a-z0-9-]{0,119})?$'
      or p_path in (
        '/worker/payroll',
        '/worker/payroll?tab=check',
        '/worker/payroll?tab=payslips',
        '/worker/salary-advances',
        '/worker/complaints',
        '/worker/referrals',
        '/worker/notifications'
      )
      or p_path ~ '^/worker/complaints/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    );
$function$;

revoke all on function public.worker_notification__internal_is_valid_deep_link(text)
  from public, anon, authenticated, service_role;

create or replace function public.worker_notification__internal_assert_admin_actor(
  p_auth_subject uuid,
  p_app_user_id uuid
)
returns uuid
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_user public.direct_entry_app_users%rowtype;
  v_allowed boolean := false;
begin
  if p_auth_subject is null or p_app_user_id is null then
    raise exception 'WORKER_NOTIF_FORBIDDEN' using errcode = '42501';
  end if;

  select u.*
    into v_user
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id
     and u.auth_subject = p_auth_subject;

  if not found
     or not coalesce(v_user.enabled, false)
     or public.partner__internal_is_partner_app_user(p_app_user_id)
     or public.worker_account__internal_is_worker_app_user(p_app_user_id)
     or exists (select 1 from public.partner_accounts pa where pa.app_user_id = p_app_user_id)
     or exists (select 1 from public.worker_accounts wa where wa.app_user_id = p_app_user_id)
     or public.direct_entry_authz__internal_is_external_account(p_app_user_id) then
    raise exception 'WORKER_NOTIF_FORBIDDEN' using errcode = '42501';
  end if;

  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  -- Allow ADMIN / BOD / HR / RECRUITMENT / MKT staff
  v_allowed :=
    coalesce(public.recruitment_location_is_admin_or_bod(p_app_user_id), false)
    or coalesce(public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'bulletin_manage', 'ALL', null), false)
    or coalesce(public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_admin', 'ALL', null), false)
    or coalesce(public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'recruiter_master_manage', 'ALL', null), false)
    or coalesce(public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'team_master_manage', 'ALL', null), false)
    or coalesce(public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'catalog_master_manage', 'ALL', null), false)
    or exists (
      select 1
        from public.authz_account_role_assignments ra
       where ra.app_user_id = p_app_user_id
         and ra.ended_at is null
         and ra.role_code in ('ADMIN', 'HR_OPERATOR')
    )
    or exists (
      select 1
        from public.organization_account_person_links pal
        join public.organization_person_department_memberships dm
          on dm.person_id = pal.person_id
         and dm.ended_at is null
        join public.organization_departments d
          on d.department_id = dm.department_id
         and d.is_active = true
       where pal.app_user_id = p_app_user_id
         and pal.ended_at is null
         and pg_catalog.upper(d.code) in ('RECRUITMENT', 'TUYEN_DUNG', 'MKT', 'MARKETING', 'HR', 'BOD')
    );

  if not v_allowed then
    raise exception 'WORKER_NOTIF_FORBIDDEN' using errcode = '42501';
  end if;

  return p_app_user_id;
end;
$function$;

revoke all on function public.worker_notification__internal_assert_admin_actor(uuid, uuid)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 2: Group B Tables (ENABLE + FORCE RLS, 0 Policies, 0 Grants)
-- =============================================================================

create table public.worker_app_push_devices (
  device_registration_id uuid primary key default gen_random_uuid(),
  platform text not null
    constraint worker_app_push_devices_platform_chk
    check (platform in ('android_fcm', 'ios_apns')),
  device_id text not null
    constraint worker_app_push_devices_device_id_chk check (
      pg_catalog.char_length(pg_catalog.btrim(device_id)) between 8 and 128
      and device_id = pg_catalog.btrim(device_id)
      and device_id !~ '[\x00-\x1F\x7F]'
    ),
  push_token text not null
    constraint worker_app_push_devices_push_token_chk check (
      pg_catalog.char_length(pg_catalog.btrim(push_token)) between 32 and 512
      and push_token = pg_catalog.btrim(push_token)
      and push_token !~ '[\s\x00-\x1F\x7F]'
    ),
  apns_environment text not null default 'production'
    constraint worker_app_push_devices_apns_env_chk
    check (apns_environment in ('production', 'sandbox')),
  app_bundle_id text null
    constraint worker_app_push_devices_bundle_id_chk check (
      app_bundle_id is null
      or (
        pg_catalog.char_length(pg_catalog.btrim(app_bundle_id)) between 1 and 200
        and app_bundle_id = pg_catalog.btrim(app_bundle_id)
        and app_bundle_id !~ '[\x00-\x1F\x7F]'
      )
    ),
  app_version text null
    constraint worker_app_push_devices_app_version_chk check (
      app_version is null
      or (
        pg_catalog.char_length(pg_catalog.btrim(app_version)) between 1 and 64
        and app_version = pg_catalog.btrim(app_version)
        and app_version !~ '[\x00-\x1F\x7F]'
      )
    ),
  worker_account_id uuid null
    references public.worker_accounts(worker_account_id) on delete set null,
  worker_id uuid null
    references public.worker_profiles(worker_id) on delete set null,
  preferred_province_id uuid null
    references public.administrative_provinces(province_id) on delete set null,
  last_project_id text null
    references public.direct_entry_projects(project_id) on delete set null,
  opt_in_promo boolean not null default true,
  opt_in_personal boolean not null default true,
  active boolean not null default true,
  last_seen_at timestamptz not null default pg_catalog.clock_timestamp(),
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint worker_app_push_devices_platform_device_uq unique (platform, device_id)
);

create index worker_app_push_devices_platform_token_idx
  on public.worker_app_push_devices (platform, push_token);

create index worker_app_push_devices_active_worker_idx
  on public.worker_app_push_devices (worker_id)
  where active = true and worker_id is not null;

create index worker_app_push_devices_active_account_idx
  on public.worker_app_push_devices (worker_account_id)
  where active = true and worker_account_id is not null;

create index worker_app_push_devices_promo_province_idx
  on public.worker_app_push_devices (preferred_province_id)
  where active = true and opt_in_promo = true;

create index worker_app_push_devices_promo_project_idx
  on public.worker_app_push_devices (last_project_id)
  where active = true and opt_in_promo = true and last_project_id is not null;

create trigger worker_app_push_devices_set_updated_at
  before update on public.worker_app_push_devices
  for each row execute function public.set_updated_at();

alter table public.worker_app_push_devices enable row level security;
alter table public.worker_app_push_devices force row level security;
revoke all on table public.worker_app_push_devices
  from public, anon, authenticated, service_role;

create table public.worker_notification_campaigns (
  campaign_id uuid primary key default gen_random_uuid(),
  title text not null
    constraint worker_notification_campaigns_title_chk check (
      title = pg_catalog.btrim(title)
      and pg_catalog.char_length(title) between 2 and 120
      and title !~ '[\x00-\x1F\x7F]'
    ),
  body text not null
    constraint worker_notification_campaigns_body_chk check (
      body = pg_catalog.btrim(body)
      and pg_catalog.char_length(body) between 2 and 500
      and body !~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
    ),
  category text not null
    constraint worker_notification_campaigns_category_chk
    check (category in ('HOT_JOB', 'BENEFIT_PROMO', 'EVENT_NEWS', 'REFERRAL_BONUS')),
  image_url text null
    constraint worker_notification_campaigns_image_url_chk check (
      image_url is null
      or (
        image_url = pg_catalog.btrim(image_url)
        and pg_catalog.char_length(image_url) between 1 and 1000
        and image_url !~ '[\x00-\x1F\x7F\s]'
        and image_url ~ '^https?://|^/'
      )
    ),
  cta_label text null
    constraint worker_notification_campaigns_cta_label_chk check (
      cta_label is null
      or (
        cta_label = pg_catalog.btrim(cta_label)
        and pg_catalog.char_length(cta_label) between 1 and 60
        and cta_label !~ '[\x00-\x1F\x7F]'
      )
    ),
  deep_link_path text not null
    constraint worker_notification_campaigns_deep_link_chk
    check (public.worker_notification__internal_is_valid_deep_link(deep_link_path)),
  linked_post_id uuid null
    references public.recruitment_project_briefs(brief_id) on delete set null,
  target_audience jsonb not null default '{"segment":"ALL"}'::jsonb
    constraint worker_notification_campaigns_audience_chk
    check (pg_catalog.jsonb_typeof(target_audience) = 'object'),
  status text not null default 'DRAFT'
    constraint worker_notification_campaigns_status_chk
    check (status in ('DRAFT', 'SCHEDULED', 'SENDING', 'SENT', 'FAILED', 'CANCELLED')),
  scheduled_at timestamptz null,
  sent_at timestamptz null,
  expires_at timestamptz null,
  target_count integer not null default 0
    constraint worker_notification_campaigns_target_cnt_chk check (target_count >= 0),
  sent_count integer not null default 0
    constraint worker_notification_campaigns_sent_cnt_chk check (sent_count >= 0),
  failed_count integer not null default 0
    constraint worker_notification_campaigns_failed_cnt_chk check (failed_count >= 0),
  open_count integer not null default 0
    constraint worker_notification_campaigns_open_cnt_chk check (open_count >= 0),
  apply_count integer not null default 0
    constraint worker_notification_campaigns_apply_cnt_chk check (apply_count >= 0),
  idempotency_key text not null unique
    constraint worker_notification_campaigns_idem_chk check (
      idempotency_key = pg_catalog.btrim(idempotency_key)
      and pg_catalog.char_length(idempotency_key) between 8 and 128
      and idempotency_key ~ '^[A-Za-z0-9._:-]+$'
    ),
  created_by_app_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  updated_by_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  cancelled_at timestamptz null,
  cancelled_by_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  last_error text null
    constraint worker_notification_campaigns_last_error_chk
    check (last_error is null or pg_catalog.char_length(last_error) <= 1000),
  version integer not null default 1
    constraint worker_notification_campaigns_version_chk check (version >= 1),
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp()
);

create index worker_notification_campaigns_status_sent_idx
  on public.worker_notification_campaigns (status, sent_at desc nulls last, created_at desc);

create index worker_notification_campaigns_scheduled_idx
  on public.worker_notification_campaigns (scheduled_at asc)
  where status = 'SCHEDULED' and scheduled_at is not null;

create trigger worker_notification_campaigns_set_updated_at
  before update on public.worker_notification_campaigns
  for each row execute function public.set_updated_at();

alter table public.worker_notification_campaigns enable row level security;
alter table public.worker_notification_campaigns force row level security;
revoke all on table public.worker_notification_campaigns
  from public, anon, authenticated, service_role;

create table public.worker_notifications (
  notification_id uuid primary key default gen_random_uuid(),
  worker_account_id uuid null
    references public.worker_accounts(worker_account_id) on delete cascade,
  worker_id uuid null
    references public.worker_profiles(worker_id) on delete cascade,
  event_type text not null
    constraint worker_notifications_event_type_chk check (
      event_type in (
        'WORKDAY_CHECK_OPENED',
        'PAYSLIP_PUBLISHED',
        'PAYSLIP_PAID',
        'SALARY_ADVANCE_APPROVED',
        'SALARY_ADVANCE_DISBURSED',
        'COMPLAINT_REPLY',
        'WORKDAY_DISPUTE_REPLY',
        'REFERRAL_MILESTONE',
        'JOB_APPLICATION_UPDATE',
        'SYSTEM_PERSONAL'
      )
    ),
  title text not null
    constraint worker_notifications_title_chk check (
      title = pg_catalog.btrim(title)
      and pg_catalog.char_length(title) between 1 and 160
      and title !~ '[\x00-\x1F\x7F]'
    ),
  body text not null
    constraint worker_notifications_body_chk check (
      body = pg_catalog.btrim(body)
      and pg_catalog.char_length(body) between 1 and 600
      and body !~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
    ),
  deep_link_path text not null
    constraint worker_notifications_deep_link_chk
    check (public.worker_notification__internal_is_valid_deep_link(deep_link_path)),
  metadata jsonb not null default '{}'::jsonb
    constraint worker_notifications_metadata_chk
    check (pg_catalog.jsonb_typeof(metadata) = 'object'),
  dedupe_key text null
    constraint worker_notifications_dedupe_key_chk check (
      dedupe_key is null
      or (
        dedupe_key = pg_catalog.btrim(dedupe_key)
        and pg_catalog.char_length(dedupe_key) between 4 and 200
        and dedupe_key !~ '[\x00-\x1F\x7F\s]'
      )
    ),
  read_at timestamptz null,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint worker_notifications_recipient_chk
    check (worker_account_id is not null or worker_id is not null)
);

create unique index worker_notifications_recipient_dedupe_uidx
  on public.worker_notifications (coalesce(worker_account_id, worker_id), dedupe_key)
  where dedupe_key is not null;

create index worker_notifications_account_created_idx
  on public.worker_notifications (worker_account_id, created_at desc, notification_id desc)
  where worker_account_id is not null;

create index worker_notifications_worker_created_idx
  on public.worker_notifications (worker_id, created_at desc, notification_id desc)
  where worker_id is not null;

alter table public.worker_notifications enable row level security;
alter table public.worker_notifications force row level security;
revoke all on table public.worker_notifications
  from public, anon, authenticated, service_role;

create table public.worker_notification_deliveries (
  delivery_id uuid primary key default gen_random_uuid(),
  delivery_kind text not null
    constraint worker_notification_deliveries_kind_chk
    check (delivery_kind in ('CAMPAIGN', 'PERSONAL')),
  campaign_id uuid null
    references public.worker_notification_campaigns(campaign_id) on delete cascade,
  notification_id uuid null
    references public.worker_notifications(notification_id) on delete cascade,
  device_registration_id uuid not null
    references public.worker_app_push_devices(device_registration_id) on delete cascade,
  platform text not null
    constraint worker_notification_deliveries_platform_chk
    check (platform in ('android_fcm', 'ios_apns')),
  status text not null default 'PENDING'
    constraint worker_notification_deliveries_status_chk
    check (status in ('PENDING', 'SENT', 'FAILED', 'INVALID_TOKEN', 'SKIPPED_CAP')),
  attempt_count integer not null default 0
    constraint worker_notification_deliveries_attempt_chk check (attempt_count >= 0),
  provider_status integer null,
  error_reason text null
    constraint worker_notification_deliveries_error_chk
    check (error_reason is null or pg_catalog.char_length(error_reason) <= 300),
  sent_at timestamptz null,
  opened_at timestamptz null,
  vn_delivery_date date not null default (pg_catalog.timezone('Asia/Ho_Chi_Minh', pg_catalog.clock_timestamp()))::date,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint worker_notification_deliveries_ref_chk check (
    (delivery_kind = 'CAMPAIGN' and campaign_id is not null and notification_id is null)
    or (delivery_kind = 'PERSONAL' and notification_id is not null and campaign_id is null)
  )
);

create unique index worker_notification_deliveries_campaign_device_uidx
  on public.worker_notification_deliveries (campaign_id, device_registration_id)
  where campaign_id is not null;

create unique index worker_notification_deliveries_personal_device_uidx
  on public.worker_notification_deliveries (notification_id, device_registration_id)
  where notification_id is not null;

create index worker_notification_deliveries_pending_campaign_idx
  on public.worker_notification_deliveries (campaign_id, created_at asc, delivery_id asc)
  where status = 'PENDING' and campaign_id is not null;

create index worker_notification_deliveries_device_day_cap_idx
  on public.worker_notification_deliveries (device_registration_id, vn_delivery_date)
  where delivery_kind = 'CAMPAIGN' and status in ('PENDING', 'SENT');

create trigger worker_notification_deliveries_set_updated_at
  before update on public.worker_notification_deliveries
  for each row execute function public.set_updated_at();

alter table public.worker_notification_deliveries enable row level security;
alter table public.worker_notification_deliveries force row level security;
revoke all on table public.worker_notification_deliveries
  from public, anon, authenticated, service_role;

create table public.worker_notification_campaign_opens (
  campaign_id uuid not null
    references public.worker_notification_campaigns(campaign_id) on delete cascade,
  device_id text not null
    constraint worker_notification_campaign_opens_device_chk check (
      pg_catalog.char_length(pg_catalog.btrim(device_id)) between 8 and 128
      and device_id = pg_catalog.btrim(device_id)
      and device_id !~ '[\x00-\x1F\x7F]'
    ),
  opened_at timestamptz not null default pg_catalog.clock_timestamp(),
  primary key (campaign_id, device_id)
);

alter table public.worker_notification_campaign_opens enable row level security;
alter table public.worker_notification_campaign_opens force row level security;
revoke all on table public.worker_notification_campaign_opens
  from public, anon, authenticated, service_role;

create table public.worker_notification_campaign_applies (
  campaign_id uuid not null
    references public.worker_notification_campaigns(campaign_id) on delete cascade,
  application_id uuid not null
    references public.recruitment_job_applications(application_id) on delete cascade,
  attributed_at timestamptz not null default pg_catalog.clock_timestamp(),
  primary key (campaign_id, application_id)
);

alter table public.worker_notification_campaign_applies enable row level security;
alter table public.worker_notification_campaign_applies force row level security;
revoke all on table public.worker_notification_campaign_applies
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 3: Internal Audience & Projection Helpers (ZERO EXECUTE Grants)
-- =============================================================================

create or replace function public.worker_notification__internal_project_campaign(
  p_row public.worker_notification_campaigns
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_ctr numeric := 0;
  v_creator_name text;
  v_post_customer text;
  v_post_slug text;
begin
  if coalesce(p_row.sent_count, 0) > 0 then
    v_ctr := pg_catalog.round((p_row.open_count::numeric / p_row.sent_count::numeric) * 100.0, 2);
  end if;

  v_creator_name := public.recruitment_post__internal_actor_label(p_row.created_by_app_user_id);

  if p_row.linked_post_id is not null then
    select b.customer_name, s.alias_slug
      into v_post_customer, v_post_slug
      from public.recruitment_project_briefs b
      left join public.recruitment_project_brief_slug_aliases s
        on s.brief_id = b.brief_id
       and s.is_canonical = true
     where b.brief_id = p_row.linked_post_id;
  end if;

  return pg_catalog.jsonb_build_object(
    'campaign_id', p_row.campaign_id,
    'title', p_row.title,
    'body', p_row.body,
    'category', p_row.category,
    'image_url', p_row.image_url,
    'cta_label', p_row.cta_label,
    'deep_link_path', p_row.deep_link_path,
    'linked_post_id', p_row.linked_post_id,
    'linked_post_customer_name', v_post_customer,
    'linked_post_slug', v_post_slug,
    'target_audience', p_row.target_audience,
    'status', p_row.status,
    'scheduled_at', case when p_row.scheduled_at is not null then to_char(p_row.scheduled_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') else null end,
    'sent_at', case when p_row.sent_at is not null then to_char(p_row.sent_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') else null end,
    'expires_at', case when p_row.expires_at is not null then to_char(p_row.expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') else null end,
    'target_count', p_row.target_count,
    'sent_count', p_row.sent_count,
    'failed_count', p_row.failed_count,
    'open_count', p_row.open_count,
    'apply_count', p_row.apply_count,
    'ctr_percent', v_ctr,
    'idempotency_key', p_row.idempotency_key,
    'created_by_app_user_id', p_row.created_by_app_user_id,
    'created_by_display_name', v_creator_name,
    'last_error', p_row.last_error,
    'version', p_row.version,
    'created_at', to_char(p_row.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'updated_at', to_char(p_row.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
  );
end;
$function$;

revoke all on function public.worker_notification__internal_project_campaign(public.worker_notification_campaigns)
  from public, anon, authenticated, service_role;

create or replace function public.worker_notification__internal_resolve_audience_devices(
  p_target_audience jsonb
)
returns table (
  device_registration_id uuid,
  platform text,
  device_id text,
  push_token text,
  apns_environment text,
  worker_account_id uuid,
  worker_id uuid,
  promo_sent_today integer
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_aud jsonb := coalesce(p_target_audience, '{"segment":"ALL"}'::jsonb);
  v_segment text := pg_catalog.upper(pg_catalog.btrim(coalesce(v_aud->>'segment', 'ALL')));
  v_province_ids uuid[] := array[]::uuid[];
  v_project_ids text[] := array[]::text[];
  v_vn_today date := (pg_catalog.timezone('Asia/Ho_Chi_Minh', pg_catalog.clock_timestamp()))::date;
begin
  if pg_catalog.jsonb_typeof(v_aud) <> 'object' then
    raise exception 'WORKER_NOTIF_INVALID_INPUT' using errcode = '22023';
  end if;

  if v_segment not in ('ALL', 'LOGGED_IN_ONLY', 'GUEST_ONLY', 'ACTIVE_WORKER', 'INACTIVE_WINBACK') then
    raise exception 'WORKER_NOTIF_INVALID_INPUT' using errcode = '22023';
  end if;

  if v_aud ? 'province_ids' and pg_catalog.jsonb_typeof(v_aud->'province_ids') = 'array' then
    select coalesce(array_agg(x::uuid), array[]::uuid[])
      into v_province_ids
      from pg_catalog.jsonb_array_elements_text(v_aud->'province_ids') as t(x)
     where pg_catalog.btrim(x) <> '';
  end if;

  if v_aud ? 'project_ids' and pg_catalog.jsonb_typeof(v_aud->'project_ids') = 'array' then
    select coalesce(array_agg(pg_catalog.btrim(x)), array[]::text[])
      into v_project_ids
      from pg_catalog.jsonb_array_elements_text(v_aud->'project_ids') as t(x)
     where pg_catalog.btrim(x) <> '';
  end if;

  return query
  with worker_status as (
    select distinct on (e.worker_id)
           e.worker_id,
           es.status as latest_status
      from public.direct_entries e
      left join lateral (
        select ev.status
          from public.direct_entry_employment_status_events ev
         where ev.entry_id = e.entry_id
         order by ev.effective_date desc, ev.version desc
         limit 1
      ) es on true
     where e.deleted_at is null
       and e.voided_at is null
       and e.worker_id is not null
     order by e.worker_id, e.first_work_date desc, e.created_at desc, e.entry_id desc
  ),
  today_caps as (
    select dl.device_registration_id,
           pg_catalog.count(*)::integer as sent_today
      from public.worker_notification_deliveries dl
     where dl.delivery_kind = 'CAMPAIGN'
       and dl.vn_delivery_date = v_vn_today
       and dl.status in ('PENDING', 'SENT')
     group by dl.device_registration_id
  )
  select d.device_registration_id,
         d.platform,
         d.device_id,
         d.push_token,
         d.apns_environment,
         d.worker_account_id,
         d.worker_id,
         coalesce(tc.sent_today, 0)::integer as promo_sent_today
    from public.worker_app_push_devices d
    left join worker_status ws on ws.worker_id = d.worker_id
    left join today_caps tc on tc.device_registration_id = d.device_registration_id
   where d.active = true
     and d.opt_in_promo = true
     and (
       v_segment = 'ALL'
       or (v_segment = 'LOGGED_IN_ONLY' and (d.worker_account_id is not null or d.worker_id is not null))
       or (v_segment = 'GUEST_ONLY' and d.worker_account_id is null and d.worker_id is null)
       or (v_segment = 'ACTIVE_WORKER' and d.worker_id is not null and coalesce(ws.latest_status, 'ON') = 'ON')
       or (v_segment = 'INACTIVE_WINBACK' and d.worker_id is not null and coalesce(ws.latest_status, '') = 'OFF')
     )
     and (
       pg_catalog.cardinality(v_province_ids) = 0
       or d.preferred_province_id = any(v_province_ids)
     )
     and (
       pg_catalog.cardinality(v_project_ids) = 0
       or d.last_project_id = any(v_project_ids)
     )
   order by d.last_seen_at desc, d.device_registration_id asc;
end;
$function$;

revoke all on function public.worker_notification__internal_resolve_audience_devices(jsonb)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 4: Public & Worker Device / Feed / Inbox RPCs (service_role ONLY)
-- =============================================================================

create or replace function public.worker_notification_upsert_device_v1(
  p_platform text,
  p_device_id text,
  p_push_token text,
  p_apns_environment text default 'production',
  p_app_bundle_id text default null,
  p_app_version text default null,
  p_preferred_province_id uuid default null,
  p_preferred_province_code text default null,
  p_opt_in_promo boolean default null,
  p_opt_in_personal boolean default null,
  p_auth_subject text default null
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
  v_push_token text := pg_catalog.btrim(coalesce(p_push_token, ''));
  v_apns_env text := coalesce(nullif(pg_catalog.lower(pg_catalog.btrim(coalesce(p_apns_environment, ''))), ''), 'production');
  v_bundle_id text := nullif(pg_catalog.btrim(coalesce(p_app_bundle_id, '')), '');
  v_app_version text := nullif(pg_catalog.btrim(coalesce(p_app_version, '')), '');
  v_province_id uuid := p_preferred_province_id;
  v_province_code text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_preferred_province_code, ''))), '');
  v_wa public.worker_accounts%rowtype;
  v_worker_account_id uuid := null;
  v_worker_id uuid := null;
  v_last_project_id text := null;
  v_row public.worker_app_push_devices%rowtype;
begin
  if v_platform not in ('android_fcm', 'ios_apns')
     or pg_catalog.char_length(v_device_id) not between 8 and 128
     or v_device_id ~ '[\x00-\x1F\x7F]'
     or pg_catalog.char_length(v_push_token) not between 32 and 512
     or v_push_token ~ '[\s\x00-\x1F\x7F]'
     or v_apns_env not in ('production', 'sandbox') then
    raise exception 'WORKER_NOTIF_INVALID_INPUT' using errcode = '22023';
  end if;

  if v_province_id is null and v_province_code is not null then
    select ap.province_id
      into v_province_id
      from public.administrative_provinces ap
     where pg_catalog.upper(ap.province_code) = v_province_code
       and ap.active = true
     limit 1;
  elsif v_province_id is not null then
    if not exists (select 1 from public.administrative_provinces ap where ap.province_id = v_province_id) then
      v_province_id := null;
    end if;
  end if;

  if nullif(pg_catalog.btrim(coalesce(p_auth_subject, '')), '') is not null then
    begin
      v_wa := public.worker_portal__internal_assert_worker_actor(p_auth_subject);
      v_worker_account_id := v_wa.worker_account_id;
      v_worker_id := public.worker_portal__internal_resolve_worker_id(v_wa);

      select e.project_id
        into v_last_project_id
        from public.worker_account_entry_links l
        join public.direct_entries e
          on e.entry_id = l.entry_id
         and e.deleted_at is null
         and e.voided_at is null
       where l.worker_account_id = v_wa.worker_account_id
         and l.link_state = 'VERIFIED'
       order by e.first_work_date desc, e.created_at desc, e.entry_id desc
       limit 1;
    exception
      when others then
        -- Fail-open to guest device registration if worker session is expired/invalid
        v_worker_account_id := null;
        v_worker_id := null;
        v_last_project_id := null;
    end;
  end if;

  insert into public.worker_app_push_devices (
    platform,
    device_id,
    push_token,
    apns_environment,
    app_bundle_id,
    app_version,
    worker_account_id,
    worker_id,
    preferred_province_id,
    last_project_id,
    opt_in_promo,
    opt_in_personal,
    active,
    last_seen_at
  )
  values (
    v_platform,
    v_device_id,
    v_push_token,
    v_apns_env,
    v_bundle_id,
    v_app_version,
    v_worker_account_id,
    v_worker_id,
    v_province_id,
    v_last_project_id,
    coalesce(p_opt_in_promo, true),
    coalesce(p_opt_in_personal, true),
    true,
    pg_catalog.clock_timestamp()
  )
  on conflict (platform, device_id) do update
     set push_token = excluded.push_token,
         apns_environment = excluded.apns_environment,
         app_bundle_id = coalesce(excluded.app_bundle_id, public.worker_app_push_devices.app_bundle_id),
         app_version = coalesce(excluded.app_version, public.worker_app_push_devices.app_version),
         worker_account_id = excluded.worker_account_id,
         worker_id = excluded.worker_id,
         preferred_province_id = case
           when p_preferred_province_id is not null or v_province_code is not null then excluded.preferred_province_id
           else public.worker_app_push_devices.preferred_province_id
         end,
         last_project_id = coalesce(excluded.last_project_id, public.worker_app_push_devices.last_project_id),
         opt_in_promo = coalesce(p_opt_in_promo, public.worker_app_push_devices.opt_in_promo),
         opt_in_personal = coalesce(p_opt_in_personal, public.worker_app_push_devices.opt_in_personal),
         active = true,
         last_seen_at = pg_catalog.clock_timestamp()
  returning * into v_row;

  return pg_catalog.jsonb_build_object(
    'device_registration_id', v_row.device_registration_id,
    'platform', v_row.platform,
    'device_id', v_row.device_id,
    'apns_environment', v_row.apns_environment,
    'app_bundle_id', v_row.app_bundle_id,
    'app_version', v_row.app_version,
    'is_logged_in', (v_row.worker_account_id is not null or v_row.worker_id is not null),
    'preferred_province_id', v_row.preferred_province_id,
    'last_project_id', v_row.last_project_id,
    'opt_in_promo', v_row.opt_in_promo,
    'opt_in_personal', v_row.opt_in_personal,
    'active', v_row.active,
    'last_seen_at', to_char(v_row.last_seen_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'updated_at', to_char(v_row.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
  );
end;
$function$;

revoke all on function public.worker_notification_upsert_device_v1(text, text, text, text, text, text, uuid, text, boolean, boolean, text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_notification_upsert_device_v1(text, text, text, text, text, text, uuid, text, boolean, boolean, text)
  to service_role;

create or replace function public.worker_notification_delete_device_v1(
  p_platform text,
  p_device_id text,
  p_keep_guest boolean default true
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
  v_updated integer := 0;
begin
  if v_platform not in ('android_fcm', 'ios_apns')
     or pg_catalog.char_length(v_device_id) not between 8 and 128
     or v_device_id ~ '[\x00-\x1F\x7F]' then
    raise exception 'WORKER_NOTIF_INVALID_INPUT' using errcode = '22023';
  end if;

  if coalesce(p_keep_guest, true) then
    update public.worker_app_push_devices
       set worker_account_id = null,
           worker_id = null,
           last_seen_at = pg_catalog.clock_timestamp()
     where platform = v_platform
       and device_id = v_device_id;
    get diagnostics v_updated = row_count;
  else
    update public.worker_app_push_devices
       set active = false,
           worker_account_id = null,
           worker_id = null
     where platform = v_platform
       and device_id = v_device_id;
    get diagnostics v_updated = row_count;
  end if;

  return pg_catalog.jsonb_build_object(
    'updated', (v_updated > 0),
    'keep_guest', coalesce(p_keep_guest, true),
    'platform', v_platform,
    'device_id', v_device_id
  );
end;
$function$;

revoke all on function public.worker_notification_delete_device_v1(text, text, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_notification_delete_device_v1(text, text, boolean)
  to service_role;

create or replace function public.worker_notification_deactivate_tokens_internal_v1(
  p_push_tokens text[]
)
returns integer
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_count integer := 0;
begin
  if p_push_tokens is null or pg_catalog.cardinality(p_push_tokens) = 0 then
    return 0;
  end if;

  update public.worker_app_push_devices
     set active = false
   where push_token = any(p_push_tokens)
     and active = true;

  get diagnostics v_count = row_count;
  return v_count;
end;
$function$;

revoke all on function public.worker_notification_deactivate_tokens_internal_v1(text[])
  from public, anon, authenticated, service_role;
grant execute on function public.worker_notification_deactivate_tokens_internal_v1(text[])
  to service_role;

create or replace function public.worker_notification_list_public_feed_v1(
  p_province_id uuid default null,
  p_province_code text default null,
  p_category text default null,
  p_limit integer default 20,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_limit integer := greatest(1, least(50, coalesce(p_limit, 20)));
  v_offset integer := greatest(0, least(10000, coalesce(p_offset, 0)));
  v_province_id uuid := p_province_id;
  v_province_code text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_province_code, ''))), '');
  v_category text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_category, ''))), '');
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_total integer := 0;
  v_items jsonb := '[]'::jsonb;
begin
  if v_category is not null and v_category not in ('HOT_JOB', 'BENEFIT_PROMO', 'EVENT_NEWS', 'REFERRAL_BONUS') then
    raise exception 'WORKER_NOTIF_INVALID_INPUT' using errcode = '22023';
  end if;

  if v_province_id is null and v_province_code is not null then
    select ap.province_id
      into v_province_id
      from public.administrative_provinces ap
     where pg_catalog.upper(ap.province_code) = v_province_code
     limit 1;
  end if;

  with matched as (
    select c.*
      from public.worker_notification_campaigns c
     where c.status = 'SENT'
       and (c.expires_at is null or c.expires_at > v_now)
       and (v_category is null or c.category = v_category)
       and (
         v_province_id is null
         or not (c.target_audience ? 'province_ids')
         or pg_catalog.jsonb_typeof(c.target_audience->'province_ids') <> 'array'
         or pg_catalog.jsonb_array_length(c.target_audience->'province_ids') = 0
         or (c.target_audience->'province_ids') ? (v_province_id::text)
       )
  )
  select pg_catalog.count(*)::integer into v_total from matched;

  with matched as (
    select c.*
      from public.worker_notification_campaigns c
     where c.status = 'SENT'
       and (c.expires_at is null or c.expires_at > v_now)
       and (v_category is null or c.category = v_category)
       and (
         v_province_id is null
         or not (c.target_audience ? 'province_ids')
         or pg_catalog.jsonb_typeof(c.target_audience->'province_ids') <> 'array'
         or pg_catalog.jsonb_array_length(c.target_audience->'province_ids') = 0
         or (c.target_audience->'province_ids') ? (v_province_id::text)
       )
     order by coalesce(c.sent_at, c.created_at) desc, c.campaign_id desc
     limit v_limit
    offset v_offset
  )
  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'campaign_id', m.campaign_id,
        'title', m.title,
        'body', m.body,
        'category', m.category,
        'image_url', m.image_url,
        'cta_label', m.cta_label,
        'deep_link_path', m.deep_link_path,
        'linked_post_id', m.linked_post_id,
        'sent_at', to_char(coalesce(m.sent_at, m.created_at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'expires_at', case when m.expires_at is not null then to_char(m.expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') else null end
      )
      order by coalesce(m.sent_at, m.created_at) desc, m.campaign_id desc
    ),
    '[]'::jsonb
  )
    into v_items
    from matched m;

  return pg_catalog.jsonb_build_object(
    'items', v_items,
    'total', v_total,
    'limit', v_limit,
    'offset', v_offset
  );
end;
$function$;

revoke all on function public.worker_notification_list_public_feed_v1(uuid, text, text, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_notification_list_public_feed_v1(uuid, text, text, integer, integer)
  to service_role;

create or replace function public.worker_notification_track_open_v1(
  p_campaign_id uuid,
  p_device_id text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_device_id text := pg_catalog.btrim(coalesce(p_device_id, ''));
  v_inserted integer := 0;
  v_open_count integer := 0;
begin
  if p_campaign_id is null
     or pg_catalog.char_length(v_device_id) not between 8 and 128
     or v_device_id ~ '[\x00-\x1F\x7F]' then
    raise exception 'WORKER_NOTIF_INVALID_INPUT' using errcode = '22023';
  end if;

  if not exists (select 1 from public.worker_notification_campaigns c where c.campaign_id = p_campaign_id) then
    raise exception 'WORKER_NOTIF_NOT_FOUND' using errcode = 'P0002';
  end if;

  insert into public.worker_notification_campaign_opens (campaign_id, device_id)
  values (p_campaign_id, v_device_id)
  on conflict (campaign_id, device_id) do nothing;

  get diagnostics v_inserted = row_count;

  if v_inserted > 0 then
    update public.worker_notification_campaigns
       set open_count = open_count + 1
     where campaign_id = p_campaign_id
    returning open_count into v_open_count;

    update public.worker_notification_deliveries d
       set opened_at = coalesce(d.opened_at, pg_catalog.clock_timestamp())
      from public.worker_app_push_devices dev
     where d.campaign_id = p_campaign_id
       and d.device_registration_id = dev.device_registration_id
       and dev.device_id = v_device_id;
  else
    select c.open_count into v_open_count
      from public.worker_notification_campaigns c
     where c.campaign_id = p_campaign_id;
  end if;

  return pg_catalog.jsonb_build_object(
    'campaign_id', p_campaign_id,
    'tracked', (v_inserted > 0),
    'open_count', coalesce(v_open_count, 0)
  );
end;
$function$;

revoke all on function public.worker_notification_track_open_v1(uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_notification_track_open_v1(uuid, text)
  to service_role;

create or replace function public.worker_notification_track_apply_v1(
  p_campaign_id uuid,
  p_application_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_inserted integer := 0;
  v_apply_count integer := 0;
begin
  if p_campaign_id is null or p_application_id is null then
    return pg_catalog.jsonb_build_object('tracked', false);
  end if;

  if not exists (select 1 from public.worker_notification_campaigns c where c.campaign_id = p_campaign_id)
     or not exists (select 1 from public.recruitment_job_applications a where a.application_id = p_application_id) then
    return pg_catalog.jsonb_build_object('tracked', false);
  end if;

  insert into public.worker_notification_campaign_applies (campaign_id, application_id)
  values (p_campaign_id, p_application_id)
  on conflict (campaign_id, application_id) do nothing;

  get diagnostics v_inserted = row_count;

  if v_inserted > 0 then
    update public.worker_notification_campaigns
       set apply_count = apply_count + 1
     where campaign_id = p_campaign_id
    returning apply_count into v_apply_count;
  else
    select c.apply_count into v_apply_count
      from public.worker_notification_campaigns c
     where c.campaign_id = p_campaign_id;
  end if;

  return pg_catalog.jsonb_build_object(
    'campaign_id', p_campaign_id,
    'application_id', p_application_id,
    'tracked', (v_inserted > 0),
    'apply_count', coalesce(v_apply_count, 0)
  );
end;
$function$;

revoke all on function public.worker_notification_track_apply_v1(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_notification_track_apply_v1(uuid, uuid)
  to service_role;

create or replace function public.worker_notification_list_worker_inbox_v1(
  p_auth_subject text,
  p_unread_only boolean default false,
  p_limit integer default 20,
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
  v_worker_id uuid;
  v_limit integer := greatest(1, least(50, coalesce(p_limit, 20)));
  v_offset integer := greatest(0, least(10000, coalesce(p_offset, 0)));
  v_unread_only boolean := coalesce(p_unread_only, false);
  v_total integer := 0;
  v_unread_count integer := 0;
  v_items jsonb := '[]'::jsonb;
begin
  v_wa := public.worker_portal__internal_assert_worker_actor(p_auth_subject);
  v_worker_id := public.worker_portal__internal_resolve_worker_id(v_wa);

  select pg_catalog.count(*)::integer,
         pg_catalog.count(*) filter (where n.read_at is null)::integer
    into v_total, v_unread_count
    from public.worker_notifications n
   where (
           n.worker_account_id = v_wa.worker_account_id
           or (v_worker_id is not null and n.worker_id = v_worker_id)
         )
     and (not v_unread_only or n.read_at is null);

  if v_unread_only then
    select pg_catalog.count(*)::integer
      into v_unread_count
      from public.worker_notifications n
     where (
             n.worker_account_id = v_wa.worker_account_id
             or (v_worker_id is not null and n.worker_id = v_worker_id)
           )
       and n.read_at is null;
  end if;

  with page_rows as (
    select n.*
      from public.worker_notifications n
     where (
             n.worker_account_id = v_wa.worker_account_id
             or (v_worker_id is not null and n.worker_id = v_worker_id)
           )
       and (not v_unread_only or n.read_at is null)
     order by n.created_at desc, n.notification_id desc
     limit v_limit
    offset v_offset
  )
  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'notification_id', r.notification_id,
        'event_type', r.event_type,
        'title', r.title,
        'body', r.body,
        'deep_link_path', r.deep_link_path,
        'metadata', r.metadata,
        'read_at', case when r.read_at is not null then to_char(r.read_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') else null end,
        'is_read', (r.read_at is not null),
        'created_at', to_char(r.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      )
      order by r.created_at desc, r.notification_id desc
    ),
    '[]'::jsonb
  )
    into v_items
    from page_rows r;

  return pg_catalog.jsonb_build_object(
    'items', v_items,
    'unread_count', coalesce(v_unread_count, 0),
    'total', coalesce(v_total, 0),
    'limit', v_limit,
    'offset', v_offset
  );
end;
$function$;

revoke all on function public.worker_notification_list_worker_inbox_v1(text, boolean, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_notification_list_worker_inbox_v1(text, boolean, integer, integer)
  to service_role;

create or replace function public.worker_notification_mark_read_v1(
  p_auth_subject text,
  p_notification_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_wa public.worker_accounts%rowtype;
  v_worker_id uuid;
  v_read_at timestamptz;
  v_unread_count integer := 0;
begin
  if p_notification_id is null then
    raise exception 'WORKER_NOTIF_INVALID_INPUT' using errcode = '22023';
  end if;

  v_wa := public.worker_portal__internal_assert_worker_actor(p_auth_subject);
  v_worker_id := public.worker_portal__internal_resolve_worker_id(v_wa);

  update public.worker_notifications n
     set read_at = coalesce(n.read_at, pg_catalog.clock_timestamp())
   where n.notification_id = p_notification_id
     and (
       n.worker_account_id = v_wa.worker_account_id
       or (v_worker_id is not null and n.worker_id = v_worker_id)
     )
  returning n.read_at into v_read_at;

  if not found then
    raise exception 'WORKER_NOTIF_NOT_FOUND' using errcode = 'P0002';
  end if;

  select pg_catalog.count(*)::integer
    into v_unread_count
    from public.worker_notifications n
   where (
           n.worker_account_id = v_wa.worker_account_id
           or (v_worker_id is not null and n.worker_id = v_worker_id)
         )
     and n.read_at is null;

  return pg_catalog.jsonb_build_object(
    'notification_id', p_notification_id,
    'read_at', to_char(v_read_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'unread_count', coalesce(v_unread_count, 0)
  );
end;
$function$;

revoke all on function public.worker_notification_mark_read_v1(text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_notification_mark_read_v1(text, uuid)
  to service_role;

create or replace function public.worker_notification_mark_all_read_v1(
  p_auth_subject text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_wa public.worker_accounts%rowtype;
  v_worker_id uuid;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_marked integer := 0;
begin
  v_wa := public.worker_portal__internal_assert_worker_actor(p_auth_subject);
  v_worker_id := public.worker_portal__internal_resolve_worker_id(v_wa);

  update public.worker_notifications n
     set read_at = v_now
   where (
           n.worker_account_id = v_wa.worker_account_id
           or (v_worker_id is not null and n.worker_id = v_worker_id)
         )
     and n.read_at is null;

  get diagnostics v_marked = row_count;

  return pg_catalog.jsonb_build_object(
    'marked_count', v_marked,
    'unread_count', 0,
    'read_at', to_char(v_now at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
  );
end;
$function$;

revoke all on function public.worker_notification_mark_all_read_v1(text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_notification_mark_all_read_v1(text)
  to service_role;

-- =============================================================================
-- SECTION 5: BI Admin CMS RPCs (service_role ONLY, Vietnamese Fold Search)
-- =============================================================================

create or replace function public.worker_notification_admin_list_campaigns_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_q text default null,
  p_status text default null,
  p_category text default null,
  p_limit integer default 20,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_q_folded text := nullif(public.worker_identity_fold_vietnamese(p_q), '');
  v_status text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_status, ''))), '');
  v_category text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_category, ''))), '');
  v_limit integer := greatest(1, least(100, coalesce(p_limit, 20)));
  v_offset integer := greatest(0, least(100000, coalesce(p_offset, 0)));
  v_total integer := 0;
  v_items jsonb := '[]'::jsonb;
  v_summary jsonb;
begin
  perform public.worker_notification__internal_assert_admin_actor(p_auth_subject, p_app_user_id);

  if v_status is not null and v_status not in ('DRAFT', 'SCHEDULED', 'SENDING', 'SENT', 'FAILED', 'CANCELLED') then
    raise exception 'WORKER_NOTIF_INVALID_INPUT' using errcode = '22023';
  end if;

  if v_category is not null and v_category not in ('HOT_JOB', 'BENEFIT_PROMO', 'EVENT_NEWS', 'REFERRAL_BONUS') then
    raise exception 'WORKER_NOTIF_INVALID_INPUT' using errcode = '22023';
  end if;

  select pg_catalog.count(*)::integer
    into v_total
    from public.worker_notification_campaigns c
   where (v_status is null or c.status = v_status)
     and (v_category is null or c.category = v_category)
     and (
       v_q_folded is null
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(c.title), v_q_folded) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(c.body), v_q_folded) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(c.deep_link_path), v_q_folded) > 0
     );

  select pg_catalog.jsonb_build_object(
    'total_campaigns', pg_catalog.count(*)::integer,
    'sent_campaigns', pg_catalog.count(*) filter (where c.status = 'SENT')::integer,
    'scheduled_campaigns', pg_catalog.count(*) filter (where c.status = 'SCHEDULED')::integer,
    'draft_campaigns', pg_catalog.count(*) filter (where c.status = 'DRAFT')::integer,
    'total_sent_deliveries', coalesce(pg_catalog.sum(c.sent_count), 0)::bigint,
    'total_opens', coalesce(pg_catalog.sum(c.open_count), 0)::bigint,
    'total_applies', coalesce(pg_catalog.sum(c.apply_count), 0)::bigint
  )
    into v_summary
    from public.worker_notification_campaigns c;

  with page_rows as (
    select c.*
      from public.worker_notification_campaigns c
     where (v_status is null or c.status = v_status)
       and (v_category is null or c.category = v_category)
       and (
         v_q_folded is null
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(c.title), v_q_folded) > 0
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(c.body), v_q_folded) > 0
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(c.deep_link_path), v_q_folded) > 0
       )
     order by c.created_at desc, c.campaign_id desc
     limit v_limit
    offset v_offset
  )
  select coalesce(
    pg_catalog.jsonb_agg(
      public.worker_notification__internal_project_campaign(r)
      order by r.created_at desc, r.campaign_id desc
    ),
    '[]'::jsonb
  )
    into v_items
    from page_rows r;

  return pg_catalog.jsonb_build_object(
    'items', v_items,
    'summary', v_summary,
    'total', v_total,
    'limit', v_limit,
    'offset', v_offset
  );
end;
$function$;

revoke all on function public.worker_notification_admin_list_campaigns_v1(uuid, uuid, text, text, text, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_notification_admin_list_campaigns_v1(uuid, uuid, text, text, text, integer, integer)
  to service_role;

create or replace function public.worker_notification_admin_get_campaign_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_campaign_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_row public.worker_notification_campaigns%rowtype;
begin
  perform public.worker_notification__internal_assert_admin_actor(p_auth_subject, p_app_user_id);

  if p_campaign_id is null then
    raise exception 'WORKER_NOTIF_INVALID_INPUT' using errcode = '22023';
  end if;

  select c.*
    into v_row
    from public.worker_notification_campaigns c
   where c.campaign_id = p_campaign_id;

  if not found then
    raise exception 'WORKER_NOTIF_NOT_FOUND' using errcode = 'P0002';
  end if;

  return public.worker_notification__internal_project_campaign(v_row);
end;
$function$;

revoke all on function public.worker_notification_admin_get_campaign_v1(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_notification_admin_get_campaign_v1(uuid, uuid, uuid)
  to service_role;

create or replace function public.worker_notification_admin_create_campaign_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_payload jsonb,
  p_idempotency_key text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_idem text := pg_catalog.btrim(coalesce(p_idempotency_key, ''));
  v_existing public.worker_notification_campaigns%rowtype;
  v_title text;
  v_body text;
  v_category text;
  v_image_url text;
  v_cta_label text;
  v_deep_link text;
  v_linked_post_id uuid := null;
  v_target_audience jsonb;
  v_scheduled_at timestamptz := null;
  v_expires_at timestamptz := null;
  v_created public.worker_notification_campaigns%rowtype;
begin
  perform public.worker_notification__internal_assert_admin_actor(p_auth_subject, p_app_user_id);

  if p_payload is null or pg_catalog.jsonb_typeof(p_payload) <> 'object' then
    raise exception 'WORKER_NOTIF_INVALID_INPUT' using errcode = '22023';
  end if;

  if pg_catalog.char_length(v_idem) not between 8 and 128
     or v_idem !~ '^[A-Za-z0-9._:-]+$' then
    raise exception 'WORKER_NOTIF_INVALID_IDEMPOTENCY' using errcode = '22023';
  end if;

  select c.*
    into v_existing
    from public.worker_notification_campaigns c
   where c.idempotency_key = v_idem;

  if found then
    return pg_catalog.jsonb_build_object(
      'replayed', true,
      'campaign', public.worker_notification__internal_project_campaign(v_existing)
    );
  end if;

  v_title := pg_catalog.btrim(coalesce(p_payload->>'title', ''));
  v_body := pg_catalog.btrim(coalesce(p_payload->>'body', ''));
  v_category := pg_catalog.upper(pg_catalog.btrim(coalesce(p_payload->>'category', 'HOT_JOB')));
  v_image_url := nullif(pg_catalog.btrim(coalesce(p_payload->>'image_url', '')), '');
  v_cta_label := nullif(pg_catalog.btrim(coalesce(p_payload->>'cta_label', '')), '');
  v_deep_link := pg_catalog.btrim(coalesce(p_payload->>'deep_link_path', '/viec-lam'));
  v_target_audience := coalesce(p_payload->'target_audience', '{"segment":"ALL"}'::jsonb);

  if nullif(pg_catalog.btrim(coalesce(p_payload->>'linked_post_id', '')), '') is not null then
    v_linked_post_id := (pg_catalog.btrim(p_payload->>'linked_post_id'))::uuid;
  end if;

  if nullif(pg_catalog.btrim(coalesce(p_payload->>'scheduled_at', '')), '') is not null then
    v_scheduled_at := (pg_catalog.btrim(p_payload->>'scheduled_at'))::timestamptz;
  end if;

  if nullif(pg_catalog.btrim(coalesce(p_payload->>'expires_at', '')), '') is not null then
    v_expires_at := (pg_catalog.btrim(p_payload->>'expires_at'))::timestamptz;
  end if;

  if not public.worker_notification__internal_is_valid_deep_link(v_deep_link) then
    raise exception 'WORKER_NOTIF_INVALID_DEEP_LINK' using errcode = '22023';
  end if;

  if pg_catalog.char_length(v_title) not between 2 and 120
     or pg_catalog.char_length(v_body) not between 2 and 500
     or v_category not in ('HOT_JOB', 'BENEFIT_PROMO', 'EVENT_NEWS', 'REFERRAL_BONUS')
     or pg_catalog.jsonb_typeof(v_target_audience) <> 'object' then
    raise exception 'WORKER_NOTIF_INVALID_INPUT' using errcode = '22023';
  end if;

  insert into public.worker_notification_campaigns (
    title,
    body,
    category,
    image_url,
    cta_label,
    deep_link_path,
    linked_post_id,
    target_audience,
    status,
    scheduled_at,
    expires_at,
    idempotency_key,
    created_by_app_user_id,
    updated_by_app_user_id
  )
  values (
    v_title,
    v_body,
    v_category,
    v_image_url,
    v_cta_label,
    v_deep_link,
    v_linked_post_id,
    v_target_audience,
    'DRAFT',
    v_scheduled_at,
    v_expires_at,
    v_idem,
    p_app_user_id,
    p_app_user_id
  )
  returning * into v_created;

  return pg_catalog.jsonb_build_object(
    'replayed', false,
    'campaign', public.worker_notification__internal_project_campaign(v_created)
  );
end;
$function$;

revoke all on function public.worker_notification_admin_create_campaign_v1(uuid, uuid, jsonb, text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_notification_admin_create_campaign_v1(uuid, uuid, jsonb, text)
  to service_role;

create or replace function public.worker_notification_admin_update_campaign_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_campaign_id uuid,
  p_expected_version integer,
  p_payload jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_cur public.worker_notification_campaigns%rowtype;
  v_title text;
  v_body text;
  v_category text;
  v_image_url text;
  v_cta_label text;
  v_deep_link text;
  v_linked_post_id uuid;
  v_target_audience jsonb;
  v_scheduled_at timestamptz;
  v_expires_at timestamptz;
  v_updated public.worker_notification_campaigns%rowtype;
begin
  perform public.worker_notification__internal_assert_admin_actor(p_auth_subject, p_app_user_id);

  if p_campaign_id is null
     or p_expected_version is null
     or p_expected_version < 1
     or p_payload is null
     or pg_catalog.jsonb_typeof(p_payload) <> 'object' then
    raise exception 'WORKER_NOTIF_INVALID_INPUT' using errcode = '22023';
  end if;

  select c.*
    into v_cur
    from public.worker_notification_campaigns c
   where c.campaign_id = p_campaign_id
     for update;

  if not found then
    raise exception 'WORKER_NOTIF_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_cur.version <> p_expected_version then
    raise exception 'WORKER_NOTIF_VERSION_CONFLICT' using errcode = 'PT409';
  end if;

  if v_cur.status not in ('DRAFT', 'SCHEDULED') then
    raise exception 'WORKER_NOTIF_STATE_CONFLICT' using errcode = 'PT409';
  end if;

  v_title := case when p_payload ? 'title' then pg_catalog.btrim(coalesce(p_payload->>'title', '')) else v_cur.title end;
  v_body := case when p_payload ? 'body' then pg_catalog.btrim(coalesce(p_payload->>'body', '')) else v_cur.body end;
  v_category := case when p_payload ? 'category' then pg_catalog.upper(pg_catalog.btrim(coalesce(p_payload->>'category', ''))) else v_cur.category end;
  v_image_url := case when p_payload ? 'image_url' then nullif(pg_catalog.btrim(coalesce(p_payload->>'image_url', '')), '') else v_cur.image_url end;
  v_cta_label := case when p_payload ? 'cta_label' then nullif(pg_catalog.btrim(coalesce(p_payload->>'cta_label', '')), '') else v_cur.cta_label end;
  v_deep_link := case when p_payload ? 'deep_link_path' then pg_catalog.btrim(coalesce(p_payload->>'deep_link_path', '')) else v_cur.deep_link_path end;
  v_linked_post_id := case
    when p_payload ? 'linked_post_id' then nullif(pg_catalog.btrim(coalesce(p_payload->>'linked_post_id', '')), '')::uuid
    else v_cur.linked_post_id
  end;
  v_target_audience := case when p_payload ? 'target_audience' then coalesce(p_payload->'target_audience', '{"segment":"ALL"}'::jsonb) else v_cur.target_audience end;
  v_scheduled_at := case
    when p_payload ? 'scheduled_at' then nullif(pg_catalog.btrim(coalesce(p_payload->>'scheduled_at', '')), '')::timestamptz
    else v_cur.scheduled_at
  end;
  v_expires_at := case
    when p_payload ? 'expires_at' then nullif(pg_catalog.btrim(coalesce(p_payload->>'expires_at', '')), '')::timestamptz
    else v_cur.expires_at
  end;

  if not public.worker_notification__internal_is_valid_deep_link(v_deep_link) then
    raise exception 'WORKER_NOTIF_INVALID_DEEP_LINK' using errcode = '22023';
  end if;

  if pg_catalog.char_length(v_title) not between 2 and 120
     or pg_catalog.char_length(v_body) not between 2 and 500
     or v_category not in ('HOT_JOB', 'BENEFIT_PROMO', 'EVENT_NEWS', 'REFERRAL_BONUS')
     or pg_catalog.jsonb_typeof(v_target_audience) <> 'object' then
    raise exception 'WORKER_NOTIF_INVALID_INPUT' using errcode = '22023';
  end if;

  update public.worker_notification_campaigns
     set title = v_title,
         body = v_body,
         category = v_category,
         image_url = v_image_url,
         cta_label = v_cta_label,
         deep_link_path = v_deep_link,
         linked_post_id = v_linked_post_id,
         target_audience = v_target_audience,
         scheduled_at = v_scheduled_at,
         expires_at = v_expires_at,
         updated_by_app_user_id = p_app_user_id,
         version = version + 1
   where campaign_id = p_campaign_id
  returning * into v_updated;

  return public.worker_notification__internal_project_campaign(v_updated);
end;
$function$;

revoke all on function public.worker_notification_admin_update_campaign_v1(uuid, uuid, uuid, integer, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_notification_admin_update_campaign_v1(uuid, uuid, uuid, integer, jsonb)
  to service_role;

create or replace function public.worker_notification_admin_estimate_audience_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_target_audience jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_total integer := 0;
  v_android integer := 0;
  v_ios integer := 0;
  v_capped integer := 0;
  v_eligible integer := 0;
  v_eligible_android integer := 0;
  v_eligible_ios integer := 0;
begin
  perform public.worker_notification__internal_assert_admin_actor(p_auth_subject, p_app_user_id);

  select pg_catalog.count(*)::integer,
         pg_catalog.count(*) filter (where a.platform = 'android_fcm')::integer,
         pg_catalog.count(*) filter (where a.platform = 'ios_apns')::integer,
         pg_catalog.count(*) filter (where a.promo_sent_today >= 2)::integer,
         pg_catalog.count(*) filter (where a.promo_sent_today < 2)::integer,
         pg_catalog.count(*) filter (where a.promo_sent_today < 2 and a.platform = 'android_fcm')::integer,
         pg_catalog.count(*) filter (where a.promo_sent_today < 2 and a.platform = 'ios_apns')::integer
    into v_total, v_android, v_ios, v_capped, v_eligible, v_eligible_android, v_eligible_ios
    from public.worker_notification__internal_resolve_audience_devices(p_target_audience) a;

  return pg_catalog.jsonb_build_object(
    'total_devices', coalesce(v_total, 0),
    'android_count', coalesce(v_android, 0),
    'ios_count', coalesce(v_ios, 0),
    'capped_today_count', coalesce(v_capped, 0),
    'eligible_count', coalesce(v_eligible, 0),
    'eligible_android_count', coalesce(v_eligible_android, 0),
    'eligible_ios_count', coalesce(v_eligible_ios, 0)
  );
end;
$function$;

revoke all on function public.worker_notification_admin_estimate_audience_v1(uuid, uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_notification_admin_estimate_audience_v1(uuid, uuid, jsonb)
  to service_role;

create or replace function public.worker_notification_admin_publish_campaign_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_campaign_id uuid,
  p_expected_version integer,
  p_scheduled_at timestamptz default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_vn_today date := (pg_catalog.timezone('Asia/Ho_Chi_Minh', v_now))::date;
  v_cur public.worker_notification_campaigns%rowtype;
  v_updated public.worker_notification_campaigns%rowtype;
  v_enqueued integer := 0;
  v_skipped_cap integer := 0;
begin
  perform public.worker_notification__internal_assert_admin_actor(p_auth_subject, p_app_user_id);

  if p_campaign_id is null or p_expected_version is null or p_expected_version < 1 then
    raise exception 'WORKER_NOTIF_INVALID_INPUT' using errcode = '22023';
  end if;

  select c.*
    into v_cur
    from public.worker_notification_campaigns c
   where c.campaign_id = p_campaign_id
     for update;

  if not found then
    raise exception 'WORKER_NOTIF_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_cur.version <> p_expected_version then
    raise exception 'WORKER_NOTIF_VERSION_CONFLICT' using errcode = 'PT409';
  end if;

  if v_cur.status not in ('DRAFT', 'SCHEDULED') then
    raise exception 'WORKER_NOTIF_STATE_CONFLICT' using errcode = 'PT409';
  end if;

  if p_scheduled_at is not null and p_scheduled_at > v_now + interval '30 seconds' then
    update public.worker_notification_campaigns
       set status = 'SCHEDULED',
           scheduled_at = p_scheduled_at,
           updated_by_app_user_id = p_app_user_id,
           version = version + 1
     where campaign_id = p_campaign_id
    returning * into v_updated;

    return pg_catalog.jsonb_build_object(
      'mode', 'SCHEDULED',
      'enqueued_count', 0,
      'skipped_cap_count', 0,
      'campaign', public.worker_notification__internal_project_campaign(v_updated)
    );
  end if;

  -- Immediate send: enqueue eligible devices (frequency cap: max 2 promo/day/device)
  with audience as (
    select *
      from public.worker_notification__internal_resolve_audience_devices(v_cur.target_audience)
  ),
  inserted_pending as (
    insert into public.worker_notification_deliveries (
      delivery_kind,
      campaign_id,
      device_registration_id,
      platform,
      status,
      vn_delivery_date
    )
    select 'CAMPAIGN',
           p_campaign_id,
           a.device_registration_id,
           a.platform,
           'PENDING',
           v_vn_today
      from audience a
     where a.promo_sent_today < 2
    on conflict (campaign_id, device_registration_id) where campaign_id is not null do nothing
    returning delivery_id
  ),
  inserted_capped as (
    insert into public.worker_notification_deliveries (
      delivery_kind,
      campaign_id,
      device_registration_id,
      platform,
      status,
      error_reason,
      vn_delivery_date
    )
    select 'CAMPAIGN',
           p_campaign_id,
           a.device_registration_id,
           a.platform,
           'SKIPPED_CAP',
           'DAILY_PROMO_CAP_REACHED',
           v_vn_today
      from audience a
     where a.promo_sent_today >= 2
    on conflict (campaign_id, device_registration_id) where campaign_id is not null do nothing
    returning delivery_id
  )
  select (select pg_catalog.count(*)::integer from inserted_pending),
         (select pg_catalog.count(*)::integer from inserted_capped)
    into v_enqueued, v_skipped_cap;

  update public.worker_notification_campaigns
     set status = case when v_enqueued > 0 then 'SENDING' else 'SENT' end,
         scheduled_at = null,
         sent_at = case when v_enqueued > 0 then sent_at else v_now end,
         target_count = v_enqueued,
         updated_by_app_user_id = p_app_user_id,
         version = version + 1
   where campaign_id = p_campaign_id
  returning * into v_updated;

  return pg_catalog.jsonb_build_object(
    'mode', case when v_enqueued > 0 then 'SENDING' else 'SENT_ZERO_TARGETS' end,
    'enqueued_count', v_enqueued,
    'skipped_cap_count', v_skipped_cap,
    'campaign', public.worker_notification__internal_project_campaign(v_updated)
  );
end;
$function$;

revoke all on function public.worker_notification_admin_publish_campaign_v1(uuid, uuid, uuid, integer, timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_notification_admin_publish_campaign_v1(uuid, uuid, uuid, integer, timestamptz)
  to service_role;

create or replace function public.worker_notification_admin_cancel_campaign_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_campaign_id uuid,
  p_expected_version integer
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_cur public.worker_notification_campaigns%rowtype;
  v_updated public.worker_notification_campaigns%rowtype;
begin
  perform public.worker_notification__internal_assert_admin_actor(p_auth_subject, p_app_user_id);

  if p_campaign_id is null or p_expected_version is null or p_expected_version < 1 then
    raise exception 'WORKER_NOTIF_INVALID_INPUT' using errcode = '22023';
  end if;

  select c.*
    into v_cur
    from public.worker_notification_campaigns c
   where c.campaign_id = p_campaign_id
     for update;

  if not found then
    raise exception 'WORKER_NOTIF_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_cur.version <> p_expected_version then
    raise exception 'WORKER_NOTIF_VERSION_CONFLICT' using errcode = 'PT409';
  end if;

  if v_cur.status not in ('DRAFT', 'SCHEDULED') then
    raise exception 'WORKER_NOTIF_STATE_CONFLICT' using errcode = 'PT409';
  end if;

  update public.worker_notification_campaigns
     set status = 'CANCELLED',
         cancelled_at = pg_catalog.clock_timestamp(),
         cancelled_by_app_user_id = p_app_user_id,
         updated_by_app_user_id = p_app_user_id,
         version = version + 1
   where campaign_id = p_campaign_id
  returning * into v_updated;

  return public.worker_notification__internal_project_campaign(v_updated);
end;
$function$;

revoke all on function public.worker_notification_admin_cancel_campaign_v1(uuid, uuid, uuid, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_notification_admin_cancel_campaign_v1(uuid, uuid, uuid, integer)
  to service_role;

create or replace function public.worker_notification_admin_search_hot_jobs_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_q text default null,
  p_province_id uuid default null,
  p_limit integer default 20
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_q_folded text := nullif(public.worker_identity_fold_vietnamese(p_q), '');
  v_limit integer := greatest(1, least(50, coalesce(p_limit, 20)));
  v_items jsonb := '[]'::jsonb;
begin
  perform public.worker_notification__internal_assert_admin_actor(p_auth_subject, p_app_user_id);

  with jobs as (
    select b.brief_id,
           b.project_id,
           b.customer_name,
           b.manufacturing_industry,
           b.job_description,
           b.average_income_min_vnd,
           b.average_income_max_vnd,
           b.base_salary_vnd,
           b.attendance_bonus_vnd,
           b.other_benefits,
           b.expected_headcount,
           b.updated_at,
           ip.industrial_park_id,
           ip.display_name as industrial_park_name,
           ap.province_id,
           ap.province_code,
           ap.display_name as province_name,
           s.alias_slug as public_slug,
           (
             select '/api/public/project-photos/' || pp.photo_id::text
               from public.project_media_photos pp
               join public.project_media_albums pa
                 on pa.album_id = pp.album_id
                and pa.project_id = pp.project_id
              where pp.project_id = b.project_id
                and pa.is_public = true
                and pa.archived_at is null
                and pp.deleted_at is null
              order by pp.is_cover desc, pa.sort_order asc, pp.sort_order asc, pp.created_at desc
              limit 1
           ) as cover_image_url
      from public.recruitment_project_briefs b
      join public.industrial_parks ip
        on ip.industrial_park_id = b.industrial_park_id
      join public.administrative_provinces ap
        on ap.province_id = ip.province_id
      join public.recruitment_project_brief_slug_aliases s
        on s.brief_id = b.brief_id
       and s.is_canonical = true
     where b.status = 'PUBLISHED'
       and (p_province_id is null or ap.province_id = p_province_id)
       and (
         v_q_folded is null
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(b.customer_name), v_q_folded) > 0
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(b.manufacturing_industry, '')), v_q_folded) > 0
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(b.job_description), v_q_folded) > 0
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(ip.display_name), v_q_folded) > 0
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(ap.display_name), v_q_folded) > 0
       )
     order by b.updated_at desc, b.brief_id desc
     limit v_limit
  )
  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'brief_id', j.brief_id,
        'project_id', j.project_id,
        'customer_name', j.customer_name,
        'manufacturing_industry', j.manufacturing_industry,
        'job_description', j.job_description,
        'province_id', j.province_id,
        'province_code', j.province_code,
        'province_name', j.province_name,
        'industrial_park_name', j.industrial_park_name,
        'public_slug', j.public_slug,
        'deep_link_path', '/viec-lam/' || j.public_slug,
        'cover_image_url', j.cover_image_url,
        'average_income_min_vnd', j.average_income_min_vnd,
        'average_income_max_vnd', j.average_income_max_vnd,
        'base_salary_vnd', j.base_salary_vnd,
        'attendance_bonus_vnd', j.attendance_bonus_vnd,
        'other_benefits', j.other_benefits,
        'expected_headcount', j.expected_headcount
      )
      order by j.updated_at desc, j.brief_id desc
    ),
    '[]'::jsonb
  )
    into v_items
    from jobs j;

  return pg_catalog.jsonb_build_object('items', v_items);
end;
$function$;

revoke all on function public.worker_notification_admin_search_hot_jobs_v1(uuid, uuid, text, uuid, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_notification_admin_search_hot_jobs_v1(uuid, uuid, text, uuid, integer)
  to service_role;

create or replace function public.worker_notification_admin_list_filter_options_v1(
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
  v_provinces jsonb := '[]'::jsonb;
  v_projects jsonb := '[]'::jsonb;
begin
  perform public.worker_notification__internal_assert_admin_actor(p_auth_subject, p_app_user_id);

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'province_id', ap.province_id,
        'code', ap.province_code,
        'province_code', ap.province_code,
        'display_name', ap.display_name
      )
      order by ap.display_name asc, ap.province_code asc
    ),
    '[]'::jsonb
  )
    into v_provinces
    from public.administrative_provinces ap
   where ap.active = true;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'project_id', pr.project_id,
        'display_name', pr.display_name
      )
      order by pr.display_name asc, pr.project_id asc
    ),
    '[]'::jsonb
  )
    into v_projects
    from public.direct_entry_projects pr;

  return pg_catalog.jsonb_build_object(
    'provinces', v_provinces,
    'projects', v_projects
  );
end;
$function$;

revoke all on function public.worker_notification_admin_list_filter_options_v1(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_notification_admin_list_filter_options_v1(uuid, uuid)
  to service_role;

create or replace function public.worker_notification_list_test_devices_internal_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_device_id text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_device_id text := nullif(pg_catalog.btrim(coalesce(p_device_id, '')), '');
  v_items jsonb := '[]'::jsonb;
begin
  perform public.worker_notification__internal_assert_admin_actor(p_auth_subject, p_app_user_id);

  if v_device_id is not null then
    select coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'device_registration_id', d.device_registration_id,
          'platform', d.platform,
          'device_id', d.device_id,
          'push_token', d.push_token,
          'apns_environment', d.apns_environment
        )
      ),
      '[]'::jsonb
    )
      into v_items
      from public.worker_app_push_devices d
     where d.device_id = v_device_id
       and d.active = true;
  else
    -- Fallback to admin's own registered BI/mobile devices if matching push_token exists in worker_app_push_devices,
    -- otherwise return active worker_app_push_devices matching admin's app_user_id's linked worker_account if any.
    select coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'device_registration_id', d.device_registration_id,
          'platform', d.platform,
          'device_id', d.device_id,
          'push_token', d.push_token,
          'apns_environment', d.apns_environment
        )
      ),
      '[]'::jsonb
    )
      into v_items
      from public.worker_app_push_devices d
     where d.active = true
       and (
         d.device_id in (
           select upd.device_id
             from public.user_push_devices upd
            where upd.app_user_id = p_app_user_id
              and upd.active = true
         )
         or d.worker_account_id in (
           select wa.worker_account_id
             from public.worker_accounts wa
            where wa.app_user_id = p_app_user_id
         )
       );
  end if;

  return pg_catalog.jsonb_build_object('devices', v_items);
end;
$function$;

revoke all on function public.worker_notification_list_test_devices_internal_v1(uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_notification_list_test_devices_internal_v1(uuid, uuid, text)
  to service_role;

-- =============================================================================
-- SECTION 6: Batch Dispatcher & Personal Auto-Push Internal RPCs (service_role)
-- =============================================================================

create or replace function public.worker_notification_claim_delivery_chunk_internal_v1(
  p_campaign_id uuid,
  p_chunk_size integer default 500
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_chunk integer := greatest(1, least(500, coalesce(p_chunk_size, 500)));
  v_campaign public.worker_notification_campaigns%rowtype;
  v_deliveries jsonb := '[]'::jsonb;
  v_remaining integer := 0;
begin
  if p_campaign_id is null then
    raise exception 'WORKER_NOTIF_INVALID_INPUT' using errcode = '22023';
  end if;

  select c.*
    into v_campaign
    from public.worker_notification_campaigns c
   where c.campaign_id = p_campaign_id;

  if not found then
    raise exception 'WORKER_NOTIF_NOT_FOUND' using errcode = 'P0002';
  end if;

  with picked as (
    select dl.delivery_id,
           dl.device_registration_id,
           dl.platform,
           dev.device_id,
           dev.push_token,
           dev.apns_environment
      from public.worker_notification_deliveries dl
      join public.worker_app_push_devices dev
        on dev.device_registration_id = dl.device_registration_id
     where dl.campaign_id = p_campaign_id
       and dl.status = 'PENDING'
     order by dl.created_at asc, dl.delivery_id asc
     limit v_chunk
     for update of dl skip locked
  ),
  bumped as (
    update public.worker_notification_deliveries dl
       set attempt_count = dl.attempt_count + 1
      from picked p
     where dl.delivery_id = p.delivery_id
    returning dl.delivery_id
  )
  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'delivery_id', p.delivery_id,
        'device_registration_id', p.device_registration_id,
        'platform', p.platform,
        'device_id', p.device_id,
        'push_token', p.push_token,
        'apns_environment', p.apns_environment
      )
    ),
    '[]'::jsonb
  )
    into v_deliveries
    from picked p;

  select pg_catalog.count(*)::integer
    into v_remaining
    from public.worker_notification_deliveries dl
   where dl.campaign_id = p_campaign_id
     and dl.status = 'PENDING';

  return pg_catalog.jsonb_build_object(
    'campaign', public.worker_notification__internal_project_campaign(v_campaign),
    'deliveries', v_deliveries,
    'remaining_pending', v_remaining
  );
end;
$function$;

revoke all on function public.worker_notification_claim_delivery_chunk_internal_v1(uuid, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_notification_claim_delivery_chunk_internal_v1(uuid, integer)
  to service_role;

create or replace function public.worker_notification_record_delivery_results_internal_v1(
  p_campaign_id uuid,
  p_results jsonb,
  p_finalize_if_done boolean default true
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_item jsonb;
  v_delivery_id uuid;
  v_status text;
  v_provider_status integer;
  v_error_reason text;
  v_dead_tokens text[] := array[]::text[];
  v_pending_left integer := 0;
  v_sent_total integer := 0;
  v_failed_total integer := 0;
  v_campaign public.worker_notification_campaigns%rowtype;
begin
  if p_campaign_id is null or p_results is null or pg_catalog.jsonb_typeof(p_results) <> 'array' then
    raise exception 'WORKER_NOTIF_INVALID_INPUT' using errcode = '22023';
  end if;

  for v_item in select * from pg_catalog.jsonb_array_elements(p_results)
  loop
    v_delivery_id := (v_item->>'delivery_id')::uuid;
    v_status := pg_catalog.upper(pg_catalog.btrim(coalesce(v_item->>'status', 'FAILED')));
    v_provider_status := nullif(v_item->>'provider_status', '')::integer;
    v_error_reason := left(nullif(pg_catalog.btrim(coalesce(v_item->>'error_reason', '')), ''), 300);

    if v_status not in ('SENT', 'FAILED', 'INVALID_TOKEN') then
      v_status := 'FAILED';
    end if;

    update public.worker_notification_deliveries
       set status = v_status,
           provider_status = v_provider_status,
           error_reason = v_error_reason,
           sent_at = case when v_status = 'SENT' then v_now else sent_at end
     where delivery_id = v_delivery_id
       and campaign_id = p_campaign_id;

    if v_status = 'INVALID_TOKEN' and nullif(pg_catalog.btrim(coalesce(v_item->>'push_token', '')), '') is not null then
      v_dead_tokens := array_append(v_dead_tokens, pg_catalog.btrim(v_item->>'push_token'));
    end if;
  end loop;

  if pg_catalog.cardinality(v_dead_tokens) > 0 then
    perform public.worker_notification_deactivate_tokens_internal_v1(v_dead_tokens);
  end if;

  select pg_catalog.count(*) filter (where dl.status = 'PENDING')::integer,
         pg_catalog.count(*) filter (where dl.status = 'SENT')::integer,
         pg_catalog.count(*) filter (where dl.status in ('FAILED', 'INVALID_TOKEN'))::integer
    into v_pending_left, v_sent_total, v_failed_total
    from public.worker_notification_deliveries dl
   where dl.campaign_id = p_campaign_id;

  update public.worker_notification_campaigns
     set sent_count = coalesce(v_sent_total, 0),
         failed_count = coalesce(v_failed_total, 0),
         status = case
           when coalesce(p_finalize_if_done, true) and coalesce(v_pending_left, 0) = 0 then
             case when coalesce(v_sent_total, 0) = 0 and coalesce(v_failed_total, 0) > 0 then 'FAILED' else 'SENT' end
           else status
         end,
         sent_at = case
           when coalesce(p_finalize_if_done, true) and coalesce(v_pending_left, 0) = 0 and sent_at is null then v_now
           else sent_at
         end
   where campaign_id = p_campaign_id
  returning * into v_campaign;

  return pg_catalog.jsonb_build_object(
    'remaining_pending', coalesce(v_pending_left, 0),
    'sent_count', coalesce(v_sent_total, 0),
    'failed_count', coalesce(v_failed_total, 0),
    'deactivated_tokens', pg_catalog.cardinality(v_dead_tokens),
    'campaign', public.worker_notification__internal_project_campaign(v_campaign)
  );
end;
$function$;

revoke all on function public.worker_notification_record_delivery_results_internal_v1(uuid, jsonb, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_notification_record_delivery_results_internal_v1(uuid, jsonb, boolean)
  to service_role;

create or replace function public.worker_notification_create_personal_internal_v1(
  p_items jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_item jsonb;
  v_worker_account_id uuid;
  v_worker_id uuid;
  v_event_type text;
  v_title text;
  v_body text;
  v_deep_link text;
  v_metadata jsonb;
  v_dedupe_key text;
  v_notif_id uuid;
  v_unread integer;
  v_targets jsonb := '[]'::jsonb;
  v_created_count integer := 0;
  v_dev record;
begin
  if p_items is null or pg_catalog.jsonb_typeof(p_items) <> 'array' then
    raise exception 'WORKER_NOTIF_INVALID_INPUT' using errcode = '22023';
  end if;

  for v_item in select * from pg_catalog.jsonb_array_elements(p_items)
  loop
    v_worker_account_id := nullif(pg_catalog.btrim(coalesce(v_item->>'worker_account_id', '')), '')::uuid;
    v_worker_id := nullif(pg_catalog.btrim(coalesce(v_item->>'worker_id', '')), '')::uuid;
    v_event_type := pg_catalog.upper(pg_catalog.btrim(coalesce(v_item->>'event_type', 'SYSTEM_PERSONAL')));
    v_title := left(pg_catalog.btrim(coalesce(v_item->>'title', '')), 160);
    v_body := left(pg_catalog.btrim(coalesce(v_item->>'body', '')), 600);
    v_deep_link := pg_catalog.btrim(coalesce(v_item->>'deep_link_path', '/worker/notifications'));
    v_metadata := coalesce(v_item->'metadata', '{}'::jsonb);
    v_dedupe_key := nullif(pg_catalog.btrim(coalesce(v_item->>'dedupe_key', '')), '');

    -- Cross-resolve missing worker_account_id <-> worker_id when possible
    if v_worker_account_id is null and v_worker_id is not null then
      select wa.worker_account_id
        into v_worker_account_id
        from public.worker_profiles wp
        join public.worker_accounts wa
          on wa.cccd_normalized = wp.national_id_normalized
       where wp.worker_id = v_worker_id
         and wa.account_state = 'ACTIVE'
       limit 1;
    elsif v_worker_id is null and v_worker_account_id is not null then
      select public.worker_portal__internal_resolve_worker_id(wa)
        into v_worker_id
        from public.worker_accounts wa
       where wa.worker_account_id = v_worker_account_id;
    end if;

    if (v_worker_account_id is null and v_worker_id is null)
       or v_title = ''
       or v_body = ''
       or not public.worker_notification__internal_is_valid_deep_link(v_deep_link) then
      continue;
    end if;

    v_notif_id := null;
    insert into public.worker_notifications (
      worker_account_id,
      worker_id,
      event_type,
      title,
      body,
      deep_link_path,
      metadata,
      dedupe_key
    )
    values (
      v_worker_account_id,
      v_worker_id,
      v_event_type,
      v_title,
      v_body,
      v_deep_link,
      v_metadata,
      v_dedupe_key
    )
    on conflict (coalesce(worker_account_id, worker_id), dedupe_key) where dedupe_key is not null do nothing
    returning notification_id into v_notif_id;

    if v_notif_id is null then
      continue;
    end if;

    v_created_count := v_created_count + 1;

    select pg_catalog.count(*)::integer
      into v_unread
      from public.worker_notifications n
     where (
             (v_worker_account_id is not null and n.worker_account_id = v_worker_account_id)
             or (v_worker_id is not null and n.worker_id = v_worker_id)
           )
       and n.read_at is null;

    for v_dev in
      select distinct on (d.device_registration_id)
             d.device_registration_id,
             d.platform,
             d.device_id,
             d.push_token,
             d.apns_environment
        from public.worker_app_push_devices d
       where d.active = true
         and d.opt_in_personal = true
         and (
           (v_worker_account_id is not null and d.worker_account_id = v_worker_account_id)
           or (v_worker_id is not null and d.worker_id = v_worker_id)
         )
    loop
      v_targets := v_targets || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'notification_id', v_notif_id,
          'event_type', v_event_type,
          'title', v_title,
          'body', v_body,
          'deep_link_path', v_deep_link,
          'unread_count', coalesce(v_unread, 1),
          'device_registration_id', v_dev.device_registration_id,
          'platform', v_dev.platform,
          'device_id', v_dev.device_id,
          'push_token', v_dev.push_token,
          'apns_environment', v_dev.apns_environment
        )
      );
    end loop;
  end loop;

  return pg_catalog.jsonb_build_object(
    'created_count', v_created_count,
    'targets', v_targets
  );
end;
$function$;

revoke all on function public.worker_notification_create_personal_internal_v1(jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_notification_create_personal_internal_v1(jsonb)
  to service_role;

create or replace function public.worker_notification_resolve_event_recipients_internal_v1(
  p_event_kind text,
  p_ref_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_kind text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_event_kind, '')));
  v_recipients jsonb := '[]'::jsonb;
  v_context jsonb := '{}'::jsonb;
begin
  if p_ref_id is null then
    return pg_catalog.jsonb_build_object('recipients', '[]'::jsonb, 'context', '{}'::jsonb);
  end if;

  if v_kind = 'WORKDAY_BATCH_PUBLISHED' then
    select pg_catalog.jsonb_build_object(
      'batch_id', b.batch_id,
      'project_id', b.project_id,
      'project_name', coalesce(pr.display_name, b.project_id),
      'period_label', coalesce(per.label, per.period_code, '')
    )
      into v_context
      from public.payroll_import_batches b
      left join public.direct_entry_projects pr on pr.project_id = b.project_id
      left join public.workday_recon_periods per on per.period_id = b.period_id
     where b.batch_id = p_ref_id;

    select coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object('worker_id', w.resolved_worker_id)
      ),
      '[]'::jsonb
    )
      into v_recipients
      from (
        select distinct r.resolved_worker_id
          from public.payroll_import_rows r
         where r.batch_id = p_ref_id
           and r.resolved_worker_id is not null
      ) w;

  elsif v_kind in ('PAYSLIP_BATCH_PUBLISHED', 'PAYSLIP_BATCH_PAID') then
    select pg_catalog.jsonb_build_object(
      'payslip_batch_id', b.payslip_batch_id,
      'project_id', b.project_id,
      'project_name', coalesce(pr.display_name, b.project_id),
      'period_label', coalesce(per.label, per.period_code, '')
    )
      into v_context
      from public.project_payroll_payslip_batches b
      left join public.direct_entry_projects pr on pr.project_id = b.project_id
      left join public.workday_recon_periods per on per.period_id = b.period_id
     where b.payslip_batch_id = p_ref_id;

    select coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object('worker_id', w.resolved_worker_id)
      ),
      '[]'::jsonb
    )
      into v_recipients
      from (
        select distinct r.resolved_worker_id
          from public.project_payroll_payslip_rows r
         where r.payslip_batch_id = p_ref_id
           and r.resolved_worker_id is not null
      ) w;

  elsif v_kind = 'SALARY_ADVANCE_EVENT' then
    select pg_catalog.jsonb_build_object(
      'request_id', sr.request_id,
      'project_id', sr.project_id,
      'project_name', coalesce(pr.display_name, sr.project_id),
      'requested_amount_vnd', sr.requested_amount_vnd,
      'request_state', sr.request_state,
      'has_bill', (
        exists (
          select 1
            from public.salary_advance_evidences ev
           where ev.request_id = sr.request_id
        )
        or exists (
          select 1
            from public.salary_advance_disbursement_batch_items bi
            join public.salary_advance_disbursement_batches db
              on db.batch_id = bi.batch_id
           where bi.request_id = sr.request_id
             and (
               db.bill_storage_key is not null
               or exists (
                 select 1
                   from public.salary_advance_disbursement_batch_bills bb
                  where bb.batch_id = db.batch_id
               )
             )
        )
      )
    ),
    case
      when e.worker_id is not null then
        pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('worker_id', e.worker_id))
      else '[]'::jsonb
    end
      into v_context, v_recipients
      from public.salary_advance_requests sr
      join public.direct_entries e on e.entry_id = sr.worker_entry_id
      left join public.direct_entry_projects pr on pr.project_id = sr.project_id
     where sr.request_id = p_ref_id;

  elsif v_kind = 'COMPLAINT_EVENT' then
    select pg_catalog.jsonb_build_object(
      'complaint_id', wc.complaint_id,
      'complaint_code', wc.complaint_code,
      'title', wc.title,
      'status', wc.status
    ),
    pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'worker_account_id', wc.worker_account_id,
        'worker_id', wc.worker_id
      )
    )
      into v_context, v_recipients
      from public.worker_complaints wc
     where wc.complaint_id = p_ref_id;

  elsif v_kind = 'WORKDAY_DISPUTE_EVENT' then
    select pg_catalog.jsonb_build_object(
      'request_id', ar.request_id,
      'request_code', ar.request_code,
      'title', ar.title,
      'status', ar.status,
      'template_code', ar.template_code
    ),
    case
      when wa.worker_account_id is not null then
        pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'worker_account_id', wa.worker_account_id,
            'worker_id', public.worker_portal__internal_resolve_worker_id(wa)
          )
        )
      else '[]'::jsonb
    end
      into v_context, v_recipients
      from public.approval_requests ar
      left join public.worker_accounts wa
        on wa.app_user_id = ar.requester_app_user_id
     where ar.request_id = p_ref_id
       and ar.template_code = 'WORKER_DISPUTE';

  elsif v_kind = 'REFERRAL_EVENT' then
    select pg_catalog.jsonb_build_object(
      'referral_id', r.referral_id,
      'candidate_name', r.candidate_name,
      'project_id', r.project_id,
      'project_name', coalesce(pr.display_name, r.project_id, '')
    ),
    pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'worker_account_id', r.referred_by_worker_account_id,
        'worker_id', r.referred_by_worker_id
      )
    )
      into v_context, v_recipients
      from public.worker_job_referrals r
      left join public.direct_entry_projects pr on pr.project_id = r.project_id
     where r.referral_id = p_ref_id
        or r.crm_care_cycle_id = p_ref_id
     order by r.created_at desc
     limit 1;

  elsif v_kind = 'APPLICATION_EVENT' then
    select pg_catalog.jsonb_build_object(
      'application_id', a.application_id,
      'customer_name', coalesce(b.customer_name, ''),
      'public_slug', coalesce(s.alias_slug, '')
    ),
    coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'worker_id', wp.worker_id
          )
        )
          from public.worker_profiles wp
         where wp.merged_into_worker_id is null
           and pg_catalog.regexp_replace(coalesce(wp.phone, ''), '[^0-9]', '', 'g') = a.applicant_phone
      ),
      '[]'::jsonb
    )
      into v_context, v_recipients
      from public.recruitment_job_applications a
      left join public.recruitment_project_briefs b on b.brief_id = a.brief_id
      left join public.recruitment_project_brief_slug_aliases s
        on s.brief_id = a.brief_id
       and s.is_canonical = true
     where a.application_id = p_ref_id;

  elsif v_kind = 'CRM_APPOINTMENT_EVENT' then
    select pg_catalog.jsonb_build_object(
      'care_cycle_id', cc.care_cycle_id,
      'project_name', coalesce(pr.display_name, b.customer_name, ''),
      'public_slug', coalesce(s.alias_slug, '')
    ),
    case
      when c.worker_id is not null then
        pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('worker_id', c.worker_id))
      else '[]'::jsonb
    end
      into v_context, v_recipients
      from public.crm_care_cycles cc
      join public.crm_contacts c on c.contact_id = cc.contact_id
      left join public.direct_entry_projects pr on pr.project_id = cc.target_project_id
      left join public.recruitment_project_briefs b on b.brief_id = cc.target_brief_id
      left join public.recruitment_project_brief_slug_aliases s
        on s.brief_id = cc.target_brief_id
       and s.is_canonical = true
     where cc.care_cycle_id = p_ref_id;
  end if;

  return pg_catalog.jsonb_build_object(
    'recipients', coalesce(v_recipients, '[]'::jsonb),
    'context', coalesce(v_context, '{}'::jsonb)
  );
end;
$function$;

revoke all on function public.worker_notification_resolve_event_recipients_internal_v1(text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_notification_resolve_event_recipients_internal_v1(text, uuid)
  to service_role;

create or replace function public.worker_notification_claim_due_scheduled_campaigns_internal_v1(
  p_limit integer default 10
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_vn_today date := (pg_catalog.timezone('Asia/Ho_Chi_Minh', v_now))::date;
  v_limit integer := greatest(1, least(50, coalesce(p_limit, 10)));
  v_rec public.worker_notification_campaigns%rowtype;
  v_enqueued integer;
  v_ids jsonb := '[]'::jsonb;
begin
  for v_rec in
    select c.*
      from public.worker_notification_campaigns c
     where c.status = 'SCHEDULED'
       and c.scheduled_at is not null
       and c.scheduled_at <= v_now
     order by c.scheduled_at asc, c.campaign_id asc
     limit v_limit
     for update skip locked
  loop
    with audience as (
      select *
        from public.worker_notification__internal_resolve_audience_devices(v_rec.target_audience)
    ),
    inserted_pending as (
      insert into public.worker_notification_deliveries (
        delivery_kind,
        campaign_id,
        device_registration_id,
        platform,
        status,
        vn_delivery_date
      )
      select 'CAMPAIGN',
             v_rec.campaign_id,
             a.device_registration_id,
             a.platform,
             'PENDING',
             v_vn_today
        from audience a
       where a.promo_sent_today < 2
      on conflict (campaign_id, device_registration_id) where campaign_id is not null do nothing
      returning delivery_id
    )
    select pg_catalog.count(*)::integer into v_enqueued from inserted_pending;

    update public.worker_notification_campaigns
       set status = case when v_enqueued > 0 then 'SENDING' else 'SENT' end,
           sent_at = case when v_enqueued > 0 then sent_at else v_now end,
           target_count = v_enqueued,
           version = version + 1
     where campaign_id = v_rec.campaign_id;

    if v_enqueued > 0 then
      v_ids := v_ids || pg_catalog.jsonb_build_array(v_rec.campaign_id);
    end if;
  end loop;

  return pg_catalog.jsonb_build_object('claimed_campaign_ids', v_ids);
end;
$function$;

revoke all on function public.worker_notification_claim_due_scheduled_campaigns_internal_v1(integer)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_notification_claim_due_scheduled_campaigns_internal_v1(integer)
  to service_role;

-- =============================================================================
-- SECTION 7: Fail-Closed RLS, Table ACL & Routine ACL Postcheck
-- =============================================================================

do $postcheck$
declare
  v_tbl text;
  v_fn text;
  v_rls boolean;
  v_force boolean;
  v_pol_count integer;
  v_has_grant boolean;
  v_has_svc_grant boolean;
  v_tables text[] := array[
    'worker_app_push_devices',
    'worker_notification_campaigns',
    'worker_notifications',
    'worker_notification_deliveries',
    'worker_notification_campaign_opens',
    'worker_notification_campaign_applies'
  ];
  v_internal_fns text[] := array[
    'public.worker_notification__internal_is_valid_deep_link(text)',
    'public.worker_notification__internal_assert_admin_actor(uuid, uuid)',
    'public.worker_notification__internal_project_campaign(public.worker_notification_campaigns)',
    'public.worker_notification__internal_resolve_audience_devices(jsonb)'
  ];
  v_service_fns text[] := array[
    'public.worker_notification_upsert_device_v1(text, text, text, text, text, text, uuid, text, boolean, boolean, text)',
    'public.worker_notification_delete_device_v1(text, text, boolean)',
    'public.worker_notification_deactivate_tokens_internal_v1(text[])',
    'public.worker_notification_list_public_feed_v1(uuid, text, text, integer, integer)',
    'public.worker_notification_track_open_v1(uuid, text)',
    'public.worker_notification_track_apply_v1(uuid, uuid)',
    'public.worker_notification_list_worker_inbox_v1(text, boolean, integer, integer)',
    'public.worker_notification_mark_read_v1(text, uuid)',
    'public.worker_notification_mark_all_read_v1(text)',
    'public.worker_notification_admin_list_campaigns_v1(uuid, uuid, text, text, text, integer, integer)',
    'public.worker_notification_admin_get_campaign_v1(uuid, uuid, uuid)',
    'public.worker_notification_admin_create_campaign_v1(uuid, uuid, jsonb, text)',
    'public.worker_notification_admin_update_campaign_v1(uuid, uuid, uuid, integer, jsonb)',
    'public.worker_notification_admin_estimate_audience_v1(uuid, uuid, jsonb)',
    'public.worker_notification_admin_publish_campaign_v1(uuid, uuid, uuid, integer, timestamp with time zone)',
    'public.worker_notification_admin_cancel_campaign_v1(uuid, uuid, uuid, integer)',
    'public.worker_notification_admin_search_hot_jobs_v1(uuid, uuid, text, uuid, integer)',
    'public.worker_notification_admin_list_filter_options_v1(uuid, uuid)',
    'public.worker_notification_list_test_devices_internal_v1(uuid, uuid, text)',
    'public.worker_notification_claim_delivery_chunk_internal_v1(uuid, integer)',
    'public.worker_notification_record_delivery_results_internal_v1(uuid, jsonb, boolean)',
    'public.worker_notification_create_personal_internal_v1(jsonb)',
    'public.worker_notification_resolve_event_recipients_internal_v1(text, uuid)',
    'public.worker_notification_claim_due_scheduled_campaigns_internal_v1(integer)'
  ];
begin
  foreach v_tbl in array v_tables
  loop
    execute pg_catalog.format('revoke all on table public.%I from public, anon, authenticated, service_role', v_tbl);

    select c.relrowsecurity, c.relforcerowsecurity
      into v_rls, v_force
      from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relname = v_tbl;

    if not coalesce(v_rls, false) or not coalesce(v_force, false) then
      raise exception 'MIGRATION_418_POSTCHECK_RLS_MISSING:%', v_tbl;
    end if;

    select pg_catalog.count(*)::integer
      into v_pol_count
      from pg_catalog.pg_policies p
     where p.schemaname = 'public' and p.tablename = v_tbl;

    if v_pol_count <> 0 then
      raise exception 'MIGRATION_418_POSTCHECK_CLIENT_POLICY_PRESENT:%', v_tbl;
    end if;
  end loop;

  foreach v_fn in array v_internal_fns
  loop
    execute pg_catalog.format('revoke all on function %s from public, anon, authenticated, service_role', v_fn);
    select exists (
      select 1
        from pg_catalog.unnest(array['public', 'anon', 'authenticated', 'service_role']) as r
       where pg_catalog.has_function_privilege(r, v_fn::regprocedure, 'EXECUTE')
    ) into v_has_grant;
    if v_has_grant then
      raise exception 'MIGRATION_418_POSTCHECK_INTERNAL_GRANT:%', v_fn;
    end if;
  end loop;

  foreach v_fn in array v_service_fns
  loop
    execute pg_catalog.format('revoke all on function %s from public, anon, authenticated, service_role', v_fn);
    execute pg_catalog.format('grant execute on function %s to service_role', v_fn);
    select exists (
      select 1
        from pg_catalog.unnest(array['public', 'anon', 'authenticated']) as r
       where pg_catalog.has_function_privilege(r, v_fn::regprocedure, 'EXECUTE')
    ) into v_has_grant;
    v_has_svc_grant := pg_catalog.has_function_privilege('service_role', v_fn::regprocedure, 'EXECUTE');
    if v_has_grant or not v_has_svc_grant then
      raise exception 'MIGRATION_418_POSTCHECK_RPC_ACL:%', v_fn;
    end if;
  end loop;
end
$postcheck$;

commit;

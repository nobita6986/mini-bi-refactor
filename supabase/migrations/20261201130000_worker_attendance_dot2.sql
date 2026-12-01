-- =============================================================================
-- Worker Attendance Dot 2: Online Worker Check-In/Out, Active-Copy Recovery,
-- Private Bucket Staging Lifecycle, Reaper & HR/QLDA Reconciliation
--
-- Depends on PR #66 (T1A Worker Portal Phase 1):
--   - 20261201110000_worker_account_provisioning_authz.sql
--   - 20261201120000_worker_portal_phase1_accounts_and_links.sql
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Dedicated Worker Attendance Tables (Separate from attendance_checkins)
-- =============================================================================

create table public.worker_attendance_events (
  event_id uuid primary key default gen_random_uuid(),
  worker_account_id uuid not null references public.worker_accounts(worker_account_id) on delete restrict,
  entry_id uuid not null references public.direct_entries(entry_id) on delete restrict,
  employee_code_snapshot text not null,
  project_id text not null references public.direct_entry_projects(project_id) on delete restrict,
  project_version_snapshot integer not null check (project_version_snapshot >= 1),
  punch_type text not null check (punch_type in ('CHECK_IN', 'CHECK_OUT')),
  paired_checkin_id uuid null references public.worker_attendance_events(event_id) on delete restrict,
  shift_business_date date not null,
  recorded_at timestamptz not null,
  latitude double precision not null,
  longitude double precision not null,
  accuracy_meters double precision not null,
  gps_captured_at timestamptz not null,
  project_latitude_snapshot numeric(10,7) not null,
  project_longitude_snapshot numeric(10,7) not null,
  radius_meters_used integer not null check (radius_meters_used > 0),
  distance_meters_exact double precision not null check (
    distance_meters_exact not in ('NaN'::double precision, 'Infinity'::double precision, '-Infinity'::double precision)
    and distance_meters_exact >= 0.0
  ),
  client_request_id uuid not null,
  request_fingerprint text not null check (request_fingerprint ~ '^[0-9a-f]{64}$'),
  auto_closed_prior_checkin_id uuid null references public.worker_attendance_events(event_id) on delete restrict,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),

  unique (worker_account_id, client_request_id),
  check (
    (punch_type = 'CHECK_IN' and paired_checkin_id is null)
    or (punch_type = 'CHECK_OUT' and paired_checkin_id is not null)
  ),
  check (auto_closed_prior_checkin_id is null or punch_type = 'CHECK_IN'),
  check (
    latitude not in ('NaN'::double precision, 'Infinity'::double precision, '-Infinity'::double precision)
    and latitude between -90.0 and 90.0
  ),
  check (
    longitude not in ('NaN'::double precision, 'Infinity'::double precision, '-Infinity'::double precision)
    and longitude between -180.0 and 180.0
  ),
  check (
    accuracy_meters not in ('NaN'::double precision, 'Infinity'::double precision, '-Infinity'::double precision)
    and accuracy_meters >= 0.0
  )
);

create unique index worker_attendance_events_paired_checkin_uidx
  on public.worker_attendance_events (paired_checkin_id)
  where paired_checkin_id is not null;

create unique index worker_attendance_events_autoclosed_prior_uidx
  on public.worker_attendance_events (auto_closed_prior_checkin_id)
  where auto_closed_prior_checkin_id is not null;

create index worker_attendance_events_worker_recorded_idx
  on public.worker_attendance_events (worker_account_id, recorded_at desc, event_id desc);

create index worker_attendance_events_project_date_idx
  on public.worker_attendance_events (project_id, shift_business_date desc, recorded_at desc);

create or replace function public.worker_attendance__internal_events_immutable()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  raise exception 'WORKER_ATTENDANCE_EVENTS_IMMUTABLE'
    using errcode = '55000';
end;
$$;

revoke all on function public.worker_attendance__internal_events_immutable()
  from public, anon, authenticated, service_role;

create trigger worker_attendance_events_immutable_trg
  before update or delete on public.worker_attendance_events
  for each row
  execute function public.worker_attendance__internal_events_immutable();

alter table public.worker_attendance_events enable row level security;
alter table public.worker_attendance_events force row level security;
revoke all on table public.worker_attendance_events from public, anon, authenticated, service_role;

create table public.worker_attendance_intents (
  intent_id uuid primary key default gen_random_uuid(),
  worker_account_id uuid not null references public.worker_accounts(worker_account_id) on delete restrict,
  entry_id uuid not null references public.direct_entries(entry_id) on delete restrict,
  project_id_snapshot text not null references public.direct_entry_projects(project_id) on delete restrict,
  project_version_snapshot integer not null check (project_version_snapshot >= 1),
  punch_type text not null check (punch_type in ('CHECK_IN', 'CHECK_OUT')),
  paired_checkin_id uuid null references public.worker_attendance_events(event_id) on delete restrict,
  client_request_id uuid not null,
  request_fingerprint text not null check (request_fingerprint ~ '^[0-9a-f]{64}$'),
  photo_required boolean not null default true,
  storage_bucket text null,
  photo_storage_key text null,
  committed_photo_storage_key text null,
  photo_sha256 text null,
  photo_size_bytes bigint null,
  photo_mime_type text null,
  latitude double precision not null,
  longitude double precision not null,
  accuracy_meters double precision not null,
  gps_captured_at timestamptz not null,
  project_latitude_snapshot numeric(10,7) not null,
  project_longitude_snapshot numeric(10,7) not null,
  radius_meters_used integer not null check (radius_meters_used > 0),
  distance_meters_exact double precision not null,
  max_shift_hours_used integer not null default 16 check (max_shift_hours_used > 0),
  auto_closed_prior_checkin_id uuid null references public.worker_attendance_events(event_id) on delete restrict,
  status text not null check (status in ('RESERVED', 'CONFIRMED', 'EXPIRED', 'ABORTED')),
  expires_at timestamptz not null,
  upload_url_expires_at timestamptz null,
  cleanup_eligible_final_at timestamptz null,
  next_reap_after timestamptz null,
  committed_event_id uuid null references public.worker_attendance_events(event_id) on delete restrict,
  abort_reason text null,
  reaper_claim_token text null,
  reaper_claimed_at timestamptz null,
  reaped_at timestamptz null,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),

  unique (worker_account_id, client_request_id),
  check (
    (punch_type = 'CHECK_IN' and paired_checkin_id is null)
    or (punch_type = 'CHECK_OUT' and paired_checkin_id is not null)
  ),
  check (
    (not photo_required)
    or (
      photo_storage_key is not null
      and pg_catalog.length(pg_catalog.btrim(photo_storage_key)) between 1 and 512
      and photo_storage_key ~ '^[^/]+/staging/.+'
      and committed_photo_storage_key is not null
      and pg_catalog.length(pg_catalog.btrim(committed_photo_storage_key)) between 1 and 512
      and committed_photo_storage_key ~ '^[^/]+/active/.+'
      and committed_photo_storage_key <> photo_storage_key
      and photo_sha256 ~ '^[0-9a-f]{64}$'
      and photo_size_bytes between 1 and 10485760
      and photo_mime_type in ('image/jpeg', 'image/png', 'image/webp')
      and storage_bucket is not null
      and upload_url_expires_at is not null
      and cleanup_eligible_final_at is not null
      and cleanup_eligible_final_at >= upload_url_expires_at
    )
  )
);

create index worker_attendance_intents_reaper_idx
  on public.worker_attendance_intents (status, next_reap_after, expires_at)
  where reaped_at is null and committed_event_id is null and status in ('RESERVED', 'EXPIRED', 'ABORTED');

alter table public.worker_attendance_intents enable row level security;
alter table public.worker_attendance_intents force row level security;
revoke all on table public.worker_attendance_intents from public, anon, authenticated, service_role;

create table public.worker_attendance_photos (
  photo_id uuid primary key default gen_random_uuid(),
  event_id uuid not null unique references public.worker_attendance_events(event_id) on delete restrict,
  worker_account_id uuid not null references public.worker_accounts(worker_account_id) on delete restrict,
  storage_bucket text not null,
  storage_key text not null unique check (storage_key ~ '^[^/]+/(active|legal-hold)/.+'),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes bigint not null check (size_bytes between 1 and 10485760),
  mime_type text not null check (mime_type in ('image/jpeg', 'image/png', 'image/webp')),
  uploaded_at timestamptz not null,
  expires_at timestamptz not null,
  lifecycle_status text not null check (lifecycle_status in ('ACTIVE', 'LEGAL_HOLD', 'PURGE_CLAIMED', 'PURGED')),
  legal_hold_reason text null,
  legal_hold_by_user_id uuid null references public.direct_entry_app_users(app_user_id) on delete restrict,
  legal_hold_at timestamptz null,
  purge_claim_token text null,
  purge_claimed_at timestamptz null,
  purged_at timestamptz null,
  purge_reason text null,

  check (expires_at = uploaded_at + interval '60 days')
);

create index worker_attendance_photos_purge_idx
  on public.worker_attendance_photos (lifecycle_status, expires_at)
  where lifecycle_status in ('ACTIVE', 'PURGE_CLAIMED');

alter table public.worker_attendance_photos enable row level security;
alter table public.worker_attendance_photos force row level security;
revoke all on table public.worker_attendance_photos from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 2: Internal Shared Helpers (revoked from ALL incl. service_role)
-- =============================================================================

create or replace function public.worker_attendance__internal_haversine_meters(
  p_lat1 double precision,
  p_lon1 double precision,
  p_lat2 double precision,
  p_lon2 double precision
)
returns double precision
language sql
immutable
security definer
set search_path = pg_catalog, public
as $$
  select 2.0 * 6371000.0 * pg_catalog.asin(
    least(
      1.0::double precision,
      pg_catalog.sqrt(
        greatest(
          0.0::double precision,
          pg_catalog.power(pg_catalog.sin(pg_catalog.radians(p_lat2 - p_lat1) / 2.0), 2.0)
          + pg_catalog.cos(pg_catalog.radians(p_lat1))
            * pg_catalog.cos(pg_catalog.radians(p_lat2))
            * pg_catalog.power(pg_catalog.sin(pg_catalog.radians(p_lon2 - p_lon1) / 2.0), 2.0)
        )
      )
    )
  );
$$;

revoke all on function public.worker_attendance__internal_haversine_meters(
  double precision, double precision, double precision, double precision
) from public, anon, authenticated, service_role;

create or replace function public.worker_attendance__internal_assert_worker_session(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_session_id uuid
)
returns public.worker_accounts
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare
  v_wa public.worker_accounts%rowtype;
  v_verify jsonb;
begin
  v_wa := public.worker_account__internal_assert_worker_session(p_auth_subject, p_app_user_id);

  v_verify := public.worker_account_verify_session(p_auth_subject, p_session_id);
  if coalesce((v_verify->>'ok')::boolean, false) is distinct from true
     or coalesce((v_verify->>'is_worker')::boolean, false) is distinct from true
     or (v_verify->>'worker_account_id')::uuid is distinct from v_wa.worker_account_id then
    raise exception 'WORKER_PORTAL_FORBIDDEN'
      using errcode = '42501';
  end if;

  return v_wa;
end;
$$;

revoke all on function public.worker_attendance__internal_assert_worker_session(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;

create or replace function public.worker_attendance__internal_lock_and_assert_worker_session(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_session_id uuid
)
returns public.worker_accounts
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_wa public.worker_accounts%rowtype;
  v_user public.direct_entry_app_users%rowtype;
begin
  if p_auth_subject is null or p_app_user_id is null or p_session_id is null then
    raise exception 'WORKER_PORTAL_FORBIDDEN'
      using errcode = '42501';
  end if;

  -- Lock in the same order as T1A worker_account_set_locked_admin:
  -- 1) worker_accounts -> 2) direct_entry_app_users
  select wa.*
    into v_wa
    from public.worker_accounts wa
   where wa.app_user_id = p_app_user_id
   for share;

  if not found
     or v_wa.activated_at is null
     or v_wa.account_state <> 'ACTIVE' then
    raise exception 'WORKER_PORTAL_FORBIDDEN'
      using errcode = '42501';
  end if;

  select u.*
    into v_user
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id
     and u.auth_subject = p_auth_subject
   for share;

  if not found
     or not coalesce(v_user.enabled, false)
     or not coalesce(v_user.authz_managed, false) then
    raise exception 'WORKER_PORTAL_FORBIDDEN'
      using errcode = '42501';
  end if;

  return public.worker_attendance__internal_assert_worker_session(p_auth_subject, p_app_user_id, p_session_id);
end;
$$;

revoke all on function public.worker_attendance__internal_lock_and_assert_worker_session(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;

create or replace function public.worker_attendance__internal_episode_status(
  p_entry_id uuid,
  p_as_of_date date
)
returns text
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select coalesce(
    (
      select ev.status
      from public.direct_entry_employment_status_events ev
      where ev.entry_id = p_entry_id
        and ev.effective_date <= p_as_of_date
        and not exists (
          select 1
          from public.direct_entry_employment_status_events r
          where r.supersedes_event_id = ev.event_id
        )
      order by ev.effective_date desc, ev.version desc
      limit 1
    ),
    'UNCONFIRMED'
  );
$$;

revoke all on function public.worker_attendance__internal_episode_status(uuid, date)
  from public, anon, authenticated, service_role;

create or replace function public.worker_attendance__internal_diagnose_episode(
  p_submission_state text,
  p_deleted_at timestamptz,
  p_voided_at timestamptz,
  p_first_work_date date,
  p_today_vn date,
  p_latest_status text,
  p_project_active boolean,
  p_location_confirmed_at timestamptz,
  p_project_lat numeric,
  p_project_lon numeric
)
returns text
language sql
immutable
security definer
set search_path = pg_catalog, public
as $$
  select case
    when p_voided_at is not null then 'ENTRY_VOIDED'
    when p_deleted_at is not null or p_submission_state is distinct from 'SUBMITTED' then 'NOT_SUBMITTED'
    when p_first_work_date > p_today_vn then 'NOT_STARTED'
    when p_latest_status is distinct from 'ON' then 'NOT_ON'
    when p_project_active is distinct from true then 'PROJECT_INACTIVE'
    when p_location_confirmed_at is null or p_project_lat is null or p_project_lon is null then 'LOCATION_UNCONFIRMED'
    else 'ELIGIBLE'
  end;
$$;

revoke all on function public.worker_attendance__internal_diagnose_episode(
  text, timestamptz, timestamptz, date, date, text, boolean, timestamptz, numeric, numeric
) from public, anon, authenticated, service_role;

create or replace function public.worker_attendance__internal_find_open_checkin(
  p_worker_account_id uuid
)
returns public.worker_attendance_events
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select ci.*
  from public.worker_attendance_events ci
  where ci.worker_account_id = p_worker_account_id
    and ci.punch_type = 'CHECK_IN'
    and not exists (
      select 1
      from public.worker_attendance_events co
      where co.paired_checkin_id = ci.event_id
    )
    and not exists (
      select 1
      from public.worker_attendance_events nx
      where nx.auto_closed_prior_checkin_id = ci.event_id
    )
  order by ci.recorded_at desc, ci.event_id desc
  limit 1;
$$;

revoke all on function public.worker_attendance__internal_find_open_checkin(uuid)
  from public, anon, authenticated, service_role;

create or replace function public.worker_attendance__internal_raise_for_diagnosis(
  p_reason text
)
returns void
language plpgsql
immutable
security definer
set search_path = pg_catalog, public
as $$
begin
  if p_reason = 'NOT_STARTED' then
    raise exception 'WORKER_ATTENDANCE_EPISODE_NOT_STARTED' using errcode = '22023';
  elsif p_reason in ('NOT_ON', 'PROJECT_INACTIVE') then
    raise exception 'WORKER_ATTENDANCE_EPISODE_NOT_ACTIVE' using errcode = '22023';
  elsif p_reason = 'LOCATION_UNCONFIRMED' then
    raise exception 'WORKER_ATTENDANCE_PROJECT_LOCATION_UNCONFIRMED' using errcode = '22023';
  else
    raise exception 'WORKER_ATTENDANCE_EPISODE_NOT_FOUND' using errcode = 'P0002';
  end if;
end;
$$;

revoke all on function public.worker_attendance__internal_raise_for_diagnosis(text)
  from public, anon, authenticated, service_role;

create or replace function public.worker_attendance__internal_build_confirmed_result(
  p_intent_id uuid,
  p_action text default 'REPLAY_CONFIRMED'
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare
  v_intent public.worker_attendance_intents%rowtype;
  v_event public.worker_attendance_events%rowtype;
  v_photo public.worker_attendance_photos%rowtype;
begin
  select i.*
    into v_intent
  from public.worker_attendance_intents i
  where i.intent_id = p_intent_id;

  if not found or v_intent.committed_event_id is null then
    return null;
  end if;

  select ev.*
    into v_event
  from public.worker_attendance_events ev
  where ev.event_id = v_intent.committed_event_id;

  if not found then
    return null;
  end if;

  select ph.*
    into v_photo
  from public.worker_attendance_photos ph
  where ph.event_id = v_event.event_id;

  return pg_catalog.jsonb_build_object(
    'action', p_action,
    'replayed', (p_action = 'REPLAY_CONFIRMED'),
    'intent_id', v_intent.intent_id,
    'event_id', v_event.event_id,
    'photo_id', v_photo.photo_id,
    'punch_type', v_event.punch_type,
    'entry_id', v_event.entry_id,
    'project_id', v_event.project_id,
    'project_version', v_event.project_version_snapshot,
    'shift_business_date', v_event.shift_business_date::text,
    'recorded_at', pg_catalog.to_char(v_event.recorded_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'distance_meters_exact', v_event.distance_meters_exact,
    'auto_closed_prior_checkin_id', v_event.auto_closed_prior_checkin_id,
    'staging_photo_storage_key', v_intent.photo_storage_key,
    'committed_photo_storage_key', coalesce(v_photo.storage_key, v_intent.committed_photo_storage_key)
  );
end;
$$;

revoke all on function public.worker_attendance__internal_build_confirmed_result(uuid, text)
  from public, anon, authenticated, service_role;

create or replace function public.worker_attendance__internal_commit_event(
  p_worker_account_id uuid,
  p_entry_id uuid,
  p_employee_code text,
  p_project_id text,
  p_project_version integer,
  p_punch_type text,
  p_paired_checkin_id uuid,
  p_shift_business_date date,
  p_recorded_at timestamptz,
  p_latitude double precision,
  p_longitude double precision,
  p_accuracy_meters double precision,
  p_gps_captured_at timestamptz,
  p_project_lat numeric,
  p_project_lon numeric,
  p_radius_meters integer,
  p_distance_exact double precision,
  p_client_request_id uuid,
  p_request_fingerprint text,
  p_auto_closed_prior_checkin_id uuid,
  p_photo_required boolean,
  p_storage_bucket text,
  p_photo_storage_key text,
  p_photo_sha256 text,
  p_photo_size_bytes bigint,
  p_photo_mime_type text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_event public.worker_attendance_events%rowtype;
  v_photo public.worker_attendance_photos%rowtype;
begin
  insert into public.worker_attendance_events (
    worker_account_id,
    entry_id,
    employee_code_snapshot,
    project_id,
    project_version_snapshot,
    punch_type,
    paired_checkin_id,
    shift_business_date,
    recorded_at,
    latitude,
    longitude,
    accuracy_meters,
    gps_captured_at,
    project_latitude_snapshot,
    project_longitude_snapshot,
    radius_meters_used,
    distance_meters_exact,
    client_request_id,
    request_fingerprint,
    auto_closed_prior_checkin_id
  ) values (
    p_worker_account_id,
    p_entry_id,
    p_employee_code,
    p_project_id,
    p_project_version,
    p_punch_type,
    p_paired_checkin_id,
    p_shift_business_date,
    p_recorded_at,
    p_latitude,
    p_longitude,
    p_accuracy_meters,
    p_gps_captured_at,
    p_project_lat,
    p_project_lon,
    p_radius_meters,
    p_distance_exact,
    p_client_request_id,
    p_request_fingerprint,
    p_auto_closed_prior_checkin_id
  )
  returning * into v_event;

  if p_photo_required then
    insert into public.worker_attendance_photos (
      event_id,
      worker_account_id,
      storage_bucket,
      storage_key,
      sha256,
      size_bytes,
      mime_type,
      uploaded_at,
      expires_at,
      lifecycle_status
    ) values (
      v_event.event_id,
      p_worker_account_id,
      p_storage_bucket,
      pg_catalog.btrim(p_photo_storage_key),
      p_photo_sha256,
      p_photo_size_bytes,
      p_photo_mime_type,
      p_recorded_at,
      p_recorded_at + interval '60 days',
      'ACTIVE'
    )
    returning * into v_photo;
  end if;

  return pg_catalog.jsonb_build_object(
    'event_id', v_event.event_id,
    'photo_id', v_photo.photo_id,
    'shift_business_date', v_event.shift_business_date::text,
    'recorded_at', pg_catalog.to_char(v_event.recorded_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  );
end;
$$;

revoke all on function public.worker_attendance__internal_commit_event(
  uuid, uuid, text, text, integer, text, uuid, date, timestamptz,
  double precision, double precision, double precision, timestamptz,
  numeric, numeric, integer, double precision, uuid, text, uuid,
  boolean, text, text, text, bigint, text
) from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 3: Production SECURITY DEFINER RPCs (Exact 12, service_role ONLY)
-- =============================================================================

-- 1. Worker Attendance Context RPC
create or replace function public.worker_attendance_get_context(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_session_id uuid,
  p_max_shift_hours integer default 16
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare
  v_wa public.worker_accounts%rowtype;
  v_worker_account_id uuid;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today_vn date := (v_now at time zone 'Asia/Ho_Chi_Minh')::date;
  v_max_hours integer := coalesce(p_max_shift_hours, 16);
  v_eligible jsonb := '[]'::jsonb;
  v_ineligible jsonb := '[]'::jsonb;
  v_eligible_count integer := 0;
  v_open_ci public.worker_attendance_events%rowtype;
  v_open_entry_project_id text := null;
  v_project_changed_mid_shift boolean := false;
  v_open_shift jsonb := null;
  v_stale_open_shift jsonb := null;
begin
  v_wa := public.worker_attendance__internal_assert_worker_session(p_auth_subject, p_app_user_id, p_session_id);
  v_worker_account_id := v_wa.worker_account_id;

  if v_max_hours < 1 or v_max_hours > 48 then
    raise exception 'WORKER_ATTENDANCE_INVALID_SHIFT_WINDOW' using errcode = '22023';
  end if;

  with linked as (
    select
      e.entry_id,
      e.employee_code,
      e.first_work_date,
      e.deleted_at,
      e.voided_at,
      s.state as submission_state,
      p.project_id,
      p.display_name as project_display_name,
      p.active as project_active,
      p.version as project_version,
      p.location_address,
      p.location_latitude,
      p.location_longitude,
      p.location_confirmed_at,
      public.worker_attendance__internal_episode_status(e.entry_id, v_today_vn) as latest_status,
      public.worker_attendance__internal_diagnose_episode(
        s.state,
        e.deleted_at,
        e.voided_at,
        e.first_work_date,
        v_today_vn,
        public.worker_attendance__internal_episode_status(e.entry_id, v_today_vn),
        p.active,
        p.location_confirmed_at,
        p.location_latitude,
        p.location_longitude
      ) as diagnosis
    from public.worker_account_entry_links l
    join public.direct_entries e
      on e.entry_id = l.entry_id
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
    join public.direct_entry_projects p
      on p.project_id = e.project_id
    where l.worker_account_id = v_worker_account_id
      and l.link_state = 'VERIFIED'
  )
  select
    count(*) filter (where diagnosis = 'ELIGIBLE')::integer,
    coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'entry_id', x.entry_id,
          'employee_code', x.employee_code,
          'first_work_date', x.first_work_date::text,
          'project_id', x.project_id,
          'project_display_name', x.project_display_name,
          'project_version', x.project_version,
          'location', pg_catalog.jsonb_build_object(
            'address', x.location_address,
            'latitude', x.location_latitude::double precision,
            'longitude', x.location_longitude::double precision,
            'radius_meters', 200,
            'confirmed_at', pg_catalog.to_char(x.location_confirmed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
          )
        )
        order by x.first_work_date desc, x.entry_id asc
      ) filter (where x.diagnosis = 'ELIGIBLE'),
      '[]'::jsonb
    ),
    coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'entry_id', x.entry_id,
          'employee_code', x.employee_code,
          'project_id', x.project_id,
          'project_display_name', x.project_display_name,
          'first_work_date', x.first_work_date::text,
          'latest_status', x.latest_status,
          'reason', x.diagnosis
        )
        order by x.first_work_date desc, x.entry_id asc
      ) filter (where x.diagnosis <> 'ELIGIBLE'),
      '[]'::jsonb
    )
  into v_eligible_count, v_eligible, v_ineligible
  from linked x;

  v_open_ci := public.worker_attendance__internal_find_open_checkin(v_worker_account_id);
  if v_open_ci.event_id is not null then
    select e.project_id
      into v_open_entry_project_id
      from public.direct_entries e
     where e.entry_id = v_open_ci.entry_id;

    v_project_changed_mid_shift := (v_open_entry_project_id is distinct from v_open_ci.project_id);

    if (v_now - v_open_ci.recorded_at) <= pg_catalog.make_interval(hours => v_max_hours) then
      v_open_shift := pg_catalog.jsonb_build_object(
        'event_id', v_open_ci.event_id,
        'entry_id', v_open_ci.entry_id,
        'project_id', v_open_ci.project_id,
        'current_entry_project_id', v_open_entry_project_id,
        'project_changed_mid_shift', v_project_changed_mid_shift,
        'checkout_allowed', (not v_project_changed_mid_shift),
        'shift_business_date', v_open_ci.shift_business_date::text,
        'recorded_at', pg_catalog.to_char(v_open_ci.recorded_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      );
    else
      v_stale_open_shift := pg_catalog.jsonb_build_object(
        'event_id', v_open_ci.event_id,
        'entry_id', v_open_ci.entry_id,
        'project_id', v_open_ci.project_id,
        'current_entry_project_id', v_open_entry_project_id,
        'project_changed_mid_shift', v_project_changed_mid_shift,
        'shift_business_date', v_open_ci.shift_business_date::text,
        'recorded_at', pg_catalog.to_char(v_open_ci.recorded_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'status', case when v_project_changed_mid_shift then 'PROJECT_CHANGED_MID_SHIFT' else 'MISSING_CHECKOUT' end
      );
    end if;
  end if;

  return pg_catalog.jsonb_build_object(
    'worker_account_id', v_worker_account_id,
    'server_now', pg_catalog.to_char(v_now at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'today_vn', v_today_vn::text,
    'eligible_episodes', v_eligible,
    'selection_required', (v_eligible_count > 1),
    'open_shift', v_open_shift,
    'stale_open_shift', v_stale_open_shift,
    'ineligible_episodes', v_ineligible
  );
end;
$$;

revoke all on function public.worker_attendance_get_context(uuid, uuid, uuid, integer) from public, anon, authenticated, service_role;
grant execute on function public.worker_attendance_get_context(uuid, uuid, uuid, integer) to service_role;

-- 2. Reserve Intent RPC
create or replace function public.worker_attendance_reserve_intent(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_session_id uuid,
  p_entry_id uuid,
  p_punch_type text,
  p_paired_checkin_id uuid,
  p_client_request_id uuid,
  p_request_fingerprint text,
  p_latitude double precision,
  p_longitude double precision,
  p_accuracy_meters double precision,
  p_gps_captured_at timestamptz,
  p_photo_required boolean default true,
  p_photo_storage_key text default null,
  p_photo_sha256 text default null,
  p_photo_size_bytes bigint default null,
  p_photo_mime_type text default null,
  p_storage_bucket text default 'hrp-worker-attendance-preview',
  p_max_accuracy_m double precision default 50.0,
  p_max_gps_age_s integer default 60,
  p_max_shift_hours integer default 16,
  p_upload_inflight_grace_s integer default 300
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_wa public.worker_accounts%rowtype;
  v_worker_account_id uuid;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today_vn date := (v_now at time zone 'Asia/Ho_Chi_Minh')::date;
  v_photo_required boolean := coalesce(p_photo_required, true);
  v_max_accuracy_m double precision := coalesce(p_max_accuracy_m, 50.0);
  v_max_gps_age_s integer := coalesce(p_max_gps_age_s, 60);
  v_max_shift_hours integer := coalesce(p_max_shift_hours, 16);
  v_upload_inflight_grace_s integer := coalesce(p_upload_inflight_grace_s, 300);
  v_upload_url_expires_at timestamptz := null;
  v_cleanup_eligible_final_at timestamptz := null;
  v_committed_photo_key text := null;
  v_existing public.worker_attendance_intents%rowtype;
  v_eligible_count integer := 0;
  v_selected_entry_id uuid := p_entry_id;
  v_diag_reason text := null;
  v_entry public.direct_entries%rowtype;
  v_sub_state text;
  v_proj public.direct_entry_projects%rowtype;
  v_latest_status text;
  v_distance double precision;
  v_open_ci public.worker_attendance_events%rowtype;
  v_paired_ci public.worker_attendance_events%rowtype;
  v_auto_closed_prior_checkin_id uuid := null;
  v_paired_id_used uuid := null;
  v_shift_business_date date;
  v_intent public.worker_attendance_intents%rowtype;
  v_commit_res jsonb;
begin
  v_wa := public.worker_attendance__internal_assert_worker_session(p_auth_subject, p_app_user_id, p_session_id);
  v_worker_account_id := v_wa.worker_account_id;

  if v_upload_inflight_grace_s < 0 or v_upload_inflight_grace_s > 3600 then
    raise exception 'WORKER_ATTENDANCE_INVALID_UPLOAD_GRACE' using errcode = '22023';
  end if;

  if v_max_shift_hours < 1 or v_max_shift_hours > 48 then
    raise exception 'WORKER_ATTENDANCE_INVALID_SHIFT_WINDOW' using errcode = '22023';
  end if;

  if p_client_request_id is null
     or p_request_fingerprint is null
     or p_request_fingerprint !~ '^[0-9a-f]{64}$' then
    raise exception 'WORKER_ATTENDANCE_IDEMPOTENCY_INVALID' using errcode = '22023';
  end if;

  if p_punch_type is null or p_punch_type not in ('CHECK_IN', 'CHECK_OUT') then
    raise exception 'WORKER_ATTENDANCE_PUNCH_TYPE_INVALID' using errcode = '22023';
  end if;

  if p_punch_type = 'CHECK_IN' and p_paired_checkin_id is not null then
    raise exception 'WORKER_ATTENDANCE_INVALID_PAIRING' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('worker-att'),
    pg_catalog.hashtext(v_worker_account_id::text)
  );

  v_wa := public.worker_attendance__internal_lock_and_assert_worker_session(p_auth_subject, p_app_user_id, p_session_id);

  -- 1. Enforce idempotency FIRST on (worker_account_id, client_request_id)
  select i.*
    into v_existing
  from public.worker_attendance_intents i
  where i.worker_account_id = v_worker_account_id
    and i.client_request_id = p_client_request_id
  for update;

  if found then
    if v_existing.request_fingerprint <> p_request_fingerprint then
      raise exception 'WORKER_ATTENDANCE_IDEMPOTENCY_CONFLICT' using errcode = 'PT409';
    end if;

    if v_existing.status = 'CONFIRMED' then
      return public.worker_attendance__internal_build_confirmed_result(v_existing.intent_id, 'REPLAY_CONFIRMED');
    elsif v_existing.status = 'RESERVED' then
      if v_now >= v_existing.expires_at then
        raise exception 'WORKER_ATTENDANCE_INTENT_EXPIRED' using errcode = 'PT409';
      end if;
      return pg_catalog.jsonb_build_object(
        'action', 'REPLAY_RESERVED',
        'replayed', true,
        'intent_id', v_existing.intent_id,
        'punch_type', v_existing.punch_type,
        'paired_checkin_id', v_existing.paired_checkin_id,
        'entry_id', v_existing.entry_id,
        'project_id', v_existing.project_id_snapshot,
        'project_version', v_existing.project_version_snapshot,
        'photo_required', v_existing.photo_required,
        'storage_bucket', v_existing.storage_bucket,
        'photo_storage_key', v_existing.photo_storage_key,
        'committed_photo_storage_key', v_existing.committed_photo_storage_key,
        'distance_meters_exact', v_existing.distance_meters_exact,
        'auto_closed_prior_checkin_id', v_existing.auto_closed_prior_checkin_id,
        'expires_at', pg_catalog.to_char(v_existing.expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'upload_url_expires_at', case
          when v_existing.upload_url_expires_at is not null then
            pg_catalog.to_char(v_existing.upload_url_expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
          else null
        end,
        'cleanup_eligible_final_at', case
          when v_existing.cleanup_eligible_final_at is not null then
            pg_catalog.to_char(v_existing.cleanup_eligible_final_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
          else null
        end
      );
    elsif v_existing.status = 'EXPIRED' then
      raise exception 'WORKER_ATTENDANCE_INTENT_EXPIRED' using errcode = 'PT409';
    else
      raise exception 'WORKER_ATTENDANCE_INTENT_ABORTED' using errcode = 'PT409';
    end if;
  end if;

  -- 2. Resolve episode (if p_entry_id is null, auto-select only if eligible_count = 1)
  if v_selected_entry_id is null then
    with linked as (
      select
        e.entry_id,
        e.first_work_date,
        public.worker_attendance__internal_diagnose_episode(
          s.state,
          e.deleted_at,
          e.voided_at,
          e.first_work_date,
          v_today_vn,
          public.worker_attendance__internal_episode_status(e.entry_id, v_today_vn),
          p.active,
          p.location_confirmed_at,
          p.location_latitude,
          p.location_longitude
        ) as diagnosis
      from public.worker_account_entry_links l
      join public.direct_entries e
        on e.entry_id = l.entry_id
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
      join public.direct_entry_projects p
        on p.project_id = e.project_id
      where l.worker_account_id = v_worker_account_id
        and l.link_state = 'VERIFIED'
    )
    select
      count(*) filter (where diagnosis = 'ELIGIBLE')::integer,
      (array_agg(entry_id) filter (where diagnosis = 'ELIGIBLE'))[1],
      (
        array_agg(
          diagnosis
          order by case diagnosis
            when 'NOT_STARTED' then 1
            when 'NOT_ON' then 2
            when 'PROJECT_INACTIVE' then 3
            when 'LOCATION_UNCONFIRMED' then 4
            else 5
          end,
          first_work_date desc
        ) filter (where diagnosis <> 'ELIGIBLE')
      )[1]
    into v_eligible_count, v_selected_entry_id, v_diag_reason
    from linked;

    if v_eligible_count > 1 then
      raise exception 'WORKER_ATTENDANCE_EPISODE_SELECTION_REQUIRED' using errcode = '22023';
    elsif v_eligible_count = 0 then
      perform public.worker_attendance__internal_raise_for_diagnosis(coalesce(v_diag_reason, 'NOT_FOUND'));
    end if;
  end if;

  -- 3. Lock direct_entries first, then worker_account_entry_links (matching T1A reconcile lock order)
  select e.*
    into v_entry
  from public.direct_entries e
  join public.worker_account_entry_links l
    on l.entry_id = e.entry_id
  where e.entry_id = v_selected_entry_id
    and l.worker_account_id = v_worker_account_id
    and l.link_state = 'VERIFIED'
  for share of e, l;

  if not found then
    raise exception 'WORKER_ATTENDANCE_EPISODE_NOT_FOUND' using errcode = 'P0002';
  end if;

  select s.state
    into v_sub_state
  from public.direct_entry_submissions s
  where s.submission_id = v_entry.submission_id;

  select p.*
    into v_proj
  from public.direct_entry_projects p
  where p.project_id = v_entry.project_id
  for share of p;

  v_latest_status := public.worker_attendance__internal_episode_status(v_entry.entry_id, v_today_vn);
  v_diag_reason := public.worker_attendance__internal_diagnose_episode(
    v_sub_state,
    v_entry.deleted_at,
    v_entry.voided_at,
    v_entry.first_work_date,
    v_today_vn,
    v_latest_status,
    v_proj.active,
    v_proj.location_confirmed_at,
    v_proj.location_latitude,
    v_proj.location_longitude
  );

  if v_diag_reason <> 'ELIGIBLE' then
    perform public.worker_attendance__internal_raise_for_diagnosis(v_diag_reason);
  end if;

  -- 4. Validate GPS & exact unrounded Haversine radius <= 200.0
  if p_latitude is null
     or p_longitude is null
     or p_accuracy_meters is null
     or p_gps_captured_at is null
     or p_latitude in ('NaN'::double precision, 'Infinity'::double precision, '-Infinity'::double precision)
     or p_longitude in ('NaN'::double precision, 'Infinity'::double precision, '-Infinity'::double precision)
     or p_accuracy_meters in ('NaN'::double precision, 'Infinity'::double precision, '-Infinity'::double precision)
     or p_latitude < -90.0 or p_latitude > 90.0
     or p_longitude < -180.0 or p_longitude > 180.0
     or p_accuracy_meters < 0.0
     or p_gps_captured_at in ('infinity'::timestamptz, '-infinity'::timestamptz) then
    raise exception 'WORKER_ATTENDANCE_GPS_INVALID' using errcode = '22023';
  end if;

  if p_accuracy_meters > v_max_accuracy_m then
    raise exception 'WORKER_ATTENDANCE_GPS_ACCURACY_TOO_POOR' using errcode = '22023';
  end if;

  if p_gps_captured_at > v_now + interval '30 seconds' then
    raise exception 'WORKER_ATTENDANCE_GPS_FUTURE_TIMESTAMP' using errcode = '22023';
  end if;

  if (v_now - p_gps_captured_at) > pg_catalog.make_interval(secs => v_max_gps_age_s) then
    raise exception 'WORKER_ATTENDANCE_GPS_STALE' using errcode = '22023';
  end if;

  v_distance := public.worker_attendance__internal_haversine_meters(
    p_latitude,
    p_longitude,
    v_proj.location_latitude::double precision,
    v_proj.location_longitude::double precision
  );

  if v_distance > 200.0 then
    raise exception 'WORKER_ATTENDANCE_OUT_OF_RADIUS' using errcode = '22023';
  end if;

  -- 5. Validate CHECK_IN / CHECK_OUT shift pairing
  if p_punch_type = 'CHECK_IN' then
    v_open_ci := public.worker_attendance__internal_find_open_checkin(v_worker_account_id);
    if v_open_ci.event_id is not null then
      if (v_now - v_open_ci.recorded_at) <= pg_catalog.make_interval(hours => v_max_shift_hours) then
        raise exception 'WORKER_ATTENDANCE_OPEN_SHIFT_EXISTS' using errcode = 'PT409';
      end if;
      v_auto_closed_prior_checkin_id := v_open_ci.event_id;
    end if;
    v_shift_business_date := v_today_vn;
  else
    if p_paired_checkin_id is not null then
      select ev.*
        into v_paired_ci
      from public.worker_attendance_events ev
      where ev.event_id = p_paired_checkin_id;

      if not found then
        raise exception 'WORKER_ATTENDANCE_PAIR_NOT_FOUND' using errcode = 'P0002';
      end if;

      if v_paired_ci.worker_account_id <> v_worker_account_id then
        raise exception 'WORKER_ATTENDANCE_CROSS_WORKER_PAIRING_FORBIDDEN' using errcode = '42501';
      end if;

      if v_paired_ci.punch_type <> 'CHECK_IN' then
        raise exception 'WORKER_ATTENDANCE_INVALID_PAIRING' using errcode = '22023';
      end if;
    else
      v_paired_ci := public.worker_attendance__internal_find_open_checkin(v_worker_account_id);
      if v_paired_ci.event_id is null then
        raise exception 'WORKER_ATTENDANCE_NO_OPEN_SHIFT' using errcode = 'PT409';
      end if;
    end if;

    if exists (
      select 1 from public.worker_attendance_events co where co.paired_checkin_id = v_paired_ci.event_id
    ) then
      raise exception 'WORKER_ATTENDANCE_SHIFT_ALREADY_CLOSED' using errcode = 'PT409';
    end if;

    if exists (
      select 1 from public.worker_attendance_events nx where nx.auto_closed_prior_checkin_id = v_paired_ci.event_id
    ) then
      raise exception 'WORKER_ATTENDANCE_SHIFT_ALREADY_AUTO_CLOSED' using errcode = 'PT409';
    end if;

    if (v_now - v_paired_ci.recorded_at) > pg_catalog.make_interval(hours => v_max_shift_hours) then
      raise exception 'WORKER_ATTENDANCE_SHIFT_PAIR_WINDOW_EXCEEDED' using errcode = 'PT409';
    end if;

    if v_paired_ci.entry_id <> v_entry.entry_id then
      raise exception 'WORKER_ATTENDANCE_EPISODE_MISMATCH' using errcode = 'PT409';
    end if;

    if v_paired_ci.project_id <> v_entry.project_id then
      raise exception 'WORKER_ATTENDANCE_SHIFT_PROJECT_MISMATCH' using errcode = 'PT409';
    end if;

    v_paired_id_used := v_paired_ci.event_id;
    v_shift_business_date := v_paired_ci.shift_business_date;
  end if;

  -- 6. Validate photo metadata when photo_required = true (must use <env>/staging/ prefix)
  if v_photo_required then
    if p_photo_storage_key is null
       or pg_catalog.length(pg_catalog.btrim(p_photo_storage_key)) not between 1 and 512
       or pg_catalog.btrim(p_photo_storage_key) !~ '^[^/]+/staging/.+'
       or p_photo_sha256 is null
       or p_photo_sha256 !~ '^[0-9a-f]{64}$'
       or p_photo_size_bytes is null
       or p_photo_size_bytes not between 1 and 10485760
       or p_photo_mime_type is null
       or p_photo_mime_type not in ('image/jpeg', 'image/png', 'image/webp')
       or p_storage_bucket is null
       or pg_catalog.length(pg_catalog.btrim(p_storage_bucket)) = 0 then
      raise exception 'WORKER_ATTENDANCE_PHOTO_METADATA_INVALID' using errcode = '22023';
    end if;
    v_committed_photo_key := pg_catalog.regexp_replace(
      pg_catalog.btrim(p_photo_storage_key),
      '^([^/]+)/staging/',
      '\1/active/'
    );
    v_upload_url_expires_at := v_now + interval '5 minutes';
    v_cleanup_eligible_final_at := v_upload_url_expires_at + pg_catalog.make_interval(secs => v_upload_inflight_grace_s);
  end if;

  insert into public.worker_attendance_intents (
    worker_account_id,
    entry_id,
    project_id_snapshot,
    project_version_snapshot,
    punch_type,
    paired_checkin_id,
    client_request_id,
    request_fingerprint,
    photo_required,
    storage_bucket,
    photo_storage_key,
    committed_photo_storage_key,
    photo_sha256,
    photo_size_bytes,
    photo_mime_type,
    latitude,
    longitude,
    accuracy_meters,
    gps_captured_at,
    project_latitude_snapshot,
    project_longitude_snapshot,
    radius_meters_used,
    distance_meters_exact,
    max_shift_hours_used,
    auto_closed_prior_checkin_id,
    status,
    expires_at,
    upload_url_expires_at,
    cleanup_eligible_final_at,
    created_at,
    updated_at
  ) values (
    v_worker_account_id,
    v_entry.entry_id,
    v_proj.project_id,
    v_proj.version,
    p_punch_type,
    v_paired_id_used,
    p_client_request_id,
    p_request_fingerprint,
    v_photo_required,
    case when v_photo_required then pg_catalog.btrim(p_storage_bucket) else null end,
    case when v_photo_required then pg_catalog.btrim(p_photo_storage_key) else null end,
    case when v_photo_required then v_committed_photo_key else null end,
    case when v_photo_required then p_photo_sha256 else null end,
    case when v_photo_required then p_photo_size_bytes else null end,
    case when v_photo_required then p_photo_mime_type else null end,
    p_latitude,
    p_longitude,
    p_accuracy_meters,
    p_gps_captured_at,
    v_proj.location_latitude,
    v_proj.location_longitude,
    200,
    v_distance,
    v_max_shift_hours,
    v_auto_closed_prior_checkin_id,
    case when v_photo_required then 'RESERVED' else 'CONFIRMED' end,
    v_now + interval '5 minutes',
    v_upload_url_expires_at,
    v_cleanup_eligible_final_at,
    v_now,
    v_now
  )
  returning * into v_intent;

  if not v_photo_required then
    v_commit_res := public.worker_attendance__internal_commit_event(
      v_worker_account_id,
      v_entry.entry_id,
      v_entry.employee_code,
      v_proj.project_id,
      v_proj.version,
      p_punch_type,
      v_paired_id_used,
      v_shift_business_date,
      v_now,
      p_latitude,
      p_longitude,
      p_accuracy_meters,
      p_gps_captured_at,
      v_proj.location_latitude,
      v_proj.location_longitude,
      200,
      v_distance,
      p_client_request_id,
      p_request_fingerprint,
      v_auto_closed_prior_checkin_id,
      false,
      null,
      null,
      null,
      null,
      null
    );

    update public.worker_attendance_intents
    set
      committed_event_id = (v_commit_res->>'event_id')::uuid,
      updated_at = v_now
    where intent_id = v_intent.intent_id;

    return pg_catalog.jsonb_build_object(
      'action', 'CONFIRMED',
      'replayed', false,
      'intent_id', v_intent.intent_id,
      'event_id', (v_commit_res->>'event_id')::uuid,
      'photo_id', null,
      'punch_type', p_punch_type,
      'entry_id', v_entry.entry_id,
      'project_id', v_proj.project_id,
      'project_version', v_proj.version,
      'shift_business_date', v_commit_res->>'shift_business_date',
      'recorded_at', v_commit_res->>'recorded_at',
      'distance_meters_exact', v_distance,
      'auto_closed_prior_checkin_id', v_auto_closed_prior_checkin_id,
      'staging_photo_storage_key', null,
      'committed_photo_storage_key', null
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'action', 'UPLOAD_PHOTO_REQUIRED',
    'replayed', false,
    'intent_id', v_intent.intent_id,
    'punch_type', p_punch_type,
    'paired_checkin_id', v_paired_id_used,
    'entry_id', v_entry.entry_id,
    'project_id', v_proj.project_id,
    'project_version', v_proj.version,
    'photo_required', v_intent.photo_required,
    'storage_bucket', v_intent.storage_bucket,
    'photo_storage_key', v_intent.photo_storage_key,
    'committed_photo_storage_key', v_intent.committed_photo_storage_key,
    'distance_meters_exact', v_distance,
    'auto_closed_prior_checkin_id', v_auto_closed_prior_checkin_id,
    'expires_at', pg_catalog.to_char(v_intent.expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'upload_url_expires_at', pg_catalog.to_char(v_intent.upload_url_expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'cleanup_eligible_final_at', pg_catalog.to_char(v_intent.cleanup_eligible_final_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  );
end;
$$;

revoke all on function public.worker_attendance_reserve_intent(uuid, uuid, uuid, uuid, text, uuid, uuid, text, double precision, double precision, double precision, timestamp with time zone, boolean, text, text, bigint, text, text, double precision, integer, integer, integer) from public, anon, authenticated, service_role;
grant execute on function public.worker_attendance_reserve_intent(uuid, uuid, uuid, uuid, text, uuid, uuid, text, double precision, double precision, double precision, timestamp with time zone, boolean, text, text, bigint, text, text, double precision, integer, integer, integer) to service_role;

-- 3. Get Intent For Confirm RPC (Authenticated worker preflight / replay lookup)
create or replace function public.worker_attendance_get_intent_for_confirm(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_session_id uuid,
  p_intent_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare
  v_wa public.worker_accounts%rowtype;
  v_intent public.worker_attendance_intents%rowtype;
  v_confirmed_result jsonb := null;
begin
  v_wa := public.worker_attendance__internal_assert_worker_session(p_auth_subject, p_app_user_id, p_session_id);

  select i.*
    into v_intent
  from public.worker_attendance_intents i
  where i.intent_id = p_intent_id
    and i.worker_account_id = v_wa.worker_account_id;

  if not found then
    raise exception 'WORKER_ATTENDANCE_INTENT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_intent.status = 'CONFIRMED' then
    v_confirmed_result := public.worker_attendance__internal_build_confirmed_result(v_intent.intent_id, 'REPLAY_CONFIRMED');
  end if;

  return pg_catalog.jsonb_build_object(
    'intent_id', v_intent.intent_id,
    'status', v_intent.status,
    'photo_required', v_intent.photo_required,
    'storage_bucket', v_intent.storage_bucket,
    'photo_storage_key', v_intent.photo_storage_key,
    'committed_photo_storage_key', v_intent.committed_photo_storage_key,
    'photo_sha256', v_intent.photo_sha256,
    'photo_size_bytes', v_intent.photo_size_bytes,
    'photo_mime_type', v_intent.photo_mime_type,
    'expires_at', pg_catalog.to_char(v_intent.expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'confirmed_result', v_confirmed_result
  );
end;
$$;

revoke all on function public.worker_attendance_get_intent_for_confirm(uuid, uuid, uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.worker_attendance_get_intent_for_confirm(uuid, uuid, uuid, uuid) to service_role;

-- 4. Confirm Intent RPC
create or replace function public.worker_attendance_confirm_intent(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_session_id uuid,
  p_intent_id uuid,
  p_photo_uploaded boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_wa public.worker_accounts%rowtype;
  v_worker_account_id uuid;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today_vn date := (v_now at time zone 'Asia/Ho_Chi_Minh')::date;
  v_intent public.worker_attendance_intents%rowtype;
  v_entry public.direct_entries%rowtype;
  v_sub_state text;
  v_proj public.direct_entry_projects%rowtype;
  v_latest_status text;
  v_diag_reason text;
  v_distance double precision;
  v_open_ci public.worker_attendance_events%rowtype;
  v_paired_ci public.worker_attendance_events%rowtype;
  v_auto_closed_prior_checkin_id uuid := null;
  v_shift_business_date date;
  v_commit_res jsonb;
begin
  v_wa := public.worker_attendance__internal_assert_worker_session(p_auth_subject, p_app_user_id, p_session_id);
  v_worker_account_id := v_wa.worker_account_id;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('worker-att'),
    pg_catalog.hashtext(v_worker_account_id::text)
  );

  select i.*
    into v_intent
  from public.worker_attendance_intents i
  where i.intent_id = p_intent_id
    and i.worker_account_id = v_worker_account_id
  for update;

  if not found then
    raise exception 'WORKER_ATTENDANCE_INTENT_NOT_FOUND' using errcode = 'P0002';
  end if;

  -- Re-lock worker_accounts & direct_entry_app_users (FOR SHARE) and re-verify
  -- session/lock state INSIDE the write tx before checking replay or committing.
  v_wa := public.worker_attendance__internal_lock_and_assert_worker_session(p_auth_subject, p_app_user_id, p_session_id);

  if v_intent.status = 'CONFIRMED' then
    return public.worker_attendance__internal_build_confirmed_result(v_intent.intent_id, 'REPLAY_CONFIRMED');
  end if;

  if v_intent.status = 'ABORTED' then
    raise exception 'WORKER_ATTENDANCE_INTENT_ABORTED' using errcode = 'PT409';
  end if;

  if v_intent.status = 'EXPIRED' or v_now >= v_intent.expires_at then
    raise exception 'WORKER_ATTENDANCE_INTENT_EXPIRED' using errcode = 'PT409';
  end if;

  if v_intent.photo_required and not coalesce(p_photo_uploaded, false) then
    raise exception 'WORKER_ATTENDANCE_PHOTO_UPLOAD_REQUIRED' using errcode = '22023';
  end if;

  -- Re-lock direct_entries first, then worker_account_entry_links (matching T1A reconcile lock order)
  select e.*
    into v_entry
  from public.direct_entries e
  join public.worker_account_entry_links l
    on l.entry_id = e.entry_id
  where e.entry_id = v_intent.entry_id
    and l.worker_account_id = v_worker_account_id
    and l.link_state = 'VERIFIED'
  for share of e, l;

  if not found then
    raise exception 'WORKER_ATTENDANCE_EPISODE_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_entry.project_id <> v_intent.project_id_snapshot then
    raise exception 'WORKER_ATTENDANCE_PROJECT_CHANGED' using errcode = 'PT409';
  end if;

  select s.state
    into v_sub_state
  from public.direct_entry_submissions s
  where s.submission_id = v_entry.submission_id;

  select p.*
    into v_proj
  from public.direct_entry_projects p
  where p.project_id = v_entry.project_id
  for share of p;

  v_latest_status := public.worker_attendance__internal_episode_status(v_entry.entry_id, v_today_vn);
  v_diag_reason := public.worker_attendance__internal_diagnose_episode(
    v_sub_state,
    v_entry.deleted_at,
    v_entry.voided_at,
    v_entry.first_work_date,
    v_today_vn,
    v_latest_status,
    v_proj.active,
    v_proj.location_confirmed_at,
    v_proj.location_latitude,
    v_proj.location_longitude
  );

  if v_diag_reason <> 'ELIGIBLE' then
    perform public.worker_attendance__internal_raise_for_diagnosis(v_diag_reason);
  end if;

  v_distance := public.worker_attendance__internal_haversine_meters(
    v_intent.latitude,
    v_intent.longitude,
    v_proj.location_latitude::double precision,
    v_proj.location_longitude::double precision
  );

  if v_distance > 200.0 then
    raise exception 'WORKER_ATTENDANCE_OUT_OF_RADIUS' using errcode = '22023';
  end if;

  if v_intent.punch_type = 'CHECK_IN' then
    v_open_ci := public.worker_attendance__internal_find_open_checkin(v_worker_account_id);
    if v_open_ci.event_id is not null then
      if (v_now - v_open_ci.recorded_at) <= pg_catalog.make_interval(hours => v_intent.max_shift_hours_used) then
        raise exception 'WORKER_ATTENDANCE_OPEN_SHIFT_EXISTS' using errcode = 'PT409';
      end if;
      v_auto_closed_prior_checkin_id := v_open_ci.event_id;
    end if;
    v_shift_business_date := v_today_vn;
  else
    select ev.*
      into v_paired_ci
    from public.worker_attendance_events ev
    where ev.event_id = v_intent.paired_checkin_id
      and ev.worker_account_id = v_worker_account_id;

    if not found then
      raise exception 'WORKER_ATTENDANCE_PAIR_NOT_FOUND' using errcode = 'P0002';
    end if;

    if exists (
      select 1 from public.worker_attendance_events co where co.paired_checkin_id = v_paired_ci.event_id
    ) then
      raise exception 'WORKER_ATTENDANCE_SHIFT_ALREADY_CLOSED' using errcode = 'PT409';
    end if;

    if exists (
      select 1 from public.worker_attendance_events nx where nx.auto_closed_prior_checkin_id = v_paired_ci.event_id
    ) then
      raise exception 'WORKER_ATTENDANCE_SHIFT_ALREADY_AUTO_CLOSED' using errcode = 'PT409';
    end if;

    if (v_now - v_paired_ci.recorded_at) > pg_catalog.make_interval(hours => v_intent.max_shift_hours_used) then
      raise exception 'WORKER_ATTENDANCE_SHIFT_PAIR_WINDOW_EXCEEDED' using errcode = 'PT409';
    end if;

    if v_paired_ci.entry_id <> v_entry.entry_id then
      raise exception 'WORKER_ATTENDANCE_EPISODE_MISMATCH' using errcode = 'PT409';
    end if;

    if v_paired_ci.project_id <> v_entry.project_id then
      raise exception 'WORKER_ATTENDANCE_SHIFT_PROJECT_MISMATCH' using errcode = 'PT409';
    end if;

    v_shift_business_date := v_paired_ci.shift_business_date;
  end if;

  v_commit_res := public.worker_attendance__internal_commit_event(
    v_worker_account_id,
    v_entry.entry_id,
    v_entry.employee_code,
    v_proj.project_id,
    v_proj.version,
    v_intent.punch_type,
    v_intent.paired_checkin_id,
    v_shift_business_date,
    v_now,
    v_intent.latitude,
    v_intent.longitude,
    v_intent.accuracy_meters,
    v_intent.gps_captured_at,
    v_proj.location_latitude,
    v_proj.location_longitude,
    200,
    v_distance,
    v_intent.client_request_id,
    v_intent.request_fingerprint,
    v_auto_closed_prior_checkin_id,
    v_intent.photo_required,
    v_intent.storage_bucket,
    v_intent.committed_photo_storage_key,
    v_intent.photo_sha256,
    v_intent.photo_size_bytes,
    v_intent.photo_mime_type
  );

  update public.worker_attendance_intents
  set
    status = 'CONFIRMED',
    committed_event_id = (v_commit_res->>'event_id')::uuid,
    updated_at = v_now
  where intent_id = v_intent.intent_id;

  return pg_catalog.jsonb_build_object(
    'action', 'CONFIRMED',
    'replayed', false,
    'intent_id', v_intent.intent_id,
    'event_id', (v_commit_res->>'event_id')::uuid,
    'photo_id', case when v_commit_res->>'photo_id' is not null then (v_commit_res->>'photo_id')::uuid else null end,
    'punch_type', v_intent.punch_type,
    'entry_id', v_entry.entry_id,
    'project_id', v_proj.project_id,
    'project_version', v_proj.version,
    'staging_photo_storage_key', v_intent.photo_storage_key,
    'committed_photo_storage_key', v_intent.committed_photo_storage_key,
    'shift_business_date', v_commit_res->>'shift_business_date',
    'recorded_at', v_commit_res->>'recorded_at',
    'distance_meters_exact', v_distance,
    'auto_closed_prior_checkin_id', v_auto_closed_prior_checkin_id
  );
end;
$$;

revoke all on function public.worker_attendance_confirm_intent(uuid, uuid, uuid, uuid, boolean) from public, anon, authenticated, service_role;
grant execute on function public.worker_attendance_confirm_intent(uuid, uuid, uuid, uuid, boolean) to service_role;

-- 5. Abort Intent RPC
create or replace function public.worker_attendance_abort_intent(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_session_id uuid,
  p_intent_id uuid,
  p_reason text default 'CLIENT_ABORTED'
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_wa public.worker_accounts%rowtype;
  v_worker_account_id uuid;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_intent public.worker_attendance_intents%rowtype;
begin
  v_wa := public.worker_attendance__internal_assert_worker_session(p_auth_subject, p_app_user_id, p_session_id);
  v_worker_account_id := v_wa.worker_account_id;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('worker-att'),
    pg_catalog.hashtext(v_worker_account_id::text)
  );

  select i.*
    into v_intent
  from public.worker_attendance_intents i
  where i.intent_id = p_intent_id
    and i.worker_account_id = v_worker_account_id
  for update;

  if not found then
    raise exception 'WORKER_ATTENDANCE_INTENT_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_wa := public.worker_attendance__internal_lock_and_assert_worker_session(p_auth_subject, p_app_user_id, p_session_id);

  if v_intent.status = 'CONFIRMED' then
    raise exception 'WORKER_ATTENDANCE_INTENT_ALREADY_CONFIRMED' using errcode = 'PT409';
  end if;

  if v_intent.status = 'ABORTED' then
    return pg_catalog.jsonb_build_object(
      'ok', true,
      'replayed', true,
      'intent_id', v_intent.intent_id,
      'status', v_intent.status,
      'abort_reason', v_intent.abort_reason,
      'photo_storage_key', v_intent.photo_storage_key,
      'committed_photo_storage_key', v_intent.committed_photo_storage_key,
      'cleanup_pending', (v_intent.reaped_at is null),
      'upload_url_expires_at', case
        when v_intent.upload_url_expires_at is not null then
          pg_catalog.to_char(v_intent.upload_url_expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        else null
      end,
      'cleanup_eligible_final_at', case
        when v_intent.cleanup_eligible_final_at is not null then
          pg_catalog.to_char(v_intent.cleanup_eligible_final_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        else null
      end
    );
  end if;

  update public.worker_attendance_intents
  set
    status = 'ABORTED',
    abort_reason = coalesce(nullif(pg_catalog.btrim(p_reason), ''), 'CLIENT_ABORTED'),
    reaped_at = case
      when photo_storage_key is null and committed_photo_storage_key is null then v_now
      else null
    end,
    next_reap_after = null,
    reaper_claim_token = null,
    reaper_claimed_at = null,
    updated_at = v_now
  where intent_id = v_intent.intent_id
  returning * into v_intent;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'replayed', false,
    'intent_id', v_intent.intent_id,
    'status', v_intent.status,
    'abort_reason', v_intent.abort_reason,
    'photo_storage_key', v_intent.photo_storage_key,
    'committed_photo_storage_key', v_intent.committed_photo_storage_key,
    'cleanup_pending', (v_intent.reaped_at is null),
    'upload_url_expires_at', case
      when v_intent.upload_url_expires_at is not null then
        pg_catalog.to_char(v_intent.upload_url_expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      else null
    end,
    'cleanup_eligible_final_at', case
      when v_intent.cleanup_eligible_final_at is not null then
        pg_catalog.to_char(v_intent.cleanup_eligible_final_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      else null
    end
  );
end;
$$;

revoke all on function public.worker_attendance_abort_intent(uuid, uuid, uuid, uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.worker_attendance_abort_intent(uuid, uuid, uuid, uuid, text) to service_role;

-- 6. Server-only Commit State Inspection RPC (safe even after account lock)
create or replace function public.worker_attendance_inspect_intent_commit_state(
  p_intent_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare
  v_intent public.worker_attendance_intents%rowtype;
  v_photo public.worker_attendance_photos%rowtype;
  v_confirmed boolean := false;
  v_committed_photo_referenced boolean := false;
  v_safe_to_delete_active_copy boolean := false;
  v_confirmed_result jsonb := null;
begin
  if p_intent_id is null then
    raise exception 'WORKER_ATTENDANCE_INTENT_REQUIRED' using errcode = '22023';
  end if;

  select i.*
    into v_intent
  from public.worker_attendance_intents i
  where i.intent_id = p_intent_id;

  if not found then
    return pg_catalog.jsonb_build_object(
      'found', false,
      'intent_id', p_intent_id,
      'status', null,
      'confirmed', false,
      'committed_event_id', null,
      'committed_photo_id', null,
      'committed_photo_referenced', false,
      'safe_to_delete_active_copy', false,
      'storage_bucket', null,
      'photo_storage_key', null,
      'committed_photo_storage_key', null,
      'confirmed_result', null
    );
  end if;

  v_confirmed := (v_intent.status = 'CONFIRMED' and v_intent.committed_event_id is not null);

  if v_intent.committed_photo_storage_key is not null then
    select ph.*
      into v_photo
    from public.worker_attendance_photos ph
    where ph.storage_key = v_intent.committed_photo_storage_key
    limit 1;
    v_committed_photo_referenced := found;
  end if;

  v_safe_to_delete_active_copy := (
    v_intent.committed_photo_storage_key is not null
    and not v_confirmed
    and not v_committed_photo_referenced
  );

  if v_confirmed then
    v_confirmed_result := public.worker_attendance__internal_build_confirmed_result(v_intent.intent_id, 'REPLAY_CONFIRMED');
  end if;

  return pg_catalog.jsonb_build_object(
    'found', true,
    'intent_id', v_intent.intent_id,
    'status', v_intent.status,
    'confirmed', v_confirmed,
    'committed_event_id', v_intent.committed_event_id,
    'committed_photo_id', v_photo.photo_id,
    'committed_photo_referenced', v_committed_photo_referenced,
    'safe_to_delete_active_copy', v_safe_to_delete_active_copy,
    'storage_bucket', v_intent.storage_bucket,
    'photo_storage_key', v_intent.photo_storage_key,
    'committed_photo_storage_key', v_intent.committed_photo_storage_key,
    'confirmed_result', v_confirmed_result
  );
end;
$$;

revoke all on function public.worker_attendance_inspect_intent_commit_state(uuid) from public, anon, authenticated, service_role;
grant execute on function public.worker_attendance_inspect_intent_commit_state(uuid) to service_role;

-- 7. Claim Expired Intents RPC (atomically transitions RESERVED -> EXPIRED)
create or replace function public.worker_attendance_claim_expired_intents(
  p_limit integer default 50,
  p_claim_stale_minutes integer default 10
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_limit integer := greatest(1, least(coalesce(p_limit, 50), 500));
  v_stale_mins integer := greatest(1, coalesce(p_claim_stale_minutes, 10));
  v_claim_token text := gen_random_uuid()::text;
  v_items jsonb := '[]'::jsonb;
begin
  with candidates as (
    select i.intent_id
    from public.worker_attendance_intents i
    where i.reaped_at is null
      and i.committed_event_id is null
      and i.status <> 'CONFIRMED'
      and (
        (i.status = 'RESERVED' and i.expires_at <= v_now)
        or i.status = 'EXPIRED'
        or (i.status = 'ABORTED' and (i.photo_storage_key is not null or i.committed_photo_storage_key is not null))
      )
      and (i.next_reap_after is null or i.next_reap_after <= v_now)
      and (
        i.reaper_claim_token is null
        or i.reaper_claimed_at <= v_now - pg_catalog.make_interval(mins => v_stale_mins)
      )
    order by coalesce(i.next_reap_after, i.expires_at) asc, i.intent_id asc
    limit v_limit
    for update skip locked
  ),
  claimed as (
    update public.worker_attendance_intents i
    set
      status = case when i.status = 'RESERVED' then 'EXPIRED' else i.status end,
      reaper_claim_token = v_claim_token,
      reaper_claimed_at = v_now,
      updated_at = v_now
    from candidates c
    where i.intent_id = c.intent_id
      and i.status <> 'CONFIRMED'
      and i.committed_event_id is null
    returning i.*
  )
  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'intent_id', cl.intent_id,
        'worker_account_id', cl.worker_account_id,
        'status', cl.status,
        'storage_bucket', cl.storage_bucket,
        'photo_storage_key', cl.photo_storage_key,
        'committed_photo_storage_key', cl.committed_photo_storage_key,
        'committed_photo_referenced', (
          cl.committed_photo_storage_key is not null
          and exists (
            select 1
            from public.worker_attendance_photos p
            where p.storage_key = cl.committed_photo_storage_key
          )
        ),
        'safe_to_delete_active_copy', (
          cl.committed_photo_storage_key is not null
          and cl.committed_event_id is null
          and cl.status <> 'CONFIRMED'
          and not exists (
            select 1
            from public.worker_attendance_photos p
            where p.storage_key = cl.committed_photo_storage_key
          )
        ),
        'expires_at', pg_catalog.to_char(cl.expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'upload_url_expires_at', case
          when cl.upload_url_expires_at is not null then
            pg_catalog.to_char(cl.upload_url_expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
          else null
        end,
        'cleanup_eligible_final_at', case
          when cl.cleanup_eligible_final_at is not null then
            pg_catalog.to_char(cl.cleanup_eligible_final_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
          else null
        end
      )
      order by coalesce(cl.next_reap_after, cl.expires_at) asc, cl.intent_id asc
    ),
    '[]'::jsonb
  )
  into v_items
  from claimed cl;

  return pg_catalog.jsonb_build_object(
    'claim_token', v_claim_token,
    'claimed_count', pg_catalog.jsonb_array_length(v_items),
    'items', v_items
  );
end;
$$;

revoke all on function public.worker_attendance_claim_expired_intents(integer, integer) from public, anon, authenticated, service_role;
grant execute on function public.worker_attendance_claim_expired_intents(integer, integer) to service_role;

-- 8. Complete Expired Intent RPC (tracks both staging grace window & active-copy cleanup)
create or replace function public.worker_attendance_complete_expired_intent(
  p_intent_id uuid,
  p_claim_token text,
  p_reason text default 'TTL_EXPIRED',
  p_object_deleted boolean default false,
  p_recheck_delay_seconds integer default 60,
  p_active_copy_cleaned boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_recheck_delay_s integer := greatest(1, least(coalesce(p_recheck_delay_seconds, 60), 3600));
  v_intent public.worker_attendance_intents%rowtype;
  v_staging_done boolean := false;
  v_active_done boolean := false;
  v_can_finalize boolean := false;
  v_next_reap timestamptz := null;
begin
  select i.*
    into v_intent
  from public.worker_attendance_intents i
  where i.intent_id = p_intent_id
  for update;

  if not found then
    raise exception 'WORKER_ATTENDANCE_INTENT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_intent.reaper_claim_token is distinct from p_claim_token then
    raise exception 'WORKER_ATTENDANCE_REAPER_CLAIM_MISMATCH' using errcode = 'PT409';
  end if;

  if v_intent.status = 'CONFIRMED' or v_intent.committed_event_id is not null then
    raise exception 'WORKER_ATTENDANCE_INTENT_ALREADY_CONFIRMED' using errcode = 'PT409';
  end if;

  v_staging_done := (v_intent.photo_storage_key is null)
    or (v_intent.cleanup_eligible_final_at is null)
    or (v_now >= v_intent.cleanup_eligible_final_at);

  v_active_done := (v_intent.committed_photo_storage_key is null)
    or coalesce(p_active_copy_cleaned, false);

  v_can_finalize := v_staging_done and v_active_done;

  if not v_can_finalize then
    if not v_staging_done and v_intent.cleanup_eligible_final_at is not null then
      v_next_reap := least(
        v_intent.cleanup_eligible_final_at,
        v_now + pg_catalog.make_interval(secs => v_recheck_delay_s)
      );
    else
      v_next_reap := v_now + pg_catalog.make_interval(secs => v_recheck_delay_s);
    end if;
  end if;

  update public.worker_attendance_intents
  set
    status = case when status = 'ABORTED' then 'ABORTED' else 'EXPIRED' end,
    abort_reason = case
      when status = 'ABORTED' then coalesce(abort_reason, nullif(pg_catalog.btrim(p_reason), ''), 'CLIENT_ABORTED')
      else coalesce(nullif(pg_catalog.btrim(p_reason), ''), 'TTL_EXPIRED')
    end,
    reaped_at = case when v_can_finalize then v_now else null end,
    next_reap_after = v_next_reap,
    reaper_claim_token = null,
    reaper_claimed_at = null,
    updated_at = v_now
  where intent_id = v_intent.intent_id
  returning * into v_intent;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'finalized', v_can_finalize,
    'cleanup_pending', (not v_can_finalize),
    'object_deleted', coalesce(p_object_deleted, false),
    'active_copy_cleaned', v_active_done,
    'intent_id', v_intent.intent_id,
    'status', v_intent.status,
    'abort_reason', v_intent.abort_reason,
    'reaped_at', case
      when v_intent.reaped_at is not null then
        pg_catalog.to_char(v_intent.reaped_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      else null
    end,
    'next_reap_after', case
      when v_intent.next_reap_after is not null then
        pg_catalog.to_char(v_intent.next_reap_after at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      else null
    end,
    'cleanup_eligible_final_at', case
      when v_intent.cleanup_eligible_final_at is not null then
        pg_catalog.to_char(v_intent.cleanup_eligible_final_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      else null
    end
  );
end;
$$;

revoke all on function public.worker_attendance_complete_expired_intent(uuid, text, text, boolean, integer, boolean) from public, anon, authenticated, service_role;
grant execute on function public.worker_attendance_complete_expired_intent(uuid, text, text, boolean, integer, boolean) to service_role;

-- 9. Claim Expired 60-Day Photos RPC (strictly excludes LEGAL_HOLD)
create or replace function public.worker_attendance_claim_expired_photos(
  p_limit integer default 50,
  p_claim_stale_minutes integer default 10
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_limit integer := greatest(1, least(coalesce(p_limit, 50), 500));
  v_stale_mins integer := greatest(1, coalesce(p_claim_stale_minutes, 10));
  v_claim_token text := gen_random_uuid()::text;
  v_items jsonb := '[]'::jsonb;
begin
  with candidates as (
    select ph.photo_id
    from public.worker_attendance_photos ph
    where (
      (ph.lifecycle_status = 'ACTIVE' and ph.expires_at <= v_now)
      or (
        ph.lifecycle_status = 'PURGE_CLAIMED'
        and ph.purge_claimed_at <= v_now - pg_catalog.make_interval(mins => v_stale_mins)
      )
    )
    order by ph.expires_at asc, ph.photo_id asc
    limit v_limit
    for update skip locked
  ),
  claimed as (
    update public.worker_attendance_photos ph
    set
      lifecycle_status = 'PURGE_CLAIMED',
      purge_claim_token = v_claim_token,
      purge_claimed_at = v_now
    from candidates c
    where ph.photo_id = c.photo_id
    returning ph.*
  )
  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'photo_id', cl.photo_id,
        'event_id', cl.event_id,
        'worker_account_id', cl.worker_account_id,
        'storage_bucket', cl.storage_bucket,
        'storage_key', cl.storage_key,
        'expires_at', pg_catalog.to_char(cl.expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      )
      order by cl.expires_at asc, cl.photo_id asc
    ),
    '[]'::jsonb
  )
  into v_items
  from claimed cl;

  return pg_catalog.jsonb_build_object(
    'claim_token', v_claim_token,
    'claimed_count', pg_catalog.jsonb_array_length(v_items),
    'items', v_items
  );
end;
$$;

revoke all on function public.worker_attendance_claim_expired_photos(integer, integer) from public, anon, authenticated, service_role;
grant execute on function public.worker_attendance_claim_expired_photos(integer, integer) to service_role;

-- 10. Complete Photo Purge RPC
create or replace function public.worker_attendance_complete_photo_purge(
  p_photo_id uuid,
  p_claim_token text,
  p_purge_reason text default 'RETENTION_60D_EXPIRED'
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_photo public.worker_attendance_photos%rowtype;
begin
  select ph.*
    into v_photo
  from public.worker_attendance_photos ph
  where ph.photo_id = p_photo_id
  for update;

  if not found then
    raise exception 'WORKER_ATTENDANCE_PHOTO_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_photo.lifecycle_status <> 'PURGE_CLAIMED'
     or v_photo.purge_claim_token is distinct from p_claim_token then
    raise exception 'WORKER_ATTENDANCE_PHOTO_PURGE_CLAIM_MISMATCH' using errcode = 'PT409';
  end if;

  update public.worker_attendance_photos
  set
    lifecycle_status = 'PURGED',
    purged_at = v_now,
    purge_reason = coalesce(nullif(pg_catalog.btrim(p_purge_reason), ''), 'RETENTION_60D_EXPIRED'),
    purge_claim_token = null
  where photo_id = v_photo.photo_id
  returning * into v_photo;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'photo_id', v_photo.photo_id,
    'event_id', v_photo.event_id,
    'lifecycle_status', v_photo.lifecycle_status,
    'purged_at', pg_catalog.to_char(v_photo.purged_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  );
end;
$$;

revoke all on function public.worker_attendance_complete_photo_purge(uuid, text, text) from public, anon, authenticated, service_role;
grant execute on function public.worker_attendance_complete_photo_purge(uuid, text, text) to service_role;

-- 11. Legal Hold RPC (HR ALL only)
create or replace function public.worker_attendance_set_photo_legal_hold(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_photo_id uuid,
  p_hold boolean,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_photo public.worker_attendance_photos%rowtype;
  v_reason text := nullif(pg_catalog.btrim(coalesce(p_reason, '')), '');
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  if not public.direct_entry_authz__internal_has_paired_capability(
    p_app_user_id, 'entry_admin', 'ALL', null
  ) then
    raise exception 'WORKER_ATTENDANCE_ACCESS_DENIED' using errcode = '42501';
  end if;

  if coalesce(p_hold, true) and v_reason is null then
    raise exception 'WORKER_ATTENDANCE_LEGAL_HOLD_REASON_REQUIRED' using errcode = '22023';
  end if;

  select ph.*
    into v_photo
  from public.worker_attendance_photos ph
  where ph.photo_id = p_photo_id
  for update;

  if not found then
    raise exception 'WORKER_ATTENDANCE_PHOTO_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_photo.lifecycle_status = 'PURGED' then
    raise exception 'WORKER_ATTENDANCE_PHOTO_ALREADY_PURGED' using errcode = 'PT409';
  end if;

  if v_photo.lifecycle_status = 'PURGE_CLAIMED' then
    raise exception 'WORKER_ATTENDANCE_PHOTO_PURGE_IN_PROGRESS' using errcode = 'PT409';
  end if;

  if coalesce(p_hold, true) then
    update public.worker_attendance_photos
    set
      lifecycle_status = 'LEGAL_HOLD',
      legal_hold_reason = v_reason,
      legal_hold_by_user_id = p_app_user_id,
      legal_hold_at = v_now
    where photo_id = v_photo.photo_id
    returning * into v_photo;
  else
    update public.worker_attendance_photos
    set
      lifecycle_status = 'ACTIVE',
      legal_hold_reason = null,
      legal_hold_by_user_id = null,
      legal_hold_at = null
    where photo_id = v_photo.photo_id
    returning * into v_photo;
  end if;

  return pg_catalog.jsonb_build_object(
    'photo_id', v_photo.photo_id,
    'event_id', v_photo.event_id,
    'lifecycle_status', v_photo.lifecycle_status,
    'legal_hold_reason', v_photo.legal_hold_reason,
    'legal_hold_by_user_id', v_photo.legal_hold_by_user_id
  );
end;
$$;

revoke all on function public.worker_attendance_set_photo_legal_hold(uuid, uuid, uuid, boolean, text) from public, anon, authenticated, service_role;
grant execute on function public.worker_attendance_set_photo_legal_hold(uuid, uuid, uuid, boolean, text) to service_role;

-- 12. HR vs QLDA Reconciliation List RPC
create or replace function public.worker_attendance_reconciliation_list(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_from_date date,
  p_to_date date,
  p_project_id text default null,
  p_page integer default 1,
  p_page_size integer default 25,
  p_max_shift_hours integer default 16
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today_vn date := (v_now at time zone 'Asia/Ho_Chi_Minh')::date;
  v_from_date date := coalesce(p_from_date, v_today_vn - 6);
  v_to_date date := coalesce(p_to_date, v_today_vn);
  v_page integer := coalesce(p_page, 1);
  v_page_size integer := coalesce(p_page_size, 25);
  v_offset integer;
  v_max_hours integer := coalesce(p_max_shift_hours, 16);
  v_is_hr boolean := false;
  v_total_count integer := 0;
  v_total_pages integer := 0;
  v_summary jsonb;
  v_items jsonb := '[]'::jsonb;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  if v_max_hours < 1 or v_max_hours > 48 then
    raise exception 'WORKER_ATTENDANCE_INVALID_SHIFT_WINDOW' using errcode = '22023';
  end if;

  v_is_hr := public.direct_entry_authz__internal_has_paired_capability(
    p_app_user_id, 'entry_admin', 'ALL', null
  );

  if not v_is_hr then
    if p_project_id is not null then
      if not public.direct_entry_actor_is_assigned_project_manager(p_app_user_id, p_project_id) then
        raise exception 'WORKER_ATTENDANCE_ACCESS_DENIED' using errcode = '42501';
      end if;
    elsif not public.direct_entry_actor_has_project_assignment(p_app_user_id) then
      raise exception 'WORKER_ATTENDANCE_ACCESS_DENIED' using errcode = '42501';
    end if;
  end if;

  if v_from_date > v_to_date or (v_to_date - v_from_date) > 366 then
    raise exception 'WORKER_ATTENDANCE_RANGE_INVALID' using errcode = '22023';
  end if;

  if v_page < 1 or v_page > 10000 or v_page_size < 1 or v_page_size > 100 then
    raise exception 'WORKER_ATTENDANCE_PAGINATION_INVALID' using errcode = '22023';
  end if;

  v_offset := (v_page - 1) * v_page_size;

  with scoped_shifts as (
    select
      ci.event_id as checkin_event_id,
      co.event_id as checkout_event_id,
      ci.worker_account_id,
      ci.entry_id,
      ci.employee_code_snapshot,
      ci.project_id,
      prj.display_name as project_display_name,
      ci.project_version_snapshot,
      de.project_id as current_entry_project_id,
      curr_prj.display_name as current_entry_project_display_name,
      (co.event_id is null and de.project_id is distinct from ci.project_id) as project_changed_mid_shift,
      ci.shift_business_date,
      ci.recorded_at as checkin_at,
      co.recorded_at as checkout_at,
      ci.distance_meters_exact as checkin_distance_meters_exact,
      co.distance_meters_exact as checkout_distance_meters_exact,
      nx.event_id as auto_closed_by_checkin_id,
      (nx.event_id is not null) as auto_closed,
      case
        when co.event_id is not null then 'COMPLETED'
        when de.project_id is distinct from ci.project_id then 'PROJECT_CHANGED_MID_SHIFT'
        when nx.event_id is not null
          or (v_now - ci.recorded_at) > pg_catalog.make_interval(hours => v_max_hours)
          then 'MISSING_CHECKOUT'
        else 'OPEN'
      end as shift_status,
      ci_ph.photo_id as checkin_photo_id,
      ci_ph.lifecycle_status as checkin_photo_status,
      co_ph.photo_id as checkout_photo_id,
      co_ph.lifecycle_status as checkout_photo_status
    from public.worker_attendance_events ci
    join public.direct_entries de
      on de.entry_id = ci.entry_id
    join public.direct_entry_projects prj
      on prj.project_id = ci.project_id
    left join public.direct_entry_projects curr_prj
      on curr_prj.project_id = de.project_id
    left join public.worker_attendance_events co
      on co.paired_checkin_id = ci.event_id
     and co.punch_type = 'CHECK_OUT'
    left join public.worker_attendance_events nx
      on nx.auto_closed_prior_checkin_id = ci.event_id
    left join public.worker_attendance_photos ci_ph
      on ci_ph.event_id = ci.event_id
    left join public.worker_attendance_photos co_ph
      on co_ph.event_id = co.event_id
    where ci.punch_type = 'CHECK_IN'
      and ci.shift_business_date between v_from_date and v_to_date
      and (p_project_id is null or ci.project_id = p_project_id)
      and (
        v_is_hr
        or public.direct_entry_actor_is_assigned_project_manager(p_app_user_id, ci.project_id)
      )
  ),
  agg as (
    select
      count(*)::integer as total_count,
      count(*) filter (where shift_status = 'COMPLETED')::integer as completed_count,
      count(*) filter (where shift_status = 'OPEN')::integer as open_count,
      count(*) filter (where shift_status = 'MISSING_CHECKOUT')::integer as missing_checkout_count,
      count(*) filter (where shift_status = 'PROJECT_CHANGED_MID_SHIFT')::integer as project_changed_mid_shift_count
    from scoped_shifts
  ),
  paged as (
    select *
    from scoped_shifts
    order by shift_business_date desc, checkin_at desc, checkin_event_id desc
    offset v_offset
    limit v_page_size
  )
  select
    a.total_count,
    pg_catalog.jsonb_build_object(
      'total_shifts', a.total_count,
      'completed_count', a.completed_count,
      'open_count', a.open_count,
      'missing_checkout_count', a.missing_checkout_count,
      'project_changed_mid_shift_count', a.project_changed_mid_shift_count
    ),
    coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'checkin_event_id', p.checkin_event_id,
            'checkout_event_id', p.checkout_event_id,
            'worker_account_id', p.worker_account_id,
            'entry_id', p.entry_id,
            'employee_code_snapshot', p.employee_code_snapshot,
            'project_id', p.project_id,
            'project_display_name', p.project_display_name,
            'project_version_snapshot', p.project_version_snapshot,
            'current_entry_project_id', p.current_entry_project_id,
            'current_entry_project_display_name', p.current_entry_project_display_name,
            'project_changed_mid_shift', p.project_changed_mid_shift,
            'needs_reconciliation', (p.shift_status in ('MISSING_CHECKOUT', 'PROJECT_CHANGED_MID_SHIFT')),
            'shift_business_date', p.shift_business_date::text,
            'checkin_at', pg_catalog.to_char(p.checkin_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
            'checkout_at', case
              when p.checkout_at is not null then
                pg_catalog.to_char(p.checkout_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
              else null
            end,
            'checkin_distance_meters_exact', p.checkin_distance_meters_exact,
            'checkout_distance_meters_exact', p.checkout_distance_meters_exact,
            'shift_status', p.shift_status,
            'auto_closed', p.auto_closed,
            'auto_closed_by_checkin_id', p.auto_closed_by_checkin_id,
            'checkin_photo_id', p.checkin_photo_id,
            'checkin_photo_status', p.checkin_photo_status,
            'checkout_photo_id', p.checkout_photo_id,
            'checkout_photo_status', p.checkout_photo_status
          )
          order by p.shift_business_date desc, p.checkin_at desc, p.checkin_event_id desc
        )
        from paged p
      ),
      '[]'::jsonb
    )
  into v_total_count, v_summary, v_items
  from agg a;

  v_total_pages := case when v_total_count = 0 then 0 else ((v_total_count + v_page_size - 1) / v_page_size) end;

  return pg_catalog.jsonb_build_object(
    'actor_scope', case when v_is_hr then 'HR_ALL' else 'PROJECT_MANAGER' end,
    'from_date', v_from_date::text,
    'to_date', v_to_date::text,
    'project_id', p_project_id,
    'summary', v_summary,
    'pagination', pg_catalog.jsonb_build_object(
      'page', v_page,
      'page_size', v_page_size,
      'total_count', v_total_count,
      'total_pages', v_total_pages
    ),
    'items', v_items
  );
end;
$$;

revoke all on function public.worker_attendance_reconciliation_list(uuid, uuid, date, date, text, integer, integer, integer) from public, anon, authenticated, service_role;
grant execute on function public.worker_attendance_reconciliation_list(uuid, uuid, date, date, text, integer, integer, integer) to service_role;

-- =============================================================================
-- SECTION 4: Fail-Closed Postcheck (Role-safe owner alignment, RLS & ACLs)
-- =============================================================================

do $postcheck$
declare
  v_service_rpcs text[] := array[
    'public.worker_attendance_get_context(uuid, uuid, uuid, integer)',
    'public.worker_attendance_reserve_intent(uuid, uuid, uuid, uuid, text, uuid, uuid, text, double precision, double precision, double precision, timestamp with time zone, boolean, text, text, bigint, text, text, double precision, integer, integer, integer)',
    'public.worker_attendance_get_intent_for_confirm(uuid, uuid, uuid, uuid)',
    'public.worker_attendance_confirm_intent(uuid, uuid, uuid, uuid, boolean)',
    'public.worker_attendance_abort_intent(uuid, uuid, uuid, uuid, text)',
    'public.worker_attendance_inspect_intent_commit_state(uuid)',
    'public.worker_attendance_claim_expired_intents(integer, integer)',
    'public.worker_attendance_complete_expired_intent(uuid, text, text, boolean, integer, boolean)',
    'public.worker_attendance_claim_expired_photos(integer, integer)',
    'public.worker_attendance_complete_photo_purge(uuid, text, text)',
    'public.worker_attendance_set_photo_legal_hold(uuid, uuid, uuid, boolean, text)',
    'public.worker_attendance_reconciliation_list(uuid, uuid, date, date, text, integer, integer, integer)'
  ];
  v_internal_fns text[] := array[
    'public.worker_attendance__internal_events_immutable()',
    'public.worker_attendance__internal_haversine_meters(double precision, double precision, double precision, double precision)',
    'public.worker_attendance__internal_assert_worker_session(uuid, uuid, uuid)',
    'public.worker_attendance__internal_lock_and_assert_worker_session(uuid, uuid, uuid)',
    'public.worker_attendance__internal_episode_status(uuid, date)',
    'public.worker_attendance__internal_diagnose_episode(text, timestamp with time zone, timestamp with time zone, date, date, text, boolean, timestamp with time zone, numeric, numeric)',
    'public.worker_attendance__internal_find_open_checkin(uuid)',
    'public.worker_attendance__internal_raise_for_diagnosis(text)',
    'public.worker_attendance__internal_build_confirmed_result(uuid, text)',
    'public.worker_attendance__internal_commit_event(uuid, uuid, text, text, integer, text, uuid, date, timestamp with time zone, double precision, double precision, double precision, timestamp with time zone, numeric, numeric, integer, double precision, uuid, text, uuid, boolean, text, text, text, bigint, text)'
  ];
  v_tables text[] := array[
    'public.worker_attendance_events',
    'public.worker_attendance_intents',
    'public.worker_attendance_photos'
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
    raise exception 'Worker attendance migration postcheck failed: base owner missing' using errcode = '55000';
  end if;

  v_can_set_owner := pg_catalog.pg_has_role(current_user, v_base_owner_oid, 'SET');

  foreach v_tbl in array v_tables loop
    v_tbl_oid := pg_catalog.to_regclass(v_tbl);
    if v_tbl_oid is null then
      raise exception 'Worker attendance migration postcheck failed: missing table %', v_tbl using errcode = '55000';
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
      raise exception 'Worker attendance migration postcheck failed: RLS/ACL drift on %', v_tbl using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_service_rpcs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Worker attendance migration postcheck failed: missing RPC %', v_sig using errcode = '55000';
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
      raise exception 'Worker attendance migration postcheck failed: definer/search_path invalid on %', v_sig using errcode = '55000';
    end if;

    if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'Worker attendance migration postcheck failed: RPC ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_internal_fns loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Worker attendance migration postcheck failed: missing internal fn %', v_sig using errcode = '55000';
    end if;
    select p.proowner into v_proc_owner from pg_catalog.pg_proc p where p.oid = v_oid;
    if v_can_set_owner and v_proc_owner is distinct from v_base_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_base_owner);
    end if;
    execute pg_catalog.format('revoke all on function %s from public, anon, authenticated, service_role', v_sig);

    if v_sig <> 'public.worker_attendance__internal_events_immutable()' then
      select p.prosecdef, p.proconfig
        into v_rec
        from pg_catalog.pg_proc p
       where p.oid = v_oid;

      if not coalesce(v_rec.prosecdef, false)
         or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[]))) then
        raise exception 'Worker attendance migration postcheck failed: internal definer/search_path invalid on %', v_sig using errcode = '55000';
      end if;
    end if;

    if pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE') then
      raise exception 'Worker attendance migration postcheck failed: internal ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;
end
$postcheck$;

commit;

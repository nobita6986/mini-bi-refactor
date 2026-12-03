-- =============================================================================
-- Worker Attendance Mid-Shift Project Transfer & Snapshot-Consistent Export:
--   1. Add immutable-safe auto_closed_prior_reason column + check constraints
--      on public.worker_attendance_events
--   2. Add shared internal helpers:
--        - worker_attendance__internal_detect_mid_shift_project_change
--        - worker_attendance__internal_commit_event_v2
--        - worker_attendance__internal_validate_reconciliation_filters
--        - worker_attendance__internal_reconciliation_rows
--   3. Update worker_attendance_get_context (immediate stale_open_shift on
--      transfer + synchronize eligible_episodes / ineligible_episodes to B)
--   4. Update worker_attendance_record_punch (<16h auto-close ONLY for exact
--      transfer target B, parallel C blocked PT409, reason persistence)
--   5. Update worker_attendance_list_history (auto-closed shift leaves OPEN)
--   6. Update worker_attendance_reconciliation_list_v2 & add single-snapshot
--      worker_attendance_reconciliation_export (preserving MISSING_CHECKOUT
--      when legacy auto_closed_prior_reason IS NULL and de.project_id = ci.project_id)
--   7. Fail-closed postcheck
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Immutable-safe Schema Addition
-- =============================================================================

alter table public.worker_attendance_events
  add column if not exists auto_closed_prior_reason text null;

do $add_autoclose_reason_chk$
begin
  if not exists (
    select 1
      from pg_catalog.pg_constraint c
     where c.conrelid = 'public.worker_attendance_events'::pg_catalog.regclass
       and c.conname = 'worker_attendance_events_autoclosed_reason_values_chk'
  ) then
    alter table public.worker_attendance_events
      add constraint worker_attendance_events_autoclosed_reason_values_chk
      check (
        auto_closed_prior_reason is null
        or auto_closed_prior_reason in ('MISSING_CHECKOUT', 'PROJECT_CHANGED_MID_SHIFT')
      );
  end if;

  if not exists (
    select 1
      from pg_catalog.pg_constraint c
     where c.conrelid = 'public.worker_attendance_events'::pg_catalog.regclass
       and c.conname = 'worker_attendance_events_autoclosed_reason_chk'
  ) then
    alter table public.worker_attendance_events
      add constraint worker_attendance_events_autoclosed_reason_chk
      check (
        auto_closed_prior_reason is null
        or auto_closed_prior_checkin_id is not null
      );
  end if;
end
$add_autoclose_reason_chk$;

-- =============================================================================
-- SECTION 2: Shared Internal Helpers (revoked from ALL incl. service_role)
-- =============================================================================

create or replace function public.worker_attendance__internal_detect_mid_shift_project_change(
  p_worker_account_id uuid,
  p_open_entry_id uuid,
  p_open_project_id text,
  p_today_vn date
)
returns table (
  is_changed boolean,
  current_project_id text
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare
  v_open_entry_project_id text := null;
  v_open_sub_state text := null;
  v_open_deleted_at timestamptz := null;
  v_open_voided_at timestamptz := null;
  v_open_first_work_date date := null;
  v_open_proj_active boolean := false;
  v_open_link_id uuid := null;
  v_new_project_id text := null;
begin
  select
    e.project_id,
    s.state,
    e.deleted_at,
    e.voided_at,
    e.first_work_date,
    p.active,
    l.link_id
    into
      v_open_entry_project_id,
      v_open_sub_state,
      v_open_deleted_at,
      v_open_voided_at,
      v_open_first_work_date,
      v_open_proj_active,
      v_open_link_id
    from public.direct_entries e
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
    join public.direct_entry_projects p
      on p.project_id = e.project_id
    left join public.worker_account_entry_links l
      on l.entry_id = e.entry_id
     and l.worker_account_id = p_worker_account_id
     and l.link_state = 'VERIFIED'
   where e.entry_id = p_open_entry_id;

  -- Case A: Same entry_id edited to a different project
  if found and v_open_entry_project_id is distinct from p_open_project_id then
    return query select true, v_open_entry_project_id;
    return;
  end if;

  -- Case B: Original entry_id is still verified, submitted, non-deleted/voided, started, ON, active project
  if found
     and v_open_link_id is not null
     and v_open_sub_state = 'SUBMITTED'
     and v_open_deleted_at is null
     and v_open_voided_at is null
     and v_open_first_work_date <= p_today_vn
     and coalesce(v_open_proj_active, false) = true
     and v_open_entry_project_id = p_open_project_id
     and public.worker_attendance__internal_episode_status(p_open_entry_id, p_today_vn) = 'ON' then
    return query select false, v_open_entry_project_id;
    return;
  end if;

  -- Case C: Another active ON verified/submitted/non-deleted/non-voided/started/active-project episode at open project
  if exists (
    select 1
      from public.worker_account_entry_links l2
      join public.direct_entries e2
        on e2.entry_id = l2.entry_id
      join public.direct_entry_submissions s2
        on s2.submission_id = e2.submission_id
      join public.direct_entry_projects p2
        on p2.project_id = e2.project_id
     where l2.worker_account_id = p_worker_account_id
       and l2.link_state = 'VERIFIED'
       and s2.state = 'SUBMITTED'
       and e2.deleted_at is null
       and e2.voided_at is null
       and e2.first_work_date <= p_today_vn
       and p2.active = true
       and e2.project_id = p_open_project_id
       and public.worker_attendance__internal_episode_status(e2.entry_id, p_today_vn) = 'ON'
  ) then
    return query select false, p_open_project_id;
    return;
  end if;

  -- Case D: Transferred to a new verified active ON episode at a different project (deterministic newest)
  select e2.project_id
    into v_new_project_id
    from public.worker_account_entry_links l2
    join public.direct_entries e2
      on e2.entry_id = l2.entry_id
    join public.direct_entry_submissions s2
      on s2.submission_id = e2.submission_id
    join public.direct_entry_projects p2
      on p2.project_id = e2.project_id
   where l2.worker_account_id = p_worker_account_id
     and l2.link_state = 'VERIFIED'
     and s2.state = 'SUBMITTED'
     and e2.deleted_at is null
     and e2.voided_at is null
     and e2.first_work_date <= p_today_vn
     and p2.active = true
     and e2.project_id is distinct from p_open_project_id
     and public.worker_attendance__internal_episode_status(e2.entry_id, p_today_vn) = 'ON'
   order by e2.first_work_date desc, e2.created_at desc, e2.entry_id desc
   limit 1;

  if v_new_project_id is not null then
    return query select true, v_new_project_id;
    return;
  end if;

  return query select false, v_open_entry_project_id;
end;
$$;

revoke all on function public.worker_attendance__internal_detect_mid_shift_project_change(uuid, uuid, text, date)
  from public, anon, authenticated, service_role;

create or replace function public.worker_attendance__internal_commit_event_v2(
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
  p_auto_closed_prior_reason text,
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
    auto_closed_prior_checkin_id,
    auto_closed_prior_reason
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
    p_auto_closed_prior_checkin_id,
    p_auto_closed_prior_reason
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
      uploaded_at
    ) values (
      v_event.event_id,
      p_worker_account_id,
      p_storage_bucket,
      pg_catalog.btrim(p_photo_storage_key),
      p_photo_sha256,
      p_photo_size_bytes,
      p_photo_mime_type,
      p_recorded_at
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

revoke all on function public.worker_attendance__internal_commit_event_v2(
  uuid, uuid, text, text, integer, text, uuid, date, timestamptz,
  double precision, double precision, double precision, timestamptz,
  numeric, numeric, integer, double precision, uuid, text, uuid, text,
  boolean, text, text, text, bigint, text
) from public, anon, authenticated, service_role;

create or replace function public.worker_attendance__internal_validate_reconciliation_filters(
  p_today_vn date,
  p_from_date date,
  p_to_date date,
  p_project_id text,
  p_search text,
  p_status text,
  p_max_shift_hours integer,
  p_actor_scope text,
  p_managed_project_ids text[]
)
returns table (
  from_date date,
  to_date date,
  project_id text,
  search text,
  status text,
  max_hours integer
)
language plpgsql
immutable
security definer
set search_path = pg_catalog, public
as $$
declare
  v_from_date date := coalesce(p_from_date, p_today_vn - 6);
  v_to_date date := coalesce(p_to_date, p_today_vn);
  v_project_id text := nullif(pg_catalog.btrim(p_project_id), '');
  v_search text := null;
  v_status text := nullif(pg_catalog.btrim(p_status), '');
  v_max_hours integer := coalesce(p_max_shift_hours, 16);
begin
  if v_max_hours < 1 or v_max_hours > 48 then
    raise exception 'WORKER_ATTENDANCE_INVALID_SHIFT_WINDOW' using errcode = '22023';
  end if;

  if p_actor_scope = 'PROJECT_MANAGER'
     and v_project_id is not null
     and not (v_project_id = any(p_managed_project_ids)) then
    raise exception 'WORKER_ATTENDANCE_ACCESS_DENIED' using errcode = '42501';
  end if;

  if v_from_date > v_to_date or (v_to_date - v_from_date) > 366 then
    raise exception 'WORKER_ATTENDANCE_RANGE_INVALID' using errcode = '22023';
  end if;

  if p_search is not null then
    v_search := pg_catalog.btrim(p_search);
    if v_search ~ E'[\\x00-\\x1F\\x7F]' or pg_catalog.char_length(v_search) > 100 then
      raise exception 'WORKER_ATTENDANCE_SEARCH_INVALID' using errcode = '22023';
    end if;
    v_search := nullif(v_search, '');
  end if;

  if v_status is not null
     and v_status not in ('COMPLETED', 'OPEN', 'MISSING_CHECKOUT', 'PROJECT_CHANGED_MID_SHIFT') then
    raise exception 'WORKER_ATTENDANCE_STATUS_INVALID' using errcode = '22023';
  end if;

  return query select v_from_date, v_to_date, v_project_id, v_search, v_status, v_max_hours;
end;
$$;

revoke all on function public.worker_attendance__internal_validate_reconciliation_filters(
  date, date, date, text, text, text, integer, text, text[]
) from public, anon, authenticated, service_role;

create or replace function public.worker_attendance__internal_reconciliation_rows(
  p_now timestamptz,
  p_today_vn date,
  p_from_date date,
  p_to_date date,
  p_has_all boolean,
  p_managed_project_ids text[],
  p_team_ids uuid[],
  p_department_ids uuid[],
  p_project_id text,
  p_search text,
  p_status text,
  p_max_hours integer
)
returns table (
  checkin_event_id uuid,
  project_id text,
  project_display_name text,
  shift_business_date date,
  checkin_at timestamptz,
  shift_status text,
  item jsonb
)
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  with scoped_shifts as (
    select
      ci.event_id as checkin_event_id,
      co.event_id as checkout_event_id,
      ci.worker_account_id,
      ci.entry_id,
      coalesce(
        nullif(pg_catalog.btrim(de.worker_details->>'display_name'), ''),
        ci.employee_code_snapshot
      ) as worker_full_name,
      ci.employee_code_snapshot,
      ci.project_id,
      prj.display_name as project_display_name,
      ci.project_version_snapshot,
      coalesce(
        case
          when nx.event_id is not null and nx.auto_closed_prior_reason = 'PROJECT_CHANGED_MID_SHIFT'
          then nx.project_id
        end,
        det.current_project_id,
        de.project_id
      ) as current_entry_project_id,
      curr_prj.display_name as current_entry_project_display_name,
      coalesce(
        co.event_id is null
        and (
          (
            nx.event_id is not null
            and (
              nx.auto_closed_prior_reason is not distinct from 'PROJECT_CHANGED_MID_SHIFT'
              or (nx.auto_closed_prior_reason is null and de.project_id is distinct from ci.project_id)
            )
          )
          or (nx.event_id is null and coalesce(det.is_changed, false))
        ),
        false
      ) as project_changed_mid_shift,
      ci.shift_business_date,
      ci.recorded_at as checkin_at,
      co.recorded_at as checkout_at,
      ci.distance_meters_exact as checkin_distance_meters_exact,
      co.distance_meters_exact as checkout_distance_meters_exact,
      nx.event_id as auto_closed_by_checkin_id,
      (nx.event_id is not null) as auto_closed,
      case
        when co.event_id is not null then 'COMPLETED'
        when nx.event_id is not null then
          case
            when nx.auto_closed_prior_reason = 'PROJECT_CHANGED_MID_SHIFT' then 'PROJECT_CHANGED_MID_SHIFT'
            when nx.auto_closed_prior_reason = 'MISSING_CHECKOUT' then 'MISSING_CHECKOUT'
            when de.project_id is distinct from ci.project_id then 'PROJECT_CHANGED_MID_SHIFT'
            else 'MISSING_CHECKOUT'
          end
        when coalesce(det.is_changed, false) then 'PROJECT_CHANGED_MID_SHIFT'
        when (p_now - ci.recorded_at) > pg_catalog.make_interval(hours => p_max_hours) then 'MISSING_CHECKOUT'
        else 'OPEN'
      end as shift_status,
      ci_ph.photo_id as checkin_photo_id,
      case when ci_ph.photo_id is not null and not public.worker_attendance__internal_photo_expired(ci.recorded_at, p_now) then 'AVAILABLE' end as checkin_photo_status,
      co_ph.photo_id as checkout_photo_id,
      case when co_ph.photo_id is not null and not public.worker_attendance__internal_photo_expired(ci.recorded_at, p_now) then 'AVAILABLE' end as checkout_photo_status
    from public.worker_attendance_events ci
    join public.direct_entries de
      on de.entry_id = ci.entry_id
    join public.direct_entry_projects prj
      on prj.project_id = ci.project_id
    left join public.teams t
      on t.team_id = de.team_id
    left join public.worker_attendance_events co
      on co.paired_checkin_id = ci.event_id
     and co.punch_type = 'CHECK_OUT'
    left join public.worker_attendance_events nx
      on nx.auto_closed_prior_checkin_id = ci.event_id
    left join lateral (
      select d.is_changed, d.current_project_id
        from public.worker_attendance__internal_detect_mid_shift_project_change(
          ci.worker_account_id,
          ci.entry_id,
          ci.project_id,
          p_today_vn
        ) d
       where co.event_id is null
         and nx.event_id is null
    ) det on true
    left join public.direct_entry_projects curr_prj
      on curr_prj.project_id = coalesce(
        case
          when nx.event_id is not null and nx.auto_closed_prior_reason = 'PROJECT_CHANGED_MID_SHIFT'
          then nx.project_id
        end,
        det.current_project_id,
        de.project_id
      )
    left join public.worker_attendance_photos ci_ph
      on ci_ph.event_id = ci.event_id
    left join public.worker_attendance_photos co_ph
      on co_ph.event_id = co.event_id
    where ci.punch_type = 'CHECK_IN'
      and ci.shift_business_date between p_from_date and p_to_date
      and (
        p_has_all
        or (pg_catalog.cardinality(p_managed_project_ids) > 0 and ci.project_id = any(p_managed_project_ids))
        or (pg_catalog.cardinality(p_team_ids) > 0 and de.team_id is not null and de.team_id = any(p_team_ids))
        or (pg_catalog.cardinality(p_department_ids) > 0 and t.department_id is not null and t.department_id = any(p_department_ids))
      )
  )
  select
    s.checkin_event_id,
    s.project_id,
    s.project_display_name,
    s.shift_business_date,
    s.checkin_at,
    s.shift_status,
    pg_catalog.jsonb_build_object(
      'checkin_event_id', s.checkin_event_id,
      'checkout_event_id', s.checkout_event_id,
      'worker_account_id', s.worker_account_id,
      'entry_id', s.entry_id,
      'worker_full_name', s.worker_full_name,
      'employee_code_snapshot', s.employee_code_snapshot,
      'project_id', s.project_id,
      'project_display_name', s.project_display_name,
      'project_version_snapshot', s.project_version_snapshot,
      'current_entry_project_id', s.current_entry_project_id,
      'current_entry_project_display_name', s.current_entry_project_display_name,
      'project_changed_mid_shift', s.project_changed_mid_shift,
      'needs_reconciliation', (s.shift_status in ('MISSING_CHECKOUT', 'PROJECT_CHANGED_MID_SHIFT')),
      'shift_business_date', s.shift_business_date::text,
      'checkin_at', pg_catalog.to_char(s.checkin_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'checkout_at', case
        when s.checkout_at is not null then
          pg_catalog.to_char(s.checkout_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        else null
      end,
      'checkin_distance_meters_exact', s.checkin_distance_meters_exact,
      'checkout_distance_meters_exact', s.checkout_distance_meters_exact,
      'shift_status', s.shift_status,
      'auto_closed', s.auto_closed,
      'auto_closed_by_checkin_id', s.auto_closed_by_checkin_id,
      'checkin_photo_id', s.checkin_photo_id,
      'checkin_photo_status', s.checkin_photo_status,
      'checkout_photo_id', s.checkout_photo_id,
      'checkout_photo_status', s.checkout_photo_status
    ) as item
  from scoped_shifts s
  where (p_project_id is null or s.project_id = p_project_id)
    and (
      p_search is null
      or pg_catalog.strpos(pg_catalog.lower(s.worker_full_name), pg_catalog.lower(p_search)) > 0
      or pg_catalog.strpos(pg_catalog.lower(s.employee_code_snapshot), pg_catalog.lower(p_search)) > 0
    )
    and (p_status is null or s.shift_status = p_status);
$$;

revoke all on function public.worker_attendance__internal_reconciliation_rows(
  timestamptz, date, date, date, boolean, text[], uuid[], uuid[], text, text, text, integer
) from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 3: Updated & New Worker Attendance RPCs (service_role only)
-- =============================================================================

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
  v_is_within_shift_window boolean := false;
  v_transfer_filter_project_id text := null;
  v_open_shift jsonb := null;
  v_stale_open_shift jsonb := null;
begin
  v_wa := public.worker_attendance__internal_assert_worker_session(p_auth_subject, p_app_user_id, p_session_id);
  v_worker_account_id := v_wa.worker_account_id;

  if v_max_hours < 1 or v_max_hours > 48 then
    raise exception 'WORKER_ATTENDANCE_INVALID_SHIFT_WINDOW' using errcode = '22023';
  end if;

  v_open_ci := public.worker_attendance__internal_find_open_checkin(v_worker_account_id);
  if v_open_ci.event_id is not null then
    v_is_within_shift_window := (v_now - v_open_ci.recorded_at) <= pg_catalog.make_interval(hours => v_max_hours);

    select d.is_changed, d.current_project_id
      into v_project_changed_mid_shift, v_open_entry_project_id
      from public.worker_attendance__internal_detect_mid_shift_project_change(
        v_worker_account_id,
        v_open_ci.entry_id,
        v_open_ci.project_id,
        v_today_vn
      ) d;
    v_project_changed_mid_shift := coalesce(v_project_changed_mid_shift, false);

    if v_project_changed_mid_shift and v_open_entry_project_id is not null then
      v_open_shift := null;
      v_stale_open_shift := pg_catalog.jsonb_build_object(
        'event_id', v_open_ci.event_id,
        'entry_id', v_open_ci.entry_id,
        'project_id', v_open_ci.project_id,
        'current_entry_project_id', v_open_entry_project_id,
        'project_changed_mid_shift', true,
        'shift_business_date', v_open_ci.shift_business_date::text,
        'recorded_at', pg_catalog.to_char(v_open_ci.recorded_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'status', 'PROJECT_CHANGED_MID_SHIFT'
      );
      if v_is_within_shift_window then
        v_transfer_filter_project_id := v_open_entry_project_id;
      end if;
    elsif v_is_within_shift_window then
      v_open_shift := pg_catalog.jsonb_build_object(
        'event_id', v_open_ci.event_id,
        'entry_id', v_open_ci.entry_id,
        'project_id', v_open_ci.project_id,
        'current_entry_project_id', v_open_entry_project_id,
        'project_changed_mid_shift', false,
        'checkout_allowed', true,
        'shift_business_date', v_open_ci.shift_business_date::text,
        'recorded_at', pg_catalog.to_char(v_open_ci.recorded_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      );
    else
      v_stale_open_shift := pg_catalog.jsonb_build_object(
        'event_id', v_open_ci.event_id,
        'entry_id', v_open_ci.entry_id,
        'project_id', v_open_ci.project_id,
        'current_entry_project_id', v_open_entry_project_id,
        'project_changed_mid_shift', false,
        'shift_business_date', v_open_ci.shift_business_date::text,
        'recorded_at', pg_catalog.to_char(v_open_ci.recorded_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'status', 'MISSING_CHECKOUT'
      );
    end if;
  end if;

  with linked_raw as (
    select
      e.entry_id,
      e.employee_code,
      e.first_work_date,
      p.project_id,
      p.display_name as project_display_name,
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
      ) as raw_diagnosis
    from public.worker_account_entry_links l
    join public.direct_entries e
      on e.entry_id = l.entry_id
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
    join public.direct_entry_projects p
      on p.project_id = e.project_id
    where l.worker_account_id = v_worker_account_id
      and l.link_state = 'VERIFIED'
  ),
  linked as (
    select
      lr.*,
      case
        when lr.raw_diagnosis = 'ELIGIBLE'
             and v_transfer_filter_project_id is not null
             and lr.project_id is distinct from v_transfer_filter_project_id
        then 'OPEN_SHIFT_PROJECT_MISMATCH'
        else lr.raw_diagnosis
      end as diagnosis
    from linked_raw lr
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

revoke all on function public.worker_attendance_get_context(uuid, uuid, uuid, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_attendance_get_context(uuid, uuid, uuid, integer)
  to service_role;

create or replace function public.worker_attendance_record_punch(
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
  p_commit boolean default true,
  p_expected_project_id text default null,
  p_expected_project_version integer default null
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
  v_existing public.worker_attendance_events%rowtype;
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
  v_prior_project_changed boolean := false;
  v_transfer_target_project_id text := null;
  v_autoselect_project_id text := null;
  v_auto_closed_prior_checkin_id uuid := null;
  v_auto_closed_prior_reason text := null;
  v_paired_id_used uuid := null;
  v_shift_business_date date;
  v_commit_res jsonb;
begin
  v_wa := public.worker_attendance__internal_assert_worker_session(p_auth_subject, p_app_user_id, p_session_id);
  v_worker_account_id := v_wa.worker_account_id;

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
  select ev.*
    into v_existing
  from public.worker_attendance_events ev
  where ev.worker_account_id = v_worker_account_id
    and ev.client_request_id = p_client_request_id;

  if found then
    if v_existing.request_fingerprint <> p_request_fingerprint then
      raise exception 'WORKER_ATTENDANCE_IDEMPOTENCY_CONFLICT' using errcode = 'PT409';
    end if;
    return public.worker_attendance__internal_build_confirmed_result(v_existing.event_id, 'REPLAY_CONFIRMED');
  end if;

  -- Pre-inspect open CHECK_IN & transfer target for CHECK_IN path
  if p_punch_type = 'CHECK_IN' then
    v_open_ci := public.worker_attendance__internal_find_open_checkin(v_worker_account_id);
    if v_open_ci.event_id is not null then
      select d.is_changed, d.current_project_id
        into v_prior_project_changed, v_transfer_target_project_id
        from public.worker_attendance__internal_detect_mid_shift_project_change(
          v_worker_account_id,
          v_open_ci.entry_id,
          v_open_ci.project_id,
          v_today_vn
        ) d;
      v_prior_project_changed := coalesce(v_prior_project_changed, false);

      if v_prior_project_changed
         and v_transfer_target_project_id is not null
         and v_transfer_target_project_id is distinct from v_open_ci.project_id
         and (v_now - v_open_ci.recorded_at) <= pg_catalog.make_interval(hours => v_max_shift_hours) then
        v_autoselect_project_id := v_transfer_target_project_id;
      end if;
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
        and (v_autoselect_project_id is null or p.project_id = v_autoselect_project_id)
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
    if v_open_ci.event_id is not null then
      if v_prior_project_changed
         and v_transfer_target_project_id is not null
         and v_proj.project_id = v_transfer_target_project_id
         and v_proj.project_id is distinct from v_open_ci.project_id then
        v_auto_closed_prior_checkin_id := v_open_ci.event_id;
        v_auto_closed_prior_reason := 'PROJECT_CHANGED_MID_SHIFT';
      elsif (v_now - v_open_ci.recorded_at) > pg_catalog.make_interval(hours => v_max_shift_hours) then
        v_auto_closed_prior_checkin_id := v_open_ci.event_id;
        v_auto_closed_prior_reason := case
          when v_prior_project_changed
               and v_transfer_target_project_id is not null
               and v_proj.project_id = v_transfer_target_project_id
               and v_proj.project_id is distinct from v_open_ci.project_id
          then 'PROJECT_CHANGED_MID_SHIFT'
          else 'MISSING_CHECKOUT'
        end;
      else
        raise exception 'WORKER_ATTENDANCE_OPEN_SHIFT_EXISTS' using errcode = 'PT409';
      end if;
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

  if p_expected_project_id is not null and (
    v_proj.project_id is distinct from p_expected_project_id or
    v_proj.version is distinct from p_expected_project_version
  ) then
    raise exception 'WORKER_ATTENDANCE_PROJECT_CHANGED' using errcode = 'PT409';
  end if;

  if v_photo_required and (
    p_photo_storage_key is null
    or pg_catalog.length(p_photo_storage_key) not between 1 and 512
    or p_photo_storage_key !~ ('^(preview|production)/active/' || v_worker_account_id::text || '/[a-f0-9-]{36}[.](jpg|png|webp)$')
    or p_photo_sha256 is null or p_photo_sha256 !~ '^[0-9a-f]{64}$'
    or p_photo_size_bytes is null or p_photo_size_bytes not between 1 and 10485760
    or p_photo_mime_type is null or p_photo_mime_type not in ('image/jpeg', 'image/png', 'image/webp')
    or nullif(pg_catalog.btrim(p_storage_bucket), '') is null
  ) then
    raise exception 'WORKER_ATTENDANCE_PHOTO_METADATA_INVALID' using errcode = '22023';
  end if;

  if p_commit is not true then
    return pg_catalog.jsonb_build_object(
      'action', 'VALIDATED', 'entry_id', v_entry.entry_id,
      'project_id', v_proj.project_id, 'project_version', v_proj.version
    );
  end if;

  v_commit_res := public.worker_attendance__internal_commit_event_v2(
    v_worker_account_id, v_entry.entry_id, v_entry.employee_code, v_proj.project_id,
    v_proj.version, p_punch_type, v_paired_id_used, v_shift_business_date,
    v_now, p_latitude, p_longitude, p_accuracy_meters, p_gps_captured_at,
    v_proj.location_latitude, v_proj.location_longitude, 200, v_distance,
    p_client_request_id, p_request_fingerprint, v_auto_closed_prior_checkin_id,
    v_auto_closed_prior_reason,
    v_photo_required, p_storage_bucket, p_photo_storage_key, p_photo_sha256,
    p_photo_size_bytes, p_photo_mime_type
  );
  return public.worker_attendance__internal_build_confirmed_result((v_commit_res->>'event_id')::uuid, 'CONFIRMED');
end;
$$;

revoke all on function public.worker_attendance_record_punch(
  uuid, uuid, uuid, uuid, text, uuid, uuid, text, double precision, double precision, double precision,
  timestamp with time zone, boolean, text, text, bigint, text, text, double precision, integer, integer, boolean, text, integer
) from public, anon, authenticated, service_role;
grant execute on function public.worker_attendance_record_punch(
  uuid, uuid, uuid, uuid, text, uuid, uuid, text, double precision, double precision, double precision,
  timestamp with time zone, boolean, text, text, bigint, text, text, double precision, integer, integer, boolean, text, integer
) to service_role;

create or replace function public.worker_attendance_list_history(
  p_auth_subject uuid, p_app_user_id uuid, p_session_id uuid, p_page integer
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare
  v_wa public.worker_accounts%rowtype;
  v_now timestamptz := pg_catalog.statement_timestamp();
  v_page integer := greatest(1, least(coalesce(p_page, 1), 10000));
begin
  v_wa := public.worker_attendance__internal_assert_worker_session(p_auth_subject, p_app_user_id, p_session_id);

  return (
    with shifts as (
      select ci.event_id, ci.recorded_at, co.recorded_at as checkout_at,
             prj.display_name as project,
             case
               when public.worker_attendance__internal_photo_expired(ci.recorded_at, v_now) then 'EXPIRED'
               when cip.photo_id is not null then 'AVAILABLE'
               else 'NONE'
             end as checkin_photo_state,
             case
               when co.event_id is null then 'NONE'
               when public.worker_attendance__internal_photo_expired(ci.recorded_at, v_now) then 'EXPIRED'
               when cop.photo_id is not null then 'AVAILABLE'
               else 'NONE'
             end as checkout_photo_state,
             co.event_id as checkout_event_id,
             case
               when co.event_id is not null then 'COMPLETED'
               when nx.event_id is not null or v_now > ci.recorded_at + interval '16 hours' then 'MISSING_CHECKOUT'
               else 'OPEN'
             end as status
      from public.worker_attendance_events ci
      join public.direct_entry_projects prj on prj.project_id = ci.project_id
      left join public.worker_attendance_events co on co.paired_checkin_id = ci.event_id
      left join public.worker_attendance_events nx on nx.auto_closed_prior_checkin_id = ci.event_id
      left join public.worker_attendance_photos cip on cip.event_id = ci.event_id
      left join public.worker_attendance_photos cop on cop.event_id = co.event_id
      where ci.worker_account_id = v_wa.worker_account_id and ci.punch_type = 'CHECK_IN'
      order by ci.recorded_at desc, ci.event_id desc
      limit 21 offset ((v_page - 1) * 20)
    ), page as (
      select * from shifts order by recorded_at desc, event_id desc limit 20
    )
    select pg_catalog.jsonb_build_object(
      'items', coalesce((select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(page) order by recorded_at desc, event_id desc) from page), '[]'::jsonb),
      'has_more', (select count(*) > 20 from shifts)
    )
  );
end;
$$;

revoke all on function public.worker_attendance_list_history(uuid, uuid, uuid, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_attendance_list_history(uuid, uuid, uuid, integer)
  to service_role;

create or replace function public.worker_attendance_reconciliation_list_v2(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_from_date date,
  p_to_date date,
  p_project_id text default null,
  p_search text default null,
  p_status text default null,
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
  v_from_date date;
  v_to_date date;
  v_page integer := coalesce(p_page, 1);
  v_page_size integer := coalesce(p_page_size, 25);
  v_offset integer;
  v_max_hours integer;
  v_project_id text;
  v_search text;
  v_status text;
  v_actor_scope text;
  v_scope_sources text[];
  v_has_all boolean := false;
  v_managed_project_ids text[] := array[]::text[];
  v_team_ids uuid[] := array[]::uuid[];
  v_department_ids uuid[] := array[]::uuid[];
  v_available_projects jsonb := '[]'::jsonb;
  v_total_count integer := 0;
  v_total_pages integer := 0;
  v_summary jsonb;
  v_items jsonb := '[]'::jsonb;
begin
  select s.actor_scope,
         s.scope_sources,
         s.has_all,
         s.managed_project_ids,
         s.team_ids,
         s.department_ids
    into v_actor_scope,
         v_scope_sources,
         v_has_all,
         v_managed_project_ids,
         v_team_ids,
         v_department_ids
    from public.worker_attendance__internal_resolve_reconciliation_scope(p_auth_subject, p_app_user_id) s;

  select f.from_date, f.to_date, f.project_id, f.search, f.status, f.max_hours
    into v_from_date, v_to_date, v_project_id, v_search, v_status, v_max_hours
    from public.worker_attendance__internal_validate_reconciliation_filters(
      v_today_vn,
      p_from_date,
      p_to_date,
      p_project_id,
      p_search,
      p_status,
      p_max_shift_hours,
      v_actor_scope,
      v_managed_project_ids
    ) f;

  if v_page < 1 or v_page > 10000 or v_page_size < 1 or v_page_size > 100 then
    raise exception 'WORKER_ATTENDANCE_PAGINATION_INVALID' using errcode = '22023';
  end if;

  v_offset := (v_page - 1) * v_page_size;

  with filtered_shifts as materialized (
    select r.*
      from public.worker_attendance__internal_reconciliation_rows(
        v_now,
        v_today_vn,
        v_from_date,
        v_to_date,
        v_has_all,
        v_managed_project_ids,
        v_team_ids,
        v_department_ids,
        v_project_id,
        v_search,
        v_status,
        v_max_hours
      ) r
  ),
  available_projects_cte as (
    select
      case
        when v_has_all then coalesce(
          (
            select pg_catalog.jsonb_agg(
              pg_catalog.jsonb_build_object(
                'project_id', p.project_id,
                'display_name', p.display_name
              )
              order by p.display_name asc, p.project_id asc
            )
            from public.direct_entry_projects p
          ),
          '[]'::jsonb
        )
        else coalesce(
          (
            select pg_catalog.jsonb_agg(
              pg_catalog.jsonb_build_object(
                'project_id', ap.project_id,
                'display_name', ap.display_name
              )
              order by ap.display_name asc, ap.project_id asc
            )
            from (
              select p.project_id, p.display_name
                from public.direct_entry_projects p
               where pg_catalog.cardinality(v_managed_project_ids) > 0
                 and p.project_id = any(v_managed_project_ids)
              union
              select distinct ci.project_id, prj.display_name
                from public.worker_attendance_events ci
                join public.direct_entries de
                  on de.entry_id = ci.entry_id
                join public.direct_entry_projects prj
                  on prj.project_id = ci.project_id
                left join public.teams t
                  on t.team_id = de.team_id
               where ci.punch_type = 'CHECK_IN'
                 and ci.shift_business_date between v_from_date and v_to_date
                 and (
                   (pg_catalog.cardinality(v_team_ids) > 0 and de.team_id is not null and de.team_id = any(v_team_ids))
                   or (pg_catalog.cardinality(v_department_ids) > 0 and t.department_id is not null and t.department_id = any(v_department_ids))
                 )
            ) ap
          ),
          '[]'::jsonb
        )
      end as projects_json
  ),
  agg as (
    select
      count(*)::integer as total_count,
      count(*) filter (where shift_status = 'COMPLETED')::integer as completed_count,
      count(*) filter (where shift_status = 'OPEN')::integer as open_count,
      count(*) filter (where shift_status = 'MISSING_CHECKOUT')::integer as missing_checkout_count,
      count(*) filter (where shift_status = 'PROJECT_CHANGED_MID_SHIFT')::integer as project_changed_mid_shift_count
    from filtered_shifts
  ),
  paged as (
    select *
    from filtered_shifts
    order by shift_business_date desc, checkin_at desc, checkin_event_id desc
    offset v_offset
    limit v_page_size
  )
  select
    ap.projects_json,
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
          p.item
          order by p.shift_business_date desc, p.checkin_at desc, p.checkin_event_id desc
        )
        from paged p
      ),
      '[]'::jsonb
    )
  into v_available_projects, v_total_count, v_summary, v_items
  from available_projects_cte ap
  cross join agg a;

  v_total_pages := case when v_total_count = 0 then 0 else ((v_total_count + v_page_size - 1) / v_page_size) end;

  return pg_catalog.jsonb_build_object(
    'actor_scope', v_actor_scope,
    'scope_sources', pg_catalog.to_jsonb(v_scope_sources),
    'from_date', v_from_date::text,
    'to_date', v_to_date::text,
    'project_id', v_project_id,
    'search', v_search,
    'status', v_status,
    'available_projects', v_available_projects,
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

revoke all on function public.worker_attendance_reconciliation_list_v2(
  uuid, uuid, date, date, text, text, text, integer, integer, integer
) from public, anon, authenticated, service_role;
grant execute on function public.worker_attendance_reconciliation_list_v2(
  uuid, uuid, date, date, text, text, text, integer, integer, integer
) to service_role;

create or replace function public.worker_attendance_reconciliation_export(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_from_date date,
  p_to_date date,
  p_project_id text default null,
  p_search text default null,
  p_status text default null,
  p_max_shift_hours integer default 16,
  p_max_rows integer default 10000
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
  v_from_date date;
  v_to_date date;
  v_project_id text;
  v_search text;
  v_status text;
  v_max_hours integer;
  v_max_rows integer := coalesce(p_max_rows, 10000);
  v_actor_scope text;
  v_scope_sources text[];
  v_has_all boolean := false;
  v_managed_project_ids text[] := array[]::text[];
  v_team_ids uuid[] := array[]::uuid[];
  v_department_ids uuid[] := array[]::uuid[];
  v_row_count integer := 0;
  v_items jsonb := '[]'::jsonb;
begin
  select s.actor_scope,
         s.scope_sources,
         s.has_all,
         s.managed_project_ids,
         s.team_ids,
         s.department_ids
    into v_actor_scope,
         v_scope_sources,
         v_has_all,
         v_managed_project_ids,
         v_team_ids,
         v_department_ids
    from public.worker_attendance__internal_resolve_reconciliation_scope(p_auth_subject, p_app_user_id) s;

  if v_max_rows < 1 or v_max_rows > 10000 then
    raise exception 'WORKER_ATTENDANCE_INVALID' using errcode = '22023';
  end if;

  select f.from_date, f.to_date, f.project_id, f.search, f.status, f.max_hours
    into v_from_date, v_to_date, v_project_id, v_search, v_status, v_max_hours
    from public.worker_attendance__internal_validate_reconciliation_filters(
      v_today_vn,
      p_from_date,
      p_to_date,
      p_project_id,
      p_search,
      p_status,
      p_max_shift_hours,
      v_actor_scope,
      v_managed_project_ids
    ) f;

  with bounded_rows as materialized (
    select r.*
      from public.worker_attendance__internal_reconciliation_rows(
        v_now,
        v_today_vn,
        v_from_date,
        v_to_date,
        v_has_all,
        v_managed_project_ids,
        v_team_ids,
        v_department_ids,
        v_project_id,
        v_search,
        v_status,
        v_max_hours
      ) r
     order by r.shift_business_date desc, r.checkin_at desc, r.checkin_event_id desc
     limit (v_max_rows + 1)
  )
  select
    count(*)::integer,
    coalesce(
      pg_catalog.jsonb_agg(
        br.item
        order by br.shift_business_date desc, br.checkin_at desc, br.checkin_event_id desc
      ),
      '[]'::jsonb
    )
    into v_row_count, v_items
    from bounded_rows br;

  if v_row_count > v_max_rows then
    raise exception 'WORKER_ATTENDANCE_EXPORT_LIMIT_EXCEEDED' using errcode = '22023';
  end if;

  return pg_catalog.jsonb_build_object(
    'actor_scope', v_actor_scope,
    'scope_sources', pg_catalog.to_jsonb(v_scope_sources),
    'from_date', v_from_date::text,
    'to_date', v_to_date::text,
    'total_count', v_row_count,
    'items', v_items
  );
end;
$$;

revoke all on function public.worker_attendance_reconciliation_export(
  uuid, uuid, date, date, text, text, text, integer, integer
) from public, anon, authenticated, service_role;
grant execute on function public.worker_attendance_reconciliation_export(
  uuid, uuid, date, date, text, text, text, integer, integer
) to service_role;

-- =============================================================================
-- SECTION 4: Fail-Closed Postcheck (Role-safe owner alignment, constraints, ACLs)
-- =============================================================================

do $postcheck$
declare
  v_service_rpcs text[] := array[
    'public.worker_attendance_get_context(uuid, uuid, uuid, integer)',
    'public.worker_attendance_record_punch(uuid, uuid, uuid, uuid, text, uuid, uuid, text, double precision, double precision, double precision, timestamp with time zone, boolean, text, text, bigint, text, text, double precision, integer, integer, boolean, text, integer)',
    'public.worker_attendance_list_history(uuid, uuid, uuid, integer)',
    'public.worker_attendance_reconciliation_list_v2(uuid, uuid, date, date, text, text, text, integer, integer, integer)',
    'public.worker_attendance_reconciliation_export(uuid, uuid, date, date, text, text, text, integer, integer)'
  ];
  v_internal_fns text[] := array[
    'public.worker_attendance__internal_detect_mid_shift_project_change(uuid, uuid, text, date)',
    'public.worker_attendance__internal_commit_event_v2(uuid, uuid, text, text, integer, text, uuid, date, timestamp with time zone, double precision, double precision, double precision, timestamp with time zone, numeric, numeric, integer, double precision, uuid, text, uuid, text, boolean, text, text, text, bigint, text)',
    'public.worker_attendance__internal_validate_reconciliation_filters(date, date, date, text, text, text, integer, text, text[])',
    'public.worker_attendance__internal_reconciliation_rows(timestamptz, date, date, date, boolean, text[], uuid[], uuid[], text, text, text, integer)'
  ];
  v_sig text;
  v_oid oid;
  v_proc_owner oid;
  v_base_owner_oid oid;
  v_base_owner name;
  v_can_set_owner boolean := false;
  v_rec record;
  v_tbl_oid oid;
  v_tbl_rec record;
begin
  select c.relowner, r.rolname
    into v_base_owner_oid, v_base_owner
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entry_app_users'::pg_catalog.regclass;

  if v_base_owner is null or v_base_owner_oid is null then
    raise exception 'Worker attendance mid-shift transfer postcheck failed: base owner missing' using errcode = '55000';
  end if;

  v_can_set_owner := pg_catalog.pg_has_role(current_user, v_base_owner_oid, 'SET');

  v_tbl_oid := pg_catalog.to_regclass('public.worker_attendance_events');
  if v_tbl_oid is null then
    raise exception 'Worker attendance mid-shift transfer postcheck failed: missing table' using errcode = '55000';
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
    raise exception 'Worker attendance mid-shift transfer postcheck failed: RLS/ACL drift' using errcode = '55000';
  end if;

  if not exists (
    select 1 from pg_catalog.pg_constraint
     where conrelid = v_tbl_oid and conname = 'worker_attendance_events_autoclosed_reason_values_chk'
  ) or not exists (
    select 1 from pg_catalog.pg_constraint
     where conrelid = v_tbl_oid and conname = 'worker_attendance_events_autoclosed_reason_chk'
  ) then
    raise exception 'Worker attendance mid-shift transfer postcheck failed: missing autoclose reason constraints' using errcode = '55000';
  end if;

  foreach v_sig in array v_service_rpcs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Worker attendance mid-shift transfer postcheck failed: missing RPC %', v_sig using errcode = '55000';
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
      raise exception 'Worker attendance mid-shift transfer postcheck failed: definer/search_path invalid on %', v_sig using errcode = '55000';
    end if;

    if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'Worker attendance mid-shift transfer postcheck failed: RPC ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_internal_fns loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Worker attendance mid-shift transfer postcheck failed: missing internal fn %', v_sig using errcode = '55000';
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
      raise exception 'Worker attendance mid-shift transfer postcheck failed: internal definer/search_path invalid on %', v_sig using errcode = '55000';
    end if;

    if pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE') then
      raise exception 'Worker attendance mid-shift transfer postcheck failed: internal ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;
end
$postcheck$;

commit;

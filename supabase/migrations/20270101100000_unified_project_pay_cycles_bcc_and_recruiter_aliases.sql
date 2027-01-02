-- =============================================================================
-- Migration #421: Unified Project Pay Cycles, Subperiods (Weeks 1..6),
--                 Factory BCC Import Profiles, Extended Shift Buckets &
--                 3-Layer Recruiter/Vendor Aliases (Wave 1 / PR 1)
--
-- Forward-only additive migration:
--   1. Extends public.direct_entry_projects with 9 pay-cycle & weekday rules;
--      updates direct_entry_project_snapshot & project_hub_get_project_detail_v1
--      (preserving project_hub_update_payroll_schedule_v1 100% backward-compat);
--      adds dedicated project_hub_update_pay_cycle_config_v1.
--   2. Creates 3 Group B tables (FORCE RLS, 0 client policies, REVOKE ALL):
--      - public.project_pay_periods
--      - public.project_pay_subperiods (with strict bounds & zero-overlap triggers)
--      - public.project_bcc_import_profiles
--   3. Extends public.payroll_import_batches & public.payroll_import_rows with
--      pay-period/profile links, canonical shift hour buckets, daily breakdown,
--      borrowed-CCCD match flag, and BI vs BCC recruiter mismatch tracking.
--   4. Upgrades public.payroll_recruiter_aliases with target_recruiter_id,
--      target_vendor_id (text FK to public.vendors), alias_source, relaxed target
--      CHECK constraint, and safe idempotent 1-to-1 seeding.
--   5. Adds 9 service_role-only SECURITY DEFINER RPCs (locked search_path) and
--      updates existing read/rematch RPCs preserving 100% existing signatures.
--   6. Ends with owner alignment ($owner_align$) and fail-closed $postcheck$.
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Extend public.direct_entry_projects (+9 Cycle Config Columns)
-- =============================================================================

alter table public.direct_entry_projects
  add column if not exists temp_cycle_type text not null default 'CALENDAR_MONTH',
  add column if not exists temp_cycle_anchor_day smallint not null default 1,
  add column if not exists perm_cycle_type text not null default 'CUSTOM_ANCHOR_DAY',
  add column if not exists perm_cycle_anchor_day smallint not null default 26,
  add column if not exists perm_fee_duration_days smallint not null default 90,
  add column if not exists weekly_payroll_enabled boolean not null default true,
  add column if not exists weekly_holdback_workdays smallint not null default 3,
  add column if not exists advance_allowed_weekdays smallint[] null,
  add column if not exists weekly_payroll_allowed_weekdays smallint[] null;

alter table public.direct_entry_projects
  drop constraint if exists direct_entry_projects_temp_cycle_type_chk,
  drop constraint if exists direct_entry_projects_temp_cycle_anchor_day_chk,
  drop constraint if exists direct_entry_projects_perm_cycle_type_chk,
  drop constraint if exists direct_entry_projects_perm_cycle_anchor_day_chk,
  drop constraint if exists direct_entry_projects_perm_fee_duration_days_chk,
  drop constraint if exists direct_entry_projects_weekly_holdback_workdays_chk,
  drop constraint if exists direct_entry_projects_advance_allowed_weekdays_chk,
  drop constraint if exists direct_entry_projects_weekly_payroll_allowed_weekdays_chk;

-- Helper for validating weekday arrays (1=Mon..7=Sun) with zero special operators
create or replace function public.workday_payroll__internal_valid_weekdays(
  p_days smallint[]
)
returns boolean
language plpgsql
immutable
set search_path = pg_catalog
as $function$
declare
  v_d smallint;
begin
  if p_days is null then
    return true;
  end if;
  if coalesce(pg_catalog.array_length(p_days, 1), 0) not between 1 and 7 then
    return false;
  end if;
  foreach v_d in array p_days
  loop
    if v_d is null or v_d not between 1 and 7 then
      return false;
    end if;
  end loop;
  return true;
end;
$function$;

revoke all on function public.workday_payroll__internal_valid_weekdays(smallint[])
  from public, anon, authenticated, service_role;

alter table public.direct_entry_projects
  add constraint direct_entry_projects_temp_cycle_type_chk
    check (temp_cycle_type in ('CALENDAR_MONTH', 'CUSTOM_ANCHOR_DAY')),
  add constraint direct_entry_projects_temp_cycle_anchor_day_chk
    check (temp_cycle_anchor_day between 1 and 28),
  add constraint direct_entry_projects_perm_cycle_type_chk
    check (perm_cycle_type in ('CALENDAR_MONTH', 'CUSTOM_ANCHOR_DAY')),
  add constraint direct_entry_projects_perm_cycle_anchor_day_chk
    check (perm_cycle_anchor_day between 1 and 28),
  add constraint direct_entry_projects_perm_fee_duration_days_chk
    check (perm_fee_duration_days between 30 and 365),
  add constraint direct_entry_projects_weekly_holdback_workdays_chk
    check (weekly_holdback_workdays between 0 and 14),
  add constraint direct_entry_projects_advance_allowed_weekdays_chk
    check (public.workday_payroll__internal_valid_weekdays(advance_allowed_weekdays)),
  add constraint direct_entry_projects_weekly_payroll_allowed_weekdays_chk
    check (public.workday_payroll__internal_valid_weekdays(weekly_payroll_allowed_weekdays));

create or replace function public.direct_entry_project_snapshot(
  p_project public.direct_entry_projects
)
returns jsonb
language sql
immutable
security definer
set search_path = pg_catalog, public
as $$
  select jsonb_build_object(
    'project_id', p_project.project_id,
    'display_name', p_project.display_name,
    'active', p_project.active,
    'version', p_project.version,
    'lifecycle_status', p_project.lifecycle_status,
    'priority_level', p_project.priority_level,
    'customer_name', p_project.customer_name,
    'manufacturing_industry', p_project.manufacturing_industry,
    'default_province_id', p_project.default_province_id,
    'default_industrial_park_id', p_project.default_industrial_park_id,
    'rehire_policy', p_project.rehire_policy,
    'rehire_cooldown_days', p_project.rehire_cooldown_days,
    'operational_notes', p_project.operational_notes,
    'workday_cutoff_day', p_project.workday_cutoff_day,
    'workday_check_window_days', p_project.workday_check_window_days,
    'payroll_publish_day', p_project.payroll_publish_day,
    'payroll_publish_month_offset', p_project.payroll_publish_month_offset,
    'payroll_payout_day', p_project.payroll_payout_day,
    'payroll_payout_month_offset', p_project.payroll_payout_month_offset,
    'temp_cycle_type', p_project.temp_cycle_type,
    'temp_cycle_anchor_day', p_project.temp_cycle_anchor_day,
    'perm_cycle_type', p_project.perm_cycle_type,
    'perm_cycle_anchor_day', p_project.perm_cycle_anchor_day,
    'perm_fee_duration_days', p_project.perm_fee_duration_days,
    'weekly_payroll_enabled', p_project.weekly_payroll_enabled,
    'weekly_holdback_workdays', p_project.weekly_holdback_workdays,
    'advance_allowed_weekdays', p_project.advance_allowed_weekdays,
    'weekly_payroll_allowed_weekdays', p_project.weekly_payroll_allowed_weekdays,
    'location', case
      when p_project.location_latitude is not null and p_project.location_longitude is not null then
        jsonb_build_object(
          'address', p_project.location_address,
          'latitude', p_project.location_latitude::double precision,
          'longitude', p_project.location_longitude::double precision,
          'radius_meters', p_project.location_radius_meters,
          'confirmed_at', p_project.location_confirmed_at,
          'confirmed_by_user_id', p_project.location_confirmed_by_user_id
        )
      else null
    end
  );
$$;

revoke all on function public.direct_entry_project_snapshot(public.direct_entry_projects)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 2: 3 New Group B Tables (FORCE RLS, 0 Client Policies, REVOKE ALL)
-- =============================================================================

create table if not exists public.project_pay_periods (
  project_pay_period_id uuid primary key default gen_random_uuid(),
  period_id uuid not null
    references public.workday_recon_periods(period_id) on delete restrict,
  project_id text not null
    references public.direct_entry_projects(project_id) on delete restrict,
  labor_track text not null
    constraint project_pay_periods_labor_track_chk
    check (labor_track in ('TEMPORARY', 'PERMANENT')),
  period_month text not null
    constraint project_pay_periods_period_month_chk
    check (period_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  cycle_start_date date not null,
  cycle_end_date date not null,
  status text not null default 'OPEN'
    constraint project_pay_periods_status_chk
    check (status in ('OPEN', 'LOCKED', 'CLOSED')),
  created_by_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  updated_by_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint project_pay_periods_dates_chk check (cycle_end_date >= cycle_start_date),
  constraint project_pay_periods_proj_track_month_uniq unique (project_id, labor_track, period_month)
);

create index if not exists project_pay_periods_project_month_idx
  on public.project_pay_periods (project_id, period_month desc, labor_track);

create index if not exists project_pay_periods_period_project_idx
  on public.project_pay_periods (period_id, project_id);

alter table public.project_pay_periods enable row level security;
alter table public.project_pay_periods force row level security;
revoke all on table public.project_pay_periods from public, anon, authenticated, service_role;

create table if not exists public.project_pay_subperiods (
  subperiod_id uuid primary key default gen_random_uuid(),
  project_pay_period_id uuid not null
    references public.project_pay_periods(project_pay_period_id) on delete cascade,
  week_index smallint not null
    constraint project_pay_subperiods_week_idx_chk check (week_index between 1 and 6),
  label text not null
    constraint project_pay_subperiods_label_chk
    check (pg_catalog.btrim(label) = label and pg_catalog.length(label) between 2 and 160),
  start_date date not null,
  end_date date not null,
  status text not null default 'OPEN'
    constraint project_pay_subperiods_status_chk
    check (status in ('OPEN', 'CLOSED')),
  created_by_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint project_pay_subperiods_dates_chk check (end_date >= start_date),
  constraint project_pay_subperiods_parent_week_uniq unique (project_pay_period_id, week_index)
);

create index if not exists project_pay_subperiods_parent_dates_idx
  on public.project_pay_subperiods (project_pay_period_id, start_date asc, end_date asc);

alter table public.project_pay_subperiods enable row level security;
alter table public.project_pay_subperiods force row level security;
revoke all on table public.project_pay_subperiods from public, anon, authenticated, service_role;

-- Trigger 1: Enforce subperiod date bounds inside parent period & zero overlap
create or replace function public.workday_payroll__internal_guard_subperiod_bounds()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_parent public.project_pay_periods%rowtype;
begin
  select p.*
    into v_parent
    from public.project_pay_periods p
   where p.project_pay_period_id = new.project_pay_period_id;

  if not found then
    raise exception 'PROJECT_PAY_PERIOD_NOT_FOUND' using errcode = '22023';
  end if;

  if new.start_date < v_parent.cycle_start_date
     or new.end_date > v_parent.cycle_end_date then
    raise exception 'SUBPERIOD_OUT_OF_PARENT_BOUNDS' using errcode = '22023';
  end if;

  if exists (
    select 1
      from public.project_pay_subperiods sp
     where sp.project_pay_period_id = new.project_pay_period_id
       and sp.subperiod_id is distinct from new.subperiod_id
       and sp.start_date <= new.end_date
       and sp.end_date >= new.start_date
  ) then
    raise exception 'SUBPERIOD_DATE_OVERLAP' using errcode = '22023';
  end if;

  return new;
end;
$function$;

revoke all on function public.workday_payroll__internal_guard_subperiod_bounds()
  from public, anon, authenticated, service_role;

drop trigger if exists project_pay_subperiods_bounds_trg on public.project_pay_subperiods;
create trigger project_pay_subperiods_bounds_trg
  before insert or update on public.project_pay_subperiods
  for each row
  execute function public.workday_payroll__internal_guard_subperiod_bounds();

-- Trigger 2: Prevent shrinking parent period dates past existing subperiods
create or replace function public.workday_payroll__internal_guard_parent_period_bounds()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if new.cycle_start_date is distinct from old.cycle_start_date
     or new.cycle_end_date is distinct from old.cycle_end_date then
    if exists (
      select 1
        from public.project_pay_subperiods sp
       where sp.project_pay_period_id = new.project_pay_period_id
         and (sp.start_date < new.cycle_start_date or sp.end_date > new.cycle_end_date)
    ) then
      raise exception 'SUBPERIOD_OUT_OF_PARENT_BOUNDS' using errcode = '22023';
    end if;
  end if;

  return new;
end;
$function$;

revoke all on function public.workday_payroll__internal_guard_parent_period_bounds()
  from public, anon, authenticated, service_role;

drop trigger if exists project_pay_periods_bounds_trg on public.project_pay_periods;
create trigger project_pay_periods_bounds_trg
  before update on public.project_pay_periods
  for each row
  execute function public.workday_payroll__internal_guard_parent_period_bounds();

create table if not exists public.project_bcc_import_profiles (
  profile_id uuid primary key default gen_random_uuid(),
  project_id text not null
    references public.direct_entry_projects(project_id) on delete restrict,
  labor_track text not null default 'TEMPORARY'
    constraint project_bcc_import_profiles_track_chk
    check (labor_track in ('TEMPORARY', 'PERMANENT', 'ALL')),
  profile_name text not null
    constraint project_bcc_import_profiles_name_chk
    check (pg_catalog.btrim(profile_name) = profile_name and pg_catalog.length(profile_name) between 2 and 160),
  archetype text not null
    constraint project_bcc_import_profiles_arch_chk
    check (archetype in ('MULTI_ROW_SHIFT_MATRIX', 'DAILY_PUNCH_LOG', 'DAILY_TRIPLE_COL_MATRIX', 'FLAT_SUMMARY_ROW')),
  config_json jsonb not null default '{}'::jsonb
    constraint project_bcc_import_profiles_cfg_chk
    check (pg_catalog.jsonb_typeof(config_json) = 'object'),
  is_default boolean not null default true,
  active boolean not null default true,
  created_by_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  updated_by_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp()
);

create unique index if not exists project_bcc_import_profiles_default_uidx
  on public.project_bcc_import_profiles (project_id, labor_track)
  where is_default = true and active = true;

create index if not exists project_bcc_import_profiles_project_active_idx
  on public.project_bcc_import_profiles (project_id, active, is_default desc, updated_at desc);

alter table public.project_bcc_import_profiles enable row level security;
alter table public.project_bcc_import_profiles force row level security;
revoke all on table public.project_bcc_import_profiles from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 3: Extend payroll_import_batches & payroll_import_rows
-- =============================================================================

alter table public.payroll_import_batches
  add column if not exists project_pay_period_id uuid null
    references public.project_pay_periods(project_pay_period_id) on delete restrict,
  add column if not exists bcc_profile_id uuid null
    references public.project_bcc_import_profiles(profile_id) on delete set null,
  add column if not exists source_file_ext text null,
  add column if not exists invoice_split_label text null;

alter table public.payroll_import_batches
  drop constraint if exists payroll_import_batches_schema_chk,
  drop constraint if exists payroll_import_batches_source_ext_chk,
  drop constraint if exists payroll_import_batches_invoice_split_chk;

alter table public.payroll_import_batches
  add constraint payroll_import_batches_schema_chk
    check (schema_version in ('schema_v1', 'bcc_universal_v2')),
  add constraint payroll_import_batches_source_ext_chk
    check (source_file_ext is null or source_file_ext in ('xlsx', 'xls', 'csv')),
  add constraint payroll_import_batches_invoice_split_chk
    check (
      invoice_split_label is null
      or (pg_catalog.btrim(invoice_split_label) = invoice_split_label and pg_catalog.length(invoice_split_label) between 1 and 120)
    );

create index if not exists payroll_import_batches_pay_period_idx
  on public.payroll_import_batches (project_pay_period_id, revision desc)
  where project_pay_period_id is not null;

alter table public.payroll_import_rows
  add column if not exists employee_code_raw text null,
  add column if not exists resolved_entry_id uuid null
    references public.direct_entries(entry_id) on delete set null,
  add column if not exists resolved_recruiter_id uuid null
    references public.recruiters(recruiter_id) on delete set null,
  add column if not exists bcc_recruiter_id uuid null
    references public.recruiters(recruiter_id) on delete set null,
  add column if not exists recruiter_mismatch boolean not null default false,
  add column if not exists matched_via_borrowed_cccd boolean not null default false,
  add column if not exists regular_day_100_h numeric(10, 2) null,
  add column if not exists regular_night_130_h numeric(10, 2) null,
  add column if not exists ot_day_150_h numeric(10, 2) null,
  add column if not exists ot_night_150_h numeric(10, 2) null,
  add column if not exists ot_night_200_h numeric(10, 2) null,
  add column if not exists sunday_day_200_h numeric(10, 2) null,
  add column if not exists sunday_night_270_h numeric(10, 2) null,
  add column if not exists holiday_day_300_h numeric(10, 2) null,
  add column if not exists holiday_night_390_h numeric(10, 2) null,
  add column if not exists night_allowance_30_h numeric(10, 2) null,
  add column if not exists paid_leave_h numeric(10, 2) null,
  add column if not exists unpaid_leave_h numeric(10, 2) null,
  add column if not exists absent_h numeric(10, 2) null,
  add column if not exists late_minutes integer null,
  add column if not exists early_leave_minutes integer null,
  add column if not exists meal_count numeric(8, 2) null,
  add column if not exists daily_breakdown_json jsonb null;

create index if not exists payroll_import_rows_resolved_entry_idx
  on public.payroll_import_rows (resolved_entry_id)
  where resolved_entry_id is not null;

create index if not exists payroll_import_rows_recruiter_mismatch_idx
  on public.payroll_import_rows (batch_id)
  where recruiter_mismatch = true;

-- =============================================================================
-- SECTION 4: Upgrade public.payroll_recruiter_aliases & Safe Idempotent Seed
-- =============================================================================

alter table public.payroll_recruiter_aliases
  add column if not exists target_recruiter_id uuid null
    references public.recruiters(recruiter_id) on delete restrict,
  add column if not exists target_vendor_id text null
    references public.vendors(vendor_id) on delete restrict,
  add column if not exists alias_source text not null default 'MANUAL';

alter table public.payroll_recruiter_aliases
  drop constraint if exists payroll_recruiter_aliases_source_chk,
  drop constraint if exists payroll_recruiter_aliases_target_chk;

alter table public.payroll_recruiter_aliases
  add constraint payroll_recruiter_aliases_source_chk
    check (alias_source in ('SEED_EXACT', 'MANUAL', 'IMPORT_QUICK_MAP')),
  add constraint payroll_recruiter_aliases_target_chk
    check (target_recruiter_id is not null or app_user_id is not null or pool_code = 'SYSTEM_POOL');

create index if not exists payroll_recruiter_aliases_recruiter_idx
  on public.payroll_recruiter_aliases (target_recruiter_id)
  where target_recruiter_id is not null;

create index if not exists payroll_recruiter_aliases_vendor_idx
  on public.payroll_recruiter_aliases (target_vendor_id)
  where target_vendor_id is not null;

-- Internal idempotent seed helper (0 EXECUTE grants).
-- Invoked once at migration time and directly testable in PG18 acceptance suite.
create or replace function public.workday_payroll__internal_seed_exact_recruiter_aliases()
returns integer
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_inserted integer := 0;
  v_step integer := 0;
  v_spec record;
  v_rec_id uuid;
  v_match_count integer;
  v_app_uid uuid;
  v_vendor_id text;
  v_norm text;
begin
  -- 1. Backfill target_recruiter_id on legacy alias rows where unambiguous
  update public.payroll_recruiter_aliases a
     set target_recruiter_id = r.recruiter_id,
         updated_at = v_now
    from public.recruiters r
   where a.target_recruiter_id is null
     and a.recruiter_id is not null
     and a.recruiter_id ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
     and r.recruiter_id = a.recruiter_id::uuid;

  update public.payroll_recruiter_aliases a
     set target_recruiter_id = lnk.recruiter_id,
         recruiter_id = coalesce(a.recruiter_id, lnk.recruiter_id::text),
         updated_at = v_now
    from (
      select l.app_user_id,
             (pg_catalog.array_agg(l.recruiter_id order by l.valid_from desc, l.link_id desc))[1] as recruiter_id
        from public.direct_entry_app_user_recruiter_links l
       where l.verified = true
         and l.is_current = true
       group by l.app_user_id
      having pg_catalog.count(distinct l.recruiter_id) = 1
    ) lnk
   where a.target_recruiter_id is null
     and a.app_user_id = lnk.app_user_id;

  -- 2. Curated unambiguous 1-to-1 legacy BCC aliases (strict unique match only).
  --    Do Tuan Anh 1 (anh1dt.td) and Do Tuan Anh 3 (anh3dt.td) are TWO DIFFERENT PEOPLE.
  --    Ambiguous duplicate first names (Hai HR1, TRUONG HR1/2, Huy HR3, Tuan HR1, TRANG HR2)
  --    are intentionally EXCLUDED and resolved manually via UI / Quick-Map.
  for v_spec in
    select *
      from (
        values
          ('ANH HR1',        'Đỗ Tuấn Anh 1',         'anh1dt.td'),
          ('Đỗ Anh 1',       'Đỗ Tuấn Anh 1',         'anh1dt.td'),
          ('Đỗ Tuấn Anh 1',  'Đỗ Tuấn Anh 1',         'anh1dt.td'),
          ('ANH HR3',        'Đỗ Tuấn Anh 3',         'anh3dt.td'),
          ('Đỗ Anh 3',       'Đỗ Tuấn Anh 3',         'anh3dt.td'),
          ('Đỗ Tuấn Anh 3',  'Đỗ Tuấn Anh 3',         'anh3dt.td'),
          ('Thủy HR',        'Nguyễn Thị Bích Thủy',  'thuynb.td'),
          ('LONG HR1',       'Ma Văn Long',           'longmv.td'),
          ('NAM HR1',        'Trần Văn Nam',          'namtv.td'),
          ('Toàn HR1',       'Nguyễn Văn Toàn',       'toannv.td')
      ) as t(raw_alias, target_display_name, target_personnel_code)
  loop
    v_rec_id := null;
    v_match_count := 0;

    -- Prefer exact unique personnel_code match if populated
    select pg_catalog.count(*)::integer,
           (pg_catalog.array_agg(r.recruiter_id))[1]
      into v_match_count, v_rec_id
      from public.recruiters r
     where r.personnel_code is not null
       and pg_catalog.lower(pg_catalog.btrim(r.personnel_code)) = pg_catalog.lower(v_spec.target_personnel_code);

    if coalesce(v_match_count, 0) <> 1 then
      -- Fallback to exact unique normalized display_name match
      select pg_catalog.count(*)::integer,
             (pg_catalog.array_agg(r.recruiter_id))[1]
        into v_match_count, v_rec_id
        from public.recruiters r
       where public.workday_payroll__internal_normalize_key(r.display_name)
             = public.workday_payroll__internal_normalize_key(v_spec.target_display_name);
    end if;

    if coalesce(v_match_count, 0) = 1 and v_rec_id is not null then
      v_norm := public.workday_payroll__internal_normalize_key(v_spec.raw_alias);

      select l.app_user_id
        into v_app_uid
        from public.direct_entry_app_user_recruiter_links l
       where l.recruiter_id = v_rec_id
         and l.verified = true
         and l.is_current = true
       order by l.valid_from desc, l.link_id desc
       limit 1;

      select m.vendor_id
        into v_vendor_id
        from public.recruiter_provider_memberships m
       where m.recruiter_id = v_rec_id
         and m.is_current = true
         and m.provider_type = 'vendor'
       order by m.valid_from desc, m.membership_id desc
       limit 1;

      insert into public.payroll_recruiter_aliases (
        raw_alias,
        normalized_alias,
        app_user_id,
        recruiter_id,
        target_recruiter_id,
        target_vendor_id,
        pool_code,
        alias_source,
        active,
        created_at,
        updated_at
      )
      values (
        v_spec.raw_alias,
        v_norm,
        v_app_uid,
        v_rec_id::text,
        v_rec_id,
        v_vendor_id,
        null,
        'SEED_EXACT',
        true,
        v_now,
        v_now
      )
      on conflict (normalized_alias) do nothing;

      get diagnostics v_step = row_count;
      v_inserted := v_inserted + coalesce(v_step, 0);
    end if;
  end loop;

  -- 3. Auto-seed normalized display_name of every unique public.recruiters row (HRP + Vendors)
  with rec_norm as (
    select r.recruiter_id,
           pg_catalog.btrim(r.display_name) as raw_name,
           public.workday_payroll__internal_normalize_key(r.display_name) as norm_name
      from public.recruiters r
     where pg_catalog.btrim(coalesce(r.display_name, '')) <> ''
  ),
  unique_recs as (
    select rn.recruiter_id,
           rn.raw_name,
           rn.norm_name
      from rec_norm rn
     where rn.norm_name <> ''
       and rn.norm_name not in ('hr', 'mkt', 'ctv', 'vendor')
       and rn.norm_name in (
         select rn2.norm_name
           from rec_norm rn2
          group by rn2.norm_name
         having pg_catalog.count(*) = 1
       )
  )
  insert into public.payroll_recruiter_aliases (
    raw_alias,
    normalized_alias,
    app_user_id,
    recruiter_id,
    target_recruiter_id,
    target_vendor_id,
    pool_code,
    alias_source,
    active,
    created_at,
    updated_at
  )
  select ur.raw_name,
         ur.norm_name,
         lnk.app_user_id,
         ur.recruiter_id::text,
         ur.recruiter_id,
         rpm.vendor_id,
         null,
         'SEED_EXACT',
         true,
         v_now,
         v_now
    from unique_recs ur
    left join lateral (
      select l.app_user_id
        from public.direct_entry_app_user_recruiter_links l
       where l.recruiter_id = ur.recruiter_id
         and l.verified = true
         and l.is_current = true
       order by l.valid_from desc, l.link_id desc
       limit 1
    ) lnk on true
    left join lateral (
      select m.vendor_id
        from public.recruiter_provider_memberships m
       where m.recruiter_id = ur.recruiter_id
         and m.is_current = true
         and m.provider_type = 'vendor'
       order by m.valid_from desc, m.membership_id desc
       limit 1
    ) rpm on true
  on conflict (normalized_alias) do nothing;

  get diagnostics v_step = row_count;
  v_inserted := v_inserted + coalesce(v_step, 0);

  -- 4. Auto-seed unique Vendor display_name -> its unique Vendor recruiter_id
  with vendor_norm as (
    select v.vendor_id,
           pg_catalog.btrim(v.display_name) as raw_name,
           public.workday_payroll__internal_normalize_key(v.display_name) as norm_name,
           (pg_catalog.array_agg(distinct m.recruiter_id))[1] as recruiter_id,
           pg_catalog.count(distinct m.recruiter_id)::integer as rec_cnt
      from public.vendors v
      join public.recruiter_provider_memberships m
        on m.vendor_id = v.vendor_id
       and m.provider_type = 'vendor'
       and m.is_current = true
     where pg_catalog.btrim(coalesce(v.display_name, '')) <> ''
     group by v.vendor_id, v.display_name
  ),
  unique_vendors as (
    select vn.vendor_id,
           vn.raw_name,
           vn.norm_name,
           vn.recruiter_id
      from vendor_norm vn
     where vn.rec_cnt = 1
       and vn.norm_name <> ''
       and vn.norm_name not in ('hr', 'mkt', 'ctv', 'vendor')
       and vn.norm_name in (
         select vn2.norm_name
           from vendor_norm vn2
          group by vn2.norm_name
         having pg_catalog.count(*) = 1
       )
  )
  insert into public.payroll_recruiter_aliases (
    raw_alias,
    normalized_alias,
    app_user_id,
    recruiter_id,
    target_recruiter_id,
    target_vendor_id,
    pool_code,
    alias_source,
    active,
    created_at,
    updated_at
  )
  select uv.raw_name,
         uv.norm_name,
         null,
         uv.recruiter_id::text,
         uv.recruiter_id,
         uv.vendor_id,
         null,
         'SEED_EXACT',
         true,
         v_now,
         v_now
    from unique_vendors uv
  on conflict (normalized_alias) do nothing;

  get diagnostics v_step = row_count;
  v_inserted := v_inserted + coalesce(v_step, 0);

  return v_inserted;
end;
$function$;

revoke all on function public.workday_payroll__internal_seed_exact_recruiter_aliases()
  from public, anon, authenticated, service_role;

select public.workday_payroll__internal_seed_exact_recruiter_aliases();

-- =============================================================================
-- SECTION 5: Internal JSON & State Helpers (0 EXECUTE Grants)
-- =============================================================================

create or replace function public.workday_payroll__internal_batch_json(
  p_batch public.payroll_import_batches
)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select pg_catalog.jsonb_build_object(
    'batch_id', p_batch.batch_id,
    'period_id', p_batch.period_id,
    'project_pay_period_id', p_batch.project_pay_period_id,
    'scope_project_id', p_batch.scope_project_id,
    'scope_project_name', (
      select prj.display_name
        from public.direct_entry_projects prj
       where prj.project_id = p_batch.scope_project_id
    ),
    'bcc_profile_id', p_batch.bcc_profile_id,
    'source_file_ext', p_batch.source_file_ext,
    'invoice_split_label', p_batch.invoice_split_label,
    'revision', p_batch.revision,
    'file_name', p_batch.file_name,
    'file_sha256', p_batch.file_sha256,
    'file_size_bytes', p_batch.file_size_bytes,
    'schema_version', p_batch.schema_version,
    'status', p_batch.status,
    'is_stale', p_batch.is_stale,
    'summary_json', p_batch.summary_json,
    'uploaded_by_app_user_id', p_batch.uploaded_by_app_user_id,
    'published_by_app_user_id', p_batch.published_by_app_user_id,
    'published_at', public.project_hub__internal_iso_utc(p_batch.published_at),
    'check_opened_at', public.project_hub__internal_iso_utc(p_batch.check_opened_at),
    'check_deadline_at', public.project_hub__internal_iso_utc(p_batch.check_deadline_at),
    'workday_finalized_at', public.project_hub__internal_iso_utc(p_batch.workday_finalized_at),
    'workday_finalized_by_app_user_id', p_batch.workday_finalized_by_app_user_id,
    'rejected_by_app_user_id', p_batch.rejected_by_app_user_id,
    'rejected_at', public.project_hub__internal_iso_utc(p_batch.rejected_at),
    'rejection_reason', p_batch.rejection_reason,
    'created_at', public.project_hub__internal_iso_utc(p_batch.created_at),
    'updated_at', public.project_hub__internal_iso_utc(p_batch.updated_at)
  );
$function$;

revoke all on function public.workday_payroll__internal_batch_json(public.payroll_import_batches)
  from public, anon, authenticated, service_role;

create or replace function public.workday_payroll__internal_recompute_batch_state(
  p_batch_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_batch public.payroll_import_batches%rowtype;
  v_total integer := 0;
  v_auto integer := 0;
  v_manual integer := 0;
  v_ai integer := 0;
  v_ambig integer := 0;
  v_unmatched integer := 0;
  v_unmapped_company integer := 0;
  v_unmapped_recruiter integer := 0;
  v_recruiter_mismatch integer := 0;
  v_borrowed_match integer := 0;
  v_issue_errors integer := 0;
  v_next_status text;
  v_summary jsonb;
begin
  select b.*
    into v_batch
    from public.payroll_import_batches b
   where b.batch_id = p_batch_id
   for update;

  update public.payroll_import_rows r
     set has_duplicate_name_in_project = (
           r.project_id is not null
           and exists (
             select 1
               from public.payroll_import_rows r2
              where r2.batch_id = r.batch_id
                and r2.project_id = r.project_id
                and r2.worker_name_norm = r.worker_name_norm
                and r2.row_id <> r.row_id
           )
         ),
         updated_at = v_now
   where r.batch_id = p_batch_id;

  select
    pg_catalog.count(*)::integer,
    pg_catalog.count(*) filter (where r.match_tier = 'AUTO_DETERMINISTIC')::integer,
    pg_catalog.count(*) filter (where r.match_tier = 'CONFIRMED_MANUAL')::integer,
    pg_catalog.count(*) filter (where r.match_tier = 'AI_SUGGESTED')::integer,
    pg_catalog.count(*) filter (where r.match_tier = 'AMBIGUOUS')::integer,
    pg_catalog.count(*) filter (where r.match_tier = 'UNMATCHED')::integer,
    pg_catalog.count(*) filter (where r.project_id is null)::integer,
    pg_catalog.count(*) filter (
      where pg_catalog.btrim(r.recruiter_raw) <> ''
        and r.resolved_recruiter_id is null
        and r.bcc_recruiter_id is null
        and r.resolved_recruiter_user_id is null
        and r.recruiter_pool_code is null
    )::integer,
    pg_catalog.count(*) filter (where r.recruiter_mismatch = true)::integer,
    pg_catalog.count(*) filter (where r.matched_via_borrowed_cccd = true)::integer,
    pg_catalog.count(*) filter (
      where exists (
        select 1
          from pg_catalog.jsonb_array_elements(coalesce(r.parse_issues, '[]'::jsonb)) iss
         where iss->>'severity' = 'ERROR'
      )
    )::integer
    into
      v_total,
      v_auto,
      v_manual,
      v_ai,
      v_ambig,
      v_unmatched,
      v_unmapped_company,
      v_unmapped_recruiter,
      v_recruiter_mismatch,
      v_borrowed_match,
      v_issue_errors
    from public.payroll_import_rows r
   where r.batch_id = p_batch_id;

  v_summary := pg_catalog.jsonb_build_object(
    'total_rows', coalesce(v_total, 0),
    'auto_deterministic_count', coalesce(v_auto, 0),
    'confirmed_manual_count', coalesce(v_manual, 0),
    'ai_suggested_count', coalesce(v_ai, 0),
    'ambiguous_count', coalesce(v_ambig, 0),
    'unmatched_count', coalesce(v_unmatched, 0),
    'unmapped_company_count', coalesce(v_unmapped_company, 0),
    'unmapped_recruiter_count', coalesce(v_unmapped_recruiter, 0),
    'recruiter_mismatch_count', coalesce(v_recruiter_mismatch, 0),
    'borrowed_cccd_match_count', coalesce(v_borrowed_match, 0),
    'error_issue_count', coalesce(v_issue_errors, 0)
  );

  if v_batch.status in ('PUBLISHED', 'REJECTED') then
    v_next_status := v_batch.status;
  elsif v_unmapped_company > 0 or v_ambig > 0 or v_unmatched > 0 or v_ai > 0 or v_issue_errors > 0 then
    v_next_status := 'NEEDS_REVIEW';
  else
    v_next_status := 'VALIDATED';
  end if;

  update public.payroll_import_batches
     set status = v_next_status,
         summary_json = coalesce(summary_json, '{}'::jsonb) || v_summary,
         updated_at = v_now
   where batch_id = p_batch_id;

  return v_summary;
end;
$function$;

revoke all on function public.workday_payroll__internal_recompute_batch_state(uuid)
  from public, anon, authenticated, service_role;

create or replace function public.workday_payroll__internal_pay_period_json(
  p_row public.project_pay_periods
)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select pg_catalog.jsonb_build_object(
    'project_pay_period_id', p_row.project_pay_period_id,
    'period_id', p_row.period_id,
    'period_code', (
      select per.period_code
        from public.workday_recon_periods per
       where per.period_id = p_row.period_id
    ),
    'project_id', p_row.project_id,
    'project_name', (
      select prj.display_name
        from public.direct_entry_projects prj
       where prj.project_id = p_row.project_id
    ),
    'labor_track', p_row.labor_track,
    'period_month', p_row.period_month,
    'cycle_start_date', p_row.cycle_start_date::text,
    'cycle_end_date', p_row.cycle_end_date::text,
    'status', p_row.status,
    'subperiods', coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'subperiod_id', sp.subperiod_id,
          'project_pay_period_id', sp.project_pay_period_id,
          'week_index', sp.week_index,
          'label', sp.label,
          'start_date', sp.start_date::text,
          'end_date', sp.end_date::text,
          'status', sp.status,
          'created_at', public.project_hub__internal_iso_utc(sp.created_at),
          'updated_at', public.project_hub__internal_iso_utc(sp.updated_at)
        )
        order by sp.week_index asc, sp.start_date asc
      )
        from public.project_pay_subperiods sp
       where sp.project_pay_period_id = p_row.project_pay_period_id
    ), '[]'::jsonb),
    'project_cycle_config', (
      select pg_catalog.jsonb_build_object(
        'temp_cycle_type', prj.temp_cycle_type,
        'temp_cycle_anchor_day', prj.temp_cycle_anchor_day,
        'perm_cycle_type', prj.perm_cycle_type,
        'perm_cycle_anchor_day', prj.perm_cycle_anchor_day,
        'perm_fee_duration_days', prj.perm_fee_duration_days,
        'weekly_payroll_enabled', prj.weekly_payroll_enabled,
        'weekly_holdback_workdays', prj.weekly_holdback_workdays,
        'advance_allowed_weekdays', prj.advance_allowed_weekdays,
        'weekly_payroll_allowed_weekdays', prj.weekly_payroll_allowed_weekdays
      )
        from public.direct_entry_projects prj
       where prj.project_id = p_row.project_id
    ),
    'created_by_app_user_id', p_row.created_by_app_user_id,
    'updated_by_app_user_id', p_row.updated_by_app_user_id,
    'created_at', public.project_hub__internal_iso_utc(p_row.created_at),
    'updated_at', public.project_hub__internal_iso_utc(p_row.updated_at)
  );
$function$;

revoke all on function public.workday_payroll__internal_pay_period_json(public.project_pay_periods)
  from public, anon, authenticated, service_role;

create or replace function public.workday_payroll__internal_bcc_profile_json(
  p_row public.project_bcc_import_profiles
)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select pg_catalog.jsonb_build_object(
    'profile_id', p_row.profile_id,
    'project_id', p_row.project_id,
    'project_name', (
      select prj.display_name
        from public.direct_entry_projects prj
       where prj.project_id = p_row.project_id
    ),
    'labor_track', p_row.labor_track,
    'profile_name', p_row.profile_name,
    'archetype', p_row.archetype,
    'config_json', p_row.config_json,
    'is_default', p_row.is_default,
    'active', p_row.active,
    'created_by_app_user_id', p_row.created_by_app_user_id,
    'updated_by_app_user_id', p_row.updated_by_app_user_id,
    'created_at', public.project_hub__internal_iso_utc(p_row.created_at),
    'updated_at', public.project_hub__internal_iso_utc(p_row.updated_at)
  );
$function$;

revoke all on function public.workday_payroll__internal_bcc_profile_json(public.project_bcc_import_profiles)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 6: Project Hub Cycle Config RPC & Updated Detail Projection
-- =============================================================================

-- Dedicated RPC: public.project_hub_update_pay_cycle_config_v1
create or replace function public.project_hub_update_pay_cycle_config_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_project_id text,
  p_expected_version integer,
  p_temp_cycle_type text default 'CALENDAR_MONTH',
  p_temp_cycle_anchor_day smallint default 1,
  p_perm_cycle_type text default 'CUSTOM_ANCHOR_DAY',
  p_perm_cycle_anchor_day smallint default 26,
  p_perm_fee_duration_days smallint default 90,
  p_weekly_payroll_enabled boolean default true,
  p_weekly_holdback_workdays smallint default 3,
  p_advance_allowed_weekdays smallint[] default null,
  p_weekly_payroll_allowed_weekdays smallint[] default null,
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
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_authority text;
  v_temp_type text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_temp_cycle_type, 'CALENDAR_MONTH')));
  v_temp_anchor smallint := coalesce(p_temp_cycle_anchor_day, 1::smallint);
  v_perm_type text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_perm_cycle_type, 'CUSTOM_ANCHOR_DAY')));
  v_perm_anchor smallint := coalesce(p_perm_cycle_anchor_day, 26::smallint);
  v_perm_fee smallint := coalesce(p_perm_fee_duration_days, 90::smallint);
  v_weekly_enabled boolean := coalesce(p_weekly_payroll_enabled, true);
  v_holdback smallint := coalesce(p_weekly_holdback_workdays, 3::smallint);
  v_adv_days smallint[] := null;
  v_wk_days smallint[] := null;
  v_reason text := nullif(pg_catalog.btrim(coalesce(p_reason, '')), '');
  v_idem text := nullif(pg_catalog.btrim(coalesce(p_idempotency_key, '')), '');
  v_prior jsonb;
  v_current public.direct_entry_projects%rowtype;
  v_after public.direct_entry_projects%rowtype;
  v_before_snap jsonb;
  v_reason_id uuid;
  v_project_version integer;
  v_revision_id uuid;
  v_changed_fields text[] := '{}'::text[];
  v_result jsonb;
begin
  perform public.project_hub__internal_assert_internal_actor(p_auth_subject, p_app_user_id);

  if v_project_id is null then
    raise exception 'PROJECT_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_authority := public.project_hub__internal_payroll_schedule_authority(p_app_user_id, v_project_id);
  if v_authority is null then
    raise exception 'PROJECT_PAYROLL_SCHEDULE_DENIED' using errcode = '42501';
  end if;

  if p_expected_version is null or p_expected_version < 1 then
    raise exception 'EXPECTED_VERSION_REQUIRED' using errcode = '22023';
  end if;

  if v_temp_type not in ('CALENDAR_MONTH', 'CUSTOM_ANCHOR_DAY')
     or v_temp_anchor not between 1 and 28
     or v_perm_type not in ('CALENDAR_MONTH', 'CUSTOM_ANCHOR_DAY')
     or v_perm_anchor not between 1 and 28
     or v_perm_fee not between 30 and 365
     or v_holdback not between 0 and 14 then
    raise exception 'PROJECT_PAY_CYCLE_CONFIG_INVALID' using errcode = '22023';
  end if;

  if p_advance_allowed_weekdays is not null then
    if coalesce(pg_catalog.array_length(p_advance_allowed_weekdays, 1), 0) = 0 then
      v_adv_days := null;
    else
      if exists (
        select 1
          from pg_catalog.unnest(p_advance_allowed_weekdays) as d
         where d is null or d not between 1 and 7
      ) then
        raise exception 'PROJECT_PAY_CYCLE_CONFIG_INVALID' using errcode = '22023';
      end if;
      select pg_catalog.array_agg(distinct d order by d asc)
        into v_adv_days
        from pg_catalog.unnest(p_advance_allowed_weekdays) as d;
    end if;
  end if;

  if p_weekly_payroll_allowed_weekdays is not null then
    if coalesce(pg_catalog.array_length(p_weekly_payroll_allowed_weekdays, 1), 0) = 0 then
      v_wk_days := null;
    else
      if exists (
        select 1
          from pg_catalog.unnest(p_weekly_payroll_allowed_weekdays) as d
         where d is null or d not between 1 and 7
      ) then
        raise exception 'PROJECT_PAY_CYCLE_CONFIG_INVALID' using errcode = '22023';
      end if;
      select pg_catalog.array_agg(distinct d order by d asc)
        into v_wk_days
        from pg_catalog.unnest(p_weekly_payroll_allowed_weekdays) as d;
    end if;
  end if;

  if v_reason is null
     or pg_catalog.length(v_reason) not between 1 and 4000
     or v_reason ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]' then
    raise exception 'REASON_REQUIRED' using errcode = '22023';
  end if;
  if v_idem is null or pg_catalog.length(v_idem) not between 1 and 128 then
    raise exception 'IDEMPOTENCY_KEY_REQUIRED' using errcode = '22023';
  end if;

  v_prior := public.direct_entry_idempotency_begin(
    p_app_user_id,
    'project_hub_update_pay_cycle_config',
    v_idem,
    public.direct_entry_payload_hash(
      pg_catalog.jsonb_build_object(
        'project_id', v_project_id,
        'expected_version', p_expected_version,
        'temp_cycle_type', v_temp_type,
        'temp_cycle_anchor_day', v_temp_anchor,
        'perm_cycle_type', v_perm_type,
        'perm_cycle_anchor_day', v_perm_anchor,
        'perm_fee_duration_days', v_perm_fee,
        'weekly_payroll_enabled', v_weekly_enabled,
        'weekly_holdback_workdays', v_holdback,
        'advance_allowed_weekdays', v_adv_days,
        'weekly_payroll_allowed_weekdays', v_wk_days,
        'reason', v_reason
      )
    )
  );
  if v_prior is not null then
    return v_prior;
  end if;

  begin
    v_current := public.direct_entry_lock_project(v_project_id, p_expected_version);
  exception
    when sqlstate 'P0002' then
      raise exception 'PROJECT_NOT_FOUND' using errcode = 'P0002';
    when sqlstate '40001' or sqlstate 'PT409' then
      raise exception 'VERSION_CONFLICT' using errcode = 'PT409';
  end;

  if v_temp_type is not distinct from v_current.temp_cycle_type
     and v_temp_anchor is not distinct from v_current.temp_cycle_anchor_day
     and v_perm_type is not distinct from v_current.perm_cycle_type
     and v_perm_anchor is not distinct from v_current.perm_cycle_anchor_day
     and v_perm_fee is not distinct from v_current.perm_fee_duration_days
     and v_weekly_enabled is not distinct from v_current.weekly_payroll_enabled
     and v_holdback is not distinct from v_current.weekly_holdback_workdays
     and v_adv_days is not distinct from v_current.advance_allowed_weekdays
     and v_wk_days is not distinct from v_current.weekly_payroll_allowed_weekdays then
    raise exception 'PROJECT_PROFILE_UNCHANGED' using errcode = '22023';
  end if;

  if v_temp_type is distinct from v_current.temp_cycle_type then
    v_changed_fields := pg_catalog.array_append(v_changed_fields, 'temp_cycle_type');
  end if;
  if v_temp_anchor is distinct from v_current.temp_cycle_anchor_day then
    v_changed_fields := pg_catalog.array_append(v_changed_fields, 'temp_cycle_anchor_day');
  end if;
  if v_perm_type is distinct from v_current.perm_cycle_type then
    v_changed_fields := pg_catalog.array_append(v_changed_fields, 'perm_cycle_type');
  end if;
  if v_perm_anchor is distinct from v_current.perm_cycle_anchor_day then
    v_changed_fields := pg_catalog.array_append(v_changed_fields, 'perm_cycle_anchor_day');
  end if;
  if v_perm_fee is distinct from v_current.perm_fee_duration_days then
    v_changed_fields := pg_catalog.array_append(v_changed_fields, 'perm_fee_duration_days');
  end if;
  if v_weekly_enabled is distinct from v_current.weekly_payroll_enabled then
    v_changed_fields := pg_catalog.array_append(v_changed_fields, 'weekly_payroll_enabled');
  end if;
  if v_holdback is distinct from v_current.weekly_holdback_workdays then
    v_changed_fields := pg_catalog.array_append(v_changed_fields, 'weekly_holdback_workdays');
  end if;
  if v_adv_days is distinct from v_current.advance_allowed_weekdays then
    v_changed_fields := pg_catalog.array_append(v_changed_fields, 'advance_allowed_weekdays');
  end if;
  if v_wk_days is distinct from v_current.weekly_payroll_allowed_weekdays then
    v_changed_fields := pg_catalog.array_append(v_changed_fields, 'weekly_payroll_allowed_weekdays');
  end if;

  v_before_snap := public.direct_entry_project_snapshot(v_current);
  v_reason_id := public.direct_entry_reason(p_app_user_id, v_reason);

  update public.direct_entry_projects
     set temp_cycle_type = v_temp_type,
         temp_cycle_anchor_day = v_temp_anchor,
         perm_cycle_type = v_perm_type,
         perm_cycle_anchor_day = v_perm_anchor,
         perm_fee_duration_days = v_perm_fee,
         weekly_payroll_enabled = v_weekly_enabled,
         weekly_holdback_workdays = v_holdback,
         advance_allowed_weekdays = v_adv_days,
         weekly_payroll_allowed_weekdays = v_wk_days,
         updated_at = v_now
   where project_id = v_project_id
  returning * into v_after;

  select b.project_version, b.revision_id
    into v_project_version, v_revision_id
    from public.direct_entry_bump_project_version(
      v_project_id,
      p_app_user_id,
      v_reason_id,
      v_before_snap,
      public.direct_entry_project_snapshot(v_after)
    ) b;

  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref, scope_kind,
    outcome, reason_id, changed_fields, project_revision_id
  ) values (
    p_auth_subject, p_app_user_id, 'project_hub_update_pay_cycle_config', v_authority,
    v_project_id, 'all', 'APPLIED', v_reason_id,
    pg_catalog.array_append(v_changed_fields, 'version'),
    v_revision_id
  );

  v_result := pg_catalog.jsonb_build_object(
    'project_id', v_after.project_id,
    'version', v_project_version,
    'revision_id', v_revision_id,
    'temp_cycle_type', v_after.temp_cycle_type,
    'temp_cycle_anchor_day', v_after.temp_cycle_anchor_day,
    'perm_cycle_type', v_after.perm_cycle_type,
    'perm_cycle_anchor_day', v_after.perm_cycle_anchor_day,
    'perm_fee_duration_days', v_after.perm_fee_duration_days,
    'weekly_payroll_enabled', v_after.weekly_payroll_enabled,
    'weekly_holdback_workdays', v_after.weekly_holdback_workdays,
    'advance_allowed_weekdays', v_after.advance_allowed_weekdays,
    'weekly_payroll_allowed_weekdays', v_after.weekly_payroll_allowed_weekdays,
    'updated_at', public.project_hub__internal_iso_utc(v_after.updated_at)
  );

  perform public.direct_entry_idempotency_finish(
    p_app_user_id, 'project_hub_update_pay_cycle_config', v_idem, v_result
  );

  return v_result;
end;
$function$;

revoke all on function public.project_hub_update_pay_cycle_config_v1(
  uuid, uuid, text, integer, text, smallint, text, smallint, smallint, boolean, smallint, smallint[], smallint[], text, text
) from public, anon, authenticated, service_role;
grant execute on function public.project_hub_update_pay_cycle_config_v1(
  uuid, uuid, text, integer, text, smallint, text, smallint, smallint, boolean, smallint, smallint[], smallint[], text, text
) to service_role;

-- Update project_hub_get_project_detail_v1 (exact same 3-arg signature)
-- Exposes the 9 new cycle config fields on profile while keeping 100% compatibility
create or replace function public.project_hub_get_project_detail_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_project_id text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_today_vn date := public.direct_entry_authorization_date();
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_project public.direct_entry_projects%rowtype;
  v_prov_code text := null;
  v_prov_name text := null;
  v_park_code text := null;
  v_park_name text := null;
  v_first_rev_at timestamptz := null;
  v_permissions jsonb;
  v_latest_cycle jsonb := null;
  v_profile jsonb;
  v_managers jsonb := '[]'::jsonb;
  v_accountants jsonb := '[]'::jsonb;
  v_next_acct_version integer := 1;
  v_team_scopes jsonb := '[]'::jsonb;
  v_organization jsonb;
  v_workforce_summary jsonb := null;
  v_recruitment_crm_summary jsonb;
  v_finance_summary jsonb := null;
begin
  perform public.project_hub__internal_assert_internal_actor(p_auth_subject, p_app_user_id);

  if v_project_id is null then
    raise exception 'PROJECT_NOT_FOUND' using errcode = 'P0002';
  end if;

  select p.*
    into v_project
    from public.direct_entry_projects p
   where p.project_id = v_project_id;

  if not found then
    raise exception 'PROJECT_NOT_FOUND' using errcode = 'P0002';
  end if;

  select prov.province_code, prov.display_name
    into v_prov_code, v_prov_name
    from public.administrative_provinces prov
   where prov.province_id = v_project.default_province_id;

  select ip.industrial_park_code, ip.display_name
    into v_park_code, v_park_name
    from public.industrial_parks ip
   where ip.industrial_park_id = v_project.default_industrial_park_id;

  select min(r.created_at)
    into v_first_rev_at
    from public.direct_entry_project_revisions r
   where r.project_id = v_project.project_id;

  v_permissions := public.project_hub__internal_resolve_permissions(
    p_auth_subject, p_app_user_id, v_project.project_id
  );

  if coalesce((v_permissions->>'can_view_finance_summary')::boolean, false)
     or coalesce((v_permissions->>'can_edit_payroll_schedule')::boolean, false) then
    select pg_catalog.jsonb_build_object(
             'cycle_id', cyc.cycle_id,
             'period_id', cyc.period_id,
             'period_code', per.period_code,
             'period_label', per.label,
             'cycle_status', cyc.cycle_status,
             'cutoff_due_date', case when cyc.cutoff_due_date is not null then cyc.cutoff_due_date::text else null end,
             'check_deadline_at', public.project_hub__internal_iso_utc(cyc.check_deadline_at),
             'payslip_due_date', case when cyc.payslip_due_date is not null then cyc.payslip_due_date::text else null end,
             'payout_due_date', case when cyc.payout_due_date is not null then cyc.payout_due_date::text else null end,
             'workday_published_at', public.project_hub__internal_iso_utc(cyc.workday_published_at),
             'workday_finalized_at', public.project_hub__internal_iso_utc(cyc.workday_finalized_at),
             'payslip_published_at', public.project_hub__internal_iso_utc(cyc.payslip_published_at),
             'payroll_paid_at', public.project_hub__internal_iso_utc(cyc.payroll_paid_at),
             'latest_workday_batch_id', cyc.latest_workday_batch_id,
             'latest_payslip_batch_id', cyc.latest_payslip_batch_id
           )
      into v_latest_cycle
      from public.project_payroll_cycle_instances cyc
      join public.workday_recon_periods per on per.period_id = cyc.period_id
     where cyc.project_id = v_project.project_id
     order by per.default_start_date desc, cyc.updated_at desc
     limit 1;
  end if;

  v_profile := pg_catalog.jsonb_build_object(
    'project_id', v_project.project_id,
    'display_name', v_project.display_name,
    'active', v_project.active,
    'version', v_project.version,
    'lifecycle_status', v_project.lifecycle_status,
    'priority_level', v_project.priority_level,
    'customer_name', v_project.customer_name,
    'manufacturing_industry', v_project.manufacturing_industry,
    'default_province_id', v_project.default_province_id,
    'default_province_code', v_prov_code,
    'default_province_name', v_prov_name,
    'default_industrial_park_id', v_project.default_industrial_park_id,
    'default_industrial_park_code', v_park_code,
    'default_industrial_park_name', v_park_name,
    'rehire_policy', v_project.rehire_policy,
    'rehire_cooldown_days', v_project.rehire_cooldown_days,
    'operational_notes', v_project.operational_notes,
    'workday_cutoff_day', v_project.workday_cutoff_day,
    'workday_check_window_days', v_project.workday_check_window_days,
    'payroll_publish_day', v_project.payroll_publish_day,
    'payroll_publish_month_offset', v_project.payroll_publish_month_offset,
    'payroll_payout_day', v_project.payroll_payout_day,
    'payroll_payout_month_offset', v_project.payroll_payout_month_offset,
    'temp_cycle_type', v_project.temp_cycle_type,
    'temp_cycle_anchor_day', v_project.temp_cycle_anchor_day,
    'perm_cycle_type', v_project.perm_cycle_type,
    'perm_cycle_anchor_day', v_project.perm_cycle_anchor_day,
    'perm_fee_duration_days', v_project.perm_fee_duration_days,
    'weekly_payroll_enabled', v_project.weekly_payroll_enabled,
    'weekly_holdback_workdays', v_project.weekly_holdback_workdays,
    'advance_allowed_weekdays', v_project.advance_allowed_weekdays,
    'weekly_payroll_allowed_weekdays', v_project.weekly_payroll_allowed_weekdays,
    'latest_payroll_cycle', v_latest_cycle,
    'location', case
      when v_project.location_latitude is not null and v_project.location_longitude is not null then
        pg_catalog.jsonb_build_object(
          'address', v_project.location_address,
          'latitude', v_project.location_latitude::double precision,
          'longitude', v_project.location_longitude::double precision,
          'radius_meters', v_project.location_radius_meters,
          'confirmed_at', public.project_hub__internal_iso_utc(v_project.location_confirmed_at),
          'confirmed_by_user_id', v_project.location_confirmed_by_user_id,
          'confirmed_by_display_name', case
            when v_project.location_confirmed_by_user_id is not null
              then public.project_hub__internal_resolve_display_name(v_project.location_confirmed_by_user_id, null)
            else null
          end
        )
      else null
    end,
    'created_at', public.project_hub__internal_iso_utc(coalesce(v_first_rev_at, v_project.updated_at)),
    'updated_at', public.project_hub__internal_iso_utc(v_project.updated_at)
  );

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'assignment_id', a.assignment_id,
               'project_id', a.project_id,
               'project_version', v_project.version,
               'manager_recruiter_id', a.manager_recruiter_id,
               'display_name', coalesce(
                 public.project_hub__internal_resolve_display_name(lnk.app_user_id, r.display_name),
                 r.display_name
               ),
               'personnel_code', r.personnel_code,
               'personnel_position', r.personnel_position,
               'valid_from', a.valid_from::text,
               'valid_to', case when a.valid_to is null then null else a.valid_to::text end,
               'effective', (
                 a.is_current = true
                 and a.revoked_at is null
                 and a.valid_to is null
                 and a.valid_from <= v_today_vn
                 and coalesce(r.active, false) = true
                 and lnk.app_user_id is not null
               ),
               'version', a.version,
               'revoked_at', public.project_hub__internal_iso_utc(a.revoked_at),
               'created_at', public.project_hub__internal_iso_utc(a.created_at),
               'updated_at', public.project_hub__internal_iso_utc(a.updated_at)
             )
             order by (a.is_current and a.revoked_at is null) desc, a.valid_from desc, a.assignment_id asc
           ),
           '[]'::jsonb
         )
    into v_managers
    from public.direct_entry_project_manager_assignments a
    left join public.recruiters r
      on r.recruiter_id = a.manager_recruiter_id
    left join lateral (
      select l.app_user_id
        from public.direct_entry_app_user_recruiter_links l
        join public.direct_entry_app_users u
          on u.app_user_id = l.app_user_id
       where l.recruiter_id = a.manager_recruiter_id
         and l.verified = true
         and l.is_current = true
         and not coalesce(l.suspended_by_account_disable, false)
         and l.valid_from <= v_today_vn
         and (l.valid_to is null or l.valid_to > v_today_vn)
         and u.enabled = true
         and u.auth_subject is not null
       order by l.valid_from desc, l.link_id desc
       limit 1
    ) lnk on true
   where a.project_id = v_project.project_id;

  select coalesce(max(pa.version), 0)::integer + 1
    into v_next_acct_version
    from public.vendor_finance_project_accountants pa
   where pa.project_id = v_project.project_id;

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'assignment_id', pa.assignment_id,
               'project_id', pa.project_id,
               'version', pa.version,
               'accountant_user_id', pa.accountant_user_id,
               'display_name', coalesce(
                 public.project_hub__internal_resolve_display_name(pa.accountant_user_id, u.display_name),
                 u.display_name,
                 pa.accountant_user_id::text
               ),
               'employee_code', per.employee_code,
               'in_accounting_department', public.org_department__internal_has_active_membership(
                 pa.accountant_user_id, 'ACCOUNTING', v_today_vn
               ),
               'valid_from', pa.valid_from::text,
               'valid_to', case when pa.valid_to is null then null else pa.valid_to::text end,
               'state', case
                 when pa.valid_to is not null and pa.valid_to = pa.valid_from then 'CANCELLED'
                 when pa.valid_to is not null and pa.valid_to <= v_today_vn then 'ENDED'
                 when pa.valid_from > v_today_vn then 'SCHEDULED'
                 else 'ACTIVE'
               end,
               'ended_at', public.project_hub__internal_iso_utc(pa.ended_at),
               'created_at', public.project_hub__internal_iso_utc(pa.created_at),
               'updated_at', public.project_hub__internal_iso_utc(pa.updated_at)
             )
             order by (pa.valid_to is null) desc, pa.valid_from desc, pa.version desc, pa.assignment_id asc
           ),
           '[]'::jsonb
         )
    into v_accountants
    from public.vendor_finance_project_accountants pa
    join public.direct_entry_app_users u
      on u.app_user_id = pa.accountant_user_id
    left join lateral (
      select p.employee_code
        from public.organization_account_person_links l
        join public.organization_persons p
          on p.person_id = l.person_id
       where l.app_user_id = pa.accountant_user_id
         and l.ended_at is null
         and l.started_at <= v_now
       order by l.started_at desc, l.link_id desc
       limit 1
    ) per on true
   where pa.project_id = v_project.project_id;

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'mapping_id', s.mapping_id,
               'project_id', s.project_id,
               'team_id', s.team_id,
               'team_code', t.code,
               'team_display_name', t.display_name,
               'team_active', t.active,
               'valid_from', s.valid_from::text,
               'valid_to', case when s.valid_to is null then null else s.valid_to::text end,
               'is_current', s.is_current,
               'effective', (s.is_current and s.revoked_at is null and v_project.active and t.active),
               'version', s.version,
               'revoked_at', public.project_hub__internal_iso_utc(s.revoked_at),
               'created_at', public.project_hub__internal_iso_utc(s.created_at),
               'updated_at', public.project_hub__internal_iso_utc(s.updated_at)
             )
             order by (s.valid_to is null and s.revoked_at is null) desc, s.valid_from desc, pg_catalog.lower(t.display_name) asc, s.mapping_id asc
           ),
           '[]'::jsonb
         )
    into v_team_scopes
    from public.direct_entry_project_team_scopes s
    join public.teams t
      on t.team_id = s.team_id
   where s.project_id = v_project.project_id;

  v_organization := pg_catalog.jsonb_build_object(
    'managers', v_managers,
    'accountants', v_accountants,
    'next_accountant_version', v_next_acct_version,
    'team_scopes', v_team_scopes
  );

  if coalesce((v_permissions->>'can_view_workforce_stats')::boolean, false) then
    declare
      v_active_on integer := 0;
      v_unconfirmed integer := 0;
      v_off_count integer := 0;
      v_pending_confirm integer := 0;
      v_hrp_self_on integer := 0;
      v_hrp_ads_on integer := 0;
      v_hrp_ctv_on integer := 0;
      v_vendor_on integer := 0;
      v_temp_loan_in_on integer := 0;
      v_temp_loan_out_on integer := 0;
      v_hired_30d integer := 0;
      v_off_30d integer := 0;
      v_early_off_7d integer := 0;
      v_avg_off_lag double precision := null;
      v_missing_checkout_7d integer := 0;
      v_mid_shift_7d integer := 0;
      v_open_shift_7d integer := 0;
      v_out_of_radius_7d integer := 0;
      v_att_anomalies_7d integer := 0;
    begin
      with entry_current as (
        select de.entry_id,
               de.provider_type,
               de.collaborator_id,
               de.is_ads_lead,
               de.assignment_kind,
               de.loan_rejected_at,
               de.intake_confirmation_status,
               de.intake_confirmed_at,
               de.first_work_date,
               st.status as current_status
          from public.direct_entries de
          join public.direct_entry_submissions sub
            on sub.submission_id = de.submission_id
           and sub.state = 'SUBMITTED'
          left join lateral (
            select ev.status
              from public.direct_entry_employment_status_events ev
             where ev.entry_id = de.entry_id
               and not exists (
                 select 1
                   from public.direct_entry_employment_status_events r
                  where r.supersedes_event_id = ev.event_id
               )
             order by ev.effective_date desc, ev.version desc, ev.applied_at desc, ev.event_id desc
             limit 1
          ) st on true
         where de.project_id = v_project.project_id
           and de.deleted_at is null
           and de.voided_at is null
      )
      select pg_catalog.count(*) filter (where ec.current_status = 'ON')::integer,
             pg_catalog.count(*) filter (where ec.current_status = 'UNCONFIRMED')::integer,
             pg_catalog.count(*) filter (where ec.current_status = 'OFF')::integer,
             pg_catalog.count(*) filter (where ec.intake_confirmation_status = 'PENDING')::integer,
             pg_catalog.count(*) filter (
               where ec.current_status = 'ON'
                 and ec.assignment_kind = 'STANDARD'
                 and ec.provider_type = 'hrp'
                 and ec.collaborator_id is null
                 and not coalesce(ec.is_ads_lead, false)
             )::integer,
             pg_catalog.count(*) filter (
               where ec.current_status = 'ON'
                 and ec.assignment_kind = 'STANDARD'
                 and ec.provider_type = 'hrp'
                 and ec.collaborator_id is null
                 and coalesce(ec.is_ads_lead, false) = true
             )::integer,
             pg_catalog.count(*) filter (
               where ec.current_status = 'ON'
                 and ec.assignment_kind = 'STANDARD'
                 and ec.provider_type = 'hrp'
                 and ec.collaborator_id is not null
             )::integer,
             pg_catalog.count(*) filter (
               where ec.current_status = 'ON'
                 and ec.provider_type = 'vendor'
             )::integer,
             pg_catalog.count(*) filter (
               where ec.current_status = 'ON'
                 and ec.assignment_kind = 'TEMPORARY_LOAN'
                 and ec.loan_rejected_at is null
             )::integer,
             pg_catalog.count(*) filter (
               where ec.intake_confirmation_status = 'CONFIRMED'
                 and coalesce((ec.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, ec.first_work_date)
                     between (v_today_vn - 30) and v_today_vn
             )::integer
        into v_active_on, v_unconfirmed, v_off_count, v_pending_confirm,
             v_hrp_self_on, v_hrp_ads_on, v_hrp_ctv_on, v_vendor_on,
             v_temp_loan_in_on, v_hired_30d
        from entry_current ec;

      select pg_catalog.count(*)::integer
        into v_temp_loan_out_on
        from public.direct_entries out_e
        join public.direct_entry_submissions out_sub
          on out_sub.submission_id = out_e.submission_id
         and out_sub.state = 'SUBMITTED'
        join public.direct_entries home_e
          on home_e.entry_id = out_e.loan_home_entry_id
         and home_e.project_id = v_project.project_id
         and home_e.deleted_at is null
         and home_e.voided_at is null
        join lateral (
          select ev.status
            from public.direct_entry_employment_status_events ev
           where ev.entry_id = out_e.entry_id
             and not exists (
               select 1
                 from public.direct_entry_employment_status_events r
                where r.supersedes_event_id = ev.event_id
             )
           order by ev.effective_date desc, ev.version desc, ev.applied_at desc, ev.event_id desc
           limit 1
        ) st on st.status = 'ON'
       where out_e.assignment_kind = 'TEMPORARY_LOAN'
         and out_e.loan_rejected_at is null
         and out_e.project_id <> v_project.project_id
         and out_e.deleted_at is null
         and out_e.voided_at is null;

      select pg_catalog.count(distinct ev.entry_id) filter (
               where ev.effective_date between (v_today_vn - 30) and v_today_vn
             )::integer,
             pg_catalog.count(distinct ev.entry_id) filter (
               where ev.effective_date between (v_today_vn - 30) and v_today_vn
                 and (ev.effective_date - de.first_work_date) < 7
             )::integer,
             pg_catalog.round(
               pg_catalog.avg(((ev.applied_at at time zone 'Asia/Ho_Chi_Minh')::date - ev.effective_date)::numeric)
                 filter (where ev.effective_date between (v_today_vn - 60) and v_today_vn),
               2
             )::double precision
        into v_off_30d, v_early_off_7d, v_avg_off_lag
        from public.direct_entry_employment_status_events ev
        join public.direct_entries de
          on de.entry_id = ev.entry_id
        join public.direct_entry_submissions sub
          on sub.submission_id = de.submission_id
         and sub.state = 'SUBMITTED'
       where de.project_id = v_project.project_id
         and de.deleted_at is null
         and de.voided_at is null
         and ev.status = 'OFF'
         and not exists (
           select 1
             from public.direct_entry_employment_status_events r
            where r.supersedes_event_id = ev.event_id
         );

      select pg_catalog.count(*) filter (where wr.shift_status = 'MISSING_CHECKOUT')::integer,
             pg_catalog.count(*) filter (where wr.shift_status = 'PROJECT_CHANGED_MID_SHIFT')::integer,
             pg_catalog.count(*) filter (where wr.shift_status = 'OPEN')::integer
        into v_missing_checkout_7d, v_mid_shift_7d, v_open_shift_7d
        from public.worker_attendance__internal_reconciliation_rows(
          v_now,
          v_today_vn,
          v_today_vn - 7,
          v_today_vn,
          true,
          array[]::text[],
          array[]::uuid[],
          array[]::uuid[],
          v_project.project_id,
          null,
          null,
          16
        ) wr;

      select pg_catalog.count(*)::integer
        into v_out_of_radius_7d
        from public.worker_attendance_events wae
       where wae.project_id = v_project.project_id
         and wae.shift_business_date between (v_today_vn - 7) and v_today_vn
         and wae.distance_meters_exact > wae.radius_meters_used::double precision;

      v_att_anomalies_7d := v_missing_checkout_7d + v_mid_shift_7d + v_out_of_radius_7d;

      v_workforce_summary := pg_catalog.jsonb_build_object(
        'active_on_count', v_active_on,
        'unconfirmed_count', v_unconfirmed,
        'off_count', v_off_count,
        'pending_confirm_count', v_pending_confirm,
        'channel_split', pg_catalog.jsonb_build_object(
          'hrp_self_on', v_hrp_self_on,
          'hrp_ads_on', v_hrp_ads_on,
          'hrp_ctv_on', v_hrp_ctv_on,
          'vendor_on', v_vendor_on,
          'temp_loan_in_on', v_temp_loan_in_on,
          'temp_loan_out_on', v_temp_loan_out_on
        ),
        'hired_30d_count', v_hired_30d,
        'off_30d_count', v_off_30d,
        'early_off_lt_7d_30d_count', v_early_off_7d,
        'avg_off_reporting_lag_days_60d', v_avg_off_lag,
        'attendance_anomalies_7d', v_att_anomalies_7d,
        'attendance_anomalies_breakdown', pg_catalog.jsonb_build_object(
          'missing_checkout_count', v_missing_checkout_7d,
          'project_changed_mid_shift_count', v_mid_shift_7d,
          'out_of_radius_count', v_out_of_radius_7d,
          'open_shift_count', v_open_shift_7d
        )
      );
    end;
  end if;

  declare
    v_pub_briefs integer := 0;
    v_withdrawn_briefs integer := 0;
    v_total_apps integer := 0;
    v_unread_apps integer := 0;
    v_crm_open_total integer := 0;
    v_crm_new integer := 0;
    v_crm_contacting integer := 0;
    v_crm_interview integer := 0;
    v_crm_converted integer := 0;
    v_crm_closed_no_conv integer := 0;
    v_crm_waiting_entry integer := 0;
    v_crm_pending_reconcile integer := 0;
    v_crm_active_desired integer := 0;
    v_crm_open_disputes integer := 0;
    v_briefs_json jsonb := '[]'::jsonb;
  begin
    select pg_catalog.count(*) filter (where b.status = 'PUBLISHED')::integer,
           pg_catalog.count(*) filter (where b.status = 'WITHDRAWN')::integer
      into v_pub_briefs, v_withdrawn_briefs
      from public.recruitment_project_briefs b
     where b.project_id = v_project.project_id;

    select pg_catalog.count(*)::integer,
           pg_catalog.count(*) filter (where a.read_at is null)::integer
      into v_total_apps, v_unread_apps
      from public.recruitment_job_applications a
      join public.recruitment_project_briefs b
        on b.brief_id = a.brief_id
     where b.project_id = v_project.project_id;

    select pg_catalog.count(*) filter (where cc.queue_state in ('QUEUED', 'ASSIGNED') and not coalesce(cc.archived_to_stop_care, false))::integer,
           pg_catalog.count(*) filter (where cc.stage = 'NEW')::integer,
           pg_catalog.count(*) filter (where cc.stage = 'CONTACTING')::integer,
           pg_catalog.count(*) filter (where cc.stage = 'INTERVIEW_SCHEDULED')::integer,
           pg_catalog.count(*) filter (where cc.stage = 'CONVERTED')::integer,
           pg_catalog.count(*) filter (where cc.stage = 'CLOSED_NO_CONVERT')::integer
      into v_crm_open_total, v_crm_new, v_crm_contacting,
           v_crm_interview, v_crm_converted, v_crm_closed_no_conv
      from public.crm_care_cycles cc
     where cc.target_project_id = v_project.project_id;

    select pg_catalog.count(*) filter (where cv.status = 'WAITING_ENTRY')::integer,
           pg_catalog.count(*) filter (where cv.status = 'PENDING_RECONCILE')::integer
      into v_crm_waiting_entry, v_crm_pending_reconcile
      from public.crm_conversions cv
      left join public.crm_care_cycles cc
        on cc.care_cycle_id = cv.care_cycle_id
     where cv.target_project_id = v_project.project_id
        or cc.target_project_id = v_project.project_id;

    select pg_catalog.count(distinct cc.care_cycle_id)::integer
      into v_crm_active_desired
      from public.crm_care_cycles cc
      join public.crm_contacts ct
        on ct.contact_id = cc.contact_id
     where cc.queue_state in ('QUEUED', 'ASSIGNED')
       and not coalesce(cc.archived_to_stop_care, false)
       and (
         cc.target_project_id = v_project.project_id
         or ct.desired_project_id = v_project.project_id
       );

    select pg_catalog.count(*)::integer
      into v_crm_open_disputes
      from public.crm_attribution_disputes d
      join public.direct_entries de
        on de.entry_id = d.entry_id
     where d.status = 'OPEN'
       and de.project_id = v_project.project_id
       and de.deleted_at is null
       and de.voided_at is null;

    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'brief_id', b.brief_id,
                 'status', b.status,
                 'version', b.version,
                 'customer_name', b.customer_name,
                 'shift_pattern', b.shift_pattern,
                 'expected_headcount', b.expected_headcount,
                 'base_salary_vnd', b.base_salary_vnd,
                 'average_income_min_vnd', b.average_income_min_vnd,
                 'average_income_max_vnd', b.average_income_max_vnd,
                 'industrial_park_id', b.industrial_park_id,
                 'industrial_park_name', ip.display_name,
                 'published_at', public.project_hub__internal_iso_utc(b.published_at),
                 'updated_at', public.project_hub__internal_iso_utc(b.updated_at),
                 'withdrawn_at', public.project_hub__internal_iso_utc(b.withdrawn_at),
                 'application_count', coalesce(app_cnt.total_count, 0),
                 'unread_application_count', coalesce(app_cnt.unread_count, 0)
               )
               order by (b.status = 'PUBLISHED') desc, b.published_at desc, b.brief_id desc
             ),
             '[]'::jsonb
           )
      into v_briefs_json
      from (
        select b0.*
          from public.recruitment_project_briefs b0
         where b0.project_id = v_project.project_id
         order by (b0.status = 'PUBLISHED') desc, b0.published_at desc, b0.brief_id desc
         limit 50
      ) b
      join public.industrial_parks ip
        on ip.industrial_park_id = b.industrial_park_id
      left join lateral (
        select pg_catalog.count(*)::integer as total_count,
               pg_catalog.count(*) filter (where a.read_at is null)::integer as unread_count
          from public.recruitment_job_applications a
         where a.brief_id = b.brief_id
      ) app_cnt on true;

    v_recruitment_crm_summary := pg_catalog.jsonb_build_object(
      'published_brief_count', v_pub_briefs,
      'withdrawn_brief_count', v_withdrawn_briefs,
      'total_applications_count', v_total_apps,
      'unread_applications_count', v_unread_apps,
      'crm_funnel', pg_catalog.jsonb_build_object(
        'open_total', v_crm_open_total,
        'new_count', v_crm_new,
        'contacting_count', v_crm_contacting,
        'interview_scheduled_count', v_crm_interview,
        'converted_count', v_crm_converted,
        'closed_no_convert_count', v_crm_closed_no_conv,
        'waiting_entry_handoffs_count', v_crm_waiting_entry,
        'pending_reconcile_conversions', v_crm_pending_reconcile,
        'active_desired_leads_count', v_crm_active_desired,
        'open_attribution_disputes_count', v_crm_open_disputes
      ),
      'briefs', v_briefs_json
    );
  end;

  if coalesce((v_permissions->>'can_view_finance_summary')::boolean, false) then
    declare
      v_total_payable_num numeric := 0::numeric;
      v_total_advance_num numeric := 0::numeric;
      v_net_balance_num numeric := 0::numeric;
      v_overdue_payable_num numeric := 0::numeric;
      v_overdue_entry_count integer := 0;
      v_due_today_payable_num numeric := 0::numeric;
      v_due_today_entry_count integer := 0;
      v_open_periods jsonb := '[]'::jsonb;
      v_sa_open_count integer := 0;
      v_sa_open_vnd numeric := 0::numeric;
      v_sa_approved_count integer := 0;
      v_sa_approved_vnd numeric := 0::numeric;
      v_sa_pending_evidence integer := 0;
    begin
      with project_subledgers as (
        select distinct e.partner_kind,
               coalesce(e.vendor_id, e.collaborator_id) as partner_id,
               e.ledger_scope,
               e.project_id,
               e.responsible_accountant_user_id as accountant_ref,
               e.contract_type
          from public.vendor_finance_entries e
         where e.project_id = v_project.project_id
      ),
      subledger_balances as (
        select ps.*,
               coalesce(lat.balance_after_minor, 0)::bigint as current_balance_minor
          from project_subledgers ps
          left join lateral (
            select e.balance_after_minor
              from public.vendor_finance_entries e
             where e.partner_kind = ps.partner_kind
               and coalesce(e.vendor_id, e.collaborator_id) = ps.partner_id
               and e.ledger_scope = ps.ledger_scope
               and e.project_id is not distinct from ps.project_id
               and e.responsible_accountant_user_id is not distinct from ps.accountant_ref
               and e.contract_type = ps.contract_type
             order by e.vendor_sequence desc
             limit 1
          ) lat on true
      ),
      active_entries as (
        select e.entry_id,
               e.partner_kind,
               coalesce(e.vendor_id, e.collaborator_id) as partner_id,
               e.ledger_scope,
               e.project_id,
               e.responsible_accountant_user_id as accountant_ref,
               e.contract_type,
               e.vendor_sequence,
               e.amount_minor,
               e.balance_delta_minor,
               e.effective_date,
               e.due_date
          from public.vendor_finance_entries e
         where e.project_id = v_project.project_id
           and e.effective_date <= v_today_vn
           and e.entry_type <> 'REVERSAL'
           and not exists (
             select 1
               from public.vendor_finance_entries rev
              where rev.reverses_entry_id = e.entry_id
                and rev.effective_date <= v_today_vn
           )
      ),
      subledger_reductions as (
        select ae.partner_kind,
               ae.partner_id,
               ae.ledger_scope,
               ae.project_id,
               ae.accountant_ref,
               ae.contract_type,
               coalesce(sum(ae.amount_minor::numeric) filter (where ae.balance_delta_minor < 0), 0::numeric) as total_reduction_num
          from active_entries ae
         group by ae.partner_kind, ae.partner_id, ae.ledger_scope, ae.project_id, ae.accountant_ref, ae.contract_type
      ),
      charge_fifo as (
        select ae.entry_id,
               ae.due_date,
               (
                 ae.amount_minor::numeric - greatest(
                   0::numeric,
                   least(
                     ae.amount_minor::numeric,
                     coalesce(sr.total_reduction_num, 0::numeric) - (
                       sum(ae.amount_minor::numeric) over (
                         partition by ae.partner_kind, ae.partner_id, ae.ledger_scope, ae.project_id, ae.accountant_ref, ae.contract_type
                         order by ae.effective_date asc, ae.vendor_sequence asc
                         rows between unbounded preceding and current row
                       ) - ae.amount_minor::numeric
                     )
                   )
                 )
               ) as remaining_payable_num
          from active_entries ae
          left join subledger_reductions sr
            on sr.partner_kind = ae.partner_kind
           and sr.partner_id = ae.partner_id
           and sr.ledger_scope = ae.ledger_scope
           and sr.project_id is not distinct from ae.project_id
           and sr.accountant_ref is not distinct from ae.accountant_ref
           and sr.contract_type = ae.contract_type
         where ae.balance_delta_minor > 0
      )
      select coalesce((select sum(sb.current_balance_minor::numeric) from subledger_balances sb where sb.current_balance_minor > 0), 0::numeric),
             coalesce((select sum((-sb.current_balance_minor::numeric)) from subledger_balances sb where sb.current_balance_minor < 0), 0::numeric),
             coalesce((select sum(sb.current_balance_minor::numeric) from subledger_balances sb), 0::numeric),
             coalesce((select sum(cf.remaining_payable_num) from charge_fifo cf where cf.remaining_payable_num > 0 and cf.due_date is not null and cf.due_date < v_today_vn), 0::numeric),
             coalesce((select pg_catalog.count(*)::integer from charge_fifo cf where cf.remaining_payable_num > 0 and cf.due_date is not null and cf.due_date < v_today_vn), 0),
             coalesce((select sum(cf.remaining_payable_num) from charge_fifo cf where cf.remaining_payable_num > 0 and cf.due_date = v_today_vn), 0::numeric),
             coalesce((select pg_catalog.count(*)::integer from charge_fifo cf where cf.remaining_payable_num > 0 and cf.due_date = v_today_vn), 0)
        into v_total_payable_num, v_total_advance_num, v_net_balance_num,
             v_overdue_payable_num, v_overdue_entry_count,
             v_due_today_payable_num, v_due_today_entry_count;

      select coalesce(
               pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object(
                   'period_id', fp.period_id,
                   'period_code', fp.period_code,
                   'label', fp.label,
                   'start_date', fp.start_date::text,
                   'end_date', fp.end_date::text,
                   'status', fp.status
                 )
                 order by fp.start_date asc, fp.period_id asc
               ),
               '[]'::jsonb
             )
        into v_open_periods
        from public.finance_accounting_periods fp
       where fp.status = 'OPEN';

      select pg_catalog.count(*) filter (where r.request_state in ('OPEN', 'NEEDS_INFO'))::integer,
             coalesce(sum(r.requested_amount_vnd::numeric) filter (where r.request_state in ('OPEN', 'NEEDS_INFO')), 0::numeric),
             pg_catalog.count(*) filter (where r.request_state = 'APPROVED')::integer,
             coalesce(sum(r.requested_amount_vnd::numeric) filter (where r.request_state = 'APPROVED'), 0::numeric),
             pg_catalog.count(*) filter (
               where r.request_state = 'APPROVED'
                 and r.evidence_review_state in ('NOT_UPLOADED', 'RETAKE_REQUIRED')
             )::integer
        into v_sa_open_count, v_sa_open_vnd,
             v_sa_approved_count, v_sa_approved_vnd,
             v_sa_pending_evidence
        from public.salary_advance_requests r
       where r.project_id = v_project.project_id;

      v_finance_summary := pg_catalog.jsonb_build_object(
        'total_payable_minor', pg_catalog.trunc(v_total_payable_num, 0)::text,
        'total_advance_minor', pg_catalog.trunc(v_total_advance_num, 0)::text,
        'net_balance_minor', pg_catalog.trunc(v_net_balance_num, 0)::text,
        'overdue_payable_minor', pg_catalog.trunc(v_overdue_payable_num, 0)::text,
        'overdue_entry_count', v_overdue_entry_count,
        'due_today_payable_minor', pg_catalog.trunc(v_due_today_payable_num, 0)::text,
        'due_today_entry_count', v_due_today_entry_count,
        'open_periods', v_open_periods,
        'latest_payroll_cycle', v_latest_cycle,
        'salary_advance_summary', pg_catalog.jsonb_build_object(
          'open_count', v_sa_open_count,
          'open_amount_vnd', pg_catalog.trunc(v_sa_open_vnd, 0)::text,
          'approved_count', v_sa_approved_count,
          'approved_amount_vnd', pg_catalog.trunc(v_sa_approved_vnd, 0)::text,
          'pending_evidence_count', v_sa_pending_evidence
        )
      );
    end;
  end if;

  return pg_catalog.jsonb_build_object(
    'profile', v_profile,
    'permissions', v_permissions,
    'organization', v_organization,
    'workforce_summary', v_workforce_summary,
    'recruitment_crm_summary', v_recruitment_crm_summary,
    'finance_summary', v_finance_summary
  );
end;
$function$;

revoke all on function public.project_hub_get_project_detail_v1(uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.project_hub_get_project_detail_v1(uuid, uuid, text)
  to service_role;

-- =============================================================================
-- SECTION 7: Project Pay Periods, Subperiods & BCC Profile RPCs (service_role)
-- =============================================================================

-- 1. public.workday_payroll_list_project_pay_periods_v1
create or replace function public.workday_payroll_list_project_pay_periods_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_project_id text default null,
  p_period_month text default null,
  p_labor_track text default null,
  p_status text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_scope jsonb;
  v_can_all boolean := false;
  v_allowed text[] := array[]::text[];
  v_proj text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_month text := nullif(pg_catalog.btrim(coalesce(p_period_month, '')), '');
  v_track text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_labor_track, ''))), '');
  v_status text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_status, ''))), '');
  v_rows jsonb := '[]'::jsonb;
begin
  v_scope := public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
  v_can_all := coalesce((v_scope->>'can_read_all_projects')::boolean, false);
  v_allowed := coalesce(
    array(select pg_catalog.jsonb_array_elements_text(v_scope->'allowed_project_ids')),
    array[]::text[]
  );

  if not v_can_all and v_proj is not null and not (v_proj = any(v_allowed)) then
    raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
  end if;

  if v_month is not null and v_month !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then
    raise exception 'WORKDAY_INVALID_QUERY' using errcode = '22023';
  end if;
  if v_track is not null and v_track not in ('TEMPORARY', 'PERMANENT') then
    raise exception 'WORKDAY_INVALID_QUERY' using errcode = '22023';
  end if;
  if v_status is not null and v_status not in ('OPEN', 'LOCKED', 'CLOSED') then
    raise exception 'WORKDAY_INVALID_QUERY' using errcode = '22023';
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(
      public.workday_payroll__internal_pay_period_json(pp)
      order by pp.period_month desc, pp.project_id asc, pp.labor_track asc
    ),
    '[]'::jsonb
  )
    into v_rows
    from public.project_pay_periods pp
   where (v_can_all or pp.project_id = any(v_allowed))
     and (v_proj is null or pp.project_id = v_proj)
     and (v_month is null or pp.period_month = v_month)
     and (v_track is null or pp.labor_track = v_track)
     and (v_status is null or pp.status = v_status);

  return pg_catalog.jsonb_build_object(
    'periods', v_rows,
    'can_manage_scoped_payroll', coalesce((v_scope->>'can_manage_scoped_payroll')::boolean, false)
  );
end;
$function$;

revoke all on function public.workday_payroll_list_project_pay_periods_v1(text, uuid, text, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_list_project_pay_periods_v1(text, uuid, text, text, text, text)
  to service_role;

-- 2. public.workday_payroll_upsert_project_pay_period_v1
create or replace function public.workday_payroll_upsert_project_pay_period_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_project_id text,
  p_labor_track text,
  p_period_month text,
  p_cycle_start_date date default null,
  p_cycle_end_date date default null,
  p_status text default 'OPEN',
  p_auto_generate_subperiods boolean default false,
  p_project_pay_period_id uuid default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_proj text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_track text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_labor_track, '')));
  v_month text := pg_catalog.btrim(coalesce(p_period_month, ''));
  v_status text := coalesce(nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_status, ''))), ''), 'OPEN');
  v_project public.direct_entry_projects%rowtype;
  v_month_first date;
  v_month_last date;
  v_cycle_type text;
  v_anchor_day smallint;
  v_start date := p_cycle_start_date;
  v_end date := p_cycle_end_date;
  v_recon_period_id uuid;
  v_row public.project_pay_periods%rowtype;
  v_cur_start date;
  v_cur_end date;
  v_week_idx smallint := 1;
  v_mm text;
  v_yyyy text;
  v_label text;
begin
  if v_proj is null
     or v_track not in ('TEMPORARY', 'PERMANENT')
     or v_month !~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
     or v_status not in ('OPEN', 'LOCKED', 'CLOSED') then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  perform public.workday_payroll__internal_assert_project_manager_or_accountant(
    p_auth_subject, p_app_user_id, v_proj
  );

  select prj.*
    into v_project
    from public.direct_entry_projects prj
   where prj.project_id = v_proj;

  if not found then
    raise exception 'WORKDAY_PROJECT_NOT_FOUND' using errcode = '22023';
  end if;

  v_month_first := pg_catalog.to_date(v_month || '-01', 'YYYY-MM-DD');
  v_month_last := ((v_month_first + interval '1 month') - interval '1 day')::date;

  if v_start is null or v_end is null then
    if v_track = 'TEMPORARY' then
      v_cycle_type := v_project.temp_cycle_type;
      v_anchor_day := v_project.temp_cycle_anchor_day;
    else
      v_cycle_type := v_project.perm_cycle_type;
      v_anchor_day := v_project.perm_cycle_anchor_day;
    end if;

    if v_cycle_type = 'CALENDAR_MONTH' or v_anchor_day <= 1 then
      v_start := coalesce(v_start, v_month_first);
      v_end := coalesce(v_end, v_month_last);
    else
      v_start := coalesce(
        v_start,
        public.workday_payroll__internal_resolve_calendar_date(v_month_first, v_anchor_day, (-1)::smallint)
      );
      v_end := coalesce(
        v_end,
        public.workday_payroll__internal_resolve_calendar_date(v_month_first, (v_anchor_day - 1)::smallint, 0::smallint)
      );
    end if;
  end if;

  if v_end < v_start then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  -- Ensure parent workday_recon_periods row exists for period_month (backward-compat FK)
  select p.period_id
    into v_recon_period_id
    from public.workday_recon_periods p
   where p.period_code = v_month
   limit 1;

  if v_recon_period_id is null then
    v_mm := pg_catalog.substr(v_month, 6, 2);
    v_yyyy := pg_catalog.substr(v_month, 1, 4);
    insert into public.workday_recon_periods (
      period_code,
      label,
      default_start_date,
      default_end_date,
      status,
      created_by_app_user_id,
      created_at,
      updated_at
    )
    values (
      v_month,
      'Kỳ công Tháng ' || v_mm || '/' || v_yyyy,
      v_month_first,
      v_month_last,
      'OPEN',
      p_app_user_id,
      v_now,
      v_now
    )
    on conflict (period_code) do nothing
    returning period_id into v_recon_period_id;

    if v_recon_period_id is null then
      select p.period_id
        into v_recon_period_id
        from public.workday_recon_periods p
       where p.period_code = v_month
       limit 1;
    end if;
  end if;

  if p_project_pay_period_id is not null then
    select pp.*
      into v_row
      from public.project_pay_periods pp
     where pp.project_pay_period_id = p_project_pay_period_id
     for update;

    if not found then
      raise exception 'PROJECT_PAY_PERIOD_NOT_FOUND' using errcode = '22023';
    end if;

    if v_row.project_id <> v_proj then
      raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
    end if;

    if coalesce(p_auto_generate_subperiods, false) then
      if exists (
        select 1
          from public.project_pay_subperiods sp
         where sp.project_pay_period_id = v_row.project_pay_period_id
           and sp.status = 'CLOSED'
      ) then
        raise exception 'WORKDAY_SUBPERIOD_CLOSED_LOCKED' using errcode = '22023';
      end if;
      delete from public.project_pay_subperiods
       where project_pay_period_id = v_row.project_pay_period_id;
    end if;

    update public.project_pay_periods
       set labor_track = v_track,
           period_month = v_month,
           period_id = v_recon_period_id,
           cycle_start_date = v_start,
           cycle_end_date = v_end,
           status = v_status,
           updated_by_app_user_id = p_app_user_id,
           updated_at = v_now
     where project_pay_period_id = v_row.project_pay_period_id
    returning * into v_row;
  else
    select pp.*
      into v_row
      from public.project_pay_periods pp
     where pp.project_id = v_proj
       and pp.labor_track = v_track
       and pp.period_month = v_month
     for update;

    if found then
      if coalesce(p_auto_generate_subperiods, false) then
        if exists (
          select 1
            from public.project_pay_subperiods sp
           where sp.project_pay_period_id = v_row.project_pay_period_id
             and sp.status = 'CLOSED'
        ) then
          raise exception 'WORKDAY_SUBPERIOD_CLOSED_LOCKED' using errcode = '22023';
        end if;
        delete from public.project_pay_subperiods
         where project_pay_period_id = v_row.project_pay_period_id;
      end if;

      update public.project_pay_periods
         set period_id = v_recon_period_id,
             cycle_start_date = v_start,
             cycle_end_date = v_end,
             status = v_status,
             updated_by_app_user_id = p_app_user_id,
             updated_at = v_now
       where project_pay_period_id = v_row.project_pay_period_id
      returning * into v_row;
    else
      insert into public.project_pay_periods (
        period_id,
        project_id,
        labor_track,
        period_month,
        cycle_start_date,
        cycle_end_date,
        status,
        created_by_app_user_id,
        updated_by_app_user_id,
        created_at,
        updated_at
      )
      values (
        v_recon_period_id,
        v_proj,
        v_track,
        v_month,
        v_start,
        v_end,
        v_status,
        p_app_user_id,
        p_app_user_id,
        v_now,
        v_now
      )
      returning * into v_row;
    end if;
  end if;

  if coalesce(p_auto_generate_subperiods, false) then
    if v_row.status = 'CLOSED' then
      raise exception 'WORKDAY_PERIOD_CLOSED' using errcode = '22023';
    end if;

    v_mm := pg_catalog.substr(v_row.period_month, 6, 2);
    v_yyyy := pg_catalog.substr(v_row.period_month, 1, 4);
    v_cur_start := v_row.cycle_start_date;
    v_week_idx := 1;

    while v_cur_start <= v_row.cycle_end_date and v_week_idx <= 6
    loop
      if v_week_idx = 6 then
        v_cur_end := v_row.cycle_end_date;
      else
        v_cur_end := least((v_cur_start + 6)::date, v_row.cycle_end_date);
      end if;

      v_label := 'Tháng ' || v_mm || '/' || v_yyyy || ' · Tuần ' || v_week_idx::text
        || ' (' || pg_catalog.to_char(v_cur_start, 'DD/MM') || '–' || pg_catalog.to_char(v_cur_end, 'DD/MM') || ')';

      insert into public.project_pay_subperiods (
        project_pay_period_id,
        week_index,
        label,
        start_date,
        end_date,
        status,
        created_by_app_user_id,
        created_at,
        updated_at
      )
      values (
        v_row.project_pay_period_id,
        v_week_idx,
        v_label,
        v_cur_start,
        v_cur_end,
        'OPEN',
        p_app_user_id,
        v_now,
        v_now
      );

      v_cur_start := (v_cur_end + 1)::date;
      v_week_idx := (v_week_idx + 1)::smallint;
    end loop;
  end if;

  return pg_catalog.jsonb_build_object(
    'period', public.workday_payroll__internal_pay_period_json(v_row)
  );
end;
$function$;

revoke all on function public.workday_payroll_upsert_project_pay_period_v1(
  text, uuid, text, text, text, date, date, text, boolean, uuid
) from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_upsert_project_pay_period_v1(
  text, uuid, text, text, text, date, date, text, boolean, uuid
) to service_role;

-- 3. public.workday_payroll_upsert_project_pay_subperiods_v1
create or replace function public.workday_payroll_upsert_project_pay_subperiods_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_project_pay_period_id uuid,
  p_subperiods jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_period public.project_pay_periods%rowtype;
  v_elem jsonb;
  v_week_idx smallint;
  v_label text;
  v_start date;
  v_end date;
  v_status text;
  v_existing_id uuid;
  v_seen_weeks smallint[] := array[]::smallint[];
begin
  if p_project_pay_period_id is null
     or p_subperiods is null
     or pg_catalog.jsonb_typeof(p_subperiods) <> 'array'
     or pg_catalog.jsonb_array_length(p_subperiods) not between 1 and 6 then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  select pp.*
    into v_period
    from public.project_pay_periods pp
   where pp.project_pay_period_id = p_project_pay_period_id
   for update;

  if not found then
    perform public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
    raise exception 'PROJECT_PAY_PERIOD_NOT_FOUND' using errcode = '22023';
  end if;

  perform public.workday_payroll__internal_assert_project_manager_or_accountant(
    p_auth_subject, p_app_user_id, v_period.project_id
  );

  if v_period.status = 'CLOSED' then
    raise exception 'WORKDAY_PERIOD_CLOSED' using errcode = '22023';
  end if;

  if exists (
    select 1
      from public.project_pay_subperiods sp
     where sp.project_pay_period_id = v_period.project_pay_period_id
       and sp.status = 'CLOSED'
  ) then
    raise exception 'WORKDAY_SUBPERIOD_CLOSED_LOCKED' using errcode = '22023';
  end if;

  -- Snapshot existing subperiod_ids by week_index before replacing so week updates stay smooth
  -- while every inserted row still passes the strict DB bounds & zero-overlap trigger.
  delete from public.project_pay_subperiods
   where project_pay_period_id = v_period.project_pay_period_id;

  for v_elem in select value from pg_catalog.jsonb_array_elements(p_subperiods)
  loop
    if pg_catalog.jsonb_typeof(v_elem) <> 'object' then
      raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
    end if;

    v_week_idx := (v_elem->>'week_index')::smallint;
    v_label := nullif(pg_catalog.btrim(coalesce(v_elem->>'label', '')), '');
    v_start := nullif(pg_catalog.btrim(coalesce(v_elem->>'start_date', '')), '')::date;
    v_end := nullif(pg_catalog.btrim(coalesce(v_elem->>'end_date', '')), '')::date;
    v_status := coalesce(nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(v_elem->>'status', ''))), ''), 'OPEN');
    v_existing_id := nullif(pg_catalog.btrim(coalesce(v_elem->>'subperiod_id', '')), '')::uuid;

    if v_week_idx is null or v_week_idx not between 1 and 6
       or v_week_idx = any(v_seen_weeks)
       or v_label is null or pg_catalog.length(v_label) not between 2 and 160
       or v_start is null or v_end is null or v_end < v_start
       or v_status not in ('OPEN', 'CLOSED') then
      raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
    end if;

    v_seen_weeks := pg_catalog.array_append(v_seen_weeks, v_week_idx);

    insert into public.project_pay_subperiods (
      subperiod_id,
      project_pay_period_id,
      week_index,
      label,
      start_date,
      end_date,
      status,
      created_by_app_user_id,
      created_at,
      updated_at
    )
    values (
      coalesce(v_existing_id, gen_random_uuid()),
      v_period.project_pay_period_id,
      v_week_idx,
      v_label,
      v_start,
      v_end,
      v_status,
      p_app_user_id,
      v_now,
      v_now
    );
  end loop;

  update public.project_pay_periods
     set updated_by_app_user_id = p_app_user_id,
         updated_at = v_now
   where project_pay_period_id = v_period.project_pay_period_id
  returning * into v_period;

  return pg_catalog.jsonb_build_object(
    'period', public.workday_payroll__internal_pay_period_json(v_period)
  );
end;
$function$;

revoke all on function public.workday_payroll_upsert_project_pay_subperiods_v1(text, uuid, uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_upsert_project_pay_subperiods_v1(text, uuid, uuid, jsonb)
  to service_role;

-- 4. public.workday_payroll_list_bcc_profiles_v1
create or replace function public.workday_payroll_list_bcc_profiles_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_project_id text default null,
  p_labor_track text default null,
  p_include_inactive boolean default false
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_scope jsonb;
  v_can_all boolean := false;
  v_allowed text[] := array[]::text[];
  v_proj text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_track text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_labor_track, ''))), '');
  v_rows jsonb := '[]'::jsonb;
begin
  v_scope := public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
  v_can_all := coalesce((v_scope->>'can_read_all_projects')::boolean, false);
  v_allowed := coalesce(
    array(select pg_catalog.jsonb_array_elements_text(v_scope->'allowed_project_ids')),
    array[]::text[]
  );

  if not v_can_all and v_proj is not null and not (v_proj = any(v_allowed)) then
    raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
  end if;

  if v_track is not null and v_track not in ('TEMPORARY', 'PERMANENT', 'ALL') then
    raise exception 'WORKDAY_INVALID_QUERY' using errcode = '22023';
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(
      public.workday_payroll__internal_bcc_profile_json(bp)
      order by bp.project_id asc, bp.is_default desc, bp.updated_at desc, bp.profile_id asc
    ),
    '[]'::jsonb
  )
    into v_rows
    from public.project_bcc_import_profiles bp
   where (v_can_all or bp.project_id = any(v_allowed))
     and (v_proj is null or bp.project_id = v_proj)
     and (v_track is null or bp.labor_track = v_track or bp.labor_track = 'ALL')
     and (coalesce(p_include_inactive, false) or bp.active = true);

  return pg_catalog.jsonb_build_object('profiles', v_rows);
end;
$function$;

revoke all on function public.workday_payroll_list_bcc_profiles_v1(text, uuid, text, text, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_list_bcc_profiles_v1(text, uuid, text, text, boolean)
  to service_role;

-- 5. public.workday_payroll_upsert_bcc_profile_v1
create or replace function public.workday_payroll_upsert_bcc_profile_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_profile_id uuid default null,
  p_project_id text default null,
  p_labor_track text default 'TEMPORARY',
  p_profile_name text default null,
  p_archetype text default null,
  p_config_json jsonb default '{}'::jsonb,
  p_is_default boolean default true,
  p_active boolean default true
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_proj text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_track text := coalesce(nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_labor_track, ''))), ''), 'TEMPORARY');
  v_name text := nullif(pg_catalog.btrim(coalesce(p_profile_name, '')), '');
  v_arch text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_archetype, ''))), '');
  v_cfg jsonb := coalesce(p_config_json, '{}'::jsonb);
  v_is_default boolean := coalesce(p_is_default, true);
  v_active boolean := coalesce(p_active, true);
  v_existing public.project_bcc_import_profiles%rowtype;
  v_row public.project_bcc_import_profiles%rowtype;
begin
  if p_profile_id is not null then
    select bp.*
      into v_existing
      from public.project_bcc_import_profiles bp
     where bp.profile_id = p_profile_id
     for update;

    if not found then
      perform public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
      raise exception 'WORKDAY_BCC_PROFILE_NOT_FOUND' using errcode = '22023';
    end if;

    v_proj := coalesce(v_proj, v_existing.project_id);
    if v_proj <> v_existing.project_id then
      raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
    end if;
    v_track := coalesce(nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_labor_track, ''))), ''), v_existing.labor_track);
    v_name := coalesce(v_name, v_existing.profile_name);
    v_arch := coalesce(v_arch, v_existing.archetype);
  end if;

  if v_proj is null
     or v_track not in ('TEMPORARY', 'PERMANENT', 'ALL')
     or v_name is null or pg_catalog.length(v_name) not between 2 and 160
     or v_arch is null or v_arch not in ('MULTI_ROW_SHIFT_MATRIX', 'DAILY_PUNCH_LOG', 'DAILY_TRIPLE_COL_MATRIX', 'FLAT_SUMMARY_ROW')
     or pg_catalog.jsonb_typeof(v_cfg) <> 'object' then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  perform public.workday_payroll__internal_assert_project_manager_or_accountant(
    p_auth_subject, p_app_user_id, v_proj
  );

  if not exists (select 1 from public.direct_entry_projects prj where prj.project_id = v_proj) then
    raise exception 'WORKDAY_PROJECT_NOT_FOUND' using errcode = '22023';
  end if;

  if v_is_default and v_active then
    update public.project_bcc_import_profiles
       set is_default = false,
           updated_by_app_user_id = p_app_user_id,
           updated_at = v_now
     where project_id = v_proj
       and labor_track = v_track
       and is_default = true
       and active = true
       and (p_profile_id is null or profile_id <> p_profile_id);
  end if;

  if p_profile_id is not null then
    update public.project_bcc_import_profiles
       set labor_track = v_track,
           profile_name = v_name,
           archetype = v_arch,
           config_json = v_cfg,
           is_default = v_is_default,
           active = v_active,
           updated_by_app_user_id = p_app_user_id,
           updated_at = v_now
     where profile_id = p_profile_id
    returning * into v_row;
  else
    insert into public.project_bcc_import_profiles (
      project_id,
      labor_track,
      profile_name,
      archetype,
      config_json,
      is_default,
      active,
      created_by_app_user_id,
      updated_by_app_user_id,
      created_at,
      updated_at
    )
    values (
      v_proj,
      v_track,
      v_name,
      v_arch,
      v_cfg,
      v_is_default,
      v_active,
      p_app_user_id,
      p_app_user_id,
      v_now,
      v_now
    )
    returning * into v_row;
  end if;

  return pg_catalog.jsonb_build_object(
    'profile', public.workday_payroll__internal_bcc_profile_json(v_row)
  );
end;
$function$;

revoke all on function public.workday_payroll_upsert_bcc_profile_v1(
  text, uuid, uuid, text, text, text, text, jsonb, boolean, boolean
) from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_upsert_bcc_profile_v1(
  text, uuid, uuid, text, text, text, text, jsonb, boolean, boolean
) to service_role;

-- =============================================================================
-- SECTION 8: 3-Layer Recruiter & Vendor Alias RPCs (Resolve + Upsert v2 + List v1)
-- =============================================================================

-- Update workday_payroll_list_recruiter_aliases_v1 (exact 3-arg signature)
create or replace function public.workday_payroll_list_recruiter_aliases_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_include_inactive boolean default false
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_rows jsonb := '[]'::jsonb;
begin
  perform public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'alias_id', a.alias_id,
        'raw_alias', a.raw_alias,
        'normalized_alias', a.normalized_alias,
        'app_user_id', a.app_user_id,
        'recruiter_id', coalesce(a.target_recruiter_id::text, a.recruiter_id),
        'target_recruiter_id', a.target_recruiter_id,
        'target_vendor_id', coalesce(a.target_vendor_id, rpm.vendor_id),
        'pool_code', a.pool_code,
        'alias_source', a.alias_source,
        'provider_type', case
          when a.pool_code = 'SYSTEM_POOL' and a.target_recruiter_id is null then 'system_pool'
          when coalesce(a.target_vendor_id, rpm.vendor_id) is not null or rpm.provider_type = 'vendor' then 'vendor'
          else 'hrp'
        end,
        'recruiter_display_name', rec.display_name,
        'vendor_display_name', ven.display_name,
        'personnel_code', rec.personnel_code,
        'display_name', coalesce(
          ven.display_name,
          rec.display_name,
          us.display_name,
          u.display_name,
          case when a.pool_code = 'SYSTEM_POOL' then 'He thong (SYSTEM_POOL)' else null end
        ),
        'active', a.active,
        'created_at', public.project_hub__internal_iso_utc(a.created_at),
        'updated_at', public.project_hub__internal_iso_utc(a.updated_at)
      )
      order by a.normalized_alias asc, a.alias_id asc
    ),
    '[]'::jsonb
  )
    into v_rows
    from public.payroll_recruiter_aliases a
    left join public.recruiters rec on rec.recruiter_id = a.target_recruiter_id
    left join lateral (
      select m.provider_type, m.vendor_id
        from public.recruiter_provider_memberships m
       where m.recruiter_id = a.target_recruiter_id
         and m.is_current = true
       order by m.valid_from desc, m.membership_id desc
       limit 1
    ) rpm on true
    left join public.vendors ven on ven.vendor_id = coalesce(a.target_vendor_id, rpm.vendor_id)
    left join public.direct_entry_app_users u on u.app_user_id = a.app_user_id
    left join lateral public.approval__internal_user_summary(u.app_user_id) us on true
   where coalesce(p_include_inactive, false) or a.active = true;

  return pg_catalog.jsonb_build_object('aliases', v_rows);
end;
$function$;

revoke all on function public.workday_payroll_list_recruiter_aliases_v1(text, uuid, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_list_recruiter_aliases_v1(text, uuid, boolean)
  to service_role;

-- 6. public.workday_payroll_resolve_recruiter_aliases_v1
create or replace function public.workday_payroll_resolve_recruiter_aliases_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_raw_aliases text[],
  p_project_id text default null,
  p_include_directory boolean default false
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_scope jsonb;
  v_can_all boolean := false;
  v_allowed text[] := array[]::text[];
  v_proj text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_raw text;
  v_norm text;
  v_core text;
  v_core_first text;
  v_seen text[] := array[]::text[];
  v_alias record;
  v_suggestions jsonb;
  v_results jsonb := '[]'::jsonb;
  v_mapped_cnt integer := 0;
  v_unmapped_cnt integer := 0;
  v_directory jsonb := '[]'::jsonb;
begin
  v_scope := public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
  v_can_all := coalesce((v_scope->>'can_read_all_projects')::boolean, false);
  v_allowed := coalesce(
    array(select pg_catalog.jsonb_array_elements_text(v_scope->'allowed_project_ids')),
    array[]::text[]
  );

  if not v_can_all and v_proj is not null and not (v_proj = any(v_allowed)) then
    raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
  end if;

  if p_raw_aliases is not null then
    foreach v_raw in array p_raw_aliases
    loop
      v_raw := nullif(pg_catalog.btrim(coalesce(v_raw, '')), '');
      if v_raw is null then
        continue;
      end if;

      v_norm := public.workday_payroll__internal_normalize_key(v_raw);
      if v_norm = '' or v_norm = any(v_seen) then
        continue;
      end if;
      v_seen := pg_catalog.array_append(v_seen, v_norm);

      select a.alias_id,
             a.raw_alias,
             a.normalized_alias,
             a.target_recruiter_id,
             coalesce(a.target_vendor_id, rpm.vendor_id) as target_vendor_id,
             a.app_user_id,
             a.pool_code,
             a.alias_source,
             rec.display_name as recruiter_display_name,
             rec.personnel_code,
             ven.display_name as vendor_display_name,
             coalesce(ven.display_name, rec.display_name, us.display_name, u.display_name,
               case when a.pool_code = 'SYSTEM_POOL' then 'He thong (SYSTEM_POOL)' else null end
             ) as display_name,
             case
               when a.pool_code = 'SYSTEM_POOL' and a.target_recruiter_id is null then 'system_pool'
               when coalesce(a.target_vendor_id, rpm.vendor_id) is not null or rpm.provider_type = 'vendor' then 'vendor'
               else 'hrp'
             end as provider_type
        into v_alias
        from public.payroll_recruiter_aliases a
        left join public.recruiters rec on rec.recruiter_id = a.target_recruiter_id
        left join lateral (
          select m.provider_type, m.vendor_id
            from public.recruiter_provider_memberships m
           where m.recruiter_id = a.target_recruiter_id
             and m.is_current = true
           order by m.valid_from desc, m.membership_id desc
           limit 1
        ) rpm on true
        left join public.vendors ven on ven.vendor_id = coalesce(a.target_vendor_id, rpm.vendor_id)
        left join public.direct_entry_app_users u on u.app_user_id = a.app_user_id
        left join lateral public.approval__internal_user_summary(u.app_user_id) us on true
       where a.normalized_alias = v_norm
         and a.active = true
       limit 1;

      if found then
        v_mapped_cnt := v_mapped_cnt + 1;
        v_results := v_results || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'raw_alias', v_raw,
            'normalized_alias', v_norm,
            'status', 'MAPPED',
            'alias_id', v_alias.alias_id,
            'target_recruiter_id', v_alias.target_recruiter_id,
            'target_vendor_id', v_alias.target_vendor_id,
            'app_user_id', v_alias.app_user_id,
            'pool_code', v_alias.pool_code,
            'alias_source', v_alias.alias_source,
            'display_name', v_alias.display_name,
            'provider_type', v_alias.provider_type,
            'personnel_code', v_alias.personnel_code,
            'vendor_display_name', v_alias.vendor_display_name,
            'suggestions', '[]'::jsonb
          )
        );
      else
        -- Compute deterministic Top-3 suggestions from recruiters, recruiter_aliases, vendors & project history
        v_core := pg_catalog.btrim(
          pg_catalog.regexp_replace(
            v_norm,
            '\y(hr[0-9]*|td[0-9]*|ctv|vendor|nhom|team)\y',
            '',
            'g'
          )
        );
        v_core := pg_catalog.regexp_replace(v_core, '\s+', ' ', 'g');
        if v_core = '' then
          v_core := v_norm;
        end if;
        v_core_first := pg_catalog.split_part(v_core, ' ', 1);

        with proj_hist as (
          select e.recruiter_id,
                 pg_catalog.count(*)::integer as entry_count
            from public.direct_entries e
           where v_proj is not null
             and e.project_id = v_proj
             and e.deleted_at is null
             and e.voided_at is null
           group by e.recruiter_id
        ),
        rec_pool as (
          select r.recruiter_id,
                 r.display_name,
                 r.personnel_code,
                 r.active,
                 coalesce(rpm.provider_type, 'hrp') as provider_type,
                 rpm.vendor_id,
                 ven.display_name as vendor_display_name,
                 lnk.app_user_id,
                 coalesce(ph.entry_count, 0) as project_entry_count,
                 public.workday_payroll__internal_normalize_key(r.display_name) as norm_name,
                 public.workday_payroll__internal_normalize_key(coalesce(ven.display_name, '')) as norm_vendor,
                 public.workday_payroll__internal_normalize_key(coalesce(r.personnel_code, '')) as norm_code,
                 (
                   select exists (
                     select 1
                       from public.recruiter_aliases ra0
                      where ra0.recruiter_id = r.recruiter_id
                        and public.workday_payroll__internal_normalize_key(ra0.reporting_key) in (v_norm, v_core)
                   )
                 ) as alias_key_exact
            from public.recruiters r
            left join lateral (
              select m.provider_type, m.vendor_id
                from public.recruiter_provider_memberships m
               where m.recruiter_id = r.recruiter_id
                 and m.is_current = true
               order by m.valid_from desc, m.membership_id desc
               limit 1
            ) rpm on true
            left join public.vendors ven on ven.vendor_id = rpm.vendor_id
            left join lateral (
              select l.app_user_id
                from public.direct_entry_app_user_recruiter_links l
               where l.recruiter_id = r.recruiter_id
                 and l.verified = true
                 and l.is_current = true
               order by l.valid_from desc, l.link_id desc
               limit 1
            ) lnk on true
            left join proj_hist ph on ph.recruiter_id = r.recruiter_id
        ),
        scored as (
          select rp.*,
                 (
                   (case when rp.alias_key_exact then 100 else 0 end)
                   + (case when rp.norm_name = v_norm or rp.norm_vendor = v_norm then 95 else 0 end)
                   + (case when rp.norm_code <> '' and rp.norm_code in (v_norm, v_core) then 90 else 0 end)
                   + (case
                        when v_core <> '' and (
                          rp.norm_name = v_core
                          or rp.norm_vendor = v_core
                          or pg_catalog.regexp_replace(rp.norm_name, '^.* ', '') = v_core
                          or (v_core_first <> '' and pg_catalog.regexp_replace(rp.norm_name, '^.* ', '') = v_core_first)
                        ) then 60
                        else 0
                      end)
                   + (case
                        when v_core <> '' and (
                          pg_catalog.strpos(' ' || rp.norm_name || ' ', ' ' || v_core || ' ') > 0
                          or (rp.norm_vendor <> '' and pg_catalog.strpos(' ' || rp.norm_vendor || ' ', ' ' || v_core || ' ') > 0)
                          or (v_core_first <> '' and pg_catalog.length(v_core_first) >= 2 and (
                            pg_catalog.strpos(' ' || rp.norm_name || ' ', ' ' || v_core_first || ' ') > 0
                            or (rp.norm_vendor <> '' and pg_catalog.strpos(' ' || rp.norm_vendor || ' ', ' ' || v_core_first || ' ') > 0)
                          ))
                        ) then 40
                        else 0
                      end)
                   + (case
                        when rp.project_entry_count > 0 then 25 + least(rp.project_entry_count, 20)
                        else 0
                      end)
                 ) as text_and_hist_score,
                 (case when rp.active then 10 else 0 end) as active_bonus
            from rec_pool rp
        ),
        top3 as (
          select s.*,
                 (s.text_and_hist_score + s.active_bonus) as match_score
            from scored s
           where s.text_and_hist_score > 0
           order by (s.text_and_hist_score + s.active_bonus) desc,
                    s.project_entry_count desc,
                    s.display_name asc
           limit 3
        )
        select coalesce(
          pg_catalog.jsonb_agg(
            pg_catalog.jsonb_build_object(
              'recruiter_id', t.recruiter_id,
              'display_name', coalesce(t.vendor_display_name, t.display_name),
              'recruiter_display_name', t.display_name,
              'personnel_code', t.personnel_code,
              'provider_type', t.provider_type,
              'vendor_id', t.vendor_id,
              'vendor_display_name', t.vendor_display_name,
              'app_user_id', t.app_user_id,
              'project_entry_count', t.project_entry_count,
              'match_score', t.match_score,
              'active', t.active
            )
            order by t.match_score desc, t.project_entry_count desc, t.display_name asc
          ),
          '[]'::jsonb
        )
          into v_suggestions
          from top3 t;

        if v_norm in ('hr', 'mkt', 'ctv', 'vendor') then
          v_mapped_cnt := v_mapped_cnt + 1;
          v_results := v_results || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object(
              'raw_alias', v_raw,
              'normalized_alias', v_norm,
              'status', 'SYSTEM_POOL_DEFAULT',
              'alias_id', null,
              'target_recruiter_id', null,
              'target_vendor_id', null,
              'app_user_id', null,
              'pool_code', 'SYSTEM_POOL',
              'alias_source', null,
              'display_name', 'He thong (SYSTEM_POOL)',
              'provider_type', 'system_pool',
              'personnel_code', null,
              'vendor_display_name', null,
              'suggestions', v_suggestions
            )
          );
        else
          v_unmapped_cnt := v_unmapped_cnt + 1;
          v_results := v_results || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object(
              'raw_alias', v_raw,
              'normalized_alias', v_norm,
              'status', 'UNMAPPED',
              'alias_id', null,
              'target_recruiter_id', null,
              'target_vendor_id', null,
              'app_user_id', null,
              'pool_code', null,
              'alias_source', null,
              'display_name', null,
              'provider_type', null,
              'personnel_code', null,
              'vendor_display_name', null,
              'suggestions', v_suggestions
            )
          );
        end if;
      end if;
    end loop;
  end if;

  if coalesce(p_include_directory, false) then
    select coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'recruiter_id', r.recruiter_id,
          'display_name', coalesce(ven.display_name, r.display_name),
          'recruiter_display_name', r.display_name,
          'personnel_code', r.personnel_code,
          'provider_type', coalesce(rpm.provider_type, 'hrp'),
          'vendor_id', rpm.vendor_id,
          'vendor_display_name', ven.display_name,
          'app_user_id', lnk.app_user_id,
          'active', r.active
        )
        order by coalesce(rpm.provider_type, 'hrp') asc, pg_catalog.lower(coalesce(ven.display_name, r.display_name)) asc
      ),
      '[]'::jsonb
    )
      into v_directory
      from public.recruiters r
      left join lateral (
        select m.provider_type, m.vendor_id
          from public.recruiter_provider_memberships m
         where m.recruiter_id = r.recruiter_id
           and m.is_current = true
         order by m.valid_from desc, m.membership_id desc
         limit 1
      ) rpm on true
      left join public.vendors ven on ven.vendor_id = rpm.vendor_id
      left join lateral (
        select l.app_user_id
          from public.direct_entry_app_user_recruiter_links l
         where l.recruiter_id = r.recruiter_id
           and l.verified = true
           and l.is_current = true
         order by l.valid_from desc, l.link_id desc
         limit 1
      ) lnk on true
     where r.active = true;
  end if;

  return pg_catalog.jsonb_build_object(
    'results', v_results,
    'mapped_count', v_mapped_cnt,
    'unmapped_count', v_unmapped_cnt,
    'recruiter_options', v_directory
  );
end;
$function$;

revoke all on function public.workday_payroll_resolve_recruiter_aliases_v1(text, uuid, text[], text, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_resolve_recruiter_aliases_v1(text, uuid, text[], text, boolean)
  to service_role;

-- 7. public.workday_payroll_upsert_recruiter_alias_v2
create or replace function public.workday_payroll_upsert_recruiter_alias_v2(
  p_auth_subject text,
  p_app_user_id uuid,
  p_alias_id uuid default null,
  p_raw_alias text default null,
  p_normalized_alias text default null,
  p_target_recruiter_id uuid default null,
  p_target_app_user_id uuid default null,
  p_target_vendor_id text default null,
  p_pool_code text default null,
  p_alias_source text default 'MANUAL',
  p_active boolean default true
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_scope jsonb;
  v_raw text := nullif(pg_catalog.btrim(coalesce(p_raw_alias, '')), '');
  v_norm text := nullif(
    public.workday_payroll__internal_normalize_key(coalesce(nullif(pg_catalog.btrim(coalesce(p_normalized_alias, '')), ''), v_raw)),
    ''
  );
  v_rec_id uuid := p_target_recruiter_id;
  v_app_uid uuid := p_target_app_user_id;
  v_vendor_id text := nullif(pg_catalog.btrim(coalesce(p_target_vendor_id, '')), '');
  v_pool text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_pool_code, ''))), '');
  v_source text := coalesce(nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_alias_source, ''))), ''), 'MANUAL');
  v_rec_name text := null;
  v_rec_code text := null;
  v_vendor_name text := null;
  v_provider_type text := 'hrp';
  v_display text := null;
  v_row public.payroll_recruiter_aliases%rowtype;
begin
  v_scope := public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
  if not coalesce((v_scope->>'can_manage_payroll')::boolean, false)
     and not coalesce((v_scope->>'can_manage_scoped_payroll')::boolean, false) then
    raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
  end if;

  if v_raw is null or v_norm is null
     or v_source not in ('SEED_EXACT', 'MANUAL', 'IMPORT_QUICK_MAP')
     or (v_pool is not null and v_pool <> 'SYSTEM_POOL') then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  -- Resolve target_recruiter_id from vendor_id if only vendor_id was passed
  if v_rec_id is null and v_vendor_id is not null then
    select v.display_name
      into v_vendor_name
      from public.vendors v
     where v.vendor_id = v_vendor_id;

    if not found then
      raise exception 'WORKDAY_VENDOR_NOT_FOUND' using errcode = '22023';
    end if;

    select m.recruiter_id
      into v_rec_id
      from public.recruiter_provider_memberships m
     where m.vendor_id = v_vendor_id
       and m.provider_type = 'vendor'
       and m.is_current = true
     order by m.valid_from desc, m.membership_id desc
     limit 1;
  end if;

  -- Resolve target_recruiter_id from app_user_id if only app_user_id was passed
  if v_rec_id is null and v_app_uid is not null then
    select coalesce(s.display_name, u.display_name)
      into v_display
      from public.direct_entry_app_users u
      left join lateral public.approval__internal_user_summary(u.app_user_id) s on true
     where u.app_user_id = v_app_uid;

    if not found then
      raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
    end if;

    select l.recruiter_id
      into v_rec_id
      from public.direct_entry_app_user_recruiter_links l
     where l.app_user_id = v_app_uid
       and l.verified = true
       and l.is_current = true
     order by l.valid_from desc, l.link_id desc
     limit 1;
  end if;

  if v_rec_id is not null then
    select r.display_name, r.personnel_code
      into v_rec_name, v_rec_code
      from public.recruiters r
     where r.recruiter_id = v_rec_id;

    if not found then
      raise exception 'WORKDAY_RECRUITER_NOT_FOUND' using errcode = '22023';
    end if;

    if v_app_uid is null then
      select l.app_user_id
        into v_app_uid
        from public.direct_entry_app_user_recruiter_links l
       where l.recruiter_id = v_rec_id
         and l.verified = true
         and l.is_current = true
       order by l.valid_from desc, l.link_id desc
       limit 1;
    end if;

    if v_vendor_id is null then
      select m.vendor_id, m.provider_type
        into v_vendor_id, v_provider_type
        from public.recruiter_provider_memberships m
       where m.recruiter_id = v_rec_id
         and m.is_current = true
       order by m.valid_from desc, m.membership_id desc
       limit 1;
      v_provider_type := coalesce(v_provider_type, 'hrp');
    else
      if not exists (select 1 from public.vendors v where v.vendor_id = v_vendor_id) then
        raise exception 'WORKDAY_VENDOR_NOT_FOUND' using errcode = '22023';
      end if;
      v_provider_type := 'vendor';
    end if;

    if v_vendor_id is not null then
      select v.display_name
        into v_vendor_name
        from public.vendors v
       where v.vendor_id = v_vendor_id;
    end if;

    v_display := coalesce(v_vendor_name, v_rec_name, v_display);
  elsif v_pool = 'SYSTEM_POOL' then
    v_provider_type := 'system_pool';
    v_display := 'He thong (SYSTEM_POOL)';
  elsif v_app_uid is null then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  if p_alias_id is not null then
    update public.payroll_recruiter_aliases
       set raw_alias = v_raw,
           normalized_alias = v_norm,
           app_user_id = v_app_uid,
           recruiter_id = case when v_rec_id is not null then v_rec_id::text else null end,
           target_recruiter_id = v_rec_id,
           target_vendor_id = v_vendor_id,
           pool_code = v_pool,
           alias_source = v_source,
           active = coalesce(p_active, true),
           updated_at = v_now
     where alias_id = p_alias_id
    returning * into v_row;

    if not found then
      raise exception 'WORKDAY_ALIAS_NOT_FOUND' using errcode = '22023';
    end if;
  else
    insert into public.payroll_recruiter_aliases (
      raw_alias,
      normalized_alias,
      app_user_id,
      recruiter_id,
      target_recruiter_id,
      target_vendor_id,
      pool_code,
      alias_source,
      active,
      created_by_app_user_id,
      created_at,
      updated_at
    )
    values (
      v_raw,
      v_norm,
      v_app_uid,
      case when v_rec_id is not null then v_rec_id::text else null end,
      v_rec_id,
      v_vendor_id,
      v_pool,
      v_source,
      coalesce(p_active, true),
      p_app_user_id,
      v_now,
      v_now
    )
    on conflict (normalized_alias) do update
       set raw_alias = excluded.raw_alias,
           app_user_id = excluded.app_user_id,
           recruiter_id = excluded.recruiter_id,
           target_recruiter_id = excluded.target_recruiter_id,
           target_vendor_id = excluded.target_vendor_id,
           pool_code = excluded.pool_code,
           alias_source = excluded.alias_source,
           active = excluded.active,
           updated_at = v_now
    returning * into v_row;
  end if;

  return pg_catalog.jsonb_build_object(
    'alias', pg_catalog.jsonb_build_object(
      'alias_id', v_row.alias_id,
      'raw_alias', v_row.raw_alias,
      'normalized_alias', v_row.normalized_alias,
      'app_user_id', v_row.app_user_id,
      'recruiter_id', coalesce(v_row.target_recruiter_id::text, v_row.recruiter_id),
      'target_recruiter_id', v_row.target_recruiter_id,
      'target_vendor_id', v_row.target_vendor_id,
      'pool_code', v_row.pool_code,
      'alias_source', v_row.alias_source,
      'provider_type', v_provider_type,
      'recruiter_display_name', v_rec_name,
      'vendor_display_name', v_vendor_name,
      'personnel_code', v_rec_code,
      'display_name', v_display,
      'active', v_row.active,
      'created_at', public.project_hub__internal_iso_utc(v_row.created_at),
      'updated_at', public.project_hub__internal_iso_utc(v_row.updated_at)
    )
  );
end;
$function$;

revoke all on function public.workday_payroll_upsert_recruiter_alias_v2(
  text, uuid, uuid, text, text, uuid, uuid, text, text, text, boolean
) from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_upsert_recruiter_alias_v2(
  text, uuid, uuid, text, text, uuid, uuid, text, text, text, boolean
) to service_role;

-- =============================================================================
-- SECTION 9: Universal BCC Batch Creation v2 & Updated Matching/Row RPCs
-- =============================================================================

-- 8. public.workday_payroll_create_bcc_batch_v2
create or replace function public.workday_payroll_create_bcc_batch_v2(
  p_auth_subject text,
  p_app_user_id uuid,
  p_period_id uuid default null,
  p_project_pay_period_id uuid default null,
  p_scope_project_id text default null,
  p_bcc_profile_id uuid default null,
  p_file_name text default null,
  p_file_sha256 text default null,
  p_r2_object_key text default null,
  p_file_size_bytes bigint default null,
  p_source_file_ext text default null,
  p_invoice_split_label text default null,
  p_schema_version text default 'bcc_universal_v2',
  p_summary_json jsonb default '{}'::jsonb,
  p_rows jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_period_id uuid := p_period_id;
  v_scope_project_id text := nullif(pg_catalog.btrim(coalesce(p_scope_project_id, p_summary_json->>'scope_project_id', '')), '');
  v_source_ext text := nullif(pg_catalog.lower(pg_catalog.btrim(coalesce(p_source_file_ext, ''))), '');
  v_invoice_split text := nullif(pg_catalog.btrim(coalesce(p_invoice_split_label, '')), '');
  v_schema text := coalesce(nullif(pg_catalog.btrim(coalesce(p_schema_version, '')), ''), 'bcc_universal_v2');
  v_pay_period public.project_pay_periods%rowtype;
  v_period public.workday_recon_periods%rowtype;
  v_profile public.project_bcc_import_profiles%rowtype;
  v_next_rev integer := 1;
  v_batch public.payroll_import_batches%rowtype;
  v_rows jsonb := coalesce(p_rows, '[]'::jsonb);
  v_row jsonb;
  v_row_id uuid;
  v_comp_norm text;
  v_rec_norm text;
  v_explicit_proj_id text;
  v_alias_proj_id text;
  v_other_proj_id text;
  v_proj_id text;
  v_emp_code_raw text;
  v_factory_code_raw text;
  v_cccd_hash text;
  v_name_raw text;
  v_name_norm text;
  v_join_date date;
  v_leave_date date;
  v_resolved_entry_id uuid;
  v_resolved_worker_id uuid;
  v_resolved_recruiter_id uuid;
  v_resolved_recruiter_user_id uuid;
  v_bcc_recruiter_id uuid;
  v_bcc_user_id uuid;
  v_pool_code text;
  v_recruiter_mismatch boolean;
  v_matched_via_borrowed boolean;
  v_match_tier text;
  v_match_score numeric(5, 2);
  v_match_candidates jsonb;
  v_cand_count integer;
  v_cand_worker_id uuid;
  v_cand_entry_id uuid;
  v_cand_recruiter_id uuid;
  v_cand_borrowed boolean;
  v_reg_day numeric(10, 2);
  v_reg_night numeric(10, 2);
  v_ot_day numeric(10, 2);
  v_ot_night_150 numeric(10, 2);
  v_ot_night_200 numeric(10, 2);
  v_sun_day numeric(10, 2);
  v_sun_night numeric(10, 2);
  v_hol_day numeric(10, 2);
  v_hol_night numeric(10, 2);
  v_night_allow numeric(10, 2);
  v_paid_leave numeric(10, 2);
  v_unpaid_leave numeric(10, 2);
  v_absent numeric(10, 2);
  v_late_min integer;
  v_early_min integer;
  v_meal_cnt numeric(8, 2);
  v_total_hours numeric(10, 2);
  v_daily_breakdown jsonb;
  v_metric jsonb;
  v_bmonth text;
  v_prev_month text;
  v_m_code text;
  v_m_val numeric;
  v_m_unit text;
  v_m_col text;
  v_summary jsonb;
begin
  if p_project_pay_period_id is not null then
    select pp.*
      into v_pay_period
      from public.project_pay_periods pp
     where pp.project_pay_period_id = p_project_pay_period_id;

    if not found then
      perform public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
      raise exception 'PROJECT_PAY_PERIOD_NOT_FOUND' using errcode = '22023';
    end if;

    if v_period_id is not null and v_period_id <> v_pay_period.period_id then
      raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
    end if;
    v_period_id := v_pay_period.period_id;

    if v_scope_project_id is not null and v_scope_project_id <> v_pay_period.project_id then
      raise exception 'WORKDAY_CROSS_PROJECT_ROW_FORBIDDEN' using errcode = '42501';
    end if;
    v_scope_project_id := v_pay_period.project_id;

    if v_pay_period.status = 'CLOSED' then
      raise exception 'WORKDAY_PERIOD_CLOSED' using errcode = '22023';
    end if;
  end if;

  perform public.workday_payroll__internal_assert_project_manager_or_accountant(
    p_auth_subject, p_app_user_id, v_scope_project_id
  );

  if v_period_id is null
     or pg_catalog.jsonb_typeof(v_rows) <> 'array'
     or v_schema not in ('schema_v1', 'bcc_universal_v2')
     or (v_source_ext is not null and v_source_ext not in ('xlsx', 'xls', 'csv'))
     or (v_invoice_split is not null and pg_catalog.length(v_invoice_split) > 120)
     or coalesce(p_file_size_bytes, 0) not between 1 and 52428800
     or pg_catalog.btrim(coalesce(p_file_name, '')) = ''
     or pg_catalog.length(pg_catalog.btrim(coalesce(p_file_name, ''))) > 255
     or pg_catalog.btrim(coalesce(p_r2_object_key, '')) = ''
     or pg_catalog.length(pg_catalog.btrim(coalesce(p_r2_object_key, ''))) not between 3 and 512
     or coalesce(p_file_sha256, '') !~ '^[0-9a-f]{64}$' then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  if v_scope_project_id is not null and not exists (
    select 1 from public.direct_entry_projects prj where prj.project_id = v_scope_project_id
  ) then
    raise exception 'WORKDAY_PROJECT_NOT_FOUND' using errcode = '22023';
  end if;

  if p_bcc_profile_id is not null then
    select bp.*
      into v_profile
      from public.project_bcc_import_profiles bp
     where bp.profile_id = p_bcc_profile_id;

    if not found then
      raise exception 'WORKDAY_BCC_PROFILE_NOT_FOUND' using errcode = '22023';
    end if;
    if v_scope_project_id is not null and v_profile.project_id <> v_scope_project_id then
      raise exception 'WORKDAY_CROSS_PROJECT_ROW_FORBIDDEN' using errcode = '42501';
    end if;
  end if;

  select p.*
    into v_period
    from public.workday_recon_periods p
   where p.period_id = v_period_id
   for update;

  if not found then
    raise exception 'WORKDAY_PERIOD_NOT_FOUND' using errcode = '22023';
  end if;
  if v_period.status <> 'OPEN' then
    raise exception 'WORKDAY_PERIOD_CLOSED' using errcode = '22023';
  end if;

  v_bmonth := coalesce(v_pay_period.period_month, pg_catalog.left(v_period.period_code, 7));
  v_prev_month := pg_catalog.to_char((pg_catalog.to_date(v_bmonth || '-01', 'YYYY-MM-DD') - interval '1 month')::date, 'YYYY-MM');

  if v_scope_project_id is null then
    select coalesce(pg_catalog.max(b.revision), 0) + 1
      into v_next_rev
      from public.payroll_import_batches b
     where b.period_id = v_period_id
       and b.scope_project_id is null;
  else
    select coalesce(pg_catalog.max(b.revision), 0) + 1
      into v_next_rev
      from public.payroll_import_batches b
     where b.period_id = v_period_id
       and b.scope_project_id = v_scope_project_id;
  end if;

  insert into public.payroll_import_batches (
    period_id,
    project_pay_period_id,
    scope_project_id,
    bcc_profile_id,
    source_file_ext,
    invoice_split_label,
    revision,
    file_name,
    file_sha256,
    r2_object_key,
    file_size_bytes,
    schema_version,
    status,
    summary_json,
    uploaded_by_app_user_id
  )
  values (
    v_period_id,
    p_project_pay_period_id,
    v_scope_project_id,
    p_bcc_profile_id,
    v_source_ext,
    v_invoice_split,
    v_next_rev,
    pg_catalog.btrim(p_file_name),
    p_file_sha256,
    pg_catalog.btrim(p_r2_object_key),
    p_file_size_bytes,
    v_schema,
    'RECEIVED',
    coalesce(p_summary_json, '{}'::jsonb),
    p_app_user_id
  )
  returning * into v_batch;

  for v_row in select value from pg_catalog.jsonb_array_elements(v_rows)
  loop
    v_comp_norm := public.workday_payroll__internal_normalize_key(coalesce(v_row->>'company_raw', ''));
    v_rec_norm := public.workday_payroll__internal_normalize_key(coalesce(v_row->>'recruiter_raw', ''));

    v_explicit_proj_id := nullif(pg_catalog.btrim(coalesce(v_row->>'project_id', '')), '');
    v_alias_proj_id := null;
    if v_comp_norm <> '' then
      select a.project_id
        into v_alias_proj_id
        from public.payroll_company_aliases a
       where a.normalized_alias = v_comp_norm
         and a.active = true
       limit 1;
    end if;

    v_proj_id := coalesce(v_explicit_proj_id, v_alias_proj_id);

    if v_scope_project_id is not null then
      if v_explicit_proj_id is not null and v_explicit_proj_id <> v_scope_project_id then
        raise exception 'WORKDAY_CROSS_PROJECT_ROW_FORBIDDEN' using errcode = '42501';
      end if;
      if v_alias_proj_id is not null and v_alias_proj_id <> v_scope_project_id then
        raise exception 'WORKDAY_CROSS_PROJECT_ROW_FORBIDDEN' using errcode = '42501';
      end if;
      if v_proj_id is null and v_comp_norm <> '' then
        select prj.project_id
          into v_other_proj_id
          from public.direct_entry_projects prj
         where prj.project_id <> v_scope_project_id
           and (
             public.workday_payroll__internal_normalize_key(prj.project_id) = v_comp_norm
             or public.workday_payroll__internal_normalize_key(prj.display_name) = v_comp_norm
           )
         limit 1;
        if v_other_proj_id is not null then
          raise exception 'WORKDAY_CROSS_PROJECT_ROW_FORBIDDEN' using errcode = '42501';
        end if;
      end if;
      v_proj_id := v_scope_project_id;
    end if;

    v_emp_code_raw := nullif(pg_catalog.btrim(coalesce(v_row->>'employee_code_raw', '')), '');
    v_factory_code_raw := nullif(pg_catalog.btrim(coalesce(v_row->>'factory_worker_code_raw', '')), '');
    v_cccd_hash := nullif(pg_catalog.lower(pg_catalog.btrim(coalesce(v_row->>'extracted_cccd_hash', ''))), '');
    v_name_raw := coalesce(v_row->>'worker_name_raw', '');
    v_name_norm := coalesce(
      nullif(pg_catalog.btrim(coalesce(v_row->>'worker_name_norm', '')), ''),
      public.workday_payroll__internal_normalize_key(v_name_raw)
    );
    v_join_date := nullif(pg_catalog.btrim(coalesce(v_row->>'join_date', '')), '')::date;
    v_leave_date := nullif(pg_catalog.btrim(coalesce(v_row->>'leave_date', '')), '')::date;

    -- Resolve BCC recruiter column via payroll_recruiter_aliases
    v_bcc_recruiter_id := null;
    v_bcc_user_id := null;
    v_pool_code := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(v_row->>'recruiter_pool_code', ''))), '');

    if v_rec_norm <> '' then
      select ra.target_recruiter_id, ra.app_user_id, coalesce(v_pool_code, ra.pool_code)
        into v_bcc_recruiter_id, v_bcc_user_id, v_pool_code
        from public.payroll_recruiter_aliases ra
       where ra.normalized_alias = v_rec_norm
         and ra.active = true
       limit 1;
    end if;

    if v_bcc_recruiter_id is null and v_bcc_user_id is null and v_pool_code is null then
      if v_rec_norm in ('', 'hr', 'mkt', 'ctv', 'vendor') then
        v_pool_code := 'SYSTEM_POOL';
      end if;
    end if;

    -- Deterministic server-side matching priority:
    --   1a. primary cccd_hash (worker_profiles.national_id_normalized)
    --   1b. borrowed cccd_hash (direct_entries.borrowed_holder_cccd_hash / normalized)
    --   2.  employee_code (direct_entries.employee_code)
    --   3.  worker_code (worker_profiles.worker_code or worker_code_aliases.alias_code)
    --   4.  normalized name (+ join_date disambiguation) within project_id
    v_resolved_entry_id := nullif(pg_catalog.btrim(coalesce(v_row->>'resolved_entry_id', '')), '')::uuid;
    v_resolved_worker_id := nullif(pg_catalog.btrim(coalesce(v_row->>'resolved_worker_id', '')), '')::uuid;
    v_resolved_recruiter_id := null;
    v_matched_via_borrowed := coalesce((v_row->>'matched_via_borrowed_cccd')::boolean, false);
    v_match_tier := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(v_row->>'match_tier', ''))), '');
    v_match_score := (v_row->>'match_score')::numeric(5, 2);
    v_match_candidates := coalesce(v_row->'match_candidates_json', '[]'::jsonb);

    if v_resolved_entry_id is not null then
      select coalesce(wp.merged_into_worker_id, wp.worker_id),
             e.recruiter_id,
             (e.is_borrowed_id and v_cccd_hash is not null and e.borrowed_holder_cccd_hash = v_cccd_hash)
        into v_resolved_worker_id, v_resolved_recruiter_id, v_matched_via_borrowed
        from public.direct_entries e
        left join public.worker_profiles wp on wp.worker_id = e.worker_id
       where e.entry_id = v_resolved_entry_id
         and e.deleted_at is null
         and e.voided_at is null;
      if v_match_tier is null then
        v_match_tier := 'AUTO_DETERMINISTIC';
      end if;
    elsif v_resolved_worker_id is not null then
      select e.entry_id, e.recruiter_id
        into v_resolved_entry_id, v_resolved_recruiter_id
        from public.direct_entries e
        join public.worker_profiles wp on wp.worker_id = e.worker_id
       where e.deleted_at is null
         and e.voided_at is null
         and e.loan_rejected_at is null
         and coalesce(wp.merged_into_worker_id, wp.worker_id) = v_resolved_worker_id
         and (v_proj_id is null or e.project_id = v_proj_id)
       order by (v_proj_id is not null and e.project_id = v_proj_id) desc, e.first_work_date desc, e.entry_id desc
       limit 1;
      if v_match_tier is null then
        v_match_tier := 'AUTO_DETERMINISTIC';
      end if;
    else
      v_match_tier := 'UNMATCHED';
      v_match_score := null;

      -- Priority 1a & 1b: CCCD hash (primary OR borrowed CCCD)
      if v_cccd_hash is not null and v_cccd_hash ~ '^[0-9a-f]{64}$' then
        -- Priority 1a: Primary CCCD in project
        with cccd_primary as (
          select coalesce(wp.merged_into_worker_id, wp.worker_id) as root_worker_id,
                 e.entry_id,
                 e.recruiter_id,
                 e.first_work_date
            from public.direct_entries e
            join public.worker_profiles wp on wp.worker_id = e.worker_id
           where e.deleted_at is null
             and e.voided_at is null
             and e.loan_rejected_at is null
             and (v_proj_id is null or e.project_id = v_proj_id)
             and wp.national_id_normalized is not null
             and pg_catalog.encode(
               pg_catalog.sha256(pg_catalog.convert_to(wp.national_id_normalized, 'UTF8')),
               'hex'
             ) = v_cccd_hash
        )
        select pg_catalog.count(distinct cp.root_worker_id)::integer,
               (pg_catalog.array_agg(cp.root_worker_id order by cp.first_work_date desc, cp.entry_id desc))[1],
               (pg_catalog.array_agg(cp.entry_id order by cp.first_work_date desc, cp.entry_id desc))[1],
               (pg_catalog.array_agg(cp.recruiter_id order by cp.first_work_date desc, cp.entry_id desc))[1]
          into v_cand_count, v_cand_worker_id, v_cand_entry_id, v_cand_recruiter_id
          from cccd_primary cp;

        if coalesce(v_cand_count, 0) = 1 then
          v_resolved_worker_id := v_cand_worker_id;
          v_resolved_entry_id := v_cand_entry_id;
          v_resolved_recruiter_id := v_cand_recruiter_id;
          v_matched_via_borrowed := false;
          v_match_tier := 'AUTO_DETERMINISTIC';
          v_match_score := 100.00;
        end if;

        -- Priority 1b: Borrowed CCCD on direct_entries (when primary not uniquely matched in project)
        if v_resolved_worker_id is null then
          with cccd_borrowed as (
            select coalesce(wp.merged_into_worker_id, wp.worker_id) as root_worker_id,
                   e.entry_id,
                   e.recruiter_id,
                   e.first_work_date
              from public.direct_entries e
              join public.worker_profiles wp on wp.worker_id = e.worker_id
             where e.deleted_at is null
               and e.voided_at is null
               and e.loan_rejected_at is null
               and (v_proj_id is null or e.project_id = v_proj_id)
               and e.is_borrowed_id = true
               and (
                 e.borrowed_holder_cccd_hash = v_cccd_hash
                 or (
                   e.borrowed_holder_cccd_normalized is not null
                   and public.direct_entry__internal_cccd_sha256(e.borrowed_holder_cccd_normalized) = v_cccd_hash
                 )
               )
          )
          select pg_catalog.count(distinct cb.root_worker_id)::integer,
                 (pg_catalog.array_agg(cb.root_worker_id order by cb.first_work_date desc, cb.entry_id desc))[1],
                 (pg_catalog.array_agg(cb.entry_id order by cb.first_work_date desc, cb.entry_id desc))[1],
                 (pg_catalog.array_agg(cb.recruiter_id order by cb.first_work_date desc, cb.entry_id desc))[1]
            into v_cand_count, v_cand_worker_id, v_cand_entry_id, v_cand_recruiter_id
            from cccd_borrowed cb;

          if coalesce(v_cand_count, 0) = 1 then
            v_resolved_worker_id := v_cand_worker_id;
            v_resolved_entry_id := v_cand_entry_id;
            v_resolved_recruiter_id := v_cand_recruiter_id;
            v_matched_via_borrowed := true;
            v_match_tier := 'AUTO_DETERMINISTIC';
            v_match_score := 99.00;
          end if;
        end if;
      end if;

      -- Priority 2: employee_code (direct_entries.employee_code)
      if v_resolved_worker_id is null and coalesce(v_emp_code_raw, v_factory_code_raw) is not null then
        with emp_match as (
          select coalesce(wp.merged_into_worker_id, wp.worker_id) as root_worker_id,
                 e.entry_id,
                 e.recruiter_id,
                 e.first_work_date
            from public.direct_entries e
            join public.worker_profiles wp on wp.worker_id = e.worker_id
           where e.deleted_at is null
             and e.voided_at is null
             and e.loan_rejected_at is null
             and (v_proj_id is null or e.project_id = v_proj_id)
             and (
               (v_emp_code_raw is not null and pg_catalog.lower(pg_catalog.btrim(e.employee_code)) = pg_catalog.lower(v_emp_code_raw))
               or (v_factory_code_raw is not null and pg_catalog.lower(pg_catalog.btrim(e.employee_code)) = pg_catalog.lower(v_factory_code_raw))
             )
        )
        select pg_catalog.count(distinct em.root_worker_id)::integer,
               (pg_catalog.array_agg(em.root_worker_id order by em.first_work_date desc, em.entry_id desc))[1],
               (pg_catalog.array_agg(em.entry_id order by em.first_work_date desc, em.entry_id desc))[1],
               (pg_catalog.array_agg(em.recruiter_id order by em.first_work_date desc, em.entry_id desc))[1]
          into v_cand_count, v_cand_worker_id, v_cand_entry_id, v_cand_recruiter_id
          from emp_match em;

        if coalesce(v_cand_count, 0) = 1 then
          v_resolved_worker_id := v_cand_worker_id;
          v_resolved_entry_id := v_cand_entry_id;
          v_resolved_recruiter_id := v_cand_recruiter_id;
          v_matched_via_borrowed := false;
          v_match_tier := 'AUTO_DETERMINISTIC';
          v_match_score := 98.00;
        end if;
      end if;

      -- Priority 3: worker_code (worker_profiles.worker_code or worker_code_aliases.alias_code)
      if v_resolved_worker_id is null and coalesce(v_factory_code_raw, v_emp_code_raw) is not null then
        with wcode_match as (
          select coalesce(wp.merged_into_worker_id, wp.worker_id) as root_worker_id,
                 e.entry_id,
                 e.recruiter_id,
                 e.first_work_date
            from public.direct_entries e
            join public.worker_profiles wp on wp.worker_id = e.worker_id
           where e.deleted_at is null
             and e.voided_at is null
             and e.loan_rejected_at is null
             and (v_proj_id is null or e.project_id = v_proj_id)
             and (
               (v_factory_code_raw is not null and pg_catalog.lower(pg_catalog.btrim(wp.worker_code)) = pg_catalog.lower(v_factory_code_raw))
               or (v_emp_code_raw is not null and pg_catalog.lower(pg_catalog.btrim(wp.worker_code)) = pg_catalog.lower(v_emp_code_raw))
               or exists (
                 select 1
                   from public.worker_code_aliases wca
                  where wca.worker_id = wp.worker_id
                    and wca.is_active = true
                    and (
                      (v_factory_code_raw is not null and pg_catalog.lower(pg_catalog.btrim(wca.alias_code)) = pg_catalog.lower(v_factory_code_raw))
                      or (v_emp_code_raw is not null and pg_catalog.lower(pg_catalog.btrim(wca.alias_code)) = pg_catalog.lower(v_emp_code_raw))
                    )
               )
             )
        )
        select pg_catalog.count(distinct wm.root_worker_id)::integer,
               (pg_catalog.array_agg(wm.root_worker_id order by wm.first_work_date desc, wm.entry_id desc))[1],
               (pg_catalog.array_agg(wm.entry_id order by wm.first_work_date desc, wm.entry_id desc))[1],
               (pg_catalog.array_agg(wm.recruiter_id order by wm.first_work_date desc, wm.entry_id desc))[1]
          into v_cand_count, v_cand_worker_id, v_cand_entry_id, v_cand_recruiter_id
          from wcode_match wm;

        if coalesce(v_cand_count, 0) = 1 then
          v_resolved_worker_id := v_cand_worker_id;
          v_resolved_entry_id := v_cand_entry_id;
          v_resolved_recruiter_id := v_cand_recruiter_id;
          v_matched_via_borrowed := false;
          v_match_tier := 'AUTO_DETERMINISTIC';
          v_match_score := 95.00;
        end if;
      end if;

      -- Priority 4: Normalized name within project_id (+ join_date disambiguation)
      if v_resolved_worker_id is null and v_proj_id is not null and v_name_norm <> '' then
        with name_match as (
          select distinct on (coalesce(wp.merged_into_worker_id, wp.worker_id))
                 coalesce(wp.merged_into_worker_id, wp.worker_id) as root_worker_id,
                 e.entry_id,
                 e.recruiter_id,
                 e.first_work_date,
                 e.employee_code,
                 wp.worker_code,
                 wp.display_name as full_name,
                 (
                   public.workday_payroll__internal_normalize_key(wp.display_name) <> v_name_norm
                   and e.is_borrowed_id = true
                   and e.borrowed_holder_full_name is not null
                   and public.workday_payroll__internal_normalize_key(e.borrowed_holder_full_name) = v_name_norm
                 ) as via_borrowed
            from public.direct_entries e
            join public.worker_profiles wp on wp.worker_id = e.worker_id
           where e.deleted_at is null
             and e.voided_at is null
             and e.loan_rejected_at is null
             and e.project_id = v_proj_id
             and (
               public.workday_payroll__internal_normalize_key(wp.display_name) = v_name_norm
               or (
                 e.is_borrowed_id = true
                 and e.borrowed_holder_full_name is not null
                 and public.workday_payroll__internal_normalize_key(e.borrowed_holder_full_name) = v_name_norm
               )
             )
           order by coalesce(wp.merged_into_worker_id, wp.worker_id), e.first_work_date desc, e.entry_id desc
        )
        select pg_catalog.count(*)::integer,
               (pg_catalog.array_agg(nm.root_worker_id order by nm.first_work_date desc, nm.entry_id desc))[1],
               (pg_catalog.array_agg(nm.entry_id order by nm.first_work_date desc, nm.entry_id desc))[1],
               (pg_catalog.array_agg(nm.recruiter_id order by nm.first_work_date desc, nm.entry_id desc))[1],
               (pg_catalog.array_agg(nm.via_borrowed order by nm.first_work_date desc, nm.entry_id desc))[1],
               coalesce(
                 pg_catalog.jsonb_agg(
                   pg_catalog.jsonb_build_object(
                     'worker_id', nm.root_worker_id,
                     'entry_id', nm.entry_id,
                     'worker_code', nm.worker_code,
                     'employee_code', nm.employee_code,
                     'full_name', nm.full_name,
                     'join_date', nm.first_work_date::text,
                     'recruiter_id', nm.recruiter_id
                   )
                   order by nm.first_work_date desc, nm.entry_id desc
                 ),
                 '[]'::jsonb
               )
          into v_cand_count, v_cand_worker_id, v_cand_entry_id, v_cand_recruiter_id, v_cand_borrowed, v_match_candidates
          from name_match nm;

        if coalesce(v_cand_count, 0) = 1 then
          v_resolved_worker_id := v_cand_worker_id;
          v_resolved_entry_id := v_cand_entry_id;
          v_resolved_recruiter_id := v_cand_recruiter_id;
          v_matched_via_borrowed := coalesce(v_cand_borrowed, false);
          v_match_tier := 'AUTO_DETERMINISTIC';
          v_match_score := 85.00;
        elsif coalesce(v_cand_count, 0) > 1 then
          if v_join_date is not null then
            with jd_narrow as (
              select distinct on (coalesce(wp.merged_into_worker_id, wp.worker_id))
                     coalesce(wp.merged_into_worker_id, wp.worker_id) as root_worker_id,
                     e.entry_id,
                     e.recruiter_id,
                     e.first_work_date,
                     (
                       public.workday_payroll__internal_normalize_key(wp.display_name) <> v_name_norm
                       and e.is_borrowed_id = true
                       and e.borrowed_holder_full_name is not null
                       and public.workday_payroll__internal_normalize_key(e.borrowed_holder_full_name) = v_name_norm
                     ) as via_borrowed
                from public.direct_entries e
                join public.worker_profiles wp on wp.worker_id = e.worker_id
               where e.deleted_at is null
                 and e.voided_at is null
                 and e.loan_rejected_at is null
                 and e.project_id = v_proj_id
                 and e.first_work_date = v_join_date
                 and (
                   public.workday_payroll__internal_normalize_key(wp.display_name) = v_name_norm
                   or (
                     e.is_borrowed_id = true
                     and e.borrowed_holder_full_name is not null
                     and public.workday_payroll__internal_normalize_key(e.borrowed_holder_full_name) = v_name_norm
                   )
                 )
               order by coalesce(wp.merged_into_worker_id, wp.worker_id), e.entry_id desc
            )
            select pg_catalog.count(*)::integer,
                   (pg_catalog.array_agg(j.root_worker_id))[1],
                   (pg_catalog.array_agg(j.entry_id))[1],
                   (pg_catalog.array_agg(j.recruiter_id))[1],
                   (pg_catalog.array_agg(j.via_borrowed))[1]
              into v_cand_count, v_cand_worker_id, v_cand_entry_id, v_cand_recruiter_id, v_cand_borrowed
              from jd_narrow j;

            if coalesce(v_cand_count, 0) = 1 then
              v_resolved_worker_id := v_cand_worker_id;
              v_resolved_entry_id := v_cand_entry_id;
              v_resolved_recruiter_id := v_cand_recruiter_id;
              v_matched_via_borrowed := coalesce(v_cand_borrowed, false);
              v_match_tier := 'AUTO_DETERMINISTIC';
              v_match_score := 90.00;
            else
              v_match_tier := 'AMBIGUOUS';
              v_match_score := 50.00;
            end if;
          else
            v_match_tier := 'AMBIGUOUS';
            v_match_score := 50.00;
          end if;
        end if;
      end if;
    end if;

    -- Recruiter Source of Truth #1: direct_entries.recruiter_id
    -- Compute recruiter_mismatch strictly against bcc_recruiter_id
    v_resolved_recruiter_user_id := null;
    if v_resolved_recruiter_id is not null then
      select l.app_user_id
        into v_resolved_recruiter_user_id
        from public.direct_entry_app_user_recruiter_links l
       where l.recruiter_id = v_resolved_recruiter_id
         and l.verified = true
         and l.is_current = true
       order by l.valid_from desc, l.link_id desc
       limit 1;
    else
      v_resolved_recruiter_user_id := coalesce(
        nullif(pg_catalog.btrim(coalesce(v_row->>'resolved_recruiter_user_id', '')), '')::uuid,
        v_bcc_user_id
      );
    end if;

    v_recruiter_mismatch := (
      v_resolved_recruiter_id is not null
      and v_bcc_recruiter_id is not null
      and v_resolved_recruiter_id <> v_bcc_recruiter_id
    );

    -- Extract canonical shift hour buckets & daily breakdown
    v_reg_day := (v_row->>'regular_day_100_h')::numeric(10, 2);
    v_reg_night := (v_row->>'regular_night_130_h')::numeric(10, 2);
    v_ot_day := (v_row->>'ot_day_150_h')::numeric(10, 2);
    v_ot_night_150 := (v_row->>'ot_night_150_h')::numeric(10, 2);
    v_ot_night_200 := (v_row->>'ot_night_200_h')::numeric(10, 2);
    v_sun_day := (v_row->>'sunday_day_200_h')::numeric(10, 2);
    v_sun_night := (v_row->>'sunday_night_270_h')::numeric(10, 2);
    v_hol_day := (v_row->>'holiday_day_300_h')::numeric(10, 2);
    v_hol_night := (v_row->>'holiday_night_390_h')::numeric(10, 2);
    v_night_allow := (v_row->>'night_allowance_30_h')::numeric(10, 2);
    v_paid_leave := (v_row->>'paid_leave_h')::numeric(10, 2);
    v_unpaid_leave := (v_row->>'unpaid_leave_h')::numeric(10, 2);
    v_absent := (v_row->>'absent_h')::numeric(10, 2);
    v_late_min := (v_row->>'late_minutes')::integer;
    v_early_min := (v_row->>'early_leave_minutes')::integer;
    v_meal_cnt := (v_row->>'meal_count')::numeric(8, 2);
    v_daily_breakdown := case
      when v_row ? 'daily_breakdown_json' and pg_catalog.jsonb_typeof(v_row->'daily_breakdown_json') <> 'null'
        then v_row->'daily_breakdown_json'
      else null
    end;

    v_total_hours := (v_row->>'total_hours')::numeric(10, 2);
    if v_total_hours is null
       and (
         v_reg_day is not null or v_reg_night is not null or v_ot_day is not null
         or v_ot_night_150 is not null or v_ot_night_200 is not null
         or v_sun_day is not null or v_sun_night is not null
         or v_hol_day is not null or v_hol_night is not null
       ) then
      v_total_hours := coalesce(v_reg_day, 0) + coalesce(v_reg_night, 0)
        + coalesce(v_ot_day, 0) + coalesce(v_ot_night_150, 0) + coalesce(v_ot_night_200, 0)
        + coalesce(v_sun_day, 0) + coalesce(v_sun_night, 0)
        + coalesce(v_hol_day, 0) + coalesce(v_hol_night, 0);
    end if;

    insert into public.payroll_import_rows (
      batch_id,
      period_id,
      sheet_name,
      row_index,
      company_raw,
      project_id,
      worker_name_raw,
      worker_name_norm,
      factory_worker_code_raw,
      employee_code_raw,
      extracted_cccd_hash,
      join_date,
      leave_date,
      recruiter_raw,
      resolved_recruiter_user_id,
      resolved_recruiter_id,
      bcc_recruiter_id,
      recruiter_mismatch,
      matched_via_borrowed_cccd,
      recruiter_pool_code,
      prev_month_workdays,
      hc_workdays,
      cn_workdays,
      holiday_workdays,
      total_workdays,
      total_hours,
      regular_day_100_h,
      regular_night_130_h,
      ot_day_150_h,
      ot_night_150_h,
      ot_night_200_h,
      sunday_day_200_h,
      sunday_night_270_h,
      holiday_day_300_h,
      holiday_night_390_h,
      night_allowance_30_h,
      paid_leave_h,
      unpaid_leave_h,
      absent_h,
      late_minutes,
      early_leave_minutes,
      meal_count,
      daily_breakdown_json,
      note_raw,
      resolved_worker_id,
      resolved_entry_id,
      match_tier,
      match_score,
      match_candidates_json,
      ai_match_candidates,
      parse_issues,
      raw_row
    )
    values (
      v_batch.batch_id,
      v_period_id,
      coalesce(nullif(pg_catalog.btrim(coalesce(v_row->>'sheet_name', '')), ''), 'BCC'),
      (v_row->>'row_index')::integer,
      coalesce(v_row->>'company_raw', ''),
      v_proj_id,
      v_name_raw,
      v_name_norm,
      v_factory_code_raw,
      v_emp_code_raw,
      v_cccd_hash,
      v_join_date,
      v_leave_date,
      coalesce(v_row->>'recruiter_raw', ''),
      v_resolved_recruiter_user_id,
      v_resolved_recruiter_id,
      v_bcc_recruiter_id,
      v_recruiter_mismatch,
      v_matched_via_borrowed,
      v_pool_code,
      (v_row->>'prev_month_workdays')::numeric(10, 2),
      (v_row->>'hc_workdays')::numeric(10, 2),
      (v_row->>'cn_workdays')::numeric(10, 2),
      (v_row->>'holiday_workdays')::numeric(10, 2),
      (v_row->>'total_workdays')::numeric(10, 2),
      v_total_hours,
      v_reg_day,
      v_reg_night,
      v_ot_day,
      v_ot_night_150,
      v_ot_night_200,
      v_sun_day,
      v_sun_night,
      v_hol_day,
      v_hol_night,
      v_night_allow,
      v_paid_leave,
      v_unpaid_leave,
      v_absent,
      v_late_min,
      v_early_min,
      v_meal_cnt,
      v_daily_breakdown,
      nullif(pg_catalog.btrim(coalesce(v_row->>'note_raw', '')), ''),
      v_resolved_worker_id,
      v_resolved_entry_id,
      v_match_tier,
      v_match_score,
      coalesce(v_match_candidates, '[]'::jsonb),
      coalesce(v_row->'ai_match_candidates', '[]'::jsonb),
      coalesce(v_row->'parse_issues', '[]'::jsonb),
      coalesce(v_row->'raw_row', '{}'::jsonb)
    )
    returning row_id into v_row_id;

    if pg_catalog.jsonb_typeof(v_row->'metrics') = 'array' and pg_catalog.jsonb_array_length(v_row->'metrics') > 0 then
      for v_metric in select value from pg_catalog.jsonb_array_elements(v_row->'metrics')
      loop
        v_m_code := pg_catalog.upper(pg_catalog.btrim(v_metric->>'metric_code'));
        v_m_val := (v_metric->>'numeric_value')::numeric(12, 4);
        v_m_unit := coalesce(nullif(pg_catalog.btrim(v_metric->>'unit'), ''), 'hours');
        v_m_col := coalesce(nullif(pg_catalog.btrim(v_metric->>'source_column'), ''), 'BCC');
        insert into public.payroll_import_row_metrics (
          row_id, metric_code, business_month, numeric_value, unit, source_column
        )
        values (
          v_row_id,
          v_m_code,
          coalesce(
            nullif(pg_catalog.btrim(coalesce(v_metric->>'business_month', '')), ''),
            case when v_m_code = 'PREV_MONTH_WORKDAYS' then v_prev_month else v_bmonth end
          ),
          v_m_val,
          v_m_unit,
          v_m_col
        )
        on conflict (row_id, metric_code, business_month) do update
           set numeric_value = excluded.numeric_value;
      end loop;
    else
      insert into public.payroll_import_row_metrics (
        row_id, metric_code, business_month, numeric_value, unit, source_column
      )
      select
        v_row_id,
        m.mc,
        case when m.mc = 'PREV_MONTH_WORKDAYS' then v_prev_month else v_bmonth end,
        m.mv,
        m.mu,
        m.mcol
      from (
        values
          ('PREV_MONTH_WORKDAYS', (v_row->>'prev_month_workdays')::numeric(12, 4), 'days', 'F'),
          ('HC_WORKDAYS', (v_row->>'hc_workdays')::numeric(12, 4), 'days', 'G'),
          ('CN_WORKDAYS', (v_row->>'cn_workdays')::numeric(12, 4), 'days', 'H'),
          ('HOLIDAY_WORKDAYS', (v_row->>'holiday_workdays')::numeric(12, 4), 'days', 'I'),
          ('TOTAL_WORKDAYS', (v_row->>'total_workdays')::numeric(12, 4), 'days', 'J'),
          ('TOTAL_HOURS', v_total_hours::numeric(12, 4), 'hours', 'K')
      ) as m(mc, mv, mu, mcol)
      where m.mv is not null
      on conflict (row_id, metric_code, business_month) do update
         set numeric_value = excluded.numeric_value;
    end if;
  end loop;

  v_summary := public.workday_payroll__internal_recompute_batch_state(v_batch.batch_id);

  select b.*
    into v_batch
    from public.payroll_import_batches b
   where b.batch_id = v_batch.batch_id;

  return pg_catalog.jsonb_build_object(
    'batch', public.workday_payroll__internal_batch_json(v_batch),
    'matching_summary', v_summary
  );
end;
$function$;

revoke all on function public.workday_payroll_create_bcc_batch_v2(
  text, uuid, uuid, uuid, text, uuid, text, text, text, bigint, text, text, text, jsonb, jsonb
) from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_create_bcc_batch_v2(
  text, uuid, uuid, uuid, text, uuid, text, text, text, bigint, text, text, text, jsonb, jsonb
) to service_role;

-- Update workday_payroll_rematch_batch_v1 (exact 4-arg signature)
-- Preserves #411 PA isolation and refreshes bcc_recruiter_id + recruiter_mismatch
create or replace function public.workday_payroll_rematch_batch_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_batch_id uuid,
  p_row_updates jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_batch public.payroll_import_batches%rowtype;
  v_updates jsonb := coalesce(p_row_updates, '[]'::jsonb);
  v_upd jsonb;
  v_upd_row_id uuid;
  v_upd_row_idx integer;
begin
  if pg_catalog.jsonb_typeof(v_updates) <> 'array' then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  select b.*
    into v_batch
    from public.payroll_import_batches b
   where b.batch_id = p_batch_id
   for update;

  if not found then
    perform public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
    raise exception 'WORKDAY_BATCH_NOT_FOUND' using errcode = '22023';
  end if;

  perform public.workday_payroll__internal_assert_project_manager_or_accountant(
    p_auth_subject, p_app_user_id, v_batch.scope_project_id
  );

  if v_batch.status = 'REJECTED' then
    raise exception 'WORKDAY_BATCH_REJECTED' using errcode = '22023';
  end if;

  if v_batch.scope_project_id is null then
    update public.payroll_import_rows r
       set project_id = a.project_id,
           updated_at = v_now
      from public.payroll_company_aliases a
     where r.batch_id = p_batch_id
       and r.match_tier <> 'CONFIRMED_MANUAL'
       and a.active = true
       and a.normalized_alias = public.workday_payroll__internal_normalize_key(r.company_raw);
  else
    update public.payroll_import_rows r
       set project_id = v_batch.scope_project_id,
           updated_at = v_now
     where r.batch_id = p_batch_id
       and r.project_id is distinct from v_batch.scope_project_id;
  end if;

  update public.payroll_import_rows r
     set bcc_recruiter_id = ra.target_recruiter_id,
         resolved_recruiter_user_id = case
           when r.resolved_recruiter_id is not null then r.resolved_recruiter_user_id
           else ra.app_user_id
         end,
         recruiter_pool_code = ra.pool_code,
         recruiter_mismatch = (
           r.resolved_recruiter_id is not null
           and ra.target_recruiter_id is not null
           and r.resolved_recruiter_id <> ra.target_recruiter_id
         ),
         updated_at = v_now
    from public.payroll_recruiter_aliases ra
   where r.batch_id = p_batch_id
     and r.match_tier <> 'CONFIRMED_MANUAL'
     and ra.active = true
     and ra.normalized_alias = public.workday_payroll__internal_normalize_key(r.recruiter_raw);

  for v_upd in select value from pg_catalog.jsonb_array_elements(v_updates)
  loop
    v_upd_row_id := nullif(pg_catalog.btrim(coalesce(v_upd->>'row_id', '')), '')::uuid;
    v_upd_row_idx := (v_upd->>'row_index')::integer;

    update public.payroll_import_rows r
       set resolved_worker_id = nullif(pg_catalog.btrim(coalesce(v_upd->>'resolved_worker_id', '')), '')::uuid,
           match_tier = coalesce(nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(v_upd->>'match_tier', ''))), ''), r.match_tier),
           match_score = coalesce((v_upd->>'match_score')::numeric(5, 2), r.match_score),
           match_candidates_json = coalesce(v_upd->'match_candidates_json', r.match_candidates_json),
           ai_match_candidates = coalesce(v_upd->'ai_match_candidates', r.ai_match_candidates),
           updated_at = v_now
     where r.batch_id = p_batch_id
       and r.match_tier <> 'CONFIRMED_MANUAL'
       and (
         (v_upd_row_id is not null and r.row_id = v_upd_row_id)
         or (v_upd_row_id is null and v_upd_row_idx is not null and r.row_index = v_upd_row_idx)
       );
  end loop;

  perform public.workday_payroll__internal_recompute_batch_state(p_batch_id);

  select b.*
    into v_batch
    from public.payroll_import_batches b
   where b.batch_id = p_batch_id;

  return pg_catalog.jsonb_build_object('batch', public.workday_payroll__internal_batch_json(v_batch));
end;
$function$;

revoke all on function public.workday_payroll_rematch_batch_v1(text, uuid, uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_rematch_batch_v1(text, uuid, uuid, jsonb)
  to service_role;

-- Update workday_payroll_get_matching_context_v1 (exact 4-arg signature)
-- Adds employee_code/provider_type/vendor_id on episodes & target_recruiter_id/target_vendor_id on aliases
create or replace function public.workday_payroll_get_matching_context_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_period_id uuid,
  p_project_ids text[] default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_scope jsonb;
  v_can_all boolean := false;
  v_allowed text[] := array[]::text[];
  v_req_projs text[] := p_project_ids;
  v_filter_projs text[] := null;
  v_period public.workday_recon_periods%rowtype;
  v_win_start date;
  v_win_end date;
  v_candidates jsonb := '[]'::jsonb;
  v_comp_aliases jsonb := '[]'::jsonb;
  v_rec_aliases jsonb := '[]'::jsonb;
begin
  v_scope := public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
  v_can_all := coalesce((v_scope->>'can_read_all_projects')::boolean, false);
  v_allowed := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'allowed_project_ids')), array[]::text[]);

  select p.*
    into v_period
    from public.workday_recon_periods p
   where p.period_id = p_period_id;

  if not found then
    raise exception 'WORKDAY_PERIOD_NOT_FOUND' using errcode = '22023';
  end if;

  if v_req_projs is not null and coalesce(pg_catalog.array_length(v_req_projs, 1), 0) > 0 then
    if not v_can_all and exists (
      select 1
        from pg_catalog.unnest(v_req_projs) as rp
       where not (rp = any(v_allowed))
    ) then
      raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
    end if;
    v_filter_projs := v_req_projs;
  elsif not v_can_all then
    v_filter_projs := v_allowed;
  else
    select coalesce(pg_catalog.array_agg(p.project_id order by p.project_id), array[]::text[])
      into v_filter_projs
      from public.direct_entry_projects p
     where p.active = true;
  end if;

  v_win_start := (v_period.default_start_date - interval '15 days')::date;
  v_win_end := v_period.default_end_date;

  with target_entries as (
    select e.entry_id,
           coalesce(wp.merged_into_worker_id, wp.worker_id) as root_worker_id,
           e.project_id,
           e.employee_code,
           e.provider_type,
           e.vendor_id,
           e.assignment_kind,
           home_e.project_id as home_project_id,
           e.first_work_date,
           e.recruiter_id,
           coalesce(l.app_user_id, e.created_by_user_id) as recruiter_user_id,
           ls.status as emp_status,
           case when ls.status = 'OFF' then coalesce(ls.leave_date, ls.effective_date) else null end as leave_date,
           e.is_borrowed_id,
           e.borrowed_holder_full_name,
           e.borrowed_holder_cccd_normalized,
           e.borrowed_holder_cccd_hash
      from public.direct_entries e
      join public.worker_profiles wp
        on wp.worker_id = e.worker_id
      left join public.direct_entries home_e
        on home_e.entry_id = e.loan_home_entry_id
      left join public.direct_entry_app_user_recruiter_links l
        on l.recruiter_id = e.recruiter_id
       and l.verified = true
       and l.is_current = true
      left join lateral (
        select se.status, se.effective_date, se.leave_date
          from public.direct_entry_employment_status_events se
         where se.entry_id = e.entry_id
         order by se.effective_date desc, se.applied_at desc, se.event_id desc
         limit 1
      ) ls on true
     where e.deleted_at is null
       and e.voided_at is null
       and e.worker_id is not null
       and e.loan_rejected_at is null
       and (
         e.project_id = any(v_filter_projs)
         or (home_e.project_id is not null and home_e.project_id = any(v_filter_projs))
       )
  ),
  att_by_worker_proj as (
    select te.root_worker_id,
           ae.project_id,
           pg_catalog.array_agg(distinct ae.shift_business_date::text order by ae.shift_business_date::text) as dates
      from target_entries te
      join public.worker_attendance_events ae
        on ae.entry_id = te.entry_id
       and ae.punch_type = 'CHECK_IN'
       and ae.shift_business_date between v_win_start and v_win_end
     group by te.root_worker_id, ae.project_id
  ),
  att_all_by_worker as (
    select abp.root_worker_id,
           pg_catalog.jsonb_object_agg(abp.project_id, pg_catalog.to_jsonb(abp.dates)) as by_project,
           (
             select coalesce(pg_catalog.jsonb_agg(distinct d order by d), '[]'::jsonb)
               from pg_catalog.unnest(
                 (select pg_catalog.array_agg(dt)
                    from att_by_worker_proj abp2, pg_catalog.unnest(abp2.dates) as dt
                   where abp2.root_worker_id = abp.root_worker_id)
               ) as d
           ) as all_dates
      from att_by_worker_proj abp
     group by abp.root_worker_id
  ),
  workers as (
    select distinct te.root_worker_id
      from target_entries te
  )
  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'worker_id', wp.worker_id,
        'worker_code', wp.worker_code,
        'full_name', wp.display_name,
        'national_id_hash', case
          when wp.national_id_normalized is not null
          then pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(wp.national_id_normalized, 'UTF8')), 'hex')
          else null
        end,
        'masked_cccd', case
          when wp.national_id_normalized is not null
          then '***' || pg_catalog.right(wp.national_id_normalized, 4)
          else null
        end,
        'episodes', coalesce((
          select pg_catalog.jsonb_agg(
            pg_catalog.jsonb_build_object(
              'episode_id', te.entry_id,
              'project_id', te.project_id,
              'employee_code', te.employee_code,
              'provider_type', te.provider_type,
              'vendor_id', te.vendor_id,
              'episode_type', case when te.assignment_kind = 'TEMPORARY_LOAN' then 'TEMPORARY_LOAN' else 'PRIMARY' end,
              'home_project_id', te.home_project_id,
              'loan_to_project_id', case when te.assignment_kind = 'TEMPORARY_LOAN' then te.project_id else null end,
              'join_date', te.first_work_date::text,
              'leave_date', case when te.leave_date is not null then te.leave_date::text else null end,
              'recruiter_user_id', te.recruiter_user_id,
              'recruiter_id', te.recruiter_id::text,
              'status', coalesce(te.emp_status, 'ON'),
              'is_borrowed_id', te.is_borrowed_id,
              'borrowed_holder_full_name', te.borrowed_holder_full_name,
              'borrowed_holder_cccd_hash', te.borrowed_holder_cccd_hash,
              'borrowed_holder_cccd_masked', public.direct_entry__internal_mask_borrowed_cccd(te.borrowed_holder_cccd_normalized)
            )
            order by te.first_work_date desc, te.entry_id asc
          )
            from target_entries te
           where te.root_worker_id = wp.worker_id
        ), '[]'::jsonb),
        'attendance_dates', coalesce(aw.all_dates, '[]'::jsonb),
        'checkin_dates_by_project', coalesce(aw.by_project, '{}'::jsonb)
      )
      order by wp.worker_code asc
    ),
    '[]'::jsonb
  )
    into v_candidates
    from workers w
    join public.worker_profiles wp on wp.worker_id = w.root_worker_id
    left join att_all_by_worker aw on aw.root_worker_id = w.root_worker_id;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'alias_id', a.alias_id,
        'normalized_alias', a.normalized_alias,
        'raw_alias', a.raw_alias,
        'project_id', a.project_id
      )
      order by a.normalized_alias asc
    ),
    '[]'::jsonb
  )
    into v_comp_aliases
    from public.payroll_company_aliases a
   where a.active = true
     and (v_can_all or a.project_id = any(v_allowed));

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'alias_id', ra.alias_id,
        'normalized_alias', ra.normalized_alias,
        'raw_alias', ra.raw_alias,
        'app_user_id', ra.app_user_id,
        'recruiter_id', coalesce(ra.target_recruiter_id::text, ra.recruiter_id),
        'target_recruiter_id', ra.target_recruiter_id,
        'target_vendor_id', ra.target_vendor_id,
        'pool_code', ra.pool_code,
        'alias_source', ra.alias_source
      )
      order by ra.normalized_alias asc
    ),
    '[]'::jsonb
  )
    into v_rec_aliases
    from public.payroll_recruiter_aliases ra
   where ra.active = true;

  return pg_catalog.jsonb_build_object(
    'period', pg_catalog.jsonb_build_object(
      'period_id', v_period.period_id,
      'period_code', v_period.period_code,
      'label', v_period.label,
      'default_start_date', v_period.default_start_date::text,
      'default_end_date', v_period.default_end_date::text,
      'status', v_period.status
    ),
    'project_ids', pg_catalog.to_jsonb(v_filter_projs),
    'candidates', v_candidates,
    'company_aliases', v_comp_aliases,
    'recruiter_aliases', v_rec_aliases
  );
end;
$function$;

revoke all on function public.workday_payroll_get_matching_context_v1(text, uuid, uuid, text[])
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_get_matching_context_v1(text, uuid, uuid, text[])
  to service_role;

-- Update workday_payroll_list_rows_v1 (exact 8-arg signature; preserves #417 Vietnamese fold)
create or replace function public.workday_payroll_list_rows_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_batch_id uuid,
  p_project_id text default null,
  p_match_tier text default null,
  p_search text default null,
  p_limit integer default 100,
  p_offset integer default 0
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_scope jsonb;
  v_can_all boolean := false;
  v_allowed text[] := array[]::text[];
  v_acct_ids text[] := array[]::text[];
  v_batch public.payroll_import_batches%rowtype;
  v_proj text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_tier text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_match_tier, ''))), '');
  v_search text := nullif(pg_catalog.btrim(coalesce(p_search, '')), '');
  v_limit integer := greatest(1, least(coalesce(p_limit, 100), 500));
  v_offset integer := greatest(0, coalesce(p_offset, 0));
  v_total integer := 0;
  v_rows jsonb := '[]'::jsonb;
begin
  v_scope := public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
  v_can_all := coalesce((v_scope->>'can_read_all_projects')::boolean, false);
  v_allowed := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'allowed_project_ids')), array[]::text[]);
  v_acct_ids := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'accountant_project_ids')), array[]::text[]);

  select b.*
    into v_batch
    from public.payroll_import_batches b
   where b.batch_id = p_batch_id;

  if not found then
    raise exception 'WORKDAY_BATCH_NOT_FOUND' using errcode = '22023';
  end if;

  if not v_can_all then
    if v_batch.scope_project_id is not null then
      if not (v_batch.scope_project_id = any(v_allowed)) then
        raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
      end if;
      if v_batch.status <> 'PUBLISHED' and not (v_batch.scope_project_id = any(v_acct_ids)) then
        raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
      end if;
    elsif v_batch.status <> 'PUBLISHED' then
      raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
    end if;
    if v_proj is not null and not (v_proj = any(v_allowed)) then
      raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
    end if;
  end if;

  if v_tier is not null and v_tier not in ('AUTO_DETERMINISTIC', 'AI_SUGGESTED', 'CONFIRMED_MANUAL', 'AMBIGUOUS', 'UNMATCHED') then
    raise exception 'WORKDAY_INVALID_QUERY' using errcode = '22023';
  end if;

  with filtered as (
    select r.*,
           p.display_name as project_name,
           wp.worker_code as resolved_worker_code,
           wp.display_name as resolved_worker_name,
           coalesce(rec_bi.display_name, rs.display_name, ru.display_name) as resolved_recruiter_name,
           rec_bi.display_name as resolved_recruiter_display_name,
           rec_bcc.display_name as bcc_recruiter_display_name,
           wc.confirmation_state as worker_confirmation_state,
           wc.confirmed_at as worker_confirmed_at,
           wc.dispute_request_id as worker_dispute_request_id
      from public.payroll_import_rows r
      left join public.direct_entry_projects p on p.project_id = r.project_id
      left join public.worker_profiles wp on wp.worker_id = r.resolved_worker_id
      left join public.recruiters rec_bi on rec_bi.recruiter_id = r.resolved_recruiter_id
      left join public.recruiters rec_bcc on rec_bcc.recruiter_id = r.bcc_recruiter_id
      left join public.direct_entry_app_users ru on ru.app_user_id = r.resolved_recruiter_user_id
      left join lateral public.approval__internal_user_summary(ru.app_user_id) rs on true
      left join public.worker_workday_confirmations wc on wc.row_id = r.row_id
     where r.batch_id = p_batch_id
       and (v_can_all or (r.project_id is not null and r.project_id = any(v_allowed)))
       and (v_proj is null or r.project_id = v_proj)
       and (v_tier is null or r.match_tier = v_tier)
       and (
         v_search is null
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(r.worker_name_raw), public.worker_identity_fold_vietnamese(v_search)) > 0
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(r.company_raw), public.worker_identity_fold_vietnamese(v_search)) > 0
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(r.recruiter_raw), public.worker_identity_fold_vietnamese(v_search)) > 0
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(r.employee_code_raw, '')), public.worker_identity_fold_vietnamese(v_search)) > 0
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(wp.worker_code, '')), public.worker_identity_fold_vietnamese(v_search)) > 0
       )
  ),
  paged as (
    select f.*
      from filtered f
     order by f.sheet_name asc, f.row_index asc
     limit v_limit
    offset v_offset
  )
  select
    (select pg_catalog.count(*)::integer from filtered),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'row_id', pg.row_id,
          'batch_id', pg.batch_id,
          'period_id', pg.period_id,
          'sheet_name', pg.sheet_name,
          'row_index', pg.row_index,
          'company_raw', pg.company_raw,
          'project_id', pg.project_id,
          'project_name', pg.project_name,
          'worker_name_raw', pg.worker_name_raw,
          'worker_name_norm', pg.worker_name_norm,
          'factory_worker_code_raw', pg.factory_worker_code_raw,
          'employee_code_raw', pg.employee_code_raw,
          'has_extracted_cccd', (pg.extracted_cccd_hash is not null),
          'matched_via_borrowed_cccd', pg.matched_via_borrowed_cccd,
          'join_date', case when pg.join_date is not null then pg.join_date::text else null end,
          'leave_date', case when pg.leave_date is not null then pg.leave_date::text else null end,
          'recruiter_raw', pg.recruiter_raw,
          'resolved_recruiter_user_id', pg.resolved_recruiter_user_id,
          'resolved_recruiter_name', pg.resolved_recruiter_name,
          'resolved_recruiter_id', pg.resolved_recruiter_id,
          'resolved_recruiter_display_name', pg.resolved_recruiter_display_name,
          'bcc_recruiter_id', pg.bcc_recruiter_id,
          'bcc_recruiter_display_name', pg.bcc_recruiter_display_name,
          'recruiter_mismatch', pg.recruiter_mismatch,
          'recruiter_pool_code', pg.recruiter_pool_code,
          'prev_month_workdays', pg.prev_month_workdays,
          'hc_workdays', pg.hc_workdays,
          'cn_workdays', pg.cn_workdays,
          'holiday_workdays', pg.holiday_workdays,
          'total_workdays', pg.total_workdays,
          'total_hours', pg.total_hours
        ) || pg_catalog.jsonb_build_object(
          'regular_day_100_h', pg.regular_day_100_h,
          'regular_night_130_h', pg.regular_night_130_h,
          'ot_day_150_h', pg.ot_day_150_h,
          'ot_night_150_h', pg.ot_night_150_h,
          'ot_night_200_h', pg.ot_night_200_h,
          'sunday_day_200_h', pg.sunday_day_200_h,
          'sunday_night_270_h', pg.sunday_night_270_h,
          'holiday_day_300_h', pg.holiday_day_300_h,
          'holiday_night_390_h', pg.holiday_night_390_h,
          'night_allowance_30_h', pg.night_allowance_30_h,
          'paid_leave_h', pg.paid_leave_h,
          'unpaid_leave_h', pg.unpaid_leave_h,
          'absent_h', pg.absent_h,
          'late_minutes', pg.late_minutes,
          'early_leave_minutes', pg.early_leave_minutes,
          'meal_count', pg.meal_count,
          'daily_breakdown_json', pg.daily_breakdown_json,
          'note_raw', pg.note_raw,
          'resolved_worker_id', pg.resolved_worker_id,
          'resolved_entry_id', pg.resolved_entry_id,
          'resolved_worker_code', pg.resolved_worker_code,
          'resolved_worker_name', pg.resolved_worker_name,
          'match_tier', pg.match_tier,
          'match_score', pg.match_score,
          'match_candidates_json', pg.match_candidates_json,
          'ai_match_candidates', pg.ai_match_candidates,
          'has_duplicate_name_in_project', pg.has_duplicate_name_in_project,
          'parse_issues', pg.parse_issues,
          'is_stale', pg.is_stale,
          'confirmed_by_app_user_id', pg.confirmed_by_app_user_id,
          'confirmed_at', public.project_hub__internal_iso_utc(pg.confirmed_at),
          'confirmation_state', pg.worker_confirmation_state,
          'worker_confirmed_at', public.project_hub__internal_iso_utc(pg.worker_confirmed_at),
          'dispute_request_id', pg.worker_dispute_request_id,
          'metrics', coalesce((
            select pg_catalog.jsonb_agg(
              pg_catalog.jsonb_build_object(
                'metric_code', m.metric_code,
                'business_month', m.business_month,
                'numeric_value', m.numeric_value,
                'unit', m.unit,
                'source_column', m.source_column
              )
              order by m.business_month asc, m.metric_code asc
            )
              from public.payroll_import_row_metrics m
             where m.row_id = pg.row_id
          ), '[]'::jsonb),
          'created_at', public.project_hub__internal_iso_utc(pg.created_at),
          'updated_at', public.project_hub__internal_iso_utc(pg.updated_at)
        )
        order by pg.sheet_name asc, pg.row_index asc
      )
      from paged pg
    ), '[]'::jsonb)
    into v_total, v_rows;

  return pg_catalog.jsonb_build_object(
    'total_count', coalesce(v_total, 0),
    'limit', v_limit,
    'offset', v_offset,
    'has_more', (v_offset + pg_catalog.jsonb_array_length(v_rows)) < coalesce(v_total, 0),
    'read_only', coalesce((v_scope->>'is_project_scoped_readonly')::boolean, false),
    'rows', v_rows
  );
end;
$function$;

revoke all on function public.workday_payroll_list_rows_v1(text, uuid, uuid, text, text, text, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_list_rows_v1(text, uuid, uuid, text, text, text, integer, integer)
  to service_role;

-- =============================================================================
-- SECTION 10: Owner Alignment ($owner_align$) & Fail-Closed $postcheck$
-- =============================================================================

do $owner_align$
declare
  v_owner_oid oid;
  v_owner name;
  v_owner_bypassrls boolean := false;
  v_obj record;
begin
  select c.relowner, r.rolname, (r.rolsuper or r.rolbypassrls)
    into v_owner_oid, v_owner, v_owner_bypassrls
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entries'::pg_catalog.regclass;

  if v_owner is null or v_owner_oid is null or not coalesce(v_owner_bypassrls, false) then
    raise exception 'MIGRATION_421_OWNER_LOOKUP_FAILED';
  end if;

  if not pg_catalog.pg_has_role(current_user, v_owner_oid, 'SET') then
    return;
  end if;

  for v_obj in
    select tbl
      from pg_catalog.unnest(array[
        'project_pay_periods',
        'project_pay_subperiods',
        'project_bcc_import_profiles'
      ]) as tbl
  loop
    if exists (
      select 1
        from pg_catalog.pg_class c
        join pg_catalog.pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public'
         and c.relname = v_obj.tbl
         and c.relowner is distinct from v_owner_oid
    ) then
      execute pg_catalog.format('alter table public.%I owner to %I', v_obj.tbl, v_owner);
    end if;
  end loop;

  for v_obj in
    select p.oid::regprocedure as sig
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proowner is distinct from v_owner_oid
       and p.proname in (
         'direct_entry_project_snapshot',
         'project_hub_update_pay_cycle_config_v1',
         'project_hub_get_project_detail_v1',
         'workday_payroll__internal_valid_weekdays',
         'workday_payroll__internal_guard_subperiod_bounds',
         'workday_payroll__internal_guard_parent_period_bounds',
         'workday_payroll__internal_seed_exact_recruiter_aliases',
         'workday_payroll__internal_batch_json',
         'workday_payroll__internal_recompute_batch_state',
         'workday_payroll__internal_pay_period_json',
         'workday_payroll__internal_bcc_profile_json',
         'workday_payroll_list_project_pay_periods_v1',
         'workday_payroll_upsert_project_pay_period_v1',
         'workday_payroll_upsert_project_pay_subperiods_v1',
         'workday_payroll_list_bcc_profiles_v1',
         'workday_payroll_upsert_bcc_profile_v1',
         'workday_payroll_list_recruiter_aliases_v1',
         'workday_payroll_resolve_recruiter_aliases_v1',
         'workday_payroll_upsert_recruiter_alias_v2',
         'workday_payroll_create_bcc_batch_v2',
         'workday_payroll_rematch_batch_v1',
         'workday_payroll_get_matching_context_v1',
         'workday_payroll_list_rows_v1'
       )
  loop
    execute pg_catalog.format('alter function %s owner to %I', v_obj.sig, v_owner);
  end loop;
end;
$owner_align$;

do $postcheck$
declare
  v_tbl text;
  v_rls boolean;
  v_force boolean;
  v_pol_count integer;
  v_fn text;
  v_has_grant boolean;
  v_has_svc_grant boolean;
  v_secdef boolean;
begin
  foreach v_tbl in array array[
    'project_pay_periods',
    'project_pay_subperiods',
    'project_bcc_import_profiles'
  ]
  loop
    select c.relrowsecurity, c.relforcerowsecurity,
           (select pg_catalog.count(*)::integer from pg_catalog.pg_policies pol
             where pol.schemaname = 'public' and pol.tablename = c.relname)
      into v_rls, v_force, v_pol_count
      from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relname = v_tbl
       and c.relkind = 'r';

    if not found or not coalesce(v_rls, false) or not coalesce(v_force, false) or coalesce(v_pol_count, 0) <> 0 then
      raise exception 'MIGRATION_421_RLS_POSTCHECK_FAILED: %', v_tbl;
    end if;

    if pg_catalog.has_table_privilege('public', ('public.' || v_tbl)::regclass, 'SELECT')
       or pg_catalog.has_table_privilege('anon', ('public.' || v_tbl)::regclass, 'SELECT')
       or pg_catalog.has_table_privilege('authenticated', ('public.' || v_tbl)::regclass, 'SELECT')
       or pg_catalog.has_table_privilege('service_role', ('public.' || v_tbl)::regclass, 'SELECT') then
      raise exception 'MIGRATION_421_TABLE_ACL_POSTCHECK_FAILED: %', v_tbl;
    end if;
  end loop;

  foreach v_fn in array array[
    'workday_payroll__internal_valid_weekdays(smallint[])',
    'workday_payroll__internal_guard_subperiod_bounds()',
    'workday_payroll__internal_guard_parent_period_bounds()',
    'workday_payroll__internal_seed_exact_recruiter_aliases()',
    'workday_payroll__internal_pay_period_json(project_pay_periods)',
    'workday_payroll__internal_bcc_profile_json(project_bcc_import_profiles)'
  ]
  loop
    select exists (
      select 1
        from pg_catalog.unnest(array['public', 'anon', 'authenticated', 'service_role']) as r
       where pg_catalog.has_function_privilege(r, ('public.' || v_fn)::regprocedure, 'EXECUTE')
    ) into v_has_grant;

    if v_has_grant then
      raise exception 'MIGRATION_421_INTERNAL_GRANT_POSTCHECK_FAILED: %', v_fn;
    end if;
  end loop;

  foreach v_fn in array array[
    'project_hub_update_pay_cycle_config_v1(uuid,uuid,text,integer,text,smallint,text,smallint,smallint,boolean,smallint,smallint[],smallint[],text,text)',
    'workday_payroll_list_project_pay_periods_v1(text,uuid,text,text,text,text)',
    'workday_payroll_upsert_project_pay_period_v1(text,uuid,text,text,text,date,date,text,boolean,uuid)',
    'workday_payroll_upsert_project_pay_subperiods_v1(text,uuid,uuid,jsonb)',
    'workday_payroll_list_bcc_profiles_v1(text,uuid,text,text,boolean)',
    'workday_payroll_upsert_bcc_profile_v1(text,uuid,uuid,text,text,text,text,jsonb,boolean,boolean)',
    'workday_payroll_resolve_recruiter_aliases_v1(text,uuid,text[],text,boolean)',
    'workday_payroll_upsert_recruiter_alias_v2(text,uuid,uuid,text,text,uuid,uuid,text,text,text,boolean)',
    'workday_payroll_create_bcc_batch_v2(text,uuid,uuid,uuid,text,uuid,text,text,text,bigint,text,text,text,jsonb,jsonb)'
  ]
  loop
    select p.prosecdef
      into v_secdef
      from pg_catalog.pg_proc p
     where p.oid = ('public.' || v_fn)::regprocedure;

    if not coalesce(v_secdef, false) then
      raise exception 'MIGRATION_421_RPC_SECDEF_POSTCHECK_FAILED: %', v_fn;
    end if;

    select exists (
      select 1
        from pg_catalog.unnest(array['public', 'anon', 'authenticated']) as r
       where pg_catalog.has_function_privilege(r, ('public.' || v_fn)::regprocedure, 'EXECUTE')
    ) into v_has_grant;

    v_has_svc_grant := pg_catalog.has_function_privilege('service_role', ('public.' || v_fn)::regprocedure, 'EXECUTE');

    if v_has_grant or not v_has_svc_grant then
      raise exception 'MIGRATION_421_RPC_ACL_POSTCHECK_FAILED: %', v_fn;
    end if;
  end loop;
end;
$postcheck$;

commit;

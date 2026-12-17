-- =============================================================================
-- Migration #366: Branch 360 Phase 1 Foundation — Profile, HO, Branch Leaders,
--                 Default Warehouses, Company Attachments, Append-Only Events,
--                 3-Tier Self-Authorizing RPCs & SQL Column Slicing
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Extend public.attendance_branches In-Place (100% Backward-Compat)
--            NOTE: ZERO new column grants to bot_reporting_owner (preserves
--            strict 4-column isolation from 20261214153000).
-- =============================================================================

alter table public.attendance_branches
  add column if not exists branch_kind text not null default 'BRANCH',
  add column if not exists lifecycle_status text not null default 'ACTIVE',
  add column if not exists province_id uuid null
    references public.administrative_provinces(province_id) on delete restrict,
  add column if not exists phone text not null default '',
  add column if not exists email text not null default '',
  add column if not exists geofence_radius_meters integer not null default 200,
  add column if not exists opened_on date null,
  add column if not exists closed_on date null,
  add column if not exists operational_notes text not null default '',
  add column if not exists lease_landlord_name text null,
  add column if not exists lease_landlord_phone text null,
  add column if not exists lease_area_sqm numeric(10,2) null,
  add column if not exists lease_monthly_rent_vnd bigint null,
  add column if not exists lease_deposit_vnd bigint null,
  add column if not exists lease_start_date date null,
  add column if not exists lease_end_date date null,
  add column if not exists lease_payment_day smallint null,
  add column if not exists created_by_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict;

update public.attendance_branches
   set lifecycle_status = case when active then 'ACTIVE' else 'PAUSED' end,
       created_by_user_id = coalesce(created_by_user_id, updated_by_user_id);

alter table public.attendance_branches
  drop constraint if exists attendance_branches_branch_kind_chk,
  drop constraint if exists attendance_branches_lifecycle_status_chk,
  drop constraint if exists attendance_branches_phone_chk,
  drop constraint if exists attendance_branches_email_chk,
  drop constraint if exists attendance_branches_geofence_radius_chk,
  drop constraint if exists attendance_branches_closed_on_chk,
  drop constraint if exists attendance_branches_operational_notes_chk,
  drop constraint if exists attendance_branches_lease_landlord_name_chk,
  drop constraint if exists attendance_branches_lease_landlord_phone_chk,
  drop constraint if exists attendance_branches_lease_area_sqm_chk,
  drop constraint if exists attendance_branches_lease_monthly_rent_chk,
  drop constraint if exists attendance_branches_lease_deposit_chk,
  drop constraint if exists attendance_branches_lease_end_date_chk,
  drop constraint if exists attendance_branches_lease_payment_day_chk;

alter table public.attendance_branches
  add constraint attendance_branches_branch_kind_chk
    check (branch_kind in ('HO', 'BRANCH')),
  add constraint attendance_branches_lifecycle_status_chk
    check (lifecycle_status in ('PREPARING', 'ACTIVE', 'PAUSED', 'CLOSED')),
  add constraint attendance_branches_phone_chk
    check (pg_catalog.length(phone) <= 32 and phone !~ '[\x00-\x1F\x7F]'),
  add constraint attendance_branches_email_chk
    check (pg_catalog.length(email) <= 160 and email !~ '[\x00-\x1F\x7F]'),
  add constraint attendance_branches_geofence_radius_chk
    check (geofence_radius_meters between 50 and 2000),
  add constraint attendance_branches_closed_on_chk
    check (closed_on is null or opened_on is null or closed_on >= opened_on),
  add constraint attendance_branches_operational_notes_chk
    check (pg_catalog.length(operational_notes) <= 4000),
  add constraint attendance_branches_lease_landlord_name_chk
    check (lease_landlord_name is null or pg_catalog.length(lease_landlord_name) <= 256),
  add constraint attendance_branches_lease_landlord_phone_chk
    check (lease_landlord_phone is null or pg_catalog.length(lease_landlord_phone) <= 32),
  add constraint attendance_branches_lease_area_sqm_chk
    check (lease_area_sqm is null or (lease_area_sqm > 0 and lease_area_sqm <= 1000000)),
  add constraint attendance_branches_lease_monthly_rent_chk
    check (lease_monthly_rent_vnd is null or (lease_monthly_rent_vnd >= 0 and lease_monthly_rent_vnd <= 100000000000)),
  add constraint attendance_branches_lease_deposit_chk
    check (lease_deposit_vnd is null or (lease_deposit_vnd >= 0 and lease_deposit_vnd <= 100000000000)),
  add constraint attendance_branches_lease_end_date_chk
    check (lease_end_date is null or lease_start_date is null or lease_end_date >= lease_start_date),
  add constraint attendance_branches_lease_payment_day_chk
    check (lease_payment_day is null or lease_payment_day between 1 and 31);

create unique index if not exists attendance_branches_single_ho_uidx
  on public.attendance_branches (branch_kind)
  where branch_kind = 'HO';

create index if not exists attendance_branches_kind_lifecycle_idx
  on public.attendance_branches (branch_kind, lifecycle_status, branch_code);

create index if not exists attendance_branches_province_id_idx
  on public.attendance_branches (province_id)
  where province_id is not null;

-- =============================================================================
-- SECTION 2: New Branch 360 Tables & Project Branch Link Column
--            (ENABLE + FORCE RLS, ZERO table grants)
-- =============================================================================

create table public.branch_manager_assignments (
  assignment_id uuid primary key default gen_random_uuid(),
  branch_id uuid not null
    references public.attendance_branches(branch_id) on delete restrict,
  app_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  role_kind text not null
    check (role_kind in ('MANAGER', 'CUSTODIAN')),
  valid_from date not null,
  valid_to date null
    check (valid_to is null or valid_to >= valid_from),
  note text not null default ''
    check (pg_catalog.length(note) <= 1000),
  assigned_by_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  revoked_by_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  revoked_at timestamptz null,
  revoke_reason text null
    check (revoke_reason is null or pg_catalog.length(revoke_reason) <= 1000),
  version integer not null default 1
    check (version >= 1),
  idempotency_key uuid not null unique,
  request_fingerprint text not null
    check (request_fingerprint ~ '^[0-9a-f]{64}$'),
  revoke_idempotency_key uuid null unique,
  revoke_request_fingerprint text null
    check (revoke_request_fingerprint is null or revoke_request_fingerprint ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp()
);

create unique index branch_manager_assignments_open_manager_uidx
  on public.branch_manager_assignments (branch_id)
  where role_kind = 'MANAGER' and valid_to is null and revoked_at is null;

create unique index branch_manager_assignments_open_role_user_uidx
  on public.branch_manager_assignments (branch_id, app_user_id, role_kind)
  where valid_to is null and revoked_at is null;

create index branch_manager_assignments_branch_dates_idx
  on public.branch_manager_assignments (branch_id, role_kind, valid_from desc);

create index branch_manager_assignments_user_dates_idx
  on public.branch_manager_assignments (app_user_id, valid_from desc);

create or replace function public.branch__internal_manager_assignment_no_overlap()
returns trigger
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_new_range daterange;
begin
  if new.valid_to is not null and new.valid_to < new.valid_from then
    raise exception 'BRANCH_INPUT_INVALID' using errcode = '22023';
  end if;

  -- When a row is revoked, its active tenure ended prior to the revocation date
  -- (half-open '[)'), allowing an immediate same-day replacement assignment while
  -- still blocking backdated historical overlaps. Non-revoked rows use closed '[]'.
  v_new_range := case
    when new.revoked_at is not null and new.valid_to is not null then
      pg_catalog.daterange(new.valid_from, new.valid_to, '[)')
    else
      pg_catalog.daterange(new.valid_from, coalesce(new.valid_to, 'infinity'::date), '[]')
  end;

  if new.role_kind = 'MANAGER' and not pg_catalog.isempty(v_new_range) then
    if exists (
      select 1
        from public.branch_manager_assignments a
       where a.branch_id = new.branch_id
         and a.role_kind = 'MANAGER'
         and a.assignment_id <> new.assignment_id
         and (
           case
             when a.revoked_at is not null and a.valid_to is not null then
               pg_catalog.daterange(a.valid_from, a.valid_to, '[)')
             else
               pg_catalog.daterange(a.valid_from, coalesce(a.valid_to, 'infinity'::date), '[]')
           end
         ) && v_new_range
    ) then
      raise exception 'BRANCH_MANAGER_INTERVAL_OVERLAP' using errcode = 'PT409';
    end if;
  end if;

  if not pg_catalog.isempty(v_new_range) and exists (
    select 1
      from public.branch_manager_assignments a
     where a.branch_id = new.branch_id
       and a.app_user_id = new.app_user_id
       and a.role_kind = new.role_kind
       and a.assignment_id <> new.assignment_id
       and (
         case
           when a.revoked_at is not null and a.valid_to is not null then
             pg_catalog.daterange(a.valid_from, a.valid_to, '[)')
           else
             pg_catalog.daterange(a.valid_from, coalesce(a.valid_to, 'infinity'::date), '[]')
         end
       ) && v_new_range
  ) then
    raise exception 'BRANCH_MANAGER_INTERVAL_OVERLAP' using errcode = 'PT409';
  end if;

  return new;
end;
$function$;

revoke all on function public.branch__internal_manager_assignment_no_overlap()
  from public, anon, authenticated, service_role;

create trigger branch_manager_assignments_no_overlap_trg
  before insert or update on public.branch_manager_assignments
  for each row
  execute function public.branch__internal_manager_assignment_no_overlap();

alter table public.branch_manager_assignments enable row level security;
alter table public.branch_manager_assignments force row level security;
revoke all on table public.branch_manager_assignments
  from public, anon, authenticated, service_role;

create table public.branch_warehouses (
  warehouse_id uuid primary key default gen_random_uuid(),
  branch_id uuid not null
    references public.attendance_branches(branch_id) on delete restrict,
  warehouse_code text not null unique
    check (warehouse_code ~ '^[A-Z0-9][A-Z0-9._:-]{1,63}$'),
  display_name text not null
    check (display_name = pg_catalog.btrim(display_name) and pg_catalog.length(display_name) between 1 and 256),
  warehouse_kind text not null default 'PHYSICAL'
    check (warehouse_kind in ('PHYSICAL', 'DIGITAL', 'MIXED')),
  is_default boolean not null default false,
  custodian_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  address_or_location text not null default ''
    check (pg_catalog.length(address_or_location) <= 500),
  notes text not null default ''
    check (pg_catalog.length(notes) <= 2000),
  active boolean not null default true,
  version integer not null default 1
    check (version >= 1),
  idempotency_key uuid null unique,
  request_fingerprint text null
    check (request_fingerprint is null or request_fingerprint ~ '^[0-9a-f]{64}$'),
  created_by_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  updated_by_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint branch_warehouses_default_active_chk check (not is_default or active = true)
);

create index branch_warehouses_branch_idx
  on public.branch_warehouses (branch_id, is_default desc, warehouse_code asc);

alter table public.branch_warehouses enable row level security;
alter table public.branch_warehouses force row level security;
revoke all on table public.branch_warehouses
  from public, anon, authenticated, service_role;

create table public.company_attachments (
  attachment_id uuid primary key default gen_random_uuid(),
  owner_kind text not null
    check (owner_kind in ('BRANCH', 'ASSET')),
  owner_id uuid not null,
  category text not null default 'GENERAL'
    check (category in ('EXTERIOR_PHOTO', 'INTERIOR_PHOTO', 'LEASE_CONTRACT', 'BUSINESS_LICENSE', 'FIRE_SAFETY', 'HANDOVER_DOC', 'INVOICE', 'GENERAL')),
  title text not null default ''
    check (pg_catalog.length(title) <= 256),
  file_name text not null
    check (pg_catalog.length(file_name) between 1 and 256),
  storage_key text not null unique
    check (pg_catalog.length(storage_key) between 1 and 512),
  mime_type text not null
    check (mime_type in ('image/webp', 'application/pdf')),
  byte_size integer not null
    check (byte_size > 0 and byte_size <= 15728640),
  sha256 text not null
    check (sha256 ~ '^[0-9a-f]{64}$'),
  uploaded_by_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  idempotency_key uuid null unique,
  deleted_at timestamptz null,
  deleted_by_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  created_at timestamptz not null default pg_catalog.clock_timestamp()
);

create index company_attachments_owner_active_idx
  on public.company_attachments (owner_kind, owner_id, created_at desc)
  where deleted_at is null;

alter table public.company_attachments enable row level security;
alter table public.company_attachments force row level security;
revoke all on table public.company_attachments
  from public, anon, authenticated, service_role;

create table public.branch_events (
  event_id uuid primary key default gen_random_uuid(),
  branch_id uuid not null
    references public.attendance_branches(branch_id) on delete restrict,
  event_kind text not null
    check (event_kind in (
      'BRANCH_CREATED',
      'BRANCH_UPDATED',
      'NOTES_UPDATED',
      'LEASE_UPDATED',
      'MANAGER_ASSIGNED',
      'MANAGER_REVOKED',
      'STAFF_ASSIGNED',
      'STAFF_UNASSIGNED',
      'WAREHOUSE_CREATED',
      'WAREHOUSE_UPDATED',
      'PROJECT_LINKED',
      'PROJECT_UNLINKED',
      'ATTACHMENT_ADDED',
      'ATTACHMENT_DELETED'
    )),
  summary text not null
    check (pg_catalog.length(summary) between 1 and 1000),
  payload_json jsonb not null default '{}'::jsonb,
  actor_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  occurred_at timestamptz not null default pg_catalog.clock_timestamp()
);

create index branch_events_branch_occurred_idx
  on public.branch_events (branch_id, occurred_at desc, event_id desc);

create trigger branch_events_immutable_guard
  before update or delete on public.branch_events
  for each row
  execute function public.attendance__internal_immutable_guard();

alter table public.branch_events enable row level security;
alter table public.branch_events force row level security;
revoke all on table public.branch_events
  from public, anon, authenticated, service_role;

create table public.branch_mutation_idempotency (
  idempotency_key uuid primary key,
  operation_kind text not null
    check (pg_catalog.length(operation_kind) between 1 and 64),
  actor_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  request_fingerprint text not null
    check (request_fingerprint ~ '^[0-9a-f]{64}$'),
  response_json jsonb not null,
  created_at timestamptz not null default pg_catalog.clock_timestamp()
);

alter table public.branch_mutation_idempotency enable row level security;
alter table public.branch_mutation_idempotency force row level security;
revoke all on table public.branch_mutation_idempotency
  from public, anon, authenticated, service_role;

alter table public.direct_entry_projects
  add column if not exists branch_id uuid null
    references public.attendance_branches(branch_id) on delete restrict;

create index if not exists direct_entry_projects_branch_id_idx
  on public.direct_entry_projects (branch_id)
  where branch_id is not null;

-- =============================================================================
-- SECTION 3: Internal Helpers (public.branch__internal_*, ZERO execute grants)
-- =============================================================================

create or replace function public.branch__internal_iso_utc(
  p_ts timestamptz
)
returns text
language sql
immutable
security definer
set search_path = pg_catalog, public
as $function$
  select case
    when p_ts is null then null
    else pg_catalog.to_char(p_ts at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  end;
$function$;

revoke all on function public.branch__internal_iso_utc(timestamp with time zone)
  from public, anon, authenticated, service_role;

create or replace function public.branch__internal_person_summary(
  p_app_user_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_display_name text;
  v_personnel_code text;
  v_phone text := null;
begin
  if p_app_user_id is null then
    return null;
  end if;

  select ident.employee_display_name, ident.personnel_code
    into v_display_name, v_personnel_code
    from public.attendance__internal_resolve_employee_identity(p_app_user_id) ident;

  select nullif(pg_catalog.btrim(op.phone), '')
    into v_phone
    from public.organization_account_person_links apl
    join public.organization_persons op
      on op.person_id = apl.person_id
   where apl.app_user_id = p_app_user_id
     and apl.ended_at is null
     and apl.started_at <= v_now
   order by apl.started_at desc, apl.link_id desc
   limit 1;

  return pg_catalog.jsonb_build_object(
    'app_user_id', p_app_user_id,
    'display_name', coalesce(nullif(pg_catalog.btrim(v_display_name), ''), 'Chưa cập nhật họ tên'),
    'personnel_code', v_personnel_code,
    'phone', v_phone
  );
end;
$function$;

revoke all on function public.branch__internal_person_summary(uuid)
  from public, anon, authenticated, service_role;

create or replace function public.branch__internal_ensure_default_warehouses(
  p_branch_id uuid,
  p_actor_user_id uuid
)
returns void
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_branch public.attendance_branches%rowtype;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_code text;
  v_name text;
begin
  select b.*
    into v_branch
    from public.attendance_branches b
   where b.branch_id = p_branch_id;

  if not found or p_actor_user_id is null then
    return;
  end if;

  if v_branch.branch_kind = 'HO' then
    insert into public.branch_warehouses (
      branch_id,
      warehouse_code,
      display_name,
      warehouse_kind,
      is_default,
      active,
      version,
      created_by_user_id,
      updated_by_user_id,
      created_at,
      updated_at
    )
    values
      (
        v_branch.branch_id,
        'KHO-HO',
        'Kho Trụ sở chính (HO)',
        'PHYSICAL',
        true,
        true,
        1,
        p_actor_user_id,
        p_actor_user_id,
        v_now,
        v_now
      ),
      (
        v_branch.branch_id,
        'KHO-SO-HO',
        'Kho Tài sản số & Bản quyền dùng chung (HO)',
        'DIGITAL',
        true,
        true,
        1,
        p_actor_user_id,
        p_actor_user_id,
        v_now,
        v_now
      )
    on conflict (warehouse_code) do nothing;
  else
    if not exists (
      select 1
        from public.branch_warehouses w
       where w.branch_id = v_branch.branch_id
         and w.is_default = true
    ) then
      v_code := 'KHO-' || pg_catalog.left(v_branch.branch_code, 60);
      if exists (
        select 1
          from public.branch_warehouses w
         where w.warehouse_code = v_code
      ) then
        v_code := 'KHO-' || pg_catalog.left(v_branch.branch_code, 51) || '-' || pg_catalog.upper(pg_catalog.substr(v_branch.branch_id::text, 1, 8));
      end if;
      v_name := pg_catalog.btrim('Kho ' || pg_catalog.left(v_branch.display_name, 250));

      insert into public.branch_warehouses (
        branch_id,
        warehouse_code,
        display_name,
        warehouse_kind,
        is_default,
        active,
        version,
        created_by_user_id,
        updated_by_user_id,
        created_at,
        updated_at
      )
      values (
        v_branch.branch_id,
        v_code,
        v_name,
        'PHYSICAL',
        true,
        true,
        1,
        p_actor_user_id,
        p_actor_user_id,
        v_now,
        v_now
      )
      on conflict (warehouse_code) do nothing;
    end if;
  end if;
end;
$function$;

revoke all on function public.branch__internal_ensure_default_warehouses(uuid, uuid)
  from public, anon, authenticated, service_role;

create or replace function public.branch__internal_actor_access(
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
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today_vn date := coalesce(
    nullif(pg_catalog.current_setting('direct_entry.test_authorization_date', true), '')::date,
    (v_now at time zone 'Asia/Ho_Chi_Minh')::date
  );
  v_user public.direct_entry_app_users%rowtype;
  v_is_admin_or_bod boolean := false;
  v_is_hr_operator boolean := false;
  v_is_finance_viewer boolean := false;
  v_managed_branch_ids uuid[] := array[]::uuid[];
  v_tier text := 'STAFF_DIRECTORY';
begin
  if p_auth_subject is null or p_app_user_id is null then
    raise exception 'BRANCH_FORBIDDEN' using errcode = '42501';
  end if;

  select u.*
    into v_user
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id
     and u.auth_subject = p_auth_subject;

  if not found
     or v_user.enabled is distinct from true
     or public.partner__internal_is_partner_app_user(p_app_user_id)
     or public.worker_account__internal_is_worker_app_user(p_app_user_id)
     or exists (select 1 from public.partner_accounts pa where pa.app_user_id = p_app_user_id)
     or exists (select 1 from public.worker_accounts wa where wa.app_user_id = p_app_user_id)
     or public.direct_entry_authz__internal_is_external_account(p_app_user_id)
     or public.attendance__internal_is_non_employee_account(p_app_user_id, v_now)
     or public.attendance__internal_is_person_inactive_as_of(p_app_user_id, v_now) then
    raise exception 'BRANCH_FORBIDDEN' using errcode = '42501';
  end if;

  begin
    perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
  exception
    when sqlstate '42501' then
      raise exception 'BRANCH_FORBIDDEN' using errcode = '42501';
  end;

  v_is_admin_or_bod := (
    public.crm__internal_is_full_admin(p_app_user_id)
    or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_privileged_edit', 'ALL', null)
    or (
      public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'report_analytics_view', 'ALL', null)
      and public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'report_view', 'ALL', null)
    )
    or public.direct_entry_authz__internal_group_has_module_role(p_app_user_id, 'approvals', 'APPROVAL_BOD_APPROVER')
    or public.direct_entry_authz__internal_group_has_module_role(p_app_user_id, 'leave', 'LEAVE_ADMIN_BOD_APPROVER')
    or public.direct_entry_authz__internal_group_has_module_role(p_app_user_id, 'crm', 'CRM_BOD_VIEWER')
  );

  v_is_hr_operator := public.direct_entry_authz__internal_group_has_module_role(
    p_app_user_id, 'leave', 'HR_LEAVE_OPERATOR'
  );

  v_is_finance_viewer := (
    public.direct_entry_authz__internal_group_has_module_role(p_app_user_id, 'approvals', 'APPROVAL_FINANCE_REVIEWER')
    or public.direct_entry_authz__internal_group_has_module_role(p_app_user_id, 'vendor_finance', 'GLOBAL_RECONCILER')
    or public.direct_entry_authz__internal_group_has_module_role(p_app_user_id, 'vendor_finance', 'GLOBAL_VIEWER')
  );

  select coalesce(pg_catalog.array_agg(distinct a.branch_id order by a.branch_id), array[]::uuid[])
    into v_managed_branch_ids
    from public.branch_manager_assignments a
   where a.app_user_id = p_app_user_id
     and a.role_kind in ('MANAGER', 'CUSTODIAN')
     and a.revoked_at is null
     and a.valid_from <= v_today_vn
     and (a.valid_to is null or v_today_vn <= a.valid_to);

  if v_is_admin_or_bod then
    v_tier := 'EXECUTIVE';
  elsif v_is_hr_operator then
    v_tier := 'HR_OPERATOR';
  elsif v_is_finance_viewer then
    v_tier := 'FINANCE';
  elsif coalesce(pg_catalog.cardinality(v_managed_branch_ids), 0) > 0 then
    v_tier := 'BRANCH_MANAGER';
  else
    v_tier := 'STAFF_DIRECTORY';
  end if;

  return pg_catalog.jsonb_build_object(
    'is_admin_or_bod', v_is_admin_or_bod,
    'is_hr_operator', v_is_hr_operator,
    'is_finance_viewer', v_is_finance_viewer,
    'can_view_lease', (v_is_admin_or_bod or v_is_finance_viewer),
    'managed_branch_ids', pg_catalog.to_jsonb(v_managed_branch_ids),
    'tier', v_tier,
    'today_vn', v_today_vn::text
  );
end;
$function$;

revoke all on function public.branch__internal_actor_access(uuid, uuid)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 4: PGlite-Safe Seed of HO Branch & Default Warehouses
--            (Runs ONLY when direct_entry_app_users has >= 1 row so empty
--            CI PGlite instances keep 0 branches/0 HQ as expected by legacy tests)
-- =============================================================================

do $seed_branch_360_ho_and_warehouses$
declare
  v_seed_actor_id uuid := null;
  v_hq_lat double precision := null;
  v_hq_lon double precision := null;
  v_ho_branch_id uuid := null;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_rec record;
begin
  select h.configured_by_user_id, h.latitude, h.longitude
    into v_seed_actor_id, v_hq_lat, v_hq_lon
    from public.attendance_hq_location_revisions h
   order by h.effective_from desc, h.version desc
   limit 1;

  if v_seed_actor_id is null then
    select u.app_user_id
      into v_seed_actor_id
      from public.direct_entry_app_users u
     order by u.enabled desc, u.app_user_id asc
     limit 1;
  end if;

  if v_seed_actor_id is null then
    return;
  end if;

  select b.branch_id
    into v_ho_branch_id
    from public.attendance_branches b
   where b.branch_kind = 'HO'
   limit 1;

  if v_ho_branch_id is null then
    select b.branch_id
      into v_ho_branch_id
      from public.attendance_branches b
     where b.branch_code = 'HO'
     limit 1;

    if v_ho_branch_id is not null then
      update public.attendance_branches
         set branch_kind = 'HO',
             lifecycle_status = 'ACTIVE',
             active = true,
             latitude = coalesce(v_hq_lat, latitude),
             longitude = coalesce(v_hq_lon, longitude),
             created_by_user_id = coalesce(created_by_user_id, updated_by_user_id, v_seed_actor_id)
       where branch_id = v_ho_branch_id;
    else
      insert into public.attendance_branches (
        branch_code,
        display_name,
        branch_kind,
        lifecycle_status,
        address,
        latitude,
        longitude,
        active,
        version,
        created_at,
        updated_at,
        created_by_user_id,
        updated_by_user_id
      )
      values (
        'HO',
        'Trụ sở chính (HO)',
        'HO',
        'ACTIVE',
        '',
        v_hq_lat,
        v_hq_lon,
        true,
        1,
        v_now,
        v_now,
        v_seed_actor_id,
        v_seed_actor_id
      )
      returning branch_id into v_ho_branch_id;

      insert into public.attendance_branch_revisions (
        branch_id,
        version,
        action,
        branch_code,
        display_name,
        address,
        latitude,
        longitude,
        active,
        effective_from,
        actor_user_id,
        idempotency_key,
        request_fingerprint
      )
      values (
        v_ho_branch_id,
        1,
        'CREATE',
        'HO',
        'Trụ sở chính (HO)',
        '',
        v_hq_lat,
        v_hq_lon,
        true,
        v_now,
        v_seed_actor_id,
        gen_random_uuid(),
        pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to('branch_360_seed_ho_v1', 'UTF8')), 'hex')
      );
    end if;
  end if;

  for v_rec in
    select b.branch_id,
           coalesce(b.created_by_user_id, b.updated_by_user_id, v_seed_actor_id) as actor_id
      from public.attendance_branches b
  loop
    perform public.branch__internal_ensure_default_warehouses(v_rec.branch_id, v_rec.actor_id);
  end loop;
end
$seed_branch_360_ho_and_warehouses$;

-- =============================================================================
-- SECTION 5: Updated Legacy Attendance RPCs (100% Backward-Compatible)
-- =============================================================================

-- 5.1 public.attendance_list_branches_admin (from 20261121090000:2920)
--     Filters b.branch_kind = 'BRANCH' so legacy /admin/attendance/config
--     ("Chi nhanh ngoai tru so") never includes the HO row.
create or replace function public.attendance_list_branches_admin(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_include_inactive boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_can_manage boolean;
  v_include_inactive boolean := coalesce(p_include_inactive, true);
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today_vn date := (v_now at time zone 'Asia/Ho_Chi_Minh')::date;
  v_branches jsonb;
  v_assignments jsonb;
  v_employee_options jsonb;
begin
  v_can_manage := public.attendance__internal_assert_report_reader(
    p_auth_subject,
    p_app_user_id
  );

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'branch_id', b.branch_id,
        'branch_code', b.branch_code,
        'display_name', b.display_name,
        'address', b.address,
        'latitude', b.latitude,
        'longitude', b.longitude,
        'active', b.active,
        'version', b.version,
        'active_assignment_count', coalesce(cnt.active_count, 0),
        'created_at', b.created_at,
        'updated_at', b.updated_at,
        'updated_by_display_name', coalesce(ident.employee_display_name, u.display_name)
      )
      order by b.branch_code asc, b.branch_id asc
    ),
    '[]'::jsonb
  )
    into v_branches
  from public.attendance_branches b
  join public.direct_entry_app_users u
    on u.app_user_id = b.updated_by_user_id
  left join lateral public.attendance__internal_resolve_employee_identity(u.app_user_id) ident on true
  left join lateral (
    select count(*)::integer as active_count
    from public.attendance_branch_assignments a
    where a.branch_id = b.branch_id
      and a.valid_from <= v_today_vn
      and (a.valid_to is null or v_today_vn <= a.valid_to)
  ) cnt on true
  where b.branch_kind = 'BRANCH'
    and (v_include_inactive or b.active = true);

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'assignment_id', a.assignment_id,
        'app_user_id', a.app_user_id,
        'employee_display_name', ident.employee_display_name,
        'personnel_code', ident.personnel_code,
        'branch_id', a.branch_id,
        'branch_code', b.branch_code,
        'branch_name', b.display_name,
        'valid_from', a.valid_from,
        'valid_to', a.valid_to,
        'effective', (
          a.valid_from <= v_today_vn
          and (a.valid_to is null or v_today_vn <= a.valid_to)
          and b.active = true
        ),
        'version', a.version,
        'created_at', a.created_at,
        'updated_at', a.updated_at
      )
      order by
        (a.valid_to is null) desc,
        a.valid_from desc,
        lower(ident.employee_display_name) asc,
        a.assignment_id asc
    ),
    '[]'::jsonb
  )
    into v_assignments
  from public.attendance_branch_assignments a
  join public.attendance_branches b
    on b.branch_id = a.branch_id
  join public.direct_entry_app_users emp
    on emp.app_user_id = a.app_user_id
  cross join lateral public.attendance__internal_resolve_employee_identity(emp.app_user_id) ident
  where (v_include_inactive or a.valid_to is null);

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'app_user_id', u.app_user_id,
        'display_name', ident.employee_display_name,
        'personnel_code', ident.personnel_code,
        'enabled', u.enabled
      )
      order by lower(ident.employee_display_name) asc, u.app_user_id asc
    ),
    '[]'::jsonb
  )
    into v_employee_options
  from public.direct_entry_app_users u
  cross join lateral public.attendance__internal_resolve_employee_identity(u.app_user_id) ident
  where u.enabled = true
    and not public.attendance__internal_is_non_employee_account(u.app_user_id, v_now)
    and not public.attendance__internal_is_person_inactive_as_of(u.app_user_id, v_now);

  return jsonb_build_object(
    'viewer', jsonb_build_object(
      'can_manage_branches', v_can_manage
    ),
    'business_date', v_today_vn,
    'include_inactive', v_include_inactive,
    'branches', v_branches,
    'assignments', v_assignments,
    'employee_options', v_employee_options
  );
end;
$$;

revoke all on function public.attendance_list_branches_admin(uuid, uuid, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.attendance_list_branches_admin(uuid, uuid, boolean)
  to service_role;

-- 5.2 public.attendance_set_hq_location (from 20261023223000:450)
--     Auto-syncs coordinates onto the HO row in public.attendance_branches
--     (creating HO + KHO-HO + KHO-SO-HO if not yet present).
create or replace function public.attendance_set_hq_location(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_latitude double precision,
  p_longitude double precision,
  p_expected_version integer,
  p_idempotency_key uuid,
  p_request_fingerprint text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_existing public.attendance_hq_location_revisions%rowtype;
  v_current public.attendance_hq_location_revisions%rowtype;
  v_inserted public.attendance_hq_location_revisions%rowtype;
  v_ho_branch public.attendance_branches%rowtype;
  v_actor_display_name text;
  v_effective_from timestamp with time zone;
begin
  perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);

  if p_idempotency_key is null
     or p_request_fingerprint is null
     or p_request_fingerprint !~ '^[0-9a-f]{64}$'
     or p_expected_version is null
     or p_expected_version < 0
     or p_latitude is null
     or p_longitude is null
     or p_latitude in ('NaN'::double precision, 'Infinity'::double precision, '-Infinity'::double precision)
     or p_longitude in ('NaN'::double precision, 'Infinity'::double precision, '-Infinity'::double precision)
     or p_latitude < -90.0 or p_latitude > 90.0
     or p_longitude < -180.0 or p_longitude > 180.0 then
    raise exception 'ATTENDANCE_HQ_COORDINATES_INVALID' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('attendance_hq_location', 0)
  );

  select u.display_name
    into v_actor_display_name
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id;

  select h.*
    into v_existing
    from public.attendance_hq_location_revisions h
   where h.configured_by_user_id = p_app_user_id
     and h.idempotency_key = p_idempotency_key;

  if found then
    if v_existing.request_fingerprint <> p_request_fingerprint then
      raise exception 'IDEMPOTENCY_CONFLICT' using errcode = '23505';
    end if;

    return jsonb_build_object(
      'replayed', true,
      'hq', jsonb_build_object(
        'version', v_existing.version,
        'latitude', v_existing.latitude,
        'longitude', v_existing.longitude,
        'effective_from', pg_catalog.to_char(v_existing.effective_from at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'effective_from_local', pg_catalog.to_char(v_existing.effective_from at time zone 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD HH24:MI:SS'),
        'configured_by_display_name', v_actor_display_name
      )
    );
  end if;

  select h.*
    into v_current
    from public.attendance_hq_location_revisions h
   order by h.version desc
   limit 1;

  if coalesce(v_current.version, 0) <> p_expected_version then
    raise exception 'ATTENDANCE_HQ_VERSION_CONFLICT' using errcode = '40001';
  end if;

  v_effective_from := greatest(
    pg_catalog.clock_timestamp(),
    coalesce(v_current.effective_from + interval '1 microsecond', '-infinity'::timestamp with time zone)
  );

  insert into public.attendance_hq_location_revisions (
    version,
    latitude,
    longitude,
    effective_from,
    configured_by_user_id,
    idempotency_key,
    request_fingerprint
  )
  values (
    coalesce(v_current.version, 0) + 1,
    p_latitude,
    p_longitude,
    v_effective_from,
    p_app_user_id,
    p_idempotency_key,
    p_request_fingerprint
  )
  returning * into v_inserted;

  -- Bidirectional sync -> HO row in public.attendance_branches
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('attendance_branches_write'),
    0
  );

  select b.*
    into v_ho_branch
    from public.attendance_branches b
   where b.branch_kind = 'HO'
   for update;

  if not found then
    insert into public.attendance_branches (
      branch_code,
      display_name,
      branch_kind,
      lifecycle_status,
      address,
      latitude,
      longitude,
      active,
      version,
      created_at,
      updated_at,
      created_by_user_id,
      updated_by_user_id
    )
    values (
      'HO',
      'Trụ sở chính (HO)',
      'HO',
      'ACTIVE',
      '',
      v_inserted.latitude,
      v_inserted.longitude,
      true,
      1,
      v_inserted.effective_from,
      v_inserted.effective_from,
      p_app_user_id,
      p_app_user_id
    )
    returning * into v_ho_branch;

    insert into public.attendance_branch_revisions (
      branch_id,
      version,
      action,
      branch_code,
      display_name,
      address,
      latitude,
      longitude,
      active,
      effective_from,
      actor_user_id,
      idempotency_key,
      request_fingerprint
    )
    values (
      v_ho_branch.branch_id,
      1,
      'CREATE',
      v_ho_branch.branch_code,
      v_ho_branch.display_name,
      v_ho_branch.address,
      v_ho_branch.latitude,
      v_ho_branch.longitude,
      true,
      v_inserted.effective_from,
      p_app_user_id,
      gen_random_uuid(),
      v_inserted.request_fingerprint
    );

    perform public.branch__internal_ensure_default_warehouses(v_ho_branch.branch_id, p_app_user_id);
  elsif v_ho_branch.latitude is distinct from v_inserted.latitude
        or v_ho_branch.longitude is distinct from v_inserted.longitude then
    update public.attendance_branches
       set latitude = v_inserted.latitude,
           longitude = v_inserted.longitude,
           version = v_ho_branch.version + 1,
           updated_at = v_inserted.effective_from,
           updated_by_user_id = p_app_user_id
     where branch_id = v_ho_branch.branch_id
     returning * into v_ho_branch;

    insert into public.attendance_branch_revisions (
      branch_id,
      version,
      action,
      branch_code,
      display_name,
      address,
      latitude,
      longitude,
      active,
      effective_from,
      actor_user_id,
      idempotency_key,
      request_fingerprint
    )
    values (
      v_ho_branch.branch_id,
      v_ho_branch.version,
      'UPDATE',
      v_ho_branch.branch_code,
      v_ho_branch.display_name,
      v_ho_branch.address,
      v_ho_branch.latitude,
      v_ho_branch.longitude,
      v_ho_branch.active,
      v_inserted.effective_from,
      p_app_user_id,
      gen_random_uuid(),
      v_inserted.request_fingerprint
    );
  end if;

  return jsonb_build_object(
    'replayed', false,
    'hq', jsonb_build_object(
      'version', v_inserted.version,
      'latitude', v_inserted.latitude,
      'longitude', v_inserted.longitude,
      'effective_from', pg_catalog.to_char(v_inserted.effective_from at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'effective_from_local', pg_catalog.to_char(v_inserted.effective_from at time zone 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD HH24:MI:SS'),
      'configured_by_display_name', v_actor_display_name
    )
  );
end;
$function$;

revoke all on function public.attendance_set_hq_location(
  uuid, uuid, double precision, double precision, integer, uuid, text
) from public, anon, authenticated, service_role;
grant execute on function public.attendance_set_hq_location(
  uuid, uuid, double precision, double precision, integer, uuid, text
) to service_role;

-- 5.3 public.attendance_upsert_branch_admin (from 20261102120000:1252)
--     Protects HO from legacy RPC mutations, syncs lifecycle_status, and seeds
--     default warehouse KHO-<CODE> on branch creation.
create or replace function public.attendance_upsert_branch_admin(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_branch_id uuid,
  p_branch_code text,
  p_display_name text,
  p_address text,
  p_latitude double precision,
  p_longitude double precision,
  p_active boolean,
  p_expected_version integer,
  p_idempotency_key uuid,
  p_request_fingerprint text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_can_manage boolean;
  v_actor_display_name text;
  v_existing_rev public.attendance_branch_revisions%rowtype;
  v_current_branch public.attendance_branches%rowtype;
  v_branch_code text := upper(btrim(coalesce(p_branch_code, '')));
  v_display_name text := btrim(coalesce(p_display_name, ''));
  v_address text := btrim(coalesce(p_address, ''));
  v_active boolean := coalesce(p_active, true);
  v_new_version integer;
  v_now timestamptz := clock_timestamp();
  v_saved public.attendance_branches%rowtype;
begin
  v_can_manage := public.attendance__internal_assert_report_reader(
    p_auth_subject,
    p_app_user_id
  );

  if not v_can_manage then
    raise exception 'ATTENDANCE_BRANCH_WRITE_DENIED'
      using errcode = '42501';
  end if;

  if p_idempotency_key is null
     or p_request_fingerprint is null
     or p_request_fingerprint !~ '^[0-9a-f]{64}$' then
    raise exception 'ATTENDANCE_IDEMPOTENCY_INVALID'
      using errcode = '22023';
  end if;

  if v_branch_code = 'HO'
     or v_branch_code !~ '^[A-Z0-9][A-Z0-9._:-]{0,63}$'
     or length(v_display_name) < 1
     or length(v_display_name) > 256
     or v_display_name ~ '[\x00-\x1F\x7F]'
     or length(v_address) > 500
     or v_address ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
     or (p_latitude is null) <> (p_longitude is null)
     or (
       p_latitude is not null
       and (
         p_latitude in ('NaN'::double precision, 'Infinity'::double precision, '-Infinity'::double precision)
         or p_latitude < -90.0 or p_latitude > 90.0
       )
     )
     or (
       p_longitude is not null
       and (
         p_longitude in ('NaN'::double precision, 'Infinity'::double precision, '-Infinity'::double precision)
         or p_longitude < -180.0 or p_longitude > 180.0
       )
     )
     or p_expected_version is null
     or p_expected_version < 0 then
    raise exception 'ATTENDANCE_BRANCH_INVALID'
      using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(
    hashtext('attendance_branches_write'),
    0
  );

  select *
    into v_existing_rev
  from public.attendance_branch_revisions r
  where r.idempotency_key = p_idempotency_key;

  if found then
    if v_existing_rev.request_fingerprint <> p_request_fingerprint then
      raise exception 'IDEMPOTENCY_CONFLICT'
        using errcode = '23505';
    end if;

    select u.display_name
      into v_actor_display_name
    from public.direct_entry_app_users u
    where u.app_user_id = v_existing_rev.actor_user_id;

    return jsonb_build_object(
      'replayed', true,
      'branch', jsonb_build_object(
        'branch_id', v_existing_rev.branch_id,
        'branch_code', v_existing_rev.branch_code,
        'display_name', v_existing_rev.display_name,
        'address', v_existing_rev.address,
        'latitude', v_existing_rev.latitude,
        'longitude', v_existing_rev.longitude,
        'active', v_existing_rev.active,
        'version', v_existing_rev.version,
        'updated_at', v_existing_rev.effective_from,
        'updated_by_display_name', v_actor_display_name
      )
    );
  end if;

  if p_branch_id is null then
    if p_expected_version <> 0 then
      raise exception 'ATTENDANCE_BRANCH_VERSION_CONFLICT'
        using errcode = 'PT409';
    end if;

    if exists (
      select 1
      from public.attendance_branches b
      where b.branch_code = v_branch_code
    ) then
      raise exception 'ATTENDANCE_BRANCH_CODE_CONFLICT'
        using errcode = 'PT409';
    end if;

    v_new_version := 1;

    insert into public.attendance_branches (
      branch_code,
      display_name,
      branch_kind,
      lifecycle_status,
      address,
      latitude,
      longitude,
      active,
      version,
      created_at,
      updated_at,
      created_by_user_id,
      updated_by_user_id
    )
    values (
      v_branch_code,
      v_display_name,
      'BRANCH',
      case when v_active then 'ACTIVE' else 'PAUSED' end,
      v_address,
      p_latitude,
      p_longitude,
      v_active,
      v_new_version,
      v_now,
      v_now,
      p_app_user_id,
      p_app_user_id
    )
    returning * into v_saved;

    insert into public.attendance_branch_revisions (
      branch_id,
      version,
      action,
      branch_code,
      display_name,
      address,
      latitude,
      longitude,
      active,
      effective_from,
      actor_user_id,
      idempotency_key,
      request_fingerprint
    )
    values (
      v_saved.branch_id,
      v_saved.version,
      'CREATE',
      v_saved.branch_code,
      v_saved.display_name,
      v_saved.address,
      v_saved.latitude,
      v_saved.longitude,
      v_saved.active,
      v_now,
      p_app_user_id,
      p_idempotency_key,
      p_request_fingerprint
    );

    perform public.branch__internal_ensure_default_warehouses(v_saved.branch_id, p_app_user_id);
  else
    select *
      into v_current_branch
    from public.attendance_branches b
    where b.branch_id = p_branch_id
    for update;

    if not found then
      raise exception 'ATTENDANCE_BRANCH_NOT_FOUND'
        using errcode = 'P0002';
    end if;

    if v_current_branch.branch_kind = 'HO' then
      raise exception 'ATTENDANCE_BRANCH_INVALID'
        using errcode = '22023';
    end if;

    if v_current_branch.version <> p_expected_version then
      raise exception 'ATTENDANCE_BRANCH_VERSION_CONFLICT'
        using errcode = 'PT409';
    end if;

    if exists (
      select 1
      from public.attendance_branches b
      where b.branch_code = v_branch_code
        and b.branch_id <> p_branch_id
    ) then
      raise exception 'ATTENDANCE_BRANCH_CODE_CONFLICT'
        using errcode = 'PT409';
    end if;

    v_new_version := v_current_branch.version + 1;

    update public.attendance_branches
    set
      branch_code = v_branch_code,
      display_name = v_display_name,
      lifecycle_status = case when v_active then 'ACTIVE' else 'PAUSED' end,
      address = v_address,
      latitude = p_latitude,
      longitude = p_longitude,
      active = v_active,
      version = v_new_version,
      updated_at = v_now,
      updated_by_user_id = p_app_user_id
    where branch_id = p_branch_id
    returning * into v_saved;

    insert into public.attendance_branch_revisions (
      branch_id,
      version,
      action,
      branch_code,
      display_name,
      address,
      latitude,
      longitude,
      active,
      effective_from,
      actor_user_id,
      idempotency_key,
      request_fingerprint
    )
    values (
      v_saved.branch_id,
      v_saved.version,
      'UPDATE',
      v_saved.branch_code,
      v_saved.display_name,
      v_saved.address,
      v_saved.latitude,
      v_saved.longitude,
      v_saved.active,
      v_now,
      p_app_user_id,
      p_idempotency_key,
      p_request_fingerprint
    );
  end if;

  select u.display_name
    into v_actor_display_name
  from public.direct_entry_app_users u
  where u.app_user_id = p_app_user_id;

  return jsonb_build_object(
    'replayed', false,
    'branch', jsonb_build_object(
      'branch_id', v_saved.branch_id,
      'branch_code', v_saved.branch_code,
      'display_name', v_saved.display_name,
      'address', v_saved.address,
      'latitude', v_saved.latitude,
      'longitude', v_saved.longitude,
      'active', v_saved.active,
      'version', v_saved.version,
      'updated_at', v_saved.updated_at,
      'updated_by_display_name', v_actor_display_name
    )
  );
end;
$$;

revoke all on function public.attendance_upsert_branch_admin(
  uuid, uuid, uuid, text, text, text, double precision, double precision, boolean, integer, uuid, text
) from public, anon, authenticated, service_role;
grant execute on function public.attendance_upsert_branch_admin(
  uuid, uuid, uuid, text, text, text, double precision, double precision, boolean, integer, uuid, text
) to service_role;

-- 5.4 public.attendance_record_checkin (from 20261121090000:2352)
--     Filters b.branch_kind = 'BRANCH' when resolving v_branch_id_used so both
--     unassigned staff AND staff explicitly assigned to HO compute check-in
--     distances against HQ (attendance_hq_location_revisions).
create or replace function public.attendance_record_checkin(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_idempotency_key uuid,
  p_request_fingerprint text,
  p_latitude double precision,
  p_longitude double precision,
  p_accuracy_meters double precision,
  p_address_hint text,
  p_note text,
  p_device_claimed_at timestamp with time zone,
  p_time_source text,
  p_time_anchor_issued_at timestamp with time zone,
  p_elapsed_since_anchor_ms bigint,
  p_time_token_digest text,
  p_photo_storage_key text,
  p_photo_sha256 text,
  p_photo_size_bytes integer,
  p_photo_mime_type text,
  p_received_at timestamp with time zone default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_address_hint text;
  v_note text;
  v_existing public.attendance_checkins%rowtype;
  v_inserted public.attendance_checkins%rowtype;
  v_received_at timestamp with time zone;
  v_captured_at timestamp with time zone;
  v_time_verified boolean;
  v_business_date date;
  v_effective_at timestamp with time zone;
  v_sync_delay_seconds integer;
  v_sequence_in_day integer;
  v_daily_count integer;
  v_gps_valid boolean;
  v_distance_target_kind text;
  v_branch_id_used uuid := null;
  v_branch_code_used text := null;
  v_branch_name_used text := null;
  v_branch_version_used integer := null;
  v_hq_version_used integer := null;
  v_target_lat double precision := null;
  v_target_lon double precision := null;
  v_distance_meters double precision := null;
  v_distance_status text := null;
  v_user_enabled boolean := false;
  v_lock_person_ids uuid[];
  v_check_now timestamptz;
begin
  if p_auth_subject is null or p_app_user_id is null then
    raise exception 'ACTOR_NOT_AVAILABLE' using errcode = '42501';
  end if;

  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  if p_idempotency_key is null then
    raise exception 'IDEMPOTENCY_KEY_INVALID' using errcode = '22023';
  end if;

  if p_request_fingerprint is null or p_request_fingerprint !~ '^[0-9a-f]{64}$' then
    raise exception 'ATTENDANCE_REQUEST_INVALID' using errcode = '22023';
  end if;

  if p_latitude is null
     or p_latitude in (
       'NaN'::double precision,
       'Infinity'::double precision,
       '-Infinity'::double precision
     )
     or p_latitude < -90.0
     or p_latitude > 90.0
     or p_longitude is null
     or p_longitude in (
       'NaN'::double precision,
       'Infinity'::double precision,
       '-Infinity'::double precision
     )
     or p_longitude < -180.0
     or p_longitude > 180.0 then
    raise exception 'GPS_COORDINATES_INVALID' using errcode = '22023';
  end if;

  if p_accuracy_meters is null
     or p_accuracy_meters in (
       'NaN'::double precision,
       'Infinity'::double precision,
       '-Infinity'::double precision
     )
     or p_accuracy_meters < 0.0 then
    raise exception 'GPS_ACCURACY_INVALID' using errcode = '22023';
  end if;

  v_address_hint := pg_catalog.btrim(coalesce(p_address_hint, ''));
  v_note := pg_catalog.btrim(coalesce(p_note, ''));
  if pg_catalog.length(v_address_hint) > 500 or pg_catalog.length(v_note) > 2000 then
    raise exception 'ATTENDANCE_REQUEST_INVALID' using errcode = '22023';
  end if;

  if p_device_claimed_at is null
     or p_device_claimed_at in ('infinity'::timestamp with time zone, '-infinity'::timestamp with time zone) then
    raise exception 'CAPTURED_AT_INVALID' using errcode = '22023';
  end if;

  if p_photo_storage_key is null
     or pg_catalog.length(pg_catalog.btrim(p_photo_storage_key)) not between 1 and 512
     or p_photo_sha256 is null
     or p_photo_sha256 !~ '^[0-9a-f]{64}$'
     or p_photo_size_bytes is null
     or p_photo_size_bytes < 1
     or p_photo_size_bytes > 10485760
     or p_photo_mime_type is distinct from 'image/jpeg' then
    raise exception 'PHOTO_INVALID' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('attendance_checkin_v1'),
    pg_catalog.hashtext(p_app_user_id::text)
  );

  select pg_catalog.array_agg(distinct l.person_id order by l.person_id asc)
    into v_lock_person_ids
    from public.organization_account_person_links l
   where l.app_user_id = p_app_user_id
     and l.ended_at is null;

  if coalesce(pg_catalog.cardinality(v_lock_person_ids), 0) > 0 then
    perform op.person_id
      from public.organization_persons op
     where op.person_id = any(v_lock_person_ids)
     order by op.person_id asc
     for share;
  end if;

  select u.enabled
    into v_user_enabled
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id
     and u.auth_subject = p_auth_subject
   for share;

  if not found or v_user_enabled is distinct from true then
    raise exception 'ACTOR_NOT_AVAILABLE' using errcode = '42501';
  end if;

  v_check_now := pg_catalog.clock_timestamp();

  if public.attendance__internal_is_non_employee_account(p_app_user_id, v_check_now) then
    raise exception 'ATTENDANCE_SHARED_ACCOUNT_FORBIDDEN' using errcode = '42501';
  end if;

  if public.attendance__internal_is_person_inactive_as_of(p_app_user_id, v_check_now) then
    raise exception 'ACTOR_NOT_AVAILABLE' using errcode = '42501';
  end if;

  select *
    into v_existing
    from public.attendance_checkins c
   where c.app_user_id = p_app_user_id
     and c.idempotency_key = p_idempotency_key;

  if found then
    if v_existing.request_fingerprint <> p_request_fingerprint then
      raise exception 'IDEMPOTENCY_CONFLICT' using errcode = 'PT409';
    end if;

    select count(*)::integer
      into v_daily_count
      from public.attendance_checkins c
     where c.app_user_id = p_app_user_id
       and c.business_date = v_existing.business_date;

    return pg_catalog.jsonb_build_object(
      'checkin_id', v_existing.checkin_id,
      'business_date', v_existing.business_date::text,
      'sequence_in_day', v_existing.sequence_in_day,
      'daily_count', v_daily_count,
      'captured_at', pg_catalog.to_char(v_existing.captured_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'received_at', pg_catalog.to_char(v_existing.received_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'time_source', v_existing.time_source,
      'replayed', true
    );
  end if;

  v_received_at := coalesce(p_received_at, pg_catalog.clock_timestamp());
  if v_received_at in ('infinity'::timestamp with time zone, '-infinity'::timestamp with time zone) then
    raise exception 'ATTENDANCE_REQUEST_INVALID' using errcode = '22023';
  end if;

  if p_time_source = 'SERVER_ANCHORED' then
    if p_time_anchor_issued_at is null
       or p_time_anchor_issued_at in ('infinity'::timestamp with time zone, '-infinity'::timestamp with time zone)
       or p_time_token_digest is null
       or p_time_token_digest !~ '^[0-9a-f]{64}$' then
      raise exception 'ATTENDANCE_TIME_TOKEN_INVALID' using errcode = '22023';
    end if;

    if p_elapsed_since_anchor_ms is null
       or p_elapsed_since_anchor_ms < 0
       or p_elapsed_since_anchor_ms > 86400000 then
      raise exception 'ATTENDANCE_TIME_ELAPSED_INVALID' using errcode = '22023';
    end if;

    v_captured_at := p_time_anchor_issued_at + (p_elapsed_since_anchor_ms * interval '1 millisecond');

    if p_device_claimed_at - v_captured_at > interval '5 seconds'
       or v_captured_at - p_device_claimed_at > interval '5 seconds' then
      raise exception 'ATTENDANCE_TIME_MISMATCH' using errcode = '22023';
    end if;

    if p_time_anchor_issued_at > v_received_at + interval '30 seconds'
       or v_captured_at > v_received_at + interval '30 seconds'
       or p_device_claimed_at > v_received_at + interval '30 seconds' then
      raise exception 'CAPTURED_AT_FUTURE' using errcode = '22023';
    end if;

    if v_received_at > v_captured_at + interval '168 hours' then
      raise exception 'ATTENDANCE_SYNC_WINDOW_EXPIRED' using errcode = '22023';
    end if;

    v_time_verified := true;
  elsif p_time_source = 'DEVICE_CLOCK_UNVERIFIED' then
    if p_time_anchor_issued_at is not null
       or p_elapsed_since_anchor_ms is not null
       or p_time_token_digest is not null then
      raise exception 'ATTENDANCE_REQUEST_INVALID' using errcode = '22023';
    end if;

    v_captured_at := p_device_claimed_at;
    v_time_verified := false;
  else
    raise exception 'ATTENDANCE_REQUEST_INVALID' using errcode = '22023';
  end if;

  if v_captured_at > v_received_at + interval '30 seconds'
     or p_device_claimed_at > v_received_at + interval '30 seconds' then
    raise exception 'CAPTURED_AT_FUTURE' using errcode = '22023';
  end if;

  v_business_date := (v_captured_at at time zone 'Asia/Ho_Chi_Minh')::date;
  v_effective_at := case when v_time_verified then v_captured_at else v_received_at end;
  v_sync_delay_seconds := greatest(
    0,
    pg_catalog.floor(extract(epoch from (v_received_at - v_captured_at)))::integer
  );

  select coalesce(max(c.sequence_in_day), 0) + 1
    into v_sequence_in_day
    from public.attendance_checkins c
   where c.app_user_id = p_app_user_id
     and c.business_date = v_business_date;

  v_gps_valid := (p_accuracy_meters <= 100000.0);

  select
    a.branch_id,
    coalesce(rev.branch_code, b.branch_code),
    coalesce(rev.display_name, b.display_name),
    coalesce(rev.version, b.version),
    case when rev.version is not null then rev.latitude else b.latitude end,
    case when rev.version is not null then rev.longitude else b.longitude end
  into
    v_branch_id_used,
    v_branch_code_used,
    v_branch_name_used,
    v_branch_version_used,
    v_target_lat,
    v_target_lon
  from public.attendance_branch_assignments a
  join public.attendance_branches b
    on b.branch_id = a.branch_id
  left join lateral (
    select
      r.version,
      r.branch_code,
      r.display_name,
      r.latitude,
      r.longitude,
      r.active
    from public.attendance_branch_revisions r
    where r.branch_id = a.branch_id
      and r.effective_from <= v_effective_at
    order by r.effective_from desc, r.version desc
    limit 1
  ) rev on true
  where a.app_user_id = p_app_user_id
    and b.branch_kind = 'BRANCH'
    and a.valid_from <= v_business_date
    and (a.valid_to is null or v_business_date <= a.valid_to)
    and coalesce(rev.active, b.active) = true
  order by a.valid_from desc
  limit 1;

  if v_branch_id_used is not null then
    v_distance_target_kind := 'BRANCH';
    v_hq_version_used := null;
    if not v_gps_valid then
      v_distance_status := 'INVALID_GPS';
      v_distance_meters := null;
      v_branch_version_used := null;
    elsif v_target_lat is null or v_target_lon is null then
      v_distance_status := 'BRANCH_NOT_CONFIGURED';
      v_distance_meters := null;
    else
      v_distance_status := 'COMPUTED';
      v_distance_meters := pg_catalog.round(
        (
          2.0 * 6371000.0 * pg_catalog.asin(
            least(
              1.0::double precision,
              pg_catalog.sqrt(
                greatest(
                  0.0::double precision,
                  pg_catalog.power(pg_catalog.sin(pg_catalog.radians(p_latitude - v_target_lat) / 2.0), 2.0)
                  + pg_catalog.cos(pg_catalog.radians(v_target_lat))
                    * pg_catalog.cos(pg_catalog.radians(p_latitude))
                    * pg_catalog.power(pg_catalog.sin(pg_catalog.radians(p_longitude - v_target_lon) / 2.0), 2.0)
                )
              )
            )
          )
        )::numeric,
        1
      )::double precision;
    end if;
  else
    v_distance_target_kind := 'HQ';
    select
      r.version,
      r.latitude,
      r.longitude
    into
      v_hq_version_used,
      v_target_lat,
      v_target_lon
    from public.attendance_hq_location_revisions r
    where r.effective_from <= v_effective_at
    order by r.effective_from desc, r.version desc
    limit 1;

    if not v_gps_valid then
      v_distance_status := 'INVALID_GPS';
      v_distance_meters := null;
      v_hq_version_used := null;
    elsif v_hq_version_used is null then
      v_distance_status := 'HQ_NOT_CONFIGURED';
      v_distance_meters := null;
    else
      v_distance_status := 'COMPUTED';
      v_distance_meters := pg_catalog.round(
        (
          2.0 * 6371000.0 * pg_catalog.asin(
            least(
              1.0::double precision,
              pg_catalog.sqrt(
                greatest(
                  0.0::double precision,
                  pg_catalog.power(pg_catalog.sin(pg_catalog.radians(p_latitude - v_target_lat) / 2.0), 2.0)
                  + pg_catalog.cos(pg_catalog.radians(v_target_lat))
                    * pg_catalog.cos(pg_catalog.radians(p_latitude))
                    * pg_catalog.power(pg_catalog.sin(pg_catalog.radians(p_longitude - v_target_lon) / 2.0), 2.0)
                )
              )
            )
          )
        )::numeric,
        1
      )::double precision;
    end if;
  end if;

  insert into public.attendance_checkins (
    app_user_id,
    business_date,
    sequence_in_day,
    latitude,
    longitude,
    accuracy_meters,
    address_hint,
    note,
    device_claimed_at,
    captured_at,
    received_at,
    time_source,
    time_verified,
    time_anchor_issued_at,
    elapsed_since_anchor_ms,
    sync_delay_seconds,
    idempotency_key,
    request_fingerprint,
    time_token_digest,
    photo_storage_key,
    photo_sha256,
    photo_size_bytes,
    photo_mime_type,
    distance_target_kind,
    branch_id_used,
    branch_code_used,
    branch_name_used,
    branch_version_used,
    hq_version_used,
    distance_meters,
    distance_status
  ) values (
    p_app_user_id,
    v_business_date,
    v_sequence_in_day,
    p_latitude,
    p_longitude,
    p_accuracy_meters,
    v_address_hint,
    v_note,
    p_device_claimed_at,
    v_captured_at,
    v_received_at,
    p_time_source,
    v_time_verified,
    p_time_anchor_issued_at,
    p_elapsed_since_anchor_ms,
    v_sync_delay_seconds,
    p_idempotency_key,
    p_request_fingerprint,
    p_time_token_digest,
    pg_catalog.btrim(p_photo_storage_key),
    p_photo_sha256,
    p_photo_size_bytes,
    p_photo_mime_type,
    v_distance_target_kind,
    v_branch_id_used,
    v_branch_code_used,
    v_branch_name_used,
    v_branch_version_used,
    v_hq_version_used,
    v_distance_meters,
    v_distance_status
  )
  returning * into v_inserted;

  select count(*)::integer
    into v_daily_count
    from public.attendance_checkins c
   where c.app_user_id = p_app_user_id
     and c.business_date = v_business_date;

  return pg_catalog.jsonb_build_object(
    'checkin_id', v_inserted.checkin_id,
    'business_date', v_inserted.business_date::text,
    'sequence_in_day', v_inserted.sequence_in_day,
    'daily_count', v_daily_count,
    'captured_at', pg_catalog.to_char(v_inserted.captured_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'received_at', pg_catalog.to_char(v_inserted.received_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'time_source', v_inserted.time_source,
    'replayed', false
  );
end;
$$;

revoke all on function public.attendance_record_checkin(
  uuid, uuid, uuid, text, double precision, double precision, double precision, text, text,
  timestamp with time zone, text, timestamp with time zone, bigint, text, text, text, integer, text, timestamp with time zone
) from public, anon, authenticated, service_role;
grant execute on function public.attendance_record_checkin(
  uuid, uuid, uuid, text, double precision, double precision, double precision, text, text,
  timestamp with time zone, text, timestamp with time zone, bigint, text, text, text, integer, text, timestamp with time zone
) to service_role;

-- 5.5 public.attendance_assign_employee_branch_admin (from 20261121090000:3053)
--     Blocks assigning employees to HO via legacy /admin/attendance/config RPC
--     (legacy RPC is strictly for outside-HQ branches; Branch 360 uses branch_assign_staff_v1).
create or replace function public.attendance_assign_employee_branch_admin(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_target_app_user_id uuid,
  p_branch_id uuid,
  p_valid_from date,
  p_expected_version integer,
  p_idempotency_key uuid,
  p_request_fingerprint text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_can_manage boolean;
  v_existing public.attendance_branch_assignments%rowtype;
  v_branch public.attendance_branches%rowtype;
  v_target_user public.direct_entry_app_users%rowtype;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today_vn date := coalesce(
    nullif(current_setting('direct_entry.test_authorization_date', true), '')::date,
    (v_now at time zone 'Asia/Ho_Chi_Minh')::date
  );
  v_valid_from date := coalesce(p_valid_from, v_today_vn);
  v_inserted public.attendance_branch_assignments%rowtype;
  v_lock_person_ids uuid[];
  v_check_now timestamptz;
begin
  v_can_manage := public.attendance__internal_assert_report_reader(
    p_auth_subject,
    p_app_user_id
  );

  if not v_can_manage then
    raise exception 'ATTENDANCE_BRANCH_WRITE_DENIED'
      using errcode = '42501';
  end if;

  if p_idempotency_key is null
     or p_request_fingerprint is null
     or p_request_fingerprint !~ '^[0-9a-f]{64}$' then
    raise exception 'ATTENDANCE_IDEMPOTENCY_INVALID'
      using errcode = '22023';
  end if;

  if p_target_app_user_id is null
     or p_branch_id is null
     or p_expected_version is null
     or p_expected_version < 1 then
    raise exception 'ATTENDANCE_BRANCH_ASSIGNMENT_INVALID'
      using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(
    hashtext('attendance_branch_assignments_user'),
    hashtext(p_target_app_user_id::text)
  );

  select *
    into v_existing
  from public.attendance_branch_assignments a
  where a.idempotency_key = p_idempotency_key;

  if found then
    if v_existing.request_fingerprint <> p_request_fingerprint then
      raise exception 'IDEMPOTENCY_CONFLICT'
        using errcode = '23505';
    end if;

    select *
      into v_branch
    from public.attendance_branches b
    where b.branch_id = v_existing.branch_id;

    return jsonb_build_object(
      'replayed', true,
      'assignment', jsonb_build_object(
        'assignment_id', v_existing.assignment_id,
        'app_user_id', v_existing.app_user_id,
        'branch_id', v_existing.branch_id,
        'branch_code', v_branch.branch_code,
        'branch_name', v_branch.display_name,
        'valid_from', v_existing.valid_from,
        'valid_to', v_existing.valid_to,
        'version', v_existing.version
      )
    );
  end if;

  if v_valid_from > v_today_vn then
    raise exception 'ATTENDANCE_BRANCH_ASSIGNMENT_FUTURE_DATE'
      using errcode = '22023';
  end if;

  if v_valid_from < v_today_vn then
    raise exception 'ATTENDANCE_BRANCH_ASSIGNMENT_PAST_DATE'
      using errcode = '22023';
  end if;

  select pg_catalog.array_agg(distinct l.person_id order by l.person_id asc)
    into v_lock_person_ids
    from public.organization_account_person_links l
   where l.app_user_id = p_target_app_user_id
     and l.ended_at is null;

  if coalesce(pg_catalog.cardinality(v_lock_person_ids), 0) > 0 then
    perform op.person_id
      from public.organization_persons op
     where op.person_id = any(v_lock_person_ids)
     order by op.person_id asc
     for share;
  end if;

  select *
    into v_target_user
  from public.direct_entry_app_users u
  where u.app_user_id = p_target_app_user_id
  for share;

  v_check_now := pg_catalog.clock_timestamp();

  if not found
     or v_target_user.enabled is distinct from true
     or public.attendance__internal_is_non_employee_account(p_target_app_user_id, v_check_now)
     or public.attendance__internal_is_person_inactive_as_of(p_target_app_user_id, v_check_now) then
    raise exception 'ATTENDANCE_BRANCH_TARGET_USER_INVALID'
      using errcode = '22023';
  end if;

  select *
    into v_branch
  from public.attendance_branches b
  where b.branch_id = p_branch_id
  for share;

  if not found then
    raise exception 'ATTENDANCE_BRANCH_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  if v_branch.branch_kind <> 'BRANCH' then
    raise exception 'ATTENDANCE_BRANCH_INVALID'
      using errcode = '22023';
  end if;

  if v_branch.version <> p_expected_version then
    raise exception 'ATTENDANCE_BRANCH_VERSION_CONFLICT'
      using errcode = 'PT409';
  end if;

  if not v_branch.active then
    raise exception 'ATTENDANCE_BRANCH_INACTIVE'
      using errcode = '22023';
  end if;

  insert into public.attendance_branch_assignments (
    app_user_id,
    branch_id,
    valid_from,
    valid_to,
    version,
    assigned_by_user_id,
    idempotency_key,
    request_fingerprint
  )
  values (
    p_target_app_user_id,
    p_branch_id,
    v_valid_from,
    null,
    1,
    p_app_user_id,
    p_idempotency_key,
    p_request_fingerprint
  )
  returning * into v_inserted;

  return jsonb_build_object(
    'replayed', false,
    'assignment', jsonb_build_object(
      'assignment_id', v_inserted.assignment_id,
      'app_user_id', v_inserted.app_user_id,
      'branch_id', v_inserted.branch_id,
      'branch_code', v_branch.branch_code,
      'branch_name', v_branch.display_name,
      'valid_from', v_inserted.valid_from,
      'valid_to', v_inserted.valid_to,
      'version', v_inserted.version
    )
  );
end;
$$;

revoke all on function public.attendance_assign_employee_branch_admin(uuid, uuid, uuid, uuid, date, integer, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.attendance_assign_employee_branch_admin(uuid, uuid, uuid, uuid, date, integer, uuid, text)
  to service_role;

-- =============================================================================
-- SECTION 6: Self-Authorizing Branch 360 Public RPCs (service_role-only)
-- =============================================================================

-- 6.1 public.branch_check_nav_access_v1
create or replace function public.branch_check_nav_access_v1(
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
  v_access jsonb;
  v_has_access boolean := false;
begin
  begin
    v_access := public.branch__internal_actor_access(p_auth_subject, p_app_user_id);
  exception
    when others then
      return pg_catalog.jsonb_build_object('has_branch_hub_access', false);
  end;

  v_has_access := (
    coalesce((v_access->>'is_admin_or_bod')::boolean, false)
    or coalesce((v_access->>'is_hr_operator')::boolean, false)
    or coalesce((v_access->>'is_finance_viewer')::boolean, false)
    or pg_catalog.jsonb_array_length(coalesce(v_access->'managed_branch_ids', '[]'::jsonb)) > 0
  );

  return pg_catalog.jsonb_build_object('has_branch_hub_access', v_has_access);
end;
$function$;

revoke all on function public.branch_check_nav_access_v1(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.branch_check_nav_access_v1(uuid, uuid)
  to service_role;

-- 6.2 public.branch_list_v1
create or replace function public.branch_list_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_search text default null,
  p_lifecycle_group text default 'ALL',
  p_branch_kind text default 'ALL'
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today_vn date;
  v_is_admin_or_bod boolean;
  v_is_hr_operator boolean;
  v_is_finance_viewer boolean;
  v_can_view_lease boolean;
  v_tier text;
  v_managed_ids uuid[];
  v_search text := nullif(pg_catalog.btrim(coalesce(p_search, '')), '');
  v_search_like text := null;
  v_lifecycle_group text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_lifecycle_group, 'ALL')));
  v_branch_kind text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_branch_kind, 'ALL')));
  v_kpis jsonb;
  v_provinces jsonb := '[]'::jsonb;
  v_employee_options jsonb := '[]'::jsonb;
  v_items jsonb := '[]'::jsonb;
begin
  v_access := public.branch__internal_actor_access(p_auth_subject, p_app_user_id);
  v_today_vn := (v_access->>'today_vn')::date;
  v_is_admin_or_bod := (v_access->>'is_admin_or_bod')::boolean;
  v_is_hr_operator := (v_access->>'is_hr_operator')::boolean;
  v_is_finance_viewer := (v_access->>'is_finance_viewer')::boolean;
  v_can_view_lease := (v_access->>'can_view_lease')::boolean;
  v_tier := v_access->>'tier';
  v_managed_ids := coalesce(
    array(select (pg_catalog.jsonb_array_elements_text(v_access->'managed_branch_ids'))::uuid),
    array[]::uuid[]
  );

  if v_lifecycle_group not in ('ALL', 'ACTIVE', 'PREPARING', 'PAUSED', 'CLOSED')
     or v_branch_kind not in ('ALL', 'HO', 'BRANCH') then
    raise exception 'BRANCH_INPUT_INVALID' using errcode = '22023';
  end if;

  if v_search is not null then
    if pg_catalog.length(v_search) > 160 or v_search ~ '[\x00-\x1F\x7F]' then
      raise exception 'BRANCH_INPUT_INVALID' using errcode = '22023';
    end if;
    v_search_like := '%' || pg_catalog.replace(
      pg_catalog.replace(
        pg_catalog.replace(pg_catalog.lower(v_search), '\', '\\'),
        '%', '\%'
      ),
      '_', '\_'
    ) || '%';
  end if;

  select pg_catalog.jsonb_build_object(
           'total_branches', (select pg_catalog.count(*)::integer from public.attendance_branches),
           'active_branches', (select pg_catalog.count(*)::integer from public.attendance_branches b where b.lifecycle_status = 'ACTIVE'),
           'total_assigned_staff', (
             select pg_catalog.count(distinct a.app_user_id)::integer
               from public.attendance_branch_assignments a
               join public.attendance_branches b on b.branch_id = a.branch_id
              where a.valid_from <= v_today_vn
                and (a.valid_to is null or v_today_vn <= a.valid_to)
           ),
           'total_linked_projects', (
             select pg_catalog.count(*)::integer
               from public.direct_entry_projects p
              where p.branch_id is not null
           ),
           'total_warehouses', (
             select pg_catalog.count(*)::integer
               from public.branch_warehouses w
              where w.active = true
           )
         )
    into v_kpis;

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'province_id', prov.province_id,
               'code', prov.province_code,
               'name', prov.display_name
             )
             order by pg_catalog.lower(prov.display_name) asc, prov.province_code asc
           ),
           '[]'::jsonb
         )
    into v_provinces
    from public.administrative_provinces prov
   where prov.active = true;

  if v_is_admin_or_bod or v_is_hr_operator or v_is_finance_viewer or pg_catalog.cardinality(v_managed_ids) > 0 then
    select coalesce(
             pg_catalog.jsonb_agg(
               s.summary
               order by pg_catalog.lower(s.summary->>'display_name') asc, s.app_user_id asc
             ),
             '[]'::jsonb
           )
      into v_employee_options
      from (
        select u.app_user_id,
               public.branch__internal_person_summary(u.app_user_id) as summary
          from public.direct_entry_app_users u
         where u.enabled = true
           and not public.partner__internal_is_partner_app_user(u.app_user_id)
           and not public.worker_account__internal_is_worker_app_user(u.app_user_id)
           and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
           and not public.attendance__internal_is_non_employee_account(u.app_user_id, v_now)
           and not public.attendance__internal_is_person_inactive_as_of(u.app_user_id, v_now)
      ) s;
  end if;

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'branch_id', r.branch_id,
               'branch_code', r.branch_code,
               'display_name', r.display_name,
               'branch_kind', r.branch_kind,
               'lifecycle_status', r.lifecycle_status,
               'active', r.active,
               'address', r.address,
               'province_id', r.province_id,
               'province_name', r.province_name,
               'phone', r.phone,
               'email', r.email,
               'latitude', case when r.can_view_full then r.latitude else null end,
               'longitude', case when r.can_view_full then r.longitude else null end,
               'geofence_radius_meters', r.geofence_radius_meters,
               'opened_on', case when r.opened_on is null then null else r.opened_on::text end,
               'closed_on', case when r.closed_on is null then null else r.closed_on::text end,
               'current_manager', r.current_manager,
               'assigned_staff_count', r.assigned_staff_count,
               'warehouse_count', r.warehouse_count,
               'linked_project_count', r.linked_project_count,
               'lease_summary', case
                 when v_can_view_lease then pg_catalog.jsonb_build_object(
                   'monthly_rent_vnd', r.lease_monthly_rent_vnd,
                   'lease_end_date', case when r.lease_end_date is null then null else r.lease_end_date::text end
                 )
                 else null
               end,
               'version', r.version,
               'updated_at', public.branch__internal_iso_utc(r.updated_at)
             )
             order by
               (r.branch_kind = 'HO') desc,
               (r.lifecycle_status = 'ACTIVE') desc,
               pg_catalog.lower(r.display_name) asc,
               r.branch_code asc
           ),
           '[]'::jsonb
         )
    into v_items
    from (
      select b.*,
             prov.display_name as province_name,
             (
               v_is_admin_or_bod
               or v_is_hr_operator
               or v_is_finance_viewer
               or b.branch_id = any(v_managed_ids)
             ) as can_view_full,
             mgr.summary as current_manager,
             coalesce(st.cnt, 0) as assigned_staff_count,
             coalesce(wh.cnt, 0) as warehouse_count,
             coalesce(pr.cnt, 0) as linked_project_count
        from public.attendance_branches b
        left join public.administrative_provinces prov
          on prov.province_id = b.province_id
        left join lateral (
          select public.branch__internal_person_summary(m.app_user_id) as summary
            from public.branch_manager_assignments m
           where m.branch_id = b.branch_id
             and m.role_kind = 'MANAGER'
             and m.revoked_at is null
             and m.valid_from <= v_today_vn
             and (m.valid_to is null or v_today_vn <= m.valid_to)
           order by m.valid_from desc, m.created_at desc
           limit 1
        ) mgr on true
        left join lateral (
          select pg_catalog.count(*)::integer as cnt
            from public.attendance_branch_assignments a
           where a.branch_id = b.branch_id
             and a.valid_from <= v_today_vn
             and (a.valid_to is null or v_today_vn <= a.valid_to)
        ) st on true
        left join lateral (
          select pg_catalog.count(*)::integer as cnt
            from public.branch_warehouses w
           where w.branch_id = b.branch_id
             and w.active = true
        ) wh on true
        left join lateral (
          select pg_catalog.count(*)::integer as cnt
            from public.direct_entry_projects p
           where p.branch_id = b.branch_id
        ) pr on true
       where (v_lifecycle_group = 'ALL' or b.lifecycle_status = v_lifecycle_group)
         and (v_branch_kind = 'ALL' or b.branch_kind = v_branch_kind)
         and (
           v_search_like is null
           or pg_catalog.lower(b.branch_code) like v_search_like escape '\'
           or pg_catalog.lower(b.display_name) like v_search_like escape '\'
           or pg_catalog.lower(b.address) like v_search_like escape '\'
           or pg_catalog.lower(coalesce(prov.display_name, '')) like v_search_like escape '\'
           or pg_catalog.lower(coalesce(mgr.summary->>'display_name', '')) like v_search_like escape '\'
           or pg_catalog.lower(coalesce(mgr.summary->>'personnel_code', '')) like v_search_like escape '\'
         )
    ) r;

  return pg_catalog.jsonb_build_object(
    'viewer', pg_catalog.jsonb_build_object(
      'tier', v_tier,
      'can_create_branch', (v_is_admin_or_bod or v_is_hr_operator),
      'can_view_lease', v_can_view_lease,
      'managed_branch_ids', v_access->'managed_branch_ids'
    ),
    'kpis', v_kpis,
    'provinces', v_provinces,
    'employee_options', v_employee_options,
    'items', v_items
  );
end;
$function$;

revoke all on function public.branch_list_v1(uuid, uuid, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.branch_list_v1(uuid, uuid, text, text, text)
  to service_role;

-- 6.3 public.branch_get_detail_v1
create or replace function public.branch_get_detail_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_branch_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today_vn date;
  v_is_admin_or_bod boolean;
  v_is_hr_operator boolean;
  v_is_finance_viewer boolean;
  v_can_view_lease boolean;
  v_managed_ids uuid[];
  v_is_branch_leader boolean;
  v_can_view_full_tabs boolean;
  v_effective_tier text;
  v_branch public.attendance_branches%rowtype;
  v_province_name text := null;
  v_updated_by_name text := null;
  v_current_manager jsonb := null;
  v_permissions jsonb;
  v_profile jsonb;
  v_provinces jsonb := '[]'::jsonb;
  v_employee_options jsonb := '[]'::jsonb;
  v_leaders jsonb := '[]'::jsonb;
  v_active_assigned_count integer := 0;
  v_checked_in_today_count integer := 0;
  v_staff_assignments jsonb := '[]'::jsonb;
  v_linked_projects jsonb := '[]'::jsonb;
  v_project_options jsonb := '[]'::jsonb;
  v_warehouses jsonb := '[]'::jsonb;
  v_attachments jsonb := '[]'::jsonb;
  v_events jsonb := '[]'::jsonb;
begin
  v_access := public.branch__internal_actor_access(p_auth_subject, p_app_user_id);

  if p_branch_id is null then
    raise exception 'BRANCH_NOT_FOUND' using errcode = 'P0002';
  end if;

  select b.*
    into v_branch
    from public.attendance_branches b
   where b.branch_id = p_branch_id;

  if not found then
    raise exception 'BRANCH_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_today_vn := (v_access->>'today_vn')::date;
  v_is_admin_or_bod := (v_access->>'is_admin_or_bod')::boolean;
  v_is_hr_operator := (v_access->>'is_hr_operator')::boolean;
  v_is_finance_viewer := (v_access->>'is_finance_viewer')::boolean;
  v_can_view_lease := (v_access->>'can_view_lease')::boolean;
  v_managed_ids := coalesce(
    array(select (pg_catalog.jsonb_array_elements_text(v_access->'managed_branch_ids'))::uuid),
    array[]::uuid[]
  );
  v_is_branch_leader := (v_branch.branch_id = any(v_managed_ids));
  v_can_view_full_tabs := (
    v_is_admin_or_bod
    or v_is_hr_operator
    or v_is_finance_viewer
    or v_is_branch_leader
  );

  v_effective_tier := case
    when v_is_admin_or_bod then 'EXECUTIVE'
    when v_is_hr_operator then 'HR_OPERATOR'
    when v_is_finance_viewer then 'FINANCE'
    when v_is_branch_leader then 'BRANCH_MANAGER'
    else 'STAFF_DIRECTORY'
  end;

  v_permissions := pg_catalog.jsonb_build_object(
    'tier', v_effective_tier,
    'can_view_full_tabs', v_can_view_full_tabs,
    'can_edit_branch_master', (v_is_admin_or_bod or v_is_hr_operator),
    'can_edit_lease', (v_is_admin_or_bod or v_is_finance_viewer),
    'can_edit_operational_notes', (v_is_admin_or_bod or v_is_hr_operator or v_is_branch_leader),
    'can_view_lease', v_can_view_lease,
    'can_manage_leaders', (v_is_admin_or_bod or v_is_hr_operator),
    'can_manage_staff_assignments', (v_is_admin_or_bod or v_is_hr_operator),
    'can_create_warehouse', (v_is_admin_or_bod or v_is_hr_operator),
    'can_edit_warehouse', (v_is_admin_or_bod or v_is_hr_operator or v_is_branch_leader),
    'can_link_projects', (v_is_admin_or_bod or v_is_hr_operator),
    'can_manage_attachments', v_can_view_full_tabs
  );

  if v_branch.province_id is not null then
    select prov.display_name
      into v_province_name
      from public.administrative_provinces prov
     where prov.province_id = v_branch.province_id;
  end if;

  select public.branch__internal_person_summary(m.app_user_id)
    into v_current_manager
    from public.branch_manager_assignments m
   where m.branch_id = v_branch.branch_id
     and m.role_kind = 'MANAGER'
     and m.revoked_at is null
     and m.valid_from <= v_today_vn
     and (m.valid_to is null or v_today_vn <= m.valid_to)
   order by m.valid_from desc, m.created_at desc
   limit 1;

  if v_can_view_full_tabs then
    select (public.branch__internal_person_summary(v_branch.updated_by_user_id))->>'display_name'
      into v_updated_by_name;
  end if;

  v_profile := pg_catalog.jsonb_build_object(
    'branch_id', v_branch.branch_id,
    'branch_code', v_branch.branch_code,
    'display_name', v_branch.display_name,
    'branch_kind', v_branch.branch_kind,
    'lifecycle_status', v_branch.lifecycle_status,
    'active', v_branch.active,
    'address', v_branch.address,
    'province_id', v_branch.province_id,
    'province_name', v_province_name,
    'phone', v_branch.phone,
    'email', v_branch.email,
    'latitude', case when v_can_view_full_tabs then v_branch.latitude else null end,
    'longitude', case when v_can_view_full_tabs then v_branch.longitude else null end,
    'geofence_radius_meters', v_branch.geofence_radius_meters,
    'opened_on', case when v_branch.opened_on is null then null else v_branch.opened_on::text end,
    'closed_on', case when v_branch.closed_on is null then null else v_branch.closed_on::text end,
    'operational_notes', case when v_can_view_full_tabs then v_branch.operational_notes else '' end,
    'current_manager', v_current_manager,
    'lease', case
      when v_can_view_full_tabs and v_can_view_lease then pg_catalog.jsonb_build_object(
        'landlord_name', v_branch.lease_landlord_name,
        'landlord_phone', v_branch.lease_landlord_phone,
        'area_sqm', case when v_branch.lease_area_sqm is null then null else v_branch.lease_area_sqm::double precision end,
        'monthly_rent_vnd', v_branch.lease_monthly_rent_vnd,
        'deposit_vnd', v_branch.lease_deposit_vnd,
        'start_date', case when v_branch.lease_start_date is null then null else v_branch.lease_start_date::text end,
        'end_date', case when v_branch.lease_end_date is null then null else v_branch.lease_end_date::text end,
        'payment_day', v_branch.lease_payment_day
      )
      else null
    end,
    'version', v_branch.version,
    'created_at', public.branch__internal_iso_utc(v_branch.created_at),
    'updated_at', public.branch__internal_iso_utc(v_branch.updated_at),
    'updated_by_display_name', v_updated_by_name
  );

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'province_id', prov.province_id,
               'code', prov.province_code,
               'name', prov.display_name
             )
             order by pg_catalog.lower(prov.display_name) asc, prov.province_code asc
           ),
           '[]'::jsonb
         )
    into v_provinces
    from public.administrative_provinces prov
   where prov.active = true;

  select pg_catalog.count(*)::integer,
         pg_catalog.count(distinct a.app_user_id) filter (
           where exists (
             select 1
               from public.attendance_checkins c
              where c.app_user_id = a.app_user_id
                and c.business_date = v_today_vn
           )
         )::integer
    into v_active_assigned_count, v_checked_in_today_count
    from public.attendance_branch_assignments a
   where a.branch_id = v_branch.branch_id
     and a.valid_from <= v_today_vn
     and (a.valid_to is null or v_today_vn <= a.valid_to);

  if v_can_view_full_tabs then
    select coalesce(
             pg_catalog.jsonb_agg(
               s.summary
               order by pg_catalog.lower(s.summary->>'display_name') asc, s.app_user_id asc
             ),
             '[]'::jsonb
           )
      into v_employee_options
      from (
        select u.app_user_id,
               public.branch__internal_person_summary(u.app_user_id) as summary
          from public.direct_entry_app_users u
         where u.enabled = true
           and not public.partner__internal_is_partner_app_user(u.app_user_id)
           and not public.worker_account__internal_is_worker_app_user(u.app_user_id)
           and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
           and not public.attendance__internal_is_non_employee_account(u.app_user_id, v_now)
           and not public.attendance__internal_is_person_inactive_as_of(u.app_user_id, v_now)
      ) s;

    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'assignment_id', m.assignment_id,
                 'branch_id', m.branch_id,
                 'app_user_id', m.app_user_id,
                 'display_name', ps->>'display_name',
                 'personnel_code', ps->'personnel_code',
                 'phone', ps->'phone',
                 'role_kind', m.role_kind,
                 'valid_from', m.valid_from::text,
                 'valid_to', case when m.valid_to is null then null else m.valid_to::text end,
                 'effective', (
                   m.revoked_at is null
                   and m.valid_from <= v_today_vn
                   and (m.valid_to is null or v_today_vn <= m.valid_to)
                 ),
                 'note', m.note,
                 'revoked_at', public.branch__internal_iso_utc(m.revoked_at),
                 'revoke_reason', m.revoke_reason,
                 'assigned_by_display_name', (public.branch__internal_person_summary(m.assigned_by_user_id))->>'display_name',
                 'version', m.version,
                 'created_at', public.branch__internal_iso_utc(m.created_at)
               )
               order by
                 (m.revoked_at is null and (m.valid_to is null or v_today_vn <= m.valid_to)) desc,
                 (m.role_kind = 'MANAGER') desc,
                 m.valid_from desc,
                 m.created_at desc
             ),
             '[]'::jsonb
           )
      into v_leaders
      from public.branch_manager_assignments m
      cross join lateral (select public.branch__internal_person_summary(m.app_user_id) as ps) p
     where m.branch_id = v_branch.branch_id;

    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'assignment_id', a.assignment_id,
                 'app_user_id', a.app_user_id,
                 'display_name', ps->>'display_name',
                 'personnel_code', ps->'personnel_code',
                 'phone', ps->'phone',
                 'valid_from', a.valid_from::text,
                 'valid_to', case when a.valid_to is null then null else a.valid_to::text end,
                 'effective', (
                   a.valid_from <= v_today_vn
                   and (a.valid_to is null or v_today_vn <= a.valid_to)
                 ),
                 'checked_in_today', exists (
                   select 1
                     from public.attendance_checkins c
                    where c.app_user_id = a.app_user_id
                      and c.business_date = v_today_vn
                 ),
                 'version', a.version
               )
               order by
                 (a.valid_to is null or v_today_vn <= a.valid_to) desc,
                 pg_catalog.lower(ps->>'display_name') asc,
                 a.valid_from desc
             ),
             '[]'::jsonb
           )
      into v_staff_assignments
      from public.attendance_branch_assignments a
      cross join lateral (select public.branch__internal_person_summary(a.app_user_id) as ps) p
     where a.branch_id = v_branch.branch_id;

    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'project_id', p.project_id,
                 'project_code', pg_catalog.upper(p.project_id),
                 'project_name', p.display_name,
                 'lifecycle_status', p.lifecycle_status,
                 'active_worker_count', coalesce(wc.cnt, 0),
                 'open_post_count', coalesce(bc.cnt, 0)
               )
               order by
                 (p.lifecycle_status = 'ACTIVE') desc,
                 pg_catalog.lower(p.display_name) asc,
                 p.project_id asc
             ),
             '[]'::jsonb
           )
      into v_linked_projects
      from public.direct_entry_projects p
      left join lateral (
        select pg_catalog.count(*)::integer as cnt
          from public.direct_entries de
          join public.direct_entry_submissions sub
            on sub.submission_id = de.submission_id
           and sub.state = 'SUBMITTED'
          join lateral (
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
          ) st on st.status = 'ON'
         where de.project_id = p.project_id
           and de.deleted_at is null
           and de.voided_at is null
      ) wc on true
      left join lateral (
        select pg_catalog.count(*) filter (where rb.status = 'PUBLISHED')::integer as cnt
          from public.recruitment_project_briefs rb
         where rb.project_id = p.project_id
      ) bc on true
     where p.branch_id = v_branch.branch_id;

    if v_is_admin_or_bod or v_is_hr_operator then
      select coalesce(
               pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object(
                   'project_id', p.project_id,
                   'project_code', pg_catalog.upper(p.project_id),
                   'project_name', p.display_name,
                   'lifecycle_status', p.lifecycle_status,
                   'current_branch_id', p.branch_id,
                   'current_branch_name', cb.display_name
                 )
                 order by
                   (p.lifecycle_status = 'ACTIVE') desc,
                   pg_catalog.lower(p.display_name) asc,
                   p.project_id asc
               ),
               '[]'::jsonb
             )
        into v_project_options
        from public.direct_entry_projects p
        left join public.attendance_branches cb
          on cb.branch_id = p.branch_id;
    end if;

    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'warehouse_id', w.warehouse_id,
                 'branch_id', w.branch_id,
                 'warehouse_code', w.warehouse_code,
                 'display_name', w.display_name,
                 'warehouse_kind', w.warehouse_kind,
                 'is_default', w.is_default,
                 'custodian_app_user_id', w.custodian_app_user_id,
                 'custodian_display_name', case
                   when w.custodian_app_user_id is null then null
                   else (public.branch__internal_person_summary(w.custodian_app_user_id))->>'display_name'
                 end,
                 'address_or_location', w.address_or_location,
                 'notes', w.notes,
                 'active', w.active,
                 'version', w.version,
                 'updated_at', public.branch__internal_iso_utc(w.updated_at)
               )
               order by w.is_default desc, w.active desc, w.warehouse_code asc
             ),
             '[]'::jsonb
           )
      into v_warehouses
      from public.branch_warehouses w
     where w.branch_id = v_branch.branch_id;

    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'attachment_id', att.attachment_id,
                 'category', att.category,
                 'title', att.title,
                 'file_name', att.file_name,
                 'mime_type', att.mime_type,
                 'byte_size', att.byte_size,
                 'uploaded_by_display_name', (public.branch__internal_person_summary(att.uploaded_by_user_id))->>'display_name',
                 'created_at', public.branch__internal_iso_utc(att.created_at)
               )
               order by att.created_at desc, att.attachment_id desc
             ),
             '[]'::jsonb
           )
      into v_attachments
      from public.company_attachments att
     where att.owner_kind = 'BRANCH'
       and att.owner_id = v_branch.branch_id
       and att.deleted_at is null
       and (v_can_view_lease or att.category <> 'LEASE_CONTRACT');

    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'event_id', e.event_id,
                 'event_kind', e.event_kind,
                 'summary', e.summary,
                 'payload', case
                   when e.event_kind = 'LEASE_UPDATED' and not v_can_view_lease then '{}'::jsonb
                   else e.payload_json
                 end,
                 'actor_display_name', (public.branch__internal_person_summary(e.actor_user_id))->>'display_name',
                 'occurred_at', public.branch__internal_iso_utc(e.occurred_at)
               )
               order by e.occurred_at desc, e.event_id desc
             ),
             '[]'::jsonb
           )
      into v_events
      from (
        select ev.*
          from public.branch_events ev
         where ev.branch_id = v_branch.branch_id
         order by ev.occurred_at desc, ev.event_id desc
         limit 100
      ) e;
  end if;

  return pg_catalog.jsonb_build_object(
    'permissions', v_permissions,
    'profile', v_profile,
    'provinces', v_provinces,
    'employee_options', v_employee_options,
    'leaders', v_leaders,
    'staff', pg_catalog.jsonb_build_object(
      'active_assigned_count', v_active_assigned_count,
      'checked_in_today_count', v_checked_in_today_count,
      'assignments', v_staff_assignments
    ),
    'projects', pg_catalog.jsonb_build_object(
      'linked_projects', v_linked_projects,
      'project_options', v_project_options
    ),
    'warehouses', v_warehouses,
    'attachments', v_attachments,
    'events', v_events
  );
end;
$function$;

revoke all on function public.branch_get_detail_v1(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.branch_get_detail_v1(uuid, uuid, uuid)
  to service_role;

-- 6.4 public.branch_upsert_v1
create or replace function public.branch_upsert_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_branch_id uuid,
  p_branch_code text,
  p_display_name text,
  p_branch_kind text,
  p_lifecycle_status text,
  p_address text,
  p_province_id uuid,
  p_phone text,
  p_email text,
  p_latitude double precision,
  p_longitude double precision,
  p_geofence_radius_meters integer,
  p_opened_on date,
  p_closed_on date,
  p_operational_notes text,
  p_expected_version integer,
  p_idempotency_key uuid,
  p_request_fingerprint text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_idem public.branch_mutation_idempotency%rowtype;
  v_current public.attendance_branches%rowtype;
  v_saved public.attendance_branches%rowtype;
  v_hq_cur public.attendance_hq_location_revisions%rowtype;
  v_hq_eff timestamptz;
  v_branch_code text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_branch_code, '')));
  v_display_name text := pg_catalog.btrim(coalesce(p_display_name, ''));
  v_branch_kind text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_branch_kind, 'BRANCH')));
  v_lifecycle_status text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_lifecycle_status, 'ACTIVE')));
  v_address text := pg_catalog.btrim(coalesce(p_address, ''));
  v_phone text := pg_catalog.btrim(coalesce(p_phone, ''));
  v_email text := pg_catalog.btrim(coalesce(p_email, ''));
  v_radius integer := coalesce(p_geofence_radius_meters, 200);
  v_notes text;
  v_active boolean;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_resp jsonb;
begin
  v_access := public.branch__internal_actor_access(p_auth_subject, p_app_user_id);

  if not ((v_access->>'is_admin_or_bod')::boolean or (v_access->>'is_hr_operator')::boolean) then
    raise exception 'BRANCH_FORBIDDEN' using errcode = '42501';
  end if;

  if p_idempotency_key is null
     or p_request_fingerprint is null
     or p_request_fingerprint !~ '^[0-9a-f]{64}$' then
    raise exception 'IDEMPOTENCY_KEY_INVALID' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('attendance_branches_write'),
    0
  );

  select *
    into v_idem
    from public.branch_mutation_idempotency i
   where i.idempotency_key = p_idempotency_key;

  if found then
    if v_idem.request_fingerprint <> p_request_fingerprint or v_idem.operation_kind <> 'BRANCH_UPSERT' then
      raise exception 'IDEMPOTENCY_CONFLICT' using errcode = '23505';
    end if;
    return v_idem.response_json || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  if v_branch_code !~ '^[A-Z0-9][A-Z0-9._:-]{0,63}$'
     or pg_catalog.length(v_display_name) not between 1 and 256
     or v_display_name ~ '[\x00-\x1F\x7F]'
     or v_branch_kind not in ('HO', 'BRANCH')
     or v_lifecycle_status not in ('PREPARING', 'ACTIVE', 'PAUSED', 'CLOSED')
     or pg_catalog.length(v_address) > 500
     or v_address ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
     or pg_catalog.length(v_phone) > 32
     or v_phone ~ '[\x00-\x1F\x7F]'
     or pg_catalog.length(v_email) > 160
     or v_email ~ '[\x00-\x1F\x7F]'
     or v_radius not between 50 and 2000
     or (p_closed_on is not null and p_opened_on is not null and p_closed_on < p_opened_on)
     or (p_latitude is null) <> (p_longitude is null)
     or (
       p_latitude is not null
       and (
         p_latitude in ('NaN'::double precision, 'Infinity'::double precision, '-Infinity'::double precision)
         or p_latitude < -90.0 or p_latitude > 90.0
       )
     )
     or (
       p_longitude is not null
       and (
         p_longitude in ('NaN'::double precision, 'Infinity'::double precision, '-Infinity'::double precision)
         or p_longitude < -180.0 or p_longitude > 180.0
       )
     )
     or p_expected_version is null
     or p_expected_version < 0 then
    raise exception 'BRANCH_INPUT_INVALID' using errcode = '22023';
  end if;

  if p_province_id is not null and not exists (
    select 1
      from public.administrative_provinces prov
     where prov.province_id = p_province_id
  ) then
    raise exception 'BRANCH_PROVINCE_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_active := (v_lifecycle_status = 'ACTIVE');

  if p_branch_id is null then
    if p_expected_version <> 0 then
      raise exception 'BRANCH_VERSION_CONFLICT' using errcode = 'PT409';
    end if;

    v_notes := pg_catalog.btrim(coalesce(p_operational_notes, ''));
    if pg_catalog.length(v_notes) > 4000 then
      raise exception 'BRANCH_INPUT_INVALID' using errcode = '22023';
    end if;

    if v_branch_kind = 'HO' then
      if v_branch_code <> 'HO' or v_lifecycle_status <> 'ACTIVE' then
        raise exception 'BRANCH_HO_IMMUTABLE' using errcode = '22023';
      end if;
      if exists (select 1 from public.attendance_branches b where b.branch_kind = 'HO') then
        raise exception 'BRANCH_SINGLE_HO_CONFLICT' using errcode = 'PT409';
      end if;
      if (p_latitude is null or p_longitude is null)
         and exists (select 1 from public.attendance_hq_location_revisions) then
        raise exception 'BRANCH_INPUT_INVALID' using errcode = '22023';
      end if;
    elsif v_branch_code = 'HO' then
      raise exception 'BRANCH_CODE_CONFLICT' using errcode = 'PT409';
    end if;

    if exists (
      select 1
        from public.attendance_branches b
       where b.branch_code = v_branch_code
    ) then
      raise exception 'BRANCH_CODE_CONFLICT' using errcode = 'PT409';
    end if;

    insert into public.attendance_branches (
      branch_code,
      display_name,
      branch_kind,
      lifecycle_status,
      address,
      province_id,
      phone,
      email,
      latitude,
      longitude,
      geofence_radius_meters,
      opened_on,
      closed_on,
      operational_notes,
      active,
      version,
      created_at,
      updated_at,
      created_by_user_id,
      updated_by_user_id
    )
    values (
      v_branch_code,
      v_display_name,
      v_branch_kind,
      v_lifecycle_status,
      v_address,
      p_province_id,
      v_phone,
      v_email,
      p_latitude,
      p_longitude,
      v_radius,
      p_opened_on,
      p_closed_on,
      v_notes,
      v_active,
      1,
      v_now,
      v_now,
      p_app_user_id,
      p_app_user_id
    )
    returning * into v_saved;

    insert into public.attendance_branch_revisions (
      branch_id,
      version,
      action,
      branch_code,
      display_name,
      address,
      latitude,
      longitude,
      active,
      effective_from,
      actor_user_id,
      idempotency_key,
      request_fingerprint
    )
    values (
      v_saved.branch_id,
      v_saved.version,
      'CREATE',
      v_saved.branch_code,
      v_saved.display_name,
      v_saved.address,
      v_saved.latitude,
      v_saved.longitude,
      v_saved.active,
      v_now,
      p_app_user_id,
      p_idempotency_key,
      p_request_fingerprint
    );

    perform public.branch__internal_ensure_default_warehouses(v_saved.branch_id, p_app_user_id);

    insert into public.branch_events (
      branch_id,
      event_kind,
      summary,
      payload_json,
      actor_user_id,
      occurred_at
    )
    values (
      v_saved.branch_id,
      'BRANCH_CREATED',
      'Khởi tạo hồ sơ chi nhánh ' || v_saved.display_name || ' (' || v_saved.branch_code || ')',
      pg_catalog.jsonb_build_object(
        'branch_code', v_saved.branch_code,
        'display_name', v_saved.display_name,
        'branch_kind', v_saved.branch_kind,
        'lifecycle_status', v_saved.lifecycle_status
      ),
      p_app_user_id,
      v_now
    );
  else
    select *
      into v_current
      from public.attendance_branches b
     where b.branch_id = p_branch_id
     for update;

    if not found then
      raise exception 'BRANCH_NOT_FOUND' using errcode = 'P0002';
    end if;

    if v_current.version <> p_expected_version then
      raise exception 'BRANCH_VERSION_CONFLICT' using errcode = 'PT409';
    end if;

    if v_current.branch_kind = 'HO' then
      if v_branch_code <> 'HO'
         or (p_branch_kind is not null and v_branch_kind <> 'HO')
         or v_lifecycle_status <> 'ACTIVE' then
        raise exception 'BRANCH_HO_IMMUTABLE' using errcode = '22023';
      end if;
      if (p_latitude is null or p_longitude is null)
         and (
           v_current.latitude is not null
           or v_current.longitude is not null
           or exists (select 1 from public.attendance_hq_location_revisions)
         ) then
        raise exception 'BRANCH_INPUT_INVALID' using errcode = '22023';
      end if;
      v_branch_kind := 'HO';
    else
      if v_branch_kind = 'HO' or v_branch_code = 'HO' then
        raise exception 'BRANCH_HO_IMMUTABLE' using errcode = '22023';
      end if;
    end if;

    if exists (
      select 1
        from public.attendance_branches b
       where b.branch_code = v_branch_code
         and b.branch_id <> p_branch_id
    ) then
      raise exception 'BRANCH_CODE_CONFLICT' using errcode = 'PT409';
    end if;

    v_notes := case
      when p_operational_notes is null then v_current.operational_notes
      else pg_catalog.btrim(p_operational_notes)
    end;
    if pg_catalog.length(v_notes) > 4000 then
      raise exception 'BRANCH_INPUT_INVALID' using errcode = '22023';
    end if;

    update public.attendance_branches
       set branch_code = v_branch_code,
           display_name = v_display_name,
           lifecycle_status = v_lifecycle_status,
           address = v_address,
           province_id = p_province_id,
           phone = v_phone,
           email = v_email,
           latitude = p_latitude,
           longitude = p_longitude,
           geofence_radius_meters = v_radius,
           opened_on = p_opened_on,
           closed_on = p_closed_on,
           operational_notes = v_notes,
           active = v_active,
           version = v_current.version + 1,
           updated_at = v_now,
           updated_by_user_id = p_app_user_id
     where branch_id = p_branch_id
     returning * into v_saved;

    insert into public.attendance_branch_revisions (
      branch_id,
      version,
      action,
      branch_code,
      display_name,
      address,
      latitude,
      longitude,
      active,
      effective_from,
      actor_user_id,
      idempotency_key,
      request_fingerprint
    )
    values (
      v_saved.branch_id,
      v_saved.version,
      'UPDATE',
      v_saved.branch_code,
      v_saved.display_name,
      v_saved.address,
      v_saved.latitude,
      v_saved.longitude,
      v_saved.active,
      v_now,
      p_app_user_id,
      p_idempotency_key,
      p_request_fingerprint
    );

    insert into public.branch_events (
      branch_id,
      event_kind,
      summary,
      payload_json,
      actor_user_id,
      occurred_at
    )
    values (
      v_saved.branch_id,
      'BRANCH_UPDATED',
      'Cập nhật thông tin hồ sơ chi nhánh ' || v_saved.display_name,
      pg_catalog.jsonb_build_object(
        'branch_code', v_saved.branch_code,
        'display_name', v_saved.display_name,
        'lifecycle_status', v_saved.lifecycle_status,
        'geofence_radius_meters', v_saved.geofence_radius_meters
      ),
      p_app_user_id,
      v_now
    );
  end if;

  -- Bidirectional sync: HO GPS -> attendance_hq_location_revisions
  if v_saved.branch_kind = 'HO' and v_saved.latitude is not null and v_saved.longitude is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('attendance_hq_location', 0)
    );

    select h.*
      into v_hq_cur
      from public.attendance_hq_location_revisions h
     order by h.version desc
     limit 1;

    if not found
       or v_hq_cur.latitude is distinct from v_saved.latitude
       or v_hq_cur.longitude is distinct from v_saved.longitude then
      v_hq_eff := greatest(
        v_now,
        coalesce(v_hq_cur.effective_from + interval '1 microsecond', '-infinity'::timestamp with time zone)
      );

      insert into public.attendance_hq_location_revisions (
        version,
        latitude,
        longitude,
        effective_from,
        configured_by_user_id,
        idempotency_key,
        request_fingerprint
      )
      values (
        coalesce(v_hq_cur.version, 0) + 1,
        v_saved.latitude,
        v_saved.longitude,
        v_hq_eff,
        p_app_user_id,
        p_idempotency_key,
        p_request_fingerprint
      );
    end if;
  end if;

  v_resp := pg_catalog.jsonb_build_object(
    'replayed', false,
    'branch_id', v_saved.branch_id,
    'version', v_saved.version
  );

  insert into public.branch_mutation_idempotency (
    idempotency_key,
    operation_kind,
    actor_user_id,
    request_fingerprint,
    response_json,
    created_at
  )
  values (
    p_idempotency_key,
    'BRANCH_UPSERT',
    p_app_user_id,
    p_request_fingerprint,
    v_resp,
    v_now
  );

  return v_resp;
end;
$function$;

revoke all on function public.branch_upsert_v1(
  uuid, uuid, uuid, text, text, text, text, text, uuid, text, text,
  double precision, double precision, integer, date, date, text, integer, uuid, text
) from public, anon, authenticated, service_role;
grant execute on function public.branch_upsert_v1(
  uuid, uuid, uuid, text, text, text, text, text, uuid, text, text,
  double precision, double precision, integer, date, date, text, integer, uuid, text
) to service_role;

-- 6.5 public.branch_update_notes_v1
create or replace function public.branch_update_notes_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_branch_id uuid,
  p_operational_notes text,
  p_expected_version integer,
  p_idempotency_key uuid,
  p_request_fingerprint text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_managed_ids uuid[];
  v_idem public.branch_mutation_idempotency%rowtype;
  v_current public.attendance_branches%rowtype;
  v_notes text := pg_catalog.btrim(coalesce(p_operational_notes, ''));
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_new_version integer;
  v_resp jsonb;
begin
  v_access := public.branch__internal_actor_access(p_auth_subject, p_app_user_id);

  if p_branch_id is null then
    raise exception 'BRANCH_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_managed_ids := coalesce(
    array(select (pg_catalog.jsonb_array_elements_text(v_access->'managed_branch_ids'))::uuid),
    array[]::uuid[]
  );

  if not (
    (v_access->>'is_admin_or_bod')::boolean
    or (v_access->>'is_hr_operator')::boolean
    or p_branch_id = any(v_managed_ids)
  ) then
    raise exception 'BRANCH_FORBIDDEN' using errcode = '42501';
  end if;

  if p_idempotency_key is null
     or p_request_fingerprint is null
     or p_request_fingerprint !~ '^[0-9a-f]{64}$' then
    raise exception 'IDEMPOTENCY_KEY_INVALID' using errcode = '22023';
  end if;

  if pg_catalog.length(v_notes) > 4000
     or p_expected_version is null
     or p_expected_version < 1 then
    raise exception 'BRANCH_INPUT_INVALID' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('attendance_branches_write'),
    0
  );

  select *
    into v_idem
    from public.branch_mutation_idempotency i
   where i.idempotency_key = p_idempotency_key;

  if found then
    if v_idem.request_fingerprint <> p_request_fingerprint or v_idem.operation_kind <> 'BRANCH_UPDATE_NOTES' then
      raise exception 'IDEMPOTENCY_CONFLICT' using errcode = '23505';
    end if;
    return v_idem.response_json || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  select *
    into v_current
    from public.attendance_branches b
   where b.branch_id = p_branch_id
   for update;

  if not found then
    raise exception 'BRANCH_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_current.version <> p_expected_version then
    raise exception 'BRANCH_VERSION_CONFLICT' using errcode = 'PT409';
  end if;

  v_new_version := v_current.version + 1;

  update public.attendance_branches
     set operational_notes = v_notes,
         version = v_new_version,
         updated_at = v_now,
         updated_by_user_id = p_app_user_id
   where branch_id = p_branch_id;

  insert into public.branch_events (
    branch_id,
    event_kind,
    summary,
    payload_json,
    actor_user_id,
    occurred_at
  )
  values (
    p_branch_id,
    'NOTES_UPDATED',
    'Cập nhật ghi chú vận hành chi nhánh',
    pg_catalog.jsonb_build_object('notes_length', pg_catalog.length(v_notes)),
    p_app_user_id,
    v_now
  );

  v_resp := pg_catalog.jsonb_build_object(
    'replayed', false,
    'version', v_new_version
  );

  insert into public.branch_mutation_idempotency (
    idempotency_key,
    operation_kind,
    actor_user_id,
    request_fingerprint,
    response_json,
    created_at
  )
  values (
    p_idempotency_key,
    'BRANCH_UPDATE_NOTES',
    p_app_user_id,
    p_request_fingerprint,
    v_resp,
    v_now
  );

  return v_resp;
end;
$function$;

revoke all on function public.branch_update_notes_v1(uuid, uuid, uuid, text, integer, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.branch_update_notes_v1(uuid, uuid, uuid, text, integer, uuid, text)
  to service_role;

-- 6.6 public.branch_update_lease_v1
create or replace function public.branch_update_lease_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_branch_id uuid,
  p_landlord_name text,
  p_landlord_phone text,
  p_area_sqm numeric,
  p_monthly_rent_vnd bigint,
  p_deposit_vnd bigint,
  p_start_date date,
  p_end_date date,
  p_payment_day smallint,
  p_expected_version integer,
  p_idempotency_key uuid,
  p_request_fingerprint text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_idem public.branch_mutation_idempotency%rowtype;
  v_current public.attendance_branches%rowtype;
  v_landlord_name text := nullif(pg_catalog.btrim(coalesce(p_landlord_name, '')), '');
  v_landlord_phone text := nullif(pg_catalog.btrim(coalesce(p_landlord_phone, '')), '');
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_new_version integer;
  v_resp jsonb;
begin
  v_access := public.branch__internal_actor_access(p_auth_subject, p_app_user_id);

  if not ((v_access->>'is_admin_or_bod')::boolean or (v_access->>'is_finance_viewer')::boolean) then
    raise exception 'BRANCH_FORBIDDEN' using errcode = '42501';
  end if;

  if p_branch_id is null then
    raise exception 'BRANCH_NOT_FOUND' using errcode = 'P0002';
  end if;

  if p_idempotency_key is null
     or p_request_fingerprint is null
     or p_request_fingerprint !~ '^[0-9a-f]{64}$' then
    raise exception 'IDEMPOTENCY_KEY_INVALID' using errcode = '22023';
  end if;

  if (v_landlord_name is not null and (pg_catalog.length(v_landlord_name) > 256 or v_landlord_name ~ '[\x00-\x1F\x7F]'))
     or (v_landlord_phone is not null and (pg_catalog.length(v_landlord_phone) > 32 or v_landlord_phone ~ '[\x00-\x1F\x7F]'))
     or (p_area_sqm is not null and (p_area_sqm <= 0 or p_area_sqm > 1000000))
     or (p_monthly_rent_vnd is not null and (p_monthly_rent_vnd < 0 or p_monthly_rent_vnd > 100000000000))
     or (p_deposit_vnd is not null and (p_deposit_vnd < 0 or p_deposit_vnd > 100000000000))
     or (p_end_date is not null and p_start_date is not null and p_end_date < p_start_date)
     or (p_payment_day is not null and (p_payment_day < 1 or p_payment_day > 31))
     or p_expected_version is null
     or p_expected_version < 1 then
    raise exception 'BRANCH_INPUT_INVALID' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('attendance_branches_write'),
    0
  );

  select *
    into v_idem
    from public.branch_mutation_idempotency i
   where i.idempotency_key = p_idempotency_key;

  if found then
    if v_idem.request_fingerprint <> p_request_fingerprint or v_idem.operation_kind <> 'BRANCH_UPDATE_LEASE' then
      raise exception 'IDEMPOTENCY_CONFLICT' using errcode = '23505';
    end if;
    return v_idem.response_json || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  select *
    into v_current
    from public.attendance_branches b
   where b.branch_id = p_branch_id
   for update;

  if not found then
    raise exception 'BRANCH_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_current.version <> p_expected_version then
    raise exception 'BRANCH_VERSION_CONFLICT' using errcode = 'PT409';
  end if;

  v_new_version := v_current.version + 1;

  update public.attendance_branches
     set lease_landlord_name = v_landlord_name,
         lease_landlord_phone = v_landlord_phone,
         lease_area_sqm = case when p_area_sqm is null then null else pg_catalog.round(p_area_sqm, 2) end,
         lease_monthly_rent_vnd = p_monthly_rent_vnd,
         lease_deposit_vnd = p_deposit_vnd,
         lease_start_date = p_start_date,
         lease_end_date = p_end_date,
         lease_payment_day = p_payment_day,
         version = v_new_version,
         updated_at = v_now,
         updated_by_user_id = p_app_user_id
   where branch_id = p_branch_id;

  -- SECURITY INVARIANT: summary NEVER includes rent/deposit/phone; sensitive
  -- details reside strictly inside payload_json, which branch_get_detail_v1
  -- redacts to '{}'::jsonb for callers without can_view_lease.
  insert into public.branch_events (
    branch_id,
    event_kind,
    summary,
    payload_json,
    actor_user_id,
    occurred_at
  )
  values (
    p_branch_id,
    'LEASE_UPDATED',
    'Cập nhật thông tin hợp đồng thuê mặt bằng',
    pg_catalog.jsonb_build_object(
      'landlord_name', v_landlord_name,
      'landlord_phone', v_landlord_phone,
      'area_sqm', case when p_area_sqm is null then null else pg_catalog.round(p_area_sqm, 2)::double precision end,
      'monthly_rent_vnd', p_monthly_rent_vnd,
      'deposit_vnd', p_deposit_vnd,
      'start_date', case when p_start_date is null then null else p_start_date::text end,
      'end_date', case when p_end_date is null then null else p_end_date::text end,
      'payment_day', p_payment_day
    ),
    p_app_user_id,
    v_now
  );

  v_resp := pg_catalog.jsonb_build_object(
    'replayed', false,
    'version', v_new_version
  );

  insert into public.branch_mutation_idempotency (
    idempotency_key,
    operation_kind,
    actor_user_id,
    request_fingerprint,
    response_json,
    created_at
  )
  values (
    p_idempotency_key,
    'BRANCH_UPDATE_LEASE',
    p_app_user_id,
    p_request_fingerprint,
    v_resp,
    v_now
  );

  return v_resp;
end;
$function$;

revoke all on function public.branch_update_lease_v1(
  uuid, uuid, uuid, text, text, numeric, bigint, bigint, date, date, smallint, integer, uuid, text
) from public, anon, authenticated, service_role;
grant execute on function public.branch_update_lease_v1(
  uuid, uuid, uuid, text, text, numeric, bigint, bigint, date, date, smallint, integer, uuid, text
) to service_role;

-- 6.7 public.branch_assign_leader_v1
create or replace function public.branch_assign_leader_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_branch_id uuid,
  p_target_app_user_id uuid,
  p_role_kind text,
  p_valid_from date,
  p_note text,
  p_idempotency_key uuid,
  p_request_fingerprint text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_today_vn date;
  v_idem public.branch_mutation_idempotency%rowtype;
  v_branch public.attendance_branches%rowtype;
  v_target public.direct_entry_app_users%rowtype;
  v_role_kind text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_role_kind, '')));
  v_note text := pg_catalog.btrim(coalesce(p_note, ''));
  v_valid_from date;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_inserted public.branch_manager_assignments%rowtype;
  v_target_summary jsonb;
  v_resp jsonb;
begin
  v_access := public.branch__internal_actor_access(p_auth_subject, p_app_user_id);
  v_today_vn := (v_access->>'today_vn')::date;

  if not ((v_access->>'is_admin_or_bod')::boolean or (v_access->>'is_hr_operator')::boolean) then
    raise exception 'BRANCH_FORBIDDEN' using errcode = '42501';
  end if;

  if p_idempotency_key is null
     or p_request_fingerprint is null
     or p_request_fingerprint !~ '^[0-9a-f]{64}$' then
    raise exception 'IDEMPOTENCY_KEY_INVALID' using errcode = '22023';
  end if;

  v_valid_from := coalesce(p_valid_from, v_today_vn);

  if p_branch_id is null then
    raise exception 'BRANCH_NOT_FOUND' using errcode = 'P0002';
  end if;

  if p_target_app_user_id is null
     or v_role_kind not in ('MANAGER', 'CUSTODIAN')
     or v_valid_from in ('infinity'::date, '-infinity'::date)
     or pg_catalog.length(v_note) > 1000 then
    raise exception 'BRANCH_INPUT_INVALID' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('branch_manager_assignments'),
    pg_catalog.hashtext(p_branch_id::text)
  );

  select *
    into v_idem
    from public.branch_mutation_idempotency i
   where i.idempotency_key = p_idempotency_key;

  if found then
    if v_idem.request_fingerprint <> p_request_fingerprint or v_idem.operation_kind <> 'BRANCH_ASSIGN_LEADER' then
      raise exception 'IDEMPOTENCY_CONFLICT' using errcode = '23505';
    end if;
    return v_idem.response_json || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  select *
    into v_branch
    from public.attendance_branches b
   where b.branch_id = p_branch_id
   for share;

  if not found then
    raise exception 'BRANCH_NOT_FOUND' using errcode = 'P0002';
  end if;

  select *
    into v_target
    from public.direct_entry_app_users u
   where u.app_user_id = p_target_app_user_id
   for share;

  if not found
     or v_target.enabled is distinct from true
     or public.partner__internal_is_partner_app_user(p_target_app_user_id)
     or public.worker_account__internal_is_worker_app_user(p_target_app_user_id)
     or public.direct_entry_authz__internal_is_external_account(p_target_app_user_id)
     or public.attendance__internal_is_non_employee_account(p_target_app_user_id, v_now)
     or public.attendance__internal_is_person_inactive_as_of(p_target_app_user_id, v_now) then
    raise exception 'BRANCH_TARGET_USER_INVALID' using errcode = '22023';
  end if;

  begin
    insert into public.branch_manager_assignments (
      branch_id,
      app_user_id,
      role_kind,
      valid_from,
      valid_to,
      note,
      assigned_by_user_id,
      version,
      idempotency_key,
      request_fingerprint,
      created_at,
      updated_at
    )
    values (
      p_branch_id,
      p_target_app_user_id,
      v_role_kind,
      v_valid_from,
      null,
      v_note,
      p_app_user_id,
      1,
      p_idempotency_key,
      p_request_fingerprint,
      v_now,
      v_now
    )
    returning * into v_inserted;
  exception
    when unique_violation then
      raise exception 'BRANCH_MANAGER_INTERVAL_OVERLAP' using errcode = 'PT409';
  end;

  v_target_summary := public.branch__internal_person_summary(p_target_app_user_id);

  insert into public.branch_events (
    branch_id,
    event_kind,
    summary,
    payload_json,
    actor_user_id,
    occurred_at
  )
  values (
    p_branch_id,
    'MANAGER_ASSIGNED',
    case
      when v_role_kind = 'MANAGER' then 'Bổ nhiệm Trưởng chi nhánh: ' || coalesce(v_target_summary->>'display_name', '')
      else 'Bổ nhiệm Phụ trách tài sản/kho: ' || coalesce(v_target_summary->>'display_name', '')
    end,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_inserted.assignment_id,
      'app_user_id', p_target_app_user_id,
      'role_kind', v_role_kind,
      'valid_from', v_valid_from::text
    ),
    p_app_user_id,
    v_now
  );

  v_resp := pg_catalog.jsonb_build_object(
    'replayed', false,
    'assignment_id', v_inserted.assignment_id
  );

  insert into public.branch_mutation_idempotency (
    idempotency_key,
    operation_kind,
    actor_user_id,
    request_fingerprint,
    response_json,
    created_at
  )
  values (
    p_idempotency_key,
    'BRANCH_ASSIGN_LEADER',
    p_app_user_id,
    p_request_fingerprint,
    v_resp,
    v_now
  );

  return v_resp;
end;
$function$;

revoke all on function public.branch_assign_leader_v1(
  uuid, uuid, uuid, uuid, text, date, text, uuid, text
) from public, anon, authenticated, service_role;
grant execute on function public.branch_assign_leader_v1(
  uuid, uuid, uuid, uuid, text, date, text, uuid, text
) to service_role;

-- 6.8 public.branch_revoke_leader_v1
create or replace function public.branch_revoke_leader_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_branch_id uuid,
  p_assignment_id uuid,
  p_valid_to date,
  p_reason text,
  p_expected_version integer,
  p_idempotency_key uuid,
  p_request_fingerprint text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_today_vn date;
  v_idem public.branch_mutation_idempotency%rowtype;
  v_current public.branch_manager_assignments%rowtype;
  v_reason text := nullif(pg_catalog.btrim(coalesce(p_reason, '')), '');
  v_valid_to date;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_target_summary jsonb;
  v_resp jsonb;
begin
  v_access := public.branch__internal_actor_access(p_auth_subject, p_app_user_id);
  v_today_vn := (v_access->>'today_vn')::date;

  if not ((v_access->>'is_admin_or_bod')::boolean or (v_access->>'is_hr_operator')::boolean) then
    raise exception 'BRANCH_FORBIDDEN' using errcode = '42501';
  end if;

  if p_idempotency_key is null
     or p_request_fingerprint is null
     or p_request_fingerprint !~ '^[0-9a-f]{64}$' then
    raise exception 'IDEMPOTENCY_KEY_INVALID' using errcode = '22023';
  end if;

  if p_branch_id is null or p_assignment_id is null then
    raise exception 'BRANCH_ASSIGNMENT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if p_expected_version is null
     or p_expected_version < 1
     or (v_reason is not null and pg_catalog.length(v_reason) > 1000) then
    raise exception 'BRANCH_INPUT_INVALID' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('branch_manager_assignments'),
    pg_catalog.hashtext(p_branch_id::text)
  );

  select *
    into v_idem
    from public.branch_mutation_idempotency i
   where i.idempotency_key = p_idempotency_key;

  if found then
    if v_idem.request_fingerprint <> p_request_fingerprint or v_idem.operation_kind <> 'BRANCH_REVOKE_LEADER' then
      raise exception 'IDEMPOTENCY_CONFLICT' using errcode = '23505';
    end if;
    return v_idem.response_json || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  select *
    into v_current
    from public.branch_manager_assignments a
   where a.assignment_id = p_assignment_id
     and a.branch_id = p_branch_id
   for update;

  if not found then
    raise exception 'BRANCH_ASSIGNMENT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_current.version <> p_expected_version then
    raise exception 'BRANCH_VERSION_CONFLICT' using errcode = 'PT409';
  end if;

  if v_current.revoked_at is not null then
    raise exception 'BRANCH_ASSIGNMENT_ALREADY_CLOSED' using errcode = 'PT409';
  end if;

  v_valid_to := coalesce(p_valid_to, greatest(v_current.valid_from, v_today_vn));
  if v_valid_to < v_current.valid_from then
    raise exception 'BRANCH_INPUT_INVALID' using errcode = '22023';
  end if;

  update public.branch_manager_assignments
     set valid_to = v_valid_to,
         revoked_at = v_now,
         revoked_by_user_id = p_app_user_id,
         revoke_reason = v_reason,
         version = v_current.version + 1,
         revoke_idempotency_key = p_idempotency_key,
         revoke_request_fingerprint = p_request_fingerprint,
         updated_at = v_now
   where assignment_id = p_assignment_id;

  v_target_summary := public.branch__internal_person_summary(v_current.app_user_id);

  insert into public.branch_events (
    branch_id,
    event_kind,
    summary,
    payload_json,
    actor_user_id,
    occurred_at
  )
  values (
    p_branch_id,
    'MANAGER_REVOKED',
    case
      when v_current.role_kind = 'MANAGER' then 'Miễn nhiệm Trưởng chi nhánh: ' || coalesce(v_target_summary->>'display_name', '')
      else 'Miễn nhiệm Phụ trách tài sản/kho: ' || coalesce(v_target_summary->>'display_name', '')
    end,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_current.assignment_id,
      'app_user_id', v_current.app_user_id,
      'role_kind', v_current.role_kind,
      'valid_to', v_valid_to::text
    ),
    p_app_user_id,
    v_now
  );

  v_resp := pg_catalog.jsonb_build_object('replayed', false);

  insert into public.branch_mutation_idempotency (
    idempotency_key,
    operation_kind,
    actor_user_id,
    request_fingerprint,
    response_json,
    created_at
  )
  values (
    p_idempotency_key,
    'BRANCH_REVOKE_LEADER',
    p_app_user_id,
    p_request_fingerprint,
    v_resp,
    v_now
  );

  return v_resp;
end;
$function$;

revoke all on function public.branch_revoke_leader_v1(
  uuid, uuid, uuid, uuid, date, text, integer, uuid, text
) from public, anon, authenticated, service_role;
grant execute on function public.branch_revoke_leader_v1(
  uuid, uuid, uuid, uuid, date, text, integer, uuid, text
) to service_role;

-- 6.9 public.branch_assign_staff_v1
create or replace function public.branch_assign_staff_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_branch_id uuid,
  p_target_app_user_id uuid,
  p_valid_from date,
  p_idempotency_key uuid,
  p_request_fingerprint text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_today_vn date;
  v_idem public.branch_mutation_idempotency%rowtype;
  v_branch public.attendance_branches%rowtype;
  v_target_user public.direct_entry_app_users%rowtype;
  v_valid_from date;
  v_lock_person_ids uuid[];
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_inserted public.attendance_branch_assignments%rowtype;
  v_target_summary jsonb;
  v_resp jsonb;
begin
  v_access := public.branch__internal_actor_access(p_auth_subject, p_app_user_id);
  v_today_vn := (v_access->>'today_vn')::date;

  if not ((v_access->>'is_admin_or_bod')::boolean or (v_access->>'is_hr_operator')::boolean) then
    raise exception 'BRANCH_FORBIDDEN' using errcode = '42501';
  end if;

  if p_idempotency_key is null
     or p_request_fingerprint is null
     or p_request_fingerprint !~ '^[0-9a-f]{64}$' then
    raise exception 'IDEMPOTENCY_KEY_INVALID' using errcode = '22023';
  end if;

  if p_branch_id is null then
    raise exception 'BRANCH_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_valid_from := coalesce(p_valid_from, v_today_vn);
  if p_target_app_user_id is null or v_valid_from in ('infinity'::date, '-infinity'::date) then
    raise exception 'BRANCH_INPUT_INVALID' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('attendance_branch_assignments_user'),
    pg_catalog.hashtext(p_target_app_user_id::text)
  );

  select *
    into v_idem
    from public.branch_mutation_idempotency i
   where i.idempotency_key = p_idempotency_key;

  if found then
    if v_idem.request_fingerprint <> p_request_fingerprint or v_idem.operation_kind <> 'BRANCH_ASSIGN_STAFF' then
      raise exception 'IDEMPOTENCY_CONFLICT' using errcode = '23505';
    end if;
    return v_idem.response_json || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  select pg_catalog.array_agg(distinct l.person_id order by l.person_id asc)
    into v_lock_person_ids
    from public.organization_account_person_links l
   where l.app_user_id = p_target_app_user_id
     and l.ended_at is null;

  if coalesce(pg_catalog.cardinality(v_lock_person_ids), 0) > 0 then
    perform op.person_id
      from public.organization_persons op
     where op.person_id = any(v_lock_person_ids)
     order by op.person_id asc
     for share;
  end if;

  select *
    into v_target_user
    from public.direct_entry_app_users u
   where u.app_user_id = p_target_app_user_id
   for share;

  if not found
     or v_target_user.enabled is distinct from true
     or public.partner__internal_is_partner_app_user(p_target_app_user_id)
     or public.worker_account__internal_is_worker_app_user(p_target_app_user_id)
     or public.direct_entry_authz__internal_is_external_account(p_target_app_user_id)
     or public.attendance__internal_is_non_employee_account(p_target_app_user_id, v_now)
     or public.attendance__internal_is_person_inactive_as_of(p_target_app_user_id, v_now) then
    raise exception 'BRANCH_TARGET_USER_INVALID' using errcode = '22023';
  end if;

  select *
    into v_branch
    from public.attendance_branches b
   where b.branch_id = p_branch_id
   for share;

  if not found then
    raise exception 'BRANCH_NOT_FOUND' using errcode = 'P0002';
  end if;

  if not v_branch.active then
    raise exception 'BRANCH_INACTIVE' using errcode = '22023';
  end if;

  begin
    insert into public.attendance_branch_assignments (
      app_user_id,
      branch_id,
      valid_from,
      valid_to,
      version,
      assigned_by_user_id,
      idempotency_key,
      request_fingerprint
    )
    values (
      p_target_app_user_id,
      p_branch_id,
      v_valid_from,
      null,
      1,
      p_app_user_id,
      p_idempotency_key,
      p_request_fingerprint
    )
    returning * into v_inserted;
  exception
    when unique_violation then
      raise exception 'ATTENDANCE_BRANCH_ASSIGNMENT_OVERLAP' using errcode = 'PT409';
  end;

  v_target_summary := public.branch__internal_person_summary(p_target_app_user_id);

  insert into public.branch_events (
    branch_id,
    event_kind,
    summary,
    payload_json,
    actor_user_id,
    occurred_at
  )
  values (
    p_branch_id,
    'STAFF_ASSIGNED',
    'Gán nhân sự về chi nhánh: ' || coalesce(v_target_summary->>'display_name', ''),
    pg_catalog.jsonb_build_object(
      'assignment_id', v_inserted.assignment_id,
      'app_user_id', p_target_app_user_id,
      'valid_from', v_valid_from::text
    ),
    p_app_user_id,
    v_now
  );

  v_resp := pg_catalog.jsonb_build_object(
    'replayed', false,
    'assignment_id', v_inserted.assignment_id
  );

  insert into public.branch_mutation_idempotency (
    idempotency_key,
    operation_kind,
    actor_user_id,
    request_fingerprint,
    response_json,
    created_at
  )
  values (
    p_idempotency_key,
    'BRANCH_ASSIGN_STAFF',
    p_app_user_id,
    p_request_fingerprint,
    v_resp,
    v_now
  );

  return v_resp;
end;
$function$;

revoke all on function public.branch_assign_staff_v1(uuid, uuid, uuid, uuid, date, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.branch_assign_staff_v1(uuid, uuid, uuid, uuid, date, uuid, text)
  to service_role;

-- 6.10 public.branch_unassign_staff_v1
create or replace function public.branch_unassign_staff_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_branch_id uuid,
  p_assignment_id uuid,
  p_valid_to date,
  p_expected_version integer,
  p_idempotency_key uuid,
  p_request_fingerprint text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_today_vn date;
  v_idem public.branch_mutation_idempotency%rowtype;
  v_current public.attendance_branch_assignments%rowtype;
  v_valid_to date;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_target_summary jsonb;
  v_resp jsonb;
begin
  v_access := public.branch__internal_actor_access(p_auth_subject, p_app_user_id);
  v_today_vn := (v_access->>'today_vn')::date;

  if not ((v_access->>'is_admin_or_bod')::boolean or (v_access->>'is_hr_operator')::boolean) then
    raise exception 'BRANCH_FORBIDDEN' using errcode = '42501';
  end if;

  if p_idempotency_key is null
     or p_request_fingerprint is null
     or p_request_fingerprint !~ '^[0-9a-f]{64}$' then
    raise exception 'IDEMPOTENCY_KEY_INVALID' using errcode = '22023';
  end if;

  if p_branch_id is null or p_assignment_id is null then
    raise exception 'BRANCH_ASSIGNMENT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if p_expected_version is null or p_expected_version < 1 then
    raise exception 'BRANCH_INPUT_INVALID' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('attendance_branch_assignments_unassign'),
    pg_catalog.hashtext(p_assignment_id::text)
  );

  select *
    into v_idem
    from public.branch_mutation_idempotency i
   where i.idempotency_key = p_idempotency_key;

  if found then
    if v_idem.request_fingerprint <> p_request_fingerprint or v_idem.operation_kind <> 'BRANCH_UNASSIGN_STAFF' then
      raise exception 'IDEMPOTENCY_CONFLICT' using errcode = '23505';
    end if;
    return v_idem.response_json || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  select *
    into v_current
    from public.attendance_branch_assignments a
   where a.assignment_id = p_assignment_id
     and a.branch_id = p_branch_id
   for update;

  if not found then
    raise exception 'BRANCH_ASSIGNMENT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_current.version <> p_expected_version then
    raise exception 'BRANCH_VERSION_CONFLICT' using errcode = 'PT409';
  end if;

  if v_current.valid_to is not null then
    raise exception 'BRANCH_ASSIGNMENT_ALREADY_CLOSED' using errcode = 'PT409';
  end if;

  v_valid_to := coalesce(p_valid_to, greatest(v_current.valid_from, v_today_vn));
  if v_valid_to < v_current.valid_from then
    raise exception 'BRANCH_INPUT_INVALID' using errcode = '22023';
  end if;

  update public.attendance_branch_assignments
     set valid_to = v_valid_to,
         version = v_current.version + 1,
         revoked_by_user_id = p_app_user_id,
         revoked_at = v_now,
         revoke_idempotency_key = p_idempotency_key,
         revoke_request_fingerprint = p_request_fingerprint,
         updated_at = v_now
   where assignment_id = p_assignment_id;

  v_target_summary := public.branch__internal_person_summary(v_current.app_user_id);

  insert into public.branch_events (
    branch_id,
    event_kind,
    summary,
    payload_json,
    actor_user_id,
    occurred_at
  )
  values (
    p_branch_id,
    'STAFF_UNASSIGNED',
    'Kết thúc gán nhân sự tại chi nhánh: ' || coalesce(v_target_summary->>'display_name', ''),
    pg_catalog.jsonb_build_object(
      'assignment_id', v_current.assignment_id,
      'app_user_id', v_current.app_user_id,
      'valid_to', v_valid_to::text
    ),
    p_app_user_id,
    v_now
  );

  v_resp := pg_catalog.jsonb_build_object('replayed', false);

  insert into public.branch_mutation_idempotency (
    idempotency_key,
    operation_kind,
    actor_user_id,
    request_fingerprint,
    response_json,
    created_at
  )
  values (
    p_idempotency_key,
    'BRANCH_UNASSIGN_STAFF',
    p_app_user_id,
    p_request_fingerprint,
    v_resp,
    v_now
  );

  return v_resp;
end;
$function$;

revoke all on function public.branch_unassign_staff_v1(uuid, uuid, uuid, uuid, date, integer, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.branch_unassign_staff_v1(uuid, uuid, uuid, uuid, date, integer, uuid, text)
  to service_role;

-- 6.11 public.branch_upsert_warehouse_v1
create or replace function public.branch_upsert_warehouse_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_branch_id uuid,
  p_warehouse_id uuid,
  p_warehouse_code text,
  p_display_name text,
  p_warehouse_kind text,
  p_custodian_app_user_id uuid,
  p_address_or_location text,
  p_notes text,
  p_active boolean,
  p_expected_version integer,
  p_idempotency_key uuid,
  p_request_fingerprint text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_managed_ids uuid[];
  v_idem public.branch_mutation_idempotency%rowtype;
  v_branch public.attendance_branches%rowtype;
  v_current public.branch_warehouses%rowtype;
  v_saved public.branch_warehouses%rowtype;
  v_code text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_warehouse_code, '')));
  v_name text := pg_catalog.btrim(coalesce(p_display_name, ''));
  v_kind text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_warehouse_kind, 'PHYSICAL')));
  v_addr text := pg_catalog.btrim(coalesce(p_address_or_location, ''));
  v_notes text := pg_catalog.btrim(coalesce(p_notes, ''));
  v_active boolean := coalesce(p_active, true);
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_resp jsonb;
begin
  v_access := public.branch__internal_actor_access(p_auth_subject, p_app_user_id);

  if p_branch_id is null then
    raise exception 'BRANCH_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_managed_ids := coalesce(
    array(select (pg_catalog.jsonb_array_elements_text(v_access->'managed_branch_ids'))::uuid),
    array[]::uuid[]
  );

  if p_warehouse_id is null then
    if not ((v_access->>'is_admin_or_bod')::boolean or (v_access->>'is_hr_operator')::boolean) then
      raise exception 'BRANCH_FORBIDDEN' using errcode = '42501';
    end if;
  else
    if not (
      (v_access->>'is_admin_or_bod')::boolean
      or (v_access->>'is_hr_operator')::boolean
      or p_branch_id = any(v_managed_ids)
    ) then
      raise exception 'BRANCH_FORBIDDEN' using errcode = '42501';
    end if;
  end if;

  if p_idempotency_key is null
     or p_request_fingerprint is null
     or p_request_fingerprint !~ '^[0-9a-f]{64}$' then
    raise exception 'IDEMPOTENCY_KEY_INVALID' using errcode = '22023';
  end if;

  if pg_catalog.length(v_name) not between 1 and 256
     or v_name ~ '[\x00-\x1F\x7F]'
     or v_kind not in ('PHYSICAL', 'DIGITAL', 'MIXED')
     or pg_catalog.length(v_addr) > 500
     or pg_catalog.length(v_notes) > 2000
     or p_expected_version is null
     or p_expected_version < 0 then
    raise exception 'BRANCH_INPUT_INVALID' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('branch_warehouses'),
    pg_catalog.hashtext(p_branch_id::text)
  );

  select *
    into v_idem
    from public.branch_mutation_idempotency i
   where i.idempotency_key = p_idempotency_key;

  if found then
    if v_idem.request_fingerprint <> p_request_fingerprint or v_idem.operation_kind <> 'BRANCH_UPSERT_WAREHOUSE' then
      raise exception 'IDEMPOTENCY_CONFLICT' using errcode = '23505';
    end if;
    return v_idem.response_json || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  select *
    into v_branch
    from public.attendance_branches b
   where b.branch_id = p_branch_id
   for share;

  if not found then
    raise exception 'BRANCH_NOT_FOUND' using errcode = 'P0002';
  end if;

  if p_custodian_app_user_id is not null then
    if not exists (
      select 1
        from public.direct_entry_app_users u
       where u.app_user_id = p_custodian_app_user_id
         and u.enabled = true
    )
    or public.partner__internal_is_partner_app_user(p_custodian_app_user_id)
    or public.worker_account__internal_is_worker_app_user(p_custodian_app_user_id)
    or public.direct_entry_authz__internal_is_external_account(p_custodian_app_user_id)
    or public.attendance__internal_is_non_employee_account(p_custodian_app_user_id, v_now)
    or public.attendance__internal_is_person_inactive_as_of(p_custodian_app_user_id, v_now) then
      raise exception 'BRANCH_TARGET_USER_INVALID' using errcode = '22023';
    end if;
  end if;

  if p_warehouse_id is null then
    if p_expected_version <> 0 then
      raise exception 'BRANCH_VERSION_CONFLICT' using errcode = 'PT409';
    end if;

    if v_code !~ '^[A-Z0-9][A-Z0-9._:-]{1,63}$' then
      raise exception 'BRANCH_INPUT_INVALID' using errcode = '22023';
    end if;

    if exists (select 1 from public.branch_warehouses w where w.warehouse_code = v_code) then
      raise exception 'BRANCH_WAREHOUSE_CODE_CONFLICT' using errcode = 'PT409';
    end if;

    insert into public.branch_warehouses (
      branch_id,
      warehouse_code,
      display_name,
      warehouse_kind,
      is_default,
      custodian_app_user_id,
      address_or_location,
      notes,
      active,
      version,
      idempotency_key,
      request_fingerprint,
      created_by_user_id,
      updated_by_user_id,
      created_at,
      updated_at
    )
    values (
      p_branch_id,
      v_code,
      v_name,
      v_kind,
      false,
      p_custodian_app_user_id,
      v_addr,
      v_notes,
      true,
      1,
      p_idempotency_key,
      p_request_fingerprint,
      p_app_user_id,
      p_app_user_id,
      v_now,
      v_now
    )
    returning * into v_saved;

    insert into public.branch_events (
      branch_id,
      event_kind,
      summary,
      payload_json,
      actor_user_id,
      occurred_at
    )
    values (
      p_branch_id,
      'WAREHOUSE_CREATED',
      'Khởi tạo kho chi nhánh: ' || v_saved.display_name || ' (' || v_saved.warehouse_code || ')',
      pg_catalog.jsonb_build_object(
        'warehouse_id', v_saved.warehouse_id,
        'warehouse_code', v_saved.warehouse_code,
        'warehouse_kind', v_saved.warehouse_kind
      ),
      p_app_user_id,
      v_now
    );
  else
    select *
      into v_current
      from public.branch_warehouses w
     where w.warehouse_id = p_warehouse_id
       and w.branch_id = p_branch_id
     for update;

    if not found then
      raise exception 'BRANCH_WAREHOUSE_NOT_FOUND' using errcode = 'P0002';
    end if;

    if v_current.version <> p_expected_version then
      raise exception 'BRANCH_VERSION_CONFLICT' using errcode = 'PT409';
    end if;

    if v_current.is_default and not v_active then
      raise exception 'BRANCH_DEFAULT_WAREHOUSE_CANNOT_DEACTIVATE' using errcode = '22023';
    end if;

    update public.branch_warehouses
       set display_name = v_name,
           warehouse_kind = v_kind,
           custodian_app_user_id = p_custodian_app_user_id,
           address_or_location = v_addr,
           notes = v_notes,
           active = v_active,
           version = v_current.version + 1,
           idempotency_key = p_idempotency_key,
           request_fingerprint = p_request_fingerprint,
           updated_by_user_id = p_app_user_id,
           updated_at = v_now
     where warehouse_id = p_warehouse_id
     returning * into v_saved;

    insert into public.branch_events (
      branch_id,
      event_kind,
      summary,
      payload_json,
      actor_user_id,
      occurred_at
    )
    values (
      p_branch_id,
      'WAREHOUSE_UPDATED',
      'Cập nhật kho: ' || v_saved.display_name || ' (' || v_saved.warehouse_code || ')',
      pg_catalog.jsonb_build_object(
        'warehouse_id', v_saved.warehouse_id,
        'warehouse_code', v_saved.warehouse_code,
        'active', v_saved.active
      ),
      p_app_user_id,
      v_now
    );
  end if;

  v_resp := pg_catalog.jsonb_build_object(
    'replayed', false,
    'warehouse_id', v_saved.warehouse_id,
    'version', v_saved.version
  );

  insert into public.branch_mutation_idempotency (
    idempotency_key,
    operation_kind,
    actor_user_id,
    request_fingerprint,
    response_json,
    created_at
  )
  values (
    p_idempotency_key,
    'BRANCH_UPSERT_WAREHOUSE',
    p_app_user_id,
    p_request_fingerprint,
    v_resp,
    v_now
  );

  return v_resp;
end;
$function$;

revoke all on function public.branch_upsert_warehouse_v1(
  uuid, uuid, uuid, uuid, text, text, text, uuid, text, text, boolean, integer, uuid, text
) from public, anon, authenticated, service_role;
grant execute on function public.branch_upsert_warehouse_v1(
  uuid, uuid, uuid, uuid, text, text, text, uuid, text, text, boolean, integer, uuid, text
) to service_role;

-- 6.12 public.branch_set_project_assignment_v1
create or replace function public.branch_set_project_assignment_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_branch_id uuid,
  p_project_id text,
  p_linked boolean,
  p_idempotency_key uuid,
  p_request_fingerprint text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_idem public.branch_mutation_idempotency%rowtype;
  v_branch public.attendance_branches%rowtype;
  v_project public.direct_entry_projects%rowtype;
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_resp jsonb;
begin
  v_access := public.branch__internal_actor_access(p_auth_subject, p_app_user_id);

  if not ((v_access->>'is_admin_or_bod')::boolean or (v_access->>'is_hr_operator')::boolean) then
    raise exception 'BRANCH_FORBIDDEN' using errcode = '42501';
  end if;

  if p_idempotency_key is null
     or p_request_fingerprint is null
     or p_request_fingerprint !~ '^[0-9a-f]{64}$' then
    raise exception 'IDEMPOTENCY_KEY_INVALID' using errcode = '22023';
  end if;

  if p_branch_id is null then
    raise exception 'BRANCH_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_project_id is null or p_linked is null then
    raise exception 'BRANCH_INPUT_INVALID' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('branch_project_assignment'),
    pg_catalog.hashtext(v_project_id)
  );

  select *
    into v_idem
    from public.branch_mutation_idempotency i
   where i.idempotency_key = p_idempotency_key;

  if found then
    if v_idem.request_fingerprint <> p_request_fingerprint or v_idem.operation_kind <> 'BRANCH_SET_PROJECT' then
      raise exception 'IDEMPOTENCY_CONFLICT' using errcode = '23505';
    end if;
    return v_idem.response_json || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  select *
    into v_branch
    from public.attendance_branches b
   where b.branch_id = p_branch_id
   for share;

  if not found then
    raise exception 'BRANCH_NOT_FOUND' using errcode = 'P0002';
  end if;

  select *
    into v_project
    from public.direct_entry_projects p
   where p.project_id = v_project_id
   for update;

  if not found then
    raise exception 'BRANCH_PROJECT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if p_linked then
    if v_project.branch_id is distinct from p_branch_id then
      if v_project.branch_id is not null then
        insert into public.branch_events (
          branch_id,
          event_kind,
          summary,
          payload_json,
          actor_user_id,
          occurred_at
        )
        values (
          v_project.branch_id,
          'PROJECT_UNLINKED',
          'Chuyển dự án sang chi nhánh khác: ' || v_project.display_name,
          pg_catalog.jsonb_build_object('project_id', v_project.project_id, 'project_name', v_project.display_name),
          p_app_user_id,
          v_now
        );
      end if;

      update public.direct_entry_projects
         set branch_id = p_branch_id,
             updated_at = v_now
       where project_id = v_project_id;

      insert into public.branch_events (
        branch_id,
        event_kind,
        summary,
        payload_json,
        actor_user_id,
        occurred_at
      )
      values (
        p_branch_id,
        'PROJECT_LINKED',
        'Liên kết dự án vào chi nhánh: ' || v_project.display_name,
        pg_catalog.jsonb_build_object('project_id', v_project.project_id, 'project_name', v_project.display_name),
        p_app_user_id,
        v_now
      );
    end if;
  else
    if v_project.branch_id = p_branch_id then
      update public.direct_entry_projects
         set branch_id = null,
             updated_at = v_now
       where project_id = v_project_id;

      insert into public.branch_events (
        branch_id,
        event_kind,
        summary,
        payload_json,
        actor_user_id,
        occurred_at
      )
      values (
        p_branch_id,
        'PROJECT_UNLINKED',
        'Gỡ liên kết dự án khỏi chi nhánh: ' || v_project.display_name,
        pg_catalog.jsonb_build_object('project_id', v_project.project_id, 'project_name', v_project.display_name),
        p_app_user_id,
        v_now
      );
    end if;
  end if;

  v_resp := pg_catalog.jsonb_build_object('replayed', false);

  insert into public.branch_mutation_idempotency (
    idempotency_key,
    operation_kind,
    actor_user_id,
    request_fingerprint,
    response_json,
    created_at
  )
  values (
    p_idempotency_key,
    'BRANCH_SET_PROJECT',
    p_app_user_id,
    p_request_fingerprint,
    v_resp,
    v_now
  );

  return v_resp;
end;
$function$;

revoke all on function public.branch_set_project_assignment_v1(
  uuid, uuid, uuid, text, boolean, uuid, text
) from public, anon, authenticated, service_role;
grant execute on function public.branch_set_project_assignment_v1(
  uuid, uuid, uuid, text, boolean, uuid, text
) to service_role;

-- 6.13 public.branch_create_attachment_v1
create or replace function public.branch_create_attachment_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_branch_id uuid,
  p_attachment_id uuid,
  p_category text,
  p_title text,
  p_file_name text,
  p_storage_key text,
  p_mime_type text,
  p_byte_size integer,
  p_sha256 text,
  p_idempotency_key uuid,
  p_request_fingerprint text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_managed_ids uuid[];
  v_can_view_lease boolean;
  v_idem public.branch_mutation_idempotency%rowtype;
  v_branch public.attendance_branches%rowtype;
  v_category text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_category, 'GENERAL')));
  v_title text := pg_catalog.btrim(coalesce(p_title, ''));
  v_file_name text := pg_catalog.btrim(coalesce(p_file_name, ''));
  v_storage_key text := pg_catalog.btrim(coalesce(p_storage_key, ''));
  v_mime_type text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_mime_type, '')));
  v_sha256 text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_sha256, '')));
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_inserted public.company_attachments%rowtype;
  v_uploader_name text;
  v_resp jsonb;
begin
  v_access := public.branch__internal_actor_access(p_auth_subject, p_app_user_id);

  if p_branch_id is null then
    raise exception 'BRANCH_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_category not in (
    'EXTERIOR_PHOTO',
    'INTERIOR_PHOTO',
    'LEASE_CONTRACT',
    'BUSINESS_LICENSE',
    'FIRE_SAFETY',
    'HANDOVER_DOC',
    'INVOICE',
    'GENERAL'
  ) then
    raise exception 'BRANCH_INPUT_INVALID' using errcode = '22023';
  end if;

  v_can_view_lease := (v_access->>'can_view_lease')::boolean;
  v_managed_ids := coalesce(
    array(select (pg_catalog.jsonb_array_elements_text(v_access->'managed_branch_ids'))::uuid),
    array[]::uuid[]
  );

  if v_category = 'LEASE_CONTRACT' then
    if not v_can_view_lease then
      raise exception 'BRANCH_FORBIDDEN' using errcode = '42501';
    end if;
  else
    if not (
      (v_access->>'is_admin_or_bod')::boolean
      or (v_access->>'is_hr_operator')::boolean
      or (v_access->>'is_finance_viewer')::boolean
      or p_branch_id = any(v_managed_ids)
    ) then
      raise exception 'BRANCH_FORBIDDEN' using errcode = '42501';
    end if;
  end if;

  if p_idempotency_key is null
     or p_request_fingerprint is null
     or p_request_fingerprint !~ '^[0-9a-f]{64}$' then
    raise exception 'IDEMPOTENCY_KEY_INVALID' using errcode = '22023';
  end if;

  if p_attachment_id is null
     or pg_catalog.length(v_title) > 256
     or pg_catalog.length(v_file_name) not between 1 and 256
     or pg_catalog.length(v_storage_key) not between 1 and 512
     or v_mime_type not in ('image/webp', 'application/pdf')
     or p_byte_size is null
     or p_byte_size <= 0
     or p_byte_size > 15728640
     or v_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'BRANCH_ATTACHMENT_INVALID' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('company_attachments_branch'),
    pg_catalog.hashtext(p_branch_id::text)
  );

  select *
    into v_idem
    from public.branch_mutation_idempotency i
   where i.idempotency_key = p_idempotency_key;

  if found then
    if v_idem.request_fingerprint <> p_request_fingerprint or v_idem.operation_kind <> 'BRANCH_CREATE_ATTACHMENT' then
      raise exception 'IDEMPOTENCY_CONFLICT' using errcode = '23505';
    end if;
    return v_idem.response_json || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  select *
    into v_branch
    from public.attendance_branches b
   where b.branch_id = p_branch_id
   for share;

  if not found then
    raise exception 'BRANCH_NOT_FOUND' using errcode = 'P0002';
  end if;

  insert into public.company_attachments (
    attachment_id,
    owner_kind,
    owner_id,
    category,
    title,
    file_name,
    storage_key,
    mime_type,
    byte_size,
    sha256,
    uploaded_by_user_id,
    idempotency_key,
    created_at
  )
  values (
    p_attachment_id,
    'BRANCH',
    p_branch_id,
    v_category,
    v_title,
    v_file_name,
    v_storage_key,
    v_mime_type,
    p_byte_size,
    v_sha256,
    p_app_user_id,
    p_idempotency_key,
    v_now
  )
  returning * into v_inserted;

  v_uploader_name := (public.branch__internal_person_summary(p_app_user_id))->>'display_name';

  insert into public.branch_events (
    branch_id,
    event_kind,
    summary,
    payload_json,
    actor_user_id,
    occurred_at
  )
  values (
    p_branch_id,
    'ATTACHMENT_ADDED',
    case
      when v_category = 'LEASE_CONTRACT' then 'Tải lên tệp hợp đồng thuê mặt bằng'
      else 'Tải lên tài liệu/hình ảnh chi nhánh: ' || coalesce(nullif(v_title, ''), v_file_name)
    end,
    pg_catalog.jsonb_build_object(
      'attachment_id', v_inserted.attachment_id,
      'category', v_inserted.category
    ),
    p_app_user_id,
    v_now
  );

  v_resp := pg_catalog.jsonb_build_object(
    'replayed', false,
    'attachment', pg_catalog.jsonb_build_object(
      'attachment_id', v_inserted.attachment_id,
      'category', v_inserted.category,
      'title', v_inserted.title,
      'file_name', v_inserted.file_name,
      'mime_type', v_inserted.mime_type,
      'byte_size', v_inserted.byte_size,
      'uploaded_by_display_name', v_uploader_name,
      'created_at', public.branch__internal_iso_utc(v_inserted.created_at)
    )
  );

  insert into public.branch_mutation_idempotency (
    idempotency_key,
    operation_kind,
    actor_user_id,
    request_fingerprint,
    response_json,
    created_at
  )
  values (
    p_idempotency_key,
    'BRANCH_CREATE_ATTACHMENT',
    p_app_user_id,
    p_request_fingerprint,
    v_resp,
    v_now
  );

  return v_resp;
end;
$function$;

revoke all on function public.branch_create_attachment_v1(
  uuid, uuid, uuid, uuid, text, text, text, text, text, integer, text, uuid, text
) from public, anon, authenticated, service_role;
grant execute on function public.branch_create_attachment_v1(
  uuid, uuid, uuid, uuid, text, text, text, text, text, integer, text, uuid, text
) to service_role;

-- 6.14 public.branch_get_attachment_access_v1
create or replace function public.branch_get_attachment_access_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_branch_id uuid,
  p_attachment_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_managed_ids uuid[];
  v_can_view_lease boolean;
  v_att public.company_attachments%rowtype;
begin
  v_access := public.branch__internal_actor_access(p_auth_subject, p_app_user_id);

  if p_branch_id is null or p_attachment_id is null then
    raise exception 'BRANCH_ATTACHMENT_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_can_view_lease := (v_access->>'can_view_lease')::boolean;
  v_managed_ids := coalesce(
    array(select (pg_catalog.jsonb_array_elements_text(v_access->'managed_branch_ids'))::uuid),
    array[]::uuid[]
  );

  if not (
    (v_access->>'is_admin_or_bod')::boolean
    or (v_access->>'is_hr_operator')::boolean
    or (v_access->>'is_finance_viewer')::boolean
    or p_branch_id = any(v_managed_ids)
  ) then
    raise exception 'BRANCH_FORBIDDEN' using errcode = '42501';
  end if;

  select *
    into v_att
    from public.company_attachments att
   where att.attachment_id = p_attachment_id
     and att.owner_kind = 'BRANCH'
     and att.owner_id = p_branch_id
     and att.deleted_at is null;

  if not found then
    raise exception 'BRANCH_ATTACHMENT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_att.category = 'LEASE_CONTRACT' and not v_can_view_lease then
    raise exception 'BRANCH_FORBIDDEN' using errcode = '42501';
  end if;

  return pg_catalog.jsonb_build_object(
    'attachment_id', v_att.attachment_id,
    'category', v_att.category,
    'file_name', v_att.file_name,
    'storage_key', v_att.storage_key,
    'mime_type', v_att.mime_type,
    'byte_size', v_att.byte_size,
    'sha256', v_att.sha256
  );
end;
$function$;

revoke all on function public.branch_get_attachment_access_v1(uuid, uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.branch_get_attachment_access_v1(uuid, uuid, uuid, uuid)
  to service_role;

-- 6.15 public.branch_delete_attachment_v1
create or replace function public.branch_delete_attachment_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_branch_id uuid,
  p_attachment_id uuid,
  p_idempotency_key uuid,
  p_request_fingerprint text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_managed_ids uuid[];
  v_can_view_lease boolean;
  v_idem public.branch_mutation_idempotency%rowtype;
  v_att public.company_attachments%rowtype;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_resp jsonb;
begin
  v_access := public.branch__internal_actor_access(p_auth_subject, p_app_user_id);

  if p_branch_id is null or p_attachment_id is null then
    raise exception 'BRANCH_ATTACHMENT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if p_idempotency_key is null
     or p_request_fingerprint is null
     or p_request_fingerprint !~ '^[0-9a-f]{64}$' then
    raise exception 'IDEMPOTENCY_KEY_INVALID' using errcode = '22023';
  end if;

  v_can_view_lease := (v_access->>'can_view_lease')::boolean;
  v_managed_ids := coalesce(
    array(select (pg_catalog.jsonb_array_elements_text(v_access->'managed_branch_ids'))::uuid),
    array[]::uuid[]
  );

  if not (
    (v_access->>'is_admin_or_bod')::boolean
    or (v_access->>'is_hr_operator')::boolean
    or (v_access->>'is_finance_viewer')::boolean
    or p_branch_id = any(v_managed_ids)
  ) then
    raise exception 'BRANCH_FORBIDDEN' using errcode = '42501';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('company_attachments_branch'),
    pg_catalog.hashtext(p_branch_id::text)
  );

  select *
    into v_idem
    from public.branch_mutation_idempotency i
   where i.idempotency_key = p_idempotency_key;

  if found then
    if v_idem.request_fingerprint <> p_request_fingerprint or v_idem.operation_kind <> 'BRANCH_DELETE_ATTACHMENT' then
      raise exception 'IDEMPOTENCY_CONFLICT' using errcode = '23505';
    end if;
    return v_idem.response_json || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  select *
    into v_att
    from public.company_attachments att
   where att.attachment_id = p_attachment_id
     and att.owner_kind = 'BRANCH'
     and att.owner_id = p_branch_id
     and att.deleted_at is null
   for update;

  if not found then
    raise exception 'BRANCH_ATTACHMENT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_att.category = 'LEASE_CONTRACT' and not v_can_view_lease then
    raise exception 'BRANCH_FORBIDDEN' using errcode = '42501';
  end if;

  update public.company_attachments
     set deleted_at = v_now,
         deleted_by_user_id = p_app_user_id
   where attachment_id = p_attachment_id;

  insert into public.branch_events (
    branch_id,
    event_kind,
    summary,
    payload_json,
    actor_user_id,
    occurred_at
  )
  values (
    p_branch_id,
    'ATTACHMENT_DELETED',
    case
      when v_att.category = 'LEASE_CONTRACT' then 'Xóa tệp hợp đồng thuê mặt bằng'
      else 'Xóa tài liệu/hình ảnh chi nhánh: ' || coalesce(nullif(v_att.title, ''), v_att.file_name)
    end,
    pg_catalog.jsonb_build_object(
      'attachment_id', v_att.attachment_id,
      'category', v_att.category
    ),
    p_app_user_id,
    v_now
  );

  v_resp := pg_catalog.jsonb_build_object(
    'replayed', false,
    'storage_key', v_att.storage_key
  );

  insert into public.branch_mutation_idempotency (
    idempotency_key,
    operation_kind,
    actor_user_id,
    request_fingerprint,
    response_json,
    created_at
  )
  values (
    p_idempotency_key,
    'BRANCH_DELETE_ATTACHMENT',
    p_app_user_id,
    p_request_fingerprint,
    v_resp,
    v_now
  );

  return v_resp;
end;
$function$;

revoke all on function public.branch_delete_attachment_v1(uuid, uuid, uuid, uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.branch_delete_attachment_v1(uuid, uuid, uuid, uuid, uuid, text)
  to service_role;

-- =============================================================================
-- SECTION 7: Owner Alignment & Fail-Closed Security Postcheck
-- =============================================================================

do $owner_align$
declare
  v_base_owner_oid oid;
  v_base_owner name;
  v_base_owner_bypassrls boolean := false;
  v_tbl text;
  v_sig text;
  v_oid oid;
  v_proc_owner oid;
  v_all_sigs text[] := array[
    'public.branch__internal_manager_assignment_no_overlap()',
    'public.branch__internal_iso_utc(timestamp with time zone)',
    'public.branch__internal_person_summary(uuid)',
    'public.branch__internal_ensure_default_warehouses(uuid, uuid)',
    'public.branch__internal_actor_access(uuid, uuid)',
    'public.attendance_list_branches_admin(uuid, uuid, boolean)',
    'public.attendance_set_hq_location(uuid, uuid, double precision, double precision, integer, uuid, text)',
    'public.attendance_upsert_branch_admin(uuid, uuid, uuid, text, text, text, double precision, double precision, boolean, integer, uuid, text)',
    'public.attendance_assign_employee_branch_admin(uuid, uuid, uuid, uuid, date, integer, uuid, text)',
    'public.attendance_record_checkin(uuid, uuid, uuid, text, double precision, double precision, double precision, text, text, timestamp with time zone, text, timestamp with time zone, bigint, text, text, text, integer, text, timestamp with time zone)',
    'public.branch_check_nav_access_v1(uuid, uuid)',
    'public.branch_list_v1(uuid, uuid, text, text, text)',
    'public.branch_get_detail_v1(uuid, uuid, uuid)',
    'public.branch_upsert_v1(uuid, uuid, uuid, text, text, text, text, text, uuid, text, text, double precision, double precision, integer, date, date, text, integer, uuid, text)',
    'public.branch_update_notes_v1(uuid, uuid, uuid, text, integer, uuid, text)',
    'public.branch_update_lease_v1(uuid, uuid, uuid, text, text, numeric, bigint, bigint, date, date, smallint, integer, uuid, text)',
    'public.branch_assign_leader_v1(uuid, uuid, uuid, uuid, text, date, text, uuid, text)',
    'public.branch_revoke_leader_v1(uuid, uuid, uuid, uuid, date, text, integer, uuid, text)',
    'public.branch_assign_staff_v1(uuid, uuid, uuid, uuid, date, uuid, text)',
    'public.branch_unassign_staff_v1(uuid, uuid, uuid, uuid, date, integer, uuid, text)',
    'public.branch_upsert_warehouse_v1(uuid, uuid, uuid, uuid, text, text, text, uuid, text, text, boolean, integer, uuid, text)',
    'public.branch_set_project_assignment_v1(uuid, uuid, uuid, text, boolean, uuid, text)',
    'public.branch_create_attachment_v1(uuid, uuid, uuid, uuid, text, text, text, text, text, integer, text, uuid, text)',
    'public.branch_get_attachment_access_v1(uuid, uuid, uuid, uuid)',
    'public.branch_delete_attachment_v1(uuid, uuid, uuid, uuid, uuid, text)'
  ];
begin
  select c.relowner, r.rolname, (r.rolsuper or r.rolbypassrls)
    into v_base_owner_oid, v_base_owner, v_base_owner_bypassrls
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entry_app_users'::pg_catalog.regclass;

  if v_base_owner is null or v_base_owner_oid is null or not coalesce(v_base_owner_bypassrls, false) then
    raise exception 'Migration 20261217224500 owner_align failed: base owner missing or lacks BYPASSRLS'
      using errcode = '55000';
  end if;

  if not pg_catalog.pg_has_role(current_user, v_base_owner_oid, 'SET') then
    return;
  end if;

  foreach v_tbl in array array[
    'branch_manager_assignments',
    'branch_warehouses',
    'company_attachments',
    'branch_events',
    'branch_mutation_idempotency'
  ] loop
    if exists (
      select 1
        from pg_catalog.pg_class c
        join pg_catalog.pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public'
         and c.relname = v_tbl
         and c.relowner is distinct from v_base_owner_oid
    ) then
      execute pg_catalog.format('alter table public.%I owner to %I', v_tbl, v_base_owner);
    end if;
  end loop;

  foreach v_sig in array v_all_sigs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Migration 20261217224500 owner_align failed: missing function %', v_sig
        using errcode = '55000';
    end if;
    select p.proowner into v_proc_owner from pg_catalog.pg_proc p where p.oid = v_oid;
    if v_proc_owner is distinct from v_base_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_base_owner);
    end if;
  end loop;
end
$owner_align$;

do $postcheck$
declare
  v_new_tables text[] := array[
    'branch_manager_assignments',
    'branch_warehouses',
    'company_attachments',
    'branch_events',
    'branch_mutation_idempotency'
  ];
  v_forbidden_bot_cols text[] := array[
    'branch_kind',
    'lifecycle_status',
    'province_id',
    'phone',
    'email',
    'geofence_radius_meters',
    'opened_on',
    'closed_on',
    'operational_notes',
    'lease_landlord_name',
    'lease_landlord_phone',
    'lease_area_sqm',
    'lease_monthly_rent_vnd',
    'lease_deposit_vnd',
    'lease_start_date',
    'lease_end_date',
    'lease_payment_day',
    'created_by_user_id',
    'address',
    'latitude',
    'longitude'
  ];
  v_service_rpcs text[] := array[
    'public.attendance_list_branches_admin(uuid, uuid, boolean)',
    'public.attendance_set_hq_location(uuid, uuid, double precision, double precision, integer, uuid, text)',
    'public.attendance_upsert_branch_admin(uuid, uuid, uuid, text, text, text, double precision, double precision, boolean, integer, uuid, text)',
    'public.attendance_assign_employee_branch_admin(uuid, uuid, uuid, uuid, date, integer, uuid, text)',
    'public.attendance_record_checkin(uuid, uuid, uuid, text, double precision, double precision, double precision, text, text, timestamp with time zone, text, timestamp with time zone, bigint, text, text, text, integer, text, timestamp with time zone)',
    'public.branch_check_nav_access_v1(uuid, uuid)',
    'public.branch_list_v1(uuid, uuid, text, text, text)',
    'public.branch_get_detail_v1(uuid, uuid, uuid)',
    'public.branch_upsert_v1(uuid, uuid, uuid, text, text, text, text, text, uuid, text, text, double precision, double precision, integer, date, date, text, integer, uuid, text)',
    'public.branch_update_notes_v1(uuid, uuid, uuid, text, integer, uuid, text)',
    'public.branch_update_lease_v1(uuid, uuid, uuid, text, text, numeric, bigint, bigint, date, date, smallint, integer, uuid, text)',
    'public.branch_assign_leader_v1(uuid, uuid, uuid, uuid, text, date, text, uuid, text)',
    'public.branch_revoke_leader_v1(uuid, uuid, uuid, uuid, date, text, integer, uuid, text)',
    'public.branch_assign_staff_v1(uuid, uuid, uuid, uuid, date, uuid, text)',
    'public.branch_unassign_staff_v1(uuid, uuid, uuid, uuid, date, integer, uuid, text)',
    'public.branch_upsert_warehouse_v1(uuid, uuid, uuid, uuid, text, text, text, uuid, text, text, boolean, integer, uuid, text)',
    'public.branch_set_project_assignment_v1(uuid, uuid, uuid, text, boolean, uuid, text)',
    'public.branch_create_attachment_v1(uuid, uuid, uuid, uuid, text, text, text, text, text, integer, text, uuid, text)',
    'public.branch_get_attachment_access_v1(uuid, uuid, uuid, uuid)',
    'public.branch_delete_attachment_v1(uuid, uuid, uuid, uuid, uuid, text)'
  ];
  v_internal_fns text[] := array[
    'public.branch__internal_manager_assignment_no_overlap()',
    'public.branch__internal_iso_utc(timestamp with time zone)',
    'public.branch__internal_person_summary(uuid)',
    'public.branch__internal_ensure_default_warehouses(uuid, uuid)',
    'public.branch__internal_actor_access(uuid, uuid)'
  ];
  v_tbl text;
  v_col text;
  v_sig text;
  v_oid oid;
  v_rec record;
  v_col_count integer := 0;
  v_bad_grants integer := 0;
begin
  -- 1. Verify 18 new columns on attendance_branches + branch_id on direct_entry_projects
  select pg_catalog.count(*)::integer
    into v_col_count
    from information_schema.columns c
   where c.table_schema = 'public'
     and c.table_name = 'attendance_branches'
     and c.column_name in (
       'branch_kind',
       'lifecycle_status',
       'province_id',
       'phone',
       'email',
       'geofence_radius_meters',
       'opened_on',
       'closed_on',
       'operational_notes',
       'lease_landlord_name',
       'lease_landlord_phone',
       'lease_area_sqm',
       'lease_monthly_rent_vnd',
       'lease_deposit_vnd',
       'lease_start_date',
       'lease_end_date',
       'lease_payment_day',
       'created_by_user_id'
     );

  if v_col_count <> 18 then
    raise exception 'Migration 20261217224500 postcheck failed: expected 18 new attendance_branches columns, got %', v_col_count
      using errcode = '55000';
  end if;

  if not exists (
    select 1
      from information_schema.columns c
     where c.table_schema = 'public'
       and c.table_name = 'direct_entry_projects'
       and c.column_name = 'branch_id'
  ) then
    raise exception 'Migration 20261217224500 postcheck failed: missing direct_entry_projects.branch_id'
      using errcode = '55000';
  end if;

  -- 2. Verify ENABLE + FORCE RLS and ZERO table grants on all new tables
  foreach v_tbl in array v_new_tables loop
    select c.relrowsecurity, c.relforcerowsecurity, c.oid
      into v_rec
      from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relname = v_tbl;

    if not found or not coalesce(v_rec.relrowsecurity, false) or not coalesce(v_rec.relforcerowsecurity, false) then
      raise exception 'Migration 20261217224500 postcheck failed: table public.% missing ENABLE + FORCE RLS', v_tbl
        using errcode = '55000';
    end if;

    select pg_catalog.count(*)::integer
      into v_bad_grants
      from information_schema.role_table_grants g
     where g.table_schema = 'public'
       and g.table_name = v_tbl
       and g.grantee in ('PUBLIC', 'anon', 'authenticated', 'service_role', 'bot_reporting_owner', 'n8n_bi_reader');

    if v_bad_grants <> 0 then
      raise exception 'Migration 20261217224500 postcheck failed: table public.% has % unexpected grant(s)', v_tbl, v_bad_grants
        using errcode = '55000';
    end if;
  end loop;

  -- 3. Verify bot_reporting_owner isolation on public.attendance_branches (exact 4 legacy cols only)
  if exists (select 1 from pg_catalog.pg_roles r where r.rolname = 'bot_reporting_owner') then
    foreach v_col in array v_forbidden_bot_cols loop
      if pg_catalog.has_column_privilege('bot_reporting_owner', 'public.attendance_branches'::regclass, v_col, 'SELECT') then
        raise exception 'Migration 20261217224500 postcheck failed: bot_reporting_owner has forbidden SELECT on attendance_branches.%', v_col
          using errcode = '55000';
      end if;
    end loop;
  end if;

  -- 4. Verify service_role-only public RPCs
  foreach v_sig in array v_service_rpcs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Migration 20261217224500 postcheck failed: missing service RPC %', v_sig
        using errcode = '55000';
    end if;

    select p.prosecdef, p.proconfig, (r.rolsuper or r.rolbypassrls) as owner_bypassrls
      into v_rec
      from pg_catalog.pg_proc p
      join pg_catalog.pg_roles r on r.oid = p.proowner
     where p.oid = v_oid;

    if not coalesce(v_rec.prosecdef, false)
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[])))
       or not coalesce(v_rec.owner_bypassrls, false) then
      raise exception 'Migration 20261217224500 postcheck failed: definer/search_path/BYPASSRLS invalid on %', v_sig
        using errcode = '55000';
    end if;

    if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'Migration 20261217224500 postcheck failed: RPC ACL invalid on %', v_sig
        using errcode = '55000';
    end if;
  end loop;

  -- 5. Verify internal helpers have 0 EXECUTE grants
  foreach v_sig in array v_internal_fns loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Migration 20261217224500 postcheck failed: missing internal helper %', v_sig
        using errcode = '55000';
    end if;

    select p.prosecdef, p.proconfig, (r.rolsuper or r.rolbypassrls) as owner_bypassrls
      into v_rec
      from pg_catalog.pg_proc p
      join pg_catalog.pg_roles r on r.oid = p.proowner
     where p.oid = v_oid;

    if not coalesce(v_rec.prosecdef, false)
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[])))
       or not coalesce(v_rec.owner_bypassrls, false) then
      raise exception 'Migration 20261217224500 postcheck failed: internal definer/search_path/BYPASSRLS invalid on %', v_sig
        using errcode = '55000';
    end if;

    if pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE') then
      raise exception 'Migration 20261217224500 postcheck failed: internal helper % has unexpected EXECUTE grant', v_sig
        using errcode = '55000';
    end if;
  end loop;
end
$postcheck$;

commit;

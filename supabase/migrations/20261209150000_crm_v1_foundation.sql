-- =============================================================================
-- CRM V1 Foundation (append-only forward migration)
--
-- Scope:
--   1. Extend `authz_user_group_module_roles_domain_chk` with module `'crm'`
--      (`CRM_AGENT`, `CRM_MANAGER`, `CRM_ADMIN`, `CRM_BOD_VIEWER`).
--   2. Pure-SQL internal helpers (`crm__internal_*`, zero execute grants),
--      including `crm__internal_fold_vietnamese` with zero `unaccent` dependency.
--   3. 12 `public.crm_*` tables (`ENABLE` + `FORCE ROW LEVEL SECURITY`, zero
--      table grants to `public, anon, authenticated, service_role`).
--   4. 3-tier conversion sync engine (`crm__internal_sync_entry_conversion`)
--      and read-only AFTER triggers on `direct_entries` and
--      `direct_entry_submissions` (never mutates `direct_entries.recruiter_id`
--      or `direct_entry_resolve_actor_context`).
--   5. Web quick-apply -> CRM `QUEUED` routing (`recruitment_post_public_portal_apply_v1`),
--      idempotent backfill of existing applications, and silenced publisher bell
--      (`recruitment_job_application_notifications_v1`).
--   6. 21 public `SECURITY DEFINER` `crm_*` RPCs (`service_role` EXECUTE ONLY,
--      locked `search_path = pg_catalog, public`), idempotent write ledger,
--      concurrency-safe queue claiming, dynamic offboarding pool, and 0-PII
--      BOD analytics summary.
--   7. Fail-closed `$postcheck$` verifying ownership, RLS, zero grants, and ACLs.
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Extend Permission Group Module Roles Domain (`crm`)
-- =============================================================================

alter table public.authz_user_group_module_roles
  drop constraint authz_user_group_module_roles_domain_chk;

alter table public.authz_user_group_module_roles
  add constraint authz_user_group_module_roles_domain_chk check (
    (
      module_code = 'vendor_finance'
      and role_code in (
        'GLOBAL_VIEWER',
        'GLOBAL_RECONCILER',
        'CASH_HOLDER',
        'CASH_HOLDER_RECORD_BEHALF'
      )
    )
    or (
      module_code = 'leave'
      and role_code in (
        'HR_REPORT_VIEWER',
        'HR_LEAVE_OPERATOR',
        'LEAVE_ADMIN_BOD_APPROVER'
      )
    )
    or (
      module_code = 'crm'
      and role_code in (
        'CRM_AGENT',
        'CRM_MANAGER',
        'CRM_ADMIN',
        'CRM_BOD_VIEWER'
      )
    )
  );

-- =============================================================================
-- SECTION 2: Pure-SQL Internal Helpers (ZERO execute grants)
-- =============================================================================

create or replace function public.crm__internal_fold_vietnamese(p_raw text)
returns text
language sql
immutable
set search_path = pg_catalog
as $function$
  select case
    when p_raw is null then null
    else pg_catalog.btrim(
      pg_catalog.regexp_replace(
        pg_catalog.lower(
          pg_catalog.translate(
            normalize(p_raw, NFC),
            'àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ'
            || 'ÀÁẠẢÃÂẦẤẬẨẪĂẰẮẶẲẴÈÉẸẺẼÊỀẾỆỂỄÌÍỊỈĨÒÓỌỎÕÔỒỐỘỔỖƠỜỚỢỞỠÙÚỤỦŨƯỪỨỰỬỮỲÝỴỶỸĐ',
            'aaaaaaaaaaaaaaaaaeeeeeeeeeeeiiiiiooooooooooooooooouuuuuuuuuuuyyyyyd'
            || 'aaaaaaaaaaaaaaaaaeeeeeeeeeeeiiiiiooooooooooooooooouuuuuuuuuuuyyyyyd'
          )
        ),
        '\s+',
        ' ',
        'g'
      )
    )
  end;
$function$;

revoke all on function public.crm__internal_fold_vietnamese(text)
  from public, anon, authenticated, service_role;

create or replace function public.crm__internal_normalize_phone(p_raw text)
returns text
language sql
immutable
set search_path = pg_catalog
as $function$
  select case
    when cleaned ~ '^0[0-9]{9,10}$' then cleaned
    else null
  end
  from (
    select case
      when stripped ~ '^\+84[0-9]{8,10}$' then '0' || pg_catalog.substr(stripped, 4)
      when stripped ~ '^84[0-9]{8,10}$' then '0' || pg_catalog.substr(stripped, 3)
      else stripped
    end as cleaned
    from (
      select case
        when p_raw is null or p_raw ~ '[\x00-\x1F\x7F]' then ''
        else pg_catalog.regexp_replace(pg_catalog.btrim(p_raw), '[\s.\-()]+', '', 'g')
      end as stripped
    ) s1
  ) s2;
$function$;

revoke all on function public.crm__internal_normalize_phone(text)
  from public, anon, authenticated, service_role;

create or replace function public.crm__internal_iso_utc(p_ts timestamptz)
returns text
language sql
immutable
set search_path = pg_catalog
as $function$
  select case
    when p_ts is null then null
    else pg_catalog.to_char(p_ts at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
  end;
$function$;

revoke all on function public.crm__internal_iso_utc(timestamptz)
  from public, anon, authenticated, service_role;

create or replace function public.crm__internal_lock_key(p_scope text)
returns bigint
language sql
immutable
set search_path = pg_catalog
as $function$
  select pg_catalog.hashtextextended('crm_v1:' || coalesce(p_scope, ''), 0);
$function$;

revoke all on function public.crm__internal_lock_key(text)
  from public, anon, authenticated, service_role;

create or replace function public.crm__internal_hash_json(p_payload jsonb)
returns text
language sql
immutable
set search_path = pg_catalog
as $function$
  select pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(coalesce(p_payload::text, 'null'), 'UTF8')),
    'hex'
  );
$function$;

revoke all on function public.crm__internal_hash_json(jsonb)
  from public, anon, authenticated, service_role;

create or replace function public.crm__internal_is_full_admin(p_app_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select p_app_user_id is not null
     and not public.direct_entry_authz__internal_is_external_account(p_app_user_id)
     and public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_admin', 'ALL', null)
     and public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'recruiter_master_manage', 'ALL', null)
     and public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'team_master_manage', 'ALL', null);
$function$;

revoke all on function public.crm__internal_is_full_admin(uuid)
  from public, anon, authenticated, service_role;

create or replace function public.crm__internal_resolve_active_person_id(p_app_user_id uuid)
returns uuid
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select l.person_id
    from public.organization_account_person_links l
    join public.organization_persons p
      on p.person_id = l.person_id
     and p.status = 'ACTIVE'
   where l.app_user_id = p_app_user_id
     and l.ended_at is null
     and l.started_at <= pg_catalog.clock_timestamp()
   order by l.started_at desc, l.link_id asc
   limit 1;
$function$;

revoke all on function public.crm__internal_resolve_active_person_id(uuid)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 3: 12 CRM Tables (FORCE RLS + ZERO Table Grants)
-- =============================================================================

-- 1a. crm_policy_settings (singleton policy_key = 'DEFAULT')
create table public.crm_policy_settings (
  policy_key text primary key
    constraint crm_policy_settings_key_chk check (policy_key = 'DEFAULT'),
  lead_protection_window_days integer not null default 30
    constraint crm_policy_settings_protection_days_chk check (lead_protection_window_days between 1 and 365),
  appointment_protection_grace_days integer not null default 7
    constraint crm_policy_settings_appt_grace_days_chk check (appointment_protection_grace_days between 0 and 90),
  handoff_auto_match_days integer not null default 7
    constraint crm_policy_settings_handoff_days_chk check (handoff_auto_match_days between 1 and 60),
  unworked_reclaim_hours integer not null default 24
    constraint crm_policy_settings_reclaim_hours_chk check (unworked_reclaim_hours between 1 and 720),
  default_offboarding_cooldown_days integer not null default 14
    constraint crm_policy_settings_offboarding_days_chk check (default_offboarding_cooldown_days between 0 and 365),
  recare_cooldown_after_closed_cycle_days integer not null default 30
    constraint crm_policy_settings_recare_days_chk check (recare_cooldown_after_closed_cycle_days between 0 and 365),
  excluded_leave_reason_keywords text[] not null default array['sa thải', 'kỷ luật', 'bỏ vị trí']::text[],
  allow_agent_self_claim_queue boolean not null default true,
  version integer not null default 1
    constraint crm_policy_settings_version_chk check (version >= 1),
  updated_by_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  updated_at timestamptz not null default now()
);

create trigger crm_policy_settings_set_updated_at
  before update on public.crm_policy_settings
  for each row execute function public.set_updated_at();

insert into public.crm_policy_settings (policy_key)
values ('DEFAULT')
on conflict (policy_key) do nothing;

-- 1b. crm_policy_revisions (immutable append-only audit log of policy updates)
create table public.crm_policy_revisions (
  revision_id uuid primary key default gen_random_uuid(),
  policy_key text not null
    references public.crm_policy_settings(policy_key) on delete restrict,
  version integer not null
    constraint crm_policy_revisions_version_chk check (version >= 1),
  actor_app_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  reason text null
    constraint crm_policy_revisions_reason_chk check (
      reason is null
      or (reason = pg_catalog.btrim(reason) and pg_catalog.char_length(reason) between 1 and 500)
    ),
  before_snapshot jsonb null,
  after_snapshot jsonb not null,
  created_at timestamptz not null default now(),
  unique (policy_key, version)
);

create trigger crm_policy_revisions_immutable
  before update or delete on public.crm_policy_revisions
  for each row execute function public.direct_entry_reject_immutable_change();

-- 2. crm_filter_presets
create table public.crm_filter_presets (
  preset_id uuid primary key default gen_random_uuid(),
  name text not null
    constraint crm_filter_presets_name_chk check (
      name = pg_catalog.btrim(name)
      and pg_catalog.char_length(name) between 1 and 120
      and name !~ '[\x00-\x1F\x7F]'
    ),
  scope_kind text not null
    constraint crm_filter_presets_scope_chk check (scope_kind in ('SHARED', 'PERSONAL')),
  owner_app_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  filter_payload jsonb not null
    constraint crm_filter_presets_payload_chk check (pg_catalog.jsonb_typeof(filter_payload) = 'object'),
  active boolean not null default true,
  version integer not null default 1
    constraint crm_filter_presets_version_chk check (version >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index crm_filter_presets_scope_active_idx
  on public.crm_filter_presets (scope_kind, owner_app_user_id, active, updated_at desc);

create trigger crm_filter_presets_set_updated_at
  before update on public.crm_filter_presets
  for each row execute function public.set_updated_at();

-- 3. crm_contacts
create table public.crm_contacts (
  contact_id uuid primary key default gen_random_uuid(),
  full_name text not null
    constraint crm_contacts_full_name_chk check (
      full_name = pg_catalog.btrim(full_name)
      and pg_catalog.char_length(full_name) between 1 and 160
      and full_name !~ '[\x00-\x1F\x7F]'
    ),
  full_name_norm text not null
    constraint crm_contacts_full_name_norm_chk check (
      pg_catalog.char_length(pg_catalog.btrim(full_name_norm)) between 1 and 200
    ),
  full_name_folded text not null
    constraint crm_contacts_full_name_folded_chk check (
      pg_catalog.char_length(pg_catalog.btrim(full_name_folded)) between 1 and 200
    ),
  birth_year integer null
    constraint crm_contacts_birth_year_chk check (birth_year is null or birth_year between 1940 and 2020),
  gender text null
    constraint crm_contacts_gender_chk check (
      gender is null
      or (gender = pg_catalog.btrim(gender) and pg_catalog.char_length(gender) between 1 and 32)
    ),
  desired_province_id uuid null
    references public.administrative_provinces(province_id) on delete restrict,
  desired_industrial_park_id uuid null
    references public.industrial_parks(industrial_park_id) on delete restrict,
  desired_project_id text null
    references public.direct_entry_projects(project_id) on delete restrict,
  area_text text null
    constraint crm_contacts_area_text_chk check (area_text is null or pg_catalog.char_length(area_text) <= 200),
  demand_note text null
    constraint crm_contacts_demand_note_chk check (demand_note is null or pg_catalog.char_length(demand_note) <= 1000),
  do_not_contact boolean not null default false,
  dnc_reason text null
    constraint crm_contacts_dnc_reason_chk check (dnc_reason is null or pg_catalog.char_length(dnc_reason) <= 500),
  dnc_marked_at timestamptz null,
  dnc_marked_by_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  worker_id uuid null
    references public.worker_profiles(worker_id) on delete restrict,
  version integer not null default 1
    constraint crm_contacts_version_chk check (version >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index crm_contacts_worker_uidx
  on public.crm_contacts (worker_id)
  where worker_id is not null;

create index crm_contacts_full_name_folded_idx
  on public.crm_contacts (full_name_folded);

create trigger crm_contacts_set_updated_at
  before update on public.crm_contacts
  for each row execute function public.set_updated_at();

-- 4. crm_contact_phones
create table public.crm_contact_phones (
  contact_phone_id uuid primary key default gen_random_uuid(),
  contact_id uuid not null
    references public.crm_contacts(contact_id) on delete cascade,
  phone_normalized text not null
    constraint crm_contact_phones_phone_chk check (phone_normalized ~ '^0[0-9]{9,10}$'),
  is_primary boolean not null default true,
  is_shared_phone boolean not null default false,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (contact_id, phone_normalized)
);

create unique index crm_contact_phones_active_unshared_uidx
  on public.crm_contact_phones (phone_normalized)
  where active = true and is_shared_phone = false;

create index crm_contact_phones_active_lookup_idx
  on public.crm_contact_phones (phone_normalized, contact_id)
  where active = true;

create trigger crm_contact_phones_set_updated_at
  before update on public.crm_contact_phones
  for each row execute function public.set_updated_at();

-- 5. crm_campaigns
create table public.crm_campaigns (
  campaign_id uuid primary key default gen_random_uuid(),
  code text not null unique
    constraint crm_campaigns_code_chk check (
      code = pg_catalog.btrim(code)
      and code ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$'
    ),
  name text not null
    constraint crm_campaigns_name_chk check (
      name = pg_catalog.btrim(name)
      and pg_catalog.char_length(name) between 1 and 160
      and name !~ '[\x00-\x1F\x7F]'
    ),
  channel_hint text null
    constraint crm_campaigns_channel_hint_chk check (
      channel_hint is null
      or channel_hint in ('MANUAL', 'WEB_PORTAL', 'ZALO_OA', 'FACEBOOK', 'OFFBOARDING', 'OTHER')
    ),
  target_project_id text null
    references public.direct_entry_projects(project_id) on delete restrict,
  target_industrial_park_id uuid null
    references public.industrial_parks(industrial_park_id) on delete restrict,
  manager_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  active boolean not null default true,
  version integer not null default 1
    constraint crm_campaigns_version_chk check (version >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index crm_campaigns_active_name_idx
  on public.crm_campaigns (active, pg_catalog.lower(name), code);

create trigger crm_campaigns_set_updated_at
  before update on public.crm_campaigns
  for each row execute function public.set_updated_at();

-- 6. crm_care_cycles (created BEFORE crm_lead_sources due to FK)
create table public.crm_care_cycles (
  care_cycle_id uuid primary key default gen_random_uuid(),
  contact_id uuid not null
    references public.crm_contacts(contact_id) on delete restrict,
  queue_state text not null
    constraint crm_care_cycles_queue_state_chk check (queue_state in ('QUEUED', 'ASSIGNED', 'CLOSED')),
  stage text not null
    constraint crm_care_cycles_stage_chk check (
      stage in ('NEW', 'CONTACTING', 'INTERVIEW_SCHEDULED', 'WAITING_INTAKE', 'CONVERTED', 'CLOSED_NO_CONVERT')
    ),
  assigned_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  assigned_person_id uuid null
    references public.organization_persons(person_id) on delete restrict,
  assigned_at timestamptz null,
  first_attempt_at timestamptz null,
  last_attempt_at timestamptz null,
  last_meaningful_touch_at timestamptz null,
  last_outcome_code text null,
  next_action_due_at timestamptz null,
  latest_source_channel text null
    constraint crm_care_cycles_latest_source_channel_chk check (
      latest_source_channel is null
      or latest_source_channel in ('MANUAL', 'WEB_PORTAL', 'ZALO_OA', 'FACEBOOK', 'OFFBOARDING', 'OTHER')
    ),
  latest_source_at timestamptz null,
  target_project_id text null
    references public.direct_entry_projects(project_id) on delete restrict,
  target_industrial_park_id uuid null
    references public.industrial_parks(industrial_park_id) on delete restrict,
  target_brief_id uuid null
    references public.recruitment_project_briefs(brief_id) on delete restrict,
  has_new_inbound_touch boolean not null default false,
  reapplied_after_dnc boolean not null default false,
  close_reason_code text null,
  close_note text null
    constraint crm_care_cycles_close_note_chk check (close_note is null or pg_catalog.char_length(close_note) <= 1000),
  closed_at timestamptz null,
  version integer not null default 1
    constraint crm_care_cycles_version_chk check (version >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint crm_care_cycles_queued_chk check (
    queue_state <> 'QUEUED'
    or (assigned_app_user_id is null and stage not in ('CONVERTED', 'CLOSED_NO_CONVERT'))
  ),
  constraint crm_care_cycles_assigned_chk check (
    queue_state <> 'ASSIGNED'
    or (assigned_app_user_id is not null and stage not in ('CONVERTED', 'CLOSED_NO_CONVERT'))
  ),
  constraint crm_care_cycles_closed_chk check (
    queue_state <> 'CLOSED'
    or stage in ('CONVERTED', 'CLOSED_NO_CONVERT')
  )
);

create unique index crm_care_cycles_one_open_per_contact_uidx
  on public.crm_care_cycles (contact_id)
  where queue_state in ('QUEUED', 'ASSIGNED');

create index crm_care_cycles_queue_owner_due_idx
  on public.crm_care_cycles (queue_state, assigned_app_user_id, next_action_due_at nulls last, created_at desc);

create index crm_care_cycles_contact_closed_idx
  on public.crm_care_cycles (contact_id, closed_at desc);

create trigger crm_care_cycles_set_updated_at
  before update on public.crm_care_cycles
  for each row execute function public.set_updated_at();

-- 7. crm_lead_sources
create table public.crm_lead_sources (
  lead_source_id uuid primary key default gen_random_uuid(),
  contact_id uuid not null
    references public.crm_contacts(contact_id) on delete restrict,
  care_cycle_id uuid not null
    references public.crm_care_cycles(care_cycle_id) on delete restrict,
  source_channel text not null
    constraint crm_lead_sources_channel_chk check (
      source_channel in ('MANUAL', 'WEB_PORTAL', 'ZALO_OA', 'FACEBOOK', 'OFFBOARDING', 'OTHER')
    ),
  idempotency_source_key text not null unique
    constraint crm_lead_sources_idem_key_chk check (
      pg_catalog.char_length(pg_catalog.btrim(idempotency_source_key)) between 1 and 200
    ),
  campaign_id uuid null
    references public.crm_campaigns(campaign_id) on delete restrict,
  brief_id uuid null
    references public.recruitment_project_briefs(brief_id) on delete restrict,
  application_id uuid null
    references public.recruitment_job_applications(application_id) on delete restrict,
  offboarding_entry_id uuid null
    references public.direct_entries(entry_id) on delete restrict,
  external_ref text null
    constraint crm_lead_sources_external_ref_chk check (external_ref is null or pg_catalog.char_length(external_ref) <= 160),
  raw_context jsonb not null default '{}'::jsonb
    constraint crm_lead_sources_raw_context_chk check (pg_catalog.jsonb_typeof(raw_context) = 'object'),
  captured_at timestamptz not null default now(),
  created_by_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict
);

create index crm_lead_sources_cycle_captured_idx
  on public.crm_lead_sources (care_cycle_id, captured_at desc);

create index crm_lead_sources_channel_captured_idx
  on public.crm_lead_sources (source_channel, captured_at desc);

create index crm_lead_sources_campaign_idx
  on public.crm_lead_sources (campaign_id, captured_at desc)
  where campaign_id is not null;

-- 8. crm_contact_attempts (immutable append-only interaction log)
create table public.crm_contact_attempts (
  attempt_id uuid primary key default gen_random_uuid(),
  care_cycle_id uuid not null
    references public.crm_care_cycles(care_cycle_id) on delete restrict,
  contact_id uuid not null
    references public.crm_contacts(contact_id) on delete restrict,
  actor_app_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  actor_display_name text not null
    constraint crm_contact_attempts_actor_name_chk check (
      pg_catalog.char_length(pg_catalog.btrim(actor_display_name)) between 1 and 256
    ),
  channel text not null
    constraint crm_contact_attempts_channel_chk check (
      channel in ('CALL', 'ZALO', 'SMS', 'FACEBOOK', 'IN_PERSON', 'OTHER')
    ),
  direction text not null
    constraint crm_contact_attempts_direction_chk check (direction in ('OUTBOUND', 'INBOUND')),
  outcome_code text not null
    constraint crm_contact_attempts_outcome_chk check (
      outcome_code in (
        'CONNECTED_INTERESTED',
        'CONNECTED_CALLBACK',
        'CONNECTED_SCHEDULED_INTERVIEW',
        'CONNECTED_SCHEDULED_JOINING',
        'CONNECTED_NOT_INTERESTED',
        'CONNECTED_DO_NOT_CONTACT',
        'NO_ANSWER',
        'BUSY',
        'UNREACHABLE',
        'WRONG_NUMBER',
        'INBOUND_MESSAGE',
        'OTHER'
      )
    ),
  is_meaningful_two_way boolean not null default false,
  summary_note text null
    constraint crm_contact_attempts_summary_chk check (summary_note is null or pg_catalog.char_length(summary_note) <= 2000),
  next_action_due_at timestamptz null,
  created_at timestamptz not null default now()
);

create index crm_contact_attempts_cycle_created_idx
  on public.crm_contact_attempts (care_cycle_id, created_at desc);

create trigger crm_contact_attempts_immutable
  before update or delete on public.crm_contact_attempts
  for each row execute function public.direct_entry_reject_immutable_change();

-- 9. crm_appointments
create table public.crm_appointments (
  appointment_id uuid primary key default gen_random_uuid(),
  care_cycle_id uuid not null
    references public.crm_care_cycles(care_cycle_id) on delete restrict,
  contact_id uuid not null
    references public.crm_contacts(contact_id) on delete restrict,
  appointment_kind text not null
    constraint crm_appointments_kind_chk check (appointment_kind in ('CALLBACK', 'INTERVIEW', 'JOINING')),
  status text not null default 'SCHEDULED'
    constraint crm_appointments_status_chk check (status in ('SCHEDULED', 'COMPLETED', 'NO_SHOW', 'CANCELLED')),
  scheduled_at timestamptz not null,
  scheduled_date_vn date not null,
  target_project_id text null
    references public.direct_entry_projects(project_id) on delete restrict,
  target_industrial_park_id uuid null
    references public.industrial_parks(industrial_park_id) on delete restrict,
  handoff_phone_normalized text null
    constraint crm_appointments_handoff_phone_chk check (
      handoff_phone_normalized is null or handoff_phone_normalized ~ '^0[0-9]{9,10}$'
    ),
  note text null
    constraint crm_appointments_note_chk check (note is null or pg_catalog.char_length(note) <= 1000),
  created_by_app_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  version integer not null default 1
    constraint crm_appointments_version_chk check (version >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index crm_appointments_cycle_scheduled_idx
  on public.crm_appointments (care_cycle_id, scheduled_at desc);

create index crm_appointments_status_date_idx
  on public.crm_appointments (status, scheduled_date_vn);

create index crm_appointments_handoff_phone_idx
  on public.crm_appointments (handoff_phone_normalized)
  where handoff_phone_normalized is not null;

create trigger crm_appointments_set_updated_at
  before update on public.crm_appointments
  for each row execute function public.set_updated_at();

-- 10. crm_conversions
create table public.crm_conversions (
  conversion_id uuid primary key default gen_random_uuid(),
  care_cycle_id uuid not null
    references public.crm_care_cycles(care_cycle_id) on delete restrict,
  contact_id uuid not null
    references public.crm_contacts(contact_id) on delete restrict,
  marketing_owner_app_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  marketing_owner_person_id uuid null
    references public.organization_persons(person_id) on delete restrict,
  match_tier text not null
    constraint crm_conversions_match_tier_chk check (
      match_tier in ('TIER1_WORKER_ID', 'TIER2_HANDOFF_PHONE', 'TIER3_MANAGER_RECONCILED')
    ),
  status text not null
    constraint crm_conversions_status_chk check (
      status in ('WAITING_ENTRY', 'PENDING_RECONCILE', 'CONFIRMED', 'REJECTED')
    ),
  protection_expires_at timestamptz not null,
  worker_id uuid null
    references public.worker_profiles(worker_id) on delete restrict,
  entry_id uuid null
    references public.direct_entries(entry_id) on delete restrict,
  candidate_entry_id uuid null
    references public.direct_entries(entry_id) on delete restrict,
  target_project_id text null
    references public.direct_entry_projects(project_id) on delete restrict,
  match_confidence_note text null
    constraint crm_conversions_confidence_note_chk check (
      match_confidence_note is null or pg_catalog.char_length(match_confidence_note) <= 1000
    ),
  reconciled_by_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  reconcile_reason text null
    constraint crm_conversions_reconcile_reason_chk check (
      reconcile_reason is null or pg_catalog.char_length(reconcile_reason) <= 1000
    ),
  reconciled_at timestamptz null,
  confirmed_at timestamptz null,
  version integer not null default 1
    constraint crm_conversions_version_chk check (version >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index crm_conversions_confirmed_entry_uidx
  on public.crm_conversions (entry_id)
  where status = 'CONFIRMED' and entry_id is not null;

create unique index crm_conversions_active_cycle_uidx
  on public.crm_conversions (care_cycle_id)
  where status in ('WAITING_ENTRY', 'PENDING_RECONCILE', 'CONFIRMED');

create index crm_conversions_worker_status_idx
  on public.crm_conversions (worker_id, status)
  where worker_id is not null;

create index crm_conversions_status_created_idx
  on public.crm_conversions (status, created_at desc);

create index crm_conversions_candidate_entry_idx
  on public.crm_conversions (candidate_entry_id)
  where candidate_entry_id is not null;

create trigger crm_conversions_set_updated_at
  before update on public.crm_conversions
  for each row execute function public.set_updated_at();

-- 11. crm_idempotency_ledger
create table public.crm_idempotency_ledger (
  actor_scope_key text not null
    constraint crm_idempotency_ledger_actor_chk check (pg_catalog.char_length(pg_catalog.btrim(actor_scope_key)) between 1 and 128),
  operation_name text not null
    constraint crm_idempotency_ledger_op_chk check (pg_catalog.char_length(pg_catalog.btrim(operation_name)) between 1 and 96),
  idempotency_key text not null
    constraint crm_idempotency_ledger_key_chk check (pg_catalog.char_length(pg_catalog.btrim(idempotency_key)) between 1 and 128),
  request_hash text not null
    constraint crm_idempotency_ledger_hash_chk check (request_hash ~ '^[a-f0-9]{64}$'),
  response_payload jsonb not null,
  created_at timestamptz not null default now(),
  primary key (actor_scope_key, operation_name, idempotency_key)
);

-- Enable + FORCE RLS and revoke ALL table grants across all 12 CRM tables
alter table public.crm_policy_settings enable row level security;
alter table public.crm_policy_settings force row level security;
revoke all on table public.crm_policy_settings from public, anon, authenticated, service_role;

alter table public.crm_policy_revisions enable row level security;
alter table public.crm_policy_revisions force row level security;
revoke all on table public.crm_policy_revisions from public, anon, authenticated, service_role;

alter table public.crm_filter_presets enable row level security;
alter table public.crm_filter_presets force row level security;
revoke all on table public.crm_filter_presets from public, anon, authenticated, service_role;

alter table public.crm_contacts enable row level security;
alter table public.crm_contacts force row level security;
revoke all on table public.crm_contacts from public, anon, authenticated, service_role;

alter table public.crm_contact_phones enable row level security;
alter table public.crm_contact_phones force row level security;
revoke all on table public.crm_contact_phones from public, anon, authenticated, service_role;

alter table public.crm_campaigns enable row level security;
alter table public.crm_campaigns force row level security;
revoke all on table public.crm_campaigns from public, anon, authenticated, service_role;

alter table public.crm_care_cycles enable row level security;
alter table public.crm_care_cycles force row level security;
revoke all on table public.crm_care_cycles from public, anon, authenticated, service_role;

alter table public.crm_lead_sources enable row level security;
alter table public.crm_lead_sources force row level security;
revoke all on table public.crm_lead_sources from public, anon, authenticated, service_role;

alter table public.crm_contact_attempts enable row level security;
alter table public.crm_contact_attempts force row level security;
revoke all on table public.crm_contact_attempts from public, anon, authenticated, service_role;

alter table public.crm_appointments enable row level security;
alter table public.crm_appointments force row level security;
revoke all on table public.crm_appointments from public, anon, authenticated, service_role;

alter table public.crm_conversions enable row level security;
alter table public.crm_conversions force row level security;
revoke all on table public.crm_conversions from public, anon, authenticated, service_role;

alter table public.crm_idempotency_ledger enable row level security;
alter table public.crm_idempotency_ledger force row level security;
revoke all on table public.crm_idempotency_ledger from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 4: Internal CRM Engines & Triggers (ZERO execute grants)
-- =============================================================================

create or replace function public.crm__internal_resolve_root_worker_id(p_worker_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_curr uuid := p_worker_id;
  v_next uuid;
  v_hops integer := 0;
begin
  if v_curr is null then
    return null;
  end if;

  while v_hops < 8 loop
    select wp.merged_into_worker_id
      into v_next
      from public.worker_profiles wp
     where wp.worker_id = v_curr;

    if not found then
      return null;
    end if;

    exit when v_next is null;
    v_curr := v_next;
    v_hops := v_hops + 1;
  end loop;

  return v_curr;
end;
$function$;

revoke all on function public.crm__internal_resolve_root_worker_id(uuid)
  from public, anon, authenticated, service_role;

create or replace function public.crm__internal_cycle_protection_expires_at(p_care_cycle_id uuid)
returns timestamptz
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_cycle public.crm_care_cycles%rowtype;
  v_policy public.crm_policy_settings%rowtype;
  v_base_expires timestamptz;
  v_appt_max timestamptz;
  v_appt_expires timestamptz;
begin
  select * into v_cycle
    from public.crm_care_cycles c
   where c.care_cycle_id = p_care_cycle_id;

  if not found then
    return null;
  end if;

  select * into v_policy
    from public.crm_policy_settings p
   where p.policy_key = 'DEFAULT';

  v_base_expires :=
    coalesce(v_cycle.last_meaningful_touch_at, v_cycle.assigned_at, v_cycle.created_at)
    + pg_catalog.make_interval(days => v_policy.lead_protection_window_days);

  select pg_catalog.max(a.scheduled_at)
    into v_appt_max
    from public.crm_appointments a
   where a.care_cycle_id = p_care_cycle_id
     and a.status in ('SCHEDULED', 'COMPLETED');

  if v_appt_max is not null then
    v_appt_expires := v_appt_max + pg_catalog.make_interval(days => v_policy.appointment_protection_grace_days);
    return greatest(v_base_expires, v_appt_expires);
  end if;

  return v_base_expires;
end;
$function$;

revoke all on function public.crm__internal_cycle_protection_expires_at(uuid)
  from public, anon, authenticated, service_role;

create or replace function public.crm__internal_ingest_lead(
  p_source_channel text,
  p_idempotency_source_key text,
  p_full_name text,
  p_phone text default null,
  p_campaign_id uuid default null,
  p_brief_id uuid default null,
  p_application_id uuid default null,
  p_offboarding_entry_id uuid default null,
  p_worker_id uuid default null,
  p_desired_project_id text default null,
  p_desired_industrial_park_id uuid default null,
  p_desired_province_id uuid default null,
  p_area_text text default null,
  p_demand_note text default null,
  p_birth_year integer default null,
  p_gender text default null,
  p_external_ref text default null,
  p_raw_context jsonb default '{}'::jsonb,
  p_created_by_app_user_id uuid default null,
  p_assign_to_app_user_id uuid default null,
  p_is_shared_phone boolean default false,
  p_captured_at timestamptz default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := coalesce(p_captured_at, pg_catalog.clock_timestamp());
  v_name text;
  v_name_norm text;
  v_name_folded text;
  v_phone text;
  v_root_worker_id uuid;
  v_province_id uuid := p_desired_province_id;
  v_existing_src record;
  v_contact public.crm_contacts%rowtype;
  v_cycle public.crm_care_cycles%rowtype;
  v_created_contact boolean := false;
  v_phone_is_shared boolean := coalesce(p_is_shared_phone, false);
  v_phone_already_shared boolean := false;
  v_reapplied_after_dnc boolean := false;
  v_dedup_outcome text;
  v_lead_source_id uuid;
  v_assigned_person_id uuid;
  v_protection_expires timestamptz;
begin
  if p_source_channel not in ('MANUAL', 'WEB_PORTAL', 'ZALO_OA', 'FACEBOOK', 'OFFBOARDING', 'OTHER') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_idempotency_source_key is null or pg_catalog.char_length(pg_catalog.btrim(p_idempotency_source_key)) not between 1 and 200 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if p_full_name is null or p_full_name ~ '[\x00-\x1F\x7F]' then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  v_name := pg_catalog.regexp_replace(pg_catalog.btrim(p_full_name), '\s+', ' ', 'g');
  if pg_catalog.char_length(v_name) not between 1 and 160 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  v_name_norm := public.worker_identity_normalize_name(v_name);
  v_name_folded := public.crm__internal_fold_vietnamese(v_name);

  if p_phone is not null and pg_catalog.btrim(p_phone) <> '' then
    v_phone := public.crm__internal_normalize_phone(p_phone);
    if v_phone is null then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
  elsif p_source_channel <> 'OFFBOARDING' then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if p_worker_id is not null then
    v_root_worker_id := public.crm__internal_resolve_root_worker_id(p_worker_id);
  end if;

  if v_province_id is null and p_desired_industrial_park_id is not null then
    select ip.province_id
      into v_province_id
      from public.industrial_parks ip
     where ip.industrial_park_id = p_desired_industrial_park_id;
  end if;

  -- Deterministic advisory lock order: phone -> worker -> source key
  if v_phone is not null then
    perform pg_catalog.pg_advisory_xact_lock(public.crm__internal_lock_key('phone:' || v_phone));
  end if;
  if v_root_worker_id is not null then
    perform pg_catalog.pg_advisory_xact_lock(public.crm__internal_lock_key('worker:' || v_root_worker_id::text));
  end if;
  perform pg_catalog.pg_advisory_xact_lock(public.crm__internal_lock_key('source:' || p_idempotency_source_key));

  -- Fast idempotent return if this exact source key was already ingested
  select ls.lead_source_id, ls.contact_id, ls.care_cycle_id,
         c.queue_state, c.stage, c.reapplied_after_dnc
    into v_existing_src
    from public.crm_lead_sources ls
    join public.crm_care_cycles c
      on c.care_cycle_id = ls.care_cycle_id
   where ls.idempotency_source_key = p_idempotency_source_key;

  if found then
    return pg_catalog.jsonb_build_object(
      'contact_id', v_existing_src.contact_id,
      'care_cycle_id', v_existing_src.care_cycle_id,
      'lead_source_id', v_existing_src.lead_source_id,
      'queue_state', v_existing_src.queue_state,
      'stage', v_existing_src.stage,
      'dedup_outcome', case
        when v_existing_src.queue_state = 'ASSIGNED' then 'ATTACHED_TO_ASSIGNED_CYCLE'
        else 'ATTACHED_TO_QUEUED_CYCLE'
      end,
      'reapplied_after_dnc', v_existing_src.reapplied_after_dnc
    );
  end if;

  -- Resolve existing contact: 1) by worker_id, 2) by active unshared phone, 3) shared phone + folded name
  if v_root_worker_id is not null then
    select ct.*
      into v_contact
      from public.crm_contacts ct
     where ct.worker_id = v_root_worker_id
     for update;
  end if;

  if v_contact.contact_id is null and v_phone is not null then
    if not v_phone_is_shared then
      select ct.*
        into v_contact
        from public.crm_contact_phones cp
        join public.crm_contacts ct
          on ct.contact_id = cp.contact_id
       where cp.phone_normalized = v_phone
         and cp.active = true
         and cp.is_shared_phone = false
       limit 1
       for update of ct;
    end if;

    if v_contact.contact_id is null then
      select exists (
        select 1
          from public.crm_contact_phones cp
         where cp.phone_normalized = v_phone
           and cp.active = true
           and cp.is_shared_phone = true
      ) into v_phone_already_shared;

      if v_phone_is_shared or v_phone_already_shared then
        v_phone_is_shared := true;
        select ct.*
          into v_contact
          from public.crm_contact_phones cp
          join public.crm_contacts ct
            on ct.contact_id = cp.contact_id
         where cp.phone_normalized = v_phone
           and cp.active = true
           and ct.full_name_folded = v_name_folded
         order by ct.created_at asc
         limit 1
         for update of ct;
      end if;
    end if;
  end if;

  if v_contact.contact_id is null then
    insert into public.crm_contacts (
      full_name, full_name_norm, full_name_folded,
      birth_year, gender,
      desired_province_id, desired_industrial_park_id, desired_project_id,
      area_text, demand_note,
      worker_id, created_at, updated_at
    ) values (
      v_name, v_name_norm, v_name_folded,
      p_birth_year, nullif(pg_catalog.btrim(p_gender), ''),
      v_province_id, p_desired_industrial_park_id, p_desired_project_id,
      nullif(pg_catalog.btrim(p_area_text), ''), nullif(pg_catalog.btrim(p_demand_note), ''),
      v_root_worker_id, v_now, v_now
    ) returning * into v_contact;
    v_created_contact := true;
  else
    -- Lock contact deterministically before mutating profile or cycle
    perform pg_catalog.pg_advisory_xact_lock(public.crm__internal_lock_key('contact:' || v_contact.contact_id::text));

    update public.crm_contacts ct
       set birth_year = coalesce(ct.birth_year, p_birth_year),
           gender = coalesce(ct.gender, nullif(pg_catalog.btrim(p_gender), '')),
           desired_province_id = coalesce(v_province_id, ct.desired_province_id),
           desired_industrial_park_id = coalesce(p_desired_industrial_park_id, ct.desired_industrial_park_id),
           desired_project_id = coalesce(p_desired_project_id, ct.desired_project_id),
           area_text = coalesce(nullif(pg_catalog.btrim(p_area_text), ''), ct.area_text),
           demand_note = coalesce(nullif(pg_catalog.btrim(p_demand_note), ''), ct.demand_note),
           worker_id = case
             when ct.worker_id is null and v_root_worker_id is not null
                  and not exists (select 1 from public.crm_contacts o where o.worker_id = v_root_worker_id)
               then v_root_worker_id
             else ct.worker_id
           end,
           version = ct.version + 1
     where ct.contact_id = v_contact.contact_id
     returning * into v_contact;
  end if;

  if v_phone is not null then
    if v_phone_is_shared then
      -- Mark any existing active phone rows for this number as shared so partial unique index stays consistent
      update public.crm_contact_phones
         set is_shared_phone = true
       where phone_normalized = v_phone
         and active = true
         and is_shared_phone = false;
    end if;

    insert into public.crm_contact_phones (
      contact_id, phone_normalized, is_primary, is_shared_phone, active
    ) values (
      v_contact.contact_id,
      v_phone,
      not exists (
        select 1 from public.crm_contact_phones p
         where p.contact_id = v_contact.contact_id and p.active = true and p.is_primary = true
      ),
      v_phone_is_shared,
      true
    )
    on conflict (contact_id, phone_normalized) do update
      set active = true,
          is_shared_phone = public.crm_contact_phones.is_shared_phone or excluded.is_shared_phone;
  end if;

  if v_contact.do_not_contact and p_source_channel in ('WEB_PORTAL', 'ZALO_OA', 'FACEBOOK', 'OTHER') then
    v_reapplied_after_dnc := true;
  end if;

  -- Check open cycle for this contact
  select c.*
    into v_cycle
    from public.crm_care_cycles c
   where c.contact_id = v_contact.contact_id
     and c.queue_state in ('QUEUED', 'ASSIGNED')
   for update;

  if not found then
    if p_assign_to_app_user_id is not null then
      v_assigned_person_id := public.crm__internal_resolve_active_person_id(p_assign_to_app_user_id);
      insert into public.crm_care_cycles (
        contact_id, queue_state, stage,
        assigned_app_user_id, assigned_person_id, assigned_at,
        latest_source_channel, latest_source_at,
        target_project_id, target_industrial_park_id, target_brief_id,
        reapplied_after_dnc, created_at, updated_at
      ) values (
        v_contact.contact_id, 'ASSIGNED', 'NEW',
        p_assign_to_app_user_id, v_assigned_person_id, v_now,
        p_source_channel, v_now,
        coalesce(p_desired_project_id, v_contact.desired_project_id),
        coalesce(p_desired_industrial_park_id, v_contact.desired_industrial_park_id),
        p_brief_id,
        v_reapplied_after_dnc, v_now, v_now
      ) returning * into v_cycle;
    else
      insert into public.crm_care_cycles (
        contact_id, queue_state, stage,
        latest_source_channel, latest_source_at,
        target_project_id, target_industrial_park_id, target_brief_id,
        reapplied_after_dnc, created_at, updated_at
      ) values (
        v_contact.contact_id, 'QUEUED', 'NEW',
        p_source_channel, v_now,
        coalesce(p_desired_project_id, v_contact.desired_project_id),
        coalesce(p_desired_industrial_park_id, v_contact.desired_industrial_park_id),
        p_brief_id,
        v_reapplied_after_dnc, v_now, v_now
      ) returning * into v_cycle;
    end if;

    v_dedup_outcome := case
      when v_created_contact then 'NEW_CONTACT_AND_CYCLE'
      else 'REUSED_CONTACT_NEW_CYCLE'
    end;
  elsif v_cycle.queue_state = 'QUEUED' then
    update public.crm_care_cycles c
       set latest_source_channel = p_source_channel,
           latest_source_at = greatest(coalesce(c.latest_source_at, v_now), v_now),
           target_brief_id = coalesce(p_brief_id, c.target_brief_id),
           target_project_id = coalesce(p_desired_project_id, c.target_project_id),
           target_industrial_park_id = coalesce(p_desired_industrial_park_id, c.target_industrial_park_id),
           reapplied_after_dnc = c.reapplied_after_dnc or v_reapplied_after_dnc,
           version = c.version + 1
     where c.care_cycle_id = v_cycle.care_cycle_id
     returning * into v_cycle;
    v_dedup_outcome := 'ATTACHED_TO_QUEUED_CYCLE';
  else
    -- Existing ASSIGNED cycle: check dynamic protection window
    v_protection_expires := public.crm__internal_cycle_protection_expires_at(v_cycle.care_cycle_id);
    if v_protection_expires > v_now then
      update public.crm_care_cycles c
         set has_new_inbound_touch = true,
             next_action_due_at = least(coalesce(c.next_action_due_at, v_now), v_now),
             latest_source_channel = p_source_channel,
             latest_source_at = greatest(coalesce(c.latest_source_at, v_now), v_now),
             target_brief_id = coalesce(p_brief_id, c.target_brief_id),
             target_project_id = coalesce(p_desired_project_id, c.target_project_id),
             target_industrial_park_id = coalesce(p_desired_industrial_park_id, c.target_industrial_park_id),
             reapplied_after_dnc = c.reapplied_after_dnc or v_reapplied_after_dnc,
             version = c.version + 1
       where c.care_cycle_id = v_cycle.care_cycle_id
       returning * into v_cycle;
      v_dedup_outcome := 'ATTACHED_TO_ASSIGNED_CYCLE';
    else
      update public.crm_care_cycles c
         set queue_state = 'QUEUED',
             stage = 'NEW',
             assigned_app_user_id = null,
             assigned_person_id = null,
             assigned_at = null,
             has_new_inbound_touch = true,
             next_action_due_at = v_now,
             latest_source_channel = p_source_channel,
             latest_source_at = greatest(coalesce(c.latest_source_at, v_now), v_now),
             target_brief_id = coalesce(p_brief_id, c.target_brief_id),
             target_project_id = coalesce(p_desired_project_id, c.target_project_id),
             target_industrial_park_id = coalesce(p_desired_industrial_park_id, c.target_industrial_park_id),
             reapplied_after_dnc = c.reapplied_after_dnc or v_reapplied_after_dnc,
             version = c.version + 1
       where c.care_cycle_id = v_cycle.care_cycle_id
       returning * into v_cycle;
      v_dedup_outcome := 'REQUEUED_EXPIRED_ASSIGNED_CYCLE';
    end if;
  end if;

  insert into public.crm_lead_sources (
    contact_id, care_cycle_id, source_channel, idempotency_source_key,
    campaign_id, brief_id, application_id, offboarding_entry_id,
    external_ref, raw_context, captured_at, created_by_app_user_id
  ) values (
    v_contact.contact_id, v_cycle.care_cycle_id, p_source_channel, p_idempotency_source_key,
    p_campaign_id, p_brief_id, p_application_id, p_offboarding_entry_id,
    nullif(pg_catalog.btrim(p_external_ref), ''), coalesce(p_raw_context, '{}'::jsonb),
    v_now, p_created_by_app_user_id
  ) returning lead_source_id into v_lead_source_id;

  return pg_catalog.jsonb_build_object(
    'contact_id', v_contact.contact_id,
    'care_cycle_id', v_cycle.care_cycle_id,
    'lead_source_id', v_lead_source_id,
    'queue_state', v_cycle.queue_state,
    'stage', v_cycle.stage,
    'dedup_outcome', v_dedup_outcome,
    'reapplied_after_dnc', v_cycle.reapplied_after_dnc
  );
end;
$function$;

revoke all on function public.crm__internal_ingest_lead(
  text, text, text, text, uuid, uuid, uuid, uuid, uuid, text, uuid, uuid, text, text, integer, text, text, jsonb, uuid, uuid, boolean, timestamptz
) from public, anon, authenticated, service_role;

-- 3-Tier Conversion Engine (STRICTLY read-only on direct_entries / submissions / worker_profiles)
-- Universal lock order everywhere: (1) crm_care_cycles -> (2) crm_conversions -> (3) conv_entry:<entry_id>
create or replace function public.crm__internal_sync_entry_conversion(p_entry_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_entry record;
  v_policy public.crm_policy_settings%rowtype;
  v_root_worker_id uuid;
  v_entry_phone text;
  v_entry_name_folded text;
  v_entry_ts timestamptz;
  v_entry_date_vn date;
  v_conv public.crm_conversions%rowtype;
  v_cycle public.crm_care_cycles%rowtype;
  v_match record;
  v_contact_count integer := 0;
  v_is_shared_phone boolean := false;
  v_void_cycle_ids uuid[];
  v_cand_cycle_id uuid := null;
  v_cand_tier text := null;
  v_cand_status text := null;
  v_cand_close_reason text := null;
  v_cand_note text := null;
  v_cand_attach_worker boolean := false;
  v_cand_project_id text := null;
  v_owner_app_user_id uuid;
  v_owner_person_id uuid;
  v_cycle_protection timestamptz;
  v_eff_protection timestamptz;
  v_confirm_ts timestamptz;
begin
  if p_entry_id is null then
    return;
  end if;

  select
    e.entry_id,
    e.project_id,
    e.first_work_date,
    e.worker_id,
    e.worker_details,
    e.intake_confirmation_status,
    e.intake_confirmed_at,
    e.voided_at,
    e.deleted_at,
    e.created_at,
    s.state as submission_state,
    s.submitted_at,
    wp.phone as wp_phone,
    wp.display_name as wp_display_name
  into v_entry
  from public.direct_entries e
  join public.direct_entry_submissions s
    on s.submission_id = e.submission_id
  left join public.worker_profiles wp
    on wp.worker_id = e.worker_id
  where e.entry_id = p_entry_id;

  if not found then
    return;
  end if;

  -- Branch 1: Voided or deleted entry -> revert confirmed conversions & clear stale candidates
  if v_entry.voided_at is not null or v_entry.deleted_at is not null then
    select array(
      select distinct cv.care_cycle_id
        from public.crm_conversions cv
       where cv.entry_id = p_entry_id
          or cv.candidate_entry_id = p_entry_id
       order by cv.care_cycle_id asc
    ) into v_void_cycle_ids;

    if coalesce(pg_catalog.array_length(v_void_cycle_ids, 1), 0) = 0 then
      return;
    end if;

    -- Lock order: (1) crm_care_cycles -> (2) crm_conversions -> (3) conv_entry:<p_entry_id>
    perform 1
      from public.crm_care_cycles c
     where c.care_cycle_id = any(v_void_cycle_ids)
     order by c.care_cycle_id asc
     for update;

    perform 1
      from public.crm_conversions cv
     where cv.care_cycle_id = any(v_void_cycle_ids)
       and (cv.entry_id = p_entry_id or cv.candidate_entry_id = p_entry_id)
     order by cv.conversion_id asc
     for update;

    perform pg_catalog.pg_advisory_xact_lock(public.crm__internal_lock_key('conv_entry:' || p_entry_id::text));

    -- Clear stale candidate_entry_id references
    update public.crm_conversions cv
       set status = case
             when cv.status = 'PENDING_RECONCILE' and cv.match_tier = 'TIER3_MANAGER_RECONCILED' then 'REJECTED'
             else cv.status
           end,
           candidate_entry_id = null,
           reconcile_reason = case
             when cv.status = 'PENDING_RECONCILE' and cv.match_tier = 'TIER3_MANAGER_RECONCILED'
               then coalesce(cv.reconcile_reason, 'AUTO_CLEARED_ENTRY_VOIDED')
             else cv.reconcile_reason
           end,
           reconciled_at = case
             when cv.status = 'PENDING_RECONCILE' and cv.match_tier = 'TIER3_MANAGER_RECONCILED'
               then coalesce(cv.reconciled_at, v_now)
             else cv.reconciled_at
           end,
           version = cv.version + 1
     where cv.candidate_entry_id = p_entry_id
       and cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE');

    -- Revert confirmed conversions for this entry and reopen care cycle when eligible
    for v_conv in
      select cv.*
        from public.crm_conversions cv
       where cv.entry_id = p_entry_id
         and cv.status = 'CONFIRMED'
       order by cv.conversion_id asc
    loop
      update public.crm_conversions cv
         set status = 'WAITING_ENTRY',
             entry_id = null,
             candidate_entry_id = null,
             confirmed_at = null,
             version = cv.version + 1
       where cv.conversion_id = v_conv.conversion_id;

      select c.*
        into v_cycle
        from public.crm_care_cycles c
       where c.care_cycle_id = v_conv.care_cycle_id;

      if found
         and v_cycle.queue_state = 'CLOSED'
         and v_cycle.stage = 'CONVERTED'
         and v_conv.protection_expires_at > v_now
         and not exists (
           select 1
             from public.crm_care_cycles o
            where o.contact_id = v_cycle.contact_id
              and o.queue_state in ('QUEUED', 'ASSIGNED')
         ) then
        update public.crm_care_cycles c
           set queue_state = case when c.assigned_app_user_id is not null then 'ASSIGNED' else 'QUEUED' end,
               stage = 'WAITING_INTAKE',
               closed_at = null,
               close_reason_code = null,
               version = c.version + 1
         where c.care_cycle_id = v_cycle.care_cycle_id;
      end if;
    end loop;

    return;
  end if;

  -- Branch 2: Active & SUBMITTED entry only
  if v_entry.submission_state <> 'SUBMITTED' then
    return;
  end if;

  -- Fast short-circuit when CRM has no active assigned cycles or pending conversions
  if not exists (
    select 1 from public.crm_care_cycles c where c.queue_state = 'ASSIGNED' limit 1
  ) and not exists (
    select 1 from public.crm_conversions cv where cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE') limit 1
  ) then
    return;
  end if;

  -- Already confirmed on a conversion -> idempotent no-op
  if exists (
    select 1
      from public.crm_conversions cv
     where cv.entry_id = p_entry_id
       and cv.status = 'CONFIRMED'
  ) then
    return;
  end if;

  select * into v_policy
    from public.crm_policy_settings p
   where p.policy_key = 'DEFAULT';

  v_root_worker_id := public.crm__internal_resolve_root_worker_id(v_entry.worker_id);
  v_entry_phone := coalesce(
    public.crm__internal_normalize_phone(v_entry.wp_phone),
    case
      when v_entry.worker_details->'phone'->>'state' = 'provided'
        then public.crm__internal_normalize_phone(v_entry.worker_details->'phone'->>'value')
      else null
    end
  );
  v_entry_name_folded := public.crm__internal_fold_vietnamese(
    coalesce(v_entry.wp_display_name, v_entry.worker_details->>'display_name')
  );
  v_entry_ts := coalesce(v_entry.intake_confirmed_at, v_entry.submitted_at, v_entry.created_at, v_now);
  v_entry_date_vn := coalesce(v_entry.first_work_date, (v_entry_ts at time zone 'Asia/Ho_Chi_Minh')::date);
  v_confirm_ts := coalesce(v_entry.intake_confirmed_at, v_now);

  -- ---------------------------------------------------------------------------
  -- TIER 1: Match by worker_id (read-only candidate discovery before locking)
  -- ---------------------------------------------------------------------------
  if v_root_worker_id is not null then
    select cv.care_cycle_id, cv.target_project_id
      into v_cand_cycle_id, v_cand_project_id
      from public.crm_conversions cv
      join public.crm_contacts ct
        on ct.contact_id = cv.contact_id
     where cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE')
       and (cv.worker_id = v_root_worker_id or ct.worker_id = v_root_worker_id)
       and greatest(cv.protection_expires_at, public.crm__internal_cycle_protection_expires_at(cv.care_cycle_id)) >= v_entry_ts
     order by (cv.match_tier = 'TIER1_WORKER_ID') desc,
              (cv.target_project_id = v_entry.project_id) desc,
              cv.created_at asc
     limit 1;

    if v_cand_cycle_id is null then
      select c.care_cycle_id, c.target_project_id
        into v_cand_cycle_id, v_cand_project_id
        from public.crm_care_cycles c
        join public.crm_contacts ct
          on ct.contact_id = c.contact_id
       where ct.worker_id = v_root_worker_id
         and c.queue_state = 'ASSIGNED'
         and public.crm__internal_cycle_protection_expires_at(c.care_cycle_id) >= v_entry_ts
       order by c.assigned_at asc nulls last, c.care_cycle_id asc
       limit 1;
    end if;

    if v_cand_cycle_id is not null then
      v_cand_tier := 'TIER1_WORKER_ID';
      v_cand_status := case
        when v_entry.intake_confirmation_status = 'CONFIRMED' then 'CONFIRMED'
        else 'WAITING_ENTRY'
      end;
      v_cand_close_reason := 'CONVERTED_TIER1';
      v_cand_note := case
        when v_cand_status = 'CONFIRMED' then 'Tier 1 auto-matched by worker_id'
        else 'Tier 1 matched PENDING intake entry'
      end;
    end if;
  end if;

  -- ---------------------------------------------------------------------------
  -- TIER 2 (unique unshared phone) & TIER 3 (shared phone or multi-contact collision)
  -- ---------------------------------------------------------------------------
  if v_cand_cycle_id is null and v_entry_phone is not null then
    select exists (
      select 1
        from public.crm_contact_phones cp
       where cp.phone_normalized = v_entry_phone
         and cp.active = true
         and cp.is_shared_phone = true
    ) into v_is_shared_phone;

    with phone_candidates as (
      select distinct
        c.care_cycle_id,
        c.contact_id,
        coalesce(cv.target_project_id, c.target_project_id) as target_project_id,
        (v_entry_name_folded is not null and v_entry_name_folded <> '' and ct.full_name_folded = v_entry_name_folded) as name_match,
        (coalesce(cv.target_project_id, c.target_project_id) = v_entry.project_id) as project_match,
        (cv.conversion_id is not null) as has_waiting_conv,
        coalesce(c.last_meaningful_touch_at, c.assigned_at, c.created_at) as sort_ts
      from public.crm_care_cycles c
      join public.crm_contacts ct
        on ct.contact_id = c.contact_id
      left join public.crm_conversions cv
        on cv.care_cycle_id = c.care_cycle_id
       and cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE')
      where (
              c.queue_state = 'ASSIGNED'
              or cv.conversion_id is not null
            )
        and coalesce(cv.marketing_owner_app_user_id, c.assigned_app_user_id) is not null
        and greatest(
              coalesce(cv.protection_expires_at, public.crm__internal_cycle_protection_expires_at(c.care_cycle_id)),
              public.crm__internal_cycle_protection_expires_at(c.care_cycle_id)
            ) >= v_entry_ts
        and (
          exists (
            select 1
              from public.crm_contact_phones cp
             where cp.contact_id = c.contact_id
               and cp.phone_normalized = v_entry_phone
               and cp.active = true
          )
          or exists (
            select 1
              from public.crm_appointments a
             where a.care_cycle_id = c.care_cycle_id
               and a.handoff_phone_normalized = v_entry_phone
               and a.status in ('SCHEDULED', 'COMPLETED')
               and pg_catalog.abs(a.scheduled_date_vn - v_entry_date_vn) <= v_policy.handoff_auto_match_days
          )
        )
    )
    select
      (select pg_catalog.count(distinct pc.contact_id)::integer from phone_candidates pc) as contact_count,
      top_pc.*
    into v_match
    from (
      select *
        from phone_candidates
       order by name_match desc,
                project_match desc nulls last,
                has_waiting_conv desc,
                sort_ts desc,
                care_cycle_id asc
       limit 1
    ) top_pc;

    v_contact_count := coalesce(v_match.contact_count, 0);

    if v_contact_count = 1 and not v_is_shared_phone then
      v_cand_cycle_id := v_match.care_cycle_id;
      v_cand_project_id := v_match.target_project_id;
      v_cand_tier := 'TIER2_HANDOFF_PHONE';
      v_cand_status := case
        when v_entry.intake_confirmation_status = 'CONFIRMED' then 'CONFIRMED'
        else 'WAITING_ENTRY'
      end;
      v_cand_close_reason := 'CONVERTED_TIER2';
      v_cand_attach_worker := true;
      v_cand_note := case
        when v_cand_status = 'CONFIRMED' then 'Tier 2 auto-matched by unique handoff phone'
        else 'Tier 2 matched PENDING intake entry by unique handoff phone'
      end;
    elsif v_contact_count >= 1 then
      v_cand_cycle_id := v_match.care_cycle_id;
      v_cand_project_id := v_match.target_project_id;
      v_cand_tier := 'TIER3_MANAGER_RECONCILED';
      v_cand_status := 'PENDING_RECONCILE';
      v_cand_note := case
        when v_is_shared_phone then 'Shared phone detected; requires manager reconciliation'
        else 'Multiple active contacts matched phone; requires manager reconciliation'
      end;
    end if;
  end if;

  -- ---------------------------------------------------------------------------
  -- TIER 3 Fallback: Different phone, matched full_name_folded + project + appointment
  -- ---------------------------------------------------------------------------
  if v_cand_cycle_id is null and v_entry_name_folded is not null and v_entry_name_folded <> '' then
    select
      c.care_cycle_id,
      coalesce(a.target_project_id, c.target_project_id) as target_project_id
    into v_cand_cycle_id, v_cand_project_id
    from public.crm_care_cycles c
    join public.crm_contacts ct
      on ct.contact_id = c.contact_id
    join public.crm_appointments a
      on a.care_cycle_id = c.care_cycle_id
     and a.appointment_kind in ('JOINING', 'INTERVIEW')
     and a.status in ('SCHEDULED', 'COMPLETED')
     and coalesce(a.target_project_id, c.target_project_id) = v_entry.project_id
     and pg_catalog.abs(a.scheduled_date_vn - v_entry_date_vn) <= v_policy.handoff_auto_match_days
    left join public.crm_conversions cv
      on cv.care_cycle_id = c.care_cycle_id
     and cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE')
    where ct.full_name_folded = v_entry_name_folded
      and (c.queue_state = 'ASSIGNED' or cv.conversion_id is not null)
      and coalesce(cv.marketing_owner_app_user_id, c.assigned_app_user_id) is not null
      and greatest(
            coalesce(cv.protection_expires_at, public.crm__internal_cycle_protection_expires_at(c.care_cycle_id)),
            public.crm__internal_cycle_protection_expires_at(c.care_cycle_id)
          ) >= v_entry_ts
    order by (a.appointment_kind = 'JOINING') desc,
             pg_catalog.abs(a.scheduled_date_vn - v_entry_date_vn) asc,
             c.assigned_at asc nulls last,
             c.care_cycle_id asc
    limit 1;

    if v_cand_cycle_id is not null then
      v_cand_tier := 'TIER3_MANAGER_RECONCILED';
      v_cand_status := 'PENDING_RECONCILE';
      v_cand_note := 'Name + project + appointment matched (different phone); requires manager reconciliation';
    end if;
  end if;

  if v_cand_cycle_id is null then
    return;
  end if;

  -- ---------------------------------------------------------------------------
  -- Unified Lock-and-Upsert Tail: (1) crm_care_cycles -> (2) crm_conversions -> (3) conv_entry
  -- Prevents AB-BA deadlocks and eliminates 23505 collisions on active_cycle_uidx / confirmed_entry_uidx.
  -- ---------------------------------------------------------------------------
  select c.*
    into v_cycle
    from public.crm_care_cycles c
   where c.care_cycle_id = v_cand_cycle_id
   for update;

  if not found then
    return;
  end if;

  select cv.*
    into v_conv
    from public.crm_conversions cv
   where cv.care_cycle_id = v_cand_cycle_id
     and cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE', 'CONFIRMED')
   for update;

  -- Re-check cycle & conversion state under locks
  if v_conv.conversion_id is not null and v_conv.status = 'CONFIRMED' then
    return;
  end if;

  v_owner_app_user_id := coalesce(v_conv.marketing_owner_app_user_id, v_cycle.assigned_app_user_id);
  v_owner_person_id := coalesce(v_conv.marketing_owner_person_id, v_cycle.assigned_person_id);
  if v_owner_app_user_id is null then
    return;
  end if;
  if v_conv.conversion_id is null and v_cycle.queue_state <> 'ASSIGNED' then
    return;
  end if;

  v_cycle_protection := public.crm__internal_cycle_protection_expires_at(v_cycle.care_cycle_id);
  v_eff_protection := greatest(coalesce(v_conv.protection_expires_at, v_cycle_protection), v_cycle_protection);
  if v_eff_protection < v_entry_ts then
    return;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(public.crm__internal_lock_key('conv_entry:' || p_entry_id::text));

  if exists (
    select 1
      from public.crm_conversions cx
     where cx.entry_id = p_entry_id
       and cx.status = 'CONFIRMED'
  ) then
    return;
  end if;

  if v_cand_attach_worker and v_root_worker_id is not null then
    update public.crm_contacts ct
       set worker_id = v_root_worker_id,
           version = ct.version + 1
     where ct.contact_id = v_cycle.contact_id
       and ct.worker_id is null
       and not exists (
         select 1 from public.crm_contacts o where o.worker_id = v_root_worker_id
       );
  end if;

  if v_conv.conversion_id is not null then
    update public.crm_conversions cv
       set match_tier = case
             when v_cand_tier = 'TIER2_HANDOFF_PHONE' and cv.match_tier = 'TIER1_WORKER_ID' then 'TIER1_WORKER_ID'
             else v_cand_tier
           end,
           status = v_cand_status,
           protection_expires_at = v_eff_protection,
           worker_id = coalesce(v_root_worker_id, cv.worker_id),
           entry_id = case when v_cand_status = 'CONFIRMED' then p_entry_id else cv.entry_id end,
           candidate_entry_id = case when v_cand_status = 'CONFIRMED' then null else p_entry_id end,
           confirmed_at = case when v_cand_status = 'CONFIRMED' then v_confirm_ts else cv.confirmed_at end,
           match_confidence_note = v_cand_note,
           version = cv.version + 1
     where cv.conversion_id = v_conv.conversion_id;
  else
    insert into public.crm_conversions (
      care_cycle_id, contact_id, marketing_owner_app_user_id, marketing_owner_person_id,
      match_tier, status, protection_expires_at, worker_id,
      entry_id, candidate_entry_id, target_project_id,
      match_confidence_note, confirmed_at
    ) values (
      v_cycle.care_cycle_id, v_cycle.contact_id,
      v_owner_app_user_id, v_owner_person_id,
      v_cand_tier, v_cand_status, v_eff_protection, v_root_worker_id,
      case when v_cand_status = 'CONFIRMED' then p_entry_id else null end,
      case when v_cand_status = 'CONFIRMED' then null else p_entry_id end,
      coalesce(v_cand_project_id, v_cycle.target_project_id, v_entry.project_id),
      v_cand_note,
      case when v_cand_status = 'CONFIRMED' then v_confirm_ts else null end
    );
  end if;

  if v_cand_status = 'CONFIRMED' and v_cycle.queue_state <> 'CLOSED' then
    update public.crm_care_cycles c
       set queue_state = 'CLOSED',
           stage = 'CONVERTED',
           closed_at = coalesce(c.closed_at, v_confirm_ts),
           close_reason_code = coalesce(c.close_reason_code, v_cand_close_reason),
           version = c.version + 1
     where c.care_cycle_id = v_cycle.care_cycle_id;
  end if;
end;
$function$;

revoke all on function public.crm__internal_sync_entry_conversion(uuid)
  from public, anon, authenticated, service_role;

-- AFTER Triggers on direct_entries & direct_entry_submissions (read-only on source tables)
create or replace function public.crm__internal_trg_direct_entries_conversion()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  perform public.crm__internal_sync_entry_conversion(new.entry_id);
  return null;
end;
$function$;

revoke all on function public.crm__internal_trg_direct_entries_conversion()
  from public, anon, authenticated, service_role;

drop trigger if exists crm_direct_entries_conversion_trg on public.direct_entries;
create trigger crm_direct_entries_conversion_trg
  after insert or update of worker_id, intake_confirmation_status, voided_at, deleted_at
  on public.direct_entries
  for each row
  execute function public.crm__internal_trg_direct_entries_conversion();

create or replace function public.crm__internal_trg_submissions_conversion()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_entry_id uuid;
begin
  for v_entry_id in
    select e.entry_id
      from public.direct_entries e
     where e.submission_id = new.submission_id
       and e.voided_at is null
       and e.deleted_at is null
     order by e.entry_id asc
  loop
    perform public.crm__internal_sync_entry_conversion(v_entry_id);
  end loop;
  return null;
end;
$function$;

revoke all on function public.crm__internal_trg_submissions_conversion()
  from public, anon, authenticated, service_role;

drop trigger if exists crm_direct_entry_submissions_conversion_trg on public.direct_entry_submissions;
create trigger crm_direct_entry_submissions_conversion_trg
  after update of state
  on public.direct_entry_submissions
  for each row
  when (new.state = 'SUBMITTED' and old.state is distinct from 'SUBMITTED')
  execute function public.crm__internal_trg_submissions_conversion();

-- =============================================================================
-- SECTION 5: Public CRM RPC #1 (Access Resolver) + Internal Access Guard
-- =============================================================================

-- 1. crm_resolve_actor_access(uuid, uuid)
create or replace function public.crm_resolve_actor_access(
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
  v_user public.direct_entry_app_users%rowtype;
  v_is_full_admin boolean := false;
  v_roles text[] := array[]::text[];
  v_allow_self_claim boolean := true;
  v_actor_person_id uuid := null;
  v_has_admin boolean := false;
  v_has_manager boolean := false;
  v_has_agent boolean := false;
  v_has_bod boolean := false;
  v_can_access boolean := false;
begin
  if p_auth_subject is null or p_app_user_id is null then
    perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
  end if;

  select u.*
    into v_user
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id
     and u.auth_subject = p_auth_subject;

  -- Spoofed or nonexistent actor mapping -> fail closed via canonical guard (42501)
  if not found then
    perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
  end if;

  -- Validly mapped but disabled or external account -> fail closed with can_access = false
  if not v_user.enabled or public.direct_entry_authz__internal_is_external_account(p_app_user_id) then
    return pg_catalog.jsonb_build_object(
      'can_access', false,
      'is_full_admin', false,
      'roles', '[]'::jsonb,
      'can_operate_leads', false,
      'can_self_claim_queue', false,
      'can_manage_crm', false,
      'can_admin_crm', false,
      'can_view_bod_analytics', false,
      'actor_person_id', null
    );
  end if;

  -- Canonical actor mapping check for enabled internal user
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  v_is_full_admin := public.crm__internal_is_full_admin(p_app_user_id);

  select coalesce(
    array(
      select distinct mr.role_code
        from public.authz_user_group_members m
        join public.authz_user_groups g
          on g.group_id = m.group_id
         and g.active = true
         and g.team_id is null
         and g.is_system_admin = false
        join public.organization_departments d
          on d.department_id = g.department_id
         and d.is_active = true
        join public.authz_user_group_module_roles mr
          on mr.group_id = g.group_id
         and mr.module_code = 'crm'
         and mr.ended_at is null
         and mr.started_at <= pg_catalog.clock_timestamp()
       where m.app_user_id = p_app_user_id
         and m.ended_at is null
         and m.started_at <= pg_catalog.clock_timestamp()
       order by mr.role_code asc
    ),
    array[]::text[]
  ) into v_roles;

  select coalesce(p.allow_agent_self_claim_queue, true)
    into v_allow_self_claim
    from public.crm_policy_settings p
   where p.policy_key = 'DEFAULT';

  v_actor_person_id := public.crm__internal_resolve_active_person_id(p_app_user_id);

  v_has_admin := v_is_full_admin or ('CRM_ADMIN' = any(v_roles));
  v_has_manager := ('CRM_MANAGER' = any(v_roles));
  v_has_agent := ('CRM_AGENT' = any(v_roles));
  v_has_bod := ('CRM_BOD_VIEWER' = any(v_roles));
  v_can_access := v_has_admin or v_has_manager or v_has_agent or v_has_bod;

  return pg_catalog.jsonb_build_object(
    'can_access', v_can_access,
    'is_full_admin', v_is_full_admin,
    'roles', coalesce(pg_catalog.to_jsonb(v_roles), '[]'::jsonb),
    'can_operate_leads', (v_has_admin or v_has_manager or v_has_agent),
    'can_self_claim_queue', (v_has_admin or v_has_manager or (v_has_agent and v_allow_self_claim)),
    'can_manage_crm', (v_has_admin or v_has_manager),
    'can_admin_crm', v_has_admin,
    'can_view_bod_analytics', (v_has_admin or v_has_manager or v_has_bod),
    'actor_person_id', v_actor_person_id
  );
end;
$function$;

revoke all on function public.crm_resolve_actor_access(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_resolve_actor_access(uuid, uuid)
  to service_role;

-- Internal guard shared by operational CRM RPCs
create or replace function public.crm__internal_assert_access(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_required text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_allowed boolean := false;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
  v_access := public.crm_resolve_actor_access(p_auth_subject, p_app_user_id);

  v_allowed := case p_required
    when 'ACCESS' then coalesce((v_access->>'can_access')::boolean, false)
    when 'OPERATE' then coalesce((v_access->>'can_operate_leads')::boolean, false)
    when 'MANAGE' then coalesce((v_access->>'can_manage_crm')::boolean, false)
    when 'ADMIN' then coalesce((v_access->>'can_admin_crm')::boolean, false)
    when 'BOD_ANALYTICS' then coalesce((v_access->>'can_view_bod_analytics')::boolean, false)
    else false
  end;

  if not v_allowed then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  return v_access;
end;
$function$;

revoke all on function public.crm__internal_assert_access(uuid, uuid, text)
  from public, anon, authenticated, service_role;

-- Internal idempotency ledger helpers (check/lock & record)
create or replace function public.crm__internal_idem_begin(
  p_actor_scope_key text,
  p_operation_name text,
  p_idempotency_key text,
  p_request_hash text,
  p_strict_external boolean default false
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_key text := pg_catalog.btrim(coalesce(p_idempotency_key, ''));
  v_row public.crm_idempotency_ledger%rowtype;
begin
  if p_strict_external then
    if pg_catalog.char_length(v_key) not between 16 and 128 or v_key !~ '^[A-Za-z0-9._:-]+$' then
      raise exception 'IDEMPOTENCY_KEY_INVALID' using errcode = 'PT400';
    end if;
  else
    if pg_catalog.char_length(v_key) not between 1 and 128 or v_key ~ '[\x00-\x1F\x7F]' then
      raise exception 'IDEMPOTENCY_KEY_INVALID' using errcode = 'PT400';
    end if;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    public.crm__internal_lock_key('idem:' || p_actor_scope_key || ':' || p_operation_name || ':' || v_key)
  );

  select l.*
    into v_row
    from public.crm_idempotency_ledger l
   where l.actor_scope_key = p_actor_scope_key
     and l.operation_name = p_operation_name
     and l.idempotency_key = v_key
   for update;

  if found then
    if v_row.request_hash <> p_request_hash then
      raise exception 'IDEMPOTENCY_CONFLICT' using errcode = 'PT409';
    end if;
    return v_row.response_payload || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  return null;
end;
$function$;

revoke all on function public.crm__internal_idem_begin(text, text, text, text, boolean)
  from public, anon, authenticated, service_role;

create or replace function public.crm__internal_idem_save(
  p_actor_scope_key text,
  p_operation_name text,
  p_idempotency_key text,
  p_request_hash text,
  p_response_payload jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_key text := pg_catalog.btrim(p_idempotency_key);
  v_payload jsonb := p_response_payload || pg_catalog.jsonb_build_object('replayed', false);
begin
  insert into public.crm_idempotency_ledger (
    actor_scope_key, operation_name, idempotency_key, request_hash, response_payload
  ) values (
    p_actor_scope_key, p_operation_name, v_key, p_request_hash, v_payload
  );

  return v_payload;
end;
$function$;

revoke all on function public.crm__internal_idem_save(text, text, text, text, jsonb)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 6: Public CRM RPCs #2 - #12 (service_role EXECUTE ONLY)
-- =============================================================================

-- 2. crm_get_policy_and_presets_v1
create or replace function public.crm_get_policy_and_presets_v1(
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
  v_policy public.crm_policy_settings%rowtype;
  v_presets jsonb := '[]'::jsonb;
begin
  perform public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'ACCESS');

  select p.*
    into v_policy
    from public.crm_policy_settings p
   where p.policy_key = 'DEFAULT';

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'preset_id', fp.preset_id,
        'name', fp.name,
        'scope_kind', fp.scope_kind,
        'owner_app_user_id', fp.owner_app_user_id,
        'filter_payload', fp.filter_payload,
        'version', fp.version,
        'updated_at', public.crm__internal_iso_utc(fp.updated_at)
      )
      order by (fp.scope_kind = 'SHARED') desc, pg_catalog.lower(fp.name) asc, fp.preset_id asc
    ),
    '[]'::jsonb
  )
    into v_presets
    from public.crm_filter_presets fp
   where fp.active = true
     and (fp.scope_kind = 'SHARED' or fp.owner_app_user_id = p_app_user_id);

  return pg_catalog.jsonb_build_object(
    'policy', pg_catalog.jsonb_build_object(
      'policy_key', v_policy.policy_key,
      'lead_protection_window_days', v_policy.lead_protection_window_days,
      'appointment_protection_grace_days', v_policy.appointment_protection_grace_days,
      'handoff_auto_match_days', v_policy.handoff_auto_match_days,
      'unworked_reclaim_hours', v_policy.unworked_reclaim_hours,
      'default_offboarding_cooldown_days', v_policy.default_offboarding_cooldown_days,
      'recare_cooldown_after_closed_cycle_days', v_policy.recare_cooldown_after_closed_cycle_days,
      'excluded_leave_reason_keywords', coalesce(pg_catalog.to_jsonb(v_policy.excluded_leave_reason_keywords), '[]'::jsonb),
      'allow_agent_self_claim_queue', v_policy.allow_agent_self_claim_queue,
      'version', v_policy.version,
      'updated_by_app_user_id', v_policy.updated_by_app_user_id,
      'updated_at', public.crm__internal_iso_utc(v_policy.updated_at)
    ),
    'presets', v_presets
  );
end;
$function$;

revoke all on function public.crm_get_policy_and_presets_v1(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_get_policy_and_presets_v1(uuid, uuid)
  to service_role;

-- 3. crm_update_policy_settings_v1
create or replace function public.crm_update_policy_settings_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_expected_version integer,
  p_lead_protection_window_days integer,
  p_appointment_protection_grace_days integer,
  p_handoff_auto_match_days integer,
  p_unworked_reclaim_hours integer,
  p_default_offboarding_cooldown_days integer,
  p_recare_cooldown_after_closed_cycle_days integer,
  p_excluded_leave_reason_keywords text[],
  p_allow_agent_self_claim_queue boolean,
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
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'UPDATE_POLICY';
  v_reason text := nullif(pg_catalog.btrim(p_reason), '');
  v_keywords text[];
  v_hash text;
  v_replayed jsonb;
  v_before public.crm_policy_settings%rowtype;
  v_after public.crm_policy_settings%rowtype;
  v_before_json jsonb;
  v_after_json jsonb;
begin
  perform public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'ADMIN');

  if p_expected_version is null or p_expected_version < 1
     or p_lead_protection_window_days is null or p_lead_protection_window_days not between 1 and 365
     or p_appointment_protection_grace_days is null or p_appointment_protection_grace_days not between 0 and 90
     or p_handoff_auto_match_days is null or p_handoff_auto_match_days not between 1 and 60
     or p_unworked_reclaim_hours is null or p_unworked_reclaim_hours not between 1 and 720
     or p_default_offboarding_cooldown_days is null or p_default_offboarding_cooldown_days not between 0 and 365
     or p_recare_cooldown_after_closed_cycle_days is null or p_recare_cooldown_after_closed_cycle_days not between 0 and 365
     or p_allow_agent_self_claim_queue is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if v_reason is not null and pg_catalog.char_length(v_reason) > 500 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_keywords := coalesce(
    array(
      select distinct nullif(pg_catalog.btrim(x), '')
        from unnest(coalesce(p_excluded_leave_reason_keywords, array[]::text[])) as x
       where nullif(pg_catalog.btrim(x), '') is not null
       order by 1 asc
    ),
    array[]::text[]
  );
  if coalesce(pg_catalog.array_length(v_keywords, 1), 0) > 50 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'expected_version', p_expected_version,
      'lead_protection_window_days', p_lead_protection_window_days,
      'appointment_protection_grace_days', p_appointment_protection_grace_days,
      'handoff_auto_match_days', p_handoff_auto_match_days,
      'unworked_reclaim_hours', p_unworked_reclaim_hours,
      'default_offboarding_cooldown_days', p_default_offboarding_cooldown_days,
      'recare_cooldown_after_closed_cycle_days', p_recare_cooldown_after_closed_cycle_days,
      'excluded_leave_reason_keywords', pg_catalog.to_jsonb(v_keywords),
      'allow_agent_self_claim_queue', p_allow_agent_self_claim_queue,
      'reason', v_reason
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  select p.*
    into v_before
    from public.crm_policy_settings p
   where p.policy_key = 'DEFAULT'
   for update;

  if v_before.version <> p_expected_version then
    raise exception 'VERSION_CONFLICT'
      using errcode = 'PT409',
            detail = pg_catalog.jsonb_build_object('current_version', v_before.version)::text;
  end if;

  v_before_json := pg_catalog.jsonb_build_object(
    'policy_key', v_before.policy_key,
    'lead_protection_window_days', v_before.lead_protection_window_days,
    'appointment_protection_grace_days', v_before.appointment_protection_grace_days,
    'handoff_auto_match_days', v_before.handoff_auto_match_days,
    'unworked_reclaim_hours', v_before.unworked_reclaim_hours,
    'default_offboarding_cooldown_days', v_before.default_offboarding_cooldown_days,
    'recare_cooldown_after_closed_cycle_days', v_before.recare_cooldown_after_closed_cycle_days,
    'excluded_leave_reason_keywords', pg_catalog.to_jsonb(v_before.excluded_leave_reason_keywords),
    'allow_agent_self_claim_queue', v_before.allow_agent_self_claim_queue,
    'version', v_before.version
  );

  update public.crm_policy_settings p
     set lead_protection_window_days = p_lead_protection_window_days,
         appointment_protection_grace_days = p_appointment_protection_grace_days,
         handoff_auto_match_days = p_handoff_auto_match_days,
         unworked_reclaim_hours = p_unworked_reclaim_hours,
         default_offboarding_cooldown_days = p_default_offboarding_cooldown_days,
         recare_cooldown_after_closed_cycle_days = p_recare_cooldown_after_closed_cycle_days,
         excluded_leave_reason_keywords = v_keywords,
         allow_agent_self_claim_queue = p_allow_agent_self_claim_queue,
         version = p.version + 1,
         updated_by_app_user_id = p_app_user_id
   where p.policy_key = 'DEFAULT'
   returning * into v_after;

  v_after_json := pg_catalog.jsonb_build_object(
    'policy_key', v_after.policy_key,
    'lead_protection_window_days', v_after.lead_protection_window_days,
    'appointment_protection_grace_days', v_after.appointment_protection_grace_days,
    'handoff_auto_match_days', v_after.handoff_auto_match_days,
    'unworked_reclaim_hours', v_after.unworked_reclaim_hours,
    'default_offboarding_cooldown_days', v_after.default_offboarding_cooldown_days,
    'recare_cooldown_after_closed_cycle_days', v_after.recare_cooldown_after_closed_cycle_days,
    'excluded_leave_reason_keywords', pg_catalog.to_jsonb(v_after.excluded_leave_reason_keywords),
    'allow_agent_self_claim_queue', v_after.allow_agent_self_claim_queue,
    'version', v_after.version,
    'updated_by_app_user_id', v_after.updated_by_app_user_id,
    'updated_at', public.crm__internal_iso_utc(v_after.updated_at)
  );

  insert into public.crm_policy_revisions (
    policy_key, version, actor_app_user_id, reason, before_snapshot, after_snapshot
  ) values (
    'DEFAULT', v_after.version, p_app_user_id, v_reason, v_before_json, v_after_json
  );

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object('policy', v_after_json)
  );
end;
$function$;

revoke all on function public.crm_update_policy_settings_v1(
  uuid, uuid, integer, integer, integer, integer, integer, integer, integer, text[], boolean, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_update_policy_settings_v1(
  uuid, uuid, integer, integer, integer, integer, integer, integer, integer, text[], boolean, text, text
) to service_role;

-- 4. crm_upsert_filter_preset_v1
create or replace function public.crm_upsert_filter_preset_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_preset_id uuid default null,
  p_expected_version integer default null,
  p_name text default null,
  p_scope_kind text default 'PERSONAL',
  p_filter_payload jsonb default '{}'::jsonb,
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
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'UPSERT_FILTER_PRESET';
  v_name text := nullif(pg_catalog.btrim(p_name), '');
  v_scope_kind text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_scope_kind, 'PERSONAL')));
  v_hash text;
  v_replayed jsonb;
  v_existing public.crm_filter_presets%rowtype;
  v_saved public.crm_filter_presets%rowtype;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');

  if v_name is null or pg_catalog.char_length(v_name) not between 1 and 120 or v_name ~ '[\x00-\x1F\x7F]' then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_scope_kind not in ('SHARED', 'PERSONAL') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_filter_payload is null or pg_catalog.jsonb_typeof(p_filter_payload) <> 'object' then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_scope_kind = 'SHARED' and not coalesce((v_access->>'can_manage_crm')::boolean, false) then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'preset_id', p_preset_id,
      'expected_version', p_expected_version,
      'name', v_name,
      'scope_kind', v_scope_kind,
      'filter_payload', p_filter_payload
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  if p_preset_id is null then
    insert into public.crm_filter_presets (
      name, scope_kind, owner_app_user_id, filter_payload
    ) values (
      v_name, v_scope_kind, p_app_user_id, p_filter_payload
    ) returning * into v_saved;
  else
    if p_expected_version is null or p_expected_version < 1 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;

    select fp.*
      into v_existing
      from public.crm_filter_presets fp
     where fp.preset_id = p_preset_id
       and fp.active = true
     for update;

    if not found then
      raise exception 'PRESET_NOT_FOUND' using errcode = 'P0002';
    end if;

    if v_existing.scope_kind = 'SHARED' and not coalesce((v_access->>'can_manage_crm')::boolean, false) then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
    if v_existing.scope_kind = 'PERSONAL' and v_existing.owner_app_user_id <> p_app_user_id then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
    if v_existing.version <> p_expected_version then
      raise exception 'VERSION_CONFLICT'
        using errcode = 'PT409',
              detail = pg_catalog.jsonb_build_object('current_version', v_existing.version)::text;
    end if;

    update public.crm_filter_presets fp
       set name = v_name,
           scope_kind = v_scope_kind,
           filter_payload = p_filter_payload,
           version = fp.version + 1
     where fp.preset_id = p_preset_id
     returning * into v_saved;
  end if;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'preset_id', v_saved.preset_id,
      'name', v_saved.name,
      'scope_kind', v_saved.scope_kind,
      'owner_app_user_id', v_saved.owner_app_user_id,
      'filter_payload', v_saved.filter_payload,
      'version', v_saved.version,
      'updated_at', public.crm__internal_iso_utc(v_saved.updated_at)
    )
  );
end;
$function$;

revoke all on function public.crm_upsert_filter_preset_v1(
  uuid, uuid, uuid, integer, text, text, jsonb, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_upsert_filter_preset_v1(
  uuid, uuid, uuid, integer, text, text, jsonb, text
) to service_role;

-- 5. crm_delete_filter_preset_v1
create or replace function public.crm_delete_filter_preset_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_preset_id uuid,
  p_expected_version integer,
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
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'DELETE_FILTER_PRESET';
  v_hash text;
  v_replayed jsonb;
  v_existing public.crm_filter_presets%rowtype;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');

  if p_preset_id is null or p_expected_version is null or p_expected_version < 1 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object('preset_id', p_preset_id, 'expected_version', p_expected_version)
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  select fp.*
    into v_existing
    from public.crm_filter_presets fp
   where fp.preset_id = p_preset_id
     and fp.active = true
   for update;

  if not found then
    raise exception 'PRESET_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_existing.scope_kind = 'SHARED' and not coalesce((v_access->>'can_manage_crm')::boolean, false) then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;
  if v_existing.scope_kind = 'PERSONAL'
     and v_existing.owner_app_user_id <> p_app_user_id
     and not coalesce((v_access->>'can_manage_crm')::boolean, false) then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;
  if v_existing.version <> p_expected_version then
    raise exception 'VERSION_CONFLICT'
      using errcode = 'PT409',
            detail = pg_catalog.jsonb_build_object('current_version', v_existing.version)::text;
  end if;

  update public.crm_filter_presets fp
     set active = false,
         version = fp.version + 1
   where fp.preset_id = p_preset_id;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'preset_id', p_preset_id,
      'deleted', true,
      'version', v_existing.version + 1
    )
  );
end;
$function$;

revoke all on function public.crm_delete_filter_preset_v1(uuid, uuid, uuid, integer, text)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_delete_filter_preset_v1(uuid, uuid, uuid, integer, text)
  to service_role;

-- 6. crm_list_campaigns_v1 (non-PII catalog, allowed for any CRM role including BOD Viewer)
create or replace function public.crm_list_campaigns_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_include_inactive boolean default false,
  p_search text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_search_folded text := nullif(public.crm__internal_fold_vietnamese(p_search), '');
  v_items jsonb := '[]'::jsonb;
begin
  perform public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'ACCESS');

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'campaign_id', cm.campaign_id,
        'code', cm.code,
        'name', cm.name,
        'channel_hint', cm.channel_hint,
        'target_project_id', cm.target_project_id,
        'target_project_name', prj.display_name,
        'target_industrial_park_id', cm.target_industrial_park_id,
        'target_industrial_park_name', ip.display_name,
        'manager_app_user_id', cm.manager_app_user_id,
        'manager_display_name', mgr.display_name,
        'active', cm.active,
        'version', cm.version,
        'updated_at', public.crm__internal_iso_utc(cm.updated_at)
      )
      order by cm.active desc, pg_catalog.lower(cm.name) asc, cm.campaign_id asc
    ),
    '[]'::jsonb
  )
    into v_items
    from public.crm_campaigns cm
    left join public.direct_entry_projects prj
      on prj.project_id = cm.target_project_id
    left join public.industrial_parks ip
      on ip.industrial_park_id = cm.target_industrial_park_id
    left join public.direct_entry_app_users mgr
      on mgr.app_user_id = cm.manager_app_user_id
   where (coalesce(p_include_inactive, false) or cm.active = true)
     and (
       v_search_folded is null
       or public.crm__internal_fold_vietnamese(cm.name) like '%' || v_search_folded || '%'
       or pg_catalog.lower(cm.code) like '%' || v_search_folded || '%'
     );

  return pg_catalog.jsonb_build_object('items', v_items);
end;
$function$;

revoke all on function public.crm_list_campaigns_v1(uuid, uuid, boolean, text)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_list_campaigns_v1(uuid, uuid, boolean, text)
  to service_role;

-- 7. crm_upsert_campaign_v1
create or replace function public.crm_upsert_campaign_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_campaign_id uuid default null,
  p_expected_version integer default null,
  p_code text default null,
  p_name text default null,
  p_channel_hint text default null,
  p_target_project_id text default null,
  p_target_industrial_park_id uuid default null,
  p_manager_app_user_id uuid default null,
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
  v_op text := 'UPSERT_CAMPAIGN';
  v_code text := nullif(pg_catalog.btrim(p_code), '');
  v_name text := nullif(pg_catalog.btrim(p_name), '');
  v_channel text := nullif(pg_catalog.upper(pg_catalog.btrim(p_channel_hint)), '');
  v_project_id text := nullif(pg_catalog.btrim(p_target_project_id), '');
  v_active boolean := coalesce(p_active, true);
  v_hash text;
  v_replayed jsonb;
  v_existing public.crm_campaigns%rowtype;
  v_saved public.crm_campaigns%rowtype;
begin
  perform public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'MANAGE');

  if v_code is null or v_code !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$' then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_name is null or pg_catalog.char_length(v_name) not between 1 and 160 or v_name ~ '[\x00-\x1F\x7F]' then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_channel is not null and v_channel not in ('MANUAL', 'WEB_PORTAL', 'ZALO_OA', 'FACEBOOK', 'OFFBOARDING', 'OTHER') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if v_project_id is not null and not exists (
    select 1 from public.direct_entry_projects p where p.project_id = v_project_id
  ) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_target_industrial_park_id is not null and not exists (
    select 1 from public.industrial_parks ip where ip.industrial_park_id = p_target_industrial_park_id
  ) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_manager_app_user_id is not null and (
    not exists (select 1 from public.direct_entry_app_users u where u.app_user_id = p_manager_app_user_id and u.enabled = true)
    or public.direct_entry_authz__internal_is_external_account(p_manager_app_user_id)
  ) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'campaign_id', p_campaign_id,
      'expected_version', p_expected_version,
      'code', v_code,
      'name', v_name,
      'channel_hint', v_channel,
      'target_project_id', v_project_id,
      'target_industrial_park_id', p_target_industrial_park_id,
      'manager_app_user_id', p_manager_app_user_id,
      'active', v_active
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  if p_campaign_id is null then
    if exists (select 1 from public.crm_campaigns cm where cm.code = v_code) then
      raise exception 'CAMPAIGN_CODE_CONFLICT' using errcode = 'PT409';
    end if;

    insert into public.crm_campaigns (
      code, name, channel_hint, target_project_id, target_industrial_park_id, manager_app_user_id, active
    ) values (
      v_code, v_name, v_channel, v_project_id, p_target_industrial_park_id, p_manager_app_user_id, v_active
    ) returning * into v_saved;
  else
    if p_expected_version is null or p_expected_version < 1 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;

    select cm.*
      into v_existing
      from public.crm_campaigns cm
     where cm.campaign_id = p_campaign_id
     for update;

    if not found then
      raise exception 'CAMPAIGN_NOT_FOUND' using errcode = 'P0002';
    end if;
    if v_existing.version <> p_expected_version then
      raise exception 'VERSION_CONFLICT'
        using errcode = 'PT409',
              detail = pg_catalog.jsonb_build_object('current_version', v_existing.version)::text;
    end if;
    if exists (select 1 from public.crm_campaigns cm where cm.code = v_code and cm.campaign_id <> p_campaign_id) then
      raise exception 'CAMPAIGN_CODE_CONFLICT' using errcode = 'PT409';
    end if;

    update public.crm_campaigns cm
       set code = v_code,
           name = v_name,
           channel_hint = v_channel,
           target_project_id = v_project_id,
           target_industrial_park_id = p_target_industrial_park_id,
           manager_app_user_id = p_manager_app_user_id,
           active = v_active,
           version = cm.version + 1
     where cm.campaign_id = p_campaign_id
     returning * into v_saved;
  end if;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'campaign_id', v_saved.campaign_id,
      'code', v_saved.code,
      'name', v_saved.name,
      'channel_hint', v_saved.channel_hint,
      'target_project_id', v_saved.target_project_id,
      'target_industrial_park_id', v_saved.target_industrial_park_id,
      'manager_app_user_id', v_saved.manager_app_user_id,
      'active', v_saved.active,
      'version', v_saved.version,
      'updated_at', public.crm__internal_iso_utc(v_saved.updated_at)
    )
  );
end;
$function$;

revoke all on function public.crm_upsert_campaign_v1(
  uuid, uuid, uuid, integer, text, text, text, text, uuid, uuid, boolean, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_upsert_campaign_v1(
  uuid, uuid, uuid, integer, text, text, text, text, uuid, uuid, boolean, text
) to service_role;

-- 8. crm_create_manual_lead_v1
create or replace function public.crm_create_manual_lead_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_full_name text,
  p_phone text,
  p_source_channel text default 'MANUAL',
  p_campaign_id uuid default null,
  p_desired_project_id text default null,
  p_desired_industrial_park_id uuid default null,
  p_desired_province_id uuid default null,
  p_area_text text default null,
  p_demand_note text default null,
  p_birth_year integer default null,
  p_gender text default null,
  p_assign_to_self boolean default true,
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
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'CREATE_MANUAL_LEAD';
  v_channel text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_source_channel, 'MANUAL')));
  v_phone text := public.crm__internal_normalize_phone(p_phone);
  v_name text := pg_catalog.regexp_replace(pg_catalog.btrim(coalesce(p_full_name, '')), '\s+', ' ', 'g');
  v_project_id text := nullif(pg_catalog.btrim(p_desired_project_id), '');
  v_area text := nullif(pg_catalog.btrim(p_area_text), '');
  v_note text := nullif(pg_catalog.btrim(p_demand_note), '');
  v_gender text := nullif(pg_catalog.btrim(p_gender), '');
  v_hash text;
  v_replayed jsonb;
  v_ingested jsonb;
begin
  perform public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');

  if v_channel not in ('MANUAL', 'ZALO_OA', 'FACEBOOK', 'OTHER') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_phone is null or pg_catalog.char_length(v_name) not between 1 and 160 or coalesce(p_full_name, '') ~ '[\x00-\x1F\x7F]' then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_birth_year is not null and p_birth_year not between 1940 and 2020 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_area is not null and pg_catalog.char_length(v_area) > 200 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_note is not null and pg_catalog.char_length(v_note) > 1000 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_gender is not null and pg_catalog.char_length(v_gender) > 32 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_campaign_id is not null and not exists (select 1 from public.crm_campaigns cm where cm.campaign_id = p_campaign_id) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_project_id is not null and not exists (select 1 from public.direct_entry_projects p where p.project_id = v_project_id) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_desired_industrial_park_id is not null and not exists (select 1 from public.industrial_parks ip where ip.industrial_park_id = p_desired_industrial_park_id) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_desired_province_id is not null and not exists (select 1 from public.administrative_provinces pr where pr.province_id = p_desired_province_id) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'full_name', v_name,
      'phone', v_phone,
      'source_channel', v_channel,
      'campaign_id', p_campaign_id,
      'desired_project_id', v_project_id,
      'desired_industrial_park_id', p_desired_industrial_park_id,
      'desired_province_id', p_desired_province_id,
      'area_text', nullif(pg_catalog.btrim(p_area_text), ''),
      'demand_note', nullif(pg_catalog.btrim(p_demand_note), ''),
      'birth_year', p_birth_year,
      'gender', nullif(pg_catalog.btrim(p_gender), ''),
      'assign_to_self', coalesce(p_assign_to_self, true),
      'is_shared_phone', coalesce(p_is_shared_phone, false)
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  v_ingested := public.crm__internal_ingest_lead(
    p_source_channel => v_channel,
    p_idempotency_source_key => 'manual:' || p_app_user_id::text || ':' || pg_catalog.btrim(p_idempotency_key),
    p_full_name => v_name,
    p_phone => v_phone,
    p_campaign_id => p_campaign_id,
    p_desired_project_id => v_project_id,
    p_desired_industrial_park_id => p_desired_industrial_park_id,
    p_desired_province_id => p_desired_province_id,
    p_area_text => p_area_text,
    p_demand_note => p_demand_note,
    p_birth_year => p_birth_year,
    p_gender => p_gender,
    p_created_by_app_user_id => p_app_user_id,
    p_assign_to_app_user_id => case when coalesce(p_assign_to_self, true) then p_app_user_id else null end,
    p_is_shared_phone => coalesce(p_is_shared_phone, false)
  );

  return public.crm__internal_idem_save(v_scope, v_op, p_idempotency_key, v_hash, v_ingested);
end;
$function$;

revoke all on function public.crm_create_manual_lead_v1(
  uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, text, integer, text, boolean, boolean, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_create_manual_lead_v1(
  uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, text, integer, text, boolean, boolean, text
) to service_role;

-- 9. crm_ingest_external_lead_v1 (LOCKED SIGNATURE WITH crm-ts-api)
create or replace function public.crm_ingest_external_lead_v1(
  p_idempotency_key text,
  p_source_channel text,
  p_full_name text,
  p_phone text,
  p_campaign_code text default null,
  p_desired_project_id text default null,
  p_desired_industrial_park_id uuid default null,
  p_desired_province_id uuid default null,
  p_area_text text default null,
  p_demand_note text default null,
  p_birth_year integer default null,
  p_gender text default null,
  p_external_ref text default null,
  p_raw_context jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_scope text := 'external_ingest';
  v_op text := 'INGEST_EXTERNAL_LEAD';
  v_idem text := pg_catalog.btrim(coalesce(p_idempotency_key, ''));
  v_channel text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_source_channel, '')));
  v_name text := pg_catalog.regexp_replace(pg_catalog.btrim(coalesce(p_full_name, '')), '\s+', ' ', 'g');
  v_phone text := public.crm__internal_normalize_phone(p_phone);
  v_campaign_code text := nullif(pg_catalog.btrim(p_campaign_code), '');
  v_project_id text := nullif(pg_catalog.btrim(p_desired_project_id), '');
  v_area text := nullif(pg_catalog.btrim(p_area_text), '');
  v_note text := nullif(pg_catalog.btrim(p_demand_note), '');
  v_gender text := nullif(pg_catalog.btrim(p_gender), '');
  v_ext_ref text := nullif(pg_catalog.btrim(p_external_ref), '');
  v_raw jsonb := coalesce(p_raw_context, '{}'::jsonb);
  v_campaign_id uuid := null;
  v_hash text;
  v_replayed jsonb;
  v_ingested jsonb;
begin
  if pg_catalog.char_length(v_idem) not between 16 and 128 or v_idem !~ '^[A-Za-z0-9._:-]+$' then
    raise exception 'IDEMPOTENCY_KEY_INVALID' using errcode = 'PT400';
  end if;
  if v_channel not in ('ZALO_OA', 'FACEBOOK', 'OTHER') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_full_name is null or p_full_name ~ '[\x00-\x1F\x7F]' or pg_catalog.char_length(v_name) not between 1 and 160 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_phone is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_campaign_code is not null and pg_catalog.char_length(v_campaign_code) > 64 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_area is not null and pg_catalog.char_length(v_area) > 200 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_note is not null and pg_catalog.char_length(v_note) > 1000 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_birth_year is not null and p_birth_year not between 1940 and 2020 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_gender is not null and pg_catalog.char_length(v_gender) > 32 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_ext_ref is not null and pg_catalog.char_length(v_ext_ref) > 160 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if pg_catalog.jsonb_typeof(v_raw) <> 'object' then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if v_project_id is not null and not exists (select 1 from public.direct_entry_projects p where p.project_id = v_project_id) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_desired_industrial_park_id is not null and not exists (select 1 from public.industrial_parks ip where ip.industrial_park_id = p_desired_industrial_park_id) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_desired_province_id is not null and not exists (select 1 from public.administrative_provinces pr where pr.province_id = p_desired_province_id) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'source_channel', v_channel,
      'full_name', v_name,
      'phone', v_phone,
      'campaign_code', v_campaign_code,
      'desired_project_id', v_project_id,
      'desired_industrial_park_id', p_desired_industrial_park_id,
      'desired_province_id', p_desired_province_id,
      'area_text', v_area,
      'demand_note', v_note,
      'birth_year', p_birth_year,
      'gender', v_gender,
      'external_ref', v_ext_ref,
      'raw_context', v_raw
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, v_idem, v_hash, true);
  if v_replayed is not null then
    return v_replayed;
  end if;

  if v_campaign_code is not null then
    select cm.campaign_id
      into v_campaign_id
      from public.crm_campaigns cm
     where cm.code = v_campaign_code;

    if v_campaign_id is null then
      v_raw := v_raw || pg_catalog.jsonb_build_object('unmatched_campaign_code', v_campaign_code);
    end if;
  end if;

  v_ingested := public.crm__internal_ingest_lead(
    p_source_channel => v_channel,
    p_idempotency_source_key => 'ext:' || v_channel || ':' || v_idem,
    p_full_name => v_name,
    p_phone => v_phone,
    p_campaign_id => v_campaign_id,
    p_desired_project_id => v_project_id,
    p_desired_industrial_park_id => p_desired_industrial_park_id,
    p_desired_province_id => p_desired_province_id,
    p_area_text => v_area,
    p_demand_note => v_note,
    p_birth_year => p_birth_year,
    p_gender => v_gender,
    p_external_ref => v_ext_ref,
    p_raw_context => v_raw
  );

  return public.crm__internal_idem_save(v_scope, v_op, v_idem, v_hash, v_ingested);
end;
$function$;

revoke all on function public.crm_ingest_external_lead_v1(
  text, text, text, text, text, text, uuid, uuid, text, text, integer, text, text, jsonb
) from public, anon, authenticated, service_role;
grant execute on function public.crm_ingest_external_lead_v1(
  text, text, text, text, text, text, uuid, uuid, text, text, integer, text, text, jsonb
) to service_role;

-- 10. crm_get_today_workspace_v1
create or replace function public.crm_get_today_workspace_v1(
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
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today_vn date := (v_now at time zone 'Asia/Ho_Chi_Minh')::date;
  v_can_manage boolean;
  v_can_self_claim boolean;
  v_counts jsonb;
  v_due_cycles jsonb := '[]'::jsonb;
  v_today_appts jsonb := '[]'::jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);
  v_can_self_claim := coalesce((v_access->>'can_self_claim_queue')::boolean, false);

  v_counts := pg_catalog.jsonb_build_object(
    'overdue_callbacks', (
      select pg_catalog.count(*)::integer
        from public.crm_care_cycles c
       where c.queue_state = 'ASSIGNED'
         and c.assigned_app_user_id = p_app_user_id
         and c.next_action_due_at is not null
         and c.next_action_due_at < v_now
    ),
    'due_today_callbacks', (
      select pg_catalog.count(*)::integer
        from public.crm_care_cycles c
       where c.queue_state = 'ASSIGNED'
         and c.assigned_app_user_id = p_app_user_id
         and c.next_action_due_at is not null
         and (c.next_action_due_at at time zone 'Asia/Ho_Chi_Minh')::date = v_today_vn
    ),
    'new_inbound_touches', (
      select pg_catalog.count(*)::integer
        from public.crm_care_cycles c
       where c.queue_state = 'ASSIGNED'
         and c.assigned_app_user_id = p_app_user_id
         and c.has_new_inbound_touch = true
    ),
    'today_interviews', (
      select pg_catalog.count(*)::integer
        from public.crm_appointments a
        join public.crm_care_cycles c on c.care_cycle_id = a.care_cycle_id
       where c.queue_state = 'ASSIGNED'
         and c.assigned_app_user_id = p_app_user_id
         and a.appointment_kind = 'INTERVIEW'
         and a.status = 'SCHEDULED'
         and a.scheduled_date_vn = v_today_vn
    ),
    'today_joinings', (
      select pg_catalog.count(*)::integer
        from public.crm_appointments a
        join public.crm_care_cycles c on c.care_cycle_id = a.care_cycle_id
       where c.queue_state = 'ASSIGNED'
         and c.assigned_app_user_id = p_app_user_id
         and a.appointment_kind = 'JOINING'
         and a.status = 'SCHEDULED'
         and a.scheduled_date_vn = v_today_vn
    ),
    'my_assigned_open', (
      select pg_catalog.count(*)::integer
        from public.crm_care_cycles c
       where c.queue_state = 'ASSIGNED'
         and c.assigned_app_user_id = p_app_user_id
    ),
    'queued_available', case
      when v_can_manage or v_can_self_claim then (
        select pg_catalog.count(*)::integer
          from public.crm_care_cycles c
         where c.queue_state = 'QUEUED'
      )
      else 0
    end,
    'pending_reconcile', case
      when v_can_manage then (
        select pg_catalog.count(*)::integer
          from public.crm_conversions cv
         where cv.status = 'PENDING_RECONCILE'
      )
      else 0
    end
  );

  select coalesce(
    pg_catalog.jsonb_agg(sub.item order by sub.has_inbound desc, sub.due_sort asc nulls last, sub.created_at desc),
    '[]'::jsonb
  )
    into v_due_cycles
    from (
      select
        c.has_new_inbound_touch as has_inbound,
        c.next_action_due_at as due_sort,
        c.created_at,
        pg_catalog.jsonb_build_object(
          'care_cycle_id', c.care_cycle_id,
          'contact_id', c.contact_id,
          'full_name', ct.full_name,
          'primary_phone', (
            select cp.phone_normalized
              from public.crm_contact_phones cp
             where cp.contact_id = ct.contact_id and cp.active = true
             order by cp.is_primary desc, cp.created_at asc
             limit 1
          ),
          'stage', c.stage,
          'last_outcome_code', c.last_outcome_code,
          'next_action_due_at', public.crm__internal_iso_utc(c.next_action_due_at),
          'has_new_inbound_touch', c.has_new_inbound_touch,
          'reapplied_after_dnc', c.reapplied_after_dnc,
          'target_project_id', c.target_project_id,
          'target_project_name', prj.display_name,
          'version', c.version
        ) as item
      from public.crm_care_cycles c
      join public.crm_contacts ct on ct.contact_id = c.contact_id
      left join public.direct_entry_projects prj on prj.project_id = c.target_project_id
     where c.queue_state = 'ASSIGNED'
       and c.assigned_app_user_id = p_app_user_id
       and (
         c.has_new_inbound_touch = true
         or c.next_action_due_at is null
         or (c.next_action_due_at at time zone 'Asia/Ho_Chi_Minh')::date <= v_today_vn
       )
     order by c.has_new_inbound_touch desc, c.next_action_due_at asc nulls last, c.created_at desc
     limit 50
    ) sub;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'appointment_id', a.appointment_id,
        'care_cycle_id', a.care_cycle_id,
        'contact_id', a.contact_id,
        'full_name', ct.full_name,
        'appointment_kind', a.appointment_kind,
        'status', a.status,
        'scheduled_at', public.crm__internal_iso_utc(a.scheduled_at),
        'scheduled_date_vn', a.scheduled_date_vn,
        'target_project_id', a.target_project_id,
        'target_project_name', prj.display_name,
        'handoff_phone_normalized', a.handoff_phone_normalized,
        'note', a.note,
        'version', a.version
      )
      order by a.scheduled_at asc, a.appointment_id asc
    ),
    '[]'::jsonb
  )
    into v_today_appts
    from public.crm_appointments a
    join public.crm_care_cycles c on c.care_cycle_id = a.care_cycle_id
    join public.crm_contacts ct on ct.contact_id = a.contact_id
    left join public.direct_entry_projects prj on prj.project_id = a.target_project_id
   where c.queue_state = 'ASSIGNED'
     and c.assigned_app_user_id = p_app_user_id
     and a.status = 'SCHEDULED'
     and a.scheduled_date_vn = v_today_vn;

  return pg_catalog.jsonb_build_object(
    'today_vn', v_today_vn,
    'counts', v_counts,
    'due_cycles', v_due_cycles,
    'today_appointments', v_today_appts
  );
end;
$function$;

revoke all on function public.crm_get_today_workspace_v1(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_get_today_workspace_v1(uuid, uuid)
  to service_role;

-- 11. crm_list_care_cycles_v1 (CRM_BOD_VIEWER-only blocked with PT403)
create or replace function public.crm_list_care_cycles_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_queue_state text default null,
  p_stage text default null,
  p_source_channel text default null,
  p_assigned_app_user_id uuid default null,
  p_target_project_id text default null,
  p_target_industrial_park_id uuid default null,
  p_campaign_id uuid default null,
  p_search text default null,
  p_only_overdue boolean default false,
  p_only_new_inbound boolean default false,
  p_only_reapplied_dnc boolean default false,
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
  v_queue_state text := nullif(pg_catalog.upper(pg_catalog.btrim(p_queue_state)), '');
  v_stage text := nullif(pg_catalog.upper(pg_catalog.btrim(p_stage)), '');
  v_source_channel text := nullif(pg_catalog.upper(pg_catalog.btrim(p_source_channel)), '');
  v_project_id text := nullif(pg_catalog.btrim(p_target_project_id), '');
  v_search_folded text := nullif(public.crm__internal_fold_vietnamese(p_search), '');
  v_search_digits text := nullif(pg_catalog.regexp_replace(coalesce(p_search, ''), '[^0-9]+', '', 'g'), '');
  v_page integer := coalesce(p_page, 1);
  v_page_size integer := coalesce(p_page_size, 20);
  v_offset bigint;
  v_total_count integer := 0;
  v_total_pages integer := 0;
  v_items jsonb := '[]'::jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);
  v_can_self_claim := coalesce((v_access->>'can_self_claim_queue')::boolean, false);

  if v_queue_state is not null and v_queue_state not in ('QUEUED', 'ASSIGNED', 'CLOSED') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_stage is not null and v_stage not in ('NEW', 'CONTACTING', 'INTERVIEW_SCHEDULED', 'WAITING_INTAKE', 'CONVERTED', 'CLOSED_NO_CONVERT') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_source_channel is not null and v_source_channel not in ('MANUAL', 'WEB_PORTAL', 'ZALO_OA', 'FACEBOOK', 'OFFBOARDING', 'OTHER') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_page < 1 or v_page_size not between 1 and 100 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  v_offset := (v_page::bigint - 1) * v_page_size::bigint;

  with filtered as (
    select
      c.care_cycle_id,
      c.contact_id,
      c.queue_state,
      c.stage,
      c.assigned_app_user_id,
      c.assigned_person_id,
      c.assigned_at,
      c.first_attempt_at,
      c.last_attempt_at,
      c.last_meaningful_touch_at,
      c.last_outcome_code,
      c.next_action_due_at,
      c.latest_source_channel,
      c.latest_source_at,
      c.target_project_id,
      c.target_industrial_park_id,
      c.target_brief_id,
      c.has_new_inbound_touch,
      c.reapplied_after_dnc,
      c.close_reason_code,
      c.closed_at,
      c.version,
      c.created_at,
      ct.full_name,
      ct.do_not_contact,
      ct.worker_id
    from public.crm_care_cycles c
    join public.crm_contacts ct
      on ct.contact_id = c.contact_id
    where (
            v_can_manage
            or c.assigned_app_user_id = p_app_user_id
            or (c.queue_state = 'QUEUED' and v_can_self_claim)
          )
      and (v_queue_state is null or c.queue_state = v_queue_state)
      and (v_stage is null or c.stage = v_stage)
      and (v_source_channel is null or c.latest_source_channel = v_source_channel)
      and (p_assigned_app_user_id is null or c.assigned_app_user_id = p_assigned_app_user_id)
      and (v_project_id is null or c.target_project_id = v_project_id)
      and (p_target_industrial_park_id is null or c.target_industrial_park_id = p_target_industrial_park_id)
      and (
        p_campaign_id is null
        or exists (
          select 1 from public.crm_lead_sources ls
           where ls.care_cycle_id = c.care_cycle_id
             and ls.campaign_id = p_campaign_id
        )
      )
      and (
        not coalesce(p_only_overdue, false)
        or (c.queue_state = 'ASSIGNED' and c.next_action_due_at is not null and c.next_action_due_at < v_now)
      )
      and (not coalesce(p_only_new_inbound, false) or c.has_new_inbound_touch = true)
      and (not coalesce(p_only_reapplied_dnc, false) or c.reapplied_after_dnc = true)
      and (
        v_search_folded is null
        or ct.full_name_folded like '%' || v_search_folded || '%'
        or (
          v_search_digits is not null
          and pg_catalog.char_length(v_search_digits) >= 3
          and exists (
            select 1
              from public.crm_contact_phones cp
             where cp.contact_id = ct.contact_id
               and cp.active = true
               and cp.phone_normalized like '%' || v_search_digits || '%'
          )
        )
      )
  )
  select
    (select pg_catalog.count(*)::integer from filtered),
    coalesce((
      select pg_catalog.jsonb_agg(sub.item order by sub.ord)
        from (
          select
            row_number() over (
              order by f.has_new_inbound_touch desc,
                       f.reapplied_after_dnc desc,
                       f.next_action_due_at asc nulls last,
                       f.latest_source_at desc nulls last,
                       f.created_at desc,
                       f.care_cycle_id desc
            ) as ord,
            pg_catalog.jsonb_build_object(
              'care_cycle_id', f.care_cycle_id,
              'contact_id', f.contact_id,
              'full_name', f.full_name,
              'primary_phone', (
                select cp.phone_normalized
                  from public.crm_contact_phones cp
                 where cp.contact_id = f.contact_id and cp.active = true
                 order by cp.is_primary desc, cp.created_at asc
                 limit 1
              ),
              'do_not_contact', f.do_not_contact,
              'worker_id', f.worker_id,
              'queue_state', f.queue_state,
              'stage', f.stage,
              'assigned_app_user_id', f.assigned_app_user_id,
              'assigned_display_name', au.display_name,
              'assigned_person_id', f.assigned_person_id,
              'assigned_at', public.crm__internal_iso_utc(f.assigned_at),
              'first_attempt_at', public.crm__internal_iso_utc(f.first_attempt_at),
              'last_attempt_at', public.crm__internal_iso_utc(f.last_attempt_at),
              'last_meaningful_touch_at', public.crm__internal_iso_utc(f.last_meaningful_touch_at),
              'last_outcome_code', f.last_outcome_code,
              'next_action_due_at', public.crm__internal_iso_utc(f.next_action_due_at),
              'latest_source_channel', f.latest_source_channel,
              'latest_source_at', public.crm__internal_iso_utc(f.latest_source_at),
              'target_project_id', f.target_project_id,
              'target_project_name', prj.display_name,
              'target_industrial_park_id', f.target_industrial_park_id,
              'target_industrial_park_name', ip.display_name,
              'target_brief_id', f.target_brief_id,
              'has_new_inbound_touch', f.has_new_inbound_touch,
              'reapplied_after_dnc', f.reapplied_after_dnc,
              'close_reason_code', f.close_reason_code,
              'closed_at', public.crm__internal_iso_utc(f.closed_at),
              'version', f.version,
              'created_at', public.crm__internal_iso_utc(f.created_at)
            ) as item
          from filtered f
          left join public.direct_entry_app_users au on au.app_user_id = f.assigned_app_user_id
          left join public.direct_entry_projects prj on prj.project_id = f.target_project_id
          left join public.industrial_parks ip on ip.industrial_park_id = f.target_industrial_park_id
          order by f.has_new_inbound_touch desc,
                   f.reapplied_after_dnc desc,
                   f.next_action_due_at asc nulls last,
                   f.latest_source_at desc nulls last,
                   f.created_at desc,
                   f.care_cycle_id desc
          limit v_page_size
          offset v_offset
        ) sub
    ), '[]'::jsonb)
  into v_total_count, v_items;

  v_total_pages := case
    when v_total_count = 0 then 0
    else ((v_total_count + v_page_size - 1) / v_page_size)::integer
  end;

  return pg_catalog.jsonb_build_object(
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

revoke all on function public.crm_list_care_cycles_v1(
  uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer
) from public, anon, authenticated, service_role;
grant execute on function public.crm_list_care_cycles_v1(
  uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer
) to service_role;

-- 12. crm_get_care_cycle_detail_v1 (CRM_BOD_VIEWER-only blocked with PT403)
create or replace function public.crm_get_care_cycle_detail_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_care_cycle_id uuid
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
  v_cycle public.crm_care_cycles%rowtype;
  v_contact public.crm_contacts%rowtype;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);
  v_can_self_claim := coalesce((v_access->>'can_self_claim_queue')::boolean, false);

  if p_care_cycle_id is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  select c.*
    into v_cycle
    from public.crm_care_cycles c
   where c.care_cycle_id = p_care_cycle_id;

  if not found then
    raise exception 'CARE_CYCLE_NOT_FOUND' using errcode = 'P0002';
  end if;

  if not v_can_manage
     and v_cycle.assigned_app_user_id is distinct from p_app_user_id
     and not (v_cycle.queue_state = 'QUEUED' and v_can_self_claim) then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  select ct.*
    into v_contact
    from public.crm_contacts ct
   where ct.contact_id = v_cycle.contact_id;

  return pg_catalog.jsonb_build_object(
    'cycle', pg_catalog.jsonb_build_object(
      'care_cycle_id', v_cycle.care_cycle_id,
      'contact_id', v_cycle.contact_id,
      'queue_state', v_cycle.queue_state,
      'stage', v_cycle.stage,
      'assigned_app_user_id', v_cycle.assigned_app_user_id,
      'assigned_display_name', (
        select u.display_name from public.direct_entry_app_users u where u.app_user_id = v_cycle.assigned_app_user_id
      ),
      'assigned_person_id', v_cycle.assigned_person_id,
      'assigned_at', public.crm__internal_iso_utc(v_cycle.assigned_at),
      'first_attempt_at', public.crm__internal_iso_utc(v_cycle.first_attempt_at),
      'last_attempt_at', public.crm__internal_iso_utc(v_cycle.last_attempt_at),
      'last_meaningful_touch_at', public.crm__internal_iso_utc(v_cycle.last_meaningful_touch_at),
      'last_outcome_code', v_cycle.last_outcome_code,
      'next_action_due_at', public.crm__internal_iso_utc(v_cycle.next_action_due_at),
      'latest_source_channel', v_cycle.latest_source_channel,
      'latest_source_at', public.crm__internal_iso_utc(v_cycle.latest_source_at),
      'target_project_id', v_cycle.target_project_id,
      'target_project_name', (
        select prj.display_name from public.direct_entry_projects prj where prj.project_id = v_cycle.target_project_id
      ),
      'target_industrial_park_id', v_cycle.target_industrial_park_id,
      'target_industrial_park_name', (
        select ip.display_name from public.industrial_parks ip where ip.industrial_park_id = v_cycle.target_industrial_park_id
      ),
      'target_brief_id', v_cycle.target_brief_id,
      'has_new_inbound_touch', v_cycle.has_new_inbound_touch,
      'reapplied_after_dnc', v_cycle.reapplied_after_dnc,
      'close_reason_code', v_cycle.close_reason_code,
      'close_note', v_cycle.close_note,
      'closed_at', public.crm__internal_iso_utc(v_cycle.closed_at),
      'version', v_cycle.version,
      'created_at', public.crm__internal_iso_utc(v_cycle.created_at),
      'updated_at', public.crm__internal_iso_utc(v_cycle.updated_at)
    ),
    'protection_expires_at', public.crm__internal_iso_utc(
      public.crm__internal_cycle_protection_expires_at(v_cycle.care_cycle_id)
    ),
    'contact', pg_catalog.jsonb_build_object(
      'contact_id', v_contact.contact_id,
      'full_name', v_contact.full_name,
      'birth_year', v_contact.birth_year,
      'gender', v_contact.gender,
      'desired_province_id', v_contact.desired_province_id,
      'desired_industrial_park_id', v_contact.desired_industrial_park_id,
      'desired_project_id', v_contact.desired_project_id,
      'area_text', v_contact.area_text,
      'demand_note', v_contact.demand_note,
      'do_not_contact', v_contact.do_not_contact,
      'dnc_reason', v_contact.dnc_reason,
      'dnc_marked_at', public.crm__internal_iso_utc(v_contact.dnc_marked_at),
      'worker_id', v_contact.worker_id,
      'worker_code', (select wp.worker_code from public.worker_profiles wp where wp.worker_id = v_contact.worker_id),
      'version', v_contact.version
    ),
    'phones', coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'contact_phone_id', cp.contact_phone_id,
          'phone_normalized', cp.phone_normalized,
          'is_primary', cp.is_primary,
          'is_shared_phone', cp.is_shared_phone,
          'active', cp.active
        )
        order by cp.is_primary desc, cp.created_at asc
      )
        from public.crm_contact_phones cp
       where cp.contact_id = v_contact.contact_id
         and cp.active = true
    ), '[]'::jsonb),
    'lead_sources', coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'lead_source_id', ls.lead_source_id,
          'source_channel', ls.source_channel,
          'campaign_id', ls.campaign_id,
          'campaign_code', cm.code,
          'campaign_name', cm.name,
          'brief_id', ls.brief_id,
          'application_id', ls.application_id,
          'offboarding_entry_id', ls.offboarding_entry_id,
          'external_ref', ls.external_ref,
          'raw_context', ls.raw_context,
          'captured_at', public.crm__internal_iso_utc(ls.captured_at)
        )
        order by ls.captured_at desc, ls.lead_source_id desc
      )
        from public.crm_lead_sources ls
        left join public.crm_campaigns cm on cm.campaign_id = ls.campaign_id
       where ls.care_cycle_id = v_cycle.care_cycle_id
    ), '[]'::jsonb),
    'attempts', coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'attempt_id', atp.attempt_id,
          'actor_app_user_id', atp.actor_app_user_id,
          'actor_display_name', atp.actor_display_name,
          'channel', atp.channel,
          'direction', atp.direction,
          'outcome_code', atp.outcome_code,
          'is_meaningful_two_way', atp.is_meaningful_two_way,
          'summary_note', atp.summary_note,
          'next_action_due_at', public.crm__internal_iso_utc(atp.next_action_due_at),
          'created_at', public.crm__internal_iso_utc(atp.created_at)
        )
        order by atp.created_at desc, atp.attempt_id desc
      )
        from public.crm_contact_attempts atp
       where atp.care_cycle_id = v_cycle.care_cycle_id
    ), '[]'::jsonb),
    'appointments', coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'appointment_id', a.appointment_id,
          'appointment_kind', a.appointment_kind,
          'status', a.status,
          'scheduled_at', public.crm__internal_iso_utc(a.scheduled_at),
          'scheduled_date_vn', a.scheduled_date_vn,
          'target_project_id', a.target_project_id,
          'target_industrial_park_id', a.target_industrial_park_id,
          'handoff_phone_normalized', a.handoff_phone_normalized,
          'note', a.note,
          'version', a.version
        )
        order by a.scheduled_at desc, a.appointment_id desc
      )
        from public.crm_appointments a
       where a.care_cycle_id = v_cycle.care_cycle_id
    ), '[]'::jsonb),
    'conversions', coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'conversion_id', cv.conversion_id,
          'marketing_owner_app_user_id', cv.marketing_owner_app_user_id,
          'marketing_owner_person_id', cv.marketing_owner_person_id,
          'match_tier', cv.match_tier,
          'status', cv.status,
          'protection_expires_at', public.crm__internal_iso_utc(cv.protection_expires_at),
          'worker_id', cv.worker_id,
          'entry_id', cv.entry_id,
          'candidate_entry_id', cv.candidate_entry_id,
          'target_project_id', cv.target_project_id,
          'match_confidence_note', cv.match_confidence_note,
          'reconcile_reason', cv.reconcile_reason,
          'reconciled_at', public.crm__internal_iso_utc(cv.reconciled_at),
          'confirmed_at', public.crm__internal_iso_utc(cv.confirmed_at),
          'version', cv.version
        )
        order by cv.created_at desc, cv.conversion_id desc
      )
        from public.crm_conversions cv
       where cv.care_cycle_id = v_cycle.care_cycle_id
    ), '[]'::jsonb)
  );
end;
$function$;

revoke all on function public.crm_get_care_cycle_detail_v1(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_get_care_cycle_detail_v1(uuid, uuid, uuid)
  to service_role;

-- =============================================================================
-- SECTION 7: Public CRM RPCs #13 - #21 (service_role EXECUTE ONLY)
-- =============================================================================

-- 13. crm_assign_or_claim_cycles_v1 (atomic FOR UPDATE SKIP LOCKED)
create or replace function public.crm_assign_or_claim_cycles_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_action text,
  p_care_cycle_ids uuid[] default null,
  p_target_app_user_id uuid default null,
  p_claim_count integer default 1,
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
  v_op text := 'ASSIGN_OR_CLAIM_CYCLES';
  v_action text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_action, '')));
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_claim_count integer := coalesce(p_claim_count, 1);
  v_req_ids uuid[] := coalesce(
    array(select distinct x from unnest(coalesce(p_care_cycle_ids, array[]::uuid[])) as x where x is not null order by 1 asc),
    array[]::uuid[]
  );
  v_target_user_id uuid;
  v_target_person_id uuid;
  v_policy public.crm_policy_settings%rowtype;
  v_affected uuid[] := array[]::uuid[];
  v_skipped uuid[] := array[]::uuid[];
  v_cycle_id uuid;
  v_hash text;
  v_replayed jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);
  v_can_self_claim := coalesce((v_access->>'can_self_claim_queue')::boolean, false);

  if v_action not in ('CLAIM', 'ASSIGN', 'REASSIGN', 'RECLAIM_EXPIRED') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if v_action = 'CLAIM' then
    if not v_can_self_claim then
      raise exception 'CRM_SELF_CLAIM_DISABLED' using errcode = 'PT403';
    end if;
    if coalesce(pg_catalog.array_length(v_req_ids, 1), 0) = 0 and v_claim_count not between 1 and 20 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
    if coalesce(pg_catalog.array_length(v_req_ids, 1), 0) > 50 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
    v_target_user_id := p_app_user_id;
  elsif v_action in ('ASSIGN', 'REASSIGN') then
    if not v_can_manage then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
    if p_target_app_user_id is null or coalesce(pg_catalog.array_length(v_req_ids, 1), 0) not between 1 and 100 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
    if not exists (
      select 1 from public.direct_entry_app_users u
       where u.app_user_id = p_target_app_user_id and u.enabled = true
    ) or public.direct_entry_authz__internal_is_external_account(p_target_app_user_id) then
      raise exception 'CRM_TARGET_USER_INVALID' using errcode = 'PT400';
    end if;
    v_target_user_id := p_target_app_user_id;
  else
    -- RECLAIM_EXPIRED
    if not v_can_manage then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'action', v_action,
      'care_cycle_ids', pg_catalog.to_jsonb(v_req_ids),
      'target_app_user_id', v_target_user_id,
      'claim_count', v_claim_count,
      'reason', nullif(pg_catalog.btrim(p_reason), '')
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  if v_target_user_id is not null then
    v_target_person_id := public.crm__internal_resolve_active_person_id(v_target_user_id);
  end if;

  if v_action = 'CLAIM' then
    if coalesce(pg_catalog.array_length(v_req_ids, 1), 0) > 0 then
      for v_cycle_id in
        select c.care_cycle_id
          from public.crm_care_cycles c
         where c.care_cycle_id = any(v_req_ids)
           and c.queue_state = 'QUEUED'
         order by c.care_cycle_id asc
         for update skip locked
      loop
        update public.crm_care_cycles c
           set queue_state = 'ASSIGNED',
               assigned_app_user_id = v_target_user_id,
               assigned_person_id = v_target_person_id,
               assigned_at = v_now,
               version = c.version + 1
         where c.care_cycle_id = v_cycle_id;
        v_affected := array_append(v_affected, v_cycle_id);
      end loop;

      v_skipped := coalesce(
        array(select x from unnest(v_req_ids) as x where not (x = any(v_affected)) order by 1 asc),
        array[]::uuid[]
      );
    else
      for v_cycle_id in
        select c.care_cycle_id
          from public.crm_care_cycles c
         where c.queue_state = 'QUEUED'
         order by c.reapplied_after_dnc desc,
                  c.latest_source_at asc nulls last,
                  c.created_at asc,
                  c.care_cycle_id asc
         limit v_claim_count
         for update skip locked
      loop
        update public.crm_care_cycles c
           set queue_state = 'ASSIGNED',
               assigned_app_user_id = v_target_user_id,
               assigned_person_id = v_target_person_id,
               assigned_at = v_now,
               version = c.version + 1
         where c.care_cycle_id = v_cycle_id;
        v_affected := array_append(v_affected, v_cycle_id);
      end loop;
    end if;

  elsif v_action = 'ASSIGN' then
    for v_cycle_id in
      select c.care_cycle_id
        from public.crm_care_cycles c
       where c.care_cycle_id = any(v_req_ids)
         and c.queue_state = 'QUEUED'
       order by c.care_cycle_id asc
       for update
    loop
      update public.crm_care_cycles c
         set queue_state = 'ASSIGNED',
             assigned_app_user_id = v_target_user_id,
             assigned_person_id = v_target_person_id,
             assigned_at = v_now,
             version = c.version + 1
       where c.care_cycle_id = v_cycle_id;
      v_affected := array_append(v_affected, v_cycle_id);
    end loop;

    v_skipped := coalesce(
      array(select x from unnest(v_req_ids) as x where not (x = any(v_affected)) order by 1 asc),
      array[]::uuid[]
    );

  elsif v_action = 'REASSIGN' then
    for v_cycle_id in
      select c.care_cycle_id
        from public.crm_care_cycles c
       where c.care_cycle_id = any(v_req_ids)
         and c.queue_state in ('QUEUED', 'ASSIGNED')
       order by c.care_cycle_id asc
       for update
    loop
      update public.crm_care_cycles c
         set queue_state = 'ASSIGNED',
             assigned_app_user_id = v_target_user_id,
             assigned_person_id = v_target_person_id,
             assigned_at = v_now,
             version = c.version + 1
       where c.care_cycle_id = v_cycle_id;
      v_affected := array_append(v_affected, v_cycle_id);
    end loop;

    v_skipped := coalesce(
      array(select x from unnest(v_req_ids) as x where not (x = any(v_affected)) order by 1 asc),
      array[]::uuid[]
    );

  else
    -- RECLAIM_EXPIRED
    select * into v_policy from public.crm_policy_settings p where p.policy_key = 'DEFAULT';

    for v_cycle_id in
      select c.care_cycle_id
        from public.crm_care_cycles c
       where c.queue_state = 'ASSIGNED'
         and (coalesce(pg_catalog.array_length(v_req_ids, 1), 0) = 0 or c.care_cycle_id = any(v_req_ids))
         and not exists (
           select 1 from public.crm_conversions cv
            where cv.care_cycle_id = c.care_cycle_id
              and cv.status = 'CONFIRMED'
         )
         and (
           (
             c.first_attempt_at is null
             and c.assigned_at + pg_catalog.make_interval(hours => v_policy.unworked_reclaim_hours) <= v_now
           )
           or public.crm__internal_cycle_protection_expires_at(c.care_cycle_id) <= v_now
         )
       order by c.care_cycle_id asc
       for update skip locked
    loop
      update public.crm_care_cycles c
         set queue_state = 'QUEUED',
             assigned_app_user_id = null,
             assigned_person_id = null,
             assigned_at = null,
             version = c.version + 1
       where c.care_cycle_id = v_cycle_id;
      v_affected := array_append(v_affected, v_cycle_id);
    end loop;

    if coalesce(pg_catalog.array_length(v_req_ids, 1), 0) > 0 then
      v_skipped := coalesce(
        array(select x from unnest(v_req_ids) as x where not (x = any(v_affected)) order by 1 asc),
        array[]::uuid[]
      );
    end if;
  end if;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'action', v_action,
      'affected_count', coalesce(pg_catalog.array_length(v_affected, 1), 0),
      'affected_cycle_ids', pg_catalog.to_jsonb(v_affected),
      'skipped_cycle_ids', pg_catalog.to_jsonb(v_skipped)
    )
  );
end;
$function$;

revoke all on function public.crm_assign_or_claim_cycles_v1(
  uuid, uuid, text, uuid[], uuid, integer, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_assign_or_claim_cycles_v1(
  uuid, uuid, text, uuid[], uuid, integer, text, text
) to service_role;

-- 14. crm_record_contact_attempt_v1
create or replace function public.crm_record_contact_attempt_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_care_cycle_id uuid,
  p_expected_version integer,
  p_channel text,
  p_direction text default 'OUTBOUND',
  p_outcome_code text default 'OTHER',
  p_is_meaningful_two_way boolean default false,
  p_summary_note text default null,
  p_next_action_due_at timestamptz default null,
  p_new_stage text default null,
  p_close_reason_code text default null,
  p_close_note text default null,
  p_mark_do_not_contact boolean default false,
  p_dnc_reason text default null,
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
  v_op text := 'RECORD_CONTACT_ATTEMPT';
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_channel text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_channel, '')));
  v_direction text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_direction, 'OUTBOUND')));
  v_outcome text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_outcome_code, 'OTHER')));
  v_new_stage text := nullif(pg_catalog.upper(pg_catalog.btrim(p_new_stage)), '');
  v_summary text := nullif(pg_catalog.btrim(p_summary_note), '');
  v_close_code text := nullif(pg_catalog.btrim(p_close_reason_code), '');
  v_close_note text := nullif(pg_catalog.btrim(p_close_note), '');
  v_dnc_reason text := nullif(pg_catalog.btrim(p_dnc_reason), '');
  v_mark_dnc boolean := coalesce(p_mark_do_not_contact, false) or v_outcome = 'CONNECTED_DO_NOT_CONTACT';
  v_meaningful boolean := coalesce(p_is_meaningful_two_way, false);
  v_actor_name text;
  v_cycle public.crm_care_cycles%rowtype;
  v_attempt_id uuid;
  v_next_queue_state text;
  v_next_stage text;
  v_hash text;
  v_replayed jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  if p_care_cycle_id is null or p_expected_version is null or p_expected_version < 1 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_channel not in ('CALL', 'ZALO', 'SMS', 'FACEBOOK', 'IN_PERSON', 'OTHER') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_direction not in ('OUTBOUND', 'INBOUND') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_outcome not in (
    'CONNECTED_INTERESTED', 'CONNECTED_CALLBACK', 'CONNECTED_SCHEDULED_INTERVIEW',
    'CONNECTED_SCHEDULED_JOINING', 'CONNECTED_NOT_INTERESTED', 'CONNECTED_DO_NOT_CONTACT',
    'NO_ANSWER', 'BUSY', 'UNREACHABLE', 'WRONG_NUMBER', 'INBOUND_MESSAGE', 'OTHER'
  ) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_new_stage is not null and v_new_stage not in ('NEW', 'CONTACTING', 'INTERVIEW_SCHEDULED', 'WAITING_INTAKE', 'CLOSED_NO_CONVERT') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_summary is not null and pg_catalog.char_length(v_summary) > 2000 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_close_note is not null and pg_catalog.char_length(v_close_note) > 1000 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_dnc_reason is not null and pg_catalog.char_length(v_dnc_reason) > 500 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'care_cycle_id', p_care_cycle_id,
      'expected_version', p_expected_version,
      'channel', v_channel,
      'direction', v_direction,
      'outcome_code', v_outcome,
      'is_meaningful_two_way', v_meaningful,
      'summary_note', v_summary,
      'next_action_due_at', p_next_action_due_at,
      'new_stage', v_new_stage,
      'close_reason_code', v_close_code,
      'close_note', v_close_note,
      'mark_do_not_contact', v_mark_dnc,
      'dnc_reason', v_dnc_reason
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  select c.*
    into v_cycle
    from public.crm_care_cycles c
   where c.care_cycle_id = p_care_cycle_id
   for update;

  if not found then
    raise exception 'CARE_CYCLE_NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_cycle.queue_state = 'CLOSED' then
    raise exception 'CYCLE_ALREADY_CLOSED' using errcode = 'PT409';
  end if;
  if not v_can_manage and v_cycle.assigned_app_user_id is distinct from p_app_user_id then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;
  if v_cycle.version <> p_expected_version then
    raise exception 'VERSION_CONFLICT'
      using errcode = 'PT409',
            detail = pg_catalog.jsonb_build_object('current_version', v_cycle.version)::text;
  end if;

  select u.display_name into v_actor_name
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id;

  insert into public.crm_contact_attempts (
    care_cycle_id, contact_id, actor_app_user_id, actor_display_name,
    channel, direction, outcome_code, is_meaningful_two_way,
    summary_note, next_action_due_at, created_at
  ) values (
    v_cycle.care_cycle_id, v_cycle.contact_id, p_app_user_id, v_actor_name,
    v_channel, v_direction, v_outcome, v_meaningful,
    v_summary, p_next_action_due_at, v_now
  ) returning attempt_id into v_attempt_id;

  if v_mark_dnc then
    update public.crm_contacts ct
       set do_not_contact = true,
           dnc_reason = pg_catalog.left(coalesce(v_dnc_reason, v_summary, 'MARKED_DNC'), 500),
           dnc_marked_at = v_now,
           dnc_marked_by_app_user_id = p_app_user_id,
           version = ct.version + 1
     where ct.contact_id = v_cycle.contact_id;

    v_next_queue_state := 'CLOSED';
    v_next_stage := 'CLOSED_NO_CONVERT';
    v_close_code := coalesce(v_close_code, 'DO_NOT_CONTACT');
    v_close_note := pg_catalog.left(coalesce(v_close_note, v_dnc_reason, v_summary), 1000);
  elsif v_new_stage = 'CLOSED_NO_CONVERT' or v_close_code is not null then
    v_next_queue_state := 'CLOSED';
    v_next_stage := 'CLOSED_NO_CONVERT';
    v_close_code := coalesce(v_close_code, 'CLOSED_BY_AGENT');
  else
    v_next_queue_state := v_cycle.queue_state;
    v_next_stage := coalesce(
      v_new_stage,
      case when v_cycle.stage = 'NEW' then 'CONTACTING' else v_cycle.stage end
    );
  end if;

  update public.crm_care_cycles c
     set queue_state = v_next_queue_state,
         stage = v_next_stage,
         first_attempt_at = coalesce(c.first_attempt_at, v_now),
         last_attempt_at = v_now,
         last_meaningful_touch_at = case
           when v_meaningful then v_now
           else c.last_meaningful_touch_at
         end,
         last_outcome_code = v_outcome,
         has_new_inbound_touch = false,
         next_action_due_at = case
           when v_next_queue_state = 'CLOSED' then null
           else p_next_action_due_at
         end,
         close_reason_code = case
           when v_next_queue_state = 'CLOSED' then v_close_code
           else c.close_reason_code
         end,
         close_note = case
           when v_next_queue_state = 'CLOSED' then v_close_note
           else c.close_note
         end,
         closed_at = case
           when v_next_queue_state = 'CLOSED' then v_now
           else c.closed_at
         end,
         version = c.version + 1
   where c.care_cycle_id = v_cycle.care_cycle_id
   returning * into v_cycle;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'attempt_id', v_attempt_id,
      'care_cycle_id', v_cycle.care_cycle_id,
      'queue_state', v_cycle.queue_state,
      'stage', v_cycle.stage,
      'version', v_cycle.version,
      'do_not_contact', v_mark_dnc
    )
  );
end;
$function$;

revoke all on function public.crm_record_contact_attempt_v1(
  uuid, uuid, uuid, integer, text, text, text, boolean, text, timestamptz, text, text, text, boolean, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_record_contact_attempt_v1(
  uuid, uuid, uuid, integer, text, text, text, boolean, text, timestamptz, text, text, text, boolean, text, text
) to service_role;

-- 15. crm_upsert_appointment_v1 (JOINING opens Tier 2 conversion + retroactive match)
create or replace function public.crm_upsert_appointment_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_care_cycle_id uuid,
  p_appointment_id uuid default null,
  p_expected_version integer default null,
  p_appointment_kind text default 'CALLBACK',
  p_status text default 'SCHEDULED',
  p_scheduled_at timestamptz default null,
  p_target_project_id text default null,
  p_target_industrial_park_id uuid default null,
  p_handoff_phone text default null,
  p_note text default null,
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
  v_op text := 'UPSERT_APPOINTMENT';
  v_kind text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_appointment_kind, 'CALLBACK')));
  v_status text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_status, 'SCHEDULED')));
  v_project_id text := nullif(pg_catalog.btrim(p_target_project_id), '');
  v_handoff_phone text;
  v_note text := nullif(pg_catalog.btrim(p_note), '');
  v_scheduled_date_vn date;
  v_cycle public.crm_care_cycles%rowtype;
  v_existing_appt public.crm_appointments%rowtype;
  v_saved_appt public.crm_appointments%rowtype;
  v_policy public.crm_policy_settings%rowtype;
  v_protection_expires timestamptz;
  v_conv public.crm_conversions%rowtype;
  v_retro_entry_id uuid;
  v_hash text;
  v_replayed jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  if p_care_cycle_id is null or p_scheduled_at is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_kind not in ('CALLBACK', 'INTERVIEW', 'JOINING') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_status not in ('SCHEDULED', 'COMPLETED', 'NO_SHOW', 'CANCELLED') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_handoff_phone is not null and pg_catalog.btrim(p_handoff_phone) <> '' then
    v_handoff_phone := public.crm__internal_normalize_phone(p_handoff_phone);
    if v_handoff_phone is null then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
  end if;
  if v_note is not null and pg_catalog.char_length(v_note) > 1000 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_project_id is not null and not exists (select 1 from public.direct_entry_projects p where p.project_id = v_project_id) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_target_industrial_park_id is not null and not exists (select 1 from public.industrial_parks ip where ip.industrial_park_id = p_target_industrial_park_id) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_scheduled_date_vn := (p_scheduled_at at time zone 'Asia/Ho_Chi_Minh')::date;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'care_cycle_id', p_care_cycle_id,
      'appointment_id', p_appointment_id,
      'expected_version', p_expected_version,
      'appointment_kind', v_kind,
      'status', v_status,
      'scheduled_at', p_scheduled_at,
      'target_project_id', v_project_id,
      'target_industrial_park_id', p_target_industrial_park_id,
      'handoff_phone', v_handoff_phone,
      'note', v_note
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  select c.*
    into v_cycle
    from public.crm_care_cycles c
   where c.care_cycle_id = p_care_cycle_id
   for update;

  if not found then
    raise exception 'CARE_CYCLE_NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_cycle.queue_state <> 'ASSIGNED' then
    raise exception 'CYCLE_MUST_BE_ASSIGNED' using errcode = 'PT409';
  end if;
  if not v_can_manage and v_cycle.assigned_app_user_id <> p_app_user_id then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  -- Default handoff_phone for JOINING from contact primary phone when omitted
  if v_kind = 'JOINING' and v_handoff_phone is null then
    select cp.phone_normalized
      into v_handoff_phone
      from public.crm_contact_phones cp
     where cp.contact_id = v_cycle.contact_id
       and cp.active = true
     order by cp.is_primary desc, cp.created_at asc
     limit 1;
  end if;

  if p_appointment_id is null then
    insert into public.crm_appointments (
      care_cycle_id, contact_id, appointment_kind, status,
      scheduled_at, scheduled_date_vn,
      target_project_id, target_industrial_park_id,
      handoff_phone_normalized, note, created_by_app_user_id
    ) values (
      v_cycle.care_cycle_id, v_cycle.contact_id, v_kind, v_status,
      p_scheduled_at, v_scheduled_date_vn,
      coalesce(v_project_id, v_cycle.target_project_id),
      coalesce(p_target_industrial_park_id, v_cycle.target_industrial_park_id),
      v_handoff_phone, v_note, p_app_user_id
    ) returning * into v_saved_appt;
  else
    if p_expected_version is null or p_expected_version < 1 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;

    select a.*
      into v_existing_appt
      from public.crm_appointments a
     where a.appointment_id = p_appointment_id
       and a.care_cycle_id = p_care_cycle_id
     for update;

    if not found then
      raise exception 'APPOINTMENT_NOT_FOUND' using errcode = 'P0002';
    end if;
    if v_existing_appt.version <> p_expected_version then
      raise exception 'VERSION_CONFLICT'
        using errcode = 'PT409',
              detail = pg_catalog.jsonb_build_object('current_version', v_existing_appt.version)::text;
    end if;

    update public.crm_appointments a
       set appointment_kind = v_kind,
           status = v_status,
           scheduled_at = p_scheduled_at,
           scheduled_date_vn = v_scheduled_date_vn,
           target_project_id = coalesce(v_project_id, a.target_project_id),
           target_industrial_park_id = coalesce(p_target_industrial_park_id, a.target_industrial_park_id),
           handoff_phone_normalized = coalesce(v_handoff_phone, a.handoff_phone_normalized),
           note = v_note,
           version = a.version + 1
     where a.appointment_id = p_appointment_id
     returning * into v_saved_appt;
  end if;

  update public.crm_care_cycles c
     set stage = case
           when v_kind = 'JOINING' and v_status in ('SCHEDULED', 'COMPLETED') then 'WAITING_INTAKE'
           when v_kind = 'INTERVIEW' and v_status = 'SCHEDULED' and c.stage in ('NEW', 'CONTACTING') then 'INTERVIEW_SCHEDULED'
           else c.stage
         end,
         target_project_id = coalesce(v_project_id, c.target_project_id),
         target_industrial_park_id = coalesce(p_target_industrial_park_id, c.target_industrial_park_id),
         next_action_due_at = case
           when v_status = 'SCHEDULED' then p_scheduled_at
           else c.next_action_due_at
         end,
         version = c.version + 1
   where c.care_cycle_id = v_cycle.care_cycle_id
   returning * into v_cycle;

  if v_kind = 'JOINING' and v_status in ('SCHEDULED', 'COMPLETED') then
    select * into v_policy from public.crm_policy_settings p where p.policy_key = 'DEFAULT';
    v_protection_expires := public.crm__internal_cycle_protection_expires_at(v_cycle.care_cycle_id);

    select cv.*
      into v_conv
      from public.crm_conversions cv
     where cv.care_cycle_id = v_cycle.care_cycle_id
       and cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE', 'CONFIRMED')
     for update;

    if not found then
      insert into public.crm_conversions (
        care_cycle_id, contact_id,
        marketing_owner_app_user_id, marketing_owner_person_id,
        match_tier, status, protection_expires_at,
        worker_id, target_project_id, match_confidence_note
      ) values (
        v_cycle.care_cycle_id, v_cycle.contact_id,
        v_cycle.assigned_app_user_id, v_cycle.assigned_person_id,
        'TIER2_HANDOFF_PHONE', 'WAITING_ENTRY', v_protection_expires,
        (select ct.worker_id from public.crm_contacts ct where ct.contact_id = v_cycle.contact_id),
        coalesce(v_saved_appt.target_project_id, v_cycle.target_project_id),
        'Opened via JOINING appointment'
      ) returning * into v_conv;
    elsif v_conv.status <> 'CONFIRMED' then
      update public.crm_conversions cv
         set protection_expires_at = greatest(cv.protection_expires_at, v_protection_expires),
             target_project_id = coalesce(v_saved_appt.target_project_id, cv.target_project_id),
             version = cv.version + 1
       where cv.conversion_id = v_conv.conversion_id
       returning * into v_conv;
    end if;

    -- Retroactive match within +/- handoff_auto_match_days against active submitted entries
    if v_conv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE') then
      for v_retro_entry_id in
        select e.entry_id
          from public.direct_entries e
          join public.direct_entry_submissions s
            on s.submission_id = e.submission_id
           and s.state = 'SUBMITTED'
          left join public.worker_profiles wp
            on wp.worker_id = e.worker_id
         where e.voided_at is null
           and e.deleted_at is null
           and pg_catalog.abs(e.first_work_date - v_scheduled_date_vn) <= v_policy.handoff_auto_match_days
           and not exists (
             select 1 from public.crm_conversions cx
              where cx.entry_id = e.entry_id
                and cx.status = 'CONFIRMED'
           )
           and (
             (v_conv.worker_id is not null and e.worker_id = v_conv.worker_id)
             or (
               v_handoff_phone is not null
               and coalesce(
                 public.crm__internal_normalize_phone(wp.phone),
                 case
                   when e.worker_details->'phone'->>'state' = 'provided'
                     then public.crm__internal_normalize_phone(e.worker_details->'phone'->>'value')
                   else null
                 end
               ) = v_handoff_phone
             )
             or (
               coalesce(v_saved_appt.target_project_id, v_cycle.target_project_id) = e.project_id
               and public.crm__internal_fold_vietnamese(
                     coalesce(wp.display_name, e.worker_details->>'display_name')
                   ) = (select ct.full_name_folded from public.crm_contacts ct where ct.contact_id = v_cycle.contact_id)
             )
           )
         order by (e.intake_confirmation_status = 'CONFIRMED') desc,
                  pg_catalog.abs(e.first_work_date - v_scheduled_date_vn) asc,
                  e.created_at desc
         limit 5
      loop
        perform public.crm__internal_sync_entry_conversion(v_retro_entry_id);
        select cv.* into v_conv
          from public.crm_conversions cv
         where cv.conversion_id = v_conv.conversion_id;
        exit when v_conv.status = 'CONFIRMED';
      end loop;
    end if;

    select c.* into v_cycle from public.crm_care_cycles c where c.care_cycle_id = v_cycle.care_cycle_id;
  end if;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'appointment_id', v_saved_appt.appointment_id,
      'care_cycle_id', v_cycle.care_cycle_id,
      'conversion_id', v_conv.conversion_id,
      'conversion_status', v_conv.status,
      'cycle_stage', v_cycle.stage,
      'cycle_queue_state', v_cycle.queue_state,
      'version', v_saved_appt.version
    )
  );
end;
$function$;

revoke all on function public.crm_upsert_appointment_v1(
  uuid, uuid, uuid, uuid, integer, text, text, timestamptz, text, uuid, text, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_upsert_appointment_v1(
  uuid, uuid, uuid, uuid, integer, text, text, timestamptz, text, uuid, text, text, text
) to service_role;

-- 16. crm_link_tier1_worker_conversion_v1
create or replace function public.crm_link_tier1_worker_conversion_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_care_cycle_id uuid,
  p_worker_id uuid,
  p_target_project_id text default null,
  p_note text default null,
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
  v_op text := 'LINK_TIER1_WORKER';
  v_project_id text := nullif(pg_catalog.btrim(p_target_project_id), '');
  v_note text := nullif(pg_catalog.btrim(p_note), '');
  v_root_worker_id uuid;
  v_cycle public.crm_care_cycles%rowtype;
  v_contact public.crm_contacts%rowtype;
  v_conv public.crm_conversions%rowtype;
  v_protection_expires timestamptz;
  v_retro_entry_id uuid;
  v_hash text;
  v_replayed jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  if p_care_cycle_id is null or p_worker_id is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_note is not null and pg_catalog.char_length(v_note) > 1000 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_project_id is not null and not exists (select 1 from public.direct_entry_projects p where p.project_id = v_project_id) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_root_worker_id := public.crm__internal_resolve_root_worker_id(p_worker_id);
  if v_root_worker_id is null then
    raise exception 'WORKER_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'care_cycle_id', p_care_cycle_id,
      'worker_id', v_root_worker_id,
      'target_project_id', v_project_id,
      'note', v_note
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(public.crm__internal_lock_key('worker:' || v_root_worker_id::text));

  select c.*
    into v_cycle
    from public.crm_care_cycles c
   where c.care_cycle_id = p_care_cycle_id
   for update;

  if not found then
    raise exception 'CARE_CYCLE_NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_cycle.queue_state <> 'ASSIGNED' then
    raise exception 'CYCLE_MUST_BE_ASSIGNED' using errcode = 'PT409';
  end if;
  if not v_can_manage and v_cycle.assigned_app_user_id <> p_app_user_id then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  select ct.*
    into v_contact
    from public.crm_contacts ct
   where ct.contact_id = v_cycle.contact_id
   for update;

  if v_contact.worker_id is not null and v_contact.worker_id <> v_root_worker_id then
    raise exception 'CONTACT_ALREADY_LINKED_TO_OTHER_WORKER' using errcode = 'PT409';
  end if;
  if exists (
    select 1 from public.crm_contacts o
     where o.worker_id = v_root_worker_id
       and o.contact_id <> v_contact.contact_id
  ) then
    raise exception 'WORKER_ALREADY_LINKED_TO_OTHER_CONTACT' using errcode = 'PT409';
  end if;

  if v_contact.worker_id is null then
    update public.crm_contacts ct
       set worker_id = v_root_worker_id,
           version = ct.version + 1
     where ct.contact_id = v_contact.contact_id;
  end if;

  update public.crm_care_cycles c
     set stage = 'WAITING_INTAKE',
         target_project_id = coalesce(v_project_id, c.target_project_id),
         version = c.version + 1
   where c.care_cycle_id = v_cycle.care_cycle_id
   returning * into v_cycle;

  v_protection_expires := public.crm__internal_cycle_protection_expires_at(v_cycle.care_cycle_id);

  select cv.*
    into v_conv
    from public.crm_conversions cv
   where cv.care_cycle_id = v_cycle.care_cycle_id
     and cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE', 'CONFIRMED')
   for update;

  if not found then
    insert into public.crm_conversions (
      care_cycle_id, contact_id,
      marketing_owner_app_user_id, marketing_owner_person_id,
      match_tier, status, protection_expires_at,
      worker_id, target_project_id, match_confidence_note
    ) values (
      v_cycle.care_cycle_id, v_cycle.contact_id,
      v_cycle.assigned_app_user_id, v_cycle.assigned_person_id,
      'TIER1_WORKER_ID', 'WAITING_ENTRY', v_protection_expires,
      v_root_worker_id, coalesce(v_project_id, v_cycle.target_project_id),
      coalesce(v_note, 'Linked directly via Tier 1 worker_id')
    ) returning * into v_conv;
  elsif v_conv.status <> 'CONFIRMED' then
    update public.crm_conversions cv
       set match_tier = 'TIER1_WORKER_ID',
           status = 'WAITING_ENTRY',
           worker_id = v_root_worker_id,
           protection_expires_at = greatest(cv.protection_expires_at, v_protection_expires),
           target_project_id = coalesce(v_project_id, cv.target_project_id),
           match_confidence_note = coalesce(v_note, cv.match_confidence_note),
           version = cv.version + 1
     where cv.conversion_id = v_conv.conversion_id
     returning * into v_conv;
  end if;

  -- Immediate retroactive match against active submitted entries for this worker
  if v_conv.status <> 'CONFIRMED' then
    for v_retro_entry_id in
      select e.entry_id
        from public.direct_entries e
        join public.direct_entry_submissions s
          on s.submission_id = e.submission_id
         and s.state = 'SUBMITTED'
       where e.voided_at is null
         and e.deleted_at is null
         and e.worker_id is not null
         and public.crm__internal_resolve_root_worker_id(e.worker_id) = v_root_worker_id
         and coalesce(e.intake_confirmed_at, s.submitted_at, e.created_at) <= v_conv.protection_expires_at
         and not exists (
           select 1 from public.crm_conversions cx
            where cx.entry_id = e.entry_id
              and cx.status = 'CONFIRMED'
         )
       order by (e.intake_confirmation_status = 'CONFIRMED') desc,
                e.first_work_date desc,
                e.created_at desc
       limit 5
    loop
      perform public.crm__internal_sync_entry_conversion(v_retro_entry_id);
      select cv.* into v_conv from public.crm_conversions cv where cv.conversion_id = v_conv.conversion_id;
      exit when v_conv.status = 'CONFIRMED';
    end loop;
  end if;

  select c.* into v_cycle from public.crm_care_cycles c where c.care_cycle_id = v_cycle.care_cycle_id;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'conversion_id', v_conv.conversion_id,
      'care_cycle_id', v_cycle.care_cycle_id,
      'contact_id', v_cycle.contact_id,
      'worker_id', v_root_worker_id,
      'conversion_status', v_conv.status,
      'entry_id', v_conv.entry_id,
      'candidate_entry_id', v_conv.candidate_entry_id,
      'cycle_queue_state', v_cycle.queue_state,
      'cycle_stage', v_cycle.stage
    )
  );
end;
$function$;

revoke all on function public.crm_link_tier1_worker_conversion_v1(
  uuid, uuid, uuid, uuid, text, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_link_tier1_worker_conversion_v1(
  uuid, uuid, uuid, uuid, text, text, text
) to service_role;

-- 17. crm_list_reconcile_queue_v1 (CRM_MANAGER / CRM_ADMIN / Full Admin only)
create or replace function public.crm_list_reconcile_queue_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_status text default 'PENDING_RECONCILE',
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
  v_status text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_status, 'PENDING_RECONCILE')));
  v_page integer := coalesce(p_page, 1);
  v_page_size integer := coalesce(p_page_size, 20);
  v_offset bigint;
  v_total_count integer := 0;
  v_total_pages integer := 0;
  v_items jsonb := '[]'::jsonb;
begin
  perform public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'MANAGE');

  if v_status not in ('PENDING_RECONCILE', 'CONFIRMED', 'REJECTED', 'ALL') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_page < 1 or v_page_size not between 1 and 100 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  v_offset := (v_page::bigint - 1) * v_page_size::bigint;

  select pg_catalog.count(*)::integer
    into v_total_count
    from public.crm_conversions cv
   where (v_status = 'ALL' or cv.status = v_status);

  v_total_pages := case
    when v_total_count = 0 then 0
    else ((v_total_count + v_page_size - 1) / v_page_size)::integer
  end;

  select coalesce(
    pg_catalog.jsonb_agg(sub.item order by sub.ord),
    '[]'::jsonb
  )
    into v_items
    from (
      select
        row_number() over (order by cv.created_at desc, cv.conversion_id desc) as ord,
        pg_catalog.jsonb_build_object(
          'conversion_id', cv.conversion_id,
          'care_cycle_id', cv.care_cycle_id,
          'contact_id', cv.contact_id,
          'contact_full_name', ct.full_name,
          'contact_primary_phone', (
            select cp.phone_normalized
              from public.crm_contact_phones cp
             where cp.contact_id = ct.contact_id and cp.active = true
             order by cp.is_primary desc, cp.created_at asc
             limit 1
          ),
          'marketing_owner_app_user_id', cv.marketing_owner_app_user_id,
          'marketing_owner_display_name', own.display_name,
          'match_tier', cv.match_tier,
          'status', cv.status,
          'protection_expires_at', public.crm__internal_iso_utc(cv.protection_expires_at),
          'worker_id', cv.worker_id,
          'entry_id', cv.entry_id,
          'candidate_entry_id', cv.candidate_entry_id,
          'candidate_employee_code', ce.employee_code,
          'candidate_worker_name', ce.worker_details->>'display_name',
          'candidate_project_id', ce.project_id,
          'candidate_project_name', cprj.display_name,
          'candidate_first_work_date', ce.first_work_date,
          'candidate_intake_status', ce.intake_confirmation_status,
          'target_project_id', cv.target_project_id,
          'match_confidence_note', cv.match_confidence_note,
          'reconciled_by_app_user_id', cv.reconciled_by_app_user_id,
          'reconcile_reason', cv.reconcile_reason,
          'reconciled_at', public.crm__internal_iso_utc(cv.reconciled_at),
          'confirmed_at', public.crm__internal_iso_utc(cv.confirmed_at),
          'version', cv.version,
          'created_at', public.crm__internal_iso_utc(cv.created_at)
        ) as item
      from public.crm_conversions cv
      join public.crm_contacts ct on ct.contact_id = cv.contact_id
      join public.direct_entry_app_users own on own.app_user_id = cv.marketing_owner_app_user_id
      left join public.direct_entries ce on ce.entry_id = coalesce(cv.entry_id, cv.candidate_entry_id)
      left join public.direct_entry_projects cprj on cprj.project_id = ce.project_id
     where (v_status = 'ALL' or cv.status = v_status)
     order by cv.created_at desc, cv.conversion_id desc
     limit v_page_size
     offset v_offset
    ) sub;

  return pg_catalog.jsonb_build_object(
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

revoke all on function public.crm_list_reconcile_queue_v1(uuid, uuid, text, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_list_reconcile_queue_v1(uuid, uuid, text, integer, integer)
  to service_role;

-- 18. crm_resolve_reconcile_conversion_v1
create or replace function public.crm_resolve_reconcile_conversion_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_conversion_id uuid,
  p_expected_version integer,
  p_decision text,
  p_reason text,
  p_entry_id uuid default null,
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
  v_op text := 'RESOLVE_RECONCILE';
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_decision text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_decision, '')));
  v_reason text := nullif(pg_catalog.btrim(p_reason), '');
  v_conv public.crm_conversions%rowtype;
  v_lock_cycle_id uuid;
  v_target_entry_id uuid;
  v_entry record;
  v_root_worker_id uuid;
  v_confirm_ts timestamptz;
  v_hash text;
  v_replayed jsonb;
begin
  perform public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'MANAGE');

  if p_conversion_id is null or p_expected_version is null or p_expected_version < 1 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_decision not in ('APPROVE', 'REJECT') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_reason is null or pg_catalog.char_length(v_reason) not between 3 and 1000 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'conversion_id', p_conversion_id,
      'expected_version', p_expected_version,
      'decision', v_decision,
      'reason', v_reason,
      'entry_id', p_entry_id
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  -- Universal lock order: (1) crm_care_cycles -> (2) crm_conversions -> (3) conv_entry:<entry_id>
  select cv.care_cycle_id
    into v_lock_cycle_id
    from public.crm_conversions cv
   where cv.conversion_id = p_conversion_id;

  if not found then
    raise exception 'CONVERSION_NOT_FOUND' using errcode = 'P0002';
  end if;

  perform 1
    from public.crm_care_cycles c
   where c.care_cycle_id = v_lock_cycle_id
   for update;

  select cv.*
    into v_conv
    from public.crm_conversions cv
   where cv.conversion_id = p_conversion_id
   for update;

  if not found then
    raise exception 'CONVERSION_NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_conv.status <> 'PENDING_RECONCILE' then
    raise exception 'CONVERSION_NOT_PENDING_RECONCILE' using errcode = 'PT409';
  end if;
  if v_conv.version <> p_expected_version then
    raise exception 'VERSION_CONFLICT'
      using errcode = 'PT409',
            detail = pg_catalog.jsonb_build_object('current_version', v_conv.version)::text;
  end if;

  if v_decision = 'REJECT' then
    update public.crm_conversions cv
       set status = 'REJECTED',
           reconciled_by_app_user_id = p_app_user_id,
           reconcile_reason = v_reason,
           reconciled_at = v_now,
           version = cv.version + 1
     where cv.conversion_id = p_conversion_id
     returning * into v_conv;
  else
    v_target_entry_id := coalesce(p_entry_id, v_conv.candidate_entry_id);
    if v_target_entry_id is null then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;

    perform pg_catalog.pg_advisory_xact_lock(public.crm__internal_lock_key('conv_entry:' || v_target_entry_id::text));

    select e.entry_id, e.worker_id, e.intake_confirmation_status, e.intake_confirmed_at,
           e.voided_at, e.deleted_at, s.state as submission_state
      into v_entry
      from public.direct_entries e
      join public.direct_entry_submissions s on s.submission_id = e.submission_id
     where e.entry_id = v_target_entry_id;

    if not found then
      raise exception 'ENTRY_NOT_FOUND' using errcode = 'P0002';
    end if;
    if v_entry.submission_state <> 'SUBMITTED' or v_entry.voided_at is not null or v_entry.deleted_at is not null then
      raise exception 'ENTRY_NOT_ELIGIBLE' using errcode = 'PT409';
    end if;
    if exists (
      select 1 from public.crm_conversions cx
       where cx.entry_id = v_target_entry_id
         and cx.status = 'CONFIRMED'
         and cx.conversion_id <> p_conversion_id
    ) then
      raise exception 'ENTRY_ALREADY_CONFIRMED' using errcode = 'PT409';
    end if;

    v_root_worker_id := public.crm__internal_resolve_root_worker_id(v_entry.worker_id);
    if v_root_worker_id is not null then
      update public.crm_contacts ct
         set worker_id = v_root_worker_id,
             version = ct.version + 1
       where ct.contact_id = v_conv.contact_id
         and ct.worker_id is null
         and not exists (select 1 from public.crm_contacts o where o.worker_id = v_root_worker_id);
    end if;

    if v_entry.intake_confirmation_status = 'CONFIRMED' then
      v_confirm_ts := coalesce(v_entry.intake_confirmed_at, v_now);
      update public.crm_conversions cv
         set match_tier = 'TIER3_MANAGER_RECONCILED',
             status = 'CONFIRMED',
             worker_id = coalesce(v_root_worker_id, cv.worker_id),
             entry_id = v_target_entry_id,
             candidate_entry_id = null,
             reconciled_by_app_user_id = p_app_user_id,
             reconcile_reason = v_reason,
             reconciled_at = v_now,
             confirmed_at = v_confirm_ts,
             version = cv.version + 1
       where cv.conversion_id = p_conversion_id
       returning * into v_conv;

      update public.crm_care_cycles c
         set queue_state = 'CLOSED',
             stage = 'CONVERTED',
             closed_at = coalesce(c.closed_at, v_confirm_ts),
             close_reason_code = coalesce(c.close_reason_code, 'CONVERTED_TIER3_RECONCILED'),
             version = c.version + 1
       where c.care_cycle_id = v_conv.care_cycle_id
         and c.queue_state <> 'CLOSED';
    else
      update public.crm_conversions cv
         set match_tier = 'TIER3_MANAGER_RECONCILED',
             status = 'WAITING_ENTRY',
             worker_id = coalesce(v_root_worker_id, cv.worker_id),
             candidate_entry_id = v_target_entry_id,
             reconciled_by_app_user_id = p_app_user_id,
             reconcile_reason = v_reason,
             reconciled_at = v_now,
             version = cv.version + 1
       where cv.conversion_id = p_conversion_id
       returning * into v_conv;
    end if;
  end if;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'conversion_id', v_conv.conversion_id,
      'status', v_conv.status,
      'entry_id', v_conv.entry_id,
      'candidate_entry_id', v_conv.candidate_entry_id,
      'care_cycle_id', v_conv.care_cycle_id,
      'version', v_conv.version
    )
  );
end;
$function$;

revoke all on function public.crm_resolve_reconcile_conversion_v1(
  uuid, uuid, uuid, integer, text, text, uuid, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_resolve_reconcile_conversion_v1(
  uuid, uuid, uuid, integer, text, text, uuid, text
) to service_role;

-- 19. crm_list_offboarding_candidates_v1 (dynamic offboarding re-care pool, 0 CCCD out)
create or replace function public.crm_list_offboarding_candidates_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_min_off_days integer default null,
  p_recare_cooldown_days integer default null,
  p_excluded_keywords text[] default null,
  p_project_id text default null,
  p_industrial_park_id uuid default null,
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
  v_policy public.crm_policy_settings%rowtype;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_auth_date date := public.direct_entry_authorization_date();
  v_min_off_days integer;
  v_recare_days integer;
  v_keywords text[];
  v_keywords_folded text[];
  v_project_id text := nullif(pg_catalog.btrim(p_project_id), '');
  v_search_folded text := nullif(public.crm__internal_fold_vietnamese(p_search), '');
  v_search_digits text := nullif(pg_catalog.regexp_replace(coalesce(p_search, ''), '[^0-9]+', '', 'g'), '');
  v_page integer := coalesce(p_page, 1);
  v_page_size integer := coalesce(p_page_size, 20);
  v_offset bigint;
  v_total_count integer := 0;
  v_total_pages integer := 0;
  v_items jsonb := '[]'::jsonb;
begin
  perform public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');

  select * into v_policy from public.crm_policy_settings p where p.policy_key = 'DEFAULT';

  v_min_off_days := coalesce(p_min_off_days, v_policy.default_offboarding_cooldown_days);
  v_recare_days := coalesce(p_recare_cooldown_days, v_policy.recare_cooldown_after_closed_cycle_days);
  if v_min_off_days not between 0 and 365 or v_recare_days not between 0 and 365 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_page < 1 or v_page_size not between 1 and 100 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_keywords := coalesce(
    array(
      select distinct nullif(pg_catalog.btrim(x), '')
        from unnest(coalesce(p_excluded_keywords, v_policy.excluded_leave_reason_keywords)) as x
       where nullif(pg_catalog.btrim(x), '') is not null
       order by 1 asc
    ),
    array[]::text[]
  );
  v_keywords_folded := coalesce(
    array(
      select distinct public.crm__internal_fold_vietnamese(k)
        from unnest(v_keywords) as k
       where nullif(public.crm__internal_fold_vietnamese(k), '') is not null
    ),
    array[]::text[]
  );
  v_offset := (v_page::bigint - 1) * v_page_size::bigint;

  with active_entries as materialized (
    select
      e.entry_id,
      e.employee_code,
      e.project_id,
      e.first_work_date,
      e.created_at,
      e.intake_confirmation_status,
      e.transfer_activation_pending,
      public.crm__internal_resolve_root_worker_id(e.worker_id) as root_worker_id,
      coalesce(wp.display_name, e.worker_details->>'display_name') as display_name,
      wp.worker_code,
      coalesce(
        public.crm__internal_normalize_phone(wp.phone),
        case
          when e.worker_details->'phone'->>'state' = 'provided'
            then public.crm__internal_normalize_phone(e.worker_details->'phone'->>'value')
          else null
        end
      ) as phone_normalized,
      coalesce(
        'w:' || public.crm__internal_resolve_root_worker_id(e.worker_id)::text,
        case
          when e.worker_details->'national_id'->>'state' = 'provided'
               and public.direct_entry_is_canonical_national_id(
                 public.direct_entry_canonical_national_id(e.worker_details->'national_id'->>'value')
               )
            then 'nid:' || public.direct_entry_canonical_national_id(e.worker_details->'national_id'->>'value')
          else 'e:' || e.entry_id::text
        end
      ) as person_key
    from public.direct_entries e
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
     and s.state = 'SUBMITTED'
    left join public.worker_profiles wp
      on wp.worker_id = public.crm__internal_resolve_root_worker_id(e.worker_id)
    where e.deleted_at is null
      and e.voided_at is null
  ),
  non_superseded_events as materialized (
    select ev.event_id, ev.entry_id, ev.status, ev.effective_date, ev.leave_reason_text, ev.version
      from public.direct_entry_employment_status_events ev
     where ev.effective_date <= v_auth_date
       and not exists (
         select 1 from public.direct_entry_employment_status_events r
          where r.supersedes_event_id = ev.event_id
       )
  ),
  latest_entry_status as (
    select distinct on (nse.entry_id)
      nse.entry_id,
      nse.status as latest_status
    from non_superseded_events nse
    order by nse.entry_id, nse.effective_date desc, nse.version desc, nse.event_id desc
  ),
  latest_entry_off as (
    select distinct on (nse.entry_id)
      nse.entry_id,
      nse.effective_date as last_off_date,
      nse.leave_reason_text
    from non_superseded_events nse
    where nse.status = 'OFF'
    order by nse.entry_id, nse.effective_date desc, nse.version desc, nse.event_id desc
  ),
  ep as (
    select
      ae.*,
      les.latest_status,
      leo.last_off_date,
      leo.leave_reason_text
    from active_entries ae
    left join latest_entry_status les on les.entry_id = ae.entry_id
    left join latest_entry_off leo on leo.entry_id = ae.entry_id
  ),
  person_pool as (
    select
      ep.person_key,
      pg_catalog.max(ep.last_off_date) as last_off_date,
      (pg_catalog.array_agg(ep.entry_id order by ep.last_off_date desc nulls last, ep.first_work_date desc, ep.entry_id desc))[1] as entry_id,
      (pg_catalog.array_agg(ep.root_worker_id order by ep.last_off_date desc nulls last, ep.first_work_date desc, ep.entry_id desc))[1] as worker_id,
      (pg_catalog.array_agg(ep.worker_code order by ep.last_off_date desc nulls last, ep.first_work_date desc, ep.entry_id desc))[1] as worker_code,
      (pg_catalog.array_agg(ep.employee_code order by ep.last_off_date desc nulls last, ep.first_work_date desc, ep.entry_id desc))[1] as employee_code,
      (pg_catalog.array_agg(ep.display_name order by ep.last_off_date desc nulls last, ep.first_work_date desc, ep.entry_id desc))[1] as full_name,
      (pg_catalog.array_agg(ep.phone_normalized order by (ep.phone_normalized is not null) desc, ep.last_off_date desc nulls last, ep.first_work_date desc))[1] as phone_normalized,
      (pg_catalog.array_agg(ep.project_id order by ep.last_off_date desc nulls last, ep.first_work_date desc, ep.entry_id desc))[1] as last_project_id,
      (pg_catalog.array_agg(ep.leave_reason_text order by ep.last_off_date desc nulls last, ep.first_work_date desc, ep.entry_id desc))[1] as leave_reason_text
    from ep
    group by ep.person_key
    having not coalesce(pg_catalog.bool_or(ep.latest_status = 'ON'), false)
       and not coalesce(pg_catalog.bool_or(ep.intake_confirmation_status = 'PENDING' or ep.transfer_activation_pending = true), false)
       and pg_catalog.max(ep.last_off_date) is not null
       and pg_catalog.max(ep.last_off_date) <= v_auth_date - v_min_off_days
  ),
  eligible as (
    select
      pp.*,
      (v_auth_date - pp.last_off_date)::integer as days_since_off,
      prj.display_name as last_project_name
    from person_pool pp
    join public.direct_entry_projects prj on prj.project_id = pp.last_project_id
    where (v_project_id is null or pp.last_project_id = v_project_id)
      and (
        p_industrial_park_id is null
        or exists (
          select 1 from public.recruitment_project_briefs b
           where b.project_id = pp.last_project_id
             and b.industrial_park_id = p_industrial_park_id
        )
      )
      -- Excluded leave-reason keywords (folded Vietnamese comparison)
      and not exists (
        select 1
          from unnest(v_keywords_folded) as kw
         where public.crm__internal_fold_vietnamese(coalesce(pp.leave_reason_text, '')) like '%' || kw || '%'
      )
      -- Exclude do_not_contact contacts (by worker_id or phone)
      and not exists (
        select 1
          from public.crm_contacts ct
          left join public.crm_contact_phones cp
            on cp.contact_id = ct.contact_id and cp.active = true and cp.is_shared_phone = false
         where ct.do_not_contact = true
           and (
             (pp.worker_id is not null and ct.worker_id = pp.worker_id)
             or (pp.phone_normalized is not null and cp.phone_normalized = pp.phone_normalized)
           )
      )
      -- Exclude contacts with an open CRM care cycle
      and not exists (
        select 1
          from public.crm_care_cycles c
          join public.crm_contacts ct on ct.contact_id = c.contact_id
          left join public.crm_contact_phones cp
            on cp.contact_id = ct.contact_id and cp.active = true and cp.is_shared_phone = false
         where c.queue_state in ('QUEUED', 'ASSIGNED')
           and (
             (pp.worker_id is not null and ct.worker_id = pp.worker_id)
             or (pp.phone_normalized is not null and cp.phone_normalized = pp.phone_normalized)
           )
      )
      -- Exclude contacts within recare cooldown after a recently closed CRM cycle
      and (
        v_recare_days = 0
        or not exists (
          select 1
            from public.crm_care_cycles c
            join public.crm_contacts ct on ct.contact_id = c.contact_id
            left join public.crm_contact_phones cp
              on cp.contact_id = ct.contact_id and cp.active = true and cp.is_shared_phone = false
           where c.queue_state = 'CLOSED'
             and c.closed_at is not null
             and c.closed_at > v_now - pg_catalog.make_interval(days => v_recare_days)
             and (
               (pp.worker_id is not null and ct.worker_id = pp.worker_id)
               or (pp.phone_normalized is not null and cp.phone_normalized = pp.phone_normalized)
             )
        )
      )
      and (
        v_search_folded is null
        or public.crm__internal_fold_vietnamese(pp.full_name) like '%' || v_search_folded || '%'
        or pg_catalog.lower(pp.employee_code) like '%' || v_search_folded || '%'
        or (pp.worker_code is not null and pg_catalog.lower(pp.worker_code) like '%' || v_search_folded || '%')
        or (
          v_search_digits is not null
          and pg_catalog.char_length(v_search_digits) >= 3
          and pp.phone_normalized like '%' || v_search_digits || '%'
        )
      )
  )
  select
    (select pg_catalog.count(*)::integer from eligible),
    coalesce((
      select pg_catalog.jsonb_agg(sub.item order by sub.ord)
        from (
          select
            row_number() over (order by el.last_off_date desc, el.entry_id desc) as ord,
            pg_catalog.jsonb_build_object(
              'entry_id', el.entry_id,
              'worker_id', el.worker_id,
              'worker_code', el.worker_code,
              'employee_code', el.employee_code,
              'full_name', el.full_name,
              'phone_normalized', el.phone_normalized,
              'last_project_id', el.last_project_id,
              'last_project_name', el.last_project_name,
              'last_off_date', el.last_off_date,
              'days_since_off', el.days_since_off,
              'leave_reason_text', el.leave_reason_text
            ) as item
          from eligible el
          order by el.last_off_date desc, el.entry_id desc
          limit v_page_size
          offset v_offset
        ) sub
    ), '[]'::jsonb)
  into v_total_count, v_items;

  v_total_pages := case
    when v_total_count = 0 then 0
    else ((v_total_count + v_page_size - 1) / v_page_size)::integer
  end;

  return pg_catalog.jsonb_build_object(
    'items', v_items,
    'pagination', pg_catalog.jsonb_build_object(
      'page', v_page,
      'page_size', v_page_size,
      'total_count', coalesce(v_total_count, 0),
      'total_pages', coalesce(v_total_pages, 0)
    ),
    'applied_policy', pg_catalog.jsonb_build_object(
      'min_off_days', v_min_off_days,
      'recare_cooldown_days', v_recare_days,
      'excluded_keywords', pg_catalog.to_jsonb(v_keywords)
    )
  );
end;
$function$;

revoke all on function public.crm_list_offboarding_candidates_v1(
  uuid, uuid, integer, integer, text[], text, uuid, text, integer, integer
) from public, anon, authenticated, service_role;
grant execute on function public.crm_list_offboarding_candidates_v1(
  uuid, uuid, integer, integer, text[], text, uuid, text, integer, integer
) to service_role;

-- 20. crm_enqueue_offboarding_candidates_v1
create or replace function public.crm_enqueue_offboarding_candidates_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_entry_ids uuid[],
  p_assign_to_self boolean default false,
  p_target_project_id text default null,
  p_target_industrial_park_id uuid default null,
  p_campaign_id uuid default null,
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
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'ENQUEUE_OFFBOARDING';
  v_auth_date date := public.direct_entry_authorization_date();
  v_entry_ids uuid[] := coalesce(
    array(select distinct x from unnest(coalesce(p_entry_ids, array[]::uuid[])) as x where x is not null order by 1 asc),
    array[]::uuid[]
  );
  v_assign_self boolean := coalesce(p_assign_to_self, false);
  v_project_id text := nullif(pg_catalog.btrim(p_target_project_id), '');
  v_entry_id uuid;
  v_rec record;
  v_has_on boolean;
  v_has_pending boolean;
  v_last_off_date date;
  v_has_dnc boolean;
  v_has_open boolean;
  v_ingested jsonb;
  v_enqueued jsonb := '[]'::jsonb;
  v_skipped jsonb := '[]'::jsonb;
  v_hash text;
  v_replayed jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');

  if v_assign_self and not coalesce((v_access->>'can_self_claim_queue')::boolean, false) then
    raise exception 'CRM_SELF_CLAIM_DISABLED' using errcode = 'PT403';
  end if;
  if coalesce(pg_catalog.array_length(v_entry_ids, 1), 0) not between 1 and 50 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_project_id is not null and not exists (select 1 from public.direct_entry_projects p where p.project_id = v_project_id) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_target_industrial_park_id is not null and not exists (select 1 from public.industrial_parks ip where ip.industrial_park_id = p_target_industrial_park_id) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_campaign_id is not null and not exists (select 1 from public.crm_campaigns cm where cm.campaign_id = p_campaign_id) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'entry_ids', pg_catalog.to_jsonb(v_entry_ids),
      'assign_to_self', v_assign_self,
      'target_project_id', v_project_id,
      'target_industrial_park_id', p_target_industrial_park_id,
      'campaign_id', p_campaign_id
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  foreach v_entry_id in array v_entry_ids loop
    select
      e.entry_id,
      e.project_id,
      public.crm__internal_resolve_root_worker_id(e.worker_id) as root_worker_id,
      coalesce(wp.display_name, e.worker_details->>'display_name') as display_name,
      coalesce(
        public.crm__internal_normalize_phone(wp.phone),
        case
          when e.worker_details->'phone'->>'state' = 'provided'
            then public.crm__internal_normalize_phone(e.worker_details->'phone'->>'value')
          else null
        end
      ) as phone_normalized,
      case
        when e.worker_details->'national_id'->>'state' = 'provided'
             and public.direct_entry_is_canonical_national_id(
               public.direct_entry_canonical_national_id(e.worker_details->'national_id'->>'value')
             )
          then public.direct_entry_canonical_national_id(e.worker_details->'national_id'->>'value')
        else null
      end as national_id_norm
    into v_rec
    from public.direct_entries e
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
     and s.state = 'SUBMITTED'
    left join public.worker_profiles wp
      on wp.worker_id = public.crm__internal_resolve_root_worker_id(e.worker_id)
    where e.entry_id = v_entry_id
      and e.voided_at is null
      and e.deleted_at is null;

    if not found then
      v_skipped := v_skipped || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('entry_id', v_entry_id, 'reason', 'NOT_FOUND')
      );
      continue;
    end if;

    -- Live check across all active submitted entries for this person
    with peer_entries as (
      select e2.entry_id, e2.intake_confirmation_status, e2.transfer_activation_pending
        from public.direct_entries e2
        join public.direct_entry_submissions s2
          on s2.submission_id = e2.submission_id
         and s2.state = 'SUBMITTED'
       where e2.voided_at is null
         and e2.deleted_at is null
         and (
           e2.entry_id = v_rec.entry_id
           or (v_rec.root_worker_id is not null and public.crm__internal_resolve_root_worker_id(e2.worker_id) = v_rec.root_worker_id)
           or (
             v_rec.national_id_norm is not null
             and e2.worker_details->'national_id'->>'state' = 'provided'
             and public.direct_entry_canonical_national_id(e2.worker_details->'national_id'->>'value') = v_rec.national_id_norm
           )
         )
    )
    select
      exists (
        select 1
          from peer_entries pe
          cross join lateral (
            select ev.status
              from public.direct_entry_employment_status_events ev
             where ev.entry_id = pe.entry_id
               and ev.effective_date <= v_auth_date
               and not exists (
                 select 1 from public.direct_entry_employment_status_events r
                  where r.supersedes_event_id = ev.event_id
               )
             order by ev.effective_date desc, ev.version desc, ev.event_id desc
             limit 1
          ) st
         where st.status = 'ON'
      ),
      exists (
        select 1 from peer_entries pe
         where pe.intake_confirmation_status = 'PENDING'
            or pe.transfer_activation_pending = true
      ),
      (
        select pg_catalog.max(ev.effective_date)
          from public.direct_entry_employment_status_events ev
         where ev.entry_id = v_rec.entry_id
           and ev.status = 'OFF'
           and ev.effective_date <= v_auth_date
           and not exists (
             select 1 from public.direct_entry_employment_status_events r
              where r.supersedes_event_id = ev.event_id
           )
      )
      into v_has_on, v_has_pending, v_last_off_date;

    if v_has_on then
      v_skipped := v_skipped || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('entry_id', v_entry_id, 'reason', 'CURRENTLY_ON')
      );
      continue;
    end if;
    if v_has_pending then
      v_skipped := v_skipped || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('entry_id', v_entry_id, 'reason', 'PENDING_INTAKE')
      );
      continue;
    end if;
    if v_last_off_date is null then
      v_skipped := v_skipped || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('entry_id', v_entry_id, 'reason', 'NOT_OFFBOARDED')
      );
      continue;
    end if;

    select
      exists (
        select 1
          from public.crm_contacts ct
          left join public.crm_contact_phones cp
            on cp.contact_id = ct.contact_id and cp.active = true and cp.is_shared_phone = false
         where ct.do_not_contact = true
           and (
             (v_rec.root_worker_id is not null and ct.worker_id = v_rec.root_worker_id)
             or (v_rec.phone_normalized is not null and cp.phone_normalized = v_rec.phone_normalized)
           )
      ),
      exists (
        select 1
          from public.crm_care_cycles c
          join public.crm_contacts ct on ct.contact_id = c.contact_id
          left join public.crm_contact_phones cp
            on cp.contact_id = ct.contact_id and cp.active = true and cp.is_shared_phone = false
         where c.queue_state in ('QUEUED', 'ASSIGNED')
           and (
             (v_rec.root_worker_id is not null and ct.worker_id = v_rec.root_worker_id)
             or (v_rec.phone_normalized is not null and cp.phone_normalized = v_rec.phone_normalized)
           )
      )
      into v_has_dnc, v_has_open;

    if v_has_dnc then
      v_skipped := v_skipped || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('entry_id', v_entry_id, 'reason', 'DO_NOT_CONTACT')
      );
      continue;
    end if;
    if v_has_open then
      v_skipped := v_skipped || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('entry_id', v_entry_id, 'reason', 'OPEN_CYCLE_EXISTS')
      );
      continue;
    end if;

    v_ingested := public.crm__internal_ingest_lead(
      p_source_channel => 'OFFBOARDING',
      p_idempotency_source_key => 'offboarding:' || v_rec.entry_id::text || ':' || pg_catalog.btrim(p_idempotency_key),
      p_full_name => v_rec.display_name,
      p_phone => v_rec.phone_normalized,
      p_campaign_id => p_campaign_id,
      p_offboarding_entry_id => v_rec.entry_id,
      p_worker_id => v_rec.root_worker_id,
      p_desired_project_id => coalesce(v_project_id, v_rec.project_id),
      p_desired_industrial_park_id => p_target_industrial_park_id,
      p_created_by_app_user_id => p_app_user_id,
      p_assign_to_app_user_id => case when v_assign_self then p_app_user_id else null end
    );

    v_enqueued := v_enqueued || pg_catalog.jsonb_build_array(
      v_ingested || pg_catalog.jsonb_build_object('entry_id', v_entry_id)
    );
  end loop;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'enqueued_count', pg_catalog.jsonb_array_length(v_enqueued),
      'skipped_count', pg_catalog.jsonb_array_length(v_skipped),
      'enqueued', v_enqueued,
      'skipped', v_skipped
    )
  );
end;
$function$;

revoke all on function public.crm_enqueue_offboarding_candidates_v1(
  uuid, uuid, uuid[], boolean, text, uuid, uuid, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_enqueue_offboarding_candidates_v1(
  uuid, uuid, uuid[], boolean, text, uuid, uuid, text
) to service_role;

-- 21. crm_get_analytics_summary_v1 (strictly 0-PII aggregates for BOD / Manager / Admin)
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
      c.last_meaningful_touch_at,
      c.latest_source_channel,
      c.target_project_id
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
        end
      )
      from scoped_cycles sc
      left join confirmed_cycles cc on cc.care_cycle_id = sc.care_cycle_id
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
          end
        )
        order by st.converted_count desc, st.assigned_cycle_count desc, st.display_name asc
      )
      from (
        select
          coalesce(cc.marketing_owner_app_user_id, sc.assigned_app_user_id) as staff_app_user_id,
          u.display_name,
          pg_catalog.count(distinct sc.care_cycle_id)::integer as assigned_cycle_count,
          pg_catalog.count(distinct sc.care_cycle_id) filter (where sc.last_meaningful_touch_at is not null)::integer as meaningful_touched_count,
          pg_catalog.count(distinct cc.care_cycle_id)::integer as converted_count
        from scoped_cycles sc
        left join confirmed_cycles cc on cc.care_cycle_id = sc.care_cycle_id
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
    ), '[]'::jsonb)
  into v_funnel, v_by_channel, v_by_campaign, v_by_staff, v_by_project;

  return pg_catalog.jsonb_build_object(
    'date_from', v_date_from,
    'date_to', v_date_to,
    'funnel', v_funnel,
    'by_source_channel', v_by_channel,
    'by_campaign', v_by_campaign,
    'by_mkt_staff', v_by_staff,
    'by_project', v_by_project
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
-- SECTION 8: Web Quick-Apply -> CRM QUEUED Routing & Silence Publisher Bell
-- =============================================================================

-- Backfill existing recruitment_job_applications: mark read_at & idempotently ingest into CRM
update public.recruitment_job_applications a
   set read_at = coalesce(a.read_at, a.submitted_at)
 where a.read_at is null;

do $backfill_web_applies$
declare
  v_app record;
begin
  for v_app in
    select
      a.application_id,
      a.brief_id,
      a.applicant_name,
      a.applicant_phone,
      a.submitted_at,
      b.project_id,
      b.industrial_park_id,
      ip.province_id
    from public.recruitment_job_applications a
    join public.recruitment_project_briefs b
      on b.brief_id = a.brief_id
    join public.industrial_parks ip
      on ip.industrial_park_id = b.industrial_park_id
    order by a.submitted_at asc, a.application_id asc
  loop
    perform public.crm__internal_ingest_lead(
      p_source_channel => 'WEB_PORTAL',
      p_idempotency_source_key => 'web_apply:' || v_app.application_id::text,
      p_full_name => v_app.applicant_name,
      p_phone => v_app.applicant_phone,
      p_brief_id => v_app.brief_id,
      p_application_id => v_app.application_id,
      p_desired_project_id => v_app.project_id,
      p_desired_industrial_park_id => v_app.industrial_park_id,
      p_desired_province_id => v_app.province_id,
      p_captured_at => v_app.submitted_at
    );
  end loop;
end
$backfill_web_applies$;

-- Update recruitment_post_public_portal_apply_v1 (exact signature, ACL, return shape preserved)
create or replace function public.recruitment_post_public_portal_apply_v1(
  p_slug_or_code text,
  p_applicant_name text,
  p_applicant_phone text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_idem text;
  v_name text;
  v_phone text;
  v_slug text;
  v_brief_id uuid;
  v_fingerprint text;
  v_existing record;
  v_brief record;
  v_inserted record;
begin
  if p_idempotency_key is null then
    raise exception 'APPLICATION_IDEMPOTENCY_INVALID' using errcode = '22023';
  end if;
  v_idem := pg_catalog.btrim(p_idempotency_key);
  if pg_catalog.char_length(v_idem) not between 16 and 128
     or v_idem !~ '^[A-Za-z0-9._:-]+$' then
    raise exception 'APPLICATION_IDEMPOTENCY_INVALID' using errcode = '22023';
  end if;

  if p_applicant_name is null or p_applicant_name ~ '[\x00-\x1F\x7F]' then
    raise exception 'APPLICATION_INPUT_INVALID' using errcode = '22023';
  end if;
  v_name := pg_catalog.regexp_replace(pg_catalog.btrim(p_applicant_name), ' {2,}', ' ', 'g');
  if pg_catalog.char_length(v_name) not between 2 and 120 then
    raise exception 'APPLICATION_INPUT_INVALID' using errcode = '22023';
  end if;

  if p_applicant_phone is null or p_applicant_phone ~ '[\x00-\x1F\x7F]' then
    raise exception 'APPLICATION_INPUT_INVALID' using errcode = '22023';
  end if;
  v_phone := pg_catalog.regexp_replace(pg_catalog.btrim(p_applicant_phone), '[\s.-]+', '', 'g');
  if v_phone ~ '^\+84' then
    v_phone := '0' || pg_catalog.substr(v_phone, 4);
  elsif v_phone ~ '^84[0-9]{8,10}$' then
    v_phone := '0' || pg_catalog.substr(v_phone, 3);
  end if;
  if v_phone !~ '^0[0-9]{9,10}$' then
    raise exception 'APPLICATION_INPUT_INVALID' using errcode = '22023';
  end if;

  v_slug := pg_catalog.lower(pg_catalog.btrim(coalesce(p_slug_or_code, '')));
  if v_slug = '' then
    raise exception 'APPLICATION_JOB_UNAVAILABLE' using errcode = 'P0002';
  end if;

  select sa.brief_id
    into v_brief_id
    from public.recruitment_project_brief_slug_aliases sa
   where sa.alias_slug = v_slug;

  if v_brief_id is null
     and v_slug ~ '^(bi-)?[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' then
    v_brief_id := pg_catalog.regexp_replace(v_slug, '^bi-', '')::uuid;
  end if;

  if v_brief_id is null then
    raise exception 'APPLICATION_JOB_UNAVAILABLE' using errcode = 'P0002';
  end if;

  v_fingerprint := pg_catalog.encode(
    pg_catalog.sha256(
      pg_catalog.convert_to(
        v_brief_id::text || '|' || pg_catalog.lower(v_name) || '|' || v_phone,
        'UTF8'
      )
    ),
    'hex'
  );

  select a.application_id, a.request_fingerprint, a.submitted_at
    into v_existing
    from public.recruitment_job_applications a
   where a.idempotency_key = v_idem;

  if found then
    if v_existing.request_fingerprint <> v_fingerprint then
      raise exception 'APPLICATION_IDEMPOTENCY_CONFLICT' using errcode = 'PT409';
    end if;
    return pg_catalog.jsonb_build_object(
      'status', 'ACCEPTED',
      'application_id', v_existing.application_id,
      'submitted_at', pg_catalog.to_char(v_existing.submitted_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'idempotent_replay', true
    );
  end if;

  select b.status, b.created_by_app_user_id, b.project_id, b.industrial_park_id, ip.province_id
    into v_brief
    from public.recruitment_project_briefs b
    join public.industrial_parks ip
      on ip.industrial_park_id = b.industrial_park_id
   where b.brief_id = v_brief_id
     for share of b;

  if not found or v_brief.status <> 'PUBLISHED' then
    raise exception 'APPLICATION_JOB_UNAVAILABLE' using errcode = 'P0002';
  end if;

  -- Mark read_at = now() immediately so publisher personal bell is silenced; route lead into CRM QUEUED pool
  insert into public.recruitment_job_applications (
    brief_id,
    recipient_app_user_id,
    applicant_name,
    applicant_phone,
    idempotency_key,
    request_fingerprint,
    read_at
  )
  values (
    v_brief_id,
    v_brief.created_by_app_user_id,
    v_name,
    v_phone,
    v_idem,
    v_fingerprint,
    now()
  )
  on conflict (idempotency_key) do nothing
  returning application_id, submitted_at
  into v_inserted;

  if found then
    perform public.crm__internal_ingest_lead(
      p_source_channel => 'WEB_PORTAL',
      p_idempotency_source_key => 'web_apply:' || v_inserted.application_id::text,
      p_full_name => v_name,
      p_phone => v_phone,
      p_brief_id => v_brief_id,
      p_application_id => v_inserted.application_id,
      p_desired_project_id => v_brief.project_id,
      p_desired_industrial_park_id => v_brief.industrial_park_id,
      p_desired_province_id => v_brief.province_id,
      p_captured_at => v_inserted.submitted_at
    );

    return pg_catalog.jsonb_build_object(
      'status', 'ACCEPTED',
      'application_id', v_inserted.application_id,
      'submitted_at', pg_catalog.to_char(v_inserted.submitted_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'idempotent_replay', false
    );
  end if;

  select a.application_id, a.request_fingerprint, a.submitted_at
    into strict v_existing
    from public.recruitment_job_applications a
   where a.idempotency_key = v_idem;

  if v_existing.request_fingerprint <> v_fingerprint then
    raise exception 'APPLICATION_IDEMPOTENCY_CONFLICT' using errcode = 'PT409';
  end if;

  return pg_catalog.jsonb_build_object(
    'status', 'ACCEPTED',
    'application_id', v_existing.application_id,
    'submitted_at', pg_catalog.to_char(v_existing.submitted_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'idempotent_replay', true
  );
end;
$$;

revoke all on function public.recruitment_post_public_portal_apply_v1(text, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.recruitment_post_public_portal_apply_v1(text, text, text, text)
  to service_role;

-- Update recruitment_job_application_notifications_v1 (exact 3-arg signature, silenced)
create or replace function public.recruitment_job_application_notifications_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_limit integer default 10
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_limit integer;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  v_limit := coalesce(p_limit, 10);
  if v_limit < 1 or v_limit > 50 then
    raise exception 'APPLICATION_INPUT_INVALID' using errcode = '22023';
  end if;

  return pg_catalog.jsonb_build_object(
    'unread_count', 0,
    'items', '[]'::jsonb
  );
end;
$$;

revoke all on function public.recruitment_job_application_notifications_v1(uuid, uuid, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.recruitment_job_application_notifications_v1(uuid, uuid, integer)
  to service_role;

-- =============================================================================
-- SECTION 9: Fail-Closed Ownership, RLS, ACL & Self-Check `$postcheck$`
-- =============================================================================

do $postcheck$
declare
  v_crm_tables text[] := array[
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
    'crm_idempotency_ledger'
  ];
  v_public_crm_rpcs text[] := array[
    'public.crm_resolve_actor_access(uuid, uuid)',
    'public.crm_get_policy_and_presets_v1(uuid, uuid)',
    'public.crm_update_policy_settings_v1(uuid, uuid, integer, integer, integer, integer, integer, integer, integer, text[], boolean, text, text)',
    'public.crm_upsert_filter_preset_v1(uuid, uuid, uuid, integer, text, text, jsonb, text)',
    'public.crm_delete_filter_preset_v1(uuid, uuid, uuid, integer, text)',
    'public.crm_list_campaigns_v1(uuid, uuid, boolean, text)',
    'public.crm_upsert_campaign_v1(uuid, uuid, uuid, integer, text, text, text, text, uuid, uuid, boolean, text)',
    'public.crm_create_manual_lead_v1(uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, text, integer, text, boolean, boolean, text)',
    'public.crm_ingest_external_lead_v1(text, text, text, text, text, text, uuid, uuid, text, text, integer, text, text, jsonb)',
    'public.crm_get_today_workspace_v1(uuid, uuid)',
    'public.crm_list_care_cycles_v1(uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer)',
    'public.crm_get_care_cycle_detail_v1(uuid, uuid, uuid)',
    'public.crm_assign_or_claim_cycles_v1(uuid, uuid, text, uuid[], uuid, integer, text, text)',
    'public.crm_record_contact_attempt_v1(uuid, uuid, uuid, integer, text, text, text, boolean, text, timestamp with time zone, text, text, text, boolean, text, text)',
    'public.crm_upsert_appointment_v1(uuid, uuid, uuid, uuid, integer, text, text, timestamp with time zone, text, uuid, text, text, text)',
    'public.crm_link_tier1_worker_conversion_v1(uuid, uuid, uuid, uuid, text, text, text)',
    'public.crm_list_reconcile_queue_v1(uuid, uuid, text, integer, integer)',
    'public.crm_resolve_reconcile_conversion_v1(uuid, uuid, uuid, integer, text, text, uuid, text)',
    'public.crm_list_offboarding_candidates_v1(uuid, uuid, integer, integer, text[], text, uuid, text, integer, integer)',
    'public.crm_enqueue_offboarding_candidates_v1(uuid, uuid, uuid[], boolean, text, uuid, uuid, text)',
    'public.crm_get_analytics_summary_v1(uuid, uuid, date, date, text, uuid, text)'
  ];
  v_updated_recruitment_rpcs text[] := array[
    'public.recruitment_post_public_portal_apply_v1(text, text, text, text)',
    'public.recruitment_job_application_notifications_v1(uuid, uuid, integer)'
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
  v_actual_internal_count integer := 0;
begin
  select c.relowner, r.rolname
    into v_target_owner_oid, v_target_owner
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entries'::pg_catalog.regclass;

  if v_target_owner_oid is null or v_target_owner is null then
    raise exception 'CRM V1 postcheck failed: public.direct_entries owner missing' using errcode = '55000';
  end if;

  v_can_set_owner := pg_catalog.pg_has_role(current_user, v_target_owner_oid, 'SET');

  -- 1. Verify exact set of public.crm_* tables, ownership, FORCE RLS, 0 grants, 0 policies
  select pg_catalog.count(*)::integer
    into v_actual_table_count
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public'
     and c.relkind = 'r'
     and c.relname like 'crm\_%' escape '\';

  if v_actual_table_count <> pg_catalog.array_length(v_crm_tables, 1) then
    raise exception 'CRM V1 postcheck failed: expected % crm_* tables, found %',
      pg_catalog.array_length(v_crm_tables, 1), v_actual_table_count
      using errcode = '55000';
  end if;

  foreach v_tbl in array v_crm_tables loop
    v_oid := pg_catalog.to_regclass('public.' || v_tbl);
    if v_oid is null then
      raise exception 'CRM V1 postcheck failed: table public.% missing', v_tbl using errcode = '55000';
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
      raise exception 'CRM V1 postcheck failed: owner mismatch on public.%', v_tbl using errcode = '55000';
    end if;

    if not coalesce(v_rec.relrowsecurity, false) or not coalesce(v_rec.relforcerowsecurity, false) then
      raise exception 'CRM V1 postcheck failed: FORCE RLS missing on public.%', v_tbl using errcode = '55000';
    end if;

    if exists (
      select 1
        from pg_catalog.aclexplode(coalesce(v_rec.relacl, pg_catalog.acldefault('r', v_rec.relowner))) a
        left join pg_catalog.pg_roles r on r.oid = a.grantee
       where a.grantee = 0
          or r.rolname in ('anon', 'authenticated', 'service_role')
    ) then
      raise exception 'CRM V1 postcheck failed: non-zero table grants on public.%', v_tbl using errcode = '55000';
    end if;

    if exists (
      select 1
        from pg_catalog.pg_policy pol
       where pol.polrelid = v_oid
    ) then
      raise exception 'CRM V1 postcheck failed: unexpected RLS policy on public.%', v_tbl using errcode = '55000';
    end if;
  end loop;

  -- 2. Verify all 21 public crm_* RPCs + no unexpected extra non-internal crm_* routines
  select pg_catalog.count(*)::integer
    into v_actual_public_crm_rpc_count
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname like 'crm\_%' escape '\'
     and p.proname not like 'crm\_\_internal\_%' escape '\';

  if v_actual_public_crm_rpc_count <> pg_catalog.array_length(v_public_crm_rpcs, 1) then
    raise exception 'CRM V1 postcheck failed: expected % public crm_* RPCs, found %',
      pg_catalog.array_length(v_public_crm_rpcs, 1), v_actual_public_crm_rpc_count
      using errcode = '55000';
  end if;

  foreach v_sig in array (v_public_crm_rpcs || v_updated_recruitment_rpcs) loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'CRM V1 postcheck failed: missing RPC %', v_sig using errcode = '55000';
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
      raise exception 'CRM V1 postcheck failed: owner mismatch on %', v_sig using errcode = '55000';
    end if;

    if not coalesce(v_rec.prosecdef, false)
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[]))) then
      raise exception 'CRM V1 postcheck failed: SECURITY DEFINER / search_path invalid on %', v_sig using errcode = '55000';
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
      raise exception 'CRM V1 postcheck failed: RPC ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;

  -- 3. Verify all crm__internal_* functions have ZERO execute grants (not even service_role)
  for v_rec in
    select p.oid, p.oid::pg_catalog.regprocedure::text as sig, p.proowner, p.prosecdef, p.proconfig, p.proacl
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname like 'crm\_\_internal\_%' escape '\'
     order by p.oid::pg_catalog.regprocedure::text asc
  loop
    v_actual_internal_count := v_actual_internal_count + 1;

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
      raise exception 'CRM V1 postcheck failed: unsafe search_path on internal %', v_rec.sig using errcode = '55000';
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
      raise exception 'CRM V1 postcheck failed: internal function % has non-zero EXECUTE grant', v_rec.sig using errcode = '55000';
    end if;
  end loop;

  if v_actual_internal_count < 1 then
    raise exception 'CRM V1 postcheck failed: expected crm__internal_* functions' using errcode = '55000';
  end if;

  -- 4. Functional self-checks on singleton seed & pure-SQL Vietnamese folder / phone normalizer
  if not exists (select 1 from public.crm_policy_settings where policy_key = 'DEFAULT') then
    raise exception 'CRM V1 postcheck failed: DEFAULT crm_policy_settings row missing' using errcode = '55000';
  end if;

  if public.crm__internal_fold_vietnamese('  Nguyễn   Văn Đạt  ') <> 'nguyen van dat'
     or public.crm__internal_fold_vietnamese('TRẦN THỊ ƯNG - ĐẮK LẮK') <> 'tran thi ung - dak lak'
     or public.crm__internal_normalize_phone('+84 912-345.678') <> '0912345678' then
    raise exception 'CRM V1 postcheck failed: Vietnamese folder or phone normalizer mismatch' using errcode = '55000';
  end if;
end
$postcheck$;

commit;

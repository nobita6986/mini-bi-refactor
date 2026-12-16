-- =============================================================================
-- Migration #359: Worker Complaints & Job Referrals (Dot 1)
--
-- Scope:
--   1. Worker Complaints:
--      - Sequence `public.worker_complaint_code_seq` (`KN-YYYYMM-NNNN`).
--      - Tables `public.worker_complaints`, `public.worker_complaint_photos`,
--        `public.worker_complaint_messages` (FORCE RLS, 0 policies, 0 grants).
--      - DB CHECK invariant enforcing `PROJECT_MANAGER` or `is_confidential_to_pm`
--        ALWAYS routes to `HR_BOD_ONLY` (hard isolation from Project Managers).
--   2. Worker Job Referrals:
--      - Immutable `referral_code` (`GT-XXXXXXXX`, Crockford base32 uppercase) on
--        `public.worker_accounts`, backfilled + BEFORE INSERT/UPDATE trigger.
--      - Table `public.worker_job_referrals` (FORCE RLS, 0 policies, 0 grants).
--      - Direct CRM ingestion via `public.crm__internal_ingest_lead(WEB_PORTAL)`
--        with zero CRM enum changes and zero finance ledger impact.
--      - `public.recruitment_post_public_portal_apply_v2(..., p_ref_code)` with
--        fail-open referral link attribution; `apply_v1` delegates to `apply_v2`.
--   3. 15 service_role-only SECURITY DEFINER RPCs + 8 zero-grant internal helpers.
--   4. Fail-closed `$postcheck$` enforcing ownership, RLS, and exact ACLs.
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Sequences, Tables, Constraints, Indexes, Triggers & RLS
-- =============================================================================

create sequence public.worker_complaint_code_seq
  as bigint
  start with 1
  increment by 1
  no minvalue
  no maxvalue
  cache 1;

revoke all on sequence public.worker_complaint_code_seq
  from public, anon, authenticated, service_role;

create table public.worker_complaints (
  complaint_id uuid primary key default gen_random_uuid(),
  complaint_code text not null unique
    constraint worker_complaints_code_chk check (complaint_code ~ '^KN-[0-9]{6}-[0-9]{4,}$'),
  worker_account_id uuid not null
    references public.worker_accounts(worker_account_id) on delete restrict,
  worker_id uuid null
    references public.worker_profiles(worker_id) on delete restrict,
  entry_id uuid null
    references public.direct_entries(entry_id) on delete restrict,
  project_id text null
    references public.direct_entry_projects(project_id) on delete restrict,
  category text not null
    constraint worker_complaints_category_chk check (
      category in (
        'ATTENDANCE',
        'PAYROLL_ADVANCE',
        'PROJECT_MANAGER',
        'WORKPLACE_ENVIRONMENT',
        'OTHER'
      )
    ),
  is_confidential_to_pm boolean not null default false,
  routing_tier text not null
    constraint worker_complaints_routing_tier_chk check (
      routing_tier in ('PROJECT_AND_HR', 'HR_BOD_ONLY')
    ),
  title text not null
    constraint worker_complaints_title_chk check (
      title = pg_catalog.btrim(title)
      and pg_catalog.char_length(title) between 3 and 200
      and title !~ '[\x00-\x1F\x7F]'
    ),
  description text not null
    constraint worker_complaints_description_chk check (
      description = pg_catalog.btrim(description)
      and pg_catalog.char_length(description) between 10 and 4000
      and description !~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
    ),
  status text not null default 'OPEN'
    constraint worker_complaints_status_chk check (
      status in ('OPEN', 'IN_PROGRESS', 'RESOLVED', 'REJECTED')
    ),
  resolution_summary text null
    constraint worker_complaints_resolution_summary_chk check (
      resolution_summary is null
      or (
        resolution_summary = pg_catalog.btrim(resolution_summary)
        and pg_catalog.char_length(resolution_summary) between 1 and 2000
        and resolution_summary !~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
      )
    ),
  assigned_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  resolved_at timestamptz null,
  resolved_by_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  escalated_at timestamptz null,
  escalated_by_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  version integer not null default 1
    constraint worker_complaints_version_chk check (version >= 1),
  idempotency_key text not null
    constraint worker_complaints_idem_key_chk check (
      idempotency_key = pg_catalog.btrim(idempotency_key)
      and pg_catalog.char_length(idempotency_key) between 16 and 128
      and idempotency_key ~ '^[A-Za-z0-9._:-]+$'
    ),
  request_fingerprint text not null
    constraint worker_complaints_fingerprint_chk check (request_fingerprint ~ '^[0-9a-f]{64}$'),
  last_update_idempotency_key text null
    constraint worker_complaints_last_update_idem_chk check (
      last_update_idempotency_key is null
      or (
        last_update_idempotency_key = pg_catalog.btrim(last_update_idempotency_key)
        and pg_catalog.char_length(last_update_idempotency_key) between 16 and 128
        and last_update_idempotency_key ~ '^[A-Za-z0-9._:-]+$'
      )
    ),
  last_update_fingerprint text null
    constraint worker_complaints_last_update_fp_chk check (
      last_update_fingerprint is null
      or last_update_fingerprint ~ '^[0-9a-f]{64}$'
    ),
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint worker_complaints_routing_confidential_chk check (
    (category <> 'PROJECT_MANAGER' and not is_confidential_to_pm)
    or routing_tier = 'HR_BOD_ONLY'
  ),
  constraint worker_complaints_pm_category_confidential_chk check (
    category <> 'PROJECT_MANAGER'
    or (is_confidential_to_pm = true and routing_tier = 'HR_BOD_ONLY')
  ),
  constraint worker_complaints_worker_idem_uq unique (worker_account_id, idempotency_key)
);

create index worker_complaints_worker_created_idx
  on public.worker_complaints (worker_account_id, created_at desc, complaint_id desc);

create index worker_complaints_routing_status_idx
  on public.worker_complaints (routing_tier, status, created_at desc, complaint_id desc);

create index worker_complaints_project_routing_idx
  on public.worker_complaints (project_id, routing_tier, created_at desc, complaint_id desc)
  where project_id is not null;

create trigger worker_complaints_set_updated_at
  before update on public.worker_complaints
  for each row execute function public.set_updated_at();

alter table public.worker_complaints enable row level security;
alter table public.worker_complaints force row level security;
revoke all on table public.worker_complaints
  from public, anon, authenticated, service_role;

create table public.worker_complaint_photos (
  photo_id uuid primary key default gen_random_uuid(),
  complaint_id uuid not null
    references public.worker_complaints(complaint_id) on delete cascade,
  sort_order smallint not null
    constraint worker_complaint_photos_sort_order_chk check (sort_order between 1 and 3),
  storage_bucket text not null
    constraint worker_complaint_photos_bucket_chk check (
      storage_bucket ~ '^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$'
    ),
  storage_key text not null unique
    constraint worker_complaint_photos_key_chk check (
      pg_catalog.char_length(storage_key) between 10 and 512
      and storage_key !~ '\.\.'
      and storage_key !~ '^/'
    ),
  mime_type text not null
    constraint worker_complaint_photos_mime_chk check (
      mime_type in ('image/jpeg', 'image/png', 'image/webp')
    ),
  size_bytes integer not null
    constraint worker_complaint_photos_size_chk check (size_bytes between 1 and 10485760),
  sha256 text not null
    constraint worker_complaint_photos_sha256_chk check (sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint worker_complaint_photos_complaint_sort_uq unique (complaint_id, sort_order)
);

create index worker_complaint_photos_complaint_idx
  on public.worker_complaint_photos (complaint_id, sort_order asc);

alter table public.worker_complaint_photos enable row level security;
alter table public.worker_complaint_photos force row level security;
revoke all on table public.worker_complaint_photos
  from public, anon, authenticated, service_role;

create table public.worker_complaint_messages (
  message_id uuid primary key default gen_random_uuid(),
  complaint_id uuid not null
    references public.worker_complaints(complaint_id) on delete cascade,
  sender_kind text not null
    constraint worker_complaint_messages_sender_kind_chk check (sender_kind in ('WORKER', 'STAFF')),
  sender_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  sender_display_label text not null
    constraint worker_complaint_messages_sender_label_chk check (
      sender_display_label = pg_catalog.btrim(sender_display_label)
      and pg_catalog.char_length(sender_display_label) between 1 and 120
      and sender_display_label !~ '[\x00-\x1F\x7F]'
    ),
  visibility text not null
    constraint worker_complaint_messages_visibility_chk check (visibility in ('PUBLIC', 'INTERNAL_ONLY')),
  body text not null
    constraint worker_complaint_messages_body_chk check (
      body = pg_catalog.btrim(body)
      and pg_catalog.char_length(body) between 1 and 4000
      and body !~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
    ),
  idempotency_key text not null
    constraint worker_complaint_messages_idem_key_chk check (
      idempotency_key = pg_catalog.btrim(idempotency_key)
      and pg_catalog.char_length(idempotency_key) between 16 and 128
      and idempotency_key ~ '^[A-Za-z0-9._:-]+$'
    ),
  request_fingerprint text not null
    constraint worker_complaint_messages_fp_chk check (request_fingerprint ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint worker_complaint_messages_worker_public_chk check (
    sender_kind <> 'WORKER'
    or (visibility = 'PUBLIC' and sender_app_user_id is null)
  ),
  constraint worker_complaint_messages_staff_user_chk check (
    sender_kind <> 'STAFF'
    or sender_app_user_id is not null
  ),
  constraint worker_complaint_messages_idem_uq unique (complaint_id, sender_kind, idempotency_key)
);

create index worker_complaint_messages_complaint_created_idx
  on public.worker_complaint_messages (complaint_id, created_at asc, message_id asc);

alter table public.worker_complaint_messages enable row level security;
alter table public.worker_complaint_messages force row level security;
revoke all on table public.worker_complaint_messages
  from public, anon, authenticated, service_role;

-- Immutable referral_code on worker_accounts (`GT-XXXXXXXX`, Crockford base32 without 0/O/1/I/L/U)
alter table public.worker_accounts
  add column if not exists referral_code text null;

create or replace function public.worker_portal__internal_generate_referral_code()
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_alphabet constant text := '23456789ABCDEFGHJKMNPQRSTVWXYZ';
  v_bytes bytea;
  v_candidate text;
  v_attempt integer;
  v_i integer;
  v_idx integer;
begin
  for v_attempt in 1..32 loop
    v_bytes := pg_catalog.sha256(
      pg_catalog.convert_to(
        gen_random_uuid()::text || ':' || gen_random_uuid()::text || ':' || pg_catalog.clock_timestamp()::text,
        'UTF8'
      )
    );
    v_candidate := 'GT-';
    for v_i in 0..7 loop
      v_idx := (pg_catalog.get_byte(v_bytes, v_i) % 30) + 1;
      v_candidate := v_candidate || pg_catalog.substr(v_alphabet, v_idx, 1);
    end loop;

    if not exists (
      select 1
        from public.worker_accounts wa
       where wa.referral_code = v_candidate
    ) then
      return v_candidate;
    end if;
  end loop;

  raise exception 'WORKER_REFERRAL_CODE_GENERATION_FAILED' using errcode = '55000';
end;
$function$;

revoke all on function public.worker_portal__internal_generate_referral_code()
  from public, anon, authenticated, service_role;

do $backfill$
declare
  v_rec record;
begin
  for v_rec in
    select wa.worker_account_id
      from public.worker_accounts wa
     where wa.referral_code is null
     order by wa.created_at asc, wa.worker_account_id asc
  loop
    update public.worker_accounts
       set referral_code = public.worker_portal__internal_generate_referral_code()
     where worker_account_id = v_rec.worker_account_id
       and referral_code is null;
  end loop;
end
$backfill$;

alter table public.worker_accounts
  alter column referral_code set not null;

alter table public.worker_accounts
  drop constraint if exists worker_accounts_referral_code_chk;

alter table public.worker_accounts
  add constraint worker_accounts_referral_code_chk check (
    referral_code ~ '^GT-[23456789ABCDEFGHJKMNPQRSTVWXYZ]{8}$'
  );

create unique index if not exists worker_accounts_referral_code_uidx
  on public.worker_accounts (referral_code);

create or replace function public.worker_portal__internal_trg_worker_accounts_referral_code()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if tg_op = 'INSERT' then
    if new.referral_code is null or pg_catalog.btrim(new.referral_code) = '' then
      new.referral_code := public.worker_portal__internal_generate_referral_code();
    else
      new.referral_code := pg_catalog.upper(pg_catalog.btrim(new.referral_code));
    end if;
    return new;
  end if;

  if tg_op = 'UPDATE' then
    if new.referral_code is distinct from old.referral_code then
      raise exception 'WORKER_REFERRAL_CODE_IMMUTABLE' using errcode = '55000';
    end if;
    return new;
  end if;

  return new;
end;
$function$;

revoke all on function public.worker_portal__internal_trg_worker_accounts_referral_code()
  from public, anon, authenticated, service_role;

drop trigger if exists worker_accounts_referral_code_guard_trg on public.worker_accounts;
create trigger worker_accounts_referral_code_guard_trg
  before insert or update on public.worker_accounts
  for each row execute function public.worker_portal__internal_trg_worker_accounts_referral_code();

-- Worker Job Referrals table
create table public.worker_job_referrals (
  referral_id uuid primary key default gen_random_uuid(),
  referred_by_worker_account_id uuid not null
    references public.worker_accounts(worker_account_id) on delete restrict,
  referred_by_worker_id uuid null
    references public.worker_profiles(worker_id) on delete restrict,
  source_mode text not null
    constraint worker_job_referrals_source_mode_chk check (
      source_mode in ('DIRECT_FORM', 'REFERRAL_LINK')
    ),
  referral_code_used text not null
    constraint worker_job_referrals_code_chk check (
      referral_code_used ~ '^GT-[23456789ABCDEFGHJKMNPQRSTVWXYZ]{8}$'
    ),
  candidate_name text not null
    constraint worker_job_referrals_candidate_name_chk check (
      candidate_name = pg_catalog.btrim(candidate_name)
      and pg_catalog.char_length(candidate_name) between 2 and 120
      and candidate_name !~ '[\x00-\x1F\x7F]'
    ),
  candidate_phone_normalized text not null
    constraint worker_job_referrals_phone_norm_chk check (
      candidate_phone_normalized ~ '^0[0-9]{9,10}$'
    ),
  candidate_phone_masked text not null
    constraint worker_job_referrals_phone_masked_chk check (
      candidate_phone_masked ~ '^[0-9]{2}\*+[0-9]{4}$'
    ),
  brief_id uuid null
    references public.recruitment_project_briefs(brief_id) on delete restrict,
  project_id text null
    references public.direct_entry_projects(project_id) on delete restrict,
  note text null
    constraint worker_job_referrals_note_chk check (
      note is null
      or (
        note = pg_catalog.btrim(note)
        and pg_catalog.char_length(note) between 1 and 1000
        and note !~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
      )
    ),
  application_id uuid null unique
    references public.recruitment_job_applications(application_id) on delete restrict,
  crm_contact_id uuid null
    references public.crm_contacts(contact_id) on delete restrict,
  crm_care_cycle_id uuid null
    references public.crm_care_cycles(care_cycle_id) on delete restrict,
  idempotency_key text not null
    constraint worker_job_referrals_idem_key_chk check (
      idempotency_key = pg_catalog.btrim(idempotency_key)
      and pg_catalog.char_length(idempotency_key) between 16 and 128
      and idempotency_key ~ '^[A-Za-z0-9._:-]+$'
    ),
  request_fingerprint text not null
    constraint worker_job_referrals_fp_chk check (request_fingerprint ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint worker_job_referrals_worker_idem_uq unique (referred_by_worker_account_id, idempotency_key)
);

create index worker_job_referrals_worker_created_idx
  on public.worker_job_referrals (referred_by_worker_account_id, created_at desc, referral_id desc);

create index worker_job_referrals_worker_phone_idx
  on public.worker_job_referrals (referred_by_worker_account_id, candidate_phone_normalized, created_at desc);

create index worker_job_referrals_project_idx
  on public.worker_job_referrals (project_id, created_at desc)
  where project_id is not null;

create index worker_job_referrals_crm_cycle_idx
  on public.worker_job_referrals (crm_care_cycle_id)
  where crm_care_cycle_id is not null;

create trigger worker_job_referrals_set_updated_at
  before update on public.worker_job_referrals
  for each row execute function public.set_updated_at();

alter table public.worker_job_referrals enable row level security;
alter table public.worker_job_referrals force row level security;
revoke all on table public.worker_job_referrals
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 2: Internal Helpers (ZERO EXECUTE grants)
-- =============================================================================

create or replace function public.worker_portal__internal_mask_referral_phone(
  p_phone_normalized text
)
returns text
language sql
immutable
security definer
set search_path = pg_catalog, public
as $function$
  select case
    when p_phone_normalized is null or p_phone_normalized !~ '^0[0-9]{9,10}$' then null::text
    else pg_catalog.left(p_phone_normalized, 2)
      || pg_catalog.repeat('*', greatest(pg_catalog.length(p_phone_normalized) - 6, 4))
      || pg_catalog.right(p_phone_normalized, 4)
  end;
$function$;

revoke all on function public.worker_portal__internal_mask_referral_phone(text)
  from public, anon, authenticated, service_role;

create or replace function public.worker_portal__internal_worker_matches_phone(
  p_worker_account_id uuid,
  p_worker_id uuid,
  p_phone_normalized text
)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select p_phone_normalized is not null
     and (
       (
         p_worker_id is not null
         and exists (
           select 1
             from public.worker_profiles wp
            where (wp.worker_id = p_worker_id or wp.merged_into_worker_id = p_worker_id)
              and public.crm__internal_normalize_phone(wp.phone) = p_phone_normalized
         )
       )
       or exists (
         select 1
           from public.worker_account_entry_links l
           join public.direct_entries e
             on e.entry_id = l.entry_id
            and e.deleted_at is null
            and e.voided_at is null
          where l.worker_account_id = p_worker_account_id
            and l.link_state = 'VERIFIED'
            and e.worker_details->'phone'->>'state' = 'provided'
            and public.crm__internal_normalize_phone(e.worker_details->'phone'->>'value') = p_phone_normalized
       )
     );
$function$;

revoke all on function public.worker_portal__internal_worker_matches_phone(uuid, uuid, text)
  from public, anon, authenticated, service_role;

create or replace function public.worker_portal__internal_derive_referral_progress(
  p_care_cycle_id uuid
)
returns text
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select coalesce(
    (
      select case
        when c.stage = 'CONVERTED' then 'HIRED'
        when c.stage = 'CLOSED_NO_CONVERT' then 'NOT_ELIGIBLE'
        when c.stage in ('CONTACTING', 'INTERVIEW_SCHEDULED', 'PENDING_INTAKE')
             or c.first_attempt_at is not null
          then 'CONTACTING'
        else 'SUBMITTED'
      end
        from public.crm_care_cycles c
       where c.care_cycle_id = p_care_cycle_id
    ),
    'SUBMITTED'
  );
$function$;

revoke all on function public.worker_portal__internal_derive_referral_progress(uuid)
  from public, anon, authenticated, service_role;

create or replace function public.worker_portal__internal_resolve_bi_actor_access(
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
  v_today date := public.direct_entry_authorization_date();
  v_is_hr_bod_admin boolean := false;
  v_is_crm_agent boolean := false;
  v_managed_project_ids text[] := array[]::text[];
  v_can_view boolean := false;
begin
  if p_auth_subject is null or p_app_user_id is null then
    raise exception 'WORKER_COMPLAINT_FORBIDDEN' using errcode = '42501';
  end if;

  select u.*
    into v_user
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id
     and u.auth_subject = p_auth_subject
     and u.enabled = true;

  if not found or public.direct_entry_authz__internal_is_external_account(v_user.app_user_id) then
    raise exception 'WORKER_COMPLAINT_FORBIDDEN' using errcode = '42501';
  end if;

  v_is_hr_bod_admin :=
    public.direct_entry_authz__internal_group_is_system_admin(v_user.app_user_id)
    or public.crm__internal_is_full_admin(v_user.app_user_id)
    or public.direct_entry_authz__internal_has_paired_capability(v_user.app_user_id, 'audit_view', 'ALL', null)
    or public.direct_entry_authz__internal_group_has_capability(v_user.app_user_id, 'audit_view', null, null)
    or public.direct_entry_authz__internal_group_has_module_role(v_user.app_user_id, 'leave', 'HR_REPORT_VIEWER')
    or public.direct_entry_authz__internal_group_has_module_role(v_user.app_user_id, 'leave', 'LEAVE_ADMIN_BOD_APPROVER')
    or public.direct_entry_authz__internal_group_has_module_role(v_user.app_user_id, 'crm', 'CRM_MANAGER')
    or public.direct_entry_authz__internal_group_has_module_role(v_user.app_user_id, 'crm', 'CRM_ADMIN')
    or public.direct_entry_authz__internal_group_has_module_role(v_user.app_user_id, 'crm', 'CRM_BOD_VIEWER');

  v_is_crm_agent :=
    public.direct_entry_authz__internal_group_has_module_role(v_user.app_user_id, 'crm', 'CRM_AGENT');

  select coalesce(
    array(
      select p.project_id
        from public.direct_entry_projects p
       where public.salary_advance__internal_is_effective_project_manager(v_user.app_user_id, p.project_id, v_today)
       order by p.project_id asc
    ),
    array[]::text[]
  )
    into v_managed_project_ids;

  v_can_view := v_is_hr_bod_admin or coalesce(pg_catalog.array_length(v_managed_project_ids, 1), 0) > 0;

  return pg_catalog.jsonb_build_object(
    'can_view', v_can_view,
    'can_manage', v_can_view,
    'can_view_hr_bod_only', v_is_hr_bod_admin,
    'can_escalate_to_hr_bod', v_is_hr_bod_admin,
    'managed_project_ids', pg_catalog.to_jsonb(v_managed_project_ids),
    'can_view_referrals', (v_is_hr_bod_admin or v_is_crm_agent)
  );
end;
$function$;

revoke all on function public.worker_portal__internal_resolve_bi_actor_access(uuid, uuid)
  from public, anon, authenticated, service_role;

create or replace function public.worker_portal__internal_complaint_detail_json(
  p_complaint public.worker_complaints,
  p_audience text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_project_name text := null;
  v_photos jsonb := '[]'::jsonb;
  v_messages jsonb := '[]'::jsonb;
  v_wa public.worker_accounts%rowtype;
  v_worker_code text := null;
  v_url_prefix text;
begin
  if p_complaint.project_id is not null then
    select prj.display_name
      into v_project_name
      from public.direct_entry_projects prj
     where prj.project_id = p_complaint.project_id;
  end if;

  v_url_prefix := case
    when p_audience = 'STAFF' then '/api/worker-complaints/'
    else '/api/worker/complaints/'
  end;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'photo_id', ph.photo_id,
        'sort_order', ph.sort_order,
        'mime_type', ph.mime_type,
        'size_bytes', ph.size_bytes,
        'url', v_url_prefix || p_complaint.complaint_id::text || '/photos/' || ph.photo_id::text,
        'created_at', public.project_hub__internal_iso_utc(ph.created_at)
      )
      order by ph.sort_order asc, ph.created_at asc
    ),
    '[]'::jsonb
  )
    into v_photos
    from public.worker_complaint_photos ph
   where ph.complaint_id = p_complaint.complaint_id;

  if p_audience = 'STAFF' then
    select coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'message_id', m.message_id,
          'sender_kind', m.sender_kind,
          'sender_app_user_id', m.sender_app_user_id,
          'sender_display_label', m.sender_display_label,
          'visibility', m.visibility,
          'body', m.body,
          'created_at', public.project_hub__internal_iso_utc(m.created_at)
        )
        order by m.created_at asc, m.message_id asc
      ),
      '[]'::jsonb
    )
      into v_messages
      from public.worker_complaint_messages m
     where m.complaint_id = p_complaint.complaint_id;

    select wa.*
      into v_wa
      from public.worker_accounts wa
     where wa.worker_account_id = p_complaint.worker_account_id;

    if p_complaint.worker_id is not null then
      select wp.worker_code
        into v_worker_code
        from public.worker_profiles wp
       where wp.worker_id = p_complaint.worker_id;
    end if;

    return pg_catalog.jsonb_build_object(
      'complaint_id', p_complaint.complaint_id,
      'complaint_code', p_complaint.complaint_code,
      'worker_account_id', p_complaint.worker_account_id,
      'worker_id', p_complaint.worker_id,
      'worker_display_name', v_wa.display_name,
      'worker_code', v_worker_code,
      'cccd_masked', case
        when v_wa.cccd_last4 is not null then '********' || v_wa.cccd_last4
        else null
      end,
      'category', p_complaint.category,
      'is_confidential_to_pm', p_complaint.is_confidential_to_pm,
      'routing_tier', p_complaint.routing_tier,
      'title', p_complaint.title,
      'description', p_complaint.description,
      'status', p_complaint.status,
      'entry_id', p_complaint.entry_id,
      'project_id', p_complaint.project_id,
      'project_name', v_project_name,
      'resolution_summary', p_complaint.resolution_summary,
      'assigned_app_user_id', p_complaint.assigned_app_user_id,
      'resolved_by_app_user_id', p_complaint.resolved_by_app_user_id,
      'escalated_at', public.project_hub__internal_iso_utc(p_complaint.escalated_at),
      'version', p_complaint.version,
      'created_at', public.project_hub__internal_iso_utc(p_complaint.created_at),
      'updated_at', public.project_hub__internal_iso_utc(p_complaint.updated_at),
      'resolved_at', public.project_hub__internal_iso_utc(p_complaint.resolved_at),
      'photos', v_photos,
      'messages', v_messages
    );
  end if;

  -- Worker audience: strictly PUBLIC messages only, never expose sender_app_user_id
  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'message_id', m.message_id,
        'sender_kind', m.sender_kind,
        'sender_display_label', m.sender_display_label,
        'visibility', m.visibility,
        'body', m.body,
        'created_at', public.project_hub__internal_iso_utc(m.created_at)
      )
      order by m.created_at asc, m.message_id asc
    ),
    '[]'::jsonb
  )
    into v_messages
    from public.worker_complaint_messages m
   where m.complaint_id = p_complaint.complaint_id
     and m.visibility = 'PUBLIC';

  return pg_catalog.jsonb_build_object(
    'complaint_id', p_complaint.complaint_id,
    'complaint_code', p_complaint.complaint_code,
    'category', p_complaint.category,
    'is_confidential_to_pm', p_complaint.is_confidential_to_pm,
    'routing_tier', p_complaint.routing_tier,
    'title', p_complaint.title,
    'description', p_complaint.description,
    'status', p_complaint.status,
    'entry_id', p_complaint.entry_id,
    'project_id', p_complaint.project_id,
    'project_name', v_project_name,
    'resolution_summary', p_complaint.resolution_summary,
    'version', p_complaint.version,
    'created_at', public.project_hub__internal_iso_utc(p_complaint.created_at),
    'updated_at', public.project_hub__internal_iso_utc(p_complaint.updated_at),
    'resolved_at', public.project_hub__internal_iso_utc(p_complaint.resolved_at),
    'photos', v_photos,
    'messages', v_messages
  );
end;
$function$;

revoke all on function public.worker_portal__internal_complaint_detail_json(public.worker_complaints, text)
  from public, anon, authenticated, service_role;

create or replace function public.worker_portal__internal_route_referral_crm_cycle(
  p_ingested jsonb,
  p_project_id text,
  p_brief_id uuid,
  p_brief_creator_app_user_id uuid,
  p_referral_id uuid,
  p_application_id uuid,
  p_now timestamptz
)
returns void
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_cycle_id uuid;
  v_cycle public.crm_care_cycles%rowtype;
  v_policy public.crm_policy_settings%rowtype;
  v_pm_user_id uuid := null;
  v_weighted_user_id uuid := null;
begin
  if coalesce(p_ingested->>'queue_state', '') <> 'QUEUED' then
    return;
  end if;

  v_cycle_id := (p_ingested->>'care_cycle_id')::uuid;
  select c.*
    into v_cycle
    from public.crm_care_cycles c
   where c.care_cycle_id = v_cycle_id
   for update;

  if not found or v_cycle.queue_state <> 'QUEUED' then
    return;
  end if;

  select p.*
    into v_policy
    from public.crm_policy_settings p
   where p.policy_key = 'DEFAULT';

  if p_project_id is not null and coalesce(v_policy.auto_assign_web_lead_to_pm, false) then
    v_pm_user_id := public.crm__internal_resolve_web_lead_priority_pm(
      p_project_id,
      p_brief_creator_app_user_id
    );
  end if;

  if v_pm_user_id is not null then
    update public.crm_care_cycles c
       set queue_state = 'ASSIGNED',
           assigned_app_user_id = v_pm_user_id,
           assigned_person_id = public.crm__internal_resolve_active_person_id(v_pm_user_id),
           assigned_at = p_now,
           assignment_origin = 'PRIORITY_WEB_PROJECT_PM',
           priority_reclaim_due_at = p_now + pg_catalog.make_interval(days => v_policy.web_lead_pm_priority_days),
           version = case
             when (p_ingested->>'dedup_outcome') in ('NEW_CONTACT_AND_CYCLE', 'REUSED_CONTACT_NEW_CYCLE')
               then c.version
             else c.version + 1
           end
     where c.care_cycle_id = v_cycle_id;

    insert into public.crm_assignment_events (
      care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
      actor_app_user_id, reason, metadata, created_at
    ) values (
      v_cycle_id,
      'PRIORITY_AUTO_ASSIGN',
      null,
      v_pm_user_id,
      null,
      'PRIORITY_WEB_PROJECT_PM',
      pg_catalog.jsonb_build_object(
        'project_id', p_project_id,
        'brief_id', p_brief_id,
        'application_id', p_application_id,
        'referral_id', p_referral_id,
        'priority_days', v_policy.web_lead_pm_priority_days
      ),
      p_now
    );
  elsif coalesce(v_policy.auto_weighted_dispatch_enabled, false) then
    v_weighted_user_id := public.crm__internal_pick_weighted_agent(
      v_cycle.previous_assigned_app_user_id, null, '{}'::jsonb
    );
    if v_weighted_user_id is not null then
      update public.crm_care_cycles c
         set queue_state = 'ASSIGNED',
             assigned_app_user_id = v_weighted_user_id,
             assigned_person_id = public.crm__internal_resolve_active_person_id(v_weighted_user_id),
             assigned_at = p_now,
             assignment_origin = 'WEIGHTED_AUTO_DISPATCH',
             priority_reclaim_due_at = null,
             version = case
               when (p_ingested->>'dedup_outcome') in ('NEW_CONTACT_AND_CYCLE', 'REUSED_CONTACT_NEW_CYCLE')
                 then c.version
               else c.version + 1
             end
       where c.care_cycle_id = v_cycle_id;

      insert into public.crm_assignment_events (
        care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
        actor_app_user_id, reason, metadata, created_at
      ) values (
        v_cycle_id,
        'WEIGHTED_AUTO_ASSIGN',
        null,
        v_weighted_user_id,
        null,
        'WEB_LEAD_FALLBACK_WEIGHTED_DISPATCH',
        pg_catalog.jsonb_build_object(
          'project_id', p_project_id,
          'brief_id', p_brief_id,
          'application_id', p_application_id,
          'referral_id', p_referral_id
        ),
        p_now
      );
    end if;
  end if;
end;
$function$;

revoke all on function public.worker_portal__internal_route_referral_crm_cycle(
  jsonb, text, uuid, uuid, uuid, uuid, timestamptz
) from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 3: Worker Portal Complaints RPCs (service_role EXECUTE ONLY)
-- =============================================================================

create or replace function public.worker_portal_list_complaints_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_status text default null,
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
  v_status text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_status, ''))), '');
  v_limit integer := coalesce(p_limit, 20);
  v_offset integer := coalesce(p_offset, 0);
  v_today_vn date := public.direct_entry_authorization_date();
  v_counts jsonb;
  v_total integer := 0;
  v_items jsonb := '[]'::jsonb;
  v_episodes jsonb := '[]'::jsonb;
begin
  v_wa := public.worker_account__internal_assert_worker_session(p_auth_subject, p_app_user_id);

  if v_status is not null and v_status not in ('OPEN', 'IN_PROGRESS', 'RESOLVED', 'REJECTED') then
    raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
  end if;
  if v_limit < 1 or v_limit > 100 or v_offset < 0 then
    raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
  end if;

  select pg_catalog.jsonb_build_object(
    'total', count(*)::integer,
    'open', count(*) filter (where c.status = 'OPEN')::integer,
    'in_progress', count(*) filter (where c.status = 'IN_PROGRESS')::integer,
    'resolved', count(*) filter (where c.status = 'RESOLVED')::integer,
    'rejected', count(*) filter (where c.status = 'REJECTED')::integer
  )
    into v_counts
    from public.worker_complaints c
   where c.worker_account_id = v_wa.worker_account_id;

  select count(*)::integer
    into v_total
    from public.worker_complaints c
   where c.worker_account_id = v_wa.worker_account_id
     and (v_status is null or c.status = v_status);

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'complaint_id', t.complaint_id,
        'complaint_code', t.complaint_code,
        'category', t.category,
        'is_confidential_to_pm', t.is_confidential_to_pm,
        'routing_tier', t.routing_tier,
        'title', t.title,
        'status', t.status,
        'entry_id', t.entry_id,
        'project_id', t.project_id,
        'project_name', t.project_name,
        'photo_count', t.photo_count,
        'message_count', t.message_count,
        'resolution_summary', t.resolution_summary,
        'version', t.version,
        'created_at', public.project_hub__internal_iso_utc(t.created_at),
        'updated_at', public.project_hub__internal_iso_utc(t.updated_at),
        'resolved_at', public.project_hub__internal_iso_utc(t.resolved_at)
      )
      order by t.created_at desc, t.complaint_id desc
    ),
    '[]'::jsonb
  )
    into v_items
    from (
      select
        c.complaint_id,
        c.complaint_code,
        c.category,
        c.is_confidential_to_pm,
        c.routing_tier,
        c.title,
        c.status,
        c.entry_id,
        c.project_id,
        prj.display_name as project_name,
        (
          select count(*)::integer
            from public.worker_complaint_photos ph
           where ph.complaint_id = c.complaint_id
        ) as photo_count,
        (
          select count(*)::integer
            from public.worker_complaint_messages m
           where m.complaint_id = c.complaint_id
             and m.visibility = 'PUBLIC'
        ) as message_count,
        c.resolution_summary,
        c.version,
        c.created_at,
        c.updated_at,
        c.resolved_at
      from public.worker_complaints c
      left join public.direct_entry_projects prj
        on prj.project_id = c.project_id
     where c.worker_account_id = v_wa.worker_account_id
       and (v_status is null or c.status = v_status)
     order by c.created_at desc, c.complaint_id desc
     limit v_limit offset v_offset
    ) t;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'entry_id', ep.entry_id,
        'employee_code', ep.employee_code,
        'project_id', ep.project_id,
        'project_name', ep.project_name,
        'first_work_date', ep.first_work_date::text,
        'employment_status', ep.employment_status
      )
      order by ep.first_work_date desc, ep.created_at desc, ep.entry_id asc
    ),
    '[]'::jsonb
  )
    into v_episodes
    from (
      select
        e.entry_id,
        e.employee_code,
        e.project_id,
        coalesce(pr.display_name, e.project_id) as project_name,
        e.first_work_date,
        coalesce(st.status, 'UNCONFIRMED') as employment_status,
        e.created_at
      from public.worker_account_entry_links l
      join public.direct_entries e
        on e.entry_id = l.entry_id
       and e.deleted_at is null
       and e.voided_at is null
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
       and s.state = 'SUBMITTED'
      join public.direct_entry_projects pr
        on pr.project_id = e.project_id
      left join lateral (
        select es.status
          from public.direct_entry_employment_status_events es
         where es.entry_id = e.entry_id
           and (es.effective_date is null or es.effective_date <= v_today_vn)
           and not exists (
             select 1
               from public.direct_entry_employment_status_events sup
              where sup.supersedes_event_id = es.event_id
           )
         order by es.effective_date desc nulls last, es.version desc
         limit 1
      ) st on true
      where l.worker_account_id = v_wa.worker_account_id
        and l.link_state = 'VERIFIED'
        and (v_wa.worker_id is null or e.worker_id = v_wa.worker_id)
      order by e.first_work_date desc, e.created_at desc, e.entry_id asc
      limit 50
    ) ep;

  return pg_catalog.jsonb_build_object(
    'worker_account_id', v_wa.worker_account_id,
    'total', v_total,
    'limit', v_limit,
    'offset', v_offset,
    'counts', v_counts,
    'items', v_items,
    'episodes', v_episodes
  );
end;
$function$;

revoke all on function public.worker_portal_list_complaints_v1(uuid, uuid, text, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_list_complaints_v1(uuid, uuid, text, integer, integer)
  to service_role;

create or replace function public.worker_portal_create_complaint_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_category text,
  p_title text,
  p_description text,
  p_entry_id uuid default null,
  p_is_confidential_to_pm boolean default false,
  p_photos jsonb default '[]'::jsonb,
  p_idempotency_key text default null,
  p_complaint_id uuid default null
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
  v_idem text;
  v_category text;
  v_title text;
  v_desc text;
  v_confidential boolean;
  v_routing_tier text;
  v_project_id text := null;
  v_photos jsonb := coalesce(p_photos, '[]'::jsonb);
  v_fingerprint text;
  v_existing public.worker_complaints%rowtype;
  v_inserted public.worker_complaints%rowtype;
  v_complaint_id uuid := coalesce(p_complaint_id, gen_random_uuid());
  v_seq bigint;
  v_code text;
  v_photo jsonb;
  v_photo_id uuid;
  v_sort_order integer;
  v_bucket text;
  v_key text;
  v_mime text;
  v_size integer;
  v_sha text;
  v_expected_key_re text;
begin
  v_wa := public.worker_account__internal_assert_worker_session(p_auth_subject, p_app_user_id);
  v_worker_id := coalesce(v_wa.worker_id, public.worker_portal__internal_resolve_worker_id(v_wa));

  if p_idempotency_key is null then
    raise exception 'WORKER_COMPLAINT_IDEMPOTENCY_INVALID' using errcode = '22023';
  end if;
  v_idem := pg_catalog.btrim(p_idempotency_key);
  if pg_catalog.char_length(v_idem) not between 16 and 128
     or v_idem !~ '^[A-Za-z0-9._:-]+$' then
    raise exception 'WORKER_COMPLAINT_IDEMPOTENCY_INVALID' using errcode = '22023';
  end if;

  v_category := pg_catalog.upper(pg_catalog.btrim(coalesce(p_category, '')));
  if v_category not in ('ATTENDANCE', 'PAYROLL_ADVANCE', 'PROJECT_MANAGER', 'WORKPLACE_ENVIRONMENT', 'OTHER') then
    raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
  end if;

  if p_title is null or p_title ~ '[\x00-\x1F\x7F]' then
    raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
  end if;
  v_title := pg_catalog.btrim(p_title);
  if pg_catalog.char_length(v_title) not between 3 and 200 then
    raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
  end if;

  if p_description is null then
    raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
  end if;
  v_desc := pg_catalog.btrim(pg_catalog.regexp_replace(p_description, E'\r\n?', E'\n', 'g'));
  if pg_catalog.char_length(v_desc) not between 10 and 4000
     or v_desc ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]' then
    raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
  end if;

  if pg_catalog.jsonb_typeof(v_photos) <> 'array' then
    raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
  end if;
  if pg_catalog.jsonb_array_length(v_photos) > 3 then
    raise exception 'WORKER_COMPLAINT_TOO_MANY_PHOTOS' using errcode = '22023';
  end if;

  v_confidential := coalesce(p_is_confidential_to_pm, false) or (v_category = 'PROJECT_MANAGER');
  v_routing_tier := case when v_confidential then 'HR_BOD_ONLY' else 'PROJECT_AND_HR' end;

  if p_entry_id is not null then
    select e.project_id
      into v_project_id
      from public.worker_account_entry_links l
      join public.direct_entries e
        on e.entry_id = l.entry_id
       and e.deleted_at is null
       and e.voided_at is null
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
       and s.state = 'SUBMITTED'
     where l.worker_account_id = v_wa.worker_account_id
       and l.entry_id = p_entry_id
       and l.link_state = 'VERIFIED'
       and (v_wa.worker_id is null or e.worker_id = v_wa.worker_id);

    if not found then
      raise exception 'WORKER_COMPLAINT_ENTRY_INVALID' using errcode = '22023';
    end if;
  end if;

  v_fingerprint := pg_catalog.encode(
    pg_catalog.sha256(
      pg_catalog.convert_to(
        v_category || '|' || v_title || '|' || v_desc || '|'
          || coalesce(p_entry_id::text, '') || '|' || v_confidential::text,
        'UTF8'
      )
    ),
    'hex'
  );

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('worker_complaint:' || v_wa.worker_account_id::text || ':' || v_idem, 0)
  );

  select c.*
    into v_existing
    from public.worker_complaints c
   where c.worker_account_id = v_wa.worker_account_id
     and c.idempotency_key = v_idem;

  if found then
    if v_existing.request_fingerprint <> v_fingerprint then
      raise exception 'WORKER_COMPLAINT_IDEMPOTENCY_CONFLICT' using errcode = 'PT409';
    end if;
    return pg_catalog.jsonb_build_object(
      'idempotent_replay', true,
      'complaint', public.worker_portal__internal_complaint_detail_json(v_existing, 'WORKER')
    );
  end if;

  v_seq := pg_catalog.nextval('public.worker_complaint_code_seq');
  v_code := 'KN-'
    || pg_catalog.to_char(v_now at time zone 'Asia/Ho_Chi_Minh', 'YYYYMM')
    || '-'
    || pg_catalog.lpad(v_seq::text, greatest(4, pg_catalog.char_length(v_seq::text)), '0');

  insert into public.worker_complaints (
    complaint_id,
    complaint_code,
    worker_account_id,
    worker_id,
    entry_id,
    project_id,
    category,
    is_confidential_to_pm,
    routing_tier,
    title,
    description,
    status,
    version,
    idempotency_key,
    request_fingerprint,
    created_at,
    updated_at
  ) values (
    v_complaint_id,
    v_code,
    v_wa.worker_account_id,
    v_worker_id,
    p_entry_id,
    v_project_id,
    v_category,
    v_confidential,
    v_routing_tier,
    v_title,
    v_desc,
    'OPEN',
    1,
    v_idem,
    v_fingerprint,
    v_now,
    v_now
  )
  returning * into v_inserted;

  v_expected_key_re := '^(preview|production)/worker-complaints/'
    || pg_catalog.lower(v_wa.worker_account_id::text)
    || '/'
    || pg_catalog.lower(v_inserted.complaint_id::text)
    || '/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(jpg|png|webp)$';

  for v_photo in
    select elem from pg_catalog.jsonb_array_elements(v_photos) as elem
  loop
    if pg_catalog.jsonb_typeof(v_photo) <> 'object' then
      raise exception 'WORKER_COMPLAINT_PHOTO_INVALID' using errcode = '22023';
    end if;

    begin
      v_photo_id := nullif(pg_catalog.btrim(coalesce(v_photo->>'photo_id', '')), '')::uuid;
      v_sort_order := (v_photo->>'sort_order')::integer;
      v_size := (v_photo->>'size_bytes')::integer;
    exception
      when invalid_text_representation or numeric_value_out_of_range then
        raise exception 'WORKER_COMPLAINT_PHOTO_INVALID' using errcode = '22023';
    end;

    v_bucket := pg_catalog.btrim(coalesce(v_photo->>'storage_bucket', ''));
    v_key := pg_catalog.btrim(coalesce(v_photo->>'storage_key', ''));
    v_mime := pg_catalog.lower(pg_catalog.btrim(coalesce(v_photo->>'mime_type', '')));
    v_sha := pg_catalog.lower(pg_catalog.btrim(coalesce(v_photo->>'sha256', '')));

    if v_photo_id is null
       or v_sort_order is null or v_sort_order not between 1 and 3
       or v_bucket !~ '^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$'
       or v_key !~ v_expected_key_re
       or v_mime not in ('image/jpeg', 'image/png', 'image/webp')
       or v_size is null or v_size not between 1 and 10485760
       or v_sha !~ '^[0-9a-f]{64}$' then
      raise exception 'WORKER_COMPLAINT_PHOTO_INVALID' using errcode = '22023';
    end if;

    insert into public.worker_complaint_photos (
      photo_id,
      complaint_id,
      sort_order,
      storage_bucket,
      storage_key,
      mime_type,
      size_bytes,
      sha256,
      created_at
    ) values (
      v_photo_id,
      v_inserted.complaint_id,
      v_sort_order::smallint,
      v_bucket,
      v_key,
      v_mime,
      v_size,
      v_sha,
      v_now
    );
  end loop;

  return pg_catalog.jsonb_build_object(
    'idempotent_replay', false,
    'complaint', public.worker_portal__internal_complaint_detail_json(v_inserted, 'WORKER')
  );
end;
$function$;

revoke all on function public.worker_portal_create_complaint_v1(
  uuid, uuid, text, text, text, uuid, boolean, jsonb, text, uuid
) from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_create_complaint_v1(
  uuid, uuid, text, text, text, uuid, boolean, jsonb, text, uuid
) to service_role;

create or replace function public.worker_portal_get_complaint_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_complaint_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_wa public.worker_accounts%rowtype;
  v_complaint public.worker_complaints%rowtype;
begin
  v_wa := public.worker_account__internal_assert_worker_session(p_auth_subject, p_app_user_id);

  if p_complaint_id is null then
    raise exception 'WORKER_COMPLAINT_NOT_FOUND' using errcode = 'P0002';
  end if;

  select c.*
    into v_complaint
    from public.worker_complaints c
   where c.complaint_id = p_complaint_id
     and c.worker_account_id = v_wa.worker_account_id;

  if not found then
    raise exception 'WORKER_COMPLAINT_NOT_FOUND' using errcode = 'P0002';
  end if;

  return pg_catalog.jsonb_build_object(
    'complaint', public.worker_portal__internal_complaint_detail_json(v_complaint, 'WORKER')
  );
end;
$function$;

revoke all on function public.worker_portal_get_complaint_v1(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_get_complaint_v1(uuid, uuid, uuid)
  to service_role;

create or replace function public.worker_portal_add_complaint_message_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_complaint_id uuid,
  p_body text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_wa public.worker_accounts%rowtype;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_complaint public.worker_complaints%rowtype;
  v_body text;
  v_idem text;
  v_fingerprint text;
  v_existing public.worker_complaint_messages%rowtype;
  v_inserted public.worker_complaint_messages%rowtype;
begin
  v_wa := public.worker_account__internal_assert_worker_session(p_auth_subject, p_app_user_id);

  if p_idempotency_key is null then
    raise exception 'WORKER_COMPLAINT_IDEMPOTENCY_INVALID' using errcode = '22023';
  end if;
  v_idem := pg_catalog.btrim(p_idempotency_key);
  if pg_catalog.char_length(v_idem) not between 16 and 128
     or v_idem !~ '^[A-Za-z0-9._:-]+$' then
    raise exception 'WORKER_COMPLAINT_IDEMPOTENCY_INVALID' using errcode = '22023';
  end if;

  if p_body is null then
    raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
  end if;
  v_body := pg_catalog.btrim(pg_catalog.regexp_replace(p_body, E'\r\n?', E'\n', 'g'));
  if pg_catalog.char_length(v_body) not between 1 and 4000
     or v_body ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]' then
    raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
  end if;

  select c.*
    into v_complaint
    from public.worker_complaints c
   where c.complaint_id = p_complaint_id
     and c.worker_account_id = v_wa.worker_account_id
   for update;

  if not found then
    raise exception 'WORKER_COMPLAINT_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_fingerprint := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to('WORKER|PUBLIC|' || v_body, 'UTF8')),
    'hex'
  );

  select m.*
    into v_existing
    from public.worker_complaint_messages m
   where m.complaint_id = v_complaint.complaint_id
     and m.sender_kind = 'WORKER'
     and m.idempotency_key = v_idem;

  if found then
    if v_existing.request_fingerprint <> v_fingerprint then
      raise exception 'WORKER_COMPLAINT_IDEMPOTENCY_CONFLICT' using errcode = 'PT409';
    end if;
    return pg_catalog.jsonb_build_object(
      'idempotent_replay', true,
      'message', pg_catalog.jsonb_build_object(
        'message_id', v_existing.message_id,
        'sender_kind', v_existing.sender_kind,
        'sender_display_label', v_existing.sender_display_label,
        'visibility', v_existing.visibility,
        'body', v_existing.body,
        'created_at', public.project_hub__internal_iso_utc(v_existing.created_at)
      )
    );
  end if;

  if v_complaint.status not in ('OPEN', 'IN_PROGRESS') then
    raise exception 'WORKER_COMPLAINT_CLOSED' using errcode = 'PT409';
  end if;

  insert into public.worker_complaint_messages (
    complaint_id,
    sender_kind,
    sender_app_user_id,
    sender_display_label,
    visibility,
    body,
    idempotency_key,
    request_fingerprint,
    created_at
  ) values (
    v_complaint.complaint_id,
    'WORKER',
    null,
    'Bạn',
    'PUBLIC',
    v_body,
    v_idem,
    v_fingerprint,
    v_now
  )
  returning * into v_inserted;

  update public.worker_complaints
     set updated_at = v_now
   where complaint_id = v_complaint.complaint_id;

  return pg_catalog.jsonb_build_object(
    'idempotent_replay', false,
    'message', pg_catalog.jsonb_build_object(
      'message_id', v_inserted.message_id,
      'sender_kind', v_inserted.sender_kind,
      'sender_display_label', v_inserted.sender_display_label,
      'visibility', v_inserted.visibility,
      'body', v_inserted.body,
      'created_at', public.project_hub__internal_iso_utc(v_inserted.created_at)
    )
  );
end;
$function$;

revoke all on function public.worker_portal_add_complaint_message_v1(uuid, uuid, uuid, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_add_complaint_message_v1(uuid, uuid, uuid, text, text)
  to service_role;

create or replace function public.worker_portal_get_complaint_photo_meta_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_complaint_id uuid,
  p_photo_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_wa public.worker_accounts%rowtype;
  v_photo public.worker_complaint_photos%rowtype;
begin
  v_wa := public.worker_account__internal_assert_worker_session(p_auth_subject, p_app_user_id);

  select ph.*
    into v_photo
    from public.worker_complaint_photos ph
    join public.worker_complaints c
      on c.complaint_id = ph.complaint_id
   where ph.complaint_id = p_complaint_id
     and ph.photo_id = p_photo_id
     and c.worker_account_id = v_wa.worker_account_id;

  if not found then
    raise exception 'WORKER_COMPLAINT_PHOTO_NOT_FOUND' using errcode = 'P0002';
  end if;

  return pg_catalog.jsonb_build_object(
    'photo_id', v_photo.photo_id,
    'complaint_id', v_photo.complaint_id,
    'storage_bucket', v_photo.storage_bucket,
    'storage_key', v_photo.storage_key,
    'mime_type', v_photo.mime_type,
    'size_bytes', v_photo.size_bytes,
    'sha256', v_photo.sha256
  );
end;
$function$;

revoke all on function public.worker_portal_get_complaint_photo_meta_v1(uuid, uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_get_complaint_photo_meta_v1(uuid, uuid, uuid, uuid)
  to service_role;

-- =============================================================================
-- SECTION 4: Worker Portal Referrals RPCs + Public Apply V2 (service_role ONLY)
-- =============================================================================

create or replace function public.worker_portal_get_referrals_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_limit integer default 30,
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
  v_limit integer := coalesce(p_limit, 30);
  v_offset integer := coalesce(p_offset, 0);
  v_counts jsonb;
  v_total integer := 0;
  v_items jsonb := '[]'::jsonb;
  v_active_jobs jsonb := '[]'::jsonb;
begin
  v_wa := public.worker_account__internal_assert_worker_session(p_auth_subject, p_app_user_id);

  if v_limit < 0 or v_limit > 100 or v_offset < 0 or (v_limit = 0 and v_offset <> 0) then
    raise exception 'WORKER_REFERRAL_INVALID_INPUT' using errcode = '22023';
  end if;

  if v_limit = 0 then
    return pg_catalog.jsonb_build_object(
      'worker_account_id', v_wa.worker_account_id,
      'referral_code', v_wa.referral_code,
      'counts', pg_catalog.jsonb_build_object(
        'total', 0,
        'submitted', 0,
        'contacting', 0,
        'hired', 0,
        'not_eligible', 0
      ),
      'total', 0,
      'limit', 0,
      'offset', 0,
      'items', '[]'::jsonb,
      'active_jobs', '[]'::jsonb
    );
  end if;

  with my_refs as (
    select
      r.referral_id,
      r.source_mode,
      r.candidate_name,
      r.candidate_phone_masked,
      r.brief_id,
      case
        when b.brief_id is null then null
        else b.customer_name || ' — ' || ip.display_name
      end as job_title,
      r.project_id,
      prj.display_name as project_name,
      public.worker_portal__internal_derive_referral_progress(r.crm_care_cycle_id) as progress_status,
      r.note,
      r.created_at,
      r.updated_at
    from public.worker_job_referrals r
    left join public.recruitment_project_briefs b
      on b.brief_id = r.brief_id
    left join public.industrial_parks ip
      on ip.industrial_park_id = b.industrial_park_id
    left join public.direct_entry_projects prj
      on prj.project_id = r.project_id
    where r.referred_by_worker_account_id = v_wa.worker_account_id
  )
  select
    count(*)::integer,
    pg_catalog.jsonb_build_object(
      'total', count(*)::integer,
      'submitted', count(*) filter (where progress_status = 'SUBMITTED')::integer,
      'contacting', count(*) filter (where progress_status = 'CONTACTING')::integer,
      'hired', count(*) filter (where progress_status = 'HIRED')::integer,
      'not_eligible', count(*) filter (where progress_status = 'NOT_ELIGIBLE')::integer
    )
    into v_total, v_counts
    from my_refs;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'referral_id', t.referral_id,
        'source_mode', t.source_mode,
        'candidate_name', t.candidate_name,
        'candidate_phone_masked', t.candidate_phone_masked,
        'brief_id', t.brief_id,
        'job_title', t.job_title,
        'project_id', t.project_id,
        'project_name', t.project_name,
        'progress_status', t.progress_status,
        'note', t.note,
        'created_at', public.project_hub__internal_iso_utc(t.created_at),
        'updated_at', public.project_hub__internal_iso_utc(t.updated_at)
      )
      order by t.created_at desc, t.referral_id desc
    ),
    '[]'::jsonb
  )
    into v_items
    from (
      select
        r.referral_id,
        r.source_mode,
        r.candidate_name,
        r.candidate_phone_masked,
        r.brief_id,
        case
          when b.brief_id is null then null
          else b.customer_name || ' — ' || ip.display_name
        end as job_title,
        r.project_id,
        prj.display_name as project_name,
        public.worker_portal__internal_derive_referral_progress(r.crm_care_cycle_id) as progress_status,
        r.note,
        r.created_at,
        r.updated_at
      from public.worker_job_referrals r
      left join public.recruitment_project_briefs b
        on b.brief_id = r.brief_id
      left join public.industrial_parks ip
        on ip.industrial_park_id = b.industrial_park_id
      left join public.direct_entry_projects prj
        on prj.project_id = r.project_id
      where r.referred_by_worker_account_id = v_wa.worker_account_id
      order by r.created_at desc, r.referral_id desc
      limit v_limit offset v_offset
    ) t;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'brief_id', aj.brief_id,
        'public_slug', aj.public_slug,
        'job_title', aj.job_title,
        'project_id', aj.project_id,
        'project_name', aj.project_name
      )
      order by aj.updated_at desc, aj.brief_id asc
    ),
    '[]'::jsonb
  )
    into v_active_jobs
    from (
      select
        b.brief_id,
        sa.alias_slug as public_slug,
        b.customer_name || ' — ' || ip.display_name as job_title,
        b.project_id,
        coalesce(prj.display_name, b.customer_name) as project_name,
        b.updated_at
      from public.recruitment_project_briefs b
      join public.recruitment_project_brief_slug_aliases sa
        on sa.brief_id = b.brief_id
       and sa.is_canonical = true
      join public.industrial_parks ip
        on ip.industrial_park_id = b.industrial_park_id
      join public.direct_entry_projects prj
        on prj.project_id = b.project_id
      where b.status = 'PUBLISHED'
      order by b.updated_at desc, b.brief_id asc
      limit 100
    ) aj;

  return pg_catalog.jsonb_build_object(
    'worker_account_id', v_wa.worker_account_id,
    'referral_code', v_wa.referral_code,
    'counts', v_counts,
    'total', v_total,
    'limit', v_limit,
    'offset', v_offset,
    'items', v_items,
    'active_jobs', v_active_jobs
  );
end;
$function$;

revoke all on function public.worker_portal_get_referrals_v1(uuid, uuid, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_get_referrals_v1(uuid, uuid, integer, integer)
  to service_role;

create or replace function public.worker_portal_create_referral_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_candidate_name text,
  p_candidate_phone text,
  p_brief_id uuid default null,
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
  v_wa public.worker_accounts%rowtype;
  v_worker_id uuid;
  v_worker_code text := null;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_idem text;
  v_name text;
  v_phone text;
  v_phone_masked text;
  v_note text := null;
  v_brief record;
  v_project_id text := null;
  v_project_name text := null;
  v_job_title text := null;
  v_park_id uuid := null;
  v_province_id uuid := null;
  v_brief_creator uuid := null;
  v_fingerprint text;
  v_existing public.worker_job_referrals%rowtype;
  v_inserted public.worker_job_referrals%rowtype;
  v_ingested jsonb;
  v_contact_id uuid;
  v_cycle_id uuid;
begin
  v_wa := public.worker_account__internal_assert_worker_session(p_auth_subject, p_app_user_id);
  v_worker_id := coalesce(v_wa.worker_id, public.worker_portal__internal_resolve_worker_id(v_wa));

  if p_idempotency_key is null then
    raise exception 'WORKER_REFERRAL_IDEMPOTENCY_INVALID' using errcode = '22023';
  end if;
  v_idem := pg_catalog.btrim(p_idempotency_key);
  if pg_catalog.char_length(v_idem) not between 16 and 128
     or v_idem !~ '^[A-Za-z0-9._:-]+$' then
    raise exception 'WORKER_REFERRAL_IDEMPOTENCY_INVALID' using errcode = '22023';
  end if;

  if p_candidate_name is null or p_candidate_name ~ '[\x00-\x1F\x7F]' then
    raise exception 'WORKER_REFERRAL_INVALID_INPUT' using errcode = '22023';
  end if;
  v_name := pg_catalog.regexp_replace(pg_catalog.btrim(p_candidate_name), '\s+', ' ', 'g');
  if pg_catalog.char_length(v_name) not between 2 and 120 then
    raise exception 'WORKER_REFERRAL_INVALID_INPUT' using errcode = '22023';
  end if;

  v_phone := public.crm__internal_normalize_phone(p_candidate_phone);
  if v_phone is null then
    raise exception 'WORKER_REFERRAL_INVALID_INPUT' using errcode = '22023';
  end if;
  v_phone_masked := public.worker_portal__internal_mask_referral_phone(v_phone);

  if p_note is not null then
    v_note := nullif(pg_catalog.btrim(pg_catalog.regexp_replace(p_note, E'\r\n?', E'\n', 'g')), '');
    if v_note is not null and (
      pg_catalog.char_length(v_note) > 1000
      or v_note ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
    ) then
      raise exception 'WORKER_REFERRAL_INVALID_INPUT' using errcode = '22023';
    end if;
  end if;

  v_fingerprint := pg_catalog.encode(
    pg_catalog.sha256(
      pg_catalog.convert_to(
        pg_catalog.lower(v_name) || '|' || v_phone || '|'
          || coalesce(p_brief_id::text, '') || '|' || coalesce(v_note, ''),
        'UTF8'
      )
    ),
    'hex'
  );

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('worker_referral:' || v_wa.worker_account_id::text || ':' || v_phone, 0)
  );
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('worker_referral_idem:' || v_wa.worker_account_id::text || ':' || v_idem, 0)
  );

  select r.*
    into v_existing
    from public.worker_job_referrals r
   where r.referred_by_worker_account_id = v_wa.worker_account_id
     and r.idempotency_key = v_idem;

  if found then
    if v_existing.request_fingerprint <> v_fingerprint then
      raise exception 'WORKER_REFERRAL_IDEMPOTENCY_CONFLICT' using errcode = 'PT409';
    end if;
    if v_existing.brief_id is not null then
      select b.customer_name || ' — ' || ip.display_name, prj.display_name
        into v_job_title, v_project_name
        from public.recruitment_project_briefs b
        join public.industrial_parks ip on ip.industrial_park_id = b.industrial_park_id
        join public.direct_entry_projects prj on prj.project_id = b.project_id
       where b.brief_id = v_existing.brief_id;
    elsif v_existing.project_id is not null then
      select prj.display_name
        into v_project_name
        from public.direct_entry_projects prj
       where prj.project_id = v_existing.project_id;
    end if;
    return pg_catalog.jsonb_build_object(
      'idempotent_replay', true,
      'referral', pg_catalog.jsonb_build_object(
        'referral_id', v_existing.referral_id,
        'source_mode', v_existing.source_mode,
        'candidate_name', v_existing.candidate_name,
        'candidate_phone_masked', v_existing.candidate_phone_masked,
        'brief_id', v_existing.brief_id,
        'job_title', v_job_title,
        'project_id', v_existing.project_id,
        'project_name', v_project_name,
        'progress_status', public.worker_portal__internal_derive_referral_progress(v_existing.crm_care_cycle_id),
        'note', v_existing.note,
        'created_at', public.project_hub__internal_iso_utc(v_existing.created_at),
        'updated_at', public.project_hub__internal_iso_utc(v_existing.updated_at)
      )
    );
  end if;

  if p_brief_id is not null then
    select b.brief_id, b.status, b.project_id, b.industrial_park_id, b.created_by_app_user_id,
           b.customer_name, ip.province_id, ip.display_name as park_name, prj.display_name as proj_name
      into v_brief
      from public.recruitment_project_briefs b
      join public.industrial_parks ip
        on ip.industrial_park_id = b.industrial_park_id
      join public.direct_entry_projects prj
        on prj.project_id = b.project_id
     where b.brief_id = p_brief_id
       for share of b;

    if not found or v_brief.status <> 'PUBLISHED' then
      raise exception 'WORKER_REFERRAL_INVALID_INPUT' using errcode = '22023';
    end if;
    v_project_id := v_brief.project_id;
    v_project_name := v_brief.proj_name;
    v_job_title := v_brief.customer_name || ' — ' || v_brief.park_name;
    v_park_id := v_brief.industrial_park_id;
    v_province_id := v_brief.province_id;
    v_brief_creator := v_brief.created_by_app_user_id;
  end if;

  if public.worker_portal__internal_worker_matches_phone(v_wa.worker_account_id, v_worker_id, v_phone) then
    raise exception 'WORKER_REFERRAL_SELF_FORBIDDEN' using errcode = '22023';
  end if;

  if exists (
    select 1
      from public.worker_job_referrals r
     where r.referred_by_worker_account_id = v_wa.worker_account_id
       and r.candidate_phone_normalized = v_phone
       and r.created_at >= v_now - interval '30 days'
  ) then
    raise exception 'WORKER_REFERRAL_DUPLICATE_ACTIVE' using errcode = 'PT409';
  end if;

  if v_worker_id is not null then
    select wp.worker_code
      into v_worker_code
      from public.worker_profiles wp
     where wp.worker_id = v_worker_id;
  end if;

  insert into public.worker_job_referrals (
    referred_by_worker_account_id,
    referred_by_worker_id,
    source_mode,
    referral_code_used,
    candidate_name,
    candidate_phone_normalized,
    candidate_phone_masked,
    brief_id,
    project_id,
    note,
    idempotency_key,
    request_fingerprint,
    created_at,
    updated_at
  ) values (
    v_wa.worker_account_id,
    v_worker_id,
    'DIRECT_FORM',
    v_wa.referral_code,
    v_name,
    v_phone,
    v_phone_masked,
    p_brief_id,
    v_project_id,
    v_note,
    v_idem,
    v_fingerprint,
    v_now,
    v_now
  )
  returning * into v_inserted;

  v_ingested := public.crm__internal_ingest_lead(
    p_source_channel => 'WEB_PORTAL',
    p_idempotency_source_key => 'worker_referral:' || v_inserted.referral_id::text,
    p_full_name => v_name,
    p_phone => v_phone,
    p_brief_id => p_brief_id,
    p_desired_project_id => v_project_id,
    p_desired_industrial_park_id => v_park_id,
    p_desired_province_id => v_province_id,
    p_demand_note => v_note,
    p_raw_context => pg_catalog.jsonb_build_object(
      'referral_id', v_inserted.referral_id,
      'referral_source_mode', 'DIRECT_FORM',
      'referral_code_used', v_wa.referral_code,
      'referred_by_worker_account_id', v_wa.worker_account_id,
      'referred_by_worker_id', v_worker_id,
      'referred_by_worker_code', v_worker_code,
      'referred_by_display_name', v_wa.display_name,
      'referral_note', v_note
    ),
    p_captured_at => v_now
  );

  v_contact_id := (v_ingested->>'contact_id')::uuid;
  v_cycle_id := (v_ingested->>'care_cycle_id')::uuid;

  update public.worker_job_referrals
     set crm_contact_id = v_contact_id,
         crm_care_cycle_id = v_cycle_id,
         updated_at = v_now
   where referral_id = v_inserted.referral_id
   returning * into v_inserted;

  perform public.worker_portal__internal_route_referral_crm_cycle(
    v_ingested,
    v_project_id,
    p_brief_id,
    v_brief_creator,
    v_inserted.referral_id,
    null,
    v_now
  );

  return pg_catalog.jsonb_build_object(
    'idempotent_replay', false,
    'referral', pg_catalog.jsonb_build_object(
      'referral_id', v_inserted.referral_id,
      'source_mode', v_inserted.source_mode,
      'candidate_name', v_inserted.candidate_name,
      'candidate_phone_masked', v_inserted.candidate_phone_masked,
      'brief_id', v_inserted.brief_id,
      'job_title', v_job_title,
      'project_id', v_inserted.project_id,
      'project_name', v_project_name,
      'progress_status', public.worker_portal__internal_derive_referral_progress(v_inserted.crm_care_cycle_id),
      'note', v_inserted.note,
      'created_at', public.project_hub__internal_iso_utc(v_inserted.created_at),
      'updated_at', public.project_hub__internal_iso_utc(v_inserted.updated_at)
    )
  );
end;
$function$;

revoke all on function public.worker_portal_create_referral_v1(uuid, uuid, text, text, uuid, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_create_referral_v1(uuid, uuid, text, text, uuid, text, text)
  to service_role;

-- Public Portal Apply V2 with fail-open referral link attribution; V1 delegates to V2
create or replace function public.recruitment_post_public_portal_apply_v2(
  p_slug_or_code text,
  p_applicant_name text,
  p_applicant_phone text,
  p_idempotency_key text,
  p_ref_code text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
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
  v_ingested jsonb;
  v_now timestamptz;
  v_ref_code text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_ref_code, ''))), '');
  v_ref_wa public.worker_accounts%rowtype;
  v_ref_worker_id uuid := null;
  v_ref_worker_code text := null;
  v_ref_valid boolean := false;
  v_referral_id uuid := null;
  v_raw_context jsonb := '{}'::jsonb;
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

  -- Mark read_at = now() immediately so publisher personal bell is silenced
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
    v_now := coalesce(v_inserted.submitted_at, pg_catalog.clock_timestamp());

    -- Fail-open referral attribution: invalid/locked/self/30d-duplicate ref_code is silently ignored
    if v_ref_code is not null and v_ref_code ~ '^GT-[23456789ABCDEFGHJKMNPQRSTVWXYZ]{8}$' then
      select wa.*
        into v_ref_wa
        from public.worker_accounts wa
        join public.direct_entry_app_users u
          on u.app_user_id = wa.app_user_id
       where wa.referral_code = v_ref_code
         and wa.account_state = 'ACTIVE'
         and u.enabled = true;

      if found then
        perform pg_catalog.pg_advisory_xact_lock(
          pg_catalog.hashtextextended('worker_referral:' || v_ref_wa.worker_account_id::text || ':' || v_phone, 0)
        );
        v_ref_worker_id := coalesce(v_ref_wa.worker_id, public.worker_portal__internal_resolve_worker_id(v_ref_wa));
        if not public.worker_portal__internal_worker_matches_phone(v_ref_wa.worker_account_id, v_ref_worker_id, v_phone)
           and not exists (
             select 1
               from public.worker_job_referrals r
              where r.referred_by_worker_account_id = v_ref_wa.worker_account_id
                and r.candidate_phone_normalized = v_phone
                and r.created_at >= v_now - interval '30 days'
           ) then
          v_ref_valid := true;
          v_referral_id := gen_random_uuid();
          if v_ref_worker_id is not null then
            select wp.worker_code
              into v_ref_worker_code
              from public.worker_profiles wp
             where wp.worker_id = v_ref_worker_id;
          end if;
          v_raw_context := pg_catalog.jsonb_build_object(
            'referral_id', v_referral_id,
            'referral_source_mode', 'REFERRAL_LINK',
            'referral_code_used', v_ref_wa.referral_code,
            'referred_by_worker_account_id', v_ref_wa.worker_account_id,
            'referred_by_worker_id', v_ref_worker_id,
            'referred_by_worker_code', v_ref_worker_code,
            'referred_by_display_name', v_ref_wa.display_name
          );
        end if;
      end if;
    end if;

    v_ingested := public.crm__internal_ingest_lead(
      p_source_channel => 'WEB_PORTAL',
      p_idempotency_source_key => 'web_apply:' || v_inserted.application_id::text,
      p_full_name => v_name,
      p_phone => v_phone,
      p_brief_id => v_brief_id,
      p_application_id => v_inserted.application_id,
      p_desired_project_id => v_brief.project_id,
      p_desired_industrial_park_id => v_brief.industrial_park_id,
      p_desired_province_id => v_brief.province_id,
      p_raw_context => v_raw_context,
      p_captured_at => v_now
    );

    if v_ref_valid then
      insert into public.worker_job_referrals (
        referral_id,
        referred_by_worker_account_id,
        referred_by_worker_id,
        source_mode,
        referral_code_used,
        candidate_name,
        candidate_phone_normalized,
        candidate_phone_masked,
        brief_id,
        project_id,
        note,
        application_id,
        crm_contact_id,
        crm_care_cycle_id,
        idempotency_key,
        request_fingerprint,
        created_at,
        updated_at
      ) values (
        v_referral_id,
        v_ref_wa.worker_account_id,
        v_ref_worker_id,
        'REFERRAL_LINK',
        v_ref_wa.referral_code,
        v_name,
        v_phone,
        public.worker_portal__internal_mask_referral_phone(v_phone),
        v_brief_id,
        v_brief.project_id,
        null,
        v_inserted.application_id,
        (v_ingested->>'contact_id')::uuid,
        (v_ingested->>'care_cycle_id')::uuid,
        'reflink:' || v_inserted.application_id::text,
        v_fingerprint,
        v_now,
        v_now
      )
      on conflict (application_id) do nothing;
    end if;

    perform public.worker_portal__internal_route_referral_crm_cycle(
      v_ingested,
      v_brief.project_id,
      v_brief_id,
      v_brief.created_by_app_user_id,
      v_referral_id,
      v_inserted.application_id,
      v_now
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
$function$;

revoke all on function public.recruitment_post_public_portal_apply_v2(text, text, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.recruitment_post_public_portal_apply_v2(text, text, text, text, text)
  to service_role;

create or replace function public.recruitment_post_public_portal_apply_v1(
  p_slug_or_code text,
  p_applicant_name text,
  p_applicant_phone text,
  p_idempotency_key text
)
returns jsonb
language sql
volatile
security definer
set search_path = pg_catalog, public
as $function$
  select public.recruitment_post_public_portal_apply_v2(
    p_slug_or_code,
    p_applicant_name,
    p_applicant_phone,
    p_idempotency_key,
    null
  );
$function$;

revoke all on function public.recruitment_post_public_portal_apply_v1(text, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.recruitment_post_public_portal_apply_v1(text, text, text, text)
  to service_role;

-- =============================================================================
-- SECTION 5: Internal BI Complaints & Referrals RPCs (service_role EXECUTE ONLY)
-- =============================================================================

create or replace function public.worker_portal_bi_get_complaints_access_v1(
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
begin
  v_access := public.worker_portal__internal_resolve_bi_actor_access(p_auth_subject, p_app_user_id);
  return pg_catalog.jsonb_build_object(
    'can_view', (v_access->'can_view'),
    'can_manage', (v_access->'can_manage'),
    'can_view_hr_bod_only', (v_access->'can_view_hr_bod_only'),
    'can_escalate_to_hr_bod', (v_access->'can_escalate_to_hr_bod'),
    'can_view_referrals', (v_access->'can_view_referrals'),
    'managed_project_ids', (v_access->'managed_project_ids')
  );
end;
$function$;

revoke all on function public.worker_portal_bi_get_complaints_access_v1(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_bi_get_complaints_access_v1(uuid, uuid)
  to service_role;

create or replace function public.worker_portal_bi_list_complaints_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_status text default null,
  p_category text default null,
  p_project_id text default null,
  p_routing_tier text default null,
  p_search text default null,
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
  v_access jsonb;
  v_can_view boolean;
  v_can_view_hr_bod_only boolean;
  v_managed_projects text[];
  v_status text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_status, ''))), '');
  v_category text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_category, ''))), '');
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_routing_tier text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_routing_tier, ''))), '');
  v_search text := nullif(pg_catalog.btrim(coalesce(p_search, '')), '');
  v_search_like text := null;
  v_limit integer := coalesce(p_limit, 20);
  v_offset integer := coalesce(p_offset, 0);
  v_counts jsonb;
  v_total integer := 0;
  v_items jsonb := '[]'::jsonb;
begin
  v_access := public.worker_portal__internal_resolve_bi_actor_access(p_auth_subject, p_app_user_id);
  v_can_view := coalesce((v_access->>'can_view')::boolean, false);
  v_can_view_hr_bod_only := coalesce((v_access->>'can_view_hr_bod_only')::boolean, false);
  v_managed_projects := coalesce(
    array(select pg_catalog.jsonb_array_elements_text(v_access->'managed_project_ids')),
    array[]::text[]
  );

  if not v_can_view then
    raise exception 'WORKER_COMPLAINT_FORBIDDEN' using errcode = '42501';
  end if;

  if v_status is not null and v_status not in ('OPEN', 'IN_PROGRESS', 'RESOLVED', 'REJECTED') then
    raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
  end if;
  if v_category is not null and v_category not in ('ATTENDANCE', 'PAYROLL_ADVANCE', 'PROJECT_MANAGER', 'WORKPLACE_ENVIRONMENT', 'OTHER') then
    raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
  end if;
  if v_routing_tier is not null and v_routing_tier not in ('PROJECT_AND_HR', 'HR_BOD_ONLY') then
    raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
  end if;
  if v_limit < 1 or v_limit > 100 or v_offset < 0 then
    raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
  end if;
  if v_search is not null then
    v_search_like := '%' || pg_catalog.replace(
      pg_catalog.replace(
        pg_catalog.replace(v_search, '\', '\\'),
        '%', '\%'
      ),
      '_', '\_'
    ) || '%';
  end if;

  select pg_catalog.jsonb_build_object(
    'total', count(*)::integer,
    'open', count(*) filter (where c.status = 'OPEN')::integer,
    'in_progress', count(*) filter (where c.status = 'IN_PROGRESS')::integer,
    'resolved', count(*) filter (where c.status = 'RESOLVED')::integer,
    'rejected', count(*) filter (where c.status = 'REJECTED')::integer
  )
    into v_counts
    from public.worker_complaints c
   where (
     v_can_view_hr_bod_only
     or (c.routing_tier = 'PROJECT_AND_HR' and c.project_id = any(v_managed_projects))
   );

  select count(*)::integer
    into v_total
    from public.worker_complaints c
    join public.worker_accounts wa
      on wa.worker_account_id = c.worker_account_id
    left join public.worker_profiles wp
      on wp.worker_id = c.worker_id
    left join public.direct_entry_projects prj
      on prj.project_id = c.project_id
   where (
     v_can_view_hr_bod_only
     or (c.routing_tier = 'PROJECT_AND_HR' and c.project_id = any(v_managed_projects))
   )
     and (v_status is null or c.status = v_status)
     and (v_category is null or c.category = v_category)
     and (v_project_id is null or c.project_id = v_project_id)
     and (v_routing_tier is null or c.routing_tier = v_routing_tier)
     and (
       v_search_like is null
       or c.complaint_code ilike v_search_like escape '\'
       or c.title ilike v_search_like escape '\'
       or wa.display_name ilike v_search_like escape '\'
       or coalesce(wp.worker_code, '') ilike v_search_like escape '\'
       or coalesce(prj.display_name, '') ilike v_search_like escape '\'
     );

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'complaint_id', t.complaint_id,
        'complaint_code', t.complaint_code,
        'worker_account_id', t.worker_account_id,
        'worker_id', t.worker_id,
        'worker_display_name', t.worker_display_name,
        'worker_code', t.worker_code,
        'cccd_masked', t.cccd_masked,
        'category', t.category,
        'is_confidential_to_pm', t.is_confidential_to_pm,
        'routing_tier', t.routing_tier,
        'title', t.title,
        'status', t.status,
        'entry_id', t.entry_id,
        'project_id', t.project_id,
        'project_name', t.project_name,
        'photo_count', t.photo_count,
        'message_count', t.message_count,
        'internal_message_count', t.internal_message_count,
        'resolution_summary', t.resolution_summary,
        'assigned_app_user_id', t.assigned_app_user_id,
        'version', t.version,
        'created_at', public.project_hub__internal_iso_utc(t.created_at),
        'updated_at', public.project_hub__internal_iso_utc(t.updated_at),
        'resolved_at', public.project_hub__internal_iso_utc(t.resolved_at)
      )
      order by t.created_at desc, t.complaint_id desc
    ),
    '[]'::jsonb
  )
    into v_items
    from (
      select
        c.complaint_id,
        c.complaint_code,
        c.worker_account_id,
        c.worker_id,
        wa.display_name as worker_display_name,
        wp.worker_code,
        '********' || wa.cccd_last4 as cccd_masked,
        c.category,
        c.is_confidential_to_pm,
        c.routing_tier,
        c.title,
        c.status,
        c.entry_id,
        c.project_id,
        prj.display_name as project_name,
        (
          select count(*)::integer
            from public.worker_complaint_photos ph
           where ph.complaint_id = c.complaint_id
        ) as photo_count,
        (
          select count(*)::integer
            from public.worker_complaint_messages m
           where m.complaint_id = c.complaint_id
             and m.visibility = 'PUBLIC'
        ) as message_count,
        (
          select count(*)::integer
            from public.worker_complaint_messages m
           where m.complaint_id = c.complaint_id
             and m.visibility = 'INTERNAL_ONLY'
        ) as internal_message_count,
        c.resolution_summary,
        c.assigned_app_user_id,
        c.version,
        c.created_at,
        c.updated_at,
        c.resolved_at
      from public.worker_complaints c
      join public.worker_accounts wa
        on wa.worker_account_id = c.worker_account_id
      left join public.worker_profiles wp
        on wp.worker_id = c.worker_id
      left join public.direct_entry_projects prj
        on prj.project_id = c.project_id
     where (
       v_can_view_hr_bod_only
       or (c.routing_tier = 'PROJECT_AND_HR' and c.project_id = any(v_managed_projects))
     )
       and (v_status is null or c.status = v_status)
       and (v_category is null or c.category = v_category)
       and (v_project_id is null or c.project_id = v_project_id)
       and (v_routing_tier is null or c.routing_tier = v_routing_tier)
       and (
         v_search_like is null
         or c.complaint_code ilike v_search_like escape '\'
         or c.title ilike v_search_like escape '\'
         or wa.display_name ilike v_search_like escape '\'
         or coalesce(wp.worker_code, '') ilike v_search_like escape '\'
         or coalesce(prj.display_name, '') ilike v_search_like escape '\'
       )
     order by c.created_at desc, c.complaint_id desc
     limit v_limit offset v_offset
    ) t;

  return pg_catalog.jsonb_build_object(
    'total', v_total,
    'limit', v_limit,
    'offset', v_offset,
    'counts', v_counts,
    'items', v_items,
    'access', pg_catalog.jsonb_build_object(
      'can_view', (v_access->'can_view'),
      'can_manage', (v_access->'can_manage'),
      'can_view_hr_bod_only', (v_access->'can_view_hr_bod_only'),
      'can_escalate_to_hr_bod', (v_access->'can_escalate_to_hr_bod'),
      'can_view_referrals', (v_access->'can_view_referrals'),
      'managed_project_ids', (v_access->'managed_project_ids')
    )
  );
end;
$function$;

revoke all on function public.worker_portal_bi_list_complaints_v1(
  uuid, uuid, text, text, text, text, text, integer, integer
) from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_bi_list_complaints_v1(
  uuid, uuid, text, text, text, text, text, integer, integer
) to service_role;

create or replace function public.worker_portal_bi_get_complaint_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_complaint_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_can_view boolean;
  v_can_manage boolean;
  v_can_view_hr_bod_only boolean;
  v_can_escalate boolean;
  v_managed_projects text[];
  v_complaint public.worker_complaints%rowtype;
  v_detail jsonb;
begin
  v_access := public.worker_portal__internal_resolve_bi_actor_access(p_auth_subject, p_app_user_id);
  v_can_view := coalesce((v_access->>'can_view')::boolean, false);
  v_can_manage := coalesce((v_access->>'can_manage')::boolean, false);
  v_can_view_hr_bod_only := coalesce((v_access->>'can_view_hr_bod_only')::boolean, false);
  v_can_escalate := coalesce((v_access->>'can_escalate_to_hr_bod')::boolean, false);
  v_managed_projects := coalesce(
    array(select pg_catalog.jsonb_array_elements_text(v_access->'managed_project_ids')),
    array[]::text[]
  );

  if not v_can_view then
    raise exception 'WORKER_COMPLAINT_FORBIDDEN' using errcode = '42501';
  end if;

  select c.*
    into v_complaint
    from public.worker_complaints c
   where c.complaint_id = p_complaint_id;

  if not found then
    raise exception 'WORKER_COMPLAINT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if not v_can_view_hr_bod_only
     and (
       v_complaint.routing_tier <> 'PROJECT_AND_HR'
       or v_complaint.project_id is null
       or not (v_complaint.project_id = any(v_managed_projects))
     ) then
    raise exception 'WORKER_COMPLAINT_FORBIDDEN' using errcode = '42501';
  end if;

  v_detail := public.worker_portal__internal_complaint_detail_json(v_complaint, 'STAFF')
    || pg_catalog.jsonb_build_object(
      'can_escalate_to_hr_bod', (v_can_escalate and v_complaint.routing_tier <> 'HR_BOD_ONLY'),
      'can_update_status', v_can_manage
    );

  return pg_catalog.jsonb_build_object(
    'complaint', v_detail,
    'access', pg_catalog.jsonb_build_object(
      'can_view', (v_access->'can_view'),
      'can_manage', (v_access->'can_manage'),
      'can_view_hr_bod_only', (v_access->'can_view_hr_bod_only'),
      'can_escalate_to_hr_bod', (v_access->'can_escalate_to_hr_bod'),
      'can_view_referrals', (v_access->'can_view_referrals'),
      'managed_project_ids', (v_access->'managed_project_ids')
    )
  );
end;
$function$;

revoke all on function public.worker_portal_bi_get_complaint_v1(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_bi_get_complaint_v1(uuid, uuid, uuid)
  to service_role;

create or replace function public.worker_portal_bi_update_complaint_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_complaint_id uuid,
  p_expected_version integer,
  p_status text default null,
  p_resolution_summary text default null,
  p_escalate_to_hr_bod boolean default false,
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
  v_can_view_hr_bod_only boolean;
  v_can_escalate boolean;
  v_managed_projects text[];
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_complaint public.worker_complaints%rowtype;
  v_updated public.worker_complaints%rowtype;
  v_status text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_status, ''))), '');
  v_summary text := null;
  v_has_summary boolean := (p_resolution_summary is not null);
  v_escalate boolean := coalesce(p_escalate_to_hr_bod, false);
  v_idem text := nullif(pg_catalog.btrim(coalesce(p_idempotency_key, '')), '');
  v_fingerprint text;
  v_next_status text;
  v_next_summary text;
  v_next_routing text;
  v_next_conf boolean;
begin
  v_access := public.worker_portal__internal_resolve_bi_actor_access(p_auth_subject, p_app_user_id);
  v_can_manage := coalesce((v_access->>'can_manage')::boolean, false);
  v_can_view_hr_bod_only := coalesce((v_access->>'can_view_hr_bod_only')::boolean, false);
  v_can_escalate := coalesce((v_access->>'can_escalate_to_hr_bod')::boolean, false);
  v_managed_projects := coalesce(
    array(select pg_catalog.jsonb_array_elements_text(v_access->'managed_project_ids')),
    array[]::text[]
  );

  if not v_can_manage then
    raise exception 'WORKER_COMPLAINT_FORBIDDEN' using errcode = '42501';
  end if;

  if v_idem is not null and (
    pg_catalog.char_length(v_idem) not between 16 and 128
    or v_idem !~ '^[A-Za-z0-9._:-]+$'
  ) then
    raise exception 'WORKER_COMPLAINT_IDEMPOTENCY_INVALID' using errcode = '22023';
  end if;

  if v_status is not null and v_status not in ('OPEN', 'IN_PROGRESS', 'RESOLVED', 'REJECTED') then
    raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
  end if;

  if v_has_summary then
    v_summary := nullif(pg_catalog.btrim(pg_catalog.regexp_replace(p_resolution_summary, E'\r\n?', E'\n', 'g')), '');
    if v_summary is not null and (
      pg_catalog.char_length(v_summary) > 2000
      or v_summary ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
    ) then
      raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
    end if;
  end if;

  if v_status is null and not v_has_summary and not v_escalate then
    raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
  end if;

  if v_escalate and not v_can_escalate then
    raise exception 'WORKER_COMPLAINT_FORBIDDEN' using errcode = '42501';
  end if;

  select c.*
    into v_complaint
    from public.worker_complaints c
   where c.complaint_id = p_complaint_id
   for update;

  if not found then
    raise exception 'WORKER_COMPLAINT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if not v_can_view_hr_bod_only
     and (
       v_complaint.routing_tier <> 'PROJECT_AND_HR'
       or v_complaint.project_id is null
       or not (v_complaint.project_id = any(v_managed_projects))
     ) then
    raise exception 'WORKER_COMPLAINT_FORBIDDEN' using errcode = '42501';
  end if;

  v_fingerprint := pg_catalog.encode(
    pg_catalog.sha256(
      pg_catalog.convert_to(
        coalesce(p_expected_version::text, '') || '|' || coalesce(v_status, '') || '|'
          || v_has_summary::text || ':' || coalesce(v_summary, '') || '|' || v_escalate::text,
        'UTF8'
      )
    ),
    'hex'
  );

  if v_idem is not null and v_complaint.last_update_idempotency_key = v_idem then
    if v_complaint.last_update_fingerprint <> v_fingerprint then
      raise exception 'WORKER_COMPLAINT_IDEMPOTENCY_CONFLICT' using errcode = 'PT409';
    end if;
    return pg_catalog.jsonb_build_object(
      'complaint', public.worker_portal__internal_complaint_detail_json(v_complaint, 'STAFF')
        || pg_catalog.jsonb_build_object(
          'can_escalate_to_hr_bod', (v_can_escalate and v_complaint.routing_tier <> 'HR_BOD_ONLY'),
          'can_update_status', v_can_manage
        )
    );
  end if;

  if p_expected_version is null or p_expected_version <> v_complaint.version then
    raise exception 'WORKER_COMPLAINT_VERSION_CONFLICT' using errcode = 'PT409';
  end if;

  v_next_status := coalesce(v_status, v_complaint.status);
  v_next_summary := case when v_has_summary then v_summary else v_complaint.resolution_summary end;
  v_next_routing := case when v_escalate then 'HR_BOD_ONLY' else v_complaint.routing_tier end;
  v_next_conf := case when v_escalate then true else v_complaint.is_confidential_to_pm end;

  update public.worker_complaints c
     set status = v_next_status,
         resolution_summary = v_next_summary,
         routing_tier = v_next_routing,
         is_confidential_to_pm = v_next_conf,
         assigned_app_user_id = coalesce(c.assigned_app_user_id, p_app_user_id),
         resolved_at = case
           when v_next_status in ('RESOLVED', 'REJECTED') then coalesce(c.resolved_at, v_now)
           else null
         end,
         resolved_by_app_user_id = case
           when v_next_status in ('RESOLVED', 'REJECTED') then coalesce(c.resolved_by_app_user_id, p_app_user_id)
           else null
         end,
         escalated_at = case
           when v_escalate then coalesce(c.escalated_at, v_now)
           else c.escalated_at
         end,
         escalated_by_app_user_id = case
           when v_escalate then coalesce(c.escalated_by_app_user_id, p_app_user_id)
           else c.escalated_by_app_user_id
         end,
         version = c.version + 1,
         last_update_idempotency_key = coalesce(v_idem, c.last_update_idempotency_key),
         last_update_fingerprint = case when v_idem is not null then v_fingerprint else c.last_update_fingerprint end,
         updated_at = v_now
   where c.complaint_id = v_complaint.complaint_id
   returning * into v_updated;

  return pg_catalog.jsonb_build_object(
    'complaint', public.worker_portal__internal_complaint_detail_json(v_updated, 'STAFF')
      || pg_catalog.jsonb_build_object(
        'can_escalate_to_hr_bod', (v_can_escalate and v_updated.routing_tier <> 'HR_BOD_ONLY'),
        'can_update_status', v_can_manage
      )
  );
end;
$function$;

revoke all on function public.worker_portal_bi_update_complaint_v1(
  uuid, uuid, uuid, integer, text, text, boolean, text
) from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_bi_update_complaint_v1(
  uuid, uuid, uuid, integer, text, text, boolean, text
) to service_role;

create or replace function public.worker_portal_bi_add_complaint_message_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_complaint_id uuid,
  p_body text,
  p_visibility text default 'PUBLIC',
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
  v_can_view_hr_bod_only boolean;
  v_managed_projects text[];
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_complaint public.worker_complaints%rowtype;
  v_body text;
  v_vis text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_visibility, 'PUBLIC')));
  v_idem text;
  v_label text;
  v_fingerprint text;
  v_existing public.worker_complaint_messages%rowtype;
  v_inserted public.worker_complaint_messages%rowtype;
begin
  v_access := public.worker_portal__internal_resolve_bi_actor_access(p_auth_subject, p_app_user_id);
  v_can_manage := coalesce((v_access->>'can_manage')::boolean, false);
  v_can_view_hr_bod_only := coalesce((v_access->>'can_view_hr_bod_only')::boolean, false);
  v_managed_projects := coalesce(
    array(select pg_catalog.jsonb_array_elements_text(v_access->'managed_project_ids')),
    array[]::text[]
  );

  if not v_can_manage then
    raise exception 'WORKER_COMPLAINT_FORBIDDEN' using errcode = '42501';
  end if;

  if v_vis not in ('PUBLIC', 'INTERNAL_ONLY') then
    raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
  end if;

  if p_body is null then
    raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
  end if;
  v_body := pg_catalog.btrim(pg_catalog.regexp_replace(p_body, E'\r\n?', E'\n', 'g'));
  if pg_catalog.char_length(v_body) not between 1 and 4000
     or v_body ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]' then
    raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
  end if;

  if p_idempotency_key is null or pg_catalog.btrim(p_idempotency_key) = '' then
    v_idem := 'staff-msg:' || gen_random_uuid()::text;
  else
    v_idem := pg_catalog.btrim(p_idempotency_key);
    if pg_catalog.char_length(v_idem) not between 16 and 128
       or v_idem !~ '^[A-Za-z0-9._:-]+$' then
      raise exception 'WORKER_COMPLAINT_IDEMPOTENCY_INVALID' using errcode = '22023';
    end if;
  end if;

  select c.*
    into v_complaint
    from public.worker_complaints c
   where c.complaint_id = p_complaint_id
   for update;

  if not found then
    raise exception 'WORKER_COMPLAINT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if not v_can_view_hr_bod_only
     and (
       v_complaint.routing_tier <> 'PROJECT_AND_HR'
       or v_complaint.project_id is null
       or not (v_complaint.project_id = any(v_managed_projects))
     ) then
    raise exception 'WORKER_COMPLAINT_FORBIDDEN' using errcode = '42501';
  end if;

  v_label := case
    when v_can_view_hr_bod_only then 'Nhân sự / Ban Quản trị'
    else 'Quản lý dự án'
  end;

  v_fingerprint := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to('STAFF|' || p_app_user_id::text || '|' || v_vis || '|' || v_body, 'UTF8')),
    'hex'
  );

  select m.*
    into v_existing
    from public.worker_complaint_messages m
   where m.complaint_id = v_complaint.complaint_id
     and m.sender_kind = 'STAFF'
     and m.idempotency_key = v_idem;

  if found then
    if v_existing.request_fingerprint <> v_fingerprint then
      raise exception 'WORKER_COMPLAINT_IDEMPOTENCY_CONFLICT' using errcode = 'PT409';
    end if;
    return pg_catalog.jsonb_build_object(
      'idempotent_replay', true,
      'message', pg_catalog.jsonb_build_object(
        'message_id', v_existing.message_id,
        'sender_kind', v_existing.sender_kind,
        'sender_app_user_id', v_existing.sender_app_user_id,
        'sender_display_label', v_existing.sender_display_label,
        'visibility', v_existing.visibility,
        'body', v_existing.body,
        'created_at', public.project_hub__internal_iso_utc(v_existing.created_at)
      )
    );
  end if;

  insert into public.worker_complaint_messages (
    complaint_id,
    sender_kind,
    sender_app_user_id,
    sender_display_label,
    visibility,
    body,
    idempotency_key,
    request_fingerprint,
    created_at
  ) values (
    v_complaint.complaint_id,
    'STAFF',
    p_app_user_id,
    v_label,
    v_vis,
    v_body,
    v_idem,
    v_fingerprint,
    v_now
  )
  returning * into v_inserted;

  update public.worker_complaints
     set updated_at = v_now
   where complaint_id = v_complaint.complaint_id;

  return pg_catalog.jsonb_build_object(
    'idempotent_replay', false,
    'message', pg_catalog.jsonb_build_object(
      'message_id', v_inserted.message_id,
      'sender_kind', v_inserted.sender_kind,
      'sender_app_user_id', v_inserted.sender_app_user_id,
      'sender_display_label', v_inserted.sender_display_label,
      'visibility', v_inserted.visibility,
      'body', v_inserted.body,
      'created_at', public.project_hub__internal_iso_utc(v_inserted.created_at)
    )
  );
end;
$function$;

revoke all on function public.worker_portal_bi_add_complaint_message_v1(uuid, uuid, uuid, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_bi_add_complaint_message_v1(uuid, uuid, uuid, text, text, text)
  to service_role;

create or replace function public.worker_portal_bi_get_complaint_photo_meta_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_complaint_id uuid,
  p_photo_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_can_view boolean;
  v_can_view_hr_bod_only boolean;
  v_managed_projects text[];
  v_complaint public.worker_complaints%rowtype;
  v_photo public.worker_complaint_photos%rowtype;
begin
  v_access := public.worker_portal__internal_resolve_bi_actor_access(p_auth_subject, p_app_user_id);
  v_can_view := coalesce((v_access->>'can_view')::boolean, false);
  v_can_view_hr_bod_only := coalesce((v_access->>'can_view_hr_bod_only')::boolean, false);
  v_managed_projects := coalesce(
    array(select pg_catalog.jsonb_array_elements_text(v_access->'managed_project_ids')),
    array[]::text[]
  );

  if not v_can_view then
    raise exception 'WORKER_COMPLAINT_FORBIDDEN' using errcode = '42501';
  end if;

  select c.*
    into v_complaint
    from public.worker_complaints c
   where c.complaint_id = p_complaint_id;

  if not found then
    raise exception 'WORKER_COMPLAINT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if not v_can_view_hr_bod_only
     and (
       v_complaint.routing_tier <> 'PROJECT_AND_HR'
       or v_complaint.project_id is null
       or not (v_complaint.project_id = any(v_managed_projects))
     ) then
    raise exception 'WORKER_COMPLAINT_FORBIDDEN' using errcode = '42501';
  end if;

  select ph.*
    into v_photo
    from public.worker_complaint_photos ph
   where ph.complaint_id = v_complaint.complaint_id
     and ph.photo_id = p_photo_id;

  if not found then
    raise exception 'WORKER_COMPLAINT_PHOTO_NOT_FOUND' using errcode = 'P0002';
  end if;

  return pg_catalog.jsonb_build_object(
    'photo_id', v_photo.photo_id,
    'complaint_id', v_photo.complaint_id,
    'storage_bucket', v_photo.storage_bucket,
    'storage_key', v_photo.storage_key,
    'mime_type', v_photo.mime_type,
    'size_bytes', v_photo.size_bytes,
    'sha256', v_photo.sha256
  );
end;
$function$;

revoke all on function public.worker_portal_bi_get_complaint_photo_meta_v1(uuid, uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_bi_get_complaint_photo_meta_v1(uuid, uuid, uuid, uuid)
  to service_role;

create or replace function public.worker_portal_bi_list_referrals_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_status text default null,
  p_source_mode text default null,
  p_project_id text default null,
  p_search text default null,
  p_limit integer default 30,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_can_view_referrals boolean;
  v_status text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_status, ''))), '');
  v_source_mode text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_source_mode, ''))), '');
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_search text := nullif(pg_catalog.btrim(coalesce(p_search, '')), '');
  v_search_like text := null;
  v_limit integer := coalesce(p_limit, 30);
  v_offset integer := coalesce(p_offset, 0);
  v_counts jsonb;
  v_total integer := 0;
  v_items jsonb := '[]'::jsonb;
begin
  v_access := public.worker_portal__internal_resolve_bi_actor_access(p_auth_subject, p_app_user_id);
  v_can_view_referrals := coalesce((v_access->>'can_view_referrals')::boolean, false);

  if not v_can_view_referrals then
    raise exception 'WORKER_REFERRAL_FORBIDDEN' using errcode = '42501';
  end if;

  if v_status is not null and v_status not in ('SUBMITTED', 'CONTACTING', 'HIRED', 'NOT_ELIGIBLE') then
    raise exception 'WORKER_REFERRAL_INVALID_INPUT' using errcode = '22023';
  end if;
  if v_source_mode is not null and v_source_mode not in ('DIRECT_FORM', 'REFERRAL_LINK') then
    raise exception 'WORKER_REFERRAL_INVALID_INPUT' using errcode = '22023';
  end if;
  if v_limit < 1 or v_limit > 100 or v_offset < 0 then
    raise exception 'WORKER_REFERRAL_INVALID_INPUT' using errcode = '22023';
  end if;
  if v_search is not null then
    v_search_like := '%' || pg_catalog.replace(
      pg_catalog.replace(
        pg_catalog.replace(v_search, '\', '\\'),
        '%', '\%'
      ),
      '_', '\_'
    ) || '%';
  end if;

  with all_refs as (
    select
      r.referral_id,
      r.crm_contact_id,
      r.crm_care_cycle_id,
      r.application_id,
      r.referred_by_worker_account_id,
      r.referred_by_worker_id,
      wa.display_name as referred_by_worker_name,
      wp.worker_code as referred_by_worker_code,
      r.referral_code_used,
      r.candidate_name,
      r.candidate_phone_masked,
      r.source_mode,
      r.brief_id,
      r.project_id,
      prj.display_name as project_name,
      case
        when b.brief_id is null then null
        else b.customer_name || ' — ' || ip.display_name
      end as job_title,
      public.worker_portal__internal_derive_referral_progress(r.crm_care_cycle_id) as progress_status,
      r.note,
      r.created_at,
      r.updated_at
    from public.worker_job_referrals r
    join public.worker_accounts wa
      on wa.worker_account_id = r.referred_by_worker_account_id
    left join public.worker_profiles wp
      on wp.worker_id = r.referred_by_worker_id
    left join public.recruitment_project_briefs b
      on b.brief_id = r.brief_id
    left join public.industrial_parks ip
      on ip.industrial_park_id = b.industrial_park_id
    left join public.direct_entry_projects prj
      on prj.project_id = r.project_id
  )
  select pg_catalog.jsonb_build_object(
    'total', count(*)::integer,
    'submitted', count(*) filter (where progress_status = 'SUBMITTED')::integer,
    'contacting', count(*) filter (where progress_status = 'CONTACTING')::integer,
    'hired', count(*) filter (where progress_status = 'HIRED')::integer,
    'not_eligible', count(*) filter (where progress_status = 'NOT_ELIGIBLE')::integer
  )
    into v_counts
    from all_refs;

  with filtered as (
    select
      r.referral_id,
      r.crm_contact_id,
      r.crm_care_cycle_id,
      r.application_id,
      r.referred_by_worker_account_id,
      r.referred_by_worker_id,
      wa.display_name as referred_by_worker_name,
      wp.worker_code as referred_by_worker_code,
      r.referral_code_used,
      r.candidate_name,
      r.candidate_phone_masked,
      r.source_mode,
      r.brief_id,
      r.project_id,
      prj.display_name as project_name,
      case
        when b.brief_id is null then null
        else b.customer_name || ' — ' || ip.display_name
      end as job_title,
      public.worker_portal__internal_derive_referral_progress(r.crm_care_cycle_id) as progress_status,
      r.note,
      r.created_at,
      r.updated_at
    from public.worker_job_referrals r
    join public.worker_accounts wa
      on wa.worker_account_id = r.referred_by_worker_account_id
    left join public.worker_profiles wp
      on wp.worker_id = r.referred_by_worker_id
    left join public.recruitment_project_briefs b
      on b.brief_id = r.brief_id
    left join public.industrial_parks ip
      on ip.industrial_park_id = b.industrial_park_id
    left join public.direct_entry_projects prj
      on prj.project_id = r.project_id
   where (v_source_mode is null or r.source_mode = v_source_mode)
     and (v_project_id is null or r.project_id = v_project_id)
     and (v_status is null or public.worker_portal__internal_derive_referral_progress(r.crm_care_cycle_id) = v_status)
     and (
       v_search_like is null
       or r.candidate_name ilike v_search_like escape '\'
       or r.candidate_phone_masked ilike v_search_like escape '\'
       or r.referral_code_used ilike v_search_like escape '\'
       or wa.display_name ilike v_search_like escape '\'
       or coalesce(wp.worker_code, '') ilike v_search_like escape '\'
       or coalesce(prj.display_name, '') ilike v_search_like escape '\'
       or coalesce(b.customer_name, '') ilike v_search_like escape '\'
     )
  )
  select
    (select count(*)::integer from filtered),
    coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'referral_id', t.referral_id,
            'crm_contact_id', t.crm_contact_id,
            'crm_care_cycle_id', t.crm_care_cycle_id,
            'application_id', t.application_id,
            'referred_by_worker_account_id', t.referred_by_worker_account_id,
            'referred_by_worker_id', t.referred_by_worker_id,
            'referred_by_worker_name', t.referred_by_worker_name,
            'referred_by_worker_code', t.referred_by_worker_code,
            'referral_code_used', t.referral_code_used,
            'candidate_name', t.candidate_name,
            'candidate_phone_masked', t.candidate_phone_masked,
            'source_mode', t.source_mode,
            'brief_id', t.brief_id,
            'project_id', t.project_id,
            'project_name', t.project_name,
            'job_title', t.job_title,
            'progress_status', t.progress_status,
            'note', t.note,
            'created_at', public.project_hub__internal_iso_utc(t.created_at),
            'updated_at', public.project_hub__internal_iso_utc(t.updated_at)
          )
          order by t.created_at desc, t.referral_id desc
        )
        from (
          select *
            from filtered
           order by created_at desc, referral_id desc
           limit v_limit offset v_offset
        ) t
      ),
      '[]'::jsonb
    )
    into v_total, v_items;

  return pg_catalog.jsonb_build_object(
    'total', v_total,
    'limit', v_limit,
    'offset', v_offset,
    'counts', v_counts,
    'items', v_items
  );
end;
$function$;

revoke all on function public.worker_portal_bi_list_referrals_v1(
  uuid, uuid, text, text, text, text, integer, integer
) from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_bi_list_referrals_v1(
  uuid, uuid, text, text, text, text, integer, integer
) to service_role;

-- =============================================================================
-- SECTION 6: Fail-Closed Ownership, RLS, and ACL Postcheck
-- =============================================================================

do $postcheck$
declare
  v_base_owner_oid oid;
  v_base_owner name;
  v_tbl text;
  v_sig text;
  v_oid oid;
  v_proc_owner oid;
  v_tbl_owner oid;
  v_rec record;
  v_bad_ref_count integer;
  v_tables constant text[] := array[
    'public.worker_complaints',
    'public.worker_complaint_photos',
    'public.worker_complaint_messages',
    'public.worker_job_referrals'
  ];
  v_public_rpcs constant text[] := array[
    'public.worker_portal_list_complaints_v1(uuid, uuid, text, integer, integer)',
    'public.worker_portal_create_complaint_v1(uuid, uuid, text, text, text, uuid, boolean, jsonb, text, uuid)',
    'public.worker_portal_get_complaint_v1(uuid, uuid, uuid)',
    'public.worker_portal_add_complaint_message_v1(uuid, uuid, uuid, text, text)',
    'public.worker_portal_get_complaint_photo_meta_v1(uuid, uuid, uuid, uuid)',
    'public.worker_portal_get_referrals_v1(uuid, uuid, integer, integer)',
    'public.worker_portal_create_referral_v1(uuid, uuid, text, text, uuid, text, text)',
    'public.recruitment_post_public_portal_apply_v2(text, text, text, text, text)',
    'public.recruitment_post_public_portal_apply_v1(text, text, text, text)',
    'public.worker_portal_bi_get_complaints_access_v1(uuid, uuid)',
    'public.worker_portal_bi_list_complaints_v1(uuid, uuid, text, text, text, text, text, integer, integer)',
    'public.worker_portal_bi_get_complaint_v1(uuid, uuid, uuid)',
    'public.worker_portal_bi_update_complaint_v1(uuid, uuid, uuid, integer, text, text, boolean, text)',
    'public.worker_portal_bi_add_complaint_message_v1(uuid, uuid, uuid, text, text, text)',
    'public.worker_portal_bi_get_complaint_photo_meta_v1(uuid, uuid, uuid, uuid)',
    'public.worker_portal_bi_list_referrals_v1(uuid, uuid, text, text, text, text, integer, integer)'
  ];
  v_internal_helpers constant text[] := array[
    'public.worker_portal__internal_generate_referral_code()',
    'public.worker_portal__internal_trg_worker_accounts_referral_code()',
    'public.worker_portal__internal_mask_referral_phone(text)',
    'public.worker_portal__internal_worker_matches_phone(uuid, uuid, text)',
    'public.worker_portal__internal_derive_referral_progress(uuid)',
    'public.worker_portal__internal_resolve_bi_actor_access(uuid, uuid)',
    'public.worker_portal__internal_complaint_detail_json(public.worker_complaints, text)',
    'public.worker_portal__internal_route_referral_crm_cycle(jsonb, text, uuid, uuid, uuid, uuid, timestamp with time zone)'
  ];
begin
  select c.relowner, r.rolname
    into v_base_owner_oid, v_base_owner
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entry_app_users'::pg_catalog.regclass;

  if v_base_owner is null or v_base_owner_oid is null then
    raise exception 'Migration 358 postcheck failed: base owner missing' using errcode = '55000';
  end if;

  if pg_catalog.pg_has_role(current_user, v_base_owner_oid, 'SET') then
    execute pg_catalog.format('alter sequence public.worker_complaint_code_seq owner to %I', v_base_owner);
  end if;
  execute 'revoke all on sequence public.worker_complaint_code_seq from public, anon, authenticated, service_role';

  foreach v_tbl in array v_tables loop
    v_oid := pg_catalog.to_regclass(v_tbl);
    if v_oid is null then
      raise exception 'Migration 358 postcheck failed: missing table %', v_tbl using errcode = '55000';
    end if;

    select c.relowner into v_tbl_owner from pg_catalog.pg_class c where c.oid = v_oid;
    if pg_catalog.pg_has_role(current_user, v_base_owner_oid, 'SET')
       and v_tbl_owner is distinct from v_base_owner_oid then
      execute pg_catalog.format('alter table %s owner to %I', v_tbl, v_base_owner);
    end if;

    execute pg_catalog.format('alter table %s enable row level security', v_tbl);
    execute pg_catalog.format('alter table %s force row level security', v_tbl);
    execute pg_catalog.format('revoke all on table %s from public, anon, authenticated, service_role', v_tbl);

    select c.relrowsecurity, c.relforcerowsecurity,
           (select count(*)::integer from pg_catalog.pg_policy p where p.polrelid = c.oid) as pol_count
      into v_rec
      from pg_catalog.pg_class c
     where c.oid = v_oid;

    if not v_rec.relrowsecurity or not v_rec.relforcerowsecurity or v_rec.pol_count <> 0 then
      raise exception 'Migration 358 postcheck failed: RLS/policies invalid on %', v_tbl using errcode = '55000';
    end if;

    if pg_catalog.has_table_privilege('public', v_oid, 'SELECT, INSERT, UPDATE, DELETE')
       or pg_catalog.has_table_privilege('anon', v_oid, 'SELECT, INSERT, UPDATE, DELETE')
       or pg_catalog.has_table_privilege('authenticated', v_oid, 'SELECT, INSERT, UPDATE, DELETE')
       or pg_catalog.has_table_privilege('service_role', v_oid, 'SELECT, INSERT, UPDATE, DELETE') then
      raise exception 'Migration 358 postcheck failed: table privileges leaked on %', v_tbl using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_public_rpcs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Migration 358 postcheck failed: missing RPC %', v_sig using errcode = '55000';
    end if;

    select p.proowner into v_proc_owner from pg_catalog.pg_proc p where p.oid = v_oid;
    if pg_catalog.pg_has_role(current_user, v_base_owner_oid, 'SET')
       and v_proc_owner is distinct from v_base_owner_oid then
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
      raise exception 'Migration 358 postcheck failed: definer/search_path invalid on %', v_sig using errcode = '55000';
    end if;

    if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'Migration 358 postcheck failed: ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_internal_helpers loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Migration 358 postcheck failed: missing internal helper %', v_sig using errcode = '55000';
    end if;

    select p.proowner into v_proc_owner from pg_catalog.pg_proc p where p.oid = v_oid;
    if pg_catalog.pg_has_role(current_user, v_base_owner_oid, 'SET')
       and v_proc_owner is distinct from v_base_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_base_owner);
    end if;

    execute pg_catalog.format('revoke all on function %s from public, anon, authenticated, service_role', v_sig);

    select p.prosecdef, p.proconfig
      into v_rec
      from pg_catalog.pg_proc p
     where p.oid = v_oid;

    if not coalesce(v_rec.prosecdef, false)
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[]))) then
      raise exception 'Migration 358 postcheck failed: definer/search_path invalid on internal helper %', v_sig using errcode = '55000';
    end if;

    if pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'Migration 358 postcheck failed: internal helper ACL leaked on %', v_sig using errcode = '55000';
    end if;
  end loop;

  select count(*)::integer
    into v_bad_ref_count
    from public.worker_accounts wa
   where wa.referral_code is null
      or wa.referral_code !~ '^GT-[23456789ABCDEFGHJKMNPQRSTVWXYZ]{8}$';

  if v_bad_ref_count <> 0 then
    raise exception 'Migration 358 postcheck failed: % worker_accounts missing valid referral_code', v_bad_ref_count using errcode = '55000';
  end if;
end
$postcheck$;

commit;

-- =============================================================================
-- PR #87 UAT Hotfix Round 3:
--   1. Root-Profile Worker Portal Account Binding (worker_accounts.worker_id,
--      worker_account_mapping_reviews, backfill RPC + in-migration backfill)
--   2. Root-Profile Provisioning Eligibility & Concurrency-Safe RPCs
--      (0 episodes, OFF episodes, multiple ON episodes same project,
--       historical episode DOB/name formatting tolerance)
--   3. Root-Profile Scoped Worker Portal & Attendance Read/Punch RPCs
--   4. Per-Field Root Profile Merge Selection (latest valid normalized value
--      by per-field revision timestamp, excluding unrelated status edits)
--      + Already-Merged Empty-Field Backfill preserving direct edits
--   5. Owner Alignment & Fail-Closed SECURITY DEFINER / RLS / ACL Postcheck
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Additive Schema Changes
-- =============================================================================

alter table public.worker_accounts
  add column if not exists worker_id uuid null
    references public.worker_profiles(worker_id) on delete restrict;

create unique index if not exists worker_accounts_worker_id_uidx
  on public.worker_accounts (worker_id)
  where worker_id is not null;

create table if not exists public.worker_account_mapping_reviews (
  review_id uuid primary key default gen_random_uuid(),
  worker_account_id uuid not null unique
    references public.worker_accounts(worker_account_id) on delete restrict,
  review_status text not null default 'OPEN'
    constraint worker_account_mapping_reviews_status_chk check (review_status in ('OPEN', 'RESOLVED')),
  review_reason text not null
    constraint worker_account_mapping_reviews_reason_chk check (
      review_reason in (
        'MISSING_PROFILE',
        'CONFLICTING_PROFILES',
        'CONFLICTING_CCCD',
        'IDENTITY_REVIEW_HOLD_OPEN',
        'PROFILE_ALREADY_HAS_ACCOUNT'
      )
    ),
  candidate_worker_ids uuid[] not null default '{}',
  evidence jsonb not null default '{}'::jsonb,
  resolved_worker_id uuid null
    references public.worker_profiles(worker_id) on delete restrict,
  resolved_by_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  resolved_at timestamptz null,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp()
);

create index if not exists worker_account_mapping_reviews_status_idx
  on public.worker_account_mapping_reviews (review_status, created_at desc, review_id asc);

drop trigger if exists worker_account_mapping_reviews_set_updated_at
  on public.worker_account_mapping_reviews;
create trigger worker_account_mapping_reviews_set_updated_at
  before update on public.worker_account_mapping_reviews
  for each row execute function public.set_updated_at();

alter table public.worker_account_mapping_reviews enable row level security;
alter table public.worker_account_mapping_reviews force row level security;
revoke all on table public.worker_account_mapping_reviews
  from public, anon, authenticated, service_role;

comment on table public.worker_account_mapping_reviews is
  'Fail-closed reconciliation queue for legacy worker_accounts that cannot be uniquely mapped to a canonical worker_profiles row. Stores masked CCCD only.';

alter table public.worker_profile_revisions
  add column if not exists field_provenance jsonb null;

-- =============================================================================
-- SECTION 2: Explicit Column Projection on worker_account_resolve_login_identifier
--            + field_provenance GUC Capture in worker_identity_create_profile_guarded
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
  v_cccd text := public.worker_account__internal_normalize_cccd(p_cccd);
  v_worker_account_id uuid;
  v_internal_login_code text;
  v_app_user_id uuid;
  v_account_state text;
  v_user_enabled boolean := false;
begin
  if v_cccd is null then
    return pg_catalog.jsonb_build_object('found', false);
  end if;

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

  if not found or v_account_state = 'PROVISIONING' or v_app_user_id is null then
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

create or replace function public.worker_identity_create_profile_guarded(
  p_identity_status text,
  p_display_name text,
  p_national_id text default null,
  p_national_id_kind text default null,
  p_date_of_birth date default null,
  p_gender text default null,
  p_phone text default null,
  p_address text default null,
  p_national_id_issued_at date default null,
  p_national_id_issued_place text default null,
  p_profile_candidate_id uuid default null,
  p_actor_user_id uuid default null,
  p_source_flow text default 'INTAKE_CREATE',
  p_reason_id uuid default null,
  p_reason_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_display_name text;
  v_display_name_norm text;
  v_nid_kind text;
  v_nid_norm text;
  v_stripped_nid text;
  v_worker_code text;
  v_profile public.worker_profiles%rowtype;
  v_field_provenance jsonb := null;
begin
  v_field_provenance := nullif(
    pg_catalog.current_setting('app.worker_identity_revision_field_provenance', true),
    ''
  )::jsonb;
  perform pg_catalog.set_config('app.worker_identity_revision_field_provenance', '', true);

  if p_identity_status is null
     or p_identity_status not in ('VERIFIED', 'PENDING_VERIFICATION', 'LEGACY_UNVERIFIED') then
    raise exception 'WORKER_IDENTITY_STATUS_INVALID' using errcode = '22023';
  end if;

  if p_source_flow is null
     or p_source_flow not in (
       'INTAKE_CREATE',
       'INTAKE_UPDATE',
       'PRIVILEGED_EDIT',
       'ADMIN_CCCD_CORRECT',
       'BACKFILL_APPLY',
       'RECONCILE_MERGE',
       'MAPPING_CORRECTION'
     ) then
    raise exception 'WORKER_IDENTITY_SOURCE_FLOW_INVALID' using errcode = '22023';
  end if;

  v_display_name := pg_catalog.regexp_replace(
    pg_catalog.btrim(normalize(coalesce(p_display_name, ''), NFC)),
    '\s+',
    ' ',
    'g'
  );
  if pg_catalog.length(v_display_name) < 1 or pg_catalog.length(v_display_name) > 256 then
    raise exception 'WORKER_DISPLAY_NAME_INVALID' using errcode = '22023';
  end if;
  v_display_name_norm := public.worker_identity_normalize_name(v_display_name);

  if p_identity_status in ('VERIFIED', 'PENDING_VERIFICATION') then
    if p_national_id_kind is not null and p_national_id_kind <> 'CCCD_12' then
      raise exception 'WORKER_NATIONAL_ID_KIND_INVALID' using errcode = '22023';
    end if;
    v_nid_kind := 'CCCD_12';
    v_nid_norm := public.worker_identity_normalize_cccd_12(p_national_id);
    if v_nid_norm is null then
      raise exception 'WORKER_CCCD_12_INVALID' using errcode = '22023';
    end if;
  else
    if p_national_id is null or pg_catalog.btrim(p_national_id) = '' then
      if p_national_id_kind is not null then
        raise exception 'WORKER_NATIONAL_ID_KIND_INVALID' using errcode = '22023';
      end if;
      v_nid_kind := null;
      v_nid_norm := null;
    else
      v_stripped_nid := pg_catalog.regexp_replace(p_national_id, '[\s.-]+', '', 'g');
      if p_national_id_kind = 'CMND_9' then
        if v_stripped_nid !~ '^[0-9]{9}$' or v_stripped_nid = '000000000' then
          raise exception 'WORKER_CMND_9_INVALID' using errcode = '22023';
        end if;
        v_nid_kind := 'CMND_9';
        v_nid_norm := v_stripped_nid;
      elsif p_national_id_kind = 'CCCD_12' then
        v_nid_norm := public.worker_identity_normalize_cccd_12(p_national_id);
        if v_nid_norm is null then
          raise exception 'WORKER_CCCD_12_INVALID' using errcode = '22023';
        end if;
        v_nid_kind := 'CCCD_12';
      elsif p_national_id_kind is null then
        v_nid_norm := public.worker_identity_normalize_cccd_12(p_national_id);
        if v_nid_norm is not null then
          v_nid_kind := 'CCCD_12';
        elsif v_stripped_nid ~ '^[0-9]{9}$' and v_stripped_nid <> '000000000' then
          v_nid_kind := 'CMND_9';
          v_nid_norm := v_stripped_nid;
        else
          raise exception 'WORKER_NATIONAL_ID_INVALID' using errcode = '22023';
        end if;
      else
        raise exception 'WORKER_NATIONAL_ID_KIND_INVALID' using errcode = '22023';
      end if;
    end if;
  end if;

  if v_nid_kind = 'CCCD_12' and v_nid_norm is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      public.worker_identity_cccd_lock_key(v_nid_norm)
    );

    if coalesce(pg_catalog.current_setting('app.worker_identity_resolving_hold', true), '') <> 'true'
       and exists (
         select 1
           from public.worker_identity_review_holds h
          where h.national_id_normalized = v_nid_norm
            and h.hold_status = 'OPEN'
       ) then
      raise exception 'WORKER_IDENTITY_REVIEW_REQUIRED' using errcode = 'PT409';
    end if;

    if exists (
      select 1
        from public.worker_profiles wp
       where wp.national_id_normalized = v_nid_norm
         and wp.national_id_kind = 'CCCD_12'
         and wp.merged_into_worker_id is null
    ) then
      raise exception 'WORKER_IDENTITY_DUPLICATE_CCCD' using errcode = '23505';
    end if;
  end if;

  v_worker_code := public.worker_identity_allocate_worker_code();

  insert into public.worker_profiles (
    worker_code,
    identity_status,
    national_id_normalized,
    national_id_kind,
    display_name,
    display_name_norm,
    date_of_birth,
    gender,
    phone,
    address,
    national_id_issued_at,
    national_id_issued_place,
    profile_candidate_id,
    created_by_user_id,
    updated_by_user_id
  )
  values (
    v_worker_code,
    p_identity_status,
    v_nid_norm,
    v_nid_kind,
    v_display_name,
    v_display_name_norm,
    p_date_of_birth,
    p_gender,
    p_phone,
    p_address,
    p_national_id_issued_at,
    p_national_id_issued_place,
    p_profile_candidate_id,
    p_actor_user_id,
    p_actor_user_id
  )
  returning * into v_profile;

  insert into public.worker_profile_revisions (
    worker_id,
    version,
    source_flow,
    actor_user_id,
    changed_fields,
    before_snapshot,
    after_snapshot,
    reason_id,
    reason_note,
    field_provenance
  )
  values (
    v_profile.worker_id,
    1,
    p_source_flow,
    p_actor_user_id,
    array[
      'worker_code',
      'identity_status',
      'national_id_normalized',
      'national_id_kind',
      'display_name',
      'date_of_birth',
      'gender',
      'phone',
      'address',
      'national_id_issued_at',
      'national_id_issued_place',
      'profile_candidate_id'
    ],
    null,
    pg_catalog.to_jsonb(v_profile),
    p_reason_id,
    p_reason_note,
    v_field_provenance
  );

  return pg_catalog.to_jsonb(v_profile);
end;
$function$;

revoke all on function public.worker_identity_create_profile_guarded(
  text, text, text, text, date, text, text, text, date, text, uuid, uuid, text, uuid, text
) from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_create_profile_guarded(
  text, text, text, text, date, text, text, text, date, text, uuid, uuid, text, uuid, text
) to service_role;

-- =============================================================================
-- SECTION 3: Updated Profile Account Lock / Auto-Link / Eligibility Helpers
-- =============================================================================

create or replace function public.worker_identity__internal_profile_cccd_locked(
  p_worker_id uuid
)
returns boolean
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_worker_id uuid;
  v_wp public.worker_profiles%rowtype;
begin
  if p_worker_id is null then
    return false;
  end if;

  v_worker_id := coalesce(
    public.worker_identity__internal_resolve_canonical_worker_id(p_worker_id),
    p_worker_id
  );

  select wp.*
    into v_wp
    from public.worker_profiles wp
   where wp.worker_id = v_worker_id;

  if not found then
    return false;
  end if;

  if exists (
    select 1
      from public.worker_accounts wa
     where wa.worker_id = v_worker_id
       and wa.account_state in ('ACTIVE', 'LOCKED')
  ) then
    return true;
  end if;

  if exists (
    select 1
      from public.direct_entries e
     where e.worker_id = v_worker_id
       and e.deleted_at is null
       and e.voided_at is null
       and public.worker_account__internal_entry_cccd_locked(e.entry_id)
  ) then
    return true;
  end if;

  if v_wp.national_id_kind = 'CCCD_12'
     and v_wp.national_id_normalized is not null
     and exists (
       select 1
         from public.worker_accounts wa
        where wa.cccd_normalized = v_wp.national_id_normalized
          and wa.account_state in ('ACTIVE', 'LOCKED')
     ) then
    return true;
  end if;

  return false;
end;
$function$;

revoke all on function public.worker_identity__internal_profile_cccd_locked(uuid)
  from public, anon, authenticated, service_role;

create or replace function public.worker_identity__internal_auto_link_worker_account_entry(
  p_entry_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_entry public.direct_entries%rowtype;
  v_sub_state text;
  v_worker_id uuid;
  v_wp public.worker_profiles%rowtype;
  v_entry_cccd text;
  v_wa public.worker_accounts%rowtype;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_link_id uuid := null;
begin
  if p_entry_id is null then
    return false;
  end if;

  select e.*
    into v_entry
    from public.direct_entries e
   where e.entry_id = p_entry_id;

  if not found
     or v_entry.deleted_at is not null
     or v_entry.voided_at is not null
     or v_entry.worker_id is null then
    return false;
  end if;

  select s.state
    into v_sub_state
    from public.direct_entry_submissions s
   where s.submission_id = v_entry.submission_id;

  if v_sub_state is distinct from 'SUBMITTED' then
    return false;
  end if;

  v_worker_id := public.worker_identity__internal_resolve_canonical_worker_id(v_entry.worker_id);
  if v_worker_id is null then
    return false;
  end if;

  select wp.*
    into v_wp
    from public.worker_profiles wp
   where wp.worker_id = v_worker_id
     and wp.merged_into_worker_id is null;

  if not found
     or v_wp.national_id_kind <> 'CCCD_12'
     or v_wp.national_id_normalized is null then
    return false;
  end if;

  v_entry_cccd := case
    when v_entry.worker_details->'national_id'->>'state' = 'provided'
      then public.worker_account__internal_normalize_cccd(v_entry.worker_details->'national_id'->>'value')
    else null
  end;

  if v_entry_cccd is null or v_entry_cccd is distinct from v_wp.national_id_normalized then
    return false;
  end if;

  -- Respect existing VERIFIED, NEEDS_RECONCILIATION, or previously REVOKED links.
  if exists (
    select 1
      from public.worker_account_entry_links l
     where l.entry_id = v_entry.entry_id
       and (
         l.link_state in ('VERIFIED', 'NEEDS_RECONCILIATION', 'REVOKED')
         or l.revoked_at is not null
       )
  ) then
    return false;
  end if;

  if exists (
    select 1
      from public.worker_identity_review_holds h
     where h.hold_status = 'OPEN'
       and h.hold_reason not in ('AMBIGUOUS_MULTI_SOURCE_TRANSFER', 'SOURCE_ENTRY_VOIDED')
       and (
         h.national_id_normalized = v_entry_cccd
         or h.worker_id = v_worker_id
       )
  ) then
    return false;
  end if;

  if exists (
    select 1
      from public.worker_account_mapping_reviews r
      join public.worker_accounts wa_r
        on wa_r.worker_account_id = r.worker_account_id
     where r.review_status = 'OPEN'
       and (
         v_worker_id = any(r.candidate_worker_ids)
         or wa_r.worker_id = v_worker_id
         or wa_r.cccd_normalized = v_entry_cccd
       )
  ) then
    return false;
  end if;

  select wa.*
    into v_wa
    from public.worker_accounts wa
   where wa.account_state = 'ACTIVE'
     and (
       wa.worker_id = v_worker_id
       or (wa.worker_id is null and wa.cccd_normalized = v_entry_cccd)
     )
   order by (wa.worker_id = v_worker_id) desc, wa.created_at asc
   limit 1;

  if not found then
    return false;
  end if;

  if v_wa.worker_id is not null and v_wa.worker_id is distinct from v_worker_id then
    return false;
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
    v_entry.entry_id,
    'VERIFIED',
    v_entry_cccd,
    v_entry.version,
    v_now,
    v_entry.created_by_user_id
  )
  on conflict (entry_id) where link_state = 'VERIFIED' do nothing
  returning link_id into v_link_id;

  if v_link_id is null then
    return false;
  end if;

  insert into public.worker_account_events (
    worker_account_id,
    entry_id,
    event_type,
    actor_app_user_id,
    cccd_masked,
    payload,
    reason,
    created_at
  ) values (
    v_wa.worker_account_id,
    v_entry.entry_id,
    'ENTRY_LINK_AUTO_VERIFIED',
    v_entry.created_by_user_id,
    public.worker_account__internal_mask_cccd(v_entry_cccd),
    pg_catalog.jsonb_build_object(
      'link_id', v_link_id,
      'worker_id', v_worker_id,
      'entry_version', v_entry.version
    ),
    'AUTO_LINK_EXISTING_WORKER_ACCOUNT',
    v_now
  );

  return true;
end;
$function$;

revoke all on function public.worker_identity__internal_auto_link_worker_account_entry(uuid)
  from public, anon, authenticated, service_role;

create or replace function public.worker_account__internal_profile_provision_reasons(
  p_worker_id uuid
)
returns text[]
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_worker_id uuid;
  v_wp public.worker_profiles%rowtype;
  v_cccd text := null;
  v_reasons text[] := array[]::text[];
begin
  if p_worker_id is null then
    return array['PROFILE_NOT_FOUND']::text[];
  end if;

  v_worker_id := public.worker_identity__internal_resolve_canonical_worker_id(p_worker_id);
  if v_worker_id is null then
    return array['PROFILE_NOT_FOUND']::text[];
  end if;

  select wp.*
    into v_wp
    from public.worker_profiles wp
   where wp.worker_id = v_worker_id
     and wp.merged_into_worker_id is null;

  if not found then
    return array['PROFILE_NOT_FOUND']::text[];
  end if;

  if v_wp.national_id_normalized is null or pg_catalog.btrim(v_wp.national_id_normalized) = '' then
    v_reasons := array_append(v_reasons, 'MISSING_CCCD');
  elsif v_wp.national_id_kind is distinct from 'CCCD_12' then
    v_reasons := array_append(v_reasons, 'INVALID_CCCD');
  else
    v_cccd := public.worker_account__internal_normalize_cccd(v_wp.national_id_normalized);
    if v_cccd is null then
      v_reasons := array_append(v_reasons, 'INVALID_CCCD');
    end if;
  end if;

  if v_wp.identity_status is null
     or v_wp.identity_status not in ('VERIFIED', 'PENDING_VERIFICATION') then
    v_reasons := array_append(v_reasons, 'PROFILE_NOT_VERIFIED');
  end if;

  if exists (
    select 1
      from public.worker_identity_review_holds h
     where h.hold_status = 'OPEN'
       and h.hold_reason not in ('AMBIGUOUS_MULTI_SOURCE_TRANSFER', 'SOURCE_ENTRY_VOIDED')
       and (
         h.worker_id = v_worker_id
         or (v_cccd is not null and h.national_id_normalized = v_cccd)
       )
  ) then
    v_reasons := array_append(v_reasons, 'IDENTITY_REVIEW_HOLD_OPEN');
  end if;

  if exists (
    select 1
      from public.worker_account_mapping_reviews r
      join public.worker_accounts wa
        on wa.worker_account_id = r.worker_account_id
     where r.review_status = 'OPEN'
       and (
         v_worker_id = any(r.candidate_worker_ids)
         or wa.worker_id = v_worker_id
         or (v_cccd is not null and wa.cccd_normalized = v_cccd)
       )
  ) or (
    v_cccd is not null
    and exists (
      select 1
        from public.worker_accounts wa
       where wa.cccd_normalized = v_cccd
         and wa.worker_id is null
    )
  ) then
    v_reasons := array_append(v_reasons, 'ACCOUNT_MAPPING_REVIEW_REQUIRED');
  end if;

  return v_reasons;
end;
$function$;

revoke all on function public.worker_account__internal_profile_provision_reasons(uuid)
  from public, anon, authenticated, service_role;

create or replace function public.worker_account__internal_entry_reconciliation_reasons(
  p_entry_id uuid
)
returns text[]
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_entry public.direct_entries%rowtype;
  v_submission_state text := null;
  v_reasons text[] := array[]::text[];
  v_cccd text := null;
  v_profile_reasons text[];
  v_r text;
begin
  if p_entry_id is null then
    return array['ENTRY_NOT_FOUND']::text[];
  end if;

  select e.*
    into v_entry
    from public.direct_entries e
   where e.entry_id = p_entry_id;

  if not found then
    return array['ENTRY_NOT_FOUND']::text[];
  end if;

  select s.state
    into v_submission_state
    from public.direct_entry_submissions s
   where s.submission_id = v_entry.submission_id;

  if v_submission_state is distinct from 'SUBMITTED' then
    v_reasons := array_append(v_reasons, 'ENTRY_NOT_SUBMITTED');
  end if;

  if v_entry.deleted_at is not null then
    v_reasons := array_append(v_reasons, 'ENTRY_DELETED');
  end if;

  if v_entry.voided_at is not null then
    v_reasons := array_append(v_reasons, 'ENTRY_VOIDED');
  end if;

  if v_entry.worker_id is null then
    v_reasons := array_append(v_reasons, 'PROFILE_NOT_LINKED');
    if v_entry.worker_details->'national_id'->>'state' is distinct from 'provided' then
      v_reasons := array_append(v_reasons, 'MISSING_CCCD');
    else
      v_cccd := public.worker_account__internal_normalize_cccd(
        v_entry.worker_details->'national_id'->>'value'
      );
      if v_cccd is null then
        v_reasons := array_append(v_reasons, 'INVALID_CCCD');
      end if;
    end if;
    return v_reasons;
  end if;

  v_profile_reasons := public.worker_account__internal_profile_provision_reasons(v_entry.worker_id);
  foreach v_r in array coalesce(v_profile_reasons, array[]::text[]) loop
    if not (v_r = any(v_reasons)) then
      v_reasons := array_append(v_reasons, v_r);
    end if;
  end loop;

  return v_reasons;
end;
$function$;

revoke all on function public.worker_account__internal_entry_reconciliation_reasons(uuid)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 4: Legacy Account Backfill RPC (worker_account_backfill_worker_id_links)
-- =============================================================================

create or replace function public.worker_account_backfill_worker_id_links(
  p_dry_run boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_dry_run boolean := coalesce(p_dry_run, true);
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_acc_row record;
  v_wa public.worker_accounts%rowtype;
  v_link_worker_ids uuid[];
  v_cccd_worker_ids uuid[];
  v_candidate_worker_ids uuid[];
  v_has_open_hold boolean := false;
  v_target_worker_id uuid := null;
  v_wp public.worker_profiles%rowtype;
  v_review_reason text := null;
  v_cccd_masked text;
  v_cccd_ref text;
  v_evidence jsonb;
  v_eid uuid;
  v_linked boolean;
  v_acc_auto_links integer := 0;
  v_scanned_count integer := 0;
  v_mapped_count integer := 0;
  v_review_queue_count integer := 0;
  v_auto_links_created_count integer := 0;
  v_mapped_items jsonb := '[]'::jsonb;
  v_review_items jsonb := '[]'::jsonb;
begin
  for v_acc_row in
    select wa.worker_account_id, wa.cccd_normalized
      from public.worker_accounts wa
     where wa.worker_id is null
     order by wa.created_at asc, wa.worker_account_id asc
  loop
    v_scanned_count := v_scanned_count + 1;
    v_review_reason := null;
    v_target_worker_id := null;
    v_acc_auto_links := 0;

    if not v_dry_run then
      perform pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended('worker_cccd:' || v_acc_row.cccd_normalized, 0)
      );
      perform public.worker_identity__internal_lock_cccds(array[v_acc_row.cccd_normalized]);

      select wa.*
        into v_wa
        from public.worker_accounts wa
       where wa.worker_account_id = v_acc_row.worker_account_id
       for update;
    else
      select wa.*
        into v_wa
        from public.worker_accounts wa
       where wa.worker_account_id = v_acc_row.worker_account_id;
    end if;

    if not found or v_wa.worker_id is not null then
      continue;
    end if;

    v_cccd_masked := public.worker_account__internal_mask_cccd(v_wa.cccd_normalized);
    v_cccd_ref := public.worker_identity__internal_cccd_ref(v_wa.cccd_normalized);

    select coalesce(pg_catalog.array_agg(distinct cw.wid order by cw.wid asc), '{}'::uuid[])
      into v_link_worker_ids
      from (
        select public.worker_identity__internal_resolve_canonical_worker_id(e.worker_id) as wid
          from public.worker_account_entry_links l
          join public.direct_entries e
            on e.entry_id = l.entry_id
         where l.worker_account_id = v_wa.worker_account_id
           and l.link_state = 'VERIFIED'
           and e.worker_id is not null
      ) cw
     where cw.wid is not null;

    select coalesce(pg_catalog.array_agg(distinct wp.worker_id order by wp.worker_id asc), '{}'::uuid[])
      into v_cccd_worker_ids
      from public.worker_profiles wp
     where wp.national_id_kind = 'CCCD_12'
       and wp.national_id_normalized = v_wa.cccd_normalized
       and wp.merged_into_worker_id is null;

    select coalesce(pg_catalog.array_agg(distinct x.wid order by x.wid asc), '{}'::uuid[])
      into v_candidate_worker_ids
      from pg_catalog.unnest(coalesce(v_link_worker_ids, '{}'::uuid[]) || coalesce(v_cccd_worker_ids, '{}'::uuid[])) as x(wid)
     where x.wid is not null;

    select exists (
      select 1
        from public.worker_identity_review_holds h
       where h.hold_status = 'OPEN'
         and h.hold_reason not in ('AMBIGUOUS_MULTI_SOURCE_TRANSFER', 'SOURCE_ENTRY_VOIDED')
         and (
           h.national_id_normalized = v_wa.cccd_normalized
           or (
             coalesce(pg_catalog.cardinality(v_candidate_worker_ids), 0) > 0
             and h.worker_id = any(v_candidate_worker_ids)
           )
         )
    ) into v_has_open_hold;

    if v_has_open_hold then
      v_review_reason := 'IDENTITY_REVIEW_HOLD_OPEN';
    elsif coalesce(pg_catalog.cardinality(v_candidate_worker_ids), 0) > 1 then
      v_review_reason := 'CONFLICTING_PROFILES';
    elsif coalesce(pg_catalog.cardinality(v_candidate_worker_ids), 0) = 0 then
      v_review_reason := 'MISSING_PROFILE';
    else
      v_target_worker_id := v_candidate_worker_ids[1];

      select wp.*
        into v_wp
        from public.worker_profiles wp
       where wp.worker_id = v_target_worker_id
         and wp.merged_into_worker_id is null;

      if not found then
        v_review_reason := 'MISSING_PROFILE';
      elsif v_wp.national_id_kind is distinct from 'CCCD_12'
         or v_wp.national_id_normalized is distinct from v_wa.cccd_normalized then
        v_review_reason := 'CONFLICTING_CCCD';
      elsif exists (
        select 1
          from public.worker_accounts other
         where other.worker_id = v_target_worker_id
           and other.worker_account_id <> v_wa.worker_account_id
      ) then
        v_review_reason := 'PROFILE_ALREADY_HAS_ACCOUNT';
      end if;
    end if;

    if v_review_reason is not null then
      v_review_queue_count := v_review_queue_count + 1;
      v_evidence := pg_catalog.jsonb_build_object(
        'cccd_masked', v_cccd_masked,
        'cccd_ref', v_cccd_ref,
        'account_state', v_wa.account_state,
        'link_worker_ids', pg_catalog.to_jsonb(coalesce(v_link_worker_ids, '{}'::uuid[])),
        'cccd_worker_ids', pg_catalog.to_jsonb(coalesce(v_cccd_worker_ids, '{}'::uuid[]))
      );

      if not v_dry_run then
        insert into public.worker_account_mapping_reviews (
          worker_account_id,
          review_status,
          review_reason,
          candidate_worker_ids,
          evidence,
          resolved_worker_id,
          resolved_by_user_id,
          resolved_at
        ) values (
          v_wa.worker_account_id,
          'OPEN',
          v_review_reason,
          coalesce(v_candidate_worker_ids, '{}'::uuid[]),
          v_evidence,
          null,
          null,
          null
        )
        on conflict (worker_account_id) do update
          set review_status = 'OPEN',
              review_reason = excluded.review_reason,
              candidate_worker_ids = excluded.candidate_worker_ids,
              evidence = excluded.evidence,
              resolved_worker_id = null,
              resolved_by_user_id = null,
              resolved_at = null,
              updated_at = pg_catalog.clock_timestamp();
      end if;

      v_review_items := v_review_items || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'worker_account_id', v_wa.worker_account_id,
          'review_reason', v_review_reason,
          'candidate_worker_ids', pg_catalog.to_jsonb(coalesce(v_candidate_worker_ids, '{}'::uuid[])),
          'cccd_masked', v_cccd_masked,
          'cccd_ref', v_cccd_ref,
          'account_state', v_wa.account_state
        )
      );
    else
      v_mapped_count := v_mapped_count + 1;

      if not v_dry_run then
        update public.worker_accounts
           set worker_id = v_target_worker_id,
               version = version + 1
         where worker_account_id = v_wa.worker_account_id
         returning * into v_wa;

        update public.worker_account_mapping_reviews
           set review_status = 'RESOLVED',
               resolved_worker_id = v_target_worker_id,
               resolved_at = v_now,
               updated_at = v_now
         where worker_account_id = v_wa.worker_account_id
           and review_status = 'OPEN';

        insert into public.worker_account_events (
          worker_account_id,
          event_type,
          cccd_masked,
          payload,
          reason,
          created_at
        ) values (
          v_wa.worker_account_id,
          'WORKER_PROFILE_LINKED',
          v_cccd_masked,
          pg_catalog.jsonb_build_object(
            'worker_id', v_target_worker_id,
            'worker_code', v_wp.worker_code,
            'source', 'BACKFILL'
          ),
          'BACKFILL_WORKER_ID_LINK',
          v_now
        );

        if v_wa.account_state = 'ACTIVE' then
          for v_eid in
            select e.entry_id
              from public.direct_entries e
              join public.direct_entry_submissions s
                on s.submission_id = e.submission_id
             where e.worker_id = v_target_worker_id
               and e.deleted_at is null
               and e.voided_at is null
               and s.state = 'SUBMITTED'
             order by e.entry_id asc
          loop
            v_linked := public.worker_identity__internal_auto_link_worker_account_entry(v_eid);
            if coalesce(v_linked, false) then
              v_acc_auto_links := v_acc_auto_links + 1;
              v_auto_links_created_count := v_auto_links_created_count + 1;
            end if;
          end loop;
        end if;
      end if;

      v_mapped_items := v_mapped_items || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'worker_account_id', v_wa.worker_account_id,
          'worker_id', v_target_worker_id,
          'worker_code', v_wp.worker_code,
          'cccd_masked', v_cccd_masked,
          'account_state', v_wa.account_state,
          'auto_links_created', v_acc_auto_links
        )
      );
    end if;
  end loop;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'dry_run', v_dry_run,
    'scanned_count', v_scanned_count,
    'mapped_count', v_mapped_count,
    'review_queue_count', v_review_queue_count,
    'auto_links_created_count', v_auto_links_created_count,
    'mapped_items', v_mapped_items,
    'review_items', v_review_items
  );
end;
$function$;

revoke all on function public.worker_account_backfill_worker_id_links(boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_account_backfill_worker_id_links(boolean)
  to service_role;

-- Backfill existing legacy worker_accounts rows during migration
do $run_worker_account_backfill$
begin
  perform public.worker_account_backfill_worker_id_links(false);
end
$run_worker_account_backfill$;

-- =============================================================================
-- SECTION 5: Root-Profile & Entry-Scoped Provisioning RPCs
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

  -- Unlocked peek + Tier 2 advisory locks BEFORE Tier 3 row locks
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
    raise exception 'VERSION_CONFLICT' using errcode = '40001';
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

  -- Unlocked peek + Tier 2 advisory locks matching provision_profile_begin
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
    raise exception 'VERSION_CONFLICT' using errcode = '40001';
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

  -- Idempotent convergence on timeout retry / duplicate finalize with same intent + created_auth_subject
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

-- Entry-scoped status/begin/finalize delegating eligibility to canonical root profile (exact signatures preserved)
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

  -- Unlocked peek + Tier 2 advisory locks BEFORE Tier 3 row locks (aligned with provision_profile_begin)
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

  -- Tier 3 row lock order: worker_profiles -> worker_accounts -> direct_entries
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
    raise exception 'VERSION_CONFLICT' using errcode = '40001';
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
    raise exception 'VERSION_CONFLICT' using errcode = '40001';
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

  -- Unlocked peek + Tier 2 advisory locks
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

  -- Tier 3 row lock order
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
    raise exception 'VERSION_CONFLICT' using errcode = '40001';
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
    raise exception 'VERSION_CONFLICT' using errcode = '40001';
  end if;
  v_cccd_masked := public.worker_account__internal_mask_cccd(v_cccd);

  if v_wa.worker_id is not null and v_wa.worker_id is distinct from v_worker_id then
    raise exception 'WORKER_ACCOUNT_PROFILE_MISMATCH' using errcode = 'PT409';
  end if;
  if v_wa.cccd_normalized <> v_cccd then
    raise exception 'WORKER_CCCD_MISMATCH' using errcode = 'PT409';
  end if;

  -- Idempotent timeout retry convergence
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
-- SECTION 6: Admin CCCD Correction + Directory + Search Profiles v2
-- =============================================================================

create or replace function public.worker_account_correct_cccd_admin(
  p_auth_subject uuid,
  p_actor_app_user_id uuid,
  p_worker_account_id uuid,
  p_new_cccd text,
  p_reason text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_new_cccd text := public.worker_account__internal_normalize_cccd(p_new_cccd);
  v_reason text := nullif(pg_catalog.btrim(coalesce(p_reason, '')), '');
  v_wa public.worker_accounts%rowtype;
  v_old_cccd text;
  v_peek_worker_id uuid := null;
  v_old_masked text;
  v_new_masked text;
  v_reason_id uuid;
  v_preserved_count integer := 0;
  v_entry_rec record;
  v_entry_before jsonb;
  v_entry_after jsonb;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_prior jsonb;
  v_result jsonb;
  v_wp public.worker_profiles%rowtype;
  v_profile_id uuid := null;
  v_wp_before jsonb;
  v_inspect jsonb;
  v_sib record;
begin
  perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_actor_app_user_id);

  if p_worker_account_id is null then
    raise exception 'WORKER_ACCOUNT_REQUIRED' using errcode = '22023';
  end if;
  if v_new_cccd is null then
    raise exception 'WORKER_CCCD_INVALID' using errcode = '22023';
  end if;
  if v_reason is not null and pg_catalog.length(v_reason) > 4000 then
    raise exception 'reason exceeds maximum length' using errcode = '22023';
  end if;
  if p_idempotency_key is null or pg_catalog.length(pg_catalog.btrim(p_idempotency_key)) = 0
     or pg_catalog.length(p_idempotency_key) > 128 then
    raise exception 'idempotency key required' using errcode = '22023';
  end if;

  v_prior := public.direct_entry_idempotency_begin(
    p_actor_app_user_id,
    'worker_account_correct_cccd_admin',
    p_idempotency_key,
    public.direct_entry_payload_hash(pg_catalog.jsonb_build_object(
      'worker_account_id', p_worker_account_id,
      'new_cccd', v_new_cccd,
      'reason', v_reason
    ))
  );
  if v_prior is not null then
    return v_prior;
  end if;

  select wa.cccd_normalized, wa.worker_id
    into v_old_cccd, v_peek_worker_id
    from public.worker_accounts wa
   where wa.worker_account_id = p_worker_account_id;

  if not found then
    raise exception 'WORKER_ACCOUNT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_peek_worker_id is not null then
    v_peek_worker_id := public.worker_identity__internal_resolve_canonical_worker_id(v_peek_worker_id);
    if v_peek_worker_id is not null then
      perform pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended('worker_identity_profile:' || v_peek_worker_id::text, 0)
      );
    end if;
  end if;

  if v_old_cccd < v_new_cccd then
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('worker_cccd:' || v_old_cccd, 0));
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('worker_cccd:' || v_new_cccd, 0));
  elsif v_new_cccd < v_old_cccd then
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('worker_cccd:' || v_new_cccd, 0));
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('worker_cccd:' || v_old_cccd, 0));
  else
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('worker_cccd:' || v_new_cccd, 0));
  end if;
  perform public.worker_identity__internal_lock_cccd_pair(v_old_cccd, v_new_cccd);

  select wa.*
    into v_wa
    from public.worker_accounts wa
   where wa.worker_account_id = p_worker_account_id
   for update;

  if not found then
    raise exception 'WORKER_ACCOUNT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_wa.cccd_normalized is distinct from v_old_cccd then
    raise exception 'VERSION_CONFLICT' using errcode = '40001';
  end if;

  if v_wa.account_state = 'PROVISIONING' then
    raise exception 'WORKER_ACCOUNT_NOT_PROVISIONED' using errcode = 'PT409';
  end if;

  if exists (
    select 1
      from public.worker_accounts other
     where other.cccd_normalized = v_new_cccd
       and other.worker_account_id <> v_wa.worker_account_id
  ) then
    raise exception 'WORKER_CCCD_CONFLICT' using errcode = 'PT409';
  end if;

  if v_wa.worker_id is not null then
    v_profile_id := public.worker_identity__internal_resolve_canonical_worker_id(v_wa.worker_id);
    if v_profile_id is not null then
      select wp.*
        into v_wp
        from public.worker_profiles wp
       where wp.worker_id = v_profile_id
         and wp.merged_into_worker_id is null
       for update;
      if not found then
        v_profile_id := null;
      end if;
    end if;
  end if;

  if v_profile_id is null then
    select wp.*
      into v_wp
      from public.worker_profiles wp
     where wp.national_id_normalized = v_wa.cccd_normalized
       and wp.national_id_kind = 'CCCD_12'
       and wp.merged_into_worker_id is null
     for update;

    if found then
      v_profile_id := v_wp.worker_id;
    end if;
  end if;

  if v_new_cccd is distinct from v_wa.cccd_normalized then
    v_inspect := public.worker_identity__internal_inspect_cccd(
      v_new_cccd,
      p_exclude_worker_id => v_profile_id,
      p_exclude_worker_account_id => v_wa.worker_account_id
    );
    if v_inspect->>'status' = 'NEEDS_RECONCILIATION' then
      raise exception 'WORKER_IDENTITY_REVIEW_REQUIRED' using errcode = 'PT409';
    elsif v_inspect->>'status' = 'EXISTING_PROFILE' then
      raise exception 'WORKER_CCCD_CONFLICT' using errcode = 'PT409';
    end if;
  end if;

  v_old_masked := public.worker_account__internal_mask_cccd(v_wa.cccd_normalized);
  v_new_masked := public.worker_account__internal_mask_cccd(v_new_cccd);
  v_reason_id := public.direct_entry_reason(
    p_actor_app_user_id,
    coalesce(v_reason, 'Hiệu chỉnh CCCD chủ sở hữu tài khoản NLĐ')
  );

  perform pg_catalog.set_config('app.worker_cccd_owner_correction', v_wa.worker_account_id::text, true);

  update public.worker_accounts
     set cccd_normalized = v_new_cccd,
         cccd_last4 = pg_catalog.right(v_new_cccd, 4),
         worker_id = coalesce(worker_id, v_profile_id),
         version = version + 1
   where worker_account_id = v_wa.worker_account_id
   returning * into v_wa;

  if v_profile_id is not null and (v_wp.national_id_normalized is distinct from v_new_cccd or v_wp.national_id_kind is distinct from 'CCCD_12') then
    v_wp_before := pg_catalog.to_jsonb(v_wp);

    update public.worker_profiles
       set national_id_normalized = v_new_cccd,
           national_id_kind = 'CCCD_12',
           version = version + 1,
           updated_by_user_id = p_actor_app_user_id
     where worker_id = v_profile_id
     returning * into v_wp;

    insert into public.worker_profile_revisions (
      worker_id, version, source_flow, actor_user_id, changed_fields,
      before_snapshot, after_snapshot, reason_id, reason_note
    ) values (
      v_wp.worker_id, v_wp.version, 'ADMIN_CCCD_CORRECT', p_actor_app_user_id,
      array['national_id_normalized'],
      v_wp_before, pg_catalog.to_jsonb(v_wp), v_reason_id, v_reason
    );
  end if;

  perform 1
    from public.direct_entries e
   where e.deleted_at is null
     and e.voided_at is null
     and (
       (v_profile_id is not null and e.worker_id = v_profile_id)
       or exists (
         select 1
           from public.worker_account_entry_links l
           join public.direct_entry_submissions s
             on s.submission_id = e.submission_id
          where l.entry_id = e.entry_id
            and l.worker_account_id = v_wa.worker_account_id
            and l.link_state = 'VERIFIED'
            and s.state = 'SUBMITTED'
       )
     )
   order by e.entry_id asc
   for update;

  for v_entry_rec in
    select l.link_id, e.entry_id, e.version, e.worker_details
      from public.worker_account_entry_links l
      join public.direct_entries e on e.entry_id = l.entry_id
      join public.direct_entry_submissions s on s.submission_id = e.submission_id
     where l.worker_account_id = v_wa.worker_account_id
       and l.link_state = 'VERIFIED'
       and s.state = 'SUBMITTED'
       and e.deleted_at is null
       and e.voided_at is null
     order by e.entry_id asc
     for update of l, e
  loop
    v_preserved_count := v_preserved_count + 1;

    if public.worker_account__internal_normalize_cccd(v_entry_rec.worker_details->'national_id'->>'value')
       is distinct from v_new_cccd then
      v_entry_before := public.direct_entry_entry_snapshot(v_entry_rec.entry_id);

      update public.direct_entries e
         set worker_details = pg_catalog.jsonb_set(
               e.worker_details,
               '{national_id}',
               pg_catalog.jsonb_build_object('state', 'provided', 'value', v_new_cccd),
               true
             ),
             version = e.version + 1
       where e.entry_id = v_entry_rec.entry_id
      returning e.version into v_entry_rec.version;

      v_entry_after := public.direct_entry_entry_snapshot(v_entry_rec.entry_id);
      perform public.direct_entry_write_revision(
        v_entry_rec.entry_id,
        p_actor_app_user_id,
        v_reason_id,
        v_entry_before,
        v_entry_after,
        v_entry_rec.version
      );

      update public.direct_entry_cccd_reconciliations
         set entered_national_id = v_new_cccd,
             updated_at = pg_catalog.clock_timestamp()
       where entry_id = v_entry_rec.entry_id;
    end if;

    update public.worker_account_entry_links l
       set verified_cccd_snapshot = v_new_cccd,
           verified_entry_version = v_entry_rec.version
     where l.link_id = v_entry_rec.link_id;
  end loop;

  if v_profile_id is not null and v_new_cccd is distinct from v_old_cccd then
    for v_sib in
      select e.entry_id, e.version, e.worker_details
        from public.direct_entries e
       where e.worker_id = v_profile_id
         and e.deleted_at is null
         and e.voided_at is null
         and (
           coalesce(e.worker_details->'national_id'->>'state', 'omitted') <> 'provided'
           or public.worker_identity_normalize_cccd_12(e.worker_details->'national_id'->>'value') is distinct from v_new_cccd
         )
       order by e.entry_id asc
       for update
    loop
      v_entry_before := public.direct_entry_entry_snapshot(v_sib.entry_id);

      update public.direct_entries e
         set worker_details = pg_catalog.jsonb_set(
               e.worker_details,
               '{national_id}',
               pg_catalog.jsonb_build_object('state', 'provided', 'value', v_new_cccd),
               true
             ),
             version = e.version + 1
       where e.entry_id = v_sib.entry_id;

      v_entry_after := public.direct_entry_entry_snapshot(v_sib.entry_id);
      perform public.direct_entry_write_revision(
        v_sib.entry_id,
        p_actor_app_user_id,
        v_reason_id,
        v_entry_before,
        v_entry_after,
        v_sib.version + 1
      );

      update public.direct_entry_cccd_reconciliations
         set entered_national_id = v_new_cccd,
             updated_at = pg_catalog.clock_timestamp()
       where entry_id = v_sib.entry_id;
    end loop;
  end if;

  perform pg_catalog.set_config('app.worker_cccd_owner_correction', '', true);

  insert into public.worker_account_events (
    worker_account_id, event_type, actor_auth_subject, actor_app_user_id,
    cccd_masked, payload, reason, created_at
  ) values (
    v_wa.worker_account_id,
    'CCCD_CORRECTED',
    p_auth_subject,
    p_actor_app_user_id,
    v_new_masked,
    pg_catalog.jsonb_build_object(
      'previous_cccd_masked', v_old_masked,
      'new_cccd_masked', v_new_masked,
      'worker_id', v_profile_id,
      'preserved_verified_link_count', v_preserved_count
    ),
    v_reason,
    v_now
  );

  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref, scope_kind,
    outcome, reason_id, changed_fields
  ) values (
    p_auth_subject, p_actor_app_user_id, 'worker_account_correct_cccd', 'entry_admin',
    v_wa.internal_login_code, 'all', 'APPLIED', v_reason_id,
    array['cccd_normalized', 'cccd_last4']
  );

  v_result := pg_catalog.jsonb_build_object(
    'ok', true,
    'worker_account_id', v_wa.worker_account_id,
    'worker_id', v_profile_id,
    'cccd_masked', v_new_masked,
    'cccd_last4', v_wa.cccd_last4,
    'previous_cccd_masked', v_old_masked,
    'preserved_verified_link_count', v_preserved_count,
    'version', v_wa.version
  );

  perform public.direct_entry_idempotency_finish(
    p_actor_app_user_id, 'worker_account_correct_cccd_admin', p_idempotency_key, v_result
  );
  return v_result;
end;
$function$;

revoke all on function public.worker_account_correct_cccd_admin(uuid, uuid, uuid, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_account_correct_cccd_admin(uuid, uuid, uuid, text, text, text)
  to service_role;

create or replace function public.worker_identity_list_workers_filtered(
  p_actor_app_user_id uuid,
  p_scope text,
  p_worker_id uuid default null,
  p_intake_confirmation_status text default null,
  p_project_id text default null,
  p_search text default null,
  p_page_size integer default 25,
  p_authorization_date date default null,
  p_recruiter_id uuid default null,
  p_employment_status text default null,
  p_cursor text default null,
  p_first_work_date_from date default null,
  p_first_work_date_to date default null,
  p_provider_type text default null,
  p_labor_type text default null,
  p_include_worker_account_state boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth_subject uuid;
  v_authz_managed boolean := false;
  v_can_withdraw_all boolean := false;
  v_audience jsonb;
  v_scope text;
  v_recruiter_ids uuid[];
  v_project_ids text[];
  v_team_id uuid;
  v_is_full_admin boolean := false;
  v_can_provision boolean := false;
  v_team_leader_team_id uuid := null;
  v_page_size integer := coalesce(p_page_size, 25);
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_intake_status text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_intake_confirmation_status, ''))), '');
  v_provider_type text := nullif(pg_catalog.btrim(coalesce(p_provider_type, '')), '');
  v_labor_type text := nullif(pg_catalog.btrim(coalesce(p_labor_type, '')), '');
  v_search text := nullif(pg_catalog.btrim(coalesce(p_search, '')), '');
  v_target_worker_id uuid := null;
  v_cursor_stamp timestamptz := null;
  v_cursor_id uuid := null;
  v_scanned integer := 0;
  v_items jsonb := '[]'::jsonb;
  v_next_cursor text := null;
  v_summary jsonb := pg_catalog.jsonb_build_object('total_workers', 0, 'project_count', 0, 'recruiter_count', 0);
begin
  if p_actor_app_user_id is null then
    raise exception 'actor mapping denied' using errcode = '42501';
  end if;

  select u.auth_subject, coalesce(u.authz_managed, false)
    into v_auth_subject, v_authz_managed
    from public.direct_entry_app_users u
   where u.app_user_id = p_actor_app_user_id
     and u.enabled;

  if not found or v_auth_subject is null then
    raise exception 'actor mapping denied' using errcode = '42501';
  end if;

  v_can_withdraw_all :=
    coalesce(v_authz_managed, false)
    and public.direct_entry_authz__internal_has_paired_capability(
      p_actor_app_user_id, 'duplicate_cccd_withdraw', 'ALL', null
    );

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
    v_cursor_stamp := pg_catalog.split_part(p_cursor, '|', 1)::timestamptz;
    v_cursor_id := pg_catalog.split_part(p_cursor, '|', 2)::uuid;
  end if;
  if v_search is not null then
    if pg_catalog.char_length(v_search) > 100 or v_search ~ '[[:cntrl:]]' then
      raise exception 'invalid worker search' using errcode = '22023';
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
           e.transfer_source_entry_id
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
      left join public.direct_entry_payments pay
        on pay.entry_id = e.entry_id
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
       and (
         v_search is null
         or pg_catalog.strpos(pg_catalog.lower(coalesce(e.worker_details->>'display_name', '')), pg_catalog.lower(v_search)) > 0
         or pg_catalog.strpos(pg_catalog.lower(coalesce(e.employee_code, '')), pg_catalog.lower(v_search)) > 0
         or pg_catalog.strpos(pg_catalog.lower(coalesce(wp.worker_code, '')), pg_catalog.lower(v_search)) > 0
         or (
           e.worker_id is not null
           and exists (
             select 1
               from public.worker_code_aliases wca
              where wca.worker_id = e.worker_id
                and wca.is_active
                and pg_catalog.strpos(pg_catalog.lower(wca.alias_code), pg_catalog.lower(v_search)) > 0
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
                   'can_self_withdraw', coalesce(
                     sw_ctx.cccd_canonical is not null
                     and (
                       t.created_by_user_id = p_actor_app_user_id
                       or v_can_withdraw_all
                       or sw_ctx.is_pm
                     )
                     and exists (
                       select 1
                         from public.direct_entries dup
                         join public.direct_entry_submissions ds
                           on ds.submission_id = dup.submission_id
                         join lateral (
                           select ev.status
                             from public.direct_entry_employment_status_events ev
                            where ev.entry_id = dup.entry_id
                            order by ev.version desc
                            limit 1
                         ) dst on true
                        where dup.entry_id <> t.entry_id
                          and dup.deleted_at is null
                          and dup.voided_at is null
                          and ds.state = 'SUBMITTED'
                          and dup.project_id = t.project_id
                          and dup.first_work_date = t.first_work_date
                          and dst.status in ('ON', 'OFF')
                          and dup.worker_details->'national_id'->>'state' = 'provided'
                          and public.direct_entry_canonical_national_id(dup.worker_details->'national_id'->>'value') = sw_ctx.cccd_canonical
                     ),
                     false
                   ),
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
          select coalesce(public.direct_entry_actor_is_assigned_project_manager(p_actor_app_user_id, t.project_id), false) as is_pm,
                 case
                   when t.employment_status in ('ON', 'OFF')
                    and t.worker_details->'national_id'->>'state' = 'provided'
                   then public.direct_entry_canonical_national_id(t.worker_details->'national_id'->>'value')
                   else null
                 end as cccd_canonical
        ) sw_ctx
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
  uuid, text, uuid, text, text, text, integer, date, uuid, text, text, date, date, text, text, boolean
) from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_list_workers_filtered(
  uuid, text, uuid, text, text, text, integer, date, uuid, text, text, date, date, text, text, boolean
) to service_role;

create or replace function public.worker_identity_search_profiles_v2(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_query text default null,
  p_national_id text default null,
  p_code text default null,
  p_page_size integer default 20,
  p_offset integer default 0,
  p_only_unattached boolean default false,
  p_authorization_date date default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_page_size integer := coalesce(p_page_size, 20);
  v_offset integer := coalesce(p_offset, 0);
  v_only_unattached boolean := coalesce(p_only_unattached, false);
  v_today_vn date := coalesce(p_authorization_date, public.direct_entry_authorization_date());
  v_query text := nullif(pg_catalog.btrim(coalesce(p_query, '')), '');
  v_raw_nid text := nullif(pg_catalog.btrim(coalesce(p_national_id, '')), '');
  v_raw_code text := nullif(pg_catalog.btrim(coalesce(p_code, '')), '');
  v_query_digits text := null;
  v_can_intake boolean := false;
  v_is_full_admin boolean := false;
  v_can_provision boolean := false;
  v_filter_cccd text := null;
  v_filter_nid_kind text := null;
  v_filter_code_mode boolean := false;
  v_code_resolved jsonb := null;
  v_filter_code_worker_id uuid := null;
  v_matched_entry_id uuid := null;
  v_filter_name_folded text := null;
  v_filter_name_tokens text[] := null;
  v_matched_via text := 'LIST';
  v_total integer := 0;
  v_items jsonb := '[]'::jsonb;
begin
  if not public.worker_identity__internal_can_view_any(p_auth_subject, p_app_user_id) then
    raise exception 'WORKER_IDENTITY_ACCESS_DENIED' using errcode = '42501';
  end if;

  if v_page_size < 1 or v_page_size > 50 or v_offset < 0 or v_offset > 5000 then
    raise exception 'WORKER_SEARCH_PAGE_INVALID' using errcode = '22023';
  end if;

  if (v_query is not null and (pg_catalog.char_length(v_query) > 200 or v_query ~ '[[:cntrl:]]'))
     or (v_raw_nid is not null and (pg_catalog.char_length(v_raw_nid) > 64 or v_raw_nid ~ '[[:cntrl:]]'))
     or (v_raw_code is not null and (pg_catalog.char_length(v_raw_code) > 64 or v_raw_code ~ '[[:cntrl:]]')) then
    raise exception 'WORKER_SEARCH_QUERY_INVALID' using errcode = '22023';
  end if;

  v_can_intake := public.worker_identity__internal_can_intake(p_auth_subject, p_app_user_id);

  begin
    perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);
    v_is_full_admin := true;
  exception when insufficient_privilege then
    v_is_full_admin := false;
  end;

  begin
    perform public.direct_entry_assert_actor_external_account_provisioner(p_auth_subject, p_app_user_id);
    v_can_provision := true;
  exception when insufficient_privilege then
    v_can_provision := false;
  end;

  if v_raw_nid is not null then
    v_filter_cccd := public.worker_identity_normalize_cccd_12(v_raw_nid);
    if v_filter_cccd is null then
      raise exception 'WORKER_NATIONAL_ID_INVALID' using errcode = '22023';
    end if;
    v_filter_nid_kind := 'CCCD_12';
    v_matched_via := 'CCCD';
  end if;

  if v_raw_code is not null then
    v_filter_code_mode := true;
    v_code_resolved := public.worker_identity_resolve_code(v_raw_code);
    if coalesce((v_code_resolved->>'found')::boolean, false)
       and nullif(v_code_resolved->>'worker_id', '') is not null then
      v_filter_code_worker_id := (v_code_resolved->>'worker_id')::uuid;
      v_matched_entry_id := nullif(v_code_resolved->>'entry_id', '')::uuid;
    end if;
    v_matched_via := 'CODE';
  end if;

  if v_query is not null then
    v_query_digits := pg_catalog.regexp_replace(v_query, '[\s\-]+', '', 'g');
    if not v_filter_code_mode and (v_query ~* '^NLD-[0-9]{7,}$' or v_query ~* '^hrp-[0-9]{4}-[0-9]{6}$') then
      v_filter_code_mode := true;
      v_code_resolved := public.worker_identity_resolve_code(v_query);
      if coalesce((v_code_resolved->>'found')::boolean, false)
         and nullif(v_code_resolved->>'worker_id', '') is not null then
        v_filter_code_worker_id := (v_code_resolved->>'worker_id')::uuid;
        v_matched_entry_id := nullif(v_code_resolved->>'entry_id', '')::uuid;
      end if;
      v_matched_via := 'CODE';
    elsif v_filter_cccd is null and public.worker_identity_normalize_cccd_12(v_query) is not null then
      v_filter_cccd := public.worker_identity_normalize_cccd_12(v_query);
      v_filter_nid_kind := 'CCCD_12';
      v_matched_via := 'CCCD';
    elsif v_filter_cccd is null
          and v_query_digits ~ '^[0-9]{9}$'
          and v_query_digits <> '000000000' then
      v_filter_cccd := v_query_digits;
      v_filter_nid_kind := 'CMND_9';
      v_matched_via := 'CCCD';
    else
      v_filter_name_folded := nullif(public.worker_identity_fold_vietnamese(v_query), '');
      v_filter_name_tokens := case
        when v_filter_name_folded is not null
          then pg_catalog.regexp_split_to_array(v_filter_name_folded, '\s+')
        else array[pg_catalog.lower(v_query)]
      end;
      if v_matched_via = 'LIST' then
        v_matched_via := 'NAME';
      end if;
    end if;
  end if;

  if v_filter_code_mode and v_filter_code_worker_id is null then
    return pg_catalog.jsonb_build_object(
      'items', '[]'::jsonb,
      'total', 0,
      'page_size', v_page_size,
      'offset', v_offset
    );
  end if;

  with matched as (
    select wp.*
      from public.worker_profiles wp
     where wp.merged_into_worker_id is null
       and (
         v_filter_cccd is null
         or (wp.national_id_kind = v_filter_nid_kind and wp.national_id_normalized = v_filter_cccd)
       )
       and (v_filter_code_worker_id is null or wp.worker_id = v_filter_code_worker_id)
       and (
         v_filter_name_tokens is null
         or not exists (
           select 1
             from pg_catalog.unnest(v_filter_name_tokens) as tok(token)
            where tok.token <> ''
              and pg_catalog.strpos(public.worker_identity_fold_vietnamese(wp.display_name), tok.token) = 0
         )
       )
       and (
         not v_only_unattached
         or not exists (
           select 1
             from public.direct_entries e
            where e.worker_id = wp.worker_id
              and e.deleted_at is null
              and e.voided_at is null
         )
       )
       and public.worker_identity__internal_can_view_profile(p_auth_subject, p_app_user_id, wp.worker_id)
  ),
  counted as (
    select count(*)::integer as total from matched
  ),
  paged as (
    select m.*
      from matched m
     order by m.updated_at desc, m.worker_id desc
     limit v_page_size
    offset v_offset
  )
  select (select total from counted),
         coalesce(
           (
             select pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'worker_id', p.worker_id,
                        'worker_code', p.worker_code,
                        'identity_status', p.identity_status,
                        'display_name', p.display_name,
                        'date_of_birth', case when p.date_of_birth is null then null else pg_catalog.to_char(p.date_of_birth, 'YYYY-MM-DD') end,
                        'gender', p.gender,
                        'phone', case when v_can_intake then p.phone else null end,
                        'address', case when v_can_intake then p.address else null end,
                        'national_id_kind', p.national_id_kind,
                        'national_id_masked', public.worker_identity__internal_mask_cccd(p.national_id_normalized),
                        'national_id', case when v_can_intake then p.national_id_normalized else null end,
                        'cccd_ref', case when p.national_id_kind = 'CCCD_12' then public.worker_identity__internal_cccd_ref(p.national_id_normalized) else null end,
                        'version', p.version,
                        'cccd_locked', public.worker_identity__internal_profile_cccd_locked(p.worker_id),
                        'worker_account_id', case
                          when wa.worker_account_id is not null and wa.account_state in ('ACTIVE', 'LOCKED')
                            then wa.worker_account_id
                          else null
                        end,
                        'worker_account_linked', (wa.worker_account_id is not null and wa.account_state in ('ACTIVE', 'LOCKED')),
                        'can_reset_worker_password', (
                          v_is_full_admin
                          and wa.worker_account_id is not null
                          and wa.account_state in ('ACTIVE', 'LOCKED')
                        ),
                        'worker_account_state', case
                          when not v_can_provision then null
                          when p.national_id_kind is distinct from 'CCCD_12'
                            or public.worker_account__internal_normalize_cccd(p.national_id_normalized) is null
                            then 'MISSING_CCCD'
                          when wa.worker_account_id is not null and wa.account_state in ('ACTIVE', 'LOCKED')
                            then 'EXISTS'
                          when p.identity_status not in ('VERIFIED', 'PENDING_VERIFICATION')
                            then 'NEEDS_VERIFICATION'
                          else 'AVAILABLE'
                        end,
                        'episode_count', coalesce(ep.episode_count, 0),
                        'active_episode_count', coalesce(ep.active_episode_count, 0),
                        'off_episode_count', coalesce(ep.off_episode_count, 0),
                        'matched_via', v_matched_via,
                        'matched_entry_id', case when v_matched_via = 'CODE' then v_matched_entry_id else null end,
                        'created_at', p.created_at,
                        'updated_at', p.updated_at
                      )
                      order by p.updated_at desc, p.worker_id desc
                    )
               from paged p
               left join lateral (
                 select wa_row.*
                   from public.worker_accounts wa_row
                  where wa_row.worker_id = p.worker_id
                     or (
                       wa_row.worker_id is null
                       and p.national_id_kind = 'CCCD_12'
                       and p.national_id_normalized is not null
                       and wa_row.cccd_normalized = p.national_id_normalized
                     )
                  order by (wa_row.worker_id = p.worker_id) desc, wa_row.created_at asc
                  limit 1
               ) wa on true
               left join lateral (
                 select count(*)::integer as episode_count,
                        count(*) filter (where est.latest_status = 'ON')::integer as active_episode_count,
                        count(*) filter (where est.latest_status = 'OFF')::integer as off_episode_count
                   from public.direct_entries e
                   left join lateral (
                     select coalesce((
                       select ev.status
                         from public.direct_entry_employment_status_events ev
                        where ev.entry_id = e.entry_id
                          and ev.effective_date <= v_today_vn
                          and not exists (
                            select 1
                              from public.direct_entry_employment_status_events sup
                             where sup.supersedes_event_id = ev.event_id
                          )
                        order by ev.effective_date desc, ev.version desc
                        limit 1
                     ), 'UNCONFIRMED') as latest_status
                   ) est on true
                  where e.worker_id = p.worker_id
                    and e.deleted_at is null
                    and e.voided_at is null
               ) ep on true
           ),
           '[]'::jsonb
         )
    into v_total, v_items;

  return pg_catalog.jsonb_build_object(
    'items', v_items,
    'total', coalesce(v_total, 0),
    'page_size', v_page_size,
    'offset', v_offset
  );
end;
$function$;

revoke all on function public.worker_identity_search_profiles_v2(
  uuid, uuid, text, text, text, integer, integer, boolean, date
) from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_search_profiles_v2(
  uuid, uuid, text, text, text, integer, integer, boolean, date
) to service_role;

-- =============================================================================
-- SECTION 7: Root-Profile Scoped Worker Portal & Attendance RPCs (0-Episode Safe)
-- =============================================================================

create or replace function public.worker_portal_get_profile(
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
  v_wa public.worker_accounts%rowtype;
  v_wp public.worker_profiles%rowtype;
  v_has_wp boolean := false;
  v_verified_count integer := 0;
begin
  v_wa := public.worker_account__internal_assert_worker_session(p_auth_subject, p_app_user_id);

  if v_wa.worker_id is not null then
    select wp.*
      into v_wp
      from public.worker_profiles wp
     where wp.worker_id = v_wa.worker_id;
    v_has_wp := found;
  end if;

  select count(*)::integer
    into v_verified_count
    from public.worker_account_entry_links l
    join public.direct_entries e on e.entry_id = l.entry_id
    join public.direct_entry_submissions s on s.submission_id = e.submission_id
   where l.worker_account_id = v_wa.worker_account_id
     and l.link_state = 'VERIFIED'
     and s.state = 'SUBMITTED'
     and e.deleted_at is null
     and e.voided_at is null
     and (v_wa.worker_id is null or e.worker_id = v_wa.worker_id);

  return pg_catalog.jsonb_build_object(
    'worker_account_id', v_wa.worker_account_id,
    'worker_id', case when v_has_wp then v_wp.worker_id else v_wa.worker_id end,
    'worker_code', case when v_has_wp then v_wp.worker_code else null end,
    'app_user_id', v_wa.app_user_id,
    'display_name', coalesce(
      case when v_has_wp then nullif(pg_catalog.btrim(v_wp.display_name), '') else null end,
      v_wa.display_name
    ),
    'cccd_masked', public.worker_account__internal_mask_cccd(v_wa.cccd_normalized),
    'cccd_last4', v_wa.cccd_last4,
    'account_state', v_wa.account_state,
    'activated_at', v_wa.activated_at,
    'must_change_password', v_wa.must_change_password,
    'password_changed_at', v_wa.password_changed_at,
    'verified_episode_count', coalesce(v_verified_count, 0),
    'version', v_wa.version
  );
end;
$function$;

revoke all on function public.worker_portal_get_profile(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_get_profile(uuid, uuid)
  to service_role;

create or replace function public.worker_portal_list_episodes(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_page integer default 1,
  p_page_size integer default 25
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_wa public.worker_accounts%rowtype;
  v_page integer := coalesce(p_page, 1);
  v_page_size integer := coalesce(p_page_size, 25);
  v_today_vn date := public.direct_entry_authorization_date();
  v_total integer := 0;
  v_episodes jsonb := '[]'::jsonb;
begin
  v_wa := public.worker_account__internal_assert_worker_session(p_auth_subject, p_app_user_id);

  if v_page < 1 or v_page > 1000 then
    raise exception 'WORKER_PAGE_INVALID' using errcode = '22023';
  end if;
  if v_page_size < 1 or v_page_size > 100 then
    raise exception 'WORKER_PAGE_SIZE_INVALID' using errcode = '22023';
  end if;

  select count(*)::integer
    into v_total
    from public.worker_account_entry_links l
    join public.direct_entries e on e.entry_id = l.entry_id
    join public.direct_entry_submissions s on s.submission_id = e.submission_id
   where l.worker_account_id = v_wa.worker_account_id
     and l.link_state = 'VERIFIED'
     and s.state = 'SUBMITTED'
     and e.deleted_at is null
     and e.voided_at is null
     and (v_wa.worker_id is null or e.worker_id = v_wa.worker_id);

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'entry_id', t.entry_id,
        'link_id', t.link_id,
        'employee_code', t.employee_code,
        'project_id', t.project_id,
        'project_name', t.project_name,
        'first_work_date', t.first_work_date,
        'labor_type', t.labor_type,
        'labor_type_display', t.labor_type_display,
        'provider_type', t.provider_type,
        'employment_status', t.employment_status,
        'employment_status_effective_date', t.employment_status_effective_date,
        'leave_date', t.leave_date,
        'verified_at', t.verified_at,
        'entry_version', t.entry_version
      )
      order by t.first_work_date desc, t.created_at desc, t.entry_id asc
    ),
    '[]'::jsonb
  )
    into v_episodes
    from (
      select
        e.entry_id,
        l.link_id,
        e.employee_code,
        e.project_id,
        coalesce(pr.display_name, e.project_id) as project_name,
        e.first_work_date,
        e.labor_type,
        coalesce(lt.display_name, e.labor_type) as labor_type_display,
        e.provider_type,
        coalesce(st.status, 'UNCONFIRMED') as employment_status,
        st.effective_date as employment_status_effective_date,
        st.leave_date,
        l.verified_at,
        e.version as entry_version,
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
      left join public.direct_entry_labor_types lt
        on lt.labor_type_key = e.labor_type
      left join lateral (
        select es.status, es.effective_date, es.leave_date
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
      limit v_page_size offset (v_page - 1) * v_page_size
    ) t;

  return pg_catalog.jsonb_build_object(
    'worker_account_id', v_wa.worker_account_id,
    'page', v_page,
    'page_size', v_page_size,
    'total', v_total,
    'episodes', v_episodes
  );
end;
$function$;

revoke all on function public.worker_portal_list_episodes(uuid, uuid, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_list_episodes(uuid, uuid, integer, integer)
  to service_role;

create or replace function public.worker_portal_get_episode_detail(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_entry_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_wa public.worker_accounts%rowtype;
  v_link public.worker_account_entry_links%rowtype;
  v_entry public.direct_entries%rowtype;
  v_today_vn date := public.direct_entry_authorization_date();
  v_project_name text;
  v_labor_type_display text;
  v_team_name text;
  v_recruiter_name text;
  v_current_status text := 'UNCONFIRMED';
  v_current_effective_date date := null;
  v_current_leave_date date := null;
  v_status_history jsonb := '[]'::jsonb;
  v_cccd_masked text;
  v_address_masked text;
  v_phone_masked text;
begin
  v_wa := public.worker_account__internal_assert_worker_session(p_auth_subject, p_app_user_id);

  if p_entry_id is null then
    raise exception 'WORKER_ENTRY_REQUIRED' using errcode = '22023';
  end if;

  select l.*
    into v_link
    from public.worker_account_entry_links l
    join public.direct_entries e on e.entry_id = l.entry_id
    join public.direct_entry_submissions s on s.submission_id = e.submission_id
   where l.worker_account_id = v_wa.worker_account_id
     and l.entry_id = p_entry_id
     and l.link_state = 'VERIFIED'
     and s.state = 'SUBMITTED'
     and e.deleted_at is null
     and e.voided_at is null
     and (v_wa.worker_id is null or e.worker_id = v_wa.worker_id);

  if not found then
    raise exception 'WORKER_EPISODE_NOT_FOUND' using errcode = 'P0002';
  end if;

  select e.*
    into v_entry
    from public.direct_entries e
   where e.entry_id = p_entry_id;

  select pr.display_name into v_project_name
    from public.direct_entry_projects pr
   where pr.project_id = v_entry.project_id;

  select lt.display_name into v_labor_type_display
    from public.direct_entry_labor_types lt
   where lt.labor_type_key = v_entry.labor_type;

  select coalesce(t.display_name, t.code) into v_team_name
    from public.teams t
   where t.team_id = v_entry.team_id;

  select r.display_name into v_recruiter_name
    from public.recruiters r
   where r.recruiter_id = v_entry.recruiter_id;

  v_cccd_masked := public.worker_account__internal_mask_cccd(v_wa.cccd_normalized);
  v_address_masked := case
    when v_entry.worker_details->'address'->>'state' = 'provided'
      then public.worker_account__internal_mask_address(v_entry.worker_details->'address'->>'value')
    else null
  end;
  v_phone_masked := case
    when v_entry.worker_details->'phone'->>'state' = 'provided'
      then public.worker_account__internal_mask_phone(v_entry.worker_details->'phone'->>'value')
    else null
  end;

  select es.status, es.effective_date, es.leave_date
    into v_current_status, v_current_effective_date, v_current_leave_date
    from public.direct_entry_employment_status_events es
   where es.entry_id = v_entry.entry_id
     and (es.effective_date is null or es.effective_date <= v_today_vn)
     and not exists (
       select 1
         from public.direct_entry_employment_status_events sup
        where sup.supersedes_event_id = es.event_id
     )
   order by es.effective_date desc nulls last, es.version desc
   limit 1;

  v_current_status := coalesce(v_current_status, 'UNCONFIRMED');

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'event_id', es.event_id,
        'status', es.status,
        'effective_date', es.effective_date,
        'leave_date', es.leave_date,
        'version', es.version,
        'applied_at', es.applied_at
      )
      order by es.effective_date desc nulls last, es.version desc
    ),
    '[]'::jsonb
  )
    into v_status_history
    from public.direct_entry_employment_status_events es
   where es.entry_id = v_entry.entry_id
     and (es.effective_date is null or es.effective_date <= v_today_vn)
     and not exists (
       select 1
         from public.direct_entry_employment_status_events sup
        where sup.supersedes_event_id = es.event_id
     );

  return pg_catalog.jsonb_build_object(
    'worker_account_id', v_wa.worker_account_id,
    'entry_id', v_entry.entry_id,
    'link_id', v_link.link_id,
    'verified_at', v_link.verified_at,
    'employee_code', v_entry.employee_code,
    'project_id', v_entry.project_id,
    'project_name', coalesce(v_project_name, v_entry.project_id),
    'first_work_date', v_entry.first_work_date,
    'labor_type', v_entry.labor_type,
    'labor_type_display', coalesce(v_labor_type_display, v_entry.labor_type),
    'provider_type', v_entry.provider_type,
    'team_name', v_team_name,
    'recruiter_name', v_recruiter_name,
    'employment_status', v_current_status,
    'employment_status_effective_date', v_current_effective_date,
    'leave_date', v_current_leave_date,
    'display_name', coalesce(nullif(pg_catalog.btrim(v_entry.worker_details->>'display_name'), ''), v_wa.display_name),
    'gender', v_entry.worker_details->'gender'->>'value',
    'date_of_birth', v_entry.worker_details->'date_of_birth'->>'value',
    'cccd_masked', v_cccd_masked,
    'cccd_last4', v_wa.cccd_last4,
    'address_masked', v_address_masked,
    'phone_masked', v_phone_masked,
    'entry_version', v_entry.version,
    'employment_status_history', v_status_history
  );
end;
$function$;

revoke all on function public.worker_portal_get_episode_detail(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_get_episode_detail(uuid, uuid, uuid)
  to service_role;

create or replace function public.worker_portal_get_apply_contact(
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
  v_wa public.worker_accounts%rowtype;
  v_wp public.worker_profiles%rowtype;
  v_has_wp boolean := false;
  v_phone_raw text := null;
  v_phone_masked text := null;
  v_display_name text := null;
begin
  v_wa := public.worker_account__internal_assert_worker_session(p_auth_subject, p_app_user_id);

  if v_wa.worker_id is not null then
    select wp.*
      into v_wp
      from public.worker_profiles wp
     where wp.worker_id = v_wa.worker_id;
    v_has_wp := found;
  end if;

  select
    case
      when e.worker_details->'phone'->>'state' = 'provided'
        then nullif(pg_catalog.btrim(e.worker_details->'phone'->>'value'), '')
      else null
    end as phone_raw,
    coalesce(
      case when v_has_wp then nullif(pg_catalog.btrim(v_wp.display_name), '') else null end,
      nullif(pg_catalog.btrim(v_wa.display_name), ''),
      nullif(pg_catalog.btrim(e.worker_details->>'display_name'), '')
    ) as resolved_name
    into v_phone_raw, v_display_name
    from public.worker_account_entry_links l
    join public.direct_entries e on e.entry_id = l.entry_id
    join public.direct_entry_submissions s on s.submission_id = e.submission_id
   where l.worker_account_id = v_wa.worker_account_id
     and l.link_state = 'VERIFIED'
     and s.state = 'SUBMITTED'
     and e.deleted_at is null
     and e.voided_at is null
     and (v_wa.worker_id is null or e.worker_id = v_wa.worker_id)
   order by
     (
       e.worker_details->'phone'->>'state' = 'provided'
       and nullif(pg_catalog.btrim(e.worker_details->'phone'->>'value'), '') is not null
     ) desc,
     e.first_work_date desc nulls last,
     e.created_at desc,
     e.entry_id asc
   limit 1;

  v_display_name := coalesce(
    case when v_has_wp then nullif(pg_catalog.btrim(v_wp.display_name), '') else null end,
    v_display_name,
    nullif(pg_catalog.btrim(v_wa.display_name), '')
  );
  if v_phone_raw is null and v_has_wp then
    v_phone_raw := nullif(pg_catalog.btrim(v_wp.phone), '');
  end if;
  if v_phone_raw is not null then
    v_phone_masked := public.worker_account__internal_mask_phone(v_phone_raw);
  end if;

  return pg_catalog.jsonb_build_object(
    'display_name', v_display_name,
    'phone_raw', v_phone_raw,
    'phone_masked', v_phone_masked
  );
end;
$function$;

revoke all on function public.worker_portal_get_apply_contact(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_get_apply_contact(uuid, uuid)
  to service_role;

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
as $function$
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
      and (v_wa.worker_id is null or e.worker_id = v_wa.worker_id)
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
$function$;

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
as $function$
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
        and (v_wa.worker_id is null or e.worker_id = v_wa.worker_id)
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

  select e.*
    into v_entry
  from public.direct_entries e
  join public.worker_account_entry_links l
    on l.entry_id = e.entry_id
  where e.entry_id = v_selected_entry_id
    and l.worker_account_id = v_worker_account_id
    and l.link_state = 'VERIFIED'
    and (v_wa.worker_id is null or e.worker_id = v_wa.worker_id)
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
$function$;

revoke all on function public.worker_attendance_record_punch(
  uuid, uuid, uuid, uuid, text, uuid, uuid, text, double precision, double precision, double precision,
  timestamp with time zone, boolean, text, text, bigint, text, text, double precision, integer, integer, boolean, text, integer
) from public, anon, authenticated, service_role;
grant execute on function public.worker_attendance_record_punch(
  uuid, uuid, uuid, uuid, text, uuid, uuid, text, double precision, double precision, double precision,
  timestamp with time zone, boolean, text, text, bigint, text, text, double precision, integer, integer, boolean, text, integer
) to service_role;

-- =============================================================================
-- SECTION 8: Per-Field Root Profile Merge Selection & Already-Merged Backfill
-- =============================================================================

create or replace function public.worker_identity__internal_parse_flexible_date(
  p_raw text
)
returns date
language plpgsql
immutable
set search_path = pg_catalog
as $function$
declare
  v_trimmed text := nullif(pg_catalog.btrim(coalesce(p_raw, '')), '');
  v_parts text[];
  v_year integer;
  v_month integer;
  v_day integer;
  v_date date;
begin
  if v_trimmed is null then
    return null;
  end if;

  if v_trimmed ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    v_year := pg_catalog.substr(v_trimmed, 1, 4)::integer;
    v_month := pg_catalog.substr(v_trimmed, 6, 2)::integer;
    v_day := pg_catalog.substr(v_trimmed, 9, 2)::integer;
  elsif v_trimmed ~ '^[0-9]{1,2}[/\.-][0-9]{1,2}[/\.-][0-9]{4}$' then
    v_parts := pg_catalog.regexp_split_to_array(v_trimmed, '[/\.-]');
    if pg_catalog.array_length(v_parts, 1) <> 3 then
      return null;
    end if;
    v_day := v_parts[1]::integer;
    v_month := v_parts[2]::integer;
    v_year := v_parts[3]::integer;
  else
    return null;
  end if;

  if v_year < 1900 or v_year > 2100 or v_month < 1 or v_month > 12 or v_day < 1 or v_day > 31 then
    return null;
  end if;

  begin
    v_date := pg_catalog.make_date(v_year, v_month, v_day);
  exception when others then
    return null;
  end;

  return v_date;
end;
$function$;

revoke all on function public.worker_identity__internal_parse_flexible_date(text)
  from public, anon, authenticated, service_role;

create or replace function public.worker_identity__internal_normalize_field_value(
  p_field text,
  p_worker_details jsonb
)
returns text
language plpgsql
immutable
set search_path = pg_catalog, public
as $function$
declare
  v_node jsonb;
  v_state text;
  v_raw text := null;
  v_clean text := null;
  v_folded text := null;
  v_date date;
  v_digits text;
begin
  if p_field is null or p_worker_details is null or pg_catalog.jsonb_typeof(p_worker_details) <> 'object' then
    return null;
  end if;

  if p_field = 'display_name' then
    v_node := p_worker_details->'display_name';
    if pg_catalog.jsonb_typeof(v_node) = 'object' then
      v_state := v_node->>'state';
      if v_state is distinct from 'provided' then
        return null;
      end if;
      v_raw := v_node->>'value';
    elsif pg_catalog.jsonb_typeof(v_node) = 'string' then
      v_raw := p_worker_details->>'display_name';
    else
      return null;
    end if;

    v_clean := nullif(
      pg_catalog.regexp_replace(
        pg_catalog.btrim(normalize(coalesce(v_raw, ''), NFC)),
        '\s+',
        ' ',
        'g'
      ),
      ''
    );
    if v_clean is null or v_clean ~ '[[:cntrl:]]' or pg_catalog.char_length(v_clean) > 256 then
      return null;
    end if;
    v_folded := pg_catalog.lower(v_clean);
    if v_folded in ('-', '--', '---', '?', '...', 'n/a', 'na', 'none', 'null', 'unknown', 'chưa rõ', 'chua ro', 'không', 'khong', 'không có', 'khong co') then
      return null;
    end if;
    return v_clean;
  end if;

  if p_field not in (
    'date_of_birth',
    'gender',
    'phone',
    'address',
    'national_id_issued_at',
    'national_id_issued_place'
  ) then
    return null;
  end if;

  v_node := p_worker_details->p_field;
  if v_node is null or pg_catalog.jsonb_typeof(v_node) <> 'object' then
    return null;
  end if;
  if (v_node->>'state') is distinct from 'provided' then
    return null;
  end if;
  v_raw := v_node->>'value';

  if p_field in ('date_of_birth', 'national_id_issued_at') then
    v_date := public.worker_identity__internal_parse_flexible_date(v_raw);
    if v_date is null then
      return null;
    end if;
    return pg_catalog.to_char(v_date, 'YYYY-MM-DD');
  end if;

  if p_field = 'gender' then
    v_clean := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(v_raw, ''))), '');
    if v_clean in ('MALE', 'NAM') then
      return 'MALE';
    elsif v_clean in ('FEMALE', 'NỮ', 'NU') then
      return 'FEMALE';
    elsif v_clean in ('OTHER', 'KHÁC', 'KHAC') then
      return 'OTHER';
    end if;
    return null;
  end if;

  v_clean := nullif(
    pg_catalog.regexp_replace(
      pg_catalog.btrim(normalize(coalesce(v_raw, ''), NFC)),
      '\s+',
      ' ',
      'g'
    ),
    ''
  );
  if v_clean is null or v_clean ~ '[[:cntrl:]]' then
    return null;
  end if;

  v_folded := pg_catalog.lower(v_clean);
  if v_folded in ('-', '--', '---', '?', '...', 'n/a', 'na', 'none', 'null', 'unknown', 'chưa rõ', 'chua ro', 'không', 'khong', 'không có', 'khong co', '0') then
    return null;
  end if;

  if p_field = 'phone' then
    if pg_catalog.char_length(v_clean) > 64 then
      return null;
    end if;
    v_digits := pg_catalog.regexp_replace(v_clean, '[^0-9]', '', 'g');
    if pg_catalog.length(v_digits) < 8 or v_digits ~ '^0+$' then
      return null;
    end if;
    return v_clean;
  elsif p_field = 'address' then
    if pg_catalog.char_length(v_clean) > 500 then
      return null;
    end if;
    return v_clean;
  elsif p_field = 'national_id_issued_place' then
    if pg_catalog.char_length(v_clean) > 256 then
      return null;
    end if;
    return v_clean;
  end if;

  return null;
end;
$function$;

revoke all on function public.worker_identity__internal_normalize_field_value(text, jsonb)
  from public, anon, authenticated, service_role;

create or replace function public.worker_identity__internal_field_last_modified(
  p_entry_id uuid,
  p_field text,
  p_current_normalized text,
  p_fallback timestamptz
)
returns timestamptz
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_found_at timestamptz := null;
begin
  if p_entry_id is null or p_field is null or p_current_normalized is null then
    return p_fallback;
  end if;

  select r.created_at
    into v_found_at
    from public.direct_entry_revisions r
    left join public.direct_entry_worker_revision_snapshots s
      on s.revision_id = r.revision_id
   cross join lateral (
     select coalesce(s.before_snapshot->'worker_details', r.before_snapshot->'worker_details') as before_wd,
            coalesce(s.after_snapshot->'worker_details', r.after_snapshot->'worker_details') as after_wd,
            (s.before_snapshot is not null or r.before_snapshot is not null) as has_before
   ) snap
   where r.entry_id = p_entry_id
     and snap.has_before
     and snap.after_wd is not null
     and public.worker_identity__internal_normalize_field_value(p_field, snap.after_wd) = p_current_normalized
     and public.worker_identity__internal_normalize_field_value(p_field, snap.before_wd)
         is distinct from p_current_normalized
   order by r.created_at desc, r.version desc, r.revision_id desc
   limit 1;

  return coalesce(v_found_at, p_fallback);
end;
$function$;

revoke all on function public.worker_identity__internal_field_last_modified(uuid, text, text, timestamptz)
  from public, anon, authenticated, service_role;

create or replace function public.worker_identity__internal_propose_profile_fields(
  p_entry_ids uuid[]
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_fields text[] := array[
    'display_name',
    'date_of_birth',
    'gender',
    'phone',
    'address',
    'national_id_issued_at',
    'national_id_issued_place'
  ];
  v_field text;
  v_proposed jsonb := '{}'::jsonb;
  v_provenance jsonb := '{}'::jsonb;
  v_entry_candidates jsonb := '{}'::jsonb;
  v_winner record;
  v_e record;
  v_norm text;
  v_chosen_at timestamptz;
  v_entry_map jsonb;
  v_win_entry_id uuid;
begin
  if p_entry_ids is null or pg_catalog.cardinality(p_entry_ids) = 0 then
    foreach v_field in array v_fields loop
      v_proposed := v_proposed || pg_catalog.jsonb_build_object(v_field, null);
    end loop;
    return pg_catalog.jsonb_build_object(
      'proposed_fields', v_proposed,
      'field_provenance', v_provenance,
      'entry_field_candidates', v_entry_candidates
    );
  end if;

  for v_e in
    select e.entry_id
      from public.direct_entries e
     where e.entry_id = any(p_entry_ids)
       and e.deleted_at is null
       and e.voided_at is null
     order by e.entry_id asc
  loop
    v_entry_candidates := v_entry_candidates || pg_catalog.jsonb_build_object(v_e.entry_id::text, '{}'::jsonb);
  end loop;

  foreach v_field in array v_fields loop
    v_win_entry_id := null;

    select cand.entry_id,
           cand.employee_code,
           cand.first_work_date,
           cand.created_at,
           cand.norm_val,
           cand.chosen_at
      into v_winner
      from (
        select e.entry_id,
               e.employee_code,
               e.first_work_date,
               e.created_at,
               nv.norm_val,
               public.worker_identity__internal_field_last_modified(
                 e.entry_id, v_field, nv.norm_val, e.created_at
               ) as chosen_at
          from public.direct_entries e
          cross join lateral (
            select public.worker_identity__internal_normalize_field_value(v_field, e.worker_details) as norm_val
          ) nv
         where e.entry_id = any(p_entry_ids)
           and e.deleted_at is null
           and e.voided_at is null
           and nv.norm_val is not null
      ) cand
     order by cand.chosen_at desc,
              cand.first_work_date desc nulls last,
              cand.created_at desc,
              cand.entry_id desc
     limit 1;

    if found then
      v_win_entry_id := v_winner.entry_id;
      v_proposed := v_proposed || pg_catalog.jsonb_build_object(v_field, v_winner.norm_val);
      v_provenance := v_provenance || pg_catalog.jsonb_build_object(
        v_field,
        pg_catalog.jsonb_build_object(
          'source_entry_id', v_winner.entry_id,
          'source_employee_code', v_winner.employee_code,
          'chosen_at', pg_catalog.to_char(v_winner.chosen_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
          'first_work_date', case
            when v_winner.first_work_date is not null
              then pg_catalog.to_char(v_winner.first_work_date, 'YYYY-MM-DD')
            else null
          end,
          'entry_created_at', pg_catalog.to_char(v_winner.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
          'value', v_winner.norm_val
        )
      );
    else
      v_proposed := v_proposed || pg_catalog.jsonb_build_object(v_field, null);
    end if;

    for v_e in
      select e.entry_id, e.created_at, e.worker_details
        from public.direct_entries e
       where e.entry_id = any(p_entry_ids)
         and e.deleted_at is null
         and e.voided_at is null
       order by e.entry_id asc
    loop
      v_norm := public.worker_identity__internal_normalize_field_value(v_field, v_e.worker_details);
      if v_norm is not null then
        v_chosen_at := public.worker_identity__internal_field_last_modified(
          v_e.entry_id, v_field, v_norm, v_e.created_at
        );
      else
        v_chosen_at := null;
      end if;

      v_entry_map := coalesce(v_entry_candidates->(v_e.entry_id::text), '{}'::jsonb) ||
        pg_catalog.jsonb_build_object(
          v_field,
          pg_catalog.jsonb_build_object(
            'value', v_norm,
            'last_modified_at', case
              when v_chosen_at is not null
                then pg_catalog.to_char(v_chosen_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
              else null
            end,
            'selected', (v_win_entry_id is not null and v_e.entry_id = v_win_entry_id)
          )
        );
      v_entry_candidates := pg_catalog.jsonb_set(
        v_entry_candidates,
        array[v_e.entry_id::text],
        v_entry_map,
        true
      );
    end loop;
  end loop;

  return pg_catalog.jsonb_build_object(
    'proposed_fields', v_proposed,
    'field_provenance', v_provenance,
    'entry_field_candidates', v_entry_candidates
  );
end;
$function$;

revoke all on function public.worker_identity__internal_propose_profile_fields(uuid[])
  from public, anon, authenticated, service_role;

create or replace function public.worker_identity_list_review_holds_paged(
  p_actor_app_user_id uuid,
  p_status text default 'OPEN',
  p_limit integer default 50,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_status text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_status, 'OPEN')));
  v_limit integer := greatest(1, least(100, coalesce(p_limit, 50)));
  v_offset integer := coalesce(p_offset, 0);
  v_today_vn date := public.direct_entry_authorization_date();
  v_total_count integer := 0;
  v_items jsonb := '[]'::jsonb;
begin
  perform public.worker_identity__internal_assert_review_hold_ops(p_actor_app_user_id);

  if v_status not in ('OPEN', 'RESOLVED', 'ALL') then
    raise exception 'REVIEW_HOLD_QUERY_INVALID' using errcode = '22023';
  end if;
  if v_offset < 0 then
    raise exception 'REVIEW_HOLD_QUERY_INVALID' using errcode = '22023';
  end if;

  select count(*)::integer
    into v_total_count
    from public.worker_identity_review_holds h
   where v_status = 'ALL' or h.hold_status = v_status;

  with matched as (
    select h.hold_id,
           h.hold_status,
           h.hold_reason,
           h.national_id_normalized,
           h.worker_id,
           coalesce(
             public.worker_identity__internal_resolve_canonical_worker_id(coalesce(h.worker_id, te.worker_id)),
             h.worker_id,
             te.worker_id
           ) as canonical_worker_id,
           wp.worker_code,
           wp.display_name as worker_display_name,
           existing_wp.worker_id as existing_canonical_worker_id,
           existing_wp.worker_code as existing_canonical_worker_code,
           h.target_entry_id,
           te.employee_code as target_employee_code,
           te.project_id as target_project_id,
           tp.display_name as target_project_name,
           te.intake_confirmation_status as target_intake_confirmation_status,
           te.deleted_at as target_deleted_at,
           te.voided_at as target_voided_at,
           te.first_work_date as target_first_work_date,
           tsub.state as target_submission_state,
           h.source_entry_ids,
           h.source_reconciliation_ids,
           h.resolved_worker_id,
           h.resolved_by_user_id,
           ru.display_name as resolved_by_display_name,
           h.resolved_at,
           h.resolution_note,
           h.created_at,
           h.updated_at
      from public.worker_identity_review_holds h
      left join public.direct_entries te
        on te.entry_id = h.target_entry_id
      left join public.direct_entry_submissions tsub
        on tsub.submission_id = te.submission_id
      left join public.worker_profiles wp
        on wp.worker_id = coalesce(h.worker_id, h.resolved_worker_id, te.worker_id)
      left join public.worker_profiles existing_wp
        on h.national_id_normalized is not null
       and existing_wp.national_id_kind = 'CCCD_12'
       and existing_wp.national_id_normalized = h.national_id_normalized
       and existing_wp.merged_into_worker_id is null
      left join public.direct_entry_projects tp
        on tp.project_id = te.project_id
      left join public.direct_entry_app_users ru
        on ru.app_user_id = h.resolved_by_user_id
     where v_status = 'ALL' or h.hold_status = v_status
     order by
       case when h.hold_status = 'OPEN' then 0 else 1 end asc,
       h.created_at desc,
       h.hold_id desc
     limit v_limit
    offset v_offset
  ),
  with_proposal as (
    select m.*,
           case
             when coalesce(pg_catalog.cardinality(m.source_entry_ids), 0) > 0
               then public.worker_identity__internal_propose_profile_fields(m.source_entry_ids)
             else pg_catalog.jsonb_build_object(
               'proposed_fields', '{}'::jsonb,
               'field_provenance', '{}'::jsonb,
               'entry_field_candidates', '{}'::jsonb
             )
           end as proposal_doc
      from matched m
  ),
  enriched as (
    select m.*,
           case
             when m.hold_reason in ('AMBIGUOUS_MULTI_SOURCE_TRANSFER', 'SOURCE_ENTRY_VOIDED')
              and m.target_entry_id is not null
              and m.canonical_worker_id is not null
              and m.target_project_id is not null
             then public.worker_identity__internal_count_active_cross_project_on(
               m.canonical_worker_id,
               m.target_entry_id,
               m.target_project_id,
               v_today_vn
             )
             else 0
           end as active_cross_project_on_count,
           (
             m.hold_status = 'OPEN'
             and m.hold_reason in ('AMBIGUOUS_MULTI_SOURCE_TRANSFER', 'SOURCE_ENTRY_VOIDED')
             and m.target_entry_id is not null
             and m.target_deleted_at is null
             and m.target_voided_at is null
             and m.target_submission_state = 'SUBMITTED'
             and m.target_intake_confirmation_status = 'PENDING'
             and m.target_first_work_date is not null
             and m.target_first_work_date <= v_today_vn
             and exists (
               select 1
                 from public.direct_entry_employment_status_events ev
                where ev.entry_id = m.target_entry_id
                  and ev.status = 'ON'
                  and ev.effective_date <= v_today_vn
                  and not exists (
                    select 1
                      from public.direct_entry_employment_status_events sup
                     where sup.supersedes_event_id = ev.event_id
                  )
             )
           ) as target_eligible_to_confirm,
           coalesce(src_agg.source_entries, '[]'::jsonb) as source_entries,
           coalesce(src_agg.active_source_on_count, 0) as active_source_on_count,
           coalesce(src_agg.off_source_count, 0) as off_source_count,
           coalesce(src_agg.unconfirmed_source_count, 0) as unconfirmed_source_count
      from with_proposal m
      left join lateral (
        select pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object(
                   'entry_id', srow.entry_id,
                   'employee_code', srow.employee_code,
                   'project_id', srow.project_id,
                   'project_name', srow.project_name,
                   'first_work_date', pg_catalog.to_char(srow.first_work_date, 'YYYY-MM-DD'),
                   'created_at', pg_catalog.to_char(srow.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
                   'latest_status', srow.latest_status,
                   'voided', srow.voided,
                   'would_create_cycle', case
                     when m.target_entry_id is not null
                       then public.worker_identity__internal_would_create_transfer_cycle(m.target_entry_id, srow.entry_id)
                     else false
                   end,
                   'worker_id', srow.worker_id,
                   'display_name', srow.display_name,
                   'date_of_birth', srow.date_of_birth,
                   'gender', srow.gender,
                   'phone', srow.phone,
                   'address', srow.address,
                   'national_id_issued_at', srow.national_id_issued_at,
                   'national_id_issued_place', srow.national_id_issued_place,
                   'field_candidates', coalesce(m.proposal_doc->'entry_field_candidates'->(srow.entry_id::text), '{}'::jsonb)
                 )
                 order by
                   srow.voided asc,
                   case when srow.latest_status = 'ON' then 0 else 1 end asc,
                   srow.first_work_date desc,
                   srow.entry_id asc
               ) as source_entries,
               count(*) filter (where not srow.voided and srow.latest_status = 'ON')::integer as active_source_on_count,
               count(*) filter (where not srow.voided and srow.latest_status = 'OFF')::integer as off_source_count,
               count(*) filter (where not srow.voided and srow.latest_status = 'UNCONFIRMED')::integer as unconfirmed_source_count
          from (
            select distinct on (se.entry_id)
                   se.entry_id,
                   se.employee_code,
                   se.project_id,
                   sp.display_name as project_name,
                   se.first_work_date,
                   se.created_at,
                   se.worker_id,
                   nullif(pg_catalog.btrim(coalesce(se.worker_details->>'display_name', '')), '') as display_name,
                   case
                     when se.worker_details->'date_of_birth'->>'state' = 'provided'
                       then nullif(pg_catalog.btrim(coalesce(se.worker_details->'date_of_birth'->>'value', '')), '')
                     else null
                   end as date_of_birth,
                   case
                     when se.worker_details->'gender'->>'state' = 'provided'
                       then nullif(pg_catalog.btrim(coalesce(se.worker_details->'gender'->>'value', '')), '')
                     else null
                   end as gender,
                   case
                     when se.worker_details->'phone'->>'state' = 'provided'
                       then nullif(pg_catalog.btrim(coalesce(se.worker_details->'phone'->>'value', '')), '')
                     else null
                   end as phone,
                   case
                     when se.worker_details->'address'->>'state' = 'provided'
                       then nullif(pg_catalog.btrim(coalesce(se.worker_details->'address'->>'value', '')), '')
                     else null
                   end as address,
                   case
                     when se.worker_details->'national_id_issued_at'->>'state' = 'provided'
                       then nullif(pg_catalog.btrim(coalesce(se.worker_details->'national_id_issued_at'->>'value', '')), '')
                     else null
                   end as national_id_issued_at,
                   case
                     when se.worker_details->'national_id_issued_place'->>'state' = 'provided'
                       then nullif(pg_catalog.btrim(coalesce(se.worker_details->'national_id_issued_place'->>'value', '')), '')
                     else null
                   end as national_id_issued_place,
                   coalesce((
                     select ev.status
                       from public.direct_entry_employment_status_events ev
                      where ev.entry_id = se.entry_id
                        and ev.effective_date <= v_today_vn
                        and not exists (
                          select 1
                            from public.direct_entry_employment_status_events sup
                           where sup.supersedes_event_id = ev.event_id
                        )
                      order by ev.effective_date desc, ev.version desc
                      limit 1
                   ), 'UNCONFIRMED') as latest_status,
                   (se.voided_at is not null or se.deleted_at is not null) as voided
              from public.direct_entries se
              join public.direct_entry_projects sp
                on sp.project_id = se.project_id
              left join public.direct_entry_submissions ssub
                on ssub.submission_id = se.submission_id
             where se.entry_id = any(coalesce(m.source_entry_ids, '{}'::uuid[]))
                or (
                  m.hold_reason in ('AMBIGUOUS_MULTI_SOURCE_TRANSFER', 'SOURCE_ENTRY_VOIDED')
                  and m.canonical_worker_id is not null
                  and m.target_entry_id is not null
                  and se.worker_id = m.canonical_worker_id
                  and se.entry_id <> m.target_entry_id
                  and se.project_id is distinct from m.target_project_id
                  and ssub.state = 'SUBMITTED'
                  and se.deleted_at is null
                  and se.voided_at is null
                  and se.first_work_date <= v_today_vn
                  and coalesce((
                    select ev.status
                      from public.direct_entry_employment_status_events ev
                     where ev.entry_id = se.entry_id
                       and ev.effective_date <= v_today_vn
                       and not exists (
                         select 1
                           from public.direct_entry_employment_status_events sup
                          where sup.supersedes_event_id = ev.event_id
                       )
                     order by ev.effective_date desc, ev.version desc
                     limit 1
                  ), 'UNCONFIRMED') = 'ON'
                )
             order by se.entry_id asc
          ) srow
      ) src_agg on true
  )
  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'hold_id', e.hold_id,
               'hold_status', e.hold_status,
               'hold_reason', e.hold_reason,
               'national_id', e.national_id_normalized,
               'national_id_masked', public.worker_identity__internal_mask_cccd(e.national_id_normalized),
               'cccd_ref', public.worker_identity__internal_cccd_ref(e.national_id_normalized),
               'worker_id', e.worker_id,
               'worker_code', e.worker_code,
               'worker_display_name', e.worker_display_name,
               'existing_canonical_worker_id', e.existing_canonical_worker_id,
               'existing_canonical_worker_code', e.existing_canonical_worker_code,
               'target_entry_id', e.target_entry_id,
               'target_employee_code', e.target_employee_code,
               'target_project_id', e.target_project_id,
               'target_project_name', e.target_project_name,
               'target_intake_confirmation_status', e.target_intake_confirmation_status,
               'source_entry_ids', pg_catalog.to_jsonb(e.source_entry_ids),
               'source_entries', e.source_entries,
               'proposed_fields', coalesce(e.proposal_doc->'proposed_fields', '{}'::jsonb),
               'proposed_field_provenance', coalesce(e.proposal_doc->'field_provenance', '{}'::jsonb),
               'active_source_on_count', e.active_source_on_count,
               'off_source_count', e.off_source_count,
               'unconfirmed_source_count', e.unconfirmed_source_count,
               'active_cross_project_on_count', e.active_cross_project_on_count,
               'can_confirm_target_now', (e.target_eligible_to_confirm and e.active_cross_project_on_count = 0),
               'source_reconciliation_ids', pg_catalog.to_jsonb(e.source_reconciliation_ids),
               'resolved_worker_id', e.resolved_worker_id,
               'resolved_by_user_id', e.resolved_by_user_id,
               'resolved_by_display_name', e.resolved_by_display_name,
               'resolved_at', case
                 when e.resolved_at is not null
                   then pg_catalog.to_char(e.resolved_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
                 else null
               end,
               'resolution_note', e.resolution_note,
               'created_at', pg_catalog.to_char(e.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
               'updated_at', pg_catalog.to_char(e.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
             )
             order by
               case when e.hold_status = 'OPEN' then 0 else 1 end asc,
               e.created_at desc,
               e.hold_id desc
           ),
           '[]'::jsonb
         )
    into v_items
    from enriched e;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'total_count', v_total_count,
    'limit', v_limit,
    'offset', v_offset,
    'items', v_items
  );
end;
$function$;

revoke all on function public.worker_identity_list_review_holds_paged(uuid, text, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_list_review_holds_paged(uuid, text, integer, integer)
  to service_role;

create or replace function public.worker_identity_reconcile_legacy_hold(
  p_actor_app_user_id uuid,
  p_hold_id uuid,
  p_entry_ids uuid[],
  p_profile_mode text,
  p_existing_worker_id uuid default null,
  p_display_name text default null,
  p_date_of_birth date default null,
  p_gender text default null,
  p_phone text default null,
  p_address text default null,
  p_national_id_issued_at date default null,
  p_national_id_issued_place text default null,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth_subject uuid;
  v_profile_mode text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_profile_mode, '')));
  v_note text := nullif(pg_catalog.btrim(coalesce(p_note, '')), '');
  v_stored_note text;
  v_partial_note text;
  v_display_name text := nullif(
    pg_catalog.regexp_replace(
      pg_catalog.btrim(normalize(coalesce(p_display_name, ''), NFC)),
      '\s+',
      ' ',
      'g'
    ),
    ''
  );
  v_gender text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_gender, ''))), '');
  v_phone text := nullif(pg_catalog.btrim(coalesce(p_phone, '')), '');
  v_address text := nullif(pg_catalog.btrim(coalesce(p_address, '')), '');
  v_issued_place text := nullif(pg_catalog.btrim(coalesce(p_national_id_issued_place, '')), '');
  v_entry_ids uuid[];
  v_peek record;
  v_existing_cccd text := null;
  v_lock_cccds text[];
  v_cccd_iter text;
  v_hold public.worker_identity_review_holds%rowtype;
  v_wp public.worker_profiles%rowtype;
  v_target_existing_worker_id uuid := null;
  v_canonical_worker_id uuid := null;
  v_worker_code text := null;
  v_created_profile boolean := false;
  v_created_json jsonb := null;
  v_before_snapshot jsonb := null;
  v_next_display_name text;
  v_next_display_name_norm text;
  v_next_dob date;
  v_next_gender text;
  v_next_phone text;
  v_next_address text;
  v_next_issued_at date;
  v_next_issued_place text;
  v_next_identity_status text;
  v_changed_fields text[] := '{}'::text[];
  v_eid uuid;
  v_entry record;
  v_entry_cccd text;
  v_entry_canonical_worker_id uuid;
  v_alias_code text;
  v_alias_worker_id uuid;
  v_before_guc_key text;
  v_had_before_guc boolean;
  v_attached_entry_ids uuid[] := '{}'::uuid[];
  v_attached_count integer := 0;
  v_aliases_created_count integer := 0;
  v_remaining_entry_ids uuid[] := '{}'::uuid[];
  v_remaining_count integer := 0;
  v_account_links_created_count integer := 0;
  v_linked boolean := false;
  v_row_count integer := 0;
  v_proposal jsonb := '{}'::jsonb;
  v_prop_fields jsonb := '{}'::jsonb;
  v_prop_prov jsonb := '{}'::jsonb;
  v_field_provenance jsonb := '{}'::jsonb;
  v_f text;
  v_final_val text;
  v_prop_val text;
  v_had_param boolean;
  v_wa_unlinked public.worker_accounts%rowtype;
  v_now timestamptz := pg_catalog.clock_timestamp();
begin
  v_auth_subject := public.worker_identity__internal_assert_review_hold_ops(p_actor_app_user_id);

  if p_hold_id is null then
    raise exception 'REVIEW_HOLD_ID_REQUIRED' using errcode = '22023';
  end if;

  if v_profile_mode not in ('CREATE_NEW', 'USE_EXISTING') then
    raise exception 'REVIEW_HOLD_RESOLUTION_INVALID' using errcode = '22023';
  end if;

  if (v_profile_mode = 'CREATE_NEW' and p_existing_worker_id is not null)
     or (v_profile_mode = 'USE_EXISTING' and p_existing_worker_id is null) then
    raise exception 'REVIEW_HOLD_RESOLUTION_INVALID' using errcode = '22023';
  end if;

  if p_entry_ids is null
     or pg_catalog.cardinality(p_entry_ids) = 0
     or pg_catalog.cardinality(p_entry_ids) > 100
     or exists (select 1 from pg_catalog.unnest(p_entry_ids) as u(id) where u.id is null) then
    raise exception 'REVIEW_HOLD_RESOLUTION_INVALID' using errcode = '22023';
  end if;

  select pg_catalog.array_agg(distinct u.id order by u.id asc)
    into v_entry_ids
    from pg_catalog.unnest(p_entry_ids) as u(id);

  if v_entry_ids is null or pg_catalog.cardinality(v_entry_ids) = 0 then
    raise exception 'REVIEW_HOLD_RESOLUTION_INVALID' using errcode = '22023';
  end if;

  if v_note is not null and (pg_catalog.length(v_note) > 1000 or v_note ~ '[[:cntrl:]]') then
    raise exception 'REVIEW_HOLD_NOTE_INVALID' using errcode = '22023';
  end if;

  if v_profile_mode = 'CREATE_NEW' and v_display_name is null then
    raise exception 'WORKER_DISPLAY_NAME_INVALID' using errcode = '22023';
  end if;

  if v_display_name is not null
     and (pg_catalog.char_length(v_display_name) > 256 or v_display_name ~ '[[:cntrl:]]') then
    raise exception 'WORKER_DISPLAY_NAME_INVALID' using errcode = '22023';
  end if;

  if v_gender is not null and v_gender not in ('MALE', 'FEMALE', 'OTHER') then
    raise exception 'WORKER_GENDER_INVALID' using errcode = '22023';
  end if;

  if (v_phone is not null and (pg_catalog.char_length(v_phone) > 64 or v_phone ~ '[[:cntrl:]]'))
     or (v_address is not null and (pg_catalog.char_length(v_address) > 500 or v_address ~ '[[:cntrl:]]'))
     or (v_issued_place is not null and (pg_catalog.char_length(v_issued_place) > 256 or v_issued_place ~ '[[:cntrl:]]')) then
    raise exception 'REVIEW_HOLD_RESOLUTION_INVALID' using errcode = '22023';
  end if;

  select h.national_id_normalized, h.source_entry_ids
    into v_peek
    from public.worker_identity_review_holds h
   where h.hold_id = p_hold_id;

  if not found then
    raise exception 'REVIEW_HOLD_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_peek.national_id_normalized is null then
    raise exception 'REVIEW_HOLD_RESOLUTION_INVALID' using errcode = '22023';
  end if;

  if p_existing_worker_id is not null then
    select case when wp.national_id_kind = 'CCCD_12' then wp.national_id_normalized else null end
      into v_existing_cccd
      from public.worker_profiles wp
     where wp.worker_id = p_existing_worker_id;
  end if;

  select coalesce(pg_catalog.array_agg(distinct (c collate "C") order by (c collate "C") asc), '{}'::text[])
    into v_lock_cccds
    from pg_catalog.unnest(array[v_peek.national_id_normalized, v_existing_cccd]) as t(c)
   where c is not null;

  foreach v_cccd_iter in array v_lock_cccds loop
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('worker_cccd:' || v_cccd_iter, 0)
    );
  end loop;
  perform public.worker_identity__internal_lock_cccds(v_lock_cccds);

  perform 1
    from public.worker_profiles wp
   where wp.national_id_normalized = v_peek.national_id_normalized
      or (p_existing_worker_id is not null and wp.worker_id = p_existing_worker_id)
   order by wp.worker_id asc
   for update;

  perform 1
    from public.direct_entries e
   where e.entry_id = any(coalesce(v_peek.source_entry_ids, '{}'::uuid[]) || v_entry_ids)
      or (p_existing_worker_id is not null and e.worker_id = p_existing_worker_id)
   order by e.entry_id asc
   for update;

  select h.*
    into v_hold
    from public.worker_identity_review_holds h
   where h.hold_id = p_hold_id
   for update;

  if not found then
    raise exception 'REVIEW_HOLD_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_hold.hold_status <> 'OPEN' then
    raise exception 'REVIEW_HOLD_ALREADY_RESOLVED' using errcode = 'PT409';
  end if;

  if v_hold.hold_reason not in ('LEGACY_IDENTITY_CONFLICT', 'LEGACY_MISSING_DOB')
     or v_hold.national_id_normalized is null then
    raise exception 'REVIEW_HOLD_RESOLUTION_INVALID' using errcode = '22023';
  end if;

  if v_profile_mode = 'CREATE_NEW' then
    if exists (
      select 1
        from public.worker_profiles wp
       where wp.national_id_kind = 'CCCD_12'
         and wp.national_id_normalized = v_hold.national_id_normalized
         and wp.merged_into_worker_id is null
    ) then
      raise exception 'WORKER_IDENTITY_DUPLICATE_CCCD' using errcode = 'PT409';
    end if;
  else
    select wp.*
      into v_wp
      from public.worker_profiles wp
     where wp.worker_id = p_existing_worker_id
       and wp.merged_into_worker_id is null;

    if not found then
      raise exception 'WORKER_PROFILE_NOT_FOUND' using errcode = 'P0002';
    end if;

    if not (
      (v_wp.national_id_kind = 'CCCD_12' and v_wp.national_id_normalized = v_hold.national_id_normalized)
      or (
        coalesce(v_wp.national_id_kind, '') <> 'CCCD_12'
        and not exists (
          select 1
            from public.worker_profiles other_wp
           where other_wp.national_id_kind = 'CCCD_12'
             and other_wp.national_id_normalized = v_hold.national_id_normalized
             and other_wp.merged_into_worker_id is null
             and other_wp.worker_id <> v_wp.worker_id
        )
      )
    ) then
      raise exception 'WORKER_IDENTITY_DUPLICATE_CCCD' using errcode = 'PT409';
    end if;

    v_target_existing_worker_id := v_wp.worker_id;
  end if;

  foreach v_eid in array v_entry_ids loop
    select e.entry_id,
           e.worker_id,
           e.employee_code,
           e.worker_details,
           e.deleted_at,
           e.voided_at,
           s.state as submission_state
      into v_entry
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
     where e.entry_id = v_eid;

    if not found
       or v_entry.deleted_at is not null
       or v_entry.voided_at is not null
       or v_entry.submission_state is distinct from 'SUBMITTED' then
      raise exception 'REVIEW_HOLD_RESOLUTION_INVALID' using errcode = '22023';
    end if;

    v_entry_cccd := case
      when v_entry.worker_details->'national_id'->>'state' = 'provided'
        then public.worker_identity_normalize_cccd_12(v_entry.worker_details->'national_id'->>'value')
      else null
    end;

    if v_hold.national_id_normalized is null
       or not coalesce(v_eid = any(coalesce(v_hold.source_entry_ids, '{}'::uuid[])), false)
       or v_entry_cccd is null
       or v_entry_cccd is distinct from v_hold.national_id_normalized then
      raise exception 'REVIEW_HOLD_RESOLUTION_INVALID' using errcode = '22023';
    end if;

    if v_entry.worker_id is not null then
      v_entry_canonical_worker_id := coalesce(
        public.worker_identity__internal_resolve_canonical_worker_id(v_entry.worker_id),
        v_entry.worker_id
      );
      if v_profile_mode = 'CREATE_NEW'
         or v_entry_canonical_worker_id is distinct from v_target_existing_worker_id then
        raise exception 'REVIEW_HOLD_ENTRY_ALREADY_LINKED' using errcode = 'PT409';
      end if;
    end if;

    v_alias_code := nullif(pg_catalog.lower(pg_catalog.btrim(coalesce(v_entry.employee_code, ''))), '');
    if v_alias_code is not null then
      select coalesce(
               public.worker_identity__internal_resolve_canonical_worker_id(a.worker_id),
               a.worker_id
             )
        into v_alias_worker_id
        from public.worker_code_aliases a
       where a.alias_code = v_alias_code
         and a.is_active = true;

      if found and (
        v_profile_mode = 'CREATE_NEW'
        or v_alias_worker_id is distinct from v_target_existing_worker_id
      ) then
        raise exception 'REVIEW_HOLD_ENTRY_ALREADY_LINKED' using errcode = 'PT409';
      end if;
    end if;
  end loop;

  v_stored_note := case
    when v_note is not null then '[RECONCILE_MERGE] ' || v_note
    else '[RECONCILE_MERGE]'
  end;

  v_proposal := public.worker_identity__internal_propose_profile_fields(v_entry_ids);
  v_prop_fields := coalesce(v_proposal->'proposed_fields', '{}'::jsonb);
  v_prop_prov := coalesce(v_proposal->'field_provenance', '{}'::jsonb);

  if v_profile_mode = 'CREATE_NEW' then
    v_next_display_name := v_display_name;
    v_next_dob := p_date_of_birth;
    v_next_gender := v_gender;
    v_next_phone := v_phone;
    v_next_address := v_address;
    v_next_issued_at := p_national_id_issued_at;
    v_next_issued_place := v_issued_place;
  else
    v_next_display_name := coalesce(v_display_name, v_wp.display_name);
    v_next_dob := coalesce(p_date_of_birth, v_wp.date_of_birth);
    v_next_gender := coalesce(v_gender, v_wp.gender);
    v_next_phone := coalesce(v_phone, v_wp.phone);
    v_next_address := coalesce(v_address, v_wp.address);
    v_next_issued_at := coalesce(p_national_id_issued_at, v_wp.national_id_issued_at);
    v_next_issued_place := coalesce(v_issued_place, v_wp.national_id_issued_place);
  end if;

  foreach v_f in array array[
    'display_name',
    'date_of_birth',
    'gender',
    'phone',
    'address',
    'national_id_issued_at',
    'national_id_issued_place'
  ] loop
    v_final_val := case v_f
      when 'display_name' then v_next_display_name
      when 'date_of_birth' then case when v_next_dob is not null then pg_catalog.to_char(v_next_dob, 'YYYY-MM-DD') else null end
      when 'gender' then v_next_gender
      when 'phone' then v_next_phone
      when 'address' then v_next_address
      when 'national_id_issued_at' then case when v_next_issued_at is not null then pg_catalog.to_char(v_next_issued_at, 'YYYY-MM-DD') else null end
      when 'national_id_issued_place' then v_next_issued_place
    end;
    v_had_param := case v_f
      when 'display_name' then (v_display_name is not null)
      when 'date_of_birth' then (p_date_of_birth is not null)
      when 'gender' then (v_gender is not null)
      when 'phone' then (v_phone is not null)
      when 'address' then (v_address is not null)
      when 'national_id_issued_at' then (p_national_id_issued_at is not null)
      when 'national_id_issued_place' then (v_issued_place is not null)
    end;
    v_prop_val := v_prop_fields->>v_f;

    if v_final_val is null then
      v_field_provenance := v_field_provenance || pg_catalog.jsonb_build_object(
        v_f,
        pg_catalog.jsonb_build_object('source_kind', 'EMPTY', 'value', null)
      );
    elsif v_had_param and v_prop_val is not null and v_final_val = v_prop_val and (v_prop_prov ? v_f) then
      v_field_provenance := v_field_provenance || pg_catalog.jsonb_build_object(
        v_f,
        (v_prop_prov->v_f) || pg_catalog.jsonb_build_object('source_kind', 'EPISODE_SELECTION')
      );
    elsif not v_had_param and v_profile_mode = 'USE_EXISTING' then
      v_field_provenance := v_field_provenance || pg_catalog.jsonb_build_object(
        v_f,
        pg_catalog.jsonb_build_object('source_kind', 'EXISTING_PROFILE', 'value', v_final_val)
      );
    else
      v_field_provenance := v_field_provenance || pg_catalog.jsonb_build_object(
        v_f,
        pg_catalog.jsonb_build_object('source_kind', 'ADMIN_OVERRIDE', 'value', v_final_val)
      );
    end if;
  end loop;

  perform pg_catalog.set_config('app.worker_identity_resolving_hold', 'true', true);

  if v_profile_mode = 'CREATE_NEW' then
    perform pg_catalog.set_config('app.worker_identity_revision_field_provenance', v_field_provenance::text, true);

    v_created_json := public.worker_identity_create_profile_guarded(
      p_identity_status => 'VERIFIED',
      p_display_name => v_display_name,
      p_national_id => v_hold.national_id_normalized,
      p_national_id_kind => 'CCCD_12',
      p_date_of_birth => p_date_of_birth,
      p_gender => v_gender,
      p_phone => v_phone,
      p_address => v_address,
      p_national_id_issued_at => p_national_id_issued_at,
      p_national_id_issued_place => v_issued_place,
      p_profile_candidate_id => null,
      p_actor_user_id => p_actor_app_user_id,
      p_source_flow => 'RECONCILE_MERGE',
      p_reason_id => null,
      p_reason_note => v_stored_note
    );

    perform pg_catalog.set_config('app.worker_identity_revision_field_provenance', '', true);

    v_canonical_worker_id := (v_created_json->>'worker_id')::uuid;
    v_worker_code := v_created_json->>'worker_code';
    v_created_profile := true;
  else
    v_before_snapshot := pg_catalog.to_jsonb(v_wp);
    v_next_display_name_norm := public.worker_identity_normalize_name(v_next_display_name);
    v_next_identity_status := case
      when v_wp.identity_status = 'LEGACY_UNVERIFIED' then 'VERIFIED'
      else v_wp.identity_status
    end;

    if v_next_identity_status is distinct from v_wp.identity_status then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'identity_status');
    end if;
    if v_wp.national_id_kind is distinct from 'CCCD_12' then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'national_id_kind');
    end if;
    if v_wp.national_id_normalized is distinct from v_hold.national_id_normalized then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'national_id_normalized');
    end if;
    if v_next_display_name is distinct from v_wp.display_name then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'display_name');
    end if;
    if v_next_dob is distinct from v_wp.date_of_birth then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'date_of_birth');
    end if;
    if v_next_gender is distinct from v_wp.gender then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'gender');
    end if;
    if v_next_phone is distinct from v_wp.phone then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'phone');
    end if;
    if v_next_address is distinct from v_wp.address then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'address');
    end if;
    if v_next_issued_at is distinct from v_wp.national_id_issued_at then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'national_id_issued_at');
    end if;
    if v_next_issued_place is distinct from v_wp.national_id_issued_place then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'national_id_issued_place');
    end if;

    update public.worker_profiles
       set identity_status = v_next_identity_status,
           national_id_kind = 'CCCD_12',
           national_id_normalized = v_hold.national_id_normalized,
           display_name = v_next_display_name,
           display_name_norm = v_next_display_name_norm,
           date_of_birth = v_next_dob,
           gender = v_next_gender,
           phone = v_next_phone,
           address = v_next_address,
           national_id_issued_at = v_next_issued_at,
           national_id_issued_place = v_next_issued_place,
           version = version + 1,
           updated_by_user_id = p_actor_app_user_id
     where worker_id = v_wp.worker_id
     returning * into v_wp;

    insert into public.worker_profile_revisions (
      worker_id,
      version,
      source_flow,
      actor_user_id,
      changed_fields,
      before_snapshot,
      after_snapshot,
      reason_id,
      reason_note,
      field_provenance
    ) values (
      v_wp.worker_id,
      v_wp.version,
      'RECONCILE_MERGE',
      p_actor_app_user_id,
      v_changed_fields,
      v_before_snapshot,
      pg_catalog.to_jsonb(v_wp),
      null,
      v_stored_note,
      v_field_provenance
    );

    v_canonical_worker_id := v_wp.worker_id;
    v_worker_code := v_wp.worker_code;
    v_created_profile := false;
  end if;

  perform pg_catalog.set_config('app.worker_identity_resolving_hold', '', true);

  foreach v_eid in array v_entry_ids loop
    v_before_guc_key := 'bi.worker_edit_history_before_' || pg_catalog.replace(v_eid::text, '-', '');
    v_had_before_guc := nullif(pg_catalog.current_setting(v_before_guc_key, true), '') is not null;

    perform pg_catalog.set_config('app.worker_identity_linking', 'true', true);
    perform pg_catalog.set_config('app.worker_identity_skip_transfer_eval', 'true', true);

    update public.direct_entries
       set worker_id = v_canonical_worker_id
     where entry_id = v_eid
       and worker_id is null;
    get diagnostics v_row_count = row_count;

    perform pg_catalog.set_config('app.worker_identity_linking', '', true);
    perform pg_catalog.set_config('app.worker_identity_skip_transfer_eval', '', true);
    if not v_had_before_guc then
      perform pg_catalog.set_config(v_before_guc_key, '', true);
    end if;

    if v_row_count > 0 then
      v_attached_entry_ids := pg_catalog.array_append(v_attached_entry_ids, v_eid);
      v_attached_count := v_attached_count + 1;
    end if;

    select e.employee_code
      into v_alias_code
      from public.direct_entries e
     where e.entry_id = v_eid;

    v_alias_code := nullif(pg_catalog.lower(pg_catalog.btrim(coalesce(v_alias_code, ''))), '');
    if v_alias_code is not null then
      insert into public.worker_code_aliases (
        alias_code,
        alias_kind,
        worker_id,
        entry_id,
        is_active
      ) values (
        v_alias_code,
        'LEGACY_ENTRY_CODE',
        v_canonical_worker_id,
        v_eid,
        true
      )
      on conflict (alias_code) do nothing;
      get diagnostics v_row_count = row_count;
      v_aliases_created_count := v_aliases_created_count + v_row_count;
    end if;
  end loop;

  select coalesce(pg_catalog.array_agg(e.entry_id order by e.entry_id asc), '{}'::uuid[])
    into v_remaining_entry_ids
    from public.direct_entries e
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
   where e.entry_id = any(coalesce(v_hold.source_entry_ids, '{}'::uuid[]))
     and e.deleted_at is null
     and e.voided_at is null
     and s.state = 'SUBMITTED'
     and e.worker_id is null;

  v_remaining_count := coalesce(pg_catalog.cardinality(v_remaining_entry_ids), 0);

  if v_remaining_count > 0 then
    v_partial_note := case
      when v_note is not null then '[RECONCILE_PARTIAL] ' || v_note
      else '[RECONCILE_PARTIAL]'
    end;

    perform pg_catalog.set_config('app.worker_identity_resolving_hold', 'true', true);
    update public.worker_identity_review_holds
       set hold_status = 'OPEN',
           source_entry_ids = v_remaining_entry_ids,
           worker_id = v_canonical_worker_id,
           resolved_worker_id = null,
           resolved_by_user_id = null,
           resolved_at = null,
           resolution_note = v_partial_note,
           updated_at = now()
     where hold_id = v_hold.hold_id
     returning * into v_hold;
    perform pg_catalog.set_config('app.worker_identity_resolving_hold', '', true);

    v_account_links_created_count := 0;
  else
    update public.worker_identity_review_holds
       set hold_status = 'RESOLVED',
           worker_id = coalesce(worker_id, v_canonical_worker_id),
           resolved_worker_id = v_canonical_worker_id,
           resolved_by_user_id = p_actor_app_user_id,
           resolved_at = now(),
           resolution_note = v_stored_note,
           updated_at = now()
     where hold_id = v_hold.hold_id
     returning * into v_hold;

    -- Bind unlinked legacy worker_account matching canonical CCCD if no other account owns v_canonical_worker_id
    select wa.*
      into v_wa_unlinked
      from public.worker_accounts wa
     where wa.cccd_normalized = v_hold.national_id_normalized
       and wa.worker_id is null
       and not exists (
         select 1
           from public.worker_accounts existing_wa
          where existing_wa.worker_id = v_canonical_worker_id
       )
     for update;

    if found then
      update public.worker_accounts
         set worker_id = v_canonical_worker_id,
             version = version + 1
       where worker_account_id = v_wa_unlinked.worker_account_id;

      update public.worker_account_mapping_reviews
         set review_status = 'RESOLVED',
             resolved_worker_id = v_canonical_worker_id,
             resolved_by_user_id = p_actor_app_user_id,
             resolved_at = v_now,
             updated_at = v_now
       where worker_account_id = v_wa_unlinked.worker_account_id
         and review_status = 'OPEN'
         and review_reason in ('IDENTITY_REVIEW_HOLD_OPEN', 'MISSING_PROFILE');

      insert into public.worker_account_events (
        worker_account_id, event_type, actor_auth_subject, actor_app_user_id,
        cccd_masked, payload, reason, created_at
      ) values (
        v_wa_unlinked.worker_account_id,
        'WORKER_PROFILE_LINKED',
        v_auth_subject,
        p_actor_app_user_id,
        public.worker_account__internal_mask_cccd(v_hold.national_id_normalized),
        pg_catalog.jsonb_build_object(
          'worker_id', v_canonical_worker_id,
          'worker_code', v_worker_code,
          'source', 'RECONCILE_MERGE'
        ),
        'RECONCILE_HOLD_RESOLVED',
        v_now
      );
    end if;

    -- Step 4: Auto-link active worker_account AFTER hold_status = 'RESOLVED'
    for v_eid in
      select e.entry_id
        from public.direct_entries e
        join public.direct_entry_submissions s
          on s.submission_id = e.submission_id
       where e.worker_id = v_canonical_worker_id
         and e.deleted_at is null
         and e.voided_at is null
         and s.state = 'SUBMITTED'
       order by e.entry_id asc
    loop
      v_linked := public.worker_identity__internal_auto_link_worker_account_entry(v_eid);
      if coalesce(v_linked, false) then
        v_account_links_created_count := v_account_links_created_count + 1;
      end if;
    end loop;
  end if;

  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref,
    scope_kind, outcome, reason_id, changed_fields
  ) values (
    v_auth_subject,
    p_actor_app_user_id,
    'worker_identity_reconcile_legacy_hold',
    'entry_admin',
    v_hold.hold_id::text,
    'all',
    'APPLIED',
    null,
    case when v_remaining_count > 0
      then array['review_hold_reconciled_partial', 'worker_profile_linked']
      else array['review_hold_reconciled', 'worker_profile_linked']
    end
  );

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'hold_id', v_hold.hold_id,
    'hold_status', v_hold.hold_status,
    'hold_reason', v_hold.hold_reason,
    'resolution', 'RECONCILE_MERGE',
    'resolution_note', v_hold.resolution_note,
    'resolved_by_user_id', v_hold.resolved_by_user_id,
    'resolved_at', case
      when v_hold.resolved_at is not null
        then pg_catalog.to_char(v_hold.resolved_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      else null
    end,
    'worker_id', v_canonical_worker_id,
    'worker_code', v_worker_code,
    'created_profile', v_created_profile,
    'attached_entry_ids', pg_catalog.to_jsonb(v_attached_entry_ids),
    'attached_count', v_attached_count,
    'aliases_created_count', v_aliases_created_count,
    'remaining_entry_ids', pg_catalog.to_jsonb(v_remaining_entry_ids),
    'remaining_count', v_remaining_count,
    'account_links_created_count', v_account_links_created_count,
    'field_provenance', v_field_provenance
  );
end;
$function$;

revoke all on function public.worker_identity_reconcile_legacy_hold(
  uuid, uuid, uuid[], text, uuid, text, date, text, text, text, date, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_reconcile_legacy_hold(
  uuid, uuid, uuid[], text, uuid, text, date, text, text, text, date, text, text
) to service_role;

create or replace function public.worker_identity_backfill_profile_empty_fields(
  p_actor_app_user_id uuid default null,
  p_worker_ids uuid[] default null,
  p_dry_run boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_dry_run boolean := coalesce(p_dry_run, true);
  v_auth_subject uuid := null;
  v_wp_row record;
  v_wp public.worker_profiles%rowtype;
  v_entry_ids uuid[];
  v_protected_fields text[];
  v_proposal jsonb;
  v_prop_fields jsonb;
  v_prop_prov jsonb;
  v_before jsonb;
  v_next_dob date;
  v_next_gender text;
  v_next_phone text;
  v_next_address text;
  v_next_issued_at date;
  v_next_issued_place text;
  v_changed_fields text[];
  v_skipped_protected text[];
  v_field_provenance jsonb;
  v_val text;
  v_scanned_count integer := 0;
  v_updated_count integer := 0;
  v_skipped_count integer := 0;
  v_updated_items jsonb := '[]'::jsonb;
begin
  if p_actor_app_user_id is not null then
    v_auth_subject := public.worker_identity__internal_assert_review_hold_ops(p_actor_app_user_id);
  end if;

  for v_wp_row in
    select wp.worker_id, wp.national_id_kind, wp.national_id_normalized
      from public.worker_profiles wp
     where wp.merged_into_worker_id is null
       and (p_worker_ids is null or wp.worker_id = any(p_worker_ids))
     order by wp.worker_id asc
  loop
    v_scanned_count := v_scanned_count + 1;
    v_changed_fields := '{}'::text[];
    v_skipped_protected := '{}'::text[];
    v_field_provenance := '{}'::jsonb;

    if not v_dry_run then
      if v_wp_row.national_id_kind = 'CCCD_12' and v_wp_row.national_id_normalized is not null then
        perform public.worker_identity__internal_lock_cccds(array[v_wp_row.national_id_normalized]);
      else
        perform pg_catalog.pg_advisory_xact_lock(
          pg_catalog.hashtextextended('worker_identity_profile:' || v_wp_row.worker_id::text, 0)
        );
      end if;

      select wp.*
        into v_wp
        from public.worker_profiles wp
       where wp.worker_id = v_wp_row.worker_id
         and wp.merged_into_worker_id is null
       for update;
    else
      select wp.*
        into v_wp
        from public.worker_profiles wp
       where wp.worker_id = v_wp_row.worker_id
         and wp.merged_into_worker_id is null;
    end if;

    if not found then
      v_skipped_count := v_skipped_count + 1;
      continue;
    end if;

    select coalesce(pg_catalog.array_agg(e.entry_id order by e.entry_id asc), '{}'::uuid[])
      into v_entry_ids
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
     where e.worker_id = v_wp.worker_id
       and e.deleted_at is null
       and e.voided_at is null
       and s.state = 'SUBMITTED';

    if coalesce(pg_catalog.cardinality(v_entry_ids), 0) = 0 then
      v_skipped_count := v_skipped_count + 1;
      continue;
    end if;

    select coalesce(pg_catalog.array_agg(distinct cf.field_name), '{}'::text[])
      into v_protected_fields
      from public.worker_profile_revisions r
      cross join lateral pg_catalog.unnest(r.changed_fields) as cf(field_name)
     where r.worker_id = v_wp.worker_id
       and r.source_flow in ('INTAKE_UPDATE', 'PRIVILEGED_EDIT');

    v_proposal := public.worker_identity__internal_propose_profile_fields(v_entry_ids);
    v_prop_fields := coalesce(v_proposal->'proposed_fields', '{}'::jsonb);
    v_prop_prov := coalesce(v_proposal->'field_provenance', '{}'::jsonb);

    v_next_dob := v_wp.date_of_birth;
    v_next_gender := v_wp.gender;
    v_next_phone := v_wp.phone;
    v_next_address := v_wp.address;
    v_next_issued_at := v_wp.national_id_issued_at;
    v_next_issued_place := v_wp.national_id_issued_place;

    -- date_of_birth
    v_val := v_prop_fields->>'date_of_birth';
    if v_wp.date_of_birth is null and v_val is not null then
      if 'date_of_birth' = any(v_protected_fields) then
        v_skipped_protected := pg_catalog.array_append(v_skipped_protected, 'date_of_birth');
      else
        v_next_dob := v_val::date;
        v_changed_fields := pg_catalog.array_append(v_changed_fields, 'date_of_birth');
        v_field_provenance := v_field_provenance || pg_catalog.jsonb_build_object(
          'date_of_birth',
          coalesce(v_prop_prov->'date_of_birth', pg_catalog.jsonb_build_object('value', v_val))
            || pg_catalog.jsonb_build_object('source_kind', 'BACKFILL_EMPTY_FIELD')
        );
      end if;
    end if;

    -- gender
    v_val := v_prop_fields->>'gender';
    if nullif(pg_catalog.btrim(coalesce(v_wp.gender, '')), '') is null and v_val is not null then
      if 'gender' = any(v_protected_fields) then
        v_skipped_protected := pg_catalog.array_append(v_skipped_protected, 'gender');
      else
        v_next_gender := v_val;
        v_changed_fields := pg_catalog.array_append(v_changed_fields, 'gender');
        v_field_provenance := v_field_provenance || pg_catalog.jsonb_build_object(
          'gender',
          coalesce(v_prop_prov->'gender', pg_catalog.jsonb_build_object('value', v_val))
            || pg_catalog.jsonb_build_object('source_kind', 'BACKFILL_EMPTY_FIELD')
        );
      end if;
    end if;

    -- phone
    v_val := v_prop_fields->>'phone';
    if nullif(pg_catalog.btrim(coalesce(v_wp.phone, '')), '') is null and v_val is not null then
      if 'phone' = any(v_protected_fields) then
        v_skipped_protected := pg_catalog.array_append(v_skipped_protected, 'phone');
      else
        v_next_phone := v_val;
        v_changed_fields := pg_catalog.array_append(v_changed_fields, 'phone');
        v_field_provenance := v_field_provenance || pg_catalog.jsonb_build_object(
          'phone',
          coalesce(v_prop_prov->'phone', pg_catalog.jsonb_build_object('value', v_val))
            || pg_catalog.jsonb_build_object('source_kind', 'BACKFILL_EMPTY_FIELD')
        );
      end if;
    end if;

    -- address
    v_val := v_prop_fields->>'address';
    if nullif(pg_catalog.btrim(coalesce(v_wp.address, '')), '') is null and v_val is not null then
      if 'address' = any(v_protected_fields) then
        v_skipped_protected := pg_catalog.array_append(v_skipped_protected, 'address');
      else
        v_next_address := v_val;
        v_changed_fields := pg_catalog.array_append(v_changed_fields, 'address');
        v_field_provenance := v_field_provenance || pg_catalog.jsonb_build_object(
          'address',
          coalesce(v_prop_prov->'address', pg_catalog.jsonb_build_object('value', v_val))
            || pg_catalog.jsonb_build_object('source_kind', 'BACKFILL_EMPTY_FIELD')
        );
      end if;
    end if;

    -- national_id_issued_at
    v_val := v_prop_fields->>'national_id_issued_at';
    if v_wp.national_id_issued_at is null and v_val is not null then
      if 'national_id_issued_at' = any(v_protected_fields) then
        v_skipped_protected := pg_catalog.array_append(v_skipped_protected, 'national_id_issued_at');
      else
        v_next_issued_at := v_val::date;
        v_changed_fields := pg_catalog.array_append(v_changed_fields, 'national_id_issued_at');
        v_field_provenance := v_field_provenance || pg_catalog.jsonb_build_object(
          'national_id_issued_at',
          coalesce(v_prop_prov->'national_id_issued_at', pg_catalog.jsonb_build_object('value', v_val))
            || pg_catalog.jsonb_build_object('source_kind', 'BACKFILL_EMPTY_FIELD')
        );
      end if;
    end if;

    -- national_id_issued_place
    v_val := v_prop_fields->>'national_id_issued_place';
    if nullif(pg_catalog.btrim(coalesce(v_wp.national_id_issued_place, '')), '') is null and v_val is not null then
      if 'national_id_issued_place' = any(v_protected_fields) then
        v_skipped_protected := pg_catalog.array_append(v_skipped_protected, 'national_id_issued_place');
      else
        v_next_issued_place := v_val;
        v_changed_fields := pg_catalog.array_append(v_changed_fields, 'national_id_issued_place');
        v_field_provenance := v_field_provenance || pg_catalog.jsonb_build_object(
          'national_id_issued_place',
          coalesce(v_prop_prov->'national_id_issued_place', pg_catalog.jsonb_build_object('value', v_val))
            || pg_catalog.jsonb_build_object('source_kind', 'BACKFILL_EMPTY_FIELD')
        );
      end if;
    end if;

    if coalesce(pg_catalog.cardinality(v_changed_fields), 0) = 0 then
      v_skipped_count := v_skipped_count + 1;
      continue;
    end if;

    v_updated_count := v_updated_count + 1;

    if not v_dry_run then
      v_before := pg_catalog.to_jsonb(v_wp);

      update public.worker_profiles
         set date_of_birth = v_next_dob,
             gender = v_next_gender,
             phone = v_next_phone,
             address = v_next_address,
             national_id_issued_at = v_next_issued_at,
             national_id_issued_place = v_next_issued_place,
             version = version + 1,
             updated_by_user_id = coalesce(p_actor_app_user_id, updated_by_user_id)
       where worker_id = v_wp.worker_id
       returning * into v_wp;

      insert into public.worker_profile_revisions (
        worker_id,
        version,
        source_flow,
        actor_user_id,
        changed_fields,
        before_snapshot,
        after_snapshot,
        reason_id,
        reason_note,
        field_provenance
      ) values (
        v_wp.worker_id,
        v_wp.version,
        'BACKFILL_APPLY',
        p_actor_app_user_id,
        v_changed_fields,
        v_before,
        pg_catalog.to_jsonb(v_wp),
        null,
        '[BACKFILL_EMPTY_FIELDS]',
        v_field_provenance
      );

      if p_actor_app_user_id is not null then
        insert into public.direct_entry_audit_events (
          auth_subject, app_user_id, action, capability, resource_ref,
          scope_kind, outcome, reason_id, changed_fields
        ) values (
          v_auth_subject,
          p_actor_app_user_id,
          'worker_identity_backfill_profile_empty_fields',
          'entry_admin',
          v_wp.worker_id::text,
          'all',
          'APPLIED',
          null,
          v_changed_fields
        );
      end if;
    end if;

    v_updated_items := v_updated_items || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'worker_id', v_wp.worker_id,
        'worker_code', v_wp.worker_code,
        'filled_fields', pg_catalog.to_jsonb(v_changed_fields),
        'skipped_protected_fields', pg_catalog.to_jsonb(v_skipped_protected)
      )
    );
  end loop;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'dry_run', v_dry_run,
    'scanned_count', v_scanned_count,
    'updated_count', v_updated_count,
    'skipped_count', v_skipped_count,
    'updated_items', v_updated_items
  );
end;
$function$;

revoke all on function public.worker_identity_backfill_profile_empty_fields(uuid, uuid[], boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_backfill_profile_empty_fields(uuid, uuid[], boolean)
  to service_role;

-- =============================================================================
-- SECTION 9: Owner Alignment & Fail-Closed Security / RLS / ACL Postcheck
-- =============================================================================

do $align_and_verify_worker_identity_uat_hotfix_r3$
declare
  v_tables text[] := array[
    'public.worker_accounts',
    'public.worker_account_mapping_reviews'
  ];
  v_service_rpcs text[] := array[
    'public.worker_identity_create_profile_guarded(text, text, text, text, date, text, text, text, date, text, uuid, uuid, text, uuid, text)',
    'public.worker_account_resolve_login_identifier(text)',
    'public.worker_account_backfill_worker_id_links(boolean)',
    'public.worker_account_get_profile_status(uuid, uuid, uuid)',
    'public.worker_account_provision_profile_begin(uuid, uuid, uuid, integer, text, text)',
    'public.worker_account_provision_profile_finalize(uuid, uuid, uuid, uuid, uuid, uuid, text)',
    'public.worker_account_get_entry_status(uuid, uuid, uuid)',
    'public.worker_account_provision_begin(uuid, uuid, uuid, integer, text, text)',
    'public.worker_account_provision_finalize(uuid, uuid, uuid, uuid, uuid, uuid, text)',
    'public.worker_account_correct_cccd_admin(uuid, uuid, uuid, text, text, text)',
    'public.worker_identity_list_workers_filtered(uuid, text, uuid, text, text, text, integer, date, uuid, text, text, date, date, text, text, boolean)',
    'public.worker_identity_search_profiles_v2(uuid, uuid, text, text, text, integer, integer, boolean, date)',
    'public.worker_portal_get_profile(uuid, uuid)',
    'public.worker_portal_list_episodes(uuid, uuid, integer, integer)',
    'public.worker_portal_get_episode_detail(uuid, uuid, uuid)',
    'public.worker_portal_get_apply_contact(uuid, uuid)',
    'public.worker_attendance_get_context(uuid, uuid, uuid, integer)',
    'public.worker_attendance_record_punch(uuid, uuid, uuid, uuid, text, uuid, uuid, text, double precision, double precision, double precision, timestamp with time zone, boolean, text, text, bigint, text, text, double precision, integer, integer, boolean, text, integer)',
    'public.worker_identity_list_review_holds_paged(uuid, text, integer, integer)',
    'public.worker_identity_reconcile_legacy_hold(uuid, uuid, uuid[], text, uuid, text, date, text, text, text, date, text, text)',
    'public.worker_identity_backfill_profile_empty_fields(uuid, uuid[], boolean)'
  ];
  v_internal_secdef_fns text[] := array[
    'public.worker_identity__internal_profile_cccd_locked(uuid)',
    'public.worker_identity__internal_auto_link_worker_account_entry(uuid)',
    'public.worker_account__internal_profile_provision_reasons(uuid)',
    'public.worker_account__internal_entry_reconciliation_reasons(uuid)',
    'public.worker_identity__internal_field_last_modified(uuid, text, text, timestamp with time zone)',
    'public.worker_identity__internal_propose_profile_fields(uuid[])'
  ];
  v_internal_sql_fns text[] := array[
    'public.worker_identity__internal_parse_flexible_date(text)',
    'public.worker_identity__internal_normalize_field_value(text, jsonb)'
  ];
  v_unique_fn_names text[] := array[
    'worker_identity_create_profile_guarded',
    'worker_account_resolve_login_identifier',
    'worker_account_backfill_worker_id_links',
    'worker_account_get_profile_status',
    'worker_account_provision_profile_begin',
    'worker_account_provision_profile_finalize',
    'worker_account_get_entry_status',
    'worker_account_provision_begin',
    'worker_account_provision_finalize',
    'worker_account_correct_cccd_admin',
    'worker_identity_list_workers_filtered',
    'worker_identity_search_profiles_v2',
    'worker_portal_get_profile',
    'worker_portal_list_episodes',
    'worker_portal_get_episode_detail',
    'worker_portal_get_apply_contact',
    'worker_attendance_get_context',
    'worker_attendance_record_punch',
    'worker_identity_list_review_holds_paged',
    'worker_identity_reconcile_legacy_hold',
    'worker_identity_backfill_profile_empty_fields',
    'worker_identity__internal_profile_cccd_locked',
    'worker_identity__internal_auto_link_worker_account_entry',
    'worker_account__internal_profile_provision_reasons',
    'worker_account__internal_entry_reconciliation_reasons',
    'worker_identity__internal_field_last_modified',
    'worker_identity__internal_propose_profile_fields',
    'worker_identity__internal_parse_flexible_date',
    'worker_identity__internal_normalize_field_value'
  ];
  v_fn_name text;
  v_overload_count integer;
  v_sig text;
  v_oid oid;
  v_proc_owner oid;
  v_base_owner_oid oid;
  v_base_owner name;
  v_base_owner_bypassrls boolean := false;
  v_can_set_owner boolean := false;
  v_rec record;
  v_tbl text;
  v_tbl_oid oid;
  v_tbl_rec record;
begin
  select c.relowner, r.rolname, (r.rolsuper or r.rolbypassrls)
    into v_base_owner_oid, v_base_owner, v_base_owner_bypassrls
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entries'::pg_catalog.regclass;

  if v_base_owner is null or v_base_owner_oid is null or not coalesce(v_base_owner_bypassrls, false) then
    raise exception 'Worker Identity UAT hotfix R3 postcheck failed: base owner missing or lacks BYPASSRLS'
      using errcode = '55000';
  end if;

  v_can_set_owner := pg_catalog.pg_has_role(current_user, v_base_owner_oid, 'SET');

  foreach v_tbl in array v_tables loop
    v_tbl_oid := pg_catalog.to_regclass(v_tbl);
    if v_tbl_oid is null then
      raise exception 'Worker Identity UAT hotfix R3 postcheck failed: missing table %', v_tbl
        using errcode = '55000';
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
      raise exception 'Worker Identity UAT hotfix R3 postcheck failed: RLS/ACL drift on %', v_tbl
        using errcode = '55000';
    end if;
  end loop;

  foreach v_fn_name in array v_unique_fn_names loop
    select count(*)::integer
      into v_overload_count
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname = v_fn_name;

    if v_overload_count <> 1 then
      raise exception 'Worker Identity UAT hotfix R3 postcheck failed: expected exactly 1 overload for %, got %', v_fn_name, v_overload_count
        using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_service_rpcs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Worker Identity UAT hotfix R3 postcheck failed: missing service RPC %', v_sig using errcode = '55000';
    end if;
    select p.proowner into v_proc_owner from pg_catalog.pg_proc p where p.oid = v_oid;
    if v_can_set_owner and v_proc_owner is distinct from v_base_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_base_owner);
    end if;
    execute pg_catalog.format('revoke all on function %s from public, anon, authenticated, service_role', v_sig);
    execute pg_catalog.format('grant execute on function %s to service_role', v_sig);

    select p.prosecdef, p.proconfig, (r.rolsuper or r.rolbypassrls) as owner_bypassrls
      into v_rec
      from pg_catalog.pg_proc p
      join pg_catalog.pg_roles r on r.oid = p.proowner
     where p.oid = v_oid;

    if not coalesce(v_rec.prosecdef, false)
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[])))
       or not coalesce(v_rec.owner_bypassrls, false) then
      raise exception 'Worker Identity UAT hotfix R3 postcheck failed: definer/search_path/BYPASSRLS invalid on %', v_sig using errcode = '55000';
    end if;

    if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'Worker Identity UAT hotfix R3 postcheck failed: RPC ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_internal_secdef_fns loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Worker Identity UAT hotfix R3 postcheck failed: missing internal secdef fn %', v_sig using errcode = '55000';
    end if;
    select p.proowner into v_proc_owner from pg_catalog.pg_proc p where p.oid = v_oid;
    if v_can_set_owner and v_proc_owner is distinct from v_base_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_base_owner);
    end if;
    execute pg_catalog.format('revoke all on function %s from public, anon, authenticated, service_role', v_sig);

    select p.prosecdef, p.proconfig, (r.rolsuper or r.rolbypassrls) as owner_bypassrls
      into v_rec
      from pg_catalog.pg_proc p
      join pg_catalog.pg_roles r on r.oid = p.proowner
     where p.oid = v_oid;

    if not coalesce(v_rec.prosecdef, false)
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[])))
       or not coalesce(v_rec.owner_bypassrls, false) then
      raise exception 'Worker Identity UAT hotfix R3 postcheck failed: internal definer/search_path/BYPASSRLS invalid on %', v_sig using errcode = '55000';
    end if;

    if pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE') then
      raise exception 'Worker Identity UAT hotfix R3 postcheck failed: internal ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_internal_sql_fns loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Worker Identity UAT hotfix R3 postcheck failed: missing internal fn %', v_sig using errcode = '55000';
    end if;
    select p.proowner into v_proc_owner from pg_catalog.pg_proc p where p.oid = v_oid;
    if v_can_set_owner and v_proc_owner is distinct from v_base_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_base_owner);
    end if;
    execute pg_catalog.format('revoke all on function %s from public, anon, authenticated, service_role', v_sig);

    if pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE') then
      raise exception 'Worker Identity UAT hotfix R3 postcheck failed: internal SQL fn ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;
end
$align_and_verify_worker_identity_uat_hotfix_r3$;

commit;

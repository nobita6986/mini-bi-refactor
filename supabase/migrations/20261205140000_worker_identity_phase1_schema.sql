-- Phase 1 Worker Identity Schema: canonical worker_profiles (NLD-xxxxxxx),
-- single-row counter, review holds (fail-closed), code aliases, immutable revisions,
-- additive direct_entries.worker_id, and minimal guarded SQL routines.

begin;

-- ---------------------------------------------------------------------------
-- 1. Single-row worker code counter (NLD-0000001+)
-- ---------------------------------------------------------------------------
create table public.worker_code_counters (
  counter_key text primary key check (counter_key = 'NLD'),
  last_value bigint not null default 0 check (last_value >= 0),
  updated_at timestamptz not null default now()
);

insert into public.worker_code_counters (counter_key, last_value)
values ('NLD', 0)
on conflict do nothing;

create trigger worker_code_counters_set_updated_at
  before update on public.worker_code_counters
  for each row execute function public.set_updated_at();

alter table public.worker_code_counters enable row level security;
alter table public.worker_code_counters force row level security;
revoke all on table public.worker_code_counters
  from public, anon, authenticated;
grant select on table public.worker_code_counters
  to service_role;

-- ---------------------------------------------------------------------------
-- 2. Immutable normalization & advisory lock key helpers
-- ---------------------------------------------------------------------------
create or replace function public.worker_identity_normalize_cccd_12(p_raw text)
returns text
language sql
immutable
set search_path = pg_catalog
as $$
  select case
    when p_raw is null then null
    else (
      select case
        when cleaned ~ '^[0-9]{12}$' and cleaned <> '000000000000' then cleaned
        else null
      end
      from (
        select pg_catalog.regexp_replace(p_raw, '[\s.-]+', '', 'g') as cleaned
      ) s
    )
  end;
$$;

create or replace function public.worker_identity_normalize_name(p_raw text)
returns text
language sql
immutable
set search_path = pg_catalog
as $$
  -- Force ICU case-folding so UAT databases with LC_COLLATE = 'C' fold Vietnamese
  -- uppercase characters identically while preserving diacritics.
  select pg_catalog.lower(
    pg_catalog.regexp_replace(
      pg_catalog.btrim(normalize(p_raw, NFC)),
      '\s+',
      ' ',
      'g'
    ) collate "und-x-icu"
  );
$$;

create or replace function public.worker_identity_cccd_lock_key(p_cccd_12 text)
returns bigint
language sql
immutable
set search_path = pg_catalog
as $$
  select pg_catalog.hashtextextended('worker_identity:' || p_cccd_12, 0);
$$;

-- ---------------------------------------------------------------------------
-- 3. Canonical worker profiles
-- ---------------------------------------------------------------------------
create table public.worker_profiles (
  worker_id uuid primary key default gen_random_uuid(),
  worker_code text not null unique check (worker_code ~ '^NLD-[0-9]{7,}$'),
  identity_status text not null check (
    identity_status in ('VERIFIED', 'PENDING_VERIFICATION', 'LEGACY_UNVERIFIED')
  ),
  national_id_normalized text null,
  national_id_kind text null check (national_id_kind in ('CCCD_12', 'CMND_9')),
  display_name text not null check (length(btrim(display_name)) between 1 and 256),
  display_name_norm text not null check (length(btrim(display_name_norm)) between 1 and 256),
  date_of_birth date null,
  gender text null,
  phone text null,
  address text null,
  national_id_issued_at date null,
  national_id_issued_place text null,
  profile_candidate_id uuid null unique
    references public.direct_entry_candidates(candidate_id) on delete restrict,
  merged_into_worker_id uuid null
    references public.worker_profiles(worker_id) on delete restrict
    check (merged_into_worker_id is null or merged_into_worker_id <> worker_id),
  version integer not null default 1 check (version >= 1),
  created_by_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  updated_by_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint worker_profiles_national_id_format_check check (
    (national_id_kind is null and national_id_normalized is null)
    or (
      national_id_kind is not null
      and national_id_normalized is not null
      and (
        (
          national_id_kind = 'CCCD_12'
          and national_id_normalized ~ '^[0-9]{12}$'
          and national_id_normalized <> '000000000000'
        )
        or (
          national_id_kind = 'CMND_9'
          and national_id_normalized ~ '^[0-9]{9}$'
          and national_id_normalized <> '000000000'
        )
      )
    )
  ),
  constraint worker_profiles_active_status_cccd_check check (
    identity_status not in ('VERIFIED', 'PENDING_VERIFICATION')
    or (
      national_id_kind is not null
      and national_id_normalized is not null
      and national_id_kind = 'CCCD_12'
    )
  )
);

-- Enforce one unmerged root profile per 12-digit CCCD regardless of identity_status
-- (covers VERIFIED, PENDING_VERIFICATION, and LEGACY_UNVERIFIED alike).
create unique index worker_profiles_active_cccd12_uidx
  on public.worker_profiles (national_id_normalized)
  where national_id_normalized is not null
    and national_id_kind = 'CCCD_12'
    and merged_into_worker_id is null;

create index worker_profiles_merged_into_idx
  on public.worker_profiles (merged_into_worker_id)
  where merged_into_worker_id is not null;

create trigger worker_profiles_set_updated_at
  before update on public.worker_profiles
  for each row execute function public.set_updated_at();

alter table public.worker_profiles enable row level security;
alter table public.worker_profiles force row level security;
revoke all on table public.worker_profiles
  from public, anon, authenticated;
grant select, insert, update on table public.worker_profiles
  to service_role;

-- ---------------------------------------------------------------------------
-- 4. Unreconciled CCCD review holds (fail-closed barrier)
-- ---------------------------------------------------------------------------
create table public.worker_identity_review_holds (
  hold_id uuid primary key default gen_random_uuid(),
  national_id_normalized text not null check (
    national_id_normalized ~ '^[0-9]{12}$'
    and national_id_normalized <> '000000000000'
  ),
  hold_status text not null default 'OPEN' check (hold_status in ('OPEN', 'RESOLVED')),
  hold_reason text not null check (
    hold_reason in (
      'LEGACY_IDENTITY_CONFLICT',
      'LEGACY_MISSING_DOB',
      'LEGACY_MULTI_ACTIVE',
      'LEGACY_DUPLICATE_EPISODE',
      'MANUAL_REVIEW'
    )
  ),
  source_entry_ids uuid[] not null default '{}',
  source_reconciliation_ids uuid[] not null default '{}',
  resolved_worker_id uuid null
    references public.worker_profiles(worker_id) on delete restrict,
  resolved_by_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  resolved_at timestamptz null,
  resolution_note text null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index worker_identity_review_holds_open_cccd12_uidx
  on public.worker_identity_review_holds (national_id_normalized)
  where hold_status = 'OPEN';

create trigger worker_identity_review_holds_set_updated_at
  before update on public.worker_identity_review_holds
  for each row execute function public.set_updated_at();

alter table public.worker_identity_review_holds enable row level security;
alter table public.worker_identity_review_holds force row level security;
revoke all on table public.worker_identity_review_holds
  from public, anon, authenticated;
grant select, insert, update on table public.worker_identity_review_holds
  to service_role;

-- ---------------------------------------------------------------------------
-- 5. Guards enforcing immutability & mutual exclusion between active profiles and OPEN holds
-- ---------------------------------------------------------------------------
create or replace function public.worker_identity__trg_worker_profiles_guard()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if tg_op = 'UPDATE' and new.worker_code is distinct from old.worker_code then
    raise exception 'WORKER_CODE_IMMUTABLE' using errcode = '55000';
  end if;

  if new.national_id_kind = 'CCCD_12'
     and new.national_id_normalized is not null
     and new.merged_into_worker_id is null then
    perform pg_catalog.pg_advisory_xact_lock(
      public.worker_identity_cccd_lock_key(new.national_id_normalized)
    );

    if coalesce(pg_catalog.current_setting('app.worker_identity_resolving_hold', true), '') <> 'true'
       and exists (
         select 1
           from public.worker_identity_review_holds h
          where h.national_id_normalized = new.national_id_normalized
            and h.hold_status = 'OPEN'
       ) then
      raise exception 'WORKER_IDENTITY_REVIEW_REQUIRED' using errcode = 'PT409';
    end if;
  end if;

  return new;
end;
$$;

revoke all on function public.worker_identity__trg_worker_profiles_guard()
  from public, anon, authenticated, service_role;

create trigger worker_profiles_guard
  before insert or update on public.worker_profiles
  for each row execute function public.worker_identity__trg_worker_profiles_guard();

create or replace function public.worker_identity__trg_review_holds_guard()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if new.hold_status = 'OPEN' then
    perform pg_catalog.pg_advisory_xact_lock(
      public.worker_identity_cccd_lock_key(new.national_id_normalized)
    );

    if exists (
      select 1
        from public.worker_profiles wp
       where wp.national_id_normalized = new.national_id_normalized
         and wp.national_id_kind = 'CCCD_12'
         and wp.merged_into_worker_id is null
    ) then
      raise exception 'WORKER_IDENTITY_PROFILE_ALREADY_EXISTS' using errcode = 'PT409';
    end if;
  end if;

  return new;
end;
$$;

revoke all on function public.worker_identity__trg_review_holds_guard()
  from public, anon, authenticated, service_role;

create trigger worker_identity_review_holds_guard
  before insert or update on public.worker_identity_review_holds
  for each row execute function public.worker_identity__trg_review_holds_guard();

-- ---------------------------------------------------------------------------
-- 6. Code aliases (legacy hrp-YYYY-NNNNNN & merged NLD-xxxxxxx)
-- ---------------------------------------------------------------------------
create table public.worker_code_aliases (
  alias_code text primary key,
  alias_kind text not null check (alias_kind in ('LEGACY_ENTRY_CODE', 'MERGED_WORKER_CODE')),
  worker_id uuid not null references public.worker_profiles(worker_id) on delete restrict,
  entry_id uuid null references public.direct_entries(entry_id) on delete restrict,
  is_active boolean not null default true,
  reassigned_from_worker_id uuid null
    references public.worker_profiles(worker_id) on delete restrict,
  reassigned_at timestamptz null,
  reassigned_by_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  reassignment_reason text null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint worker_code_aliases_kind_entry_check check (
    (alias_kind = 'LEGACY_ENTRY_CODE' and entry_id is not null)
    or (alias_kind = 'MERGED_WORKER_CODE' and entry_id is null)
  )
);

create index worker_code_aliases_active_worker_idx
  on public.worker_code_aliases (worker_id)
  where is_active = true;

create index worker_code_aliases_entry_idx
  on public.worker_code_aliases (entry_id)
  where entry_id is not null;

create trigger worker_code_aliases_set_updated_at
  before update on public.worker_code_aliases
  for each row execute function public.set_updated_at();

alter table public.worker_code_aliases enable row level security;
alter table public.worker_code_aliases force row level security;
revoke all on table public.worker_code_aliases
  from public, anon, authenticated;
grant select, insert, update on table public.worker_code_aliases
  to service_role;

-- ---------------------------------------------------------------------------
-- 7. Immutable worker profile revisions
-- ---------------------------------------------------------------------------
create table public.worker_profile_revisions (
  revision_id uuid primary key default gen_random_uuid(),
  worker_id uuid not null references public.worker_profiles(worker_id) on delete restrict,
  version integer not null check (version >= 1),
  source_flow text not null check (
    source_flow in (
      'INTAKE_CREATE',
      'INTAKE_UPDATE',
      'PRIVILEGED_EDIT',
      'ADMIN_CCCD_CORRECT',
      'BACKFILL_APPLY',
      'RECONCILE_MERGE',
      'MAPPING_CORRECTION'
    )
  ),
  actor_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  changed_fields text[] not null default '{}',
  before_snapshot jsonb null,
  after_snapshot jsonb not null,
  reason_id uuid null
    references public.direct_entry_restricted_reasons(reason_id) on delete restrict,
  reason_note text null,
  created_at timestamptz not null default now(),
  unique (worker_id, version)
);

create index worker_profile_revisions_worker_created_idx
  on public.worker_profile_revisions (worker_id, created_at desc);

create trigger worker_profile_revisions_immutable
  before update or delete on public.worker_profile_revisions
  for each row execute function public.direct_entry_reject_immutable_change();

alter table public.worker_profile_revisions enable row level security;
alter table public.worker_profile_revisions force row level security;
revoke all on table public.worker_profile_revisions
  from public, anon, authenticated;
grant select, insert on table public.worker_profile_revisions
  to service_role;

-- ---------------------------------------------------------------------------
-- 8. Additive nullable FK on direct_entries
-- ---------------------------------------------------------------------------
alter table public.direct_entries
  add column if not exists worker_id uuid null
  references public.worker_profiles(worker_id) on delete restrict;

create index if not exists direct_entries_worker_id_first_work_date_idx
  on public.direct_entries (worker_id, first_work_date desc)
  where worker_id is not null;

-- ---------------------------------------------------------------------------
-- 9. Core SQL routines
-- ---------------------------------------------------------------------------
create or replace function public.worker_identity_allocate_worker_code()
returns text
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_next bigint;
begin
  insert into public.worker_code_counters (counter_key, last_value)
  values ('NLD', 0)
  on conflict (counter_key) do nothing;

  update public.worker_code_counters
     set last_value = last_value + 1
   where counter_key = 'NLD'
  returning last_value into v_next;

  return 'NLD-' || pg_catalog.lpad(v_next::text, 7, '0');
end;
$$;

create or replace function public.worker_identity_resolve_code(p_code text)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare
  v_raw text := pg_catalog.btrim(coalesce(p_code, ''));
  v_code text;
  v_alias public.worker_code_aliases%rowtype;
  v_profile public.worker_profiles%rowtype;
  v_entry record;
  v_orig_worker_id uuid := null;
  v_hops integer := 0;
begin
  if v_raw = '' then
    return jsonb_build_object(
      'found', false,
      'input_code', p_code,
      'resolution_kind', null,
      'worker_id', null,
      'worker_code', null,
      'entry_id', null,
      'identity_status', null,
      'merged_from_worker_id', null
    );
  end if;

  if v_raw ~* '^NLD-[0-9]{7,}$' then
    v_code := pg_catalog.upper(v_raw);
  elsif v_raw ~* '^hrp-[0-9]{4}-[0-9]{6}$' then
    v_code := pg_catalog.lower(v_raw);
  else
    v_code := v_raw;
  end if;

  select *
    into v_alias
    from public.worker_code_aliases a
   where a.alias_code = v_code
     and a.is_active = true;

  if found then
    select *
      into v_profile
      from public.worker_profiles wp
     where wp.worker_id = v_alias.worker_id;

    v_orig_worker_id := v_profile.worker_id;
    while found and v_profile.merged_into_worker_id is not null and v_hops < 16 loop
      v_hops := v_hops + 1;
      select *
        into v_profile
        from public.worker_profiles wp
       where wp.worker_id = v_profile.merged_into_worker_id;
    end loop;

    return jsonb_build_object(
      'found', true,
      'input_code', v_code,
      'resolution_kind', v_alias.alias_kind,
      'worker_id', v_profile.worker_id,
      'worker_code', v_profile.worker_code,
      'entry_id', v_alias.entry_id,
      'identity_status', v_profile.identity_status,
      'merged_from_worker_id', case when v_hops > 0 then v_orig_worker_id else null end
    );
  end if;

  select *
    into v_profile
    from public.worker_profiles wp
   where wp.worker_code = v_code;

  if found then
    v_orig_worker_id := v_profile.worker_id;
    while found and v_profile.merged_into_worker_id is not null and v_hops < 16 loop
      v_hops := v_hops + 1;
      select *
        into v_profile
        from public.worker_profiles wp
       where wp.worker_id = v_profile.merged_into_worker_id;
    end loop;

    return jsonb_build_object(
      'found', true,
      'input_code', v_code,
      'resolution_kind', case when v_hops > 0 then 'MERGED_WORKER_PROFILE' else 'ACTIVE_WORKER_PROFILE' end,
      'worker_id', v_profile.worker_id,
      'worker_code', v_profile.worker_code,
      'entry_id', null,
      'identity_status', v_profile.identity_status,
      'merged_from_worker_id', case when v_hops > 0 then v_orig_worker_id else null end
    );
  end if;

  select de.entry_id, de.worker_id
    into v_entry
    from public.direct_entries de
   where de.employee_code = v_code
   limit 1;

  if found then
    if v_entry.worker_id is not null then
      select *
        into v_profile
        from public.worker_profiles wp
       where wp.worker_id = v_entry.worker_id;

      v_orig_worker_id := v_profile.worker_id;
      while found and v_profile.merged_into_worker_id is not null and v_hops < 16 loop
        v_hops := v_hops + 1;
        select *
          into v_profile
          from public.worker_profiles wp
         where wp.worker_id = v_profile.merged_into_worker_id;
      end loop;

      return jsonb_build_object(
        'found', true,
        'input_code', v_code,
        'resolution_kind', 'DIRECT_ENTRY_MAPPED',
        'worker_id', v_profile.worker_id,
        'worker_code', v_profile.worker_code,
        'entry_id', v_entry.entry_id,
        'identity_status', v_profile.identity_status,
        'merged_from_worker_id', case when v_hops > 0 then v_orig_worker_id else null end
      );
    end if;

    return jsonb_build_object(
      'found', true,
      'input_code', v_code,
      'resolution_kind', 'UNMAPPED_LEGACY_ENTRY',
      'worker_id', null,
      'worker_code', null,
      'entry_id', v_entry.entry_id,
      'identity_status', null,
      'merged_from_worker_id', null
    );
  end if;

  return jsonb_build_object(
    'found', false,
    'input_code', v_code,
    'resolution_kind', null,
    'worker_id', null,
    'worker_code', null,
    'entry_id', null,
    'identity_status', null,
    'merged_from_worker_id', null
  );
end;
$$;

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
as $$
declare
  v_display_name text;
  v_display_name_norm text;
  v_nid_kind text;
  v_nid_norm text;
  v_stripped_nid text;
  v_worker_code text;
  v_profile public.worker_profiles%rowtype;
begin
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
  if length(v_display_name) < 1 or length(v_display_name) > 256 then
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
    reason_note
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
    to_jsonb(v_profile),
    p_reason_id,
    p_reason_note
  );

  return to_jsonb(v_profile);
end;
$$;

-- ---------------------------------------------------------------------------
-- 10. Strict ACL lock on new routines
-- ---------------------------------------------------------------------------
revoke all on function public.worker_identity_normalize_cccd_12(text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_normalize_cccd_12(text)
  to service_role;

revoke all on function public.worker_identity_normalize_name(text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_normalize_name(text)
  to service_role;

revoke all on function public.worker_identity_cccd_lock_key(text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_cccd_lock_key(text)
  to service_role;

revoke all on function public.worker_identity_allocate_worker_code()
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_allocate_worker_code()
  to service_role;

revoke all on function public.worker_identity_resolve_code(text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_resolve_code(text)
  to service_role;

revoke all on function public.worker_identity_create_profile_guarded(
  text, text, text, text, date, text, text, text, date, text, uuid, uuid, text, uuid, text
)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_create_profile_guarded(
  text, text, text, text, date, text, text, text, date, text, uuid, uuid, text, uuid, text
)
  to service_role;

commit;

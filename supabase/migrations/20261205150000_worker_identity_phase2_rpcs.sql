-- =============================================================================
-- Phase 2 Worker Identity Backend RPCs & Unified Legacy Write Paths
--
-- Scope (strictly additive, single migration):
--   A. Shared internal helpers (worker_identity__internal_*, revoked from all)
--      + tightly scoped worker_id-linking exemption on direct_entry_entry_version_guard.
--   B. Part 2.1 HTTP-callable SQL RPCs (service_role EXECUTE ONLY):
--      - worker_identity_lookup_by_cccd
--      - worker_identity_search_profiles
--      - worker_identity_get_profile
--      - worker_identity_create_profile
--      - worker_identity_update_profile_intake
--      - worker_identity_privileged_edit_profile
--   C. Part 2.2 Attach Project & Unified Legacy Write Paths:
--      - worker_identity_attach_project (service_role EXECUTE ONLY)
--      - Unify all 9 legacy write paths preserving exact signatures, ACLs,
--        and JSON return shapes:
--        (a) direct_entry_create_full_profile_batch (covers 1.0/1.1/1.2/v2/stages/Excel/CLI)
--        (b) direct_entry_create_batch (covers legacy batch & Paste)
--        (c) direct_entry_create_draft_row & direct_entry_update_draft_row
--        (d) Excel/XLSX/TSV/CLI (covered via a/b/e)
--        (e) direct_entry_transition_submission_apply (DRAFT -> SUBMITTED)
--        (f) direct_entry_privileged_edit
--        (g) direct_entry_create_change_request & direct_entry_apply_change_item
--        (h) direct_entry_resolve_cccd_review, direct_entry_apply_cccd_manual_resolution,
--            direct_entry_complete_cccd_qr_extraction
--        (i) worker_account_correct_cccd_admin
--   D. Owner alignment and fail-closed SECURITY DEFINER / search_path / ACL postcheck.
-- =============================================================================

begin;

-- ---------------------------------------------------------------------------
-- 0. Minimal supporting indexes for Phase 2 lookup & duplicate-episode guard
-- ---------------------------------------------------------------------------
create index if not exists direct_entries_worker_project_date_idx
  on public.direct_entries (worker_id, project_id, first_work_date)
  where worker_id is not null and deleted_at is null and voided_at is null;

create index if not exists worker_profiles_active_updated_idx
  on public.worker_profiles (updated_at desc, worker_id desc)
  where merged_into_worker_id is null;

-- ---------------------------------------------------------------------------
-- A. Shared Internal Helpers (revoked from public, anon, authenticated, service_role)
-- ---------------------------------------------------------------------------
create or replace function public.worker_identity__internal_cccd_ref(p_cccd_12 text)
returns text
language sql
immutable
set search_path = pg_catalog
as $function$
  select case
    when p_cccd_12 is null then null
    else 'CCCD#' || pg_catalog.left(
      pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_cccd_12, 'UTF8')), 'hex'),
      8
    )
  end;
$function$;

revoke all on function public.worker_identity__internal_cccd_ref(text)
  from public, anon, authenticated, service_role;

create or replace function public.worker_identity__internal_mask_cccd(p_raw text)
returns text
language sql
immutable
set search_path = pg_catalog
as $function$
  select case
    when p_raw is null or pg_catalog.length(p_raw) = 0 then null
    when pg_catalog.length(p_raw) >= 6 then
      pg_catalog.left(p_raw, 3) || '******' || pg_catalog.right(p_raw, 3)
    else '******' || pg_catalog.right(p_raw, 3)
  end;
$function$;

revoke all on function public.worker_identity__internal_mask_cccd(text)
  from public, anon, authenticated, service_role;

create or replace function public.worker_identity__internal_parse_iso_date(
  p_raw text,
  p_err_code text default 'WORKER_DATE_INVALID'
)
returns date
language plpgsql
immutable
set search_path = pg_catalog
as $function$
declare
  v_trimmed text := nullif(pg_catalog.btrim(coalesce(p_raw, '')), '');
  v_date date;
begin
  if v_trimmed is null then
    return null;
  end if;
  if v_trimmed !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    raise exception '%', p_err_code using errcode = '22023';
  end if;
  begin
    v_date := v_trimmed::date;
    if pg_catalog.to_char(v_date, 'YYYY-MM-DD') <> v_trimmed then
      raise exception '%', p_err_code using errcode = '22023';
    end if;
  exception when others then
    raise exception '%', p_err_code using errcode = '22023';
  end;
  return v_date;
end;
$function$;

revoke all on function public.worker_identity__internal_parse_iso_date(text, text)
  from public, anon, authenticated, service_role;

create or replace function public.worker_identity__internal_try_parse_iso_date(p_raw text)
returns date
language plpgsql
immutable
set search_path = pg_catalog
as $function$
declare
  v_trimmed text := nullif(pg_catalog.btrim(coalesce(p_raw, '')), '');
  v_date date;
begin
  if v_trimmed is null then
    return null;
  end if;
  if v_trimmed ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    begin
      v_date := v_trimmed::date;
      if pg_catalog.to_char(v_date, 'YYYY-MM-DD') = v_trimmed then
        return v_date;
      end if;
    exception when others then
      return null;
    end;
  elsif v_trimmed ~ '^[0-9]{2}/[0-9]{2}/[0-9]{4}$' then
    begin
      v_date := pg_catalog.to_date(v_trimmed, 'DD/MM/YYYY');
      if pg_catalog.to_char(v_date, 'DD/MM/YYYY') = v_trimmed then
        return v_date;
      end if;
    exception when others then
      return null;
    end;
  end if;
  return null;
end;
$function$;

revoke all on function public.worker_identity__internal_try_parse_iso_date(text)
  from public, anon, authenticated, service_role;

create or replace function public.worker_identity__internal_lock_cccds(
  p_cccds text[]
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_cccd text;
begin
  if p_cccds is null or pg_catalog.cardinality(p_cccds) = 0 then
    return;
  end if;

  for v_cccd in
    select distinct (norm.c collate "C") as c
      from pg_catalog.unnest(p_cccds) as raw_c
      cross join lateral (
        select public.worker_identity_normalize_cccd_12(raw_c) as c
      ) norm
     where norm.c is not null
     order by c asc
  loop
    perform pg_catalog.pg_advisory_xact_lock(
      public.worker_identity_cccd_lock_key(v_cccd)
    );
  end loop;
end;
$function$;

revoke all on function public.worker_identity__internal_lock_cccds(text[])
  from public, anon, authenticated, service_role;

create or replace function public.worker_identity__internal_lock_cccd_pair(
  p_cccd_a text,
  p_cccd_b text
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  perform public.worker_identity__internal_lock_cccds(array[p_cccd_a, p_cccd_b]);
end;
$function$;

revoke all on function public.worker_identity__internal_lock_cccd_pair(text, text)
  from public, anon, authenticated, service_role;

create or replace function public.worker_identity__internal_resolve_canonical_worker_id(
  p_worker_id uuid
)
returns uuid
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_cur uuid := p_worker_id;
  v_next uuid;
  v_hops integer := 0;
begin
  if p_worker_id is null then
    return null;
  end if;

  loop
    select wp.merged_into_worker_id
      into v_next
      from public.worker_profiles wp
     where wp.worker_id = v_cur;

    if not found then
      return null;
    end if;

    if v_next is null then
      return v_cur;
    end if;

    v_hops := v_hops + 1;
    if v_hops > 16 then
      raise exception 'WORKER_PROFILE_MERGE_CYCLE' using errcode = '55000';
    end if;
    v_cur := v_next;
  end loop;
end;
$function$;

revoke all on function public.worker_identity__internal_resolve_canonical_worker_id(uuid)
  from public, anon, authenticated, service_role;

create or replace function public.worker_identity__internal_inspect_cccd(
  p_cccd_12 text,
  p_exclude_entry_id uuid default null,
  p_exclude_worker_id uuid default null,
  p_exclude_worker_account_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_cccd text := public.worker_identity_normalize_cccd_12(p_cccd_12);
  v_hold public.worker_identity_review_holds%rowtype;
  v_profile public.worker_profiles%rowtype;
  v_unmapped_count integer := 0;
  v_unmapped_ids uuid[] := '{}'::uuid[];
begin
  if v_cccd is null then
    raise exception 'WORKER_NATIONAL_ID_INVALID' using errcode = '22023';
  end if;

  select count(*)::integer,
         coalesce((pg_catalog.array_agg(e.entry_id order by e.created_at asc, e.entry_id asc))[1:20], '{}'::uuid[])
    into v_unmapped_count, v_unmapped_ids
    from public.direct_entries e
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
   where s.state = 'SUBMITTED'
     and e.deleted_at is null
     and e.voided_at is null
     and e.worker_id is null
     and (p_exclude_entry_id is null or e.entry_id <> p_exclude_entry_id)
     and (
       p_exclude_worker_account_id is null
       or not exists (
         select 1
           from public.worker_account_entry_links l
          where l.entry_id = e.entry_id
            and l.worker_account_id = p_exclude_worker_account_id
            and l.link_state = 'VERIFIED'
       )
     )
     and e.worker_details->'national_id'->>'state' = 'provided'
     and public.worker_identity_normalize_cccd_12(e.worker_details->'national_id'->>'value') = v_cccd;

  select h.*
    into v_hold
    from public.worker_identity_review_holds h
   where h.national_id_normalized = v_cccd
     and h.hold_status = 'OPEN'
   limit 1;

  if found then
    return pg_catalog.jsonb_build_object(
      'status', 'NEEDS_RECONCILIATION',
      'reason', 'HOLD_OPEN',
      'hold_id', v_hold.hold_id,
      'hold_reason', v_hold.hold_reason,
      'unmapped_entry_count', v_unmapped_count,
      'unmapped_entry_ids', pg_catalog.to_jsonb(v_unmapped_ids)
    );
  end if;

  if v_unmapped_count > 0 then
    return pg_catalog.jsonb_build_object(
      'status', 'NEEDS_RECONCILIATION',
      'reason', 'UNMAPPED_LEGACY_ENTRIES',
      'hold_id', null,
      'hold_reason', null,
      'unmapped_entry_count', v_unmapped_count,
      'unmapped_entry_ids', pg_catalog.to_jsonb(v_unmapped_ids)
    );
  end if;

  select wp.*
    into v_profile
    from public.worker_profiles wp
   where wp.national_id_normalized = v_cccd
     and wp.national_id_kind = 'CCCD_12'
     and wp.merged_into_worker_id is null
     and (p_exclude_worker_id is null or wp.worker_id <> p_exclude_worker_id)
   limit 1;

  if found then
    return pg_catalog.jsonb_build_object(
      'status', 'EXISTING_PROFILE',
      'worker_id', v_profile.worker_id,
      'worker_code', v_profile.worker_code,
      'identity_status', v_profile.identity_status,
      'display_name', v_profile.display_name,
      'version', v_profile.version,
      'unmapped_entry_count', v_unmapped_count
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'status', 'NOT_FOUND',
    'unmapped_entry_count', 0
  );
end;
$function$;

revoke all on function public.worker_identity__internal_inspect_cccd(text, uuid, uuid, uuid)
  from public, anon, authenticated, service_role;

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
  v_wp public.worker_profiles%rowtype;
begin
  if p_worker_id is null then
    return false;
  end if;

  select wp.*
    into v_wp
    from public.worker_profiles wp
   where wp.worker_id = p_worker_id;

  if not found then
    return false;
  end if;

  if exists (
    select 1
      from public.direct_entries e
     where e.worker_id = p_worker_id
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

create or replace function public.worker_identity__internal_has_global_view(
  p_app_user_id uuid
)
returns boolean
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_authz_managed boolean := false;
begin
  if p_app_user_id is null then
    return false;
  end if;

  select coalesce(u.authz_managed, false)
    into v_authz_managed
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id
     and u.enabled;

  if not found or not coalesce(v_authz_managed, false) then
    return false;
  end if;

  return public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_admin', 'ALL', null)
    or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_privileged_edit', 'ALL', null)
    or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_view', 'ALL', null)
    or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'change_review', 'ALL', null);
end;
$function$;

revoke all on function public.worker_identity__internal_has_global_view(uuid)
  from public, anon, authenticated, service_role;

create or replace function public.worker_identity__internal_can_intake(
  p_auth_subject uuid,
  p_app_user_id uuid
)
returns boolean
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_authz_managed boolean := false;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  if public.direct_entry_actor_has_project_assignment(p_app_user_id) then
    return true;
  end if;

  select coalesce(u.authz_managed, false)
    into v_authz_managed
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id;

  if not coalesce(v_authz_managed, false) then
    return false;
  end if;

  return public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_admin', 'ALL', null)
    or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_privileged_edit', 'ALL', null)
    or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_create', 'OWN', null)
    or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_create', 'ALL', null)
    or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'submission_create', 'OWN', null)
    or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'submission_create', 'ALL', null);
end;
$function$;

revoke all on function public.worker_identity__internal_can_intake(uuid, uuid)
  from public, anon, authenticated, service_role;

create or replace function public.worker_identity__internal_can_view_any(
  p_auth_subject uuid,
  p_app_user_id uuid
)
returns boolean
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_authz_managed boolean := false;
  v_tl_team_id uuid := null;
  v_grants jsonb;
begin
  if public.worker_identity__internal_can_intake(p_auth_subject, p_app_user_id) then
    return true;
  end if;

  if public.worker_identity__internal_has_global_view(p_app_user_id) then
    return true;
  end if;

  begin
    v_tl_team_id := public.direct_entry_assert_team_leader_current_team(
      p_auth_subject, p_app_user_id, null
    );
  exception when insufficient_privilege then
    v_tl_team_id := null;
  end;
  if v_tl_team_id is not null then
    return true;
  end if;

  select coalesce(u.authz_managed, false)
    into v_authz_managed
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id;

  if not coalesce(v_authz_managed, false) then
    return false;
  end if;

  v_grants := public.direct_entry_authz__internal_resolve_effective_grants(p_app_user_id);
  return exists (
    select 1
      from pg_catalog.jsonb_to_recordset(v_grants) as g(capability text, scope_kind text)
     where g.capability in ('entry_privileged_edit', 'entry_view', 'change_review')
       and g.scope_kind in ('OWN', 'CONTEXT_TEAM', 'ALL')
  );
end;
$function$;

revoke all on function public.worker_identity__internal_can_view_any(uuid, uuid)
  from public, anon, authenticated, service_role;

create or replace function public.worker_identity__internal_can_view_profile(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_worker_id uuid
)
returns boolean
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_wp public.worker_profiles%rowtype;
  v_authz_managed boolean := false;
  v_tl_team_id uuid := null;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  if p_worker_id is null then
    return false;
  end if;

  select wp.*
    into v_wp
    from public.worker_profiles wp
   where wp.worker_id = p_worker_id;

  if not found then
    return false;
  end if;

  if public.worker_identity__internal_has_global_view(p_app_user_id) then
    return true;
  end if;

  if v_wp.created_by_user_id = p_app_user_id then
    return true;
  end if;

  begin
    v_tl_team_id := public.direct_entry_assert_team_leader_current_team(
      p_auth_subject, p_app_user_id, null
    );
  exception when insufficient_privilege then
    v_tl_team_id := null;
  end;

  select coalesce(u.authz_managed, false)
    into v_authz_managed
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id;

  return exists (
    select 1
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
     where e.worker_id = p_worker_id
       and e.deleted_at is null
       and e.voided_at is null
       and (
         e.created_by_user_id = p_app_user_id
         or (
           s.state <> 'DRAFT'
           and (
             public.direct_entry_actor_can_access_project(p_app_user_id, e.project_id)
             or (v_tl_team_id is not null and e.team_id = v_tl_team_id)
             or (
               coalesce(v_authz_managed, false)
               and e.team_id is not null
               and (
                 public.direct_entry_authz__internal_has_paired_capability(
                   p_app_user_id, 'entry_privileged_edit', 'CONTEXT_TEAM', e.team_id::text
                 )
                 or public.direct_entry_authz__internal_has_paired_capability(
                   p_app_user_id, 'change_review', 'CONTEXT_TEAM', e.team_id::text
                 )
               )
             )
           )
         )
       )
  );
end;
$function$;

revoke all on function public.worker_identity__internal_can_view_profile(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;

create or replace function public.worker_identity__internal_can_privileged_edit_profile(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_worker_id uuid
)
returns text
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_wp public.worker_profiles%rowtype;
  v_authz_managed boolean := false;
  v_is_full_admin boolean := false;
  v_tl_team_id uuid := null;
  v_ep_count integer := 0;
  v_has_denied_ep boolean := false;
  v_any_pm boolean := false;
  v_any_tl boolean := false;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  if p_worker_id is null then
    return null;
  end if;

  select wp.*
    into v_wp
    from public.worker_profiles wp
   where wp.worker_id = p_worker_id;

  if not found then
    return null;
  end if;

  select coalesce(u.authz_managed, false)
    into v_authz_managed
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id;

  begin
    perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);
    v_is_full_admin := true;
  exception when insufficient_privilege then
    v_is_full_admin := false;
  end;

  if v_is_full_admin
     or (
       coalesce(v_authz_managed, false)
       and public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_admin', 'ALL', null)
     ) then
    return 'admin_all';
  end if;

  if coalesce(v_authz_managed, false)
     and public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_privileged_edit', 'ALL', null) then
    return 'privileged_all';
  end if;

  select count(*)::integer
    into v_ep_count
    from public.direct_entries e
   where e.worker_id = p_worker_id
     and e.deleted_at is null
     and e.voided_at is null;

  if v_ep_count = 0 then
    if v_wp.created_by_user_id = p_app_user_id
       and coalesce(v_authz_managed, false)
       and public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_privileged_edit', 'OWN', null) then
      return 'privileged_own';
    end if;
    return null;
  end if;

  begin
    v_tl_team_id := public.direct_entry_assert_team_leader_current_team(
      p_auth_subject, p_app_user_id, null
    );
  exception when insufficient_privilege then
    v_tl_team_id := null;
  end;

  select bool_or(auth.authority is null),
         bool_or(auth.authority = 'project_manager'),
         bool_or(auth.authority in ('team_leader', 'privileged_team'))
    into v_has_denied_ep, v_any_pm, v_any_tl
    from (
      select public.direct_entry_resolve_direct_edit_authority(
               p_auth_subject,
               p_app_user_id,
               e.created_by_user_id,
               e.team_id,
               e.project_id,
               false,
               v_tl_team_id
             ) as authority
        from public.direct_entries e
       where e.worker_id = p_worker_id
         and e.deleted_at is null
         and e.voided_at is null
    ) auth;

  if coalesce(v_has_denied_ep, true) then
    return null;
  end if;

  if v_any_pm then
    return 'project';
  elsif v_any_tl then
    return 'team';
  end if;
  return 'own';
end;
$function$;

revoke all on function public.worker_identity__internal_can_privileged_edit_profile(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;

create or replace function public.worker_identity__internal_register_entry_alias(
  p_worker_id uuid,
  p_entry_id uuid,
  p_employee_code text
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_code text := nullif(pg_catalog.lower(pg_catalog.btrim(coalesce(p_employee_code, ''))), '');
begin
  if p_worker_id is null or p_entry_id is null or v_code is null then
    return;
  end if;

  insert into public.worker_code_aliases (
    alias_code,
    alias_kind,
    worker_id,
    entry_id,
    is_active
  ) values (
    v_code,
    'LEGACY_ENTRY_CODE',
    p_worker_id,
    p_entry_id,
    true
  )
  on conflict (alias_code) do nothing;
end;
$function$;

revoke all on function public.worker_identity__internal_register_entry_alias(uuid, uuid, text)
  from public, anon, authenticated, service_role;

create or replace function public.worker_identity__internal_link_entry(
  p_entry_id uuid,
  p_employee_code text,
  p_worker_details jsonb,
  p_actor_user_id uuid,
  p_source_flow text,
  p_allow_defer_blank_name boolean
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_cccd_12 text;
  v_inspect jsonb;
  v_worker_id uuid;
  v_display_name text;
  v_dob date;
  v_gender text;
  v_phone text;
  v_address text;
  v_issued_at date;
  v_issued_place text;
  v_created jsonb;
begin
  if p_worker_details is null or jsonb_typeof(p_worker_details) <> 'object' then
    return null;
  end if;

  if coalesce(p_worker_details->'national_id'->>'state', 'omitted') <> 'provided' then
    return null;
  end if;

  v_cccd_12 := public.worker_identity_normalize_cccd_12(p_worker_details->'national_id'->>'value');
  if v_cccd_12 is null then
    return null;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(public.worker_identity_cccd_lock_key(v_cccd_12));

  v_inspect := public.worker_identity__internal_inspect_cccd(
    v_cccd_12,
    p_exclude_entry_id => p_entry_id
  );

  if v_inspect->>'status' = 'NEEDS_RECONCILIATION' then
    raise exception 'WORKER_IDENTITY_REVIEW_REQUIRED' using errcode = 'PT409';
  end if;

  if v_inspect->>'status' = 'EXISTING_PROFILE' then
    v_worker_id := (v_inspect->>'worker_id')::uuid;
    if p_entry_id is not null and p_employee_code is not null then
      perform public.worker_identity__internal_register_entry_alias(
        v_worker_id, p_entry_id, p_employee_code
      );
    end if;
    return v_worker_id;
  end if;

  v_display_name := nullif(pg_catalog.btrim(coalesce(p_worker_details->>'display_name', '')), '');
  if v_display_name is null then
    if coalesce(p_allow_defer_blank_name, false) then
      return null;
    end if;
    raise exception 'WORKER_DISPLAY_NAME_INVALID' using errcode = '22023';
  end if;

  v_dob := public.worker_identity__internal_try_parse_iso_date(
    case when p_worker_details->'date_of_birth'->>'state' = 'provided'
      then p_worker_details->'date_of_birth'->>'value' else null end
  );
  v_gender := case
    when p_worker_details->'gender'->>'state' = 'provided'
         and p_worker_details->'gender'->>'value' in ('MALE', 'FEMALE', 'OTHER')
      then p_worker_details->'gender'->>'value'
    else null
  end;
  v_phone := case
    when p_worker_details->'phone'->>'state' = 'provided'
      then nullif(pg_catalog.btrim(p_worker_details->'phone'->>'value'), '')
    else null
  end;
  v_address := case
    when p_worker_details->'address'->>'state' = 'provided'
      then nullif(pg_catalog.btrim(p_worker_details->'address'->>'value'), '')
    else null
  end;
  v_issued_at := public.worker_identity__internal_try_parse_iso_date(
    case when p_worker_details->'national_id_issued_at'->>'state' = 'provided'
      then p_worker_details->'national_id_issued_at'->>'value' else null end
  );
  v_issued_place := case
    when p_worker_details->'national_id_issued_place'->>'state' = 'provided'
      then nullif(pg_catalog.btrim(p_worker_details->'national_id_issued_place'->>'value'), '')
    else null
  end;

  v_created := public.worker_identity_create_profile_guarded(
    'PENDING_VERIFICATION',
    v_display_name,
    v_cccd_12,
    'CCCD_12',
    v_dob,
    v_gender,
    v_phone,
    v_address,
    v_issued_at,
    v_issued_place,
    null,
    p_actor_user_id,
    coalesce(nullif(pg_catalog.btrim(p_source_flow), ''), 'INTAKE_CREATE'),
    null,
    null
  );

  v_worker_id := (v_created->>'worker_id')::uuid;
  if p_entry_id is not null and p_employee_code is not null then
    perform public.worker_identity__internal_register_entry_alias(
      v_worker_id, p_entry_id, p_employee_code
    );
  end if;
  return v_worker_id;
end;
$function$;

revoke all on function public.worker_identity__internal_link_entry(uuid, text, jsonb, uuid, text, boolean)
  from public, anon, authenticated, service_role;

create or replace function public.worker_identity__internal_assert_no_duplicate_episode(
  p_worker_id uuid,
  p_project_id text,
  p_first_work_date date,
  p_exclude_entry_id uuid default null,
  p_same_submission_id uuid default null,
  p_national_id_12 text default null
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_worker_id uuid;
  v_cccd_12 text;
begin
  if p_project_id is null or p_first_work_date is null then
    return;
  end if;

  v_worker_id := case
    when p_worker_id is not null then coalesce(
      public.worker_identity__internal_resolve_canonical_worker_id(p_worker_id),
      p_worker_id
    )
    else null
  end;

  v_cccd_12 := public.worker_identity_normalize_cccd_12(p_national_id_12);
  if v_cccd_12 is null and v_worker_id is not null then
    select wp.national_id_normalized
      into v_cccd_12
      from public.worker_profiles wp
     where wp.worker_id = v_worker_id
       and wp.national_id_kind = 'CCCD_12';
  elsif v_worker_id is null and v_cccd_12 is not null then
    select wp.worker_id
      into v_worker_id
      from public.worker_profiles wp
     where wp.national_id_kind = 'CCCD_12'
       and wp.national_id_normalized = v_cccd_12
       and wp.merged_into_worker_id is null
     limit 1;
  end if;

  if v_worker_id is null and v_cccd_12 is null then
    return;
  end if;

  if exists (
    select 1
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
     where e.project_id = p_project_id
       and e.first_work_date = p_first_work_date
       and e.deleted_at is null
       and e.voided_at is null
       and (
         s.state in ('SUBMITTED', 'REVIEW')
         or (p_same_submission_id is not null and e.submission_id = p_same_submission_id)
       )
       and (p_exclude_entry_id is null or e.entry_id <> p_exclude_entry_id)
       and (
         (v_worker_id is not null and e.worker_id = v_worker_id)
         or (
           v_cccd_12 is not null
           and coalesce(e.worker_details->'national_id'->>'state', 'omitted') = 'provided'
           and public.worker_identity_normalize_cccd_12(e.worker_details->'national_id'->>'value') = v_cccd_12
         )
       )
  ) then
    raise exception 'WORKER_DUPLICATE_EPISODE' using errcode = 'PT409';
  end if;
end;
$function$;

revoke all on function public.worker_identity__internal_assert_no_duplicate_episode(uuid, text, date, uuid, uuid, text)
  from public, anon, authenticated, service_role;

create or replace function public.worker_identity__internal_build_profile_summary(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_worker_id uuid,
  p_active_only_episodes boolean default true
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_wp public.worker_profiles%rowtype;
  v_can_intake boolean := false;
  v_global_view boolean := false;
  v_authz_managed boolean := false;
  v_tl_team_id uuid := null;
  v_priv_auth text := null;
  v_cccd_locked boolean := false;
  v_episode_count integer := 0;
  v_episodes jsonb := '[]'::jsonb;
begin
  select wp.*
    into v_wp
    from public.worker_profiles wp
   where wp.worker_id = p_worker_id;

  if not found then
    return null;
  end if;

  v_can_intake := public.worker_identity__internal_can_intake(p_auth_subject, p_app_user_id);
  v_global_view := public.worker_identity__internal_has_global_view(p_app_user_id);
  v_priv_auth := public.worker_identity__internal_can_privileged_edit_profile(p_auth_subject, p_app_user_id, p_worker_id);
  v_cccd_locked := public.worker_identity__internal_profile_cccd_locked(p_worker_id);

  select coalesce(u.authz_managed, false)
    into v_authz_managed
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id;

  begin
    v_tl_team_id := public.direct_entry_assert_team_leader_current_team(
      p_auth_subject, p_app_user_id, null
    );
  exception when insufficient_privilege then
    v_tl_team_id := null;
  end;

  with visible_episodes as (
    select e.entry_id,
           e.employee_code,
           e.project_id,
           coalesce(pr.display_name, e.project_id) as project_name,
           e.first_work_date,
           e.submission_id,
           s.state as submission_state,
           coalesce(st.status, 'ON') as employment_status,
           e.labor_type,
           e.provider_type,
           e.recruiter_id,
           e.team_id,
           e.version,
           e.created_at
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
      left join public.direct_entry_projects pr
        on pr.project_id = e.project_id
      left join lateral (
        select ev.status
          from public.direct_entry_employment_status_events ev
         where ev.entry_id = e.entry_id
         order by ev.version desc
         limit 1
      ) st on true
     where e.worker_id = p_worker_id
       and e.deleted_at is null
       and e.voided_at is null
       and (
         v_global_view
         or e.created_by_user_id = p_app_user_id
         or (
           s.state <> 'DRAFT'
           and (
             public.direct_entry_actor_can_access_project(p_app_user_id, e.project_id)
             or (v_tl_team_id is not null and e.team_id = v_tl_team_id)
             or (
               coalesce(v_authz_managed, false)
               and e.team_id is not null
               and (
                 public.direct_entry_authz__internal_has_paired_capability(
                   p_app_user_id, 'entry_privileged_edit', 'CONTEXT_TEAM', e.team_id::text
                 )
                 or public.direct_entry_authz__internal_has_paired_capability(
                   p_app_user_id, 'change_review', 'CONTEXT_TEAM', e.team_id::text
                 )
               )
             )
           )
         )
       )
  )
  select count(*)::integer,
         coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'entry_id', ep.entry_id,
               'employee_code', ep.employee_code,
               'project_id', ep.project_id,
               'project_name', ep.project_name,
               'first_work_date', pg_catalog.to_char(ep.first_work_date, 'YYYY-MM-DD'),
               'submission_id', ep.submission_id,
               'submission_state', ep.submission_state,
               'employment_status', ep.employment_status,
               'labor_type', ep.labor_type,
               'provider_type', ep.provider_type,
               'recruiter_id', ep.recruiter_id,
               'team_id', ep.team_id,
               'version', ep.version,
               'created_at', ep.created_at
             )
             order by ep.first_work_date desc, ep.created_at desc, ep.entry_id desc
           ) filter (where not coalesce(p_active_only_episodes, true) or ep.employment_status <> 'OFF'),
           '[]'::jsonb
         )
    into v_episode_count, v_episodes
    from visible_episodes ep;

  return pg_catalog.jsonb_build_object(
    'worker_id', v_wp.worker_id,
    'worker_code', v_wp.worker_code,
    'identity_status', v_wp.identity_status,
    'display_name', v_wp.display_name,
    'date_of_birth', case when v_wp.date_of_birth is null then null else pg_catalog.to_char(v_wp.date_of_birth, 'YYYY-MM-DD') end,
    'gender', v_wp.gender,
    'phone', v_wp.phone,
    'address', v_wp.address,
    'national_id_kind', v_wp.national_id_kind,
    'national_id', case when v_can_intake then v_wp.national_id_normalized else null end,
    'national_id_masked', public.worker_identity__internal_mask_cccd(v_wp.national_id_normalized),
    'cccd_ref', case when v_wp.national_id_kind = 'CCCD_12' then public.worker_identity__internal_cccd_ref(v_wp.national_id_normalized) else null end,
    'national_id_issued_at', case when v_wp.national_id_issued_at is null then null else pg_catalog.to_char(v_wp.national_id_issued_at, 'YYYY-MM-DD') end,
    'national_id_issued_place', v_wp.national_id_issued_place,
    'version', v_wp.version,
    'cccd_locked', v_cccd_locked,
    'created_at', v_wp.created_at,
    'updated_at', v_wp.updated_at,
    'allowed_actions', pg_catalog.jsonb_build_object(
      'can_intake_edit', (v_can_intake and v_wp.merged_into_worker_id is null),
      'can_privileged_edit', (v_priv_auth is not null and v_wp.merged_into_worker_id is null),
      'can_privileged_edit_cccd', (v_priv_auth is not null and not v_cccd_locked and v_wp.merged_into_worker_id is null),
      'can_attach_project', (v_can_intake and v_wp.merged_into_worker_id is null)
    ),
    'episode_count', v_episode_count,
    'active_episodes', v_episodes
  );
end;
$function$;

revoke all on function public.worker_identity__internal_build_profile_summary(uuid, uuid, uuid, boolean)
  from public, anon, authenticated, service_role;

create or replace function public.worker_identity__internal_assert_entry_cccd_mutation_allowed(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_entry public.direct_entries,
  p_next_worker_details jsonb,
  p_require_full_worker_authority boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_cur_state text;
  v_next_state text;
  v_cur_raw text;
  v_next_raw text;
  v_cur_cccd text;
  v_next_cccd text;
  v_changed boolean := false;
  v_worker_id uuid := null;
  v_wp public.worker_profiles%rowtype;
  v_inspect jsonb;
begin
  perform public.worker_account__internal_assert_entry_cccd_unchanged(
    p_entry.entry_id,
    p_entry.worker_details,
    p_next_worker_details
  );

  if p_next_worker_details is null or jsonb_typeof(p_next_worker_details) <> 'object' then
    return pg_catalog.jsonb_build_object(
      'cccd_changed', false,
      'worker_id', p_entry.worker_id,
      'old_cccd', null,
      'new_cccd', null
    );
  end if;

  v_cur_state := coalesce(p_entry.worker_details->'national_id'->>'state', 'omitted');
  v_next_state := coalesce(p_next_worker_details->'national_id'->>'state', 'omitted');
  v_cur_raw := case when v_cur_state = 'provided'
    then nullif(pg_catalog.btrim(p_entry.worker_details->'national_id'->>'value'), '') else null end;
  v_next_raw := case when v_next_state = 'provided'
    then nullif(pg_catalog.btrim(p_next_worker_details->'national_id'->>'value'), '') else null end;

  v_cur_cccd := public.worker_identity_normalize_cccd_12(v_cur_raw);
  v_next_cccd := public.worker_identity_normalize_cccd_12(v_next_raw);

  v_changed := (v_cur_state is distinct from v_next_state)
    or (coalesce(v_cur_cccd, v_cur_raw) is distinct from coalesce(v_next_cccd, v_next_raw));

  if p_entry.worker_id is not null then
    v_worker_id := public.worker_identity__internal_resolve_canonical_worker_id(p_entry.worker_id);
  end if;

  if not v_changed then
    return pg_catalog.jsonb_build_object(
      'cccd_changed', false,
      'worker_id', v_worker_id,
      'old_cccd', v_cur_cccd,
      'new_cccd', v_next_cccd
    );
  end if;

  if v_worker_id is not null then
    if public.worker_identity__internal_profile_cccd_locked(v_worker_id) then
      raise exception 'WORKER_CCCD_LOCKED_BY_ACCOUNT' using errcode = 'PT409';
    end if;

    if coalesce(p_require_full_worker_authority, true) then
      if public.worker_identity__internal_can_privileged_edit_profile(
        p_auth_subject, p_app_user_id, v_worker_id
      ) is null then
        raise exception 'WORKER_PROFILE_MULTI_EPISODE_EDIT_DENIED' using errcode = '42501';
      end if;
    end if;

    select wp.*
      into v_wp
      from public.worker_profiles wp
     where wp.worker_id = v_worker_id;

    if found
       and v_wp.identity_status in ('VERIFIED', 'PENDING_VERIFICATION')
       and v_next_cccd is null then
      raise exception 'WORKER_NATIONAL_ID_INVALID' using errcode = '22023';
    end if;
  end if;

  perform public.worker_identity__internal_lock_cccd_pair(v_cur_cccd, v_next_cccd);

  if v_next_cccd is not null then
    v_inspect := public.worker_identity__internal_inspect_cccd(
      v_next_cccd,
      p_exclude_entry_id => p_entry.entry_id,
      p_exclude_worker_id => v_worker_id
    );

    if v_inspect->>'status' = 'NEEDS_RECONCILIATION' then
      raise exception 'WORKER_IDENTITY_REVIEW_REQUIRED' using errcode = 'PT409';
    end if;

    if v_inspect->>'status' = 'EXISTING_PROFILE' then
      raise exception 'WORKER_IDENTITY_DUPLICATE_CCCD' using errcode = '23505';
    end if;
  end if;

  return pg_catalog.jsonb_build_object(
    'cccd_changed', true,
    'worker_id', v_worker_id,
    'old_cccd', v_cur_cccd,
    'new_cccd', v_next_cccd
  );
end;
$function$;

revoke all on function public.worker_identity__internal_assert_entry_cccd_mutation_allowed(
  uuid, uuid, public.direct_entries, jsonb, boolean
) from public, anon, authenticated, service_role;

create or replace function public.worker_identity__internal_sync_profile_from_entry_edit(
  p_entry_id uuid,
  p_worker_id uuid,
  p_employee_code text,
  p_prev_worker_details jsonb,
  p_next_worker_details jsonb,
  p_cccd_changed boolean,
  p_new_cccd text,
  p_actor_user_id uuid,
  p_source_flow text,
  p_reason_id uuid,
  p_reason_note text
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_wp public.worker_profiles%rowtype;
  v_before_wp jsonb;
  v_sib record;
  v_sib_before jsonb;
  v_sib_after jsonb;
  v_next_nid_json jsonb;
  v_linked_id uuid := null;
  v_before_guc_key text;
  v_had_before_guc boolean;
  v_next_nid text;
  v_next_nid_kind text;
  v_next_display_name text;
  v_next_display_name_norm text;
  v_next_dob date;
  v_next_gender text;
  v_next_phone text;
  v_next_address text;
  v_next_issued_at date;
  v_next_issued_place text;
  v_changed_fields text[] := '{}'::text[];
  v_f_state text;
  v_raw_text text;
  v_raw_name_norm text;
  v_parsed_date date;
begin
  if p_worker_id is not null then
    v_linked_id := public.worker_identity__internal_resolve_canonical_worker_id(p_worker_id);
  end if;

  if v_linked_id is not null then
    select wp.*
      into v_wp
      from public.worker_profiles wp
     where wp.worker_id = v_linked_id
     for update;

    if found and v_wp.merged_into_worker_id is null then
      v_next_nid := v_wp.national_id_normalized;
      v_next_nid_kind := v_wp.national_id_kind;
      v_next_display_name := v_wp.display_name;
      v_next_display_name_norm := v_wp.display_name_norm;
      v_next_dob := v_wp.date_of_birth;
      v_next_gender := v_wp.gender;
      v_next_phone := v_wp.phone;
      v_next_address := v_wp.address;
      v_next_issued_at := v_wp.national_id_issued_at;
      v_next_issued_place := v_wp.national_id_issued_place;

      if coalesce(p_cccd_changed, false) then
        if p_new_cccd is not null then
          if v_wp.national_id_normalized is distinct from p_new_cccd
             or v_wp.national_id_kind is distinct from 'CCCD_12' then
            v_next_nid := p_new_cccd;
            v_next_nid_kind := 'CCCD_12';
            v_changed_fields := pg_catalog.array_append(v_changed_fields, 'national_id_normalized');
            if v_wp.national_id_kind is distinct from 'CCCD_12' then
              v_changed_fields := pg_catalog.array_append(v_changed_fields, 'national_id_kind');
            end if;
          end if;
          v_next_nid_json := pg_catalog.jsonb_build_object('state', 'provided', 'value', p_new_cccd);
        else
          v_next_nid_json := coalesce(p_next_worker_details->'national_id', '{"state":"omitted"}'::jsonb);
          if v_wp.identity_status = 'LEGACY_UNVERIFIED'
             and (v_wp.national_id_normalized is not null or v_wp.national_id_kind is not null) then
            v_next_nid := null;
            v_next_nid_kind := null;
            v_changed_fields := pg_catalog.array_append(v_changed_fields, 'national_id_normalized');
            v_changed_fields := pg_catalog.array_append(v_changed_fields, 'national_id_kind');
          end if;
        end if;
      end if;

      if p_next_worker_details is not null and jsonb_typeof(p_next_worker_details) = 'object' then
        -- Only propagate personal fields that actually changed on the entry so unchanged
        -- omitted/historical episode fields never clobber newer canonical profile data.
        if p_prev_worker_details is null
           or (p_prev_worker_details->>'display_name') is distinct from (p_next_worker_details->>'display_name') then
          v_raw_text := pg_catalog.regexp_replace(
            pg_catalog.btrim(normalize(coalesce(p_next_worker_details->>'display_name', ''), NFC)),
            '\s+', ' ', 'g'
          );
          if pg_catalog.length(v_raw_text) between 1 and 256 and v_raw_text !~ '[[:cntrl:]]' then
            v_raw_name_norm := public.worker_identity_normalize_name(v_raw_text);
            if pg_catalog.length(pg_catalog.btrim(coalesce(v_raw_name_norm, ''))) between 1 and 256
               and v_raw_text is distinct from v_wp.display_name then
              v_next_display_name := v_raw_text;
              v_next_display_name_norm := v_raw_name_norm;
              v_changed_fields := pg_catalog.array_append(v_changed_fields, 'display_name');
            end if;
          end if;
        end if;

        if p_prev_worker_details is null
           or coalesce(p_prev_worker_details->'date_of_birth', '{"state":"omitted"}'::jsonb)
              is distinct from coalesce(p_next_worker_details->'date_of_birth', '{"state":"omitted"}'::jsonb) then
          v_f_state := coalesce(p_next_worker_details->'date_of_birth'->>'state', 'omitted');
          if v_f_state = 'provided' then
            v_parsed_date := public.worker_identity__internal_try_parse_iso_date(
              p_next_worker_details->'date_of_birth'->>'value'
            );
            if v_parsed_date is not null then
              v_next_dob := v_parsed_date;
            end if;
          elsif p_prev_worker_details is not null
                and v_f_state in ('intentionally_blank', 'unknown', 'omitted') then
            v_next_dob := null;
          end if;
          if v_next_dob is distinct from v_wp.date_of_birth then
            v_changed_fields := pg_catalog.array_append(v_changed_fields, 'date_of_birth');
          end if;
        end if;

        if p_prev_worker_details is null
           or coalesce(p_prev_worker_details->'gender', '{"state":"omitted"}'::jsonb)
              is distinct from coalesce(p_next_worker_details->'gender', '{"state":"omitted"}'::jsonb) then
          v_f_state := coalesce(p_next_worker_details->'gender'->>'state', 'omitted');
          if v_f_state = 'provided' then
            v_raw_text := nullif(pg_catalog.btrim(coalesce(p_next_worker_details->'gender'->>'value', '')), '');
            if v_raw_text in ('MALE', 'FEMALE', 'OTHER') then
              v_next_gender := v_raw_text;
            end if;
          elsif p_prev_worker_details is not null
                and v_f_state in ('intentionally_blank', 'unknown', 'omitted') then
            v_next_gender := null;
          end if;
          if v_next_gender is distinct from v_wp.gender then
            v_changed_fields := pg_catalog.array_append(v_changed_fields, 'gender');
          end if;
        end if;

        if p_prev_worker_details is null
           or coalesce(p_prev_worker_details->'phone', '{"state":"omitted"}'::jsonb)
              is distinct from coalesce(p_next_worker_details->'phone', '{"state":"omitted"}'::jsonb) then
          v_f_state := coalesce(p_next_worker_details->'phone'->>'state', 'omitted');
          if v_f_state = 'provided' then
            v_raw_text := nullif(pg_catalog.btrim(coalesce(p_next_worker_details->'phone'->>'value', '')), '');
            if v_raw_text is not null
               and pg_catalog.length(v_raw_text) <= 64
               and v_raw_text !~ '[[:cntrl:]]' then
              v_next_phone := v_raw_text;
            end if;
          elsif p_prev_worker_details is not null
                and v_f_state in ('intentionally_blank', 'unknown', 'omitted') then
            v_next_phone := null;
          end if;
          if v_next_phone is distinct from v_wp.phone then
            v_changed_fields := pg_catalog.array_append(v_changed_fields, 'phone');
          end if;
        end if;

        if p_prev_worker_details is null
           or coalesce(p_prev_worker_details->'address', '{"state":"omitted"}'::jsonb)
              is distinct from coalesce(p_next_worker_details->'address', '{"state":"omitted"}'::jsonb) then
          v_f_state := coalesce(p_next_worker_details->'address'->>'state', 'omitted');
          if v_f_state = 'provided' then
            v_raw_text := nullif(pg_catalog.btrim(coalesce(p_next_worker_details->'address'->>'value', '')), '');
            if v_raw_text is not null
               and pg_catalog.length(v_raw_text) <= 1024
               and v_raw_text !~ '[[:cntrl:]]' then
              v_next_address := v_raw_text;
            end if;
          elsif p_prev_worker_details is not null
                and v_f_state in ('intentionally_blank', 'unknown', 'omitted') then
            v_next_address := null;
          end if;
          if v_next_address is distinct from v_wp.address then
            v_changed_fields := pg_catalog.array_append(v_changed_fields, 'address');
          end if;
        end if;

        if p_prev_worker_details is null
           or coalesce(p_prev_worker_details->'national_id_issued_at', '{"state":"omitted"}'::jsonb)
              is distinct from coalesce(p_next_worker_details->'national_id_issued_at', '{"state":"omitted"}'::jsonb) then
          v_f_state := coalesce(p_next_worker_details->'national_id_issued_at'->>'state', 'omitted');
          if v_f_state = 'provided' then
            v_parsed_date := public.worker_identity__internal_try_parse_iso_date(
              p_next_worker_details->'national_id_issued_at'->>'value'
            );
            if v_parsed_date is not null then
              v_next_issued_at := v_parsed_date;
            end if;
          elsif p_prev_worker_details is not null
                and v_f_state in ('intentionally_blank', 'unknown', 'omitted') then
            v_next_issued_at := null;
          end if;
          if v_next_issued_at is distinct from v_wp.national_id_issued_at then
            v_changed_fields := pg_catalog.array_append(v_changed_fields, 'national_id_issued_at');
          end if;
        end if;

        if p_prev_worker_details is null
           or coalesce(p_prev_worker_details->'national_id_issued_place', '{"state":"omitted"}'::jsonb)
              is distinct from coalesce(p_next_worker_details->'national_id_issued_place', '{"state":"omitted"}'::jsonb) then
          v_f_state := coalesce(p_next_worker_details->'national_id_issued_place'->>'state', 'omitted');
          if v_f_state = 'provided' then
            v_raw_text := nullif(pg_catalog.btrim(coalesce(p_next_worker_details->'national_id_issued_place'->>'value', '')), '');
            if v_raw_text is not null
               and pg_catalog.length(v_raw_text) <= 256
               and v_raw_text !~ '[[:cntrl:]]' then
              v_next_issued_place := v_raw_text;
            end if;
          elsif p_prev_worker_details is not null
                and v_f_state in ('intentionally_blank', 'unknown', 'omitted') then
            v_next_issued_place := null;
          end if;
          if v_next_issued_place is distinct from v_wp.national_id_issued_place then
            v_changed_fields := pg_catalog.array_append(v_changed_fields, 'national_id_issued_place');
          end if;
        end if;
      end if;

      if pg_catalog.cardinality(v_changed_fields) > 0 then
        v_before_wp := pg_catalog.to_jsonb(v_wp);

        update public.worker_profiles
           set national_id_normalized = v_next_nid,
               national_id_kind = v_next_nid_kind,
               display_name = v_next_display_name,
               display_name_norm = v_next_display_name_norm,
               date_of_birth = v_next_dob,
               gender = v_next_gender,
               phone = v_next_phone,
               address = v_next_address,
               national_id_issued_at = v_next_issued_at,
               national_id_issued_place = v_next_issued_place,
               version = version + 1,
               updated_by_user_id = p_actor_user_id,
               updated_at = now()
         where worker_id = v_wp.worker_id
         returning * into v_wp;

        insert into public.worker_profile_revisions (
          worker_id, version, source_flow, actor_user_id, changed_fields,
          before_snapshot, after_snapshot, reason_id, reason_note
        ) values (
          v_wp.worker_id, v_wp.version, p_source_flow, p_actor_user_id, v_changed_fields,
          v_before_wp, pg_catalog.to_jsonb(v_wp), p_reason_id, p_reason_note
        );
      end if;

      if coalesce(p_cccd_changed, false) then
        for v_sib in
          select e.entry_id, e.version, e.worker_details
            from public.direct_entries e
           where e.worker_id = v_wp.worker_id
             and e.entry_id <> p_entry_id
             and e.deleted_at is null
             and e.voided_at is null
           order by e.entry_id asc
           for update
        loop
          if v_sib.worker_details->'national_id' is distinct from v_next_nid_json then
            v_sib_before := public.direct_entry_entry_snapshot(v_sib.entry_id);

            update public.direct_entries
               set worker_details = pg_catalog.jsonb_set(worker_details, '{national_id}', v_next_nid_json, true),
                   version = version + 1
             where entry_id = v_sib.entry_id;

            v_sib_after := public.direct_entry_entry_snapshot(v_sib.entry_id);
            perform public.direct_entry_write_revision(
              v_sib.entry_id,
              p_actor_user_id,
              p_reason_id,
              v_sib_before,
              v_sib_after,
              v_sib.version + 1
            );

            if p_new_cccd is not null then
              update public.direct_entry_cccd_reconciliations
                 set entered_national_id = p_new_cccd,
                     updated_at = pg_catalog.clock_timestamp()
               where entry_id = v_sib.entry_id;
            end if;
          end if;
        end loop;
      end if;

      perform public.worker_identity__internal_register_entry_alias(
        v_wp.worker_id, p_entry_id, p_employee_code
      );
      return v_wp.worker_id;
    end if;
  elsif coalesce(p_cccd_changed, false)
        and p_new_cccd is not null
        and length(pg_catalog.btrim(coalesce(p_next_worker_details->>'display_name', ''))) between 1 and 256 then
    v_linked_id := public.worker_identity__internal_link_entry(
      p_entry_id,
      p_employee_code,
      p_next_worker_details,
      p_actor_user_id,
      p_source_flow,
      true
    );

    if v_linked_id is not null then
      v_before_guc_key := 'bi.worker_edit_history_before_' || pg_catalog.replace(p_entry_id::text, '-', '');
      v_had_before_guc := nullif(pg_catalog.current_setting(v_before_guc_key, true), '') is not null;

      perform pg_catalog.set_config('app.worker_identity_linking', 'true', true);
      update public.direct_entries
         set worker_id = v_linked_id
       where entry_id = p_entry_id
         and worker_id is null;
      perform pg_catalog.set_config('app.worker_identity_linking', '', true);

      if not v_had_before_guc then
        perform pg_catalog.set_config(v_before_guc_key, '', true);
      end if;
    end if;
  end if;

  return v_linked_id;
end;
$function$;

revoke all on function public.worker_identity__internal_sync_profile_from_entry_edit(
  uuid, uuid, text, jsonb, jsonb, boolean, text, uuid, text, uuid, text
) from public, anon, authenticated, service_role;

create or replace function public.worker_identity__internal_prelock_change_request_draft(
  p_items jsonb
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_cccds text[];
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    return;
  end if;

  with item_rows as (
    select (elem->>'entry_id')::uuid as entry_id,
           elem->>'target_kind' as target_kind,
           elem->'proposal' as proposal
      from pg_catalog.jsonb_array_elements(p_items) as elem
     where jsonb_typeof(elem) = 'object'
       and coalesce(elem->>'entry_id', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  ),
  entry_rows as (
    select distinct ir.entry_id,
           e.worker_details,
           public.worker_identity__internal_resolve_canonical_worker_id(e.worker_id) as canonical_worker_id
      from item_rows ir
      join public.direct_entries e
        on e.entry_id = ir.entry_id
     where e.deleted_at is null
  ),
  all_cccds as (
    select ir.proposal->'worker_details'->'national_id'->>'value' as raw_cccd
      from item_rows ir
     where ir.target_kind = 'ENTRY_FIELD'
       and jsonb_typeof(ir.proposal) = 'object'
       and jsonb_typeof(ir.proposal->'worker_details') = 'object'
       and jsonb_typeof(ir.proposal->'worker_details'->'national_id') = 'object'
       and ir.proposal->'worker_details'->'national_id'->>'state' = 'provided'
       and jsonb_typeof(ir.proposal->'worker_details'->'national_id'->'value') = 'string'
    union all
    select er.worker_details->'national_id'->>'value' as raw_cccd
      from entry_rows er
     where er.worker_details->'national_id'->>'state' = 'provided'
    union all
    select wp.national_id_normalized as raw_cccd
      from entry_rows er
      join public.worker_profiles wp
        on wp.worker_id = er.canonical_worker_id
     where wp.national_id_kind = 'CCCD_12'
       and wp.national_id_normalized is not null
  )
  select pg_catalog.array_agg(raw_cccd)
    into v_cccds
    from all_cccds
   where raw_cccd is not null;

  -- Tier 2a: sorted CCCD advisory locks
  perform public.worker_identity__internal_lock_cccds(v_cccds);

  -- Tier 4c: sorted direct_entries row locks
  perform 1
    from public.direct_entries e
   where e.entry_id in (
     select distinct (elem->>'entry_id')::uuid
       from pg_catalog.jsonb_array_elements(p_items) as elem
      where jsonb_typeof(elem) = 'object'
        and coalesce(elem->>'entry_id', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
   )
     and e.deleted_at is null
   order by e.entry_id asc
   for update;
end;
$function$;

revoke all on function public.worker_identity__internal_prelock_change_request_draft(jsonb)
  from public, anon, authenticated, service_role;

create or replace function public.worker_identity__internal_prelock_change_request_decision(
  p_request_id uuid
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_cccds text[];
  v_norm_cccds text[];
  v_null_wp_id uuid;
begin
  if p_request_id is null then
    return;
  end if;

  with item_entries as (
    select i.entry_id,
           i.target_kind,
           i.proposal,
           e.worker_details,
           public.worker_identity__internal_resolve_canonical_worker_id(e.worker_id) as canonical_worker_id
      from public.direct_entry_change_request_items i
      join public.direct_entries e
        on e.entry_id = i.entry_id
     where i.request_id = p_request_id
  ),
  all_cccds as (
    select ie.proposal->'worker_details'->'national_id'->>'value' as raw_cccd
      from item_entries ie
     where ie.target_kind = 'ENTRY_FIELD'
       and jsonb_typeof(ie.proposal) = 'object'
       and jsonb_typeof(ie.proposal->'worker_details') = 'object'
       and jsonb_typeof(ie.proposal->'worker_details'->'national_id') = 'object'
       and ie.proposal->'worker_details'->'national_id'->>'state' = 'provided'
       and jsonb_typeof(ie.proposal->'worker_details'->'national_id'->'value') = 'string'
    union all
    select ie.worker_details->'national_id'->>'value' as raw_cccd
      from item_entries ie
     where ie.worker_details->'national_id'->>'state' = 'provided'
    union all
    select wp.national_id_normalized as raw_cccd
      from item_entries ie
      join public.worker_profiles wp
        on wp.worker_id = ie.canonical_worker_id
     where wp.national_id_kind = 'CCCD_12'
       and wp.national_id_normalized is not null
  )
  select pg_catalog.array_agg(raw_cccd)
    into v_cccds
    from all_cccds
   where raw_cccd is not null;

  -- Tier 2a: sorted CCCD advisory locks
  perform public.worker_identity__internal_lock_cccds(v_cccds);

  select coalesce(pg_catalog.array_agg(distinct norm.c), '{}'::text[])
    into v_norm_cccds
    from pg_catalog.unnest(coalesce(v_cccds, '{}'::text[])) as raw_c
    cross join lateral (
      select public.worker_identity_normalize_cccd_12(raw_c) as c
    ) norm
   where norm.c is not null;

  -- Tier 2b: profile advisory locks for any null-CCCD canonical profiles
  for v_null_wp_id in
    select distinct wp.worker_id
      from public.direct_entry_change_request_items i
      join public.direct_entries e
        on e.entry_id = i.entry_id
      join public.worker_profiles wp
        on wp.worker_id = public.worker_identity__internal_resolve_canonical_worker_id(e.worker_id)
     where i.request_id = p_request_id
       and (wp.national_id_kind is distinct from 'CCCD_12' or wp.national_id_normalized is null)
     order by wp.worker_id asc
  loop
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('worker_identity_profile:' || v_null_wp_id::text, 0)
    );
  end loop;

  -- Tier 3b: lock canonical worker_profiles touched by ENTRY_FIELD worker_details proposals (ORDER BY worker_id ASC)
  perform 1
    from public.worker_profiles wp
   where wp.worker_id in (
     select public.worker_identity__internal_resolve_canonical_worker_id(e.worker_id)
       from public.direct_entry_change_request_items i
       join public.direct_entries e
         on e.entry_id = i.entry_id
      where i.request_id = p_request_id
        and i.target_kind = 'ENTRY_FIELD'
        and jsonb_typeof(i.proposal) = 'object'
        and (i.proposal ? 'worker_details')
        and e.worker_id is not null
     union
     select wp2.worker_id
       from public.worker_profiles wp2
      where wp2.national_id_kind = 'CCCD_12'
        and wp2.merged_into_worker_id is null
        and wp2.national_id_normalized = any(v_norm_cccds)
        and exists (
          select 1
            from public.direct_entry_change_request_items i
           where i.request_id = p_request_id
             and i.target_kind = 'ENTRY_FIELD'
             and jsonb_typeof(i.proposal) = 'object'
             and (i.proposal ? 'worker_details')
        )
   )
   order by wp.worker_id asc
   for update;
end;
$function$;

revoke all on function public.worker_identity__internal_prelock_change_request_decision(uuid)
  from public, anon, authenticated, service_role;

create or replace function public.worker_identity__internal_prelock_change_request_entries(
  p_request_id uuid
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if p_request_id is null then
    return;
  end if;

  -- Tier 4c: lock all target entries + active sibling entries of workers whose worker_details may change (ORDER BY entry_id ASC)
  perform 1
    from public.direct_entries e
   where e.entry_id in (
     select i.entry_id
       from public.direct_entry_change_request_items i
      where i.request_id = p_request_id
     union
     select sib.entry_id
       from public.direct_entry_change_request_items i
       join public.direct_entries te
         on te.entry_id = i.entry_id
       join public.direct_entries sib
         on sib.worker_id = public.worker_identity__internal_resolve_canonical_worker_id(te.worker_id)
      where i.request_id = p_request_id
        and i.target_kind = 'ENTRY_FIELD'
        and jsonb_typeof(i.proposal) = 'object'
        and (i.proposal ? 'worker_details')
        and te.worker_id is not null
        and sib.deleted_at is null
        and sib.voided_at is null
   )
   order by e.entry_id asc
   for update;
end;
$function$;

revoke all on function public.worker_identity__internal_prelock_change_request_entries(uuid)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- A.7 Tightly scoped worker_id-linking exemption in direct_entry_entry_version_guard
-- ---------------------------------------------------------------------------
create or replace function public.direct_entry_entry_version_guard()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $function$
declare
  v_is_vendor_backfill boolean := false;
  v_is_worker_identity_link boolean := false;
begin
  v_is_vendor_backfill :=
    old.provider_type = 'vendor'
    and old.vendor_id is null
    and new.vendor_id is not null
    and new.vendor_id <> '__system_vendor__'
    and new.version = old.version
    and new.entry_id is not distinct from old.entry_id
    and new.submission_id is not distinct from old.submission_id
    and new.candidate_id is not distinct from old.candidate_id
    and new.created_by_user_id is not distinct from old.created_by_user_id
    and new.project_id is not distinct from old.project_id
    and new.first_work_date is not distinct from old.first_work_date
    and new.employee_code is not distinct from old.employee_code
    and new.worker_details is not distinct from old.worker_details
    and new.recruiter_id is not distinct from old.recruiter_id
    and new.team_id is not distinct from old.team_id
    and new.provider_type is not distinct from old.provider_type
    and new.labor_type is not distinct from old.labor_type
    and new.created_at is not distinct from old.created_at
    and new.deleted_at is not distinct from old.deleted_at
    and new.general_note is not distinct from old.general_note
    and new.voided_at is not distinct from old.voided_at
    and new.voided_by_user_id is not distinct from old.voided_by_user_id
    and new.void_reason_id is not distinct from old.void_reason_id
    and new.collaborator_id is not distinct from old.collaborator_id
    and new.worker_id is not distinct from old.worker_id;

  if v_is_vendor_backfill then
    new.updated_at := old.updated_at;
    return new;
  end if;

  v_is_worker_identity_link :=
    coalesce(pg_catalog.current_setting('app.worker_identity_linking', true), '') = 'true'
    and old.worker_id is null
    and new.worker_id is not null
    and new.version = old.version
    and new.entry_id is not distinct from old.entry_id
    and new.submission_id is not distinct from old.submission_id
    and new.candidate_id is not distinct from old.candidate_id
    and new.created_by_user_id is not distinct from old.created_by_user_id
    and new.project_id is not distinct from old.project_id
    and new.first_work_date is not distinct from old.first_work_date
    and new.employee_code is not distinct from old.employee_code
    and new.worker_details is not distinct from old.worker_details
    and new.recruiter_id is not distinct from old.recruiter_id
    and new.team_id is not distinct from old.team_id
    and new.provider_type is not distinct from old.provider_type
    and new.vendor_id is not distinct from old.vendor_id
    and new.collaborator_id is not distinct from old.collaborator_id
    and new.labor_type is not distinct from old.labor_type
    and new.created_at is not distinct from old.created_at
    and new.deleted_at is not distinct from old.deleted_at
    and new.general_note is not distinct from old.general_note
    and new.voided_at is not distinct from old.voided_at
    and new.voided_by_user_id is not distinct from old.voided_by_user_id
    and new.void_reason_id is not distinct from old.void_reason_id;

  if v_is_worker_identity_link then
    new.updated_at := old.updated_at;
    return new;
  end if;

  if new.entry_id <> old.entry_id
     or new.submission_id <> old.submission_id
     or new.candidate_id <> old.candidate_id
     or new.created_by_user_id <> old.created_by_user_id
     or new.version <> old.version + 1 then
    raise exception 'invalid entry mutation or stale version' using errcode = '40001';
  end if;
  new.updated_at := now();
  return new;
end;
$function$;

revoke all on function public.direct_entry_entry_version_guard()
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- B. Part 2.1 HTTP-Callable SQL RPCs (service_role EXECUTE ONLY)
-- ---------------------------------------------------------------------------

-- B.1 worker_identity_lookup_by_cccd
create or replace function public.worker_identity_lookup_by_cccd(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_national_id text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_cccd_12 text;
  v_can_intake boolean := false;
  v_can_view boolean := false;
  v_cccd_ref text;
  v_masked text;
  v_inspect jsonb;
  v_status text;
begin
  if not public.worker_identity__internal_can_view_any(p_auth_subject, p_app_user_id) then
    raise exception 'WORKER_IDENTITY_ACCESS_DENIED' using errcode = '42501';
  end if;

  v_cccd_12 := public.worker_identity_normalize_cccd_12(p_national_id);
  if v_cccd_12 is null then
    raise exception 'WORKER_NATIONAL_ID_INVALID' using errcode = '22023';
  end if;

  v_can_intake := public.worker_identity__internal_can_intake(p_auth_subject, p_app_user_id);
  v_cccd_ref := public.worker_identity__internal_cccd_ref(v_cccd_12);
  v_masked := public.worker_identity__internal_mask_cccd(v_cccd_12);
  v_inspect := public.worker_identity__internal_inspect_cccd(v_cccd_12);
  v_status := v_inspect->>'status';

  if v_status = 'EXISTING_PROFILE' then
    if not v_can_intake then
      v_can_view := public.worker_identity__internal_can_view_profile(
        p_auth_subject,
        p_app_user_id,
        (v_inspect->>'worker_id')::uuid
      );
      if not v_can_view then
        raise exception 'WORKER_PROFILE_ACCESS_DENIED' using errcode = '42501';
      end if;
    end if;

    return pg_catalog.jsonb_build_object(
      'status', 'EXISTING_PROFILE',
      'cccd_ref', v_cccd_ref,
      'national_id', case when v_can_intake then v_cccd_12 else null end,
      'national_id_masked', v_masked,
      'profile', public.worker_identity__internal_build_profile_summary(
        p_auth_subject,
        p_app_user_id,
        (v_inspect->>'worker_id')::uuid,
        true
      ),
      'reconciliation', null
    );
  end if;

  if v_status = 'NEEDS_RECONCILIATION' then
    return pg_catalog.jsonb_build_object(
      'status', 'NEEDS_RECONCILIATION',
      'cccd_ref', v_cccd_ref,
      'national_id', case when v_can_intake then v_cccd_12 else null end,
      'national_id_masked', v_masked,
      'profile', null,
      'reconciliation', pg_catalog.jsonb_build_object(
        'reason', v_inspect->>'reason',
        'hold_id', v_inspect->'hold_id',
        'hold_reason', v_inspect->'hold_reason',
        'unmapped_entry_count', (v_inspect->>'unmapped_entry_count')::integer
      )
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'status', 'NOT_FOUND',
    'cccd_ref', v_cccd_ref,
    'national_id', case when v_can_intake then v_cccd_12 else null end,
    'national_id_masked', v_masked,
    'profile', null,
    'reconciliation', null
  );
end;
$function$;

revoke all on function public.worker_identity_lookup_by_cccd(uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_lookup_by_cccd(uuid, uuid, text)
  to service_role;

-- B.2 worker_identity_search_profiles
create or replace function public.worker_identity_search_profiles(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_query text default null,
  p_national_id text default null,
  p_code text default null,
  p_page_size integer default 20,
  p_offset integer default 0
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
  v_query text := nullif(pg_catalog.btrim(coalesce(p_query, '')), '');
  v_raw_nid text := nullif(pg_catalog.btrim(coalesce(p_national_id, '')), '');
  v_raw_code text := nullif(pg_catalog.btrim(coalesce(p_code, '')), '');
  v_can_intake boolean := false;
  v_filter_cccd text := null;
  v_filter_code_mode boolean := false;
  v_code_resolved jsonb := null;
  v_filter_code_worker_id uuid := null;
  v_matched_entry_id uuid := null;
  v_filter_name_norm text := null;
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

  if v_raw_nid is not null then
    v_filter_cccd := public.worker_identity_normalize_cccd_12(v_raw_nid);
    if v_filter_cccd is null then
      raise exception 'WORKER_NATIONAL_ID_INVALID' using errcode = '22023';
    end if;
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
      v_matched_via := 'CCCD';
    else
      v_filter_name_norm := public.worker_identity_normalize_name(v_query);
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
       and (v_filter_cccd is null or (wp.national_id_kind = 'CCCD_12' and wp.national_id_normalized = v_filter_cccd))
       and (v_filter_code_worker_id is null or wp.worker_id = v_filter_code_worker_id)
       and (v_filter_name_norm is null or pg_catalog.strpos(wp.display_name_norm, v_filter_name_norm) > 0)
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
                        'phone', p.phone,
                        'address', p.address,
                        'national_id_kind', p.national_id_kind,
                        'national_id_masked', public.worker_identity__internal_mask_cccd(p.national_id_normalized),
                        'national_id', case when v_can_intake then p.national_id_normalized else null end,
                        'cccd_ref', case when p.national_id_kind = 'CCCD_12' then public.worker_identity__internal_cccd_ref(p.national_id_normalized) else null end,
                        'version', p.version,
                        'cccd_locked', public.worker_identity__internal_profile_cccd_locked(p.worker_id),
                        'episode_count', (
                          select count(*)::integer
                            from public.direct_entries e
                           where e.worker_id = p.worker_id
                             and e.deleted_at is null
                             and e.voided_at is null
                        ),
                        'matched_via', v_matched_via,
                        'matched_entry_id', case when v_matched_via = 'CODE' then v_matched_entry_id else null end,
                        'created_at', p.created_at,
                        'updated_at', p.updated_at
                      )
                      order by p.updated_at desc, p.worker_id desc
                    )
               from paged p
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

revoke all on function public.worker_identity_search_profiles(uuid, uuid, text, text, text, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_search_profiles(uuid, uuid, text, text, text, integer, integer)
  to service_role;

-- B.3 worker_identity_get_profile
create or replace function public.worker_identity_get_profile(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_worker_id uuid,
  p_include_revisions boolean default false
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_canonical_id uuid;
  v_summary jsonb;
  v_can_intake boolean := false;
  v_revisions jsonb := null;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  if p_worker_id is null then
    raise exception 'WORKER_PROFILE_ID_REQUIRED' using errcode = '22023';
  end if;

  v_canonical_id := public.worker_identity__internal_resolve_canonical_worker_id(p_worker_id);
  if v_canonical_id is null then
    raise exception 'WORKER_PROFILE_NOT_FOUND' using errcode = 'P0002';
  end if;

  if not public.worker_identity__internal_can_view_profile(p_auth_subject, p_app_user_id, v_canonical_id) then
    raise exception 'WORKER_PROFILE_ACCESS_DENIED' using errcode = '42501';
  end if;

  v_can_intake := public.worker_identity__internal_can_intake(p_auth_subject, p_app_user_id);
  v_summary := public.worker_identity__internal_build_profile_summary(
    p_auth_subject,
    p_app_user_id,
    v_canonical_id,
    false
  );

  if coalesce(p_include_revisions, false) then
    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'revision_id', r.revision_id,
                 'version', r.version,
                 'source_flow', r.source_flow,
                 'actor_user_id', r.actor_user_id,
                 'actor_display_name', u.display_name,
                 'changed_fields', pg_catalog.to_jsonb(r.changed_fields),
                 'before_snapshot', case
                   when r.before_snapshot is null then null
                   when v_can_intake then r.before_snapshot
                   else pg_catalog.jsonb_set(
                     r.before_snapshot,
                     '{national_id_normalized}',
                     pg_catalog.to_jsonb(public.worker_identity__internal_mask_cccd(r.before_snapshot->>'national_id_normalized')),
                     false
                   )
                 end,
                 'after_snapshot', case
                   when v_can_intake then r.after_snapshot
                   else pg_catalog.jsonb_set(
                     r.after_snapshot,
                     '{national_id_normalized}',
                     pg_catalog.to_jsonb(public.worker_identity__internal_mask_cccd(r.after_snapshot->>'national_id_normalized')),
                     false
                   )
                 end,
                 'reason_id', r.reason_id,
                 'reason_note', r.reason_note,
                 'created_at', r.created_at
               )
               order by r.version desc
             ),
             '[]'::jsonb
           )
      into v_revisions
      from (
        select rev.*
          from public.worker_profile_revisions rev
         where rev.worker_id = v_canonical_id
         order by rev.version desc
         limit 100
      ) r
      left join public.direct_entry_app_users u
        on u.app_user_id = r.actor_user_id;
  end if;

  return (v_summary - 'active_episodes') || pg_catalog.jsonb_build_object(
    'requested_worker_id', p_worker_id,
    'merged_from_worker_id', case when v_canonical_id <> p_worker_id then p_worker_id else null end,
    'episodes', v_summary->'active_episodes',
    'revisions', v_revisions
  );
end;
$function$;

revoke all on function public.worker_identity_get_profile(uuid, uuid, uuid, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_get_profile(uuid, uuid, uuid, boolean)
  to service_role;

-- B.4 worker_identity_create_profile
create or replace function public.worker_identity_create_profile(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_payload jsonb,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_key text := nullif(pg_catalog.btrim(coalesce(p_idempotency_key, '')), '');
  v_cccd_12 text;
  v_display_name text;
  v_dob date := null;
  v_gender text := null;
  v_phone text := null;
  v_address text := null;
  v_issued_at date := null;
  v_issued_place text := null;
  v_canonical_payload jsonb;
  v_prior jsonb;
  v_inspect jsonb;
  v_created jsonb;
  v_worker_id uuid;
  v_result jsonb;
begin
  if not public.worker_identity__internal_can_intake(p_auth_subject, p_app_user_id) then
    raise exception 'WORKER_IDENTITY_INTAKE_DENIED' using errcode = '42501';
  end if;

  if v_key is null or pg_catalog.length(v_key) > 128 then
    raise exception 'IDEMPOTENCY_KEY_INVALID' using errcode = '22023';
  end if;

  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'WORKER_PROFILE_PAYLOAD_INVALID' using errcode = '22023';
  end if;

  if public.direct_entry_contains_authority(p_payload) then
    raise exception 'CLIENT_AUTHORITY_FIELD_FORBIDDEN' using errcode = '22023';
  end if;

  if p_payload ?| array['worker_code', 'identity_status', 'merged_into_worker_id', 'profile_candidate_id', 'version', 'worker_id'] then
    raise exception 'WORKER_PROFILE_FIELD_FORBIDDEN' using errcode = '22023';
  end if;

  if (p_payload - array[
    'national_id', 'display_name', 'date_of_birth', 'gender',
    'phone', 'address', 'national_id_issued_at', 'national_id_issued_place'
  ]) <> '{}'::jsonb then
    raise exception 'WORKER_PROFILE_PAYLOAD_INVALID' using errcode = '22023';
  end if;

  if not (p_payload ? 'national_id') or jsonb_typeof(p_payload->'national_id') <> 'string' then
    raise exception 'WORKER_NATIONAL_ID_INVALID' using errcode = '22023';
  end if;
  v_cccd_12 := public.worker_identity_normalize_cccd_12(p_payload->>'national_id');
  if v_cccd_12 is null then
    raise exception 'WORKER_NATIONAL_ID_INVALID' using errcode = '22023';
  end if;

  if not (p_payload ? 'display_name') or jsonb_typeof(p_payload->'display_name') <> 'string' then
    raise exception 'WORKER_DISPLAY_NAME_INVALID' using errcode = '22023';
  end if;
  v_display_name := pg_catalog.regexp_replace(
    pg_catalog.btrim(normalize(p_payload->>'display_name', NFC)),
    '\s+', ' ', 'g'
  );
  if pg_catalog.length(v_display_name) not between 1 and 256 or v_display_name ~ '[[:cntrl:]]' then
    raise exception 'WORKER_DISPLAY_NAME_INVALID' using errcode = '22023';
  end if;

  if p_payload ? 'date_of_birth' and jsonb_typeof(p_payload->'date_of_birth') <> 'null' then
    if jsonb_typeof(p_payload->'date_of_birth') <> 'string' then
      raise exception 'WORKER_DATE_OF_BIRTH_INVALID' using errcode = '22023';
    end if;
    v_dob := public.worker_identity__internal_parse_iso_date(p_payload->>'date_of_birth', 'WORKER_DATE_OF_BIRTH_INVALID');
  end if;

  if p_payload ? 'gender' and jsonb_typeof(p_payload->'gender') <> 'null' then
    if jsonb_typeof(p_payload->'gender') <> 'string' then
      raise exception 'WORKER_GENDER_INVALID' using errcode = '22023';
    end if;
    v_gender := nullif(pg_catalog.btrim(p_payload->>'gender'), '');
    if v_gender is not null and v_gender not in ('MALE', 'FEMALE', 'OTHER') then
      raise exception 'WORKER_GENDER_INVALID' using errcode = '22023';
    end if;
  end if;

  if p_payload ? 'phone' and jsonb_typeof(p_payload->'phone') <> 'null' then
    if jsonb_typeof(p_payload->'phone') <> 'string' then
      raise exception 'WORKER_PHONE_INVALID' using errcode = '22023';
    end if;
    v_phone := nullif(pg_catalog.btrim(p_payload->>'phone'), '');
    if v_phone is not null and (pg_catalog.length(v_phone) > 64 or v_phone ~ '[[:cntrl:]]') then
      raise exception 'WORKER_PHONE_INVALID' using errcode = '22023';
    end if;
  end if;

  if p_payload ? 'address' and jsonb_typeof(p_payload->'address') <> 'null' then
    if jsonb_typeof(p_payload->'address') <> 'string' then
      raise exception 'WORKER_ADDRESS_INVALID' using errcode = '22023';
    end if;
    v_address := nullif(pg_catalog.btrim(p_payload->>'address'), '');
    if v_address is not null and (pg_catalog.length(v_address) > 1024 or v_address ~ '[[:cntrl:]]') then
      raise exception 'WORKER_ADDRESS_INVALID' using errcode = '22023';
    end if;
  end if;

  if p_payload ? 'national_id_issued_at' and jsonb_typeof(p_payload->'national_id_issued_at') <> 'null' then
    if jsonb_typeof(p_payload->'national_id_issued_at') <> 'string' then
      raise exception 'WORKER_ISSUED_AT_INVALID' using errcode = '22023';
    end if;
    v_issued_at := public.worker_identity__internal_parse_iso_date(p_payload->>'national_id_issued_at', 'WORKER_ISSUED_AT_INVALID');
  end if;

  if p_payload ? 'national_id_issued_place' and jsonb_typeof(p_payload->'national_id_issued_place') <> 'null' then
    if jsonb_typeof(p_payload->'national_id_issued_place') <> 'string' then
      raise exception 'WORKER_ISSUED_PLACE_INVALID' using errcode = '22023';
    end if;
    v_issued_place := nullif(pg_catalog.btrim(p_payload->>'national_id_issued_place'), '');
    if v_issued_place is not null and (pg_catalog.length(v_issued_place) > 256 or v_issued_place ~ '[[:cntrl:]]') then
      raise exception 'WORKER_ISSUED_PLACE_INVALID' using errcode = '22023';
    end if;
  end if;

  v_canonical_payload := pg_catalog.jsonb_build_object(
    'national_id', v_cccd_12,
    'display_name', v_display_name,
    'date_of_birth', case when v_dob is null then null else pg_catalog.to_char(v_dob, 'YYYY-MM-DD') end,
    'gender', v_gender,
    'phone', v_phone,
    'address', v_address,
    'national_id_issued_at', case when v_issued_at is null then null else pg_catalog.to_char(v_issued_at, 'YYYY-MM-DD') end,
    'national_id_issued_place', v_issued_place
  );

  v_prior := public.direct_entry_idempotency_begin(
    p_app_user_id,
    'worker_identity_create',
    v_key,
    public.direct_entry_payload_hash(v_canonical_payload)
  );
  if v_prior is not null then
    return v_prior || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  perform pg_catalog.pg_advisory_xact_lock(public.worker_identity_cccd_lock_key(v_cccd_12));

  v_inspect := public.worker_identity__internal_inspect_cccd(v_cccd_12);
  if v_inspect->>'status' = 'NEEDS_RECONCILIATION' then
    raise exception 'WORKER_IDENTITY_REVIEW_REQUIRED' using errcode = 'PT409';
  end if;

  if v_inspect->>'status' = 'EXISTING_PROFILE' then
    v_worker_id := (v_inspect->>'worker_id')::uuid;
    v_result := pg_catalog.jsonb_build_object(
      'outcome', 'EXISTING_PROFILE',
      'created', false,
      'replayed', false,
      'profile', public.worker_identity__internal_build_profile_summary(
        p_auth_subject, p_app_user_id, v_worker_id, true
      )
    );
    perform public.direct_entry_idempotency_finish(
      p_app_user_id, 'worker_identity_create', v_key, v_result
    );
    return v_result;
  end if;

  v_created := public.worker_identity_create_profile_guarded(
    'PENDING_VERIFICATION',
    v_display_name,
    v_cccd_12,
    'CCCD_12',
    v_dob,
    v_gender,
    v_phone,
    v_address,
    v_issued_at,
    v_issued_place,
    null,
    p_app_user_id,
    'INTAKE_CREATE',
    null,
    null
  );
  v_worker_id := (v_created->>'worker_id')::uuid;

  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref,
    scope_kind, outcome, reason_id, changed_fields
  ) values (
    p_auth_subject, p_app_user_id, 'worker_identity_create', 'entry_create',
    v_worker_id::text, 'own', 'APPLIED', null, array['worker_profile_created']
  );

  v_result := pg_catalog.jsonb_build_object(
    'outcome', 'CREATED',
    'created', true,
    'replayed', false,
    'profile', public.worker_identity__internal_build_profile_summary(
      p_auth_subject, p_app_user_id, v_worker_id, true
    )
  );
  perform public.direct_entry_idempotency_finish(
    p_app_user_id, 'worker_identity_create', v_key, v_result
  );
  return v_result;
end;
$function$;

revoke all on function public.worker_identity_create_profile(uuid, uuid, jsonb, text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_create_profile(uuid, uuid, jsonb, text)
  to service_role;

-- B.5 worker_identity_update_profile_intake
create or replace function public.worker_identity_update_profile_intake(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_worker_id uuid,
  p_expected_version integer,
  p_patch jsonb,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_key text := nullif(pg_catalog.btrim(coalesce(p_idempotency_key, '')), '');
  v_worker_id uuid;
  v_wp public.worker_profiles%rowtype;
  v_peek_nid_kind text;
  v_peek_nid_norm text;
  v_peek_merged uuid;
  v_peek_cccd text;
  v_req_nid_norm text := null;
  v_before jsonb;
  v_prior jsonb;
  v_result jsonb;
  v_patch_nid_raw text;
  v_patch_nid_norm text;
  v_next_display_name text;
  v_next_display_name_norm text;
  v_next_dob date;
  v_next_gender text;
  v_next_phone text;
  v_next_address text;
  v_next_issued_at date;
  v_next_issued_place text;
  v_next_nid text;
  v_next_nid_kind text;
  v_inspect jsonb;
  v_changed_fields text[] := '{}'::text[];
begin
  if not public.worker_identity__internal_can_intake(p_auth_subject, p_app_user_id) then
    raise exception 'WORKER_IDENTITY_INTAKE_DENIED' using errcode = '42501';
  end if;

  if p_worker_id is null then
    raise exception 'WORKER_PROFILE_ID_REQUIRED' using errcode = '22023';
  end if;
  if p_expected_version is null or p_expected_version < 1 then
    raise exception 'VERSION_REQUIRED' using errcode = '22023';
  end if;
  if v_key is null or pg_catalog.length(v_key) > 128 then
    raise exception 'IDEMPOTENCY_KEY_INVALID' using errcode = '22023';
  end if;
  if p_patch is null or jsonb_typeof(p_patch) <> 'object' or p_patch = '{}'::jsonb then
    raise exception 'WORKER_PROFILE_PAYLOAD_INVALID' using errcode = '22023';
  end if;
  if public.direct_entry_contains_authority(p_patch) then
    raise exception 'CLIENT_AUTHORITY_FIELD_FORBIDDEN' using errcode = '22023';
  end if;
  if p_patch ?| array['worker_code', 'identity_status', 'merged_into_worker_id', 'profile_candidate_id', 'version', 'worker_id'] then
    raise exception 'WORKER_PROFILE_FIELD_FORBIDDEN' using errcode = '22023';
  end if;
  if (p_patch - array[
    'national_id', 'display_name', 'date_of_birth', 'gender',
    'phone', 'address', 'national_id_issued_at', 'national_id_issued_place'
  ]) <> '{}'::jsonb then
    raise exception 'WORKER_PROFILE_PAYLOAD_INVALID' using errcode = '22023';
  end if;

  v_worker_id := public.worker_identity__internal_resolve_canonical_worker_id(p_worker_id);
  if v_worker_id is null then
    raise exception 'WORKER_PROFILE_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_prior := public.direct_entry_idempotency_begin(
    p_app_user_id,
    'worker_identity_intake_update',
    v_key,
    public.direct_entry_payload_hash(pg_catalog.jsonb_build_object(
      'worker_id', v_worker_id,
      'expected_version', p_expected_version,
      'patch', p_patch
    ))
  );
  if v_prior is not null then
    return v_prior || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  if p_patch ? 'national_id' and jsonb_typeof(p_patch->'national_id') = 'string' then
    v_req_nid_norm := public.worker_identity_normalize_cccd_12(p_patch->>'national_id');
  end if;

  -- Unlocked peek + Tier 2a/2b advisory lock BEFORE Tier 3b row lock
  select wp.national_id_kind, wp.national_id_normalized, wp.merged_into_worker_id
    into v_peek_nid_kind, v_peek_nid_norm, v_peek_merged
    from public.worker_profiles wp
   where wp.worker_id = v_worker_id;

  if not found or v_peek_merged is not null then
    raise exception 'WORKER_PROFILE_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_peek_cccd := case when v_peek_nid_kind = 'CCCD_12' then v_peek_nid_norm else null end;
  perform public.worker_identity__internal_lock_cccds(array[v_peek_cccd, v_req_nid_norm]);
  if v_peek_cccd is null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('worker_identity_profile:' || v_worker_id::text, 0)
    );
  end if;

  select wp.*
    into v_wp
    from public.worker_profiles wp
   where wp.worker_id = v_worker_id
   for update;

  if not found or v_wp.merged_into_worker_id is not null then
    raise exception 'WORKER_PROFILE_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_wp.version <> p_expected_version
     or (case when v_wp.national_id_kind = 'CCCD_12' then v_wp.national_id_normalized else null end)
        is distinct from v_peek_cccd then
    raise exception 'VERSION_CONFLICT' using errcode = '40001';
  end if;

  v_next_nid := v_wp.national_id_normalized;
  v_next_nid_kind := v_wp.national_id_kind;

  if p_patch ? 'national_id' then
    if jsonb_typeof(p_patch->'national_id') not in ('string', 'null') then
      raise exception 'WORKER_NATIONAL_ID_INVALID' using errcode = '22023';
    end if;
    v_patch_nid_raw := case when jsonb_typeof(p_patch->'national_id') = 'string'
      then nullif(pg_catalog.btrim(p_patch->>'national_id'), '') else null end;

    if v_wp.national_id_normalized is not null then
      v_patch_nid_norm := case
        when v_wp.national_id_kind = 'CCCD_12' then public.worker_identity_normalize_cccd_12(v_patch_nid_raw)
        else nullif(pg_catalog.regexp_replace(coalesce(v_patch_nid_raw, ''), '[\s.-]+', '', 'g'), '')
      end;
      if v_patch_nid_norm is null or v_patch_nid_norm is distinct from v_wp.national_id_normalized then
        raise exception 'WORKER_CCCD_IMMUTABLE_IN_INTAKE' using errcode = '42501';
      end if;
    elsif v_patch_nid_raw is not null then
      v_patch_nid_norm := public.worker_identity_normalize_cccd_12(v_patch_nid_raw);
      if v_patch_nid_norm is null then
        raise exception 'WORKER_NATIONAL_ID_INVALID' using errcode = '22023';
      end if;
      if public.worker_identity__internal_profile_cccd_locked(v_wp.worker_id) then
        raise exception 'WORKER_CCCD_LOCKED_BY_ACCOUNT' using errcode = 'PT409';
      end if;
      -- Prevent canonical/episode CCCD drift: profiles with active episodes must use privileged edit
      if exists (
        select 1
          from public.direct_entries e
         where e.worker_id = v_wp.worker_id
           and e.deleted_at is null
           and e.voided_at is null
      ) then
        raise exception 'WORKER_CCCD_IMMUTABLE_IN_INTAKE' using errcode = '42501';
      end if;
      v_inspect := public.worker_identity__internal_inspect_cccd(v_patch_nid_norm, p_exclude_worker_id => v_wp.worker_id);
      if v_inspect->>'status' = 'NEEDS_RECONCILIATION' then
        raise exception 'WORKER_IDENTITY_REVIEW_REQUIRED' using errcode = 'PT409';
      elsif v_inspect->>'status' = 'EXISTING_PROFILE' then
        raise exception 'WORKER_IDENTITY_DUPLICATE_CCCD' using errcode = '23505';
      end if;
      v_next_nid := v_patch_nid_norm;
      v_next_nid_kind := 'CCCD_12';
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'national_id_normalized');
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'national_id_kind');
    end if;
  end if;

  v_next_display_name := v_wp.display_name;
  v_next_display_name_norm := v_wp.display_name_norm;
  if p_patch ? 'display_name' then
    if jsonb_typeof(p_patch->'display_name') <> 'string' then
      raise exception 'WORKER_DISPLAY_NAME_INVALID' using errcode = '22023';
    end if;
    v_next_display_name := pg_catalog.regexp_replace(
      pg_catalog.btrim(normalize(p_patch->>'display_name', NFC)),
      '\s+', ' ', 'g'
    );
    if pg_catalog.length(v_next_display_name) not between 1 and 256 or v_next_display_name ~ '[[:cntrl:]]' then
      raise exception 'WORKER_DISPLAY_NAME_INVALID' using errcode = '22023';
    end if;
    v_next_display_name_norm := public.worker_identity_normalize_name(v_next_display_name);
    if v_next_display_name is distinct from v_wp.display_name then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'display_name');
    end if;
  end if;

  v_next_dob := v_wp.date_of_birth;
  if p_patch ? 'date_of_birth' then
    if jsonb_typeof(p_patch->'date_of_birth') = 'null' then
      v_next_dob := null;
    elsif jsonb_typeof(p_patch->'date_of_birth') = 'string' then
      v_next_dob := public.worker_identity__internal_parse_iso_date(p_patch->>'date_of_birth', 'WORKER_DATE_OF_BIRTH_INVALID');
    else
      raise exception 'WORKER_DATE_OF_BIRTH_INVALID' using errcode = '22023';
    end if;
    if v_next_dob is distinct from v_wp.date_of_birth then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'date_of_birth');
    end if;
  end if;

  v_next_gender := v_wp.gender;
  if p_patch ? 'gender' then
    if jsonb_typeof(p_patch->'gender') = 'null' then
      v_next_gender := null;
    elsif jsonb_typeof(p_patch->'gender') = 'string' then
      v_next_gender := nullif(pg_catalog.btrim(p_patch->>'gender'), '');
      if v_next_gender is not null and v_next_gender not in ('MALE', 'FEMALE', 'OTHER') then
        raise exception 'WORKER_GENDER_INVALID' using errcode = '22023';
      end if;
    else
      raise exception 'WORKER_GENDER_INVALID' using errcode = '22023';
    end if;
    if v_next_gender is distinct from v_wp.gender then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'gender');
    end if;
  end if;

  v_next_phone := v_wp.phone;
  if p_patch ? 'phone' then
    if jsonb_typeof(p_patch->'phone') = 'null' then
      v_next_phone := null;
    elsif jsonb_typeof(p_patch->'phone') = 'string' then
      v_next_phone := nullif(pg_catalog.btrim(p_patch->>'phone'), '');
      if v_next_phone is not null and (pg_catalog.length(v_next_phone) > 64 or v_next_phone ~ '[[:cntrl:]]') then
        raise exception 'WORKER_PHONE_INVALID' using errcode = '22023';
      end if;
    else
      raise exception 'WORKER_PHONE_INVALID' using errcode = '22023';
    end if;
    if v_next_phone is distinct from v_wp.phone then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'phone');
    end if;
  end if;

  v_next_address := v_wp.address;
  if p_patch ? 'address' then
    if jsonb_typeof(p_patch->'address') = 'null' then
      v_next_address := null;
    elsif jsonb_typeof(p_patch->'address') = 'string' then
      v_next_address := nullif(pg_catalog.btrim(p_patch->>'address'), '');
      if v_next_address is not null and (pg_catalog.length(v_next_address) > 1024 or v_next_address ~ '[[:cntrl:]]') then
        raise exception 'WORKER_ADDRESS_INVALID' using errcode = '22023';
      end if;
    else
      raise exception 'WORKER_ADDRESS_INVALID' using errcode = '22023';
    end if;
    if v_next_address is distinct from v_wp.address then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'address');
    end if;
  end if;

  v_next_issued_at := v_wp.national_id_issued_at;
  if p_patch ? 'national_id_issued_at' then
    if jsonb_typeof(p_patch->'national_id_issued_at') = 'null' then
      v_next_issued_at := null;
    elsif jsonb_typeof(p_patch->'national_id_issued_at') = 'string' then
      v_next_issued_at := public.worker_identity__internal_parse_iso_date(p_patch->>'national_id_issued_at', 'WORKER_ISSUED_AT_INVALID');
    else
      raise exception 'WORKER_ISSUED_AT_INVALID' using errcode = '22023';
    end if;
    if v_next_issued_at is distinct from v_wp.national_id_issued_at then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'national_id_issued_at');
    end if;
  end if;

  v_next_issued_place := v_wp.national_id_issued_place;
  if p_patch ? 'national_id_issued_place' then
    if jsonb_typeof(p_patch->'national_id_issued_place') = 'null' then
      v_next_issued_place := null;
    elsif jsonb_typeof(p_patch->'national_id_issued_place') = 'string' then
      v_next_issued_place := nullif(pg_catalog.btrim(p_patch->>'national_id_issued_place'), '');
      if v_next_issued_place is not null and (pg_catalog.length(v_next_issued_place) > 256 or v_next_issued_place ~ '[[:cntrl:]]') then
        raise exception 'WORKER_ISSUED_PLACE_INVALID' using errcode = '22023';
      end if;
    else
      raise exception 'WORKER_ISSUED_PLACE_INVALID' using errcode = '22023';
    end if;
    if v_next_issued_place is distinct from v_wp.national_id_issued_place then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'national_id_issued_place');
    end if;
  end if;

  v_before := pg_catalog.to_jsonb(v_wp);

  update public.worker_profiles
     set display_name = v_next_display_name,
         display_name_norm = v_next_display_name_norm,
         date_of_birth = v_next_dob,
         gender = v_next_gender,
         phone = v_next_phone,
         address = v_next_address,
         national_id_normalized = v_next_nid,
         national_id_kind = v_next_nid_kind,
         national_id_issued_at = v_next_issued_at,
         national_id_issued_place = v_next_issued_place,
         version = version + 1,
         updated_by_user_id = p_app_user_id
   where worker_id = v_wp.worker_id
   returning * into v_wp;

  insert into public.worker_profile_revisions (
    worker_id, version, source_flow, actor_user_id, changed_fields,
    before_snapshot, after_snapshot, reason_id, reason_note
  ) values (
    v_wp.worker_id, v_wp.version, 'INTAKE_UPDATE', p_app_user_id, v_changed_fields,
    v_before, pg_catalog.to_jsonb(v_wp), null, null
  );

  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref,
    scope_kind, outcome, reason_id, changed_fields
  ) values (
    p_auth_subject, p_app_user_id, 'worker_identity_intake_update', 'entry_create',
    v_wp.worker_id::text, 'own', 'APPLIED', null,
    case when cardinality(v_changed_fields) > 0 then v_changed_fields else array['noop'] end
  );

  v_result := pg_catalog.jsonb_build_object(
    'worker_id', v_wp.worker_id,
    'version', v_wp.version,
    'changed_fields', pg_catalog.to_jsonb(v_changed_fields),
    'replayed', false,
    'profile', public.worker_identity__internal_build_profile_summary(
      p_auth_subject, p_app_user_id, v_wp.worker_id, true
    )
  );
  perform public.direct_entry_idempotency_finish(
    p_app_user_id, 'worker_identity_intake_update', v_key, v_result
  );
  return v_result;
end;
$function$;

revoke all on function public.worker_identity_update_profile_intake(uuid, uuid, uuid, integer, jsonb, text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_update_profile_intake(uuid, uuid, uuid, integer, jsonb, text)
  to service_role;

-- B.6 worker_identity_privileged_edit_profile
create or replace function public.worker_identity_privileged_edit_profile(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_worker_id uuid,
  p_expected_version integer,
  p_patch jsonb,
  p_reason text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_key text := nullif(pg_catalog.btrim(coalesce(p_idempotency_key, '')), '');
  v_reason text := nullif(pg_catalog.btrim(coalesce(p_reason, '')), '');
  v_worker_id uuid;
  v_priv_auth text;
  v_tl_team_id uuid := null;
  v_scope_kind text;
  v_wp public.worker_profiles%rowtype;
  v_peek_nid_kind text;
  v_peek_nid_norm text;
  v_peek_merged uuid;
  v_peek_cccd text;
  v_req_nid_norm text := null;
  v_before jsonb;
  v_prior jsonb;
  v_reason_id uuid;
  v_result jsonb;
  v_next_nid text;
  v_next_nid_kind text;
  v_cccd_changed boolean := false;
  v_inspect jsonb;
  v_next_display_name text;
  v_next_display_name_norm text;
  v_next_dob date;
  v_next_gender text;
  v_next_phone text;
  v_next_address text;
  v_next_issued_at date;
  v_next_issued_place text;
  v_changed_fields text[] := '{}'::text[];
  v_entry_rec record;
  v_entry_before jsonb;
  v_entry_after jsonb;
  v_synced_count integer := 0;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  if p_worker_id is null then
    raise exception 'WORKER_PROFILE_ID_REQUIRED' using errcode = '22023';
  end if;
  if p_expected_version is null or p_expected_version < 1 then
    raise exception 'VERSION_REQUIRED' using errcode = '22023';
  end if;
  if v_key is null or pg_catalog.length(v_key) > 128 then
    raise exception 'IDEMPOTENCY_KEY_INVALID' using errcode = '22023';
  end if;
  if v_reason is null or pg_catalog.length(v_reason) > 4000 then
    raise exception 'WORKER_EDIT_REASON_REQUIRED' using errcode = '22023';
  end if;
  if p_patch is null or jsonb_typeof(p_patch) <> 'object' or p_patch = '{}'::jsonb then
    raise exception 'WORKER_PROFILE_PAYLOAD_INVALID' using errcode = '22023';
  end if;
  if public.direct_entry_contains_authority(p_patch) then
    raise exception 'CLIENT_AUTHORITY_FIELD_FORBIDDEN' using errcode = '22023';
  end if;
  if p_patch ?| array['worker_code', 'identity_status', 'merged_into_worker_id', 'profile_candidate_id', 'version', 'worker_id'] then
    raise exception 'WORKER_PROFILE_FIELD_FORBIDDEN' using errcode = '22023';
  end if;
  if (p_patch - array[
    'national_id', 'display_name', 'date_of_birth', 'gender',
    'phone', 'address', 'national_id_issued_at', 'national_id_issued_place'
  ]) <> '{}'::jsonb then
    raise exception 'WORKER_PROFILE_PAYLOAD_INVALID' using errcode = '22023';
  end if;

  v_worker_id := public.worker_identity__internal_resolve_canonical_worker_id(p_worker_id);
  if v_worker_id is null then
    raise exception 'WORKER_PROFILE_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_priv_auth := public.worker_identity__internal_can_privileged_edit_profile(
    p_auth_subject, p_app_user_id, v_worker_id
  );
  if v_priv_auth is null then
    begin
      v_tl_team_id := public.direct_entry_assert_team_leader_current_team(
        p_auth_subject, p_app_user_id, null
      );
    exception when insufficient_privilege then
      v_tl_team_id := null;
    end;

    if exists (
      select 1
        from public.direct_entries e
       where e.worker_id = v_worker_id
         and e.deleted_at is null
         and e.voided_at is null
         and public.direct_entry_resolve_direct_edit_authority(
               p_auth_subject,
               p_app_user_id,
               e.created_by_user_id,
               e.team_id,
               e.project_id,
               false,
               v_tl_team_id
             ) is not null
    ) then
      raise exception 'WORKER_PROFILE_MULTI_EPISODE_EDIT_DENIED' using errcode = '42501';
    end if;

    raise exception 'WORKER_PRIVILEGED_EDIT_DENIED' using errcode = '42501';
  end if;

  v_scope_kind := case
    when v_priv_auth in ('admin_all', 'privileged_all') then 'all'
    when v_priv_auth = 'project' then 'project'
    when v_priv_auth = 'team' then 'team'
    else 'own'
  end;

  v_prior := public.direct_entry_idempotency_begin(
    p_app_user_id,
    'worker_identity_privileged_edit',
    v_key,
    public.direct_entry_payload_hash(pg_catalog.jsonb_build_object(
      'worker_id', v_worker_id,
      'expected_version', p_expected_version,
      'patch', p_patch,
      'reason', v_reason
    ))
  );
  if v_prior is not null then
    return v_prior || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  if p_patch ? 'national_id' then
    if jsonb_typeof(p_patch->'national_id') <> 'string' then
      raise exception 'WORKER_NATIONAL_ID_INVALID' using errcode = '22023';
    end if;
    v_req_nid_norm := public.worker_identity_normalize_cccd_12(p_patch->>'national_id');
    if v_req_nid_norm is null then
      raise exception 'WORKER_NATIONAL_ID_INVALID' using errcode = '22023';
    end if;
  end if;

  -- Unlocked peek + Tier 2a/2b advisory lock BEFORE Tier 3b row lock
  select wp.national_id_kind, wp.national_id_normalized, wp.merged_into_worker_id
    into v_peek_nid_kind, v_peek_nid_norm, v_peek_merged
    from public.worker_profiles wp
   where wp.worker_id = v_worker_id;

  if not found or v_peek_merged is not null then
    raise exception 'WORKER_PROFILE_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_peek_cccd := case when v_peek_nid_kind = 'CCCD_12' then v_peek_nid_norm else null end;
  perform public.worker_identity__internal_lock_cccds(array[v_peek_cccd, v_req_nid_norm]);
  if v_peek_cccd is null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('worker_identity_profile:' || v_worker_id::text, 0)
    );
  end if;

  select wp.*
    into v_wp
    from public.worker_profiles wp
   where wp.worker_id = v_worker_id
   for update;

  if not found or v_wp.merged_into_worker_id is not null then
    raise exception 'WORKER_PROFILE_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_wp.version <> p_expected_version
     or (case when v_wp.national_id_kind = 'CCCD_12' then v_wp.national_id_normalized else null end)
        is distinct from v_peek_cccd then
    raise exception 'VERSION_CONFLICT' using errcode = '40001';
  end if;

  -- Re-verify full-worker authority under lock against concurrent project attach
  if public.worker_identity__internal_can_privileged_edit_profile(
    p_auth_subject, p_app_user_id, v_worker_id
  ) is null then
    raise exception 'WORKER_PROFILE_MULTI_EPISODE_EDIT_DENIED' using errcode = '42501';
  end if;

  v_next_nid := v_wp.national_id_normalized;
  v_next_nid_kind := v_wp.national_id_kind;

  if p_patch ? 'national_id' then
    v_next_nid := v_req_nid_norm;
    v_next_nid_kind := 'CCCD_12';

    if v_next_nid is distinct from v_wp.national_id_normalized
       or v_wp.national_id_kind is distinct from 'CCCD_12' then
      v_cccd_changed := true;

      if public.worker_identity__internal_profile_cccd_locked(v_wp.worker_id) then
        raise exception 'WORKER_CCCD_LOCKED_BY_ACCOUNT' using errcode = 'PT409';
      end if;

      v_inspect := public.worker_identity__internal_inspect_cccd(
        v_next_nid,
        p_exclude_worker_id => v_wp.worker_id
      );
      if v_inspect->>'status' = 'NEEDS_RECONCILIATION' then
        raise exception 'WORKER_IDENTITY_REVIEW_REQUIRED' using errcode = 'PT409';
      elsif v_inspect->>'status' = 'EXISTING_PROFILE' then
        raise exception 'WORKER_IDENTITY_DUPLICATE_CCCD' using errcode = '23505';
      end if;

      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'national_id_normalized');
      if v_wp.national_id_kind is distinct from 'CCCD_12' then
        v_changed_fields := pg_catalog.array_append(v_changed_fields, 'national_id_kind');
      end if;
    end if;
  end if;

  v_next_display_name := v_wp.display_name;
  v_next_display_name_norm := v_wp.display_name_norm;
  if p_patch ? 'display_name' then
    if jsonb_typeof(p_patch->'display_name') <> 'string' then
      raise exception 'WORKER_DISPLAY_NAME_INVALID' using errcode = '22023';
    end if;
    v_next_display_name := pg_catalog.regexp_replace(
      pg_catalog.btrim(normalize(p_patch->>'display_name', NFC)),
      '\s+', ' ', 'g'
    );
    if pg_catalog.length(v_next_display_name) not between 1 and 256 or v_next_display_name ~ '[[:cntrl:]]' then
      raise exception 'WORKER_DISPLAY_NAME_INVALID' using errcode = '22023';
    end if;
    v_next_display_name_norm := public.worker_identity_normalize_name(v_next_display_name);
    if v_next_display_name is distinct from v_wp.display_name then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'display_name');
    end if;
  end if;

  v_next_dob := v_wp.date_of_birth;
  if p_patch ? 'date_of_birth' then
    if jsonb_typeof(p_patch->'date_of_birth') = 'null' then
      v_next_dob := null;
    elsif jsonb_typeof(p_patch->'date_of_birth') = 'string' then
      v_next_dob := public.worker_identity__internal_parse_iso_date(p_patch->>'date_of_birth', 'WORKER_DATE_OF_BIRTH_INVALID');
    else
      raise exception 'WORKER_DATE_OF_BIRTH_INVALID' using errcode = '22023';
    end if;
    if v_next_dob is distinct from v_wp.date_of_birth then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'date_of_birth');
    end if;
  end if;

  v_next_gender := v_wp.gender;
  if p_patch ? 'gender' then
    if jsonb_typeof(p_patch->'gender') = 'null' then
      v_next_gender := null;
    elsif jsonb_typeof(p_patch->'gender') = 'string' then
      v_next_gender := nullif(pg_catalog.btrim(p_patch->>'gender'), '');
      if v_next_gender is not null and v_next_gender not in ('MALE', 'FEMALE', 'OTHER') then
        raise exception 'WORKER_GENDER_INVALID' using errcode = '22023';
      end if;
    else
      raise exception 'WORKER_GENDER_INVALID' using errcode = '22023';
    end if;
    if v_next_gender is distinct from v_wp.gender then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'gender');
    end if;
  end if;

  v_next_phone := v_wp.phone;
  if p_patch ? 'phone' then
    if jsonb_typeof(p_patch->'phone') = 'null' then
      v_next_phone := null;
    elsif jsonb_typeof(p_patch->'phone') = 'string' then
      v_next_phone := nullif(pg_catalog.btrim(p_patch->>'phone'), '');
      if v_next_phone is not null and (pg_catalog.length(v_next_phone) > 64 or v_next_phone ~ '[[:cntrl:]]') then
        raise exception 'WORKER_PHONE_INVALID' using errcode = '22023';
      end if;
    else
      raise exception 'WORKER_PHONE_INVALID' using errcode = '22023';
    end if;
    if v_next_phone is distinct from v_wp.phone then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'phone');
    end if;
  end if;

  v_next_address := v_wp.address;
  if p_patch ? 'address' then
    if jsonb_typeof(p_patch->'address') = 'null' then
      v_next_address := null;
    elsif jsonb_typeof(p_patch->'address') = 'string' then
      v_next_address := nullif(pg_catalog.btrim(p_patch->>'address'), '');
      if v_next_address is not null and (pg_catalog.length(v_next_address) > 1024 or v_next_address ~ '[[:cntrl:]]') then
        raise exception 'WORKER_ADDRESS_INVALID' using errcode = '22023';
      end if;
    else
      raise exception 'WORKER_ADDRESS_INVALID' using errcode = '22023';
    end if;
    if v_next_address is distinct from v_wp.address then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'address');
    end if;
  end if;

  v_next_issued_at := v_wp.national_id_issued_at;
  if p_patch ? 'national_id_issued_at' then
    if jsonb_typeof(p_patch->'national_id_issued_at') = 'null' then
      v_next_issued_at := null;
    elsif jsonb_typeof(p_patch->'national_id_issued_at') = 'string' then
      v_next_issued_at := public.worker_identity__internal_parse_iso_date(p_patch->>'national_id_issued_at', 'WORKER_ISSUED_AT_INVALID');
    else
      raise exception 'WORKER_ISSUED_AT_INVALID' using errcode = '22023';
    end if;
    if v_next_issued_at is distinct from v_wp.national_id_issued_at then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'national_id_issued_at');
    end if;
  end if;

  v_next_issued_place := v_wp.national_id_issued_place;
  if p_patch ? 'national_id_issued_place' then
    if jsonb_typeof(p_patch->'national_id_issued_place') = 'null' then
      v_next_issued_place := null;
    elsif jsonb_typeof(p_patch->'national_id_issued_place') = 'string' then
      v_next_issued_place := nullif(pg_catalog.btrim(p_patch->>'national_id_issued_place'), '');
      if v_next_issued_place is not null and (pg_catalog.length(v_next_issued_place) > 256 or v_next_issued_place ~ '[[:cntrl:]]') then
        raise exception 'WORKER_ISSUED_PLACE_INVALID' using errcode = '22023';
      end if;
    else
      raise exception 'WORKER_ISSUED_PLACE_INVALID' using errcode = '22023';
    end if;
    if v_next_issued_place is distinct from v_wp.national_id_issued_place then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'national_id_issued_place');
    end if;
  end if;

  v_reason_id := public.direct_entry_reason(p_app_user_id, v_reason);
  v_before := pg_catalog.to_jsonb(v_wp);

  update public.worker_profiles
     set display_name = v_next_display_name,
         display_name_norm = v_next_display_name_norm,
         date_of_birth = v_next_dob,
         gender = v_next_gender,
         phone = v_next_phone,
         address = v_next_address,
         national_id_normalized = v_next_nid,
         national_id_kind = v_next_nid_kind,
         national_id_issued_at = v_next_issued_at,
         national_id_issued_place = v_next_issued_place,
         version = version + 1,
         updated_by_user_id = p_app_user_id
   where worker_id = v_wp.worker_id
   returning * into v_wp;

  insert into public.worker_profile_revisions (
    worker_id, version, source_flow, actor_user_id, changed_fields,
    before_snapshot, after_snapshot, reason_id, reason_note
  ) values (
    v_wp.worker_id, v_wp.version, 'PRIVILEGED_EDIT', p_app_user_id, v_changed_fields,
    v_before, pg_catalog.to_jsonb(v_wp), v_reason_id, v_reason
  );

  if v_cccd_changed then
    for v_entry_rec in
      select e.entry_id, e.version, e.worker_details
        from public.direct_entries e
       where e.worker_id = v_wp.worker_id
         and e.deleted_at is null
         and e.voided_at is null
       order by e.entry_id asc
       for update
    loop
      if coalesce(v_entry_rec.worker_details->'national_id'->>'state', 'omitted') <> 'provided'
         or public.worker_identity_normalize_cccd_12(v_entry_rec.worker_details->'national_id'->>'value') is distinct from v_next_nid then
        v_entry_before := public.direct_entry_entry_snapshot(v_entry_rec.entry_id);

        update public.direct_entries
           set worker_details = pg_catalog.jsonb_set(
                 worker_details,
                 '{national_id}',
                 pg_catalog.jsonb_build_object('state', 'provided', 'value', v_next_nid),
                 true
               ),
               version = version + 1
         where entry_id = v_entry_rec.entry_id;

        v_entry_after := public.direct_entry_entry_snapshot(v_entry_rec.entry_id);
        perform public.direct_entry_write_revision(
          v_entry_rec.entry_id,
          p_app_user_id,
          v_reason_id,
          v_entry_before,
          v_entry_after,
          v_entry_rec.version + 1
        );

        update public.direct_entry_cccd_reconciliations
           set entered_national_id = v_next_nid,
               updated_at = pg_catalog.clock_timestamp()
         where entry_id = v_entry_rec.entry_id;

        v_synced_count := v_synced_count + 1;
      end if;
    end loop;
  end if;

  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref,
    scope_kind, outcome, reason_id, changed_fields
  ) values (
    p_auth_subject, p_app_user_id, 'worker_identity_privileged_edit', 'entry_privileged_edit',
    v_wp.worker_id::text, v_scope_kind, 'APPLIED', v_reason_id,
    case when cardinality(v_changed_fields) > 0 then v_changed_fields else array['noop'] end
  );

  v_result := pg_catalog.jsonb_build_object(
    'worker_id', v_wp.worker_id,
    'version', v_wp.version,
    'changed_fields', pg_catalog.to_jsonb(v_changed_fields),
    'synced_entry_count', v_synced_count,
    'replayed', false,
    'profile', public.worker_identity__internal_build_profile_summary(
      p_auth_subject, p_app_user_id, v_wp.worker_id, true
    )
  );
  perform public.direct_entry_idempotency_finish(
    p_app_user_id, 'worker_identity_privileged_edit', v_key, v_result
  );
  return v_result;
end;
$function$;

revoke all on function public.worker_identity_privileged_edit_profile(uuid, uuid, uuid, integer, jsonb, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_privileged_edit_profile(uuid, uuid, uuid, integer, jsonb, text, text)
  to service_role;

-- ---------------------------------------------------------------------------
-- C.1 Part 2.2: worker_identity_attach_project (service_role EXECUTE ONLY)
-- ---------------------------------------------------------------------------
create or replace function public.worker_identity_attach_project(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_worker_id uuid,
  p_payload jsonb,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_key text := nullif(pg_catalog.btrim(coalesce(p_idempotency_key, '')), '');
  v_auth_date date := public.direct_entry_authorization_date();
  v_authz_managed boolean := false;
  v_worker_id uuid;
  v_wp public.worker_profiles%rowtype;
  v_peek_nid_kind text;
  v_peek_nid_norm text;
  v_peek_merged uuid;
  v_peek_cccd text;
  v_inspect jsonb;
  v_project_id text;
  v_first_work_date date;
  v_recruiter_id uuid;
  v_requested_team_id uuid := null;
  v_requested_provider text := null;
  v_labor_type text;
  v_provider_type text;
  v_team_id uuid;
  v_vendor_id text;
  v_collaborator_id text := null;
  v_employment_status text := 'ON';
  v_leave_date date := null;
  v_leave_reason_text text := null;
  v_submission_state text := 'SUBMITTED';
  v_general_note text := null;
  v_payment jsonb;
  v_payment_state text := null;
  v_account_number text := null;
  v_bank_id text := null;
  v_bank_name text := null;
  v_account_holder_name text := null;
  v_trim_chars text := E' \t\n\r' || chr(11) || chr(12) || chr(160) || chr(5760)
    || chr(8192) || chr(8193) || chr(8194) || chr(8195) || chr(8196) || chr(8197)
    || chr(8198) || chr(8199) || chr(8200) || chr(8201) || chr(8202) || chr(8232)
    || chr(8233) || chr(8239) || chr(8287) || chr(12288) || chr(65279);
  v_create_auth text;
  v_prior jsonb;
  v_canonical_payload jsonb;
  v_existing_ep record;
  v_visible boolean := false;
  v_year integer;
  v_sequence integer;
  v_employee_code text;
  v_worker_details jsonb;
  v_submission_id uuid := gen_random_uuid();
  v_candidate_id uuid;
  v_entry_id uuid;
  v_revision_id uuid;
  v_submission_revision_id uuid;
  v_result jsonb;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  if p_worker_id is null then
    raise exception 'WORKER_PROFILE_ID_REQUIRED' using errcode = '22023';
  end if;
  if v_key is null or pg_catalog.length(v_key) > 128 then
    raise exception 'IDEMPOTENCY_KEY_INVALID' using errcode = '22023';
  end if;
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'ATTACH_PAYLOAD_INVALID' using errcode = '22023';
  end if;
  if public.direct_entry_contains_authority(p_payload) then
    raise exception 'CLIENT_AUTHORITY_FIELD_FORBIDDEN' using errcode = '22023';
  end if;
  if (p_payload - array[
    'project_id', 'first_work_date', 'recruiter_id', 'team_id', 'provider_type',
    'collaborator_id', 'labor_type', 'employment_status', 'leave_date',
    'leave_reason_text', 'general_note', 'payment', 'submission_state'
  ]) <> '{}'::jsonb then
    raise exception 'ATTACH_PAYLOAD_INVALID' using errcode = '22023';
  end if;

  v_worker_id := public.worker_identity__internal_resolve_canonical_worker_id(p_worker_id);
  if v_worker_id is null then
    raise exception 'WORKER_PROFILE_NOT_FOUND' using errcode = 'P0002';
  end if;

  if jsonb_typeof(p_payload->'project_id') <> 'string' then
    raise exception 'PROJECT_NOT_ACTIVE' using errcode = '22023';
  end if;
  v_project_id := nullif(pg_catalog.btrim(p_payload->>'project_id'), '');
  if v_project_id is null
     or v_project_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
     or not exists (
       select 1 from public.direct_entry_projects p
        where p.project_id = v_project_id and p.active
     ) then
    raise exception 'PROJECT_NOT_ACTIVE' using errcode = '22023';
  end if;

  if jsonb_typeof(p_payload->'first_work_date') <> 'string' then
    raise exception 'PROFILE_DATE_INVALID' using errcode = '22023';
  end if;
  v_first_work_date := public.worker_identity__internal_parse_iso_date(
    p_payload->>'first_work_date', 'PROFILE_DATE_INVALID'
  );
  if v_first_work_date is null then
    raise exception 'PROFILE_DATE_INVALID' using errcode = '22023';
  end if;

  if not public.direct_entry_actor_can_access_project(p_app_user_id, v_project_id) then
    raise exception 'PROJECT_SCOPE_DENIED' using errcode = '42501';
  end if;

  v_create_auth := public.direct_entry_create_authority(
    p_auth_subject, p_app_user_id, v_project_id, v_first_work_date
  );

  if jsonb_typeof(p_payload->'recruiter_id') <> 'string'
     or coalesce(p_payload->>'recruiter_id', '') !~*
        '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
    raise exception 'RECRUITER_NOT_ACTIVE' using errcode = '22023';
  end if;
  v_recruiter_id := (p_payload->>'recruiter_id')::uuid;
  if not exists (
    select 1 from public.recruiters r
     where r.recruiter_id = v_recruiter_id and r.active
  ) then
    raise exception 'RECRUITER_NOT_ACTIVE' using errcode = '22023';
  end if;

  if p_payload ? 'team_id' and jsonb_typeof(p_payload->'team_id') <> 'null' then
    if jsonb_typeof(p_payload->'team_id') <> 'string'
       or coalesce(p_payload->>'team_id', '') !~*
          '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
      raise exception 'RECRUITER_MEMBERSHIP_INVALID' using errcode = '22023';
    end if;
    v_requested_team_id := (p_payload->>'team_id')::uuid;
  end if;

  if p_payload ? 'provider_type' and jsonb_typeof(p_payload->'provider_type') <> 'null' then
    if jsonb_typeof(p_payload->'provider_type') <> 'string' then
      raise exception 'PROVIDER_TYPE_INVALID' using errcode = '22023';
    end if;
    v_requested_provider := pg_catalog.lower(pg_catalog.btrim(p_payload->>'provider_type'));
    if v_requested_provider not in ('hrp', 'vendor', 'ctv') then
      raise exception 'PROVIDER_TYPE_INVALID' using errcode = '22023';
    end if;
  end if;

  if (p_payload ? 'collaborator_id')
     and jsonb_typeof(p_payload->'collaborator_id') not in ('string', 'null') then
    raise exception 'ATTACH_PAYLOAD_INVALID' using errcode = '22023';
  end if;

  select rs.provider_type, rs.team_id, rs.vendor_id
    into v_provider_type, v_team_id, v_vendor_id
    from public.direct_entry__internal_resolve_recruiter_source(
      v_recruiter_id, '22023', 'RECRUITER_MEMBERSHIP_INVALID', 'RECRUITER_MEMBERSHIP_INVALID'
    ) rs;

  if v_requested_team_id is not null and v_requested_team_id is distinct from v_team_id then
    raise exception 'RECRUITER_MEMBERSHIP_INVALID' using errcode = '22023';
  end if;

  if v_requested_provider = 'vendor' and v_provider_type <> 'vendor' then
    raise exception 'RECRUITER_MEMBERSHIP_INVALID' using errcode = '22023';
  elsif v_requested_provider in ('hrp', 'ctv') and v_provider_type <> 'hrp' then
    raise exception 'RECRUITER_MEMBERSHIP_INVALID' using errcode = '22023';
  end if;

  v_collaborator_id := public.direct_entry_resolve_entry_collaborator_id(
    case when jsonb_typeof(p_payload->'collaborator_id') = 'string'
      then p_payload->>'collaborator_id' else null end,
    v_provider_type,
    true
  );
  if v_requested_provider = 'ctv' and v_collaborator_id is null then
    raise exception 'COLLABORATOR_REQUIRED' using errcode = '22023';
  end if;

  if jsonb_typeof(p_payload->'labor_type') <> 'string' then
    raise exception 'LABOR_TYPE_INVALID' using errcode = '22023';
  end if;
  v_labor_type := nullif(pg_catalog.btrim(p_payload->>'labor_type'), '');
  if v_labor_type is null or not public.direct_entry_is_active_labor_type(v_labor_type) then
    raise exception 'LABOR_TYPE_INVALID' using errcode = '22023';
  end if;

  if p_payload ? 'submission_state' and jsonb_typeof(p_payload->'submission_state') <> 'null' then
    if jsonb_typeof(p_payload->'submission_state') <> 'string' then
      raise exception 'SUBMISSION_STATE_INVALID' using errcode = '22023';
    end if;
    v_submission_state := pg_catalog.upper(pg_catalog.btrim(p_payload->>'submission_state'));
    if v_submission_state not in ('SUBMITTED', 'DRAFT') then
      raise exception 'SUBMISSION_STATE_INVALID' using errcode = '22023';
    end if;
  end if;

  if p_payload ? 'employment_status' and jsonb_typeof(p_payload->'employment_status') <> 'null' then
    if jsonb_typeof(p_payload->'employment_status') <> 'string' then
      raise exception 'EMPLOYMENT_STATUS_INVALID' using errcode = '22023';
    end if;
    v_employment_status := pg_catalog.upper(pg_catalog.btrim(p_payload->>'employment_status'));
    if v_employment_status not in ('ON', 'UNCONFIRMED', 'OFF') then
      raise exception 'EMPLOYMENT_STATUS_INVALID' using errcode = '22023';
    end if;
  end if;

  if v_employment_status = 'OFF' then
    if v_create_auth <> 'manager' then
      select coalesce(u.authz_managed, false)
        into v_authz_managed
        from public.direct_entry_app_users u
       where u.app_user_id = p_app_user_id;

      if not coalesce(v_authz_managed, false) or not (
        public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'employment_status.apply', 'ALL', null)
        or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'employment_status.apply', 'OWN', null)
      ) then
        raise exception 'CAPABILITY_DENIED' using errcode = '42501';
      end if;
    end if;

    if jsonb_typeof(p_payload->'leave_date') <> 'string' then
      raise exception 'OFF_REQUIRES_DATE_AND_REASON' using errcode = '22023';
    end if;
    v_leave_date := public.worker_identity__internal_parse_iso_date(
      p_payload->>'leave_date', 'OFF_REQUIRES_DATE_AND_REASON'
    );
    v_leave_reason_text := case when jsonb_typeof(p_payload->'leave_reason_text') = 'string'
      then nullif(pg_catalog.btrim(p_payload->>'leave_reason_text'), '') else null end;
    if v_leave_date is null
       or v_leave_date < v_first_work_date
       or v_leave_date > v_auth_date
       or v_leave_reason_text is null
       or pg_catalog.length(v_leave_reason_text) > 4000 then
      raise exception 'OFF_REQUIRES_DATE_AND_REASON' using errcode = '22023';
    end if;
  elsif (p_payload ? 'leave_date' and jsonb_typeof(p_payload->'leave_date') <> 'null')
        or (p_payload ? 'leave_reason_text' and jsonb_typeof(p_payload->'leave_reason_text') <> 'null') then
    raise exception 'ATTACH_PAYLOAD_INVALID' using errcode = '22023';
  end if;

  if p_payload ? 'general_note' and jsonb_typeof(p_payload->'general_note') <> 'null' then
    if jsonb_typeof(p_payload->'general_note') <> 'string' then
      raise exception 'GENERAL_NOTE_TOO_LONG' using errcode = '22023';
    end if;
    v_general_note := nullif(pg_catalog.btrim(p_payload->>'general_note'), '');
    if v_general_note is not null and pg_catalog.length(v_general_note) > 4000 then
      raise exception 'GENERAL_NOTE_TOO_LONG' using errcode = '22023';
    end if;
  end if;

  v_payment := nullif(p_payload->'payment', 'null'::jsonb);
  if v_payment is not null then
    if jsonb_typeof(v_payment) <> 'object'
       or (v_payment - array['state', 'account_number', 'bank_id', 'bank_name', 'account_holder_name']) <> '{}'::jsonb
       or not (v_payment ? 'state') then
      raise exception 'PAYMENT_DETAILS_INVALID' using errcode = '22023';
    end if;
    v_payment_state := v_payment->>'state';
    if v_payment_state not in ('omitted', 'unknown', 'intentionally_blank', 'provided') then
      raise exception 'PAYMENT_DETAILS_INVALID' using errcode = '22023';
    end if;
    v_account_number := nullif(pg_catalog.btrim(v_payment->>'account_number', v_trim_chars), '');
    v_bank_id := nullif(pg_catalog.btrim(v_payment->>'bank_id'), '');
    v_bank_name := nullif(pg_catalog.btrim(v_payment->>'bank_name', v_trim_chars), '');
    v_account_holder_name := nullif(pg_catalog.btrim(v_payment->>'account_holder_name', v_trim_chars), '');
    if (v_payment ? 'account_number' and jsonb_typeof(v_payment->'account_number') not in ('string', 'null'))
       or (v_payment ? 'bank_id' and jsonb_typeof(v_payment->'bank_id') not in ('string', 'null'))
       or (v_payment ? 'bank_name' and jsonb_typeof(v_payment->'bank_name') not in ('string', 'null'))
       or (v_payment ? 'account_holder_name' and jsonb_typeof(v_payment->'account_holder_name') not in ('string', 'null'))
       or (v_account_number is not null and (pg_catalog.length(v_account_number) not between 1 and 64 or v_account_number ~ '[[:cntrl:]]'))
       or (v_bank_name is not null and (pg_catalog.length(v_bank_name) not between 1 and 256 or v_bank_name ~ '[[:cntrl:]]'))
       or (v_account_holder_name is not null and (pg_catalog.length(v_account_holder_name) not between 1 and 256 or v_account_holder_name ~ '[[:cntrl:]]'))
       or (v_bank_id is not null and v_bank_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$') then
      raise exception 'PAYMENT_DETAILS_INVALID' using errcode = '22023';
    end if;
    if v_bank_id is not null and not exists (
      select 1 from public.direct_entry_banks b
       where b.bank_id = v_bank_id and b.active
    ) then
      raise exception 'BANK_NOT_ACTIVE' using errcode = '22023';
    end if;
    if v_payment_state <> 'provided' then
      if v_account_number is not null or v_bank_id is not null or v_bank_name is not null or v_account_holder_name is not null then
        raise exception 'PAYMENT_DETAILS_INVALID' using errcode = '22023';
      end if;
    elsif v_account_number is null and v_bank_name is null and v_account_holder_name is null then
      if v_bank_id is not null then
        raise exception 'PAYMENT_DETAILS_INVALID' using errcode = '22023';
      end if;
      v_payment_state := 'omitted';
    end if;
  end if;

  v_canonical_payload := pg_catalog.jsonb_build_object(
    'worker_id', v_worker_id,
    'project_id', v_project_id,
    'first_work_date', pg_catalog.to_char(v_first_work_date, 'YYYY-MM-DD'),
    'recruiter_id', v_recruiter_id,
    'team_id', v_team_id,
    'provider_type', v_provider_type,
    'collaborator_id', v_collaborator_id,
    'labor_type', v_labor_type,
    'employment_status', v_employment_status,
    'leave_date', case when v_leave_date is null then null else pg_catalog.to_char(v_leave_date, 'YYYY-MM-DD') end,
    'leave_reason_text', v_leave_reason_text,
    'submission_state', v_submission_state,
    'general_note', v_general_note,
    'payment', v_payment
  );

  v_prior := public.direct_entry_idempotency_begin(
    p_app_user_id,
    'worker_identity_attach_project',
    v_key,
    public.direct_entry_payload_hash(v_canonical_payload)
  );
  if v_prior is not null then
    return v_prior || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  -- Unlocked peek + Tier 2a/2b advisory lock BEFORE Tier 3b FOR SHARE row lock
  select wp.national_id_kind, wp.national_id_normalized, wp.merged_into_worker_id
    into v_peek_nid_kind, v_peek_nid_norm, v_peek_merged
    from public.worker_profiles wp
   where wp.worker_id = v_worker_id;

  if not found or v_peek_merged is not null then
    raise exception 'WORKER_PROFILE_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_peek_cccd := case when v_peek_nid_kind = 'CCCD_12' then v_peek_nid_norm else null end;
  if v_peek_cccd is not null then
    perform public.worker_identity__internal_lock_cccds(array[v_peek_cccd]);
  else
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('worker_identity_profile:' || v_worker_id::text, 0)
    );
  end if;

  select wp.*
    into v_wp
    from public.worker_profiles wp
   where wp.worker_id = v_worker_id
   for share;

  if not found or v_wp.merged_into_worker_id is not null then
    raise exception 'WORKER_PROFILE_NOT_FOUND' using errcode = 'P0002';
  end if;

  if (case when v_wp.national_id_kind = 'CCCD_12' then v_wp.national_id_normalized else null end)
     is distinct from v_peek_cccd then
    raise exception 'VERSION_CONFLICT' using errcode = '40001';
  end if;

  if v_wp.national_id_kind = 'CCCD_12' and v_wp.national_id_normalized is not null then
    v_inspect := public.worker_identity__internal_inspect_cccd(v_wp.national_id_normalized);
    if v_inspect->>'status' = 'NEEDS_RECONCILIATION' then
      raise exception 'WORKER_IDENTITY_REVIEW_REQUIRED' using errcode = 'PT409';
    end if;
  end if;

  -- Duplicate (worker_id, project_id, first_work_date) idempotent guard across active states
  select e.entry_id,
         e.employee_code,
         e.submission_id,
         e.created_by_user_id,
         s.state as submission_state
    into v_existing_ep
    from public.direct_entries e
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
   where e.worker_id = v_worker_id
     and e.project_id = v_project_id
     and e.first_work_date = v_first_work_date
     and e.deleted_at is null
     and e.voided_at is null
     and s.state in ('SUBMITTED', 'DRAFT', 'REVIEW')
   order by
     case when s.state = 'SUBMITTED' then 0 when s.state = 'REVIEW' then 1 else 2 end asc,
     e.created_at asc,
     e.entry_id asc
   limit 1;

  if found then
    v_visible := (v_existing_ep.submission_state <> 'DRAFT')
      or (v_existing_ep.created_by_user_id = p_app_user_id)
      or public.worker_identity__internal_has_global_view(p_app_user_id);

    v_result := pg_catalog.jsonb_build_object(
      'outcome', 'EXISTING_EPISODE',
      'created', false,
      'replayed', false,
      'worker_id', v_worker_id,
      'worker_code', v_wp.worker_code,
      'entry_id', case when v_visible then v_existing_ep.entry_id else null end,
      'employee_code', case when v_visible then v_existing_ep.employee_code else null end,
      'submission_id', case when v_visible then v_existing_ep.submission_id else null end,
      'submission_state', v_existing_ep.submission_state,
      'project_id', v_project_id,
      'first_work_date', pg_catalog.to_char(v_first_work_date, 'YYYY-MM-DD'),
      'visible', v_visible
    );
    perform public.direct_entry_idempotency_finish(
      p_app_user_id, 'worker_identity_attach_project', v_key, v_result
    );
    return v_result;
  end if;

  v_year := extract(year from v_first_work_date)::integer;
  insert into public.direct_entry_employee_code_counters (employee_year, last_sequence)
    values (v_year, 0)
    on conflict (employee_year) do nothing;

  update public.direct_entry_employee_code_counters
     set last_sequence = last_sequence + 1
   where employee_year = v_year
     and last_sequence < 999999
   returning last_sequence into v_sequence;

  if not found then
    raise exception 'EMPLOYEE_CODE_SEQUENCE_EXHAUSTED' using errcode = '22023';
  end if;

  v_employee_code := 'hrp-' || v_year::text || '-' || pg_catalog.lpad(v_sequence::text, 6, '0');

  v_worker_details := pg_catalog.jsonb_build_object(
    'display_name', v_wp.display_name,
    'gender', case when v_wp.gender in ('MALE', 'FEMALE', 'OTHER')
      then pg_catalog.jsonb_build_object('state', 'provided', 'value', v_wp.gender)
      else '{"state":"omitted"}'::jsonb end,
    'date_of_birth', case when v_wp.date_of_birth is not null
      then pg_catalog.jsonb_build_object('state', 'provided', 'value', pg_catalog.to_char(v_wp.date_of_birth, 'YYYY-MM-DD'))
      else '{"state":"omitted"}'::jsonb end,
    'national_id', case when v_wp.national_id_normalized is not null
      then pg_catalog.jsonb_build_object('state', 'provided', 'value', v_wp.national_id_normalized)
      else '{"state":"omitted"}'::jsonb end,
    'national_id_issued_at', case when v_wp.national_id_issued_at is not null
      then pg_catalog.jsonb_build_object('state', 'provided', 'value', pg_catalog.to_char(v_wp.national_id_issued_at, 'YYYY-MM-DD'))
      else '{"state":"omitted"}'::jsonb end,
    'national_id_issued_place', pg_catalog.jsonb_build_object(
      'state', 'provided',
      'value', coalesce(nullif(pg_catalog.btrim(v_wp.national_id_issued_place), ''), 'Bộ Công An')
    ),
    'address', case when nullif(pg_catalog.btrim(coalesce(v_wp.address, '')), '') is not null
      then pg_catalog.jsonb_build_object('state', 'provided', 'value', pg_catalog.btrim(v_wp.address))
      else '{"state":"omitted"}'::jsonb end,
    'phone', case when nullif(pg_catalog.btrim(coalesce(v_wp.phone, '')), '') is not null
      then pg_catalog.jsonb_build_object('state', 'provided', 'value', pg_catalog.btrim(v_wp.phone))
      else '{"state":"omitted"}'::jsonb end
  );

  if not public.direct_entry_valid_worker_details(v_worker_details) then
    raise exception 'WORKER_PROFILE_SNAPSHOT_INVALID' using errcode = '22023';
  end if;

  insert into public.direct_entry_submissions (
    submission_id, created_by_user_id, state, submitted_at
  ) values (
    v_submission_id,
    p_app_user_id,
    v_submission_state,
    case when v_submission_state = 'SUBMITTED' then now() else null end
  );

  insert into public.direct_entry_candidates default values
    returning candidate_id into v_candidate_id;

  insert into public.direct_entries (
    submission_id, candidate_id, created_by_user_id, project_id, first_work_date,
    employee_code, worker_details, recruiter_id, team_id, provider_type,
    vendor_id, collaborator_id, labor_type, general_note, worker_id
  ) values (
    v_submission_id, v_candidate_id, p_app_user_id, v_project_id, v_first_work_date,
    v_employee_code, v_worker_details, v_recruiter_id, v_team_id, v_provider_type,
    v_vendor_id, v_collaborator_id, v_labor_type, v_general_note, v_worker_id
  ) returning entry_id into v_entry_id;

  insert into public.direct_entry_employment_status_events (
    entry_id, status, effective_date, version, actor_user_id, reason_id
  ) values (
    v_entry_id,
    case when v_employment_status = 'UNCONFIRMED' then 'UNCONFIRMED' else 'ON' end,
    v_first_work_date,
    1,
    p_app_user_id,
    null
  );

  if v_employment_status = 'OFF' then
    insert into public.direct_entry_employment_status_events (
      entry_id, status, effective_date, leave_date, leave_reason_text,
      version, actor_user_id, reason_id
    ) values (
      v_entry_id, 'OFF', v_leave_date, v_leave_date, v_leave_reason_text,
      2, p_app_user_id, null
    );
  end if;

  if v_payment_state is not null and v_payment_state <> 'omitted' then
    insert into public.direct_entry_payments (
      entry_id, state, account_number, bank_id, bank_name, account_holder_name
    ) values (
      v_entry_id, v_payment_state, v_account_number, v_bank_id, v_bank_name, v_account_holder_name
    );
  end if;

  if v_wp.national_id_kind = 'CCCD_12' and v_wp.national_id_normalized is not null then
    insert into public.direct_entry_cccd_reconciliations (
      entry_id, candidate_id, status, entered_national_id
    ) values (
      v_entry_id, v_candidate_id, 'PENDING', v_wp.national_id_normalized
    )
    on conflict (entry_id) do update
      set entered_national_id = excluded.entered_national_id,
          updated_at = pg_catalog.clock_timestamp();
  end if;

  perform public.worker_identity__internal_register_entry_alias(
    v_worker_id, v_entry_id, v_employee_code
  );

  v_revision_id := public.direct_entry_write_revision(
    v_entry_id, p_app_user_id, null, null,
    public.direct_entry_entry_snapshot(v_entry_id), 1
  );

  v_submission_revision_id := public.direct_entry_write_submission_revision(
    v_submission_id, p_app_user_id, null, null,
    pg_catalog.jsonb_build_object(
      'state', v_submission_state,
      'version', 1,
      'entry_count', 1,
      'submitted_at', case when v_submission_state = 'SUBMITTED' then now() else null end
    ),
    1
  );

  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref,
    scope_kind, outcome, reason_id, revision_id, submission_revision_id, changed_fields
  ) values (
    p_auth_subject,
    p_app_user_id,
    'worker_identity_attach_project',
    'entry_create',
    v_entry_id::text,
    case when v_create_auth = 'manager' then 'project' else 'own' end,
    'APPLIED',
    null,
    v_revision_id,
    v_submission_revision_id,
    array['entry_created', 'worker_id_linked']
  );

  v_result := pg_catalog.jsonb_build_object(
    'outcome', 'CREATED',
    'created', true,
    'replayed', false,
    'worker_id', v_worker_id,
    'worker_code', v_wp.worker_code,
    'entry_id', v_entry_id,
    'employee_code', v_employee_code,
    'submission_id', v_submission_id,
    'submission_state', v_submission_state,
    'project_id', v_project_id,
    'first_work_date', pg_catalog.to_char(v_first_work_date, 'YYYY-MM-DD'),
    'visible', true
  );
  perform public.direct_entry_idempotency_finish(
    p_app_user_id, 'worker_identity_attach_project', v_key, v_result
  );
  return v_result;
end;
$function$;

revoke all on function public.worker_identity_attach_project(uuid, uuid, uuid, jsonb, text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_attach_project(uuid, uuid, uuid, jsonb, text)
  to service_role;

-- ---------------------------------------------------------------------------
-- C.2 Unify ALL 9 Legacy Write Paths (preserving exact signatures & JSON shapes)
-- ---------------------------------------------------------------------------

-- C.2(a) direct_entry_create_full_profile_batch (covers 1.0/1.1/1.2/v2/stages/Excel/CLI)
create or replace function public.direct_entry_create_full_profile_batch(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_contract_version text,
  p_rows jsonb,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_authz_managed boolean := false;
  v_auth_date date := public.direct_entry_authorization_date();
  v_row jsonb;
  v_worker_input jsonb;
  v_worker_details jsonb;
  v_payment jsonb;
  v_employment jsonb;
  v_note jsonb;
  v_state text;
  v_project_id text;
  v_recruiter_id uuid;
  v_first_work_date date;
  v_employee_code text;
  v_labor_type text;
  v_display_name text;
  v_general_note text;
  v_payment_state text;
  v_account_number text;
  v_bank_id text;
  v_bank_name text;
  v_account_holder_name text;
  v_status text;
  v_leave_date date;
  v_leave_reason_text text;
  v_provider_type text;
  v_team_id uuid;
  v_vendor_id text;
  v_collaborator_id text;
  v_worker_id uuid;
  v_count integer;
  v_submission_id uuid := gen_random_uuid();
  v_candidate_id uuid;
  v_entry_id uuid;
  v_reason_id uuid;
  v_revision_id uuid;
  v_submission_revision_id uuid;
  v_trim_chars text := E' \t\n\r' || chr(11) || chr(12) || chr(160) || chr(5760)
    || chr(8192) || chr(8193) || chr(8194) || chr(8195) || chr(8196) || chr(8197)
    || chr(8198) || chr(8199) || chr(8200) || chr(8201) || chr(8202) || chr(8232)
    || chr(8233) || chr(8239) || chr(8287) || chr(12288) || chr(65279);
  v_entry_ids jsonb := '[]'::jsonb;
  v_codes text[] := '{}';
  v_national_ids text[] := '{}';
  v_national_id text;
  v_has_payment boolean := false;
  v_has_status boolean := false;
  v_prior jsonb;
  v_hash text;
  v_result jsonb;
begin
  if p_contract_version is null
     or p_contract_version not in ('worker-profile/1.0', 'worker-profile/1.2') then
    raise exception 'CONTRACT_VERSION_UNSUPPORTED' using errcode = '22023';
  end if;
  if p_idempotency_key is null
     or p_idempotency_key !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     or jsonb_typeof(p_rows) <> 'array'
     or jsonb_array_length(p_rows) not between 1 and 100 then
    raise exception 'BATCH_INVALID' using errcode = '22023';
  end if;
  for v_row in select value from jsonb_array_elements(p_rows) loop
    if jsonb_typeof(v_row) <> 'object'
       or v_row - array[
         'project_id','first_work_date','employee_code','recruiter_id','labor_type','collaborator_id',
         'display_name','worker_details','general_note','payment','employment'
       ] <> '{}'::jsonb
       or ((v_row ? 'collaborator_id') and jsonb_typeof(v_row->'collaborator_id') not in ('string','null')) then
      raise exception 'BATCH_INVALID' using errcode = '22023';
    end if;
    if v_row ? 'payment'
       and coalesce(v_row->'payment'->>'state', 'omitted') <> 'omitted'
       and not (
         v_row->'payment'->>'state' = 'provided'
         and nullif(btrim(v_row->'payment'->>'account_number', v_trim_chars), '') is null
         and nullif(btrim(v_row->'payment'->>'bank_name', v_trim_chars), '') is null
         and nullif(btrim(v_row->'payment'->>'account_holder_name', v_trim_chars), '') is null
         and nullif(btrim(v_row->'payment'->>'bank_id'), '') is null
       ) then
      v_has_payment := true;
    end if;
    if coalesce(v_row->'employment'->>'initial_status', '') = 'OFF' then
      v_has_status := true;
    end if;
  end loop;

  select count(*)::int into v_count
    from jsonb_array_elements(p_rows) as e(value)
   where public.direct_entry_create_authority(
           p_auth_subject, p_app_user_id, e.value->>'project_id',
           case when coalesce(e.value->>'first_work_date','') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
             then (e.value->>'first_work_date')::date end
         ) <> 'manager';

  if v_has_status and v_count > 0 then
    perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

    select coalesce(u.authz_managed, false)
      into v_authz_managed
      from public.direct_entry_app_users u
     where u.app_user_id = p_app_user_id;

    if not coalesce(v_authz_managed, false) or not (
      public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'employment_status.apply', 'ALL', null)
      or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'employment_status.apply', 'OWN', null)
    ) then
      raise exception 'capability denied' using errcode = '42501';
    end if;
  end if;

  v_hash := public.direct_entry_payload_hash(jsonb_build_object(
    'contract_version', p_contract_version, 'rows', p_rows
  ));
  v_prior := public.direct_entry_idempotency_begin(
    p_app_user_id, 'full_profile_batch_create', p_idempotency_key, v_hash
  );
  if v_prior is not null then
    return v_prior || jsonb_build_object('replayed', true);
  end if;

  -- Tier 2a: pre-lock all distinct normalized CCCDs in ascending order to prevent [B,A] vs [A,B] deadlocks
  perform public.worker_identity__internal_lock_cccds(
    (
      select pg_catalog.array_agg(r.value->'worker_details'->'national_id'->>'value')
        from pg_catalog.jsonb_array_elements(p_rows) as r(value)
       where jsonb_typeof(r.value) = 'object'
         and jsonb_typeof(r.value->'worker_details') = 'object'
         and jsonb_typeof(r.value->'worker_details'->'national_id') = 'object'
         and r.value->'worker_details'->'national_id'->>'state' = 'provided'
         and jsonb_typeof(r.value->'worker_details'->'national_id'->'value') = 'string'
    )
  );

  insert into public.direct_entry_submissions (submission_id, created_by_user_id)
    values (v_submission_id, p_app_user_id);
  v_reason_id := null;

  for v_row in select value from jsonb_array_elements(p_rows) loop
    if v_row ? 'worker_details' and jsonb_typeof(v_row->'worker_details') <> 'object' then
      raise exception 'BATCH_INVALID' using errcode = '22023';
    end if;
    v_worker_input := coalesce(v_row->'worker_details', '{}'::jsonb);
    if v_worker_input - array[
      'gender','date_of_birth','national_id','national_id_issued_at',
      'national_id_issued_place','address','phone'
    ] <> '{}'::jsonb then
      raise exception 'BATCH_INVALID' using errcode = '22023';
    end if;

    v_project_id := v_row->>'project_id';
    v_recruiter_id := case
      when coalesce(v_row->>'recruiter_id','') ~*
        '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      then (v_row->>'recruiter_id')::uuid else null end;
    v_employee_code := v_row->>'employee_code';
    v_labor_type := v_row->>'labor_type';
    v_display_name := v_row->>'display_name';
    begin
      if coalesce(v_row->>'first_work_date','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
        raise exception 'invalid date';
      end if;
      v_first_work_date := (v_row->>'first_work_date')::date;
      if to_char(v_first_work_date, 'YYYY-MM-DD') <> v_row->>'first_work_date' then
        raise exception 'invalid date';
      end if;
    exception when others then
      raise exception 'PROFILE_DATE_INVALID' using errcode = '22023';
    end;

    if v_project_id is null or v_project_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
       or not exists (
         select 1 from public.direct_entry_projects p
          where p.project_id = v_project_id and p.active
       ) then
      raise exception 'PROJECT_NOT_ACTIVE' using errcode = '22023';
    end if;
    if v_recruiter_id is null or not exists (
      select 1 from public.recruiters r
       where r.recruiter_id = v_recruiter_id and r.active
    ) then
      raise exception 'RECRUITER_NOT_ACTIVE' using errcode = '22023';
    end if;
    if v_employee_code is null then
      raise exception 'BATCH_INVALID' using errcode = '22023';
    elsif v_employee_code ~ '^hrp-[0-9]{4}-[0-9]+$'
       and v_employee_code !~ '^hrp-[0-9]{4}-[0-9]{6}$' then
      raise exception 'EMPLOYEE_CODE_LEGACY_QUARANTINE' using errcode = '22023';
    elsif v_employee_code !~ '^hrp-[0-9]{4}-[0-9]{6}$' then
      raise exception 'BATCH_INVALID' using errcode = '22023';
    elsif substring(v_employee_code from 5 for 4) <> to_char(v_first_work_date, 'YYYY') then
      raise exception 'EMPLOYEE_CODE_YEAR' using errcode = '22023';
    end if;
    if v_employee_code = any(v_codes) then
      raise exception 'EMPLOYEE_CODE_DUPLICATE' using errcode = '22023';
    end if;
    v_codes := array_append(v_codes, v_employee_code);

    if p_contract_version = 'worker-profile/1.2' then
      if v_row ? 'display_name'
         and jsonb_typeof(v_row->'display_name') not in ('string', 'null') then
        raise exception 'BATCH_INVALID' using errcode = '22023';
      end if;
      v_display_name := coalesce(btrim(v_display_name, v_trim_chars), '');
      if length(v_display_name) > 256
         or coalesce(v_worker_input->'national_id'->>'state', '') <> 'provided'
         or coalesce(v_worker_input->'national_id'->>'value', '') !~ '^[0-9]{12}$'
         or v_worker_input->'national_id'->>'value' = '000000000000'
         or coalesce(v_row->'employment'->>'initial_status', 'ON') = 'OFF'
         or (v_labor_type is not null and not public.direct_entry_is_active_labor_type(v_labor_type)) then
        raise exception 'BATCH_INVALID' using errcode = '22023';
      end if;
    elsif v_display_name is null or length(btrim(v_display_name)) not between 1 and 256
       or (v_labor_type is not null and not public.direct_entry_is_active_labor_type(v_labor_type)) then
      raise exception 'BATCH_INVALID' using errcode = '22023';
    end if;
    v_worker_details := jsonb_build_object(
      'display_name', v_display_name,
      'gender', coalesce(v_worker_input->'gender', '{"state":"omitted"}'::jsonb),
      'date_of_birth', coalesce(v_worker_input->'date_of_birth', '{"state":"omitted"}'::jsonb),
      'national_id', coalesce(v_worker_input->'national_id', '{"state":"omitted"}'::jsonb),
      'national_id_issued_at', coalesce(v_worker_input->'national_id_issued_at', '{"state":"omitted"}'::jsonb),
      'national_id_issued_place', '{"state":"provided","value":"Bộ Công An"}'::jsonb,
      'address', coalesce(v_worker_input->'address', '{"state":"omitted"}'::jsonb),
      'phone', coalesce(v_worker_input->'phone', '{"state":"omitted"}'::jsonb)
    );
    if not public.direct_entry_valid_worker_details(v_worker_details) then
      raise exception 'BATCH_INVALID' using errcode = '22023';
    end if;
    v_national_id := case
      when v_worker_details->'national_id'->>'state' = 'provided'
      then v_worker_details->'national_id'->>'value'
      else null
    end;
    if v_national_id is not null then
      v_national_ids := array_append(v_national_ids, v_national_id);
    end if;

    select rs.provider_type, rs.team_id, rs.vendor_id
      into v_provider_type, v_team_id, v_vendor_id
      from public.direct_entry__internal_resolve_recruiter_source(
        v_recruiter_id, '22023', 'RECRUITER_MEMBERSHIP_INVALID', 'RECRUITER_MEMBERSHIP_INVALID'
      ) rs;
    v_collaborator_id := public.direct_entry_resolve_entry_collaborator_id(
      case when jsonb_typeof(v_row->'collaborator_id') = 'string' then v_row->>'collaborator_id' else null end,
      v_provider_type,
      true
    );

    v_note := coalesce(v_row->'general_note', '{"state":"omitted"}'::jsonb);
    if jsonb_typeof(v_note) <> 'object'
       or v_note - array['state','value'] <> '{}'::jsonb
       or not (v_note ? 'state') then
      raise exception 'BATCH_INVALID' using errcode = '22023';
    end if;
    v_state := v_note->>'state';
    if v_state = 'provided' then
      v_general_note := v_note->>'value';
      if jsonb_typeof(v_note->'value') <> 'string'
         or not (v_note ? 'value')
         or length(btrim(v_general_note)) not between 1 and 4000 then
        raise exception 'GENERAL_NOTE_TOO_LONG' using errcode = '22023';
      end if;
    elsif v_state = 'omitted' then
      if v_note ? 'value' then
        raise exception 'BATCH_INVALID' using errcode = '22023';
      end if;
      v_general_note := null;
    else
      raise exception 'BATCH_INVALID' using errcode = '22023';
    end if;

    v_payment := nullif(v_row->'payment', 'null'::jsonb);
    v_payment_state := null;
    v_account_number := null;
    v_bank_id := null;
    v_bank_name := null;
    v_account_holder_name := null;
    if v_payment is not null then
      if jsonb_typeof(v_payment) <> 'object'
         or v_payment - array['state','account_number','bank_id','bank_name','account_holder_name'] <> '{}'::jsonb
         or not (v_payment ? 'state') then
        raise exception 'PAYMENT_DETAILS_INVALID' using errcode = '22023';
      end if;
      v_payment_state := v_payment->>'state';
      if v_payment_state not in ('omitted','unknown','intentionally_blank','provided') then
        raise exception 'PAYMENT_DETAILS_INVALID' using errcode = '22023';
      end if;
      v_account_number := nullif(btrim(v_payment->>'account_number', v_trim_chars), '');
      v_bank_id := nullif(btrim(v_payment->>'bank_id'), '');
      v_bank_name := nullif(btrim(v_payment->>'bank_name', v_trim_chars), '');
      v_account_holder_name := nullif(
        btrim(v_payment->>'account_holder_name', v_trim_chars), ''
      );
      if (v_payment ? 'account_number' and jsonb_typeof(v_payment->'account_number') not in ('string','null'))
         or (v_payment ? 'bank_id' and jsonb_typeof(v_payment->'bank_id') not in ('string','null'))
         or (v_payment ? 'bank_name' and jsonb_typeof(v_payment->'bank_name') not in ('string','null'))
         or (v_payment ? 'account_holder_name' and jsonb_typeof(v_payment->'account_holder_name') not in ('string','null'))
         or (v_account_number is not null and (length(v_account_number) not between 1 and 64
           or v_account_number ~ '[[:cntrl:]]'))
         or (v_bank_name is not null and (length(v_bank_name) not between 1 and 256
           or v_bank_name ~ '[[:cntrl:]]'))
         or (v_account_holder_name is not null and
           (length(v_account_holder_name) not between 1 and 256
             or v_account_holder_name ~ '[[:cntrl:]]'))
         or (v_bank_id is not null and
           v_bank_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$') then
        raise exception 'PAYMENT_DETAILS_INVALID' using errcode = '22023';
      end if;
      if v_bank_id is not null and not exists (
        select 1 from public.direct_entry_banks b
         where b.bank_id = v_bank_id and b.active
      ) then
        raise exception 'BANK_NOT_ACTIVE' using errcode = '22023';
      end if;
      if v_payment_state <> 'provided' then
        if v_account_number is not null or v_bank_id is not null or v_bank_name is not null
           or v_account_holder_name is not null then
          raise exception 'PAYMENT_DETAILS_INVALID' using errcode = '22023';
        end if;
      elsif v_account_number is null and v_bank_name is null and v_account_holder_name is null then
        if v_bank_id is not null then
          raise exception 'PAYMENT_DETAILS_INVALID' using errcode = '22023';
        end if;
        v_payment_state := 'omitted';
      end if;
    end if;

    v_employment := nullif(v_row->'employment', 'null'::jsonb);
    v_status := null;
    v_leave_date := null;
    v_leave_reason_text := null;
    if v_employment is not null then
      if jsonb_typeof(v_employment) <> 'object'
         or v_employment - array['initial_status','leave_date','leave_reason_text'] <> '{}'::jsonb
         or not (v_employment ? 'initial_status') then
        raise exception 'BATCH_INVALID' using errcode = '22023';
      end if;
      v_status := v_employment->>'initial_status';
      if v_status not in ('UNCONFIRMED','ON','OFF') then
        raise exception 'BATCH_INVALID' using errcode = '22023';
      end if;
      if v_status = 'OFF' then
        begin
          if coalesce(v_employment->>'leave_date','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
            raise exception 'invalid date';
          end if;
          v_leave_date := (v_employment->>'leave_date')::date;
          if to_char(v_leave_date, 'YYYY-MM-DD') <> v_employment->>'leave_date' then
            raise exception 'invalid date';
          end if;
        exception when others then
          raise exception 'OFF_REQUIRES_DATE_AND_REASON' using errcode = '22023';
        end;
        v_leave_reason_text := v_employment->>'leave_reason_text';
        if v_leave_date < v_first_work_date or v_leave_date > v_auth_date
           or v_leave_reason_text is null
           or length(btrim(v_leave_reason_text)) not between 1 and 4000 then
          raise exception 'OFF_REQUIRES_DATE_AND_REASON' using errcode = '22023';
        end if;
      elsif v_employment ? 'leave_date' or v_employment ? 'leave_reason_text' then
        raise exception 'BATCH_INVALID' using errcode = '22023';
      end if;
    end if;

    perform public.worker_identity__internal_assert_no_duplicate_episode(
      null,
      v_project_id,
      v_first_work_date,
      null,
      v_submission_id,
      case
        when coalesce(v_worker_details->'national_id'->>'state', 'omitted') = 'provided'
          then public.worker_identity_normalize_cccd_12(v_worker_details->'national_id'->>'value')
        else null
      end
    );
    v_worker_id := public.worker_identity__internal_link_entry(
      null, null, v_worker_details, p_app_user_id, 'INTAKE_CREATE', true
    );

    insert into public.direct_entry_candidates default values
      returning candidate_id into v_candidate_id;
    insert into public.direct_entries (
      submission_id, candidate_id, created_by_user_id, project_id, first_work_date,
      employee_code, worker_details, recruiter_id, team_id, provider_type, vendor_id, collaborator_id, labor_type,
      general_note, worker_id
    ) values (
      v_submission_id, v_candidate_id, p_app_user_id, v_project_id, v_first_work_date,
      v_employee_code, v_worker_details, v_recruiter_id, v_team_id, v_provider_type, v_vendor_id, v_collaborator_id,
      v_labor_type, v_general_note, v_worker_id
    ) returning entry_id into v_entry_id;

    if v_worker_id is not null then
      perform public.worker_identity__internal_register_entry_alias(
        v_worker_id, v_entry_id, v_employee_code
      );
    end if;

    insert into public.direct_entry_employment_status_events (
      entry_id, status, effective_date, version, actor_user_id, reason_id
    ) values (
      v_entry_id, case when v_status = 'UNCONFIRMED' then 'UNCONFIRMED' else 'ON' end, v_first_work_date, 1, p_app_user_id, v_reason_id
    );
    if v_status = 'OFF' then
      insert into public.direct_entry_employment_status_events (
        entry_id, status, effective_date, leave_date, leave_reason_text,
        version, actor_user_id, reason_id
      ) values (
        v_entry_id, v_status,
        case when v_status = 'OFF' then v_leave_date else v_first_work_date end,
        v_leave_date, v_leave_reason_text, 2, p_app_user_id, v_reason_id
      );
    end if;
    if v_payment_state is not null and v_payment_state <> 'omitted' then
      insert into public.direct_entry_payments (
        entry_id, state, account_number, bank_id, bank_name, account_holder_name
      ) values (
        v_entry_id, v_payment_state, v_account_number, v_bank_id, v_bank_name, v_account_holder_name
      );
    end if;

    v_revision_id := public.direct_entry_write_revision(
      v_entry_id, p_app_user_id, v_reason_id, null,
      public.direct_entry_entry_snapshot(v_entry_id), 1
    );
    insert into public.direct_entry_audit_events (
      auth_subject, app_user_id, action, capability, resource_ref,
      scope_kind, outcome, reason_id, revision_id, changed_fields
    ) values (
      p_auth_subject, p_app_user_id, 'entry_create', 'entry_create',
      v_entry_id::text, 'own', 'APPLIED', v_reason_id, v_revision_id,
      array['entry_created','worker_details','general_note']
        || case when v_payment_state is not null and v_payment_state <> 'omitted'
             then array['payment']::text[] else '{}'::text[] end
        || case when v_status is not null
             then array['employment_status']::text[] else '{}'::text[] end
    );
    if p_contract_version = 'worker-profile/1.2' and v_national_id is not null then
      insert into public.direct_entry_cccd_reconciliations (
        entry_id, candidate_id, status, entered_national_id
      ) values (
        v_entry_id, v_candidate_id, 'PENDING', v_national_id
      )
      on conflict (entry_id) do update
        set entered_national_id = excluded.entered_national_id,
            updated_at = clock_timestamp();
    end if;
    v_entry_ids := v_entry_ids || jsonb_build_array(v_entry_id);
  end loop;

  v_submission_revision_id := public.direct_entry_write_submission_revision(
    v_submission_id, p_app_user_id, v_reason_id, null,
    jsonb_build_object('state','DRAFT','version',1,'entry_count',jsonb_array_length(p_rows)), 1
  );
  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref,
    scope_kind, outcome, reason_id, submission_revision_id, changed_fields
  ) values (
    p_auth_subject, p_app_user_id, 'full_profile_batch_create', 'entry_create',
    v_submission_id::text, 'own', 'APPLIED', v_reason_id,
    v_submission_revision_id, array['submission_created','entries_created']
  );
  v_result := jsonb_build_object(
    'submission_id', v_submission_id,
    'state', 'DRAFT',
    'version', 1,
    'entry_ids', v_entry_ids,
    'replayed', false
  );
  perform public.direct_entry_idempotency_finish(
    p_app_user_id, 'full_profile_batch_create', p_idempotency_key, v_result
  );
  return v_result;
end;
$function$;

revoke all on function public.direct_entry_create_full_profile_batch(uuid, uuid, text, jsonb, text)
  from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_create_full_profile_batch(uuid, uuid, text, jsonb, text)
  to service_role;

-- C.2(b) direct_entry_create_batch (legacy batch & Excel Paste)
create or replace function public.direct_entry_create_batch(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_rows jsonb,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_row jsonb;
  v_submission_id uuid := gen_random_uuid();
  v_candidate_id uuid;
  v_entry_id uuid;
  v_recruiter_id uuid;
  v_project_id text;
  v_first_work_date date;
  v_employee_code text;
  v_worker_details jsonb;
  v_labor_type text;
  v_provider_type text;
  v_team_id uuid;
  v_vendor_id text;
  v_collaborator_id text;
  v_worker_id uuid;
  v_scope text;
  v_count integer;
  v_reason_id uuid;
  v_submission_revision_id uuid;
  v_prior jsonb;
  v_result jsonb;
  v_entry_ids jsonb := '[]'::jsonb;
begin
  if p_idempotency_key is null or length(p_idempotency_key) not between 1 and 128
     or jsonb_typeof(p_rows) <> 'array'
     or jsonb_array_length(p_rows) not between 1 and 100 then
    raise exception 'invalid batch input' using errcode = '22023';
  end if;
  select count(*)::int into v_count
    from jsonb_array_elements(p_rows) as e(value)
   where public.direct_entry_create_authority(
           p_auth_subject, p_app_user_id, e.value->>'project_id',
           case when coalesce(e.value->>'first_work_date','') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
             then (e.value->>'first_work_date')::date end
         ) <> 'manager';
  v_prior := public.direct_entry_idempotency_begin(
    p_app_user_id, 'batch_create', p_idempotency_key,
    public.direct_entry_payload_hash(p_rows)
  );
  if v_prior is not null then return v_prior; end if;

  -- Tier 2a: pre-lock all distinct normalized CCCDs in ascending order to prevent [B,A] vs [A,B] deadlocks
  perform public.worker_identity__internal_lock_cccds(
    (
      select pg_catalog.array_agg(r.value->'worker_details'->'national_id'->>'value')
        from pg_catalog.jsonb_array_elements(p_rows) as r(value)
       where jsonb_typeof(r.value) = 'object'
         and jsonb_typeof(r.value->'worker_details') = 'object'
         and jsonb_typeof(r.value->'worker_details'->'national_id') = 'object'
         and r.value->'worker_details'->'national_id'->>'state' = 'provided'
         and jsonb_typeof(r.value->'worker_details'->'national_id'->'value') = 'string'
    )
  );

  insert into public.direct_entry_submissions (submission_id, created_by_user_id)
    values (v_submission_id, p_app_user_id);
  v_reason_id := null;
  for v_row in select value from jsonb_array_elements(p_rows) loop
    if (v_row - array['project_id','first_work_date','employee_code','worker_details','recruiter_id','labor_type','collaborator_id'])
       <> '{}'::jsonb
       or ((v_row ? 'collaborator_id') and jsonb_typeof(v_row->'collaborator_id') not in ('string','null')) then
      raise exception 'unsupported batch field' using errcode = '22023';
    end if;
    v_project_id := v_row->>'project_id';
    v_first_work_date := (v_row->>'first_work_date')::date;
    v_employee_code := v_row->>'employee_code';
    v_worker_details := v_row->'worker_details';
    v_recruiter_id := (v_row->>'recruiter_id')::uuid;
    v_labor_type := v_row->>'labor_type';
    if public.direct_entry_contains_authority(v_worker_details) then
      raise exception 'client authority field forbidden' using errcode = '22023';
    end if;
    if v_project_id is null or v_first_work_date is null or v_employee_code is null
       or jsonb_typeof(v_worker_details) <> 'object'
       or v_recruiter_id is null or (v_labor_type is not null and not public.direct_entry_is_active_labor_type(v_labor_type)) then
      raise exception 'incomplete batch row' using errcode = '22023';
    end if;
    select rs.provider_type, rs.team_id, rs.vendor_id
      into v_provider_type, v_team_id, v_vendor_id
      from public.direct_entry__internal_resolve_recruiter_source(
        v_recruiter_id, '42501', 'recruiter provider membership denied', 'recruiter team membership denied'
      ) rs;
    v_collaborator_id := public.direct_entry_resolve_entry_collaborator_id(
      case when jsonb_typeof(v_row->'collaborator_id') = 'string' then v_row->>'collaborator_id' else null end,
      v_provider_type,
      true
    );
    perform public.worker_identity__internal_assert_no_duplicate_episode(
      null,
      v_project_id,
      v_first_work_date,
      null,
      v_submission_id,
      case
        when coalesce(v_worker_details->'national_id'->>'state', 'omitted') = 'provided'
          then public.worker_identity_normalize_cccd_12(v_worker_details->'national_id'->>'value')
        else null
      end
    );
    v_worker_id := public.worker_identity__internal_link_entry(
      null, null, v_worker_details, p_app_user_id, 'INTAKE_CREATE', true
    );
    insert into public.direct_entry_candidates default values returning candidate_id into v_candidate_id;
    insert into public.direct_entries (
      submission_id, candidate_id, created_by_user_id, project_id, first_work_date,
      employee_code, worker_details, recruiter_id, team_id, provider_type, vendor_id, collaborator_id, labor_type,
      worker_id
    ) values (
      v_submission_id, v_candidate_id, p_app_user_id, v_project_id, v_first_work_date,
      v_employee_code, v_worker_details, v_recruiter_id, v_team_id, v_provider_type, v_vendor_id, v_collaborator_id, v_labor_type,
      v_worker_id
    ) returning entry_id into v_entry_id;
    if v_worker_id is not null then
      perform public.worker_identity__internal_register_entry_alias(
        v_worker_id, v_entry_id, v_employee_code
      );
    end if;
    insert into public.direct_entry_employment_status_events (
      entry_id, status, effective_date, version, actor_user_id, reason_id
    ) values (
      v_entry_id, 'ON', v_first_work_date, 1, p_app_user_id, v_reason_id
    );
    perform public.direct_entry_write_revision(
      v_entry_id, p_app_user_id, v_reason_id, null,
      public.direct_entry_entry_snapshot(v_entry_id), 1
    );
    insert into public.direct_entry_audit_events (
      auth_subject, app_user_id, action, capability, resource_ref,
      scope_kind, outcome, reason_id, changed_fields
    ) values (
      p_auth_subject, p_app_user_id, 'entry_create', 'entry_create', v_entry_id::text,
      'own', 'APPLIED', v_reason_id, array['entry_created']
    );
    v_entry_ids := v_entry_ids || jsonb_build_array(v_entry_id);
  end loop;
  v_submission_revision_id := public.direct_entry_write_submission_revision(
    v_submission_id, p_app_user_id, v_reason_id, null,
    jsonb_build_object('state','DRAFT','version',1,'entry_count',jsonb_array_length(p_rows)), 1
  );
  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref,
    scope_kind, outcome, reason_id, submission_revision_id, changed_fields
  ) values (
    p_auth_subject, p_app_user_id, 'batch_create', 'entry_create',
    v_submission_id::text, 'own', 'APPLIED', v_reason_id,
    v_submission_revision_id, array['submission_created','entries_created']
  );
  v_result := jsonb_build_object(
    'submission_id', v_submission_id, 'state', 'DRAFT', 'version', 1, 'entry_ids', v_entry_ids
  );
  perform public.direct_entry_idempotency_finish(
    p_app_user_id, 'batch_create', p_idempotency_key, v_result
  );
  return v_result;
end;
$function$;

revoke all on function public.direct_entry_create_batch(uuid, uuid, jsonb, text)
  from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_create_batch(uuid, uuid, jsonb, text)
  to service_role;

-- C.2(c) direct_entry_create_draft_row & direct_entry_update_draft_row (internal, revoked)
create or replace function public.direct_entry_create_draft_row(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_submission_id uuid,
  p_expected_submission_version integer,
  p_row jsonb,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_submission public.direct_entry_submissions%rowtype;
  v_entry_id uuid;
  v_candidate_id uuid;
  v_recruiter_id uuid;
  v_new_recruiter_id uuid;
  v_new_work_date date;
  v_team_id uuid;
  v_provider_type text;
  v_vendor_id text;
  v_collaborator_id text;
  v_worker_id uuid;
  v_project_id text;
  v_first_work_date date;
  v_employee_code text;
  v_worker_details jsonb;
  v_labor_type text;
  v_count integer;
  v_scope text;
  v_reason_id uuid;
  v_submission_revision_id uuid;
  v_prior jsonb;
  v_result jsonb;
begin
  if p_idempotency_key is null or length(p_idempotency_key) not between 1 and 128
     or jsonb_typeof(p_row) <> 'object'
     or (p_row - array['project_id','first_work_date','employee_code','worker_details','recruiter_id','labor_type','collaborator_id'])
        <> '{}'::jsonb
     or ((p_row ? 'collaborator_id') and jsonb_typeof(p_row->'collaborator_id') not in ('string','null')) then
    raise exception 'invalid draft row input' using errcode = '22023';
  end if;
  select * into v_submission
    from public.direct_entry_submissions
   where submission_id = p_submission_id;
  if not found or v_submission.created_by_user_id <> p_app_user_id then
    raise exception 'draft submission scope denied' using errcode = '42501';
  end if;
  v_prior := public.direct_entry_idempotency_begin(
    p_app_user_id, 'draft_row_create', p_idempotency_key,
    public.direct_entry_payload_hash(jsonb_build_object(
      'submission_id', p_submission_id, 'expected_version', p_expected_submission_version,
      'row', p_row
    ))
  );
  if v_prior is not null then return v_prior; end if;

  -- Tier 2a: pre-lock incoming CCCD BEFORE Tier 4b submission row lock
  if jsonb_typeof(p_row->'worker_details') = 'object'
     and jsonb_typeof(p_row->'worker_details'->'national_id') = 'object'
     and p_row->'worker_details'->'national_id'->>'state' = 'provided'
     and jsonb_typeof(p_row->'worker_details'->'national_id'->'value') = 'string' then
    perform public.worker_identity__internal_lock_cccds(
      array[p_row->'worker_details'->'national_id'->>'value']
    );
  end if;

  select * into v_submission
    from public.direct_entry_submissions
   where submission_id = p_submission_id
   for update;
  if not found or v_submission.created_by_user_id <> p_app_user_id
     or v_submission.state <> 'DRAFT' then
    raise exception 'draft submission denied' using errcode = '42501';
  end if;
  if p_expected_submission_version is null or p_expected_submission_version <> v_submission.version then
    raise exception 'submission version conflict' using errcode = 'PT409';
  end if;
  v_project_id := p_row->>'project_id';
  v_first_work_date := (p_row->>'first_work_date')::date;
  v_employee_code := p_row->>'employee_code';
  v_worker_details := p_row->'worker_details';
  v_recruiter_id := (p_row->>'recruiter_id')::uuid;
  v_labor_type := p_row->>'labor_type';
  if public.direct_entry_contains_authority(v_worker_details) then
    raise exception 'client authority field forbidden' using errcode = '22023';
  end if;
  if v_project_id is null or v_first_work_date is null or v_employee_code is null
     or jsonb_typeof(v_worker_details) <> 'object'
     or v_recruiter_id is null or (v_labor_type is not null and not public.direct_entry_is_active_labor_type(v_labor_type)) then
    raise exception 'incomplete draft row' using errcode = '22023';
  end if;
  perform public.direct_entry_create_authority(
    p_auth_subject, p_app_user_id, v_project_id, v_first_work_date
  );
  select rs.provider_type, rs.team_id, rs.vendor_id
    into v_provider_type, v_team_id, v_vendor_id
    from public.direct_entry__internal_resolve_recruiter_source(
      v_recruiter_id, '42501', 'recruiter provider membership denied', 'recruiter team membership denied'
    ) rs;
  v_collaborator_id := public.direct_entry_resolve_entry_collaborator_id(
    case when jsonb_typeof(p_row->'collaborator_id') = 'string' then p_row->>'collaborator_id' else null end,
    v_provider_type,
    true
  );
  perform public.worker_identity__internal_assert_no_duplicate_episode(
    null,
    v_project_id,
    v_first_work_date,
    null,
    p_submission_id,
    case
      when coalesce(v_worker_details->'national_id'->>'state', 'omitted') = 'provided'
        then public.worker_identity_normalize_cccd_12(v_worker_details->'national_id'->>'value')
      else null
    end
  );
  v_worker_id := public.worker_identity__internal_link_entry(
    null, null, v_worker_details, p_app_user_id, 'INTAKE_CREATE', true
  );
  insert into public.direct_entry_candidates default values returning candidate_id into v_candidate_id;
  insert into public.direct_entries (
    submission_id, candidate_id, created_by_user_id, project_id, first_work_date,
    employee_code, worker_details, recruiter_id, team_id, provider_type, vendor_id, collaborator_id, labor_type,
    worker_id
  ) values (
    p_submission_id, v_candidate_id, p_app_user_id, v_project_id, v_first_work_date,
    v_employee_code, v_worker_details, v_recruiter_id, v_team_id, v_provider_type, v_vendor_id, v_collaborator_id, v_labor_type,
    v_worker_id
  ) returning entry_id into v_entry_id;
  if v_worker_id is not null then
    perform public.worker_identity__internal_register_entry_alias(
      v_worker_id, v_entry_id, v_employee_code
    );
  end if;
  update public.direct_entry_submissions
     set version = version + 1
   where submission_id = p_submission_id;
  v_reason_id := null;
  insert into public.direct_entry_employment_status_events (
    entry_id, status, effective_date, version, actor_user_id, reason_id
  ) values (
    v_entry_id, 'ON', v_first_work_date, 1, p_app_user_id, v_reason_id
  );
  perform public.direct_entry_write_revision(
    v_entry_id, p_app_user_id, v_reason_id, null,
    public.direct_entry_entry_snapshot(v_entry_id), 1
  );
  v_submission_revision_id := public.direct_entry_write_submission_revision(
    p_submission_id, p_app_user_id, v_reason_id,
    jsonb_build_object('state','DRAFT','version',v_submission.version,'entry_count',
      (select count(*) - 1 from public.direct_entries
        where submission_id=p_submission_id and deleted_at is null)),
    jsonb_build_object('state','DRAFT','version',v_submission.version + 1,'entry_count',
      (select count(*) from public.direct_entries where submission_id=p_submission_id)),
    v_submission.version + 1
  );
  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref,
    scope_kind, outcome, reason_id, revision_id, submission_revision_id, changed_fields
  ) values (
    p_auth_subject, p_app_user_id, 'draft_row_create', 'entry_create',
    v_entry_id::text, 'own', 'APPLIED', v_reason_id,
    (select revision_id from public.direct_entry_revisions where entry_id=v_entry_id and version=1),
    v_submission_revision_id, array['entry_created']
  );
  v_result := jsonb_build_object(
    'entry_id', v_entry_id, 'candidate_id', v_candidate_id,
    'submission_id', p_submission_id, 'version', 1,
    'submission_version', v_submission.version + 1
  );
  perform public.direct_entry_idempotency_finish(
    p_app_user_id, 'draft_row_create', p_idempotency_key, v_result
  );
  return v_result;
end;
$function$;

revoke all on function public.direct_entry_create_draft_row(uuid, uuid, uuid, integer, jsonb, text)
  from public, anon, authenticated, service_role;

create or replace function public.direct_entry_update_draft_row(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_entry_id uuid,
  p_expected_version integer,
  p_patch jsonb,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_entry public.direct_entries%rowtype;
  v_submission public.direct_entry_submissions%rowtype;
  v_before jsonb;
  v_after jsonb;
  v_patch_fields text[];
  v_scope text;
  v_reason_id uuid;
  v_revision_id uuid;
  v_submission_revision_id uuid;
  v_prior jsonb;
  v_result jsonb;
  v_new_recruiter_id uuid;
  v_new_work_date date;
  v_provider text;
  v_team uuid;
  v_vendor_id text;
  v_new_collaborator_id text;
  v_candidate_collaborator_id text;
  v_next_worker_details jsonb;
  v_next_worker_id uuid;
  v_cur_cccd text;
  v_next_cccd text;
  v_peek_entry_cccd text := null;
  v_peek_wp_cccd text := null;
  v_patch_cccd text := null;
  v_peek_worker_id uuid := null;
  v_peek_canon_worker_id uuid := null;
  v_nid_changed boolean := false;
  v_count integer;
begin
  if p_idempotency_key is null or length(p_idempotency_key) not between 1 and 128
     or p_patch is null or jsonb_typeof(p_patch) <> 'object' or p_patch = '{}'::jsonb
     or public.direct_entry_contains_authority(p_patch)
     or exists (
       select 1 from jsonb_object_keys(p_patch) as patch_key(key)
        where patch_key.key not in (
          'project_id', 'first_work_date', 'employee_code', 'worker_details',
          'recruiter_id', 'labor_type', 'collaborator_id', 'general_note', 'payment'
        )
     )
     or ((p_patch ? 'collaborator_id') and jsonb_typeof(p_patch->'collaborator_id') not in ('string', 'null')) then
    raise exception 'invalid draft patch' using errcode = '22023';
  end if;
  if p_patch ? 'general_note' and jsonb_typeof(p_patch->'general_note') <> 'null'
     and (jsonb_typeof(p_patch->'general_note') <> 'string'
          or length(p_patch->>'general_note') > 4000
          or btrim(p_patch->>'general_note') = '') then
    raise exception 'invalid draft general note' using errcode = '22023';
  end if;
  if p_patch ? 'payment' then
    if jsonb_typeof(p_patch->'payment') <> 'object'
       or exists (
         select 1 from jsonb_object_keys(p_patch->'payment') as payment_key(key)
          where payment_key.key not in ('state','account_number','bank_name','account_holder_name')
       )
       or not (p_patch->'payment' ? 'state')
       or (p_patch->'payment' ? 'account_number' and
           jsonb_typeof(p_patch->'payment'->'account_number') not in ('string','null'))
       or (p_patch->'payment' ? 'bank_name' and
           jsonb_typeof(p_patch->'payment'->'bank_name') not in ('string','null'))
       or (p_patch->'payment' ? 'account_holder_name' and
           jsonb_typeof(p_patch->'payment'->'account_holder_name') not in ('string','null'))
       or p_patch->'payment'->>'state' not in ('provided','unknown','intentionally_blank','omitted') then
      raise exception 'invalid draft payment text' using errcode = '22023';
    end if;
    if p_patch->'payment'->>'state' = 'provided' then
      if (p_patch->'payment'->>'account_number' is not null and
          (length(p_patch->'payment'->>'account_number') > 64 or
           p_patch->'payment'->>'account_number' ~ '[[:cntrl:]]')) or
         (p_patch->'payment'->>'bank_name' is not null and
          (length(p_patch->'payment'->>'bank_name') > 256 or
           p_patch->'payment'->>'bank_name' ~ '[[:cntrl:]]')) or
         (p_patch->'payment'->>'account_holder_name' is not null and
          (length(p_patch->'payment'->>'account_holder_name') > 256 or
           p_patch->'payment'->>'account_holder_name' ~ '[[:cntrl:]]')) or
         (nullif(btrim(p_patch->'payment'->>'account_number'), '') is null and
          nullif(btrim(p_patch->'payment'->>'bank_name'), '') is null and
          nullif(btrim(p_patch->'payment'->>'account_holder_name'), '') is null) then
        raise exception 'invalid draft payment text' using errcode = '22023';
      end if;
    elsif coalesce(p_patch->'payment'->'account_number' <> 'null'::jsonb, false) or
          coalesce(p_patch->'payment'->'bank_name' <> 'null'::jsonb, false) or
          coalesce(p_patch->'payment'->'account_holder_name' <> 'null'::jsonb, false) then
      raise exception 'invalid draft payment text' using errcode = '22023';
    end if;
  end if;
  if p_patch ? 'worker_details' then
    if jsonb_typeof(p_patch->'worker_details') <> 'object'
       or p_patch->'worker_details' = '{}'::jsonb then
      raise exception 'invalid draft worker patch' using errcode = '22023';
    end if;
    if p_patch->'worker_details' ? 'display_name'
       and jsonb_typeof(p_patch->'worker_details'->'display_name') <> 'string' then
      raise exception 'invalid draft worker patch' using errcode = '22023';
    end if;
    if exists (
      select 1 from jsonb_object_keys(p_patch->'worker_details') as worker_key(key)
       where worker_key.key not in (
         'display_name', 'gender', 'date_of_birth', 'national_id',
         'national_id_issued_at', 'national_id_issued_place', 'address', 'phone'
       )
    ) then
      raise exception 'invalid draft worker patch' using errcode = '22023';
    end if;
  end if;
  -- Unlocked peek + scope check BEFORE idempotency and locks
  select * into v_entry from public.direct_entries where entry_id = p_entry_id;
  if not found then
    raise exception 'draft row not found' using errcode = 'P0002';
  end if;
  v_scope := public.direct_entry_resolve_draft_scope(
    p_auth_subject, p_app_user_id, p_entry_id
  );
  if v_scope is null then
    raise exception 'draft scope/capability denied' using errcode = '42501';
  end if;
  v_prior := public.direct_entry_idempotency_begin(
    p_app_user_id, 'draft_row_update', p_idempotency_key,
    public.direct_entry_payload_hash(jsonb_build_object(
      'entry_id', p_entry_id, 'expected_version', p_expected_version, 'patch', p_patch
    ))
  );
  if v_prior is not null then return v_prior; end if;

  -- Tier 2a/2b: pre-lock all CCCDs (entry + linked profile + patch) and null-CCCD profile BEFORE Tier 4b/4c
  v_peek_worker_id := v_entry.worker_id;
  if v_entry.worker_details->'national_id'->>'state' = 'provided' then
    v_peek_entry_cccd := public.worker_identity_normalize_cccd_12(v_entry.worker_details->'national_id'->>'value');
  end if;
  if v_peek_worker_id is not null then
    v_peek_canon_worker_id := public.worker_identity__internal_resolve_canonical_worker_id(v_peek_worker_id);
    if v_peek_canon_worker_id is not null then
      select case when wp.national_id_kind = 'CCCD_12' then wp.national_id_normalized else null end
        into v_peek_wp_cccd
        from public.worker_profiles wp
       where wp.worker_id = v_peek_canon_worker_id;
    end if;
  end if;
  if p_patch ? 'worker_details'
     and jsonb_typeof(p_patch->'worker_details'->'national_id') = 'object'
     and p_patch->'worker_details'->'national_id'->>'state' = 'provided'
     and jsonb_typeof(p_patch->'worker_details'->'national_id'->'value') = 'string' then
    v_patch_cccd := public.worker_identity_normalize_cccd_12(p_patch->'worker_details'->'national_id'->>'value');
  end if;
  perform public.worker_identity__internal_lock_cccds(array[v_peek_entry_cccd, v_peek_wp_cccd, v_patch_cccd]);
  if v_peek_canon_worker_id is not null and v_peek_wp_cccd is null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('worker_identity_profile:' || v_peek_canon_worker_id::text, 0)
    );
  end if;

  -- Tier 4b -> Tier 4c: lock submission BEFORE entry
  select * into v_submission from public.direct_entry_submissions
   where submission_id = v_entry.submission_id for update;
  select * into v_entry from public.direct_entries where entry_id = p_entry_id for update;
  if not found or v_entry.deleted_at is not null then
    raise exception 'draft row not found' using errcode = 'P0002';
  end if;
  if v_submission.state <> 'DRAFT' then
    raise exception 'draft submission is not editable' using errcode = '42501';
  end if;
  if p_expected_version is null or p_expected_version <> v_entry.version
     or v_entry.worker_id is distinct from v_peek_worker_id
     or (case when v_entry.worker_details->'national_id'->>'state' = 'provided'
              then public.worker_identity_normalize_cccd_12(v_entry.worker_details->'national_id'->>'value')
              else null end) is distinct from v_peek_entry_cccd then
    raise exception 'entry version conflict' using errcode = 'PT409';
  end if;
  v_before := public.direct_entry_entry_snapshot(p_entry_id);
  v_new_recruiter_id := case when p_patch ? 'recruiter_id'
    then (p_patch->>'recruiter_id')::uuid else v_entry.recruiter_id end;
  v_new_work_date := case when p_patch ? 'first_work_date'
    then (p_patch->>'first_work_date')::date else v_entry.first_work_date end;
  if v_new_recruiter_id is distinct from v_entry.recruiter_id then
    select rs.provider_type, rs.team_id, rs.vendor_id
      into v_provider, v_team, v_vendor_id
      from public.direct_entry__internal_resolve_recruiter_source(
        v_new_recruiter_id, '42501', 'provider membership denied', 'team membership denied'
      ) rs;
  else
    v_provider := v_entry.provider_type;
    v_team := v_entry.team_id;
    v_vendor_id := v_entry.vendor_id;
  end if;
  if v_provider <> 'hrp' then
    if p_patch ? 'collaborator_id'
       and jsonb_typeof(p_patch->'collaborator_id') = 'string'
       and nullif(pg_catalog.btrim(p_patch->>'collaborator_id'), '') is not null then
      raise exception 'provider collaborator_id invalid' using errcode = '23514';
    end if;
    v_new_collaborator_id := null::text;
  elsif p_patch ? 'collaborator_id' then
    v_candidate_collaborator_id := nullif(
      pg_catalog.btrim(case when jsonb_typeof(p_patch->'collaborator_id') = 'string' then p_patch->>'collaborator_id' else null end),
      ''
    );
    if v_candidate_collaborator_id is null then
      v_new_collaborator_id := null::text;
    elsif v_candidate_collaborator_id is distinct from v_entry.collaborator_id then
      v_new_collaborator_id := public.direct_entry_resolve_entry_collaborator_id(
        v_candidate_collaborator_id, v_provider, true
      );
    else
      v_new_collaborator_id := v_entry.collaborator_id;
    end if;
  else
    v_new_collaborator_id := v_entry.collaborator_id;
  end if;
  if (v_new_recruiter_id is distinct from v_entry.recruiter_id and not exists (
        select 1 from public.recruiters r
         where r.recruiter_id = v_new_recruiter_id and r.active
      )) or not exists (
        select 1 from public.direct_entry_projects p
         where p.project_id = coalesce(p_patch->>'project_id', v_entry.project_id) and p.active
      ) or (v_new_recruiter_id is distinct from v_entry.recruiter_id and not exists (
        select 1 from public.teams t where t.team_id = v_team and t.active
      )) then
    raise exception 'inactive draft master' using errcode = '22023';
  end if;
  v_scope := public.direct_entry_resolve_draft_scope(
    p_auth_subject, p_app_user_id, p_entry_id,
    coalesce(p_patch->>'project_id', v_entry.project_id)
  );
  if v_scope is null then
    raise exception 'draft scope/capability denied' using errcode = '42501';
  end if;

  v_next_worker_details := case when p_patch ? 'worker_details'
    then v_entry.worker_details || (p_patch->'worker_details') else v_entry.worker_details end;
  v_next_worker_id := v_entry.worker_id;

  if p_patch ? 'worker_details' then
    perform public.worker_account__internal_assert_entry_cccd_unchanged(
      p_entry_id, v_entry.worker_details, v_next_worker_details
    );
    v_cur_cccd := case when coalesce(v_entry.worker_details->'national_id'->>'state', 'omitted') = 'provided'
      then public.worker_identity_normalize_cccd_12(v_entry.worker_details->'national_id'->>'value') else null end;
    v_next_cccd := case when coalesce(v_next_worker_details->'national_id'->>'state', 'omitted') = 'provided'
      then public.worker_identity_normalize_cccd_12(v_next_worker_details->'national_id'->>'value') else null end;
    v_nid_changed := (coalesce(v_entry.worker_details->'national_id'->>'state', 'omitted')
        is distinct from coalesce(v_next_worker_details->'national_id'->>'state', 'omitted'))
      or (nullif(pg_catalog.btrim(coalesce(v_entry.worker_details->'national_id'->>'value', '')), '')
        is distinct from nullif(pg_catalog.btrim(coalesce(v_next_worker_details->'national_id'->>'value', '')), ''));

    if v_entry.worker_id is not null and v_nid_changed
       and (v_next_cccd is null or v_next_cccd is distinct from v_cur_cccd) then
      raise exception 'WORKER_CCCD_IMMUTABLE_IN_INTAKE' using errcode = '42501';
    elsif v_entry.worker_id is null and v_next_cccd is not null then
      perform public.worker_identity__internal_assert_no_duplicate_episode(
        null,
        coalesce(p_patch->>'project_id', v_entry.project_id),
        v_new_work_date,
        p_entry_id,
        v_entry.submission_id,
        v_next_cccd
      );
      v_next_worker_id := public.worker_identity__internal_link_entry(
        p_entry_id,
        coalesce(p_patch->>'employee_code', v_entry.employee_code),
        v_next_worker_details,
        p_app_user_id,
        'INTAKE_CREATE',
        true
      );
    end if;
  end if;

  if v_next_worker_id is not null
     or (coalesce(v_next_worker_details->'national_id'->>'state', 'omitted') = 'provided'
         and public.worker_identity_normalize_cccd_12(v_next_worker_details->'national_id'->>'value') is not null) then
    perform public.worker_identity__internal_assert_no_duplicate_episode(
      v_next_worker_id,
      coalesce(p_patch->>'project_id', v_entry.project_id),
      v_new_work_date,
      p_entry_id,
      v_entry.submission_id,
      case
        when coalesce(v_next_worker_details->'national_id'->>'state', 'omitted') = 'provided'
          then public.worker_identity_normalize_cccd_12(v_next_worker_details->'national_id'->>'value')
        else null
      end
    );
  end if;

  update public.direct_entries set
    project_id = case when p_patch ? 'project_id' then p_patch->>'project_id' else project_id end,
    first_work_date = case when p_patch ? 'first_work_date' then (p_patch->>'first_work_date')::date else first_work_date end,
    employee_code = case when p_patch ? 'employee_code' then p_patch->>'employee_code' else employee_code end,
    worker_details = v_next_worker_details,
    worker_id = v_next_worker_id,
    general_note = case when p_patch ? 'general_note'
      then case when jsonb_typeof(p_patch->'general_note') = 'null'
        then null else p_patch->>'general_note' end
      else general_note end,
    recruiter_id = case when p_patch ? 'recruiter_id' then (p_patch->>'recruiter_id')::uuid else recruiter_id end,
    labor_type = case when p_patch ? 'labor_type' then p_patch->>'labor_type' else labor_type end,
    team_id = v_team,
    provider_type = v_provider,
    vendor_id = v_vendor_id,
    collaborator_id = v_new_collaborator_id,
    version = version + 1
   where entry_id = p_entry_id;

  if v_next_worker_id is not null and (p_patch ? 'employee_code') then
    perform public.worker_identity__internal_register_entry_alias(
      v_next_worker_id, p_entry_id, p_patch->>'employee_code'
    );
  end if;

  if p_patch ? 'payment' then
    insert into public.direct_entry_payments (
      entry_id, state, account_number, bank_id, bank_name, account_holder_name, version
    ) values (
      p_entry_id, p_patch->'payment'->>'state',
      nullif(p_patch->'payment'->>'account_number', ''), null,
      nullif(p_patch->'payment'->>'bank_name', ''),
      nullif(p_patch->'payment'->>'account_holder_name', ''), 1
    ) on conflict (entry_id) do update set
      state = excluded.state, account_number = excluded.account_number,
      bank_id = null, bank_name = excluded.bank_name,
      account_holder_name = excluded.account_holder_name,
      version = public.direct_entry_payments.version + 1, updated_at = now();
  end if;
  update public.direct_entry_submissions set version = version + 1
   where submission_id = v_entry.submission_id;
  v_reason_id := null;
  v_after := public.direct_entry_entry_snapshot(p_entry_id);
  v_revision_id := public.direct_entry_write_revision(
    p_entry_id, p_app_user_id, v_reason_id, v_before, v_after, v_entry.version + 1
  );
  v_submission_revision_id := public.direct_entry_write_submission_revision(
    v_entry.submission_id, p_app_user_id, v_reason_id,
    jsonb_build_object('state','DRAFT','version',v_submission.version,
      'entry_count',(select count(*) from public.direct_entries
        where submission_id=v_entry.submission_id and deleted_at is null)),
    jsonb_build_object('state','DRAFT','version',v_submission.version + 1,
      'entry_count',(select count(*) from public.direct_entries
        where submission_id=v_entry.submission_id and deleted_at is null)),
    v_submission.version + 1
  );
  select array_agg(key order by key) into v_patch_fields from jsonb_object_keys(p_patch) key;
  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref,
    scope_kind, scope_team_id, outcome, reason_id, revision_id,
    submission_revision_id, changed_fields
  ) values (
    p_auth_subject, p_app_user_id, 'draft_row_update',
    case v_scope when 'own' then 'entry_own' when 'team' then 'entry_team'
      when 'project' then 'project_manager' else 'entry_admin' end,
    p_entry_id::text, case when v_scope = 'project' then null else v_scope end,
    case when v_scope = 'team' then v_entry.team_id else null end,
    'APPLIED', v_reason_id, v_revision_id, v_submission_revision_id, v_patch_fields
  );
  v_result := jsonb_build_object(
    'entry_id', p_entry_id, 'version', v_entry.version + 1,
    'submission_version', v_submission.version + 1
  );
  perform public.direct_entry_idempotency_finish(
    p_app_user_id, 'draft_row_update', p_idempotency_key, v_result
  );
  return v_result;
end;
$function$;

revoke all on function public.direct_entry_update_draft_row(uuid, uuid, uuid, integer, jsonb, text)
  from public, anon, authenticated, service_role;

-- C.2(e) direct_entry_transition_submission_apply (DRAFT -> SUBMITTED, internal revoked)
create or replace function public.direct_entry_transition_submission_apply(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_submission_id uuid,
  p_expected_version integer,
  p_target_state text,
  p_idempotency_key text,
  p_ack_fingerprint text,
  p_ack_conflict_count integer
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_authz_managed boolean := false;
  v_grants jsonb;
  v_submission public.direct_entry_submissions%rowtype;
  v_prior_result jsonb;
  v_result jsonb;
  v_request_hash text;
  v_reason_id uuid;
  v_submission_revision_id uuid;
  v_before jsonb;
  v_state jsonb;
  v_conflict_count integer;
  v_acknowledged boolean := false;
  v_entry_rec record;
  v_entry_cccd text;
  v_prelocked_cccds text[] := '{}'::text[];
  v_null_wp_id uuid;
  v_inspect jsonb;
  v_linked_worker_id uuid;
  v_effective_worker_id uuid;
  v_before_guc_key text;
  v_had_before_guc boolean;
begin
  if p_idempotency_key is null or length(p_idempotency_key) not between 1 and 128 then
    raise exception 'invalid idempotency key' using errcode = '22023';
  end if;

  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  select coalesce(u.authz_managed, false)
    into v_authz_managed
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id;

  if not coalesce(v_authz_managed, false) then
    raise exception 'capability denied' using errcode = '42501';
  end if;

  v_grants := public.direct_entry_authz__internal_resolve_effective_grants(p_app_user_id);
  if not exists (
    select 1
      from pg_catalog.jsonb_to_recordset(v_grants) as g(capability text)
     where g.capability = 'submission_create'
  ) then
    raise exception 'capability denied' using errcode = '42501';
  end if;

  -- Unlocked peek + scope check BEFORE idempotency and locks
  select * into v_submission
    from public.direct_entry_submissions
   where submission_id = p_submission_id;
  if not found then
    raise exception 'submission not found' using errcode = 'P0002';
  end if;
  if v_submission.created_by_user_id <> p_app_user_id then
    raise exception 'submission scope denied' using errcode = '42501';
  end if;

  if not (
    public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'submission_create', 'OWN', null)
    or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'submission_create', 'ALL', null)
  ) then
    raise exception 'submission own scope denied' using errcode = '42501';
  end if;

  v_request_hash := encode(
    sha256(convert_to(concat_ws('|', p_submission_id::text, p_expected_version::text, p_target_state), 'UTF8')),
    'hex'
  );
  v_prior_result := public.direct_entry_idempotency_begin(
    p_app_user_id, 'submission_transition', p_idempotency_key, v_request_hash
  );
  if v_prior_result is not null then return v_prior_result; end if;

  -- Tier 2a: pre-lock all distinct normalized CCCDs across the submission BEFORE Tier 4b/4c row locks
  if p_target_state = 'SUBMITTED' and v_submission.state <> 'SUBMITTED' then
    with sub_cccds as (
      select public.worker_identity_normalize_cccd_12(e.worker_details->'national_id'->>'value') as c
        from public.direct_entries e
       where e.submission_id = p_submission_id
         and e.deleted_at is null
         and e.voided_at is null
         and e.worker_details->'national_id'->>'state' = 'provided'
      union
      select wp.national_id_normalized as c
        from public.direct_entries e
        join public.worker_profiles wp
          on wp.worker_id = public.worker_identity__internal_resolve_canonical_worker_id(e.worker_id)
       where e.submission_id = p_submission_id
         and e.deleted_at is null
         and e.voided_at is null
         and e.worker_id is not null
         and wp.national_id_kind = 'CCCD_12'
         and wp.national_id_normalized is not null
    )
    select coalesce(pg_catalog.array_agg(d.c order by d.c collate "C" asc), '{}'::text[])
      into v_prelocked_cccds
      from (
        select distinct c
          from sub_cccds
         where c is not null
      ) d;

    perform public.worker_identity__internal_lock_cccds(v_prelocked_cccds);

    -- Tier 2b: profile advisory locks for any null-CCCD canonical profiles in this submission
    for v_null_wp_id in
      select distinct wp.worker_id
        from public.direct_entries e
        join public.worker_profiles wp
          on wp.worker_id = public.worker_identity__internal_resolve_canonical_worker_id(e.worker_id)
       where e.submission_id = p_submission_id
         and e.deleted_at is null
         and e.voided_at is null
         and e.worker_id is not null
         and (wp.national_id_kind is distinct from 'CCCD_12' or wp.national_id_normalized is null)
       order by wp.worker_id asc
    loop
      perform pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended('worker_identity_profile:' || v_null_wp_id::text, 0)
      );
    end loop;
  end if;

  -- Tier 4b: lock submission
  select * into v_submission
    from public.direct_entry_submissions
   where submission_id = p_submission_id
   for update;
  if not found then
    raise exception 'submission not found' using errcode = 'P0002';
  end if;
  if v_submission.created_by_user_id <> p_app_user_id then
    raise exception 'submission scope denied' using errcode = '42501';
  end if;
  if p_expected_version is null or p_expected_version <> v_submission.version then
    raise exception 'submission version conflict' using errcode = 'PT409';
  end if;
  if p_target_state = v_submission.state then
    raise exception 'submission transition cannot be a no-op' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.direct_entries e
     where e.submission_id = p_submission_id and e.deleted_at is null
  ) then
    raise exception 'submission must contain at least one entry' using errcode = '23514';
  end if;

  if v_submission.state = 'DRAFT' and p_target_state = 'SUBMITTED' then
    v_state := public.direct_entry_submission_duplicate_cccd_state(p_submission_id);
    v_conflict_count := (v_state->>'conflict_count')::int;
    if v_conflict_count > 0 then
      if p_ack_fingerprint is null
         or p_ack_fingerprint <> (v_state->>'fingerprint')
         or p_ack_conflict_count is null
         or p_ack_conflict_count <> v_conflict_count then
        raise exception 'duplicate cccd acknowledgement required' using errcode = '22023';
      end if;
      v_acknowledged := true;
    end if;
  end if;

  if p_target_state = 'SUBMITTED' then
    -- Tier 4c: lock entries in strict ORDER BY entry_id ASC
    -- Canonical identity barrier & linking for ALL transitions to SUBMITTED (DRAFT/REVIEW; never bypassed by duplicate_cccd_confirmed)
    for v_entry_rec in
      select e.entry_id, e.project_id, e.first_work_date, e.employee_code, e.worker_details, e.worker_id
        from public.direct_entries e
       where e.submission_id = p_submission_id
         and e.deleted_at is null
         and e.voided_at is null
       order by e.entry_id asc
       for update
    loop
      v_effective_worker_id := v_entry_rec.worker_id;
      v_entry_cccd := case
        when coalesce(v_entry_rec.worker_details->'national_id'->>'state', 'omitted') = 'provided'
          then public.worker_identity_normalize_cccd_12(v_entry_rec.worker_details->'national_id'->>'value')
        else null
      end;

      if v_entry_cccd is not null then
        if not (v_entry_cccd = any(v_prelocked_cccds)) then
          raise exception 'submission version conflict' using errcode = 'PT409';
        end if;

        perform public.worker_identity__internal_assert_no_duplicate_episode(
          v_effective_worker_id,
          v_entry_rec.project_id,
          v_entry_rec.first_work_date,
          v_entry_rec.entry_id,
          p_submission_id,
          v_entry_cccd
        );

        v_inspect := public.worker_identity__internal_inspect_cccd(
          v_entry_cccd,
          p_exclude_entry_id => v_entry_rec.entry_id
        );

        if v_inspect->>'status' = 'NEEDS_RECONCILIATION' then
          raise exception 'WORKER_IDENTITY_REVIEW_REQUIRED' using errcode = 'PT409';
        end if;

        if v_entry_rec.worker_id is null then
          v_linked_worker_id := null;
          if v_inspect->>'status' = 'EXISTING_PROFILE' then
            v_linked_worker_id := (v_inspect->>'worker_id')::uuid;
          elsif pg_catalog.length(pg_catalog.btrim(coalesce(v_entry_rec.worker_details->>'display_name', ''))) between 1 and 256 then
            v_linked_worker_id := public.worker_identity__internal_link_entry(
              v_entry_rec.entry_id,
              v_entry_rec.employee_code,
              v_entry_rec.worker_details,
              p_app_user_id,
              'INTAKE_CREATE',
              false
            );
          end if;

          if v_linked_worker_id is not null then
            perform public.worker_identity__internal_assert_no_duplicate_episode(
              v_linked_worker_id,
              v_entry_rec.project_id,
              v_entry_rec.first_work_date,
              v_entry_rec.entry_id,
              p_submission_id,
              v_entry_cccd
            );

            v_before_guc_key := 'bi.worker_edit_history_before_' || pg_catalog.replace(v_entry_rec.entry_id::text, '-', '');
            v_had_before_guc := nullif(pg_catalog.current_setting(v_before_guc_key, true), '') is not null;

            perform pg_catalog.set_config('app.worker_identity_linking', 'true', true);
            update public.direct_entries
               set worker_id = v_linked_worker_id
             where entry_id = v_entry_rec.entry_id
               and worker_id is null;
            perform pg_catalog.set_config('app.worker_identity_linking', '', true);

            if not v_had_before_guc then
              perform pg_catalog.set_config(v_before_guc_key, '', true);
            end if;

            perform public.worker_identity__internal_register_entry_alias(
              v_linked_worker_id, v_entry_rec.entry_id, v_entry_rec.employee_code
            );
            v_effective_worker_id := v_linked_worker_id;
          end if;
        else
          perform public.worker_identity__internal_register_entry_alias(
            v_entry_rec.worker_id, v_entry_rec.entry_id, v_entry_rec.employee_code
          );
        end if;
      end if;

      if v_effective_worker_id is not null or v_entry_cccd is not null then
        perform public.worker_identity__internal_assert_no_duplicate_episode(
          v_effective_worker_id,
          v_entry_rec.project_id,
          v_entry_rec.first_work_date,
          v_entry_rec.entry_id,
          p_submission_id,
          v_entry_cccd
        );
      end if;
    end loop;
  end if;

  v_before := jsonb_build_object(
    'state', v_submission.state, 'version', v_submission.version,
    'submitted_at', v_submission.submitted_at
  );
  update public.direct_entry_submissions
     set state = p_target_state,
         version = version + 1
   where submission_id = p_submission_id;
  v_reason_id := null;
  insert into public.direct_entry_submission_revisions (
    submission_id, version, actor_user_id, reason_id, before_snapshot, after_snapshot
  ) values (
    p_submission_id, v_submission.version + 1, p_app_user_id, v_reason_id, v_before,
    jsonb_build_object(
      'state', p_target_state, 'version', v_submission.version + 1,
      'submitted_at', case when p_target_state = 'SUBMITTED' then now() else null end
    ) || case when v_acknowledged then jsonb_build_object(
        'duplicate_cccd_acknowledgement', jsonb_build_object(
          'conflict_count', v_conflict_count,
          'fingerprint_prefix', left(p_ack_fingerprint, 12)
        )
      ) else '{}'::jsonb end
  ) returning revision_id into v_submission_revision_id;
  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref,
    scope_kind, scope_team_id, outcome, reason_id, submission_revision_id, changed_fields
  ) values (
    p_auth_subject, p_app_user_id, 'submission_transition', 'submission_create',
    p_submission_id::text, 'own', null, 'APPLIED', v_reason_id,
    v_submission_revision_id,
    array['state', 'version']
  );
  v_result := jsonb_build_object(
    'submission_id', p_submission_id,
    'state', p_target_state,
    'version', v_submission.version + 1
  );
  perform public.direct_entry_idempotency_finish(
    p_app_user_id, 'submission_transition', p_idempotency_key, v_result
  );
  return v_result;
end;
$function$;

revoke all on function public.direct_entry_transition_submission_apply(
  uuid, uuid, uuid, integer, text, text, text, integer
) from public, anon, authenticated, service_role;

-- C.2(f) direct_entry_privileged_edit
create or replace function public.direct_entry_privileged_edit(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_entry_id uuid,
  p_expected_version integer,
  p_patch jsonb,
  p_reason text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_entry public.direct_entries%rowtype;
  v_submission_state text;
  v_before jsonb;
  v_after jsonb;
  v_scope text;
  v_reason_id uuid;
  v_revision_id uuid;
  v_prior jsonb;
  v_result jsonb;
  v_fields text[];
  v_team uuid;
  v_provider text;
  v_vendor_id text;
  v_new_collaborator_id text;
  v_candidate_collaborator_id text;
  v_new_recruiter_id uuid;
  v_count integer;
  v_target_date date;
  v_status jsonb;
  v_latest_status public.direct_entry_employment_status_events%rowtype;
  v_status_version integer;
  v_payment jsonb;
  v_payment_account_number text;
  v_payment_bank_id text;
  v_payment_bank_name text;
  v_payment_account_holder text;
  v_vietqr_bank_name text;
  v_team_leader_team_id uuid;
  v_target_project_id text;
  v_is_full_admin boolean := false;
  v_current_team_leader_team_id uuid;
  v_direct_edit_authority text;
  v_target_direct_edit_authority text;
  v_cccd_check jsonb := null;
  v_peek_worker_id uuid := null;
  v_peek_canon_worker_id uuid := null;
  v_lock_worker_id uuid := null;
  v_peek_entry_cccd text := null;
  v_peek_wp_cccd text := null;
  v_patch_cccd text := null;
  v_may_change_cccd boolean := false;
  v_wp_lock public.worker_profiles%rowtype;
begin
  if p_reason is not null and length(p_reason) > 1000 then
    raise exception 'reason exceeds maximum length' using errcode = '22023';
  end if;
  p_reason := nullif(btrim(p_reason), '');
  if p_idempotency_key is null or length(p_idempotency_key) not between 1 and 128
     or jsonb_typeof(p_patch) <> 'object' or p_patch = '{}'
     or public.direct_entry_contains_authority(p_patch)
     or (p_patch - array['project_id','first_work_date','employee_code','worker_details',
                        'recruiter_id','labor_type','collaborator_id','employment_status','payment']) <> '{}'::jsonb
     or ((p_patch ? 'collaborator_id') and jsonb_typeof(p_patch->'collaborator_id') not in ('string','null')) then
    raise exception 'invalid privileged edit input' using errcode = '22023';
  end if;
  if p_patch ? 'employment_status' then
    v_status := p_patch->'employment_status';
    if jsonb_typeof(v_status) <> 'object'
       or (v_status - array['status','effective_date','leave_reason']) <> '{}'::jsonb
       or jsonb_typeof(v_status->'status') <> 'string'
       or v_status->>'status' not in ('UNCONFIRMED','ON','OFF')
       or jsonb_typeof(v_status->'effective_date') <> 'string'
       or (v_status->>'status' = 'OFF' and (
         jsonb_typeof(v_status->'leave_reason') <> 'string'
         or length(btrim(v_status->>'leave_reason')) not between 1 and 4000
       ))
       or (v_status->>'status' <> 'OFF' and v_status ? 'leave_reason') then
      raise exception 'invalid privileged employment status' using errcode = '22023';
    end if;
  end if;
  if p_patch ? 'payment' then
    v_payment := p_patch->'payment';
    if jsonb_typeof(v_payment) <> 'object'
       or (v_payment - array['state','account_number','bank_id','bank_name','account_holder_name']) <> '{}'::jsonb
       or not (v_payment ? 'state' and v_payment ? 'account_number' and v_payment ? 'bank_id' and v_payment ? 'account_holder_name')
       or jsonb_typeof(v_payment->'state') <> 'string'
       or v_payment->>'state' not in ('omitted','unknown','intentionally_blank','provided')
       or jsonb_typeof(v_payment->'account_number') not in ('string','null')
       or jsonb_typeof(v_payment->'bank_id') not in ('string','null')
       or (v_payment ? 'bank_name' and jsonb_typeof(v_payment->'bank_name') not in ('string','null'))
       or jsonb_typeof(v_payment->'account_holder_name') not in ('string','null') then
      raise exception 'invalid privileged payment input' using errcode = '22023';
    end if;
    v_payment_account_number := case
      when jsonb_typeof(v_payment->'account_number') = 'string' then btrim(v_payment->>'account_number')
      else null
    end;
    v_payment_bank_id := case
      when jsonb_typeof(v_payment->'bank_id') = 'string' then btrim(v_payment->>'bank_id')
      else null
    end;
    v_payment_bank_name := case
      when v_payment ? 'bank_name' and jsonb_typeof(v_payment->'bank_name') = 'string' then btrim(v_payment->>'bank_name')
      else null
    end;
    v_payment_account_holder := case
      when jsonb_typeof(v_payment->'account_holder_name') = 'string' then btrim(v_payment->>'account_holder_name')
      else null
    end;
    if v_payment->>'state' <> 'provided' then
      if v_payment_account_number is not null
         or v_payment_bank_id is not null
         or v_payment_bank_name is not null
         or v_payment_account_holder is not null then
        raise exception 'invalid privileged payment input' using errcode = '22023';
      end if;
    else
      if (v_payment_account_number is not null and v_payment_account_number !~ '^[0-9]{1,64}$')
         or (v_payment_bank_id is not null and v_payment_bank_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$')
         or (v_payment_bank_name is not null and (
           length(v_payment_bank_name) not between 1 and 256
           or v_payment_bank_name ~ '[[:cntrl:]]'
         ))
         or (v_payment_account_holder is not null and (
           length(v_payment_account_holder) not between 1 and 256
           or v_payment_account_holder ~ '[[:cntrl:]]'
         ))
         or (
           v_payment_account_number is null
           and v_payment_bank_id is null
           and v_payment_bank_name is null
           and v_payment_account_holder is null
         ) then
        raise exception 'invalid privileged payment input' using errcode = '22023';
      end if;
    end if;
  end if;
  -- Unlocked peek + authority check BEFORE idempotency and locks
  select * into v_entry from public.direct_entries where entry_id = p_entry_id;
  if not found or v_entry.deleted_at is not null then
    raise exception 'entry not found' using errcode = 'P0002';
  end if;
  select s.state into v_submission_state
    from public.direct_entry_submissions s
   where s.submission_id = v_entry.submission_id;
  if v_submission_state is null then
    raise exception 'submission not found' using errcode = 'P0002';
  end if;
  if v_submission_state not in ('DRAFT', 'SUBMITTED') then
    raise exception 'privileged edit requires a draft or submitted entry' using errcode = '42501';
  end if;
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
  begin
    perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);
    v_is_full_admin := true;
  exception when insufficient_privilege then
    null;
  end;
  begin
    v_current_team_leader_team_id := public.direct_entry_assert_team_leader_current_team(
      p_auth_subject, p_app_user_id, null
    );
  exception when insufficient_privilege then
    v_current_team_leader_team_id := null;
  end;
  v_direct_edit_authority := public.direct_entry_resolve_direct_edit_authority(
    p_auth_subject, p_app_user_id, v_entry.created_by_user_id, v_entry.team_id,
    v_entry.project_id, v_is_full_admin, v_current_team_leader_team_id
  );
  if v_direct_edit_authority is null then
    raise exception 'entry scope/capability denied' using errcode = '42501';
  end if;
  v_scope := case
    when v_direct_edit_authority = 'admin_all' then 'all'
    when v_direct_edit_authority = 'team_leader' then 'team'
    when v_direct_edit_authority = 'project_manager' then 'project'
    when v_direct_edit_authority like 'privileged_%'
      then substring(v_direct_edit_authority from 12)
    else null
  end;
  v_team_leader_team_id := case when v_direct_edit_authority = 'team_leader'
    then v_current_team_leader_team_id else null end;
  v_prior := public.direct_entry_idempotency_begin(
    p_app_user_id, 'entry_privileged_edit', p_idempotency_key,
    public.direct_entry_payload_hash(jsonb_build_object(
      'entry_id', p_entry_id, 'version', p_expected_version, 'patch', p_patch, 'reason', p_reason
    ))
  );
  if v_prior is not null then return v_prior; end if;

  -- Tier 2a/2b -> Tier 3b -> Tier 4b -> Tier 4c (global deadlock-free lock order)
  v_peek_worker_id := v_entry.worker_id;
  if v_entry.worker_details->'national_id'->>'state' = 'provided' then
    v_peek_entry_cccd := public.worker_identity_normalize_cccd_12(v_entry.worker_details->'national_id'->>'value');
  end if;
  if v_peek_worker_id is not null then
    v_peek_canon_worker_id := public.worker_identity__internal_resolve_canonical_worker_id(v_peek_worker_id);
    if v_peek_canon_worker_id is not null then
      select case when wp.national_id_kind = 'CCCD_12' then wp.national_id_normalized else null end
        into v_peek_wp_cccd
        from public.worker_profiles wp
       where wp.worker_id = v_peek_canon_worker_id;
    end if;
  end if;
  if p_patch ? 'worker_details' and jsonb_typeof(p_patch->'worker_details') = 'object' then
    if jsonb_typeof(p_patch->'worker_details'->'national_id') = 'object'
       and p_patch->'worker_details'->'national_id'->>'state' = 'provided'
       and jsonb_typeof(p_patch->'worker_details'->'national_id'->'value') = 'string' then
      v_patch_cccd := public.worker_identity_normalize_cccd_12(p_patch->'worker_details'->'national_id'->>'value');
    end if;
    v_may_change_cccd :=
      (coalesce(v_entry.worker_details->'national_id'->>'state', 'omitted')
        is distinct from coalesce(p_patch->'worker_details'->'national_id'->>'state', 'omitted'))
      or (coalesce(v_peek_entry_cccd, nullif(pg_catalog.btrim(coalesce(v_entry.worker_details->'national_id'->>'value', '')), ''))
        is distinct from coalesce(v_patch_cccd, nullif(pg_catalog.btrim(coalesce(p_patch->'worker_details'->'national_id'->>'value', '')), '')));
  end if;

  -- Tier 2a: sorted CCCD advisory locks
  perform public.worker_identity__internal_lock_cccds(array[v_peek_entry_cccd, v_peek_wp_cccd, v_patch_cccd]);
  -- Tier 2b: null-CCCD profile advisory lock
  if v_peek_canon_worker_id is not null and v_peek_wp_cccd is null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('worker_identity_profile:' || v_peek_canon_worker_id::text, 0)
    );
  end if;

  -- Tier 3b: lock canonical worker_profile BEFORE Tier 4b/4c whenever worker_details is edited
  select public.worker_identity__internal_resolve_canonical_worker_id(e.worker_id)
    into v_lock_worker_id
    from public.direct_entries e
   where e.entry_id = p_entry_id;
  if v_lock_worker_id is not null and v_lock_worker_id is distinct from v_peek_canon_worker_id then
    raise exception 'entry version conflict' using errcode = 'PT409';
  end if;
  if (p_patch ? 'worker_details') and v_lock_worker_id is not null then
    select wp.*
      into v_wp_lock
      from public.worker_profiles wp
     where wp.worker_id = v_lock_worker_id
     for update;
    if found and v_wp_lock.merged_into_worker_id is null
       and (case when v_wp_lock.national_id_kind = 'CCCD_12' then v_wp_lock.national_id_normalized else null end)
           is distinct from v_peek_wp_cccd then
      raise exception 'entry version conflict' using errcode = 'PT409';
    end if;
  end if;

  -- Tier 4b: lock submission BEFORE entries
  select s.state into v_submission_state
    from public.direct_entry_submissions s
   where s.submission_id = v_entry.submission_id
   for update;
  if v_submission_state is null then
    raise exception 'submission not found' using errcode = 'P0002';
  end if;
  if v_submission_state not in ('DRAFT', 'SUBMITTED') then
    raise exception 'privileged edit requires a draft or submitted entry' using errcode = '42501';
  end if;

  -- Tier 4c: lock target entry (plus all active sibling entries if CCCD may change) in ORDER BY entry_id ASC
  if v_may_change_cccd and v_lock_worker_id is not null then
    perform 1
      from public.direct_entries e
     where e.entry_id = p_entry_id
        or (e.worker_id = v_lock_worker_id and e.deleted_at is null and e.voided_at is null)
     order by e.entry_id asc
     for update;
  end if;
  select * into v_entry from public.direct_entries where entry_id = p_entry_id for update;
  if not found or v_entry.deleted_at is not null then
    raise exception 'entry not found' using errcode = 'P0002';
  end if;
  if p_expected_version is null or p_expected_version <> v_entry.version
     or v_entry.worker_id is distinct from v_peek_worker_id
     or (case when v_entry.worker_details->'national_id'->>'state' = 'provided'
              then public.worker_identity_normalize_cccd_12(v_entry.worker_details->'national_id'->>'value')
              else null end) is distinct from v_peek_entry_cccd then
    raise exception 'entry version conflict' using errcode = 'PT409';
  end if;
  v_before := public.direct_entry_entry_snapshot(p_entry_id);
  v_reason_id := public.direct_entry_reason(p_app_user_id, p_reason);
  v_target_date := case when p_patch ? 'first_work_date'
    then (p_patch->>'first_work_date')::date else v_entry.first_work_date end;
  v_new_recruiter_id := case when p_patch ? 'recruiter_id'
    then (p_patch->>'recruiter_id')::uuid else v_entry.recruiter_id end;

  if v_new_recruiter_id is distinct from v_entry.recruiter_id then
    select rs.provider_type, rs.team_id, rs.vendor_id
      into v_provider, v_team, v_vendor_id
      from public.direct_entry__internal_resolve_recruiter_source(
        v_new_recruiter_id, '42501', 'provider membership denied', 'team membership denied'
      ) rs;
  else
    v_team := v_entry.team_id;
    v_provider := v_entry.provider_type;
    v_vendor_id := v_entry.vendor_id;
  end if;
  if v_provider <> 'hrp' then
    if p_patch ? 'collaborator_id'
       and jsonb_typeof(p_patch->'collaborator_id') = 'string'
       and nullif(pg_catalog.btrim(p_patch->>'collaborator_id'), '') is not null then
      raise exception 'provider collaborator_id invalid' using errcode = '23514';
    end if;
    v_new_collaborator_id := null::text;
  elsif p_patch ? 'collaborator_id' then
    v_candidate_collaborator_id := nullif(
      pg_catalog.btrim(case when jsonb_typeof(p_patch->'collaborator_id') = 'string' then p_patch->>'collaborator_id' else null end),
      ''
    );
    if v_candidate_collaborator_id is null then
      v_new_collaborator_id := null::text;
    elsif v_candidate_collaborator_id is distinct from v_entry.collaborator_id then
      v_new_collaborator_id := public.direct_entry_resolve_entry_collaborator_id(
        v_candidate_collaborator_id, v_provider, true
      );
    else
      v_new_collaborator_id := v_entry.collaborator_id;
    end if;
  else
    v_new_collaborator_id := v_entry.collaborator_id;
  end if;

  v_target_project_id := case when p_patch ? 'project_id'
    then p_patch->>'project_id' else v_entry.project_id end;
  v_is_full_admin := false;
  begin
    perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);
    v_is_full_admin := true;
  exception when insufficient_privilege then
    null;
  end;
  v_current_team_leader_team_id := null;
  begin
    v_current_team_leader_team_id := public.direct_entry_assert_team_leader_current_team(
      p_auth_subject, p_app_user_id, null
    );
  exception when insufficient_privilege then
    null;
  end;
  v_target_direct_edit_authority := public.direct_entry_resolve_direct_edit_authority(
    p_auth_subject, p_app_user_id, v_entry.created_by_user_id, v_team,
    v_target_project_id, v_is_full_admin, v_current_team_leader_team_id
  );
  if v_target_direct_edit_authority is null then
    raise exception 'direct edit target scope denied' using errcode = '42501';
  end if;
  if v_team_leader_team_id is not null then
    if v_entry.team_id is distinct from v_team_leader_team_id
       or v_team is distinct from v_team_leader_team_id then
      raise exception 'team leader edit target denied' using errcode = '42501';
    end if;
    if (p_patch ? 'recruiter_id' or p_patch ? 'project_id' or p_patch ? 'first_work_date')
       and (not public.direct_entry_project_team_scope_effective(v_entry.project_id, v_team_leader_team_id)
         or not public.direct_entry_project_team_scope_effective(v_target_project_id, v_team_leader_team_id)) then
      raise exception 'team leader project scope denied' using errcode = '42501';
    end if;
    perform public.direct_entry_assert_team_leader_current_team(
      p_auth_subject, p_app_user_id, v_team_leader_team_id
    );
  end if;

  if p_patch ? 'worker_details' then
    v_cccd_check := public.worker_identity__internal_assert_entry_cccd_mutation_allowed(
      p_auth_subject, p_app_user_id, v_entry, p_patch->'worker_details', true
    );
  end if;

  if (
       v_entry.worker_id is not null
       or (coalesce((case when p_patch ? 'worker_details' then p_patch->'worker_details' else v_entry.worker_details end)->'national_id'->>'state', 'omitted') = 'provided'
           and public.worker_identity_normalize_cccd_12((case when p_patch ? 'worker_details' then p_patch->'worker_details' else v_entry.worker_details end)->'national_id'->>'value') is not null)
     )
     and (
       v_target_project_id is distinct from v_entry.project_id
       or v_target_date is distinct from v_entry.first_work_date
       or (v_cccd_check is not null and coalesce((v_cccd_check->>'cccd_changed')::boolean, false))
     ) then
    perform public.worker_identity__internal_assert_no_duplicate_episode(
      v_entry.worker_id,
      v_target_project_id,
      v_target_date,
      p_entry_id,
      v_entry.submission_id,
      case
        when coalesce((case when p_patch ? 'worker_details' then p_patch->'worker_details' else v_entry.worker_details end)->'national_id'->>'state', 'omitted') = 'provided'
          then public.worker_identity_normalize_cccd_12((case when p_patch ? 'worker_details' then p_patch->'worker_details' else v_entry.worker_details end)->'national_id'->>'value')
        else null
      end
    );
  end if;

  update public.direct_entries set
    project_id = case when p_patch ? 'project_id' then p_patch->>'project_id' else project_id end,
    first_work_date = v_target_date,
    employee_code = case when p_patch ? 'employee_code' then p_patch->>'employee_code' else employee_code end,
    worker_details = case when p_patch ? 'worker_details' then p_patch->'worker_details' else worker_details end,
    recruiter_id = v_new_recruiter_id,
    labor_type = case when p_patch ? 'labor_type' then p_patch->>'labor_type' else labor_type end,
    team_id = v_team,
    provider_type = v_provider,
    vendor_id = v_vendor_id,
    collaborator_id = v_new_collaborator_id,
    version = version + 1
   where entry_id = p_entry_id;

  if v_entry.worker_id is not null and (p_patch ? 'employee_code') then
    perform public.worker_identity__internal_register_entry_alias(
      v_entry.worker_id, p_entry_id, p_patch->>'employee_code'
    );
  end if;

  if v_status is not null then
    select * into v_latest_status
      from public.direct_entry_employment_status_events
     where entry_id = p_entry_id
     order by version desc limit 1 for update;
    if not found then
      raise exception 'employment status not found' using errcode = '23514';
    end if;
    v_status_version := v_latest_status.version + 1;
    insert into public.direct_entry_employment_status_events (
      entry_id, status, effective_date, leave_date, leave_reason_text,
      version, actor_user_id, reason_id, supersedes_event_id
    ) values (
      p_entry_id, v_status->>'status', (v_status->>'effective_date')::date,
      case when v_status->>'status' = 'OFF' then (v_status->>'effective_date')::date else null end,
      case when v_status->>'status' = 'OFF' then btrim(v_status->>'leave_reason') else null end,
      v_status_version, p_app_user_id, v_reason_id, null
    );
  end if;
  if v_payment is not null then
    if v_payment->>'state' = 'provided' and v_payment_bank_id is not null then
      if not exists (
        select 1 from public.direct_entry_banks b where b.bank_id = v_payment_bank_id
      ) then
        v_vietqr_bank_name := public.direct_entry_vietqr_bank_display_name(v_payment_bank_id);
        if v_vietqr_bank_name is not null then
          insert into public.direct_entry_banks (bank_id, display_name, active)
          values (v_payment_bank_id, v_vietqr_bank_name, true)
          on conflict (bank_id) do nothing;
        end if;
      end if;
      if v_payment_bank_name is null then
        select b.display_name
          into v_payment_bank_name
          from public.direct_entry_banks b
         where b.bank_id = v_payment_bank_id;
      end if;
    end if;
    insert into public.direct_entry_payments (
      entry_id, state, account_number, bank_id, bank_name, account_holder_name, version
    ) values (
      p_entry_id,
      v_payment->>'state',
      v_payment_account_number,
      v_payment_bank_id,
      v_payment_bank_name,
      v_payment_account_holder,
      1
    )
    on conflict (entry_id) do update set
      state = excluded.state,
      account_number = excluded.account_number,
      bank_id = excluded.bank_id,
      bank_name = excluded.bank_name,
      account_holder_name = excluded.account_holder_name,
      version = public.direct_entry_payments.version + 1,
      updated_at = now();
  end if;
  v_after := public.direct_entry_entry_snapshot(p_entry_id);
  v_revision_id := public.direct_entry_write_revision(
    p_entry_id, p_app_user_id, v_reason_id, v_before, v_after, v_entry.version + 1
  );

  if (p_patch ? 'worker_details')
     and (
       v_entry.worker_id is not null
       or (v_cccd_check is not null and coalesce((v_cccd_check->>'cccd_changed')::boolean, false))
     ) then
    perform public.worker_identity__internal_sync_profile_from_entry_edit(
      p_entry_id,
      coalesce(nullif(v_cccd_check->>'worker_id', '')::uuid, v_entry.worker_id),
      case when p_patch ? 'employee_code' then p_patch->>'employee_code' else v_entry.employee_code end,
      v_entry.worker_details,
      p_patch->'worker_details',
      coalesce((v_cccd_check->>'cccd_changed')::boolean, false),
      nullif(v_cccd_check->>'new_cccd', ''),
      p_app_user_id,
      'PRIVILEGED_EDIT',
      v_reason_id,
      p_reason
    );
  end if;

  select array_agg(k order by k) into v_fields
    from (
      select key as k from jsonb_object_keys(p_patch) key
      union
      select 'collaborator_id'::text as k
       where v_new_collaborator_id is distinct from v_entry.collaborator_id
    ) changed_keys;
  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref,
    scope_kind, scope_team_id, outcome, reason_id, revision_id, changed_fields
  ) values (
    p_auth_subject, p_app_user_id, 'entry_privileged_edit', 'entry_privileged_edit',
    p_entry_id::text, v_scope, case when v_scope = 'team' then v_team else null end,
    'APPLIED', v_reason_id, v_revision_id, v_fields
  );
  v_result := jsonb_build_object('entry_id', p_entry_id, 'version', v_entry.version + 1);
  perform public.direct_entry_idempotency_finish(
    p_app_user_id, 'entry_privileged_edit', p_idempotency_key, v_result
  );
  return v_result;
end;
$function$;

revoke all on function public.direct_entry_privileged_edit(uuid, uuid, uuid, integer, jsonb, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_privileged_edit(uuid, uuid, uuid, integer, jsonb, text, text)
  to service_role;

-- C.2(g) direct_entry_create_change_request & direct_entry_decide_change_request (surgical fail-closed patches)
--        & direct_entry_apply_change_item
do $patch_create_change_request_worker_identity$
declare
  v_sig regprocedure := 'public.direct_entry_create_change_request(uuid,uuid,jsonb,text,text)'::regprocedure;
  v_def text;
  v_step1 text;
  v_updated text;
begin
  v_def := replace(pg_get_functiondef(v_sig), chr(13) || chr(10), chr(10));
  v_step1 := replace(
    v_def,
$old$  insert into public.direct_entry_change_requests ($old$,
$new$  perform public.worker_identity__internal_prelock_change_request_draft(p_items);
  insert into public.direct_entry_change_requests ($new$
  );
  if v_step1 = v_def then
    raise exception 'failed to patch direct_entry_create_change_request for prelock' using errcode = '55000';
  end if;
  v_updated := replace(
    v_step1,
$old$    if v_item->>'target_kind' = 'ENTRY_FIELD'
       and (v_item->'proposal') ? 'worker_details' then
      perform public.worker_account__internal_assert_entry_cccd_unchanged(
        v_entry.entry_id, v_entry.worker_details, v_item->'proposal'->'worker_details'
      );
    end if;$old$,
$new$    if v_item->>'target_kind' = 'ENTRY_FIELD'
       and (v_item->'proposal') ? 'worker_details' then
      perform public.worker_identity__internal_assert_entry_cccd_mutation_allowed(
        p_auth_subject, p_app_user_id, v_entry, v_item->'proposal'->'worker_details', false
      );
    end if;$new$
  );
  if v_updated = v_step1 then
    raise exception 'failed to patch direct_entry_create_change_request for worker identity guard' using errcode = '55000';
  end if;
  execute v_updated;
end
$patch_create_change_request_worker_identity$;

do $patch_decide_change_request_worker_identity$
declare
  v_sig regprocedure := 'public.direct_entry_decide_change_request(uuid,uuid,uuid,integer,text,text,text)'::regprocedure;
  v_def text;
  v_step1 text;
  v_updated text;
begin
  v_def := replace(pg_get_functiondef(v_sig), chr(13) || chr(10), chr(10));
  v_step1 := replace(
    v_def,
$old$  select * into v_request from public.direct_entry_change_requests
   where request_id = p_request_id for update;$old$,
$new$  if p_decision = 'APPROVED' then
    perform public.worker_identity__internal_prelock_change_request_decision(p_request_id);
  end if;
  select * into v_request from public.direct_entry_change_requests
   where request_id = p_request_id for update;$new$
  );
  if v_step1 = v_def then
    raise exception 'failed to patch direct_entry_decide_change_request for decision prelock' using errcode = '55000';
  end if;
  v_updated := replace(
    v_step1,
$old$  if p_decision = 'APPROVED' then
    for v_item in
      select i.* from public.direct_entry_change_request_items i
       where i.request_id = p_request_id order by i.entry_id for update
    loop$old$,
$new$  if p_decision = 'APPROVED' then
    perform 1 from public.direct_entry_change_request_items i
     where i.request_id = p_request_id order by i.entry_id asc for update;
    perform public.worker_identity__internal_prelock_change_request_entries(p_request_id);
    for v_item in
      select i.* from public.direct_entry_change_request_items i
       where i.request_id = p_request_id order by i.entry_id for update
    loop$new$
  );
  if v_updated = v_step1 then
    raise exception 'failed to patch direct_entry_decide_change_request for entries prelock' using errcode = '55000';
  end if;
  execute v_updated;
end
$patch_decide_change_request_worker_identity$;

create or replace function public.direct_entry_apply_change_item(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_request_id uuid,
  p_entry public.direct_entries,
  p_target_kind text,
  p_proposal jsonb,
  p_reason_id uuid
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_authz_managed boolean := false;
  v_before jsonb;
  v_after jsonb;
  v_reason_id uuid := p_reason_id;
  v_revision_id uuid;
  v_scope text;
  v_review_capability text := 'change_review';
  v_team_review boolean;
  v_team_id uuid;
  v_provider text;
  v_vendor_id text;
  v_next_collaborator_id text;
  v_candidate_collaborator_id text;
  v_date date;
  v_recruiter_id uuid;
  v_target_project_id text;
  v_count integer;
  v_document_id uuid;
  v_status_version integer;
  v_latest public.direct_entry_employment_status_events%rowtype;
  v_cccd_check jsonb := null;
begin
  select coalesce(u.authz_managed, false)
    into v_authz_managed
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id;

  v_team_review := public.direct_entry_team_leader_request_team(p_app_user_id, p_request_id) = p_entry.team_id;
  if p_target_kind = 'ENTRY_VOID' then
    if v_team_review then
      if not coalesce(v_authz_managed, false) then
        raise exception 'capability denied' using errcode = '42501';
      end if;
      perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
      if not public.direct_entry_authz__internal_has_paired_capability(
        p_app_user_id, 'team_manager_assign', 'CONTEXT_TEAM', p_entry.team_id::text
      ) then
        raise exception 'capability denied' using errcode = '42501';
      end if;
      v_scope := 'team';
      v_review_capability := 'team_manager_assign';
    else
      if not coalesce(v_authz_managed, false) then
        raise exception 'entry void review scope/capability denied' using errcode = '42501';
      end if;
      perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
      if public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_admin', 'ALL', null) then
        v_scope := 'all';
        v_review_capability := 'entry_admin';
      elsif public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_privileged_edit', 'ALL', null) then
        v_scope := 'all';
        v_review_capability := 'entry_privileged_edit';
      elsif public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'change_review', 'ALL', null) then
        v_scope := 'all';
        v_review_capability := 'change_review';
      else
        raise exception 'entry void review scope/capability denied' using errcode = '42501';
      end if;
    end if;
  elsif v_team_review then
    v_scope := 'team';
    v_review_capability := 'team_manager_assign';
  else
    v_scope := public.direct_entry_assert_entry_access(
      p_auth_subject, p_app_user_id, 'change_review', p_entry.created_by_user_id,
      p_entry.team_id, p_entry.first_work_date
    );
  end if;

  if p_target_kind = 'DOCUMENT' then
    if not coalesce(v_authz_managed, false) then
      raise exception 'capability denied' using errcode = '42501';
    end if;
    if v_scope = 'all' then
      if not (
        public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'document_view', 'ALL', null)
        and public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'document_upload', 'ALL', null)
      ) then
        raise exception 'capability denied' using errcode = '42501';
      end if;
    elsif v_scope = 'team' then
      if not (
        (
          public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'document_view', 'ALL', null)
          or (
            p_entry.team_id is not null
            and public.direct_entry_authz__internal_has_paired_capability(
              p_app_user_id, 'document_view', 'CONTEXT_TEAM', p_entry.team_id::text
            )
          )
        )
        and (
          public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'document_upload', 'ALL', null)
          or (
            p_entry.team_id is not null
            and public.direct_entry_authz__internal_has_paired_capability(
              p_app_user_id, 'document_upload', 'CONTEXT_TEAM', p_entry.team_id::text
            )
          )
        )
      ) then
        raise exception 'capability denied' using errcode = '42501';
      end if;
    else
      if not (
        public.direct_entry_has_entry_access(
          p_app_user_id, 'document_view', p_entry.created_by_user_id, p_entry.team_id, p_entry.first_work_date
        )
        and public.direct_entry_has_entry_access(
          p_app_user_id, 'document_upload', p_entry.created_by_user_id, p_entry.team_id, p_entry.first_work_date
        )
      ) then
        raise exception 'capability denied' using errcode = '42501';
      end if;
    end if;
  end if;

  if p_target_kind = 'ENTRY_VOID' then
    if p_proposal is distinct from '{}'::jsonb
       or p_entry.voided_at is not null
       or (select count(*) from public.direct_entry_change_request_items i
            where i.request_id = p_request_id and i.target_kind = 'ENTRY_VOID') <> 1
       or not exists (
         select 1 from public.direct_entry_submissions s
          where s.submission_id = p_entry.submission_id and s.state = 'SUBMITTED'
       ) then
      raise exception 'entry void target is not active' using errcode = 'PT409';
    end if;
    return public.direct_entry__internal_apply_entry_void(
      p_auth_subject,
      p_app_user_id,
      p_entry.entry_id,
      p_entry.version,
      v_reason_id,
      'change_request_approve',
      v_review_capability,
      v_scope,
      case when v_scope = 'team' then p_entry.team_id else null end
    );
  end if;

  v_before := public.direct_entry_entry_snapshot(p_entry.entry_id);
  if p_target_kind = 'ENTRY_FIELD' then
    if (p_proposal - array['project_id','first_work_date','employee_code','worker_details','recruiter_id','labor_type','collaborator_id']) <> '{}'::jsonb
       or ((p_proposal ? 'collaborator_id') and jsonb_typeof(p_proposal->'collaborator_id') not in ('string','null'))
       or p_proposal = '{}'::jsonb
       or (p_proposal ? 'worker_details'
           and public.direct_entry_w04_worker_details_allowed(p_proposal->'worker_details') is not true) then
      raise exception 'unsupported entry proposal field' using errcode = '22023';
    end if;
    v_recruiter_id := case when p_proposal ? 'recruiter_id'
      then (p_proposal->>'recruiter_id')::uuid else p_entry.recruiter_id end;
    v_date := case when p_proposal ? 'first_work_date'
      then (p_proposal->>'first_work_date')::date else p_entry.first_work_date end;
    v_target_project_id := case when p_proposal ? 'project_id'
      then p_proposal->>'project_id' else p_entry.project_id end;

    if v_recruiter_id is distinct from p_entry.recruiter_id then
      select rs.provider_type, rs.team_id, rs.vendor_id
        into v_provider, v_team_id, v_vendor_id
        from public.direct_entry__internal_resolve_recruiter_source(
          v_recruiter_id, '42501', 'provider membership denied', 'team membership denied'
        ) rs;
    else
      v_provider := p_entry.provider_type;
      v_team_id := p_entry.team_id;
      v_vendor_id := p_entry.vendor_id;
    end if;
    if v_provider <> 'hrp' then
      if p_proposal ? 'collaborator_id'
         and jsonb_typeof(p_proposal->'collaborator_id') = 'string'
         and nullif(pg_catalog.btrim(p_proposal->>'collaborator_id'), '') is not null then
        raise exception 'provider collaborator_id invalid' using errcode = '23514';
      end if;
      v_next_collaborator_id := null::text;
    elsif p_proposal ? 'collaborator_id' then
      v_candidate_collaborator_id := nullif(
        pg_catalog.btrim(case when jsonb_typeof(p_proposal->'collaborator_id') = 'string' then p_proposal->>'collaborator_id' else null end),
        ''
      );
      if v_candidate_collaborator_id is null then
        v_next_collaborator_id := null::text;
      elsif v_candidate_collaborator_id is distinct from p_entry.collaborator_id then
        v_next_collaborator_id := public.direct_entry_resolve_entry_collaborator_id(
          v_candidate_collaborator_id, v_provider, true
        );
      else
        v_next_collaborator_id := p_entry.collaborator_id;
      end if;
    else
      v_next_collaborator_id := p_entry.collaborator_id;
    end if;

    if v_team_review then
      if v_team_id is distinct from p_entry.team_id then
        raise exception 'entry scope/capability denied' using errcode = '42501';
      end if;
      if (p_proposal ? 'recruiter_id' or p_proposal ? 'project_id' or p_proposal ? 'first_work_date')
         and (not public.direct_entry_project_team_scope_effective(p_entry.project_id, v_team_id)
           or not public.direct_entry_project_team_scope_effective(v_target_project_id, v_team_id)) then
        raise exception 'team leader project scope denied' using errcode = '42501';
      end if;
    else
      perform public.direct_entry_assert_entry_access(
        p_auth_subject, p_app_user_id, 'change_review',
        p_entry.created_by_user_id, v_team_id, v_date, v_scope
      );
    end if;

    if p_proposal ? 'worker_details' then
      v_cccd_check := public.worker_identity__internal_assert_entry_cccd_mutation_allowed(
        p_auth_subject,
        p_app_user_id,
        p_entry,
        p_proposal->'worker_details',
        (v_scope <> 'all' and p_entry.worker_id is not null)
      );
    end if;

    if (
         p_entry.worker_id is not null
         or (coalesce((case when p_proposal ? 'worker_details' then p_proposal->'worker_details' else p_entry.worker_details end)->'national_id'->>'state', 'omitted') = 'provided'
             and public.worker_identity_normalize_cccd_12((case when p_proposal ? 'worker_details' then p_proposal->'worker_details' else p_entry.worker_details end)->'national_id'->>'value') is not null)
       )
       and (
         v_target_project_id is distinct from p_entry.project_id
         or v_date is distinct from p_entry.first_work_date
         or (v_cccd_check is not null and coalesce((v_cccd_check->>'cccd_changed')::boolean, false))
       ) then
      perform public.worker_identity__internal_assert_no_duplicate_episode(
        p_entry.worker_id,
        v_target_project_id,
        v_date,
        p_entry.entry_id,
        p_entry.submission_id,
        case
          when coalesce((case when p_proposal ? 'worker_details' then p_proposal->'worker_details' else p_entry.worker_details end)->'national_id'->>'state', 'omitted') = 'provided'
            then public.worker_identity_normalize_cccd_12((case when p_proposal ? 'worker_details' then p_proposal->'worker_details' else p_entry.worker_details end)->'national_id'->>'value')
          else null
        end
      );
    end if;

    update public.direct_entries set
      project_id = v_target_project_id,
      first_work_date = v_date,
      employee_code = case when p_proposal ? 'employee_code' then p_proposal->>'employee_code' else employee_code end,
      worker_details = case when p_proposal ? 'worker_details' then p_proposal->'worker_details' else worker_details end,
      recruiter_id = v_recruiter_id,
      team_id = v_team_id,
      provider_type = v_provider,
      vendor_id = v_vendor_id,
      collaborator_id = v_next_collaborator_id,
      labor_type = case when p_proposal ? 'labor_type' then p_proposal->>'labor_type' else labor_type end,
      version = version + 1
     where entry_id = p_entry.entry_id;

    if p_entry.worker_id is not null and (p_proposal ? 'employee_code') then
      perform public.worker_identity__internal_register_entry_alias(
        p_entry.worker_id, p_entry.entry_id, p_proposal->>'employee_code'
      );
    end if;
  elsif p_target_kind = 'PAYMENT' then
    if (p_proposal - array['state','account_number','bank_id','account_holder_name']) <> '{}'::jsonb then
      raise exception 'unsupported payment proposal field' using errcode = '22023';
    end if;
    insert into public.direct_entry_payments (
      entry_id, state, account_number, bank_id, account_holder_name, version
    ) values (
      p_entry.entry_id, p_proposal->>'state', p_proposal->>'account_number',
      p_proposal->>'bank_id', p_proposal->>'account_holder_name', 1
    ) on conflict (entry_id) do update set
      state = excluded.state, account_number = excluded.account_number,
      bank_id = excluded.bank_id, account_holder_name = excluded.account_holder_name,
      version = public.direct_entry_payments.version + 1, updated_at = now();
    update public.direct_entries set version = version + 1 where entry_id = p_entry.entry_id;
  elsif p_target_kind = 'WORK_STATUS' then
    if (p_proposal - array['status','effective_date','leave_reason']) <> '{}'::jsonb then
      raise exception 'unsupported status proposal field' using errcode = '22023';
    end if;
    select * into v_latest from public.direct_entry_employment_status_events
     where entry_id = p_entry.entry_id order by version desc limit 1 for update;
    v_status_version := coalesce(v_latest.version, 0) + 1;
    insert into public.direct_entry_employment_status_events (
      entry_id, status, effective_date, leave_date, leave_reason_text,
      version, actor_user_id, reason_id, supersedes_event_id
    ) values (
      p_entry.entry_id, p_proposal->>'status', (p_proposal->>'effective_date')::date,
      case when p_proposal->>'status' = 'OFF' then (p_proposal->>'effective_date')::date end,
      case when p_proposal->>'status' = 'OFF' then p_proposal->>'leave_reason' end,
      v_status_version, p_app_user_id, v_reason_id, null
    );
    update public.direct_entries set version = version + 1 where entry_id = p_entry.entry_id;
  elsif p_target_kind = 'DOCUMENT' then
    if (p_proposal - array['document_type','idempotency_key','checksum_sha256','size_bytes','mime_type']) <> '{}'::jsonb then
      raise exception 'unsupported document proposal field' using errcode = '22023';
    end if;
    select document_id into v_document_id
      from public.direct_entry_create_document_record(
        p_entry.candidate_id, p_proposal->>'document_type',
        p_proposal->>'idempotency_key', p_proposal->>'checksum_sha256',
        (p_proposal->>'size_bytes')::bigint, p_proposal->>'mime_type', p_app_user_id
      );
    update public.direct_entries set version = version + 1 where entry_id = p_entry.entry_id;
  else
    raise exception 'unsupported change target' using errcode = '22023';
  end if;
  v_after := public.direct_entry_entry_snapshot(p_entry.entry_id);
  v_revision_id := public.direct_entry_write_revision(
    p_entry.entry_id, p_app_user_id, v_reason_id, v_before, v_after, p_entry.version + 1
  );

  if p_target_kind = 'ENTRY_FIELD'
     and (p_proposal ? 'worker_details')
     and (
       p_entry.worker_id is not null
       or (v_cccd_check is not null and coalesce((v_cccd_check->>'cccd_changed')::boolean, false))
     ) then
    perform public.worker_identity__internal_sync_profile_from_entry_edit(
      p_entry.entry_id,
      coalesce(nullif(v_cccd_check->>'worker_id', '')::uuid, p_entry.worker_id),
      case when p_proposal ? 'employee_code' then p_proposal->>'employee_code' else p_entry.employee_code end,
      p_entry.worker_details,
      p_proposal->'worker_details',
      coalesce((v_cccd_check->>'cccd_changed')::boolean, false),
      nullif(v_cccd_check->>'new_cccd', ''),
      p_app_user_id,
      'PRIVILEGED_EDIT',
      v_reason_id,
      null
    );
  end if;

  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref,
    scope_kind, scope_team_id, outcome, reason_id, revision_id, changed_fields
  ) values (
    p_auth_subject, p_app_user_id, 'change_request_approve', v_review_capability,
    p_entry.entry_id::text, v_scope,
    case when v_scope = 'team' then
      case when p_target_kind = 'ENTRY_FIELD' then v_team_id else p_entry.team_id end
      else null end,
    'APPLIED', v_reason_id, v_revision_id, array[p_target_kind]
  );
  return v_revision_id;
end;
$function$;

revoke all on function public.direct_entry_apply_change_item(
  uuid, uuid, uuid, public.direct_entries, text, jsonb, uuid
) from public, anon, authenticated, service_role;

-- C.2(h) direct_entry_resolve_cccd_review, direct_entry_apply_cccd_manual_resolution,
--        direct_entry_complete_cccd_qr_extraction
create or replace function public.direct_entry_resolve_cccd_review(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_entry_id uuid,
  p_expected_entry_version integer,
  p_action text,
  p_payload jsonb default '{}'::jsonb,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_entry public.direct_entries%rowtype;
  v_submission_state text;
  v_rec public.direct_entry_cccd_reconciliations%rowtype;
  v_has_rec boolean := false;
  v_is_full_admin boolean := false;
  v_team_leader_team_id uuid := null;
  v_authority text;
  v_scope_kind text;
  v_key text := nullif(btrim(p_idempotency_key), '');
  v_payload jsonb := coalesce(p_payload, '{}'::jsonb);
  v_prior jsonb;
  v_note text;
  v_new_cccd text;
  v_apply_blank boolean := true;
  v_overwrite_existing boolean := true;
  v_best_qr record;
  v_has_best_qr boolean := false;
  v_qr_cccd text := null;
  v_qr_data jsonb := null;
  v_requested_fields text[] := '{}'::text[];
  v_field text;
  v_field_state text;
  v_prev_worker jsonb;
  v_next_worker jsonb;
  v_changed_fields text[] := '{}'::text[];
  v_before jsonb;
  v_after jsonb;
  v_reason_id uuid;
  v_revision_id uuid;
  v_next_status text;
  v_resolution_action text := null;
  v_resolved_at timestamptz := null;
  v_resolved_by uuid := null;
  v_cccd_check jsonb := null;
  v_result jsonb;
  v_linked_id uuid;
  v_before_guc_key text;
  v_had_before_guc boolean;
  v_peek_worker_id uuid := null;
  v_peek_canon_worker_id uuid := null;
  v_lock_worker_id uuid := null;
  v_peek_entry_cccd text := null;
  v_peek_wp_cccd text := null;
  v_peek_target_cccd text := null;
  v_wp_lock public.worker_profiles%rowtype;
begin
  if p_entry_id is null or p_expected_entry_version is null or p_expected_entry_version < 1 then
    raise exception 'entry and expected version required' using errcode = '22023';
  end if;
  if p_action is null or p_action not in ('UPDATE_ENTERED_CCCD', 'STANDARDIZE_FROM_QR') then
    raise exception 'invalid cccd review action' using errcode = '22023';
  end if;
  if jsonb_typeof(v_payload) <> 'object' then
    raise exception 'invalid cccd review payload' using errcode = '22023';
  end if;
  if v_key is not null and length(v_key) > 128 then
    raise exception 'idempotency key too long' using errcode = '22023';
  end if;

  v_note := nullif(btrim(coalesce(v_payload->>'note', '')), '');
  if v_note is not null and length(v_note) > 4000 then
    raise exception 'note too long' using errcode = '22023';
  end if;

  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  begin
    perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);
    v_is_full_admin := true;
  exception when insufficient_privilege then
    v_is_full_admin := false;
  end;

  begin
    v_team_leader_team_id := public.direct_entry_assert_team_leader_current_team(
      p_auth_subject, p_app_user_id, null
    );
  exception when insufficient_privilege then
    v_team_leader_team_id := null;
  end;

  -- Unlocked peek + authority check BEFORE idempotency and locks
  select * into v_entry
    from public.direct_entries e
   where e.entry_id = p_entry_id
     and e.deleted_at is null
     and e.voided_at is null;
  if not found then
    raise exception 'entry not found' using errcode = 'P0002';
  end if;

  select s.state into v_submission_state
    from public.direct_entry_submissions s
   where s.submission_id = v_entry.submission_id;

  v_authority := public.direct_entry__internal_resolve_cccd_review_authority(
    p_auth_subject,
    p_app_user_id,
    v_entry.created_by_user_id,
    v_entry.team_id,
    v_entry.project_id,
    v_is_full_admin,
    v_team_leader_team_id
  );
  if v_authority is null then
    raise exception 'cccd review resolve denied' using errcode = '42501';
  end if;

  v_scope_kind := case
    when v_authority in ('admin_all', 'privileged_all', 'all') then 'all'
    when v_authority in ('privileged_team', 'team_leader', 'team') then 'team'
    when v_authority = 'project_manager' then 'project'
    else 'own'
  end;

  if v_key is not null then
    v_prior := public.direct_entry_idempotency_begin(
      p_app_user_id,
      'cccd_review_resolve',
      v_key,
      public.direct_entry_payload_hash(pg_catalog.jsonb_build_object(
        'entry_id', p_entry_id,
        'expected_entry_version', p_expected_entry_version,
        'action', p_action,
        'payload', v_payload
      ))
    );
    if v_prior is not null then
      return v_prior || pg_catalog.jsonb_build_object('reused', true);
    end if;
  end if;

  -- Tier 2a/2b -> Tier 3b -> Tier 4c (global deadlock-free lock order)
  v_peek_worker_id := v_entry.worker_id;
  if v_entry.worker_details->'national_id'->>'state' = 'provided' then
    v_peek_entry_cccd := public.worker_identity_normalize_cccd_12(v_entry.worker_details->'national_id'->>'value');
  end if;
  if v_peek_worker_id is not null then
    v_peek_canon_worker_id := public.worker_identity__internal_resolve_canonical_worker_id(v_peek_worker_id);
    if v_peek_canon_worker_id is not null then
      select case when wp.national_id_kind = 'CCCD_12' then wp.national_id_normalized else null end
        into v_peek_wp_cccd
        from public.worker_profiles wp
       where wp.worker_id = v_peek_canon_worker_id;
    end if;
  end if;
  if p_action = 'UPDATE_ENTERED_CCCD' then
    v_peek_target_cccd := public.worker_identity_normalize_cccd_12(v_payload->>'national_id');
  else
    select public.worker_identity_normalize_cccd_12(q.candidate_data->>'national_id')
      into v_peek_target_cccd
      from public.direct_entry_current_documents cd
      join public.direct_entry_cccd_qr_extractions q
        on q.document_id = cd.document_id
     where cd.candidate_id = v_entry.candidate_id
       and cd.document_type in ('CCCD_FRONT', 'CCCD_BACK')
       and cd.mime_type in ('image/jpeg', 'image/png')
       and q.status = 'SUCCEEDED'
       and q.candidate_data is not null
     order by
       case when cd.document_type = 'CCCD_FRONT' then 0 else 1 end asc,
       cd.version desc
     limit 1;
  end if;

  perform public.worker_identity__internal_lock_cccds(array[v_peek_entry_cccd, v_peek_wp_cccd, v_peek_target_cccd]);
  if v_peek_canon_worker_id is not null and v_peek_wp_cccd is null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('worker_identity_profile:' || v_peek_canon_worker_id::text, 0)
    );
  end if;

  -- Tier 3b: lock canonical worker_profile BEFORE Tier 4c direct_entries
  select public.worker_identity__internal_resolve_canonical_worker_id(e.worker_id)
    into v_lock_worker_id
    from public.direct_entries e
   where e.entry_id = p_entry_id;
  if v_lock_worker_id is not null and v_lock_worker_id is distinct from v_peek_canon_worker_id then
    raise exception 'entry version conflict' using errcode = '40001';
  end if;
  if v_lock_worker_id is not null then
    select wp.*
      into v_wp_lock
      from public.worker_profiles wp
     where wp.worker_id = v_lock_worker_id
     for update;
    if found and v_wp_lock.merged_into_worker_id is null
       and (case when v_wp_lock.national_id_kind = 'CCCD_12' then v_wp_lock.national_id_normalized else null end)
           is distinct from v_peek_wp_cccd then
      raise exception 'entry version conflict' using errcode = '40001';
    end if;
  end if;

  -- Tier 4c: lock target entry + active sibling entries in ORDER BY entry_id ASC
  if v_lock_worker_id is not null then
    perform 1
      from public.direct_entries e
     where e.entry_id = p_entry_id
        or (e.worker_id = v_lock_worker_id and e.deleted_at is null and e.voided_at is null)
     order by e.entry_id asc
     for update;
  end if;
  select * into v_entry
    from public.direct_entries e
   where e.entry_id = p_entry_id
     and e.deleted_at is null
     and e.voided_at is null
   for update;
  if not found then
    raise exception 'entry not found' using errcode = 'P0002';
  end if;

  select s.state into v_submission_state
    from public.direct_entry_submissions s
   where s.submission_id = v_entry.submission_id;

  select * into v_rec
    from public.direct_entry_cccd_reconciliations r
   where r.entry_id = p_entry_id
   for update;
  v_has_rec := found;

  if v_entry.version <> p_expected_entry_version
     or v_entry.worker_id is distinct from v_peek_worker_id
     or (case when v_entry.worker_details->'national_id'->>'state' = 'provided'
              then public.worker_identity_normalize_cccd_12(v_entry.worker_details->'national_id'->>'value')
              else null end) is distinct from v_peek_entry_cccd then
    raise exception 'entry version conflict' using errcode = '40001';
  end if;

  select cd.document_id,
         cd.document_type,
         cd.version as document_version,
         q.extraction_id,
         q.candidate_data,
         q.applied_fields
    into v_best_qr
    from public.direct_entry_current_documents cd
    join public.direct_entry_cccd_qr_extractions q
      on q.document_id = cd.document_id
   where cd.candidate_id = v_entry.candidate_id
     and cd.document_type in ('CCCD_FRONT', 'CCCD_BACK')
     and cd.mime_type in ('image/jpeg', 'image/png')
     and q.status = 'SUCCEEDED'
     and q.candidate_data is not null
   order by
     case when cd.document_type = 'CCCD_FRONT' then 0 else 1 end asc,
     cd.version desc
   limit 1;
  v_has_best_qr := found;

  if v_has_best_qr then
    v_qr_data := v_best_qr.candidate_data;
    v_qr_cccd := nullif(btrim(coalesce(v_qr_data->>'national_id', '')), '');
    if p_action = 'STANDARDIZE_FROM_QR'
       and public.worker_identity_normalize_cccd_12(v_qr_cccd) is distinct from v_peek_target_cccd then
      raise exception 'entry version conflict' using errcode = '40001';
    end if;
  end if;

  v_prev_worker := v_entry.worker_details;
  v_next_worker := v_entry.worker_details;

  if p_action = 'UPDATE_ENTERED_CCCD' then
    v_new_cccd := nullif(btrim(coalesce(v_payload->>'national_id', '')), '');
    if v_new_cccd is null or v_new_cccd !~ '^[0-9]{12}$' or v_new_cccd = '000000000000' then
      raise exception 'invalid entered national_id' using errcode = '22023';
    end if;

    if v_payload ? 'apply_blank_fields_from_qr'
       and jsonb_typeof(v_payload->'apply_blank_fields_from_qr') = 'boolean' then
      v_apply_blank := (v_payload->>'apply_blank_fields_from_qr')::boolean;
    end if;

    if coalesce(v_next_worker->'national_id'->>'value', '') is distinct from v_new_cccd
       or coalesce(v_next_worker->'national_id'->>'state', 'omitted') <> 'provided' then
      v_next_worker := jsonb_set(
        v_next_worker,
        array['national_id'],
        jsonb_build_object('state', 'provided', 'value', v_new_cccd),
        true
      );
      v_changed_fields := array_append(v_changed_fields, 'national_id');
    end if;

    if v_has_best_qr and v_qr_cccd = v_new_cccd then
      if v_apply_blank then
        if length(btrim(coalesce(v_next_worker->>'display_name', ''))) = 0
           and length(btrim(coalesce(v_qr_data->>'display_name', ''))) between 1 and 256 then
          v_next_worker := jsonb_set(
            v_next_worker,
            array['display_name'],
            to_jsonb(btrim(v_qr_data->>'display_name')),
            true
          );
          v_changed_fields := array_append(v_changed_fields, 'display_name');
        end if;

        foreach v_field in array array[
          'date_of_birth',
          'gender',
          'address',
          'national_id_issued_at'
        ] loop
          v_field_state := coalesce(v_next_worker->v_field->>'state', 'omitted');
          if v_field_state in ('omitted', 'unknown')
             and v_qr_data ? v_field
             and jsonb_typeof(v_qr_data->v_field) = 'string'
             and length(btrim(v_qr_data->>v_field)) > 0 then
            v_next_worker := jsonb_set(
              v_next_worker,
              array[v_field],
              jsonb_build_object('state', 'provided', 'value', v_qr_data->>v_field),
              true
            );
            v_changed_fields := array_append(v_changed_fields, v_field);
          end if;
        end loop;
      end if;

      v_next_status := 'RESOLVED_EDITED_CCCD';
      v_resolution_action := 'UPDATE_ENTERED_CCCD';
      v_resolved_at := clock_timestamp();
      v_resolved_by := p_app_user_id;
    elsif v_has_best_qr and v_qr_cccd <> v_new_cccd then
      v_next_status := 'MISMATCH';
      v_resolution_action := null;
      v_resolved_at := null;
      v_resolved_by := null;
    else
      v_next_status := coalesce(v_rec.status, 'PENDING');
      v_resolution_action := null;
      v_resolved_at := null;
      v_resolved_by := null;
    end if;

  elsif p_action = 'STANDARDIZE_FROM_QR' then
    if not v_has_best_qr or v_qr_data is null or v_qr_cccd is null then
      raise exception 'cannot standardize from qr without succeeded extraction' using errcode = '22023';
    end if;

    if v_payload ? 'overwrite_existing'
       and jsonb_typeof(v_payload->'overwrite_existing') = 'boolean' then
      v_overwrite_existing := (v_payload->>'overwrite_existing')::boolean;
    end if;

    if v_payload ? 'fields' and jsonb_typeof(v_payload->'fields') = 'array' then
      select coalesce(array_agg(value::text), '{}'::text[])
        into v_requested_fields
        from jsonb_array_elements_text(v_payload->'fields') as value;
    else
      v_requested_fields := array[
        'national_id',
        'display_name',
        'date_of_birth',
        'gender',
        'address',
        'national_id_issued_at'
      ];
    end if;

    if exists (
      select 1
        from unnest(v_requested_fields) as f
       where f not in (
         'national_id',
         'display_name',
         'date_of_birth',
         'gender',
         'address',
         'national_id_issued_at'
       )
    ) then
      raise exception 'unsupported field in standardize_from_qr' using errcode = '22023';
    end if;

    if coalesce(v_next_worker->'national_id'->>'value', '') is distinct from v_qr_cccd then
      if not ('national_id' = any(v_requested_fields)) then
        raise exception 'national_id must be standardized to resolve cccd mismatch' using errcode = '22023';
      end if;
      v_next_worker := jsonb_set(
        v_next_worker,
        array['national_id'],
        jsonb_build_object('state', 'provided', 'value', v_qr_cccd),
        true
      );
      v_changed_fields := array_append(v_changed_fields, 'national_id');
    end if;

    if 'display_name' = any(v_requested_fields)
       and length(btrim(coalesce(v_qr_data->>'display_name', ''))) between 1 and 256 then
      if v_overwrite_existing or length(btrim(coalesce(v_next_worker->>'display_name', ''))) = 0 then
        if coalesce(v_next_worker->>'display_name', '') is distinct from btrim(v_qr_data->>'display_name') then
          v_next_worker := jsonb_set(
            v_next_worker,
            array['display_name'],
            to_jsonb(btrim(v_qr_data->>'display_name')),
            true
          );
          v_changed_fields := array_append(v_changed_fields, 'display_name');
        end if;
      end if;
    end if;

    foreach v_field in array array[
      'date_of_birth',
      'gender',
      'address',
      'national_id_issued_at'
    ] loop
      if v_field = any(v_requested_fields)
         and v_qr_data ? v_field
         and jsonb_typeof(v_qr_data->v_field) = 'string'
         and length(btrim(v_qr_data->>v_field)) > 0 then
        v_field_state := coalesce(v_next_worker->v_field->>'state', 'omitted');
        if v_overwrite_existing or v_field_state in ('omitted', 'unknown') then
          if v_field_state <> 'provided'
             or coalesce(v_next_worker->v_field->>'value', '') is distinct from (v_qr_data->>v_field) then
            v_next_worker := jsonb_set(
              v_next_worker,
              array[v_field],
              jsonb_build_object('state', 'provided', 'value', v_qr_data->>v_field),
              true
            );
            v_changed_fields := array_append(v_changed_fields, v_field);
          end if;
        end if;
      end if;
    end loop;

    v_next_status := 'RESOLVED_FROM_QR';
    v_resolution_action := 'STANDARDIZE_FROM_QR';
    v_resolved_at := clock_timestamp();
    v_resolved_by := p_app_user_id;
  end if;

  if not public.direct_entry_valid_worker_details(v_next_worker) then
    raise exception 'invalid worker details after cccd review resolution' using errcode = '22023';
  end if;

  -- Close security holes: block creator_own CCCD mutation on SUBMITTED or linked entries,
  -- enforce worker account CCCD lock, canonical hold/dup guard, and full-worker scope.
  if 'national_id' = any(v_changed_fields) then
    if v_authority = 'creator_own'
       and (v_submission_state = 'SUBMITTED' or v_entry.worker_id is not null) then
      raise exception 'cccd review resolve denied' using errcode = '42501';
    end if;

    v_cccd_check := public.worker_identity__internal_assert_entry_cccd_mutation_allowed(
      p_auth_subject,
      p_app_user_id,
      v_entry,
      v_next_worker,
      (v_entry.worker_id is not null and v_authority not in ('admin_all', 'privileged_all', 'all'))
    );
  end if;

  if p_action = 'UPDATE_ENTERED_CCCD' and v_has_best_qr and v_qr_cccd = v_new_cccd then
    update public.direct_entry_cccd_qr_extractions
       set reconciliation_status = 'RESOLVED_EDITED_CCCD',
           updated_at = clock_timestamp()
     where extraction_id = v_best_qr.extraction_id;
  elsif p_action = 'STANDARDIZE_FROM_QR' and v_has_best_qr then
    update public.direct_entry_cccd_qr_extractions
       set reconciliation_status = 'RESOLVED_FROM_QR',
           applied_fields = (
             select coalesce(array_agg(distinct f order by f), '{}'::text[])
               from unnest(v_best_qr.applied_fields || v_changed_fields) as f
           ),
           updated_at = clock_timestamp()
     where extraction_id = v_best_qr.extraction_id;
  end if;

  v_before := public.direct_entry_entry_snapshot(p_entry_id);
  v_reason_id := public.direct_entry_reason(
    p_app_user_id,
    coalesce(v_note, 'CCCD review action: ' || p_action)
  );

  update public.direct_entries
     set worker_details = v_next_worker,
         version = version + 1
   where entry_id = p_entry_id
   returning * into v_entry;

  v_after := public.direct_entry_entry_snapshot(p_entry_id);
  v_revision_id := public.direct_entry_write_revision(
    p_entry_id, p_app_user_id, v_reason_id,
    v_before, v_after, v_entry.version
  );

  if v_entry.worker_id is not null
     or (v_cccd_check is not null and coalesce((v_cccd_check->>'cccd_changed')::boolean, false)) then
    perform public.worker_identity__internal_sync_profile_from_entry_edit(
      v_entry.entry_id,
      coalesce(nullif(v_cccd_check->>'worker_id', '')::uuid, v_entry.worker_id),
      v_entry.employee_code,
      v_prev_worker,
      v_next_worker,
      coalesce((v_cccd_check->>'cccd_changed')::boolean, false),
      nullif(v_cccd_check->>'new_cccd', ''),
      p_app_user_id,
      'PRIVILEGED_EDIT',
      v_reason_id,
      v_note
    );
  elsif v_entry.worker_id is null
        and public.worker_identity_normalize_cccd_12(v_next_worker->'national_id'->>'value') is not null
        and pg_catalog.length(pg_catalog.btrim(coalesce(v_next_worker->>'display_name', ''))) between 1 and 256 then
    perform public.worker_identity__internal_assert_no_duplicate_episode(
      null,
      v_entry.project_id,
      v_entry.first_work_date,
      v_entry.entry_id,
      v_entry.submission_id,
      public.worker_identity_normalize_cccd_12(v_next_worker->'national_id'->>'value')
    );
    v_linked_id := public.worker_identity__internal_link_entry(
      v_entry.entry_id, v_entry.employee_code, v_next_worker, p_app_user_id, 'INTAKE_CREATE', true
    );
    if v_linked_id is not null then
      perform public.worker_identity__internal_assert_no_duplicate_episode(
        v_linked_id, v_entry.project_id, v_entry.first_work_date, v_entry.entry_id, v_entry.submission_id,
        public.worker_identity_normalize_cccd_12(v_next_worker->'national_id'->>'value')
      );
      v_before_guc_key := 'bi.worker_edit_history_before_' || pg_catalog.replace(v_entry.entry_id::text, '-', '');
      v_had_before_guc := nullif(pg_catalog.current_setting(v_before_guc_key, true), '') is not null;
      perform pg_catalog.set_config('app.worker_identity_linking', 'true', true);
      update public.direct_entries set worker_id = v_linked_id
       where entry_id = v_entry.entry_id and worker_id is null;
      perform pg_catalog.set_config('app.worker_identity_linking', '', true);
      if not v_had_before_guc then
        perform pg_catalog.set_config(v_before_guc_key, '', true);
      end if;
    end if;
  end if;

  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref, scope_kind,
    scope_team_id, outcome, reason_id, revision_id, changed_fields
  ) values (
    p_auth_subject,
    p_app_user_id,
    case
      when p_action = 'UPDATE_ENTERED_CCCD' then 'cccd_review_update_entered_cccd'
      else 'cccd_review_standardize_from_qr'
    end,
    'entry_create',
    p_entry_id::text,
    v_scope_kind,
    case when v_scope_kind = 'team' then v_entry.team_id else null end,
    'APPLIED',
    v_reason_id,
    v_revision_id,
    case
      when cardinality(v_changed_fields) > 0 then v_changed_fields
      else array['cccd_reconciliation_status']
    end
  );

  insert into public.direct_entry_cccd_reconciliations (
    entry_id, candidate_id, status, entered_national_id, qr_national_id,
    matched_document_id, matched_document_type, matched_document_version,
    extracted_fields, auto_applied_fields, last_error_code, last_error_field,
    resolved_at, resolved_by_user_id, resolution_action, resolution_note,
    last_idempotency_key, updated_at
  ) values (
    v_entry.entry_id,
    v_entry.candidate_id,
    v_next_status,
    v_next_worker->'national_id'->>'value',
    v_qr_cccd,
    case when v_has_best_qr then v_best_qr.document_id else v_rec.matched_document_id end,
    case when v_has_best_qr then v_best_qr.document_type else v_rec.matched_document_type end,
    case when v_has_best_qr then v_best_qr.document_version else v_rec.matched_document_version end,
    case when v_has_best_qr then v_qr_data - 'legacy_national_id' else coalesce(v_rec.extracted_fields, '{}'::jsonb) end,
    case
      when v_has_rec then (
        select coalesce(array_agg(distinct f order by f), '{}'::text[])
          from unnest(v_rec.auto_applied_fields || v_changed_fields) as f
      )
      else v_changed_fields
    end,
    case when v_has_best_qr then null else v_rec.last_error_code end,
    case when v_has_best_qr then null else v_rec.last_error_field end,
    v_resolved_at,
    v_resolved_by,
    v_resolution_action,
    v_note,
    v_key,
    clock_timestamp()
  )
  on conflict (entry_id) do update
    set status = excluded.status,
        entered_national_id = excluded.entered_national_id,
        qr_national_id = excluded.qr_national_id,
        matched_document_id = excluded.matched_document_id,
        matched_document_type = excluded.matched_document_type,
        matched_document_version = excluded.matched_document_version,
        extracted_fields = excluded.extracted_fields,
        auto_applied_fields = excluded.auto_applied_fields,
        last_error_code = excluded.last_error_code,
        last_error_field = excluded.last_error_field,
        resolved_at = excluded.resolved_at,
        resolved_by_user_id = excluded.resolved_by_user_id,
        resolution_action = excluded.resolution_action,
        resolution_note = excluded.resolution_note,
        last_idempotency_key = coalesce(excluded.last_idempotency_key, public.direct_entry_cccd_reconciliations.last_idempotency_key),
        updated_at = clock_timestamp()
  returning * into v_rec;

  v_result := jsonb_build_object(
    'entry_id', v_entry.entry_id,
    'entry_version', v_entry.version,
    'reused', false,
    'changed_fields', to_jsonb(v_changed_fields),
    'reconciliation', public.direct_entry__internal_project_cccd_reconciliation(v_rec),
    'worker_details', v_entry.worker_details
  );

  if v_key is not null then
    perform public.direct_entry_idempotency_finish(
      p_app_user_id, 'cccd_review_resolve', v_key, v_result
    );
  end if;

  return v_result;
end;
$function$;

revoke all on function public.direct_entry_resolve_cccd_review(
  uuid, uuid, uuid, integer, text, jsonb, text
) from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_resolve_cccd_review(
  uuid, uuid, uuid, integer, text, jsonb, text
) to service_role;

create or replace function public.direct_entry_apply_cccd_manual_resolution(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_entry_id uuid,
  p_expected_entry_version integer,
  p_payload jsonb,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_entry public.direct_entries%rowtype;
  v_submission_state text;
  v_rec public.direct_entry_cccd_reconciliations%rowtype;
  v_has_rec boolean := false;
  v_is_full_admin boolean := false;
  v_team_leader_team_id uuid := null;
  v_authority text;
  v_scope_kind text;
  v_key text := nullif(btrim(p_idempotency_key), '');
  v_prior jsonb;
  v_note text;
  v_national_id text;
  v_display_name text;
  v_dob text;
  v_gender text;
  v_address text;
  v_issued_at text;
  v_field text;
  v_field_value text;
  v_prev_worker jsonb;
  v_next_worker jsonb;
  v_changed_fields text[] := '{}'::text[];
  v_before jsonb;
  v_after jsonb;
  v_reason_id uuid;
  v_revision_id uuid;
  v_best_qr record;
  v_has_best_qr boolean := false;
  v_qr_national_id text;
  v_cccd_check jsonb := null;
  v_result jsonb;
  v_linked_id uuid;
  v_before_guc_key text;
  v_had_before_guc boolean;
  v_peek_worker_id uuid := null;
  v_peek_canon_worker_id uuid := null;
  v_lock_worker_id uuid := null;
  v_peek_entry_cccd text := null;
  v_peek_wp_cccd text := null;
  v_wp_lock public.worker_profiles%rowtype;
begin
  if p_entry_id is null or p_expected_entry_version is null or p_expected_entry_version < 1
     or p_payload is null or jsonb_typeof(p_payload) <> 'object'
     or not (p_payload ?& array['national_id', 'display_name'])
     or p_payload - array[
       'national_id', 'display_name', 'date_of_birth', 'gender', 'address',
       'national_id_issued_at', 'reason', 'note'
     ] <> '{}'::jsonb
     or v_key is null or length(v_key) > 128 then
    raise exception 'invalid manual cccd review request' using errcode = '22023';
  end if;

  if jsonb_typeof(p_payload->'national_id') <> 'string'
     or jsonb_typeof(p_payload->'display_name') <> 'string'
     or (p_payload ? 'date_of_birth' and jsonb_typeof(p_payload->'date_of_birth') not in ('string', 'null'))
     or (p_payload ? 'gender' and jsonb_typeof(p_payload->'gender') not in ('string', 'null'))
     or (p_payload ? 'address' and jsonb_typeof(p_payload->'address') not in ('string', 'null'))
     or (p_payload ? 'national_id_issued_at' and jsonb_typeof(p_payload->'national_id_issued_at') not in ('string', 'null')) then
    raise exception 'invalid manual cccd review fields' using errcode = '22023';
  end if;

  v_national_id := btrim(p_payload->>'national_id');
  v_display_name := btrim(p_payload->>'display_name');
  v_dob := nullif(btrim(coalesce(p_payload->>'date_of_birth', '')), '');
  v_gender := nullif(btrim(coalesce(p_payload->>'gender', '')), '');
  v_address := nullif(btrim(coalesce(p_payload->>'address', '')), '');
  v_issued_at := nullif(btrim(coalesce(p_payload->>'national_id_issued_at', '')), '');
  v_note := nullif(btrim(coalesce(p_payload->>'reason', p_payload->>'note', '')), '');

  if v_national_id !~ '^[0-9]{12}$' or v_national_id = '000000000000'
     or length(v_display_name) > 256
     or v_display_name ~ '[[:cntrl:]]'
     or (v_dob is not null and length(v_dob) > 10)
     or (v_gender is not null and v_gender not in ('MALE', 'FEMALE', 'OTHER'))
     or (v_address is not null and (length(v_address) > 1024 or v_address ~ '[[:cntrl:]]'))
     or (v_issued_at is not null and length(v_issued_at) > 10)
     or (v_note is not null and length(v_note) > 4000) then
    raise exception 'invalid manual cccd review value' using errcode = '22023';
  end if;

  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
  begin
    perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);
    v_is_full_admin := true;
  exception when insufficient_privilege then
    v_is_full_admin := false;
  end;
  begin
    v_team_leader_team_id := public.direct_entry_assert_team_leader_current_team(
      p_auth_subject, p_app_user_id, null
    );
  exception when insufficient_privilege then
    v_team_leader_team_id := null;
  end;

  -- Unlocked peek + authority check BEFORE idempotency and locks
  select * into v_entry
    from public.direct_entries e
   where e.entry_id = p_entry_id and e.deleted_at is null and e.voided_at is null;
  if not found then
    raise exception 'entry not found' using errcode = 'P0002';
  end if;

  select s.state into v_submission_state
    from public.direct_entry_submissions s
   where s.submission_id = v_entry.submission_id;

  v_authority := public.direct_entry__internal_resolve_cccd_review_authority(
    p_auth_subject, p_app_user_id, v_entry.created_by_user_id, v_entry.team_id,
    v_entry.project_id, v_is_full_admin, v_team_leader_team_id
  );
  if v_authority is null then
    raise exception 'cccd review resolve denied' using errcode = '42501';
  end if;
  v_scope_kind := case
    when v_authority in ('admin_all', 'privileged_all', 'all') then 'all'
    when v_authority in ('privileged_team', 'team_leader', 'team') then 'team'
    when v_authority = 'project_manager' then 'project'
    else 'own'
  end;

  v_prior := public.direct_entry_idempotency_begin(
    p_app_user_id,
    'cccd_manual_resolution',
    v_key,
    public.direct_entry_payload_hash(pg_catalog.jsonb_build_object(
      'entry_id', p_entry_id,
      'expected_entry_version', p_expected_entry_version,
      'payload', p_payload
    ))
  );
  if v_prior is not null then
    return v_prior || pg_catalog.jsonb_build_object('reused', true);
  end if;

  -- Tier 2a/2b -> Tier 3b -> Tier 4c (global deadlock-free lock order)
  v_peek_worker_id := v_entry.worker_id;
  if v_entry.worker_details->'national_id'->>'state' = 'provided' then
    v_peek_entry_cccd := public.worker_identity_normalize_cccd_12(v_entry.worker_details->'national_id'->>'value');
  end if;
  if v_peek_worker_id is not null then
    v_peek_canon_worker_id := public.worker_identity__internal_resolve_canonical_worker_id(v_peek_worker_id);
    if v_peek_canon_worker_id is not null then
      select case when wp.national_id_kind = 'CCCD_12' then wp.national_id_normalized else null end
        into v_peek_wp_cccd
        from public.worker_profiles wp
       where wp.worker_id = v_peek_canon_worker_id;
    end if;
  end if;

  perform public.worker_identity__internal_lock_cccds(array[v_peek_entry_cccd, v_peek_wp_cccd, v_national_id]);
  if v_peek_canon_worker_id is not null and v_peek_wp_cccd is null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('worker_identity_profile:' || v_peek_canon_worker_id::text, 0)
    );
  end if;

  -- Tier 3b: lock canonical worker_profile BEFORE Tier 4c direct_entries
  select public.worker_identity__internal_resolve_canonical_worker_id(e.worker_id)
    into v_lock_worker_id
    from public.direct_entries e
   where e.entry_id = p_entry_id;
  if v_lock_worker_id is not null and v_lock_worker_id is distinct from v_peek_canon_worker_id then
    raise exception 'entry version conflict' using errcode = '40001';
  end if;
  if v_lock_worker_id is not null then
    select wp.*
      into v_wp_lock
      from public.worker_profiles wp
     where wp.worker_id = v_lock_worker_id
     for update;
    if found and v_wp_lock.merged_into_worker_id is null
       and (case when v_wp_lock.national_id_kind = 'CCCD_12' then v_wp_lock.national_id_normalized else null end)
           is distinct from v_peek_wp_cccd then
      raise exception 'entry version conflict' using errcode = '40001';
    end if;
  end if;

  -- Tier 4c: lock target entry + active sibling entries in ORDER BY entry_id ASC
  if v_lock_worker_id is not null then
    perform 1
      from public.direct_entries e
     where e.entry_id = p_entry_id
        or (e.worker_id = v_lock_worker_id and e.deleted_at is null and e.voided_at is null)
     order by e.entry_id asc
     for update;
  end if;
  select * into v_entry
    from public.direct_entries e
   where e.entry_id = p_entry_id and e.deleted_at is null and e.voided_at is null
   for update;
  if not found then
    raise exception 'entry not found' using errcode = 'P0002';
  end if;

  select s.state into v_submission_state
    from public.direct_entry_submissions s
   where s.submission_id = v_entry.submission_id;

  select * into v_rec
    from public.direct_entry_cccd_reconciliations r
   where r.entry_id = p_entry_id
   for update;
  v_has_rec := found;

  if v_entry.version <> p_expected_entry_version
     or v_entry.worker_id is distinct from v_peek_worker_id
     or (case when v_entry.worker_details->'national_id'->>'state' = 'provided'
              then public.worker_identity_normalize_cccd_12(v_entry.worker_details->'national_id'->>'value')
              else null end) is distinct from v_peek_entry_cccd then
    raise exception 'entry version conflict' using errcode = '40001';
  end if;

  select cd.document_id, cd.document_type, cd.version as document_version,
         q.candidate_data, q.extraction_id
    into v_best_qr
    from public.direct_entry_current_documents cd
    join public.direct_entry_cccd_qr_extractions q on q.document_id = cd.document_id
   where cd.candidate_id = v_entry.candidate_id
     and cd.document_type in ('CCCD_FRONT', 'CCCD_BACK')
     and cd.mime_type in ('image/jpeg', 'image/png')
     and q.status = 'SUCCEEDED' and q.candidate_data is not null
   order by case when cd.document_type = 'CCCD_FRONT' then 0 else 1 end, cd.version desc
   limit 1;
  v_has_best_qr := found;
  if v_has_best_qr then
    v_qr_national_id := nullif(btrim(v_best_qr.candidate_data->>'national_id'), '');
  end if;

  v_prev_worker := v_entry.worker_details;
  v_next_worker := v_entry.worker_details;
  if v_next_worker->>'display_name' is distinct from v_display_name then
    v_next_worker := jsonb_set(v_next_worker, '{display_name}', to_jsonb(v_display_name), true);
    v_changed_fields := array_append(v_changed_fields, 'display_name');
  end if;
  if v_next_worker->'national_id'->>'value' is distinct from v_national_id
     or coalesce(v_next_worker->'national_id'->>'state', 'omitted') <> 'provided' then
    v_next_worker := jsonb_set(v_next_worker, '{national_id}',
      jsonb_build_object('state', 'provided', 'value', v_national_id), true);
    v_changed_fields := array_append(v_changed_fields, 'national_id');
  end if;

  foreach v_field in array array['date_of_birth', 'gender', 'address', 'national_id_issued_at'] loop
    v_field_value := case v_field
      when 'date_of_birth' then v_dob
      when 'gender' then nullif(btrim(coalesce(p_payload->>'gender', '')), '')
      when 'address' then v_address
      else v_issued_at
    end;
    if v_field_value is null then
      if coalesce(v_next_worker->v_field->>'state', 'omitted') <> 'omitted'
         or v_next_worker->v_field ? 'value' then
        v_next_worker := jsonb_set(v_next_worker, array[v_field], '{"state":"omitted"}'::jsonb, true);
        v_changed_fields := array_append(v_changed_fields, v_field);
      end if;
    elsif coalesce(v_next_worker->v_field->>'state', 'omitted') <> 'provided'
       or v_next_worker->v_field->>'value' is distinct from v_field_value then
      v_next_worker := jsonb_set(v_next_worker, array[v_field],
        jsonb_build_object('state', 'provided', 'value', v_field_value), true);
      v_changed_fields := array_append(v_changed_fields, v_field);
    end if;
  end loop;

  if not public.direct_entry_valid_worker_details(v_next_worker) then
    raise exception 'invalid worker details after manual cccd review' using errcode = '22023';
  end if;

  if 'national_id' = any(v_changed_fields) then
    if v_authority = 'creator_own'
       and (v_submission_state = 'SUBMITTED' or v_entry.worker_id is not null) then
      raise exception 'cccd review resolve denied' using errcode = '42501';
    end if;

    v_cccd_check := public.worker_identity__internal_assert_entry_cccd_mutation_allowed(
      p_auth_subject,
      p_app_user_id,
      v_entry,
      v_next_worker,
      (v_entry.worker_id is not null and v_authority not in ('admin_all', 'privileged_all', 'all'))
    );
  end if;

  v_before := public.direct_entry_entry_snapshot(p_entry_id);
  v_reason_id := public.direct_entry_reason(
    p_app_user_id, coalesce(v_note, 'CCCD review action: MANUAL_UPDATE_DETAILS')
  );
  update public.direct_entries
     set worker_details = v_next_worker, version = version + 1
   where entry_id = p_entry_id
   returning * into v_entry;
  v_after := public.direct_entry_entry_snapshot(p_entry_id);
  v_revision_id := public.direct_entry_write_revision(
    p_entry_id, p_app_user_id, v_reason_id, v_before, v_after, v_entry.version
  );

  if v_entry.worker_id is not null
     or (v_cccd_check is not null and coalesce((v_cccd_check->>'cccd_changed')::boolean, false)) then
    perform public.worker_identity__internal_sync_profile_from_entry_edit(
      v_entry.entry_id,
      coalesce(nullif(v_cccd_check->>'worker_id', '')::uuid, v_entry.worker_id),
      v_entry.employee_code,
      v_prev_worker,
      v_next_worker,
      coalesce((v_cccd_check->>'cccd_changed')::boolean, false),
      nullif(v_cccd_check->>'new_cccd', ''),
      p_app_user_id,
      'PRIVILEGED_EDIT',
      v_reason_id,
      v_note
    );
  elsif v_entry.worker_id is null
        and public.worker_identity_normalize_cccd_12(v_next_worker->'national_id'->>'value') is not null
        and pg_catalog.length(pg_catalog.btrim(coalesce(v_next_worker->>'display_name', ''))) between 1 and 256 then
    perform public.worker_identity__internal_assert_no_duplicate_episode(
      null,
      v_entry.project_id,
      v_entry.first_work_date,
      v_entry.entry_id,
      v_entry.submission_id,
      public.worker_identity_normalize_cccd_12(v_next_worker->'national_id'->>'value')
    );
    v_linked_id := public.worker_identity__internal_link_entry(
      v_entry.entry_id, v_entry.employee_code, v_next_worker, p_app_user_id, 'INTAKE_CREATE', true
    );
    if v_linked_id is not null then
      perform public.worker_identity__internal_assert_no_duplicate_episode(
        v_linked_id, v_entry.project_id, v_entry.first_work_date, v_entry.entry_id, v_entry.submission_id,
        public.worker_identity_normalize_cccd_12(v_next_worker->'national_id'->>'value')
      );
      v_before_guc_key := 'bi.worker_edit_history_before_' || pg_catalog.replace(v_entry.entry_id::text, '-', '');
      v_had_before_guc := nullif(pg_catalog.current_setting(v_before_guc_key, true), '') is not null;
      perform pg_catalog.set_config('app.worker_identity_linking', 'true', true);
      update public.direct_entries set worker_id = v_linked_id
       where entry_id = v_entry.entry_id and worker_id is null;
      perform pg_catalog.set_config('app.worker_identity_linking', '', true);
      if not v_had_before_guc then
        perform pg_catalog.set_config(v_before_guc_key, '', true);
      end if;
    end if;
  end if;

  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref, scope_kind,
    scope_team_id, outcome, reason_id, revision_id, changed_fields
  ) values (
    p_auth_subject, p_app_user_id, 'cccd_review_manual_update_worker_details', 'entry_create',
    p_entry_id::text, v_scope_kind,
    case when v_scope_kind = 'team' then v_entry.team_id else null end,
    'APPLIED', v_reason_id, v_revision_id,
    case when cardinality(v_changed_fields) > 0 then v_changed_fields
      else array['cccd_reconciliation_status'] end
  );

  if v_has_best_qr then
    update public.direct_entry_cccd_qr_extractions
       set reconciliation_status = 'RESOLVED_EDITED_CCCD', updated_at = clock_timestamp()
     where extraction_id in (
       select q.extraction_id
         from public.direct_entry_current_documents cd
         join public.direct_entry_cccd_qr_extractions q on q.document_id = cd.document_id
        where cd.candidate_id = v_entry.candidate_id
          and cd.document_type in ('CCCD_FRONT', 'CCCD_BACK') and q.status = 'SUCCEEDED'
     );
  end if;

  insert into public.direct_entry_cccd_reconciliations (
    entry_id, candidate_id, status, entered_national_id, qr_national_id,
    matched_document_id, matched_document_type, matched_document_version,
    extracted_fields, auto_applied_fields, last_error_code, last_error_field,
    resolved_at, resolved_by_user_id, resolution_action, resolution_note,
    last_idempotency_key, updated_at
  ) values (
    v_entry.entry_id, v_entry.candidate_id, 'RESOLVED_EDITED_CCCD', v_national_id,
    v_qr_national_id,
    case when v_has_best_qr then v_best_qr.document_id else v_rec.matched_document_id end,
    case when v_has_best_qr then v_best_qr.document_type else v_rec.matched_document_type end,
    case when v_has_best_qr then v_best_qr.document_version else v_rec.matched_document_version end,
    case when v_has_best_qr then v_best_qr.candidate_data - 'legacy_national_id'
      else coalesce(v_rec.extracted_fields, '{}'::jsonb) end,
    coalesce(v_rec.auto_applied_fields, '{}'::text[]), null, null,
    clock_timestamp(), p_app_user_id, 'MANUAL_UPDATE_DETAILS', v_note, v_key,
    clock_timestamp()
  )
  on conflict (entry_id) do update set
    status = excluded.status,
    entered_national_id = excluded.entered_national_id,
    qr_national_id = excluded.qr_national_id,
    matched_document_id = excluded.matched_document_id,
    matched_document_type = excluded.matched_document_type,
    matched_document_version = excluded.matched_document_version,
    extracted_fields = excluded.extracted_fields,
    last_error_code = null,
    last_error_field = null,
    resolved_at = excluded.resolved_at,
    resolved_by_user_id = excluded.resolved_by_user_id,
    resolution_action = excluded.resolution_action,
    resolution_note = excluded.resolution_note,
    last_idempotency_key = excluded.last_idempotency_key,
    updated_at = excluded.updated_at
  returning * into v_rec;

  v_result := jsonb_build_object(
    'entry_id', v_entry.entry_id,
    'entry_version', v_entry.version,
    'reused', false,
    'action', 'MANUAL_UPDATE_DETAILS',
    'changed_fields', to_jsonb(v_changed_fields),
    'reconciliation', public.direct_entry__internal_project_cccd_reconciliation(v_rec)
  );

  perform public.direct_entry_idempotency_finish(
    p_app_user_id, 'cccd_manual_resolution', v_key, v_result
  );

  return v_result;
end;
$function$;

revoke all on function public.direct_entry_apply_cccd_manual_resolution(
  uuid, uuid, uuid, integer, jsonb, text
) from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_apply_cccd_manual_resolution(
  uuid, uuid, uuid, integer, jsonb, text
) to service_role;

create or replace function public.direct_entry_complete_cccd_qr_extraction(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_entry_id uuid,
  p_document_id uuid,
  p_status text,
  p_error_code text,
  p_error_field text,
  p_candidate_data jsonb,
  p_apply_blank_fields boolean default false,
  p_expected_entry_version integer default null,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_entry public.direct_entries%rowtype;
  v_scope text;
  v_document public.direct_entry_document_versions%rowtype;
  v_latest public.direct_entry_document_events%rowtype;
  v_obj public.direct_entry_document_objects%rowtype;
  v_existing public.direct_entry_cccd_qr_extractions%rowtype;
  v_has_existing boolean := false;
  v_is_current_doc boolean := false;
  v_reused boolean := false;
  v_apply boolean := coalesce(p_apply_blank_fields, false);
  v_key text := nullif(btrim(p_idempotency_key), '');
  v_entered_cccd text;
  v_qr_cccd text;
  v_doc_reconciliation_status text := 'PENDING';
  v_reconciliation jsonb;
  v_candidate jsonb;
  v_next_worker jsonb;
  v_field text;
  v_field_state text;
  v_applied_fields text[] := '{}'::text[];
  v_skipped_fields text[] := '{}'::text[];
  v_before jsonb;
  v_after jsonb;
  v_reason_id uuid;
  v_revision_id uuid;
  v_qr_cccd_12 text;
  v_inspect jsonb;
  v_linked_id uuid;
  v_before_guc_key text;
  v_had_before_guc boolean;
  v_wp public.worker_profiles%rowtype;
  v_wp_before jsonb;
  v_wp_changed text[] := '{}'::text[];
  v_bf_dob date;
  v_bf_gender text;
  v_bf_address text;
  v_bf_issued_at date;
  v_peek_worker_id uuid := null;
  v_peek_canon_worker_id uuid := null;
  v_lock_worker_id uuid := null;
  v_peek_entry_cccd text := null;
  v_peek_wp_cccd text := null;
  v_peek_existing_qr_cccd text := null;
  v_candidate_qr_cccd text := null;
begin
  if p_entry_id is null or p_document_id is null then
    raise exception 'entry and document required' using errcode = '22023';
  end if;
  if p_status is null or p_status not in ('SUCCEEDED', 'NO_QR_FOUND', 'INVALID_QR', 'FAILED_RETRYABLE') then
    raise exception 'invalid cccd qr status' using errcode = '22023';
  end if;
  if v_key is not null and length(v_key) > 128 then
    raise exception 'idempotency key too long' using errcode = '22023';
  end if;

  -- Unlocked peek + auth check BEFORE Tier 2a/2b -> Tier 3b -> Tier 4c locks
  select * into v_entry
    from public.direct_entries e
   where e.entry_id = p_entry_id
     and e.deleted_at is null
     and e.voided_at is null;
  if not found then
    raise exception 'entry not found' using errcode = 'P0002';
  end if;

  v_scope := public.direct_entry_assert_document_upload_access(
    p_auth_subject, p_app_user_id, p_entry_id
  );

  v_peek_worker_id := v_entry.worker_id;
  if v_entry.worker_details->'national_id'->>'state' = 'provided' then
    v_peek_entry_cccd := public.worker_identity_normalize_cccd_12(v_entry.worker_details->'national_id'->>'value');
  end if;
  if v_peek_worker_id is not null then
    v_peek_canon_worker_id := public.worker_identity__internal_resolve_canonical_worker_id(v_peek_worker_id);
    if v_peek_canon_worker_id is not null then
      select case when wp.national_id_kind = 'CCCD_12' then wp.national_id_normalized else null end
        into v_peek_wp_cccd
        from public.worker_profiles wp
       where wp.worker_id = v_peek_canon_worker_id;
    end if;
  end if;
  select public.worker_identity_normalize_cccd_12(q.candidate_data->>'national_id')
    into v_peek_existing_qr_cccd
    from public.direct_entry_cccd_qr_extractions q
   where q.document_id = p_document_id;
  if p_status = 'SUCCEEDED' and p_candidate_data is not null and jsonb_typeof(p_candidate_data) = 'object' then
    v_candidate_qr_cccd := public.worker_identity_normalize_cccd_12(p_candidate_data->>'national_id');
  end if;

  -- Tier 2a/2b: sorted CCCD / null-CCCD profile advisory locks BEFORE Tier 3b/4c
  perform public.worker_identity__internal_lock_cccds(
    array[v_peek_entry_cccd, v_peek_wp_cccd, v_peek_existing_qr_cccd, v_candidate_qr_cccd]
  );
  if v_peek_canon_worker_id is not null and v_peek_wp_cccd is null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('worker_identity_profile:' || v_peek_canon_worker_id::text, 0)
    );
  end if;

  -- Tier 3b: lock canonical worker_profile BEFORE Tier 4c direct_entries when blank-fill may update profile
  select public.worker_identity__internal_resolve_canonical_worker_id(e.worker_id)
    into v_lock_worker_id
    from public.direct_entries e
   where e.entry_id = p_entry_id;
  if v_apply and v_lock_worker_id is not null then
    select wp.*
      into v_wp
      from public.worker_profiles wp
     where wp.worker_id = v_lock_worker_id
     for update;
    if found and v_wp.merged_into_worker_id is null
       and (case when v_wp.national_id_kind = 'CCCD_12' then v_wp.national_id_normalized else null end)
           is distinct from v_peek_wp_cccd then
      raise exception 'entry version conflict' using errcode = '40001';
    end if;
  end if;

  -- Tier 4c: lock direct_entries
  select * into v_entry
    from public.direct_entries e
   where e.entry_id = p_entry_id
     and e.deleted_at is null
     and e.voided_at is null
   for update;
  if not found then
    raise exception 'entry not found' using errcode = 'P0002';
  end if;
  if v_apply and (
       v_entry.worker_id is distinct from v_peek_worker_id
       or (case when v_entry.worker_details->'national_id'->>'state' = 'provided'
                then public.worker_identity_normalize_cccd_12(v_entry.worker_details->'national_id'->>'value')
                else null end) is distinct from v_peek_entry_cccd
     ) then
    raise exception 'entry version conflict' using errcode = '40001';
  end if;

  select * into v_document
    from public.direct_entry_document_versions d
   where d.document_id = p_document_id
     and d.candidate_id = v_entry.candidate_id
   for update;
  if not found or v_document.document_type not in ('CCCD_FRONT', 'CCCD_BACK') then
    raise exception 'cccd document not found' using errcode = 'P0002';
  end if;

  select * into v_latest
    from public.direct_entry_document_events ev
   where ev.document_id = v_document.document_id
   order by ev.version desc
   limit 1;
  if not found
     or v_latest.upload_status <> 'READY'
     or v_latest.validation_status <> 'VALIDATED'
     or v_latest.scan_status not in ('CLEAN', 'NOT_REQUIRED') then
    raise exception 'cccd document not ready' using errcode = 'P0002';
  end if;

  select * into v_obj
    from public.direct_entry_document_objects o
   where o.document_id = v_document.document_id;
  if not found then
    raise exception 'cccd document object not found' using errcode = 'P0002';
  end if;

  v_is_current_doc := exists (
    select 1
      from public.direct_entry_current_documents cd
     where cd.document_id = v_document.document_id
       and cd.candidate_id = v_entry.candidate_id
  );

  v_entered_cccd := case
    when v_entry.worker_details->'national_id'->>'state' = 'provided'
      then nullif(btrim(coalesce(v_entry.worker_details->'national_id'->>'value', '')), '')
    else null
  end;

  select * into v_existing
    from public.direct_entry_cccd_qr_extractions q
   where q.document_id = v_document.document_id
   for update;
  v_has_existing := found;

  if v_has_existing
     and v_existing.status in ('SUCCEEDED', 'NO_QR_FOUND', 'INVALID_QR')
     and v_existing.checksum_sha256 = v_obj.checksum_sha256
     and (
       not v_apply
       or cardinality(v_existing.applied_fields) > 0
       or (v_key is not null and v_existing.last_idempotency_key = v_key)
     ) then
    v_reconciliation := public.direct_entry__internal_recompute_cccd_reconciliation(
      p_entry_id, p_app_user_id
    );
    return jsonb_build_object(
      'entry_id', v_entry.entry_id,
      'entry_version', v_entry.version,
      'reused', true,
      'reconciliation', v_reconciliation,
      'extraction', public.direct_entry__internal_project_cccd_qr_extraction(
        v_existing, v_entry.worker_details
      )
    );
  end if;

  if p_status = 'SUCCEEDED' then
    if p_candidate_data is null
       or jsonb_typeof(p_candidate_data) <> 'object'
       or p_candidate_data->>'source' <> 'CCCD_QR'
       or p_candidate_data->>'authenticity' <> 'UNVERIFIED_QR_TEXT'
       or coalesce(p_candidate_data->>'national_id', '') !~ '^[0-9]{12}$'
       or p_candidate_data ? 'legacy_national_id'
       or length(btrim(coalesce(p_candidate_data->>'display_name', ''))) not between 1 and 256
       or length(btrim(coalesce(p_candidate_data->>'date_of_birth', ''))) not between 1 and 10
       or coalesce(p_candidate_data->>'gender', '') not in ('MALE', 'FEMALE', 'OTHER')
       or length(btrim(coalesce(p_candidate_data->>'address', ''))) not between 1 and 1024
       or length(btrim(coalesce(p_candidate_data->>'national_id_issued_at', ''))) not between 1 and 10 then
      raise exception 'invalid cccd qr candidate payload' using errcode = '22023';
    end if;
    v_qr_cccd := btrim(p_candidate_data->>'national_id');
    if v_entered_cccd is not null and v_entered_cccd = v_qr_cccd then
      v_doc_reconciliation_status := 'MATCHED_INITIAL';
    else
      v_doc_reconciliation_status := 'MISMATCH';
    end if;
  else
    if p_error_code is null
       or length(btrim(p_error_code)) not between 1 and 64
       or p_error_code !~ '^[A-Z0-9_]+$' then
      raise exception 'invalid cccd qr error code' using errcode = '22023';
    end if;
    v_doc_reconciliation_status := 'QR_UNREADABLE';
  end if;

  if not v_has_existing
     or v_existing.status in ('PENDING', 'FAILED_RETRYABLE')
     or v_existing.checksum_sha256 <> v_obj.checksum_sha256 then

    if not v_has_existing then
      insert into public.direct_entry_cccd_qr_extractions (
        entry_id, candidate_id, document_id, document_type, document_version,
        checksum_sha256, status, reconciliation_status, error_code, error_field,
        candidate_data, applied_fields, skipped_fields, attempts,
        last_idempotency_key, created_by_user_id, completed_at
      ) values (
        v_entry.entry_id, v_entry.candidate_id, v_document.document_id,
        v_document.document_type, v_document.version, v_obj.checksum_sha256,
        p_status, v_doc_reconciliation_status,
        case when p_status = 'SUCCEEDED' then null else p_error_code end,
        case when p_status = 'SUCCEEDED' then null else p_error_field end,
        case when p_status = 'SUCCEEDED' then p_candidate_data else null end,
        '{}'::text[],
        case
          when p_status = 'SUCCEEDED'
           and length(btrim(coalesce(v_entry.worker_details->>'display_name', ''))) > 0
            then array['display_name']
          else '{}'::text[]
        end,
        1, v_key, p_app_user_id, clock_timestamp()
      )
      returning * into v_existing;
    else
      update public.direct_entry_cccd_qr_extractions
         set document_version = v_document.version,
             checksum_sha256 = v_obj.checksum_sha256,
             status = p_status,
             reconciliation_status = v_doc_reconciliation_status,
             error_code = case when p_status = 'SUCCEEDED' then null else p_error_code end,
             error_field = case when p_status = 'SUCCEEDED' then null else p_error_field end,
             candidate_data = case when p_status = 'SUCCEEDED' then p_candidate_data else null end,
             skipped_fields = case
               when p_status = 'SUCCEEDED'
                and cardinality(skipped_fields) = 0
                and length(btrim(coalesce(v_entry.worker_details->>'display_name', ''))) > 0
                 then array['display_name']
               else skipped_fields
             end,
             attempts = v_existing.attempts + 1,
             last_idempotency_key = coalesce(v_key, v_existing.last_idempotency_key),
             updated_at = clock_timestamp(),
             completed_at = clock_timestamp()
       where extraction_id = v_existing.extraction_id
       returning * into v_existing;
    end if;
  else
    v_reused := true;
  end if;

  if v_apply
     and v_existing.status = 'SUCCEEDED'
     and v_existing.candidate_data is not null
     and not exists (
       select 1
         from public.direct_entry_cccd_reconciliations r
        where r.entry_id = p_entry_id
          and r.status = 'RESOLVED_EDITED_CCCD'
          and r.resolution_action = 'MANUAL_UPDATE_DETAILS'
          and r.entered_national_id is not distinct from v_entered_cccd
     ) then
    if p_expected_entry_version is not null and p_expected_entry_version <> v_entry.version then
      raise exception 'entry version conflict' using errcode = '40001';
    end if;

    v_candidate := v_existing.candidate_data;
    v_qr_cccd := nullif(btrim(coalesce(v_candidate->>'national_id', '')), '');

    if v_is_current_doc and v_entered_cccd is not null and v_entered_cccd = v_qr_cccd then
      v_next_worker := v_entry.worker_details;
      v_skipped_fields := '{}'::text[];

      if length(btrim(coalesce(v_next_worker->>'display_name', ''))) = 0
         and length(btrim(coalesce(v_candidate->>'display_name', ''))) between 1 and 256 then
        v_next_worker := jsonb_set(
          v_next_worker,
          array['display_name'],
          to_jsonb(btrim(v_candidate->>'display_name')),
          true
        );
        v_applied_fields := array_append(v_applied_fields, 'display_name');
      else
        v_skipped_fields := array_append(v_skipped_fields, 'display_name');
      end if;

      foreach v_field in array array[
        'national_id', 'date_of_birth', 'gender', 'address', 'national_id_issued_at'
      ] loop
        v_field_state := coalesce(v_next_worker->v_field->>'state', 'omitted');
        if v_field_state in ('omitted', 'unknown')
           and v_candidate ? v_field
           and jsonb_typeof(v_candidate->v_field) = 'string'
           and length(btrim(v_candidate->>v_field)) > 0 then
          v_next_worker := jsonb_set(
            v_next_worker,
            array[v_field],
            jsonb_build_object('state', 'provided', 'value', v_candidate->>v_field),
            true
          );
          v_applied_fields := array_append(v_applied_fields, v_field);
        else
          v_skipped_fields := array_append(v_skipped_fields, v_field);
        end if;
      end loop;

      if cardinality(v_applied_fields) > 0 then
        if not public.direct_entry_valid_worker_details(v_next_worker) then
          raise exception 'invalid worker details after qr blank fill' using errcode = '22023';
        end if;

        v_before := public.direct_entry_entry_snapshot(p_entry_id);
        v_reason_id := public.direct_entry_reason(
          p_app_user_id, 'Auto-filled blank worker fields from CCCD QR'
        );

        update public.direct_entries
           set worker_details = v_next_worker,
               version = version + 1
         where entry_id = p_entry_id
         returning * into v_entry;

        v_after := public.direct_entry_entry_snapshot(p_entry_id);
        v_revision_id := public.direct_entry_write_revision(
          p_entry_id, p_app_user_id, v_reason_id,
          v_before, v_after, v_entry.version
        );
        insert into public.direct_entry_audit_events (
          auth_subject, app_user_id, action, capability, resource_ref, scope_kind,
          scope_team_id, outcome, reason_id, revision_id, changed_fields
        ) values (
          p_auth_subject, p_app_user_id, 'cccd_qr_autofill_blank_fields', 'document_upload',
          p_entry_id::text, v_scope,
          case when v_scope = 'team' then v_entry.team_id else null end,
          'APPLIED', v_reason_id, v_revision_id, v_applied_fields
        );
        v_reused := false;
      end if;

      -- Worker identity sync on MATCHED_INITIAL: link/create if worker_id is null (without
      -- failing QR extraction on OPEN hold/unmapped legacy), or backfill blank profile fields.
      -- Tier 2a (v_qr_cccd_12) and Tier 3b (v_wp) were already locked BEFORE Tier 4c.
      v_qr_cccd_12 := public.worker_identity_normalize_cccd_12(v_entry.worker_details->'national_id'->>'value');
      if v_entry.worker_id is null
         and v_qr_cccd_12 is not null
         and pg_catalog.length(pg_catalog.btrim(coalesce(v_entry.worker_details->>'display_name', ''))) between 1 and 256 then
        v_inspect := public.worker_identity__internal_inspect_cccd(
          v_qr_cccd_12, p_exclude_entry_id => v_entry.entry_id
        );
        if v_inspect->>'status' in ('EXISTING_PROFILE', 'NOT_FOUND') then
          v_linked_id := public.worker_identity__internal_link_entry(
            v_entry.entry_id, v_entry.employee_code, v_entry.worker_details,
            p_app_user_id, 'INTAKE_CREATE', true
          );
          if v_linked_id is not null then
            v_before_guc_key := 'bi.worker_edit_history_before_' || pg_catalog.replace(v_entry.entry_id::text, '-', '');
            v_had_before_guc := nullif(pg_catalog.current_setting(v_before_guc_key, true), '') is not null;
            perform pg_catalog.set_config('app.worker_identity_linking', 'true', true);
            update public.direct_entries
               set worker_id = v_linked_id
             where entry_id = v_entry.entry_id
               and worker_id is null
             returning * into v_entry;
            perform pg_catalog.set_config('app.worker_identity_linking', '', true);
            if not v_had_before_guc then
              perform pg_catalog.set_config(v_before_guc_key, '', true);
            end if;
          end if;
        end if;
      elsif v_entry.worker_id is not null and cardinality(v_applied_fields) > 0 then
        select wp.*
          into v_wp
          from public.worker_profiles wp
         where wp.worker_id = public.worker_identity__internal_resolve_canonical_worker_id(v_entry.worker_id)
         for update;
        if found and v_wp.merged_into_worker_id is null then
          v_wp_before := pg_catalog.to_jsonb(v_wp);
          v_bf_dob := v_wp.date_of_birth;
          v_bf_gender := v_wp.gender;
          v_bf_address := v_wp.address;
          v_bf_issued_at := v_wp.national_id_issued_at;
          v_wp_changed := '{}'::text[];

          if v_bf_dob is null and v_entry.worker_details->'date_of_birth'->>'state' = 'provided' then
            v_bf_dob := public.worker_identity__internal_try_parse_iso_date(v_entry.worker_details->'date_of_birth'->>'value');
            if v_bf_dob is not null then
              v_wp_changed := pg_catalog.array_append(v_wp_changed, 'date_of_birth');
            end if;
          end if;
          if v_bf_gender is null
             and v_entry.worker_details->'gender'->>'state' = 'provided'
             and v_entry.worker_details->'gender'->>'value' in ('MALE', 'FEMALE', 'OTHER') then
            v_bf_gender := v_entry.worker_details->'gender'->>'value';
            v_wp_changed := pg_catalog.array_append(v_wp_changed, 'gender');
          end if;
          if nullif(pg_catalog.btrim(coalesce(v_bf_address, '')), '') is null
             and v_entry.worker_details->'address'->>'state' = 'provided' then
            v_bf_address := nullif(pg_catalog.btrim(v_entry.worker_details->'address'->>'value'), '');
            if v_bf_address is not null then
              v_wp_changed := pg_catalog.array_append(v_wp_changed, 'address');
            end if;
          end if;
          if v_bf_issued_at is null and v_entry.worker_details->'national_id_issued_at'->>'state' = 'provided' then
            v_bf_issued_at := public.worker_identity__internal_try_parse_iso_date(v_entry.worker_details->'national_id_issued_at'->>'value');
            if v_bf_issued_at is not null then
              v_wp_changed := pg_catalog.array_append(v_wp_changed, 'national_id_issued_at');
            end if;
          end if;

          if cardinality(v_wp_changed) > 0 then
            update public.worker_profiles
               set date_of_birth = v_bf_dob,
                   gender = v_bf_gender,
                   address = v_bf_address,
                   national_id_issued_at = v_bf_issued_at,
                   version = version + 1,
                   updated_by_user_id = p_app_user_id
             where worker_id = v_wp.worker_id
             returning * into v_wp;

            insert into public.worker_profile_revisions (
              worker_id, version, source_flow, actor_user_id, changed_fields,
              before_snapshot, after_snapshot, reason_id, reason_note
            ) values (
              v_wp.worker_id, v_wp.version, 'INTAKE_UPDATE', p_app_user_id, v_wp_changed,
              v_wp_before, pg_catalog.to_jsonb(v_wp), v_reason_id,
              'Auto-filled blank worker fields from CCCD QR'
            );
          end if;
        end if;
      end if;

      update public.direct_entry_cccd_qr_extractions
         set applied_fields = (
               select coalesce(array_agg(distinct f order by f), '{}'::text[])
                 from unnest(v_existing.applied_fields || v_applied_fields) as f
             ),
             skipped_fields = v_skipped_fields,
             reconciliation_status = 'MATCHED_INITIAL',
             last_idempotency_key = coalesce(v_key, v_existing.last_idempotency_key),
             updated_at = clock_timestamp()
       where extraction_id = v_existing.extraction_id
       returning * into v_existing;
    else
      v_skipped_fields := array[
        'display_name', 'national_id', 'date_of_birth', 'gender', 'address', 'national_id_issued_at'
      ];
      update public.direct_entry_cccd_qr_extractions
         set skipped_fields = v_skipped_fields,
             reconciliation_status = case
               when v_entered_cccd is not null and v_entered_cccd = v_qr_cccd
                 then 'MATCHED_INITIAL'
               else 'MISMATCH'
             end,
             last_idempotency_key = coalesce(v_key, v_existing.last_idempotency_key),
             updated_at = clock_timestamp()
       where extraction_id = v_existing.extraction_id
       returning * into v_existing;
    end if;
  end if;

  v_reconciliation := public.direct_entry__internal_recompute_cccd_reconciliation(
    p_entry_id, p_app_user_id
  );

  return jsonb_build_object(
    'entry_id', v_entry.entry_id,
    'entry_version', v_entry.version,
    'reused', v_reused,
    'reconciliation', v_reconciliation,
    'extraction', public.direct_entry__internal_project_cccd_qr_extraction(
      v_existing, v_entry.worker_details
    )
  );
end;
$function$;

revoke all on function public.direct_entry_complete_cccd_qr_extraction(
  uuid, uuid, uuid, uuid, text, text, text, jsonb, boolean, integer, text
) from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_complete_cccd_qr_extraction(
  uuid, uuid, uuid, uuid, text, text, text, jsonb, boolean, integer, text
) to service_role;

-- C.2(i) worker_account_correct_cccd_admin (dual lock + canonical guard + profile sync + snapshot revision)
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

  select wa.cccd_normalized
    into v_old_cccd
    from public.worker_accounts wa
   where wa.worker_account_id = p_worker_account_id;

  if not found then
    raise exception 'WORKER_ACCOUNT_NOT_FOUND' using errcode = 'P0002';
  end if;

  -- Deterministic lock order on worker_cccd and worker_identity keys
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
         version = version + 1
   where worker_account_id = v_wa.worker_account_id
   returning * into v_wa;

  if v_profile_id is not null and v_new_cccd is distinct from v_old_cccd then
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

  -- Tier 4c: pre-lock ALL affected direct_entries (verified links + profile siblings) in ONE ORDER BY entry_id ASC pass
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

  -- Also keep any additional profile-linked direct_entries consistent with worker_profiles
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

-- ---------------------------------------------------------------------------
-- D. Owner Alignment & Fail-Closed Security / ACL Postcheck
-- ---------------------------------------------------------------------------
do $align_and_verify_worker_identity_phase2$
declare
  v_service_rpcs text[] := array[
    'public.worker_identity_lookup_by_cccd(uuid, uuid, text)',
    'public.worker_identity_search_profiles(uuid, uuid, text, text, text, integer, integer)',
    'public.worker_identity_get_profile(uuid, uuid, uuid, boolean)',
    'public.worker_identity_create_profile(uuid, uuid, jsonb, text)',
    'public.worker_identity_update_profile_intake(uuid, uuid, uuid, integer, jsonb, text)',
    'public.worker_identity_privileged_edit_profile(uuid, uuid, uuid, integer, jsonb, text, text)',
    'public.worker_identity_attach_project(uuid, uuid, uuid, jsonb, text)',
    'public.direct_entry_create_full_profile_batch(uuid, uuid, text, jsonb, text)',
    'public.direct_entry_create_batch(uuid, uuid, jsonb, text)',
    'public.direct_entry_privileged_edit(uuid, uuid, uuid, integer, jsonb, text, text)',
    'public.direct_entry_create_change_request(uuid, uuid, jsonb, text, text)',
    'public.direct_entry_resolve_cccd_review(uuid, uuid, uuid, integer, text, jsonb, text)',
    'public.direct_entry_apply_cccd_manual_resolution(uuid, uuid, uuid, integer, jsonb, text)',
    'public.direct_entry_complete_cccd_qr_extraction(uuid, uuid, uuid, uuid, text, text, text, jsonb, boolean, integer, text)',
    'public.worker_account_correct_cccd_admin(uuid, uuid, uuid, text, text, text)'
  ];
  v_internal_secdef_fns text[] := array[
    'public.worker_identity__internal_lock_cccds(text[])',
    'public.worker_identity__internal_lock_cccd_pair(text, text)',
    'public.worker_identity__internal_resolve_canonical_worker_id(uuid)',
    'public.worker_identity__internal_inspect_cccd(text, uuid, uuid, uuid)',
    'public.worker_identity__internal_profile_cccd_locked(uuid)',
    'public.worker_identity__internal_has_global_view(uuid)',
    'public.worker_identity__internal_can_intake(uuid, uuid)',
    'public.worker_identity__internal_can_view_any(uuid, uuid)',
    'public.worker_identity__internal_can_view_profile(uuid, uuid, uuid)',
    'public.worker_identity__internal_can_privileged_edit_profile(uuid, uuid, uuid)',
    'public.worker_identity__internal_register_entry_alias(uuid, uuid, text)',
    'public.worker_identity__internal_link_entry(uuid, text, jsonb, uuid, text, boolean)',
    'public.worker_identity__internal_assert_no_duplicate_episode(uuid, text, date, uuid, uuid, text)',
    'public.worker_identity__internal_build_profile_summary(uuid, uuid, uuid, boolean)',
    'public.worker_identity__internal_assert_entry_cccd_mutation_allowed(uuid, uuid, public.direct_entries, jsonb, boolean)',
    'public.worker_identity__internal_sync_profile_from_entry_edit(uuid, uuid, text, jsonb, jsonb, boolean, text, uuid, text, uuid, text)',
    'public.worker_identity__internal_prelock_change_request_draft(jsonb)',
    'public.worker_identity__internal_prelock_change_request_decision(uuid)',
    'public.worker_identity__internal_prelock_change_request_entries(uuid)',
    'public.direct_entry_create_draft_row(uuid, uuid, uuid, integer, jsonb, text)',
    'public.direct_entry_update_draft_row(uuid, uuid, uuid, integer, jsonb, text)',
    'public.direct_entry_transition_submission_apply(uuid, uuid, uuid, integer, text, text, text, integer)',
    'public.direct_entry_decide_change_request(uuid, uuid, uuid, integer, text, text, text)',
    'public.direct_entry_apply_change_item(uuid, uuid, uuid, public.direct_entries, text, jsonb, uuid)'
  ];
  v_internal_invoker_fns text[] := array[
    'public.worker_identity__internal_cccd_ref(text)',
    'public.worker_identity__internal_mask_cccd(text)',
    'public.worker_identity__internal_parse_iso_date(text, text)',
    'public.worker_identity__internal_try_parse_iso_date(text)',
    'public.direct_entry_entry_version_guard()'
  ];
  v_sig text;
  v_oid oid;
  v_proc_owner oid;
  v_base_owner_oid oid;
  v_base_owner name;
  v_can_set_owner boolean := false;
  v_rec record;
begin
  select c.relowner, r.rolname
    into v_base_owner_oid, v_base_owner
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entries'::pg_catalog.regclass;

  if v_base_owner is null or v_base_owner_oid is null then
    raise exception 'Worker Identity Phase 2 postcheck failed: base owner missing' using errcode = '55000';
  end if;

  v_can_set_owner := pg_catalog.pg_has_role(current_user, v_base_owner_oid, 'SET');

  foreach v_sig in array v_service_rpcs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Worker Identity Phase 2 postcheck failed: missing service RPC %', v_sig using errcode = '55000';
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
      raise exception 'Worker Identity Phase 2 postcheck failed: definer/search_path invalid on %', v_sig using errcode = '55000';
    end if;

    if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'Worker Identity Phase 2 postcheck failed: RPC ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_internal_secdef_fns loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Worker Identity Phase 2 postcheck failed: missing internal fn %', v_sig using errcode = '55000';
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
      raise exception 'Worker Identity Phase 2 postcheck failed: internal definer/search_path invalid on %', v_sig using errcode = '55000';
    end if;

    if pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE') then
      raise exception 'Worker Identity Phase 2 postcheck failed: internal ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_internal_invoker_fns loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Worker Identity Phase 2 postcheck failed: missing internal helper %', v_sig using errcode = '55000';
    end if;
    select p.proowner into v_proc_owner from pg_catalog.pg_proc p where p.oid = v_oid;
    if v_can_set_owner and v_proc_owner is distinct from v_base_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_base_owner);
    end if;
    execute pg_catalog.format('revoke all on function %s from public, anon, authenticated, service_role', v_sig);

    select p.proconfig
      into v_rec
      from pg_catalog.pg_proc p
     where p.oid = v_oid;

    if not (
      'search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[]))
      or 'search_path=pg_catalog' = any(coalesce(v_rec.proconfig, array[]::text[]))
    ) then
      raise exception 'Worker Identity Phase 2 postcheck failed: helper search_path invalid on %', v_sig using errcode = '55000';
    end if;

    if pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE') then
      raise exception 'Worker Identity Phase 2 postcheck failed: helper ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;
end
$align_and_verify_worker_identity_phase2$;

commit;

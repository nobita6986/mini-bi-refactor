-- =============================================================================
-- Migration #346: Security Audit Authz & PII Hardening
--   SEC-01, SEC-02, SEC-27 : Worker Identity PII/CCCD isolation & phone oracle fix
--   SEC-03, SEC-04, SEC-10, SEC-12 : CRM Inbox, Disputes, Attach-Phone & Webhook isolation
--   SEC-05, SEC-14, SEC-15, SEC-16, SEC-28 : Project Hub 360 & Media Albums hardening
--   SEC-07, SEC-19 : Partner/Worker/Internal session revocation alignment
--   SEC-09 : Legacy direct_entry_lookup_worker_episodes BOLA & DRAFT/void fix
--   SEC-13, SEC-21 : Vendor Finance shared-advance scoping & 10,000 export row caps
--   SEC-17, SEC-26 : Work Reports template-scoped group delegation & non-employee/oracle guards
--   SEC-22, SEC-32 : Unread job application export PII masking & drop leftover DDL helper
-- (100% forward-only additive migration; strict LF; zero at-sign characters; zero savepoints;
--  strict LF, single transaction, S0-T1-C aligned.)
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 0: DDL Hardening (SEC-16 default is_public=false, SEC-32 drop helper)
-- =============================================================================

alter table public.project_media_albums
  alter column is_public set default false;

drop function if exists public.direct_entry_hf_replace_proc_source(regprocedure, text, text, integer);

-- =============================================================================
-- SECTION 1: Worker Identity PII / CCCD Hardening (SEC-01, SEC-02, SEC-27)
-- =============================================================================

-- 1.1 Internal profile summary builder: redact national_id, date_of_birth,
--     address, national_id_issued_at, national_id_issued_place when out of scope
--     (preserving 100% of 20261212213000 loan_home_candidates metadata and all keys).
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
  v_in_scope boolean := false;
  v_global_view boolean := false;
  v_authz_managed boolean := false;
  v_tl_team_id uuid := null;
  v_priv_auth text := null;
  v_cccd_locked boolean := false;
  v_episode_count integer := 0;
  v_episodes jsonb := '[]'::jsonb;
  v_loan_home_candidates jsonb := '[]'::jsonb;
  v_today_vn date := public.direct_entry_authorization_date();
  v_can_view_full_phone boolean := false;
  v_phone_masked boolean := false;
begin
  select wp.*
    into v_wp
    from public.worker_profiles wp
   where wp.worker_id = p_worker_id;

  if not found then
    return null;
  end if;

  v_can_intake := public.worker_identity__internal_can_intake(p_auth_subject, p_app_user_id);
  v_in_scope := public.worker_identity__internal_can_view_profile(p_auth_subject, p_app_user_id, v_wp.worker_id);
  v_global_view := public.worker_identity__internal_has_global_view(p_app_user_id);
  v_priv_auth := public.worker_identity__internal_can_privileged_edit_profile(p_auth_subject, p_app_user_id, p_worker_id);
  v_cccd_locked := public.worker_identity__internal_profile_cccd_locked(p_worker_id);
  v_can_view_full_phone := public.worker_identity__internal_can_view_full_phone(p_auth_subject, p_app_user_id, v_wp.worker_id);
  v_phone_masked := (v_wp.phone is not null and not v_can_view_full_phone);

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
           e.created_at,
           e.assignment_kind,
           e.loan_home_entry_id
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
               'created_at', ep.created_at,
               'assignment_kind', ep.assignment_kind,
               'loan_home_entry_id', ep.loan_home_entry_id
             )
             order by ep.first_work_date desc, ep.created_at desc, ep.entry_id desc
           ) filter (where not coalesce(p_active_only_episodes, true) or ep.employment_status <> 'OFF'),
           '[]'::jsonb
         )
    into v_episode_count, v_episodes
    from visible_episodes ep;

  -- Minimal privacy-safe active home-project candidates for authorized Step 2 intake staff
  if v_can_intake then
    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'entry_id', hc.entry_id,
                 'project_id', hc.project_id,
                 'project_name', hc.project_name,
                 'first_work_date', pg_catalog.to_char(hc.first_work_date, 'YYYY-MM-DD'),
                 'recruiter_id', hc.recruiter_id,
                 'recruiter_display_name', hc.recruiter_display_name,
                 'provider_type', hc.provider_type,
                 'team_id', hc.team_id,
                 'collaborator_id', hc.collaborator_id,
                 'collaborator_display_name', hc.collaborator_display_name,
                 'vendor_id', hc.vendor_id,
                 'vendor_display_name', hc.vendor_display_name
               )
               order by hc.first_work_date desc, hc.entry_id asc
             ),
             '[]'::jsonb
           )
      into v_loan_home_candidates
      from (
        select e.entry_id,
               e.project_id,
               coalesce(pr.display_name, e.project_id) as project_name,
               e.first_work_date,
               e.recruiter_id,
               coalesce(op.full_name, rc.display_name) as recruiter_display_name,
               e.provider_type,
               e.team_id,
               e.collaborator_id,
               co.display_name as collaborator_display_name,
               e.vendor_id,
               vd.display_name as vendor_display_name
          from public.direct_entries e
          join public.direct_entry_submissions s
            on s.submission_id = e.submission_id
          left join public.direct_entry_projects pr
            on pr.project_id = e.project_id
          left join public.recruiters rc
            on rc.recruiter_id = e.recruiter_id
          left join lateral (
            select p.full_name
              from public.organization_persons p
             where p.recruiter_id = e.recruiter_id
               and p.status = 'ACTIVE'
             order by p.person_id
             limit 1
          ) op on true
          left join public.collaborators co
            on co.collaborator_id = e.collaborator_id
          left join public.vendors vd
            on vd.vendor_id = e.vendor_id
         where e.worker_id = p_worker_id
           and e.deleted_at is null
           and e.voided_at is null
           and s.state = 'SUBMITTED'
           and e.assignment_kind = 'STANDARD'
           and e.first_work_date <= v_today_vn
           and coalesce((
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
           ), 'UNCONFIRMED') = 'ON'
      ) hc;
  end if;

  return pg_catalog.jsonb_build_object(
    'worker_id', v_wp.worker_id,
    'worker_code', v_wp.worker_code,
    'identity_status', v_wp.identity_status,
    'display_name', v_wp.display_name,
    'date_of_birth', case when v_in_scope and v_wp.date_of_birth is not null then pg_catalog.to_char(v_wp.date_of_birth, 'YYYY-MM-DD') else null end,
    'gender', v_wp.gender,
    'phone', case when v_phone_masked then public.worker_identity__internal_mask_phone(v_wp.phone) else v_wp.phone end,
    'phone_masked', v_phone_masked,
    'address', case when v_in_scope then v_wp.address else null end,
    'national_id_kind', v_wp.national_id_kind,
    'national_id', case when v_can_intake and v_in_scope then v_wp.national_id_normalized else null end,
    'national_id_masked', public.worker_identity__internal_mask_cccd(v_wp.national_id_normalized),
    'cccd_ref', case when v_wp.national_id_kind = 'CCCD_12' then public.worker_identity__internal_cccd_ref(v_wp.national_id_normalized) else null end,
    'national_id_issued_at', case when v_in_scope and v_wp.national_id_issued_at is not null then pg_catalog.to_char(v_wp.national_id_issued_at, 'YYYY-MM-DD') else null end,
    'national_id_issued_place', case when v_in_scope then v_wp.national_id_issued_place else null end,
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
    'active_episodes', v_episodes,
    'loan_home_candidates', v_loan_home_candidates
  );
end;
$function$;

revoke all on function public.worker_identity__internal_build_profile_summary(uuid, uuid, uuid, boolean)
  from public, anon, authenticated, service_role;

-- 1.2 SEC-01: worker_identity_update_profile_intake
--     - Out-of-scope: strip national_id to null; reject overwriting/clearing any
--       already-populated demographic column (42501 WORKER_PROFILE_ACCESS_DENIED)
--       without equality oracle against hidden values; allow fill-only when existing IS NULL.
--     - Remove 1-7 digit phone prefix oracle branches: when not v_can_view_full_phone
--       and existing phone is populated, preserve ONLY if omitted/null/blank/contains '*';
--       reject all 1-7 digit stubs uniformly with 22023 WORKER_PHONE_INVALID.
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
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_key text := nullif(pg_catalog.btrim(coalesce(p_idempotency_key, '')), '');
  v_worker_id uuid;
  v_wp public.worker_profiles%rowtype;
  v_in_scope boolean := false;
  v_peek_nid_kind text;
  v_peek_nid_norm text;
  v_peek_merged uuid;
  v_peek_cccd text;
  v_req_nid_norm text := null;
  v_before jsonb;
  v_prior jsonb;
  v_result jsonb;
  v_profile jsonb;
  v_patch_nid_raw text;
  v_patch_nid_norm text;
  v_next_display_name text;
  v_next_display_name_norm text;
  v_next_dob date;
  v_next_gender text;
  v_next_phone text;
  v_raw_phone text;
  v_incoming_phone_digits text;
  v_can_view_full_phone boolean := false;
  v_phone_preserved_masked boolean := false;
  v_next_address text;
  v_next_issued_at date;
  v_next_issued_place text;
  v_next_nid text;
  v_next_nid_kind text;
  v_inspect jsonb;
  v_changed_fields text[] := '{}'::text[];
  v_filled_dob boolean := false;
  v_filled_address boolean := false;
  v_filled_issued_at boolean := false;
  v_filled_issued_place boolean := false;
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

  v_in_scope := public.worker_identity__internal_can_view_profile(
    p_auth_subject, p_app_user_id, v_wp.worker_id
  );
  v_can_view_full_phone := public.worker_identity__internal_can_view_full_phone(
    p_auth_subject, p_app_user_id, v_wp.worker_id
  );

  v_next_nid := v_wp.national_id_normalized;
  v_next_nid_kind := v_wp.national_id_kind;

  if p_patch ? 'national_id' then
    if jsonb_typeof(p_patch->'national_id') not in ('string', 'null') then
      raise exception 'WORKER_NATIONAL_ID_INVALID' using errcode = '22023';
    end if;
    v_patch_nid_raw := case when jsonb_typeof(p_patch->'national_id') = 'string'
      then nullif(pg_catalog.btrim(p_patch->>'national_id'), '') else null end;

    if v_wp.national_id_normalized is not null then
      if not v_in_scope then
        raise exception 'WORKER_CCCD_IMMUTABLE_IN_INTAKE' using errcode = '42501';
      end if;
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
    if not v_in_scope and v_wp.display_name is not null and v_next_display_name is distinct from v_wp.display_name then
      raise exception 'WORKER_PROFILE_ACCESS_DENIED' using errcode = '42501';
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
    if not v_in_scope and v_wp.date_of_birth is not null then
      raise exception 'WORKER_PROFILE_ACCESS_DENIED' using errcode = '42501';
    end if;
    if v_next_dob is distinct from v_wp.date_of_birth then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'date_of_birth');
      v_filled_dob := (v_wp.date_of_birth is null and v_next_dob is not null);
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
    if not v_in_scope and v_wp.gender is not null and v_next_gender is distinct from v_wp.gender then
      raise exception 'WORKER_PROFILE_ACCESS_DENIED' using errcode = '42501';
    end if;
    if v_next_gender is distinct from v_wp.gender then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'gender');
    end if;
  end if;

  v_next_phone := v_wp.phone;
  if p_patch ? 'phone' then
    if jsonb_typeof(p_patch->'phone') not in ('string', 'null') then
      raise exception 'WORKER_PHONE_INVALID' using errcode = '22023';
    end if;

    v_raw_phone := case
      when jsonb_typeof(p_patch->'phone') = 'string'
        then nullif(pg_catalog.btrim(p_patch->>'phone'), '')
      else null
    end;

    if v_raw_phone is not null
       and (pg_catalog.length(v_raw_phone) > 64 or v_raw_phone ~ '[[:cntrl:]]') then
      raise exception 'WORKER_PHONE_INVALID' using errcode = '22023';
    end if;

    if not v_can_view_full_phone
       and nullif(pg_catalog.btrim(coalesce(v_wp.phone, '')), '') is not null then
      -- Masked / blank / null phone keeps existing phone unchanged ONLY when
      -- omitted, null/blank, or literally equal to worker_identity__internal_mask_phone(v_wp.phone).
      -- Zero 1-7 digit prefix/suffix oracle branches.
      if v_raw_phone is null
         or v_raw_phone = public.worker_identity__internal_mask_phone(v_wp.phone) then
        v_next_phone := v_wp.phone;
        v_phone_preserved_masked := true;
      elsif pg_catalog.strpos(v_raw_phone, '*') > 0 then
        raise exception 'WORKER_PHONE_INVALID' using errcode = '22023';
      else
        v_incoming_phone_digits := pg_catalog.regexp_replace(v_raw_phone, '[^0-9]', '', 'g');
        if v_raw_phone !~ '^\+?[0-9][0-9\s().-]*$'
           or pg_catalog.length(v_incoming_phone_digits) < 8 then
          raise exception 'WORKER_PHONE_INVALID' using errcode = '22023';
        end if;
        if not v_in_scope then
          raise exception 'WORKER_PROFILE_ACCESS_DENIED' using errcode = '42501';
        end if;
        v_next_phone := v_raw_phone;
      end if;
    else
      if v_raw_phone is not null
         and (
           pg_catalog.strpos(v_raw_phone, '*') > 0
           or v_raw_phone !~ '^\+?[0-9][0-9\s().-]*$'
           or pg_catalog.length(pg_catalog.regexp_replace(v_raw_phone, '[^0-9]', '', 'g')) < 8
         ) then
        raise exception 'WORKER_PHONE_INVALID' using errcode = '22023';
      end if;
      if not v_in_scope and nullif(pg_catalog.btrim(coalesce(v_wp.phone, '')), '') is not null then
        raise exception 'WORKER_PROFILE_ACCESS_DENIED' using errcode = '42501';
      end if;
      v_next_phone := v_raw_phone;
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
    if not v_in_scope and nullif(pg_catalog.btrim(coalesce(v_wp.address, '')), '') is not null then
      raise exception 'WORKER_PROFILE_ACCESS_DENIED' using errcode = '42501';
    end if;
    if v_next_address is distinct from v_wp.address then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'address');
      v_filled_address := (nullif(pg_catalog.btrim(coalesce(v_wp.address, '')), '') is null and v_next_address is not null);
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
    if not v_in_scope and v_wp.national_id_issued_at is not null then
      raise exception 'WORKER_PROFILE_ACCESS_DENIED' using errcode = '42501';
    end if;
    if v_next_issued_at is distinct from v_wp.national_id_issued_at then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'national_id_issued_at');
      v_filled_issued_at := (v_wp.national_id_issued_at is null and v_next_issued_at is not null);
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
    if not v_in_scope and nullif(pg_catalog.btrim(coalesce(v_wp.national_id_issued_place, '')), '') is not null then
      raise exception 'WORKER_PROFILE_ACCESS_DENIED' using errcode = '42501';
    end if;
    if v_next_issued_place is distinct from v_wp.national_id_issued_place then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'national_id_issued_place');
      v_filled_issued_place := (nullif(pg_catalog.btrim(coalesce(v_wp.national_id_issued_place, '')), '') is null and v_next_issued_place is not null);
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

  v_profile := public.worker_identity__internal_build_profile_summary(
    p_auth_subject, p_app_user_id, v_wp.worker_id, true
  );

  if (p_patch ? 'phone') and not v_phone_preserved_masked then
    v_profile := v_profile || pg_catalog.jsonb_build_object('phone', v_next_phone, 'phone_masked', false);
  end if;

  if not v_in_scope then
    -- Echo back only newly filled fields supplied by this caller, never hidden pre-existing PII or CCCD
    v_profile := pg_catalog.jsonb_set(v_profile, '{national_id}', 'null'::jsonb, true);
    if v_filled_dob then
      v_profile := pg_catalog.jsonb_set(v_profile, '{date_of_birth}', pg_catalog.to_jsonb(pg_catalog.to_char(v_next_dob, 'YYYY-MM-DD')), true);
    end if;
    if v_filled_address then
      v_profile := pg_catalog.jsonb_set(v_profile, '{address}', pg_catalog.to_jsonb(v_next_address), true);
    end if;
    if v_filled_issued_at then
      v_profile := pg_catalog.jsonb_set(v_profile, '{national_id_issued_at}', pg_catalog.to_jsonb(pg_catalog.to_char(v_next_issued_at, 'YYYY-MM-DD')), true);
    end if;
    if v_filled_issued_place then
      v_profile := pg_catalog.jsonb_set(v_profile, '{national_id_issued_place}', pg_catalog.to_jsonb(v_next_issued_place), true);
    end if;
  end if;

  v_result := pg_catalog.jsonb_build_object(
    'worker_id', v_wp.worker_id,
    'version', v_wp.version,
    'changed_fields', pg_catalog.to_jsonb(v_changed_fields),
    'replayed', false,
    'profile', v_profile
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

-- 1.3 SEC-02: worker_identity_search_profiles_v2
--     - Blank query restricted to in_my_scope (no global directory dump).
--     - Phone filter matches only rows where actor can_view_full_phone (or in_my_scope).
--     - Out-of-scope rows redact date_of_birth & address to null (preserving all JSON keys).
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
  v_has_search_filter boolean := false;
  v_query_digits text := null;
  v_can_intake boolean := false;
  v_is_full_admin boolean := false;
  v_can_provision boolean := false;
  v_filter_cccd text := null;
  v_filter_nid_kind text := null;
  v_filter_phone text := null;
  v_normalized_phone text := null;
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

  v_has_search_filter := (v_query is not null or v_raw_nid is not null or v_raw_code is not null);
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
      v_normalized_phone := public.crm__internal_normalize_phone(v_query);
      if v_normalized_phone is not null then
        v_filter_phone := v_normalized_phone;
        if v_matched_via = 'LIST' then
          v_matched_via := 'PHONE';
        end if;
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
       and wp.voided_at is null
       and (
         v_filter_cccd is null
         or (wp.national_id_kind = v_filter_nid_kind and wp.national_id_normalized = v_filter_cccd)
       )
       and (v_filter_code_worker_id is null or wp.worker_id = v_filter_code_worker_id)
       and (
         v_filter_phone is null
         or (
           public.worker_identity__internal_can_view_full_phone(p_auth_subject, p_app_user_id, wp.worker_id)
           and (
             public.crm__internal_normalize_phone(wp.phone) = v_filter_phone
             or exists (
               select 1
                 from public.direct_entries e
                where e.worker_id = wp.worker_id
                  and e.deleted_at is null
                  and e.voided_at is null
                  and e.worker_details->'phone'->>'state' = 'provided'
                  and public.crm__internal_normalize_phone(e.worker_details->'phone'->>'value') = v_filter_phone
             )
           )
         )
       )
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
       and (
         (v_can_intake and v_has_search_filter)
         or public.worker_identity__internal_can_view_profile(p_auth_subject, p_app_user_id, wp.worker_id)
       )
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
                        'date_of_birth', case when sf.in_my_scope and p.date_of_birth is not null then pg_catalog.to_char(p.date_of_birth, 'YYYY-MM-DD') else null end,
                        'gender', p.gender,
                        'phone', case
                          when not v_can_intake then null
                          when sf.can_full_phone then p.phone
                          else public.worker_identity__internal_mask_phone(p.phone)
                        end,
                        'phone_masked', (p.phone is not null and not sf.can_full_phone),
                        'address', case when v_can_intake and sf.in_my_scope then p.address else null end,
                        'national_id_kind', p.national_id_kind,
                        'national_id_masked', public.worker_identity__internal_mask_cccd(p.national_id_normalized),
                        'national_id', case
                          when v_can_intake and (sf.in_my_scope or v_matched_via = 'CCCD')
                            then p.national_id_normalized
                          else null
                        end,
                        'cccd_ref', case when p.national_id_kind = 'CCCD_12' then public.worker_identity__internal_cccd_ref(p.national_id_normalized) else null end,
                        'version', p.version,
                        'cccd_locked', public.worker_identity__internal_profile_cccd_locked(p.worker_id),
                        'in_my_scope', sf.in_my_scope,
                        'worker_account_id', case
                          when sf.in_my_scope
                           and wa.worker_account_id is not null
                           and wa.account_state in ('ACTIVE', 'LOCKED')
                            then wa.worker_account_id
                          else null
                        end,
                        'worker_account_linked', (
                          sf.in_my_scope
                          and wa.worker_account_id is not null
                          and wa.account_state in ('ACTIVE', 'LOCKED')
                        ),
                        'can_reset_worker_password', (
                          sf.in_my_scope
                          and v_is_full_admin
                          and wa.worker_account_id is not null
                          and wa.account_state in ('ACTIVE', 'LOCKED')
                        ),
                        'worker_account_state', case
                          when not v_can_provision or not sf.in_my_scope then null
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
               cross join lateral (
                 select public.worker_identity__internal_can_view_profile(p_auth_subject, p_app_user_id, p.worker_id) as in_my_scope,
                        public.worker_identity__internal_can_view_full_phone(p_auth_subject, p_app_user_id, p.worker_id) as can_full_phone
               ) sf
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

-- 1.4 SEC-02: worker_identity_search_profiles (v1 compat parity)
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
  v_has_search_filter boolean := false;
  v_query_digits text := null;
  v_can_intake boolean := false;
  v_filter_cccd text := null;
  v_filter_nid_kind text := null;
  v_filter_phone text := null;
  v_normalized_phone text := null;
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

  v_has_search_filter := (v_query is not null or v_raw_nid is not null or v_raw_code is not null);
  v_can_intake := public.worker_identity__internal_can_intake(p_auth_subject, p_app_user_id);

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
      v_normalized_phone := public.crm__internal_normalize_phone(v_query);
      if v_normalized_phone is not null then
        v_filter_phone := v_normalized_phone;
        if v_matched_via = 'LIST' then
          v_matched_via := 'PHONE';
        end if;
      else
        v_filter_name_norm := public.worker_identity_normalize_name(v_query);
        if v_matched_via = 'LIST' then
          v_matched_via := 'NAME';
        end if;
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
       and wp.voided_at is null
       and (
         v_filter_cccd is null
         or (wp.national_id_kind = v_filter_nid_kind and wp.national_id_normalized = v_filter_cccd)
       )
       and (v_filter_code_worker_id is null or wp.worker_id = v_filter_code_worker_id)
       and (
         v_filter_phone is null
         or (
           public.worker_identity__internal_can_view_full_phone(p_auth_subject, p_app_user_id, wp.worker_id)
           and (
             public.crm__internal_normalize_phone(wp.phone) = v_filter_phone
             or exists (
               select 1
                 from public.direct_entries e
                where e.worker_id = wp.worker_id
                  and e.deleted_at is null
                  and e.voided_at is null
                  and e.worker_details->'phone'->>'state' = 'provided'
                  and public.crm__internal_normalize_phone(e.worker_details->'phone'->>'value') = v_filter_phone
             )
           )
         )
       )
       and (v_filter_name_norm is null or pg_catalog.strpos(wp.display_name_norm, v_filter_name_norm) > 0)
       and (
         (v_can_intake and v_has_search_filter)
         or public.worker_identity__internal_can_view_profile(p_auth_subject, p_app_user_id, wp.worker_id)
       )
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
                        'date_of_birth', case when sf.in_my_scope and p.date_of_birth is not null then pg_catalog.to_char(p.date_of_birth, 'YYYY-MM-DD') else null end,
                        'gender', p.gender,
                        'phone', case
                          when not v_can_intake then null
                          when sf.can_full_phone then p.phone
                          else public.worker_identity__internal_mask_phone(p.phone)
                        end,
                        'phone_masked', (p.phone is not null and not sf.can_full_phone),
                        'address', case when v_can_intake and sf.in_my_scope then p.address else null end,
                        'national_id_kind', p.national_id_kind,
                        'national_id_masked', public.worker_identity__internal_mask_cccd(p.national_id_normalized),
                        'national_id', case
                          when v_can_intake and (sf.in_my_scope or v_matched_via = 'CCCD')
                            then p.national_id_normalized
                          else null
                        end,
                        'cccd_ref', case when p.national_id_kind = 'CCCD_12' then public.worker_identity__internal_cccd_ref(p.national_id_normalized) else null end,
                        'version', p.version,
                        'cccd_locked', public.worker_identity__internal_profile_cccd_locked(p.worker_id),
                        'in_my_scope', sf.in_my_scope,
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
               cross join lateral (
                 select public.worker_identity__internal_can_view_profile(p_auth_subject, p_app_user_id, p.worker_id) as in_my_scope,
                        public.worker_identity__internal_can_view_full_phone(p_auth_subject, p_app_user_id, p.worker_id) as can_full_phone
               ) sf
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

-- 1.5 SEC-02: worker_identity_get_profile
--     - Out-of-scope: summary already redacts national_id, date_of_birth, address,
--       national_id_issued_at, national_id_issued_place to null.
--     - Revisions returned ONLY when coalesce(p_include_revisions, false) and v_in_scope
--       (when p_include_revisions = true and not v_in_scope -> empty array '[]').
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
  v_in_scope boolean := false;
  v_can_full_phone boolean := false;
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

  v_can_intake := public.worker_identity__internal_can_intake(p_auth_subject, p_app_user_id);
  v_in_scope := public.worker_identity__internal_can_view_profile(p_auth_subject, p_app_user_id, v_canonical_id);
  if not (v_can_intake or v_in_scope) then
    raise exception 'WORKER_PROFILE_ACCESS_DENIED' using errcode = '42501';
  end if;

  v_can_full_phone := public.worker_identity__internal_can_view_full_phone(p_auth_subject, p_app_user_id, v_canonical_id);
  v_summary := public.worker_identity__internal_build_profile_summary(
    p_auth_subject,
    p_app_user_id,
    v_canonical_id,
    false
  );

  if not v_in_scope then
    v_summary := v_summary || pg_catalog.jsonb_build_object(
      'national_id', null,
      'date_of_birth', null,
      'address', null,
      'national_id_issued_at', null,
      'national_id_issued_place', null,
      'episode_count', (
        select count(*)::integer
          from public.direct_entries e
         where e.worker_id = v_canonical_id
           and e.deleted_at is null
           and e.voided_at is null
      )
    );
  end if;

  if coalesce(p_include_revisions, false) then
    if v_in_scope then
      select coalesce(
               pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object(
                   'revision_id', r.revision_id,
                   'version', r.version,
                   'source_flow', r.source_flow,
                   'actor_user_id', r.actor_user_id,
                   'actor_display_name', u.display_name,
                   'changed_fields', pg_catalog.to_jsonb(r.changed_fields),
                   'before_snapshot', public.worker_identity__internal_mask_revision_snapshot(
                     r.before_snapshot,
                     not v_can_full_phone,
                     (not v_can_intake or not v_in_scope)
                   ),
                   'after_snapshot', public.worker_identity__internal_mask_revision_snapshot(
                     r.after_snapshot,
                     not v_can_full_phone,
                     (not v_can_intake or not v_in_scope)
                   ),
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
    else
      v_revisions := '[]'::jsonb;
    end if;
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

-- 1.6 SEC-02 & SEC-27: worker_identity_lookup_by_cccd
--     - When not v_can_intake: return uniform status='NOT_FOUND' for out-of-scope
--       EXISTING_PROFILE and NEEDS_RECONCILIATION (zero 403 vs NOT_FOUND oracle).
--     - When v_can_intake = true: keep echoing national_id (caller supplied exact CCCD)
--       while out-of-scope demographic PII (address/date_of_birth/issued_*) stays null.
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
  v_profile jsonb;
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
    v_can_view := public.worker_identity__internal_can_view_profile(
      p_auth_subject,
      p_app_user_id,
      (v_inspect->>'worker_id')::uuid
    );

    if not v_can_intake and not v_can_view then
      return pg_catalog.jsonb_build_object(
        'status', 'NOT_FOUND',
        'cccd_ref', v_cccd_ref,
        'national_id', null,
        'national_id_masked', v_masked,
        'profile', null,
        'reconciliation', null
      );
    end if;

    v_profile := public.worker_identity__internal_build_profile_summary(
      p_auth_subject,
      p_app_user_id,
      (v_inspect->>'worker_id')::uuid,
      true
    );

    -- Caller explicitly supplied exact 12-digit CCCD; echo national_id for intake staff
    if v_can_intake and v_profile is not null then
      v_profile := pg_catalog.jsonb_set(v_profile, '{national_id}', pg_catalog.to_jsonb(v_cccd_12), true);
    end if;

    return pg_catalog.jsonb_build_object(
      'status', 'EXISTING_PROFILE',
      'cccd_ref', v_cccd_ref,
      'national_id', case when v_can_intake then v_cccd_12 else null end,
      'national_id_masked', v_masked,
      'profile', v_profile,
      'reconciliation', null
    );
  end if;

  if v_status = 'NEEDS_RECONCILIATION' then
    if not v_can_intake then
      return pg_catalog.jsonb_build_object(
        'status', 'NOT_FOUND',
        'cccd_ref', v_cccd_ref,
        'national_id', null,
        'national_id_masked', v_masked,
        'profile', null,
        'reconciliation', null
      );
    end if;

    return pg_catalog.jsonb_build_object(
      'status', 'NEEDS_RECONCILIATION',
      'cccd_ref', v_cccd_ref,
      'national_id', v_cccd_12,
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

-- =============================================================================
-- SECTION 2: CRM Hardening (SEC-03, SEC-04, SEC-10, SEC-12)
-- =============================================================================

-- 2.1 SEC-03: crm_get_conversation_thread_v1
--     Enforce v_is_assigned_open (queue_state = 'ASSIGNED' and not archived_to_stop_care)
--     in both v_is_assigned_to_me and non-manager gate, plus block non-manager query by
--     p_care_cycle_id when another newer open cycle exists for another owner.
create or replace function public.crm_get_conversation_thread_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_conversation_id uuid default null,
  p_care_cycle_id uuid default null,
  p_contact_id uuid default null,
  p_limit integer default 60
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
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_limit integer := coalesce(p_limit, 60);
  v_conv public.crm_conversations%rowtype;
  v_conv_found boolean := false;
  v_account public.crm_channel_accounts%rowtype;
  v_cycle public.crm_care_cycles%rowtype;
  v_cycle_found boolean := false;
  v_contact public.crm_contacts%rowtype;
  v_is_assigned_open boolean := false;
  v_is_assigned_to_me boolean := false;
  v_mask boolean := false;
  v_free_open boolean := false;
  v_api_open boolean := false;
  v_human_active boolean := false;
  v_sla_breached boolean := false;
  v_messages jsonb := '[]'::jsonb;
  v_tags jsonb := '[]'::jsonb;
  v_phones jsonb := '[]'::jsonb;
  v_linked_worker_profile jsonb := null;
  v_root_worker_id uuid := null;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  if p_conversation_id is null and p_care_cycle_id is null and p_contact_id is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_limit not between 1 and 200 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if p_conversation_id is not null then
    select cv.* into v_conv
      from public.crm_conversations cv
     where cv.conversation_id = p_conversation_id;
    if not found then
      raise exception 'CONVERSATION_NOT_FOUND' using errcode = 'P0002';
    end if;
    v_conv_found := true;

    select ct.* into v_contact
      from public.crm_contacts ct
     where ct.contact_id = v_conv.contact_id;

    select c.* into v_cycle
      from public.crm_care_cycles c
     where c.contact_id = v_conv.contact_id
       and (
         c.queue_state in ('ASSIGNED', 'QUEUED')
         or c.care_cycle_id = v_conv.care_cycle_id
       )
     order by (c.queue_state in ('ASSIGNED', 'QUEUED')) desc,
              (c.care_cycle_id = v_conv.care_cycle_id) desc,
              c.created_at desc
     limit 1;
    v_cycle_found := found;
  elsif p_care_cycle_id is not null then
    select c.* into v_cycle
      from public.crm_care_cycles c
     where c.care_cycle_id = p_care_cycle_id;
    if not found then
      raise exception 'CARE_CYCLE_NOT_FOUND' using errcode = 'P0002';
    end if;
    v_cycle_found := true;

    select ct.* into v_contact
      from public.crm_contacts ct
     where ct.contact_id = v_cycle.contact_id;

    select cv.* into v_conv
      from public.crm_conversations cv
     where cv.care_cycle_id = v_cycle.care_cycle_id
        or cv.contact_id = v_cycle.contact_id
     order by (cv.care_cycle_id = v_cycle.care_cycle_id) desc, cv.last_message_at desc, cv.conversation_id desc
     limit 1;
    v_conv_found := found;
  else
    select ct.* into v_contact
      from public.crm_contacts ct
     where ct.contact_id = p_contact_id;
    if not found then
      raise exception 'CONTACT_NOT_FOUND' using errcode = 'P0002';
    end if;

    select cv.* into v_conv
      from public.crm_conversations cv
     where cv.contact_id = v_contact.contact_id
     order by cv.last_message_at desc, cv.conversation_id desc
     limit 1;
    v_conv_found := found;

    select c.* into v_cycle
      from public.crm_care_cycles c
     where c.contact_id = v_contact.contact_id
     order by (c.queue_state in ('ASSIGNED', 'QUEUED')) desc,
              (v_conv_found and c.care_cycle_id = v_conv.care_cycle_id) desc,
              c.created_at desc
     limit 1;
    v_cycle_found := found;
  end if;

  v_is_assigned_open := (
    v_cycle_found
    and v_cycle.queue_state = 'ASSIGNED'
    and not coalesce(v_cycle.archived_to_stop_care, false)
  );
  v_is_assigned_to_me := (
    v_is_assigned_open
    and v_cycle.assigned_app_user_id = p_app_user_id
  );

  -- Non-managers MUST only access threads whose cycle is actively ASSIGNED to them
  -- and not archived to stop-care, with no newer open cycle owned by another agent.
  if not v_can_manage then
    if not v_is_assigned_to_me then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;

    if p_care_cycle_id is not null and exists (
      select 1
        from public.crm_care_cycles c2
       where c2.contact_id = v_cycle.contact_id
         and c2.care_cycle_id <> v_cycle.care_cycle_id
         and c2.queue_state in ('ASSIGNED', 'QUEUED')
         and not coalesce(c2.archived_to_stop_care, false)
         and c2.assigned_app_user_id is distinct from p_app_user_id
    ) then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
  end if;

  v_mask := (not v_can_manage and not v_is_assigned_to_me);

  if not v_mask
     and not public.crm__internal_is_bod_viewer_only(p_app_user_id)
     and v_contact.worker_id is not null then
    v_root_worker_id := coalesce(public.crm__internal_resolve_root_worker_id(v_contact.worker_id), v_contact.worker_id);
    select pg_catalog.jsonb_build_object(
      'worker_id', wp.worker_id,
      'worker_code', wp.worker_code,
      'has_cccd_12', coalesce(wp.national_id_kind = 'CCCD_12' and wp.national_id_normalized ~ '^[0-9]{12}$', false),
      'national_id_12', case
        when coalesce(wp.national_id_kind = 'CCCD_12' and wp.national_id_normalized ~ '^[0-9]{12}$', false)
          then wp.national_id_normalized
        else null
      end,
      'display_name', wp.display_name,
      'date_of_birth', wp.date_of_birth,
      'gender', wp.gender,
      'address', wp.address
    )
      into v_linked_worker_profile
      from public.worker_profiles wp
     where wp.worker_id = v_root_worker_id;
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'contact_phone_id', cp.contact_phone_id,
        'phone_normalized', case
          when v_mask then public.crm__internal_mask_phone(cp.phone_normalized)
          else cp.phone_normalized
        end,
        'is_primary', cp.is_primary,
        'is_shared_phone', cp.is_shared_phone,
        'active', cp.active
      )
      order by cp.is_primary desc, cp.created_at asc
    ),
    '[]'::jsonb
  )
    into v_phones
    from public.crm_contact_phones cp
   where cp.contact_id = v_contact.contact_id
     and cp.active = true;

  if v_cycle_found then
    select coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'tag_id', t.tag_id,
          'code', t.code,
          'label', t.label,
          'color_key', t.color_key,
          'stage_hint', t.stage_hint
        )
        order by t.sort_order asc, t.label asc, t.tag_id asc
      ),
      '[]'::jsonb
    )
      into v_tags
      from public.crm_care_cycle_tags cct
      join public.crm_tags t on t.tag_id = cct.tag_id
     where cct.care_cycle_id = v_cycle.care_cycle_id;
  end if;

  if v_conv_found then
    select ca.* into v_account
      from public.crm_channel_accounts ca
     where ca.channel_account_id = v_conv.channel_account_id;

    v_free_open := (v_conv.window_free_until is not null and v_conv.window_free_until > v_now);
    v_api_open := (v_conv.window_api_until is not null and v_conv.window_api_until > v_now);
    v_human_active := (
      v_conv.handover_mode = 'HUMAN_TALKING'
      and v_conv.human_active_until is not null
      and v_conv.human_active_until > v_now
    );
    v_sla_breached := (
      v_conv.waiting_agent_reply_since is not null
      and v_conv.waiting_agent_reply_since <= v_now - interval '10 minutes'
      and coalesce(case when v_cycle_found then v_cycle.queue_state else 'OPEN' end, 'OPEN') <> 'CLOSED'
    );

    select coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'message_id', m.message_id,
          'conversation_id', m.conversation_id,
          'provider_msg_id', m.provider_msg_id,
          'sender_kind', m.sender_kind,
          'sender_app_user_id', m.sender_app_user_id,
          'sender_display_name', case
            when m.sender_app_user_id is not null
              then coalesce(public.crm__internal_resolve_user_display_name(m.sender_app_user_id), m.sender_display_name)
            else m.sender_display_name
          end,
          'content_type', m.content_type,
          'body_text', case
            when v_mask then public.crm__internal_redact_phones_in_text(m.body_text)
            else m.body_text
          end,
          'attachment_meta', case
            when v_mask then public.crm__internal_scrub_phone_context(m.attachment_meta)
            else m.attachment_meta
          end,
          'extracted_phone_normalized', case
            when v_mask then null
            else m.extracted_phone_normalized
          end,
          'delivery_status', m.delivery_status,
          'error_code', m.error_code,
          'created_at', public.crm__internal_iso_utc(m.created_at)
        )
        order by m.created_at asc, m.message_id asc
      ),
      '[]'::jsonb
    )
      into v_messages
      from (
        select cm.*
          from public.crm_conversation_messages cm
         where cm.conversation_id = v_conv.conversation_id
         order by cm.created_at desc, cm.message_id desc
         limit v_limit
      ) m;
  end if;

  return pg_catalog.jsonb_build_object(
    'conversation', case
      when not v_conv_found then null
      else pg_catalog.jsonb_build_object(
        'conversation_id', v_conv.conversation_id,
        'channel_account_id', v_conv.channel_account_id,
        'channel_kind', v_account.channel_kind,
        'channel_display_name', v_account.display_name,
        'external_account_id', v_account.external_account_id,
        'oa_public_url', v_account.oa_public_url,
        'has_zns_template', (v_account.zns_invite_template_id is not null),
        'external_user_id', v_conv.external_user_id,
        'external_display_name', v_conv.external_display_name,
        'external_avatar_url', v_conv.external_avatar_url,
        'contact_id', v_conv.contact_id,
        'care_cycle_id', coalesce(case when v_cycle_found then v_cycle.care_cycle_id else null end, v_conv.care_cycle_id),
        'has_phone', v_conv.has_phone,
        'inbound_turn_count', v_conv.inbound_turn_count,
        'needs_human_attention', v_conv.needs_human_attention,
        'handover_mode', v_conv.handover_mode,
        'effective_handover_mode', case when v_human_active then 'HUMAN_TALKING' else 'BOT_ACTIVE' end,
        'human_active_until', public.crm__internal_iso_utc(v_conv.human_active_until),
        'window_free_until', public.crm__internal_iso_utc(v_conv.window_free_until),
        'window_api_until', public.crm__internal_iso_utc(v_conv.window_api_until),
        'unread_count', v_conv.unread_count,
        'last_customer_message_at', public.crm__internal_iso_utc(v_conv.last_customer_message_at),
        'last_outbound_at', public.crm__internal_iso_utc(v_conv.last_outbound_at),
        'first_agent_reply_at', public.crm__internal_iso_utc(v_conv.first_agent_reply_at),
        'waiting_agent_reply_since', public.crm__internal_iso_utc(v_conv.waiting_agent_reply_since),
        'last_message_preview', case
          when v_mask then public.crm__internal_redact_phones_in_text(v_conv.last_message_preview)
          else v_conv.last_message_preview
        end,
        'last_message_at', public.crm__internal_iso_utc(v_conv.last_message_at),
        'version', v_conv.version
      )
    end,
    'messages', v_messages,
    'contact', pg_catalog.jsonb_build_object(
      'contact_id', v_contact.contact_id,
      'full_name', v_contact.full_name,
      'desired_project_id', v_contact.desired_project_id,
      'desired_industrial_park_id', v_contact.desired_industrial_park_id,
      'do_not_contact', v_contact.do_not_contact,
      'worker_id', v_contact.worker_id,
      'phones', v_phones,
      'primary_phone', case
        when pg_catalog.jsonb_array_length(v_phones) > 0 then v_phones->0->>'phone_normalized'
        else null
      end
    ),
    'linked_worker_profile', v_linked_worker_profile,
    'cycle', case
      when not v_cycle_found then null
      else pg_catalog.jsonb_build_object(
        'care_cycle_id', v_cycle.care_cycle_id,
        'queue_state', v_cycle.queue_state,
        'stage', v_cycle.stage,
        'assigned_app_user_id', v_cycle.assigned_app_user_id,
        'assigned_display_name', public.crm__internal_resolve_user_display_name(v_cycle.assigned_app_user_id),
        'assignment_origin', v_cycle.assignment_origin,
        'priority_reclaim_due_at', public.crm__internal_iso_utc(v_cycle.priority_reclaim_due_at),
        'previous_assigned_app_user_id', v_cycle.previous_assigned_app_user_id,
        'last_reclaim_reason', v_cycle.last_reclaim_reason,
        'reclaimed_to_pool_count', v_cycle.reclaimed_to_pool_count,
        'target_project_id', v_cycle.target_project_id,
        'target_project_name', (
          select p.display_name from public.direct_entry_projects p where p.project_id = v_cycle.target_project_id
        ),
        'next_action_due_at', public.crm__internal_iso_utc(v_cycle.next_action_due_at),
        'has_new_inbound_touch', v_cycle.has_new_inbound_touch,
        'archived_to_stop_care', v_cycle.archived_to_stop_care,
        'stop_care_proposed_at', public.crm__internal_iso_utc(v_cycle.stop_care_proposed_at),
        'stop_care_proposed_reason_code', v_cycle.stop_care_proposed_reason_code,
        'version', v_cycle.version,
        'tags', v_tags
      )
    end,
    'free_window_open', v_free_open,
    'api_window_open', v_api_open,
    'human_active', v_human_active,
    'sla_breached', v_sla_breached,
    'phone_masked', v_mask
  );
end;
$function$;

revoke all on function public.crm_get_conversation_thread_v1(uuid, uuid, uuid, uuid, uuid, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_get_conversation_thread_v1(uuid, uuid, uuid, uuid, uuid, integer)
  to service_role;

-- 2.2 SEC-04 Internal Helper: filter dispute evidence_snapshot for non-manager
--     non-current-owner claimants (keep claimant's own attempts/appointments/messages,
--     mask handoff_phone_normalized & redact phones in chat body_text).
create or replace function public.crm__internal_filter_dispute_evidence(
  p_evidence jsonb,
  p_viewer_app_user_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_attempts jsonb := '[]'::jsonb;
  v_appts jsonb := '[]'::jsonb;
  v_msgs jsonb := '[]'::jsonb;
begin
  if p_evidence is null or pg_catalog.jsonb_typeof(p_evidence) <> 'object' then
    return p_evidence;
  end if;

  if p_viewer_app_user_id is null then
    return p_evidence || pg_catalog.jsonb_build_object(
      'contact_attempts_count', 0,
      'recent_attempts', '[]'::jsonb,
      'appointments_count', 0,
      'appointments', '[]'::jsonb,
      'chat_messages_count', 0,
      'recent_chat_messages', '[]'::jsonb
    );
  end if;

  select coalesce(pg_catalog.jsonb_agg(elem order by ord), '[]'::jsonb)
    into v_attempts
    from pg_catalog.jsonb_array_elements(
      case
        when pg_catalog.jsonb_typeof(p_evidence->'recent_attempts') = 'array'
          then p_evidence->'recent_attempts'
        else '[]'::jsonb
      end
    ) with ordinality as t(elem, ord)
   where nullif(elem->>'actor_app_user_id', '')::uuid = p_viewer_app_user_id;

  select coalesce(
           pg_catalog.jsonb_agg(
             elem || pg_catalog.jsonb_build_object(
               'handoff_phone_normalized',
               case
                 when nullif(elem->>'handoff_phone_normalized', '') is not null
                   then public.crm__internal_mask_phone(elem->>'handoff_phone_normalized')
                 else null
               end
             )
             order by ord
           ),
           '[]'::jsonb
         )
    into v_appts
    from pg_catalog.jsonb_array_elements(
      case
        when pg_catalog.jsonb_typeof(p_evidence->'appointments') = 'array'
          then p_evidence->'appointments'
        else '[]'::jsonb
      end
    ) with ordinality as t(elem, ord)
   where nullif(elem->>'created_by_app_user_id', '')::uuid = p_viewer_app_user_id;

  select coalesce(
           pg_catalog.jsonb_agg(
             elem || pg_catalog.jsonb_build_object(
               'body_text',
               case
                 when elem->>'body_text' is not null
                   then public.crm__internal_redact_phones_in_text(elem->>'body_text')
                 else null
               end
             )
             order by ord
           ),
           '[]'::jsonb
         )
    into v_msgs
    from pg_catalog.jsonb_array_elements(
      case
        when pg_catalog.jsonb_typeof(p_evidence->'recent_chat_messages') = 'array'
          then p_evidence->'recent_chat_messages'
        else '[]'::jsonb
      end
    ) with ordinality as t(elem, ord)
   where nullif(elem->>'sender_app_user_id', '')::uuid = p_viewer_app_user_id;

  return p_evidence || pg_catalog.jsonb_build_object(
    'contact_attempts_count', pg_catalog.jsonb_array_length(v_attempts),
    'recent_attempts', v_attempts,
    'appointments_count', pg_catalog.jsonb_array_length(v_appts),
    'appointments', v_appts,
    'chat_messages_count', pg_catalog.jsonb_array_length(v_msgs),
    'recent_chat_messages', v_msgs
  );
end;
$function$;

revoke all on function public.crm__internal_filter_dispute_evidence(jsonb, uuid)
  from public, anon, authenticated, service_role;

-- 2.3 SEC-04: crm_create_attribution_dispute_v1
--     - Verify p_care_cycle_id's contact matches p_entry_id (root worker_id or active phone).
--     - Require non-manager claimant nexus to p_entry_id before creating dispute / notifying QLDA.
--     - Keep full evidence_snapshot stored for manager/resolver; return filtered/masked
--       evidence_snapshot to non-manager non-current-owner claimants.
create or replace function public.crm_create_attribution_dispute_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_entry_id uuid,
  p_reason text,
  p_care_cycle_id uuid default null,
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
  v_op text := 'CREATE_ATTRIBUTION_DISPUTE';
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_auth_date date := public.direct_entry_authorization_date();
  v_reason text := nullif(pg_catalog.btrim(p_reason), '');
  v_entry record;
  v_root_worker_id uuid;
  v_entry_phone text;
  v_entry_worker_name text;
  v_cycle public.crm_care_cycles%rowtype;
  v_effective_cycle_id uuid := null;
  v_effective_contact_id uuid := null;
  v_cycle_matches_entry boolean := false;
  v_has_nexus boolean := false;
  v_caller_sees_full_evidence boolean := false;
  v_current_conv public.crm_conversions%rowtype;
  v_evidence jsonb;
  v_returned_evidence jsonb;
  v_cycle_snapshot jsonb := null;
  v_attempts_json jsonb := '[]'::jsonb;
  v_attempts_count integer := 0;
  v_appts_json jsonb := '[]'::jsonb;
  v_appts_count integer := 0;
  v_msgs_json jsonb := '[]'::jsonb;
  v_msgs_count integer := 0;
  v_dispute public.crm_attribution_disputes%rowtype;
  v_claimant_name text;
  v_has_explicit_resolvers boolean := false;
  v_resolver_ids uuid[] := array[]::uuid[];
  v_mgr_id uuid;
  v_qlda_id uuid;
  v_notif_title text;
  v_notif_body text;
  v_qlda_notif_title text;
  v_qlda_notif_body text;
  v_hash text;
  v_replayed jsonb;
  v_result jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  if p_entry_id is null or v_reason is null or pg_catalog.char_length(v_reason) not between 10 and 1500 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'entry_id', p_entry_id,
      'reason', v_reason,
      'care_cycle_id', p_care_cycle_id
    )
  );

  if p_idempotency_key is not null then
    v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
    if v_replayed is not null then
      return v_replayed;
    end if;
  end if;

  select
    e.entry_id,
    e.employee_code,
    e.project_id,
    e.recruiter_id,
    e.created_by_user_id,
    e.first_work_date,
    e.worker_id,
    e.worker_details,
    e.voided_at,
    e.deleted_at,
    s.state as submission_state,
    prj.display_name as project_name,
    r.display_name as recruiter_name,
    wp.worker_code,
    wp.display_name as wp_display_name,
    wp.phone as wp_phone
  into v_entry
  from public.direct_entries e
  join public.direct_entry_submissions s
    on s.submission_id = e.submission_id
  join public.direct_entry_projects prj
    on prj.project_id = e.project_id
  join public.recruiters r
    on r.recruiter_id = e.recruiter_id
  left join public.worker_profiles wp
    on wp.worker_id = public.crm__internal_resolve_root_worker_id(e.worker_id)
  where e.entry_id = p_entry_id;

  if not found then
    raise exception 'ENTRY_NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_entry.submission_state <> 'SUBMITTED' or v_entry.voided_at is not null or v_entry.deleted_at is not null then
    raise exception 'ENTRY_NOT_ELIGIBLE' using errcode = 'PT409';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    public.crm__internal_lock_key('dispute_create:' || p_entry_id::text || ':' || p_app_user_id::text)
  );

  if exists (
    select 1
      from public.crm_attribution_disputes d
     where d.entry_id = p_entry_id
       and d.claimant_app_user_id = p_app_user_id
       and d.status = 'OPEN'
  ) then
    raise exception 'DISPUTE_ALREADY_OPEN' using errcode = 'PT409';
  end if;

  v_root_worker_id := public.crm__internal_resolve_root_worker_id(v_entry.worker_id);
  v_entry_worker_name := coalesce(v_entry.wp_display_name, v_entry.worker_details->>'display_name', v_entry.employee_code);
  v_entry_phone := coalesce(
    public.crm__internal_normalize_phone(v_entry.wp_phone),
    case
      when v_entry.worker_details->'phone'->>'state' = 'provided'
        then public.crm__internal_normalize_phone(v_entry.worker_details->'phone'->>'value')
      else null
    end
  );

  select cv.*
    into v_current_conv
    from public.crm_conversions cv
   where (cv.entry_id = p_entry_id and cv.status = 'CONFIRMED')
      or (cv.candidate_entry_id = p_entry_id and cv.status in ('PENDING_RECONCILE', 'WAITING_ENTRY'))
   order by (cv.status = 'CONFIRMED') desc,
            (cv.status = 'PENDING_RECONCILE') desc,
            cv.updated_at desc,
            cv.conversion_id desc
   limit 1;

  if p_care_cycle_id is not null then
    select c.*
      into v_cycle
      from public.crm_care_cycles c
     where c.care_cycle_id = p_care_cycle_id;

    if not found then
      raise exception 'CARE_CYCLE_NOT_FOUND' using errcode = 'P0002';
    end if;

    if not v_can_manage then
      if v_cycle.assigned_app_user_id is distinct from p_app_user_id
         and v_cycle.previous_assigned_app_user_id is distinct from p_app_user_id
         and not exists (
           select 1
             from public.crm_contact_attempts atp
            where atp.care_cycle_id = v_cycle.care_cycle_id
              and atp.actor_app_user_id = p_app_user_id
         )
         and not exists (
           select 1
             from public.crm_appointments a
            where a.care_cycle_id = v_cycle.care_cycle_id
              and a.created_by_app_user_id = p_app_user_id
         )
         and not exists (
           select 1
             from public.crm_conversation_messages m
             join public.crm_conversations cv on cv.conversation_id = m.conversation_id
            where cv.care_cycle_id = v_cycle.care_cycle_id
              and m.sender_app_user_id = p_app_user_id
         ) then
        raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
      end if;

      -- Verify p_care_cycle_id's contact matches p_entry_id (same root worker_id or active normalized phone)
      select exists (
        select 1
          from public.crm_contacts ct
         where ct.contact_id = v_cycle.contact_id
           and (
             (
               v_root_worker_id is not null
               and ct.worker_id is not null
               and coalesce(public.crm__internal_resolve_root_worker_id(ct.worker_id), ct.worker_id) = v_root_worker_id
             )
             or (
               v_entry_phone is not null
               and exists (
                 select 1
                   from public.crm_contact_phones cp
                  where cp.contact_id = ct.contact_id
                    and cp.phone_normalized = v_entry_phone
                    and cp.active = true
               )
             )
           )
      ) into v_cycle_matches_entry;

      if not v_cycle_matches_entry then
        raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
      end if;
    end if;

    v_effective_cycle_id := v_cycle.care_cycle_id;
    v_effective_contact_id := v_cycle.contact_id;
    v_has_nexus := true;
  else
    select c.*
      into v_cycle
      from public.crm_care_cycles c
      join public.crm_contacts ct on ct.contact_id = c.contact_id
     where (
             (
               v_root_worker_id is not null
               and ct.worker_id is not null
               and coalesce(public.crm__internal_resolve_root_worker_id(ct.worker_id), ct.worker_id) = v_root_worker_id
             )
             or (
               v_entry_phone is not null
               and exists (
                 select 1
                   from public.crm_contact_phones cp
                  where cp.contact_id = ct.contact_id
                    and cp.phone_normalized = v_entry_phone
                    and cp.active = true
               )
             )
           )
       and (
             v_can_manage
             or c.assigned_app_user_id = p_app_user_id
             or c.previous_assigned_app_user_id = p_app_user_id
             or exists (
               select 1
                 from public.crm_contact_attempts atp
                where atp.care_cycle_id = c.care_cycle_id
                  and atp.actor_app_user_id = p_app_user_id
             )
             or exists (
               select 1
                 from public.crm_appointments a
                where a.care_cycle_id = c.care_cycle_id
                  and a.created_by_app_user_id = p_app_user_id
             )
             or exists (
               select 1
                 from public.crm_conversation_messages m
                 join public.crm_conversations cv on cv.conversation_id = m.conversation_id
                where cv.care_cycle_id = c.care_cycle_id
                  and m.sender_app_user_id = p_app_user_id
             )
           )
     order by (c.assigned_app_user_id = p_app_user_id) desc,
              (c.previous_assigned_app_user_id = p_app_user_id) desc,
              (c.queue_state = 'ASSIGNED') desc,
              c.created_at desc,
              c.care_cycle_id desc
     limit 1;

    if found then
      v_effective_cycle_id := v_cycle.care_cycle_id;
      v_effective_contact_id := v_cycle.contact_id;
      v_has_nexus := true;
    elsif v_current_conv.conversion_id is not null
       and (v_can_manage or v_current_conv.marketing_owner_app_user_id = p_app_user_id) then
      v_effective_contact_id := v_current_conv.contact_id;
      v_has_nexus := true;
    elsif v_can_manage then
      v_has_nexus := true;
    else
      -- Check secondary legitimate CRM/ad/intake nexus to p_entry_id for non-managers
      select (
        v_entry.created_by_user_id = p_app_user_id
        or exists (
          select 1
            from public.direct_entry_app_user_recruiter_links l
           where l.app_user_id = p_app_user_id
             and l.recruiter_id = v_entry.recruiter_id
             and l.verified = true
             and l.is_current = true
        )
        or exists (
          select 1
            from public.crm_contacts ct
           where (
             (
               v_root_worker_id is not null
               and ct.worker_id is not null
               and coalesce(public.crm__internal_resolve_root_worker_id(ct.worker_id), ct.worker_id) = v_root_worker_id
             )
             or (
               v_entry_phone is not null
               and exists (
                 select 1
                   from public.crm_contact_phones cp
                  where cp.contact_id = ct.contact_id
                    and cp.phone_normalized = v_entry_phone
                    and cp.active = true
               )
             )
           )
             and (
               exists (
                 select 1
                   from public.crm_lead_sources ls
                  where ls.contact_id = ct.contact_id
                    and ls.created_by_app_user_id = p_app_user_id
               )
               or exists (
                 select 1
                   from public.crm_contact_attempts atp
                  where atp.contact_id = ct.contact_id
                    and atp.actor_app_user_id = p_app_user_id
               )
               or exists (
                 select 1
                   from public.crm_appointments a
                  where a.contact_id = ct.contact_id
                    and a.created_by_app_user_id = p_app_user_id
               )
               or exists (
                 select 1
                   from public.crm_conversation_messages m
                   join public.crm_conversations cv on cv.conversation_id = m.conversation_id
                  where cv.contact_id = ct.contact_id
                    and m.sender_app_user_id = p_app_user_id
               )
             )
        )
      ) into v_has_nexus;
    end if;

    if not v_can_manage and not coalesce(v_has_nexus, false) then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
  end if;

  if v_effective_cycle_id is not null then
    v_cycle_snapshot := pg_catalog.jsonb_build_object(
      'care_cycle_id', v_cycle.care_cycle_id,
      'contact_id', v_cycle.contact_id,
      'queue_state', v_cycle.queue_state,
      'stage', v_cycle.stage,
      'assigned_app_user_id', v_cycle.assigned_app_user_id,
      'previous_assigned_app_user_id', v_cycle.previous_assigned_app_user_id,
      'target_project_id', v_cycle.target_project_id,
      'latest_source_channel', v_cycle.latest_source_channel,
      'first_attempt_at', public.crm__internal_iso_utc(v_cycle.first_attempt_at),
      'last_meaningful_touch_at', public.crm__internal_iso_utc(v_cycle.last_meaningful_touch_at),
      'created_at', public.crm__internal_iso_utc(v_cycle.created_at)
    );
  end if;

  if v_effective_cycle_id is not null or v_effective_contact_id is not null then
    select
      pg_catalog.count(*)::integer,
      coalesce(
        (
          select pg_catalog.jsonb_agg(sub.item order by sub.ord)
            from (
              select
                row_number() over (order by atp.created_at desc, atp.attempt_id desc) as ord,
                pg_catalog.jsonb_build_object(
                  'attempt_id', atp.attempt_id,
                  'actor_app_user_id', atp.actor_app_user_id,
                  'actor_display_name', atp.actor_display_name,
                  'channel', atp.channel,
                  'direction', atp.direction,
                  'outcome_code', atp.outcome_code,
                  'is_meaningful_two_way', atp.is_meaningful_two_way,
                  'summary_note', pg_catalog.left(atp.summary_note, 300),
                  'created_at', public.crm__internal_iso_utc(atp.created_at)
                ) as item
              from public.crm_contact_attempts atp
             where (v_effective_cycle_id is not null and atp.care_cycle_id = v_effective_cycle_id)
                or (v_effective_cycle_id is null and atp.contact_id = v_effective_contact_id)
             order by atp.created_at desc, atp.attempt_id desc
             limit 20
            ) sub
        ),
        '[]'::jsonb
      )
      into v_attempts_count, v_attempts_json
      from public.crm_contact_attempts atp
     where (v_effective_cycle_id is not null and atp.care_cycle_id = v_effective_cycle_id)
        or (v_effective_cycle_id is null and atp.contact_id = v_effective_contact_id);

    select
      pg_catalog.count(*)::integer,
      coalesce(
        (
          select pg_catalog.jsonb_agg(sub.item order by sub.ord)
            from (
              select
                row_number() over (order by a.scheduled_at desc, a.appointment_id desc) as ord,
                pg_catalog.jsonb_build_object(
                  'appointment_id', a.appointment_id,
                  'appointment_kind', a.appointment_kind,
                  'status', a.status,
                  'scheduled_at', public.crm__internal_iso_utc(a.scheduled_at),
                  'target_project_id', a.target_project_id,
                  'handoff_phone_normalized', a.handoff_phone_normalized,
                  'note', pg_catalog.left(a.note, 300),
                  'created_by_app_user_id', a.created_by_app_user_id
                ) as item
              from public.crm_appointments a
             where (v_effective_cycle_id is not null and a.care_cycle_id = v_effective_cycle_id)
                or (v_effective_cycle_id is null and a.contact_id = v_effective_contact_id)
             order by a.scheduled_at desc, a.appointment_id desc
             limit 10
            ) sub
        ),
        '[]'::jsonb
      )
      into v_appts_count, v_appts_json
      from public.crm_appointments a
     where (v_effective_cycle_id is not null and a.care_cycle_id = v_effective_cycle_id)
        or (v_effective_cycle_id is null and a.contact_id = v_effective_contact_id);

    select
      pg_catalog.count(*)::integer,
      coalesce(
        (
          select pg_catalog.jsonb_agg(sub.item order by sub.ord)
            from (
              select
                row_number() over (order by m.created_at desc, m.message_id desc) as ord,
                pg_catalog.jsonb_build_object(
                  'message_id', m.message_id,
                  'conversation_id', m.conversation_id,
                  'sender_kind', m.sender_kind,
                  'sender_app_user_id', m.sender_app_user_id,
                  'sender_display_name', m.sender_display_name,
                  'content_type', m.content_type,
                  'body_text', pg_catalog.left(m.body_text, 300),
                  'created_at', public.crm__internal_iso_utc(m.created_at)
                ) as item
              from public.crm_conversation_messages m
              join public.crm_conversations cv on cv.conversation_id = m.conversation_id
             where (v_effective_cycle_id is not null and cv.care_cycle_id = v_effective_cycle_id)
                or (v_effective_contact_id is not null and cv.contact_id = v_effective_contact_id)
             order by m.created_at desc, m.message_id desc
             limit 20
            ) sub
        ),
        '[]'::jsonb
      )
      into v_msgs_count, v_msgs_json
      from public.crm_conversation_messages m
      join public.crm_conversations cv on cv.conversation_id = m.conversation_id
     where (v_effective_cycle_id is not null and cv.care_cycle_id = v_effective_cycle_id)
        or (v_effective_contact_id is not null and cv.contact_id = v_effective_contact_id);
  end if;

  v_evidence := pg_catalog.jsonb_build_object(
    'captured_at', public.crm__internal_iso_utc(v_now),
    'entry_summary', pg_catalog.jsonb_build_object(
      'entry_id', v_entry.entry_id,
      'employee_code', v_entry.employee_code,
      'worker_code', v_entry.worker_code,
      'worker_name', v_entry_worker_name,
      'project_id', v_entry.project_id,
      'project_name', v_entry.project_name,
      'first_work_date', v_entry.first_work_date,
      'recruiter_id', v_entry.recruiter_id,
      'recruiter_name', v_entry.recruiter_name
    ),
    'cycle', v_cycle_snapshot,
    'contact_attempts_count', coalesce(v_attempts_count, 0),
    'recent_attempts', coalesce(v_attempts_json, '[]'::jsonb),
    'appointments_count', coalesce(v_appts_count, 0),
    'appointments', coalesce(v_appts_json, '[]'::jsonb),
    'chat_messages_count', coalesce(v_msgs_count, 0),
    'recent_chat_messages', coalesce(v_msgs_json, '[]'::jsonb)
  );

  begin
    insert into public.crm_attribution_disputes (
      entry_id, care_cycle_id, conversion_id,
      claimant_app_user_id, current_entry_recruiter_id, current_crm_owner_app_user_id,
      status, reason, evidence_snapshot, qlda_response_status
    ) values (
      p_entry_id,
      v_effective_cycle_id,
      v_current_conv.conversion_id,
      p_app_user_id,
      v_entry.recruiter_id,
      v_current_conv.marketing_owner_app_user_id,
      'OPEN',
      v_reason,
      v_evidence,
      'PENDING'
    ) returning * into v_dispute;
  exception
    when unique_violation then
      raise exception 'DISPUTE_ALREADY_OPEN' using errcode = 'PT409';
  end;

  v_claimant_name := public.crm__internal_resolve_user_display_name(p_app_user_id);

  select exists (
    select 1
      from public.direct_entry_app_users u0
     where u0.enabled = true
       and u0.app_user_id <> p_app_user_id
       and public.crm__internal_user_has_explicit_dispute_or_manage_role(u0.app_user_id)
  ) into v_has_explicit_resolvers;

  v_notif_title := pg_catalog.left(
    'Khiếu nại ghi công mới: ' || v_entry_worker_name || ' (' || coalesce(v_entry.worker_code, v_entry.employee_code) || ')',
    300
  );
  v_notif_body := pg_catalog.left(
    coalesce(v_claimant_name, 'NVTD')
    || ' gửi khiếu nại ghi công hồ sơ ' || v_entry.employee_code
    || ' (' || v_entry_worker_name || ' — ' || coalesce(v_entry.project_name, v_entry.project_id)
    || '). Lý do: ' || pg_catalog.left(v_reason, 240),
    2000
  );

  for v_mgr_id in
    select u.app_user_id
      from public.direct_entry_app_users u
     where u.enabled = true
       and u.app_user_id <> p_app_user_id
       and (
         case
           when v_has_explicit_resolvers
             then public.crm__internal_user_has_explicit_dispute_or_manage_role(u.app_user_id)
           else public.crm__internal_user_can_resolve_disputes(u.app_user_id)
         end
       )
     order by u.app_user_id asc
  loop
    v_resolver_ids := pg_catalog.array_append(v_resolver_ids, v_mgr_id);

    insert into public.crm_notifications (
      recipient_app_user_id, kind, event_key,
      care_cycle_id, dispute_id, project_id,
      title, body, deep_link_path
    ) values (
      v_mgr_id,
      'ATTRIBUTION_DISPUTE_OPENED',
      'dispute:open:' || v_dispute.dispute_id::text,
      v_dispute.care_cycle_id,
      v_dispute.dispute_id,
      v_entry.project_id,
      v_notif_title,
      v_notif_body,
      '/crm/management?tab=reconcile'
    )
    on conflict (recipient_app_user_id, event_key) do nothing;
  end loop;

  v_qlda_notif_title := pg_catalog.left(
    'Khiếu nại nguồn tuyển từ CRM: ' || v_entry_worker_name || ' (' || coalesce(v_entry.worker_code, v_entry.employee_code) || ')',
    300
  );
  v_qlda_notif_body := pg_catalog.left(
    coalesce(v_claimant_name, 'Chuyên viên CRM')
    || ' phản ánh lệch thông tin tiếp nhận NLĐ ' || v_entry_worker_name
    || ' (' || coalesce(v_entry.worker_code || ' · ', '') || v_entry.employee_code
    || ' — ' || coalesce(v_entry.project_name, v_entry.project_id)
    || '). Vui lòng kiểm tra và bấm Đã xử lý hoặc Từ chối xử lý khiếu nại. Lý do: '
    || pg_catalog.left(v_reason, 240),
    2000
  );

  for v_qlda_id in
    select distinct u.app_user_id
      from public.direct_entry_app_users u
     where u.enabled = true
       and u.app_user_id <> p_app_user_id
       and not (u.app_user_id = any(v_resolver_ids))
       and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
       and not public.crm__internal_is_bod_viewer_only(u.app_user_id)
       and (
         u.app_user_id = v_entry.created_by_user_id
         or (
           v_entry.project_id is not null
           and public.salary_advance__internal_is_effective_project_manager(
                 u.app_user_id,
                 v_entry.project_id,
                 v_auth_date
               )
         )
       )
     order by u.app_user_id asc
  loop
    insert into public.crm_notifications (
      recipient_app_user_id, kind, event_key,
      care_cycle_id, dispute_id, project_id,
      title, body, deep_link_path
    ) values (
      v_qlda_id,
      'ATTRIBUTION_DISPUTE_OPENED',
      'dispute:open:qlda:' || v_dispute.dispute_id::text,
      v_dispute.care_cycle_id,
      v_dispute.dispute_id,
      v_entry.project_id,
      v_qlda_notif_title,
      v_qlda_notif_body,
      '/direct-entry/workers?tab=crm-handoff'
    )
    on conflict (recipient_app_user_id, event_key) do nothing;
  end loop;

  v_caller_sees_full_evidence := (
    v_can_manage
    or (
      v_effective_cycle_id is not null
      and v_cycle.queue_state = 'ASSIGNED'
      and not coalesce(v_cycle.archived_to_stop_care, false)
      and v_cycle.assigned_app_user_id = p_app_user_id
    )
  );
  v_returned_evidence := case
    when v_caller_sees_full_evidence then v_dispute.evidence_snapshot
    else public.crm__internal_filter_dispute_evidence(v_dispute.evidence_snapshot, p_app_user_id)
  end;

  v_result := pg_catalog.jsonb_build_object(
    'dispute_id', v_dispute.dispute_id,
    'entry_id', v_dispute.entry_id,
    'care_cycle_id', v_dispute.care_cycle_id,
    'conversion_id', v_dispute.conversion_id,
    'claimant_app_user_id', v_dispute.claimant_app_user_id,
    'current_entry_recruiter_id', v_dispute.current_entry_recruiter_id,
    'current_crm_owner_app_user_id', v_dispute.current_crm_owner_app_user_id,
    'status', v_dispute.status,
    'reason', v_dispute.reason,
    'evidence_snapshot', v_returned_evidence,
    'qlda_response_status', v_dispute.qlda_response_status,
    'version', v_dispute.version,
    'created_at', public.crm__internal_iso_utc(v_dispute.created_at)
  );

  if p_idempotency_key is not null then
    return public.crm__internal_idem_save(v_scope, v_op, p_idempotency_key, v_hash, v_result);
  end if;

  return v_result || pg_catalog.jsonb_build_object('replayed', false);
end;
$function$;

revoke all on function public.crm_create_attribution_dispute_v1(uuid, uuid, uuid, text, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_create_attribution_dispute_v1(uuid, uuid, uuid, text, uuid, text)
  to service_role;

-- 2.4 SEC-04 defense-in-depth: crm_list_attribution_disputes_v1
--     Keep full evidence_snapshot for dispute resolvers/managers and current active
--     cycle owners; filter/mask for non-manager non-current-owner viewers.
create or replace function public.crm_list_attribution_disputes_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_status text default null,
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
  v_can_operate boolean;
  v_can_resolve boolean;
  v_status text := nullif(pg_catalog.upper(pg_catalog.btrim(p_status)), '');
  v_page integer := coalesce(p_page, 1);
  v_page_size integer := coalesce(p_page_size, 20);
  v_offset bigint;
  v_total integer := 0;
  v_items jsonb := '[]'::jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'ACCESS');
  v_can_operate := coalesce((v_access->>'can_operate_leads')::boolean, false);
  v_can_resolve := coalesce((v_access->>'can_resolve_disputes')::boolean, false);

  if not v_can_operate and not v_can_resolve then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  if v_status is not null and v_status not in ('OPEN', 'APPROVED_FOR_CLAIMANT', 'REJECTED', 'CANCELLED', 'ALL') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_status = 'ALL' then
    v_status := null;
  end if;
  if v_page < 1 or v_page_size not between 1 and 100 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  v_offset := (v_page::bigint - 1) * v_page_size::bigint;

  with scoped as (
    select d.*
      from public.crm_attribution_disputes d
     where (v_status is null or d.status = v_status)
       and (
         v_can_resolve
         or d.claimant_app_user_id = p_app_user_id
         or d.current_crm_owner_app_user_id = p_app_user_id
         or exists (
           select 1
             from public.crm_conversions cv
            where cv.conversion_id = d.conversion_id
              and cv.marketing_owner_app_user_id = p_app_user_id
         )
       )
  )
  select
    (select pg_catalog.count(*)::integer from scoped),
    coalesce((
      select pg_catalog.jsonb_agg(sub.item order by sub.ord)
        from (
          select
            row_number() over (
              order by (d.status = 'OPEN') desc,
                       (d.status = 'OPEN' and d.qlda_response_status = 'DECLINED') desc,
                       d.created_at desc,
                       d.dispute_id desc
            ) as ord,
            pg_catalog.jsonb_build_object(
              'dispute_id', d.dispute_id,
              'entry_id', d.entry_id,
              'worker_code', wp.worker_code,
              'employee_code', e.employee_code,
              'worker_name', coalesce(wp.display_name, e.worker_details->>'display_name'),
              'project_id', e.project_id,
              'project_name', prj.display_name,
              'first_work_date', e.first_work_date,
              'care_cycle_id', d.care_cycle_id,
              'conversion_id', d.conversion_id,
              'claimant_app_user_id', d.claimant_app_user_id,
              'claimant_display_name', public.crm__internal_resolve_user_display_name(d.claimant_app_user_id),
              'current_entry_recruiter_id', d.current_entry_recruiter_id,
              'current_entry_recruiter_name', r_ent.display_name,
              'live_entry_recruiter_id', e.recruiter_id,
              'live_entry_recruiter_name', case
                when e.provider_type = 'vendor' then coalesce(v_live.display_name, r_live.display_name, 'Đối tác cung ứng')
                else coalesce(r_live.display_name, 'Nội bộ HRP')
              end,
              'entry_created_by_app_user_id', e.created_by_user_id,
              'entry_created_by_display_name', public.crm__internal_resolve_user_display_name(e.created_by_user_id),
              'current_crm_owner_app_user_id', d.current_crm_owner_app_user_id,
              'current_crm_owner_display_name', public.crm__internal_resolve_user_display_name(d.current_crm_owner_app_user_id),
              'status', d.status,
              'reason', d.reason,
              'evidence_snapshot', case
                when v_can_resolve
                  or (
                    cy.care_cycle_id is not null
                    and cy.queue_state = 'ASSIGNED'
                    and not coalesce(cy.archived_to_stop_care, false)
                    and cy.assigned_app_user_id = p_app_user_id
                  )
                  then d.evidence_snapshot
                else public.crm__internal_filter_dispute_evidence(d.evidence_snapshot, p_app_user_id)
              end,
              'qlda_response_status', d.qlda_response_status,
              'qlda_response_note', d.qlda_response_note,
              'qlda_responded_by_app_user_id', d.qlda_responded_by_app_user_id,
              'qlda_responded_by_display_name', public.crm__internal_resolve_user_display_name(d.qlda_responded_by_app_user_id),
              'qlda_responded_at', public.crm__internal_iso_utc(d.qlda_responded_at),
              'resolution_note', d.resolution_note,
              'resolved_by_app_user_id', d.resolved_by_app_user_id,
              'resolved_by_display_name', public.crm__internal_resolve_user_display_name(d.resolved_by_app_user_id),
              'resolved_at', public.crm__internal_iso_utc(d.resolved_at),
              'version', d.version,
              'created_at', public.crm__internal_iso_utc(d.created_at),
              'updated_at', public.crm__internal_iso_utc(d.updated_at)
            ) as item
          from scoped d
          join public.direct_entries e on e.entry_id = d.entry_id
          join public.direct_entry_projects prj on prj.project_id = e.project_id
          left join public.crm_care_cycles cy on cy.care_cycle_id = d.care_cycle_id
          left join public.worker_profiles wp
            on wp.worker_id = public.crm__internal_resolve_root_worker_id(e.worker_id)
          join public.direct_entry_app_users u_clm
            on u_clm.app_user_id = d.claimant_app_user_id
          left join public.recruiters r_ent
            on r_ent.recruiter_id = d.current_entry_recruiter_id
          left join public.recruiters r_live
            on r_live.recruiter_id = e.recruiter_id
          left join public.vendors v_live
            on v_live.vendor_id = e.vendor_id
          left join public.direct_entry_app_users u_own
            on u_own.app_user_id = d.current_crm_owner_app_user_id
          left join public.direct_entry_app_users u_res
            on u_res.app_user_id = d.resolved_by_app_user_id
          order by (d.status = 'OPEN') desc,
                   (d.status = 'OPEN' and d.qlda_response_status = 'DECLINED') desc,
                   d.created_at desc,
                   d.dispute_id desc
          limit v_page_size
          offset v_offset
        ) sub
    ), '[]'::jsonb)
  into v_total, v_items;

  return pg_catalog.jsonb_build_object(
    'page', v_page,
    'page_size', v_page_size,
    'total', coalesce(v_total, 0),
    'items', v_items
  );
end;
$function$;

revoke all on function public.crm_list_attribution_disputes_v1(uuid, uuid, text, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_list_attribution_disputes_v1(uuid, uuid, text, integer, integer)
  to service_role;

-- 2.5 SEC-10: crm_attach_phone_to_social_contact_v1
--     - Require v_can_manage to set is_shared_phone = true across unrelated contacts.
--     - Block non-managers from reopening do_not_contact or Stop-Care archived contacts.
--     - Enforce crm_agent_dispatch_weights.max_open_assigned when taking/opening a cycle.
create or replace function public.crm_attach_phone_to_social_contact_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_conversation_id uuid,
  p_phone text,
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
  v_access jsonb;
  v_can_manage boolean;
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'ATTACH_PHONE_SOCIAL_CONTACT';
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_phone text := public.crm__internal_normalize_phone(p_phone);
  v_is_shared boolean := coalesce(p_is_shared_phone, false);
  v_hash text;
  v_replayed jsonb;
  v_conv_meta record;
  v_conv public.crm_conversations%rowtype;
  v_conv_cycle public.crm_care_cycles%rowtype;
  v_conv_cycle_found boolean := false;
  v_existing_owner_id uuid := null;
  v_phone_already_shared boolean := false;
  v_owner_contact public.crm_contacts%rowtype;
  v_owner_cycle public.crm_care_cycles%rowtype;
  v_owner_cycle_found boolean := false;
  v_final_contact_id uuid;
  v_final_cycle public.crm_care_cycles%rowtype;
  v_merged boolean := false;
  v_reassigned_protected boolean := false;
  v_prot_expires timestamptz;
  v_channel_kind text;
  v_source_channel text;
  v_target_owner_user_id uuid;
  v_target_owner_person_id uuid;
  v_max_open_assigned integer := null;
  v_open_assigned_count integer := 0;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  if p_conversation_id is null or v_phone is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'conversation_id', p_conversation_id,
      'phone', v_phone,
      'is_shared_phone', v_is_shared
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  -- Pre-read external key so canonical advisory lock order (conv_ext -> phone) matches webhook ingest
  select cv.channel_account_id, cv.external_user_id, ca.channel_kind
    into v_conv_meta
    from public.crm_conversations cv
    join public.crm_channel_accounts ca on ca.channel_account_id = cv.channel_account_id
   where cv.conversation_id = p_conversation_id;

  if not found then
    raise exception 'CONVERSATION_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_channel_kind := v_conv_meta.channel_kind;
  v_source_channel := case when v_channel_kind = 'ZALO_OA' then 'ZALO_OA' else 'FACEBOOK' end;

  perform pg_catalog.pg_advisory_xact_lock(
    public.crm__internal_lock_key('conv_ext:' || v_conv_meta.channel_account_id::text || ':' || v_conv_meta.external_user_id)
  );
  perform pg_catalog.pg_advisory_xact_lock(
    public.crm__internal_lock_key('phone:' || v_phone)
  );

  select cv.*
    into v_conv
    from public.crm_conversations cv
   where cv.conversation_id = p_conversation_id
   for update;

  select c.* into v_conv_cycle
    from public.crm_care_cycles c
   where c.contact_id = v_conv.contact_id
     and (
       c.queue_state in ('ASSIGNED', 'QUEUED')
       or c.care_cycle_id = v_conv.care_cycle_id
     )
   order by (c.queue_state in ('ASSIGNED', 'QUEUED')) desc,
            (c.care_cycle_id = v_conv.care_cycle_id) desc,
            c.created_at desc
   limit 1;
  v_conv_cycle_found := found;

  if not v_can_manage then
    if not v_conv_cycle_found
       or v_conv_cycle.queue_state <> 'ASSIGNED'
       or coalesce(v_conv_cycle.archived_to_stop_care, false)
       or v_conv_cycle.assigned_app_user_id is distinct from p_app_user_id then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
  end if;

  select exists (
    select 1 from public.crm_contact_phones cp
     where cp.phone_normalized = v_phone
       and cp.active = true
       and cp.is_shared_phone = true
  ) into v_phone_already_shared;

  -- Only CRM managers may convert an unshared phone across unrelated contacts into a shared phone
  if v_is_shared and not v_can_manage and not v_phone_already_shared then
    if exists (
      select 1
        from public.crm_contact_phones cp
       where cp.phone_normalized = v_phone
         and cp.active = true
         and cp.contact_id <> v_conv.contact_id
    ) then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
  end if;

  if v_phone_already_shared then
    v_is_shared := true;
  end if;

  if not v_is_shared then
    select cp.contact_id
      into v_existing_owner_id
      from public.crm_contact_phones cp
     where cp.phone_normalized = v_phone
       and cp.active = true
       and cp.is_shared_phone = false
       and cp.contact_id <> v_conv.contact_id
     limit 1;
  end if;

  if v_existing_owner_id is not null and not v_is_shared then
    -- Lock both contacts ascending, then open cycles ascending
    perform 1
      from public.crm_contacts ct
     where ct.contact_id in (v_conv.contact_id, v_existing_owner_id)
     order by ct.contact_id asc
     for update;

    perform 1
      from public.crm_care_cycles c
     where c.contact_id in (v_conv.contact_id, v_existing_owner_id)
       and c.queue_state in ('QUEUED', 'ASSIGNED')
     order by c.care_cycle_id asc
     for update;

    select ct.* into v_owner_contact
      from public.crm_contacts ct
     where ct.contact_id = v_existing_owner_id;

    -- Block non-managers from reopening do_not_contact or Stop-Care archived contacts
    if not v_can_manage and (
      coalesce(v_owner_contact.do_not_contact, false)
      or exists (
        select 1
          from public.crm_care_cycles sc
         where sc.contact_id = v_existing_owner_id
           and coalesce(sc.archived_to_stop_care, false)
      )
    ) then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;

    select c.* into v_conv_cycle
      from public.crm_care_cycles c
     where c.contact_id = v_conv.contact_id
       and c.queue_state in ('QUEUED', 'ASSIGNED');
    v_conv_cycle_found := found;

    select c.* into v_owner_cycle
      from public.crm_care_cycles c
     where c.contact_id = v_existing_owner_id
       and c.queue_state in ('QUEUED', 'ASSIGNED');
    v_owner_cycle_found := found;

    v_merged := true;
    v_final_contact_id := v_existing_owner_id;

    if v_owner_cycle_found then
      if v_conv_cycle_found then
        update public.crm_care_cycles c
           set queue_state = 'CLOSED',
               stage = 'CLOSED_NO_CONVERT',
               priority_reclaim_due_at = null,
               close_reason_code = 'MERGED_INTO_EXISTING_CONTACT',
               close_note = pg_catalog.left('Merged into contact ' || v_existing_owner_id::text, 1000),
               closed_at = v_now,
               next_action_due_at = null,
               version = c.version + 1
         where c.care_cycle_id = v_conv_cycle.care_cycle_id;

        insert into public.crm_care_cycle_tags (care_cycle_id, tag_id, tagged_by_app_user_id, tagged_at)
        select v_owner_cycle.care_cycle_id, cct.tag_id, cct.tagged_by_app_user_id, cct.tagged_at
          from public.crm_care_cycle_tags cct
         where cct.care_cycle_id = v_conv_cycle.care_cycle_id
        on conflict (care_cycle_id, tag_id) do nothing;
      end if;

      if v_owner_cycle.queue_state = 'ASSIGNED' then
        v_target_owner_user_id := coalesce(
          case when v_conv_cycle_found then v_conv_cycle.assigned_app_user_id else null end,
          p_app_user_id
        );
        v_prot_expires := public.crm__internal_cycle_protection_expires_at(v_owner_cycle.care_cycle_id);
        if v_owner_cycle.assigned_app_user_id <> v_target_owner_user_id and v_prot_expires > v_now then
          v_reassigned_protected := true;
          update public.crm_care_cycles c
             set has_new_inbound_touch = true,
                 acquisition_source_channel = public.crm__internal_resolve_cycle_acquisition_channel(
                   c.acquisition_source_channel, c.queue_state, c.care_cycle_id, v_source_channel, v_now, v_prot_expires
                 ),
                 latest_source_channel = v_source_channel,
                 latest_source_at = greatest(coalesce(c.latest_source_at, v_now), v_now),
                 version = c.version + 1
           where c.care_cycle_id = v_owner_cycle.care_cycle_id
           returning * into v_final_cycle;
        elsif v_owner_cycle.assigned_app_user_id <> v_target_owner_user_id and v_prot_expires <= v_now then
          if not v_can_manage then
            select w.max_open_assigned
              into v_max_open_assigned
              from public.crm_agent_dispatch_weights w
             where w.app_user_id = v_target_owner_user_id;
            if v_max_open_assigned is not null then
              select pg_catalog.count(*)::integer
                into v_open_assigned_count
                from public.crm_care_cycles c
               where c.queue_state = 'ASSIGNED'
                 and not coalesce(c.archived_to_stop_care, false)
                 and c.assigned_app_user_id = v_target_owner_user_id
                 and c.care_cycle_id <> v_owner_cycle.care_cycle_id;
              if v_open_assigned_count >= v_max_open_assigned then
                raise exception 'CRM_AGENT_CAPACITY_REACHED' using errcode = 'PT409';
              end if;
            end if;
          end if;

          v_target_owner_person_id := public.crm__internal_resolve_active_person_id(v_target_owner_user_id);
          update public.crm_care_cycles c
             set previous_assigned_app_user_id = c.assigned_app_user_id,
                 assigned_app_user_id = v_target_owner_user_id,
                 assigned_person_id = v_target_owner_person_id,
                 assigned_at = v_now,
                 assignment_origin = 'INBOX_ASSIGN',
                 priority_reclaim_due_at = null,
                 stage = case when c.stage = 'NEW' then 'CONTACTING' else c.stage end,
                 acquisition_source_channel = v_source_channel,
                 latest_source_channel = v_source_channel,
                 latest_source_at = greatest(coalesce(c.latest_source_at, v_now), v_now),
                 version = c.version + 1
           where c.care_cycle_id = v_owner_cycle.care_cycle_id
           returning * into v_final_cycle;
        else
          update public.crm_care_cycles c
             set acquisition_source_channel = public.crm__internal_resolve_cycle_acquisition_channel(
                   c.acquisition_source_channel, c.queue_state, c.care_cycle_id, v_source_channel, v_now, v_prot_expires
                 ),
                 latest_source_channel = v_source_channel,
                 latest_source_at = greatest(coalesce(c.latest_source_at, v_now), v_now),
                 version = c.version + 1
           where c.care_cycle_id = v_owner_cycle.care_cycle_id
           returning * into v_final_cycle;
        end if;
      else
        v_target_owner_user_id := case
          when v_conv_cycle_found and v_conv_cycle.assigned_app_user_id is not null then v_conv_cycle.assigned_app_user_id
          when not v_can_manage then p_app_user_id
          else null
        end;
        if v_target_owner_user_id is not null then
          if not v_can_manage then
            select w.max_open_assigned
              into v_max_open_assigned
              from public.crm_agent_dispatch_weights w
             where w.app_user_id = v_target_owner_user_id;
            if v_max_open_assigned is not null then
              select pg_catalog.count(*)::integer
                into v_open_assigned_count
                from public.crm_care_cycles c
               where c.queue_state = 'ASSIGNED'
                 and not coalesce(c.archived_to_stop_care, false)
                 and c.assigned_app_user_id = v_target_owner_user_id
                 and c.care_cycle_id <> v_owner_cycle.care_cycle_id;
              if v_open_assigned_count >= v_max_open_assigned then
                raise exception 'CRM_AGENT_CAPACITY_REACHED' using errcode = 'PT409';
              end if;
            end if;
          end if;

          v_target_owner_person_id := public.crm__internal_resolve_active_person_id(v_target_owner_user_id);
          update public.crm_care_cycles c
             set queue_state = 'ASSIGNED',
                 stage = case when c.stage = 'NEW' then 'CONTACTING' else c.stage end,
                 assigned_app_user_id = v_target_owner_user_id,
                 assigned_person_id = v_target_owner_person_id,
                 assigned_at = v_now,
                 assignment_origin = 'INBOX_ASSIGN',
                 priority_reclaim_due_at = null,
                 acquisition_source_channel = v_source_channel,
                 latest_source_channel = v_source_channel,
                 latest_source_at = greatest(coalesce(c.latest_source_at, v_now), v_now),
                 version = c.version + 1
           where c.care_cycle_id = v_owner_cycle.care_cycle_id
           returning * into v_final_cycle;
        else
          update public.crm_care_cycles c
             set acquisition_source_channel = v_source_channel,
                 latest_source_channel = v_source_channel,
                 latest_source_at = greatest(coalesce(c.latest_source_at, v_now), v_now),
                 version = c.version + 1
           where c.care_cycle_id = v_owner_cycle.care_cycle_id
           returning * into v_final_cycle;
        end if;
      end if;
    elsif v_conv_cycle_found then
      update public.crm_care_cycles c
         set queue_state = 'CLOSED',
             stage = 'CLOSED_NO_CONVERT',
             priority_reclaim_due_at = null,
             close_reason_code = 'MERGED_INTO_EXISTING_CONTACT',
             close_note = pg_catalog.left('Merged into contact ' || v_existing_owner_id::text, 1000),
             closed_at = v_now,
             next_action_due_at = null,
             version = c.version + 1
       where c.care_cycle_id = v_conv_cycle.care_cycle_id;

      if not v_can_manage and v_conv_cycle.queue_state = 'ASSIGNED' and v_conv_cycle.assigned_app_user_id is not null then
        select w.max_open_assigned
          into v_max_open_assigned
          from public.crm_agent_dispatch_weights w
         where w.app_user_id = v_conv_cycle.assigned_app_user_id;
        if v_max_open_assigned is not null then
          select pg_catalog.count(*)::integer
            into v_open_assigned_count
            from public.crm_care_cycles c
           where c.queue_state = 'ASSIGNED'
             and not coalesce(c.archived_to_stop_care, false)
             and c.assigned_app_user_id = v_conv_cycle.assigned_app_user_id;
          if v_open_assigned_count >= v_max_open_assigned then
            raise exception 'CRM_AGENT_CAPACITY_REACHED' using errcode = 'PT409';
          end if;
        end if;
      end if;

      insert into public.crm_care_cycles (
        contact_id, queue_state, stage,
        assigned_app_user_id, assigned_person_id, assigned_at,
        first_attempt_at, last_attempt_at, last_meaningful_touch_at,
        last_outcome_code, next_action_due_at,
        acquisition_source_channel, latest_source_channel, latest_source_at,
        target_project_id, target_industrial_park_id, target_brief_id,
        has_new_inbound_touch, reapplied_after_dnc, created_at, updated_at
      ) values (
        v_existing_owner_id, v_conv_cycle.queue_state, v_conv_cycle.stage,
        v_conv_cycle.assigned_app_user_id, v_conv_cycle.assigned_person_id, v_conv_cycle.assigned_at,
        v_conv_cycle.first_attempt_at, v_conv_cycle.last_attempt_at, v_conv_cycle.last_meaningful_touch_at,
        v_conv_cycle.last_outcome_code, v_conv_cycle.next_action_due_at,
        coalesce(v_conv_cycle.acquisition_source_channel, v_source_channel), v_source_channel, v_now,
        coalesce(v_conv_cycle.target_project_id, v_owner_contact.desired_project_id),
        coalesce(v_conv_cycle.target_industrial_park_id, v_owner_contact.desired_industrial_park_id),
        v_conv_cycle.target_brief_id,
        v_conv_cycle.has_new_inbound_touch, v_conv_cycle.reapplied_after_dnc or v_owner_contact.do_not_contact,
        v_now, v_now
      ) returning * into v_final_cycle;

      insert into public.crm_care_cycle_tags (care_cycle_id, tag_id, tagged_by_app_user_id, tagged_at)
      select v_final_cycle.care_cycle_id, cct.tag_id, cct.tagged_by_app_user_id, cct.tagged_at
        from public.crm_care_cycle_tags cct
       where cct.care_cycle_id = v_conv_cycle.care_cycle_id
      on conflict (care_cycle_id, tag_id) do nothing;
    else
      insert into public.crm_care_cycles (
        contact_id, queue_state, stage,
        acquisition_source_channel, latest_source_channel, latest_source_at,
        target_project_id, target_industrial_park_id,
        reapplied_after_dnc, created_at, updated_at
      ) values (
        v_existing_owner_id, 'QUEUED', 'NEW',
        v_source_channel, v_source_channel, v_now,
        v_owner_contact.desired_project_id, v_owner_contact.desired_industrial_park_id,
        v_owner_contact.do_not_contact, v_now, v_now
      ) returning * into v_final_cycle;
    end if;

    update public.crm_conversations cv
       set contact_id = v_final_contact_id,
           care_cycle_id = v_final_cycle.care_cycle_id,
           has_phone = true,
           version = cv.version + 1
     where cv.conversation_id = v_conv.conversation_id
     returning * into v_conv;
  else
    -- Attach phone directly to conversation's current contact
    select ct.* into v_owner_contact
      from public.crm_contacts ct
     where ct.contact_id = v_conv.contact_id
     for update;

    if not v_can_manage and (
      coalesce(v_owner_contact.do_not_contact, false)
      or exists (
        select 1
          from public.crm_care_cycles sc
         where sc.contact_id = v_conv.contact_id
           and coalesce(sc.archived_to_stop_care, false)
      )
    ) then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;

    select c.* into v_final_cycle
      from public.crm_care_cycles c
     where c.contact_id = v_conv.contact_id
       and c.queue_state in ('QUEUED', 'ASSIGNED')
     for update;

    if v_is_shared and v_can_manage then
      update public.crm_contact_phones
         set is_shared_phone = true
       where phone_normalized = v_phone
         and active = true
         and is_shared_phone = false;
    end if;

    insert into public.crm_contact_phones (
      contact_id, phone_normalized, is_primary, is_shared_phone, active
    ) values (
      v_conv.contact_id,
      v_phone,
      not exists (
        select 1 from public.crm_contact_phones p
         where p.contact_id = v_conv.contact_id and p.active = true and p.is_primary = true
      ),
      v_is_shared,
      true
    )
    on conflict (contact_id, phone_normalized) do update
      set active = true,
          is_shared_phone = public.crm_contact_phones.is_shared_phone or excluded.is_shared_phone;

    v_final_contact_id := v_conv.contact_id;

    if v_final_cycle.care_cycle_id is null then
      insert into public.crm_care_cycles (
        contact_id, queue_state, stage,
        acquisition_source_channel, latest_source_channel, latest_source_at,
        target_project_id, target_industrial_park_id,
        reapplied_after_dnc, created_at, updated_at
      ) values (
        v_conv.contact_id, 'QUEUED', 'NEW',
        v_source_channel, v_source_channel, v_now,
        v_owner_contact.desired_project_id, v_owner_contact.desired_industrial_park_id,
        v_owner_contact.do_not_contact, v_now, v_now
      ) returning * into v_final_cycle;
    else
      update public.crm_care_cycles c
         set acquisition_source_channel = public.crm__internal_resolve_cycle_acquisition_channel(
               c.acquisition_source_channel, c.queue_state, c.care_cycle_id, v_source_channel, v_now, null
             ),
             latest_source_channel = v_source_channel,
             latest_source_at = greatest(coalesce(c.latest_source_at, v_now), v_now),
             version = c.version + 1
       where c.care_cycle_id = v_final_cycle.care_cycle_id
       returning * into v_final_cycle;
    end if;

    update public.crm_conversations cv
       set care_cycle_id = v_final_cycle.care_cycle_id,
           has_phone = true,
           version = cv.version + 1
     where cv.conversation_id = v_conv.conversation_id
     returning * into v_conv;
  end if;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'conversation_id', v_conv.conversation_id,
      'contact_id', v_final_contact_id,
      'care_cycle_id', v_final_cycle.care_cycle_id,
      'phone_normalized', v_phone,
      'is_shared_phone', v_is_shared,
      'has_phone', true,
      'merged_contact', v_merged,
      'reassigned_to_protected_owner', v_reassigned_protected,
      'assigned_app_user_id', v_final_cycle.assigned_app_user_id,
      'queue_state', v_final_cycle.queue_state,
      'stage', v_final_cycle.stage
    )
  );
end;
$function$;

revoke all on function public.crm_attach_phone_to_social_contact_v1(
  uuid, uuid, uuid, text, boolean, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_attach_phone_to_social_contact_v1(
  uuid, uuid, uuid, text, boolean, text
) to service_role;

-- 2.6 SEC-12: crm_ingest_webhook_event_v1
--     When an unverified free-text phone match hits an existing contact that already
--     has a different external_user_id conversation or an active ASSIGNED cycle, do NOT
--     auto-merge/supersede/hijack the contact or transfer/requeue the cycle — keep the
--     conversation isolated and mark needs_human_attention = true.
create or replace function public.crm_ingest_webhook_event_v1(
  p_channel_kind text,
  p_external_account_id text,
  p_external_user_id text,
  p_sender_kind text,
  p_content_type text default 'TEXT',
  p_provider_msg_id text default null,
  p_body_text text default null,
  p_attachment_meta jsonb default '{}'::jsonb,
  p_external_display_name text default null,
  p_external_avatar_url text default null,
  p_explicit_phone text default null,
  p_tracking_ref text default null,
  p_echo_app_id text default null,
  p_event_at timestamptz default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_event_at timestamptz := coalesce(p_event_at, v_now);
  v_channel_kind text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_channel_kind, '')));
  v_ext_account_id text := nullif(pg_catalog.btrim(p_external_account_id), '');
  v_ext_user_id text := nullif(pg_catalog.btrim(p_external_user_id), '');
  v_sender_kind text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_sender_kind, '')));
  v_content_type text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_content_type, 'TEXT')));
  v_provider_msg_id text := nullif(pg_catalog.btrim(p_provider_msg_id), '');
  v_body_text text := nullif(pg_catalog.left(pg_catalog.btrim(p_body_text), 4000), '');
  v_attach jsonb := coalesce(p_attachment_meta, '{}'::jsonb);
  v_raw_display_name text;
  v_display_name text;
  v_avatar_url text := nullif(pg_catalog.left(pg_catalog.btrim(pg_catalog.regexp_replace(coalesce(p_external_avatar_url, ''), '[\x00-\x1F\x7F]+', '', 'g')), 1000), '');
  v_tracking_ref text := nullif(pg_catalog.btrim(p_tracking_ref), '');
  v_source_channel text;
  v_free_interval interval;
  v_account public.crm_channel_accounts%rowtype;
  v_conv public.crm_conversations%rowtype;
  v_existing_msg public.crm_conversation_messages%rowtype;
  v_explicit_phone text := null;
  v_freetext_phone text := null;
  v_extracted_phone text := null;
  v_phone_from_freetext boolean := false;
  v_freetext_phone_isolated boolean := false;
  v_ref_uuid_text text;
  v_ref_uuid uuid;
  v_ref_contact_id uuid := null;
  v_phone_contact_id uuid := null;
  v_phone_is_shared boolean := false;
  v_target_contact_id uuid := null;
  v_old_contact_id uuid := null;
  v_old_cycle public.crm_care_cycles%rowtype;
  v_target_cycle public.crm_care_cycles%rowtype;
  v_final_contact public.crm_contacts%rowtype;
  v_final_cycle public.crm_care_cycles%rowtype;
  v_merged_contact boolean := false;
  v_prot_expires timestamptz;
  v_has_phone boolean := false;
  v_phone_newly_captured boolean := false;
  v_body_folded text := '';
  v_keyword_hit boolean := false;
  v_new_turns integer := 0;
  v_trigger_attention boolean := false;
  v_preview text;
  v_msg_id uuid;
  v_stored_sender_kind text;
  v_stored_sender_name text;
  v_name_norm text;
  v_name_folded text;
  v_eff_mode text;
begin
  if v_channel_kind not in ('ZALO_OA', 'FACEBOOK_PAGE') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_ext_account_id is null or pg_catalog.char_length(v_ext_account_id) > 128 or v_ext_account_id ~ '[\x00-\x1F\x7F]' then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_ext_user_id is null or pg_catalog.char_length(v_ext_user_id) > 160 or v_ext_user_id ~ '[\x00-\x1F\x7F]' then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_sender_kind not in ('INBOUND_CUSTOMER', 'OUTBOUND_BOT', 'OUTBOUND_AGENT', 'SYSTEM_EVENT') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_content_type not in ('TEXT', 'IMAGE', 'FILE', 'STICKER', 'ZNS_INVITE', 'POSTBACK') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_provider_msg_id is not null and (pg_catalog.char_length(v_provider_msg_id) > 200 or v_provider_msg_id ~ '[\x00-\x1F\x7F]') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if pg_catalog.jsonb_typeof(v_attach) <> 'object' then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  select ca.*
    into v_account
    from public.crm_channel_accounts ca
   where ca.channel_kind = v_channel_kind
     and ca.external_account_id = v_ext_account_id;

  if not found then
    raise exception 'CHANNEL_ACCOUNT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if not v_account.active then
    return pg_catalog.jsonb_build_object(
      'deduplicated', false,
      'ignored', true,
      'reason', 'CHANNEL_INACTIVE',
      'channel_account_id', v_account.channel_account_id
    );
  end if;

  v_source_channel := case when v_channel_kind = 'ZALO_OA' then 'ZALO_OA' else 'FACEBOOK' end;
  v_free_interval := case when v_channel_kind = 'ZALO_OA' then interval '48 hours' else interval '24 hours' end;

  v_raw_display_name := nullif(
    pg_catalog.left(
      pg_catalog.btrim(
        pg_catalog.regexp_replace(
          pg_catalog.regexp_replace(coalesce(p_external_display_name, ''), '[\x00-\x1F\x7F]+', ' ', 'g'),
          '\s+',
          ' ',
          'g'
        )
      ),
      160
    ),
    ''
  );
  v_display_name := coalesce(
    v_raw_display_name,
    'Khách ' || case when v_channel_kind = 'ZALO_OA' then 'Zalo ' else 'Facebook ' end || pg_catalog.right(v_ext_user_id, 6)
  );

  v_preview := case
    when v_body_text is not null then
      pg_catalog.left(
        pg_catalog.btrim(
          pg_catalog.regexp_replace(
            pg_catalog.regexp_replace(v_body_text, '[\x00-\x1F\x7F]+', ' ', 'g'),
            '\s+',
            ' ',
            'g'
          )
        ),
        280
      )
    when v_content_type = 'IMAGE' then '[Hình ảnh]'
    when v_content_type = 'FILE' then '[Tệp đính kèm]'
    when v_content_type = 'STICKER' then '[Nhãn dán]'
    when v_content_type = 'ZNS_INVITE' then '[Lời mời ZNS]'
    when v_content_type = 'POSTBACK' then '[Tương tác nút bấm]'
    else '[Tin nhắn]'
  end;

  -- Extract phone & resolve tracking ref BEFORE locking so advisory lock order is deterministic
  if v_sender_kind in ('INBOUND_CUSTOMER', 'SYSTEM_EVENT') then
    v_explicit_phone := public.crm__internal_normalize_phone(p_explicit_phone);
    if v_explicit_phone is null and v_sender_kind = 'INBOUND_CUSTOMER' then
      v_freetext_phone := public.crm__internal_extract_first_vn_phone(v_body_text);
    end if;
    v_extracted_phone := coalesce(v_explicit_phone, v_freetext_phone);
    v_phone_from_freetext := (v_explicit_phone is null and v_freetext_phone is not null);

    if v_tracking_ref is not null then
      if v_tracking_ref ~* '^apply_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        v_ref_uuid_text := pg_catalog.substr(v_tracking_ref, 7);
        v_ref_uuid := v_ref_uuid_text::uuid;
        select ls.contact_id
          into v_ref_contact_id
          from public.crm_lead_sources ls
         where ls.application_id = v_ref_uuid
         order by ls.captured_at desc
         limit 1;
        if v_ref_contact_id is null and v_extracted_phone is null then
          select public.crm__internal_normalize_phone(a.applicant_phone)
            into v_extracted_phone
            from public.recruitment_job_applications a
           where a.application_id = v_ref_uuid;
          if v_extracted_phone is not null then
            v_phone_from_freetext := false;
          end if;
        end if;
      elsif v_tracking_ref ~* '^contact_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        v_ref_uuid_text := pg_catalog.substr(v_tracking_ref, 9);
        v_ref_uuid := v_ref_uuid_text::uuid;
        select ct.contact_id
          into v_ref_contact_id
          from public.crm_contacts ct
         where ct.contact_id = v_ref_uuid;
      elsif v_tracking_ref ~* '^cycle_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        v_ref_uuid_text := pg_catalog.substr(v_tracking_ref, 7);
        v_ref_uuid := v_ref_uuid_text::uuid;
        select c.contact_id
          into v_ref_contact_id
          from public.crm_care_cycles c
         where c.care_cycle_id = v_ref_uuid;
      end if;
    end if;
  end if;

  -- Canonical Lock Order: (1) conv_ext -> (2) phone -> (3) crm_conversations -> (4) crm_contacts -> (5) crm_care_cycles
  perform pg_catalog.pg_advisory_xact_lock(
    public.crm__internal_lock_key('conv_ext:' || v_account.channel_account_id::text || ':' || v_ext_user_id)
  );
  if v_extracted_phone is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      public.crm__internal_lock_key('phone:' || v_extracted_phone)
    );
  end if;

  select cv.*
    into v_conv
    from public.crm_conversations cv
   where cv.channel_account_id = v_account.channel_account_id
     and cv.external_user_id = v_ext_user_id
   for update;

  -- Idempotent dedup & echo reconciliation on (conversation_id, provider_msg_id)
  if v_conv.conversation_id is not null and v_provider_msg_id is not null then
    select m.*
      into v_existing_msg
      from public.crm_conversation_messages m
     where m.conversation_id = v_conv.conversation_id
       and m.provider_msg_id = v_provider_msg_id;

    if found then
      if v_sender_kind in ('OUTBOUND_BOT', 'OUTBOUND_AGENT')
         and v_existing_msg.sender_kind in ('OUTBOUND_AGENT', 'OUTBOUND_ZNS') then
        if v_existing_msg.delivery_status = 'SENT' then
          update public.crm_conversation_messages m
             set delivery_status = 'DELIVERED',
                 error_code = null
           where m.message_id = v_existing_msg.message_id;
        end if;

        return pg_catalog.jsonb_build_object(
          'deduplicated', true,
          'echo_upgraded', (v_existing_msg.delivery_status = 'SENT'),
          'conversation_id', v_conv.conversation_id,
          'contact_id', v_conv.contact_id,
          'care_cycle_id', v_conv.care_cycle_id,
          'message_id', v_existing_msg.message_id,
          'sender_kind', v_existing_msg.sender_kind,
          'has_phone', v_conv.has_phone,
          'phone_captured', false,
          'merged_contact', false
        );
      end if;

      return pg_catalog.jsonb_build_object(
        'deduplicated', true,
        'echo_upgraded', false,
        'conversation_id', v_conv.conversation_id,
        'contact_id', v_conv.contact_id,
        'care_cycle_id', v_conv.care_cycle_id,
        'message_id', v_existing_msg.message_id,
        'sender_kind', v_existing_msg.sender_kind,
        'has_phone', v_conv.has_phone,
        'phone_captured', false,
        'merged_contact', false
      );
    end if;
  end if;

  -- Branch A: NEW Echo not written by BI CRM -> store as OUTBOUND_BOT
  if v_sender_kind in ('OUTBOUND_BOT', 'OUTBOUND_AGENT') then
    v_stored_sender_kind := 'OUTBOUND_BOT';
    v_stored_sender_name := 'Bot Trợ lý OA';

    if v_conv.conversation_id is null then
      v_name_norm := public.worker_identity_normalize_name(v_display_name);
      v_name_folded := public.crm__internal_fold_vietnamese(v_display_name);

      insert into public.crm_contacts (
        full_name, full_name_norm, full_name_folded, created_at, updated_at
      ) values (
        v_display_name, v_name_norm, v_name_folded, v_event_at, v_event_at
      ) returning * into v_final_contact;

      insert into public.crm_conversations (
        channel_account_id, external_user_id, contact_id, care_cycle_id,
        external_display_name, external_avatar_url, has_phone,
        handover_mode, last_outbound_at, last_message_preview, last_message_at,
        created_at, updated_at
      ) values (
        v_account.channel_account_id, v_ext_user_id, v_final_contact.contact_id, null,
        v_display_name, v_avatar_url, false,
        'BOT_ACTIVE', v_event_at, v_preview, v_event_at,
        v_event_at, v_event_at
      ) returning * into v_conv;
    else
      update public.crm_conversations cv
         set last_outbound_at = greatest(coalesce(cv.last_outbound_at, v_event_at), v_event_at),
             last_message_preview = v_preview,
             last_message_at = greatest(cv.last_message_at, v_event_at),
             version = cv.version + 1
       where cv.conversation_id = v_conv.conversation_id
       returning * into v_conv;
    end if;

    insert into public.crm_conversation_messages (
      conversation_id, provider_msg_id, sender_kind, sender_display_name,
      content_type, body_text, attachment_meta, delivery_status, created_at
    ) values (
      v_conv.conversation_id, v_provider_msg_id, v_stored_sender_kind, v_stored_sender_name,
      v_content_type, v_body_text,
      case
        when p_echo_app_id is not null and pg_catalog.btrim(p_echo_app_id) <> ''
          then v_attach || pg_catalog.jsonb_build_object('echo_app_id', pg_catalog.btrim(p_echo_app_id))
        else v_attach
      end,
      'DELIVERED', v_event_at
    ) returning message_id into v_msg_id;

    v_eff_mode := case
      when v_conv.handover_mode = 'HUMAN_TALKING' and v_conv.human_active_until is not null and v_conv.human_active_until > v_now
        then 'HUMAN_TALKING'
      else 'BOT_ACTIVE'
    end;

    return pg_catalog.jsonb_build_object(
      'deduplicated', false,
      'echo_upgraded', false,
      'conversation_id', v_conv.conversation_id,
      'contact_id', v_conv.contact_id,
      'care_cycle_id', v_conv.care_cycle_id,
      'message_id', v_msg_id,
      'sender_kind', v_stored_sender_kind,
      'has_phone', v_conv.has_phone,
      'phone_captured', false,
      'merged_contact', false,
      'needs_human_attention', v_conv.needs_human_attention,
      'handover_mode', v_conv.handover_mode,
      'effective_handover_mode', v_eff_mode
    );
  end if;

  -- Branch B: INBOUND_CUSTOMER or SYSTEM_EVENT
  if v_extracted_phone is not null then
    select cp.contact_id
      into v_phone_contact_id
      from public.crm_contact_phones cp
      left join public.crm_care_cycles c
        on c.contact_id = cp.contact_id
       and c.queue_state in ('QUEUED', 'ASSIGNED')
     where cp.phone_normalized = v_extracted_phone
       and cp.active = true
       and cp.is_shared_phone = false
     order by (c.queue_state = 'ASSIGNED') desc, (c.queue_state = 'QUEUED') desc, cp.created_at asc
     limit 1;

    if v_phone_contact_id is null then
      select exists (
        select 1 from public.crm_contact_phones cp
         where cp.phone_normalized = v_extracted_phone
           and cp.active = true
           and cp.is_shared_phone = true
      ) into v_phone_is_shared;

      if v_phone_is_shared then
        select cp.contact_id
          into v_phone_contact_id
          from public.crm_contact_phones cp
          join public.crm_contacts ct on ct.contact_id = cp.contact_id
          left join public.crm_care_cycles c
            on c.contact_id = cp.contact_id
           and c.queue_state in ('QUEUED', 'ASSIGNED')
         where cp.phone_normalized = v_extracted_phone
           and cp.active = true
           and ct.full_name_folded = public.crm__internal_fold_vietnamese(coalesce(v_conv.external_display_name, v_display_name))
         order by (c.queue_state = 'ASSIGNED') desc, (c.queue_state = 'QUEUED') desc, ct.created_at asc
         limit 1;
      end if;
    end if;

    -- SEC-12: Unverified free-text phone MUST NOT auto-supersede/hijack a contact
    -- that already has a different external_user_id conversation or an active ASSIGNED cycle.
    if v_phone_from_freetext
       and v_phone_contact_id is not null
       and (v_conv.conversation_id is null or v_conv.contact_id <> v_phone_contact_id) then
      if exists (
        select 1
          from public.crm_conversations cv_other
         where cv_other.contact_id = v_phone_contact_id
           and (
             cv_other.external_user_id is distinct from v_ext_user_id
             or cv_other.channel_account_id is distinct from v_account.channel_account_id
           )
      ) or exists (
        select 1
          from public.crm_care_cycles cy_act
         where cy_act.contact_id = v_phone_contact_id
           and cy_act.queue_state = 'ASSIGNED'
           and not coalesce(cy_act.archived_to_stop_care, false)
      ) then
        v_freetext_phone_isolated := true;
        v_phone_contact_id := null;
      end if;
    end if;
  end if;

  v_target_contact_id := coalesce(v_phone_contact_id, v_ref_contact_id);

  if v_conv.conversation_id is null then
    if v_target_contact_id is not null then
      select ct.*
        into v_final_contact
        from public.crm_contacts ct
       where ct.contact_id = v_target_contact_id
       for update;
      v_merged_contact := true;
    else
      v_name_norm := public.worker_identity_normalize_name(v_display_name);
      v_name_folded := public.crm__internal_fold_vietnamese(v_display_name);
      insert into public.crm_contacts (
        full_name, full_name_norm, full_name_folded, created_at, updated_at
      ) values (
        v_display_name, v_name_norm, v_name_folded, v_event_at, v_event_at
      ) returning * into v_final_contact;
    end if;

    select c.*
      into v_final_cycle
      from public.crm_care_cycles c
     where c.contact_id = v_final_contact.contact_id
       and c.queue_state in ('QUEUED', 'ASSIGNED')
     for update;
  else
    v_old_contact_id := v_conv.contact_id;
    if v_target_contact_id is not null and v_target_contact_id <> v_old_contact_id then
      perform 1
        from public.crm_contacts ct
       where ct.contact_id in (v_old_contact_id, v_target_contact_id)
       order by ct.contact_id asc
       for update;

      perform 1
        from public.crm_care_cycles c
       where c.contact_id in (v_old_contact_id, v_target_contact_id)
         and c.queue_state in ('QUEUED', 'ASSIGNED')
       order by c.care_cycle_id asc
       for update;

      select ct.*
        into v_final_contact
        from public.crm_contacts ct
       where ct.contact_id = v_target_contact_id;

      select c.*
        into v_old_cycle
        from public.crm_care_cycles c
       where c.contact_id = v_old_contact_id
         and c.queue_state in ('QUEUED', 'ASSIGNED');

      select c.*
        into v_target_cycle
        from public.crm_care_cycles c
       where c.contact_id = v_target_contact_id
         and c.queue_state in ('QUEUED', 'ASSIGNED');

      if v_target_cycle.care_cycle_id is not null then
        if v_old_cycle.care_cycle_id is not null then
          update public.crm_care_cycles c
             set queue_state = 'CLOSED',
                 stage = 'CLOSED_NO_CONVERT',
                 priority_reclaim_due_at = null,
                 close_reason_code = 'MERGED_INTO_EXISTING_CONTACT',
                 close_note = pg_catalog.left('Merged into contact ' || v_target_contact_id::text, 1000),
                 closed_at = v_event_at,
                 next_action_due_at = null,
                 version = c.version + 1
           where c.care_cycle_id = v_old_cycle.care_cycle_id;

          insert into public.crm_care_cycle_tags (care_cycle_id, tag_id, tagged_by_app_user_id, tagged_at)
          select v_target_cycle.care_cycle_id, cct.tag_id, cct.tagged_by_app_user_id, cct.tagged_at
            from public.crm_care_cycle_tags cct
           where cct.care_cycle_id = v_old_cycle.care_cycle_id
          on conflict (care_cycle_id, tag_id) do nothing;
        end if;

        if v_target_cycle.queue_state = 'ASSIGNED' then
          v_prot_expires := public.crm__internal_cycle_protection_expires_at(v_target_cycle.care_cycle_id);
          if v_old_cycle.care_cycle_id is not null
             and v_old_cycle.queue_state = 'ASSIGNED'
             and v_old_cycle.assigned_app_user_id is not null
             and v_target_cycle.assigned_app_user_id is distinct from v_old_cycle.assigned_app_user_id
             and v_prot_expires <= v_now then
            update public.crm_care_cycles c
               set previous_assigned_app_user_id = c.assigned_app_user_id,
                   assigned_app_user_id = v_old_cycle.assigned_app_user_id,
                   assigned_person_id = v_old_cycle.assigned_person_id,
                   assigned_at = v_event_at,
                   assignment_origin = 'INBOX_ASSIGN',
                   priority_reclaim_due_at = null,
                   stage = case when c.stage = 'NEW' then 'CONTACTING' else c.stage end,
                   acquisition_source_channel = v_source_channel,
                   version = c.version + 1
             where c.care_cycle_id = v_target_cycle.care_cycle_id
             returning * into v_target_cycle;
          elsif (v_old_cycle.care_cycle_id is null or v_old_cycle.queue_state <> 'ASSIGNED')
                and v_prot_expires <= v_now then
            update public.crm_care_cycles c
               set queue_state = 'QUEUED',
                   stage = 'NEW',
                   previous_assigned_app_user_id = c.assigned_app_user_id,
                   assigned_app_user_id = null,
                   assigned_person_id = null,
                   assigned_at = null,
                   assignment_origin = null,
                   priority_reclaim_due_at = null,
                   acquisition_source_channel = v_source_channel,
                   version = c.version + 1
             where c.care_cycle_id = v_target_cycle.care_cycle_id
             returning * into v_target_cycle;
          end if;
        elsif v_target_cycle.queue_state = 'QUEUED'
              and v_old_cycle.care_cycle_id is not null
              and v_old_cycle.queue_state = 'ASSIGNED'
              and v_old_cycle.assigned_app_user_id is not null then
          update public.crm_care_cycles c
             set queue_state = 'ASSIGNED',
                 stage = case when c.stage = 'NEW' then 'CONTACTING' else c.stage end,
                 assigned_app_user_id = v_old_cycle.assigned_app_user_id,
                 assigned_person_id = v_old_cycle.assigned_person_id,
                 assigned_at = v_event_at,
                 assignment_origin = 'INBOX_ASSIGN',
                 priority_reclaim_due_at = null,
                 acquisition_source_channel = v_source_channel,
                 version = c.version + 1
           where c.care_cycle_id = v_target_cycle.care_cycle_id
           returning * into v_target_cycle;
        end if;

        v_final_cycle := v_target_cycle;
      elsif v_old_cycle.care_cycle_id is not null then
        update public.crm_care_cycles c
           set queue_state = 'CLOSED',
               stage = 'CLOSED_NO_CONVERT',
               priority_reclaim_due_at = null,
               close_reason_code = 'MERGED_INTO_EXISTING_CONTACT',
               close_note = pg_catalog.left('Merged into contact ' || v_target_contact_id::text, 1000),
               closed_at = v_event_at,
               next_action_due_at = null,
               version = c.version + 1
         where c.care_cycle_id = v_old_cycle.care_cycle_id;

        insert into public.crm_care_cycles (
          contact_id, queue_state, stage,
          assigned_app_user_id, assigned_person_id, assigned_at,
          first_attempt_at, last_attempt_at, last_meaningful_touch_at,
          last_outcome_code, next_action_due_at,
          acquisition_source_channel, latest_source_channel, latest_source_at,
          target_project_id, target_industrial_park_id, target_brief_id,
          has_new_inbound_touch, reapplied_after_dnc, created_at, updated_at
        ) values (
          v_target_contact_id, v_old_cycle.queue_state, v_old_cycle.stage,
          v_old_cycle.assigned_app_user_id, v_old_cycle.assigned_person_id, v_old_cycle.assigned_at,
          v_old_cycle.first_attempt_at, v_old_cycle.last_attempt_at, v_old_cycle.last_meaningful_touch_at,
          v_old_cycle.last_outcome_code, v_old_cycle.next_action_due_at,
          coalesce(v_old_cycle.acquisition_source_channel, v_source_channel), v_source_channel, greatest(coalesce(v_old_cycle.latest_source_at, v_event_at), v_event_at),
          coalesce(v_old_cycle.target_project_id, v_final_contact.desired_project_id),
          coalesce(v_old_cycle.target_industrial_park_id, v_final_contact.desired_industrial_park_id),
          v_old_cycle.target_brief_id,
          true, v_old_cycle.reapplied_after_dnc or v_final_contact.do_not_contact,
          v_event_at, v_event_at
        ) returning * into v_final_cycle;

        insert into public.crm_care_cycle_tags (care_cycle_id, tag_id, tagged_by_app_user_id, tagged_at)
        select v_final_cycle.care_cycle_id, cct.tag_id, cct.tagged_by_app_user_id, cct.tagged_at
          from public.crm_care_cycle_tags cct
         where cct.care_cycle_id = v_old_cycle.care_cycle_id
        on conflict (care_cycle_id, tag_id) do nothing;
      end if;

      v_merged_contact := true;
    else
      select ct.*
        into v_final_contact
        from public.crm_contacts ct
       where ct.contact_id = v_old_contact_id
       for update;

      select c.*
        into v_final_cycle
        from public.crm_care_cycles c
       where c.contact_id = v_final_contact.contact_id
         and c.queue_state in ('QUEUED', 'ASSIGNED')
       for update;
    end if;
  end if;

  -- Attach extracted phone to final contact only when NOT isolated for human review
  if v_extracted_phone is not null and not v_freetext_phone_isolated then
    insert into public.crm_contact_phones (
      contact_id, phone_normalized, is_primary, is_shared_phone, active
    ) values (
      v_final_contact.contact_id,
      v_extracted_phone,
      not exists (
        select 1 from public.crm_contact_phones p
         where p.contact_id = v_final_contact.contact_id and p.active = true and p.is_primary = true
      ),
      v_phone_is_shared,
      true
    )
    on conflict (contact_id, phone_normalized) do update
      set active = true,
          is_shared_phone = public.crm_contact_phones.is_shared_phone or excluded.is_shared_phone;
  end if;

  select exists (
    select 1 from public.crm_contact_phones cp
     where cp.contact_id = v_final_contact.contact_id
       and cp.active = true
  ) into v_has_phone;

  v_phone_newly_captured := v_has_phone and not coalesce(v_conv.has_phone, false);

  if v_final_cycle.care_cycle_id is not null then
    if v_sender_kind = 'INBOUND_CUSTOMER' then
      update public.crm_care_cycles c
         set has_new_inbound_touch = true,
             last_meaningful_touch_at = case
               when c.queue_state = 'ASSIGNED'
                 then greatest(coalesce(c.last_meaningful_touch_at, v_event_at), v_event_at)
               else c.last_meaningful_touch_at
             end,
             acquisition_source_channel = public.crm__internal_resolve_cycle_acquisition_channel(
               c.acquisition_source_channel, c.queue_state, c.care_cycle_id, v_source_channel, v_now, null
             ),
             latest_source_channel = v_source_channel,
             latest_source_at = greatest(coalesce(c.latest_source_at, v_event_at), v_event_at),
             reapplied_after_dnc = c.reapplied_after_dnc or v_final_contact.do_not_contact,
             version = c.version + 1
       where c.care_cycle_id = v_final_cycle.care_cycle_id
       returning * into v_final_cycle;
    end if;
  elsif v_has_phone and v_sender_kind = 'INBOUND_CUSTOMER' then
    insert into public.crm_care_cycles (
      contact_id, queue_state, stage,
      acquisition_source_channel, latest_source_channel, latest_source_at,
      target_project_id, target_industrial_park_id,
      has_new_inbound_touch, reapplied_after_dnc,
      created_at, updated_at
    ) values (
      v_final_contact.contact_id, 'QUEUED', 'NEW',
      v_source_channel, v_source_channel, v_event_at,
      v_final_contact.desired_project_id, v_final_contact.desired_industrial_park_id,
      true, v_final_contact.do_not_contact,
      v_event_at, v_event_at
    ) returning * into v_final_cycle;
  end if;

  if v_sender_kind = 'INBOUND_CUSTOMER' then
    v_new_turns := coalesce(v_conv.inbound_turn_count, 0) + 1;
    v_body_folded := coalesce(public.crm__internal_fold_vietnamese(v_body_text), '');
    v_keyword_hit := (
      v_body_folded like '%nhan vien%'
      or v_body_folded like '%tu van%'
      or v_body_folded like '%nguoi that%'
      or v_body_folded like '%goi cho%'
    );
    v_trigger_attention := (
      (not v_has_phone and v_new_turns >= 2)
      or v_keyword_hit
      or v_phone_newly_captured
      or v_freetext_phone_isolated
    );
  else
    v_new_turns := coalesce(v_conv.inbound_turn_count, 0);
    v_trigger_attention := v_freetext_phone_isolated;
  end if;

  if v_conv.conversation_id is null then
    insert into public.crm_conversations (
      channel_account_id, external_user_id, contact_id, care_cycle_id,
      external_display_name, external_avatar_url,
      has_phone, inbound_turn_count, needs_human_attention,
      handover_mode,
      window_free_until, window_api_until,
      unread_count,
      last_customer_message_at, waiting_agent_reply_since,
      last_message_preview, last_message_at,
      created_at, updated_at
    ) values (
      v_account.channel_account_id, v_ext_user_id, v_final_contact.contact_id, v_final_cycle.care_cycle_id,
      v_display_name, v_avatar_url,
      v_has_phone, v_new_turns, v_trigger_attention,
      'BOT_ACTIVE',
      case when v_sender_kind = 'INBOUND_CUSTOMER' then v_event_at + v_free_interval else null end,
      case when v_sender_kind = 'INBOUND_CUSTOMER' then v_event_at + interval '7 days' else null end,
      case when v_sender_kind = 'INBOUND_CUSTOMER' then 1 else 0 end,
      case when v_sender_kind = 'INBOUND_CUSTOMER' then v_event_at else null end,
      case when v_sender_kind = 'INBOUND_CUSTOMER' then v_event_at else null end,
      v_preview, v_event_at,
      v_event_at, v_event_at
    ) returning * into v_conv;
  else
    update public.crm_conversations cv
       set contact_id = v_final_contact.contact_id,
           care_cycle_id = coalesce(v_final_cycle.care_cycle_id, cv.care_cycle_id),
           external_display_name = coalesce(v_raw_display_name, cv.external_display_name),
           external_avatar_url = coalesce(v_avatar_url, cv.external_avatar_url),
           has_phone = v_has_phone,
           inbound_turn_count = v_new_turns,
           needs_human_attention = cv.needs_human_attention or v_trigger_attention,
           window_free_until = case
             when v_sender_kind = 'INBOUND_CUSTOMER'
               then greatest(coalesce(cv.window_free_until, v_event_at + v_free_interval), v_event_at + v_free_interval)
             else cv.window_free_until
           end,
           window_api_until = case
             when v_sender_kind = 'INBOUND_CUSTOMER'
               then greatest(coalesce(cv.window_api_until, v_event_at + interval '7 days'), v_event_at + interval '7 days')
             else cv.window_api_until
           end,
           unread_count = case
             when v_sender_kind = 'INBOUND_CUSTOMER' then cv.unread_count + 1
             else cv.unread_count
           end,
           last_customer_message_at = case
             when v_sender_kind = 'INBOUND_CUSTOMER'
               then greatest(coalesce(cv.last_customer_message_at, v_event_at), v_event_at)
             else cv.last_customer_message_at
           end,
           waiting_agent_reply_since = case
             when v_sender_kind = 'INBOUND_CUSTOMER'
               then coalesce(cv.waiting_agent_reply_since, v_event_at)
             else cv.waiting_agent_reply_since
           end,
           last_message_preview = v_preview,
           last_message_at = greatest(cv.last_message_at, v_event_at),
           version = cv.version + 1
     where cv.conversation_id = v_conv.conversation_id
     returning * into v_conv;
  end if;

  if v_final_cycle.care_cycle_id is not null and v_sender_kind = 'INBOUND_CUSTOMER' then
    insert into public.crm_lead_sources (
      contact_id, care_cycle_id, source_channel, idempotency_source_key,
      external_ref, raw_context, captured_at
    ) values (
      v_final_contact.contact_id,
      v_final_cycle.care_cycle_id,
      v_source_channel,
      'inbox:' || v_channel_kind || ':' || v_conv.conversation_id::text || ':' || v_final_cycle.care_cycle_id::text,
      pg_catalog.left(v_ext_user_id, 160),
      pg_catalog.jsonb_strip_nulls(
        pg_catalog.jsonb_build_object(
          'channel_account_id', v_account.channel_account_id,
          'conversation_id', v_conv.conversation_id,
          'tracking_ref', v_tracking_ref
        )
      ),
      v_event_at
    ) on conflict (idempotency_source_key) do nothing;
  end if;

  insert into public.crm_conversation_messages (
    conversation_id, provider_msg_id, sender_kind, sender_display_name,
    content_type, body_text, attachment_meta, extracted_phone_normalized,
    delivery_status, created_at
  ) values (
    v_conv.conversation_id,
    v_provider_msg_id,
    v_sender_kind,
    case when v_sender_kind = 'INBOUND_CUSTOMER' then v_conv.external_display_name else 'Hệ thống' end,
    v_content_type,
    v_body_text,
    case
      when v_tracking_ref is not null then v_attach || pg_catalog.jsonb_build_object('tracking_ref', v_tracking_ref)
      else v_attach
    end,
    v_extracted_phone,
    'DELIVERED',
    v_event_at
  ) returning message_id into v_msg_id;

  v_eff_mode := case
    when v_conv.handover_mode = 'HUMAN_TALKING' and v_conv.human_active_until is not null and v_conv.human_active_until > v_now
      then 'HUMAN_TALKING'
    else 'BOT_ACTIVE'
  end;

  return pg_catalog.jsonb_build_object(
    'deduplicated', false,
    'echo_upgraded', false,
    'conversation_id', v_conv.conversation_id,
    'contact_id', v_conv.contact_id,
    'care_cycle_id', v_conv.care_cycle_id,
    'message_id', v_msg_id,
    'sender_kind', v_sender_kind,
    'has_phone', v_conv.has_phone,
    'phone_captured', v_phone_newly_captured,
    'extracted_phone_normalized', v_extracted_phone,
    'merged_contact', v_merged_contact,
    'needs_human_attention', v_conv.needs_human_attention,
    'handover_mode', v_conv.handover_mode,
    'effective_handover_mode', v_eff_mode
  );
end;
$function$;

revoke all on function public.crm_ingest_webhook_event_v1(
  text, text, text, text, text, text, text, jsonb, text, text, text, text, text, timestamptz
) from public, anon, authenticated, service_role;
grant execute on function public.crm_ingest_webhook_event_v1(
  text, text, text, text, text, text, text, jsonb, text, text, text, text, text, timestamptz
) to service_role;

-- =============================================================================
-- SECTION 3: Project Hub 360 & Media Albums Hardening (SEC-05, 14, 15, 16, 28)
-- =============================================================================

-- 3.1 SEC-16: project_hub__internal_resolve_permissions
--     Join direct_entry_projects p requiring ((p.active = true and s.is_current = true)
--     or p.lifecycle_status = 'PREPARING') for TL project scope.
create or replace function public.project_hub__internal_resolve_permissions(
  p_auth_subject uuid,
  p_app_user_id uuid,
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
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_is_entry_admin boolean := false;
  v_can_edit_master boolean := false;
  v_is_effective_pm boolean := false;
  v_can_edit_gps boolean := false;
  v_op_authority text := null;
  v_tl_team_id uuid := null;
  v_can_manage_pms boolean := false;
  v_can_manage_team_scopes boolean := false;
  v_vfin_auth jsonb := '{}'::jsonb;
  v_can_manage_accountants boolean := false;
  v_has_crm_bod_viewer boolean := false;
  v_tl_has_project_scope boolean := false;
  v_can_view_workforce_stats boolean := false;
  v_can_view_finance_summary boolean := false;
  v_has_active_park boolean := false;
  v_has_active_labor_type boolean := false;
  v_can_create_recruitment_brief boolean := false;
begin
  v_is_entry_admin := public.direct_entry_authz__internal_has_paired_capability(
    p_app_user_id, 'entry_admin', 'ALL', null
  );
  v_can_edit_master := v_is_entry_admin
    or public.direct_entry_authz__internal_has_paired_capability(
      p_app_user_id, 'catalog_master_manage', 'ALL', null
    );

  if v_project_id is not null then
    v_is_effective_pm := public.salary_advance__internal_is_effective_project_manager(
      p_app_user_id, v_project_id, v_today_vn
    );
  end if;
  v_can_edit_gps := v_can_edit_master or v_is_effective_pm;

  begin
    select a.authority, a.team_id
      into v_op_authority, v_tl_team_id
      from public.direct_entry_assert_project_operation_authority(
        p_auth_subject, p_app_user_id
      ) a;
  exception
    when sqlstate '42501' then
      v_op_authority := null;
      v_tl_team_id := null;
  end;

  if v_op_authority is not null and v_op_authority <> 'team_manager_assign' then
    v_can_manage_pms := true;
  elsif v_op_authority = 'team_manager_assign' and v_project_id is not null and v_tl_team_id is not null then
    v_can_manage_pms := public.direct_entry_project_team_scope_effective(v_project_id, v_tl_team_id);
  else
    v_can_manage_pms := false;
  end if;

  v_can_manage_team_scopes := v_is_entry_admin;

  v_vfin_auth := public.vendor_finance__internal_resolve_authority(p_auth_subject, p_app_user_id);
  v_can_manage_accountants := coalesce((v_vfin_auth->>'can_manage_project_assignments')::boolean, false);

  if v_tl_team_id is null then
    begin
      v_tl_team_id := public.direct_entry_assert_team_leader_current_team(
        p_auth_subject, p_app_user_id, null
      );
    exception
      when sqlstate '42501' then
        v_tl_team_id := null;
    end;
  end if;

  if v_project_id is not null and v_tl_team_id is not null then
    select exists (
             select 1
               from public.direct_entry_project_team_scopes s
               join public.direct_entry_projects p
                 on p.project_id = s.project_id
               join public.teams t
                 on t.team_id = s.team_id
                and t.active = true
              where s.project_id = v_project_id
                and s.team_id = v_tl_team_id
                and s.valid_to is null
                and s.revoked_at is null
                and s.valid_from <= v_today_vn
                and (
                  (p.active = true and s.is_current = true)
                  or p.lifecycle_status = 'PREPARING'
                )
           )
      into v_tl_has_project_scope;
  end if;

  select exists (
           select 1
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
              and mr.role_code = 'CRM_BOD_VIEWER'
              and mr.ended_at is null
              and mr.started_at <= v_now
            where m.app_user_id = p_app_user_id
              and m.ended_at is null
              and m.started_at <= v_now
         )
    into v_has_crm_bod_viewer;

  v_can_view_workforce_stats := v_can_edit_master
    or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'report_view', 'ALL', null)
    or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_privileged_edit', 'ALL', null)
    or v_has_crm_bod_viewer
    or (v_project_id is not null and (v_is_effective_pm or v_tl_has_project_scope));

  v_can_view_finance_summary := (
    coalesce(v_vfin_auth->>'visibility_scope', 'NONE') = 'ALL'
    or (
      v_project_id is not null
      and coalesce(v_vfin_auth->>'visibility_scope', 'NONE') = 'PROJECT_SCOPED'
      and exists (
        select 1
          from public.vendor_finance_project_accountants pa
         where pa.project_id = v_project_id
           and pa.accountant_user_id = p_app_user_id
           and pa.valid_from <= v_today_vn
           and (pa.valid_to is null or pa.valid_to > v_today_vn)
           and (pa.valid_to is null or pa.valid_to > pa.valid_from)
      )
    )
  );

  select exists (
           select 1
             from public.industrial_parks ip
             join public.administrative_provinces prov
               on prov.province_id = ip.province_id
            where ip.active = true
              and prov.active = true
         )
    into v_has_active_park;

  select exists (
           select 1
             from public.direct_entry_labor_types lt
            where lt.active = true
         )
    into v_has_active_labor_type;

  if v_has_active_park and v_has_active_labor_type then
    if v_project_id is not null then
      select exists (
               select 1
                 from public.direct_entry_projects p
                where p.project_id = v_project_id
                  and p.active = true
                  and public.direct_entry_actor_is_assigned_project_manager(p_app_user_id, p.project_id)
             )
        into v_can_create_recruitment_brief;
    else
      select exists (
               select 1
                 from public.direct_entry_projects p
                where p.active = true
                  and public.direct_entry_actor_is_assigned_project_manager(p_app_user_id, p.project_id)
             )
        into v_can_create_recruitment_brief;
    end if;
  end if;

  return pg_catalog.jsonb_build_object(
    'can_create_project', v_can_edit_master,
    'can_edit_master', v_can_edit_master,
    'can_edit_gps', v_can_edit_gps,
    'can_manage_pms', v_can_manage_pms,
    'can_manage_team_scopes', v_can_manage_team_scopes,
    'can_manage_accountants', v_can_manage_accountants,
    'can_view_workforce_stats', v_can_view_workforce_stats,
    'can_view_finance_summary', v_can_view_finance_summary,
    'can_create_recruitment_brief', v_can_create_recruitment_brief,
    'can_manage_media', (v_can_edit_master or v_is_effective_pm or v_tl_has_project_scope)
  );
end;
$function$;

revoke all on function public.project_hub__internal_resolve_permissions(uuid, uuid, text)
  from public, anon, authenticated, service_role;

-- 3.2 SEC-15: NEW preflight RPC public.project_hub_assert_manage_media_v1
create or replace function public.project_hub_assert_manage_media_v1(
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
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
begin
  perform public.project_hub__internal_assert_manage_media(p_auth_subject, p_app_user_id, v_project_id);
  return pg_catalog.jsonb_build_object(
    'project_id', v_project_id,
    'can_manage_media', true
  );
end;
$function$;

revoke all on function public.project_hub_assert_manage_media_v1(uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.project_hub_assert_manage_media_v1(uuid, uuid, text)
  to service_role;

-- 3.3 SEC-16: project_hub_create_media_album_v1 default p_is_public = false
create or replace function public.project_hub_create_media_album_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_project_id text,
  p_title text,
  p_description text default null,
  p_is_public boolean default false,
  p_sort_order integer default 0
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_title text := nullif(pg_catalog.btrim(coalesce(p_title, '')), '');
  v_description text := nullif(pg_catalog.btrim(coalesce(p_description, '')), '');
  v_is_public boolean := coalesce(p_is_public, false);
  v_sort_order integer := coalesce(p_sort_order, 0);
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_album public.project_media_albums%rowtype;
begin
  perform public.project_hub__internal_assert_manage_media(p_auth_subject, p_app_user_id, v_project_id);

  if v_title is null
     or pg_catalog.char_length(v_title) not between 1 and 120
     or v_title ~ '[\x00-\x1F\x7F]' then
    raise exception 'PROJECT_MEDIA_ALBUM_TITLE_INVALID' using errcode = '22023';
  end if;

  if v_description is not null and (
    pg_catalog.char_length(v_description) not between 1 and 500
    or v_description ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
  ) then
    raise exception 'PROJECT_MEDIA_ALBUM_DESCRIPTION_INVALID' using errcode = '22023';
  end if;

  if v_sort_order < 0 or v_sort_order > 10000 then
    raise exception 'PROJECT_MEDIA_SORT_ORDER_INVALID' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'project-media-album:' || v_project_id || ':' || pg_catalog.lower(
        pg_catalog.translate(
          normalize(v_title, NFC),
          'ÀÁẠẢÃÂẦẤẬẨẪĂẰẮẶẲẴÈÉẸẺẼÊỀẾỆỂỄÌÍỊỈĨÒÓỌỎÕÔỒỐỘỔỖƠỜỚỢỞỠÙÚỤỦŨƯỪỨỰỬỮỲÝỴỶỸĐ',
          'àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ'
        )
      ),
      0
    )
  );

  if exists (
    select 1
      from public.project_media_albums a
     where a.project_id = v_project_id
       and a.archived_at is null
       and pg_catalog.lower(
             pg_catalog.translate(
               normalize(pg_catalog.btrim(a.title), NFC),
               'ÀÁẠẢÃÂẦẤẬẨẪĂẰẮẶẲẴÈÉẸẺẼÊỀẾỆỂỄÌÍỊỈĨÒÓỌỎÕÔỒỐỘỔỖƠỜỚỢỞỠÙÚỤỦŨƯỪỨỰỬỮỲÝỴỶỸĐ',
               'àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ'
             )
           ) = pg_catalog.lower(
             pg_catalog.translate(
               normalize(v_title, NFC),
               'ÀÁẠẢÃÂẦẤẬẨẪĂẰẮẶẲẴÈÉẸẺẼÊỀẾỆỂỄÌÍỊỈĨÒÓỌỎÕÔỒỐỘỔỖƠỜỚỢỞỠÙÚỤỦŨƯỪỨỰỬỮỲÝỴỶỸĐ',
               'àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ'
             )
           )
  ) then
    raise exception 'PROJECT_MEDIA_ALBUM_TITLE_EXISTS' using errcode = 'PT409';
  end if;

  insert into public.project_media_albums (
    project_id,
    title,
    description,
    is_public,
    sort_order,
    version,
    created_by_user_id,
    updated_by_user_id,
    created_at,
    updated_at
  )
  values (
    v_project_id,
    v_title,
    v_description,
    v_is_public,
    v_sort_order,
    1,
    p_app_user_id,
    p_app_user_id,
    v_now,
    v_now
  )
  returning * into v_album;

  return pg_catalog.jsonb_build_object(
    'album_id', v_album.album_id,
    'project_id', v_album.project_id,
    'title', v_album.title,
    'description', v_album.description,
    'is_public', v_album.is_public,
    'sort_order', v_album.sort_order,
    'version', v_album.version,
    'photo_count', 0,
    'cover_photo_id', null,
    'created_at', public.project_hub__internal_iso_utc(v_album.created_at),
    'updated_at', public.project_hub__internal_iso_utc(v_album.updated_at)
  );
end;
$function$;

revoke all on function public.project_hub_create_media_album_v1(uuid, uuid, text, text, text, boolean, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.project_hub_create_media_album_v1(uuid, uuid, text, text, text, boolean, integer)
  to service_role;

-- 3.4 SEC-05 & SEC-16: project_hub_register_media_photo_v1
--     - When p_album_id is null and active album with same case-insensitive title exists,
--       FAIL CLOSED with PT409 PROJECT_MEDIA_ALBUM_TITLE_EXISTS (never silently publish
--       private upload into existing public album).
--     - Default p_new_album_is_public to false (coalesce(p_new_album_is_public, false)).
create or replace function public.project_hub_register_media_photo_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_project_id text,
  p_photo_id uuid,
  p_album_id uuid,
  p_new_album_title text,
  p_new_album_is_public boolean,
  p_storage_key text,
  p_mime_type text,
  p_byte_size integer,
  p_width integer,
  p_height integer,
  p_sha256 text,
  p_caption text default null,
  p_is_cover boolean default false
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_new_title text := nullif(pg_catalog.btrim(coalesce(p_new_album_title, '')), '');
  v_storage_key text := nullif(pg_catalog.btrim(coalesce(p_storage_key, '')), '');
  v_mime_type text := nullif(pg_catalog.btrim(coalesce(p_mime_type, '')), '');
  v_sha256 text := pg_catalog.lower(nullif(pg_catalog.btrim(coalesce(p_sha256, '')), ''));
  v_caption text := nullif(pg_catalog.btrim(coalesce(p_caption, '')), '');
  v_is_cover boolean := coalesce(p_is_cover, false);
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_album public.project_media_albums%rowtype;
  v_photo public.project_media_photos%rowtype;
  v_next_sort integer := 0;
  v_album_photo_count integer := 0;
  v_album_cover_photo_id uuid := null;
  v_uploader_name text;
begin
  perform public.project_hub__internal_assert_manage_media(p_auth_subject, p_app_user_id, v_project_id);

  if p_photo_id is null then
    raise exception 'PROJECT_MEDIA_FILE_INVALID' using errcode = '22023';
  end if;
  if v_storage_key is null
     or v_storage_key !~ '^(preview|production)/project-media/[a-zA-Z0-9._:-]+/[0-9a-f-]{36}\.(webp|jpg|png)$' then
    raise exception 'PROJECT_MEDIA_FILE_INVALID' using errcode = '22023';
  end if;
  if v_mime_type is null or v_mime_type not in ('image/webp', 'image/jpeg', 'image/png') then
    raise exception 'PROJECT_MEDIA_FILE_INVALID' using errcode = '22023';
  end if;
  if p_byte_size is null or p_byte_size not between 1 and 10485760 then
    raise exception 'PROJECT_MEDIA_FILE_INVALID' using errcode = '22023';
  end if;
  if p_width is null or p_width not between 16 and 8192 then
    raise exception 'PROJECT_MEDIA_FILE_INVALID' using errcode = '22023';
  end if;
  if p_height is null or p_height not between 16 and 8192 then
    raise exception 'PROJECT_MEDIA_FILE_INVALID' using errcode = '22023';
  end if;
  if v_sha256 is null or v_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'PROJECT_MEDIA_FILE_INVALID' using errcode = '22023';
  end if;
  if v_caption is not null and (
    pg_catalog.char_length(v_caption) not between 1 and 300
    or v_caption ~ '[\x00-\x1F\x7F]'
  ) then
    raise exception 'PROJECT_MEDIA_CAPTION_INVALID' using errcode = '22023';
  end if;

  if p_album_id is not null then
    select a.*
      into v_album
      from public.project_media_albums a
     where a.album_id = p_album_id
       and a.project_id = v_project_id
       and a.archived_at is null
     for update;
    if not found then
      raise exception 'PROJECT_MEDIA_ALBUM_NOT_FOUND' using errcode = 'P0002';
    end if;
  else
    if v_new_title is null
       or pg_catalog.char_length(v_new_title) not between 1 and 120
       or v_new_title ~ '[\x00-\x1F\x7F]' then
      raise exception 'PROJECT_MEDIA_ALBUM_TITLE_INVALID' using errcode = '22023';
    end if;

    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(
        'project-media-album:' || v_project_id || ':' || pg_catalog.lower(
          pg_catalog.translate(
            normalize(v_new_title, NFC),
            'ÀÁẠẢÃÂẦẤẬẨẪĂẰẮẶẲẴÈÉẸẺẼÊỀẾỆỂỄÌÍỊỈĨÒÓỌỎÕÔỒỐỘỔỖƠỜỚỢỞỠÙÚỤỦŨƯỪỨỰỬỮỲÝỴỶỸĐ',
            'àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ'
          )
        ),
        0
      )
    );

    if exists (
      select 1
        from public.project_media_albums a
       where a.project_id = v_project_id
         and a.archived_at is null
         and pg_catalog.lower(
               pg_catalog.translate(
                 normalize(pg_catalog.btrim(a.title), NFC),
                 'ÀÁẠẢÃÂẦẤẬẨẪĂẰẮẶẲẴÈÉẸẺẼÊỀẾỆỂỄÌÍỊỈĨÒÓỌỎÕÔỒỐỘỔỖƠỜỚỢỞỠÙÚỤỦŨƯỪỨỰỬỮỲÝỴỶỸĐ',
                 'àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ'
               )
             ) = pg_catalog.lower(
               pg_catalog.translate(
                 normalize(v_new_title, NFC),
                 'ÀÁẠẢÃÂẦẤẬẨẪĂẰẮẶẲẴÈÉẸẺẼÊỀẾỆỂỄÌÍỊỈĨÒÓỌỎÕÔỒỐỘỔỖƠỜỚỢỞỠÙÚỤỦŨƯỪỨỰỬỮỲÝỴỶỸĐ',
                 'àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ'
               )
             )
    ) then
      raise exception 'PROJECT_MEDIA_ALBUM_TITLE_EXISTS' using errcode = 'PT409';
    end if;

    insert into public.project_media_albums (
      project_id,
      title,
      description,
      is_public,
      sort_order,
      version,
      created_by_user_id,
      updated_by_user_id,
      created_at,
      updated_at
    )
    values (
      v_project_id,
      v_new_title,
      null,
      coalesce(p_new_album_is_public, false),
      0,
      1,
      p_app_user_id,
      p_app_user_id,
      v_now,
      v_now
    )
    returning * into v_album;
  end if;

  if v_is_cover then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('project-media-cover:' || v_project_id, 0)
    );
    update public.project_media_photos
       set is_cover = false,
           updated_at = v_now
     where project_id = v_project_id
       and is_cover = true
       and deleted_at is null;
  end if;

  select least(10000, coalesce(max(ph.sort_order) + 1, 0))
    into v_next_sort
    from public.project_media_photos ph
   where ph.album_id = v_album.album_id
     and ph.project_id = v_project_id
     and ph.deleted_at is null;

  insert into public.project_media_photos (
    photo_id,
    project_id,
    album_id,
    storage_key,
    mime_type,
    byte_size,
    width,
    height,
    sha256,
    caption,
    is_cover,
    sort_order,
    uploaded_by_user_id,
    created_at,
    updated_at
  )
  values (
    p_photo_id,
    v_project_id,
    v_album.album_id,
    v_storage_key,
    v_mime_type,
    p_byte_size,
    p_width,
    p_height,
    v_sha256,
    v_caption,
    v_is_cover,
    v_next_sort,
    p_app_user_id,
    v_now,
    v_now
  )
  returning * into v_photo;

  select pg_catalog.count(*)::integer,
         (array_agg(ph.photo_id order by ph.sort_order asc, ph.created_at asc, ph.photo_id asc) filter (where ph.is_cover = true))[1]
    into v_album_photo_count, v_album_cover_photo_id
    from public.project_media_photos ph
   where ph.album_id = v_album.album_id
     and ph.project_id = v_project_id
     and ph.deleted_at is null;

  select coalesce(
           public.project_hub__internal_resolve_display_name(u.app_user_id, u.display_name),
           u.display_name,
           u.app_user_id::text
         )
    into v_uploader_name
    from public.direct_entry_app_users u
   where u.app_user_id = v_photo.uploaded_by_user_id;

  return pg_catalog.jsonb_build_object(
    'album', pg_catalog.jsonb_build_object(
      'album_id', v_album.album_id,
      'project_id', v_album.project_id,
      'title', v_album.title,
      'description', v_album.description,
      'is_public', v_album.is_public,
      'sort_order', v_album.sort_order,
      'version', v_album.version,
      'photo_count', coalesce(v_album_photo_count, 0),
      'cover_photo_id', v_album_cover_photo_id,
      'created_at', public.project_hub__internal_iso_utc(v_album.created_at),
      'updated_at', public.project_hub__internal_iso_utc(v_album.updated_at)
    ),
    'photo', pg_catalog.jsonb_build_object(
      'photo_id', v_photo.photo_id,
      'project_id', v_photo.project_id,
      'album_id', v_photo.album_id,
      'mime_type', v_photo.mime_type,
      'byte_size', v_photo.byte_size,
      'width', v_photo.width,
      'height', v_photo.height,
      'sha256', v_photo.sha256,
      'caption', v_photo.caption,
      'is_cover', v_photo.is_cover,
      'sort_order', v_photo.sort_order,
      'uploaded_by_user_id', v_photo.uploaded_by_user_id,
      'uploaded_by_display_name', v_uploader_name,
      'created_at', public.project_hub__internal_iso_utc(v_photo.created_at),
      'updated_at', public.project_hub__internal_iso_utc(v_photo.updated_at)
    )
  );
end;
$function$;

revoke all on function public.project_hub_register_media_photo_v1(uuid, uuid, text, uuid, uuid, text, boolean, text, text, integer, integer, integer, text, text, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.project_hub_register_media_photo_v1(uuid, uuid, text, uuid, uuid, text, boolean, text, text, integer, integer, integer, text, text, boolean)
  to service_role;

-- 3.5 SEC-14: project_hub_list_projects_v1
--     Evaluate per-project can_view_workforce_stats and return NULL for
--     active_on_worker_count when actor lacks workforce stats permission on that project.
create or replace function public.project_hub_list_projects_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_search text default null,
  p_lifecycle_group text default 'ALL',
  p_priority_level text default null,
  p_province_id uuid default null,
  p_industrial_park_id uuid default null,
  p_manager_recruiter_id uuid default null,
  p_accountant_user_id uuid default null,
  p_missing_gps_only boolean default false,
  p_only_my_projects boolean default false,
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
  v_today_vn date := public.direct_entry_authorization_date();
  v_search_raw text := nullif(pg_catalog.btrim(coalesce(p_search, '')), '');
  v_search_folded text := null;
  v_lifecycle_group text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_lifecycle_group, 'ALL')));
  v_priority_level text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_priority_level, ''))), '');
  v_missing_gps_only boolean := coalesce(p_missing_gps_only, false);
  v_only_my_projects boolean := coalesce(p_only_my_projects, false);
  v_limit integer := coalesce(p_limit, 50);
  v_offset integer := coalesce(p_offset, 0);
  v_tl_team_id uuid := null;
  v_permissions jsonb;
  v_can_view_workforce_global boolean := false;
  v_facets jsonb;
  v_items jsonb;
begin
  perform public.project_hub__internal_assert_internal_actor(p_auth_subject, p_app_user_id);

  if v_search_raw is not null then
    if pg_catalog.char_length(v_search_raw) > 120 or v_search_raw ~ '[\x00-\x1F\x7F]' then
      raise exception 'PROJECT_HUB_FILTER_INVALID' using errcode = '22023';
    end if;
    v_search_folded := nullif(public.crm__internal_fold_vietnamese(v_search_raw), '');
  end if;

  if v_lifecycle_group not in ('ALL', 'ACTIVE', 'PREPARING', 'INACTIVE_OR_CLOSED', 'PAUSED', 'CLOSED') then
    raise exception 'PROJECT_HUB_FILTER_INVALID' using errcode = '22023';
  end if;

  if v_priority_level is not null and v_priority_level not in ('URGENT', 'HIGH', 'NORMAL') then
    raise exception 'PROJECT_HUB_FILTER_INVALID' using errcode = '22023';
  end if;

  if v_limit < 1 or v_limit > 100 or v_offset < 0 then
    raise exception 'PROJECT_HUB_FILTER_INVALID' using errcode = '22023';
  end if;

  begin
    v_tl_team_id := public.direct_entry_assert_team_leader_current_team(
      p_auth_subject, p_app_user_id, null
    );
  exception
    when sqlstate '42501' then
      v_tl_team_id := null;
  end;

  v_permissions := public.project_hub__internal_resolve_permissions(
    p_auth_subject, p_app_user_id, null
  );
  v_can_view_workforce_global := coalesce((v_permissions->>'can_view_workforce_stats')::boolean, false);

  with project_base as (
    select p.*,
           prov.display_name as default_province_name,
           ip.display_name as default_industrial_park_name,
           (p.location_latitude is not null and p.location_longitude is not null) as has_gps,
           (
             public.salary_advance__internal_is_effective_project_manager(p_app_user_id, p.project_id, v_today_vn)
             or exists (
               select 1
                 from public.vendor_finance_project_accountants pa
                where pa.project_id = p.project_id
                  and pa.accountant_user_id = p_app_user_id
                  and pa.valid_from <= v_today_vn
                  and (pa.valid_to is null or pa.valid_to > v_today_vn)
                  and (pa.valid_to is null or pa.valid_to > pa.valid_from)
             )
             or (
               v_tl_team_id is not null
               and exists (
                 select 1
                   from public.direct_entry_project_team_scopes s
                   join public.teams t
                     on t.team_id = s.team_id
                    and t.active = true
                  where s.project_id = p.project_id
                    and s.team_id = v_tl_team_id
                    and s.valid_to is null
                    and s.revoked_at is null
                    and s.valid_from <= v_today_vn
                    and (
                      (p.active = true and s.is_current = true)
                      or p.lifecycle_status = 'PREPARING'
                    )
               )
             )
           ) as is_my_project,
           (
             v_can_view_workforce_global
             or public.salary_advance__internal_is_effective_project_manager(p_app_user_id, p.project_id, v_today_vn)
             or (
               v_tl_team_id is not null
               and exists (
                 select 1
                   from public.direct_entry_project_team_scopes s
                   join public.teams t
                     on t.team_id = s.team_id
                    and t.active = true
                  where s.project_id = p.project_id
                    and s.team_id = v_tl_team_id
                    and s.valid_to is null
                    and s.revoked_at is null
                    and s.valid_from <= v_today_vn
                    and (
                      (p.active = true and s.is_current = true)
                      or p.lifecycle_status = 'PREPARING'
                    )
               )
             )
           ) as can_view_workforce_stats
      from public.direct_entry_projects p
      left join public.administrative_provinces prov
        on prov.province_id = p.default_province_id
      left join public.industrial_parks ip
        on ip.industrial_park_id = p.default_industrial_park_id
  ),
  filtered_projects as (
    select pb.*
      from project_base pb
     where (
       v_search_folded is null
       or pg_catalog.strpos(
            public.crm__internal_fold_vietnamese(
              pb.project_id
              || ' ' || pb.display_name
              || ' ' || coalesce(pb.customer_name, '')
              || ' ' || coalesce(pb.manufacturing_industry, '')
              || ' ' || coalesce(pb.default_province_name, '')
              || ' ' || coalesce(pb.default_industrial_park_name, '')
            ),
            v_search_folded
          ) > 0
     )
       and (
         v_lifecycle_group = 'ALL'
         or (v_lifecycle_group = 'ACTIVE' and pb.lifecycle_status = 'ACTIVE')
         or (v_lifecycle_group = 'PREPARING' and pb.lifecycle_status = 'PREPARING')
         or (v_lifecycle_group = 'PAUSED' and pb.lifecycle_status = 'PAUSED')
         or (v_lifecycle_group = 'CLOSED' and pb.lifecycle_status = 'CLOSED')
         or (v_lifecycle_group = 'INACTIVE_OR_CLOSED' and pb.lifecycle_status in ('PAUSED', 'CLOSED'))
       )
       and (v_priority_level is null or pb.priority_level = v_priority_level)
       and (p_province_id is null or pb.default_province_id = p_province_id)
       and (p_industrial_park_id is null or pb.default_industrial_park_id = p_industrial_park_id)
       and (
         p_manager_recruiter_id is null
         or exists (
           select 1
             from public.direct_entry_project_manager_assignments a
             join public.recruiters r
               on r.recruiter_id = a.manager_recruiter_id
            where a.project_id = pb.project_id
              and a.manager_recruiter_id = p_manager_recruiter_id
              and a.is_current = true
              and a.revoked_at is null
              and a.valid_to is null
              and a.valid_from <= v_today_vn
              and coalesce(r.active, false) = true
         )
       )
       and (
         p_accountant_user_id is null
         or exists (
           select 1
             from public.vendor_finance_project_accountants pa
            where pa.project_id = pb.project_id
              and pa.accountant_user_id = p_accountant_user_id
              and pa.valid_from <= v_today_vn
              and (pa.valid_to is null or pa.valid_to > v_today_vn)
              and (pa.valid_to is null or pa.valid_to > pa.valid_from)
         )
       )
       and (not v_missing_gps_only or not pb.has_gps)
       and (not v_only_my_projects or pb.is_my_project)
  ),
  paged_projects as (
    select fp.*
      from filtered_projects fp
     order by
       (case fp.lifecycle_status
          when 'ACTIVE' then 0
          when 'PREPARING' then 1
          when 'PAUSED' then 2
          else 3
        end) asc,
       (case fp.priority_level
          when 'URGENT' then 0
          when 'HIGH' then 1
          else 2
        end) asc,
       pg_catalog.lower(fp.display_name) asc,
       fp.project_id asc
     limit v_limit offset v_offset
  ),
  active_mgrs as (
    select a.project_id,
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'recruiter_id', a.manager_recruiter_id,
               'display_name', coalesce(
                 public.project_hub__internal_resolve_display_name(lnk.app_user_id, r.display_name),
                 r.display_name
               )
             )
             order by pg_catalog.lower(r.display_name) asc, a.manager_recruiter_id asc
           ) as managers_json
      from public.direct_entry_project_manager_assignments a
      join paged_projects pp
        on pp.project_id = a.project_id
      join public.recruiters r
        on r.recruiter_id = a.manager_recruiter_id
       and r.active = true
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
         order by l.valid_from desc, l.link_id desc
         limit 1
      ) lnk on true
     where a.is_current = true
       and a.revoked_at is null
       and a.valid_to is null
       and a.valid_from <= v_today_vn
       and lnk.app_user_id is not null
     group by a.project_id
  ),
  active_accts as (
    select pa.project_id,
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'app_user_id', pa.accountant_user_id,
               'display_name', coalesce(
                 public.project_hub__internal_resolve_display_name(pa.accountant_user_id, u.display_name),
                 u.display_name,
                 pa.accountant_user_id::text
               )
             )
             order by pa.valid_from desc, pa.assignment_id asc
           ) as accountants_json
      from public.vendor_finance_project_accountants pa
      join paged_projects pp
        on pp.project_id = pa.project_id
      join public.direct_entry_app_users u
        on u.app_user_id = pa.accountant_user_id
     where pa.valid_from <= v_today_vn
       and (pa.valid_to is null or pa.valid_to > v_today_vn)
       and (pa.valid_to is null or pa.valid_to > pa.valid_from)
     group by pa.project_id
  ),
  team_counts as (
    select s.project_id,
           pg_catalog.count(*)::integer as active_team_count
      from public.direct_entry_project_team_scopes s
      join paged_projects pp
        on pp.project_id = s.project_id
      join public.teams t
        on t.team_id = s.team_id
       and t.active = true
     where s.valid_to is null
       and s.revoked_at is null
       and s.valid_from <= v_today_vn
     group by s.project_id
  ),
  worker_counts as (
    select de.project_id,
           pg_catalog.count(*)::integer as active_on_worker_count
      from public.direct_entries de
      join paged_projects pp
        on pp.project_id = de.project_id
       and pp.can_view_workforce_stats = true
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
     where de.deleted_at is null
       and de.voided_at is null
     group by de.project_id
  ),
  brief_counts as (
    select b.project_id,
           pg_catalog.count(*) filter (where b.status = 'PUBLISHED')::integer as published_brief_count
      from public.recruitment_project_briefs b
      join paged_projects pp
        on pp.project_id = b.project_id
     group by b.project_id
  ),
  facet_agg as (
    select pg_catalog.count(*)::integer as total_count,
           pg_catalog.count(*) filter (where pb.lifecycle_status = 'ACTIVE')::integer as active_count,
           pg_catalog.count(*) filter (where pb.lifecycle_status = 'PREPARING')::integer as preparing_count,
           pg_catalog.count(*) filter (where pb.lifecycle_status = 'PAUSED')::integer as paused_count,
           pg_catalog.count(*) filter (where pb.lifecycle_status = 'CLOSED')::integer as closed_count,
           pg_catalog.count(*) filter (where pb.lifecycle_status in ('PAUSED', 'CLOSED'))::integer as inactive_or_closed_count,
           pg_catalog.count(*) filter (where pb.is_my_project)::integer as my_projects_count,
           pg_catalog.count(*) filter (where not pb.has_gps)::integer as missing_gps_count,
           (select pg_catalog.count(*)::integer from filtered_projects) as filtered_count,
           (select pg_catalog.count(*)::integer from paged_projects) as page_count
      from project_base pb
  ),
  items_agg as (
    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'project_id', pp.project_id,
                 'display_name', pp.display_name,
                 'active', pp.active,
                 'version', pp.version,
                 'lifecycle_status', pp.lifecycle_status,
                 'priority_level', pp.priority_level,
                 'customer_name', pp.customer_name,
                 'manufacturing_industry', pp.manufacturing_industry,
                 'default_province_id', pp.default_province_id,
                 'default_province_name', pp.default_province_name,
                 'default_industrial_park_id', pp.default_industrial_park_id,
                 'default_industrial_park_name', pp.default_industrial_park_name,
                 'rehire_policy', pp.rehire_policy,
                 'rehire_cooldown_days', pp.rehire_cooldown_days,
                 'has_gps', pp.has_gps,
                 'location_address', pp.location_address,
                 'location_radius_meters', pp.location_radius_meters,
                 'location_confirmed_at', public.project_hub__internal_iso_utc(pp.location_confirmed_at),
                 'active_managers', coalesce(am.managers_json, '[]'::jsonb),
                 'active_accountants', coalesce(aa.accountants_json, '[]'::jsonb),
                 'active_team_count', coalesce(tc.active_team_count, 0),
                 'active_on_worker_count', case
                   when pp.can_view_workforce_stats then coalesce(wc.active_on_worker_count, 0)
                   else null
                 end,
                 'published_brief_count', coalesce(bc.published_brief_count, 0),
                 'is_my_project', pp.is_my_project,
                 'updated_at', public.project_hub__internal_iso_utc(pp.updated_at)
               )
               order by
                 (case pp.lifecycle_status
                    when 'ACTIVE' then 0
                    when 'PREPARING' then 1
                    when 'PAUSED' then 2
                    else 3
                  end) asc,
                 (case pp.priority_level
                    when 'URGENT' then 0
                    when 'HIGH' then 1
                    else 2
                  end) asc,
                 pg_catalog.lower(pp.display_name) asc,
                 pp.project_id asc
             ),
             '[]'::jsonb
           ) as items_json
      from paged_projects pp
      left join active_mgrs am on am.project_id = pp.project_id
      left join active_accts aa on aa.project_id = pp.project_id
      left join team_counts tc on tc.project_id = pp.project_id
      left join worker_counts wc on wc.project_id = pp.project_id
      left join brief_counts bc on bc.project_id = pp.project_id
  )
  select pg_catalog.jsonb_build_object(
           'total_count', fa.total_count,
           'active_count', fa.active_count,
           'preparing_count', fa.preparing_count,
           'paused_count', fa.paused_count,
           'closed_count', fa.closed_count,
           'inactive_or_closed_count', fa.inactive_or_closed_count,
           'my_projects_count', fa.my_projects_count,
           'missing_gps_count', fa.missing_gps_count,
           'filtered_count', fa.filtered_count,
           'limit', v_limit,
           'offset', v_offset,
           'has_more', ((v_offset + fa.page_count) < fa.filtered_count)
         ),
         ia.items_json
    into v_facets, v_items
    from facet_agg fa
    cross join items_agg ia;

  return pg_catalog.jsonb_build_object(
    'facets', v_facets,
    'permissions', v_permissions,
    'items', v_items
  );
end;
$function$;

revoke all on function public.project_hub_list_projects_v1(
  uuid, uuid, text, text, text, uuid, uuid, uuid, uuid, boolean, boolean, integer, integer
) from public, anon, authenticated, service_role;
grant execute on function public.project_hub_list_projects_v1(
  uuid, uuid, text, text, text, uuid, uuid, uuid, uuid, boolean, boolean, integer, integer
) to service_role;

-- 3.6 SEC-16: public_jobs_get_project_media_by_slug_v1 & public_jobs_get_public_photo_meta_v1
--     Require direct_entry_projects p with p.active = true and p.lifecycle_status = 'ACTIVE'.
create or replace function public.public_jobs_get_project_media_by_slug_v1(
  p_slug_or_code text
)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  with input as (
    select pg_catalog.lower(pg_catalog.btrim(coalesce(p_slug_or_code, ''))) as k
  ),
  target as (
    select b.brief_id,
           b.project_id,
           s.alias_slug as canonical_slug
      from input i
      join public.recruitment_project_briefs b
        on b.brief_id = coalesce(
          (
            select a.brief_id
              from public.recruitment_project_brief_slug_aliases a
             where a.alias_slug = i.k
          ),
          case
            when i.k ~ '^(bi-)?[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'
              then pg_catalog.regexp_replace(i.k, '^bi-', '')::uuid
          end
        )
      join public.direct_entry_projects p
        on p.project_id = b.project_id
       and p.active = true
       and p.lifecycle_status = 'ACTIVE'
      join public.recruitment_project_brief_slug_aliases s
        on s.brief_id = b.brief_id
       and s.is_canonical = true
     where b.status = 'PUBLISHED'
  ),
  public_albums as (
    select t.canonical_slug,
           a.album_id,
           a.title,
           a.description,
           a.sort_order,
           a.created_at,
           ph_agg.photo_count,
           ph_agg.cover_photo_id,
           ph_agg.photos
      from target t
      join public.project_media_albums a
        on a.project_id = t.project_id
       and a.archived_at is null
       and a.is_public = true
      join lateral (
        select pg_catalog.count(*)::integer as photo_count,
               (array_agg(ph.photo_id order by ph.sort_order asc, ph.created_at asc, ph.photo_id asc) filter (where ph.is_cover = true))[1] as cover_photo_id,
               pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object(
                   'photo_id', ph.photo_id,
                   'album_id', ph.album_id,
                   'caption', ph.caption,
                   'width', ph.width,
                   'height', ph.height,
                   'is_cover', ph.is_cover,
                   'sort_order', ph.sort_order,
                   'url', '/api/public/project-photos/' || ph.photo_id::text
                 )
                 order by ph.sort_order asc, ph.created_at asc, ph.photo_id asc
               ) as photos
          from public.project_media_photos ph
         where ph.album_id = a.album_id
           and ph.project_id = a.project_id
           and ph.deleted_at is null
      ) ph_agg on ph_agg.photo_count >= 1
  )
  select pg_catalog.jsonb_build_object(
           'canonical_slug', t.canonical_slug,
           'total_photo_count', coalesce((select pg_catalog.sum(pa.photo_count)::integer from public_albums pa), 0),
           'cover_photo_id', (
             select pa.cover_photo_id
               from public_albums pa
              where pa.cover_photo_id is not null
              order by pa.sort_order asc, pa.created_at asc, pa.album_id asc
              limit 1
           ),
           'albums', coalesce(
             (
               select pg_catalog.jsonb_agg(
                        pg_catalog.jsonb_build_object(
                          'album_id', pa.album_id,
                          'title', pa.title,
                          'description', pa.description,
                          'sort_order', pa.sort_order,
                          'photo_count', pa.photo_count,
                          'photos', pa.photos
                        )
                        order by pa.sort_order asc, pa.created_at asc, pa.album_id asc
                      )
                 from public_albums pa
             ),
             '[]'::jsonb
           )
         )
    from target t
$$;

revoke all on function public.public_jobs_get_project_media_by_slug_v1(text)
  from public, anon, authenticated, service_role;
grant execute on function public.public_jobs_get_project_media_by_slug_v1(text)
  to service_role;

create or replace function public.public_jobs_get_public_photo_meta_v1(
  p_photo_id uuid
)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select pg_catalog.jsonb_build_object(
           'photo_id', ph.photo_id,
           'storage_key', ph.storage_key,
           'mime_type', ph.mime_type,
           'byte_size', ph.byte_size,
           'sha256', ph.sha256
         )
    from public.project_media_photos ph
    join public.project_media_albums a
      on a.album_id = ph.album_id
     and a.project_id = ph.project_id
    join public.direct_entry_projects p
      on p.project_id = ph.project_id
     and p.active = true
     and p.lifecycle_status = 'ACTIVE'
   where p_photo_id is not null
     and ph.photo_id = p_photo_id
     and ph.deleted_at is null
     and a.archived_at is null
     and a.is_public = true
     and exists (
       select 1
         from public.recruitment_project_briefs b
        where b.project_id = ph.project_id
          and b.status = 'PUBLISHED'
     )
$$;

revoke all on function public.public_jobs_get_public_photo_meta_v1(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.public_jobs_get_public_photo_meta_v1(uuid)
  to service_role;

-- 3.7 SEC-28: project_hub_list_timeline_v1
--     Redact restricted reason_text and before_snapshot/after_snapshot unless actor
--     holds governance/admin/PM/scoped-TL permission on the project.
create or replace function public.project_hub_list_timeline_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_project_id text,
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
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_limit integer := coalesce(p_limit, 30);
  v_offset integer := coalesce(p_offset, 0);
  v_perms jsonb;
  v_can_view_finance boolean := false;
  v_can_view_governance boolean := false;
  v_total integer := 0;
  v_items jsonb := '[]'::jsonb;
begin
  perform public.project_hub__internal_assert_internal_actor(p_auth_subject, p_app_user_id);

  if v_project_id is null or not exists (
    select 1 from public.direct_entry_projects p where p.project_id = v_project_id
  ) then
    raise exception 'PROJECT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_limit < 1 or v_limit > 100 or v_offset < 0 then
    raise exception 'PROJECT_HUB_FILTER_INVALID' using errcode = '22023';
  end if;

  v_perms := public.project_hub__internal_resolve_permissions(
    p_auth_subject, p_app_user_id, v_project_id
  );
  v_can_view_finance := coalesce((v_perms->>'can_view_finance_summary')::boolean, false);
  v_can_view_governance := (
    coalesce((v_perms->>'can_edit_master')::boolean, false)
    or coalesce((v_perms->>'can_edit_gps')::boolean, false)
    or coalesce((v_perms->>'can_manage_pms')::boolean, false)
    or coalesce((v_perms->>'can_manage_team_scopes')::boolean, false)
    or coalesce((v_perms->>'can_manage_media')::boolean, false)
  );

  with events_all as (
    select r.revision_id::text as event_id,
           'PROJECT_REVISION'::text as event_kind,
           r.created_at as occurred_at,
           r.actor_user_id,
           coalesce(
             public.project_hub__internal_resolve_display_name(r.actor_user_id, au.display_name),
             au.display_name,
             r.actor_user_id::text
           ) as actor_display_name,
           case when v_can_view_governance then rr.reason_text else null end as reason,
           case
             when r.before_snapshot is null then 'Tạo hồ sơ dự án'
             when (r.after_snapshot ? 'assignment_change') then 'Cập nhật phân công QLDA (v' || r.version || ')'
             else 'Cập nhật hồ sơ dự án (v' || r.version || ')'
           end as summary,
           pg_catalog.jsonb_build_object(
             'version', r.version,
             'before_snapshot', case
               when v_can_view_governance
                 then public.project_hub__internal_normalize_revision_snapshot(r.before_snapshot)
               else null
             end,
             'after_snapshot', case
               when v_can_view_governance
                 then public.project_hub__internal_normalize_revision_snapshot(r.after_snapshot)
               else null
             end
           ) as metadata
      from public.direct_entry_project_revisions r
      join public.direct_entry_app_users au
        on au.app_user_id = r.actor_user_id
      left join public.direct_entry_restricted_reasons rr
        on rr.reason_id = r.reason_id
     where r.project_id = v_project_id

    union all

    select (s.mapping_id::text || ':grant') as event_id,
           'TEAM_SCOPE_GRANTED'::text as event_kind,
           s.created_at as occurred_at,
           s.granted_by_user_id as actor_user_id,
           coalesce(
             public.project_hub__internal_resolve_display_name(s.granted_by_user_id, gu.display_name),
             gu.display_name,
             s.granted_by_user_id::text
           ) as actor_display_name,
           case when v_can_view_governance then gr.reason_text else null end as reason,
           'Phân quyền tổ đội: ' || t.display_name as summary,
           pg_catalog.jsonb_build_object(
             'mapping_id', s.mapping_id,
             'team_id', s.team_id,
             'team_code', t.code,
             'team_display_name', t.display_name,
             'valid_from', s.valid_from::text,
             'version', s.version
           ) as metadata
      from public.direct_entry_project_team_scopes s
      join public.teams t
        on t.team_id = s.team_id
      join public.direct_entry_app_users gu
        on gu.app_user_id = s.granted_by_user_id
      left join public.direct_entry_restricted_reasons gr
        on gr.reason_id = s.reason_id
     where s.project_id = v_project_id

    union all

    select (s.mapping_id::text || ':revoke') as event_id,
           'TEAM_SCOPE_REVOKED'::text as event_kind,
           s.revoked_at as occurred_at,
           s.revoked_by_user_id as actor_user_id,
           coalesce(
             public.project_hub__internal_resolve_display_name(s.revoked_by_user_id, ru.display_name),
             ru.display_name,
             s.revoked_by_user_id::text
           ) as actor_display_name,
           case when v_can_view_governance then rr.reason_text else null end as reason,
           'Thu hồi tổ đội: ' || t.display_name as summary,
           pg_catalog.jsonb_build_object(
             'mapping_id', s.mapping_id,
             'team_id', s.team_id,
             'team_code', t.code,
             'team_display_name', t.display_name,
             'valid_to', case when s.valid_to is null then null else s.valid_to::text end,
             'version', s.version
           ) as metadata
      from public.direct_entry_project_team_scopes s
      join public.teams t
        on t.team_id = s.team_id
      join public.direct_entry_app_users ru
        on ru.app_user_id = s.revoked_by_user_id
      left join public.direct_entry_restricted_reasons rr
        on rr.reason_id = s.revoke_reason_id
     where s.project_id = v_project_id
       and s.revoked_at is not null

    union all

    select (pa.assignment_id::text || ':assign') as event_id,
           'ACCOUNTANT_ASSIGNED'::text as event_kind,
           pa.created_at as occurred_at,
           pa.assigned_by_user_id as actor_user_id,
           coalesce(
             public.project_hub__internal_resolve_display_name(pa.assigned_by_user_id, aby.display_name),
             aby.display_name,
             pa.assigned_by_user_id::text
           ) as actor_display_name,
           case when v_can_view_finance then pa.assign_reason else null end as reason,
           'Phân công kế toán dự án: ' || coalesce(
             public.project_hub__internal_resolve_display_name(pa.accountant_user_id, acc.display_name),
             acc.display_name,
             pa.accountant_user_id::text
           ) as summary,
           pg_catalog.jsonb_build_object(
             'assignment_id', pa.assignment_id,
             'accountant_user_id', pa.accountant_user_id,
             'accountant_display_name', coalesce(
               public.project_hub__internal_resolve_display_name(pa.accountant_user_id, acc.display_name),
               acc.display_name,
               pa.accountant_user_id::text
             ),
             'valid_from', pa.valid_from::text,
             'version', pa.version
           ) as metadata
      from public.vendor_finance_project_accountants pa
      join public.direct_entry_app_users aby
        on aby.app_user_id = pa.assigned_by_user_id
      join public.direct_entry_app_users acc
        on acc.app_user_id = pa.accountant_user_id
     where pa.project_id = v_project_id

    union all

    select (pa.assignment_id::text || ':end') as event_id,
           'ACCOUNTANT_ENDED'::text as event_kind,
           pa.ended_at as occurred_at,
           pa.ended_by_user_id as actor_user_id,
           coalesce(
             public.project_hub__internal_resolve_display_name(pa.ended_by_user_id, eby.display_name),
             eby.display_name,
             pa.ended_by_user_id::text
           ) as actor_display_name,
           case when v_can_view_finance then pa.end_reason else null end as reason,
           'Kết thúc kế toán dự án: ' || coalesce(
             public.project_hub__internal_resolve_display_name(pa.accountant_user_id, acc.display_name),
             acc.display_name,
             pa.accountant_user_id::text
           ) as summary,
           pg_catalog.jsonb_build_object(
             'assignment_id', pa.assignment_id,
             'accountant_user_id', pa.accountant_user_id,
             'accountant_display_name', coalesce(
               public.project_hub__internal_resolve_display_name(pa.accountant_user_id, acc.display_name),
               acc.display_name,
               pa.accountant_user_id::text
             ),
             'valid_to', case when pa.valid_to is null then null else pa.valid_to::text end,
             'version', pa.version
           ) as metadata
      from public.vendor_finance_project_accountants pa
      join public.direct_entry_app_users eby
        on eby.app_user_id = pa.ended_by_user_id
      join public.direct_entry_app_users acc
        on acc.app_user_id = pa.accountant_user_id
     where pa.project_id = v_project_id
       and pa.ended_at is not null
  ),
  paged_events as (
    select ea.*
      from events_all ea
     order by ea.occurred_at desc, ea.event_id desc
     limit v_limit offset v_offset
  )
  select (select pg_catalog.count(*)::integer from events_all),
         coalesce(
           (
             select pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'event_id', pe.event_id,
                        'event_kind', pe.event_kind,
                        'occurred_at', public.project_hub__internal_iso_utc(pe.occurred_at),
                        'actor_user_id', pe.actor_user_id,
                        'actor_display_name', pe.actor_display_name,
                        'reason', pe.reason,
                        'summary', pe.summary,
                        'metadata', pe.metadata
                      )
                      order by pe.occurred_at desc, pe.event_id desc
                    )
               from paged_events pe
           ),
           '[]'::jsonb
         )
    into v_total, v_items;

  return pg_catalog.jsonb_build_object(
    'project_id', v_project_id,
    'total_count', v_total,
    'limit', v_limit,
    'offset', v_offset,
    'has_more', ((v_offset + pg_catalog.jsonb_array_length(v_items)) < v_total),
    'items', v_items
  );
end;
$function$;

revoke all on function public.project_hub_list_timeline_v1(uuid, uuid, text, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.project_hub_list_timeline_v1(uuid, uuid, text, integer, integer)
  to service_role;

-- =============================================================================
-- SECTION 4: Session Revocation Hardening (SEC-07, SEC-19)
-- =============================================================================

-- 4.1 SEC-07: partner_account_verify_session checks direct_entry_app_users.session_revoked_before
create or replace function public.partner_account_verify_session(
  p_auth_subject uuid,
  p_session_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_app_user_id uuid;
  v_user_enabled boolean;
  v_user_revoked_before timestamptz;
  v_pa public.partner_accounts%rowtype;
  v_session_created_at timestamptz;
  v_session_not_after timestamptz;
  v_effective_cutoff timestamptz;
begin
  if p_auth_subject is null or p_session_id is null then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'reason', 'UNAUTHENTICATED'
    );
  end if;

  select u.app_user_id, u.enabled, u.session_revoked_before
    into v_app_user_id, v_user_enabled, v_user_revoked_before
    from public.direct_entry_app_users u
   where u.auth_subject = p_auth_subject;

  if not found then
    return pg_catalog.jsonb_build_object(
      'ok', true,
      'is_partner', false
    );
  end if;

  select pa.*
    into v_pa
    from public.partner_accounts pa
   where pa.app_user_id = v_app_user_id;

  if not found then
    return pg_catalog.jsonb_build_object(
      'ok', true,
      'is_partner', false
    );
  end if;

  if v_pa.account_state = 'PENDING_ACTIVATION' or v_pa.activated_at is null then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'reason', 'ACTOR_PENDING_ACTIVATION'
    );
  end if;

  if not coalesce(v_user_enabled, false) or v_pa.account_state = 'SUSPENDED' then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'reason', 'ACTOR_DISABLED'
    );
  end if;

  if pg_catalog.to_regclass('auth.sessions') is null then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'reason', 'UNAUTHENTICATED'
    );
  end if;

  execute 'select s.created_at, s.not_after from auth.sessions s where s.id = $1 and s.user_id = $2'
     into v_session_created_at, v_session_not_after
    using p_session_id, p_auth_subject;

  v_effective_cutoff := greatest(
    v_pa.activated_at,
    coalesce(v_user_revoked_before, '-infinity'::timestamptz)
  );

  if v_session_created_at is null
     or (v_session_not_after is not null and v_session_not_after <= pg_catalog.clock_timestamp())
     or v_session_created_at < v_effective_cutoff then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'reason', 'UNAUTHENTICATED'
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'is_partner', true,
    'session_created_at', v_session_created_at
  );
end;
$function$;

revoke all on function public.partner_account_verify_session(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.partner_account_verify_session(uuid, uuid)
  to service_role;

-- 4.2 SEC-07: worker_account_verify_session checks greatest(wa.session_revoked_before, u.session_revoked_before)
create or replace function public.worker_account_verify_session(
  p_auth_subject uuid,
  p_session_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_app_user_id uuid;
  v_user_enabled boolean;
  v_user_revoked_before timestamptz;
  v_wa public.worker_accounts%rowtype;
  v_session_created_at timestamptz;
  v_session_not_after timestamptz;
  v_effective_cutoff timestamptz;
begin
  if p_auth_subject is null or p_session_id is null then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'reason', 'UNAUTHENTICATED'
    );
  end if;

  select u.app_user_id, u.enabled, u.session_revoked_before
    into v_app_user_id, v_user_enabled, v_user_revoked_before
    from public.direct_entry_app_users u
   where u.auth_subject = p_auth_subject;

  if not found then
    return pg_catalog.jsonb_build_object(
      'ok', true,
      'is_worker', false
    );
  end if;

  select wa.*
    into v_wa
    from public.worker_accounts wa
   where wa.app_user_id = v_app_user_id;

  if not found then
    return pg_catalog.jsonb_build_object(
      'ok', true,
      'is_worker', false
    );
  end if;

  if not coalesce(v_user_enabled, false)
     or v_wa.account_state <> 'ACTIVE'
     or v_wa.activated_at is null then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'reason', 'ACTOR_DISABLED'
    );
  end if;

  if pg_catalog.to_regclass('auth.sessions') is null then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'reason', 'UNAUTHENTICATED'
    );
  end if;

  execute 'select s.created_at, s.not_after from auth.sessions s where s.id = $1 and s.user_id = $2'
     into v_session_created_at, v_session_not_after
    using p_session_id, p_auth_subject;

  v_effective_cutoff := greatest(
    coalesce(v_wa.session_revoked_before, '-infinity'::timestamptz),
    coalesce(v_user_revoked_before, '-infinity'::timestamptz)
  );

  if v_session_created_at is null
     or (v_session_not_after is not null and v_session_not_after <= pg_catalog.clock_timestamp())
     or v_session_created_at < v_effective_cutoff then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'reason', 'UNAUTHENTICATED'
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'is_worker', true,
    'worker_account_id', v_wa.worker_account_id,
    'session_created_at', v_session_created_at
  );
end;
$function$;

revoke all on function public.worker_account_verify_session(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_account_verify_session(uuid, uuid)
  to service_role;

-- 4.3 SEC-19: direct_entry_mutate_app_user_status stamps session_revoked_before on disable
--     (internal helper — ZERO execute grants, including service_role)
create or replace function public.direct_entry_mutate_app_user_status(
  p_auth_subject uuid,
  p_actor_app_user_id uuid,
  p_target_app_user_id uuid,
  p_expected_app_user_version integer,
  p_reason text,
  p_idempotency_key text,
  p_enable boolean
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_locked_id uuid;
  v_actor public.direct_entry_app_users;
  v_target public.direct_entry_app_users;
  v_action text := case when p_enable then 'enable' else 'disable' end;
  v_payload_hash text;
  v_existing_hash text;
  v_prior jsonb;
  v_reason_id uuid;
  v_revision_id uuid;
  v_before jsonb;
  v_after jsonb;
  v_result jsonb;
  v_today date := public.direct_entry_authorization_date();
  v_rl record;
  v_tla record;
  v_can_restore_tl boolean;
  v_prev_marker text := pg_catalog.current_setting('direct_entry.team_leader_marker', true);
  v_locked_person_ids uuid[];
  v_locked_dept_ids uuid[];
  v_recruiter_ids uuid[];
  v_team_ids uuid[];
  v_lock_key text;
  v_partner public.partner_accounts%rowtype;
  v_partner_parent_active boolean := false;
begin
  if p_reason is not null and length(p_reason) > 4000 then
    raise exception 'reason exceeds maximum length' using errcode = '22023';
  end if;
  p_reason := nullif(btrim(p_reason), '');
  if p_auth_subject is null or p_actor_app_user_id is null or p_target_app_user_id is null then
    raise exception 'actor and target are required' using errcode = '22023';
  end if;
  if p_expected_app_user_version is null or p_expected_app_user_version < 1 then
    raise exception 'expected app user version required' using errcode = '22023';
  end if;
  if p_idempotency_key is null or length(p_idempotency_key) not between 1 and 128 then
    raise exception 'idempotency key required' using errcode = '22023';
  end if;

  select coalesce(array_agg(distinct rid order by rid), array[]::uuid[])
    into v_recruiter_ids
    from (
      select l.recruiter_id as rid
        from public.direct_entry_app_user_recruiter_links l
       where l.app_user_id = p_target_app_user_id
      union
      select a.leader_recruiter_id as rid
        from public.direct_entry_team_leader_assignments a
       where a.leader_app_user_id = p_target_app_user_id
    ) rids
   where rid is not null;

  select coalesce(array_agg(distinct pid order by pid), array[]::uuid[])
    into v_locked_person_ids
    from (
      select l.person_id as pid
        from public.organization_account_person_links l
       where l.app_user_id = p_target_app_user_id
         and l.ended_at is null
      union
      select p.person_id as pid
        from public.organization_persons p
       where p.recruiter_id = any(v_recruiter_ids)
    ) pids
   where pid is not null;

  foreach v_locked_id in array v_locked_person_ids loop
    perform public.org_department__internal_lock_person(v_locked_id);
  end loop;

  if cardinality(v_locked_person_ids) > 0 then
    perform p.person_id
      from public.organization_persons p
     where p.person_id = any(v_locked_person_ids)
     order by p.person_id asc
     for update;

    select coalesce(array_agg(distinct m.department_id order by m.department_id), array[]::uuid[])
      into v_locked_dept_ids
      from public.organization_person_department_memberships m
     where m.person_id = any(v_locked_person_ids)
       and m.ended_at is null;

    foreach v_locked_id in array v_locked_dept_ids loop
      perform public.org_department__internal_lock_department(v_locked_id);
    end loop;

    if cardinality(v_locked_dept_ids) > 0 then
      perform d.department_id
        from public.organization_departments d
       where d.department_id = any(v_locked_dept_ids)
       order by d.department_id asc
       for update;

      perform m.membership_id
        from public.organization_person_department_memberships m
       where m.person_id = any(v_locked_person_ids)
         and m.ended_at is null
       order by m.membership_id asc
       for update;
    end if;
  end if;

  perform public.org_department__internal_lock_app_user(p_target_app_user_id);

  for v_locked_id in
    select u.app_user_id
      from public.direct_entry_app_users u
     where u.app_user_id in (p_actor_app_user_id, p_target_app_user_id)
     order by u.app_user_id asc
  loop
    if v_locked_id = p_target_app_user_id then
      perform u.app_user_id
        from public.direct_entry_app_users u
       where u.app_user_id = v_locked_id
       for update;
    else
      perform u.app_user_id
        from public.direct_entry_app_users u
       where u.app_user_id = v_locked_id
       for share;
    end if;
  end loop;

  select u.* into v_actor
    from public.direct_entry_app_users u
   where u.app_user_id = p_actor_app_user_id;
  if not found then
    raise exception 'actor identity is not derived from the session' using errcode = '42501';
  end if;

  select u.* into v_target
    from public.direct_entry_app_users u
   where u.app_user_id = p_target_app_user_id;
  if not found then
    raise exception 'target app user unavailable' using errcode = 'P0002';
  end if;

  v_payload_hash := public.direct_entry_payload_hash(jsonb_build_object(
    'action', v_action,
    'target_app_user_id', p_target_app_user_id,
    'expected_app_user_version', p_expected_app_user_version,
    'reason', p_reason
  ));

  select i.request_hash, i.result
    into v_existing_hash, v_prior
    from public.direct_entry_rpc_idempotency i
   where i.app_user_id = p_actor_app_user_id
     and i.action = 'app_user_' || v_action
     and i.idempotency_key = p_idempotency_key
   for update;
  if found then
    if v_existing_hash <> v_payload_hash then
      raise exception 'idempotency key reused with different input' using errcode = '22023';
    end if;
    perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_actor_app_user_id);
    return v_prior;
  end if;

  if v_target.version <> p_expected_app_user_version then
    raise exception 'app user version conflict' using errcode = 'PT409';
  end if;

  perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_actor_app_user_id);

  if p_enable and v_target.enabled then
    raise exception 'target app user is already enabled' using errcode = '23514';
  end if;
  if not p_enable and not v_target.enabled then
    raise exception 'target app user is already disabled' using errcode = '23514';
  end if;

  select pa.*
    into v_partner
    from public.partner_accounts pa
   where pa.app_user_id = p_target_app_user_id
   for update;

  if found then
    if v_partner.partner_kind = 'VENDOR' then
      select v.active into v_partner_parent_active
        from public.vendors v
       where v.vendor_id = v_partner.vendor_id
       for share;
    else
      select c.active into v_partner_parent_active
        from public.collaborators c
       where c.collaborator_id = v_partner.collaborator_id
       for share;
    end if;

    if p_enable and (
         v_partner.activated_at is null
         or v_partner.account_state = 'PENDING_ACTIVATION'
         or not coalesce(v_partner_parent_active, false)
       ) then
      raise exception 'PARTNER_ENABLE_REQUIRES_ACTIVATED_ACTIVE_PARTNER' using errcode = 'PT409';
    end if;
  end if;

  v_prior := public.direct_entry_idempotency_begin(
    p_actor_app_user_id, 'app_user_' || v_action, p_idempotency_key, v_payload_hash
  );
  if v_prior is not null then
    return v_prior;
  end if;

  select coalesce(array_agg(distinct rid order by rid), array[]::uuid[])
    into v_recruiter_ids
    from (
      select l.recruiter_id as rid
        from public.direct_entry_app_user_recruiter_links l
       where l.app_user_id = p_target_app_user_id
      union
      select a.leader_recruiter_id as rid
        from public.direct_entry_team_leader_assignments a
       where a.leader_app_user_id = p_target_app_user_id
      union
      select p.recruiter_id as rid
        from public.organization_persons p
       where p.person_id = any(v_locked_person_ids)
         and p.recruiter_id is not null
    ) rids
   where rid is not null;

  select coalesce(array_agg(distinct a.team_id order by a.team_id), array[]::uuid[])
    into v_team_ids
    from public.direct_entry_team_leader_assignments a
   where a.leader_app_user_id = p_target_app_user_id
     and a.team_id is not null;

  if cardinality(v_recruiter_ids) > 0 then
    perform r.recruiter_id
      from public.recruiters r
     where r.recruiter_id = any(v_recruiter_ids)
     order by r.recruiter_id asc
     for update;
  end if;

  if cardinality(v_team_ids) > 0 then
    perform t.team_id
      from public.teams t
     where t.team_id = any(v_team_ids)
     order by t.team_id asc
     for update;
  end if;

  if exists (
    select 1
      from public.organization_account_person_links l
     where l.app_user_id = p_target_app_user_id
       and l.ended_at is null
       and not (l.person_id = any(v_locked_person_ids))
  ) or exists (
    select 1
      from public.organization_persons p
     where p.recruiter_id = any(v_recruiter_ids)
       and not (p.person_id = any(v_locked_person_ids))
  ) then
    raise exception 'app user version conflict' using errcode = 'PT409';
  end if;

  if cardinality(v_recruiter_ids) > 0 then
    perform m.membership_id
      from public.recruiter_provider_memberships m
     where m.recruiter_id = any(v_recruiter_ids)
     order by m.membership_id asc
     for update;

    for v_lock_key in
      select 'provider:' || rid::text as k
        from unnest(v_recruiter_ids) as rid
       order by k asc
    loop
      perform pg_advisory_xact_lock(hashtextextended(v_lock_key, 0));
    end loop;

    perform m.membership_id
      from public.recruiter_team_memberships m
     where m.recruiter_id = any(v_recruiter_ids)
     order by m.membership_id asc
     for update;

    for v_lock_key in
      select 'team-membership:' || rid::text as k
        from unnest(v_recruiter_ids) as rid
       order by k asc
    loop
      perform pg_advisory_xact_lock(hashtextextended(v_lock_key, 0));
    end loop;
  end if;

  perform l.link_id
    from public.direct_entry_app_user_recruiter_links l
   where l.app_user_id = p_target_app_user_id
      or (cardinality(v_recruiter_ids) > 0 and l.recruiter_id = any(v_recruiter_ids))
   order by l.link_id asc
   for update;

  perform pg_advisory_xact_lock(hashtextextended('recruiter-link:' || p_target_app_user_id::text, 0));
  for v_lock_key in
    select 'recruiter-link-recruiter:' || rid::text as k
      from unnest(coalesce(v_recruiter_ids, array[]::uuid[])) as rid
     order by k asc
  loop
    perform pg_advisory_xact_lock(hashtextextended(v_lock_key, 0));
  end loop;

  perform a.assignment_id
    from public.direct_entry_team_leader_assignments a
   where a.leader_app_user_id = p_target_app_user_id
      or (cardinality(v_team_ids) > 0 and a.team_id = any(v_team_ids))
   order by a.assignment_id asc
   for update;

  v_before := public.direct_entry_app_user_snapshot(
    p_target_app_user_id, v_target.enabled, p_actor_app_user_id
  );

  update public.direct_entry_app_users
     set enabled = p_enable,
         session_revoked_before = case
           when not p_enable then pg_catalog.clock_timestamp()
           else session_revoked_before
         end,
         version = version + 1,
         updated_at = pg_catalog.clock_timestamp()
   where app_user_id = p_target_app_user_id
   returning * into v_target;

  if v_partner.partner_account_id is not null then
    if p_enable then
      update public.partner_accounts
         set account_state = case
               when must_change_password then 'ACTIVE_MUST_CHANGE_PASSWORD'
               else 'ACTIVE'
             end,
             version = version + 1
       where partner_account_id = v_partner.partner_account_id;
    elsif v_partner.activated_at is not null then
      update public.partner_accounts
         set account_state = 'SUSPENDED',
             version = version + 1
       where partner_account_id = v_partner.partner_account_id;
    end if;
  end if;

  if p_enable then
    for v_rl in
      select l.*, r.active as recruiter_active
        from public.direct_entry_app_user_recruiter_links l
        join public.recruiters r on r.recruiter_id = l.recruiter_id
       where l.app_user_id = p_target_app_user_id
         and l.suspended_by_account_disable = true
       order by l.link_id
    loop
      if (v_rl.valid_to is null or v_rl.valid_to > v_today)
         and v_rl.valid_from <= v_today
         and coalesce(v_rl.recruiter_active, false)
         and not exists (
           select 1 from public.direct_entry_app_user_recruiter_links other
            where other.link_id <> v_rl.link_id
              and other.is_current = true
              and (
                other.app_user_id = p_target_app_user_id
                or (v_rl.verified and other.verified and other.recruiter_id = v_rl.recruiter_id)
              )
         ) then
        update public.direct_entry_app_user_recruiter_links
           set is_current = true,
               suspended_by_account_disable = false
         where link_id = v_rl.link_id;
      else
        update public.direct_entry_app_user_recruiter_links
           set suspended_by_account_disable = false
         where link_id = v_rl.link_id;
      end if;
    end loop;

    for v_tla in
      select a.*, t.active as team_active, t.code as team_code, r.active as recruiter_active
        from public.direct_entry_team_leader_assignments a
        join public.teams t on t.team_id = a.team_id
        join public.recruiters r on r.recruiter_id = a.leader_recruiter_id
       where a.leader_app_user_id = p_target_app_user_id
         and a.suspended_by_account_disable = true
       order by a.assignment_id
    loop
      v_can_restore_tl := (
        v_tla.valid_to is null
        and v_tla.valid_from <= v_today
        and coalesce(v_tla.team_active, false)
        and v_tla.team_code <> '__system_vendor__'
        and coalesce(v_tla.recruiter_active, false)
        and public.org_department__internal_recruiter_org_allows_recruitment_team(
          v_tla.leader_recruiter_id,
          p_target_app_user_id,
          pg_catalog.clock_timestamp()
        )
        and exists (
          select 1 from public.direct_entry_app_user_recruiter_links l
           where l.app_user_id = p_target_app_user_id
             and l.recruiter_id = v_tla.leader_recruiter_id
             and l.verified = true
             and l.is_current = true
        )
        and (
          select count(*)::int from public.recruiter_provider_memberships m
           where m.recruiter_id = v_tla.leader_recruiter_id
             and m.provider_type = 'hrp'
             and m.vendor_id is null
             and public.direct_entry__internal_recruiter_provider_membership_effective(m.membership_id, v_today)
        ) = 1
        and (
          select count(*)::int from public.recruiter_team_memberships m
           where m.recruiter_id = v_tla.leader_recruiter_id
             and m.team_id = v_tla.team_id
             and public.direct_entry__internal_recruiter_team_membership_effective(m.membership_id, v_today)
        ) = 1
        and not exists (
          select 1 from public.direct_entry_team_leader_assignments other
           where other.assignment_id <> v_tla.assignment_id
             and (other.team_id = v_tla.team_id or other.leader_app_user_id = p_target_app_user_id)
             and (
               other.is_current
               or (
                 (other.valid_to is null or other.valid_to > other.valid_from)
                 and daterange(other.valid_from, other.valid_to, '[)') && daterange(v_today, null, '[)')
               )
             )
        )
      );

      if v_can_restore_tl then
        update public.direct_entry_team_leader_assignments a
           set is_current = true,
               suspended_by_account_disable = false
         where a.assignment_id = v_tla.assignment_id;
      else
        perform pg_catalog.set_config('direct_entry.team_leader_marker', 'on', true);

        update public.direct_entry_team_leader_assignments a
           set is_current = false,
               suspended_by_account_disable = false,
               valid_to = coalesce(a.valid_to, greatest(v_today, a.valid_from))
         where a.assignment_id = v_tla.assignment_id;

        perform pg_catalog.set_config('direct_entry.team_leader_marker', coalesce(v_prev_marker, ''), true);
      end if;
    end loop;
  end if;

  v_after := public.direct_entry_app_user_snapshot(
    p_target_app_user_id, v_target.enabled, p_actor_app_user_id
  );

  v_reason_id := public.direct_entry_reason(p_actor_app_user_id, p_reason);

  insert into public.direct_entry_app_user_revisions
    (app_user_id, version, actor_user_id, action, before_snapshot, after_snapshot, reason_id)
  values
    (p_target_app_user_id, v_target.version, p_actor_app_user_id, v_action,
     v_before, v_after, v_reason_id)
  returning revision_id into v_revision_id;

  insert into public.direct_entry_audit_events
    (auth_subject, app_user_id, action, capability, resource_ref, scope_kind,
     outcome, reason_id, changed_fields, app_user_revision_id)
  values
    (p_auth_subject, p_actor_app_user_id, v_action, 'entry_admin',
     p_target_app_user_id::text, 'all', 'APPLIED', v_reason_id,
     array['enabled'], v_revision_id);

  v_result := jsonb_build_object(
    'app_user_id', p_target_app_user_id,
    'version', v_target.version,
    'revision_id', v_revision_id,
    'change', v_action
  );
  perform public.direct_entry_idempotency_finish(
    p_actor_app_user_id, 'app_user_' || v_action, p_idempotency_key, v_result
  );
  return v_result;
exception
  when others then
    perform pg_catalog.set_config('direct_entry.team_leader_marker', coalesce(v_prev_marker, ''), true);
    raise;
end;
$function$;

revoke all on function public.direct_entry_mutate_app_user_status(uuid, uuid, uuid, integer, text, text, boolean)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 5: Legacy Worker Episodes BOLA & DRAFT/Void Fix (SEC-09)
-- =============================================================================

create or replace function public.direct_entry_lookup_worker_episodes(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_project_id text,
  p_display_name text default null,
  p_national_id text default null,
  p_page_size integer default 20,
  p_offset integer default 0
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $$
declare
  v_name text := nullif(btrim(coalesce(p_display_name, '')), '');
  v_raw_id text := nullif(btrim(coalesce(p_national_id, '')), '');
  v_cccd text;
  v_page_size integer := coalesce(p_page_size, 20);
  v_offset integer := coalesce(p_offset, 0);
  v_global_view boolean := false;
  v_authz_managed boolean := false;
  v_tl_team_id uuid := null;
  v_rows jsonb;
  v_workers jsonb;
  v_has_more boolean;
begin
  if p_project_id is null or btrim(p_project_id) = '' then
    raise exception 'worker_lookup_project_required' using errcode = '22023';
  end if;
  if v_raw_id is not null then
    v_cccd := public.direct_entry_canonical_national_id(v_raw_id);
    if v_cccd is null or not public.direct_entry_is_canonical_national_id(v_cccd) then
      raise exception 'worker_lookup_national_id_invalid' using errcode = '22023';
    end if;
  end if;
  if v_cccd is null and v_name is null then
    raise exception 'worker_lookup_query_required' using errcode = '22023';
  end if;
  if v_page_size < 1 or v_page_size > 50 or v_offset < 0 or v_offset > 5000 then
    raise exception 'worker_lookup_page_invalid' using errcode = '22023';
  end if;

  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
  if not public.direct_entry_actor_is_assigned_project_manager(p_app_user_id, p_project_id) then
    perform public.direct_entry_assert_project_admin(p_auth_subject, p_app_user_id);
  end if;

  v_global_view := public.worker_identity__internal_has_global_view(p_app_user_id);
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

  if v_cccd is not null then
    perform pg_advisory_xact_lock(public.direct_entry_national_id_lock_key(v_cccd));
  end if;

  with keys as (
    select distinct
           public.direct_entry_canonical_national_id(e.worker_details->'national_id'->>'value') as cccd
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
       and s.state = 'SUBMITTED'
     where e.deleted_at is null
       and e.voided_at is null
       and e.worker_details->'national_id'->>'state' = 'provided'
       and public.direct_entry_canonical_national_id(e.worker_details->'national_id'->>'value') is not null
       and public.worker_identity__internal_can_view_episode(
         p_auth_subject, p_app_user_id, e.entry_id, s.state,
         e.created_by_user_id, e.team_id, e.project_id,
         v_global_view, v_authz_managed, v_tl_team_id
       )
       and (
         case
           when v_cccd is not null then
             public.direct_entry_canonical_national_id(e.worker_details->'national_id'->>'value') = v_cccd
           else
             e.project_id = p_project_id
             and lower(btrim(coalesce(e.worker_details->>'display_name', ''))) = lower(v_name)
         end
       )
  ),
  episodes as (
    select e.entry_id,
           e.project_id,
           e.employee_code,
           e.first_work_date,
           nullif(btrim(coalesce(e.worker_details->>'display_name', '')), '') as display_name,
           k.cccd
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
       and s.state = 'SUBMITTED'
      join keys k
        on k.cccd = public.direct_entry_canonical_national_id(e.worker_details->'national_id'->>'value')
     where e.deleted_at is null
       and e.voided_at is null
       and e.worker_details->'national_id'->>'state' = 'provided'
       and public.worker_identity__internal_can_view_episode(
         p_auth_subject, p_app_user_id, e.entry_id, s.state,
         e.created_by_user_id, e.team_id, e.project_id,
         v_global_view, v_authz_managed, v_tl_team_id
       )
  ),
  grouped as (
    select ep.cccd,
           count(*)::int as episode_count,
           (array_agg(ep.display_name order by ep.first_work_date desc, ep.entry_id desc))[1] as display_name,
           (array_agg(ep.employee_code order by ep.first_work_date desc, ep.entry_id desc))[1] as employee_code,
           max(ep.first_work_date) as latest_first_work_date,
           bool_or(coalesce((
             select st.status
               from public.direct_entry_employment_status_events st
              where st.entry_id = ep.entry_id
              order by st.version desc
              limit 1
           ), 'UNCONFIRMED') <> 'OFF') as active_episode_exists
      from episodes ep
     group by ep.cccd
  )
  select coalesce(jsonb_agg(w.row_json order by w.latest_first_work_date desc, w.cccd), '[]'::jsonb)
    into v_rows
    from (
      select g.cccd,
             g.latest_first_work_date,
             jsonb_build_object(
               'display_name', g.display_name,
               'employee_code', g.employee_code,
               'episode_count', g.episode_count,
               'active_episode_exists', g.active_episode_exists,
               'rehire_allowed', not g.active_episode_exists,
               'episodes', (
                 select coalesce(jsonb_agg(jsonb_build_object(
                          'entry_id', ep.entry_id,
                          'display_name', ep.display_name,
                          'employee_code', ep.employee_code,
                          'project_id', ep.project_id,
                          'project_display', pj.display_name,
                          'first_work_date', pg_catalog.to_char(ep.first_work_date, 'YYYY-MM-DD'),
                          'latest_status', coalesce((
                            select st.status
                              from public.direct_entry_employment_status_events st
                             where st.entry_id = ep.entry_id
                             order by st.version desc
                             limit 1
                          ), 'UNCONFIRMED')
                        ) order by ep.first_work_date desc, ep.entry_id desc), '[]'::jsonb)
                   from episodes ep
                   join public.direct_entry_projects pj on pj.project_id = ep.project_id
                  where ep.cccd = g.cccd
               )
             ) as row_json
        from grouped g
       order by g.latest_first_work_date desc, g.cccd
       limit v_page_size + 1
      offset v_offset
    ) w;

  v_has_more := jsonb_array_length(v_rows) > v_page_size;
  if v_has_more then
    select coalesce(jsonb_agg(t.value order by t.ord), '[]'::jsonb)
      into v_workers
      from jsonb_array_elements(v_rows) with ordinality as t(value, ord)
     where t.ord <= v_page_size;
  else
    v_workers := v_rows;
  end if;

  return jsonb_build_object(
    'authorization_date', public.direct_entry_authorization_date(),
    'project_id', p_project_id,
    'match', case when v_cccd is not null then 'national_id' else 'display_name' end,
    'page_size', v_page_size,
    'offset', v_offset,
    'has_more', v_has_more,
    'workers', v_workers
  );
end;
$$;

revoke all on function public.direct_entry_lookup_worker_episodes(uuid, uuid, text, text, text, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_lookup_worker_episodes(uuid, uuid, text, text, text, integer, integer)
  to service_role;

-- =============================================================================
-- SECTION 6: Vendor Finance Shared-Advance Scope & Export Row Caps (SEC-13, 21)
-- =============================================================================

-- 6.1 SEC-13 & SEC-21: vendor_finance_get_monthly_report
--     - Scope shared_adv_agg / shared_advance_rows / totals.shared_advance_closing_minor
--       to visible partners in book_metrics_enriched when v_vis = 'PROJECT_SCOPED' or
--       when p_project_id / p_accountant_user_id filters are active.
--     - Enforce 10,000 row cap (22023 ROW_LIMIT_EXCEEDED) prior to JSONB aggregation.
create or replace function public.vendor_finance_get_monthly_report(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_month text default null,
  p_project_id text default null,
  p_accountant_user_id uuid default null,
  p_vendor_id text default null,
  p_contract_type text default 'all',
  p_partner_kind text default 'ALL',
  p_partner_id text default null,
  p_tax_type text default 'all',
  p_period_id uuid default null,
  p_from_date date default null,
  p_to_date date default null,
  p_group_by text default 'partner'
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth jsonb;
  v_vis text;
  v_can_view_shared boolean := false;
  v_today date;
  v_window jsonb;
  v_start date;
  v_end date;
  v_partner_kind text := public.vendor_finance__internal_normalize_partner_kind(p_partner_kind, true);
  v_partner_filter text := coalesce(
    nullif(pg_catalog.btrim(coalesce(p_partner_id, '')), ''),
    nullif(pg_catalog.btrim(coalesce(p_vendor_id, '')), '')
  );
  v_tax_type text := nullif(pg_catalog.btrim(coalesce(p_tax_type, 'all')), '');
  v_group_by text := pg_catalog.lower(nullif(pg_catalog.btrim(coalesce(p_group_by, 'partner')), ''));
  v_probe_count integer := 0;
  v_totals jsonb;
  v_project_acct_summaries jsonb := '[]'::jsonb;
  v_project_summaries jsonb := '[]'::jsonb;
  v_partner_summaries jsonb := '[]'::jsonb;
  v_rows jsonb := '[]'::jsonb;
  v_legacy_rows jsonb := '[]'::jsonb;
  v_shared_advance_rows jsonb := '[]'::jsonb;
begin
  v_auth := public.vendor_finance__internal_assert_authority(p_auth_subject, p_app_user_id, 'view');
  v_vis := v_auth->>'visibility_scope';
  v_can_view_shared := coalesce((v_auth->>'can_view_shared_advance')::boolean, false);
  v_today := (v_auth->>'authorization_date')::date;

  v_window := public.vendor_finance__internal_resolve_period_window(p_month, p_period_id, p_from_date, p_to_date, true);
  v_start := (v_window->>'start_date')::date;
  v_end := (v_window->>'end_date')::date;

  if p_contract_type is null or p_contract_type not in ('all', 'SEASONAL', 'OFFICIAL', 'UNCLASSIFIED') then
    raise exception 'VENDOR_FINANCE_CONTRACT_TYPE_INVALID'
      using errcode = '22023';
  end if;

  if v_tax_type is null then
    v_tax_type := 'all';
  elsif pg_catalog.lower(v_tax_type) = 'all' then
    v_tax_type := 'all';
  elsif pg_catalog.upper(v_tax_type) in ('VAT', 'TNCN', 'UNCLASSIFIED') then
    v_tax_type := pg_catalog.upper(v_tax_type);
  else
    raise exception 'VENDOR_FINANCE_QUERY_INVALID'
      using errcode = '22023';
  end if;

  if v_group_by is null or v_group_by not in ('partner', 'project') then
    raise exception 'VENDOR_FINANCE_QUERY_INVALID'
      using errcode = '22023';
  end if;

  if p_project_id is not null and p_project_id !~ '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$' then
    raise exception 'VENDOR_FINANCE_PROJECT_INVALID'
      using errcode = '22023';
  end if;

  if v_partner_filter is not null and (
    v_partner_filter = '__system_vendor__'
    or v_partner_filter !~ '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$'
  ) then
    raise exception 'VENDOR_FINANCE_VENDOR_INVALID'
      using errcode = '22023';
  end if;

  if v_vis = 'PROJECT_SCOPED' then
    if p_accountant_user_id is not null and p_accountant_user_id <> p_app_user_id then
      raise exception 'VENDOR_FINANCE_PROJECT_ACCESS_DENIED'
        using errcode = '42501';
    end if;

    if p_project_id is not null and not exists (
      select 1
        from public.vendor_finance_project_accountants pa
       where pa.project_id = p_project_id
         and pa.accountant_user_id = p_app_user_id
         and pa.valid_from <= v_today
         and (pa.valid_to is null or pa.valid_to > v_today)
         and (pa.valid_to is null or pa.valid_to > pa.valid_from)
         and public.org_department__internal_has_active_membership(pa.accountant_user_id, 'ACCOUNTING', v_today)
      union all
      select 1
        from public.vendor_finance_entries e
       where e.ledger_scope = 'PROJECT_ACCOUNTANT'
         and e.project_id = p_project_id
         and e.responsible_accountant_user_id = p_app_user_id
      union all
      select 1
        from public.vendor_finance_reconciliations r
       where r.ledger_scope = 'PROJECT_ACCOUNTANT'
         and r.project_id = p_project_id
         and r.responsible_accountant_user_id = p_app_user_id
    ) then
      raise exception 'VENDOR_FINANCE_PROJECT_ACCESS_DENIED'
        using errcode = '42501';
    end if;
  end if;

  -- SEC-21: Fail-closed 10,000 row cap probe BEFORE materializing JSONB aggregates
  with partner_catalog as (
    select 'VENDOR'::text as partner_kind, v.vendor_id as partner_id, v.tax_type
      from public.vendors v
     where v.vendor_id <> '__system_vendor__'
       and v_partner_kind in ('ALL', 'VENDOR')
    union all
    select 'COLLABORATOR'::text as partner_kind, c.collaborator_id as partner_id, c.tax_type
      from public.collaborators c
     where c.collaborator_id <> '__system_vendor__'
       and v_partner_kind in ('ALL', 'COLLABORATOR')
  ),
  filtered_catalog as (
    select pc.partner_kind, pc.partner_id
      from partner_catalog pc
     where (v_partner_filter is null or pc.partner_id = v_partner_filter)
       and (
         v_tax_type = 'all'
         or (v_tax_type = 'UNCLASSIFIED' and pc.tax_type is null)
         or pc.tax_type = v_tax_type
       )
  ),
  candidate_probe as (
    select distinct
           src.project_id,
           src.accountant_user_id,
           src.partner_kind,
           src.partner_id,
           src.contract_type
      from (
        select e.project_id,
               e.responsible_accountant_user_id as accountant_user_id,
               e.partner_kind,
               coalesce(e.vendor_id, e.collaborator_id) as partner_id,
               e.contract_type
          from public.vendor_finance_entries e
         where e.ledger_scope = 'PROJECT_ACCOUNTANT'
        union
        select r.project_id,
               r.responsible_accountant_user_id as accountant_user_id,
               r.partner_kind,
               coalesce(r.vendor_id, r.collaborator_id) as partner_id,
               r.contract_type
          from public.vendor_finance_reconciliations r
         where r.ledger_scope = 'PROJECT_ACCOUNTANT'
      ) src
      join filtered_catalog fc
        on fc.partner_kind = src.partner_kind
       and fc.partner_id = src.partner_id
     where (v_vis = 'ALL' or src.accountant_user_id = p_app_user_id)
       and (p_project_id is null or src.project_id = p_project_id)
       and (p_accountant_user_id is null or src.accountant_user_id = p_accountant_user_id)
       and (p_contract_type = 'all' or src.contract_type = p_contract_type)
     limit 10001
  )
  select pg_catalog.count(*)::integer
    into v_probe_count
    from candidate_probe;

  if v_probe_count > 10000 then
    raise exception 'ROW_LIMIT_EXCEEDED' using errcode = '22023';
  end if;

  if v_can_view_shared and v_vis = 'ALL' and p_project_id is null and p_accountant_user_id is null then
    with partner_catalog as (
      select 'VENDOR'::text as partner_kind, v.vendor_id as partner_id, v.tax_type
        from public.vendors v
       where v.vendor_id <> '__system_vendor__'
         and v_partner_kind in ('ALL', 'VENDOR')
      union all
      select 'COLLABORATOR'::text as partner_kind, c.collaborator_id as partner_id, c.tax_type
        from public.collaborators c
       where c.collaborator_id <> '__system_vendor__'
         and v_partner_kind in ('ALL', 'COLLABORATOR')
    ),
    filtered_catalog as (
      select pc.partner_kind, pc.partner_id
        from partner_catalog pc
       where (v_partner_filter is null or pc.partner_id = v_partner_filter)
         and (
           v_tax_type = 'all'
           or (v_tax_type = 'UNCLASSIFIED' and pc.tax_type is null)
           or pc.tax_type = v_tax_type
         )
    ),
    shared_probe as (
      select distinct m.partner_kind, coalesce(m.vendor_id, m.collaborator_id) as partner_id
        from public.vendor_finance_shared_advance_movements m
        join filtered_catalog fc
          on fc.partner_kind = m.partner_kind
         and fc.partner_id = coalesce(m.vendor_id, m.collaborator_id)
       where m.effective_date <= v_end
       limit 10001
    )
    select pg_catalog.count(*)::integer
      into v_probe_count
      from shared_probe;

    if v_probe_count > 10000 then
      raise exception 'ROW_LIMIT_EXCEEDED' using errcode = '22023';
    end if;
  end if;

  with partner_catalog as (
    select 'VENDOR'::text as partner_kind,
           v.vendor_id as partner_id,
           v.display_name,
           v.active,
           v.tax_type
      from public.vendors v
     where v.vendor_id <> '__system_vendor__'
       and v_partner_kind in ('ALL', 'VENDOR')
    union all
    select 'COLLABORATOR'::text as partner_kind,
           c.collaborator_id as partner_id,
           c.display_name,
           c.active,
           c.tax_type
      from public.collaborators c
     where c.collaborator_id <> '__system_vendor__'
       and v_partner_kind in ('ALL', 'COLLABORATOR')
  ),
  filtered_catalog as (
    select pc.*
      from partner_catalog pc
     where (v_partner_filter is null or pc.partner_id = v_partner_filter)
       and (
         v_tax_type = 'all'
         or (v_tax_type = 'UNCLASSIFIED' and pc.tax_type is null)
         or pc.tax_type = v_tax_type
       )
  ),
  active_assignments as (
    select pa.project_id,
           pa.accountant_user_id
      from public.vendor_finance_project_accountants pa
      join public.direct_entry_app_users u
        on u.app_user_id = pa.accountant_user_id
       and u.enabled = true
     where pa.valid_from <= v_today
       and (pa.valid_to is null or pa.valid_to > v_today)
       and (pa.valid_to is null or pa.valid_to > pa.valid_from)
       and public.org_department__internal_has_active_membership(pa.accountant_user_id, 'ACCOUNTING', v_today)
  ),
  candidate_books as (
    select distinct
           src.project_id,
           src.accountant_user_id,
           src.partner_kind,
           src.partner_id,
           src.contract_type
      from (
        select e.project_id,
               e.responsible_accountant_user_id as accountant_user_id,
               e.partner_kind,
               coalesce(e.vendor_id, e.collaborator_id) as partner_id,
               e.contract_type
          from public.vendor_finance_entries e
         where e.ledger_scope = 'PROJECT_ACCOUNTANT'
        union
        select r.project_id,
               r.responsible_accountant_user_id as accountant_user_id,
               r.partner_kind,
               coalesce(r.vendor_id, r.collaborator_id) as partner_id,
               r.contract_type
          from public.vendor_finance_reconciliations r
         where r.ledger_scope = 'PROJECT_ACCOUNTANT'
      ) src
      join filtered_catalog fc
        on fc.partner_kind = src.partner_kind
       and fc.partner_id = src.partner_id
     where (v_vis = 'ALL' or src.accountant_user_id = p_app_user_id)
       and (p_project_id is null or src.project_id = p_project_id)
       and (p_accountant_user_id is null or src.accountant_user_id = p_accountant_user_id)
       and (p_contract_type = 'all' or src.contract_type = p_contract_type)
  ),
  entry_flags as (
    select e.*,
           coalesce(e.vendor_id, e.collaborator_id) as partner_id,
           orig.effective_date as orig_effective_date,
           (
             case when p_period_id is not null then
               ((e.period_id is not null and ep.end_date < v_start) or (e.period_id is null and e.effective_date < v_start))
             else e.effective_date < v_start
             end
           ) as is_before_window,
           (
             case when p_period_id is not null then
               ((e.period_id = p_period_id) or (e.period_id is null and e.effective_date >= v_start and e.effective_date <= v_end))
             else (e.effective_date >= v_start and e.effective_date <= v_end)
             end
           ) as is_in_window,
           (
             case when p_period_id is not null then
               ((e.period_id is not null and ep.end_date <= v_end) or (e.period_id is null and e.effective_date <= v_end))
             else e.effective_date <= v_end
             end
           ) as is_up_to_end,
           (
             case when p_period_id is not null then
               ((orig.period_id is not null and orig_ep.end_date < v_start) or (orig.period_id is null and orig.effective_date < v_start))
             else orig.effective_date < v_start
             end
           ) as orig_is_before_window,
           exists (
             select 1
               from public.vendor_finance_entries rev
               left join public.finance_accounting_periods rep
                 on rep.period_id = rev.period_id
              where rev.reverses_entry_id = e.entry_id
                and (
                  case when p_period_id is not null then
                    ((rev.period_id is not null and rep.end_date <= v_end) or (rev.period_id is null and rev.effective_date <= v_end))
                  else rev.effective_date <= v_end
                  end
                )
           ) as is_reversed_as_of
      from public.vendor_finance_entries e
      join filtered_catalog fc
        on fc.partner_kind = e.partner_kind
       and fc.partner_id = coalesce(e.vendor_id, e.collaborator_id)
      left join public.finance_accounting_periods ep
        on ep.period_id = e.period_id
      left join public.vendor_finance_entries orig
        on orig.entry_id = e.reverses_entry_id
      left join public.finance_accounting_periods orig_ep
        on orig_ep.period_id = orig.period_id
     where e.ledger_scope = 'PROJECT_ACCOUNTANT'
       and (v_vis = 'ALL' or e.responsible_accountant_user_id = p_app_user_id)
       and (p_project_id is null or e.project_id = p_project_id)
       and (p_accountant_user_id is null or e.responsible_accountant_user_id = p_accountant_user_id)
       and (p_contract_type = 'all' or e.contract_type = p_contract_type)
  ),
  active_as_of_entries as (
    select ef.*
      from entry_flags ef
     where ef.is_up_to_end
       and ef.entry_type <> 'REVERSAL'
       and not ef.is_reversed_as_of
  ),
  book_reductions as (
    select ae.project_id,
           ae.responsible_accountant_user_id as accountant_user_id,
           ae.partner_kind,
           ae.partner_id,
           ae.contract_type,
           coalesce(sum(ae.amount_minor::numeric) filter (where ae.balance_delta_minor < 0), 0::numeric) as total_reduction_num
      from active_as_of_entries ae
     group by ae.project_id, ae.responsible_accountant_user_id, ae.partner_kind, ae.partner_id, ae.contract_type
  ),
  book_charge_fifo as (
    select ae.project_id,
           ae.responsible_accountant_user_id as accountant_user_id,
           ae.partner_kind,
           ae.partner_id,
           ae.contract_type,
           ae.due_date,
           (
             ae.amount_minor::numeric - greatest(
               0::numeric,
               least(
                 ae.amount_minor::numeric,
                 coalesce(br.total_reduction_num, 0::numeric) - (
                   sum(ae.amount_minor::numeric) over (
                     partition by ae.project_id, ae.responsible_accountant_user_id, ae.partner_kind, ae.partner_id, ae.contract_type
                     order by ae.effective_date asc, ae.vendor_sequence asc
                     rows between unbounded preceding and current row
                   ) - ae.amount_minor::numeric
                 )
               )
             )
           ) as remaining_payable_num
      from active_as_of_entries ae
      left join book_reductions br
        on br.project_id = ae.project_id
       and br.accountant_user_id = ae.responsible_accountant_user_id
       and br.partner_kind = ae.partner_kind
       and br.partner_id = ae.partner_id
       and br.contract_type = ae.contract_type
     where ae.balance_delta_minor > 0
  ),
  book_overdue as (
    select bcf.project_id,
           bcf.accountant_user_id,
           bcf.partner_kind,
           bcf.partner_id,
           bcf.contract_type,
           coalesce(sum(bcf.remaining_payable_num) filter (
             where bcf.remaining_payable_num > 0 and bcf.due_date is not null and bcf.due_date < v_end
           ), 0::numeric) as overdue_payable_num,
           count(*) filter (
             where bcf.remaining_payable_num > 0 and bcf.due_date is not null and bcf.due_date < v_end
           )::integer as overdue_entry_count
      from book_charge_fifo bcf
     group by bcf.project_id, bcf.accountant_user_id, bcf.partner_kind, bcf.partner_id, bcf.contract_type
  ),
  book_metrics as (
    select cb.project_id,
           p.display_name as project_display_name,
           p.active as project_active,
           cb.accountant_user_id,
           public.vendor_finance__internal_actor_display_name(cb.accountant_user_id) as accountant_display_name,
           coalesce(aa.accountant_user_id = cb.accountant_user_id, false) as is_currently_assigned,
           cb.partner_kind,
           cb.partner_id,
           fc.display_name as partner_display_name,
           fc.active as partner_active,
           fc.tax_type as partner_tax_type,
           cb.contract_type,
           coalesce(sum(ef.balance_delta_minor::numeric) filter (where ef.is_before_window), 0::numeric) as before_month_num,
           coalesce(sum(ef.amount_minor::numeric) filter (
             where ef.is_in_window
               and ef.entry_type = 'OPENING_PAYABLE'
               and not ef.is_reversed_as_of
           ), 0::numeric) as opening_payable_num,
           coalesce(sum(ef.amount_minor::numeric) filter (
             where ef.is_in_window
               and ef.entry_type = 'OPENING_ADVANCE'
               and not ef.is_reversed_as_of
           ), 0::numeric) as opening_advance_num,
           coalesce(sum(ef.amount_minor::numeric) filter (
             where ef.is_in_window
               and (
                 (ef.entry_type in ('DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE') and not ef.is_reversed_as_of)
                 or (ef.entry_type = 'REVERSAL' and ef.balance_delta_minor > 0 and ef.orig_is_before_window)
               )
           ), 0::numeric) as obligations_num,
           coalesce(sum(ef.amount_minor::numeric) filter (
             where ef.is_in_window
               and (
                 (ef.entry_type in ('PAYMENT_RECORDED', 'ADJUSTMENT_DECREASE') and not ef.is_reversed_as_of)
                 or (ef.entry_type = 'REVERSAL' and ef.balance_delta_minor < 0 and ef.orig_is_before_window)
               )
           ), 0::numeric) as paid_num,
           coalesce(sum(ef.amount_minor::numeric) filter (
             where ef.is_in_window
               and ef.entry_type = 'ADVANCE_RECORDED'
               and not ef.is_reversed_as_of
           ), 0::numeric) as advanced_num,
           coalesce(sum(ef.amount_minor::numeric) filter (
             where ef.is_in_window
               and ef.entry_type = 'ADVANCE_OFFSET_RECORDED'
               and not ef.is_reversed_as_of
           ), 0::numeric) as advance_offset_num,
           coalesce(sum(ef.balance_delta_minor::numeric) filter (
             where ef.is_in_window
           ), 0::numeric) as net_change_num,
           coalesce(sum(ef.balance_delta_minor::numeric) filter (
             where ef.is_up_to_end
           ), 0::numeric) as closing_num,
           coalesce(sum(ef.balance_delta_minor::numeric), 0::numeric) as current_num,
           count(ef.entry_id) filter (
             where ef.is_in_window
           )::integer as in_month_entry_count,
           count(ef.entry_id)::integer as total_entry_count,
           coalesce(max(bo.overdue_payable_num), 0::numeric) as overdue_payable_num,
           coalesce(max(bo.overdue_entry_count), 0)::integer as overdue_entry_count
      from candidate_books cb
      join public.direct_entry_projects p on p.project_id = cb.project_id
      join filtered_catalog fc
        on fc.partner_kind = cb.partner_kind
       and fc.partner_id = cb.partner_id
      left join active_assignments aa on aa.project_id = cb.project_id
      left join entry_flags ef
        on ef.project_id = cb.project_id
       and ef.responsible_accountant_user_id = cb.accountant_user_id
       and ef.partner_kind = cb.partner_kind
       and ef.partner_id = cb.partner_id
       and ef.contract_type = cb.contract_type
      left join book_overdue bo
        on bo.project_id = cb.project_id
       and bo.accountant_user_id = cb.accountant_user_id
       and bo.partner_kind = cb.partner_kind
       and bo.partner_id = cb.partner_id
       and bo.contract_type = cb.contract_type
     group by cb.project_id, p.display_name, p.active,
              cb.accountant_user_id, aa.accountant_user_id,
              cb.partner_kind, cb.partner_id, fc.display_name, fc.active, fc.tax_type,
              cb.contract_type
  ),
  book_metrics_enriched as (
    select bm.*,
           (bm.paid_num + bm.advanced_num) as paid_and_advanced_num,
           greatest(bm.closing_num, 0::numeric) as closing_payable_num,
           greatest(-bm.closing_num, 0::numeric) as closing_advance_num,
           greatest(bm.before_month_num + bm.opening_payable_num - bm.opening_advance_num, 0::numeric) as opening_net_payable_num,
           greatest(-(bm.before_month_num + bm.opening_payable_num - bm.opening_advance_num), 0::numeric) as opening_net_advance_num
      from book_metrics bm
  ),
  pa_groups as (
    select bme.project_id,
           bme.project_display_name,
           bme.project_active,
           bme.accountant_user_id,
           bme.accountant_display_name,
           bme.is_currently_assigned,
           bme.contract_type,
           count(*)::integer as vendor_count,
           count(distinct (bme.partner_kind || '|' || bme.partner_id))::integer as partner_count,
           coalesce(sum(bme.obligations_num), 0::numeric) as obligations_num,
           coalesce(sum(bme.paid_num), 0::numeric) as paid_num,
           coalesce(sum(bme.advanced_num), 0::numeric) as advanced_num,
           coalesce(sum(bme.advance_offset_num), 0::numeric) as advance_offset_num,
           coalesce(sum(bme.paid_and_advanced_num), 0::numeric) as paid_and_advanced_num,
           coalesce(sum(bme.closing_payable_num), 0::numeric) as closing_payable_num,
           coalesce(sum(bme.closing_advance_num), 0::numeric) as closing_advance_num,
           coalesce(sum(bme.overdue_payable_num), 0::numeric) as overdue_payable_num,
           coalesce(sum(bme.overdue_entry_count), 0)::integer as overdue_entry_count,
           coalesce(sum(bme.in_month_entry_count), 0)::integer as in_month_entry_count
      from book_metrics_enriched bme
     group by bme.project_id, bme.project_display_name, bme.project_active,
              bme.accountant_user_id, bme.accountant_display_name, bme.is_currently_assigned,
              bme.contract_type
  ),
  proj_groups as (
    select bme.project_id,
           bme.project_display_name,
           bme.project_active,
           count(distinct (bme.partner_kind || '|' || bme.partner_id))::integer as partner_count,
           count(*)::integer as sub_ledger_count,
           coalesce(sum(bme.obligations_num), 0::numeric) as obligations_num,
           coalesce(sum(bme.paid_num), 0::numeric) as paid_num,
           coalesce(sum(bme.advanced_num), 0::numeric) as advanced_num,
           coalesce(sum(bme.advance_offset_num), 0::numeric) as advance_offset_num,
           coalesce(sum(bme.paid_and_advanced_num), 0::numeric) as paid_and_advanced_num,
           coalesce(sum(bme.closing_payable_num), 0::numeric) as closing_payable_num,
           coalesce(sum(bme.closing_advance_num), 0::numeric) as closing_advance_num,
           coalesce(sum(bme.overdue_payable_num), 0::numeric) as overdue_payable_num,
           coalesce(sum(bme.overdue_entry_count), 0)::integer as overdue_entry_count,
           coalesce(sum(bme.in_month_entry_count), 0)::integer as in_month_entry_count
      from book_metrics_enriched bme
     group by bme.project_id, bme.project_display_name, bme.project_active
  ),
  shared_adv_agg as (
    select m.partner_kind,
           coalesce(m.vendor_id, m.collaborator_id) as partner_id,
           fc.display_name,
           fc.tax_type,
           coalesce(sum(m.balance_delta_minor::numeric) filter (where m.effective_date < v_start), 0::numeric) as opening_num,
           coalesce(sum(m.amount_minor::numeric) filter (
             where m.effective_date >= v_start and m.effective_date <= v_end
               and (
                 (
                   m.movement_type = 'ADVANCE_FUNDED'
                   and not exists (
                     select 1 from public.vendor_finance_shared_advance_movements rm
                      where rm.reverses_movement_id = m.movement_id and rm.effective_date <= v_end
                   )
                 )
                 or (m.movement_type = 'REVERSAL' and m.balance_delta_minor > 0 and orig_m.effective_date < v_start)
               )
           ), 0::numeric) as funded_num,
           coalesce(sum(m.amount_minor::numeric) filter (
             where m.effective_date >= v_start and m.effective_date <= v_end
               and (
                 (
                   m.movement_type = 'VENDOR_REFUND_RECORDED'
                   and not exists (
                     select 1 from public.vendor_finance_shared_advance_movements rm
                      where rm.reverses_movement_id = m.movement_id and rm.effective_date <= v_end
                   )
                 )
                 or (m.movement_type = 'REVERSAL' and m.balance_delta_minor < 0 and orig_m.effective_date < v_start)
               )
           ), 0::numeric) as refunded_num,
           coalesce(sum(m.amount_minor::numeric) filter (
             where m.effective_date >= v_start and m.effective_date <= v_end
               and m.movement_type = 'PROJECT_OFFSET_APPLIED'
               and not exists (
                 select 1 from public.vendor_finance_shared_advance_movements rm
                  where rm.reverses_movement_id = m.movement_id and rm.effective_date <= v_end
               )
           ), 0::numeric) as offset_num,
           coalesce(sum(m.balance_delta_minor::numeric) filter (where m.effective_date <= v_end), 0::numeric) as closing_num
      from public.vendor_finance_shared_advance_movements m
      join filtered_catalog fc
        on fc.partner_kind = m.partner_kind
       and fc.partner_id = coalesce(m.vendor_id, m.collaborator_id)
      left join public.vendor_finance_shared_advance_movements orig_m
        on orig_m.movement_id = m.reverses_movement_id
     where v_can_view_shared
       and m.effective_date <= v_end
       and (
         (v_vis = 'ALL' and p_project_id is null and p_accountant_user_id is null)
         or exists (
           select 1
             from book_metrics_enriched bme_vis
            where bme_vis.partner_kind = m.partner_kind
              and bme_vis.partner_id = coalesce(m.vendor_id, m.collaborator_id)
         )
       )
     group by m.partner_kind, coalesce(m.vendor_id, m.collaborator_id), fc.display_name, fc.tax_type
  ),
  partner_groups as (
    select bme.partner_kind,
           bme.partner_id,
           bme.partner_display_name,
           bme.partner_tax_type,
           count(*)::integer as sub_ledger_count,
           coalesce(sum(bme.obligations_num), 0::numeric) as obligations_num,
           coalesce(sum(bme.paid_num), 0::numeric) as paid_num,
           coalesce(sum(bme.advanced_num), 0::numeric) as advanced_num,
           coalesce(sum(bme.advance_offset_num), 0::numeric) as advance_offset_num,
           coalesce(sum(bme.paid_and_advanced_num), 0::numeric) as paid_and_advanced_num,
           coalesce(sum(bme.closing_payable_num), 0::numeric) as closing_payable_num,
           coalesce(sum(bme.closing_advance_num), 0::numeric) as closing_advance_num,
           coalesce(sum(bme.overdue_payable_num), 0::numeric) as overdue_payable_num,
           coalesce(sum(bme.overdue_entry_count), 0)::integer as overdue_entry_count,
           coalesce(sum(bme.in_month_entry_count), 0)::integer as in_month_entry_count,
           coalesce(max(sa.closing_num), 0::numeric) as shared_advance_closing_num
      from book_metrics_enriched bme
      left join shared_adv_agg sa
        on sa.partner_kind = bme.partner_kind
       and sa.partner_id = bme.partner_id
     group by bme.partner_kind, bme.partner_id, bme.partner_display_name, bme.partner_tax_type
  )
  select pg_catalog.jsonb_build_object(
           'project_revenue_status', 'MISSING_CANONICAL_SOURCE',
           'project_revenue_minor', null,
           'project_accountant_book_count', (select count(*)::integer from pa_groups),
           'sub_ledger_count', (select count(*)::integer from book_metrics_enriched),
           'obligations_in_month_minor', pg_catalog.trunc(coalesce((select sum(obligations_num) from book_metrics_enriched), 0::numeric), 0)::text,
           'paid_in_month_minor', pg_catalog.trunc(coalesce((select sum(paid_num) from book_metrics_enriched), 0::numeric), 0)::text,
           'advanced_in_month_minor', pg_catalog.trunc(coalesce((select sum(advanced_num) from book_metrics_enriched), 0::numeric), 0)::text,
           'advance_offset_in_month_minor', pg_catalog.trunc(coalesce((select sum(advance_offset_num) from book_metrics_enriched), 0::numeric), 0)::text,
           'paid_and_advanced_in_month_minor', pg_catalog.trunc(coalesce((select sum(paid_and_advanced_num) from book_metrics_enriched), 0::numeric), 0)::text,
           'closing_payable_minor', pg_catalog.trunc(coalesce((select sum(closing_payable_num) from book_metrics_enriched), 0::numeric), 0)::text,
           'closing_advance_minor', pg_catalog.trunc(coalesce((select sum(closing_advance_num) from book_metrics_enriched), 0::numeric), 0)::text,
           'overdue_payable_minor', pg_catalog.trunc(coalesce((select sum(overdue_payable_num) from book_metrics_enriched), 0::numeric), 0)::text,
           'overdue_entry_count', coalesce((select sum(overdue_entry_count) from book_metrics_enriched), 0)::integer,
           'shared_advance_closing_minor', pg_catalog.trunc(coalesce((select sum(closing_num) from shared_adv_agg), 0::numeric), 0)::text
         ),
         coalesce(
           (
             select pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'project_id', pg.project_id,
                        'project_display_name', pg.project_display_name,
                        'project_active', pg.project_active,
                        'accountant_ref', pg.accountant_user_id,
                        'responsible_accountant_display_name', pg.accountant_display_name,
                        'is_currently_assigned', pg.is_currently_assigned,
                        'contract_type', pg.contract_type,
                        'project_revenue_status', 'MISSING_CANONICAL_SOURCE',
                        'project_revenue_minor', null,
                        'vendor_count', pg.vendor_count,
                        'partner_count', pg.partner_count,
                        'obligations_in_month_minor', pg_catalog.trunc(pg.obligations_num, 0)::text,
                        'paid_in_month_minor', pg_catalog.trunc(pg.paid_num, 0)::text,
                        'advanced_in_month_minor', pg_catalog.trunc(pg.advanced_num, 0)::text,
                        'advance_offset_in_month_minor', pg_catalog.trunc(pg.advance_offset_num, 0)::text,
                        'paid_and_advanced_in_month_minor', pg_catalog.trunc(pg.paid_and_advanced_num, 0)::text,
                        'closing_payable_minor', pg_catalog.trunc(pg.closing_payable_num, 0)::text,
                        'closing_advance_minor', pg_catalog.trunc(pg.closing_advance_num, 0)::text,
                        'overdue_payable_minor', pg_catalog.trunc(pg.overdue_payable_num, 0)::text,
                        'overdue_entry_count', pg.overdue_entry_count,
                        'in_month_entry_count', pg.in_month_entry_count
                      )
                      order by
                        (not pg.is_currently_assigned) asc,
                        pg_catalog.lower(pg.project_display_name) asc,
                        pg.project_id asc,
                        pg_catalog.lower(pg.accountant_display_name) asc,
                        case pg.contract_type
                          when 'SEASONAL' then 1
                          when 'OFFICIAL' then 2
                          else 3
                        end asc
                    )
               from pa_groups pg
           ),
           '[]'::jsonb
         ),
         coalesce(
           (
             select pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'project_id', pj.project_id,
                        'project_display_name', pj.project_display_name,
                        'project_active', pj.project_active,
                        'partner_count', pj.partner_count,
                        'sub_ledger_count', pj.sub_ledger_count,
                        'obligations_in_month_minor', pg_catalog.trunc(pj.obligations_num, 0)::text,
                        'paid_in_month_minor', pg_catalog.trunc(pj.paid_num, 0)::text,
                        'advanced_in_month_minor', pg_catalog.trunc(pj.advanced_num, 0)::text,
                        'advance_offset_in_month_minor', pg_catalog.trunc(pj.advance_offset_num, 0)::text,
                        'paid_and_advanced_in_month_minor', pg_catalog.trunc(pj.paid_and_advanced_num, 0)::text,
                        'closing_payable_minor', pg_catalog.trunc(pj.closing_payable_num, 0)::text,
                        'closing_advance_minor', pg_catalog.trunc(pj.closing_advance_num, 0)::text,
                        'overdue_payable_minor', pg_catalog.trunc(pj.overdue_payable_num, 0)::text,
                        'overdue_entry_count', pj.overdue_entry_count,
                        'in_month_entry_count', pj.in_month_entry_count
                      )
                      order by pg_catalog.lower(pj.project_display_name) asc, pj.project_id asc
                    )
               from proj_groups pj
           ),
           '[]'::jsonb
         ),
         coalesce(
           (
             select pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'partner_kind', pt.partner_kind,
                        'partner_id', pt.partner_id,
                        'display_name', pt.partner_display_name,
                        'tax_type', pt.partner_tax_type,
                        'sub_ledger_count', pt.sub_ledger_count,
                        'obligations_in_month_minor', pg_catalog.trunc(pt.obligations_num, 0)::text,
                        'paid_in_month_minor', pg_catalog.trunc(pt.paid_num, 0)::text,
                        'advanced_in_month_minor', pg_catalog.trunc(pt.advanced_num, 0)::text,
                        'advance_offset_in_month_minor', pg_catalog.trunc(pt.advance_offset_num, 0)::text,
                        'paid_and_advanced_in_month_minor', pg_catalog.trunc(pt.paid_and_advanced_num, 0)::text,
                        'closing_payable_minor', pg_catalog.trunc(pt.closing_payable_num, 0)::text,
                        'closing_advance_minor', pg_catalog.trunc(pt.closing_advance_num, 0)::text,
                        'shared_advance_closing_minor', pg_catalog.trunc(pt.shared_advance_closing_num, 0)::text,
                        'overdue_payable_minor', pg_catalog.trunc(pt.overdue_payable_num, 0)::text,
                        'overdue_entry_count', pt.overdue_entry_count,
                        'in_month_entry_count', pt.in_month_entry_count
                      )
                      order by pt.partner_kind asc, pg_catalog.lower(pt.partner_display_name) asc, pt.partner_id asc
                    )
               from partner_groups pt
           ),
           '[]'::jsonb
         ),
         coalesce(
           (
             select pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'project_id', r.project_id,
                        'project_display_name', r.project_display_name,
                        'project_active', r.project_active,
                        'accountant_ref', r.accountant_user_id,
                        'responsible_accountant_display_name', r.accountant_display_name,
                        'is_currently_assigned', r.is_currently_assigned,
                        'partner_kind', r.partner_kind,
                        'partner_id', r.partner_id,
                        'vendor_id', r.partner_id,
                        'vendor_display_name', r.partner_display_name,
                        'partner_display_name', r.partner_display_name,
                        'vendor_active', r.partner_active,
                        'partner_active', r.partner_active,
                        'tax_type', r.partner_tax_type,
                        'contract_type', r.contract_type,
                        'project_revenue_status', 'MISSING_CANONICAL_SOURCE',
                        'project_revenue_minor', null,
                        'balance_before_month_minor', pg_catalog.trunc(r.before_month_num, 0)::text,
                        'opening_payable_in_month_minor', pg_catalog.trunc(r.opening_payable_num, 0)::text,
                        'opening_advance_in_month_minor', pg_catalog.trunc(r.opening_advance_num, 0)::text,
                        'opening_payable_minor', pg_catalog.trunc(r.opening_net_payable_num, 0)::text,
                        'opening_advance_minor', pg_catalog.trunc(r.opening_net_advance_num, 0)::text,
                        'obligations_in_month_minor', pg_catalog.trunc(r.obligations_num, 0)::text,
                        'paid_in_month_minor', pg_catalog.trunc(r.paid_num, 0)::text,
                        'advanced_in_month_minor', pg_catalog.trunc(r.advanced_num, 0)::text,
                        'advance_offset_in_month_minor', pg_catalog.trunc(r.advance_offset_num, 0)::text,
                        'paid_and_advanced_in_month_minor', pg_catalog.trunc(r.paid_and_advanced_num, 0)::text,
                        'net_change_in_month_minor', pg_catalog.trunc(r.net_change_num, 0)::text,
                        'closing_balance_minor', pg_catalog.trunc(r.closing_num, 0)::text,
                        'closing_direction', case
                          when r.closing_num > 0 then 'PAYABLE'
                          when r.closing_num < 0 then 'ADVANCE'
                          else 'BALANCED'
                        end,
                        'closing_payable_minor', pg_catalog.trunc(r.closing_payable_num, 0)::text,
                        'closing_advance_minor', pg_catalog.trunc(r.closing_advance_num, 0)::text,
                        'overdue_payable_minor', pg_catalog.trunc(r.overdue_payable_num, 0)::text,
                        'overdue_entry_count', r.overdue_entry_count,
                        'current_balance_minor', pg_catalog.trunc(r.current_num, 0)::text,
                        'in_month_entry_count', r.in_month_entry_count,
                        'total_entry_count', r.total_entry_count
                      )
                      order by
                        (not r.is_currently_assigned) asc,
                        pg_catalog.lower(r.project_display_name) asc,
                        r.project_id asc,
                        pg_catalog.lower(r.accountant_display_name) asc,
                        case r.contract_type
                          when 'SEASONAL' then 1
                          when 'OFFICIAL' then 2
                          else 3
                        end asc,
                        pg_catalog.abs(r.closing_num) desc,
                        r.partner_kind asc,
                        pg_catalog.lower(r.partner_display_name) asc,
                        r.partner_id asc
                    )
               from book_metrics_enriched r
           ),
           '[]'::jsonb
         ),
         coalesce(
           (
             select pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'partner_kind', sa.partner_kind,
                        'partner_id', sa.partner_id,
                        'display_name', sa.display_name,
                        'tax_type', sa.tax_type,
                        'opening_balance_minor', pg_catalog.trunc(sa.opening_num, 0)::text,
                        'funded_in_period_minor', pg_catalog.trunc(sa.funded_num, 0)::text,
                        'refunded_in_period_minor', pg_catalog.trunc(sa.refunded_num, 0)::text,
                        'offset_in_period_minor', pg_catalog.trunc(sa.offset_num, 0)::text,
                        'closing_balance_minor', pg_catalog.trunc(sa.closing_num, 0)::text
                      )
                      order by sa.partner_kind asc, pg_catalog.lower(sa.display_name) asc, sa.partner_id asc
                    )
               from shared_adv_agg sa
           ),
           '[]'::jsonb
         )
    into v_totals, v_project_acct_summaries, v_project_summaries, v_partner_summaries, v_rows, v_shared_advance_rows;

  if v_vis = 'ALL'
     and p_project_id is null
     and p_accountant_user_id is null
     and p_contract_type in ('all', 'UNCLASSIFIED') then
    with partner_catalog as (
      select 'VENDOR'::text as partner_kind, v.vendor_id as partner_id, v.tax_type
        from public.vendors v
       where v.vendor_id <> '__system_vendor__'
         and v_partner_kind in ('ALL', 'VENDOR')
      union all
      select 'COLLABORATOR'::text as partner_kind, c.collaborator_id as partner_id, c.tax_type
        from public.collaborators c
       where c.collaborator_id <> '__system_vendor__'
         and v_partner_kind in ('ALL', 'COLLABORATOR')
    ),
    filtered_catalog as (
      select pc.partner_kind, pc.partner_id
        from partner_catalog pc
       where (v_partner_filter is null or pc.partner_id = v_partner_filter)
         and (
           v_tax_type = 'all'
           or (v_tax_type = 'UNCLASSIFIED' and pc.tax_type is null)
           or pc.tax_type = v_tax_type
         )
    ),
    legacy_probe as (
      select distinct e.partner_kind, coalesce(e.vendor_id, e.collaborator_id) as partner_id
        from public.vendor_finance_entries e
        join filtered_catalog fc
          on fc.partner_kind = e.partner_kind
         and fc.partner_id = coalesce(e.vendor_id, e.collaborator_id)
       where e.ledger_scope = 'LEGACY_UNALLOCATED'
       limit 10001
    )
    select pg_catalog.count(*)::integer
      into v_probe_count
      from legacy_probe;

    if v_probe_count > 10000 then
      raise exception 'ROW_LIMIT_EXCEEDED' using errcode = '22023';
    end if;

    with partner_catalog as (
      select 'VENDOR'::text as partner_kind,
             v.vendor_id as partner_id,
             v.display_name,
             v.active,
             v.tax_type
        from public.vendors v
       where v.vendor_id <> '__system_vendor__'
         and v_partner_kind in ('ALL', 'VENDOR')
      union all
      select 'COLLABORATOR'::text as partner_kind,
             c.collaborator_id as partner_id,
             c.display_name,
             c.active,
             c.tax_type
        from public.collaborators c
       where c.collaborator_id <> '__system_vendor__'
         and v_partner_kind in ('ALL', 'COLLABORATOR')
    ),
    filtered_catalog as (
      select pc.*
        from partner_catalog pc
       where (v_partner_filter is null or pc.partner_id = v_partner_filter)
         and (
           v_tax_type = 'all'
           or (v_tax_type = 'UNCLASSIFIED' and pc.tax_type is null)
           or pc.tax_type = v_tax_type
         )
    ),
    legacy_flags as (
      select e.*,
             coalesce(e.vendor_id, e.collaborator_id) as partner_id,
             orig.effective_date as orig_effective_date,
             (
               case when p_period_id is not null then
                 ((e.period_id is not null and ep.end_date < v_start) or (e.period_id is null and e.effective_date < v_start))
               else e.effective_date < v_start
               end
             ) as is_before_window,
             (
               case when p_period_id is not null then
                 ((e.period_id = p_period_id) or (e.period_id is null and e.effective_date >= v_start and e.effective_date <= v_end))
               else (e.effective_date >= v_start and e.effective_date <= v_end)
               end
             ) as is_in_window,
             (
               case when p_period_id is not null then
                 ((e.period_id is not null and ep.end_date <= v_end) or (e.period_id is null and e.effective_date <= v_end))
               else e.effective_date <= v_end
               end
             ) as is_up_to_end,
             (
               case when p_period_id is not null then
                 ((orig.period_id is not null and orig_ep.end_date < v_start) or (orig.period_id is null and orig.effective_date < v_start))
               else orig.effective_date < v_start
               end
             ) as orig_is_before_window,
             exists (
               select 1
                 from public.vendor_finance_entries rev
                 left join public.finance_accounting_periods rep
                   on rep.period_id = rev.period_id
                where rev.reverses_entry_id = e.entry_id
                  and (
                    case when p_period_id is not null then
                      ((rev.period_id is not null and rep.end_date <= v_end) or (rev.period_id is null and rev.effective_date <= v_end))
                    else rev.effective_date <= v_end
                    end
                  )
             ) as is_reversed_as_of
        from public.vendor_finance_entries e
        join filtered_catalog fc
          on fc.partner_kind = e.partner_kind
         and fc.partner_id = coalesce(e.vendor_id, e.collaborator_id)
        left join public.finance_accounting_periods ep
          on ep.period_id = e.period_id
        left join public.vendor_finance_entries orig
          on orig.entry_id = e.reverses_entry_id
        left join public.finance_accounting_periods orig_ep
          on orig_ep.period_id = orig.period_id
       where e.ledger_scope = 'LEGACY_UNALLOCATED'
    ),
    legacy_active as (
      select lf.*
        from legacy_flags lf
       where lf.is_up_to_end
         and lf.entry_type <> 'REVERSAL'
         and not lf.is_reversed_as_of
    ),
    legacy_reductions as (
      select la.partner_kind,
             la.partner_id,
             coalesce(sum(la.amount_minor::numeric) filter (where la.balance_delta_minor < 0), 0::numeric) as total_reduction_num
        from legacy_active la
       group by la.partner_kind, la.partner_id
    ),
    legacy_fifo as (
      select la.partner_kind,
             la.partner_id,
             la.due_date,
             (
               la.amount_minor::numeric - greatest(
                 0::numeric,
                 least(
                   la.amount_minor::numeric,
                   coalesce(lr.total_reduction_num, 0::numeric) - (
                     sum(la.amount_minor::numeric) over (
                       partition by la.partner_kind, la.partner_id
                       order by la.effective_date asc, la.vendor_sequence asc
                       rows between unbounded preceding and current row
                     ) - la.amount_minor::numeric
                   )
                 )
               )
             ) as remaining_payable_num
        from legacy_active la
        left join legacy_reductions lr
          on lr.partner_kind = la.partner_kind
         and lr.partner_id = la.partner_id
       where la.balance_delta_minor > 0
    ),
    legacy_overdue as (
      select lfi.partner_kind,
             lfi.partner_id,
             coalesce(sum(lfi.remaining_payable_num) filter (
               where lfi.remaining_payable_num > 0 and lfi.due_date is not null and lfi.due_date < v_end
             ), 0::numeric) as overdue_payable_num,
             count(*) filter (
               where lfi.remaining_payable_num > 0 and lfi.due_date is not null and lfi.due_date < v_end
             )::integer as overdue_entry_count
        from legacy_fifo lfi
       group by lfi.partner_kind, lfi.partner_id
    ),
    legacy_books as (
      select lf.partner_kind,
             lf.partner_id,
             fc.display_name as partner_display_name,
             fc.active as partner_active,
             fc.tax_type as partner_tax_type,
             coalesce(sum(lf.balance_delta_minor::numeric) filter (where lf.is_before_window), 0::numeric) as before_month_num,
             coalesce(sum(lf.amount_minor::numeric) filter (
               where lf.is_in_window
                 and (
                   (lf.entry_type in ('DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE') and not lf.is_reversed_as_of)
                   or (lf.entry_type = 'REVERSAL' and lf.balance_delta_minor > 0 and lf.orig_is_before_window)
                 )
             ), 0::numeric) as obligations_num,
             coalesce(sum(lf.amount_minor::numeric) filter (
               where lf.is_in_window
                 and (
                   (lf.entry_type in ('PAYMENT_RECORDED', 'ADVANCE_RECORDED', 'ADJUSTMENT_DECREASE') and not lf.is_reversed_as_of)
                   or (lf.entry_type = 'REVERSAL' and lf.balance_delta_minor < 0 and lf.orig_is_before_window)
                 )
             ), 0::numeric) as paid_and_advanced_num,
             coalesce(sum(lf.balance_delta_minor::numeric) filter (where lf.is_up_to_end), 0::numeric) as closing_num,
             count(*) filter (where lf.is_in_window)::integer as in_month_entry_count,
             coalesce(max(lo.overdue_payable_num), 0::numeric) as overdue_payable_num,
             coalesce(max(lo.overdue_entry_count), 0)::integer as overdue_entry_count
        from legacy_flags lf
        join filtered_catalog fc
          on fc.partner_kind = lf.partner_kind
         and fc.partner_id = lf.partner_id
        left join legacy_overdue lo
          on lo.partner_kind = lf.partner_kind
         and lo.partner_id = lf.partner_id
       group by lf.partner_kind, lf.partner_id, fc.display_name, fc.active, fc.tax_type
    )
    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'partner_kind', lb.partner_kind,
                 'partner_id', lb.partner_id,
                 'vendor_id', lb.partner_id,
                 'vendor_display_name', lb.partner_display_name,
                 'partner_display_name', lb.partner_display_name,
                 'vendor_active', lb.partner_active,
                 'partner_active', lb.partner_active,
                 'tax_type', lb.partner_tax_type,
                 'balance_before_month_minor', pg_catalog.trunc(lb.before_month_num, 0)::text,
                 'obligations_in_month_minor', pg_catalog.trunc(lb.obligations_num, 0)::text,
                 'paid_and_advanced_in_month_minor', pg_catalog.trunc(lb.paid_and_advanced_num, 0)::text,
                 'closing_balance_minor', pg_catalog.trunc(lb.closing_num, 0)::text,
                 'closing_direction', case
                   when lb.closing_num > 0 then 'PAYABLE'
                   when lb.closing_num < 0 then 'ADVANCE'
                   else 'BALANCED'
                 end,
                 'overdue_payable_minor', pg_catalog.trunc(lb.overdue_payable_num, 0)::text,
                 'overdue_entry_count', lb.overdue_entry_count,
                 'in_month_entry_count', lb.in_month_entry_count
               )
               order by pg_catalog.abs(lb.closing_num) desc, lb.partner_kind asc, pg_catalog.lower(lb.partner_display_name) asc, lb.partner_id asc
             ),
             '[]'::jsonb
           )
      into v_legacy_rows
      from legacy_books lb;
  end if;

  return pg_catalog.jsonb_build_object(
    'authorization_date', v_auth->>'authorization_date',
    'allowed_actions', pg_catalog.jsonb_build_object(
      'visibility_scope', v_vis,
      'can_view', true,
      'can_record', coalesce((v_auth->>'can_record')::boolean, false),
      'can_reconcile', coalesce((v_auth->>'can_reconcile')::boolean, false),
      'can_manage_project_assignments', coalesce((v_auth->>'can_manage_project_assignments')::boolean, false),
      'can_manage_periods', coalesce((v_auth->>'can_manage_periods')::boolean, false),
      'can_view_shared_advance', v_can_view_shared,
      'can_fund_vendor_advance', coalesce((v_auth->>'can_fund_vendor_advance')::boolean, false),
      'can_record_vendor_refund', coalesce((v_auth->>'can_record_vendor_refund')::boolean, false),
      'can_apply_vendor_advance', coalesce((v_auth->>'can_apply_vendor_advance')::boolean, false),
      'active_assigned_project_count', coalesce((v_auth->>'active_assigned_project_count')::integer, 0)
    ),
    'period', v_window,
    'filters', pg_catalog.jsonb_build_object(
      'month', p_month,
      'period_id', p_period_id,
      'from_date', v_start::text,
      'to_date', v_end::text,
      'project_id', p_project_id,
      'accountant_ref', p_accountant_user_id,
      'vendor_id', v_partner_filter,
      'partner_id', v_partner_filter,
      'partner_kind', v_partner_kind,
      'tax_type', v_tax_type,
      'contract_type', p_contract_type,
      'group_by', v_group_by
    ),
    'totals', v_totals,
    'project_accountant_summaries', v_project_acct_summaries,
    'project_summaries', v_project_summaries,
    'partner_summaries', v_partner_summaries,
    'rows', v_rows,
    'legacy_unallocated_rows', v_legacy_rows,
    'shared_advance_rows', v_shared_advance_rows
  );
end;
$function$;

revoke all on function public.vendor_finance_get_monthly_report(uuid, uuid, text, text, uuid, text, text, text, text, text, uuid, date, date, text)
  from public, anon, authenticated, service_role;
grant execute on function public.vendor_finance_get_monthly_report(uuid, uuid, text, text, uuid, text, text, text, text, text, uuid, date, date, text)
  to service_role;

-- 6.2 SEC-13: vendor_finance_list_shared_advance_movements
--     Enforce vendor_finance_get_vendor partner visibility gate for PROJECT_SCOPED.
create or replace function public.vendor_finance_list_shared_advance_movements(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_vendor_id text default null,
  p_before_sequence bigint default null,
  p_movement_type text default null,
  p_page_size integer default 25,
  p_partner_kind text default 'VENDOR',
  p_partner_id text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth jsonb;
  v_vis text;
  v_today date;
  v_partner_kind text := public.vendor_finance__internal_normalize_partner_kind(p_partner_kind, false);
  v_partner_id text := public.vendor_finance__internal_resolve_partner_id(p_partner_id, p_vendor_id);
  v_partner_active boolean := false;
  v_partner_tax_type text := null;
  v_shared_balance bigint := 0;
  v_shared_seq bigint := 0;
  v_movements jsonb := '[]'::jsonb;
  v_has_more boolean := false;
  v_next_before_sequence bigint := null;
begin
  v_auth := public.vendor_finance__internal_assert_authority(p_auth_subject, p_app_user_id, 'shared_advance_view');
  v_vis := v_auth->>'visibility_scope';
  v_today := (v_auth->>'authorization_date')::date;

  if p_page_size is null or p_page_size < 1 or p_page_size > 100
     or (p_before_sequence is not null and p_before_sequence < 1) then
    raise exception 'VENDOR_FINANCE_QUERY_INVALID'
      using errcode = '22023';
  end if;

  if p_movement_type is not null and p_movement_type not in (
    'ADVANCE_FUNDED',
    'VENDOR_REFUND_RECORDED',
    'PROJECT_OFFSET_APPLIED',
    'REVERSAL'
  ) then
    raise exception 'VENDOR_FINANCE_SHARED_ADVANCE_MOVEMENT_TYPE_INVALID'
      using errcode = '22023';
  end if;

  if v_partner_kind = 'VENDOR' then
    select v.active, v.tax_type
      into v_partner_active, v_partner_tax_type
      from public.vendors v
     where v.vendor_id = v_partner_id and v.vendor_id <> '__system_vendor__';
  else
    select c.active, c.tax_type
      into v_partner_active, v_partner_tax_type
      from public.collaborators c
     where c.collaborator_id = v_partner_id and c.collaborator_id <> '__system_vendor__';
  end if;

  if not found then
    raise exception 'VENDOR_FINANCE_VENDOR_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  if v_vis = 'PROJECT_SCOPED' then
    if not (
      (
        coalesce(v_partner_active, false) = true
        and exists (
          select 1
            from public.direct_entry_projects p
            join public.vendor_finance_project_accountants pa
              on pa.project_id = p.project_id
           where p.active = true
             and pa.accountant_user_id = p_app_user_id
             and pa.valid_from <= v_today
             and (pa.valid_to is null or pa.valid_to > v_today)
             and (pa.valid_to is null or pa.valid_to > pa.valid_from)
             and public.org_department__internal_has_active_membership(pa.accountant_user_id, 'ACCOUNTING', v_today)
        )
      )
      or exists (
        select 1
          from public.vendor_finance_entries e
         where e.partner_kind = v_partner_kind
           and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id
           and e.ledger_scope = 'PROJECT_ACCOUNTANT'
           and e.responsible_accountant_user_id = p_app_user_id
      )
      or exists (
        select 1
          from public.vendor_finance_reconciliations r
         where r.partner_kind = v_partner_kind
           and coalesce(r.vendor_id, r.collaborator_id) = v_partner_id
           and r.ledger_scope = 'PROJECT_ACCOUNTANT'
           and r.responsible_accountant_user_id = p_app_user_id
      )
    ) then
      raise exception 'VENDOR_FINANCE_PROJECT_ACCESS_DENIED'
        using errcode = '42501';
    end if;
  end if;

  select coalesce(m.balance_after_minor, 0)::bigint,
         coalesce(m.vendor_advance_sequence, 0)::bigint
    into v_shared_balance, v_shared_seq
    from public.vendor_finance_shared_advance_movements m
   where m.partner_kind = v_partner_kind
     and coalesce(m.vendor_id, m.collaborator_id) = v_partner_id
   order by m.vendor_advance_sequence desc
   limit 1;

  if not found then
    v_shared_balance := 0;
    v_shared_seq := 0;
  end if;

  with fetched as (
    select m as movement_row,
           m.movement_cursor_seq,
           pg_catalog.row_number() over (order by m.movement_cursor_seq desc) as rn
      from public.vendor_finance_shared_advance_movements m
     where m.partner_kind = v_partner_kind
       and coalesce(m.vendor_id, m.collaborator_id) = v_partner_id
       and (p_before_sequence is null or m.movement_cursor_seq < p_before_sequence)
       and (p_movement_type is null or m.movement_type = p_movement_type)
     order by m.movement_cursor_seq desc
     limit (p_page_size + 1)
  )
  select exists (select 1 from fetched where rn > p_page_size),
         (select min(movement_cursor_seq) from fetched where rn <= p_page_size),
         coalesce(
           (
             select pg_catalog.jsonb_agg(
                      public.vendor_finance__internal_shared_advance_movement_projection(f.movement_row, v_auth)
                      order by f.movement_cursor_seq desc
                    )
               from fetched f
              where f.rn <= p_page_size
           ),
           '[]'::jsonb
         )
    into v_has_more, v_next_before_sequence, v_movements;

  if not v_has_more then
    v_next_before_sequence := null;
  end if;

  return pg_catalog.jsonb_build_object(
    'authorization_date', v_auth->>'authorization_date',
    'partner_kind', v_partner_kind,
    'partner_id', v_partner_id,
    'vendor_id', v_partner_id,
    'tax_type', v_partner_tax_type,
    'shared_advance_balance_minor', v_shared_balance::text,
    'shared_advance_latest_sequence', v_shared_seq,
    'page_size', p_page_size,
    'has_more', coalesce(v_has_more, false),
    'next_before_sequence', v_next_before_sequence,
    'movements', v_movements
  );
end;
$function$;

revoke all on function public.vendor_finance_list_shared_advance_movements(uuid, uuid, text, bigint, text, integer, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.vendor_finance_list_shared_advance_movements(uuid, uuid, text, bigint, text, integer, text, text)
  to service_role;

-- 6.3 SEC-21: direct_entry_offboarding_report_export 10,000 row cap
create or replace function public.direct_entry_offboarding_report_export(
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
  v_auth jsonb;
  v_scope text;
  v_team_id uuid;
  v_probe_count integer := 0;
  v_items jsonb;
begin
  v_auth := public.direct_entry_offboarding_authority(p_auth_subject, p_app_user_id);
  if (v_auth->>'can_export')::boolean is not true then
    raise exception 'offboarding report export denied' using errcode = '42501';
  end if;
  v_scope := v_auth->>'scope';
  v_team_id := (v_auth->>'team_id')::uuid;

  select pg_catalog.count(*)::integer
    into v_probe_count
    from (
      select 1
        from public.direct_entry_offboarding_rows(
          p_auth_subject, p_app_user_id, v_scope, v_team_id, true
        ) r
       limit 10001
    ) probe;

  if v_probe_count > 10000 then
    raise exception 'ROW_LIMIT_EXCEEDED' using errcode = '22023';
  end if;

  select coalesce(jsonb_agg(
           jsonb_build_object(
             'employee_code', r.employee_code,
             'display_name', r.display_name,
             'project_id', r.project_id,
             'project_display', r.project_display,
             'recruiter_id', r.recruiter_id,
             'recruiter_display', r.recruiter_display,
             'off_effective_date', pg_catalog.to_char(r.off_effective_date, 'YYYY-MM-DD'),
             'days_since_off', r.days_since_off,
             'phone', r.phone
           )
           order by r.off_effective_date asc, r.employee_code asc), '[]'::jsonb)
    into v_items
    from public.direct_entry_offboarding_rows(
      p_auth_subject, p_app_user_id, v_scope, v_team_id, true
    ) r;

  return jsonb_build_object(
    'authorization_date', public.direct_entry_authorization_date(),
    'items', v_items
  );
end;
$function$;

revoke all on function public.direct_entry_offboarding_report_export(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_offboarding_report_export(uuid, uuid)
  to service_role;

-- =============================================================================
-- SECTION 7: Work Reports Group Delegation & Existence/Actor Guards (SEC-17, 26)
-- =============================================================================

-- 7.1 SEC-26: work_report__internal_assert_read_actor excludes partner/worker/non-employee
create or replace function public.work_report__internal_assert_read_actor(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_capability text default null::text
)
returns void
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
begin
  if p_auth_subject is null or p_app_user_id is null then
    raise exception 'WORK_REPORT_ACTOR_DENIED' using errcode = '42501';
  end if;

  if public.partner__internal_is_partner_app_user(p_app_user_id)
     or public.worker_account__internal_is_worker_app_user(p_app_user_id) then
    raise exception 'WORK_REPORT_ACTOR_DENIED' using errcode = '42501';
  end if;

  if not exists (
    select 1
      from public.direct_entry_app_users u
     where u.app_user_id = p_app_user_id
       and u.auth_subject = p_auth_subject
       and u.enabled
       and not public.attendance__internal_is_non_employee_account(p_app_user_id, pg_catalog.clock_timestamp())
  ) then
    raise exception 'WORK_REPORT_ACTOR_DENIED' using errcode = '42501';
  end if;

  if p_capability is not null
     and not public.work_report__internal_has_read_capability(p_app_user_id, p_capability) then
    raise exception 'WORK_REPORT_CAPABILITY_DENIED' using errcode = '42501';
  end if;
end;
$function$;

revoke all on function public.work_report__internal_assert_read_actor(uuid, uuid, text)
  from public, anon, authenticated, service_role;

-- 7.2 SEC-17: work_report_update_group enforces template-scoped assign authority
--     across every current ACTIVE/PAUSED GROUP assignment referencing p_group_id.
create or replace function public.work_report_update_group(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_group_id uuid,
  p_expected_version integer,
  p_display_name text,
  p_description text,
  p_member_user_ids uuid[],
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_group public.work_report_groups%rowtype;
  v_name text;
  v_description text;
  v_distinct_count integer;
  v_scope text;
  v_request_hash text;
  v_prior jsonb;
  v_result jsonb;
  v_lock_user_ids uuid[];
  v_lock_person_ids uuid[];
  v_lock_recruiter_ids uuid[];
begin
  perform public.work_report_assert_actor(p_auth_subject, p_app_user_id, null);
  if not public.work_report__internal_has_any_capability_authority(p_app_user_id, 'report_assign') then
    raise exception 'WORK_REPORT_CAPABILITY_DENIED' using errcode = '42501';
  end if;

  v_name := pg_catalog.btrim(coalesce(p_display_name, ''));
  v_description := case
    when p_description is null then null
    else nullif(pg_catalog.btrim(p_description), '')
  end;

  if p_group_id is null
     or p_expected_version is null or p_expected_version < 1
     or pg_catalog.length(v_name) not between 1 and 160
     or (v_description is not null and pg_catalog.length(v_description) > 1000)
     or pg_catalog.length(coalesce(p_idempotency_key, '')) not between 1 and 128
     or coalesce(cardinality(p_member_user_ids), 0) < 1
     or exists (select 1 from unnest(p_member_user_ids) as x(uid) where x.uid is null) then
    raise exception 'WORK_REPORT_GROUP_INVALID' using errcode = '22023';
  end if;

  select count(distinct x.uid)::integer
    into v_distinct_count
    from unnest(p_member_user_ids) as x(uid);
  if v_distinct_count <> cardinality(p_member_user_ids) then
    raise exception 'WORK_REPORT_GROUP_INVALID' using errcode = '22023';
  end if;

  select coalesce(pg_catalog.array_agg(distinct uid order by uid asc), array[p_app_user_id])
    into v_lock_user_ids
    from (
      select p_app_user_id as uid
      union all
      select d.grantor_user_id as uid
        from public.work_report_delegations d
       where d.delegate_app_user_id = p_app_user_id
         and d.capability = 'report_assign'
         and d.state = 'ACTIVE'
         and d.is_current
      union all
      select gm.member_user_id as uid
        from public.work_report_group_members gm
       where gm.group_id = p_group_id
      union all
      select x.uid
        from unnest(p_member_user_ids) as x(uid)
    ) u_ids
   where uid is not null;

  select pg_catalog.array_agg(distinct l.person_id order by l.person_id asc)
    into v_lock_person_ids
    from public.organization_account_person_links l
   where l.app_user_id = any(v_lock_user_ids)
     and l.ended_at is null;

  if coalesce(pg_catalog.cardinality(v_lock_person_ids), 0) > 0 then
    perform op.person_id
      from public.organization_persons op
     where op.person_id = any(v_lock_person_ids)
     order by op.person_id asc
     for share;
  end if;

  perform u.app_user_id
    from public.direct_entry_app_users u
   where u.app_user_id = any(v_lock_user_ids)
   order by u.app_user_id asc
   for share;

  select pg_catalog.array_agg(distinct l.recruiter_id order by l.recruiter_id asc)
    into v_lock_recruiter_ids
    from public.direct_entry_app_user_recruiter_links l
   where l.app_user_id = any(v_lock_user_ids)
     and l.verified
     and l.is_current;

  if coalesce(pg_catalog.cardinality(v_lock_recruiter_ids), 0) > 0 then
    perform r.recruiter_id
      from public.recruiters r
     where r.recruiter_id = any(v_lock_recruiter_ids)
     order by r.recruiter_id asc
     for share;
  end if;

  perform public.work_report_assert_actor(p_auth_subject, p_app_user_id, null);
  if not public.work_report__internal_has_any_capability_authority(p_app_user_id, 'report_assign') then
    raise exception 'WORK_REPORT_CAPABILITY_DENIED' using errcode = '42501';
  end if;

  select *
    into v_group
    from public.work_report_groups g
   where g.group_id = p_group_id
     for update;

  if not found then
    raise exception 'WORK_REPORT_GROUP_NOT_FOUND' using errcode = 'P0002';
  end if;

  perform d.delegation_id
    from public.work_report_delegations d
   where d.delegate_app_user_id = p_app_user_id
     and d.capability = 'report_assign'
     and d.state = 'ACTIVE'
     and d.is_current
   order by d.delegation_id asc
   for share;

  if exists (
    select 1
      from public.work_report_group_members gm
     where gm.group_id = p_group_id
       and not public.work_report__internal_actor_can_assign_member(p_app_user_id, gm.member_user_id, null)
  ) then
    raise exception 'WORK_REPORT_SCOPE_DENIED' using errcode = '42501';
  end if;

  if exists (
    select 1
      from unnest(p_member_user_ids) as x(uid)
     where not public.work_report__internal_actor_can_assign_member(p_app_user_id, x.uid, null)
  ) then
    raise exception 'WORK_REPORT_SCOPE_DENIED' using errcode = '42501';
  end if;

  -- SEC-17: Enforce template-scoped assign authority across every active/paused GROUP assignment
  if exists (
    select 1
      from public.work_report_assignments a
      join public.work_report_group_members gm
        on gm.group_id = p_group_id
     where a.target_kind = 'GROUP'
       and a.target_group_id = p_group_id
       and a.is_current
       and a.state in ('ACTIVE', 'PAUSED')
       and not public.work_report__internal_actor_can_assign_member(
         p_app_user_id, gm.member_user_id, a.template_id
       )
  ) or exists (
    select 1
      from public.work_report_assignments a
      cross join unnest(p_member_user_ids) as x(uid)
     where a.target_kind = 'GROUP'
       and a.target_group_id = p_group_id
       and a.is_current
       and a.state in ('ACTIVE', 'PAUSED')
       and not public.work_report__internal_actor_can_assign_member(
         p_app_user_id, x.uid, a.template_id
       )
  ) then
    raise exception 'WORK_REPORT_SCOPE_DENIED' using errcode = '42501';
  end if;

  v_request_hash := public.direct_entry_payload_hash(jsonb_build_object(
    'group_id', p_group_id,
    'expected_version', p_expected_version,
    'display_name', v_name,
    'description', v_description,
    'member_user_ids', (
      select jsonb_agg(x.uid order by x.uid)
        from unnest(p_member_user_ids) as x(uid)
    )
  ));
  v_prior := public.direct_entry_idempotency_begin(
    p_app_user_id,
    'work_report_group_update',
    p_idempotency_key,
    v_request_hash
  );
  if v_prior is not null then
    return v_prior;
  end if;

  if v_group.version <> p_expected_version then
    raise exception 'WORK_REPORT_VERSION_CONFLICT' using errcode = 'PT409';
  end if;

  if exists (
    select 1
      from unnest(p_member_user_ids) as x(uid)
     where not public.work_report__internal_is_eligible_assignee(x.uid)
  ) then
    raise exception 'WORK_REPORT_GROUP_MEMBER_INELIGIBLE' using errcode = '22023';
  end if;

  update public.work_report_groups
     set display_name = v_name,
         description = v_description,
         updated_by_user_id = p_app_user_id,
         version = version + 1,
         updated_at = now()
   where group_id = p_group_id;

  delete from public.work_report_group_members gm
   where gm.group_id = p_group_id
     and not (gm.member_user_id = any(p_member_user_ids));

  insert into public.work_report_group_members (
    group_id,
    member_user_id,
    added_by_user_id
  )
  select p_group_id, x.uid, p_app_user_id
    from unnest(p_member_user_ids) as x(uid)
  on conflict (group_id, member_user_id) do nothing;

  v_scope := case
    when public.work_report__internal_has_direct_scope(p_app_user_id, 'report_assign', 'all', null)
      or exists (
        select 1
          from public.work_report_delegations d
         where d.delegate_app_user_id = p_app_user_id
           and d.capability = 'report_assign'
           and d.scope_kind = 'all'
           and public.work_report__internal_is_delegation_effective(d.delegation_id)
      ) then 'all'
    else 'team'
  end;

  insert into public.work_report_audit_events (
    action,
    actor_user_id,
    capability,
    scope_kind,
    outcome,
    metadata_json
  )
  values (
    'GROUP_UPDATE',
    p_app_user_id,
    'report_assign',
    v_scope,
    'APPLIED',
    jsonb_build_object(
      'group_id', p_group_id,
      'member_count', v_distinct_count,
      'version', p_expected_version + 1
    )
  );

  v_result := jsonb_build_object('group_id', p_group_id, 'version', p_expected_version + 1);
  perform public.direct_entry_idempotency_finish(
    p_app_user_id,
    'work_report_group_update',
    p_idempotency_key,
    v_result
  );
  return v_result;
end;
$$;

revoke all on function public.work_report_update_group(uuid, uuid, uuid, integer, text, text, uuid[], text)
  from public, anon, authenticated, service_role;
grant execute on function public.work_report_update_group(uuid, uuid, uuid, integer, text, text, uuid[], text)
  to service_role;

-- 7.3 SEC-17: work_report_set_group_active enforces template-scoped assign authority
--     across every current ACTIVE/PAUSED GROUP assignment referencing p_group_id.
create or replace function public.work_report_set_group_active(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_group_id uuid,
  p_expected_version integer,
  p_active boolean,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_group public.work_report_groups%rowtype;
  v_scope text;
  v_request_hash text;
  v_prior jsonb;
  v_result jsonb;
  v_lock_user_ids uuid[];
  v_lock_person_ids uuid[];
  v_lock_recruiter_ids uuid[];
begin
  perform public.work_report_assert_actor(p_auth_subject, p_app_user_id, null);
  if not public.work_report__internal_has_any_capability_authority(p_app_user_id, 'report_assign') then
    raise exception 'WORK_REPORT_CAPABILITY_DENIED' using errcode = '42501';
  end if;

  if p_group_id is null
     or p_expected_version is null or p_expected_version < 1
     or p_active is null
     or pg_catalog.length(coalesce(p_idempotency_key, '')) not between 1 and 128 then
    raise exception 'WORK_REPORT_GROUP_INVALID' using errcode = '22023';
  end if;

  select coalesce(pg_catalog.array_agg(distinct uid order by uid asc), array[p_app_user_id])
    into v_lock_user_ids
    from (
      select p_app_user_id as uid
      union all
      select d.grantor_user_id as uid
        from public.work_report_delegations d
       where d.delegate_app_user_id = p_app_user_id
         and d.capability = 'report_assign'
         and d.state = 'ACTIVE'
         and d.is_current
      union all
      select gm.member_user_id as uid
        from public.work_report_group_members gm
       where gm.group_id = p_group_id
    ) u_ids
   where uid is not null;

  select pg_catalog.array_agg(distinct l.person_id order by l.person_id asc)
    into v_lock_person_ids
    from public.organization_account_person_links l
   where l.app_user_id = any(v_lock_user_ids)
     and l.ended_at is null;

  if coalesce(pg_catalog.cardinality(v_lock_person_ids), 0) > 0 then
    perform op.person_id
      from public.organization_persons op
     where op.person_id = any(v_lock_person_ids)
     order by op.person_id asc
     for share;
  end if;

  perform u.app_user_id
    from public.direct_entry_app_users u
   where u.app_user_id = any(v_lock_user_ids)
   order by u.app_user_id asc
   for share;

  select pg_catalog.array_agg(distinct l.recruiter_id order by l.recruiter_id asc)
    into v_lock_recruiter_ids
    from public.direct_entry_app_user_recruiter_links l
   where l.app_user_id = any(v_lock_user_ids)
     and l.verified
     and l.is_current;

  if coalesce(pg_catalog.cardinality(v_lock_recruiter_ids), 0) > 0 then
    perform r.recruiter_id
      from public.recruiters r
     where r.recruiter_id = any(v_lock_recruiter_ids)
     order by r.recruiter_id asc
     for share;
  end if;

  perform public.work_report_assert_actor(p_auth_subject, p_app_user_id, null);
  if not public.work_report__internal_has_any_capability_authority(p_app_user_id, 'report_assign') then
    raise exception 'WORK_REPORT_CAPABILITY_DENIED' using errcode = '42501';
  end if;

  select *
    into v_group
    from public.work_report_groups g
   where g.group_id = p_group_id
     for update;

  if not found then
    raise exception 'WORK_REPORT_GROUP_NOT_FOUND' using errcode = 'P0002';
  end if;

  perform d.delegation_id
    from public.work_report_delegations d
   where d.delegate_app_user_id = p_app_user_id
     and d.capability = 'report_assign'
     and d.state = 'ACTIVE'
     and d.is_current
   order by d.delegation_id asc
   for share;

  if not exists (
    select 1
      from public.work_report_group_members gm0
     where gm0.group_id = p_group_id
  ) or exists (
    select 1
      from public.work_report_group_members gm
     where gm.group_id = p_group_id
       and not public.work_report__internal_actor_can_assign_member(p_app_user_id, gm.member_user_id, null)
  ) then
    raise exception 'WORK_REPORT_SCOPE_DENIED' using errcode = '42501';
  end if;

  -- SEC-17: Enforce template-scoped assign authority across every active/paused GROUP assignment
  if exists (
    select 1
      from public.work_report_assignments a
      join public.work_report_group_members gm
        on gm.group_id = p_group_id
     where a.target_kind = 'GROUP'
       and a.target_group_id = p_group_id
       and a.is_current
       and a.state in ('ACTIVE', 'PAUSED')
       and not public.work_report__internal_actor_can_assign_member(
         p_app_user_id, gm.member_user_id, a.template_id
       )
  ) then
    raise exception 'WORK_REPORT_SCOPE_DENIED' using errcode = '42501';
  end if;

  v_request_hash := public.direct_entry_payload_hash(jsonb_build_object(
    'group_id', p_group_id,
    'expected_version', p_expected_version,
    'active', p_active
  ));
  v_prior := public.direct_entry_idempotency_begin(
    p_app_user_id,
    'work_report_group_active',
    p_idempotency_key,
    v_request_hash
  );
  if v_prior is not null then
    return v_prior;
  end if;

  if v_group.version <> p_expected_version then
    raise exception 'WORK_REPORT_VERSION_CONFLICT' using errcode = 'PT409';
  end if;

  if p_active and not exists (
    select 1
      from public.work_report_group_members gm
     where gm.group_id = p_group_id
       and public.work_report__internal_is_eligible_assignee(gm.member_user_id)
  ) then
    raise exception 'WORK_REPORT_GROUP_MEMBER_INELIGIBLE' using errcode = '22023';
  end if;

  update public.work_report_groups
     set active = p_active,
         updated_by_user_id = p_app_user_id,
         version = version + 1,
         updated_at = now()
   where group_id = p_group_id;

  v_scope := case
    when public.work_report__internal_has_direct_scope(p_app_user_id, 'report_assign', 'all', null)
      or exists (
        select 1
          from public.work_report_delegations d
         where d.delegate_app_user_id = p_app_user_id
           and d.capability = 'report_assign'
           and d.scope_kind = 'all'
           and public.work_report__internal_is_delegation_effective(d.delegation_id)
      ) then 'all'
    else 'team'
  end;

  insert into public.work_report_audit_events (
    action,
    actor_user_id,
    capability,
    scope_kind,
    outcome,
    metadata_json
  )
  values (
    case when p_active then 'GROUP_ACTIVATE' else 'GROUP_DEACTIVATE' end,
    p_app_user_id,
    'report_assign',
    v_scope,
    'APPLIED',
    jsonb_build_object(
      'group_id', p_group_id,
      'active', p_active,
      'version', p_expected_version + 1
    )
  );

  v_result := jsonb_build_object(
    'group_id', p_group_id,
    'active', p_active,
    'version', p_expected_version + 1
  );
  perform public.direct_entry_idempotency_finish(
    p_app_user_id,
    'work_report_group_active',
    p_idempotency_key,
    v_result
  );
  return v_result;
end;
$$;

revoke all on function public.work_report_set_group_active(uuid, uuid, uuid, integer, boolean, text)
  from public, anon, authenticated, service_role;
grant execute on function public.work_report_set_group_active(uuid, uuid, uuid, integer, boolean, text)
  to service_role;

-- 7.4 SEC-26: work_report_get_assignment_detail checks capability authority BEFORE
--     table lookup so unauthorized callers receive uniform 42501 (no UUID existence oracle).
create or replace function public.work_report_get_assignment_detail(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_assignment_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_assignment public.work_report_assignments%rowtype;
  v_direct_all boolean;
  v_direct_team_ids uuid[];
  v_authorized boolean := false;
begin
  perform public.work_report__internal_assert_read_actor(p_auth_subject, p_app_user_id, null);

  v_direct_all := public.work_report__internal_has_read_scope(p_app_user_id, 'report_assign', 'all', null);
  v_direct_team_ids := public.work_report__internal_read_team_ids(p_app_user_id, 'report_assign');

  if not v_direct_all
     and coalesce(pg_catalog.cardinality(v_direct_team_ids), 0) = 0
     and not public.work_report__internal_has_any_capability_authority(p_app_user_id, 'report_assign') then
    raise exception 'WORK_REPORT_CAPABILITY_DENIED' using errcode = '42501';
  end if;

  if p_assignment_id is null then
    raise exception 'WORK_REPORT_ASSIGNMENT_NOT_FOUND' using errcode = 'P0002';
  end if;

  select *
    into v_assignment
    from public.work_report_assignments a
   where a.assignment_id = p_assignment_id;

  if not found then
    raise exception 'WORK_REPORT_ASSIGNMENT_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_authorized := (
    (v_assignment.target_kind = 'TEAM' and (
      v_direct_all
      or (v_assignment.target_team_id is not null and v_assignment.target_team_id = any(v_direct_team_ids))
      or exists (
        select 1
          from public.work_report__internal_resolve_capability_authority(
            p_app_user_id, 'report_assign', v_assignment.template_id, v_assignment.target_team_id
          )
      )
    )) or
    (v_assignment.target_kind = 'USER' and (
      v_direct_all
      or (
        public.work_report_current_team(v_assignment.target_user_id) is not null
        and public.work_report_current_team(v_assignment.target_user_id) = any(v_direct_team_ids)
      )
      or exists (
        select 1
          from public.work_report__internal_resolve_capability_authority(
            p_app_user_id, 'report_assign', v_assignment.template_id, public.work_report_current_team(v_assignment.target_user_id)
          )
      )
    )) or
    (v_assignment.target_kind = 'USER_SET'
      and exists (select 1 from public.work_report_assignment_targets x where x.assignment_id = v_assignment.assignment_id)
      and not exists (
        select 1
          from public.work_report_assignment_targets x
         where x.assignment_id = v_assignment.assignment_id
           and not coalesce(
             v_direct_all
             or (
               public.work_report_current_team(x.target_user_id) is not null
               and public.work_report_current_team(x.target_user_id) = any(v_direct_team_ids)
             )
             or exists (
               select 1
                 from public.work_report__internal_resolve_capability_authority(
                   p_app_user_id, 'report_assign', v_assignment.template_id, public.work_report_current_team(x.target_user_id)
                 )
             ),
             false
           )
      )
    ) or
    (v_assignment.target_kind = 'GROUP'
      and exists (select 1 from public.work_report_group_members gm where gm.group_id = v_assignment.target_group_id)
      and not exists (
        select 1
          from public.work_report_group_members gm
         where gm.group_id = v_assignment.target_group_id
           and not coalesce(
             v_direct_all
             or (
               public.work_report_current_team(gm.member_user_id) is not null
               and public.work_report_current_team(gm.member_user_id) = any(v_direct_team_ids)
             )
             or public.work_report__internal_actor_can_assign_member(
               p_app_user_id,
               gm.member_user_id,
               v_assignment.template_id
             ),
             false
           )
      )
    )
  );

  if not coalesce(v_authorized, false) then
    raise exception 'WORK_REPORT_SCOPE_DENIED' using errcode = '42501';
  end if;

  return jsonb_build_object(
    'assignment_id', v_assignment.assignment_id,
    'assignee_progress', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'obligation_id', latest_o.obligation_id,
          'assignee_app_user_id', latest_o.assignee_app_user_id,
          'assignee_display_name', latest_o.assignee_display_name,
          'period_key', latest_o.period_key,
          'period_start_date', latest_o.period_start_date,
          'period_end_date', latest_o.period_end_date,
          'due_at', latest_o.due_at,
          'reopened_until', latest_o.reopened_until,
          'obligation_status', latest_o.obligation_status,
          'submission_state', latest_o.submission_state,
          'is_overdue', latest_o.is_overdue,
          'submitted_at', latest_o.submitted_at,
          'version', latest_o.version
        )
        order by latest_o.assignee_display_name asc, latest_o.period_start_date desc, latest_o.obligation_id desc
      )
        from (
          select distinct on (o_row.assignee_app_user_id)
                 o_row.obligation_id,
                 o_row.assignee_app_user_id,
                 coalesce(
                   public.work_report__internal_user_display_name(o_row.assignee_app_user_id),
                   u_row.display_name,
                   o_row.assignee_app_user_id::text
                 ) as assignee_display_name,
                 o_row.period_key,
                 o_row.period_start_date,
                 o_row.period_end_date,
                 o_row.due_at,
                 o_row.reopened_until,
                 o_row.obligation_status,
                 coalesce(s_row.state, 'NOT_STARTED') as submission_state,
                 (
                   o_row.obligation_status = 'ACTIVE'
                   and coalesce(s_row.state, 'NOT_STARTED') in ('NOT_STARTED', 'DRAFT')
                   and now() > o_row.due_at
                   and coalesce(o_row.reopened_until < now(), true)
                 ) as is_overdue,
                 s_row.latest_submitted_at as submitted_at,
                 o_row.version
            from public.work_report_obligations o_row
            left join public.direct_entry_app_users u_row
              on u_row.app_user_id = o_row.assignee_app_user_id
            left join public.work_report_submissions s_row
              on s_row.obligation_id = o_row.obligation_id
           where o_row.assignment_id = v_assignment.assignment_id
           order by o_row.assignee_app_user_id, o_row.period_start_date desc, o_row.obligation_id desc
           limit 200
        ) latest_o
    ), '[]'::jsonb),
    'audit_history', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'event_id', recent_ae.audit_event_id,
          'action', recent_ae.action,
          'state', recent_ae.state,
          'actor_user_id', recent_ae.actor_user_id,
          'actor_display_name', recent_ae.actor_display_name,
          'created_at', recent_ae.created_at
        )
        order by recent_ae.created_at desc, recent_ae.audit_event_id desc
      )
        from (
          select ae.audit_event_id,
                 ae.action,
                 case
                   when ae.action = 'ASSIGNMENT_CREATE' then 'ACTIVE'
                   else coalesce(ae.metadata_json ->> 'state', v_assignment.state)
                 end as state,
                 ae.actor_user_id,
                 coalesce(
                   public.work_report__internal_user_display_name(ae.actor_user_id),
                   au.display_name,
                   ae.actor_user_id::text
                 ) as actor_display_name,
                 ae.created_at
            from public.work_report_audit_events ae
            left join public.direct_entry_app_users au
              on au.app_user_id = ae.actor_user_id
           where ae.template_id = v_assignment.template_id
             and ae.action in ('ASSIGNMENT_CREATE', 'ASSIGNMENT_STATE')
             and (ae.metadata_json ->> 'assignment_id') = v_assignment.assignment_id::text
           order by ae.created_at desc, ae.audit_event_id desc
           limit 25
        ) recent_ae
    ), '[]'::jsonb)
  );
end;
$function$;

revoke all on function public.work_report_get_assignment_detail(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.work_report_get_assignment_detail(uuid, uuid, uuid)
  to service_role;

-- 7.5 SEC-26: work_report_get_review_submission checks capability authority BEFORE
--     table lookup so unauthorized callers receive uniform 42501 (no UUID existence oracle).
create or replace function public.work_report_get_review_submission(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_obligation_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_as_of timestamptz := statement_timestamp();
  v_obligation public.work_report_obligations%rowtype;
  v_scope text;
  v_result jsonb;
begin
  perform public.work_report_assert_actor(p_auth_subject, p_app_user_id, null);

  if not public.work_report__internal_has_any_capability_authority(p_app_user_id, 'report_review', v_as_of) then
    raise exception 'WORK_REPORT_ACCESS_DENIED' using errcode = '42501';
  end if;

  select o.* into v_obligation
    from public.work_report_obligations o
   where o.obligation_id = p_obligation_id
      or exists (
        select 1 from public.work_report_submissions s
         where s.submission_id = p_obligation_id
           and s.obligation_id = o.obligation_id
      );
  if not found then
    raise exception 'WORK_REPORT_OBLIGATION_NOT_FOUND' using errcode = 'P0002';
  end if;

  select a.acting_scope_kind into v_scope
    from public.work_report__internal_resolve_capability_authority(
      p_app_user_id, 'report_review', v_obligation.template_id, v_obligation.snapshot_team_id, v_as_of
    ) a;
  if v_scope is null then
    raise exception 'WORK_REPORT_ACCESS_DENIED' using errcode = '42501';
  end if;

  if not exists (
    select 1
      from public.work_report_submissions s
     where s.obligation_id = v_obligation.obligation_id
       and s.current_revision_id is not null
  ) then
    raise exception 'WORK_REPORT_SUBMISSION_NOT_FOUND' using errcode = 'P0002';
  end if;

  select jsonb_build_object(
    'obligation', jsonb_build_object(
      'obligation_id', o.obligation_id,
      'assignment_id', o.assignment_id,
      'template_id', o.template_id,
      'template_version_id', o.template_version_id,
      'assignee_app_user_id', o.assignee_app_user_id,
      'assignee_display_name', coalesce(public.work_report__internal_user_display_name(u.app_user_id), u.display_name),
      'snapshot_team_id', o.snapshot_team_id,
      'snapshot_team_code', o.snapshot_team_code,
      'snapshot_team_display_name', o.snapshot_team_display_name,
      'team_display_name', coalesce(o.snapshot_team_display_name, tm.display_name, o.snapshot_team_code, tm.code),
      'period_type', o.period_type,
      'period_key', o.period_key,
      'period_start_date', o.period_start_date,
      'period_end_date', o.period_end_date,
      'due_at', o.due_at,
      'is_mandatory', o.is_mandatory,
      'obligation_status', o.obligation_status,
      'reopened_until', o.reopened_until,
      'version', o.version
    ),
    'template', jsonb_build_object(
      'template_id', t.template_id,
      'template_code', t.template_code,
      'display_name', t.display_name,
      'version_id', v.version_id,
      'version_no', v.version_no,
      'requires_review', v.requires_review,
      'schema_json', v.schema_json
    ),
    'submission', case when s.submission_id is null then null else jsonb_build_object(
      'submission_id', s.submission_id,
      'state', s.state,
      'first_submitted_at', s.first_submitted_at,
      'latest_submitted_at', s.latest_submitted_at,
      'is_late', s.is_late,
      'has_post_deadline_amendment', s.has_post_deadline_amendment,
      'current_revision_id', s.current_revision_id,
      'version', s.version
    ) end,
    'current_revision', case when r.revision_id is null then null else jsonb_build_object(
      'revision_id', r.revision_id,
      'revision_no', r.revision_no,
      'payload_json', r.payload_json,
      'created_at', r.created_at
    ) end,
    'revisions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'revision_id', sr.revision_id,
        'revision_no', sr.revision_no,
        'payload_json', sr.payload_json,
        'created_at', sr.created_at
      ) order by sr.revision_no desc)
        from public.work_report_submission_revisions sr
       where sr.submission_id = s.submission_id
    ), '[]'::jsonb),
    'assignee_display_name', coalesce(public.work_report__internal_user_display_name(u.app_user_id), u.display_name),
    'team_display_name', coalesce(o.snapshot_team_display_name, tm.display_name, o.snapshot_team_code, tm.code),
    'review_events', coalesce((
      select jsonb_agg(jsonb_build_object(
        'review_event_id', re.review_event_id,
        'revision_id', re.revision_id,
        'reviewer_user_id', re.reviewer_user_id,
        'decision', re.decision,
        'reason', re.reason_text,
        'acting_scope_kind', re.acting_scope_kind,
        'acting_team_id', re.acting_team_id,
        'delegation_id', re.delegation_id,
        'created_at', re.created_at,
        'reviewed_at', re.created_at,
        'reviewer_display_name', coalesce(public.work_report__internal_user_display_name(ru.app_user_id), ru.display_name),
        'revision_no', rr.revision_no
      ) order by re.created_at desc, re.review_event_id desc)
        from public.work_report_review_events re
        join public.direct_entry_app_users ru on ru.app_user_id = re.reviewer_user_id
        left join public.work_report_submission_revisions rr on rr.revision_id = re.revision_id
       where re.submission_id = s.submission_id
    ), '[]'::jsonb)
  ) into v_result
    from public.work_report_obligations o
    join public.work_report_templates t on t.template_id = o.template_id
    join public.work_report_template_versions v on v.version_id = o.template_version_id
    join public.direct_entry_app_users u on u.app_user_id = o.assignee_app_user_id
    left join public.teams tm on tm.team_id = o.snapshot_team_id
    left join public.work_report_submissions s on s.obligation_id = o.obligation_id
    left join public.work_report_submission_revisions r on r.revision_id = s.current_revision_id
   where o.obligation_id = v_obligation.obligation_id;

  return v_result;
end;
$function$;

revoke all on function public.work_report_get_review_submission(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.work_report_get_review_submission(uuid, uuid, uuid)
  to service_role;

-- =============================================================================
-- SECTION 8: Recruitment Job Applications Export PII Symmetry (SEC-22)
-- =============================================================================

create or replace function public.recruitment_job_application_export_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_brief_id uuid default null,
  p_date_from date default null,
  p_date_to date default null,
  p_read_status text default 'ALL'
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_read_status text;
  v_probe_count integer;
  v_rows jsonb;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  v_read_status := pg_catalog.upper(pg_catalog.btrim(coalesce(p_read_status, 'ALL')));
  if v_read_status not in ('ALL', 'UNREAD', 'READ') then
    raise exception 'APPLICATION_INPUT_INVALID' using errcode = '22023';
  end if;

  if p_date_from is not null and p_date_to is not null and p_date_from > p_date_to then
    raise exception 'APPLICATION_INPUT_INVALID' using errcode = '22023';
  end if;

  select pg_catalog.count(*)::integer
    into v_probe_count
    from (
      select 1
        from public.recruitment_job_applications a
       where a.recipient_app_user_id = p_app_user_id
         and (p_brief_id is null or a.brief_id = p_brief_id)
         and (p_date_from is null or (a.submitted_at at time zone 'Asia/Ho_Chi_Minh')::date >= p_date_from)
         and (p_date_to is null or (a.submitted_at at time zone 'Asia/Ho_Chi_Minh')::date <= p_date_to)
         and (
           v_read_status = 'ALL'
           or (v_read_status = 'UNREAD' and a.read_at is null)
           or (v_read_status = 'READ' and a.read_at is not null)
         )
       limit 10001
    ) probe;

  if v_probe_count > 10000 then
    return pg_catalog.jsonb_build_object(
      'status', 'too_many_rows',
      'limit', 10000
    );
  end if;

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'customer_name', b.customer_name,
               'industrial_park_name', ip.display_name,
               'province_name', prov.display_name,
               'post_status', b.status,
               'applicant_name', case when a.read_at is not null then a.applicant_name else null end,
               'applicant_phone', case when a.read_at is not null then a.applicant_phone else null end,
               'submitted_at', pg_catalog.to_char(a.submitted_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
               'read_at', case
                 when a.read_at is not null
                   then pg_catalog.to_char(a.read_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
                 else null
               end
             )
             order by a.submitted_at desc, a.application_id desc
           ),
           '[]'::jsonb
         )
    into v_rows
    from public.recruitment_job_applications a
    join public.recruitment_project_briefs b
      on b.brief_id = a.brief_id
    join public.industrial_parks ip
      on ip.industrial_park_id = b.industrial_park_id
    join public.administrative_provinces prov
      on prov.province_id = ip.province_id
   where a.recipient_app_user_id = p_app_user_id
     and (p_brief_id is null or a.brief_id = p_brief_id)
     and (p_date_from is null or (a.submitted_at at time zone 'Asia/Ho_Chi_Minh')::date >= p_date_from)
     and (p_date_to is null or (a.submitted_at at time zone 'Asia/Ho_Chi_Minh')::date <= p_date_to)
     and (
       v_read_status = 'ALL'
       or (v_read_status = 'UNREAD' and a.read_at is null)
       or (v_read_status = 'READ' and a.read_at is not null)
     );

  return pg_catalog.jsonb_build_object(
    'status', 'ok',
    'rows', v_rows
  );
end;
$$;

revoke all on function public.recruitment_job_application_export_v1(uuid, uuid, uuid, date, date, text)
  from public, anon, authenticated, service_role;
grant execute on function public.recruitment_job_application_export_v1(uuid, uuid, uuid, date, date, text)
  to service_role;

-- =============================================================================
-- SECTION 9: Owner Alignment & Fail-Closed Postcheck
-- =============================================================================

do $owner_align$
declare
  v_base_owner_oid oid;
  v_base_owner name;
  v_base_owner_bypassrls boolean := false;
  v_can_set_owner boolean := false;
  v_sig text;
  v_oid oid;
  v_proc_owner oid;
  v_all_sigs text[] := array[
    'public.worker_identity__internal_build_profile_summary(uuid, uuid, uuid, boolean)',
    'public.worker_identity_update_profile_intake(uuid, uuid, uuid, integer, jsonb, text)',
    'public.worker_identity_search_profiles_v2(uuid, uuid, text, text, text, integer, integer, boolean, date)',
    'public.worker_identity_search_profiles(uuid, uuid, text, text, text, integer, integer)',
    'public.worker_identity_get_profile(uuid, uuid, uuid, boolean)',
    'public.worker_identity_lookup_by_cccd(uuid, uuid, text)',
    'public.crm_get_conversation_thread_v1(uuid, uuid, uuid, uuid, uuid, integer)',
    'public.crm__internal_filter_dispute_evidence(jsonb, uuid)',
    'public.crm_create_attribution_dispute_v1(uuid, uuid, uuid, text, uuid, text)',
    'public.crm_list_attribution_disputes_v1(uuid, uuid, text, integer, integer)',
    'public.crm_attach_phone_to_social_contact_v1(uuid, uuid, uuid, text, boolean, text)',
    'public.crm_ingest_webhook_event_v1(text, text, text, text, text, text, text, jsonb, text, text, text, text, text, timestamptz)',
    'public.project_hub__internal_resolve_permissions(uuid, uuid, text)',
    'public.project_hub_assert_manage_media_v1(uuid, uuid, text)',
    'public.project_hub_create_media_album_v1(uuid, uuid, text, text, text, boolean, integer)',
    'public.project_hub_register_media_photo_v1(uuid, uuid, text, uuid, uuid, text, boolean, text, text, integer, integer, integer, text, text, boolean)',
    'public.project_hub_list_projects_v1(uuid, uuid, text, text, text, uuid, uuid, uuid, uuid, boolean, boolean, integer, integer)',
    'public.public_jobs_get_project_media_by_slug_v1(text)',
    'public.public_jobs_get_public_photo_meta_v1(uuid)',
    'public.project_hub_list_timeline_v1(uuid, uuid, text, integer, integer)',
    'public.partner_account_verify_session(uuid, uuid)',
    'public.worker_account_verify_session(uuid, uuid)',
    'public.direct_entry_mutate_app_user_status(uuid, uuid, uuid, integer, text, text, boolean)',
    'public.direct_entry_lookup_worker_episodes(uuid, uuid, text, text, text, integer, integer)',
    'public.vendor_finance_get_monthly_report(uuid, uuid, text, text, uuid, text, text, text, text, text, uuid, date, date, text)',
    'public.vendor_finance_list_shared_advance_movements(uuid, uuid, text, bigint, text, integer, text, text)',
    'public.direct_entry_offboarding_report_export(uuid, uuid)',
    'public.work_report__internal_assert_read_actor(uuid, uuid, text)',
    'public.work_report_update_group(uuid, uuid, uuid, integer, text, text, uuid[], text)',
    'public.work_report_set_group_active(uuid, uuid, uuid, integer, boolean, text)',
    'public.work_report_get_assignment_detail(uuid, uuid, uuid)',
    'public.work_report_get_review_submission(uuid, uuid, uuid)',
    'public.recruitment_job_application_export_v1(uuid, uuid, uuid, date, date, text)'
  ];
begin
  select c.relowner, r.rolname, (r.rolsuper or r.rolbypassrls)
    into v_base_owner_oid, v_base_owner, v_base_owner_bypassrls
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entry_projects'::pg_catalog.regclass;

  if v_base_owner is null or v_base_owner_oid is null or not coalesce(v_base_owner_bypassrls, false) then
    raise exception 'Migration 20261214100000 owner_align failed: base owner missing or lacks BYPASSRLS'
      using errcode = '55000';
  end if;

  v_can_set_owner := pg_catalog.pg_has_role(current_user, v_base_owner_oid, 'SET');
  if not v_can_set_owner then
    return;
  end if;

  foreach v_sig in array v_all_sigs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Migration 20261214100000 owner_align failed: missing function %', v_sig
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
  v_unique_fn_names text[] := array[
    'worker_identity__internal_build_profile_summary',
    'worker_identity_update_profile_intake',
    'worker_identity_search_profiles_v2',
    'worker_identity_search_profiles',
    'worker_identity_get_profile',
    'worker_identity_lookup_by_cccd',
    'crm_get_conversation_thread_v1',
    'crm__internal_filter_dispute_evidence',
    'crm_create_attribution_dispute_v1',
    'crm_list_attribution_disputes_v1',
    'crm_attach_phone_to_social_contact_v1',
    'crm_ingest_webhook_event_v1',
    'project_hub__internal_resolve_permissions',
    'project_hub_assert_manage_media_v1',
    'project_hub_create_media_album_v1',
    'project_hub_register_media_photo_v1',
    'project_hub_list_projects_v1',
    'public_jobs_get_project_media_by_slug_v1',
    'public_jobs_get_public_photo_meta_v1',
    'project_hub_list_timeline_v1',
    'partner_account_verify_session',
    'worker_account_verify_session',
    'direct_entry_mutate_app_user_status',
    'direct_entry_lookup_worker_episodes',
    'vendor_finance_get_monthly_report',
    'vendor_finance_list_shared_advance_movements',
    'direct_entry_offboarding_report_export',
    'work_report__internal_assert_read_actor',
    'work_report_update_group',
    'work_report_set_group_active',
    'work_report_get_assignment_detail',
    'work_report_get_review_submission',
    'recruitment_job_application_export_v1'
  ];
  v_service_rpcs text[] := array[
    'public.worker_identity_update_profile_intake(uuid, uuid, uuid, integer, jsonb, text)',
    'public.worker_identity_search_profiles_v2(uuid, uuid, text, text, text, integer, integer, boolean, date)',
    'public.worker_identity_search_profiles(uuid, uuid, text, text, text, integer, integer)',
    'public.worker_identity_get_profile(uuid, uuid, uuid, boolean)',
    'public.worker_identity_lookup_by_cccd(uuid, uuid, text)',
    'public.crm_get_conversation_thread_v1(uuid, uuid, uuid, uuid, uuid, integer)',
    'public.crm_create_attribution_dispute_v1(uuid, uuid, uuid, text, uuid, text)',
    'public.crm_list_attribution_disputes_v1(uuid, uuid, text, integer, integer)',
    'public.crm_attach_phone_to_social_contact_v1(uuid, uuid, uuid, text, boolean, text)',
    'public.crm_ingest_webhook_event_v1(text, text, text, text, text, text, text, jsonb, text, text, text, text, text, timestamptz)',
    'public.project_hub_assert_manage_media_v1(uuid, uuid, text)',
    'public.project_hub_create_media_album_v1(uuid, uuid, text, text, text, boolean, integer)',
    'public.project_hub_register_media_photo_v1(uuid, uuid, text, uuid, uuid, text, boolean, text, text, integer, integer, integer, text, text, boolean)',
    'public.project_hub_list_projects_v1(uuid, uuid, text, text, text, uuid, uuid, uuid, uuid, boolean, boolean, integer, integer)',
    'public.public_jobs_get_project_media_by_slug_v1(text)',
    'public.public_jobs_get_public_photo_meta_v1(uuid)',
    'public.project_hub_list_timeline_v1(uuid, uuid, text, integer, integer)',
    'public.partner_account_verify_session(uuid, uuid)',
    'public.worker_account_verify_session(uuid, uuid)',
    'public.direct_entry_lookup_worker_episodes(uuid, uuid, text, text, text, integer, integer)',
    'public.vendor_finance_get_monthly_report(uuid, uuid, text, text, uuid, text, text, text, text, text, uuid, date, date, text)',
    'public.vendor_finance_list_shared_advance_movements(uuid, uuid, text, bigint, text, integer, text, text)',
    'public.direct_entry_offboarding_report_export(uuid, uuid)',
    'public.work_report_update_group(uuid, uuid, uuid, integer, text, text, uuid[], text)',
    'public.work_report_set_group_active(uuid, uuid, uuid, integer, boolean, text)',
    'public.work_report_get_assignment_detail(uuid, uuid, uuid)',
    'public.work_report_get_review_submission(uuid, uuid, uuid)',
    'public.recruitment_job_application_export_v1(uuid, uuid, uuid, date, date, text)'
  ];
  v_internal_fns text[] := array[
    'public.worker_identity__internal_build_profile_summary(uuid, uuid, uuid, boolean)',
    'public.crm__internal_filter_dispute_evidence(jsonb, uuid)',
    'public.project_hub__internal_resolve_permissions(uuid, uuid, text)',
    'public.direct_entry_mutate_app_user_status(uuid, uuid, uuid, integer, text, text, boolean)',
    'public.work_report__internal_assert_read_actor(uuid, uuid, text)'
  ];
  v_fn_name text;
  v_sig text;
  v_overload_count integer;
  v_oid oid;
  v_rec record;
  v_bad_internal_count integer := 0;
  v_is_public_default text;
begin
  -- Verify SEC-32 drop
  if pg_catalog.to_regprocedure('public.direct_entry_hf_replace_proc_source(regprocedure, text, text, integer)') is not null then
    raise exception 'Migration 20261214100000 postcheck failed: direct_entry_hf_replace_proc_source still exists'
      using errcode = '55000';
  end if;

  -- Verify SEC-16 column default = false
  select pg_catalog.pg_get_expr(d.adbin, d.adrelid)
    into v_is_public_default
    from pg_catalog.pg_attribute a
    join pg_catalog.pg_attrdef d
      on d.adrelid = a.attrelid
     and d.adnum = a.attnum
   where a.attrelid = 'public.project_media_albums'::pg_catalog.regclass
     and a.attname = 'is_public'
     and not a.attisdropped;

  if coalesce(pg_catalog.lower(pg_catalog.btrim(v_is_public_default)), '') <> 'false' then
    raise exception 'Migration 20261214100000 postcheck failed: project_media_albums.is_public default is %, expected false', v_is_public_default
      using errcode = '55000';
  end if;

  foreach v_fn_name in array v_unique_fn_names loop
    select pg_catalog.count(*)::integer
      into v_overload_count
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname = v_fn_name;

    if v_overload_count <> 1 then
      raise exception 'Migration 20261214100000 postcheck failed: expected exactly 1 overload for %, got %', v_fn_name, v_overload_count
        using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_service_rpcs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Migration 20261214100000 postcheck failed: missing service RPC %', v_sig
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
      raise exception 'Migration 20261214100000 postcheck failed: definer/search_path/BYPASSRLS invalid on %', v_sig
        using errcode = '55000';
    end if;

    if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'Migration 20261214100000 postcheck failed: RPC ACL invalid on %', v_sig
        using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_internal_fns loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Migration 20261214100000 postcheck failed: missing internal fn %', v_sig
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
      raise exception 'Migration 20261214100000 postcheck failed: internal definer/search_path/BYPASSRLS invalid on %', v_sig
        using errcode = '55000';
    end if;

    if pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE') then
      raise exception 'Migration 20261214100000 postcheck failed: internal ACL invalid on %', v_sig
        using errcode = '55000';
    end if;
  end loop;

  select pg_catalog.count(*)::integer
    into v_bad_internal_count
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and pg_catalog.strpos(p.proname, '__internal_') > 0
     and (
       pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE')
     );

  if v_bad_internal_count <> 0 then
    raise exception 'Migration 20261214100000 postcheck failed: % *__internal_* function(s) have unexpected EXECUTE grants', v_bad_internal_count
      using errcode = '55000';
  end if;
end
$postcheck$;

commit;

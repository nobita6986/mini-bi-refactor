-- =============================================================================
-- Migration #340: 0-KPI TEMPORARY_LOAN keeps the original home recruiter
--
-- A TEMPORARY_LOAN with loan_counts_for_recruitment_kpi = false (0 cong tuyen
-- dung) is now locked to the exact recruiter/team/provider/vendor/collaborator
-- of its STANDARD home entry, so vendor / CTV / inactive / out-of-catalog home
-- recruiters are allowed and copied verbatim. +1 KPI loans stay HRP-direct only.
--
--   1a. direct_entries_loan_hrp_only_chk: HRP-only applies to +1 KPI loans only.
--   1b. direct_entry_validate_new_entry: 0-KPI INSERT must match the home entry
--       (skips active catalog/membership checks); 0-KPI UPDATE source is locked.
--   1c. direct_entry_entry_version_guard: source lock after the system bypasses.
--   1d. crm__internal_sync_entry_recruiter_on_approval: no-op on 0-KPI loans.
--   1e. worker_identity__internal_build_profile_summary: additive home source
--       metadata on loan_home_candidates (no phone / CCCD exposure).
--   1f. worker_identity_attach_project: 0-KPI loans resolve source from home.
--   1g. direct_entry_privileged_edit / direct_entry_create_change_request /
--       direct_entry_decide_change_request: reject recruiter/collaborator edits.
--   1h. Postcheck.
--
-- Error token: LOAN_ZERO_KPI_RECRUITER_LOCKED (SQLSTATE 22023).
-- No new public RPCs, no signature changes.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1a. CHECK: HRP-direct only for +1 KPI loans
-- -----------------------------------------------------------------------------

alter table public.direct_entries
  drop constraint if exists direct_entries_loan_hrp_only_chk;

alter table public.direct_entries
  add constraint direct_entries_loan_hrp_only_chk
  check (
    assignment_kind <> 'TEMPORARY_LOAN'
    or loan_counts_for_recruitment_kpi = false
    or (provider_type = 'hrp' and collaborator_id is null)
  );

-- -----------------------------------------------------------------------------
-- 1b. direct_entry_validate_new_entry (base: 20261128150000)
-- -----------------------------------------------------------------------------

create or replace function public.direct_entry_validate_new_entry()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $function$
declare
  v_auth_date date := public.direct_entry_authorization_date();
  v_provider_count integer;
  v_provider_type text;
  v_membership_vendor_id text;
  v_team_count integer;
begin
  -- 0-KPI loan source is immutable once created (vendor_id one-time backfill excepted).
  if tg_op = 'UPDATE'
     and old.assignment_kind = 'TEMPORARY_LOAN'
     and old.loan_counts_for_recruitment_kpi = false
     and (
       new.recruiter_id is distinct from old.recruiter_id
       or new.team_id is distinct from old.team_id
       or new.provider_type is distinct from old.provider_type
       or new.collaborator_id is distinct from old.collaborator_id
       or (
         new.vendor_id is distinct from old.vendor_id
         and not (old.provider_type = 'vendor' and old.vendor_id is null)
       )
     ) then
    raise exception 'LOAN_ZERO_KPI_RECRUITER_LOCKED' using errcode = '22023';
  end if;

  if new.collaborator_id is not null and new.provider_type is distinct from 'hrp' then
    raise exception 'provider collaborator_id invalid' using errcode = '23514';
  end if;

  if (new.provider_type = 'hrp' and new.vendor_id is not null)
     or new.vendor_id = '__system_vendor__' then
    raise exception 'provider vendor_id invalid' using errcode = '23514';
  end if;

  -- 0-KPI loan INSERT: source must be copied verbatim from an active STANDARD
  -- home entry; the home source may be inactive / out of the current catalog.
  if tg_op = 'INSERT'
     and new.assignment_kind = 'TEMPORARY_LOAN'
     and new.loan_counts_for_recruitment_kpi = false then
    if not exists (
      select 1 from public.direct_entry_projects p
       where p.project_id = new.project_id and p.active
    ) then
      raise exception 'project is not active' using errcode = '23514';
    end if;

    if new.loan_home_entry_id is null or not exists (
      select 1
        from public.direct_entries h
       where h.entry_id = new.loan_home_entry_id
         and h.deleted_at is null
         and h.voided_at is null
         and h.assignment_kind = 'STANDARD'
         and h.recruiter_id = new.recruiter_id
         and h.team_id is not distinct from new.team_id
         and h.provider_type = new.provider_type
         and h.vendor_id is not distinct from new.vendor_id
         and h.collaborator_id is not distinct from new.collaborator_id
    ) then
      raise exception 'LOAN_ZERO_KPI_RECRUITER_LOCKED' using errcode = '22023';
    end if;

    return new;
  end if;

  if TG_OP = 'INSERT' or (new.collaborator_id is distinct from old.collaborator_id) then
    if new.collaborator_id is not null and not exists (
      select 1
        from public.collaborators c
       where c.collaborator_id = new.collaborator_id
         and c.active
    ) then
      raise exception 'collaborator is not active' using errcode = '23514';
    end if;
  end if;

  if (tg_op = 'INSERT' or old.recruiter_id is distinct from new.recruiter_id)
     and not exists (
       select 1 from public.recruiters r
        where r.recruiter_id = new.recruiter_id and r.active
     ) then
    raise exception 'recruiter is not active' using errcode = '23514';
  end if;

  if (tg_op = 'INSERT' or old.team_id is distinct from new.team_id)
     and not exists (
       select 1 from public.teams t where t.team_id = new.team_id and t.active
     ) then
    raise exception 'team is not active' using errcode = '23514';
  end if;

  if (tg_op = 'INSERT' or old.project_id is distinct from new.project_id)
     and not exists (
       select 1 from public.direct_entry_projects p
        where p.project_id = new.project_id and p.active
     ) then
    raise exception 'project is not active' using errcode = '23514';
  end if;

  if tg_op = 'INSERT'
     or old.recruiter_id is distinct from new.recruiter_id
     or old.team_id is distinct from new.team_id
     or old.provider_type is distinct from new.provider_type then
    select count(*), min(m.provider_type), min(m.vendor_id)
      into v_provider_count, v_provider_type, v_membership_vendor_id
      from public.recruiter_provider_memberships m
     where m.recruiter_id = new.recruiter_id
       and m.valid_from <= v_auth_date
       and (m.valid_to is null or v_auth_date < m.valid_to)
       and (m.valid_to is null or m.valid_to > m.valid_from);
    if v_provider_count <> 1 or v_provider_type <> new.provider_type then
      raise exception 'provider membership missing, ambiguous, or mismatched' using errcode = '23514';
    end if;

    if new.provider_type = 'vendor' then
      if v_membership_vendor_id is null
         or v_membership_vendor_id = '__system_vendor__'
         or not exists (
           select 1 from public.vendors v
            where v.vendor_id = v_membership_vendor_id and v.active
         )
         or new.vendor_id is distinct from v_membership_vendor_id then
        raise exception 'provider vendor_id invalid' using errcode = '23514';
      end if;
    elsif new.vendor_id is not null then
      raise exception 'provider vendor_id invalid' using errcode = '23514';
    end if;

    if new.provider_type = 'vendor'
       and new.team_id = public.direct_entry_system_vendor_team_id() then
      null;
    else
      select count(*) into v_team_count
        from public.recruiter_team_memberships m
       where m.recruiter_id = new.recruiter_id
         and m.team_id = new.team_id
         and m.valid_from <= v_auth_date
         and (m.valid_to is null or v_auth_date < m.valid_to)
         and (m.valid_to is null or m.valid_to > m.valid_from);
      if v_team_count <> 1 then
        raise exception 'team membership missing or ambiguous' using errcode = '23514';
      end if;
    end if;
  elsif tg_op = 'UPDATE' and old.vendor_id is distinct from new.vendor_id then
    -- Allow ONLY one-time historical backfill when source fields stay unchanged
    if not (
      old.provider_type = 'vendor'
      and old.vendor_id is null
      and new.vendor_id is not null
      and new.vendor_id <> '__system_vendor__'
      and exists (
        select 1 from public.vendors v
         where v.vendor_id = new.vendor_id
      )
      and exists (
        select 1 from public.recruiter_provider_memberships rpm
         where rpm.recruiter_id = new.recruiter_id
           and rpm.provider_type = 'vendor'
           and rpm.vendor_id = new.vendor_id
      )
    ) then
      raise exception 'provider vendor_id invalid' using errcode = '23514';
    end if;
  end if;

  return new;
end;
$function$;

revoke all on function public.direct_entry_validate_new_entry()
  from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 1c-1g. Anchored patches of the live definitions. Every anchor must occur
-- exactly once, otherwise the migration aborts (fail closed).
-- -----------------------------------------------------------------------------

do $patch_zero_kpi_loan_lock$
declare
  v_targets text[] := array[
    'public.direct_entry_entry_version_guard()',
    'public.crm__internal_sync_entry_recruiter_on_approval(uuid,uuid,uuid,uuid,text)',
    'public.worker_identity__internal_build_profile_summary(uuid,uuid,uuid,boolean)',
    'public.worker_identity_attach_project(uuid,uuid,uuid,jsonb,text)',
    'public.direct_entry_privileged_edit(uuid,uuid,uuid,integer,jsonb,text,text)',
    'public.direct_entry_create_change_request(uuid,uuid,jsonb,text,text)',
    'public.direct_entry_decide_change_request(uuid,uuid,uuid,integer,text,text,text)'
  ];
  -- (target index, anchor, replacement)
  v_idx integer[] := array[]::integer[];
  v_old text[] := array[]::text[];
  v_new text[] := array[]::text[];
  v_def text;
  v_t integer;
  v_i integer;
begin
  -- 1c. entry version guard: lock after the 4 system bypass blocks
  v_idx := v_idx || 1;
  v_old := pg_catalog.array_append(v_old, $o$  if v_is_crm_ads_sync then
    new.updated_at := old.updated_at;
    return new;
  end if;
$o$);
  v_new := pg_catalog.array_append(v_new, $n$  if v_is_crm_ads_sync then
    new.updated_at := old.updated_at;
    return new;
  end if;

  if old.assignment_kind = 'TEMPORARY_LOAN'
     and old.loan_counts_for_recruitment_kpi = false
     and (
       new.recruiter_id is distinct from old.recruiter_id
       or new.team_id is distinct from old.team_id
       or new.provider_type is distinct from old.provider_type
       or new.collaborator_id is distinct from old.collaborator_id
       or new.vendor_id is distinct from old.vendor_id
     ) then
    raise exception 'LOAN_ZERO_KPI_RECRUITER_LOCKED' using errcode = '22023';
  end if;
$n$);

  -- 1d. CRM approval sync never rewrites a 0-KPI loan
  v_idx := v_idx || 2;
  v_old := pg_catalog.array_append(v_old, $o$  if v_recruiter_eligible then
    v_collaborator_needs_clear := ($o$);
  v_new := pg_catalog.array_append(v_new, $n$  if v_entry.assignment_kind = 'TEMPORARY_LOAN'
     and not v_entry.loan_counts_for_recruitment_kpi then
    return pg_catalog.jsonb_build_object(
      'updated', false,
      'recruiter_updated', false,
      'project_updated', false,
      'reason', 'LOAN_ZERO_KPI_RECRUITER_LOCKED',
      'recruiter_id', v_entry.recruiter_id,
      'project_id', v_entry.project_id
    );
  end if;

  if v_recruiter_eligible then
    v_collaborator_needs_clear := ($n$);

  -- 1e. profile summary: additive home source metadata
  v_idx := v_idx || 3;
  v_old := pg_catalog.array_append(v_old, $o$                 'first_work_date', pg_catalog.to_char(hc.first_work_date, 'YYYY-MM-DD')
               )$o$);
  v_new := pg_catalog.array_append(v_new, $n$                 'first_work_date', pg_catalog.to_char(hc.first_work_date, 'YYYY-MM-DD'),
                 'recruiter_id', hc.recruiter_id,
                 'recruiter_display_name', hc.recruiter_display_name,
                 'provider_type', hc.provider_type,
                 'team_id', hc.team_id,
                 'collaborator_id', hc.collaborator_id,
                 'collaborator_display_name', hc.collaborator_display_name,
                 'vendor_id', hc.vendor_id,
                 'vendor_display_name', hc.vendor_display_name
               )$n$);
  v_idx := v_idx || 3;
  v_old := pg_catalog.array_append(v_old, $o$               e.first_work_date
          from public.direct_entries e
          join public.direct_entry_submissions s
            on s.submission_id = e.submission_id
          left join public.direct_entry_projects pr
            on pr.project_id = e.project_id
$o$);
  v_new := pg_catalog.array_append(v_new, $n$               e.first_work_date,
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
$n$);

  -- 1f. attach_project
  v_idx := v_idx || 4;
  v_old := pg_catalog.array_append(v_old, $o$  v_loan_counts_for_recruitment_kpi boolean := true;
$o$);
  v_new := pg_catalog.array_append(v_new, $n$  v_loan_counts_for_recruitment_kpi boolean := true;
  v_is_zero_kpi_loan boolean := false;
  v_home record;
$n$);
  v_idx := v_idx || 4;
  v_old := pg_catalog.array_append(v_old, $o$  v_recruiter_id := (p_payload->>'recruiter_id')::uuid;
  if not exists (
    select 1 from public.recruiters r
     where r.recruiter_id = v_recruiter_id and r.active
  ) then$o$);
  v_new := pg_catalog.array_append(v_new, $n$  v_recruiter_id := (p_payload->>'recruiter_id')::uuid;
  -- 0-KPI loan: the source is locked to the home entry and verified after the
  -- home entry is resolved, so active-catalog checks are skipped here.
  v_is_zero_kpi_loan := coalesce(
    jsonb_typeof(p_payload->'assignment_kind') = 'string'
    and pg_catalog.upper(pg_catalog.btrim(p_payload->>'assignment_kind')) = 'TEMPORARY_LOAN'
    and jsonb_typeof(p_payload->'loan_counts_for_recruitment_kpi') = 'boolean'
    and not (p_payload->>'loan_counts_for_recruitment_kpi')::boolean,
    false
  );
  if not v_is_zero_kpi_loan and not exists (
    select 1 from public.recruiters r
     where r.recruiter_id = v_recruiter_id and r.active
  ) then$n$);
  v_idx := v_idx || 4;
  v_old := pg_catalog.array_append(v_old, $o$  select rs.provider_type, rs.team_id, rs.vendor_id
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
$o$);
  v_new := pg_catalog.array_append(v_new, $n$  if v_is_zero_kpi_loan then
    v_team_id := v_requested_team_id;
    v_provider_type := v_requested_provider;
    v_vendor_id := null;
    v_collaborator_id := case when jsonb_typeof(p_payload->'collaborator_id') = 'string'
      then nullif(pg_catalog.btrim(p_payload->>'collaborator_id'), '') else null end;
  else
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
  end if;
$n$);
  v_idx := v_idx || 4;
  v_old := pg_catalog.array_append(v_old, $o$    if v_provider_type <> 'hrp' or v_collaborator_id is not null then
      raise exception 'LOAN_INTERNAL_HRP_ONLY' using errcode = '22023';$o$);
  v_new := pg_catalog.array_append(v_new, $n$    if v_loan_counts_for_recruitment_kpi
       and (v_provider_type <> 'hrp' or v_collaborator_id is not null) then
      raise exception 'LOAN_INTERNAL_HRP_ONLY' using errcode = '22023';$n$);
  v_idx := v_idx || 4;
  v_old := pg_catalog.array_append(v_old, $o$    else
      v_loan_home_entry_id := v_loan_home_candidates[1];
    end if;
  end if;
$o$);
  v_new := pg_catalog.array_append(v_new, $n$    else
      v_loan_home_entry_id := v_loan_home_candidates[1];
    end if;
  end if;

  if v_is_zero_kpi_loan then
    select h.recruiter_id, h.team_id, h.provider_type, h.vendor_id, h.collaborator_id
      into v_home
      from public.direct_entries h
     where h.entry_id = v_loan_home_entry_id;

    if not found
       or v_home.recruiter_id is distinct from v_recruiter_id
       or (v_requested_team_id is not null and v_requested_team_id is distinct from v_home.team_id)
       or (
         v_requested_provider is not null
         and not (
           (v_home.provider_type = 'vendor' and v_requested_provider = 'vendor')
           or (v_home.provider_type = 'hrp' and v_home.collaborator_id is not null
               and v_requested_provider in ('ctv', 'hrp'))
           or (v_home.provider_type = 'hrp' and v_home.collaborator_id is null
               and v_requested_provider = 'hrp')
         )
       )
       or v_collaborator_id is distinct from v_home.collaborator_id then
      raise exception 'LOAN_ZERO_KPI_RECRUITER_LOCKED' using errcode = '22023';
    end if;

    v_team_id := v_home.team_id;
    v_provider_type := v_home.provider_type;
    v_vendor_id := v_home.vendor_id;
    v_collaborator_id := v_home.collaborator_id;
  end if;
$n$);

  -- 1g. privileged edit: recruiter / collaborator locked on 0-KPI loans
  v_idx := v_idx || 5;
  v_old := pg_catalog.array_append(v_old, $o$  if v_new_recruiter_id is distinct from v_entry.recruiter_id then
    select rs.provider_type, rs.team_id, rs.vendor_id
      into v_provider, v_team, v_vendor_id$o$);
  v_new := pg_catalog.array_append(v_new, $n$  if v_entry.assignment_kind = 'TEMPORARY_LOAN'
     and not v_entry.loan_counts_for_recruitment_kpi
     and (
       v_new_recruiter_id is distinct from v_entry.recruiter_id
       or (
         p_patch ? 'collaborator_id'
         and nullif(pg_catalog.btrim(case when jsonb_typeof(p_patch->'collaborator_id') = 'string'
               then p_patch->>'collaborator_id' else null end), '')
             is distinct from v_entry.collaborator_id
       )
     ) then
    raise exception 'LOAN_ZERO_KPI_RECRUITER_LOCKED' using errcode = '22023';
  end if;

  if v_new_recruiter_id is distinct from v_entry.recruiter_id then
    select rs.provider_type, rs.team_id, rs.vendor_id
      into v_provider, v_team, v_vendor_id$n$);

  -- 1g. create change request: reject ENTRY_FIELD recruiter / collaborator proposals
  v_idx := v_idx || 6;
  v_old := pg_catalog.array_append(v_old, $o$    if v_item->>'target_kind' = 'WORK_STATUS'
       and (v_item->'proposal'->>'status') = 'OFF'
       and v_entry.intake_confirmation_status = 'PENDING' then$o$);
  v_new := pg_catalog.array_append(v_new, $n$    if v_item->>'target_kind' = 'ENTRY_FIELD'
       and v_entry.assignment_kind = 'TEMPORARY_LOAN'
       and not v_entry.loan_counts_for_recruitment_kpi
       and jsonb_typeof(v_item->'proposal') = 'object'
       and (
         (
           (v_item->'proposal') ? 'recruiter_id'
           and pg_catalog.lower(pg_catalog.btrim(v_item->'proposal'->>'recruiter_id'))
               is distinct from v_entry.recruiter_id::text
         )
         or (
           (v_item->'proposal') ? 'collaborator_id'
           and nullif(pg_catalog.btrim(case when jsonb_typeof(v_item->'proposal'->'collaborator_id') = 'string'
                 then v_item->'proposal'->>'collaborator_id' else null end), '')
               is distinct from v_entry.collaborator_id
         )
       ) then
      raise exception 'LOAN_ZERO_KPI_RECRUITER_LOCKED' using errcode = '22023';
    end if;
    if v_item->>'target_kind' = 'WORK_STATUS'
       and (v_item->'proposal'->>'status') = 'OFF'
       and v_entry.intake_confirmation_status = 'PENDING' then$n$);

  -- 1g. decide change request: re-check before applying (pre-existing requests)
  v_idx := v_idx || 7;
  v_old := pg_catalog.array_append(v_old, $o$      if v_item.target_kind = 'WORK_STATUS'
         and (v_item.proposal->>'status') = 'OFF'
         and v_entry.intake_confirmation_status = 'PENDING' then$o$);
  v_new := pg_catalog.array_append(v_new, $n$      if v_item.target_kind = 'ENTRY_FIELD'
         and v_entry.assignment_kind = 'TEMPORARY_LOAN'
         and not v_entry.loan_counts_for_recruitment_kpi
         and jsonb_typeof(v_item.proposal) = 'object'
         and (
           (
             v_item.proposal ? 'recruiter_id'
             and pg_catalog.lower(pg_catalog.btrim(v_item.proposal->>'recruiter_id'))
                 is distinct from v_entry.recruiter_id::text
           )
           or (
             v_item.proposal ? 'collaborator_id'
             and nullif(pg_catalog.btrim(case when jsonb_typeof(v_item.proposal->'collaborator_id') = 'string'
                   then v_item.proposal->>'collaborator_id' else null end), '')
                 is distinct from v_entry.collaborator_id
           )
         ) then
        raise exception 'LOAN_ZERO_KPI_RECRUITER_LOCKED' using errcode = '22023';
      end if;
      if v_item.target_kind = 'WORK_STATUS'
         and (v_item.proposal->>'status') = 'OFF'
         and v_entry.intake_confirmation_status = 'PENDING' then$n$);

  for v_t in 1 .. pg_catalog.array_length(v_targets, 1) loop
    v_def := pg_catalog.replace(
      pg_catalog.pg_get_functiondef(v_targets[v_t]::pg_catalog.regprocedure),
      chr(13) || chr(10), chr(10)
    );
    for v_i in 1 .. pg_catalog.array_length(v_idx, 1) loop
      continue when v_idx[v_i] <> v_t;
      if pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_old[v_i], ''))
         <> pg_catalog.length(v_old[v_i]) then
        raise exception 'failed to patch % (anchor #% must occur exactly once)', v_targets[v_t], v_i
          using errcode = '55000';
      end if;
      v_def := pg_catalog.replace(v_def, v_old[v_i], v_new[v_i]);
    end loop;
    execute v_def;
  end loop;
end
$patch_zero_kpi_loan_lock$;

revoke all on function public.direct_entry_entry_version_guard()
  from public, anon, authenticated, service_role;
revoke all on function public.crm__internal_sync_entry_recruiter_on_approval(uuid, uuid, uuid, uuid, text)
  from public, anon, authenticated, service_role;
revoke all on function public.worker_identity__internal_build_profile_summary(uuid, uuid, uuid, boolean)
  from public, anon, authenticated, service_role;
revoke all on function public.worker_identity_attach_project(uuid, uuid, uuid, jsonb, text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_attach_project(uuid, uuid, uuid, jsonb, text)
  to service_role;
revoke all on function public.direct_entry_privileged_edit(uuid, uuid, uuid, integer, jsonb, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_privileged_edit(uuid, uuid, uuid, integer, jsonb, text, text)
  to service_role;
revoke all on function public.direct_entry_create_change_request(uuid, uuid, jsonb, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_create_change_request(uuid, uuid, jsonb, text, text)
  to service_role;
revoke all on function public.direct_entry_decide_change_request(uuid, uuid, uuid, integer, text, text, text)
  from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 1h. Postcheck
-- -----------------------------------------------------------------------------

do $postcheck$
declare
  v_con text;
  v_sig text;
  v_oid oid;
  v_def text;
  v_count integer;
  v_internal text[] := array[
    'public.direct_entry_validate_new_entry()',
    'public.direct_entry_entry_version_guard()',
    'public.crm__internal_sync_entry_recruiter_on_approval(uuid,uuid,uuid,uuid,text)',
    'public.worker_identity__internal_build_profile_summary(uuid,uuid,uuid,boolean)',
    'public.direct_entry_decide_change_request(uuid,uuid,uuid,integer,text,text,text)'
  ];
  v_service text[] := array[
    'public.worker_identity_attach_project(uuid,uuid,uuid,jsonb,text)',
    'public.direct_entry_privileged_edit(uuid,uuid,uuid,integer,jsonb,text,text)',
    'public.direct_entry_create_change_request(uuid,uuid,jsonb,text,text)'
  ];
  v_lock_fns text[] := array[
    'public.direct_entry_validate_new_entry()',
    'public.direct_entry_entry_version_guard()',
    'public.crm__internal_sync_entry_recruiter_on_approval(uuid,uuid,uuid,uuid,text)',
    'public.worker_identity_attach_project(uuid,uuid,uuid,jsonb,text)',
    'public.direct_entry_privileged_edit(uuid,uuid,uuid,integer,jsonb,text,text)',
    'public.direct_entry_create_change_request(uuid,uuid,jsonb,text,text)',
    'public.direct_entry_decide_change_request(uuid,uuid,uuid,integer,text,text,text)'
  ];
  v_field text;
begin
  -- 1a. constraint shape
  select pg_catalog.pg_get_constraintdef(c.oid)
    into v_con
    from pg_catalog.pg_constraint c
   where c.conrelid = 'public.direct_entries'::pg_catalog.regclass
     and c.conname = 'direct_entries_loan_hrp_only_chk'
     and c.contype = 'c'
     and c.convalidated;
  if v_con is null
     or pg_catalog.strpos(v_con, 'loan_counts_for_recruitment_kpi = false') = 0
     or pg_catalog.strpos(v_con, 'collaborator_id IS NULL') = 0 then
    raise exception 'Zero-KPI loan postcheck failed: direct_entries_loan_hrp_only_chk invalid: %', v_con
      using errcode = '55000';
  end if;

  -- Lock token present in every guarded function
  foreach v_sig in array v_lock_fns loop
    v_def := pg_catalog.pg_get_functiondef(v_sig::pg_catalog.regprocedure);
    if pg_catalog.strpos(v_def, 'LOAN_ZERO_KPI_RECRUITER_LOCKED') = 0 then
      raise exception 'Zero-KPI loan postcheck failed: lock missing in %', v_sig using errcode = '55000';
    end if;
  end loop;

  v_def := pg_catalog.pg_get_functiondef(
    'public.worker_identity_attach_project(uuid,uuid,uuid,jsonb,text)'::pg_catalog.regprocedure
  );
  if pg_catalog.strpos(v_def, 'if v_loan_counts_for_recruitment_kpi') = 0
     or pg_catalog.strpos(v_def, 'v_provider_type := v_home.provider_type;') = 0 then
    raise exception 'Zero-KPI loan postcheck failed: attach_project patch incomplete' using errcode = '55000';
  end if;

  v_def := pg_catalog.pg_get_functiondef(
    'public.worker_identity__internal_build_profile_summary(uuid,uuid,uuid,boolean)'::pg_catalog.regprocedure
  );
  foreach v_field in array array[
    'recruiter_id', 'recruiter_display_name', 'provider_type', 'team_id',
    'collaborator_id', 'collaborator_display_name', 'vendor_id', 'vendor_display_name'
  ] loop
    if pg_catalog.strpos(v_def, '''' || v_field || ''', hc.' || v_field) = 0 then
      raise exception 'Zero-KPI loan postcheck failed: loan_home_candidates missing %', v_field
        using errcode = '55000';
    end if;
  end loop;
  if pg_catalog.strpos(v_def, 'hc.phone') > 0 or pg_catalog.strpos(v_def, 'hc.national_id') > 0 then
    raise exception 'Zero-KPI loan postcheck failed: loan_home_candidates exposes PII' using errcode = '55000';
  end if;

  -- ACL: internal functions have zero grants; service RPCs service_role only
  foreach v_sig in array v_internal loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE') then
      raise exception 'Zero-KPI loan postcheck failed: internal ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_service loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null
       or not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'Zero-KPI loan postcheck failed: RPC ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;

  -- Definer / search_path preserved; no overloads introduced
  foreach v_sig in array v_lock_fns || array['public.worker_identity__internal_build_profile_summary(uuid,uuid,uuid,boolean)'] loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if not exists (
      select 1 from pg_catalog.pg_proc p
       where p.oid = v_oid
         and 'search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))
         and (p.prosecdef or v_sig = 'public.direct_entry_validate_new_entry()')
    ) then
      raise exception 'Zero-KPI loan postcheck failed: definer/search_path invalid on %', v_sig using errcode = '55000';
    end if;

    select count(*)::integer
      into v_count
      from pg_catalog.pg_proc p
     where p.pronamespace = 'public'::pg_catalog.regnamespace
       and p.proname = (select p2.proname from pg_catalog.pg_proc p2 where p2.oid = v_oid);
    if v_count <> 1 then
      raise exception 'Zero-KPI loan postcheck failed: overload detected for %', v_sig using errcode = '55000';
    end if;
  end loop;

  -- Trigger wiring unchanged
  if not exists (
    select 1 from pg_catalog.pg_trigger t
     where t.tgrelid = 'public.direct_entries'::pg_catalog.regclass
       and t.tgname = 'direct_entry_validate_identity'
       and t.tgfoid = 'public.direct_entry_validate_new_entry()'::pg_catalog.regprocedure
       and not t.tgisinternal
  ) then
    raise exception 'Zero-KPI loan postcheck failed: direct_entry_validate_identity trigger missing' using errcode = '55000';
  end if;
end
$postcheck$;

commit;

-- =============================================================================
-- PR #104 Track (A) & (B):
--   (A) Flexible Employment Status Editing & Reopen (OFF -> ON / UNCONFIRMED)
--       by assigned QLDA (PROJECT_MANAGER) and Admin / BoD (admin_all / privileged_all),
--       with mandatory reason, append-only superseding status audit, active-episode
--       conflict check, and CRM OFFBOARDING cycle closure on reopen.
--   (B) Closed-Episode Interval Overlap Guard ([x, y] inclusive):
--       Forbid creating/attaching/editing/linking/reopening an episode that overlaps
--       any existing closed (OFF) episode [first_work_date, coalesce(leave_date, effective_date)]
--       of the same canonical worker / normalized CCCD, while continuing to allow
--       concurrent assignment when existing episodes are still ON / UNCONFIRMED.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Internal Helpers (REVOKE ALL FROM PUBLIC, anon, authenticated, service_role)
-- ---------------------------------------------------------------------------

create or replace function public.worker_identity__internal_assert_no_closed_episode_overlap(
  p_worker_id uuid,
  p_national_id_12 text,
  p_candidate_start date,
  p_candidate_end date default null,
  p_exclude_entry_id uuid default null,
  p_same_submission_id uuid default null,
  p_exclude_entry_ids uuid[] default null,
  p_candidate_temp_loan_project_id text default null
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_worker_id uuid;
  v_cccd_12 text;
  v_conflict record;
begin
  if p_candidate_start is null then
    return;
  end if;

  if p_candidate_end is not null and p_candidate_end < p_candidate_start then
    raise exception 'PROFILE_DATE_INVALID' using errcode = '22023';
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

  select e.entry_id,
         e.project_id,
         coalesce(prj.display_name, e.project_id) as project_name,
         e.first_work_date,
         st.closed_end_date
    into v_conflict
    from public.direct_entries e
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
    left join public.direct_entry_projects prj
      on prj.project_id = e.project_id
    cross join lateral (
      select ev.status,
             coalesce(ev.leave_date, ev.effective_date) as closed_end_date
        from public.direct_entry_employment_status_events ev
       where ev.entry_id = e.entry_id
         and not exists (
           select 1
             from public.direct_entry_employment_status_events sup
            where sup.supersedes_event_id = ev.event_id
         )
       order by ev.version desc
       limit 1
    ) st
   where e.deleted_at is null
     and e.voided_at is null
     and e.loan_rejected_at is null
     and (
       s.state in ('SUBMITTED', 'REVIEW')
       or (p_same_submission_id is not null and e.submission_id = p_same_submission_id)
     )
     and (p_exclude_entry_id is null or e.entry_id <> p_exclude_entry_id)
     and (p_exclude_entry_id is null or e.loan_home_entry_id is distinct from p_exclude_entry_id)
     and (p_exclude_entry_ids is null or not (e.entry_id = any(p_exclude_entry_ids)))
     and (
       p_candidate_temp_loan_project_id is null
       or not (
         e.assignment_kind = 'TEMPORARY_LOAN'
         and e.project_id is distinct from p_candidate_temp_loan_project_id
         and e.first_work_date = st.closed_end_date
         and p_candidate_start = st.closed_end_date
       )
     )
     and (
       (
         v_worker_id is not null
         and (
           e.worker_id = v_worker_id
           or exists (
             select 1
               from public.worker_profiles wp_alias
              where wp_alias.worker_id = e.worker_id
                and wp_alias.merged_into_worker_id = v_worker_id
           )
         )
       )
       or (
         v_cccd_12 is not null
         and coalesce(e.worker_details->'national_id'->>'state', 'omitted') = 'provided'
         and public.worker_identity_normalize_cccd_12(e.worker_details->'national_id'->>'value') = v_cccd_12
       )
     )
     and st.status = 'OFF'
     and st.closed_end_date is not null
     and p_candidate_start <= st.closed_end_date
     and (p_candidate_end is null or e.first_work_date <= p_candidate_end)
   order by e.first_work_date asc, e.entry_id asc
   limit 1;

  if found then
    raise exception 'worker_closed_episode_overlap'
      using errcode = '23P01',
            detail = pg_catalog.jsonb_build_object(
              'code', 'WORKER_CLOSED_EPISODE_OVERLAP',
              'conflicting_entry_id', v_conflict.entry_id,
              'conflicting_project_id', v_conflict.project_id,
              'conflicting_project_name', v_conflict.project_name,
              'closed_start_date', pg_catalog.to_char(v_conflict.first_work_date, 'YYYY-MM-DD'),
              'closed_end_date', pg_catalog.to_char(v_conflict.closed_end_date, 'YYYY-MM-DD')
            )::text;
  end if;
end;
$function$;

revoke all on function public.worker_identity__internal_assert_no_closed_episode_overlap(
  uuid, text, date, date, uuid, uuid, uuid[], text
) from public, anon, authenticated, service_role;

create or replace function public.worker_identity__internal_assert_no_reopen_active_conflict(
  p_entry public.direct_entries
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_worker_id uuid := null;
  v_cccd_12 text := null;
begin
  if p_entry.assignment_kind = 'TEMPORARY_LOAN' then
    if p_entry.loan_rejected_at is not null then
      raise exception 'LOAN_ALREADY_REJECTED' using errcode = 'PT409';
    end if;
  end if;

  if p_entry.worker_id is not null then
    v_worker_id := coalesce(
      public.worker_identity__internal_resolve_canonical_worker_id(p_entry.worker_id),
      p_entry.worker_id
    );
  end if;
  if coalesce(p_entry.worker_details->'national_id'->>'state', 'omitted') = 'provided' then
    v_cccd_12 := public.worker_identity_normalize_cccd_12(p_entry.worker_details->'national_id'->>'value');
  end if;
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

  if p_entry.assignment_kind = 'TEMPORARY_LOAN' then
    if exists (
      select 1
        from public.direct_entries e
        join public.direct_entry_submissions s
          on s.submission_id = e.submission_id
        cross join lateral (
          select ev.status
            from public.direct_entry_employment_status_events ev
           where ev.entry_id = e.entry_id
             and not exists (
               select 1
                 from public.direct_entry_employment_status_events sup
                where sup.supersedes_event_id = ev.event_id
             )
           order by ev.version desc
           limit 1
        ) st
       where e.entry_id <> p_entry.entry_id
         and e.project_id = p_entry.project_id
         and e.deleted_at is null
         and e.voided_at is null
         and s.state in ('SUBMITTED', 'REVIEW')
         and (
           (v_worker_id is not null and e.worker_id = v_worker_id)
           or (
             v_cccd_12 is not null
             and coalesce(e.worker_details->'national_id'->>'state', 'omitted') = 'provided'
             and public.worker_identity_normalize_cccd_12(e.worker_details->'national_id'->>'value') = v_cccd_12
           )
         )
         and coalesce(st.status, 'UNCONFIRMED') in ('ON', 'UNCONFIRMED')
    ) then
      raise exception 'LOAN_ALREADY_ACTIVE_AT_PROJECT' using errcode = 'PT409';
    end if;
    return;
  end if;

  if exists (
    select 1
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
      cross join lateral (
        select ev.status
          from public.direct_entry_employment_status_events ev
         where ev.entry_id = e.entry_id
           and not exists (
             select 1
               from public.direct_entry_employment_status_events sup
              where sup.supersedes_event_id = ev.event_id
           )
         order by ev.version desc
         limit 1
      ) st
     where e.entry_id <> p_entry.entry_id
       and e.assignment_kind = 'STANDARD'
       and e.deleted_at is null
       and e.voided_at is null
       and s.state in ('SUBMITTED', 'REVIEW')
       and (
         (
           v_worker_id is not null
           and (
             e.worker_id = v_worker_id
             or exists (
               select 1
                 from public.worker_profiles wp_alias
                where wp_alias.worker_id = e.worker_id
                  and wp_alias.merged_into_worker_id = v_worker_id
             )
           )
         )
         or (
           v_cccd_12 is not null
           and coalesce(e.worker_details->'national_id'->>'state', 'omitted') = 'provided'
           and public.worker_identity_normalize_cccd_12(e.worker_details->'national_id'->>'value') = v_cccd_12
         )
       )
       and coalesce(st.status, 'UNCONFIRMED') in ('ON', 'UNCONFIRMED')
  ) then
    raise exception 'worker_active_episode_exists' using errcode = '23505';
  end if;
end;
$function$;

revoke all on function public.worker_identity__internal_assert_no_reopen_active_conflict(
  public.direct_entries
) from public, anon, authenticated, service_role;

create or replace function public.worker_identity__internal_close_offboarding_crm_cycle(
  p_entry_id uuid
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_latest_status text;
  v_sub_state text;
  v_deleted_at timestamptz;
  v_voided_at timestamptz;
begin
  select s.state, e.deleted_at, e.voided_at, st.status
    into v_sub_state, v_deleted_at, v_voided_at, v_latest_status
    from public.direct_entries e
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
    left join lateral (
      select ev.status
        from public.direct_entry_employment_status_events ev
       where ev.entry_id = e.entry_id
         and not exists (
           select 1
             from public.direct_entry_employment_status_events sup
            where sup.supersedes_event_id = ev.event_id
         )
       order by ev.version desc
       limit 1
    ) st on true
   where e.entry_id = p_entry_id;

  if not found
     or v_sub_state <> 'SUBMITTED'
     or v_deleted_at is not null
     or v_voided_at is not null
     or v_latest_status is null
     or v_latest_status not in ('ON', 'UNCONFIRMED') then
    return;
  end if;

  update public.crm_care_cycles c
     set queue_state = 'CLOSED',
         stage = 'CLOSED_NO_CONVERT',
         close_reason_code = 'WORKER_STATUS_REOPENED_ON',
         close_note = 'Tự động đóng chăm sóc nghỉ việc do khôi phục trạng thái Đang làm việc.',
         closed_at = v_now,
         version = c.version + 1
   where c.queue_state in ('QUEUED', 'ASSIGNED')
     and c.latest_source_channel = 'OFFBOARDING'
     and exists (
       select 1
         from public.crm_lead_sources ls
        where ls.care_cycle_id = c.care_cycle_id
          and ls.offboarding_entry_id = p_entry_id
          and ls.source_channel = 'OFFBOARDING'
     );
exception
  when others then
    null;
end;
$function$;

revoke all on function public.worker_identity__internal_close_offboarding_crm_cycle(uuid)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Wire Closed-Episode Overlap Guard into Shared Duplicate-Episode Helper
--    and Link Trigger on direct_entries.worker_id
-- ---------------------------------------------------------------------------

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
  v_candidate_end date := null;
  v_entry_status text := null;
  v_entry_end date := null;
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

  if coalesce(pg_catalog.current_setting('app.worker_identity_skip_overlap_in_dup_check', true), '') <> 'true' then
    if p_exclude_entry_id is not null then
      select ev.status, coalesce(ev.leave_date, ev.effective_date)
        into v_entry_status, v_entry_end
        from public.direct_entry_employment_status_events ev
       where ev.entry_id = p_exclude_entry_id
         and not exists (
           select 1
             from public.direct_entry_employment_status_events sup
            where sup.supersedes_event_id = ev.event_id
         )
       order by ev.version desc
       limit 1;
      if v_entry_status = 'OFF' then
        v_candidate_end := v_entry_end;
      end if;
    end if;

    if v_candidate_end is null then
      v_candidate_end := nullif(pg_catalog.current_setting('app.worker_identity_candidate_end_date', true), '')::date;
    end if;

    perform public.worker_identity__internal_assert_no_closed_episode_overlap(
      v_worker_id,
      v_cccd_12,
      p_first_work_date,
      v_candidate_end,
      p_exclude_entry_id,
      p_same_submission_id,
      null
    );
  end if;
end;
$function$;

revoke all on function public.worker_identity__internal_assert_no_duplicate_episode(
  uuid, text, date, uuid, uuid, text
) from public, anon, authenticated, service_role;

create or replace function public.worker_identity__trg_assert_no_closed_overlap_on_link()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_status text;
  v_end date;
begin
  if coalesce(pg_catalog.current_setting('app.worker_identity_skip_overlap_in_dup_check', true), '') = 'true' then
    return new;
  end if;

  if new.worker_id is null
     or new.worker_id is not distinct from old.worker_id
     or new.deleted_at is not null
     or new.voided_at is not null then
    return new;
  end if;

  select ev.status, coalesce(ev.leave_date, ev.effective_date)
    into v_status, v_end
    from public.direct_entry_employment_status_events ev
   where ev.entry_id = new.entry_id
     and not exists (
       select 1
         from public.direct_entry_employment_status_events sup
        where sup.supersedes_event_id = ev.event_id
     )
   order by ev.version desc
   limit 1;

  perform public.worker_identity__internal_assert_no_closed_episode_overlap(
    new.worker_id,
    null,
    new.first_work_date,
    case when v_status = 'OFF' then v_end else null end,
    new.entry_id,
    new.submission_id,
    null
  );

  return new;
end;
$function$;

revoke all on function public.worker_identity__trg_assert_no_closed_overlap_on_link()
  from public, anon, authenticated, service_role;

drop trigger if exists worker_identity_closed_overlap_on_link_trg on public.direct_entries;
create trigger worker_identity_closed_overlap_on_link_trg
  after update of worker_id on public.direct_entries
  for each row
  when (new.worker_id is distinct from old.worker_id and new.worker_id is not null and new.deleted_at is null and new.voided_at is null)
  execute function public.worker_identity__trg_assert_no_closed_overlap_on_link();

-- ---------------------------------------------------------------------------
-- 3. Employment Status Triggers: Controlled Reopen & Flexible Status Edits
-- ---------------------------------------------------------------------------

create or replace function public.direct_entry_guard_episode_status_event()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $guard$
declare
  v_own_latest text;
begin
  if new.status = 'OFF' then
    return new;
  end if;

  if coalesce(pg_catalog.current_setting('app.direct_entry_allow_status_reopen', true), '') = 'true' then
    return new;
  end if;

  select (
           select st.status
             from public.direct_entry_employment_status_events st
            where st.entry_id = new.entry_id
            order by st.version desc
            limit 1
         )
    into v_own_latest
    from public.direct_entries e
   where e.entry_id = new.entry_id;

  if v_own_latest = 'OFF' and new.supersedes_event_id is null then
    raise exception 'worker_episode_reopen_forbidden' using errcode = '23505';
  end if;

  return new;
end;
$guard$;

revoke all on function public.direct_entry_guard_episode_status_event()
  from public, anon, authenticated, service_role;

create or replace function public.direct_entry_validate_status_event()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
declare
  v_first_work_date date;
  v_latest public.direct_entry_employment_status_events%rowtype;
  v_previous_status text := 'UNCONFIRMED';
  v_transition_valid boolean;
  v_allow_flexible boolean := (
    coalesce(pg_catalog.current_setting('app.direct_entry_allow_status_reopen', true), '') = 'true'
  );
begin
  select first_work_date into v_first_work_date
    from public.direct_entries where entry_id = new.entry_id;
  if v_first_work_date is null or new.effective_date < v_first_work_date then
    raise exception 'status effective date is outside the allowed interval'
      using errcode = '23514';
  end if;

  select * into v_latest from public.direct_entry_employment_status_events e
   where e.entry_id = new.entry_id
     and not exists (
       select 1 from public.direct_entry_employment_status_events replacement
        where replacement.supersedes_event_id = e.event_id
     )
   order by e.version desc limit 1;

  if not found then
    if new.status not in ('UNCONFIRMED', 'ON') or new.version <> 1
       or new.supersedes_event_id is not null
       or new.effective_date <> v_first_work_date then
      raise exception 'invalid initial employment status' using errcode = '23514';
    end if;
    return new;
  end if;

  if v_allow_flexible then
    if new.effective_date > public.direct_entry_authorization_date() then
      raise exception 'status transition date must be current or backdated to latest status'
        using errcode = '23514';
    end if;
    if new.status not in ('UNCONFIRMED', 'ON', 'OFF') then
      raise exception 'invalid employment status transition' using errcode = '23514';
    end if;
    if new.supersedes_event_id is not null and new.supersedes_event_id <> v_latest.event_id then
      raise exception 'status correction must supersede latest event' using errcode = '23514';
    end if;
    if new.supersedes_event_id is not null
       and new.status = v_latest.status
       and new.effective_date = v_latest.effective_date
       and new.leave_reason_text is not distinct from v_latest.leave_reason_text then
      raise exception 'status correction cannot be a no-op' using errcode = '23514';
    end if;
    return new;
  end if;

  if new.supersedes_event_id is null then
    if new.effective_date > public.direct_entry_authorization_date()
       or new.effective_date < v_latest.effective_date then
      raise exception 'status transition date must be current or backdated to latest status'
        using errcode = '23514';
    end if;
    v_transition_valid := case v_latest.status
      when 'UNCONFIRMED' then new.status in ('ON','OFF')
      when 'ON' then new.status = 'OFF'
      when 'OFF' then new.status = 'ON'
      else false
    end;
  else
    if new.supersedes_event_id <> v_latest.event_id
       or new.effective_date <> v_latest.effective_date
       or new.effective_date > public.direct_entry_authorization_date() then
      raise exception 'status correction must supersede latest event' using errcode = '23514';
    end if;
    if new.status = v_latest.status then
      raise exception 'status correction cannot be a no-op' using errcode = '23514';
    end if;
    select e.status into v_previous_status
      from public.direct_entry_employment_status_events e
     where e.entry_id = new.entry_id
       and e.event_id <> v_latest.event_id
       and not exists (
         select 1 from public.direct_entry_employment_status_events replacement
          where replacement.supersedes_event_id = e.event_id
            and replacement.event_id <> v_latest.event_id
       )
     order by e.effective_date desc, e.version desc
     limit 1;
    v_transition_valid := new.status = v_previous_status or case v_previous_status
      when 'UNCONFIRMED' then new.status in ('ON','OFF')
      when 'ON' then new.status = 'OFF'
      when 'OFF' then new.status = 'ON'
      else false
    end;
  end if;

  if not v_transition_valid then
    raise exception 'invalid employment status transition' using errcode = '23514';
  end if;
  return new;
end;
$$;

revoke all on function public.direct_entry_validate_status_event()
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. direct_entry_privileged_edit: Status Reopen + Flexible Date/Status Edits
--    + Closed-Episode Overlap Guard
-- ---------------------------------------------------------------------------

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
  v_status_effective_date date;
  v_target_status_code text;
  v_is_reopen boolean := false;
  v_is_flexible_status_edit boolean := false;
  v_supersedes_event_id uuid := null;
  v_prior_max_date date := null;
  v_resulting_closed_end date := null;
  v_effective_worker_details jsonb;
  v_effective_cccd text := null;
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
  v_needs_worker_scope_lock boolean := false;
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
    v_status_effective_date := public.worker_identity__internal_parse_iso_date(
      v_status->>'effective_date', 'PROFILE_DATE_INVALID'
    );
    if v_status_effective_date is null then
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

  v_needs_worker_scope_lock :=
    v_may_change_cccd
    or (p_patch ? 'worker_details')
    or (p_patch ? 'employment_status')
    or (p_patch ? 'first_work_date')
    or (p_patch ? 'project_id');

  -- Tier 2a: sorted CCCD advisory locks
  perform public.worker_identity__internal_lock_cccds(array[v_peek_entry_cccd, v_peek_wp_cccd, v_patch_cccd]);
  -- Tier 2b: null-CCCD profile advisory lock
  if v_peek_canon_worker_id is not null and v_peek_wp_cccd is null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('worker_identity_profile:' || v_peek_canon_worker_id::text, 0)
    );
  end if;

  -- Tier 3b: lock canonical worker_profile BEFORE Tier 4b/4c
  select public.worker_identity__internal_resolve_canonical_worker_id(e.worker_id)
    into v_lock_worker_id
    from public.direct_entries e
   where e.entry_id = p_entry_id;
  if v_lock_worker_id is not null and v_lock_worker_id is distinct from v_peek_canon_worker_id then
    raise exception 'entry version conflict' using errcode = 'PT409';
  end if;
  if v_needs_worker_scope_lock and v_lock_worker_id is not null then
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

  -- Tier 4c: lock target entry (plus active sibling entries when identity/interval/status changes) in ORDER BY entry_id ASC
  if v_needs_worker_scope_lock and v_lock_worker_id is not null then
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

  select * into v_latest_status
    from public.direct_entry_employment_status_events ev
   where ev.entry_id = p_entry_id
     and not exists (
       select 1
         from public.direct_entry_employment_status_events sup
        where sup.supersedes_event_id = ev.event_id
     )
   order by ev.version desc
   limit 1
   for update;

  if v_status is not null then
    if not found then
      raise exception 'employment status not found' using errcode = '23514';
    end if;
    v_target_status_code := v_status->>'status';
    if v_status_effective_date < v_target_date
       or v_status_effective_date > public.direct_entry_authorization_date() then
      raise exception 'status effective date is outside the allowed interval' using errcode = '23514';
    end if;

    v_is_reopen := (v_latest_status.status = 'OFF' and v_target_status_code <> 'OFF');
    v_is_flexible_status_edit := v_is_reopen
      or (v_latest_status.status = 'OFF')
      or (v_target_status_code = v_latest_status.status)
      or (v_status_effective_date < v_latest_status.effective_date)
      or (v_latest_status.status = 'ON' and v_target_status_code = 'UNCONFIRMED');

    if v_is_flexible_status_edit then
      if v_direct_edit_authority not in ('admin_all', 'privileged_all', 'project_manager')
         or v_target_direct_edit_authority not in ('admin_all', 'privileged_all', 'project_manager') then
        raise exception 'status reopen denied' using errcode = '42501';
      end if;
      if v_latest_status.status = 'OFF' and p_reason is null then
        raise exception 'WORKER_EDIT_REASON_REQUIRED' using errcode = '22023';
      end if;
    end if;

    if v_latest_status.status = 'OFF'
       or v_target_status_code = v_latest_status.status
       or v_status_effective_date < v_latest_status.effective_date
       or (v_latest_status.status = 'ON' and v_target_status_code = 'UNCONFIRMED') then
      v_supersedes_event_id := v_latest_status.event_id;
      select max(ev.effective_date)
        into v_prior_max_date
        from public.direct_entry_employment_status_events ev
       where ev.entry_id = p_entry_id
         and ev.event_id <> v_latest_status.event_id
         and not exists (
           select 1
             from public.direct_entry_employment_status_events sup
            where sup.supersedes_event_id = ev.event_id
         );
      if v_prior_max_date is not null and v_status_effective_date < v_prior_max_date then
        raise exception 'status transition date must be current or backdated to latest status'
          using errcode = '23514';
      end if;
    else
      v_supersedes_event_id := null;
    end if;

    if v_is_reopen then
      perform public.worker_identity__internal_assert_no_reopen_active_conflict(v_entry);
    end if;

    v_resulting_closed_end := case
      when v_target_status_code = 'OFF' then v_status_effective_date
      else null
    end;
  elsif v_latest_status.event_id is not null and v_latest_status.status = 'OFF' then
    v_resulting_closed_end := coalesce(v_latest_status.leave_date, v_latest_status.effective_date);
    if v_resulting_closed_end < v_target_date then
      raise exception 'status effective date is outside the allowed interval' using errcode = '23514';
    end if;
  end if;

  v_reason_id := public.direct_entry_reason(p_app_user_id, p_reason);

  v_effective_worker_details := case when p_patch ? 'worker_details'
    then p_patch->'worker_details' else v_entry.worker_details end;
  if coalesce(v_effective_worker_details->'national_id'->>'state', 'omitted') = 'provided' then
    v_effective_cccd := public.worker_identity_normalize_cccd_12(v_effective_worker_details->'national_id'->>'value');
  end if;

  if (v_entry.worker_id is not null or v_effective_cccd is not null)
     and (
       v_target_project_id is distinct from v_entry.project_id
       or v_target_date is distinct from v_entry.first_work_date
       or (v_cccd_check is not null and coalesce((v_cccd_check->>'cccd_changed')::boolean, false))
       or (
         v_status is not null
         and not (
           v_latest_status.event_id is not null
           and v_latest_status.status in ('ON', 'UNCONFIRMED')
           and v_target_status_code = 'OFF'
         )
       )
     ) then
    perform public.worker_identity__internal_assert_no_closed_episode_overlap(
      v_entry.worker_id,
      v_effective_cccd,
      v_target_date,
      v_resulting_closed_end,
      p_entry_id,
      v_entry.submission_id,
      null,
      case when v_entry.assignment_kind = 'TEMPORARY_LOAN' then v_target_project_id else null end
    );
  end if;

  if (v_entry.worker_id is not null or v_effective_cccd is not null)
     and (
       v_target_project_id is distinct from v_entry.project_id
       or v_target_date is distinct from v_entry.first_work_date
       or (v_cccd_check is not null and coalesce((v_cccd_check->>'cccd_changed')::boolean, false))
     ) then
    perform pg_catalog.set_config('app.worker_identity_skip_overlap_in_dup_check', 'true', true);
    perform public.worker_identity__internal_assert_no_duplicate_episode(
      v_entry.worker_id,
      v_target_project_id,
      v_target_date,
      p_entry_id,
      v_entry.submission_id,
      v_effective_cccd
    );
    perform pg_catalog.set_config('app.worker_identity_skip_overlap_in_dup_check', '', true);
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
    select coalesce(max(ev.version), 0) + 1
      into v_status_version
      from public.direct_entry_employment_status_events ev
     where ev.entry_id = p_entry_id;

    if v_is_flexible_status_edit then
      perform pg_catalog.set_config('app.direct_entry_allow_status_reopen', 'true', true);
    end if;

    insert into public.direct_entry_employment_status_events (
      entry_id, status, effective_date, leave_date, leave_reason_text,
      version, actor_user_id, reason_id, supersedes_event_id
    ) values (
      p_entry_id, v_target_status_code, v_status_effective_date,
      case when v_target_status_code = 'OFF' then v_status_effective_date else null end,
      case when v_target_status_code = 'OFF' then btrim(v_status->>'leave_reason') else null end,
      v_status_version, p_app_user_id, v_reason_id, v_supersedes_event_id
    );

    if v_is_flexible_status_edit then
      perform pg_catalog.set_config('app.direct_entry_allow_status_reopen', '', true);
    end if;

    if v_is_reopen then
      perform public.worker_identity__internal_close_offboarding_crm_cycle(p_entry_id);
    end if;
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

-- ---------------------------------------------------------------------------
-- 5. direct_entry_apply_change_item: WORK_STATUS Reopen + ENTRY_FIELD Overlap
-- ---------------------------------------------------------------------------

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
  v_effective_worker_details jsonb;
  v_effective_cccd text := null;
  v_resulting_closed_end date := null;
  v_status_effective_date date;
  v_target_status_code text;
  v_is_reopen boolean := false;
  v_is_flexible_status_edit boolean := false;
  v_supersedes_event_id uuid := null;
  v_prior_max_date date := null;
  v_is_full_admin boolean := false;
  v_is_privileged_all boolean := false;
  v_is_assigned_pm boolean := false;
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

    select * into v_latest
      from public.direct_entry_employment_status_events ev
     where ev.entry_id = p_entry.entry_id
       and not exists (
         select 1
           from public.direct_entry_employment_status_events sup
          where sup.supersedes_event_id = ev.event_id
       )
     order by ev.version desc
     limit 1;
    if found and v_latest.status = 'OFF' then
      v_resulting_closed_end := coalesce(v_latest.leave_date, v_latest.effective_date);
      if v_resulting_closed_end < v_date then
        raise exception 'status effective date is outside the allowed interval' using errcode = '23514';
      end if;
    end if;

    v_effective_worker_details := case when p_proposal ? 'worker_details'
      then p_proposal->'worker_details' else p_entry.worker_details end;
    if coalesce(v_effective_worker_details->'national_id'->>'state', 'omitted') = 'provided' then
      v_effective_cccd := public.worker_identity_normalize_cccd_12(v_effective_worker_details->'national_id'->>'value');
    end if;

    if (p_entry.worker_id is not null or v_effective_cccd is not null)
       and (
         v_target_project_id is distinct from p_entry.project_id
         or v_date is distinct from p_entry.first_work_date
         or (v_cccd_check is not null and coalesce((v_cccd_check->>'cccd_changed')::boolean, false))
       ) then
      perform public.worker_identity__internal_assert_no_closed_episode_overlap(
        p_entry.worker_id,
        v_effective_cccd,
        v_date,
        v_resulting_closed_end,
        p_entry.entry_id,
        p_entry.submission_id,
        null
      );
      perform pg_catalog.set_config('app.worker_identity_skip_overlap_in_dup_check', 'true', true);
      perform public.worker_identity__internal_assert_no_duplicate_episode(
        p_entry.worker_id,
        v_target_project_id,
        v_date,
        p_entry.entry_id,
        p_entry.submission_id,
        v_effective_cccd
      );
      perform pg_catalog.set_config('app.worker_identity_skip_overlap_in_dup_check', '', true);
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
    if (p_proposal - array['status','effective_date','leave_reason']) <> '{}'::jsonb
       or jsonb_typeof(p_proposal->'status') <> 'string'
       or p_proposal->>'status' not in ('UNCONFIRMED', 'ON', 'OFF')
       or jsonb_typeof(p_proposal->'effective_date') <> 'string' then
      raise exception 'unsupported status proposal field' using errcode = '22023';
    end if;
    v_target_status_code := p_proposal->>'status';
    v_status_effective_date := public.worker_identity__internal_parse_iso_date(
      p_proposal->>'effective_date', 'PROFILE_DATE_INVALID'
    );
    if v_status_effective_date is null
       or v_status_effective_date < p_entry.first_work_date
       or v_status_effective_date > public.direct_entry_authorization_date() then
      raise exception 'status effective date is outside the allowed interval' using errcode = '23514';
    end if;

    select * into v_latest
      from public.direct_entry_employment_status_events ev
     where ev.entry_id = p_entry.entry_id
       and not exists (
         select 1
           from public.direct_entry_employment_status_events sup
          where sup.supersedes_event_id = ev.event_id
       )
     order by ev.version desc
     limit 1
     for update;
    if not found then
      raise exception 'employment status not found' using errcode = '23514';
    end if;

    v_is_reopen := (v_latest.status = 'OFF' and v_target_status_code <> 'OFF');
    v_is_flexible_status_edit := v_is_reopen
      or (v_latest.status = 'OFF')
      or (v_target_status_code = v_latest.status)
      or (v_status_effective_date < v_latest.effective_date)
      or (v_latest.status = 'ON' and v_target_status_code = 'UNCONFIRMED');

    if v_is_flexible_status_edit then
      begin
        perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);
        v_is_full_admin := true;
      exception when insufficient_privilege then
        v_is_full_admin := false;
      end;
      v_is_privileged_all := coalesce(v_authz_managed, false)
        and public.direct_entry_authz__internal_has_paired_capability(
          p_app_user_id, 'entry_privileged_edit', 'ALL', null
        );
      v_is_assigned_pm := coalesce(
        public.direct_entry_actor_is_assigned_project_manager(p_app_user_id, p_entry.project_id),
        false
      );
      if v_team_review or not (v_is_full_admin or v_is_privileged_all or v_is_assigned_pm) then
        raise exception 'status reopen denied' using errcode = '42501';
      end if;
      if v_latest.status = 'OFF' then
        if v_reason_id is null or not exists (
          select 1
            from public.direct_entry_restricted_reasons r
           where r.reason_id = v_reason_id
             and nullif(pg_catalog.btrim(r.reason_text), '') is not null
        ) then
          raise exception 'WORKER_EDIT_REASON_REQUIRED' using errcode = '22023';
        end if;
      end if;
    end if;

    if v_latest.status = 'OFF'
       or v_target_status_code = v_latest.status
       or v_status_effective_date < v_latest.effective_date
       or (v_latest.status = 'ON' and v_target_status_code = 'UNCONFIRMED') then
      v_supersedes_event_id := v_latest.event_id;
      select max(ev.effective_date)
        into v_prior_max_date
        from public.direct_entry_employment_status_events ev
       where ev.entry_id = p_entry.entry_id
         and ev.event_id <> v_latest.event_id
         and not exists (
           select 1
             from public.direct_entry_employment_status_events sup
            where sup.supersedes_event_id = ev.event_id
         );
      if v_prior_max_date is not null and v_status_effective_date < v_prior_max_date then
        raise exception 'status transition date must be current or backdated to latest status'
          using errcode = '23514';
      end if;
    else
      v_supersedes_event_id := null;
    end if;

    if v_is_reopen then
      perform public.worker_identity__internal_assert_no_reopen_active_conflict(p_entry);
    end if;

    v_resulting_closed_end := case
      when v_target_status_code = 'OFF' then v_status_effective_date
      else null
    end;
    if coalesce(p_entry.worker_details->'national_id'->>'state', 'omitted') = 'provided' then
      v_effective_cccd := public.worker_identity_normalize_cccd_12(p_entry.worker_details->'national_id'->>'value');
    end if;
    if (p_entry.worker_id is not null or v_effective_cccd is not null)
       and not (v_latest.status in ('ON', 'UNCONFIRMED') and v_target_status_code = 'OFF') then
      perform public.worker_identity__internal_assert_no_closed_episode_overlap(
        p_entry.worker_id,
        v_effective_cccd,
        p_entry.first_work_date,
        v_resulting_closed_end,
        p_entry.entry_id,
        p_entry.submission_id,
        null,
        case when p_entry.assignment_kind = 'TEMPORARY_LOAN' then p_entry.project_id else null end
      );
    end if;

    select coalesce(max(ev.version), 0) + 1
      into v_status_version
      from public.direct_entry_employment_status_events ev
     where ev.entry_id = p_entry.entry_id;

    if v_is_flexible_status_edit then
      perform pg_catalog.set_config('app.direct_entry_allow_status_reopen', 'true', true);
    end if;

    insert into public.direct_entry_employment_status_events (
      entry_id, status, effective_date, leave_date, leave_reason_text,
      version, actor_user_id, reason_id, supersedes_event_id
    ) values (
      p_entry.entry_id, v_target_status_code, v_status_effective_date,
      case when v_target_status_code = 'OFF' then v_status_effective_date else null end,
      case when v_target_status_code = 'OFF' then p_proposal->>'leave_reason' else null end,
      v_status_version, p_app_user_id, v_reason_id, v_supersedes_event_id
    );

    if v_is_flexible_status_edit then
      perform pg_catalog.set_config('app.direct_entry_allow_status_reopen', '', true);
    end if;

    update public.direct_entries set version = version + 1 where entry_id = p_entry.entry_id;

    if v_is_reopen then
      perform public.worker_identity__internal_close_offboarding_crm_cycle(p_entry.entry_id);
    end if;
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

-- ---------------------------------------------------------------------------
-- 6. worker_identity_attach_project & worker_identity_confirm_temporary_loan:
--    Closed-Episode Overlap Guard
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
  v_assignment_kind text := 'STANDARD';
  v_requested_loan_home_entry_id uuid := null;
  v_loan_home_entry_id uuid := null;
  v_loan_home_candidates uuid[] := '{}'::uuid[];
  v_loan_home_count integer := 0;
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
  v_entry_transfer record;
  v_conflicting_episode jsonb := null;
  v_reconciliation_hold_id uuid := null;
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
    'leave_reason_text', 'general_note', 'payment', 'submission_state',
    'assignment_kind', 'loan_home_entry_id'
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

  if p_payload ? 'assignment_kind' and jsonb_typeof(p_payload->'assignment_kind') <> 'null' then
    if jsonb_typeof(p_payload->'assignment_kind') <> 'string' then
      raise exception 'ASSIGNMENT_KIND_INVALID' using errcode = '22023';
    end if;
    v_assignment_kind := pg_catalog.upper(pg_catalog.btrim(p_payload->>'assignment_kind'));
    if v_assignment_kind not in ('STANDARD', 'TEMPORARY_LOAN') then
      raise exception 'ASSIGNMENT_KIND_INVALID' using errcode = '22023';
    end if;
  end if;

  if p_payload ? 'loan_home_entry_id' and jsonb_typeof(p_payload->'loan_home_entry_id') <> 'null' then
    if jsonb_typeof(p_payload->'loan_home_entry_id') <> 'string'
       or coalesce(p_payload->>'loan_home_entry_id', '') !~*
          '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
      raise exception 'LOAN_HOME_ENTRY_INVALID' using errcode = '22023';
    end if;
    v_requested_loan_home_entry_id := (p_payload->>'loan_home_entry_id')::uuid;
  end if;

  if v_assignment_kind = 'STANDARD' and v_requested_loan_home_entry_id is not null then
    raise exception 'ATTACH_PAYLOAD_INVALID' using errcode = '22023';
  end if;

  if v_assignment_kind = 'TEMPORARY_LOAN' then
    if v_provider_type <> 'hrp' or v_collaborator_id is not null then
      raise exception 'LOAN_INTERNAL_HRP_ONLY' using errcode = '22023';
    end if;
    if v_employment_status <> 'ON' then
      raise exception 'LOAN_REQUIRES_ACTIVE_STATUS' using errcode = '22023';
    end if;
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
    'payment', v_payment,
    'assignment_kind', v_assignment_kind,
    'loan_home_entry_id', v_requested_loan_home_entry_id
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

  -- Global lock order: advisory(worker_cccd:...) -> advisory(worker_identity:...) -> worker_profiles FOR UPDATE -> direct_entries ORDER BY entry_id ASC
  select wp.national_id_kind, wp.national_id_normalized, wp.merged_into_worker_id
    into v_peek_nid_kind, v_peek_nid_norm, v_peek_merged
    from public.worker_profiles wp
   where wp.worker_id = v_worker_id;

  if not found or v_peek_merged is not null then
    raise exception 'WORKER_PROFILE_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_peek_cccd := case when v_peek_nid_kind = 'CCCD_12' then v_peek_nid_norm else null end;
  if v_peek_cccd is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('worker_cccd:' || v_peek_cccd, 0)
    );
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
   for update;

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

  -- Pre-lock existing worker episodes in deterministic ORDER BY entry_id ASC
  perform 1
    from public.direct_entries e
   where e.worker_id = v_worker_id
   order by e.entry_id asc
   for update;

  -- Duplicate (worker_id, project_id, first_work_date) idempotent guard across active states
  select e.entry_id,
         e.employee_code,
         e.submission_id,
         e.created_by_user_id,
         e.intake_confirmation_status,
         e.intake_confirmed_at,
         e.transfer_source_entry_id,
         e.assignment_kind,
         e.loan_home_entry_id,
         e.counts_for_recruitment_kpi,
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
      'visible', v_visible,
      'intake_confirmation_status', case when v_visible then v_existing_ep.intake_confirmation_status else null end,
      'intake_confirmed_at', case
        when v_visible and v_existing_ep.intake_confirmed_at is not null
          then pg_catalog.to_char(v_existing_ep.intake_confirmed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
        else null
      end,
      'transfer_source_entry_id', case when v_visible then v_existing_ep.transfer_source_entry_id else null end,
      'assignment_kind', case when v_visible then v_existing_ep.assignment_kind else null end,
      'loan_home_entry_id', case when v_visible then v_existing_ep.loan_home_entry_id else null end,
      'counts_for_recruitment_kpi', case when v_visible then v_existing_ep.counts_for_recruitment_kpi else null end,
      'conflicting_episode', null,
      'reconciliation_hold_id', null
    );
    perform public.direct_entry_idempotency_finish(
      p_app_user_id, 'worker_identity_attach_project', v_key, v_result
    );
    return v_result;
  end if;

  if v_assignment_kind = 'TEMPORARY_LOAN' then
    if exists (
      select 1
        from public.direct_entries e
        join public.direct_entry_submissions s
          on s.submission_id = e.submission_id
       where e.worker_id = v_worker_id
         and e.project_id = v_project_id
         and e.deleted_at is null
         and e.voided_at is null
         and s.state = 'SUBMITTED'
         and coalesce((
           select ev.status
             from public.direct_entry_employment_status_events ev
            where ev.entry_id = e.entry_id
              and not exists (
                select 1
                  from public.direct_entry_employment_status_events sup
                 where sup.supersedes_event_id = ev.event_id
              )
            order by ev.effective_date desc, ev.version desc
            limit 1
         ), 'UNCONFIRMED') = 'ON'
    ) then
      raise exception 'LOAN_ALREADY_ACTIVE_AT_PROJECT' using errcode = 'PT409';
    end if;

    select coalesce(pg_catalog.array_agg(cand.entry_id order by cand.entry_id asc), '{}'::uuid[]),
           count(*)::integer
      into v_loan_home_candidates, v_loan_home_count
      from (
        select e.entry_id
          from public.direct_entries e
          join public.direct_entry_submissions s
            on s.submission_id = e.submission_id
         where e.worker_id = v_worker_id
           and e.deleted_at is null
           and e.voided_at is null
           and s.state = 'SUBMITTED'
           and e.assignment_kind = 'STANDARD'
           and e.project_id is distinct from v_project_id
           and e.first_work_date <= v_auth_date
           and coalesce((
             select ev.status
               from public.direct_entry_employment_status_events ev
              where ev.entry_id = e.entry_id
                and ev.effective_date <= v_auth_date
                and not exists (
                  select 1
                    from public.direct_entry_employment_status_events sup
                   where sup.supersedes_event_id = ev.event_id
                )
              order by ev.effective_date desc, ev.version desc
              limit 1
           ), 'UNCONFIRMED') = 'ON'
      ) cand;

    if v_requested_loan_home_entry_id is not null then
      if not (v_requested_loan_home_entry_id = any(v_loan_home_candidates)) then
        raise exception 'LOAN_HOME_ENTRY_NOT_ACTIVE' using errcode = '22023';
      end if;
      v_loan_home_entry_id := v_requested_loan_home_entry_id;
    elsif v_loan_home_count = 0 then
      raise exception 'LOAN_HOME_ENTRY_REQUIRED' using errcode = '22023';
    elsif v_loan_home_count > 1 then
      raise exception 'LOAN_HOME_ENTRY_AMBIGUOUS' using errcode = 'PT409';
    else
      v_loan_home_entry_id := v_loan_home_candidates[1];
    end if;
  end if;

  -- Closed-episode overlap guard: forbids overlapping any CLOSED (OFF) [x, y] episode,
  -- while allowing concurrent assignment when existing episodes are ON / UNCONFIRMED.
  perform public.worker_identity__internal_assert_no_closed_episode_overlap(
    v_worker_id,
    case when v_wp.national_id_kind = 'CCCD_12' then v_wp.national_id_normalized else null end,
    v_first_work_date,
    case when v_employment_status = 'OFF' then v_leave_date else null end,
    null,
    null,
    null,
    case when v_assignment_kind = 'TEMPORARY_LOAN' then v_project_id else null end
  );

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
    vendor_id, collaborator_id, labor_type, general_note, worker_id,
    assignment_kind, loan_home_entry_id,
    intake_confirmation_status, transfer_source_entry_id, counts_for_recruitment_kpi
  ) values (
    v_submission_id, v_candidate_id, p_app_user_id, v_project_id, v_first_work_date,
    v_employee_code, v_worker_details, v_recruiter_id, v_team_id, v_provider_type,
    v_vendor_id, v_collaborator_id, v_labor_type, v_general_note, v_worker_id,
    v_assignment_kind, v_loan_home_entry_id,
    case when v_assignment_kind = 'TEMPORARY_LOAN' then 'PENDING' else 'CONFIRMED' end,
    case when v_assignment_kind = 'TEMPORARY_LOAN' then v_loan_home_entry_id else null end,
    case when v_assignment_kind = 'TEMPORARY_LOAN' then false else true end
  ) returning entry_id into v_entry_id;

  if v_employment_status = 'OFF' then
    perform pg_catalog.set_config('app.worker_identity_skip_transfer_eval', 'true', true);
  end if;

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
    perform pg_catalog.set_config('app.worker_identity_skip_transfer_eval', '', true);

    insert into public.direct_entry_employment_status_events (
      entry_id, status, effective_date, leave_date, leave_reason_text,
      version, actor_user_id, reason_id
    ) values (
      v_entry_id, 'OFF', v_leave_date, v_leave_date, v_leave_reason_text,
      2, p_app_user_id, null
    );
  end if;

  if v_submission_state = 'SUBMITTED' then
    perform public.worker_identity__internal_auto_link_worker_account_entry(v_entry_id);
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

  select e.intake_confirmation_status,
         e.intake_confirmed_at,
         e.transfer_source_entry_id,
         e.assignment_kind,
         e.loan_home_entry_id,
         e.counts_for_recruitment_kpi
    into v_entry_transfer
    from public.direct_entries e
   where e.entry_id = v_entry_id;

  if v_entry_transfer.transfer_source_entry_id is not null then
    select pg_catalog.jsonb_build_object(
             'entry_id', src.entry_id,
             'project_id', src.project_id,
             'project_name', p.display_name
           )
      into v_conflicting_episode
      from public.direct_entries src
      join public.direct_entry_projects p
        on p.project_id = src.project_id
     where src.entry_id = v_entry_transfer.transfer_source_entry_id;
  end if;

  select h.hold_id
    into v_reconciliation_hold_id
    from public.worker_identity_review_holds h
   where h.target_entry_id = v_entry_id
     and h.hold_status = 'OPEN'
     and h.hold_reason = 'AMBIGUOUS_MULTI_SOURCE_TRANSFER'
   limit 1;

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
    'visible', true,
    'intake_confirmation_status', v_entry_transfer.intake_confirmation_status,
    'intake_confirmed_at', case
      when v_entry_transfer.intake_confirmed_at is not null
        then pg_catalog.to_char(v_entry_transfer.intake_confirmed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      else null
    end,
    'transfer_source_entry_id', v_entry_transfer.transfer_source_entry_id,
    'assignment_kind', v_entry_transfer.assignment_kind,
    'loan_home_entry_id', v_entry_transfer.loan_home_entry_id,
    'counts_for_recruitment_kpi', v_entry_transfer.counts_for_recruitment_kpi,
    'conflicting_episode', v_conflicting_episode,
    'reconciliation_hold_id', v_reconciliation_hold_id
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

create or replace function public.worker_identity_confirm_temporary_loan(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_target_entry_id uuid,
  p_decision text,
  p_note text default null,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_today_vn date := public.direct_entry_authorization_date();
  v_decision text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_decision, '')));
  v_note text := nullif(pg_catalog.btrim(coalesce(p_note, '')), '');
  v_key text := nullif(pg_catalog.btrim(coalesce(p_idempotency_key, '')), '');
  v_canonical_payload jsonb;
  v_prior jsonb;
  v_peek_worker_id uuid;
  v_worker_id uuid;
  v_target public.direct_entries%rowtype;
  v_target_sub_state text;
  v_home public.direct_entries%rowtype;
  v_home_project_name text;
  v_target_project_name text;
  v_is_home_pm boolean := false;
  v_is_full_admin boolean := false;
  v_already_rejected boolean := false;
  v_target_latest_status text := null;
  v_target_latest_end date := null;
  v_target_latest_version integer := 0;
  v_eff_date date;
  v_counts_kpi boolean := false;
  v_resolved_count integer := 0;
  v_void_reason_id uuid := null;
  v_before_guc_key text;
  v_had_before_guc boolean;
  v_result jsonb;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  if public.direct_entry_authz__internal_is_external_account(p_app_user_id) then
    raise exception 'LOAN_APPROVAL_DENIED' using errcode = '42501';
  end if;

  if p_target_entry_id is null then
    raise exception 'LOAN_TARGET_ENTRY_INVALID' using errcode = '22023';
  end if;
  if v_decision not in ('APPROVE', 'REJECT') then
    raise exception 'LOAN_DECISION_INVALID' using errcode = '22023';
  end if;
  if v_note is not null and (pg_catalog.length(v_note) > 1000 or v_note ~ '[[:cntrl:]]') then
    raise exception 'LOAN_NOTE_INVALID' using errcode = '22023';
  end if;
  if v_key is not null and (pg_catalog.length(v_key) > 128 or v_key ~ '[[:cntrl:]]') then
    raise exception 'IDEMPOTENCY_KEY_INVALID' using errcode = '22023';
  end if;

  if v_key is not null then
    v_canonical_payload := pg_catalog.jsonb_build_object(
      'target_entry_id', p_target_entry_id,
      'decision', v_decision,
      'note', v_note
    );
    v_prior := public.direct_entry_idempotency_begin(
      p_app_user_id,
      'worker_identity_confirm_temporary_loan',
      v_key,
      public.direct_entry_payload_hash(v_canonical_payload)
    );
    if v_prior is not null then
      return v_prior || pg_catalog.jsonb_build_object('replayed', true);
    end if;
  end if;

  select e.worker_id
    into v_peek_worker_id
    from public.direct_entries e
   where e.entry_id = p_target_entry_id
     and e.deleted_at is null;

  if not found or v_peek_worker_id is null then
    raise exception 'LOAN_TARGET_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_worker_id := public.worker_identity__internal_lock_worker_transfer_scope(
    v_peek_worker_id,
    true
  );
  if v_worker_id is null then
    raise exception 'LOAN_TARGET_NOT_FOUND' using errcode = 'P0002';
  end if;

  select e.*
    into v_target
    from public.direct_entries e
   where e.entry_id = p_target_entry_id
     and e.deleted_at is null;

  if not found or v_target.assignment_kind <> 'TEMPORARY_LOAN' or v_target.loan_home_entry_id is null then
    raise exception 'LOAN_TARGET_NOT_FOUND' using errcode = 'P0002';
  end if;

  select s.state
    into v_target_sub_state
    from public.direct_entry_submissions s
   where s.submission_id = v_target.submission_id;

  if v_target_sub_state is distinct from 'SUBMITTED' then
    raise exception 'LOAN_TARGET_NOT_FOUND' using errcode = 'P0002';
  end if;

  select e.*
    into v_home
    from public.direct_entries e
   where e.entry_id = v_target.loan_home_entry_id;

  if not found then
    raise exception 'LOAN_HOME_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_is_home_pm := coalesce(
    public.direct_entry_actor_is_assigned_project_manager(p_app_user_id, v_home.project_id),
    false
  );
  begin
    perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);
    v_is_full_admin := true;
  exception when insufficient_privilege then
    v_is_full_admin := false;
  end;
  if not v_is_full_admin then
    v_is_full_admin := coalesce(
      public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_admin', 'ALL', null),
      false
    );
  end if;
  if not (v_is_home_pm or v_is_full_admin) then
    raise exception 'LOAN_APPROVAL_DENIED' using errcode = '42501';
  end if;

  select p.display_name into v_home_project_name
    from public.direct_entry_projects p where p.project_id = v_home.project_id;
  select p.display_name into v_target_project_name
    from public.direct_entry_projects p where p.project_id = v_target.project_id;

  v_already_rejected := (v_target.loan_rejected_at is not null);

  if v_target.intake_confirmation_status = 'CONFIRMED' then
    if v_decision = 'APPROVE' then
      v_result := pg_catalog.jsonb_build_object(
        'decision', 'APPROVE',
        'changed', false,
        'replayed', false,
        'already_confirmed', true,
        'target_entry_id', v_target.entry_id,
        'home_entry_id', v_home.entry_id,
        'home_project_name', coalesce(v_home_project_name, v_home.project_id),
        'target_project_name', coalesce(v_target_project_name, v_target.project_id),
        'intake_confirmation_status', 'CONFIRMED',
        'counts_for_recruitment_kpi', v_target.counts_for_recruitment_kpi,
        'duplicate_kpi_suppressed', (not v_target.counts_for_recruitment_kpi),
        'notifications_resolved_count', 0
      );
      if v_key is not null then
        perform public.direct_entry_idempotency_finish(
          p_app_user_id, 'worker_identity_confirm_temporary_loan', v_key, v_result
        );
      end if;
      return v_result;
    end if;
    raise exception 'LOAN_ALREADY_CONFIRMED' using errcode = 'PT409';
  end if;

  if v_already_rejected or v_target.voided_at is not null then
    if v_decision = 'REJECT' then
      v_result := pg_catalog.jsonb_build_object(
        'decision', 'REJECT',
        'changed', false,
        'replayed', false,
        'already_rejected', true,
        'target_entry_id', v_target.entry_id,
        'home_entry_id', v_home.entry_id,
        'home_project_name', coalesce(v_home_project_name, v_home.project_id),
        'target_project_name', coalesce(v_target_project_name, v_target.project_id),
        'intake_confirmation_status', 'PENDING',
        'counts_for_recruitment_kpi', false,
        'duplicate_kpi_suppressed', false,
        'notifications_resolved_count', 0
      );
      if v_key is not null then
        perform public.direct_entry_idempotency_finish(
          p_app_user_id, 'worker_identity_confirm_temporary_loan', v_key, v_result
        );
      end if;
      return v_result;
    end if;
    raise exception 'LOAN_ALREADY_REJECTED' using errcode = 'PT409';
  end if;

  v_before_guc_key := 'bi.worker_edit_history_before_' || pg_catalog.replace(v_target.entry_id::text, '-', '');
  v_had_before_guc := nullif(pg_catalog.current_setting(v_before_guc_key, true), '') is not null;

  if v_decision = 'APPROVE' then
    select ev.status, coalesce(ev.leave_date, ev.effective_date)
      into v_target_latest_status, v_target_latest_end
      from public.direct_entry_employment_status_events ev
     where ev.entry_id = v_target.entry_id
       and not exists (
         select 1
           from public.direct_entry_employment_status_events sup
          where sup.supersedes_event_id = ev.event_id
       )
     order by ev.version desc
     limit 1;

    -- Re-validate against any other closed episodes (excluding self and its concurrent home entry)
    perform public.worker_identity__internal_assert_no_closed_episode_overlap(
      v_target.worker_id,
      null,
      v_target.first_work_date,
      case when v_target_latest_status = 'OFF' then v_target_latest_end else null end,
      v_target.entry_id,
      v_target.submission_id,
      array[v_target.entry_id, v_target.loan_home_entry_id],
      case when v_target.assignment_kind = 'TEMPORARY_LOAN' then v_target.project_id else null end
    );

    v_eff_date := case
      when v_target.first_work_date <= v_today_vn then v_today_vn
      else v_target.first_work_date
    end;
    v_counts_kpi := public.worker_identity__internal_loan_kpi_eligible(
      v_target.worker_id,
      v_target.project_id,
      v_target.entry_id,
      v_eff_date
    );

    perform pg_catalog.set_config('app.worker_identity_transfer_sync', 'true', true);
    update public.direct_entries
       set intake_confirmation_status = 'CONFIRMED',
           intake_confirmed_at = case
             when v_target.first_work_date <= v_today_vn then now()
             else null
           end,
           counts_for_recruitment_kpi = v_counts_kpi,
           transfer_activation_pending = false
     where entry_id = v_target.entry_id
       and intake_confirmation_status = 'PENDING';
    perform pg_catalog.set_config('app.worker_identity_transfer_sync', '', true);
    if not v_had_before_guc then
      perform pg_catalog.set_config(v_before_guc_key, '', true);
    end if;

    update public.worker_identity_transfer_notifications n
       set channel_state = 'RESOLVED',
           resolved_at = now(),
           resolution_reason = 'LOAN_CONFIRMED'
     where n.target_entry_id = v_target.entry_id
       and n.resolved_at is null;
    get diagnostics v_resolved_count = row_count;

    insert into public.direct_entry_audit_events (
      auth_subject, app_user_id, action, capability, resource_ref,
      scope_kind, outcome, reason_id, changed_fields
    ) values (
      p_auth_subject,
      p_app_user_id,
      'worker_identity_confirm_temporary_loan',
      'entry_privileged_edit',
      v_target.entry_id::text,
      case when v_is_full_admin then 'all' else 'project' end,
      'APPLIED',
      public.direct_entry_reason(p_app_user_id, coalesce(v_note, 'Xác nhận điều động tăng cường')),
      array['intake_confirmation_status', 'counts_for_recruitment_kpi']
    );

    v_result := pg_catalog.jsonb_build_object(
      'decision', 'APPROVE',
      'changed', true,
      'replayed', false,
      'target_entry_id', v_target.entry_id,
      'home_entry_id', v_home.entry_id,
      'home_project_name', coalesce(v_home_project_name, v_home.project_id),
      'target_project_name', coalesce(v_target_project_name, v_target.project_id),
      'intake_confirmation_status', 'CONFIRMED',
      'counts_for_recruitment_kpi', v_counts_kpi,
      'duplicate_kpi_suppressed', (not v_counts_kpi),
      'notifications_resolved_count', v_resolved_count
    );
  else
    update public.worker_identity_transfer_notifications n
       set channel_state = 'RESOLVED',
           resolved_at = now(),
           resolution_reason = 'LOAN_REJECTED'
     where n.target_entry_id = v_target.entry_id
       and n.resolved_at is null;
    get diagnostics v_resolved_count = row_count;

    perform pg_catalog.set_config('app.worker_identity_transfer_sync', 'true', true);
    update public.direct_entries
       set loan_rejected_at = now(),
           transfer_source_entry_id = null,
           transfer_activation_pending = false,
           counts_for_recruitment_kpi = false
     where entry_id = v_target.entry_id
       and loan_rejected_at is null;
    perform pg_catalog.set_config('app.worker_identity_transfer_sync', '', true);
    if not v_had_before_guc then
      perform pg_catalog.set_config(v_before_guc_key, '', true);
    end if;

    select ev.status
      into v_target_latest_status
      from public.direct_entry_employment_status_events ev
     where ev.entry_id = v_target.entry_id
       and not exists (
         select 1
           from public.direct_entry_employment_status_events sup
          where sup.supersedes_event_id = ev.event_id
       )
     order by ev.effective_date desc, ev.version desc
     limit 1;

    select coalesce(max(ev.version), 0)
      into v_target_latest_version
      from public.direct_entry_employment_status_events ev
     where ev.entry_id = v_target.entry_id;

    if v_target_latest_status = 'ON' and v_target.first_work_date <= v_today_vn then
      perform pg_catalog.set_config('app.worker_identity_skip_transfer_eval', 'true', true);
      insert into public.direct_entry_employment_status_events (
        entry_id, status, effective_date, leave_date, leave_reason_text,
        version, actor_user_id, reason_id
      ) values (
        v_target.entry_id,
        'OFF',
        v_today_vn,
        v_today_vn,
        coalesce(v_note, 'Dự án chính từ chối đề nghị tăng cường'),
        v_target_latest_version + 1,
        p_app_user_id,
        null
      );
      perform pg_catalog.set_config('app.worker_identity_skip_transfer_eval', '', true);
    elsif v_target.first_work_date > v_today_vn then
      v_void_reason_id := public.direct_entry_reason(
        p_app_user_id,
        coalesce(v_note, 'Dự án chính từ chối đề nghị tăng cường')
      );
      update public.direct_entries
         set voided_at = now(),
             voided_by_user_id = p_app_user_id,
             void_reason_id = v_void_reason_id,
             version = version + 1
       where entry_id = v_target.entry_id
         and voided_at is null;
    end if;

    insert into public.direct_entry_audit_events (
      auth_subject, app_user_id, action, capability, resource_ref,
      scope_kind, outcome, reason_id, changed_fields
    ) values (
      p_auth_subject,
      p_app_user_id,
      'worker_identity_confirm_temporary_loan',
      'entry_privileged_edit',
      v_target.entry_id::text,
      case when v_is_full_admin then 'all' else 'project' end,
      'APPLIED',
      public.direct_entry_reason(p_app_user_id, coalesce(v_note, 'Từ chối đề nghị tăng cường')),
      array['temporary_loan_rejected']
    );

    v_result := pg_catalog.jsonb_build_object(
      'decision', 'REJECT',
      'changed', true,
      'replayed', false,
      'target_entry_id', v_target.entry_id,
      'home_entry_id', v_home.entry_id,
      'home_project_name', coalesce(v_home_project_name, v_home.project_id),
      'target_project_name', coalesce(v_target_project_name, v_target.project_id),
      'intake_confirmation_status', 'PENDING',
      'counts_for_recruitment_kpi', false,
      'duplicate_kpi_suppressed', false,
      'notifications_resolved_count', v_resolved_count
    );
  end if;

  if v_key is not null then
    perform public.direct_entry_idempotency_finish(
      p_app_user_id, 'worker_identity_confirm_temporary_loan', v_key, v_result
    );
  end if;

  return v_result;
end;
$function$;

revoke all on function public.worker_identity_confirm_temporary_loan(uuid, uuid, uuid, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_confirm_temporary_loan(uuid, uuid, uuid, text, text, text)
  to service_role;

-- ---------------------------------------------------------------------------
-- 7. worker_identity_batch_commit: Closed-Episode Overlap Guard (Existing + In-Batch)
-- ---------------------------------------------------------------------------

create or replace function public.worker_identity_batch_commit(
  p_actor_app_user_id uuid,
  p_idempotency_key text,
  p_submission_state text,
  p_rows jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth_subject uuid;
  v_authz_managed boolean := false;
  v_key text := nullif(pg_catalog.btrim(coalesce(p_idempotency_key, '')), '');
  v_submission_state text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_submission_state, '')));
  v_auth_date date := public.direct_entry_authorization_date();
  v_trim_chars text := E' \t\n\r' || chr(11) || chr(12) || chr(160) || chr(5760)
    || chr(8192) || chr(8193) || chr(8194) || chr(8195) || chr(8196) || chr(8197)
    || chr(8198) || chr(8199) || chr(8200) || chr(8201) || chr(8202) || chr(8232)
    || chr(8233) || chr(8239) || chr(8287) || chr(12288) || chr(65279);
  v_row_count integer;
  v_item record;
  v_in_batch_conflict record;
  v_row_index integer;
  v_cccd_12 text;
  v_display_name text;
  v_dob date;
  v_gender text;
  v_phone text;
  v_address text;
  v_issued_at date;
  v_issued_place text;
  v_project_id text;
  v_first_work_date date;
  v_create_auth text;
  v_recruiter_id uuid;
  v_requested_team_id uuid;
  v_requested_provider text;
  v_provider_type text;
  v_team_id uuid;
  v_vendor_id text;
  v_collaborator_id text;
  v_labor_type text;
  v_employment_status text;
  v_leave_date date;
  v_leave_reason_text text;
  v_general_note text;
  v_payment jsonb;
  v_payment_state text;
  v_account_number text;
  v_bank_id text;
  v_bank_name text;
  v_account_holder_name text;
  v_batch_key text;
  v_seen_keys text[] := '{}'::text[];
  v_norm_rows jsonb := '[]'::jsonb;
  v_prior jsonb;
  v_distinct_cccds text[] := '{}'::text[];
  v_cccd text;
  v_existing_worker_ids uuid[] := '{}'::uuid[];
  v_cccd_inspect_rec record;
  v_inspect jsonb;
  v_cccd_worker_map jsonb := '{}'::jsonb;
  v_existing_worker_id uuid;
  v_submission_id uuid := gen_random_uuid();
  v_wp public.worker_profiles%rowtype;
  v_created_profile boolean;
  v_created jsonb;
  v_worker_id uuid;
  v_before jsonb;
  v_next_display_name text;
  v_next_display_name_norm text;
  v_next_dob date;
  v_next_gender text;
  v_next_phone text;
  v_next_address text;
  v_next_issued_at date;
  v_next_issued_place text;
  v_changed_fields text[];
  v_distinct_years integer[] := '{}'::integer[];
  v_year integer;
  v_sequence integer;
  v_employee_code text;
  v_worker_details jsonb;
  v_candidate_id uuid;
  v_entry_id uuid;
  v_revision_id uuid;
  v_submission_revision_id uuid;
  v_written_items jsonb := '[]'::jsonb;
  v_final_items jsonb := '[]'::jsonb;
  v_result jsonb;
begin
  if p_actor_app_user_id is null then
    raise exception 'WORKER_IDENTITY_INTAKE_DENIED' using errcode = '42501';
  end if;

  select u.auth_subject, coalesce(u.authz_managed, false)
    into v_auth_subject, v_authz_managed
    from public.direct_entry_app_users u
   where u.app_user_id = p_actor_app_user_id
     and u.enabled;

  if not found or v_auth_subject is null then
    raise exception 'WORKER_IDENTITY_INTAKE_DENIED' using errcode = '42501';
  end if;

  if not public.worker_identity__internal_can_intake(v_auth_subject, p_actor_app_user_id) then
    raise exception 'WORKER_IDENTITY_INTAKE_DENIED' using errcode = '42501';
  end if;

  if v_key is null or pg_catalog.length(v_key) > 128 then
    raise exception 'IDEMPOTENCY_KEY_INVALID' using errcode = '22023';
  end if;

  if v_submission_state not in ('DRAFT', 'SUBMITTED') then
    raise exception 'SUBMISSION_STATE_INVALID' using errcode = '22023';
  end if;

  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'BATCH_ROWS_INVALID' using errcode = '22023';
  end if;

  v_row_count := pg_catalog.jsonb_array_length(p_rows);
  if v_row_count < 1 then
    raise exception 'BATCH_ROWS_INVALID' using errcode = '22023';
  end if;
  if v_row_count > 100 then
    raise exception 'BATCH_ROW_LIMIT_EXCEEDED' using errcode = '22023';
  end if;

  if public.direct_entry_contains_authority(p_rows) then
    raise exception 'CLIENT_AUTHORITY_FIELD_FORBIDDEN' using errcode = '22023';
  end if;

  -- Phase A: Validate every row before idempotency & locking so bad payloads fail atomically with row_index
  for v_item in
    select elem, ord
      from pg_catalog.jsonb_array_elements(p_rows) with ordinality as t(elem, ord)
     order by ord asc
  loop
    if jsonb_typeof(v_item.elem) <> 'object' then
      raise exception 'BATCH_ROW_INVALID'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_item.ord - 1, 'code', 'BATCH_ROW_INVALID')::text;
    end if;

    if not (v_item.elem ? 'row_index')
       or jsonb_typeof(v_item.elem->'row_index') <> 'number'
       or (v_item.elem->>'row_index') !~ '^-?[0-9]+$' then
      raise exception 'BATCH_ROW_INVALID'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_item.ord - 1, 'code', 'BATCH_ROW_INVALID')::text;
    end if;
    v_row_index := (v_item.elem->>'row_index')::integer;

    if v_item.elem ?| array['worker_code', 'identity_status', 'merged_into_worker_id', 'profile_candidate_id', 'version', 'worker_id'] then
      raise exception 'WORKER_PROFILE_FIELD_FORBIDDEN'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'WORKER_PROFILE_FIELD_FORBIDDEN')::text;
    end if;

    if (v_item.elem - array[
      'row_index', 'national_id', 'display_name', 'date_of_birth', 'gender',
      'phone', 'address', 'national_id_issued_at', 'national_id_issued_place',
      'project_id', 'first_work_date', 'recruiter_id', 'labor_type',
      'team_id', 'provider_type', 'collaborator_id',
      'employment_status', 'leave_date', 'leave_reason_text',
      'general_note', 'payment'
    ]) <> '{}'::jsonb then
      raise exception 'BATCH_ROW_INVALID'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'BATCH_ROW_INVALID')::text;
    end if;

    if not (v_item.elem ? 'national_id') or jsonb_typeof(v_item.elem->'national_id') <> 'string' then
      raise exception 'WORKER_NATIONAL_ID_INVALID'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'WORKER_NATIONAL_ID_INVALID')::text;
    end if;
    v_cccd_12 := public.worker_identity_normalize_cccd_12(v_item.elem->>'national_id');
    if v_cccd_12 is null then
      raise exception 'WORKER_NATIONAL_ID_INVALID'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'WORKER_NATIONAL_ID_INVALID')::text;
    end if;

    if not (v_item.elem ? 'display_name') or jsonb_typeof(v_item.elem->'display_name') <> 'string' then
      raise exception 'WORKER_DISPLAY_NAME_INVALID'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'WORKER_DISPLAY_NAME_INVALID')::text;
    end if;
    v_display_name := pg_catalog.regexp_replace(
      pg_catalog.btrim(normalize(v_item.elem->>'display_name', NFC)),
      '\s+', ' ', 'g'
    );
    if pg_catalog.length(v_display_name) not between 1 and 256 or v_display_name ~ '[[:cntrl:]]' then
      raise exception 'WORKER_DISPLAY_NAME_INVALID'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'WORKER_DISPLAY_NAME_INVALID')::text;
    end if;

    v_dob := null;
    if v_item.elem ? 'date_of_birth' and jsonb_typeof(v_item.elem->'date_of_birth') <> 'null' then
      if jsonb_typeof(v_item.elem->'date_of_birth') <> 'string' then
        raise exception 'WORKER_DATE_OF_BIRTH_INVALID'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'WORKER_DATE_OF_BIRTH_INVALID')::text;
      end if;
      begin
        v_dob := public.worker_identity__internal_parse_iso_date(v_item.elem->>'date_of_birth', 'WORKER_DATE_OF_BIRTH_INVALID');
      exception when invalid_parameter_value then
        raise exception 'WORKER_DATE_OF_BIRTH_INVALID'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'WORKER_DATE_OF_BIRTH_INVALID')::text;
      end;
    end if;

    v_gender := null;
    if v_item.elem ? 'gender' and jsonb_typeof(v_item.elem->'gender') <> 'null' then
      if jsonb_typeof(v_item.elem->'gender') <> 'string' then
        raise exception 'WORKER_GENDER_INVALID'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'WORKER_GENDER_INVALID')::text;
      end if;
      v_gender := nullif(pg_catalog.btrim(v_item.elem->>'gender'), '');
      if v_gender is not null and v_gender not in ('MALE', 'FEMALE', 'OTHER') then
        raise exception 'WORKER_GENDER_INVALID'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'WORKER_GENDER_INVALID')::text;
      end if;
    end if;

    v_phone := null;
    if v_item.elem ? 'phone' and jsonb_typeof(v_item.elem->'phone') <> 'null' then
      if jsonb_typeof(v_item.elem->'phone') <> 'string' then
        raise exception 'WORKER_PHONE_INVALID'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'WORKER_PHONE_INVALID')::text;
      end if;
      v_phone := nullif(pg_catalog.btrim(v_item.elem->>'phone'), '');
      if v_phone is not null and (pg_catalog.length(v_phone) > 64 or v_phone ~ '[[:cntrl:]]') then
        raise exception 'WORKER_PHONE_INVALID'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'WORKER_PHONE_INVALID')::text;
      end if;
    end if;

    v_address := null;
    if v_item.elem ? 'address' and jsonb_typeof(v_item.elem->'address') <> 'null' then
      if jsonb_typeof(v_item.elem->'address') <> 'string' then
        raise exception 'WORKER_ADDRESS_INVALID'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'WORKER_ADDRESS_INVALID')::text;
      end if;
      v_address := nullif(pg_catalog.btrim(v_item.elem->>'address'), '');
      if v_address is not null and (pg_catalog.length(v_address) > 1024 or v_address ~ '[[:cntrl:]]') then
        raise exception 'WORKER_ADDRESS_INVALID'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'WORKER_ADDRESS_INVALID')::text;
      end if;
    end if;

    v_issued_at := null;
    if v_item.elem ? 'national_id_issued_at' and jsonb_typeof(v_item.elem->'national_id_issued_at') <> 'null' then
      if jsonb_typeof(v_item.elem->'national_id_issued_at') <> 'string' then
        raise exception 'WORKER_ISSUED_AT_INVALID'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'WORKER_ISSUED_AT_INVALID')::text;
      end if;
      begin
        v_issued_at := public.worker_identity__internal_parse_iso_date(v_item.elem->>'national_id_issued_at', 'WORKER_ISSUED_AT_INVALID');
      exception when invalid_parameter_value then
        raise exception 'WORKER_ISSUED_AT_INVALID'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'WORKER_ISSUED_AT_INVALID')::text;
      end;
    end if;

    v_issued_place := null;
    if v_item.elem ? 'national_id_issued_place' and jsonb_typeof(v_item.elem->'national_id_issued_place') <> 'null' then
      if jsonb_typeof(v_item.elem->'national_id_issued_place') <> 'string' then
        raise exception 'WORKER_ISSUED_PLACE_INVALID'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'WORKER_ISSUED_PLACE_INVALID')::text;
      end if;
      v_issued_place := nullif(pg_catalog.btrim(v_item.elem->>'national_id_issued_place'), '');
      if v_issued_place is not null and (pg_catalog.length(v_issued_place) > 256 or v_issued_place ~ '[[:cntrl:]]') then
        raise exception 'WORKER_ISSUED_PLACE_INVALID'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'WORKER_ISSUED_PLACE_INVALID')::text;
      end if;
    end if;

    if not (v_item.elem ? 'project_id') or jsonb_typeof(v_item.elem->'project_id') <> 'string' then
      raise exception 'PROJECT_NOT_ACTIVE'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'PROJECT_NOT_ACTIVE')::text;
    end if;
    v_project_id := nullif(pg_catalog.btrim(v_item.elem->>'project_id'), '');
    if v_project_id is null
       or v_project_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
       or not exists (
         select 1 from public.direct_entry_projects p
          where p.project_id = v_project_id and p.active
       ) then
      raise exception 'PROJECT_NOT_ACTIVE'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'PROJECT_NOT_ACTIVE')::text;
    end if;

    if not (v_item.elem ? 'first_work_date') or jsonb_typeof(v_item.elem->'first_work_date') <> 'string' then
      raise exception 'PROFILE_DATE_INVALID'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'PROFILE_DATE_INVALID')::text;
    end if;
    begin
      v_first_work_date := public.worker_identity__internal_parse_iso_date(v_item.elem->>'first_work_date', 'PROFILE_DATE_INVALID');
    exception when invalid_parameter_value then
      raise exception 'PROFILE_DATE_INVALID'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'PROFILE_DATE_INVALID')::text;
    end;
    if v_first_work_date is null then
      raise exception 'PROFILE_DATE_INVALID'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'PROFILE_DATE_INVALID')::text;
    end if;

    if not public.direct_entry_actor_can_access_project(p_actor_app_user_id, v_project_id) then
      raise exception 'PROJECT_SCOPE_DENIED'
        using errcode = '42501',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'PROJECT_SCOPE_DENIED')::text;
    end if;

    begin
      v_create_auth := public.direct_entry_create_authority(
        v_auth_subject, p_actor_app_user_id, v_project_id, v_first_work_date
      );
    exception when insufficient_privilege then
      raise exception 'PROJECT_SCOPE_DENIED'
        using errcode = '42501',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'PROJECT_SCOPE_DENIED')::text;
    end;

    if not (v_item.elem ? 'recruiter_id')
       or jsonb_typeof(v_item.elem->'recruiter_id') <> 'string'
       or coalesce(v_item.elem->>'recruiter_id', '') !~*
          '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
      raise exception 'RECRUITER_NOT_ACTIVE'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'RECRUITER_NOT_ACTIVE')::text;
    end if;
    v_recruiter_id := (v_item.elem->>'recruiter_id')::uuid;
    if not exists (
      select 1 from public.recruiters r
       where r.recruiter_id = v_recruiter_id and r.active
    ) then
      raise exception 'RECRUITER_NOT_ACTIVE'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'RECRUITER_NOT_ACTIVE')::text;
    end if;

    v_requested_team_id := null;
    if v_item.elem ? 'team_id' and jsonb_typeof(v_item.elem->'team_id') <> 'null' then
      if jsonb_typeof(v_item.elem->'team_id') <> 'string'
         or coalesce(v_item.elem->>'team_id', '') !~*
            '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
        raise exception 'RECRUITER_MEMBERSHIP_INVALID'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'RECRUITER_MEMBERSHIP_INVALID')::text;
      end if;
      v_requested_team_id := (v_item.elem->>'team_id')::uuid;
    end if;

    v_requested_provider := null;
    if v_item.elem ? 'provider_type' and jsonb_typeof(v_item.elem->'provider_type') <> 'null' then
      if jsonb_typeof(v_item.elem->'provider_type') <> 'string' then
        raise exception 'PROVIDER_TYPE_INVALID'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'PROVIDER_TYPE_INVALID')::text;
      end if;
      v_requested_provider := pg_catalog.lower(pg_catalog.btrim(v_item.elem->>'provider_type'));
      if v_requested_provider not in ('hrp', 'vendor', 'ctv') then
        raise exception 'PROVIDER_TYPE_INVALID'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'PROVIDER_TYPE_INVALID')::text;
      end if;
    end if;

    if (v_item.elem ? 'collaborator_id')
       and jsonb_typeof(v_item.elem->'collaborator_id') not in ('string', 'null') then
      raise exception 'BATCH_ROW_INVALID'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'BATCH_ROW_INVALID')::text;
    end if;

    begin
      select rs.provider_type, rs.team_id, rs.vendor_id
        into v_provider_type, v_team_id, v_vendor_id
        from public.direct_entry__internal_resolve_recruiter_source(
          v_recruiter_id, '22023', 'RECRUITER_MEMBERSHIP_INVALID', 'RECRUITER_MEMBERSHIP_INVALID'
        ) rs;
    exception when invalid_parameter_value then
      raise exception 'RECRUITER_MEMBERSHIP_INVALID'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'RECRUITER_MEMBERSHIP_INVALID')::text;
    end;

    if v_requested_team_id is not null and v_requested_team_id is distinct from v_team_id then
      raise exception 'RECRUITER_MEMBERSHIP_INVALID'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'RECRUITER_MEMBERSHIP_INVALID')::text;
    end if;

    if v_requested_provider = 'vendor' and v_provider_type <> 'vendor' then
      raise exception 'RECRUITER_MEMBERSHIP_INVALID'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'RECRUITER_MEMBERSHIP_INVALID')::text;
    elsif v_requested_provider in ('hrp', 'ctv') and v_provider_type <> 'hrp' then
      raise exception 'RECRUITER_MEMBERSHIP_INVALID'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'RECRUITER_MEMBERSHIP_INVALID')::text;
    end if;

    begin
      v_collaborator_id := public.direct_entry_resolve_entry_collaborator_id(
        case when jsonb_typeof(v_item.elem->'collaborator_id') = 'string'
          then v_item.elem->>'collaborator_id' else null end,
        v_provider_type,
        true
      );
    exception when invalid_parameter_value then
      raise exception 'BATCH_ROW_INVALID'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'BATCH_ROW_INVALID')::text;
    end;
    if v_requested_provider = 'ctv' and v_collaborator_id is null then
      raise exception 'COLLABORATOR_REQUIRED'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'COLLABORATOR_REQUIRED')::text;
    end if;

    if not (v_item.elem ? 'labor_type') or jsonb_typeof(v_item.elem->'labor_type') <> 'string' then
      raise exception 'LABOR_TYPE_INVALID'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'LABOR_TYPE_INVALID')::text;
    end if;
    v_labor_type := nullif(pg_catalog.btrim(v_item.elem->>'labor_type'), '');
    if v_labor_type is null or not public.direct_entry_is_active_labor_type(v_labor_type) then
      raise exception 'LABOR_TYPE_INVALID'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'LABOR_TYPE_INVALID')::text;
    end if;

    v_employment_status := 'ON';
    v_leave_date := null;
    v_leave_reason_text := null;
    if v_item.elem ? 'employment_status' and jsonb_typeof(v_item.elem->'employment_status') <> 'null' then
      if jsonb_typeof(v_item.elem->'employment_status') <> 'string' then
        raise exception 'EMPLOYMENT_STATUS_INVALID'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'EMPLOYMENT_STATUS_INVALID')::text;
      end if;
      v_employment_status := pg_catalog.upper(pg_catalog.btrim(v_item.elem->>'employment_status'));
      if v_employment_status not in ('ON', 'UNCONFIRMED', 'OFF') then
        raise exception 'EMPLOYMENT_STATUS_INVALID'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'EMPLOYMENT_STATUS_INVALID')::text;
      end if;
    end if;

    if v_employment_status = 'OFF' then
      if v_create_auth <> 'manager' then
        if not v_authz_managed or not (
          public.direct_entry_authz__internal_has_paired_capability(p_actor_app_user_id, 'employment_status.apply', 'ALL', null)
          or public.direct_entry_authz__internal_has_paired_capability(p_actor_app_user_id, 'employment_status.apply', 'OWN', null)
        ) then
          raise exception 'CAPABILITY_DENIED'
            using errcode = '42501',
                  detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'CAPABILITY_DENIED')::text;
        end if;
      end if;

      if jsonb_typeof(v_item.elem->'leave_date') <> 'string' then
        raise exception 'OFF_REQUIRES_DATE_AND_REASON'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'OFF_REQUIRES_DATE_AND_REASON')::text;
      end if;
      begin
        v_leave_date := public.worker_identity__internal_parse_iso_date(
          v_item.elem->>'leave_date', 'OFF_REQUIRES_DATE_AND_REASON'
        );
      exception when invalid_parameter_value then
        raise exception 'OFF_REQUIRES_DATE_AND_REASON'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'OFF_REQUIRES_DATE_AND_REASON')::text;
      end;
      v_leave_reason_text := case when jsonb_typeof(v_item.elem->'leave_reason_text') = 'string'
        then nullif(pg_catalog.btrim(v_item.elem->>'leave_reason_text'), '') else null end;
      if v_leave_date is null
         or v_leave_date < v_first_work_date
         or v_leave_date > v_auth_date
         or v_leave_reason_text is null
         or pg_catalog.length(v_leave_reason_text) > 4000 then
        raise exception 'OFF_REQUIRES_DATE_AND_REASON'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'OFF_REQUIRES_DATE_AND_REASON')::text;
      end if;
    elsif (v_item.elem ? 'leave_date' and jsonb_typeof(v_item.elem->'leave_date') <> 'null')
          or (v_item.elem ? 'leave_reason_text' and jsonb_typeof(v_item.elem->'leave_reason_text') <> 'null') then
      raise exception 'BATCH_ROW_INVALID'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'BATCH_ROW_INVALID')::text;
    end if;

    v_general_note := null;
    if v_item.elem ? 'general_note' and jsonb_typeof(v_item.elem->'general_note') <> 'null' then
      if jsonb_typeof(v_item.elem->'general_note') <> 'string' then
        raise exception 'GENERAL_NOTE_TOO_LONG'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'GENERAL_NOTE_TOO_LONG')::text;
      end if;
      v_general_note := nullif(pg_catalog.btrim(v_item.elem->>'general_note'), '');
      if v_general_note is not null and pg_catalog.length(v_general_note) > 4000 then
        raise exception 'GENERAL_NOTE_TOO_LONG'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'GENERAL_NOTE_TOO_LONG')::text;
      end if;
    end if;

    v_payment := nullif(v_item.elem->'payment', 'null'::jsonb);
    v_payment_state := null;
    v_account_number := null;
    v_bank_id := null;
    v_bank_name := null;
    v_account_holder_name := null;
    if v_payment is not null then
      if jsonb_typeof(v_payment) <> 'object'
         or (v_payment - array['state', 'account_number', 'bank_id', 'bank_name', 'account_holder_name']) <> '{}'::jsonb
         or not (v_payment ? 'state') then
        raise exception 'PAYMENT_DETAILS_INVALID'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'PAYMENT_DETAILS_INVALID')::text;
      end if;
      v_payment_state := v_payment->>'state';
      if v_payment_state not in ('omitted', 'unknown', 'intentionally_blank', 'provided') then
        raise exception 'PAYMENT_DETAILS_INVALID'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'PAYMENT_DETAILS_INVALID')::text;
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
        raise exception 'PAYMENT_DETAILS_INVALID'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'PAYMENT_DETAILS_INVALID')::text;
      end if;
      if v_bank_id is not null and not exists (
        select 1 from public.direct_entry_banks b
         where b.bank_id = v_bank_id and b.active
      ) then
        raise exception 'BANK_NOT_ACTIVE'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'BANK_NOT_ACTIVE')::text;
      end if;
      if v_payment_state <> 'provided' then
        if v_account_number is not null or v_bank_id is not null or v_bank_name is not null or v_account_holder_name is not null then
          raise exception 'PAYMENT_DETAILS_INVALID'
            using errcode = '22023',
                  detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'PAYMENT_DETAILS_INVALID')::text;
        end if;
      elsif v_account_number is null and v_bank_name is null and v_account_holder_name is null then
        if v_bank_id is not null then
          raise exception 'PAYMENT_DETAILS_INVALID'
            using errcode = '22023',
                  detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'PAYMENT_DETAILS_INVALID')::text;
        end if;
        v_payment_state := 'omitted';
      end if;
    end if;

    v_batch_key := v_cccd_12 || '|' || v_project_id || '|' || pg_catalog.to_char(v_first_work_date, 'YYYY-MM-DD');
    if v_batch_key = any(v_seen_keys) then
      raise exception 'WORKER_DUPLICATE_EPISODE'
        using errcode = 'PT409',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'WORKER_DUPLICATE_EPISODE')::text;
    end if;
    v_seen_keys := pg_catalog.array_append(v_seen_keys, v_batch_key);

    v_norm_rows := v_norm_rows || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'row_index', v_row_index,
        'national_id', v_cccd_12,
        'display_name', v_display_name,
        'date_of_birth', case when v_dob is null then null else pg_catalog.to_char(v_dob, 'YYYY-MM-DD') end,
        'gender', v_gender,
        'phone', v_phone,
        'address', v_address,
        'national_id_issued_at', case when v_issued_at is null then null else pg_catalog.to_char(v_issued_at, 'YYYY-MM-DD') end,
        'national_id_issued_place', v_issued_place,
        'project_id', v_project_id,
        'first_work_date', pg_catalog.to_char(v_first_work_date, 'YYYY-MM-DD'),
        'recruiter_id', v_recruiter_id,
        'team_id', v_team_id,
        'provider_type', v_provider_type,
        'vendor_id', v_vendor_id,
        'collaborator_id', v_collaborator_id,
        'labor_type', v_labor_type,
        'employment_status', v_employment_status,
        'leave_date', case when v_leave_date is null then null else pg_catalog.to_char(v_leave_date, 'YYYY-MM-DD') end,
        'leave_reason_text', v_leave_reason_text,
        'general_note', v_general_note,
        'payment_state', v_payment_state,
        'account_number', v_account_number,
        'bank_id', v_bank_id,
        'bank_name', v_bank_name,
        'account_holder_name', v_account_holder_name
      )
    );
  end loop;

  -- In-batch closed-episode overlap guard
  select (r2.elem->>'row_index')::integer as row_index,
         (r1.elem->>'project_id') as conflicting_project_id,
         (r1.elem->>'first_work_date') as closed_start_date,
         (r1.elem->>'leave_date') as closed_end_date
    into v_in_batch_conflict
    from pg_catalog.jsonb_array_elements(v_norm_rows) with ordinality as r1(elem, ord1)
    join pg_catalog.jsonb_array_elements(v_norm_rows) with ordinality as r2(elem, ord2)
      on r1.ord1 <> r2.ord2
     and r1.elem->>'national_id' = r2.elem->>'national_id'
   where r1.elem->>'employment_status' = 'OFF'
     and (r2.elem->>'first_work_date')::date <= (r1.elem->>'leave_date')::date
     and (
       (r2.elem->>'employment_status') <> 'OFF'
       or (r1.elem->>'first_work_date')::date <= (r2.elem->>'leave_date')::date
     )
   order by r2.ord2 asc, r1.ord1 asc
   limit 1;

  if found then
    raise exception 'worker_closed_episode_overlap'
      using errcode = '23P01',
            detail = pg_catalog.jsonb_build_object(
              'row_index', v_in_batch_conflict.row_index,
              'code', 'WORKER_CLOSED_EPISODE_OVERLAP',
              'conflicting_project_id', v_in_batch_conflict.conflicting_project_id,
              'closed_start_date', v_in_batch_conflict.closed_start_date,
              'closed_end_date', v_in_batch_conflict.closed_end_date
            )::text;
  end if;

  -- Phase B: Idempotency check
  begin
    v_prior := public.direct_entry_idempotency_begin(
      p_actor_app_user_id,
      'worker_identity_batch_commit',
      v_key,
      public.direct_entry_payload_hash(
        pg_catalog.jsonb_build_object(
          'submission_state', v_submission_state,
          'rows', v_norm_rows
        )
      )
    );
  exception when invalid_parameter_value then
    if sqlerrm = 'idempotency key reused with different input' then
      raise exception 'IDEMPOTENCY_CONFLICT' using errcode = 'PT409';
    end if;
    raise;
  end;

  if v_prior is not null then
    return v_prior || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  -- Phase C: Global lock hierarchy
  select coalesce(pg_catalog.array_agg(c order by c collate "C" asc), '{}'::text[])
    into v_distinct_cccds
    from (
      select distinct (r->>'national_id') as c
        from pg_catalog.jsonb_array_elements(v_norm_rows) as r
    ) d;

  foreach v_cccd in array v_distinct_cccds loop
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('worker_cccd:' || v_cccd, 0)
    );
  end loop;

  perform public.worker_identity__internal_lock_cccds(v_distinct_cccds);

  select coalesce(pg_catalog.array_agg(wp.worker_id order by wp.worker_id asc), '{}'::uuid[])
    into v_existing_worker_ids
    from public.worker_profiles wp
   where wp.national_id_kind = 'CCCD_12'
     and wp.national_id_normalized = any(v_distinct_cccds)
     and wp.merged_into_worker_id is null;

  if pg_catalog.cardinality(v_existing_worker_ids) > 0 then
    perform 1
      from public.worker_profiles wp
     where wp.worker_id = any(v_existing_worker_ids)
     order by wp.worker_id asc
     for update;

    perform 1
      from public.direct_entries e
     where e.worker_id = any(v_existing_worker_ids)
     order by e.entry_id asc
     for update;
  end if;

  -- Phase D: Under locks, fail-closed verification across ALL rows before ANY write
  for v_cccd_inspect_rec in
    select (r->>'national_id') as cccd,
           min((r->>'row_index')::integer) as first_row_index
      from pg_catalog.jsonb_array_elements(v_norm_rows) as r
     group by (r->>'national_id')
     order by min((r->>'row_index')::integer) asc
  loop
    v_inspect := public.worker_identity__internal_inspect_cccd(v_cccd_inspect_rec.cccd);
    if v_inspect->>'status' = 'NEEDS_RECONCILIATION' then
      raise exception 'WORKER_IDENTITY_REVIEW_REQUIRED'
        using errcode = 'PT409',
              detail = pg_catalog.jsonb_build_object(
                'row_index', v_cccd_inspect_rec.first_row_index,
                'code', 'WORKER_IDENTITY_REVIEW_REQUIRED'
              )::text;
    elsif v_inspect->>'status' = 'EXISTING_PROFILE' then
      v_cccd_worker_map := pg_catalog.jsonb_set(
        v_cccd_worker_map,
        array[v_cccd_inspect_rec.cccd],
        pg_catalog.to_jsonb(v_inspect->>'worker_id'),
        true
      );
    end if;
  end loop;

  for v_item in
    select elem, ord
      from pg_catalog.jsonb_array_elements(v_norm_rows) with ordinality as t(elem, ord)
     order by ord asc
  loop
    v_cccd_12 := v_item.elem->>'national_id';
    v_row_index := (v_item.elem->>'row_index')::integer;
    if v_cccd_worker_map ? v_cccd_12 then
      v_existing_worker_id := (v_cccd_worker_map->>v_cccd_12)::uuid;
      if exists (
        select 1
          from public.direct_entries e
          join public.direct_entry_submissions s
            on s.submission_id = e.submission_id
         where e.worker_id = v_existing_worker_id
           and e.project_id = v_item.elem->>'project_id'
           and e.first_work_date = (v_item.elem->>'first_work_date')::date
           and e.deleted_at is null
           and e.voided_at is null
           and s.state in ('SUBMITTED', 'DRAFT', 'REVIEW')
      ) then
        raise exception 'WORKER_DUPLICATE_EPISODE'
          using errcode = 'PT409',
                detail = pg_catalog.jsonb_build_object(
                  'row_index', v_row_index,
                  'code', 'WORKER_DUPLICATE_EPISODE'
                )::text;
      end if;
    else
      v_existing_worker_id := null;
    end if;

    begin
      perform public.worker_identity__internal_assert_no_closed_episode_overlap(
        v_existing_worker_id,
        v_cccd_12,
        (v_item.elem->>'first_work_date')::date,
        case when v_item.elem->>'employment_status' = 'OFF' then (v_item.elem->>'leave_date')::date else null end,
        null,
        null,
        null
      );
    exception when sqlstate '23P01' then
      raise exception 'worker_closed_episode_overlap'
        using errcode = '23P01',
              detail = pg_catalog.jsonb_build_object(
                'row_index', v_row_index,
                'code', 'WORKER_CLOSED_EPISODE_OVERLAP'
              )::text;
    end;
  end loop;

  -- Pre-lock distinct employee_year counters
  select coalesce(pg_catalog.array_agg(yr order by yr asc), '{}'::integer[])
    into v_distinct_years
    from (
      select distinct extract(year from (r->>'first_work_date')::date)::integer as yr
        from pg_catalog.jsonb_array_elements(v_norm_rows) as r
    ) y;

  insert into public.direct_entry_employee_code_counters (employee_year, last_sequence)
  select yr, 0
    from pg_catalog.unnest(v_distinct_years) as yr
   order by yr asc
  on conflict (employee_year) do nothing;

  perform 1
    from public.direct_entry_employee_code_counters c
   where c.employee_year = any(v_distinct_years)
   order by c.employee_year asc
   for update;

  -- Phase E: Atomic batch write under ONE direct_entry_submissions row
  insert into public.direct_entry_submissions (
    submission_id, created_by_user_id, state, submitted_at
  ) values (
    v_submission_id,
    p_actor_app_user_id,
    v_submission_state,
    case when v_submission_state = 'SUBMITTED' then now() else null end
  );

  for v_item in
    select elem, ord
      from pg_catalog.jsonb_array_elements(v_norm_rows) with ordinality as t(elem, ord)
     order by ord asc
  loop
    v_row_index := (v_item.elem->>'row_index')::integer;
    v_cccd_12 := v_item.elem->>'national_id';
    v_display_name := v_item.elem->>'display_name';
    v_dob := case when v_item.elem->>'date_of_birth' is not null then (v_item.elem->>'date_of_birth')::date else null end;
    v_gender := v_item.elem->>'gender';
    v_phone := v_item.elem->>'phone';
    v_address := v_item.elem->>'address';
    v_issued_at := case when v_item.elem->>'national_id_issued_at' is not null then (v_item.elem->>'national_id_issued_at')::date else null end;
    v_issued_place := v_item.elem->>'national_id_issued_place';
    v_project_id := v_item.elem->>'project_id';
    v_first_work_date := (v_item.elem->>'first_work_date')::date;
    v_recruiter_id := (v_item.elem->>'recruiter_id')::uuid;
    v_team_id := case when v_item.elem->>'team_id' is not null then (v_item.elem->>'team_id')::uuid else null end;
    v_provider_type := v_item.elem->>'provider_type';
    v_vendor_id := v_item.elem->>'vendor_id';
    v_collaborator_id := v_item.elem->>'collaborator_id';
    v_labor_type := v_item.elem->>'labor_type';
    v_employment_status := v_item.elem->>'employment_status';
    v_leave_date := case when v_item.elem->>'leave_date' is not null then (v_item.elem->>'leave_date')::date else null end;
    v_leave_reason_text := v_item.elem->>'leave_reason_text';
    v_general_note := v_item.elem->>'general_note';
    v_payment_state := v_item.elem->>'payment_state';
    v_account_number := v_item.elem->>'account_number';
    v_bank_id := v_item.elem->>'bank_id';
    v_bank_name := v_item.elem->>'bank_name';
    v_account_holder_name := v_item.elem->>'account_holder_name';

    if v_cccd_worker_map ? v_cccd_12 then
      v_worker_id := (v_cccd_worker_map->>v_cccd_12)::uuid;
      v_created_profile := false;

      select wp.*
        into v_wp
        from public.worker_profiles wp
       where wp.worker_id = v_worker_id;

      v_changed_fields := '{}'::text[];
      v_next_display_name := v_wp.display_name;
      v_next_display_name_norm := v_wp.display_name_norm;
      if v_display_name is not null and v_display_name is distinct from v_wp.display_name then
        v_next_display_name := v_display_name;
        v_next_display_name_norm := public.worker_identity_normalize_name(v_display_name);
        v_changed_fields := pg_catalog.array_append(v_changed_fields, 'display_name');
      end if;

      v_next_dob := v_wp.date_of_birth;
      if v_dob is not null and v_dob is distinct from v_wp.date_of_birth then
        v_next_dob := v_dob;
        v_changed_fields := pg_catalog.array_append(v_changed_fields, 'date_of_birth');
      end if;

      v_next_gender := v_wp.gender;
      if v_gender is not null and v_gender is distinct from v_wp.gender then
        v_next_gender := v_gender;
        v_changed_fields := pg_catalog.array_append(v_changed_fields, 'gender');
      end if;

      v_next_phone := v_wp.phone;
      if v_phone is not null and v_phone is distinct from v_wp.phone then
        v_next_phone := v_phone;
        v_changed_fields := pg_catalog.array_append(v_changed_fields, 'phone');
      end if;

      v_next_address := v_wp.address;
      if v_address is not null and v_address is distinct from v_wp.address then
        v_next_address := v_address;
        v_changed_fields := pg_catalog.array_append(v_changed_fields, 'address');
      end if;

      v_next_issued_at := v_wp.national_id_issued_at;
      if v_issued_at is not null and v_issued_at is distinct from v_wp.national_id_issued_at then
        v_next_issued_at := v_issued_at;
        v_changed_fields := pg_catalog.array_append(v_changed_fields, 'national_id_issued_at');
      end if;

      v_next_issued_place := v_wp.national_id_issued_place;
      if v_issued_place is not null and v_issued_place is distinct from v_wp.national_id_issued_place then
        v_next_issued_place := v_issued_place;
        v_changed_fields := pg_catalog.array_append(v_changed_fields, 'national_id_issued_place');
      end if;

      if pg_catalog.cardinality(v_changed_fields) > 0 then
        v_before := pg_catalog.to_jsonb(v_wp);
        update public.worker_profiles
           set display_name = v_next_display_name,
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
          worker_id, version, source_flow, actor_user_id, changed_fields,
          before_snapshot, after_snapshot, reason_id, reason_note
        ) values (
          v_wp.worker_id, v_wp.version, 'INTAKE_UPDATE', p_actor_app_user_id, v_changed_fields,
          v_before, pg_catalog.to_jsonb(v_wp), null, 'batch_commit'
        );
      end if;
    else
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
        p_actor_app_user_id,
        'INTAKE_CREATE',
        null,
        'batch_commit'
      );
      v_worker_id := (v_created->>'worker_id')::uuid;
      v_created_profile := true;
      v_cccd_worker_map := pg_catalog.jsonb_set(
        v_cccd_worker_map,
        array[v_cccd_12],
        pg_catalog.to_jsonb(v_worker_id::text),
        true
      );

      select wp.*
        into v_wp
        from public.worker_profiles wp
       where wp.worker_id = v_worker_id;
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
      raise exception 'EMPLOYEE_CODE_SEQUENCE_EXHAUSTED'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'EMPLOYEE_CODE_SEQUENCE_EXHAUSTED')::text;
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
      raise exception 'WORKER_PROFILE_SNAPSHOT_INVALID'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'WORKER_PROFILE_SNAPSHOT_INVALID')::text;
    end if;

    insert into public.direct_entry_candidates default values
      returning candidate_id into v_candidate_id;

    insert into public.direct_entries (
      submission_id, candidate_id, created_by_user_id, project_id, first_work_date,
      employee_code, worker_details, recruiter_id, team_id, provider_type,
      vendor_id, collaborator_id, labor_type, general_note, worker_id
    ) values (
      v_submission_id, v_candidate_id, p_actor_app_user_id, v_project_id, v_first_work_date,
      v_employee_code, v_worker_details, v_recruiter_id, v_team_id, v_provider_type,
      v_vendor_id, v_collaborator_id, v_labor_type, v_general_note, v_worker_id
    ) returning entry_id into v_entry_id;

    if v_employment_status = 'OFF' then
      perform pg_catalog.set_config('app.worker_identity_skip_transfer_eval', 'true', true);
    end if;

    insert into public.direct_entry_employment_status_events (
      entry_id, status, effective_date, version, actor_user_id, reason_id
    ) values (
      v_entry_id,
      case when v_employment_status = 'UNCONFIRMED' then 'UNCONFIRMED' else 'ON' end,
      v_first_work_date,
      1,
      p_actor_app_user_id,
      null
    );

    if v_employment_status = 'OFF' then
      perform pg_catalog.set_config('app.worker_identity_skip_transfer_eval', '', true);

      insert into public.direct_entry_employment_status_events (
        entry_id, status, effective_date, leave_date, leave_reason_text,
        version, actor_user_id, reason_id
      ) values (
        v_entry_id, 'OFF', v_leave_date, v_leave_date, v_leave_reason_text,
        2, p_actor_app_user_id, null
      );
    end if;

    if v_submission_state = 'SUBMITTED' then
      perform public.worker_identity__internal_auto_link_worker_account_entry(v_entry_id);
    end if;

    if v_payment_state is not null and v_payment_state <> 'omitted' then
      insert into public.direct_entry_payments (
        entry_id, state, account_number, bank_id, bank_name, account_holder_name
      ) values (
        v_entry_id, v_payment_state, v_account_number, v_bank_id, v_bank_name, v_account_holder_name
      );
    end if;

    insert into public.direct_entry_cccd_reconciliations (
      entry_id, candidate_id, status, entered_national_id
    ) values (
      v_entry_id, v_candidate_id, 'PENDING', v_cccd_12
    )
    on conflict (entry_id) do update
      set entered_national_id = excluded.entered_national_id,
          updated_at = pg_catalog.clock_timestamp();

    perform public.worker_identity__internal_register_entry_alias(
      v_worker_id, v_entry_id, v_employee_code
    );

    v_revision_id := public.direct_entry_write_revision(
      v_entry_id, p_actor_app_user_id, null, null,
      public.direct_entry_entry_snapshot(v_entry_id), 1
    );

    v_written_items := v_written_items || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'row_index', v_row_index,
        'worker_id', v_worker_id,
        'worker_code', v_wp.worker_code,
        'entry_id', v_entry_id,
        'employee_code', v_employee_code,
        'created_profile', v_created_profile
      )
    );
  end loop;

  v_submission_revision_id := public.direct_entry_write_submission_revision(
    v_submission_id, p_actor_app_user_id, null, null,
    pg_catalog.jsonb_build_object(
      'state', v_submission_state,
      'version', 1,
      'entry_count', v_row_count,
      'submitted_at', case when v_submission_state = 'SUBMITTED' then now() else null end
    ),
    1
  );

  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref,
    scope_kind, outcome, reason_id, submission_revision_id, changed_fields
  ) values (
    v_auth_subject,
    p_actor_app_user_id,
    'worker_identity_batch_commit',
    'entry_create',
    v_submission_id::text,
    'own',
    'APPLIED',
    null,
    v_submission_revision_id,
    array['batch_entries_created', 'worker_id_linked']
  );

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'row_index', (w.item->>'row_index')::integer,
               'worker_id', (w.item->>'worker_id')::uuid,
               'worker_code', w.item->>'worker_code',
               'entry_id', e.entry_id,
               'employee_code', w.item->>'employee_code',
               'created_profile', (w.item->>'created_profile')::boolean,
               'intake_confirmation_status', e.intake_confirmation_status,
               'transfer_source_entry_id', e.transfer_source_entry_id,
               'reconciliation_hold_id', h.hold_id
             )
             order by w.ord asc
           ),
           '[]'::jsonb
         )
    into v_final_items
    from pg_catalog.jsonb_array_elements(v_written_items) with ordinality as w(item, ord)
    join public.direct_entries e
      on e.entry_id = (w.item->>'entry_id')::uuid
    left join lateral (
      select rh.hold_id
        from public.worker_identity_review_holds rh
       where rh.target_entry_id = e.entry_id
         and rh.hold_status = 'OPEN'
         and rh.hold_reason = 'AMBIGUOUS_MULTI_SOURCE_TRANSFER'
       limit 1
    ) h on true;

  v_result := pg_catalog.jsonb_build_object(
    'ok', true,
    'replayed', false,
    'submission_id', v_submission_id,
    'state', v_submission_state,
    'version', 1,
    'items', v_final_items
  );

  perform public.direct_entry_idempotency_finish(
    p_actor_app_user_id, 'worker_identity_batch_commit', v_key, v_result
  );

  return v_result;
end;
$function$;

revoke all on function public.worker_identity_batch_commit(uuid, text, text, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_batch_commit(uuid, text, text, jsonb)
  to service_role;

-- ---------------------------------------------------------------------------
-- 7. Full-Profile Batch OFF Backfill Candidate End Date Propagator
-- ---------------------------------------------------------------------------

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

    if v_status = 'OFF' and v_leave_date is not null then
      perform pg_catalog.set_config('app.worker_identity_candidate_end_date', v_leave_date::text, true);
    else
      perform pg_catalog.set_config('app.worker_identity_candidate_end_date', '', true);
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

    perform pg_catalog.set_config('app.worker_identity_candidate_end_date', '', true);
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

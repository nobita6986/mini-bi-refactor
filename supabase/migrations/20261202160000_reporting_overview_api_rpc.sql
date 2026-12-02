-- Reporting Overview API RPC (#280):
-- Server-aggregated overview RPC for Mobile / API consumers supporting:
--   - `all` scope (entry_admin | report_analytics_view at ALL)
--   - non-`all` union (`team` U `managed` U `recruited`) deduplicated once by `entry_id`
--   - 3-channel provider filter (`all`, `hrp_direct`, `hrp_ctv`, `vendor`)
--   - WF-01 snapshot at `as_of_date = coalesce(p_to_date, direct_entry_authorization_date())`
--   - WF-02 (2.3) period balance reconciliation
--   - WF-03 D7 cohort retention (`matured_count` denominator)
--   - 100% SQL-aggregated hiring pace & breakdowns (no LIMIT 1000 cap)
begin;

create or replace function public.direct_entry_reporting_overview(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_from_date date default null,
  p_to_date date default null,
  p_provider text default 'all'
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_today date := public.direct_entry_authorization_date();
  v_authz_managed boolean := false;
  v_has_all boolean := false;
  v_has_team boolean := false;
  v_has_managed boolean := false;
  v_has_recruited boolean := false;
  v_tl_team_id uuid := null;
  v_team_ids uuid[] := array[]::uuid[];
  v_managed_project_ids text[] := array[]::text[];
  v_has_own_cap boolean := false;
  v_link_count integer := 0;
  v_candidate_recruiter_id uuid := null;
  v_recruiter_id uuid := null;
  v_audience_kind text;
  v_granted_scopes text[] := array[]::text[];
  v_is_period_filtered boolean := false;
  v_as_of date;
  v_open_as_of date := null;
  v_period_days integer := null;
  v_provider text;
  v_result jsonb;
begin
  -- 1. Mandatory actor gate (42501 before parameter validation)
  if p_auth_subject is null or p_app_user_id is null then
    raise exception 'REPORTING_OVERVIEW_DENIED' using errcode = '42501';
  end if;

  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  select coalesce(u.authz_managed, false)
    into v_authz_managed
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id
     and u.auth_subject = p_auth_subject
     and u.enabled;

  if not coalesce(v_authz_managed, false) then
    raise exception 'REPORTING_OVERVIEW_DENIED' using errcode = '42501';
  end if;

  -- 2. Scope resolution: `all` vs union (`team` U `managed` U `recruited`)
  v_has_all :=
    public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_admin', 'ALL', null)
    or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'report_analytics_view', 'ALL', null);

  if v_has_all then
    v_audience_kind := 'all';
    v_granted_scopes := array['all']::text[];
  else
    -- 2a. `team`: union of verified current team-leader team and active non-vendor CONTEXT_TEAM grants
    begin
      v_tl_team_id := public.direct_entry_assert_team_leader_current_team(
        p_auth_subject, p_app_user_id, null
      );
    exception when insufficient_privilege then
      v_tl_team_id := null;
    end;

    select coalesce(array_agg(distinct team_id order by team_id), array[]::uuid[])
      into v_team_ids
      from (
        select v_tl_team_id as team_id
         where v_tl_team_id is not null
        union
        select t.team_id
          from public.teams t
         where t.active
           and t.code <> '__system_vendor__'
           and (
             public.direct_entry_authz__internal_has_paired_capability(
               p_app_user_id, 'entry_team', 'CONTEXT_TEAM', t.team_id::text
             )
             or public.direct_entry_authz__internal_has_paired_capability(
               p_app_user_id, 'report_analytics_view', 'CONTEXT_TEAM', t.team_id::text
             )
           )
      ) tm;

    v_has_team := coalesce(pg_catalog.cardinality(v_team_ids), 0) > 0;

    -- 2b. `managed`: exact Worker Directory PM assignment scope
    if public.direct_entry_actor_has_project_assignment(p_app_user_id) then
      select coalesce(array_agg(distinct a.project_id order by a.project_id), array[]::text[])
        into v_managed_project_ids
        from public.direct_entry_project_manager_assignments a
        join public.direct_entry_app_user_recruiter_links l
          on l.recruiter_id = a.manager_recruiter_id
         and l.app_user_id = p_app_user_id
         and l.verified
         and l.is_current
         and not l.suspended_by_account_disable
       where a.is_current
         and a.revoked_at is null
         and public.direct_entry_actor_is_assigned_project_manager(p_app_user_id, a.project_id);
    end if;

    v_has_managed := coalesce(pg_catalog.cardinality(v_managed_project_ids), 0) > 0;

    -- 2c. `recruited`: verified single active non-suspended recruiter link + paired OWN cap
    v_has_own_cap :=
      public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_own', 'OWN', null)
      or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'report_analytics_view', 'OWN', null);

    if v_has_own_cap then
      select count(*)::integer, (pg_catalog.array_agg(l.recruiter_id order by l.link_id))[1]
        into v_link_count, v_candidate_recruiter_id
        from public.direct_entry_app_user_recruiter_links l
       where l.app_user_id = p_app_user_id
         and l.verified
         and l.is_current;

      if v_link_count = 1
         and not exists (
           select 1
             from public.direct_entry_app_user_recruiter_links l2
             join public.direct_entry_app_users u2
               on u2.app_user_id = l2.app_user_id
              and u2.enabled
            where l2.recruiter_id = v_candidate_recruiter_id
              and l2.app_user_id <> p_app_user_id
              and l2.verified
              and l2.is_current
              and not l2.suspended_by_account_disable
         ) then
        select l.recruiter_id
          into v_recruiter_id
          from public.direct_entry_app_user_recruiter_links l
          join public.recruiters r
            on r.recruiter_id = l.recruiter_id
           and r.active
         where l.app_user_id = p_app_user_id
           and l.verified
           and l.is_current
           and not l.suspended_by_account_disable
           and l.valid_from <= v_today
           and (l.valid_to is null or (l.valid_to > l.valid_from and v_today < l.valid_to))
         limit 1;
      end if;
    end if;

    v_has_recruited := v_recruiter_id is not null;

    if not (v_has_team or v_has_managed or v_has_recruited) then
      raise exception 'REPORTING_OVERVIEW_DENIED' using errcode = '42501';
    end if;

    v_audience_kind := case when v_has_team then 'team' else 'own' end;
    if v_has_team then
      v_granted_scopes := pg_catalog.array_append(v_granted_scopes, 'team');
    end if;
    if v_has_managed then
      v_granted_scopes := pg_catalog.array_append(v_granted_scopes, 'managed');
    end if;
    if v_has_recruited then
      v_granted_scopes := pg_catalog.array_append(v_granted_scopes, 'recruited');
    end if;
  end if;

  -- 3. Parameter validation (22023)
  if (p_from_date is null) <> (p_to_date is null) then
    raise exception 'both from_date and to_date must be provided together' using errcode = '22023';
  end if;

  if p_from_date is not null and p_to_date is not null then
    if p_from_date > p_to_date then
      raise exception 'from_date must be <= to_date' using errcode = '22023';
    end if;
    v_is_period_filtered := true;
    v_open_as_of := (p_from_date - 1);
    v_period_days := (p_to_date - p_from_date + 1)::integer;
  end if;

  v_as_of := coalesce(p_to_date, v_today);

  v_provider := coalesce(nullif(pg_catalog.btrim(pg_catalog.lower(p_provider)), ''), 'all');
  if v_provider not in ('all', 'hrp_direct', 'hrp_ctv', 'vendor') then
    raise exception 'invalid provider filter' using errcode = '22023';
  end if;

  -- 4. Single-pass deduplicated aggregation
  with scoped_base as materialized (
    select distinct on (e.entry_id)
      e.entry_id,
      e.first_work_date,
      e.project_id,
      p.display_name as project_display,
      public.direct_entry_reporting_dim_key(p.display_name) as project_key,
      e.team_id,
      t.code as team_code,
      t.display_name as team_display,
      t.active as team_active,
      e.recruiter_id,
      r.display_name as recruiter_display,
      public.direct_entry_reporting_dim_key(r.display_name) as recruiter_key,
      case
        when e.provider_type = 'vendor' then 'vendor'
        when e.provider_type = 'hrp' and e.collaborator_id is not null then 'hrp_ctv'
        else 'hrp_direct'
      end as channel_key,
      case
        when e.provider_type = 'vendor' then 'Vendor'
        when e.provider_type = 'hrp' and e.collaborator_id is not null then 'HRP CTV'
        else 'HRP Trực tiếp'
      end as channel_display,
      public.direct_entry_reporting_employment_key(e.labor_type) as employment_key,
      public.direct_entry_reporting_employment_display(e.labor_type) as employment_display,
      v_has_all as in_all,
      (not v_has_all and v_has_team and e.team_id = any(v_team_ids)) as in_team,
      (not v_has_all and v_has_managed and e.project_id = any(v_managed_project_ids)) as in_managed,
      (not v_has_all and v_has_recruited and e.recruiter_id = v_recruiter_id) as in_recruited,
      (
        not v_is_period_filtered
        or (e.first_work_date >= p_from_date and e.first_work_date <= p_to_date)
      ) as is_in_period
    from public.direct_entries e
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
    join public.direct_entry_projects p
      on p.project_id = e.project_id
    join public.recruiters r
      on r.recruiter_id = e.recruiter_id
    left join public.teams t
      on t.team_id = e.team_id
   where s.state = 'SUBMITTED'
     and e.deleted_at is null
     and e.voided_at is null
     and (
       v_has_all
       or (v_has_team and e.team_id = any(v_team_ids))
       or (v_has_managed and e.project_id = any(v_managed_project_ids))
       or (v_has_recruited and e.recruiter_id = v_recruiter_id)
     )
     and (
       v_provider = 'all'
       or (v_provider = 'hrp_direct' and e.provider_type = 'hrp' and e.collaborator_id is null)
       or (v_provider = 'hrp_ctv' and e.provider_type = 'hrp' and e.collaborator_id is not null)
       or (v_provider = 'vendor' and e.provider_type = 'vendor')
     )
   order by e.entry_id
  ),
  hired_period_rows as materialized (
    select *
      from scoped_base sb
     where sb.is_in_period
  ),
  hiring_agg as (
    select
      count(*)::integer as hired_in_period_count,
      case when v_has_all then count(*)::integer else null::integer end as scope_all_count,
      case when v_has_team then count(*) filter (where h.in_team)::integer else null::integer end as scope_team_count,
      case when v_has_managed then count(*) filter (where h.in_managed)::integer else null::integer end as scope_managed_count,
      case when v_has_recruited then count(*) filter (where h.in_recruited)::integer else null::integer end as scope_recruited_count
    from hired_period_rows h
  ),
  daily_counts as (
    select
      h.first_work_date,
      count(*)::integer as day_count
    from hired_period_rows h
    group by h.first_work_date
  ),
  hiring_pace_agg as (
    select
      ha.hired_in_period_count as total_hired,
      v_period_days as period_days,
      (select count(*)::integer from daily_counts) as active_days_count,
      case
        when v_is_period_filtered then
          round((ha.hired_in_period_count::numeric / v_period_days::numeric), 2)::double precision
        when (select count(*) from daily_counts) > 0 then
          round(
            (ha.hired_in_period_count::numeric / (select count(*)::numeric from daily_counts)),
            2
          )::double precision
        else null::double precision
      end as avg_daily_count,
      coalesce((select max(dc.day_count) from daily_counts dc), 0)::integer as peak_daily_count,
      (
        select pg_catalog.to_char(dc.first_work_date, 'YYYY-MM-DD')
          from daily_counts dc
         order by dc.day_count desc, dc.first_work_date asc
         limit 1
      ) as peak_date,
      coalesce((
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'date', pg_catalog.to_char(dc.first_work_date, 'YYYY-MM-DD'),
            'count', dc.day_count
          )
          order by dc.first_work_date asc
        )
          from daily_counts dc
      ), '[]'::jsonb) as daily_series
    from hiring_agg ha
  ),
  active_events as materialized (
    select
      ev.event_id,
      ev.entry_id,
      ev.status,
      ev.effective_date,
      ev.version,
      pg_catalog.lag(ev.status) over (
        partition by ev.entry_id
        order by ev.effective_date asc, ev.version asc
      ) as prev_status
    from public.direct_entry_employment_status_events ev
    join scoped_base ep on ep.entry_id = ev.entry_id
    where ev.effective_date <= v_as_of
      and not exists (
        select 1
          from public.direct_entry_employment_status_events r
         where r.supersedes_event_id = ev.event_id
      )
  ),
  latest_as_of_event as (
    select distinct on (ev.entry_id)
      ev.entry_id,
      ev.status
    from active_events ev
    where ev.effective_date <= v_as_of
    order by ev.entry_id, ev.effective_date desc, ev.version desc
  ),
  snapshot_rows as (
    select
      ep.entry_id,
      case
        when ep.first_work_date > v_as_of then 'FUTURE'
        when latest_ev.status in ('ON', 'UNCONFIRMED', 'OFF') then latest_ev.status
        else 'UNKNOWN'
      end as as_of_status
    from scoped_base ep
    left join latest_as_of_event latest_ev
      on latest_ev.entry_id = ep.entry_id
     and ep.first_work_date <= v_as_of
  ),
  snapshot_agg as (
    select
      count(*) filter (where sr.as_of_status <> 'FUTURE')::integer as eligible_episode_total,
      count(*) filter (where sr.as_of_status = 'ON')::integer as working_count,
      count(*) filter (where sr.as_of_status = 'UNCONFIRMED')::integer as waiting_count,
      count(*) filter (where sr.as_of_status = 'OFF')::integer as left_count,
      count(*) filter (where sr.as_of_status = 'UNKNOWN')::integer as unknown_count,
      count(*) filter (where sr.as_of_status = 'FUTURE')::integer as future_episode_count
    from snapshot_rows sr
  ),
  -- WF-03 D7 cohort retention from first non-superseded ON effective_date <= v_as_of
  as_of_distinct_state_events as (
    select
      ev.event_id,
      ev.entry_id,
      ev.status,
      ev.effective_date,
      ev.version,
      pg_catalog.lead(ev.effective_date) over (
        partition by ev.entry_id
        order by ev.effective_date asc, ev.version asc
      ) as next_effective_date
    from active_events ev
    join scoped_base ep on ep.entry_id = ev.entry_id
    where ep.first_work_date <= v_as_of
      and ev.effective_date <= v_as_of
      and (ev.prev_status is null or ev.prev_status <> ev.status)
  ),
  cohort_episodes as (
    select distinct on (dse.entry_id)
      dse.entry_id,
      dse.effective_date as cohort_start_date,
      dse.next_effective_date as first_exit_date,
      (dse.effective_date + 7) as d7_date
    from as_of_distinct_state_events dse
    where dse.status = 'ON'
    order by dse.entry_id, dse.effective_date asc, dse.version asc
  ),
  retention_agg as (
    select
      count(*)::integer as cohort_episode_total,
      count(*) filter (where ce.d7_date <= v_as_of)::integer as matured_count,
      count(*) filter (where ce.d7_date > v_as_of)::integer as immature_count,
      count(*) filter (
        where ce.d7_date <= v_as_of
          and (ce.first_exit_date is null or ce.first_exit_date > ce.d7_date)
      )::integer as retained_count,
      count(*) filter (
        where ce.d7_date <= v_as_of
          and ce.first_exit_date is not null
          and ce.first_exit_date <= ce.d7_date
      )::integer as exited_count
    from cohort_episodes ce
  ),
  -- WF-02 (2.3) period balance on [p_from_date, p_to_date]
  latest_open_event as (
    select distinct on (ev.entry_id)
      ev.entry_id,
      ev.status
    from active_events ev
    where v_is_period_filtered
      and ev.effective_date <= v_open_as_of
    order by ev.entry_id, ev.effective_date desc, ev.version desc
  ),
  opening_snapshot_rows as (
    select
      ep.entry_id,
      case
        when not v_is_period_filtered then null
        when ep.first_work_date > v_open_as_of then 'FUTURE'
        when open_ev.status in ('ON', 'UNCONFIRMED', 'OFF') then open_ev.status
        else 'UNKNOWN'
      end as open_status
    from scoped_base ep
    left join latest_open_event open_ev
      on open_ev.entry_id = ep.entry_id
     and v_is_period_filtered
     and ep.first_work_date <= v_open_as_of
  ),
  latest_close_event as (
    select distinct on (ev.entry_id)
      ev.entry_id,
      ev.status
    from active_events ev
    where v_is_period_filtered
      and ev.effective_date <= p_to_date
    order by ev.entry_id, ev.effective_date desc, ev.version desc
  ),
  closing_snapshot_rows as (
    select
      ep.entry_id,
      case
        when not v_is_period_filtered then null
        when ep.first_work_date > p_to_date then 'FUTURE'
        when close_ev.status in ('ON', 'UNCONFIRMED', 'OFF') then close_ev.status
        else 'UNKNOWN'
      end as close_status
    from scoped_base ep
    left join latest_close_event close_ev
      on close_ev.entry_id = ep.entry_id
     and v_is_period_filtered
     and ep.first_work_date <= p_to_date
  ),
  opening_snapshot_agg as (
    select
      count(*) filter (where osr.open_status is not null and osr.open_status <> 'FUTURE')::integer as eligible_episode_total,
      count(*) filter (where osr.open_status = 'ON')::integer as on_count,
      count(*) filter (where osr.open_status = 'UNCONFIRMED')::integer as unconfirmed_count,
      count(*) filter (where osr.open_status = 'OFF')::integer as off_count,
      count(*) filter (where osr.open_status = 'UNKNOWN')::integer as unknown_count
    from opening_snapshot_rows osr
  ),
  closing_snapshot_agg as (
    select
      count(*) filter (where csr.close_status is not null and csr.close_status <> 'FUTURE')::integer as eligible_episode_total,
      count(*) filter (where csr.close_status = 'ON')::integer as on_count,
      count(*) filter (where csr.close_status = 'UNCONFIRMED')::integer as unconfirmed_count,
      count(*) filter (where csr.close_status = 'OFF')::integer as off_count,
      count(*) filter (where csr.close_status = 'UNKNOWN')::integer as unknown_count
    from closing_snapshot_rows csr
  ),
  latest_pre_period_event as (
    select distinct on (ev.entry_id)
      ev.entry_id,
      ev.event_id,
      ev.status
    from active_events ev
    where v_is_period_filtered
      and ev.effective_date < p_from_date
    order by ev.entry_id, ev.effective_date desc, ev.version desc
  ),
  first_in_period_event as (
    select distinct on (ev.entry_id)
      ev.entry_id,
      ev.event_id,
      ev.status
    from active_events ev
    where v_is_period_filtered
      and ev.effective_date >= p_from_date
      and ev.effective_date <= p_to_date
    order by ev.entry_id, ev.effective_date asc, ev.version asc
  ),
  balance_episode_base as (
    select
      ep.entry_id,
      (ep.first_work_date >= p_from_date) as is_new_in_period,
      case
        when ep.first_work_date < p_from_date then null
        when pre_ev.status in ('ON', 'UNCONFIRMED', 'OFF') then pre_ev.status
        when first_in_period_ev.status in ('ON', 'UNCONFIRMED', 'OFF') then first_in_period_ev.status
        else 'UNKNOWN'
      end as new_entry_status,
      case
        when ep.first_work_date >= p_from_date
             and pre_ev.event_id is null
             and first_in_period_ev.event_id is not null then first_in_period_ev.event_id
        else null
      end as consumed_initial_event_id
    from scoped_base ep
    left join latest_pre_period_event pre_ev
      on pre_ev.entry_id = ep.entry_id
     and ep.first_work_date >= p_from_date
    left join first_in_period_event first_in_period_ev
      on first_in_period_ev.entry_id = ep.entry_id
     and ep.first_work_date >= p_from_date
    where v_is_period_filtered
      and ep.first_work_date <= p_to_date
  ),
  balance_new_agg as (
    select
      count(*) filter (where b.is_new_in_period)::integer as new_total_count,
      count(*) filter (where b.is_new_in_period and b.new_entry_status = 'ON')::integer as new_on_count,
      count(*) filter (where b.is_new_in_period and b.new_entry_status = 'UNCONFIRMED')::integer as new_unconfirmed_count,
      count(*) filter (where b.is_new_in_period and b.new_entry_status = 'OFF')::integer as new_off_count,
      count(*) filter (where b.is_new_in_period and b.new_entry_status = 'UNKNOWN')::integer as new_unknown_count
    from balance_episode_base b
  ),
  balance_transition_steps as (
    select
      case when ev.prev_status in ('ON', 'UNCONFIRMED', 'OFF') then ev.prev_status else 'UNKNOWN' end as from_status,
      case when ev.status in ('ON', 'UNCONFIRMED', 'OFF') then ev.status else 'UNKNOWN' end as to_status
    from balance_episode_base b
    join active_events ev on ev.entry_id = b.entry_id
    where ev.effective_date >= p_from_date
      and ev.effective_date <= p_to_date
      and (b.consumed_initial_event_id is null or ev.event_id <> b.consumed_initial_event_id)
  ),
  balance_flows_agg as (
    select
      count(*) filter (where s.from_status <> 'ON' and s.to_status = 'ON')::integer as on_trans_in,
      count(*) filter (where s.from_status = 'ON' and s.to_status <> 'ON')::integer as on_trans_out,
      count(*) filter (where s.from_status <> 'UNCONFIRMED' and s.to_status = 'UNCONFIRMED')::integer as unconfirmed_trans_in,
      count(*) filter (where s.from_status = 'UNCONFIRMED' and s.to_status <> 'UNCONFIRMED')::integer as unconfirmed_trans_out,
      count(*) filter (where s.from_status <> 'OFF' and s.to_status = 'OFF')::integer as off_trans_in,
      count(*) filter (where s.from_status = 'OFF' and s.to_status <> 'OFF')::integer as off_trans_out,
      count(*) filter (where s.from_status <> 'UNKNOWN' and s.to_status = 'UNKNOWN')::integer as unknown_trans_in,
      count(*) filter (where s.from_status = 'UNKNOWN' and s.to_status <> 'UNKNOWN')::integer as unknown_trans_out
    from balance_transition_steps s
  ),
  channel_breakdown as (
    select
      h.channel_key as key,
      max(h.channel_display) as display,
      count(*)::integer as cnt
    from hired_period_rows h
    group by h.channel_key
  ),
  project_breakdown as (
    select
      h.project_id,
      max(h.project_key) as key,
      max(h.project_display collate "C") as display,
      count(*)::integer as cnt
    from hired_period_rows h
    group by h.project_id
  ),
  team_breakdown as (
    select
      h.team_id,
      case
        when nullif(pg_catalog.btrim(coalesce(h.team_code, '')), '') is null then 'unknown'
        else pg_catalog.lower(pg_catalog.btrim(h.team_code))
      end as key,
      case
        when nullif(pg_catalog.btrim(coalesce(h.team_code, '')), '') is null then 'Chưa phân nhóm / Không xác định'
        else coalesce(nullif(pg_catalog.btrim(h.team_display), ''), pg_catalog.btrim(h.team_code))
      end as display,
      case
        when nullif(pg_catalog.btrim(coalesce(h.team_code, '')), '') is null then null::boolean
        else coalesce(h.team_active, true)
      end as active,
      count(*)::integer as cnt
    from hired_period_rows h
    group by
      h.team_id,
      case
        when nullif(pg_catalog.btrim(coalesce(h.team_code, '')), '') is null then 'unknown'
        else pg_catalog.lower(pg_catalog.btrim(h.team_code))
      end,
      case
        when nullif(pg_catalog.btrim(coalesce(h.team_code, '')), '') is null then 'Chưa phân nhóm / Không xác định'
        else coalesce(nullif(pg_catalog.btrim(h.team_display), ''), pg_catalog.btrim(h.team_code))
      end,
      case
        when nullif(pg_catalog.btrim(coalesce(h.team_code, '')), '') is null then null::boolean
        else coalesce(h.team_active, true)
      end
  ),
  recruiter_breakdown as (
    select
      h.recruiter_id,
      max(h.recruiter_key) as key,
      max(h.recruiter_display collate "C") as display,
      count(*)::integer as cnt
    from hired_period_rows h
    group by h.recruiter_id
  ),
  employment_breakdown as (
    select
      h.employment_key as key,
      max(h.employment_display collate "C") as display,
      count(*)::integer as cnt
    from hired_period_rows h
    group by h.employment_key
  )
  select pg_catalog.jsonb_build_object(
    'meta', pg_catalog.jsonb_build_object(
      'as_of_date', pg_catalog.to_char(v_as_of, 'YYYY-MM-DD'),
      'from_date', case when v_is_period_filtered then pg_catalog.to_char(p_from_date, 'YYYY-MM-DD') else null end,
      'to_date', case when v_is_period_filtered then pg_catalog.to_char(p_to_date, 'YYYY-MM-DD') else null end,
      'is_period_filtered', v_is_period_filtered,
      'provider', v_provider,
      'audience_kind', v_audience_kind,
      'granted_scopes', pg_catalog.to_jsonb(v_granted_scopes)
    ),
    'kpi', pg_catalog.jsonb_build_object(
      'hired_in_period_count', ha.hired_in_period_count,
      'scope_counts', pg_catalog.jsonb_build_object(
        'all', ha.scope_all_count,
        'team', ha.scope_team_count,
        'managed', ha.scope_managed_count,
        'recruited', ha.scope_recruited_count
      ),
      'eligible_episode_total', sa.eligible_episode_total,
      'working_count', sa.working_count,
      'waiting_count', sa.waiting_count,
      'left_count', sa.left_count,
      'unknown_count', sa.unknown_count,
      'future_episode_count', sa.future_episode_count,
      'working_rate_pct', case
        when sa.eligible_episode_total > 0 then
          round((sa.working_count::numeric * 100.0) / sa.eligible_episode_total::numeric, 1)::double precision
        else null::double precision
      end,
      'retention_7d', pg_catalog.jsonb_build_object(
        'checkpoint_days', 7,
        'cohort_episode_total', ra.cohort_episode_total,
        'matured_count', ra.matured_count,
        'immature_count', ra.immature_count,
        'retained_count', ra.retained_count,
        'exited_count', ra.exited_count,
        'rate_pct', case
          when ra.matured_count > 0 then
            round((ra.retained_count::numeric * 100.0) / ra.matured_count::numeric, 1)::double precision
          else null::double precision
        end
      )
    ),
    'period_balance', case
      when v_is_period_filtered then
        pg_catalog.jsonb_build_object(
          'applicable', true,
          'reason', null,
          'from_date', pg_catalog.to_char(p_from_date, 'YYYY-MM-DD'),
          'to_date', pg_catalog.to_char(p_to_date, 'YYYY-MM-DD'),
          'opening_as_of_date', pg_catalog.to_char(v_open_as_of, 'YYYY-MM-DD'),
          'closing_as_of_date', pg_catalog.to_char(p_to_date, 'YYYY-MM-DD'),
          'opening_eligible_total', osa.eligible_episode_total,
          'new_episode_total', bna.new_total_count,
          'transition_inflow_total', (bfa.on_trans_in + bfa.unconfirmed_trans_in + bfa.off_trans_in + bfa.unknown_trans_in),
          'transition_outflow_total', (bfa.on_trans_out + bfa.unconfirmed_trans_out + bfa.off_trans_out + bfa.unknown_trans_out),
          'net_eligible_change', bna.new_total_count,
          'closing_eligible_total', csa.eligible_episode_total,
          'by_status', pg_catalog.jsonb_build_object(
            'on', pg_catalog.jsonb_build_object(
              'opening_count', osa.on_count,
              'new_episode_inflow_count', bna.new_on_count,
              'transition_inflow_count', bfa.on_trans_in,
              'outflow_count', bfa.on_trans_out,
              'net_change', (bna.new_on_count + bfa.on_trans_in) - bfa.on_trans_out,
              'closing_count', csa.on_count
            ),
            'unconfirmed', pg_catalog.jsonb_build_object(
              'opening_count', osa.unconfirmed_count,
              'new_episode_inflow_count', bna.new_unconfirmed_count,
              'transition_inflow_count', bfa.unconfirmed_trans_in,
              'outflow_count', bfa.unconfirmed_trans_out,
              'net_change', (bna.new_unconfirmed_count + bfa.unconfirmed_trans_in) - bfa.unconfirmed_trans_out,
              'closing_count', csa.unconfirmed_count
            ),
            'off', pg_catalog.jsonb_build_object(
              'opening_count', osa.off_count,
              'new_episode_inflow_count', bna.new_off_count,
              'transition_inflow_count', bfa.off_trans_in,
              'outflow_count', bfa.off_trans_out,
              'net_change', (bna.new_off_count + bfa.off_trans_in) - bfa.off_trans_out,
              'closing_count', csa.off_count
            ),
            'unknown', pg_catalog.jsonb_build_object(
              'opening_count', osa.unknown_count,
              'new_episode_inflow_count', bna.new_unknown_count,
              'transition_inflow_count', bfa.unknown_trans_in,
              'outflow_count', bfa.unknown_trans_out,
              'net_change', (bna.new_unknown_count + bfa.unknown_trans_in) - bfa.unknown_trans_out,
              'closing_count', csa.unknown_count
            )
          )
        )
      else
        pg_catalog.jsonb_build_object(
          'applicable', false,
          'reason', 'all_time',
          'from_date', null,
          'to_date', null
        )
    end,
    'hiring_pace', pg_catalog.jsonb_build_object(
      'total_hired', hpa.total_hired,
      'period_days', hpa.period_days,
      'active_days_count', hpa.active_days_count,
      'avg_daily_count', hpa.avg_daily_count,
      'peak_daily_count', hpa.peak_daily_count,
      'peak_date', hpa.peak_date,
      'daily_series', hpa.daily_series
    ),
    'breakdowns', pg_catalog.jsonb_build_object(
      'by_channel', coalesce((
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'key', cb.key,
            'display', cb.display,
            'count', cb.cnt,
            'share_pct', case
              when ha.hired_in_period_count > 0 then
                round((cb.cnt::numeric * 100.0) / ha.hired_in_period_count::numeric, 1)::double precision
              else null::double precision
            end
          )
          order by cb.cnt desc, cb.key asc
        )
          from channel_breakdown cb
      ), '[]'::jsonb),
      'by_project', coalesce((
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'project_id', pb.project_id,
            'key', pb.key,
            'display', pb.display,
            'count', pb.cnt,
            'share_pct', case
              when ha.hired_in_period_count > 0 then
                round((pb.cnt::numeric * 100.0) / ha.hired_in_period_count::numeric, 1)::double precision
              else null::double precision
            end
          )
          order by pb.cnt desc, pb.display collate "C" asc, pb.project_id asc
        )
          from project_breakdown pb
      ), '[]'::jsonb),
      'by_team', coalesce((
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'team_id', tb.team_id,
            'key', tb.key,
            'display', tb.display,
            'active', tb.active,
            'count', tb.cnt,
            'share_pct', case
              when ha.hired_in_period_count > 0 then
                round((tb.cnt::numeric * 100.0) / ha.hired_in_period_count::numeric, 1)::double precision
              else null::double precision
            end
          )
          order by tb.cnt desc, tb.key collate "C" asc, tb.team_id asc nulls first
        )
          from team_breakdown tb
      ), '[]'::jsonb),
      'by_recruiter', coalesce((
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'recruiter_id', rb.recruiter_id,
            'key', rb.key,
            'display', rb.display,
            'count', rb.cnt,
            'share_pct', case
              when ha.hired_in_period_count > 0 then
                round((rb.cnt::numeric * 100.0) / ha.hired_in_period_count::numeric, 1)::double precision
              else null::double precision
            end
          )
          order by rb.cnt desc, rb.display collate "C" asc, rb.recruiter_id asc
        )
          from recruiter_breakdown rb
      ), '[]'::jsonb),
      'by_employment', coalesce((
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'key', eb.key,
            'display', eb.display,
            'count', eb.cnt,
            'share_pct', case
              when ha.hired_in_period_count > 0 then
                round((eb.cnt::numeric * 100.0) / ha.hired_in_period_count::numeric, 1)::double precision
              else null::double precision
            end
          )
          order by eb.cnt desc, eb.key collate "C" asc
        )
          from employment_breakdown eb
      ), '[]'::jsonb)
    )
  )
    into v_result
    from hiring_agg ha
    cross join hiring_pace_agg hpa
    cross join snapshot_agg sa
    cross join retention_agg ra
    cross join opening_snapshot_agg osa
    cross join closing_snapshot_agg csa
    cross join balance_new_agg bna
    cross join balance_flows_agg bfa;

  return v_result;
end;
$function$;

comment on function public.direct_entry_reporting_overview(uuid, uuid, date, date, text) is
  'Server-aggregated reporting overview RPC for Mobile/API consumers with Worker-Directory-aligned scopes, 3-channel filter, WF-01 snapshot, WF-02 period balance, and WF-03 D7 retention.';

do $align_reporting_overview_rpc_owner$
declare
  v_table_owner_oid oid;
  v_table_owner name;
  v_proc_owner_oid oid;
  v_proc_owner name;
begin
  select c.relowner, r.rolname
    into v_table_owner_oid, v_table_owner
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entry_employment_status_events'::pg_catalog.regclass;

  select p.proowner, r.rolname
    into v_proc_owner_oid, v_proc_owner
    from pg_catalog.pg_proc p
    join pg_catalog.pg_roles r on r.oid = p.proowner
   where p.oid = 'public.direct_entry_reporting_overview(uuid, uuid, date, date, text)'::pg_catalog.regprocedure;

  if v_proc_owner_oid is distinct from v_table_owner_oid
     and pg_catalog.pg_has_role(current_user, v_table_owner_oid, 'SET') then
    execute pg_catalog.format(
      'alter function public.direct_entry_reporting_overview(uuid, uuid, date, date, text) owner to %I',
      v_table_owner
    );
    v_proc_owner_oid := v_table_owner_oid;
    v_proc_owner := v_table_owner;
  end if;

  if v_proc_owner_oid is distinct from v_table_owner_oid then
    execute pg_catalog.format(
      'grant execute on function public.direct_entry_authorization_date() to %I',
      v_proc_owner
    );
    execute pg_catalog.format(
      'grant execute on function public.direct_entry_actor_is_assigned_project_manager(uuid, text) to %I',
      v_proc_owner
    );
    execute pg_catalog.format(
      'grant execute on function public.direct_entry_actor_has_project_assignment(uuid) to %I',
      v_proc_owner
    );
  end if;
end;
$align_reporting_overview_rpc_owner$;

revoke all on function public.direct_entry_reporting_overview(uuid, uuid, date, date, text)
  from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_reporting_overview(uuid, uuid, date, date, text)
  to service_role;

do $assert_reporting_overview_rpc_boundary$
declare
  v_proc constant pg_catalog.regprocedure :=
    'public.direct_entry_reporting_overview(uuid, uuid, date, date, text)'::pg_catalog.regprocedure;
  v_status_table constant pg_catalog.regclass :=
    'public.direct_entry_employment_status_events'::pg_catalog.regclass;
  v_table_owner oid;
  v_proc_owner oid;
  v_prosecdef boolean;
  v_proconfig text[];
  v_owner_can_bypass_rls boolean;
  v_status_rls_forced boolean;
  v_status_policy_count integer;
  v_public_exec boolean;
begin
  select c.relowner,
         (c.relrowsecurity and c.relforcerowsecurity),
         (select count(*)::integer from pg_catalog.pg_policy pol where pol.polrelid = c.oid)
    into v_table_owner, v_status_rls_forced, v_status_policy_count
    from pg_catalog.pg_class c
   where c.oid = v_status_table;

  select p.proowner,
         p.prosecdef,
         coalesce(p.proconfig, array[]::text[]),
         (r.rolsuper or r.rolbypassrls),
         exists (
           select 1
             from pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
            where a.grantee = 0
              and a.privilege_type = 'EXECUTE'
         )
    into v_proc_owner, v_prosecdef, v_proconfig, v_owner_can_bypass_rls, v_public_exec
    from pg_catalog.pg_proc p
    join pg_catalog.pg_roles r on r.oid = p.proowner
   where p.oid = v_proc;

  if v_proc_owner is null
     or not pg_catalog.pg_has_role(v_proc_owner, v_table_owner, 'USAGE')
     or not coalesce(v_prosecdef, false)
     or not (v_proconfig @> array['search_path=pg_catalog, public'])
     or not coalesce(v_status_rls_forced, false)
     or coalesce(v_status_policy_count, -1) <> 0
     or not coalesce(v_owner_can_bypass_rls, false)
     or pg_catalog.has_table_privilege('anon', v_status_table, 'SELECT')
     or pg_catalog.has_table_privilege('authenticated', v_status_table, 'SELECT')
     or pg_catalog.has_table_privilege('service_role', v_status_table, 'SELECT')
     or not pg_catalog.has_table_privilege(v_proc_owner, v_status_table, 'SELECT')
     or not pg_catalog.has_table_privilege(v_proc_owner, 'public.direct_entries'::pg_catalog.regclass, 'SELECT')
     or not pg_catalog.has_table_privilege(v_proc_owner, 'public.direct_entry_submissions'::pg_catalog.regclass, 'SELECT')
     or not pg_catalog.has_function_privilege(v_proc_owner, v_proc, 'EXECUTE')
     or not pg_catalog.has_function_privilege('service_role', v_proc, 'EXECUTE')
     or coalesce(v_public_exec, true)
     or pg_catalog.has_function_privilege('public', v_proc, 'EXECUTE')
     or pg_catalog.has_function_privilege('anon', v_proc, 'EXECUTE')
     or pg_catalog.has_function_privilege('authenticated', v_proc, 'EXECUTE') then
    raise exception 'Reporting Overview RPC security definer owner/RLS/ACL boundary drift'
      using errcode = '55000';
  end if;
end;
$assert_reporting_overview_rpc_boundary$;

commit;

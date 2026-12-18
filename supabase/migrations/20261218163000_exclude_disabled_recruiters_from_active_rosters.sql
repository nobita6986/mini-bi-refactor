-- 20261218163000_exclude_disabled_recruiters_from_active_rosters.sql
-- Exclude HRP recruiters whose linked app_user account is locked (enabled = false /
-- suspended_by_account_disable = true) or whose organization_persons record is not ACTIVE
-- from active 0-hire reporting catalogs, team rosters, and the Direct Entry intake dropdown,
-- while preserving historical facts when recruited_count > 0.

begin;

-- =============================================================================
-- 1. public.direct_entry_reporting_detailed_matrix_catalog
-- =============================================================================
create or replace function public.direct_entry_reporting_detailed_matrix_catalog(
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
  v_aud jsonb;
  v_teams jsonb := '[]'::jsonb;
  v_recruiters jsonb := '[]'::jsonb;
begin
  v_aud := public.direct_entry_reporting_resolve_audience(p_auth_subject, p_app_user_id);
  if coalesce(v_aud->>'audience', '') <> 'all' then
    raise exception 'detailed recruitment matrix requires all scope'
      using errcode = '42501';
  end if;

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'team_id', t.team_id,
               'team_code', t.code,
               'display_name', t.display_name
             )
             order by t.display_name asc, t.team_id asc
           ),
           '[]'::jsonb
         )
    into v_teams
    from public.teams t
   where t.active = true
     and t.code <> '__system_vendor__';

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'recruiter_id', sub.recruiter_id,
               'recruiter_key', sub.recruiter_key,
               'display_name', sub.display_name,
               'personnel_code', sub.personnel_code,
               'active', sub.active,
               'is_active_hrp', sub.is_active_hrp,
               'current_team_ids', sub.current_team_ids,
               'work_start_date', sub.work_start_date
             )
             order by sub.is_active_hrp desc, sub.active desc, sub.display_name asc, sub.recruiter_id asc
           ),
           '[]'::jsonb
         )
    into v_recruiters
    from (
      select r.recruiter_id,
             public.direct_entry_reporting_dim_key(r.display_name) as recruiter_key,
             pg_catalog.btrim(r.display_name) as display_name,
             nullif(pg_catalog.btrim(coalesce(r.personnel_code, '')), '') as personnel_code,
             r.active,
             (
               r.active
               and not blk.is_blocked
               and exists (
                 select 1
                   from public.recruiter_provider_memberships m
                  where m.recruiter_id = r.recruiter_id
                    and m.provider_type = 'hrp'
                    and m.vendor_id is null
                    and m.is_current = true
               )
             ) as is_active_hrp,
             case
               when not r.active or blk.is_blocked then '[]'::jsonb
               else coalesce(
                 (
                   select pg_catalog.jsonb_agg(rtm.team_id order by t.display_name asc, rtm.team_id asc)
                     from public.recruiter_team_memberships rtm
                     join public.teams t
                       on t.team_id = rtm.team_id
                      and t.active = true
                      and t.code <> '__system_vendor__'
                    where rtm.recruiter_id = r.recruiter_id
                      and rtm.is_current = true
                 ),
                 '[]'::jsonb
               )
             end as current_team_ids,
             (
               select pg_catalog.to_char(lep.work_start_date, 'YYYY-MM-DD')
                 from public.direct_entry_app_user_recruiter_links l
                 join public.leave_employee_profiles lep
                   on lep.app_user_id = l.app_user_id
                where l.recruiter_id = r.recruiter_id
                  and l.verified = true
                  and (l.is_current = true or l.valid_to is null or l.valid_to > l.valid_from)
                  and coalesce(lep.employment_status, 'UNCONFIGURED') <> 'UNCONFIGURED'
                  and lep.work_start_date is not null
                order by l.is_current desc, l.valid_from desc, l.link_id asc
                limit 1
             ) as work_start_date
        from public.recruiters r
        cross join lateral (
          select (
            exists (
              select 1
                from public.organization_persons op
               where op.recruiter_id = r.recruiter_id
                 and op.status <> 'ACTIVE'
            )
            or (
              not exists (
                select 1
                  from public.direct_entry_app_user_recruiter_links la
                  join public.direct_entry_app_users ua
                    on ua.app_user_id = la.app_user_id
                 where la.recruiter_id = r.recruiter_id
                   and la.is_current = true
                   and not coalesce(la.suspended_by_account_disable, false)
                   and ua.enabled = true
              )
              and (
                exists (
                  select 1
                    from public.direct_entry_app_user_recruiter_links ls
                    join public.direct_entry_app_users us
                      on us.app_user_id = ls.app_user_id
                   where ls.recruiter_id = r.recruiter_id
                     and (
                       coalesce(ls.suspended_by_account_disable, false) = true
                       or (ls.is_current = true and not us.enabled)
                     )
                )
                or exists (
                  select 1
                    from public.organization_persons op
                    join public.organization_account_person_links apl
                      on apl.person_id = op.person_id
                     and apl.ended_at is null
                    join public.direct_entry_app_users u
                      on u.app_user_id = apl.app_user_id
                   where op.recruiter_id = r.recruiter_id
                     and not u.enabled
                )
              )
            )
          ) as is_blocked
        ) blk
    ) sub;

  return pg_catalog.jsonb_build_object(
    'teams', v_teams,
    'recruiters', v_recruiters
  );
end;
$function$;

revoke all on function public.direct_entry_reporting_detailed_matrix_catalog(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_reporting_detailed_matrix_catalog(uuid, uuid)
  to service_role;

-- =============================================================================
-- 2. public.direct_entry_reporting_scoped_facts: exclude locked/inactive accounts from team_roster
-- =============================================================================
create or replace function public.direct_entry_reporting_scoped_facts(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_filters jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_audience jsonb := public.direct_entry_reporting_resolve_audience(
    p_auth_subject, p_app_user_id
  );
  v_from date;
  v_to date;
  v_project text;
  v_recruiter text;
  v_provider text;
  v_collaborator text;
  v_employment text;
  v_status text;
  v_ads_source text;
  v_status_as_of date;
  v_source_id text := public.direct_entry_reporting_source_id()::text;
  v_facts jsonb;
  v_team_roster jsonb := '[]'::jsonb;
begin
  v_from := nullif(p_filters->>'from', '')::date;
  v_to := nullif(p_filters->>'to', '')::date;
  v_project := nullif(p_filters->>'project', '');
  v_recruiter := nullif(p_filters->>'recruiter', '');
  v_provider := nullif(p_filters->>'provider', '');
  v_collaborator := nullif(p_filters->>'collaborator', '');
  v_employment := nullif(p_filters->>'employment', '');
  v_status := nullif(p_filters->>'status', '');
  if v_status is not null and v_status not in ('ON', 'OFF', 'UNCONFIRMED') then
    raise exception 'invalid work status filter' using errcode = '22023';
  end if;
  v_ads_source := nullif(pg_catalog.lower(pg_catalog.btrim(p_filters->>'ads_source')), '');
  if v_ads_source = 'all' then
    v_ads_source := null;
  end if;
  if v_ads_source is not null and v_ads_source not in ('non_ads', 'ads', 'zalo_ads', 'fb_ads') then
    raise exception 'invalid ads source filter' using errcode = '22023';
  end if;
  v_status_as_of := coalesce(v_to, public.direct_entry_authorization_date());

  with proj as materialized (
    select p.project_id,
           p.display_name,
           public.direct_entry_reporting_dim_key(p.display_name) as project_key
      from public.direct_entry_projects p
  ),
  rec as materialized (
    select r.recruiter_id,
           r.display_name,
           public.direct_entry_reporting_dim_key(r.display_name) as recruiter_key
      from public.recruiters r
  ),
  lt as materialized (
    select l.labor_type_key,
           l.reporting_key,
           l.display_name
      from public.direct_entry_labor_types l
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'source_id', v_source_id,
           'business_date', to_char(eff.effective_recruitment_date, 'YYYY-MM-DD'),
           'project_key', p.project_key,
           'project_display', p.display_name,
           'recruiter_key', r.recruiter_key,
           'recruiter_display', r.display_name,
           'provider_type_key', e.provider_type,
           'provider_type_display', case e.provider_type
             when 'hrp' then 'HRP'
             when 'vendor' then 'Vendor'
             else 'Không xác định'
           end,
           'employment_type_key', coalesce(l.reporting_key, '__unknown__'),
           'employment_type_display', coalesce(l.display_name, 'Không xác định'),
           'recruited_count', 1::integer,
           'first_work_date', to_char(e.first_work_date, 'YYYY-MM-DD'),
           'entry_id', e.entry_id,
           'submission_id', e.submission_id,
           'cutoff_date', null,
           'team_id', t.team_id,
           'team_code', t.code,
           'team_display_name', t.display_name,
           'team_active', t.active,
           'collaborator_id', e.collaborator_id,
           'collaborator_display', c.display_name,
           'recruitment_channel', case
             when e.provider_type = 'vendor' then 'vendor'
             when e.collaborator_id is not null then 'hrp_ctv'
             else 'hrp_direct'
           end,
           'is_ads_lead', coalesce(e.is_ads_lead, false),
           'ads_source_channel', e.ads_source_channel
         ) order by eff.effective_recruitment_date, p.project_key, r.recruiter_key,
                    e.provider_type, coalesce(l.reporting_key, '__unknown__'), e.entry_id), '[]'::jsonb)
    into v_facts
    from public.direct_entry_reporting__internal_scoped_facts_entries(
           v_audience, v_from, v_to, v_provider, v_collaborator
         ) e
    join public.direct_entries de_conf
      on de_conf.entry_id = e.entry_id
    cross join lateral (
      select coalesce((de_conf.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, e.first_work_date) as effective_recruitment_date
    ) eff
    join proj p
      on p.project_id = e.project_id
    join rec r
      on r.recruiter_id = e.recruiter_id
    left join lt l
      on l.labor_type_key = e.labor_type
    left join public.teams t
      on t.team_id = e.team_id
    left join public.collaborators c
      on c.collaborator_id = e.collaborator_id
   where (v_project is null or p.project_key = v_project)
     and (v_recruiter is null or r.recruiter_key = v_recruiter)
     and (v_employment is null or coalesce(l.reporting_key, '__unknown__') = v_employment)
     and (
       v_ads_source is null
       or (v_ads_source = 'non_ads' and e.provider_type = 'hrp' and e.collaborator_id is null and not coalesce(e.is_ads_lead, false))
       or (v_ads_source = 'ads' and e.provider_type = 'hrp' and e.collaborator_id is null and coalesce(e.is_ads_lead, false))
       or (v_ads_source = 'zalo_ads' and e.provider_type = 'hrp' and e.collaborator_id is null and coalesce(e.is_ads_lead, false) and e.ads_source_channel = 'ZALO_OA')
       or (v_ads_source = 'fb_ads' and e.provider_type = 'hrp' and e.collaborator_id is null and coalesce(e.is_ads_lead, false) and e.ads_source_channel = 'FACEBOOK')
     )
     and (
       v_status is null
       or (
         e.first_work_date <= v_status_as_of
         and coalesce((
           select ev.status
             from public.direct_entry_employment_status_events ev
            where ev.entry_id = e.entry_id
              and ev.effective_date <= v_status_as_of
              and not exists (
                select 1
                  from public.direct_entry_employment_status_events replacement
                 where replacement.supersedes_event_id = ev.event_id
              )
            order by ev.effective_date desc, ev.version desc
            limit 1
         ), 'UNKNOWN') = v_status
       )
     );

  if coalesce(v_audience->>'audience', '') in ('all', 'team') then
    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'team_code', t.code,
                 'team_display_name', t.display_name,
                 'recruiter_key', public.direct_entry_reporting_dim_key(r.display_name),
                 'recruiter_display', pg_catalog.btrim(r.display_name)
               )
               order by t.display_name asc, r.display_name asc, r.recruiter_id asc
             ),
             '[]'::jsonb
           )
      into v_team_roster
      from public.teams t
      join public.recruiter_team_memberships rtm
        on rtm.team_id = t.team_id
       and rtm.is_current = true
      join public.recruiters r
        on r.recruiter_id = rtm.recruiter_id
       and r.active = true
     where t.active = true
       and t.code <> '__system_vendor__'
       and not (
         exists (
           select 1
             from public.organization_persons op
            where op.recruiter_id = r.recruiter_id
              and op.status <> 'ACTIVE'
         )
         or (
           not exists (
             select 1
               from public.direct_entry_app_user_recruiter_links la
               join public.direct_entry_app_users ua
                 on ua.app_user_id = la.app_user_id
              where la.recruiter_id = r.recruiter_id
                and la.is_current = true
                and not coalesce(la.suspended_by_account_disable, false)
                and ua.enabled = true
           )
           and (
             exists (
               select 1
                 from public.direct_entry_app_user_recruiter_links ls
                 join public.direct_entry_app_users us
                   on us.app_user_id = ls.app_user_id
                where ls.recruiter_id = r.recruiter_id
                  and (
                    coalesce(ls.suspended_by_account_disable, false) = true
                    or (ls.is_current = true and not us.enabled)
                  )
             )
             or exists (
               select 1
                 from public.organization_persons op
                 join public.organization_account_person_links apl
                   on apl.person_id = op.person_id
                  and apl.ended_at is null
                 join public.direct_entry_app_users u
                   on u.app_user_id = apl.app_user_id
                where op.recruiter_id = r.recruiter_id
                  and not u.enabled
             )
           )
         )
       )
       and (
         coalesce(v_audience->>'audience', '') = 'all'
         or exists (
           select 1
             from pg_catalog.jsonb_array_elements_text(coalesce(v_audience->'team_ids', '[]'::jsonb)) tid(val)
            where tid.val = t.team_id::text
         )
       )
       and (
         v_recruiter is null
         or public.direct_entry_reporting_dim_key(r.display_name) = v_recruiter
       );
  end if;

  return jsonb_build_object(
    'audience', v_audience,
    'facts', v_facts,
    'sources', '[]'::jsonb,
    'latest_runs', '[]'::jsonb,
    'presence', '[]'::jsonb,
    'team_roster', v_team_roster
  );
end;
$function$;

revoke all on function public.direct_entry_reporting_scoped_facts(uuid, uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_reporting_scoped_facts(uuid, uuid, jsonb)
  to service_role;

-- =============================================================================
-- 3. public.direct_entry_input_catalog_unscoped_v42: exclude locked/inactive HRP recruiters
-- =============================================================================
create or replace function public.direct_entry_input_catalog_unscoped_v42(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_effective_date date
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_authz_managed boolean := false;
  v_can_read_catalog boolean := false;
  v_result jsonb;
begin
  if p_effective_date is null then
    raise exception 'effective date required' using errcode = '22023';
  end if;

  select coalesce(u.authz_managed, false)
    into v_authz_managed
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id
     and u.auth_subject = p_auth_subject
     and u.enabled;
  if not found or not coalesce(v_authz_managed, false) then
    raise exception 'actor capability denied' using errcode = '42501';
  end if;

  -- Authorization uses CURRENT actor state only; p_effective_date applies strictly to catalog lookups below.
  select exists (
    select 1
      from pg_catalog.jsonb_to_recordset(
        public.direct_entry_authz__internal_resolve_effective_grants(p_app_user_id)
      ) as g(capability text, scope_kind text, scope_id text)
     where (
       g.capability = 'entry_create'
       and g.scope_kind in ('OWN', 'ALL')
       and nullif(pg_catalog.btrim(coalesce(g.scope_id, '')), '') is null
     )
        or (
       g.capability = 'entry_own'
       and g.scope_kind = 'OWN'
       and nullif(pg_catalog.btrim(coalesce(g.scope_id, '')), '') is null
     )
        or (
       g.capability = 'entry_privileged_edit'
       and (
         (
           g.scope_kind in ('ALL', 'OWN')
           and nullif(pg_catalog.btrim(coalesce(g.scope_id, '')), '') is null
         )
         or (
           g.scope_kind = 'CONTEXT_TEAM'
           and nullif(pg_catalog.btrim(coalesce(g.scope_id, '')), '') is not null
           and exists (
             select 1
               from public.teams t
              where t.team_id::text = g.scope_id
                and t.active
                and t.code <> '__system_vendor__'
           )
         )
       )
     )
  )
    into v_can_read_catalog;

  if not coalesce(v_can_read_catalog, false) then
    begin
      perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);
      v_can_read_catalog := true;
    exception
      when insufficient_privilege then
        v_can_read_catalog := false;
    end;
  end if;

  if not coalesce(v_can_read_catalog, false) then
    begin
      v_can_read_catalog :=
        public.direct_entry_assert_team_leader_current_team(p_auth_subject, p_app_user_id, null) is not null;
    exception
      when insufficient_privilege then
        v_can_read_catalog := false;
    end;
  end if;

  if not coalesce(v_can_read_catalog, false) then
    v_can_read_catalog := coalesce(public.direct_entry_actor_has_project_assignment(p_app_user_id), false);
  end if;

  if not coalesce(v_can_read_catalog, false) then
    raise exception 'actor capability denied' using errcode = '42501';
  end if;

  with hrp_memberships as (
    select m.recruiter_id, count(*) as membership_count
      from public.recruiter_provider_memberships m
     where m.provider_type = 'hrp'
       and public.direct_entry__internal_recruiter_provider_membership_effective(m.membership_id, p_effective_date)
     group by m.recruiter_id
  ), vendor_memberships as (
    select m.recruiter_id, m.vendor_id
      from public.recruiter_provider_memberships m
     where m.provider_type = 'vendor'
       and public.direct_entry__internal_recruiter_provider_membership_effective(m.membership_id, p_effective_date)
  ), hrp_teams as (
    select m.recruiter_id, count(*) as membership_count,
           min(m.team_id::text)::uuid as team_id
      from public.recruiter_team_memberships m
     where public.direct_entry__internal_recruiter_team_membership_effective(m.membership_id, p_effective_date)
     group by m.recruiter_id
  ), hrp_recruiters as (
    select r.recruiter_id, r.display_name, r.personnel_code, tt.team_id,
           team.display_name as team_display_name
      from public.recruiters r
      join hrp_memberships p on p.recruiter_id = r.recruiter_id
                            and p.membership_count = 1
      join hrp_teams tt on tt.recruiter_id = r.recruiter_id
                        and tt.membership_count = 1
      join public.teams team on team.team_id = tt.team_id and team.active
     where r.active
       and not (
         exists (
           select 1
             from public.organization_persons op
            where op.recruiter_id = r.recruiter_id
              and op.status <> 'ACTIVE'
         )
         or (
           not exists (
             select 1
               from public.direct_entry_app_user_recruiter_links la
               join public.direct_entry_app_users ua
                 on ua.app_user_id = la.app_user_id
              where la.recruiter_id = r.recruiter_id
                and la.is_current = true
                and not coalesce(la.suspended_by_account_disable, false)
                and ua.enabled = true
           )
           and (
             exists (
               select 1
                 from public.direct_entry_app_user_recruiter_links ls
                 join public.direct_entry_app_users us
                   on us.app_user_id = ls.app_user_id
                where ls.recruiter_id = r.recruiter_id
                  and (
                    coalesce(ls.suspended_by_account_disable, false) = true
                    or (ls.is_current = true and not us.enabled)
                  )
             )
             or exists (
               select 1
                 from public.organization_persons op
                 join public.organization_account_person_links apl
                   on apl.person_id = op.person_id
                  and apl.ended_at is null
                 join public.direct_entry_app_users u
                   on u.app_user_id = apl.app_user_id
                where op.recruiter_id = r.recruiter_id
                  and not u.enabled
             )
           )
         )
       )
  ), vendor_recruiters as (
    select r.recruiter_id, r.display_name, vm.vendor_id,
           v.display_name as vendor_display_name
      from public.recruiters r
      join vendor_memberships vm on vm.recruiter_id = r.recruiter_id
      left join public.vendors v on v.vendor_id = vm.vendor_id and v.active
     where r.active
       and (vm.vendor_id is null or v.vendor_id is not null)
  )
  select jsonb_build_object(
    'effective_date', p_effective_date,
    'labor_types', public.direct_entry_labor_type_options(),
    'projects', coalesce((
      select jsonb_agg(jsonb_build_object(
        'project_id', p.project_id, 'display_name', p.display_name
      ) order by p.display_name, p.project_id)
        from public.direct_entry_projects p
       where p.active
    ), '[]'::jsonb),
    'recruiters', coalesce((
      select coalesce(jsonb_agg(jsonb_build_object(
        'recruiter_id', r.recruiter_id,
        'display_name', r.display_name,
        'personnel_code', r.personnel_code,
        'provider_type', 'hrp',
        'vendor_id', null,
        'team_id', r.team_id,
        'team_display_name', r.team_display_name,
        'label', (
          r.display_name
          || ' · ' || coalesce(r.personnel_code, '—')
          || ' · ' || r.team_display_name
        )
      ) order by r.display_name, r.team_display_name, r.recruiter_id), '[]'::jsonb)
        from hrp_recruiters r
    ) || coalesce((
      select jsonb_agg(jsonb_build_object(
        'recruiter_id', r.recruiter_id,
        'display_name', coalesce(r.vendor_display_name, r.display_name),
        'personnel_code', null,
        'provider_type', 'vendor',
        'vendor_id', r.vendor_id,
        'team_id', null,
        'team_display_name', null,
        'label', coalesce(r.vendor_display_name, r.display_name)
      ) order by coalesce(r.vendor_display_name, r.display_name), r.recruiter_id)
        from vendor_recruiters r
    ), '[]'::jsonb), '[]'::jsonb),
    'banks', coalesce((
      select jsonb_agg(jsonb_build_object(
        'bank_id', b.bank_id, 'display_name', b.display_name
      ) order by b.display_name, b.bank_id)
        from public.direct_entry_banks b
       where b.active
    ), '[]'::jsonb),
    'collaborators', coalesce((
      select jsonb_agg(jsonb_build_object(
        'collaborator_id', c.collaborator_id,
        'display_name', c.display_name,
        'active', true
      ) order by c.display_name, c.collaborator_id)
        from public.collaborators c
       where c.active = true
    ), '[]'::jsonb)
  ) into v_result;

  return v_result;
end;
$function$;

revoke all on function public.direct_entry_input_catalog_unscoped_v42(uuid, uuid, date)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- 4. Align owners to canonical schema owner
-- =============================================================================
do $owner_align$
declare
  v_target_owner name;
  v_target_owner_oid oid;
  v_current_owner_oid oid;
  v_sig text;
  v_oid oid;
begin
  select c.relowner, pg_catalog.pg_get_userbyid(c.relowner)
    into v_target_owner_oid, v_target_owner
    from pg_catalog.pg_class c
   where c.oid = 'public.direct_entry_projects'::pg_catalog.regclass;

  foreach v_sig in array array[
    'public.direct_entry_reporting_detailed_matrix_catalog(uuid, uuid)',
    'public.direct_entry_reporting_scoped_facts(uuid, uuid, jsonb)',
    'public.direct_entry_input_catalog_unscoped_v42(uuid, uuid, date)'
  ] loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is not null then
      select p.proowner
        into v_current_owner_oid
        from pg_catalog.pg_proc p
       where p.oid = v_oid;

      if v_target_owner_oid is not null
         and v_current_owner_oid is distinct from v_target_owner_oid
         and pg_catalog.pg_has_role(current_user, v_target_owner_oid, 'SET') then
        execute pg_catalog.format('alter function %s owner to %I', v_sig, v_target_owner);
      end if;
    end if;
  end loop;
end;
$owner_align$;

commit;

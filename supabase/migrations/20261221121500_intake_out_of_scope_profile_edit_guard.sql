-- PR #134 (Migration #376):
--   Prevent out-of-scope QLDA intake UX trap on redacted cross-project worker profiles:
--   1. In `public.worker_identity__internal_build_profile_summary`, set
--      `allowed_actions.can_intake_edit` to `(v_can_intake and v_in_scope and v_wp.merged_into_worker_id is null)`
--      so out-of-scope lookup responses (whose PII fields are redacted under SEC-01/SEC-02)
--      do not advertise personal-info editing before the worker is attached to an in-scope project.
--   2. Add additive boolean `pii_redacted` (`not v_in_scope`) to profile summary JSON so Web/Mobile
--      clients can distinguish redacted cross-project PII from genuinely empty fields.
--   Note: `public.worker_identity_update_profile_intake` SEC-01 server-side guard remains unchanged.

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
           e.loan_home_entry_id,
           e.is_borrowed_id,
           e.borrowed_holder_full_name,
           e.borrowed_holder_cccd_normalized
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
               'loan_home_entry_id', ep.loan_home_entry_id,
               'is_borrowed_id', ep.is_borrowed_id,
               'borrowed_holder_full_name', ep.borrowed_holder_full_name,
               'borrowed_holder_cccd_masked', public.direct_entry__internal_mask_borrowed_cccd(ep.borrowed_holder_cccd_normalized)
             )
             order by ep.first_work_date desc, ep.created_at desc, ep.entry_id desc
           ) filter (where not coalesce(p_active_only_episodes, true) or ep.employment_status <> 'OFF'),
           '[]'::jsonb
         )
    into v_episode_count, v_episodes
    from visible_episodes ep;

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
    'pii_redacted', (not v_in_scope),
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
      'can_intake_edit', (v_can_intake and v_in_scope and v_wp.merged_into_worker_id is null),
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

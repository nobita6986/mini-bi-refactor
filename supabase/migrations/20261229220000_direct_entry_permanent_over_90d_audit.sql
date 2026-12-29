-- =============================================================================
-- Migration #410: Audit & ON -> OFF transition for Permanent (Chính thức) workers
--                 working continuously without interruption for > 90 days
--                 (company commission cap policy).
--
-- Scope:
--   1. Patch `public.crm__internal_trg_employment_status_offboarding` in-place
--      to honor transaction-local GUC `direct_entry.suppress_crm_offboarding = 'on'`
--      so commission-cap OFF transitions for active permanent factory workers
--      do NOT flood CRM Telesale re-engagement queues.
--   2. Add `service_role`-only RPC `public.direct_entry_list_permanent_over_90d_candidates`
--      strictly restricted to Admin / BoD (`direct_entry__internal_is_admin_or_bod`),
--      returning submitted, active-ON PERMANENT workers whose uninterrupted ON streak
--      exceeds `p_min_days` (default 90).
--   3. Add `service_role`-only RPC `public.direct_entry_apply_permanent_over_90d_off`
--      strictly restricted to Admin / BoD (`direct_entry__internal_is_admin_or_bod`),
--      re-verifying eligibility and delegating to `public.direct_entry_privileged_edit`
--      with optional CRM offboarding suppression (`p_suppress_crm = true`).
-- =============================================================================

-- 1. Patch `crm__internal_trg_employment_status_offboarding` in-place
do $patch_crm_offboarding_suppress_guc$
declare
  v_sig regprocedure :=
    'public.crm__internal_trg_employment_status_offboarding()'::regprocedure;
  v_before_owner oid;
  v_before_acl aclitem[];
  v_before_secdef boolean;
  v_before_config text[];
  v_source text;
  v_definition text;
  v_next text;
  v_old text := $old$  if new.status is distinct from 'OFF' then
    return null;
  end if;$old$;
  v_new text := $new$  if new.status is distinct from 'OFF' then
    return null;
  end if;

  if pg_catalog.current_setting('direct_entry.suppress_crm_offboarding', true) = 'on' then
    return null;
  end if;$new$;
begin
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_sig;

  v_next := replace(v_source, E'\r\n', E'\n');
  if position(v_new in v_next) > 0 then
    null;
  elsif position(v_old in v_next) > 0 then
    v_next := replace(v_next, v_old, v_new);
    execute replace(replace(v_definition, E'\r\n', E'\n'), replace(v_source, E'\r\n', E'\n'), v_next);
  else
    raise exception 'suppress_crm_offboarding patch drift in crm__internal_trg_employment_status_offboarding'
      using errcode = '55000';
  end if;

  if not exists (
    select 1 from pg_catalog.pg_proc p
     where p.oid = v_sig
       and p.proowner = v_before_owner
       and p.proacl is not distinct from v_before_acl
       and p.prosecdef is not distinct from v_before_secdef
       and p.proconfig is not distinct from v_before_config
  ) then
    raise exception 'patch changed security metadata on crm__internal_trg_employment_status_offboarding'
      using errcode = '55000';
  end if;
end;
$patch_crm_offboarding_suppress_guc$;

-- 2. Read-only RPC (Admin / BoD ONLY): List Permanent workers ON continuously > p_min_days
create or replace function public.direct_entry_list_permanent_over_90d_candidates(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_min_days integer default 90
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_today date := public.direct_entry_authorization_date();
  v_min_days integer := greatest(1, least(coalesce(p_min_days, 90), 3650));
  v_items jsonb := '[]'::jsonb;
  v_total integer := 0;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  if not public.direct_entry__internal_is_admin_or_bod(p_app_user_id) then
    raise exception 'ACTOR_DENIED' using errcode = '42501';
  end if;

  with latest_status as (
    select distinct on (ev.entry_id)
      ev.entry_id,
      ev.status,
      ev.effective_date,
      ev.version
    from public.direct_entry_employment_status_events ev
    order by ev.entry_id, ev.version desc
  ),
  latest_off as (
    select ev.entry_id, max(ev.version) as last_off_version
    from public.direct_entry_employment_status_events ev
    where ev.status = 'OFF'
    group by ev.entry_id
  ),
  current_on_streak as (
    select
      ev.entry_id,
      min(ev.effective_date) as streak_on_since
    from public.direct_entry_employment_status_events ev
    left join latest_off lo on lo.entry_id = ev.entry_id
    where ev.status = 'ON'
      and ev.version > coalesce(lo.last_off_version, 0)
    group by ev.entry_id
  ),
  eligible as (
    select
      e.entry_id,
      e.version as entry_version,
      e.employee_code,
      coalesce(
        nullif(pg_catalog.btrim(wp.display_name), ''),
        nullif(pg_catalog.btrim(e.worker_details->>'display_name'), ''),
        e.employee_code
      ) as full_name,
      e.project_id,
      coalesce(prj.display_name, e.project_id) as project_name,
      coalesce(rec.display_name, '') as recruiter_name,
      e.first_work_date,
      case
        when lo.last_off_version is not null then coalesce(cos.streak_on_since, ls.effective_date, e.first_work_date)
        else e.first_work_date
      end as continuous_on_since,
      (lo.last_off_version is not null) as had_prior_off
    from public.direct_entries e
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
     and s.state = 'SUBMITTED'
    left join latest_status ls on ls.entry_id = e.entry_id
    left join latest_off lo on lo.entry_id = e.entry_id
    left join current_on_streak cos on cos.entry_id = e.entry_id
    left join public.direct_entry_projects prj on prj.project_id = e.project_id
    left join public.recruiters rec on rec.recruiter_id = e.recruiter_id
    left join public.worker_profiles wp
      on wp.worker_id = public.crm__internal_resolve_root_worker_id(e.worker_id)
    where e.deleted_at is null
      and e.voided_at is null
      and e.labor_type = 'PERMANENT'
      and coalesce(ls.status, 'ON') = 'ON'
  ),
  filtered as (
    select
      el.*,
      (v_today - el.continuous_on_since)::integer as continuous_days
    from eligible el
    where el.continuous_on_since is not null
      and (v_today - el.continuous_on_since) > v_min_days
    order by (v_today - el.continuous_on_since) desc, el.employee_code asc
  )
  select
    count(*)::integer,
    coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'entry_id', f.entry_id,
          'entry_version', f.entry_version,
          'employee_code', f.employee_code,
          'full_name', f.full_name,
          'project_id', f.project_id,
          'project_name', f.project_name,
          'recruiter_name', f.recruiter_name,
          'first_work_date', f.first_work_date::text,
          'continuous_on_since', f.continuous_on_since::text,
          'continuous_days', f.continuous_days,
          'had_prior_off', f.had_prior_off
        )
        order by f.continuous_days desc, f.employee_code asc
      ),
      '[]'::jsonb
    )
    into v_total, v_items
    from filtered f;

  return pg_catalog.jsonb_build_object(
    'evaluation_date', v_today::text,
    'min_days', v_min_days,
    'scope', 'all',
    'total_count', v_total,
    'items', v_items
  );
end;
$function$;

revoke all on function public.direct_entry_list_permanent_over_90d_candidates(uuid, uuid, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_list_permanent_over_90d_candidates(uuid, uuid, integer)
  to service_role;

-- 3. Mutation RPC (Admin / BoD ONLY): Transition eligible Permanent (>90 continuous days ON) worker to OFF
create or replace function public.direct_entry_apply_permanent_over_90d_off(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_entry_id uuid,
  p_expected_entry_version integer,
  p_effective_date date,
  p_reason text,
  p_suppress_crm boolean default true,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_today date := public.direct_entry_authorization_date();
  v_eff date := coalesce(p_effective_date, v_today);
  v_reason text := nullif(pg_catalog.btrim(coalesce(p_reason, '')), '');
  v_idem text := nullif(pg_catalog.btrim(coalesce(p_idempotency_key, '')), '');
  v_entry public.direct_entries%rowtype;
  v_submission_state text;
  v_latest_status text;
  v_latest_eff date;
  v_last_off_version integer;
  v_streak_on_since date;
  v_continuous_on_since date;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  if not public.direct_entry__internal_is_admin_or_bod(p_app_user_id) then
    raise exception 'ACTOR_DENIED' using errcode = '42501';
  end if;

  if p_entry_id is null
     or p_expected_entry_version is null
     or p_expected_entry_version < 1
     or v_reason is null
     or pg_catalog.length(v_reason) > 1000
     or v_idem is null
     or pg_catalog.length(v_idem) > 128
     or v_eff > v_today then
    raise exception 'PERMANENT_OVER_90D_INPUT_INVALID' using errcode = '22023';
  end if;

  select e.*
    into v_entry
    from public.direct_entries e
   where e.entry_id = p_entry_id
     and e.deleted_at is null
     and e.voided_at is null
   for share;

  if not found then
    raise exception 'ENTRY_NOT_FOUND' using errcode = 'P0002';
  end if;

  select s.state
    into v_submission_state
    from public.direct_entry_submissions s
   where s.submission_id = v_entry.submission_id;

  if v_submission_state is distinct from 'SUBMITTED'
     or v_entry.labor_type is distinct from 'PERMANENT' then
    raise exception 'PERMANENT_OVER_90D_NOT_ELIGIBLE' using errcode = 'PT409';
  end if;

  select ev.status, ev.effective_date
    into v_latest_status, v_latest_eff
    from public.direct_entry_employment_status_events ev
   where ev.entry_id = p_entry_id
   order by ev.version desc
   limit 1;

  if coalesce(v_latest_status, 'ON') <> 'ON' then
    raise exception 'PERMANENT_OVER_90D_NOT_ELIGIBLE' using errcode = 'PT409';
  end if;

  select max(ev.version)
    into v_last_off_version
    from public.direct_entry_employment_status_events ev
   where ev.entry_id = p_entry_id
     and ev.status = 'OFF';

  if v_last_off_version is not null then
    select min(ev.effective_date)
      into v_streak_on_since
      from public.direct_entry_employment_status_events ev
     where ev.entry_id = p_entry_id
       and ev.status = 'ON'
       and ev.version > v_last_off_version;
    v_continuous_on_since := coalesce(v_streak_on_since, v_latest_eff, v_entry.first_work_date);
  else
    v_continuous_on_since := v_entry.first_work_date;
  end if;

  if v_continuous_on_since is null or (v_today - v_continuous_on_since) <= 90 then
    raise exception 'PERMANENT_OVER_90D_NOT_ELIGIBLE' using errcode = 'PT409';
  end if;

  if v_eff < v_continuous_on_since then
    raise exception 'PERMANENT_OVER_90D_INPUT_INVALID' using errcode = '22023';
  end if;

  if coalesce(p_suppress_crm, true) then
    perform pg_catalog.set_config('direct_entry.suppress_crm_offboarding', 'on', true);
  end if;

  return public.direct_entry_privileged_edit(
    p_auth_subject,
    p_app_user_id,
    p_entry_id,
    p_expected_entry_version,
    pg_catalog.jsonb_build_object(
      'employment_status',
      pg_catalog.jsonb_build_object(
        'status', 'OFF',
        'effective_date', v_eff::text,
        'leave_reason', v_reason
      )
    ),
    v_reason,
    v_idem
  );
end;
$function$;

revoke all on function public.direct_entry_apply_permanent_over_90d_off(uuid, uuid, uuid, integer, date, text, boolean, text)
  from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_apply_permanent_over_90d_off(uuid, uuid, uuid, integer, date, text, boolean, text)
  to service_role;

-- Align function owners with `public.direct_entries` (defense-in-depth with Migration #388)
do $align_permanent_over_90d_owners$
declare
  v_base_owner_oid oid;
  v_base_owner name;
  v_fn regprocedure;
  v_proc_owner_oid oid;
begin
  select c.relowner, r.rolname
    into v_base_owner_oid, v_base_owner
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entries'::pg_catalog.regclass;

  for v_fn, v_proc_owner_oid in
    select p.oid::pg_catalog.regprocedure, p.proowner
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname in (
         'direct_entry_list_permanent_over_90d_candidates',
         'direct_entry_apply_permanent_over_90d_off'
       )
  loop
    if v_proc_owner_oid is distinct from v_base_owner_oid
       and pg_catalog.pg_has_role(current_user, v_base_owner_oid, 'SET') then
      execute pg_catalog.format('alter function %s owner to %I', v_fn, v_base_owner);
    end if;
  end loop;
end;
$align_permanent_over_90d_owners$;

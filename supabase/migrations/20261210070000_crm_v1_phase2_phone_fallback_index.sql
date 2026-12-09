-- =============================================================================
-- Migration: 20261210070000_crm_v1_phase2_phone_fallback_index.sql
-- Purpose:
--   1. Add partial expression indexes on normalized Vietnam phones for active
--      worker_profiles and historical/active direct_entries rows so
--      crm_check_phone_live_v1 scales without scanning direct_entries.
--   2. Update crm_check_phone_live_v1(uuid, uuid, text) to drive matched_entries
--      through the indexed worker_profiles + direct_entries phone branches
--      (preserving exact 0-CCCD / 0-private-note contract, STABLE volatility,
--      SECURITY DEFINER, search_path = pg_catalog, public, and service_role-only
--      EXECUTE ACL).
-- =============================================================================

begin;

create index if not exists worker_profiles_active_norm_phone_idx
  on public.worker_profiles (public.crm__internal_normalize_phone(phone))
 where merged_into_worker_id is null
   and phone is not null;

create index if not exists direct_entries_provided_norm_phone_idx
  on public.direct_entries (public.crm__internal_normalize_phone(worker_details->'phone'->>'value'))
 where deleted_at is null
   and voided_at is null
   and (worker_details->'phone'->>'state') = 'provided';

create or replace function public.crm_check_phone_live_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_phone text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_phone text := public.crm__internal_normalize_phone(p_phone);
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_auth_date date := public.direct_entry_authorization_date();
  v_has_crm boolean := false;
  v_is_shared boolean := false;
  v_dnc boolean := false;
  v_open_cycle public.crm_care_cycles%rowtype;
  v_open_found boolean := false;
  v_prot_expires timestamptz := null;
  v_assigned_name text := null;
  v_existing_crm jsonb := null;
  v_former_worker jsonb := null;
begin
  perform public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');

  if v_phone is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  select
    pg_catalog.count(*) > 0,
    coalesce(pg_catalog.bool_or(cp.is_shared_phone), false),
    coalesce(pg_catalog.bool_or(ct.do_not_contact), false)
    into v_has_crm, v_is_shared, v_dnc
    from public.crm_contact_phones cp
    join public.crm_contacts ct on ct.contact_id = cp.contact_id
   where cp.phone_normalized = v_phone
     and cp.active = true;

  if v_has_crm then
    select c.*
      into v_open_cycle
      from public.crm_contact_phones cp
      join public.crm_care_cycles c on c.contact_id = cp.contact_id
     where cp.phone_normalized = v_phone
       and cp.active = true
       and c.queue_state in ('QUEUED', 'ASSIGNED')
     order by (c.queue_state = 'ASSIGNED') desc, c.created_at desc
     limit 1;

    v_open_found := found;
    if v_open_found and v_open_cycle.queue_state = 'ASSIGNED' then
      v_prot_expires := public.crm__internal_cycle_protection_expires_at(v_open_cycle.care_cycle_id);
      select u.display_name
        into v_assigned_name
        from public.direct_entry_app_users u
       where u.app_user_id = v_open_cycle.assigned_app_user_id;
    end if;

    v_existing_crm := pg_catalog.jsonb_build_object(
      'exists', true,
      'is_shared_phone', v_is_shared,
      'do_not_contact', v_dnc,
      'open_queue_state', case when v_open_found then v_open_cycle.queue_state else null end,
      'is_protected', (
        v_open_found
        and v_open_cycle.queue_state = 'ASSIGNED'
        and v_prot_expires is not null
        and v_prot_expires > v_now
      ),
      'assigned_display_name', v_assigned_name,
      'protection_expires_at', public.crm__internal_iso_utc(v_prot_expires)
    );
  end if;

  with recursive matched_workers(worker_id) as (
    select wp.worker_id
      from public.worker_profiles wp
     where wp.merged_into_worker_id is null
       and wp.phone is not null
       and public.crm__internal_normalize_phone(wp.phone) = v_phone
    union
    select child.worker_id
      from public.worker_profiles child
      join matched_workers mw on child.merged_into_worker_id = mw.worker_id
  ),
  candidate_entry_ids as (
    select e.entry_id
      from public.direct_entries e
     where e.worker_id in (select mw.worker_id from matched_workers mw)
       and e.deleted_at is null
       and e.voided_at is null
    union
    select e.entry_id
      from public.direct_entries e
     where e.deleted_at is null
       and e.voided_at is null
       and (e.worker_details->'phone'->>'state') = 'provided'
       and public.crm__internal_normalize_phone(e.worker_details->'phone'->>'value') = v_phone
  ),
  matched_entries as materialized (
    select
      e.entry_id,
      e.project_id,
      e.first_work_date,
      e.intake_confirmation_status,
      e.transfer_activation_pending,
      public.crm__internal_resolve_root_worker_id(e.worker_id) as root_worker_id,
      coalesce(wp.display_name, e.worker_details->>'display_name') as display_name,
      wp.worker_code,
      coalesce(
        'w:' || public.crm__internal_resolve_root_worker_id(e.worker_id)::text,
        case
          when e.worker_details->'national_id'->>'state' = 'provided'
               and public.direct_entry_is_canonical_national_id(
                 public.direct_entry_canonical_national_id(e.worker_details->'national_id'->>'value')
               )
            then 'nid:' || public.direct_entry_canonical_national_id(e.worker_details->'national_id'->>'value')
          else 'e:' || e.entry_id::text
        end
      ) as person_key
    from public.direct_entries e
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
     and s.state = 'SUBMITTED'
    left join public.worker_profiles wp
      on wp.worker_id = public.crm__internal_resolve_root_worker_id(e.worker_id)
   where e.entry_id in (select ce.entry_id from candidate_entry_ids ce)
     and e.deleted_at is null
     and e.voided_at is null
  ),
  non_superseded_events as materialized (
    select ev.event_id, ev.entry_id, ev.status, ev.effective_date, ev.version
      from public.direct_entry_employment_status_events ev
     where ev.entry_id in (select me.entry_id from matched_entries me)
       and ev.effective_date <= v_auth_date
       and not exists (
         select 1 from public.direct_entry_employment_status_events r
          where r.supersedes_event_id = ev.event_id
       )
  ),
  latest_entry_status as (
    select distinct on (nse.entry_id)
      nse.entry_id,
      nse.status as latest_status
    from non_superseded_events nse
    order by nse.entry_id, nse.effective_date desc, nse.version desc, nse.event_id desc
  ),
  latest_entry_off as (
    select distinct on (nse.entry_id)
      nse.entry_id,
      nse.effective_date as last_off_date
    from non_superseded_events nse
    where nse.status = 'OFF'
    order by nse.entry_id, nse.effective_date desc, nse.version desc, nse.event_id desc
  ),
  ep as (
    select
      me.*,
      les.latest_status,
      leo.last_off_date
    from matched_entries me
    left join latest_entry_status les on les.entry_id = me.entry_id
    left join latest_entry_off leo on leo.entry_id = me.entry_id
  ),
  person_pool as (
    select
      ep.person_key,
      (pg_catalog.array_agg(ep.root_worker_id order by ep.last_off_date desc nulls last, ep.first_work_date desc, ep.entry_id desc))[1] as worker_id,
      (pg_catalog.array_agg(ep.worker_code order by ep.last_off_date desc nulls last, ep.first_work_date desc, ep.entry_id desc))[1] as worker_code,
      (pg_catalog.array_agg(ep.display_name order by ep.last_off_date desc nulls last, ep.first_work_date desc, ep.entry_id desc))[1] as display_name,
      case
        when coalesce(pg_catalog.bool_or(ep.latest_status = 'ON'), false) then 'ON'
        when coalesce(pg_catalog.bool_or(ep.intake_confirmation_status = 'PENDING' or ep.transfer_activation_pending = true), false) then 'PENDING'
        when pg_catalog.max(ep.last_off_date) is not null then 'OFF'
        else 'UNKNOWN'
      end as current_status,
      (pg_catalog.array_agg(ep.project_id order by ep.last_off_date desc nulls last, ep.first_work_date desc, ep.entry_id desc))[1] as last_project_id,
      pg_catalog.max(ep.last_off_date) as last_off_date
    from ep
    group by ep.person_key
  )
  select pg_catalog.jsonb_build_object(
    'worker_id', pp.worker_id,
    'worker_code', pp.worker_code,
    'display_name', pp.display_name,
    'current_status', pp.current_status,
    'last_project_name', prj.display_name,
    'last_off_date', pp.last_off_date,
    'days_since_off', case
      when pp.last_off_date is not null then (v_auth_date - pp.last_off_date)::integer
      else null
    end
  )
    into v_former_worker
    from person_pool pp
    left join public.direct_entry_projects prj on prj.project_id = pp.last_project_id
   order by (pp.current_status = 'OFF') desc, pp.last_off_date desc nulls last, pp.worker_code asc nulls last
   limit 1;

  if v_former_worker is null then
    select pg_catalog.jsonb_build_object(
      'worker_id', wp.worker_id,
      'worker_code', wp.worker_code,
      'display_name', wp.display_name,
      'current_status', 'NO_ENTRIES',
      'last_project_name', null,
      'last_off_date', null,
      'days_since_off', null
    )
      into v_former_worker
      from public.worker_profiles wp
     where wp.merged_into_worker_id is null
       and wp.phone is not null
       and public.crm__internal_normalize_phone(wp.phone) = v_phone
     order by wp.created_at desc, wp.worker_id asc
     limit 1;
  end if;

  return pg_catalog.jsonb_build_object(
    'phone_normalized', v_phone,
    'existing_crm', v_existing_crm,
    'former_worker', v_former_worker
  );
end;
$function$;

revoke all on function public.crm_check_phone_live_v1(uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_check_phone_live_v1(uuid, uuid, text)
  to service_role;

do $postcheck$
declare
  v_sig constant text := 'public.crm_check_phone_live_v1(uuid, uuid, text)';
  v_target_owner_oid oid;
  v_target_owner name;
  v_can_set_owner boolean := false;
  v_oid oid;
  v_rec record;
  v_idx text;
  v_idx_oid oid;
  v_idx_valid boolean;
begin
  foreach v_idx in array array[
    'public.worker_profiles_active_norm_phone_idx',
    'public.direct_entries_provided_norm_phone_idx'
  ] loop
    v_idx_oid := pg_catalog.to_regclass(v_idx);
    if v_idx_oid is null then
      raise exception 'CRM V1 phone index postcheck failed: missing index %', v_idx using errcode = '55000';
    end if;
    select i.indisvalid
      into v_idx_valid
      from pg_catalog.pg_index i
     where i.indexrelid = v_idx_oid;
    if not coalesce(v_idx_valid, false) then
      raise exception 'CRM V1 phone index postcheck failed: invalid index %', v_idx using errcode = '55000';
    end if;
  end loop;

  select c.relowner, r.rolname
    into v_target_owner_oid, v_target_owner
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entries'::pg_catalog.regclass;

  v_can_set_owner := v_target_owner_oid is not null
    and pg_catalog.pg_has_role(current_user, v_target_owner_oid, 'SET');

  v_oid := pg_catalog.to_regprocedure(v_sig);
  if v_oid is null then
    raise exception 'CRM V1 phone index postcheck failed: missing RPC %', v_sig using errcode = '55000';
  end if;

  select p.proowner, p.prosecdef, p.provolatile, p.proconfig, p.proacl
    into v_rec
    from pg_catalog.pg_proc p
   where p.oid = v_oid;

  if v_can_set_owner and v_rec.proowner is distinct from v_target_owner_oid then
    execute pg_catalog.format('alter function %s owner to %I', v_sig, v_target_owner);
    select p.proowner, p.prosecdef, p.provolatile, p.proconfig, p.proacl
      into v_rec
      from pg_catalog.pg_proc p
     where p.oid = v_oid;
  end if;

  if not coalesce(v_rec.prosecdef, false)
     or v_rec.provolatile <> 's'
     or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[]))) then
    raise exception 'CRM V1 phone index postcheck failed: metadata invalid on %', v_sig using errcode = '55000';
  end if;

  if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
     or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
     or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
     or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
     or exists (
       select 1
         from pg_catalog.aclexplode(coalesce(v_rec.proacl, pg_catalog.acldefault('f', v_rec.proowner))) a
        where a.grantee = 0 and a.privilege_type = 'EXECUTE'
     ) then
    raise exception 'CRM V1 phone index postcheck failed: RPC ACL invalid on %', v_sig using errcode = '55000';
  end if;
end
$postcheck$;

commit;

-- =============================================================================
-- CRM V1 Hotfix 3:
--   1. Auto-grant crm:CRM_AGENT to active system group RECRUITER_OPERATIONS
--      ("Nhân viên Tuyển dụng") so internal recruiters have default CRM access.
--   2. Lock offboarding pool listing (crm_list_offboarding_candidates_v3, with
--      v2 and v1 delegating directly to v3) and enqueue
--      (crm_enqueue_offboarding_candidates_v1) to MANAGE (CRM_MANAGER /
--      CRM_ADMIN / Full Admin) only; CRM_AGENT and CRM_BOD_VIEWER fail-closed
--      with PT403 (CRM_FORBIDDEN).
--   3. Keep crm__internal_trg_employment_status_offboarding untouched so
--      newly-OFF HRP/CTV workers continue auto-routing to their original
--      recruiter for the priority window.
-- (append-only forward migration)
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Grant crm:CRM_AGENT to System Group RECRUITER_OPERATIONS
-- =============================================================================

insert into public.authz_user_group_module_roles (
  group_id, module_code, role_code, reason
)
select
  g.group_id,
  'crm',
  'CRM_AGENT',
  'Cấp quyền tác nghiệp CRM mặc định cho toàn bộ Nhân viên Tuyển dụng nội bộ'
from public.authz_user_groups g
join public.organization_departments d
  on d.department_id = g.department_id
 and d.is_active = true
where g.code = 'RECRUITER_OPERATIONS'
  and g.active = true
  and g.team_id is null
  and g.is_system_admin = false
on conflict (group_id, module_code, role_code) where ended_at is null do nothing;

-- =============================================================================
-- SECTION 2: Lock crm_list_offboarding_candidates_v3 to MANAGE Only
-- (v2 and v1 are SQL wrappers delegating straight to v3 with zero pre-bypass)
-- =============================================================================

create or replace function public.crm_list_offboarding_candidates_v3(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_min_off_days integer default null,
  p_recare_cooldown_days integer default null,
  p_excluded_keywords text[] default null,
  p_project_id text default null,
  p_industrial_park_id uuid default null,
  p_search text default null,
  p_page integer default 1,
  p_page_size integer default 20,
  p_origin_kind text default null,
  p_only_with_phone boolean default true
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_policy public.crm_policy_settings%rowtype;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_auth_date date := public.direct_entry_authorization_date();
  v_min_off_days integer;
  v_recare_days integer;
  v_keywords text[];
  v_keywords_folded text[];
  v_project_id text := nullif(pg_catalog.btrim(p_project_id), '');
  v_origin_kind text := nullif(pg_catalog.upper(pg_catalog.btrim(p_origin_kind)), '');
  v_only_with_phone boolean := coalesce(p_only_with_phone, true);
  v_search_folded text := nullif(public.crm__internal_fold_vietnamese(p_search), '');
  v_search_digits text := nullif(pg_catalog.regexp_replace(coalesce(p_search, ''), '[^0-9]+', '', 'g'), '');
  v_page integer := coalesce(p_page, 1);
  v_page_size integer := coalesce(p_page_size, 20);
  v_offset bigint;
  v_total_count integer := 0;
  v_total_pages integer := 0;
  v_items jsonb := '[]'::jsonb;
begin
  perform public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'MANAGE');

  select * into v_policy from public.crm_policy_settings p where p.policy_key = 'DEFAULT';

  v_min_off_days := coalesce(p_min_off_days, v_policy.default_offboarding_cooldown_days);
  v_recare_days := coalesce(p_recare_cooldown_days, v_policy.recare_cooldown_after_closed_cycle_days);
  if v_min_off_days not between 0 and 365 or v_recare_days not between 0 and 365 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_origin_kind is not null and v_origin_kind not in ('HRP_DIRECT', 'HRP_CTV', 'VENDOR') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_page < 1 or v_page_size not between 1 and 100 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_keywords := coalesce(
    array(
      select distinct nullif(pg_catalog.btrim(x), '')
        from unnest(coalesce(p_excluded_keywords, v_policy.excluded_leave_reason_keywords)) as x
       where nullif(pg_catalog.btrim(x), '') is not null
       order by 1 asc
    ),
    array[]::text[]
  );
  v_keywords_folded := coalesce(
    array(
      select distinct public.crm__internal_fold_vietnamese(k)
        from unnest(v_keywords) as k
       where nullif(public.crm__internal_fold_vietnamese(k), '') is not null
    ),
    array[]::text[]
  );
  v_offset := (v_page::bigint - 1) * v_page_size::bigint;

  with active_entries as materialized (
    select
      e.entry_id,
      e.employee_code,
      e.project_id,
      e.first_work_date,
      e.created_at,
      e.intake_confirmation_status,
      e.transfer_activation_pending,
      e.provider_type,
      e.collaborator_id,
      col.display_name as collaborator_name,
      case when e.provider_type = 'vendor' then coalesce(e.vendor_id, vnd_rpm.vendor_id) else null end as vendor_id,
      case when e.provider_type = 'vendor' then coalesce(vnd_entry.display_name, vnd_rpm.vendor_name) else null end as vendor_name,
      case
        when e.provider_type = 'vendor' then 'VENDOR'
        when e.provider_type = 'hrp' and e.collaborator_id is not null then 'HRP_CTV'
        else 'HRP_DIRECT'
      end as offboarding_origin_kind,
      public.crm__internal_resolve_root_worker_id(e.worker_id) as root_worker_id,
      coalesce(wp.display_name, e.worker_details->>'display_name') as display_name,
      wp.worker_code,
      coalesce(
        public.crm__internal_normalize_phone(wp.phone),
        case
          when e.worker_details->'phone'->>'state' = 'provided'
            then public.crm__internal_normalize_phone(e.worker_details->'phone'->>'value')
          else null
        end
      ) as phone_normalized,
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
    left join public.collaborators col
      on col.collaborator_id = e.collaborator_id
    left join public.vendors vnd_entry
      on e.provider_type = 'vendor'
     and vnd_entry.vendor_id = e.vendor_id
    left join lateral (
      select rpm.vendor_id, vnd.display_name as vendor_name
        from public.recruiter_provider_memberships rpm
        left join public.vendors vnd
          on vnd.vendor_id = rpm.vendor_id
       where e.provider_type = 'vendor'
         and rpm.recruiter_id = e.recruiter_id
         and rpm.provider_type = 'vendor'
         and rpm.is_current = true
       order by rpm.valid_from desc
       limit 1
    ) vnd_rpm on e.provider_type = 'vendor'
    where e.deleted_at is null
      and e.voided_at is null
  ),
  non_superseded_events as materialized (
    select ev.event_id, ev.entry_id, ev.status, ev.effective_date, ev.leave_reason_text, ev.version
      from public.direct_entry_employment_status_events ev
     where ev.effective_date <= v_auth_date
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
      nse.effective_date as last_off_date,
      nse.leave_reason_text
    from non_superseded_events nse
    where nse.status = 'OFF'
    order by nse.entry_id, nse.effective_date desc, nse.version desc, nse.event_id desc
  ),
  ep as (
    select
      ae.*,
      les.latest_status,
      leo.last_off_date,
      leo.leave_reason_text
    from active_entries ae
    left join latest_entry_status les on les.entry_id = ae.entry_id
    left join latest_entry_off leo on leo.entry_id = ae.entry_id
  ),
  person_pool as (
    select
      ep.person_key,
      pg_catalog.max(ep.last_off_date) as last_off_date,
      (pg_catalog.array_agg(ep.entry_id order by ep.last_off_date desc nulls last, ep.first_work_date desc, ep.entry_id desc))[1] as entry_id,
      (pg_catalog.array_agg(ep.root_worker_id order by ep.last_off_date desc nulls last, ep.first_work_date desc, ep.entry_id desc))[1] as worker_id,
      (pg_catalog.array_agg(ep.worker_code order by ep.last_off_date desc nulls last, ep.first_work_date desc, ep.entry_id desc))[1] as worker_code,
      (pg_catalog.array_agg(ep.employee_code order by ep.last_off_date desc nulls last, ep.first_work_date desc, ep.entry_id desc))[1] as employee_code,
      (pg_catalog.array_agg(ep.display_name order by ep.last_off_date desc nulls last, ep.first_work_date desc, ep.entry_id desc))[1] as full_name,
      (pg_catalog.array_agg(ep.phone_normalized order by (ep.phone_normalized is not null) desc, ep.last_off_date desc nulls last, ep.first_work_date desc))[1] as phone_normalized,
      (pg_catalog.array_agg(ep.project_id order by ep.last_off_date desc nulls last, ep.first_work_date desc, ep.entry_id desc))[1] as last_project_id,
      (pg_catalog.array_agg(ep.leave_reason_text order by ep.last_off_date desc nulls last, ep.first_work_date desc, ep.entry_id desc))[1] as leave_reason_text,
      (pg_catalog.array_agg(ep.provider_type order by ep.last_off_date desc nulls last, ep.first_work_date desc, ep.entry_id desc))[1] as provider_type,
      (pg_catalog.array_agg(ep.collaborator_id order by ep.last_off_date desc nulls last, ep.first_work_date desc, ep.entry_id desc))[1] as collaborator_id,
      (pg_catalog.array_agg(ep.collaborator_name order by ep.last_off_date desc nulls last, ep.first_work_date desc, ep.entry_id desc))[1] as collaborator_name,
      (pg_catalog.array_agg(ep.vendor_id order by ep.last_off_date desc nulls last, ep.first_work_date desc, ep.entry_id desc))[1] as vendor_id,
      (pg_catalog.array_agg(ep.vendor_name order by ep.last_off_date desc nulls last, ep.first_work_date desc, ep.entry_id desc))[1] as vendor_name,
      (pg_catalog.array_agg(ep.offboarding_origin_kind order by ep.last_off_date desc nulls last, ep.first_work_date desc, ep.entry_id desc))[1] as offboarding_origin_kind
    from ep
    group by ep.person_key
    having not coalesce(pg_catalog.bool_or(ep.latest_status = 'ON'), false)
       and not coalesce(pg_catalog.bool_or(ep.intake_confirmation_status = 'PENDING' or ep.transfer_activation_pending = true), false)
       and pg_catalog.max(ep.last_off_date) is not null
       and pg_catalog.max(ep.last_off_date) <= v_auth_date - v_min_off_days
  ),
  eligible as (
    select
      pp.*,
      (v_auth_date - pp.last_off_date)::integer as days_since_off,
      prj.display_name as last_project_name
    from person_pool pp
    join public.direct_entry_projects prj on prj.project_id = pp.last_project_id
    where (not v_only_with_phone or pp.phone_normalized is not null)
      and (v_project_id is null or pp.last_project_id = v_project_id)
      and (v_origin_kind is null or pp.offboarding_origin_kind = v_origin_kind)
      and (
        p_industrial_park_id is null
        or exists (
          select 1 from public.recruitment_project_briefs b
           where b.project_id = pp.last_project_id
             and b.industrial_park_id = p_industrial_park_id
        )
      )
      -- Excluded leave-reason keywords (folded Vietnamese comparison)
      and not exists (
        select 1
          from unnest(v_keywords_folded) as kw
         where public.crm__internal_fold_vietnamese(coalesce(pp.leave_reason_text, '')) like '%' || kw || '%'
      )
      -- Exclude do_not_contact contacts (by worker_id or phone)
      and not exists (
        select 1
          from public.crm_contacts ct
          left join public.crm_contact_phones cp
            on cp.contact_id = ct.contact_id and cp.active = true and cp.is_shared_phone = false
         where ct.do_not_contact = true
           and (
             (pp.worker_id is not null and ct.worker_id = pp.worker_id)
             or (pp.phone_normalized is not null and cp.phone_normalized = pp.phone_normalized)
           )
      )
      -- Exclude contacts with an open CRM care cycle
      and not exists (
        select 1
          from public.crm_care_cycles c
          join public.crm_contacts ct on ct.contact_id = c.contact_id
          left join public.crm_contact_phones cp
            on cp.contact_id = ct.contact_id and cp.active = true and cp.is_shared_phone = false
         where c.queue_state in ('QUEUED', 'ASSIGNED')
           and (
             (pp.worker_id is not null and ct.worker_id = pp.worker_id)
             or (pp.phone_normalized is not null and cp.phone_normalized = pp.phone_normalized)
           )
      )
      -- Exclude contacts within recare cooldown after a recently closed CRM cycle
      and (
        v_recare_days = 0
        or not exists (
          select 1
            from public.crm_care_cycles c
            join public.crm_contacts ct on ct.contact_id = c.contact_id
            left join public.crm_contact_phones cp
              on cp.contact_id = ct.contact_id and cp.active = true and cp.is_shared_phone = false
           where c.queue_state = 'CLOSED'
             and c.closed_at is not null
             and c.closed_at > v_now - pg_catalog.make_interval(days => v_recare_days)
             and (
               (pp.worker_id is not null and ct.worker_id = pp.worker_id)
               or (pp.phone_normalized is not null and cp.phone_normalized = pp.phone_normalized)
             )
        )
      )
      and (
        v_search_folded is null
        or public.crm__internal_fold_vietnamese(pp.full_name) like '%' || v_search_folded || '%'
        or pg_catalog.lower(pp.employee_code) like '%' || v_search_folded || '%'
        or (pp.worker_code is not null and pg_catalog.lower(pp.worker_code) like '%' || v_search_folded || '%')
        or (
          v_search_digits is not null
          and pg_catalog.char_length(v_search_digits) >= 3
          and pp.phone_normalized like '%' || v_search_digits || '%'
        )
      )
  )
  select
    (select pg_catalog.count(*)::integer from eligible),
    coalesce((
      select pg_catalog.jsonb_agg(sub.item order by sub.ord)
        from (
          select
            row_number() over (order by el.last_off_date desc, el.entry_id desc) as ord,
            pg_catalog.jsonb_build_object(
              'entry_id', el.entry_id,
              'worker_id', el.worker_id,
              'worker_code', el.worker_code,
              'employee_code', el.employee_code,
              'full_name', el.full_name,
              'phone_normalized', el.phone_normalized,
              'last_project_id', el.last_project_id,
              'last_project_name', el.last_project_name,
              'last_off_date', el.last_off_date,
              'days_since_off', el.days_since_off,
              'leave_reason_text', el.leave_reason_text,
              'provider_type', el.provider_type,
              'collaborator_id', el.collaborator_id,
              'collaborator_name', el.collaborator_name,
              'vendor_id', el.vendor_id,
              'vendor_name', el.vendor_name,
              'offboarding_origin_kind', el.offboarding_origin_kind
            ) as item
          from eligible el
          order by el.last_off_date desc, el.entry_id desc
          limit v_page_size
          offset v_offset
        ) sub
    ), '[]'::jsonb)
  into v_total_count, v_items;

  v_total_pages := case
    when v_total_count = 0 then 0
    else ((v_total_count + v_page_size - 1) / v_page_size)::integer
  end;

  return pg_catalog.jsonb_build_object(
    'items', v_items,
    'pagination', pg_catalog.jsonb_build_object(
      'page', v_page,
      'page_size', v_page_size,
      'total_count', coalesce(v_total_count, 0),
      'total_pages', coalesce(v_total_pages, 0)
    ),
    'applied_policy', pg_catalog.jsonb_build_object(
      'min_off_days', v_min_off_days,
      'recare_cooldown_days', v_recare_days,
      'excluded_keywords', pg_catalog.to_jsonb(v_keywords),
      'only_with_phone', v_only_with_phone
    )
  );
end;
$function$;

revoke all on function public.crm_list_offboarding_candidates_v3(
  uuid, uuid, integer, integer, text[], text, uuid, text, integer, integer, text, boolean
) from public, anon, authenticated, service_role;
grant execute on function public.crm_list_offboarding_candidates_v3(
  uuid, uuid, integer, integer, text[], text, uuid, text, integer, integer, text, boolean
) to service_role;

-- =============================================================================
-- SECTION 3: Lock crm_enqueue_offboarding_candidates_v1 to MANAGE Only
-- =============================================================================

create or replace function public.crm_enqueue_offboarding_candidates_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_entry_ids uuid[],
  p_assign_to_self boolean default false,
  p_target_project_id text default null,
  p_target_industrial_park_id uuid default null,
  p_campaign_id uuid default null,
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
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'ENQUEUE_OFFBOARDING';
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_auth_date date := public.direct_entry_authorization_date();
  v_policy public.crm_policy_settings%rowtype;
  v_campaign public.crm_campaigns%rowtype;
  v_entry_ids uuid[] := coalesce(
    array(select distinct x from unnest(coalesce(p_entry_ids, array[]::uuid[])) as x where x is not null order by 1 asc),
    array[]::uuid[]
  );
  v_assign_self boolean := coalesce(p_assign_to_self, false);
  v_project_id text := nullif(pg_catalog.btrim(p_target_project_id), '');
  v_effective_project_id text;
  v_effective_park_id uuid;
  v_entry_id uuid;
  v_rec record;
  v_has_on boolean;
  v_has_pending boolean;
  v_last_off record;
  v_has_dnc boolean;
  v_has_open boolean;
  v_origin_kind text;
  v_raw_context jsonb;
  v_priority_user_id uuid;
  v_weighted_user_id uuid;
  v_assign_target_id uuid;
  v_ingested jsonb;
  v_cycle_id uuid;
  v_cycle public.crm_care_cycles%rowtype;
  v_enqueued jsonb := '[]'::jsonb;
  v_skipped jsonb := '[]'::jsonb;
  v_hash text;
  v_replayed jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'MANAGE');

  if v_assign_self and not coalesce((v_access->>'can_self_claim_queue')::boolean, false) then
    raise exception 'CRM_SELF_CLAIM_DISABLED' using errcode = 'PT403';
  end if;
  if coalesce(pg_catalog.array_length(v_entry_ids, 1), 0) not between 1 and 50 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_project_id is not null and not exists (select 1 from public.direct_entry_projects p where p.project_id = v_project_id) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_target_industrial_park_id is not null and not exists (select 1 from public.industrial_parks ip where ip.industrial_park_id = p_target_industrial_park_id) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_campaign_id is not null then
    select cm.target_project_id, cm.target_industrial_park_id
      into v_campaign.target_project_id, v_campaign.target_industrial_park_id
      from public.crm_campaigns cm
     where cm.campaign_id = p_campaign_id;
    if not found then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
  end if;

  v_effective_project_id := coalesce(v_project_id, v_campaign.target_project_id);
  v_effective_park_id := coalesce(p_target_industrial_park_id, v_campaign.target_industrial_park_id);

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'entry_ids', pg_catalog.to_jsonb(v_entry_ids),
      'assign_to_self', v_assign_self,
      'target_project_id', v_project_id,
      'target_industrial_park_id', p_target_industrial_park_id,
      'campaign_id', p_campaign_id
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  select p.* into v_policy from public.crm_policy_settings p where p.policy_key = 'DEFAULT';

  foreach v_entry_id in array v_entry_ids loop
    select
      e.entry_id,
      e.project_id,
      prj.display_name as project_name,
      e.recruiter_id,
      e.provider_type,
      e.collaborator_id,
      col.display_name as collaborator_name,
      case when e.provider_type = 'vendor' then coalesce(e.vendor_id, vnd_rpm.vendor_id) else null end as vendor_id,
      case when e.provider_type = 'vendor' then coalesce(vnd_entry.display_name, vnd_rpm.vendor_name) else null end as vendor_name,
      public.crm__internal_resolve_root_worker_id(e.worker_id) as root_worker_id,
      coalesce(wp.display_name, e.worker_details->>'display_name') as display_name,
      coalesce(
        public.crm__internal_normalize_phone(wp.phone),
        case
          when e.worker_details->'phone'->>'state' = 'provided'
            then public.crm__internal_normalize_phone(e.worker_details->'phone'->>'value')
          else null
        end
      ) as phone_normalized,
      case
        when e.worker_details->'national_id'->>'state' = 'provided'
             and public.direct_entry_is_canonical_national_id(
               public.direct_entry_canonical_national_id(e.worker_details->'national_id'->>'value')
             )
          then public.direct_entry_canonical_national_id(e.worker_details->'national_id'->>'value')
        else null
      end as national_id_norm
    into v_rec
    from public.direct_entries e
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
     and s.state = 'SUBMITTED'
    left join public.worker_profiles wp
      on wp.worker_id = public.crm__internal_resolve_root_worker_id(e.worker_id)
    left join public.direct_entry_projects prj
      on prj.project_id = e.project_id
    left join public.collaborators col
      on col.collaborator_id = e.collaborator_id
    left join public.vendors vnd_entry
      on e.provider_type = 'vendor'
     and vnd_entry.vendor_id = e.vendor_id
    left join lateral (
      select rpm.vendor_id, vnd.display_name as vendor_name
        from public.recruiter_provider_memberships rpm
        left join public.vendors vnd
          on vnd.vendor_id = rpm.vendor_id
       where e.provider_type = 'vendor'
         and rpm.recruiter_id = e.recruiter_id
         and rpm.provider_type = 'vendor'
         and rpm.is_current = true
       order by rpm.valid_from desc
       limit 1
    ) vnd_rpm on e.provider_type = 'vendor'
    where e.entry_id = v_entry_id
      and e.voided_at is null
      and e.deleted_at is null;

    if not found then
      v_skipped := v_skipped || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('entry_id', v_entry_id, 'reason', 'NOT_FOUND')
      );
      continue;
    end if;

    with peer_entries as (
      select e2.entry_id, e2.intake_confirmation_status, e2.transfer_activation_pending
        from public.direct_entries e2
        join public.direct_entry_submissions s2
          on s2.submission_id = e2.submission_id
         and s2.state = 'SUBMITTED'
       where e2.voided_at is null
         and e2.deleted_at is null
         and (
           e2.entry_id = v_rec.entry_id
           or (v_rec.root_worker_id is not null and public.crm__internal_resolve_root_worker_id(e2.worker_id) = v_rec.root_worker_id)
           or (
             v_rec.national_id_norm is not null
             and e2.worker_details->'national_id'->>'state' = 'provided'
             and public.direct_entry_canonical_national_id(e2.worker_details->'national_id'->>'value') = v_rec.national_id_norm
           )
         )
    )
    select
      exists (
        select 1
          from peer_entries pe
          cross join lateral (
            select ev.status
              from public.direct_entry_employment_status_events ev
             where ev.entry_id = pe.entry_id
               and ev.effective_date <= v_auth_date
               and not exists (
                 select 1 from public.direct_entry_employment_status_events r
                  where r.supersedes_event_id = ev.event_id
               )
             order by ev.effective_date desc, ev.version desc, ev.event_id desc
             limit 1
          ) st
         where st.status = 'ON'
      ),
      exists (
        select 1 from peer_entries pe
         where pe.intake_confirmation_status = 'PENDING'
            or pe.transfer_activation_pending = true
      )
      into v_has_on, v_has_pending;

    select ev.effective_date as last_off_date, ev.leave_reason_text
      into v_last_off
      from public.direct_entry_employment_status_events ev
     where ev.entry_id = v_rec.entry_id
       and ev.status = 'OFF'
       and ev.effective_date <= v_auth_date
       and not exists (
         select 1 from public.direct_entry_employment_status_events r
          where r.supersedes_event_id = ev.event_id
       )
     order by ev.effective_date desc, ev.version desc, ev.event_id desc
     limit 1;

    if v_has_on then
      v_skipped := v_skipped || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('entry_id', v_entry_id, 'reason', 'CURRENTLY_ON')
      );
      continue;
    end if;
    if v_has_pending then
      v_skipped := v_skipped || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('entry_id', v_entry_id, 'reason', 'PENDING_INTAKE')
      );
      continue;
    end if;
    if v_last_off.last_off_date is null then
      v_skipped := v_skipped || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('entry_id', v_entry_id, 'reason', 'NOT_OFFBOARDED')
      );
      continue;
    end if;

    select
      exists (
        select 1
          from public.crm_contacts ct
          left join public.crm_contact_phones cp
            on cp.contact_id = ct.contact_id and cp.active = true and cp.is_shared_phone = false
         where ct.do_not_contact = true
           and (
             (v_rec.root_worker_id is not null and ct.worker_id = v_rec.root_worker_id)
             or (v_rec.phone_normalized is not null and cp.phone_normalized = v_rec.phone_normalized)
           )
      ),
      exists (
        select 1
          from public.crm_care_cycles c
          join public.crm_contacts ct on ct.contact_id = c.contact_id
          left join public.crm_contact_phones cp
            on cp.contact_id = ct.contact_id and cp.active = true and cp.is_shared_phone = false
         where c.queue_state in ('QUEUED', 'ASSIGNED')
           and (
             (v_rec.root_worker_id is not null and ct.worker_id = v_rec.root_worker_id)
             or (v_rec.phone_normalized is not null and cp.phone_normalized = v_rec.phone_normalized)
           )
      )
      into v_has_dnc, v_has_open;

    if v_has_dnc then
      v_skipped := v_skipped || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('entry_id', v_entry_id, 'reason', 'DO_NOT_CONTACT')
      );
      continue;
    end if;
    if v_has_open then
      v_skipped := v_skipped || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('entry_id', v_entry_id, 'reason', 'OPEN_CYCLE_EXISTS')
      );
      continue;
    end if;

    v_origin_kind := case
      when v_rec.provider_type = 'vendor' then 'VENDOR'
      when v_rec.provider_type = 'hrp' and v_rec.collaborator_id is not null then 'HRP_CTV'
      else 'HRP_DIRECT'
    end;

    v_raw_context := pg_catalog.jsonb_build_object(
      'entry_id', v_rec.entry_id,
      'old_project_id', v_rec.project_id,
      'previous_project_id', v_rec.project_id,
      'old_project_name', v_rec.project_name,
      'recruiter_id', v_rec.recruiter_id,
      'provider_type', v_rec.provider_type,
      'offboarding_origin_kind', v_origin_kind,
      'leave_date', v_last_off.last_off_date,
      'leave_reason_text', v_last_off.leave_reason_text
    );
    if v_rec.collaborator_id is not null then
      v_raw_context := v_raw_context || pg_catalog.jsonb_build_object(
        'collaborator_id', v_rec.collaborator_id,
        'collaborator_name', v_rec.collaborator_name
      );
    end if;
    if v_origin_kind = 'VENDOR' then
      v_raw_context := v_raw_context || pg_catalog.jsonb_build_object(
        'vendor_id', v_rec.vendor_id,
        'vendor_name', v_rec.vendor_name
      );
    end if;

    v_priority_user_id := null;
    v_weighted_user_id := null;
    if v_origin_kind = 'VENDOR' then
      v_assign_target_id := null;
    elsif v_assign_self then
      v_assign_target_id := p_app_user_id;
    elsif v_policy.auto_assign_offboarding_to_recruiter then
      v_priority_user_id := public.crm__internal_resolve_offboarding_priority_recruiter(v_rec.recruiter_id);
      v_assign_target_id := v_priority_user_id;
    else
      v_assign_target_id := null;
    end if;

    v_ingested := public.crm__internal_ingest_lead(
      p_source_channel => 'OFFBOARDING',
      p_idempotency_source_key => 'offboarding:' || v_rec.entry_id::text || ':' || pg_catalog.btrim(p_idempotency_key),
      p_full_name => v_rec.display_name,
      p_phone => v_rec.phone_normalized,
      p_campaign_id => p_campaign_id,
      p_offboarding_entry_id => v_rec.entry_id,
      p_worker_id => v_rec.root_worker_id,
      p_desired_project_id => v_effective_project_id,
      p_desired_industrial_park_id => v_effective_park_id,
      p_raw_context => v_raw_context,
      p_created_by_app_user_id => p_app_user_id,
      p_assign_to_app_user_id => v_assign_target_id,
      p_captured_at => v_now
    );

    v_cycle_id := (v_ingested->>'care_cycle_id')::uuid;
    select c.* into v_cycle
      from public.crm_care_cycles c
     where c.care_cycle_id = v_cycle_id
     for update;

    if (v_ingested->>'dedup_outcome') in ('NEW_CONTACT_AND_CYCLE', 'REUSED_CONTACT_NEW_CYCLE') then
      if v_origin_kind = 'VENDOR' then
        update public.crm_care_cycles c
           set queue_state = 'QUEUED',
               assigned_app_user_id = null,
               assigned_person_id = null,
               assigned_at = null,
               assignment_origin = null,
               priority_reclaim_due_at = null,
               offboarding_origin_kind = coalesce(c.offboarding_origin_kind, 'VENDOR')
         where c.care_cycle_id = v_cycle_id
         returning * into v_cycle;
      elsif v_assign_self and v_cycle.queue_state = 'ASSIGNED' then
        update public.crm_care_cycles c
           set assignment_origin = 'SELF_CLAIM',
               priority_reclaim_due_at = null,
               offboarding_origin_kind = coalesce(c.offboarding_origin_kind, v_origin_kind)
         where c.care_cycle_id = v_cycle_id
         returning * into v_cycle;

        insert into public.crm_assignment_events (
          care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
          actor_app_user_id, reason, metadata, created_at
        ) values (
          v_cycle_id, 'SELF_CLAIM', null, p_app_user_id, p_app_user_id,
          'OFFBOARDING_ENQUEUE_SELF',
          pg_catalog.jsonb_build_object(
            'entry_id', v_rec.entry_id,
            'offboarding_origin_kind', v_origin_kind
          ),
          v_now
        );
      elsif not v_assign_self and v_priority_user_id is not null and v_cycle.queue_state = 'ASSIGNED' then
        update public.crm_care_cycles c
           set assignment_origin = 'PRIORITY_OFFBOARDING_RECRUITER',
               priority_reclaim_due_at = v_now + pg_catalog.make_interval(days => v_policy.recruiter_offboarding_priority_days),
               offboarding_origin_kind = coalesce(c.offboarding_origin_kind, v_origin_kind)
         where c.care_cycle_id = v_cycle_id
         returning * into v_cycle;

        insert into public.crm_assignment_events (
          care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
          actor_app_user_id, reason, metadata, created_at
        ) values (
          v_cycle_id, 'PRIORITY_AUTO_ASSIGN', null, v_priority_user_id, p_app_user_id,
          'PRIORITY_OFFBOARDING_RECRUITER',
          pg_catalog.jsonb_build_object(
            'entry_id', v_rec.entry_id,
            'recruiter_id', v_rec.recruiter_id,
            'offboarding_origin_kind', v_origin_kind,
            'priority_days', v_policy.recruiter_offboarding_priority_days
          ),
          v_now
        );
      elsif not v_assign_self and v_cycle.queue_state = 'QUEUED' and v_policy.auto_weighted_dispatch_enabled then
        v_weighted_user_id := public.crm__internal_pick_weighted_agent(
          v_cycle.previous_assigned_app_user_id, null, '{}'::jsonb
        );
        if v_weighted_user_id is not null then
          update public.crm_care_cycles c
             set queue_state = 'ASSIGNED',
                 assigned_app_user_id = v_weighted_user_id,
                 assigned_person_id = public.crm__internal_resolve_active_person_id(v_weighted_user_id),
                 assigned_at = v_now,
                 assignment_origin = 'WEIGHTED_AUTO_DISPATCH',
                 priority_reclaim_due_at = null,
                 offboarding_origin_kind = coalesce(c.offboarding_origin_kind, v_origin_kind)
           where c.care_cycle_id = v_cycle_id
           returning * into v_cycle;

          insert into public.crm_assignment_events (
            care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
            actor_app_user_id, reason, metadata, created_at
          ) values (
            v_cycle_id, 'WEIGHTED_AUTO_ASSIGN', null, v_weighted_user_id, p_app_user_id,
            'OFFBOARDING_ENQUEUE_WEIGHTED_DISPATCH',
            pg_catalog.jsonb_build_object(
              'entry_id', v_rec.entry_id,
              'offboarding_origin_kind', v_origin_kind
            ),
            v_now
          );
        elsif v_cycle.offboarding_origin_kind is null then
          update public.crm_care_cycles c
             set offboarding_origin_kind = v_origin_kind
           where c.care_cycle_id = v_cycle_id
             and c.offboarding_origin_kind is null
           returning * into v_cycle;
        end if;
      elsif v_cycle.offboarding_origin_kind is null then
        update public.crm_care_cycles c
           set offboarding_origin_kind = v_origin_kind
         where c.care_cycle_id = v_cycle_id
           and c.offboarding_origin_kind is null
         returning * into v_cycle;
      end if;
    end if;

    v_enqueued := v_enqueued || pg_catalog.jsonb_build_array(
      v_ingested || pg_catalog.jsonb_build_object(
        'entry_id', v_entry_id,
        'queue_state', v_cycle.queue_state,
        'assigned_app_user_id', v_cycle.assigned_app_user_id,
        'assignment_origin', v_cycle.assignment_origin,
        'offboarding_origin_kind', v_cycle.offboarding_origin_kind,
        'priority_reclaim_due_at', public.crm__internal_iso_utc(v_cycle.priority_reclaim_due_at)
      )
    );
  end loop;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'enqueued_count', pg_catalog.jsonb_array_length(v_enqueued),
      'skipped_count', pg_catalog.jsonb_array_length(v_skipped),
      'enqueued', v_enqueued,
      'skipped', v_skipped
    )
  );
end;
$function$;

revoke all on function public.crm_enqueue_offboarding_candidates_v1(
  uuid, uuid, uuid[], boolean, text, uuid, uuid, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_enqueue_offboarding_candidates_v1(
  uuid, uuid, uuid[], boolean, text, uuid, uuid, text
) to service_role;

-- =============================================================================
-- SECTION 4: Fail-Closed Ownership, ACL, Grant & Contract $postcheck$
-- =============================================================================

do $postcheck$
declare
  v_target_owner_oid oid;
  v_target_owner name;
  v_can_set_owner boolean := false;
  v_oid oid;
  v_sig text;
  v_rec record;
  v_overload_names text;
  v_actual_public_crm_rpc_count integer;
  v_manage_only_rpcs text[] := array[
    'public.crm_list_offboarding_candidates_v3(uuid, uuid, integer, integer, text[], text, uuid, text, integer, integer, text, boolean)',
    'public.crm_enqueue_offboarding_candidates_v1(uuid, uuid, uuid[], boolean, text, uuid, uuid, text)'
  ];
  v_offboarding_rpcs text[] := array[
    'public.crm_list_offboarding_candidates_v3(uuid, uuid, integer, integer, text[], text, uuid, text, integer, integer, text, boolean)',
    'public.crm_list_offboarding_candidates_v2(uuid, uuid, integer, integer, text[], text, uuid, text, integer, integer, text)',
    'public.crm_list_offboarding_candidates_v1(uuid, uuid, integer, integer, text[], text, uuid, text, integer, integer)',
    'public.crm_enqueue_offboarding_candidates_v1(uuid, uuid, uuid[], boolean, text, uuid, uuid, text)'
  ];
begin
  select c.relowner, r.rolname
    into v_target_owner_oid, v_target_owner
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entries'::pg_catalog.regclass;

  if v_target_owner_oid is null or v_target_owner is null then
    raise exception 'CRM V1 Hotfix 3 postcheck failed: public.direct_entries owner missing' using errcode = '55000';
  end if;

  v_can_set_owner := pg_catalog.pg_has_role(current_user, v_target_owner_oid, 'SET');

  -- 1. Verify every active RECRUITER_OPERATIONS system group (when present) holds an active crm:CRM_AGENT grant
  if exists (
    select 1
      from public.authz_user_groups g
      join public.organization_departments d
        on d.department_id = g.department_id
       and d.is_active = true
     where g.code = 'RECRUITER_OPERATIONS'
       and g.active = true
       and g.team_id is null
       and g.is_system_admin = false
       and not exists (
         select 1
           from public.authz_user_group_module_roles mr
          where mr.group_id = g.group_id
            and mr.module_code = 'crm'
            and mr.role_code = 'CRM_AGENT'
            and mr.ended_at is null
       )
  ) then
    raise exception 'CRM V1 Hotfix 3 postcheck failed: active RECRUITER_OPERATIONS system group missing active crm:CRM_AGENT grant'
      using errcode = '55000';
  end if;

  -- 2. Verify ZERO PGRST203 overloads across ALL public.crm_* routines & exact 53 public crm_* RPCs
  select pg_catalog.string_agg(ov.proname, ', ' order by ov.proname)
    into v_overload_names
    from (
      select p.proname
        from pg_catalog.pg_proc p
        join pg_catalog.pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public'
         and p.proname like 'crm\_%' escape '\'
       group by p.proname
      having pg_catalog.count(*) > 1
    ) ov;

  if v_overload_names is not null then
    raise exception 'CRM V1 Hotfix 3 postcheck failed: PGRST203 overloads detected on %', v_overload_names using errcode = '55000';
  end if;

  select pg_catalog.count(*)::integer
    into v_actual_public_crm_rpc_count
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname like 'crm\_%' escape '\'
     and p.proname not like 'crm\_\_internal\_%' escape '\';

  if v_actual_public_crm_rpc_count <> 53 then
    raise exception 'CRM V1 Hotfix 3 postcheck failed: expected 53 public crm_* RPCs, found %',
      v_actual_public_crm_rpc_count
      using errcode = '55000';
  end if;

  -- 3. Verify offboarding RPCs: owner aligned, SECURITY DEFINER, search_path, and MANAGE-only gate on v3 & enqueue
  foreach v_sig in array v_offboarding_rpcs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'CRM V1 Hotfix 3 postcheck failed: missing RPC %', v_sig using errcode = '55000';
    end if;

    select p.proowner, p.prosecdef, p.proconfig, p.proacl, p.prosrc
      into v_rec
      from pg_catalog.pg_proc p
     where p.oid = v_oid;

    if v_can_set_owner and v_rec.proowner is distinct from v_target_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_target_owner);
      select p.proowner, p.prosecdef, p.proconfig, p.proacl, p.prosrc
        into v_rec
        from pg_catalog.pg_proc p
       where p.oid = v_oid;
    end if;

    if v_can_set_owner and v_rec.proowner is distinct from v_target_owner_oid then
      raise exception 'CRM V1 Hotfix 3 postcheck failed: owner mismatch on %', v_sig using errcode = '55000';
    end if;

    if not coalesce(v_rec.prosecdef, false)
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[]))) then
      raise exception 'CRM V1 Hotfix 3 postcheck failed: SECURITY DEFINER / search_path invalid on %', v_sig using errcode = '55000';
    end if;

    if v_sig = any(v_manage_only_rpcs) then
      if v_rec.prosrc not like '%crm__internal_assert_access(p_auth_subject, p_app_user_id, ''MANAGE'')%'
         or v_rec.prosrc like '%crm__internal_assert_access(p_auth_subject, p_app_user_id, ''OPERATE'')%' then
        raise exception 'CRM V1 Hotfix 3 postcheck failed: MANAGE-only assert missing on %', v_sig using errcode = '55000';
      end if;
    end if;
  end loop;

  -- 4. Verify ALL 53 public crm_* RPCs have service_role EXECUTE ONLY
  for v_rec in
    select p.oid, p.oid::pg_catalog.regprocedure::text as sig, p.proowner, p.proacl
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname like 'crm\_%' escape '\'
       and p.proname not like 'crm\_\_internal\_%' escape '\'
     order by p.oid::pg_catalog.regprocedure::text asc
  loop
    if not pg_catalog.has_function_privilege('service_role', v_rec.oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_rec.oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_rec.oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_rec.oid, 'EXECUTE')
       or exists (
         select 1
           from pg_catalog.aclexplode(coalesce(v_rec.proacl, pg_catalog.acldefault('f', v_rec.proowner))) a
          where a.grantee = 0 and a.privilege_type = 'EXECUTE'
       ) then
      raise exception 'CRM V1 Hotfix 3 postcheck failed: public RPC ACL invalid on %', v_rec.sig using errcode = '55000';
    end if;
  end loop;

  -- 5. Verify ALL crm__internal_* functions: owner aligned, safe search_path, ZERO execute grants
  for v_rec in
    select p.oid, p.oid::pg_catalog.regprocedure::text as sig, p.proowner, p.prosecdef, p.proconfig, p.proacl
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname like 'crm\_\_internal\_%' escape '\'
     order by p.oid::pg_catalog.regprocedure::text asc
  loop
    if v_can_set_owner and v_rec.proowner is distinct from v_target_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_rec.sig, v_target_owner);
      select p.proowner, p.proacl
        into v_rec.proowner, v_rec.proacl
        from pg_catalog.pg_proc p
       where p.oid = v_rec.oid;
    end if;

    if v_can_set_owner and v_rec.proowner is distinct from v_target_owner_oid then
      raise exception 'CRM V1 Hotfix 3 postcheck failed: owner mismatch on internal %', v_rec.sig using errcode = '55000';
    end if;

    if v_rec.prosecdef
       and not (
         'search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[]))
         or 'search_path=pg_catalog' = any(coalesce(v_rec.proconfig, array[]::text[]))
       ) then
      raise exception 'CRM V1 Hotfix 3 postcheck failed: unsafe search_path on internal %', v_rec.sig using errcode = '55000';
    end if;

    if pg_catalog.has_function_privilege('service_role', v_rec.oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_rec.oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_rec.oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_rec.oid, 'EXECUTE')
       or exists (
         select 1
           from pg_catalog.aclexplode(coalesce(v_rec.proacl, pg_catalog.acldefault('f', v_rec.proowner))) a
          where a.grantee = 0 and a.privilege_type = 'EXECUTE'
       ) then
      raise exception 'CRM V1 Hotfix 3 postcheck failed: internal function % has non-zero EXECUTE grant', v_rec.sig using errcode = '55000';
    end if;
  end loop;
end
$postcheck$;

commit;

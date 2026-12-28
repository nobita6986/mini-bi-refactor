-- =============================================================================
-- Migration #400: Manager Bulk / Full-Assignee Recall to Kho chung (RECALL_TO_POOL)
--
-- Changes:
--   1. public.crm_assign_or_claim_cycles_v3(...) (in-place same 16-param signature):
--      - Adds manager-only action 'RECALL_TO_POOL' supporting:
--        * Selected cycles (p_care_cycle_ids: 1..200, p_target_app_user_id: null)
--        * All open ASSIGNED cycles of 1 staff member (p_care_cycle_ids empty,
--          p_target_app_user_id = staff app_user_id; supports active or disabled staff)
--      - Set-based O(N) UPDATE + RELEASE_TO_POOL audit log that ALWAYS holds
--        recalled leads in QUEUED (Kho chung / Kho Vendor) without triggering
--        POST_RELEASE_WEIGHTED_DISPATCH.
--      - Preserves existing RELEASE_TO_QUEUE (agent inbox self-release) unchanged.
-- (append-only forward migration; strict LF; zero PGRST203 overloads; zero new RPCs)
-- =============================================================================

begin;

create or replace function public.crm_assign_or_claim_cycles_v3(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_action text,
  p_care_cycle_ids uuid[] default null,
  p_target_app_user_id uuid default null,
  p_claim_count integer default null,
  p_reason text default null,
  p_idempotency_key text default null,
  p_pool_bucket text default 'ALL',
  p_source_channel text default null,
  p_offboarding_origin_kind text default null,
  p_project_id text default null,
  p_industrial_park_id uuid default null,
  p_min_off_days integer default null,
  p_only_with_phone boolean default true,
  p_search text default null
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
  v_op text := 'ASSIGN_OR_CLAIM_CYCLES';
  v_action text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_action, '')));
  v_pool_bucket text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_pool_bucket, 'ALL')));
  v_source_channel text := nullif(pg_catalog.upper(pg_catalog.btrim(p_source_channel)), '');
  v_offboarding_origin_kind text := nullif(pg_catalog.upper(pg_catalog.btrim(p_offboarding_origin_kind)), '');
  v_project_id text := nullif(pg_catalog.btrim(p_project_id), '');
  v_only_with_phone boolean := coalesce(p_only_with_phone, true);
  v_search_folded text := nullif(public.crm__internal_fold_vietnamese(p_search), '');
  v_search_digits text := nullif(pg_catalog.regexp_replace(coalesce(p_search, ''), '[^0-9]+', '', 'g'), '');
  v_reason text := nullif(pg_catalog.btrim(p_reason), '');
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_auth_date date := public.direct_entry_authorization_date();
  v_claim_count integer := coalesce(p_claim_count, 1);
  v_dispatch_limit integer := coalesce(p_claim_count, 20);
  v_req_ids uuid[] := coalesce(
    array(select distinct x from unnest(coalesce(p_care_cycle_ids, array[]::uuid[])) as x where x is not null order by 1 asc),
    array[]::uuid[]
  );
  v_req_count integer := coalesce(pg_catalog.array_length(v_req_ids, 1), 0);
  v_target_user_id uuid;
  v_target_person_id uuid;
  v_policy public.crm_policy_settings%rowtype;
  v_cycle public.crm_care_cycles%rowtype;
  v_old_owner_id uuid;
  v_picked_user_id uuid;
  v_proj_id text;
  v_reclaim_due_at timestamptz;
  v_affected uuid[] := array[]::uuid[];
  v_skipped uuid[] := array[]::uuid[];
  v_skipped_no_pm_count integer := 0;
  v_assignments jsonb := '[]'::jsonb;
  v_dispatched_count integer := 0;
  v_locked_count integer := 0;
  v_batch_map jsonb := '{}'::jsonb;
  v_plan_cycle_ids uuid[] := array[]::uuid[];
  v_plan_user_ids uuid[] := array[]::uuid[];
  v_plan_project_ids text[] := array[]::text[];
  v_plan_origin_kinds text[] := array[]::text[];
  v_unassigned_ids uuid[] := array[]::uuid[];
  v_idx integer;
  v_plan_cycle_id uuid;
  v_plan_user_id uuid;
  v_plan_project_id text;
  v_plan_origin_kind text;
  v_plan_origin text;
  v_reclaim_reason text;
  v_is_priority_expired boolean;
  v_hash text;
  v_replayed jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  if v_action not in (
    'CLAIM',
    'ASSIGN',
    'REASSIGN',
    'RECLAIM_EXPIRED',
    'RELEASE_TO_QUEUE',
    'RECALL_TO_POOL',
    'AUTO_DISPATCH_WEIGHTED',
    'ASSIGN_TO_LAST_PROJECT_PM'
  ) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_pool_bucket not in ('ALL', 'GENERAL', 'VENDOR_OFFBOARDING') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_source_channel is not null and v_source_channel not in ('MANUAL', 'WEB_PORTAL', 'ZALO_OA', 'FACEBOOK', 'OFFBOARDING', 'OTHER') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_offboarding_origin_kind is not null and v_offboarding_origin_kind not in ('HRP_DIRECT', 'HRP_CTV', 'VENDOR') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_min_off_days is not null and p_min_off_days not between 0 and 3650 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_reason is not null and pg_catalog.char_length(v_reason) > 500 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if v_action = 'CLAIM' then
    if not v_can_manage then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
    if v_req_count = 0 and v_claim_count not between 1 and 20 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
    if v_req_count > 50 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
    v_target_user_id := p_app_user_id;
  elsif v_action = 'ASSIGN' then
    if not v_can_manage then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
    if p_target_app_user_id is null or v_req_count > 100 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
    if v_req_count = 0 and (p_claim_count is null or p_claim_count not between 1 and 100) then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
    if not exists (
      select 1 from public.direct_entry_app_users u
       where u.app_user_id = p_target_app_user_id and u.enabled = true
    ) or public.direct_entry_authz__internal_is_external_account(p_target_app_user_id) then
      raise exception 'CRM_TARGET_USER_INVALID' using errcode = 'PT400';
    end if;
    v_target_user_id := p_target_app_user_id;
  elsif v_action = 'REASSIGN' then
    if not v_can_manage then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
    if p_target_app_user_id is null or v_req_count not between 1 and 100 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
    if not exists (
      select 1 from public.direct_entry_app_users u
       where u.app_user_id = p_target_app_user_id and u.enabled = true
    ) or public.direct_entry_authz__internal_is_external_account(p_target_app_user_id) then
      raise exception 'CRM_TARGET_USER_INVALID' using errcode = 'PT400';
    end if;
    v_target_user_id := p_target_app_user_id;
  elsif v_action = 'RELEASE_TO_QUEUE' then
    if v_reason is null or pg_catalog.char_length(v_reason) < 3 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
    if v_req_count not between 1 and 50 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
  elsif v_action = 'RECALL_TO_POOL' then
    if not v_can_manage then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
    if v_reason is null or pg_catalog.char_length(v_reason) < 3 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
    if v_req_count > 200 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
    if v_req_count = 0 then
      if p_target_app_user_id is null then
        raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
      end if;
      if not exists (
        select 1 from public.direct_entry_app_users u
         where u.app_user_id = p_target_app_user_id
      ) then
        raise exception 'CRM_TARGET_USER_INVALID' using errcode = 'PT400';
      end if;
      v_target_user_id := p_target_app_user_id;
    elsif p_target_app_user_id is not null then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
  elsif v_action in ('AUTO_DISPATCH_WEIGHTED', 'ASSIGN_TO_LAST_PROJECT_PM') then
    if not v_can_manage then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
    if v_req_count > 200 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
    if v_req_count = 0 and v_dispatch_limit not between 1 and 200 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
  else
    if not v_can_manage then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'action', v_action,
      'pool_bucket', v_pool_bucket,
      'care_cycle_ids', pg_catalog.to_jsonb(v_req_ids),
      'target_app_user_id', v_target_user_id,
      'claim_count', case
        when v_action in ('AUTO_DISPATCH_WEIGHTED', 'ASSIGN_TO_LAST_PROJECT_PM') then v_dispatch_limit
        when v_action = 'ASSIGN' and v_req_count = 0 then p_claim_count
        else v_claim_count
      end,
      'reason', v_reason,
      'source_channel', v_source_channel,
      'offboarding_origin_kind', v_offboarding_origin_kind,
      'project_id', v_project_id,
      'industrial_park_id', p_industrial_park_id,
      'min_off_days', p_min_off_days,
      'only_with_phone', v_only_with_phone,
      'search', v_search_folded
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  if v_target_user_id is not null and v_action <> 'RECALL_TO_POOL' then
    v_target_person_id := public.crm__internal_resolve_active_person_id(v_target_user_id);
  end if;

  if v_action = 'CLAIM' then
    if v_req_count > 0 then
      for v_cycle in
        select c.*
          from public.crm_care_cycles c
         where c.care_cycle_id = any(v_req_ids)
           and c.queue_state = 'QUEUED'
           and not c.archived_to_stop_care
           and (
             v_pool_bucket = 'ALL'
             or (v_pool_bucket = 'VENDOR_OFFBOARDING' and c.offboarding_origin_kind = 'VENDOR')
             or (v_pool_bucket = 'GENERAL' and c.offboarding_origin_kind is distinct from 'VENDOR')
           )
         order by c.care_cycle_id asc
         for update skip locked
      loop
        update public.crm_care_cycles c
           set queue_state = 'ASSIGNED',
               assigned_app_user_id = v_target_user_id,
               assigned_person_id = v_target_person_id,
               assigned_at = v_now,
               assignment_origin = 'SELF_CLAIM',
               priority_reclaim_due_at = null,
               version = c.version + 1
         where c.care_cycle_id = v_cycle.care_cycle_id;

        insert into public.crm_assignment_events (
          care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
          actor_app_user_id, reason, created_at
        ) values (
          v_cycle.care_cycle_id, 'SELF_CLAIM', null, v_target_user_id,
          p_app_user_id, v_reason, v_now
        );

        v_affected := array_append(v_affected, v_cycle.care_cycle_id);
      end loop;

      v_skipped := coalesce(
        array(select x from unnest(v_req_ids) as x where not (x = any(v_affected)) order by 1 asc),
        array[]::uuid[]
      );
    else
      for v_cycle in
        select c.*
          from public.crm_care_cycles c
         where c.queue_state = 'QUEUED'
           and not c.archived_to_stop_care
           and (
             v_pool_bucket = 'ALL'
             or (v_pool_bucket = 'VENDOR_OFFBOARDING' and c.offboarding_origin_kind = 'VENDOR')
             or (v_pool_bucket = 'GENERAL' and c.offboarding_origin_kind is distinct from 'VENDOR')
           )
         order by c.reapplied_after_dnc desc,
                  c.latest_source_at asc nulls last,
                  c.created_at asc,
                  c.care_cycle_id asc
         limit v_claim_count
         for update skip locked
      loop
        update public.crm_care_cycles c
           set queue_state = 'ASSIGNED',
               assigned_app_user_id = v_target_user_id,
               assigned_person_id = v_target_person_id,
               assigned_at = v_now,
               assignment_origin = 'SELF_CLAIM',
               priority_reclaim_due_at = null,
               version = c.version + 1
         where c.care_cycle_id = v_cycle.care_cycle_id;

        insert into public.crm_assignment_events (
          care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
          actor_app_user_id, reason, created_at
        ) values (
          v_cycle.care_cycle_id, 'SELF_CLAIM', null, v_target_user_id,
          p_app_user_id, v_reason, v_now
        );

        v_affected := array_append(v_affected, v_cycle.care_cycle_id);
      end loop;
    end if;

  elsif v_action = 'ASSIGN' then
    if v_req_count > 0 then
      for v_cycle in
        select c.*
          from public.crm_care_cycles c
         where c.care_cycle_id = any(v_req_ids)
           and c.queue_state = 'QUEUED'
           and not c.archived_to_stop_care
           and (
             v_pool_bucket = 'ALL'
             or (v_pool_bucket = 'VENDOR_OFFBOARDING' and c.offboarding_origin_kind = 'VENDOR')
             or (v_pool_bucket = 'GENERAL' and c.offboarding_origin_kind is distinct from 'VENDOR')
           )
         order by c.care_cycle_id asc
         for update
      loop
        update public.crm_care_cycles c
           set queue_state = 'ASSIGNED',
               assigned_app_user_id = v_target_user_id,
               assigned_person_id = v_target_person_id,
               assigned_at = v_now,
               assignment_origin = 'MANUAL_ASSIGN',
               priority_reclaim_due_at = null,
               version = c.version + 1
         where c.care_cycle_id = v_cycle.care_cycle_id;

        insert into public.crm_assignment_events (
          care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
          actor_app_user_id, reason, metadata, created_at
        ) values (
          v_cycle.care_cycle_id, 'MANUAL_ASSIGN', null, v_target_user_id,
          p_app_user_id, v_reason,
          pg_catalog.jsonb_build_object('pool_bucket', v_pool_bucket),
          v_now
        );

        v_affected := array_append(v_affected, v_cycle.care_cycle_id);
        v_dispatched_count := v_dispatched_count + 1;
        v_assignments := v_assignments || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'care_cycle_id', v_cycle.care_cycle_id,
            'assigned_app_user_id', v_target_user_id
          )
        );
      end loop;

      v_skipped := coalesce(
        array(select x from unnest(v_req_ids) as x where not (x = any(v_affected)) order by 1 asc),
        array[]::uuid[]
      );
    else
      -- Filter-aware proactive manual batch assignment (e.g. Kho Vendor -> specific staff)
      for v_cycle in
        select c.*
          from public.crm_care_cycles c
          join public.crm_contacts ct
            on ct.contact_id = c.contact_id
          left join public.worker_profiles wp
            on wp.worker_id = ct.worker_id
         where c.queue_state = 'QUEUED'
           and not c.archived_to_stop_care
           and (
             v_pool_bucket = 'ALL'
             or (v_pool_bucket = 'VENDOR_OFFBOARDING' and c.offboarding_origin_kind = 'VENDOR')
             or (v_pool_bucket = 'GENERAL' and c.offboarding_origin_kind is distinct from 'VENDOR')
           )
           and (v_source_channel is null or c.latest_source_channel = v_source_channel)
           and (v_offboarding_origin_kind is null or c.offboarding_origin_kind = v_offboarding_origin_kind)
           and (
             v_project_id is null
             or c.target_project_id = v_project_id
             or c.offboarding_last_project_id = v_project_id
           )
           and (
             p_industrial_park_id is null
             or c.target_industrial_park_id = p_industrial_park_id
             or ct.desired_industrial_park_id = p_industrial_park_id
             or (
               c.target_project_id is not null
               and exists (
                 select 1
                   from public.recruitment_project_briefs b
                  where b.project_id = c.target_project_id
                    and b.industrial_park_id = p_industrial_park_id
               )
             )
             or (
               c.offboarding_last_project_id is not null
               and exists (
                 select 1
                   from public.recruitment_project_briefs b
                  where b.project_id = c.offboarding_last_project_id
                    and b.industrial_park_id = p_industrial_park_id
               )
             )
           )
           and (
             p_min_off_days is null
             or (
               c.offboarding_last_off_date is not null
               and c.offboarding_last_off_date <= v_auth_date - p_min_off_days
             )
           )
           and (
             not v_only_with_phone
             or exists (
               select 1
                 from public.crm_contact_phones cp
                where cp.contact_id = c.contact_id
                  and cp.active = true
             )
           )
           and (
             v_search_folded is null
             or ct.full_name_folded like '%' || v_search_folded || '%'
             or (
               wp.worker_code is not null
               and pg_catalog.lower(wp.worker_code) like '%' || v_search_folded || '%'
             )
             or (
               c.offboarding_leave_reason is not null
               and public.crm__internal_fold_vietnamese(c.offboarding_leave_reason) like '%' || v_search_folded || '%'
             )
             or (
               c.offboarding_partner_name is not null
               and public.crm__internal_fold_vietnamese(c.offboarding_partner_name) like '%' || v_search_folded || '%'
             )
             or exists (
               select 1
                 from public.crm_lead_sources ls
                where ls.care_cycle_id = c.care_cycle_id
                  and ls.source_channel = 'OFFBOARDING'
                  and public.crm__internal_fold_vietnamese(
                    coalesce(ls.raw_context->>'vendor_name', ls.raw_context->>'collaborator_name', '')
                  ) like '%' || v_search_folded || '%'
             )
             or (
               v_search_digits is not null
               and pg_catalog.char_length(v_search_digits) >= 3
               and exists (
                 select 1
                   from public.crm_contact_phones cp
                  where cp.contact_id = ct.contact_id
                    and cp.active = true
                    and cp.phone_normalized like '%' || v_search_digits || '%'
               )
             )
           )
         order by c.reapplied_after_dnc desc,
                  c.latest_source_at asc nulls last,
                  c.created_at asc,
                  c.care_cycle_id asc
         limit p_claim_count
         for update of c skip locked
      loop
        update public.crm_care_cycles c
           set queue_state = 'ASSIGNED',
               assigned_app_user_id = v_target_user_id,
               assigned_person_id = v_target_person_id,
               assigned_at = v_now,
               assignment_origin = 'MANUAL_ASSIGN',
               priority_reclaim_due_at = null,
               version = c.version + 1
         where c.care_cycle_id = v_cycle.care_cycle_id;

        insert into public.crm_assignment_events (
          care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
          actor_app_user_id, reason, metadata, created_at
        ) values (
          v_cycle.care_cycle_id, 'MANUAL_ASSIGN', null, v_target_user_id,
          p_app_user_id, coalesce(v_reason, 'MANUAL_BATCH_ASSIGN'),
          pg_catalog.jsonb_build_object(
            'pool_bucket', v_pool_bucket,
            'batch_filter_assign', true
          ),
          v_now
        );

        v_affected := array_append(v_affected, v_cycle.care_cycle_id);
        v_dispatched_count := v_dispatched_count + 1;
        v_assignments := v_assignments || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'care_cycle_id', v_cycle.care_cycle_id,
            'assigned_app_user_id', v_target_user_id
          )
        );
      end loop;
    end if;

  elsif v_action = 'REASSIGN' then
    for v_cycle in
      select c.*
        from public.crm_care_cycles c
       where c.care_cycle_id = any(v_req_ids)
         and c.queue_state in ('QUEUED', 'ASSIGNED')
         and not c.archived_to_stop_care
       order by c.care_cycle_id asc
       for update
    loop
      v_old_owner_id := v_cycle.assigned_app_user_id;

      update public.crm_care_cycles c
         set queue_state = 'ASSIGNED',
             previous_assigned_app_user_id = case
               when v_old_owner_id is not null and v_old_owner_id is distinct from v_target_user_id
                 then v_old_owner_id
               else c.previous_assigned_app_user_id
             end,
             assigned_app_user_id = v_target_user_id,
             assigned_person_id = v_target_person_id,
             assigned_at = v_now,
             assignment_origin = 'MANUAL_ASSIGN',
             priority_reclaim_due_at = null,
             stop_care_proposed_at = case
               when v_old_owner_id is distinct from v_target_user_id then null
               else c.stop_care_proposed_at
             end,
             stop_care_proposed_by_app_user_id = case
               when v_old_owner_id is distinct from v_target_user_id then null
               else c.stop_care_proposed_by_app_user_id
             end,
             stop_care_proposed_reason_code = case
               when v_old_owner_id is distinct from v_target_user_id then null
               else c.stop_care_proposed_reason_code
             end,
             stop_care_proposed_note = case
               when v_old_owner_id is distinct from v_target_user_id then null
               else c.stop_care_proposed_note
             end,
             version = c.version + 1
       where c.care_cycle_id = v_cycle.care_cycle_id;

      insert into public.crm_assignment_events (
        care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
        actor_app_user_id, reason, created_at
      ) values (
        v_cycle.care_cycle_id, 'MANUAL_REASSIGN', v_old_owner_id, v_target_user_id,
        p_app_user_id, v_reason, v_now
      );

      v_affected := array_append(v_affected, v_cycle.care_cycle_id);
    end loop;

    v_skipped := coalesce(
      array(select x from unnest(v_req_ids) as x where not (x = any(v_affected)) order by 1 asc),
      array[]::uuid[]
    );

  elsif v_action = 'RELEASE_TO_QUEUE' then
    select p.* into v_policy from public.crm_policy_settings p where p.policy_key = 'DEFAULT';

    select pg_catalog.count(*)::integer
      into v_locked_count
      from (
        select c.care_cycle_id
          from public.crm_care_cycles c
         where c.care_cycle_id = any(v_req_ids)
         order by c.care_cycle_id asc
         for update
      ) l;

    if v_locked_count <> v_req_count then
      raise exception 'CARE_CYCLE_NOT_FOUND' using errcode = 'P0002';
    end if;

    for v_cycle in
      select c.*
        from public.crm_care_cycles c
       where c.care_cycle_id = any(v_req_ids)
       order by c.care_cycle_id asc
    loop
      if not v_can_manage and v_cycle.assigned_app_user_id is distinct from p_app_user_id then
        raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
      end if;

      if v_cycle.queue_state <> 'ASSIGNED' or v_cycle.archived_to_stop_care then
        v_skipped := array_append(v_skipped, v_cycle.care_cycle_id);
        continue;
      end if;

      v_old_owner_id := v_cycle.assigned_app_user_id;

      update public.crm_care_cycles c
         set queue_state = 'QUEUED',
             previous_assigned_app_user_id = v_old_owner_id,
             assigned_app_user_id = null,
             assigned_person_id = null,
             assigned_at = null,
             assignment_origin = null,
             priority_reclaim_due_at = null,
             stop_care_proposed_at = null,
             stop_care_proposed_by_app_user_id = null,
             stop_care_proposed_reason_code = null,
             stop_care_proposed_note = null,
             last_reclaim_reason = v_reason,
             reclaimed_to_pool_count = c.reclaimed_to_pool_count + 1,
             version = c.version + 1
       where c.care_cycle_id = v_cycle.care_cycle_id;

      insert into public.crm_assignment_events (
        care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
        actor_app_user_id, reason, metadata, created_at
      ) values (
        v_cycle.care_cycle_id,
        'RELEASE_TO_POOL',
        v_old_owner_id,
        null,
        p_app_user_id,
        v_reason,
        pg_catalog.jsonb_build_object('previous_assignment_origin', v_cycle.assignment_origin),
        v_now
      );

      v_affected := array_append(v_affected, v_cycle.care_cycle_id);

      -- Released VENDOR cycles return to Kho Vendor and NEVER auto-dispatch to Telesale
      if v_cycle.offboarding_origin_kind is distinct from 'VENDOR'
         and v_policy.auto_weighted_dispatch_enabled
         and exists (
           select 1
             from public.crm_contact_phones cp
            where cp.contact_id = v_cycle.contact_id
              and cp.active = true
         ) then
        v_picked_user_id := public.crm__internal_pick_weighted_agent(v_old_owner_id, null, '{}'::jsonb);
        if v_picked_user_id is not null and v_picked_user_id is distinct from v_old_owner_id then
          update public.crm_care_cycles c
             set queue_state = 'ASSIGNED',
                 assigned_app_user_id = v_picked_user_id,
                 assigned_person_id = public.crm__internal_resolve_active_person_id(v_picked_user_id),
                 assigned_at = v_now,
                 assignment_origin = 'WEIGHTED_AUTO_DISPATCH',
                 priority_reclaim_due_at = null,
                 version = c.version + 1
           where c.care_cycle_id = v_cycle.care_cycle_id;

          insert into public.crm_assignment_events (
            care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
            actor_app_user_id, reason, metadata, created_at
          ) values (
            v_cycle.care_cycle_id,
            'WEIGHTED_AUTO_ASSIGN',
            null,
            v_picked_user_id,
            p_app_user_id,
            'POST_RELEASE_WEIGHTED_DISPATCH',
            pg_catalog.jsonb_build_object('excluded_previous_app_user_id', v_old_owner_id),
            v_now
          );

          v_dispatched_count := v_dispatched_count + 1;
          v_assignments := v_assignments || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object(
              'care_cycle_id', v_cycle.care_cycle_id,
              'from_app_user_id', v_old_owner_id,
              'assigned_app_user_id', v_picked_user_id
            )
          );
        end if;
      end if;
    end loop;

  elsif v_action = 'RECALL_TO_POOL' then
    -- Manager explicit recall to Kho chung (or Kho Vendor for VENDOR offboarding).
    -- Set-based O(N) SQL that ALWAYS keeps recalled cycles QUEUED in pool
    -- (never triggers POST_RELEASE_WEIGHTED_DISPATCH).
    if v_req_count > 0 then
      select pg_catalog.count(*)::integer
        into v_locked_count
        from (
          select c.care_cycle_id
            from public.crm_care_cycles c
           where c.care_cycle_id = any(v_req_ids)
           order by c.care_cycle_id asc
           for update
        ) l;

      if v_locked_count <> v_req_count then
        raise exception 'CARE_CYCLE_NOT_FOUND' using errcode = 'P0002';
      end if;

      with eligible as (
        select c.care_cycle_id, c.assigned_app_user_id, c.assignment_origin
          from public.crm_care_cycles c
         where c.care_cycle_id = any(v_req_ids)
           and c.queue_state = 'ASSIGNED'
           and not c.archived_to_stop_care
         order by c.care_cycle_id asc
      ),
      updated as (
        update public.crm_care_cycles c
           set queue_state = 'QUEUED',
               previous_assigned_app_user_id = e.assigned_app_user_id,
               assigned_app_user_id = null,
               assigned_person_id = null,
               assigned_at = null,
               assignment_origin = null,
               priority_reclaim_due_at = null,
               stop_care_proposed_at = null,
               stop_care_proposed_by_app_user_id = null,
               stop_care_proposed_reason_code = null,
               stop_care_proposed_note = null,
               last_reclaim_reason = v_reason,
               reclaimed_to_pool_count = c.reclaimed_to_pool_count + 1,
               version = c.version + 1
          from eligible e
         where c.care_cycle_id = e.care_cycle_id
        returning c.care_cycle_id, e.assigned_app_user_id as old_owner_id, e.assignment_origin as old_origin
      ),
      logged as (
        insert into public.crm_assignment_events (
          care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
          actor_app_user_id, reason, metadata, created_at
        )
        select
          u.care_cycle_id,
          'RELEASE_TO_POOL',
          u.old_owner_id,
          null,
          p_app_user_id,
          v_reason,
          pg_catalog.jsonb_build_object(
            'previous_assignment_origin', u.old_origin,
            'skip_auto_weighted_dispatch', true,
            'recall_mode', 'SELECTED'
          ),
          v_now
        from updated u
        returning care_cycle_id
      )
      select coalesce(pg_catalog.array_agg(care_cycle_id order by care_cycle_id asc), array[]::uuid[])
        into v_affected
        from logged;

      v_skipped := coalesce(
        array(select x from unnest(v_req_ids) as x where not (x = any(v_affected)) order by 1 asc),
        array[]::uuid[]
      );
    else
      with locked as (
        select c.care_cycle_id, c.assigned_app_user_id, c.assignment_origin
          from public.crm_care_cycles c
         where c.assigned_app_user_id = v_target_user_id
           and c.queue_state = 'ASSIGNED'
           and not c.archived_to_stop_care
         order by c.care_cycle_id asc
         for update
      ),
      updated as (
        update public.crm_care_cycles c
           set queue_state = 'QUEUED',
               previous_assigned_app_user_id = l.assigned_app_user_id,
               assigned_app_user_id = null,
               assigned_person_id = null,
               assigned_at = null,
               assignment_origin = null,
               priority_reclaim_due_at = null,
               stop_care_proposed_at = null,
               stop_care_proposed_by_app_user_id = null,
               stop_care_proposed_reason_code = null,
               stop_care_proposed_note = null,
               last_reclaim_reason = v_reason,
               reclaimed_to_pool_count = c.reclaimed_to_pool_count + 1,
               version = c.version + 1
          from locked l
         where c.care_cycle_id = l.care_cycle_id
        returning c.care_cycle_id, l.assigned_app_user_id as old_owner_id, l.assignment_origin as old_origin
      ),
      logged as (
        insert into public.crm_assignment_events (
          care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
          actor_app_user_id, reason, metadata, created_at
        )
        select
          u.care_cycle_id,
          'RELEASE_TO_POOL',
          u.old_owner_id,
          null,
          p_app_user_id,
          v_reason,
          pg_catalog.jsonb_build_object(
            'previous_assignment_origin', u.old_origin,
            'skip_auto_weighted_dispatch', true,
            'recall_mode', 'BY_ASSIGNEE'
          ),
          v_now
        from updated u
        returning care_cycle_id
      )
      select coalesce(pg_catalog.array_agg(care_cycle_id order by care_cycle_id asc), array[]::uuid[])
        into v_affected
        from logged;
    end if;

  elsif v_action = 'AUTO_DISPATCH_WEIGHTED' then
    -- Dedicated Kho Vendor isolation: weighted auto-dispatch NEVER picks VENDOR offboarding cycles
    if v_req_count > 0 then
      for v_cycle in
        select c.*
          from public.crm_care_cycles c
         where c.care_cycle_id = any(v_req_ids)
           and c.queue_state = 'QUEUED'
           and not c.archived_to_stop_care
           and c.offboarding_origin_kind is distinct from 'VENDOR'
           and (
             v_pool_bucket = 'ALL'
             or (v_pool_bucket = 'GENERAL' and c.offboarding_origin_kind is distinct from 'VENDOR')
           )
         order by c.care_cycle_id asc
         for update skip locked
      loop
        v_picked_user_id := public.crm__internal_pick_weighted_agent(
          v_cycle.previous_assigned_app_user_id, null, v_batch_map
        );
        if v_picked_user_id is null then
          v_unassigned_ids := array_append(v_unassigned_ids, v_cycle.care_cycle_id);
        else
          v_batch_map := v_batch_map || pg_catalog.jsonb_build_object(
            v_picked_user_id::text,
            coalesce((v_batch_map->>(v_picked_user_id::text))::integer, 0) + 1
          );
          v_plan_cycle_ids := array_append(v_plan_cycle_ids, v_cycle.care_cycle_id);
          v_plan_user_ids := array_append(v_plan_user_ids, v_picked_user_id);
        end if;
      end loop;
    else
      for v_cycle in
        select c.*
          from public.crm_care_cycles c
          join public.crm_contacts ct
            on ct.contact_id = c.contact_id
          left join public.worker_profiles wp
            on wp.worker_id = ct.worker_id
         where c.queue_state = 'QUEUED'
           and not c.archived_to_stop_care
           and c.offboarding_origin_kind is distinct from 'VENDOR'
           and (
             v_pool_bucket = 'ALL'
             or (v_pool_bucket = 'GENERAL' and c.offboarding_origin_kind is distinct from 'VENDOR')
           )
           and (v_source_channel is null or c.latest_source_channel = v_source_channel)
           and (v_offboarding_origin_kind is null or c.offboarding_origin_kind = v_offboarding_origin_kind)
           and (
             v_project_id is null
             or c.target_project_id = v_project_id
             or c.offboarding_last_project_id = v_project_id
           )
           and (
             p_industrial_park_id is null
             or c.target_industrial_park_id = p_industrial_park_id
             or ct.desired_industrial_park_id = p_industrial_park_id
             or (
               c.target_project_id is not null
               and exists (
                 select 1
                   from public.recruitment_project_briefs b
                  where b.project_id = c.target_project_id
                    and b.industrial_park_id = p_industrial_park_id
               )
             )
             or (
               c.offboarding_last_project_id is not null
               and exists (
                 select 1
                   from public.recruitment_project_briefs b
                  where b.project_id = c.offboarding_last_project_id
                    and b.industrial_park_id = p_industrial_park_id
               )
             )
           )
           and (
             p_min_off_days is null
             or (
               c.offboarding_last_off_date is not null
               and c.offboarding_last_off_date <= v_auth_date - p_min_off_days
             )
           )
           and (
             not v_only_with_phone
             or exists (
               select 1
                 from public.crm_contact_phones cp
                where cp.contact_id = c.contact_id
                  and cp.active = true
             )
           )
           and (
             v_search_folded is null
             or ct.full_name_folded like '%' || v_search_folded || '%'
             or (
               wp.worker_code is not null
               and pg_catalog.lower(wp.worker_code) like '%' || v_search_folded || '%'
             )
             or (
               c.offboarding_leave_reason is not null
               and public.crm__internal_fold_vietnamese(c.offboarding_leave_reason) like '%' || v_search_folded || '%'
             )
             or (
               c.offboarding_partner_name is not null
               and public.crm__internal_fold_vietnamese(c.offboarding_partner_name) like '%' || v_search_folded || '%'
             )
             or exists (
               select 1
                 from public.crm_lead_sources ls
                where ls.care_cycle_id = c.care_cycle_id
                  and ls.source_channel = 'OFFBOARDING'
                  and public.crm__internal_fold_vietnamese(
                    coalesce(ls.raw_context->>'vendor_name', ls.raw_context->>'collaborator_name', '')
                  ) like '%' || v_search_folded || '%'
             )
             or (
               v_search_digits is not null
               and pg_catalog.char_length(v_search_digits) >= 3
               and exists (
                 select 1
                   from public.crm_contact_phones cp
                  where cp.contact_id = ct.contact_id
                    and cp.active = true
                    and cp.phone_normalized like '%' || v_search_digits || '%'
               )
             )
           )
         order by c.reapplied_after_dnc desc,
                  c.latest_source_at asc nulls last,
                  c.created_at asc,
                  c.care_cycle_id asc
         limit v_dispatch_limit
         for update of c skip locked
      loop
        v_picked_user_id := public.crm__internal_pick_weighted_agent(
          v_cycle.previous_assigned_app_user_id, null, v_batch_map
        );
        if v_picked_user_id is null then
          v_unassigned_ids := array_append(v_unassigned_ids, v_cycle.care_cycle_id);
        else
          v_batch_map := v_batch_map || pg_catalog.jsonb_build_object(
            v_picked_user_id::text,
            coalesce((v_batch_map->>(v_picked_user_id::text))::integer, 0) + 1
          );
          v_plan_cycle_ids := array_append(v_plan_cycle_ids, v_cycle.care_cycle_id);
          v_plan_user_ids := array_append(v_plan_user_ids, v_picked_user_id);
        end if;
      end loop;
    end if;

    for v_idx in 1..coalesce(pg_catalog.array_length(v_plan_cycle_ids, 1), 0) loop
      v_plan_cycle_id := v_plan_cycle_ids[v_idx];
      v_plan_user_id := v_plan_user_ids[v_idx];

      update public.crm_care_cycles c
         set queue_state = 'ASSIGNED',
             assigned_app_user_id = v_plan_user_id,
             assigned_person_id = public.crm__internal_resolve_active_person_id(v_plan_user_id),
             assigned_at = v_now,
             assignment_origin = 'WEIGHTED_AUTO_DISPATCH',
             priority_reclaim_due_at = null,
             version = c.version + 1
       where c.care_cycle_id = v_plan_cycle_id;

      insert into public.crm_assignment_events (
        care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
        actor_app_user_id, reason, created_at
      ) values (
        v_plan_cycle_id,
        'WEIGHTED_AUTO_ASSIGN',
        null,
        v_plan_user_id,
        p_app_user_id,
        coalesce(v_reason, 'AUTO_DISPATCH_WEIGHTED'),
        v_now
      );

      v_affected := array_append(v_affected, v_plan_cycle_id);
      v_dispatched_count := v_dispatched_count + 1;
      v_assignments := v_assignments || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'care_cycle_id', v_plan_cycle_id,
          'assigned_app_user_id', v_plan_user_id
        )
      );
    end loop;

    if v_req_count > 0 then
      v_skipped := coalesce(
        array(select x from unnest(v_req_ids) as x where not (x = any(v_affected)) order by 1 asc),
        array[]::uuid[]
      );
    else
      v_skipped := v_unassigned_ids;
    end if;

  elsif v_action = 'ASSIGN_TO_LAST_PROJECT_PM' then
    select p.* into v_policy from public.crm_policy_settings p where p.policy_key = 'DEFAULT';
    v_reclaim_due_at := v_now + pg_catalog.make_interval(days => v_policy.vendor_offboarding_pm_priority_days);

    if v_req_count > 0 then
      for v_cycle in
        select c.*
          from public.crm_care_cycles c
         where c.care_cycle_id = any(v_req_ids)
           and c.queue_state = 'QUEUED'
           and not c.archived_to_stop_care
           and (
             v_pool_bucket = 'ALL'
             or (v_pool_bucket = 'VENDOR_OFFBOARDING' and c.offboarding_origin_kind = 'VENDOR')
             or (v_pool_bucket = 'GENERAL' and c.offboarding_origin_kind is distinct from 'VENDOR')
           )
           and (
             not v_only_with_phone
             or exists (
               select 1
                 from public.crm_contact_phones cp
                where cp.contact_id = c.contact_id
                  and cp.active = true
             )
           )
         order by c.care_cycle_id asc
         for update skip locked
      loop
        v_proj_id := coalesce(v_cycle.offboarding_last_project_id, v_cycle.target_project_id);
        v_picked_user_id := public.crm__internal_resolve_vendor_offboarding_priority_pm(
          v_proj_id, null, v_batch_map
        );
        if v_picked_user_id is null then
          v_unassigned_ids := array_append(v_unassigned_ids, v_cycle.care_cycle_id);
          v_skipped_no_pm_count := v_skipped_no_pm_count + 1;
        else
          v_batch_map := v_batch_map || pg_catalog.jsonb_build_object(
            v_picked_user_id::text,
            coalesce((v_batch_map->>(v_picked_user_id::text))::integer, 0) + 1
          );
          v_plan_cycle_ids := array_append(v_plan_cycle_ids, v_cycle.care_cycle_id);
          v_plan_user_ids := array_append(v_plan_user_ids, v_picked_user_id);
          v_plan_project_ids := array_append(v_plan_project_ids, v_proj_id);
          v_plan_origin_kinds := array_append(v_plan_origin_kinds, v_cycle.offboarding_origin_kind);
        end if;
      end loop;
    else
      for v_cycle in
        select c.*
          from public.crm_care_cycles c
          join public.crm_contacts ct
            on ct.contact_id = c.contact_id
          left join public.worker_profiles wp
            on wp.worker_id = ct.worker_id
         where c.queue_state = 'QUEUED'
           and not c.archived_to_stop_care
           and (
             v_pool_bucket = 'ALL'
             or (v_pool_bucket = 'VENDOR_OFFBOARDING' and c.offboarding_origin_kind = 'VENDOR')
             or (v_pool_bucket = 'GENERAL' and c.offboarding_origin_kind is distinct from 'VENDOR')
           )
           and (v_source_channel is null or c.latest_source_channel = v_source_channel)
           and (v_offboarding_origin_kind is null or c.offboarding_origin_kind = v_offboarding_origin_kind)
           and (
             v_project_id is null
             or c.target_project_id = v_project_id
             or c.offboarding_last_project_id = v_project_id
           )
           and (
             p_industrial_park_id is null
             or c.target_industrial_park_id = p_industrial_park_id
             or ct.desired_industrial_park_id = p_industrial_park_id
             or (
               c.target_project_id is not null
               and exists (
                 select 1
                   from public.recruitment_project_briefs b
                  where b.project_id = c.target_project_id
                    and b.industrial_park_id = p_industrial_park_id
               )
             )
             or (
               c.offboarding_last_project_id is not null
               and exists (
                 select 1
                   from public.recruitment_project_briefs b
                  where b.project_id = c.offboarding_last_project_id
                    and b.industrial_park_id = p_industrial_park_id
               )
             )
           )
           and (
             p_min_off_days is null
             or (
               c.offboarding_last_off_date is not null
               and c.offboarding_last_off_date <= v_auth_date - p_min_off_days
             )
           )
           and (
             not v_only_with_phone
             or exists (
               select 1
                 from public.crm_contact_phones cp
                where cp.contact_id = c.contact_id
                  and cp.active = true
             )
           )
           and (
             v_search_folded is null
             or ct.full_name_folded like '%' || v_search_folded || '%'
             or (
               wp.worker_code is not null
               and pg_catalog.lower(wp.worker_code) like '%' || v_search_folded || '%'
             )
             or (
               c.offboarding_leave_reason is not null
               and public.crm__internal_fold_vietnamese(c.offboarding_leave_reason) like '%' || v_search_folded || '%'
             )
             or (
               c.offboarding_partner_name is not null
               and public.crm__internal_fold_vietnamese(c.offboarding_partner_name) like '%' || v_search_folded || '%'
             )
             or exists (
               select 1
                 from public.crm_lead_sources ls
                where ls.care_cycle_id = c.care_cycle_id
                  and ls.source_channel = 'OFFBOARDING'
                  and public.crm__internal_fold_vietnamese(
                    coalesce(ls.raw_context->>'vendor_name', ls.raw_context->>'collaborator_name', '')
                  ) like '%' || v_search_folded || '%'
             )
             or (
               v_search_digits is not null
               and pg_catalog.char_length(v_search_digits) >= 3
               and exists (
                 select 1
                   from public.crm_contact_phones cp
                  where cp.contact_id = ct.contact_id
                    and cp.active = true
                    and cp.phone_normalized like '%' || v_search_digits || '%'
               )
             )
           )
         order by c.reapplied_after_dnc desc,
                  c.latest_source_at asc nulls last,
                  c.created_at asc,
                  c.care_cycle_id asc
         limit greatest(v_dispatch_limit * 10, 500)
         for update of c skip locked
      loop
        v_proj_id := coalesce(v_cycle.offboarding_last_project_id, v_cycle.target_project_id);
        v_picked_user_id := public.crm__internal_resolve_vendor_offboarding_priority_pm(
          v_proj_id, null, v_batch_map
        );
        if v_picked_user_id is null then
          v_unassigned_ids := array_append(v_unassigned_ids, v_cycle.care_cycle_id);
          v_skipped_no_pm_count := v_skipped_no_pm_count + 1;
        else
          v_batch_map := v_batch_map || pg_catalog.jsonb_build_object(
            v_picked_user_id::text,
            coalesce((v_batch_map->>(v_picked_user_id::text))::integer, 0) + 1
          );
          v_plan_cycle_ids := array_append(v_plan_cycle_ids, v_cycle.care_cycle_id);
          v_plan_user_ids := array_append(v_plan_user_ids, v_picked_user_id);
          v_plan_project_ids := array_append(v_plan_project_ids, v_proj_id);
          v_plan_origin_kinds := array_append(v_plan_origin_kinds, v_cycle.offboarding_origin_kind);
          exit when coalesce(pg_catalog.array_length(v_plan_cycle_ids, 1), 0) >= v_dispatch_limit;
        end if;
      end loop;
    end if;

    for v_idx in 1..coalesce(pg_catalog.array_length(v_plan_cycle_ids, 1), 0) loop
      v_plan_cycle_id := v_plan_cycle_ids[v_idx];
      v_plan_user_id := v_plan_user_ids[v_idx];
      v_plan_project_id := v_plan_project_ids[v_idx];
      v_plan_origin_kind := v_plan_origin_kinds[v_idx];
      v_plan_origin := case
        when v_plan_origin_kind = 'VENDOR' then 'PRIORITY_OFFBOARDING_VENDOR_PM'
        else 'PRIORITY_WEB_PROJECT_PM'
      end;

      update public.crm_care_cycles c
         set queue_state = 'ASSIGNED',
             assigned_app_user_id = v_plan_user_id,
             assigned_person_id = public.crm__internal_resolve_active_person_id(v_plan_user_id),
             assigned_at = v_now,
             assignment_origin = v_plan_origin,
             priority_reclaim_due_at = v_reclaim_due_at,
             version = c.version + 1
       where c.care_cycle_id = v_plan_cycle_id;

      insert into public.crm_assignment_events (
        care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
        actor_app_user_id, reason, metadata, created_at
      ) values (
        v_plan_cycle_id,
        'MANUAL_ASSIGN',
        null,
        v_plan_user_id,
        p_app_user_id,
        coalesce(v_reason, 'MANUAL_ASSIGN_LAST_PROJECT_PM'),
        pg_catalog.jsonb_build_object(
          'project_id', v_plan_project_id,
          'priority_days', v_policy.vendor_offboarding_pm_priority_days,
          'assignment_origin', v_plan_origin,
          'offboarding_origin_kind', v_plan_origin_kind
        ),
        v_now
      );

      v_affected := array_append(v_affected, v_plan_cycle_id);
      v_dispatched_count := v_dispatched_count + 1;
      v_assignments := v_assignments || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'care_cycle_id', v_plan_cycle_id,
          'project_id', v_plan_project_id,
          'assigned_app_user_id', v_plan_user_id,
          'assignment_origin', v_plan_origin,
          'priority_reclaim_due_at', public.crm__internal_iso_utc(v_reclaim_due_at)
        )
      );
    end loop;

    if v_req_count > 0 then
      v_skipped := coalesce(
        array(select x from unnest(v_req_ids) as x where not (x = any(v_affected)) order by 1 asc),
        array[]::uuid[]
      );
    else
      v_skipped := v_unassigned_ids;
    end if;

  else
    -- RECLAIM_EXPIRED: X1 & X2 flow to Telesale when enabled; VENDOR cycles ALWAYS return to Kho Vendor (QUEUED)
    select p.* into v_policy from public.crm_policy_settings p where p.policy_key = 'DEFAULT';

    for v_cycle in
      select c.*
        from public.crm_care_cycles c
       where c.queue_state = 'ASSIGNED'
         and not c.archived_to_stop_care
         and c.stage <> 'CONVERTED'
         and (v_req_count = 0 or c.care_cycle_id = any(v_req_ids))
         and not exists (
           select 1 from public.crm_conversions cv
            where cv.care_cycle_id = c.care_cycle_id
              and cv.status in ('CONFIRMED', 'WAITING_ENTRY')
         )
         and (
           (c.priority_reclaim_due_at is not null and c.priority_reclaim_due_at <= v_now)
           or (
             c.priority_reclaim_due_at is null
             and c.first_attempt_at is null
             and c.assigned_at + pg_catalog.make_interval(hours => v_policy.unworked_reclaim_hours) <= v_now
           )
           or (
             c.priority_reclaim_due_at is null
             and public.crm__internal_cycle_protection_expires_at(c.care_cycle_id) <= v_now
           )
         )
       order by c.care_cycle_id asc
       for update skip locked
    loop
      v_old_owner_id := v_cycle.assigned_app_user_id;
      v_is_priority_expired := (
        v_cycle.priority_reclaim_due_at is not null
        and v_cycle.priority_reclaim_due_at <= v_now
      );
      v_reclaim_reason := pg_catalog.left(
        coalesce(
          v_reason,
          case
            when v_is_priority_expired
              then 'PRIORITY_WINDOW_EXPIRED:' || coalesce(v_cycle.assignment_origin, 'PRIORITY')
            else 'UNWORKED_OR_PROTECTION_EXPIRED'
          end
        ),
        500
      );

      update public.crm_care_cycles c
         set queue_state = 'QUEUED',
             previous_assigned_app_user_id = v_old_owner_id,
             assigned_app_user_id = null,
             assigned_person_id = null,
             assigned_at = null,
             assignment_origin = null,
             priority_reclaim_due_at = null,
             stop_care_proposed_at = null,
             stop_care_proposed_by_app_user_id = null,
             stop_care_proposed_reason_code = null,
             stop_care_proposed_note = null,
             last_reclaim_reason = v_reclaim_reason,
             reclaimed_to_pool_count = c.reclaimed_to_pool_count + 1,
             version = c.version + 1
       where c.care_cycle_id = v_cycle.care_cycle_id;

      insert into public.crm_assignment_events (
        care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
        actor_app_user_id, reason, metadata, created_at
      ) values (
        v_cycle.care_cycle_id,
        case when v_is_priority_expired then 'RECLAIM_PRIORITY_EXPIRED' else 'RECLAIM_UNWORKED_EXPIRED' end,
        v_old_owner_id,
        null,
        p_app_user_id,
        v_reclaim_reason,
        pg_catalog.jsonb_build_object(
          'previous_assignment_origin', v_cycle.assignment_origin,
          'priority_reclaim_due_at', public.crm__internal_iso_utc(v_cycle.priority_reclaim_due_at)
        ),
        v_now
      );

      v_affected := array_append(v_affected, v_cycle.care_cycle_id);

      -- Reclaimed VENDOR cycles return to Kho Vendor and NEVER auto-dispatch to Telesale
      if v_cycle.offboarding_origin_kind is distinct from 'VENDOR'
         and v_is_priority_expired
         and v_policy.auto_weighted_dispatch_enabled
         and exists (
           select 1
             from public.crm_contact_phones cp
            where cp.contact_id = v_cycle.contact_id
              and cp.active = true
         ) then
        v_picked_user_id := public.crm__internal_pick_weighted_agent(v_old_owner_id, null, '{}'::jsonb);
        if v_picked_user_id is not null and v_picked_user_id is distinct from v_old_owner_id then
          update public.crm_care_cycles c
             set queue_state = 'ASSIGNED',
                 assigned_app_user_id = v_picked_user_id,
                 assigned_person_id = public.crm__internal_resolve_active_person_id(v_picked_user_id),
                 assigned_at = v_now,
                 assignment_origin = 'WEIGHTED_AUTO_DISPATCH',
                 priority_reclaim_due_at = null,
                 version = c.version + 1
           where c.care_cycle_id = v_cycle.care_cycle_id;

          insert into public.crm_assignment_events (
            care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
            actor_app_user_id, reason, metadata, created_at
          ) values (
            v_cycle.care_cycle_id,
            'WEIGHTED_AUTO_ASSIGN',
            null,
            v_picked_user_id,
            p_app_user_id,
            'POST_PRIORITY_RECLAIM_WEIGHTED_DISPATCH',
            pg_catalog.jsonb_build_object('excluded_previous_app_user_id', v_old_owner_id),
            v_now
          );

          v_dispatched_count := v_dispatched_count + 1;
          v_assignments := v_assignments || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object(
              'care_cycle_id', v_cycle.care_cycle_id,
              'from_app_user_id', v_old_owner_id,
              'assigned_app_user_id', v_picked_user_id
            )
          );
        end if;
      end if;
    end loop;

    if v_req_count > 0 then
      v_skipped := coalesce(
        array(select x from unnest(v_req_ids) as x where not (x = any(v_affected)) order by 1 asc),
        array[]::uuid[]
      );
    end if;
  end if;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'action', v_action,
      'affected_count', coalesce(pg_catalog.array_length(v_affected, 1), 0),
      'affected_cycle_ids', pg_catalog.to_jsonb(v_affected),
      'skipped_cycle_ids', pg_catalog.to_jsonb(v_skipped),
      'dispatched_count', v_dispatched_count,
      'skipped_count', coalesce(pg_catalog.array_length(v_skipped, 1), 0),
      'skipped_no_pm_count', v_skipped_no_pm_count,
      'assignments', v_assignments
    )
  );
end;
$function$;

revoke all on function public.crm_assign_or_claim_cycles_v3(
  uuid, uuid, text, uuid[], uuid, integer, text, text, text, text, text, text, uuid, integer, boolean, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_assign_or_claim_cycles_v3(
  uuid, uuid, text, uuid[], uuid, integer, text, text, text, text, text, text, uuid, integer, boolean, text
) to service_role;

commit;

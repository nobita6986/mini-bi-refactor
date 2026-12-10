-- =============================================================================
-- CRM V1 Phase 4: Priority Auto-Assign (Offboarding Recruiter & Web Lead PM),
-- Priority Reclaim & Anti-Self-Reclaim, Weighted Soft Auto-Dispatch Engine,
-- BOD Dispatch Weights Management, and Pre-Send Idempotency Peek
-- (append-only forward migration)
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Policy Settings Extension + Policy Read/Update RPCs
-- =============================================================================

alter table public.crm_policy_settings
  add column auto_assign_offboarding_to_recruiter boolean not null default true,
  add column recruiter_offboarding_priority_days integer not null default 7
    constraint crm_policy_settings_recruiter_off_priority_days_chk
      check (recruiter_offboarding_priority_days between 1 and 90),
  add column auto_assign_web_lead_to_pm boolean not null default true,
  add column web_lead_pm_priority_days integer not null default 3
    constraint crm_policy_settings_web_lead_pm_priority_days_chk
      check (web_lead_pm_priority_days between 1 and 90),
  add column auto_weighted_dispatch_enabled boolean not null default false;

create or replace function public.crm_get_policy_and_presets_v1(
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
  v_policy public.crm_policy_settings%rowtype;
  v_presets jsonb := '[]'::jsonb;
begin
  perform public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'ACCESS');

  select p.*
    into v_policy
    from public.crm_policy_settings p
   where p.policy_key = 'DEFAULT';

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'preset_id', fp.preset_id,
        'name', fp.name,
        'scope_kind', fp.scope_kind,
        'owner_app_user_id', fp.owner_app_user_id,
        'filter_payload', fp.filter_payload,
        'version', fp.version,
        'updated_at', public.crm__internal_iso_utc(fp.updated_at)
      )
      order by (fp.scope_kind = 'SHARED') desc, pg_catalog.lower(fp.name) asc, fp.preset_id asc
    ),
    '[]'::jsonb
  )
    into v_presets
    from public.crm_filter_presets fp
   where fp.active = true
     and (fp.scope_kind = 'SHARED' or fp.owner_app_user_id = p_app_user_id);

  return pg_catalog.jsonb_build_object(
    'policy', pg_catalog.jsonb_build_object(
      'policy_key', v_policy.policy_key,
      'lead_protection_window_days', v_policy.lead_protection_window_days,
      'appointment_protection_grace_days', v_policy.appointment_protection_grace_days,
      'handoff_auto_match_days', v_policy.handoff_auto_match_days,
      'unworked_reclaim_hours', v_policy.unworked_reclaim_hours,
      'default_offboarding_cooldown_days', v_policy.default_offboarding_cooldown_days,
      'recare_cooldown_after_closed_cycle_days', v_policy.recare_cooldown_after_closed_cycle_days,
      'excluded_leave_reason_keywords', coalesce(pg_catalog.to_jsonb(v_policy.excluded_leave_reason_keywords), '[]'::jsonb),
      'allow_agent_self_claim_queue', v_policy.allow_agent_self_claim_queue,
      'auto_assign_offboarding_to_recruiter', v_policy.auto_assign_offboarding_to_recruiter,
      'recruiter_offboarding_priority_days', v_policy.recruiter_offboarding_priority_days,
      'auto_assign_web_lead_to_pm', v_policy.auto_assign_web_lead_to_pm,
      'web_lead_pm_priority_days', v_policy.web_lead_pm_priority_days,
      'auto_weighted_dispatch_enabled', v_policy.auto_weighted_dispatch_enabled,
      'version', v_policy.version,
      'updated_by_app_user_id', v_policy.updated_by_app_user_id,
      'updated_at', public.crm__internal_iso_utc(v_policy.updated_at)
    ),
    'presets', v_presets
  );
end;
$function$;

revoke all on function public.crm_get_policy_and_presets_v1(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_get_policy_and_presets_v1(uuid, uuid)
  to service_role;

-- Drop old 13-arg signature cleanly before recreating 18-arg version (zero PostgREST PGRST203 overload)
drop function if exists public.crm_update_policy_settings_v1(
  uuid, uuid, integer, integer, integer, integer, integer, integer, integer, text[], boolean, text, text
);

create function public.crm_update_policy_settings_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_expected_version integer,
  p_lead_protection_window_days integer,
  p_appointment_protection_grace_days integer,
  p_handoff_auto_match_days integer,
  p_unworked_reclaim_hours integer,
  p_default_offboarding_cooldown_days integer,
  p_recare_cooldown_after_closed_cycle_days integer,
  p_excluded_leave_reason_keywords text[],
  p_allow_agent_self_claim_queue boolean,
  p_reason text default null,
  p_idempotency_key text default null,
  p_auto_assign_offboarding_to_recruiter boolean default true,
  p_recruiter_offboarding_priority_days integer default 7,
  p_auto_assign_web_lead_to_pm boolean default true,
  p_web_lead_pm_priority_days integer default 3,
  p_auto_weighted_dispatch_enabled boolean default false
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'UPDATE_POLICY';
  v_reason text := nullif(pg_catalog.btrim(p_reason), '');
  v_keywords text[];
  v_hash text;
  v_replayed jsonb;
  v_before public.crm_policy_settings%rowtype;
  v_after public.crm_policy_settings%rowtype;
  v_before_json jsonb;
  v_after_json jsonb;
begin
  perform public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'ADMIN');

  if p_expected_version is null or p_expected_version < 1
     or p_lead_protection_window_days is null or p_lead_protection_window_days not between 1 and 365
     or p_appointment_protection_grace_days is null or p_appointment_protection_grace_days not between 0 and 90
     or p_handoff_auto_match_days is null or p_handoff_auto_match_days not between 1 and 60
     or p_unworked_reclaim_hours is null or p_unworked_reclaim_hours not between 1 and 720
     or p_default_offboarding_cooldown_days is null or p_default_offboarding_cooldown_days not between 0 and 365
     or p_recare_cooldown_after_closed_cycle_days is null or p_recare_cooldown_after_closed_cycle_days not between 0 and 365
     or p_allow_agent_self_claim_queue is null
     or p_auto_assign_offboarding_to_recruiter is null
     or p_recruiter_offboarding_priority_days is null or p_recruiter_offboarding_priority_days not between 1 and 90
     or p_auto_assign_web_lead_to_pm is null
     or p_web_lead_pm_priority_days is null or p_web_lead_pm_priority_days not between 1 and 90
     or p_auto_weighted_dispatch_enabled is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if v_reason is not null and pg_catalog.char_length(v_reason) > 500 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_keywords := coalesce(
    array(
      select distinct nullif(pg_catalog.btrim(x), '')
        from unnest(coalesce(p_excluded_leave_reason_keywords, array[]::text[])) as x
       where nullif(pg_catalog.btrim(x), '') is not null
       order by 1 asc
    ),
    array[]::text[]
  );
  if coalesce(pg_catalog.array_length(v_keywords, 1), 0) > 50 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'expected_version', p_expected_version,
      'lead_protection_window_days', p_lead_protection_window_days,
      'appointment_protection_grace_days', p_appointment_protection_grace_days,
      'handoff_auto_match_days', p_handoff_auto_match_days,
      'unworked_reclaim_hours', p_unworked_reclaim_hours,
      'default_offboarding_cooldown_days', p_default_offboarding_cooldown_days,
      'recare_cooldown_after_closed_cycle_days', p_recare_cooldown_after_closed_cycle_days,
      'excluded_leave_reason_keywords', pg_catalog.to_jsonb(v_keywords),
      'allow_agent_self_claim_queue', p_allow_agent_self_claim_queue,
      'auto_assign_offboarding_to_recruiter', p_auto_assign_offboarding_to_recruiter,
      'recruiter_offboarding_priority_days', p_recruiter_offboarding_priority_days,
      'auto_assign_web_lead_to_pm', p_auto_assign_web_lead_to_pm,
      'web_lead_pm_priority_days', p_web_lead_pm_priority_days,
      'auto_weighted_dispatch_enabled', p_auto_weighted_dispatch_enabled,
      'reason', v_reason
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  select p.*
    into v_before
    from public.crm_policy_settings p
   where p.policy_key = 'DEFAULT'
   for update;

  if v_before.version <> p_expected_version then
    raise exception 'VERSION_CONFLICT'
      using errcode = 'PT409',
            detail = pg_catalog.jsonb_build_object('current_version', v_before.version)::text;
  end if;

  v_before_json := pg_catalog.jsonb_build_object(
    'policy_key', v_before.policy_key,
    'lead_protection_window_days', v_before.lead_protection_window_days,
    'appointment_protection_grace_days', v_before.appointment_protection_grace_days,
    'handoff_auto_match_days', v_before.handoff_auto_match_days,
    'unworked_reclaim_hours', v_before.unworked_reclaim_hours,
    'default_offboarding_cooldown_days', v_before.default_offboarding_cooldown_days,
    'recare_cooldown_after_closed_cycle_days', v_before.recare_cooldown_after_closed_cycle_days,
    'excluded_leave_reason_keywords', pg_catalog.to_jsonb(v_before.excluded_leave_reason_keywords),
    'allow_agent_self_claim_queue', v_before.allow_agent_self_claim_queue,
    'auto_assign_offboarding_to_recruiter', v_before.auto_assign_offboarding_to_recruiter,
    'recruiter_offboarding_priority_days', v_before.recruiter_offboarding_priority_days,
    'auto_assign_web_lead_to_pm', v_before.auto_assign_web_lead_to_pm,
    'web_lead_pm_priority_days', v_before.web_lead_pm_priority_days,
    'auto_weighted_dispatch_enabled', v_before.auto_weighted_dispatch_enabled,
    'version', v_before.version
  );

  update public.crm_policy_settings p
     set lead_protection_window_days = p_lead_protection_window_days,
         appointment_protection_grace_days = p_appointment_protection_grace_days,
         handoff_auto_match_days = p_handoff_auto_match_days,
         unworked_reclaim_hours = p_unworked_reclaim_hours,
         default_offboarding_cooldown_days = p_default_offboarding_cooldown_days,
         recare_cooldown_after_closed_cycle_days = p_recare_cooldown_after_closed_cycle_days,
         excluded_leave_reason_keywords = v_keywords,
         allow_agent_self_claim_queue = p_allow_agent_self_claim_queue,
         auto_assign_offboarding_to_recruiter = p_auto_assign_offboarding_to_recruiter,
         recruiter_offboarding_priority_days = p_recruiter_offboarding_priority_days,
         auto_assign_web_lead_to_pm = p_auto_assign_web_lead_to_pm,
         web_lead_pm_priority_days = p_web_lead_pm_priority_days,
         auto_weighted_dispatch_enabled = p_auto_weighted_dispatch_enabled,
         version = p.version + 1,
         updated_by_app_user_id = p_app_user_id
   where p.policy_key = 'DEFAULT'
   returning * into v_after;

  v_after_json := pg_catalog.jsonb_build_object(
    'policy_key', v_after.policy_key,
    'lead_protection_window_days', v_after.lead_protection_window_days,
    'appointment_protection_grace_days', v_after.appointment_protection_grace_days,
    'handoff_auto_match_days', v_after.handoff_auto_match_days,
    'unworked_reclaim_hours', v_after.unworked_reclaim_hours,
    'default_offboarding_cooldown_days', v_after.default_offboarding_cooldown_days,
    'recare_cooldown_after_closed_cycle_days', v_after.recare_cooldown_after_closed_cycle_days,
    'excluded_leave_reason_keywords', pg_catalog.to_jsonb(v_after.excluded_leave_reason_keywords),
    'allow_agent_self_claim_queue', v_after.allow_agent_self_claim_queue,
    'auto_assign_offboarding_to_recruiter', v_after.auto_assign_offboarding_to_recruiter,
    'recruiter_offboarding_priority_days', v_after.recruiter_offboarding_priority_days,
    'auto_assign_web_lead_to_pm', v_after.auto_assign_web_lead_to_pm,
    'web_lead_pm_priority_days', v_after.web_lead_pm_priority_days,
    'auto_weighted_dispatch_enabled', v_after.auto_weighted_dispatch_enabled,
    'version', v_after.version,
    'updated_by_app_user_id', v_after.updated_by_app_user_id,
    'updated_at', public.crm__internal_iso_utc(v_after.updated_at)
  );

  insert into public.crm_policy_revisions (
    policy_key, version, actor_app_user_id, reason, before_snapshot, after_snapshot
  ) values (
    'DEFAULT', v_after.version, p_app_user_id, v_reason, v_before_json, v_after_json
  );

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object('policy', v_after_json)
  );
end;
$function$;

revoke all on function public.crm_update_policy_settings_v1(
  uuid, uuid, integer, integer, integer, integer, integer, integer, integer, text[], boolean, text, text, boolean, integer, boolean, integer, boolean
) from public, anon, authenticated, service_role;
grant execute on function public.crm_update_policy_settings_v1(
  uuid, uuid, integer, integer, integer, integer, integer, integer, integer, text[], boolean, text, text, boolean, integer, boolean, integer, boolean
) to service_role;

-- =============================================================================
-- SECTION 2: Care Cycles Columns, Assignment Events & Agent Dispatch Weights
-- =============================================================================

alter table public.crm_care_cycles
  add column assignment_origin text null
    constraint crm_care_cycles_assignment_origin_chk check (
      assignment_origin is null
      or assignment_origin in (
        'MANUAL_ASSIGN',
        'SELF_CLAIM',
        'PRIORITY_OFFBOARDING_RECRUITER',
        'PRIORITY_WEB_PROJECT_PM',
        'WEIGHTED_AUTO_DISPATCH',
        'MANUAL_CREATE',
        'INBOX_ASSIGN'
      )
    ),
  add column priority_reclaim_due_at timestamptz null,
  add column previous_assigned_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  add column last_reclaim_reason text null
    constraint crm_care_cycles_last_reclaim_reason_chk check (
      last_reclaim_reason is null or pg_catalog.char_length(last_reclaim_reason) <= 500
    ),
  add column reclaimed_to_pool_count integer not null default 0
    constraint crm_care_cycles_reclaimed_count_chk check (reclaimed_to_pool_count >= 0),
  add constraint crm_care_cycles_priority_reclaim_state_chk check (
    queue_state = 'ASSIGNED' or priority_reclaim_due_at is null
  );

create index crm_care_cycles_priority_reclaim_due_idx
  on public.crm_care_cycles (priority_reclaim_due_at)
  where queue_state = 'ASSIGNED' and priority_reclaim_due_at is not null;

-- Append-only assignment audit trail (FORCE RLS + ZERO table grants)
create table public.crm_assignment_events (
  assignment_event_id uuid primary key default gen_random_uuid(),
  care_cycle_id uuid not null
    references public.crm_care_cycles(care_cycle_id) on delete restrict,
  event_kind text not null
    constraint crm_assignment_events_kind_chk check (
      event_kind in (
        'MANUAL_ASSIGN',
        'MANUAL_REASSIGN',
        'SELF_CLAIM',
        'MANUAL_CREATE',
        'INBOX_ASSIGN',
        'PRIORITY_AUTO_ASSIGN',
        'WEIGHTED_AUTO_ASSIGN',
        'RECLAIM_PRIORITY_EXPIRED',
        'RECLAIM_UNWORKED_EXPIRED',
        'RELEASE_TO_POOL'
      )
    ),
  from_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  to_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  actor_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  reason text null
    constraint crm_assignment_events_reason_chk check (
      reason is null or pg_catalog.char_length(reason) <= 500
    ),
  metadata jsonb not null default '{}'::jsonb
    constraint crm_assignment_events_metadata_chk check (pg_catalog.jsonb_typeof(metadata) = 'object'),
  created_at timestamptz not null default now()
);

create index crm_assignment_events_cycle_created_idx
  on public.crm_assignment_events (care_cycle_id, created_at desc, assignment_event_id desc);

create index crm_assignment_events_kind_created_idx
  on public.crm_assignment_events (event_kind, created_at desc);

create trigger crm_assignment_events_immutable
  before update or delete on public.crm_assignment_events
  for each row execute function public.direct_entry_reject_immutable_change();

alter table public.crm_assignment_events enable row level security;
alter table public.crm_assignment_events force row level security;
revoke all on table public.crm_assignment_events from public, anon, authenticated, service_role;

-- Agent dispatch weights (FORCE RLS + ZERO table grants)
create table public.crm_agent_dispatch_weights (
  app_user_id uuid primary key
    references public.direct_entry_app_users(app_user_id) on delete cascade,
  allocation_weight numeric(5,2) not null default 1.00
    constraint crm_agent_dispatch_weights_weight_chk check (allocation_weight >= 0 and allocation_weight <= 10.00),
  auto_dispatch_enabled boolean not null default true,
  max_open_assigned integer null
    constraint crm_agent_dispatch_weights_max_open_chk check (max_open_assigned is null or max_open_assigned between 1 and 5000),
  weight_source text not null default 'MANUAL_BOD'
    constraint crm_agent_dispatch_weights_source_chk check (weight_source in ('MANUAL_BOD', 'KPI_AUTO', 'AI_SCORED')),
  note text null
    constraint crm_agent_dispatch_weights_note_chk check (note is null or pg_catalog.char_length(note) <= 300),
  updated_by_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  version integer not null default 1
    constraint crm_agent_dispatch_weights_version_chk check (version >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger crm_agent_dispatch_weights_set_updated_at
  before update on public.crm_agent_dispatch_weights
  for each row execute function public.set_updated_at();

alter table public.crm_agent_dispatch_weights enable row level security;
alter table public.crm_agent_dispatch_weights force row level security;
revoke all on table public.crm_agent_dispatch_weights from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 3: Internal Helpers (ZERO execute grants)
-- =============================================================================

-- Active internal CRM operator check (matches crm_resolve_actor_access can_operate_leads)
create or replace function public.crm__internal_user_can_operate_leads(p_app_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select p_app_user_id is not null
     and exists (
       select 1
         from public.direct_entry_app_users u
        where u.app_user_id = p_app_user_id
          and u.enabled = true
     )
     and not public.direct_entry_authz__internal_is_external_account(p_app_user_id)
     and (
       public.crm__internal_is_full_admin(p_app_user_id)
       or exists (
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
            and mr.role_code in ('CRM_AGENT', 'CRM_MANAGER', 'CRM_ADMIN')
            and mr.ended_at is null
            and mr.started_at <= pg_catalog.clock_timestamp()
          where m.app_user_id = p_app_user_id
            and m.ended_at is null
            and m.started_at <= pg_catalog.clock_timestamp()
       )
     );
$function$;

revoke all on function public.crm__internal_user_can_operate_leads(uuid)
  from public, anon, authenticated, service_role;

-- Weighted soft auto-dispatch picker (VOLATILE because random() must evaluate per pick)
create or replace function public.crm__internal_pick_weighted_agent(
  p_exclude_app_user_id uuid default null,
  p_candidate_user_ids uuid[] default null,
  p_batch_assigned jsonb default '{}'::jsonb
)
returns uuid
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_cutoff_7d timestamptz := v_now - interval '7 days';
  v_batch jsonb := case
    when p_batch_assigned is not null and pg_catalog.jsonb_typeof(p_batch_assigned) = 'object'
      then p_batch_assigned
    else '{}'::jsonb
  end;
  v_picked uuid;
begin
  with eligible as materialized (
    select
      u.app_user_id,
      coalesce(w.allocation_weight, 1.00)::numeric as allocation_weight,
      coalesce(w.max_open_assigned, 2147483647)::integer as max_open_assigned,
      coalesce(
        case
          when pg_catalog.jsonb_typeof(v_batch->(u.app_user_id::text)) = 'number'
            then greatest((v_batch->>(u.app_user_id::text))::integer, 0)
          else 0
        end,
        0
      )::integer as batch_assigned,
      (
        select pg_catalog.count(*)::integer
          from public.crm_care_cycles c
         where c.queue_state = 'ASSIGNED'
           and c.assigned_app_user_id = u.app_user_id
      ) as open_assigned_count,
      (
        select pg_catalog.count(*)::integer
          from public.crm_care_cycles c
         where c.queue_state = 'ASSIGNED'
           and c.assigned_app_user_id = u.app_user_id
           and c.next_action_due_at is not null
           and c.next_action_due_at < v_now
      ) as overdue_open,
      (
        select pg_catalog.count(*)::integer
          from public.crm_care_cycles c
         where c.assigned_app_user_id = u.app_user_id
           and c.assigned_at >= v_cutoff_7d
      ) as assigned_last_7d
    from public.direct_entry_app_users u
    left join public.crm_agent_dispatch_weights w
      on w.app_user_id = u.app_user_id
   where u.enabled = true
     and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
     and public.crm__internal_user_can_operate_leads(u.app_user_id)
     and (p_candidate_user_ids is null or u.app_user_id = any(p_candidate_user_ids))
     and coalesce(w.auto_dispatch_enabled, true) = true
     and coalesce(w.allocation_weight, 1.00) > 0
  ),
  capped as materialized (
    select e.*
      from eligible e
     where (e.open_assigned_count + e.batch_assigned) < e.max_open_assigned
  ),
  filtered as (
    select c.*
      from capped c
     where p_exclude_app_user_id is null
        or c.app_user_id <> p_exclude_app_user_id
        or not exists (
          select 1 from capped o where o.app_user_id <> p_exclude_app_user_id
        )
  )
  select f.app_user_id
    into v_picked
    from filtered f
   order by (
     ((f.assigned_last_7d + f.batch_assigned)::numeric + 0.35 * f.overdue_open::numeric)
     / greatest(f.allocation_weight, 0.01)
     + (pg_catalog.random()::numeric * 0.08)
   ) asc,
   (f.open_assigned_count + f.batch_assigned) asc,
   f.app_user_id asc
   limit 1;

  return v_picked;
end;
$function$;

revoke all on function public.crm__internal_pick_weighted_agent(uuid, uuid[], jsonb)
  from public, anon, authenticated, service_role;

-- Resolve active CRM operator linked to an offboarding entry recruiter
create or replace function public.crm__internal_resolve_offboarding_priority_recruiter(
  p_recruiter_id uuid
)
returns uuid
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select u.app_user_id
    from public.direct_entry_app_user_recruiter_links rl
    join public.direct_entry_app_users u
      on u.app_user_id = rl.app_user_id
     and u.enabled = true
   where rl.recruiter_id = p_recruiter_id
     and rl.is_current = true
     and rl.verified = true
     and not rl.suspended_by_account_disable
     and public.crm__internal_user_can_operate_leads(u.app_user_id)
   order by rl.valid_from desc, rl.created_at desc, rl.link_id asc
   limit 1;
$function$;

revoke all on function public.crm__internal_resolve_offboarding_priority_recruiter(uuid)
  from public, anon, authenticated, service_role;

-- Resolve priority PM for a web quick-apply brief (1 PM direct; >=2 PMs creator or lowest weighted load)
create or replace function public.crm__internal_resolve_web_lead_priority_pm(
  p_project_id text,
  p_brief_creator_app_user_id uuid default null
)
returns uuid
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth_date date := public.direct_entry_authorization_date();
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_cutoff_7d timestamptz := v_now - interval '7 days';
  v_pm_ids uuid[];
  v_pm_count integer;
  v_picked uuid;
begin
  if p_project_id is null then
    return null;
  end if;

  select coalesce(
    array(
      select distinct u.app_user_id
        from public.direct_entry_project_manager_assignments a
        join public.direct_entry_app_user_recruiter_links rl
          on rl.recruiter_id = a.manager_recruiter_id
         and rl.is_current = true
         and rl.verified = true
         and not rl.suspended_by_account_disable
        join public.direct_entry_app_users u
          on u.app_user_id = rl.app_user_id
         and u.enabled = true
       where a.project_id = p_project_id
         and a.is_current = true
         and a.revoked_at is null
         and public.salary_advance__internal_is_effective_project_manager(
               u.app_user_id,
               a.project_id,
               v_auth_date
             )
         and public.crm__internal_user_can_operate_leads(u.app_user_id)
       order by u.app_user_id asc
    ),
    array[]::uuid[]
  ) into v_pm_ids;

  v_pm_count := coalesce(pg_catalog.array_length(v_pm_ids, 1), 0);
  if v_pm_count = 0 then
    return null;
  end if;

  if v_pm_count = 1 then
    return v_pm_ids[1];
  end if;

  if p_brief_creator_app_user_id is not null and p_brief_creator_app_user_id = any(v_pm_ids) then
    return p_brief_creator_app_user_id;
  end if;

  -- Multi-PM tiebreak: use weighted soft score among eligible PMs; fallback if all PMs opted out of general pool
  v_picked := public.crm__internal_pick_weighted_agent(null, v_pm_ids, '{}'::jsonb);
  if v_picked is not null then
    return v_picked;
  end if;

  select pm.app_user_id
    into v_picked
    from (
      select
        uid as app_user_id,
        greatest(coalesce(w.allocation_weight, 1.00)::numeric, 0.01) as eff_weight,
        (
          select pg_catalog.count(*)::integer
            from public.crm_care_cycles c
           where c.queue_state = 'ASSIGNED'
             and c.assigned_app_user_id = uid
             and c.next_action_due_at is not null
             and c.next_action_due_at < v_now
        ) as overdue_open,
        (
          select pg_catalog.count(*)::integer
            from public.crm_care_cycles c
           where c.assigned_app_user_id = uid
             and c.assigned_at >= v_cutoff_7d
        ) as assigned_last_7d
      from unnest(v_pm_ids) as uid
      left join public.crm_agent_dispatch_weights w on w.app_user_id = uid
    ) pm
   order by (
     (pm.assigned_last_7d::numeric + 0.35 * pm.overdue_open::numeric) / pm.eff_weight
     + (pg_catalog.random()::numeric * 0.08)
   ) asc,
   pm.app_user_id asc
   limit 1;

  return v_picked;
end;
$function$;

revoke all on function public.crm__internal_resolve_web_lead_priority_pm(text, uuid)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 4: Ensure priority_reclaim_due_at Cleared on Non-ASSIGNED Transitions
-- =============================================================================

-- 4A. crm__internal_ingest_lead: clear priority_reclaim_due_at on expired ASSIGNED -> QUEUED requeue
create or replace function public.crm__internal_ingest_lead(
  p_source_channel text,
  p_idempotency_source_key text,
  p_full_name text,
  p_phone text default null,
  p_campaign_id uuid default null,
  p_brief_id uuid default null,
  p_application_id uuid default null,
  p_offboarding_entry_id uuid default null,
  p_worker_id uuid default null,
  p_desired_project_id text default null,
  p_desired_industrial_park_id uuid default null,
  p_desired_province_id uuid default null,
  p_area_text text default null,
  p_demand_note text default null,
  p_birth_year integer default null,
  p_gender text default null,
  p_external_ref text default null,
  p_raw_context jsonb default '{}'::jsonb,
  p_created_by_app_user_id uuid default null,
  p_assign_to_app_user_id uuid default null,
  p_is_shared_phone boolean default false,
  p_captured_at timestamptz default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := coalesce(p_captured_at, pg_catalog.clock_timestamp());
  v_name text;
  v_name_norm text;
  v_name_folded text;
  v_phone text;
  v_root_worker_id uuid;
  v_province_id uuid := p_desired_province_id;
  v_existing_src record;
  v_contact public.crm_contacts%rowtype;
  v_cycle public.crm_care_cycles%rowtype;
  v_created_contact boolean := false;
  v_phone_is_shared boolean := coalesce(p_is_shared_phone, false);
  v_phone_already_shared boolean := false;
  v_reapplied_after_dnc boolean := false;
  v_dedup_outcome text;
  v_lead_source_id uuid;
  v_assigned_person_id uuid;
  v_protection_expires timestamptz;
begin
  if p_source_channel not in ('MANUAL', 'WEB_PORTAL', 'ZALO_OA', 'FACEBOOK', 'OFFBOARDING', 'OTHER') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_idempotency_source_key is null or pg_catalog.char_length(pg_catalog.btrim(p_idempotency_source_key)) not between 1 and 200 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if p_full_name is null or p_full_name ~ '[\x00-\x1F\x7F]' then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  v_name := pg_catalog.regexp_replace(pg_catalog.btrim(p_full_name), '\s+', ' ', 'g');
  if pg_catalog.char_length(v_name) not between 1 and 160 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  v_name_norm := public.worker_identity_normalize_name(v_name);
  v_name_folded := public.crm__internal_fold_vietnamese(v_name);

  if p_phone is not null and pg_catalog.btrim(p_phone) <> '' then
    v_phone := public.crm__internal_normalize_phone(p_phone);
    if v_phone is null then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
  elsif p_source_channel <> 'OFFBOARDING' then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if p_worker_id is not null then
    v_root_worker_id := public.crm__internal_resolve_root_worker_id(p_worker_id);
  end if;

  if v_province_id is null and p_desired_industrial_park_id is not null then
    select ip.province_id
      into v_province_id
      from public.industrial_parks ip
     where ip.industrial_park_id = p_desired_industrial_park_id;
  end if;

  -- Deterministic advisory lock order: phone -> worker -> source key
  if v_phone is not null then
    perform pg_catalog.pg_advisory_xact_lock(public.crm__internal_lock_key('phone:' || v_phone));
  end if;
  if v_root_worker_id is not null then
    perform pg_catalog.pg_advisory_xact_lock(public.crm__internal_lock_key('worker:' || v_root_worker_id::text));
  end if;
  perform pg_catalog.pg_advisory_xact_lock(public.crm__internal_lock_key('source:' || p_idempotency_source_key));

  -- Fast idempotent return if this exact source key was already ingested
  select ls.lead_source_id, ls.contact_id, ls.care_cycle_id,
         c.queue_state, c.stage, c.reapplied_after_dnc
    into v_existing_src
    from public.crm_lead_sources ls
    join public.crm_care_cycles c
      on c.care_cycle_id = ls.care_cycle_id
   where ls.idempotency_source_key = p_idempotency_source_key;

  if found then
    return pg_catalog.jsonb_build_object(
      'contact_id', v_existing_src.contact_id,
      'care_cycle_id', v_existing_src.care_cycle_id,
      'lead_source_id', v_existing_src.lead_source_id,
      'queue_state', v_existing_src.queue_state,
      'stage', v_existing_src.stage,
      'dedup_outcome', case
        when v_existing_src.queue_state = 'ASSIGNED' then 'ATTACHED_TO_ASSIGNED_CYCLE'
        else 'ATTACHED_TO_QUEUED_CYCLE'
      end,
      'reapplied_after_dnc', v_existing_src.reapplied_after_dnc
    );
  end if;

  -- Resolve existing contact: 1) by worker_id, 2) by active unshared phone, 3) shared phone + folded name
  if v_root_worker_id is not null then
    select ct.*
      into v_contact
      from public.crm_contacts ct
     where ct.worker_id = v_root_worker_id
     for update;
  end if;

  if v_contact.contact_id is null and v_phone is not null then
    if not v_phone_is_shared then
      select ct.*
        into v_contact
        from public.crm_contact_phones cp
        join public.crm_contacts ct
          on ct.contact_id = cp.contact_id
       where cp.phone_normalized = v_phone
         and cp.active = true
         and cp.is_shared_phone = false
       limit 1
       for update of ct;
    end if;

    if v_contact.contact_id is null then
      select exists (
        select 1
          from public.crm_contact_phones cp
         where cp.phone_normalized = v_phone
           and cp.active = true
           and cp.is_shared_phone = true
      ) into v_phone_already_shared;

      if v_phone_is_shared or v_phone_already_shared then
        v_phone_is_shared := true;
        select ct.*
          into v_contact
          from public.crm_contact_phones cp
          join public.crm_contacts ct
            on ct.contact_id = cp.contact_id
         where cp.phone_normalized = v_phone
           and cp.active = true
           and ct.full_name_folded = v_name_folded
         order by ct.created_at asc
         limit 1
         for update of ct;
      end if;
    end if;
  end if;

  if v_contact.contact_id is null then
    insert into public.crm_contacts (
      full_name, full_name_norm, full_name_folded,
      birth_year, gender,
      desired_province_id, desired_industrial_park_id, desired_project_id,
      area_text, demand_note,
      worker_id, created_at, updated_at
    ) values (
      v_name, v_name_norm, v_name_folded,
      p_birth_year, nullif(pg_catalog.btrim(p_gender), ''),
      v_province_id, p_desired_industrial_park_id, p_desired_project_id,
      nullif(pg_catalog.btrim(p_area_text), ''), nullif(pg_catalog.btrim(p_demand_note), ''),
      v_root_worker_id, v_now, v_now
    ) returning * into v_contact;
    v_created_contact := true;
  else
    perform pg_catalog.pg_advisory_xact_lock(public.crm__internal_lock_key('contact:' || v_contact.contact_id::text));

    update public.crm_contacts ct
       set birth_year = coalesce(ct.birth_year, p_birth_year),
           gender = coalesce(ct.gender, nullif(pg_catalog.btrim(p_gender), '')),
           desired_province_id = coalesce(v_province_id, ct.desired_province_id),
           desired_industrial_park_id = coalesce(p_desired_industrial_park_id, ct.desired_industrial_park_id),
           desired_project_id = coalesce(p_desired_project_id, ct.desired_project_id),
           area_text = coalesce(nullif(pg_catalog.btrim(p_area_text), ''), ct.area_text),
           demand_note = coalesce(nullif(pg_catalog.btrim(p_demand_note), ''), ct.demand_note),
           worker_id = case
             when ct.worker_id is null and v_root_worker_id is not null
                  and not exists (select 1 from public.crm_contacts o where o.worker_id = v_root_worker_id)
               then v_root_worker_id
             else ct.worker_id
           end,
           version = ct.version + 1
     where ct.contact_id = v_contact.contact_id
     returning * into v_contact;
  end if;

  if v_phone is not null then
    if v_phone_is_shared then
      update public.crm_contact_phones
         set is_shared_phone = true
       where phone_normalized = v_phone
         and active = true
         and is_shared_phone = false;
    end if;

    insert into public.crm_contact_phones (
      contact_id, phone_normalized, is_primary, is_shared_phone, active
    ) values (
      v_contact.contact_id,
      v_phone,
      not exists (
        select 1 from public.crm_contact_phones p
         where p.contact_id = v_contact.contact_id and p.active = true and p.is_primary = true
      ),
      v_phone_is_shared,
      true
    )
    on conflict (contact_id, phone_normalized) do update
      set active = true,
          is_shared_phone = public.crm_contact_phones.is_shared_phone or excluded.is_shared_phone;
  end if;

  if v_contact.do_not_contact and p_source_channel in ('WEB_PORTAL', 'ZALO_OA', 'FACEBOOK', 'OTHER') then
    v_reapplied_after_dnc := true;
  end if;

  select c.*
    into v_cycle
    from public.crm_care_cycles c
   where c.contact_id = v_contact.contact_id
     and c.queue_state in ('QUEUED', 'ASSIGNED')
   for update;

  if not found then
    if p_assign_to_app_user_id is not null then
      v_assigned_person_id := public.crm__internal_resolve_active_person_id(p_assign_to_app_user_id);
      insert into public.crm_care_cycles (
        contact_id, queue_state, stage,
        assigned_app_user_id, assigned_person_id, assigned_at,
        latest_source_channel, latest_source_at,
        target_project_id, target_industrial_park_id, target_brief_id,
        reapplied_after_dnc, created_at, updated_at
      ) values (
        v_contact.contact_id, 'ASSIGNED', 'NEW',
        p_assign_to_app_user_id, v_assigned_person_id, v_now,
        p_source_channel, v_now,
        coalesce(p_desired_project_id, v_contact.desired_project_id),
        coalesce(p_desired_industrial_park_id, v_contact.desired_industrial_park_id),
        p_brief_id,
        v_reapplied_after_dnc, v_now, v_now
      ) returning * into v_cycle;
    else
      insert into public.crm_care_cycles (
        contact_id, queue_state, stage,
        latest_source_channel, latest_source_at,
        target_project_id, target_industrial_park_id, target_brief_id,
        reapplied_after_dnc, created_at, updated_at
      ) values (
        v_contact.contact_id, 'QUEUED', 'NEW',
        p_source_channel, v_now,
        coalesce(p_desired_project_id, v_contact.desired_project_id),
        coalesce(p_desired_industrial_park_id, v_contact.desired_industrial_park_id),
        p_brief_id,
        v_reapplied_after_dnc, v_now, v_now
      ) returning * into v_cycle;
    end if;

    v_dedup_outcome := case
      when v_created_contact then 'NEW_CONTACT_AND_CYCLE'
      else 'REUSED_CONTACT_NEW_CYCLE'
    end;
  elsif v_cycle.queue_state = 'QUEUED' then
    update public.crm_care_cycles c
       set latest_source_channel = p_source_channel,
           latest_source_at = greatest(coalesce(c.latest_source_at, v_now), v_now),
           target_brief_id = coalesce(p_brief_id, c.target_brief_id),
           target_project_id = coalesce(p_desired_project_id, c.target_project_id),
           target_industrial_park_id = coalesce(p_desired_industrial_park_id, c.target_industrial_park_id),
           reapplied_after_dnc = c.reapplied_after_dnc or v_reapplied_after_dnc,
           version = c.version + 1
     where c.care_cycle_id = v_cycle.care_cycle_id
     returning * into v_cycle;
    v_dedup_outcome := 'ATTACHED_TO_QUEUED_CYCLE';
  else
    v_protection_expires := public.crm__internal_cycle_protection_expires_at(v_cycle.care_cycle_id);
    if v_protection_expires > v_now then
      update public.crm_care_cycles c
         set has_new_inbound_touch = true,
             next_action_due_at = least(coalesce(c.next_action_due_at, v_now), v_now),
             latest_source_channel = p_source_channel,
             latest_source_at = greatest(coalesce(c.latest_source_at, v_now), v_now),
             target_brief_id = coalesce(p_brief_id, c.target_brief_id),
             target_project_id = coalesce(p_desired_project_id, c.target_project_id),
             target_industrial_park_id = coalesce(p_desired_industrial_park_id, c.target_industrial_park_id),
             reapplied_after_dnc = c.reapplied_after_dnc or v_reapplied_after_dnc,
             version = c.version + 1
       where c.care_cycle_id = v_cycle.care_cycle_id
       returning * into v_cycle;
      v_dedup_outcome := 'ATTACHED_TO_ASSIGNED_CYCLE';
    else
      update public.crm_care_cycles c
         set queue_state = 'QUEUED',
             stage = 'NEW',
             previous_assigned_app_user_id = coalesce(c.assigned_app_user_id, c.previous_assigned_app_user_id),
             assigned_app_user_id = null,
             assigned_person_id = null,
             assigned_at = null,
             assignment_origin = null,
             priority_reclaim_due_at = null,
             has_new_inbound_touch = true,
             next_action_due_at = v_now,
             latest_source_channel = p_source_channel,
             latest_source_at = greatest(coalesce(c.latest_source_at, v_now), v_now),
             target_brief_id = coalesce(p_brief_id, c.target_brief_id),
             target_project_id = coalesce(p_desired_project_id, c.target_project_id),
             target_industrial_park_id = coalesce(p_desired_industrial_park_id, c.target_industrial_park_id),
             reapplied_after_dnc = c.reapplied_after_dnc or v_reapplied_after_dnc,
             version = c.version + 1
       where c.care_cycle_id = v_cycle.care_cycle_id
       returning * into v_cycle;
      v_dedup_outcome := 'REQUEUED_EXPIRED_ASSIGNED_CYCLE';
    end if;
  end if;

  insert into public.crm_lead_sources (
    contact_id, care_cycle_id, source_channel, idempotency_source_key,
    campaign_id, brief_id, application_id, offboarding_entry_id,
    external_ref, raw_context, captured_at, created_by_app_user_id
  ) values (
    v_contact.contact_id, v_cycle.care_cycle_id, p_source_channel, p_idempotency_source_key,
    p_campaign_id, p_brief_id, p_application_id, p_offboarding_entry_id,
    nullif(pg_catalog.btrim(p_external_ref), ''), coalesce(p_raw_context, '{}'::jsonb),
    v_now, p_created_by_app_user_id
  ) returning lead_source_id into v_lead_source_id;

  return pg_catalog.jsonb_build_object(
    'contact_id', v_contact.contact_id,
    'care_cycle_id', v_cycle.care_cycle_id,
    'lead_source_id', v_lead_source_id,
    'queue_state', v_cycle.queue_state,
    'stage', v_cycle.stage,
    'dedup_outcome', v_dedup_outcome,
    'reapplied_after_dnc', v_cycle.reapplied_after_dnc
  );
end;
$function$;

revoke all on function public.crm__internal_ingest_lead(
  text, text, text, text, uuid, uuid, uuid, uuid, uuid, text, uuid, uuid, text, text, integer, text, text, jsonb, uuid, uuid, boolean, timestamptz
) from public, anon, authenticated, service_role;

-- 4B. crm__internal_sync_entry_conversion: always clear priority_reclaim_due_at on CLOSED/reopen
create or replace function public.crm__internal_sync_entry_conversion(p_entry_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_entry record;
  v_policy public.crm_policy_settings%rowtype;
  v_root_worker_id uuid;
  v_entry_phone text;
  v_entry_name_folded text;
  v_entry_ts timestamptz;
  v_entry_date_vn date;
  v_conv public.crm_conversions%rowtype;
  v_cycle public.crm_care_cycles%rowtype;
  v_match record;
  v_contact_count integer := 0;
  v_is_shared_phone boolean := false;
  v_void_cycle_ids uuid[];
  v_cand_cycle_id uuid := null;
  v_cand_tier text := null;
  v_cand_status text := null;
  v_cand_close_reason text := null;
  v_cand_note text := null;
  v_cand_attach_worker boolean := false;
  v_cand_project_id text := null;
  v_owner_app_user_id uuid;
  v_owner_person_id uuid;
  v_cycle_protection timestamptz;
  v_eff_protection timestamptz;
  v_confirm_ts timestamptz;
begin
  if p_entry_id is null then
    return;
  end if;

  select
    e.entry_id,
    e.project_id,
    e.first_work_date,
    e.worker_id,
    e.worker_details,
    e.intake_confirmation_status,
    e.intake_confirmed_at,
    e.voided_at,
    e.deleted_at,
    e.created_at,
    s.state as submission_state,
    s.submitted_at,
    wp.phone as wp_phone,
    wp.display_name as wp_display_name
  into v_entry
  from public.direct_entries e
  join public.direct_entry_submissions s
    on s.submission_id = e.submission_id
  left join public.worker_profiles wp
    on wp.worker_id = e.worker_id
  where e.entry_id = p_entry_id;

  if not found then
    return;
  end if;

  if v_entry.voided_at is not null or v_entry.deleted_at is not null then
    select array(
      select distinct cv.care_cycle_id
        from public.crm_conversions cv
       where cv.entry_id = p_entry_id
          or cv.candidate_entry_id = p_entry_id
       order by cv.care_cycle_id asc
    ) into v_void_cycle_ids;

    if coalesce(pg_catalog.array_length(v_void_cycle_ids, 1), 0) = 0 then
      return;
    end if;

    perform 1
      from public.crm_care_cycles c
     where c.care_cycle_id = any(v_void_cycle_ids)
     order by c.care_cycle_id asc
     for update;

    perform 1
      from public.crm_conversions cv
     where cv.care_cycle_id = any(v_void_cycle_ids)
       and (cv.entry_id = p_entry_id or cv.candidate_entry_id = p_entry_id)
     order by cv.conversion_id asc
     for update;

    perform pg_catalog.pg_advisory_xact_lock(public.crm__internal_lock_key('conv_entry:' || p_entry_id::text));

    update public.crm_conversions cv
       set status = case
             when cv.status = 'PENDING_RECONCILE' and cv.match_tier = 'TIER3_MANAGER_RECONCILED' then 'REJECTED'
             else cv.status
           end,
           candidate_entry_id = null,
           reconcile_reason = case
             when cv.status = 'PENDING_RECONCILE' and cv.match_tier = 'TIER3_MANAGER_RECONCILED'
               then coalesce(cv.reconcile_reason, 'AUTO_CLEARED_ENTRY_VOIDED')
             else cv.reconcile_reason
           end,
           reconciled_at = case
             when cv.status = 'PENDING_RECONCILE' and cv.match_tier = 'TIER3_MANAGER_RECONCILED'
               then coalesce(cv.reconciled_at, v_now)
             else cv.reconciled_at
           end,
           version = cv.version + 1
     where cv.candidate_entry_id = p_entry_id
       and cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE');

    for v_conv in
      select cv.*
        from public.crm_conversions cv
       where cv.entry_id = p_entry_id
         and cv.status = 'CONFIRMED'
       order by cv.conversion_id asc
    loop
      update public.crm_conversions cv
         set status = 'WAITING_ENTRY',
             entry_id = null,
             candidate_entry_id = null,
             confirmed_at = null,
             version = cv.version + 1
       where cv.conversion_id = v_conv.conversion_id;

      select c.*
        into v_cycle
        from public.crm_care_cycles c
       where c.care_cycle_id = v_conv.care_cycle_id;

      if found
         and v_cycle.queue_state = 'CLOSED'
         and v_cycle.stage = 'CONVERTED'
         and v_conv.protection_expires_at > v_now
         and not exists (
           select 1
             from public.crm_care_cycles o
            where o.contact_id = v_cycle.contact_id
              and o.queue_state in ('QUEUED', 'ASSIGNED')
         ) then
        update public.crm_care_cycles c
           set queue_state = case when c.assigned_app_user_id is not null then 'ASSIGNED' else 'QUEUED' end,
               stage = 'WAITING_INTAKE',
               priority_reclaim_due_at = null,
               closed_at = null,
               close_reason_code = null,
               version = c.version + 1
         where c.care_cycle_id = v_cycle.care_cycle_id;
      end if;
    end loop;

    return;
  end if;

  if v_entry.submission_state <> 'SUBMITTED' then
    return;
  end if;

  if not exists (
    select 1 from public.crm_care_cycles c where c.queue_state = 'ASSIGNED' limit 1
  ) and not exists (
    select 1 from public.crm_conversions cv where cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE') limit 1
  ) then
    return;
  end if;

  if exists (
    select 1
      from public.crm_conversions cv
     where cv.entry_id = p_entry_id
       and cv.status = 'CONFIRMED'
  ) then
    return;
  end if;

  select * into v_policy
    from public.crm_policy_settings p
   where p.policy_key = 'DEFAULT';

  v_root_worker_id := public.crm__internal_resolve_root_worker_id(v_entry.worker_id);
  v_entry_phone := coalesce(
    public.crm__internal_normalize_phone(v_entry.wp_phone),
    case
      when v_entry.worker_details->'phone'->>'state' = 'provided'
        then public.crm__internal_normalize_phone(v_entry.worker_details->'phone'->>'value')
      else null
    end
  );
  v_entry_name_folded := public.crm__internal_fold_vietnamese(
    coalesce(v_entry.wp_display_name, v_entry.worker_details->>'display_name')
  );
  v_entry_ts := coalesce(v_entry.intake_confirmed_at, v_entry.submitted_at, v_entry.created_at, v_now);
  v_entry_date_vn := coalesce(v_entry.first_work_date, (v_entry_ts at time zone 'Asia/Ho_Chi_Minh')::date);
  v_confirm_ts := coalesce(v_entry.intake_confirmed_at, v_now);

  -- TIER 1: Match by worker_id (cross-project eligible)
  if v_root_worker_id is not null then
    select cv.care_cycle_id, cv.target_project_id
      into v_cand_cycle_id, v_cand_project_id
      from public.crm_conversions cv
      join public.crm_contacts ct
        on ct.contact_id = cv.contact_id
     where cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE')
       and (cv.worker_id = v_root_worker_id or ct.worker_id = v_root_worker_id)
       and greatest(cv.protection_expires_at, public.crm__internal_cycle_protection_expires_at(cv.care_cycle_id)) >= v_entry_ts
     order by (cv.match_tier = 'TIER1_WORKER_ID') desc,
              (cv.target_project_id = v_entry.project_id) desc,
              cv.created_at asc
     limit 1;

    if v_cand_cycle_id is null then
      select c.care_cycle_id, c.target_project_id
        into v_cand_cycle_id, v_cand_project_id
        from public.crm_care_cycles c
        join public.crm_contacts ct
          on ct.contact_id = c.contact_id
       where ct.worker_id = v_root_worker_id
         and c.queue_state = 'ASSIGNED'
         and public.crm__internal_cycle_protection_expires_at(c.care_cycle_id) >= v_entry_ts
       order by c.assigned_at asc nulls last, c.care_cycle_id asc
       limit 1;
    end if;

    if v_cand_cycle_id is not null then
      v_cand_tier := 'TIER1_WORKER_ID';
      v_cand_status := case
        when v_entry.intake_confirmation_status = 'CONFIRMED' then 'CONFIRMED'
        else 'WAITING_ENTRY'
      end;
      v_cand_close_reason := 'CONVERTED_TIER1';
      v_cand_note := case
        when v_cand_status = 'CONFIRMED' then 'Tier 1 auto-matched by worker_id'
        else 'Tier 1 matched PENDING intake entry'
      end;
    end if;
  end if;

  -- TIER 2 (unique unshared phone) & TIER 3 (shared phone or multi-contact collision)
  if v_cand_cycle_id is null and v_entry_phone is not null then
    select exists (
      select 1
        from public.crm_contact_phones cp
       where cp.phone_normalized = v_entry_phone
         and cp.active = true
         and cp.is_shared_phone = true
    ) into v_is_shared_phone;

    with phone_candidates as (
      select distinct
        c.care_cycle_id,
        c.contact_id,
        coalesce(cv.target_project_id, c.target_project_id) as target_project_id,
        (v_entry_name_folded is not null and v_entry_name_folded <> '' and ct.full_name_folded = v_entry_name_folded) as name_match,
        (coalesce(cv.target_project_id, c.target_project_id) = v_entry.project_id) as project_match,
        (cv.conversion_id is not null) as has_waiting_conv,
        coalesce(c.last_meaningful_touch_at, c.assigned_at, c.created_at) as sort_ts
      from public.crm_care_cycles c
      join public.crm_contacts ct
        on ct.contact_id = c.contact_id
      left join public.crm_conversions cv
        on cv.care_cycle_id = c.care_cycle_id
       and cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE')
      where (
              c.queue_state = 'ASSIGNED'
              or cv.conversion_id is not null
            )
        and coalesce(cv.marketing_owner_app_user_id, c.assigned_app_user_id) is not null
        and greatest(
              coalesce(cv.protection_expires_at, public.crm__internal_cycle_protection_expires_at(c.care_cycle_id)),
              public.crm__internal_cycle_protection_expires_at(c.care_cycle_id)
            ) >= v_entry_ts
        and (
          exists (
            select 1
              from public.crm_contact_phones cp
             where cp.contact_id = c.contact_id
               and cp.phone_normalized = v_entry_phone
               and cp.active = true
          )
          or exists (
            select 1
              from public.crm_appointments a
             where a.care_cycle_id = c.care_cycle_id
               and a.handoff_phone_normalized = v_entry_phone
               and a.status in ('SCHEDULED', 'COMPLETED')
               and pg_catalog.abs(a.scheduled_date_vn - v_entry_date_vn) <= v_policy.handoff_auto_match_days
          )
        )
    )
    select
      (select pg_catalog.count(distinct pc.contact_id)::integer from phone_candidates pc) as contact_count,
      top_pc.*
    into v_match
    from (
      select *
        from phone_candidates
       order by name_match desc,
                project_match desc nulls last,
                has_waiting_conv desc,
                sort_ts desc,
                care_cycle_id asc
       limit 1
    ) top_pc;

    v_contact_count := coalesce(v_match.contact_count, 0);

    if v_contact_count = 1 and not v_is_shared_phone then
      v_cand_cycle_id := v_match.care_cycle_id;
      v_cand_project_id := v_match.target_project_id;
      v_cand_tier := 'TIER2_HANDOFF_PHONE';
      v_cand_status := case
        when v_entry.intake_confirmation_status = 'CONFIRMED' then 'CONFIRMED'
        else 'WAITING_ENTRY'
      end;
      v_cand_close_reason := 'CONVERTED_TIER2';
      v_cand_attach_worker := true;
      v_cand_note := case
        when v_cand_status = 'CONFIRMED' then 'Tier 2 auto-matched by unique handoff phone'
        else 'Tier 2 matched PENDING intake entry by unique handoff phone'
      end;
    elsif v_contact_count >= 1 then
      v_cand_cycle_id := v_match.care_cycle_id;
      v_cand_project_id := v_match.target_project_id;
      v_cand_tier := 'TIER3_MANAGER_RECONCILED';
      v_cand_status := 'PENDING_RECONCILE';
      v_cand_note := case
        when v_is_shared_phone then 'Shared phone detected; requires manager reconciliation'
        else 'Multiple active contacts matched phone; requires manager reconciliation'
      end;
    end if;
  end if;

  -- TIER 3 Fallback: Different phone, matched full_name_folded + project + appointment
  if v_cand_cycle_id is null and v_entry_name_folded is not null and v_entry_name_folded <> '' then
    select
      c.care_cycle_id,
      coalesce(a.target_project_id, c.target_project_id) as target_project_id
    into v_cand_cycle_id, v_cand_project_id
    from public.crm_care_cycles c
    join public.crm_contacts ct
      on ct.contact_id = c.contact_id
    join public.crm_appointments a
      on a.care_cycle_id = c.care_cycle_id
     and a.appointment_kind in ('JOINING', 'INTERVIEW')
     and a.status in ('SCHEDULED', 'COMPLETED')
     and coalesce(a.target_project_id, c.target_project_id) = v_entry.project_id
     and pg_catalog.abs(a.scheduled_date_vn - v_entry_date_vn) <= v_policy.handoff_auto_match_days
    left join public.crm_conversions cv
      on cv.care_cycle_id = c.care_cycle_id
     and cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE')
    where ct.full_name_folded = v_entry_name_folded
      and (c.queue_state = 'ASSIGNED' or cv.conversion_id is not null)
      and coalesce(cv.marketing_owner_app_user_id, c.assigned_app_user_id) is not null
      and greatest(
            coalesce(cv.protection_expires_at, public.crm__internal_cycle_protection_expires_at(c.care_cycle_id)),
            public.crm__internal_cycle_protection_expires_at(c.care_cycle_id)
          ) >= v_entry_ts
    order by (a.appointment_kind = 'JOINING') desc,
             pg_catalog.abs(a.scheduled_date_vn - v_entry_date_vn) asc,
             c.assigned_at asc nulls last,
             c.care_cycle_id asc
    limit 1;

    if v_cand_cycle_id is not null then
      v_cand_tier := 'TIER3_MANAGER_RECONCILED';
      v_cand_status := 'PENDING_RECONCILE';
      v_cand_note := 'Name + project + appointment matched (different phone); requires manager reconciliation';
    end if;
  end if;

  if v_cand_cycle_id is null then
    return;
  end if;

  -- Unified Lock-and-Upsert Tail: (1) crm_care_cycles -> (2) crm_conversions -> (3) conv_entry
  select c.*
    into v_cycle
    from public.crm_care_cycles c
   where c.care_cycle_id = v_cand_cycle_id
   for update;

  if not found then
    return;
  end if;

  select cv.*
    into v_conv
    from public.crm_conversions cv
   where cv.care_cycle_id = v_cand_cycle_id
     and cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE', 'CONFIRMED')
   for update;

  if v_conv.conversion_id is not null and v_conv.status = 'CONFIRMED' then
    return;
  end if;

  v_owner_app_user_id := coalesce(v_conv.marketing_owner_app_user_id, v_cycle.assigned_app_user_id);
  v_owner_person_id := coalesce(v_conv.marketing_owner_person_id, v_cycle.assigned_person_id);
  if v_owner_app_user_id is null then
    return;
  end if;
  if v_conv.conversion_id is null and v_cycle.queue_state <> 'ASSIGNED' then
    return;
  end if;

  v_cycle_protection := public.crm__internal_cycle_protection_expires_at(v_cycle.care_cycle_id);
  v_eff_protection := greatest(coalesce(v_conv.protection_expires_at, v_cycle_protection), v_cycle_protection);
  if v_eff_protection < v_entry_ts then
    return;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(public.crm__internal_lock_key('conv_entry:' || p_entry_id::text));

  if exists (
    select 1
      from public.crm_conversions cx
     where cx.entry_id = p_entry_id
       and cx.status = 'CONFIRMED'
  ) then
    return;
  end if;

  if v_cand_attach_worker and v_root_worker_id is not null then
    update public.crm_contacts ct
       set worker_id = v_root_worker_id,
           version = ct.version + 1
     where ct.contact_id = v_cycle.contact_id
       and ct.worker_id is null
       and not exists (
         select 1 from public.crm_contacts o where o.worker_id = v_root_worker_id
       );
  end if;

  if v_conv.conversion_id is not null then
    update public.crm_conversions cv
       set match_tier = case
             when v_cand_tier = 'TIER2_HANDOFF_PHONE' and cv.match_tier = 'TIER1_WORKER_ID' then 'TIER1_WORKER_ID'
             else v_cand_tier
           end,
           status = v_cand_status,
           protection_expires_at = v_eff_protection,
           worker_id = coalesce(v_root_worker_id, cv.worker_id),
           entry_id = case when v_cand_status = 'CONFIRMED' then p_entry_id else cv.entry_id end,
           candidate_entry_id = case when v_cand_status = 'CONFIRMED' then null else p_entry_id end,
           confirmed_at = case when v_cand_status = 'CONFIRMED' then v_confirm_ts else cv.confirmed_at end,
           match_confidence_note = v_cand_note,
           version = cv.version + 1
     where cv.conversion_id = v_conv.conversion_id;
  else
    insert into public.crm_conversions (
      care_cycle_id, contact_id, marketing_owner_app_user_id, marketing_owner_person_id,
      match_tier, status, protection_expires_at, worker_id,
      entry_id, candidate_entry_id, target_project_id,
      match_confidence_note, confirmed_at
    ) values (
      v_cycle.care_cycle_id, v_cycle.contact_id,
      v_owner_app_user_id, v_owner_person_id,
      v_cand_tier, v_cand_status, v_eff_protection, v_root_worker_id,
      case when v_cand_status = 'CONFIRMED' then p_entry_id else null end,
      case when v_cand_status = 'CONFIRMED' then null else p_entry_id end,
      coalesce(v_cand_project_id, v_cycle.target_project_id, v_entry.project_id),
      v_cand_note,
      case when v_cand_status = 'CONFIRMED' then v_confirm_ts else null end
    );
  end if;

  if v_cand_status = 'CONFIRMED' and v_cycle.queue_state <> 'CLOSED' then
    update public.crm_care_cycles c
       set queue_state = 'CLOSED',
           stage = 'CONVERTED',
           priority_reclaim_due_at = null,
           closed_at = coalesce(c.closed_at, v_confirm_ts),
           close_reason_code = coalesce(c.close_reason_code, v_cand_close_reason),
           version = c.version + 1
     where c.care_cycle_id = v_cycle.care_cycle_id;
  end if;
end;
$function$;

revoke all on function public.crm__internal_sync_entry_conversion(uuid)
  from public, anon, authenticated, service_role;

-- 4C. crm_record_contact_attempt_v1: clear priority_reclaim_due_at when closing cycle
create or replace function public.crm_record_contact_attempt_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_care_cycle_id uuid,
  p_expected_version integer,
  p_channel text,
  p_direction text default 'OUTBOUND',
  p_outcome_code text default 'OTHER',
  p_is_meaningful_two_way boolean default false,
  p_summary_note text default null,
  p_next_action_due_at timestamptz default null,
  p_new_stage text default null,
  p_close_reason_code text default null,
  p_close_note text default null,
  p_mark_do_not_contact boolean default false,
  p_dnc_reason text default null,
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
  v_op text := 'RECORD_CONTACT_ATTEMPT';
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_channel text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_channel, '')));
  v_direction text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_direction, 'OUTBOUND')));
  v_outcome text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_outcome_code, 'OTHER')));
  v_new_stage text := nullif(pg_catalog.upper(pg_catalog.btrim(p_new_stage)), '');
  v_summary text := nullif(pg_catalog.btrim(p_summary_note), '');
  v_close_code text := nullif(pg_catalog.btrim(p_close_reason_code), '');
  v_close_note text := nullif(pg_catalog.btrim(p_close_note), '');
  v_dnc_reason text := nullif(pg_catalog.btrim(p_dnc_reason), '');
  v_mark_dnc boolean := coalesce(p_mark_do_not_contact, false) or v_outcome = 'CONNECTED_DO_NOT_CONTACT';
  v_meaningful boolean := coalesce(p_is_meaningful_two_way, false);
  v_actor_name text;
  v_cycle public.crm_care_cycles%rowtype;
  v_attempt_id uuid;
  v_next_queue_state text;
  v_next_stage text;
  v_hash text;
  v_replayed jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  if p_care_cycle_id is null or p_expected_version is null or p_expected_version < 1 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_channel not in ('CALL', 'ZALO', 'SMS', 'FACEBOOK', 'IN_PERSON', 'OTHER') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_direction not in ('OUTBOUND', 'INBOUND') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_outcome not in (
    'CONNECTED_INTERESTED', 'CONNECTED_CALLBACK', 'CONNECTED_SCHEDULED_INTERVIEW',
    'CONNECTED_SCHEDULED_JOINING', 'CONNECTED_NOT_INTERESTED', 'CONNECTED_DO_NOT_CONTACT',
    'NO_ANSWER', 'BUSY', 'UNREACHABLE', 'WRONG_NUMBER', 'INBOUND_MESSAGE', 'OTHER'
  ) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_new_stage is not null and v_new_stage not in ('NEW', 'CONTACTING', 'INTERVIEW_SCHEDULED', 'WAITING_INTAKE', 'CLOSED_NO_CONVERT') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_summary is not null and pg_catalog.char_length(v_summary) > 2000 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_close_note is not null and pg_catalog.char_length(v_close_note) > 1000 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_dnc_reason is not null and pg_catalog.char_length(v_dnc_reason) > 500 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'care_cycle_id', p_care_cycle_id,
      'expected_version', p_expected_version,
      'channel', v_channel,
      'direction', v_direction,
      'outcome_code', v_outcome,
      'is_meaningful_two_way', v_meaningful,
      'summary_note', v_summary,
      'next_action_due_at', p_next_action_due_at,
      'new_stage', v_new_stage,
      'close_reason_code', v_close_code,
      'close_note', v_close_note,
      'mark_do_not_contact', v_mark_dnc,
      'dnc_reason', v_dnc_reason
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  select c.*
    into v_cycle
    from public.crm_care_cycles c
   where c.care_cycle_id = p_care_cycle_id
   for update;

  if not found then
    raise exception 'CARE_CYCLE_NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_cycle.queue_state = 'CLOSED' then
    raise exception 'CYCLE_ALREADY_CLOSED' using errcode = 'PT409';
  end if;
  if not v_can_manage and v_cycle.assigned_app_user_id is distinct from p_app_user_id then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;
  if v_cycle.version <> p_expected_version then
    raise exception 'VERSION_CONFLICT'
      using errcode = 'PT409',
            detail = pg_catalog.jsonb_build_object('current_version', v_cycle.version)::text;
  end if;

  select u.display_name into v_actor_name
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id;

  insert into public.crm_contact_attempts (
    care_cycle_id, contact_id, actor_app_user_id, actor_display_name,
    channel, direction, outcome_code, is_meaningful_two_way,
    summary_note, next_action_due_at, created_at
  ) values (
    v_cycle.care_cycle_id, v_cycle.contact_id, p_app_user_id, v_actor_name,
    v_channel, v_direction, v_outcome, v_meaningful,
    v_summary, p_next_action_due_at, v_now
  ) returning attempt_id into v_attempt_id;

  if v_mark_dnc then
    update public.crm_contacts ct
       set do_not_contact = true,
           dnc_reason = pg_catalog.left(coalesce(v_dnc_reason, v_summary, 'MARKED_DNC'), 500),
           dnc_marked_at = v_now,
           dnc_marked_by_app_user_id = p_app_user_id,
           version = ct.version + 1
     where ct.contact_id = v_cycle.contact_id;

    v_next_queue_state := 'CLOSED';
    v_next_stage := 'CLOSED_NO_CONVERT';
    v_close_code := coalesce(v_close_code, 'DO_NOT_CONTACT');
    v_close_note := pg_catalog.left(coalesce(v_close_note, v_dnc_reason, v_summary), 1000);
  elsif v_new_stage = 'CLOSED_NO_CONVERT' or v_close_code is not null then
    v_next_queue_state := 'CLOSED';
    v_next_stage := 'CLOSED_NO_CONVERT';
    v_close_code := coalesce(v_close_code, 'CLOSED_BY_AGENT');
  else
    v_next_queue_state := v_cycle.queue_state;
    v_next_stage := coalesce(
      v_new_stage,
      case when v_cycle.stage = 'NEW' then 'CONTACTING' else v_cycle.stage end
    );
  end if;

  update public.crm_care_cycles c
     set queue_state = v_next_queue_state,
         stage = v_next_stage,
         priority_reclaim_due_at = case
           when v_next_queue_state <> 'ASSIGNED' then null
           else c.priority_reclaim_due_at
         end,
         first_attempt_at = coalesce(c.first_attempt_at, v_now),
         last_attempt_at = v_now,
         last_meaningful_touch_at = case
           when v_meaningful then v_now
           else c.last_meaningful_touch_at
         end,
         last_outcome_code = v_outcome,
         has_new_inbound_touch = false,
         next_action_due_at = case
           when v_next_queue_state = 'CLOSED' then null
           else p_next_action_due_at
         end,
         close_reason_code = case
           when v_next_queue_state = 'CLOSED' then v_close_code
           else c.close_reason_code
         end,
         close_note = case
           when v_next_queue_state = 'CLOSED' then v_close_note
           else c.close_note
         end,
         closed_at = case
           when v_next_queue_state = 'CLOSED' then v_now
           else c.closed_at
         end,
         version = c.version + 1
   where c.care_cycle_id = v_cycle.care_cycle_id
   returning * into v_cycle;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'attempt_id', v_attempt_id,
      'care_cycle_id', v_cycle.care_cycle_id,
      'queue_state', v_cycle.queue_state,
      'stage', v_cycle.stage,
      'version', v_cycle.version,
      'do_not_contact', v_mark_dnc
    )
  );
end;
$function$;

revoke all on function public.crm_record_contact_attempt_v1(
  uuid, uuid, uuid, integer, text, text, text, boolean, text, timestamptz, text, text, text, boolean, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_record_contact_attempt_v1(
  uuid, uuid, uuid, integer, text, text, text, boolean, text, timestamptz, text, text, text, boolean, text, text
) to service_role;

-- 4D. crm_resolve_reconcile_conversion_v1: clear priority_reclaim_due_at on CLOSED
create or replace function public.crm_resolve_reconcile_conversion_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_conversion_id uuid,
  p_expected_version integer,
  p_decision text,
  p_reason text,
  p_entry_id uuid default null,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'RESOLVE_RECONCILE';
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_decision text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_decision, '')));
  v_reason text := nullif(pg_catalog.btrim(p_reason), '');
  v_conv public.crm_conversions%rowtype;
  v_lock_cycle_id uuid;
  v_target_entry_id uuid;
  v_entry record;
  v_root_worker_id uuid;
  v_confirm_ts timestamptz;
  v_hash text;
  v_replayed jsonb;
begin
  perform public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'MANAGE');

  if p_conversion_id is null or p_expected_version is null or p_expected_version < 1 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_decision not in ('APPROVE', 'REJECT') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_reason is null or pg_catalog.char_length(v_reason) not between 3 and 1000 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'conversion_id', p_conversion_id,
      'expected_version', p_expected_version,
      'decision', v_decision,
      'reason', v_reason,
      'entry_id', p_entry_id
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  select cv.care_cycle_id
    into v_lock_cycle_id
    from public.crm_conversions cv
   where cv.conversion_id = p_conversion_id;

  if not found then
    raise exception 'CONVERSION_NOT_FOUND' using errcode = 'P0002';
  end if;

  perform 1
    from public.crm_care_cycles c
   where c.care_cycle_id = v_lock_cycle_id
   for update;

  select cv.*
    into v_conv
    from public.crm_conversions cv
   where cv.conversion_id = p_conversion_id
   for update;

  if not found then
    raise exception 'CONVERSION_NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_conv.status <> 'PENDING_RECONCILE' then
    raise exception 'CONVERSION_NOT_PENDING_RECONCILE' using errcode = 'PT409';
  end if;
  if v_conv.version <> p_expected_version then
    raise exception 'VERSION_CONFLICT'
      using errcode = 'PT409',
            detail = pg_catalog.jsonb_build_object('current_version', v_conv.version)::text;
  end if;

  if v_decision = 'REJECT' then
    update public.crm_conversions cv
       set status = 'REJECTED',
           reconciled_by_app_user_id = p_app_user_id,
           reconcile_reason = v_reason,
           reconciled_at = v_now,
           version = cv.version + 1
     where cv.conversion_id = p_conversion_id
     returning * into v_conv;
  else
    v_target_entry_id := coalesce(p_entry_id, v_conv.candidate_entry_id);
    if v_target_entry_id is null then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;

    perform pg_catalog.pg_advisory_xact_lock(public.crm__internal_lock_key('conv_entry:' || v_target_entry_id::text));

    select e.entry_id, e.worker_id, e.intake_confirmation_status, e.intake_confirmed_at,
           e.voided_at, e.deleted_at, s.state as submission_state
      into v_entry
      from public.direct_entries e
      join public.direct_entry_submissions s on s.submission_id = e.submission_id
     where e.entry_id = v_target_entry_id;

    if not found then
      raise exception 'ENTRY_NOT_FOUND' using errcode = 'P0002';
    end if;
    if v_entry.submission_state <> 'SUBMITTED' or v_entry.voided_at is not null or v_entry.deleted_at is not null then
      raise exception 'ENTRY_NOT_ELIGIBLE' using errcode = 'PT409';
    end if;
    if exists (
      select 1 from public.crm_conversions cx
       where cx.entry_id = v_target_entry_id
         and cx.status = 'CONFIRMED'
         and cx.conversion_id <> p_conversion_id
    ) then
      raise exception 'ENTRY_ALREADY_CONFIRMED' using errcode = 'PT409';
    end if;

    v_root_worker_id := public.crm__internal_resolve_root_worker_id(v_entry.worker_id);
    if v_root_worker_id is not null then
      update public.crm_contacts ct
         set worker_id = v_root_worker_id,
             version = ct.version + 1
       where ct.contact_id = v_conv.contact_id
         and ct.worker_id is null
         and not exists (select 1 from public.crm_contacts o where o.worker_id = v_root_worker_id);
    end if;

    if v_entry.intake_confirmation_status = 'CONFIRMED' then
      v_confirm_ts := coalesce(v_entry.intake_confirmed_at, v_now);
      update public.crm_conversions cv
         set match_tier = 'TIER3_MANAGER_RECONCILED',
             status = 'CONFIRMED',
             worker_id = coalesce(v_root_worker_id, cv.worker_id),
             entry_id = v_target_entry_id,
             candidate_entry_id = null,
             reconciled_by_app_user_id = p_app_user_id,
             reconcile_reason = v_reason,
             reconciled_at = v_now,
             confirmed_at = v_confirm_ts,
             version = cv.version + 1
       where cv.conversion_id = p_conversion_id
       returning * into v_conv;

      update public.crm_care_cycles c
         set queue_state = 'CLOSED',
             stage = 'CONVERTED',
             priority_reclaim_due_at = null,
             closed_at = coalesce(c.closed_at, v_confirm_ts),
             close_reason_code = coalesce(c.close_reason_code, 'CONVERTED_TIER3_RECONCILED'),
             version = c.version + 1
       where c.care_cycle_id = v_conv.care_cycle_id
         and c.queue_state <> 'CLOSED';
    else
      update public.crm_conversions cv
         set match_tier = 'TIER3_MANAGER_RECONCILED',
             status = 'WAITING_ENTRY',
             worker_id = coalesce(v_root_worker_id, cv.worker_id),
             candidate_entry_id = v_target_entry_id,
             reconciled_by_app_user_id = p_app_user_id,
             reconcile_reason = v_reason,
             reconciled_at = v_now,
             version = cv.version + 1
       where cv.conversion_id = p_conversion_id
       returning * into v_conv;
    end if;
  end if;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'conversion_id', v_conv.conversion_id,
      'status', v_conv.status,
      'entry_id', v_conv.entry_id,
      'candidate_entry_id', v_conv.candidate_entry_id,
      'care_cycle_id', v_conv.care_cycle_id,
      'version', v_conv.version
    )
  );
end;
$function$;

revoke all on function public.crm_resolve_reconcile_conversion_v1(
  uuid, uuid, uuid, integer, text, text, uuid, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_resolve_reconcile_conversion_v1(
  uuid, uuid, uuid, integer, text, text, uuid, text
) to service_role;

-- 4.5. crm_ingest_webhook_event_v1 (clear priority_reclaim_due_at on all non-ASSIGNED / transfer transitions)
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
  v_extracted_phone text := null;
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
    v_extracted_phone := coalesce(
      public.crm__internal_normalize_phone(p_explicit_phone),
      case when v_sender_kind = 'INBOUND_CUSTOMER' then public.crm__internal_extract_first_vn_phone(v_body_text) else null end
    );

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
      -- Preserve waiting_agent_reply_since, unread_count & HUMAN_TALKING handover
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
    -- Match active unshared owner first (preferring active ASSIGNED cycle in protection window)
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
      -- Lock both contacts in ascending contact_id order
      perform 1
        from public.crm_contacts ct
       where ct.contact_id in (v_old_contact_id, v_target_contact_id)
       order by ct.contact_id asc
       for update;

      -- Lock any open cycles for both contacts in ascending care_cycle_id order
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
        -- Target contact already has an open cycle (e.g., Agent A's protected ASSIGNED or QUEUED)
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
            -- Protection expired: transfer open cycle to the active social-chat agent
            update public.crm_care_cycles c
               set previous_assigned_app_user_id = c.assigned_app_user_id,
                   assigned_app_user_id = v_old_cycle.assigned_app_user_id,
                   assigned_person_id = v_old_cycle.assigned_person_id,
                   assigned_at = v_event_at,
                   assignment_origin = 'INBOX_ASSIGN',
                   priority_reclaim_due_at = null,
                   stage = case when c.stage = 'NEW' then 'CONTACTING' else c.stage end,
                   version = c.version + 1
             where c.care_cycle_id = v_target_cycle.care_cycle_id
             returning * into v_target_cycle;
          elsif (v_old_cycle.care_cycle_id is null or v_old_cycle.queue_state <> 'ASSIGNED')
                and v_prot_expires <= v_now then
            -- Protection expired with no active social-chat agent: requeue rather than revive expired owner
            update public.crm_care_cycles c
               set queue_state = 'QUEUED',
                   stage = 'NEW',
                   previous_assigned_app_user_id = c.assigned_app_user_id,
                   assigned_app_user_id = null,
                   assigned_person_id = null,
                   assigned_at = null,
                   assignment_origin = null,
                   priority_reclaim_due_at = null,
                   version = c.version + 1
             where c.care_cycle_id = v_target_cycle.care_cycle_id
             returning * into v_target_cycle;
          end if;
        elsif v_target_cycle.queue_state = 'QUEUED'
              and v_old_cycle.care_cycle_id is not null
              and v_old_cycle.queue_state = 'ASSIGNED'
              and v_old_cycle.assigned_app_user_id is not null then
          -- Preserve active social-chat agent when merging onto an existing QUEUED cycle
          update public.crm_care_cycles c
             set queue_state = 'ASSIGNED',
                 stage = case when c.stage = 'NEW' then 'CONTACTING' else c.stage end,
                 assigned_app_user_id = v_old_cycle.assigned_app_user_id,
                 assigned_person_id = v_old_cycle.assigned_person_id,
                 assigned_at = v_event_at,
                 assignment_origin = 'INBOX_ASSIGN',
                 priority_reclaim_due_at = null,
                 version = c.version + 1
           where c.care_cycle_id = v_target_cycle.care_cycle_id
           returning * into v_target_cycle;
        end if;

        v_final_cycle := v_target_cycle;
      elsif v_old_cycle.care_cycle_id is not null then
        -- Target contact has no open cycle: close stub cycle cleanly & carry assignment onto target contact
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
          latest_source_channel, latest_source_at,
          target_project_id, target_industrial_park_id, target_brief_id,
          has_new_inbound_touch, reapplied_after_dnc, created_at, updated_at
        ) values (
          v_target_contact_id, v_old_cycle.queue_state, v_old_cycle.stage,
          v_old_cycle.assigned_app_user_id, v_old_cycle.assigned_person_id, v_old_cycle.assigned_at,
          v_old_cycle.first_attempt_at, v_old_cycle.last_attempt_at, v_old_cycle.last_meaningful_touch_at,
          v_old_cycle.last_outcome_code, v_old_cycle.next_action_due_at,
          v_source_channel, greatest(coalesce(v_old_cycle.latest_source_at, v_event_at), v_event_at),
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

  -- Attach extracted phone to final contact if not already attached
  if v_extracted_phone is not null then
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

  -- Care cycle update or open when phone is captured
  if v_final_cycle.care_cycle_id is not null then
    if v_sender_kind = 'INBOUND_CUSTOMER' then
      update public.crm_care_cycles c
         set has_new_inbound_touch = true,
             last_meaningful_touch_at = case
               when c.queue_state = 'ASSIGNED'
                 then greatest(coalesce(c.last_meaningful_touch_at, v_event_at), v_event_at)
               else c.last_meaningful_touch_at
             end,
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
      latest_source_channel, latest_source_at,
      target_project_id, target_industrial_park_id,
      has_new_inbound_touch, reapplied_after_dnc,
      created_at, updated_at
    ) values (
      v_final_contact.contact_id, 'QUEUED', 'NEW',
      v_source_channel, v_event_at,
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
    );
  else
    v_new_turns := coalesce(v_conv.inbound_turn_count, 0);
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

-- 4.6. crm_attach_phone_to_social_contact_v1 (clear priority_reclaim_due_at on all CLOSED / transfer transitions)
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
      -- Close stub cycle on old social contact cleanly and preserve its tags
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
          -- Respect existing owner's active dynamic protection window
          v_reassigned_protected := true;
          update public.crm_care_cycles c
             set has_new_inbound_touch = true,
                 latest_source_channel = v_source_channel,
                 latest_source_at = greatest(coalesce(c.latest_source_at, v_now), v_now),
                 version = c.version + 1
           where c.care_cycle_id = v_owner_cycle.care_cycle_id
           returning * into v_final_cycle;
        elsif v_owner_cycle.assigned_app_user_id <> v_target_owner_user_id and v_prot_expires <= v_now then
          -- Protection expired: transfer open cycle to current conversation owner
          v_target_owner_person_id := public.crm__internal_resolve_active_person_id(v_target_owner_user_id);
          update public.crm_care_cycles c
             set previous_assigned_app_user_id = c.assigned_app_user_id,
                 assigned_app_user_id = v_target_owner_user_id,
                 assigned_person_id = v_target_owner_person_id,
                 assigned_at = v_now,
                 assignment_origin = 'INBOX_ASSIGN',
                 priority_reclaim_due_at = null,
                 stage = case when c.stage = 'NEW' then 'CONTACTING' else c.stage end,
                 latest_source_channel = v_source_channel,
                 latest_source_at = greatest(coalesce(c.latest_source_at, v_now), v_now),
                 version = c.version + 1
           where c.care_cycle_id = v_owner_cycle.care_cycle_id
           returning * into v_final_cycle;
        else
          update public.crm_care_cycles c
             set latest_source_channel = v_source_channel,
                 latest_source_at = greatest(coalesce(c.latest_source_at, v_now), v_now),
                 version = c.version + 1
           where c.care_cycle_id = v_owner_cycle.care_cycle_id
           returning * into v_final_cycle;
        end if;
      else
        -- Owner's cycle is QUEUED -> assign to current conversation owner (or keep QUEUED if manager unassigned)
        v_target_owner_user_id := case
          when v_conv_cycle_found and v_conv_cycle.assigned_app_user_id is not null then v_conv_cycle.assigned_app_user_id
          when not v_can_manage then p_app_user_id
          else null
        end;
        if v_target_owner_user_id is not null then
          v_target_owner_person_id := public.crm__internal_resolve_active_person_id(v_target_owner_user_id);
          update public.crm_care_cycles c
             set queue_state = 'ASSIGNED',
                 stage = case when c.stage = 'NEW' then 'CONTACTING' else c.stage end,
                 assigned_app_user_id = v_target_owner_user_id,
                 assigned_person_id = v_target_owner_person_id,
                 assigned_at = v_now,
                 assignment_origin = 'INBOX_ASSIGN',
                 priority_reclaim_due_at = null,
                 latest_source_channel = v_source_channel,
                 latest_source_at = greatest(coalesce(c.latest_source_at, v_now), v_now),
                 version = c.version + 1
           where c.care_cycle_id = v_owner_cycle.care_cycle_id
           returning * into v_final_cycle;
        else
          update public.crm_care_cycles c
             set latest_source_channel = v_source_channel,
                 latest_source_at = greatest(coalesce(c.latest_source_at, v_now), v_now),
                 version = c.version + 1
           where c.care_cycle_id = v_owner_cycle.care_cycle_id
           returning * into v_final_cycle;
        end if;
      end if;
    elsif v_conv_cycle_found then
      -- Owner has no open cycle: close stub cycle cleanly & open carried cycle on owner contact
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

      insert into public.crm_care_cycles (
        contact_id, queue_state, stage,
        assigned_app_user_id, assigned_person_id, assigned_at,
        first_attempt_at, last_attempt_at, last_meaningful_touch_at,
        last_outcome_code, next_action_due_at,
        latest_source_channel, latest_source_at,
        target_project_id, target_industrial_park_id, target_brief_id,
        has_new_inbound_touch, reapplied_after_dnc, created_at, updated_at
      ) values (
        v_existing_owner_id, v_conv_cycle.queue_state, v_conv_cycle.stage,
        v_conv_cycle.assigned_app_user_id, v_conv_cycle.assigned_person_id, v_conv_cycle.assigned_at,
        v_conv_cycle.first_attempt_at, v_conv_cycle.last_attempt_at, v_conv_cycle.last_meaningful_touch_at,
        v_conv_cycle.last_outcome_code, v_conv_cycle.next_action_due_at,
        v_source_channel, v_now,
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
        latest_source_channel, latest_source_at,
        target_project_id, target_industrial_park_id,
        reapplied_after_dnc, created_at, updated_at
      ) values (
        v_existing_owner_id, 'QUEUED', 'NEW',
        v_source_channel, v_now,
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

    select c.* into v_final_cycle
      from public.crm_care_cycles c
     where c.contact_id = v_conv.contact_id
       and c.queue_state in ('QUEUED', 'ASSIGNED')
     for update;

    if v_is_shared then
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
        latest_source_channel, latest_source_at,
        target_project_id, target_industrial_park_id,
        reapplied_after_dnc, created_at, updated_at
      ) values (
        v_conv.contact_id, 'QUEUED', 'NEW',
        v_source_channel, v_now,
        v_owner_contact.desired_project_id, v_owner_contact.desired_industrial_park_id,
        v_owner_contact.do_not_contact, v_now, v_now
      ) returning * into v_final_cycle;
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

-- =============================================================================
-- SECTION 5: Flow 2A — Offboarding OFF Trigger & Enqueue Priority (X1 days)
-- =============================================================================

-- AFTER INSERT ON direct_entry_employment_status_events WHEN (NEW.status = 'OFF')
-- Strictly read-only on direct_entries / direct_entry_submissions / worker_profiles.
-- Fail-open no-op: NEVER breaks operator OFF recording.
create or replace function public.crm__internal_trg_employment_status_offboarding()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_auth_date date := public.direct_entry_authorization_date();
  v_eval_date date;
  v_rec record;
  v_policy public.crm_policy_settings%rowtype;
  v_phone text;
  v_name text;
  v_name_folded text;
  v_leave_reason_folded text;
  v_has_other_active boolean := false;
  v_has_dnc boolean := false;
  v_has_open boolean := false;
  v_has_recent_closed boolean := false;
  v_priority_user_id uuid;
  v_weighted_user_id uuid;
  v_ingested jsonb;
  v_cycle_id uuid;
  v_cycle public.crm_care_cycles%rowtype;
  v_raw_context jsonb;
begin
  if new.status is distinct from 'OFF' then
    return null;
  end if;

  select
    e.entry_id,
    e.project_id,
    prj.display_name as project_name,
    e.recruiter_id,
    e.intake_confirmation_status,
    e.transfer_activation_pending,
    e.voided_at,
    e.deleted_at,
    s.state as submission_state,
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
  left join public.worker_profiles wp
    on wp.worker_id = public.crm__internal_resolve_root_worker_id(e.worker_id)
  left join public.direct_entry_projects prj
    on prj.project_id = e.project_id
  where e.entry_id = new.entry_id;

  if not found
     or v_rec.submission_state <> 'SUBMITTED'
     or v_rec.voided_at is not null
     or v_rec.deleted_at is not null then
    return null;
  end if;

  v_phone := v_rec.phone_normalized;
  if v_phone is null then
    return null;
  end if;

  if v_rec.display_name is null or v_rec.display_name ~ '[\x00-\x1F\x7F]' then
    return null;
  end if;
  v_name := pg_catalog.regexp_replace(pg_catalog.btrim(v_rec.display_name), '\s+', ' ', 'g');
  if pg_catalog.char_length(v_name) not between 1 and 160 then
    return null;
  end if;
  v_name_folded := public.crm__internal_fold_vietnamese(v_name);

  select p.*
    into v_policy
    from public.crm_policy_settings p
   where p.policy_key = 'DEFAULT';

  if not found then
    return null;
  end if;

  v_leave_reason_folded := public.crm__internal_fold_vietnamese(coalesce(new.leave_reason_text, ''));
  if exists (
    select 1
      from unnest(coalesce(v_policy.excluded_leave_reason_keywords, array[]::text[])) as kw
     where nullif(public.crm__internal_fold_vietnamese(kw), '') is not null
       and v_leave_reason_folded like '%' || public.crm__internal_fold_vietnamese(kw) || '%'
  ) then
    return null;
  end if;

  v_eval_date := greatest(v_auth_date, coalesce(new.effective_date, v_auth_date));

  -- Check if worker has another active ON or PENDING entry (read-only)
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
  select (
    exists (
      select 1 from peer_entries pe
       where pe.intake_confirmation_status = 'PENDING'
          or pe.transfer_activation_pending = true
    )
    or exists (
      select 1
        from peer_entries pe
        cross join lateral (
          select ev.status
            from public.direct_entry_employment_status_events ev
           where ev.entry_id = pe.entry_id
             and ev.effective_date <= v_eval_date
             and not exists (
               select 1 from public.direct_entry_employment_status_events r
                where r.supersedes_event_id = ev.event_id
             )
           order by ev.effective_date desc, ev.version desc, ev.event_id desc
           limit 1
        ) st
       where st.status = 'ON'
    )
  ) into v_has_other_active;

  if v_has_other_active then
    return null;
  end if;

  -- Check DNC, existing open cycle, and recare cooldown (does NOT block on default_offboarding_cooldown_days)
  with matched_contacts as (
    select distinct ct.contact_id, ct.do_not_contact
      from public.crm_contacts ct
      left join public.crm_contact_phones cp
        on cp.contact_id = ct.contact_id
       and cp.active = true
     where (v_rec.root_worker_id is not null and ct.worker_id = v_rec.root_worker_id)
        or (cp.phone_normalized = v_phone and cp.is_shared_phone = false)
        or (cp.phone_normalized = v_phone and cp.is_shared_phone = true and ct.full_name_folded = v_name_folded)
  )
  select
    coalesce(pg_catalog.bool_or(mc.do_not_contact), false),
    exists (
      select 1
        from public.crm_care_cycles c
        join matched_contacts mc2 on mc2.contact_id = c.contact_id
       where c.queue_state in ('QUEUED', 'ASSIGNED')
    ),
    (
      v_policy.recare_cooldown_after_closed_cycle_days > 0
      and exists (
        select 1
          from public.crm_care_cycles c
          join matched_contacts mc2 on mc2.contact_id = c.contact_id
         where c.queue_state = 'CLOSED'
           and c.closed_at is not null
           and c.closed_at > v_now - pg_catalog.make_interval(days => v_policy.recare_cooldown_after_closed_cycle_days)
      )
    )
    into v_has_dnc, v_has_open, v_has_recent_closed
    from matched_contacts mc;

  if v_has_dnc or v_has_open or v_has_recent_closed then
    return null;
  end if;

  v_raw_context := pg_catalog.jsonb_build_object(
    'trigger_source', 'OFFBOARDING_EVENT_TRIGGER',
    'event_id', new.event_id,
    'entry_id', v_rec.entry_id,
    'old_project_id', v_rec.project_id,
    'old_project_name', v_rec.project_name,
    'recruiter_id', v_rec.recruiter_id,
    'leave_date', new.leave_date,
    'leave_reason_text', new.leave_reason_text
  );

  v_priority_user_id := null;
  if v_policy.auto_assign_offboarding_to_recruiter then
    v_priority_user_id := public.crm__internal_resolve_offboarding_priority_recruiter(v_rec.recruiter_id);
  end if;

  v_ingested := public.crm__internal_ingest_lead(
    p_source_channel => 'OFFBOARDING',
    p_idempotency_source_key => 'offboarding_event:' || new.event_id::text,
    p_full_name => v_name,
    p_phone => v_phone,
    p_offboarding_entry_id => v_rec.entry_id,
    p_worker_id => v_rec.root_worker_id,
    p_desired_project_id => v_rec.project_id,
    p_raw_context => v_raw_context,
    p_assign_to_app_user_id => v_priority_user_id,
    p_captured_at => v_now
  );

  v_cycle_id := (v_ingested->>'care_cycle_id')::uuid;

  if (v_ingested->>'dedup_outcome') in ('NEW_CONTACT_AND_CYCLE', 'REUSED_CONTACT_NEW_CYCLE') then
    select c.*
      into v_cycle
      from public.crm_care_cycles c
     where c.care_cycle_id = v_cycle_id
     for update;

    if v_priority_user_id is not null and v_cycle.queue_state = 'ASSIGNED' then
      update public.crm_care_cycles c
         set assignment_origin = 'PRIORITY_OFFBOARDING_RECRUITER',
             priority_reclaim_due_at = v_now + pg_catalog.make_interval(days => v_policy.recruiter_offboarding_priority_days)
       where c.care_cycle_id = v_cycle_id;

      insert into public.crm_assignment_events (
        care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
        actor_app_user_id, reason, metadata, created_at
      ) values (
        v_cycle_id,
        'PRIORITY_AUTO_ASSIGN',
        null,
        v_priority_user_id,
        null,
        'PRIORITY_OFFBOARDING_RECRUITER',
        pg_catalog.jsonb_build_object(
          'event_id', new.event_id,
          'entry_id', v_rec.entry_id,
          'recruiter_id', v_rec.recruiter_id,
          'priority_days', v_policy.recruiter_offboarding_priority_days
        ),
        v_now
      );
    elsif v_cycle.queue_state = 'QUEUED' and v_policy.auto_weighted_dispatch_enabled then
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
               priority_reclaim_due_at = null
         where c.care_cycle_id = v_cycle_id;

        insert into public.crm_assignment_events (
          care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
          actor_app_user_id, reason, metadata, created_at
        ) values (
          v_cycle_id,
          'WEIGHTED_AUTO_ASSIGN',
          null,
          v_weighted_user_id,
          null,
          'OFFBOARDING_FALLBACK_WEIGHTED_DISPATCH',
          pg_catalog.jsonb_build_object(
            'event_id', new.event_id,
            'entry_id', v_rec.entry_id
          ),
          v_now
        );
      end if;
    end if;
  end if;

  return null;
exception
  -- Fail-open guarantee: CRM trigger must NEVER break operator OFF recording
  when others then
    return null;
end;
$function$;

revoke all on function public.crm__internal_trg_employment_status_offboarding()
  from public, anon, authenticated, service_role;

drop trigger if exists crm_direct_entry_employment_status_offboarding_trg
  on public.direct_entry_employment_status_events;
create trigger crm_direct_entry_employment_status_offboarding_trg
  after insert
  on public.direct_entry_employment_status_events
  for each row
  when (new.status = 'OFF')
  execute function public.crm__internal_trg_employment_status_offboarding();

-- Update crm_enqueue_offboarding_candidates_v1 (exact 8-arg signature) with recruiter priority + weighted fallback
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
  v_entry_ids uuid[] := coalesce(
    array(select distinct x from unnest(coalesce(p_entry_ids, array[]::uuid[])) as x where x is not null order by 1 asc),
    array[]::uuid[]
  );
  v_assign_self boolean := coalesce(p_assign_to_self, false);
  v_project_id text := nullif(pg_catalog.btrim(p_target_project_id), '');
  v_entry_id uuid;
  v_rec record;
  v_has_on boolean;
  v_has_pending boolean;
  v_last_off record;
  v_has_dnc boolean;
  v_has_open boolean;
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
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');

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
  if p_campaign_id is not null and not exists (select 1 from public.crm_campaigns cm where cm.campaign_id = p_campaign_id) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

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

    v_priority_user_id := null;
    v_weighted_user_id := null;
    if v_assign_self then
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
      p_desired_project_id => coalesce(v_project_id, v_rec.project_id),
      p_desired_industrial_park_id => p_target_industrial_park_id,
      p_raw_context => pg_catalog.jsonb_build_object(
        'entry_id', v_rec.entry_id,
        'old_project_id', v_rec.project_id,
        'old_project_name', v_rec.project_name,
        'recruiter_id', v_rec.recruiter_id,
        'leave_date', v_last_off.last_off_date,
        'leave_reason_text', v_last_off.leave_reason_text
      ),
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
      if v_assign_self and v_cycle.queue_state = 'ASSIGNED' then
        update public.crm_care_cycles c
           set assignment_origin = 'SELF_CLAIM',
               priority_reclaim_due_at = null
         where c.care_cycle_id = v_cycle_id
         returning * into v_cycle;

        insert into public.crm_assignment_events (
          care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
          actor_app_user_id, reason, metadata, created_at
        ) values (
          v_cycle_id, 'SELF_CLAIM', null, p_app_user_id, p_app_user_id,
          'OFFBOARDING_ENQUEUE_SELF',
          pg_catalog.jsonb_build_object('entry_id', v_rec.entry_id),
          v_now
        );
      elsif not v_assign_self and v_priority_user_id is not null and v_cycle.queue_state = 'ASSIGNED' then
        update public.crm_care_cycles c
           set assignment_origin = 'PRIORITY_OFFBOARDING_RECRUITER',
               priority_reclaim_due_at = v_now + pg_catalog.make_interval(days => v_policy.recruiter_offboarding_priority_days)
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
                 priority_reclaim_due_at = null
           where c.care_cycle_id = v_cycle_id
           returning * into v_cycle;

          insert into public.crm_assignment_events (
            care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
            actor_app_user_id, reason, metadata, created_at
          ) values (
            v_cycle_id, 'WEIGHTED_AUTO_ASSIGN', null, v_weighted_user_id, p_app_user_id,
            'OFFBOARDING_ENQUEUE_WEIGHTED_DISPATCH',
            pg_catalog.jsonb_build_object('entry_id', v_rec.entry_id),
            v_now
          );
        end if;
      end if;
    end if;

    v_enqueued := v_enqueued || pg_catalog.jsonb_build_array(
      v_ingested || pg_catalog.jsonb_build_object(
        'entry_id', v_entry_id,
        'queue_state', v_cycle.queue_state,
        'assigned_app_user_id', v_cycle.assigned_app_user_id,
        'assignment_origin', v_cycle.assignment_origin,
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
-- SECTION 6: Flow 2B — Web Quick-Apply -> Project PM Priority (X2 days)
-- =============================================================================

create or replace function public.recruitment_post_public_portal_apply_v1(
  p_slug_or_code text,
  p_applicant_name text,
  p_applicant_phone text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_idem text;
  v_name text;
  v_phone text;
  v_slug text;
  v_brief_id uuid;
  v_fingerprint text;
  v_existing record;
  v_brief record;
  v_inserted record;
  v_ingested jsonb;
  v_cycle_id uuid;
  v_cycle public.crm_care_cycles%rowtype;
  v_policy public.crm_policy_settings%rowtype;
  v_pm_user_id uuid;
  v_weighted_user_id uuid;
  v_now timestamptz;
begin
  if p_idempotency_key is null then
    raise exception 'APPLICATION_IDEMPOTENCY_INVALID' using errcode = '22023';
  end if;
  v_idem := pg_catalog.btrim(p_idempotency_key);
  if pg_catalog.char_length(v_idem) not between 16 and 128
     or v_idem !~ '^[A-Za-z0-9._:-]+$' then
    raise exception 'APPLICATION_IDEMPOTENCY_INVALID' using errcode = '22023';
  end if;

  if p_applicant_name is null or p_applicant_name ~ '[\x00-\x1F\x7F]' then
    raise exception 'APPLICATION_INPUT_INVALID' using errcode = '22023';
  end if;
  v_name := pg_catalog.regexp_replace(pg_catalog.btrim(p_applicant_name), ' {2,}', ' ', 'g');
  if pg_catalog.char_length(v_name) not between 2 and 120 then
    raise exception 'APPLICATION_INPUT_INVALID' using errcode = '22023';
  end if;

  if p_applicant_phone is null or p_applicant_phone ~ '[\x00-\x1F\x7F]' then
    raise exception 'APPLICATION_INPUT_INVALID' using errcode = '22023';
  end if;
  v_phone := pg_catalog.regexp_replace(pg_catalog.btrim(p_applicant_phone), '[\s.-]+', '', 'g');
  if v_phone ~ '^\+84' then
    v_phone := '0' || pg_catalog.substr(v_phone, 4);
  elsif v_phone ~ '^84[0-9]{8,10}$' then
    v_phone := '0' || pg_catalog.substr(v_phone, 3);
  end if;
  if v_phone !~ '^0[0-9]{9,10}$' then
    raise exception 'APPLICATION_INPUT_INVALID' using errcode = '22023';
  end if;

  v_slug := pg_catalog.lower(pg_catalog.btrim(coalesce(p_slug_or_code, '')));
  if v_slug = '' then
    raise exception 'APPLICATION_JOB_UNAVAILABLE' using errcode = 'P0002';
  end if;

  select sa.brief_id
    into v_brief_id
    from public.recruitment_project_brief_slug_aliases sa
   where sa.alias_slug = v_slug;

  if v_brief_id is null
     and v_slug ~ '^(bi-)?[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' then
    v_brief_id := pg_catalog.regexp_replace(v_slug, '^bi-', '')::uuid;
  end if;

  if v_brief_id is null then
    raise exception 'APPLICATION_JOB_UNAVAILABLE' using errcode = 'P0002';
  end if;

  v_fingerprint := pg_catalog.encode(
    pg_catalog.sha256(
      pg_catalog.convert_to(
        v_brief_id::text || '|' || pg_catalog.lower(v_name) || '|' || v_phone,
        'UTF8'
      )
    ),
    'hex'
  );

  select a.application_id, a.request_fingerprint, a.submitted_at
    into v_existing
    from public.recruitment_job_applications a
   where a.idempotency_key = v_idem;

  if found then
    if v_existing.request_fingerprint <> v_fingerprint then
      raise exception 'APPLICATION_IDEMPOTENCY_CONFLICT' using errcode = 'PT409';
    end if;
    return pg_catalog.jsonb_build_object(
      'status', 'ACCEPTED',
      'application_id', v_existing.application_id,
      'submitted_at', pg_catalog.to_char(v_existing.submitted_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'idempotent_replay', true
    );
  end if;

  select b.status, b.created_by_app_user_id, b.project_id, b.industrial_park_id, ip.province_id
    into v_brief
    from public.recruitment_project_briefs b
    join public.industrial_parks ip
      on ip.industrial_park_id = b.industrial_park_id
   where b.brief_id = v_brief_id
     for share of b;

  if not found or v_brief.status <> 'PUBLISHED' then
    raise exception 'APPLICATION_JOB_UNAVAILABLE' using errcode = 'P0002';
  end if;

  -- Mark read_at = now() immediately so publisher personal bell is silenced
  insert into public.recruitment_job_applications (
    brief_id,
    recipient_app_user_id,
    applicant_name,
    applicant_phone,
    idempotency_key,
    request_fingerprint,
    read_at
  )
  values (
    v_brief_id,
    v_brief.created_by_app_user_id,
    v_name,
    v_phone,
    v_idem,
    v_fingerprint,
    now()
  )
  on conflict (idempotency_key) do nothing
  returning application_id, submitted_at
  into v_inserted;

  if found then
    v_now := coalesce(v_inserted.submitted_at, pg_catalog.clock_timestamp());

    v_ingested := public.crm__internal_ingest_lead(
      p_source_channel => 'WEB_PORTAL',
      p_idempotency_source_key => 'web_apply:' || v_inserted.application_id::text,
      p_full_name => v_name,
      p_phone => v_phone,
      p_brief_id => v_brief_id,
      p_application_id => v_inserted.application_id,
      p_desired_project_id => v_brief.project_id,
      p_desired_industrial_park_id => v_brief.industrial_park_id,
      p_desired_province_id => v_brief.province_id,
      p_captured_at => v_now
    );

    -- If protected existing ASSIGNED cycle -> keep owner & has_new_inbound_touch = true.
    -- Otherwise (new cycle, existing QUEUED, or expired requeued -> QUEUED): route to PM priority or weighted dispatch.
    if (v_ingested->>'queue_state') = 'QUEUED' then
      v_cycle_id := (v_ingested->>'care_cycle_id')::uuid;
      select c.*
        into v_cycle
        from public.crm_care_cycles c
       where c.care_cycle_id = v_cycle_id
       for update;

      if found and v_cycle.queue_state = 'QUEUED' then
        select p.* into v_policy from public.crm_policy_settings p where p.policy_key = 'DEFAULT';

        v_pm_user_id := null;
        if v_policy.auto_assign_web_lead_to_pm then
          v_pm_user_id := public.crm__internal_resolve_web_lead_priority_pm(
            v_brief.project_id,
            v_brief.created_by_app_user_id
          );
        end if;

        if v_pm_user_id is not null then
          update public.crm_care_cycles c
             set queue_state = 'ASSIGNED',
                 assigned_app_user_id = v_pm_user_id,
                 assigned_person_id = public.crm__internal_resolve_active_person_id(v_pm_user_id),
                 assigned_at = v_now,
                 assignment_origin = 'PRIORITY_WEB_PROJECT_PM',
                 priority_reclaim_due_at = v_now + pg_catalog.make_interval(days => v_policy.web_lead_pm_priority_days),
                 version = case
                   when (v_ingested->>'dedup_outcome') in ('NEW_CONTACT_AND_CYCLE', 'REUSED_CONTACT_NEW_CYCLE')
                     then c.version
                   else c.version + 1
                 end
           where c.care_cycle_id = v_cycle_id;

          insert into public.crm_assignment_events (
            care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
            actor_app_user_id, reason, metadata, created_at
          ) values (
            v_cycle_id,
            'PRIORITY_AUTO_ASSIGN',
            null,
            v_pm_user_id,
            null,
            'PRIORITY_WEB_PROJECT_PM',
            pg_catalog.jsonb_build_object(
              'project_id', v_brief.project_id,
              'brief_id', v_brief_id,
              'application_id', v_inserted.application_id,
              'priority_days', v_policy.web_lead_pm_priority_days
            ),
            v_now
          );
        elsif v_policy.auto_weighted_dispatch_enabled then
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
                   version = case
                     when (v_ingested->>'dedup_outcome') in ('NEW_CONTACT_AND_CYCLE', 'REUSED_CONTACT_NEW_CYCLE')
                       then c.version
                     else c.version + 1
                   end
             where c.care_cycle_id = v_cycle_id;

            insert into public.crm_assignment_events (
              care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
              actor_app_user_id, reason, metadata, created_at
            ) values (
              v_cycle_id,
              'WEIGHTED_AUTO_ASSIGN',
              null,
              v_weighted_user_id,
              null,
              'WEB_LEAD_FALLBACK_WEIGHTED_DISPATCH',
              pg_catalog.jsonb_build_object(
                'project_id', v_brief.project_id,
                'brief_id', v_brief_id,
                'application_id', v_inserted.application_id
              ),
              v_now
            );
          end if;
        end if;
      end if;
    end if;

    return pg_catalog.jsonb_build_object(
      'status', 'ACCEPTED',
      'application_id', v_inserted.application_id,
      'submitted_at', pg_catalog.to_char(v_inserted.submitted_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'idempotent_replay', false
    );
  end if;

  select a.application_id, a.request_fingerprint, a.submitted_at
    into strict v_existing
    from public.recruitment_job_applications a
   where a.idempotency_key = v_idem;

  if v_existing.request_fingerprint <> v_fingerprint then
    raise exception 'APPLICATION_IDEMPOTENCY_CONFLICT' using errcode = 'PT409';
  end if;

  return pg_catalog.jsonb_build_object(
    'status', 'ACCEPTED',
    'application_id', v_existing.application_id,
    'submitted_at', pg_catalog.to_char(v_existing.submitted_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'idempotent_replay', true
  );
end;
$$;

revoke all on function public.recruitment_post_public_portal_apply_v1(text, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.recruitment_post_public_portal_apply_v1(text, text, text, text)
  to service_role;

-- =============================================================================
-- SECTION 7: Reclaim, Release, Anti-Self-Reclaim, Dispatch & Assignment RPCs
-- =============================================================================

-- 7.1. crm_reclaim_expired_priority_cycles_internal_v1 (server/cron internal sweep)
create or replace function public.crm_reclaim_expired_priority_cycles_internal_v1(
  p_limit integer default 200
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_policy public.crm_policy_settings%rowtype;
  v_cycle public.crm_care_cycles%rowtype;
  v_prev_owner_id uuid;
  v_reason text;
  v_picked_user_id uuid;
  v_reclaimed_ids uuid[] := array[]::uuid[];
  v_dispatched jsonb := '[]'::jsonb;
begin
  if p_limit is null or p_limit not between 1 and 1000 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  select p.* into v_policy from public.crm_policy_settings p where p.policy_key = 'DEFAULT';

  for v_cycle in
    select c.*
      from public.crm_care_cycles c
     where c.queue_state = 'ASSIGNED'
       and c.priority_reclaim_due_at is not null
       and c.priority_reclaim_due_at <= v_now
       and c.stage <> 'CONVERTED'
       and not exists (
         select 1
           from public.crm_conversions cv
          where cv.care_cycle_id = c.care_cycle_id
            and cv.status in ('CONFIRMED', 'WAITING_ENTRY')
       )
     order by c.priority_reclaim_due_at asc, c.care_cycle_id asc
     limit p_limit
     for update skip locked
  loop
    v_prev_owner_id := v_cycle.assigned_app_user_id;
    v_reason := pg_catalog.left(
      'PRIORITY_WINDOW_EXPIRED:' || coalesce(v_cycle.assignment_origin, 'PRIORITY'),
      500
    );

    update public.crm_care_cycles c
       set queue_state = 'QUEUED',
           previous_assigned_app_user_id = v_prev_owner_id,
           assigned_app_user_id = null,
           assigned_person_id = null,
           assigned_at = null,
           assignment_origin = null,
           priority_reclaim_due_at = null,
           last_reclaim_reason = v_reason,
           reclaimed_to_pool_count = c.reclaimed_to_pool_count + 1,
           version = c.version + 1
     where c.care_cycle_id = v_cycle.care_cycle_id;

    insert into public.crm_assignment_events (
      care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
      actor_app_user_id, reason, metadata, created_at
    ) values (
      v_cycle.care_cycle_id,
      'RECLAIM_PRIORITY_EXPIRED',
      v_prev_owner_id,
      null,
      null,
      v_reason,
      pg_catalog.jsonb_build_object(
        'previous_assignment_origin', v_cycle.assignment_origin,
        'priority_reclaim_due_at', public.crm__internal_iso_utc(v_cycle.priority_reclaim_due_at)
      ),
      v_now
    );

    v_reclaimed_ids := array_append(v_reclaimed_ids, v_cycle.care_cycle_id);

    if v_policy.auto_weighted_dispatch_enabled then
      v_picked_user_id := public.crm__internal_pick_weighted_agent(v_prev_owner_id, null, '{}'::jsonb);
      if v_picked_user_id is not null and v_picked_user_id is distinct from v_prev_owner_id then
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
          null,
          'POST_PRIORITY_RECLAIM_WEIGHTED_DISPATCH',
          pg_catalog.jsonb_build_object('excluded_previous_app_user_id', v_prev_owner_id),
          v_now
        );

        v_dispatched := v_dispatched || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'care_cycle_id', v_cycle.care_cycle_id,
            'from_app_user_id', v_prev_owner_id,
            'assigned_app_user_id', v_picked_user_id
          )
        );
      end if;
    end if;
  end loop;

  return pg_catalog.jsonb_build_object(
    'reclaimed_count', coalesce(pg_catalog.array_length(v_reclaimed_ids, 1), 0),
    'dispatched_count', pg_catalog.jsonb_array_length(v_dispatched),
    'reclaimed_cycle_ids', pg_catalog.to_jsonb(v_reclaimed_ids),
    'assignments', v_dispatched
  );
end;
$function$;

revoke all on function public.crm_reclaim_expired_priority_cycles_internal_v1(integer)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_reclaim_expired_priority_cycles_internal_v1(integer)
  to service_role;

-- 7.2. Extend crm_assign_or_claim_cycles_v1 (exact 8-arg signature!)
create or replace function public.crm_assign_or_claim_cycles_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_action text,
  p_care_cycle_ids uuid[] default null,
  p_target_app_user_id uuid default null,
  p_claim_count integer default null,
  p_reason text default null,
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
  v_can_self_claim boolean;
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'ASSIGN_OR_CLAIM_CYCLES';
  v_action text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_action, '')));
  v_reason text := nullif(pg_catalog.btrim(p_reason), '');
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_claim_count integer := coalesce(p_claim_count, 1);
  v_dispatch_limit integer := coalesce(p_claim_count, 50);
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
  v_affected uuid[] := array[]::uuid[];
  v_skipped uuid[] := array[]::uuid[];
  v_assignments jsonb := '[]'::jsonb;
  v_dispatched_count integer := 0;
  v_locked_count integer := 0;
  v_batch_map jsonb := '{}'::jsonb;
  v_plan_cycle_ids uuid[] := array[]::uuid[];
  v_plan_user_ids uuid[] := array[]::uuid[];
  v_unassigned_ids uuid[] := array[]::uuid[];
  v_idx integer;
  v_plan_cycle_id uuid;
  v_plan_user_id uuid;
  v_reclaim_reason text;
  v_is_priority_expired boolean;
  v_hash text;
  v_replayed jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);
  v_can_self_claim := coalesce((v_access->>'can_self_claim_queue')::boolean, false);

  if v_action not in ('CLAIM', 'ASSIGN', 'REASSIGN', 'RECLAIM_EXPIRED', 'RELEASE_TO_QUEUE', 'AUTO_DISPATCH_WEIGHTED') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_reason is not null and pg_catalog.char_length(v_reason) > 500 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if v_action = 'CLAIM' then
    if not v_can_self_claim then
      raise exception 'CRM_SELF_CLAIM_DISABLED' using errcode = 'PT403';
    end if;
    if v_req_count = 0 and v_claim_count not between 1 and 20 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
    if v_req_count > 50 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
    v_target_user_id := p_app_user_id;
  elsif v_action in ('ASSIGN', 'REASSIGN') then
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
  elsif v_action = 'AUTO_DISPATCH_WEIGHTED' then
    if not v_can_manage then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
    if v_req_count > 200 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
    if v_req_count = 0 and v_dispatch_limit not between 1 and 500 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
  else
    -- RECLAIM_EXPIRED
    if not v_can_manage then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'action', v_action,
      'care_cycle_ids', pg_catalog.to_jsonb(v_req_ids),
      'target_app_user_id', v_target_user_id,
      'claim_count', case
        when v_action = 'AUTO_DISPATCH_WEIGHTED' then v_dispatch_limit
        else v_claim_count
      end,
      'reason', v_reason
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  if v_target_user_id is not null then
    v_target_person_id := public.crm__internal_resolve_active_person_id(v_target_user_id);
  end if;

  if v_action = 'CLAIM' then
    if v_req_count > 0 then
      if not v_can_manage and exists (
        select 1
          from public.crm_care_cycles c
         where c.care_cycle_id = any(v_req_ids)
           and c.queue_state = 'QUEUED'
           and c.previous_assigned_app_user_id = p_app_user_id
      ) then
        raise exception 'CRM_SELF_RECLAIM_FORBIDDEN' using errcode = 'PT403';
      end if;

      for v_cycle in
        select c.*
          from public.crm_care_cycles c
         where c.care_cycle_id = any(v_req_ids)
           and c.queue_state = 'QUEUED'
         order by c.care_cycle_id asc
         for update skip locked
      loop
        if not v_can_manage and v_cycle.previous_assigned_app_user_id = p_app_user_id then
          raise exception 'CRM_SELF_RECLAIM_FORBIDDEN' using errcode = 'PT403';
        end if;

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
           and (v_can_manage or c.previous_assigned_app_user_id is distinct from p_app_user_id)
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
    for v_cycle in
      select c.*
        from public.crm_care_cycles c
       where c.care_cycle_id = any(v_req_ids)
         and c.queue_state = 'QUEUED'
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
        actor_app_user_id, reason, created_at
      ) values (
        v_cycle.care_cycle_id, 'MANUAL_ASSIGN', null, v_target_user_id,
        p_app_user_id, v_reason, v_now
      );

      v_affected := array_append(v_affected, v_cycle.care_cycle_id);
    end loop;

    v_skipped := coalesce(
      array(select x from unnest(v_req_ids) as x where not (x = any(v_affected)) order by 1 asc),
      array[]::uuid[]
    );

  elsif v_action = 'REASSIGN' then
    for v_cycle in
      select c.*
        from public.crm_care_cycles c
       where c.care_cycle_id = any(v_req_ids)
         and c.queue_state in ('QUEUED', 'ASSIGNED')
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

      if v_cycle.queue_state <> 'ASSIGNED' then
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

      if v_policy.auto_weighted_dispatch_enabled then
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

  elsif v_action = 'AUTO_DISPATCH_WEIGHTED' then
    -- Plan phase with incremental batch_map so weighted distribution stays accurate across large batches
    if v_req_count > 0 then
      for v_cycle in
        select c.*
          from public.crm_care_cycles c
         where c.care_cycle_id = any(v_req_ids)
           and c.queue_state = 'QUEUED'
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
         where c.queue_state = 'QUEUED'
         order by c.reapplied_after_dnc desc,
                  c.latest_source_at asc nulls last,
                  c.created_at asc,
                  c.care_cycle_id asc
         limit v_dispatch_limit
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

  else
    -- RECLAIM_EXPIRED: handles BOTH priority-expired AND unworked/protection-expired cycles
    select p.* into v_policy from public.crm_policy_settings p where p.policy_key = 'DEFAULT';

    for v_cycle in
      select c.*
        from public.crm_care_cycles c
       where c.queue_state = 'ASSIGNED'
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

      if v_is_priority_expired and v_policy.auto_weighted_dispatch_enabled then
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
      'assignments', v_assignments
    )
  );
end;
$function$;

revoke all on function public.crm_assign_or_claim_cycles_v1(
  uuid, uuid, text, uuid[], uuid, integer, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_assign_or_claim_cycles_v1(
  uuid, uuid, text, uuid[], uuid, integer, text, text
) to service_role;

-- 7.3. Update crm_create_manual_lead_v1 (exact 16-arg signature) to stamp assignment_origin = 'MANUAL_CREATE'
create or replace function public.crm_create_manual_lead_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_full_name text,
  p_phone text,
  p_source_channel text default 'MANUAL',
  p_campaign_id uuid default null,
  p_desired_project_id text default null,
  p_desired_industrial_park_id uuid default null,
  p_desired_province_id uuid default null,
  p_area_text text default null,
  p_demand_note text default null,
  p_birth_year integer default null,
  p_gender text default null,
  p_assign_to_self boolean default true,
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
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'CREATE_MANUAL_LEAD';
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_channel text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_source_channel, 'MANUAL')));
  v_phone text := public.crm__internal_normalize_phone(p_phone);
  v_name text := pg_catalog.regexp_replace(pg_catalog.btrim(coalesce(p_full_name, '')), '\s+', ' ', 'g');
  v_project_id text := nullif(pg_catalog.btrim(p_desired_project_id), '');
  v_area text := nullif(pg_catalog.btrim(p_area_text), '');
  v_note text := nullif(pg_catalog.btrim(p_demand_note), '');
  v_gender text := nullif(pg_catalog.btrim(p_gender), '');
  v_assign_self boolean := coalesce(p_assign_to_self, true);
  v_hash text;
  v_replayed jsonb;
  v_ingested jsonb;
  v_cycle_id uuid;
begin
  perform public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');

  if v_channel not in ('MANUAL', 'ZALO_OA', 'FACEBOOK', 'OTHER') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_phone is null or pg_catalog.char_length(v_name) not between 1 and 160 or coalesce(p_full_name, '') ~ '[\x00-\x1F\x7F]' then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_birth_year is not null and p_birth_year not between 1940 and 2020 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_area is not null and pg_catalog.char_length(v_area) > 200 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_note is not null and pg_catalog.char_length(v_note) > 1000 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_gender is not null and pg_catalog.char_length(v_gender) > 32 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_campaign_id is not null and not exists (select 1 from public.crm_campaigns cm where cm.campaign_id = p_campaign_id) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_project_id is not null and not exists (select 1 from public.direct_entry_projects p where p.project_id = v_project_id) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_desired_industrial_park_id is not null and not exists (select 1 from public.industrial_parks ip where ip.industrial_park_id = p_desired_industrial_park_id) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_desired_province_id is not null and not exists (select 1 from public.administrative_provinces pr where pr.province_id = p_desired_province_id) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'full_name', v_name,
      'phone', v_phone,
      'source_channel', v_channel,
      'campaign_id', p_campaign_id,
      'desired_project_id', v_project_id,
      'desired_industrial_park_id', p_desired_industrial_park_id,
      'desired_province_id', p_desired_province_id,
      'area_text', nullif(pg_catalog.btrim(p_area_text), ''),
      'demand_note', nullif(pg_catalog.btrim(p_demand_note), ''),
      'birth_year', p_birth_year,
      'gender', nullif(pg_catalog.btrim(p_gender), ''),
      'assign_to_self', v_assign_self,
      'is_shared_phone', coalesce(p_is_shared_phone, false)
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  v_ingested := public.crm__internal_ingest_lead(
    p_source_channel => v_channel,
    p_idempotency_source_key => 'manual:' || p_app_user_id::text || ':' || pg_catalog.btrim(p_idempotency_key),
    p_full_name => v_name,
    p_phone => v_phone,
    p_campaign_id => p_campaign_id,
    p_desired_project_id => v_project_id,
    p_desired_industrial_park_id => p_desired_industrial_park_id,
    p_desired_province_id => p_desired_province_id,
    p_area_text => p_area_text,
    p_demand_note => p_demand_note,
    p_birth_year => p_birth_year,
    p_gender => p_gender,
    p_created_by_app_user_id => p_app_user_id,
    p_assign_to_app_user_id => case when v_assign_self then p_app_user_id else null end,
    p_is_shared_phone => coalesce(p_is_shared_phone, false),
    p_captured_at => v_now
  );

  if v_assign_self
     and (v_ingested->>'dedup_outcome') in ('NEW_CONTACT_AND_CYCLE', 'REUSED_CONTACT_NEW_CYCLE')
     and (v_ingested->>'queue_state') = 'ASSIGNED' then
    v_cycle_id := (v_ingested->>'care_cycle_id')::uuid;

    update public.crm_care_cycles c
       set assignment_origin = 'MANUAL_CREATE',
           priority_reclaim_due_at = null
     where c.care_cycle_id = v_cycle_id;

    insert into public.crm_assignment_events (
      care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
      actor_app_user_id, reason, created_at
    ) values (
      v_cycle_id, 'MANUAL_CREATE', null, p_app_user_id,
      p_app_user_id, 'MANUAL_LEAD_CREATE', v_now
    );
  end if;

  return public.crm__internal_idem_save(v_scope, v_op, p_idempotency_key, v_hash, v_ingested);
end;
$function$;

revoke all on function public.crm_create_manual_lead_v1(
  uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, text, integer, text, boolean, boolean, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_create_manual_lead_v1(
  uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, text, integer, text, boolean, boolean, text
) to service_role;

-- 7.4. Update crm_assign_or_claim_conversation_v1 (exact 7-arg signature): anti-self-reclaim + INBOX_ASSIGN
create or replace function public.crm_assign_or_claim_conversation_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_action text,
  p_conversation_id uuid default null,
  p_target_app_user_id uuid default null,
  p_reason text default null,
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
  v_can_self_claim boolean;
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'ASSIGN_OR_CLAIM_CONVERSATION';
  v_action text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_action, '')));
  v_reason text := nullif(pg_catalog.btrim(p_reason), '');
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_target_user_id uuid;
  v_target_person_id uuid;
  v_target_display_name text;
  v_old_owner_id uuid := null;
  v_hash text;
  v_replayed jsonb;
  v_conv public.crm_conversations%rowtype;
  v_contact public.crm_contacts%rowtype;
  v_cycle public.crm_care_cycles%rowtype;
  v_channel_kind text;
  v_source_channel text;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);
  v_can_self_claim := coalesce((v_access->>'can_self_claim_queue')::boolean, false);

  if v_action not in ('CLAIM', 'ASSIGN', 'REASSIGN') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if v_action = 'CLAIM' then
    if not v_can_self_claim then
      raise exception 'CRM_SELF_CLAIM_DISABLED' using errcode = 'PT403';
    end if;
    v_target_user_id := p_app_user_id;
  else
    if not v_can_manage then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
    if p_conversation_id is null or p_target_app_user_id is null then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
    if not exists (
      select 1 from public.direct_entry_app_users u
       where u.app_user_id = p_target_app_user_id and u.enabled = true
    ) or public.direct_entry_authz__internal_is_external_account(p_target_app_user_id) then
      raise exception 'CRM_TARGET_USER_INVALID' using errcode = 'PT400';
    end if;
    v_target_user_id := p_target_app_user_id;
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'action', v_action,
      'conversation_id', p_conversation_id,
      'target_app_user_id', v_target_user_id,
      'reason', v_reason
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  v_target_person_id := public.crm__internal_resolve_active_person_id(v_target_user_id);
  select u.display_name into v_target_display_name
    from public.direct_entry_app_users u
   where u.app_user_id = v_target_user_id;

  -- Canonical lock order: (3) crm_conversations -> (4) crm_contacts -> (5) crm_care_cycles
  if v_action = 'CLAIM' then
    if p_conversation_id is not null then
      select cv.*
        into v_conv
        from public.crm_conversations cv
       where cv.conversation_id = p_conversation_id
       for update skip locked;

      if not found then
        if not exists (select 1 from public.crm_conversations x where x.conversation_id = p_conversation_id) then
          raise exception 'CONVERSATION_NOT_FOUND' using errcode = 'P0002';
        end if;
        raise exception 'CONVERSATION_ALREADY_CLAIMED' using errcode = 'PT409';
      end if;
    else
      select cv.*
        into v_conv
        from public.crm_conversations cv
       where not exists (
               select 1 from public.crm_care_cycles oc
                where oc.contact_id = cv.contact_id
                  and oc.queue_state = 'ASSIGNED'
             )
         and (
               v_can_manage
               or not exists (
                 select 1 from public.crm_care_cycles oc
                  where oc.contact_id = cv.contact_id
                    and oc.queue_state = 'QUEUED'
                    and oc.previous_assigned_app_user_id = p_app_user_id
               )
             )
         and (
               cv.needs_human_attention = true
               or exists (
                 select 1 from public.crm_care_cycles oc
                  where oc.contact_id = cv.contact_id
                    and oc.queue_state = 'QUEUED'
               )
             )
       order by cv.needs_human_attention desc,
                (cv.waiting_agent_reply_since is not null) desc,
                cv.waiting_agent_reply_since asc nulls last,
                cv.last_message_at asc,
                cv.conversation_id asc
       limit 1
       for update of cv skip locked;

      if not found then
        return public.crm__internal_idem_save(
          v_scope, v_op, p_idempotency_key, v_hash,
          pg_catalog.jsonb_build_object(
            'claimed', false,
            'action', v_action,
            'conversation_id', null,
            'care_cycle_id', null
          )
        );
      end if;
    end if;
  else
    select cv.*
      into v_conv
      from public.crm_conversations cv
     where cv.conversation_id = p_conversation_id
     for update;

    if not found then
      raise exception 'CONVERSATION_NOT_FOUND' using errcode = 'P0002';
    end if;
  end if;

  select ct.*
    into v_contact
    from public.crm_contacts ct
   where ct.contact_id = v_conv.contact_id
   for update;

  select ca.channel_kind
    into v_channel_kind
    from public.crm_channel_accounts ca
   where ca.channel_account_id = v_conv.channel_account_id;

  v_source_channel := case when v_channel_kind = 'ZALO_OA' then 'ZALO_OA' else 'FACEBOOK' end;

  select c.*
    into v_cycle
    from public.crm_care_cycles c
   where c.contact_id = v_conv.contact_id
     and c.queue_state in ('QUEUED', 'ASSIGNED')
   for update;

  if found then
    if v_cycle.queue_state = 'ASSIGNED'
       and v_cycle.assigned_app_user_id <> v_target_user_id
       and v_action in ('CLAIM', 'ASSIGN') then
      raise exception 'CONVERSATION_ALREADY_ASSIGNED' using errcode = 'PT409';
    end if;

    if v_action = 'CLAIM'
       and not v_can_manage
       and v_cycle.queue_state = 'QUEUED'
       and v_cycle.previous_assigned_app_user_id = p_app_user_id then
      raise exception 'CRM_SELF_RECLAIM_FORBIDDEN' using errcode = 'PT403';
    end if;

    v_old_owner_id := v_cycle.assigned_app_user_id;

    update public.crm_care_cycles c
       set queue_state = 'ASSIGNED',
           stage = case when c.stage = 'NEW' then 'CONTACTING' else c.stage end,
           previous_assigned_app_user_id = case
             when v_old_owner_id is not null and v_old_owner_id is distinct from v_target_user_id
               then v_old_owner_id
             else c.previous_assigned_app_user_id
           end,
           assigned_app_user_id = v_target_user_id,
           assigned_person_id = v_target_person_id,
           assigned_at = v_now,
           assignment_origin = 'INBOX_ASSIGN',
           priority_reclaim_due_at = null,
           version = c.version + 1
     where c.care_cycle_id = v_cycle.care_cycle_id
     returning * into v_cycle;
  else
    insert into public.crm_care_cycles (
      contact_id, queue_state, stage,
      assigned_app_user_id, assigned_person_id, assigned_at,
      assignment_origin, priority_reclaim_due_at,
      latest_source_channel, latest_source_at,
      target_project_id, target_industrial_park_id,
      has_new_inbound_touch, reapplied_after_dnc,
      created_at, updated_at
    ) values (
      v_conv.contact_id, 'ASSIGNED', 'CONTACTING',
      v_target_user_id, v_target_person_id, v_now,
      'INBOX_ASSIGN', null,
      v_source_channel, coalesce(v_conv.last_customer_message_at, v_now),
      v_contact.desired_project_id, v_contact.desired_industrial_park_id,
      (v_conv.waiting_agent_reply_since is not null), v_contact.do_not_contact,
      v_now, v_now
    ) returning * into v_cycle;

    insert into public.crm_lead_sources (
      contact_id, care_cycle_id, source_channel, idempotency_source_key,
      external_ref, raw_context, captured_at, created_by_app_user_id
    ) values (
      v_conv.contact_id,
      v_cycle.care_cycle_id,
      v_source_channel,
      'inbox_assign:' || v_conv.conversation_id::text || ':' || v_cycle.care_cycle_id::text,
      pg_catalog.left(v_conv.external_user_id, 160),
      pg_catalog.jsonb_build_object(
        'channel_account_id', v_conv.channel_account_id,
        'conversation_id', v_conv.conversation_id,
        'has_phone', v_conv.has_phone
      ),
      v_now,
      p_app_user_id
    ) on conflict (idempotency_source_key) do nothing;
  end if;

  insert into public.crm_assignment_events (
    care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
    actor_app_user_id, reason, metadata, created_at
  ) values (
    v_cycle.care_cycle_id,
    'INBOX_ASSIGN',
    v_old_owner_id,
    v_target_user_id,
    p_app_user_id,
    pg_catalog.left(v_reason, 500),
    pg_catalog.jsonb_build_object(
      'action', v_action,
      'conversation_id', v_conv.conversation_id
    ),
    v_now
  );

  update public.crm_conversations cv
     set care_cycle_id = v_cycle.care_cycle_id,
         handover_mode = 'HUMAN_TALKING',
         human_active_until = v_now + interval '15 minutes',
         needs_human_attention = false,
         version = cv.version + 1
   where cv.conversation_id = v_conv.conversation_id
   returning * into v_conv;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'claimed', true,
      'action', v_action,
      'conversation_id', v_conv.conversation_id,
      'contact_id', v_conv.contact_id,
      'care_cycle_id', v_cycle.care_cycle_id,
      'assigned_app_user_id', v_cycle.assigned_app_user_id,
      'assigned_display_name', v_target_display_name,
      'assignment_origin', v_cycle.assignment_origin,
      'priority_reclaim_due_at', public.crm__internal_iso_utc(v_cycle.priority_reclaim_due_at),
      'queue_state', v_cycle.queue_state,
      'stage', v_cycle.stage,
      'has_phone', v_conv.has_phone,
      'handover_mode', v_conv.handover_mode,
      'human_active_until', public.crm__internal_iso_utc(v_conv.human_active_until),
      'version', v_conv.version
    )
  );
end;
$function$;

revoke all on function public.crm_assign_or_claim_conversation_v1(
  uuid, uuid, text, uuid, uuid, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_assign_or_claim_conversation_v1(
  uuid, uuid, text, uuid, uuid, text, text
) to service_role;

-- =============================================================================
-- SECTION 8: New Public RPCs (Dispatch Weights 0-PII & Idempotency Peek)
-- =============================================================================

-- 8.1. crm_list_dispatch_weights_v1 (0-PII internal staff weights; BOD/Admin/Manager view; BOD/Admin/FullAdmin edit)
create or replace function public.crm_list_dispatch_weights_v1(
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
  v_access jsonb;
  v_is_full_admin boolean;
  v_roles text[];
  v_can_view boolean;
  v_can_edit_weights boolean;
  v_auto_dispatch boolean := false;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_cutoff_7d timestamptz := v_now - interval '7 days';
  v_items jsonb := '[]'::jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'ACCESS');
  v_is_full_admin := coalesce((v_access->>'is_full_admin')::boolean, false);
  v_roles := coalesce(
    array(
      select pg_catalog.jsonb_array_elements_text(coalesce(v_access->'roles', '[]'::jsonb))
    ),
    array[]::text[]
  );

  v_can_view := coalesce((v_access->>'can_view_bod_analytics')::boolean, false)
             or coalesce((v_access->>'can_manage_crm')::boolean, false)
             or coalesce((v_access->>'can_admin_crm')::boolean, false);
  if not v_can_view then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  v_can_edit_weights := v_is_full_admin
                     or ('CRM_ADMIN' = any(v_roles))
                     or ('CRM_BOD_VIEWER' = any(v_roles));

  select coalesce(p.auto_weighted_dispatch_enabled, false)
    into v_auto_dispatch
    from public.crm_policy_settings p
   where p.policy_key = 'DEFAULT';

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'app_user_id', r.app_user_id,
        'employee_code', r.employee_code,
        'display_name', r.display_name,
        'department_name', r.department_name,
        'allocation_weight', r.allocation_weight,
        'auto_dispatch_enabled', r.auto_dispatch_enabled,
        'max_open_assigned', r.max_open_assigned,
        'weight_source', r.weight_source,
        'note', r.note,
        'version', r.version,
        'open_assigned_count', r.open_assigned_count,
        'overdue_open_count', r.overdue_open_count,
        'assigned_last_7d_count', r.assigned_last_7d_count,
        'converted_last_7d_count', r.converted_last_7d_count
      )
      order by r.display_name asc, r.app_user_id asc
    ),
    '[]'::jsonb
  )
    into v_items
    from (
      select
        u.app_user_id,
        op.employee_code,
        u.display_name,
        coalesce(
          (
            select d.name
              from public.organization_person_department_memberships opdm
              join public.organization_departments d
                on d.department_id = opdm.department_id
               and d.is_active = true
             where opdm.person_id = op.person_id
               and opdm.ended_at is null
               and opdm.started_at <= v_now
             order by opdm.started_at desc, opdm.membership_id desc
             limit 1
          ),
          (
            select d.name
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
               and mr.ended_at is null
               and mr.started_at <= v_now
             where m.app_user_id = u.app_user_id
               and m.ended_at is null
               and m.started_at <= v_now
             order by d.name asc
             limit 1
          )
        ) as department_name,
        coalesce(w.allocation_weight, 1.00) as allocation_weight,
        coalesce(w.auto_dispatch_enabled, true) as auto_dispatch_enabled,
        w.max_open_assigned,
        coalesce(w.weight_source, 'MANUAL_BOD') as weight_source,
        w.note,
        coalesce(w.version, 0) as version,
        (
          select pg_catalog.count(*)::integer
            from public.crm_care_cycles c
           where c.queue_state = 'ASSIGNED'
             and c.assigned_app_user_id = u.app_user_id
        ) as open_assigned_count,
        (
          select pg_catalog.count(*)::integer
            from public.crm_care_cycles c
           where c.queue_state = 'ASSIGNED'
             and c.assigned_app_user_id = u.app_user_id
             and c.next_action_due_at is not null
             and c.next_action_due_at < v_now
        ) as overdue_open_count,
        (
          select pg_catalog.count(*)::integer
            from public.crm_care_cycles c
           where c.assigned_app_user_id = u.app_user_id
             and c.assigned_at >= v_cutoff_7d
        ) as assigned_last_7d_count,
        (
          select pg_catalog.count(*)::integer
            from public.crm_conversions cv
           where cv.marketing_owner_app_user_id = u.app_user_id
             and cv.status = 'CONFIRMED'
             and cv.confirmed_at >= v_cutoff_7d
        ) as converted_last_7d_count
      from public.direct_entry_app_users u
      left join public.crm_agent_dispatch_weights w
        on w.app_user_id = u.app_user_id
      left join public.organization_persons op
        on op.person_id = public.crm__internal_resolve_active_person_id(u.app_user_id)
     where u.enabled = true
       and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
       and public.crm__internal_user_can_operate_leads(u.app_user_id)
    ) r;

  return pg_catalog.jsonb_build_object(
    'items', v_items,
    'can_edit_weights', v_can_edit_weights,
    'auto_weighted_dispatch_enabled', v_auto_dispatch
  );
end;
$function$;

revoke all on function public.crm_list_dispatch_weights_v1(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_list_dispatch_weights_v1(uuid, uuid)
  to service_role;

-- 8.2. crm_upsert_dispatch_weight_v1 (ONLY Full Admin / CRM_ADMIN / CRM_BOD_VIEWER; blocks Manager-only & Agent)
create or replace function public.crm_upsert_dispatch_weight_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_target_app_user_id uuid,
  p_allocation_weight numeric,
  p_auto_dispatch_enabled boolean default true,
  p_max_open_assigned integer default null,
  p_note text default null,
  p_expected_version integer default null,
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
  v_is_full_admin boolean;
  v_roles text[];
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'UPSERT_DISPATCH_WEIGHT';
  v_weight numeric(5,2);
  v_enabled boolean := p_auto_dispatch_enabled;
  v_note text := nullif(pg_catalog.btrim(p_note), '');
  v_hash text;
  v_replayed jsonb;
  v_existing public.crm_agent_dispatch_weights%rowtype;
  v_saved public.crm_agent_dispatch_weights%rowtype;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'ACCESS');
  v_is_full_admin := coalesce((v_access->>'is_full_admin')::boolean, false);
  v_roles := coalesce(
    array(
      select pg_catalog.jsonb_array_elements_text(coalesce(v_access->'roles', '[]'::jsonb))
    ),
    array[]::text[]
  );

  if not (v_is_full_admin or ('CRM_ADMIN' = any(v_roles)) or ('CRM_BOD_VIEWER' = any(v_roles))) then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  if p_target_app_user_id is null
     or p_allocation_weight is null
     or p_allocation_weight < 0
     or p_allocation_weight > 10.00
     or v_enabled is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_weight := pg_catalog.round(p_allocation_weight, 2);
  if v_weight < 0 or v_weight > 10.00 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if p_max_open_assigned is not null and p_max_open_assigned not between 1 and 5000 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_note is not null and (pg_catalog.char_length(v_note) > 300 or v_note ~ '[\x00-\x1F\x7F]') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_expected_version is not null and p_expected_version < 0 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if not public.crm__internal_user_can_operate_leads(p_target_app_user_id) then
    raise exception 'CRM_TARGET_USER_INVALID' using errcode = 'PT400';
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'target_app_user_id', p_target_app_user_id,
      'allocation_weight', v_weight,
      'auto_dispatch_enabled', v_enabled,
      'max_open_assigned', p_max_open_assigned,
      'note', v_note,
      'expected_version', p_expected_version
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    public.crm__internal_lock_key('dispatch_weight:' || p_target_app_user_id::text)
  );

  select w.*
    into v_existing
    from public.crm_agent_dispatch_weights w
   where w.app_user_id = p_target_app_user_id
   for update;

  if not found then
    if p_expected_version is not null and p_expected_version <> 0 then
      raise exception 'VERSION_CONFLICT'
        using errcode = 'PT409',
              detail = pg_catalog.jsonb_build_object('current_version', 0)::text;
    end if;

    insert into public.crm_agent_dispatch_weights (
      app_user_id, allocation_weight, auto_dispatch_enabled,
      max_open_assigned, weight_source, note, updated_by_app_user_id
    ) values (
      p_target_app_user_id, v_weight, v_enabled,
      p_max_open_assigned, 'MANUAL_BOD', v_note, p_app_user_id
    ) returning * into v_saved;
  else
    if p_expected_version is not null and v_existing.version <> p_expected_version then
      raise exception 'VERSION_CONFLICT'
        using errcode = 'PT409',
              detail = pg_catalog.jsonb_build_object('current_version', v_existing.version)::text;
    end if;

    update public.crm_agent_dispatch_weights w
       set allocation_weight = v_weight,
           auto_dispatch_enabled = v_enabled,
           max_open_assigned = p_max_open_assigned,
           weight_source = 'MANUAL_BOD',
           note = v_note,
           updated_by_app_user_id = p_app_user_id,
           version = w.version + 1
     where w.app_user_id = p_target_app_user_id
     returning * into v_saved;
  end if;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'weight', pg_catalog.jsonb_build_object(
        'app_user_id', v_saved.app_user_id,
        'allocation_weight', v_saved.allocation_weight,
        'auto_dispatch_enabled', v_saved.auto_dispatch_enabled,
        'max_open_assigned', v_saved.max_open_assigned,
        'weight_source', v_saved.weight_source,
        'note', v_saved.note,
        'updated_by_app_user_id', v_saved.updated_by_app_user_id,
        'version', v_saved.version,
        'created_at', public.crm__internal_iso_utc(v_saved.created_at),
        'updated_at', public.crm__internal_iso_utc(v_saved.updated_at)
      )
    )
  );
end;
$function$;

revoke all on function public.crm_upsert_dispatch_weight_v1(
  uuid, uuid, uuid, numeric, boolean, integer, text, integer, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_upsert_dispatch_weight_v1(
  uuid, uuid, uuid, numeric, boolean, integer, text, integer, text
) to service_role;

-- 8.3. crm_record_outbound_message_v1 (exact 14-arg signature; persists optional pre_send_fingerprint in idempotency response_payload)
create or replace function public.crm_record_outbound_message_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_conversation_id uuid default null,
  p_care_cycle_id uuid default null,
  p_contact_id uuid default null,
  p_channel_account_id uuid default null,
  p_sender_kind text default 'OUTBOUND_AGENT',
  p_content_type text default 'TEXT',
  p_body_text text default null,
  p_provider_msg_id text default null,
  p_attachment_meta jsonb default '{}'::jsonb,
  p_delivery_status text default 'SENT',
  p_error_code text default null,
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
  v_op text := 'RECORD_OUTBOUND_MESSAGE';
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_sender_kind text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_sender_kind, 'OUTBOUND_AGENT')));
  v_content_type text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_content_type, 'TEXT')));
  v_delivery_status text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_delivery_status, 'SENT')));
  v_body_text text := nullif(pg_catalog.left(pg_catalog.btrim(p_body_text), 4000), '');
  v_provider_msg_id text := nullif(pg_catalog.btrim(p_provider_msg_id), '');
  v_error_code text := nullif(pg_catalog.left(pg_catalog.btrim(p_error_code), 200), '');
  v_attach jsonb := coalesce(p_attachment_meta, '{}'::jsonb);
  v_stored_attach jsonb;
  v_pre_send_fingerprint text := null;
  v_actor_name text;
  v_hash text;
  v_replayed jsonb;
  v_conv public.crm_conversations%rowtype;
  v_conv_found boolean := false;
  v_cycle public.crm_care_cycles%rowtype;
  v_cycle_found boolean := false;
  v_resolved_cycle_id uuid;
  v_resolved_contact_id uuid;
  v_msg_id uuid := null;
  v_attempt_id uuid := null;
  v_preview text;
  v_response jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  if v_sender_kind not in ('OUTBOUND_AGENT', 'OUTBOUND_ZNS') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_content_type not in ('TEXT', 'IMAGE', 'FILE', 'STICKER', 'ZNS_INVITE', 'POSTBACK') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_delivery_status not in ('SENT', 'DELIVERED', 'FAILED') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_conversation_id is null and p_care_cycle_id is null and p_contact_id is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_sender_kind = 'OUTBOUND_AGENT' and v_content_type = 'TEXT' and v_body_text is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_provider_msg_id is not null and (pg_catalog.char_length(v_provider_msg_id) > 200 or v_provider_msg_id ~ '[\x00-\x1F\x7F]') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if pg_catalog.jsonb_typeof(v_attach) <> 'object' then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_pre_send_fingerprint := nullif(pg_catalog.btrim(v_attach->>'pre_send_fingerprint'), '');
  if v_pre_send_fingerprint is not null
     and (pg_catalog.char_length(v_pre_send_fingerprint) > 128 or v_pre_send_fingerprint ~ '[\x00-\x1F\x7F]') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if p_channel_account_id is not null then
    v_attach := v_attach || pg_catalog.jsonb_build_object('channel_account_id', p_channel_account_id);
  end if;
  v_stored_attach := v_attach - 'pre_send_fingerprint';

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'conversation_id', p_conversation_id,
      'care_cycle_id', p_care_cycle_id,
      'contact_id', p_contact_id,
      'channel_account_id', p_channel_account_id,
      'sender_kind', v_sender_kind,
      'content_type', v_content_type,
      'body_text', v_body_text,
      'provider_msg_id', v_provider_msg_id,
      'attachment_meta', v_attach,
      'delivery_status', v_delivery_status,
      'error_code', v_error_code
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  -- Canonical lock order: (3) crm_conversations -> (5) crm_care_cycles
  if p_conversation_id is not null then
    select cv.* into v_conv
      from public.crm_conversations cv
     where cv.conversation_id = p_conversation_id
     for update;
    if not found then
      raise exception 'CONVERSATION_NOT_FOUND' using errcode = 'P0002';
    end if;
    v_conv_found := true;
  elsif p_care_cycle_id is not null then
    select cv.* into v_conv
      from public.crm_conversations cv
     where cv.care_cycle_id = p_care_cycle_id
        or cv.contact_id = (select c.contact_id from public.crm_care_cycles c where c.care_cycle_id = p_care_cycle_id)
     order by (cv.care_cycle_id = p_care_cycle_id) desc, cv.last_message_at desc, cv.conversation_id desc
     limit 1
     for update;
    v_conv_found := found;
  elsif p_contact_id is not null then
    select cv.* into v_conv
      from public.crm_conversations cv
     where cv.contact_id = p_contact_id
     order by cv.last_message_at desc, cv.conversation_id desc
     limit 1
     for update;
    v_conv_found := found;
  end if;

  if v_sender_kind = 'OUTBOUND_AGENT' and not v_conv_found then
    raise exception 'CONVERSATION_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_resolved_cycle_id := p_care_cycle_id;
  v_resolved_contact_id := coalesce(case when v_conv_found then v_conv.contact_id else null end, p_contact_id);

  if v_resolved_cycle_id is not null then
    select c.* into v_cycle
      from public.crm_care_cycles c
     where c.care_cycle_id = v_resolved_cycle_id
     for update;
    v_cycle_found := found;
    if v_cycle_found then
      v_resolved_contact_id := coalesce(v_resolved_contact_id, v_cycle.contact_id);
    end if;
  elsif v_resolved_contact_id is not null then
    -- Prefer contact's active open cycle over stale crm_conversations.care_cycle_id
    select c.* into v_cycle
      from public.crm_care_cycles c
     where c.contact_id = v_resolved_contact_id
       and (
         c.queue_state in ('ASSIGNED', 'QUEUED')
         or (v_conv_found and c.care_cycle_id = v_conv.care_cycle_id)
       )
     order by (c.queue_state in ('ASSIGNED', 'QUEUED')) desc,
              (v_conv_found and c.care_cycle_id = v_conv.care_cycle_id) desc,
              c.created_at desc
     limit 1
     for update;
    v_cycle_found := found;
  end if;

  if not v_conv_found and not v_cycle_found then
    raise exception 'CARE_CYCLE_NOT_FOUND' using errcode = 'P0002';
  end if;

  -- Agent must own an active ASSIGNED cycle (claim/assign first); Manager/Admin allowed
  if not v_can_manage then
    if not v_cycle_found
       or v_cycle.queue_state <> 'ASSIGNED'
       or v_cycle.assigned_app_user_id is distinct from p_app_user_id then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
  end if;

  select u.display_name into v_actor_name
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id;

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
    when v_sender_kind = 'OUTBOUND_ZNS' or v_content_type = 'ZNS_INVITE' then '[Lời mời ZNS]'
    when v_content_type = 'IMAGE' then '[Hình ảnh]'
    when v_content_type = 'FILE' then '[Tệp đính kèm]'
    else '[Tin nhắn]'
  end;

  if v_sender_kind = 'OUTBOUND_AGENT' then
    -- Handle rare fast-echo race where provider_msg_id landed 50ms earlier
    if v_provider_msg_id is not null then
      select m.message_id into v_msg_id
        from public.crm_conversation_messages m
       where m.conversation_id = v_conv.conversation_id
         and m.provider_msg_id = v_provider_msg_id;
    end if;

    if v_msg_id is null then
      insert into public.crm_conversation_messages (
        conversation_id, provider_msg_id, sender_kind, sender_app_user_id, sender_display_name,
        content_type, body_text, attachment_meta, delivery_status, error_code, created_at
      ) values (
        v_conv.conversation_id, v_provider_msg_id, 'OUTBOUND_AGENT', p_app_user_id, v_actor_name,
        v_content_type, v_body_text, v_stored_attach, v_delivery_status, v_error_code, v_now
      ) returning message_id into v_msg_id;
    end if;

    if v_delivery_status <> 'FAILED' then
      update public.crm_conversations cv
         set care_cycle_id = case
               when v_cycle_found and v_cycle.queue_state in ('ASSIGNED', 'QUEUED') then v_cycle.care_cycle_id
               else cv.care_cycle_id
             end,
             unread_count = 0,
             waiting_agent_reply_since = null,
             needs_human_attention = false,
             first_agent_reply_at = coalesce(cv.first_agent_reply_at, v_now),
             last_outbound_at = v_now,
             handover_mode = 'HUMAN_TALKING',
             human_active_until = v_now + interval '30 minutes',
             last_message_preview = v_preview,
             last_message_at = greatest(cv.last_message_at, v_now),
             version = cv.version + 1
       where cv.conversation_id = v_conv.conversation_id
       returning * into v_conv;

      if v_cycle_found and v_cycle.queue_state <> 'CLOSED' then
        update public.crm_care_cycles c
           set first_attempt_at = coalesce(c.first_attempt_at, v_now),
               last_attempt_at = v_now,
               last_meaningful_touch_at = case
                 when v_conv.last_customer_message_at is not null
                   then greatest(coalesce(c.last_meaningful_touch_at, v_now), v_now)
                 else c.last_meaningful_touch_at
               end,
               has_new_inbound_touch = false,
               stage = case when c.stage = 'NEW' then 'CONTACTING' else c.stage end,
               version = c.version + 1
         where c.care_cycle_id = v_cycle.care_cycle_id;
      end if;
    end if;
  else
    -- OUTBOUND_ZNS
    if v_conv_found then
      if v_provider_msg_id is not null then
        select m.message_id into v_msg_id
          from public.crm_conversation_messages m
         where m.conversation_id = v_conv.conversation_id
           and m.provider_msg_id = v_provider_msg_id;
      end if;

      if v_msg_id is null then
        insert into public.crm_conversation_messages (
          conversation_id, provider_msg_id, sender_kind, sender_app_user_id, sender_display_name,
          content_type, body_text, attachment_meta, delivery_status, error_code, created_at
        ) values (
          v_conv.conversation_id,
          v_provider_msg_id,
          'OUTBOUND_ZNS',
          p_app_user_id,
          v_actor_name,
          'ZNS_INVITE',
          coalesce(v_body_text, 'Đã gửi lời mời kết nối Zalo OA (ZNS)'),
          v_stored_attach,
          v_delivery_status,
          v_error_code,
          v_now
        ) returning message_id into v_msg_id;
      end if;

      if v_delivery_status <> 'FAILED' then
        update public.crm_conversations cv
           set last_outbound_at = v_now,
               last_message_preview = v_preview,
               last_message_at = greatest(cv.last_message_at, v_now),
               version = cv.version + 1
         where cv.conversation_id = v_conv.conversation_id
         returning * into v_conv;
      end if;
    end if;

    if v_cycle_found then
      insert into public.crm_contact_attempts (
        care_cycle_id, contact_id, actor_app_user_id, actor_display_name,
        channel, direction, outcome_code, is_meaningful_two_way,
        summary_note, created_at
      ) values (
        v_cycle.care_cycle_id,
        v_cycle.contact_id,
        p_app_user_id,
        v_actor_name,
        'ZALO',
        'OUTBOUND',
        'OTHER',
        false,
        pg_catalog.left(
          coalesce(v_body_text, 'Gửi lời mời kết nối Zalo OA (ZNS)')
          || case when v_delivery_status = 'FAILED' then ' [FAILED: ' || coalesce(v_error_code, 'UNKNOWN') || ']' else '' end,
          2000
        ),
        v_now
      ) returning attempt_id into v_attempt_id;

      if v_delivery_status <> 'FAILED' and v_cycle.queue_state <> 'CLOSED' then
        update public.crm_care_cycles c
           set first_attempt_at = coalesce(c.first_attempt_at, v_now),
               last_attempt_at = v_now,
               stage = case when c.stage = 'NEW' then 'CONTACTING' else c.stage end,
               version = c.version + 1
         where c.care_cycle_id = v_cycle.care_cycle_id;
      end if;
    end if;
  end if;

  v_response := pg_catalog.jsonb_build_object(
    'message_id', v_msg_id,
    'attempt_id', v_attempt_id,
    'conversation_id', case when v_conv_found then v_conv.conversation_id else null end,
    'care_cycle_id', case when v_cycle_found then v_cycle.care_cycle_id else null end,
    'contact_id', v_resolved_contact_id,
    'sender_kind', v_sender_kind,
    'content_type', case when v_sender_kind = 'OUTBOUND_ZNS' then 'ZNS_INVITE' else v_content_type end,
    'delivery_status', v_delivery_status,
    'error_code', v_error_code,
    'handover_mode', case when v_conv_found then v_conv.handover_mode else null end,
    'human_active_until', case when v_conv_found then public.crm__internal_iso_utc(v_conv.human_active_until) else null end,
    'created_at', public.crm__internal_iso_utc(v_now)
  );
  if v_pre_send_fingerprint is not null then
    v_response := v_response || pg_catalog.jsonb_build_object('pre_send_fingerprint', v_pre_send_fingerprint);
  end if;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash, v_response
  );
end;
$function$;

revoke all on function public.crm_record_outbound_message_v1(
  uuid, uuid, uuid, uuid, uuid, uuid, text, text, text, text, jsonb, text, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_record_outbound_message_v1(
  uuid, uuid, uuid, uuid, uuid, uuid, text, text, text, text, jsonb, text, text, text
) to service_role;

-- 8.4. crm_peek_idempotency_v1 (read-only pre-send idempotency check under FORCE RLS)
create or replace function public.crm_peek_idempotency_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_operation_name text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_op_input text := nullif(pg_catalog.btrim(p_operation_name), '');
  v_key text := nullif(pg_catalog.btrim(p_idempotency_key), '');
  v_ledger_op text;
  v_row record;
  v_msg_id_text text;
  v_msg_body_text text := null;
begin
  perform public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');

  if v_op_input is null
     or v_key is null
     or pg_catalog.char_length(v_key) not between 1 and 128
     or v_key ~ '[\x00-\x1F\x7F]' then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  -- Strict allowlist of outbound operations; maps RPC name to canonical ledger operation_name
  v_ledger_op := case v_op_input
    when 'crm_record_outbound_message_v1' then 'RECORD_OUTBOUND_MESSAGE'
    when 'RECORD_OUTBOUND_MESSAGE' then 'RECORD_OUTBOUND_MESSAGE'
    else null
  end;
  if v_ledger_op is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  select l.request_hash, l.response_payload
    into v_row
    from public.crm_idempotency_ledger l
   where l.actor_scope_key in ('user:' || p_app_user_id::text, p_app_user_id::text)
     and l.operation_name in (v_ledger_op, v_op_input)
     and l.idempotency_key = v_key
   order by (l.actor_scope_key = 'user:' || p_app_user_id::text) desc,
            (l.operation_name = v_ledger_op) desc
   limit 1;

  if not found then
    return pg_catalog.jsonb_build_object('found', false);
  end if;

  v_msg_id_text := nullif(pg_catalog.btrim(v_row.response_payload->>'message_id'), '');
  if v_msg_id_text is not null
     and v_msg_id_text ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    select m.body_text
      into v_msg_body_text
      from public.crm_conversation_messages m
     where m.message_id = v_msg_id_text::uuid;
  end if;

  return pg_catalog.jsonb_build_object(
    'found', true,
    'request_hash', v_row.request_hash,
    'response_payload', v_row.response_payload,
    'message_body_text', v_msg_body_text
  );
end;
$function$;

revoke all on function public.crm_peek_idempotency_v1(uuid, uuid, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_peek_idempotency_v1(uuid, uuid, text, text)
  to service_role;

-- =============================================================================
-- SECTION 9: Expose 5 Priority/Reclaim Fields on All Care-Cycle Read RPCs
-- (crm_list_care_cycles_v1 automatically inherits via crm_list_care_cycles_v2)
-- =============================================================================

-- 9.1. crm_list_care_cycles_v2 (exact 17-arg signature)
create or replace function public.crm_list_care_cycles_v2(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_queue_state text default null,
  p_stage text default null,
  p_source_channel text default null,
  p_assigned_app_user_id uuid default null,
  p_target_project_id text default null,
  p_target_industrial_park_id uuid default null,
  p_campaign_id uuid default null,
  p_search text default null,
  p_only_overdue boolean default false,
  p_only_new_inbound boolean default false,
  p_only_reapplied_dnc boolean default false,
  p_page integer default 1,
  p_page_size integer default 20,
  p_tag_ids uuid[] default null,
  p_schedule_filter text default null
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
  v_can_self_claim boolean;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today_vn date := (v_now at time zone 'Asia/Ho_Chi_Minh')::date;
  v_queue_state text := nullif(pg_catalog.upper(pg_catalog.btrim(p_queue_state)), '');
  v_stage text := nullif(pg_catalog.upper(pg_catalog.btrim(p_stage)), '');
  v_source_channel text := nullif(pg_catalog.upper(pg_catalog.btrim(p_source_channel)), '');
  v_project_id text := nullif(pg_catalog.btrim(p_target_project_id), '');
  v_schedule_filter text := nullif(pg_catalog.upper(pg_catalog.btrim(p_schedule_filter)), '');
  v_tag_ids uuid[] := coalesce(
    array(select distinct x from unnest(coalesce(p_tag_ids, array[]::uuid[])) as x where x is not null),
    array[]::uuid[]
  );
  v_has_tag_filter boolean := coalesce(pg_catalog.array_length(v_tag_ids, 1), 0) > 0;
  v_search_folded text := nullif(public.crm__internal_fold_vietnamese(p_search), '');
  v_search_digits text := nullif(pg_catalog.regexp_replace(coalesce(p_search, ''), '[^0-9]+', '', 'g'), '');
  v_page integer := coalesce(p_page, 1);
  v_page_size integer := coalesce(p_page_size, 20);
  v_offset bigint;
  v_total_count integer := 0;
  v_total_pages integer := 0;
  v_items jsonb := '[]'::jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);
  v_can_self_claim := coalesce((v_access->>'can_self_claim_queue')::boolean, false);

  if v_queue_state is not null and v_queue_state not in ('QUEUED', 'ASSIGNED', 'CLOSED') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_stage is not null and v_stage not in ('NEW', 'CONTACTING', 'INTERVIEW_SCHEDULED', 'WAITING_INTAKE', 'CONVERTED', 'CLOSED_NO_CONVERT') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_source_channel is not null and v_source_channel not in ('MANUAL', 'WEB_PORTAL', 'ZALO_OA', 'FACEBOOK', 'OFFBOARDING', 'OTHER') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_schedule_filter is not null and v_schedule_filter not in ('OVERDUE', 'TODAY', 'TOMORROW', 'NEXT_7_DAYS', 'SCHEDULED', 'UNSCHEDULED', 'UNWORKED') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_page < 1 or v_page_size not between 1 and 100 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  v_offset := (v_page::bigint - 1) * v_page_size::bigint;

  with filtered as (
    select
      c.care_cycle_id,
      c.contact_id,
      c.queue_state,
      c.stage,
      c.assigned_app_user_id,
      c.assigned_person_id,
      c.assigned_at,
      c.assignment_origin,
      c.priority_reclaim_due_at,
      c.previous_assigned_app_user_id,
      c.last_reclaim_reason,
      c.reclaimed_to_pool_count,
      c.first_attempt_at,
      c.last_attempt_at,
      c.last_meaningful_touch_at,
      c.last_outcome_code,
      c.next_action_due_at,
      c.latest_source_channel,
      c.latest_source_at,
      c.target_project_id,
      c.target_industrial_park_id,
      c.target_brief_id,
      c.has_new_inbound_touch,
      c.reapplied_after_dnc,
      c.close_reason_code,
      c.closed_at,
      c.version,
      c.created_at,
      ct.full_name,
      ct.do_not_contact,
      ct.worker_id
    from public.crm_care_cycles c
    join public.crm_contacts ct
      on ct.contact_id = c.contact_id
    where (
            v_can_manage
            or c.assigned_app_user_id = p_app_user_id
            or (c.queue_state = 'QUEUED' and v_can_self_claim)
          )
      and (v_queue_state is null or c.queue_state = v_queue_state)
      and (v_stage is null or c.stage = v_stage)
      and (v_source_channel is null or c.latest_source_channel = v_source_channel)
      and (p_assigned_app_user_id is null or c.assigned_app_user_id = p_assigned_app_user_id)
      and (v_project_id is null or c.target_project_id = v_project_id)
      and (p_target_industrial_park_id is null or c.target_industrial_park_id = p_target_industrial_park_id)
      and (
        p_campaign_id is null
        or exists (
          select 1 from public.crm_lead_sources ls
           where ls.care_cycle_id = c.care_cycle_id
             and ls.campaign_id = p_campaign_id
        )
      )
      and (
        not coalesce(p_only_overdue, false)
        or (c.queue_state = 'ASSIGNED' and c.next_action_due_at is not null and c.next_action_due_at < v_now)
      )
      and (not coalesce(p_only_new_inbound, false) or c.has_new_inbound_touch = true)
      and (not coalesce(p_only_reapplied_dnc, false) or c.reapplied_after_dnc = true)
      and (
        not v_has_tag_filter
        or exists (
          select 1
            from public.crm_care_cycle_tags cct
           where cct.care_cycle_id = c.care_cycle_id
             and cct.tag_id = any(v_tag_ids)
        )
      )
      and (
        v_schedule_filter is null
        or (
          v_schedule_filter = 'OVERDUE'
          and c.queue_state = 'ASSIGNED'
          and c.next_action_due_at is not null
          and c.next_action_due_at < v_now
        )
        or (
          v_schedule_filter = 'TODAY'
          and c.queue_state <> 'CLOSED'
          and (
            (c.next_action_due_at at time zone 'Asia/Ho_Chi_Minh')::date = v_today_vn
            or exists (
              select 1 from public.crm_appointments a
               where a.care_cycle_id = c.care_cycle_id
                 and a.status = 'SCHEDULED'
                 and a.scheduled_date_vn = v_today_vn
            )
          )
        )
        or (
          v_schedule_filter = 'TOMORROW'
          and c.queue_state <> 'CLOSED'
          and (
            (c.next_action_due_at at time zone 'Asia/Ho_Chi_Minh')::date = v_today_vn + 1
            or exists (
              select 1 from public.crm_appointments a
               where a.care_cycle_id = c.care_cycle_id
                 and a.status = 'SCHEDULED'
                 and a.scheduled_date_vn = v_today_vn + 1
            )
          )
        )
        or (
          v_schedule_filter = 'NEXT_7_DAYS'
          and c.queue_state <> 'CLOSED'
          and (
            (c.next_action_due_at at time zone 'Asia/Ho_Chi_Minh')::date between v_today_vn and v_today_vn + 7
            or exists (
              select 1 from public.crm_appointments a
               where a.care_cycle_id = c.care_cycle_id
                 and a.status = 'SCHEDULED'
                 and a.scheduled_date_vn between v_today_vn and v_today_vn + 7
            )
          )
        )
        or (
          v_schedule_filter = 'SCHEDULED'
          and c.queue_state <> 'CLOSED'
          and (
            c.next_action_due_at is not null
            or exists (
              select 1 from public.crm_appointments a
               where a.care_cycle_id = c.care_cycle_id
                 and a.status = 'SCHEDULED'
            )
          )
        )
        or (
          v_schedule_filter = 'UNSCHEDULED'
          and c.queue_state <> 'CLOSED'
          and c.next_action_due_at is null
          and not exists (
            select 1 from public.crm_appointments a
             where a.care_cycle_id = c.care_cycle_id
               and a.status = 'SCHEDULED'
          )
        )
        or (
          v_schedule_filter = 'UNWORKED'
          and c.queue_state <> 'CLOSED'
          and c.first_attempt_at is null
        )
      )
      and (
        v_search_folded is null
        or ct.full_name_folded like '%' || v_search_folded || '%'
        or (
          v_search_digits is not null
          and exists (
            select 1
              from public.crm_contact_phones cp
             where cp.contact_id = ct.contact_id
               and cp.active = true
               and (
                 case
                   when c.queue_state = 'QUEUED' and not v_can_manage then
                     pg_catalog.char_length(v_search_digits) = 4
                     and pg_catalog.right(cp.phone_normalized, 4) = v_search_digits
                   else
                     pg_catalog.char_length(v_search_digits) >= 3
                     and cp.phone_normalized like '%' || v_search_digits || '%'
                 end
               )
          )
        )
      )
  )
  select
    (select pg_catalog.count(*)::integer from filtered),
    coalesce((
      select pg_catalog.jsonb_agg(sub.item order by sub.ord)
        from (
          select
            row_number() over (
              order by f.has_new_inbound_touch desc,
                       f.reapplied_after_dnc desc,
                       f.next_action_due_at asc nulls last,
                       f.latest_source_at desc nulls last,
                       f.created_at desc,
                       f.care_cycle_id desc
            ) as ord,
            pg_catalog.jsonb_build_object(
              'care_cycle_id', f.care_cycle_id,
              'contact_id', f.contact_id,
              'full_name', f.full_name,
              'primary_phone', (
                select case
                  when not v_can_manage and f.queue_state = 'QUEUED'
                    then public.crm__internal_mask_phone(cp.phone_normalized)
                  else cp.phone_normalized
                end
                  from public.crm_contact_phones cp
                 where cp.contact_id = f.contact_id and cp.active = true
                 order by cp.is_primary desc, cp.created_at asc
                 limit 1
              ),
              'phone_masked', (not v_can_manage and f.queue_state = 'QUEUED'),
              'do_not_contact', f.do_not_contact,
              'worker_id', f.worker_id,
              'worker_code', wp.worker_code,
              'queue_state', f.queue_state,
              'stage', f.stage,
              'assigned_app_user_id', f.assigned_app_user_id,
              'assigned_display_name', au.display_name,
              'assigned_person_id', f.assigned_person_id,
              'assigned_at', public.crm__internal_iso_utc(f.assigned_at),
              'assignment_origin', f.assignment_origin,
              'priority_reclaim_due_at', public.crm__internal_iso_utc(f.priority_reclaim_due_at),
              'previous_assigned_app_user_id', f.previous_assigned_app_user_id,
              'last_reclaim_reason', f.last_reclaim_reason,
              'reclaimed_to_pool_count', f.reclaimed_to_pool_count,
              'first_attempt_at', public.crm__internal_iso_utc(f.first_attempt_at),
              'last_attempt_at', public.crm__internal_iso_utc(f.last_attempt_at),
              'last_meaningful_touch_at', public.crm__internal_iso_utc(f.last_meaningful_touch_at),
              'last_outcome_code', f.last_outcome_code,
              'next_action_due_at', public.crm__internal_iso_utc(f.next_action_due_at),
              'latest_source_channel', f.latest_source_channel,
              'latest_source_at', public.crm__internal_iso_utc(f.latest_source_at),
              'target_project_id', f.target_project_id,
              'target_project_name', prj.display_name,
              'target_industrial_park_id', f.target_industrial_park_id,
              'target_industrial_park_name', ip.display_name,
              'target_brief_id', f.target_brief_id,
              'has_new_inbound_touch', f.has_new_inbound_touch,
              'reapplied_after_dnc', f.reapplied_after_dnc,
              'close_reason_code', f.close_reason_code,
              'closed_at', public.crm__internal_iso_utc(f.closed_at),
              'version', f.version,
              'created_at', public.crm__internal_iso_utc(f.created_at),
              'tags', coalesce((
                select pg_catalog.jsonb_agg(
                  pg_catalog.jsonb_build_object(
                    'tag_id', t.tag_id,
                    'code', t.code,
                    'label', t.label,
                    'color_key', t.color_key,
                    'stage_hint', t.stage_hint
                  )
                  order by t.sort_order asc, t.label asc, t.tag_id asc
                )
                  from public.crm_care_cycle_tags cct
                  join public.crm_tags t on t.tag_id = cct.tag_id
                 where cct.care_cycle_id = f.care_cycle_id
              ), '[]'::jsonb)
            ) as item
          from filtered f
          left join public.direct_entry_app_users au on au.app_user_id = f.assigned_app_user_id
          left join public.direct_entry_projects prj on prj.project_id = f.target_project_id
          left join public.industrial_parks ip on ip.industrial_park_id = f.target_industrial_park_id
          left join public.worker_profiles wp on wp.worker_id = f.worker_id
          order by f.has_new_inbound_touch desc,
                   f.reapplied_after_dnc desc,
                   f.next_action_due_at asc nulls last,
                   f.latest_source_at desc nulls last,
                   f.created_at desc,
                   f.care_cycle_id desc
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
    )
  );
end;
$function$;

revoke all on function public.crm_list_care_cycles_v2(
  uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer, uuid[], text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_list_care_cycles_v2(
  uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer, uuid[], text
) to service_role;

-- 9.2. crm_get_care_cycle_detail_v1 (exact 3-arg signature)
create or replace function public.crm_get_care_cycle_detail_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_care_cycle_id uuid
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
  v_can_self_claim boolean;
  v_mask_phone boolean;
  v_cycle public.crm_care_cycles%rowtype;
  v_contact public.crm_contacts%rowtype;
  v_tags jsonb := '[]'::jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);
  v_can_self_claim := coalesce((v_access->>'can_self_claim_queue')::boolean, false);

  if p_care_cycle_id is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  select c.*
    into v_cycle
    from public.crm_care_cycles c
   where c.care_cycle_id = p_care_cycle_id;

  if not found then
    raise exception 'CARE_CYCLE_NOT_FOUND' using errcode = 'P0002';
  end if;

  if not v_can_manage
     and v_cycle.assigned_app_user_id is distinct from p_app_user_id
     and not (v_cycle.queue_state = 'QUEUED' and v_can_self_claim) then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  v_mask_phone := (not v_can_manage and v_cycle.queue_state = 'QUEUED');

  select ct.*
    into v_contact
    from public.crm_contacts ct
   where ct.contact_id = v_cycle.contact_id;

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

  return pg_catalog.jsonb_build_object(
    'cycle', pg_catalog.jsonb_build_object(
      'care_cycle_id', v_cycle.care_cycle_id,
      'contact_id', v_cycle.contact_id,
      'queue_state', v_cycle.queue_state,
      'stage', v_cycle.stage,
      'phone_masked', v_mask_phone,
      'tags', v_tags,
      'assigned_app_user_id', v_cycle.assigned_app_user_id,
      'assigned_display_name', (
        select u.display_name from public.direct_entry_app_users u where u.app_user_id = v_cycle.assigned_app_user_id
      ),
      'assigned_person_id', v_cycle.assigned_person_id,
      'assigned_at', public.crm__internal_iso_utc(v_cycle.assigned_at),
      'assignment_origin', v_cycle.assignment_origin,
      'priority_reclaim_due_at', public.crm__internal_iso_utc(v_cycle.priority_reclaim_due_at),
      'previous_assigned_app_user_id', v_cycle.previous_assigned_app_user_id,
      'last_reclaim_reason', v_cycle.last_reclaim_reason,
      'reclaimed_to_pool_count', v_cycle.reclaimed_to_pool_count,
      'first_attempt_at', public.crm__internal_iso_utc(v_cycle.first_attempt_at),
      'last_attempt_at', public.crm__internal_iso_utc(v_cycle.last_attempt_at),
      'last_meaningful_touch_at', public.crm__internal_iso_utc(v_cycle.last_meaningful_touch_at),
      'last_outcome_code', v_cycle.last_outcome_code,
      'next_action_due_at', public.crm__internal_iso_utc(v_cycle.next_action_due_at),
      'latest_source_channel', v_cycle.latest_source_channel,
      'latest_source_at', public.crm__internal_iso_utc(v_cycle.latest_source_at),
      'target_project_id', v_cycle.target_project_id,
      'target_project_name', (
        select prj.display_name from public.direct_entry_projects prj where prj.project_id = v_cycle.target_project_id
      ),
      'target_industrial_park_id', v_cycle.target_industrial_park_id,
      'target_industrial_park_name', (
        select ip.display_name from public.industrial_parks ip where ip.industrial_park_id = v_cycle.target_industrial_park_id
      ),
      'target_brief_id', v_cycle.target_brief_id,
      'has_new_inbound_touch', v_cycle.has_new_inbound_touch,
      'reapplied_after_dnc', v_cycle.reapplied_after_dnc,
      'close_reason_code', v_cycle.close_reason_code,
      'close_note', v_cycle.close_note,
      'closed_at', public.crm__internal_iso_utc(v_cycle.closed_at),
      'version', v_cycle.version,
      'created_at', public.crm__internal_iso_utc(v_cycle.created_at),
      'updated_at', public.crm__internal_iso_utc(v_cycle.updated_at)
    ),
    'protection_expires_at', public.crm__internal_iso_utc(
      public.crm__internal_cycle_protection_expires_at(v_cycle.care_cycle_id)
    ),
    'contact', pg_catalog.jsonb_build_object(
      'contact_id', v_contact.contact_id,
      'full_name', v_contact.full_name,
      'birth_year', v_contact.birth_year,
      'gender', v_contact.gender,
      'desired_province_id', v_contact.desired_province_id,
      'desired_industrial_park_id', v_contact.desired_industrial_park_id,
      'desired_project_id', v_contact.desired_project_id,
      'area_text', v_contact.area_text,
      'demand_note', v_contact.demand_note,
      'do_not_contact', v_contact.do_not_contact,
      'dnc_reason', v_contact.dnc_reason,
      'dnc_marked_at', public.crm__internal_iso_utc(v_contact.dnc_marked_at),
      'worker_id', v_contact.worker_id,
      'worker_code', (select wp.worker_code from public.worker_profiles wp where wp.worker_id = v_contact.worker_id),
      'version', v_contact.version
    ),
    'phones', coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'contact_phone_id', cp.contact_phone_id,
          'phone_normalized', case
            when v_mask_phone then public.crm__internal_mask_phone(cp.phone_normalized)
            else cp.phone_normalized
          end,
          'is_primary', cp.is_primary,
          'is_shared_phone', cp.is_shared_phone,
          'active', cp.active
        )
        order by cp.is_primary desc, cp.created_at asc
      )
        from public.crm_contact_phones cp
       where cp.contact_id = v_contact.contact_id
         and cp.active = true
    ), '[]'::jsonb),
    'lead_sources', coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'lead_source_id', ls.lead_source_id,
          'source_channel', ls.source_channel,
          'campaign_id', ls.campaign_id,
          'campaign_code', cm.code,
          'campaign_name', cm.name,
          'brief_id', ls.brief_id,
          'application_id', ls.application_id,
          'offboarding_entry_id', ls.offboarding_entry_id,
          'external_ref', ls.external_ref,
          'raw_context', case
            when v_mask_phone then public.crm__internal_scrub_phone_context(ls.raw_context)
            else ls.raw_context
          end,
          'captured_at', public.crm__internal_iso_utc(ls.captured_at)
        )
        order by ls.captured_at desc, ls.lead_source_id desc
      )
        from public.crm_lead_sources ls
        left join public.crm_campaigns cm on cm.campaign_id = ls.campaign_id
       where ls.care_cycle_id = v_cycle.care_cycle_id
    ), '[]'::jsonb),
    'attempts', coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'attempt_id', atp.attempt_id,
          'actor_app_user_id', atp.actor_app_user_id,
          'actor_display_name', atp.actor_display_name,
          'channel', atp.channel,
          'direction', atp.direction,
          'outcome_code', atp.outcome_code,
          'is_meaningful_two_way', atp.is_meaningful_two_way,
          'summary_note', atp.summary_note,
          'next_action_due_at', public.crm__internal_iso_utc(atp.next_action_due_at),
          'created_at', public.crm__internal_iso_utc(atp.created_at)
        )
        order by atp.created_at desc, atp.attempt_id desc
      )
        from public.crm_contact_attempts atp
       where atp.care_cycle_id = v_cycle.care_cycle_id
    ), '[]'::jsonb),
    'appointments', coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'appointment_id', a.appointment_id,
          'appointment_kind', a.appointment_kind,
          'status', a.status,
          'scheduled_at', public.crm__internal_iso_utc(a.scheduled_at),
          'scheduled_date_vn', a.scheduled_date_vn,
          'target_project_id', a.target_project_id,
          'target_industrial_park_id', a.target_industrial_park_id,
          'handoff_phone_normalized', case
            when v_mask_phone then public.crm__internal_mask_phone(a.handoff_phone_normalized)
            else a.handoff_phone_normalized
          end,
          'note', a.note,
          'version', a.version
        )
        order by a.scheduled_at desc, a.appointment_id desc
      )
        from public.crm_appointments a
       where a.care_cycle_id = v_cycle.care_cycle_id
    ), '[]'::jsonb),
    'conversions', coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'conversion_id', cv.conversion_id,
          'marketing_owner_app_user_id', cv.marketing_owner_app_user_id,
          'marketing_owner_person_id', cv.marketing_owner_person_id,
          'match_tier', cv.match_tier,
          'status', cv.status,
          'protection_expires_at', public.crm__internal_iso_utc(cv.protection_expires_at),
          'worker_id', cv.worker_id,
          'entry_id', cv.entry_id,
          'candidate_entry_id', cv.candidate_entry_id,
          'target_project_id', cv.target_project_id,
          'match_confidence_note', cv.match_confidence_note,
          'reconcile_reason', cv.reconcile_reason,
          'reconciled_at', public.crm__internal_iso_utc(cv.reconciled_at),
          'confirmed_at', public.crm__internal_iso_utc(cv.confirmed_at),
          'version', cv.version
        )
        order by cv.created_at desc, cv.conversion_id desc
      )
        from public.crm_conversions cv
       where cv.care_cycle_id = v_cycle.care_cycle_id
    ), '[]'::jsonb)
  );
end;
$function$;

revoke all on function public.crm_get_care_cycle_detail_v1(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_get_care_cycle_detail_v1(uuid, uuid, uuid)
  to service_role;

-- 9.3. crm_get_today_workspace_v1 (exact 2-arg signature)
create or replace function public.crm_get_today_workspace_v1(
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
  v_access jsonb;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today_vn date := (v_now at time zone 'Asia/Ho_Chi_Minh')::date;
  v_can_manage boolean;
  v_can_self_claim boolean;
  v_counts jsonb;
  v_due_cycles jsonb := '[]'::jsonb;
  v_today_appts jsonb := '[]'::jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);
  v_can_self_claim := coalesce((v_access->>'can_self_claim_queue')::boolean, false);

  v_counts := pg_catalog.jsonb_build_object(
    'overdue_callbacks', (
      select pg_catalog.count(*)::integer
        from public.crm_care_cycles c
       where c.queue_state = 'ASSIGNED'
         and c.assigned_app_user_id = p_app_user_id
         and c.next_action_due_at is not null
         and c.next_action_due_at < v_now
    ),
    'due_today_callbacks', (
      select pg_catalog.count(*)::integer
        from public.crm_care_cycles c
       where c.queue_state = 'ASSIGNED'
         and c.assigned_app_user_id = p_app_user_id
         and c.next_action_due_at is not null
         and (c.next_action_due_at at time zone 'Asia/Ho_Chi_Minh')::date = v_today_vn
    ),
    'new_inbound_touches', (
      select pg_catalog.count(*)::integer
        from public.crm_care_cycles c
       where c.queue_state = 'ASSIGNED'
         and c.assigned_app_user_id = p_app_user_id
         and c.has_new_inbound_touch = true
    ),
    'today_interviews', (
      select pg_catalog.count(*)::integer
        from public.crm_appointments a
        join public.crm_care_cycles c on c.care_cycle_id = a.care_cycle_id
       where c.queue_state = 'ASSIGNED'
         and c.assigned_app_user_id = p_app_user_id
         and a.appointment_kind = 'INTERVIEW'
         and a.status = 'SCHEDULED'
         and a.scheduled_date_vn = v_today_vn
    ),
    'today_joinings', (
      select pg_catalog.count(*)::integer
        from public.crm_appointments a
        join public.crm_care_cycles c on c.care_cycle_id = a.care_cycle_id
       where c.queue_state = 'ASSIGNED'
         and c.assigned_app_user_id = p_app_user_id
         and a.appointment_kind = 'JOINING'
         and a.status = 'SCHEDULED'
         and a.scheduled_date_vn = v_today_vn
    ),
    'my_assigned_open', (
      select pg_catalog.count(*)::integer
        from public.crm_care_cycles c
       where c.queue_state = 'ASSIGNED'
         and c.assigned_app_user_id = p_app_user_id
    ),
    'queued_available', case
      when v_can_manage or v_can_self_claim then (
        select pg_catalog.count(*)::integer
          from public.crm_care_cycles c
         where c.queue_state = 'QUEUED'
      )
      else 0
    end,
    'pending_reconcile', case
      when v_can_manage then (
        select pg_catalog.count(*)::integer
          from public.crm_conversions cv
         where cv.status = 'PENDING_RECONCILE'
      )
      else 0
    end
  );

  select coalesce(
    pg_catalog.jsonb_agg(sub.item order by sub.has_inbound desc, sub.due_sort asc nulls last, sub.created_at desc),
    '[]'::jsonb
  )
    into v_due_cycles
    from (
      select
        c.has_new_inbound_touch as has_inbound,
        c.next_action_due_at as due_sort,
        c.created_at,
        pg_catalog.jsonb_build_object(
          'care_cycle_id', c.care_cycle_id,
          'contact_id', c.contact_id,
          'full_name', ct.full_name,
          'primary_phone', (
            select cp.phone_normalized
              from public.crm_contact_phones cp
             where cp.contact_id = ct.contact_id and cp.active = true
             order by cp.is_primary desc, cp.created_at asc
             limit 1
          ),
          'stage', c.stage,
          'assignment_origin', c.assignment_origin,
          'priority_reclaim_due_at', public.crm__internal_iso_utc(c.priority_reclaim_due_at),
          'previous_assigned_app_user_id', c.previous_assigned_app_user_id,
          'last_reclaim_reason', c.last_reclaim_reason,
          'reclaimed_to_pool_count', c.reclaimed_to_pool_count,
          'last_outcome_code', c.last_outcome_code,
          'next_action_due_at', public.crm__internal_iso_utc(c.next_action_due_at),
          'has_new_inbound_touch', c.has_new_inbound_touch,
          'reapplied_after_dnc', c.reapplied_after_dnc,
          'target_project_id', c.target_project_id,
          'target_project_name', prj.display_name,
          'version', c.version,
          'tags', coalesce((
            select pg_catalog.jsonb_agg(
              pg_catalog.jsonb_build_object(
                'tag_id', t.tag_id,
                'code', t.code,
                'label', t.label,
                'color_key', t.color_key,
                'stage_hint', t.stage_hint
              )
              order by t.sort_order asc, t.label asc, t.tag_id asc
            )
              from public.crm_care_cycle_tags cct
              join public.crm_tags t on t.tag_id = cct.tag_id
             where cct.care_cycle_id = c.care_cycle_id
          ), '[]'::jsonb)
        ) as item
      from public.crm_care_cycles c
      join public.crm_contacts ct on ct.contact_id = c.contact_id
      left join public.direct_entry_projects prj on prj.project_id = c.target_project_id
     where c.queue_state = 'ASSIGNED'
       and c.assigned_app_user_id = p_app_user_id
       and (
         c.has_new_inbound_touch = true
         or c.next_action_due_at is null
         or (c.next_action_due_at at time zone 'Asia/Ho_Chi_Minh')::date <= v_today_vn
       )
     order by c.has_new_inbound_touch desc, c.next_action_due_at asc nulls last, c.created_at desc
     limit 50
    ) sub;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'appointment_id', a.appointment_id,
        'care_cycle_id', a.care_cycle_id,
        'contact_id', a.contact_id,
        'full_name', ct.full_name,
        'appointment_kind', a.appointment_kind,
        'status', a.status,
        'scheduled_at', public.crm__internal_iso_utc(a.scheduled_at),
        'scheduled_date_vn', a.scheduled_date_vn,
        'target_project_id', a.target_project_id,
        'target_project_name', prj.display_name,
        'handoff_phone_normalized', a.handoff_phone_normalized,
        'note', a.note,
        'version', a.version
      )
      order by a.scheduled_at asc, a.appointment_id asc
    ),
    '[]'::jsonb
  )
    into v_today_appts
    from public.crm_appointments a
    join public.crm_care_cycles c on c.care_cycle_id = a.care_cycle_id
    join public.crm_contacts ct on ct.contact_id = a.contact_id
    left join public.direct_entry_projects prj on prj.project_id = a.target_project_id
   where c.queue_state = 'ASSIGNED'
     and c.assigned_app_user_id = p_app_user_id
     and a.status = 'SCHEDULED'
     and a.scheduled_date_vn = v_today_vn;

  return pg_catalog.jsonb_build_object(
    'today_vn', v_today_vn,
    'counts', v_counts,
    'due_cycles', v_due_cycles,
    'today_appointments', v_today_appts
  );
end;
$function$;

revoke all on function public.crm_get_today_workspace_v1(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_get_today_workspace_v1(uuid, uuid)
  to service_role;

-- 9.4. crm_list_conversations_v1 (exact 9-arg signature)
create or replace function public.crm_list_conversations_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_bucket text default null,
  p_channel_kind text default null,
  p_assigned_app_user_id uuid default null,
  p_only_sla_breached boolean default false,
  p_search text default null,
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
  v_can_manage boolean;
  v_can_self_claim boolean;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_sla_cutoff timestamptz := v_now - interval '10 minutes';
  v_bucket text := nullif(pg_catalog.upper(pg_catalog.btrim(p_bucket)), '');
  v_channel_kind text := nullif(pg_catalog.upper(pg_catalog.btrim(p_channel_kind)), '');
  v_search_folded text := nullif(public.crm__internal_fold_vietnamese(p_search), '');
  v_search_digits text := nullif(pg_catalog.regexp_replace(coalesce(p_search, ''), '[^0-9]+', '', 'g'), '');
  v_page integer := coalesce(p_page, 1);
  v_page_size integer := coalesce(p_page_size, 20);
  v_offset bigint;
  v_total_count integer := 0;
  v_total_pages integer := 0;
  v_items jsonb := '[]'::jsonb;
  v_bucket_counts jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);
  v_can_self_claim := coalesce((v_access->>'can_self_claim_queue')::boolean, false);

  if v_channel_kind is not null and v_channel_kind not in ('ZALO_OA', 'FACEBOOK_PAGE') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_page < 1 or v_page_size not between 1 and 100 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if v_can_manage then
    v_bucket := coalesce(v_bucket, 'ALL');
    if v_bucket not in (
      'ALL', 'NEEDS_ASSIGNMENT', 'BOT_ACTIVE', 'HUMAN_ACTIVE',
      'CAPTURED_OR_CONVERTED', 'MY_ASSIGNED', 'CLAIMABLE_QUEUE'
    ) then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
  else
    v_bucket := coalesce(v_bucket, 'MY_ASSIGNED');
    if v_bucket not in ('MY_ASSIGNED', 'CLAIMABLE_QUEUE') then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
    if v_bucket = 'CLAIMABLE_QUEUE' and not v_can_self_claim then
      raise exception 'CRM_SELF_CLAIM_DISABLED' using errcode = 'PT403';
    end if;
    if p_assigned_app_user_id is not null and p_assigned_app_user_id <> p_app_user_id then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
  end if;

  v_offset := (v_page::bigint - 1) * v_page_size::bigint;

  with base as (
    select
      cv.conversation_id,
      cv.channel_account_id,
      ca.channel_kind,
      ca.display_name as channel_display_name,
      ca.external_account_id,
      cv.external_user_id,
      cv.external_display_name,
      cv.external_avatar_url,
      cv.contact_id,
      ct.full_name as contact_full_name,
      ct.full_name_folded,
      ct.do_not_contact,
      coalesce(c.care_cycle_id, cv.care_cycle_id) as care_cycle_id,
      c.queue_state,
      c.stage,
      c.assigned_app_user_id,
      c.assignment_origin,
      c.priority_reclaim_due_at,
      c.previous_assigned_app_user_id,
      c.last_reclaim_reason,
      c.reclaimed_to_pool_count,
      c.target_project_id,
      cv.has_phone,
      cv.inbound_turn_count,
      cv.needs_human_attention,
      cv.handover_mode,
      case
        when cv.handover_mode = 'HUMAN_TALKING'
             and cv.human_active_until is not null
             and cv.human_active_until > v_now
          then 'HUMAN_TALKING'
        else 'BOT_ACTIVE'
      end as effective_handover_mode,
      cv.human_active_until,
      cv.window_free_until,
      cv.window_api_until,
      (cv.window_free_until is not null and cv.window_free_until > v_now) as free_window_open,
      (cv.window_api_until is not null and cv.window_api_until > v_now) as api_window_open,
      cv.unread_count,
      cv.last_customer_message_at,
      cv.last_outbound_at,
      cv.first_agent_reply_at,
      cv.waiting_agent_reply_since,
      (
        cv.waiting_agent_reply_since is not null
        and cv.waiting_agent_reply_since <= v_sla_cutoff
        and coalesce(c.queue_state, 'OPEN') <> 'CLOSED'
      ) as sla_breached,
      cv.last_message_preview,
      cv.last_message_at,
      cv.version,
      (c.care_cycle_id is not null and c.queue_state = 'ASSIGNED') as is_assigned_open,
      (c.care_cycle_id is not null and c.queue_state = 'ASSIGNED' and c.assigned_app_user_id = p_app_user_id) as is_assigned_to_me,
      (
        not (c.care_cycle_id is not null and c.queue_state = 'ASSIGNED')
        and (c.queue_state = 'QUEUED' or cv.needs_human_attention = true)
      ) as is_needs_assignment,
      (
        not (c.care_cycle_id is not null and c.queue_state = 'ASSIGNED')
        and coalesce(c.queue_state, 'NONE') <> 'CLOSED'
        and not (
          cv.handover_mode = 'HUMAN_TALKING'
          and cv.human_active_until is not null
          and cv.human_active_until > v_now
        )
      ) as is_bot_active,
      (
        (c.care_cycle_id is not null and c.queue_state = 'ASSIGNED')
        or (
          cv.handover_mode = 'HUMAN_TALKING'
          and cv.human_active_until is not null
          and cv.human_active_until > v_now
        )
      ) as is_human_active,
      (cv.has_phone = true or c.stage = 'CONVERTED') as is_captured_or_converted
    from public.crm_conversations cv
    join public.crm_channel_accounts ca
      on ca.channel_account_id = cv.channel_account_id
    join public.crm_contacts ct
      on ct.contact_id = cv.contact_id
    left join lateral (
      select c0.*
        from public.crm_care_cycles c0
       where c0.contact_id = cv.contact_id
         and (
           c0.queue_state in ('ASSIGNED', 'QUEUED')
           or c0.care_cycle_id = cv.care_cycle_id
         )
       order by (c0.queue_state in ('ASSIGNED', 'QUEUED')) desc,
                (c0.care_cycle_id = cv.care_cycle_id) desc,
                c0.created_at desc
       limit 1
    ) c on true
   where (v_channel_kind is null or ca.channel_kind = v_channel_kind)
     and (
       v_can_manage
       or (c.care_cycle_id is not null and c.queue_state = 'ASSIGNED' and c.assigned_app_user_id = p_app_user_id)
       or (
         v_can_self_claim
         and not (c.care_cycle_id is not null and c.queue_state = 'ASSIGNED')
         and (c.queue_state = 'QUEUED' or cv.needs_human_attention = true)
       )
     )
  ),
  filtered as (
    select
      b.*,
      (not v_can_manage and not b.is_assigned_to_me) as must_mask
    from base b
    where (
            (v_bucket = 'ALL')
            or (v_bucket = 'NEEDS_ASSIGNMENT' and b.is_needs_assignment)
            or (v_bucket = 'BOT_ACTIVE' and b.is_bot_active)
            or (v_bucket = 'HUMAN_ACTIVE' and b.is_human_active)
            or (v_bucket = 'CAPTURED_OR_CONVERTED' and b.is_captured_or_converted)
            or (v_bucket = 'MY_ASSIGNED' and b.is_assigned_to_me)
            or (v_bucket = 'CLAIMABLE_QUEUE' and b.is_needs_assignment)
          )
      and (p_assigned_app_user_id is null or b.assigned_app_user_id = p_assigned_app_user_id)
      and (not coalesce(p_only_sla_breached, false) or b.sla_breached = true)
      and (
        v_search_folded is null
        or b.full_name_folded like '%' || v_search_folded || '%'
        or public.crm__internal_fold_vietnamese(b.external_display_name) like '%' || v_search_folded || '%'
        or (
          v_search_digits is not null
          and exists (
            select 1
              from public.crm_contact_phones cp
             where cp.contact_id = b.contact_id
               and cp.active = true
               and (
                 case
                   when not v_can_manage and not b.is_assigned_to_me then
                     pg_catalog.char_length(v_search_digits) = 4
                     and pg_catalog.right(cp.phone_normalized, 4) = v_search_digits
                   else
                     pg_catalog.char_length(v_search_digits) >= 3
                     and cp.phone_normalized like '%' || v_search_digits || '%'
                 end
               )
          )
        )
      )
  )
  select
    (
      select case
        when v_can_manage then pg_catalog.jsonb_build_object(
          'all', pg_catalog.count(*)::integer,
          'needs_assignment', pg_catalog.count(*) filter (where b.is_needs_assignment)::integer,
          'bot_active', pg_catalog.count(*) filter (where b.is_bot_active)::integer,
          'human_active', pg_catalog.count(*) filter (where b.is_human_active)::integer,
          'sla_breached', pg_catalog.count(*) filter (where b.is_human_active and b.sla_breached)::integer,
          'captured_or_converted', pg_catalog.count(*) filter (where b.is_captured_or_converted)::integer,
          'my_assigned', pg_catalog.count(*) filter (where b.is_assigned_to_me)::integer,
          'claimable_queue', pg_catalog.count(*) filter (where b.is_needs_assignment)::integer
        )
        else pg_catalog.jsonb_build_object(
          'my_assigned', pg_catalog.count(*) filter (where b.is_assigned_to_me)::integer,
          'claimable_queue', case
            when v_can_self_claim then pg_catalog.count(*) filter (where b.is_needs_assignment)::integer
            else 0
          end,
          'sla_breached', pg_catalog.count(*) filter (where b.is_assigned_to_me and b.sla_breached)::integer
        )
      end
      from base b
    ),
    (select pg_catalog.count(*)::integer from filtered),
    coalesce((
      select pg_catalog.jsonb_agg(sub.item order by sub.ord)
        from (
          select
            row_number() over (
              order by f.sla_breached desc,
                       f.needs_human_attention desc,
                       (f.unread_count > 0) desc,
                       f.last_message_at desc,
                       f.conversation_id desc
            ) as ord,
            pg_catalog.jsonb_build_object(
              'conversation_id', f.conversation_id,
              'channel_account_id', f.channel_account_id,
              'channel_kind', f.channel_kind,
              'channel_display_name', f.channel_display_name,
              'external_account_id', f.external_account_id,
              'external_user_id', f.external_user_id,
              'external_display_name', f.external_display_name,
              'external_avatar_url', f.external_avatar_url,
              'contact_id', f.contact_id,
              'contact_full_name', f.contact_full_name,
              'primary_phone', (
                select case
                  when f.must_mask then public.crm__internal_mask_phone(cp.phone_normalized)
                  else cp.phone_normalized
                end
                  from public.crm_contact_phones cp
                 where cp.contact_id = f.contact_id and cp.active = true
                 order by cp.is_primary desc, cp.created_at asc
                 limit 1
              ),
              'phone_masked', f.must_mask,
              'has_phone', f.has_phone,
              'do_not_contact', f.do_not_contact,
              'care_cycle_id', f.care_cycle_id,
              'queue_state', f.queue_state,
              'stage', f.stage,
              'assigned_app_user_id', f.assigned_app_user_id,
              'assigned_display_name', au.display_name,
              'assignment_origin', f.assignment_origin,
              'priority_reclaim_due_at', public.crm__internal_iso_utc(f.priority_reclaim_due_at),
              'previous_assigned_app_user_id', f.previous_assigned_app_user_id,
              'last_reclaim_reason', f.last_reclaim_reason,
              'reclaimed_to_pool_count', f.reclaimed_to_pool_count,
              'target_project_id', f.target_project_id,
              'target_project_name', prj.display_name,
              'inbound_turn_count', f.inbound_turn_count,
              'needs_human_attention', f.needs_human_attention,
              'handover_mode', f.handover_mode,
              'effective_handover_mode', f.effective_handover_mode,
              'human_active_until', public.crm__internal_iso_utc(f.human_active_until),
              'window_free_until', public.crm__internal_iso_utc(f.window_free_until),
              'window_api_until', public.crm__internal_iso_utc(f.window_api_until),
              'free_window_open', f.free_window_open,
              'api_window_open', f.api_window_open,
              'unread_count', f.unread_count,
              'last_customer_message_at', public.crm__internal_iso_utc(f.last_customer_message_at),
              'last_outbound_at', public.crm__internal_iso_utc(f.last_outbound_at),
              'first_agent_reply_at', public.crm__internal_iso_utc(f.first_agent_reply_at),
              'waiting_agent_reply_since', public.crm__internal_iso_utc(f.waiting_agent_reply_since),
              'sla_breached', f.sla_breached,
              'last_message_preview', case
                when f.must_mask then public.crm__internal_redact_phones_in_text(f.last_message_preview)
                else f.last_message_preview
              end,
              'last_message_at', public.crm__internal_iso_utc(f.last_message_at),
              'version', f.version,
              'tags', case
                when f.care_cycle_id is null then '[]'::jsonb
                else coalesce((
                  select pg_catalog.jsonb_agg(
                    pg_catalog.jsonb_build_object(
                      'tag_id', t.tag_id,
                      'code', t.code,
                      'label', t.label,
                      'color_key', t.color_key,
                      'stage_hint', t.stage_hint
                    )
                    order by t.sort_order asc, t.label asc, t.tag_id asc
                  )
                    from public.crm_care_cycle_tags cct
                    join public.crm_tags t on t.tag_id = cct.tag_id
                   where cct.care_cycle_id = f.care_cycle_id
                ), '[]'::jsonb)
              end
            ) as item
          from filtered f
          left join public.direct_entry_app_users au on au.app_user_id = f.assigned_app_user_id
          left join public.direct_entry_projects prj on prj.project_id = f.target_project_id
          order by f.sla_breached desc,
                   f.needs_human_attention desc,
                   (f.unread_count > 0) desc,
                   f.last_message_at desc,
                   f.conversation_id desc
          limit v_page_size
          offset v_offset
        ) sub
    ), '[]'::jsonb)
  into v_bucket_counts, v_total_count, v_items;

  v_total_pages := case
    when v_total_count = 0 then 0
    else ((v_total_count + v_page_size - 1) / v_page_size)::integer
  end;

  return pg_catalog.jsonb_build_object(
    'bucket', v_bucket,
    'bucket_counts', v_bucket_counts,
    'items', v_items,
    'pagination', pg_catalog.jsonb_build_object(
      'page', v_page,
      'page_size', v_page_size,
      'total_count', coalesce(v_total_count, 0),
      'total_pages', coalesce(v_total_pages, 0)
    )
  );
end;
$function$;

revoke all on function public.crm_list_conversations_v1(
  uuid, uuid, text, text, uuid, boolean, text, integer, integer
) from public, anon, authenticated, service_role;
grant execute on function public.crm_list_conversations_v1(
  uuid, uuid, text, text, uuid, boolean, text, integer, integer
) to service_role;

-- 9.5. crm_get_conversation_thread_v1 (exact 6-arg signature)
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
  v_can_self_claim boolean;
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
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);
  v_can_self_claim := coalesce((v_access->>'can_self_claim_queue')::boolean, false);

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

  v_is_assigned_open := (v_cycle_found and v_cycle.queue_state = 'ASSIGNED');
  v_is_assigned_to_me := (v_is_assigned_open and v_cycle.assigned_app_user_id = p_app_user_id);

  if not v_can_manage then
    if v_is_assigned_open and not v_is_assigned_to_me then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
    if not v_is_assigned_open and not v_can_self_claim then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
  end if;

  v_mask := (not v_can_manage and not v_is_assigned_to_me);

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
          'sender_display_name', m.sender_display_name,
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
    'cycle', case
      when not v_cycle_found then null
      else pg_catalog.jsonb_build_object(
        'care_cycle_id', v_cycle.care_cycle_id,
        'queue_state', v_cycle.queue_state,
        'stage', v_cycle.stage,
        'assigned_app_user_id', v_cycle.assigned_app_user_id,
        'assigned_display_name', (
          select u.display_name from public.direct_entry_app_users u where u.app_user_id = v_cycle.assigned_app_user_id
        ),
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

-- =============================================================================
-- SECTION 10: Fail-Closed Ownership, RLS, ACL & Self-Check `$postcheck$`
-- =============================================================================

do $postcheck$
declare
  v_all_crm_tables text[] := array[
    'crm_policy_settings',
    'crm_policy_revisions',
    'crm_filter_presets',
    'crm_contacts',
    'crm_contact_phones',
    'crm_campaigns',
    'crm_care_cycles',
    'crm_lead_sources',
    'crm_contact_attempts',
    'crm_appointments',
    'crm_conversions',
    'crm_idempotency_ledger',
    'crm_tags',
    'crm_care_cycle_tags',
    'crm_channel_accounts',
    'crm_conversations',
    'crm_conversation_messages',
    'crm_assignment_events',
    'crm_agent_dispatch_weights'
  ];
  v_phase4_tables text[] := array[
    'crm_assignment_events',
    'crm_agent_dispatch_weights'
  ];
  v_phase4_public_rpcs text[] := array[
    'public.crm_get_policy_and_presets_v1(uuid, uuid)',
    'public.crm_update_policy_settings_v1(uuid, uuid, integer, integer, integer, integer, integer, integer, integer, text[], boolean, text, text, boolean, integer, boolean, integer, boolean)',
    'public.crm_create_manual_lead_v1(uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, text, integer, text, boolean, boolean, text)',
    'public.crm_get_today_workspace_v1(uuid, uuid)',
    'public.crm_list_care_cycles_v2(uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer, uuid[], text)',
    'public.crm_get_care_cycle_detail_v1(uuid, uuid, uuid)',
    'public.crm_assign_or_claim_cycles_v1(uuid, uuid, text, uuid[], uuid, integer, text, text)',
    'public.crm_record_contact_attempt_v1(uuid, uuid, uuid, integer, text, text, text, boolean, text, timestamp with time zone, text, text, text, boolean, text, text)',
    'public.crm_resolve_reconcile_conversion_v1(uuid, uuid, uuid, integer, text, text, uuid, text)',
    'public.crm_ingest_webhook_event_v1(text, text, text, text, text, text, text, jsonb, text, text, text, text, text, timestamp with time zone)',
    'public.crm_attach_phone_to_social_contact_v1(uuid, uuid, uuid, text, boolean, text)',
    'public.crm_enqueue_offboarding_candidates_v1(uuid, uuid, uuid[], boolean, text, uuid, uuid, text)',
    'public.crm_list_conversations_v1(uuid, uuid, text, text, uuid, boolean, text, integer, integer)',
    'public.crm_get_conversation_thread_v1(uuid, uuid, uuid, uuid, uuid, integer)',
    'public.crm_assign_or_claim_conversation_v1(uuid, uuid, text, uuid, uuid, text, text)',
    'public.crm_reclaim_expired_priority_cycles_internal_v1(integer)',
    'public.crm_list_dispatch_weights_v1(uuid, uuid)',
    'public.crm_upsert_dispatch_weight_v1(uuid, uuid, uuid, numeric, boolean, integer, text, integer, text)',
    'public.crm_record_outbound_message_v1(uuid, uuid, uuid, uuid, uuid, uuid, text, text, text, text, jsonb, text, text, text)',
    'public.crm_peek_idempotency_v1(uuid, uuid, text, text)',
    'public.recruitment_post_public_portal_apply_v1(text, text, text, text)'
  ];
  v_target_owner_oid oid;
  v_target_owner name;
  v_can_set_owner boolean := false;
  v_tbl text;
  v_sig text;
  v_oid oid;
  v_rec record;
  v_actual_table_count integer;
  v_actual_public_crm_rpc_count integer;
  v_update_policy_overload_count integer;
begin
  select c.relowner, r.rolname
    into v_target_owner_oid, v_target_owner
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entries'::pg_catalog.regclass;

  if v_target_owner_oid is null or v_target_owner is null then
    raise exception 'CRM V1 Phase 4 postcheck failed: public.direct_entries owner missing' using errcode = '55000';
  end if;

  v_can_set_owner := pg_catalog.pg_has_role(current_user, v_target_owner_oid, 'SET');

  -- 1. Verify exact set of 19 public.crm_* tables + FORCE RLS / 0 grants / 0 policies / owner alignment on new tables
  select pg_catalog.count(*)::integer
    into v_actual_table_count
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public'
     and c.relkind = 'r'
     and c.relname like 'crm\_%' escape '\';

  if v_actual_table_count <> pg_catalog.array_length(v_all_crm_tables, 1) then
    raise exception 'CRM V1 Phase 4 postcheck failed: expected % crm_* tables, found %',
      pg_catalog.array_length(v_all_crm_tables, 1), v_actual_table_count
      using errcode = '55000';
  end if;

  foreach v_tbl in array v_phase4_tables loop
    v_oid := pg_catalog.to_regclass('public.' || v_tbl);
    if v_oid is null then
      raise exception 'CRM V1 Phase 4 postcheck failed: table public.% missing', v_tbl using errcode = '55000';
    end if;

    select c.relowner, c.relrowsecurity, c.relforcerowsecurity, c.relacl
      into v_rec
      from pg_catalog.pg_class c
     where c.oid = v_oid;

    if v_can_set_owner and v_rec.relowner is distinct from v_target_owner_oid then
      execute pg_catalog.format('alter table public.%I owner to %I', v_tbl, v_target_owner);
      select c.relowner, c.relrowsecurity, c.relforcerowsecurity, c.relacl
        into v_rec
        from pg_catalog.pg_class c
       where c.oid = v_oid;
    end if;

    if v_can_set_owner and v_rec.relowner is distinct from v_target_owner_oid then
      raise exception 'CRM V1 Phase 4 postcheck failed: owner mismatch on public.%', v_tbl using errcode = '55000';
    end if;

    if not coalesce(v_rec.relrowsecurity, false) or not coalesce(v_rec.relforcerowsecurity, false) then
      raise exception 'CRM V1 Phase 4 postcheck failed: FORCE RLS missing on public.%', v_tbl using errcode = '55000';
    end if;

    if exists (
      select 1
        from pg_catalog.aclexplode(coalesce(v_rec.relacl, pg_catalog.acldefault('r', v_rec.relowner))) a
        left join pg_catalog.pg_roles r on r.oid = a.grantee
       where a.grantee = 0
          or r.rolname in ('anon', 'authenticated', 'service_role')
    ) then
      raise exception 'CRM V1 Phase 4 postcheck failed: non-zero table grants on public.%', v_tbl using errcode = '55000';
    end if;

    if exists (
      select 1 from pg_catalog.pg_policy pol where pol.polrelid = v_oid
    ) then
      raise exception 'CRM V1 Phase 4 postcheck failed: unexpected RLS policy on public.%', v_tbl using errcode = '55000';
    end if;
  end loop;

  -- 2. Verify triggers & check constraints
  if not exists (
    select 1
      from pg_catalog.pg_trigger tg
     where tg.tgrelid = 'public.crm_assignment_events'::pg_catalog.regclass
       and tg.tgname = 'crm_assignment_events_immutable'
       and not tg.tgisinternal
  ) then
    raise exception 'CRM V1 Phase 4 postcheck failed: append-only trigger missing on crm_assignment_events' using errcode = '55000';
  end if;

  if not exists (
    select 1
      from pg_catalog.pg_trigger tg
     where tg.tgrelid = 'public.direct_entry_employment_status_events'::pg_catalog.regclass
       and tg.tgname = 'crm_direct_entry_employment_status_offboarding_trg'
       and not tg.tgisinternal
  ) then
    raise exception 'CRM V1 Phase 4 postcheck failed: offboarding trigger missing on direct_entry_employment_status_events' using errcode = '55000';
  end if;

  if not exists (
    select 1
      from pg_catalog.pg_constraint con
     where con.conrelid = 'public.crm_care_cycles'::pg_catalog.regclass
       and con.conname = 'crm_care_cycles_priority_reclaim_state_chk'
  ) then
    raise exception 'CRM V1 Phase 4 postcheck failed: priority reclaim state check constraint missing' using errcode = '55000';
  end if;

  -- 3. Verify zero overload on crm_update_policy_settings_v1 and exact 43 public crm_* RPCs
  select pg_catalog.count(*)::integer
    into v_update_policy_overload_count
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname = 'crm_update_policy_settings_v1';

  if v_update_policy_overload_count <> 1 then
    raise exception 'CRM V1 Phase 4 postcheck failed: expected exactly 1 crm_update_policy_settings_v1 routine, found %',
      v_update_policy_overload_count
      using errcode = '55000';
  end if;

  select pg_catalog.count(*)::integer
    into v_actual_public_crm_rpc_count
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname like 'crm\_%' escape '\'
     and p.proname not like 'crm\_\_internal\_%' escape '\';

  if v_actual_public_crm_rpc_count <> 43 then
    raise exception 'CRM V1 Phase 4 postcheck failed: expected 43 public crm_* RPCs, found %',
      v_actual_public_crm_rpc_count
      using errcode = '55000';
  end if;

  -- 4. Verify all new/updated public RPCs: owner aligned, SECURITY DEFINER, search_path, service_role EXECUTE ONLY
  foreach v_sig in array v_phase4_public_rpcs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'CRM V1 Phase 4 postcheck failed: missing RPC %', v_sig using errcode = '55000';
    end if;

    select p.proowner, p.prosecdef, p.proconfig, p.proacl
      into v_rec
      from pg_catalog.pg_proc p
     where p.oid = v_oid;

    if v_can_set_owner and v_rec.proowner is distinct from v_target_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_target_owner);
      select p.proowner, p.prosecdef, p.proconfig, p.proacl
        into v_rec
        from pg_catalog.pg_proc p
       where p.oid = v_oid;
    end if;

    if v_can_set_owner and v_rec.proowner is distinct from v_target_owner_oid then
      raise exception 'CRM V1 Phase 4 postcheck failed: owner mismatch on %', v_sig using errcode = '55000';
    end if;

    if not coalesce(v_rec.prosecdef, false)
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[]))) then
      raise exception 'CRM V1 Phase 4 postcheck failed: SECURITY DEFINER / search_path invalid on %', v_sig using errcode = '55000';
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
      raise exception 'CRM V1 Phase 4 postcheck failed: RPC ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;

  -- 5. Verify all crm__internal_* functions: owner aligned, safe search_path, ZERO execute grants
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

    if v_rec.prosecdef
       and not (
         'search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[]))
         or 'search_path=pg_catalog' = any(coalesce(v_rec.proconfig, array[]::text[]))
       ) then
      raise exception 'CRM V1 Phase 4 postcheck failed: unsafe search_path on internal %', v_rec.sig using errcode = '55000';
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
      raise exception 'CRM V1 Phase 4 postcheck failed: internal function % has non-zero EXECUTE grant', v_rec.sig using errcode = '55000';
    end if;
  end loop;
end
$postcheck$;

commit;

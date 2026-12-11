-- =============================================================================
-- CRM V1: Resolve Canonical Staff Full Names Across CRM Catalogs, Inbox & Workspace RPCs
-- (append-only forward migration)
-- =============================================================================
-- Root cause:
--   public.direct_entry_app_users.display_name was originally backfilled from
--   split_part(auth.users.email, '@', 1) (e.g. anhnh.td, haynt.td, maynt.td),
--   and later organization_persons backfill populated organization_persons.full_name
--   without rewriting direct_entry_app_users.display_name. All CRM RPCs previously
--   read raw direct_entry_app_users.display_name directly.
--
-- Scope:
--   1. Add internal helper public.crm__internal_resolve_user_display_name(uuid)
--      (SECURITY DEFINER, STABLE, search_path = pg_catalog, public, 0 EXECUTE grants).
--   2. Update all 19 CRM RPCs returning or snapshotting staff display names to use
--      public.crm__internal_resolve_user_display_name(...), preserving exact signatures,
--      volatility, JSON shapes, and service_role-only ACLs.
--   3. Fail-closed postcheck verifying owner alignment, 0 overloads, exact 56 public
--      crm_* RPCs, and strict ACLs.
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Internal Canonical Staff Full-Name Resolver
-- =============================================================================
-- Resolution precedence (aligned with organization_persons, recruiters,
-- salary_advance__internal_actor_display_name, and work_report__internal_user_display_name):
--   1. Active linked organization_persons.full_name (when not login/code/UUID-like)
--   2. Verified linked recruiters.display_name (prioritizing current + active)
--   3. Unambiguous recruiters.personnel_code match on login_id or login/code-like display_name
--   4. Non-login-like direct_entry_app_users.display_name
--   5. Deterministic fallback to direct_entry_app_users.display_name / person / recruiter / login_id
-- =============================================================================

create or replace function public.crm__internal_resolve_user_display_name(
  p_app_user_id uuid
)
returns text
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth_subject uuid;
  v_user_display_name text;
  v_login_id text;
  v_person_full_name text;
  v_person_code text;
  v_linked_display_name text;
  v_linked_personnel_code text;
  v_matched_display_name text;
  v_matched_personnel_code text;
  v_lookup_code text;
begin
  if p_app_user_id is null then
    return null;
  end if;

  select u.auth_subject,
         nullif(pg_catalog.btrim(coalesce(u.display_name, '')), '')
    into v_auth_subject, v_user_display_name
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id;

  if not found then
    return null;
  end if;

  select pg_catalog.lower(
           nullif(
             pg_catalog.btrim(
               pg_catalog.split_part(
                 coalesce(pg_catalog.to_jsonb(au)->>'email', ''),
                 pg_catalog.chr(64),
                 1
               )
             ),
             ''
           )
         )
    into v_login_id
    from auth.users au
   where au.id = v_auth_subject;

  -- Priority 1: Active linked organization_persons.full_name (ACTIVE status first, then latest link).
  select nullif(pg_catalog.btrim(coalesce(p.full_name, '')), ''),
         nullif(pg_catalog.btrim(coalesce(p.employee_code, '')), '')
    into v_person_full_name, v_person_code
    from public.organization_account_person_links l
    join public.organization_persons p
      on p.person_id = l.person_id
   where l.app_user_id = p_app_user_id
     and l.ended_at is null
     and l.started_at <= pg_catalog.clock_timestamp()
   order by (p.status = 'ACTIVE') desc, l.started_at desc, l.link_id desc
   limit 1;

  if v_person_full_name is not null
     and not public.attendance__internal_is_login_or_code_like(
       v_person_full_name,
       v_person_code,
       v_login_id
     ) then
    return pg_catalog.left(v_person_full_name, 256);
  end if;

  -- Priority 2: Verified linked recruiters.display_name (current + active first,
  -- while still resolving historical links when an account was later disabled).
  select nullif(pg_catalog.btrim(coalesce(r.display_name, '')), ''),
         nullif(pg_catalog.btrim(coalesce(r.personnel_code, '')), '')
    into v_linked_display_name, v_linked_personnel_code
    from public.direct_entry_app_user_recruiter_links l
    join public.recruiters r
      on r.recruiter_id = l.recruiter_id
   where l.app_user_id = p_app_user_id
     and l.verified = true
   order by l.is_current desc,
            r.active desc,
            l.valid_from desc nulls last,
            l.link_id desc
   limit 1;

  if v_linked_display_name is not null
     and not public.attendance__internal_is_login_or_code_like(
       v_linked_display_name,
       v_linked_personnel_code,
       v_login_id
     ) then
    return pg_catalog.left(v_linked_display_name, 256);
  end if;

  -- Priority 3: Unambiguous recruiters.personnel_code match (try auth login_id first,
  -- then a distinct login/code-like direct_entry_app_users.display_name if needed).
  for v_lookup_code in
    select code_candidate
      from (
        values
          (1, v_login_id),
          (
            2,
            case
              when v_user_display_name is not null
                   and public.attendance__internal_is_login_or_code_like(v_user_display_name, null, null)
                then pg_catalog.lower(v_user_display_name)
              else null
            end
          )
      ) as cand(ord, code_candidate)
     where code_candidate is not null
     group by code_candidate
     order by pg_catalog.min(ord) asc
  loop
    v_matched_display_name := null;
    v_matched_personnel_code := null;

    select case
             when pg_catalog.count(*) = 1 then pg_catalog.max(nullif(pg_catalog.btrim(coalesce(r.display_name, '')), ''))
             else null
           end,
           case
             when pg_catalog.count(*) = 1 then pg_catalog.max(nullif(pg_catalog.btrim(coalesce(r.personnel_code, '')), ''))
             else null
           end
      into v_matched_display_name, v_matched_personnel_code
      from public.recruiters r
     where r.personnel_code is not null
       and pg_catalog.lower(pg_catalog.btrim(r.personnel_code)) = v_lookup_code;

    if v_matched_display_name is not null
       and not public.attendance__internal_is_login_or_code_like(
         v_matched_display_name,
         v_matched_personnel_code,
         v_login_id
       ) then
      return pg_catalog.left(v_matched_display_name, 256);
    end if;
  end loop;

  -- Priority 4: Non-login-like direct_entry_app_users.display_name.
  if v_user_display_name is not null
     and not public.attendance__internal_is_login_or_code_like(
       v_user_display_name,
       coalesce(v_person_code, v_linked_personnel_code),
       v_login_id
     ) then
    return pg_catalog.left(v_user_display_name, 256);
  end if;

  -- Fallback: preserve a deterministic non-null label when no full name exists anywhere.
  return pg_catalog.left(
    coalesce(v_user_display_name, v_person_full_name, v_linked_display_name, v_login_id),
    256
  );
end;
$function$;

revoke all on function public.crm__internal_resolve_user_display_name(uuid)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 2: Update All 19 CRM RPCs to Resolve Canonical Staff Full Names
-- =============================================================================

-- Updated from 20261209180000_crm_v1_phase2_tags_masking_and_helpers.sql:1574-1740
create or replace function public.crm_get_reference_catalogs_v1(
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
  v_can_manage boolean;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_projects jsonb := '[]'::jsonb;
  v_parks jsonb := '[]'::jsonb;
  v_provinces jsonb := '[]'::jsonb;
  v_campaigns jsonb := '[]'::jsonb;
  v_tags jsonb := '[]'::jsonb;
  v_assignees jsonb := '[]'::jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'ACCESS');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'project_id', p.project_id,
        'display_name', p.display_name
      )
      order by p.display_name asc, p.project_id asc
    ),
    '[]'::jsonb
  )
    into v_projects
    from public.direct_entry_projects p
   where p.active = true;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'province_id', pr.province_id,
        'province_code', pr.province_code,
        'display_name', pr.display_name
      )
      order by pr.display_name asc, pr.province_code asc
    ),
    '[]'::jsonb
  )
    into v_provinces
    from public.administrative_provinces pr
   where pr.active = true;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'industrial_park_id', ip.industrial_park_id,
        'industrial_park_code', ip.industrial_park_code,
        'province_id', ip.province_id,
        'province_name', pr.display_name,
        'display_name', ip.display_name
      )
      order by ip.display_name asc, ip.industrial_park_code asc
    ),
    '[]'::jsonb
  )
    into v_parks
    from public.industrial_parks ip
    join public.administrative_provinces pr on pr.province_id = ip.province_id
   where ip.active = true;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'campaign_id', cm.campaign_id,
        'code', cm.code,
        'name', cm.name,
        'channel_hint', cm.channel_hint,
        'target_project_id', cm.target_project_id,
        'target_industrial_park_id', cm.target_industrial_park_id
      )
      order by pg_catalog.lower(cm.name) asc, cm.campaign_id asc
    ),
    '[]'::jsonb
  )
    into v_campaigns
    from public.crm_campaigns cm
   where cm.active = true;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'tag_id', t.tag_id,
        'code', t.code,
        'label', t.label,
        'color_key', t.color_key,
        'stage_hint', t.stage_hint,
        'sort_order', t.sort_order,
        'is_system_seed', t.is_system_seed,
        'active', t.active
      )
      order by t.sort_order asc, t.label asc, t.tag_id asc
    ),
    '[]'::jsonb
  )
    into v_tags
    from public.crm_tags t
   where t.active = true;

  if v_can_manage then
    select coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'app_user_id', r.app_user_id,
          'display_name', r.display_name,
          'roles', pg_catalog.to_jsonb(r.roles)
        )
        order by r.display_name asc, r.app_user_id asc
      ),
      '[]'::jsonb
    )
      into v_assignees
      from (
        select
          u.app_user_id,
          public.crm__internal_resolve_user_display_name(u.app_user_id) as display_name,
          pg_catalog.array_agg(distinct mr.role_code order by mr.role_code asc) as roles
        from public.direct_entry_app_users u
        join public.authz_user_group_members m
          on m.app_user_id = u.app_user_id
         and m.ended_at is null
         and m.started_at <= v_now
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
         and mr.started_at <= v_now
       where u.enabled = true
         and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
       group by u.app_user_id
      ) r;
  end if;

  return pg_catalog.jsonb_build_object(
    'projects', v_projects,
    'industrial_parks', v_parks,
    'provinces', v_provinces,
    'active_campaigns', v_campaigns,
    'tags', v_tags,
    'crm_assignees', v_assignees
  );
end;
$function$;

revoke all on function public.crm_get_reference_catalogs_v1(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_get_reference_catalogs_v1(uuid, uuid)
  to service_role;

-- Updated from 20261211010000_crm_v1_unified_pool_stop_care_and_management_streamline.sql:2462-2828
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
    if p_assigned_app_user_id is not null and p_assigned_app_user_id is distinct from p_app_user_id then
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
      coalesce(c.archived_to_stop_care, false) as archived_to_stop_care,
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
      (c.care_cycle_id is not null and c.queue_state = 'ASSIGNED' and not coalesce(c.archived_to_stop_care, false)) as is_assigned_open,
      (
        c.care_cycle_id is not null
        and c.queue_state = 'ASSIGNED'
        and c.assigned_app_user_id = p_app_user_id
        and not coalesce(c.archived_to_stop_care, false)
      ) as is_assigned_to_me,
      (
        not coalesce(c.archived_to_stop_care, false)
        and not (c.care_cycle_id is not null and c.queue_state = 'ASSIGNED')
        and (c.queue_state = 'QUEUED' or cv.needs_human_attention = true)
      ) as is_needs_assignment,
      (
        not coalesce(c.archived_to_stop_care, false)
        and not (c.care_cycle_id is not null and c.queue_state = 'ASSIGNED')
        and coalesce(c.queue_state, 'NONE') <> 'CLOSED'
        and not (
          cv.handover_mode = 'HUMAN_TALKING'
          and cv.human_active_until is not null
          and cv.human_active_until > v_now
        )
      ) as is_bot_active,
      (
        (c.care_cycle_id is not null and c.queue_state = 'ASSIGNED' and not coalesce(c.archived_to_stop_care, false))
        or (
          not coalesce(c.archived_to_stop_care, false)
          and cv.handover_mode = 'HUMAN_TALKING'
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
       or (
         c.care_cycle_id is not null
         and c.assigned_app_user_id = p_app_user_id
         and not coalesce(c.archived_to_stop_care, false)
       )
     )
  ),
  filtered as (
    select
      b.*,
      (not v_can_manage and not b.is_assigned_to_me) as must_mask
    from base b
    where (
            (v_bucket = 'ALL' and v_can_manage)
            or (v_bucket = 'NEEDS_ASSIGNMENT' and v_can_manage and b.is_needs_assignment)
            or (v_bucket = 'BOT_ACTIVE' and v_can_manage and b.is_bot_active)
            or (v_bucket = 'HUMAN_ACTIVE' and v_can_manage and b.is_human_active)
            or (v_bucket = 'CAPTURED_OR_CONVERTED' and v_can_manage and b.is_captured_or_converted)
            or (v_bucket = 'MY_ASSIGNED' and b.is_assigned_to_me)
            or (v_bucket = 'CLAIMABLE_QUEUE' and v_can_manage and b.is_needs_assignment)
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
          'claimable_queue', 0,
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
              'assigned_display_name', public.crm__internal_resolve_user_display_name(f.assigned_app_user_id),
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

-- Updated from 20261211010000_crm_v1_unified_pool_stop_care_and_management_streamline.sql:2830-3150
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

  v_is_assigned_open := (v_cycle_found and v_cycle.queue_state = 'ASSIGNED' and not coalesce(v_cycle.archived_to_stop_care, false));
  v_is_assigned_to_me := (v_cycle_found and v_cycle.assigned_app_user_id = p_app_user_id and not coalesce(v_cycle.archived_to_stop_care, false));

  -- Pillar 2: non-managers MUST only access threads whose cycle is assigned to them and not archived to stop-care
  if not v_can_manage then
    if not v_cycle_found
       or v_cycle.assigned_app_user_id is distinct from p_app_user_id
       or coalesce(v_cycle.archived_to_stop_care, false) then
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
          'sender_display_name', case
            when m.sender_kind in ('OUTBOUND_AGENT', 'OUTBOUND_ZNS') and m.sender_app_user_id is not null
              then coalesce(public.crm__internal_resolve_user_display_name(m.sender_app_user_id), m.sender_display_name)
            else m.sender_display_name
          end,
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
        'assigned_display_name', public.crm__internal_resolve_user_display_name(v_cycle.assigned_app_user_id),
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
        'archived_to_stop_care', v_cycle.archived_to_stop_care,
        'stop_care_proposed_at', public.crm__internal_iso_utc(v_cycle.stop_care_proposed_at),
        'stop_care_proposed_reason_code', v_cycle.stop_care_proposed_reason_code,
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

-- Updated from 20261211010000_crm_v1_unified_pool_stop_care_and_management_streamline.sql:3152-3453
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

  if v_action not in ('CLAIM', 'ASSIGN', 'REASSIGN') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  -- Pillar 2: CLAIM is strictly forbidden for non-managers (PT403 CRM_FORBIDDEN)
  if v_action = 'CLAIM' then
    if not v_can_manage then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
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
  v_target_display_name := public.crm__internal_resolve_user_display_name(v_target_user_id);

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
               cv.needs_human_attention = true
               or exists (
                 select 1 from public.crm_care_cycles oc
                  where oc.contact_id = cv.contact_id
                    and oc.queue_state = 'QUEUED'
                    and not oc.archived_to_stop_care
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
       and v_cycle.assigned_app_user_id is distinct from v_target_user_id
       and v_action in ('CLAIM', 'ASSIGN') then
      raise exception 'CONVERSATION_ALREADY_ASSIGNED' using errcode = 'PT409';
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

-- Updated from 20261210160000_crm_v1_phase4_priority_reclaim_and_weighted_dispatch.sql:5691-6052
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

  v_actor_name := public.crm__internal_resolve_user_display_name(p_app_user_id);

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

-- Updated from 20261211010000_crm_v1_unified_pool_stop_care_and_management_streamline.sql:4107-4685
create or replace function public.crm_list_care_cycles_v4(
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
  p_schedule_filter text default null,
  p_pool_bucket text default 'ALL',
  p_pool_view text default null,
  p_offboarding_origin_kind text default null,
  p_min_off_days integer default null,
  p_only_with_phone boolean default null,
  p_only_stop_care_proposed boolean default false,
  p_stop_care_reason_code text default null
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
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today_vn date := (v_now at time zone 'Asia/Ho_Chi_Minh')::date;
  v_auth_date date := public.direct_entry_authorization_date();
  v_queue_state text := nullif(pg_catalog.upper(pg_catalog.btrim(p_queue_state)), '');
  v_stage text := nullif(pg_catalog.upper(pg_catalog.btrim(p_stage)), '');
  v_source_channel text := nullif(pg_catalog.upper(pg_catalog.btrim(p_source_channel)), '');
  v_project_id text := nullif(pg_catalog.btrim(p_target_project_id), '');
  v_schedule_filter text := nullif(pg_catalog.upper(pg_catalog.btrim(p_schedule_filter)), '');
  v_pool_bucket text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_pool_bucket, 'ALL')));
  v_pool_view text := nullif(pg_catalog.upper(pg_catalog.btrim(p_pool_view)), '');
  v_offboarding_origin_kind text := nullif(pg_catalog.upper(pg_catalog.btrim(p_offboarding_origin_kind)), '');
  v_stop_care_reason_code text := nullif(pg_catalog.upper(pg_catalog.btrim(p_stop_care_reason_code)), '');
  v_only_with_phone boolean := coalesce(p_only_with_phone, false);
  v_only_stop_care_proposed boolean := coalesce(p_only_stop_care_proposed, false);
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
  v_pool_counts jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  if v_queue_state is not null and v_queue_state not in ('QUEUED', 'ASSIGNED', 'CLOSED') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_stage is not null and v_stage not in ('NEW', 'CONTACTING', 'INTERVIEW_SCHEDULED', 'CONVERTED', 'CLOSED_NO_CONVERT') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_source_channel is not null and v_source_channel not in ('MANUAL', 'WEB_PORTAL', 'ZALO_OA', 'FACEBOOK', 'OFFBOARDING', 'OTHER') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_schedule_filter is not null and v_schedule_filter not in ('OVERDUE', 'TODAY', 'TOMORROW', 'NEXT_7_DAYS', 'SCHEDULED', 'UNSCHEDULED', 'UNWORKED') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_pool_bucket not in ('GENERAL', 'VENDOR_OFFBOARDING', 'ALL') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_pool_view is not null and v_pool_view not in ('COMMON_POOL', 'ASSIGNED', 'STOP_CARE', 'MINE') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_offboarding_origin_kind is not null and v_offboarding_origin_kind not in ('HRP_DIRECT', 'HRP_CTV', 'VENDOR') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_min_off_days is not null and p_min_off_days not between 0 and 3650 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_stop_care_reason_code is not null and v_stop_care_reason_code not in (
    'UNREACHABLE_OR_WRONG_NUMBER',
    'NO_LONGER_INTERESTED',
    'HAS_STABLE_JOB',
    'DISCIPLINARY_OR_INELIGIBLE',
    'OTHER'
  ) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_page < 1 or v_page_size not between 1 and 100 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  -- Pillar 2 & 4: strict agent boundaries
  if not v_can_manage then
    if v_pool_bucket = 'VENDOR_OFFBOARDING'
       or v_pool_view in ('COMMON_POOL', 'STOP_CARE')
       or v_offboarding_origin_kind = 'VENDOR'
       or (p_assigned_app_user_id is not null and p_assigned_app_user_id is distinct from p_app_user_id) then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
  end if;

  v_offset := (v_page::bigint - 1) * v_page_size::bigint;

  if v_can_manage then
    select pg_catalog.jsonb_build_object(
      'common_pool_queued', pg_catalog.count(*) filter (where c.queue_state = 'QUEUED' and not c.archived_to_stop_care)::integer,
      'general_queued', pg_catalog.count(*) filter (where c.queue_state = 'QUEUED' and not c.archived_to_stop_care and c.offboarding_origin_kind is distinct from 'VENDOR')::integer,
      'vendor_offboarding_queued', pg_catalog.count(*) filter (where c.queue_state = 'QUEUED' and not c.archived_to_stop_care and c.offboarding_origin_kind = 'VENDOR')::integer,
      'assigned_active', pg_catalog.count(*) filter (where c.queue_state = 'ASSIGNED' and not c.archived_to_stop_care)::integer,
      'stop_care_proposed_count', pg_catalog.count(*) filter (where c.queue_state = 'ASSIGNED' and not c.archived_to_stop_care and c.stop_care_proposed_at is not null)::integer,
      'stop_care_archived', pg_catalog.count(*) filter (where c.archived_to_stop_care = true)::integer
    )
      into v_pool_counts
      from public.crm_care_cycles c;
  else
    v_pool_counts := pg_catalog.jsonb_build_object(
      'common_pool_queued', 0,
      'general_queued', 0,
      'vendor_offboarding_queued', 0,
      'assigned_active', 0,
      'stop_care_proposed_count', 0,
      'stop_care_archived', 0
    );
  end if;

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
      c.offboarding_origin_kind,
      c.offboarding_partner_name,
      c.offboarding_last_project_id,
      c.offboarding_last_off_date,
      c.offboarding_leave_reason,
      c.stop_care_proposed_at,
      c.stop_care_proposed_by_app_user_id,
      c.stop_care_proposed_reason_code,
      c.stop_care_proposed_note,
      c.archived_to_stop_care,
      c.stop_care_at,
      c.stop_care_by_app_user_id,
      c.stop_care_reason_code,
      c.stop_care_note,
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
      ct.worker_id,
      wp.worker_code
    from public.crm_care_cycles c
    join public.crm_contacts ct
      on ct.contact_id = c.contact_id
    left join public.worker_profiles wp
      on wp.worker_id = ct.worker_id
    where (
            v_can_manage
            or (c.assigned_app_user_id = p_app_user_id and not c.archived_to_stop_care)
          )
      and (
        (v_pool_view = 'COMMON_POOL' and c.queue_state = 'QUEUED' and not c.archived_to_stop_care)
        or (v_pool_view = 'ASSIGNED' and c.queue_state = 'ASSIGNED' and not c.archived_to_stop_care)
        or (v_pool_view = 'STOP_CARE' and c.archived_to_stop_care = true)
        or (v_pool_view = 'MINE' and c.assigned_app_user_id = p_app_user_id and not c.archived_to_stop_care)
        or (v_pool_view is null and not c.archived_to_stop_care)
      )
      and (
        v_pool_bucket = 'ALL'
        or (v_pool_bucket = 'VENDOR_OFFBOARDING' and c.offboarding_origin_kind = 'VENDOR')
        or (v_pool_bucket = 'GENERAL' and (c.queue_state <> 'QUEUED' or c.offboarding_origin_kind is distinct from 'VENDOR'))
      )
      and (v_queue_state is null or c.queue_state = v_queue_state)
      and (v_stage is null or c.stage = v_stage)
      and (v_source_channel is null or c.latest_source_channel = v_source_channel)
      and (v_offboarding_origin_kind is null or c.offboarding_origin_kind = v_offboarding_origin_kind)
      and (p_assigned_app_user_id is null or c.assigned_app_user_id = p_assigned_app_user_id)
      and (
        v_project_id is null
        or c.target_project_id = v_project_id
        or c.offboarding_last_project_id = v_project_id
      )
      and (
        p_target_industrial_park_id is null
        or c.target_industrial_park_id = p_target_industrial_park_id
        or ct.desired_industrial_park_id = p_target_industrial_park_id
        or (
          c.target_project_id is not null
          and exists (
            select 1
              from public.recruitment_project_briefs b
             where b.project_id = c.target_project_id
               and b.industrial_park_id = p_target_industrial_park_id
          )
        )
        or (
          c.offboarding_last_project_id is not null
          and exists (
            select 1
              from public.recruitment_project_briefs b
             where b.project_id = c.offboarding_last_project_id
               and b.industrial_park_id = p_target_industrial_park_id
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
      and (not v_only_stop_care_proposed or c.stop_care_proposed_at is not null)
      and (
        v_stop_care_reason_code is null
        or c.stop_care_reason_code = v_stop_care_reason_code
        or c.stop_care_proposed_reason_code = v_stop_care_reason_code
      )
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
          wp.worker_code is not null
          and pg_catalog.lower(wp.worker_code) like '%' || v_search_folded || '%'
        )
        or (
          c.offboarding_leave_reason is not null
          and public.crm__internal_fold_vietnamese(c.offboarding_leave_reason) like '%' || v_search_folded || '%'
        )
        or (
          v_can_manage
          and (
            (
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
          )
        )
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
              order by
                case when v_pool_view = 'STOP_CARE' then f.stop_care_at else null end desc nulls last,
                case when v_only_stop_care_proposed then f.stop_care_proposed_at else null end desc nulls last,
                f.has_new_inbound_touch desc,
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
              'worker_code', f.worker_code,
              'queue_state', f.queue_state,
              'stage', f.stage,
              'assigned_app_user_id', f.assigned_app_user_id,
              'assigned_display_name', public.crm__internal_resolve_user_display_name(f.assigned_app_user_id),
              'assigned_person_id', f.assigned_person_id,
              'assigned_at', public.crm__internal_iso_utc(f.assigned_at),
              'assignment_origin', f.assignment_origin,
              'priority_reclaim_due_at', public.crm__internal_iso_utc(f.priority_reclaim_due_at),
              'previous_assigned_app_user_id', f.previous_assigned_app_user_id,
              'last_reclaim_reason', f.last_reclaim_reason,
              'reclaimed_to_pool_count', f.reclaimed_to_pool_count,
              'offboarding_origin_kind', case
                when not v_can_manage and f.offboarding_origin_kind = 'VENDOR' then null
                else f.offboarding_origin_kind
              end,
              'offboarding_partner_name', case
                when not v_can_manage and f.offboarding_origin_kind = 'VENDOR' then null
                else coalesce(
                  f.offboarding_partner_name,
                  (
                    select case
                      when not v_can_manage then ls.raw_context->>'collaborator_name'
                      else coalesce(ls.raw_context->>'vendor_name', ls.raw_context->>'collaborator_name')
                    end
                      from public.crm_lead_sources ls
                     where ls.care_cycle_id = f.care_cycle_id
                       and ls.source_channel = 'OFFBOARDING'
                     order by ls.captured_at desc, ls.lead_source_id desc
                     limit 1
                  )
                )
              end,
              'offboarding_last_project_id', f.offboarding_last_project_id,
              'offboarding_last_project_name', off_prj.display_name,
              'offboarding_last_off_date', f.offboarding_last_off_date,
              'days_since_off', case
                when f.offboarding_last_off_date is not null
                  then (v_auth_date - f.offboarding_last_off_date)::integer
                else null
              end,
              'offboarding_leave_reason', f.offboarding_leave_reason,
              'stop_care_proposed_at', public.crm__internal_iso_utc(f.stop_care_proposed_at),
              'stop_care_proposed_by_app_user_id', f.stop_care_proposed_by_app_user_id,
              'stop_care_proposed_by_display_name', public.crm__internal_resolve_user_display_name(f.stop_care_proposed_by_app_user_id),
              'stop_care_proposed_reason_code', f.stop_care_proposed_reason_code,
              'stop_care_proposed_note', f.stop_care_proposed_note,
              'archived_to_stop_care', f.archived_to_stop_care,
              'stop_care_at', public.crm__internal_iso_utc(f.stop_care_at),
              'stop_care_by_app_user_id', f.stop_care_by_app_user_id,
              'stop_care_by_display_name', public.crm__internal_resolve_user_display_name(f.stop_care_by_app_user_id),
              'stop_care_reason_code', f.stop_care_reason_code,
              'stop_care_note', f.stop_care_note
            ) || pg_catalog.jsonb_build_object(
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
          left join public.direct_entry_app_users sc_prop_u on sc_prop_u.app_user_id = f.stop_care_proposed_by_app_user_id
          left join public.direct_entry_app_users sc_by_u on sc_by_u.app_user_id = f.stop_care_by_app_user_id
          left join public.direct_entry_projects prj on prj.project_id = f.target_project_id
          left join public.direct_entry_projects off_prj on off_prj.project_id = f.offboarding_last_project_id
          left join public.industrial_parks ip on ip.industrial_park_id = f.target_industrial_park_id
          order by
            case when v_pool_view = 'STOP_CARE' then f.stop_care_at else null end desc nulls last,
            case when v_only_stop_care_proposed then f.stop_care_proposed_at else null end desc nulls last,
            f.has_new_inbound_touch desc,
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
    ),
    'pool_counts', v_pool_counts
  );
end;
$function$;

revoke all on function public.crm_list_care_cycles_v4(
  uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer, uuid[], text, text, text, text, integer, boolean, boolean, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_list_care_cycles_v4(
  uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer, uuid[], text, text, text, text, integer, boolean, boolean, text
) to service_role;

-- Updated from 20261211010000_crm_v1_unified_pool_stop_care_and_management_streamline.sql:1809-2141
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
  v_auth_date date := public.direct_entry_authorization_date();
  v_mask_phone boolean;
  v_redact_vendor boolean;
  v_cycle public.crm_care_cycles%rowtype;
  v_contact public.crm_contacts%rowtype;
  v_tags jsonb := '[]'::jsonb;
  v_offboarding_partner_name text;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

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

  -- Pillar 2: non-managers may ONLY view cycles assigned to themselves and not archived to stop-care
  if not v_can_manage
     and (
       v_cycle.assigned_app_user_id is distinct from p_app_user_id
       or coalesce(v_cycle.archived_to_stop_care, false)
     ) then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  v_mask_phone := (not v_can_manage and v_cycle.queue_state = 'QUEUED');
  v_redact_vendor := (not v_can_manage and coalesce(v_cycle.offboarding_origin_kind = 'VENDOR', false));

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

  if v_redact_vendor then
    v_offboarding_partner_name := null;
  else
    select coalesce(
      case
        when not v_can_manage and v_cycle.offboarding_origin_kind = 'VENDOR' then null
        else v_cycle.offboarding_partner_name
      end,
      (
        select case
          when not v_can_manage then ls.raw_context->>'collaborator_name'
          else coalesce(ls.raw_context->>'vendor_name', ls.raw_context->>'collaborator_name')
        end
          from public.crm_lead_sources ls
         where ls.care_cycle_id = v_cycle.care_cycle_id
           and ls.source_channel = 'OFFBOARDING'
         order by ls.captured_at desc, ls.lead_source_id desc
         limit 1
      )
    ) into v_offboarding_partner_name;
  end if;

  return pg_catalog.jsonb_build_object(
    'cycle', pg_catalog.jsonb_build_object(
      'care_cycle_id', v_cycle.care_cycle_id,
      'contact_id', v_cycle.contact_id,
      'queue_state', v_cycle.queue_state,
      'stage', v_cycle.stage,
      'phone_masked', v_mask_phone,
      'tags', v_tags,
      'assigned_app_user_id', v_cycle.assigned_app_user_id,
      'assigned_display_name', public.crm__internal_resolve_user_display_name(v_cycle.assigned_app_user_id),
      'assigned_person_id', v_cycle.assigned_person_id,
      'assigned_at', public.crm__internal_iso_utc(v_cycle.assigned_at),
      'assignment_origin', v_cycle.assignment_origin,
      'priority_reclaim_due_at', public.crm__internal_iso_utc(v_cycle.priority_reclaim_due_at),
      'previous_assigned_app_user_id', v_cycle.previous_assigned_app_user_id,
      'last_reclaim_reason', v_cycle.last_reclaim_reason,
      'reclaimed_to_pool_count', v_cycle.reclaimed_to_pool_count,
      'offboarding_origin_kind', case
        when v_redact_vendor then null
        else v_cycle.offboarding_origin_kind
      end,
      'offboarding_partner_name', case
        when v_redact_vendor then null
        else v_offboarding_partner_name
      end,
      'offboarding_last_project_id', v_cycle.offboarding_last_project_id,
      'offboarding_last_project_name', (
        select prj.display_name from public.direct_entry_projects prj where prj.project_id = v_cycle.offboarding_last_project_id
      ),
      'offboarding_last_off_date', v_cycle.offboarding_last_off_date,
      'days_since_off', case
        when v_cycle.offboarding_last_off_date is not null
          then (v_auth_date - v_cycle.offboarding_last_off_date)::integer
        else null
      end,
      'offboarding_leave_reason', v_cycle.offboarding_leave_reason,
      'stop_care_proposed_at', public.crm__internal_iso_utc(v_cycle.stop_care_proposed_at),
      'stop_care_proposed_by_app_user_id', v_cycle.stop_care_proposed_by_app_user_id,
      'stop_care_proposed_by_display_name', public.crm__internal_resolve_user_display_name(v_cycle.stop_care_proposed_by_app_user_id),
      'stop_care_proposed_reason_code', v_cycle.stop_care_proposed_reason_code,
      'stop_care_proposed_note', v_cycle.stop_care_proposed_note,
      'archived_to_stop_care', v_cycle.archived_to_stop_care,
      'stop_care_at', public.crm__internal_iso_utc(v_cycle.stop_care_at),
      'stop_care_by_app_user_id', v_cycle.stop_care_by_app_user_id,
      'stop_care_by_display_name', public.crm__internal_resolve_user_display_name(v_cycle.stop_care_by_app_user_id),
      'stop_care_reason_code', v_cycle.stop_care_reason_code,
      'stop_care_note', v_cycle.stop_care_note
    ) || pg_catalog.jsonb_build_object(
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
            when not v_can_manage and (
              v_redact_vendor
              or ls.raw_context->>'offboarding_origin_kind' = 'VENDOR'
              or ls.raw_context->>'provider_type' = 'vendor'
              or ls.raw_context ? 'vendor_id'
              or ls.raw_context ? 'vendor_name'
              or ls.raw_context ? 'vendor_code'
              or ls.raw_context ? 'vendor_display_name'
              or ls.raw_context ? 'offboarding_partner_name'
            ) then
              (
                case
                  when v_mask_phone then public.crm__internal_scrub_phone_context(ls.raw_context)
                  else ls.raw_context
                end
              ) - array[
                'vendor_id',
                'vendor_name',
                'vendor_code',
                'vendor_display_name',
                'provider_type',
                'offboarding_origin_kind',
                'offboarding_partner_name'
              ]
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
          'actor_display_name', coalesce(public.crm__internal_resolve_user_display_name(atp.actor_app_user_id), atp.actor_display_name),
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

-- Updated from 20261211010000_crm_v1_unified_pool_stop_care_and_management_streamline.sql:2144-2456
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
  v_auth_date date := public.direct_entry_authorization_date();
  v_can_manage boolean;
  v_common_pool_queued integer := 0;
  v_vendor_queued integer := 0;
  v_stop_care_proposed integer := 0;
  v_stop_care_archived integer := 0;
  v_counts jsonb;
  v_due_cycles jsonb := '[]'::jsonb;
  v_today_appts jsonb := '[]'::jsonb;
  v_managed_project_ids text[] := array[]::text[];
  v_managed_project_appts jsonb := '[]'::jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  if v_can_manage then
    select
      pg_catalog.count(*) filter (where c.queue_state = 'QUEUED' and not c.archived_to_stop_care)::integer,
      pg_catalog.count(*) filter (where c.queue_state = 'QUEUED' and not c.archived_to_stop_care and c.offboarding_origin_kind = 'VENDOR')::integer,
      pg_catalog.count(*) filter (where c.queue_state = 'ASSIGNED' and not c.archived_to_stop_care and c.stop_care_proposed_at is not null)::integer,
      pg_catalog.count(*) filter (where c.archived_to_stop_care = true)::integer
      into v_common_pool_queued, v_vendor_queued, v_stop_care_proposed, v_stop_care_archived
      from public.crm_care_cycles c;
  end if;

  v_counts := pg_catalog.jsonb_build_object(
    'overdue_callbacks', (
      select pg_catalog.count(*)::integer
        from public.crm_care_cycles c
       where c.queue_state = 'ASSIGNED'
         and not c.archived_to_stop_care
         and c.assigned_app_user_id = p_app_user_id
         and c.next_action_due_at is not null
         and c.next_action_due_at < v_now
    ),
    'due_today_callbacks', (
      select pg_catalog.count(*)::integer
        from public.crm_care_cycles c
       where c.queue_state = 'ASSIGNED'
         and not c.archived_to_stop_care
         and c.assigned_app_user_id = p_app_user_id
         and c.next_action_due_at is not null
         and (c.next_action_due_at at time zone 'Asia/Ho_Chi_Minh')::date = v_today_vn
    ),
    'new_inbound_touches', (
      select pg_catalog.count(*)::integer
        from public.crm_care_cycles c
       where c.queue_state = 'ASSIGNED'
         and not c.archived_to_stop_care
         and c.assigned_app_user_id = p_app_user_id
         and c.has_new_inbound_touch = true
    ),
    'today_interviews', (
      select pg_catalog.count(*)::integer
        from public.crm_appointments a
        join public.crm_care_cycles c on c.care_cycle_id = a.care_cycle_id
       where c.queue_state = 'ASSIGNED'
         and not c.archived_to_stop_care
         and c.assigned_app_user_id = p_app_user_id
         and a.appointment_kind = 'INTERVIEW'
         and a.status = 'SCHEDULED'
         and a.scheduled_date_vn = v_today_vn
    ),
    'today_joinings', 0,
    'my_assigned_open', (
      select pg_catalog.count(*)::integer
        from public.crm_care_cycles c
       where c.queue_state = 'ASSIGNED'
         and not c.archived_to_stop_care
         and c.assigned_app_user_id = p_app_user_id
    ),
    'common_pool_queued', v_common_pool_queued,
    'queued_available', v_common_pool_queued,
    'vendor_queued_available', v_vendor_queued,
    'stop_care_proposed_count', v_stop_care_proposed,
    'stop_care_archived', v_stop_care_archived,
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
          'offboarding_origin_kind', case
            when not v_can_manage and c.offboarding_origin_kind = 'VENDOR' then null
            else c.offboarding_origin_kind
          end,
          'offboarding_partner_name', case
            when not v_can_manage and c.offboarding_origin_kind = 'VENDOR' then null
            else coalesce(
              c.offboarding_partner_name,
              (
                select case
                  when not v_can_manage then ls.raw_context->>'collaborator_name'
                  else coalesce(ls.raw_context->>'vendor_name', ls.raw_context->>'collaborator_name')
                end
                  from public.crm_lead_sources ls
                 where ls.care_cycle_id = c.care_cycle_id
                   and ls.source_channel = 'OFFBOARDING'
                 order by ls.captured_at desc, ls.lead_source_id desc
                 limit 1
              )
            )
          end,
          'offboarding_last_project_id', c.offboarding_last_project_id,
          'offboarding_last_project_name', off_prj.display_name,
          'offboarding_last_off_date', c.offboarding_last_off_date,
          'offboarding_leave_reason', c.offboarding_leave_reason,
          'stop_care_proposed_at', public.crm__internal_iso_utc(c.stop_care_proposed_at),
          'stop_care_proposed_reason_code', c.stop_care_proposed_reason_code,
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
      left join public.direct_entry_projects off_prj on off_prj.project_id = c.offboarding_last_project_id
     where c.queue_state = 'ASSIGNED'
       and not c.archived_to_stop_care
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
     and not c.archived_to_stop_care
     and c.assigned_app_user_id = p_app_user_id
     and a.status = 'SCHEDULED'
     and a.scheduled_date_vn = v_today_vn;

  -- Active projects managed by p_app_user_id for PM gate reception (Hotfix 2)
  select coalesce(
    array(
      select distinct pm_a.project_id
        from public.direct_entry_project_manager_assignments pm_a
        join public.direct_entry_app_user_recruiter_links pm_rl
          on pm_rl.recruiter_id = pm_a.manager_recruiter_id
         and pm_rl.app_user_id = p_app_user_id
         and pm_rl.is_current = true
         and pm_rl.verified = true
         and not pm_rl.suspended_by_account_disable
       where pm_a.is_current = true
         and pm_a.revoked_at is null
         and public.salary_advance__internal_is_effective_project_manager(
               p_app_user_id,
               pm_a.project_id,
               v_auth_date
             )
       order by pm_a.project_id asc
    ),
    array[]::text[]
  ) into v_managed_project_ids;

  if coalesce(pg_catalog.array_length(v_managed_project_ids, 1), 0) > 0 then
    select coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'appointment_id', a.appointment_id,
          'care_cycle_id', a.care_cycle_id,
          'contact_id', a.contact_id,
          'full_name', ct.full_name,
          'phone_normalized', coalesce(
            a.handoff_phone_normalized,
            (
              select cp.phone_normalized
                from public.crm_contact_phones cp
               where cp.contact_id = ct.contact_id
                 and cp.active = true
               order by cp.is_primary desc, cp.created_at asc
               limit 1
            )
          ),
          'worker_code', wp.worker_code,
          'scheduled_at', public.crm__internal_iso_utc(a.scheduled_at),
          'project_id', coalesce(a.target_project_id, c.target_project_id),
          'project_name', prj.display_name,
          'assigned_app_user_id', c.assigned_app_user_id,
          'assigned_display_name', public.crm__internal_resolve_user_display_name(c.assigned_app_user_id),
          'location_text', ip.display_name,
          'note', a.note
        )
        order by a.scheduled_at asc, a.appointment_id asc
      ),
      '[]'::jsonb
    )
      into v_managed_project_appts
      from public.crm_appointments a
      join public.crm_care_cycles c on c.care_cycle_id = a.care_cycle_id
      join public.crm_contacts ct on ct.contact_id = a.contact_id
      left join public.worker_profiles wp on wp.worker_id = ct.worker_id
      left join public.direct_entry_projects prj
        on prj.project_id = coalesce(a.target_project_id, c.target_project_id)
      left join public.direct_entry_app_users au
        on au.app_user_id = c.assigned_app_user_id
      left join public.industrial_parks ip
        on ip.industrial_park_id = coalesce(a.target_industrial_park_id, c.target_industrial_park_id)
     where c.queue_state <> 'CLOSED'
       and not c.archived_to_stop_care
       and a.appointment_kind = 'INTERVIEW'
       and a.status = 'SCHEDULED'
       and a.scheduled_date_vn between v_today_vn and (v_today_vn + 7)
       and coalesce(a.target_project_id, c.target_project_id) = any(v_managed_project_ids);
  end if;

  return pg_catalog.jsonb_build_object(
    'today_vn', v_today_vn,
    'counts', v_counts,
    'due_cycles', v_due_cycles,
    'today_appointments', v_today_appts,
    'managed_project_appointments', v_managed_project_appts
  );
end;
$function$;

revoke all on function public.crm_get_today_workspace_v1(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_get_today_workspace_v1(uuid, uuid)
  to service_role;

-- Updated from 20261210160000_crm_v1_phase4_priority_reclaim_and_weighted_dispatch.sql:5366-5530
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
        public.crm__internal_resolve_user_display_name(u.app_user_id) as display_name,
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

-- Updated from 20261210070000_crm_v1_phase2_phone_fallback_index.sql:27-259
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
      v_assigned_name := public.crm__internal_resolve_user_display_name(v_open_cycle.assigned_app_user_id);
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

-- Updated from 20261210213000_crm_v1_hotfix2_retire_joining_pm_alerts_and_disputes.sql:2223-2623
create or replace function public.crm_get_analytics_summary_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_date_from date default null,
  p_date_to date default null,
  p_source_channel text default null,
  p_campaign_id uuid default null,
  p_project_id text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today_vn date := public.direct_entry_authorization_date();
  v_date_to date := coalesce(p_date_to, v_today_vn);
  v_date_from date := coalesce(p_date_from, v_date_to - 29);
  v_channel text := nullif(pg_catalog.upper(pg_catalog.btrim(p_source_channel)), '');
  v_project_id text := nullif(pg_catalog.btrim(p_project_id), '');
  v_funnel jsonb;
  v_by_channel jsonb := '[]'::jsonb;
  v_by_campaign jsonb := '[]'::jsonb;
  v_by_staff jsonb := '[]'::jsonb;
  v_by_project jsonb := '[]'::jsonb;
  v_by_tag jsonb := '[]'::jsonb;
  v_omnichannel jsonb;
begin
  perform public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'BOD_ANALYTICS');

  if v_date_from > v_date_to then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_channel is not null and v_channel not in ('MANUAL', 'WEB_PORTAL', 'ZALO_OA', 'FACEBOOK', 'OFFBOARDING', 'OTHER') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  with scoped_cycles as materialized (
    select
      c.care_cycle_id,
      c.queue_state,
      c.stage,
      c.assigned_app_user_id,
      c.first_attempt_at,
      c.last_meaningful_touch_at,
      c.next_action_due_at,
      c.latest_source_channel,
      c.target_project_id,
      coalesce(
        (
          select ls0.source_channel
            from public.crm_lead_sources ls0
           where ls0.care_cycle_id = c.care_cycle_id
           order by ls0.captured_at asc, ls0.lead_source_id asc
           limit 1
        ),
        c.latest_source_channel
      ) as origin_channel
    from public.crm_care_cycles c
    where (c.created_at at time zone 'Asia/Ho_Chi_Minh')::date between v_date_from and v_date_to
      and (v_channel is null or c.latest_source_channel = v_channel)
      and (v_project_id is null or c.target_project_id = v_project_id)
      and (
        p_campaign_id is null
        or exists (
          select 1 from public.crm_lead_sources ls
           where ls.care_cycle_id = c.care_cycle_id
             and ls.campaign_id = p_campaign_id
        )
      )
  ),
  confirmed_cycles as materialized (
    select distinct cv.care_cycle_id, cv.marketing_owner_app_user_id
      from public.crm_conversions cv
     where cv.status = 'CONFIRMED'
       and cv.care_cycle_id in (select sc.care_cycle_id from scoped_cycles sc)
  ),
  scoped_sources as materialized (
    select ls.lead_source_id, ls.care_cycle_id, ls.source_channel, ls.campaign_id
      from public.crm_lead_sources ls
     where ls.care_cycle_id in (select sc.care_cycle_id from scoped_cycles sc)
       and (v_channel is null or ls.source_channel = v_channel)
       and (p_campaign_id is null or ls.campaign_id = p_campaign_id)
  ),
  cycle_attempt_counts as materialized (
    select
      atp.care_cycle_id,
      pg_catalog.count(*)::integer as attempt_count
    from public.crm_contact_attempts atp
    where atp.care_cycle_id in (select sc.care_cycle_id from scoped_cycles sc)
    group by atp.care_cycle_id
  ),
  cycle_appt_counts as materialized (
    select
      a.care_cycle_id,
      pg_catalog.count(*)::integer as scheduled_count
    from public.crm_appointments a
    where a.care_cycle_id in (select sc.care_cycle_id from scoped_cycles sc)
      and a.status = 'SCHEDULED'
    group by a.care_cycle_id
  ),
  scoped_conversations as materialized (
    select
      cv.conversation_id,
      ca.channel_kind,
      cv.has_phone,
      cv.waiting_agent_reply_since,
      cv.first_agent_reply_at,
      cv.created_at,
      c.queue_state
    from public.crm_conversations cv
    join public.crm_channel_accounts ca
      on ca.channel_account_id = cv.channel_account_id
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
    where (cv.created_at at time zone 'Asia/Ho_Chi_Minh')::date between v_date_from and v_date_to
      and (
        v_channel is null
        or (case when ca.channel_kind = 'ZALO_OA' then 'ZALO_OA' else 'FACEBOOK' end) = v_channel
      )
      and (v_project_id is null or c.target_project_id = v_project_id)
      and (
        p_campaign_id is null
        or exists (
          select 1 from public.crm_lead_sources ls
           where ls.care_cycle_id = coalesce(c.care_cycle_id, cv.care_cycle_id)
             and ls.campaign_id = p_campaign_id
        )
      )
  )
  select
    (
      select pg_catalog.jsonb_build_object(
        'total_cycles', pg_catalog.count(*)::integer,
        'queued_count', pg_catalog.count(*) filter (where sc.queue_state = 'QUEUED')::integer,
        'assigned_count', pg_catalog.count(*) filter (where sc.queue_state = 'ASSIGNED')::integer,
        'contacting_count', pg_catalog.count(*) filter (where sc.stage = 'CONTACTING')::integer,
        'interview_scheduled_count', pg_catalog.count(*) filter (where sc.stage = 'INTERVIEW_SCHEDULED')::integer,
        'waiting_intake_count', 0,
        'converted_count', pg_catalog.count(*) filter (where sc.stage = 'CONVERTED' or cc.care_cycle_id is not null)::integer,
        'closed_no_convert_count', pg_catalog.count(*) filter (where sc.stage = 'CLOSED_NO_CONVERT')::integer,
        'pending_reconcile_count', (
          select pg_catalog.count(*)::integer
            from public.crm_conversions cv
           where cv.status = 'PENDING_RECONCILE'
             and cv.care_cycle_id in (select x.care_cycle_id from scoped_cycles x)
        ),
        'conversion_rate_pct', case
          when pg_catalog.count(*) = 0 then 0
          else pg_catalog.round(
            (pg_catalog.count(*) filter (where sc.stage = 'CONVERTED' or cc.care_cycle_id is not null))::numeric * 100.0
            / pg_catalog.count(*)::numeric,
            2
          )
        end,
        'first_contacted_count', pg_catalog.count(*) filter (where sc.first_attempt_at is not null)::integer,
        'total_attempts_count', coalesce(pg_catalog.sum(coalesce(cac.attempt_count, 0)), 0)::integer,
        'scheduled_appointments_count', coalesce(pg_catalog.sum(coalesce(cap.scheduled_count, 0)), 0)::integer,
        'overdue_open_count', pg_catalog.count(*) filter (
          where sc.queue_state = 'ASSIGNED'
            and sc.next_action_due_at is not null
            and sc.next_action_due_at < v_now
        )::integer,
        'converted_new_lead_count', pg_catalog.count(*) filter (
          where (sc.stage = 'CONVERTED' or cc.care_cycle_id is not null)
            and sc.origin_channel in ('MANUAL', 'WEB_PORTAL', 'ZALO_OA', 'FACEBOOK', 'OTHER')
        )::integer,
        'converted_recare_off_count', pg_catalog.count(*) filter (
          where (sc.stage = 'CONVERTED' or cc.care_cycle_id is not null)
            and sc.origin_channel = 'OFFBOARDING'
        )::integer
      )
      from scoped_cycles sc
      left join confirmed_cycles cc on cc.care_cycle_id = sc.care_cycle_id
      left join cycle_attempt_counts cac on cac.care_cycle_id = sc.care_cycle_id
      left join cycle_appt_counts cap on cap.care_cycle_id = sc.care_cycle_id
    ),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'source_channel', ch.source_channel,
          'lead_source_count', ch.lead_source_count,
          'cycle_count', ch.cycle_count,
          'converted_count', ch.converted_count,
          'conversion_rate_pct', case
            when ch.cycle_count = 0 then 0
            else pg_catalog.round(ch.converted_count::numeric * 100.0 / ch.cycle_count::numeric, 2)
          end
        )
        order by ch.cycle_count desc, ch.source_channel asc
      )
      from (
        select
          ss.source_channel,
          pg_catalog.count(ss.lead_source_id)::integer as lead_source_count,
          pg_catalog.count(distinct ss.care_cycle_id)::integer as cycle_count,
          pg_catalog.count(distinct cc.care_cycle_id)::integer as converted_count
        from scoped_sources ss
        left join confirmed_cycles cc on cc.care_cycle_id = ss.care_cycle_id
        group by ss.source_channel
      ) ch
    ), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'campaign_id', cp.campaign_id,
          'campaign_code', cp.code,
          'campaign_name', cp.name,
          'lead_source_count', cp.lead_source_count,
          'cycle_count', cp.cycle_count,
          'converted_count', cp.converted_count,
          'conversion_rate_pct', case
            when cp.cycle_count = 0 then 0
            else pg_catalog.round(cp.converted_count::numeric * 100.0 / cp.cycle_count::numeric, 2)
          end
        )
        order by cp.cycle_count desc, cp.code asc
      )
      from (
        select
          cm.campaign_id,
          cm.code,
          cm.name,
          pg_catalog.count(ss.lead_source_id)::integer as lead_source_count,
          pg_catalog.count(distinct ss.care_cycle_id)::integer as cycle_count,
          pg_catalog.count(distinct cc.care_cycle_id)::integer as converted_count
        from scoped_sources ss
        join public.crm_campaigns cm on cm.campaign_id = ss.campaign_id
        left join confirmed_cycles cc on cc.care_cycle_id = ss.care_cycle_id
        group by cm.campaign_id, cm.code, cm.name
      ) cp
    ), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'app_user_id', st.staff_app_user_id,
          'display_name', st.display_name,
          'assigned_cycle_count', st.assigned_cycle_count,
          'meaningful_touched_count', st.meaningful_touched_count,
          'converted_count', st.converted_count,
          'conversion_rate_pct', case
            when st.assigned_cycle_count = 0 then 0
            else pg_catalog.round(st.converted_count::numeric * 100.0 / st.assigned_cycle_count::numeric, 2)
          end,
          'first_contacted_count', st.first_contacted_count,
          'total_attempts_count', st.total_attempts_count,
          'scheduled_appointments_count', st.scheduled_appointments_count,
          'overdue_open_count', st.overdue_open_count,
          'converted_new_lead_count', st.converted_new_lead_count,
          'converted_recare_off_count', st.converted_recare_off_count
        )
        order by st.converted_count desc, st.assigned_cycle_count desc, st.display_name asc
      )
      from (
        select
          coalesce(cc.marketing_owner_app_user_id, sc.assigned_app_user_id) as staff_app_user_id,
          public.crm__internal_resolve_user_display_name(u.app_user_id) as display_name,
          pg_catalog.count(distinct sc.care_cycle_id)::integer as assigned_cycle_count,
          pg_catalog.count(distinct sc.care_cycle_id) filter (where sc.last_meaningful_touch_at is not null)::integer as meaningful_touched_count,
          pg_catalog.count(distinct cc.care_cycle_id)::integer as converted_count,
          pg_catalog.count(distinct sc.care_cycle_id) filter (where sc.first_attempt_at is not null)::integer as first_contacted_count,
          coalesce(pg_catalog.sum(coalesce(cac.attempt_count, 0)), 0)::integer as total_attempts_count,
          coalesce(pg_catalog.sum(coalesce(cap.scheduled_count, 0)), 0)::integer as scheduled_appointments_count,
          pg_catalog.count(distinct sc.care_cycle_id) filter (
            where sc.queue_state = 'ASSIGNED'
              and sc.next_action_due_at is not null
              and sc.next_action_due_at < v_now
          )::integer as overdue_open_count,
          pg_catalog.count(distinct sc.care_cycle_id) filter (
            where (sc.stage = 'CONVERTED' or cc.care_cycle_id is not null)
              and sc.origin_channel in ('MANUAL', 'WEB_PORTAL', 'ZALO_OA', 'FACEBOOK', 'OTHER')
          )::integer as converted_new_lead_count,
          pg_catalog.count(distinct sc.care_cycle_id) filter (
            where (sc.stage = 'CONVERTED' or cc.care_cycle_id is not null)
              and sc.origin_channel = 'OFFBOARDING'
          )::integer as converted_recare_off_count
        from scoped_cycles sc
        left join confirmed_cycles cc on cc.care_cycle_id = sc.care_cycle_id
        left join cycle_attempt_counts cac on cac.care_cycle_id = sc.care_cycle_id
        left join cycle_appt_counts cap on cap.care_cycle_id = sc.care_cycle_id
        join public.direct_entry_app_users u
          on u.app_user_id = coalesce(cc.marketing_owner_app_user_id, sc.assigned_app_user_id)
        where coalesce(cc.marketing_owner_app_user_id, sc.assigned_app_user_id) is not null
        group by coalesce(cc.marketing_owner_app_user_id, sc.assigned_app_user_id), u.app_user_id
      ) st
    ), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'project_id', pr.project_id,
          'project_name', pr.display_name,
          'cycle_count', pr.cycle_count,
          'converted_count', pr.converted_count,
          'conversion_rate_pct', case
            when pr.cycle_count = 0 then 0
            else pg_catalog.round(pr.converted_count::numeric * 100.0 / pr.cycle_count::numeric, 2)
          end
        )
        order by pr.cycle_count desc, pr.project_id asc
      )
      from (
        select
          sc.target_project_id as project_id,
          coalesce(p.display_name, sc.target_project_id) as display_name,
          pg_catalog.count(distinct sc.care_cycle_id)::integer as cycle_count,
          pg_catalog.count(distinct cc.care_cycle_id)::integer as converted_count
        from scoped_cycles sc
        left join confirmed_cycles cc on cc.care_cycle_id = sc.care_cycle_id
        left join public.direct_entry_projects p on p.project_id = sc.target_project_id
        where sc.target_project_id is not null
        group by sc.target_project_id, p.display_name
      ) pr
    ), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'tag_id', tg.tag_id,
          'code', tg.code,
          'label', tg.label,
          'color_key', tg.color_key,
          'cycle_count', tg.cycle_count,
          'converted_count', tg.converted_count,
          'conversion_rate_pct', case
            when tg.cycle_count = 0 then 0
            else pg_catalog.round(tg.converted_count::numeric * 100.0 / tg.cycle_count::numeric, 2)
          end
        )
        order by tg.cycle_count desc, tg.sort_order asc, tg.code asc
      )
      from (
        select
          t.tag_id,
          t.code,
          t.label,
          t.color_key,
          t.sort_order,
          pg_catalog.count(distinct cct.care_cycle_id)::integer as cycle_count,
          pg_catalog.count(distinct sc.care_cycle_id) filter (
            where sc.stage = 'CONVERTED' or cc.care_cycle_id is not null
          )::integer as converted_count
        from public.crm_care_cycle_tags cct
        join public.crm_tags t on t.tag_id = cct.tag_id
        join scoped_cycles sc on sc.care_cycle_id = cct.care_cycle_id
        left join confirmed_cycles cc on cc.care_cycle_id = sc.care_cycle_id
        group by t.tag_id, t.code, t.label, t.color_key, t.sort_order
      ) tg
    ), '[]'::jsonb),
    (
      select pg_catalog.jsonb_build_object(
        'total_conversations', pg_catalog.count(*)::integer,
        'zalo_conversations', pg_catalog.count(*) filter (where sv.channel_kind = 'ZALO_OA')::integer,
        'facebook_conversations', pg_catalog.count(*) filter (where sv.channel_kind = 'FACEBOOK_PAGE')::integer,
        'phone_captured_count', pg_catalog.count(*) filter (where sv.has_phone = true)::integer,
        'sla_breached_open_count', pg_catalog.count(*) filter (
          where sv.waiting_agent_reply_since is not null
            and sv.waiting_agent_reply_since <= v_now - interval '10 minutes'
            and coalesce(sv.queue_state, 'OPEN') <> 'CLOSED'
        )::integer,
        'avg_first_response_seconds', pg_catalog.round(
          pg_catalog.avg(
            greatest(0, extract(epoch from (sv.first_agent_reply_at - sv.created_at)))
          ) filter (where sv.first_agent_reply_at is not null)
        )::integer
      )
      from scoped_conversations sv
    )
  into v_funnel, v_by_channel, v_by_campaign, v_by_staff, v_by_project, v_by_tag, v_omnichannel;

  return pg_catalog.jsonb_build_object(
    'date_from', v_date_from,
    'date_to', v_date_to,
    'funnel', v_funnel,
    'by_source_channel', v_by_channel,
    'by_campaign', v_by_campaign,
    'by_mkt_staff', v_by_staff,
    'by_project', v_by_project,
    'by_tag', v_by_tag,
    'omnichannel', v_omnichannel
  );
end;
$function$;

revoke all on function public.crm_get_analytics_summary_v1(
  uuid, uuid, date, date, text, uuid, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_get_analytics_summary_v1(
  uuid, uuid, date, date, text, uuid, text
) to service_role;

-- Updated from 20261209150000_crm_v1_foundation.sql:2453-2514
create or replace function public.crm_list_campaigns_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_include_inactive boolean default false,
  p_search text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_search_folded text := nullif(public.crm__internal_fold_vietnamese(p_search), '');
  v_items jsonb := '[]'::jsonb;
begin
  perform public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'ACCESS');

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'campaign_id', cm.campaign_id,
        'code', cm.code,
        'name', cm.name,
        'channel_hint', cm.channel_hint,
        'target_project_id', cm.target_project_id,
        'target_project_name', prj.display_name,
        'target_industrial_park_id', cm.target_industrial_park_id,
        'target_industrial_park_name', ip.display_name,
        'manager_app_user_id', cm.manager_app_user_id,
        'manager_display_name', public.crm__internal_resolve_user_display_name(cm.manager_app_user_id),
        'active', cm.active,
        'version', cm.version,
        'updated_at', public.crm__internal_iso_utc(cm.updated_at)
      )
      order by cm.active desc, pg_catalog.lower(cm.name) asc, cm.campaign_id asc
    ),
    '[]'::jsonb
  )
    into v_items
    from public.crm_campaigns cm
    left join public.direct_entry_projects prj
      on prj.project_id = cm.target_project_id
    left join public.industrial_parks ip
      on ip.industrial_park_id = cm.target_industrial_park_id
    left join public.direct_entry_app_users mgr
      on mgr.app_user_id = cm.manager_app_user_id
   where (coalesce(p_include_inactive, false) or cm.active = true)
     and (
       v_search_folded is null
       or public.crm__internal_fold_vietnamese(cm.name) like '%' || v_search_folded || '%'
       or pg_catalog.lower(cm.code) like '%' || v_search_folded || '%'
     );

  return pg_catalog.jsonb_build_object('items', v_items);
end;
$function$;

revoke all on function public.crm_list_campaigns_v1(uuid, uuid, boolean, text)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_list_campaigns_v1(uuid, uuid, boolean, text)
  to service_role;

-- Updated from 20261209150000_crm_v1_foundation.sql:4530-4641
create or replace function public.crm_list_reconcile_queue_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_status text default 'PENDING_RECONCILE',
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
  v_status text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_status, 'PENDING_RECONCILE')));
  v_page integer := coalesce(p_page, 1);
  v_page_size integer := coalesce(p_page_size, 20);
  v_offset bigint;
  v_total_count integer := 0;
  v_total_pages integer := 0;
  v_items jsonb := '[]'::jsonb;
begin
  perform public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'MANAGE');

  if v_status not in ('PENDING_RECONCILE', 'CONFIRMED', 'REJECTED', 'ALL') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_page < 1 or v_page_size not between 1 and 100 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  v_offset := (v_page::bigint - 1) * v_page_size::bigint;

  select pg_catalog.count(*)::integer
    into v_total_count
    from public.crm_conversions cv
   where (v_status = 'ALL' or cv.status = v_status);

  v_total_pages := case
    when v_total_count = 0 then 0
    else ((v_total_count + v_page_size - 1) / v_page_size)::integer
  end;

  select coalesce(
    pg_catalog.jsonb_agg(sub.item order by sub.ord),
    '[]'::jsonb
  )
    into v_items
    from (
      select
        row_number() over (order by cv.created_at desc, cv.conversion_id desc) as ord,
        pg_catalog.jsonb_build_object(
          'conversion_id', cv.conversion_id,
          'care_cycle_id', cv.care_cycle_id,
          'contact_id', cv.contact_id,
          'contact_full_name', ct.full_name,
          'contact_primary_phone', (
            select cp.phone_normalized
              from public.crm_contact_phones cp
             where cp.contact_id = ct.contact_id and cp.active = true
             order by cp.is_primary desc, cp.created_at asc
             limit 1
          ),
          'marketing_owner_app_user_id', cv.marketing_owner_app_user_id,
          'marketing_owner_display_name', public.crm__internal_resolve_user_display_name(cv.marketing_owner_app_user_id),
          'match_tier', cv.match_tier,
          'status', cv.status,
          'protection_expires_at', public.crm__internal_iso_utc(cv.protection_expires_at),
          'worker_id', cv.worker_id,
          'entry_id', cv.entry_id,
          'candidate_entry_id', cv.candidate_entry_id,
          'candidate_employee_code', ce.employee_code,
          'candidate_worker_name', ce.worker_details->>'display_name',
          'candidate_project_id', ce.project_id,
          'candidate_project_name', cprj.display_name,
          'candidate_first_work_date', ce.first_work_date,
          'candidate_intake_status', ce.intake_confirmation_status,
          'target_project_id', cv.target_project_id,
          'match_confidence_note', cv.match_confidence_note,
          'reconciled_by_app_user_id', cv.reconciled_by_app_user_id,
          'reconcile_reason', cv.reconcile_reason,
          'reconciled_at', public.crm__internal_iso_utc(cv.reconciled_at),
          'confirmed_at', public.crm__internal_iso_utc(cv.confirmed_at),
          'version', cv.version,
          'created_at', public.crm__internal_iso_utc(cv.created_at)
        ) as item
      from public.crm_conversions cv
      join public.crm_contacts ct on ct.contact_id = cv.contact_id
      join public.direct_entry_app_users own on own.app_user_id = cv.marketing_owner_app_user_id
      left join public.direct_entries ce on ce.entry_id = coalesce(cv.entry_id, cv.candidate_entry_id)
      left join public.direct_entry_projects cprj on cprj.project_id = ce.project_id
     where (v_status = 'ALL' or cv.status = v_status)
     order by cv.created_at desc, cv.conversion_id desc
     limit v_page_size
     offset v_offset
    ) sub;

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

revoke all on function public.crm_list_reconcile_queue_v1(uuid, uuid, text, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_list_reconcile_queue_v1(uuid, uuid, text, integer, integer)
  to service_role;

-- Updated from 20261211010000_crm_v1_unified_pool_stop_care_and_management_streamline.sql:3459-3702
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
    'CONNECTED_NOT_INTERESTED', 'CONNECTED_DO_NOT_CONTACT',
    'NO_ANSWER', 'BUSY', 'UNREACHABLE', 'WRONG_NUMBER', 'INBOUND_MESSAGE', 'OTHER'
  ) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_new_stage is not null and v_new_stage not in ('NEW', 'CONTACTING', 'INTERVIEW_SCHEDULED', 'CLOSED_NO_CONVERT') then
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

  -- Pillar 3: agents cannot close leads as CLOSED_NO_CONVERT or mark DNC (must propose Stop-Care instead)
  if not v_can_manage
     and (
       v_new_stage = 'CLOSED_NO_CONVERT'
       or v_mark_dnc
       or v_close_code is not null
     ) then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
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

  v_actor_name := public.crm__internal_resolve_user_display_name(p_app_user_id);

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
         stop_care_proposed_at = case
           when v_next_queue_state = 'CLOSED' then null
           else c.stop_care_proposed_at
         end,
         stop_care_proposed_by_app_user_id = case
           when v_next_queue_state = 'CLOSED' then null
           else c.stop_care_proposed_by_app_user_id
         end,
         stop_care_proposed_reason_code = case
           when v_next_queue_state = 'CLOSED' then null
           else c.stop_care_proposed_reason_code
         end,
         stop_care_proposed_note = case
           when v_next_queue_state = 'CLOSED' then null
           else c.stop_care_proposed_note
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

-- Updated from 20261210213000_crm_v1_hotfix2_retire_joining_pm_alerts_and_disputes.sql:838-1243
create or replace function public.crm_upsert_appointment_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_care_cycle_id uuid,
  p_appointment_id uuid default null,
  p_expected_version integer default null,
  p_appointment_kind text default 'CALLBACK',
  p_status text default 'SCHEDULED',
  p_scheduled_at timestamptz default null,
  p_target_project_id text default null,
  p_target_industrial_park_id uuid default null,
  p_handoff_phone text default null,
  p_note text default null,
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
  v_op text := 'UPSERT_APPOINTMENT';
  v_auth_date date := public.direct_entry_authorization_date();
  v_kind text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_appointment_kind, 'CALLBACK')));
  v_status text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_status, 'SCHEDULED')));
  v_project_id text := nullif(pg_catalog.btrim(p_target_project_id), '');
  v_handoff_phone text;
  v_effective_handoff_phone text;
  v_effective_project_id text;
  v_note text := nullif(pg_catalog.btrim(p_note), '');
  v_scheduled_date_vn date;
  v_cycle public.crm_care_cycles%rowtype;
  v_existing_appt public.crm_appointments%rowtype;
  v_saved_appt public.crm_appointments%rowtype;
  v_policy public.crm_policy_settings%rowtype;
  v_protection_expires timestamptz;
  v_conv public.crm_conversions%rowtype;
  v_retro_entry_id uuid;
  v_pm_app_user_id uuid;
  v_contact_name text;
  v_contact_phone text;
  v_project_name text;
  v_advisor_name text;
  v_vn_time_str text;
  v_notif_title text;
  v_notif_body text;
  v_notif_event_key text;
  v_hash text;
  v_replayed jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  if p_care_cycle_id is null or p_scheduled_at is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_kind not in ('CALLBACK', 'INTERVIEW') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_status not in ('SCHEDULED', 'COMPLETED', 'NO_SHOW', 'CANCELLED') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_handoff_phone is not null and pg_catalog.btrim(p_handoff_phone) <> '' then
    v_handoff_phone := public.crm__internal_normalize_phone(p_handoff_phone);
    if v_handoff_phone is null then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
  end if;
  if v_note is not null and pg_catalog.char_length(v_note) > 1000 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_project_id is not null and not exists (select 1 from public.direct_entry_projects p where p.project_id = v_project_id) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_target_industrial_park_id is not null and not exists (select 1 from public.industrial_parks ip where ip.industrial_park_id = p_target_industrial_park_id) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_scheduled_date_vn := (p_scheduled_at at time zone 'Asia/Ho_Chi_Minh')::date;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'care_cycle_id', p_care_cycle_id,
      'appointment_id', p_appointment_id,
      'expected_version', p_expected_version,
      'appointment_kind', v_kind,
      'status', v_status,
      'scheduled_at', p_scheduled_at,
      'target_project_id', v_project_id,
      'target_industrial_park_id', p_target_industrial_park_id,
      'handoff_phone', v_handoff_phone,
      'note', v_note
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
  if v_cycle.queue_state <> 'ASSIGNED' then
    raise exception 'CYCLE_MUST_BE_ASSIGNED' using errcode = 'PT409';
  end if;
  if not v_can_manage and v_cycle.assigned_app_user_id <> p_app_user_id then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  -- Default handoff_phone for INTERVIEW (SCHEDULED/COMPLETED) from contact primary phone when blank
  if v_kind = 'INTERVIEW' and v_status in ('SCHEDULED', 'COMPLETED') and v_handoff_phone is null then
    select cp.phone_normalized
      into v_handoff_phone
      from public.crm_contact_phones cp
     where cp.contact_id = v_cycle.contact_id
       and cp.active = true
     order by cp.is_primary desc, cp.created_at asc
     limit 1;
  end if;

  if p_appointment_id is null then
    insert into public.crm_appointments (
      care_cycle_id, contact_id, appointment_kind, status,
      scheduled_at, scheduled_date_vn,
      target_project_id, target_industrial_park_id,
      handoff_phone_normalized, note, created_by_app_user_id
    ) values (
      v_cycle.care_cycle_id, v_cycle.contact_id, v_kind, v_status,
      p_scheduled_at, v_scheduled_date_vn,
      coalesce(v_project_id, v_cycle.target_project_id),
      coalesce(p_target_industrial_park_id, v_cycle.target_industrial_park_id),
      v_handoff_phone, v_note, p_app_user_id
    ) returning * into v_saved_appt;
  else
    if p_expected_version is null or p_expected_version < 1 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;

    select a.*
      into v_existing_appt
      from public.crm_appointments a
     where a.appointment_id = p_appointment_id
       and a.care_cycle_id = p_care_cycle_id
     for update;

    if not found then
      raise exception 'APPOINTMENT_NOT_FOUND' using errcode = 'P0002';
    end if;
    if v_existing_appt.version <> p_expected_version then
      raise exception 'VERSION_CONFLICT'
        using errcode = 'PT409',
              detail = pg_catalog.jsonb_build_object('current_version', v_existing_appt.version)::text;
    end if;

    update public.crm_appointments a
       set appointment_kind = v_kind,
           status = v_status,
           scheduled_at = p_scheduled_at,
           scheduled_date_vn = v_scheduled_date_vn,
           target_project_id = coalesce(v_project_id, a.target_project_id),
           target_industrial_park_id = coalesce(p_target_industrial_park_id, a.target_industrial_park_id),
           handoff_phone_normalized = coalesce(v_handoff_phone, a.handoff_phone_normalized),
           note = v_note,
           version = a.version + 1
     where a.appointment_id = p_appointment_id
     returning * into v_saved_appt;
  end if;

  update public.crm_care_cycles c
     set stage = case
           when v_kind = 'INTERVIEW' and v_status in ('SCHEDULED', 'COMPLETED') and c.stage in ('NEW', 'CONTACTING')
             then 'INTERVIEW_SCHEDULED'
           else c.stage
         end,
         target_project_id = coalesce(v_project_id, c.target_project_id),
         target_industrial_park_id = coalesce(p_target_industrial_park_id, c.target_industrial_park_id),
         next_action_due_at = case
           when v_status = 'SCHEDULED' then p_scheduled_at
           else c.next_action_due_at
         end,
         version = c.version + 1
   where c.care_cycle_id = v_cycle.care_cycle_id
   returning * into v_cycle;

  v_effective_project_id := coalesce(v_project_id, v_saved_appt.target_project_id, v_cycle.target_project_id);
  v_effective_handoff_phone := coalesce(v_saved_appt.handoff_phone_normalized, v_handoff_phone);

  if v_kind = 'INTERVIEW' and v_status in ('SCHEDULED', 'COMPLETED') then
    select * into v_policy from public.crm_policy_settings p where p.policy_key = 'DEFAULT';
    v_protection_expires := public.crm__internal_cycle_protection_expires_at(v_cycle.care_cycle_id);

    select cv.*
      into v_conv
      from public.crm_conversions cv
     where cv.care_cycle_id = v_cycle.care_cycle_id
       and cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE', 'CONFIRMED')
     for update;

    if not found then
      insert into public.crm_conversions (
        care_cycle_id, contact_id,
        marketing_owner_app_user_id, marketing_owner_person_id,
        match_tier, status, protection_expires_at,
        worker_id, target_project_id, match_confidence_note
      ) values (
        v_cycle.care_cycle_id, v_cycle.contact_id,
        v_cycle.assigned_app_user_id, v_cycle.assigned_person_id,
        'TIER2_HANDOFF_PHONE', 'WAITING_ENTRY', v_protection_expires,
        (select ct.worker_id from public.crm_contacts ct where ct.contact_id = v_cycle.contact_id),
        v_effective_project_id,
        'Opened via INTERVIEW appointment'
      ) returning * into v_conv;
    elsif v_conv.status <> 'CONFIRMED' then
      update public.crm_conversions cv
         set protection_expires_at = greatest(cv.protection_expires_at, v_protection_expires),
             target_project_id = coalesce(v_effective_project_id, cv.target_project_id),
             version = cv.version + 1
       where cv.conversion_id = v_conv.conversion_id
       returning * into v_conv;
    end if;

    -- Retroactive match within +/- handoff_auto_match_days against active submitted entries
    if v_conv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE') then
      for v_retro_entry_id in
        select e.entry_id
          from public.direct_entries e
          join public.direct_entry_submissions s
            on s.submission_id = e.submission_id
           and s.state = 'SUBMITTED'
          left join public.worker_profiles wp
            on wp.worker_id = e.worker_id
         where e.voided_at is null
           and e.deleted_at is null
           and pg_catalog.abs(e.first_work_date - v_scheduled_date_vn) <= v_policy.handoff_auto_match_days
           and not exists (
             select 1 from public.crm_conversions cx
              where cx.entry_id = e.entry_id
                and cx.status = 'CONFIRMED'
           )
           and (
             (v_conv.worker_id is not null and e.worker_id = v_conv.worker_id)
             or (
               v_effective_handoff_phone is not null
               and coalesce(
                 public.crm__internal_normalize_phone(wp.phone),
                 case
                   when e.worker_details->'phone'->>'state' = 'provided'
                     then public.crm__internal_normalize_phone(e.worker_details->'phone'->>'value')
                   else null
                 end
               ) = v_effective_handoff_phone
             )
             or (
               v_effective_project_id = e.project_id
               and public.crm__internal_fold_vietnamese(
                     coalesce(wp.display_name, e.worker_details->>'display_name')
                   ) = (select ct.full_name_folded from public.crm_contacts ct where ct.contact_id = v_cycle.contact_id)
             )
           )
         order by (e.intake_confirmation_status = 'CONFIRMED') desc,
                  pg_catalog.abs(e.first_work_date - v_scheduled_date_vn) asc,
                  e.created_at desc
         limit 5
      loop
        perform public.crm__internal_sync_entry_conversion(v_retro_entry_id);
        select cv.* into v_conv
          from public.crm_conversions cv
         where cv.conversion_id = v_conv.conversion_id;
        exit when v_conv.status = 'CONFIRMED';
      end loop;
    end if;

    select c.* into v_cycle from public.crm_care_cycles c where c.care_cycle_id = v_cycle.care_cycle_id;
  end if;

  -- PM Project Appointment Alert (Item 4): notify active internal PMs of effective project
  if v_kind = 'INTERVIEW' and v_status = 'SCHEDULED' and v_effective_project_id is not null then
    select ct.full_name
      into v_contact_name
      from public.crm_contacts ct
     where ct.contact_id = v_cycle.contact_id;

    v_contact_phone := coalesce(
      v_effective_handoff_phone,
      (
        select cp.phone_normalized
          from public.crm_contact_phones cp
         where cp.contact_id = v_cycle.contact_id
           and cp.active = true
         order by cp.is_primary desc, cp.created_at asc
         limit 1
      ),
      'chưa có SĐT'
    );

    select coalesce(prj.display_name, v_effective_project_id)
      into v_project_name
      from public.direct_entry_projects prj
     where prj.project_id = v_effective_project_id;

    v_advisor_name := public.crm__internal_resolve_user_display_name(coalesce(v_cycle.assigned_app_user_id, p_app_user_id));

    v_vn_time_str := pg_catalog.to_char(v_saved_appt.scheduled_at at time zone 'Asia/Ho_Chi_Minh', 'DD/MM/YYYY HH24:MI');
    v_notif_event_key := 'appt:' || v_saved_appt.appointment_id::text || ':v:' || v_saved_appt.version::text;
    v_notif_title := pg_catalog.left(
      'Lịch hẹn PV / ra cổng: ' || coalesce(v_contact_name, 'Ứng viên') || ' — ' || coalesce(v_project_name, v_effective_project_id),
      300
    );
    v_notif_body := pg_catalog.left(
      'Ứng viên ' || coalesce(v_contact_name, 'Ứng viên')
      || ' (SĐT: ' || v_contact_phone || ') hẹn phỏng vấn / ra cổng lúc ' || v_vn_time_str
      || ' tại dự án ' || coalesce(v_project_name, v_effective_project_id)
      || ' (NV tư vấn: ' || coalesce(v_advisor_name, 'NVTD')
      || '). Vui lòng chuẩn bị đón tiếp ứng viên tại cổng.'
      || case when v_saved_appt.note is not null then ' Ghi chú: ' || v_saved_appt.note else '' end,
      2000
    );

    for v_pm_app_user_id in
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
       where a.project_id = v_effective_project_id
         and a.is_current = true
         and a.revoked_at is null
         and public.salary_advance__internal_is_effective_project_manager(
               u.app_user_id,
               a.project_id,
               v_auth_date
             )
         and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
         and not public.crm__internal_is_bod_viewer_only(u.app_user_id)
         and u.app_user_id <> p_app_user_id
       order by u.app_user_id asc
    loop
      insert into public.crm_notifications (
        recipient_app_user_id, kind, event_key,
        care_cycle_id, appointment_id, project_id,
        title, body, deep_link_path
      ) values (
        v_pm_app_user_id,
        'PROJECT_APPOINTMENT',
        v_notif_event_key,
        v_cycle.care_cycle_id,
        v_saved_appt.appointment_id,
        v_effective_project_id,
        v_notif_title,
        v_notif_body,
        case
          when public.crm__internal_user_can_operate_leads(v_pm_app_user_id) then '/crm'
          else '/direct-entry/workers'
        end
      )
      on conflict (recipient_app_user_id, event_key) do update
        set care_cycle_id = excluded.care_cycle_id,
            appointment_id = excluded.appointment_id,
            project_id = excluded.project_id,
            title = excluded.title,
            body = excluded.body,
            deep_link_path = excluded.deep_link_path,
            read_at = null;
    end loop;
  end if;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'appointment_id', v_saved_appt.appointment_id,
      'care_cycle_id', v_cycle.care_cycle_id,
      'conversion_id', v_conv.conversion_id,
      'conversion_status', v_conv.status,
      'cycle_stage', v_cycle.stage,
      'cycle_queue_state', v_cycle.queue_state,
      'version', v_saved_appt.version
    )
  );
end;
$function$;

revoke all on function public.crm_upsert_appointment_v1(
  uuid, uuid, uuid, uuid, integer, text, text, timestamptz, text, uuid, text, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_upsert_appointment_v1(
  uuid, uuid, uuid, uuid, integer, text, text, timestamptz, text, uuid, text, text, text
) to service_role;

-- Updated from 20261210213000_crm_v1_hotfix2_retire_joining_pm_alerts_and_disputes.sql:3562-3768
create or replace function public.crm_lookup_entries_for_dispute_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_phone_or_cccd text default null,
  p_care_cycle_id uuid default null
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
  v_today_vn date := public.direct_entry_authorization_date();
  v_raw text := nullif(pg_catalog.btrim(p_phone_or_cccd), '');
  v_compact text;
  v_lookup_phone text := null;
  v_lookup_cccd text := null;
  v_cycle public.crm_care_cycles%rowtype;
  v_contact_worker_id uuid := null;
  v_cycle_phones text[] := array[]::text[];
  v_items jsonb := '[]'::jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  if v_raw is null and p_care_cycle_id is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if v_raw is not null then
    if v_raw ~ '[%_*]' or v_raw ~ '[\x00-\x1F\x7F]' then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;

    v_compact := pg_catalog.regexp_replace(v_raw, '[\s.\-]+', '', 'g');
    if v_compact ~ '^[0-9]{12}$' and v_compact <> '000000000000' then
      v_lookup_cccd := v_compact;
    elsif v_compact ~ '^(\+?84|0)[0-9]{9,10}$' then
      v_lookup_phone := public.crm__internal_normalize_phone(v_compact);
      if v_lookup_phone is null or v_lookup_phone !~ '^0[0-9]{9,10}$' then
        raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
      end if;
    else
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
  end if;

  if p_care_cycle_id is not null then
    select c.*
      into v_cycle
      from public.crm_care_cycles c
     where c.care_cycle_id = p_care_cycle_id;

    if not found then
      raise exception 'CARE_CYCLE_NOT_FOUND' using errcode = 'P0002';
    end if;

    if not v_can_manage
       and v_cycle.assigned_app_user_id is distinct from p_app_user_id
       and v_cycle.previous_assigned_app_user_id is distinct from p_app_user_id
       and not exists (
         select 1
           from public.crm_contact_attempts atp
          where atp.care_cycle_id = v_cycle.care_cycle_id
            and atp.actor_app_user_id = p_app_user_id
       ) then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;

    select public.crm__internal_resolve_root_worker_id(ct.worker_id)
      into v_contact_worker_id
      from public.crm_contacts ct
     where ct.contact_id = v_cycle.contact_id;

    select coalesce(
      array(
        select distinct ph
          from (
            select cp.phone_normalized as ph
              from public.crm_contact_phones cp
             where cp.contact_id = v_cycle.contact_id
               and cp.active = true
            union
            select a.handoff_phone_normalized as ph
              from public.crm_appointments a
             where a.care_cycle_id = v_cycle.care_cycle_id
               and a.handoff_phone_normalized is not null
          ) s
         where ph is not null
      ),
      array[]::text[]
    ) into v_cycle_phones;
  end if;

  if v_lookup_phone is null
     and v_lookup_cccd is null
     and v_contact_worker_id is null
     and coalesce(pg_catalog.array_length(v_cycle_phones, 1), 0) = 0 then
    return pg_catalog.jsonb_build_object('items', '[]'::jsonb);
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(sub.item order by sub.ord),
    '[]'::jsonb
  )
    into v_items
    from (
      select
        row_number() over (order by e.first_work_date desc, e.created_at desc, e.entry_id desc) as ord,
        pg_catalog.jsonb_build_object(
          'entry_id', e.entry_id,
          'worker_code', wp.worker_code,
          'employee_code', e.employee_code,
          'worker_name', coalesce(wp.display_name, e.worker_details->>'display_name'),
          'project_id', e.project_id,
          'project_name', prj.display_name,
          'first_work_date', e.first_work_date,
          'entry_recruiter_id', e.recruiter_id,
          'entry_recruiter_name', r.display_name,
          'crm_conversion_id', conv.conversion_id,
          'crm_conversion_status', conv.status,
          'crm_owner_app_user_id', conv.marketing_owner_app_user_id,
          'crm_owner_name', conv.owner_name,
          'has_open_dispute_by_me', exists (
            select 1
              from public.crm_attribution_disputes d
             where d.entry_id = e.entry_id
               and d.claimant_app_user_id = p_app_user_id
               and d.status = 'OPEN'
          )
        ) as item
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
       and s.state = 'SUBMITTED'
      join public.direct_entry_projects prj
        on prj.project_id = e.project_id
      join public.recruiters r
        on r.recruiter_id = e.recruiter_id
      left join public.worker_profiles wp
        on wp.worker_id = public.crm__internal_resolve_root_worker_id(e.worker_id)
      left join lateral (
        select cv.conversion_id, cv.status, cv.marketing_owner_app_user_id, public.crm__internal_resolve_user_display_name(cv.marketing_owner_app_user_id) as owner_name
          from public.crm_conversions cv
          left join public.direct_entry_app_users u_own
            on u_own.app_user_id = cv.marketing_owner_app_user_id
         where (cv.entry_id = e.entry_id and cv.status = 'CONFIRMED')
            or (cv.candidate_entry_id = e.entry_id and cv.status in ('PENDING_RECONCILE', 'WAITING_ENTRY'))
         order by (cv.status = 'CONFIRMED') desc,
                  (cv.status = 'PENDING_RECONCILE') desc,
                  cv.updated_at desc,
                  cv.conversion_id desc
         limit 1
      ) conv on true
     where e.deleted_at is null
       and e.voided_at is null
       and e.first_work_date >= (v_today_vn - 90)
       and (
         case
           when v_lookup_phone is not null then
             coalesce(
               public.crm__internal_normalize_phone(wp.phone),
               case
                 when e.worker_details->'phone'->>'state' = 'provided'
                   then public.crm__internal_normalize_phone(e.worker_details->'phone'->>'value')
                 else null
               end
             ) = v_lookup_phone
           when v_lookup_cccd is not null then
             coalesce(
               wp.national_id_normalized,
               case
                 when e.worker_details->'national_id'->>'state' = 'provided'
                   then public.direct_entry_canonical_national_id(e.worker_details->'national_id'->>'value')
                 else null
               end
             ) = v_lookup_cccd
           else
             (v_contact_worker_id is not null and public.crm__internal_resolve_root_worker_id(e.worker_id) = v_contact_worker_id)
             or (
               coalesce(pg_catalog.array_length(v_cycle_phones, 1), 0) > 0
               and coalesce(
                 public.crm__internal_normalize_phone(wp.phone),
                 case
                   when e.worker_details->'phone'->>'state' = 'provided'
                     then public.crm__internal_normalize_phone(e.worker_details->'phone'->>'value')
                   else null
                 end
               ) = any(v_cycle_phones)
             )
         end
       )
     order by e.first_work_date desc, e.created_at desc, e.entry_id desc
     limit 10
    ) sub;

  return pg_catalog.jsonb_build_object('items', v_items);
end;
$function$;

revoke all on function public.crm_lookup_entries_for_dispute_v1(uuid, uuid, text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_lookup_entries_for_dispute_v1(uuid, uuid, text, uuid)
  to service_role;

-- Updated from 20261210213000_crm_v1_hotfix2_retire_joining_pm_alerts_and_disputes.sql:3771-4236
create or replace function public.crm_create_attribution_dispute_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_entry_id uuid,
  p_reason text,
  p_care_cycle_id uuid default null,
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
  v_op text := 'CREATE_ATTRIBUTION_DISPUTE';
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_reason text := nullif(pg_catalog.btrim(p_reason), '');
  v_entry record;
  v_root_worker_id uuid;
  v_entry_phone text;
  v_entry_worker_name text;
  v_cycle public.crm_care_cycles%rowtype;
  v_effective_cycle_id uuid := null;
  v_effective_contact_id uuid := null;
  v_current_conv public.crm_conversions%rowtype;
  v_evidence jsonb;
  v_cycle_snapshot jsonb := null;
  v_attempts_json jsonb := '[]'::jsonb;
  v_attempts_count integer := 0;
  v_appts_json jsonb := '[]'::jsonb;
  v_appts_count integer := 0;
  v_msgs_json jsonb := '[]'::jsonb;
  v_msgs_count integer := 0;
  v_dispute public.crm_attribution_disputes%rowtype;
  v_claimant_name text;
  v_mgr_id uuid;
  v_notif_title text;
  v_notif_body text;
  v_hash text;
  v_replayed jsonb;
  v_result jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  if p_entry_id is null or v_reason is null or pg_catalog.char_length(v_reason) not between 10 and 1500 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'entry_id', p_entry_id,
      'reason', v_reason,
      'care_cycle_id', p_care_cycle_id
    )
  );

  if p_idempotency_key is not null then
    v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
    if v_replayed is not null then
      return v_replayed;
    end if;
  end if;

  select
    e.entry_id,
    e.employee_code,
    e.project_id,
    e.recruiter_id,
    e.first_work_date,
    e.worker_id,
    e.worker_details,
    e.voided_at,
    e.deleted_at,
    s.state as submission_state,
    prj.display_name as project_name,
    r.display_name as recruiter_name,
    wp.worker_code,
    wp.display_name as wp_display_name,
    wp.phone as wp_phone
  into v_entry
  from public.direct_entries e
  join public.direct_entry_submissions s
    on s.submission_id = e.submission_id
  join public.direct_entry_projects prj
    on prj.project_id = e.project_id
  join public.recruiters r
    on r.recruiter_id = e.recruiter_id
  left join public.worker_profiles wp
    on wp.worker_id = public.crm__internal_resolve_root_worker_id(e.worker_id)
  where e.entry_id = p_entry_id;

  if not found then
    raise exception 'ENTRY_NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_entry.submission_state <> 'SUBMITTED' or v_entry.voided_at is not null or v_entry.deleted_at is not null then
    raise exception 'ENTRY_NOT_ELIGIBLE' using errcode = 'PT409';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    public.crm__internal_lock_key('dispute_create:' || p_entry_id::text || ':' || p_app_user_id::text)
  );

  if exists (
    select 1
      from public.crm_attribution_disputes d
     where d.entry_id = p_entry_id
       and d.claimant_app_user_id = p_app_user_id
       and d.status = 'OPEN'
  ) then
    raise exception 'DISPUTE_ALREADY_OPEN' using errcode = 'PT409';
  end if;

  v_root_worker_id := public.crm__internal_resolve_root_worker_id(v_entry.worker_id);
  v_entry_worker_name := coalesce(v_entry.wp_display_name, v_entry.worker_details->>'display_name', v_entry.employee_code);
  v_entry_phone := coalesce(
    public.crm__internal_normalize_phone(v_entry.wp_phone),
    case
      when v_entry.worker_details->'phone'->>'state' = 'provided'
        then public.crm__internal_normalize_phone(v_entry.worker_details->'phone'->>'value')
      else null
    end
  );

  -- Current CRM conversion for this entry (CONFIRMED first, else PENDING_RECONCILE/WAITING_ENTRY)
  select cv.*
    into v_current_conv
    from public.crm_conversions cv
   where (cv.entry_id = p_entry_id and cv.status = 'CONFIRMED')
      or (cv.candidate_entry_id = p_entry_id and cv.status in ('PENDING_RECONCILE', 'WAITING_ENTRY'))
   order by (cv.status = 'CONFIRMED') desc,
            (cv.status = 'PENDING_RECONCILE') desc,
            cv.updated_at desc,
            cv.conversion_id desc
   limit 1;

  -- Resolve care cycle & contact for evidence snapshot (strict anti-IDOR scope check)
  if p_care_cycle_id is not null then
    select c.*
      into v_cycle
      from public.crm_care_cycles c
     where c.care_cycle_id = p_care_cycle_id;

    if not found then
      raise exception 'CARE_CYCLE_NOT_FOUND' using errcode = 'P0002';
    end if;

    if not v_can_manage
       and v_cycle.assigned_app_user_id is distinct from p_app_user_id
       and v_cycle.previous_assigned_app_user_id is distinct from p_app_user_id
       and not exists (
         select 1
           from public.crm_contact_attempts atp
          where atp.care_cycle_id = v_cycle.care_cycle_id
            and atp.actor_app_user_id = p_app_user_id
       )
       and not exists (
         select 1
           from public.crm_appointments a
          where a.care_cycle_id = v_cycle.care_cycle_id
            and a.created_by_app_user_id = p_app_user_id
       )
       and not exists (
         select 1
           from public.crm_conversation_messages m
           join public.crm_conversations cv on cv.conversation_id = m.conversation_id
          where cv.care_cycle_id = v_cycle.care_cycle_id
            and m.sender_app_user_id = p_app_user_id
       ) then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;

    v_effective_cycle_id := v_cycle.care_cycle_id;
    v_effective_contact_id := v_cycle.contact_id;
  else
    select c.*
      into v_cycle
      from public.crm_care_cycles c
      join public.crm_contacts ct on ct.contact_id = c.contact_id
     where (
             (v_root_worker_id is not null and ct.worker_id = v_root_worker_id)
             or (
               v_entry_phone is not null
               and exists (
                 select 1
                   from public.crm_contact_phones cp
                  where cp.contact_id = ct.contact_id
                    and cp.phone_normalized = v_entry_phone
                    and cp.active = true
               )
             )
           )
       and (
             v_can_manage
             or c.assigned_app_user_id = p_app_user_id
             or c.previous_assigned_app_user_id = p_app_user_id
             or exists (
               select 1
                 from public.crm_contact_attempts atp
                where atp.care_cycle_id = c.care_cycle_id
                  and atp.actor_app_user_id = p_app_user_id
             )
             or exists (
               select 1
                 from public.crm_appointments a
                where a.care_cycle_id = c.care_cycle_id
                  and a.created_by_app_user_id = p_app_user_id
             )
             or exists (
               select 1
                 from public.crm_conversation_messages m
                 join public.crm_conversations cv on cv.conversation_id = m.conversation_id
                where cv.care_cycle_id = c.care_cycle_id
                  and m.sender_app_user_id = p_app_user_id
             )
           )
     order by (c.assigned_app_user_id = p_app_user_id) desc,
              (c.previous_assigned_app_user_id = p_app_user_id) desc,
              (c.queue_state = 'ASSIGNED') desc,
              c.created_at desc,
              c.care_cycle_id desc
     limit 1;

    if found then
      v_effective_cycle_id := v_cycle.care_cycle_id;
      v_effective_contact_id := v_cycle.contact_id;
    elsif v_current_conv.conversion_id is not null
       and (v_can_manage or v_current_conv.marketing_owner_app_user_id = p_app_user_id) then
      v_effective_contact_id := v_current_conv.contact_id;
    end if;
  end if;

  if v_effective_cycle_id is not null then
    v_cycle_snapshot := pg_catalog.jsonb_build_object(
      'care_cycle_id', v_cycle.care_cycle_id,
      'contact_id', v_cycle.contact_id,
      'queue_state', v_cycle.queue_state,
      'stage', v_cycle.stage,
      'assigned_app_user_id', v_cycle.assigned_app_user_id,
      'previous_assigned_app_user_id', v_cycle.previous_assigned_app_user_id,
      'target_project_id', v_cycle.target_project_id,
      'latest_source_channel', v_cycle.latest_source_channel,
      'first_attempt_at', public.crm__internal_iso_utc(v_cycle.first_attempt_at),
      'last_meaningful_touch_at', public.crm__internal_iso_utc(v_cycle.last_meaningful_touch_at),
      'created_at', public.crm__internal_iso_utc(v_cycle.created_at)
    );
  end if;

  if v_effective_cycle_id is not null or v_effective_contact_id is not null then
    select
      pg_catalog.count(*)::integer,
      coalesce(
        (
          select pg_catalog.jsonb_agg(sub.item order by sub.ord)
            from (
              select
                row_number() over (order by atp.created_at desc, atp.attempt_id desc) as ord,
                pg_catalog.jsonb_build_object(
                  'attempt_id', atp.attempt_id,
                  'actor_app_user_id', atp.actor_app_user_id,
                  'actor_display_name', atp.actor_display_name,
                  'channel', atp.channel,
                  'direction', atp.direction,
                  'outcome_code', atp.outcome_code,
                  'is_meaningful_two_way', atp.is_meaningful_two_way,
                  'summary_note', pg_catalog.left(atp.summary_note, 300),
                  'created_at', public.crm__internal_iso_utc(atp.created_at)
                ) as item
              from public.crm_contact_attempts atp
             where (v_effective_cycle_id is not null and atp.care_cycle_id = v_effective_cycle_id)
                or (v_effective_cycle_id is null and atp.contact_id = v_effective_contact_id)
             order by atp.created_at desc, atp.attempt_id desc
             limit 20
            ) sub
        ),
        '[]'::jsonb
      )
      into v_attempts_count, v_attempts_json
      from public.crm_contact_attempts atp
     where (v_effective_cycle_id is not null and atp.care_cycle_id = v_effective_cycle_id)
        or (v_effective_cycle_id is null and atp.contact_id = v_effective_contact_id);

    select
      pg_catalog.count(*)::integer,
      coalesce(
        (
          select pg_catalog.jsonb_agg(sub.item order by sub.ord)
            from (
              select
                row_number() over (order by a.scheduled_at desc, a.appointment_id desc) as ord,
                pg_catalog.jsonb_build_object(
                  'appointment_id', a.appointment_id,
                  'appointment_kind', a.appointment_kind,
                  'status', a.status,
                  'scheduled_at', public.crm__internal_iso_utc(a.scheduled_at),
                  'target_project_id', a.target_project_id,
                  'handoff_phone_normalized', a.handoff_phone_normalized,
                  'note', pg_catalog.left(a.note, 300),
                  'created_by_app_user_id', a.created_by_app_user_id
                ) as item
              from public.crm_appointments a
             where (v_effective_cycle_id is not null and a.care_cycle_id = v_effective_cycle_id)
                or (v_effective_cycle_id is null and a.contact_id = v_effective_contact_id)
             order by a.scheduled_at desc, a.appointment_id desc
             limit 10
            ) sub
        ),
        '[]'::jsonb
      )
      into v_appts_count, v_appts_json
      from public.crm_appointments a
     where (v_effective_cycle_id is not null and a.care_cycle_id = v_effective_cycle_id)
        or (v_effective_cycle_id is null and a.contact_id = v_effective_contact_id);

    select
      pg_catalog.count(*)::integer,
      coalesce(
        (
          select pg_catalog.jsonb_agg(sub.item order by sub.ord)
            from (
              select
                row_number() over (order by m.created_at desc, m.message_id desc) as ord,
                pg_catalog.jsonb_build_object(
                  'message_id', m.message_id,
                  'conversation_id', m.conversation_id,
                  'sender_kind', m.sender_kind,
                  'sender_app_user_id', m.sender_app_user_id,
                  'sender_display_name', m.sender_display_name,
                  'content_type', m.content_type,
                  'body_text', pg_catalog.left(m.body_text, 300),
                  'created_at', public.crm__internal_iso_utc(m.created_at)
                ) as item
              from public.crm_conversation_messages m
              join public.crm_conversations cv on cv.conversation_id = m.conversation_id
             where (v_effective_cycle_id is not null and cv.care_cycle_id = v_effective_cycle_id)
                or (v_effective_contact_id is not null and cv.contact_id = v_effective_contact_id)
             order by m.created_at desc, m.message_id desc
             limit 20
            ) sub
        ),
        '[]'::jsonb
      )
      into v_msgs_count, v_msgs_json
      from public.crm_conversation_messages m
      join public.crm_conversations cv on cv.conversation_id = m.conversation_id
     where (v_effective_cycle_id is not null and cv.care_cycle_id = v_effective_cycle_id)
        or (v_effective_contact_id is not null and cv.contact_id = v_effective_contact_id);
  end if;

  v_evidence := pg_catalog.jsonb_build_object(
    'captured_at', public.crm__internal_iso_utc(v_now),
    'entry_summary', pg_catalog.jsonb_build_object(
      'entry_id', v_entry.entry_id,
      'employee_code', v_entry.employee_code,
      'worker_code', v_entry.worker_code,
      'worker_name', v_entry_worker_name,
      'project_id', v_entry.project_id,
      'project_name', v_entry.project_name,
      'first_work_date', v_entry.first_work_date,
      'recruiter_id', v_entry.recruiter_id,
      'recruiter_name', v_entry.recruiter_name
    ),
    'cycle', v_cycle_snapshot,
    'contact_attempts_count', coalesce(v_attempts_count, 0),
    'recent_attempts', coalesce(v_attempts_json, '[]'::jsonb),
    'appointments_count', coalesce(v_appts_count, 0),
    'appointments', coalesce(v_appts_json, '[]'::jsonb),
    'chat_messages_count', coalesce(v_msgs_count, 0),
    'recent_chat_messages', coalesce(v_msgs_json, '[]'::jsonb)
  );

  begin
    insert into public.crm_attribution_disputes (
      entry_id, care_cycle_id, conversion_id,
      claimant_app_user_id, current_entry_recruiter_id, current_crm_owner_app_user_id,
      status, reason, evidence_snapshot
    ) values (
      p_entry_id,
      v_effective_cycle_id,
      v_current_conv.conversion_id,
      p_app_user_id,
      v_entry.recruiter_id,
      v_current_conv.marketing_owner_app_user_id,
      'OPEN',
      v_reason,
      v_evidence
    ) returning * into v_dispute;
  exception
    when unique_violation then
      raise exception 'DISPUTE_ALREADY_OPEN' using errcode = 'PT409';
  end;

  v_claimant_name := public.crm__internal_resolve_user_display_name(p_app_user_id);

  v_notif_title := pg_catalog.left(
    'Khiếu nại ghi công mới: ' || v_entry_worker_name || ' (' || v_entry.employee_code || ')',
    300
  );
  v_notif_body := pg_catalog.left(
    coalesce(v_claimant_name, 'NVTD')
    || ' gửi khiếu nại ghi công hồ sơ ' || v_entry.employee_code
    || ' (' || v_entry_worker_name || ' — ' || coalesce(v_entry.project_name, v_entry.project_id)
    || '). Lý do: ' || pg_catalog.left(v_reason, 240),
    2000
  );

  for v_mgr_id in
    select u.app_user_id
      from public.direct_entry_app_users u
     where u.enabled = true
       and u.app_user_id <> p_app_user_id
       and public.crm__internal_user_can_manage_crm(u.app_user_id)
     order by u.app_user_id asc
  loop
    insert into public.crm_notifications (
      recipient_app_user_id, kind, event_key,
      care_cycle_id, dispute_id, project_id,
      title, body, deep_link_path
    ) values (
      v_mgr_id,
      'ATTRIBUTION_DISPUTE_OPENED',
      'dispute:open:' || v_dispute.dispute_id::text,
      v_dispute.care_cycle_id,
      v_dispute.dispute_id,
      v_entry.project_id,
      v_notif_title,
      v_notif_body,
      '/crm/management?tab=reconcile'
    )
    on conflict (recipient_app_user_id, event_key) do nothing;
  end loop;

  v_result := pg_catalog.jsonb_build_object(
    'dispute_id', v_dispute.dispute_id,
    'entry_id', v_dispute.entry_id,
    'care_cycle_id', v_dispute.care_cycle_id,
    'conversion_id', v_dispute.conversion_id,
    'claimant_app_user_id', v_dispute.claimant_app_user_id,
    'current_entry_recruiter_id', v_dispute.current_entry_recruiter_id,
    'current_crm_owner_app_user_id', v_dispute.current_crm_owner_app_user_id,
    'status', v_dispute.status,
    'reason', v_dispute.reason,
    'evidence_snapshot', v_dispute.evidence_snapshot,
    'version', v_dispute.version,
    'created_at', public.crm__internal_iso_utc(v_dispute.created_at)
  );

  if p_idempotency_key is not null then
    return public.crm__internal_idem_save(v_scope, v_op, p_idempotency_key, v_hash, v_result);
  end if;

  return v_result || pg_catalog.jsonb_build_object('replayed', false);
end;
$function$;

revoke all on function public.crm_create_attribution_dispute_v1(uuid, uuid, uuid, text, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_create_attribution_dispute_v1(uuid, uuid, uuid, text, uuid, text)
  to service_role;

-- Updated from 20261210213000_crm_v1_hotfix2_retire_joining_pm_alerts_and_disputes.sql:4239-4362
create or replace function public.crm_list_attribution_disputes_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_status text default null,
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
  v_status text := nullif(pg_catalog.upper(pg_catalog.btrim(p_status)), '');
  v_page integer := coalesce(p_page, 1);
  v_page_size integer := coalesce(p_page_size, 20);
  v_offset bigint;
  v_total integer := 0;
  v_items jsonb := '[]'::jsonb;
begin
  -- Requires OPERATE or MANAGE (strictly blocks CRM_BOD_VIEWER-only with PT403)
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  if v_status is not null and v_status not in ('OPEN', 'APPROVED_FOR_CLAIMANT', 'REJECTED', 'CANCELLED', 'ALL') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_status = 'ALL' then
    v_status := null;
  end if;
  if v_page < 1 or v_page_size not between 1 and 100 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  v_offset := (v_page::bigint - 1) * v_page_size::bigint;

  with scoped as (
    select d.*
      from public.crm_attribution_disputes d
     where (v_status is null or d.status = v_status)
       and (
         v_can_manage
         or d.claimant_app_user_id = p_app_user_id
         or d.current_crm_owner_app_user_id = p_app_user_id
         or exists (
           select 1
             from public.crm_conversions cv
            where cv.conversion_id = d.conversion_id
              and cv.marketing_owner_app_user_id = p_app_user_id
         )
       )
  )
  select
    (select pg_catalog.count(*)::integer from scoped),
    coalesce((
      select pg_catalog.jsonb_agg(sub.item order by sub.ord)
        from (
          select
            row_number() over (
              order by (d.status = 'OPEN') desc, d.created_at desc, d.dispute_id desc
            ) as ord,
            pg_catalog.jsonb_build_object(
              'dispute_id', d.dispute_id,
              'entry_id', d.entry_id,
              'worker_code', wp.worker_code,
              'employee_code', e.employee_code,
              'worker_name', coalesce(wp.display_name, e.worker_details->>'display_name'),
              'project_id', e.project_id,
              'project_name', prj.display_name,
              'first_work_date', e.first_work_date,
              'care_cycle_id', d.care_cycle_id,
              'conversion_id', d.conversion_id,
              'claimant_app_user_id', d.claimant_app_user_id,
              'claimant_display_name', public.crm__internal_resolve_user_display_name(d.claimant_app_user_id),
              'current_entry_recruiter_id', d.current_entry_recruiter_id,
              'current_entry_recruiter_name', r_ent.display_name,
              'current_crm_owner_app_user_id', d.current_crm_owner_app_user_id,
              'current_crm_owner_display_name', public.crm__internal_resolve_user_display_name(d.current_crm_owner_app_user_id),
              'status', d.status,
              'reason', d.reason,
              'evidence_snapshot', d.evidence_snapshot,
              'resolution_note', d.resolution_note,
              'resolved_by_app_user_id', d.resolved_by_app_user_id,
              'resolved_by_display_name', public.crm__internal_resolve_user_display_name(d.resolved_by_app_user_id),
              'resolved_at', public.crm__internal_iso_utc(d.resolved_at),
              'version', d.version,
              'created_at', public.crm__internal_iso_utc(d.created_at),
              'updated_at', public.crm__internal_iso_utc(d.updated_at)
            ) as item
          from scoped d
          join public.direct_entries e on e.entry_id = d.entry_id
          join public.direct_entry_projects prj on prj.project_id = e.project_id
          left join public.worker_profiles wp
            on wp.worker_id = public.crm__internal_resolve_root_worker_id(e.worker_id)
          join public.direct_entry_app_users u_clm
            on u_clm.app_user_id = d.claimant_app_user_id
          left join public.recruiters r_ent
            on r_ent.recruiter_id = d.current_entry_recruiter_id
          left join public.direct_entry_app_users u_own
            on u_own.app_user_id = d.current_crm_owner_app_user_id
          left join public.direct_entry_app_users u_res
            on u_res.app_user_id = d.resolved_by_app_user_id
          order by (d.status = 'OPEN') desc, d.created_at desc, d.dispute_id desc
          limit v_page_size
          offset v_offset
        ) sub
    ), '[]'::jsonb)
  into v_total, v_items;

  return pg_catalog.jsonb_build_object(
    'page', v_page,
    'page_size', v_page_size,
    'total', coalesce(v_total, 0),
    'items', v_items
  );
end;
$function$;

revoke all on function public.crm_list_attribution_disputes_v1(uuid, uuid, text, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_list_attribution_disputes_v1(uuid, uuid, text, integer, integer)
  to service_role;

-- Updated from 20261210213000_crm_v1_hotfix2_retire_joining_pm_alerts_and_disputes.sql:4367-4999
create or replace function public.crm_resolve_attribution_dispute_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_dispute_id uuid,
  p_expected_version integer,
  p_decision text,
  p_resolution_note text,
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
  v_op text := 'RESOLVE_ATTRIBUTION_DISPUTE';
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_decision text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_decision, '')));
  v_note text := nullif(pg_catalog.btrim(p_resolution_note), '');
  v_pre_dispute record;
  v_dispute public.crm_attribution_disputes%rowtype;
  v_entry record;
  v_root_worker_id uuid := null;
  v_entry_phone text := null;
  v_entry_worker_name text := null;
  v_lock_cycle_ids uuid[];
  v_existing_conv public.crm_conversions%rowtype;
  v_cycle_conv public.crm_conversions%rowtype;
  v_final_conv public.crm_conversions%rowtype;
  v_target_cycle public.crm_care_cycles%rowtype;
  v_target_contact_id uuid := null;
  v_prev_owner_app_user_id uuid := null;
  v_claimant_person_id uuid := null;
  v_claimant_name text := null;
  v_policy public.crm_policy_settings%rowtype;
  v_confirm_ts timestamptz;
  v_protection_expires timestamptz;
  v_clean_name text;
  v_name_folded text;
  v_hash text;
  v_replayed jsonb;
  v_result jsonb;
begin
  perform public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'MANAGE');

  if p_dispute_id is null or p_expected_version is null or p_expected_version < 1 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_decision not in ('APPROVE_CLAIMANT', 'REJECT') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_note is null or pg_catalog.char_length(v_note) not between 3 and 1500 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'dispute_id', p_dispute_id,
      'expected_version', p_expected_version,
      'decision', v_decision,
      'resolution_note', v_note
    )
  );

  if p_idempotency_key is not null then
    v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
    if v_replayed is not null then
      return v_replayed;
    end if;
  end if;

  -- Unlocked pre-read to collect all candidate care_cycle_ids in deterministic lock order
  select d.dispute_id, d.entry_id, d.care_cycle_id, d.conversion_id, d.claimant_app_user_id
    into v_pre_dispute
    from public.crm_attribution_disputes d
   where d.dispute_id = p_dispute_id;

  if not found then
    raise exception 'DISPUTE_NOT_FOUND' using errcode = 'P0002';
  end if;

  select
    e.entry_id,
    e.employee_code,
    e.project_id,
    e.worker_id,
    e.worker_details,
    e.intake_confirmation_status,
    e.intake_confirmed_at,
    e.voided_at,
    e.deleted_at,
    s.state as submission_state,
    prj.display_name as project_name,
    wp.display_name as wp_display_name,
    wp.phone as wp_phone
  into v_entry
  from public.direct_entries e
  join public.direct_entry_submissions s on s.submission_id = e.submission_id
  join public.direct_entry_projects prj on prj.project_id = e.project_id
  left join public.worker_profiles wp
    on wp.worker_id = public.crm__internal_resolve_root_worker_id(e.worker_id)
  where e.entry_id = v_pre_dispute.entry_id;

  if not found then
    raise exception 'ENTRY_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_root_worker_id := public.crm__internal_resolve_root_worker_id(v_entry.worker_id);
  v_entry_worker_name := coalesce(v_entry.wp_display_name, v_entry.worker_details->>'display_name', v_entry.employee_code);
  v_entry_phone := coalesce(
    public.crm__internal_normalize_phone(v_entry.wp_phone),
    case
      when v_entry.worker_details->'phone'->>'state' = 'provided'
        then public.crm__internal_normalize_phone(v_entry.worker_details->'phone'->>'value')
      else null
    end
  );

  select coalesce(
    array(
      select distinct cid
        from (
          select v_pre_dispute.care_cycle_id as cid
           where v_pre_dispute.care_cycle_id is not null
          union
          select cv.care_cycle_id as cid
            from public.crm_conversions cv
           where cv.entry_id = v_pre_dispute.entry_id
              or cv.candidate_entry_id = v_pre_dispute.entry_id
              or (v_pre_dispute.conversion_id is not null and cv.conversion_id = v_pre_dispute.conversion_id)
          union
          select c.care_cycle_id as cid
            from public.crm_care_cycles c
            join public.crm_contacts ct on ct.contact_id = c.contact_id
           where c.queue_state in ('QUEUED', 'ASSIGNED')
             and (
               (v_root_worker_id is not null and ct.worker_id = v_root_worker_id)
               or (
                 v_entry_phone is not null
                 and exists (
                   select 1
                     from public.crm_contact_phones cp
                    where cp.contact_id = ct.contact_id
                      and cp.phone_normalized = v_entry_phone
                      and cp.active = true
                 )
               )
             )
        ) s
       where cid is not null
       order by cid asc
    ),
    array[]::uuid[]
  ) into v_lock_cycle_ids;

  -- (1) Lock crm_care_cycles in sorted care_cycle_id order
  if coalesce(pg_catalog.array_length(v_lock_cycle_ids, 1), 0) > 0 then
    perform 1
      from public.crm_care_cycles c
     where c.care_cycle_id = any(v_lock_cycle_ids)
     order by c.care_cycle_id asc
     for update;
  end if;

  -- (2) Lock crm_conversions in sorted conversion_id order
  perform 1
    from public.crm_conversions cv
   where cv.entry_id = v_pre_dispute.entry_id
      or cv.candidate_entry_id = v_pre_dispute.entry_id
      or (v_pre_dispute.conversion_id is not null and cv.conversion_id = v_pre_dispute.conversion_id)
      or (coalesce(pg_catalog.array_length(v_lock_cycle_ids, 1), 0) > 0 and cv.care_cycle_id = any(v_lock_cycle_ids))
   order by cv.conversion_id asc
   for update;

  -- (3) Acquire per-entry advisory xact lock matching crm_resolve_reconcile_conversion_v1
  perform pg_catalog.pg_advisory_xact_lock(
    public.crm__internal_lock_key('conv_entry:' || v_pre_dispute.entry_id::text)
  );

  -- (4) Lock crm_attribution_disputes row & enforce OCC
  select d.*
    into v_dispute
    from public.crm_attribution_disputes d
   where d.dispute_id = p_dispute_id
   for update;

  if not found then
    raise exception 'DISPUTE_NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_dispute.status <> 'OPEN' then
    raise exception 'DISPUTE_NOT_OPEN' using errcode = 'PT409';
  end if;
  if v_dispute.version <> p_expected_version then
    raise exception 'VERSION_CONFLICT'
      using errcode = 'PT409',
            detail = pg_catalog.jsonb_build_object('current_version', v_dispute.version)::text;
  end if;

  v_prev_owner_app_user_id := v_dispute.current_crm_owner_app_user_id;

  if v_decision = 'REJECT' then
    update public.crm_attribution_disputes d
       set status = 'REJECTED',
           resolution_note = v_note,
           resolved_by_app_user_id = p_app_user_id,
           resolved_at = v_now,
           version = d.version + 1
     where d.dispute_id = p_dispute_id
     returning * into v_dispute;

    -- Notify claimant of rejection
    if exists (
      select 1 from public.direct_entry_app_users u
       where u.app_user_id = v_dispute.claimant_app_user_id and u.enabled = true
    ) and not public.direct_entry_authz__internal_is_external_account(v_dispute.claimant_app_user_id)
      and not public.crm__internal_is_bod_viewer_only(v_dispute.claimant_app_user_id) then
      insert into public.crm_notifications (
        recipient_app_user_id, kind, event_key,
        care_cycle_id, dispute_id, project_id,
        title, body, deep_link_path
      ) values (
        v_dispute.claimant_app_user_id,
        'ATTRIBUTION_DISPUTE_RESOLVED',
        'dispute:resolved:' || v_dispute.dispute_id::text || ':claimant',
        v_dispute.care_cycle_id,
        v_dispute.dispute_id,
        v_entry.project_id,
        pg_catalog.left('Khiếu nại ghi công không được duyệt: ' || v_entry_worker_name || ' (' || v_entry.employee_code || ')', 300),
        pg_catalog.left('Quản lý đã từ chối khiếu nại ghi công hồ sơ ' || v_entry.employee_code || ' (' || v_entry_worker_name || '). Ghi chú: ' || v_note, 2000),
        '/crm'
      )
      on conflict (recipient_app_user_id, event_key) do update
        set title = excluded.title,
            body = excluded.body,
            read_at = null;
    end if;
  else
    -- APPROVE_CLAIMANT
    if v_entry.submission_state <> 'SUBMITTED' or v_entry.voided_at is not null or v_entry.deleted_at is not null then
      raise exception 'ENTRY_NOT_ELIGIBLE' using errcode = 'PT409';
    end if;

    v_claimant_person_id := public.crm__internal_resolve_active_person_id(v_dispute.claimant_app_user_id);
    v_confirm_ts := coalesce(v_entry.intake_confirmed_at, v_now);

    select * into v_policy from public.crm_policy_settings p where p.policy_key = 'DEFAULT';
    v_protection_expires := v_now + pg_catalog.make_interval(days => coalesce(v_policy.lead_protection_window_days, 30));

    -- Find any currently confirmed or candidate conversion for this entry
    select cv.*
      into v_existing_conv
      from public.crm_conversions cv
     where (cv.entry_id = v_dispute.entry_id and cv.status = 'CONFIRMED')
        or (cv.candidate_entry_id = v_dispute.entry_id and cv.status in ('PENDING_RECONCILE', 'WAITING_ENTRY'))
     order by (cv.status = 'CONFIRMED') desc,
              (cv.status = 'PENDING_RECONCILE') desc,
              cv.updated_at desc,
              cv.conversion_id desc
     limit 1;

    if v_existing_conv.conversion_id is not null then
      v_prev_owner_app_user_id := coalesce(v_existing_conv.marketing_owner_app_user_id, v_prev_owner_app_user_id);
    end if;

    -- Case A: Reuse existing conversion in place when dispute has no distinct target cycle
    if v_existing_conv.conversion_id is not null
       and (v_dispute.care_cycle_id is null or v_dispute.care_cycle_id = v_existing_conv.care_cycle_id) then
      update public.crm_conversions cv
         set match_tier = 'TIER3_MANAGER_RECONCILED',
             status = 'CONFIRMED',
             marketing_owner_app_user_id = v_dispute.claimant_app_user_id,
             marketing_owner_person_id = v_claimant_person_id,
             worker_id = coalesce(v_root_worker_id, cv.worker_id),
             entry_id = v_dispute.entry_id,
             candidate_entry_id = null,
             target_project_id = coalesce(cv.target_project_id, v_entry.project_id),
             match_confidence_note = 'Approved via attribution dispute',
             reconciled_by_app_user_id = p_app_user_id,
             reconcile_reason = pg_catalog.left(v_note, 1000),
             reconciled_at = v_now,
             confirmed_at = coalesce(cv.confirmed_at, v_confirm_ts),
             version = cv.version + 1
       where cv.conversion_id = v_existing_conv.conversion_id
       returning * into v_final_conv;

      v_target_contact_id := v_final_conv.contact_id;

      -- Close conversion's cycle if still open
      update public.crm_care_cycles c
         set queue_state = 'CLOSED',
             stage = 'CONVERTED',
             priority_reclaim_due_at = null,
             closed_at = coalesce(c.closed_at, v_confirm_ts),
             close_reason_code = coalesce(c.close_reason_code, 'CONVERTED_DISPUTE_APPROVED'),
             version = c.version + 1
       where c.care_cycle_id = v_final_conv.care_cycle_id
         and c.queue_state <> 'CLOSED';
    else
      -- Case B: Reattribute from existing conversion on another cycle, or create/update on claimant's cycle
      if v_existing_conv.conversion_id is not null then
        update public.crm_conversions cv
           set status = 'REJECTED',
               entry_id = null,
               candidate_entry_id = null,
               reconciled_by_app_user_id = p_app_user_id,
               reconcile_reason = pg_catalog.left('Reattributed to claimant via dispute: ' || v_note, 1000),
               reconciled_at = v_now,
               version = cv.version + 1
         where cv.conversion_id = v_existing_conv.conversion_id;

        update public.crm_care_cycles c
           set stage = 'CLOSED_NO_CONVERT',
               close_reason_code = 'REATTRIBUTED_BY_DISPUTE',
               version = c.version + 1
         where c.care_cycle_id = v_existing_conv.care_cycle_id
           and c.queue_state = 'CLOSED'
           and c.stage = 'CONVERTED';
      end if;

      -- Locate target cycle for claimant
      if v_dispute.care_cycle_id is not null then
        select c.*
          into v_target_cycle
          from public.crm_care_cycles c
         where c.care_cycle_id = v_dispute.care_cycle_id;
      end if;

      if v_target_cycle.care_cycle_id is null then
        select c.*
          into v_target_cycle
          from public.crm_care_cycles c
          join public.crm_contacts ct on ct.contact_id = c.contact_id
         where (v_root_worker_id is not null and ct.worker_id = v_root_worker_id)
            or (
              v_entry_phone is not null
              and exists (
                select 1
                  from public.crm_contact_phones cp
                 where cp.contact_id = ct.contact_id
                   and cp.phone_normalized = v_entry_phone
                   and cp.active = true
              )
            )
         order by (c.assigned_app_user_id = v_dispute.claimant_app_user_id) desc,
                  (c.queue_state = 'ASSIGNED') desc,
                  (c.queue_state = 'QUEUED') desc,
                  c.created_at desc,
                  c.care_cycle_id desc
         limit 1;
      end if;

      -- Ensure target cycle does not already hold a CONFIRMED conversion for a different entry
      if v_target_cycle.care_cycle_id is not null then
        select cv.*
          into v_cycle_conv
          from public.crm_conversions cv
         where cv.care_cycle_id = v_target_cycle.care_cycle_id
           and cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE', 'CONFIRMED')
         limit 1;

        if v_cycle_conv.conversion_id is not null
           and v_cycle_conv.status = 'CONFIRMED'
           and v_cycle_conv.entry_id is distinct from v_dispute.entry_id then
          v_target_contact_id := v_target_cycle.contact_id;
          v_target_cycle := null;
          v_cycle_conv := null;
        end if;
      end if;

      -- Fallback: if no usable cycle exists yet in CRM, find/create contact + closed CONVERTED cycle
      if v_target_cycle.care_cycle_id is null then
        if v_target_contact_id is null and v_root_worker_id is not null then
          select ct.contact_id
            into v_target_contact_id
            from public.crm_contacts ct
           where ct.worker_id = v_root_worker_id
           limit 1;
        end if;

        if v_target_contact_id is null and v_entry_phone is not null then
          select cp.contact_id
            into v_target_contact_id
            from public.crm_contact_phones cp
           where cp.phone_normalized = v_entry_phone
             and cp.active = true
           order by cp.is_primary desc, cp.created_at asc
           limit 1;
        end if;

        if v_target_contact_id is null then
          v_clean_name := pg_catalog.left(
            coalesce(nullif(pg_catalog.btrim(pg_catalog.regexp_replace(v_entry_worker_name, '[\x00-\x1F\x7F]+', ' ', 'g')), ''), v_entry.employee_code),
            160
          );
          v_name_folded := coalesce(nullif(public.crm__internal_fold_vietnamese(v_clean_name), ''), pg_catalog.lower(v_clean_name));

          insert into public.crm_contacts (
            full_name, full_name_norm, full_name_folded, worker_id
          ) values (
            v_clean_name, pg_catalog.lower(v_clean_name), v_name_folded, v_root_worker_id
          ) returning contact_id into v_target_contact_id;

          if v_entry_phone is not null then
            insert into public.crm_contact_phones (
              contact_id, phone_normalized, is_primary, is_shared_phone, active
            ) values (
              v_target_contact_id, v_entry_phone, true, false, true
            ) on conflict (contact_id, phone_normalized) do nothing;
          end if;
        end if;

        insert into public.crm_care_cycles (
          contact_id, queue_state, stage,
          assigned_app_user_id, assigned_person_id, assigned_at,
          latest_source_channel, latest_source_at,
          target_project_id, close_reason_code, closed_at
        ) values (
          v_target_contact_id, 'CLOSED', 'CONVERTED',
          v_dispute.claimant_app_user_id, v_claimant_person_id, v_now,
          'MANUAL', v_now,
          v_entry.project_id, 'CONVERTED_DISPUTE_APPROVED', v_confirm_ts
        ) returning * into v_target_cycle;
      end if;

      v_target_contact_id := v_target_cycle.contact_id;

      if v_cycle_conv.conversion_id is not null then
        update public.crm_conversions cv
           set match_tier = 'TIER3_MANAGER_RECONCILED',
               status = 'CONFIRMED',
               marketing_owner_app_user_id = v_dispute.claimant_app_user_id,
               marketing_owner_person_id = v_claimant_person_id,
               worker_id = coalesce(v_root_worker_id, cv.worker_id),
               entry_id = v_dispute.entry_id,
               candidate_entry_id = null,
               target_project_id = coalesce(cv.target_project_id, v_entry.project_id),
               match_confidence_note = 'Approved via attribution dispute',
               reconciled_by_app_user_id = p_app_user_id,
               reconcile_reason = pg_catalog.left(v_note, 1000),
               reconciled_at = v_now,
               confirmed_at = coalesce(cv.confirmed_at, v_confirm_ts),
               version = cv.version + 1
         where cv.conversion_id = v_cycle_conv.conversion_id
         returning * into v_final_conv;
      else
        insert into public.crm_conversions (
          care_cycle_id, contact_id,
          marketing_owner_app_user_id, marketing_owner_person_id,
          match_tier, status, protection_expires_at,
          worker_id, entry_id, candidate_entry_id, target_project_id,
          match_confidence_note, reconciled_by_app_user_id, reconcile_reason,
          reconciled_at, confirmed_at
        ) values (
          v_target_cycle.care_cycle_id, v_target_cycle.contact_id,
          v_dispute.claimant_app_user_id, v_claimant_person_id,
          'TIER3_MANAGER_RECONCILED', 'CONFIRMED',
          greatest(
            v_protection_expires,
            coalesce(public.crm__internal_cycle_protection_expires_at(v_target_cycle.care_cycle_id), v_protection_expires)
          ),
          v_root_worker_id, v_dispute.entry_id, null, coalesce(v_target_cycle.target_project_id, v_entry.project_id),
          'Approved via attribution dispute', p_app_user_id, pg_catalog.left(v_note, 1000),
          v_now, v_confirm_ts
        ) returning * into v_final_conv;
      end if;

      if v_target_cycle.queue_state <> 'CLOSED' then
        update public.crm_care_cycles c
           set queue_state = 'CLOSED',
               stage = 'CONVERTED',
               assigned_app_user_id = coalesce(c.assigned_app_user_id, v_dispute.claimant_app_user_id),
               assigned_person_id = coalesce(c.assigned_person_id, v_claimant_person_id),
               priority_reclaim_due_at = null,
               closed_at = coalesce(c.closed_at, v_confirm_ts),
               close_reason_code = coalesce(c.close_reason_code, 'CONVERTED_DISPUTE_APPROVED'),
               version = c.version + 1
         where c.care_cycle_id = v_target_cycle.care_cycle_id;
      end if;
    end if;

    -- Close any remaining open claimant cycle on the same contact to CONVERTED
    if v_target_contact_id is not null then
      update public.crm_care_cycles c
         set queue_state = 'CLOSED',
             stage = 'CONVERTED',
             priority_reclaim_due_at = null,
             closed_at = coalesce(c.closed_at, v_confirm_ts),
             close_reason_code = coalesce(c.close_reason_code, 'CONVERTED_DISPUTE_APPROVED'),
             version = c.version + 1
       where c.contact_id = v_target_contact_id
         and c.assigned_app_user_id = v_dispute.claimant_app_user_id
         and c.queue_state <> 'CLOSED';

      if v_root_worker_id is not null then
        update public.crm_contacts ct
           set worker_id = v_root_worker_id,
               version = ct.version + 1
         where ct.contact_id = v_target_contact_id
           and ct.worker_id is null
           and not exists (select 1 from public.crm_contacts o where o.worker_id = v_root_worker_id);
      end if;
    end if;

    -- Clear any other dangling candidate_entry_id references to this now-confirmed entry
    update public.crm_conversions cv
       set status = case
             when cv.status = 'PENDING_RECONCILE' and cv.match_tier = 'TIER3_MANAGER_RECONCILED' then 'REJECTED'
             else cv.status
           end,
           candidate_entry_id = null,
           reconciled_by_app_user_id = case
             when cv.status = 'PENDING_RECONCILE' and cv.match_tier = 'TIER3_MANAGER_RECONCILED' then p_app_user_id
             else cv.reconciled_by_app_user_id
           end,
           reconcile_reason = case
             when cv.status = 'PENDING_RECONCILE' and cv.match_tier = 'TIER3_MANAGER_RECONCILED'
               then coalesce(cv.reconcile_reason, 'SUPERSEDED_BY_DISPUTE_APPROVAL')
             else cv.reconcile_reason
           end,
           reconciled_at = case
             when cv.status = 'PENDING_RECONCILE' and cv.match_tier = 'TIER3_MANAGER_RECONCILED'
               then coalesce(cv.reconciled_at, v_now)
             else cv.reconciled_at
           end,
           version = cv.version + 1
     where cv.candidate_entry_id = v_dispute.entry_id
       and cv.conversion_id <> v_final_conv.conversion_id
       and cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE');

    update public.crm_attribution_disputes d
       set status = 'APPROVED_FOR_CLAIMANT',
           conversion_id = v_final_conv.conversion_id,
           care_cycle_id = coalesce(d.care_cycle_id, v_final_conv.care_cycle_id),
           resolution_note = v_note,
           resolved_by_app_user_id = p_app_user_id,
           resolved_at = v_now,
           version = d.version + 1
     where d.dispute_id = p_dispute_id
     returning * into v_dispute;

    v_claimant_name := public.crm__internal_resolve_user_display_name(v_dispute.claimant_app_user_id);

    -- Notify claimant
    if exists (
      select 1 from public.direct_entry_app_users u
       where u.app_user_id = v_dispute.claimant_app_user_id and u.enabled = true
    ) and not public.direct_entry_authz__internal_is_external_account(v_dispute.claimant_app_user_id)
      and not public.crm__internal_is_bod_viewer_only(v_dispute.claimant_app_user_id) then
      insert into public.crm_notifications (
        recipient_app_user_id, kind, event_key,
        care_cycle_id, dispute_id, project_id,
        title, body, deep_link_path
      ) values (
        v_dispute.claimant_app_user_id,
        'ATTRIBUTION_DISPUTE_RESOLVED',
        'dispute:resolved:' || v_dispute.dispute_id::text || ':claimant',
        v_dispute.care_cycle_id,
        v_dispute.dispute_id,
        v_entry.project_id,
        pg_catalog.left('Khiếu nại ghi công đã được duyệt: ' || v_entry_worker_name || ' (' || v_entry.employee_code || ')', 300),
        pg_catalog.left('Quản lý đã duyệt ghi công CRM cho bạn đối với hồ sơ ' || v_entry.employee_code || ' (' || v_entry_worker_name || ' — ' || coalesce(v_entry.project_name, v_entry.project_id) || '). Ghi chú: ' || v_note, 2000),
        '/crm'
      )
      on conflict (recipient_app_user_id, event_key) do update
        set title = excluded.title,
            body = excluded.body,
            read_at = null;
    end if;

    -- Notify previous CRM owner when distinct from claimant
    if v_prev_owner_app_user_id is not null
       and v_prev_owner_app_user_id <> v_dispute.claimant_app_user_id
       and exists (
         select 1 from public.direct_entry_app_users u
          where u.app_user_id = v_prev_owner_app_user_id and u.enabled = true
       )
       and not public.direct_entry_authz__internal_is_external_account(v_prev_owner_app_user_id)
       and not public.crm__internal_is_bod_viewer_only(v_prev_owner_app_user_id) then
      insert into public.crm_notifications (
        recipient_app_user_id, kind, event_key,
        care_cycle_id, dispute_id, project_id,
        title, body, deep_link_path
      ) values (
        v_prev_owner_app_user_id,
        'ATTRIBUTION_DISPUTE_RESOLVED',
        'dispute:resolved:' || v_dispute.dispute_id::text || ':prev_owner',
        v_dispute.care_cycle_id,
        v_dispute.dispute_id,
        v_entry.project_id,
        pg_catalog.left('Cập nhật ghi công CRM: ' || v_entry_worker_name || ' (' || v_entry.employee_code || ')', 300),
        pg_catalog.left('Quản lý đã chuyển ghi công CRM hồ sơ ' || v_entry.employee_code || ' (' || v_entry_worker_name || ') cho ' || coalesce(v_claimant_name, 'NVTD khác') || ' theo kết quả đối soát khiếu nại. Ghi chú: ' || v_note, 2000),
        '/crm'
      )
      on conflict (recipient_app_user_id, event_key) do update
        set title = excluded.title,
            body = excluded.body,
            read_at = null;
    end if;
  end if;

  v_result := pg_catalog.jsonb_build_object(
    'dispute_id', v_dispute.dispute_id,
    'entry_id', v_dispute.entry_id,
    'care_cycle_id', v_dispute.care_cycle_id,
    'conversion_id', v_dispute.conversion_id,
    'claimant_app_user_id', v_dispute.claimant_app_user_id,
    'previous_crm_owner_app_user_id', v_prev_owner_app_user_id,
    'status', v_dispute.status,
    'resolution_note', v_dispute.resolution_note,
    'resolved_by_app_user_id', v_dispute.resolved_by_app_user_id,
    'resolved_at', public.crm__internal_iso_utc(v_dispute.resolved_at),
    'version', v_dispute.version
  );

  if p_idempotency_key is not null then
    return public.crm__internal_idem_save(v_scope, v_op, p_idempotency_key, v_hash, v_result);
  end if;

  return v_result || pg_catalog.jsonb_build_object('replayed', false);
end;
$function$;

revoke all on function public.crm_resolve_attribution_dispute_v1(
  uuid, uuid, uuid, integer, text, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_resolve_attribution_dispute_v1(
  uuid, uuid, uuid, integer, text, text, text
) to service_role;

-- =============================================================================
-- SECTION 3: Fail-Closed Owner Alignment, Zero-Overload & ACL Postcheck
-- =============================================================================

do $postcheck$
declare
  v_target_owner_oid oid;
  v_target_owner name;
  v_target_owner_bypassrls boolean := false;
  v_can_set_owner boolean := false;
  v_overload_names text;
  v_actual_public_crm_rpc_count integer;
  v_touched_public_rpcs text[] := array[
    'public.crm_get_reference_catalogs_v1(uuid, uuid)',
    'public.crm_list_conversations_v1(uuid, uuid, text, text, uuid, boolean, text, integer, integer)',
    'public.crm_get_conversation_thread_v1(uuid, uuid, uuid, uuid, uuid, integer)',
    'public.crm_assign_or_claim_conversation_v1(uuid, uuid, text, uuid, uuid, text, text)',
    'public.crm_record_outbound_message_v1(uuid, uuid, uuid, uuid, uuid, uuid, text, text, text, text, jsonb, text, text, text)',
    'public.crm_list_care_cycles_v4(uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer, uuid[], text, text, text, text, integer, boolean, boolean, text)',
    'public.crm_get_care_cycle_detail_v1(uuid, uuid, uuid)',
    'public.crm_get_today_workspace_v1(uuid, uuid)',
    'public.crm_list_dispatch_weights_v1(uuid, uuid)',
    'public.crm_check_phone_live_v1(uuid, uuid, text)',
    'public.crm_get_analytics_summary_v1(uuid, uuid, date, date, text, uuid, text)',
    'public.crm_list_campaigns_v1(uuid, uuid, boolean, text)',
    'public.crm_list_reconcile_queue_v1(uuid, uuid, text, integer, integer)',
    'public.crm_record_contact_attempt_v1(uuid, uuid, uuid, integer, text, text, text, boolean, text, timestamp with time zone, text, text, text, boolean, text, text)',
    'public.crm_upsert_appointment_v1(uuid, uuid, uuid, uuid, integer, text, text, timestamp with time zone, text, uuid, text, text, text)',
    'public.crm_lookup_entries_for_dispute_v1(uuid, uuid, text, uuid)',
    'public.crm_create_attribution_dispute_v1(uuid, uuid, uuid, text, uuid, text)',
    'public.crm_list_attribution_disputes_v1(uuid, uuid, text, integer, integer)',
    'public.crm_resolve_attribution_dispute_v1(uuid, uuid, uuid, integer, text, text, text)'
  ];
  v_sig text;
  v_oid oid;
  v_rec record;
begin
  -- 1. Resolve canonical BYPASSRLS owner from public.direct_entries
  select c.relowner, r.rolname, (r.rolsuper or r.rolbypassrls)
    into v_target_owner_oid, v_target_owner, v_target_owner_bypassrls
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entries'::pg_catalog.regclass;

  if v_target_owner_oid is null or not coalesce(v_target_owner_bypassrls, false) then
    raise exception 'CRM V1 display_name postcheck failed: canonical owner missing or lacks BYPASSRLS'
      using errcode = '55000';
  end if;

  v_can_set_owner := pg_catalog.pg_has_role(current_user, v_target_owner_oid, 'SET');

  -- 2. Zero PGRST203 overloads across ALL crm_* functions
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
    raise exception 'CRM V1 display_name postcheck failed: PGRST203 overloads detected on %', v_overload_names
      using errcode = '55000';
  end if;

  -- 3. Preserve exact 56 public crm_* RPCs
  select pg_catalog.count(*)::integer
    into v_actual_public_crm_rpc_count
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname like 'crm\_%' escape '\'
     and p.proname not like 'crm\_\_internal\_%' escape '\';

  if v_actual_public_crm_rpc_count <> 56 then
    raise exception 'CRM V1 display_name postcheck failed: expected 56 public crm_* RPCs, found %',
      v_actual_public_crm_rpc_count
      using errcode = '55000';
  end if;

  -- 4. Verify all 19 replaced public RPCs: owner, SECURITY DEFINER, search_path, resolver usage
  foreach v_sig in array v_touched_public_rpcs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'CRM V1 display_name postcheck failed: missing RPC %', v_sig using errcode = '55000';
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
      raise exception 'CRM V1 display_name postcheck failed: owner mismatch on %', v_sig using errcode = '55000';
    end if;

    if not coalesce(v_rec.prosecdef, false)
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[]))) then
      raise exception 'CRM V1 display_name postcheck failed: SECURITY DEFINER / search_path invalid on %', v_sig
        using errcode = '55000';
    end if;

    if v_rec.prosrc not like '%crm__internal_resolve_user_display_name(%' then
      raise exception 'CRM V1 display_name postcheck failed: % must call crm__internal_resolve_user_display_name', v_sig
        using errcode = '55000';
    end if;
  end loop;

  -- 5. Verify ALL 56 public crm_* RPCs have service_role EXECUTE ONLY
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
      raise exception 'CRM V1 display_name postcheck failed: public RPC ACL invalid on %', v_rec.sig
        using errcode = '55000';
    end if;
  end loop;

  -- 6. Verify ALL crm__internal_* functions (incl. crm__internal_resolve_user_display_name):
  --    owner aligned, safe search_path, ZERO execute grants
  if pg_catalog.to_regprocedure('public.crm__internal_resolve_user_display_name(uuid)') is null then
    raise exception 'CRM V1 display_name postcheck failed: missing crm__internal_resolve_user_display_name(uuid)'
      using errcode = '55000';
  end if;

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
      raise exception 'CRM V1 display_name postcheck failed: owner mismatch on internal %', v_rec.sig
        using errcode = '55000';
    end if;

    if v_rec.prosecdef
       and not (
         'search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[]))
         or 'search_path=pg_catalog' = any(coalesce(v_rec.proconfig, array[]::text[]))
       ) then
      raise exception 'CRM V1 display_name postcheck failed: unsafe search_path on internal %', v_rec.sig
        using errcode = '55000';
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
      raise exception 'CRM V1 display_name postcheck failed: internal function % has non-zero EXECUTE grant', v_rec.sig
        using errcode = '55000';
    end if;
  end loop;
end
$postcheck$;

commit;

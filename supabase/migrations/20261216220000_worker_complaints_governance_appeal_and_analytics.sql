-- =============================================================================
-- Migration #361: Worker Complaints V2 Governance, Transparency, BoD Appeal &
-- Multi-Dimensional Analytics (PR #118)
-- =============================================================================
-- Forward-only migration layered on top of #359 and #360 (both applied on UAT):
--   1. Adds appeal, quality_verdict, target_pm_app_user_id, and closed_by_role_kind
--      columns + CHECK invariants + indexes on public.worker_complaints.
--   2. Adds zero-grant internal helpers resolving active project managers + phones,
--      official BoD/HR hotline (0366 060 116 — never personal BoD/HR phones),
--      real staff names/roles on chat messages, and assignable staff list.
--   3. Updates create/list/detail/BI message RPCs (preserving existing signatures)
--      to auto-assign target_pm when project has 1 active PM, auto-assign staff
--      on first PUBLIC reply, and expose real handler names/roles/phones.
--   4. Adds 4 service_role-only SECURITY DEFINER RPCs:
--        - worker_portal_appeal_complaint_v1 (Worker BoD appeal -> HR_BOD_ONLY)
--        - worker_portal_bi_list_complaints_v2 (assignee/appealed/verdict filters)
--        - worker_portal_bi_manage_complaint_v2 (claim/assign/verdict/target_pm)
--        - worker_portal_bi_complaints_analytics_v1 (HR/BoD/Admin matrix & KPIs)
--   5. Includes owner alignment and fail-closed postcheck.
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Additive Columns, Constraints & Indexes on public.worker_complaints
-- =============================================================================

alter table public.worker_complaints
  add column if not exists appealed_at timestamptz null,
  add column if not exists appeal_reason text null,
  add column if not exists appeal_count smallint not null default 0,
  add column if not exists appeal_idempotency_key text null,
  add column if not exists appeal_fingerprint text null,
  add column if not exists quality_verdict text null,
  add column if not exists quality_verdict_note text null,
  add column if not exists quality_verdict_by_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  add column if not exists quality_verdict_at timestamptz null,
  add column if not exists target_pm_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  add column if not exists closed_by_role_kind text null;

alter table public.worker_complaints
  drop constraint if exists worker_complaints_appeal_reason_chk,
  drop constraint if exists worker_complaints_appeal_count_chk,
  drop constraint if exists worker_complaints_appeal_idem_chk,
  drop constraint if exists worker_complaints_appeal_fp_chk,
  drop constraint if exists worker_complaints_appeal_state_chk,
  drop constraint if exists worker_complaints_quality_verdict_chk,
  drop constraint if exists worker_complaints_quality_verdict_note_chk,
  drop constraint if exists worker_complaints_closed_by_role_kind_chk;

alter table public.worker_complaints
  add constraint worker_complaints_appeal_reason_chk check (
    appeal_reason is null
    or (
      appeal_reason = pg_catalog.btrim(appeal_reason)
      and pg_catalog.char_length(appeal_reason) between 10 and 2000
      and appeal_reason !~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
    )
  ),
  add constraint worker_complaints_appeal_count_chk check (
    appeal_count between 0 and 1
  ),
  add constraint worker_complaints_appeal_idem_chk check (
    appeal_idempotency_key is null
    or (
      appeal_idempotency_key = pg_catalog.btrim(appeal_idempotency_key)
      and pg_catalog.char_length(appeal_idempotency_key) between 16 and 128
      and appeal_idempotency_key ~ '^[A-Za-z0-9._:-]+$'
    )
  ),
  add constraint worker_complaints_appeal_fp_chk check (
    appeal_fingerprint is null
    or appeal_fingerprint ~ '^[0-9a-f]{64}$'
  ),
  add constraint worker_complaints_appeal_state_chk check (
    (appeal_count = 0 and appealed_at is null and appeal_reason is null)
    or (
      appeal_count = 1
      and appealed_at is not null
      and appeal_reason is not null
      and is_confidential_to_pm = true
      and routing_tier = 'HR_BOD_ONLY'
    )
  ),
  add constraint worker_complaints_quality_verdict_chk check (
    quality_verdict is null
    or quality_verdict in ('VALID', 'PARTIALLY_VALID', 'UNFOUNDED', 'SPAM_DUPLICATE')
  ),
  add constraint worker_complaints_quality_verdict_note_chk check (
    quality_verdict_note is null
    or (
      quality_verdict_note = pg_catalog.btrim(quality_verdict_note)
      and pg_catalog.char_length(quality_verdict_note) between 1 and 2000
      and quality_verdict_note !~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
    )
  ),
  add constraint worker_complaints_closed_by_role_kind_chk check (
    closed_by_role_kind is null
    or closed_by_role_kind in ('PM', 'HR_BOD')
  );

create index if not exists worker_complaints_assigned_idx
  on public.worker_complaints (assigned_app_user_id, status, created_at desc);

create index if not exists worker_complaints_appealed_idx
  on public.worker_complaints (appealed_at desc)
  where appealed_at is not null;

create index if not exists worker_complaints_target_pm_idx
  on public.worker_complaints (target_pm_app_user_id, created_at desc)
  where target_pm_app_user_id is not null;

create index if not exists worker_complaints_quality_verdict_idx
  on public.worker_complaints (quality_verdict, created_at desc)
  where quality_verdict is not null;

-- =============================================================================
-- SECTION 2: Zero-Grant Internal Helpers
-- =============================================================================

create or replace function public.worker_portal__internal_user_is_hr_bod(
  p_app_user_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select p_app_user_id is not null
     and not public.direct_entry_authz__internal_is_external_account(p_app_user_id)
     and (
       public.direct_entry_authz__internal_group_is_system_admin(p_app_user_id)
       or public.crm__internal_is_full_admin(p_app_user_id)
       or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'audit_view', 'ALL', null)
       or public.direct_entry_authz__internal_group_has_capability(p_app_user_id, 'audit_view', null, null)
       or public.direct_entry_authz__internal_group_has_module_role(p_app_user_id, 'leave', 'HR_REPORT_VIEWER')
       or public.direct_entry_authz__internal_group_has_module_role(p_app_user_id, 'leave', 'LEAVE_ADMIN_BOD_APPROVER')
       or public.direct_entry_authz__internal_group_has_module_role(p_app_user_id, 'crm', 'CRM_MANAGER')
       or public.direct_entry_authz__internal_group_has_module_role(p_app_user_id, 'crm', 'CRM_ADMIN')
       or public.direct_entry_authz__internal_group_has_module_role(p_app_user_id, 'crm', 'CRM_BOD_VIEWER')
     );
$function$;

revoke all on function public.worker_portal__internal_user_is_hr_bod(uuid)
  from public, anon, authenticated, service_role;

create or replace function public.worker_portal__internal_staff_contact_json(
  p_app_user_id uuid,
  p_project_id text,
  p_routing_tier text,
  p_audience text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_display_name text;
  v_is_hr_bod boolean;
  v_role_label text;
  v_phone text := null;
  v_today date := public.direct_entry_authorization_date();
  v_pm_count integer := 0;
  v_fallback_phone text := null;
begin
  if p_app_user_id is null then
    return null;
  end if;

  select nullif(pg_catalog.btrim(coalesce(u.display_name, '')), '')
    into v_display_name
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id;

  if v_display_name is null then
    return null;
  end if;

  v_is_hr_bod := public.worker_portal__internal_user_is_hr_bod(p_app_user_id);

  if v_is_hr_bod or p_routing_tier = 'HR_BOD_ONLY' then
    v_role_label := 'Nhân sự / Ban Điều hành';
    -- Hard privacy rule: NEVER expose personal phone of BoD/Admin/HR staff
    v_phone := '0366 060 116';
  else
    v_role_label := 'Quản lý dự án';
    v_phone := public.recruitment_post__internal_actor_phone(p_app_user_id);
    if v_phone is null and p_project_id is not null then
      select count(distinct u.app_user_id)::integer
        into v_pm_count
        from public.direct_entry_project_manager_assignments a
        join public.direct_entry_app_user_recruiter_links l
          on l.recruiter_id = a.manager_recruiter_id
         and l.verified = true
         and l.is_current = true
         and not l.suspended_by_account_disable
        join public.direct_entry_app_users u
          on u.app_user_id = l.app_user_id
         and u.enabled = true
       where a.project_id = p_project_id
         and a.is_current = true
         and a.revoked_at is null
         and public.salary_advance__internal_is_effective_project_manager(u.app_user_id, p_project_id, v_today);

      if v_pm_count = 1
         and public.salary_advance__internal_is_effective_project_manager(p_app_user_id, p_project_id, v_today) then
        select nullif(pg_catalog.btrim(coalesce(b.manager_phone, '')), '')
          into v_fallback_phone
          from public.recruitment_project_briefs b
         where b.project_id = p_project_id
           and b.manager_phone is not null
         order by case when b.status = 'PUBLISHED' then 0 else 1 end, b.updated_at desc
         limit 1;
        v_phone := v_fallback_phone;
      end if;
    end if;
  end if;

  return pg_catalog.jsonb_build_object(
    'display_name', v_display_name,
    'role_label', v_role_label,
    'phone', v_phone
  );
end;
$function$;

revoke all on function public.worker_portal__internal_staff_contact_json(uuid, text, text, text)
  from public, anon, authenticated, service_role;

create or replace function public.worker_portal__internal_complaint_routing_info_json(
  p_complaint public.worker_complaints,
  p_audience text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_today date := public.direct_entry_authorization_date();
  v_project_managers jsonb := '[]'::jsonb;
  v_pm_count integer := 0;
  v_fallback_phone text := null;
  v_recipients_summary text;
  v_assigned_handler jsonb := null;
  v_resolved_by_handler jsonb := null;
  v_is_staff boolean := (p_audience = 'STAFF');
begin
  if p_complaint.project_id is not null
     and (v_is_staff or p_complaint.routing_tier <> 'HR_BOD_ONLY') then
    with active_pms as (
      select distinct on (u.app_user_id)
        u.app_user_id,
        u.display_name,
        public.recruitment_post__internal_actor_phone(u.app_user_id) as direct_phone
      from public.direct_entry_project_manager_assignments a
      join public.direct_entry_app_user_recruiter_links l
        on l.recruiter_id = a.manager_recruiter_id
       and l.verified = true
       and l.is_current = true
       and not l.suspended_by_account_disable
       and l.valid_from <= v_today
       and (l.valid_to is null or (l.valid_to > l.valid_from and v_today < l.valid_to))
      join public.direct_entry_app_users u
        on u.app_user_id = l.app_user_id
       and u.enabled = true
       and u.auth_subject is not null
       and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
      join public.recruiters r
        on r.recruiter_id = a.manager_recruiter_id
       and r.active = true
     where a.project_id = p_complaint.project_id
       and a.is_current = true
       and a.revoked_at is null
       and public.salary_advance__internal_is_effective_project_manager(u.app_user_id, p_complaint.project_id, v_today)
     order by u.app_user_id asc
    )
    select count(*)::integer into v_pm_count from active_pms;

    if v_pm_count = 1 then
      select nullif(pg_catalog.btrim(coalesce(b.manager_phone, '')), '')
        into v_fallback_phone
        from public.recruitment_project_briefs b
       where b.project_id = p_complaint.project_id
         and b.manager_phone is not null
       order by case when b.status = 'PUBLISHED' then 0 else 1 end, b.updated_at desc
       limit 1;
    end if;

    with active_pms as (
      select distinct on (u.app_user_id)
        u.app_user_id,
        u.display_name,
        coalesce(
          public.recruitment_post__internal_actor_phone(u.app_user_id),
          case when v_pm_count = 1 then v_fallback_phone else null end
        ) as phone
      from public.direct_entry_project_manager_assignments a
      join public.direct_entry_app_user_recruiter_links l
        on l.recruiter_id = a.manager_recruiter_id
       and l.verified = true
       and l.is_current = true
       and not l.suspended_by_account_disable
       and l.valid_from <= v_today
       and (l.valid_to is null or (l.valid_to > l.valid_from and v_today < l.valid_to))
      join public.direct_entry_app_users u
        on u.app_user_id = l.app_user_id
       and u.enabled = true
       and u.auth_subject is not null
       and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
      join public.recruiters r
        on r.recruiter_id = a.manager_recruiter_id
       and r.active = true
     where a.project_id = p_complaint.project_id
       and a.is_current = true
       and a.revoked_at is null
       and public.salary_advance__internal_is_effective_project_manager(u.app_user_id, p_complaint.project_id, v_today)
     order by u.app_user_id asc
    )
    select coalesce(
      pg_catalog.jsonb_agg(
        case
          when v_is_staff then pg_catalog.jsonb_build_object(
            'app_user_id', pm.app_user_id,
            'display_name', pm.display_name,
            'role_label', 'Quản lý dự án',
            'phone', pm.phone
          )
          else pg_catalog.jsonb_build_object(
            'display_name', pm.display_name,
            'role_label', 'Quản lý dự án',
            'phone', pm.phone
          )
        end
        order by pm.display_name asc, pm.app_user_id asc
      ),
      '[]'::jsonb
    )
      into v_project_managers
      from active_pms pm;
  end if;

  if p_complaint.routing_tier = 'HR_BOD_ONLY' then
    if p_complaint.appeal_count >= 1 then
      v_recipients_summary := 'Ban Điều hành & Phòng Nhân sự (Kháng cáo bảo mật, QLDA không xem được)';
    else
      v_recipients_summary := 'Phòng Nhân sự & Ban Điều hành (Gửi riêng, QLDA không xem được)';
    end if;
  else
    v_recipients_summary := 'Quản lý dự án & Phòng Nhân sự / Ban Điều hành';
  end if;

  v_assigned_handler := public.worker_portal__internal_staff_contact_json(
    p_complaint.assigned_app_user_id,
    p_complaint.project_id,
    p_complaint.routing_tier,
    p_audience
  );
  v_resolved_by_handler := public.worker_portal__internal_staff_contact_json(
    p_complaint.resolved_by_app_user_id,
    p_complaint.project_id,
    p_complaint.routing_tier,
    p_audience
  );

  return pg_catalog.jsonb_build_object(
    'hotline_phone', '0366 060 116',
    'hotline_tel', '0366060116',
    'recipients_summary', v_recipients_summary,
    'project_managers', v_project_managers,
    'assigned_handler', v_assigned_handler,
    'resolved_by_handler', v_resolved_by_handler
  );
end;
$function$;

revoke all on function public.worker_portal__internal_complaint_routing_info_json(public.worker_complaints, text)
  from public, anon, authenticated, service_role;

create or replace function public.worker_portal__internal_assignable_staff_json()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_today date := public.direct_entry_authorization_date();
  v_result jsonb := '[]'::jsonb;
begin
  with staff_pool as (
    select
      u.app_user_id,
      u.display_name,
      public.worker_portal__internal_user_is_hr_bod(u.app_user_id) as is_hr_bod,
      coalesce(
        array(
          select distinct p.project_id
            from public.direct_entry_projects p
           where public.salary_advance__internal_is_effective_project_manager(u.app_user_id, p.project_id, v_today)
           order by p.project_id asc
        ),
        array[]::text[]
      ) as managed_project_ids
    from public.direct_entry_app_users u
   where u.enabled = true
     and u.auth_subject is not null
     and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
  )
  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'app_user_id', sp.app_user_id,
        'display_name', sp.display_name,
        'role_label', case
          when sp.is_hr_bod then 'Nhân sự / Ban Điều hành'
          else 'Quản lý dự án'
        end,
        'is_hr_bod', sp.is_hr_bod,
        'managed_project_ids', pg_catalog.to_jsonb(sp.managed_project_ids)
      )
      order by sp.is_hr_bod desc, sp.display_name asc, sp.app_user_id asc
    ),
    '[]'::jsonb
  )
    into v_result
    from staff_pool sp
   where sp.is_hr_bod or coalesce(pg_catalog.array_length(sp.managed_project_ids, 1), 0) > 0;

  return v_result;
end;
$function$;

revoke all on function public.worker_portal__internal_assignable_staff_json()
  from public, anon, authenticated, service_role;

-- Update existing detail_json helper (exact 2-param signature preserved)
create or replace function public.worker_portal__internal_complaint_detail_json(
  p_complaint public.worker_complaints,
  p_audience text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_project_name text := null;
  v_photos jsonb := '[]'::jsonb;
  v_messages jsonb := '[]'::jsonb;
  v_routing jsonb;
  v_wa public.worker_accounts%rowtype;
  v_worker_code text := null;
  v_url_prefix text;
  v_can_appeal boolean;
  v_verdict_by_name text := null;
  v_target_pm_name text := null;
begin
  if p_complaint.project_id is not null then
    select prj.display_name
      into v_project_name
      from public.direct_entry_projects prj
     where prj.project_id = p_complaint.project_id;
  end if;

  v_url_prefix := case
    when p_audience = 'STAFF' then '/api/worker-complaints/'
    else '/api/worker/complaints/'
  end;

  v_routing := public.worker_portal__internal_complaint_routing_info_json(p_complaint, p_audience);
  v_can_appeal := (
    p_complaint.status in ('RESOLVED', 'REJECTED')
    and coalesce(p_complaint.appeal_count, 0) = 0
  );

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'photo_id', ph.photo_id,
        'sort_order', ph.sort_order,
        'mime_type', ph.mime_type,
        'size_bytes', ph.size_bytes,
        'url', v_url_prefix || p_complaint.complaint_id::text || '/photos/' || ph.photo_id::text,
        'created_at', public.project_hub__internal_iso_utc(ph.created_at)
      )
      order by ph.sort_order asc, ph.created_at asc
    ),
    '[]'::jsonb
  )
    into v_photos
    from public.worker_complaint_photos ph
   where ph.complaint_id = p_complaint.complaint_id;

  if p_audience = 'STAFF' then
    select coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'message_id', m.message_id,
          'sender_kind', m.sender_kind,
          'sender_app_user_id', m.sender_app_user_id,
          'sender_display_label', case
            when m.sender_kind = 'STAFF' and sc.contact is not null
              then (sc.contact->>'display_name') || ' · ' || (sc.contact->>'role_label')
            else m.sender_display_label
          end,
          'sender_role_label', case
            when m.sender_kind = 'WORKER' then 'Người lao động'
            when sc.contact is not null then (sc.contact->>'role_label')
            else m.sender_display_label
          end,
          'sender_phone', case
            when m.sender_kind = 'STAFF' and sc.contact is not null then (sc.contact->>'phone')
            else null
          end,
          'visibility', m.visibility,
          'body', m.body,
          'created_at', public.project_hub__internal_iso_utc(m.created_at)
        )
        order by m.created_at asc, m.message_id asc
      ),
      '[]'::jsonb
    )
      into v_messages
      from public.worker_complaint_messages m
      left join lateral (
        select public.worker_portal__internal_staff_contact_json(
          m.sender_app_user_id,
          p_complaint.project_id,
          p_complaint.routing_tier,
          'STAFF'
        ) as contact
      ) sc on m.sender_kind = 'STAFF' and m.sender_app_user_id is not null
     where m.complaint_id = p_complaint.complaint_id;

    select wa.*
      into v_wa
      from public.worker_accounts wa
     where wa.worker_account_id = p_complaint.worker_account_id;

    if p_complaint.worker_id is not null then
      select wp.worker_code
        into v_worker_code
        from public.worker_profiles wp
       where wp.worker_id = p_complaint.worker_id;
    end if;

    if p_complaint.quality_verdict_by_app_user_id is not null then
      select u.display_name
        into v_verdict_by_name
        from public.direct_entry_app_users u
       where u.app_user_id = p_complaint.quality_verdict_by_app_user_id;
    end if;

    if p_complaint.target_pm_app_user_id is not null then
      select u.display_name
        into v_target_pm_name
        from public.direct_entry_app_users u
       where u.app_user_id = p_complaint.target_pm_app_user_id;
    end if;

    return pg_catalog.jsonb_build_object(
      'complaint_id', p_complaint.complaint_id,
      'complaint_code', p_complaint.complaint_code,
      'worker_account_id', p_complaint.worker_account_id,
      'worker_id', p_complaint.worker_id,
      'worker_display_name', v_wa.display_name,
      'worker_code', v_worker_code,
      'cccd_masked', case
        when v_wa.cccd_last4 is not null then '********' || v_wa.cccd_last4
        else null
      end,
      'category', p_complaint.category,
      'is_confidential_to_pm', p_complaint.is_confidential_to_pm,
      'routing_tier', p_complaint.routing_tier,
      'title', p_complaint.title,
      'description', p_complaint.description,
      'status', p_complaint.status,
      'entry_id', p_complaint.entry_id,
      'project_id', p_complaint.project_id,
      'project_name', v_project_name,
      'resolution_summary', p_complaint.resolution_summary,
      'assigned_app_user_id', p_complaint.assigned_app_user_id,
      'resolved_by_app_user_id', p_complaint.resolved_by_app_user_id,
      'closed_by_role_kind', p_complaint.closed_by_role_kind,
      'escalated_at', public.project_hub__internal_iso_utc(p_complaint.escalated_at),
      'appealed_at', public.project_hub__internal_iso_utc(p_complaint.appealed_at),
      'appeal_reason', p_complaint.appeal_reason,
      'appeal_count', coalesce(p_complaint.appeal_count, 0)::integer,
      'can_appeal', v_can_appeal,
      'quality_verdict', p_complaint.quality_verdict,
      'quality_verdict_note', p_complaint.quality_verdict_note,
      'quality_verdict_by_app_user_id', p_complaint.quality_verdict_by_app_user_id,
      'quality_verdict_by_name', v_verdict_by_name,
      'quality_verdict_at', public.project_hub__internal_iso_utc(p_complaint.quality_verdict_at),
      'target_pm_app_user_id', p_complaint.target_pm_app_user_id,
      'target_pm_display_name', v_target_pm_name,
      'version', p_complaint.version,
      'created_at', public.project_hub__internal_iso_utc(p_complaint.created_at),
      'updated_at', public.project_hub__internal_iso_utc(p_complaint.updated_at),
      'resolved_at', public.project_hub__internal_iso_utc(p_complaint.resolved_at),
      'photos', v_photos,
      'messages', v_messages
    ) || v_routing;
  end if;

  -- Worker audience: strictly PUBLIC messages only; NEVER expose sender_app_user_id or quality_verdict
  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'message_id', m.message_id,
        'sender_kind', m.sender_kind,
        'sender_display_label', case
          when m.sender_kind = 'STAFF' and sc.contact is not null
            then (sc.contact->>'display_name') || ' · ' || (sc.contact->>'role_label')
          else m.sender_display_label
        end,
        'sender_role_label', case
          when m.sender_kind = 'WORKER' then 'Người lao động'
          when sc.contact is not null then (sc.contact->>'role_label')
          else m.sender_display_label
        end,
        'sender_phone', case
          when m.sender_kind = 'STAFF' and sc.contact is not null then (sc.contact->>'phone')
          else null
        end,
        'visibility', m.visibility,
        'body', m.body,
        'created_at', public.project_hub__internal_iso_utc(m.created_at)
      )
      order by m.created_at asc, m.message_id asc
    ),
    '[]'::jsonb
  )
    into v_messages
    from public.worker_complaint_messages m
    left join lateral (
      select public.worker_portal__internal_staff_contact_json(
        m.sender_app_user_id,
        p_complaint.project_id,
        p_complaint.routing_tier,
        'WORKER'
      ) as contact
    ) sc on m.sender_kind = 'STAFF' and m.sender_app_user_id is not null
   where m.complaint_id = p_complaint.complaint_id
     and m.visibility = 'PUBLIC';

  return pg_catalog.jsonb_build_object(
    'complaint_id', p_complaint.complaint_id,
    'complaint_code', p_complaint.complaint_code,
    'category', p_complaint.category,
    'is_confidential_to_pm', p_complaint.is_confidential_to_pm,
    'routing_tier', p_complaint.routing_tier,
    'title', p_complaint.title,
    'description', p_complaint.description,
    'status', p_complaint.status,
    'entry_id', p_complaint.entry_id,
    'project_id', p_complaint.project_id,
    'project_name', v_project_name,
    'resolution_summary', p_complaint.resolution_summary,
    'appealed_at', public.project_hub__internal_iso_utc(p_complaint.appealed_at),
    'appeal_reason', p_complaint.appeal_reason,
    'appeal_count', coalesce(p_complaint.appeal_count, 0)::integer,
    'can_appeal', v_can_appeal,
    'version', p_complaint.version,
    'created_at', public.project_hub__internal_iso_utc(p_complaint.created_at),
    'updated_at', public.project_hub__internal_iso_utc(p_complaint.updated_at),
    'resolved_at', public.project_hub__internal_iso_utc(p_complaint.resolved_at),
    'photos', v_photos,
    'messages', v_messages
  ) || v_routing;
end;
$function$;

revoke all on function public.worker_portal__internal_complaint_detail_json(public.worker_complaints, text)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 3: Updated Worker Portal RPCs + New Appeal RPC
-- =============================================================================

create or replace function public.worker_portal_list_complaints_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_status text default null,
  p_limit integer default 20,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_wa public.worker_accounts%rowtype;
  v_status text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_status, ''))), '');
  v_limit integer := coalesce(p_limit, 20);
  v_offset integer := coalesce(p_offset, 0);
  v_today_vn date := public.direct_entry_authorization_date();
  v_counts jsonb;
  v_total integer := 0;
  v_items jsonb := '[]'::jsonb;
  v_episodes jsonb := '[]'::jsonb;
begin
  v_wa := public.worker_account__internal_assert_worker_session(p_auth_subject, p_app_user_id);

  if v_status is not null and v_status not in ('OPEN', 'IN_PROGRESS', 'RESOLVED', 'REJECTED') then
    raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
  end if;
  if v_limit < 1 or v_limit > 100 or v_offset < 0 then
    raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
  end if;

  select pg_catalog.jsonb_build_object(
    'total', count(*)::integer,
    'open', count(*) filter (where c.status = 'OPEN')::integer,
    'in_progress', count(*) filter (where c.status = 'IN_PROGRESS')::integer,
    'resolved', count(*) filter (where c.status = 'RESOLVED')::integer,
    'rejected', count(*) filter (where c.status = 'REJECTED')::integer
  )
    into v_counts
    from public.worker_complaints c
   where c.worker_account_id = v_wa.worker_account_id;

  select count(*)::integer
    into v_total
    from public.worker_complaints c
   where c.worker_account_id = v_wa.worker_account_id
     and (v_status is null or c.status = v_status);

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'complaint_id', t.complaint_id,
        'complaint_code', t.complaint_code,
        'category', t.category,
        'is_confidential_to_pm', t.is_confidential_to_pm,
        'routing_tier', t.routing_tier,
        'title', t.title,
        'status', t.status,
        'entry_id', t.entry_id,
        'project_id', t.project_id,
        'project_name', t.project_name,
        'photo_count', t.photo_count,
        'message_count', t.message_count,
        'resolution_summary', t.resolution_summary,
        'assigned_handler_name', t.assigned_handler_name,
        'appealed_at', public.project_hub__internal_iso_utc(t.appealed_at),
        'appeal_count', t.appeal_count,
        'can_appeal', (t.status in ('RESOLVED', 'REJECTED') and t.appeal_count = 0),
        'version', t.version,
        'created_at', public.project_hub__internal_iso_utc(t.created_at),
        'updated_at', public.project_hub__internal_iso_utc(t.updated_at),
        'resolved_at', public.project_hub__internal_iso_utc(t.resolved_at)
      )
      order by t.created_at desc, t.complaint_id desc
    ),
    '[]'::jsonb
  )
    into v_items
    from (
      select
        c.complaint_id,
        c.complaint_code,
        c.category,
        c.is_confidential_to_pm,
        c.routing_tier,
        c.title,
        c.status,
        c.entry_id,
        c.project_id,
        prj.display_name as project_name,
        (
          select count(*)::integer
            from public.worker_complaint_photos ph
           where ph.complaint_id = c.complaint_id
        ) as photo_count,
        (
          select count(*)::integer
            from public.worker_complaint_messages m
           where m.complaint_id = c.complaint_id
             and m.visibility = 'PUBLIC'
        ) as message_count,
        c.resolution_summary,
        u_assigned.display_name as assigned_handler_name,
        c.appealed_at,
        coalesce(c.appeal_count, 0)::integer as appeal_count,
        c.version,
        c.created_at,
        c.updated_at,
        c.resolved_at
      from public.worker_complaints c
      left join public.direct_entry_projects prj
        on prj.project_id = c.project_id
      left join public.direct_entry_app_users u_assigned
        on u_assigned.app_user_id = c.assigned_app_user_id
     where c.worker_account_id = v_wa.worker_account_id
       and (v_status is null or c.status = v_status)
     order by c.created_at desc, c.complaint_id desc
     limit v_limit offset v_offset
    ) t;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'entry_id', ep.entry_id,
        'employee_code', ep.employee_code,
        'project_id', ep.project_id,
        'project_name', ep.project_name,
        'first_work_date', ep.first_work_date::text,
        'employment_status', ep.employment_status
      )
      order by ep.first_work_date desc, ep.created_at desc, ep.entry_id asc
    ),
    '[]'::jsonb
  )
    into v_episodes
    from (
      select
        e.entry_id,
        e.employee_code,
        e.project_id,
        coalesce(pr.display_name, e.project_id) as project_name,
        e.first_work_date,
        coalesce(st.status, 'UNCONFIRMED') as employment_status,
        e.created_at
      from public.worker_account_entry_links l
      join public.direct_entries e
        on e.entry_id = l.entry_id
       and e.deleted_at is null
       and e.voided_at is null
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
       and s.state = 'SUBMITTED'
      join public.direct_entry_projects pr
        on pr.project_id = e.project_id
      left join lateral (
        select es.status
          from public.direct_entry_employment_status_events es
         where es.entry_id = e.entry_id
           and (es.effective_date is null or es.effective_date <= v_today_vn)
           and not exists (
             select 1
               from public.direct_entry_employment_status_events sup
              where sup.supersedes_event_id = es.event_id
           )
         order by es.effective_date desc nulls last, es.version desc
         limit 1
      ) st on true
      where l.worker_account_id = v_wa.worker_account_id
        and l.link_state = 'VERIFIED'
        and (v_wa.worker_id is null or e.worker_id = v_wa.worker_id)
      order by e.first_work_date desc, e.created_at desc, e.entry_id asc
      limit 50
    ) ep;

  return pg_catalog.jsonb_build_object(
    'worker_account_id', v_wa.worker_account_id,
    'total', v_total,
    'limit', v_limit,
    'offset', v_offset,
    'counts', v_counts,
    'items', v_items,
    'episodes', v_episodes
  );
end;
$function$;

revoke all on function public.worker_portal_list_complaints_v1(uuid, uuid, text, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_list_complaints_v1(uuid, uuid, text, integer, integer)
  to service_role;

-- Update create_complaint_v1 (exact 10-param signature preserved) to auto-populate target_pm_app_user_id
create or replace function public.worker_portal_create_complaint_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_category text,
  p_title text,
  p_description text,
  p_entry_id uuid default null,
  p_is_confidential_to_pm boolean default false,
  p_photos jsonb default '[]'::jsonb,
  p_idempotency_key text default null,
  p_complaint_id uuid default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_wa public.worker_accounts%rowtype;
  v_worker_id uuid;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today date := public.direct_entry_authorization_date();
  v_idem text;
  v_category text;
  v_category_label text;
  v_worker_name text := null;
  v_entry_display_name text := null;
  v_title text;
  v_desc text;
  v_confidential boolean;
  v_routing_tier text;
  v_project_id text := null;
  v_target_pm_id uuid := null;
  v_pm_count integer := 0;
  v_photos jsonb := coalesce(p_photos, '[]'::jsonb);
  v_fingerprint text;
  v_existing public.worker_complaints%rowtype;
  v_inserted public.worker_complaints%rowtype;
  v_complaint_id uuid := coalesce(p_complaint_id, gen_random_uuid());
  v_seq bigint;
  v_code text;
  v_photo jsonb;
  v_photo_id uuid;
  v_sort_order integer;
  v_bucket text;
  v_key text;
  v_mime text;
  v_size integer;
  v_sha text;
  v_expected_key_re text;
begin
  v_wa := public.worker_account__internal_assert_worker_session(p_auth_subject, p_app_user_id);
  v_worker_id := coalesce(v_wa.worker_id, public.worker_portal__internal_resolve_worker_id(v_wa));

  if p_idempotency_key is null then
    raise exception 'WORKER_COMPLAINT_IDEMPOTENCY_INVALID' using errcode = '22023';
  end if;
  v_idem := pg_catalog.btrim(p_idempotency_key);
  if pg_catalog.char_length(v_idem) not between 16 and 128
     or v_idem !~ '^[A-Za-z0-9._:-]+$' then
    raise exception 'WORKER_COMPLAINT_IDEMPOTENCY_INVALID' using errcode = '22023';
  end if;

  v_category := pg_catalog.upper(pg_catalog.btrim(coalesce(p_category, '')));
  if v_category not in ('ATTENDANCE', 'PAYROLL_ADVANCE', 'PROJECT_MANAGER', 'WORKPLACE_ENVIRONMENT') then
    raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
  end if;

  if p_description is null then
    raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
  end if;
  v_desc := pg_catalog.btrim(pg_catalog.regexp_replace(p_description, E'\r\n?', E'\n', 'g'));
  if pg_catalog.char_length(v_desc) not between 10 and 4000
     or v_desc ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]' then
    raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
  end if;

  if pg_catalog.jsonb_typeof(v_photos) <> 'array' then
    raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
  end if;
  if pg_catalog.jsonb_array_length(v_photos) > 10 then
    raise exception 'WORKER_COMPLAINT_TOO_MANY_PHOTOS' using errcode = '22023';
  end if;

  v_confidential := (v_category = 'PROJECT_MANAGER');
  v_routing_tier := case when v_confidential then 'HR_BOD_ONLY' else 'PROJECT_AND_HR' end;

  if p_entry_id is not null then
    select e.project_id,
           nullif(pg_catalog.btrim(coalesce(e.worker_details->>'display_name', '')), '')
      into v_project_id, v_entry_display_name
      from public.worker_account_entry_links l
      join public.direct_entries e
        on e.entry_id = l.entry_id
       and e.deleted_at is null
       and e.voided_at is null
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
       and s.state = 'SUBMITTED'
     where l.worker_account_id = v_wa.worker_account_id
       and l.entry_id = p_entry_id
       and l.link_state = 'VERIFIED'
       and (v_wa.worker_id is null or e.worker_id = v_wa.worker_id);

    if not found then
      raise exception 'WORKER_COMPLAINT_ENTRY_INVALID' using errcode = '22023';
    end if;
  end if;

  -- Auto-populate target_pm_app_user_id when project has exactly 1 active effective PM
  if v_project_id is not null then
    with active_pms as (
      select distinct u.app_user_id
        from public.direct_entry_project_manager_assignments a
        join public.direct_entry_app_user_recruiter_links l
          on l.recruiter_id = a.manager_recruiter_id
         and l.verified = true
         and l.is_current = true
         and not l.suspended_by_account_disable
        join public.direct_entry_app_users u
          on u.app_user_id = l.app_user_id
         and u.enabled = true
         and u.auth_subject is not null
       where a.project_id = v_project_id
         and a.is_current = true
         and a.revoked_at is null
         and public.salary_advance__internal_is_effective_project_manager(u.app_user_id, v_project_id, v_today)
    )
    select count(*)::integer,
           case when count(*) = 1 then min(app_user_id::text)::uuid else null end
      into v_pm_count, v_target_pm_id
      from active_pms;
  end if;

  if v_worker_id is not null then
    select nullif(
             pg_catalog.btrim(pg_catalog.regexp_replace(coalesce(wp.display_name, ''), '[\x00-\x1F\x7F]+', ' ', 'g')),
             ''
           )
      into v_worker_name
      from public.worker_profiles wp
     where wp.worker_id = v_worker_id;
  end if;

  if v_worker_name is null and v_entry_display_name is not null then
    v_worker_name := nullif(
      pg_catalog.btrim(pg_catalog.regexp_replace(v_entry_display_name, '[\x00-\x1F\x7F]+', ' ', 'g')),
      ''
    );
  end if;

  if v_worker_name is null then
    select nullif(
             pg_catalog.btrim(
               pg_catalog.regexp_replace(coalesce(e.worker_details->>'display_name', ''), '[\x00-\x1F\x7F]+', ' ', 'g')
             ),
             ''
           )
      into v_worker_name
      from public.worker_account_entry_links l
      join public.direct_entries e
        on e.entry_id = l.entry_id
       and e.deleted_at is null
       and e.voided_at is null
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
       and s.state = 'SUBMITTED'
     where l.worker_account_id = v_wa.worker_account_id
       and l.link_state = 'VERIFIED'
     order by l.verified_at desc nulls last, e.created_at desc, e.entry_id desc
     limit 1;
  end if;

  if v_worker_name is null and v_wa.app_user_id is not null then
    select nullif(
             pg_catalog.btrim(pg_catalog.regexp_replace(coalesce(u.display_name, ''), '[\x00-\x1F\x7F]+', ' ', 'g')),
             ''
           )
      into v_worker_name
      from public.direct_entry_app_users u
     where u.app_user_id = v_wa.app_user_id;
  end if;

  v_worker_name := coalesce(v_worker_name, 'NLĐ');

  v_category_label := case v_category
    when 'ATTENDANCE' then 'Chấm công'
    when 'PAYROLL_ADVANCE' then 'Lương & Ứng lương'
    when 'PROJECT_MANAGER' then 'Quản lý dự án'
    when 'WORKPLACE_ENVIRONMENT' then 'Môi trường làm việc'
  end;

  v_title := pg_catalog.btrim(
    pg_catalog.left(v_worker_name || ' - Khiếu nại ' || v_category_label, 200)
  );

  v_fingerprint := pg_catalog.encode(
    pg_catalog.sha256(
      pg_catalog.convert_to(
        v_category || '|' || v_title || '|' || v_desc || '|'
          || coalesce(p_entry_id::text, '') || '|' || v_confidential::text,
        'UTF8'
      )
    ),
    'hex'
  );

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('worker_complaint:' || v_wa.worker_account_id::text || ':' || v_idem, 0)
  );

  select c.*
    into v_existing
    from public.worker_complaints c
   where c.worker_account_id = v_wa.worker_account_id
     and c.idempotency_key = v_idem;

  if found then
    if v_existing.request_fingerprint <> v_fingerprint then
      raise exception 'WORKER_COMPLAINT_IDEMPOTENCY_CONFLICT' using errcode = 'PT409';
    end if;
    return pg_catalog.jsonb_build_object(
      'idempotent_replay', true,
      'complaint', public.worker_portal__internal_complaint_detail_json(v_existing, 'WORKER')
    );
  end if;

  v_seq := pg_catalog.nextval('public.worker_complaint_code_seq');
  v_code := 'KN-'
    || pg_catalog.to_char(v_now at time zone 'Asia/Ho_Chi_Minh', 'YYYYMM')
    || '-'
    || pg_catalog.lpad(v_seq::text, greatest(4, pg_catalog.char_length(v_seq::text)), '0');

  insert into public.worker_complaints (
    complaint_id,
    complaint_code,
    worker_account_id,
    worker_id,
    entry_id,
    project_id,
    target_pm_app_user_id,
    category,
    is_confidential_to_pm,
    routing_tier,
    title,
    description,
    status,
    version,
    idempotency_key,
    request_fingerprint,
    created_at,
    updated_at
  ) values (
    v_complaint_id,
    v_code,
    v_wa.worker_account_id,
    v_worker_id,
    p_entry_id,
    v_project_id,
    v_target_pm_id,
    v_category,
    v_confidential,
    v_routing_tier,
    v_title,
    v_desc,
    'OPEN',
    1,
    v_idem,
    v_fingerprint,
    v_now,
    v_now
  )
  returning * into v_inserted;

  v_expected_key_re := '^(preview|production)/worker-complaints/'
    || pg_catalog.lower(v_wa.worker_account_id::text)
    || '/'
    || pg_catalog.lower(v_inserted.complaint_id::text)
    || '/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(jpg|png|webp)$';

  for v_photo in
    select elem from pg_catalog.jsonb_array_elements(v_photos) as elem
  loop
    if pg_catalog.jsonb_typeof(v_photo) <> 'object' then
      raise exception 'WORKER_COMPLAINT_PHOTO_INVALID' using errcode = '22023';
    end if;

    begin
      v_photo_id := nullif(pg_catalog.btrim(coalesce(v_photo->>'photo_id', '')), '')::uuid;
      v_sort_order := (v_photo->>'sort_order')::integer;
      v_size := (v_photo->>'size_bytes')::integer;
    exception
      when invalid_text_representation or numeric_value_out_of_range then
        raise exception 'WORKER_COMPLAINT_PHOTO_INVALID' using errcode = '22023';
    end;

    v_bucket := pg_catalog.btrim(coalesce(v_photo->>'storage_bucket', ''));
    v_key := pg_catalog.btrim(coalesce(v_photo->>'storage_key', ''));
    v_mime := pg_catalog.lower(pg_catalog.btrim(coalesce(v_photo->>'mime_type', '')));
    v_sha := pg_catalog.lower(pg_catalog.btrim(coalesce(v_photo->>'sha256', '')));

    if v_photo_id is null
       or v_sort_order is null or v_sort_order not between 1 and 10
       or v_bucket !~ '^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$'
       or v_key !~ v_expected_key_re
       or v_mime not in ('image/jpeg', 'image/png', 'image/webp')
       or v_size is null or v_size not between 1 and 10485760
       or v_sha !~ '^[0-9a-f]{64}$' then
      raise exception 'WORKER_COMPLAINT_PHOTO_INVALID' using errcode = '22023';
    end if;

    insert into public.worker_complaint_photos (
      photo_id,
      complaint_id,
      sort_order,
      storage_bucket,
      storage_key,
      mime_type,
      size_bytes,
      sha256,
      created_at
    ) values (
      v_photo_id,
      v_inserted.complaint_id,
      v_sort_order::smallint,
      v_bucket,
      v_key,
      v_mime,
      v_size,
      v_sha,
      v_now
    );
  end loop;

  return pg_catalog.jsonb_build_object(
    'idempotent_replay', false,
    'complaint', public.worker_portal__internal_complaint_detail_json(v_inserted, 'WORKER')
  );
end;
$function$;

revoke all on function public.worker_portal_create_complaint_v1(
  uuid, uuid, text, text, text, uuid, boolean, jsonb, text, uuid
) from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_create_complaint_v1(
  uuid, uuid, text, text, text, uuid, boolean, jsonb, text, uuid
) to service_role;

-- NEW RPC #1: Worker Appeal to BoD (strictly hides ticket from QLDA)
create or replace function public.worker_portal_appeal_complaint_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_complaint_id uuid,
  p_reason text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_wa public.worker_accounts%rowtype;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_complaint public.worker_complaints%rowtype;
  v_updated public.worker_complaints%rowtype;
  v_idem text;
  v_reason text;
  v_fingerprint text;
  v_msg_body text;
  v_msg_idem text;
  v_msg_fp text;
  v_keep_assignee uuid := null;
begin
  v_wa := public.worker_account__internal_assert_worker_session(p_auth_subject, p_app_user_id);

  if p_complaint_id is null then
    raise exception 'WORKER_COMPLAINT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if p_idempotency_key is null then
    raise exception 'WORKER_COMPLAINT_IDEMPOTENCY_INVALID' using errcode = '22023';
  end if;
  v_idem := pg_catalog.btrim(p_idempotency_key);
  if pg_catalog.char_length(v_idem) not between 16 and 128
     or v_idem !~ '^[A-Za-z0-9._:-]+$' then
    raise exception 'WORKER_COMPLAINT_IDEMPOTENCY_INVALID' using errcode = '22023';
  end if;

  if p_reason is null then
    raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
  end if;
  v_reason := pg_catalog.btrim(pg_catalog.regexp_replace(p_reason, E'\r\n?', E'\n', 'g'));
  if pg_catalog.char_length(v_reason) not between 10 and 2000
     or v_reason ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]' then
    raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
  end if;

  select c.*
    into v_complaint
    from public.worker_complaints c
   where c.complaint_id = p_complaint_id
     and c.worker_account_id = v_wa.worker_account_id
   for update;

  if not found then
    raise exception 'WORKER_COMPLAINT_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_fingerprint := pg_catalog.encode(
    pg_catalog.sha256(
      pg_catalog.convert_to(v_complaint.complaint_id::text || '|' || v_reason, 'UTF8')
    ),
    'hex'
  );

  if v_complaint.appeal_idempotency_key = v_idem then
    if v_complaint.appeal_fingerprint <> v_fingerprint then
      raise exception 'WORKER_COMPLAINT_IDEMPOTENCY_CONFLICT' using errcode = 'PT409';
    end if;
    return pg_catalog.jsonb_build_object(
      'idempotent_replay', true,
      'complaint', public.worker_portal__internal_complaint_detail_json(v_complaint, 'WORKER')
    );
  end if;

  if v_complaint.status not in ('RESOLVED', 'REJECTED')
     or coalesce(v_complaint.appeal_count, 0) >= 1 then
    raise exception 'WORKER_COMPLAINT_APPEAL_NOT_ALLOWED' using errcode = 'PT409';
  end if;

  if v_complaint.assigned_app_user_id is not null
     and public.worker_portal__internal_user_is_hr_bod(v_complaint.assigned_app_user_id) then
    v_keep_assignee := v_complaint.assigned_app_user_id;
  end if;

  update public.worker_complaints c
     set is_confidential_to_pm = true,
         routing_tier = 'HR_BOD_ONLY',
         status = 'IN_PROGRESS',
         appealed_at = v_now,
         appeal_reason = v_reason,
         appeal_count = 1,
         appeal_idempotency_key = v_idem,
         appeal_fingerprint = v_fingerprint,
         escalated_at = coalesce(c.escalated_at, v_now),
         resolved_at = null,
         resolved_by_app_user_id = null,
         closed_by_role_kind = null,
         assigned_app_user_id = v_keep_assignee,
         version = c.version + 1,
         updated_at = v_now
   where c.complaint_id = v_complaint.complaint_id
   returning * into v_updated;

  v_msg_body := '[Kháng cáo lên Ban Giám đốc] ' || v_reason;
  v_msg_idem := 'appeal:' || pg_catalog.left(v_idem, 121);
  v_msg_fp := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to('WORKER|PUBLIC|' || v_msg_body, 'UTF8')),
    'hex'
  );

  insert into public.worker_complaint_messages (
    complaint_id,
    sender_kind,
    sender_app_user_id,
    sender_display_label,
    visibility,
    body,
    idempotency_key,
    request_fingerprint,
    created_at
  ) values (
    v_updated.complaint_id,
    'WORKER',
    null,
    'Bạn',
    'PUBLIC',
    v_msg_body,
    v_msg_idem,
    v_msg_fp,
    v_now
  )
  on conflict (complaint_id, sender_kind, idempotency_key) do nothing;

  return pg_catalog.jsonb_build_object(
    'idempotent_replay', false,
    'complaint', public.worker_portal__internal_complaint_detail_json(v_updated, 'WORKER')
  );
end;
$function$;

revoke all on function public.worker_portal_appeal_complaint_v1(uuid, uuid, uuid, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_appeal_complaint_v1(uuid, uuid, uuid, text, text)
  to service_role;

-- =============================================================================
-- SECTION 4: Internal BI List V2, Detail/Update/Message Updates & Manage V2
-- =============================================================================

-- NEW RPC #2: Extended BI list with assignee, appealed_only, quality_verdict filters + assignable_staff
create or replace function public.worker_portal_bi_list_complaints_v2(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_status text default null,
  p_category text default null,
  p_project_id text default null,
  p_routing_tier text default null,
  p_search text default null,
  p_assignee text default null,
  p_appealed_only boolean default false,
  p_quality_verdict text default null,
  p_limit integer default 20,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_can_view boolean;
  v_can_view_hr_bod_only boolean;
  v_managed_projects text[];
  v_today date := public.direct_entry_authorization_date();
  v_status text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_status, ''))), '');
  v_category text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_category, ''))), '');
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_routing_tier text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_routing_tier, ''))), '');
  v_search text := nullif(pg_catalog.btrim(coalesce(p_search, '')), '');
  v_assignee_raw text := nullif(pg_catalog.btrim(coalesce(p_assignee, '')), '');
  v_assignee_mode text := null;
  v_assignee_uuid uuid := null;
  v_appealed_only boolean := coalesce(p_appealed_only, false);
  v_quality_verdict text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_quality_verdict, ''))), '');
  v_search_like text := null;
  v_limit integer := coalesce(p_limit, 20);
  v_offset integer := coalesce(p_offset, 0);
  v_counts jsonb;
  v_total integer := 0;
  v_items jsonb := '[]'::jsonb;
  v_assignable_staff jsonb := '[]'::jsonb;
begin
  v_access := public.worker_portal__internal_resolve_bi_actor_access(p_auth_subject, p_app_user_id);
  v_can_view := coalesce((v_access->>'can_view')::boolean, false);
  v_can_view_hr_bod_only := coalesce((v_access->>'can_view_hr_bod_only')::boolean, false);
  v_managed_projects := coalesce(
    array(select pg_catalog.jsonb_array_elements_text(v_access->'managed_project_ids')),
    array[]::text[]
  );

  if not v_can_view then
    raise exception 'WORKER_COMPLAINT_FORBIDDEN' using errcode = '42501';
  end if;

  if v_status is not null and v_status not in ('OPEN', 'IN_PROGRESS', 'RESOLVED', 'REJECTED') then
    raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
  end if;
  if v_category is not null and v_category not in ('ATTENDANCE', 'PAYROLL_ADVANCE', 'PROJECT_MANAGER', 'WORKPLACE_ENVIRONMENT', 'OTHER') then
    raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
  end if;
  if v_routing_tier is not null and v_routing_tier not in ('PROJECT_AND_HR', 'HR_BOD_ONLY') then
    raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
  end if;
  if v_quality_verdict is not null then
    if not v_can_view_hr_bod_only then
      raise exception 'WORKER_COMPLAINT_FORBIDDEN' using errcode = '42501';
    end if;
    if v_quality_verdict not in ('VALID', 'PARTIALLY_VALID', 'UNFOUNDED', 'SPAM_DUPLICATE', 'UNRATED') then
      raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
    end if;
  end if;
  if v_assignee_raw is not null then
    if pg_catalog.lower(v_assignee_raw) = 'unassigned' then
      v_assignee_mode := 'UNASSIGNED';
    elsif pg_catalog.lower(v_assignee_raw) = 'mine' then
      v_assignee_mode := 'MINE';
    else
      begin
        v_assignee_uuid := v_assignee_raw::uuid;
        v_assignee_mode := 'USER';
      exception
        when invalid_text_representation then
          raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
      end;
    end if;
  end if;
  if v_limit < 1 or v_limit > 100 or v_offset < 0 then
    raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
  end if;
  if v_search is not null then
    v_search_like := '%' || pg_catalog.replace(
      pg_catalog.replace(
        pg_catalog.replace(v_search, '\', '\\'),
        '%', '\%'
      ),
      '_', '\_'
    ) || '%';
  end if;

  select pg_catalog.jsonb_build_object(
    'total', count(*)::integer,
    'open', count(*) filter (where c.status = 'OPEN')::integer,
    'in_progress', count(*) filter (where c.status = 'IN_PROGRESS')::integer,
    'resolved', count(*) filter (where c.status = 'RESOLVED')::integer,
    'rejected', count(*) filter (where c.status = 'REJECTED')::integer,
    'appealed', count(*) filter (where c.appeal_count >= 1)::integer,
    'unassigned', count(*) filter (where c.assigned_app_user_id is null and c.status in ('OPEN', 'IN_PROGRESS'))::integer
  )
    into v_counts
    from public.worker_complaints c
   where (
     v_can_view_hr_bod_only
     or (c.routing_tier = 'PROJECT_AND_HR' and c.project_id = any(v_managed_projects))
   );

  select count(*)::integer
    into v_total
    from public.worker_complaints c
    join public.worker_accounts wa
      on wa.worker_account_id = c.worker_account_id
    left join public.worker_profiles wp
      on wp.worker_id = c.worker_id
    left join public.direct_entry_projects prj
      on prj.project_id = c.project_id
   where (
     v_can_view_hr_bod_only
     or (c.routing_tier = 'PROJECT_AND_HR' and c.project_id = any(v_managed_projects))
   )
     and (v_status is null or c.status = v_status)
     and (v_category is null or c.category = v_category)
     and (v_project_id is null or c.project_id = v_project_id)
     and (v_routing_tier is null or c.routing_tier = v_routing_tier)
     and (not v_appealed_only or c.appeal_count >= 1)
     and (
       v_quality_verdict is null
       or (v_quality_verdict = 'UNRATED' and c.quality_verdict is null)
       or (v_quality_verdict <> 'UNRATED' and c.quality_verdict = v_quality_verdict)
     )
     and (
       v_assignee_mode is null
       or (v_assignee_mode = 'UNASSIGNED' and c.assigned_app_user_id is null)
       or (v_assignee_mode = 'MINE' and c.assigned_app_user_id = p_app_user_id)
       or (v_assignee_mode = 'USER' and c.assigned_app_user_id = v_assignee_uuid)
     )
     and (
       v_search_like is null
       or c.complaint_code ilike v_search_like escape '\'
       or c.title ilike v_search_like escape '\'
       or wa.display_name ilike v_search_like escape '\'
       or coalesce(wp.worker_code, '') ilike v_search_like escape '\'
       or coalesce(prj.display_name, '') ilike v_search_like escape '\'
     );

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'complaint_id', t.complaint_id,
        'complaint_code', t.complaint_code,
        'worker_account_id', t.worker_account_id,
        'worker_id', t.worker_id,
        'worker_display_name', t.worker_display_name,
        'worker_code', t.worker_code,
        'cccd_masked', t.cccd_masked,
        'category', t.category,
        'is_confidential_to_pm', t.is_confidential_to_pm,
        'routing_tier', t.routing_tier,
        'title', t.title,
        'status', t.status,
        'entry_id', t.entry_id,
        'project_id', t.project_id,
        'project_name', t.project_name,
        'photo_count', t.photo_count,
        'message_count', t.message_count,
        'internal_message_count', t.internal_message_count,
        'resolution_summary', t.resolution_summary,
        'assigned_app_user_id', t.assigned_app_user_id,
        'assigned_handler_name', t.assigned_handler_name,
        'resolved_by_name', t.resolved_by_name,
        'closed_by_role_kind', t.closed_by_role_kind,
        'project_manager_names', pg_catalog.to_jsonb(t.project_manager_names),
        'appealed_at', public.project_hub__internal_iso_utc(t.appealed_at),
        'appeal_count', t.appeal_count,
        'can_appeal', (t.status in ('RESOLVED', 'REJECTED') and t.appeal_count = 0),
        'quality_verdict', case when v_can_view_hr_bod_only then t.quality_verdict else null end,
        'quality_verdict_note', case when v_can_view_hr_bod_only then t.quality_verdict_note else null end,
        'target_pm_app_user_id', case when v_can_view_hr_bod_only then t.target_pm_app_user_id else null end,
        'target_pm_display_name', case when v_can_view_hr_bod_only then t.target_pm_display_name else null end,
        'version', t.version,
        'created_at', public.project_hub__internal_iso_utc(t.created_at),
        'updated_at', public.project_hub__internal_iso_utc(t.updated_at),
        'resolved_at', public.project_hub__internal_iso_utc(t.resolved_at)
      )
      order by t.created_at desc, t.complaint_id desc
    ),
    '[]'::jsonb
  )
    into v_items
    from (
      select
        c.complaint_id,
        c.complaint_code,
        c.worker_account_id,
        c.worker_id,
        wa.display_name as worker_display_name,
        wp.worker_code,
        '********' || wa.cccd_last4 as cccd_masked,
        c.category,
        c.is_confidential_to_pm,
        c.routing_tier,
        c.title,
        c.status,
        c.entry_id,
        c.project_id,
        prj.display_name as project_name,
        (
          select count(*)::integer
            from public.worker_complaint_photos ph
           where ph.complaint_id = c.complaint_id
        ) as photo_count,
        (
          select count(*)::integer
            from public.worker_complaint_messages m
           where m.complaint_id = c.complaint_id
             and m.visibility = 'PUBLIC'
        ) as message_count,
        (
          select count(*)::integer
            from public.worker_complaint_messages m
           where m.complaint_id = c.complaint_id
             and m.visibility = 'INTERNAL_ONLY'
        ) as internal_message_count,
        c.resolution_summary,
        c.assigned_app_user_id,
        u_assigned.display_name as assigned_handler_name,
        u_resolved.display_name as resolved_by_name,
        c.closed_by_role_kind,
        coalesce(
          array(
            select distinct u_pm.display_name
              from public.direct_entry_project_manager_assignments a
              join public.direct_entry_app_user_recruiter_links l
                on l.recruiter_id = a.manager_recruiter_id
               and l.verified = true
               and l.is_current = true
               and not l.suspended_by_account_disable
              join public.direct_entry_app_users u_pm
                on u_pm.app_user_id = l.app_user_id
               and u_pm.enabled = true
             where c.project_id is not null
               and a.project_id = c.project_id
               and a.is_current = true
               and a.revoked_at is null
               and public.salary_advance__internal_is_effective_project_manager(u_pm.app_user_id, c.project_id, v_today)
             order by u_pm.display_name asc
          ),
          array[]::text[]
        ) as project_manager_names,
        c.appealed_at,
        coalesce(c.appeal_count, 0)::integer as appeal_count,
        c.quality_verdict,
        c.quality_verdict_note,
        c.target_pm_app_user_id,
        u_target_pm.display_name as target_pm_display_name,
        c.version,
        c.created_at,
        c.updated_at,
        c.resolved_at
      from public.worker_complaints c
      join public.worker_accounts wa
        on wa.worker_account_id = c.worker_account_id
      left join public.worker_profiles wp
        on wp.worker_id = c.worker_id
      left join public.direct_entry_projects prj
        on prj.project_id = c.project_id
      left join public.direct_entry_app_users u_assigned
        on u_assigned.app_user_id = c.assigned_app_user_id
      left join public.direct_entry_app_users u_resolved
        on u_resolved.app_user_id = c.resolved_by_app_user_id
      left join public.direct_entry_app_users u_target_pm
        on u_target_pm.app_user_id = c.target_pm_app_user_id
     where (
       v_can_view_hr_bod_only
       or (c.routing_tier = 'PROJECT_AND_HR' and c.project_id = any(v_managed_projects))
     )
       and (v_status is null or c.status = v_status)
       and (v_category is null or c.category = v_category)
       and (v_project_id is null or c.project_id = v_project_id)
       and (v_routing_tier is null or c.routing_tier = v_routing_tier)
       and (not v_appealed_only or c.appeal_count >= 1)
       and (
         v_quality_verdict is null
         or (v_quality_verdict = 'UNRATED' and c.quality_verdict is null)
         or (v_quality_verdict <> 'UNRATED' and c.quality_verdict = v_quality_verdict)
       )
       and (
         v_assignee_mode is null
         or (v_assignee_mode = 'UNASSIGNED' and c.assigned_app_user_id is null)
         or (v_assignee_mode = 'MINE' and c.assigned_app_user_id = p_app_user_id)
         or (v_assignee_mode = 'USER' and c.assigned_app_user_id = v_assignee_uuid)
       )
       and (
         v_search_like is null
         or c.complaint_code ilike v_search_like escape '\'
         or c.title ilike v_search_like escape '\'
         or wa.display_name ilike v_search_like escape '\'
         or coalesce(wp.worker_code, '') ilike v_search_like escape '\'
         or coalesce(prj.display_name, '') ilike v_search_like escape '\'
       )
     order by c.created_at desc, c.complaint_id desc
     limit v_limit offset v_offset
    ) t;

  if v_can_view_hr_bod_only then
    v_assignable_staff := public.worker_portal__internal_assignable_staff_json();
  end if;

  return pg_catalog.jsonb_build_object(
    'total', v_total,
    'limit', v_limit,
    'offset', v_offset,
    'counts', v_counts,
    'items', v_items,
    'assignable_staff', v_assignable_staff,
    'access', pg_catalog.jsonb_build_object(
      'can_view', (v_access->'can_view'),
      'can_manage', (v_access->'can_manage'),
      'can_view_hr_bod_only', (v_access->'can_view_hr_bod_only'),
      'can_escalate_to_hr_bod', (v_access->'can_escalate_to_hr_bod'),
      'can_view_referrals', (v_access->'can_view_referrals'),
      'managed_project_ids', (v_access->'managed_project_ids')
    )
  );
end;
$function$;

revoke all on function public.worker_portal_bi_list_complaints_v2(
  uuid, uuid, text, text, text, text, text, text, boolean, text, integer, integer
) from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_bi_list_complaints_v2(
  uuid, uuid, text, text, text, text, text, text, boolean, text, integer, integer
) to service_role;

-- Keep v1 delegating to v2 (exact 9-param signature preserved)
create or replace function public.worker_portal_bi_list_complaints_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_status text default null,
  p_category text default null,
  p_project_id text default null,
  p_routing_tier text default null,
  p_search text default null,
  p_limit integer default 20,
  p_offset integer default 0
)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select public.worker_portal_bi_list_complaints_v2(
    p_auth_subject,
    p_app_user_id,
    p_status,
    p_category,
    p_project_id,
    p_routing_tier,
    p_search,
    null,
    false,
    null,
    p_limit,
    p_offset
  );
$function$;

revoke all on function public.worker_portal_bi_list_complaints_v1(
  uuid, uuid, text, text, text, text, text, integer, integer
) from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_bi_list_complaints_v1(
  uuid, uuid, text, text, text, text, text, integer, integer
) to service_role;

-- Update bi_get_complaint_v1 (exact 3-param signature preserved) with PM verdict masking + capabilities
create or replace function public.worker_portal_bi_get_complaint_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_complaint_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_can_view boolean;
  v_can_manage boolean;
  v_can_view_hr_bod_only boolean;
  v_can_escalate boolean;
  v_managed_projects text[];
  v_complaint public.worker_complaints%rowtype;
  v_detail jsonb;
begin
  v_access := public.worker_portal__internal_resolve_bi_actor_access(p_auth_subject, p_app_user_id);
  v_can_view := coalesce((v_access->>'can_view')::boolean, false);
  v_can_manage := coalesce((v_access->>'can_manage')::boolean, false);
  v_can_view_hr_bod_only := coalesce((v_access->>'can_view_hr_bod_only')::boolean, false);
  v_can_escalate := coalesce((v_access->>'can_escalate_to_hr_bod')::boolean, false);
  v_managed_projects := coalesce(
    array(select pg_catalog.jsonb_array_elements_text(v_access->'managed_project_ids')),
    array[]::text[]
  );

  if not v_can_view then
    raise exception 'WORKER_COMPLAINT_FORBIDDEN' using errcode = '42501';
  end if;

  select c.*
    into v_complaint
    from public.worker_complaints c
   where c.complaint_id = p_complaint_id;

  if not found then
    raise exception 'WORKER_COMPLAINT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if not v_can_view_hr_bod_only
     and (
       v_complaint.routing_tier <> 'PROJECT_AND_HR'
       or v_complaint.project_id is null
       or not (v_complaint.project_id = any(v_managed_projects))
     ) then
    raise exception 'WORKER_COMPLAINT_FORBIDDEN' using errcode = '42501';
  end if;

  v_detail := public.worker_portal__internal_complaint_detail_json(v_complaint, 'STAFF')
    || pg_catalog.jsonb_build_object(
      'can_escalate_to_hr_bod', (v_can_escalate and v_complaint.routing_tier <> 'HR_BOD_ONLY'),
      'can_update_status', v_can_manage,
      'can_claim', v_can_manage,
      'can_reassign', v_can_view_hr_bod_only,
      'can_set_quality_verdict', v_can_view_hr_bod_only
    );

  if not v_can_view_hr_bod_only then
    v_detail := v_detail || pg_catalog.jsonb_build_object(
      'quality_verdict', null,
      'quality_verdict_note', null,
      'quality_verdict_by_app_user_id', null,
      'quality_verdict_by_name', null,
      'quality_verdict_at', null,
      'target_pm_app_user_id', null,
      'target_pm_display_name', null
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'complaint', v_detail,
    'access', pg_catalog.jsonb_build_object(
      'can_view', (v_access->'can_view'),
      'can_manage', (v_access->'can_manage'),
      'can_view_hr_bod_only', (v_access->'can_view_hr_bod_only'),
      'can_escalate_to_hr_bod', (v_access->'can_escalate_to_hr_bod'),
      'can_view_referrals', (v_access->'can_view_referrals'),
      'managed_project_ids', (v_access->'managed_project_ids')
    )
  );
end;
$function$;

revoke all on function public.worker_portal_bi_get_complaint_v1(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_bi_get_complaint_v1(uuid, uuid, uuid)
  to service_role;

-- NEW RPC #3: BI Manage Complaint V2 (13-param exact signature)
create or replace function public.worker_portal_bi_manage_complaint_v2(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_complaint_id uuid,
  p_expected_version integer,
  p_status text default null,
  p_resolution_summary text default null,
  p_escalate_to_hr_bod boolean default false,
  p_claim_self boolean default false,
  p_assigned_app_user_id uuid default null,
  p_quality_verdict text default null,
  p_quality_verdict_note text default null,
  p_target_pm_app_user_id uuid default null,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_clear_uuid constant uuid := '00000000-0000-0000-0000-000000000000'::uuid;
  v_access jsonb;
  v_can_manage boolean;
  v_can_view_hr_bod_only boolean;
  v_can_escalate boolean;
  v_managed_projects text[];
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_complaint public.worker_complaints%rowtype;
  v_updated public.worker_complaints%rowtype;
  v_status text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_status, ''))), '');
  v_has_summary boolean := (p_resolution_summary is not null);
  v_summary text := null;
  v_escalate boolean := coalesce(p_escalate_to_hr_bod, false);
  v_claim_self boolean := coalesce(p_claim_self, false);
  v_has_assign boolean := (p_assigned_app_user_id is not null);
  v_clear_assign boolean := (p_assigned_app_user_id = v_clear_uuid);
  v_has_verdict boolean := (p_quality_verdict is not null);
  v_verdict text := null;
  v_has_verdict_note boolean := (p_quality_verdict_note is not null);
  v_verdict_note text := null;
  v_has_target_pm boolean := (p_target_pm_app_user_id is not null);
  v_clear_target_pm boolean := (p_target_pm_app_user_id = v_clear_uuid);
  v_idem text := nullif(pg_catalog.btrim(coalesce(p_idempotency_key, '')), '');
  v_fingerprint text;
  v_next_status text;
  v_next_summary text;
  v_next_routing text;
  v_next_conf boolean;
  v_next_assigned uuid;
  v_next_verdict text;
  v_next_verdict_note text;
  v_next_verdict_by uuid;
  v_next_verdict_at timestamptz;
  v_next_target_pm uuid;
  v_detail jsonb;
begin
  v_access := public.worker_portal__internal_resolve_bi_actor_access(p_auth_subject, p_app_user_id);
  v_can_manage := coalesce((v_access->>'can_manage')::boolean, false);
  v_can_view_hr_bod_only := coalesce((v_access->>'can_view_hr_bod_only')::boolean, false);
  v_can_escalate := coalesce((v_access->>'can_escalate_to_hr_bod')::boolean, false);
  v_managed_projects := coalesce(
    array(select pg_catalog.jsonb_array_elements_text(v_access->'managed_project_ids')),
    array[]::text[]
  );

  if not v_can_manage then
    raise exception 'WORKER_COMPLAINT_FORBIDDEN' using errcode = '42501';
  end if;

  if v_idem is not null and (
    pg_catalog.char_length(v_idem) not between 16 and 128
    or v_idem !~ '^[A-Za-z0-9._:-]+$'
  ) then
    raise exception 'WORKER_COMPLAINT_IDEMPOTENCY_INVALID' using errcode = '22023';
  end if;

  if v_status is not null and v_status not in ('OPEN', 'IN_PROGRESS', 'RESOLVED', 'REJECTED') then
    raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
  end if;

  if v_has_summary then
    v_summary := nullif(pg_catalog.btrim(pg_catalog.regexp_replace(p_resolution_summary, E'\r\n?', E'\n', 'g')), '');
    if v_summary is not null and (
      pg_catalog.char_length(v_summary) > 2000
      or v_summary ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
    ) then
      raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
    end if;
  end if;

  -- HR/BoD/Admin ONLY mutations: escalate, reassign, quality_verdict, quality_verdict_note, target_pm
  if (v_escalate and not v_can_escalate)
     or (v_has_assign and not v_can_view_hr_bod_only)
     or (v_has_verdict and not v_can_view_hr_bod_only)
     or (v_has_verdict_note and not v_can_view_hr_bod_only)
     or (v_has_target_pm and not v_can_view_hr_bod_only) then
    raise exception 'WORKER_COMPLAINT_FORBIDDEN' using errcode = '42501';
  end if;

  if v_has_verdict then
    v_verdict := nullif(pg_catalog.upper(pg_catalog.btrim(p_quality_verdict)), '');
    if v_verdict is not null and v_verdict not in ('VALID', 'PARTIALLY_VALID', 'UNFOUNDED', 'SPAM_DUPLICATE') then
      raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
    end if;
  end if;

  if v_has_verdict_note then
    v_verdict_note := nullif(pg_catalog.btrim(pg_catalog.regexp_replace(p_quality_verdict_note, E'\r\n?', E'\n', 'g')), '');
    if v_verdict_note is not null and (
      pg_catalog.char_length(v_verdict_note) > 2000
      or v_verdict_note ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
    ) then
      raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
    end if;
  end if;

  if v_status is null
     and not v_has_summary
     and not v_escalate
     and not v_claim_self
     and not v_has_assign
     and not v_has_verdict
     and not v_has_verdict_note
     and not v_has_target_pm then
    raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
  end if;

  select c.*
    into v_complaint
    from public.worker_complaints c
   where c.complaint_id = p_complaint_id
   for update;

  if not found then
    raise exception 'WORKER_COMPLAINT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if not v_can_view_hr_bod_only
     and (
       v_complaint.routing_tier <> 'PROJECT_AND_HR'
       or v_complaint.project_id is null
       or not (v_complaint.project_id = any(v_managed_projects))
     ) then
    raise exception 'WORKER_COMPLAINT_FORBIDDEN' using errcode = '42501';
  end if;

  v_fingerprint := pg_catalog.encode(
    pg_catalog.sha256(
      pg_catalog.convert_to(
        coalesce(p_expected_version::text, '') || '|'
          || coalesce(v_status, '') || '|'
          || v_has_summary::text || ':' || coalesce(v_summary, '') || '|'
          || v_escalate::text || '|'
          || v_claim_self::text || '|'
          || coalesce(p_assigned_app_user_id::text, '') || '|'
          || v_has_verdict::text || ':' || coalesce(v_verdict, '') || '|'
          || v_has_verdict_note::text || ':' || coalesce(v_verdict_note, '') || '|'
          || coalesce(p_target_pm_app_user_id::text, ''),
        'UTF8'
      )
    ),
    'hex'
  );

  if v_idem is not null and v_complaint.last_update_idempotency_key = v_idem then
    if v_complaint.last_update_fingerprint <> v_fingerprint then
      raise exception 'WORKER_COMPLAINT_IDEMPOTENCY_CONFLICT' using errcode = 'PT409';
    end if;
    v_detail := public.worker_portal__internal_complaint_detail_json(v_complaint, 'STAFF')
      || pg_catalog.jsonb_build_object(
        'can_escalate_to_hr_bod', (v_can_escalate and v_complaint.routing_tier <> 'HR_BOD_ONLY'),
        'can_update_status', v_can_manage,
        'can_claim', v_can_manage,
        'can_reassign', v_can_view_hr_bod_only,
        'can_set_quality_verdict', v_can_view_hr_bod_only
      );
    if not v_can_view_hr_bod_only then
      v_detail := v_detail || pg_catalog.jsonb_build_object(
        'quality_verdict', null,
        'quality_verdict_note', null,
        'quality_verdict_by_app_user_id', null,
        'quality_verdict_by_name', null,
        'quality_verdict_at', null,
        'target_pm_app_user_id', null,
        'target_pm_display_name', null
      );
    end if;
    return pg_catalog.jsonb_build_object('complaint', v_detail);
  end if;

  if p_expected_version is null or p_expected_version <> v_complaint.version then
    raise exception 'WORKER_COMPLAINT_VERSION_CONFLICT' using errcode = 'PT409';
  end if;

  v_next_status := coalesce(v_status, v_complaint.status);
  v_next_summary := case when v_has_summary then v_summary else v_complaint.resolution_summary end;
  v_next_routing := case when v_escalate then 'HR_BOD_ONLY' else v_complaint.routing_tier end;
  v_next_conf := case when v_escalate then true else v_complaint.is_confidential_to_pm end;

  -- Resolve next assignee
  if v_claim_self then
    v_next_assigned := p_app_user_id;
  elsif v_has_assign then
    if v_clear_assign then
      v_next_assigned := null;
    else
      if not exists (
        select 1
          from public.direct_entry_app_users u
         where u.app_user_id = p_assigned_app_user_id
           and u.enabled = true
           and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
      ) then
        raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
      end if;
      if v_next_routing = 'HR_BOD_ONLY'
         and not public.worker_portal__internal_user_is_hr_bod(p_assigned_app_user_id) then
        raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
      end if;
      v_next_assigned := p_assigned_app_user_id;
    end if;
  else
    v_next_assigned := coalesce(v_complaint.assigned_app_user_id, case when v_status is not null or v_has_summary then p_app_user_id else null end);
  end if;

  -- Escalation to HR_BOD_ONLY must clear any non-HR/BoD assignee
  if v_next_routing = 'HR_BOD_ONLY'
     and v_next_assigned is not null
     and not public.worker_portal__internal_user_is_hr_bod(v_next_assigned) then
    v_next_assigned := null;
  end if;

  -- Resolve quality verdict
  if v_has_verdict then
    v_next_verdict := v_verdict;
    if v_verdict is null then
      v_next_verdict_note := null;
      v_next_verdict_by := null;
      v_next_verdict_at := null;
    else
      v_next_verdict_note := case when v_has_verdict_note then v_verdict_note else v_complaint.quality_verdict_note end;
      v_next_verdict_by := p_app_user_id;
      v_next_verdict_at := v_now;
    end if;
  else
    v_next_verdict := v_complaint.quality_verdict;
    v_next_verdict_note := case when v_has_verdict_note then v_verdict_note else v_complaint.quality_verdict_note end;
    v_next_verdict_by := v_complaint.quality_verdict_by_app_user_id;
    v_next_verdict_at := v_complaint.quality_verdict_at;
  end if;

  -- Resolve target_pm_app_user_id
  if v_has_target_pm then
    if v_clear_target_pm then
      v_next_target_pm := null;
    else
      if not exists (
        select 1
          from public.direct_entry_app_users u
         where u.app_user_id = p_target_pm_app_user_id
           and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
      ) then
        raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
      end if;
      v_next_target_pm := p_target_pm_app_user_id;
    end if;
  else
    v_next_target_pm := v_complaint.target_pm_app_user_id;
  end if;

  update public.worker_complaints c
     set status = v_next_status,
         resolution_summary = v_next_summary,
         routing_tier = v_next_routing,
         is_confidential_to_pm = v_next_conf,
         assigned_app_user_id = v_next_assigned,
         resolved_at = case
           when v_next_status in ('RESOLVED', 'REJECTED') then coalesce(c.resolved_at, v_now)
           else null
         end,
         resolved_by_app_user_id = case
           when v_next_status in ('RESOLVED', 'REJECTED') then coalesce(c.resolved_by_app_user_id, p_app_user_id)
           else null
         end,
         closed_by_role_kind = case
           when v_next_status in ('RESOLVED', 'REJECTED') then coalesce(c.closed_by_role_kind, case when v_can_view_hr_bod_only then 'HR_BOD' else 'PM' end)
           else null
         end,
         escalated_at = case
           when v_escalate then coalesce(c.escalated_at, v_now)
           else c.escalated_at
         end,
         escalated_by_app_user_id = case
           when v_escalate then coalesce(c.escalated_by_app_user_id, p_app_user_id)
           else c.escalated_by_app_user_id
         end,
         quality_verdict = v_next_verdict,
         quality_verdict_note = v_next_verdict_note,
         quality_verdict_by_app_user_id = v_next_verdict_by,
         quality_verdict_at = v_next_verdict_at,
         target_pm_app_user_id = v_next_target_pm,
         version = c.version + 1,
         last_update_idempotency_key = coalesce(v_idem, c.last_update_idempotency_key),
         last_update_fingerprint = case when v_idem is not null then v_fingerprint else c.last_update_fingerprint end,
         updated_at = v_now
   where c.complaint_id = v_complaint.complaint_id
   returning * into v_updated;

  v_detail := public.worker_portal__internal_complaint_detail_json(v_updated, 'STAFF')
    || pg_catalog.jsonb_build_object(
      'can_escalate_to_hr_bod', (v_can_escalate and v_updated.routing_tier <> 'HR_BOD_ONLY'),
      'can_update_status', v_can_manage,
      'can_claim', v_can_manage,
      'can_reassign', v_can_view_hr_bod_only,
      'can_set_quality_verdict', v_can_view_hr_bod_only
    );

  if not v_can_view_hr_bod_only then
    v_detail := v_detail || pg_catalog.jsonb_build_object(
      'quality_verdict', null,
      'quality_verdict_note', null,
      'quality_verdict_by_app_user_id', null,
      'quality_verdict_by_name', null,
      'quality_verdict_at', null,
      'target_pm_app_user_id', null,
      'target_pm_display_name', null
    );
  end if;

  return pg_catalog.jsonb_build_object('complaint', v_detail);
end;
$function$;

revoke all on function public.worker_portal_bi_manage_complaint_v2(
  uuid, uuid, uuid, integer, text, text, boolean, boolean, uuid, text, text, uuid, text
) from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_bi_manage_complaint_v2(
  uuid, uuid, uuid, integer, text, text, boolean, boolean, uuid, text, text, uuid, text
) to service_role;

-- Keep bi_update_complaint_v1 delegating cleanly to manage_complaint_v2 (exact 8-param signature preserved)
create or replace function public.worker_portal_bi_update_complaint_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_complaint_id uuid,
  p_expected_version integer,
  p_status text default null,
  p_resolution_summary text default null,
  p_escalate_to_hr_bod boolean default false,
  p_idempotency_key text default null
)
returns jsonb
language sql
volatile
security definer
set search_path = pg_catalog, public
as $function$
  select public.worker_portal_bi_manage_complaint_v2(
    p_auth_subject,
    p_app_user_id,
    p_complaint_id,
    p_expected_version,
    p_status,
    p_resolution_summary,
    p_escalate_to_hr_bod,
    false,
    null,
    null,
    null,
    null,
    p_idempotency_key
  );
$function$;

revoke all on function public.worker_portal_bi_update_complaint_v1(
  uuid, uuid, uuid, integer, text, text, boolean, text
) from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_bi_update_complaint_v1(
  uuid, uuid, uuid, integer, text, text, boolean, text
) to service_role;

-- Update bi_add_complaint_message_v1 (exact 6-param signature preserved):
-- real staff name + role + phone, and auto-assign assigned_app_user_id on first PUBLIC staff reply
create or replace function public.worker_portal_bi_add_complaint_message_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_complaint_id uuid,
  p_body text,
  p_visibility text default 'PUBLIC',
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
  v_can_view_hr_bod_only boolean;
  v_managed_projects text[];
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_complaint public.worker_complaints%rowtype;
  v_body text;
  v_vis text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_visibility, 'PUBLIC')));
  v_idem text;
  v_contact jsonb;
  v_label text;
  v_role_label text;
  v_phone text;
  v_fingerprint text;
  v_existing public.worker_complaint_messages%rowtype;
  v_inserted public.worker_complaint_messages%rowtype;
begin
  v_access := public.worker_portal__internal_resolve_bi_actor_access(p_auth_subject, p_app_user_id);
  v_can_manage := coalesce((v_access->>'can_manage')::boolean, false);
  v_can_view_hr_bod_only := coalesce((v_access->>'can_view_hr_bod_only')::boolean, false);
  v_managed_projects := coalesce(
    array(select pg_catalog.jsonb_array_elements_text(v_access->'managed_project_ids')),
    array[]::text[]
  );

  if not v_can_manage then
    raise exception 'WORKER_COMPLAINT_FORBIDDEN' using errcode = '42501';
  end if;

  if v_vis not in ('PUBLIC', 'INTERNAL_ONLY') then
    raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
  end if;

  if p_body is null then
    raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
  end if;
  v_body := pg_catalog.btrim(pg_catalog.regexp_replace(p_body, E'\r\n?', E'\n', 'g'));
  if pg_catalog.char_length(v_body) not between 1 and 4000
     or v_body ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]' then
    raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
  end if;

  if p_idempotency_key is null or pg_catalog.btrim(p_idempotency_key) = '' then
    v_idem := 'staff-msg:' || gen_random_uuid()::text;
  else
    v_idem := pg_catalog.btrim(p_idempotency_key);
    if pg_catalog.char_length(v_idem) not between 16 and 128
       or v_idem !~ '^[A-Za-z0-9._:-]+$' then
      raise exception 'WORKER_COMPLAINT_IDEMPOTENCY_INVALID' using errcode = '22023';
    end if;
  end if;

  select c.*
    into v_complaint
    from public.worker_complaints c
   where c.complaint_id = p_complaint_id
   for update;

  if not found then
    raise exception 'WORKER_COMPLAINT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if not v_can_view_hr_bod_only
     and (
       v_complaint.routing_tier <> 'PROJECT_AND_HR'
       or v_complaint.project_id is null
       or not (v_complaint.project_id = any(v_managed_projects))
     ) then
    raise exception 'WORKER_COMPLAINT_FORBIDDEN' using errcode = '42501';
  end if;

  v_contact := public.worker_portal__internal_staff_contact_json(
    p_app_user_id,
    v_complaint.project_id,
    v_complaint.routing_tier,
    'STAFF'
  );
  v_role_label := coalesce(
    v_contact->>'role_label',
    case when v_can_view_hr_bod_only then 'Nhân sự / Ban Điều hành' else 'Quản lý dự án' end
  );
  v_label := pg_catalog.left(
    case
      when v_contact is not null then (v_contact->>'display_name') || ' · ' || v_role_label
      else v_role_label
    end,
    120
  );
  v_phone := case when v_contact is not null then (v_contact->>'phone') else null end;

  v_fingerprint := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to('STAFF|' || p_app_user_id::text || '|' || v_vis || '|' || v_body, 'UTF8')),
    'hex'
  );

  select m.*
    into v_existing
    from public.worker_complaint_messages m
   where m.complaint_id = v_complaint.complaint_id
     and m.sender_kind = 'STAFF'
     and m.idempotency_key = v_idem;

  if found then
    if v_existing.request_fingerprint <> v_fingerprint then
      raise exception 'WORKER_COMPLAINT_IDEMPOTENCY_CONFLICT' using errcode = 'PT409';
    end if;
    return pg_catalog.jsonb_build_object(
      'idempotent_replay', true,
      'message', pg_catalog.jsonb_build_object(
        'message_id', v_existing.message_id,
        'sender_kind', v_existing.sender_kind,
        'sender_app_user_id', v_existing.sender_app_user_id,
        'sender_display_label', v_label,
        'sender_role_label', v_role_label,
        'sender_phone', v_phone,
        'visibility', v_existing.visibility,
        'body', v_existing.body,
        'created_at', public.project_hub__internal_iso_utc(v_existing.created_at)
      )
    );
  end if;

  insert into public.worker_complaint_messages (
    complaint_id,
    sender_kind,
    sender_app_user_id,
    sender_display_label,
    visibility,
    body,
    idempotency_key,
    request_fingerprint,
    created_at
  ) values (
    v_complaint.complaint_id,
    'STAFF',
    p_app_user_id,
    v_label,
    v_vis,
    v_body,
    v_idem,
    v_fingerprint,
    v_now
  )
  returning * into v_inserted;

  update public.worker_complaints
     set assigned_app_user_id = case
           when v_vis = 'PUBLIC' and assigned_app_user_id is null then p_app_user_id
           else assigned_app_user_id
         end,
         updated_at = v_now
   where complaint_id = v_complaint.complaint_id;

  return pg_catalog.jsonb_build_object(
    'idempotent_replay', false,
    'message', pg_catalog.jsonb_build_object(
      'message_id', v_inserted.message_id,
      'sender_kind', v_inserted.sender_kind,
      'sender_app_user_id', v_inserted.sender_app_user_id,
      'sender_display_label', v_label,
      'sender_role_label', v_role_label,
      'sender_phone', v_phone,
      'visibility', v_inserted.visibility,
      'body', v_inserted.body,
      'created_at', public.project_hub__internal_iso_utc(v_inserted.created_at)
    )
  );
end;
$function$;

revoke all on function public.worker_portal_bi_add_complaint_message_v1(uuid, uuid, uuid, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_bi_add_complaint_message_v1(uuid, uuid, uuid, text, text, text)
  to service_role;

-- =============================================================================
-- SECTION 5: Multi-Dimensional Analytics RPC (HR/BoD/Admin ONLY)
-- =============================================================================

-- NEW RPC #4: Multi-dimensional complaints analytics
create or replace function public.worker_portal_bi_complaints_analytics_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_from_date date default null,
  p_to_date date default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_can_view_hr_bod_only boolean;
  v_today date := public.direct_entry_authorization_date();
  v_summary jsonb;
  v_project_matrix jsonb := '[]'::jsonb;
  v_pm_scorecard jsonb := '[]'::jsonb;
  v_worker_quality jsonb := '[]'::jsonb;
  v_assignable_staff jsonb := '[]'::jsonb;
begin
  v_access := public.worker_portal__internal_resolve_bi_actor_access(p_auth_subject, p_app_user_id);
  v_can_view_hr_bod_only := coalesce((v_access->>'can_view_hr_bod_only')::boolean, false);

  if not v_can_view_hr_bod_only then
    raise exception 'WORKER_COMPLAINT_FORBIDDEN' using errcode = '42501';
  end if;

  if p_from_date is not null and p_to_date is not null and p_from_date > p_to_date then
    raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
  end if;

  with scoped as (
    select c.*
      from public.worker_complaints c
     where (p_from_date is null or (c.created_at at time zone 'Asia/Ho_Chi_Minh')::date >= p_from_date)
       and (p_to_date is null or (c.created_at at time zone 'Asia/Ho_Chi_Minh')::date <= p_to_date)
  ),
  agg as (
    select
      count(*)::integer as total,
      count(*) filter (where status = 'OPEN')::integer as open,
      count(*) filter (where status = 'IN_PROGRESS')::integer as in_progress,
      count(*) filter (where status = 'RESOLVED')::integer as resolved,
      count(*) filter (where status = 'REJECTED')::integer as rejected,
      count(*) filter (where routing_tier = 'HR_BOD_ONLY')::integer as hr_bod_only,
      count(*) filter (where appeal_count >= 1)::integer as appealed,
      count(*) filter (where assigned_app_user_id is null and status in ('OPEN', 'IN_PROGRESS'))::integer as unassigned,
      count(*) filter (where quality_verdict = 'VALID')::integer as verdict_valid,
      count(*) filter (where quality_verdict = 'PARTIALLY_VALID')::integer as verdict_partially_valid,
      count(*) filter (where quality_verdict = 'UNFOUNDED')::integer as verdict_unfounded,
      count(*) filter (where quality_verdict = 'SPAM_DUPLICATE')::integer as verdict_spam_duplicate,
      count(*) filter (where quality_verdict is null)::integer as verdict_unrated,
      count(*) filter (where quality_verdict is not null)::integer as rated_count,
      round(
        avg(extract(epoch from (resolved_at - created_at)) / 3600.0)
          filter (where resolved_at is not null and resolved_at >= created_at),
        1
      )::numeric as avg_resolution_hours
    from scoped
  )
  select pg_catalog.jsonb_build_object(
    'total', a.total,
    'open', a.open,
    'in_progress', a.in_progress,
    'resolved', a.resolved,
    'rejected', a.rejected,
    'hr_bod_only', a.hr_bod_only,
    'appealed', a.appealed,
    'unassigned', a.unassigned,
    'verdict_valid', a.verdict_valid,
    'verdict_partially_valid', a.verdict_partially_valid,
    'verdict_unfounded', a.verdict_unfounded,
    'verdict_spam_duplicate', a.verdict_spam_duplicate,
    'verdict_unrated', a.verdict_unrated,
    'valid_rate_pct', case
      when a.rated_count > 0 then round(100.0 * a.verdict_valid / a.rated_count, 1)
      else null
    end,
    'unfounded_or_spam_rate_pct', case
      when a.rated_count > 0 then round(100.0 * (a.verdict_unfounded + a.verdict_spam_duplicate) / a.rated_count, 1)
      else null
    end,
    'avg_resolution_hours', a.avg_resolution_hours
  )
    into v_summary
    from agg a;

  -- Project x Issue matrix
  with scoped as (
    select c.*
      from public.worker_complaints c
     where (p_from_date is null or (c.created_at at time zone 'Asia/Ho_Chi_Minh')::date >= p_from_date)
       and (p_to_date is null or (c.created_at at time zone 'Asia/Ho_Chi_Minh')::date <= p_to_date)
  ),
  grouped as (
    select
      c.project_id,
      coalesce(prj.display_name, c.project_id, 'Chưa gắn dự án') as project_name,
      count(*)::integer as total,
      count(*) filter (where c.status = 'OPEN')::integer as open,
      count(*) filter (where c.status = 'IN_PROGRESS')::integer as in_progress,
      count(*) filter (where c.status = 'RESOLVED')::integer as resolved,
      count(*) filter (where c.status = 'REJECTED')::integer as rejected,
      count(*) filter (where c.category = 'ATTENDANCE')::integer as attendance,
      count(*) filter (where c.category = 'PAYROLL_ADVANCE')::integer as payroll_advance,
      count(*) filter (where c.category = 'WORKPLACE_ENVIRONMENT')::integer as workplace_environment,
      count(*) filter (where c.category = 'PROJECT_MANAGER')::integer as project_manager,
      count(*) filter (where c.category = 'OTHER')::integer as other,
      count(*) filter (where c.appeal_count >= 1)::integer as appealed,
      count(*) filter (where c.quality_verdict = 'VALID')::integer as verdict_valid,
      count(*) filter (where c.quality_verdict = 'PARTIALLY_VALID')::integer as verdict_partially_valid,
      count(*) filter (where c.quality_verdict = 'UNFOUNDED')::integer as verdict_unfounded,
      count(*) filter (where c.quality_verdict = 'SPAM_DUPLICATE')::integer as verdict_spam_duplicate,
      count(*) filter (where c.quality_verdict is null)::integer as verdict_unrated,
      count(*) filter (where c.quality_verdict is not null)::integer as rated_count
    from scoped c
    left join public.direct_entry_projects prj
      on prj.project_id = c.project_id
    group by c.project_id, coalesce(prj.display_name, c.project_id, 'Chưa gắn dự án')
  )
  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'project_id', g.project_id,
        'project_name', g.project_name,
        'total', g.total,
        'open', g.open,
        'in_progress', g.in_progress,
        'resolved', g.resolved,
        'rejected', g.rejected,
        'attendance', g.attendance,
        'payroll_advance', g.payroll_advance,
        'workplace_environment', g.workplace_environment,
        'project_manager', g.project_manager,
        'other', g.other,
        'appealed', g.appealed,
        'verdict_valid', g.verdict_valid,
        'verdict_partially_valid', g.verdict_partially_valid,
        'verdict_unfounded', g.verdict_unfounded,
        'verdict_spam_duplicate', g.verdict_spam_duplicate,
        'verdict_unrated', g.verdict_unrated,
        'valid_rate_pct', case
          when g.rated_count > 0 then round(100.0 * g.verdict_valid / g.rated_count, 1)
          else null
        end
      )
      order by g.total desc, g.project_name asc
    ),
    '[]'::jsonb
  )
    into v_project_matrix
    from grouped g;

  -- PM Scorecard
  with scoped as (
    select c.*
      from public.worker_complaints c
     where (p_from_date is null or (c.created_at at time zone 'Asia/Ho_Chi_Minh')::date >= p_from_date)
       and (p_to_date is null or (c.created_at at time zone 'Asia/Ho_Chi_Minh')::date <= p_to_date)
  ),
  active_pm_links as (
    select distinct
      u.app_user_id,
      a.project_id,
      coalesce(prj.display_name, a.project_id) as project_name
    from public.direct_entry_project_manager_assignments a
    join public.direct_entry_app_user_recruiter_links l
      on l.recruiter_id = a.manager_recruiter_id
     and l.verified = true
     and l.is_current = true
     and not l.suspended_by_account_disable
    join public.direct_entry_app_users u
      on u.app_user_id = l.app_user_id
     and u.enabled = true
     and u.auth_subject is not null
     and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
    left join public.direct_entry_projects prj
      on prj.project_id = a.project_id
   where a.is_current = true
     and a.revoked_at is null
     and public.salary_advance__internal_is_effective_project_manager(u.app_user_id, a.project_id, v_today)
  ),
  pm_universe as (
    select app_user_id from active_pm_links
    union
    select distinct c.target_pm_app_user_id as app_user_id
      from scoped c
     where c.target_pm_app_user_id is not null
  ),
  pm_meta as (
    select
      u.app_user_id as pm_app_user_id,
      u.display_name as pm_display_name,
      public.recruitment_post__internal_actor_phone(u.app_user_id) as pm_phone,
      coalesce(
        array(
          select apl.project_id
            from active_pm_links apl
           where apl.app_user_id = u.app_user_id
           order by apl.project_id asc
        ),
        array[]::text[]
      ) as managed_project_ids,
      coalesce(
        array(
          select apl.project_name
            from active_pm_links apl
           where apl.app_user_id = u.app_user_id
           order by apl.project_id asc
        ),
        array[]::text[]
      ) as managed_project_names
    from pm_universe pu
    join public.direct_entry_app_users u
      on u.app_user_id = pu.app_user_id
  ),
  pm_stats as (
    select
      pm.pm_app_user_id,
      pm.pm_display_name,
      pm.pm_phone,
      pm.managed_project_ids,
      pm.managed_project_names,
      (
        select count(*)::integer
          from scoped c
         where c.category = 'PROJECT_MANAGER'
           and (
             c.target_pm_app_user_id = pm.pm_app_user_id
             or (c.target_pm_app_user_id is null and c.project_id = any(pm.managed_project_ids))
           )
      ) as direct_pm_complaints,
      (
        select count(*)::integer
          from scoped c
         where c.target_pm_app_user_id = pm.pm_app_user_id
            or c.project_id = any(pm.managed_project_ids)
      ) as total_project_complaints,
      (
        select count(*)::integer
          from scoped c
         where c.appeal_count >= 1
           and (
             c.target_pm_app_user_id = pm.pm_app_user_id
             or c.project_id = any(pm.managed_project_ids)
           )
      ) as appealed_complaints,
      (
        select count(*)::integer
          from scoped c
         where c.quality_verdict = 'VALID'
           and (
             c.target_pm_app_user_id = pm.pm_app_user_id
             or c.project_id = any(pm.managed_project_ids)
           )
      ) as verdict_valid,
      (
        select count(*)::integer
          from scoped c
         where c.quality_verdict = 'PARTIALLY_VALID'
           and (
             c.target_pm_app_user_id = pm.pm_app_user_id
             or c.project_id = any(pm.managed_project_ids)
           )
      ) as verdict_partially_valid,
      (
        select count(*)::integer
          from scoped c
         where c.quality_verdict = 'UNFOUNDED'
           and (
             c.target_pm_app_user_id = pm.pm_app_user_id
             or c.project_id = any(pm.managed_project_ids)
           )
      ) as verdict_unfounded,
      (
        select count(*)::integer
          from scoped c
         where c.quality_verdict = 'SPAM_DUPLICATE'
           and (
             c.target_pm_app_user_id = pm.pm_app_user_id
             or c.project_id = any(pm.managed_project_ids)
           )
      ) as verdict_spam_duplicate,
      (
        select count(*)::integer
          from scoped c
         where c.assigned_app_user_id = pm.pm_app_user_id
            or c.resolved_by_app_user_id = pm.pm_app_user_id
      ) as handled_count,
      (
        select round(
          avg(extract(epoch from (c.resolved_at - c.created_at)) / 3600.0),
          1
        )::numeric
          from scoped c
         where c.resolved_at is not null
           and c.resolved_at >= c.created_at
           and (
             c.resolved_by_app_user_id = pm.pm_app_user_id
             or (c.assigned_app_user_id = pm.pm_app_user_id and c.closed_by_role_kind = 'PM')
           )
      ) as avg_resolution_hours
    from pm_meta pm
  )
  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'pm_app_user_id', s.pm_app_user_id,
        'pm_display_name', s.pm_display_name,
        'pm_phone', s.pm_phone,
        'managed_project_ids', pg_catalog.to_jsonb(s.managed_project_ids),
        'managed_project_names', pg_catalog.to_jsonb(s.managed_project_names),
        'direct_pm_complaints', s.direct_pm_complaints,
        'total_project_complaints', s.total_project_complaints,
        'appealed_complaints', s.appealed_complaints,
        'verdict_valid', s.verdict_valid,
        'verdict_partially_valid', s.verdict_partially_valid,
        'verdict_unfounded', s.verdict_unfounded,
        'verdict_spam_duplicate', s.verdict_spam_duplicate,
        'handled_count', s.handled_count,
        'avg_resolution_hours', s.avg_resolution_hours
      )
      order by s.direct_pm_complaints desc, s.appealed_complaints desc, s.total_project_complaints desc, s.pm_display_name asc
    ),
    '[]'::jsonb
  )
    into v_pm_scorecard
    from pm_stats s;

  -- Worker submission frequency & quality
  with scoped as (
    select c.*
      from public.worker_complaints c
     where (p_from_date is null or (c.created_at at time zone 'Asia/Ho_Chi_Minh')::date >= p_from_date)
       and (p_to_date is null or (c.created_at at time zone 'Asia/Ho_Chi_Minh')::date <= p_to_date)
  ),
  wg as (
    select
      c.worker_account_id,
      max(c.worker_id::text)::uuid as worker_id,
      wa.display_name as worker_display_name,
      wp.worker_code,
      case when wa.cccd_last4 is not null then '********' || wa.cccd_last4 else null end as cccd_masked,
      count(*)::integer as total,
      count(*) filter (where c.appeal_count >= 1)::integer as appealed,
      count(*) filter (where c.quality_verdict = 'VALID')::integer as verdict_valid,
      count(*) filter (where c.quality_verdict = 'PARTIALLY_VALID')::integer as verdict_partially_valid,
      count(*) filter (where c.quality_verdict = 'UNFOUNDED')::integer as verdict_unfounded,
      count(*) filter (where c.quality_verdict = 'SPAM_DUPLICATE')::integer as verdict_spam_duplicate,
      count(*) filter (where c.quality_verdict is null)::integer as verdict_unrated,
      count(*) filter (where c.quality_verdict is not null)::integer as rated_count,
      max(c.created_at) as last_complaint_at
    from scoped c
    join public.worker_accounts wa
      on wa.worker_account_id = c.worker_account_id
    left join public.worker_profiles wp
      on wp.worker_id = c.worker_id
    group by c.worker_account_id, wa.display_name, wp.worker_code, wa.cccd_last4
  )
  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'worker_account_id', w.worker_account_id,
        'worker_id', w.worker_id,
        'worker_display_name', w.worker_display_name,
        'worker_code', w.worker_code,
        'cccd_masked', w.cccd_masked,
        'total', w.total,
        'appealed', w.appealed,
        'verdict_valid', w.verdict_valid,
        'verdict_partially_valid', w.verdict_partially_valid,
        'verdict_unfounded', w.verdict_unfounded,
        'verdict_spam_duplicate', w.verdict_spam_duplicate,
        'verdict_unrated', w.verdict_unrated,
        'valid_rate_pct', case
          when w.rated_count > 0 then round(100.0 * w.verdict_valid / w.rated_count, 1)
          else null
        end,
        'unfounded_or_spam_rate_pct', case
          when w.rated_count > 0 then round(100.0 * (w.verdict_unfounded + w.verdict_spam_duplicate) / w.rated_count, 1)
          else null
        end,
        'last_complaint_at', public.project_hub__internal_iso_utc(w.last_complaint_at)
      )
      order by w.total desc, (w.verdict_unfounded + w.verdict_spam_duplicate) desc, w.last_complaint_at desc
    ),
    '[]'::jsonb
  )
    into v_worker_quality
    from wg w;

  v_assignable_staff := public.worker_portal__internal_assignable_staff_json();

  return pg_catalog.jsonb_build_object(
    'range', pg_catalog.jsonb_build_object(
      'from_date', case when p_from_date is not null then p_from_date::text else null end,
      'to_date', case when p_to_date is not null then p_to_date::text else null end
    ),
    'summary', v_summary,
    'project_matrix', v_project_matrix,
    'pm_scorecard', v_pm_scorecard,
    'worker_quality', v_worker_quality,
    'assignable_staff', v_assignable_staff
  );
end;
$function$;

revoke all on function public.worker_portal_bi_complaints_analytics_v1(uuid, uuid, date, date)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_bi_complaints_analytics_v1(uuid, uuid, date, date)
  to service_role;

-- =============================================================================
-- SECTION 6: Ownership Alignment
-- =============================================================================

do $owner_align$
declare
  v_base_owner_oid oid;
  v_base_owner name;
  v_sig text;
  v_oid oid;
  v_proc_owner oid;
  v_all_sigs constant text[] := array[
    'public.worker_portal__internal_user_is_hr_bod(uuid)',
    'public.worker_portal__internal_staff_contact_json(uuid, text, text, text)',
    'public.worker_portal__internal_complaint_routing_info_json(public.worker_complaints, text)',
    'public.worker_portal__internal_assignable_staff_json()',
    'public.worker_portal__internal_complaint_detail_json(public.worker_complaints, text)',
    'public.worker_portal_list_complaints_v1(uuid, uuid, text, integer, integer)',
    'public.worker_portal_create_complaint_v1(uuid, uuid, text, text, text, uuid, boolean, jsonb, text, uuid)',
    'public.worker_portal_appeal_complaint_v1(uuid, uuid, uuid, text, text)',
    'public.worker_portal_bi_list_complaints_v1(uuid, uuid, text, text, text, text, text, integer, integer)',
    'public.worker_portal_bi_list_complaints_v2(uuid, uuid, text, text, text, text, text, text, boolean, text, integer, integer)',
    'public.worker_portal_bi_get_complaint_v1(uuid, uuid, uuid)',
    'public.worker_portal_bi_update_complaint_v1(uuid, uuid, uuid, integer, text, text, boolean, text)',
    'public.worker_portal_bi_manage_complaint_v2(uuid, uuid, uuid, integer, text, text, boolean, boolean, uuid, text, text, uuid, text)',
    'public.worker_portal_bi_add_complaint_message_v1(uuid, uuid, uuid, text, text, text)',
    'public.worker_portal_bi_complaints_analytics_v1(uuid, uuid, date, date)'
  ];
begin
  select c.relowner, r.rolname
    into v_base_owner_oid, v_base_owner
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entry_app_users'::pg_catalog.regclass;

  foreach v_sig in array v_all_sigs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Migration 361 owner_align failed: missing routine %', v_sig using errcode = '55000';
    end if;
    select p.proowner into v_proc_owner from pg_catalog.pg_proc p where p.oid = v_oid;
    if v_base_owner is not null
       and pg_catalog.pg_has_role(current_user, v_base_owner_oid, 'SET')
       and v_proc_owner is distinct from v_base_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_base_owner);
    end if;
  end loop;
end
$owner_align$;

-- =============================================================================
-- SECTION 7: Fail-Closed Postcheck
-- =============================================================================

do $postcheck$
declare
  v_sig text;
  v_oid oid;
  v_rec record;
  v_public_sigs constant text[] := array[
    'public.worker_portal_list_complaints_v1(uuid, uuid, text, integer, integer)',
    'public.worker_portal_create_complaint_v1(uuid, uuid, text, text, text, uuid, boolean, jsonb, text, uuid)',
    'public.worker_portal_appeal_complaint_v1(uuid, uuid, uuid, text, text)',
    'public.worker_portal_bi_list_complaints_v1(uuid, uuid, text, text, text, text, text, integer, integer)',
    'public.worker_portal_bi_list_complaints_v2(uuid, uuid, text, text, text, text, text, text, boolean, text, integer, integer)',
    'public.worker_portal_bi_get_complaint_v1(uuid, uuid, uuid)',
    'public.worker_portal_bi_update_complaint_v1(uuid, uuid, uuid, integer, text, text, boolean, text)',
    'public.worker_portal_bi_manage_complaint_v2(uuid, uuid, uuid, integer, text, text, boolean, boolean, uuid, text, text, uuid, text)',
    'public.worker_portal_bi_add_complaint_message_v1(uuid, uuid, uuid, text, text, text)',
    'public.worker_portal_bi_complaints_analytics_v1(uuid, uuid, date, date)'
  ];
  v_internal_sigs constant text[] := array[
    'public.worker_portal__internal_user_is_hr_bod(uuid)',
    'public.worker_portal__internal_staff_contact_json(uuid, text, text, text)',
    'public.worker_portal__internal_complaint_routing_info_json(public.worker_complaints, text)',
    'public.worker_portal__internal_assignable_staff_json()',
    'public.worker_portal__internal_complaint_detail_json(public.worker_complaints, text)'
  ];
begin
  -- Verify RLS & zero privileges on public.worker_complaints
  select c.relrowsecurity, c.relforcerowsecurity,
         (select count(*)::integer from pg_catalog.pg_policy p where p.polrelid = c.oid) as pol_count
    into v_rec
    from pg_catalog.pg_class c
   where c.oid = 'public.worker_complaints'::pg_catalog.regclass;

  if not v_rec.relrowsecurity or not v_rec.relforcerowsecurity or v_rec.pol_count <> 0 then
    raise exception 'Migration 361 postcheck failed: RLS invalid on worker_complaints' using errcode = '55000';
  end if;

  if pg_catalog.has_table_privilege('public', 'public.worker_complaints'::pg_catalog.regclass, 'SELECT, INSERT, UPDATE, DELETE')
     or pg_catalog.has_table_privilege('anon', 'public.worker_complaints'::pg_catalog.regclass, 'SELECT, INSERT, UPDATE, DELETE')
     or pg_catalog.has_table_privilege('authenticated', 'public.worker_complaints'::pg_catalog.regclass, 'SELECT, INSERT, UPDATE, DELETE')
     or pg_catalog.has_table_privilege('service_role', 'public.worker_complaints'::pg_catalog.regclass, 'SELECT, INSERT, UPDATE, DELETE') then
    raise exception 'Migration 361 postcheck failed: table privileges leaked on worker_complaints' using errcode = '55000';
  end if;

  -- Verify public RPCs: SECURITY DEFINER + search_path + service_role EXECUTE ONLY
  foreach v_sig in array v_public_sigs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Migration 361 postcheck failed: missing public RPC %', v_sig using errcode = '55000';
    end if;
    select p.prosecdef, p.proconfig into v_rec from pg_catalog.pg_proc p where p.oid = v_oid;
    if not coalesce(v_rec.prosecdef, false)
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[]))) then
      raise exception 'Migration 361 postcheck failed: definer/search_path invalid on %', v_sig using errcode = '55000';
    end if;
    if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'Migration 361 postcheck failed: ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;

  -- Verify internal helpers: SECURITY DEFINER + search_path + ZERO grants
  foreach v_sig in array v_internal_sigs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Migration 361 postcheck failed: missing internal helper %', v_sig using errcode = '55000';
    end if;
    select p.prosecdef, p.proconfig into v_rec from pg_catalog.pg_proc p where p.oid = v_oid;
    if not coalesce(v_rec.prosecdef, false)
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[]))) then
      raise exception 'Migration 361 postcheck failed: definer/search_path invalid on %', v_sig using errcode = '55000';
    end if;
    if pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'Migration 361 postcheck failed: non-zero grant on internal helper %', v_sig using errcode = '55000';
    end if;
  end loop;
end
$postcheck$;

commit;

-- =============================================================================
-- Migration: 20261211163000_crm_reconcile_recruiter_autosync_worker_code_and_vi_copy.sql
-- Purpose:
--   1. Auto-sync direct_entries.recruiter_id ('Người tuyển') when Manager/Admin approves:
--      - Attribution Dispute (crm_resolve_attribution_dispute_v1 with APPROVE_CLAIMANT)
--      - Conversion Reconciliation (crm_resolve_reconcile_conversion_v1 with APPROVE)
--      Whenever the credited CRM staff member is linked to an active verified HRP recruiter
--      with an active team membership, update direct_entries (recruiter_id, team_id,
--      provider_type = 'hrp', vendor_id = null, collaborator_id = null, version + 1)
--      with full direct_entry_write_revision + direct_entry_audit_events history.
--      Pure Marketing/CSKH users without an HRP recruiter link continue to receive CRM
--      conversion credit cleanly without failing the RPC.
--   2. Enrich Reconcile & Dispute read RPCs with canonical worker_code (NLD-xxxxxxx),
--      live recorded recruiter, designated CRM target project name, and Vietnamese notes:
--      - Additive fields on public.crm_list_reconcile_queue_v1
--      - Additive live_entry_recruiter_id / live_entry_recruiter_name on
--        public.crm_list_attribution_disputes_v1
--   3. Fix CRM Bell Notification Deep Links:
--      - ATTRIBUTION_DISPUTE_RESOLVED -> '/crm/leads?open_dispute=1&dispute_id=<uuid>'
--      - PROJECT_HANDOFF_REJECTED -> '/crm/leads?open_cycle_id=<uuid>'
--   4. Localize all system English match_confidence_note & reconcile_reason phrases into
--      plain Vietnamese + idempotent retroactive repair (including NLD-0002947 on UAT).
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Internal Helpers (ZERO Execute Grants)
-- =============================================================================

-- 1A. Translate system English match_confidence_note / reconcile_reason values to Vietnamese
create or replace function public.crm__internal_format_match_confidence_note_vi(
  p_note text
)
returns text
language plpgsql
immutable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_trimmed text := nullif(pg_catalog.btrim(p_note), '');
begin
  if v_trimmed is null then
    return null;
  end if;

  case v_trimmed
    when 'Approved via attribution dispute' then
      return 'Đã duyệt theo khiếu nại ghi công';
    when 'Linked directly via Tier 1 worker_id' then
      return 'Bàn giao trực tiếp theo hồ sơ NLĐ (CCCD 12 số)';
    when 'Tier 1 auto-matched by worker_id' then
      return 'Tự động khớp theo hồ sơ NLĐ và nguồn tuyển';
    when 'Tier 2 auto-matched by unique handoff phone' then
      return 'Tự động khớp theo số điện thoại lịch hẹn phỏng vấn';
    when 'Tier 1 matched PENDING intake entry' then
      return 'Đã khớp đợt làm việc chờ xác nhận đầu vào';
    when 'Tier 2 matched PENDING intake entry by unique handoff phone' then
      return 'Đã khớp số điện thoại với đợt làm việc chờ xác nhận đầu vào';
    when 'Shared phone detected; requires manager reconciliation' then
      return 'Số điện thoại dùng chung nhiều hồ sơ — cần Quản lý đối soát';
    when 'Multiple active contacts matched phone; requires manager reconciliation' then
      return 'Trùng số điện thoại trên nhiều hồ sơ đang mở — cần Quản lý đối soát';
    when 'Name + project + appointment matched (different phone); requires manager reconciliation' then
      return 'Trùng họ tên, dự án và lịch hẹn nhưng khác số điện thoại — cần Quản lý đối soát';
    when 'SUPERSEDED_BY_DISPUTE_APPROVAL' then
      return 'Đã khép lại theo quyết định duyệt khiếu nại ghi công';
    when 'AUTO_CLEARED_ENTRY_VOIDED' then
      return 'Tự động đóng do đợt làm việc đã rút hoặc hủy';
    else
      if v_trimmed like 'Reattributed to claimant via dispute:%' then
        return 'Đã chuyển ghi công theo khiếu nại được duyệt:'
          || pg_catalog.substr(v_trimmed, pg_catalog.char_length('Reattributed to claimant via dispute:') + 1);
      end if;
      return v_trimmed;
  end case;
end;
$function$;

revoke all on function public.crm__internal_format_match_confidence_note_vi(text)
  from public, anon, authenticated, service_role;

-- 1B. Synchronize direct_entries.recruiter_id ('Người tuyển') upon Manager approval
--     when the credited CRM staff member has an eligible active HRP recruiter & team.
create or replace function public.crm__internal_sync_entry_recruiter_on_approval(
  p_entry_id uuid,
  p_winner_app_user_id uuid,
  p_actor_auth_subject uuid,
  p_actor_app_user_id uuid,
  p_reason text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth_date date := public.direct_entry_authorization_date();
  v_target_recruiter_id uuid;
  v_provider_count integer := 0;
  v_provider_type text := null;
  v_vendor_id text := null;
  v_team_count integer := 0;
  v_target_team_id uuid := null;
  v_submission_id uuid := null;
  v_submission_state text := null;
  v_entry public.direct_entries%rowtype;
  v_eff_actor_app_user_id uuid;
  v_eff_auth_subject uuid;
  v_reason_text text;
  v_reason_id uuid;
  v_before jsonb;
  v_after jsonb;
  v_revision_id uuid;
  v_changed_fields text[];
begin
  if p_entry_id is null or p_winner_app_user_id is null then
    return pg_catalog.jsonb_build_object(
      'updated', false,
      'reason', 'MISSING_INPUT'
    );
  end if;

  v_target_recruiter_id := public.crm__internal_resolve_advisor_hrp_recruiter_id(p_winner_app_user_id);
  if v_target_recruiter_id is null then
    return pg_catalog.jsonb_build_object(
      'updated', false,
      'reason', 'NO_LINKED_HRP_RECRUITER'
    );
  end if;

  if not exists (
    select 1
      from public.recruiters r
     where r.recruiter_id = v_target_recruiter_id
       and r.active = true
  ) then
    return pg_catalog.jsonb_build_object(
      'updated', false,
      'reason', 'RECRUITER_INACTIVE',
      'recruiter_id', v_target_recruiter_id
    );
  end if;

  -- Verify exact 1 active 'hrp' provider membership matching direct_entry_validate_new_entry()
  select pg_catalog.count(*)::integer,
         pg_catalog.min(m.provider_type),
         pg_catalog.min(m.vendor_id)
    into v_provider_count, v_provider_type, v_vendor_id
    from public.recruiter_provider_memberships m
   where m.recruiter_id = v_target_recruiter_id
     and m.valid_from <= v_auth_date
     and (m.valid_to is null or v_auth_date < m.valid_to)
     and (m.valid_to is null or m.valid_to > m.valid_from);

  if v_provider_count <> 1 or v_provider_type is distinct from 'hrp' or v_vendor_id is not null then
    return pg_catalog.jsonb_build_object(
      'updated', false,
      'reason', 'PROVIDER_MEMBERSHIP_NOT_ELIGIBLE',
      'recruiter_id', v_target_recruiter_id
    );
  end if;

  -- Verify exact 1 active team membership on an active team matching direct_entry_validate_new_entry()
  select pg_catalog.count(*)::integer,
         (pg_catalog.array_agg(m.team_id order by m.team_id))[1]
    into v_team_count, v_target_team_id
    from public.recruiter_team_memberships m
    join public.teams t
      on t.team_id = m.team_id
     and t.active = true
   where m.recruiter_id = v_target_recruiter_id
     and m.valid_from <= v_auth_date
     and (m.valid_to is null or v_auth_date < m.valid_to)
     and (m.valid_to is null or m.valid_to > m.valid_from);

  if v_team_count <> 1 or v_target_team_id is null then
    return pg_catalog.jsonb_build_object(
      'updated', false,
      'reason', 'TEAM_MEMBERSHIP_NOT_ELIGIBLE',
      'recruiter_id', v_target_recruiter_id
    );
  end if;

  -- Lock direct_entry_submissions -> direct_entries in canonical Direct Entry order
  select e.submission_id
    into v_submission_id
    from public.direct_entries e
   where e.entry_id = p_entry_id;

  if v_submission_id is null then
    return pg_catalog.jsonb_build_object(
      'updated', false,
      'reason', 'ENTRY_NOT_FOUND'
    );
  end if;

  select s.state
    into v_submission_state
    from public.direct_entry_submissions s
   where s.submission_id = v_submission_id
   for update;

  select e.*
    into v_entry
    from public.direct_entries e
   where e.entry_id = p_entry_id
   for update;

  if not found
     or v_submission_state is distinct from 'SUBMITTED'
     or v_entry.voided_at is not null
     or v_entry.deleted_at is not null
     or not exists (
       select 1
         from public.direct_entry_projects p
        where p.project_id = v_entry.project_id
          and p.active = true
     ) then
    return pg_catalog.jsonb_build_object(
      'updated', false,
      'reason', 'ENTRY_NOT_ELIGIBLE'
    );
  end if;

  if v_entry.recruiter_id = v_target_recruiter_id
     and v_entry.provider_type = 'hrp'
     and v_entry.team_id = v_target_team_id
     and v_entry.vendor_id is null then
    return pg_catalog.jsonb_build_object(
      'updated', false,
      'reason', 'ALREADY_MATCHED',
      'recruiter_id', v_target_recruiter_id
    );
  end if;

  v_eff_actor_app_user_id := coalesce(p_actor_app_user_id, v_entry.created_by_user_id);
  v_eff_auth_subject := coalesce(
    p_actor_auth_subject,
    (
      select u.auth_subject
        from public.direct_entry_app_users u
       where u.app_user_id = v_eff_actor_app_user_id
    )
  );

  v_reason_text := pg_catalog.left(
    'Đồng bộ Người tuyển theo phê duyệt đối soát CRM: '
    || coalesce(nullif(pg_catalog.btrim(p_reason), ''), 'Phê duyệt đối soát / khiếu nại ghi công'),
    1000
  );

  select pg_catalog.array_agg(k order by k)
    into v_changed_fields
    from (
      select 'recruiter_id'::text as k
       where v_entry.recruiter_id is distinct from v_target_recruiter_id
      union
      select 'team_id'::text as k
       where v_entry.team_id is distinct from v_target_team_id
      union
      select 'provider_type'::text as k
       where v_entry.provider_type is distinct from 'hrp'
      union
      select 'vendor_id'::text as k
       where v_entry.vendor_id is not null
      union
      select 'collaborator_id'::text as k
       where v_entry.collaborator_id is not null
         and (v_entry.recruiter_id is distinct from v_target_recruiter_id or v_entry.provider_type is distinct from 'hrp')
    ) chg;

  v_before := public.direct_entry_entry_snapshot(p_entry_id);
  v_reason_id := public.direct_entry_reason(v_eff_actor_app_user_id, v_reason_text);

  update public.direct_entries
     set recruiter_id = v_target_recruiter_id,
         team_id = v_target_team_id,
         provider_type = 'hrp',
         vendor_id = null,
         collaborator_id = case
           when v_entry.provider_type = 'hrp' and v_entry.recruiter_id = v_target_recruiter_id
             then v_entry.collaborator_id
           else null
         end,
         version = v_entry.version + 1
   where entry_id = p_entry_id;

  v_after := public.direct_entry_entry_snapshot(p_entry_id);
  v_revision_id := public.direct_entry_write_revision(
    p_entry_id,
    v_eff_actor_app_user_id,
    v_reason_id,
    v_before,
    v_after,
    v_entry.version + 1
  );

  if v_eff_auth_subject is not null and v_eff_actor_app_user_id is not null then
    insert into public.direct_entry_audit_events (
      auth_subject,
      app_user_id,
      action,
      capability,
      resource_ref,
      scope_kind,
      scope_team_id,
      outcome,
      reason_id,
      revision_id,
      changed_fields
    ) values (
      v_eff_auth_subject,
      v_eff_actor_app_user_id,
      'entry_privileged_edit',
      'entry_privileged_edit',
      p_entry_id::text,
      'all',
      null,
      'APPLIED',
      v_reason_id,
      v_revision_id,
      coalesce(v_changed_fields, array['recruiter_id']::text[])
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'updated', true,
    'recruiter_id', v_target_recruiter_id,
    'previous_recruiter_id', v_entry.recruiter_id,
    'entry_version', v_entry.version + 1
  );
end;
$function$;

revoke all on function public.crm__internal_sync_entry_recruiter_on_approval(
  uuid, uuid, uuid, uuid, text
) from public, anon, authenticated, service_role;

-- 1C. Update crm__internal_build_cycle_intake_status to format match_confidence_note in Vietnamese
create or replace function public.crm__internal_build_cycle_intake_status(
  p_care_cycle_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_cycle public.crm_care_cycles%rowtype;
  v_conv public.crm_conversions%rowtype;
  v_owner_app_user_id uuid;
  v_expected_project_id text;
  v_expected_project_name text;
  v_actual_entry_id uuid := null;
  v_found_entry_id uuid := null;
  v_actual_employee_code text := null;
  v_actual_project_id text := null;
  v_actual_project_name text := null;
  v_actual_provider_type text := null;
  v_actual_recruiter_id uuid := null;
  v_actual_recruiter_name text := null;
  v_intake_conf_status text := null;
  v_first_work_date date := null;
  v_entry_found boolean := false;
  v_project_mismatch boolean := false;
  v_source_mismatch boolean := false;
  v_open_dispute_id uuid := null;
  v_advisor_recruiter_id uuid := null;
begin
  if p_care_cycle_id is null then
    return null;
  end if;

  select c.*
    into v_cycle
    from public.crm_care_cycles c
   where c.care_cycle_id = p_care_cycle_id;

  if not found then
    return null;
  end if;

  select cv.*
    into v_conv
    from public.crm_conversions cv
   where cv.care_cycle_id = p_care_cycle_id
     and cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE', 'CONFIRMED')
   order by (cv.status = 'PENDING_RECONCILE') desc,
            (cv.status = 'WAITING_ENTRY') desc,
            cv.updated_at desc,
            cv.conversion_id desc
   limit 1;

  if not found then
    return null;
  end if;

  v_owner_app_user_id := coalesce(v_conv.marketing_owner_app_user_id, v_cycle.assigned_app_user_id);
  v_advisor_recruiter_id := public.crm__internal_resolve_advisor_hrp_recruiter_id(v_owner_app_user_id);
  v_expected_project_id := coalesce(v_conv.target_project_id, v_cycle.target_project_id);

  if v_expected_project_id is not null then
    select coalesce(prj.display_name, v_expected_project_id)
      into v_expected_project_name
      from public.direct_entry_projects prj
     where prj.project_id = v_expected_project_id;
  end if;

  v_actual_entry_id := coalesce(v_conv.entry_id, v_conv.candidate_entry_id);
  if v_actual_entry_id is not null then
    select
      e.entry_id,
      e.employee_code,
      e.project_id,
      coalesce(act_prj.display_name, e.project_id),
      e.provider_type,
      e.recruiter_id,
      case
        when e.provider_type = 'vendor' then coalesce(v.display_name, r.display_name, 'Đối tác cung ứng')
        else coalesce(r.display_name, 'Nội bộ HRP')
      end,
      e.intake_confirmation_status,
      e.first_work_date
    into
      v_found_entry_id,
      v_actual_employee_code,
      v_actual_project_id,
      v_actual_project_name,
      v_actual_provider_type,
      v_actual_recruiter_id,
      v_actual_recruiter_name,
      v_intake_conf_status,
      v_first_work_date
    from public.direct_entries e
    left join public.direct_entry_projects act_prj
      on act_prj.project_id = e.project_id
    left join public.recruiters r
      on r.recruiter_id = e.recruiter_id
    left join public.vendors v
      on v.vendor_id = e.vendor_id
    where e.entry_id = v_actual_entry_id
      and e.voided_at is null
      and e.deleted_at is null;

    v_entry_found := found;
    if v_entry_found then
      v_project_mismatch := (
        v_expected_project_id is not null
        and v_actual_project_id is distinct from v_expected_project_id
      );
      v_source_mismatch := not public.crm__internal_entry_matches_advisor_source(
        v_found_entry_id,
        v_owner_app_user_id
      );
    end if;
  end if;

  select d.dispute_id
    into v_open_dispute_id
    from public.crm_attribution_disputes d
   where d.status = 'OPEN'
     and (
       d.care_cycle_id = p_care_cycle_id
       or (
         v_actual_entry_id is not null
         and d.entry_id = v_actual_entry_id
         and v_owner_app_user_id is not null
         and d.claimant_app_user_id = v_owner_app_user_id
       )
     )
   order by d.created_at desc, d.dispute_id desc
   limit 1;

  return pg_catalog.jsonb_build_object(
    'conversion_id', v_conv.conversion_id,
    'conversion_status', v_conv.status,
    'match_tier', v_conv.match_tier,
    'target_project_id', v_expected_project_id,
    'target_project_name', coalesce(v_expected_project_name, v_expected_project_id),
    'advisor_app_user_id', v_owner_app_user_id,
    'advisor_display_name', public.crm__internal_resolve_user_display_name(v_owner_app_user_id),
    'advisor_recruiter_id', v_advisor_recruiter_id,
    'handoff_note', v_conv.handoff_note,
    'candidate_entry_id', case when v_entry_found then v_found_entry_id else null end,
    'actual_employee_code', case when v_entry_found then v_actual_employee_code else null end,
    'actual_project_id', case when v_entry_found then v_actual_project_id else null end,
    'actual_project_name', case when v_entry_found then v_actual_project_name else null end,
    'actual_provider_type', case when v_entry_found then v_actual_provider_type else null end,
    'actual_recruiter_id', case when v_entry_found then v_actual_recruiter_id else null end,
    'actual_recruiter_name', case when v_entry_found then v_actual_recruiter_name else null end,
    'intake_confirmation_status', case when v_entry_found then v_intake_conf_status else null end,
    'first_work_date', case when v_entry_found and v_first_work_date is not null then v_first_work_date::text else null end,
    'project_mismatch', v_project_mismatch,
    'source_mismatch', v_source_mismatch,
    'has_mismatch', (
      v_conv.status = 'PENDING_RECONCILE'
      and v_entry_found
      and (v_project_mismatch or v_source_mismatch)
    ),
    'match_confidence_note', public.crm__internal_format_match_confidence_note_vi(v_conv.match_confidence_note),
    'open_dispute_id', v_open_dispute_id,
    'can_acknowledge_or_dispute', (
      v_conv.status = 'PENDING_RECONCILE'
      and v_entry_found
      and v_open_dispute_id is null
      and v_cycle.queue_state = 'ASSIGNED'
    )
  );
end;
$function$;

revoke all on function public.crm__internal_build_cycle_intake_status(uuid)
  from public, anon, authenticated, service_role;

-- 1D. Update crm__internal_sync_entry_conversion to emit plain Vietnamese match notes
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
  v_expected_project_id text;
  v_already_reconciled boolean := false;
  v_project_matches boolean := false;
  v_source_matches boolean := false;
  v_is_dual_param_mismatch boolean := false;
  v_was_already_pending_same_entry boolean := false;
  v_cycle_protection timestamptz;
  v_eff_protection timestamptz;
  v_confirm_ts timestamptz;
  v_expected_project_name text;
  v_actual_project_name text;
  v_actual_recruiter_name text;
  v_worker_label text;
  v_notif_title text;
  v_notif_body text;
begin
  if p_entry_id is null then
    return;
  end if;

  select
    e.entry_id,
    e.employee_code,
    e.project_id,
    e.provider_type,
    e.vendor_id,
    e.recruiter_id,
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
    wp.worker_code,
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
               then coalesce(cv.reconcile_reason, 'Tự động đóng do đợt làm việc đã rút hoặc hủy')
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
               stage = case
                 when v_conv.match_tier = 'TIER1_WORKER_ID' then 'PENDING_INTAKE'
                 else 'INTERVIEW_SCHEDULED'
               end,
               next_action_due_at = null,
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

  if public.crm__internal_entry_latest_status(p_entry_id) is not distinct from 'OFF' then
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

  -- TIER 1: Match by worker_id (subject to entry eligibility guard)
  if v_root_worker_id is not null then
    select cv.care_cycle_id, cv.target_project_id
      into v_cand_cycle_id, v_cand_project_id
      from public.crm_conversions cv
      join public.crm_contacts ct
        on ct.contact_id = cv.contact_id
     where cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE')
       and (
         cv.worker_id = v_root_worker_id
         or ct.worker_id = v_root_worker_id
         or (cv.worker_id is not null and public.crm__internal_resolve_root_worker_id(cv.worker_id) = v_root_worker_id)
         or (ct.worker_id is not null and public.crm__internal_resolve_root_worker_id(ct.worker_id) = v_root_worker_id)
       )
       and public.crm__internal_entry_eligible_for_cycle(p_entry_id, cv.care_cycle_id)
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
       where (
         ct.worker_id = v_root_worker_id
         or (ct.worker_id is not null and public.crm__internal_resolve_root_worker_id(ct.worker_id) = v_root_worker_id)
       )
         and c.queue_state = 'ASSIGNED'
         and public.crm__internal_entry_eligible_for_cycle(p_entry_id, c.care_cycle_id)
         and public.crm__internal_cycle_protection_expires_at(c.care_cycle_id) >= v_entry_ts
       order by c.assigned_at asc nulls last, c.care_cycle_id asc
       limit 1;
    end if;

    if v_cand_cycle_id is not null then
      v_cand_tier := 'TIER1_WORKER_ID';
      v_cand_close_reason := 'CONVERTED_TIER1';
    end if;
  end if;

  -- TIER 2 (unique unshared phone) & TIER 3 (shared phone / multi-contact)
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
        coalesce(cv.marketing_owner_app_user_id, c.assigned_app_user_id) as owner_app_user_id,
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
        and public.crm__internal_entry_eligible_for_cycle(p_entry_id, c.care_cycle_id)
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
      v_cand_close_reason := 'CONVERTED_TIER2';
      v_cand_attach_worker := true;
    elsif v_contact_count >= 1 then
      v_cand_cycle_id := v_match.care_cycle_id;
      v_cand_project_id := v_match.target_project_id;
      v_cand_tier := 'TIER3_MANAGER_RECONCILED';
      v_cand_status := 'PENDING_RECONCILE';
      v_cand_note := case
        when v_is_shared_phone then 'Số điện thoại dùng chung nhiều hồ sơ — cần Quản lý đối soát'
        else 'Trùng số điện thoại trên nhiều hồ sơ đang mở — cần Quản lý đối soát'
      end;
    end if;
  end if;

  -- TIER 3 Fallback: Different phone, matched full_name_folded + project + INTERVIEW appointment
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
     and a.appointment_kind = 'INTERVIEW'
     and a.status in ('SCHEDULED', 'COMPLETED')
     and coalesce(a.target_project_id, c.target_project_id) = v_entry.project_id
     and pg_catalog.abs(a.scheduled_date_vn - v_entry_date_vn) <= v_policy.handoff_auto_match_days
    left join public.crm_conversions cv
      on cv.care_cycle_id = c.care_cycle_id
     and cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE')
    where ct.full_name_folded = v_entry_name_folded
      and (c.queue_state = 'ASSIGNED' or cv.conversion_id is not null)
      and coalesce(cv.marketing_owner_app_user_id, c.assigned_app_user_id) is not null
      and public.crm__internal_entry_eligible_for_cycle(p_entry_id, c.care_cycle_id)
      and greatest(
            coalesce(cv.protection_expires_at, public.crm__internal_cycle_protection_expires_at(c.care_cycle_id)),
            public.crm__internal_cycle_protection_expires_at(c.care_cycle_id)
          ) >= v_entry_ts
    order by pg_catalog.abs(a.scheduled_date_vn - v_entry_date_vn) asc,
             c.assigned_at asc nulls last,
             c.care_cycle_id asc
    limit 1;

    if v_cand_cycle_id is not null then
      v_cand_tier := 'TIER3_MANAGER_RECONCILED';
      v_cand_status := 'PENDING_RECONCILE';
      v_cand_note := 'Trùng họ tên, dự án và lịch hẹn nhưng khác số điện thoại — cần Quản lý đối soát';
    end if;
  end if;

  if v_cand_cycle_id is null then
    return;
  end if;

  select c.*
    into v_cycle
    from public.crm_care_cycles c
   where c.care_cycle_id = v_cand_cycle_id
   for update;

  if not found then
    return;
  end if;

  if not public.crm__internal_entry_eligible_for_cycle(p_entry_id, v_cycle.care_cycle_id) then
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

  v_expected_project_id := coalesce(v_conv.target_project_id, v_cand_project_id, v_cycle.target_project_id);
  v_already_reconciled := (
    v_conv.conversion_id is not null
    and v_conv.reconciled_by_app_user_id is not null
    and v_conv.candidate_entry_id = p_entry_id
    and v_conv.status = 'WAITING_ENTRY'
  );
  v_was_already_pending_same_entry := (
    v_conv.conversion_id is not null
    and v_conv.status = 'PENDING_RECONCILE'
    and v_conv.candidate_entry_id = p_entry_id
  );

  if v_cand_tier in ('TIER1_WORKER_ID', 'TIER2_HANDOFF_PHONE') then
    if v_entry.intake_confirmation_status <> 'CONFIRMED' then
      v_cand_status := 'WAITING_ENTRY';
      v_cand_note := case
        when v_cand_tier = 'TIER1_WORKER_ID' then 'Đã khớp đợt làm việc chờ xác nhận đầu vào'
        else 'Đã khớp số điện thoại với đợt làm việc chờ xác nhận đầu vào'
      end;
    else
      v_project_matches := (
        v_expected_project_id is null
        or v_entry.project_id = v_expected_project_id
      );
      v_source_matches := public.crm__internal_entry_matches_advisor_source(
        p_entry_id,
        v_owner_app_user_id
      );

      if v_already_reconciled or (v_project_matches and v_source_matches) then
        v_cand_status := 'CONFIRMED';
        v_cand_note := case
          when v_cand_tier = 'TIER1_WORKER_ID' then 'Tự động khớp theo hồ sơ NLĐ và nguồn tuyển'
          else 'Tự động khớp theo số điện thoại lịch hẹn phỏng vấn'
        end;
      else
        v_is_dual_param_mismatch := true;
        v_cand_tier := 'TIER3_MANAGER_RECONCILED';
        v_cand_status := 'PENDING_RECONCILE';
        if (not v_project_matches) and (not v_source_matches) then
          v_cand_note := 'Ứng viên vào làm khác dự án tư vấn và đứng tên NVTD khác — cần đối soát ghi công';
        elsif not v_project_matches then
          v_cand_note := 'Ứng viên vào làm khác dự án chỉ định — chờ xác nhận hoặc khiếu nại';
        else
          v_cand_note := 'Ứng viên được ghi nhận khác nguồn tuyển CRM — chờ xác nhận hoặc khiếu nại';
        end if;
      end if;
    end if;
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
           entry_id = case when v_cand_status = 'CONFIRMED' then p_entry_id else null end,
           candidate_entry_id = case when v_cand_status = 'CONFIRMED' then null else p_entry_id end,
           confirmed_at = case when v_cand_status = 'CONFIRMED' then v_confirm_ts else null end,
           match_confidence_note = v_cand_note,
           version = cv.version + 1
     where cv.conversion_id = v_conv.conversion_id
     returning * into v_conv;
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
      coalesce(v_expected_project_id, v_entry.project_id),
      v_cand_note,
      case when v_cand_status = 'CONFIRMED' then v_confirm_ts else null end
    ) returning * into v_conv;
  end if;

  if v_cand_status = 'CONFIRMED' and v_cycle.queue_state <> 'CLOSED' then
    update public.crm_care_cycles c
       set queue_state = 'CLOSED',
           stage = 'CONVERTED',
           next_action_due_at = null,
           priority_reclaim_due_at = null,
           closed_at = coalesce(c.closed_at, v_confirm_ts),
           close_reason_code = coalesce(c.close_reason_code, v_cand_close_reason),
           version = c.version + 1
     where c.care_cycle_id = v_cycle.care_cycle_id;
  elsif v_cand_status in ('WAITING_ENTRY', 'PENDING_RECONCILE')
        and (v_conv.match_tier = 'TIER1_WORKER_ID' or v_is_dual_param_mismatch)
        and v_cycle.queue_state = 'ASSIGNED'
        and v_cycle.stage <> 'PENDING_INTAKE' then
    update public.crm_care_cycles c
       set stage = 'PENDING_INTAKE',
           next_action_due_at = null,
           version = c.version + 1
     where c.care_cycle_id = v_cycle.care_cycle_id;
  end if;

  if v_cand_status = 'PENDING_RECONCILE'
     and not v_was_already_pending_same_entry
     and v_is_dual_param_mismatch
     and exists (
       select 1
         from public.direct_entry_app_users ru
        where ru.app_user_id = v_owner_app_user_id
          and ru.enabled = true
          and not public.direct_entry_authz__internal_is_external_account(ru.app_user_id)
          and not public.crm__internal_is_bod_viewer_only(ru.app_user_id)
     ) then
    select coalesce(prj.display_name, v_expected_project_id, 'Chưa chỉ định')
      into v_expected_project_name
      from public.direct_entry_projects prj
     where prj.project_id = v_expected_project_id;

    select coalesce(prj.display_name, v_entry.project_id)
      into v_actual_project_name
      from public.direct_entry_projects prj
     where prj.project_id = v_entry.project_id;

    select case
      when v_entry.provider_type = 'vendor' then coalesce(vnd.display_name, r.display_name, 'Đối tác cung ứng')
      else coalesce(r.display_name, 'Nội bộ HRP')
    end
      into v_actual_recruiter_name
      from public.recruiters r
      left join public.vendors vnd on vnd.vendor_id = v_entry.vendor_id
     where r.recruiter_id = v_entry.recruiter_id;

    v_worker_label := coalesce(
      nullif(pg_catalog.btrim(v_entry.wp_display_name), ''),
      nullif(pg_catalog.btrim(v_entry.worker_details->>'display_name'), ''),
      (select ct.full_name from public.crm_contacts ct where ct.contact_id = v_cycle.contact_id),
      v_entry.employee_code
    );

    v_notif_title := pg_catalog.left(
      'Lệch thông tin tiếp nhận dự án: ' || coalesce(v_worker_label, 'NLĐ')
      || case when v_entry.worker_code is not null then ' (' || v_entry.worker_code || ')' else '' end,
      300
    );
    v_notif_body := pg_catalog.left(
      'NLĐ ' || coalesce(v_worker_label, 'NLĐ')
      || case when v_entry.worker_code is not null then ' (' || v_entry.worker_code || ')' else '' end
      || ' đã được tiếp nhận (mã đợt ' || v_entry.employee_code || ') tại dự án '
      || coalesce(v_actual_project_name, v_entry.project_id)
      || case
           when not v_project_matches and v_expected_project_id is not null
             then ' (khác dự án chỉ định: ' || coalesce(v_expected_project_name, v_expected_project_id) || ')'
           else ''
         end
      || ', nguồn tuyển ghi nhận: ' || coalesce(v_actual_recruiter_name, '—')
      || '. Vui lòng kiểm tra cột Chờ dự án tiếp nhận để bấm Đồng ý kết quả hoặc Khiếu nại ghi công.',
      2000
    );

    insert into public.crm_notifications (
      recipient_app_user_id, kind, event_key,
      care_cycle_id, project_id,
      title, body, deep_link_path
    ) values (
      v_owner_app_user_id,
      'INTAKE_MISMATCH_ALERT',
      'intake_mismatch:' || p_entry_id::text || ':cycle:' || v_cycle.care_cycle_id::text,
      v_cycle.care_cycle_id,
      v_entry.project_id,
      v_notif_title,
      v_notif_body,
      '/crm/leads?open_cycle_id=' || v_cycle.care_cycle_id::text
    )
    on conflict (recipient_app_user_id, event_key) do update
      set care_cycle_id = excluded.care_cycle_id,
          project_id = excluded.project_id,
          title = excluded.title,
          body = excluded.body,
          deep_link_path = excluded.deep_link_path,
          read_at = null;
  end if;
end;
$function$;

revoke all on function public.crm__internal_sync_entry_conversion(uuid)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 2: Updated Public CRM RPCs (Zero Overloads, service_role ONLY)
-- =============================================================================

-- 2A. crm_list_reconcile_queue_v1: additive worker_code, candidate_worker_code,
--     candidate_provider_type, candidate_recruiter_id, candidate_recruiter_name,
--     target_project_name, and Vietnamese match_confidence_note / reconcile_reason.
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
          'worker_id', coalesce(cv.worker_id, ct.worker_id, ce.worker_id),
          'worker_code', coalesce(cwp_conv.worker_code, cwp_entry.worker_code),
          'entry_id', cv.entry_id,
          'candidate_entry_id', cv.candidate_entry_id,
          'candidate_worker_code', cwp_entry.worker_code,
          'candidate_employee_code', ce.employee_code,
          'candidate_worker_name', coalesce(cwp_entry.display_name, ce.worker_details->>'display_name'),
          'candidate_project_id', ce.project_id,
          'candidate_project_name', cprj.display_name,
          'candidate_first_work_date', ce.first_work_date,
          'candidate_intake_status', ce.intake_confirmation_status,
          'candidate_provider_type', ce.provider_type,
          'candidate_recruiter_id', ce.recruiter_id,
          'candidate_recruiter_name', case
            when ce.entry_id is null then null
            when ce.provider_type = 'vendor' then coalesce(cvnd.display_name, crec.display_name, 'Đối tác cung ứng')
            else coalesce(crec.display_name, 'Nội bộ HRP')
          end,
          'target_project_id', cv.target_project_id,
          'target_project_name', tprj.display_name,
          'match_confidence_note', public.crm__internal_format_match_confidence_note_vi(cv.match_confidence_note),
          'reconciled_by_app_user_id', cv.reconciled_by_app_user_id,
          'reconcile_reason', public.crm__internal_format_match_confidence_note_vi(cv.reconcile_reason),
          'reconciled_at', public.crm__internal_iso_utc(cv.reconciled_at),
          'confirmed_at', public.crm__internal_iso_utc(cv.confirmed_at),
          'version', cv.version,
          'created_at', public.crm__internal_iso_utc(cv.created_at)
        ) as item
      from public.crm_conversions cv
      join public.crm_contacts ct on ct.contact_id = cv.contact_id
      join public.direct_entry_app_users own on own.app_user_id = cv.marketing_owner_app_user_id
      left join public.worker_profiles cwp_conv
        on cwp_conv.worker_id = public.crm__internal_resolve_root_worker_id(coalesce(cv.worker_id, ct.worker_id))
      left join public.direct_entries ce on ce.entry_id = coalesce(cv.entry_id, cv.candidate_entry_id)
      left join public.worker_profiles cwp_entry
        on cwp_entry.worker_id = public.crm__internal_resolve_root_worker_id(ce.worker_id)
      left join public.direct_entry_projects cprj on cprj.project_id = ce.project_id
      left join public.direct_entry_projects tprj on tprj.project_id = cv.target_project_id
      left join public.recruiters crec on crec.recruiter_id = ce.recruiter_id
      left join public.vendors cvnd on cvnd.vendor_id = ce.vendor_id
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

-- 2B. crm_list_attribution_disputes_v1: additive live_entry_recruiter_id / live_entry_recruiter_name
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
              'live_entry_recruiter_id', e.recruiter_id,
              'live_entry_recruiter_name', case
                when e.provider_type = 'vendor' then coalesce(v_live.display_name, r_live.display_name, 'Đối tác cung ứng')
                else coalesce(r_live.display_name, 'Nội bộ HRP')
              end,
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
          left join public.recruiters r_live
            on r_live.recruiter_id = e.recruiter_id
          left join public.vendors v_live
            on v_live.vendor_id = e.vendor_id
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

-- 2C. crm_get_care_cycle_detail_v1: ensure conversions[].match_confidence_note & reconcile_reason
--     are localized to Vietnamese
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
  v_linked_worker_profile jsonb := null;
  v_intake_status jsonb := null;
  v_root_worker_id uuid := null;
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

  if not v_mask_phone
     and not public.crm__internal_is_bod_viewer_only(p_app_user_id) then
    v_intake_status := public.crm__internal_build_cycle_intake_status(v_cycle.care_cycle_id);
  end if;

  if not v_mask_phone
     and not public.crm__internal_is_bod_viewer_only(p_app_user_id)
     and v_contact.worker_id is not null then
    v_root_worker_id := coalesce(public.crm__internal_resolve_root_worker_id(v_contact.worker_id), v_contact.worker_id);
    select pg_catalog.jsonb_build_object(
      'worker_id', wp.worker_id,
      'worker_code', wp.worker_code,
      'has_cccd_12', coalesce(wp.national_id_kind = 'CCCD_12' and wp.national_id_normalized ~ '^[0-9]{12}$', false),
      'national_id_12', case
        when coalesce(wp.national_id_kind = 'CCCD_12' and wp.national_id_normalized ~ '^[0-9]{12}$', false)
          then wp.national_id_normalized
        else null
      end,
      'display_name', wp.display_name,
      'date_of_birth', wp.date_of_birth,
      'gender', wp.gender,
      'address', wp.address
    )
      into v_linked_worker_profile
      from public.worker_profiles wp
     where wp.worker_id = v_root_worker_id;
  end if;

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
      'worker_code', (select wp.worker_code from public.worker_profiles wp where wp.worker_id = coalesce(v_root_worker_id, v_contact.worker_id)),
      'version', v_contact.version
    ),
    'linked_worker_profile', v_linked_worker_profile,
    'intake_status', v_intake_status,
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
          'handoff_note', cv.handoff_note,
          'match_confidence_note', public.crm__internal_format_match_confidence_note_vi(cv.match_confidence_note),
          'reconcile_reason', public.crm__internal_format_match_confidence_note_vi(cv.reconcile_reason),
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

-- 2D. crm_resolve_attribution_dispute_v1:
--     - Global deadlock-free lock order:
--         (0) direct_entry_submissions -> direct_entries (when APPROVE_CLAIMANT)
--         (1) crm_care_cycles (sorted care_cycle_id ASC)
--         (2) crm_conversions (sorted conversion_id ASC)
--         (3) advisory conv_entry:<entry_id>
--         (4) crm_attribution_disputes
--     - Auto-syncs direct_entries.recruiter_id via crm__internal_sync_entry_recruiter_on_approval
--     - Vietnamese match_confidence_note & deep_link_path = '/crm/leads?open_dispute=1&dispute_id=...'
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
  v_rec_sync jsonb := '{"updated":false}'::jsonb;
  v_rec_synced boolean := false;
  v_dispute_deep_link text;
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

  select d.dispute_id, d.entry_id, d.care_cycle_id, d.conversion_id, d.claimant_app_user_id
    into v_pre_dispute
    from public.crm_attribution_disputes d
   where d.dispute_id = p_dispute_id;

  if not found then
    raise exception 'DISPUTE_NOT_FOUND' using errcode = 'P0002';
  end if;

  -- (0) Pre-lock direct_entry_submissions -> direct_entries when approving so lock order
  --     always aligns with Direct Entry write RPCs (submissions -> entries -> crm_*).
  if v_decision = 'APPROVE_CLAIMANT' then
    perform 1
      from public.direct_entry_submissions s
     where s.submission_id = (
       select e0.submission_id
         from public.direct_entries e0
        where e0.entry_id = v_pre_dispute.entry_id
     )
     for update;

    perform 1
      from public.direct_entries e0
     where e0.entry_id = v_pre_dispute.entry_id
     for update;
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
    wp.worker_code as wp_worker_code,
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
  v_dispute_deep_link := '/crm/leads?open_dispute=1&dispute_id=' || v_dispute.dispute_id::text;

  if v_decision = 'REJECT' then
    update public.crm_attribution_disputes d
       set status = 'REJECTED',
           resolution_note = v_note,
           resolved_by_app_user_id = p_app_user_id,
           resolved_at = v_now,
           version = d.version + 1
     where d.dispute_id = p_dispute_id
     returning * into v_dispute;

    if v_dispute.care_cycle_id is not null then
      update public.crm_conversions cv
         set status = 'REJECTED',
             candidate_entry_id = null,
             reconciled_by_app_user_id = p_app_user_id,
             reconcile_reason = pg_catalog.left(v_note, 1000),
             reconciled_at = v_now,
             version = cv.version + 1
       where cv.care_cycle_id = v_dispute.care_cycle_id
         and cv.status = 'PENDING_RECONCILE'
         and (cv.candidate_entry_id is null or cv.candidate_entry_id = v_dispute.entry_id);

      update public.crm_care_cycles c
         set queue_state = 'CLOSED',
             stage = 'CLOSED_NO_CONVERT',
             next_action_due_at = null,
             priority_reclaim_due_at = null,
             closed_at = coalesce(c.closed_at, v_now),
             close_reason_code = coalesce(c.close_reason_code, 'DISPUTE_REJECTED'),
             version = c.version + 1
       where c.care_cycle_id = v_dispute.care_cycle_id
         and c.queue_state <> 'CLOSED'
         and c.stage = 'PENDING_INTAKE';
    end if;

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
        pg_catalog.left('Khiếu nại ghi công không được duyệt: ' || v_entry_worker_name || ' (' || coalesce(v_entry.wp_worker_code, v_entry.employee_code) || ')', 300),
        pg_catalog.left('Quản lý đã từ chối khiếu nại ghi công đợt làm việc ' || v_entry.employee_code || ' (' || v_entry_worker_name || '). Ghi chú: ' || v_note, 2000),
        v_dispute_deep_link
      )
      on conflict (recipient_app_user_id, event_key) do update
        set title = excluded.title,
            body = excluded.body,
            deep_link_path = excluded.deep_link_path,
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
             match_confidence_note = 'Đã duyệt theo khiếu nại ghi công',
             reconciled_by_app_user_id = p_app_user_id,
             reconcile_reason = pg_catalog.left(v_note, 1000),
             reconciled_at = v_now,
             confirmed_at = coalesce(cv.confirmed_at, v_confirm_ts),
             version = cv.version + 1
       where cv.conversion_id = v_existing_conv.conversion_id
       returning * into v_final_conv;

      v_target_contact_id := v_final_conv.contact_id;

      update public.crm_care_cycles c
         set queue_state = 'CLOSED',
             stage = 'CONVERTED',
             next_action_due_at = null,
             priority_reclaim_due_at = null,
             closed_at = coalesce(c.closed_at, v_confirm_ts),
             close_reason_code = coalesce(c.close_reason_code, 'CONVERTED_DISPUTE_APPROVED'),
             version = c.version + 1
       where c.care_cycle_id = v_final_conv.care_cycle_id
         and c.queue_state <> 'CLOSED';
    else
      if v_existing_conv.conversion_id is not null then
        update public.crm_conversions cv
           set status = 'REJECTED',
               entry_id = null,
               candidate_entry_id = null,
               reconciled_by_app_user_id = p_app_user_id,
               reconcile_reason = pg_catalog.left('Đã chuyển ghi công theo khiếu nại được duyệt: ' || v_note, 1000),
               reconciled_at = v_now,
               version = cv.version + 1
         where cv.conversion_id = v_existing_conv.conversion_id;

        update public.crm_care_cycles c
           set queue_state = 'CLOSED',
               stage = 'CLOSED_NO_CONVERT',
               next_action_due_at = null,
               priority_reclaim_due_at = null,
               closed_at = coalesce(c.closed_at, v_now),
               close_reason_code = 'REATTRIBUTED_BY_DISPUTE',
               version = c.version + 1
         where c.care_cycle_id = v_existing_conv.care_cycle_id
           and (
             (c.queue_state = 'CLOSED' and c.stage = 'CONVERTED')
             or (c.queue_state <> 'CLOSED' and c.stage = 'PENDING_INTAKE')
           );
      end if;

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
               match_confidence_note = 'Đã duyệt theo khiếu nại ghi công',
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
          'Đã duyệt theo khiếu nại ghi công', p_app_user_id, pg_catalog.left(v_note, 1000),
          v_now, v_confirm_ts
        ) returning * into v_final_conv;
      end if;

      if v_target_cycle.queue_state <> 'CLOSED' then
        update public.crm_care_cycles c
           set queue_state = 'CLOSED',
               stage = 'CONVERTED',
               assigned_app_user_id = coalesce(c.assigned_app_user_id, v_dispute.claimant_app_user_id),
               assigned_person_id = coalesce(c.assigned_person_id, v_claimant_person_id),
               next_action_due_at = null,
               priority_reclaim_due_at = null,
               closed_at = coalesce(c.closed_at, v_confirm_ts),
               close_reason_code = coalesce(c.close_reason_code, 'CONVERTED_DISPUTE_APPROVED'),
               version = c.version + 1
         where c.care_cycle_id = v_target_cycle.care_cycle_id;
      end if;
    end if;

    if v_target_contact_id is not null then
      update public.crm_care_cycles c
         set queue_state = 'CLOSED',
             stage = 'CONVERTED',
             next_action_due_at = null,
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
               then coalesce(cv.reconcile_reason, 'Đã khép lại theo quyết định duyệt khiếu nại ghi công')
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

    -- Auto-sync direct_entries.recruiter_id ('Người tuyển') to claimant when eligible HRP recruiter
    v_rec_sync := public.crm__internal_sync_entry_recruiter_on_approval(
      v_dispute.entry_id,
      v_dispute.claimant_app_user_id,
      p_auth_subject,
      p_app_user_id,
      v_note
    );
    v_rec_synced := coalesce((v_rec_sync->>'updated')::boolean, false);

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
        pg_catalog.left('Khiếu nại ghi công đã được duyệt: ' || v_entry_worker_name || ' (' || coalesce(v_entry.wp_worker_code, v_entry.employee_code) || ')', 300),
        pg_catalog.left(
          case
            when v_rec_synced then 'Quản lý đã duyệt khiếu nại và chuyển nguồn tuyển sang bạn cho NLĐ '
            else 'Quản lý đã duyệt ghi công cho bạn đối với NLĐ '
          end
          || v_entry_worker_name
          || case when v_entry.wp_worker_code is not null then ' (' || v_entry.wp_worker_code || ' · ' || v_entry.employee_code || ')' else ' (' || v_entry.employee_code || ')' end
          || ' tại ' || coalesce(v_entry.project_name, v_entry.project_id)
          || '. Ghi chú: ' || v_note,
          2000
        ),
        v_dispute_deep_link
      )
      on conflict (recipient_app_user_id, event_key) do update
        set title = excluded.title,
            body = excluded.body,
            deep_link_path = excluded.deep_link_path,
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
        pg_catalog.left('Cập nhật ghi công: ' || v_entry_worker_name || ' (' || coalesce(v_entry.wp_worker_code, v_entry.employee_code) || ')', 300),
        pg_catalog.left('Quản lý đã chuyển ghi công đợt làm việc ' || v_entry.employee_code || ' (' || v_entry_worker_name || ') cho ' || coalesce(v_claimant_name, 'nhân sự khác') || ' theo kết quả đối soát khiếu nại. Ghi chú: ' || v_note, 2000),
        v_dispute_deep_link
      )
      on conflict (recipient_app_user_id, event_key) do update
        set title = excluded.title,
            body = excluded.body,
            deep_link_path = excluded.deep_link_path,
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
    'entry_recruiter_updated', v_rec_synced,
    'updated_recruiter_id', v_rec_sync->'recruiter_id',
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

-- 2E. crm_resolve_reconcile_conversion_v1:
--     - Global deadlock-free lock order:
--         (0) direct_entry_submissions -> direct_entries (when APPROVE)
--         (1) crm_care_cycles
--         (2) crm_conversions
--         (3) advisory conv_entry:<entry_id>
--     - Auto-syncs direct_entries.recruiter_id via crm__internal_sync_entry_recruiter_on_approval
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
  v_pre_cand_entry_id uuid;
  v_pre_entry_id uuid;
  v_target_entry_id uuid;
  v_entry record;
  v_root_worker_id uuid;
  v_confirm_ts timestamptz;
  v_rec_sync jsonb := '{"updated":false}'::jsonb;
  v_rec_synced boolean := false;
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

  select cv.care_cycle_id, cv.candidate_entry_id
    into v_lock_cycle_id, v_pre_cand_entry_id
    from public.crm_conversions cv
   where cv.conversion_id = p_conversion_id;

  if not found then
    raise exception 'CONVERSION_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_pre_entry_id := coalesce(p_entry_id, v_pre_cand_entry_id);
  if v_decision = 'APPROVE' and v_pre_entry_id is not null then
    perform 1
      from public.direct_entry_submissions s
     where s.submission_id = (
       select e0.submission_id
         from public.direct_entries e0
        where e0.entry_id = v_pre_entry_id
     )
     for update;

    perform 1
      from public.direct_entries e0
     where e0.entry_id = v_pre_entry_id
     for update;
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
           candidate_entry_id = null,
           reconciled_by_app_user_id = p_app_user_id,
           reconcile_reason = v_reason,
           reconciled_at = v_now,
           version = cv.version + 1
     where cv.conversion_id = p_conversion_id
     returning * into v_conv;

    update public.crm_care_cycles c
       set queue_state = 'CLOSED',
           stage = 'CLOSED_NO_CONVERT',
           next_action_due_at = null,
           priority_reclaim_due_at = null,
           closed_at = coalesce(c.closed_at, v_now),
           close_reason_code = coalesce(c.close_reason_code, 'RECONCILE_REJECTED'),
           version = c.version + 1
     where c.care_cycle_id = v_conv.care_cycle_id
       and c.queue_state <> 'CLOSED'
       and c.stage = 'PENDING_INTAKE';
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
             next_action_due_at = null,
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

    -- Auto-sync direct_entries.recruiter_id ('Người tuyển') to credited CRM owner when eligible HRP recruiter
    if v_conv.marketing_owner_app_user_id is not null then
      v_rec_sync := public.crm__internal_sync_entry_recruiter_on_approval(
        v_target_entry_id,
        v_conv.marketing_owner_app_user_id,
        p_auth_subject,
        p_app_user_id,
        v_reason
      );
      v_rec_synced := coalesce((v_rec_sync->>'updated')::boolean, false);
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
      'entry_recruiter_updated', v_rec_synced,
      'updated_recruiter_id', v_rec_sync->'recruiter_id',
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

-- 2F. crm_reject_pm_handoff_v1: link PROJECT_HANDOFF_REJECTED directly to open_cycle_id
create or replace function public.crm_reject_pm_handoff_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_conversion_id uuid,
  p_reason text,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_user public.direct_entry_app_users%rowtype;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_auth_date date := public.direct_entry_authorization_date();
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'REJECT_PM_HANDOFF';
  v_reason text := nullif(pg_catalog.btrim(p_reason), '');
  v_is_global_admin boolean := false;
  v_hash text;
  v_replayed jsonb;
  v_lock_cycle_id uuid;
  v_cycle public.crm_care_cycles%rowtype;
  v_conv public.crm_conversions%rowtype;
  v_recipient_app_user_id uuid;
  v_recipient_ok boolean := false;
  v_contact_name text;
  v_worker_code text;
  v_project_name text;
  v_pm_display_name text;
  v_notif_event_key text;
  v_notif_title text;
  v_notif_body text;
begin
  if p_auth_subject is null or p_app_user_id is null then
    perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
  end if;

  select u.*
    into v_user
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id
     and u.auth_subject = p_auth_subject;

  if not found then
    perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
  end if;

  if not v_user.enabled
     or public.direct_entry_authz__internal_is_external_account(p_app_user_id)
     or public.crm__internal_is_bod_viewer_only(p_app_user_id) then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  v_is_global_admin :=
    public.crm__internal_is_full_admin(p_app_user_id)
    or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_admin', 'ALL', null);

  if not v_is_global_admin
     and not public.crm__internal_is_any_active_project_manager(p_app_user_id, v_auth_date) then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  if p_conversion_id is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_reason is null
     or pg_catalog.char_length(v_reason) not between 3 and 500
     or v_reason ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]' then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'conversion_id', p_conversion_id,
      'reason', v_reason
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

  select c.*
    into v_cycle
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

  if not v_is_global_admin then
    if v_conv.target_project_id is null
       or not public.salary_advance__internal_is_effective_project_manager(
            p_app_user_id,
            v_conv.target_project_id,
            v_auth_date
          ) then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
  end if;

  if v_conv.status <> 'WAITING_ENTRY'
     or v_conv.match_tier <> 'TIER1_WORKER_ID'
     or v_conv.candidate_entry_id is not null then
    raise exception 'HANDOFF_NOT_PENDING' using errcode = 'PT409';
  end if;

  update public.crm_conversions cv
     set status = 'REJECTED',
         reconciled_by_app_user_id = p_app_user_id,
         reconcile_reason = v_reason,
         reconciled_at = v_now,
         version = cv.version + 1,
         updated_at = v_now
   where cv.conversion_id = p_conversion_id
   returning * into v_conv;

  if v_cycle.queue_state <> 'CLOSED' then
    update public.crm_care_cycles c
       set stage = 'CONTACTING',
           version = c.version + 1,
           updated_at = v_now
     where c.care_cycle_id = v_cycle.care_cycle_id
     returning * into v_cycle;
  end if;

  v_recipient_app_user_id := coalesce(v_cycle.assigned_app_user_id, v_conv.marketing_owner_app_user_id);
  if v_recipient_app_user_id is not null then
    select exists (
      select 1
        from public.direct_entry_app_users ru
       where ru.app_user_id = v_recipient_app_user_id
         and ru.enabled = true
         and not public.direct_entry_authz__internal_is_external_account(ru.app_user_id)
         and not public.crm__internal_is_bod_viewer_only(ru.app_user_id)
    ) into v_recipient_ok;
  end if;

  if v_recipient_ok then
    select
      coalesce(nullif(pg_catalog.btrim(wp.display_name), ''), nullif(pg_catalog.btrim(ct.full_name), ''), 'Ứng viên'),
      wp.worker_code
      into v_contact_name, v_worker_code
      from public.crm_contacts ct
      left join public.worker_profiles wp
        on wp.worker_id = coalesce(public.crm__internal_resolve_root_worker_id(v_conv.worker_id), v_conv.worker_id)
     where ct.contact_id = v_cycle.contact_id;

    select coalesce(prj.display_name, v_conv.target_project_id)
      into v_project_name
      from public.direct_entry_projects prj
     where prj.project_id = v_conv.target_project_id;

    v_pm_display_name := coalesce(
      public.crm__internal_resolve_user_display_name(p_app_user_id),
      'QLDA'
    );

    v_notif_event_key := 'handoff_rejected:' || v_conv.conversion_id::text || ':v:' || v_conv.version::text;
    v_notif_title := pg_catalog.left(
      'QLDA trả lại bàn giao: ' || coalesce(v_contact_name, 'Ứng viên')
      || case when v_worker_code is not null then ' (' || v_worker_code || ')' else '' end
      || ' — ' || coalesce(v_project_name, v_conv.target_project_id, 'Dự án'),
      300
    );
    v_notif_body := pg_catalog.left(
      v_pm_display_name || ' đã trả lại hồ sơ bàn giao của ứng viên '
      || coalesce(v_contact_name, 'Ứng viên')
      || case when v_worker_code is not null then ' (' || v_worker_code || ')' else '' end
      || ' tại dự án ' || coalesce(v_project_name, v_conv.target_project_id, 'Dự án')
      || '. Lý do: ' || v_reason,
      2000
    );

    insert into public.crm_notifications (
      recipient_app_user_id, kind, event_key,
      care_cycle_id, project_id,
      title, body, deep_link_path
    ) values (
      v_recipient_app_user_id,
      'PROJECT_HANDOFF_REJECTED',
      v_notif_event_key,
      v_cycle.care_cycle_id,
      v_conv.target_project_id,
      v_notif_title,
      v_notif_body,
      '/crm/leads?open_cycle_id=' || v_cycle.care_cycle_id::text
    )
    on conflict (recipient_app_user_id, event_key) do update
      set care_cycle_id = excluded.care_cycle_id,
          project_id = excluded.project_id,
          title = excluded.title,
          body = excluded.body,
          deep_link_path = excluded.deep_link_path,
          read_at = null;
  end if;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'conversion_id', v_conv.conversion_id,
      'care_cycle_id', v_cycle.care_cycle_id,
      'status', 'REJECTED',
      'reason', v_reason,
      'cycle_stage', v_cycle.stage
    )
  );
end;
$function$;

revoke all on function public.crm_reject_pm_handoff_v1(uuid, uuid, uuid, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_reject_pm_handoff_v1(uuid, uuid, uuid, text, text)
  to service_role;

-- =============================================================================
-- SECTION 3: Idempotent Data Repair (Vietnamese Notes, Deep Links & Recruiter Sync)
-- =============================================================================

do $repair$
declare
  v_row record;
begin
  -- 3A. Localize historical English match_confidence_note & reconcile_reason rows
  update public.crm_conversions cv
     set match_confidence_note = public.crm__internal_format_match_confidence_note_vi(cv.match_confidence_note),
         reconcile_reason = public.crm__internal_format_match_confidence_note_vi(cv.reconcile_reason)
   where cv.match_confidence_note is distinct from public.crm__internal_format_match_confidence_note_vi(cv.match_confidence_note)
      or cv.reconcile_reason is distinct from public.crm__internal_format_match_confidence_note_vi(cv.reconcile_reason);

  -- 3B. Upgrade historical notification deep links so clicking bell items opens the exact dispute or cycle
  update public.crm_notifications n
     set deep_link_path = '/crm/leads?open_dispute=1&dispute_id=' || n.dispute_id::text
   where n.kind = 'ATTRIBUTION_DISPUTE_RESOLVED'
     and n.dispute_id is not null
     and n.deep_link_path = '/crm';

  update public.crm_notifications n
     set deep_link_path = '/crm/leads?open_cycle_id=' || n.care_cycle_id::text
   where n.kind = 'PROJECT_HANDOFF_REJECTED'
     and n.care_cycle_id is not null
     and n.deep_link_path = '/crm/leads';

  -- 3C. Retroactively sync direct_entries.recruiter_id for already-approved disputes
  for v_row in
    select distinct on (d.entry_id)
      d.entry_id,
      d.claimant_app_user_id as winner_app_user_id,
      d.resolved_by_app_user_id as actor_app_user_id,
      coalesce(d.resolution_note, 'Đồng bộ hồi tố khiếu nại ghi công đã duyệt') as reason_note
    from public.crm_attribution_disputes d
    where d.status = 'APPROVED_FOR_CLAIMANT'
    order by d.entry_id asc, d.resolved_at desc nulls last, d.dispute_id desc
  loop
    perform public.crm__internal_sync_entry_recruiter_on_approval(
      v_row.entry_id,
      v_row.winner_app_user_id,
      null,
      v_row.actor_app_user_id,
      v_row.reason_note
    );
  end loop;

  -- 3D. Retroactively sync direct_entries.recruiter_id for manager-reconciled conversions
  for v_row in
    select distinct on (cv.entry_id)
      cv.entry_id,
      cv.marketing_owner_app_user_id as winner_app_user_id,
      cv.reconciled_by_app_user_id as actor_app_user_id,
      coalesce(cv.reconcile_reason, 'Đồng bộ hồi tố đối soát ghi công đã duyệt') as reason_note
    from public.crm_conversions cv
    where cv.status = 'CONFIRMED'
      and cv.entry_id is not null
      and cv.reconciled_by_app_user_id is not null
      and cv.marketing_owner_app_user_id is not null
      and not exists (
        select 1
          from public.crm_attribution_disputes d
         where d.entry_id = cv.entry_id
           and d.status = 'APPROVED_FOR_CLAIMANT'
      )
    order by cv.entry_id asc, cv.reconciled_at desc nulls last, cv.conversion_id desc
  loop
    perform public.crm__internal_sync_entry_recruiter_on_approval(
      v_row.entry_id,
      v_row.winner_app_user_id,
      null,
      v_row.actor_app_user_id,
      v_row.reason_note
    );
  end loop;
end
$repair$;

-- =============================================================================
-- SECTION 4: Strict Security, Overload & ACL Postcheck
-- =============================================================================

do $postcheck$
declare
  v_target_owner_oid oid;
  v_target_owner text;
  v_can_set_owner boolean := false;
  v_overload_names text;
  v_actual_public_crm_rpc_count integer;
  v_sig text;
  v_oid oid;
  v_rec record;
  v_touched_public_rpcs text[] := array[
    'public.crm_list_reconcile_queue_v1(uuid, uuid, text, integer, integer)',
    'public.crm_list_attribution_disputes_v1(uuid, uuid, text, integer, integer)',
    'public.crm_get_care_cycle_detail_v1(uuid, uuid, uuid)',
    'public.crm_resolve_attribution_dispute_v1(uuid, uuid, uuid, integer, text, text, text)',
    'public.crm_resolve_reconcile_conversion_v1(uuid, uuid, uuid, integer, text, text, uuid, text)',
    'public.crm_reject_pm_handoff_v1(uuid, uuid, uuid, text, text)'
  ];
begin
  select c.relowner, r.rolname
    into v_target_owner_oid, v_target_owner
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entries'::pg_catalog.regclass;

  if v_target_owner_oid is null or v_target_owner is null then
    raise exception 'CRM Reconcile Recruiter AutoSync postcheck failed: public.direct_entries owner missing' using errcode = '55000';
  end if;

  v_can_set_owner := pg_catalog.pg_has_role(current_user, v_target_owner_oid, 'SET');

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
    raise exception 'CRM Reconcile Recruiter AutoSync postcheck failed: PGRST203 overloads detected on %', v_overload_names using errcode = '55000';
  end if;

  select pg_catalog.count(*)::integer
    into v_actual_public_crm_rpc_count
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname like 'crm\_%' escape '\'
     and p.proname not like 'crm\_\_internal\_%' escape '\';

  if v_actual_public_crm_rpc_count < 59 then
    raise exception 'CRM Reconcile Recruiter AutoSync postcheck failed: expected at least 59 public crm_* RPCs, found %',
      v_actual_public_crm_rpc_count
      using errcode = '55000';
  end if;

  foreach v_sig in array v_touched_public_rpcs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'CRM Reconcile Recruiter AutoSync postcheck failed: missing RPC %', v_sig using errcode = '55000';
    end if;

    select p.proowner, p.prosecdef, p.provolatile::text as provolatile, p.proconfig, p.proacl
      into v_rec
      from pg_catalog.pg_proc p
     where p.oid = v_oid;

    if v_can_set_owner and v_rec.proowner is distinct from v_target_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_target_owner);
      select p.proowner, p.prosecdef, p.provolatile::text as provolatile, p.proconfig, p.proacl
        into v_rec
        from pg_catalog.pg_proc p
       where p.oid = v_oid;
    end if;

    if v_can_set_owner and v_rec.proowner is distinct from v_target_owner_oid then
      raise exception 'CRM Reconcile Recruiter AutoSync postcheck failed: owner mismatch on %', v_sig using errcode = '55000';
    end if;

    if not coalesce(v_rec.prosecdef, false)
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[]))) then
      raise exception 'CRM Reconcile Recruiter AutoSync postcheck failed: SECURITY DEFINER / search_path invalid on %', v_sig using errcode = '55000';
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
      raise exception 'CRM Reconcile Recruiter AutoSync postcheck failed: EXECUTE ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;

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
      raise exception 'CRM Reconcile Recruiter AutoSync postcheck failed: unsafe search_path on internal %', v_rec.sig using errcode = '55000';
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
      raise exception 'CRM Reconcile Recruiter AutoSync postcheck failed: internal function % has non-zero EXECUTE grant', v_rec.sig using errcode = '55000';
    end if;
  end loop;
end
$postcheck$;

commit;

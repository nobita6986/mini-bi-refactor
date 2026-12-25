-- =============================================================================
-- Migration #388: Clear Worker Leave Date Display (`leave_date` / `leave_reason`)
--                 & BoD/Admin Episode Deletion (`direct_entry_admin_delete_episode`)
--
-- Scope:
--   1. Internal helper `public.direct_entry__internal_is_admin_or_bod(uuid)`
--      matching the canonical Admin / BoD authorization posture.
--   2. Patch `public.direct_entry_read_projection(uuid, uuid, uuid)` in-place:
--      - Expose `leave_date` and `leave_reason` inside `employment_status` so
--        UI renders "Ngày nghỉ việc" & "Lý do nghỉ việc" explicitly instead of
--        ambiguous "hiệu lực".
--      - Expose `allowed_actions.admin_delete_episode` (server-computed truth
--        for BoD/Admin on active SUBMITTED episodes).
--   3. Patch `public.worker_identity_list_workers_filtered`,
--      `public.worker_identity_get_worker_directory_by_entry`, and
--      `public.direct_entry_list_workers_search` in-place to expose
--      `can_admin_delete_episode` on worker rows.
--   4. Add `service_role`-only RPC
--      `public.direct_entry_admin_delete_episode(uuid, uuid, uuid, integer, text, text)`
--      so BoD/Admin can safely soft-delete (void) a submitted worker episode
--      with mandatory reason, OCC version check, idempotency, financial/loan
--      safety guards, full revision + audit trail, while keeping the worker's
--      canonical root profile (`worker_profiles`) intact.
-- =============================================================================

-- 1. Canonical internal Admin / BoD check helper
create or replace function public.direct_entry__internal_is_admin_or_bod(
  p_app_user_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select
    p_app_user_id is not null
    and (
      public.crm__internal_is_full_admin(p_app_user_id)
      or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_admin', 'ALL', null)
      or public.direct_entry_authz__internal_group_has_module_role(p_app_user_id, 'approvals', 'APPROVAL_BOD_APPROVER')
      or public.direct_entry_authz__internal_group_has_module_role(p_app_user_id, 'leave', 'LEAVE_ADMIN_BOD_APPROVER')
      or public.direct_entry_authz__internal_group_has_module_role(p_app_user_id, 'crm', 'CRM_BOD_VIEWER')
    );
$function$;

revoke all on function public.direct_entry__internal_is_admin_or_bod(uuid)
  from public, anon, authenticated, service_role;

-- 2. Patch `direct_entry_read_projection` in-place for `leave_date`/`leave_reason`
--    and `allowed_actions.admin_delete_episode`.
do $patch_read_projection_leave_and_delete$
declare
  v_signature regprocedure := 'public.direct_entry_read_projection(uuid,uuid,uuid)'::regprocedure;
  v_before_owner oid;
  v_before_acl aclitem[];
  v_before_secdef boolean;
  v_before_config text[];
  v_source text;
  v_definition text;
  v_next text;
  v_old_actions text := $old$'can_self_withdraw', false,$old$;
  v_new_actions text := $new$'can_self_withdraw', false,
    'can_admin_delete_episode', (
      v_sub_state = 'SUBMITTED'
      and v_entry.voided_at is null
      and v_entry.deleted_at is null
      and (
        v_is_full_admin
        or public.direct_entry__internal_is_admin_or_bod(p_app_user_id)
      )
    ),$new$;
  v_old_status text := $old$    'employment_status', (
      select jsonb_build_object(
        'status', st.status, 'effective_date', st.effective_date, 'version', st.version
      )$old$;
  v_new_status text := $new$    'employment_status', (
      select jsonb_build_object(
        'status', st.status,
        'effective_date', st.effective_date,
        'leave_date', st.leave_date,
        'leave_reason', st.leave_reason_text,
        'version', st.version
      )$new$;
begin
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_signature;

  v_next := replace(v_source, E'\r\n', E'\n');

  if position('''can_admin_delete_episode''' in v_next) = 0 then
    if position(v_old_actions in v_next) = 0 then
      raise exception 'can_admin_delete_episode patch drift in direct_entry_read_projection'
        using errcode = '55000';
    end if;
    v_next := replace(v_next, v_old_actions, v_new_actions);
  end if;

  if position('''leave_date'', st.leave_date' in v_next) = 0 then
    if position(v_old_status in v_next) = 0 then
      raise exception 'leave_date patch drift in direct_entry_read_projection'
        using errcode = '55000';
    end if;
    v_next := replace(v_next, v_old_status, v_new_status);
  end if;

  if v_next <> replace(v_source, E'\r\n', E'\n') then
    execute replace(replace(v_definition, E'\r\n', E'\n'), replace(v_source, E'\r\n', E'\n'), v_next);
  end if;

  if not exists (
    select 1
      from pg_catalog.pg_proc p
     where p.oid = v_signature
       and p.proowner = v_before_owner
       and p.proacl is not distinct from v_before_acl
       and p.prosecdef is not distinct from v_before_secdef
       and p.proconfig is not distinct from v_before_config
  ) then
    raise exception 'patch changed security metadata on direct_entry_read_projection'
      using errcode = '55000';
  end if;
end;
$patch_read_projection_leave_and_delete$;

-- 3. Patch worker directory RPCs in-place to expose `can_admin_delete_episode`.
do $patch_directory_can_admin_delete$
declare
  v_target record;
  v_before_owner oid;
  v_before_acl aclitem[];
  v_before_secdef boolean;
  v_before_config text[];
  v_source text;
  v_definition text;
  v_next text;
  v_old text;
  v_new text;
begin
  for v_target in
    select *
      from (
        values
          (
            'public.worker_identity_list_workers_filtered(uuid,text,uuid,text,text,text,integer,date,uuid,text,text,date,date,text,text,boolean,boolean)'::regprocedure,
            'p_actor_app_user_id'
          ),
          (
            'public.worker_identity_get_worker_directory_by_entry(uuid,text,uuid,text,date)'::regprocedure,
            'p_actor_app_user_id'
          ),
          (
            'public.direct_entry_list_workers_search(text,uuid,uuid,text,text,uuid,text,text,integer,date,date,text,text)'::regprocedure,
            'p_app_user_id'
          )
      ) as t(sig, user_param)
  loop
    select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
      into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
      from pg_catalog.pg_proc p
     where p.oid = v_target.sig;

    v_next := replace(v_source, E'\r\n', E'\n');

    if position('''can_admin_delete_episode''' in v_next) = 0 then
      v_old := '''can_self_withdraw'', false,';
      v_new := '''can_self_withdraw'', false,' || E'\n'
        || '                   ''can_admin_delete_episode'', (v_is_full_admin or public.direct_entry__internal_is_admin_or_bod(' || v_target.user_param || ')),';
      if position(v_old in v_next) = 0 then
        raise exception 'can_admin_delete_episode patch drift in %', v_target.sig
          using errcode = '55000';
      end if;
      v_next := replace(v_next, v_old, v_new);
      execute replace(replace(v_definition, E'\r\n', E'\n'), replace(v_source, E'\r\n', E'\n'), v_next);
    end if;

    if not exists (
      select 1
        from pg_catalog.pg_proc p
       where p.oid = v_target.sig
         and p.proowner = v_before_owner
         and p.proacl is not distinct from v_before_acl
         and p.prosecdef is not distinct from v_before_secdef
         and p.proconfig is not distinct from v_before_config
    ) then
      raise exception 'patch changed security metadata on %', v_target.sig
        using errcode = '55000';
    end if;
  end loop;
end;
$patch_directory_can_admin_delete$;

-- 4. Public `service_role`-only RPC: BoD/Admin soft-delete (void) a submitted worker episode.
create or replace function public.direct_entry_admin_delete_episode(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_entry_id uuid,
  p_expected_version integer,
  p_reason text,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_user public.direct_entry_app_users%rowtype;
  v_reason text;
  v_key text;
  v_prior jsonb;
  v_canonical_payload jsonb;
  v_entry public.direct_entries%rowtype;
  v_sub_state text;
  v_worker_code text := null;
  v_reason_id uuid;
  v_revision_id uuid;
  v_result jsonb;
begin
  if p_auth_subject is null or p_app_user_id is null then
    raise exception 'EPISODE_DELETE_FORBIDDEN' using errcode = '42501';
  end if;

  select u.*
    into v_user
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id
     and u.auth_subject = p_auth_subject;

  if not found
     or v_user.enabled is distinct from true
     or public.partner__internal_is_partner_app_user(p_app_user_id)
     or public.worker_account__internal_is_worker_app_user(p_app_user_id)
     or exists (select 1 from public.partner_accounts pa where pa.app_user_id = p_app_user_id)
     or exists (select 1 from public.worker_accounts wa where wa.app_user_id = p_app_user_id) then
    raise exception 'EPISODE_DELETE_FORBIDDEN' using errcode = '42501';
  end if;

  begin
    perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
  exception
    when sqlstate '42501' then
      raise exception 'EPISODE_DELETE_FORBIDDEN' using errcode = '42501';
  end;

  if not public.direct_entry__internal_is_admin_or_bod(p_app_user_id) then
    raise exception 'EPISODE_DELETE_FORBIDDEN' using errcode = '42501';
  end if;

  if p_entry_id is null or p_expected_version is null or p_expected_version < 1 then
    raise exception 'EPISODE_DELETE_INVALID_INPUT' using errcode = '22023';
  end if;

  v_reason := pg_catalog.btrim(coalesce(p_reason, ''));
  if pg_catalog.char_length(v_reason) < 3
     or pg_catalog.char_length(v_reason) > 500
     or v_reason ~ '[[:cntrl:]]' then
    raise exception 'EPISODE_DELETE_REASON_INVALID' using errcode = '22023';
  end if;

  v_key := nullif(pg_catalog.btrim(coalesce(p_idempotency_key, '')), '');
  if v_key is not null then
    if pg_catalog.char_length(v_key) > 128 or v_key ~ '[[:cntrl:]]' then
      raise exception 'EPISODE_DELETE_INVALID_INPUT' using errcode = '22023';
    end if;

    v_canonical_payload := pg_catalog.jsonb_build_object(
      'entry_id', p_entry_id,
      'expected_version', p_expected_version,
      'reason', v_reason
    );

    v_prior := public.direct_entry_idempotency_begin(
      p_app_user_id,
      'direct_entry_admin_delete_episode',
      v_key,
      public.direct_entry_payload_hash(v_canonical_payload)
    );
    if v_prior is not null then
      return v_prior || pg_catalog.jsonb_build_object('replayed', true);
    end if;
  end if;

  select e.*
    into v_entry
    from public.direct_entries e
   where e.entry_id = p_entry_id
     and e.deleted_at is null
   for update;

  if not found then
    raise exception 'EPISODE_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_entry.voided_at is not null then
    raise exception 'EPISODE_ALREADY_DELETED' using errcode = '40001';
  end if;

  select s.state
    into v_sub_state
    from public.direct_entry_submissions s
   where s.submission_id = v_entry.submission_id;

  if coalesce(v_sub_state, '') <> 'SUBMITTED' then
    raise exception 'EPISODE_NOT_SUBMITTED' using errcode = '40001';
  end if;

  if v_entry.version <> p_expected_version then
    raise exception 'EPISODE_VERSION_CONFLICT' using errcode = '40001';
  end if;

  -- Safety guard 1: block if active or executed salary advances exist on this episode
  if exists (
    select 1
      from public.salary_advance_requests r
     where r.worker_entry_id = p_entry_id
       and r.request_state in ('OPEN', 'NEEDS_INFO', 'APPROVED', 'HANDLED_EXTERNALLY')
  ) then
    raise exception 'EPISODE_HAS_SALARY_ADVANCES' using errcode = '40001';
  end if;

  -- Safety guard 2: block if an active temporary loan points to this episode as home
  if exists (
    select 1
      from public.direct_entries loan_e
     where loan_e.loan_home_entry_id = p_entry_id
       and loan_e.deleted_at is null
       and loan_e.voided_at is null
       and loan_e.loan_rejected_at is null
  ) then
    raise exception 'EPISODE_HAS_ACTIVE_LOAN' using errcode = '40001';
  end if;

  -- Safety guard 3: block if active non-rejected workday reconciliation items exist
  if exists (
    select 1
      from public.workday_recon_items wi
     where wi.entry_id = p_entry_id
       and wi.is_stale = false
       and wi.decision_code <> 'REJECT'
  ) then
    raise exception 'EPISODE_HAS_PAYROLL_RECORDS' using errcode = '40001';
  end if;

  if v_entry.worker_id is not null then
    select wp.worker_code
      into v_worker_code
      from public.worker_profiles wp
     where wp.worker_id = v_entry.worker_id;
  end if;

  v_reason_id := public.direct_entry_reason(p_app_user_id, v_reason);

  -- Clean up open operational records referencing this episode
  update public.worker_identity_transfer_notifications n
     set channel_state = 'RESOLVED',
         resolved_at = now(),
         resolution_reason = 'ADMIN_DELETED_EPISODE'
   where (n.source_entry_id = p_entry_id or n.target_entry_id = p_entry_id)
     and n.resolved_at is null;

  update public.worker_identity_review_holds h
     set hold_status = 'RESOLVED',
         resolved_by_user_id = p_app_user_id,
         resolved_at = now(),
         resolution_note = pg_catalog.left('Đợt làm việc đã bị BoD/Admin xóa: ' || v_reason, 500)
   where h.target_entry_id = p_entry_id
     and h.hold_status = 'OPEN';

  update public.direct_entry_change_requests r
     set state = 'REJECTED',
         decided_by_user_id = p_app_user_id,
         decided_at = now(),
         decision_reason_id = v_reason_id,
         version = r.version + 1
   where r.state = 'PENDING'
     and exists (
       select 1
         from public.direct_entry_change_request_items i
        where i.request_id = r.request_id
          and i.entry_id = p_entry_id
     );

  update public.crm_attribution_disputes d
     set status = 'CANCELLED',
         resolution_note = pg_catalog.left('Đợt làm việc đã bị BoD/Admin xóa: ' || v_reason, 1500),
         resolved_by_app_user_id = p_app_user_id,
         resolved_at = now(),
         version = d.version + 1
   where d.entry_id = p_entry_id
     and d.status = 'OPEN';

  update public.worker_code_aliases
     set is_active = false
   where entry_id = p_entry_id
     and is_active = true;

  v_revision_id := public.direct_entry__internal_apply_entry_void(
    p_auth_subject,
    p_app_user_id,
    p_entry_id,
    v_entry.version,
    v_reason_id,
    'admin_delete_episode',
    'entry_admin',
    'all',
    null
  );

  perform public.worker_identity__internal_close_offboarding_crm_cycle(p_entry_id);

  v_result := pg_catalog.jsonb_build_object(
    'entry_id', v_entry.entry_id,
    'worker_id', v_entry.worker_id,
    'worker_code', v_worker_code,
    'employee_code', v_entry.employee_code,
    'project_id', v_entry.project_id,
    'deleted', true,
    'version', v_entry.version + 1,
    'revision_id', v_revision_id,
    'replayed', false
  );

  if v_key is not null then
    perform public.direct_entry_idempotency_finish(
      p_app_user_id,
      'direct_entry_admin_delete_episode',
      v_key,
      v_result
    );
  end if;

  return v_result;
end;
$function$;

revoke all on function public.direct_entry_admin_delete_episode(uuid, uuid, uuid, integer, text, text)
  from public, anon, authenticated;
grant execute on function public.direct_entry_admin_delete_episode(uuid, uuid, uuid, integer, text, text)
  to service_role;

-- Align owners of newly created functions with `public.direct_entries`.
do $align_admin_delete_episode_owners$
declare
  v_base_owner_oid oid;
  v_base_owner name;
  v_fn pg_catalog.regprocedure;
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
         'direct_entry__internal_is_admin_or_bod',
         'direct_entry_admin_delete_episode'
       )
  loop
    if v_proc_owner_oid is distinct from v_base_owner_oid
       and pg_catalog.pg_has_role(current_user, v_base_owner_oid, 'SET') then
      execute pg_catalog.format('alter function %s owner to %I', v_fn, v_base_owner);
    end if;
  end loop;
end;
$align_admin_delete_episode_owners$;

-- =============================================================================
-- 5. Salary Advance Eligibility: Allow recently-OFF workers (off <= 31 days)
--    Because company payroll settlement typically happens 15-30 days after work,
--    workers whose leave date is within 31 days of today (Asia/Ho_Chi_Minh)
--    remain eligible for salary advances (unless blocked by another guard such
--    as vendor recruitment, multi-project ON, or duplicate CCCD).
-- =============================================================================

-- Performance indexes for instant Salary Advance worker search & evaluation
-- (eliminates per-worker full sequential scans of `public.direct_entries`).
create index if not exists direct_entries_active_canonical_cccd_idx
  on public.direct_entries (
    public.direct_entry_canonical_national_id(worker_details->'national_id'->>'value')
  )
  where deleted_at is null
    and voided_at is null
    and (worker_details->'national_id'->>'state') = 'provided';

create index if not exists direct_entries_project_active_code_idx
  on public.direct_entries (project_id, employee_code, entry_id)
  where deleted_at is null and voided_at is null;

create or replace function public.salary_advance__internal_evaluate_worker(
  p_worker_entry_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_entry public.direct_entries%rowtype;
  v_sub_state text;
  v_today date := public.direct_entry_authorization_date();
  v_display_name text := '';
  v_normalized_worker_name text := '';
  v_latest_status text := 'OFF';
  v_latest_leave_date date := null;
  v_off_days integer := null;
  v_is_recent_off_eligible boolean := false;
  v_cccd text := null;
  v_active_on_project_count integer := 0;
  v_in_duplicate_cccd_group boolean := false;
  v_recruiter_info jsonb;
  v_is_vendor_recruited boolean := false;
  v_reasons jsonb := '[]'::jsonb;
  v_is_eligible boolean := false;
  v_pay record;
  v_account_number text := null;
  v_account_masked text := null;
  v_institution_name text := null;
  v_account_holder_name text := null;
  v_normalized_holder_name text := '';
  v_has_complete_bank boolean := false;
  v_is_self_owned_bank boolean := false;
  v_bank_transfer_eligible boolean := false;
  v_bank_ineligible_reason text := 'BANK_ACCOUNT_MISSING';
  v_bank_json jsonb := null;
begin
  select e.*
    into v_entry
    from public.direct_entries e
   where e.entry_id = p_worker_entry_id;

  if not found then
    return pg_catalog.jsonb_build_object(
      'employment_status', 'OFF',
      'off_leave_date', null,
      'off_days_since_leave', null,
      'is_recent_off_eligible', false,
      'active_on_project_count', 0,
      'has_duplicate_cccd', false,
      'is_vendor_recruited', false,
      'provider_type', 'hrp',
      'recruiter_display_name', 'Chưa cập nhật',
      'recruiter_code', null,
      'is_eligible', false,
      'ineligible_reasons', pg_catalog.jsonb_build_array('WORKER_STATUS_OFF'),
      'bank_transfer_eligible', false,
      'bank_ineligible_reason', 'BANK_ACCOUNT_MISSING',
      'bank_account', null,
      'is_borrowed_id', false,
      'borrowed_holder_full_name', null,
      'borrowed_holder_cccd_masked', null
    );
  end if;

  select s.state
    into v_sub_state
    from public.direct_entry_submissions s
   where s.submission_id = v_entry.submission_id;

  v_display_name := public.salary_advance__internal_worker_display_name(v_entry.worker_details);
  v_normalized_worker_name := public.salary_advance__internal_normalize_person_name(v_display_name);
  v_recruiter_info := public.salary_advance__internal_worker_recruiter_info(v_entry.entry_id);
  v_is_vendor_recruited := coalesce((v_recruiter_info->>'is_vendor_recruited')::boolean, false);

  if v_entry.deleted_at is not null
     or v_entry.voided_at is not null
     or coalesce(v_sub_state, '') <> 'SUBMITTED' then
    v_latest_status := 'OFF';
    v_latest_leave_date := null;
    v_off_days := null;
    v_is_recent_off_eligible := false;
  else
    select st.status,
           coalesce(st.leave_date, st.effective_date)
      into v_latest_status, v_latest_leave_date
      from public.direct_entry_employment_status_events st
     where st.entry_id = v_entry.entry_id
     order by st.version desc
     limit 1;

    if not found or v_latest_status is null then
      v_latest_status := 'UNCONFIRMED';
      v_latest_leave_date := null;
    end if;

    if v_latest_status = 'OFF' and v_latest_leave_date is not null then
      v_off_days := (v_today - v_latest_leave_date);
      v_is_recent_off_eligible := (v_off_days <= 31);
    else
      v_latest_leave_date := null;
      v_off_days := null;
      v_is_recent_off_eligible := false;
    end if;
  end if;

  if coalesce(v_entry.worker_details->'national_id'->>'state', '') = 'provided' then
    v_cccd := public.direct_entry_canonical_national_id(
      v_entry.worker_details->'national_id'->>'value'
    );
    if not public.direct_entry_is_canonical_national_id(v_cccd) then
      v_cccd := null;
    end if;
  end if;

  -- Index-sargable lookup of all non-deleted/non-voided entries for the same worker
  -- (UNION allows PostgreSQL to use individual B-tree indexes instead of a full Seq Scan).
  select count(distinct d.project_id)::integer
    into v_active_on_project_count
    from (
      select e1.entry_id, e1.project_id
        from public.direct_entries e1
       where e1.entry_id = v_entry.entry_id
         and e1.deleted_at is null
         and e1.voided_at is null
      union
      select e2.entry_id, e2.project_id
        from public.direct_entries e2
       where e2.candidate_id = v_entry.candidate_id
         and e2.deleted_at is null
         and e2.voided_at is null
      union
      select e3.entry_id, e3.project_id
        from public.direct_entries e3
       where v_cccd is not null
         and e3.deleted_at is null
         and e3.voided_at is null
         and (e3.worker_details->'national_id'->>'state') = 'provided'
         and public.direct_entry_canonical_national_id(e3.worker_details->'national_id'->>'value') = v_cccd
    ) d
   where coalesce(
           (
             select st.status
               from public.direct_entry_employment_status_events st
              where st.entry_id = d.entry_id
              order by st.version desc
              limit 1
           ),
           'UNCONFIRMED'
         ) = 'ON';

  -- Borrowed-ID episodes are never blocked with WORKER_DUPLICATE_CCCD due to holder A's CCCD.
  -- Predicate pushdown on `v_cccd` hits `direct_entries_active_canonical_cccd_idx` directly.
  if not coalesce(v_entry.is_borrowed_id, false) and v_cccd is not null then
    select exists (
      select 1
        from public.direct_entries d
       where d.deleted_at is null
         and d.voided_at is null
         and (d.worker_details->'national_id'->>'state') = 'provided'
         and public.direct_entry_canonical_national_id(d.worker_details->'national_id'->>'value') = v_cccd
         and d.project_id is not null
         and d.first_work_date is not null
       group by d.project_id, d.first_work_date
      having count(*) >= 2
    )
      into v_in_duplicate_cccd_group;
  end if;

  if v_latest_status = 'OFF' and not v_is_recent_off_eligible then
    v_reasons := v_reasons || pg_catalog.jsonb_build_array('WORKER_STATUS_OFF');
  elsif v_latest_status not in ('ON', 'OFF') then
    v_reasons := v_reasons || pg_catalog.jsonb_build_array('WORKER_STATUS_UNCONFIRMED');
  end if;

  if v_active_on_project_count >= 2 then
    v_reasons := v_reasons || pg_catalog.jsonb_build_array('WORKER_MULTI_PROJECT_ON');
  end if;

  if v_in_duplicate_cccd_group then
    v_reasons := v_reasons || pg_catalog.jsonb_build_array('WORKER_DUPLICATE_CCCD');
  end if;

  if v_is_vendor_recruited then
    v_reasons := v_reasons || pg_catalog.jsonb_build_array('WORKER_VENDOR_RECRUITED');
  end if;

  v_is_eligible := (
    (v_latest_status = 'ON' or (v_latest_status = 'OFF' and v_is_recent_off_eligible))
    and v_active_on_project_count < 2
    and not v_in_duplicate_cccd_group
    and not v_is_vendor_recruited
  );

  select p.state,
         p.account_number,
         p.bank_id,
         p.bank_name,
         p.account_holder_name,
         p.version as payment_version,
         b.display_name as catalog_bank_name
    into v_pay
    from public.direct_entry_payments p
    left join public.direct_entry_banks b
      on b.bank_id = p.bank_id
   where p.entry_id = v_entry.entry_id;

  if found and coalesce(v_pay.state, '') = 'provided' then
    v_account_number := nullif(pg_catalog.btrim(coalesce(v_pay.account_number, '')), '');
    v_institution_name := coalesce(
      nullif(pg_catalog.btrim(coalesce(v_pay.bank_name, '')), ''),
      nullif(pg_catalog.btrim(coalesce(v_pay.catalog_bank_name, '')), ''),
      public.direct_entry_vietqr_bank_display_name(v_pay.bank_id),
      nullif(pg_catalog.btrim(coalesce(v_pay.bank_id, '')), '')
    );
    v_account_holder_name := nullif(pg_catalog.btrim(coalesce(v_pay.account_holder_name, '')), '');
    v_normalized_holder_name := public.salary_advance__internal_normalize_person_name(v_account_holder_name);

    if v_account_number is not null then
      if pg_catalog.char_length(v_account_number) <= 4 then
        v_account_masked := v_account_number;
      else
        v_account_masked := pg_catalog.repeat(
          '•',
          greatest(pg_catalog.char_length(v_account_number) - 4, 2)
        ) || pg_catalog.right(v_account_number, 4);
      end if;
    end if;

    v_has_complete_bank := (
      v_account_number is not null
      and v_account_holder_name is not null
      and v_normalized_holder_name <> ''
    );

    if v_has_complete_bank then
      v_is_self_owned_bank := (
        v_normalized_worker_name <> ''
        and v_normalized_holder_name = v_normalized_worker_name
      );
      v_bank_transfer_eligible := (
        v_is_self_owned_bank
        or coalesce(v_entry.is_borrowed_id, false)
      );
      v_bank_ineligible_reason := case
        when v_bank_transfer_eligible then null
        else 'BANK_ACCOUNT_NOT_SELF_OWNED'
      end;
    else
      v_is_self_owned_bank := false;
      v_bank_transfer_eligible := false;
      v_bank_ineligible_reason := 'BANK_ACCOUNT_MISSING';
    end if;

    if v_account_number is not null or v_institution_name is not null or v_account_holder_name is not null then
      v_bank_json := pg_catalog.jsonb_build_object(
        'bank_id', v_pay.bank_id,
        'institution_name', v_institution_name,
        'account_number', v_account_number,
        'account_number_masked', v_account_masked,
        'account_holder_name', v_account_holder_name,
        'normalized_holder_name', nullif(v_normalized_holder_name, ''),
        'normalized_worker_name', nullif(v_normalized_worker_name, ''),
        'has_bank_account', v_has_complete_bank,
        'is_self_owned', v_is_self_owned_bank,
        'payment_version', coalesce(v_pay.payment_version, 1)
      );
    end if;
  end if;

  return pg_catalog.jsonb_build_object(
    'employment_status', v_latest_status,
    'off_leave_date', case
      when v_latest_status = 'OFF' and v_latest_leave_date is not null
        then pg_catalog.to_char(v_latest_leave_date, 'YYYY-MM-DD')
      else null
    end,
    'off_days_since_leave', v_off_days,
    'is_recent_off_eligible', v_is_recent_off_eligible,
    'active_on_project_count', v_active_on_project_count,
    'has_duplicate_cccd', v_in_duplicate_cccd_group,
    'is_vendor_recruited', v_is_vendor_recruited,
    'provider_type', coalesce(v_recruiter_info->>'provider_type', 'hrp'),
    'recruiter_display_name', coalesce(v_recruiter_info->>'recruiter_display_name', 'Chưa cập nhật'),
    'recruiter_code', v_recruiter_info->'recruiter_code',
    'is_eligible', v_is_eligible,
    'ineligible_reasons', v_reasons,
    'bank_transfer_eligible', v_bank_transfer_eligible,
    'bank_ineligible_reason', v_bank_ineligible_reason,
    'bank_account', v_bank_json,
    'is_borrowed_id', coalesce(v_entry.is_borrowed_id, false),
    'borrowed_holder_full_name', case when coalesce(v_entry.is_borrowed_id, false) then v_entry.borrowed_holder_full_name else null end,
    'borrowed_holder_cccd_masked', case
      when coalesce(v_entry.is_borrowed_id, false) then public.direct_entry__internal_mask_borrowed_cccd(v_entry.borrowed_holder_cccd_normalized)
      else null
    end
  );
end;
$function$;

revoke all on function public.salary_advance__internal_evaluate_worker(uuid)
  from public, anon, authenticated, service_role;

-- Patch `salary_advance_create_request` and `salary_advance_transition_request` in-place
-- to honor `is_recent_off_eligible` (OFF <= 31 days).
do $patch_salary_advance_recent_off_guards$
declare
  v_sig regprocedure;
  v_before_owner oid;
  v_before_acl aclitem[];
  v_before_secdef boolean;
  v_before_config text[];
  v_source text;
  v_definition text;
  v_next text;
  v_old text := $old$  if coalesce(v_worker_eval->>'employment_status', 'UNCONFIRMED') <> 'ON' then$old$;
  v_new text := $new$  if coalesce(v_worker_eval->>'employment_status', 'UNCONFIRMED') <> 'ON'
     and not coalesce((v_worker_eval->>'is_recent_off_eligible')::boolean, false) then$new$;
begin
  foreach v_sig in array array[
    'public.salary_advance_create_request(uuid,uuid,text,uuid,text,text,text,text,text)'::regprocedure,
    'public.salary_advance_transition_request(uuid,uuid,uuid,text,integer,text,text,text)'::regprocedure
  ] loop
    select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
      into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
      from pg_catalog.pg_proc p
     where p.oid = v_sig;

    v_next := replace(v_source, E'\r\n', E'\n');

    if position('is_recent_off_eligible' in v_next) = 0 then
      if position(v_old in v_next) = 0 then
        raise exception 'is_recent_off_eligible patch drift in %', v_sig
          using errcode = '55000';
      end if;
      v_next := replace(v_next, v_old, v_new);
      execute replace(replace(v_definition, E'\r\n', E'\n'), replace(v_source, E'\r\n', E'\n'), v_next);
    end if;

    if not exists (
      select 1
        from pg_catalog.pg_proc p
       where p.oid = v_sig
         and p.proowner = v_before_owner
         and p.proacl is not distinct from v_before_acl
         and p.prosecdef is not distinct from v_before_secdef
         and p.proconfig is not distinct from v_before_config
    ) then
      raise exception 'patch changed security metadata on %', v_sig
        using errcode = '55000';
    end if;
  end loop;
end;
$patch_salary_advance_recent_off_guards$;

-- Patch `salary_advance_list_project_workers` and `salary_advance__internal_project_request_summary`
-- in-place to expose `off_leave_date`, `off_days_since_leave`, and `is_recent_off_eligible`.
do $patch_salary_advance_recent_off_projections$
declare
  v_sig regprocedure;
  v_before_owner oid;
  v_before_acl aclitem[];
  v_before_secdef boolean;
  v_before_config text[];
  v_source text;
  v_definition text;
  v_next text;
  v_old_picker text := $old$               'employment_status', t.eval->>'employment_status',$old$;
  v_new_picker text := $new$               'employment_status', t.eval->>'employment_status',
               'off_leave_date', t.eval->>'off_leave_date',
               'off_days_since_leave', case
                 when t.eval->>'off_days_since_leave' is not null then (t.eval->>'off_days_since_leave')::integer
                 else null
               end,
               'is_recent_off_eligible', coalesce((t.eval->>'is_recent_off_eligible')::boolean, false),$new$;
  v_old_summary text := $old$      'employment_status', v_worker_eval->>'employment_status',$old$;
  v_new_summary text := $new$      'employment_status', v_worker_eval->>'employment_status',
      'off_leave_date', v_worker_eval->>'off_leave_date',
      'off_days_since_leave', case
        when v_worker_eval->>'off_days_since_leave' is not null then (v_worker_eval->>'off_days_since_leave')::integer
        else null
      end,
      'is_recent_off_eligible', coalesce((v_worker_eval->>'is_recent_off_eligible')::boolean, false),$new$;
begin
  -- 1. salary_advance_list_project_workers
  v_sig := 'public.salary_advance_list_project_workers(uuid,uuid,text,text,text,integer)'::regprocedure;
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_sig;

  v_next := replace(v_source, E'\r\n', E'\n');
  if position('''is_recent_off_eligible''' in v_next) = 0 then
    if position(v_old_picker in v_next) = 0 then
      raise exception 'is_recent_off_eligible projection patch drift in salary_advance_list_project_workers'
        using errcode = '55000';
    end if;
    v_next := replace(v_next, v_old_picker, v_new_picker);
    execute replace(replace(v_definition, E'\r\n', E'\n'), replace(v_source, E'\r\n', E'\n'), v_next);
  end if;

  if not exists (
    select 1 from pg_catalog.pg_proc p
     where p.oid = v_sig
       and p.proowner = v_before_owner
       and p.proacl is not distinct from v_before_acl
       and p.prosecdef is not distinct from v_before_secdef
       and p.proconfig is not distinct from v_before_config
  ) then
    raise exception 'patch changed security metadata on salary_advance_list_project_workers'
      using errcode = '55000';
  end if;

  -- 2. salary_advance__internal_project_request_summary
  v_sig := 'public.salary_advance__internal_project_request_summary(public.salary_advance_requests,jsonb,uuid)'::regprocedure;
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_sig;

  v_next := replace(v_source, E'\r\n', E'\n');
  if position('''is_recent_off_eligible''' in v_next) = 0 then
    if position(v_old_summary in v_next) = 0 then
      raise exception 'is_recent_off_eligible projection patch drift in salary_advance__internal_project_request_summary'
        using errcode = '55000';
    end if;
    v_next := replace(v_next, v_old_summary, v_new_summary);
    execute replace(replace(v_definition, E'\r\n', E'\n'), replace(v_source, E'\r\n', E'\n'), v_next);
  end if;

  if not exists (
    select 1 from pg_catalog.pg_proc p
     where p.oid = v_sig
       and p.proowner = v_before_owner
       and p.proacl is not distinct from v_before_acl
       and p.prosecdef is not distinct from v_before_secdef
       and p.proconfig is not distinct from v_before_config
  ) then
    raise exception 'patch changed security metadata on salary_advance__internal_project_request_summary'
      using errcode = '55000';
  end if;
end;
$patch_salary_advance_recent_off_projections$;

-- Align owner of replaced `salary_advance__internal_evaluate_worker`.
do $align_evaluate_worker_owner$
declare
  v_base_owner_oid oid;
  v_base_owner name;
  v_proc_owner_oid oid;
  v_fn pg_catalog.regprocedure := 'public.salary_advance__internal_evaluate_worker(uuid)'::regprocedure;
begin
  select c.relowner, r.rolname
    into v_base_owner_oid, v_base_owner
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entries'::pg_catalog.regclass;

  select p.proowner into v_proc_owner_oid from pg_catalog.pg_proc p where p.oid = v_fn;
  if v_proc_owner_oid is distinct from v_base_owner_oid
     and pg_catalog.pg_has_role(current_user, v_base_owner_oid, 'SET') then
    execute pg_catalog.format('alter function %s owner to %I', v_fn, v_base_owner);
  end if;
end;
$align_evaluate_worker_owner$;

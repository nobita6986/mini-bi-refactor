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
  v_old_actions text := $old$'allowed_actions', jsonb_build_object('direct_edit', v_can_direct_edit),$old$;
  v_new_actions text := $new$'allowed_actions', jsonb_build_object(
      'direct_edit', v_can_direct_edit,
      'admin_delete_episode', (
        v_sub_state = 'SUBMITTED'
        and v_entry.voided_at is null
        and v_entry.deleted_at is null
        and (
          v_is_full_admin
          or public.direct_entry__internal_is_admin_or_bod(p_app_user_id)
        )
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

  if position('''admin_delete_episode''' in v_next) = 0 then
    if position(v_old_actions in v_next) = 0 then
      raise exception 'admin_delete_episode patch drift in direct_entry_read_projection'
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

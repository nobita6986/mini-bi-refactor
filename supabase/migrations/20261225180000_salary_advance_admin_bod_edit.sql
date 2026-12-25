-- =============================================================================
-- Migration #391: Salary Advance Admin/BoD Edit Capability (Payment Method
--                 CASH <-> BANK_TRANSFER, Bank Destination Override, Amount,
--                 Content & Mandatory Audit Trail)
--
-- Scope:
--   1. Extend `salary_advance_events_type_chk` with `'REQUEST_ADMIN_EDITED'`,
--      `salary_advance_events_actor_role_chk` with `'ADMIN_BOD'`, and
--      `salary_advance_idempotency_action_chk` with `'ADMIN_EDIT_REQUEST'`.
--   2. Patch `public.salary_advance__internal_request_access` in-place to
--      expose top-level `can_admin_edit` for Full Admin / BoD (`is_supervisory_viewer`)
--      on non-finalized requests (`request_state in ('OPEN', 'NEEDS_INFO', 'APPROVED')`
--      and `evidence_review_state <> 'REVIEWED'`), preserving `allowed_actions`
--      exact 9 keys for mobile/legacy compatibility.
--   3. Patch `public.salary_advance__internal_project_request_summary` in-place
--      to expose `can_admin_edit`.
--   4. Create `public.salary_advance_admin_edit_request` RPC (Full Admin / BoD
--      only, OCC version locked, idempotent, PT409 on conflict, zero 40001).
-- =============================================================================

-- 1. Extend event type, actor role, and idempotency action check constraints
alter table public.salary_advance_events
  drop constraint if exists salary_advance_events_type_chk;

alter table public.salary_advance_events
  add constraint salary_advance_events_type_chk
    check (
      event_type in (
        'REQUEST_CREATED',
        'MESSAGE_POSTED',
        'INFO_REQUESTED',
        'INFO_PROVIDED',
        'REQUEST_APPROVED',
        'REQUEST_REJECTED',
        'REQUEST_WITHDRAWN',
        'HANDLED_EXTERNALLY_MARKED',
        'DISBURSEMENT_CONFIRMED',
        'REQUEST_ADMIN_EDITED',
        'EVIDENCE_UPLOADED',
        'EVIDENCE_REVIEWED',
        'EVIDENCE_RETAKE_REQUESTED'
      )
    );

alter table public.salary_advance_events
  drop constraint if exists salary_advance_events_actor_role_chk;

alter table public.salary_advance_events
  add constraint salary_advance_events_actor_role_chk
    check (
      actor_role in ('PROJECT_MANAGER', 'PROJECT_ACCOUNTANT', 'ADMIN_BOD')
    );

alter table public.salary_advance_idempotency
  drop constraint if exists salary_advance_idempotency_action_chk;

alter table public.salary_advance_idempotency
  add constraint salary_advance_idempotency_action_chk
    check (
      action in (
        'CREATE_REQUEST',
        'POST_MESSAGE',
        'REQUEST_INFO',
        'PROVIDE_INFO',
        'APPROVE_REQUEST',
        'REJECT_REQUEST',
        'WITHDRAW_REQUEST',
        'MARK_HANDLED_EXTERNALLY',
        'CONFIRM_DISBURSED',
        'ADMIN_EDIT_REQUEST',
        'RESERVE_EVIDENCE',
        'FINALIZE_EVIDENCE',
        'REVIEW_EVIDENCE'
      )
    );

-- 2. Patch `salary_advance__internal_request_access` in-place for `can_admin_edit`
do $patch_sa_request_access_admin_edit$
declare
  v_sig regprocedure :=
    'public.salary_advance__internal_request_access(jsonb,uuid,public.salary_advance_requests)'::regprocedure;
  v_before_owner oid;
  v_before_acl aclitem[];
  v_before_secdef boolean;
  v_before_config text[];
  v_source text;
  v_definition text;
  v_next text;
  v_old text := $old$    'is_supervisory_viewer', v_is_supervisory,$old$;
  v_new text := $new$    'is_supervisory_viewer', v_is_supervisory,
    'can_admin_edit', (
      v_is_supervisory
      and p_req.request_state in ('OPEN', 'NEEDS_INFO', 'APPROVED')
      and p_req.evidence_review_state <> 'REVIEWED'
    ),$new$;
begin
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_sig;

  v_next := replace(v_source, E'\r\n', E'\n');
  if position('''can_admin_edit''' in v_next) = 0 then
    if position(v_old in v_next) = 0 then
      raise exception 'can_admin_edit patch drift in salary_advance__internal_request_access'
        using errcode = '55000';
    end if;
    v_next := replace(v_next, v_old, v_new);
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
    raise exception 'patch changed security metadata on salary_advance__internal_request_access'
      using errcode = '55000';
  end if;
end;
$patch_sa_request_access_admin_edit$;

-- 3. Patch `salary_advance__internal_project_request_summary` in-place for `can_admin_edit`
do $patch_sa_project_summary_admin_edit$
declare
  v_sig regprocedure :=
    'public.salary_advance__internal_project_request_summary(public.salary_advance_requests,jsonb,uuid)'::regprocedure;
  v_before_owner oid;
  v_before_acl aclitem[];
  v_before_secdef boolean;
  v_before_config text[];
  v_source text;
  v_definition text;
  v_next text;
  v_old text := $old$    'can_confirm_disbursed', coalesce((v_access->>'can_confirm_disbursed')::boolean, false),$old$;
  v_new text := $new$    'can_confirm_disbursed', coalesce((v_access->>'can_confirm_disbursed')::boolean, false),
    'can_admin_edit', coalesce((v_access->>'can_admin_edit')::boolean, false),$new$;
begin
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_sig;

  v_next := replace(v_source, E'\r\n', E'\n');
  if position('''can_admin_edit''' in v_next) = 0 then
    if position(v_old in v_next) = 0 then
      raise exception 'can_admin_edit patch drift in salary_advance__internal_project_request_summary'
        using errcode = '55000';
    end if;
    v_next := replace(v_next, v_old, v_new);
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
$patch_sa_project_summary_admin_edit$;

-- 4. Create `public.salary_advance_admin_edit_request` RPC (Full Admin / BoD only)
create or replace function public.salary_advance_admin_edit_request(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_request_id uuid,
  p_expected_version integer,
  p_payment_method text,
  p_requested_amount_vnd text,
  p_initial_content text,
  p_edit_reason text,
  p_bank_institution_name text default null,
  p_bank_account_number text default null,
  p_bank_account_holder_name text default null,
  p_idempotency_key text default null,
  p_request_fingerprint text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth jsonb;
  v_idem_key text;
  v_fingerprint text;
  v_existing_idem public.salary_advance_idempotency%rowtype;
  v_payment_method text;
  v_amount bigint;
  v_content text;
  v_reason text;
  v_bank_inst text;
  v_bank_acc text;
  v_bank_holder text;
  v_bank_acc_masked text;
  v_bank_norm_holder text;
  v_req_project_id text;
  v_req public.salary_advance_requests%rowtype;
  v_worker_eval jsonb;
  v_destination_snapshot jsonb := null;
  v_now timestamptz := now();
  v_next_seq integer;
  v_changes text[] := array[]::text[];
  v_audit_text text;
  v_detail jsonb;
begin
  v_auth := public.salary_advance__internal_resolve_authority(p_auth_subject, p_app_user_id);

  if not coalesce((v_auth->>'is_supervisory_viewer')::boolean, false) then
    raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
      using errcode = '42501';
  end if;

  if p_request_id is null
     or p_expected_version is null
     or p_expected_version < 1 then
    raise exception 'SALARY_ADVANCE_REQUEST_INVALID'
      using errcode = '22023';
  end if;

  v_payment_method := pg_catalog.upper(pg_catalog.btrim(coalesce(p_payment_method, '')));
  if v_payment_method not in ('CASH', 'BANK_TRANSFER') then
    raise exception 'SALARY_ADVANCE_PAYMENT_METHOD_INVALID'
      using errcode = '22023';
  end if;

  v_amount := public.salary_advance__internal_parse_positive_amount(p_requested_amount_vnd);
  v_content := public.salary_advance__internal_validate_text(
    p_initial_content,
    1,
    2000,
    false,
    'SALARY_ADVANCE_CONTENT_INVALID'
  );
  v_reason := public.salary_advance__internal_validate_text(
    p_edit_reason,
    1,
    1000,
    false,
    'SALARY_ADVANCE_REASON_REQUIRED'
  );

  v_idem_key := public.salary_advance__internal_validate_text(
    p_idempotency_key,
    8,
    128,
    false,
    'SALARY_ADVANCE_IDEMPOTENCY_INVALID'
  );
  v_fingerprint := public.salary_advance__internal_validate_text(
    p_request_fingerprint,
    16,
    512,
    false,
    'SALARY_ADVANCE_IDEMPOTENCY_INVALID'
  );

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('sal_adv_idem:' || p_app_user_id::text || ':' || v_idem_key, 0)
  );

  select i.*
    into v_existing_idem
    from public.salary_advance_idempotency i
   where i.actor_user_id = p_app_user_id
     and i.idempotency_key = v_idem_key;

  if found then
    if v_existing_idem.action <> 'ADMIN_EDIT_REQUEST'
       or v_existing_idem.request_fingerprint <> v_fingerprint then
      raise exception 'SALARY_ADVANCE_IDEMPOTENCY_CONFLICT'
        using errcode = '23505';
    end if;
    return v_existing_idem.result_payload || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  select r.project_id
    into v_req_project_id
    from public.salary_advance_requests r
   where r.request_id = p_request_id;

  if not found then
    raise exception 'SALARY_ADVANCE_REQUEST_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  perform 1 from public.direct_entry_projects p where p.project_id = v_req_project_id for share;
  perform pg_catalog.pg_advisory_xact_lock_shared(pg_catalog.hashtextextended('vfin_project:' || v_req_project_id, 0));
  perform 1 from public.direct_entry_app_users u where u.app_user_id = p_app_user_id for share;

  select r.*
    into v_req
    from public.salary_advance_requests r
   where r.request_id = p_request_id
   for update;

  if not found then
    raise exception 'SALARY_ADVANCE_REQUEST_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  -- Re-verify Admin/BoD authority under lock
  v_auth := public.salary_advance__internal_resolve_authority(p_auth_subject, p_app_user_id);
  if not coalesce((v_auth->>'is_supervisory_viewer')::boolean, false) then
    raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
      using errcode = '42501';
  end if;

  if v_req.request_state not in ('OPEN', 'NEEDS_INFO', 'APPROVED')
     or v_req.evidence_review_state = 'REVIEWED' then
    raise exception 'SALARY_ADVANCE_STATE_CONFLICT'
      using errcode = 'PT409';
  end if;

  if v_req.version <> p_expected_version then
    raise exception 'SALARY_ADVANCE_VERSION_CONFLICT'
      using errcode = 'PT409';
  end if;

  -- Resolve destination snapshot according to target payment method
  if v_payment_method = 'CASH' then
    v_destination_snapshot := null;
  else
    v_bank_inst := public.salary_advance__internal_validate_text(
      p_bank_institution_name,
      1,
      160,
      true,
      'SALARY_ADVANCE_CONTENT_INVALID'
    );
    v_bank_acc := public.salary_advance__internal_validate_text(
      p_bank_account_number,
      1,
      64,
      true,
      'SALARY_ADVANCE_CONTENT_INVALID'
    );
    v_bank_holder := public.salary_advance__internal_validate_text(
      p_bank_account_holder_name,
      1,
      160,
      true,
      'SALARY_ADVANCE_CONTENT_INVALID'
    );

    if v_bank_inst is not null or v_bank_acc is not null or v_bank_holder is not null then
      if v_bank_inst is null or v_bank_acc is null or v_bank_holder is null then
        raise exception 'SALARY_ADVANCE_BANK_ACCOUNT_MISSING'
          using errcode = 'PT409';
      end if;

      v_bank_acc_masked := case
        when pg_catalog.char_length(v_bank_acc) <= 4 then v_bank_acc
        else pg_catalog.repeat('*', pg_catalog.char_length(v_bank_acc) - 4)
             || pg_catalog.right(v_bank_acc, 4)
      end;
      v_bank_norm_holder := coalesce(
        nullif(public.salary_advance__internal_normalize_person_name(v_bank_holder), ''),
        pg_catalog.upper(v_bank_holder)
      );

      v_destination_snapshot := pg_catalog.jsonb_build_object(
        'bank_id', null,
        'institution_name', v_bank_inst,
        'account_number', v_bank_acc,
        'account_number_masked', v_bank_acc_masked,
        'account_holder_name', v_bank_holder,
        'normalized_holder_name', v_bank_norm_holder,
        'payment_version', 0,
        'source', 'ADMIN_OVERRIDE',
        'captured_at', pg_catalog.to_char(v_now at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      );
    elsif v_req.payment_destination_snapshot is not null then
      v_destination_snapshot := v_req.payment_destination_snapshot;
    else
      v_worker_eval := public.salary_advance__internal_evaluate_worker(v_req.worker_entry_id);
      if not coalesce((v_worker_eval->'bank_account'->>'has_bank_account')::boolean, false)
         or nullif(pg_catalog.btrim(coalesce(v_worker_eval->'bank_account'->>'account_number', '')), '') is null
         or nullif(pg_catalog.btrim(coalesce(v_worker_eval->'bank_account'->>'account_holder_name', '')), '') is null then
        raise exception 'SALARY_ADVANCE_BANK_ACCOUNT_MISSING'
          using errcode = 'PT409';
      end if;

      v_destination_snapshot := pg_catalog.jsonb_build_object(
        'bank_id', v_worker_eval->'bank_account'->'bank_id',
        'institution_name', coalesce(
          nullif(pg_catalog.btrim(coalesce(v_worker_eval->'bank_account'->>'institution_name', '')), ''),
          public.direct_entry_vietqr_bank_display_name(v_worker_eval->'bank_account'->>'bank_id'),
          nullif(pg_catalog.btrim(coalesce(v_worker_eval->'bank_account'->>'bank_id', '')), ''),
          'Ngân hàng (đã cung cấp STK)'
        ),
        'account_number', v_worker_eval->'bank_account'->>'account_number',
        'account_number_masked', v_worker_eval->'bank_account'->>'account_number_masked',
        'account_holder_name', v_worker_eval->'bank_account'->>'account_holder_name',
        'normalized_holder_name', coalesce(
          nullif(pg_catalog.btrim(coalesce(v_worker_eval->'bank_account'->>'normalized_holder_name', '')), ''),
          pg_catalog.upper(v_worker_eval->'bank_account'->>'account_holder_name')
        ),
        'payment_version', coalesce((v_worker_eval->'bank_account'->>'payment_version')::integer, 1),
        'source', 'ADMIN_SWITCH_WORKER_PROFILE',
        'captured_at', pg_catalog.to_char(v_now at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      );
    end if;
  end if;

  -- Build concise Vietnamese audit summary
  if coalesce(v_req.payment_method, 'CASH') <> v_payment_method then
    v_changes := pg_catalog.array_append(
      v_changes,
      'Phương thức: '
      || case when coalesce(v_req.payment_method, 'CASH') = 'BANK_TRANSFER' then 'Chuyển khoản' else 'Tiền mặt' end
      || ' -> '
      || case when v_payment_method = 'BANK_TRANSFER' then 'Chuyển khoản' else 'Tiền mặt' end
    );
  end if;

  if v_payment_method = 'BANK_TRANSFER'
     and v_destination_snapshot is distinct from v_req.payment_destination_snapshot then
    v_changes := pg_catalog.array_append(
      v_changes,
      'TK nhận: '
      || coalesce(v_destination_snapshot->>'institution_name', '')
      || ' · '
      || coalesce(v_destination_snapshot->>'account_number', '')
      || ' · '
      || coalesce(v_destination_snapshot->>'account_holder_name', '')
    );
  end if;

  if v_req.requested_amount_vnd <> v_amount then
    v_changes := pg_catalog.array_append(
      v_changes,
      'Số tiền: ' || v_req.requested_amount_vnd::text || ' -> ' || v_amount::text || ' VND'
    );
  end if;

  if v_req.initial_content <> v_content then
    v_changes := pg_catalog.array_append(v_changes, 'Nội dung đề nghị đã cập nhật');
  end if;

  if coalesce(pg_catalog.array_length(v_changes, 1), 0) = 0 then
    v_changes := pg_catalog.array_append(v_changes, 'Xác nhận/cập nhật thông tin phiếu');
  end if;

  v_audit_text := pg_catalog.left(
    pg_catalog.array_to_string(v_changes, ' | ') || ' | Lý do: ' || v_reason,
    2000
  );

  perform pg_catalog.set_config('salary_advance.write_marker', 'on', true);

  update public.salary_advance_requests
     set payment_method = v_payment_method,
         payment_destination_snapshot = v_destination_snapshot,
         requested_amount_vnd = v_amount,
         initial_content = v_content,
         version = version + 1,
         last_activity_at = v_now,
         last_actor_user_id = p_app_user_id,
         updated_at = v_now
   where request_id = p_request_id
   returning * into v_req;

  select coalesce(max(e.event_seq), 0) + 1
    into v_next_seq
    from public.salary_advance_events e
   where e.request_id = p_request_id;

  insert into public.salary_advance_events (
    request_id,
    event_seq,
    event_type,
    actor_user_id,
    actor_role,
    from_request_state,
    to_request_state,
    from_evidence_review_state,
    to_evidence_review_state,
    message_text,
    created_at
  ) values (
    p_request_id,
    v_next_seq,
    'REQUEST_ADMIN_EDITED',
    p_app_user_id,
    'ADMIN_BOD',
    v_req.request_state,
    v_req.request_state,
    v_req.evidence_review_state,
    v_req.evidence_review_state,
    v_audit_text,
    v_now
  );

  v_detail := public.salary_advance__internal_build_request_detail(
    v_req,
    v_auth,
    p_app_user_id
  );

  insert into public.salary_advance_idempotency (
    actor_user_id,
    idempotency_key,
    action,
    request_fingerprint,
    request_id,
    result_payload,
    created_at
  ) values (
    p_app_user_id,
    v_idem_key,
    'ADMIN_EDIT_REQUEST',
    v_fingerprint,
    p_request_id,
    v_detail,
    v_now
  );

  return v_detail || pg_catalog.jsonb_build_object('replayed', false);
end;
$function$;

revoke all on function public.salary_advance_admin_edit_request(
  uuid, uuid, uuid, integer, text, text, text, text, text, text, text, text, text
) from public, anon, authenticated;

grant execute on function public.salary_advance_admin_edit_request(
  uuid, uuid, uuid, integer, text, text, text, text, text, text, text, text, text
) to service_role;

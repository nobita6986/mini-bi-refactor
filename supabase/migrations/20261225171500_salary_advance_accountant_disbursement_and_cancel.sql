-- =============================================================================
-- Migration #389: Salary Advance Accountant Disbursement Confirmation
--                 (Optional Bill Upload) & Post-Approval Cancellation (Reject)
--
-- Scope:
--   1. Add additive disbursement metadata columns to `public.salary_advance_requests`:
--      - `disbursed_at timestamptz`
--      - `disbursed_by_user_id uuid references public.direct_entry_app_users(app_user_id)`
--      - `disbursed_note text`
--   2. Extend `salary_advance_events_type_chk` with `'DISBURSEMENT_CONFIRMED'`
--      and `salary_advance_idempotency_action_chk` with `'CONFIRM_DISBURSED'`.
--   3. Patch `public.salary_advance__internal_request_access` in-place:
--      - Keep `allowed_actions` exact 9 keys intact for mobile/test compatibility.
--      - Allow Project Accountant to upload `BANK_TRANSFER` bills (`can_upload_evidence`,
--        100% optional) alongside PM.
--      - Allow Project Accountant to `REJECT` an `APPROVED` request if it has not yet
--        been disbursed, reviewed, or given evidence (`can_reject`).
--      - Expose top-level `can_confirm_disbursed` for Project Accountant on `APPROVED`
--        requests not yet disbursed/reviewed (no bill required!).
--   4. Patch `public.salary_advance__internal_project_request_summary` in-place to
--      expose `can_confirm_disbursed`, `disbursed_by_user_id`,
--      `disbursed_by_display_name`, `disbursed_at`, `disbursed_note`.
--   5. Patch `public.salary_advance_transition_request` in-place to support
--      `CONFIRM_DISBURSED` (optional note, no bill required) and `REJECT` on
--      undisbursed `APPROVED` requests without evidence.
--   6. Patch `salary_advance_reserve_evidence`, `salary_advance_get_evidence_finalize_context`,
--      `salary_advance_finalize_evidence`, and `salary_advance_review_evidence` in-place
--      so Project Accountant can optionally upload `BANK_TRANSFER` bills directly and
--      evidence approval/accountant upload also records `disbursed_at` / `disbursed_by_user_id`.
-- =============================================================================

-- 1. Additive disbursement columns on `salary_advance_requests`
alter table public.salary_advance_requests
  add column if not exists disbursed_at timestamptz,
  add column if not exists disbursed_by_user_id uuid references public.direct_entry_app_users(app_user_id) on delete restrict,
  add column if not exists disbursed_note text;

do $add_disbursed_note_chk$
begin
  if not exists (
    select 1
      from pg_catalog.pg_constraint
     where conrelid = 'public.salary_advance_requests'::regclass
       and conname = 'salary_advance_requests_disbursed_note_chk'
  ) then
    alter table public.salary_advance_requests
      add constraint salary_advance_requests_disbursed_note_chk
        check (
          disbursed_note is null
          or (
            pg_catalog.char_length(pg_catalog.btrim(disbursed_note)) >= 1
            and pg_catalog.char_length(pg_catalog.btrim(disbursed_note)) <= 1000
            and disbursed_note !~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
          )
        );
  end if;
end;
$add_disbursed_note_chk$;

-- 2. Extend event type and idempotency action check constraints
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
        'EVIDENCE_UPLOADED',
        'EVIDENCE_REVIEWED',
        'EVIDENCE_RETAKE_REQUESTED'
      )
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
        'RESERVE_EVIDENCE',
        'FINALIZE_EVIDENCE',
        'REVIEW_EVIDENCE'
      )
    );

-- 3. Patch `salary_advance__internal_request_access` in-place
do $patch_sa_request_access_disburse$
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
  v_old_top text := $old$    'is_supervisory_viewer', v_is_supervisory,$old$;
  v_new_top text := $new$    'is_supervisory_viewer', v_is_supervisory,
    'can_confirm_disbursed', (
      v_can_act_as_accountant
      and p_req.request_state = 'APPROVED'
      and p_req.disbursed_at is null
      and p_req.evidence_review_state <> 'REVIEWED'
    ),$new$;
  v_old_upload text := $old$      'can_upload_evidence', (
        v_is_creator_pm
        and p_req.request_state = 'APPROVED'
        and p_req.evidence_review_state in ('NOT_UPLOADED', 'RETAKE_REQUIRED', 'PENDING_REVIEW')
      ),$old$;
  v_new_upload text := $new$      'can_upload_evidence', (
        (
          v_is_creator_pm
          or (
            v_can_act_as_accountant
            and coalesce(p_req.payment_method, 'CASH') = 'BANK_TRANSFER'
          )
        )
        and p_req.request_state = 'APPROVED'
        and p_req.evidence_review_state in ('NOT_UPLOADED', 'RETAKE_REQUIRED', 'PENDING_REVIEW')
      ),$new$;
  v_old_reject text := $old$      'can_reject', (
        v_can_act_as_accountant
        and p_req.request_state in ('OPEN', 'NEEDS_INFO')
      ),$old$;
  v_new_reject text := $new$      'can_reject', (
        v_can_act_as_accountant
        and (
          p_req.request_state in ('OPEN', 'NEEDS_INFO')
          or (
            p_req.request_state = 'APPROVED'
            and p_req.disbursed_at is null
            and p_req.evidence_review_state <> 'REVIEWED'
            and coalesce(p_req.current_evidence_version, 0) = 0
          )
        )
      ),$new$;
begin
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_sig;

  v_next := replace(v_source, E'\r\n', E'\n');

  if position('''can_confirm_disbursed''' in v_next) = 0 then
    if position(v_old_top in v_next) = 0 then
      raise exception 'can_confirm_disbursed patch drift in salary_advance__internal_request_access'
        using errcode = '55000';
    end if;
    v_next := replace(v_next, v_old_top, v_new_top);
  end if;

  if position('v_can_act_as_accountant' || E'\n            and coalesce(p_req.payment_method' in v_next) = 0 then
    if position(v_old_upload in v_next) = 0 then
      raise exception 'can_upload_evidence patch drift in salary_advance__internal_request_access'
        using errcode = '55000';
    end if;
    v_next := replace(v_next, v_old_upload, v_new_upload);
  end if;

  if position('p_req.disbursed_at is null' || E'\n            and p_req.evidence_review_state <> ''REVIEWED''' in v_next) = 0 then
    if position(v_old_reject in v_next) = 0 then
      raise exception 'can_reject patch drift in salary_advance__internal_request_access'
        using errcode = '55000';
    end if;
    v_next := replace(v_next, v_old_reject, v_new_reject);
  end if;

  if v_next <> replace(v_source, E'\r\n', E'\n') then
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
$patch_sa_request_access_disburse$;

-- 4. Patch `salary_advance__internal_project_request_summary` in-place
do $patch_sa_project_summary_disburse$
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
  v_old text := $old$    'allowed_actions', v_access->'allowed_actions',$old$;
  v_new text := $new$    'can_confirm_disbursed', coalesce((v_access->>'can_confirm_disbursed')::boolean, false),
    'disbursed_by_user_id', p_req.disbursed_by_user_id,
    'disbursed_by_display_name', case
      when p_req.disbursed_by_user_id is not null
        then public.salary_advance__internal_actor_display_name(p_req.disbursed_by_user_id)
      else null
    end,
    'disbursed_at', case
      when p_req.disbursed_at is not null
        then pg_catalog.to_char(p_req.disbursed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      else null
    end,
    'disbursed_note', p_req.disbursed_note,
    'allowed_actions', v_access->'allowed_actions',$new$;
begin
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_sig;

  v_next := replace(v_source, E'\r\n', E'\n');
  if position('''disbursed_at''' in v_next) = 0 then
    if position(v_old in v_next) = 0 then
      raise exception 'disbursed_at patch drift in salary_advance__internal_project_request_summary'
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
$patch_sa_project_summary_disburse$;

-- 5. Patch `salary_advance_transition_request` in-place
do $patch_sa_transition_disburse_and_reject$
declare
  v_sig regprocedure :=
    'public.salary_advance_transition_request(uuid,uuid,uuid,text,integer,text,text,text)'::regprocedure;
  v_before_owner oid;
  v_before_acl aclitem[];
  v_before_secdef boolean;
  v_before_config text[];
  v_source text;
  v_definition text;
  v_next text;
  v_old_allow text := $old$    'WITHDRAW',
    'MARK_HANDLED_EXTERNALLY'
  ) then$old$;
  v_new_allow text := $new$    'WITHDRAW',
    'MARK_HANDLED_EXTERNALLY',
    'CONFIRM_DISBURSED'
  ) then$new$;
  v_old_idem text := $old$    when 'WITHDRAW' then 'WITHDRAW_REQUEST'
    else 'MARK_HANDLED_EXTERNALLY'
  end;$old$;
  v_new_idem text := $new$    when 'WITHDRAW' then 'WITHDRAW_REQUEST'
    when 'CONFIRM_DISBURSED' then 'CONFIRM_DISBURSED'
    else 'MARK_HANDLED_EXTERNALLY'
  end;$new$;
  v_old_role text := $old$  if v_action in ('REQUEST_INFO', 'APPROVE', 'REJECT', 'MARK_HANDLED_EXTERNALLY') then$old$;
  v_new_role text := $new$  if v_action in ('REQUEST_INFO', 'APPROVE', 'REJECT', 'MARK_HANDLED_EXTERNALLY', 'CONFIRM_DISBURSED') then$new$;
  v_old_reject text := $old$  elsif v_action = 'REJECT' then
    if v_from_state not in ('OPEN', 'NEEDS_INFO') then
      raise exception 'SALARY_ADVANCE_STATE_CONFLICT'
        using errcode = 'PT409';
    end if;$old$;
  v_new_reject text := $new$  elsif v_action = 'REJECT' then
    if not (
      v_from_state in ('OPEN', 'NEEDS_INFO')
      or (
        v_from_state = 'APPROVED'
        and v_req.disbursed_at is null
        and v_req.evidence_review_state <> 'REVIEWED'
        and coalesce(v_req.current_evidence_version, 0) = 0
      )
    ) then
      raise exception 'SALARY_ADVANCE_STATE_CONFLICT'
        using errcode = 'PT409';
    end if;$new$;
  v_old_handled text := $old$    v_to_state := 'HANDLED_EXTERNALLY';
    v_event_type := 'HANDLED_EXTERNALLY_MARKED';
  end if;$old$;
  v_new_handled text := $new$    v_to_state := 'HANDLED_EXTERNALLY';
    v_event_type := 'HANDLED_EXTERNALLY_MARKED';

  elsif v_action = 'CONFIRM_DISBURSED' then
    if v_from_state <> 'APPROVED' or v_req.disbursed_at is not null then
      raise exception 'SALARY_ADVANCE_STATE_CONFLICT'
        using errcode = 'PT409';
    end if;
    v_note := public.salary_advance__internal_validate_text(
      p_message_text,
      1,
      1000,
      true,
      'SALARY_ADVANCE_NOTE_INVALID'
    );
    v_to_state := 'APPROVED';
    v_event_type := 'DISBURSEMENT_CONFIRMED';
  end if;$new$;
  v_old_update text := $old$         withdrawn_note = case
           when v_action = 'WITHDRAW' then v_note
           else withdrawn_note
         end,$old$;
  v_new_update text := $new$         withdrawn_note = case
           when v_action = 'WITHDRAW' then v_note
           else withdrawn_note
         end,
         disbursed_by_user_id = case
           when v_action = 'CONFIRM_DISBURSED' then p_app_user_id
           else disbursed_by_user_id
         end,
         disbursed_at = case
           when v_action = 'CONFIRM_DISBURSED' then v_now
           else disbursed_at
         end,
         disbursed_note = case
           when v_action = 'CONFIRM_DISBURSED' then v_note
           else disbursed_note
         end,$new$;
  v_old_clear text := $old$when v_action = 'MARK_HANDLED_EXTERNALLY' then null$old$;
  v_new_clear text := $new$when v_action in ('MARK_HANDLED_EXTERNALLY', 'REJECT') then null$new$;
begin
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_sig;

  v_next := replace(v_source, E'\r\n', E'\n');

  if position('''CONFIRM_DISBURSED''' in v_next) = 0 then
    if position(v_old_allow in v_next) = 0
       or position(v_old_idem in v_next) = 0
       or position(v_old_role in v_next) = 0
       or position(v_old_reject in v_next) = 0
       or position(v_old_handled in v_next) = 0
       or position(v_old_update in v_next) = 0
       or position(v_old_clear in v_next) = 0 then
      raise exception 'CONFIRM_DISBURSED patch drift in salary_advance_transition_request'
        using errcode = '55000';
    end if;

    v_next := replace(v_next, v_old_allow, v_new_allow);
    v_next := replace(v_next, v_old_idem, v_new_idem);
    v_next := replace(v_next, v_old_role, v_new_role);
    v_next := replace(v_next, v_old_reject, v_new_reject);
    v_next := replace(v_next, v_old_handled, v_new_handled);
    v_next := replace(v_next, v_old_update, v_new_update);
    v_next := replace(v_next, v_old_clear, v_new_clear);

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
    raise exception 'patch changed security metadata on salary_advance_transition_request'
      using errcode = '55000';
  end if;
end;
$patch_sa_transition_disburse_and_reject$;

-- 6. Patch evidence upload & review RPCs so Project Accountant can optionally
--    upload BANK_TRANSFER bills directly and review/accountant upload marks `disbursed_at`.
do $patch_sa_evidence_accountant_upload$
declare
  v_sig regprocedure;
  v_before_owner oid;
  v_before_acl aclitem[];
  v_before_secdef boolean;
  v_before_config text[];
  v_source text;
  v_definition text;
  v_next text;
  v_old_guard text := $old$  if not coalesce((v_access->>'is_creator_project_manager')::boolean, false) then
    raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
      using errcode = '42501';
  end if;$old$;
  v_new_guard text := $new$  if not (
       coalesce((v_access->>'is_creator_project_manager')::boolean, false)
       or (
         coalesce((v_access->>'is_assigned_project_accountant')::boolean, false)
         and v_req.created_by_user_id is distinct from p_app_user_id
         and coalesce(v_req.payment_method, 'CASH') = 'BANK_TRANSFER'
       )
     ) then
    raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
      using errcode = '42501';
  end if;$new$;
  v_old_fin_role text := $old$    'EVIDENCE_UPLOADED',
    p_app_user_id,
    'PROJECT_MANAGER',$old$;
  v_new_fin_role text := $new$    'EVIDENCE_UPLOADED',
    p_app_user_id,
    case
      when coalesce((v_access->>'is_creator_project_manager')::boolean, false) then 'PROJECT_MANAGER'
      else 'PROJECT_ACCOUNTANT'
    end,$new$;
  v_old_fin_upd text := $old$         current_evidence_uploaded_by_user_id = p_app_user_id,
         current_evidence_uploaded_at = v_now,$old$;
  v_new_fin_upd text := $new$         current_evidence_uploaded_by_user_id = p_app_user_id,
         current_evidence_uploaded_at = v_now,
         disbursed_by_user_id = case
           when not coalesce((v_access->>'is_creator_project_manager')::boolean, false)
                and disbursed_by_user_id is null
             then p_app_user_id
           else disbursed_by_user_id
         end,
         disbursed_at = case
           when not coalesce((v_access->>'is_creator_project_manager')::boolean, false)
                and disbursed_at is null
             then v_now
           else disbursed_at
         end,$new$;
  v_old_rev_upd text := $old$         evidence_reviewed_by_user_id = p_app_user_id,
         evidence_reviewed_at = v_now,$old$;
  v_new_rev_upd text := $new$         evidence_reviewed_by_user_id = p_app_user_id,
         evidence_reviewed_at = v_now,
         disbursed_by_user_id = case
           when v_decision = 'REVIEWED' and disbursed_by_user_id is null then p_app_user_id
           else disbursed_by_user_id
         end,
         disbursed_at = case
           when v_decision = 'REVIEWED' and disbursed_at is null then v_now
           else disbursed_at
         end,$new$;
begin
  -- A. Reserve, finalize-context, finalize evidence
  foreach v_sig in array array[
    'public.salary_advance_reserve_evidence(uuid,uuid,uuid,integer,text,integer,text,text,text,text)'::regprocedure,
    'public.salary_advance_get_evidence_finalize_context(uuid,uuid,uuid,uuid,integer,text,text)'::regprocedure,
    'public.salary_advance_finalize_evidence(uuid,uuid,uuid,uuid,integer,text,text)'::regprocedure
  ] loop
    select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
      into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
      from pg_catalog.pg_proc p
     where p.oid = v_sig;

    v_next := replace(v_source, E'\r\n', E'\n');
    if position('coalesce(v_req.payment_method, ''CASH'') = ''BANK_TRANSFER''' in v_next) = 0 then
      if position(v_old_guard in v_next) = 0 then
        raise exception 'accountant bank_transfer upload guard patch drift in %', v_sig
          using errcode = '55000';
      end if;
      v_next := replace(v_next, v_old_guard, v_new_guard);
    end if;

    if v_sig = 'public.salary_advance_finalize_evidence(uuid,uuid,uuid,uuid,integer,text,text)'::regprocedure
       and position('disbursed_by_user_id' in v_next) = 0 then
      if position(v_old_fin_role in v_next) = 0 or position(v_old_fin_upd in v_next) = 0 then
        raise exception 'finalize_evidence disburse patch drift' using errcode = '55000';
      end if;
      v_next := replace(v_next, v_old_fin_role, v_new_fin_role);
      v_next := replace(v_next, v_old_fin_upd, v_new_fin_upd);
    end if;

    if v_next <> replace(v_source, E'\r\n', E'\n') then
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
      raise exception 'patch changed security metadata on %', v_sig
        using errcode = '55000';
    end if;
  end loop;

  -- B. Review evidence marks disbursed_at when REVIEWED
  v_sig := 'public.salary_advance_review_evidence(uuid,uuid,uuid,integer,integer,text,uuid,integer,text,text,text)'::regprocedure;
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_sig;

  v_next := replace(v_source, E'\r\n', E'\n');
  if position('disbursed_by_user_id' in v_next) = 0 then
    if position(v_old_rev_upd in v_next) = 0 then
      raise exception 'review_evidence disburse patch drift' using errcode = '55000';
    end if;
    v_next := replace(v_next, v_old_rev_upd, v_new_rev_upd);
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
    raise exception 'patch changed security metadata on salary_advance_review_evidence'
      using errcode = '55000';
  end if;
end;
$patch_sa_evidence_accountant_upload$;

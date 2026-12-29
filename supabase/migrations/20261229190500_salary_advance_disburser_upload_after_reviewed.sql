-- =============================================================================
-- Migration #409: Allow Disbursing Accountant to upload forgotten single bills
--                 even after Project Accountant marked evidence as REVIEWED
--                 (preserving REVIEWED state without wiping review audit fields).
--
-- Scope (in-place patches only, +0 new RPCs; preserves owner/ACL/SECDEF/config):
--   1. `public.salary_advance__internal_request_access`
--      - Keep `v_is_creator_pm` locked after `REVIEWED`.
--      - Allow `v_can_disburse` to upload single bills on any `APPROVED` request,
--        including when `evidence_review_state = 'REVIEWED'`.
--   2. `public.salary_advance_reserve_evidence`,
--      `public.salary_advance_get_evidence_finalize_context`,
--      `public.salary_advance_finalize_evidence`
--      - Permit `v_req.evidence_review_state = 'REVIEWED'` exclusively for
--        non-creator Disbursing Accountant (`can_upload_evidence = true`).
--      - In `salary_advance_finalize_evidence`, preserve `evidence_review_state =
--        'REVIEWED'` and review metadata (`evidence_reviewed_*`,
--        `reviewed_worker_portrait_*`) when uploading into an already-REVIEWED
--        request.
-- =============================================================================

-- 1. Patch `salary_advance__internal_request_access` in-place
do $patch_sa_request_access_upload_after_reviewed$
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
  v_old text := $old$      'can_upload_evidence', (
        (
          v_is_creator_pm
          or (
            v_can_disburse
          )
        )
        and p_req.request_state = 'APPROVED'
        and p_req.evidence_review_state in ('NOT_UPLOADED', 'RETAKE_REQUIRED', 'PENDING_REVIEW')
      ),$old$;
  v_new text := $new$      'can_upload_evidence', (
        p_req.request_state = 'APPROVED'
        and (
          (
            v_is_creator_pm
            and p_req.evidence_review_state in ('NOT_UPLOADED', 'RETAKE_REQUIRED', 'PENDING_REVIEW')
          )
          or v_can_disburse
        )
      ),$new$;
begin
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_sig;

  v_next := replace(v_source, E'\r\n', E'\n');
  if position(v_old in v_next) > 0 then
    v_next := replace(v_next, v_old, v_new);
    execute replace(replace(v_definition, E'\r\n', E'\n'), replace(v_source, E'\r\n', E'\n'), v_next);
  elsif position(v_new in v_next) = 0 then
    raise exception 'disburser post-reviewed upload patch drift in salary_advance__internal_request_access'
      using errcode = '55000';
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
$patch_sa_request_access_upload_after_reviewed$;

-- 2. Patch reserve, finalize-context, and finalize evidence RPCs in-place
do $patch_sa_evidence_rpcs_upload_after_reviewed$
declare
  v_sig regprocedure;
  v_before_owner oid;
  v_before_acl aclitem[];
  v_before_secdef boolean;
  v_before_config text[];
  v_source text;
  v_definition text;
  v_next text;
  v_old_state text := $old$  if v_req.request_state <> 'APPROVED'
     or v_req.evidence_review_state not in ('NOT_UPLOADED', 'RETAKE_REQUIRED', 'PENDING_REVIEW') then
    raise exception 'SALARY_ADVANCE_STATE_CONFLICT'
      using errcode = 'PT409';
  end if;$old$;
  v_new_state text := $new$  if v_req.request_state <> 'APPROVED'
     or (
       v_req.evidence_review_state not in ('NOT_UPLOADED', 'RETAKE_REQUIRED', 'PENDING_REVIEW')
       and not (
         v_req.evidence_review_state = 'REVIEWED'
         and not coalesce((v_access->>'is_creator_project_manager')::boolean, false)
         and coalesce((v_access->'allowed_actions'->>'can_upload_evidence')::boolean, false)
       )
     ) then
    raise exception 'SALARY_ADVANCE_STATE_CONFLICT'
      using errcode = 'PT409';
  end if;$new$;
  v_old_ev_to text := $old$    v_from_ev_state,
    'PENDING_REVIEW',
    v_req.pending_upload_caption_note,$old$;
  v_new_ev_to text := $new$    v_from_ev_state,
    case when v_from_ev_state = 'REVIEWED' then 'REVIEWED' else 'PENDING_REVIEW' end,
    v_req.pending_upload_caption_note,$new$;
  v_old_upd_state text := $old$  update public.salary_advance_requests
     set evidence_review_state = 'PENDING_REVIEW',$old$;
  v_new_upd_state text := $new$  update public.salary_advance_requests
     set evidence_review_state = case when v_from_ev_state = 'REVIEWED' then 'REVIEWED' else 'PENDING_REVIEW' end,$new$;
  v_old_upd_rev text := $old$         evidence_reviewed_by_user_id = null,
         evidence_reviewed_at = null,
         evidence_review_note = null,
         reviewed_worker_portrait_document_id = null,
         reviewed_worker_portrait_version = null,$old$;
  v_new_upd_rev text := $new$         evidence_reviewed_by_user_id = case when v_from_ev_state = 'REVIEWED' then evidence_reviewed_by_user_id else null end,
         evidence_reviewed_at = case when v_from_ev_state = 'REVIEWED' then evidence_reviewed_at else null end,
         evidence_review_note = case when v_from_ev_state = 'REVIEWED' then evidence_review_note else null end,
         reviewed_worker_portrait_document_id = case when v_from_ev_state = 'REVIEWED' then reviewed_worker_portrait_document_id else null end,
         reviewed_worker_portrait_version = case when v_from_ev_state = 'REVIEWED' then reviewed_worker_portrait_version else null end,$new$;
begin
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
    if position(v_old_state in v_next) > 0 then
      v_next := replace(v_next, v_old_state, v_new_state);
    elsif position(v_new_state in v_next) = 0 then
      raise exception 'disburser post-reviewed state guard drift in %', v_sig
        using errcode = '55000';
    end if;

    if v_sig = 'public.salary_advance_finalize_evidence(uuid,uuid,uuid,uuid,integer,text,text)'::regprocedure then
      if position(v_old_ev_to in v_next) > 0 then
        v_next := replace(v_next, v_old_ev_to, v_new_ev_to);
      elsif position(v_new_ev_to in v_next) = 0 then
        raise exception 'disburser post-reviewed event state drift in salary_advance_finalize_evidence'
          using errcode = '55000';
      end if;

      if position(v_old_upd_state in v_next) > 0 then
        v_next := replace(v_next, v_old_upd_state, v_new_upd_state);
      elsif position(v_new_upd_state in v_next) = 0 then
        raise exception 'disburser post-reviewed request state drift in salary_advance_finalize_evidence'
          using errcode = '55000';
      end if;

      if position(v_old_upd_rev in v_next) > 0 then
        v_next := replace(v_next, v_old_upd_rev, v_new_upd_rev);
      elsif position(v_new_upd_rev in v_next) = 0 then
        raise exception 'disburser post-reviewed metadata drift in salary_advance_finalize_evidence'
          using errcode = '55000';
      end if;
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
end;
$patch_sa_evidence_rpcs_upload_after_reviewed$;

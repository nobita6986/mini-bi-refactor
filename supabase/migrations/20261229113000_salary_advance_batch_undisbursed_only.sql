-- =============================================================================
-- Migration #406: Disbursement batches (`Gom chi & Up bill`) only accept
--                 APPROVED requests that have NOT been disbursed yet
--                 (`disbursed_at IS NULL` and `current_evidence_version = 0`).
--
-- Scope (in-place patches only, +0 new RPCs; preserves owner/ACL/SECDEF/config):
--   1. `public.salary_advance__internal_project_request_summary`:
--      Set `can_add_to_disbursement_batch = false` whenever `disbursed_at` is
--      already populated or single-request evidence (`current_evidence_version > 0`)
--      has already been uploaded.
--   2. `public.salary_advance_create_disbursement_batch`:
--      Reject (`SALARY_ADVANCE_STATE_CONFLICT`) any request that is already
--      disbursed (`disbursed_at is not null`) or already has uploaded evidence.
--   3. `public.salary_advance_update_disbursement_batch`:
--      Apply the same guard to newly added requests (`v_added_ids`) when editing
--      an existing batch (requests already belonging to the batch remain valid).
-- =============================================================================

-- 1. Patch `salary_advance__internal_project_request_summary` in-place
do $patch_sa_summary_batch_undisbursed$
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
  v_old text := $old$      and p_req.created_by_user_id is distinct from p_app_user_id
      and p_req.request_state = 'APPROVED'
      and not exists (
        select 1
          from public.salary_advance_disbursement_batch_items sbi
         where sbi.request_id = p_req.request_id
      )$old$;
  v_new text := $new$      and p_req.created_by_user_id is distinct from p_app_user_id
      and p_req.request_state = 'APPROVED'
      and p_req.disbursed_at is null
      and coalesce(p_req.current_evidence_version, 0) = 0
      and not exists (
        select 1
          from public.salary_advance_disbursement_batch_items sbi
         where sbi.request_id = p_req.request_id
      )$new$;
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
    raise exception 'undisbursed batch guard drift in salary_advance__internal_project_request_summary'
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
    raise exception 'patch changed security metadata on salary_advance__internal_project_request_summary'
      using errcode = '55000';
  end if;
end;
$patch_sa_summary_batch_undisbursed$;

-- 2. Patch `salary_advance_create_disbursement_batch` in-place
do $patch_sa_create_batch_undisbursed$
declare
  v_sig regprocedure :=
    'public.salary_advance_create_disbursement_batch(uuid,uuid,uuid,uuid[],text,text,text,text,integer,text,text,text)'::regprocedure;
  v_before_owner oid;
  v_before_acl aclitem[];
  v_before_secdef boolean;
  v_before_config text[];
  v_source text;
  v_definition text;
  v_next text;
  v_old text := $old$    if v_req.request_state <> 'APPROVED' then
      raise exception 'SALARY_ADVANCE_STATE_CONFLICT'
        using errcode = 'PT409';
    end if;$old$;
  v_new text := $new$    if v_req.request_state <> 'APPROVED'
       or v_req.disbursed_at is not null
       or coalesce(v_req.current_evidence_version, 0) > 0 then
      raise exception 'SALARY_ADVANCE_STATE_CONFLICT'
        using errcode = 'PT409';
    end if;$new$;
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
    raise exception 'undisbursed batch guard drift in salary_advance_create_disbursement_batch'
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
    raise exception 'patch changed security metadata on salary_advance_create_disbursement_batch'
      using errcode = '55000';
  end if;
end;
$patch_sa_create_batch_undisbursed$;

-- 3. Patch `salary_advance_update_disbursement_batch` in-place (newly added items only)
do $patch_sa_update_batch_undisbursed$
declare
  v_sig regprocedure :=
    'public.salary_advance_update_disbursement_batch(uuid,uuid,uuid,uuid[],text,text)'::regprocedure;
  v_before_owner oid;
  v_before_acl aclitem[];
  v_before_secdef boolean;
  v_before_config text[];
  v_source text;
  v_definition text;
  v_next text;
  v_old text := $old$        if v_req.request_state <> 'APPROVED' then
          raise exception 'SALARY_ADVANCE_STATE_CONFLICT'
            using errcode = 'PT409';
        end if;$old$;
  v_new text := $new$        if v_req.request_state <> 'APPROVED'
           or v_req.disbursed_at is not null
           or coalesce(v_req.current_evidence_version, 0) > 0 then
          raise exception 'SALARY_ADVANCE_STATE_CONFLICT'
            using errcode = 'PT409';
        end if;$new$;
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
    raise exception 'undisbursed batch guard drift in salary_advance_update_disbursement_batch'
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
    raise exception 'patch changed security metadata on salary_advance_update_disbursement_batch'
      using errcode = '55000';
  end if;
end;
$patch_sa_update_batch_undisbursed$;

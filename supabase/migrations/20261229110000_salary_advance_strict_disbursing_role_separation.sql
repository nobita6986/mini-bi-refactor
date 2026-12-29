-- =============================================================================
-- Migration #405: Strict role separation between Project Accountant and
--                 Disbursing Accountant (`Kế toán chi tiền`).
--
-- Problem addressed:
--   When one or more active Disbursing Accountants are configured in
--   `public.salary_advance_disbursing_accountants` (e.g. sole disbursing
--   accountant), Project Accountants (`is_assigned_project_accountant`) must
--   ONLY approve/reject/request-info/review-evidence — they must NOT be able
--   to confirm disbursement (`CONFIRM_DISBURSED`), upload payment bills/cash
--   vouchers (`BANK_TRANSFER` or `CASH`), or create/modify disbursement batches.
--   (When zero active disbursing accountants are configured, legacy fallback to
--   assigned Project Accountant is preserved for backwards compatibility.)
--
-- Scope (in-place patches only, +0 new RPCs; preserves owner/ACL/SECDEF/config):
--   1. `public.salary_advance__internal_request_access`
--   2. `public.salary_advance_transition_request`
--   3. `public.salary_advance_reserve_evidence`,
--      `public.salary_advance_get_evidence_finalize_context`,
--      `public.salary_advance_finalize_evidence`
--   4. `public.salary_advance__internal_project_request_summary`
--   5. `public.salary_advance__internal_disbursement_batch_access`
--   6. `public.salary_advance_create_disbursement_batch`
-- =============================================================================

-- 1. Patch `salary_advance__internal_request_access` in-place
do $patch_sa_request_access_strict_disburser$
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
  v_old_decl text := $old$  v_is_disbursing boolean := false;
  v_can_act_as_disburser boolean := false;$old$;
  v_new_decl text := $new$  v_is_disbursing boolean := false;
  v_can_act_as_disburser boolean := false;
  v_has_active_disbursers boolean := false;
  v_can_disburse boolean := false;$new$;
  v_old_assign text := $old$  v_can_act_as_disburser := v_is_disbursing and (p_req.created_by_user_id is distinct from p_app_user_id);$old$;
  v_new_assign text := $new$  v_can_act_as_disburser := v_is_disbursing and (p_req.created_by_user_id is distinct from p_app_user_id);
  select exists (
    select 1
      from public.salary_advance_disbursing_accountants da
     where da.revoked_at is null
  ) into v_has_active_disbursers;
  v_can_disburse := v_can_act_as_disburser or (not v_has_active_disbursers and v_can_act_as_accountant);$new$;
  v_old_confirm text := $old$    'can_confirm_disbursed', (
      (v_can_act_as_accountant or v_can_act_as_disburser)
      and p_req.request_state = 'APPROVED'
      and p_req.disbursed_at is null
      and p_req.evidence_review_state <> 'REVIEWED'
    ),$old$;
  v_new_confirm text := $new$    'can_confirm_disbursed', (
      v_can_disburse
      and p_req.request_state = 'APPROVED'
      and p_req.disbursed_at is null
      and p_req.evidence_review_state <> 'REVIEWED'
    ),$new$;
  v_old_upload text := $old$          or (
            v_can_act_as_accountant or v_can_act_as_disburser
          )$old$;
  v_new_upload text := $new$          or (
            v_can_disburse
          )$new$;
begin
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_sig;

  v_next := replace(v_source, E'\r\n', E'\n');
  if position('v_has_active_disbursers' in v_next) = 0 then
    if position(v_old_decl in v_next) = 0
       or position(v_old_assign in v_next) = 0
       or position(v_old_confirm in v_next) = 0
       or position(v_old_upload in v_next) = 0 then
      raise exception 'strict disburser patch drift in salary_advance__internal_request_access'
        using errcode = '55000';
    end if;
    v_next := replace(v_next, v_old_decl, v_new_decl);
    v_next := replace(v_next, v_old_assign, v_new_assign);
    v_next := replace(v_next, v_old_confirm, v_new_confirm);
    v_next := replace(v_next, v_old_upload, v_new_upload);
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
$patch_sa_request_access_strict_disburser$;

-- 2. Patch `salary_advance_transition_request` in-place (CONFIRM_DISBURSED guard)
do $patch_sa_transition_strict_disburser$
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
  v_old_tr text := $old$  if v_action = 'CONFIRM_DISBURSED' then
    if not (
         v_is_acct
         or coalesce((v_access->>'can_act_as_disburser')::boolean, false)
       )
       or v_req.created_by_user_id = p_app_user_id then
      raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
        using errcode = '42501';
    end if;
    v_actor_role := 'PROJECT_ACCOUNTANT';$old$;
  v_new_tr text := $new$  if v_action = 'CONFIRM_DISBURSED' then
    if not (
         coalesce((v_access->>'can_act_as_disburser')::boolean, false)
         or (
           v_is_acct
           and not exists (
             select 1
               from public.salary_advance_disbursing_accountants da
              where da.revoked_at is null
           )
         )
       )
       or v_req.created_by_user_id = p_app_user_id then
      raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
        using errcode = '42501';
    end if;
    v_actor_role := 'PROJECT_ACCOUNTANT';$new$;
begin
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_sig;

  v_next := replace(v_source, E'\r\n', E'\n');
  if position(v_old_tr in v_next) > 0 then
    v_next := replace(v_next, v_old_tr, v_new_tr);
    execute replace(replace(v_definition, E'\r\n', E'\n'), replace(v_source, E'\r\n', E'\n'), v_next);
  elsif position(v_new_tr in v_next) = 0 then
    raise exception 'strict disburser patch drift in salary_advance_transition_request'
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
    raise exception 'patch changed security metadata on salary_advance_transition_request'
      using errcode = '55000';
  end if;
end;
$patch_sa_transition_strict_disburser$;

-- 3. Patch evidence reserve, finalize-context, finalize RPCs in-place
do $patch_sa_evidence_strict_disburser$
declare
  v_sig regprocedure;
  v_before_owner oid;
  v_before_acl aclitem[];
  v_before_secdef boolean;
  v_before_config text[];
  v_source text;
  v_definition text;
  v_next text;
  v_old_guard text := $old$         (
           coalesce((v_access->>'is_assigned_project_accountant')::boolean, false)
           or coalesce((v_access->>'can_act_as_disburser')::boolean, false)
         )
         and v_req.created_by_user_id is distinct from p_app_user_id$old$;
  v_new_guard text := $new$         (
           coalesce((v_access->>'can_act_as_disburser')::boolean, false)
           or (
             coalesce((v_access->>'is_assigned_project_accountant')::boolean, false)
             and not exists (
               select 1
                 from public.salary_advance_disbursing_accountants da
                where da.revoked_at is null
             )
           )
         )
         and v_req.created_by_user_id is distinct from p_app_user_id$new$;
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
    if position(v_old_guard in v_next) > 0 then
      v_next := replace(v_next, v_old_guard, v_new_guard);
      execute replace(replace(v_definition, E'\r\n', E'\n'), replace(v_source, E'\r\n', E'\n'), v_next);
    elsif position(v_new_guard in v_next) = 0 then
      raise exception 'strict disburser patch drift in %', v_sig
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
      raise exception 'patch changed security metadata on %', v_sig
        using errcode = '55000';
    end if;
  end loop;
end;
$patch_sa_evidence_strict_disburser$;

-- 4. Patch `salary_advance__internal_project_request_summary` in-place
--    (`can_add_to_disbursement_batch` restricted to Disbursing Accountant when active disbursers exist)
do $patch_sa_summary_batch_strict_disburser$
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
  v_old_batch text := $old$    'can_add_to_disbursement_batch', (
      (
        coalesce((v_access->>'is_assigned_project_accountant')::boolean, false)
        or coalesce((v_access->>'can_act_as_disburser')::boolean, false)
      )
      and p_req.created_by_user_id is distinct from p_app_user_id$old$;
  v_new_batch text := $new$    'can_add_to_disbursement_batch', (
      (
        coalesce((v_access->>'can_act_as_disburser')::boolean, false)
        or (
          coalesce((v_access->>'is_assigned_project_accountant')::boolean, false)
          and not exists (
            select 1
              from public.salary_advance_disbursing_accountants da
             where da.revoked_at is null
          )
        )
      )
      and p_req.created_by_user_id is distinct from p_app_user_id$new$;
begin
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_sig;

  v_next := replace(v_source, E'\r\n', E'\n');
  if position(v_old_batch in v_next) > 0 then
    v_next := replace(v_next, v_old_batch, v_new_batch);
    execute replace(replace(v_definition, E'\r\n', E'\n'), replace(v_source, E'\r\n', E'\n'), v_next);
  elsif position(v_new_batch in v_next) = 0 then
    raise exception 'strict disburser patch drift in salary_advance__internal_project_request_summary'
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
$patch_sa_summary_batch_strict_disburser$;

-- 5. Patch `salary_advance__internal_disbursement_batch_access` in-place
--    Project Accountant keeps read/view access to batches covering their projects,
--    but cannot mutate/manage batches when active Disbursing Accountants exist.
do $patch_sa_batch_access_strict_disburser$
declare
  v_sig regprocedure :=
    'public.salary_advance__internal_disbursement_batch_access(public.salary_advance_disbursement_batches,jsonb,uuid)'::regprocedure;
  v_before_owner oid;
  v_before_acl aclitem[];
  v_before_secdef boolean;
  v_before_config text[];
  v_source text;
  v_definition text;
  v_next text;
  v_old_manage text := $old$  v_can_manage := v_is_sup or v_is_disbursing or v_is_creator or v_has_acct_project;
  v_can_view_all_items := v_can_manage;
  v_can_view := v_can_manage or v_is_recipient or v_has_pm_item;$old$;
  v_new_manage text := $new$  v_can_manage := v_is_sup or v_is_disbursing or v_is_creator or (
    v_has_acct_project
    and not exists (
      select 1
        from public.salary_advance_disbursing_accountants da
       where da.revoked_at is null
    )
  );
  v_can_view_all_items := v_can_manage or v_has_acct_project;
  v_can_view := v_can_view_all_items or v_is_recipient or v_has_pm_item;$new$;
begin
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_sig;

  v_next := replace(v_source, E'\r\n', E'\n');
  if position(v_old_manage in v_next) > 0 then
    v_next := replace(v_next, v_old_manage, v_new_manage);
    execute replace(replace(v_definition, E'\r\n', E'\n'), replace(v_source, E'\r\n', E'\n'), v_next);
  elsif position(v_new_manage in v_next) = 0 then
    raise exception 'strict disburser patch drift in salary_advance__internal_disbursement_batch_access'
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
    raise exception 'patch changed security metadata on salary_advance__internal_disbursement_batch_access'
      using errcode = '55000';
  end if;
end;
$patch_sa_batch_access_strict_disburser$;

-- 6. Patch `salary_advance_create_disbursement_batch` in-place
do $patch_sa_create_batch_strict_disburser$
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
  v_old_gate text := $old$  if not (v_is_disbursing or v_is_project_acct) then
    raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
      using errcode = '42501';
  end if;$old$;
  v_new_gate text := $new$  if not (
       v_is_disbursing
       or (
         v_is_project_acct
         and not exists (
           select 1
             from public.salary_advance_disbursing_accountants da
            where da.revoked_at is null
         )
       )
     ) then
    raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
      using errcode = '42501';
  end if;$new$;
begin
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_sig;

  v_next := replace(v_source, E'\r\n', E'\n');
  if position(v_old_gate in v_next) > 0 then
    v_next := replace(v_next, v_old_gate, v_new_gate);
    execute replace(replace(v_definition, E'\r\n', E'\n'), replace(v_source, E'\r\n', E'\n'), v_next);
  elsif position(v_new_gate in v_next) = 0 then
    raise exception 'strict disburser patch drift in salary_advance_create_disbursement_batch'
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
$patch_sa_create_batch_strict_disburser$;

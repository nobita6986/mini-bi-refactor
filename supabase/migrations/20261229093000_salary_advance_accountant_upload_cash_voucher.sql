-- =============================================================================
-- Migration #402: Allow Project Accountant & Disbursing Accountant to upload
--                 payment vouchers (Phiếu chi) on CASH salary advance requests
--                 in addition to BANK_TRANSFER bills (Bill chuyển khoản).
--
-- Scope (in-place patches, preserving owner/ACL/SECURITY DEFINER/search_path):
--   1. `public.salary_advance__internal_request_access(jsonb,uuid,public.salary_advance_requests)`:
--      Allow `(v_can_act_as_accountant or v_can_act_as_disburser)` to upload
--      evidence on both `BANK_TRANSFER` and `CASH` `APPROVED` requests
--      (self-approval guard and exact 9 `allowed_actions` keys preserved).
--   2. `public.salary_advance_reserve_evidence`,
--      `public.salary_advance_get_evidence_finalize_context`,
--      `public.salary_advance_finalize_evidence`:
--      Remove the `BANK_TRANSFER`-only payment_method restriction on the
--      accountant/disburser upload guard so accountants can attach either a
--      bank transfer receipt (Bill CK) or a cash payment voucher (Phiếu chi)
--      directly from the disbursement confirmation dialog or evidence panel.
-- =============================================================================

-- 1. Patch `salary_advance__internal_request_access` in-place
do $patch_sa_request_access_cash_voucher$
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
  v_old_upload text := $old$          or (
            (v_can_act_as_accountant or v_can_act_as_disburser)
            and coalesce(p_req.payment_method, 'CASH') = 'BANK_TRANSFER'
          )$old$;
  v_new_upload text := $new$          or (
            v_can_act_as_accountant or v_can_act_as_disburser
          )$new$;
begin
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_sig;

  v_next := replace(v_source, E'\r\n', E'\n');
  if position(v_old_upload in v_next) > 0 then
    v_next := replace(v_next, v_old_upload, v_new_upload);
    execute replace(replace(v_definition, E'\r\n', E'\n'), replace(v_source, E'\r\n', E'\n'), v_next);
  elsif position(v_new_upload in v_next) = 0 then
    raise exception 'cash voucher upload patch drift in salary_advance__internal_request_access'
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
$patch_sa_request_access_cash_voucher$;

-- 2. Patch reserve, finalize-context, and finalize evidence RPCs in-place
do $patch_sa_evidence_rpcs_cash_voucher$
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
         and v_req.created_by_user_id is distinct from p_app_user_id
         and coalesce(v_req.payment_method, 'CASH') = 'BANK_TRANSFER'$old$;
  v_new_guard text := $new$         (
           coalesce((v_access->>'is_assigned_project_accountant')::boolean, false)
           or coalesce((v_access->>'can_act_as_disburser')::boolean, false)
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
      raise exception 'cash voucher upload patch drift in %', v_sig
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
$patch_sa_evidence_rpcs_cash_voucher$;

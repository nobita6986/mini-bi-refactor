-- =============================================================================
-- Migration #399: Allow Salary Advance BANK_TRANSFER via Validated Worker BANK_QR
--
-- Problem solved:
--   Workers who use ZaloPay / MoMo / e-wallet or bank QR images often upload
--   `BANK_QR` in their profile without filling text bank account fields
--   (`account_number`, `account_holder_name`) in `direct_entry_payments`.
--   Previously `salary_advance__internal_evaluate_worker` only considered
--   complete text bank fields, returning `bank_transfer_eligible = false`
--   (`BANK_ACCOUNT_MISSING`) and blocking both Web and Mobile (iOS/Android)
--   PMs from creating BANK_TRANSFER salary advance requests.
--
-- Changes (zero new RPCs; zero S0-T1-C allowlist delta; strict LF):
--   1. Patch `public.salary_advance__internal_evaluate_worker(uuid)` in-place:
--      - When a worker lacks complete text bank fields (`v_has_complete_bank = false`)
--        but has a validated `BANK_QR` document (`salary_advance__internal_resolve_worker_bank_qr`),
--        mark `bank_transfer_eligible = true`, `bank_ineligible_reason = null`, and
--        populate `bank_account` with `is_qr_only = true` plus clean QR-transfer
--        snapshot fields (`institution_name = 'Chuyển khoản qua mã QR'`,
--        `account_number = 'Theo ảnh mã QR'`, `account_holder_name = <worker name>`).
--      - Preserves strict `BANK_ACCOUNT_NOT_SELF_OWNED` blocking whenever complete
--        text bank fields exist and belong to someone else (non-borrowed-ID).
--   2. Patch `public.salary_advance_list_project_workers(...)` in-place to include
--      additive `is_qr_only` boolean inside `bank_account` JSONB.
-- =============================================================================

begin;

-- 1. Patch `public.salary_advance__internal_evaluate_worker(uuid)` in-place
do $patch_eval_worker_bank_qr$
declare
  v_signature regprocedure :=
    'public.salary_advance__internal_evaluate_worker(uuid)'::regprocedure;
  v_before_owner oid;
  v_before_acl aclitem[];
  v_before_secdef boolean;
  v_before_config text[];
  v_source text;
  v_definition text;
  v_next text;
  v_decl_old text := $old$  v_bank_json jsonb := null;$old$;
  v_decl_new text := $new$  v_bank_json jsonb := null;
  v_bank_id text := null;
  v_payment_version integer := 1;
  v_bank_qr jsonb := null;
  v_qr_holder_name text := null;
  v_qr_norm_holder text := null;$new$;
  v_assign_old text := $old$  if found and coalesce(v_pay.state, '') = 'provided' then
    v_account_number := nullif(pg_catalog.btrim(coalesce(v_pay.account_number, '')), '');$old$;
  v_assign_new text := $new$  if found and coalesce(v_pay.state, '') = 'provided' then
    v_bank_id := v_pay.bank_id;
    v_payment_version := coalesce(v_pay.payment_version, 1);
    v_account_number := nullif(pg_catalog.btrim(coalesce(v_pay.account_number, '')), '');$new$;
  v_block_old text := $old$        'has_bank_account', v_has_complete_bank,
        'is_self_owned', v_is_self_owned_bank,
        'payment_version', coalesce(v_pay.payment_version, 1)
      );
    end if;
  end if;

  return pg_catalog.jsonb_build_object($old$;
  v_block_new text := $new$        'has_bank_account', v_has_complete_bank,
        'is_self_owned', v_is_self_owned_bank,
        'is_qr_only', false,
        'payment_version', v_payment_version
      );
    end if;
  end if;

  if not v_has_complete_bank then
    v_bank_qr := public.salary_advance__internal_resolve_worker_bank_qr(v_entry.entry_id);
    if v_bank_qr is not null then
      v_qr_holder_name := coalesce(
        v_account_holder_name,
        nullif(pg_catalog.btrim(v_display_name), ''),
        v_entry.employee_code
      );
      v_qr_norm_holder := coalesce(
        nullif(public.salary_advance__internal_normalize_person_name(v_qr_holder_name), ''),
        pg_catalog.upper(v_qr_holder_name)
      );
      v_is_self_owned_bank := true;
      v_bank_transfer_eligible := true;
      v_bank_ineligible_reason := null;
      v_bank_json := pg_catalog.jsonb_build_object(
        'bank_id', v_bank_id,
        'institution_name', coalesce(v_institution_name, 'Chuyển khoản qua mã QR'),
        'account_number', coalesce(v_account_number, 'Theo ảnh mã QR'),
        'account_number_masked', coalesce(v_account_masked, 'Theo ảnh mã QR'),
        'account_holder_name', v_qr_holder_name,
        'normalized_holder_name', v_qr_norm_holder,
        'normalized_worker_name', nullif(v_normalized_worker_name, ''),
        'has_bank_account', true,
        'is_self_owned', true,
        'is_qr_only', true,
        'qr_document_id', v_bank_qr->'document_id',
        'qr_version', v_bank_qr->'version',
        'payment_version', v_payment_version
      );
    end if;
  end if;

  return pg_catalog.jsonb_build_object($new$;
begin
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_signature;

  v_next := replace(v_source, E'\r\n', E'\n');

  if position('''is_qr_only''' in v_next) = 0 then
    if position(v_decl_old in v_next) = 0
       or position(v_assign_old in v_next) = 0
       or position(v_block_old in v_next) = 0 then
      raise exception 'BANK_QR_ONLY patch drift in salary_advance__internal_evaluate_worker'
        using errcode = '55000';
    end if;
    v_next := replace(v_next, v_decl_old, v_decl_new);
    v_next := replace(v_next, v_assign_old, v_assign_new);
    v_next := replace(v_next, v_block_old, v_block_new);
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
    raise exception 'BANK_QR_ONLY patch changed security metadata on salary_advance__internal_evaluate_worker'
      using errcode = '55000';
  end if;
end;
$patch_eval_worker_bank_qr$;

-- 2. Patch `public.salary_advance_list_project_workers` in-place to project `is_qr_only`
do $patch_list_workers_bank_qr$
declare
  v_signature regprocedure :=
    'public.salary_advance_list_project_workers(uuid,uuid,text,text,text,integer)'::regprocedure;
  v_before_owner oid;
  v_before_acl aclitem[];
  v_before_secdef boolean;
  v_before_config text[];
  v_source text;
  v_definition text;
  v_next text;
  v_old text := $old$                     'has_bank_account', t.eval->'bank_account'->'has_bank_account',
                     'is_self_owned', t.eval->'bank_account'->'is_self_owned'
                   )$old$;
  v_new text := $new$                     'has_bank_account', t.eval->'bank_account'->'has_bank_account',
                     'is_self_owned', t.eval->'bank_account'->'is_self_owned',
                     'is_qr_only', coalesce((t.eval->'bank_account'->>'is_qr_only')::boolean, false)
                   )$new$;
begin
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_signature;

  v_next := replace(v_source, E'\r\n', E'\n');

  if position('''is_qr_only''' in v_next) = 0 then
    if position(v_old in v_next) = 0 then
      raise exception 'BANK_QR_ONLY patch drift in salary_advance_list_project_workers'
        using errcode = '55000';
    end if;
    v_next := replace(v_next, v_old, v_new);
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
    raise exception 'BANK_QR_ONLY patch changed security metadata on salary_advance_list_project_workers'
      using errcode = '55000';
  end if;
end;
$patch_list_workers_bank_qr$;

commit;

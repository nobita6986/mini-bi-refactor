-- =============================================================================
-- Migration #407: Salary Advance History counts all APPROVED requests (Option 2),
--                 hide "Handled Outside BI" action, and restrict post-approval
--                 REJECT ("Từ chối duyệt chi") strictly to Disbursing Accountant.
--
-- Scope (in-place patches only, +0 new RPCs; preserves owner/ACL/SECDEF/config):
--   1. `public.salary_advance__internal_compute_worker_30d_summary`
--      - Count all `request_state = 'APPROVED'` requests (no longer waiting for
--        `evidence_review_state = 'REVIEWED'`), anchored on approval date
--        `coalesce(r.decided_at, r.created_at)` in `Asia/Ho_Chi_Minh`.
--      - Report `qualifying_rule = 'APPROVED'`.
--   2. `public.salary_advance__internal_query_worker_history`
--      - Include all `request_state = 'APPROVED'` requests in worker advance
--        history, anchored on `coalesce(r.decided_at, r.created_at)` in
--        `Asia/Ho_Chi_Minh`, and report `qualifying_rule = 'APPROVED'`.
--   3. `public.salary_advance__internal_request_access`
--      - Restrict `can_reject` on `APPROVED` (undisbursed, no evidence) strictly
--        to `v_can_disburse` so a Project Accountant cannot see "Từ chối duyệt chi"
--        after already approving when active Disbursing Accountants are configured.
--      - Set `can_mark_handled_externally` to `false` (external bank transfer is
--        now standard with bill upload inside BI).
--   4. `public.salary_advance_transition_request`
--      - Enforce the same strict Disbursing Accountant check when `v_action = 'REJECT'`
--        is invoked on an `APPROVED` request.
-- =============================================================================

-- 1. Patch `salary_advance__internal_compute_worker_30d_summary` in-place
do $patch_sa_30d_summary_approved$
declare
  v_sig regprocedure :=
    'public.salary_advance__internal_compute_worker_30d_summary(uuid,boolean,text[],date)'::regprocedure;
  v_before_owner oid;
  v_before_acl aclitem[];
  v_before_secdef boolean;
  v_before_config text[];
  v_source text;
  v_definition text;
  v_next text;
  v_old_where text := $old$     and r.request_state = 'APPROVED'
     and r.evidence_review_state = 'REVIEWED'
     and (
       (coalesce(r.evidence_reviewed_at, r.decided_at, r.created_at) at time zone 'Asia/Ho_Chi_Minh')::date
       between v_from_date and v_effective_today
     );$old$;
  v_new_where text := $new$     and r.request_state = 'APPROVED'
     and (
       (coalesce(r.decided_at, r.created_at) at time zone 'Asia/Ho_Chi_Minh')::date
       between v_from_date and v_effective_today
     );$new$;
  v_old_rule text := $old$    'qualifying_rule', 'APPROVED_AND_EVIDENCE_REVIEWED',$old$;
  v_new_rule text := $new$    'qualifying_rule', 'APPROVED',$new$;
begin
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_sig;

  v_next := replace(v_source, E'\r\n', E'\n');
  if position(v_old_where in v_next) > 0 then
    v_next := replace(v_next, v_old_where, v_new_where);
  elsif position(v_new_where in v_next) = 0 then
    raise exception '30d summary approved-only where patch drift in salary_advance__internal_compute_worker_30d_summary'
      using errcode = '55000';
  end if;

  if position(v_old_rule in v_next) > 0 then
    v_next := replace(v_next, v_old_rule, v_new_rule);
  elsif position(v_new_rule in v_next) = 0 then
    raise exception '30d summary qualifying_rule patch drift in salary_advance__internal_compute_worker_30d_summary'
      using errcode = '55000';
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
    raise exception 'patch changed security metadata on salary_advance__internal_compute_worker_30d_summary'
      using errcode = '55000';
  end if;
end;
$patch_sa_30d_summary_approved$;

-- 2. Patch `salary_advance__internal_query_worker_history` in-place
do $patch_sa_worker_history_approved$
declare
  v_sig regprocedure :=
    'public.salary_advance__internal_query_worker_history(uuid,uuid,boolean,text[],date,text,text,text,text,text,integer)'::regprocedure;
  v_before_owner oid;
  v_before_acl aclitem[];
  v_before_secdef boolean;
  v_before_config text[];
  v_source text;
  v_definition text;
  v_next text;
  v_old_eff text := $old$           coalesce(r.evidence_reviewed_at, r.decided_at, r.created_at) as effective_at,
           (coalesce(r.evidence_reviewed_at, r.decided_at, r.created_at) at time zone 'Asia/Ho_Chi_Minh')::date as effective_date,$old$;
  v_new_eff text := $new$           coalesce(r.decided_at, r.created_at) as effective_at,
           (coalesce(r.decided_at, r.created_at) at time zone 'Asia/Ho_Chi_Minh')::date as effective_date,$new$;
  v_old_where text := $old$       and r.request_state = 'APPROVED'
       and r.evidence_review_state = 'REVIEWED'
       and (
         v_filter_from is null
         or (coalesce(r.evidence_reviewed_at, r.decided_at, r.created_at) at time zone 'Asia/Ho_Chi_Minh')::date >= v_filter_from
       )
       and (
         v_filter_to is null
         or (coalesce(r.evidence_reviewed_at, r.decided_at, r.created_at) at time zone 'Asia/Ho_Chi_Minh')::date <= v_filter_to
       )$old$;
  v_new_where text := $new$       and r.request_state = 'APPROVED'
       and (
         v_filter_from is null
         or (coalesce(r.decided_at, r.created_at) at time zone 'Asia/Ho_Chi_Minh')::date >= v_filter_from
       )
       and (
         v_filter_to is null
         or (coalesce(r.decided_at, r.created_at) at time zone 'Asia/Ho_Chi_Minh')::date <= v_filter_to
       )$new$;
  v_old_rule text := $old$    'qualifying_rule', 'APPROVED_AND_EVIDENCE_REVIEWED',$old$;
  v_new_rule text := $new$    'qualifying_rule', 'APPROVED',$new$;
begin
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_sig;

  v_next := replace(v_source, E'\r\n', E'\n');
  if position(v_old_eff in v_next) > 0 then
    v_next := replace(v_next, v_old_eff, v_new_eff);
  elsif position(v_new_eff in v_next) = 0 then
    raise exception 'worker history effective_at patch drift in salary_advance__internal_query_worker_history'
      using errcode = '55000';
  end if;

  if position(v_old_where in v_next) > 0 then
    v_next := replace(v_next, v_old_where, v_new_where);
  elsif position(v_new_where in v_next) = 0 then
    raise exception 'worker history approved-only where patch drift in salary_advance__internal_query_worker_history'
      using errcode = '55000';
  end if;

  if position(v_old_rule in v_next) > 0 then
    v_next := replace(v_next, v_old_rule, v_new_rule);
  elsif position(v_new_rule in v_next) = 0 then
    raise exception 'worker history qualifying_rule patch drift in salary_advance__internal_query_worker_history'
      using errcode = '55000';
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
    raise exception 'patch changed security metadata on salary_advance__internal_query_worker_history'
      using errcode = '55000';
  end if;
end;
$patch_sa_worker_history_approved$;

-- 3. Patch `salary_advance__internal_request_access` in-place
--    - Only `v_can_disburse` can `can_reject` an `APPROVED` request ("Từ chối duyệt chi")
--    - Disable `can_mark_handled_externally`
do $patch_sa_request_access_reject_and_outside_bi$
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
  v_old_reject text := $old$        or (
          (v_can_act_as_accountant or v_can_act_as_disburser)
          and p_req.request_state = 'APPROVED'
          and p_req.disbursed_at is null
          and p_req.evidence_review_state <> 'REVIEWED'
          and coalesce(p_req.current_evidence_version, 0) = 0
        )$old$;
  v_new_reject text := $new$        or (
          v_can_disburse
          and p_req.request_state = 'APPROVED'
          and p_req.disbursed_at is null
          and p_req.evidence_review_state <> 'REVIEWED'
          and coalesce(p_req.current_evidence_version, 0) = 0
        )$new$;
  v_old_outside text := $old$      'can_mark_handled_externally', (
        v_can_act_as_accountant
        and p_req.request_state = 'APPROVED'
      ),$old$;
  v_new_outside text := $new$      'can_mark_handled_externally', false,$new$;
begin
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_sig;

  v_next := replace(v_source, E'\r\n', E'\n');
  if position(v_old_reject in v_next) > 0 then
    v_next := replace(v_next, v_old_reject, v_new_reject);
  elsif position(v_new_reject in v_next) = 0 then
    raise exception 'strict disburser reject patch drift in salary_advance__internal_request_access'
      using errcode = '55000';
  end if;

  if position(v_old_outside in v_next) > 0 then
    v_next := replace(v_next, v_old_outside, v_new_outside);
  elsif position(v_new_outside in v_next) = 0 then
    raise exception 'disable outside-bi patch drift in salary_advance__internal_request_access'
      using errcode = '55000';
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
$patch_sa_request_access_reject_and_outside_bi$;

-- 4. Patch `salary_advance_transition_request` in-place
--    Enforce strict Disbursing Accountant check on REJECT when `request_state = 'APPROVED'`
do $patch_sa_transition_strict_reject_approved$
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
  v_old_tr text := $old$  elsif v_action = 'REJECT' then
    if not (
         v_is_acct
         or (
           coalesce((v_access->>'can_act_as_disburser')::boolean, false)
           and v_req.request_state = 'APPROVED'
         )
       )
       or v_req.created_by_user_id = p_app_user_id then
      raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
        using errcode = '42501';
    end if;
    v_actor_role := 'PROJECT_ACCOUNTANT';$old$;
  v_new_tr text := $new$  elsif v_action = 'REJECT' then
    if v_req.request_state = 'APPROVED' then
      if not (
           coalesce((v_access->>'can_act_as_disburser')::boolean, false)
           or (
             not exists (
               select 1
                 from public.salary_advance_disbursing_accountants da
                where da.revoked_at is null
             )
             and v_is_acct
           )
         )
         or v_req.created_by_user_id = p_app_user_id then
        raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
          using errcode = '42501';
      end if;
    elsif not v_is_acct or v_req.created_by_user_id = p_app_user_id then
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
    raise exception 'strict disburser reject patch drift in salary_advance_transition_request'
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
$patch_sa_transition_strict_reject_approved$;

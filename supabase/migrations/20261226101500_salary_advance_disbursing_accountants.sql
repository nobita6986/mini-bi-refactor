-- =============================================================================
-- Migration #392: Salary Advance Disbursing Accountant Role (Global Treasury /
--                 Payment Accountant across all projects without altering
--                 Project Accountant approval assignments)
--
-- Scope:
--   1. Create `public.salary_advance_disbursing_accountants` table (RLS +
--      FORCE RLS, write-marker trigger, zero grants to client roles).
--   2. Create 2 Full Admin / BoD management RPCs (service_role only):
--      - `public.salary_advance_list_disbursing_accountants(uuid, uuid)`
--      - `public.salary_advance_manage_disbursing_accountant(uuid, uuid, text, uuid, text)`
--   3. Patch `salary_advance__internal_resolve_authority`,
--      `salary_advance_get_actor_context`, `salary_advance_get_actor_access`,
--      `salary_advance__internal_request_access`, `salary_advance_list_requests`,
--      `salary_advance_transition_request`, `salary_advance_post_message`,
--      `salary_advance_reserve_evidence`, `salary_advance_get_evidence_finalize_context`,
--      `salary_advance_finalize_evidence`, `salary_advance__internal_worker_30d_summary`,
--      and `salary_advance_list_worker_history` in-place so an assigned active
--      ACCOUNTING member (Disbursing Accountant) can:
--      - Access `/salary-advances` and see all `APPROVED` requests across all
--        projects in the `ACCOUNTANT` queue (plus export/batch-print & QR/history).
--      - Confirm disbursement (`CONFIRM_DISBURSED`), upload `BANK_TRANSFER`
--        receipts/bills (`can_upload_evidence`), and post messages on `APPROVED`
--        requests (while keeping approve/reject/request-info/evidence-review
--        strictly with the assigned Project Accountant).
-- =============================================================================

-- 1. Create `public.salary_advance_disbursing_accountants`
create table if not exists public.salary_advance_disbursing_accountants (
  assignment_id uuid primary key default gen_random_uuid(),
  accountant_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  assigned_by_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  revoked_by_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  revoked_at timestamptz null,
  note text null
    constraint salary_advance_disbursing_accountants_note_chk
    check (
      note is null
      or (
        pg_catalog.char_length(pg_catalog.btrim(note)) between 1 and 500
        and note !~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
      )
    ),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists salary_advance_disbursing_accountants_active_uidx
  on public.salary_advance_disbursing_accountants (accountant_user_id)
  where revoked_at is null;

alter table public.salary_advance_disbursing_accountants enable row level security;
alter table public.salary_advance_disbursing_accountants force row level security;

revoke all on table public.salary_advance_disbursing_accountants
  from public, anon, authenticated;

do $attach_disbursing_guard$
begin
  if not exists (
    select 1
      from pg_catalog.pg_trigger
     where tgrelid = 'public.salary_advance_disbursing_accountants'::regclass
       and tgname = 'salary_advance_disbursing_accountants_write_guard'
  ) then
    create trigger salary_advance_disbursing_accountants_write_guard
      before insert or update or delete on public.salary_advance_disbursing_accountants
      for each row execute function public.salary_advance__internal_request_guard();
  end if;
end;
$attach_disbursing_guard$;

-- 2. Admin / BoD management RPCs
create or replace function public.salary_advance_list_disbursing_accountants(
  p_auth_subject uuid,
  p_app_user_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth jsonb;
  v_today date;
  v_assignments jsonb := '[]'::jsonb;
  v_eligible jsonb := '[]'::jsonb;
begin
  v_auth := public.salary_advance__internal_resolve_authority(p_auth_subject, p_app_user_id);
  if not coalesce((v_auth->>'is_supervisory_viewer')::boolean, false) then
    raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
      using errcode = '42501';
  end if;

  v_today := (v_auth->>'authorization_date')::date;

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'assignment_id', da.assignment_id,
               'accountant_user_id', da.accountant_user_id,
               'display_name', public.salary_advance__internal_actor_display_name(da.accountant_user_id),
               'employee_code', op_info.employee_code,
               'is_active_accounting_member', (
                 u.enabled
                 and public.org_department__internal_has_active_membership(
                   da.accountant_user_id,
                   'ACCOUNTING',
                   v_today
                 )
               ),
               'assigned_by_display_name', public.salary_advance__internal_actor_display_name(da.assigned_by_user_id),
               'note', da.note,
               'created_at', pg_catalog.to_char(da.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
             )
             order by da.created_at asc, da.assignment_id asc
           ),
           '[]'::jsonb
         )
    into v_assignments
    from public.salary_advance_disbursing_accountants da
    join public.direct_entry_app_users u
      on u.app_user_id = da.accountant_user_id
    left join lateral (
      select op.employee_code
        from public.organization_account_person_links opl
        join public.organization_persons op
          on op.person_id = opl.person_id
       where opl.app_user_id = da.accountant_user_id
         and opl.ended_at is null
       order by opl.started_at desc, opl.link_id desc
       limit 1
    ) op_info on true
   where da.revoked_at is null;

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'app_user_id', u.app_user_id,
               'display_name', public.salary_advance__internal_actor_display_name(u.app_user_id),
               'employee_code', op_info.employee_code
             )
             order by public.salary_advance__internal_actor_display_name(u.app_user_id) asc, u.app_user_id asc
           ),
           '[]'::jsonb
         )
    into v_eligible
    from public.direct_entry_app_users u
    left join lateral (
      select op.employee_code
        from public.organization_account_person_links opl
        join public.organization_persons op
          on op.person_id = opl.person_id
       where opl.app_user_id = u.app_user_id
         and opl.ended_at is null
       order by opl.started_at desc, opl.link_id desc
       limit 1
    ) op_info on true
   where u.enabled = true
     and public.org_department__internal_has_active_membership(u.app_user_id, 'ACCOUNTING', v_today)
     and not exists (
       select 1
         from public.salary_advance_disbursing_accountants da
        where da.accountant_user_id = u.app_user_id
          and da.revoked_at is null
     );

  return pg_catalog.jsonb_build_object(
    'assignments', v_assignments,
    'eligible_candidates', v_eligible,
    'authorization_date', v_today::text
  );
end;
$function$;

revoke all on function public.salary_advance_list_disbursing_accountants(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.salary_advance_list_disbursing_accountants(uuid, uuid)
  to service_role;

create or replace function public.salary_advance_manage_disbursing_accountant(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_action text,
  p_target_user_id uuid,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth jsonb;
  v_today date;
  v_action text;
  v_note text;
  v_target_enabled boolean;
  v_now timestamptz := now();
begin
  v_auth := public.salary_advance__internal_resolve_authority(p_auth_subject, p_app_user_id);
  if not coalesce((v_auth->>'is_supervisory_viewer')::boolean, false) then
    raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
      using errcode = '42501';
  end if;

  v_action := pg_catalog.upper(pg_catalog.btrim(coalesce(p_action, '')));
  if v_action not in ('ASSIGN', 'REVOKE') then
    raise exception 'SALARY_ADVANCE_ACTION_INVALID'
      using errcode = '22023';
  end if;

  if p_target_user_id is null then
    raise exception 'SALARY_ADVANCE_REQUEST_INVALID'
      using errcode = '22023';
  end if;

  v_note := public.salary_advance__internal_validate_text(
    p_note,
    1,
    500,
    true,
    'SALARY_ADVANCE_NOTE_INVALID'
  );

  v_today := (v_auth->>'authorization_date')::date;

  perform 1
    from public.direct_entry_app_users u
   where u.app_user_id = p_target_user_id
   for share;

  select u.enabled
    into v_target_enabled
    from public.direct_entry_app_users u
   where u.app_user_id = p_target_user_id;

  if not found then
    raise exception 'SALARY_ADVANCE_REQUEST_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  perform pg_catalog.set_config('salary_advance.write_marker', 'on', true);

  if v_action = 'ASSIGN' then
    if not coalesce(v_target_enabled, false)
       or not public.org_department__internal_has_active_membership(
         p_target_user_id,
         'ACCOUNTING',
         v_today
       ) then
      raise exception 'SALARY_ADVANCE_STATE_CONFLICT'
        using errcode = 'PT409';
    end if;

    insert into public.salary_advance_disbursing_accountants (
      accountant_user_id,
      assigned_by_user_id,
      note,
      created_at,
      updated_at
    )
    select p_target_user_id, p_app_user_id, v_note, v_now, v_now
     where not exists (
       select 1
         from public.salary_advance_disbursing_accountants da
        where da.accountant_user_id = p_target_user_id
          and da.revoked_at is null
     );
  else
    update public.salary_advance_disbursing_accountants
       set revoked_at = v_now,
           revoked_by_user_id = p_app_user_id,
           updated_at = v_now
     where accountant_user_id = p_target_user_id
       and revoked_at is null;
  end if;

  return public.salary_advance_list_disbursing_accountants(p_auth_subject, p_app_user_id);
end;
$function$;

revoke all on function public.salary_advance_manage_disbursing_accountant(uuid, uuid, text, uuid, text)
  from public, anon, authenticated;
grant execute on function public.salary_advance_manage_disbursing_accountant(uuid, uuid, text, uuid, text)
  to service_role;

-- 3. Patch `salary_advance__internal_resolve_authority` in-place
do $patch_sa_resolve_authority_disbursing$
declare
  v_sig regprocedure :=
    'public.salary_advance__internal_resolve_authority(uuid,uuid)'::regprocedure;
  v_before_owner oid;
  v_before_acl aclitem[];
  v_before_secdef boolean;
  v_before_config text[];
  v_source text;
  v_definition text;
  v_next text;
  v_old_decl text := $old$  v_is_project_accountant boolean := false;$old$;
  v_new_decl text := $new$  v_is_project_accountant boolean := false;
  v_is_disbursing_accountant boolean := false;$new$;
  v_old_flag text := $old$  v_is_project_accountant := coalesce(pg_catalog.array_length(v_accountant_project_ids, 1), 0) > 0;$old$;
  v_new_flag text := $new$  v_is_project_accountant := coalesce(pg_catalog.array_length(v_accountant_project_ids, 1), 0) > 0;
  v_is_disbursing_accountant := v_accounting_member
    and exists (
      select 1
        from public.salary_advance_disbursing_accountants da
       where da.accountant_user_id = p_app_user_id
         and da.revoked_at is null
    );$new$;
  v_old_ret text := $old$    'allowed', (v_is_supervisory_viewer or v_is_project_manager or v_is_project_accountant),
    'is_project_manager', v_is_project_manager,
    'is_project_accountant', v_is_project_accountant,$old$;
  v_new_ret text := $new$    'allowed', (v_is_supervisory_viewer or v_is_project_manager or v_is_project_accountant or v_is_disbursing_accountant),
    'is_project_manager', v_is_project_manager,
    'is_project_accountant', v_is_project_accountant,
    'is_disbursing_accountant', v_is_disbursing_accountant,$new$;
begin
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_sig;

  v_next := replace(v_source, E'\r\n', E'\n');
  if position('v_is_disbursing_accountant' in v_next) = 0 then
    if position(v_old_decl in v_next) = 0
       or position(v_old_flag in v_next) = 0
       or position(v_old_ret in v_next) = 0 then
      raise exception 'disbursing patch drift in salary_advance__internal_resolve_authority'
        using errcode = '55000';
    end if;
    v_next := replace(v_next, v_old_decl, v_new_decl);
    v_next := replace(v_next, v_old_flag, v_new_flag);
    v_next := replace(v_next, v_old_ret, v_new_ret);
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
    raise exception 'patch changed security metadata on salary_advance__internal_resolve_authority'
      using errcode = '55000';
  end if;
end;
$patch_sa_resolve_authority_disbursing$;

-- 4. Patch `salary_advance_get_actor_context` and `salary_advance_get_actor_access` in-place
do $patch_sa_actor_context_and_access_disbursing$
declare
  v_sig regprocedure;
  v_before_owner oid;
  v_before_acl aclitem[];
  v_before_secdef boolean;
  v_before_config text[];
  v_source text;
  v_definition text;
  v_next text;
  v_old_ctx_proj text := $old$  if coalesce(pg_catalog.array_length(v_accountant_ids, 1), 0) > 0 then
    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'project_id', p.project_id,
                 'display_name', p.display_name,
                 'active', p.active
               )
               order by p.project_id asc
             ),
             '[]'::jsonb
           )
      into v_accountant_projects
      from public.direct_entry_projects p
     where p.project_id = any(v_accountant_ids);
  end if;$old$;
  v_new_ctx_proj text := $new$  if coalesce((v_auth->>'is_disbursing_accountant')::boolean, false) then
    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'project_id', p.project_id,
                 'display_name', p.display_name,
                 'active', p.active
               )
               order by p.project_id asc
             ),
             '[]'::jsonb
           )
      into v_accountant_projects
      from public.direct_entry_projects p;
  elsif coalesce(pg_catalog.array_length(v_accountant_ids, 1), 0) > 0 then
    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'project_id', p.project_id,
                 'display_name', p.display_name,
                 'active', p.active
               )
               order by p.project_id asc
             ),
             '[]'::jsonb
           )
      into v_accountant_projects
      from public.direct_entry_projects p
     where p.project_id = any(v_accountant_ids);
  end if;$new$;
  v_old_ctx_ret text := $old$    'is_project_accountant', (v_auth->>'is_project_accountant')::boolean,$old$;
  v_new_ctx_ret text := $new$    'is_project_accountant', (v_auth->>'is_project_accountant')::boolean,
    'is_disbursing_accountant', coalesce((v_auth->>'is_disbursing_accountant')::boolean, false),$new$;
  v_old_acc_ret text := $old$    'is_project_accountant', coalesce((v_auth->>'is_project_accountant')::boolean, false),$old$;
  v_new_acc_ret text := $new$    'is_project_accountant', coalesce((v_auth->>'is_project_accountant')::boolean, false),
    'is_disbursing_accountant', coalesce((v_auth->>'is_disbursing_accountant')::boolean, false),$new$;
begin
  -- A. salary_advance_get_actor_context
  v_sig := 'public.salary_advance_get_actor_context(uuid,uuid)'::regprocedure;
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_sig;

  v_next := replace(v_source, E'\r\n', E'\n');
  if position('''is_disbursing_accountant''' in v_next) = 0 then
    if position(v_old_ctx_proj in v_next) = 0 or position(v_old_ctx_ret in v_next) = 0 then
      raise exception 'disbursing patch drift in salary_advance_get_actor_context'
        using errcode = '55000';
    end if;
    v_next := replace(v_next, v_old_ctx_proj, v_new_ctx_proj);
    v_next := replace(v_next, v_old_ctx_ret, v_new_ctx_ret);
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
    raise exception 'patch changed security metadata on salary_advance_get_actor_context'
      using errcode = '55000';
  end if;

  -- B. salary_advance_get_actor_access
  v_sig := 'public.salary_advance_get_actor_access(uuid,uuid)'::regprocedure;
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_sig;

  v_next := replace(v_source, E'\r\n', E'\n');
  if position('''is_disbursing_accountant''' in v_next) = 0 then
    if position(v_old_acc_ret in v_next) = 0 then
      raise exception 'disbursing patch drift in salary_advance_get_actor_access'
        using errcode = '55000';
    end if;
    v_next := replace(v_next, v_old_acc_ret, v_new_acc_ret);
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
    raise exception 'patch changed security metadata on salary_advance_get_actor_access'
      using errcode = '55000';
  end if;
end;
$patch_sa_actor_context_and_access_disbursing$;

-- 5. Patch `salary_advance__internal_request_access` in-place
do $patch_sa_request_access_disbursing$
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
  v_old_decl text := $old$  v_is_supervisory boolean := false;$old$;
  v_new_decl text := $new$  v_is_supervisory boolean := false;
  v_is_disbursing boolean := false;
  v_can_act_as_disburser boolean := false;$new$;
  v_old_sup text := $old$  v_is_supervisory := coalesce((p_auth->>'is_supervisory_viewer')::boolean, false);$old$;
  v_new_sup text := $new$  v_is_supervisory := coalesce((p_auth->>'is_supervisory_viewer')::boolean, false);
  v_is_disbursing := coalesce((p_auth->>'is_disbursing_accountant')::boolean, false);
  v_can_act_as_disburser := v_is_disbursing and (p_req.created_by_user_id is distinct from p_app_user_id);$new$;
  v_old_view text := $old$  v_can_view := v_is_creator_pm or v_is_assigned_accountant or v_is_supervisory;$old$;
  v_new_view text := $new$  v_can_view := v_is_creator_pm or v_is_assigned_accountant or v_is_supervisory or (v_can_act_as_disburser and p_req.request_state = 'APPROVED');$new$;
  v_old_top text := $old$    'is_assigned_project_accountant', v_is_assigned_accountant,$old$;
  v_new_top text := $new$    'is_assigned_project_accountant', v_is_assigned_accountant,
    'is_disbursing_accountant', v_is_disbursing,
    'can_act_as_disburser', v_can_act_as_disburser,$new$;
  v_old_confirm text := $old$    'can_confirm_disbursed', (
      v_can_act_as_accountant
      and p_req.request_state = 'APPROVED'
      and p_req.disbursed_at is null
      and p_req.evidence_review_state <> 'REVIEWED'
    ),$old$;
  v_new_confirm text := $new$    'can_confirm_disbursed', (
      (v_can_act_as_accountant or v_can_act_as_disburser)
      and p_req.request_state = 'APPROVED'
      and p_req.disbursed_at is null
      and p_req.evidence_review_state <> 'REVIEWED'
    ),$new$;
  v_old_msg text := $old$      'can_post_message', (
        (v_is_creator_pm or v_is_assigned_accountant)
        and p_req.request_state in ('OPEN', 'NEEDS_INFO', 'APPROVED')
      ),$old$;
  v_new_msg text := $new$      'can_post_message', (
        (
          (v_is_creator_pm or v_is_assigned_accountant)
          and p_req.request_state in ('OPEN', 'NEEDS_INFO', 'APPROVED')
        )
        or (
          v_can_act_as_disburser
          and p_req.request_state = 'APPROVED'
        )
      ),$new$;
  v_old_upload text := $old$          or (
            v_can_act_as_accountant
            and coalesce(p_req.payment_method, 'CASH') = 'BANK_TRANSFER'
          )$old$;
  v_new_upload text := $new$          or (
            (v_can_act_as_accountant or v_can_act_as_disburser)
            and coalesce(p_req.payment_method, 'CASH') = 'BANK_TRANSFER'
          )$new$;
begin
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_sig;

  v_next := replace(v_source, E'\r\n', E'\n');
  if position('v_can_act_as_disburser' in v_next) = 0 then
    if position(v_old_decl in v_next) = 0
       or position(v_old_sup in v_next) = 0
       or position(v_old_view in v_next) = 0
       or position(v_old_top in v_next) = 0
       or position(v_old_confirm in v_next) = 0
       or position(v_old_msg in v_next) = 0
       or position(v_old_upload in v_next) = 0 then
      raise exception 'disbursing patch drift in salary_advance__internal_request_access'
        using errcode = '55000';
    end if;
    v_next := replace(v_next, v_old_decl, v_new_decl);
    v_next := replace(v_next, v_old_sup, v_new_sup);
    v_next := replace(v_next, v_old_view, v_new_view);
    v_next := replace(v_next, v_old_top, v_new_top);
    v_next := replace(v_next, v_old_confirm, v_new_confirm);
    v_next := replace(v_next, v_old_msg, v_new_msg);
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
$patch_sa_request_access_disbursing$;

-- 6. Patch `salary_advance_list_requests` in-place
do $patch_sa_list_requests_disbursing$
declare
  v_sig regprocedure :=
    'public.salary_advance_list_requests(uuid,uuid,text,text,text,text,text,text,integer)'::regprocedure;
  v_before_owner oid;
  v_before_acl aclitem[];
  v_before_secdef boolean;
  v_before_config text[];
  v_source text;
  v_definition text;
  v_next text;
  v_old_decl text := $old$  v_is_sup boolean;$old$;
  v_new_decl text := $new$  v_is_sup boolean;
  v_is_disbursing boolean;$new$;
  v_old_assign text := $old$  v_is_sup := (v_auth->>'is_supervisory_viewer')::boolean;$old$;
  v_new_assign text := $new$  v_is_sup := (v_auth->>'is_supervisory_viewer')::boolean;
  v_is_disbursing := coalesce((v_auth->>'is_disbursing_accountant')::boolean, false);$new$;
  v_old_q text := $old$  if v_queue = 'ACCOUNTANT' and not v_is_acct then$old$;
  v_new_q text := $new$  if v_queue = 'ACCOUNTANT' and not (v_is_acct or v_is_disbursing) then$new$;
  v_old_p1 text := $old$    elsif v_queue = 'ACCOUNTANT' and not (p_project_id = any(v_accountant_ids)) then$old$;
  v_new_p1 text := $new$    elsif v_queue = 'ACCOUNTANT' and not v_is_disbursing and not (p_project_id = any(v_accountant_ids)) then$new$;
  v_old_p2 text := $old$    elsif v_queue = 'ALL'
          and not v_is_sup
          and not (p_project_id = any(v_managed_ids))
          and not (p_project_id = any(v_accountant_ids)) then$old$;
  v_new_p2 text := $new$    elsif v_queue = 'ALL'
          and not v_is_sup
          and not v_is_disbursing
          and not (p_project_id = any(v_managed_ids))
          and not (p_project_id = any(v_accountant_ids)) then$new$;
  v_old_vis text := $old$       or (v_queue = 'ACCOUNTANT' and r.project_id = any(v_accountant_ids))
       or (v_queue = 'SUPERVISORY' and v_is_sup)
       or (
         v_queue = 'ALL'
         and (
           v_is_sup
           or r.project_id = any(v_accountant_ids)
           or (r.created_by_user_id = p_app_user_id and r.project_id = any(v_managed_ids))
         )
       )$old$;
  v_new_vis text := $new$       or (
         v_queue = 'ACCOUNTANT'
         and (
           r.project_id = any(v_accountant_ids)
           or (
             v_is_disbursing
             and r.request_state = 'APPROVED'
             and r.created_by_user_id is distinct from p_app_user_id
           )
         )
       )
       or (v_queue = 'SUPERVISORY' and v_is_sup)
       or (
         v_queue = 'ALL'
         and (
           v_is_sup
           or r.project_id = any(v_accountant_ids)
           or (
             v_is_disbursing
             and r.request_state = 'APPROVED'
             and r.created_by_user_id is distinct from p_app_user_id
           )
           or (r.created_by_user_id = p_app_user_id and r.project_id = any(v_managed_ids))
         )
       )$new$;
begin
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_sig;

  v_next := replace(v_source, E'\r\n', E'\n');
  if position('v_is_disbursing' in v_next) = 0 then
    if position(v_old_decl in v_next) = 0
       or position(v_old_assign in v_next) = 0
       or position(v_old_q in v_next) = 0
       or position(v_old_p1 in v_next) = 0
       or position(v_old_p2 in v_next) = 0
       or position(v_old_vis in v_next) = 0 then
      raise exception 'disbursing patch drift in salary_advance_list_requests'
        using errcode = '55000';
    end if;
    v_next := replace(v_next, v_old_decl, v_new_decl);
    v_next := replace(v_next, v_old_assign, v_new_assign);
    v_next := replace(v_next, v_old_q, v_new_q);
    v_next := replace(v_next, v_old_p1, v_new_p1);
    v_next := replace(v_next, v_old_p2, v_new_p2);
    v_next := replace(v_next, v_old_vis, v_new_vis);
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
    raise exception 'patch changed security metadata on salary_advance_list_requests'
      using errcode = '55000';
  end if;
end;
$patch_sa_list_requests_disbursing$;

-- 7. Patch `salary_advance_transition_request`, `salary_advance_post_message`,
--    evidence upload RPCs, and worker history/30d summary RPCs in-place
do $patch_sa_disbursing_actions_and_history$
declare
  v_sig regprocedure;
  v_before_owner oid;
  v_before_acl aclitem[];
  v_before_secdef boolean;
  v_before_config text[];
  v_source text;
  v_definition text;
  v_next text;
  v_old_tr text := $old$  if v_action in ('REQUEST_INFO', 'APPROVE', 'REJECT', 'MARK_HANDLED_EXTERNALLY', 'CONFIRM_DISBURSED') then
    -- Self-approval guard: assigned accountant cannot act on a request they created.
    if not v_is_acct or v_req.created_by_user_id = p_app_user_id then
      raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
        using errcode = '42501';
    end if;
    v_actor_role := 'PROJECT_ACCOUNTANT';$old$;
  v_new_tr text := $new$  if v_action = 'CONFIRM_DISBURSED' then
    if not (
         v_is_acct
         or coalesce((v_access->>'can_act_as_disburser')::boolean, false)
       )
       or v_req.created_by_user_id = p_app_user_id then
      raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
        using errcode = '42501';
    end if;
    v_actor_role := 'PROJECT_ACCOUNTANT';
  elsif v_action in ('REQUEST_INFO', 'APPROVE', 'REJECT', 'MARK_HANDLED_EXTERNALLY') then
    -- Self-approval guard: assigned accountant cannot act on a request they created.
    if not v_is_acct or v_req.created_by_user_id = p_app_user_id then
      raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
        using errcode = '42501';
    end if;
    v_actor_role := 'PROJECT_ACCOUNTANT';$new$;
  v_old_msg text := $old$  if not v_is_pm and not v_is_acct then
    raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
      using errcode = '42501';
  end if;$old$;
  v_new_msg text := $new$  if not v_is_pm
     and not v_is_acct
     and not (
       coalesce((v_access->>'can_act_as_disburser')::boolean, false)
       and v_req.request_state = 'APPROVED'
     ) then
    raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
      using errcode = '42501';
  end if;$new$;
  v_old_ev text := $old$         coalesce((v_access->>'is_assigned_project_accountant')::boolean, false)
         and v_req.created_by_user_id is distinct from p_app_user_id
         and coalesce(v_req.payment_method, 'CASH') = 'BANK_TRANSFER'$old$;
  v_new_ev text := $new$         (
           coalesce((v_access->>'is_assigned_project_accountant')::boolean, false)
           or coalesce((v_access->>'can_act_as_disburser')::boolean, false)
         )
         and v_req.created_by_user_id is distinct from p_app_user_id
         and coalesce(v_req.payment_method, 'CASH') = 'BANK_TRANSFER'$new$;
  v_old_pm_only_ev text := $old$  if not coalesce((v_access->>'is_creator_project_manager')::boolean, false) then
    raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
      using errcode = '42501';
  end if;$old$;
  v_new_pm_only_ev text := $new$  if not (
       coalesce((v_access->>'is_creator_project_manager')::boolean, false)
       or (
         (
           coalesce((v_access->>'is_assigned_project_accountant')::boolean, false)
           or coalesce((v_access->>'can_act_as_disburser')::boolean, false)
         )
         and v_req.created_by_user_id is distinct from p_app_user_id
         and coalesce(v_req.payment_method, 'CASH') = 'BANK_TRANSFER'
       )
     ) then
    raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
      using errcode = '42501';
  end if;$new$;
  v_old_hist_sup text := $old$  v_is_supervisory := coalesce((v_access->>'is_supervisory_viewer')::boolean, false);$old$;
  v_new_hist_sup text := $new$  v_is_supervisory := coalesce((v_access->>'is_supervisory_viewer')::boolean, false)
    or (coalesce((v_access->>'can_act_as_disburser')::boolean, false) and p_req.request_state = 'APPROVED');$new$;
  v_new_hist_sup_vreq text := $new$  v_is_supervisory := coalesce((v_access->>'is_supervisory_viewer')::boolean, false)
    or (coalesce((v_access->>'can_act_as_disburser')::boolean, false) and v_req.request_state = 'APPROVED');$new$;
begin
  -- A. salary_advance_transition_request
  v_sig := 'public.salary_advance_transition_request(uuid,uuid,uuid,text,integer,text,text,text)'::regprocedure;
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_sig;

  v_next := replace(v_source, E'\r\n', E'\n');
  if position('can_act_as_disburser' in v_next) = 0 then
    if position(v_old_tr in v_next) = 0 then
      raise exception 'disbursing patch drift in salary_advance_transition_request'
        using errcode = '55000';
    end if;
    v_next := replace(v_next, v_old_tr, v_new_tr);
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

  -- B. salary_advance_post_message
  v_sig := 'public.salary_advance_post_message(uuid,uuid,uuid,integer,text,text,text)'::regprocedure;
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_sig;

  v_next := replace(v_source, E'\r\n', E'\n');
  if position('can_act_as_disburser' in v_next) = 0 then
    if position(v_old_msg in v_next) = 0 then
      raise exception 'disbursing patch drift in salary_advance_post_message'
        using errcode = '55000';
    end if;
    v_next := replace(v_next, v_old_msg, v_new_msg);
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
    raise exception 'patch changed security metadata on salary_advance_post_message'
      using errcode = '55000';
  end if;

  -- C. Reserve, finalize-context, finalize evidence (BANK_TRANSFER bill upload)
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
    if position('can_act_as_disburser' in v_next) = 0 then
      if position(v_old_ev in v_next) > 0 then
        v_next := replace(v_next, v_old_ev, v_new_ev);
      elsif position(v_old_pm_only_ev in v_next) > 0 then
        v_next := replace(v_next, v_old_pm_only_ev, v_new_pm_only_ev);
      else
        raise exception 'disbursing patch drift in %', v_sig
          using errcode = '55000';
      end if;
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

  -- D. 30d worker summary & worker history access for Disbursing Accountant
  v_sig := 'public.salary_advance__internal_worker_30d_summary(public.salary_advance_requests,jsonb,uuid)'::regprocedure;
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_sig;

  v_next := replace(v_source, E'\r\n', E'\n');
  if position('can_act_as_disburser' in v_next) = 0 then
    if position(v_old_hist_sup in v_next) = 0 then
      raise exception 'disbursing patch drift in salary_advance__internal_worker_30d_summary'
        using errcode = '55000';
    end if;
    v_next := replace(v_next, v_old_hist_sup, v_new_hist_sup);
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
    raise exception 'patch changed security metadata on salary_advance__internal_worker_30d_summary'
      using errcode = '55000';
  end if;

  v_sig := 'public.salary_advance_list_worker_history(uuid,uuid,uuid,text,text,date,date,text,integer)'::regprocedure;
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_sig;

  v_next := replace(v_source, E'\r\n', E'\n');
  if position('can_act_as_disburser' in v_next) = 0 then
    if position(v_old_hist_sup in v_next) = 0 then
      raise exception 'disbursing patch drift in salary_advance_list_worker_history'
        using errcode = '55000';
    end if;
    v_next := replace(v_next, v_old_hist_sup, v_new_hist_sup_vreq);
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
    raise exception 'patch changed security metadata on salary_advance_list_worker_history'
      using errcode = '55000';
  end if;
end;
$patch_sa_disbursing_actions_and_history$;

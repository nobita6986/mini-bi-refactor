-- =============================================================================
-- Migration #404: Make Salary Advance initial_content, transition notes/reasons
--                 (REJECT, REQUEST_INFO, PROVIDE_INFO), and Admin/BoD edit
--                 reason optional across the entire Salary Advance workflow.
--
-- Scope (in-place patches, +0 new RPCs, preserving owner/ACL/SECURITY DEFINER):
--   1. Relax `salary_advance_requests_initial_content_chk` to allow empty
--      string '' (0..2000 chars) and set column default '' while keeping NOT NULL.
--   2. Patch `public.salary_advance_create_request(uuid,uuid,text,uuid,text,text,text,text,text)`:
--      Allow null/blank `p_initial_content` -> store '' in `initial_content` and
--      NULL in `salary_advance_events.message_text` (satisfying events check).
--   3. Patch `public.salary_advance_transition_request(uuid,uuid,uuid,text,integer,text,text,text)`:
--      Allow null/blank `p_message_text` for `REQUEST_INFO`, `PROVIDE_INFO`,
--      and `REJECT` (matching `APPROVE`, `WITHDRAW`, `MARK_HANDLED_EXTERNALLY`,
--      `CONFIRM_DISBURSED`).
--   4. Patch `public.salary_advance_admin_edit_request(uuid,uuid,uuid,integer,text,text,text,text,text,text,text,text,text)`:
--      Allow null/blank `p_initial_content` and `p_edit_reason`.
-- =============================================================================

-- 1. Relax `salary_advance_requests.initial_content` check constraint
alter table public.salary_advance_requests
  alter column initial_content set default '';

alter table public.salary_advance_requests
  drop constraint if exists salary_advance_requests_initial_content_chk;

alter table public.salary_advance_requests
  add constraint salary_advance_requests_initial_content_chk
    check (
      pg_catalog.char_length(pg_catalog.btrim(initial_content)) between 0 and 2000
      and initial_content !~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
    );

-- 2. Patch `salary_advance_create_request` in-place
do $patch_sa_create_optional_content$
declare
  v_sig regprocedure :=
    'public.salary_advance_create_request(uuid,uuid,text,uuid,text,text,text,text,text)'::regprocedure;
  v_before_owner oid;
  v_before_acl aclitem[];
  v_before_secdef boolean;
  v_before_config text[];
  v_source text;
  v_definition text;
  v_next text;
  v_old_val text := $old$  v_content := public.salary_advance__internal_validate_text(
    p_initial_content,
    1,
    2000,
    false,
    'SALARY_ADVANCE_CONTENT_INVALID'
  );$old$;
  v_new_val text := $new$  v_content := coalesce(
    public.salary_advance__internal_validate_text(
      p_initial_content,
      1,
      2000,
      true,
      'SALARY_ADVANCE_CONTENT_INVALID'
    ),
    ''
  );$new$;
  v_old_ev text := $old$    'NOT_UPLOADED',
    v_content,
    v_now$old$;
  v_new_ev text := $new$    'NOT_UPLOADED',
    nullif(v_content, ''),
    v_now$new$;
begin
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_sig;

  v_next := replace(v_source, E'\r\n', E'\n');
  if position(v_old_val in v_next) > 0 then
    v_next := replace(v_next, v_old_val, v_new_val);
  elsif position(v_new_val in v_next) = 0 then
    raise exception 'optional content validate drift in salary_advance_create_request'
      using errcode = '55000';
  end if;

  if position(v_old_ev in v_next) > 0 then
    v_next := replace(v_next, v_old_ev, v_new_ev);
  elsif position(v_new_ev in v_next) = 0 then
    raise exception 'optional content event drift in salary_advance_create_request'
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
    raise exception 'patch changed security metadata on salary_advance_create_request'
      using errcode = '55000';
  end if;
end;
$patch_sa_create_optional_content$;

-- 3. Patch `salary_advance_transition_request` in-place (optional notes for REQUEST_INFO, PROVIDE_INFO, REJECT)
do $patch_sa_transition_optional_notes$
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
  v_old_req_info text := $old$    v_note := public.salary_advance__internal_validate_text(
      p_message_text,
      1,
      2000,
      false,
      'SALARY_ADVANCE_MESSAGE_REQUIRED'
    );$old$;
  v_new_req_info text := $new$    v_note := public.salary_advance__internal_validate_text(
      p_message_text,
      1,
      2000,
      true,
      'SALARY_ADVANCE_NOTE_INVALID'
    );$new$;
  v_old_reject text := $old$    v_note := public.salary_advance__internal_validate_text(
      p_message_text,
      1,
      1000,
      false,
      'SALARY_ADVANCE_REASON_REQUIRED'
    );$old$;
  v_new_reject text := $new$    v_note := public.salary_advance__internal_validate_text(
      p_message_text,
      1,
      1000,
      true,
      'SALARY_ADVANCE_NOTE_INVALID'
    );$new$;
begin
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_sig;

  v_next := replace(v_source, E'\r\n', E'\n');
  if position(v_old_req_info in v_next) > 0 then
    v_next := replace(v_next, v_old_req_info, v_new_req_info);
  elsif position(v_new_req_info in v_next) = 0 then
    raise exception 'optional info note drift in salary_advance_transition_request'
      using errcode = '55000';
  end if;

  if position(v_old_reject in v_next) > 0 then
    v_next := replace(v_next, v_old_reject, v_new_reject);
  elsif position(v_new_reject in v_next) = 0 then
    raise exception 'optional reject note drift in salary_advance_transition_request'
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
    raise exception 'patch changed security metadata on salary_advance_transition_request'
      using errcode = '55000';
  end if;
end;
$patch_sa_transition_optional_notes$;

-- 4. Patch `salary_advance_admin_edit_request` in-place (optional content & edit_reason)
do $patch_sa_admin_edit_optional_reason$
declare
  v_sig regprocedure :=
    'public.salary_advance_admin_edit_request(uuid,uuid,uuid,integer,text,text,text,text,text,text,text,text,text)'::regprocedure;
  v_before_owner oid;
  v_before_acl aclitem[];
  v_before_secdef boolean;
  v_before_config text[];
  v_source text;
  v_definition text;
  v_next text;
  v_old_val text := $old$  v_content := public.salary_advance__internal_validate_text(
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
  );$old$;
  v_new_val text := $new$  v_content := coalesce(
    public.salary_advance__internal_validate_text(
      p_initial_content,
      1,
      2000,
      true,
      'SALARY_ADVANCE_CONTENT_INVALID'
    ),
    ''
  );
  v_reason := public.salary_advance__internal_validate_text(
    p_edit_reason,
    1,
    1000,
    true,
    'SALARY_ADVANCE_NOTE_INVALID'
  );$new$;
  v_old_audit text := $old$  v_audit_text := pg_catalog.left(
    pg_catalog.array_to_string(v_changes, ' | ') || ' | Lý do: ' || v_reason,
    2000
  );$old$;
  v_new_audit text := $new$  v_audit_text := pg_catalog.left(
    pg_catalog.array_to_string(v_changes, ' | ')
    || case when v_reason is not null then ' | Lý do: ' || v_reason else '' end,
    2000
  );$new$;
begin
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_sig;

  v_next := replace(v_source, E'\r\n', E'\n');
  if position(v_old_val in v_next) > 0 then
    v_next := replace(v_next, v_old_val, v_new_val);
  elsif position(v_new_val in v_next) = 0 then
    raise exception 'optional content/reason drift in salary_advance_admin_edit_request'
      using errcode = '55000';
  end if;

  if position(v_old_audit in v_next) > 0 then
    v_next := replace(v_next, v_old_audit, v_new_audit);
  elsif position(v_new_audit in v_next) = 0 then
    raise exception 'optional audit drift in salary_advance_admin_edit_request'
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
    raise exception 'patch changed security metadata on salary_advance_admin_edit_request'
      using errcode = '55000';
  end if;
end;
$patch_sa_admin_edit_optional_reason$;

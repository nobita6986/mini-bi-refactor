-- =============================================================================
-- Personal Appearance Preferences per Internal BI Account (app_user_id):
--   - Syncs layout_preference, color_mode_preference, theme_id, hidden_theme_ids
--     across devices/browsers per internal active app_user_id
--   - Prevents cross-account skin/layout leakage on shared browsers
--   - Strict FORCE ROW LEVEL SECURITY, 0 permissive policies, 0 table grants
--   - SECURITY DEFINER, locked search_path, service_role-only EXECUTE
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. Table & RLS Hardening
-- -----------------------------------------------------------------------------

create table if not exists public.user_appearance_preferences (
  app_user_id uuid primary key
    references public.direct_entry_app_users(app_user_id) on delete cascade,
  layout_preference text not null default 'system'
    constraint user_appearance_preferences_layout_chk check (
      layout_preference in ('system', 'topnav', 'sidebar')
    ),
  color_mode_preference text not null default 'system'
    constraint user_appearance_preferences_mode_chk check (
      color_mode_preference in ('system', 'light', 'dark')
    ),
  theme_id text null
    constraint user_appearance_preferences_theme_chk check (
      theme_id is null or (
        pg_catalog.length(pg_catalog.btrim(theme_id)) between 1 and 64
        and theme_id !~ '[[:cntrl:]]'
      )
    ),
  hidden_theme_ids text[] not null default array[]::text[]
    constraint user_appearance_preferences_hidden_chk check (
      coalesce(pg_catalog.array_length(hidden_theme_ids, 1), 0) <= 64
    ),
  updated_at timestamptz not null default pg_catalog.clock_timestamp()
);

alter table public.user_appearance_preferences enable row level security;
alter table public.user_appearance_preferences force row level security;

revoke all on table public.user_appearance_preferences
  from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 2. Service-Role RPCs (SECURITY DEFINER, locked search_path)
-- -----------------------------------------------------------------------------

create or replace function public.user_appearance_preferences_get_v1(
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
  v_is_internal_active boolean := false;
  v_pref public.user_appearance_preferences%rowtype;
begin
  if p_auth_subject is not null and p_app_user_id is not null then
    select exists (
      select 1
        from public.direct_entry_app_users u
       where u.app_user_id = p_app_user_id
         and u.auth_subject = p_auth_subject
         and u.enabled = true
         and not exists (
           select 1 from public.partner_accounts pa where pa.app_user_id = u.app_user_id
         )
         and not exists (
           select 1 from public.worker_accounts wa where wa.app_user_id = u.app_user_id
         )
         and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
    )
      into v_is_internal_active;
  end if;

  if not coalesce(v_is_internal_active, false) then
    return pg_catalog.jsonb_build_object(
      'found', false,
      'layout_preference', 'system',
      'color_mode_preference', 'system',
      'theme_id', null,
      'hidden_theme_ids', '[]'::jsonb
    );
  end if;

  select *
    into v_pref
    from public.user_appearance_preferences pref
   where pref.app_user_id = p_app_user_id;

  if not found then
    return pg_catalog.jsonb_build_object(
      'found', false,
      'layout_preference', 'system',
      'color_mode_preference', 'system',
      'theme_id', null,
      'hidden_theme_ids', '[]'::jsonb
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'found', true,
    'layout_preference', v_pref.layout_preference,
    'color_mode_preference', v_pref.color_mode_preference,
    'theme_id', v_pref.theme_id,
    'hidden_theme_ids', pg_catalog.to_jsonb(v_pref.hidden_theme_ids)
  );
end;
$function$;

revoke all on function public.user_appearance_preferences_get_v1(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.user_appearance_preferences_get_v1(uuid, uuid)
  to service_role;

create or replace function public.user_appearance_preferences_save_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_layout_preference text,
  p_color_mode_preference text,
  p_theme_id text,
  p_hidden_theme_ids text[]
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_is_internal_active boolean := false;
  v_layout text;
  v_mode text;
  v_theme_id text := null;
  v_hidden text[] := array[]::text[];
  v_raw_item text;
  v_item text;
begin
  if p_auth_subject is not null and p_app_user_id is not null then
    select exists (
      select 1
        from public.direct_entry_app_users u
       where u.app_user_id = p_app_user_id
         and u.auth_subject = p_auth_subject
         and u.enabled = true
         and not exists (
           select 1 from public.partner_accounts pa where pa.app_user_id = u.app_user_id
         )
         and not exists (
           select 1 from public.worker_accounts wa where wa.app_user_id = u.app_user_id
         )
         and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
    )
      into v_is_internal_active;
  end if;

  if not coalesce(v_is_internal_active, false) then
    raise exception 'APPEARANCE_PREFERENCES_FORBIDDEN' using errcode = '42501';
  end if;

  if p_layout_preference is null then
    raise exception 'APPEARANCE_PREFERENCES_INVALID' using errcode = '22023';
  end if;
  v_layout := pg_catalog.btrim(p_layout_preference);
  if v_layout not in ('system', 'topnav', 'sidebar') then
    raise exception 'APPEARANCE_PREFERENCES_INVALID' using errcode = '22023';
  end if;

  if p_color_mode_preference is null then
    raise exception 'APPEARANCE_PREFERENCES_INVALID' using errcode = '22023';
  end if;
  v_mode := pg_catalog.btrim(p_color_mode_preference);
  if v_mode not in ('system', 'light', 'dark') then
    raise exception 'APPEARANCE_PREFERENCES_INVALID' using errcode = '22023';
  end if;

  if p_theme_id is not null then
    if p_theme_id ~ '[[:cntrl:]]' then
      raise exception 'APPEARANCE_PREFERENCES_INVALID' using errcode = '22023';
    end if;
    v_theme_id := pg_catalog.btrim(p_theme_id);
    if pg_catalog.length(v_theme_id) < 1 or pg_catalog.length(v_theme_id) > 64 then
      raise exception 'APPEARANCE_PREFERENCES_INVALID' using errcode = '22023';
    end if;
  end if;

  if p_hidden_theme_ids is not null then
    if coalesce(pg_catalog.array_length(p_hidden_theme_ids, 1), 0) > 64 then
      raise exception 'APPEARANCE_PREFERENCES_INVALID' using errcode = '22023';
    end if;

    foreach v_raw_item in array p_hidden_theme_ids loop
      if v_raw_item is null or v_raw_item ~ '[[:cntrl:]]' then
        continue;
      end if;
      v_item := pg_catalog.btrim(v_raw_item);
      if pg_catalog.length(v_item) < 1 then
        continue;
      end if;
      if pg_catalog.length(v_item) > 64 then
        raise exception 'APPEARANCE_PREFERENCES_INVALID' using errcode = '22023';
      end if;
      if v_theme_id is not null and v_item = v_theme_id then
        continue;
      end if;
      if not (v_item = any(v_hidden)) then
        v_hidden := pg_catalog.array_append(v_hidden, v_item);
      end if;
    end loop;
  end if;

  insert into public.user_appearance_preferences (
    app_user_id,
    layout_preference,
    color_mode_preference,
    theme_id,
    hidden_theme_ids,
    updated_at
  ) values (
    p_app_user_id,
    v_layout,
    v_mode,
    v_theme_id,
    v_hidden,
    pg_catalog.clock_timestamp()
  )
  on conflict (app_user_id) do update
    set layout_preference = excluded.layout_preference,
        color_mode_preference = excluded.color_mode_preference,
        theme_id = excluded.theme_id,
        hidden_theme_ids = excluded.hidden_theme_ids,
        updated_at = excluded.updated_at;

  return pg_catalog.jsonb_build_object(
    'found', true,
    'layout_preference', v_layout,
    'color_mode_preference', v_mode,
    'theme_id', v_theme_id,
    'hidden_theme_ids', pg_catalog.to_jsonb(v_hidden)
  );
end;
$function$;

revoke all on function public.user_appearance_preferences_save_v1(uuid, uuid, text, text, text, text[])
  from public, anon, authenticated, service_role;
grant execute on function public.user_appearance_preferences_save_v1(uuid, uuid, text, text, text, text[])
  to service_role;

-- -----------------------------------------------------------------------------
-- 3. Owner Alignment
-- -----------------------------------------------------------------------------

do $owner_align$
declare
  v_base_owner_oid oid;
  v_base_owner name;
  v_tbl_owner oid;
  v_sig text;
  v_oid oid;
  v_proc_owner oid;
  v_all_sigs constant text[] := array[
    'public.user_appearance_preferences_get_v1(uuid, uuid)',
    'public.user_appearance_preferences_save_v1(uuid, uuid, text, text, text, text[])'
  ];
begin
  select c.relowner, r.rolname
    into v_base_owner_oid, v_base_owner
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entry_app_users'::pg_catalog.regclass;

  if v_base_owner is not null and pg_catalog.pg_has_role(current_user, v_base_owner_oid, 'SET') then
    select c.relowner
      into v_tbl_owner
      from pg_catalog.pg_class c
     where c.oid = 'public.user_appearance_preferences'::pg_catalog.regclass;

    if v_tbl_owner is distinct from v_base_owner_oid then
      execute pg_catalog.format('alter table public.user_appearance_preferences owner to %I', v_base_owner);
    end if;
  end if;

  foreach v_sig in array v_all_sigs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'user_appearance_preferences owner_align failed: missing routine %', v_sig
        using errcode = '55000';
    end if;
    select p.proowner into v_proc_owner from pg_catalog.pg_proc p where p.oid = v_oid;
    if v_base_owner is not null
       and pg_catalog.pg_has_role(current_user, v_base_owner_oid, 'SET')
       and v_proc_owner is distinct from v_base_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_base_owner);
    end if;
  end loop;
end
$owner_align$;

-- -----------------------------------------------------------------------------
-- 4. Fail-Closed Postcheck
-- -----------------------------------------------------------------------------

do $postcheck$
declare
  v_rec record;
  v_con text;
  v_sig text;
  v_oid oid;
  v_overload_count integer := 0;
  v_public_sigs constant text[] := array[
    'public.user_appearance_preferences_get_v1(uuid, uuid)',
    'public.user_appearance_preferences_save_v1(uuid, uuid, text, text, text, text[])'
  ];
begin
  select c.relrowsecurity,
         c.relforcerowsecurity,
         (select count(*)::integer from pg_catalog.pg_policy p where p.polrelid = c.oid) as pol_count
    into v_rec
    from pg_catalog.pg_class c
   where c.oid = 'public.user_appearance_preferences'::pg_catalog.regclass;

  if not coalesce(v_rec.relrowsecurity, false)
     or not coalesce(v_rec.relforcerowsecurity, false)
     or coalesce(v_rec.pol_count, -1) <> 0 then
    raise exception 'POSTCHECK_RLS_INVALID: public.user_appearance_preferences'
      using errcode = '55000';
  end if;

  if pg_catalog.has_table_privilege('public', 'public.user_appearance_preferences'::pg_catalog.regclass, 'SELECT, INSERT, UPDATE, DELETE')
     or pg_catalog.has_table_privilege('anon', 'public.user_appearance_preferences'::pg_catalog.regclass, 'SELECT, INSERT, UPDATE, DELETE')
     or pg_catalog.has_table_privilege('authenticated', 'public.user_appearance_preferences'::pg_catalog.regclass, 'SELECT, INSERT, UPDATE, DELETE')
     or pg_catalog.has_table_privilege('service_role', 'public.user_appearance_preferences'::pg_catalog.regclass, 'SELECT, INSERT, UPDATE, DELETE') then
    raise exception 'POSTCHECK_TABLE_ACL_LEAK: public.user_appearance_preferences'
      using errcode = '55000';
  end if;

  foreach v_con in array array[
    'user_appearance_preferences_layout_chk',
    'user_appearance_preferences_mode_chk',
    'user_appearance_preferences_theme_chk',
    'user_appearance_preferences_hidden_chk'
  ] loop
    if not exists (
      select 1
        from pg_catalog.pg_constraint con
        join pg_catalog.pg_namespace n on n.oid = con.connamespace
       where n.nspname = 'public'
         and con.conname = v_con
         and con.contype = 'c'
    ) then
      raise exception 'POSTCHECK_MISSING_CONSTRAINT: %', v_con
        using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_public_sigs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'POSTCHECK_MISSING_RPC: %', v_sig
        using errcode = '55000';
    end if;

    select p.prosecdef,
           p.proconfig,
           (r.rolsuper or r.rolbypassrls) as owner_bypassrls
      into v_rec
      from pg_catalog.pg_proc p
      join pg_catalog.pg_roles r on r.oid = p.proowner
     where p.oid = v_oid;

    if not coalesce(v_rec.prosecdef, false)
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[])))
       or not coalesce(v_rec.owner_bypassrls, false) then
      raise exception 'POSTCHECK_UNSAFE_RPC: %', v_sig
        using errcode = '55000';
    end if;

    if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'POSTCHECK_RPC_ACL_DRIFT: %', v_sig
        using errcode = '55000';
    end if;
  end loop;

  select pg_catalog.count(*)::integer
    into v_overload_count
    from (
      select p.proname
        from pg_catalog.pg_proc p
        join pg_catalog.pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public'
         and p.proname like 'user\_appearance\_preferences\_%' escape '\'
       group by p.proname
      having pg_catalog.count(*) > 1
    ) ov;

  if v_overload_count > 0 then
    raise exception 'POSTCHECK_OVERLOAD_DETECTED: public.user_appearance_preferences_*'
      using errcode = '55000';
  end if;
end
$postcheck$;

commit;

-- =============================================================================
-- Organization Maintenance Mode (Web BI & Public Jobs / Worker / Partner Portal)
--   - Singleton config table `public.org_maintenance_settings` (id = 1)
--   - Strict ENABLE + FORCE ROW LEVEL SECURITY (0 policies, 0 table grants)
--   - SECURITY DEFINER service_role-only RPCs with locked search_path
--   - Admin RPCs reuse `public.org_appearance__internal_assert_admin_actor`
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. Singleton Settings Table
-- -----------------------------------------------------------------------------

create table if not exists public.org_maintenance_settings (
  id smallint primary key default 1
    constraint org_maintenance_settings_singleton_chk check (id = 1),
  bi_enabled boolean not null default false,
  bi_message text not null default 'Hệ thống đang bảo trì. Vui lòng quay lại sau.'
    constraint org_maintenance_settings_bi_message_chk check (
      pg_catalog.length(pg_catalog.btrim(bi_message)) between 1 and 500
    ),
  portal_enabled boolean not null default false,
  portal_message text not null default 'Hệ thống đang bảo trì. Vui lòng quay lại sau.'
    constraint org_maintenance_settings_portal_message_chk check (
      pg_catalog.length(pg_catalog.btrim(portal_message)) between 1 and 500
    ),
  version integer not null default 1
    constraint org_maintenance_settings_version_chk check (version >= 1),
  updated_by uuid null,
  updated_at timestamptz not null default now()
);

alter table public.org_maintenance_settings enable row level security;
alter table public.org_maintenance_settings force row level security;
revoke all on table public.org_maintenance_settings
  from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 2. Idempotent Seed (id = 1)
-- -----------------------------------------------------------------------------

insert into public.org_maintenance_settings (id)
values (1)
on conflict (id) do nothing;

-- -----------------------------------------------------------------------------
-- 3. Service RPCs (SECURITY DEFINER, service_role-only)
-- -----------------------------------------------------------------------------

create or replace function public.org_maintenance_get_public_v1()
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select jsonb_build_object(
    'bi_enabled', m.bi_enabled,
    'bi_message', m.bi_message,
    'portal_enabled', m.portal_enabled,
    'portal_message', m.portal_message,
    'version', m.version,
    'updated_by', m.updated_by,
    'updated_by_name', null::text,
    'updated_at', m.updated_at
  )
  from public.org_maintenance_settings m
  where m.id = 1;
$function$;

revoke all on function public.org_maintenance_get_public_v1()
  from public, anon, authenticated, service_role;
grant execute on function public.org_maintenance_get_public_v1()
  to service_role;

create or replace function public.org_maintenance_admin_get_v1(
  p_actor_user_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_result jsonb;
begin
  perform public.org_appearance__internal_assert_admin_actor(p_actor_user_id);

  if pg_catalog.to_regclass('public.direct_entry_app_users') is not null then
    execute $sql$
      select jsonb_build_object(
        'bi_enabled', m.bi_enabled,
        'bi_message', m.bi_message,
        'portal_enabled', m.portal_enabled,
        'portal_message', m.portal_message,
        'version', m.version,
        'updated_by', m.updated_by,
        'updated_by_name', u.display_name,
        'updated_at', m.updated_at
      )
      from public.org_maintenance_settings m
      left join public.direct_entry_app_users u
        on u.app_user_id = m.updated_by
      where m.id = 1
    $sql$
      into v_result;
  else
    select jsonb_build_object(
      'bi_enabled', m.bi_enabled,
      'bi_message', m.bi_message,
      'portal_enabled', m.portal_enabled,
      'portal_message', m.portal_message,
      'version', m.version,
      'updated_by', m.updated_by,
      'updated_by_name', null::text,
      'updated_at', m.updated_at
    )
      into v_result
      from public.org_maintenance_settings m
     where m.id = 1;
  end if;

  if v_result is null then
    raise exception 'ORG_MAINTENANCE_UNAVAILABLE' using errcode = 'P0002';
  end if;

  return v_result;
end;
$function$;

revoke all on function public.org_maintenance_admin_get_v1(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.org_maintenance_admin_get_v1(uuid)
  to service_role;

create or replace function public.org_maintenance_update_v1(
  p_actor_user_id uuid,
  p_expected_version integer,
  p_bi_enabled boolean,
  p_bi_message text,
  p_portal_enabled boolean,
  p_portal_message text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_row public.org_maintenance_settings%rowtype;
  v_bi_message text;
  v_portal_message text;
begin
  perform public.org_appearance__internal_assert_admin_actor(p_actor_user_id);

  if p_expected_version is null or p_expected_version < 1 then
    raise exception 'ORG_MAINTENANCE_VALIDATION_ERROR' using errcode = '22023';
  end if;

  if p_bi_enabled is null or p_portal_enabled is null then
    raise exception 'ORG_MAINTENANCE_VALIDATION_ERROR' using errcode = '22023';
  end if;

  v_bi_message := pg_catalog.btrim(coalesce(p_bi_message, ''));
  if pg_catalog.length(v_bi_message) < 1
     or pg_catalog.length(v_bi_message) > 500
     or v_bi_message ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]' then
    raise exception 'ORG_MAINTENANCE_VALIDATION_ERROR' using errcode = '22023';
  end if;

  v_portal_message := pg_catalog.btrim(coalesce(p_portal_message, ''));
  if pg_catalog.length(v_portal_message) < 1
     or pg_catalog.length(v_portal_message) > 500
     or v_portal_message ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]' then
    raise exception 'ORG_MAINTENANCE_VALIDATION_ERROR' using errcode = '22023';
  end if;

  select *
    into v_row
    from public.org_maintenance_settings m
   where m.id = 1
     for update;

  if not found then
    raise exception 'ORG_MAINTENANCE_UNAVAILABLE' using errcode = 'P0002';
  end if;

  if v_row.version <> p_expected_version then
    raise exception 'ORG_MAINTENANCE_VERSION_CONFLICT:%', v_row.version
      using errcode = 'PT409';
  end if;

  update public.org_maintenance_settings
     set bi_enabled = p_bi_enabled,
         bi_message = v_bi_message,
         portal_enabled = p_portal_enabled,
         portal_message = v_portal_message,
         version = v_row.version + 1,
         updated_by = p_actor_user_id,
         updated_at = pg_catalog.clock_timestamp()
   where id = 1;

  return public.org_maintenance_admin_get_v1(p_actor_user_id);
end;
$function$;

revoke all on function public.org_maintenance_update_v1(uuid, integer, boolean, text, boolean, text)
  from public, anon, authenticated, service_role;
grant execute on function public.org_maintenance_update_v1(uuid, integer, boolean, text, boolean, text)
  to service_role;

commit;

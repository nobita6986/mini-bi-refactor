-- =============================================================================
-- Web BI Layout Selection & JSON Skin Packages (PR 3):
--   - Extends org_branding_assets to allow 'skin_raster' (PNG/WebP <= 2MB)
--   - Adds layout_id ('topnav' | 'sidebar') to org_theme_settings
--   - Relaxes static theme ID checks on org_theme_settings so enabled/default
--     themes may reference installed custom packages in org_skin_packages
--   - Adds org_skin_packages with strict FORCE RLS (0 policies, 0 table grants)
--   - Updates public/admin RPCs and adds v2 theme/layout + skin package RPCs
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. Extend org_branding_assets for 'skin_raster'
-- -----------------------------------------------------------------------------

alter table public.org_branding_assets
  drop constraint if exists org_branding_assets_kind_chk,
  drop constraint if exists org_branding_assets_kind_mime_chk;

alter table public.org_branding_assets
  add constraint org_branding_assets_kind_chk
    check (kind in ('logo', 'favicon', 'skin_raster')),
  add constraint org_branding_assets_kind_mime_chk
    check (
      (kind in ('logo', 'skin_raster') and mime_type in ('image/png', 'image/webp'))
      or (kind = 'favicon' and mime_type in ('image/png', 'image/x-icon'))
    );

-- -----------------------------------------------------------------------------
-- 2. Extend org_theme_settings with layout_id & dynamic skin package support
-- -----------------------------------------------------------------------------

alter table public.org_theme_settings
  add column if not exists layout_id text not null default 'topnav'
    constraint org_theme_settings_layout_chk check (layout_id in ('topnav', 'sidebar'));

alter table public.org_theme_settings
  drop constraint if exists org_theme_settings_enabled_subset_chk,
  drop constraint if exists org_theme_settings_default_valid_chk;

-- -----------------------------------------------------------------------------
-- 3. Create org_skin_packages (FORCE RLS, 0 policies, 0 table grants)
-- -----------------------------------------------------------------------------

create table if not exists public.org_skin_packages (
  skin_id text primary key
    constraint org_skin_packages_id_chk check (
      skin_id ~ '^[a-z0-9][a-z0-9-]{1,47}$'
      and skin_id not in (
        'hr-partner',
        'royal-navy',
        'ocean-trust',
        'emerald-growth',
        'violet-future',
        'executive-gold'
      )
    ),
  schema_version integer not null
    constraint org_skin_packages_schema_chk check (schema_version = 1),
  name text not null
    constraint org_skin_packages_name_chk check (
      pg_catalog.length(pg_catalog.btrim(name)) between 1 and 60
      and name !~ '[\x00-\x1F\x7F]'
    ),
  supported_layouts text[] not null
    constraint org_skin_packages_layouts_chk check (
      supported_layouts <@ array['topnav', 'sidebar']::text[]
      and coalesce(pg_catalog.array_length(supported_layouts, 1), 0) >= 1
    ),
  manifest_json jsonb not null,
  background_asset_id uuid null
    references public.org_branding_assets(asset_id) on delete restrict,
  enabled boolean not null default false,
  created_by uuid null,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_by uuid null,
  updated_at timestamptz not null default pg_catalog.clock_timestamp()
);

create index if not exists org_skin_packages_enabled_created_idx
  on public.org_skin_packages (enabled, created_at asc, skin_id asc);

alter table public.org_skin_packages enable row level security;
alter table public.org_skin_packages force row level security;
revoke all on table public.org_skin_packages
  from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 4. Update Public & Admin Read RPCs + Asset Registration RPC
-- -----------------------------------------------------------------------------

create or replace function public.org_appearance_get_public_v1()
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select jsonb_build_object(
    'branding', jsonb_build_object(
      'brand_name', rev.brand_name,
      'app_title', rev.app_title,
      'logo_asset_id', rev.logo_asset_id,
      'logo_sha256', logo_asset.sha256,
      'logo_mime_type', logo_asset.mime_type,
      'logo_width', logo_asset.width,
      'logo_height', logo_asset.height,
      'favicon_asset_id', rev.favicon_asset_id,
      'favicon_sha256', fav_asset.sha256,
      'favicon_mime_type', fav_asset.mime_type,
      'favicon_width', fav_asset.width,
      'favicon_height', fav_asset.height,
      'revision_number', rev.revision_number,
      'version', bs.version
    ),
    'theme', jsonb_build_object(
      'layout_id', ts.layout_id,
      'default_theme_id', ts.default_theme_id,
      'enabled_theme_ids', to_jsonb(ts.enabled_theme_ids),
      'allow_user_theme_override', ts.allow_user_theme_override,
      'version', ts.version
    ),
    'skins', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'skin_id', sp.skin_id,
          'schema_version', sp.schema_version,
          'name', sp.name,
          'supported_layouts', to_jsonb(sp.supported_layouts),
          'tokens', sp.manifest_json->'tokens',
          'background_asset_id', sp.background_asset_id,
          'background_sha256', bg_asset.sha256,
          'enabled', sp.enabled,
          'created_at', sp.created_at
        )
        order by sp.created_at asc, sp.skin_id asc
      )
      from public.org_skin_packages sp
      left join public.org_branding_assets bg_asset
        on bg_asset.asset_id = sp.background_asset_id
      where sp.enabled = true
    ), '[]'::jsonb)
  )
  from public.org_branding_state bs
  join public.org_branding_revisions rev
    on rev.revision_id = bs.active_revision_id
  left join public.org_branding_assets logo_asset
    on logo_asset.asset_id = rev.logo_asset_id
  left join public.org_branding_assets fav_asset
    on fav_asset.asset_id = rev.favicon_asset_id
  cross join public.org_theme_settings ts
  where bs.id = 1
    and ts.id = 1;
$function$;

revoke all on function public.org_appearance_get_public_v1()
  from public, anon, authenticated, service_role;
grant execute on function public.org_appearance_get_public_v1()
  to service_role;

create or replace function public.org_branding_get_asset_v1(
  p_asset_id uuid
)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select case
    when p_asset_id is null then null::jsonb
    else (
      select jsonb_build_object(
        'asset_id', a.asset_id,
        'kind', a.kind,
        'object_key', a.object_key,
        'mime_type', a.mime_type,
        'byte_size', a.byte_size,
        'width', a.width,
        'height', a.height,
        'sha256', a.sha256
      )
      from public.org_branding_assets a
      where a.asset_id = p_asset_id
        and (
          exists (
            select 1
              from public.org_branding_state bs
              join public.org_branding_revisions rev
                on rev.revision_id = bs.active_revision_id
             where bs.id = 1
               and (rev.logo_asset_id = a.asset_id or rev.favicon_asset_id = a.asset_id)
          )
          or exists (
            select 1
              from public.org_skin_packages sp
             where sp.enabled = true
               and sp.background_asset_id = a.asset_id
          )
        )
    )
  end;
$function$;

revoke all on function public.org_branding_get_asset_v1(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.org_branding_get_asset_v1(uuid)
  to service_role;

create or replace function public.org_appearance_admin_get_v1(
  p_actor_user_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_public jsonb;
  v_revisions jsonb := '[]'::jsonb;
  v_skins jsonb := '[]'::jsonb;
begin
  perform public.org_appearance__internal_assert_admin_actor(p_actor_user_id);

  v_public := public.org_appearance_get_public_v1();

  if pg_catalog.to_regclass('public.direct_entry_app_users') is not null then
    execute $sql$
      select coalesce(jsonb_agg(item order by rev_no desc), '[]'::jsonb)
        from (
          select r.revision_number as rev_no,
                 jsonb_build_object(
                   'revision_id', r.revision_id,
                   'revision_number', r.revision_number,
                   'brand_name', r.brand_name,
                   'app_title', r.app_title,
                   'logo_asset_id', r.logo_asset_id,
                   'logo_sha256', logo_asset.sha256,
                   'favicon_asset_id', r.favicon_asset_id,
                   'favicon_sha256', fav_asset.sha256,
                   'source_revision_id', r.source_revision_id,
                   'created_by', r.created_by,
                   'created_by_name', u.display_name,
                   'created_at', r.created_at,
                   'is_active', (r.revision_id = bs.active_revision_id)
                 ) as item
            from public.org_branding_revisions r
            join public.org_branding_state bs on bs.id = 1
            left join public.org_branding_assets logo_asset on logo_asset.asset_id = r.logo_asset_id
            left join public.org_branding_assets fav_asset on fav_asset.asset_id = r.favicon_asset_id
            left join public.direct_entry_app_users u on u.app_user_id = r.created_by
           order by r.revision_number desc
           limit 20
        ) t
    $sql$
      into v_revisions;
  else
    select coalesce(jsonb_agg(item order by rev_no desc), '[]'::jsonb)
      into v_revisions
      from (
        select r.revision_number as rev_no,
               jsonb_build_object(
                 'revision_id', r.revision_id,
                 'revision_number', r.revision_number,
                 'brand_name', r.brand_name,
                 'app_title', r.app_title,
                 'logo_asset_id', r.logo_asset_id,
                 'logo_sha256', logo_asset.sha256,
                 'favicon_asset_id', r.favicon_asset_id,
                 'favicon_sha256', fav_asset.sha256,
                 'source_revision_id', r.source_revision_id,
                 'created_by', r.created_by,
                 'created_by_name', null::text,
                 'created_at', r.created_at,
                 'is_active', (r.revision_id = bs.active_revision_id)
               ) as item
          from public.org_branding_revisions r
          join public.org_branding_state bs on bs.id = 1
          left join public.org_branding_assets logo_asset on logo_asset.asset_id = r.logo_asset_id
          left join public.org_branding_assets fav_asset on fav_asset.asset_id = r.favicon_asset_id
         order by r.revision_number desc
         limit 20
      ) t;
  end if;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'skin_id', sp.skin_id,
      'schema_version', sp.schema_version,
      'name', sp.name,
      'supported_layouts', to_jsonb(sp.supported_layouts),
      'tokens', sp.manifest_json->'tokens',
      'background_asset_id', sp.background_asset_id,
      'background_sha256', bg_asset.sha256,
      'enabled', sp.enabled,
      'created_at', sp.created_at
    )
    order by sp.created_at asc, sp.skin_id asc
  ), '[]'::jsonb)
    into v_skins
    from public.org_skin_packages sp
    left join public.org_branding_assets bg_asset
      on bg_asset.asset_id = sp.background_asset_id;

  return coalesce(v_public, '{}'::jsonb) || jsonb_build_object(
    'revisions', coalesce(v_revisions, '[]'::jsonb),
    'skins', coalesce(v_skins, '[]'::jsonb)
  );
end;
$function$;

revoke all on function public.org_appearance_admin_get_v1(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.org_appearance_admin_get_v1(uuid)
  to service_role;

create or replace function public.org_branding_register_asset_v1(
  p_actor_user_id uuid,
  p_asset_id uuid,
  p_kind text,
  p_object_key text,
  p_mime_type text,
  p_byte_size integer,
  p_width integer,
  p_height integer,
  p_sha256 text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_asset_id uuid := coalesce(p_asset_id, gen_random_uuid());
  v_object_key text;
  v_sha256 text;
  v_inserted public.org_branding_assets%rowtype;
begin
  perform public.org_appearance__internal_assert_admin_actor(p_actor_user_id);

  if p_kind is null or p_kind not in ('logo', 'favicon', 'skin_raster') then
    raise exception 'BRANDING_ASSET_INVALID' using errcode = '22023';
  end if;

  if p_kind in ('logo', 'skin_raster') and p_mime_type not in ('image/png', 'image/webp') then
    raise exception 'BRANDING_ASSET_INVALID' using errcode = '22023';
  end if;

  if p_kind = 'favicon' and p_mime_type not in ('image/png', 'image/x-icon') then
    raise exception 'BRANDING_ASSET_INVALID' using errcode = '22023';
  end if;

  v_object_key := pg_catalog.btrim(coalesce(p_object_key, ''));
  if pg_catalog.length(v_object_key) = 0 or pg_catalog.length(v_object_key) > 512 or v_object_key ~ '[\x00-\x1F\x7F]' then
    raise exception 'BRANDING_ASSET_INVALID' using errcode = '22023';
  end if;

  if p_byte_size is null or p_byte_size <= 0 then
    raise exception 'BRANDING_ASSET_INVALID' using errcode = '22023';
  end if;

  if (p_kind in ('logo', 'skin_raster') and p_byte_size > 2097152)
     or (p_kind = 'favicon' and p_byte_size > 524288) then
    raise exception 'BRANDING_ASSET_TOO_LARGE' using errcode = '22023';
  end if;

  v_sha256 := pg_catalog.lower(pg_catalog.btrim(coalesce(p_sha256, '')));
  if v_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'BRANDING_ASSET_INVALID' using errcode = '22023';
  end if;

  if p_width is not null and (p_width < 16 or p_width > 4096) then
    raise exception 'BRANDING_ASSET_INVALID' using errcode = '22023';
  end if;

  if p_height is not null and (p_height < 16 or p_height > 4096) then
    raise exception 'BRANDING_ASSET_INVALID' using errcode = '22023';
  end if;

  insert into public.org_branding_assets (
    asset_id,
    kind,
    object_key,
    mime_type,
    byte_size,
    width,
    height,
    sha256,
    created_by
  ) values (
    v_asset_id,
    p_kind,
    v_object_key,
    p_mime_type,
    p_byte_size,
    p_width,
    p_height,
    v_sha256,
    p_actor_user_id
  )
  returning * into v_inserted;

  return jsonb_build_object(
    'asset_id', v_inserted.asset_id,
    'kind', v_inserted.kind,
    'object_key', v_inserted.object_key,
    'mime_type', v_inserted.mime_type,
    'byte_size', v_inserted.byte_size,
    'width', v_inserted.width,
    'height', v_inserted.height,
    'sha256', v_inserted.sha256
  );
end;
$function$;

revoke all on function public.org_branding_register_asset_v1(uuid, uuid, text, text, text, integer, integer, integer, text)
  from public, anon, authenticated, service_role;
grant execute on function public.org_branding_register_asset_v1(uuid, uuid, text, text, text, integer, integer, integer, text)
  to service_role;

-- -----------------------------------------------------------------------------
-- 5. Update v1 theme save (preserves layout_id) & add v2 layout+theme save
-- -----------------------------------------------------------------------------

create or replace function public.org_theme_settings_save_v1(
  p_actor_user_id uuid,
  p_expected_version integer,
  p_default_theme_id text,
  p_enabled_theme_ids text[],
  p_allow_user_theme_override boolean
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_theme public.org_theme_settings%rowtype;
  v_canonical constant text[] := array[
    'hr-partner',
    'royal-navy',
    'ocean-trust',
    'emerald-growth',
    'violet-future',
    'executive-gold'
  ]::text[];
  v_deduped_enabled text[];
  v_item text;
begin
  perform public.org_appearance__internal_assert_admin_actor(p_actor_user_id);

  if p_expected_version is null or p_expected_version < 1 then
    raise exception 'APPEARANCE_VALIDATION_ERROR' using errcode = '22023';
  end if;

  if p_enabled_theme_ids is null or coalesce(pg_catalog.array_length(p_enabled_theme_ids, 1), 0) < 1 then
    raise exception 'APPEARANCE_VALIDATION_ERROR' using errcode = '22023';
  end if;

  if p_allow_user_theme_override is null then
    raise exception 'APPEARANCE_VALIDATION_ERROR' using errcode = '22023';
  end if;

  v_deduped_enabled := array[]::text[];
  foreach v_item in array p_enabled_theme_ids loop
    if v_item is null or not (v_item = any(v_canonical)) then
      raise exception 'APPEARANCE_VALIDATION_ERROR' using errcode = '22023';
    end if;
    if not (v_item = any(v_deduped_enabled)) then
      v_deduped_enabled := pg_catalog.array_append(v_deduped_enabled, v_item);
    end if;
  end loop;

  if p_default_theme_id is null or not (p_default_theme_id = any(v_deduped_enabled)) then
    raise exception 'APPEARANCE_VALIDATION_ERROR' using errcode = '22023';
  end if;

  select *
    into v_theme
    from public.org_theme_settings ts
   where ts.id = 1
     for update;

  if not found then
    raise exception 'APPEARANCE_UNAVAILABLE' using errcode = 'P0002';
  end if;

  if v_theme.version <> p_expected_version then
    raise exception 'ORG_THEME_VERSION_CONFLICT:%', v_theme.version
      using errcode = 'PT409';
  end if;

  update public.org_theme_settings
     set default_theme_id = p_default_theme_id,
         enabled_theme_ids = v_deduped_enabled,
         allow_user_theme_override = p_allow_user_theme_override,
         version = version + 1,
         updated_by = p_actor_user_id,
         updated_at = pg_catalog.clock_timestamp()
   where id = 1;

  update public.org_skin_packages
     set enabled = false,
         updated_by = p_actor_user_id,
         updated_at = pg_catalog.clock_timestamp()
   where enabled = true;

  return public.org_appearance_admin_get_v1(p_actor_user_id);
end;
$function$;

revoke all on function public.org_theme_settings_save_v1(uuid, integer, text, text[], boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.org_theme_settings_save_v1(uuid, integer, text, text[], boolean)
  to service_role;

create or replace function public.org_theme_layout_settings_save_v2(
  p_actor_user_id uuid,
  p_expected_version integer,
  p_layout_id text,
  p_default_theme_id text,
  p_enabled_theme_ids text[],
  p_allow_user_theme_override boolean
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_theme public.org_theme_settings%rowtype;
  v_canonical constant text[] := array[
    'hr-partner',
    'royal-navy',
    'ocean-trust',
    'emerald-growth',
    'violet-future',
    'executive-gold'
  ]::text[];
  v_deduped_enabled text[];
  v_item text;
  v_supported_layouts text[];
begin
  perform public.org_appearance__internal_assert_admin_actor(p_actor_user_id);

  if p_expected_version is null or p_expected_version < 1 then
    raise exception 'APPEARANCE_VALIDATION_ERROR' using errcode = '22023';
  end if;

  if p_layout_id is null or p_layout_id not in ('topnav', 'sidebar') then
    raise exception 'APPEARANCE_VALIDATION_ERROR' using errcode = '22023';
  end if;

  if p_enabled_theme_ids is null or coalesce(pg_catalog.array_length(p_enabled_theme_ids, 1), 0) < 1 then
    raise exception 'APPEARANCE_VALIDATION_ERROR' using errcode = '22023';
  end if;

  if p_allow_user_theme_override is null then
    raise exception 'APPEARANCE_VALIDATION_ERROR' using errcode = '22023';
  end if;

  v_deduped_enabled := array[]::text[];
  foreach v_item in array p_enabled_theme_ids loop
    if v_item is null or pg_catalog.btrim(v_item) = '' then
      raise exception 'APPEARANCE_VALIDATION_ERROR' using errcode = '22023';
    end if;
    if not (v_item = any(v_deduped_enabled)) then
      v_deduped_enabled := pg_catalog.array_append(v_deduped_enabled, v_item);
    end if;
  end loop;

  if p_default_theme_id is null or not (p_default_theme_id = any(v_deduped_enabled)) then
    raise exception 'APPEARANCE_VALIDATION_ERROR' using errcode = '22023';
  end if;

  select *
    into v_theme
    from public.org_theme_settings ts
   where ts.id = 1
     for update;

  if not found then
    raise exception 'APPEARANCE_UNAVAILABLE' using errcode = 'P0002';
  end if;

  if v_theme.version <> p_expected_version then
    raise exception 'ORG_THEME_VERSION_CONFLICT:%', v_theme.version
      using errcode = 'PT409';
  end if;

  foreach v_item in array v_deduped_enabled loop
    if not (v_item = any(v_canonical))
       and not exists (
         select 1
           from public.org_skin_packages sp
          where sp.skin_id = v_item
       ) then
      raise exception 'APPEARANCE_VALIDATION_ERROR' using errcode = '22023';
    end if;
  end loop;

  if not (p_default_theme_id = any(v_canonical)) then
    select sp.supported_layouts
      into v_supported_layouts
      from public.org_skin_packages sp
     where sp.skin_id = p_default_theme_id;

    if not found then
      raise exception 'SKIN_PACKAGE_NOT_FOUND' using errcode = 'P0002';
    end if;

    if not (p_layout_id = any(v_supported_layouts)) then
      raise exception 'SKIN_LAYOUT_INCOMPATIBLE' using errcode = '22023';
    end if;
  end if;

  update public.org_theme_settings
     set layout_id = p_layout_id,
         default_theme_id = p_default_theme_id,
         enabled_theme_ids = v_deduped_enabled,
         allow_user_theme_override = p_allow_user_theme_override,
         version = version + 1,
         updated_by = p_actor_user_id,
         updated_at = pg_catalog.clock_timestamp()
   where id = 1;

  update public.org_skin_packages
     set enabled = (skin_id = any(v_deduped_enabled)),
         updated_by = p_actor_user_id,
         updated_at = pg_catalog.clock_timestamp()
   where enabled is distinct from (skin_id = any(v_deduped_enabled));

  return public.org_appearance_admin_get_v1(p_actor_user_id);
end;
$function$;

revoke all on function public.org_theme_layout_settings_save_v2(uuid, integer, text, text, text[], boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.org_theme_layout_settings_save_v2(uuid, integer, text, text, text[], boolean)
  to service_role;

-- -----------------------------------------------------------------------------
-- 6. Skin Package Install & Delete RPCs
-- -----------------------------------------------------------------------------

create or replace function public.org_skin_package_install_v1(
  p_actor_user_id uuid,
  p_skin_id text,
  p_schema_version integer,
  p_name text,
  p_supported_layouts text[],
  p_manifest_json jsonb,
  p_background_asset_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_canonical constant text[] := array[
    'hr-partner',
    'royal-navy',
    'ocean-trust',
    'emerald-growth',
    'violet-future',
    'executive-gold'
  ]::text[];
  v_skin_id text;
  v_name text;
  v_deduped_layouts text[];
  v_layout text;
  v_asset_kind text;
begin
  perform public.org_appearance__internal_assert_admin_actor(p_actor_user_id);

  v_skin_id := coalesce(p_skin_id, '');
  if v_skin_id = any(v_canonical) then
    raise exception 'SKIN_PACKAGE_BUILTIN_ID_FORBIDDEN' using errcode = '22023';
  end if;

  if v_skin_id !~ '^[a-z0-9][a-z0-9-]{1,47}$' then
    raise exception 'SKIN_PACKAGE_SCHEMA_INVALID' using errcode = '22023';
  end if;

  if p_schema_version is null or p_schema_version <> 1 then
    raise exception 'SKIN_PACKAGE_SCHEMA_INVALID' using errcode = '22023';
  end if;

  v_name := pg_catalog.btrim(coalesce(p_name, ''));
  if pg_catalog.length(v_name) < 1 or pg_catalog.length(v_name) > 60 or v_name ~ '[\x00-\x1F\x7F]' then
    raise exception 'SKIN_PACKAGE_SCHEMA_INVALID' using errcode = '22023';
  end if;

  if p_supported_layouts is null or coalesce(pg_catalog.array_length(p_supported_layouts, 1), 0) < 1 then
    raise exception 'SKIN_PACKAGE_UNSUPPORTED_LAYOUT' using errcode = '22023';
  end if;

  v_deduped_layouts := array[]::text[];
  foreach v_layout in array p_supported_layouts loop
    if v_layout is null or v_layout not in ('topnav', 'sidebar') then
      raise exception 'SKIN_PACKAGE_UNSUPPORTED_LAYOUT' using errcode = '22023';
    end if;
    if not (v_layout = any(v_deduped_layouts)) then
      v_deduped_layouts := pg_catalog.array_append(v_deduped_layouts, v_layout);
    end if;
  end loop;

  if p_manifest_json is null
     or pg_catalog.jsonb_typeof(p_manifest_json) <> 'object'
     or pg_catalog.jsonb_typeof(p_manifest_json->'tokens') <> 'object' then
    raise exception 'SKIN_PACKAGE_SCHEMA_INVALID' using errcode = '22023';
  end if;

  if exists (
    select 1
      from public.org_skin_packages sp
     where sp.skin_id = v_skin_id
  ) then
    raise exception 'SKIN_PACKAGE_ID_CONFLICT' using errcode = '23505';
  end if;

  if p_background_asset_id is not null then
    select a.kind
      into v_asset_kind
      from public.org_branding_assets a
     where a.asset_id = p_background_asset_id;

    if not found then
      raise exception 'BRANDING_ASSET_NOT_FOUND' using errcode = 'P0002';
    end if;

    if v_asset_kind <> 'skin_raster' then
      raise exception 'BRANDING_ASSET_INVALID' using errcode = '22023';
    end if;
  end if;

  insert into public.org_skin_packages (
    skin_id,
    schema_version,
    name,
    supported_layouts,
    manifest_json,
    background_asset_id,
    enabled,
    created_by,
    updated_by
  ) values (
    v_skin_id,
    p_schema_version,
    v_name,
    v_deduped_layouts,
    p_manifest_json,
    p_background_asset_id,
    false,
    p_actor_user_id,
    p_actor_user_id
  );

  return public.org_appearance_admin_get_v1(p_actor_user_id);
exception
  when unique_violation then
    raise exception 'SKIN_PACKAGE_ID_CONFLICT' using errcode = '23505';
end;
$function$;

revoke all on function public.org_skin_package_install_v1(uuid, text, integer, text, text[], jsonb, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.org_skin_package_install_v1(uuid, text, integer, text, text[], jsonb, uuid)
  to service_role;

create or replace function public.org_skin_package_delete_v1(
  p_actor_user_id uuid,
  p_expected_theme_version integer,
  p_skin_id text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_theme public.org_theme_settings%rowtype;
  v_skin public.org_skin_packages%rowtype;
  v_next_enabled text[];
begin
  perform public.org_appearance__internal_assert_admin_actor(p_actor_user_id);

  if p_expected_theme_version is null or p_expected_theme_version < 1 then
    raise exception 'APPEARANCE_VALIDATION_ERROR' using errcode = '22023';
  end if;

  if p_skin_id is null or pg_catalog.btrim(p_skin_id) = '' then
    raise exception 'SKIN_PACKAGE_NOT_FOUND' using errcode = 'P0002';
  end if;

  select *
    into v_theme
    from public.org_theme_settings ts
   where ts.id = 1
     for update;

  if not found then
    raise exception 'APPEARANCE_UNAVAILABLE' using errcode = 'P0002';
  end if;

  if v_theme.version <> p_expected_theme_version then
    raise exception 'ORG_THEME_VERSION_CONFLICT:%', v_theme.version
      using errcode = 'PT409';
  end if;

  select *
    into v_skin
    from public.org_skin_packages sp
   where sp.skin_id = p_skin_id
     for update;

  if not found then
    raise exception 'SKIN_PACKAGE_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_theme.default_theme_id = p_skin_id then
    raise exception 'SKIN_PACKAGE_IN_USE' using errcode = '22023';
  end if;

  v_next_enabled := pg_catalog.array_remove(v_theme.enabled_theme_ids, p_skin_id);
  if coalesce(pg_catalog.array_length(v_next_enabled, 1), 0) < 1 then
    raise exception 'SKIN_PACKAGE_IN_USE' using errcode = '22023';
  end if;

  delete from public.org_skin_packages
   where skin_id = p_skin_id;

  update public.org_theme_settings
     set enabled_theme_ids = v_next_enabled,
         version = version + 1,
         updated_by = p_actor_user_id,
         updated_at = pg_catalog.clock_timestamp()
   where id = 1;

  return public.org_appearance_admin_get_v1(p_actor_user_id);
end;
$function$;

revoke all on function public.org_skin_package_delete_v1(uuid, integer, text)
  from public, anon, authenticated, service_role;
grant execute on function public.org_skin_package_delete_v1(uuid, integer, text)
  to service_role;

commit;

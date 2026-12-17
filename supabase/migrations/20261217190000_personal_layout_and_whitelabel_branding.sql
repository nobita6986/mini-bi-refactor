-- =============================================================================
-- Personal Layout Override & White-label Branding Identity:
--   - Adds allow_user_layout_override to org_theme_settings (default true)
--   - Adds short_name, company_legal_name, support_hotline to org_branding_revisions
--   - Adds support_hotline to portal_branding_revisions (independent from BI)
--   - Updates public/admin read, restore, and history pagination RPCs in place
--   - Adds versioned save RPCs (org_branding_save_revision_v2,
--     org_theme_layout_settings_save_v3, portal_branding_save_revision_v2) while
--     keeping prior v1/v2 signatures intact and backward-compatible
--   - SECURITY DEFINER, locked search_path, service_role-only EXECUTE
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. Schema extensions
-- -----------------------------------------------------------------------------

alter table public.org_theme_settings
  add column if not exists allow_user_layout_override boolean not null default true;

alter table public.org_branding_revisions
  add column if not exists short_name text not null default 'HRP'
    constraint org_branding_revisions_short_name_chk check (
      pg_catalog.length(pg_catalog.btrim(short_name)) between 1 and 24
      and short_name !~ '[[:cntrl:]]'
    ),
  add column if not exists company_legal_name text not null default 'HRPartner'
    constraint org_branding_revisions_company_legal_name_chk check (
      pg_catalog.length(pg_catalog.btrim(company_legal_name)) between 1 and 160
      and company_legal_name !~ '[[:cntrl:]]'
    ),
  add column if not exists support_hotline text not null default '0366 060 116'
    constraint org_branding_revisions_support_hotline_chk check (
      pg_catalog.length(pg_catalog.btrim(support_hotline)) between 0 and 32
      and support_hotline !~ '[[:cntrl:]]'
    );

alter table public.portal_branding_revisions
  add column if not exists support_hotline text not null default '0366 060 116'
    constraint portal_branding_revisions_support_hotline_chk check (
      pg_catalog.length(pg_catalog.btrim(support_hotline)) between 0 and 32
      and support_hotline !~ '[[:cntrl:]]'
    );

-- -----------------------------------------------------------------------------
-- 2. BI Appearance read, save, and restore RPCs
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
      'short_name', rev.short_name,
      'company_legal_name', rev.company_legal_name,
      'support_hotline', rev.support_hotline,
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
      'allow_user_layout_override', ts.allow_user_layout_override,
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
                   'short_name', r.short_name,
                   'company_legal_name', r.company_legal_name,
                   'support_hotline', r.support_hotline,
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
                 'short_name', r.short_name,
                 'company_legal_name', r.company_legal_name,
                 'support_hotline', r.support_hotline,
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

create or replace function public.org_branding_save_revision_v2(
  p_actor_user_id uuid,
  p_expected_version integer,
  p_brand_name text,
  p_app_title text,
  p_logo_asset_id uuid,
  p_favicon_asset_id uuid,
  p_short_name text,
  p_company_legal_name text,
  p_support_hotline text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_state public.org_branding_state%rowtype;
  v_active public.org_branding_revisions%rowtype;
  v_brand_name text;
  v_app_title text;
  v_short_name text;
  v_company_legal_name text;
  v_support_hotline text;
  v_logo_kind text;
  v_fav_kind text;
  v_next_rev_no integer;
  v_new_revision_id uuid;
begin
  perform public.org_appearance__internal_assert_admin_actor(p_actor_user_id);

  if p_expected_version is null or p_expected_version < 1 then
    raise exception 'APPEARANCE_VALIDATION_ERROR' using errcode = '22023';
  end if;

  v_brand_name := pg_catalog.btrim(coalesce(p_brand_name, ''));
  if pg_catalog.length(v_brand_name) < 1 or pg_catalog.length(v_brand_name) > 80 or v_brand_name ~ '[[:cntrl:]]' then
    raise exception 'APPEARANCE_VALIDATION_ERROR' using errcode = '22023';
  end if;

  v_app_title := pg_catalog.btrim(coalesce(p_app_title, ''));
  if pg_catalog.length(v_app_title) < 1 or pg_catalog.length(v_app_title) > 120 or v_app_title ~ '[[:cntrl:]]' then
    raise exception 'APPEARANCE_VALIDATION_ERROR' using errcode = '22023';
  end if;

  if p_short_name is not null then
    v_short_name := pg_catalog.btrim(p_short_name);
    if pg_catalog.length(v_short_name) < 1 or pg_catalog.length(v_short_name) > 24 or v_short_name ~ '[[:cntrl:]]' then
      raise exception 'APPEARANCE_VALIDATION_ERROR' using errcode = '22023';
    end if;
  end if;

  if p_company_legal_name is not null then
    v_company_legal_name := pg_catalog.btrim(p_company_legal_name);
    if pg_catalog.length(v_company_legal_name) < 1 or pg_catalog.length(v_company_legal_name) > 160 or v_company_legal_name ~ '[[:cntrl:]]' then
      raise exception 'APPEARANCE_VALIDATION_ERROR' using errcode = '22023';
    end if;
  end if;

  if p_support_hotline is not null then
    v_support_hotline := pg_catalog.btrim(p_support_hotline);
    if pg_catalog.length(v_support_hotline) > 32 or v_support_hotline ~ '[[:cntrl:]]' then
      raise exception 'APPEARANCE_VALIDATION_ERROR' using errcode = '22023';
    end if;
  end if;

  select *
    into v_state
    from public.org_branding_state bs
   where bs.id = 1
     for update;

  if not found then
    raise exception 'APPEARANCE_UNAVAILABLE' using errcode = 'P0002';
  end if;

  if v_state.version <> p_expected_version then
    raise exception 'ORG_BRANDING_VERSION_CONFLICT:%', v_state.version
      using errcode = 'PT409';
  end if;

  select *
    into v_active
    from public.org_branding_revisions r
   where r.revision_id = v_state.active_revision_id;

  v_short_name := coalesce(v_short_name, v_active.short_name, 'HRP');
  v_company_legal_name := coalesce(v_company_legal_name, v_active.company_legal_name, 'HRPartner');
  v_support_hotline := coalesce(v_support_hotline, v_active.support_hotline, '0366 060 116');

  if p_logo_asset_id is not null then
    select a.kind
      into v_logo_kind
      from public.org_branding_assets a
     where a.asset_id = p_logo_asset_id;

    if not found then
      raise exception 'BRANDING_ASSET_NOT_FOUND' using errcode = 'P0002';
    end if;
    if v_logo_kind <> 'logo' then
      raise exception 'BRANDING_ASSET_INVALID' using errcode = '22023';
    end if;
  end if;

  if p_favicon_asset_id is not null then
    select a.kind
      into v_fav_kind
      from public.org_branding_assets a
     where a.asset_id = p_favicon_asset_id;

    if not found then
      raise exception 'BRANDING_ASSET_NOT_FOUND' using errcode = 'P0002';
    end if;
    if v_fav_kind <> 'favicon' then
      raise exception 'BRANDING_ASSET_INVALID' using errcode = '22023';
    end if;
  end if;

  select coalesce(max(r.revision_number), 0) + 1
    into v_next_rev_no
    from public.org_branding_revisions r;

  insert into public.org_branding_revisions (
    revision_number,
    brand_name,
    short_name,
    company_legal_name,
    support_hotline,
    app_title,
    logo_asset_id,
    favicon_asset_id,
    source_revision_id,
    created_by
  ) values (
    v_next_rev_no,
    v_brand_name,
    v_short_name,
    v_company_legal_name,
    v_support_hotline,
    v_app_title,
    p_logo_asset_id,
    p_favicon_asset_id,
    null,
    p_actor_user_id
  )
  returning revision_id into v_new_revision_id;

  perform pg_catalog.setval(
    pg_catalog.pg_get_serial_sequence('public.org_branding_revisions', 'revision_number'),
    v_next_rev_no,
    true
  );

  update public.org_branding_state
     set active_revision_id = v_new_revision_id,
         version = version + 1,
         updated_by = p_actor_user_id,
         updated_at = pg_catalog.clock_timestamp()
   where id = 1;

  return public.org_appearance_admin_get_v1(p_actor_user_id);
end;
$function$;

revoke all on function public.org_branding_save_revision_v2(uuid, integer, text, text, uuid, uuid, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.org_branding_save_revision_v2(uuid, integer, text, text, uuid, uuid, text, text, text)
  to service_role;

-- Keep v1 signature intact; omitted identity fields preserve the active revision's values.
create or replace function public.org_branding_save_revision_v1(
  p_actor_user_id uuid,
  p_expected_version integer,
  p_brand_name text,
  p_app_title text,
  p_logo_asset_id uuid,
  p_favicon_asset_id uuid
)
returns jsonb
language sql
security definer
set search_path = pg_catalog, public
as $function$
  select public.org_branding_save_revision_v2(
    p_actor_user_id,
    p_expected_version,
    p_brand_name,
    p_app_title,
    p_logo_asset_id,
    p_favicon_asset_id,
    null,
    null,
    null
  );
$function$;

revoke all on function public.org_branding_save_revision_v1(uuid, integer, text, text, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.org_branding_save_revision_v1(uuid, integer, text, text, uuid, uuid)
  to service_role;

create or replace function public.org_branding_restore_revision_v1(
  p_actor_user_id uuid,
  p_expected_version integer,
  p_target_revision_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_state public.org_branding_state%rowtype;
  v_target public.org_branding_revisions%rowtype;
  v_next_rev_no integer;
  v_new_revision_id uuid;
begin
  perform public.org_appearance__internal_assert_admin_actor(p_actor_user_id);

  if p_expected_version is null or p_expected_version < 1 or p_target_revision_id is null then
    raise exception 'APPEARANCE_VALIDATION_ERROR' using errcode = '22023';
  end if;

  select *
    into v_state
    from public.org_branding_state bs
   where bs.id = 1
     for update;

  if not found then
    raise exception 'APPEARANCE_UNAVAILABLE' using errcode = 'P0002';
  end if;

  if v_state.version <> p_expected_version then
    raise exception 'ORG_BRANDING_VERSION_CONFLICT:%', v_state.version
      using errcode = 'PT409';
  end if;

  select *
    into v_target
    from public.org_branding_revisions r
   where r.revision_id = p_target_revision_id;

  if not found then
    raise exception 'BRANDING_REVISION_NOT_FOUND' using errcode = 'P0002';
  end if;

  select coalesce(max(r.revision_number), 0) + 1
    into v_next_rev_no
    from public.org_branding_revisions r;

  insert into public.org_branding_revisions (
    revision_number,
    brand_name,
    short_name,
    company_legal_name,
    support_hotline,
    app_title,
    logo_asset_id,
    favicon_asset_id,
    source_revision_id,
    created_by
  ) values (
    v_next_rev_no,
    v_target.brand_name,
    v_target.short_name,
    v_target.company_legal_name,
    v_target.support_hotline,
    v_target.app_title,
    v_target.logo_asset_id,
    v_target.favicon_asset_id,
    v_target.revision_id,
    p_actor_user_id
  )
  returning revision_id into v_new_revision_id;

  perform pg_catalog.setval(
    pg_catalog.pg_get_serial_sequence('public.org_branding_revisions', 'revision_number'),
    v_next_rev_no,
    true
  );

  update public.org_branding_state
     set active_revision_id = v_new_revision_id,
         version = version + 1,
         updated_by = p_actor_user_id,
         updated_at = pg_catalog.clock_timestamp()
   where id = 1;

  return public.org_appearance_admin_get_v1(p_actor_user_id);
end;
$function$;

revoke all on function public.org_branding_restore_revision_v1(uuid, integer, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.org_branding_restore_revision_v1(uuid, integer, uuid)
  to service_role;

-- Delegates to v2 so validation, locking, and skin enablement stay single-sourced.
create or replace function public.org_theme_layout_settings_save_v3(
  p_actor_user_id uuid,
  p_expected_version integer,
  p_layout_id text,
  p_default_theme_id text,
  p_enabled_theme_ids text[],
  p_allow_user_theme_override boolean,
  p_allow_user_layout_override boolean
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  perform public.org_theme_layout_settings_save_v2(
    p_actor_user_id,
    p_expected_version,
    p_layout_id,
    p_default_theme_id,
    p_enabled_theme_ids,
    p_allow_user_theme_override
  );

  if p_allow_user_layout_override is not null then
    update public.org_theme_settings
       set allow_user_layout_override = p_allow_user_layout_override
     where id = 1;
  end if;

  return public.org_appearance_admin_get_v1(p_actor_user_id);
end;
$function$;

revoke all on function public.org_theme_layout_settings_save_v3(uuid, integer, text, text, text[], boolean, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.org_theme_layout_settings_save_v3(uuid, integer, text, text, text[], boolean, boolean)
  to service_role;

-- -----------------------------------------------------------------------------
-- 3. Public Jobs Portal Branding read, save, restore, and history RPCs
-- -----------------------------------------------------------------------------

create or replace function public.portal_branding_get_public_v1()
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select jsonb_build_object(
    'brand_name', rev.brand_name,
    'app_title', rev.app_title,
    'slogan', rev.slogan,
    'support_hotline', rev.support_hotline,
    'logo_asset_id', rev.logo_asset_id,
    'logo_sha256', logo_asset.sha256,
    'revision_id', rev.id,
    'revision_number', rev.revision_number,
    'version', st.version,
    'is_default', (
      rev.logo_asset_id is null
      and pg_catalog.btrim(rev.brand_name) = 'Việc làm HRPartner'
      and pg_catalog.btrim(rev.app_title) = 'Việc làm HRPartner'
      and pg_catalog.btrim(rev.slogan) = 'Bản đồ 3D Khu công nghiệp & Nhà máy'
      and pg_catalog.btrim(rev.support_hotline) = '0366 060 116'
    )
  )
  from public.portal_branding_state st
  join public.portal_branding_revisions rev
    on rev.id = st.active_revision_id
  left join public.org_branding_assets logo_asset
    on logo_asset.asset_id = rev.logo_asset_id
  where st.id = 1;
$function$;

revoke all on function public.portal_branding_get_public_v1()
  from public, anon, authenticated, service_role;
grant execute on function public.portal_branding_get_public_v1()
  to service_role;

create or replace function public.portal_branding_admin_get_v1(
  p_actor_user_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_active jsonb;
  v_default_revision_id uuid;
  v_revisions jsonb := '[]'::jsonb;
begin
  perform public.org_appearance__internal_assert_admin_actor(p_actor_user_id);

  v_active := public.portal_branding_get_public_v1();

  select r.id
    into v_default_revision_id
    from public.portal_branding_revisions r
   where r.revision_number = 1;

  if pg_catalog.to_regclass('public.direct_entry_app_users') is not null then
    execute $sql$
      select coalesce(jsonb_agg(item order by rev_no desc), '[]'::jsonb)
        from (
          select r.revision_number as rev_no,
                 jsonb_build_object(
                   'revision_id', r.id,
                   'revision_number', r.revision_number,
                   'brand_name', r.brand_name,
                   'app_title', r.app_title,
                   'slogan', r.slogan,
                   'support_hotline', r.support_hotline,
                   'logo_asset_id', r.logo_asset_id,
                   'logo_sha256', logo_asset.sha256,
                   'source_revision_id', r.source_revision_id,
                   'created_by', r.created_by,
                   'created_by_name', u.display_name,
                   'created_at', r.created_at,
                   'is_active', (r.id = st.active_revision_id),
                   'is_default', (
                     r.logo_asset_id is null
                     and pg_catalog.btrim(r.brand_name) = 'Việc làm HRPartner'
                     and pg_catalog.btrim(r.app_title) = 'Việc làm HRPartner'
                     and pg_catalog.btrim(r.slogan) = 'Bản đồ 3D Khu công nghiệp & Nhà máy'
                     and pg_catalog.btrim(r.support_hotline) = '0366 060 116'
                   )
                 ) as item
            from public.portal_branding_revisions r
            join public.portal_branding_state st on st.id = 1
            left join public.org_branding_assets logo_asset on logo_asset.asset_id = r.logo_asset_id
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
                 'revision_id', r.id,
                 'revision_number', r.revision_number,
                 'brand_name', r.brand_name,
                 'app_title', r.app_title,
                 'slogan', r.slogan,
                 'support_hotline', r.support_hotline,
                 'logo_asset_id', r.logo_asset_id,
                 'logo_sha256', logo_asset.sha256,
                 'source_revision_id', r.source_revision_id,
                 'created_by', r.created_by,
                 'created_by_name', null::text,
                 'created_at', r.created_at,
                 'is_active', (r.id = st.active_revision_id),
                 'is_default', (
                   r.logo_asset_id is null
                   and pg_catalog.btrim(r.brand_name) = 'Việc làm HRPartner'
                   and pg_catalog.btrim(r.app_title) = 'Việc làm HRPartner'
                   and pg_catalog.btrim(r.slogan) = 'Bản đồ 3D Khu công nghiệp & Nhà máy'
                   and pg_catalog.btrim(r.support_hotline) = '0366 060 116'
                 )
               ) as item
          from public.portal_branding_revisions r
          join public.portal_branding_state st on st.id = 1
          left join public.org_branding_assets logo_asset on logo_asset.asset_id = r.logo_asset_id
         order by r.revision_number desc
         limit 20
      ) t;
  end if;

  return coalesce(v_active, '{}'::jsonb) || jsonb_build_object(
    'active', v_active,
    'default_revision_id', v_default_revision_id,
    'revisions', coalesce(v_revisions, '[]'::jsonb)
  );
end;
$function$;

revoke all on function public.portal_branding_admin_get_v1(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.portal_branding_admin_get_v1(uuid)
  to service_role;

create or replace function public.portal_branding_save_revision_v2(
  p_actor_user_id uuid,
  p_expected_version integer,
  p_brand_name text,
  p_app_title text,
  p_slogan text,
  p_logo_asset_id uuid,
  p_support_hotline text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_state public.portal_branding_state%rowtype;
  v_active public.portal_branding_revisions%rowtype;
  v_brand_name text;
  v_app_title text;
  v_slogan text;
  v_support_hotline text;
  v_logo_kind text;
  v_next_rev_no integer;
  v_new_revision_id uuid;
begin
  perform public.org_appearance__internal_assert_admin_actor(p_actor_user_id);

  if p_expected_version is null or p_expected_version < 1 then
    raise exception 'PORTAL_BRANDING_VALIDATION_ERROR' using errcode = '22023';
  end if;

  v_brand_name := pg_catalog.btrim(coalesce(p_brand_name, ''));
  if pg_catalog.length(v_brand_name) < 1 or pg_catalog.length(v_brand_name) > 80 or v_brand_name ~ '[[:cntrl:]]' then
    raise exception 'PORTAL_BRANDING_VALIDATION_ERROR' using errcode = '22023';
  end if;

  v_app_title := pg_catalog.btrim(coalesce(p_app_title, ''));
  if pg_catalog.length(v_app_title) < 1 or pg_catalog.length(v_app_title) > 120 or v_app_title ~ '[[:cntrl:]]' then
    raise exception 'PORTAL_BRANDING_VALIDATION_ERROR' using errcode = '22023';
  end if;

  v_slogan := pg_catalog.btrim(coalesce(p_slogan, ''));
  if pg_catalog.length(v_slogan) < 1 or pg_catalog.length(v_slogan) > 160 or v_slogan ~ '[[:cntrl:]]' then
    raise exception 'PORTAL_BRANDING_VALIDATION_ERROR' using errcode = '22023';
  end if;

  if p_support_hotline is not null then
    v_support_hotline := pg_catalog.btrim(p_support_hotline);
    if pg_catalog.length(v_support_hotline) > 32 or v_support_hotline ~ '[[:cntrl:]]' then
      raise exception 'PORTAL_BRANDING_VALIDATION_ERROR' using errcode = '22023';
    end if;
  end if;

  select *
    into v_state
    from public.portal_branding_state st
   where st.id = 1
     for update;

  if not found then
    raise exception 'PORTAL_BRANDING_UNAVAILABLE' using errcode = 'P0002';
  end if;

  if v_state.version <> p_expected_version then
    raise exception 'PORTAL_BRANDING_VERSION_CONFLICT:%', v_state.version
      using errcode = 'PT409';
  end if;

  select *
    into v_active
    from public.portal_branding_revisions r
   where r.id = v_state.active_revision_id;

  v_support_hotline := coalesce(v_support_hotline, v_active.support_hotline, '0366 060 116');

  if p_logo_asset_id is not null then
    select a.kind
      into v_logo_kind
      from public.org_branding_assets a
     where a.asset_id = p_logo_asset_id;

    if not found then
      raise exception 'PORTAL_BRANDING_ASSET_NOT_FOUND' using errcode = 'P0002';
    end if;
    if v_logo_kind <> 'portal_logo' then
      raise exception 'PORTAL_BRANDING_ASSET_INVALID' using errcode = '22023';
    end if;
  end if;

  select coalesce(max(r.revision_number), 0) + 1
    into v_next_rev_no
    from public.portal_branding_revisions r;

  insert into public.portal_branding_revisions (
    revision_number,
    brand_name,
    app_title,
    slogan,
    support_hotline,
    logo_asset_id,
    source_revision_id,
    created_by
  ) values (
    v_next_rev_no,
    v_brand_name,
    v_app_title,
    v_slogan,
    v_support_hotline,
    p_logo_asset_id,
    null,
    p_actor_user_id
  )
  returning id into v_new_revision_id;

  update public.portal_branding_state
     set active_revision_id = v_new_revision_id,
         version = version + 1,
         updated_by = p_actor_user_id,
         updated_at = pg_catalog.clock_timestamp()
   where id = 1;

  return public.portal_branding_admin_get_v1(p_actor_user_id);
end;
$function$;

revoke all on function public.portal_branding_save_revision_v2(uuid, integer, text, text, text, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.portal_branding_save_revision_v2(uuid, integer, text, text, text, uuid, text)
  to service_role;

create or replace function public.portal_branding_save_revision_v1(
  p_actor_user_id uuid,
  p_expected_version integer,
  p_brand_name text,
  p_app_title text,
  p_slogan text,
  p_logo_asset_id uuid default null
)
returns jsonb
language sql
security definer
set search_path = pg_catalog, public
as $function$
  select public.portal_branding_save_revision_v2(
    p_actor_user_id,
    p_expected_version,
    p_brand_name,
    p_app_title,
    p_slogan,
    p_logo_asset_id,
    null
  );
$function$;

revoke all on function public.portal_branding_save_revision_v1(uuid, integer, text, text, text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.portal_branding_save_revision_v1(uuid, integer, text, text, text, uuid)
  to service_role;

create or replace function public.portal_branding_restore_revision_v1(
  p_actor_user_id uuid,
  p_expected_version integer,
  p_target_revision_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_state public.portal_branding_state%rowtype;
  v_target public.portal_branding_revisions%rowtype;
  v_next_rev_no integer;
  v_new_revision_id uuid;
begin
  perform public.org_appearance__internal_assert_admin_actor(p_actor_user_id);

  if p_expected_version is null or p_expected_version < 1 or p_target_revision_id is null then
    raise exception 'PORTAL_BRANDING_VALIDATION_ERROR' using errcode = '22023';
  end if;

  select *
    into v_state
    from public.portal_branding_state st
   where st.id = 1
     for update;

  if not found then
    raise exception 'PORTAL_BRANDING_UNAVAILABLE' using errcode = 'P0002';
  end if;

  if v_state.version <> p_expected_version then
    raise exception 'PORTAL_BRANDING_VERSION_CONFLICT:%', v_state.version
      using errcode = 'PT409';
  end if;

  select *
    into v_target
    from public.portal_branding_revisions r
   where r.id = p_target_revision_id;

  if not found then
    raise exception 'PORTAL_BRANDING_REVISION_NOT_FOUND' using errcode = 'P0002';
  end if;

  select coalesce(max(r.revision_number), 0) + 1
    into v_next_rev_no
    from public.portal_branding_revisions r;

  insert into public.portal_branding_revisions (
    revision_number,
    brand_name,
    app_title,
    slogan,
    support_hotline,
    logo_asset_id,
    source_revision_id,
    created_by
  ) values (
    v_next_rev_no,
    v_target.brand_name,
    v_target.app_title,
    v_target.slogan,
    v_target.support_hotline,
    v_target.logo_asset_id,
    v_target.id,
    p_actor_user_id
  )
  returning id into v_new_revision_id;

  update public.portal_branding_state
     set active_revision_id = v_new_revision_id,
         version = version + 1,
         updated_by = p_actor_user_id,
         updated_at = pg_catalog.clock_timestamp()
   where id = 1;

  return public.portal_branding_admin_get_v1(p_actor_user_id);
end;
$function$;

revoke all on function public.portal_branding_restore_revision_v1(uuid, integer, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.portal_branding_restore_revision_v1(uuid, integer, uuid)
  to service_role;

create or replace function public.branding_revisions_before_v1(
  p_actor_user_id uuid,
  p_scope text,
  p_before_revision_number integer
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_settings jsonb;
  v_revisions jsonb;
begin
  perform public.org_appearance__internal_assert_admin_actor(p_actor_user_id);

  if p_before_revision_number is null or p_before_revision_number < 1 then
    raise exception 'APPEARANCE_VALIDATION_ERROR' using errcode = '22023';
  end if;

  if p_scope = 'bi' then
    v_settings := public.org_appearance_admin_get_v1(p_actor_user_id);
    select jsonb_agg(to_jsonb(r) order by r.revision_number desc)
      into v_revisions
      from (
        select rev.*,
               logo_asset.sha256 as logo_sha256,
               fav_asset.sha256 as favicon_sha256,
               u.display_name as created_by_name,
               rev.revision_id = st.active_revision_id as is_active
          from public.org_branding_revisions rev
          join public.org_branding_state st on st.id = 1
          left join public.org_branding_assets logo_asset on logo_asset.asset_id = rev.logo_asset_id
          left join public.org_branding_assets fav_asset on fav_asset.asset_id = rev.favicon_asset_id
          left join public.direct_entry_app_users u on u.app_user_id = rev.created_by
         where rev.revision_number < p_before_revision_number
         order by rev.revision_number desc
         limit 20
      ) r;
  elsif p_scope = 'portal' then
    v_settings := public.portal_branding_admin_get_v1(p_actor_user_id);
    select jsonb_agg(to_jsonb(r) order by r.revision_number desc)
      into v_revisions
      from (
        select rev.id as revision_id,
               rev.revision_number,
               rev.brand_name,
               rev.app_title,
               rev.slogan,
               rev.support_hotline,
               rev.logo_asset_id,
               logo_asset.sha256 as logo_sha256,
               rev.source_revision_id,
               rev.created_by,
               u.display_name as created_by_name,
               rev.created_at,
               rev.id = st.active_revision_id as is_active,
               (rev.logo_asset_id is null
                and rev.brand_name = 'Việc làm HRPartner'
                and rev.app_title = 'Việc làm HRPartner'
                and rev.slogan = 'Bản đồ 3D Khu công nghiệp & Nhà máy'
                and pg_catalog.btrim(rev.support_hotline) = '0366 060 116') as is_default
          from public.portal_branding_revisions rev
          join public.portal_branding_state st on st.id = 1
          left join public.org_branding_assets logo_asset on logo_asset.asset_id = rev.logo_asset_id
          left join public.direct_entry_app_users u on u.app_user_id = rev.created_by
         where rev.revision_number < p_before_revision_number
         order by rev.revision_number desc
         limit 20
      ) r;
  else
    raise exception 'APPEARANCE_VALIDATION_ERROR' using errcode = '22023';
  end if;

  return v_settings || jsonb_build_object('revisions', coalesce(v_revisions, '[]'::jsonb));
end;
$function$;

revoke all on function public.branding_revisions_before_v1(uuid, text, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.branding_revisions_before_v1(uuid, text, integer)
  to service_role;

-- -----------------------------------------------------------------------------
-- 4. Fail-closed postcheck
-- -----------------------------------------------------------------------------

do $postcheck_personal_layout_whitelabel$
declare
  v_sig text;
  v_oid oid;
  v_prosecdef boolean;
  v_proconfig text[];
  v_col record;
  v_con text;
  v_tbl text;
  v_rls boolean;
  v_force_rls boolean;
begin
  for v_col in
    select *
      from (values
        ('org_theme_settings', 'allow_user_layout_override', 'boolean'),
        ('org_branding_revisions', 'short_name', 'text'),
        ('org_branding_revisions', 'company_legal_name', 'text'),
        ('org_branding_revisions', 'support_hotline', 'text'),
        ('portal_branding_revisions', 'support_hotline', 'text')
      ) as expected(tbl, col, dtype)
  loop
    if not exists (
      select 1
        from information_schema.columns c
       where c.table_schema = 'public'
         and c.table_name = v_col.tbl
         and c.column_name = v_col.col
         and c.data_type = v_col.dtype
         and c.is_nullable = 'NO'
    ) then
      raise exception 'POSTCHECK_MISSING_COLUMN: public.%.% (%)', v_col.tbl, v_col.col, v_col.dtype;
    end if;
  end loop;

  foreach v_con in array array[
    'org_branding_revisions_short_name_chk',
    'org_branding_revisions_company_legal_name_chk',
    'org_branding_revisions_support_hotline_chk',
    'portal_branding_revisions_support_hotline_chk'
  ] loop
    if not exists (
      select 1
        from pg_catalog.pg_constraint con
        join pg_catalog.pg_namespace n on n.oid = con.connamespace
       where n.nspname = 'public'
         and con.conname = v_con
         and con.contype = 'c'
    ) then
      raise exception 'POSTCHECK_MISSING_CONSTRAINT: %', v_con;
    end if;
  end loop;

  foreach v_tbl in array array[
    'org_theme_settings',
    'org_branding_revisions',
    'portal_branding_revisions'
  ] loop
    select c.relrowsecurity, c.relforcerowsecurity
      into v_rls, v_force_rls
      from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relname = v_tbl;
    if not coalesce(v_rls, false) or not coalesce(v_force_rls, false) then
      raise exception 'POSTCHECK_RLS_NOT_FORCED: public.%', v_tbl;
    end if;
  end loop;

  foreach v_sig in array array[
    'public.org_appearance_get_public_v1()',
    'public.org_appearance_admin_get_v1(uuid)',
    'public.org_branding_save_revision_v1(uuid,integer,text,text,uuid,uuid)',
    'public.org_branding_save_revision_v2(uuid,integer,text,text,uuid,uuid,text,text,text)',
    'public.org_branding_restore_revision_v1(uuid,integer,uuid)',
    'public.org_theme_layout_settings_save_v3(uuid,integer,text,text,text[],boolean,boolean)',
    'public.portal_branding_get_public_v1()',
    'public.portal_branding_admin_get_v1(uuid)',
    'public.portal_branding_save_revision_v1(uuid,integer,text,text,text,uuid)',
    'public.portal_branding_save_revision_v2(uuid,integer,text,text,text,uuid,text)',
    'public.portal_branding_restore_revision_v1(uuid,integer,uuid)',
    'public.branding_revisions_before_v1(uuid,text,integer)'
  ] loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'POSTCHECK_MISSING_RPC: %', v_sig;
    end if;

    select p.prosecdef, p.proconfig
      into v_prosecdef, v_proconfig
      from pg_catalog.pg_proc p
     where p.oid = v_oid;

    if not coalesce(v_prosecdef, false) or v_proconfig is distinct from array['search_path=pg_catalog, public'] then
      raise exception 'POSTCHECK_UNSAFE_RPC: %', v_sig;
    end if;

    if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'POSTCHECK_RPC_ACL_DRIFT: %', v_sig;
    end if;
  end loop;
end;
$postcheck_personal_layout_whitelabel$;

commit;

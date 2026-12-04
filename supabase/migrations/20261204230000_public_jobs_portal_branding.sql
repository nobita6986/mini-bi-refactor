-- =============================================================================
-- Public Jobs Portal Independent Branding:
--   - Extends org_branding_assets to allow 'portal_logo' (PNG/WebP <= 2MB, 16..4096px)
--   - Creates portal_branding_revisions and portal_branding_state (strictly isolated
--     from BI org_branding_* / org_theme_settings / org_skin_packages)
--   - Strict FORCE ROW LEVEL SECURITY (0 policies, 0 table grants)
--   - SECURITY DEFINER service_role-only RPCs with locked search_path
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. Extend org_branding_assets for 'portal_logo'
-- -----------------------------------------------------------------------------

alter table public.org_branding_assets
  drop constraint if exists org_branding_assets_kind_chk,
  drop constraint if exists org_branding_assets_kind_mime_chk,
  drop constraint if exists org_branding_assets_size_chk,
  drop constraint if exists org_branding_assets_width_chk,
  drop constraint if exists org_branding_assets_height_chk;

alter table public.org_branding_assets
  add constraint org_branding_assets_kind_chk
    check (kind in ('logo', 'favicon', 'skin_raster', 'portal_logo')),
  add constraint org_branding_assets_size_chk
    check (byte_size > 0 and byte_size <= 2097152),
  add constraint org_branding_assets_width_chk
    check (width is null or (width between 16 and 4096)),
  add constraint org_branding_assets_height_chk
    check (height is null or (height between 16 and 4096)),
  add constraint org_branding_assets_kind_mime_chk
    check (
      (kind in ('logo', 'skin_raster', 'portal_logo') and mime_type in ('image/png', 'image/webp'))
      or (kind = 'favicon' and mime_type in ('image/png', 'image/x-icon'))
    );

-- -----------------------------------------------------------------------------
-- 2. Tables (portal_branding_revisions & portal_branding_state)
-- -----------------------------------------------------------------------------

create table if not exists public.portal_branding_revisions (
  id uuid primary key default gen_random_uuid(),
  revision_number integer not null unique
    constraint portal_branding_revisions_number_chk check (revision_number >= 1),
  brand_name text not null
    constraint portal_branding_revisions_brand_name_chk check (
      pg_catalog.length(pg_catalog.btrim(brand_name)) between 1 and 80
      and brand_name !~ '[\x00-\x1F\x7F]'
    ),
  app_title text not null
    constraint portal_branding_revisions_app_title_chk check (
      pg_catalog.length(pg_catalog.btrim(app_title)) between 1 and 120
      and app_title !~ '[\x00-\x1F\x7F]'
    ),
  slogan text not null
    constraint portal_branding_revisions_slogan_chk check (
      pg_catalog.length(pg_catalog.btrim(slogan)) between 1 and 160
      and slogan !~ '[\x00-\x1F\x7F]'
    ),
  logo_asset_id uuid null
    references public.org_branding_assets(asset_id) on delete restrict,
  source_revision_id uuid null
    references public.portal_branding_revisions(id) on delete set null,
  created_by uuid null,
  created_at timestamptz not null default pg_catalog.clock_timestamp()
);

create index if not exists portal_branding_revisions_number_desc_idx
  on public.portal_branding_revisions (revision_number desc);

create table if not exists public.portal_branding_state (
  id smallint primary key default 1
    constraint portal_branding_state_singleton_chk check (id = 1),
  active_revision_id uuid not null
    references public.portal_branding_revisions(id) on delete restrict,
  version integer not null default 1
    constraint portal_branding_state_version_chk check (version >= 1),
  updated_by uuid null,
  updated_at timestamptz not null default pg_catalog.clock_timestamp()
);

-- Enable & force RLS with zero permissive policies and zero direct table grants
alter table public.portal_branding_revisions enable row level security;
alter table public.portal_branding_revisions force row level security;
revoke all on table public.portal_branding_revisions
  from public, anon, authenticated, service_role;

alter table public.portal_branding_state enable row level security;
alter table public.portal_branding_state force row level security;
revoke all on table public.portal_branding_state
  from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 3. Idempotent Seed (Revision #1 + Singleton State)
-- -----------------------------------------------------------------------------

do $seed_portal_branding$
declare
  v_seed_revision_id uuid := '00000000-0000-4000-8000-000000000101'::uuid;
begin
  if not exists (
    select 1 from public.portal_branding_revisions where revision_number = 1
  ) then
    insert into public.portal_branding_revisions (
      id,
      revision_number,
      brand_name,
      app_title,
      slogan,
      logo_asset_id,
      source_revision_id,
      created_by
    ) values (
      v_seed_revision_id,
      1,
      'Việc làm HRPartner',
      'Việc làm HRPartner',
      'Bản đồ 3D Khu công nghiệp & Nhà máy',
      null,
      null,
      null
    )
    on conflict (revision_number) do nothing;
  end if;

  select r.id
    into v_seed_revision_id
    from public.portal_branding_revisions r
   where r.revision_number = 1;

  insert into public.portal_branding_state (
    id,
    active_revision_id,
    version,
    updated_by
  ) values (
    1,
    v_seed_revision_id,
    1,
    null
  )
  on conflict (id) do nothing;
end;
$seed_portal_branding$;

-- -----------------------------------------------------------------------------
-- 4. Update Asset Registration & Public Asset Visibility RPCs
-- -----------------------------------------------------------------------------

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

  if p_kind is null or p_kind not in ('logo', 'favicon', 'skin_raster', 'portal_logo') then
    raise exception 'BRANDING_ASSET_INVALID' using errcode = '22023';
  end if;

  if p_kind in ('logo', 'skin_raster', 'portal_logo') and p_mime_type not in ('image/png', 'image/webp') then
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

  if (p_kind in ('logo', 'skin_raster', 'portal_logo') and p_byte_size > 2097152)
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
          or exists (
            select 1
              from public.portal_branding_state pbs
              join public.portal_branding_revisions prev
                on prev.id = pbs.active_revision_id
             where pbs.id = 1
               and prev.logo_asset_id = a.asset_id
          )
        )
    )
  end;
$function$;

revoke all on function public.org_branding_get_asset_v1(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.org_branding_get_asset_v1(uuid)
  to service_role;

-- -----------------------------------------------------------------------------
-- 5. Public Jobs Portal Branding RPCs (SECURITY DEFINER, service_role-only)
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

create or replace function public.portal_branding_save_revision_v1(
  p_actor_user_id uuid,
  p_expected_version integer,
  p_brand_name text,
  p_app_title text,
  p_slogan text,
  p_logo_asset_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_state public.portal_branding_state%rowtype;
  v_brand_name text;
  v_app_title text;
  v_slogan text;
  v_logo_kind text;
  v_next_rev_no integer;
  v_new_revision_id uuid;
begin
  perform public.org_appearance__internal_assert_admin_actor(p_actor_user_id);

  if p_expected_version is null or p_expected_version < 1 then
    raise exception 'PORTAL_BRANDING_VALIDATION_ERROR' using errcode = '22023';
  end if;

  v_brand_name := pg_catalog.btrim(coalesce(p_brand_name, ''));
  if pg_catalog.length(v_brand_name) < 1 or pg_catalog.length(v_brand_name) > 80 or v_brand_name ~ '[\x00-\x1F\x7F]' then
    raise exception 'PORTAL_BRANDING_VALIDATION_ERROR' using errcode = '22023';
  end if;

  v_app_title := pg_catalog.btrim(coalesce(p_app_title, ''));
  if pg_catalog.length(v_app_title) < 1 or pg_catalog.length(v_app_title) > 120 or v_app_title ~ '[\x00-\x1F\x7F]' then
    raise exception 'PORTAL_BRANDING_VALIDATION_ERROR' using errcode = '22023';
  end if;

  v_slogan := pg_catalog.btrim(coalesce(p_slogan, ''));
  if pg_catalog.length(v_slogan) < 1 or pg_catalog.length(v_slogan) > 160 or v_slogan ~ '[\x00-\x1F\x7F]' then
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
    logo_asset_id,
    source_revision_id,
    created_by
  ) values (
    v_next_rev_no,
    v_brand_name,
    v_app_title,
    v_slogan,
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
    logo_asset_id,
    source_revision_id,
    created_by
  ) values (
    v_next_rev_no,
    v_target.brand_name,
    v_target.app_title,
    v_target.slogan,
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

commit;

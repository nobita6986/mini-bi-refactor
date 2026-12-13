-- =============================================================================
-- Migration #345: Project Hub 360 Media Albums & Public Gallery
-- (100% forward-only additive migration; zero edits to historical migrations
--  <= 20261213150000; strict LF; zero at-sign characters; zero savepoints.)
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Tables, Constraints, Indexes, RLS & Zero Client Grants
-- =============================================================================

create table public.project_media_albums (
  album_id uuid primary key default gen_random_uuid(),
  project_id text not null
    references public.direct_entry_projects(project_id) on delete cascade,
  title text not null
    constraint project_media_albums_title_chk
      check (
        pg_catalog.btrim(title) = title
        and pg_catalog.char_length(title) between 1 and 120
        and title !~ '[\x00-\x1F\x7F]'
      ),
  description text null
    constraint project_media_albums_description_chk
      check (
        description is null
        or (
          pg_catalog.btrim(description) = description
          and pg_catalog.char_length(description) between 1 and 500
          and description !~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
        )
      ),
  is_public boolean not null default true,
  sort_order integer not null default 0
    constraint project_media_albums_sort_order_chk
      check (sort_order between 0 and 10000),
  version integer not null default 1
    constraint project_media_albums_version_chk
      check (version >= 1),
  archived_at timestamptz null,
  archived_by_user_id uuid null
    references public.direct_entry_app_users(app_user_id),
  created_by_user_id uuid not null
    references public.direct_entry_app_users(app_user_id),
  updated_by_user_id uuid not null
    references public.direct_entry_app_users(app_user_id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint project_media_albums_album_project_uq unique (album_id, project_id)
);

create unique index project_media_albums_active_title_uq
  on public.project_media_albums (project_id, pg_catalog.lower(pg_catalog.btrim(title)))
  where archived_at is null;

create index project_media_albums_project_sort_idx
  on public.project_media_albums (project_id, sort_order, created_at, album_id)
  where archived_at is null;

alter table public.project_media_albums enable row level security;
alter table public.project_media_albums force row level security;
revoke all on table public.project_media_albums
  from public, anon, authenticated, service_role;

create table public.project_media_photos (
  photo_id uuid primary key default gen_random_uuid(),
  project_id text not null,
  album_id uuid not null,
  storage_key text not null unique
    constraint project_media_photos_storage_key_chk
      check (storage_key ~ '^(preview|production)/project-media/[a-zA-Z0-9._:-]+/[0-9a-f-]{36}\.(webp|jpg|png)$'),
  mime_type text not null
    constraint project_media_photos_mime_type_chk
      check (mime_type in ('image/webp', 'image/jpeg', 'image/png')),
  byte_size integer not null
    constraint project_media_photos_byte_size_chk
      check (byte_size between 1 and 10485760),
  width integer not null
    constraint project_media_photos_width_chk
      check (width between 16 and 8192),
  height integer not null
    constraint project_media_photos_height_chk
      check (height between 16 and 8192),
  sha256 text not null
    constraint project_media_photos_sha256_chk
      check (sha256 ~ '^[0-9a-f]{64}$'),
  caption text null
    constraint project_media_photos_caption_chk
      check (
        caption is null
        or (
          pg_catalog.btrim(caption) = caption
          and pg_catalog.char_length(caption) between 1 and 300
          and caption !~ '[\x00-\x1F\x7F]'
        )
      ),
  is_cover boolean not null default false,
  sort_order integer not null default 0
    constraint project_media_photos_sort_order_chk
      check (sort_order between 0 and 10000),
  deleted_at timestamptz null,
  deleted_by_user_id uuid null
    references public.direct_entry_app_users(app_user_id),
  uploaded_by_user_id uuid not null
    references public.direct_entry_app_users(app_user_id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint project_media_photos_album_project_fk
    foreign key (album_id, project_id)
    references public.project_media_albums(album_id, project_id)
    on delete restrict
);

create unique index project_media_photos_active_cover_uq
  on public.project_media_photos (project_id)
  where is_cover = true and deleted_at is null;

create index project_media_photos_album_sort_idx
  on public.project_media_photos (album_id, sort_order, created_at, photo_id)
  where deleted_at is null;

create index project_media_photos_project_active_idx
  on public.project_media_photos (project_id, created_at, photo_id)
  where deleted_at is null;

alter table public.project_media_photos enable row level security;
alter table public.project_media_photos force row level security;
revoke all on table public.project_media_photos
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 2: Internal Permission Helpers (ZERO execute grants)
-- =============================================================================

create or replace function public.project_hub__internal_resolve_permissions(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_project_id text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_today_vn date := public.direct_entry_authorization_date();
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_is_entry_admin boolean := false;
  v_can_edit_master boolean := false;
  v_is_effective_pm boolean := false;
  v_can_edit_gps boolean := false;
  v_op_authority text := null;
  v_tl_team_id uuid := null;
  v_can_manage_pms boolean := false;
  v_can_manage_team_scopes boolean := false;
  v_vfin_auth jsonb := '{}'::jsonb;
  v_can_manage_accountants boolean := false;
  v_has_crm_bod_viewer boolean := false;
  v_tl_has_project_scope boolean := false;
  v_can_view_workforce_stats boolean := false;
  v_can_view_finance_summary boolean := false;
  v_has_active_park boolean := false;
  v_has_active_labor_type boolean := false;
  v_can_create_recruitment_brief boolean := false;
begin
  v_is_entry_admin := public.direct_entry_authz__internal_has_paired_capability(
    p_app_user_id, 'entry_admin', 'ALL', null
  );
  v_can_edit_master := v_is_entry_admin
    or public.direct_entry_authz__internal_has_paired_capability(
      p_app_user_id, 'catalog_master_manage', 'ALL', null
    );

  if v_project_id is not null then
    v_is_effective_pm := public.salary_advance__internal_is_effective_project_manager(
      p_app_user_id, v_project_id, v_today_vn
    );
  end if;
  v_can_edit_gps := v_can_edit_master or v_is_effective_pm;

  begin
    select a.authority, a.team_id
      into v_op_authority, v_tl_team_id
      from public.direct_entry_assert_project_operation_authority(
        p_auth_subject, p_app_user_id
      ) a;
  exception
    when sqlstate '42501' then
      v_op_authority := null;
      v_tl_team_id := null;
  end;

  if v_op_authority is not null and v_op_authority <> 'team_manager_assign' then
    v_can_manage_pms := true;
  elsif v_op_authority = 'team_manager_assign' and v_project_id is not null and v_tl_team_id is not null then
    v_can_manage_pms := public.direct_entry_project_team_scope_effective(v_project_id, v_tl_team_id);
  else
    v_can_manage_pms := false;
  end if;

  v_can_manage_team_scopes := v_is_entry_admin;

  v_vfin_auth := public.vendor_finance__internal_resolve_authority(p_auth_subject, p_app_user_id);
  v_can_manage_accountants := coalesce((v_vfin_auth->>'can_manage_project_assignments')::boolean, false);

  if v_tl_team_id is null then
    begin
      v_tl_team_id := public.direct_entry_assert_team_leader_current_team(
        p_auth_subject, p_app_user_id, null
      );
    exception
      when sqlstate '42501' then
        v_tl_team_id := null;
    end;
  end if;

  if v_project_id is not null and v_tl_team_id is not null then
    select exists (
             select 1
               from public.direct_entry_project_team_scopes s
               join public.teams t
                 on t.team_id = s.team_id
                and t.active = true
              where s.project_id = v_project_id
                and s.team_id = v_tl_team_id
                and s.valid_to is null
                and s.revoked_at is null
                and s.valid_from <= v_today_vn
           )
      into v_tl_has_project_scope;
  end if;

  select exists (
           select 1
             from public.authz_user_group_members m
             join public.authz_user_groups g
               on g.group_id = m.group_id
              and g.active = true
              and g.team_id is null
              and g.is_system_admin = false
             join public.organization_departments d
               on d.department_id = g.department_id
              and d.is_active = true
             join public.authz_user_group_module_roles mr
               on mr.group_id = g.group_id
              and mr.module_code = 'crm'
              and mr.role_code = 'CRM_BOD_VIEWER'
              and mr.ended_at is null
              and mr.started_at <= v_now
            where m.app_user_id = p_app_user_id
              and m.ended_at is null
              and m.started_at <= v_now
         )
    into v_has_crm_bod_viewer;

  v_can_view_workforce_stats := v_can_edit_master
    or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'report_view', 'ALL', null)
    or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_privileged_edit', 'ALL', null)
    or v_has_crm_bod_viewer
    or (v_project_id is not null and (v_is_effective_pm or v_tl_has_project_scope));

  v_can_view_finance_summary := (
    coalesce(v_vfin_auth->>'visibility_scope', 'NONE') = 'ALL'
    or (
      v_project_id is not null
      and coalesce(v_vfin_auth->>'visibility_scope', 'NONE') = 'PROJECT_SCOPED'
      and exists (
        select 1
          from public.vendor_finance_project_accountants pa
         where pa.project_id = v_project_id
           and pa.accountant_user_id = p_app_user_id
           and pa.valid_from <= v_today_vn
           and (pa.valid_to is null or pa.valid_to > v_today_vn)
           and (pa.valid_to is null or pa.valid_to > pa.valid_from)
      )
    )
  );

  select exists (
           select 1
             from public.industrial_parks ip
             join public.administrative_provinces prov
               on prov.province_id = ip.province_id
            where ip.active = true
              and prov.active = true
         )
    into v_has_active_park;

  select exists (
           select 1
             from public.direct_entry_labor_types lt
            where lt.active = true
         )
    into v_has_active_labor_type;

  if v_has_active_park and v_has_active_labor_type then
    if v_project_id is not null then
      select exists (
               select 1
                 from public.direct_entry_projects p
                where p.project_id = v_project_id
                  and p.active = true
                  and public.direct_entry_actor_is_assigned_project_manager(p_app_user_id, p.project_id)
             )
        into v_can_create_recruitment_brief;
    else
      select exists (
               select 1
                 from public.direct_entry_projects p
                where p.active = true
                  and public.direct_entry_actor_is_assigned_project_manager(p_app_user_id, p.project_id)
             )
        into v_can_create_recruitment_brief;
    end if;
  end if;

  return pg_catalog.jsonb_build_object(
    'can_create_project', v_can_edit_master,
    'can_edit_master', v_can_edit_master,
    'can_edit_gps', v_can_edit_gps,
    'can_manage_pms', v_can_manage_pms,
    'can_manage_team_scopes', v_can_manage_team_scopes,
    'can_manage_accountants', v_can_manage_accountants,
    'can_view_workforce_stats', v_can_view_workforce_stats,
    'can_view_finance_summary', v_can_view_finance_summary,
    'can_create_recruitment_brief', v_can_create_recruitment_brief,
    'can_manage_media', (v_can_edit_master or v_is_effective_pm or v_tl_has_project_scope)
  );
end;
$function$;

revoke all on function public.project_hub__internal_resolve_permissions(uuid, uuid, text)
  from public, anon, authenticated, service_role;

create or replace function public.project_hub__internal_assert_manage_media(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_project_id text
)
returns void
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_perms jsonb;
begin
  perform public.project_hub__internal_assert_internal_actor(p_auth_subject, p_app_user_id);

  if v_project_id is null or not exists (
    select 1 from public.direct_entry_projects p where p.project_id = v_project_id
  ) then
    raise exception 'PROJECT_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_perms := public.project_hub__internal_resolve_permissions(
    p_auth_subject, p_app_user_id, v_project_id
  );
  if not coalesce((v_perms->>'can_manage_media')::boolean, false) then
    raise exception 'PROJECT_MEDIA_DENIED' using errcode = 'PT403';
  end if;
end;
$function$;

revoke all on function public.project_hub__internal_assert_manage_media(uuid, uuid, text)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 3: Ten service_role-only RPCs
-- =============================================================================

-- 1. public.project_hub_list_media_v1
create or replace function public.project_hub_list_media_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_project_id text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_project public.direct_entry_projects%rowtype;
  v_perms jsonb;
  v_can_manage_media boolean := false;
  v_total_photo_count integer := 0;
  v_cover_photo_id uuid := null;
  v_albums jsonb := '[]'::jsonb;
begin
  perform public.project_hub__internal_assert_internal_actor(p_auth_subject, p_app_user_id);

  if v_project_id is null then
    raise exception 'PROJECT_NOT_FOUND' using errcode = 'P0002';
  end if;

  select p.*
    into v_project
    from public.direct_entry_projects p
   where p.project_id = v_project_id;

  if not found then
    raise exception 'PROJECT_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_perms := public.project_hub__internal_resolve_permissions(
    p_auth_subject, p_app_user_id, v_project.project_id
  );
  v_can_manage_media := coalesce((v_perms->>'can_manage_media')::boolean, false);

  select pg_catalog.count(*)::integer,
         (array_agg(ph.photo_id order by ph.created_at asc, ph.photo_id asc) filter (where ph.is_cover = true))[1]
    into v_total_photo_count, v_cover_photo_id
    from public.project_media_photos ph
    join public.project_media_albums a
      on a.album_id = ph.album_id
     and a.project_id = ph.project_id
   where ph.project_id = v_project.project_id
     and ph.deleted_at is null
     and a.archived_at is null;

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'album_id', a.album_id,
               'project_id', a.project_id,
               'title', a.title,
               'description', a.description,
               'is_public', a.is_public,
               'sort_order', a.sort_order,
               'version', a.version,
               'photo_count', coalesce(ph_agg.photo_count, 0),
               'cover_photo_id', ph_agg.cover_photo_id,
               'created_at', public.project_hub__internal_iso_utc(a.created_at),
               'updated_at', public.project_hub__internal_iso_utc(a.updated_at),
               'photos', coalesce(ph_agg.photos, '[]'::jsonb)
             )
             order by a.sort_order asc, a.created_at asc, a.album_id asc
           ),
           '[]'::jsonb
         )
    into v_albums
    from public.project_media_albums a
    left join lateral (
      select pg_catalog.count(*)::integer as photo_count,
             (array_agg(ph.photo_id order by ph.sort_order asc, ph.created_at asc, ph.photo_id asc) filter (where ph.is_cover = true))[1] as cover_photo_id,
             coalesce(
               pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object(
                   'photo_id', ph.photo_id,
                   'project_id', ph.project_id,
                   'album_id', ph.album_id,
                   'mime_type', ph.mime_type,
                   'byte_size', ph.byte_size,
                   'width', ph.width,
                   'height', ph.height,
                   'sha256', ph.sha256,
                   'caption', ph.caption,
                   'is_cover', ph.is_cover,
                   'sort_order', ph.sort_order,
                   'uploaded_by_user_id', ph.uploaded_by_user_id,
                   'uploaded_by_display_name', coalesce(
                     public.project_hub__internal_resolve_display_name(ph.uploaded_by_user_id, upu.display_name),
                     upu.display_name,
                     ph.uploaded_by_user_id::text
                   ),
                   'created_at', public.project_hub__internal_iso_utc(ph.created_at),
                   'updated_at', public.project_hub__internal_iso_utc(ph.updated_at)
                 )
                 order by ph.sort_order asc, ph.created_at asc, ph.photo_id asc
               ),
               '[]'::jsonb
             ) as photos
        from public.project_media_photos ph
        join public.direct_entry_app_users upu
          on upu.app_user_id = ph.uploaded_by_user_id
       where ph.album_id = a.album_id
         and ph.project_id = a.project_id
         and ph.deleted_at is null
    ) ph_agg on true
   where a.project_id = v_project.project_id
     and a.archived_at is null;

  return pg_catalog.jsonb_build_object(
    'project_id', v_project.project_id,
    'project_name', v_project.display_name,
    'can_manage_media', v_can_manage_media,
    'total_photo_count', coalesce(v_total_photo_count, 0),
    'cover_photo_id', v_cover_photo_id,
    'albums', v_albums
  );
end;
$function$;

revoke all on function public.project_hub_list_media_v1(uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.project_hub_list_media_v1(uuid, uuid, text)
  to service_role;

-- 2. public.project_hub_create_media_album_v1
create or replace function public.project_hub_create_media_album_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_project_id text,
  p_title text,
  p_description text default null,
  p_is_public boolean default true,
  p_sort_order integer default 0
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_title text := nullif(pg_catalog.btrim(coalesce(p_title, '')), '');
  v_description text := nullif(pg_catalog.btrim(coalesce(p_description, '')), '');
  v_is_public boolean := coalesce(p_is_public, true);
  v_sort_order integer := coalesce(p_sort_order, 0);
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_album public.project_media_albums%rowtype;
begin
  perform public.project_hub__internal_assert_manage_media(p_auth_subject, p_app_user_id, v_project_id);

  if v_title is null
     or pg_catalog.char_length(v_title) not between 1 and 120
     or v_title ~ '[\x00-\x1F\x7F]' then
    raise exception 'PROJECT_MEDIA_ALBUM_TITLE_INVALID' using errcode = '22023';
  end if;

  if v_description is not null and (
    pg_catalog.char_length(v_description) not between 1 and 500
    or v_description ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
  ) then
    raise exception 'PROJECT_MEDIA_ALBUM_DESCRIPTION_INVALID' using errcode = '22023';
  end if;

  if v_sort_order < 0 or v_sort_order > 10000 then
    raise exception 'PROJECT_MEDIA_SORT_ORDER_INVALID' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'project-media-album:' || v_project_id || ':' || pg_catalog.lower(v_title),
      0
    )
  );

  if exists (
    select 1
      from public.project_media_albums a
     where a.project_id = v_project_id
       and a.archived_at is null
       and pg_catalog.lower(pg_catalog.btrim(a.title)) = pg_catalog.lower(v_title)
  ) then
    raise exception 'PROJECT_MEDIA_ALBUM_TITLE_EXISTS' using errcode = 'PT409';
  end if;

  insert into public.project_media_albums (
    project_id,
    title,
    description,
    is_public,
    sort_order,
    version,
    created_by_user_id,
    updated_by_user_id,
    created_at,
    updated_at
  )
  values (
    v_project_id,
    v_title,
    v_description,
    v_is_public,
    v_sort_order,
    1,
    p_app_user_id,
    p_app_user_id,
    v_now,
    v_now
  )
  returning * into v_album;

  return pg_catalog.jsonb_build_object(
    'album_id', v_album.album_id,
    'project_id', v_album.project_id,
    'title', v_album.title,
    'description', v_album.description,
    'is_public', v_album.is_public,
    'sort_order', v_album.sort_order,
    'version', v_album.version,
    'photo_count', 0,
    'cover_photo_id', null,
    'created_at', public.project_hub__internal_iso_utc(v_album.created_at),
    'updated_at', public.project_hub__internal_iso_utc(v_album.updated_at)
  );
end;
$function$;

revoke all on function public.project_hub_create_media_album_v1(uuid, uuid, text, text, text, boolean, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.project_hub_create_media_album_v1(uuid, uuid, text, text, text, boolean, integer)
  to service_role;

-- 3. public.project_hub_update_media_album_v1
create or replace function public.project_hub_update_media_album_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_project_id text,
  p_album_id uuid,
  p_expected_version integer,
  p_patch jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_album public.project_media_albums%rowtype;
  v_updated public.project_media_albums%rowtype;
  v_next_title text;
  v_next_description text;
  v_next_is_public boolean;
  v_next_sort_order integer;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_photo_count integer := 0;
  v_cover_photo_id uuid := null;
begin
  perform public.project_hub__internal_assert_manage_media(p_auth_subject, p_app_user_id, v_project_id);

  if p_album_id is null then
    raise exception 'PROJECT_MEDIA_ALBUM_NOT_FOUND' using errcode = 'P0002';
  end if;
  if p_expected_version is null or p_expected_version < 1 then
    raise exception 'EXPECTED_VERSION_REQUIRED' using errcode = '22023';
  end if;
  if p_patch is null
     or pg_catalog.jsonb_typeof(p_patch) <> 'object'
     or p_patch = '{}'::jsonb
     or (p_patch - array['title', 'description', 'is_public', 'sort_order']) <> '{}'::jsonb then
    raise exception 'PROJECT_MEDIA_PATCH_INVALID' using errcode = '22023';
  end if;

  select a.*
    into v_album
    from public.project_media_albums a
   where a.album_id = p_album_id
     and a.project_id = v_project_id
     and a.archived_at is null
   for update;

  if not found then
    raise exception 'PROJECT_MEDIA_ALBUM_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_album.version <> p_expected_version then
    raise exception 'VERSION_CONFLICT' using errcode = '40001';
  end if;

  v_next_title := v_album.title;
  v_next_description := v_album.description;
  v_next_is_public := v_album.is_public;
  v_next_sort_order := v_album.sort_order;

  if p_patch ? 'title' then
    if pg_catalog.jsonb_typeof(p_patch->'title') <> 'string' then
      raise exception 'PROJECT_MEDIA_ALBUM_TITLE_INVALID' using errcode = '22023';
    end if;
    v_next_title := nullif(pg_catalog.btrim(p_patch->>'title'), '');
    if v_next_title is null
       or pg_catalog.char_length(v_next_title) not between 1 and 120
       or v_next_title ~ '[\x00-\x1F\x7F]' then
      raise exception 'PROJECT_MEDIA_ALBUM_TITLE_INVALID' using errcode = '22023';
    end if;
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(
        'project-media-album:' || v_project_id || ':' || pg_catalog.lower(v_next_title),
        0
      )
    );
    if exists (
      select 1
        from public.project_media_albums other
       where other.project_id = v_project_id
         and other.album_id <> v_album.album_id
         and other.archived_at is null
         and pg_catalog.lower(pg_catalog.btrim(other.title)) = pg_catalog.lower(v_next_title)
    ) then
      raise exception 'PROJECT_MEDIA_ALBUM_TITLE_EXISTS' using errcode = 'PT409';
    end if;
  end if;

  if p_patch ? 'description' then
    if pg_catalog.jsonb_typeof(p_patch->'description') = 'null' then
      v_next_description := null;
    elsif pg_catalog.jsonb_typeof(p_patch->'description') = 'string' then
      v_next_description := nullif(pg_catalog.btrim(p_patch->>'description'), '');
      if v_next_description is not null and (
        pg_catalog.char_length(v_next_description) not between 1 and 500
        or v_next_description ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
      ) then
        raise exception 'PROJECT_MEDIA_ALBUM_DESCRIPTION_INVALID' using errcode = '22023';
      end if;
    else
      raise exception 'PROJECT_MEDIA_ALBUM_DESCRIPTION_INVALID' using errcode = '22023';
    end if;
  end if;

  if p_patch ? 'is_public' then
    if pg_catalog.jsonb_typeof(p_patch->'is_public') <> 'boolean' then
      raise exception 'PROJECT_MEDIA_PATCH_INVALID' using errcode = '22023';
    end if;
    v_next_is_public := (p_patch->>'is_public')::boolean;
  end if;

  if p_patch ? 'sort_order' then
    if pg_catalog.jsonb_typeof(p_patch->'sort_order') <> 'number'
       or (p_patch->>'sort_order') !~ '^-?[0-9]+$' then
      raise exception 'PROJECT_MEDIA_SORT_ORDER_INVALID' using errcode = '22023';
    end if;
    v_next_sort_order := (p_patch->>'sort_order')::integer;
    if v_next_sort_order < 0 or v_next_sort_order > 10000 then
      raise exception 'PROJECT_MEDIA_SORT_ORDER_INVALID' using errcode = '22023';
    end if;
  end if;

  update public.project_media_albums
     set title = v_next_title,
         description = v_next_description,
         is_public = v_next_is_public,
         sort_order = v_next_sort_order,
         version = v_album.version + 1,
         updated_by_user_id = p_app_user_id,
         updated_at = v_now
   where album_id = v_album.album_id
   returning * into v_updated;

  select pg_catalog.count(*)::integer,
         (array_agg(ph.photo_id order by ph.sort_order asc, ph.created_at asc, ph.photo_id asc) filter (where ph.is_cover = true))[1]
    into v_photo_count, v_cover_photo_id
    from public.project_media_photos ph
   where ph.album_id = v_updated.album_id
     and ph.project_id = v_updated.project_id
     and ph.deleted_at is null;

  return pg_catalog.jsonb_build_object(
    'album_id', v_updated.album_id,
    'project_id', v_updated.project_id,
    'title', v_updated.title,
    'description', v_updated.description,
    'is_public', v_updated.is_public,
    'sort_order', v_updated.sort_order,
    'version', v_updated.version,
    'photo_count', coalesce(v_photo_count, 0),
    'cover_photo_id', v_cover_photo_id,
    'created_at', public.project_hub__internal_iso_utc(v_updated.created_at),
    'updated_at', public.project_hub__internal_iso_utc(v_updated.updated_at)
  );
end;
$function$;

revoke all on function public.project_hub_update_media_album_v1(uuid, uuid, text, uuid, integer, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.project_hub_update_media_album_v1(uuid, uuid, text, uuid, integer, jsonb)
  to service_role;

-- 4. public.project_hub_delete_media_album_v1
create or replace function public.project_hub_delete_media_album_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_project_id text,
  p_album_id uuid,
  p_expected_version integer,
  p_mode text default 'EMPTY_ONLY',
  p_target_album_id uuid default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_mode text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_mode, 'EMPTY_ONLY')));
  v_album public.project_media_albums%rowtype;
  v_target public.project_media_albums%rowtype;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_photo_count integer := 0;
  v_moved_count integer := 0;
  v_deleted_count integer := 0;
  v_deleted_keys jsonb := '[]'::jsonb;
  v_lock_id uuid;
begin
  perform public.project_hub__internal_assert_manage_media(p_auth_subject, p_app_user_id, v_project_id);

  if p_album_id is null then
    raise exception 'PROJECT_MEDIA_ALBUM_NOT_FOUND' using errcode = 'P0002';
  end if;
  if p_expected_version is null or p_expected_version < 1 then
    raise exception 'EXPECTED_VERSION_REQUIRED' using errcode = '22023';
  end if;
  if v_mode not in ('EMPTY_ONLY', 'DELETE_WITH_PHOTOS', 'MOVE_PHOTOS') then
    raise exception 'PROJECT_MEDIA_DELETE_MODE_INVALID' using errcode = '22023';
  end if;

  if v_mode = 'MOVE_PHOTOS' then
    if p_target_album_id is null or p_target_album_id = p_album_id then
      raise exception 'PROJECT_MEDIA_TARGET_ALBUM_INVALID' using errcode = '22023';
    end if;
    -- Deterministic lock order to prevent deadlocks on concurrent bidirectional moves
    for v_lock_id in
      select x.id
        from unnest(array[p_album_id, p_target_album_id]) as x(id)
       order by x.id asc
    loop
      perform 1
        from public.project_media_albums a
       where a.album_id = v_lock_id
         and a.project_id = v_project_id
         and a.archived_at is null
       for update;
    end loop;

    select a.*
      into v_album
      from public.project_media_albums a
     where a.album_id = p_album_id
       and a.project_id = v_project_id
       and a.archived_at is null;
    if not found then
      raise exception 'PROJECT_MEDIA_ALBUM_NOT_FOUND' using errcode = 'P0002';
    end if;

    select a.*
      into v_target
      from public.project_media_albums a
     where a.album_id = p_target_album_id
       and a.project_id = v_project_id
       and a.archived_at is null;
    if not found then
      raise exception 'PROJECT_MEDIA_ALBUM_NOT_FOUND' using errcode = 'P0002';
    end if;
  else
    if p_target_album_id is not null then
      raise exception 'PROJECT_MEDIA_TARGET_ALBUM_INVALID' using errcode = '22023';
    end if;
    select a.*
      into v_album
      from public.project_media_albums a
     where a.album_id = p_album_id
       and a.project_id = v_project_id
       and a.archived_at is null
     for update;
    if not found then
      raise exception 'PROJECT_MEDIA_ALBUM_NOT_FOUND' using errcode = 'P0002';
    end if;
  end if;

  if v_album.version <> p_expected_version then
    raise exception 'VERSION_CONFLICT' using errcode = '40001';
  end if;

  perform ph.photo_id
    from public.project_media_photos ph
   where ph.album_id = v_album.album_id
     and ph.project_id = v_project_id
     and ph.deleted_at is null
   order by ph.photo_id asc
   for update;

  select pg_catalog.count(*)::integer
    into v_photo_count
    from public.project_media_photos ph
   where ph.album_id = v_album.album_id
     and ph.project_id = v_project_id
     and ph.deleted_at is null;

  if v_mode = 'EMPTY_ONLY' then
    if v_photo_count > 0 then
      raise exception 'PROJECT_MEDIA_ALBUM_NOT_EMPTY' using errcode = 'PT409';
    end if;
  elsif v_mode = 'DELETE_WITH_PHOTOS' then
    if v_photo_count > 0 then
      with deleted_rows as (
        update public.project_media_photos
           set deleted_at = v_now,
               deleted_by_user_id = p_app_user_id,
               is_cover = false,
               updated_at = v_now
         where album_id = v_album.album_id
           and project_id = v_project_id
           and deleted_at is null
         returning photo_id, storage_key
      )
      select pg_catalog.count(*)::integer,
             coalesce(pg_catalog.jsonb_agg(dr.storage_key order by dr.photo_id asc), '[]'::jsonb)
        into v_deleted_count, v_deleted_keys
        from deleted_rows dr;
    end if;
  elsif v_mode = 'MOVE_PHOTOS' then
    if v_photo_count > 0 then
      update public.project_media_photos
         set album_id = p_target_album_id,
             updated_at = v_now
       where album_id = v_album.album_id
         and project_id = v_project_id
         and deleted_at is null;
      get diagnostics v_moved_count = row_count;
    end if;
  end if;

  update public.project_media_albums
     set archived_at = v_now,
         archived_by_user_id = p_app_user_id,
         updated_by_user_id = p_app_user_id,
         updated_at = v_now,
         version = v_album.version + 1
   where album_id = v_album.album_id;

  return pg_catalog.jsonb_build_object(
    'album_id', v_album.album_id,
    'deleted', true,
    'moved_photo_count', coalesce(v_moved_count, 0),
    'deleted_photo_count', coalesce(v_deleted_count, 0),
    'deleted_storage_keys', coalesce(v_deleted_keys, '[]'::jsonb)
  );
end;
$function$;

revoke all on function public.project_hub_delete_media_album_v1(uuid, uuid, text, uuid, integer, text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.project_hub_delete_media_album_v1(uuid, uuid, text, uuid, integer, text, uuid)
  to service_role;

-- 5. public.project_hub_register_media_photo_v1
create or replace function public.project_hub_register_media_photo_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_project_id text,
  p_photo_id uuid,
  p_album_id uuid,
  p_new_album_title text,
  p_new_album_is_public boolean,
  p_storage_key text,
  p_mime_type text,
  p_byte_size integer,
  p_width integer,
  p_height integer,
  p_sha256 text,
  p_caption text default null,
  p_is_cover boolean default false
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_new_title text := nullif(pg_catalog.btrim(coalesce(p_new_album_title, '')), '');
  v_storage_key text := nullif(pg_catalog.btrim(coalesce(p_storage_key, '')), '');
  v_mime_type text := nullif(pg_catalog.btrim(coalesce(p_mime_type, '')), '');
  v_sha256 text := pg_catalog.lower(nullif(pg_catalog.btrim(coalesce(p_sha256, '')), ''));
  v_caption text := nullif(pg_catalog.btrim(coalesce(p_caption, '')), '');
  v_is_cover boolean := coalesce(p_is_cover, false);
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_album public.project_media_albums%rowtype;
  v_photo public.project_media_photos%rowtype;
  v_next_sort integer := 0;
  v_album_photo_count integer := 0;
  v_album_cover_photo_id uuid := null;
  v_uploader_name text;
begin
  perform public.project_hub__internal_assert_manage_media(p_auth_subject, p_app_user_id, v_project_id);

  if p_photo_id is null then
    raise exception 'PROJECT_MEDIA_FILE_INVALID' using errcode = '22023';
  end if;
  if v_storage_key is null
     or v_storage_key !~ '^(preview|production)/project-media/[a-zA-Z0-9._:-]+/[0-9a-f-]{36}\.(webp|jpg|png)$' then
    raise exception 'PROJECT_MEDIA_FILE_INVALID' using errcode = '22023';
  end if;
  if v_mime_type is null or v_mime_type not in ('image/webp', 'image/jpeg', 'image/png') then
    raise exception 'PROJECT_MEDIA_FILE_INVALID' using errcode = '22023';
  end if;
  if p_byte_size is null or p_byte_size not between 1 and 10485760 then
    raise exception 'PROJECT_MEDIA_FILE_INVALID' using errcode = '22023';
  end if;
  if p_width is null or p_width not between 16 and 8192 then
    raise exception 'PROJECT_MEDIA_FILE_INVALID' using errcode = '22023';
  end if;
  if p_height is null or p_height not between 16 and 8192 then
    raise exception 'PROJECT_MEDIA_FILE_INVALID' using errcode = '22023';
  end if;
  if v_sha256 is null or v_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'PROJECT_MEDIA_FILE_INVALID' using errcode = '22023';
  end if;
  if v_caption is not null and (
    pg_catalog.char_length(v_caption) not between 1 and 300
    or v_caption ~ '[\x00-\x1F\x7F]'
  ) then
    raise exception 'PROJECT_MEDIA_CAPTION_INVALID' using errcode = '22023';
  end if;

  if p_album_id is not null then
    select a.*
      into v_album
      from public.project_media_albums a
     where a.album_id = p_album_id
       and a.project_id = v_project_id
       and a.archived_at is null
     for update;
    if not found then
      raise exception 'PROJECT_MEDIA_ALBUM_NOT_FOUND' using errcode = 'P0002';
    end if;
  else
    if v_new_title is null
       or pg_catalog.char_length(v_new_title) not between 1 and 120
       or v_new_title ~ '[\x00-\x1F\x7F]' then
      raise exception 'PROJECT_MEDIA_ALBUM_TITLE_INVALID' using errcode = '22023';
    end if;

    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(
        'project-media-album:' || v_project_id || ':' || pg_catalog.lower(v_new_title),
        0
      )
    );

    select a.*
      into v_album
      from public.project_media_albums a
     where a.project_id = v_project_id
       and a.archived_at is null
       and pg_catalog.lower(pg_catalog.btrim(a.title)) = pg_catalog.lower(v_new_title)
     for update;

    if not found then
      insert into public.project_media_albums (
        project_id,
        title,
        description,
        is_public,
        sort_order,
        version,
        created_by_user_id,
        updated_by_user_id,
        created_at,
        updated_at
      )
      values (
        v_project_id,
        v_new_title,
        null,
        coalesce(p_new_album_is_public, true),
        0,
        1,
        p_app_user_id,
        p_app_user_id,
        v_now,
        v_now
      )
      returning * into v_album;
    end if;
  end if;

  if v_is_cover then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('project-media-cover:' || v_project_id, 0)
    );
    update public.project_media_photos
       set is_cover = false,
           updated_at = v_now
     where project_id = v_project_id
       and is_cover = true
       and deleted_at is null;
  end if;

  select least(10000, coalesce(max(ph.sort_order) + 1, 0))
    into v_next_sort
    from public.project_media_photos ph
   where ph.album_id = v_album.album_id
     and ph.project_id = v_project_id
     and ph.deleted_at is null;

  insert into public.project_media_photos (
    photo_id,
    project_id,
    album_id,
    storage_key,
    mime_type,
    byte_size,
    width,
    height,
    sha256,
    caption,
    is_cover,
    sort_order,
    uploaded_by_user_id,
    created_at,
    updated_at
  )
  values (
    p_photo_id,
    v_project_id,
    v_album.album_id,
    v_storage_key,
    v_mime_type,
    p_byte_size,
    p_width,
    p_height,
    v_sha256,
    v_caption,
    v_is_cover,
    v_next_sort,
    p_app_user_id,
    v_now,
    v_now
  )
  returning * into v_photo;

  select pg_catalog.count(*)::integer,
         (array_agg(ph.photo_id order by ph.sort_order asc, ph.created_at asc, ph.photo_id asc) filter (where ph.is_cover = true))[1]
    into v_album_photo_count, v_album_cover_photo_id
    from public.project_media_photos ph
   where ph.album_id = v_album.album_id
     and ph.project_id = v_project_id
     and ph.deleted_at is null;

  select coalesce(
           public.project_hub__internal_resolve_display_name(u.app_user_id, u.display_name),
           u.display_name,
           u.app_user_id::text
         )
    into v_uploader_name
    from public.direct_entry_app_users u
   where u.app_user_id = v_photo.uploaded_by_user_id;

  return pg_catalog.jsonb_build_object(
    'album', pg_catalog.jsonb_build_object(
      'album_id', v_album.album_id,
      'project_id', v_album.project_id,
      'title', v_album.title,
      'description', v_album.description,
      'is_public', v_album.is_public,
      'sort_order', v_album.sort_order,
      'version', v_album.version,
      'photo_count', coalesce(v_album_photo_count, 0),
      'cover_photo_id', v_album_cover_photo_id,
      'created_at', public.project_hub__internal_iso_utc(v_album.created_at),
      'updated_at', public.project_hub__internal_iso_utc(v_album.updated_at)
    ),
    'photo', pg_catalog.jsonb_build_object(
      'photo_id', v_photo.photo_id,
      'project_id', v_photo.project_id,
      'album_id', v_photo.album_id,
      'mime_type', v_photo.mime_type,
      'byte_size', v_photo.byte_size,
      'width', v_photo.width,
      'height', v_photo.height,
      'sha256', v_photo.sha256,
      'caption', v_photo.caption,
      'is_cover', v_photo.is_cover,
      'sort_order', v_photo.sort_order,
      'uploaded_by_user_id', v_photo.uploaded_by_user_id,
      'uploaded_by_display_name', v_uploader_name,
      'created_at', public.project_hub__internal_iso_utc(v_photo.created_at),
      'updated_at', public.project_hub__internal_iso_utc(v_photo.updated_at)
    )
  );
end;
$function$;

revoke all on function public.project_hub_register_media_photo_v1(uuid, uuid, text, uuid, uuid, text, boolean, text, text, integer, integer, integer, text, text, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.project_hub_register_media_photo_v1(uuid, uuid, text, uuid, uuid, text, boolean, text, text, integer, integer, integer, text, text, boolean)
  to service_role;

-- 6. public.project_hub_update_media_photo_v1
create or replace function public.project_hub_update_media_photo_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_project_id text,
  p_photo_id uuid,
  p_patch jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_photo public.project_media_photos%rowtype;
  v_updated public.project_media_photos%rowtype;
  v_next_caption text;
  v_next_album_id uuid;
  v_next_is_cover boolean;
  v_next_sort_order integer;
  v_raw text;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_uploader_name text;
begin
  perform public.project_hub__internal_assert_manage_media(p_auth_subject, p_app_user_id, v_project_id);

  if p_photo_id is null then
    raise exception 'PROJECT_MEDIA_PHOTO_NOT_FOUND' using errcode = 'P0002';
  end if;
  if p_patch is null
     or pg_catalog.jsonb_typeof(p_patch) <> 'object'
     or p_patch = '{}'::jsonb
     or (p_patch - array['caption', 'album_id', 'is_cover', 'sort_order']) <> '{}'::jsonb then
    raise exception 'PROJECT_MEDIA_PATCH_INVALID' using errcode = '22023';
  end if;

  select ph.*
    into v_photo
    from public.project_media_photos ph
    join public.project_media_albums a
      on a.album_id = ph.album_id
     and a.project_id = ph.project_id
   where ph.photo_id = p_photo_id
     and ph.project_id = v_project_id
     and ph.deleted_at is null
     and a.archived_at is null
   for update of ph;

  if not found then
    raise exception 'PROJECT_MEDIA_PHOTO_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_next_caption := v_photo.caption;
  v_next_album_id := v_photo.album_id;
  v_next_is_cover := v_photo.is_cover;
  v_next_sort_order := v_photo.sort_order;

  if p_patch ? 'caption' then
    if pg_catalog.jsonb_typeof(p_patch->'caption') = 'null' then
      v_next_caption := null;
    elsif pg_catalog.jsonb_typeof(p_patch->'caption') = 'string' then
      v_next_caption := nullif(pg_catalog.btrim(p_patch->>'caption'), '');
      if v_next_caption is not null and (
        pg_catalog.char_length(v_next_caption) not between 1 and 300
        or v_next_caption ~ '[\x00-\x1F\x7F]'
      ) then
        raise exception 'PROJECT_MEDIA_CAPTION_INVALID' using errcode = '22023';
      end if;
    else
      raise exception 'PROJECT_MEDIA_CAPTION_INVALID' using errcode = '22023';
    end if;
  end if;

  if p_patch ? 'album_id' then
    if pg_catalog.jsonb_typeof(p_patch->'album_id') <> 'string' then
      raise exception 'PROJECT_MEDIA_PATCH_INVALID' using errcode = '22023';
    end if;
    v_raw := nullif(pg_catalog.btrim(p_patch->>'album_id'), '');
    if v_raw is null then
      raise exception 'PROJECT_MEDIA_PATCH_INVALID' using errcode = '22023';
    end if;
    begin
      v_next_album_id := v_raw::uuid;
    exception when others then
      raise exception 'PROJECT_MEDIA_PATCH_INVALID' using errcode = '22023';
    end;
    perform 1
      from public.project_media_albums a
     where a.album_id = v_next_album_id
       and a.project_id = v_project_id
       and a.archived_at is null
     for update;
    if not found then
      raise exception 'PROJECT_MEDIA_ALBUM_NOT_FOUND' using errcode = 'P0002';
    end if;
  end if;

  if p_patch ? 'is_cover' then
    if pg_catalog.jsonb_typeof(p_patch->'is_cover') <> 'boolean' then
      raise exception 'PROJECT_MEDIA_PATCH_INVALID' using errcode = '22023';
    end if;
    v_next_is_cover := (p_patch->>'is_cover')::boolean;
    if v_next_is_cover then
      perform pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended('project-media-cover:' || v_project_id, 0)
      );
      update public.project_media_photos
         set is_cover = false,
             updated_at = v_now
       where project_id = v_project_id
         and photo_id <> v_photo.photo_id
         and is_cover = true
         and deleted_at is null;
    end if;
  end if;

  if p_patch ? 'sort_order' then
    if pg_catalog.jsonb_typeof(p_patch->'sort_order') <> 'number'
       or (p_patch->>'sort_order') !~ '^-?[0-9]+$' then
      raise exception 'PROJECT_MEDIA_SORT_ORDER_INVALID' using errcode = '22023';
    end if;
    v_next_sort_order := (p_patch->>'sort_order')::integer;
    if v_next_sort_order < 0 or v_next_sort_order > 10000 then
      raise exception 'PROJECT_MEDIA_SORT_ORDER_INVALID' using errcode = '22023';
    end if;
  end if;

  update public.project_media_photos
     set caption = v_next_caption,
         album_id = v_next_album_id,
         is_cover = v_next_is_cover,
         sort_order = v_next_sort_order,
         updated_at = v_now
   where photo_id = v_photo.photo_id
   returning * into v_updated;

  select coalesce(
           public.project_hub__internal_resolve_display_name(u.app_user_id, u.display_name),
           u.display_name,
           u.app_user_id::text
         )
    into v_uploader_name
    from public.direct_entry_app_users u
   where u.app_user_id = v_updated.uploaded_by_user_id;

  return pg_catalog.jsonb_build_object(
    'photo_id', v_updated.photo_id,
    'project_id', v_updated.project_id,
    'album_id', v_updated.album_id,
    'mime_type', v_updated.mime_type,
    'byte_size', v_updated.byte_size,
    'width', v_updated.width,
    'height', v_updated.height,
    'sha256', v_updated.sha256,
    'caption', v_updated.caption,
    'is_cover', v_updated.is_cover,
    'sort_order', v_updated.sort_order,
    'uploaded_by_user_id', v_updated.uploaded_by_user_id,
    'uploaded_by_display_name', v_uploader_name,
    'created_at', public.project_hub__internal_iso_utc(v_updated.created_at),
    'updated_at', public.project_hub__internal_iso_utc(v_updated.updated_at)
  );
end;
$function$;

revoke all on function public.project_hub_update_media_photo_v1(uuid, uuid, text, uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.project_hub_update_media_photo_v1(uuid, uuid, text, uuid, jsonb)
  to service_role;

-- 7. public.project_hub_delete_media_photo_v1
create or replace function public.project_hub_delete_media_photo_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_project_id text,
  p_photo_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_photo public.project_media_photos%rowtype;
  v_now timestamptz := pg_catalog.clock_timestamp();
begin
  perform public.project_hub__internal_assert_manage_media(p_auth_subject, p_app_user_id, v_project_id);

  if p_photo_id is null then
    raise exception 'PROJECT_MEDIA_PHOTO_NOT_FOUND' using errcode = 'P0002';
  end if;

  select ph.*
    into v_photo
    from public.project_media_photos ph
   where ph.photo_id = p_photo_id
     and ph.project_id = v_project_id
     and ph.deleted_at is null
   for update;

  if not found then
    raise exception 'PROJECT_MEDIA_PHOTO_NOT_FOUND' using errcode = 'P0002';
  end if;

  update public.project_media_photos
     set deleted_at = v_now,
         deleted_by_user_id = p_app_user_id,
         is_cover = false,
         updated_at = v_now
   where photo_id = v_photo.photo_id;

  return pg_catalog.jsonb_build_object(
    'photo_id', v_photo.photo_id,
    'album_id', v_photo.album_id,
    'deleted', true,
    'storage_key', v_photo.storage_key
  );
end;
$function$;

revoke all on function public.project_hub_delete_media_photo_v1(uuid, uuid, text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.project_hub_delete_media_photo_v1(uuid, uuid, text, uuid)
  to service_role;

-- 8. public.project_hub_get_media_photo_meta_v1
create or replace function public.project_hub_get_media_photo_meta_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_project_id text,
  p_photo_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_meta jsonb := null;
begin
  perform public.project_hub__internal_assert_internal_actor(p_auth_subject, p_app_user_id);

  if v_project_id is null or not exists (
    select 1 from public.direct_entry_projects p where p.project_id = v_project_id
  ) then
    raise exception 'PROJECT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if p_photo_id is null then
    return null;
  end if;

  select pg_catalog.jsonb_build_object(
           'photo_id', ph.photo_id,
           'project_id', ph.project_id,
           'album_id', ph.album_id,
           'storage_key', ph.storage_key,
           'mime_type', ph.mime_type,
           'byte_size', ph.byte_size,
           'sha256', ph.sha256
         )
    into v_meta
    from public.project_media_photos ph
    join public.project_media_albums a
      on a.album_id = ph.album_id
     and a.project_id = ph.project_id
   where ph.photo_id = p_photo_id
     and ph.project_id = v_project_id
     and ph.deleted_at is null
     and a.archived_at is null;

  return v_meta;
end;
$function$;

revoke all on function public.project_hub_get_media_photo_meta_v1(uuid, uuid, text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.project_hub_get_media_photo_meta_v1(uuid, uuid, text, uuid)
  to service_role;

-- 9. public.public_jobs_get_project_media_by_slug_v1
create or replace function public.public_jobs_get_project_media_by_slug_v1(
  p_slug_or_code text
)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  with input as (
    select pg_catalog.lower(pg_catalog.btrim(coalesce(p_slug_or_code, ''))) as k
  ),
  target as (
    select b.brief_id,
           b.project_id,
           s.alias_slug as canonical_slug
      from input i
      join public.recruitment_project_briefs b
        on b.brief_id = coalesce(
          (
            select a.brief_id
              from public.recruitment_project_brief_slug_aliases a
             where a.alias_slug = i.k
          ),
          case
            when i.k ~ '^(bi-)?[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'
              then pg_catalog.regexp_replace(i.k, '^bi-', '')::uuid
          end
        )
      join public.recruitment_project_brief_slug_aliases s
        on s.brief_id = b.brief_id
       and s.is_canonical = true
     where b.status = 'PUBLISHED'
  ),
  public_albums as (
    select t.canonical_slug,
           a.album_id,
           a.title,
           a.description,
           a.sort_order,
           a.created_at,
           ph_agg.photo_count,
           ph_agg.cover_photo_id,
           ph_agg.photos
      from target t
      join public.project_media_albums a
        on a.project_id = t.project_id
       and a.archived_at is null
       and a.is_public = true
      join lateral (
        select pg_catalog.count(*)::integer as photo_count,
               (array_agg(ph.photo_id order by ph.sort_order asc, ph.created_at asc, ph.photo_id asc) filter (where ph.is_cover = true))[1] as cover_photo_id,
               pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object(
                   'photo_id', ph.photo_id,
                   'album_id', ph.album_id,
                   'caption', ph.caption,
                   'width', ph.width,
                   'height', ph.height,
                   'is_cover', ph.is_cover,
                   'sort_order', ph.sort_order,
                   'url', '/api/public/project-photos/' || ph.photo_id::text
                 )
                 order by ph.sort_order asc, ph.created_at asc, ph.photo_id asc
               ) as photos
          from public.project_media_photos ph
         where ph.album_id = a.album_id
           and ph.project_id = a.project_id
           and ph.deleted_at is null
      ) ph_agg on ph_agg.photo_count >= 1
  )
  select pg_catalog.jsonb_build_object(
           'canonical_slug', t.canonical_slug,
           'total_photo_count', coalesce((select pg_catalog.sum(pa.photo_count)::integer from public_albums pa), 0),
           'cover_photo_id', (
             select pa.cover_photo_id
               from public_albums pa
              where pa.cover_photo_id is not null
              order by pa.sort_order asc, pa.created_at asc, pa.album_id asc
              limit 1
           ),
           'albums', coalesce(
             (
               select pg_catalog.jsonb_agg(
                        pg_catalog.jsonb_build_object(
                          'album_id', pa.album_id,
                          'title', pa.title,
                          'description', pa.description,
                          'sort_order', pa.sort_order,
                          'photo_count', pa.photo_count,
                          'photos', pa.photos
                        )
                        order by pa.sort_order asc, pa.created_at asc, pa.album_id asc
                      )
                 from public_albums pa
             ),
             '[]'::jsonb
           )
         )
    from target t
$$;

revoke all on function public.public_jobs_get_project_media_by_slug_v1(text)
  from public, anon, authenticated, service_role;
grant execute on function public.public_jobs_get_project_media_by_slug_v1(text)
  to service_role;

-- 10. public.public_jobs_get_public_photo_meta_v1
create or replace function public.public_jobs_get_public_photo_meta_v1(
  p_photo_id uuid
)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select pg_catalog.jsonb_build_object(
           'photo_id', ph.photo_id,
           'storage_key', ph.storage_key,
           'mime_type', ph.mime_type,
           'byte_size', ph.byte_size,
           'sha256', ph.sha256
         )
    from public.project_media_photos ph
    join public.project_media_albums a
      on a.album_id = ph.album_id
     and a.project_id = ph.project_id
   where p_photo_id is not null
     and ph.photo_id = p_photo_id
     and ph.deleted_at is null
     and a.archived_at is null
     and a.is_public = true
     and exists (
       select 1
         from public.recruitment_project_briefs b
        where b.project_id = ph.project_id
          and b.status = 'PUBLISHED'
     )
$$;

revoke all on function public.public_jobs_get_public_photo_meta_v1(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.public_jobs_get_public_photo_meta_v1(uuid)
  to service_role;

-- =============================================================================
-- SECTION 4: Owner Alignment & Fail-Closed Postcheck
-- =============================================================================

do $owner_align$
declare
  v_base_owner_oid oid;
  v_base_owner name;
  v_base_owner_bypassrls boolean := false;
  v_can_set_owner boolean := false;
  v_table text;
  v_rel_owner oid;
  v_sig text;
  v_oid oid;
  v_proc_owner oid;
  v_tables text[] := array[
    'public.project_media_albums',
    'public.project_media_photos'
  ];
  v_all_sigs text[] := array[
    'public.project_hub__internal_resolve_permissions(uuid, uuid, text)',
    'public.project_hub__internal_assert_manage_media(uuid, uuid, text)',
    'public.project_hub_list_media_v1(uuid, uuid, text)',
    'public.project_hub_create_media_album_v1(uuid, uuid, text, text, text, boolean, integer)',
    'public.project_hub_update_media_album_v1(uuid, uuid, text, uuid, integer, jsonb)',
    'public.project_hub_delete_media_album_v1(uuid, uuid, text, uuid, integer, text, uuid)',
    'public.project_hub_register_media_photo_v1(uuid, uuid, text, uuid, uuid, text, boolean, text, text, integer, integer, integer, text, text, boolean)',
    'public.project_hub_update_media_photo_v1(uuid, uuid, text, uuid, jsonb)',
    'public.project_hub_delete_media_photo_v1(uuid, uuid, text, uuid)',
    'public.project_hub_get_media_photo_meta_v1(uuid, uuid, text, uuid)',
    'public.public_jobs_get_project_media_by_slug_v1(text)',
    'public.public_jobs_get_public_photo_meta_v1(uuid)'
  ];
begin
  select c.relowner, r.rolname, (r.rolsuper or r.rolbypassrls)
    into v_base_owner_oid, v_base_owner, v_base_owner_bypassrls
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entry_projects'::pg_catalog.regclass;

  if v_base_owner is null or v_base_owner_oid is null or not coalesce(v_base_owner_bypassrls, false) then
    raise exception 'Migration 20261213173000 owner_align failed: base owner missing or lacks BYPASSRLS'
      using errcode = '55000';
  end if;

  v_can_set_owner := pg_catalog.pg_has_role(current_user, v_base_owner_oid, 'SET');
  if not v_can_set_owner then
    return;
  end if;

  foreach v_table in array v_tables loop
    v_oid := v_table::pg_catalog.regclass;
    select c.relowner into v_rel_owner from pg_catalog.pg_class c where c.oid = v_oid;
    if v_rel_owner is distinct from v_base_owner_oid then
      execute pg_catalog.format('alter table %s owner to %I', v_table, v_base_owner);
    end if;
  end loop;

  foreach v_sig in array v_all_sigs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Migration 20261213173000 owner_align failed: missing function %', v_sig
        using errcode = '55000';
    end if;
    select p.proowner into v_proc_owner from pg_catalog.pg_proc p where p.oid = v_oid;
    if v_proc_owner is distinct from v_base_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_base_owner);
    end if;
  end loop;
end
$owner_align$;

do $postcheck$
declare
  v_tables text[] := array[
    'public.project_media_albums',
    'public.project_media_photos'
  ];
  v_unique_fn_names text[] := array[
    'project_hub__internal_resolve_permissions',
    'project_hub__internal_assert_manage_media',
    'project_hub_list_media_v1',
    'project_hub_create_media_album_v1',
    'project_hub_update_media_album_v1',
    'project_hub_delete_media_album_v1',
    'project_hub_register_media_photo_v1',
    'project_hub_update_media_photo_v1',
    'project_hub_delete_media_photo_v1',
    'project_hub_get_media_photo_meta_v1',
    'public_jobs_get_project_media_by_slug_v1',
    'public_jobs_get_public_photo_meta_v1'
  ];
  v_service_rpcs text[] := array[
    'public.project_hub_list_media_v1(uuid, uuid, text)',
    'public.project_hub_create_media_album_v1(uuid, uuid, text, text, text, boolean, integer)',
    'public.project_hub_update_media_album_v1(uuid, uuid, text, uuid, integer, jsonb)',
    'public.project_hub_delete_media_album_v1(uuid, uuid, text, uuid, integer, text, uuid)',
    'public.project_hub_register_media_photo_v1(uuid, uuid, text, uuid, uuid, text, boolean, text, text, integer, integer, integer, text, text, boolean)',
    'public.project_hub_update_media_photo_v1(uuid, uuid, text, uuid, jsonb)',
    'public.project_hub_delete_media_photo_v1(uuid, uuid, text, uuid)',
    'public.project_hub_get_media_photo_meta_v1(uuid, uuid, text, uuid)',
    'public.public_jobs_get_project_media_by_slug_v1(text)',
    'public.public_jobs_get_public_photo_meta_v1(uuid)'
  ];
  v_internal_fns text[] := array[
    'public.project_hub__internal_resolve_permissions(uuid, uuid, text)',
    'public.project_hub__internal_assert_manage_media(uuid, uuid, text)'
  ];
  v_table text;
  v_tbl_rec record;
  v_policy_count integer := 0;
  v_fn_name text;
  v_sig text;
  v_overload_count integer;
  v_oid oid;
  v_rec record;
  v_bad_internal_count integer := 0;
begin
  foreach v_table in array v_tables loop
    v_oid := pg_catalog.to_regclass(v_table);
    if v_oid is null then
      raise exception 'Migration 20261213173000 postcheck failed: missing table %', v_table
        using errcode = '55000';
    end if;

    select c.relrowsecurity,
           c.relforcerowsecurity,
           (r.rolsuper or r.rolbypassrls) as owner_bypassrls
      into v_tbl_rec
      from pg_catalog.pg_class c
      join pg_catalog.pg_roles r on r.oid = c.relowner
     where c.oid = v_oid;

    if not coalesce(v_tbl_rec.relrowsecurity, false)
       or not coalesce(v_tbl_rec.relforcerowsecurity, false)
       or not coalesce(v_tbl_rec.owner_bypassrls, false) then
      raise exception 'Migration 20261213173000 postcheck failed: RLS/BYPASSRLS invalid on %', v_table
        using errcode = '55000';
    end if;

    select pg_catalog.count(*)::integer
      into v_policy_count
      from pg_catalog.pg_policy p
     where p.polrelid = v_oid;

    if v_policy_count <> 0 then
      raise exception 'Migration 20261213173000 postcheck failed: expected 0 policies on %, got %', v_table, v_policy_count
        using errcode = '55000';
    end if;

    if pg_catalog.has_table_privilege('public', v_oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
       or pg_catalog.has_table_privilege('anon', v_oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
       or pg_catalog.has_table_privilege('authenticated', v_oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
       or pg_catalog.has_table_privilege('service_role', v_oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') then
      raise exception 'Migration 20261213173000 postcheck failed: unexpected table privilege on %', v_table
        using errcode = '55000';
    end if;
  end loop;

  foreach v_fn_name in array v_unique_fn_names loop
    select pg_catalog.count(*)::integer
      into v_overload_count
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname = v_fn_name;

    if v_overload_count <> 1 then
      raise exception 'Migration 20261213173000 postcheck failed: expected exactly 1 overload for %, got %', v_fn_name, v_overload_count
        using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_service_rpcs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Migration 20261213173000 postcheck failed: missing service RPC %', v_sig
        using errcode = '55000';
    end if;

    select p.prosecdef, p.proconfig, (r.rolsuper or r.rolbypassrls) as owner_bypassrls
      into v_rec
      from pg_catalog.pg_proc p
      join pg_catalog.pg_roles r on r.oid = p.proowner
     where p.oid = v_oid;

    if not coalesce(v_rec.prosecdef, false)
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[])))
       or not coalesce(v_rec.owner_bypassrls, false) then
      raise exception 'Migration 20261213173000 postcheck failed: definer/search_path/BYPASSRLS invalid on %', v_sig
        using errcode = '55000';
    end if;

    if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'Migration 20261213173000 postcheck failed: RPC ACL invalid on %', v_sig
        using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_internal_fns loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Migration 20261213173000 postcheck failed: missing internal fn %', v_sig
        using errcode = '55000';
    end if;

    select p.prosecdef, p.proconfig, (r.rolsuper or r.rolbypassrls) as owner_bypassrls
      into v_rec
      from pg_catalog.pg_proc p
      join pg_catalog.pg_roles r on r.oid = p.proowner
     where p.oid = v_oid;

    if not coalesce(v_rec.prosecdef, false)
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[])))
       or not coalesce(v_rec.owner_bypassrls, false) then
      raise exception 'Migration 20261213173000 postcheck failed: internal definer/search_path/BYPASSRLS invalid on %', v_sig
        using errcode = '55000';
    end if;

    if pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE') then
      raise exception 'Migration 20261213173000 postcheck failed: internal ACL invalid on %', v_sig
        using errcode = '55000';
    end if;
  end loop;

  select pg_catalog.count(*)::integer
    into v_bad_internal_count
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and pg_catalog.strpos(p.proname, '__internal_') > 0
     and (
       pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE')
     );

  if v_bad_internal_count <> 0 then
    raise exception 'Migration 20261213173000 postcheck failed: % *__internal_* function(s) have unexpected EXECUTE grants', v_bad_internal_count
      using errcode = '55000';
  end if;
end
$postcheck$;

commit;

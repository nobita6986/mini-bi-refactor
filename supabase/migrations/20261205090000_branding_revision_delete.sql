-- Delete inactive branding snapshots in BI and the public jobs portal.
-- Keep active revision and asset foreign keys restrictive.

begin;

-- A restored revision stores its own branding fields and survives removal of its source.
-- Match the portal's existing lineage behavior.
alter table public.org_branding_revisions
  drop constraint org_branding_revisions_source_revision_id_fkey,
  add constraint org_branding_revisions_source_revision_id_fkey
    foreign key (source_revision_id)
    references public.org_branding_revisions(revision_id) on delete set null;

create or replace function public.org_branding_delete_revision_v1(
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
begin
  perform public.org_appearance__internal_assert_admin_actor(p_actor_user_id);

  if p_expected_version is null or p_expected_version < 1 or p_target_revision_id is null then
    raise exception 'APPEARANCE_VALIDATION_ERROR' using errcode = '22023';
  end if;

  -- Serialize with apply and restore before inspecting or deleting a revision.
  select *
    into v_state
    from public.org_branding_state st
   where st.id = 1
     for update;

  if not found then
    raise exception 'APPEARANCE_UNAVAILABLE' using errcode = 'P0002';
  end if;

  if v_state.version <> p_expected_version then
    raise exception 'ORG_BRANDING_VERSION_CONFLICT:%', v_state.version
      using errcode = 'PT409';
  end if;

  if v_state.active_revision_id = p_target_revision_id then
    raise exception 'BRANDING_REVISION_ACTIVE' using errcode = 'PT409';
  end if;

  delete from public.org_branding_revisions
   where revision_id = p_target_revision_id;

  if not found then
    raise exception 'BRANDING_REVISION_NOT_FOUND' using errcode = 'P0002';
  end if;

  update public.org_branding_state
     set version = version + 1,
         updated_by = p_actor_user_id,
         updated_at = pg_catalog.clock_timestamp()
   where id = 1;

  return public.org_appearance_admin_get_v1(p_actor_user_id);
end;
$function$;

revoke all on function public.org_branding_delete_revision_v1(uuid, integer, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.org_branding_delete_revision_v1(uuid, integer, uuid)
  to service_role;

create or replace function public.portal_branding_delete_revision_v1(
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
begin
  perform public.org_appearance__internal_assert_admin_actor(p_actor_user_id);

  if p_expected_version is null or p_expected_version < 1 or p_target_revision_id is null then
    raise exception 'PORTAL_BRANDING_VALIDATION_ERROR' using errcode = '22023';
  end if;

  -- Serialize with apply and restore before inspecting or deleting a revision.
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

  if v_state.active_revision_id = p_target_revision_id then
    raise exception 'PORTAL_BRANDING_REVISION_ACTIVE' using errcode = 'PT409';
  end if;

  delete from public.portal_branding_revisions
   where id = p_target_revision_id;

  if not found then
    raise exception 'PORTAL_BRANDING_REVISION_NOT_FOUND' using errcode = 'P0002';
  end if;

  update public.portal_branding_state
     set version = version + 1,
         updated_by = p_actor_user_id,
         updated_at = pg_catalog.clock_timestamp()
   where id = 1;

  return public.portal_branding_admin_get_v1(p_actor_user_id);
end;
$function$;

revoke all on function public.portal_branding_delete_revision_v1(uuid, integer, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.portal_branding_delete_revision_v1(uuid, integer, uuid)
  to service_role;

-- Keep each history read bounded while letting admins reach every older revision.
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
                and rev.slogan = 'Bản đồ 3D Khu công nghiệp & Nhà máy') as is_default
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

commit;

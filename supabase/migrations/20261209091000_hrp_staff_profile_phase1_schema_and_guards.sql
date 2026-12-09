-- =============================================================================
-- HRP Staff Profile Phase 1: Schema Extensions, External Account Isolation &
-- OCC-Guarded Profile Fields Write RPC
--
-- Scope (100% forward migration, single transaction):
--   1. Nullable Phase 1 personal/contact fields on `public.organization_persons`:
--      `phone`, `contact_email`, `address`, `job_title` (NO fake defaults;
--      unverified values stay NULL) with strict CHECK constraints.
--   2. External account isolation (`partner_accounts` VENDOR/COLLABORATOR and
--      `worker_accounts` NLD) across internal HRP directory/account readers and
--      person-account link writers:
--        - `public.direct_entry_list_app_users_admin`
--        - `public.org_department_list_user_directory_admin`
--        - `public.org_department_get_user_directory_entry_admin`
--        - `public.org_department_link_account_person_admin`
--        - `public.org_department_create_person_admin`
--        - `public.org_department__internal_guard_temporal_invariants` (DB-level guard)
--   3. New OCC + idempotency + audit-guarded write RPC:
--      `public.hrp_profile_update_fields_admin(...)` (`service_role` only).
--   4. Owner alignment & fail-closed `$postcheck$` block.
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Phase 1 Nullable Contact/Profile Columns on organization_persons
-- =============================================================================

alter table public.organization_persons
  add column if not exists phone text null,
  add column if not exists contact_email text null,
  add column if not exists address text null,
  add column if not exists job_title text null;

alter table public.organization_persons
  drop constraint if exists organization_persons_phone_chk,
  drop constraint if exists organization_persons_contact_email_chk,
  drop constraint if exists organization_persons_address_chk,
  drop constraint if exists organization_persons_job_title_chk;

alter table public.organization_persons
  add constraint organization_persons_phone_chk
    check (
      phone is null
      or (
        phone = pg_catalog.btrim(phone)
        and pg_catalog.length(phone) between 8 and 32
        and phone ~ '^[0-9+() .-]+$'
        and phone !~ '[\x00-\x1F\x7F]'
      )
    ),
  add constraint organization_persons_contact_email_chk
    check (
      contact_email is null
      or (
        contact_email = pg_catalog.btrim(contact_email)
        and pg_catalog.length(contact_email) between 3 and 254
        and contact_email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
        and contact_email !~ '[\x00-\x1F\x7F]'
      )
    ),
  add constraint organization_persons_address_chk
    check (
      address is null
      or (
        address = pg_catalog.btrim(address)
        and pg_catalog.length(address) between 1 and 400
        and address !~ '[\x00-\x1F\x7F]'
      )
    ),
  add constraint organization_persons_job_title_chk
    check (
      job_title is null
      or (
        job_title = pg_catalog.btrim(job_title)
        and pg_catalog.length(job_title) between 1 and 120
        and job_title !~ '[\x00-\x1F\x7F]'
      )
    );

-- =============================================================================
-- SECTION 2: DB-Level Temporal Trigger Guard Against External Account Links
-- =============================================================================

create or replace function public.org_department__internal_guard_temporal_invariants()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_person_status text;
  v_dept_active boolean;
  v_has_member boolean := false;
  v_overlap boolean := false;
  v_new_range tstzrange := pg_catalog.tstzrange(new.started_at, coalesce(new.ended_at, 'infinity'::timestamptz), '[)');
begin
  if tg_table_name = 'organization_account_person_links' then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('org_department_person_v1'),
      pg_catalog.hashtext((pg_catalog.to_jsonb(new)->>'person_id'))
    );
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('org_department_app_user_v1'),
      pg_catalog.hashtext((pg_catalog.to_jsonb(new)->>'app_user_id'))
    );

    if new.ended_at is null
       and public.direct_entry_authz__internal_is_external_account((pg_catalog.to_jsonb(new)->>'app_user_id')::uuid) then
      raise exception 'EXTERNAL_ACCOUNT_FORBIDDEN'
        using errcode = 'PT409';
    end if;

    select exists (
      select 1
        from public.organization_account_person_links l
       where l.link_id <> (pg_catalog.to_jsonb(new)->>'link_id')::uuid
         and (
           l.app_user_id = (pg_catalog.to_jsonb(new)->>'app_user_id')::uuid
           or l.person_id = (pg_catalog.to_jsonb(new)->>'person_id')::uuid
         )
         and (l.ended_at is null or l.ended_at > l.started_at)
         and not pg_catalog.isempty(v_new_range)
         and pg_catalog.tstzrange(l.started_at, coalesce(l.ended_at, 'infinity'::timestamptz), '[)') && v_new_range
    ) into v_overlap;

    if v_overlap then
      raise exception 'ACCOUNT_PERSON_LINK_INTERVAL_OVERLAP'
        using errcode = '23P01';
    end if;
  elsif tg_table_name = 'organization_person_department_memberships' then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('org_department_person_v1'),
      pg_catalog.hashtext((pg_catalog.to_jsonb(new)->>'person_id'))
    );
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('org_department_dept_v1'),
      pg_catalog.hashtext((pg_catalog.to_jsonb(new)->>'department_id'))
    );

    if new.ended_at is null then
      select p.status into v_person_status
        from public.organization_persons p
       where p.person_id = (pg_catalog.to_jsonb(new)->>'person_id')::uuid;
      if v_person_status is distinct from 'ACTIVE' then
        raise exception 'PERSON_NOT_ACTIVE'
          using errcode = '23514';
      end if;

      select d.is_active into v_dept_active
        from public.organization_departments d
       where d.department_id = (pg_catalog.to_jsonb(new)->>'department_id')::uuid;
      if v_dept_active is distinct from true then
        raise exception 'DEPARTMENT_NOT_ACTIVE'
          using errcode = '23514';
      end if;
    end if;

    select exists (
      select 1
        from public.organization_person_department_memberships m
       where m.membership_id <> (pg_catalog.to_jsonb(new)->>'membership_id')::uuid
         and m.person_id = (pg_catalog.to_jsonb(new)->>'person_id')::uuid
         and (m.ended_at is null or m.ended_at > m.started_at)
         and not pg_catalog.isempty(v_new_range)
         and pg_catalog.tstzrange(m.started_at, coalesce(m.ended_at, 'infinity'::timestamptz), '[)') && v_new_range
    ) into v_overlap;

    if v_overlap then
      raise exception 'PERSON_DEPARTMENT_MEMBERSHIP_INTERVAL_OVERLAP'
        using errcode = '23P01';
    end if;
  elsif tg_table_name = 'organization_department_heads' then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('org_department_person_v1'),
      pg_catalog.hashtext((pg_catalog.to_jsonb(new)->>'person_id'))
    );
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('org_department_dept_v1'),
      pg_catalog.hashtext((pg_catalog.to_jsonb(new)->>'department_id'))
    );

    if new.ended_at is null then
      select d.is_active into v_dept_active
        from public.organization_departments d
       where d.department_id = (pg_catalog.to_jsonb(new)->>'department_id')::uuid;
      if v_dept_active is distinct from true then
        raise exception 'DEPARTMENT_NOT_ACTIVE'
          using errcode = '23514';
      end if;

      select p.status into v_person_status
        from public.organization_persons p
       where p.person_id = (pg_catalog.to_jsonb(new)->>'person_id')::uuid;
      if v_person_status is distinct from 'ACTIVE' then
        raise exception 'PERSON_NOT_ACTIVE'
          using errcode = '23514';
      end if;

      select exists (
        select 1
          from public.organization_person_department_memberships m
         where m.person_id = (pg_catalog.to_jsonb(new)->>'person_id')::uuid
           and m.department_id = (pg_catalog.to_jsonb(new)->>'department_id')::uuid
           and m.ended_at is null
      ) into v_has_member;
      if not coalesce(v_has_member, false) then
        raise exception 'PERSON_NOT_ACTIVE_MEMBER_OF_DEPARTMENT'
          using errcode = '23514';
      end if;
    end if;

    select exists (
      select 1
        from public.organization_department_heads h
       where h.head_assignment_id <> (pg_catalog.to_jsonb(new)->>'head_assignment_id')::uuid
         and h.department_id = (pg_catalog.to_jsonb(new)->>'department_id')::uuid
         and (h.ended_at is null or h.ended_at > h.started_at)
         and not pg_catalog.isempty(v_new_range)
         and pg_catalog.tstzrange(h.started_at, coalesce(h.ended_at, 'infinity'::timestamptz), '[)') && v_new_range
    ) into v_overlap;

    if v_overlap then
      raise exception 'DEPARTMENT_HEAD_INTERVAL_OVERLAP'
        using errcode = '23P01';
    end if;
  end if;

  return new;
end;
$function$;

revoke all on function public.org_department__internal_guard_temporal_invariants()
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 3: External Account Isolation in Read RPCs
-- =============================================================================

-- (1) direct_entry_list_app_users_admin
create or replace function public.direct_entry_list_app_users_admin(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_search text default null::text,
  p_enabled text default 'all'::text,
  p_page integer default 1,
  p_page_size integer default 25
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_search text;
  v_total integer;
  v_accounts jsonb;
  v_offset integer;
begin
  perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);

  if (p_search is not null and (btrim(p_search) = '' or length(p_search) > 256))
     or p_enabled is null or p_enabled not in ('all', 'true', 'false')
     or p_page is null or p_page < 1 or p_page > 1000
     or p_page_size is null or p_page_size < 1 or p_page_size > 100 then
    raise exception 'account list query is invalid' using errcode = '22023';
  end if;

  v_search := nullif(btrim(p_search), '');
  v_offset := (p_page - 1) * p_page_size;

  select count(*)::integer
    into v_total
    from public.direct_entry_app_users u
    join auth.users au on au.id = u.auth_subject
    left join lateral (
      select op.full_name
        from public.organization_account_person_links pl
        join public.organization_persons op on op.person_id = pl.person_id
       where pl.app_user_id = u.app_user_id
         and pl.ended_at is null
       order by pl.started_at desc, pl.link_id desc
       limit 1
    ) active_person on true
    left join lateral (
      select r.display_name
        from public.direct_entry_app_user_recruiter_links l
        join public.recruiters r on r.recruiter_id = l.recruiter_id
       where l.app_user_id = u.app_user_id
         and l.verified
         and l.is_current
       order by l.valid_from desc, l.link_id desc
       limit 1
    ) linked on true
   where not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
     and (v_search is null
       or coalesce(active_person.full_name, linked.display_name, u.display_name) ilike '%' || v_search || '%'
       or pg_catalog.split_part(coalesce(pg_catalog.to_jsonb(au)->>'email', ''), pg_catalog.chr(64), 1) ilike '%' || v_search || '%')
     and (p_enabled = 'all'
       or (p_enabled = 'true' and u.enabled)
       or (p_enabled = 'false' and not u.enabled));

  select coalesce(
           jsonb_agg(
             public.direct_entry_app_user_projection(account_row.app_user)
             order by account_row.resolved_name, account_row.resolved_login, account_row.app_user_id
           ),
           '[]'::jsonb
         )
    into v_accounts
    from (
      select u as app_user,
             u.app_user_id,
             coalesce(active_person.full_name, linked.display_name, u.display_name) as resolved_name,
             pg_catalog.split_part(coalesce(pg_catalog.to_jsonb(au)->>'email', ''), pg_catalog.chr(64), 1) as resolved_login
        from public.direct_entry_app_users u
        join auth.users au on au.id = u.auth_subject
        left join lateral (
          select op.full_name
            from public.organization_account_person_links pl
            join public.organization_persons op on op.person_id = pl.person_id
           where pl.app_user_id = u.app_user_id
             and pl.ended_at is null
           order by pl.started_at desc, pl.link_id desc
           limit 1
        ) active_person on true
        left join lateral (
          select r.display_name
            from public.direct_entry_app_user_recruiter_links l
            join public.recruiters r on r.recruiter_id = l.recruiter_id
           where l.app_user_id = u.app_user_id
             and l.verified
             and l.is_current
           order by l.valid_from desc, l.link_id desc
           limit 1
        ) linked on true
       where not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
         and (v_search is null
           or coalesce(active_person.full_name, linked.display_name, u.display_name) ilike '%' || v_search || '%'
           or pg_catalog.split_part(coalesce(pg_catalog.to_jsonb(au)->>'email', ''), pg_catalog.chr(64), 1) ilike '%' || v_search || '%')
         and (p_enabled = 'all'
           or (p_enabled = 'true' and u.enabled)
           or (p_enabled = 'false' and not u.enabled))
       order by coalesce(active_person.full_name, linked.display_name, u.display_name),
                pg_catalog.split_part(coalesce(pg_catalog.to_jsonb(au)->>'email', ''), pg_catalog.chr(64), 1),
                u.app_user_id
       limit p_page_size offset v_offset
    ) account_row;

  return jsonb_build_object(
    'search', v_search,
    'enabled', p_enabled,
    'page', p_page,
    'page_size', p_page_size,
    'total', v_total,
    'accounts', v_accounts
  );
end;
$function$;

revoke all on function public.direct_entry_list_app_users_admin(uuid, uuid, text, text, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_list_app_users_admin(uuid, uuid, text, text, integer, integer)
  to service_role;

-- (2) org_department_list_user_directory_admin
create or replace function public.org_department_list_user_directory_admin(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_search text default null,
  p_record_kind text default 'all',
  p_person_status text default 'all',
  p_login_state text default 'all',
  p_department_id uuid default null,
  p_as_of timestamp with time zone default null,
  p_page integer default 1,
  p_page_size integer default 25
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_as_of timestamptz := coalesce(p_as_of, pg_catalog.clock_timestamp());
  v_auth_date date := (v_as_of at time zone 'Asia/Ho_Chi_Minh')::date;
  v_search text := null;
  v_search_pattern text := null;
  v_offset integer;
  v_total integer := 0;
  v_summary jsonb;
  v_entries jsonb;
begin
  perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);

  if p_record_kind is null or p_record_kind not in ('all', 'person', 'unlinked_account', 'conflict')
     or p_person_status is null or p_person_status not in ('all', 'active', 'inactive', 'none')
     or p_login_state is null or p_login_state not in ('all', 'enabled', 'disabled', 'no_account')
     or p_page is null or p_page < 1 or p_page > 1000
     or p_page_size is null or p_page_size < 1 or p_page_size > 100 then
    raise exception 'ORG_VALIDATION_ERROR' using errcode = '22023';
  end if;

  if p_search is not null then
    v_search := pg_catalog.btrim(p_search);
    if v_search = '' or pg_catalog.length(v_search) > 100 or v_search ~ '[\x00-\x1F\x7F]' then
      raise exception 'ORG_VALIDATION_ERROR' using errcode = '22023';
    end if;
    v_search_pattern :=
      '%' ||
      pg_catalog.replace(
        pg_catalog.replace(
          pg_catalog.replace(v_search, '\', '\\'),
          '%',
          '\%'
        ),
        '_',
        '\_'
      ) ||
      '%';
  end if;

  v_offset := (p_page - 1) * p_page_size;

  with effective_links as (
    select l.link_id,
           l.app_user_id,
           l.person_id,
           l.started_at,
           l.source_kind,
           l.evidence_date,
           l.version
      from public.organization_account_person_links l
     where l.started_at <= v_as_of
       and (l.ended_at is null or v_as_of < l.ended_at)
       and (l.ended_at is null or l.ended_at > l.started_at)
  ),
  effective_recruiter_links as (
    select rl.app_user_id,
           rl.recruiter_id
      from public.direct_entry_app_user_recruiter_links rl
     where rl.verified = true
       and (
         (p_as_of is null and (rl.is_current = true or rl.suspended_by_account_disable = true))
         or (
           p_as_of is not null
           and rl.valid_from <= v_auth_date
           and (
             (rl.valid_to is not null and rl.valid_to > rl.valid_from and v_auth_date < rl.valid_to)
             or (rl.valid_to is null and (rl.is_current = true or rl.suspended_by_account_disable = true))
           )
         )
       )
  ),
  person_link_stats as (
    select el.person_id,
           count(*)::integer as link_count
      from effective_links el
     group by el.person_id
  ),
  account_link_stats as (
    select el.app_user_id,
           count(*)::integer as link_count
      from effective_links el
     group by el.app_user_id
  ),
  evaluated_links as (
    select el.link_id,
           el.app_user_id,
           el.person_id,
           el.started_at,
           el.source_kind,
           el.evidence_date,
           el.version,
           pls.link_count as person_link_count,
           als.link_count as account_link_count,
           (
             exists (
               select 1
                 from public.organization_persons p_r
                 join effective_recruiter_links rl
                   on rl.app_user_id = el.app_user_id
                where p_r.person_id = el.person_id
                  and p_r.recruiter_id is not null
                  and rl.recruiter_id <> p_r.recruiter_id
             )
             or exists (
               select 1
                 from effective_recruiter_links rl
                 join public.organization_persons p_other
                   on p_other.recruiter_id = rl.recruiter_id
                  and p_other.person_id <> el.person_id
                where rl.app_user_id = el.app_user_id
             )
             or exists (
               select 1
                 from public.organization_persons p_r
                 join effective_recruiter_links rl_other
                   on rl_other.recruiter_id = p_r.recruiter_id
                  and rl_other.app_user_id <> el.app_user_id
                where p_r.person_id = el.person_id
                  and p_r.recruiter_id is not null
             )
             or (
               select count(distinct rl_cnt.recruiter_id)
                 from effective_recruiter_links rl_cnt
                where rl_cnt.app_user_id = el.app_user_id
             ) > 1
           ) as has_recruiter_conflict
      from effective_links el
      join person_link_stats pls on pls.person_id = el.person_id
      join account_link_stats als on als.app_user_id = el.app_user_id
  ),
  classified_links as (
    select ev.*,
           (
             ev.person_link_count = 1
             and ev.account_link_count = 1
             and not ev.has_recruiter_conflict
             and exists (
               select 1
                 from public.organization_persons p_chk
                where p_chk.person_id = ev.person_id
             )
             and exists (
               select 1
                 from public.direct_entry_app_users u_chk
                where u_chk.app_user_id = ev.app_user_id
                  and not public.direct_entry_authz__internal_is_external_account(u_chk.app_user_id)
             )
           ) as is_clean_unique
      from evaluated_links ev
  ),
  clean_links as (
    select *
      from classified_links
     where is_clean_unique
  ),
  conflict_links as (
    select *
      from classified_links
     where not is_clean_unique
  ),
  person_conflicts as (
    select cl.person_id,
           count(*)::integer as conflict_link_count,
           max(cl.person_link_count)::integer as person_link_count,
           bool_or(cl.has_recruiter_conflict) as has_recruiter_conflict,
           pg_catalog.jsonb_agg(cl.link_id order by cl.link_id asc) as link_ids,
           (
             select pg_catalog.jsonb_agg(distinct_pid order by distinct_pid asc)
               from (
                 select distinct cl2.person_id as distinct_pid
                   from conflict_links cl2
                  where cl2.person_id = cl.person_id
               ) pid_rows
           ) as related_person_ids,
           (
             select pg_catalog.jsonb_agg(distinct_uid order by distinct_uid asc)
               from (
                 select distinct cl2.app_user_id as distinct_uid
                   from conflict_links cl2
                  where cl2.person_id = cl.person_id
               ) uid_rows
           ) as related_account_refs
      from conflict_links cl
     group by cl.person_id
  ),
  account_conflicts as (
    select cl.app_user_id,
           count(*)::integer as conflict_link_count,
           max(cl.account_link_count)::integer as account_link_count,
           bool_or(cl.has_recruiter_conflict) as has_recruiter_conflict,
           pg_catalog.jsonb_agg(cl.link_id order by cl.link_id asc) as link_ids,
           (
             select pg_catalog.jsonb_agg(distinct_pid order by distinct_pid asc)
               from (
                 select distinct cl2.person_id as distinct_pid
                   from conflict_links cl2
                  where cl2.app_user_id = cl.app_user_id
               ) pid_rows
           ) as related_person_ids,
           (
             select pg_catalog.jsonb_agg(distinct_uid order by distinct_uid asc)
               from (
                 select distinct cl2.app_user_id as distinct_uid
                   from conflict_links cl2
                  where cl2.app_user_id = cl.app_user_id
               ) uid_rows
           ) as related_account_refs
      from conflict_links cl
     group by cl.app_user_id
  ),
  person_branch as (
    select 'person:' || p.person_id::text as directory_entry_key,
           case
             when pc.conflict_link_count is not null then 'PERSON_LINK_CONFLICT'
             when cl.link_id is not null then 'LINKED_PERSON_ACCOUNT'
             else 'PERSON_ONLY'
           end as record_kind,
           p.full_name as display_name,
           case
             when u.app_user_id is null then 'NO_ACCOUNT'
             when u.enabled then 'ENABLED'
             else 'DISABLED'
           end as login_state,
           p.person_id as person_id,
           u.app_user_id as account_ref,
           cl.link_id as active_link_id,
           (pc.conflict_link_count is not null) as link_conflict,
           (pc.conflict_link_count is not null) as identity_mutation_blocked,
           p.status as person_status,
           dept.department_id as active_department_id,
           p.full_name as sort_name,
           p.employee_code as sort_secondary,
           p.full_name as search_person_name,
           p.employee_code as search_employee_code,
           u.display_name as search_account_name,
           pg_catalog.lower(
             nullif(
               pg_catalog.btrim(
                 pg_catalog.split_part(
                   coalesce(pg_catalog.to_jsonb(au)->>'email', ''),
                   pg_catalog.chr(64),
                   1
                 )
               ),
               ''
             )
           ) as search_login_id,
           pg_catalog.jsonb_build_object(
             'directory_entry_key', 'person:' || p.person_id::text,
             'record_kind',
               case
                 when pc.conflict_link_count is not null then 'PERSON_LINK_CONFLICT'
                 when cl.link_id is not null then 'LINKED_PERSON_ACCOUNT'
                 else 'PERSON_ONLY'
               end,
             'display_name', p.full_name,
             'login_state',
               case
                 when u.app_user_id is null then 'NO_ACCOUNT'
                 when u.enabled then 'ENABLED'
                 else 'DISABLED'
               end,
             'person_id', p.person_id,
             'account_ref', u.app_user_id,
             'active_link_id', cl.link_id,
             'link_conflict', (pc.conflict_link_count is not null),
             'identity_mutation_blocked', (pc.conflict_link_count is not null),
             'conflict_details',
               case
                 when pc.conflict_link_count is null then null
                 else pg_catalog.jsonb_build_object(
                   'reason',
                     case
                       when pc.person_link_count > 1 then 'MULTIPLE_ACTIVE_LINKS_FOR_PERSON'
                       when pc.has_recruiter_conflict then 'RECRUITER_IDENTITY_CONFLICT'
                       else 'ENDPOINT_LINK_CONFLICT'
                     end,
                   'link_ids', pc.link_ids,
                   'related_person_ids', pc.related_person_ids,
                   'related_account_refs', pc.related_account_refs
                 )
               end,
             'person', pg_catalog.jsonb_build_object(
               'person_id', p.person_id,
               'employee_code', p.employee_code,
               'full_name', p.full_name,
               'status', p.status,
               'joined_on', case when p.joined_on is null then null else p.joined_on::text end,
               'recruiter_id', p.recruiter_id,
               'version', p.version,
               'active_department', dept.department_json
             ),
             'account',
               case
                 when u.app_user_id is null then null
                 else pg_catalog.jsonb_build_object(
                   'account_ref', u.app_user_id,
                   'login_id', pg_catalog.lower(
                     nullif(
                       pg_catalog.btrim(
                         pg_catalog.split_part(
                           coalesce(pg_catalog.to_jsonb(au)->>'email', ''),
                           pg_catalog.chr(64),
                           1
                         )
                       ),
                       ''
                     )
                   ),
                   'display_name', u.display_name,
                   'enabled', u.enabled,
                   'version', u.version,
                   'auth_user_present', (au.id is not null)
                 )
               end,
             'active_link',
               case
                 when cl.link_id is null then null
                 else pg_catalog.jsonb_build_object(
                   'link_id', cl.link_id,
                   'started_at', public.org_department__internal_iso_utc(cl.started_at),
                   'source_kind', cl.source_kind,
                   'evidence_date', case when cl.evidence_date is null then null else cl.evidence_date::text end,
                   'version', cl.version
                 )
               end
           ) as entry_json
      from public.organization_persons p
      left join clean_links cl on cl.person_id = p.person_id
      left join public.direct_entry_app_users u on u.app_user_id = cl.app_user_id
      left join auth.users au on au.id = u.auth_subject
      left join person_conflicts pc on pc.person_id = p.person_id
      left join lateral (
        select d.department_id,
               pg_catalog.jsonb_build_object(
                 'membership_id', m.membership_id,
                 'department_id', d.department_id,
                 'system_key', d.system_key,
                 'code', d.code,
                 'name', d.name,
                 'started_at', public.org_department__internal_iso_utc(m.started_at),
                 'source_kind', m.source_kind,
                 'evidence_date', case when m.evidence_date is null then null else m.evidence_date::text end,
                 'version', m.version
               ) as department_json
          from public.organization_person_department_memberships m
          join public.organization_departments d on d.department_id = m.department_id
         where m.person_id = p.person_id
           and m.started_at <= v_as_of
           and (m.ended_at is null or v_as_of < m.ended_at)
           and (m.ended_at is null or m.ended_at > m.started_at)
         order by m.started_at desc, m.membership_id desc
         limit 1
      ) dept on true
  ),
  account_branch as (
    select 'account:' || u.app_user_id::text as directory_entry_key,
           case
             when ac.conflict_link_count is not null then 'ACCOUNT_LINK_CONFLICT'
             else 'UNLINKED_ACCOUNT'
           end as record_kind,
           coalesce(
             nullif(pg_catalog.btrim(coalesce(u.display_name, '')), ''),
             pg_catalog.lower(
               nullif(
                 pg_catalog.btrim(
                   pg_catalog.split_part(
                     coalesce(pg_catalog.to_jsonb(au)->>'email', ''),
                     pg_catalog.chr(64),
                     1
                   )
                 ),
                 ''
               )
             ),
             u.app_user_id::text
           ) as display_name,
           case
             when u.enabled then 'ENABLED'
             else 'DISABLED'
           end as login_state,
           null::uuid as person_id,
           u.app_user_id as account_ref,
           null::uuid as active_link_id,
           (ac.conflict_link_count is not null) as link_conflict,
           (ac.conflict_link_count is not null) as identity_mutation_blocked,
           null::text as person_status,
           null::uuid as active_department_id,
           coalesce(
             nullif(pg_catalog.btrim(coalesce(u.display_name, '')), ''),
             pg_catalog.lower(
               nullif(
                 pg_catalog.btrim(
                   pg_catalog.split_part(
                     coalesce(pg_catalog.to_jsonb(au)->>'email', ''),
                     pg_catalog.chr(64),
                     1
                   )
                 ),
                 ''
               )
             ),
             u.app_user_id::text
           ) as sort_name,
           coalesce(
             pg_catalog.lower(
               nullif(
                 pg_catalog.btrim(
                   pg_catalog.split_part(
                     coalesce(pg_catalog.to_jsonb(au)->>'email', ''),
                     pg_catalog.chr(64),
                     1
                   )
                 ),
                 ''
               )
             ),
             ''
           ) as sort_secondary,
           null::text as search_person_name,
           null::text as search_employee_code,
           u.display_name as search_account_name,
           pg_catalog.lower(
             nullif(
               pg_catalog.btrim(
                 pg_catalog.split_part(
                   coalesce(pg_catalog.to_jsonb(au)->>'email', ''),
                   pg_catalog.chr(64),
                   1
                 )
               ),
               ''
             )
           ) as search_login_id,
           pg_catalog.jsonb_build_object(
             'directory_entry_key', 'account:' || u.app_user_id::text,
             'record_kind',
               case
                 when ac.conflict_link_count is not null then 'ACCOUNT_LINK_CONFLICT'
                 else 'UNLINKED_ACCOUNT'
               end,
             'display_name',
               coalesce(
                 nullif(pg_catalog.btrim(coalesce(u.display_name, '')), ''),
                 pg_catalog.lower(
                   nullif(
                     pg_catalog.btrim(
                       pg_catalog.split_part(
                         coalesce(pg_catalog.to_jsonb(au)->>'email', ''),
                         pg_catalog.chr(64),
                         1
                       )
                     ),
                     ''
                   )
                 ),
                 u.app_user_id::text
               ),
             'login_state',
               case
                 when u.enabled then 'ENABLED'
                 else 'DISABLED'
               end,
             'person_id', null,
             'account_ref', u.app_user_id,
             'active_link_id', null,
             'link_conflict', (ac.conflict_link_count is not null),
             'identity_mutation_blocked', (ac.conflict_link_count is not null),
             'conflict_details',
               case
                 when ac.conflict_link_count is null then null
                 else pg_catalog.jsonb_build_object(
                   'reason',
                     case
                       when ac.account_link_count > 1 then 'MULTIPLE_ACTIVE_LINKS_FOR_ACCOUNT'
                       when ac.has_recruiter_conflict then 'RECRUITER_IDENTITY_CONFLICT'
                       else 'ENDPOINT_LINK_CONFLICT'
                     end,
                   'link_ids', ac.link_ids,
                   'related_person_ids', ac.related_person_ids,
                   'related_account_refs', ac.related_account_refs
                 )
               end,
             'person', null,
             'account', pg_catalog.jsonb_build_object(
               'account_ref', u.app_user_id,
               'login_id', pg_catalog.lower(
                 nullif(
                   pg_catalog.btrim(
                     pg_catalog.split_part(
                       coalesce(pg_catalog.to_jsonb(au)->>'email', ''),
                       pg_catalog.chr(64),
                       1
                     )
                   ),
                   ''
                 )
               ),
               'display_name', u.display_name,
               'enabled', u.enabled,
               'version', u.version,
               'auth_user_present', (au.id is not null)
             ),
             'active_link', null
           ) as entry_json
      from public.direct_entry_app_users u
      left join auth.users au on au.id = u.auth_subject
      left join account_conflicts ac on ac.app_user_id = u.app_user_id
     where not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
       and not exists (
         select 1
           from clean_links cl
          where cl.app_user_id = u.app_user_id
       )
  ),
  unified as (
    select * from person_branch
    union all
    select * from account_branch
  ),
  filtered as (
    select *
      from unified r
     where (
         p_record_kind = 'all'
         or (p_record_kind = 'person' and r.record_kind in ('LINKED_PERSON_ACCOUNT', 'PERSON_ONLY'))
         or (p_record_kind = 'unlinked_account' and r.record_kind = 'UNLINKED_ACCOUNT')
         or (p_record_kind = 'conflict' and r.link_conflict)
       )
       and (
         p_person_status = 'all'
         or (p_person_status = 'active' and r.person_status = 'ACTIVE')
         or (p_person_status = 'inactive' and r.person_status = 'INACTIVE')
         or (p_person_status = 'none' and r.person_status is null)
       )
       and (
         p_login_state = 'all'
         or (p_login_state = 'enabled' and r.login_state = 'ENABLED')
         or (p_login_state = 'disabled' and r.login_state = 'DISABLED')
         or (p_login_state = 'no_account' and r.login_state = 'NO_ACCOUNT')
       )
       and (p_department_id is null or r.active_department_id = p_department_id)
       and (
         v_search_pattern is null
         or coalesce(r.search_person_name, '') ilike v_search_pattern escape '\'
         or coalesce(r.search_employee_code, '') ilike v_search_pattern escape '\'
         or coalesce(r.search_account_name, '') ilike v_search_pattern escape '\'
         or coalesce(r.search_login_id, '') ilike v_search_pattern escape '\'
       )
  )
  select (select count(*)::integer from filtered),
         (
           select pg_catalog.jsonb_build_object(
             'total_all', count(*)::integer,
             'linked_count', count(*) filter (where u0.record_kind = 'LINKED_PERSON_ACCOUNT')::integer,
             'person_only_count', count(*) filter (where u0.record_kind = 'PERSON_ONLY')::integer,
             'unlinked_account_count', count(*) filter (where u0.record_kind = 'UNLINKED_ACCOUNT')::integer,
             'conflict_count', count(*) filter (where u0.link_conflict)::integer
           )
             from unified u0
         ),
         coalesce(
           (
             select pg_catalog.jsonb_agg(
                      paged.entry_json
                      order by pg_catalog.lower(paged.sort_name) asc,
                               pg_catalog.lower(coalesce(paged.sort_secondary, '')) asc,
                               paged.directory_entry_key asc
                    )
               from (
                 select f.entry_json,
                        f.sort_name,
                        f.sort_secondary,
                        f.directory_entry_key
                   from filtered f
                  order by pg_catalog.lower(f.sort_name) asc,
                           pg_catalog.lower(coalesce(f.sort_secondary, '')) asc,
                           f.directory_entry_key asc
                  limit p_page_size offset v_offset
               ) paged
           ),
           '[]'::jsonb
         )
    into v_total, v_summary, v_entries;

  return pg_catalog.jsonb_build_object(
    'authorization_date', v_auth_date::text,
    'as_of', public.org_department__internal_iso_utc(v_as_of),
    'search', v_search,
    'record_kind', p_record_kind,
    'person_status', p_person_status,
    'login_state', p_login_state,
    'department_id', p_department_id,
    'page', p_page,
    'page_size', p_page_size,
    'total', coalesce(v_total, 0),
    'has_more', (v_offset + p_page_size) < coalesce(v_total, 0),
    'summary', coalesce(
      v_summary,
      pg_catalog.jsonb_build_object(
        'total_all', 0,
        'linked_count', 0,
        'person_only_count', 0,
        'unlinked_account_count', 0,
        'conflict_count', 0
      )
    ),
    'entries', coalesce(v_entries, '[]'::jsonb)
  );
end;
$function$;

revoke all on function public.org_department_list_user_directory_admin(uuid, uuid, text, text, text, text, uuid, timestamp with time zone, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.org_department_list_user_directory_admin(uuid, uuid, text, text, text, text, uuid, timestamp with time zone, integer, integer)
  to service_role;

-- (3) org_department_get_user_directory_entry_admin
create or replace function public.org_department_get_user_directory_entry_admin(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_person_id uuid default null,
  p_account_ref uuid default null,
  p_as_of timestamp with time zone default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_as_of timestamptz := coalesce(p_as_of, pg_catalog.clock_timestamp());
  v_auth_date date := (v_as_of at time zone 'Asia/Ho_Chi_Minh')::date;
  v_resolved_person_id uuid := null;
  v_resolved_account_ref uuid := null;
  v_entry jsonb := null;
  v_dept_history jsonb := '[]'::jsonb;
  v_head_history jsonb := '[]'::jsonb;
  v_link_history jsonb := '[]'::jsonb;
begin
  perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);

  if (p_person_id is null and p_account_ref is null)
     or (p_person_id is not null and p_account_ref is not null) then
    raise exception 'ORG_VALIDATION_ERROR' using errcode = '22023';
  end if;

  if p_person_id is not null then
    if not exists (
      select 1
        from public.organization_persons p
       where p.person_id = p_person_id
    ) then
      raise exception 'USER_DIRECTORY_ENTRY_NOT_FOUND' using errcode = 'P0002';
    end if;
  else
    if not exists (
      select 1
        from public.direct_entry_app_users u
       where u.app_user_id = p_account_ref
    ) then
      raise exception 'USER_DIRECTORY_ENTRY_NOT_FOUND' using errcode = 'P0002';
    end if;

    -- External partner/worker accounts are excluded from the internal HRP directory.
    if public.direct_entry_authz__internal_is_external_account(p_account_ref) then
      raise exception 'TARGET_ACCOUNT_NOT_FOUND' using errcode = 'P0002';
    end if;
  end if;

  with effective_links as (
    select l.link_id,
           l.app_user_id,
           l.person_id,
           l.started_at,
           l.source_kind,
           l.evidence_date,
           l.version
      from public.organization_account_person_links l
     where l.started_at <= v_as_of
       and (l.ended_at is null or v_as_of < l.ended_at)
       and (l.ended_at is null or l.ended_at > l.started_at)
  ),
  effective_recruiter_links as (
    select rl.app_user_id,
           rl.recruiter_id
      from public.direct_entry_app_user_recruiter_links rl
     where rl.verified = true
       and (
         (p_as_of is null and (rl.is_current = true or rl.suspended_by_account_disable = true))
         or (
           p_as_of is not null
           and rl.valid_from <= v_auth_date
           and (
             (rl.valid_to is not null and rl.valid_to > rl.valid_from and v_auth_date < rl.valid_to)
             or (rl.valid_to is null and (rl.is_current = true or rl.suspended_by_account_disable = true))
           )
         )
       )
  ),
  person_link_stats as (
    select el.person_id,
           count(*)::integer as link_count
      from effective_links el
     group by el.person_id
  ),
  account_link_stats as (
    select el.app_user_id,
           count(*)::integer as link_count
      from effective_links el
     group by el.app_user_id
  ),
  evaluated_links as (
    select el.link_id,
           el.app_user_id,
           el.person_id,
           el.started_at,
           el.source_kind,
           el.evidence_date,
           el.version,
           pls.link_count as person_link_count,
           als.link_count as account_link_count,
           (
             exists (
               select 1
                 from public.organization_persons p_r
                 join effective_recruiter_links rl
                   on rl.app_user_id = el.app_user_id
                where p_r.person_id = el.person_id
                  and p_r.recruiter_id is not null
                  and rl.recruiter_id <> p_r.recruiter_id
             )
             or exists (
               select 1
                 from effective_recruiter_links rl
                 join public.organization_persons p_other
                   on p_other.recruiter_id = rl.recruiter_id
                  and p_other.person_id <> el.person_id
                where rl.app_user_id = el.app_user_id
             )
             or exists (
               select 1
                 from public.organization_persons p_r
                 join effective_recruiter_links rl_other
                   on rl_other.recruiter_id = p_r.recruiter_id
                  and rl_other.app_user_id <> el.app_user_id
                where p_r.person_id = el.person_id
                  and p_r.recruiter_id is not null
             )
             or (
               select count(distinct rl_cnt.recruiter_id)
                 from effective_recruiter_links rl_cnt
                where rl_cnt.app_user_id = el.app_user_id
             ) > 1
           ) as has_recruiter_conflict
      from effective_links el
      join person_link_stats pls on pls.person_id = el.person_id
      join account_link_stats als on als.app_user_id = el.app_user_id
  ),
  classified_links as (
    select ev.*,
           (
             ev.person_link_count = 1
             and ev.account_link_count = 1
             and not ev.has_recruiter_conflict
             and exists (
               select 1
                 from public.organization_persons p_chk
                where p_chk.person_id = ev.person_id
             )
             and exists (
               select 1
                 from public.direct_entry_app_users u_chk
                where u_chk.app_user_id = ev.app_user_id
                  and not public.direct_entry_authz__internal_is_external_account(u_chk.app_user_id)
             )
           ) as is_clean_unique
      from evaluated_links ev
  ),
  clean_links as (
    select * from classified_links where is_clean_unique
  ),
  conflict_links as (
    select * from classified_links where not is_clean_unique
  ),
  person_conflicts as (
    select cl.person_id,
           count(*)::integer as conflict_link_count,
           max(cl.person_link_count)::integer as person_link_count,
           bool_or(cl.has_recruiter_conflict) as has_recruiter_conflict,
           pg_catalog.jsonb_agg(cl.link_id order by cl.link_id asc) as link_ids,
           (
             select pg_catalog.jsonb_agg(distinct_pid order by distinct_pid asc)
               from (
                 select distinct cl2.person_id as distinct_pid
                   from conflict_links cl2
                  where cl2.person_id = cl.person_id
               ) pid_rows
           ) as related_person_ids,
           (
             select pg_catalog.jsonb_agg(distinct_uid order by distinct_uid asc)
               from (
                 select distinct cl2.app_user_id as distinct_uid
                   from conflict_links cl2
                  where cl2.person_id = cl.person_id
               ) uid_rows
           ) as related_account_refs
      from conflict_links cl
     group by cl.person_id
  ),
  account_conflicts as (
    select cl.app_user_id,
           count(*)::integer as conflict_link_count,
           max(cl.account_link_count)::integer as account_link_count,
           bool_or(cl.has_recruiter_conflict) as has_recruiter_conflict,
           pg_catalog.jsonb_agg(cl.link_id order by cl.link_id asc) as link_ids,
           (
             select pg_catalog.jsonb_agg(distinct_pid order by distinct_pid asc)
               from (
                 select distinct cl2.person_id as distinct_pid
                   from conflict_links cl2
                  where cl2.app_user_id = cl.app_user_id
               ) pid_rows
           ) as related_person_ids,
           (
             select pg_catalog.jsonb_agg(distinct_uid order by distinct_uid asc)
               from (
                 select distinct cl2.app_user_id as distinct_uid
                   from conflict_links cl2
                  where cl2.app_user_id = cl.app_user_id
               ) uid_rows
           ) as related_account_refs
      from conflict_links cl
     group by cl.app_user_id
  ),
  target_person as (
    select coalesce(
             p_person_id,
             (select cl.person_id from clean_links cl where cl.app_user_id = p_account_ref)
           ) as person_id
  ),
  resolved_row as (
    select p.person_id as resolved_person_id,
           u.app_user_id as resolved_account_ref,
           pg_catalog.jsonb_build_object(
             'directory_entry_key', 'person:' || p.person_id::text,
             'record_kind',
               case
                 when pc.conflict_link_count is not null then 'PERSON_LINK_CONFLICT'
                 when cl.link_id is not null then 'LINKED_PERSON_ACCOUNT'
                 else 'PERSON_ONLY'
               end,
             'display_name', p.full_name,
             'login_state',
               case
                 when u.app_user_id is null then 'NO_ACCOUNT'
                 when u.enabled then 'ENABLED'
                 else 'DISABLED'
               end,
             'person_id', p.person_id,
             'account_ref', u.app_user_id,
             'active_link_id', cl.link_id,
             'link_conflict', (pc.conflict_link_count is not null),
             'identity_mutation_blocked', (pc.conflict_link_count is not null),
             'conflict_details',
               case
                 when pc.conflict_link_count is null then null
                 else pg_catalog.jsonb_build_object(
                   'reason',
                     case
                       when pc.person_link_count > 1 then 'MULTIPLE_ACTIVE_LINKS_FOR_PERSON'
                       when pc.has_recruiter_conflict then 'RECRUITER_IDENTITY_CONFLICT'
                       else 'ENDPOINT_LINK_CONFLICT'
                     end,
                   'link_ids', pc.link_ids,
                   'related_person_ids', pc.related_person_ids,
                   'related_account_refs', pc.related_account_refs
                 )
               end,
             'person', pg_catalog.jsonb_build_object(
               'person_id', p.person_id,
               'employee_code', p.employee_code,
               'full_name', p.full_name,
               'status', p.status,
               'joined_on', case when p.joined_on is null then null else p.joined_on::text end,
               'recruiter_id', p.recruiter_id,
               'version', p.version,
               'active_department', dept.department_json
             ),
             'account',
               case
                 when u.app_user_id is null then null
                 else pg_catalog.jsonb_build_object(
                   'account_ref', u.app_user_id,
                   'login_id', pg_catalog.lower(
                     nullif(
                       pg_catalog.btrim(
                         pg_catalog.split_part(
                           coalesce(pg_catalog.to_jsonb(au)->>'email', ''),
                           pg_catalog.chr(64),
                           1
                         )
                       ),
                       ''
                     )
                   ),
                   'display_name', u.display_name,
                   'enabled', u.enabled,
                   'version', u.version,
                   'auth_user_present', (au.id is not null)
                 )
               end,
             'active_link',
               case
                 when cl.link_id is null then null
                 else pg_catalog.jsonb_build_object(
                   'link_id', cl.link_id,
                   'started_at', public.org_department__internal_iso_utc(cl.started_at),
                   'source_kind', cl.source_kind,
                   'evidence_date', case when cl.evidence_date is null then null else cl.evidence_date::text end,
                   'version', cl.version
                 )
               end
           ) as entry_json
      from target_person tp
      join public.organization_persons p on p.person_id = tp.person_id
      left join clean_links cl on cl.person_id = p.person_id
      left join public.direct_entry_app_users u on u.app_user_id = cl.app_user_id
      left join auth.users au on au.id = u.auth_subject
      left join person_conflicts pc on pc.person_id = p.person_id
      left join lateral (
        select pg_catalog.jsonb_build_object(
                 'membership_id', m.membership_id,
                 'department_id', d.department_id,
                 'system_key', d.system_key,
                 'code', d.code,
                 'name', d.name,
                 'started_at', public.org_department__internal_iso_utc(m.started_at),
                 'source_kind', m.source_kind,
                 'evidence_date', case when m.evidence_date is null then null else m.evidence_date::text end,
                 'version', m.version
               ) as department_json
          from public.organization_person_department_memberships m
          join public.organization_departments d on d.department_id = m.department_id
         where m.person_id = p.person_id
           and m.started_at <= v_as_of
           and (m.ended_at is null or v_as_of < m.ended_at)
           and (m.ended_at is null or m.ended_at > m.started_at)
         order by m.started_at desc, m.membership_id desc
         limit 1
      ) dept on true
    union all
    select null::uuid as resolved_person_id,
           u.app_user_id as resolved_account_ref,
           pg_catalog.jsonb_build_object(
             'directory_entry_key', 'account:' || u.app_user_id::text,
             'record_kind',
               case
                 when ac.conflict_link_count is not null then 'ACCOUNT_LINK_CONFLICT'
                 else 'UNLINKED_ACCOUNT'
               end,
             'display_name',
               coalesce(
                 nullif(pg_catalog.btrim(coalesce(u.display_name, '')), ''),
                 pg_catalog.lower(
                   nullif(
                     pg_catalog.btrim(
                       pg_catalog.split_part(
                         coalesce(pg_catalog.to_jsonb(au)->>'email', ''),
                         pg_catalog.chr(64),
                         1
                       )
                     ),
                     ''
                   )
                 ),
                 u.app_user_id::text
               ),
             'login_state',
               case
                 when u.enabled then 'ENABLED'
                 else 'DISABLED'
               end,
             'person_id', null,
             'account_ref', u.app_user_id,
             'active_link_id', null,
             'link_conflict', (ac.conflict_link_count is not null),
             'identity_mutation_blocked', (ac.conflict_link_count is not null),
             'conflict_details',
               case
                 when ac.conflict_link_count is null then null
                 else pg_catalog.jsonb_build_object(
                   'reason',
                     case
                       when ac.account_link_count > 1 then 'MULTIPLE_ACTIVE_LINKS_FOR_ACCOUNT'
                       when ac.has_recruiter_conflict then 'RECRUITER_IDENTITY_CONFLICT'
                       else 'ENDPOINT_LINK_CONFLICT'
                     end,
                   'link_ids', ac.link_ids,
                   'related_person_ids', ac.related_person_ids,
                   'related_account_refs', ac.related_account_refs
                 )
               end,
             'person', null,
             'account', pg_catalog.jsonb_build_object(
               'account_ref', u.app_user_id,
               'login_id', pg_catalog.lower(
                 nullif(
                   pg_catalog.btrim(
                     pg_catalog.split_part(
                       coalesce(pg_catalog.to_jsonb(au)->>'email', ''),
                       pg_catalog.chr(64),
                       1
                     )
                   ),
                   ''
                 )
               ),
               'display_name', u.display_name,
               'enabled', u.enabled,
               'version', u.version,
               'auth_user_present', (au.id is not null)
             ),
             'active_link', null
           ) as entry_json
      from target_person tp
      join public.direct_entry_app_users u
        on tp.person_id is null
       and u.app_user_id = p_account_ref
       and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
      left join auth.users au on au.id = u.auth_subject
      left join account_conflicts ac on ac.app_user_id = u.app_user_id
  )
  select rr.resolved_person_id,
         rr.resolved_account_ref,
         rr.entry_json
    into v_resolved_person_id, v_resolved_account_ref, v_entry
    from resolved_row rr;

  if v_entry is null then
    raise exception 'USER_DIRECTORY_ENTRY_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_resolved_person_id is not null then
    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'membership_id', m.membership_id,
                 'department_id', d.department_id,
                 'system_key', d.system_key,
                 'code', d.code,
                 'name', d.name,
                 'started_at', public.org_department__internal_iso_utc(m.started_at),
                 'ended_at', public.org_department__internal_iso_utc(m.ended_at),
                 'source_kind', m.source_kind,
                 'evidence_date', case when m.evidence_date is null then null else m.evidence_date::text end,
                 'version', m.version
               )
               order by m.started_at desc, m.membership_id desc
             ),
             '[]'::jsonb
           )
      into v_dept_history
      from public.organization_person_department_memberships m
      join public.organization_departments d on d.department_id = m.department_id
     where m.person_id = v_resolved_person_id;

    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'head_assignment_id', h.head_assignment_id,
                 'department_id', d.department_id,
                 'system_key', d.system_key,
                 'code', d.code,
                 'name', d.name,
                 'started_at', public.org_department__internal_iso_utc(h.started_at),
                 'ended_at', public.org_department__internal_iso_utc(h.ended_at),
                 'source_kind', h.source_kind,
                 'evidence_date', case when h.evidence_date is null then null else h.evidence_date::text end,
                 'version', h.version
               )
               order by h.started_at desc, h.head_assignment_id desc
             ),
             '[]'::jsonb
           )
      into v_head_history
      from public.organization_department_heads h
      join public.organization_departments d on d.department_id = h.department_id
     where h.person_id = v_resolved_person_id;
  end if;

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'link_id', l.link_id,
               'person_id', l.person_id,
               'account_ref', l.app_user_id,
               'started_at', public.org_department__internal_iso_utc(l.started_at),
               'ended_at', public.org_department__internal_iso_utc(l.ended_at),
               'source_kind', l.source_kind,
               'evidence_date', case when l.evidence_date is null then null else l.evidence_date::text end,
               'version', l.version
             )
             order by l.started_at desc, l.link_id desc
           ),
           '[]'::jsonb
         )
    into v_link_history
    from public.organization_account_person_links l
   where (v_resolved_person_id is not null and l.person_id = v_resolved_person_id)
      or (v_resolved_account_ref is not null and l.app_user_id = v_resolved_account_ref);

  return pg_catalog.jsonb_build_object(
    'authorization_date', v_auth_date::text,
    'as_of', public.org_department__internal_iso_utc(v_as_of),
    'entry', v_entry || pg_catalog.jsonb_build_object(
      'department_history', coalesce(v_dept_history, '[]'::jsonb),
      'head_assignments', coalesce(v_head_history, '[]'::jsonb),
      'link_history', coalesce(v_link_history, '[]'::jsonb)
    )
  );
end;
$function$;

revoke all on function public.org_department_get_user_directory_entry_admin(uuid, uuid, uuid, uuid, timestamp with time zone)
  from public, anon, authenticated, service_role;
grant execute on function public.org_department_get_user_directory_entry_admin(uuid, uuid, uuid, uuid, timestamp with time zone)
  to service_role;

-- =============================================================================
-- SECTION 4: External Account Isolation in Person-Account Link Writers
-- =============================================================================

-- (4) org_department_link_account_person_admin
create or replace function public.org_department_link_account_person_admin(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_target_app_user_id uuid,
  p_person_id uuid,
  p_expected_account_version integer,
  p_expected_person_version integer,
  p_confirmed_recruiter_id uuid default null::uuid,
  p_reason text default null::text,
  p_idempotency_key uuid default null::uuid,
  p_request_fingerprint text default null::text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_action text := 'ACCOUNT_PERSON_LINKED';
  v_today date := public.direct_entry_authorization_date();
  v_reason text;
  v_replay jsonb;
  v_account public.direct_entry_app_users%rowtype;
  v_person public.organization_persons%rowtype;
  v_recruiter public.recruiters%rowtype;
  v_acct_recruiter_id uuid := null;
  v_effective_recruiter_id uuid := null;
  v_new_link public.organization_account_person_links%rowtype;
  v_updated_account public.direct_entry_app_users%rowtype;
  v_updated_person public.organization_persons%rowtype;
  v_now timestamptz;
  v_reason_id uuid;
  v_before jsonb;
  v_after jsonb;
  v_next_ver integer := 1;
  v_result jsonb;
  v_locked_dept_ids uuid[];
  v_locked_user_ids uuid[];
  v_all_user_ids uuid[];
  v_locked_recruiter_ids uuid[];
  v_lock_id uuid;
  v_before_leave_dept_id uuid := null;
  v_before_leave_unit_kind text := 'UNCLASSIFIED';
begin
  perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);

  if p_target_app_user_id is null
     or p_person_id is null
     or p_expected_account_version is null or p_expected_account_version < 1
     or p_expected_person_version is null or p_expected_person_version < 1 then
    raise exception 'ORG_VALIDATION_ERROR' using errcode = '22023';
  end if;
  v_reason := public.org_department__internal_normalize_reason(p_reason);

  v_replay := public.org_department__internal_assert_idempotency(
    p_app_user_id,
    p_idempotency_key,
    v_action,
    'account:' || p_target_app_user_id::text || ':person_link:' || p_person_id::text,
    p_request_fingerprint
  );
  if v_replay is not null then
    return v_replay;
  end if;

  -- Tier 1 (P): person lock first
  perform public.org_department__internal_lock_person(p_person_id);

  select p.* into v_person
    from public.organization_persons p
   where p.person_id = p_person_id
   for update;

  if not found then
    raise exception 'PERSON_NOT_FOUND' using errcode = 'P0002';
  end if;

  -- Tier 1 (D -> M): current open department membership of p_person_id
  select coalesce(array_agg(distinct m.department_id order by m.department_id), array[]::uuid[])
    into v_locked_dept_ids
    from public.organization_person_department_memberships m
   where m.person_id = p_person_id
     and m.ended_at is null;

  foreach v_lock_id in array v_locked_dept_ids loop
    perform public.org_department__internal_lock_department(v_lock_id);
  end loop;

  if cardinality(v_locked_dept_ids) > 0 then
    perform d.department_id
      from public.organization_departments d
     where d.department_id = any(v_locked_dept_ids)
     order by d.department_id asc
     for update;

    perform m.membership_id
      from public.organization_person_department_memberships m
     where m.person_id = p_person_id
       and m.ended_at is null
     order by m.membership_id asc
     for update;
  end if;

  -- Tier 2 (U): candidate accounts in ascending order
  select coalesce(array_agg(distinct uid order by uid), array[]::uuid[])
    into v_locked_user_ids
    from (
      select p_target_app_user_id as uid
      union
      select rl.app_user_id as uid
        from public.direct_entry_app_user_recruiter_links rl
       where v_person.recruiter_id is not null
         and rl.recruiter_id = v_person.recruiter_id
         and rl.verified = true
         and (rl.is_current = true or rl.suspended_by_account_disable = true)
    ) s
   where uid is not null;

  foreach v_lock_id in array v_locked_user_ids loop
    perform public.org_department__internal_lock_app_user(v_lock_id);
  end loop;

  select coalesce(array_agg(distinct uid order by uid), array[]::uuid[])
    into v_all_user_ids
    from (
      select p_app_user_id as uid
      union all
      select unnest(v_locked_user_ids) as uid
    ) s
   where uid is not null;

  foreach v_lock_id in array v_all_user_ids loop
    if v_lock_id = any(v_locked_user_ids) then
      perform u.app_user_id
        from public.direct_entry_app_users u
       where u.app_user_id = v_lock_id
       for update;
    else
      perform u.app_user_id
        from public.direct_entry_app_users u
       where u.app_user_id = v_lock_id
       for share;
    end if;
  end loop;

  select u.* into v_account
    from public.direct_entry_app_users u
   where u.app_user_id = p_target_app_user_id;

  if not found then
    raise exception 'TARGET_ACCOUNT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if public.direct_entry_authz__internal_is_external_account(p_target_app_user_id) then
    raise exception 'EXTERNAL_ACCOUNT_FORBIDDEN' using errcode = 'PT409';
  end if;

  -- Tier 3 (R_full): discover & lock all related recruiters before child checks
  select coalesce(array_agg(distinct rid order by rid), array[]::uuid[])
    into v_locked_recruiter_ids
    from (
      select v_person.recruiter_id as rid
      union
      select p_confirmed_recruiter_id as rid
      union
      select rl.recruiter_id as rid
        from public.direct_entry_app_user_recruiter_links rl
       where rl.app_user_id = any(v_locked_user_ids)
         and rl.verified = true
         and (rl.is_current = true or rl.suspended_by_account_disable = true)
      union
      select a.leader_recruiter_id as rid
        from public.direct_entry_team_leader_assignments a
       where a.leader_app_user_id = any(v_locked_user_ids)
         and (a.is_current = true or a.suspended_by_account_disable = true)
    ) s
   where rid is not null;

  if cardinality(v_locked_recruiter_ids) > 0 then
    perform r.recruiter_id
      from public.recruiters r
     where r.recruiter_id = any(v_locked_recruiter_ids)
     order by r.recruiter_id asc
     for update;
  end if;

  -- Post-lock completeness guard
  if exists (
    select 1
      from public.direct_entry_app_user_recruiter_links rl
     where rl.app_user_id = any(v_locked_user_ids)
       and rl.verified = true
       and (rl.is_current = true or rl.suspended_by_account_disable = true)
       and not (rl.recruiter_id = any(v_locked_recruiter_ids))
  ) or exists (
    select 1
      from public.direct_entry_app_user_recruiter_links rl
     where v_person.recruiter_id is not null
       and rl.recruiter_id = v_person.recruiter_id
       and rl.verified = true
       and (rl.is_current = true or rl.suspended_by_account_disable = true)
       and not (rl.app_user_id = any(v_locked_user_ids))
  ) or exists (
    select 1
      from public.direct_entry_team_leader_assignments a
     where a.leader_app_user_id = any(v_locked_user_ids)
       and (a.is_current = true or a.suspended_by_account_disable = true)
       and not (a.leader_recruiter_id = any(v_locked_recruiter_ids))
  ) then
    raise exception 'VERSION_CONFLICT' using errcode = 'PT409';
  end if;

  if v_account.version <> p_expected_account_version
     or v_person.version <> p_expected_person_version then
    raise exception 'VERSION_CONFLICT' using errcode = 'PT409';
  end if;

  if exists (
    select 1 from public.organization_account_person_links l
     where (l.app_user_id = p_target_app_user_id or l.person_id = p_person_id)
       and l.ended_at is null
  ) then
    raise exception 'ACCOUNT_OR_PERSON_ALREADY_LINKED' using errcode = 'PT409';
  end if;

  select rl.recruiter_id
    into v_acct_recruiter_id
    from public.direct_entry_app_user_recruiter_links rl
   where rl.app_user_id = p_target_app_user_id
     and rl.verified = true
     and rl.is_current = true
   order by rl.valid_from desc, rl.link_id desc
   limit 1;

  -- R-INV-2 exact validation order
  if v_acct_recruiter_id is not null and v_person.recruiter_id is not null and v_acct_recruiter_id <> v_person.recruiter_id then
    raise exception 'RECRUITER_IDENTITY_CONFLICT' using errcode = 'PT409';
  end if;

  if v_acct_recruiter_id is not null and v_person.recruiter_id is null then
    if exists (
      select 1 from public.organization_persons p2
       where p2.recruiter_id = v_acct_recruiter_id
         and p2.person_id <> p_person_id
    ) then
      raise exception 'RECRUITER_IDENTITY_CONFLICT' using errcode = 'PT409';
    end if;
    if p_confirmed_recruiter_id is distinct from v_acct_recruiter_id then
      raise exception 'RECRUITER_LINK_MISMATCH' using errcode = 'PT409';
    end if;
  end if;

  v_effective_recruiter_id := coalesce(v_person.recruiter_id, v_acct_recruiter_id);

  if p_confirmed_recruiter_id is not null and v_effective_recruiter_id is distinct from p_confirmed_recruiter_id then
    raise exception 'RECRUITER_LINK_MISMATCH' using errcode = 'PT409';
  end if;

  if v_effective_recruiter_id is not null then
    select r.* into v_recruiter
      from public.recruiters r
     where r.recruiter_id = v_effective_recruiter_id;

    if exists (
      select 1
        from public.direct_entry_app_user_recruiter_links rl2
       where rl2.recruiter_id = v_effective_recruiter_id
         and rl2.verified = true
         and rl2.is_current = true
         and rl2.app_user_id <> p_target_app_user_id
    ) then
      raise exception 'RECRUITER_ALREADY_LINKED_TO_OTHER_ACCOUNT' using errcode = 'PT409';
    end if;
  end if;

  v_now := pg_catalog.clock_timestamp();

  -- Cross-domain guard under full locks
  if public.org_department__internal_subject_has_blocking_team_assignment(
       v_locked_recruiter_ids,
       v_locked_user_ids,
       v_today
     )
     and not public.org_department__internal_person_is_active_in_org(p_person_id, v_now) then
    raise exception 'PERSON_HAS_ACTIVE_TEAM_ASSIGNMENT' using errcode = 'PT409';
  end if;

  if v_person.status <> 'ACTIVE' then
    raise exception 'PERSON_INACTIVE' using errcode = 'PT409';
  end if;

  select c.department_id, c.unit_kind
    into v_before_leave_dept_id, v_before_leave_unit_kind
    from public.org_department__internal_resolve_leave_classification(p_target_app_user_id, v_now) c;

  v_before := pg_catalog.jsonb_build_object(
    'account', public.direct_entry_app_user_projection(v_account),
    'person', public.org_department__internal_person_summary_projection(v_person, v_now)
  );

  select coalesce(max(l2.version), 0) + 1
    into v_next_ver
    from public.organization_account_person_links l2
   where l2.person_id = p_person_id;

  insert into public.organization_account_person_links (
    app_user_id,
    person_id,
    started_at,
    ended_at,
    source_kind,
    version,
    reason,
    created_by_app_user_id,
    created_at,
    updated_at
  )
  values (
    p_target_app_user_id,
    p_person_id,
    v_now,
    null,
    'ADMIN_MUTATION',
    v_next_ver,
    v_reason,
    p_app_user_id,
    v_now,
    v_now
  )
  returning * into v_new_link;

  v_reason_id := public.direct_entry_reason(p_app_user_id, v_reason);

  update public.direct_entry_app_users
     set display_name = v_person.full_name,
         version = v_account.version + 1,
         updated_at = v_now
   where app_user_id = p_target_app_user_id
   returning * into v_updated_account;

  if v_account.display_name is distinct from v_person.full_name then
    insert into public.direct_entry_app_user_revisions (
      app_user_id, version, actor_user_id, action, before_snapshot, after_snapshot, reason_id
    )
    values (
      p_target_app_user_id,
      v_updated_account.version,
      p_app_user_id,
      'display_name_update',
      pg_catalog.jsonb_build_object('display_name', v_account.display_name),
      pg_catalog.jsonb_build_object('display_name', v_person.full_name),
      v_reason_id
    );
  else
    insert into public.direct_entry_app_user_revisions (
      app_user_id, version, actor_user_id, action, before_snapshot, after_snapshot, reason_id
    )
    values (
      p_target_app_user_id,
      v_updated_account.version,
      p_app_user_id,
      'link_create',
      pg_catalog.jsonb_build_object('person_id', null),
      pg_catalog.jsonb_build_object('person_id', p_person_id),
      v_reason_id
    );
  end if;

  update public.organization_persons
     set recruiter_id = v_effective_recruiter_id,
         version = v_person.version + 1,
         updated_at = v_now,
         updated_by_app_user_id = p_app_user_id
   where person_id = p_person_id
   returning * into v_updated_person;

  if v_effective_recruiter_id is not null and v_recruiter.display_name is distinct from v_person.full_name then
    update public.recruiters
       set display_name = v_person.full_name
     where recruiter_id = v_effective_recruiter_id;

    perform public.direct_entry_bump_personnel_version(
      v_effective_recruiter_id,
      p_app_user_id,
      v_reason_id,
      public.direct_entry_personnel_snapshot(v_recruiter),
      pg_catalog.jsonb_set(
        public.direct_entry_personnel_snapshot(v_recruiter),
        '{display_name}',
        pg_catalog.to_jsonb(v_person.full_name),
        true
      )
    );
  end if;

  perform public.org_department__internal_sync_accounting_projection(
    p_target_app_user_id,
    p_app_user_id,
    v_reason,
    v_now
  );
  perform public.org_department__internal_bump_leave_profile_version_on_org_change(
    p_target_app_user_id,
    v_before_leave_dept_id,
    v_before_leave_unit_kind,
    p_app_user_id,
    v_now
  );

  v_after := pg_catalog.jsonb_build_object(
    'account', public.direct_entry_app_user_projection(v_updated_account),
    'person', public.org_department__internal_person_summary_projection(v_updated_person, v_now)
  );

  insert into public.organization_department_audit_events (
    target_app_user_id,
    target_person_id,
    link_id,
    actor_user_id,
    action,
    reason,
    before_snapshot,
    after_snapshot,
    idempotency_key,
    created_at
  )
  values (
    p_target_app_user_id,
    p_person_id,
    v_new_link.link_id,
    p_app_user_id,
    v_action,
    v_reason,
    v_before,
    v_after,
    p_idempotency_key,
    v_now
  );

  v_result := pg_catalog.jsonb_build_object(
    'replayed', false,
    'account_version', v_updated_account.version,
    'person_version', v_updated_person.version,
    'link', pg_catalog.jsonb_build_object(
      'link_id', v_new_link.link_id,
      'account_ref', p_target_app_user_id,
      'person_id', p_person_id,
      'employee_code', v_updated_person.employee_code,
      'full_name', v_updated_person.full_name,
      'started_at', public.org_department__internal_iso_utc(v_new_link.started_at),
      'source_kind', v_new_link.source_kind,
      'evidence_date', null,
      'version', v_new_link.version
    )
  );

  insert into public.organization_department_idempotency (
    actor_user_id,
    idempotency_key,
    action,
    target_ref,
    request_fingerprint,
    result_payload,
    created_at
  )
  values (
    p_app_user_id,
    p_idempotency_key,
    v_action,
    'account:' || p_target_app_user_id::text || ':person_link:' || p_person_id::text,
    p_request_fingerprint,
    v_result,
    v_now
  );

  return v_result;
end;
$function$;

revoke all on function public.org_department_link_account_person_admin(
  uuid, uuid, uuid, uuid, integer, integer, uuid, text, uuid, text
) from public, anon, authenticated, service_role;

grant execute on function public.org_department_link_account_person_admin(
  uuid, uuid, uuid, uuid, integer, integer, uuid, text, uuid, text
) to service_role;

-- (5) org_department_create_person_admin
create or replace function public.org_department_create_person_admin(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_employee_code text,
  p_full_name text,
  p_joined_on date default null::date,
  p_initial_department_id uuid default null::uuid,
  p_account_ref uuid default null::uuid,
  p_expected_account_version integer default null::integer,
  p_recruiter_id uuid default null::uuid,
  p_reason text default null::text,
  p_idempotency_key uuid default null::uuid,
  p_request_fingerprint text default null::text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_action text := 'PERSON_CREATED';
  v_today date := public.direct_entry_authorization_date();
  v_code text;
  v_name text;
  v_reason text;
  v_replay jsonb;
  v_dept public.organization_departments%rowtype;
  v_account public.direct_entry_app_users%rowtype;
  v_recruiter public.recruiters%rowtype;
  v_acct_recruiter_id uuid := null;
  v_resolved_recruiter_id uuid := p_recruiter_id;
  v_person public.organization_persons%rowtype;
  v_now timestamptz;
  v_reason_id uuid;
  v_prev_display_name text;
  v_proj jsonb;
  v_result jsonb;
  v_locked_user_ids uuid[];
  v_all_user_ids uuid[];
  v_locked_recruiter_ids uuid[];
  v_lock_id uuid;
  v_before_leave_dept_id uuid := null;
  v_before_leave_unit_kind text := 'UNCLASSIFIED';
begin
  perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);

  v_code := pg_catalog.btrim(coalesce(p_employee_code, ''));
  v_name := pg_catalog.btrim(coalesce(p_full_name, ''));
  if pg_catalog.length(v_code) < 2 or pg_catalog.length(v_code) > 64 or v_code ~ '[\x00-\x1F\x7F]' then
    raise exception 'ORG_VALIDATION_ERROR' using errcode = '22023';
  end if;
  if v_code ~* '^hrp-[0-9]{4}-[0-9]{6}$' then
    raise exception 'ORG_VALIDATION_ERROR' using errcode = '22023';
  end if;
  if pg_catalog.length(v_name) < 1 or pg_catalog.length(v_name) > 160 or v_name ~ '[\x00-\x1F\x7F]' then
    raise exception 'ORG_VALIDATION_ERROR' using errcode = '22023';
  end if;
  v_reason := public.org_department__internal_normalize_reason(p_reason);

  if p_account_ref is not null and (p_expected_account_version is null or p_expected_account_version < 1) then
    raise exception 'ORG_VALIDATION_ERROR' using errcode = '22023';
  end if;

  v_replay := public.org_department__internal_assert_idempotency(
    p_app_user_id,
    p_idempotency_key,
    v_action,
    'person:create:' || pg_catalog.lower(v_code),
    p_request_fingerprint
  );
  if v_replay is not null then
    return v_replay;
  end if;

  -- Tier 1 (D): initial department
  if p_initial_department_id is not null then
    perform public.org_department__internal_lock_department(p_initial_department_id);
    select d.* into v_dept
      from public.organization_departments d
     where d.department_id = p_initial_department_id
     for update;
    if not found then
      raise exception 'DEPARTMENT_NOT_FOUND' using errcode = 'P0002';
    end if;
  end if;

  -- Tier 2 (U): p_account_ref plus any verified active/suspended account linked to p_recruiter_id
  select coalesce(array_agg(distinct uid order by uid), array[]::uuid[])
    into v_locked_user_ids
    from (
      select p_account_ref as uid
      union
      select rl.app_user_id as uid
        from public.direct_entry_app_user_recruiter_links rl
       where p_recruiter_id is not null
         and rl.recruiter_id = p_recruiter_id
         and rl.verified = true
         and (rl.is_current = true or rl.suspended_by_account_disable = true)
    ) s
   where uid is not null;

  foreach v_lock_id in array v_locked_user_ids loop
    perform public.org_department__internal_lock_app_user(v_lock_id);
  end loop;

  select coalesce(array_agg(distinct uid order by uid), array[]::uuid[])
    into v_all_user_ids
    from (
      select p_app_user_id as uid
      union all
      select unnest(v_locked_user_ids) as uid
    ) s
   where uid is not null;

  foreach v_lock_id in array v_all_user_ids loop
    if v_lock_id = any(v_locked_user_ids) then
      perform u.app_user_id
        from public.direct_entry_app_users u
       where u.app_user_id = v_lock_id
       for update;
    else
      perform u.app_user_id
        from public.direct_entry_app_users u
       where u.app_user_id = v_lock_id
       for share;
    end if;
  end loop;

  if p_account_ref is not null then
    select u.* into v_account
      from public.direct_entry_app_users u
     where u.app_user_id = p_account_ref;
    if not found then
      raise exception 'TARGET_ACCOUNT_NOT_FOUND' using errcode = 'P0002';
    end if;
    if public.direct_entry_authz__internal_is_external_account(p_account_ref) then
      raise exception 'EXTERNAL_ACCOUNT_FORBIDDEN' using errcode = 'PT409';
    end if;
  end if;

  -- Tier 3 (R_full): lock all candidate recruiters ascending BEFORE evaluation
  select coalesce(array_agg(distinct rid order by rid), array[]::uuid[])
    into v_locked_recruiter_ids
    from (
      select p_recruiter_id as rid
      union
      select rl.recruiter_id as rid
        from public.direct_entry_app_user_recruiter_links rl
       where rl.app_user_id = any(v_locked_user_ids)
         and rl.verified = true
         and (rl.is_current = true or rl.suspended_by_account_disable = true)
      union
      select a.leader_recruiter_id as rid
        from public.direct_entry_team_leader_assignments a
       where a.leader_app_user_id = any(v_locked_user_ids)
         and (a.is_current = true or a.suspended_by_account_disable = true)
    ) s
   where rid is not null;

  if cardinality(v_locked_recruiter_ids) > 0 then
    perform r.recruiter_id
      from public.recruiters r
     where r.recruiter_id = any(v_locked_recruiter_ids)
     order by r.recruiter_id asc
     for update;
  end if;

  -- Post-lock completeness guard
  if exists (
    select 1
      from public.direct_entry_app_user_recruiter_links rl
     where rl.app_user_id = any(v_locked_user_ids)
       and rl.verified = true
       and (rl.is_current = true or rl.suspended_by_account_disable = true)
       and not (rl.recruiter_id = any(v_locked_recruiter_ids))
  ) or exists (
    select 1
      from public.direct_entry_app_user_recruiter_links rl
     where p_recruiter_id is not null
       and rl.recruiter_id = p_recruiter_id
       and rl.verified = true
       and (rl.is_current = true or rl.suspended_by_account_disable = true)
       and not (rl.app_user_id = any(v_locked_user_ids))
  ) or exists (
    select 1
      from public.direct_entry_team_leader_assignments a
     where a.leader_app_user_id = any(v_locked_user_ids)
       and (a.is_current = true or a.suspended_by_account_disable = true)
       and not (a.leader_recruiter_id = any(v_locked_recruiter_ids))
  ) then
    raise exception 'VERSION_CONFLICT' using errcode = 'PT409';
  end if;

  if p_account_ref is not null then
    if v_account.version <> p_expected_account_version then
      raise exception 'VERSION_CONFLICT' using errcode = 'PT409';
    end if;
    if exists (
      select 1 from public.organization_account_person_links l
       where l.app_user_id = p_account_ref
         and l.ended_at is null
    ) then
      raise exception 'ACCOUNT_OR_PERSON_ALREADY_LINKED' using errcode = 'PT409';
    end if;

    select rl.recruiter_id
      into v_acct_recruiter_id
      from public.direct_entry_app_user_recruiter_links rl
     where rl.app_user_id = p_account_ref
       and rl.verified = true
       and rl.is_current = true
     order by rl.valid_from desc, rl.link_id desc
     limit 1;

    if v_acct_recruiter_id is not null and p_recruiter_id is not null and v_acct_recruiter_id <> p_recruiter_id then
      raise exception 'RECRUITER_LINK_MISMATCH' using errcode = 'PT409';
    end if;
    if v_resolved_recruiter_id is null and v_acct_recruiter_id is not null then
      v_resolved_recruiter_id := v_acct_recruiter_id;
    end if;
  end if;

  if v_resolved_recruiter_id is not null then
    select r.* into v_recruiter
      from public.recruiters r
     where r.recruiter_id = v_resolved_recruiter_id;
    if not found then
      raise exception 'ORG_VALIDATION_ERROR' using errcode = '22023';
    end if;
    if exists (select 1 from public.organization_persons p where p.recruiter_id = v_resolved_recruiter_id) then
      raise exception 'RECRUITER_IDENTITY_CONFLICT' using errcode = 'PT409';
    end if;
    if exists (
      select 1
        from public.direct_entry_app_user_recruiter_links rl
       where rl.recruiter_id = v_resolved_recruiter_id
         and rl.verified = true
         and rl.is_current = true
         and (p_account_ref is null or rl.app_user_id <> p_account_ref)
    ) then
      raise exception 'RECRUITER_ALREADY_LINKED_TO_OTHER_ACCOUNT' using errcode = 'PT409';
    end if;
  end if;

  -- Cross-domain guard: any active initial department is required when blocking team/TL assignment exists
  if (v_resolved_recruiter_id is not null or p_account_ref is not null)
     and public.org_department__internal_subject_has_blocking_team_assignment(
       v_locked_recruiter_ids,
       v_locked_user_ids,
       v_today
     )
     and (
       p_initial_department_id is null
       or not v_dept.is_active
     ) then
    raise exception 'PERSON_HAS_ACTIVE_TEAM_ASSIGNMENT' using errcode = 'PT409';
  end if;

  if p_initial_department_id is not null and not v_dept.is_active then
    raise exception 'DEPARTMENT_INACTIVE' using errcode = 'PT409';
  end if;

  if exists (
    select 1 from public.organization_persons p
     where pg_catalog.lower(p.employee_code) = pg_catalog.lower(v_code)
  ) then
    raise exception 'DUPLICATE_CODE' using errcode = 'PT409';
  end if;

  v_now := pg_catalog.clock_timestamp();

  if p_account_ref is not null then
    select c.department_id, c.unit_kind
      into v_before_leave_dept_id, v_before_leave_unit_kind
      from public.org_department__internal_resolve_leave_classification(p_account_ref, v_now) c;
  end if;

  insert into public.organization_persons (
    employee_code,
    full_name,
    joined_on,
    status,
    recruiter_id,
    version,
    created_by_app_user_id,
    updated_by_app_user_id,
    created_at,
    updated_at
  )
  values (
    v_code,
    v_name,
    p_joined_on,
    'ACTIVE',
    v_resolved_recruiter_id,
    1,
    p_app_user_id,
    p_app_user_id,
    v_now,
    v_now
  )
  returning * into v_person;

  if p_initial_department_id is not null then
    insert into public.organization_person_department_memberships (
      person_id,
      department_id,
      started_at,
      ended_at,
      source_kind,
      version,
      reason,
      created_by_app_user_id,
      created_at,
      updated_at
    )
    values (
      v_person.person_id,
      p_initial_department_id,
      v_now,
      null,
      'ADMIN_MUTATION',
      1,
      v_reason,
      p_app_user_id,
      v_now,
      v_now
    );
  end if;

  if v_resolved_recruiter_id is not null and v_recruiter.display_name is distinct from v_person.full_name then
    v_reason_id := coalesce(v_reason_id, public.direct_entry_reason(p_app_user_id, v_reason));
    update public.recruiters
       set display_name = v_person.full_name
     where recruiter_id = v_resolved_recruiter_id;

    perform public.direct_entry_bump_personnel_version(
      v_resolved_recruiter_id,
      p_app_user_id,
      v_reason_id,
      public.direct_entry_personnel_snapshot(v_recruiter),
      pg_catalog.jsonb_set(
        public.direct_entry_personnel_snapshot(v_recruiter),
        '{display_name}',
        pg_catalog.to_jsonb(v_person.full_name),
        true
      )
    );
  end if;

  if p_account_ref is not null then
    insert into public.organization_account_person_links (
      app_user_id,
      person_id,
      started_at,
      source_kind,
      version,
      reason,
      created_by_app_user_id,
      created_at,
      updated_at
    )
    values (
      p_account_ref,
      v_person.person_id,
      v_now,
      'ADMIN_MUTATION',
      1,
      v_reason,
      p_app_user_id,
      v_now,
      v_now
    );

    v_prev_display_name := v_account.display_name;
    v_reason_id := coalesce(v_reason_id, public.direct_entry_reason(p_app_user_id, v_reason));

    update public.direct_entry_app_users
       set display_name = v_person.full_name,
           version = v_account.version + 1,
           updated_at = v_now
     where app_user_id = p_account_ref
     returning * into v_account;

    if v_prev_display_name is distinct from v_person.full_name then
      insert into public.direct_entry_app_user_revisions (
        app_user_id, version, actor_user_id, action, before_snapshot, after_snapshot, reason_id
      )
      values (
        p_account_ref,
        v_account.version,
        p_app_user_id,
        'display_name_update',
        pg_catalog.jsonb_build_object('display_name', v_prev_display_name),
        pg_catalog.jsonb_build_object('display_name', v_person.full_name),
        v_reason_id
      );
    else
      insert into public.direct_entry_app_user_revisions (
        app_user_id, version, actor_user_id, action, before_snapshot, after_snapshot, reason_id
      )
      values (
        p_account_ref,
        v_account.version,
        p_app_user_id,
        'link_create',
        pg_catalog.jsonb_build_object('person_id', null),
        pg_catalog.jsonb_build_object('person_id', v_person.person_id),
        v_reason_id
      );
    end if;

    perform public.org_department__internal_sync_accounting_projection(
      p_account_ref,
      p_app_user_id,
      v_reason,
      v_now
    );

    perform public.org_department__internal_bump_leave_profile_version_on_org_change(
      p_account_ref,
      v_before_leave_dept_id,
      v_before_leave_unit_kind,
      p_app_user_id,
      v_now
    );
  end if;

  v_proj := public.org_department__internal_person_detail_projection(v_person, v_now);

  insert into public.organization_department_audit_events (
    department_id,
    target_app_user_id,
    target_person_id,
    actor_user_id,
    action,
    reason,
    before_snapshot,
    after_snapshot,
    idempotency_key,
    created_at
  )
  values (
    p_initial_department_id,
    p_account_ref,
    v_person.person_id,
    p_app_user_id,
    v_action,
    v_reason,
    null,
    v_proj,
    p_idempotency_key,
    v_now
  );

  v_result := pg_catalog.jsonb_build_object(
    'replayed', false,
    'person', v_proj
  );

  insert into public.organization_department_idempotency (
    actor_user_id,
    idempotency_key,
    action,
    target_ref,
    request_fingerprint,
    result_payload,
    created_at
  )
  values (
    p_app_user_id,
    p_idempotency_key,
    v_action,
    'person:create:' || pg_catalog.lower(v_code),
    p_request_fingerprint,
    v_result,
    v_now
  );

  return v_result;
end;
$function$;

revoke all on function public.org_department_create_person_admin(
  uuid, uuid, text, text, date, uuid, uuid, integer, uuid, text, uuid, text
) from public, anon, authenticated, service_role;

grant execute on function public.org_department_create_person_admin(
  uuid, uuid, text, text, date, uuid, uuid, integer, uuid, text, uuid, text
) to service_role;

-- =============================================================================
-- SECTION 5: OCC-Guarded Profile Fields Write RPC
-- =============================================================================

create or replace function public.hrp_profile_update_fields_admin(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_person_id uuid,
  p_expected_version integer,
  p_phone text,
  p_contact_email text,
  p_address text,
  p_job_title text,
  p_reason text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_action text := 'PERSON_UPDATED';
  v_reason text;
  v_idempotency_key text;
  v_idem_uuid uuid;
  v_target_ref text;
  v_request_fingerprint text;
  v_phone text;
  v_contact_email text;
  v_address text;
  v_job_title text;
  v_existing_idem public.organization_department_idempotency%rowtype;
  v_person public.organization_persons%rowtype;
  v_updated public.organization_persons%rowtype;
  v_now timestamptz;
  v_before jsonb;
  v_after jsonb;
  v_audit_event_id uuid;
  v_result jsonb;
begin
  perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);

  if p_person_id is null
     or p_expected_version is null
     or p_expected_version < 1 then
    raise exception 'ORG_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_reason := nullif(pg_catalog.btrim(coalesce(p_reason, '')), '');
  if v_reason is null
     or pg_catalog.length(v_reason) < 1
     or pg_catalog.length(v_reason) > 500
     or v_reason ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]' then
    raise exception 'ORG_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_idempotency_key := nullif(pg_catalog.btrim(coalesce(p_idempotency_key, '')), '');
  if v_idempotency_key is null
     or pg_catalog.length(v_idempotency_key) < 1
     or pg_catalog.length(v_idempotency_key) > 128
     or v_idempotency_key ~ '[\x00-\x1F\x7F]' then
    raise exception 'ORG_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_phone := nullif(pg_catalog.btrim(coalesce(p_phone, '')), '');
  v_contact_email := nullif(pg_catalog.btrim(coalesce(p_contact_email, '')), '');
  v_address := nullif(pg_catalog.btrim(coalesce(p_address, '')), '');
  v_job_title := nullif(pg_catalog.btrim(coalesce(p_job_title, '')), '');

  if v_phone is not null and (
    pg_catalog.length(v_phone) < 8
    or pg_catalog.length(v_phone) > 32
    or v_phone !~ '^[0-9+() .-]+$'
    or v_phone ~ '[\x00-\x1F\x7F]'
  ) then
    raise exception 'ORG_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if v_contact_email is not null and (
    pg_catalog.length(v_contact_email) < 3
    or pg_catalog.length(v_contact_email) > 254
    or v_contact_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
    or v_contact_email ~ '[\x00-\x1F\x7F]'
  ) then
    raise exception 'ORG_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if v_address is not null and (
    pg_catalog.length(v_address) < 1
    or pg_catalog.length(v_address) > 400
    or v_address ~ '[\x00-\x1F\x7F]'
  ) then
    raise exception 'ORG_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if v_job_title is not null and (
    pg_catalog.length(v_job_title) < 1
    or pg_catalog.length(v_job_title) > 120
    or v_job_title ~ '[\x00-\x1F\x7F]'
  ) then
    raise exception 'ORG_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  -- Map arbitrary trimmed 1..128 text key deterministically onto organization_department_idempotency.idempotency_key (uuid).
  if v_idempotency_key ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    v_idem_uuid := v_idempotency_key::uuid;
  else
    v_idem_uuid := (
      pg_catalog.substr(
        pg_catalog.encode(
          pg_catalog.sha256(pg_catalog.convert_to('hrp_profile_idem_v1:' || v_idempotency_key, 'UTF8')),
          'hex'
        ),
        1,
        32
      )
    )::uuid;
  end if;

  v_target_ref := 'hrp_profile:' || p_person_id::text;
  v_request_fingerprint := pg_catalog.encode(
    pg_catalog.sha256(
      pg_catalog.convert_to(
        pg_catalog.jsonb_build_object(
          'op', 'hrp_profile_update_fields_admin',
          'person_id', p_person_id,
          'expected_version', p_expected_version,
          'phone', v_phone,
          'contact_email', v_contact_email,
          'address', v_address,
          'job_title', v_job_title,
          'reason', v_reason,
          'idempotency_key', v_idempotency_key
        )::text,
        'UTF8'
      )
    ),
    'hex'
  );

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('org_department_idem_v1'),
    pg_catalog.hashtext(p_app_user_id::text)
  );

  select i.*
    into v_existing_idem
    from public.organization_department_idempotency i
   where i.actor_user_id = p_app_user_id
     and i.idempotency_key = v_idem_uuid
   for update;

  if found then
    if v_existing_idem.action is distinct from v_action
       or v_existing_idem.target_ref is distinct from v_target_ref
       or v_existing_idem.request_fingerprint is distinct from v_request_fingerprint then
      raise exception 'IDEMPOTENCY_CONFLICT' using errcode = 'PT409';
    end if;

    return pg_catalog.jsonb_set(v_existing_idem.result_payload, '{replayed}', 'true'::jsonb, true);
  end if;

  perform public.org_department__internal_lock_person(p_person_id);

  select p.*
    into v_person
    from public.organization_persons p
   where p.person_id = p_person_id
   for update;

  if not found then
    raise exception 'PERSON_NOT_FOUND' using errcode = 'PT404';
  end if;

  if v_person.version <> p_expected_version then
    raise exception 'VERSION_CONFLICT' using errcode = 'PT409';
  end if;

  v_now := pg_catalog.clock_timestamp();

  v_before := pg_catalog.jsonb_build_object(
    'person_id', v_person.person_id,
    'employee_code', v_person.employee_code,
    'full_name', v_person.full_name,
    'status', v_person.status,
    'version', v_person.version,
    'phone', v_person.phone,
    'contact_email', v_person.contact_email,
    'address', v_person.address,
    'job_title', v_person.job_title,
    'updated_at', public.org_department__internal_iso_utc(v_person.updated_at)
  );

  update public.organization_persons
     set phone = v_phone,
         contact_email = v_contact_email,
         address = v_address,
         job_title = v_job_title,
         version = v_person.version + 1,
         updated_by_app_user_id = p_app_user_id,
         updated_at = v_now
   where person_id = p_person_id
   returning * into v_updated;

  v_after := pg_catalog.jsonb_build_object(
    'person_id', v_updated.person_id,
    'employee_code', v_updated.employee_code,
    'full_name', v_updated.full_name,
    'status', v_updated.status,
    'version', v_updated.version,
    'phone', v_updated.phone,
    'contact_email', v_updated.contact_email,
    'address', v_updated.address,
    'job_title', v_updated.job_title,
    'updated_at', public.org_department__internal_iso_utc(v_updated.updated_at)
  );

  insert into public.organization_department_audit_events (
    target_person_id,
    actor_user_id,
    action,
    reason,
    before_snapshot,
    after_snapshot,
    idempotency_key,
    created_at
  )
  values (
    p_person_id,
    p_app_user_id,
    v_action,
    v_reason,
    v_before,
    v_after,
    v_idem_uuid,
    v_now
  )
  returning audit_event_id into v_audit_event_id;

  v_result := pg_catalog.jsonb_build_object(
    'replayed', false,
    'person_id', v_updated.person_id,
    'version', v_updated.version,
    'phone', v_updated.phone,
    'contact_email', v_updated.contact_email,
    'address', v_updated.address,
    'job_title', v_updated.job_title,
    'updated_at', public.org_department__internal_iso_utc(v_updated.updated_at),
    'audit_event_id', v_audit_event_id
  );

  insert into public.organization_department_idempotency (
    actor_user_id,
    idempotency_key,
    action,
    target_ref,
    request_fingerprint,
    result_payload,
    created_at
  )
  values (
    p_app_user_id,
    v_idem_uuid,
    v_action,
    v_target_ref,
    v_request_fingerprint,
    v_result,
    v_now
  );

  return v_result;
end;
$function$;

revoke all on function public.hrp_profile_update_fields_admin(
  uuid, uuid, uuid, integer, text, text, text, text, text, text
) from public, anon, authenticated, service_role;

grant execute on function public.hrp_profile_update_fields_admin(
  uuid, uuid, uuid, integer, text, text, text, text, text, text
) to service_role;

-- =============================================================================
-- SECTION 6: Owner Alignment & Fail-Closed Security / Schema / ACL Postcheck
-- =============================================================================

do $postcheck$
declare
  v_service_rpcs text[] := array[
    'public.direct_entry_list_app_users_admin(uuid, uuid, text, text, integer, integer)',
    'public.org_department_list_user_directory_admin(uuid, uuid, text, text, text, text, uuid, timestamp with time zone, integer, integer)',
    'public.org_department_get_user_directory_entry_admin(uuid, uuid, uuid, uuid, timestamp with time zone)',
    'public.org_department_link_account_person_admin(uuid, uuid, uuid, uuid, integer, integer, uuid, text, uuid, text)',
    'public.org_department_create_person_admin(uuid, uuid, text, text, date, uuid, uuid, integer, uuid, text, uuid, text)',
    'public.hrp_profile_update_fields_admin(uuid, uuid, uuid, integer, text, text, text, text, text, text)'
  ];
  v_internal_secdef_fns text[] := array[
    'public.org_department__internal_guard_temporal_invariants()'
  ];
  v_unique_fn_names text[] := array[
    'direct_entry_list_app_users_admin',
    'org_department_list_user_directory_admin',
    'org_department_get_user_directory_entry_admin',
    'org_department_link_account_person_admin',
    'org_department_create_person_admin',
    'hrp_profile_update_fields_admin',
    'org_department__internal_guard_temporal_invariants'
  ];
  v_expected_cols text[] := array['phone', 'contact_email', 'address', 'job_title'];
  v_expected_chks text[] := array[
    'organization_persons_phone_chk',
    'organization_persons_contact_email_chk',
    'organization_persons_address_chk',
    'organization_persons_job_title_chk'
  ];
  v_col text;
  v_chk text;
  v_fn_name text;
  v_overload_count integer;
  v_sig text;
  v_oid oid;
  v_proc_owner oid;
  v_base_owner_oid oid;
  v_base_owner name;
  v_base_owner_bypassrls boolean := false;
  v_can_set_owner boolean := false;
  v_rec record;
begin
  select c.relowner, r.rolname, (r.rolsuper or r.rolbypassrls)
    into v_base_owner_oid, v_base_owner, v_base_owner_bypassrls
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entries'::pg_catalog.regclass;

  if v_base_owner is null or v_base_owner_oid is null or not coalesce(v_base_owner_bypassrls, false) then
    raise exception 'HRP staff profile phase 1 postcheck failed: base owner missing or lacks BYPASSRLS'
      using errcode = '55000';
  end if;

  v_can_set_owner := pg_catalog.pg_has_role(current_user, v_base_owner_oid, 'SET');

  -- Verify organization_persons remains FORCE RLS + guard trigger intact
  if not exists (
    select 1
      from pg_catalog.pg_class c
     where c.oid = 'public.organization_persons'::pg_catalog.regclass
       and c.relrowsecurity = true
       and c.relforcerowsecurity = true
  ) then
    raise exception 'HRP staff profile phase 1 postcheck failed: organization_persons missing FORCE RLS'
      using errcode = '55000';
  end if;

  if not exists (
    select 1
      from pg_catalog.pg_trigger t
     where t.tgrelid = 'public.organization_persons'::pg_catalog.regclass
       and t.tgname = 'organization_persons_guard_trg'
       and not t.tgisinternal
       and t.tgenabled <> 'D'
  ) then
    raise exception 'HRP staff profile phase 1 postcheck failed: organization_persons_guard_trg missing or disabled'
      using errcode = '55000';
  end if;

  -- Verify all 4 new columns are strictly nullable text with no default
  foreach v_col in array v_expected_cols loop
    if not exists (
      select 1
        from information_schema.columns ic
       where ic.table_schema = 'public'
         and ic.table_name = 'organization_persons'
         and ic.column_name = v_col
         and ic.data_type = 'text'
         and ic.is_nullable = 'YES'
         and ic.column_default is null
    ) then
      raise exception 'HRP staff profile phase 1 postcheck failed: column organization_persons.% invalid', v_col
        using errcode = '55000';
    end if;
  end loop;

  foreach v_chk in array v_expected_chks loop
    if not exists (
      select 1
        from pg_catalog.pg_constraint con
       where con.conrelid = 'public.organization_persons'::pg_catalog.regclass
         and con.conname = v_chk
         and con.contype = 'c'
         and con.convalidated = true
    ) then
      raise exception 'HRP staff profile phase 1 postcheck failed: constraint % missing or unvalidated', v_chk
        using errcode = '55000';
    end if;
  end loop;

  foreach v_fn_name in array v_unique_fn_names loop
    select count(*)::integer
      into v_overload_count
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname = v_fn_name;

    if v_overload_count <> 1 then
      raise exception 'HRP staff profile phase 1 postcheck failed: expected exactly 1 overload for %, got %', v_fn_name, v_overload_count
        using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_service_rpcs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'HRP staff profile phase 1 postcheck failed: missing service RPC %', v_sig
        using errcode = '55000';
    end if;
    select p.proowner into v_proc_owner from pg_catalog.pg_proc p where p.oid = v_oid;
    if v_can_set_owner and v_proc_owner is distinct from v_base_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_base_owner);
    end if;
    execute pg_catalog.format('revoke all on function %s from public, anon, authenticated, service_role', v_sig);
    execute pg_catalog.format('grant execute on function %s to service_role', v_sig);

    select p.prosecdef, p.proconfig, (r.rolsuper or r.rolbypassrls) as owner_bypassrls
      into v_rec
      from pg_catalog.pg_proc p
      join pg_catalog.pg_roles r on r.oid = p.proowner
     where p.oid = v_oid;

    if not coalesce(v_rec.prosecdef, false)
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[])))
       or not coalesce(v_rec.owner_bypassrls, false) then
      raise exception 'HRP staff profile phase 1 postcheck failed: definer/search_path/BYPASSRLS invalid on %', v_sig
        using errcode = '55000';
    end if;

    if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'HRP staff profile phase 1 postcheck failed: RPC ACL invalid on %', v_sig
        using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_internal_secdef_fns loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'HRP staff profile phase 1 postcheck failed: missing internal secdef fn %', v_sig
        using errcode = '55000';
    end if;
    select p.proowner into v_proc_owner from pg_catalog.pg_proc p where p.oid = v_oid;
    if v_can_set_owner and v_proc_owner is distinct from v_base_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_base_owner);
    end if;
    execute pg_catalog.format('revoke all on function %s from public, anon, authenticated, service_role', v_sig);

    select p.prosecdef, p.proconfig, (r.rolsuper or r.rolbypassrls) as owner_bypassrls
      into v_rec
      from pg_catalog.pg_proc p
      join pg_catalog.pg_roles r on r.oid = p.proowner
     where p.oid = v_oid;

    if not coalesce(v_rec.prosecdef, false)
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[])))
       or not coalesce(v_rec.owner_bypassrls, false) then
      raise exception 'HRP staff profile phase 1 postcheck failed: internal definer/search_path/BYPASSRLS invalid on %', v_sig
        using errcode = '55000';
    end if;

    if pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE') then
      raise exception 'HRP staff profile phase 1 postcheck failed: internal ACL invalid on %', v_sig
        using errcode = '55000';
    end if;
  end loop;
end
$postcheck$;

commit;

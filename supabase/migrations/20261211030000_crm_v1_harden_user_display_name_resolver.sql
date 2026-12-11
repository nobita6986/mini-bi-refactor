-- =============================================================================
-- CRM V1: Harden Canonical Staff Full-Name Resolver Helper
-- (append-only forward migration; never edits 20261211020000 in place)
-- =============================================================================
-- Purpose:
--   Close remaining resolution gaps in `public.crm__internal_resolve_user_display_name(uuid)`
--   so login IDs (e.g. `anhnh.td`) resolve whenever a canonical full name exists in
--   linked org-person records, recruiters, recruiter aliases, org-person codes/emails,
--   or Supabase Auth user metadata — while staying strictly fail-closed on ambiguity:
--     1. Linked `organization_persons.full_name` (active link first, then historical/ended
--        link; filters out login/code-like names before `LIMIT 1`).
--     2. Verified `direct_entry_app_user_recruiter_links` -> linked `organization_persons`
--        (via `recruiter_id`) or `recruiters.display_name` (filters out login/code-like
--        names before `LIMIT 1`).
--     3. Unambiguous lookup by normalized login/code across:
--        3a. `public.recruiters.personnel_code` (`recruitment_dimension_key`, active-first
--            distinct non-login name = 1, then all distinct non-login name = 1)
--        3b. `public.recruiter_aliases.reporting_key` (same unambiguous active-first rule)
--        3c. `public.organization_persons.employee_code` / `contact_email` (unambiguous)
--     4. Non-login-like `public.direct_entry_app_users.display_name`.
--     5. Non-login-like `auth.users.raw_user_meta_data` (`full_name` / `name` / `display_name`).
--     6. Deterministic non-null fallback.
--   All 19 CRM RPCs already call `public.crm__internal_resolve_user_display_name(uuid)`
--   directly; no public RPC signature or ACL changes.
-- =============================================================================

begin;

create or replace function public.crm__internal_resolve_user_display_name(
  p_app_user_id uuid
)
returns text
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_auth_subject uuid;
  v_user_display_name text;
  v_auth_email text;
  v_login_id text;
  v_auth_meta_name text;
  v_person_full_name text;
  v_person_code text;
  v_linked_display_name text;
  v_linked_personnel_code text;
  v_lookup_code text;
  v_candidate text;
  v_active_distinct integer;
  v_active_name text;
  v_all_distinct integer;
  v_all_name text;
begin
  if p_app_user_id is null then
    return null;
  end if;

  select u.auth_subject,
         nullif(pg_catalog.btrim(coalesce(u.display_name, '')), '')
    into v_auth_subject, v_user_display_name
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id;

  if not found then
    return null;
  end if;

  select pg_catalog.lower(
           nullif(pg_catalog.btrim(coalesce(pg_catalog.to_jsonb(au)->>'email', '')), '')
         ),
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
         coalesce(
           nullif(pg_catalog.btrim(coalesce(pg_catalog.to_jsonb(au)->'raw_user_meta_data'->>'full_name', '')), ''),
           nullif(pg_catalog.btrim(coalesce(pg_catalog.to_jsonb(au)->'raw_user_meta_data'->>'name', '')), ''),
           nullif(pg_catalog.btrim(coalesce(pg_catalog.to_jsonb(au)->'raw_user_meta_data'->>'display_name', '')), '')
         )
    into v_auth_email, v_login_id, v_auth_meta_name
    from auth.users au
   where au.id = v_auth_subject;

  -- Capture latest linked organization_persons metadata for code matching & fallback.
  select nullif(pg_catalog.btrim(coalesce(p.full_name, '')), ''),
         nullif(pg_catalog.btrim(coalesce(p.employee_code, '')), '')
    into v_person_full_name, v_person_code
    from public.organization_account_person_links l
    join public.organization_persons p
      on p.person_id = l.person_id
   where l.app_user_id = p_app_user_id
   order by (l.ended_at is null and l.started_at <= v_now) desc,
            (l.ended_at is null) desc,
            (p.status = 'ACTIVE') desc,
            l.started_at desc,
            l.link_id desc
   limit 1;

  -- Priority 1: Linked organization_persons.full_name (active link first, then
  -- historical/ended link; skip login/code-like rows before LIMIT 1).
  select nullif(pg_catalog.btrim(coalesce(p.full_name, '')), '')
    into v_candidate
    from public.organization_account_person_links l
    join public.organization_persons p
      on p.person_id = l.person_id
   where l.app_user_id = p_app_user_id
     and nullif(pg_catalog.btrim(coalesce(p.full_name, '')), '') is not null
     and not public.attendance__internal_is_login_or_code_like(
       pg_catalog.btrim(p.full_name),
       nullif(pg_catalog.btrim(coalesce(p.employee_code, '')), ''),
       v_login_id
     )
   order by (l.ended_at is null and l.started_at <= v_now) desc,
            (l.ended_at is null) desc,
            (p.status = 'ACTIVE') desc,
            l.started_at desc,
            l.link_id desc
   limit 1;

  if v_candidate is not null then
    return pg_catalog.left(v_candidate, 256);
  end if;

  -- Capture latest verified recruiter link metadata for fallback.
  select nullif(pg_catalog.btrim(coalesce(r.display_name, '')), ''),
         nullif(pg_catalog.btrim(coalesce(r.personnel_code, '')), '')
    into v_linked_display_name, v_linked_personnel_code
    from public.direct_entry_app_user_recruiter_links l
    join public.recruiters r
      on r.recruiter_id = l.recruiter_id
   where l.app_user_id = p_app_user_id
     and l.verified = true
   order by l.is_current desc,
            r.active desc,
            l.valid_from desc nulls last,
            l.link_id desc
   limit 1;

  -- Priority 2: Verified linked recruiters (prefer non-login organization_persons.full_name
  -- via recruiter_id, else non-login recruiters.display_name; skip login/code-like rows).
  select cand.resolved_name
    into v_candidate
    from public.direct_entry_app_user_recruiter_links l
    join public.recruiters r
      on r.recruiter_id = l.recruiter_id
    left join public.organization_persons p
      on p.recruiter_id = r.recruiter_id
    cross join lateral (
      select case
               when nullif(pg_catalog.btrim(coalesce(p.full_name, '')), '') is not null
                    and not public.attendance__internal_is_login_or_code_like(
                      pg_catalog.btrim(p.full_name),
                      coalesce(
                        nullif(pg_catalog.btrim(coalesce(p.employee_code, '')), ''),
                        nullif(pg_catalog.btrim(coalesce(r.personnel_code, '')), '')
                      ),
                      v_login_id
                    )
                 then pg_catalog.btrim(p.full_name)
               when nullif(pg_catalog.btrim(coalesce(r.display_name, '')), '') is not null
                    and not public.attendance__internal_is_login_or_code_like(
                      pg_catalog.btrim(r.display_name),
                      nullif(pg_catalog.btrim(coalesce(r.personnel_code, '')), ''),
                      v_login_id
                    )
                 then pg_catalog.btrim(r.display_name)
               else null
             end as resolved_name
    ) cand
   where l.app_user_id = p_app_user_id
     and l.verified = true
     and cand.resolved_name is not null
   order by l.is_current desc,
            r.active desc,
            l.valid_from desc nulls last,
            l.link_id desc
   limit 1;

  if v_candidate is not null then
    return pg_catalog.left(v_candidate, 256);
  end if;

  -- Priority 3: Unambiguous code / alias / org-person lookup.
  for v_lookup_code in
    select code_candidate
      from (
        values
          (1, public.recruitment_dimension_key(v_login_id)),
          (
            2,
            case
              when v_user_display_name is not null
                   and public.attendance__internal_is_login_or_code_like(v_user_display_name, null, null)
                then public.recruitment_dimension_key(v_user_display_name)
              else null
            end
          ),
          (3, public.recruitment_dimension_key(v_person_code))
      ) as cand(ord, code_candidate)
     where code_candidate is not null
     group by code_candidate
     order by pg_catalog.min(ord) asc
  loop
    -- 3a. recruiters.personnel_code (active unambiguous first, then all unambiguous).
    select pg_catalog.count(distinct m.resolved_name) filter (where m.active = true)::integer,
           pg_catalog.max(m.resolved_name) filter (where m.active = true),
           pg_catalog.count(distinct m.resolved_name)::integer,
           pg_catalog.max(m.resolved_name)
      into v_active_distinct, v_active_name, v_all_distinct, v_all_name
      from (
        select r.active,
               case
                 when nullif(pg_catalog.btrim(coalesce(p.full_name, '')), '') is not null
                      and not public.attendance__internal_is_login_or_code_like(
                        pg_catalog.btrim(p.full_name),
                        coalesce(
                          nullif(pg_catalog.btrim(coalesce(p.employee_code, '')), ''),
                          nullif(pg_catalog.btrim(coalesce(r.personnel_code, '')), '')
                        ),
                        v_login_id
                      )
                   then pg_catalog.btrim(p.full_name)
                 when nullif(pg_catalog.btrim(coalesce(r.display_name, '')), '') is not null
                      and not public.attendance__internal_is_login_or_code_like(
                        pg_catalog.btrim(r.display_name),
                        nullif(pg_catalog.btrim(coalesce(r.personnel_code, '')), ''),
                        v_login_id
                      )
                   then pg_catalog.btrim(r.display_name)
                 else null
               end as resolved_name
          from public.recruiters r
          left join public.organization_persons p
            on p.recruiter_id = r.recruiter_id
         where r.personnel_code is not null
           and (
             public.recruitment_dimension_key(r.personnel_code) = v_lookup_code
             or pg_catalog.lower(pg_catalog.btrim(r.personnel_code)) = v_lookup_code
           )
      ) m
     where m.resolved_name is not null;

    if v_active_distinct = 1 and v_active_name is not null then
      return pg_catalog.left(v_active_name, 256);
    elsif v_active_distinct = 0 and v_all_distinct = 1 and v_all_name is not null then
      return pg_catalog.left(v_all_name, 256);
    end if;

    -- 3b. recruiter_aliases.reporting_key (active unambiguous first, then all unambiguous).
    select pg_catalog.count(distinct m.resolved_name) filter (where m.active = true)::integer,
           pg_catalog.max(m.resolved_name) filter (where m.active = true),
           pg_catalog.count(distinct m.resolved_name)::integer,
           pg_catalog.max(m.resolved_name)
      into v_active_distinct, v_active_name, v_all_distinct, v_all_name
      from (
        select r.active,
               case
                 when nullif(pg_catalog.btrim(coalesce(p.full_name, '')), '') is not null
                      and not public.attendance__internal_is_login_or_code_like(
                        pg_catalog.btrim(p.full_name),
                        coalesce(
                          nullif(pg_catalog.btrim(coalesce(p.employee_code, '')), ''),
                          nullif(pg_catalog.btrim(coalesce(r.personnel_code, '')), '')
                        ),
                        v_login_id
                      )
                   then pg_catalog.btrim(p.full_name)
                 when nullif(pg_catalog.btrim(coalesce(r.display_name, '')), '') is not null
                      and not public.attendance__internal_is_login_or_code_like(
                        pg_catalog.btrim(r.display_name),
                        nullif(pg_catalog.btrim(coalesce(r.personnel_code, '')), ''),
                        v_login_id
                      )
                   then pg_catalog.btrim(r.display_name)
                 else null
               end as resolved_name
          from public.recruiter_aliases a
          join public.recruiters r
            on r.recruiter_id = a.recruiter_id
          left join public.organization_persons p
            on p.recruiter_id = r.recruiter_id
         where a.reporting_key is not null
           and (
             public.recruitment_dimension_key(a.reporting_key) = v_lookup_code
             or pg_catalog.lower(pg_catalog.btrim(a.reporting_key)) = v_lookup_code
           )
      ) m
     where m.resolved_name is not null;

    if v_active_distinct = 1 and v_active_name is not null then
      return pg_catalog.left(v_active_name, 256);
    elsif v_active_distinct = 0 and v_all_distinct = 1 and v_all_name is not null then
      return pg_catalog.left(v_all_name, 256);
    end if;

    -- 3c. organization_persons.employee_code (unlinked person with matching code).
    select pg_catalog.count(distinct m.resolved_name) filter (where m.is_active)::integer,
           pg_catalog.max(m.resolved_name) filter (where m.is_active),
           pg_catalog.count(distinct m.resolved_name)::integer,
           pg_catalog.max(m.resolved_name)
      into v_active_distinct, v_active_name, v_all_distinct, v_all_name
      from (
        select (p.status = 'ACTIVE') as is_active,
               pg_catalog.btrim(p.full_name) as resolved_name
          from public.organization_persons p
         where p.employee_code is not null
           and (
             public.recruitment_dimension_key(p.employee_code) = v_lookup_code
             or pg_catalog.lower(pg_catalog.btrim(p.employee_code)) = v_lookup_code
           )
           and nullif(pg_catalog.btrim(coalesce(p.full_name, '')), '') is not null
           and not public.attendance__internal_is_login_or_code_like(
             pg_catalog.btrim(p.full_name),
             nullif(pg_catalog.btrim(coalesce(p.employee_code, '')), ''),
             v_login_id
           )
      ) m;

    if v_active_distinct = 1 and v_active_name is not null then
      return pg_catalog.left(v_active_name, 256);
    elsif v_active_distinct = 0 and v_all_distinct = 1 and v_all_name is not null then
      return pg_catalog.left(v_all_name, 256);
    end if;
  end loop;

  -- 3d. organization_persons.contact_email unambiguous match against auth email.
  if v_auth_email is not null then
    select pg_catalog.count(distinct m.resolved_name) filter (where m.is_active)::integer,
           pg_catalog.max(m.resolved_name) filter (where m.is_active),
           pg_catalog.count(distinct m.resolved_name)::integer,
           pg_catalog.max(m.resolved_name)
      into v_active_distinct, v_active_name, v_all_distinct, v_all_name
      from (
        select (p.status = 'ACTIVE') as is_active,
               pg_catalog.btrim(p.full_name) as resolved_name
          from public.organization_persons p
         where p.contact_email is not null
           and pg_catalog.lower(pg_catalog.btrim(p.contact_email)) = v_auth_email
           and nullif(pg_catalog.btrim(coalesce(p.full_name, '')), '') is not null
           and not public.attendance__internal_is_login_or_code_like(
             pg_catalog.btrim(p.full_name),
             nullif(pg_catalog.btrim(coalesce(p.employee_code, '')), ''),
             v_login_id
           )
      ) m;

    if v_active_distinct = 1 and v_active_name is not null then
      return pg_catalog.left(v_active_name, 256);
    elsif v_active_distinct = 0 and v_all_distinct = 1 and v_all_name is not null then
      return pg_catalog.left(v_all_name, 256);
    end if;
  end if;

  -- Priority 4: Non-login-like direct_entry_app_users.display_name.
  if v_user_display_name is not null
     and not public.attendance__internal_is_login_or_code_like(
       v_user_display_name,
       coalesce(v_person_code, v_linked_personnel_code),
       v_login_id
     ) then
    return pg_catalog.left(v_user_display_name, 256);
  end if;

  -- Priority 5: Non-login-like auth.users.raw_user_meta_data full_name / name / display_name.
  if v_auth_meta_name is not null
     and not public.attendance__internal_is_login_or_code_like(
       v_auth_meta_name,
       coalesce(v_person_code, v_linked_personnel_code),
       v_login_id
     ) then
    return pg_catalog.left(v_auth_meta_name, 256);
  end if;

  -- Fallback: preserve a deterministic non-null label when no full name exists anywhere.
  return pg_catalog.left(
    coalesce(v_user_display_name, v_person_full_name, v_linked_display_name, v_auth_meta_name, v_login_id),
    256
  );
end;
$function$;

revoke all on function public.crm__internal_resolve_user_display_name(uuid)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- Fail-closed postcheck: owner alignment, zero overloads, strict ACLs
-- =============================================================================
do $postcheck$
declare
  v_target_owner name;
  v_target_owner_oid oid;
  v_can_set_owner boolean := false;
  v_oid oid;
  v_overload_count integer := 0;
  v_public_crm_count integer := 0;
  v_rec record;
begin
  select c.relowner, r.rolname
    into v_target_owner_oid, v_target_owner
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where n.nspname = 'public'
     and c.relname = 'crm_contacts';

  if v_target_owner_oid is null then
    raise exception 'CRM V1 resolver harden postcheck failed: public.crm_contacts missing'
      using errcode = '55000';
  end if;

  select pg_catalog.pg_has_role(current_user, v_target_owner_oid, 'MEMBER')
         or exists (
           select 1
             from pg_catalog.pg_roles r
            where r.rolname = current_user
              and r.rolsuper
         )
    into v_can_set_owner;

  select pg_catalog.count(*)::integer
    into v_overload_count
    from (
      select p.proname
        from pg_catalog.pg_proc p
        join pg_catalog.pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public'
         and p.proname like 'crm\_%' escape '\'
       group by p.proname
      having pg_catalog.count(*) > 1
    ) dup;

  if v_overload_count <> 0 then
    raise exception 'CRM V1 resolver harden postcheck failed: % overloaded crm_* function(s)', v_overload_count
      using errcode = '55000';
  end if;

  select pg_catalog.count(*)::integer
    into v_public_crm_count
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname like 'crm\_%' escape '\'
     and p.proname not like 'crm\_\_internal\_%' escape '\';

  if v_public_crm_count <> 56 then
    raise exception 'CRM V1 resolver harden postcheck failed: expected 56 public crm_* RPCs, found %', v_public_crm_count
      using errcode = '55000';
  end if;

  v_oid := pg_catalog.to_regprocedure('public.crm__internal_resolve_user_display_name(uuid)');
  if v_oid is null then
    raise exception 'CRM V1 resolver harden postcheck failed: missing crm__internal_resolve_user_display_name(uuid)'
      using errcode = '55000';
  end if;

  select p.oid, p.oid::pg_catalog.regprocedure::text as sig, p.proowner, p.prosecdef, p.provolatile, p.proconfig, p.proacl
    into v_rec
    from pg_catalog.pg_proc p
   where p.oid = v_oid;

  if v_can_set_owner and v_rec.proowner is distinct from v_target_owner_oid then
    execute pg_catalog.format('alter function %s owner to %I', v_rec.sig, v_target_owner);
    select p.oid, p.oid::pg_catalog.regprocedure::text as sig, p.proowner, p.prosecdef, p.provolatile, p.proconfig, p.proacl
      into v_rec
      from pg_catalog.pg_proc p
     where p.oid = v_oid;
  end if;

  if v_can_set_owner and v_rec.proowner is distinct from v_target_owner_oid then
    raise exception 'CRM V1 resolver harden postcheck failed: owner mismatch on %', v_rec.sig
      using errcode = '55000';
  end if;

  if not coalesce(v_rec.prosecdef, false)
     or v_rec.provolatile <> 's'
     or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[]))) then
    raise exception 'CRM V1 resolver harden postcheck failed: SECURITY DEFINER / STABLE / search_path invalid on %', v_rec.sig
      using errcode = '55000';
  end if;

  if pg_catalog.has_function_privilege('service_role', v_rec.oid, 'EXECUTE')
     or pg_catalog.has_function_privilege('public', v_rec.oid, 'EXECUTE')
     or pg_catalog.has_function_privilege('anon', v_rec.oid, 'EXECUTE')
     or pg_catalog.has_function_privilege('authenticated', v_rec.oid, 'EXECUTE')
     or exists (
       select 1
         from pg_catalog.aclexplode(coalesce(v_rec.proacl, pg_catalog.acldefault('f', v_rec.proowner))) a
        where a.grantee = 0 and a.privilege_type = 'EXECUTE'
     ) then
    raise exception 'CRM V1 resolver harden postcheck failed: % must have zero EXECUTE grants', v_rec.sig
      using errcode = '55000';
  end if;
end
$postcheck$;

commit;

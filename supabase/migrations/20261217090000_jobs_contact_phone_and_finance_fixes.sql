-- =============================================================================
-- Migration #362: 20261217090000_jobs_contact_phone_and_finance_fixes.sql
-- Purpose:
--   1. Recruitment post contact phone resolution (active poster -> active QLDA
--      -> stored manager_phone for active/null poster, or fail-closed hotline
--      for inactive poster / invalid phone) for internal projection (zero new
--      keys) and opt-in public portal endpoints.
--   2. Partner vendor finance overview (9-arg, retiring 4-arg): accounting
--      period window metrics (opening, period_payable, period_paid, closing),
--      as-of shared advance, and nonzero-balance-first default ordering.
--   3. Vendor finance list RPC (20-arg): compute company_summary and
--      non_project_rollup from filtered_partners / filtered_projects so the KPI
--      cards reflect active search, status, balance, and overdue filters.
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Recruitment Post Contact Resolution & Opt-In Public Portal
-- =============================================================================

create or replace function public.recruitment_post__internal_resolve_contact(
  p_brief public.recruitment_project_briefs
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_today date := public.direct_entry_authorization_date();
  v_poster record;
  v_poster_active boolean := false;
  v_poster_name text := null;
  v_poster_phone text := null;
  v_qlda record;
  v_first_qlda_name text := null;
  v_brief_phone text := null;
  v_brief_name text := null;
  v_qlda_name text := null;
begin
  if p_brief.created_by_app_user_id is not null then
    select u.app_user_id,
           u.enabled,
           nullif(pg_catalog.btrim(pg_catalog.regexp_replace(coalesce(u.display_name, ''), '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]', '', 'g')), '') as user_display_name,
           opl_p.person_id,
           opl_p.status as person_status,
           opl_p.deactivated_at as person_deactivated_at,
           nullif(pg_catalog.btrim(pg_catalog.regexp_replace(coalesce(opl_p.full_name, ''), '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]', '', 'g')), '') as person_full_name
      into v_poster
      from public.direct_entry_app_users u
      left join lateral (
        select op.person_id, op.status, op.deactivated_at, op.full_name
          from public.organization_account_person_links opl
          join public.organization_persons op
            on op.person_id = opl.person_id
         where opl.app_user_id = u.app_user_id
           and opl.ended_at is null
         order by opl.started_at desc, opl.link_id desc
         limit 1
      ) opl_p on true
     where u.app_user_id = p_brief.created_by_app_user_id;

    if found then
      v_poster_active := (
        v_poster.app_user_id is not null
        and v_poster.enabled = true
        and (
          v_poster.person_id is null
          or (v_poster.person_status = 'ACTIVE' and v_poster.person_deactivated_at is null)
        )
      );
      v_poster_name := nullif(
        pg_catalog.btrim(pg_catalog.left(coalesce(v_poster.person_full_name, v_poster.user_display_name, ''), 160)),
        ''
      );
    end if;

    if v_poster_active then
      v_poster_phone := nullif(pg_catalog.btrim(coalesce(public.recruitment_post__internal_actor_phone(p_brief.created_by_app_user_id), '')), '');
      if v_poster_phone is not null
         and pg_catalog.char_length(v_poster_phone) between 6 and 32
         and v_poster_phone !~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
         and v_poster_phone ~ '^\+?[0-9(). -]{6,32}$'
         and pg_catalog.char_length(pg_catalog.regexp_replace(v_poster_phone, '[^0-9]', '', 'g')) between 6 and 15 then
        return pg_catalog.jsonb_build_object(
          'contact_phone', v_poster_phone,
          'contact_name', v_poster_name,
          'contact_role', 'POSTER'
        );
      end if;
    end if;
  end if;

  -- Priority 2: Active current QLDA assigned to the project (deterministic order)
  for v_qlda in
    select coalesce(
             nullif(pg_catalog.btrim(pg_catalog.regexp_replace(coalesce(
               case when op_u.person_id is not null then op_u.full_name else op_r.full_name end,
               ''
             ), '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]', '', 'g')), ''),
             nullif(pg_catalog.btrim(pg_catalog.regexp_replace(coalesce(u.display_name, ''), '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]', '', 'g')), '')
           ) as qlda_name,
           nullif(pg_catalog.btrim(coalesce(
             case when op_u.person_id is not null then op_u.phone else op_r.phone end,
             ''
           )), '') as qlda_phone
      from public.direct_entry_project_manager_assignments a
      join public.recruiters r
        on r.recruiter_id = a.manager_recruiter_id
       and r.active = true
      left join public.direct_entry_app_user_recruiter_links l
        on l.recruiter_id = a.manager_recruiter_id
       and l.verified = true
       and l.is_current = true
      left join public.direct_entry_app_users u
        on u.app_user_id = l.app_user_id
      left join lateral (
        select op.person_id, op.status, op.deactivated_at, op.full_name, op.phone
          from public.organization_account_person_links opl
          join public.organization_persons op
            on op.person_id = opl.person_id
         where opl.app_user_id = u.app_user_id
           and opl.ended_at is null
         order by opl.started_at desc, opl.link_id desc
         limit 1
      ) op_u on true
      left join public.organization_persons op_r
        on op_r.recruiter_id = a.manager_recruiter_id
     where a.project_id = p_brief.project_id
       and a.is_current = true
       and a.revoked_at is null
       and a.valid_from <= v_today
       and (a.valid_to is null or (a.valid_to > a.valid_from and v_today < a.valid_to))
       and (
         (u.app_user_id is not null and u.enabled = true)
         or (
           u.app_user_id is null
           and op_r.person_id is not null
           and not exists (
             select 1
               from public.direct_entry_app_users u2
              where u2.enabled = false
                and u2.app_user_id = (
                  select l2.app_user_id
                    from public.direct_entry_app_user_recruiter_links l2
                   where l2.recruiter_id = a.manager_recruiter_id
                     and l2.verified = true
                   order by l2.valid_from desc, l2.created_at desc, l2.link_id desc
                   limit 1
                )
           )
         )
       )
       and (
         (op_u.person_id is not null and op_u.status = 'ACTIVE' and op_u.deactivated_at is null)
         or (op_u.person_id is null and op_r.person_id is not null and op_r.status = 'ACTIVE' and op_r.deactivated_at is null)
       )
     order by a.valid_from asc,
              a.created_at asc,
              a.assignment_id asc,
              l.valid_from desc nulls last,
              l.link_id asc nulls last
  loop
    v_qlda_name := nullif(pg_catalog.btrim(pg_catalog.left(coalesce(v_qlda.qlda_name, ''), 160)), '');
    if v_first_qlda_name is null and v_qlda_name is not null then
      v_first_qlda_name := v_qlda_name;
    end if;

    if v_qlda.qlda_phone is not null
       and pg_catalog.char_length(v_qlda.qlda_phone) between 6 and 32
       and v_qlda.qlda_phone !~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
       and v_qlda.qlda_phone ~ '^\+?[0-9(). -]{6,32}$'
       and pg_catalog.char_length(pg_catalog.regexp_replace(v_qlda.qlda_phone, '[^0-9]', '', 'g')) between 6 and 15 then
      return pg_catalog.jsonb_build_object(
        'contact_phone', v_qlda.qlda_phone,
        'contact_name', v_qlda_name,
        'contact_role', 'PROJECT_MANAGER'
      );
    end if;
  end loop;

  -- Priority 3: Fail closed to hotline whenever a non-null poster is missing/inactive/disabled
  if p_brief.created_by_app_user_id is not null and not v_poster_active then
    return pg_catalog.jsonb_build_object(
      'contact_phone', '0366 060 116',
      'contact_name', 'Hotline HRPartner',
      'contact_role', 'CONTACT'
    );
  end if;

  v_brief_phone := nullif(pg_catalog.btrim(coalesce(p_brief.manager_phone, '')), '');
  if v_brief_phone is null
     or pg_catalog.char_length(v_brief_phone) not between 6 and 32
     or v_brief_phone ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
     or v_brief_phone !~ '^\+?[0-9(). -]{6,32}$'
     or pg_catalog.char_length(pg_catalog.regexp_replace(v_brief_phone, '[^0-9]', '', 'g')) not between 6 and 15 then
    return pg_catalog.jsonb_build_object(
      'contact_phone', '0366 060 116',
      'contact_name', 'Hotline HRPartner',
      'contact_role', 'CONTACT'
    );
  end if;

  v_brief_name := nullif(
    pg_catalog.btrim(pg_catalog.left(
      pg_catalog.btrim(pg_catalog.regexp_replace(coalesce(p_brief.manager_name, ''), '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]', '', 'g')),
      160
    )),
    ''
  );

  return pg_catalog.jsonb_build_object(
    'contact_phone', v_brief_phone,
    'contact_name', case
      when v_poster_active then coalesce(v_brief_name, v_poster_name)
      else coalesce(v_first_qlda_name, v_brief_name)
    end,
    'contact_role', 'CONTACT'
  );
end;
$function$;

revoke all on function public.recruitment_post__internal_resolve_contact(public.recruitment_project_briefs)
  from public, anon, authenticated, service_role;

create or replace function public.recruitment_post__internal_projection(
  p_brief public.recruitment_project_briefs,
  p_actor_app_user_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_project_name text;
  v_park record;
  v_labor_types jsonb;
  v_can_mutate boolean;
  v_contact jsonb;
begin
  select p.display_name
    into v_project_name
    from public.direct_entry_projects p
   where p.project_id = p_brief.project_id;

  select ip.industrial_park_id,
         ip.industrial_park_code,
         ip.display_name as park_display_name,
         (ip.active and prov.active) as park_active,
         prov.province_id,
         prov.province_code,
         prov.display_name as province_display_name
    into v_park
    from public.industrial_parks ip
    join public.administrative_provinces prov
      on prov.province_id = ip.province_id
   where ip.industrial_park_id = p_brief.industrial_park_id;

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'labor_type_key', lt.labor_type_key,
               'display_name', lt.display_name
             )
             order by lt.sort_order asc, lt.labor_type_key asc
           ),
           '[]'::jsonb
         )
    into v_labor_types
    from public.recruitment_project_brief_labor_types blt
    join public.direct_entry_labor_types lt
      on lt.labor_type_key = blt.labor_type_key
   where blt.brief_id = p_brief.brief_id;

  v_contact := public.recruitment_post__internal_resolve_contact(p_brief);

  v_can_mutate := (
    p_brief.status = 'PUBLISHED'
    and p_actor_app_user_id is not null
    and (
      p_brief.created_by_app_user_id = p_actor_app_user_id
      or public.recruitment_post__internal_actor_is_full_admin_or_bod(p_actor_app_user_id)
    )
  );

  return pg_catalog.jsonb_build_object(
    'brief_id', p_brief.brief_id,
    'version', p_brief.version,
    'status', p_brief.status,
    'project', pg_catalog.jsonb_build_object(
      'project_id', p_brief.project_id,
      'display_name', coalesce(v_project_name, p_brief.project_id)
    ),
    'industrial_park', pg_catalog.jsonb_build_object(
      'industrial_park_id', v_park.industrial_park_id,
      'industrial_park_code', v_park.industrial_park_code,
      'display_name', v_park.park_display_name,
      'active', v_park.park_active
    ),
    'province', pg_catalog.jsonb_build_object(
      'province_id', v_park.province_id,
      'province_code', v_park.province_code,
      'display_name', v_park.province_display_name
    ),
    'published_at', pg_catalog.to_char(p_brief.published_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'updated_at', pg_catalog.to_char(p_brief.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'withdrawn_at', case
      when p_brief.withdrawn_at is null then null
      else pg_catalog.to_char(p_brief.withdrawn_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
    end,
    'created_by_display_name', public.recruitment_post__internal_actor_label(p_brief.created_by_app_user_id),
    'updated_by_display_name', public.recruitment_post__internal_actor_label(p_brief.updated_by_app_user_id),
    'withdrawn_by_display_name', case
      when p_brief.withdrawn_by_app_user_id is null then null
      else public.recruitment_post__internal_actor_label(p_brief.withdrawn_by_app_user_id)
    end,
    'general', pg_catalog.jsonb_build_object(
      'customer_name', p_brief.customer_name,
      'investment_origin', p_brief.investment_origin,
      'manufacturing_industry', p_brief.manufacturing_industry,
      'job_description', p_brief.job_description,
      'environment_types', pg_catalog.to_jsonb(p_brief.environment_types),
      'work_postures', pg_catalog.to_jsonb(p_brief.work_postures),
      'shift_pattern', p_brief.shift_pattern,
      'shift_details', p_brief.shift_details,
      'manager_name', case
        when (
          v_contact->>'contact_role' = 'PROJECT_MANAGER'
          or (
            v_contact->>'contact_phone' = '0366 060 116'
            and v_contact->>'contact_name' = 'Hotline HRPartner'
          )
        )
        and nullif(v_contact->>'contact_name', '') is not null
          then v_contact->>'contact_name'
        else p_brief.manager_name
      end,
      'manager_phone', coalesce(nullif(v_contact->>'contact_phone', ''), p_brief.manager_phone),
      'labor_types', v_labor_types,
      'supply_schedule_text', p_brief.supply_schedule_text,
      'expected_headcount', p_brief.expected_headcount
    ),
    'candidate', pg_catalog.jsonb_build_object(
      'age_min', p_brief.age_min,
      'age_max', p_brief.age_max,
      'gender_requirement', p_brief.gender_requirement,
      'education_requirement', p_brief.education_requirement,
      'experience_required', p_brief.experience_required,
      'experience_details', p_brief.experience_details,
      'accept_former_customer_workers', p_brief.accept_former_customer_workers,
      'entry_assessment_text', p_brief.entry_assessment_text,
      'other_requirements_text', p_brief.other_requirements_text
    ),
    'compensation', pg_catalog.jsonb_build_object(
      'base_salary_vnd', p_brief.base_salary_vnd::text,
      'base_salary_conditions', p_brief.base_salary_conditions,
      'attendance_bonus_vnd', p_brief.attendance_bonus_vnd::text,
      'attendance_bonus_conditions', p_brief.attendance_bonus_conditions,
      'living_allowance_vnd', p_brief.living_allowance_vnd::text,
      'living_allowance_conditions', p_brief.living_allowance_conditions,
      'seniority_allowance_vnd', p_brief.seniority_allowance_vnd::text,
      'seniority_allowance_conditions', p_brief.seniority_allowance_conditions,
      'eyesight_allowance_vnd', p_brief.eyesight_allowance_vnd::text,
      'eyesight_allowance_conditions', p_brief.eyesight_allowance_conditions,
      'other_allowance_text', p_brief.other_allowance_text,
      'average_income_min_vnd', p_brief.average_income_min_vnd::text,
      'average_income_max_vnd', p_brief.average_income_max_vnd::text,
      'salary_payment_schedule', p_brief.salary_payment_schedule,
      'salary_advance_available', p_brief.salary_advance_available,
      'salary_advance_amount_vnd', p_brief.salary_advance_amount_vnd::text,
      'salary_advance_schedule', p_brief.salary_advance_schedule,
      'weekly_salary_available', p_brief.weekly_salary_available,
      'weekly_salary_payment_schedule', p_brief.weekly_salary_payment_schedule,
      'day_shift_8h_vnd', p_brief.day_shift_8h_vnd::text,
      'day_shift_11h_vnd', p_brief.day_shift_11h_vnd::text,
      'night_shift_8h_vnd', p_brief.night_shift_8h_vnd::text,
      'night_shift_11h_vnd', p_brief.night_shift_11h_vnd::text,
      'sunday_day_11h_vnd', p_brief.sunday_day_11h_vnd::text,
      'sunday_night_11h_vnd', p_brief.sunday_night_11h_vnd::text,
      'holiday_day_11h_vnd', p_brief.holiday_day_11h_vnd::text,
      'holiday_night_11h_vnd', p_brief.holiday_night_11h_vnd::text,
      'ppe_provided', p_brief.ppe_provided,
      'ppe_details', p_brief.ppe_details,
      'other_benefits', p_brief.other_benefits
    ),
    'documents', pg_catalog.jsonb_build_object(
      'require_original_cccd_and_copy', p_brief.require_original_cccd_and_copy,
      'require_certified_resume', p_brief.require_certified_resume,
      'require_health_certificate_within_6_months', p_brief.require_health_certificate_within_6_months,
      'require_photo_3x4', p_brief.require_photo_3x4,
      'require_degree_or_certificate', p_brief.require_degree_or_certificate,
      'require_social_insurance_book', p_brief.require_social_insurance_book,
      'require_other_documents', p_brief.require_other_documents,
      'other_documents_text', p_brief.other_documents_text
    ),
    'allowed_actions', pg_catalog.jsonb_build_object(
      'can_edit', v_can_mutate,
      'can_withdraw', v_can_mutate
    )
  );
end;
$function$;

revoke all on function public.recruitment_post__internal_projection(public.recruitment_project_briefs, uuid)
  from public, anon, authenticated, service_role;

create or replace function public.recruitment_post__internal_portal_item(
  p_brief_id uuid,
  p_include_contact boolean
)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select pg_catalog.jsonb_build_object(
          'id', b.brief_id,
          'brief_id', b.brief_id,
          'version', b.version,
          'published_at', pg_catalog.to_char(b.published_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
          'updated_at', pg_catalog.to_char(b.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
          'location', pg_catalog.jsonb_build_object(
            'province_code', prov.province_code,
            'province_name', prov.display_name,
            'industrial_park_code', ip.industrial_park_code,
            'industrial_park_name', ip.display_name
          ),
          'general', pg_catalog.jsonb_build_object(
            'customer_name', b.customer_name,
            'investment_origin', b.investment_origin,
            'manufacturing_industry', b.manufacturing_industry,
            'job_description', b.job_description,
            'environment_types', pg_catalog.to_jsonb(b.environment_types),
            'work_postures', pg_catalog.to_jsonb(b.work_postures),
            'shift_pattern', b.shift_pattern,
            'shift_details', b.shift_details,
            'labor_types', coalesce(lt_agg.labor_types, '[]'::jsonb),
            'supply_schedule_text', b.supply_schedule_text,
            'expected_headcount', b.expected_headcount
          ),
          'candidate', pg_catalog.jsonb_build_object(
            'age_min', b.age_min,
            'age_max', b.age_max,
            'gender_requirement', b.gender_requirement,
            'gender_label', case b.gender_requirement
              when 'ANY' then 'Nam/Nữ'
              when 'MALE' then 'Nam'
              when 'FEMALE' then 'Nữ'
            end,
            'education_requirement', b.education_requirement,
            'experience_required', b.experience_required,
            'experience_details', b.experience_details,
            'accept_former_customer_workers', b.accept_former_customer_workers,
            'entry_assessment_text', b.entry_assessment_text,
            'other_requirements_text', b.other_requirements_text
          ),
          'compensation', pg_catalog.jsonb_build_object(
            'base_salary_vnd', b.base_salary_vnd::text,
            'base_salary_conditions', b.base_salary_conditions,
            'attendance_bonus_vnd', b.attendance_bonus_vnd::text,
            'attendance_bonus_conditions', b.attendance_bonus_conditions,
            'living_allowance_vnd', b.living_allowance_vnd::text,
            'living_allowance_conditions', b.living_allowance_conditions,
            'seniority_allowance_vnd', b.seniority_allowance_vnd::text,
            'seniority_allowance_conditions', b.seniority_allowance_conditions,
            'eyesight_allowance_vnd', b.eyesight_allowance_vnd::text,
            'eyesight_allowance_conditions', b.eyesight_allowance_conditions,
            'other_allowance_text', b.other_allowance_text,
            'average_income_min_vnd', b.average_income_min_vnd::text,
            'average_income_max_vnd', b.average_income_max_vnd::text,
            'salary_payment_schedule', b.salary_payment_schedule,
            'salary_advance_available', b.salary_advance_available,
            'salary_advance_amount_vnd', b.salary_advance_amount_vnd::text,
            'salary_advance_schedule', b.salary_advance_schedule,
            'weekly_salary_available', b.weekly_salary_available,
            'weekly_salary_payment_schedule', b.weekly_salary_payment_schedule,
            'day_shift_8h_vnd', b.day_shift_8h_vnd::text,
            'day_shift_11h_vnd', b.day_shift_11h_vnd::text,
            'night_shift_8h_vnd', b.night_shift_8h_vnd::text,
            'night_shift_11h_vnd', b.night_shift_11h_vnd::text,
            'sunday_day_11h_vnd', b.sunday_day_11h_vnd::text,
            'sunday_night_11h_vnd', b.sunday_night_11h_vnd::text,
            'holiday_day_11h_vnd', b.holiday_day_11h_vnd::text,
            'holiday_night_11h_vnd', b.holiday_night_11h_vnd::text,
            'ppe_provided', b.ppe_provided,
            'ppe_details', b.ppe_details,
            'other_benefits', b.other_benefits
          ),
          'documents', pg_catalog.jsonb_build_object(
            'require_original_cccd_and_copy', b.require_original_cccd_and_copy,
            'require_certified_resume', b.require_certified_resume,
            'require_health_certificate_within_6_months', b.require_health_certificate_within_6_months,
            'require_photo_3x4', b.require_photo_3x4,
            'require_degree_or_certificate', b.require_degree_or_certificate,
            'require_social_insurance_book', b.require_social_insurance_book,
            'require_other_documents', b.require_other_documents,
            'other_documents_text', b.other_documents_text
          )
        ) || jsonb_build_object('public_slug', s.alias_slug)
        || case when coalesce(p_include_contact, false) then public.recruitment_post__internal_resolve_contact(b) else '{}'::jsonb end
  from public.recruitment_project_briefs b
  join public.industrial_parks ip
    on ip.industrial_park_id = b.industrial_park_id
  join public.administrative_provinces prov
    on prov.province_id = ip.province_id
  left join lateral (
    select pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'labor_type_key', lt.labor_type_key,
               'display_name', lt.display_name
             )
             order by lt.sort_order asc, lt.labor_type_key asc
           ) as labor_types
      from public.recruitment_project_brief_labor_types blt
      join public.direct_entry_labor_types lt
        on lt.labor_type_key = blt.labor_type_key
     where blt.brief_id = b.brief_id
  ) lt_agg on true
  join public.recruitment_project_brief_slug_aliases s on s.brief_id=b.brief_id and s.is_canonical
  where b.status='PUBLISHED' and b.brief_id=p_brief_id
$$;

revoke all on function public.recruitment_post__internal_portal_item(uuid, boolean)
  from public, anon, authenticated, service_role;

create or replace function public.recruitment_post_portal_item(p_brief_id uuid)
returns jsonb
language sql
stable
set search_path = pg_catalog, public
as $$
  select public.recruitment_post__internal_portal_item(p_brief_id, false)
$$;

revoke all on function public.recruitment_post_portal_item(uuid)
  from public, anon, authenticated, service_role;

create or replace function public.recruitment_post_public_portal_list_v1(p_filters jsonb)
returns jsonb language sql stable security definer set search_path = pg_catalog, public as $$
  with settings as (
    select (p_filters->>'page')::integer as page, (p_filters->>'page_size')::integer as size
  ), published as materialized (
    select b.brief_id,b.updated_at,b.published_at,b.customer_name,b.job_description,b.shift_pattern,b.gender_requirement,b.salary_advance_available,
      ip.industrial_park_code,ip.display_name as park,pr.province_code,pr.display_name as province
    from public.recruitment_project_briefs b join public.industrial_parks ip using(industrial_park_id)
    join public.administrative_provinces pr on pr.province_id=ip.province_id where b.status='PUBLISHED'
  ), filtered as materialized (
    select * from published p
    where (p_filters->>'q' is null or exists(select 1 from unnest(array[p.customer_name,p.job_description,p.park,p.province]) t where strpos(lower(t),lower(p_filters->>'q'))>0))
      and (p_filters->>'province_code' is null or p.province_code=p_filters->>'province_code')
      and (p_filters->>'industrial_park_code' is null or p.industrial_park_code=p_filters->>'industrial_park_code')
      and (p_filters->>'labor_type_key' is null or exists(select 1 from public.recruitment_project_brief_labor_types lt where lt.brief_id=p.brief_id and lt.labor_type_key=p_filters->>'labor_type_key'))
      and (p_filters->>'shift_pattern' is null or p.shift_pattern=p_filters->>'shift_pattern')
      and (p_filters->>'gender_requirement' is null or p.gender_requirement=p_filters->>'gender_requirement')
      and (p_filters->>'salary_advance_available' is null or p.salary_advance_available = (p_filters->>'salary_advance_available')::boolean)
  ), page_items as (
    select brief_id,case when p_filters->>'sort'='published_desc' then published_at else updated_at end as stamp from filtered
    order by stamp desc,brief_id desc limit (select least(greatest(size,1),50) from settings) offset (select (page::bigint-1)*size from settings)
  ), counts as (select count(*) as total from filtered),
  provinces as (select province_code,province as display_name,count(*) as job_count from published group by 1,2),
  parks as (select industrial_park_code,park as display_name,province_code,count(*) as job_count from published group by 1,2,3),
  labor as (select l.labor_type_key,l.display_name,count(*) as job_count from published p join public.recruitment_project_brief_labor_types x using(brief_id) join public.direct_entry_labor_types l using(labor_type_key) group by 1,2)
  select jsonb_build_object('items',coalesce((select jsonb_agg(public.recruitment_post__internal_portal_item(brief_id, coalesce(p_filters->>'include_contact' = 'true', false)) order by stamp desc,brief_id desc) from page_items),'[]'),
    'pagination',jsonb_build_object('page',page,'page_size',size,'total_count',total,'total_pages',(total+size-1)/size),
    'facets',jsonb_build_object('total_published_count',(select count(*) from published),
      'provinces',coalesce((select jsonb_agg(to_jsonb(provinces)) from provinces),'[]'),
      'industrial_parks',coalesce((select jsonb_agg(to_jsonb(parks)) from parks),'[]'),
      'labor_types',coalesce((select jsonb_agg(to_jsonb(labor)) from labor),'[]'))) from settings,counts
$$;

revoke all on function public.recruitment_post_public_portal_list_v1(jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.recruitment_post_public_portal_list_v1(jsonb)
  to service_role;

create or replace function public.recruitment_post_public_portal_get_v2(
  p_slug_or_code text,
  p_include_contact boolean default false
)
returns jsonb language sql stable security definer set search_path = pg_catalog, public as $$
  with input as (select lower(trim(p_slug_or_code)) k), target as (
    select b.brief_id,b.industrial_park_id,s.alias_slug as canonical from input i
    join public.recruitment_project_briefs b on b.brief_id=coalesce(
      (select brief_id from public.recruitment_project_brief_slug_aliases where alias_slug=i.k),
      case when i.k ~ '^(bi-)?[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' then regexp_replace(i.k,'^bi-','')::uuid end)
    join public.recruitment_project_brief_slug_aliases s on s.brief_id=b.brief_id and s.is_canonical
    where b.status='PUBLISHED'
  ) select jsonb_build_object('match_status',case when t.canonical=(select k from input) then 'FOUND_CANONICAL' else 'FOUND_ALIAS' end,
    'canonical_slug',t.canonical,'item',public.recruitment_post__internal_portal_item(t.brief_id, coalesce(p_include_contact, false)),
    'related_items',coalesce((select jsonb_agg(public.recruitment_post__internal_portal_item(r.brief_id, coalesce(p_include_contact, false)) order by r.updated_at desc,r.brief_id desc)
      from (select brief_id,updated_at from public.recruitment_project_briefs b where b.status='PUBLISHED'
        and b.brief_id<>t.brief_id and b.industrial_park_id=t.industrial_park_id order by updated_at desc,brief_id desc limit 3) r),'[]'))
    from target t
$$;

revoke all on function public.recruitment_post_public_portal_get_v2(text, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.recruitment_post_public_portal_get_v2(text, boolean)
  to service_role;

-- =============================================================================
-- SECTION 2: Partner Vendor Finance Overview (Period Metrics & Sorting)
-- =============================================================================
revoke all on function public.partner_vendor_finance_overview(uuid, uuid, text, text)
  from public, anon, authenticated, service_role;

drop function if exists public.partner_vendor_finance_overview(uuid, uuid, text, text);

create or replace function public.partner_vendor_finance_overview(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_project_id text default null,
  p_contract_type text default 'all',
  p_period_mode text default null,
  p_period_id uuid default null,
  p_month text default null,
  p_from_date date default null,
  p_to_date date default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_pa public.partner_accounts%rowtype;
  v_partner_kind text;
  v_partner_id text;
  v_partner_display_name text;
  v_partner_tax_type text := null;
  v_today date := (pg_catalog.timezone('Asia/Ho_Chi_Minh', pg_catalog.now()))::date;
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_raw_period_mode text := pg_catalog.lower(nullif(pg_catalog.btrim(coalesce(p_period_mode, '')), ''));
  v_month text := nullif(pg_catalog.btrim(coalesce(p_month, '')), '');
  v_requested_period_mode text;
  v_resolved_period_mode text;
  v_eff_period_id uuid := null;
  v_start date := null;
  v_end date := null;
  v_overdue_cutoff date;
  v_raw_window jsonb := null;
  v_period_window jsonb;
  v_auto_period public.finance_accounting_periods%rowtype;
  v_has_auto_period boolean := false;
  v_auto_month text := null;
  v_shared_balance numeric := 0::numeric;
  v_shared_count integer := 0;
  v_has_any_ledger boolean := false;
  v_summary jsonb;
  v_sub_ledgers jsonb := '[]'::jsonb;
  v_available_projects jsonb := '[]'::jsonb;
  v_periods jsonb := '[]'::jsonb;
begin
  v_pa := public.partner__internal_assert_partner_session(p_auth_subject, p_app_user_id, false, null);
  v_partner_kind := v_pa.partner_kind;
  v_partner_id := case when v_partner_kind = 'VENDOR' then v_pa.vendor_id else v_pa.collaborator_id end;

  if v_project_id is not null and v_project_id !~ '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$' then
    raise exception 'PARTNER_INVALID' using errcode = '22023';
  end if;

  if p_contract_type is null or p_contract_type not in ('all', 'SEASONAL', 'OFFICIAL', 'UNCLASSIFIED') then
    raise exception 'PARTNER_INVALID' using errcode = '22023';
  end if;

  if v_raw_period_mode is not null
     and v_raw_period_mode not in ('all', 'current', 'period', 'month', 'custom') then
    raise exception 'PARTNER_INVALID' using errcode = '22023';
  end if;

  if v_raw_period_mode is null then
    if p_period_id is not null then
      v_requested_period_mode := 'period';
    elsif p_from_date is not null or p_to_date is not null then
      v_requested_period_mode := 'custom';
    elsif v_month is not null then
      v_requested_period_mode := 'month';
    else
      v_requested_period_mode := 'all';
    end if;
  else
    v_requested_period_mode := v_raw_period_mode;
  end if;

  if v_requested_period_mode = 'all' then
    if p_period_id is not null or v_month is not null or p_from_date is not null or p_to_date is not null then
      raise exception 'PARTNER_INVALID' using errcode = '22023';
    end if;
    v_resolved_period_mode := 'all';
    v_overdue_cutoff := v_today;
    v_period_window := pg_catalog.jsonb_build_object(
      'mode', 'all',
      'period_id', null,
      'period_code', null,
      'label', 'Tất cả các kỳ',
      'start_date', null,
      'end_date', null,
      'status', null,
      'month', null
    );
  elsif v_requested_period_mode = 'current' then
    if p_period_id is not null or v_month is not null or p_from_date is not null or p_to_date is not null then
      raise exception 'PARTNER_INVALID' using errcode = '22023';
    end if;

    select p.*
      into v_auto_period
      from public.finance_accounting_periods p
     where p.status = 'OPEN'
       and v_today between p.start_date and p.end_date
     order by p.start_date desc, p.created_at desc
     limit 1;

    if found then
      v_has_auto_period := true;
    else
      select p.*
        into v_auto_period
        from public.finance_accounting_periods p
       where p.status = 'OPEN'
       order by (p.start_date <= v_today) desc, p.start_date desc, p.created_at desc
       limit 1;
      v_has_auto_period := found;
    end if;

    if v_has_auto_period then
      v_resolved_period_mode := 'period';
      v_eff_period_id := v_auto_period.period_id;
      v_start := v_auto_period.start_date;
      v_end := v_auto_period.end_date;
      v_overdue_cutoff := least(v_end, v_today);
      v_period_window := pg_catalog.jsonb_build_object(
        'mode', 'period',
        'period_id', v_auto_period.period_id,
        'period_code', v_auto_period.period_code,
        'label', v_auto_period.label,
        'start_date', v_start::text,
        'end_date', v_end::text,
        'status', v_auto_period.status,
        'month', null
      );
    else
      v_resolved_period_mode := 'month';
      v_eff_period_id := null;
      v_auto_month := pg_catalog.to_char(v_today, 'YYYY-MM');
      v_start := pg_catalog.date_trunc('month', v_today)::date;
      v_end := (v_start + interval '1 month' - interval '1 day')::date;
      v_overdue_cutoff := least(v_end, v_today);
      v_period_window := pg_catalog.jsonb_build_object(
        'mode', 'month',
        'period_id', null,
        'period_code', null,
        'label', 'Tháng ' || pg_catalog.to_char(v_today, 'MM/YYYY'),
        'start_date', v_start::text,
        'end_date', v_end::text,
        'status', null,
        'month', v_auto_month
      );
    end if;
  elsif v_requested_period_mode = 'period' then
    if p_period_id is null or v_month is not null or p_from_date is not null or p_to_date is not null then
      raise exception 'PARTNER_INVALID' using errcode = '22023';
    end if;
    begin
      v_raw_window := public.vendor_finance__internal_resolve_period_window(null, p_period_id, null, null, true);
    exception when others then
      if sqlstate = 'P0002' then
        raise exception 'FINANCE_PERIOD_NOT_FOUND' using errcode = 'P0002';
      end if;
      raise exception 'PARTNER_INVALID' using errcode = '22023';
    end;
    v_resolved_period_mode := 'period';
    v_eff_period_id := p_period_id;
    v_start := (v_raw_window->>'start_date')::date;
    v_end := (v_raw_window->>'end_date')::date;
    v_overdue_cutoff := least(v_end, v_today);
    v_period_window := v_raw_window || pg_catalog.jsonb_build_object('mode', 'period');
  elsif v_requested_period_mode = 'month' then
    if v_month is null or p_period_id is not null or p_from_date is not null or p_to_date is not null then
      raise exception 'PARTNER_INVALID' using errcode = '22023';
    end if;
    begin
      v_raw_window := public.vendor_finance__internal_resolve_period_window(v_month, null, null, null, true);
    exception when others then
      raise exception 'PARTNER_INVALID' using errcode = '22023';
    end;
    v_resolved_period_mode := 'month';
    v_eff_period_id := null;
    v_start := (v_raw_window->>'start_date')::date;
    v_end := (v_raw_window->>'end_date')::date;
    v_overdue_cutoff := least(v_end, v_today);
    v_period_window := v_raw_window || pg_catalog.jsonb_build_object(
      'mode', 'month',
      'label', 'Tháng ' || pg_catalog.substr(v_month, 6, 2) || '/' || pg_catalog.substr(v_month, 1, 4)
    );
  else
    -- 'custom'
    if p_from_date is null or p_to_date is null or p_period_id is not null or v_month is not null then
      raise exception 'PARTNER_INVALID' using errcode = '22023';
    end if;
    begin
      v_raw_window := public.vendor_finance__internal_resolve_period_window(null, null, p_from_date, p_to_date, true);
    exception when others then
      raise exception 'PARTNER_INVALID' using errcode = '22023';
    end;
    v_resolved_period_mode := 'custom';
    v_eff_period_id := null;
    v_start := (v_raw_window->>'start_date')::date;
    v_end := (v_raw_window->>'end_date')::date;
    v_overdue_cutoff := least(v_end, v_today);
    v_period_window := v_raw_window || pg_catalog.jsonb_build_object(
      'mode', 'custom',
      'label', pg_catalog.to_char(v_start, 'DD/MM/YYYY') || ' - ' || pg_catalog.to_char(v_end, 'DD/MM/YYYY')
    );
  end if;

  if v_partner_kind = 'VENDOR' then
    select v.display_name, v.tax_type
      into v_partner_display_name, v_partner_tax_type
      from public.vendors v
     where v.vendor_id = v_partner_id
       and v.vendor_id <> '__system_vendor__';
  else
    select c.display_name, c.tax_type
      into v_partner_display_name, v_partner_tax_type
      from public.collaborators c
     where c.collaborator_id = v_partner_id
       and c.collaborator_id <> '__system_vendor__';
  end if;

  if not found then
    raise exception 'PARTNER_VENDOR_NOT_FOUND' using errcode = 'P0002';
  end if;

  select (
    exists (
      select 1 from public.vendor_finance_entries e
       where e.partner_kind = v_partner_kind and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id
    )
    or exists (
      select 1 from public.vendor_finance_reconciliations r
       where r.partner_kind = v_partner_kind and coalesce(r.vendor_id, r.collaborator_id) = v_partner_id
    )
    or exists (
      select 1 from public.vendor_finance_shared_advance_movements m
       where m.partner_kind = v_partner_kind and coalesce(m.vendor_id, m.collaborator_id) = v_partner_id
    )
  )
    into v_has_any_ledger;

  select greatest(0::numeric, coalesce(sh.balance_as_of_num, 0::numeric)),
         coalesce(cnt.cnt, 0)::integer
    into v_shared_balance, v_shared_count
    from (select 1) d
    left join lateral (
      select coalesce(sum(m.balance_delta_minor::numeric), 0::numeric) as balance_as_of_num
        from public.vendor_finance_shared_advance_movements m
       where m.partner_kind = v_partner_kind
         and coalesce(m.vendor_id, m.collaborator_id) = v_partner_id
         and (v_resolved_period_mode = 'all' or m.effective_date <= v_end)
    ) sh on true
    left join lateral (
      select count(*)::integer as cnt
        from public.vendor_finance_shared_advance_movements m
       where m.partner_kind = v_partner_kind
         and coalesce(m.vendor_id, m.collaborator_id) = v_partner_id
         and (v_resolved_period_mode = 'all' or m.effective_date <= v_end)
    ) cnt on true;

  with project_ids as (
    select distinct e.project_id
      from public.vendor_finance_entries e
     where e.partner_kind = v_partner_kind
       and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id
       and e.ledger_scope = 'PROJECT_ACCOUNTANT'
       and e.project_id is not null
    union
    select distinct r.project_id
      from public.vendor_finance_reconciliations r
     where r.partner_kind = v_partner_kind
       and coalesce(r.vendor_id, r.collaborator_id) = v_partner_id
       and r.ledger_scope = 'PROJECT_ACCOUNTANT'
       and r.project_id is not null
  )
  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'project_id', p.project_id,
               'display_name', p.display_name,
               'active', coalesce(p.active, false)
             )
             order by pg_catalog.lower(coalesce(p.display_name, p.project_id)) asc, p.project_id asc
           ),
           '[]'::jsonb
         )
    into v_available_projects
    from project_ids pi
    join public.direct_entry_projects p
      on p.project_id = pi.project_id;

  select coalesce(
           pg_catalog.jsonb_agg(
             public.vendor_finance__internal_period_projection(per, true)
             order by per.start_date desc, per.end_date desc
           ),
           '[]'::jsonb
         )
    into v_periods
    from public.finance_accounting_periods per;

  with candidate_books as (
    select src.ledger_scope,
           src.project_id,
           src.accountant_ref,
           src.contract_type
      from (
        select distinct
               e.ledger_scope,
               e.project_id,
               e.responsible_accountant_user_id as accountant_ref,
               e.contract_type
          from public.vendor_finance_entries e
         where e.partner_kind = v_partner_kind
           and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id
        union
        select distinct
               r.ledger_scope,
               r.project_id,
               r.responsible_accountant_user_id as accountant_ref,
               r.contract_type
          from public.vendor_finance_reconciliations r
         where r.partner_kind = v_partner_kind
           and coalesce(r.vendor_id, r.collaborator_id) = v_partner_id
      ) src
     where (v_project_id is null or (src.ledger_scope = 'PROJECT_ACCOUNTANT' and src.project_id = v_project_id))
       and (p_contract_type = 'all' or src.contract_type = p_contract_type)
  ),
  subledger_entries_raw as (
    select e.entry_id,
           e.ledger_scope,
           e.project_id,
           e.responsible_accountant_user_id as accountant_ref,
           e.contract_type,
           e.vendor_sequence,
           e.entry_type,
           e.amount_minor,
           e.balance_delta_minor,
           e.effective_date,
           e.due_date,
           e.reverses_entry_id,
           coalesce(
             case
               when v_resolved_period_mode = 'all' then false
               when v_eff_period_id is not null then
                 ((e.period_id is not null and ep.end_date < v_start) or (e.period_id is null and e.effective_date < v_start))
               else e.effective_date < v_start
             end,
             false
           ) as is_before_window,
           coalesce(
             case
               when v_resolved_period_mode = 'all' then true
               when v_eff_period_id is not null then
                 ((e.period_id is not null and e.period_id = v_eff_period_id) or (e.period_id is null and e.effective_date >= v_start and e.effective_date <= v_end))
               else (e.effective_date >= v_start and e.effective_date <= v_end)
             end,
             false
           ) as is_in_window
      from public.vendor_finance_entries e
      left join public.finance_accounting_periods ep
        on ep.period_id = e.period_id
     where e.partner_kind = v_partner_kind
       and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id
       and exists (
         select 1
           from candidate_books cb
          where cb.ledger_scope = e.ledger_scope
            and cb.project_id is not distinct from e.project_id
            and cb.accountant_ref is not distinct from e.responsible_accountant_user_id
            and cb.contract_type = e.contract_type
       )
  ),
  subledger_entries as (
    select ser.*,
           coalesce(ser.is_before_window or ser.is_in_window, false) as is_up_to_end,
           coalesce(rev.entry_id is not null and rev.is_before_window, false) as is_reversed_before_window,
           coalesce(rev.entry_id is not null and (rev.is_before_window or rev.is_in_window), false) as is_reversed_as_of,
           coalesce(rev.entry_id is not null and rev.effective_date <= v_today, false) as is_reversed_as_of_today,
           case
             when ser.entry_type = 'REVERSAL' then 0
             when ser.is_in_window and not coalesce(rev.entry_id is not null and (rev.is_before_window or rev.is_in_window), false) then 1
             when ser.is_before_window
                  and not coalesce(rev.entry_id is not null and rev.is_before_window, false)
                  and coalesce(rev.entry_id is not null and (rev.is_before_window or rev.is_in_window), false) then -1
             else 0
           end as period_sign
      from subledger_entries_raw ser
      left join subledger_entries_raw rev
        on rev.reverses_entry_id = ser.entry_id
  ),
  subledger_entry_metrics as (
    select se.ledger_scope,
           se.project_id,
           se.accountant_ref,
           se.contract_type,
           count(*)::integer as entry_count,
           count(*) filter (where se.is_in_window)::integer as period_entry_count,
           coalesce(bool_or(se.entry_type in ('OPENING_PAYABLE', 'OPENING_ADVANCE')), false) as has_opening_entry,
           max(se.effective_date) as latest_effective_date,
           case
             when v_resolved_period_mode = 'all' then 0::numeric
             else coalesce(sum(
               case
                 when se.entry_type = 'REVERSAL' then 0::numeric
                 else (
                   (case when se.is_before_window and not se.is_reversed_before_window then 1 else 0 end)
                   + (case when se.entry_type in ('OPENING_PAYABLE', 'OPENING_ADVANCE') then se.period_sign else 0 end)
                 )::numeric * se.balance_delta_minor::numeric
               end
             ), 0::numeric)
           end as opening_balance_num,
           coalesce(sum(
             case
               when v_resolved_period_mode = 'all'
                    and se.entry_type in ('OPENING_PAYABLE', 'DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE', 'ADJUSTMENT_DECREASE')
                 then se.period_sign::numeric * se.balance_delta_minor::numeric
               when v_resolved_period_mode <> 'all'
                    and se.entry_type in ('DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE', 'ADJUSTMENT_DECREASE')
                 then se.period_sign::numeric * se.balance_delta_minor::numeric
               else 0::numeric
             end
           ), 0::numeric) as period_payable_num,
           coalesce(sum(
             case
               when v_resolved_period_mode = 'all'
                    and se.entry_type in ('OPENING_ADVANCE', 'PAYMENT_RECORDED', 'ADVANCE_OFFSET_RECORDED', 'ADVANCE_RECORDED')
                 then se.period_sign::numeric * (-se.balance_delta_minor::numeric)
               when v_resolved_period_mode <> 'all'
                    and se.entry_type in ('PAYMENT_RECORDED', 'ADVANCE_OFFSET_RECORDED', 'ADVANCE_RECORDED')
                 then se.period_sign::numeric * (-se.balance_delta_minor::numeric)
               else 0::numeric
             end
           ), 0::numeric) as period_paid_num,
           coalesce(sum(
             case
               when se.entry_type = 'PAYMENT_RECORDED'
                 then se.period_sign::numeric * (-se.balance_delta_minor::numeric)
               else 0::numeric
             end
           ), 0::numeric) as period_payment_num,
           coalesce(sum(
             case
               when v_resolved_period_mode = 'all'
                    and se.entry_type in ('OPENING_ADVANCE', 'ADVANCE_OFFSET_RECORDED', 'ADVANCE_RECORDED')
                 then se.period_sign::numeric * (-se.balance_delta_minor::numeric)
               when v_resolved_period_mode <> 'all'
                    and se.entry_type in ('ADVANCE_OFFSET_RECORDED', 'ADVANCE_RECORDED')
                 then se.period_sign::numeric * (-se.balance_delta_minor::numeric)
               else 0::numeric
             end
           ), 0::numeric) as period_advance_offset_num,
           coalesce(sum(se.balance_delta_minor::numeric) filter (
             where se.entry_type <> 'REVERSAL'
               and se.is_up_to_end
               and not se.is_reversed_as_of
           ), 0::numeric) as closing_balance_num
      from subledger_entries se
     group by se.ledger_scope, se.project_id, se.accountant_ref, se.contract_type
  ),
  active_entries as (
    select se.ledger_scope,
           se.project_id,
           se.accountant_ref,
           se.contract_type,
           se.vendor_sequence,
           se.amount_minor,
           se.balance_delta_minor,
           se.effective_date,
           se.due_date
      from subledger_entries se
     where se.entry_type <> 'REVERSAL'
       and (
         (v_resolved_period_mode = 'all' and se.effective_date <= v_today and not se.is_reversed_as_of_today)
         or (v_resolved_period_mode <> 'all' and se.is_up_to_end and not se.is_reversed_as_of)
       )
  ),
  subledger_reductions as (
    select ae.ledger_scope,
           ae.project_id,
           ae.accountant_ref,
           ae.contract_type,
           coalesce(sum(ae.amount_minor::numeric) filter (where ae.balance_delta_minor < 0), 0::numeric) as total_reduction_num
      from active_entries ae
     group by ae.ledger_scope, ae.project_id, ae.accountant_ref, ae.contract_type
  ),
  charge_fifo as (
    select ae.ledger_scope,
           ae.project_id,
           ae.accountant_ref,
           ae.contract_type,
           ae.due_date,
           (
             ae.amount_minor::numeric - greatest(
               0::numeric,
               least(
                 ae.amount_minor::numeric,
                 coalesce(sr.total_reduction_num, 0::numeric) - (
                   sum(ae.amount_minor::numeric) over (
                     partition by ae.ledger_scope, ae.project_id, ae.accountant_ref, ae.contract_type
                     order by ae.effective_date asc, ae.vendor_sequence asc
                     rows between unbounded preceding and current row
                   ) - ae.amount_minor::numeric
                 )
               )
             )
           ) as remaining_payable_num
      from active_entries ae
      left join subledger_reductions sr
        on sr.ledger_scope = ae.ledger_scope
       and sr.project_id is not distinct from ae.project_id
       and sr.accountant_ref is not distinct from ae.accountant_ref
       and sr.contract_type = ae.contract_type
     where ae.balance_delta_minor > 0
  ),
  subledger_overdue as (
    select cf.ledger_scope,
           cf.project_id,
           cf.accountant_ref,
           cf.contract_type,
           coalesce(sum(cf.remaining_payable_num) filter (
             where cf.remaining_payable_num > 0 and cf.due_date is not null and cf.due_date < v_overdue_cutoff
           ), 0::numeric) as overdue_payable_num,
           count(*) filter (
             where cf.remaining_payable_num > 0 and cf.due_date is not null and cf.due_date < v_overdue_cutoff
           )::integer as overdue_entry_count
      from charge_fifo cf
     group by cf.ledger_scope, cf.project_id, cf.accountant_ref, cf.contract_type
  ),
  enriched as (
    select pg_catalog.md5(
             cb.ledger_scope
             || '|'
             || coalesce(cb.project_id, '')
             || '|'
             || coalesce(cb.accountant_ref::text, '')
             || '|'
             || cb.contract_type
           ) as book_key,
           cb.ledger_scope,
           cb.project_id,
           p.display_name as project_display_name,
           coalesce(p.active, false) as project_active,
           cb.contract_type,
           coalesce(sem.opening_balance_num, 0::numeric) as opening_balance_num,
           coalesce(sem.period_payable_num, 0::numeric) as period_payable_num,
           coalesce(sem.period_paid_num, 0::numeric) as period_paid_num,
           coalesce(sem.period_payment_num, 0::numeric) as period_payment_num,
           coalesce(sem.period_advance_offset_num, 0::numeric) as period_advance_offset_num,
           coalesce(sem.closing_balance_num, 0::numeric) as current_balance_num,
           coalesce(so.overdue_payable_num, 0::numeric) as overdue_payable_num,
           coalesce(so.overdue_entry_count, 0)::integer as overdue_entry_count,
           coalesce(sem.entry_count, 0)::integer as entry_count,
           coalesce(sem.period_entry_count, 0)::integer as period_entry_count,
           coalesce(sem.has_opening_entry, false) as has_opening_entry,
           sem.latest_effective_date::text as latest_effective_date
      from candidate_books cb
      left join public.direct_entry_projects p
        on p.project_id = cb.project_id
      left join subledger_entry_metrics sem
        on sem.ledger_scope = cb.ledger_scope
       and sem.project_id is not distinct from cb.project_id
       and sem.accountant_ref is not distinct from cb.accountant_ref
       and sem.contract_type = cb.contract_type
      left join subledger_overdue so
        on so.ledger_scope = cb.ledger_scope
       and so.project_id is not distinct from cb.project_id
       and so.accountant_ref is not distinct from cb.accountant_ref
       and so.contract_type = cb.contract_type
  )
  select pg_catalog.jsonb_build_object(
           'payable_minor', pg_catalog.trunc(coalesce(sum(greatest(en.current_balance_num, 0::numeric)), 0::numeric), 0)::text,
           'sub_ledger_advance_minor', pg_catalog.trunc(coalesce(sum(greatest(-en.current_balance_num, 0::numeric)), 0::numeric), 0)::text,
           'shared_advance_balance_minor', pg_catalog.trunc(v_shared_balance, 0)::text,
           'shared_advance_movement_count', v_shared_count,
           'overdue_payable_minor', pg_catalog.trunc(coalesce(sum(en.overdue_payable_num), 0::numeric), 0)::text,
           'overdue_entry_count', coalesce(sum(en.overdue_entry_count), 0)::integer,
           'total_opening_balance_minor', pg_catalog.trunc(coalesce(sum(en.opening_balance_num), 0::numeric), 0)::text,
           'total_period_payable_minor', pg_catalog.trunc(coalesce(sum(en.period_payable_num), 0::numeric), 0)::text,
           'total_period_paid_minor', pg_catalog.trunc(coalesce(sum(en.period_paid_num), 0::numeric), 0)::text,
           'sub_ledger_count', count(*)::integer,
           'has_any_ledger', v_has_any_ledger
         ),
         coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'book_key', en.book_key,
               'ledger_scope', en.ledger_scope,
               'project_id', en.project_id,
               'project_display_name', en.project_display_name,
               'project_active', en.project_active,
               'contract_type', en.contract_type,
               'opening_balance_minor', pg_catalog.trunc(en.opening_balance_num, 0)::text,
               'period_payable_minor', pg_catalog.trunc(en.period_payable_num, 0)::text,
               'period_paid_minor', pg_catalog.trunc(en.period_paid_num, 0)::text,
               'period_payment_minor', pg_catalog.trunc(en.period_payment_num, 0)::text,
               'period_advance_offset_minor', pg_catalog.trunc(en.period_advance_offset_num, 0)::text,
               'period_entry_count', en.period_entry_count,
               'current_balance_minor', pg_catalog.trunc(en.current_balance_num, 0)::text,
               'balance_direction', case
                 when en.current_balance_num > 0 then 'PAYABLE'
                 when en.current_balance_num < 0 then 'ADVANCE'
                 else 'BALANCED'
               end,
               'payable_minor', pg_catalog.trunc(greatest(en.current_balance_num, 0::numeric), 0)::text,
               'advance_minor', pg_catalog.trunc(greatest(-en.current_balance_num, 0::numeric), 0)::text,
               'overdue_payable_minor', pg_catalog.trunc(en.overdue_payable_num, 0)::text,
               'overdue_entry_count', en.overdue_entry_count,
               'entry_count', en.entry_count,
               'has_opening_entry', en.has_opening_entry,
               'latest_effective_date', en.latest_effective_date
             )
             order by
               (en.current_balance_num = 0) asc,
               (en.overdue_payable_num <= 0) asc,
               pg_catalog.abs(en.current_balance_num) desc,
               (en.ledger_scope <> 'PROJECT_ACCOUNTANT') asc,
               pg_catalog.lower(coalesce(en.project_display_name, '')) asc,
               coalesce(en.project_id, '') asc,
               case en.contract_type
                 when 'SEASONAL' then 1
                 when 'OFFICIAL' then 2
                 else 3
               end asc,
               en.book_key asc
           ),
           '[]'::jsonb
         )
    into v_summary, v_sub_ledgers
    from enriched en;

  return pg_catalog.jsonb_build_object(
    'authorization_date', v_today::text,
    'period_window', v_period_window,
    'vendor', pg_catalog.jsonb_build_object(
      'vendor_id', v_partner_id,
      'display_name', v_partner_display_name
    ),
    'partner', pg_catalog.jsonb_build_object(
      'partner_kind', v_partner_kind,
      'partner_id', v_partner_id,
      'display_name', v_partner_display_name,
      'tax_type', v_partner_tax_type
    ),
    'filters', pg_catalog.jsonb_build_object(
      'project_id', v_project_id,
      'contract_type', p_contract_type
    ),
    'summary', v_summary,
    'sub_ledgers', v_sub_ledgers,
    'available_projects', v_available_projects,
    'periods', v_periods
  );
end;
$function$;

revoke all on function public.partner_vendor_finance_overview(uuid, uuid, text, text, text, uuid, text, date, date)
  from public, anon, authenticated, service_role;
grant execute on function public.partner_vendor_finance_overview(uuid, uuid, text, text, text, uuid, text, date, date)
  to service_role;

-- =============================================================================
-- SECTION 3: Vendor Finance List Summary Respects Active Filters
-- =============================================================================
create or replace function public.vendor_finance_list_vendors(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_search text default null,
  p_active_filter text default 'all',
  p_balance_filter text default 'all',
  p_project_id text default null,
  p_accountant_user_id uuid default null,
  p_ledger_scope text default 'all',
  p_contract_type text default 'all',
  p_page integer default 1,
  p_page_size integer default 25,
  p_partner_kind text default 'ALL',
  p_tax_type text default 'all',
  p_group_by text default 'partner',
  p_overdue_only boolean default false,
  p_period_mode text default null,
  p_period_id uuid default null,
  p_month text default null,
  p_from_date date default null,
  p_to_date date default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth jsonb;
  v_today date;
  v_vis text;
  v_can_view_shared boolean := false;
  v_search text := null;
  v_partner_kind text := public.vendor_finance__internal_normalize_partner_kind(p_partner_kind, true);
  v_tax_type text := nullif(pg_catalog.btrim(coalesce(p_tax_type, 'all')), '');
  v_group_by text := pg_catalog.lower(nullif(pg_catalog.btrim(coalesce(p_group_by, 'partner')), ''));
  v_overdue_only boolean := coalesce(p_overdue_only, false) or p_balance_filter = 'overdue';
  v_raw_period_mode text := pg_catalog.lower(nullif(pg_catalog.btrim(coalesce(p_period_mode, '')), ''));
  v_month text := nullif(pg_catalog.btrim(coalesce(p_month, '')), '');
  v_requested_period_mode text;
  v_resolved_period_mode text;
  v_eff_period_id uuid := null;
  v_start date := null;
  v_end date := null;
  v_overdue_cutoff date;
  v_raw_window jsonb := null;
  v_period_window jsonb;
  v_auto_period public.finance_accounting_periods%rowtype;
  v_has_auto_period boolean := false;
  v_auto_month text := null;
  v_offset integer;
  v_summary jsonb;
  v_non_project_summary jsonb;
  v_total integer := 0;
  v_vendors jsonb := '[]'::jsonb;
  v_projects jsonb := '[]'::jsonb;
begin
  v_auth := public.vendor_finance__internal_assert_authority(p_auth_subject, p_app_user_id, 'view');
  v_today := (v_auth->>'authorization_date')::date;
  v_vis := v_auth->>'visibility_scope';
  v_can_view_shared := coalesce((v_auth->>'can_view_shared_advance')::boolean, false);

  if p_active_filter is null or p_active_filter not in ('all', 'active', 'inactive')
     or p_balance_filter is null or p_balance_filter not in ('all', 'payable', 'advance', 'nonzero', 'has_entries', 'uninitialized', 'overdue')
     or p_ledger_scope is null or p_ledger_scope not in ('all', 'PROJECT_ACCOUNTANT', 'LEGACY_UNALLOCATED')
     or p_page is null or p_page < 1 or p_page > 1000
     or p_page_size is null or p_page_size < 1 or p_page_size > 100 then
    raise exception 'VENDOR_FINANCE_QUERY_INVALID'
      using errcode = '22023';
  end if;

  if v_tax_type is null then
    v_tax_type := 'all';
  elsif pg_catalog.lower(v_tax_type) = 'all' then
    v_tax_type := 'all';
  elsif pg_catalog.upper(v_tax_type) in ('VAT', 'TNCN', 'UNCLASSIFIED') then
    v_tax_type := pg_catalog.upper(v_tax_type);
  else
    raise exception 'VENDOR_FINANCE_QUERY_INVALID'
      using errcode = '22023';
  end if;

  if v_group_by is null or v_group_by not in ('partner', 'project') then
    raise exception 'VENDOR_FINANCE_QUERY_INVALID'
      using errcode = '22023';
  end if;

  if p_contract_type is null or p_contract_type not in ('all', 'SEASONAL', 'OFFICIAL', 'UNCLASSIFIED') then
    raise exception 'VENDOR_FINANCE_CONTRACT_TYPE_INVALID'
      using errcode = '22023';
  end if;

  if p_project_id is not null and p_project_id !~ '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$' then
    raise exception 'VENDOR_FINANCE_PROJECT_INVALID'
      using errcode = '22023';
  end if;

  if p_search is not null then
    v_search := pg_catalog.btrim(p_search);
    if v_search = '' or pg_catalog.length(v_search) > 120 or v_search ~ '[\x00-\x1F\x7F]' then
      raise exception 'VENDOR_FINANCE_SEARCH_INVALID'
        using errcode = '22023';
    end if;
  end if;

  if v_raw_period_mode is not null
     and v_raw_period_mode not in ('all', 'current', 'period', 'month', 'custom') then
    raise exception 'VENDOR_FINANCE_QUERY_INVALID'
      using errcode = '22023';
  end if;

  if v_raw_period_mode is null then
    if p_period_id is not null then
      v_requested_period_mode := 'period';
    elsif p_from_date is not null or p_to_date is not null then
      v_requested_period_mode := 'custom';
    elsif v_month is not null then
      v_requested_period_mode := 'month';
    else
      v_requested_period_mode := 'all';
    end if;
  else
    v_requested_period_mode := v_raw_period_mode;
  end if;

  if v_requested_period_mode = 'all' then
    if p_period_id is not null or v_month is not null or p_from_date is not null or p_to_date is not null then
      raise exception 'VENDOR_FINANCE_DATE_INVALID'
        using errcode = '22023';
    end if;
    v_resolved_period_mode := 'all';
    v_overdue_cutoff := v_today;
    v_period_window := pg_catalog.jsonb_build_object(
      'mode', 'all',
      'period_id', null,
      'period_code', null,
      'label', 'Tất cả các kỳ',
      'start_date', null,
      'end_date', null,
      'status', null,
      'month', null
    );
  elsif v_requested_period_mode = 'current' then
    if p_period_id is not null or v_month is not null or p_from_date is not null or p_to_date is not null then
      raise exception 'VENDOR_FINANCE_DATE_INVALID'
        using errcode = '22023';
    end if;

    select p.*
      into v_auto_period
      from public.finance_accounting_periods p
     where p.status = 'OPEN'
       and v_today between p.start_date and p.end_date
     order by p.start_date desc, p.created_at desc
     limit 1;

    if found then
      v_has_auto_period := true;
    else
      select p.*
        into v_auto_period
        from public.finance_accounting_periods p
       where p.status = 'OPEN'
       order by (p.start_date <= v_today) desc, p.start_date desc, p.created_at desc
       limit 1;
      v_has_auto_period := found;
    end if;

    if v_has_auto_period then
      v_resolved_period_mode := 'period';
      v_eff_period_id := v_auto_period.period_id;
      v_start := v_auto_period.start_date;
      v_end := v_auto_period.end_date;
      v_overdue_cutoff := least(v_end, v_today);
      v_period_window := pg_catalog.jsonb_build_object(
        'mode', 'period',
        'period_id', v_auto_period.period_id,
        'period_code', v_auto_period.period_code,
        'label', v_auto_period.label,
        'start_date', v_start::text,
        'end_date', v_end::text,
        'status', v_auto_period.status,
        'month', null
      );
    else
      v_resolved_period_mode := 'month';
      v_eff_period_id := null;
      v_auto_month := pg_catalog.to_char(v_today, 'YYYY-MM');
      v_start := pg_catalog.date_trunc('month', v_today)::date;
      v_end := (v_start + interval '1 month' - interval '1 day')::date;
      v_overdue_cutoff := least(v_end, v_today);
      v_period_window := pg_catalog.jsonb_build_object(
        'mode', 'month',
        'period_id', null,
        'period_code', null,
        'label', 'Tháng ' || pg_catalog.to_char(v_today, 'MM/YYYY'),
        'start_date', v_start::text,
        'end_date', v_end::text,
        'status', null,
        'month', v_auto_month
      );
    end if;
  elsif v_requested_period_mode = 'period' then
    if p_period_id is null or v_month is not null or p_from_date is not null or p_to_date is not null then
      raise exception 'VENDOR_FINANCE_DATE_INVALID'
        using errcode = '22023';
    end if;
    v_raw_window := public.vendor_finance__internal_resolve_period_window(null, p_period_id, null, null, true);
    v_resolved_period_mode := 'period';
    v_eff_period_id := p_period_id;
    v_start := (v_raw_window->>'start_date')::date;
    v_end := (v_raw_window->>'end_date')::date;
    v_overdue_cutoff := least(v_end, v_today);
    v_period_window := v_raw_window || pg_catalog.jsonb_build_object('mode', 'period');
  elsif v_requested_period_mode = 'month' then
    if v_month is null or p_period_id is not null or p_from_date is not null or p_to_date is not null then
      raise exception 'VENDOR_FINANCE_DATE_INVALID'
        using errcode = '22023';
    end if;
    v_raw_window := public.vendor_finance__internal_resolve_period_window(v_month, null, null, null, true);
    v_resolved_period_mode := 'month';
    v_eff_period_id := null;
    v_start := (v_raw_window->>'start_date')::date;
    v_end := (v_raw_window->>'end_date')::date;
    v_overdue_cutoff := least(v_end, v_today);
    v_period_window := v_raw_window || pg_catalog.jsonb_build_object(
      'mode', 'month',
      'label', 'Tháng ' || pg_catalog.substr(v_month, 6, 2) || '/' || pg_catalog.substr(v_month, 1, 4)
    );
  else
    -- 'custom'
    if p_from_date is null or p_to_date is null or p_period_id is not null or v_month is not null then
      raise exception 'VENDOR_FINANCE_DATE_INVALID'
        using errcode = '22023';
    end if;
    v_raw_window := public.vendor_finance__internal_resolve_period_window(null, null, p_from_date, p_to_date, true);
    v_resolved_period_mode := 'custom';
    v_eff_period_id := null;
    v_start := (v_raw_window->>'start_date')::date;
    v_end := (v_raw_window->>'end_date')::date;
    v_overdue_cutoff := least(v_end, v_today);
    v_period_window := v_raw_window || pg_catalog.jsonb_build_object(
      'mode', 'custom',
      'label', pg_catalog.to_char(v_start, 'DD/MM/YYYY') || ' - ' || pg_catalog.to_char(v_end, 'DD/MM/YYYY')
    );
  end if;

  if v_vis = 'PROJECT_SCOPED' then
    if p_ledger_scope = 'LEGACY_UNALLOCATED'
       or (p_accountant_user_id is not null and p_accountant_user_id <> p_app_user_id) then
      raise exception 'VENDOR_FINANCE_PROJECT_ACCESS_DENIED'
        using errcode = '42501';
    end if;

    if p_project_id is not null and not exists (
      select 1
        from public.vendor_finance_project_accountants pa
       where pa.project_id = p_project_id
         and pa.accountant_user_id = p_app_user_id
         and pa.valid_from <= v_today
         and (pa.valid_to is null or pa.valid_to > v_today)
         and (pa.valid_to is null or pa.valid_to > pa.valid_from)
      union all
      select 1
        from public.vendor_finance_entries e
       where e.ledger_scope = 'PROJECT_ACCOUNTANT'
         and e.project_id = p_project_id
         and e.responsible_accountant_user_id = p_app_user_id
      union all
      select 1
        from public.vendor_finance_reconciliations r
       where r.ledger_scope = 'PROJECT_ACCOUNTANT'
         and r.project_id = p_project_id
         and r.responsible_accountant_user_id = p_app_user_id
    ) then
      raise exception 'VENDOR_FINANCE_PROJECT_ACCESS_DENIED'
        using errcode = '42501';
    end if;
  end if;

  v_offset := (p_page - 1) * p_page_size;

  with partner_catalog as (
    select 'VENDOR'::text as partner_kind,
           v.vendor_id as partner_id,
           v.display_name,
           v.active,
           v.tax_type
      from public.vendors v
     where v.vendor_id <> '__system_vendor__'
       and v_partner_kind in ('ALL', 'VENDOR')
    union all
    select 'COLLABORATOR'::text as partner_kind,
           c.collaborator_id as partner_id,
           c.display_name,
           c.active,
           c.tax_type
      from public.collaborators c
     where c.collaborator_id <> '__system_vendor__'
       and v_partner_kind in ('ALL', 'COLLABORATOR')
  ),
  filtered_catalog as (
    select pc.*
      from partner_catalog pc
     where (
       v_tax_type = 'all'
       or (v_tax_type = 'UNCLASSIFIED' and pc.tax_type is null)
       or pc.tax_type = v_tax_type
     )
  ),
  candidate_subledgers as (
    select fc.partner_kind,
           fc.partner_id,
           'PROJECT_ACCOUNTANT'::text as ledger_scope,
           p.project_id,
           pa.accountant_user_id as accountant_ref,
           ct.contract_type
      from filtered_catalog fc
      join public.direct_entry_projects p on p.active = true
      join public.vendor_finance_project_accountants pa on pa.project_id = p.project_id
       and pa.valid_from <= v_today
       and (pa.valid_to is null or pa.valid_to > v_today)
       and (pa.valid_to is null or pa.valid_to > pa.valid_from)
       and public.org_department__internal_has_active_membership(pa.accountant_user_id, 'ACCOUNTING', v_today)
      cross join (values ('SEASONAL'::text), ('OFFICIAL'::text)) as ct(contract_type)
     where fc.active = true
       and (
         p_project_id is not null
         or p_accountant_user_id is not null
         or p_ledger_scope = 'PROJECT_ACCOUNTANT'
         or p_contract_type in ('SEASONAL', 'OFFICIAL')
       )
       and (p_project_id is null or p.project_id = p_project_id)
       and (p_accountant_user_id is null or pa.accountant_user_id = p_accountant_user_id)
       and (v_vis = 'ALL' or pa.accountant_user_id = p_app_user_id)
    union
    select distinct e.partner_kind,
           coalesce(e.vendor_id, e.collaborator_id) as partner_id,
           e.ledger_scope,
           e.project_id,
           e.responsible_accountant_user_id as accountant_ref,
           e.contract_type
      from public.vendor_finance_entries e
      join filtered_catalog fc
        on fc.partner_kind = e.partner_kind
       and fc.partner_id = coalesce(e.vendor_id, e.collaborator_id)
     where (v_vis = 'ALL' or (e.ledger_scope = 'PROJECT_ACCOUNTANT' and e.responsible_accountant_user_id = p_app_user_id))
    union
    select distinct r.partner_kind,
           coalesce(r.vendor_id, r.collaborator_id) as partner_id,
           r.ledger_scope,
           r.project_id,
           r.responsible_accountant_user_id as accountant_ref,
           r.contract_type
      from public.vendor_finance_reconciliations r
      join filtered_catalog fc
        on fc.partner_kind = r.partner_kind
       and fc.partner_id = coalesce(r.vendor_id, r.collaborator_id)
     where (v_vis = 'ALL' or (r.ledger_scope = 'PROJECT_ACCOUNTANT' and r.responsible_accountant_user_id = p_app_user_id))
  ),
  filtered_subledgers as (
    select cs.*
      from candidate_subledgers cs
     where (p_ledger_scope = 'all' or cs.ledger_scope = p_ledger_scope)
       and (p_project_id is null or cs.project_id = p_project_id)
       and (p_accountant_user_id is null or cs.accountant_ref = p_accountant_user_id)
       and (p_contract_type = 'all' or cs.contract_type = p_contract_type)
  ),
  subledger_entries_raw as (
    select e.entry_id,
           e.partner_kind,
           coalesce(e.vendor_id, e.collaborator_id) as partner_id,
           e.ledger_scope,
           e.project_id,
           e.responsible_accountant_user_id as accountant_ref,
           e.contract_type,
           e.vendor_sequence,
           e.entry_type,
           e.amount_minor,
           e.balance_delta_minor,
           e.effective_date,
           e.due_date,
           e.created_at,
           e.reverses_entry_id,
           coalesce(
             case
               when v_resolved_period_mode = 'all' then false
               when v_eff_period_id is not null then
                 ((e.period_id is not null and ep.end_date < v_start) or (e.period_id is null and e.effective_date < v_start))
               else e.effective_date < v_start
             end,
             false
           ) as is_before_window,
           coalesce(
             case
               when v_resolved_period_mode = 'all' then true
               when v_eff_period_id is not null then
                 ((e.period_id is not null and e.period_id = v_eff_period_id) or (e.period_id is null and e.effective_date >= v_start and e.effective_date <= v_end))
               else (e.effective_date >= v_start and e.effective_date <= v_end)
             end,
             false
           ) as is_in_window
      from public.vendor_finance_entries e
      left join public.finance_accounting_periods ep
        on ep.period_id = e.period_id
     where exists (
       select 1
         from filtered_subledgers fs
        where fs.partner_kind = e.partner_kind
          and fs.partner_id = coalesce(e.vendor_id, e.collaborator_id)
          and fs.ledger_scope = e.ledger_scope
          and fs.project_id is not distinct from e.project_id
          and fs.accountant_ref is not distinct from e.responsible_accountant_user_id
          and fs.contract_type = e.contract_type
     )
  ),
  subledger_entries as (
    select ser.*,
           coalesce(ser.is_before_window or ser.is_in_window, false) as is_up_to_end,
           coalesce(rev.entry_id is not null and rev.is_before_window, false) as is_reversed_before_window,
           coalesce(rev.entry_id is not null and (rev.is_before_window or rev.is_in_window), false) as is_reversed_as_of,
           coalesce(rev.entry_id is not null and rev.effective_date <= v_today, false) as is_reversed_as_of_today,
           case
             when ser.entry_type = 'REVERSAL' then 0
             when ser.is_in_window and not coalesce(rev.entry_id is not null and (rev.is_before_window or rev.is_in_window), false) then 1
             when ser.is_before_window
                  and not coalesce(rev.entry_id is not null and rev.is_before_window, false)
                  and coalesce(rev.entry_id is not null and (rev.is_before_window or rev.is_in_window), false) then -1
             else 0
           end as period_sign
      from subledger_entries_raw ser
      left join subledger_entries_raw rev
        on rev.reverses_entry_id = ser.entry_id
  ),
  subledger_entry_metrics as (
    select se.partner_kind,
           se.partner_id,
           se.ledger_scope,
           se.project_id,
           se.accountant_ref,
           se.contract_type,
           count(*)::integer as entry_count,
           count(*) filter (where se.is_in_window)::integer as period_entry_count,
           coalesce(bool_or(se.entry_type in ('OPENING_PAYABLE', 'OPENING_ADVANCE')), false) as has_opening_entry,
           max(se.effective_date) as last_effective_date,
           max(se.created_at) as last_entry_at,
           case
             when v_resolved_period_mode = 'all' then 0::numeric
             else coalesce(sum(
               case
                 when se.entry_type = 'REVERSAL' then 0::numeric
                 else (
                   (case when se.is_before_window and not se.is_reversed_before_window then 1 else 0 end)
                   + (case when se.entry_type in ('OPENING_PAYABLE', 'OPENING_ADVANCE') then se.period_sign else 0 end)
                 )::numeric * se.balance_delta_minor::numeric
               end
             ), 0::numeric)
           end as opening_balance_num,
           coalesce(sum(
             case
               when v_resolved_period_mode = 'all'
                    and se.entry_type in ('OPENING_PAYABLE', 'DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE', 'ADJUSTMENT_DECREASE')
                 then se.period_sign::numeric * se.balance_delta_minor::numeric
               when v_resolved_period_mode <> 'all'
                    and se.entry_type in ('DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE', 'ADJUSTMENT_DECREASE')
                 then se.period_sign::numeric * se.balance_delta_minor::numeric
               else 0::numeric
             end
           ), 0::numeric) as period_payable_num,
           coalesce(sum(
             case
               when v_resolved_period_mode = 'all'
                    and se.entry_type in ('OPENING_ADVANCE', 'PAYMENT_RECORDED', 'ADVANCE_OFFSET_RECORDED', 'ADVANCE_RECORDED')
                 then se.period_sign::numeric * (-se.balance_delta_minor::numeric)
               when v_resolved_period_mode <> 'all'
                    and se.entry_type in ('PAYMENT_RECORDED', 'ADVANCE_OFFSET_RECORDED', 'ADVANCE_RECORDED')
                 then se.period_sign::numeric * (-se.balance_delta_minor::numeric)
               else 0::numeric
             end
           ), 0::numeric) as period_paid_num,
           coalesce(sum(
             case
               when se.entry_type = 'PAYMENT_RECORDED'
                 then se.period_sign::numeric * (-se.balance_delta_minor::numeric)
               else 0::numeric
             end
           ), 0::numeric) as period_payment_num,
           coalesce(sum(
             case
               when v_resolved_period_mode = 'all'
                    and se.entry_type in ('OPENING_ADVANCE', 'ADVANCE_OFFSET_RECORDED', 'ADVANCE_RECORDED')
                 then se.period_sign::numeric * (-se.balance_delta_minor::numeric)
               when v_resolved_period_mode <> 'all'
                    and se.entry_type in ('ADVANCE_OFFSET_RECORDED', 'ADVANCE_RECORDED')
                 then se.period_sign::numeric * (-se.balance_delta_minor::numeric)
               else 0::numeric
             end
           ), 0::numeric) as period_advance_offset_num,
           coalesce(sum(se.balance_delta_minor::numeric) filter (
             where se.entry_type <> 'REVERSAL'
               and se.is_up_to_end
               and not se.is_reversed_as_of
           ), 0::numeric) as closing_balance_num
      from subledger_entries se
     group by se.partner_kind, se.partner_id, se.ledger_scope, se.project_id, se.accountant_ref, se.contract_type
  ),
  active_entries as (
    select se.entry_id,
           se.partner_kind,
           se.partner_id,
           se.ledger_scope,
           se.project_id,
           se.accountant_ref,
           se.contract_type,
           se.vendor_sequence,
           se.entry_type,
           se.amount_minor,
           se.balance_delta_minor,
           se.effective_date,
           se.due_date
      from subledger_entries se
     where se.entry_type <> 'REVERSAL'
       and (
         (v_resolved_period_mode = 'all' and se.effective_date <= v_today and not se.is_reversed_as_of_today)
         or (v_resolved_period_mode <> 'all' and se.is_up_to_end and not se.is_reversed_as_of)
       )
  ),
  subledger_reductions as (
    select ae.partner_kind,
           ae.partner_id,
           ae.ledger_scope,
           ae.project_id,
           ae.accountant_ref,
           ae.contract_type,
           coalesce(sum(ae.amount_minor::numeric) filter (where ae.balance_delta_minor < 0), 0::numeric) as total_reduction_num
      from active_entries ae
     group by ae.partner_kind, ae.partner_id, ae.ledger_scope, ae.project_id, ae.accountant_ref, ae.contract_type
  ),
  charge_fifo as (
    select ae.entry_id,
           ae.partner_kind,
           ae.partner_id,
           ae.ledger_scope,
           ae.project_id,
           ae.accountant_ref,
           ae.contract_type,
           ae.due_date,
           (
             ae.amount_minor::numeric - greatest(
               0::numeric,
               least(
                 ae.amount_minor::numeric,
                 coalesce(sr.total_reduction_num, 0::numeric) - (
                   sum(ae.amount_minor::numeric) over (
                     partition by ae.partner_kind, ae.partner_id, ae.ledger_scope, ae.project_id, ae.accountant_ref, ae.contract_type
                     order by ae.effective_date asc, ae.vendor_sequence asc
                     rows between unbounded preceding and current row
                   ) - ae.amount_minor::numeric
                 )
               )
             )
           ) as remaining_payable_num
      from active_entries ae
      left join subledger_reductions sr
        on sr.partner_kind = ae.partner_kind
       and sr.partner_id = ae.partner_id
       and sr.ledger_scope = ae.ledger_scope
       and sr.project_id is not distinct from ae.project_id
       and sr.accountant_ref is not distinct from ae.accountant_ref
       and sr.contract_type = ae.contract_type
     where ae.balance_delta_minor > 0
  ),
  subledger_overdue as (
    select cf.partner_kind,
           cf.partner_id,
           cf.ledger_scope,
           cf.project_id,
           cf.accountant_ref,
           cf.contract_type,
           coalesce(sum(cf.remaining_payable_num) filter (
             where cf.remaining_payable_num > 0
               and cf.due_date is not null
               and cf.due_date < v_overdue_cutoff
           ), 0::numeric) as overdue_payable_num,
           count(*) filter (
             where cf.remaining_payable_num > 0
               and cf.due_date is not null
               and cf.due_date < v_overdue_cutoff
           )::integer as overdue_entry_count
      from charge_fifo cf
     group by cf.partner_kind, cf.partner_id, cf.ledger_scope, cf.project_id, cf.accountant_ref, cf.contract_type
  ),
  subledger_rollups as (
    select fs.partner_kind,
           fs.partner_id,
           fc.display_name as partner_display_name,
           fc.active as partner_active,
           fc.tax_type as partner_tax_type,
           fs.ledger_scope,
           fs.project_id,
           p.display_name as project_display_name,
           coalesce(p.active, false) as project_active,
           fs.accountant_ref,
           case
             when fs.accountant_ref is null then null
             else public.vendor_finance__internal_actor_display_name(fs.accountant_ref)
           end as accountant_display_name,
           fs.contract_type,
           coalesce(sem.opening_balance_num, 0::numeric) as opening_balance_num,
           coalesce(sem.period_payable_num, 0::numeric) as period_payable_num,
           coalesce(sem.period_paid_num, 0::numeric) as period_paid_num,
           coalesce(sem.period_payment_num, 0::numeric) as period_payment_num,
           coalesce(sem.period_advance_offset_num, 0::numeric) as period_advance_offset_num,
           coalesce(sem.closing_balance_num, 0::numeric) as current_balance_num,
           coalesce(so.overdue_payable_num, 0::numeric) as overdue_payable_num,
           coalesce(so.overdue_entry_count, 0)::integer as overdue_entry_count,
           coalesce(sem.entry_count, 0)::integer as entry_count,
           coalesce(sem.period_entry_count, 0)::integer as period_entry_count,
           coalesce(sem.has_opening_entry, false) as has_opening_entry,
           sem.last_effective_date,
           sem.last_entry_at,
           rec.last_reconciled_as_of_date
      from filtered_subledgers fs
      join filtered_catalog fc
        on fc.partner_kind = fs.partner_kind
       and fc.partner_id = fs.partner_id
      left join public.direct_entry_projects p on p.project_id = fs.project_id
      left join subledger_entry_metrics sem
        on sem.partner_kind = fs.partner_kind
       and sem.partner_id = fs.partner_id
       and sem.ledger_scope = fs.ledger_scope
       and sem.project_id is not distinct from fs.project_id
       and sem.accountant_ref is not distinct from fs.accountant_ref
       and sem.contract_type = fs.contract_type
      left join subledger_overdue so
        on so.partner_kind = fs.partner_kind
       and so.partner_id = fs.partner_id
       and so.ledger_scope = fs.ledger_scope
       and so.project_id is not distinct from fs.project_id
       and so.accountant_ref is not distinct from fs.accountant_ref
       and so.contract_type = fs.contract_type
      left join lateral (
        select r.as_of_date as last_reconciled_as_of_date
          from public.vendor_finance_reconciliations r
         where r.partner_kind = fs.partner_kind
           and coalesce(r.vendor_id, r.collaborator_id) = fs.partner_id
           and r.ledger_scope = fs.ledger_scope
           and r.project_id is not distinct from fs.project_id
           and r.responsible_accountant_user_id is not distinct from fs.accountant_ref
           and r.contract_type = fs.contract_type
         order by r.as_of_date desc, r.created_at desc, r.reconciliation_id desc
         limit 1
      ) rec on true
  ),
  visible_partners as (
    select fc.partner_kind,
           fc.partner_id,
           fc.display_name,
           fc.active,
           fc.tax_type
      from filtered_catalog fc
     where exists (
             select 1 from subledger_rollups sr
              where sr.partner_kind = fc.partner_kind and sr.partner_id = fc.partner_id
           )
        or (
          p_project_id is null
          and p_accountant_user_id is null
          and p_ledger_scope = 'all'
          and p_contract_type = 'all'
          and (
            v_vis = 'ALL'
            or (
              fc.active = true
              and exists (
                select 1
                  from public.vendor_finance_project_accountants pa
                  join public.direct_entry_projects p
                    on p.project_id = pa.project_id
                   and p.active = true
                 where pa.accountant_user_id = p_app_user_id
                   and pa.valid_from <= v_today
                   and (pa.valid_to is null or pa.valid_to > v_today)
                   and (pa.valid_to is null or pa.valid_to > pa.valid_from)
                   and public.org_department__internal_has_active_membership(pa.accountant_user_id, 'ACCOUNTING', v_today)
              )
            )
          )
        )
  ),
  partner_rollups as (
    select vp.partner_kind,
           vp.partner_id,
           vp.display_name,
           vp.active,
           vp.tax_type,
           coalesce(agg.sub_ledger_count, 0)::integer as sub_ledger_count,
           coalesce(agg.opening_balance_total_num, 0::numeric) as opening_balance_total_num,
           coalesce(agg.period_payable_total_num, 0::numeric) as period_payable_total_num,
           coalesce(agg.period_paid_total_num, 0::numeric) as period_paid_total_num,
           coalesce(agg.payable_total_num, 0::numeric) as payable_total_num,
           coalesce(agg.advance_total_num, 0::numeric) as advance_total_num,
           coalesce(agg.overdue_payable_num, 0::numeric) as overdue_payable_num,
           coalesce(agg.overdue_entry_count, 0)::integer as overdue_entry_count,
           case
             when v_can_view_shared then coalesce(sh.balance_as_of_minor, 0)::bigint
             else 0::bigint
           end as shared_advance_balance_minor,
           case
             when v_can_view_shared then coalesce(sh_cnt.movement_count, 0)::integer
             else 0::integer
           end as shared_advance_movement_count,
           coalesce(agg.single_balance_num, 0::numeric) as single_balance_num,
           coalesce(agg.entry_count, 0)::integer as entry_count,
           coalesce(agg.period_entry_count, 0)::integer as period_entry_count,
           coalesce(agg.has_opening_entry, false) as has_opening_entry,
           agg.last_effective_date,
           agg.last_entry_at,
           agg.last_reconciled_as_of_date,
           coalesce(agg.sub_ledgers_json, '[]'::jsonb) as sub_ledgers_json
      from visible_partners vp
      left join lateral (
        select greatest(
                 0::bigint,
                 pg_catalog.trunc(coalesce(sum(m.balance_delta_minor::numeric), 0::numeric), 0)::bigint
               ) as balance_as_of_minor
          from public.vendor_finance_shared_advance_movements m
         where v_can_view_shared
           and m.partner_kind = vp.partner_kind
           and coalesce(m.vendor_id, m.collaborator_id) = vp.partner_id
           and (v_resolved_period_mode = 'all' or m.effective_date <= v_end)
      ) sh on true
      left join lateral (
        select count(*)::integer as movement_count
          from public.vendor_finance_shared_advance_movements m
         where v_can_view_shared
           and m.partner_kind = vp.partner_kind
           and coalesce(m.vendor_id, m.collaborator_id) = vp.partner_id
      ) sh_cnt on true
      left join lateral (
        select count(*)::integer as sub_ledger_count,
               coalesce(sum(sr.opening_balance_num), 0::numeric) as opening_balance_total_num,
               coalesce(sum(sr.period_payable_num), 0::numeric) as period_payable_total_num,
               coalesce(sum(sr.period_paid_num), 0::numeric) as period_paid_total_num,
               coalesce(sum(sr.current_balance_num) filter (where sr.current_balance_num > 0), 0::numeric) as payable_total_num,
               coalesce(sum((-sr.current_balance_num)) filter (where sr.current_balance_num < 0), 0::numeric) as advance_total_num,
               coalesce(sum(sr.overdue_payable_num), 0::numeric) as overdue_payable_num,
               coalesce(sum(sr.overdue_entry_count), 0)::integer as overdue_entry_count,
               case when count(*) = 1 then max(sr.current_balance_num) else 0::numeric end as single_balance_num,
               coalesce(sum(sr.entry_count), 0)::integer as entry_count,
               coalesce(sum(sr.period_entry_count), 0)::integer as period_entry_count,
               coalesce(bool_or(sr.has_opening_entry), false) as has_opening_entry,
               max(sr.last_effective_date) as last_effective_date,
               max(sr.last_entry_at) as last_entry_at,
               max(sr.last_reconciled_as_of_date) as last_reconciled_as_of_date,
               pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object(
                   'partner_kind', sr.partner_kind,
                   'partner_id', sr.partner_id,
                   'ledger_scope', sr.ledger_scope,
                   'project_id', sr.project_id,
                   'project_display_name', sr.project_display_name,
                   'accountant_ref', sr.accountant_ref,
                   'responsible_accountant_display_name', sr.accountant_display_name,
                   'contract_type', sr.contract_type,
                   'opening_balance_minor', pg_catalog.trunc(sr.opening_balance_num, 0)::text,
                   'period_payable_minor', pg_catalog.trunc(sr.period_payable_num, 0)::text,
                   'period_paid_minor', pg_catalog.trunc(sr.period_paid_num, 0)::text,
                   'period_payment_minor', pg_catalog.trunc(sr.period_payment_num, 0)::text,
                   'period_advance_offset_minor', pg_catalog.trunc(sr.period_advance_offset_num, 0)::text,
                   'period_entry_count', sr.period_entry_count,
                   'current_balance_minor', pg_catalog.trunc(sr.current_balance_num, 0)::text,
                   'balance_direction', case
                     when sr.current_balance_num > 0 then 'PAYABLE'
                     when sr.current_balance_num < 0 then 'ADVANCE'
                     else 'BALANCED'
                   end,
                   'overdue_payable_minor', pg_catalog.trunc(sr.overdue_payable_num, 0)::text,
                   'overdue_entry_count', sr.overdue_entry_count,
                   'entry_count', sr.entry_count,
                   'has_opening_entry', sr.has_opening_entry,
                   'eligible_for_opening', false,
                   'last_reconciled_as_of_date', case
                     when sr.last_reconciled_as_of_date is null then null
                     else sr.last_reconciled_as_of_date::text
                   end
                 )
                 order by
                   (sr.ledger_scope <> 'PROJECT_ACCOUNTANT') asc,
                   pg_catalog.lower(coalesce(sr.project_display_name, '')) asc,
                   coalesce(sr.project_id, '') asc,
                   pg_catalog.lower(coalesce(sr.accountant_display_name, '')) asc,
                   case sr.contract_type
                     when 'SEASONAL' then 1
                     when 'OFFICIAL' then 2
                     else 3
                   end asc
               ) as sub_ledgers_json
          from subledger_rollups sr
         where sr.partner_kind = vp.partner_kind
           and sr.partner_id = vp.partner_id
      ) agg on true
  ),
  filtered_partners as (
    select pr.*
      from partner_rollups pr
     where (
       p_active_filter = 'all'
       or (p_active_filter = 'active' and pr.active = true)
       or (p_active_filter = 'inactive' and pr.active = false)
     )
       and (
       p_balance_filter = 'all'
       or (p_balance_filter = 'payable' and pr.payable_total_num > 0)
       or (p_balance_filter = 'advance' and (pr.advance_total_num > 0 or pr.shared_advance_balance_minor > 0))
       or (p_balance_filter = 'nonzero' and (pr.payable_total_num > 0 or pr.advance_total_num > 0 or pr.shared_advance_balance_minor > 0))
       or (p_balance_filter = 'has_entries' and (pr.entry_count > 0 or pr.shared_advance_movement_count > 0))
       or (p_balance_filter = 'uninitialized' and pr.entry_count = 0 and pr.shared_advance_movement_count = 0)
       or (p_balance_filter = 'overdue' and pr.overdue_payable_num > 0)
     )
       and (not v_overdue_only or pr.overdue_payable_num > 0)
       and (
       v_search is null
       or pr.partner_id ilike '%' || v_search || '%'
       or pr.display_name ilike '%' || v_search || '%'
     )
  ),
  eligible_project_subledgers as (
    select sr.*
      from subledger_rollups sr
     where sr.ledger_scope = 'PROJECT_ACCOUNTANT'
       and sr.project_id is not null
       and (
         p_active_filter = 'all'
         or (p_active_filter = 'active' and sr.partner_active = true)
         or (p_active_filter = 'inactive' and sr.partner_active = false)
       )
       and (
         v_search is null
         or sr.project_id ilike '%' || v_search || '%'
         or sr.project_display_name ilike '%' || v_search || '%'
         or sr.partner_id ilike '%' || v_search || '%'
         or sr.partner_display_name ilike '%' || v_search || '%'
       )
  ),
  project_rollups as (
    select sr.project_id,
           max(sr.project_display_name) as project_display_name,
           bool_or(sr.project_active) as project_active,
           count(distinct (sr.partner_kind || '|' || sr.partner_id))::integer as partner_count,
           count(*)::integer as sub_ledger_count,
           coalesce(sum(sr.opening_balance_num), 0::numeric) as opening_balance_total_num,
           coalesce(sum(sr.period_payable_num), 0::numeric) as period_payable_total_num,
           coalesce(sum(sr.period_paid_num), 0::numeric) as period_paid_total_num,
           coalesce(sum(sr.current_balance_num) filter (where sr.current_balance_num > 0), 0::numeric) as payable_total_num,
           coalesce(sum((-sr.current_balance_num)) filter (where sr.current_balance_num < 0), 0::numeric) as advance_total_num,
           coalesce(sum(sr.overdue_payable_num), 0::numeric) as overdue_payable_num,
           coalesce(sum(sr.overdue_entry_count), 0)::integer as overdue_entry_count,
           coalesce(sum(sr.entry_count), 0)::integer as entry_count,
           coalesce(sum(sr.period_entry_count), 0)::integer as period_entry_count,
           max(sr.last_effective_date) as last_effective_date,
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'partner_kind', sr.partner_kind,
               'partner_id', sr.partner_id,
               'partner_display_name', sr.partner_display_name,
               'partner_active', sr.partner_active,
               'tax_type', sr.partner_tax_type,
               'ledger_scope', sr.ledger_scope,
               'accountant_ref', sr.accountant_ref,
               'responsible_accountant_display_name', sr.accountant_display_name,
               'contract_type', sr.contract_type,
               'opening_balance_minor', pg_catalog.trunc(sr.opening_balance_num, 0)::text,
               'period_payable_minor', pg_catalog.trunc(sr.period_payable_num, 0)::text,
               'period_paid_minor', pg_catalog.trunc(sr.period_paid_num, 0)::text,
               'period_payment_minor', pg_catalog.trunc(sr.period_payment_num, 0)::text,
               'period_advance_offset_minor', pg_catalog.trunc(sr.period_advance_offset_num, 0)::text,
               'period_entry_count', sr.period_entry_count,
               'current_balance_minor', pg_catalog.trunc(sr.current_balance_num, 0)::text,
               'balance_direction', case
                 when sr.current_balance_num > 0 then 'PAYABLE'
                 when sr.current_balance_num < 0 then 'ADVANCE'
                 else 'BALANCED'
               end,
               'overdue_payable_minor', pg_catalog.trunc(sr.overdue_payable_num, 0)::text,
               'overdue_entry_count', sr.overdue_entry_count,
               'entry_count', sr.entry_count,
               'last_reconciled_as_of_date', case
                 when sr.last_reconciled_as_of_date is null then null
                 else sr.last_reconciled_as_of_date::text
               end
             )
             order by
               pg_catalog.abs(sr.current_balance_num) desc,
               sr.partner_kind asc,
               pg_catalog.lower(sr.partner_display_name) asc,
               sr.partner_id asc,
               case sr.contract_type
                 when 'SEASONAL' then 1
                 when 'OFFICIAL' then 2
                 else 3
               end asc
           ) as sub_ledgers_json
      from eligible_project_subledgers sr
     group by sr.project_id
  ),
  filtered_projects as (
    select pj.*
      from project_rollups pj
     where (
       p_balance_filter = 'all'
       or (p_balance_filter = 'payable' and pj.payable_total_num > 0)
       or (p_balance_filter = 'advance' and pj.advance_total_num > 0)
       or (p_balance_filter = 'nonzero' and (pj.payable_total_num > 0 or pj.advance_total_num > 0))
       or (p_balance_filter = 'has_entries' and pj.entry_count > 0)
       or (p_balance_filter = 'uninitialized' and pj.entry_count = 0)
       or (p_balance_filter = 'overdue' and pj.overdue_payable_num > 0)
     )
       and (not v_overdue_only or pj.overdue_payable_num > 0)
  ),
  project_mode_subledgers as (
    select sr.*
      from eligible_project_subledgers sr
     where v_group_by = 'project'
       and sr.project_id in (select fp.project_id from filtered_projects fp)
  ),
  project_mode_legacy_subledgers as (
    select sr.*
      from subledger_rollups sr
     where v_group_by = 'project'
       and sr.ledger_scope = 'LEGACY_UNALLOCATED'
       and p_project_id is null
       and exists (
         select 1
           from filtered_partners fp
          where fp.partner_kind = sr.partner_kind
            and fp.partner_id = sr.partner_id
       )
  ),
  summary_subledgers as (
    select sr.*
      from subledger_rollups sr
     where v_group_by = 'partner'
       and exists (
         select 1
           from filtered_partners fp
          where fp.partner_kind = sr.partner_kind
            and fp.partner_id = sr.partner_id
       )
    union all
    select pms.*
      from project_mode_subledgers pms
    union all
    select pml.*
      from project_mode_legacy_subledgers pml
  ),
  summary_partners as (
    select pr.partner_kind,
           pr.partner_id,
           pr.shared_advance_balance_minor,
           pr.shared_advance_movement_count
      from partner_rollups pr
     where v_group_by = 'project'
       and (
         exists (
           select 1
             from project_mode_subledgers pms
            where pms.partner_kind = pr.partner_kind
              and pms.partner_id = pr.partner_id
         )
         or (
           p_project_id is null
           and exists (
             select 1
               from filtered_partners fp
              where fp.partner_kind = pr.partner_kind
                and fp.partner_id = pr.partner_id
           )
         )
       )
  ),
  summary_partner_stats as (
    select fp.partner_kind,
           fp.partner_id,
           fp.payable_total_num,
           fp.advance_total_num,
           fp.shared_advance_balance_minor,
           fp.shared_advance_movement_count,
           fp.overdue_payable_num,
           fp.entry_count
      from filtered_partners fp
     where v_group_by = 'partner'
    union all
    select sp.partner_kind,
           sp.partner_id,
           coalesce(sum(ss.current_balance_num) filter (where ss.current_balance_num > 0), 0::numeric) as payable_total_num,
           coalesce(sum((-ss.current_balance_num)) filter (where ss.current_balance_num < 0), 0::numeric) as advance_total_num,
           coalesce(max(sp.shared_advance_balance_minor), 0::bigint) as shared_advance_balance_minor,
           coalesce(max(sp.shared_advance_movement_count), 0)::integer as shared_advance_movement_count,
           coalesce(sum(ss.overdue_payable_num), 0::numeric) as overdue_payable_num,
           coalesce(sum(ss.entry_count), 0)::integer as entry_count
      from summary_partners sp
      left join summary_subledgers ss
        on ss.partner_kind = sp.partner_kind
       and ss.partner_id = sp.partner_id
     group by sp.partner_kind, sp.partner_id
  ),
  company_summary as (
    select coalesce((
             select sum(sr.opening_balance_num)
               from summary_subledgers sr
           ), 0::numeric) as total_opening_balance_num,
           coalesce((
             select sum(sr.period_payable_num)
               from summary_subledgers sr
           ), 0::numeric) as total_period_payable_num,
           coalesce((
             select sum(sr.period_paid_num)
               from summary_subledgers sr
           ), 0::numeric) as total_period_paid_num,
           coalesce((
             select sum(sr.current_balance_num)
               from summary_subledgers sr
              where sr.current_balance_num > 0
           ), 0::numeric) as total_payable_num,
           coalesce((
             select sum((-sr.current_balance_num))
               from summary_subledgers sr
              where sr.current_balance_num < 0
           ), 0::numeric) as total_advance_num,
           coalesce(sum(sps.shared_advance_balance_minor::numeric), 0::numeric) as total_shared_advance_num,
           coalesce((
             select sum(sr.current_balance_num)
               from summary_subledgers sr
           ), 0::numeric) as net_balance_num,
           coalesce((
             select sum(sr.overdue_payable_num)
               from summary_subledgers sr
           ), 0::numeric) as total_overdue_payable_num,
           coalesce((
             select sum(sr.overdue_entry_count)
               from summary_subledgers sr
           ), 0)::integer as total_overdue_entry_count,
           count(*) filter (where sps.payable_total_num > 0)::integer as vendors_with_payable_count,
           count(*) filter (where sps.advance_total_num > 0 or sps.shared_advance_balance_minor > 0)::integer as vendors_with_advance_count,
           count(*) filter (where sps.payable_total_num > 0 or sps.advance_total_num > 0 or sps.shared_advance_balance_minor > 0)::integer as vendors_with_nonzero_balance_count,
           count(*) filter (where sps.overdue_payable_num > 0)::integer as partners_with_overdue_count,
           count(*)::integer as total_partner_count,
           count(*) filter (where sps.partner_kind = 'VENDOR')::integer as vendor_count,
           count(*) filter (where sps.partner_kind = 'COLLABORATOR')::integer as collaborator_count,
           count(*) filter (where sps.entry_count = 0 and sps.shared_advance_movement_count = 0)::integer as uninitialized_vendor_count,
           (select count(*)::integer from summary_subledgers) as active_sub_ledger_count
      from summary_partner_stats sps
  ),
  non_project_rollup as (
    select coalesce((select sum(sps.shared_advance_balance_minor::numeric) from summary_partner_stats sps), 0::numeric) as shared_advance_total_num,
           (select count(*)::integer from summary_partner_stats sps where sps.shared_advance_balance_minor > 0) as shared_advance_partner_count,
           coalesce((select sum(sr.current_balance_num) from summary_subledgers sr where sr.ledger_scope = 'LEGACY_UNALLOCATED' and sr.current_balance_num > 0), 0::numeric) as legacy_payable_num,
           coalesce((select sum((-sr.current_balance_num)) from summary_subledgers sr where sr.ledger_scope = 'LEGACY_UNALLOCATED' and sr.current_balance_num < 0), 0::numeric) as legacy_advance_num,
           coalesce((select sum(sr.overdue_payable_num) from summary_subledgers sr where sr.ledger_scope = 'LEGACY_UNALLOCATED'), 0::numeric) as legacy_overdue_payable_num,
           coalesce((select sum(sr.entry_count) from summary_subledgers sr where sr.ledger_scope = 'LEGACY_UNALLOCATED'), 0)::integer as legacy_entry_count
  )
  select pg_catalog.jsonb_build_object(
           'total_opening_balance_minor', pg_catalog.trunc(cs.total_opening_balance_num, 0)::text,
           'total_period_payable_minor', pg_catalog.trunc(cs.total_period_payable_num, 0)::text,
           'total_period_paid_minor', pg_catalog.trunc(cs.total_period_paid_num, 0)::text,
           'total_payable_minor', pg_catalog.trunc(cs.total_payable_num, 0)::text,
           'total_advance_minor', pg_catalog.trunc(cs.total_advance_num, 0)::text,
           'total_shared_advance_minor', pg_catalog.trunc(cs.total_shared_advance_num, 0)::text,
           'net_balance_minor', pg_catalog.trunc(cs.net_balance_num, 0)::text,
           'total_overdue_payable_minor', pg_catalog.trunc(cs.total_overdue_payable_num, 0)::text,
           'overdue_entry_count', cs.total_overdue_entry_count,
           'partners_with_overdue_count', cs.partners_with_overdue_count,
           'vendors_with_payable_count', cs.vendors_with_payable_count,
           'vendors_with_advance_count', cs.vendors_with_advance_count,
           'vendors_with_nonzero_balance_count', cs.vendors_with_nonzero_balance_count,
           'total_vendor_count', cs.total_partner_count,
           'total_partner_count', cs.total_partner_count,
           'vendor_count', cs.vendor_count,
           'collaborator_count', cs.collaborator_count,
           'uninitialized_vendor_count', cs.uninitialized_vendor_count,
           'sub_ledger_count', cs.active_sub_ledger_count
         ),
         pg_catalog.jsonb_build_object(
           'shared_advance_total_minor', pg_catalog.trunc(npr.shared_advance_total_num, 0)::text,
           'shared_advance_partner_count', npr.shared_advance_partner_count,
           'legacy_payable_minor', pg_catalog.trunc(npr.legacy_payable_num, 0)::text,
           'legacy_advance_minor', pg_catalog.trunc(npr.legacy_advance_num, 0)::text,
           'legacy_overdue_payable_minor', pg_catalog.trunc(npr.legacy_overdue_payable_num, 0)::text,
           'legacy_entry_count', npr.legacy_entry_count
         ),
         case
           when v_group_by = 'project' then (select count(*)::integer from filtered_projects)
           else (select count(*)::integer from filtered_partners)
         end,
         case
           when v_group_by = 'partner' then coalesce(
             (
               select pg_catalog.jsonb_agg(
                        pg_catalog.jsonb_build_object(
                          'partner_kind', page_row.partner_kind,
                          'partner_id', page_row.partner_id,
                          'vendor_id', page_row.partner_id,
                          'display_name', page_row.display_name,
                          'active', page_row.active,
                          'tax_type', page_row.tax_type,
                          'sub_ledger_count', page_row.sub_ledger_count,
                          'opening_balance_total_minor', pg_catalog.trunc(page_row.opening_balance_total_num, 0)::text,
                          'period_payable_total_minor', pg_catalog.trunc(page_row.period_payable_total_num, 0)::text,
                          'period_paid_total_minor', pg_catalog.trunc(page_row.period_paid_total_num, 0)::text,
                          'payable_total_minor', pg_catalog.trunc(page_row.payable_total_num, 0)::text,
                          'advance_total_minor', pg_catalog.trunc(page_row.advance_total_num, 0)::text,
                          'shared_advance_balance_minor', page_row.shared_advance_balance_minor::text,
                          'overdue_payable_minor', pg_catalog.trunc(page_row.overdue_payable_num, 0)::text,
                          'overdue_entry_count', page_row.overdue_entry_count,
                          'current_balance_minor', case
                            when page_row.sub_ledger_count = 1 then pg_catalog.trunc(page_row.single_balance_num, 0)::text
                            when page_row.payable_total_num > 0 and page_row.advance_total_num = 0
                              then pg_catalog.trunc(page_row.payable_total_num, 0)::text
                            when page_row.advance_total_num > 0 and page_row.payable_total_num = 0
                              then ('-' || pg_catalog.trunc(page_row.advance_total_num, 0)::text)
                            else '0'
                          end,
                          'balance_direction', case
                            when page_row.payable_total_num > 0 and page_row.advance_total_num > 0 then 'MULTI_LEDGER'
                            when page_row.payable_total_num > 0 then 'PAYABLE'
                            when page_row.advance_total_num > 0 then 'ADVANCE'
                            else 'BALANCED'
                          end,
                          'entry_count', page_row.entry_count,
                          'period_entry_count', page_row.period_entry_count,
                          'has_opening_entry', page_row.has_opening_entry,
                          'eligible_for_opening', false,
                          'last_effective_date', case
                            when page_row.last_effective_date is null then null
                            else page_row.last_effective_date::text
                          end,
                          'last_entry_at', pg_catalog.to_jsonb(page_row.last_entry_at),
                          'last_reconciled_as_of_date', case
                            when page_row.last_reconciled_as_of_date is null then null
                            else page_row.last_reconciled_as_of_date::text
                          end,
                          'sub_ledgers', page_row.sub_ledgers_json
                        )
                        order by
                          ((page_row.payable_total_num + page_row.advance_total_num + page_row.shared_advance_balance_minor::numeric) = 0) asc,
                          (page_row.payable_total_num + page_row.advance_total_num + page_row.shared_advance_balance_minor::numeric) desc,
                          pg_catalog.lower(page_row.display_name) asc,
                          page_row.partner_kind asc,
                          page_row.partner_id asc
                      )
                 from (
                   select f.*
                     from filtered_partners f
                    order by
                      ((f.payable_total_num + f.advance_total_num + f.shared_advance_balance_minor::numeric) = 0) asc,
                      (f.payable_total_num + f.advance_total_num + f.shared_advance_balance_minor::numeric) desc,
                      pg_catalog.lower(f.display_name) asc,
                      f.partner_kind asc,
                      f.partner_id asc
                    limit p_page_size offset v_offset
                 ) page_row
             ),
             '[]'::jsonb
           )
           else '[]'::jsonb
         end,
         case
           when v_group_by = 'project' then coalesce(
             (
               select pg_catalog.jsonb_agg(
                        pg_catalog.jsonb_build_object(
                          'project_id', page_row.project_id,
                          'project_display_name', page_row.project_display_name,
                          'project_active', page_row.project_active,
                          'partner_count', page_row.partner_count,
                          'sub_ledger_count', page_row.sub_ledger_count,
                          'opening_balance_total_minor', pg_catalog.trunc(page_row.opening_balance_total_num, 0)::text,
                          'period_payable_total_minor', pg_catalog.trunc(page_row.period_payable_total_num, 0)::text,
                          'period_paid_total_minor', pg_catalog.trunc(page_row.period_paid_total_num, 0)::text,
                          'payable_total_minor', pg_catalog.trunc(page_row.payable_total_num, 0)::text,
                          'advance_total_minor', pg_catalog.trunc(page_row.advance_total_num, 0)::text,
                          'overdue_payable_minor', pg_catalog.trunc(page_row.overdue_payable_num, 0)::text,
                          'overdue_entry_count', page_row.overdue_entry_count,
                          'entry_count', page_row.entry_count,
                          'period_entry_count', page_row.period_entry_count,
                          'last_effective_date', case
                            when page_row.last_effective_date is null then null
                            else page_row.last_effective_date::text
                          end,
                          'sub_ledgers', page_row.sub_ledgers_json
                        )
                        order by
                          ((page_row.payable_total_num + page_row.advance_total_num) = 0) asc,
                          (page_row.payable_total_num + page_row.advance_total_num) desc,
                          pg_catalog.lower(page_row.project_display_name) asc,
                          page_row.project_id asc
                      )
                 from (
                   select f.*
                     from filtered_projects f
                    order by
                      ((f.payable_total_num + f.advance_total_num) = 0) asc,
                      (f.payable_total_num + f.advance_total_num) desc,
                      pg_catalog.lower(f.project_display_name) asc,
                      f.project_id asc
                    limit p_page_size offset v_offset
                 ) page_row
             ),
             '[]'::jsonb
           )
           else '[]'::jsonb
         end
    into v_summary, v_non_project_summary, v_total, v_vendors, v_projects
    from company_summary cs
    cross join non_project_rollup npr;

  return pg_catalog.jsonb_build_object(
    'authorization_date', v_auth->>'authorization_date',
    'period_window', v_period_window,
    'allowed_actions', pg_catalog.jsonb_build_object(
      'visibility_scope', v_vis,
      'can_view', true,
      'can_record', coalesce((v_auth->>'can_record')::boolean, false),
      'can_reconcile', coalesce((v_auth->>'can_reconcile')::boolean, false),
      'can_manage_project_assignments', coalesce((v_auth->>'can_manage_project_assignments')::boolean, false),
      'can_manage_periods', coalesce((v_auth->>'can_manage_periods')::boolean, false),
      'can_manage_partner_tax_type', coalesce((v_auth->>'can_manage_partner_tax_type')::boolean, false),
      'can_view_shared_advance', v_can_view_shared,
      'can_fund_vendor_advance', coalesce((v_auth->>'can_fund_vendor_advance')::boolean, false),
      'can_record_vendor_refund', coalesce((v_auth->>'can_record_vendor_refund')::boolean, false),
      'can_apply_vendor_advance', coalesce((v_auth->>'can_apply_vendor_advance')::boolean, false),
      'active_assigned_project_count', coalesce((v_auth->>'active_assigned_project_count')::integer, 0)
    ),
    'summary', v_summary,
    'non_project_summary', v_non_project_summary,
    'filters', pg_catalog.jsonb_build_object(
      'search', v_search,
      'active', p_active_filter,
      'balance_filter', p_balance_filter,
      'project_id', p_project_id,
      'accountant_ref', p_accountant_user_id,
      'ledger_scope', p_ledger_scope,
      'contract_type', p_contract_type,
      'partner_kind', v_partner_kind,
      'tax_type', v_tax_type,
      'group_by', v_group_by,
      'overdue_only', v_overdue_only,
      'period_mode', v_requested_period_mode,
      'period_id', v_eff_period_id,
      'month', coalesce(v_month, v_auto_month),
      'from_date', case when v_start is null then null else v_start::text end,
      'to_date', case when v_end is null then null else v_end::text end
    ),
    'page', p_page,
    'page_size', p_page_size,
    'total', coalesce(v_total, 0),
    'has_more', (v_offset + p_page_size) < coalesce(v_total, 0),
    'vendors', v_vendors,
    'projects', v_projects
  );
end;
$function$;

revoke all on function public.vendor_finance_list_vendors(
  uuid, uuid, text, text, text, text, uuid, text, text, integer, integer, text, text, text, boolean, text, uuid, text, date, date
) from public, anon, authenticated, service_role;

grant execute on function public.vendor_finance_list_vendors(
  uuid, uuid, text, text, text, text, uuid, text, text, integer, integer, text, text, text, boolean, text, uuid, text, date, date
) to service_role;

-- =============================================================================
-- SECTION 4: Ownership Alignment
-- =============================================================================
do $owner_align$
declare
  v_base_owner_oid oid;
  v_base_owner name;
  v_base_owner_bypassrls boolean := false;
  v_sig text;
  v_oid oid;
  v_proc_owner oid;
  v_all_sigs constant text[] := array[
    'public.recruitment_post__internal_resolve_contact(public.recruitment_project_briefs)',
    'public.recruitment_post__internal_projection(public.recruitment_project_briefs, uuid)',
    'public.recruitment_post__internal_portal_item(uuid, boolean)',
    'public.recruitment_post_portal_item(uuid)',
    'public.recruitment_post_public_portal_list_v1(jsonb)',
    'public.recruitment_post_public_portal_get_v2(text, boolean)',
    'public.partner_vendor_finance_overview(uuid, uuid, text, text, text, uuid, text, date, date)',
    'public.vendor_finance_list_vendors(uuid, uuid, text, text, text, text, uuid, text, text, integer, integer, text, text, text, boolean, text, uuid, text, date, date)'
  ];
begin
  select c.relowner, r.rolname, (r.rolsuper or r.rolbypassrls)
    into v_base_owner_oid, v_base_owner, v_base_owner_bypassrls
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entries'::pg_catalog.regclass;

  if v_base_owner is null or v_base_owner_oid is null or not coalesce(v_base_owner_bypassrls, false) then
    raise exception 'Migration 362 owner_align failed: base owner missing or lacks BYPASSRLS'
      using errcode = '55000';
  end if;

  foreach v_sig in array v_all_sigs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Migration 362 owner_align failed: missing routine %', v_sig
        using errcode = '55000';
    end if;
    select p.proowner into v_proc_owner from pg_catalog.pg_proc p where p.oid = v_oid;
    if pg_catalog.pg_has_role(current_user, v_base_owner_oid, 'SET')
       and v_proc_owner is distinct from v_base_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_base_owner);
    end if;
  end loop;
end
$owner_align$;

-- =============================================================================
-- SECTION 5: Fail-Closed Security, Zero-Overload & ACL Postcheck
-- =============================================================================
do $postcheck$
declare
  v_sig text;
  v_oid oid;
  v_rec record;
  v_fn_name text;
  v_overload_count integer;
  v_bad_internal_count integer := 0;
  v_public_sigs constant text[] := array[
    'public.recruitment_post_public_portal_list_v1(jsonb)',
    'public.recruitment_post_public_portal_get_v1(text)',
    'public.recruitment_post_public_portal_get_v2(text, boolean)',
    'public.partner_vendor_finance_overview(uuid, uuid, text, text, text, uuid, text, date, date)',
    'public.vendor_finance_list_vendors(uuid, uuid, text, text, text, text, uuid, text, text, integer, integer, text, text, text, boolean, text, uuid, text, date, date)'
  ];
  v_internal_definer_sigs constant text[] := array[
    'public.recruitment_post__internal_resolve_contact(public.recruitment_project_briefs)',
    'public.recruitment_post__internal_projection(public.recruitment_project_briefs, uuid)',
    'public.recruitment_post__internal_portal_item(uuid, boolean)'
  ];
  v_internal_invoker_sigs constant text[] := array[
    'public.recruitment_post_portal_item(uuid)'
  ];
  v_unique_fn_names constant text[] := array[
    'partner_vendor_finance_overview',
    'vendor_finance_list_vendors',
    'recruitment_post_public_portal_list_v1',
    'recruitment_post_public_portal_get_v1',
    'recruitment_post_public_portal_get_v2',
    'recruitment_post_portal_item'
  ];
begin
  if pg_catalog.to_regprocedure('public.partner_vendor_finance_overview(uuid, uuid, text, text)') is not null then
    raise exception 'Migration 362 postcheck failed: retired 4-arg partner_vendor_finance_overview still exists'
      using errcode = '55000';
  end if;

  foreach v_fn_name in array v_unique_fn_names loop
    select count(*)::integer
      into v_overload_count
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname = v_fn_name;
    if v_overload_count <> 1 then
      raise exception 'Migration 362 postcheck failed: expected exactly 1 overload for %, got %', v_fn_name, v_overload_count
        using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_public_sigs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Migration 362 postcheck failed: missing public RPC %', v_sig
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
      raise exception 'Migration 362 postcheck failed: definer/search_path/BYPASSRLS invalid on %', v_sig
        using errcode = '55000';
    end if;
    if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'Migration 362 postcheck failed: ACL invalid on %', v_sig
        using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_internal_definer_sigs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Migration 362 postcheck failed: missing internal helper %', v_sig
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
      raise exception 'Migration 362 postcheck failed: definer/search_path/BYPASSRLS invalid on internal %', v_sig
        using errcode = '55000';
    end if;
    if pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'Migration 362 postcheck failed: non-zero grant on internal helper %', v_sig
        using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_internal_invoker_sigs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Migration 362 postcheck failed: missing helper %', v_sig
        using errcode = '55000';
    end if;
    select p.proconfig into v_rec from pg_catalog.pg_proc p where p.oid = v_oid;
    if not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[]))) then
      raise exception 'Migration 362 postcheck failed: search_path invalid on helper %', v_sig
        using errcode = '55000';
    end if;
    if pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'Migration 362 postcheck failed: non-zero grant on helper %', v_sig
        using errcode = '55000';
    end if;
  end loop;

  select count(*)::integer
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
    raise exception 'Migration 362 postcheck failed: % internal helper(s) have unexpected EXECUTE grants', v_bad_internal_count
      using errcode = '55000';
  end if;
end
$postcheck$;

commit;

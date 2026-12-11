-- Migration #330: CRM Appointment Due Sync, Stale Overdue Repair & Latest Appointment Projection
-- Scope (Draft PR #99):
--   1. Idempotent data repair:
--      a) Clear or recalculate stale next_action_due_at on open ASSIGNED care cycles whose
--         appointments have already moved to COMPLETED / NO_SHOW / CANCELLED (when no newer
--         contact attempt scheduled that due timestamp) or when stage = 'PENDING_INTAKE'.
--      b) Localize legacy English match_confidence_note ('Opened via INTERVIEW appointment' /
--         'Opened via JOINING appointment') on crm_conversions to Vietnamese.
--   2. public.crm_upsert_appointment_v1 (13 args, exact signature preserved, service_role only):
--      - Recalculates crm_care_cycles.next_action_due_at when an appointment transitions to
--        COMPLETED / NO_SHOW / CANCELLED (to the earliest remaining SCHEDULED appointment on
--        that cycle, or NULL if none remain and next_action_due_at belonged to the appointment
--        or is already <= clock_timestamp()).
--      - Writes Vietnamese match_confidence_note ('Mở bảo hộ theo lịch hẹn phỏng vấn') for
--        newly opened TIER2_HANDOFF_PHONE conversions.
--   3. public.crm_list_care_cycles_v4 (24 args, exact signature preserved, service_role only):
--      - Excludes stage = 'PENDING_INTAKE' from p_only_overdue and v_schedule_filter = 'OVERDUE'.
--      - Projects 3 additive fields per item: latest_appointment_kind,
--        latest_appointment_status, latest_appointment_at (masked to null on unowned QUEUED rows).

-- =============================================================================
-- 1. Idempotent Data Repair
-- =============================================================================

update public.crm_care_cycles c
   set next_action_due_at = (
         select pg_catalog.min(a_open.scheduled_at)
           from public.crm_appointments a_open
          where a_open.care_cycle_id = c.care_cycle_id
            and a_open.status = 'SCHEDULED'
       ),
       version = c.version + 1
 where c.queue_state = 'ASSIGNED'
   and c.next_action_due_at is not null
   and not exists (
     select 1
       from public.crm_appointments a_match_open
      where a_match_open.care_cycle_id = c.care_cycle_id
        and a_match_open.status = 'SCHEDULED'
        and a_match_open.scheduled_at = c.next_action_due_at
   )
   and (
     c.stage = 'PENDING_INTAKE'
     or (
       exists (
         select 1
           from public.crm_appointments a_closed
          where a_closed.care_cycle_id = c.care_cycle_id
            and a_closed.status in ('COMPLETED', 'NO_SHOW', 'CANCELLED')
            and (
              a_closed.scheduled_at = c.next_action_due_at
              or c.next_action_due_at <= pg_catalog.clock_timestamp()
            )
       )
       and not exists (
         select 1
           from public.crm_contact_attempts att
          where att.care_cycle_id = c.care_cycle_id
            and att.next_action_due_at = c.next_action_due_at
            and att.created_at > coalesce(
              (
                select pg_catalog.max(a_last_closed.updated_at)
                  from public.crm_appointments a_last_closed
                 where a_last_closed.care_cycle_id = c.care_cycle_id
                   and a_last_closed.status in ('COMPLETED', 'NO_SHOW', 'CANCELLED')
              ),
              '-infinity'::timestamptz
            )
       )
     )
   );

update public.crm_conversions cv
   set match_confidence_note = 'Mở bảo hộ theo lịch hẹn phỏng vấn',
       version = cv.version + 1
 where cv.match_confidence_note in (
   'Opened via INTERVIEW appointment',
   'Opened via JOINING appointment'
 );

-- =============================================================================
-- 2. public.crm_upsert_appointment_v1 (13 args, exact signature)
-- =============================================================================

create or replace function public.crm_upsert_appointment_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_care_cycle_id uuid,
  p_appointment_id uuid default null,
  p_expected_version integer default null,
  p_appointment_kind text default 'CALLBACK',
  p_status text default 'SCHEDULED',
  p_scheduled_at timestamptz default null,
  p_target_project_id text default null,
  p_target_industrial_park_id uuid default null,
  p_handoff_phone text default null,
  p_note text default null,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_can_manage boolean;
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'UPSERT_APPOINTMENT';
  v_auth_date date := public.direct_entry_authorization_date();
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_kind text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_appointment_kind, 'CALLBACK')));
  v_status text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_status, 'SCHEDULED')));
  v_project_id text := nullif(pg_catalog.btrim(p_target_project_id), '');
  v_handoff_phone text;
  v_effective_handoff_phone text;
  v_effective_project_id text;
  v_note text := nullif(pg_catalog.btrim(p_note), '');
  v_scheduled_date_vn date;
  v_cycle public.crm_care_cycles%rowtype;
  v_existing_appt public.crm_appointments%rowtype;
  v_saved_appt public.crm_appointments%rowtype;
  v_remaining_scheduled_at timestamptz;
  v_next_due_at timestamptz;
  v_policy public.crm_policy_settings%rowtype;
  v_protection_expires timestamptz;
  v_conv public.crm_conversions%rowtype;
  v_retro_entry_id uuid;
  v_pm_app_user_id uuid;
  v_contact_name text;
  v_contact_phone text;
  v_project_name text;
  v_advisor_name text;
  v_vn_time_str text;
  v_notif_title text;
  v_notif_body text;
  v_notif_event_key text;
  v_hash text;
  v_replayed jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  if p_care_cycle_id is null or p_scheduled_at is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_kind not in ('CALLBACK', 'INTERVIEW') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_status not in ('SCHEDULED', 'COMPLETED', 'NO_SHOW', 'CANCELLED') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_handoff_phone is not null and pg_catalog.btrim(p_handoff_phone) <> '' then
    v_handoff_phone := public.crm__internal_normalize_phone(p_handoff_phone);
    if v_handoff_phone is null then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
  end if;
  if v_note is not null and pg_catalog.char_length(v_note) > 1000 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_project_id is not null and not exists (select 1 from public.direct_entry_projects p where p.project_id = v_project_id) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_target_industrial_park_id is not null and not exists (select 1 from public.industrial_parks ip where ip.industrial_park_id = p_target_industrial_park_id) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_scheduled_date_vn := (p_scheduled_at at time zone 'Asia/Ho_Chi_Minh')::date;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'care_cycle_id', p_care_cycle_id,
      'appointment_id', p_appointment_id,
      'expected_version', p_expected_version,
      'appointment_kind', v_kind,
      'status', v_status,
      'scheduled_at', p_scheduled_at,
      'target_project_id', v_project_id,
      'target_industrial_park_id', p_target_industrial_park_id,
      'handoff_phone', v_handoff_phone,
      'note', v_note
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  select c.*
    into v_cycle
    from public.crm_care_cycles c
   where c.care_cycle_id = p_care_cycle_id
   for update;

  if not found then
    raise exception 'CARE_CYCLE_NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_cycle.queue_state <> 'ASSIGNED' then
    raise exception 'CYCLE_MUST_BE_ASSIGNED' using errcode = 'PT409';
  end if;
  if not v_can_manage and v_cycle.assigned_app_user_id <> p_app_user_id then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  -- Default handoff_phone for INTERVIEW (SCHEDULED/COMPLETED) from contact primary phone when blank
  if v_kind = 'INTERVIEW' and v_status in ('SCHEDULED', 'COMPLETED') and v_handoff_phone is null then
    select cp.phone_normalized
      into v_handoff_phone
      from public.crm_contact_phones cp
     where cp.contact_id = v_cycle.contact_id
       and cp.active = true
     order by cp.is_primary desc, cp.created_at asc
     limit 1;
  end if;

  if p_appointment_id is null then
    insert into public.crm_appointments (
      care_cycle_id, contact_id, appointment_kind, status,
      scheduled_at, scheduled_date_vn,
      target_project_id, target_industrial_park_id,
      handoff_phone_normalized, note, created_by_app_user_id
    ) values (
      v_cycle.care_cycle_id, v_cycle.contact_id, v_kind, v_status,
      p_scheduled_at, v_scheduled_date_vn,
      coalesce(v_project_id, v_cycle.target_project_id),
      coalesce(p_target_industrial_park_id, v_cycle.target_industrial_park_id),
      v_handoff_phone, v_note, p_app_user_id
    ) returning * into v_saved_appt;
  else
    if p_expected_version is null or p_expected_version < 1 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;

    select a.*
      into v_existing_appt
      from public.crm_appointments a
     where a.appointment_id = p_appointment_id
       and a.care_cycle_id = p_care_cycle_id
     for update;

    if not found then
      raise exception 'APPOINTMENT_NOT_FOUND' using errcode = 'P0002';
    end if;
    if v_existing_appt.version <> p_expected_version then
      raise exception 'VERSION_CONFLICT'
        using errcode = 'PT409',
              detail = pg_catalog.jsonb_build_object('current_version', v_existing_appt.version)::text;
    end if;

    update public.crm_appointments a
       set appointment_kind = v_kind,
           status = v_status,
           scheduled_at = p_scheduled_at,
           scheduled_date_vn = v_scheduled_date_vn,
           target_project_id = coalesce(v_project_id, a.target_project_id),
           target_industrial_park_id = coalesce(p_target_industrial_park_id, a.target_industrial_park_id),
           handoff_phone_normalized = coalesce(v_handoff_phone, a.handoff_phone_normalized),
           note = v_note,
           version = a.version + 1
     where a.appointment_id = p_appointment_id
     returning * into v_saved_appt;
  end if;

  if v_status = 'SCHEDULED' then
    v_next_due_at := p_scheduled_at;
  else
    select pg_catalog.min(a.scheduled_at)
      into v_remaining_scheduled_at
      from public.crm_appointments a
     where a.care_cycle_id = v_cycle.care_cycle_id
       and a.status = 'SCHEDULED';

    if v_remaining_scheduled_at is not null then
      v_next_due_at := v_remaining_scheduled_at;
    elsif v_cycle.next_action_due_at is null then
      v_next_due_at := null;
    elsif (
      (v_existing_appt.appointment_id is not null and v_cycle.next_action_due_at = v_existing_appt.scheduled_at)
      or v_cycle.next_action_due_at = p_scheduled_at
      or v_cycle.next_action_due_at <= v_now
    ) then
      v_next_due_at := null;
    else
      v_next_due_at := v_cycle.next_action_due_at;
    end if;
  end if;

  update public.crm_care_cycles c
     set stage = case
           when v_kind = 'INTERVIEW' and v_status in ('SCHEDULED', 'COMPLETED') and c.stage in ('NEW', 'CONTACTING')
             then 'INTERVIEW_SCHEDULED'
           else c.stage
         end,
         target_project_id = coalesce(v_project_id, c.target_project_id),
         target_industrial_park_id = coalesce(p_target_industrial_park_id, c.target_industrial_park_id),
         next_action_due_at = v_next_due_at,
         version = c.version + 1
   where c.care_cycle_id = v_cycle.care_cycle_id
   returning * into v_cycle;

  v_effective_project_id := coalesce(v_project_id, v_saved_appt.target_project_id, v_cycle.target_project_id);
  v_effective_handoff_phone := coalesce(v_saved_appt.handoff_phone_normalized, v_handoff_phone);

  if v_kind = 'INTERVIEW' and v_status in ('SCHEDULED', 'COMPLETED') then
    select * into v_policy from public.crm_policy_settings p where p.policy_key = 'DEFAULT';
    v_protection_expires := public.crm__internal_cycle_protection_expires_at(v_cycle.care_cycle_id);

    select cv.*
      into v_conv
      from public.crm_conversions cv
     where cv.care_cycle_id = v_cycle.care_cycle_id
       and cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE', 'CONFIRMED')
     for update;

    if not found then
      insert into public.crm_conversions (
        care_cycle_id, contact_id,
        marketing_owner_app_user_id, marketing_owner_person_id,
        match_tier, status, protection_expires_at,
        worker_id, target_project_id, match_confidence_note
      ) values (
        v_cycle.care_cycle_id, v_cycle.contact_id,
        v_cycle.assigned_app_user_id, v_cycle.assigned_person_id,
        'TIER2_HANDOFF_PHONE', 'WAITING_ENTRY', v_protection_expires,
        (select ct.worker_id from public.crm_contacts ct where ct.contact_id = v_cycle.contact_id),
        v_effective_project_id,
        'Mở bảo hộ theo lịch hẹn phỏng vấn'
      ) returning * into v_conv;
    elsif v_conv.status <> 'CONFIRMED' then
      update public.crm_conversions cv
         set protection_expires_at = greatest(cv.protection_expires_at, v_protection_expires),
             target_project_id = coalesce(v_effective_project_id, cv.target_project_id),
             version = cv.version + 1
       where cv.conversion_id = v_conv.conversion_id
       returning * into v_conv;
    end if;

    -- Retroactive match within +/- handoff_auto_match_days against eligible active submitted entries
    if v_conv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE') then
      for v_retro_entry_id in
        select e.entry_id
          from public.direct_entries e
          join public.direct_entry_submissions s
            on s.submission_id = e.submission_id
           and s.state = 'SUBMITTED'
          left join public.worker_profiles wp
            on wp.worker_id = e.worker_id
         where e.voided_at is null
           and e.deleted_at is null
           and public.crm__internal_entry_eligible_for_cycle(e.entry_id, v_cycle.care_cycle_id)
           and pg_catalog.abs(e.first_work_date - v_scheduled_date_vn) <= v_policy.handoff_auto_match_days
           and not exists (
             select 1 from public.crm_conversions cx
              where cx.entry_id = e.entry_id
                and cx.status = 'CONFIRMED'
           )
           and (
             (v_conv.worker_id is not null and e.worker_id = v_conv.worker_id)
             or (
               v_effective_handoff_phone is not null
               and coalesce(
                 public.crm__internal_normalize_phone(wp.phone),
                 case
                   when e.worker_details->'phone'->>'state' = 'provided'
                     then public.crm__internal_normalize_phone(e.worker_details->'phone'->>'value')
                   else null
                 end
               ) = v_effective_handoff_phone
             )
             or (
               v_effective_project_id = e.project_id
               and public.crm__internal_fold_vietnamese(
                     coalesce(wp.display_name, e.worker_details->>'display_name')
                   ) = (select ct.full_name_folded from public.crm_contacts ct where ct.contact_id = v_cycle.contact_id)
             )
           )
         order by (e.intake_confirmation_status = 'CONFIRMED') desc,
                  pg_catalog.abs(e.first_work_date - v_scheduled_date_vn) asc,
                  e.created_at desc
         limit 5
      loop
        perform public.crm__internal_sync_entry_conversion(v_retro_entry_id);
        select cv.* into v_conv
          from public.crm_conversions cv
         where cv.conversion_id = v_conv.conversion_id;
        exit when v_conv.status = 'CONFIRMED';
      end loop;
    end if;

    select c.* into v_cycle from public.crm_care_cycles c where c.care_cycle_id = v_cycle.care_cycle_id;
  end if;

  -- PM Project Appointment Alert: notify active internal PMs of effective project
  if v_kind = 'INTERVIEW' and v_status = 'SCHEDULED' and v_effective_project_id is not null then
    select ct.full_name
      into v_contact_name
      from public.crm_contacts ct
     where ct.contact_id = v_cycle.contact_id;

    v_contact_phone := coalesce(
      v_effective_handoff_phone,
      (
        select cp.phone_normalized
          from public.crm_contact_phones cp
         where cp.contact_id = v_cycle.contact_id
           and cp.active = true
         order by cp.is_primary desc, cp.created_at asc
         limit 1
      ),
      'chưa có SĐT'
    );

    select coalesce(prj.display_name, v_effective_project_id)
      into v_project_name
      from public.direct_entry_projects prj
     where prj.project_id = v_effective_project_id;

    v_advisor_name := public.crm__internal_resolve_user_display_name(
      coalesce(v_cycle.assigned_app_user_id, p_app_user_id)
    );

    v_vn_time_str := pg_catalog.to_char(v_saved_appt.scheduled_at at time zone 'Asia/Ho_Chi_Minh', 'DD/MM/YYYY HH24:MI');
    v_notif_event_key := 'appt:' || v_saved_appt.appointment_id::text || ':v:' || v_saved_appt.version::text;
    v_notif_title := pg_catalog.left(
      'Lịch hẹn PV / ra cổng: ' || coalesce(v_contact_name, 'Ứng viên') || ' — ' || coalesce(v_project_name, v_effective_project_id),
      300
    );
    v_notif_body := pg_catalog.left(
      'Ứng viên ' || coalesce(v_contact_name, 'Ứng viên')
      || ' (SĐT: ' || v_contact_phone || ') hẹn phỏng vấn / ra cổng lúc ' || v_vn_time_str
      || ' tại dự án ' || coalesce(v_project_name, v_effective_project_id)
      || ' (NV tư vấn: ' || coalesce(v_advisor_name, 'NVTD')
      || '). Vui lòng chuẩn bị đón tiếp ứng viên tại cổng.'
      || case when v_saved_appt.note is not null then ' Ghi chú: ' || v_saved_appt.note else '' end,
      2000
    );

    for v_pm_app_user_id in
      select distinct u.app_user_id
        from public.direct_entry_project_manager_assignments a
        join public.direct_entry_app_user_recruiter_links rl
          on rl.recruiter_id = a.manager_recruiter_id
         and rl.is_current = true
         and rl.verified = true
         and not rl.suspended_by_account_disable
        join public.direct_entry_app_users u
          on u.app_user_id = rl.app_user_id
         and u.enabled = true
       where a.project_id = v_effective_project_id
         and a.is_current = true
         and a.revoked_at is null
         and public.salary_advance__internal_is_effective_project_manager(
               u.app_user_id,
               a.project_id,
               v_auth_date
             )
         and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
         and not public.crm__internal_is_bod_viewer_only(u.app_user_id)
         and u.app_user_id <> p_app_user_id
       order by u.app_user_id asc
    loop
      insert into public.crm_notifications (
        recipient_app_user_id, kind, event_key,
        care_cycle_id, appointment_id, project_id,
        title, body, deep_link_path
      ) values (
        v_pm_app_user_id,
        'PROJECT_APPOINTMENT',
        v_notif_event_key,
        v_cycle.care_cycle_id,
        v_saved_appt.appointment_id,
        v_effective_project_id,
        v_notif_title,
        v_notif_body,
        case
          when public.crm__internal_user_can_operate_leads(v_pm_app_user_id) then '/crm'
          else '/direct-entry/workers'
        end
      )
      on conflict (recipient_app_user_id, event_key) do update
        set care_cycle_id = excluded.care_cycle_id,
            appointment_id = excluded.appointment_id,
            project_id = excluded.project_id,
            title = excluded.title,
            body = excluded.body,
            deep_link_path = excluded.deep_link_path,
            read_at = null;
    end loop;
  end if;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'appointment_id', v_saved_appt.appointment_id,
      'care_cycle_id', v_cycle.care_cycle_id,
      'conversion_id', v_conv.conversion_id,
      'conversion_status', v_conv.status,
      'cycle_stage', v_cycle.stage,
      'cycle_queue_state', v_cycle.queue_state,
      'version', v_saved_appt.version
    )
  );
end;
$function$;

revoke all on function public.crm_upsert_appointment_v1(
  uuid, uuid, uuid, uuid, integer, text, text, timestamptz, text, uuid, text, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_upsert_appointment_v1(
  uuid, uuid, uuid, uuid, integer, text, text, timestamptz, text, uuid, text, text, text
) to service_role;

-- =============================================================================
-- 3. public.crm_list_care_cycles_v4 (24 args, exact signature)
-- =============================================================================

create or replace function public.crm_list_care_cycles_v4(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_queue_state text default null,
  p_stage text default null,
  p_source_channel text default null,
  p_assigned_app_user_id uuid default null,
  p_target_project_id text default null,
  p_target_industrial_park_id uuid default null,
  p_campaign_id uuid default null,
  p_search text default null,
  p_only_overdue boolean default false,
  p_only_new_inbound boolean default false,
  p_only_reapplied_dnc boolean default false,
  p_page integer default 1,
  p_page_size integer default 20,
  p_tag_ids uuid[] default null,
  p_schedule_filter text default null,
  p_pool_bucket text default 'ALL',
  p_pool_view text default null,
  p_offboarding_origin_kind text default null,
  p_min_off_days integer default null,
  p_only_with_phone boolean default null,
  p_only_stop_care_proposed boolean default false,
  p_stop_care_reason_code text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_can_manage boolean;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today_vn date := (v_now at time zone 'Asia/Ho_Chi_Minh')::date;
  v_auth_date date := public.direct_entry_authorization_date();
  v_queue_state text := nullif(pg_catalog.upper(pg_catalog.btrim(p_queue_state)), '');
  v_stage text := nullif(pg_catalog.upper(pg_catalog.btrim(p_stage)), '');
  v_source_channel text := nullif(pg_catalog.upper(pg_catalog.btrim(p_source_channel)), '');
  v_project_id text := nullif(pg_catalog.btrim(p_target_project_id), '');
  v_schedule_filter text := nullif(pg_catalog.upper(pg_catalog.btrim(p_schedule_filter)), '');
  v_pool_bucket text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_pool_bucket, 'ALL')));
  v_pool_view text := nullif(pg_catalog.upper(pg_catalog.btrim(p_pool_view)), '');
  v_offboarding_origin_kind text := nullif(pg_catalog.upper(pg_catalog.btrim(p_offboarding_origin_kind)), '');
  v_stop_care_reason_code text := nullif(pg_catalog.upper(pg_catalog.btrim(p_stop_care_reason_code)), '');
  v_only_with_phone boolean := coalesce(p_only_with_phone, false);
  v_only_stop_care_proposed boolean := coalesce(p_only_stop_care_proposed, false);
  v_tag_ids uuid[] := coalesce(
    array(select distinct x from unnest(coalesce(p_tag_ids, array[]::uuid[])) as x where x is not null),
    array[]::uuid[]
  );
  v_has_tag_filter boolean := coalesce(pg_catalog.array_length(v_tag_ids, 1), 0) > 0;
  v_search_folded text := nullif(public.crm__internal_fold_vietnamese(p_search), '');
  v_search_digits text := nullif(pg_catalog.regexp_replace(coalesce(p_search, ''), '[^0-9]+', '', 'g'), '');
  v_page integer := coalesce(p_page, 1);
  v_page_size integer := coalesce(p_page_size, 20);
  v_offset bigint;
  v_total_count integer := 0;
  v_total_pages integer := 0;
  v_items jsonb := '[]'::jsonb;
  v_pool_counts jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  if v_queue_state is not null and v_queue_state not in ('QUEUED', 'ASSIGNED', 'CLOSED', 'OPEN') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_stage is not null and v_stage not in ('NEW', 'CONTACTING', 'INTERVIEW_SCHEDULED', 'PENDING_INTAKE', 'CONVERTED', 'CLOSED_NO_CONVERT') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_source_channel is not null and v_source_channel not in ('MANUAL', 'WEB_PORTAL', 'ZALO_OA', 'FACEBOOK', 'OFFBOARDING', 'OTHER') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_schedule_filter is not null and v_schedule_filter not in ('OVERDUE', 'TODAY', 'TOMORROW', 'NEXT_7_DAYS', 'SCHEDULED', 'UNSCHEDULED', 'UNWORKED') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_pool_bucket not in ('GENERAL', 'VENDOR_OFFBOARDING', 'ALL') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_pool_view is not null and v_pool_view not in ('COMMON_POOL', 'ASSIGNED', 'STOP_CARE', 'MINE') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_offboarding_origin_kind is not null and v_offboarding_origin_kind not in ('HRP_DIRECT', 'HRP_CTV', 'VENDOR') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_min_off_days is not null and p_min_off_days not between 0 and 3650 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_stop_care_reason_code is not null and v_stop_care_reason_code not in (
    'UNREACHABLE_OR_WRONG_NUMBER',
    'NO_LONGER_INTERESTED',
    'HAS_STABLE_JOB',
    'DISCIPLINARY_OR_INELIGIBLE',
    'OTHER'
  ) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_page < 1 or v_page_size not between 1 and 100 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if not v_can_manage then
    if v_pool_bucket = 'VENDOR_OFFBOARDING'
       or v_pool_view in ('COMMON_POOL', 'STOP_CARE')
       or v_offboarding_origin_kind = 'VENDOR'
       or (p_assigned_app_user_id is not null and p_assigned_app_user_id is distinct from p_app_user_id) then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
  end if;

  v_offset := (v_page::bigint - 1) * v_page_size::bigint;

  if v_can_manage then
    select pg_catalog.jsonb_build_object(
      'common_pool_queued', pg_catalog.count(*) filter (where c.queue_state = 'QUEUED' and not c.archived_to_stop_care)::integer,
      'general_queued', pg_catalog.count(*) filter (where c.queue_state = 'QUEUED' and not c.archived_to_stop_care and c.offboarding_origin_kind is distinct from 'VENDOR')::integer,
      'vendor_offboarding_queued', pg_catalog.count(*) filter (where c.queue_state = 'QUEUED' and not c.archived_to_stop_care and c.offboarding_origin_kind = 'VENDOR')::integer,
      'assigned_active', pg_catalog.count(*) filter (where c.queue_state = 'ASSIGNED' and not c.archived_to_stop_care)::integer,
      'stop_care_proposed_count', pg_catalog.count(*) filter (where c.queue_state = 'ASSIGNED' and not c.archived_to_stop_care and c.stop_care_proposed_at is not null)::integer,
      'stop_care_archived', pg_catalog.count(*) filter (where c.archived_to_stop_care = true)::integer
    )
      into v_pool_counts
      from public.crm_care_cycles c;
  else
    v_pool_counts := pg_catalog.jsonb_build_object(
      'common_pool_queued', 0,
      'general_queued', 0,
      'vendor_offboarding_queued', 0,
      'assigned_active', 0,
      'stop_care_proposed_count', 0,
      'stop_care_archived', 0
    );
  end if;

  with filtered as (
    select
      c.care_cycle_id,
      c.contact_id,
      c.queue_state,
      c.stage,
      c.assigned_app_user_id,
      c.assigned_person_id,
      c.assigned_at,
      c.assignment_origin,
      c.priority_reclaim_due_at,
      c.previous_assigned_app_user_id,
      c.last_reclaim_reason,
      c.reclaimed_to_pool_count,
      c.offboarding_origin_kind,
      c.offboarding_partner_name,
      c.offboarding_last_project_id,
      c.offboarding_last_off_date,
      c.offboarding_leave_reason,
      c.stop_care_proposed_at,
      c.stop_care_proposed_by_app_user_id,
      c.stop_care_proposed_reason_code,
      c.stop_care_proposed_note,
      c.archived_to_stop_care,
      c.stop_care_at,
      c.stop_care_by_app_user_id,
      c.stop_care_reason_code,
      c.stop_care_note,
      c.first_attempt_at,
      c.last_attempt_at,
      c.last_meaningful_touch_at,
      c.last_outcome_code,
      c.next_action_due_at,
      c.latest_source_channel,
      c.latest_source_at,
      c.target_project_id,
      c.target_industrial_park_id,
      c.target_brief_id,
      c.has_new_inbound_touch,
      c.reapplied_after_dnc,
      c.close_reason_code,
      c.closed_at,
      c.version,
      c.created_at,
      ct.full_name,
      ct.do_not_contact,
      ct.worker_id,
      wp.worker_code
    from public.crm_care_cycles c
    join public.crm_contacts ct
      on ct.contact_id = c.contact_id
    left join public.worker_profiles wp
      on wp.worker_id = ct.worker_id
    where (
            v_can_manage
            or (c.assigned_app_user_id = p_app_user_id and not c.archived_to_stop_care)
          )
      and (
        (v_pool_view = 'COMMON_POOL' and c.queue_state = 'QUEUED' and not c.archived_to_stop_care)
        or (v_pool_view = 'ASSIGNED' and c.queue_state = 'ASSIGNED' and not c.archived_to_stop_care)
        or (v_pool_view = 'STOP_CARE' and c.archived_to_stop_care = true)
        or (v_pool_view = 'MINE' and c.assigned_app_user_id = p_app_user_id and not c.archived_to_stop_care)
        or (v_pool_view is null and not c.archived_to_stop_care)
      )
      and (
        v_pool_bucket = 'ALL'
        or (v_pool_bucket = 'VENDOR_OFFBOARDING' and c.offboarding_origin_kind = 'VENDOR')
        or (v_pool_bucket = 'GENERAL' and (c.queue_state <> 'QUEUED' or c.offboarding_origin_kind is distinct from 'VENDOR'))
      )
      and (
        v_queue_state is null
        or (v_queue_state = 'OPEN' and c.queue_state in ('QUEUED', 'ASSIGNED'))
        or (v_queue_state <> 'OPEN' and c.queue_state = v_queue_state)
      )
      and (v_stage is null or c.stage = v_stage)
      and (v_source_channel is null or c.latest_source_channel = v_source_channel)
      and (v_offboarding_origin_kind is null or c.offboarding_origin_kind = v_offboarding_origin_kind)
      and (p_assigned_app_user_id is null or c.assigned_app_user_id = p_assigned_app_user_id)
      and (
        v_project_id is null
        or c.target_project_id = v_project_id
        or c.offboarding_last_project_id = v_project_id
      )
      and (
        p_target_industrial_park_id is null
        or c.target_industrial_park_id = p_target_industrial_park_id
        or ct.desired_industrial_park_id = p_target_industrial_park_id
        or (
          c.target_project_id is not null
          and exists (
            select 1
              from public.recruitment_project_briefs b
             where b.project_id = c.target_project_id
               and b.industrial_park_id = p_target_industrial_park_id
          )
        )
        or (
          c.offboarding_last_project_id is not null
          and exists (
            select 1
              from public.recruitment_project_briefs b
             where b.project_id = c.offboarding_last_project_id
               and b.industrial_park_id = p_target_industrial_park_id
          )
        )
      )
      and (
        p_min_off_days is null
        or (
          c.offboarding_last_off_date is not null
          and c.offboarding_last_off_date <= v_auth_date - p_min_off_days
        )
      )
      and (
        not v_only_with_phone
        or exists (
          select 1
            from public.crm_contact_phones cp
           where cp.contact_id = c.contact_id
             and cp.active = true
        )
      )
      and (not v_only_stop_care_proposed or c.stop_care_proposed_at is not null)
      and (
        v_stop_care_reason_code is null
        or c.stop_care_reason_code = v_stop_care_reason_code
        or c.stop_care_proposed_reason_code = v_stop_care_reason_code
      )
      and (
        p_campaign_id is null
        or exists (
          select 1 from public.crm_lead_sources ls
           where ls.care_cycle_id = c.care_cycle_id
             and ls.campaign_id = p_campaign_id
        )
      )
      and (
        not coalesce(p_only_overdue, false)
        or (
          c.queue_state = 'ASSIGNED'
          and c.stage <> 'PENDING_INTAKE'
          and c.next_action_due_at is not null
          and c.next_action_due_at < v_now
        )
      )
      and (not coalesce(p_only_new_inbound, false) or c.has_new_inbound_touch = true)
      and (not coalesce(p_only_reapplied_dnc, false) or c.reapplied_after_dnc = true)
      and (
        not v_has_tag_filter
        or exists (
          select 1
            from public.crm_care_cycle_tags cct
           where cct.care_cycle_id = c.care_cycle_id
             and cct.tag_id = any(v_tag_ids)
        )
      )
      and (
        v_schedule_filter is null
        or (
          v_schedule_filter = 'OVERDUE'
          and c.queue_state = 'ASSIGNED'
          and c.stage <> 'PENDING_INTAKE'
          and c.next_action_due_at is not null
          and c.next_action_due_at < v_now
        )
        or (
          v_schedule_filter = 'TODAY'
          and c.queue_state <> 'CLOSED'
          and (
            (c.next_action_due_at at time zone 'Asia/Ho_Chi_Minh')::date = v_today_vn
            or exists (
              select 1 from public.crm_appointments a
               where a.care_cycle_id = c.care_cycle_id
                 and a.status = 'SCHEDULED'
                 and a.scheduled_date_vn = v_today_vn
            )
          )
        )
        or (
          v_schedule_filter = 'TOMORROW'
          and c.queue_state <> 'CLOSED'
          and (
            (c.next_action_due_at at time zone 'Asia/Ho_Chi_Minh')::date = v_today_vn + 1
            or exists (
              select 1 from public.crm_appointments a
               where a.care_cycle_id = c.care_cycle_id
                 and a.status = 'SCHEDULED'
                 and a.scheduled_date_vn = v_today_vn + 1
            )
          )
        )
        or (
          v_schedule_filter = 'NEXT_7_DAYS'
          and c.queue_state <> 'CLOSED'
          and (
            (c.next_action_due_at at time zone 'Asia/Ho_Chi_Minh')::date between v_today_vn and v_today_vn + 7
            or exists (
              select 1 from public.crm_appointments a
               where a.care_cycle_id = c.care_cycle_id
                 and a.status = 'SCHEDULED'
                 and a.scheduled_date_vn between v_today_vn and v_today_vn + 7
            )
          )
        )
        or (
          v_schedule_filter = 'SCHEDULED'
          and c.queue_state <> 'CLOSED'
          and (
            c.next_action_due_at is not null
            or exists (
              select 1 from public.crm_appointments a
               where a.care_cycle_id = c.care_cycle_id
                 and a.status = 'SCHEDULED'
            )
          )
        )
        or (
          v_schedule_filter = 'UNSCHEDULED'
          and c.queue_state <> 'CLOSED'
          and c.next_action_due_at is null
          and not exists (
            select 1 from public.crm_appointments a
             where a.care_cycle_id = c.care_cycle_id
               and a.status = 'SCHEDULED'
          )
        )
        or (
          v_schedule_filter = 'UNWORKED'
          and c.queue_state <> 'CLOSED'
          and c.first_attempt_at is null
        )
      )
      and (
        v_search_folded is null
        or ct.full_name_folded like '%' || v_search_folded || '%'
        or (
          wp.worker_code is not null
          and pg_catalog.lower(wp.worker_code) like '%' || v_search_folded || '%'
        )
        or (
          c.offboarding_leave_reason is not null
          and public.crm__internal_fold_vietnamese(c.offboarding_leave_reason) like '%' || v_search_folded || '%'
        )
        or (
          v_can_manage
          and (
            (
              c.offboarding_partner_name is not null
              and public.crm__internal_fold_vietnamese(c.offboarding_partner_name) like '%' || v_search_folded || '%'
            )
            or exists (
              select 1
                from public.crm_lead_sources ls
               where ls.care_cycle_id = c.care_cycle_id
                 and ls.source_channel = 'OFFBOARDING'
                 and public.crm__internal_fold_vietnamese(
                   coalesce(ls.raw_context->>'vendor_name', ls.raw_context->>'collaborator_name', '')
                 ) like '%' || v_search_folded || '%'
            )
          )
        )
        or (
          v_search_digits is not null
          and exists (
            select 1
              from public.crm_contact_phones cp
             where cp.contact_id = ct.contact_id
               and cp.active = true
               and (
                 case
                   when c.queue_state = 'QUEUED' and not v_can_manage then
                     pg_catalog.char_length(v_search_digits) = 4
                     and pg_catalog.right(cp.phone_normalized, 4) = v_search_digits
                   else
                     pg_catalog.char_length(v_search_digits) >= 3
                     and cp.phone_normalized like '%' || v_search_digits || '%'
                 end
               )
          )
        )
      )
  )
  select
    (select pg_catalog.count(*)::integer from filtered),
    coalesce((
      select pg_catalog.jsonb_agg(sub.item order by sub.ord)
        from (
          select
            row_number() over (
              order by
                case when v_pool_view = 'STOP_CARE' then f.stop_care_at else null end desc nulls last,
                case when v_only_stop_care_proposed then f.stop_care_proposed_at else null end desc nulls last,
                f.has_new_inbound_touch desc,
                f.reapplied_after_dnc desc,
                f.next_action_due_at asc nulls last,
                f.latest_source_at desc nulls last,
                f.created_at desc,
                f.care_cycle_id desc
            ) as ord,
            pg_catalog.jsonb_build_object(
              'care_cycle_id', f.care_cycle_id,
              'contact_id', f.contact_id,
              'full_name', f.full_name,
              'primary_phone', (
                select case
                  when not v_can_manage and f.queue_state = 'QUEUED'
                    then public.crm__internal_mask_phone(cp.phone_normalized)
                  else cp.phone_normalized
                end
                  from public.crm_contact_phones cp
                 where cp.contact_id = f.contact_id and cp.active = true
                 order by cp.is_primary desc, cp.created_at asc
                 limit 1
              ),
              'phone_masked', (not v_can_manage and f.queue_state = 'QUEUED'),
              'do_not_contact', f.do_not_contact,
              'worker_id', f.worker_id,
              'worker_code', f.worker_code,
              'queue_state', f.queue_state,
              'stage', f.stage,
              'assigned_app_user_id', f.assigned_app_user_id,
              'assigned_display_name', public.crm__internal_resolve_user_display_name(f.assigned_app_user_id),
              'assigned_person_id', f.assigned_person_id,
              'assigned_at', public.crm__internal_iso_utc(f.assigned_at),
              'assignment_origin', f.assignment_origin,
              'priority_reclaim_due_at', public.crm__internal_iso_utc(f.priority_reclaim_due_at),
              'previous_assigned_app_user_id', f.previous_assigned_app_user_id,
              'last_reclaim_reason', f.last_reclaim_reason,
              'reclaimed_to_pool_count', f.reclaimed_to_pool_count,
              'offboarding_origin_kind', case
                when not v_can_manage and f.offboarding_origin_kind = 'VENDOR' then null
                else f.offboarding_origin_kind
              end,
              'offboarding_partner_name', case
                when not v_can_manage and f.offboarding_origin_kind = 'VENDOR' then null
                else coalesce(
                  f.offboarding_partner_name,
                  (
                    select case
                      when not v_can_manage then ls.raw_context->>'collaborator_name'
                      else coalesce(ls.raw_context->>'vendor_name', ls.raw_context->>'collaborator_name')
                    end
                      from public.crm_lead_sources ls
                     where ls.care_cycle_id = f.care_cycle_id
                       and ls.source_channel = 'OFFBOARDING'
                     order by ls.captured_at desc, ls.lead_source_id desc
                     limit 1
                  )
                )
              end,
              'offboarding_last_project_id', f.offboarding_last_project_id,
              'offboarding_last_project_name', off_prj.display_name,
              'offboarding_last_off_date', f.offboarding_last_off_date,
              'days_since_off', case
                when f.offboarding_last_off_date is not null
                  then (v_auth_date - f.offboarding_last_off_date)::integer
                else null
              end,
              'offboarding_leave_reason', f.offboarding_leave_reason,
              'stop_care_proposed_at', public.crm__internal_iso_utc(f.stop_care_proposed_at),
              'stop_care_proposed_by_app_user_id', f.stop_care_proposed_by_app_user_id,
              'stop_care_proposed_by_display_name', public.crm__internal_resolve_user_display_name(f.stop_care_proposed_by_app_user_id),
              'stop_care_proposed_reason_code', f.stop_care_proposed_reason_code,
              'stop_care_proposed_note', f.stop_care_proposed_note,
              'archived_to_stop_care', f.archived_to_stop_care,
              'stop_care_at', public.crm__internal_iso_utc(f.stop_care_at),
              'stop_care_by_app_user_id', f.stop_care_by_app_user_id,
              'stop_care_by_display_name', public.crm__internal_resolve_user_display_name(f.stop_care_by_app_user_id),
              'stop_care_reason_code', f.stop_care_reason_code,
              'stop_care_note', f.stop_care_note
            ) || pg_catalog.jsonb_build_object(
              'first_attempt_at', public.crm__internal_iso_utc(f.first_attempt_at),
              'last_attempt_at', public.crm__internal_iso_utc(f.last_attempt_at),
              'last_meaningful_touch_at', public.crm__internal_iso_utc(f.last_meaningful_touch_at),
              'last_outcome_code', f.last_outcome_code,
              'next_action_due_at', public.crm__internal_iso_utc(f.next_action_due_at),
              'latest_appointment_kind', case
                when not v_can_manage and f.queue_state = 'QUEUED' then null
                else la.appointment_kind
              end,
              'latest_appointment_status', case
                when not v_can_manage and f.queue_state = 'QUEUED' then null
                else la.status
              end,
              'latest_appointment_at', case
                when not v_can_manage and f.queue_state = 'QUEUED' then null
                else public.crm__internal_iso_utc(la.scheduled_at)
              end,
              'latest_source_channel', f.latest_source_channel,
              'latest_source_at', public.crm__internal_iso_utc(f.latest_source_at),
              'target_project_id', f.target_project_id,
              'target_project_name', prj.display_name,
              'target_industrial_park_id', f.target_industrial_park_id,
              'target_industrial_park_name', ip.display_name,
              'target_brief_id', f.target_brief_id,
              'has_new_inbound_touch', f.has_new_inbound_touch,
              'reapplied_after_dnc', f.reapplied_after_dnc,
              'close_reason_code', f.close_reason_code,
              'closed_at', public.crm__internal_iso_utc(f.closed_at),
              'version', f.version,
              'created_at', public.crm__internal_iso_utc(f.created_at),
              'intake_status', case
                when not v_can_manage and f.queue_state = 'QUEUED' then null
                else public.crm__internal_build_cycle_intake_status(f.care_cycle_id)
              end,
              'tags', coalesce((
                select pg_catalog.jsonb_agg(
                  pg_catalog.jsonb_build_object(
                    'tag_id', t.tag_id,
                    'code', t.code,
                    'label', t.label,
                    'color_key', t.color_key,
                    'stage_hint', t.stage_hint
                  )
                  order by t.sort_order asc, t.label asc, t.tag_id asc
                )
                  from public.crm_care_cycle_tags cct
                  join public.crm_tags t on t.tag_id = cct.tag_id
                 where cct.care_cycle_id = f.care_cycle_id
              ), '[]'::jsonb)
            ) as item
          from filtered f
          left join lateral (
            select
              a.appointment_kind,
              a.status,
              a.scheduled_at
              from public.crm_appointments a
             where a.care_cycle_id = f.care_cycle_id
             order by
               (a.status = 'SCHEDULED') desc,
               a.scheduled_at desc,
               a.updated_at desc,
               a.appointment_id desc
             limit 1
          ) la on true
          left join public.direct_entry_app_users au on au.app_user_id = f.assigned_app_user_id
          left join public.direct_entry_app_users sc_prop_u on sc_prop_u.app_user_id = f.stop_care_proposed_by_app_user_id
          left join public.direct_entry_app_users sc_by_u on sc_by_u.app_user_id = f.stop_care_by_app_user_id
          left join public.direct_entry_projects prj on prj.project_id = f.target_project_id
          left join public.direct_entry_projects off_prj on off_prj.project_id = f.offboarding_last_project_id
          left join public.industrial_parks ip on ip.industrial_park_id = f.target_industrial_park_id
          order by
            case when v_pool_view = 'STOP_CARE' then f.stop_care_at else null end desc nulls last,
            case when v_only_stop_care_proposed then f.stop_care_proposed_at else null end desc nulls last,
            f.has_new_inbound_touch desc,
            f.reapplied_after_dnc desc,
            f.next_action_due_at asc nulls last,
            f.latest_source_at desc nulls last,
            f.created_at desc,
            f.care_cycle_id desc
          limit v_page_size
          offset v_offset
        ) sub
    ), '[]'::jsonb)
  into v_total_count, v_items;

  v_total_pages := case
    when v_total_count = 0 then 0
    else ((v_total_count + v_page_size - 1) / v_page_size)::integer
  end;

  return pg_catalog.jsonb_build_object(
    'items', v_items,
    'pagination', pg_catalog.jsonb_build_object(
      'page', v_page,
      'page_size', v_page_size,
      'total_count', coalesce(v_total_count, 0),
      'total_pages', coalesce(v_total_pages, 0)
    ),
    'pool_counts', v_pool_counts
  );
end;
$function$;

revoke all on function public.crm_list_care_cycles_v4(
  uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer, uuid[], text, text, text, text, integer, boolean, boolean, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_list_care_cycles_v4(
  uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer, uuid[], text, text, text, text, integer, boolean, boolean, text
) to service_role;

-- =============================================================================
-- 4. public.bi_home_get_summary_v1 (2 args, exact signature, service_role only)
--    - Excludes stage = 'PENDING_INTAKE' from CRM overdue/due_today counts
--    - Surfaces open attribution disputes & intake mismatches directly on:
--        * card_recruit_ops.crm_pending_handoffs (qlda_disputes_count, qlda_disputes, actionable_total_count)
--        * card_crm_operate (mismatch_or_dispute_count, dispute_attention_items)
--        * card_crm_manage (enabled for can_manage_crm OR can_resolve_disputes, with open_dispute_items)
-- =============================================================================

create or replace function public.bi_home_get_summary_v1(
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
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today_vn date := (v_now at time zone 'Asia/Ho_Chi_Minh')::date;
  v_auth_date date := public.direct_entry_authorization_date();
  v_week_start date := pg_catalog.date_trunc('week', v_today_vn::timestamp)::date;
  v_month_start date := pg_catalog.date_trunc('month', v_today_vn::timestamp)::date;
  v_year integer := pg_catalog.date_part('year', v_today_vn)::integer;
  v_sla_cutoff timestamptz := v_now - interval '10 minutes';

  -- Actor identity
  v_user public.direct_entry_app_users%rowtype;
  v_person public.organization_persons%rowtype;
  v_has_person boolean := false;
  v_person_id uuid := null;
  v_employee_code text := null;
  v_recruiter_id uuid := null;
  v_recruiter_display_name text := null;
  v_actor_person_name text := null;
  v_actor_display_name text := null;
  v_link_count integer := 0;
  v_candidate_recruiter_id uuid := null;

  -- Grants & capabilities
  v_grants jsonb := '[]'::jsonb;
  v_is_full_admin boolean := false;
  v_is_bod boolean := false;
  v_has_all_reporting boolean := false;
  v_has_team_reporting boolean := false;
  v_has_own_reporting boolean := false;
  v_reporting_audience text := null;
  v_has_recruitment_reporting_scope boolean := false;
  v_team_ids uuid[] := array[]::uuid[];
  v_tl_team_id uuid := null;
  v_managed_project_ids text[] := array[]::text[];
  v_is_project_manager boolean := false;
  v_can_direct_entry boolean := false;
  v_allowed_worker_tabs jsonb := '[]'::jsonb;

  -- CRM access
  v_crm_access jsonb := '{}'::jsonb;
  v_can_operate_crm boolean := false;
  v_can_manage_crm boolean := false;
  v_can_resolve_crm_disputes boolean := false;
  v_can_admin_crm boolean := false;
  v_can_view_crm_bod boolean := false;

  -- Leave / Work report / Attendance
  v_leave_auth jsonb := '{}'::jsonb;
  v_can_access_leave boolean := false;
  v_can_approve_leave boolean := false;
  v_can_view_leave_admin boolean := false;
  v_can_review_work_reports boolean := false;
  v_has_work_report_obligations boolean := false;
  v_att_scope_kind text := null;
  v_att_scope_team_ids uuid[] := array[]::uuid[];
  v_att_scope_dept_ids uuid[] := array[]::uuid[];
  v_can_view_attendance_report boolean := false;

  -- Finance & Salary advance
  v_vfin_auth jsonb := '{}'::jsonb;
  v_can_view_vfin boolean := false;
  v_can_record_vfin boolean := false;
  v_can_reconcile_vfin boolean := false;
  v_can_view_shared_advance boolean := false;
  v_vfin_vis_scope text := null;
  v_sa_auth jsonb := '{}'::jsonb;
  v_is_project_accountant boolean := false;
  v_is_sa_supervisory boolean := false;
  v_accountant_project_ids text[] := array[]::text[];

  -- Card enable flags
  v_can_view_manager_people boolean := false;
  v_can_view_partner_finance boolean := false;
  v_can_view_bod_0pii boolean := false;
  v_can_view_admin boolean := false;

  -- Card statuses
  v_status_profile text := 'ok';
  v_status_crm_operate text := 'disabled';
  v_status_crm_manage text := 'disabled';
  v_status_recruit_ops text := 'disabled';
  v_status_manager_people text := 'disabled';
  v_status_attendance_self text := 'ok';
  v_status_partner_finance text := 'disabled';
  v_status_admin text := 'disabled';
  v_status_bod_0pii text := 'disabled';

  -- Card payloads
  v_profile_banner jsonb := null;
  v_card_crm_operate jsonb := null;
  v_card_crm_manage jsonb := null;
  v_card_recruit_ops jsonb := null;
  v_card_manager_people jsonb := null;
  v_card_attendance_self jsonb := null;
  v_card_partner_finance jsonb := null;
  v_card_admin jsonb := null;
  v_card_bod_0pii jsonb := null;
begin
  -- ---------------------------------------------------------------------------
  -- 1. Strict Actor Gate (fail closed with PT403)
  -- ---------------------------------------------------------------------------
  if p_auth_subject is null or p_app_user_id is null then
    raise exception 'BI_HOME_FORBIDDEN' using errcode = 'PT403';
  end if;

  select u.*
    into v_user
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id
     and u.auth_subject = p_auth_subject;

  if not found
     or not coalesce(v_user.enabled, false)
     or not coalesce(v_user.authz_managed, false)
     or exists (select 1 from public.partner_accounts pa where pa.app_user_id = p_app_user_id)
     or exists (select 1 from public.worker_accounts wa where wa.app_user_id = p_app_user_id)
     or public.direct_entry_authz__internal_is_external_account(p_app_user_id) then
    raise exception 'BI_HOME_FORBIDDEN' using errcode = 'PT403';
  end if;

  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  -- ---------------------------------------------------------------------------
  -- 2. Resolve Actor Identity, Person, Recruiter & Capabilities
  -- ---------------------------------------------------------------------------
  select l.person_id
    into v_person_id
    from public.organization_account_person_links l
   where l.app_user_id = p_app_user_id
     and l.ended_at is null
     and l.started_at <= v_now
   order by l.started_at desc, l.link_id desc
   limit 1;

  if v_person_id is not null then
    select p.*
      into v_person
      from public.organization_persons p
     where p.person_id = v_person_id;
    if found then
      v_has_person := true;
      v_employee_code := v_person.employee_code;
    end if;
  end if;

  v_grants := public.direct_entry_authz__internal_resolve_effective_grants(p_app_user_id);

  v_is_full_admin := (
    public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_admin', 'ALL', null)
    and public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'recruiter_master_manage', 'ALL', null)
    and public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'team_master_manage', 'ALL', null)
  );

  v_is_bod := (
    public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_privileged_edit', 'ALL', null)
    or (
      public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'report_analytics_view', 'ALL', null)
      and public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'report_view', 'ALL', null)
    )
  );

  -- Active single verified recruiter link
  select count(*)::integer, (pg_catalog.array_agg(l.recruiter_id order by l.link_id))[1]
    into v_link_count, v_candidate_recruiter_id
    from public.direct_entry_app_user_recruiter_links l
   where l.app_user_id = p_app_user_id
     and l.verified = true
     and l.is_current = true;

  if v_link_count = 1
     and not exists (
       select 1
         from public.direct_entry_app_user_recruiter_links l2
         join public.direct_entry_app_users u2
           on u2.app_user_id = l2.app_user_id
          and u2.enabled = true
        where l2.recruiter_id = v_candidate_recruiter_id
          and l2.app_user_id <> p_app_user_id
          and l2.verified = true
          and l2.is_current = true
          and not l2.suspended_by_account_disable
     ) then
    select l.recruiter_id
      into v_recruiter_id
      from public.direct_entry_app_user_recruiter_links l
      join public.recruiters r
        on r.recruiter_id = l.recruiter_id
       and r.active = true
     where l.app_user_id = p_app_user_id
       and l.verified = true
       and l.is_current = true
       and not l.suspended_by_account_disable
       and l.valid_from <= v_auth_date
       and (l.valid_to is null or (l.valid_to > l.valid_from and v_auth_date < l.valid_to))
     limit 1;
  end if;

  select nullif(pg_catalog.btrim(r.display_name), '')
    into v_recruiter_display_name
    from public.direct_entry_app_user_recruiter_links l
    join public.recruiters r
      on r.recruiter_id = l.recruiter_id
     and r.active = true
   where l.app_user_id = p_app_user_id
     and l.verified = true
     and l.is_current = true
     and not l.suspended_by_account_disable
   order by (case when l.recruiter_id = v_recruiter_id then 0 else 1 end), l.valid_from desc, l.link_id desc
   limit 1;

  v_actor_person_name := case when v_has_person then nullif(pg_catalog.btrim(v_person.full_name), '') else null end;
  v_actor_display_name := coalesce(
    case
      when v_actor_person_name is not null
           and v_actor_person_name !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
           and v_actor_person_name !~ pg_catalog.chr(64)
           and (v_actor_person_name ~ '\s' or v_actor_person_name !~* '^[a-z0-9._-]+$')
        then v_actor_person_name
      else null
    end,
    case
      when v_recruiter_display_name is not null
           and v_recruiter_display_name !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
           and v_recruiter_display_name !~ pg_catalog.chr(64)
           and (v_recruiter_display_name ~ '\s' or v_recruiter_display_name !~* '^[a-z0-9._-]+$')
        then v_recruiter_display_name
      else null
    end,
    v_actor_person_name,
    v_recruiter_display_name,
    nullif(pg_catalog.btrim(v_user.display_name), '')
  );

  -- Team Leader & Team scopes
  begin
    v_tl_team_id := public.direct_entry_assert_team_leader_current_team(p_auth_subject, p_app_user_id, null);
  exception when others then
    v_tl_team_id := null;
  end;

  select coalesce(pg_catalog.array_agg(distinct tm_id order by tm_id), array[]::uuid[])
    into v_team_ids
    from (
      select v_tl_team_id as tm_id where v_tl_team_id is not null
      union
      select t.team_id as tm_id
        from pg_catalog.jsonb_to_recordset(v_grants) as g(capability text, scope_kind text, scope_id text)
        join public.teams t
          on t.team_id::text = g.scope_id
         and t.active = true
         and t.code <> '__system_vendor__'
       where g.capability in ('entry_team', 'report_analytics_view')
         and g.scope_kind = 'CONTEXT_TEAM'
         and g.scope_id is not null
         and pg_catalog.btrim(g.scope_id) <> ''
    ) sub;

  -- Salary advance authority (resolves PM projects, PA projects, supervisory)
  v_sa_auth := public.salary_advance__internal_resolve_authority(p_auth_subject, p_app_user_id);
  v_is_project_manager := coalesce((v_sa_auth->>'is_project_manager')::boolean, false);
  v_is_project_accountant := coalesce((v_sa_auth->>'is_project_accountant')::boolean, false);
  v_is_sa_supervisory := coalesce((v_sa_auth->>'is_supervisory_viewer')::boolean, false);
  v_managed_project_ids := array(
    select pg_catalog.jsonb_array_elements_text(coalesce(v_sa_auth->'managed_project_ids', '[]'::jsonb))
  );
  v_accountant_project_ids := array(
    select pg_catalog.jsonb_array_elements_text(coalesce(v_sa_auth->'accountant_project_ids', '[]'::jsonb))
  );

  -- Direct Entry / Recruitment reporting scope
  v_can_direct_entry := exists (
    select 1
      from pg_catalog.jsonb_to_recordset(v_grants) as g(capability text, scope_kind text, scope_id text)
     where (g.capability = 'entry_own' and g.scope_kind in ('OWN', 'ALL') and g.scope_id is null)
        or (g.capability = 'entry_team' and g.scope_kind in ('CONTEXT_TEAM', 'ALL'))
        or (g.capability = 'entry_admin' and g.scope_kind = 'ALL' and g.scope_id is null)
  );

  v_has_all_reporting :=
    public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_admin', 'ALL', null)
    or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'report_analytics_view', 'ALL', null);
  v_has_team_reporting := coalesce(pg_catalog.cardinality(v_team_ids), 0) > 0;
  v_has_own_reporting := (
    v_is_project_manager
    or (
      v_recruiter_id is not null
      and (
        public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_own', 'OWN', null)
        or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'report_analytics_view', 'OWN', null)
      )
    )
  );

  if v_has_all_reporting then
    v_reporting_audience := 'all';
    v_has_recruitment_reporting_scope := true;
  elsif v_has_team_reporting then
    v_reporting_audience := 'team';
    v_has_recruitment_reporting_scope := true;
  elsif v_has_own_reporting then
    v_reporting_audience := 'own';
    v_has_recruitment_reporting_scope := true;
  else
    v_reporting_audience := null;
    v_has_recruitment_reporting_scope := false;
  end if;

  select coalesce(pg_catalog.jsonb_agg(t.tab_id order by t.ord), '[]'::jsonb)
    into v_allowed_worker_tabs
    from (
      select 'uploader'::text as tab_id, 1 as ord
       where public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'submission_create', 'OWN', null)
          or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'submission_create', 'ALL', null)
          or v_is_project_manager
      union all
      select 'recruited'::text as tab_id, 2 as ord
       where v_recruiter_id is not null
      union all
      select 'managed'::text as tab_id, 3 as ord
       where v_is_project_manager
      union all
      select 'team'::text as tab_id, 4 as ord
       where v_tl_team_id is not null
      union all
      select 'all'::text as tab_id, 5 as ord
       where public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_admin', 'ALL', null)
          or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'change_review', 'ALL', null)
    ) t;

  -- CRM access
  v_crm_access := public.crm_resolve_actor_access(p_auth_subject, p_app_user_id);
  v_can_operate_crm := v_is_full_admin or coalesce((v_crm_access->>'can_operate_leads')::boolean, false);
  v_can_manage_crm := v_is_full_admin or coalesce((v_crm_access->>'can_manage_crm')::boolean, false);
  v_can_resolve_crm_disputes := v_can_manage_crm or coalesce((v_crm_access->>'can_resolve_disputes')::boolean, false);
  v_can_admin_crm := coalesce((v_crm_access->>'can_admin_crm')::boolean, false);
  v_can_view_crm_bod := v_is_full_admin or coalesce((v_crm_access->>'can_view_bod_analytics')::boolean, false);

  -- Leave & Work Report & Attendance scope
  v_leave_auth := public.leave_management__internal_resolve_authority(p_auth_subject, p_app_user_id);
  v_can_access_leave := coalesce((v_leave_auth->>'can_submit_request')::boolean, false)
    or coalesce((v_leave_auth->>'can_approve_requests')::boolean, false)
    or coalesce((v_leave_auth->>'can_manage_config')::boolean, false)
    or coalesce((v_leave_auth->>'can_view_monthly_report')::boolean, false);
  v_can_approve_leave := coalesce((v_leave_auth->>'can_approve_requests')::boolean, false);
  v_can_view_leave_admin := v_is_full_admin
    or coalesce((v_leave_auth->>'can_manage_config')::boolean, false)
    or coalesce((v_leave_auth->>'can_view_monthly_report')::boolean, false);

  v_can_review_work_reports := v_is_full_admin
    or public.work_report__internal_has_any_capability_authority(p_app_user_id, 'report_review', v_now);

  select exists (
    select 1
      from public.work_report_obligations o
     where o.assignee_app_user_id = p_app_user_id
       and o.obligation_status = 'ACTIVE'
  ) into v_has_work_report_obligations;

  begin
    select s.scope_kind, s.team_ids, s.department_ids
      into v_att_scope_kind, v_att_scope_team_ids, v_att_scope_dept_ids
      from public.attendance__internal_resolve_report_scope_v2(p_auth_subject, p_app_user_id) s;
    v_can_view_attendance_report := true;
  exception when others then
    v_att_scope_kind := null;
    v_att_scope_team_ids := array[]::uuid[];
    v_att_scope_dept_ids := array[]::uuid[];
    v_can_view_attendance_report := false;
  end;

  -- Vendor Finance access
  begin
    v_vfin_auth := public.vendor_finance__internal_resolve_authority(p_auth_subject, p_app_user_id);
    v_can_view_vfin := coalesce((v_vfin_auth->>'can_view')::boolean, false);
    v_can_record_vfin := coalesce((v_vfin_auth->>'can_record')::boolean, false);
    v_can_reconcile_vfin := coalesce((v_vfin_auth->>'can_reconcile')::boolean, false);
    v_can_view_shared_advance := coalesce((v_vfin_auth->>'can_view_shared_advance')::boolean, false);
    v_vfin_vis_scope := v_vfin_auth->>'visibility_scope';
  exception when others then
    v_can_view_vfin := false;
    v_can_record_vfin := false;
    v_can_reconcile_vfin := false;
    v_can_view_shared_advance := false;
    v_vfin_vis_scope := null;
  end;

  -- Composite card enable predicates
  v_can_view_manager_people := (
    v_can_approve_leave
    or v_can_review_work_reports
    or v_can_view_attendance_report
    or v_can_view_leave_admin
  );
  v_can_view_partner_finance := (v_can_view_vfin or v_is_project_accountant);
  v_can_view_bod_0pii := (v_is_full_admin or v_is_bod or v_has_all_reporting or v_can_view_crm_bod);
  v_can_view_admin := v_is_full_admin;

  -- ---------------------------------------------------------------------------
  -- 3. Card 0: profile_banner (always evaluated, read-only /profile check)
  -- ---------------------------------------------------------------------------
  begin
    declare
      v_lp public.leave_employee_profiles%rowtype;
      v_has_lp boolean := false;
      v_missing text[] := array[]::text[];
    begin
      select lp.*
        into v_lp
        from public.leave_employee_profiles lp
       where lp.app_user_id = p_app_user_id;
      v_has_lp := found;

      if v_has_person then
        if v_person.phone is null then v_missing := pg_catalog.array_append(v_missing, 'phone'); end if;
        if v_person.contact_email is null then v_missing := pg_catalog.array_append(v_missing, 'contact_email'); end if;
        if v_person.address is null then v_missing := pg_catalog.array_append(v_missing, 'address'); end if;
        if v_person.job_title is null then v_missing := pg_catalog.array_append(v_missing, 'job_title'); end if;
        if v_person.joined_on is null then v_missing := pg_catalog.array_append(v_missing, 'joined_on'); end if;
        if not v_has_lp or v_lp.work_start_date is null then
          v_missing := pg_catalog.array_append(v_missing, 'leave_work_start_date');
        end if;
        if not v_has_lp or v_lp.official_effective_date is null then
          v_missing := pg_catalog.array_append(v_missing, 'leave_official_effective_date');
        end if;
      else
        v_missing := array['person_link', 'phone', 'contact_email', 'address', 'job_title', 'joined_on']::text[];
      end if;

      v_profile_banner := pg_catalog.jsonb_build_object(
        'profile_state', case when v_has_person then 'LINKED' else 'UNLINKED_ACCOUNT' end,
        'read_only', true,
        'href', '/profile',
        'missing_fields', pg_catalog.to_jsonb(v_missing),
        'missing_count', coalesce(pg_catalog.array_length(v_missing, 1), 0),
        'is_complete', (v_has_person and coalesce(pg_catalog.array_length(v_missing, 1), 0) = 0),
        'person_id', case when v_has_person then v_person.person_id else null end,
        'employee_code', v_employee_code,
        'job_title', case when v_has_person then v_person.job_title else null end
      );
      v_status_profile := 'ok';
    end;
  exception when others then
    v_status_profile := 'degraded';
    v_profile_banner := null;
  end;

  -- ---------------------------------------------------------------------------
  -- 4. Card 1: card_crm_operate (MINE-only; ZERO common_pool_queued / UNASSIGNED)
  -- ---------------------------------------------------------------------------
  if v_can_operate_crm then
    begin
      declare
        v_crm_overdue integer := 0;
        v_crm_due_today integer := 0;
        v_crm_today_appts integer := 0;
        v_crm_sla_breached integer := 0;
        v_crm_total_active integer := 0;
        v_crm_mismatch_dispute_cnt integer := 0;
        v_crm_items jsonb := '[]'::jsonb;
        v_crm_inbox_items jsonb := '[]'::jsonb;
        v_pm_appts jsonb := '[]'::jsonb;
        v_crm_dispute_attention jsonb := '[]'::jsonb;
      begin
        select
          pg_catalog.count(*) filter (
            where c.stage <> 'PENDING_INTAKE'
              and c.next_action_due_at is not null
              and c.next_action_due_at < v_now
          )::integer,
          pg_catalog.count(*) filter (
            where c.stage <> 'PENDING_INTAKE'
              and c.next_action_due_at is not null
              and (c.next_action_due_at at time zone 'Asia/Ho_Chi_Minh')::date = v_today_vn
          )::integer,
          pg_catalog.count(*)::integer
          into v_crm_overdue, v_crm_due_today, v_crm_total_active
          from public.crm_care_cycles c
         where c.queue_state = 'ASSIGNED'
           and not c.archived_to_stop_care
           and c.assigned_app_user_id = p_app_user_id;

        select pg_catalog.count(*)::integer
          into v_crm_today_appts
          from public.crm_appointments a
          join public.crm_care_cycles c on c.care_cycle_id = a.care_cycle_id
         where c.queue_state = 'ASSIGNED'
           and not c.archived_to_stop_care
           and c.assigned_app_user_id = p_app_user_id
           and a.appointment_kind = 'INTERVIEW'
           and a.status = 'SCHEDULED'
           and a.scheduled_date_vn = v_today_vn;

        select pg_catalog.count(*)::integer
          into v_crm_sla_breached
          from public.crm_conversations cv
          join lateral (
            select c0.care_cycle_id, c0.queue_state, c0.assigned_app_user_id, c0.archived_to_stop_care
              from public.crm_care_cycles c0
             where c0.contact_id = cv.contact_id
               and (c0.queue_state in ('ASSIGNED', 'QUEUED') or c0.care_cycle_id = cv.care_cycle_id)
             order by (c0.queue_state in ('ASSIGNED', 'QUEUED')) desc,
                      (c0.care_cycle_id = cv.care_cycle_id) desc,
                      c0.created_at desc
             limit 1
          ) c on true
         where c.queue_state = 'ASSIGNED'
           and not coalesce(c.archived_to_stop_care, false)
           and c.assigned_app_user_id = p_app_user_id
           and cv.waiting_agent_reply_since is not null
           and cv.waiting_agent_reply_since <= v_sla_cutoff;

        select coalesce(
          pg_catalog.jsonb_agg(sub.item order by sub.has_inbound desc, sub.due_sort asc nulls last, sub.created_at desc),
          '[]'::jsonb
        )
          into v_crm_items
          from (
            select
              c.has_new_inbound_touch as has_inbound,
              c.next_action_due_at as due_sort,
              c.created_at,
              pg_catalog.jsonb_build_object(
                'care_cycle_id', c.care_cycle_id,
                'contact_id', c.contact_id,
                'full_name', ct.full_name,
                'primary_phone', (
                  select cp.phone_normalized
                    from public.crm_contact_phones cp
                   where cp.contact_id = ct.contact_id
                     and cp.active = true
                   order by cp.is_primary desc, cp.created_at asc
                   limit 1
                ),
                'stage', c.stage,
                'latest_source_channel', c.latest_source_channel,
                'assignment_origin', c.assignment_origin,
                'protection_kind', case
                  when c.assignment_origin = 'PRIORITY_OFFBOARDING_RECRUITER'
                       and c.priority_reclaim_due_at is not null
                       and c.priority_reclaim_due_at > v_now
                    then 'OFFBOARDING'
                  when c.assignment_origin = 'PRIORITY_WEB_PROJECT_PM'
                       and c.priority_reclaim_due_at is not null
                       and c.priority_reclaim_due_at > v_now
                    then 'WEB'
                  else null
                end,
                'protection_expires_at', case
                  when c.assignment_origin in ('PRIORITY_OFFBOARDING_RECRUITER', 'PRIORITY_WEB_PROJECT_PM')
                       and c.priority_reclaim_due_at is not null
                       and c.priority_reclaim_due_at > v_now
                    then public.crm__internal_iso_utc(c.priority_reclaim_due_at)
                  else null
                end,
                'stop_care_proposed', (c.stop_care_proposed_at is not null),
                'stop_care_proposed_at', public.crm__internal_iso_utc(c.stop_care_proposed_at),
                'last_contact_at', public.crm__internal_iso_utc(coalesce(c.last_attempt_at, c.last_meaningful_touch_at)),
                'next_action_due_at', public.crm__internal_iso_utc(c.next_action_due_at),
                'has_new_inbound_touch', c.has_new_inbound_touch,
                'target_project_id', c.target_project_id,
                'target_project_name', prj.display_name,
                'version', c.version
              ) as item
            from public.crm_care_cycles c
            join public.crm_contacts ct on ct.contact_id = c.contact_id
            left join public.direct_entry_projects prj on prj.project_id = c.target_project_id
           where c.queue_state = 'ASSIGNED'
             and not c.archived_to_stop_care
             and c.assigned_app_user_id = p_app_user_id
           order by c.has_new_inbound_touch desc,
                    (c.stage <> 'PENDING_INTAKE' and c.next_action_due_at is not null and c.next_action_due_at < v_now) desc,
                    c.next_action_due_at asc nulls last,
                    c.created_at desc
           limit 6
          ) sub;

        select coalesce(
          pg_catalog.jsonb_agg(sub.item order by sub.sla_breached desc, sub.unread_gt0 desc, sub.last_message_at desc nulls last),
          '[]'::jsonb
        )
          into v_crm_inbox_items
          from (
            select
              (cv.waiting_agent_reply_since is not null and cv.waiting_agent_reply_since <= v_sla_cutoff) as sla_breached,
              (cv.unread_count > 0) as unread_gt0,
              cv.last_message_at,
              pg_catalog.jsonb_build_object(
                'conversation_id', cv.conversation_id,
                'channel_kind', ca.channel_kind,
                'external_display_name', cv.external_display_name,
                'contact_full_name', ct.full_name,
                'primary_phone', (
                  select cp.phone_normalized
                    from public.crm_contact_phones cp
                   where cp.contact_id = ct.contact_id
                     and cp.active = true
                   order by cp.is_primary desc, cp.created_at asc
                   limit 1
                ),
                'sla_breached', (cv.waiting_agent_reply_since is not null and cv.waiting_agent_reply_since <= v_sla_cutoff),
                'unread_count', cv.unread_count,
                'waiting_agent_reply_since', public.crm__internal_iso_utc(cv.waiting_agent_reply_since),
                'last_message_preview', cv.last_message_preview,
                'last_message_at', public.crm__internal_iso_utc(cv.last_message_at),
                'care_cycle_id', c.care_cycle_id
              ) as item
            from public.crm_conversations cv
            join public.crm_channel_accounts ca on ca.channel_account_id = cv.channel_account_id
            join public.crm_contacts ct on ct.contact_id = cv.contact_id
            join lateral (
              select c0.care_cycle_id, c0.queue_state, c0.assigned_app_user_id, c0.archived_to_stop_care
                from public.crm_care_cycles c0
               where c0.contact_id = cv.contact_id
                 and (c0.queue_state in ('ASSIGNED', 'QUEUED') or c0.care_cycle_id = cv.care_cycle_id)
               order by (c0.queue_state in ('ASSIGNED', 'QUEUED')) desc,
                        (c0.care_cycle_id = cv.care_cycle_id) desc,
                        c0.created_at desc
               limit 1
            ) c on true
           where c.queue_state = 'ASSIGNED'
             and not coalesce(c.archived_to_stop_care, false)
             and c.assigned_app_user_id = p_app_user_id
           order by (cv.waiting_agent_reply_since is not null and cv.waiting_agent_reply_since <= v_sla_cutoff) desc,
                    (cv.unread_count > 0) desc,
                    cv.last_message_at desc nulls last,
                    cv.conversation_id desc
           limit 4
          ) sub;

        -- Advisor's own open attribution disputes + un-disputed intake mismatches (PENDING_RECONCILE)
        with advisor_attention as (
          select
            'OPEN_DISPUTE'::text as item_kind,
            case when d.qlda_response_status = 'DECLINED' then 0 else 1 end as prio,
            d.created_at as sort_ts,
            d.dispute_id,
            d.care_cycle_id,
            d.entry_id,
            wp.worker_code,
            e.employee_code,
            coalesce(nullif(pg_catalog.btrim(wp.display_name), ''), e.worker_details->>'display_name', e.employee_code) as full_name,
            coalesce(prj.display_name, e.project_id) as project_name,
            tprj.display_name as target_project_name,
            case
              when e.provider_type = 'vendor' then coalesce(vnd.display_name, rec.display_name, 'Đối tác cung ứng')
              else coalesce(rec.display_name, 'Nội bộ HRP')
            end as actual_recruiter_name,
            d.qlda_response_status,
            d.qlda_response_note,
            d.reason
          from public.crm_attribution_disputes d
          join public.direct_entries e on e.entry_id = d.entry_id
          left join public.worker_profiles wp
            on wp.worker_id = public.crm__internal_resolve_root_worker_id(e.worker_id)
          left join public.direct_entry_projects prj on prj.project_id = e.project_id
          left join public.crm_care_cycles c on c.care_cycle_id = d.care_cycle_id
          left join public.direct_entry_projects tprj on tprj.project_id = c.target_project_id
          left join public.recruiters rec on rec.recruiter_id = e.recruiter_id
          left join public.vendors vnd on vnd.vendor_id = e.vendor_id
         where d.status = 'OPEN'
           and d.claimant_app_user_id = p_app_user_id
          union all
          select
            'INTAKE_MISMATCH'::text as item_kind,
            2 as prio,
            cv.created_at as sort_ts,
            null::uuid as dispute_id,
            c.care_cycle_id,
            coalesce(cv.entry_id, cv.candidate_entry_id) as entry_id,
            coalesce(wp_e.worker_code, wp_c.worker_code) as worker_code,
            ce.employee_code,
            coalesce(nullif(pg_catalog.btrim(wp_e.display_name), ''), ct.full_name) as full_name,
            coalesce(cprj.display_name, ce.project_id) as project_name,
            coalesce(tprj.display_name, cv.target_project_id, c.target_project_id) as target_project_name,
            case
              when ce.entry_id is null then null
              when ce.provider_type = 'vendor' then coalesce(cvnd.display_name, crec.display_name, 'Đối tác cung ứng')
              else coalesce(crec.display_name, 'Nội bộ HRP')
            end as actual_recruiter_name,
            null::text as qlda_response_status,
            null::text as qlda_response_note,
            public.crm__internal_format_match_confidence_note_vi(cv.match_confidence_note) as reason
          from public.crm_conversions cv
          join public.crm_care_cycles c on c.care_cycle_id = cv.care_cycle_id
          join public.crm_contacts ct on ct.contact_id = c.contact_id
          left join public.worker_profiles wp_c
            on wp_c.worker_id = public.crm__internal_resolve_root_worker_id(coalesce(cv.worker_id, ct.worker_id))
          left join public.direct_entries ce on ce.entry_id = coalesce(cv.entry_id, cv.candidate_entry_id)
          left join public.worker_profiles wp_e
            on wp_e.worker_id = public.crm__internal_resolve_root_worker_id(ce.worker_id)
          left join public.direct_entry_projects cprj on cprj.project_id = ce.project_id
          left join public.direct_entry_projects tprj on tprj.project_id = coalesce(cv.target_project_id, c.target_project_id)
          left join public.recruiters crec on crec.recruiter_id = ce.recruiter_id
          left join public.vendors cvnd on cvnd.vendor_id = ce.vendor_id
         where cv.status = 'PENDING_RECONCILE'
           and c.queue_state = 'ASSIGNED'
           and not c.archived_to_stop_care
           and c.assigned_app_user_id = p_app_user_id
           and not exists (
             select 1
               from public.crm_attribution_disputes d2
              where d2.status = 'OPEN'
                and d2.claimant_app_user_id = p_app_user_id
                and (
                  d2.care_cycle_id = c.care_cycle_id
                  or (ce.entry_id is not null and d2.entry_id = ce.entry_id)
                )
           )
        )
        select
          pg_catalog.count(*)::integer,
          coalesce((
            select pg_catalog.jsonb_agg(sub.item order by sub.prio asc, sub.sort_ts desc)
              from (
                select
                  aa.prio,
                  aa.sort_ts,
                  pg_catalog.jsonb_build_object(
                    'item_kind', aa.item_kind,
                    'dispute_id', aa.dispute_id,
                    'care_cycle_id', aa.care_cycle_id,
                    'entry_id', aa.entry_id,
                    'worker_code', aa.worker_code,
                    'employee_code', aa.employee_code,
                    'full_name', aa.full_name,
                    'project_name', aa.project_name,
                    'target_project_name', aa.target_project_name,
                    'actual_recruiter_name', aa.actual_recruiter_name,
                    'qlda_response_status', aa.qlda_response_status,
                    'qlda_response_note', aa.qlda_response_note,
                    'reason', aa.reason,
                    'created_at', public.crm__internal_iso_utc(aa.sort_ts)
                  ) as item
                from advisor_attention aa
                order by aa.prio asc, aa.sort_ts desc
                limit 4
              ) sub
          ), '[]'::jsonb)
          into v_crm_mismatch_dispute_cnt, v_crm_dispute_attention
          from advisor_attention;

        if coalesce(pg_catalog.array_length(v_managed_project_ids, 1), 0) > 0 then
          select coalesce(
            pg_catalog.jsonb_agg(sub.item order by sub.scheduled_at asc, sub.appointment_id asc),
            '[]'::jsonb
          )
            into v_pm_appts
            from (
              select
                a.scheduled_at,
                a.appointment_id,
                pg_catalog.jsonb_build_object(
                  'appointment_id', a.appointment_id,
                  'care_cycle_id', a.care_cycle_id,
                  'contact_id', a.contact_id,
                  'full_name', ct.full_name,
                  'phone_normalized', coalesce(
                    a.handoff_phone_normalized,
                    (
                      select cp.phone_normalized
                        from public.crm_contact_phones cp
                       where cp.contact_id = ct.contact_id
                         and cp.active = true
                       order by cp.is_primary desc, cp.created_at asc
                       limit 1
                    )
                  ),
                  'worker_code', wp.worker_code,
                  'scheduled_at', public.crm__internal_iso_utc(a.scheduled_at),
                  'project_id', coalesce(a.target_project_id, c.target_project_id),
                  'project_name', prj.display_name,
                  'assigned_app_user_id', c.assigned_app_user_id,
                  'assigned_display_name', public.crm__internal_resolve_user_display_name(c.assigned_app_user_id),
                  'location_text', ip.display_name
                ) as item
              from public.crm_appointments a
              join public.crm_care_cycles c on c.care_cycle_id = a.care_cycle_id
              join public.crm_contacts ct on ct.contact_id = a.contact_id
              left join public.worker_profiles wp on wp.worker_id = ct.worker_id
              left join public.direct_entry_projects prj
                on prj.project_id = coalesce(a.target_project_id, c.target_project_id)
              left join public.industrial_parks ip
                on ip.industrial_park_id = coalesce(a.target_industrial_park_id, c.target_industrial_park_id)
             where c.queue_state <> 'CLOSED'
               and not c.archived_to_stop_care
               and a.appointment_kind = 'INTERVIEW'
               and a.status = 'SCHEDULED'
               and a.scheduled_date_vn between v_today_vn and (v_today_vn + 7)
               and coalesce(a.target_project_id, c.target_project_id) = any(v_managed_project_ids)
             order by a.scheduled_at asc, a.appointment_id asc
             limit 6
            ) sub;
        end if;

        v_card_crm_operate := pg_catalog.jsonb_build_object(
          'scope_mode', 'MINE',
          'overdue_count', coalesce(v_crm_overdue, 0),
          'due_today_count', coalesce(v_crm_due_today, 0),
          'today_appointments_count', coalesce(v_crm_today_appts, 0),
          'sla_breached_count', coalesce(v_crm_sla_breached, 0),
          'total_active_count', coalesce(v_crm_total_active, 0),
          'mismatch_or_dispute_count', coalesce(v_crm_mismatch_dispute_cnt, 0),
          'items', coalesce(v_crm_items, '[]'::jsonb),
          'inbox_items', coalesce(v_crm_inbox_items, '[]'::jsonb),
          'managed_project_appointments', coalesce(v_pm_appts, '[]'::jsonb),
          'dispute_attention_items', coalesce(v_crm_dispute_attention, '[]'::jsonb)
        );
        v_status_crm_operate := 'ok';
      end;
    exception when others then
      v_status_crm_operate := 'degraded';
      v_card_crm_operate := null;
    end;
  end if;

  -- ---------------------------------------------------------------------------
  -- 5. Card 2: card_crm_manage (when can_manage_crm OR can_resolve_crm_disputes)
  -- ---------------------------------------------------------------------------
  if v_can_manage_crm or v_can_resolve_crm_disputes then
    begin
      declare
        v_pool_queued integer := 0;
        v_vendor_queued integer := 0;
        v_stop_care_proposed integer := 0;
        v_pending_reconcile integer := 0;
        v_open_disputes integer := 0;
        v_inbox_needs_assign integer := 0;
        v_inbox_team_sla integer := 0;
        v_reconcile_items jsonb := '[]'::jsonb;
        v_open_dispute_items jsonb := '[]'::jsonb;
        v_unassigned_inbox jsonb := '[]'::jsonb;
      begin
        if v_can_manage_crm then
          select
            pg_catalog.count(*) filter (where c.queue_state = 'QUEUED' and not c.archived_to_stop_care)::integer,
            pg_catalog.count(*) filter (where c.queue_state = 'QUEUED' and not c.archived_to_stop_care and c.offboarding_origin_kind = 'VENDOR')::integer,
            pg_catalog.count(*) filter (where c.queue_state = 'ASSIGNED' and not c.archived_to_stop_care and c.stop_care_proposed_at is not null)::integer
            into v_pool_queued, v_vendor_queued, v_stop_care_proposed
            from public.crm_care_cycles c;

          with conv_base as (
            select
              cv.conversation_id,
              ca.channel_kind,
              cv.external_display_name,
              ct.full_name as contact_full_name,
              cv.waiting_agent_reply_since,
              cv.last_message_at,
              (
                cv.waiting_agent_reply_since is not null
                and cv.waiting_agent_reply_since <= v_sla_cutoff
                and coalesce(c.queue_state, 'OPEN') <> 'CLOSED'
              ) as sla_breached,
              (
                not coalesce(c.archived_to_stop_care, false)
                and not (c.care_cycle_id is not null and c.queue_state = 'ASSIGNED')
                and (c.queue_state = 'QUEUED' or cv.needs_human_attention = true)
              ) as is_needs_assignment,
              (
                (c.care_cycle_id is not null and c.queue_state = 'ASSIGNED' and not coalesce(c.archived_to_stop_care, false))
                or (
                  not coalesce(c.archived_to_stop_care, false)
                  and cv.handover_mode = 'HUMAN_TALKING'
                  and cv.human_active_until is not null
                  and cv.human_active_until > v_now
                )
              ) as is_human_active
            from public.crm_conversations cv
            join public.crm_channel_accounts ca on ca.channel_account_id = cv.channel_account_id
            join public.crm_contacts ct on ct.contact_id = cv.contact_id
            left join lateral (
              select c0.care_cycle_id, c0.queue_state, c0.archived_to_stop_care
                from public.crm_care_cycles c0
               where c0.contact_id = cv.contact_id
                 and (c0.queue_state in ('ASSIGNED', 'QUEUED') or c0.care_cycle_id = cv.care_cycle_id)
               order by (c0.queue_state in ('ASSIGNED', 'QUEUED')) desc,
                        (c0.care_cycle_id = cv.care_cycle_id) desc,
                        c0.created_at desc
               limit 1
            ) c on true
          )
          select
            pg_catalog.count(*) filter (where cb.is_needs_assignment)::integer,
            pg_catalog.count(*) filter (where cb.is_human_active and cb.sla_breached)::integer,
            coalesce((
              select pg_catalog.jsonb_agg(sub.item order by sub.sla_breached desc, sub.last_message_at desc nulls last)
                from (
                  select
                    cb2.sla_breached,
                    cb2.last_message_at,
                    pg_catalog.jsonb_build_object(
                      'conversation_id', cb2.conversation_id,
                      'channel_kind', cb2.channel_kind,
                      'external_display_name', cb2.external_display_name,
                      'contact_full_name', cb2.contact_full_name,
                      'sla_breached', cb2.sla_breached,
                      'waiting_agent_reply_since', public.crm__internal_iso_utc(cb2.waiting_agent_reply_since),
                      'last_message_at', public.crm__internal_iso_utc(cb2.last_message_at)
                    ) as item
                  from conv_base cb2
                 where cb2.is_needs_assignment or (cb2.is_human_active and cb2.sla_breached)
                 order by cb2.sla_breached desc, cb2.last_message_at desc nulls last, cb2.conversation_id desc
                 limit 4
                ) sub
            ), '[]'::jsonb)
            into v_inbox_needs_assign, v_inbox_team_sla, v_unassigned_inbox
            from conv_base cb;
        end if;

        select pg_catalog.count(*)::integer
          into v_pending_reconcile
          from public.crm_conversions cv
         where cv.status = 'PENDING_RECONCILE';

        select pg_catalog.count(*)::integer
          into v_open_disputes
          from public.crm_attribution_disputes d
         where d.status = 'OPEN';

        select coalesce(
          pg_catalog.jsonb_agg(sub.item order by sub.is_declined desc, sub.created_at desc),
          '[]'::jsonb
        )
          into v_open_dispute_items
          from (
            select
              (d.qlda_response_status = 'DECLINED') as is_declined,
              d.created_at,
              pg_catalog.jsonb_build_object(
                'dispute_id', d.dispute_id,
                'care_cycle_id', d.care_cycle_id,
                'entry_id', d.entry_id,
                'worker_code', wp.worker_code,
                'employee_code', e.employee_code,
                'full_name', coalesce(nullif(pg_catalog.btrim(wp.display_name), ''), e.worker_details->>'display_name', e.employee_code),
                'project_name', coalesce(prj.display_name, e.project_id),
                'claimant_display_name', public.crm__internal_resolve_user_display_name(d.claimant_app_user_id),
                'live_entry_recruiter_name', case
                  when e.provider_type = 'vendor' then coalesce(vnd.display_name, rec.display_name, 'Đối tác cung ứng')
                  else coalesce(rec.display_name, 'Nội bộ HRP')
                end,
                'qlda_response_status', d.qlda_response_status,
                'qlda_response_note', d.qlda_response_note,
                'reason', d.reason,
                'version', d.version,
                'created_at', public.crm__internal_iso_utc(d.created_at)
              ) as item
            from public.crm_attribution_disputes d
            join public.direct_entries e on e.entry_id = d.entry_id
            left join public.worker_profiles wp
              on wp.worker_id = public.crm__internal_resolve_root_worker_id(e.worker_id)
            left join public.direct_entry_projects prj on prj.project_id = e.project_id
            left join public.recruiters rec on rec.recruiter_id = e.recruiter_id
            left join public.vendors vnd on vnd.vendor_id = e.vendor_id
           where d.status = 'OPEN'
           order by (d.qlda_response_status = 'DECLINED') desc, d.created_at desc, d.dispute_id desc
           limit 4
          ) sub;

        select coalesce(
          pg_catalog.jsonb_agg(sub.item order by sub.created_at desc),
          '[]'::jsonb
        )
          into v_reconcile_items
          from (
            select
              cv.created_at,
              pg_catalog.jsonb_build_object(
                'conversion_id', cv.conversion_id,
                'care_cycle_id', cv.care_cycle_id,
                'full_name', ct.full_name,
                'worker_code', wp.worker_code,
                'target_project_id', cv.target_project_id,
                'target_project_name', prj.display_name,
                'match_tier', cv.match_tier,
                'created_at', public.crm__internal_iso_utc(cv.created_at)
              ) as item
            from public.crm_conversions cv
            join public.crm_care_cycles c on c.care_cycle_id = cv.care_cycle_id
            join public.crm_contacts ct on ct.contact_id = c.contact_id
            left join public.worker_profiles wp
              on wp.worker_id = public.crm__internal_resolve_root_worker_id(coalesce(cv.worker_id, ct.worker_id))
            left join public.direct_entry_projects prj on prj.project_id = cv.target_project_id
           where cv.status = 'PENDING_RECONCILE'
           order by cv.created_at desc, cv.conversion_id desc
           limit 4
          ) sub;

        v_card_crm_manage := pg_catalog.jsonb_build_object(
          'resolver_only_mode', (not v_can_manage_crm and v_can_resolve_crm_disputes),
          'common_pool_queued', coalesce(v_pool_queued, 0),
          'vendor_queued_available', coalesce(v_vendor_queued, 0),
          'stop_care_proposed_count', coalesce(v_stop_care_proposed, 0),
          'pending_reconcile_count', coalesce(v_pending_reconcile, 0),
          'open_disputes_count', coalesce(v_open_disputes, 0),
          'inbox_needs_assignment_count', coalesce(v_inbox_needs_assign, 0),
          'inbox_sla_breached_count', coalesce(v_inbox_team_sla, 0),
          'reconcile_items', coalesce(v_reconcile_items, '[]'::jsonb),
          'open_dispute_items', coalesce(v_open_dispute_items, '[]'::jsonb),
          'unassigned_inbox_items', coalesce(v_unassigned_inbox, '[]'::jsonb)
        );
        v_status_crm_manage := 'ok';
      end;
    exception when others then
      v_status_crm_manage := 'degraded';
      v_card_crm_manage := null;
    end;
  end if;

  -- ---------------------------------------------------------------------------
  -- 6. Card 3: card_recruit_ops (NVTD + QLDA recruitment & worker operations)
  -- ---------------------------------------------------------------------------
  if v_can_direct_entry or v_is_project_manager or v_recruiter_id is not null then
    begin
      declare
        v_hired_week integer := 0;
        v_hired_month integer := 0;
        v_pending_confirm integer := 0;
        v_cccd_review integer := 0;
        v_open_posts integer := 0;
        v_my_open_posts integer := 0;
        v_transfer_unread integer := 0;
        v_pending_items jsonb := '[]'::jsonb;
        v_qlda_sa jsonb := null;
        v_wa_anomalies jsonb := null;
        v_crm_handoffs jsonb := null;
      begin
        if v_recruiter_id is not null or v_can_direct_entry then
          select
            pg_catalog.count(*) filter (
              where e.intake_confirmation_status = 'CONFIRMED'
                and coalesce((e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, e.first_work_date) >= v_week_start
                and coalesce((e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, e.first_work_date) <= v_today_vn
            )::integer,
            pg_catalog.count(*) filter (
              where e.intake_confirmation_status = 'CONFIRMED'
                and coalesce((e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, e.first_work_date) >= v_month_start
                and coalesce((e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, e.first_work_date) <= v_today_vn
            )::integer,
            pg_catalog.count(*) filter (
              where e.intake_confirmation_status = 'PENDING'
            )::integer
            into v_hired_week, v_hired_month, v_pending_confirm
            from public.direct_entries e
            join public.direct_entry_submissions s on s.submission_id = e.submission_id
           where s.state = 'SUBMITTED'
             and e.deleted_at is null
             and e.voided_at is null
             and (
               (v_recruiter_id is not null and e.recruiter_id = v_recruiter_id)
               or (v_recruiter_id is null and e.created_by_user_id = p_app_user_id)
               or (v_is_project_manager and e.project_id = any(v_managed_project_ids))
             );

          select pg_catalog.count(*)::integer
            into v_cccd_review
            from public.direct_entry_cccd_reconciliations r
            join public.direct_entries e on e.entry_id = r.entry_id
           where e.deleted_at is null
             and e.voided_at is null
             and r.status in ('MISMATCH', 'QR_UNREADABLE', 'PENDING')
             and (
               v_is_full_admin
               or e.created_by_user_id = p_app_user_id
               or (v_is_project_manager and e.project_id = any(v_managed_project_ids))
               or (v_tl_team_id is not null and e.team_id = v_tl_team_id)
             );
        end if;

        select
          pg_catalog.count(*) filter (where b.status = 'PUBLISHED')::integer,
          pg_catalog.count(*) filter (where b.status = 'PUBLISHED' and b.created_by_app_user_id = p_app_user_id)::integer
          into v_open_posts, v_my_open_posts
          from public.recruitment_project_briefs b;

        select pg_catalog.count(*)::integer
          into v_transfer_unread
          from public.worker_identity_transfer_notifications n
         where n.recipient_app_user_id = p_app_user_id
           and n.resolved_at is null
           and n.read_at is null
           and n.channel_state in ('IN_APP_READY', 'OUTBOX_PENDING', 'DELIVERED', 'FAILED');

        select coalesce(
          pg_catalog.jsonb_agg(sub.item order by sub.prio asc, sub.sort_ts desc),
          '[]'::jsonb
        )
          into v_pending_items
          from (
            (
              select
                0 as prio,
                n.created_at as sort_ts,
                pg_catalog.jsonb_build_object(
                  'entry_id', n.target_entry_id,
                  'employee_code', coalesce(te.employee_code, ''),
                  'worker_name', n.worker_display_name,
                  'project_id', n.target_project_id,
                  'project_name', prj.display_name,
                  'issue_kind', 'TRANSFER_NOTIFICATION',
                  'notification_id', n.notification_id,
                  'first_work_date', case when te.first_work_date is not null then te.first_work_date::text else null end
                ) as item
              from public.worker_identity_transfer_notifications n
              left join public.direct_entries te on te.entry_id = n.target_entry_id
              left join public.direct_entry_projects prj on prj.project_id = n.target_project_id
             where n.recipient_app_user_id = p_app_user_id
               and n.resolved_at is null
             order by (n.read_at is not null) asc, n.created_at desc
             limit 2
            )
            union all
            (
              select
                1 as prio,
                r.updated_at as sort_ts,
                pg_catalog.jsonb_build_object(
                  'entry_id', e.entry_id,
                  'employee_code', e.employee_code,
                  'worker_name', coalesce(nullif(pg_catalog.btrim(e.worker_details->>'display_name'), ''), e.employee_code),
                  'project_id', e.project_id,
                  'project_name', prj.display_name,
                  'issue_kind', case r.status
                    when 'MISMATCH' then 'CCCD_MISMATCH'
                    when 'QR_UNREADABLE' then 'CCCD_QR_UNREADABLE'
                    else 'CCCD_PENDING'
                  end,
                  'notification_id', null,
                  'first_work_date', e.first_work_date::text
                ) as item
              from public.direct_entry_cccd_reconciliations r
              join public.direct_entries e on e.entry_id = r.entry_id
              left join public.direct_entry_projects prj on prj.project_id = e.project_id
             where e.deleted_at is null
               and e.voided_at is null
               and r.status in ('MISMATCH', 'QR_UNREADABLE', 'PENDING')
               and (
                 v_is_full_admin
                 or e.created_by_user_id = p_app_user_id
                 or (v_is_project_manager and e.project_id = any(v_managed_project_ids))
                 or (v_tl_team_id is not null and e.team_id = v_tl_team_id)
               )
             order by (r.status = 'MISMATCH') desc, r.updated_at desc
             limit 2
            )
            union all
            (
              select
                2 as prio,
                e.created_at as sort_ts,
                pg_catalog.jsonb_build_object(
                  'entry_id', e.entry_id,
                  'employee_code', e.employee_code,
                  'worker_name', coalesce(nullif(pg_catalog.btrim(e.worker_details->>'display_name'), ''), e.employee_code),
                  'project_id', e.project_id,
                  'project_name', prj.display_name,
                  'issue_kind', 'PENDING_CONFIRMATION',
                  'notification_id', null,
                  'first_work_date', e.first_work_date::text
                ) as item
              from public.direct_entries e
              join public.direct_entry_submissions s on s.submission_id = e.submission_id
              left join public.direct_entry_projects prj on prj.project_id = e.project_id
             where s.state = 'SUBMITTED'
               and e.deleted_at is null
               and e.voided_at is null
               and e.intake_confirmation_status = 'PENDING'
               and (
                 (v_recruiter_id is not null and e.recruiter_id = v_recruiter_id)
                 or (v_recruiter_id is null and e.created_by_user_id = p_app_user_id)
                 or (v_is_project_manager and e.project_id = any(v_managed_project_ids))
               )
             order by e.created_at desc
             limit 2
            )
            limit 4
          ) sub;

        if v_is_project_manager then
          declare
            v_sa_needs_info integer := 0;
            v_sa_retake integer := 0;
            v_sa_not_uploaded integer := 0;
            v_sa_items jsonb := '[]'::jsonb;
            v_wa_open integer := 0;
            v_wa_missing integer := 0;
            v_wa_mid_shift integer := 0;
          begin
            select
              pg_catalog.count(*) filter (where r.request_state = 'NEEDS_INFO')::integer,
              pg_catalog.count(*) filter (where r.request_state = 'APPROVED' and r.evidence_review_state = 'RETAKE_REQUIRED')::integer,
              pg_catalog.count(*) filter (where r.request_state = 'APPROVED' and r.evidence_review_state = 'NOT_UPLOADED')::integer
              into v_sa_needs_info, v_sa_retake, v_sa_not_uploaded
              from public.salary_advance_requests r
             where r.created_by_user_id = p_app_user_id
               and r.project_id = any(v_managed_project_ids)
               and (
                 r.request_state = 'NEEDS_INFO'
                 or (r.request_state = 'APPROVED' and r.evidence_review_state in ('RETAKE_REQUIRED', 'NOT_UPLOADED'))
               );

            select coalesce(
              pg_catalog.jsonb_agg(sub.item order by sub.prio asc, sub.last_activity_at desc),
              '[]'::jsonb
            )
              into v_sa_items
              from (
                select
                  case
                    when r.request_state = 'NEEDS_INFO' then 0
                    when r.evidence_review_state = 'RETAKE_REQUIRED' then 1
                    else 2
                  end as prio,
                  r.last_activity_at,
                  pg_catalog.jsonb_build_object(
                    'request_id', r.request_id,
                    'project_id', r.project_id,
                    'project_name', prj.display_name,
                    'worker_name', public.salary_advance__internal_worker_display_name(e.worker_details),
                    'requested_amount_vnd', r.requested_amount_vnd,
                    'request_state', r.request_state,
                    'evidence_review_state', r.evidence_review_state,
                    'payment_method', coalesce(r.payment_method, 'CASH'),
                    'version', r.version
                  ) as item
                from public.salary_advance_requests r
                join public.direct_entries e on e.entry_id = r.worker_entry_id
                left join public.direct_entry_projects prj on prj.project_id = r.project_id
               where r.created_by_user_id = p_app_user_id
                 and r.project_id = any(v_managed_project_ids)
                 and (
                   r.request_state = 'NEEDS_INFO'
                   or (r.request_state = 'APPROVED' and r.evidence_review_state in ('RETAKE_REQUIRED', 'NOT_UPLOADED'))
                 )
               order by 1 asc, r.last_activity_at desc, r.request_id desc
               limit 4
              ) sub;

            v_qlda_sa := pg_catalog.jsonb_build_object(
              'needs_info_count', coalesce(v_sa_needs_info, 0),
              'retake_required_count', coalesce(v_sa_retake, 0),
              'not_uploaded_count', coalesce(v_sa_not_uploaded, 0),
              'items', coalesce(v_sa_items, '[]'::jsonb)
            );

            select
              pg_catalog.count(*) filter (where wr.shift_status = 'OPEN')::integer,
              pg_catalog.count(*) filter (where wr.shift_status = 'MISSING_CHECKOUT')::integer,
              pg_catalog.count(*) filter (where wr.shift_status = 'PROJECT_CHANGED_MID_SHIFT')::integer
              into v_wa_open, v_wa_missing, v_wa_mid_shift
              from public.worker_attendance__internal_reconciliation_rows(
                v_now,
                v_today_vn,
                v_today_vn - 7,
                v_today_vn,
                false,
                v_managed_project_ids,
                array[]::uuid[],
                array[]::uuid[],
                null,
                null,
                null,
                16
              ) wr;

            v_wa_anomalies := pg_catalog.jsonb_build_object(
              'open_count', coalesce(v_wa_open, 0),
              'missing_checkout_count', coalesce(v_wa_missing, 0),
              'project_changed_mid_shift_count', coalesce(v_wa_mid_shift, 0)
            );
          end;
        end if;

        if not public.crm__internal_is_bod_viewer_only(p_app_user_id) then
          declare
            v_is_handoff_global boolean := (
              v_is_full_admin
              or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_admin', 'ALL', null)
            );
            v_handoff_total integer := 0;
            v_handoff_items jsonb := '[]'::jsonb;
            v_qlda_dispute_total integer := 0;
            v_qlda_dispute_items jsonb := '[]'::jsonb;
          begin
            if v_is_handoff_global or coalesce(pg_catalog.array_length(v_managed_project_ids, 1), 0) > 0 then
              select pg_catalog.count(*)::integer
                into v_handoff_total
                from public.crm_conversions cv
                join public.crm_care_cycles c on c.care_cycle_id = cv.care_cycle_id
                join public.worker_profiles wp
                  on wp.worker_id = coalesce(public.crm__internal_resolve_root_worker_id(cv.worker_id), cv.worker_id)
               where cv.status = 'WAITING_ENTRY'
                 and cv.match_tier = 'TIER1_WORKER_ID'
                 and cv.candidate_entry_id is null
                 and cv.worker_id is not null
                 and cv.target_project_id is not null
                 and c.queue_state <> 'CLOSED'
                 and not coalesce(c.archived_to_stop_care, false)
                 and (v_is_handoff_global or cv.target_project_id = any(v_managed_project_ids));

              select coalesce(
                pg_catalog.jsonb_agg(sub.item order by sub.created_at desc, sub.conversion_id desc),
                '[]'::jsonb
              )
                into v_handoff_items
                from (
                  select
                    cv.created_at,
                    cv.conversion_id,
                    pg_catalog.jsonb_build_object(
                      'conversion_id', cv.conversion_id,
                      'care_cycle_id', cv.care_cycle_id,
                      'worker_id', wp.worker_id,
                      'worker_code', wp.worker_code,
                      'full_name', coalesce(nullif(pg_catalog.btrim(wp.display_name), ''), ct.full_name),
                      'phone', coalesce(
                        (
                          select cp.phone_normalized
                            from public.crm_contact_phones cp
                           where cp.contact_id = cv.contact_id
                             and cp.active = true
                           order by cp.is_primary desc, cp.created_at asc
                           limit 1
                        ),
                        public.crm__internal_normalize_phone(wp.phone),
                        nullif(pg_catalog.btrim(wp.phone), '')
                      ),
                      'target_project_id', cv.target_project_id,
                      'target_project_name', coalesce(prj.display_name, cv.target_project_id),
                      'advisor_app_user_id', cv.marketing_owner_app_user_id,
                      'advisor_display_name', public.crm__internal_resolve_user_display_name(cv.marketing_owner_app_user_id),
                      'advisor_recruiter_id', public.crm__internal_resolve_advisor_hrp_recruiter_id(cv.marketing_owner_app_user_id),
                      'handoff_note', cv.handoff_note,
                      'created_at', public.crm__internal_iso_utc(cv.created_at)
                    ) as item
                  from public.crm_conversions cv
                  join public.crm_care_cycles c on c.care_cycle_id = cv.care_cycle_id
                  join public.crm_contacts ct on ct.contact_id = cv.contact_id
                  join public.worker_profiles wp
                    on wp.worker_id = coalesce(public.crm__internal_resolve_root_worker_id(cv.worker_id), cv.worker_id)
                  left join public.direct_entry_projects prj on prj.project_id = cv.target_project_id
                 where cv.status = 'WAITING_ENTRY'
                   and cv.match_tier = 'TIER1_WORKER_ID'
                   and cv.candidate_entry_id is null
                   and cv.worker_id is not null
                   and cv.target_project_id is not null
                   and c.queue_state <> 'CLOSED'
                   and not coalesce(c.archived_to_stop_care, false)
                   and (v_is_handoff_global or cv.target_project_id = any(v_managed_project_ids))
                 order by cv.created_at desc, cv.conversion_id desc
                 limit 4
                ) sub;
            end if;

            select pg_catalog.count(*)::integer
              into v_qlda_dispute_total
              from public.crm_attribution_disputes d
              join public.direct_entries e
                on e.entry_id = d.entry_id
               and e.voided_at is null
               and e.deleted_at is null
              join public.direct_entry_submissions s
                on s.submission_id = e.submission_id
               and s.state = 'SUBMITTED'
             where d.status = 'OPEN'
               and d.qlda_response_status = 'PENDING'
               and (v_is_handoff_global or d.claimant_app_user_id <> p_app_user_id)
               and (
                 v_is_handoff_global
                 or e.created_by_user_id = p_app_user_id
                 or (
                   coalesce(pg_catalog.array_length(v_managed_project_ids, 1), 0) > 0
                   and e.project_id = any(v_managed_project_ids)
                 )
               );

            if coalesce(v_qlda_dispute_total, 0) > 0 then
              select coalesce(
                pg_catalog.jsonb_agg(sub.item order by sub.created_at desc, sub.dispute_id desc),
                '[]'::jsonb
              )
                into v_qlda_dispute_items
                from (
                  select
                    d.created_at,
                    d.dispute_id,
                    pg_catalog.jsonb_build_object(
                      'dispute_id', d.dispute_id,
                      'entry_id', d.entry_id,
                      'care_cycle_id', d.care_cycle_id,
                      'worker_id', wp.worker_id,
                      'worker_code', wp.worker_code,
                      'employee_code', e.employee_code,
                      'worker_name', coalesce(nullif(pg_catalog.btrim(wp.display_name), ''), e.worker_details->>'display_name', e.employee_code),
                      'full_name', coalesce(nullif(pg_catalog.btrim(wp.display_name), ''), e.worker_details->>'display_name', e.employee_code),
                      'project_id', e.project_id,
                      'project_name', coalesce(prj.display_name, e.project_id),
                      'target_project_id', c_disp.target_project_id,
                      'target_project_name', tprj.display_name,
                      'first_work_date', e.first_work_date::text,
                      'live_entry_recruiter_name', case
                        when e.provider_type = 'vendor' then coalesce(v_live.display_name, r_live.display_name, 'Đối tác cung ứng')
                        else coalesce(r_live.display_name, 'Nội bộ HRP')
                      end,
                      'claimant_app_user_id', d.claimant_app_user_id,
                      'claimant_display_name', public.crm__internal_resolve_user_display_name(d.claimant_app_user_id),
                      'reason', d.reason,
                      'qlda_response_status', d.qlda_response_status,
                      'version', d.version,
                      'created_at', public.crm__internal_iso_utc(d.created_at)
                    ) as item
                  from public.crm_attribution_disputes d
                  join public.direct_entries e
                    on e.entry_id = d.entry_id
                   and e.voided_at is null
                   and e.deleted_at is null
                  join public.direct_entry_submissions s
                    on s.submission_id = e.submission_id
                   and s.state = 'SUBMITTED'
                  join public.direct_entry_projects prj
                    on prj.project_id = e.project_id
                  left join public.crm_care_cycles c_disp
                    on c_disp.care_cycle_id = d.care_cycle_id
                  left join public.direct_entry_projects tprj
                    on tprj.project_id = c_disp.target_project_id
                  left join public.worker_profiles wp
                    on wp.worker_id = public.crm__internal_resolve_root_worker_id(e.worker_id)
                  left join public.recruiters r_live
                    on r_live.recruiter_id = e.recruiter_id
                  left join public.vendors v_live
                    on v_live.vendor_id = e.vendor_id
                 where d.status = 'OPEN'
                   and d.qlda_response_status = 'PENDING'
                   and (v_is_handoff_global or d.claimant_app_user_id <> p_app_user_id)
                   and (
                     v_is_handoff_global
                     or e.created_by_user_id = p_app_user_id
                     or (
                       coalesce(pg_catalog.array_length(v_managed_project_ids, 1), 0) > 0
                       and e.project_id = any(v_managed_project_ids)
                     )
                   )
                 order by d.created_at desc, d.dispute_id desc
                 limit 4
                ) sub;
            end if;

            if v_is_project_manager or v_is_handoff_global or coalesce(v_qlda_dispute_total, 0) > 0 then
              v_crm_handoffs := pg_catalog.jsonb_build_object(
                'total_count', coalesce(v_handoff_total, 0),
                'items', coalesce(v_handoff_items, '[]'::jsonb),
                'qlda_disputes_count', coalesce(v_qlda_dispute_total, 0),
                'qlda_disputes', coalesce(v_qlda_dispute_items, '[]'::jsonb),
                'actionable_total_count', (coalesce(v_handoff_total, 0) + coalesce(v_qlda_dispute_total, 0))
              );
            end if;
          end;
        end if;

        v_card_recruit_ops := pg_catalog.jsonb_build_object(
          'is_project_manager', v_is_project_manager,
          'my_hired_week_count', coalesce(v_hired_week, 0),
          'my_hired_month_count', coalesce(v_hired_month, 0),
          'pending_confirmation_count', coalesce(v_pending_confirm, 0),
          'cccd_needs_review_count', coalesce(v_cccd_review, 0),
          'open_posts_count', coalesce(v_open_posts, 0),
          'my_open_posts_count', coalesce(v_my_open_posts, 0),
          'transfer_unread_count', coalesce(v_transfer_unread, 0),
          'pending_items', coalesce(v_pending_items, '[]'::jsonb),
          'qlda_salary_advance_attention', v_qlda_sa,
          'worker_attendance_anomalies', v_wa_anomalies,
          'crm_pending_handoffs', v_crm_handoffs
        );
        v_status_recruit_ops := 'ok';
      end;
    exception when others then
      v_status_recruit_ops := 'degraded';
      v_card_recruit_ops := null;
    end;
  end if;

  -- ---------------------------------------------------------------------------
  -- 7. Card 4: card_manager_people (Hot indexes only, LIMIT 4, ZERO monthly matrix)
  -- ---------------------------------------------------------------------------
  if v_can_view_manager_people then
    begin
      declare
        v_leave_pending_count integer := 0;
        v_leave_pending_items jsonb := '[]'::jsonb;
        v_exp_pending_count integer := 0;
        v_exp_pending_items jsonb := '[]'::jsonb;
        v_wr_pending_count integer := 0;
        v_wr_pending_items jsonb := '[]'::jsonb;
        v_today_att jsonb := null;
      begin
        if v_can_approve_leave then
          select pg_catalog.count(*)::integer
            into v_leave_pending_count
            from public.leave_requests r
           where r.status = 'PENDING'
             and public.leave_management__internal_can_actor_decide_request(p_app_user_id, r, v_today_vn);

          select coalesce(
            pg_catalog.jsonb_agg(sub.item order by sub.submitted_at desc, sub.request_id desc),
            '[]'::jsonb
          )
            into v_leave_pending_items
            from (
              select
                r.submitted_at,
                r.request_id,
                pg_catalog.jsonb_build_object(
                  'request_id', r.request_id,
                  'employee_name', coalesce(ident.employee_display_name, u.display_name),
                  'employee_code', ident.personnel_code,
                  'requested_units', r.requested_units,
                  'pay_treatment', r.pay_treatment,
                  'start_date', (select pg_catalog.min(d.leave_date)::text from public.leave_request_days d where d.request_id = r.request_id),
                  'end_date', (select pg_catalog.max(d.leave_date)::text from public.leave_request_days d where d.request_id = r.request_id),
                  'submitted_at', public.crm__internal_iso_utc(r.submitted_at),
                  'row_version', r.row_version
                ) as item
              from public.leave_requests r
              join public.direct_entry_app_users u on u.app_user_id = r.app_user_id
              left join lateral public.attendance__internal_resolve_employee_identity(r.app_user_id) ident on true
             where r.status = 'PENDING'
               and public.leave_management__internal_can_actor_decide_request(p_app_user_id, r, v_today_vn)
             order by r.submitted_at desc, r.request_id desc
             limit 4
            ) sub;

          select pg_catalog.count(*)::integer
            into v_exp_pending_count
            from public.attendance_explanations ae
           where ae.status = 'PENDING'
             and public.attendance_explanation__internal_can_actor_decide(p_app_user_id, ae, v_today_vn);

          select coalesce(
            pg_catalog.jsonb_agg(sub.item order by sub.submitted_at desc, sub.explanation_id desc),
            '[]'::jsonb
          )
            into v_exp_pending_items
            from (
              select
                ae.submitted_at,
                ae.explanation_id,
                pg_catalog.jsonb_build_object(
                  'explanation_id', ae.explanation_id,
                  'employee_name', coalesce(ident.employee_display_name, u.display_name),
                  'employee_code', ident.personnel_code,
                  'business_date', ae.business_date::text,
                  'slot_code', ae.slot_code,
                  'slot_label', ae.slot_label,
                  'target_time', ae.target_time,
                  'original_slot_status', ae.original_slot_status,
                  'submitted_at', public.crm__internal_iso_utc(ae.submitted_at),
                  'row_version', ae.row_version
                ) as item
              from public.attendance_explanations ae
              join public.direct_entry_app_users u on u.app_user_id = ae.app_user_id
              left join lateral public.attendance__internal_resolve_employee_identity(ae.app_user_id) ident on true
             where ae.status = 'PENDING'
               and public.attendance_explanation__internal_can_actor_decide(p_app_user_id, ae, v_today_vn)
             order by ae.submitted_at desc, ae.explanation_id desc
             limit 4
            ) sub;
        end if;

        if v_can_review_work_reports then
          select pg_catalog.count(*)::integer
            into v_wr_pending_count
            from public.work_report_obligations o
            join public.work_report_submissions s on s.obligation_id = o.obligation_id
           where o.obligation_status = 'ACTIVE'
             and s.state = 'PENDING_REVIEW'
             and exists (
               select 1
                 from public.work_report__internal_resolve_capability_authority(
                   p_app_user_id, 'report_review', o.template_id, o.snapshot_team_id, v_now
                 ) auth
             );

          select coalesce(
            pg_catalog.jsonb_agg(sub.item order by sub.submitted_at desc, sub.obligation_id desc),
            '[]'::jsonb
          )
            into v_wr_pending_items
            from (
              select
                coalesce(s.latest_submitted_at, s.updated_at, s.created_at) as submitted_at,
                o.obligation_id,
                pg_catalog.jsonb_build_object(
                  'obligation_id', o.obligation_id,
                  'submission_id', s.submission_id,
                  'template_name', t.display_name,
                  'assignee_name', coalesce(public.work_report__internal_user_display_name(u.app_user_id), u.display_name),
                  'team_name', coalesce(o.snapshot_team_display_name, tm.display_name, o.snapshot_team_code, tm.code),
                  'period_key', o.period_key,
                  'submitted_at', public.crm__internal_iso_utc(coalesce(s.latest_submitted_at, s.updated_at, s.created_at)),
                  'is_late', s.is_late,
                  'version', s.version
                ) as item
              from public.work_report_obligations o
              join public.work_report_submissions s on s.obligation_id = o.obligation_id
              join public.work_report_templates t on t.template_id = o.template_id
              join public.direct_entry_app_users u on u.app_user_id = o.assignee_app_user_id
              left join public.teams tm on tm.team_id = o.snapshot_team_id
             where o.obligation_status = 'ACTIVE'
               and s.state = 'PENDING_REVIEW'
               and exists (
                 select 1
                   from public.work_report__internal_resolve_capability_authority(
                     p_app_user_id, 'report_review', o.template_id, o.snapshot_team_id, v_now
                   ) auth
               )
             order by coalesce(s.latest_submitted_at, s.updated_at, s.created_at) desc, o.obligation_id desc
             limit 4
            ) sub;
        end if;

        if v_can_view_attendance_report then
          declare
            v_checked_in_emps integer := 0;
            v_total_checkins integer := 0;
            v_approved_leave_today integer := 0;
            v_pending_leave_today integer := 0;
            v_att_preview jsonb := '[]'::jsonb;
          begin
            with scoped_today as (
              select c.checkin_id, c.app_user_id, c.sequence_in_day, c.captured_at, c.distance_status
                from public.attendance_checkins c
               where c.business_date = v_today_vn
                 and (
                   v_att_scope_kind = 'all'
                   or public.attendance__internal_is_employee_in_scope_on_date(
                     v_att_scope_kind,
                     v_att_scope_team_ids,
                     v_att_scope_dept_ids,
                     c.app_user_id,
                     v_today_vn,
                     v_today_vn,
                     v_now
                   )
                 )
            )
            select
              pg_catalog.count(distinct st.app_user_id)::integer,
              pg_catalog.count(*)::integer,
              coalesce((
                select pg_catalog.jsonb_agg(sub.item order by sub.captured_at desc, sub.checkin_id desc)
                  from (
                    select
                      st2.captured_at,
                      st2.checkin_id,
                      pg_catalog.jsonb_build_object(
                        'checkin_id', st2.checkin_id,
                        'app_user_id', st2.app_user_id,
                        'employee_name', coalesce(ident.employee_display_name, u.display_name),
                        'employee_code', ident.personnel_code,
                        'sequence_in_day', st2.sequence_in_day,
                        'captured_at', public.crm__internal_iso_utc(st2.captured_at),
                        'distance_status', st2.distance_status
                      ) as item
                    from scoped_today st2
                    join public.direct_entry_app_users u on u.app_user_id = st2.app_user_id
                    left join lateral public.attendance__internal_resolve_employee_identity(st2.app_user_id) ident on true
                    order by st2.captured_at desc, st2.checkin_id desc
                    limit 4
                  ) sub
              ), '[]'::jsonb)
              into v_checked_in_emps, v_total_checkins, v_att_preview
              from scoped_today st;

            select
              pg_catalog.count(distinct lr.app_user_id) filter (where lr.status = 'APPROVED')::integer,
              pg_catalog.count(distinct lr.app_user_id) filter (where lr.status = 'PENDING')::integer
              into v_approved_leave_today, v_pending_leave_today
              from public.leave_request_days d
              join public.leave_requests lr on lr.request_id = d.request_id
             where d.leave_date = v_today_vn
               and d.is_active = true
               and lr.status in ('APPROVED', 'PENDING')
               and (
                 v_att_scope_kind = 'all'
                 or public.attendance__internal_is_employee_in_scope_on_date(
                   v_att_scope_kind,
                   v_att_scope_team_ids,
                   v_att_scope_dept_ids,
                   lr.app_user_id,
                   v_today_vn,
                   v_today_vn,
                   v_now
                 )
               );

            v_today_att := pg_catalog.jsonb_build_object(
              'business_date', v_today_vn::text,
              'scope_kind', v_att_scope_kind,
              'checked_in_employees_count', coalesce(v_checked_in_emps, 0),
              'total_checkins_count', coalesce(v_total_checkins, 0),
              'approved_leave_today_count', coalesce(v_approved_leave_today, 0),
              'pending_leave_today_count', coalesce(v_pending_leave_today, 0),
              'preview_items', coalesce(v_att_preview, '[]'::jsonb)
            );
          end;
        end if;

        v_card_manager_people := pg_catalog.jsonb_build_object(
          'can_approve_leave', v_can_approve_leave,
          'can_approve_explanations', v_can_approve_leave,
          'can_review_work_reports', v_can_review_work_reports,
          'can_view_attendance_report', v_can_view_attendance_report,
          'can_view_leave_admin', v_can_view_leave_admin,
          'leave_pending_count', coalesce(v_leave_pending_count, 0),
          'leave_pending_items', coalesce(v_leave_pending_items, '[]'::jsonb),
          'explanation_pending_count', coalesce(v_exp_pending_count, 0),
          'explanation_pending_items', coalesce(v_exp_pending_items, '[]'::jsonb),
          'work_report_pending_count', coalesce(v_wr_pending_count, 0),
          'work_report_pending_items', coalesce(v_wr_pending_items, '[]'::jsonb),
          'today_attendance', v_today_att
        );
        v_status_manager_people := 'ok';
      end;
    exception when others then
      v_status_manager_people := 'degraded';
      v_card_manager_people := null;
    end;
  end if;

  -- ---------------------------------------------------------------------------
  -- 8. Card 5: card_attendance_self (Self check-in, leave, explanations, work reports, bulletins)
  -- ---------------------------------------------------------------------------
  begin
    declare
      v_self_checkin_cnt integer := 0;
      v_self_first_at timestamptz := null;
      v_self_last_at timestamptz := null;
      v_m_days integer := 0;
      v_m_checkins integer := 0;
      v_m_leave_units integer := 0;
      v_m_exp_approved integer := 0;
      v_leave_readonly jsonb := '{}'::jsonb;
      v_leave_pending_cnt integer := 0;
      v_carry_expiry date := null;
      v_exp_self_pending integer := 0;
      v_day_eval jsonb := '{}'::jsonb;
      v_today_eligible_cnt integer := 0;
      v_wr_active integer := 0;
      v_wr_overdue integer := 0;
      v_wr_rejected integer := 0;
      v_wr_items jsonb := '[]'::jsonb;
      v_bulletin_cutoff timestamptz := greatest(v_now - interval '7 days', v_user.created_at);
      v_bulletin_unread integer := 0;
      v_bulletin_items jsonb := '[]'::jsonb;
    begin
      select
        pg_catalog.count(*)::integer,
        pg_catalog.min(c.captured_at),
        pg_catalog.max(c.captured_at)
        into v_self_checkin_cnt, v_self_first_at, v_self_last_at
        from public.attendance_checkins c
       where c.app_user_id = p_app_user_id
         and c.business_date = v_today_vn;

      select
        pg_catalog.count(distinct c.business_date)::integer,
        pg_catalog.count(*)::integer
        into v_m_days, v_m_checkins
        from public.attendance_checkins c
       where c.app_user_id = p_app_user_id
         and c.business_date between v_month_start and v_today_vn;

      select coalesce(pg_catalog.sum(d.half_day_units), 0)::integer
        into v_m_leave_units
        from public.leave_request_days d
        join public.leave_requests r on r.request_id = d.request_id
       where d.app_user_id = p_app_user_id
         and d.is_active = true
         and r.status = 'APPROVED'
         and d.leave_date between v_month_start and (v_month_start + interval '1 month - 1 day')::date;

      select pg_catalog.count(*)::integer
        into v_m_exp_approved
        from public.attendance_explanations ae
       where ae.app_user_id = p_app_user_id
         and ae.status = 'APPROVED'
         and ae.business_date between v_month_start and v_today_vn;

      v_leave_readonly := public.hrp_profile__internal_compute_leave_readonly(p_app_user_id, v_today_vn);

      select pg_catalog.count(*)::integer
        into v_leave_pending_cnt
        from public.leave_requests r
       where r.app_user_id = p_app_user_id
         and r.status = 'PENDING';

      select pg_catalog.min(l.expires_after_date)
        into v_carry_expiry
        from public.leave_lots l
       where l.app_user_id = p_app_user_id
         and l.leave_year = v_year
         and l.lot_kind = 'CARRY_OVER'
         and l.expires_after_date is not null
         and l.expires_after_date >= v_today_vn
         and (l.granted_units - l.reserved_units - l.consumed_units - l.expired_units) > 0;

      select pg_catalog.count(*)::integer
        into v_exp_self_pending
        from public.attendance_explanations ae
       where ae.app_user_id = p_app_user_id
         and ae.status = 'PENDING';

      v_day_eval := public.attendance_explanation__internal_evaluate_employee_day_slots(p_app_user_id, v_today_vn);
      select pg_catalog.count(*)::integer
        into v_today_eligible_cnt
        from pg_catalog.jsonb_array_elements(coalesce(v_day_eval->'slots', '[]'::jsonb)) as sl
       where coalesce((sl->>'eligible_for_explanation')::boolean, false) = true;

      select
        pg_catalog.count(*) filter (where o.obligation_status = 'ACTIVE')::integer,
        pg_catalog.count(*) filter (
          where o.obligation_status = 'ACTIVE'
            and coalesce(s.state, 'NOT_STARTED') in ('NOT_STARTED', 'DRAFT')
            and v_now > o.due_at
            and coalesce(o.reopened_until < v_now, true)
        )::integer,
        pg_catalog.count(*) filter (
          where o.obligation_status = 'ACTIVE'
            and s.state = 'REJECTED'
        )::integer
        into v_wr_active, v_wr_overdue, v_wr_rejected
        from public.work_report_obligations o
        left join public.work_report_submissions s on s.obligation_id = o.obligation_id
       where o.assignee_app_user_id = p_app_user_id
         and o.obligation_status = 'ACTIVE';

      select coalesce(
        pg_catalog.jsonb_agg(sub.item order by sub.is_rej desc, sub.due_at asc),
        '[]'::jsonb
      )
        into v_wr_items
        from (
          select
            (s.state = 'REJECTED') as is_rej,
            o.due_at,
            pg_catalog.jsonb_build_object(
              'obligation_id', o.obligation_id,
              'template_name', t.display_name,
              'period_key', o.period_key,
              'due_at', public.crm__internal_iso_utc(o.due_at),
              'submission_state', coalesce(s.state, 'NOT_STARTED'),
              'is_overdue', (
                coalesce(s.state, 'NOT_STARTED') in ('NOT_STARTED', 'DRAFT')
                and v_now > o.due_at
                and coalesce(o.reopened_until < v_now, true)
              )
            ) as item
          from public.work_report_obligations o
          join public.work_report_templates t on t.template_id = o.template_id
          left join public.work_report_submissions s on s.obligation_id = o.obligation_id
         where o.assignee_app_user_id = p_app_user_id
           and o.obligation_status = 'ACTIVE'
         order by (s.state = 'REJECTED') desc,
                  (coalesce(s.state, 'NOT_STARTED') in ('NOT_STARTED', 'DRAFT')) desc,
                  o.due_at asc,
                  o.obligation_id desc
         limit 4
        ) sub;

      v_bulletin_unread := public.hr_bulletin__internal_count_unread(p_app_user_id, v_bulletin_cutoff);

      select coalesce(
        pg_catalog.jsonb_agg(sub.item order by sub.is_pinned desc, sub.published_at desc nulls last),
        '[]'::jsonb
      )
        into v_bulletin_items
        from (
          select
            b.is_pinned,
            b.published_at,
            pg_catalog.jsonb_build_object(
              'bulletin_id', b.bulletin_id,
              'title', b.title,
              'category', b.category,
              'is_pinned', b.is_pinned,
              'is_unread', (
                b.published_at >= v_bulletin_cutoff
                and not exists (
                  select 1
                    from public.hr_bulletin_reads rd
                   where rd.bulletin_id = b.bulletin_id
                     and rd.app_user_id = p_app_user_id
                )
              ),
              'published_at', public.crm__internal_iso_utc(b.published_at)
            ) as item
          from public.hr_bulletins b
         where b.status = 'PUBLISHED'
         order by b.is_pinned desc, b.published_at desc nulls last, b.bulletin_id desc
         limit 3
        ) sub;

      v_card_attendance_self := pg_catalog.jsonb_build_object(
        'today_vn', v_today_vn::text,
        'today_checkin', pg_catalog.jsonb_build_object(
          'checked_in', (v_self_checkin_cnt > 0),
          'checkin_count', coalesce(v_self_checkin_cnt, 0),
          'first_checkin_at', public.crm__internal_iso_utc(v_self_first_at),
          'last_checkin_at', public.crm__internal_iso_utc(v_self_last_at)
        ),
        'month_attendance', pg_catalog.jsonb_build_object(
          'year_month', pg_catalog.to_char(v_today_vn, 'YYYY-MM'),
          'checked_in_days', coalesce(v_m_days, 0),
          'total_checkins', coalesce(v_m_checkins, 0),
          'approved_leave_days_units', coalesce(v_m_leave_units, 0),
          'approved_explanations_count', coalesce(v_m_exp_approved, 0)
        ),
        'leave', pg_catalog.jsonb_build_object(
          'profile_configured', coalesce((v_leave_readonly->>'profile_configured')::boolean, false),
          'employment_status', coalesce(v_leave_readonly->>'employment_status', 'UNCONFIGURED'),
          'available_units', coalesce((v_leave_readonly->'balance'->>'available_units')::integer, 0),
          'reserved_units', coalesce((v_leave_readonly->'balance'->>'reserved_units')::integer, 0),
          'pending_requests_count', coalesce(v_leave_pending_cnt, 0),
          'carry_over_units', coalesce((v_leave_readonly->'balance'->>'carry_over_units')::integer, 0),
          'carry_over_expires_after_date', case when v_carry_expiry is not null then v_carry_expiry::text else null end
        ),
        'my_explanations', pg_catalog.jsonb_build_object(
          'pending_count', coalesce(v_exp_self_pending, 0),
          'today_eligible_missing_or_late_count', coalesce(v_today_eligible_cnt, 0)
        ),
        'my_work_reports', pg_catalog.jsonb_build_object(
          'has_obligations', v_has_work_report_obligations,
          'active_count', coalesce(v_wr_active, 0),
          'overdue_count', coalesce(v_wr_overdue, 0),
          'rejected_count', coalesce(v_wr_rejected, 0),
          'items', coalesce(v_wr_items, '[]'::jsonb)
        ),
        'bulletins', pg_catalog.jsonb_build_object(
          'unread_count', coalesce(v_bulletin_unread, 0),
          'items', coalesce(v_bulletin_items, '[]'::jsonb)
        )
      );
      v_status_attendance_self := 'ok';
    end;
  exception when others then
    v_status_attendance_self := 'degraded';
    v_card_attendance_self := null;
  end;

  -- ---------------------------------------------------------------------------
  -- 9. Card 6: card_partner_finance (Vendor Finance + Accountant Salary Advance)
  -- ---------------------------------------------------------------------------
  if v_can_view_partner_finance then
    begin
      declare
        v_vf_payload jsonb := null;
        v_sa_acct_payload jsonb := null;
      begin
        if v_can_view_vfin then
          declare
            v_vf_overdue_minor bigint := 0;
            v_vf_overdue_cnt integer := 0;
            v_vf_partners_overdue integer := 0;
            v_vf_due_today_minor bigint := 0;
            v_vf_due_today_cnt integer := 0;
            v_vf_shared_adv bigint := 0;
            v_vf_uninit integer := 0;
            v_vf_hot jsonb := '[]'::jsonb;
          begin
            with partner_cat as (
              select 'VENDOR'::text as partner_kind, v.vendor_id as partner_id, v.display_name, v.active
                from public.vendors v
               where v.vendor_id <> '__system_vendor__'
              union all
              select 'COLLABORATOR'::text as partner_kind, c.collaborator_id as partner_id, c.display_name, c.active
                from public.collaborators c
               where c.collaborator_id <> '__system_vendor__'
            ),
            active_entries as (
              select e.entry_id,
                     e.partner_kind,
                     coalesce(e.vendor_id, e.collaborator_id) as partner_id,
                     e.ledger_scope,
                     e.project_id,
                     e.responsible_accountant_user_id as accountant_ref,
                     e.contract_type,
                     e.vendor_sequence,
                     e.balance_delta_minor,
                     e.amount_minor,
                     e.effective_date,
                     e.due_date
                from public.vendor_finance_entries e
               where e.effective_date <= v_auth_date
                 and e.entry_type <> 'REVERSAL'
                 and not exists (
                   select 1
                     from public.vendor_finance_entries rev
                    where rev.reverses_entry_id = e.entry_id
                      and rev.effective_date <= v_auth_date
                 )
                 and (
                   v_vfin_vis_scope = 'ALL'
                   or (e.ledger_scope = 'PROJECT_ACCOUNTANT' and e.responsible_accountant_user_id = p_app_user_id)
                 )
            ),
            subledger_red as (
              select ae.partner_kind, ae.partner_id, ae.ledger_scope, ae.project_id, ae.accountant_ref, ae.contract_type,
                     coalesce(pg_catalog.sum(ae.amount_minor::numeric) filter (where ae.balance_delta_minor < 0), 0::numeric) as total_red
                from active_entries ae
               group by ae.partner_kind, ae.partner_id, ae.ledger_scope, ae.project_id, ae.accountant_ref, ae.contract_type
            ),
            fifo as (
              select ae.partner_kind, ae.partner_id, ae.ledger_scope, ae.project_id, ae.accountant_ref, ae.contract_type,
                     ae.due_date,
                     (
                       ae.amount_minor::numeric - greatest(
                         0::numeric,
                         least(
                           ae.amount_minor::numeric,
                           coalesce(sr.total_red, 0::numeric) - (
                             pg_catalog.sum(ae.amount_minor::numeric) over (
                               partition by ae.partner_kind, ae.partner_id, ae.ledger_scope, ae.project_id, ae.accountant_ref, ae.contract_type
                               order by ae.effective_date asc, ae.vendor_sequence asc
                               rows between unbounded preceding and current row
                             ) - ae.amount_minor::numeric
                           )
                         )
                       )
                     ) as rem_payable
                from active_entries ae
                left join subledger_red sr
                  on sr.partner_kind = ae.partner_kind
                 and sr.partner_id = ae.partner_id
                 and sr.ledger_scope = ae.ledger_scope
                 and sr.project_id is not distinct from ae.project_id
                 and sr.accountant_ref is not distinct from ae.accountant_ref
                 and sr.contract_type = ae.contract_type
               where ae.balance_delta_minor > 0
            ),
            sub_due as (
              select f.partner_kind, f.partner_id, f.ledger_scope, f.project_id, f.accountant_ref, f.contract_type,
                     coalesce(pg_catalog.sum(f.rem_payable) filter (where f.rem_payable > 0 and f.due_date is not null and f.due_date < v_auth_date), 0::numeric)::bigint as overdue_minor,
                     pg_catalog.count(*) filter (where f.rem_payable > 0 and f.due_date is not null and f.due_date < v_auth_date)::integer as overdue_cnt,
                     coalesce(pg_catalog.sum(f.rem_payable) filter (where f.rem_payable > 0 and f.due_date = v_auth_date), 0::numeric)::bigint as due_today_minor,
                     pg_catalog.count(*) filter (where f.rem_payable > 0 and f.due_date = v_auth_date)::integer as due_today_cnt
                from fifo f
               group by f.partner_kind, f.partner_id, f.ledger_scope, f.project_id, f.accountant_ref, f.contract_type
            ),
            sub_latest as (
              select distinct on (ae.partner_kind, ae.partner_id, ae.ledger_scope, ae.project_id, ae.accountant_ref, ae.contract_type)
                ae.partner_kind, ae.partner_id, ae.ledger_scope, ae.project_id, ae.accountant_ref, ae.contract_type,
                (
                  select e2.balance_after_minor
                    from public.vendor_finance_entries e2
                   where e2.partner_kind = ae.partner_kind
                     and coalesce(e2.vendor_id, e2.collaborator_id) = ae.partner_id
                     and e2.ledger_scope = ae.ledger_scope
                     and e2.project_id is not distinct from ae.project_id
                     and e2.responsible_accountant_user_id is not distinct from ae.accountant_ref
                     and e2.contract_type = ae.contract_type
                   order by e2.vendor_sequence desc
                   limit 1
                ) as current_balance_minor
              from active_entries ae
            )
            select
              coalesce(pg_catalog.sum(sd.overdue_minor), 0)::bigint,
              coalesce(pg_catalog.sum(sd.overdue_cnt), 0)::integer,
              pg_catalog.count(distinct (sd.partner_kind || ':' || sd.partner_id)) filter (where sd.overdue_minor > 0)::integer,
              coalesce(pg_catalog.sum(sd.due_today_minor), 0)::bigint,
              coalesce(pg_catalog.sum(sd.due_today_cnt), 0)::integer,
              coalesce((
                select pg_catalog.jsonb_agg(sub.item order by sub.ord_over desc, sub.ord_due desc, sub.ord_bal desc)
                  from (
                    select
                      coalesce(sd2.overdue_minor, 0) as ord_over,
                      coalesce(sd2.due_today_minor, 0) as ord_due,
                      sl.current_balance_minor as ord_bal,
                      pg_catalog.jsonb_build_object(
                        'partner_kind', sl.partner_kind,
                        'partner_id', sl.partner_id,
                        'partner_display_name', pc.display_name,
                        'project_id', sl.project_id,
                        'project_display_name', prj.display_name,
                        'contract_type', sl.contract_type,
                        'current_balance_minor', sl.current_balance_minor,
                        'overdue_payable_minor', coalesce(sd2.overdue_minor, 0),
                        'due_today_payable_minor', coalesce(sd2.due_today_minor, 0),
                        'due_status', case
                          when coalesce(sd2.overdue_minor, 0) > 0 then 'OVERDUE'
                          when coalesce(sd2.due_today_minor, 0) > 0 then 'DUE_TODAY'
                          else 'PAYABLE'
                        end
                      ) as item
                    from sub_latest sl
                    join partner_cat pc on pc.partner_kind = sl.partner_kind and pc.partner_id = sl.partner_id
                    left join public.direct_entry_projects prj on prj.project_id = sl.project_id
                    left join sub_due sd2
                      on sd2.partner_kind = sl.partner_kind
                     and sd2.partner_id = sl.partner_id
                     and sd2.ledger_scope = sl.ledger_scope
                     and sd2.project_id is not distinct from sl.project_id
                     and sd2.accountant_ref is not distinct from sl.accountant_ref
                     and sd2.contract_type = sl.contract_type
                    where sl.current_balance_minor > 0 or coalesce(sd2.overdue_minor, 0) > 0 or coalesce(sd2.due_today_minor, 0) > 0
                    order by coalesce(sd2.overdue_minor, 0) desc, coalesce(sd2.due_today_minor, 0) desc, sl.current_balance_minor desc
                    limit 4
                  ) sub
              ), '[]'::jsonb)
              into v_vf_overdue_minor, v_vf_overdue_cnt, v_vf_partners_overdue, v_vf_due_today_minor, v_vf_due_today_cnt, v_vf_hot
              from sub_due sd;

            if v_can_view_shared_advance then
              select coalesce(pg_catalog.sum(lat.balance_after_minor), 0)::bigint
                into v_vf_shared_adv
                from (
                  select distinct on (m.partner_kind, coalesce(m.vendor_id, m.collaborator_id))
                    m.balance_after_minor
                    from public.vendor_finance_shared_advance_movements m
                   order by m.partner_kind, coalesce(m.vendor_id, m.collaborator_id), m.vendor_advance_sequence desc
                ) lat;
            end if;

            select pg_catalog.count(*)::integer
              into v_vf_uninit
              from (
                select 'VENDOR'::text as partner_kind, v.vendor_id as partner_id from public.vendors v where v.vendor_id <> '__system_vendor__' and v.active = true
                union all
                select 'COLLABORATOR'::text as partner_kind, c.collaborator_id as partner_id from public.collaborators c where c.collaborator_id <> '__system_vendor__' and c.active = true
              ) p
             where not exists (
               select 1
                 from public.vendor_finance_entries e
                where e.partner_kind = p.partner_kind
                  and coalesce(e.vendor_id, e.collaborator_id) = p.partner_id
                  and (v_vfin_vis_scope = 'ALL' or (e.ledger_scope = 'PROJECT_ACCOUNTANT' and e.responsible_accountant_user_id = p_app_user_id))
             );

            v_vf_payload := pg_catalog.jsonb_build_object(
              'overdue_payable_minor', coalesce(v_vf_overdue_minor, 0),
              'overdue_entry_count', coalesce(v_vf_overdue_cnt, 0),
              'partners_with_overdue_count', coalesce(v_vf_partners_overdue, 0),
              'due_today_payable_minor', coalesce(v_vf_due_today_minor, 0),
              'due_today_entry_count', coalesce(v_vf_due_today_cnt, 0),
              'shared_advance_balance_minor', coalesce(v_vf_shared_adv, 0),
              'uninitialized_vendor_count', coalesce(v_vf_uninit, 0),
              'hot_subledgers', coalesce(v_vf_hot, '[]'::jsonb)
            );
          end;
        end if;

        if v_is_project_accountant then
          declare
            v_acct_open_cnt integer := 0;
            v_acct_open_amt bigint := 0;
            v_acct_pend_rev integer := 0;
            v_acct_wait_pm integer := 0;
            v_acct_items jsonb := '[]'::jsonb;
          begin
            select
              pg_catalog.count(*) filter (where r.request_state = 'OPEN')::integer,
              coalesce(pg_catalog.sum(r.requested_amount_vnd) filter (where r.request_state = 'OPEN'), 0)::bigint,
              pg_catalog.count(*) filter (where r.request_state = 'APPROVED' and r.evidence_review_state = 'PENDING_REVIEW')::integer,
              pg_catalog.count(*) filter (where r.request_state = 'NEEDS_INFO' or (r.request_state = 'APPROVED' and r.evidence_review_state = 'RETAKE_REQUIRED'))::integer
              into v_acct_open_cnt, v_acct_open_amt, v_acct_pend_rev, v_acct_wait_pm
              from public.salary_advance_requests r
             where r.project_id = any(v_accountant_project_ids);

            select coalesce(
              pg_catalog.jsonb_agg(sub.item order by sub.prio asc, sub.last_activity_at desc),
              '[]'::jsonb
            )
              into v_acct_items
              from (
                select
                  case when r.request_state = 'OPEN' then 0 else 1 end as prio,
                  r.last_activity_at,
                  pg_catalog.jsonb_build_object(
                    'request_id', r.request_id,
                    'project_id', r.project_id,
                    'project_name', prj.display_name,
                    'worker_name', public.salary_advance__internal_worker_display_name(e.worker_details),
                    'pm_display_name', public.salary_advance__internal_actor_display_name(r.created_by_user_id),
                    'requested_amount_vnd', r.requested_amount_vnd,
                    'request_state', r.request_state,
                    'evidence_review_state', r.evidence_review_state,
                    'payment_method', coalesce(r.payment_method, 'CASH'),
                    'has_validated_portrait', (public.salary_advance__internal_resolve_worker_portrait(e.candidate_id) is not null),
                    'can_decide', (r.created_by_user_id <> p_app_user_id),
                    'version', r.version
                  ) as item
                from public.salary_advance_requests r
                join public.direct_entries e on e.entry_id = r.worker_entry_id
                left join public.direct_entry_projects prj on prj.project_id = r.project_id
               where r.project_id = any(v_accountant_project_ids)
                 and (
                   r.request_state = 'OPEN'
                   or (r.request_state = 'APPROVED' and r.evidence_review_state = 'PENDING_REVIEW')
                 )
               order by 1 asc, r.last_activity_at desc, r.request_id desc
               limit 4
              ) sub;

            v_sa_acct_payload := pg_catalog.jsonb_build_object(
              'open_count', coalesce(v_acct_open_cnt, 0),
              'open_amount_vnd', coalesce(v_acct_open_amt, 0),
              'pending_review_count', coalesce(v_acct_pend_rev, 0),
              'waiting_pm_count', coalesce(v_acct_wait_pm, 0),
              'items', coalesce(v_acct_items, '[]'::jsonb)
            );
          end;
        end if;

        v_card_partner_finance := pg_catalog.jsonb_build_object(
          'can_view_vendor_finance', v_can_view_vfin,
          'can_record_vendor_finance', v_can_record_vfin,
          'can_reconcile_vendor_finance', v_can_reconcile_vfin,
          'can_view_shared_advance', v_can_view_shared_advance,
          'visibility_scope', v_vfin_vis_scope,
          'vendor_finance', v_vf_payload,
          'salary_advance_accountant', v_sa_acct_payload
        );
        v_status_partner_finance := 'ok';
      end;
    exception when others then
      v_status_partner_finance := 'degraded';
      v_card_partner_finance := null;
    end;
  end if;

  -- ---------------------------------------------------------------------------
  -- 10. Card 7: card_admin (Full Admin only)
  -- ---------------------------------------------------------------------------
  if v_can_view_admin then
    begin
      declare
        v_bi_enabled boolean := false;
        v_bi_message text := '';
        v_portal_enabled boolean := false;
        v_portal_message text := '';
        v_maint_version integer := 1;
        v_holds_open integer := 0;
        v_cccd_all integer := 0;
        v_users_total integer := 0;
        v_users_active integer := 0;
        v_users_disabled integer := 0;
        v_persons_active integer := 0;
        v_unlinked_active integer := 0;
      begin
        select m.bi_enabled, m.bi_message, m.portal_enabled, m.portal_message, m.version
          into v_bi_enabled, v_bi_message, v_portal_enabled, v_portal_message, v_maint_version
          from public.org_maintenance_settings m
         where m.id = 1;

        select pg_catalog.count(*)::integer
          into v_holds_open
          from public.worker_identity_review_holds h
         where h.hold_status = 'OPEN';

        select pg_catalog.count(*)::integer
          into v_cccd_all
          from public.direct_entry_cccd_reconciliations r
          join public.direct_entries e on e.entry_id = r.entry_id
         where e.deleted_at is null
           and e.voided_at is null
           and r.status in ('MISMATCH', 'QR_UNREADABLE', 'PENDING');

        select
          pg_catalog.count(*)::integer,
          pg_catalog.count(*) filter (where u.enabled)::integer,
          pg_catalog.count(*) filter (where not u.enabled)::integer,
          pg_catalog.count(*) filter (
            where u.enabled
              and not exists (
                select 1
                  from public.organization_account_person_links l
                 where l.app_user_id = u.app_user_id
                   and l.ended_at is null
              )
          )::integer
          into v_users_total, v_users_active, v_users_disabled, v_unlinked_active
          from public.direct_entry_app_users u
         where not exists (select 1 from public.partner_accounts pa where pa.app_user_id = u.app_user_id)
           and not exists (select 1 from public.worker_accounts wa where wa.app_user_id = u.app_user_id);

        select pg_catalog.count(*)::integer
          into v_persons_active
          from public.organization_persons p
         where p.status = 'ACTIVE';

        v_card_admin := pg_catalog.jsonb_build_object(
          'maintenance', pg_catalog.jsonb_build_object(
            'bi_enabled', coalesce(v_bi_enabled, false),
            'bi_message', coalesce(v_bi_message, ''),
            'portal_enabled', coalesce(v_portal_enabled, false),
            'portal_message', coalesce(v_portal_message, ''),
            'version', coalesce(v_maint_version, 1)
          ),
          'open_review_holds_count', coalesce(v_holds_open, 0),
          'cccd_needs_review_count', coalesce(v_cccd_all, 0),
          'total_users_count', coalesce(v_users_total, 0),
          'active_users_count', coalesce(v_users_active, 0),
          'disabled_users_count', coalesce(v_users_disabled, 0),
          'active_persons_count', coalesce(v_persons_active, 0),
          'unlinked_active_users_count', coalesce(v_unlinked_active, 0)
        );
        v_status_admin := 'ok';
      end;
    exception when others then
      v_status_admin := 'degraded';
      v_card_admin := null;
    end;
  end if;

  -- ---------------------------------------------------------------------------
  -- 11. Card 8: card_bod_0pii (STRICT 0-PII: zero names, phones, CCCD, emails, bank)
  -- ---------------------------------------------------------------------------
  if v_can_view_bod_0pii then
    begin
      declare
        v_wf_payload jsonb := null;
        v_crm_bod_payload jsonb := null;
        v_sa_sup_payload jsonb := null;
        v_vf_bod_payload jsonb := null;
      begin
        if v_has_all_reporting or v_is_bod or v_is_full_admin then
          declare
            v_wf_from date := v_today_vn - 29;
            v_hired_30d integer := 0;
            v_working_on integer := 0;
            v_waiting_pending integer := 0;
            v_off_total integer := 0;
            v_d7_matured integer := 0;
            v_d7_retained integer := 0;
            v_channels jsonb := '[]'::jsonb;
          begin
            with active_ev as materialized (
              select distinct on (ev.entry_id)
                ev.entry_id,
                ev.status
              from public.direct_entry_employment_status_events ev
              where ev.effective_date <= v_today_vn
                and not exists (
                  select 1
                    from public.direct_entry_employment_status_events r
                   where r.supersedes_event_id = ev.event_id
                )
              order by ev.entry_id, ev.effective_date desc, ev.version desc
            ),
            base_entries as materialized (
              select
                e.entry_id,
                e.first_work_date,
                e.intake_confirmation_status,
                coalesce((e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, e.first_work_date) as eff_date,
                case
                  when e.provider_type = 'vendor' then 'vendor'
                  when e.provider_type = 'hrp' and e.collaborator_id is not null then 'hrp_ctv'
                  else 'hrp_direct'
                end as channel_key,
                case
                  when e.first_work_date > v_today_vn then 'FUTURE'
                  when ae.status in ('ON', 'UNCONFIRMED', 'OFF') then ae.status
                  else 'UNKNOWN'
                end as cur_status
              from public.direct_entries e
              join public.direct_entry_submissions s on s.submission_id = e.submission_id
              left join active_ev ae on ae.entry_id = e.entry_id
             where s.state = 'SUBMITTED'
               and e.deleted_at is null
               and e.voided_at is null
            )
            select
              pg_catalog.count(*) filter (
                where be.intake_confirmation_status = 'CONFIRMED'
                  and be.eff_date between v_wf_from and v_today_vn
              )::integer,
              pg_catalog.count(*) filter (where be.cur_status = 'ON')::integer,
              pg_catalog.count(*) filter (where be.cur_status = 'UNCONFIRMED')::integer,
              pg_catalog.count(*) filter (where be.cur_status = 'OFF')::integer,
              pg_catalog.count(*) filter (
                where be.cur_status in ('ON', 'OFF')
                  and be.first_work_date <= v_today_vn - 7
              )::integer,
              pg_catalog.count(*) filter (
                where be.cur_status = 'ON'
                  and be.first_work_date <= v_today_vn - 7
              )::integer,
              coalesce((
                select pg_catalog.jsonb_agg(
                  pg_catalog.jsonb_build_object(
                    'channel_key', ch.k,
                    'hired_30d', coalesce((
                      select pg_catalog.count(*)::integer
                        from base_entries b2
                       where b2.channel_key = ch.k
                         and b2.intake_confirmation_status = 'CONFIRMED'
                         and b2.eff_date between v_wf_from and v_today_vn
                    ), 0),
                    'working_on', coalesce((
                      select pg_catalog.count(*)::integer
                        from base_entries b2
                       where b2.channel_key = ch.k
                         and b2.cur_status = 'ON'
                    ), 0)
                  )
                  order by ch.ord asc
                )
                  from (values ('hrp_direct', 1), ('hrp_ctv', 2), ('vendor', 3)) as ch(k, ord)
              ), '[]'::jsonb)
              into v_hired_30d, v_working_on, v_waiting_pending, v_off_total, v_d7_matured, v_d7_retained, v_channels
              from base_entries be;

            v_wf_payload := pg_catalog.jsonb_build_object(
              'hired_30d_total', coalesce(v_hired_30d, 0),
              'working_on_count', coalesce(v_working_on, 0),
              'waiting_pending_count', coalesce(v_waiting_pending, 0),
              'off_total_count', coalesce(v_off_total, 0),
              'd7_retention_pct', case
                when v_d7_matured > 0 then pg_catalog.round((v_d7_retained::numeric * 100.0 / v_d7_matured::numeric), 2)
                else null
              end,
              'channels', coalesce(v_channels, '[]'::jsonb)
            );
          end;
        end if;

        if v_can_view_crm_bod then
          declare
            v_crm_from date := v_today_vn - 29;
            v_cyc_total integer := 0;
            v_cyc_contacted integer := 0;
            v_cyc_interview integer := 0;
            v_cyc_converted integer := 0;
            v_cyc_pending_rec integer := 0;
            v_conv_total integer := 0;
            v_conv_zalo integer := 0;
            v_conv_fb integer := 0;
            v_conv_phone integer := 0;
            v_conv_sla integer := 0;
            v_conv_avg_resp integer := null;
          begin
            with scoped_c as materialized (
              select c.care_cycle_id, c.stage, c.first_attempt_at
                from public.crm_care_cycles c
               where (c.created_at at time zone 'Asia/Ho_Chi_Minh')::date between v_crm_from and v_today_vn
            )
            select
              pg_catalog.count(*)::integer,
              pg_catalog.count(*) filter (where sc.first_attempt_at is not null)::integer,
              pg_catalog.count(*) filter (where sc.stage = 'INTERVIEW_SCHEDULED')::integer,
              pg_catalog.count(*) filter (
                where sc.stage = 'CONVERTED'
                   or exists (
                     select 1 from public.crm_conversions cv
                      where cv.care_cycle_id = sc.care_cycle_id and cv.status = 'CONFIRMED'
                   )
              )::integer,
              (select pg_catalog.count(*)::integer from public.crm_conversions cv where cv.status = 'PENDING_RECONCILE')
              into v_cyc_total, v_cyc_contacted, v_cyc_interview, v_cyc_converted, v_cyc_pending_rec
              from scoped_c sc;

            select
              pg_catalog.count(*)::integer,
              pg_catalog.count(*) filter (where ca.channel_kind = 'ZALO_OA')::integer,
              pg_catalog.count(*) filter (where ca.channel_kind = 'FACEBOOK_PAGE')::integer,
              pg_catalog.count(*) filter (where cv.has_phone = true)::integer,
              pg_catalog.count(*) filter (
                where cv.waiting_agent_reply_since is not null
                  and cv.waiting_agent_reply_since <= v_sla_cutoff
                  and coalesce(c.queue_state, 'OPEN') <> 'CLOSED'
              )::integer,
              pg_catalog.round(
                pg_catalog.avg(
                  greatest(0, extract(epoch from (cv.first_agent_reply_at - cv.created_at)))
                ) filter (where cv.first_agent_reply_at is not null)
              )::integer
              into v_conv_total, v_conv_zalo, v_conv_fb, v_conv_phone, v_conv_sla, v_conv_avg_resp
              from public.crm_conversations cv
              join public.crm_channel_accounts ca on ca.channel_account_id = cv.channel_account_id
              left join public.crm_care_cycles c on c.care_cycle_id = cv.care_cycle_id
             where (cv.created_at at time zone 'Asia/Ho_Chi_Minh')::date between v_crm_from and v_today_vn;

            v_crm_bod_payload := pg_catalog.jsonb_build_object(
              'total_cycles_30d', coalesce(v_cyc_total, 0),
              'contacted_30d', coalesce(v_cyc_contacted, 0),
              'interview_scheduled_30d', coalesce(v_cyc_interview, 0),
              'converted_30d', coalesce(v_cyc_converted, 0),
              'conversion_rate_pct', case
                when coalesce(v_cyc_total, 0) = 0 then 0
                else pg_catalog.round((v_cyc_converted::numeric * 100.0 / v_cyc_total::numeric), 2)
              end,
              'pending_reconcile_count', coalesce(v_cyc_pending_rec, 0),
              'can_edit_dispatch_weights', (
                v_is_full_admin
                or v_is_bod
                or v_can_admin_crm
              ),
              'omnichannel', pg_catalog.jsonb_build_object(
                'total_conversations_30d', coalesce(v_conv_total, 0),
                'zalo_conversations_30d', coalesce(v_conv_zalo, 0),
                'facebook_conversations_30d', coalesce(v_conv_fb, 0),
                'phone_captured_30d', coalesce(v_conv_phone, 0),
                'sla_breached_open_count', coalesce(v_conv_sla, 0),
                'avg_first_response_seconds', v_conv_avg_resp
              )
            );
          end;
        end if;

        if v_is_sa_supervisory then
          select pg_catalog.jsonb_build_object(
            'read_only', true,
            'open_count', pg_catalog.count(*) filter (where r.request_state = 'OPEN')::integer,
            'needs_info_count', pg_catalog.count(*) filter (where r.request_state = 'NEEDS_INFO')::integer,
            'pending_review_count', pg_catalog.count(*) filter (
              where r.request_state = 'APPROVED' and r.evidence_review_state = 'PENDING_REVIEW'
            )::integer,
            'approved_month_amount_vnd', coalesce(
              pg_catalog.sum(r.requested_amount_vnd) filter (
                where r.request_state in ('APPROVED', 'HANDLED_EXTERNALLY')
                  and r.decided_at is not null
                  and (r.decided_at at time zone 'Asia/Ho_Chi_Minh')::date between v_month_start and v_today_vn
              ),
              0
            )::bigint,
            'reviewed_month_amount_vnd', coalesce(
              pg_catalog.sum(r.requested_amount_vnd) filter (
                where r.evidence_review_state = 'REVIEWED'
                  and r.evidence_reviewed_at is not null
                  and (r.evidence_reviewed_at at time zone 'Asia/Ho_Chi_Minh')::date between v_month_start and v_today_vn
              ),
              0
            )::bigint
          )
            into v_sa_sup_payload
            from public.salary_advance_requests r;
        end if;

        if v_can_view_vfin and v_vfin_vis_scope = 'ALL' then
          with active_entries as (
            select e.entry_id,
                   e.partner_kind,
                   coalesce(e.vendor_id, e.collaborator_id) as partner_id,
                   e.ledger_scope,
                   e.project_id,
                   e.responsible_accountant_user_id as accountant_ref,
                   e.contract_type,
                   e.vendor_sequence,
                   e.balance_delta_minor,
                   e.amount_minor,
                   e.effective_date,
                   e.due_date
              from public.vendor_finance_entries e
             where e.effective_date <= v_auth_date
               and e.entry_type <> 'REVERSAL'
               and not exists (
                 select 1
                   from public.vendor_finance_entries rev
                  where rev.reverses_entry_id = e.entry_id
                    and rev.effective_date <= v_auth_date
               )
          ),
          sub_red as (
            select ae.partner_kind, ae.partner_id, ae.ledger_scope, ae.project_id, ae.accountant_ref, ae.contract_type,
                   coalesce(pg_catalog.sum(ae.amount_minor::numeric) filter (where ae.balance_delta_minor < 0), 0::numeric) as total_red
              from active_entries ae
             group by ae.partner_kind, ae.partner_id, ae.ledger_scope, ae.project_id, ae.accountant_ref, ae.contract_type
          ),
          fifo as (
            select ae.partner_kind, ae.partner_id, ae.due_date,
                   (
                     ae.amount_minor::numeric - greatest(
                       0::numeric,
                       least(
                         ae.amount_minor::numeric,
                         coalesce(sr.total_red, 0::numeric) - (
                           pg_catalog.sum(ae.amount_minor::numeric) over (
                             partition by ae.partner_kind, ae.partner_id, ae.ledger_scope, ae.project_id, ae.accountant_ref, ae.contract_type
                             order by ae.effective_date asc, ae.vendor_sequence asc
                             rows between unbounded preceding and current row
                           ) - ae.amount_minor::numeric
                         )
                       )
                     )
                   ) as rem_payable
              from active_entries ae
              left join sub_red sr
                on sr.partner_kind = ae.partner_kind
               and sr.partner_id = ae.partner_id
               and sr.ledger_scope = ae.ledger_scope
               and sr.project_id is not distinct from ae.project_id
               and sr.accountant_ref is not distinct from ae.accountant_ref
               and sr.contract_type = ae.contract_type
             where ae.balance_delta_minor > 0
          )
          select pg_catalog.jsonb_build_object(
            'total_overdue_payable_minor', coalesce(pg_catalog.sum(f.rem_payable) filter (where f.rem_payable > 0 and f.due_date is not null and f.due_date < v_auth_date), 0::numeric)::bigint,
            'overdue_entry_count', pg_catalog.count(*) filter (where f.rem_payable > 0 and f.due_date is not null and f.due_date < v_auth_date)::integer,
            'partners_with_overdue_count', pg_catalog.count(distinct (f.partner_kind || ':' || f.partner_id)) filter (where f.rem_payable > 0 and f.due_date is not null and f.due_date < v_auth_date)::integer
          )
            into v_vf_bod_payload
            from fifo f;
        end if;

        v_card_bod_0pii := pg_catalog.jsonb_build_object(
          'strict_zero_pii', true,
          'workforce_3_channels', v_wf_payload,
          'crm_30d_and_omnichannel', v_crm_bod_payload,
          'salary_advance_supervisory', v_sa_sup_payload,
          'vendor_finance_overdue', v_vf_bod_payload
        );
        v_status_bod_0pii := 'ok';
      end;
    exception when others then
      v_status_bod_0pii := 'degraded';
      v_card_bod_0pii := null;
    end;
  end if;

  -- ---------------------------------------------------------------------------
  -- 12. Return Unified Home Summary JSONB
  -- ---------------------------------------------------------------------------
  return pg_catalog.jsonb_build_object(
    'generated_at', public.crm__internal_iso_utc(v_now),
    'today_vn', v_today_vn::text,
    'actor', pg_catalog.jsonb_build_object(
      'app_user_id', v_user.app_user_id,
      'display_name', v_actor_display_name,
      'person_id', case when v_has_person then v_person.person_id else null end,
      'recruiter_id', v_recruiter_id,
      'employee_code', v_employee_code
    ),
    'capabilities', pg_catalog.jsonb_build_object(
      'has_recruitment_reporting_scope', v_has_recruitment_reporting_scope,
      'recruitment_reporting_audience', v_reporting_audience,
      'is_full_admin', v_is_full_admin,
      'is_bod', v_is_bod,
      'can_operate_crm', v_can_operate_crm,
      'can_manage_crm', v_can_manage_crm,
      'can_resolve_crm_disputes', v_can_resolve_crm_disputes,
      'can_admin_crm', v_can_admin_crm,
      'can_view_crm_bod_analytics', v_can_view_crm_bod,
      'can_direct_entry', v_can_direct_entry,
      'is_project_manager', v_is_project_manager,
      'is_project_accountant', v_is_project_accountant,
      'can_approve_leave_and_explanations', v_can_approve_leave,
      'can_review_work_reports', v_can_review_work_reports,
      'can_view_attendance_report', v_can_view_attendance_report,
      'can_view_leave_admin', v_can_view_leave_admin,
      'can_view_vendor_finance', v_can_view_vfin,
      'can_view_vendor_finance_all', (v_can_view_vfin and v_vfin_vis_scope = 'ALL'),
      'can_record_vendor_finance', v_can_record_vfin,
      'can_reconcile_vendor_finance', v_can_reconcile_vfin,
      'can_view_bod_0pii', v_can_view_bod_0pii,
      'can_view_admin', v_can_view_admin,
      'has_work_report_obligations', v_has_work_report_obligations,
      'can_access_leave', v_can_access_leave,
      'allowed_worker_tabs', v_allowed_worker_tabs
    ),
    'cards_status', pg_catalog.jsonb_build_object(
      'profile_banner', v_status_profile,
      'card_crm_operate', v_status_crm_operate,
      'card_crm_manage', v_status_crm_manage,
      'card_recruit_ops', v_status_recruit_ops,
      'card_manager_people', v_status_manager_people,
      'card_attendance_self', v_status_attendance_self,
      'card_partner_finance', v_status_partner_finance,
      'card_admin', v_status_admin,
      'card_bod_0pii', v_status_bod_0pii
    ),
    'profile_banner', v_profile_banner,
    'card_crm_operate', v_card_crm_operate,
    'card_crm_manage', v_card_crm_manage,
    'card_recruit_ops', v_card_recruit_ops,
    'card_manager_people', v_card_manager_people,
    'card_attendance_self', v_card_attendance_self,
    'card_partner_finance', v_card_partner_finance,
    'card_admin', v_card_admin,
    'card_bod_0pii', v_card_bod_0pii
  );
end;
$function$;

revoke all on function public.bi_home_get_summary_v1(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.bi_home_get_summary_v1(uuid, uuid)
  to service_role;

-- =============================================================================
-- 5. public.crm__internal_sync_entry_recruiter_on_approval (5 args, 0 grants)
--    Auto-syncs BOTH project_id AND/OR recruiter_id on public.direct_entries when
--    QLDA clicks "Đồng ý" or Resolver approves a dispute / reconciliation.
-- =============================================================================

create or replace function public.crm__internal_sync_entry_recruiter_on_approval(
  p_entry_id uuid,
  p_winner_app_user_id uuid,
  p_actor_auth_subject uuid,
  p_actor_app_user_id uuid,
  p_reason text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth_date date := public.direct_entry_authorization_date();
  v_target_recruiter_id uuid := null;
  v_provider_count integer := 0;
  v_provider_type text := null;
  v_vendor_id text := null;
  v_team_count integer := 0;
  v_target_team_id uuid := null;
  v_recruiter_eligible boolean := false;
  v_recruiter_skip_reason text := 'NO_LINKED_HRP_RECRUITER';
  v_recruiter_needs_change boolean := false;
  v_claimed_project_id text := null;
  v_project_needs_change boolean := false;
  v_project_skip_reason text := null;
  v_submission_id uuid := null;
  v_submission_state text := null;
  v_entry public.direct_entries%rowtype;
  v_root_worker_id uuid := null;
  v_canon_nid text := null;
  v_eff_actor_app_user_id uuid;
  v_eff_auth_subject uuid;
  v_reason_text text;
  v_reason_id uuid;
  v_before jsonb;
  v_after jsonb;
  v_revision_id uuid;
  v_changed_fields text[];
begin
  if p_entry_id is null or p_winner_app_user_id is null then
    return pg_catalog.jsonb_build_object(
      'updated', false,
      'recruiter_updated', false,
      'project_updated', false,
      'reason', 'MISSING_INPUT'
    );
  end if;

  v_target_recruiter_id := public.crm__internal_resolve_advisor_hrp_recruiter_id(p_winner_app_user_id);
  if v_target_recruiter_id is not null then
    if not exists (
      select 1
        from public.recruiters r
       where r.recruiter_id = v_target_recruiter_id
         and r.active = true
    ) then
      v_recruiter_skip_reason := 'RECRUITER_INACTIVE';
    else
      select pg_catalog.count(*)::integer,
             pg_catalog.min(m.provider_type),
             pg_catalog.min(m.vendor_id)
        into v_provider_count, v_provider_type, v_vendor_id
        from public.recruiter_provider_memberships m
       where m.recruiter_id = v_target_recruiter_id
         and m.valid_from <= v_auth_date
         and (m.valid_to is null or v_auth_date < m.valid_to)
         and (m.valid_to is null or m.valid_to > m.valid_from);

      if v_provider_count <> 1 or v_provider_type is distinct from 'hrp' or v_vendor_id is not null then
        v_recruiter_skip_reason := 'PROVIDER_MEMBERSHIP_NOT_ELIGIBLE';
      else
        select pg_catalog.count(*)::integer,
               (pg_catalog.array_agg(m.team_id order by m.team_id))[1]
          into v_team_count, v_target_team_id
          from public.recruiter_team_memberships m
          join public.teams t
            on t.team_id = m.team_id
           and t.active = true
         where m.recruiter_id = v_target_recruiter_id
           and m.valid_from <= v_auth_date
           and (m.valid_to is null or v_auth_date < m.valid_to)
           and (m.valid_to is null or m.valid_to > m.valid_from);

        if v_team_count <> 1 or v_target_team_id is null then
          v_recruiter_skip_reason := 'TEAM_MEMBERSHIP_NOT_ELIGIBLE';
        else
          v_recruiter_eligible := true;
        end if;
      end if;
    end if;
  end if;

  -- Resolve CRM claimed target project (from matched conversion first, else dispute cycle)
  select coalesce(cv.target_project_id, c.target_project_id)
    into v_claimed_project_id
    from public.crm_conversions cv
    left join public.crm_care_cycles c on c.care_cycle_id = cv.care_cycle_id
   where cv.marketing_owner_app_user_id = p_winner_app_user_id
     and (cv.entry_id = p_entry_id or cv.candidate_entry_id = p_entry_id)
     and coalesce(cv.target_project_id, c.target_project_id) is not null
   order by (cv.status = 'CONFIRMED') desc, cv.updated_at desc, cv.conversion_id desc
   limit 1;

  if v_claimed_project_id is null then
    select c.target_project_id
      into v_claimed_project_id
      from public.crm_attribution_disputes d
      join public.crm_care_cycles c on c.care_cycle_id = d.care_cycle_id
     where d.entry_id = p_entry_id
       and d.claimant_app_user_id = p_winner_app_user_id
       and c.target_project_id is not null
     order by d.updated_at desc, d.dispute_id desc
     limit 1;
  end if;

  select e.submission_id
    into v_submission_id
    from public.direct_entries e
   where e.entry_id = p_entry_id;

  if v_submission_id is null then
    return pg_catalog.jsonb_build_object(
      'updated', false,
      'recruiter_updated', false,
      'project_updated', false,
      'reason', 'ENTRY_NOT_FOUND'
    );
  end if;

  select s.state
    into v_submission_state
    from public.direct_entry_submissions s
   where s.submission_id = v_submission_id
   for update;

  select e.*
    into v_entry
    from public.direct_entries e
   where e.entry_id = p_entry_id
   for update;

  if not found
     or v_submission_state is distinct from 'SUBMITTED'
     or v_entry.voided_at is not null
     or v_entry.deleted_at is not null
     or not exists (
       select 1
         from public.direct_entry_projects p
        where p.project_id = v_entry.project_id
          and p.active = true
     ) then
    return pg_catalog.jsonb_build_object(
      'updated', false,
      'recruiter_updated', false,
      'project_updated', false,
      'reason', 'ENTRY_NOT_ELIGIBLE'
    );
  end if;

  if v_recruiter_eligible then
    v_recruiter_needs_change := (
      v_entry.recruiter_id is distinct from v_target_recruiter_id
      or v_entry.provider_type is distinct from 'hrp'
      or v_entry.team_id is distinct from v_target_team_id
      or v_entry.vendor_id is not null
    );
  end if;

  if v_claimed_project_id is not null and v_claimed_project_id is distinct from v_entry.project_id then
    if not exists (
      select 1
        from public.direct_entry_projects p
       where p.project_id = v_claimed_project_id
         and p.active = true
    ) then
      v_project_skip_reason := 'CLAIMED_PROJECT_INACTIVE';
    else
      v_root_worker_id := coalesce(
        public.crm__internal_resolve_root_worker_id(v_entry.worker_id),
        v_entry.worker_id
      );
      v_canon_nid := case
        when v_entry.worker_details->'national_id'->>'state' = 'provided'
          then public.direct_entry_canonical_national_id(v_entry.worker_details->'national_id'->>'value')
        else null
      end;

      if exists (
        select 1
          from public.direct_entries e2
          join public.direct_entry_submissions s2 on s2.submission_id = e2.submission_id
         where e2.entry_id <> v_entry.entry_id
           and s2.state = 'SUBMITTED'
           and e2.deleted_at is null
           and e2.voided_at is null
           and e2.project_id = v_claimed_project_id
           and e2.first_work_date = v_entry.first_work_date
           and (
             (
               v_root_worker_id is not null
               and coalesce(public.crm__internal_resolve_root_worker_id(e2.worker_id), e2.worker_id) = v_root_worker_id
             )
             or (
               v_canon_nid is not null
               and e2.worker_details->'national_id'->>'state' = 'provided'
               and public.direct_entry_canonical_national_id(e2.worker_details->'national_id'->>'value') = v_canon_nid
             )
           )
      ) then
        v_project_skip_reason := 'TARGET_PROJECT_DUPLICATE_EPISODE';
      else
        v_project_needs_change := true;
      end if;
    end if;
  end if;

  if not v_recruiter_needs_change and not v_project_needs_change then
    return pg_catalog.jsonb_build_object(
      'updated', false,
      'recruiter_updated', false,
      'project_updated', false,
      'reason', case
        when v_project_skip_reason is not null then v_project_skip_reason
        when v_recruiter_eligible then 'ALREADY_MATCHED'
        else v_recruiter_skip_reason
      end,
      'recruiter_id', coalesce(v_target_recruiter_id, v_entry.recruiter_id),
      'project_id', v_entry.project_id
    );
  end if;

  v_eff_actor_app_user_id := coalesce(p_actor_app_user_id, v_entry.created_by_user_id);
  v_eff_auth_subject := coalesce(
    p_actor_auth_subject,
    (
      select u.auth_subject
        from public.direct_entry_app_users u
       where u.app_user_id = v_eff_actor_app_user_id
    )
  );

  v_reason_text := pg_catalog.left(
    'Đồng bộ Dự án / Người tuyển theo phê duyệt đối soát CRM: '
    || coalesce(nullif(pg_catalog.btrim(p_reason), ''), 'Phê duyệt đối soát / khiếu nại ghi công'),
    1000
  );

  select pg_catalog.array_agg(k order by k)
    into v_changed_fields
    from (
      select 'project_id'::text as k
       where v_project_needs_change
      union
      select 'recruiter_id'::text as k
       where v_recruiter_needs_change and v_entry.recruiter_id is distinct from v_target_recruiter_id
      union
      select 'team_id'::text as k
       where v_recruiter_needs_change and v_entry.team_id is distinct from v_target_team_id
      union
      select 'provider_type'::text as k
       where v_recruiter_needs_change and v_entry.provider_type is distinct from 'hrp'
      union
      select 'vendor_id'::text as k
       where v_recruiter_needs_change and v_entry.vendor_id is not null
      union
      select 'collaborator_id'::text as k
       where v_recruiter_needs_change
         and v_entry.collaborator_id is not null
         and (v_entry.recruiter_id is distinct from v_target_recruiter_id or v_entry.provider_type is distinct from 'hrp')
    ) chg;

  v_before := public.direct_entry_entry_snapshot(p_entry_id);
  v_reason_id := public.direct_entry_reason(v_eff_actor_app_user_id, v_reason_text);

  update public.direct_entries
     set project_id = case when v_project_needs_change then v_claimed_project_id else project_id end,
         recruiter_id = case when v_recruiter_needs_change then v_target_recruiter_id else recruiter_id end,
         team_id = case when v_recruiter_needs_change then v_target_team_id else team_id end,
         provider_type = case when v_recruiter_needs_change then 'hrp' else provider_type end,
         vendor_id = case when v_recruiter_needs_change then null else vendor_id end,
         collaborator_id = case
           when not v_recruiter_needs_change then collaborator_id
           when v_entry.provider_type = 'hrp' and v_entry.recruiter_id = v_target_recruiter_id then collaborator_id
           else null
         end,
         version = v_entry.version + 1
   where entry_id = p_entry_id;

  v_after := public.direct_entry_entry_snapshot(p_entry_id);
  v_revision_id := public.direct_entry_write_revision(
    p_entry_id,
    v_eff_actor_app_user_id,
    v_reason_id,
    v_before,
    v_after,
    v_entry.version + 1
  );

  if v_eff_auth_subject is not null and v_eff_actor_app_user_id is not null then
    insert into public.direct_entry_audit_events (
      auth_subject,
      app_user_id,
      action,
      capability,
      resource_ref,
      scope_kind,
      scope_team_id,
      outcome,
      reason_id,
      revision_id,
      changed_fields
    ) values (
      v_eff_auth_subject,
      v_eff_actor_app_user_id,
      'entry_privileged_edit',
      'entry_privileged_edit',
      p_entry_id::text,
      'all',
      null,
      'APPLIED',
      v_reason_id,
      v_revision_id,
      coalesce(v_changed_fields, array['recruiter_id']::text[])
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'updated', true,
    'recruiter_updated', v_recruiter_needs_change,
    'project_updated', v_project_needs_change,
    'recruiter_id', case when v_recruiter_needs_change then v_target_recruiter_id else v_entry.recruiter_id end,
    'previous_recruiter_id', v_entry.recruiter_id,
    'project_id', case when v_project_needs_change then v_claimed_project_id else v_entry.project_id end,
    'previous_project_id', v_entry.project_id,
    'entry_version', v_entry.version + 1
  );
end;
$function$;

revoke all on function public.crm__internal_sync_entry_recruiter_on_approval(
  uuid, uuid, uuid, uuid, text
) from public, anon, authenticated, service_role;

-- =============================================================================
-- 6. QLDA Pending Handoffs & Dispute Read/Respond Updates
-- =============================================================================

-- 6A. public.crm_list_pm_pending_handoffs_v1 (3 args, exact signature):
--     Adds worker_name alias + target_project_id / target_project_name on qlda_disputes
create or replace function public.crm_list_pm_pending_handoffs_v1(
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
  v_user public.direct_entry_app_users%rowtype;
  v_auth_date date := public.direct_entry_authorization_date();
  v_project_id text := nullif(pg_catalog.btrim(p_project_id), '');
  v_is_global_admin boolean := false;
  v_managed_project_ids text[] := array[]::text[];
  v_items jsonb := '[]'::jsonb;
  v_qlda_disputes jsonb := '[]'::jsonb;
begin
  if p_auth_subject is null or p_app_user_id is null then
    perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
  end if;

  select u.*
    into v_user
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id
     and u.auth_subject = p_auth_subject;

  if not found then
    perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
  end if;

  if not v_user.enabled
     or public.direct_entry_authz__internal_is_external_account(p_app_user_id)
     or public.crm__internal_is_bod_viewer_only(p_app_user_id) then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  v_is_global_admin :=
    public.crm__internal_is_full_admin(p_app_user_id)
    or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_admin', 'ALL', null);

  if not v_is_global_admin then
    select coalesce(
      array(
        select distinct a.project_id
          from public.direct_entry_project_manager_assignments a
          join public.direct_entry_app_user_recruiter_links rl
            on rl.recruiter_id = a.manager_recruiter_id
           and rl.app_user_id = p_app_user_id
           and rl.is_current = true
           and rl.verified = true
           and not rl.suspended_by_account_disable
         where a.is_current = true
           and a.revoked_at is null
           and public.salary_advance__internal_is_effective_project_manager(
                 p_app_user_id,
                 a.project_id,
                 v_auth_date
               )
         order by a.project_id asc
      ),
      array[]::text[]
    ) into v_managed_project_ids;
  end if;

  if v_is_global_admin or coalesce(pg_catalog.array_length(v_managed_project_ids, 1), 0) > 0 then
    select coalesce(
      pg_catalog.jsonb_agg(sub.item order by sub.created_at desc, sub.conversion_id desc),
      '[]'::jsonb
    )
      into v_items
      from (
        select
          cv.created_at,
          cv.conversion_id,
          pg_catalog.jsonb_build_object(
            'conversion_id', cv.conversion_id,
            'care_cycle_id', cv.care_cycle_id,
            'worker_id', wp.worker_id,
            'worker_code', wp.worker_code,
            'full_name', coalesce(nullif(pg_catalog.btrim(wp.display_name), ''), ct.full_name),
            'national_id', wp.national_id_normalized,
            'national_id_masked', public.worker_identity__internal_mask_cccd(wp.national_id_normalized),
            'phone', coalesce(
              (
                select cp.phone_normalized
                  from public.crm_contact_phones cp
                 where cp.contact_id = cv.contact_id
                   and cp.active = true
                 order by cp.is_primary desc, cp.created_at asc
                 limit 1
              ),
              public.crm__internal_normalize_phone(wp.phone),
              nullif(pg_catalog.btrim(wp.phone), '')
            ),
            'target_project_id', cv.target_project_id,
            'target_project_name', coalesce(prj.display_name, cv.target_project_id),
            'advisor_app_user_id', cv.marketing_owner_app_user_id,
            'advisor_display_name', public.crm__internal_resolve_user_display_name(cv.marketing_owner_app_user_id),
            'advisor_recruiter_id', public.crm__internal_resolve_advisor_hrp_recruiter_id(cv.marketing_owner_app_user_id),
            'handoff_note', cv.handoff_note,
            'created_at', public.crm__internal_iso_utc(cv.created_at),
            'protection_expires_at', public.crm__internal_iso_utc(cv.protection_expires_at)
          ) as item
        from public.crm_conversions cv
        join public.crm_care_cycles c
          on c.care_cycle_id = cv.care_cycle_id
        join public.crm_contacts ct
          on ct.contact_id = cv.contact_id
        join public.worker_profiles wp
          on wp.worker_id = coalesce(public.crm__internal_resolve_root_worker_id(cv.worker_id), cv.worker_id)
        left join public.direct_entry_projects prj
          on prj.project_id = cv.target_project_id
       where cv.status = 'WAITING_ENTRY'
         and cv.match_tier = 'TIER1_WORKER_ID'
         and cv.candidate_entry_id is null
         and cv.worker_id is not null
         and cv.target_project_id is not null
         and c.queue_state <> 'CLOSED'
         and not coalesce(c.archived_to_stop_care, false)
         and (v_project_id is null or cv.target_project_id = v_project_id)
         and (v_is_global_admin or cv.target_project_id = any(v_managed_project_ids))
      ) sub;
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(sub.item order by sub.created_at desc, sub.dispute_id desc),
    '[]'::jsonb
  )
    into v_qlda_disputes
    from (
      select
        d.created_at,
        d.dispute_id,
        pg_catalog.jsonb_build_object(
          'dispute_id', d.dispute_id,
          'entry_id', d.entry_id,
          'care_cycle_id', d.care_cycle_id,
          'worker_id', wp.worker_id,
          'worker_code', wp.worker_code,
          'employee_code', e.employee_code,
          'worker_name', coalesce(nullif(pg_catalog.btrim(wp.display_name), ''), e.worker_details->>'display_name', e.employee_code),
          'full_name', coalesce(nullif(pg_catalog.btrim(wp.display_name), ''), e.worker_details->>'display_name', e.employee_code),
          'national_id_masked', public.worker_identity__internal_mask_cccd(wp.national_id_normalized),
          'phone', coalesce(
            public.crm__internal_normalize_phone(wp.phone),
            case
              when e.worker_details->'phone'->>'state' = 'provided'
                then public.crm__internal_normalize_phone(e.worker_details->'phone'->>'value')
              else null
            end
          ),
          'project_id', e.project_id,
          'project_name', coalesce(prj.display_name, e.project_id),
          'target_project_id', c_disp.target_project_id,
          'target_project_name', tprj.display_name,
          'first_work_date', e.first_work_date,
          'live_entry_recruiter_name', case
            when e.provider_type = 'vendor' then coalesce(v_live.display_name, r_live.display_name, 'Đối tác cung ứng')
            else coalesce(r_live.display_name, 'Nội bộ HRP')
          end,
          'entry_created_by_display_name', public.crm__internal_resolve_user_display_name(e.created_by_user_id),
          'claimant_app_user_id', d.claimant_app_user_id,
          'claimant_display_name', public.crm__internal_resolve_user_display_name(d.claimant_app_user_id),
          'reason', d.reason,
          'qlda_response_status', d.qlda_response_status,
          'version', d.version,
          'created_at', public.crm__internal_iso_utc(d.created_at)
        ) as item
      from public.crm_attribution_disputes d
      join public.direct_entries e
        on e.entry_id = d.entry_id
       and e.voided_at is null
       and e.deleted_at is null
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
       and s.state = 'SUBMITTED'
      join public.direct_entry_projects prj
        on prj.project_id = e.project_id
      left join public.crm_care_cycles c_disp
        on c_disp.care_cycle_id = d.care_cycle_id
      left join public.direct_entry_projects tprj
        on tprj.project_id = c_disp.target_project_id
      left join public.worker_profiles wp
        on wp.worker_id = public.crm__internal_resolve_root_worker_id(e.worker_id)
      left join public.recruiters r_live
        on r_live.recruiter_id = e.recruiter_id
      left join public.vendors v_live
        on v_live.vendor_id = e.vendor_id
     where d.status = 'OPEN'
       and d.qlda_response_status = 'PENDING'
       and (v_project_id is null or e.project_id = v_project_id)
       and (v_is_global_admin or d.claimant_app_user_id <> p_app_user_id)
       and (
         v_is_global_admin
         or e.created_by_user_id = p_app_user_id
         or (
           coalesce(pg_catalog.array_length(v_managed_project_ids, 1), 0) > 0
           and e.project_id = any(v_managed_project_ids)
         )
       )
    ) sub;

  return pg_catalog.jsonb_build_object(
    'total_count', pg_catalog.jsonb_array_length(v_items),
    'items', v_items,
    'qlda_disputes_count', pg_catalog.jsonb_array_length(v_qlda_disputes),
    'qlda_disputes', v_qlda_disputes,
    'actionable_total_count', (pg_catalog.jsonb_array_length(v_items) + pg_catalog.jsonb_array_length(v_qlda_disputes))
  );
end;
$function$;

revoke all on function public.crm_list_pm_pending_handoffs_v1(uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_list_pm_pending_handoffs_v1(uuid, uuid, text)
  to service_role;

-- 6B. public.crm_respond_qlda_attribution_dispute_v1 (6 args, exact signature):
--     Runs crm__internal_sync_entry_recruiter_on_approval (which now syncs project + recruiter)
--     and updates notification wording to Đồng ý / Từ chối.
create or replace function public.crm_respond_qlda_attribution_dispute_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_dispute_id uuid,
  p_decision text,
  p_note text default null,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_user public.direct_entry_app_users%rowtype;
  v_auth_date date := public.direct_entry_authorization_date();
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'RESPOND_QLDA_ATTRIBUTION_DISPUTE';
  v_decision text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_decision, '')));
  v_raw_note text := nullif(pg_catalog.btrim(p_note), '');
  v_effective_note text;
  v_is_global_admin boolean := false;
  v_pre_dispute record;
  v_dispute public.crm_attribution_disputes%rowtype;
  v_entry record;
  v_root_worker_id uuid := null;
  v_entry_phone text := null;
  v_entry_worker_name text := null;
  v_lock_cycle_ids uuid[];
  v_existing_conv public.crm_conversions%rowtype;
  v_cycle_conv public.crm_conversions%rowtype;
  v_final_conv public.crm_conversions%rowtype;
  v_target_cycle public.crm_care_cycles%rowtype;
  v_target_contact_id uuid := null;
  v_claimant_person_id uuid := null;
  v_qlda_name text := null;
  v_policy public.crm_policy_settings%rowtype;
  v_confirm_ts timestamptz;
  v_protection_expires timestamptz;
  v_clean_name text;
  v_name_folded text;
  v_rec_sync jsonb := '{"updated":false,"recruiter_updated":false,"project_updated":false}'::jsonb;
  v_rec_synced boolean := false;
  v_proj_synced boolean := false;
  v_has_explicit_resolvers boolean := false;
  v_resolver_id uuid;
  v_dispute_deep_link text;
  v_hash text;
  v_replayed jsonb;
  v_result jsonb;
begin
  if p_auth_subject is null or p_app_user_id is null then
    perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
  end if;

  select u.*
    into v_user
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id
     and u.auth_subject = p_auth_subject;

  if not found then
    perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
  end if;

  if not v_user.enabled
     or public.direct_entry_authz__internal_is_external_account(p_app_user_id)
     or public.crm__internal_is_bod_viewer_only(p_app_user_id) then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  if p_dispute_id is null or v_decision not in ('HANDLED', 'DECLINED') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if v_raw_note is not null and v_raw_note ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]' then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if v_decision = 'DECLINED' then
    if v_raw_note is null or pg_catalog.char_length(v_raw_note) not between 3 and 1000 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
    v_effective_note := v_raw_note;
  else
    if v_raw_note is not null and pg_catalog.char_length(v_raw_note) > 1000 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
    v_effective_note := coalesce(
      v_raw_note,
      'QLDA đồng ý khiếu nại — hệ thống đã tự động cập nhật dự án / nguồn tuyển cho chuyên viên CRM'
    );
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'dispute_id', p_dispute_id,
      'decision', v_decision,
      'note', v_raw_note
    )
  );

  if p_idempotency_key is not null then
    v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
    if v_replayed is not null then
      return v_replayed;
    end if;
  end if;

  select d.dispute_id, d.entry_id, d.care_cycle_id, d.conversion_id, d.claimant_app_user_id
    into v_pre_dispute
    from public.crm_attribution_disputes d
   where d.dispute_id = p_dispute_id;

  if not found then
    raise exception 'DISPUTE_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_is_global_admin :=
    public.crm__internal_is_full_admin(p_app_user_id)
    or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_admin', 'ALL', null);

  if not public.crm__internal_is_qlda_for_entry(p_app_user_id, v_pre_dispute.entry_id, v_auth_date) then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  if not v_is_global_admin and p_app_user_id = v_pre_dispute.claimant_app_user_id then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  if v_decision = 'HANDLED' then
    perform 1
      from public.direct_entry_submissions s
     where s.submission_id = (
       select e0.submission_id
         from public.direct_entries e0
        where e0.entry_id = v_pre_dispute.entry_id
     )
     for update;

    perform 1
      from public.direct_entries e0
     where e0.entry_id = v_pre_dispute.entry_id
     for update;
  end if;

  select
    e.entry_id,
    e.employee_code,
    e.project_id,
    e.worker_id,
    e.worker_details,
    e.intake_confirmation_status,
    e.intake_confirmed_at,
    e.voided_at,
    e.deleted_at,
    s.state as submission_state,
    prj.display_name as project_name,
    wp.worker_code as wp_worker_code,
    wp.display_name as wp_display_name,
    wp.phone as wp_phone
  into v_entry
  from public.direct_entries e
  join public.direct_entry_submissions s on s.submission_id = e.submission_id
  join public.direct_entry_projects prj on prj.project_id = e.project_id
  left join public.worker_profiles wp
    on wp.worker_id = public.crm__internal_resolve_root_worker_id(e.worker_id)
  where e.entry_id = v_pre_dispute.entry_id;

  if not found then
    raise exception 'ENTRY_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_root_worker_id := public.crm__internal_resolve_root_worker_id(v_entry.worker_id);
  v_entry_worker_name := coalesce(v_entry.wp_display_name, v_entry.worker_details->>'display_name', v_entry.employee_code);
  v_entry_phone := coalesce(
    public.crm__internal_normalize_phone(v_entry.wp_phone),
    case
      when v_entry.worker_details->'phone'->>'state' = 'provided'
        then public.crm__internal_normalize_phone(v_entry.worker_details->'phone'->>'value')
      else null
    end
  );
  v_qlda_name := coalesce(public.crm__internal_resolve_user_display_name(p_app_user_id), 'QLDA');

  if v_decision = 'DECLINED' then
    select d.*
      into v_dispute
      from public.crm_attribution_disputes d
     where d.dispute_id = p_dispute_id
     for update;

    if not found then
      raise exception 'DISPUTE_NOT_FOUND' using errcode = 'P0002';
    end if;
    if v_dispute.status <> 'OPEN' then
      raise exception 'DISPUTE_NOT_OPEN' using errcode = 'PT409';
    end if;
    if v_dispute.qlda_response_status <> 'PENDING' then
      raise exception 'DISPUTE_QLDA_ALREADY_RESPONDED' using errcode = 'PT409';
    end if;

    update public.crm_attribution_disputes d
       set qlda_response_status = 'DECLINED',
           qlda_response_note = v_effective_note,
           qlda_responded_by_app_user_id = p_app_user_id,
           qlda_responded_at = v_now,
           version = d.version + 1
     where d.dispute_id = p_dispute_id
     returning * into v_dispute;

    v_dispute_deep_link := '/crm/leads?open_dispute=1&dispute_id=' || v_dispute.dispute_id::text;

    select exists (
      select 1
        from public.direct_entry_app_users u0
       where u0.enabled = true
         and u0.app_user_id <> p_app_user_id
         and u0.app_user_id <> v_dispute.claimant_app_user_id
         and public.crm__internal_user_has_explicit_dispute_or_manage_role(u0.app_user_id)
    ) into v_has_explicit_resolvers;

    for v_resolver_id in
      select u.app_user_id
        from public.direct_entry_app_users u
       where u.enabled = true
         and u.app_user_id <> p_app_user_id
         and u.app_user_id <> v_dispute.claimant_app_user_id
         and (
           case
             when v_has_explicit_resolvers
               then public.crm__internal_user_has_explicit_dispute_or_manage_role(u.app_user_id)
             else public.crm__internal_user_can_resolve_disputes(u.app_user_id)
           end
         )
       order by u.app_user_id asc
    loop
      insert into public.crm_notifications (
        recipient_app_user_id, kind, event_key,
        care_cycle_id, dispute_id, project_id,
        title, body, deep_link_path
      ) values (
        v_resolver_id,
        'ATTRIBUTION_DISPUTE_OPENED',
        'dispute:qlda_declined:' || v_dispute.dispute_id::text,
        v_dispute.care_cycle_id,
        v_dispute.dispute_id,
        v_entry.project_id,
        pg_catalog.left('QLDA từ chối xử lý khiếu nại — cần phán quyết: ' || v_entry_worker_name || ' (' || coalesce(v_entry.wp_worker_code, v_entry.employee_code) || ')', 300),
        pg_catalog.left(
          v_qlda_name || ' đã từ chối chỉnh sửa đợt làm việc ' || v_entry.employee_code
          || ' (' || v_entry_worker_name || ' — ' || coalesce(v_entry.project_name, v_entry.project_id)
          || '). Phản hồi QLDA: ' || pg_catalog.left(v_effective_note, 300),
          2000
        ),
        '/crm/management?tab=reconcile'
      )
      on conflict (recipient_app_user_id, event_key) do update
        set title = excluded.title,
            body = excluded.body,
            read_at = null;
    end loop;

    if exists (
      select 1 from public.direct_entry_app_users u
       where u.app_user_id = v_dispute.claimant_app_user_id and u.enabled = true
    ) and not public.direct_entry_authz__internal_is_external_account(v_dispute.claimant_app_user_id)
      and not public.crm__internal_is_bod_viewer_only(v_dispute.claimant_app_user_id) then
      insert into public.crm_notifications (
        recipient_app_user_id, kind, event_key,
        care_cycle_id, dispute_id, project_id,
        title, body, deep_link_path
      ) values (
        v_dispute.claimant_app_user_id,
        'ATTRIBUTION_DISPUTE_OPENED',
        'dispute:qlda_declined:claimant:' || v_dispute.dispute_id::text,
        v_dispute.care_cycle_id,
        v_dispute.dispute_id,
        v_entry.project_id,
        pg_catalog.left('QLDA từ chối xử lý khiếu nại: ' || v_entry_worker_name || ' (' || coalesce(v_entry.wp_worker_code, v_entry.employee_code) || ')', 300),
        pg_catalog.left(
          v_qlda_name || ' từ chối điều chỉnh đợt làm việc ' || v_entry.employee_code
          || ' (' || v_entry_worker_name || ') — khiếu nại đang chờ người có thẩm quyền phán quyết. Lý do QLDA: '
          || pg_catalog.left(v_effective_note, 300),
          2000
        ),
        v_dispute_deep_link
      )
      on conflict (recipient_app_user_id, event_key) do update
        set title = excluded.title,
            body = excluded.body,
            deep_link_path = excluded.deep_link_path,
            read_at = null;
    end if;
  else
    if v_entry.submission_state <> 'SUBMITTED' or v_entry.voided_at is not null or v_entry.deleted_at is not null then
      raise exception 'ENTRY_NOT_ELIGIBLE' using errcode = 'PT409';
    end if;

    select coalesce(
      array(
        select distinct cid
          from (
            select v_pre_dispute.care_cycle_id as cid
             where v_pre_dispute.care_cycle_id is not null
            union
            select cv.care_cycle_id as cid
              from public.crm_conversions cv
             where cv.entry_id = v_pre_dispute.entry_id
                or cv.candidate_entry_id = v_pre_dispute.entry_id
                or (v_pre_dispute.conversion_id is not null and cv.conversion_id = v_pre_dispute.conversion_id)
            union
            select c.care_cycle_id as cid
              from public.crm_care_cycles c
              join public.crm_contacts ct on ct.contact_id = c.contact_id
             where c.queue_state in ('QUEUED', 'ASSIGNED')
               and (
                 (v_root_worker_id is not null and ct.worker_id = v_root_worker_id)
                 or (
                   v_entry_phone is not null
                   and exists (
                     select 1
                       from public.crm_contact_phones cp
                      where cp.contact_id = ct.contact_id
                        and cp.phone_normalized = v_entry_phone
                        and cp.active = true
                   )
                 )
               )
          ) s
         where cid is not null
         order by cid asc
      ),
      array[]::uuid[]
    ) into v_lock_cycle_ids;

    if coalesce(pg_catalog.array_length(v_lock_cycle_ids, 1), 0) > 0 then
      perform 1
        from public.crm_care_cycles c
       where c.care_cycle_id = any(v_lock_cycle_ids)
       order by c.care_cycle_id asc
       for update;
    end if;

    perform 1
      from public.crm_conversions cv
     where cv.entry_id = v_pre_dispute.entry_id
        or cv.candidate_entry_id = v_pre_dispute.entry_id
        or (v_pre_dispute.conversion_id is not null and cv.conversion_id = v_pre_dispute.conversion_id)
        or (coalesce(pg_catalog.array_length(v_lock_cycle_ids, 1), 0) > 0 and cv.care_cycle_id = any(v_lock_cycle_ids))
     order by cv.conversion_id asc
     for update;

    perform pg_catalog.pg_advisory_xact_lock(
      public.crm__internal_lock_key('conv_entry:' || v_pre_dispute.entry_id::text)
    );

    select d.*
      into v_dispute
      from public.crm_attribution_disputes d
     where d.dispute_id = p_dispute_id
     for update;

    if not found then
      raise exception 'DISPUTE_NOT_FOUND' using errcode = 'P0002';
    end if;
    if v_dispute.status <> 'OPEN' then
      raise exception 'DISPUTE_NOT_OPEN' using errcode = 'PT409';
    end if;
    if v_dispute.qlda_response_status <> 'PENDING' then
      raise exception 'DISPUTE_QLDA_ALREADY_RESPONDED' using errcode = 'PT409';
    end if;

    v_claimant_person_id := public.crm__internal_resolve_active_person_id(v_dispute.claimant_app_user_id);
    v_confirm_ts := coalesce(v_entry.intake_confirmed_at, v_now);
    select * into v_policy from public.crm_policy_settings p where p.policy_key = 'DEFAULT';
    v_protection_expires := v_now + pg_catalog.make_interval(days => coalesce(v_policy.lead_protection_window_days, 30));

    select cv.*
      into v_existing_conv
      from public.crm_conversions cv
     where (cv.entry_id = v_dispute.entry_id and cv.status = 'CONFIRMED')
        or (cv.candidate_entry_id = v_dispute.entry_id and cv.status in ('PENDING_RECONCILE', 'WAITING_ENTRY'))
     order by (cv.status = 'CONFIRMED') desc,
              (cv.status = 'PENDING_RECONCILE') desc,
              cv.updated_at desc,
              cv.conversion_id desc
     limit 1;

    if v_existing_conv.conversion_id is not null
       and (v_dispute.care_cycle_id is null or v_dispute.care_cycle_id = v_existing_conv.care_cycle_id) then
      update public.crm_conversions cv
         set match_tier = 'TIER3_MANAGER_RECONCILED',
             status = 'CONFIRMED',
             marketing_owner_app_user_id = v_dispute.claimant_app_user_id,
             marketing_owner_person_id = v_claimant_person_id,
             worker_id = coalesce(v_root_worker_id, cv.worker_id),
             entry_id = v_dispute.entry_id,
             candidate_entry_id = null,
             target_project_id = coalesce(cv.target_project_id, v_entry.project_id),
             match_confidence_note = 'QLDA đồng ý xử lý theo khiếu nại ghi công',
             reconciled_by_app_user_id = p_app_user_id,
             reconcile_reason = pg_catalog.left(v_effective_note, 1000),
             reconciled_at = v_now,
             confirmed_at = coalesce(cv.confirmed_at, v_confirm_ts),
             version = cv.version + 1
       where cv.conversion_id = v_existing_conv.conversion_id
       returning * into v_final_conv;

      v_target_contact_id := v_final_conv.contact_id;

      update public.crm_care_cycles c
         set queue_state = 'CLOSED',
             stage = 'CONVERTED',
             next_action_due_at = null,
             priority_reclaim_due_at = null,
             closed_at = coalesce(c.closed_at, v_confirm_ts),
             close_reason_code = coalesce(c.close_reason_code, 'CONVERTED_DISPUTE_APPROVED'),
             version = c.version + 1
       where c.care_cycle_id = v_final_conv.care_cycle_id
         and c.queue_state <> 'CLOSED';
    else
      if v_existing_conv.conversion_id is not null then
        update public.crm_conversions cv
           set status = 'REJECTED',
               entry_id = null,
               candidate_entry_id = null,
               reconciled_by_app_user_id = p_app_user_id,
               reconcile_reason = pg_catalog.left('QLDA đồng ý chuyển ghi công theo khiếu nại: ' || v_effective_note, 1000),
               reconciled_at = v_now,
               version = cv.version + 1
         where cv.conversion_id = v_existing_conv.conversion_id;

        update public.crm_care_cycles c
           set queue_state = 'CLOSED',
               stage = 'CLOSED_NO_CONVERT',
               next_action_due_at = null,
               priority_reclaim_due_at = null,
               closed_at = coalesce(c.closed_at, v_now),
               close_reason_code = 'REATTRIBUTED_BY_DISPUTE',
               version = c.version + 1
         where c.care_cycle_id = v_existing_conv.care_cycle_id
           and (
             (c.queue_state = 'CLOSED' and c.stage = 'CONVERTED')
             or (c.queue_state <> 'CLOSED' and c.stage = 'PENDING_INTAKE')
           );
      end if;

      if v_dispute.care_cycle_id is not null then
        select c.* into v_target_cycle from public.crm_care_cycles c where c.care_cycle_id = v_dispute.care_cycle_id;
      end if;

      if v_target_cycle.care_cycle_id is null then
        select c.*
          into v_target_cycle
          from public.crm_care_cycles c
          join public.crm_contacts ct on ct.contact_id = c.contact_id
         where (v_root_worker_id is not null and ct.worker_id = v_root_worker_id)
            or (
              v_entry_phone is not null
              and exists (
                select 1
                  from public.crm_contact_phones cp
                 where cp.contact_id = ct.contact_id
                   and cp.phone_normalized = v_entry_phone
                   and cp.active = true
              )
            )
         order by (c.assigned_app_user_id = v_dispute.claimant_app_user_id) desc,
                  (c.queue_state = 'ASSIGNED') desc,
                  (c.queue_state = 'QUEUED') desc,
                  c.created_at desc,
                  c.care_cycle_id desc
         limit 1;
      end if;

      if v_target_cycle.care_cycle_id is not null then
        select cv.*
          into v_cycle_conv
          from public.crm_conversions cv
         where cv.care_cycle_id = v_target_cycle.care_cycle_id
           and cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE', 'CONFIRMED')
         limit 1;

        if v_cycle_conv.conversion_id is not null
           and v_cycle_conv.status = 'CONFIRMED'
           and v_cycle_conv.entry_id is distinct from v_dispute.entry_id then
          v_target_contact_id := v_target_cycle.contact_id;
          v_target_cycle := null;
          v_cycle_conv := null;
        end if;
      end if;

      if v_target_cycle.care_cycle_id is null then
        if v_target_contact_id is null and v_root_worker_id is not null then
          select ct.contact_id into v_target_contact_id from public.crm_contacts ct where ct.worker_id = v_root_worker_id limit 1;
        end if;
        if v_target_contact_id is null and v_entry_phone is not null then
          select cp.contact_id into v_target_contact_id
            from public.crm_contact_phones cp
           where cp.phone_normalized = v_entry_phone and cp.active = true
           order by cp.is_primary desc, cp.created_at asc limit 1;
        end if;
        if v_target_contact_id is null then
          v_clean_name := pg_catalog.left(
            coalesce(nullif(pg_catalog.btrim(pg_catalog.regexp_replace(v_entry_worker_name, '[\x00-\x1F\x7F]+', ' ', 'g')), ''), v_entry.employee_code),
            160
          );
          v_name_folded := coalesce(nullif(public.crm__internal_fold_vietnamese(v_clean_name), ''), pg_catalog.lower(v_clean_name));

          insert into public.crm_contacts (full_name, full_name_norm, full_name_folded, worker_id)
          values (v_clean_name, pg_catalog.lower(v_clean_name), v_name_folded, v_root_worker_id)
          returning contact_id into v_target_contact_id;

          if v_entry_phone is not null then
            insert into public.crm_contact_phones (contact_id, phone_normalized, is_primary, is_shared_phone, active)
            values (v_target_contact_id, v_entry_phone, true, false, true)
            on conflict (contact_id, phone_normalized) do nothing;
          end if;
        end if;

        insert into public.crm_care_cycles (
          contact_id, queue_state, stage,
          assigned_app_user_id, assigned_person_id, assigned_at,
          latest_source_channel, latest_source_at,
          target_project_id, close_reason_code, closed_at
        ) values (
          v_target_contact_id, 'CLOSED', 'CONVERTED',
          v_dispute.claimant_app_user_id, v_claimant_person_id, v_now,
          'MANUAL', v_now,
          v_entry.project_id, 'CONVERTED_DISPUTE_APPROVED', v_confirm_ts
        ) returning * into v_target_cycle;
      end if;

      v_target_contact_id := v_target_cycle.contact_id;

      if v_cycle_conv.conversion_id is not null then
        update public.crm_conversions cv
           set match_tier = 'TIER3_MANAGER_RECONCILED',
               status = 'CONFIRMED',
               marketing_owner_app_user_id = v_dispute.claimant_app_user_id,
               marketing_owner_person_id = v_claimant_person_id,
               worker_id = coalesce(v_root_worker_id, cv.worker_id),
               entry_id = v_dispute.entry_id,
               candidate_entry_id = null,
               target_project_id = coalesce(cv.target_project_id, v_entry.project_id),
               match_confidence_note = 'QLDA đồng ý xử lý theo khiếu nại ghi công',
               reconciled_by_app_user_id = p_app_user_id,
               reconcile_reason = pg_catalog.left(v_effective_note, 1000),
               reconciled_at = v_now,
               confirmed_at = coalesce(cv.confirmed_at, v_confirm_ts),
               version = cv.version + 1
         where cv.conversion_id = v_cycle_conv.conversion_id
         returning * into v_final_conv;
      else
        insert into public.crm_conversions (
          care_cycle_id, contact_id,
          marketing_owner_app_user_id, marketing_owner_person_id,
          match_tier, status, protection_expires_at,
          worker_id, entry_id, candidate_entry_id, target_project_id,
          match_confidence_note, reconciled_by_app_user_id, reconcile_reason,
          reconciled_at, confirmed_at
        ) values (
          v_target_cycle.care_cycle_id, v_target_cycle.contact_id,
          v_dispute.claimant_app_user_id, v_claimant_person_id,
          'TIER3_MANAGER_RECONCILED', 'CONFIRMED',
          greatest(
            v_protection_expires,
            coalesce(public.crm__internal_cycle_protection_expires_at(v_target_cycle.care_cycle_id), v_protection_expires)
          ),
          v_root_worker_id, v_dispute.entry_id, null, coalesce(v_target_cycle.target_project_id, v_entry.project_id),
          'QLDA đồng ý xử lý theo khiếu nại ghi công', p_app_user_id, pg_catalog.left(v_effective_note, 1000),
          v_now, v_confirm_ts
        ) returning * into v_final_conv;
      end if;

      if v_target_cycle.queue_state <> 'CLOSED' then
        update public.crm_care_cycles c
           set queue_state = 'CLOSED',
               stage = 'CONVERTED',
               assigned_app_user_id = coalesce(c.assigned_app_user_id, v_dispute.claimant_app_user_id),
               assigned_person_id = coalesce(c.assigned_person_id, v_claimant_person_id),
               next_action_due_at = null,
               priority_reclaim_due_at = null,
               closed_at = coalesce(c.closed_at, v_confirm_ts),
               close_reason_code = coalesce(c.close_reason_code, 'CONVERTED_DISPUTE_APPROVED'),
               version = c.version + 1
         where c.care_cycle_id = v_target_cycle.care_cycle_id;
      end if;
    end if;

    if v_target_contact_id is not null then
      update public.crm_care_cycles c
         set queue_state = 'CLOSED',
             stage = 'CONVERTED',
             next_action_due_at = null,
             priority_reclaim_due_at = null,
             closed_at = coalesce(c.closed_at, v_confirm_ts),
             close_reason_code = coalesce(c.close_reason_code, 'CONVERTED_DISPUTE_APPROVED'),
             version = c.version + 1
       where c.contact_id = v_target_contact_id
         and c.assigned_app_user_id = v_dispute.claimant_app_user_id
         and c.queue_state <> 'CLOSED';

      if v_root_worker_id is not null then
        update public.crm_contacts ct
           set worker_id = v_root_worker_id,
               version = ct.version + 1
         where ct.contact_id = v_target_contact_id
           and ct.worker_id is null
           and not exists (select 1 from public.crm_contacts o where o.worker_id = v_root_worker_id);
      end if;
    end if;

    update public.crm_conversions cv
       set status = case
             when cv.status = 'PENDING_RECONCILE' and cv.match_tier = 'TIER3_MANAGER_RECONCILED' then 'REJECTED'
             else cv.status
           end,
           candidate_entry_id = null,
           reconciled_by_app_user_id = case
             when cv.status = 'PENDING_RECONCILE' and cv.match_tier = 'TIER3_MANAGER_RECONCILED' then p_app_user_id
             else cv.reconciled_by_app_user_id
           end,
           reconcile_reason = case
             when cv.status = 'PENDING_RECONCILE' and cv.match_tier = 'TIER3_MANAGER_RECONCILED'
               then coalesce(cv.reconcile_reason, 'Đã khép lại theo xác nhận xử lý khiếu nại của QLDA')
             else cv.reconcile_reason
           end,
           reconciled_at = case
             when cv.status = 'PENDING_RECONCILE' and cv.match_tier = 'TIER3_MANAGER_RECONCILED'
               then coalesce(cv.reconciled_at, v_now)
             else cv.reconciled_at
           end,
           version = cv.version + 1
     where cv.candidate_entry_id = v_dispute.entry_id
       and cv.conversion_id <> v_final_conv.conversion_id
       and cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE');

    update public.crm_attribution_disputes d
       set status = 'APPROVED_FOR_CLAIMANT',
           conversion_id = v_final_conv.conversion_id,
           care_cycle_id = coalesce(d.care_cycle_id, v_final_conv.care_cycle_id),
           qlda_response_status = 'HANDLED',
           qlda_response_note = v_effective_note,
           qlda_responded_by_app_user_id = p_app_user_id,
           qlda_responded_at = v_now,
           resolution_note = pg_catalog.left('QLDA đồng ý: ' || v_effective_note, 1500),
           resolved_by_app_user_id = p_app_user_id,
           resolved_at = v_now,
           version = d.version + 1
     where d.dispute_id = p_dispute_id
     returning * into v_dispute;

    v_rec_sync := public.crm__internal_sync_entry_recruiter_on_approval(
      v_dispute.entry_id,
      v_dispute.claimant_app_user_id,
      p_auth_subject,
      p_app_user_id,
      v_effective_note
    );
    v_rec_synced := coalesce((v_rec_sync->>'recruiter_updated')::boolean, false);
    v_proj_synced := coalesce((v_rec_sync->>'project_updated')::boolean, false);

    v_dispute_deep_link := '/crm/leads?open_dispute=1&dispute_id=' || v_dispute.dispute_id::text;

    if exists (
      select 1 from public.direct_entry_app_users u
       where u.app_user_id = v_dispute.claimant_app_user_id and u.enabled = true
    ) and not public.direct_entry_authz__internal_is_external_account(v_dispute.claimant_app_user_id)
      and not public.crm__internal_is_bod_viewer_only(v_dispute.claimant_app_user_id) then
      insert into public.crm_notifications (
        recipient_app_user_id, kind, event_key,
        care_cycle_id, dispute_id, project_id,
        title, body, deep_link_path
      ) values (
        v_dispute.claimant_app_user_id,
        'ATTRIBUTION_DISPUTE_RESOLVED',
        'dispute:resolved:' || v_dispute.dispute_id::text || ':claimant',
        v_dispute.care_cycle_id,
        v_dispute.dispute_id,
        coalesce(v_rec_sync->>'project_id', v_entry.project_id),
        pg_catalog.left('QLDA đã đồng ý khiếu nại ghi công: ' || v_entry_worker_name || ' (' || coalesce(v_entry.wp_worker_code, v_entry.employee_code) || ')', 300),
        pg_catalog.left(
          v_qlda_name
          || case
               when v_proj_synced and v_rec_synced then ' đã đồng ý và hệ thống đã cập nhật đúng dự án & nguồn tuyển sang bạn cho NLĐ '
               when v_proj_synced then ' đã đồng ý và hệ thống đã cập nhật đúng dự án tiếp nhận cho NLĐ '
               when v_rec_synced then ' đã đồng ý và chuyển nguồn tuyển sang bạn cho NLĐ '
               else ' đã đồng ý ghi công cho bạn đối với NLĐ '
             end
          || v_entry_worker_name
          || case when v_entry.wp_worker_code is not null then ' (' || v_entry.wp_worker_code || ' · ' || v_entry.employee_code || ')' else ' (' || v_entry.employee_code || ')' end
          || '. Ghi chú: ' || v_effective_note,
          2000
        ),
        v_dispute_deep_link
      )
      on conflict (recipient_app_user_id, event_key) do update
        set title = excluded.title,
            body = excluded.body,
            deep_link_path = excluded.deep_link_path,
            read_at = null;
    end if;
  end if;

  v_result := pg_catalog.jsonb_build_object(
    'dispute_id', v_dispute.dispute_id,
    'entry_id', v_dispute.entry_id,
    'care_cycle_id', v_dispute.care_cycle_id,
    'conversion_id', v_dispute.conversion_id,
    'status', v_dispute.status,
    'qlda_response_status', v_dispute.qlda_response_status,
    'qlda_response_note', v_dispute.qlda_response_note,
    'qlda_responded_by_app_user_id', v_dispute.qlda_responded_by_app_user_id,
    'qlda_responded_at', public.crm__internal_iso_utc(v_dispute.qlda_responded_at),
    'entry_recruiter_updated', v_rec_synced,
    'updated_recruiter_id', v_rec_sync->'recruiter_id',
    'entry_project_updated', v_proj_synced,
    'updated_project_id', v_rec_sync->'project_id',
    'version', v_dispute.version
  );

  if p_idempotency_key is not null then
    return public.crm__internal_idem_save(v_scope, v_op, p_idempotency_key, v_hash, v_result);
  end if;

  return v_result || pg_catalog.jsonb_build_object('replayed', false);
end;
$function$;

revoke all on function public.crm_respond_qlda_attribution_dispute_v1(uuid, uuid, uuid, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_respond_qlda_attribution_dispute_v1(uuid, uuid, uuid, text, text, text)
  to service_role;

-- =============================================================================
-- 7. Strict Security, Overload & ACL Postcheck
-- =============================================================================

do $postcheck$
declare
  v_target_owner_oid oid;
  v_target_owner text;
  v_can_set_owner boolean := false;
  v_overload_names text;
  v_actual_public_crm_rpc_count integer;
  v_sig text;
  v_oid oid;
  v_rec record;
  v_touched_public_rpcs text[] := array[
    'public.crm_upsert_appointment_v1(uuid, uuid, uuid, uuid, integer, text, text, timestamp with time zone, text, uuid, text, text, text)',
    'public.crm_list_care_cycles_v4(uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer, uuid[], text, text, text, text, integer, boolean, boolean, text)',
    'public.crm_list_pm_pending_handoffs_v1(uuid, uuid, text)',
    'public.crm_respond_qlda_attribution_dispute_v1(uuid, uuid, uuid, text, text, text)',
    'public.bi_home_get_summary_v1(uuid, uuid)'
  ];
begin
  select c.relowner, r.rolname
    into v_target_owner_oid, v_target_owner
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entries'::pg_catalog.regclass;

  if v_target_owner_oid is null or v_target_owner is null then
    raise exception 'CRM #330 postcheck failed: public.direct_entries owner missing' using errcode = '55000';
  end if;

  v_can_set_owner := pg_catalog.pg_has_role(current_user, v_target_owner_oid, 'SET');

  select pg_catalog.string_agg(ov.proname, ', ' order by ov.proname)
    into v_overload_names
    from (
      select p.proname
        from pg_catalog.pg_proc p
        join pg_catalog.pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public'
         and (p.proname like 'crm\_%' escape '\' or p.proname = 'bi_home_get_summary_v1')
       group by p.proname
      having pg_catalog.count(*) > 1
    ) ov;

  if v_overload_names is not null then
    raise exception 'CRM #330 postcheck failed: PGRST203 overloads detected on %', v_overload_names using errcode = '55000';
  end if;

  select pg_catalog.count(*)::integer
    into v_actual_public_crm_rpc_count
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname like 'crm\_%' escape '\'
     and p.proname not like 'crm\_\_internal\_%' escape '\';

  if v_actual_public_crm_rpc_count < 61 then
    raise exception 'CRM #330 postcheck failed: expected at least 61 public crm_* RPCs, found %',
      v_actual_public_crm_rpc_count
      using errcode = '55000';
  end if;

  if v_can_set_owner then
    execute pg_catalog.format(
      'alter function public.crm__internal_sync_entry_recruiter_on_approval(uuid, uuid, uuid, uuid, text) owner to %I',
      v_target_owner
    );
  end if;

  if pg_catalog.has_function_privilege('service_role', 'public.crm__internal_sync_entry_recruiter_on_approval(uuid, uuid, uuid, uuid, text)'::pg_catalog.regprocedure, 'EXECUTE')
     or pg_catalog.has_function_privilege('public', 'public.crm__internal_sync_entry_recruiter_on_approval(uuid, uuid, uuid, uuid, text)'::pg_catalog.regprocedure, 'EXECUTE') then
    raise exception 'CRM #330 postcheck failed: internal sync helper must have 0 grants' using errcode = '55000';
  end if;

  foreach v_sig in array v_touched_public_rpcs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'CRM #330 postcheck failed: missing RPC %', v_sig using errcode = '55000';
    end if;

    select p.proowner, p.prosecdef, p.proconfig, p.proacl
      into v_rec
      from pg_catalog.pg_proc p
     where p.oid = v_oid;

    if v_can_set_owner and v_rec.proowner is distinct from v_target_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_target_owner);
      select p.proowner, p.prosecdef, p.proconfig, p.proacl
        into v_rec
        from pg_catalog.pg_proc p
       where p.oid = v_oid;
    end if;

    if v_can_set_owner and v_rec.proowner is distinct from v_target_owner_oid then
      raise exception 'CRM #330 postcheck failed: owner mismatch on %', v_sig using errcode = '55000';
    end if;

    if not coalesce(v_rec.prosecdef, false)
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[]))) then
      raise exception 'CRM #330 postcheck failed: SECURITY DEFINER / search_path invalid on %', v_sig using errcode = '55000';
    end if;

    if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
       or exists (
         select 1
           from pg_catalog.aclexplode(coalesce(v_rec.proacl, pg_catalog.acldefault('f', v_rec.proowner))) a
          where a.grantee = 0 and a.privilege_type = 'EXECUTE'
       ) then
      raise exception 'CRM #330 postcheck failed: ACL drift on %', v_sig using errcode = '55000';
    end if;
  end loop;
end;
$postcheck$;

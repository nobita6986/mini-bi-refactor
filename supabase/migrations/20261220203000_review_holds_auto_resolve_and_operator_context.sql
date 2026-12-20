-- PR #133 (Migration #375):
--   1. Auto-resolve OPEN AMBIGUOUS_MULTI_SOURCE_TRANSFER holds when:
--      - active_cross_project_on_count = 0 -> auto-confirm target & resolve hold ([AUTO_CONFIRMED_ALL_SOURCES_OFF]), OR
--      - active_cross_project_on_count = 1 (sole CONFIRMED ON source with first_work_date <= target.first_work_date
--        and no cycle) -> auto-link transfer_source_entry_id, notify that project's QLDA to mark OFF, and KEEP hold
--        OPEN ([AUTO_ASSIGNED_SOLE_ACTIVE_SOURCE]) until the old QLDA or BoD actually marks source OFF (or voids target).
--      Preserves PR #87 Fix #1 (SOURCE_ENTRY_VOIDED stays manual while target is PENDING, auto-closes once target is
--      CONFIRMED or voided).
--   1c. Update worker_identity_assign_review_hold_source so reminding a still-ON QLDA keeps hold_status = OPEN (and
--      re-lights unread notification on re-remind), closing to RESOLVED only once target is CONFIRMED or voided.
--   2. Enforce leave_date <= next active PENDING cross-project episode's first_work_date in
--      worker_identity__internal_assert_no_closed_episode_overlap + trigger (allows same-day leave_date = first_work_date,
--      blocks leave_date > next_entry.first_work_date).
--   3. Enrich worker_identity_list_review_holds_paged with backward-compatible additive operator
--      context fields (target_first_work_date, target_created_by_display_name,
--      target_recruiter_display_name, target_transfer_source_entry_id, other_open_holds_for_worker_count,
--      and per-source leave_date, intake_confirmation_status, created_by_display_name, recruiter_display_name,
--      entry_version, submission_id).
--   4. Idempotent historical cleanup:
--      a) Auto-OFF older CONFIRMED ON episodes for workers with >= 2 concurrent CONFIRMED ON
--         non-loan episodes (legacy pre-08/12 overlap), keeping strictly the single latest
--         CONFIRMED ON episode (never overriding active post-08/12 PENDING transfers).
--      b) Re-open any RESOLVED ASSIGN_SOURCE / AUTO_ASSIGNED_SOLE_ACTIVE_SOURCE hold whose target
--         is still PENDING, then sweep OPEN AMBIGUOUS_MULTI_SOURCE_TRANSFER holds.

-- ---------------------------------------------------------------------------
-- 1. Internal helper: auto-resolve clear AMBIGUOUS_MULTI_SOURCE_TRANSFER holds
-- ---------------------------------------------------------------------------
create or replace function public.worker_identity__internal_auto_resolve_clear_transfer_holds(
  p_worker_id uuid,
  p_trigger_reason text default 'SOURCE_OFF'
)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_today_vn date := public.direct_entry_authorization_date();
  v_canonical_worker_id uuid;
  v_hold record;
  v_target public.direct_entries%rowtype;
  v_target_sub_state text;
  v_target_has_on boolean;
  v_active_cross_on integer;
  v_sole_count integer := 0;
  v_sole_source_id uuid;
  v_sole_source_fwd date;
  v_sole_source_intake text;
  v_counts_kpi boolean := true;
  v_confirmed_count integer := 0;
  v_before_guc_key text;
  v_had_before_guc boolean;
  v_reason text := coalesce(nullif(pg_catalog.btrim(p_trigger_reason), ''), 'SOURCE_OFF');
  v_auto_note text;
begin
  if p_worker_id is null then
    return 0;
  end if;

  v_canonical_worker_id := coalesce(
    public.worker_identity__internal_resolve_canonical_worker_id(p_worker_id),
    p_worker_id
  );

  for v_hold in
    select h.hold_id, h.target_entry_id, h.hold_reason
      from public.worker_identity_review_holds h
     where h.hold_status = 'OPEN'
       and h.hold_reason in ('AMBIGUOUS_MULTI_SOURCE_TRANSFER', 'SOURCE_ENTRY_VOIDED')
       and (
         h.worker_id = v_canonical_worker_id
         or (
           h.target_entry_id is not null
           and exists (
             select 1
               from public.direct_entries te
              where te.entry_id = h.target_entry_id
                and te.worker_id = v_canonical_worker_id
           )
         )
       )
     order by h.created_at asc, h.hold_id asc
     for update of h
  loop
    if v_hold.target_entry_id is null then
      continue;
    end if;

    select e.*
      into v_target
      from public.direct_entries e
     where e.entry_id = v_hold.target_entry_id
     for update;

    if not found or v_target.deleted_at is not null or v_target.voided_at is not null then
      update public.worker_identity_review_holds h
         set hold_status = 'RESOLVED',
             resolved_at = now(),
             resolved_by_user_id = null,
             resolution_note = '[AUTO_CLOSED_TARGET_VOIDED] Tự động đóng vì đợt tiếp nhận đã bị hủy hoặc xóa.'
       where h.hold_id = v_hold.hold_id
         and h.hold_status = 'OPEN';
      continue;
    end if;

    if v_target.intake_confirmation_status = 'CONFIRMED' then
      update public.worker_identity_review_holds h
         set hold_status = 'RESOLVED',
             resolved_at = now(),
             resolved_by_user_id = null,
             resolution_note = '[AUTO_CLOSED_TARGET_CONFIRMED] Tự động đóng vì đợt tiếp nhận đã được xác nhận.'
       where h.hold_id = v_hold.hold_id
         and h.hold_status = 'OPEN';
      continue;
    end if;

    -- PR #87 Fix #1: never auto-confirm or auto-assign a SOURCE_ENTRY_VOIDED hold while target is still PENDING.
    if v_hold.hold_reason <> 'AMBIGUOUS_MULTI_SOURCE_TRANSFER' then
      continue;
    end if;

    if v_target.intake_confirmation_status <> 'PENDING'
       or v_target.loan_rejected_at is not null
       or v_target.first_work_date is null
       or v_target.first_work_date > v_today_vn then
      continue;
    end if;

    select s.state
      into v_target_sub_state
      from public.direct_entry_submissions s
     where s.submission_id = v_target.submission_id;

    if v_target_sub_state is distinct from 'SUBMITTED' then
      continue;
    end if;

    select exists (
      select 1
        from public.direct_entry_employment_status_events ev
       where ev.entry_id = v_target.entry_id
         and ev.status = 'ON'
         and ev.effective_date <= v_today_vn
         and not exists (
           select 1
             from public.direct_entry_employment_status_events sup
            where sup.supersedes_event_id = ev.event_id
         )
    ) into v_target_has_on;

    if not v_target_has_on then
      continue;
    end if;

    v_active_cross_on := public.worker_identity__internal_count_active_cross_project_on(
      v_canonical_worker_id,
      v_target.entry_id,
      v_target.project_id,
      v_today_vn
    );

    if v_active_cross_on = 1 then
      if v_target.assignment_kind <> 'TEMPORARY_LOAN' then
        select count(*)::integer,
               (array_agg(e.entry_id order by e.first_work_date desc, e.created_at desc))[1],
               (array_agg(e.first_work_date order by e.first_work_date desc, e.created_at desc))[1],
               (array_agg(e.intake_confirmation_status order by e.first_work_date desc, e.created_at desc))[1]
          into v_sole_count, v_sole_source_id, v_sole_source_fwd, v_sole_source_intake
          from public.direct_entries e
          join public.direct_entry_submissions s
            on s.submission_id = e.submission_id
           and s.state = 'SUBMITTED'
         where e.deleted_at is null
           and e.voided_at is null
           and e.entry_id <> v_target.entry_id
           and e.project_id is distinct from v_target.project_id
           and coalesce(
                 public.worker_identity__internal_resolve_canonical_worker_id(e.worker_id),
                 e.worker_id
               ) = v_canonical_worker_id
           and e.assignment_kind <> 'TEMPORARY_LOAN'
           and coalesce((
             select ev.status
               from public.direct_entry_employment_status_events ev
              where ev.entry_id = e.entry_id
                and ev.effective_date <= v_today_vn
                and not exists (
                  select 1
                    from public.direct_entry_employment_status_events sup
                   where sup.supersedes_event_id = ev.event_id
                )
              order by ev.effective_date desc, ev.version desc
              limit 1
           ), 'UNCONFIRMED') = 'ON';

        if v_sole_count = 1
           and v_sole_source_id is not null
           and v_sole_source_intake = 'CONFIRMED'
           and v_sole_source_fwd is not null
           and v_target.first_work_date >= v_sole_source_fwd
           and not public.worker_identity__internal_would_create_transfer_cycle(v_target.entry_id, v_sole_source_id) then
          v_before_guc_key := 'bi.worker_edit_history_before_' || pg_catalog.replace(v_target.entry_id::text, '-', '');
          v_had_before_guc := nullif(pg_catalog.current_setting(v_before_guc_key, true), '') is not null;

          perform pg_catalog.set_config('app.worker_identity_transfer_sync', 'true', true);
          update public.direct_entries
             set transfer_source_entry_id = v_sole_source_id,
                 intake_confirmation_status = 'PENDING',
                 intake_confirmed_at = null,
                 transfer_activation_pending = false
           where entry_id = v_target.entry_id
             and intake_confirmation_status = 'PENDING';
          perform pg_catalog.set_config('app.worker_identity_transfer_sync', '', true);

          if not v_had_before_guc then
            perform pg_catalog.set_config(v_before_guc_key, '', true);
          end if;

          update public.worker_identity_transfer_notifications n
             set channel_state = 'RESOLVED',
                 resolved_at = now(),
                 resolution_reason = 'SOURCE_CHANGED'
           where n.target_entry_id = v_target.entry_id
             and n.source_entry_id is distinct from v_sole_source_id
             and n.resolved_at is null;

          perform public.worker_identity__internal_sync_transfer_notifications(
            v_sole_source_id,
            v_target.entry_id
          );

          -- Keep hold OPEN while source is still ON so operators & BoD keep full visibility
          -- until the old QLDA (or BoD) marks OFF or cancels the pending target.
          perform pg_catalog.set_config('app.worker_identity_resolving_hold', 'true', true);
          update public.worker_identity_review_holds h
             set hold_status = 'OPEN',
                 resolved_at = null,
                 resolved_by_user_id = null,
                 resolved_worker_id = coalesce(h.resolved_worker_id, v_canonical_worker_id),
                 resolution_note = '[AUTO_ASSIGNED_SOLE_ACTIVE_SOURCE] Hệ thống đã tự nhắc QLDA dự án cũ báo nghỉ — đang chờ bấm Cho nghỉ.',
                 updated_at = now()
           where h.hold_id = v_hold.hold_id
             and h.hold_status = 'OPEN';
          perform pg_catalog.set_config('app.worker_identity_resolving_hold', '', true);
        end if;
      end if;

      continue;
    end if;

    if v_active_cross_on > 1 then
      continue;
    end if;

    if v_target.assignment_kind = 'TEMPORARY_LOAN' then
      if not coalesce(v_target.loan_counts_for_recruitment_kpi, true) then
        v_counts_kpi := false;
      else
        v_counts_kpi := public.worker_identity__internal_loan_kpi_eligible(
          v_target.worker_id,
          v_target.project_id,
          v_target.entry_id,
          case when v_target.first_work_date <= v_today_vn then v_today_vn else v_target.first_work_date end
        );
      end if;
    else
      v_counts_kpi := true;
    end if;

    v_before_guc_key := 'bi.worker_edit_history_before_' || pg_catalog.replace(v_target.entry_id::text, '-', '');
    v_had_before_guc := nullif(pg_catalog.current_setting(v_before_guc_key, true), '') is not null;

    perform pg_catalog.set_config('app.worker_identity_transfer_sync', 'true', true);
    update public.direct_entries
       set intake_confirmation_status = 'CONFIRMED',
           intake_confirmed_at = now(),
           counts_for_recruitment_kpi = v_counts_kpi,
           transfer_activation_pending = false
     where entry_id = v_target.entry_id
       and intake_confirmation_status = 'PENDING';
    perform pg_catalog.set_config('app.worker_identity_transfer_sync', '', true);

    if not v_had_before_guc then
      perform pg_catalog.set_config(v_before_guc_key, '', true);
    end if;

    update public.worker_identity_transfer_notifications n
       set channel_state = 'RESOLVED',
           resolved_at = now(),
           resolution_reason = 'AUTO_HOLD_RESOLVED_' || v_reason
     where n.target_entry_id = v_target.entry_id
       and n.resolved_at is null;

    v_auto_note := case
      when v_reason = 'SOURCE_VOIDED'
        then '[AUTO_CONFIRMED_ALL_SOURCES_OFF] Tự động xác nhận tiếp nhận vì toàn bộ đợt cũ đã nghỉ hoặc đã hủy.'
      else
        '[AUTO_CONFIRMED_ALL_SOURCES_OFF] Tự động xác nhận tiếp nhận vì toàn bộ đợt cũ đã báo nghỉ.'
    end;

    update public.worker_identity_review_holds h
       set hold_status = 'RESOLVED',
           resolved_at = now(),
           resolved_by_user_id = null,
           resolved_worker_id = coalesce(h.resolved_worker_id, v_canonical_worker_id),
           resolution_note = v_auto_note
     where h.hold_id = v_hold.hold_id
       and h.hold_status = 'OPEN';

    v_confirmed_count := v_confirmed_count + 1;
  end loop;

  return v_confirmed_count;
end;
$function$;

revoke all on function public.worker_identity__internal_auto_resolve_clear_transfer_holds(uuid, text)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 1b. Guard: when closing/offboarding an episode (p_candidate_end IS NOT NULL),
--     leave_date cannot exceed a subsequent active (ON) non-loan episode's
--     first_work_date (same-day leave_date = next.first_work_date is allowed).
-- ---------------------------------------------------------------------------
create or replace function public.worker_identity__internal_assert_no_closed_episode_overlap(
  p_worker_id uuid,
  p_national_id_12 text,
  p_candidate_start date,
  p_candidate_end date default null,
  p_exclude_entry_id uuid default null,
  p_same_submission_id uuid default null,
  p_exclude_entry_ids uuid[] default null,
  p_candidate_temp_loan_project_id text default null
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_worker_id uuid;
  v_cccd_12 text;
  v_conflict record;
  v_self_is_temp_loan boolean := false;
begin
  if p_candidate_start is null then
    return;
  end if;

  if p_candidate_end is not null and p_candidate_end < p_candidate_start then
    raise exception 'PROFILE_DATE_INVALID' using errcode = '22023';
  end if;

  v_worker_id := case
    when p_worker_id is not null then coalesce(
      public.worker_identity__internal_resolve_canonical_worker_id(p_worker_id),
      p_worker_id
    )
    else null
  end;

  v_cccd_12 := public.worker_identity_normalize_cccd_12(p_national_id_12);
  if v_cccd_12 is null and v_worker_id is not null then
    select wp.national_id_normalized
      into v_cccd_12
      from public.worker_profiles wp
     where wp.worker_id = v_worker_id
       and wp.national_id_kind = 'CCCD_12'
       and wp.voided_at is null;
  elsif v_worker_id is null and v_cccd_12 is not null then
    select wp.worker_id
      into v_worker_id
      from public.worker_profiles wp
     where wp.national_id_kind = 'CCCD_12'
       and wp.national_id_normalized = v_cccd_12
       and wp.merged_into_worker_id is null
       and wp.voided_at is null
     limit 1;
  end if;

  if v_worker_id is null and v_cccd_12 is null then
    return;
  end if;

  -- Check 1: half-open [first_work_date, closed_end_date) overlap with any existing OFF episode
  select e.entry_id,
         e.project_id,
         coalesce(prj.display_name, e.project_id) as project_name,
         e.first_work_date,
         st.closed_end_date
    into v_conflict
    from public.direct_entries e
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
    left join public.direct_entry_projects prj
      on prj.project_id = e.project_id
    cross join lateral (
      select ev.status,
             coalesce(ev.leave_date, ev.effective_date) as closed_end_date
        from public.direct_entry_employment_status_events ev
       where ev.entry_id = e.entry_id
         and not exists (
           select 1
             from public.direct_entry_employment_status_events sup
            where sup.supersedes_event_id = ev.event_id
         )
       order by ev.version desc
       limit 1
    ) st
   where e.deleted_at is null
     and e.voided_at is null
     and e.loan_rejected_at is null
     and (
       s.state in ('SUBMITTED', 'REVIEW')
       or (p_same_submission_id is not null and e.submission_id = p_same_submission_id)
     )
     and (p_exclude_entry_id is null or e.entry_id <> p_exclude_entry_id)
     and (p_exclude_entry_id is null or e.loan_home_entry_id is distinct from p_exclude_entry_id)
     and (p_exclude_entry_ids is null or not (e.entry_id = any(p_exclude_entry_ids)))
     and (
       p_candidate_temp_loan_project_id is null
       or not (
         e.assignment_kind = 'TEMPORARY_LOAN'
         and e.project_id is distinct from p_candidate_temp_loan_project_id
         and e.first_work_date = st.closed_end_date
         and p_candidate_start = st.closed_end_date
       )
     )
     and (
       (
         v_worker_id is not null
         and (
           e.worker_id = v_worker_id
           or exists (
             select 1
               from public.worker_profiles wp_alias
              where wp_alias.worker_id = e.worker_id
                and wp_alias.merged_into_worker_id = v_worker_id
           )
         )
       )
       or (
         v_cccd_12 is not null
         and coalesce(e.worker_details->'national_id'->>'state', 'omitted') = 'provided'
         and public.worker_identity_normalize_cccd_12(e.worker_details->'national_id'->>'value') = v_cccd_12
       )
     )
     and st.status = 'OFF'
     and st.closed_end_date is not null
     and p_candidate_start < st.closed_end_date
     and (p_candidate_end is null or e.first_work_date < p_candidate_end)
   order by e.first_work_date asc, e.entry_id asc
   limit 1;

  if found then
    raise exception 'worker_closed_episode_overlap'
      using errcode = '23P01',
            detail = pg_catalog.jsonb_build_object(
              'code', 'WORKER_CLOSED_EPISODE_OVERLAP',
              'conflicting_entry_id', v_conflict.entry_id,
              'conflicting_project_id', v_conflict.project_id,
              'conflicting_project_name', v_conflict.project_name,
              'closed_start_date', pg_catalog.to_char(v_conflict.first_work_date, 'YYYY-MM-DD'),
              'closed_end_date', pg_catalog.to_char(v_conflict.closed_end_date, 'YYYY-MM-DD')
            )::text;
  end if;

  -- Check 2: when offboarding (p_candidate_end IS NOT NULL) a non-loan episode, leave_date cannot
  -- exceed the first_work_date of a subsequent active (ON) non-loan episode for the same worker.
  if p_candidate_end is not null and p_candidate_temp_loan_project_id is null then
    if p_exclude_entry_id is not null then
      select coalesce(self_e.assignment_kind = 'TEMPORARY_LOAN', false)
        into v_self_is_temp_loan
        from public.direct_entries self_e
       where self_e.entry_id = p_exclude_entry_id;
    end if;

    if not coalesce(v_self_is_temp_loan, false) then
      select e.entry_id,
             e.project_id,
             coalesce(prj.display_name, e.project_id) as project_name,
             e.first_work_date
        into v_conflict
        from public.direct_entries e
        join public.direct_entry_submissions s
          on s.submission_id = e.submission_id
        left join public.direct_entry_projects prj
          on prj.project_id = e.project_id
        cross join lateral (
          select ev.status
            from public.direct_entry_employment_status_events ev
           where ev.entry_id = e.entry_id
             and not exists (
               select 1
                 from public.direct_entry_employment_status_events sup
                where sup.supersedes_event_id = ev.event_id
             )
           order by ev.version desc
           limit 1
        ) st
       where e.deleted_at is null
         and e.voided_at is null
         and e.loan_rejected_at is null
         and e.assignment_kind <> 'TEMPORARY_LOAN'
         and (
           s.state in ('SUBMITTED', 'REVIEW')
           or (p_same_submission_id is not null and e.submission_id = p_same_submission_id)
         )
         and (p_exclude_entry_id is null or e.entry_id <> p_exclude_entry_id)
         and (p_exclude_entry_ids is null or not (e.entry_id = any(p_exclude_entry_ids)))
         and (
           (
             v_worker_id is not null
             and (
               e.worker_id = v_worker_id
               or exists (
                 select 1
                   from public.worker_profiles wp_alias
                  where wp_alias.worker_id = e.worker_id
                    and wp_alias.merged_into_worker_id = v_worker_id
               )
             )
           )
           or (
             v_cccd_12 is not null
             and coalesce(e.worker_details->'national_id'->>'state', 'omitted') = 'provided'
             and public.worker_identity_normalize_cccd_12(e.worker_details->'national_id'->>'value') = v_cccd_12
           )
         )
         and st.status = 'ON'
         and e.intake_confirmation_status = 'PENDING'
         and e.first_work_date >= p_candidate_start
         and e.first_work_date < p_candidate_end
       order by e.first_work_date asc, e.entry_id asc
       limit 1;

      if found then
        raise exception 'worker_closed_episode_overlap'
          using errcode = '23P01',
                detail = pg_catalog.jsonb_build_object(
                  'code', 'WORKER_CLOSED_EPISODE_OVERLAP',
                  'conflicting_entry_id', v_conflict.entry_id,
                  'conflicting_project_id', v_conflict.project_id,
                  'conflicting_project_name', v_conflict.project_name,
                  'next_start_date', pg_catalog.to_char(v_conflict.first_work_date, 'YYYY-MM-DD')
                )::text;
      end if;
    end if;
  end if;
end;
$function$;

revoke all on function public.worker_identity__internal_assert_no_closed_episode_overlap(
  uuid, text, date, date, uuid, uuid, uuid[], text
) from public, anon, authenticated, service_role;

create or replace function public.worker_identity__trg_assert_off_leave_date_not_after_next_on()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_self record;
  v_leave_date date;
  v_canonical_worker_id uuid;
  v_conflict record;
begin
  if new.status <> 'OFF' or new.entry_id is null then
    return new;
  end if;

  v_leave_date := coalesce(new.leave_date, new.effective_date);
  if v_leave_date is null or v_leave_date > public.direct_entry_authorization_date() then
    return new;
  end if;

  select e.entry_id,
         e.worker_id,
         e.project_id,
         e.first_work_date,
         e.assignment_kind,
         e.deleted_at,
         e.voided_at
    into v_self
    from public.direct_entries e
   where e.entry_id = new.entry_id;

  if not found
     or v_self.deleted_at is not null
     or v_self.voided_at is not null
     or v_self.assignment_kind = 'TEMPORARY_LOAN'
     or v_self.worker_id is null
     or v_self.first_work_date is null then
    return new;
  end if;

  v_canonical_worker_id := coalesce(
    public.worker_identity__internal_resolve_canonical_worker_id(v_self.worker_id),
    v_self.worker_id
  );

  select e.entry_id,
         e.project_id,
         coalesce(prj.display_name, e.project_id) as project_name,
         e.first_work_date
    into v_conflict
    from public.direct_entries e
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
     and s.state in ('SUBMITTED', 'REVIEW')
    left join public.direct_entry_projects prj
      on prj.project_id = e.project_id
    cross join lateral (
      select ev.status
        from public.direct_entry_employment_status_events ev
       where ev.entry_id = e.entry_id
         and not exists (
           select 1
             from public.direct_entry_employment_status_events sup
            where sup.supersedes_event_id = ev.event_id
         )
       order by ev.version desc
       limit 1
    ) st
   where e.deleted_at is null
     and e.voided_at is null
     and e.loan_rejected_at is null
     and e.assignment_kind <> 'TEMPORARY_LOAN'
     and e.entry_id <> v_self.entry_id
     and coalesce(
           public.worker_identity__internal_resolve_canonical_worker_id(e.worker_id),
           e.worker_id
         ) = v_canonical_worker_id
     and st.status = 'ON'
     and e.intake_confirmation_status = 'PENDING'
     and e.first_work_date >= v_self.first_work_date
     and e.first_work_date < v_leave_date
   order by e.first_work_date asc, e.entry_id asc
   limit 1;

  if found then
    raise exception 'worker_closed_episode_overlap'
      using errcode = '23P01',
            detail = pg_catalog.jsonb_build_object(
              'code', 'WORKER_CLOSED_EPISODE_OVERLAP',
              'conflicting_entry_id', v_conflict.entry_id,
              'conflicting_project_id', v_conflict.project_id,
              'conflicting_project_name', v_conflict.project_name,
              'next_start_date', pg_catalog.to_char(v_conflict.first_work_date, 'YYYY-MM-DD')
            )::text;
  end if;

  return new;
end;
$function$;

revoke all on function public.worker_identity__trg_assert_off_leave_date_not_after_next_on()
  from public, anon, authenticated, service_role;

drop trigger if exists trg_direct_entry_off_leave_date_not_after_next_on
  on public.direct_entry_employment_status_events;
create trigger trg_direct_entry_off_leave_date_not_after_next_on
  before insert on public.direct_entry_employment_status_events
  for each row
  when (new.status = 'OFF')
  execute function public.worker_identity__trg_assert_off_leave_date_not_after_next_on();

-- ---------------------------------------------------------------------------
-- 2. Hook auto-resolve into source-OFF & source-VOIDED internal handlers
-- ---------------------------------------------------------------------------
create or replace function public.worker_identity__internal_reconcile_source_off(
  p_source_entry_id uuid,
  p_resolution_reason text default 'SOURCE_OFF',
  p_acquire_advisory boolean default false
)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_today_vn date := public.direct_entry_authorization_date();
  v_peek_worker_id uuid;
  v_worker_id uuid;
  v_target record;
  v_confirmed_count integer := 0;
  v_confirmed_non_loan_for_source boolean := false;
  v_before_guc_key text;
  v_had_before_guc boolean;
  v_reason text := coalesce(nullif(pg_catalog.btrim(p_resolution_reason), ''), 'SOURCE_OFF');
  v_counts_kpi boolean := true;
begin
  if p_source_entry_id is null then
    return 0;
  end if;

  select e.worker_id
    into v_peek_worker_id
    from public.direct_entries e
   where e.entry_id = p_source_entry_id;

  if not found then
    return 0;
  end if;

  if v_peek_worker_id is not null then
    v_worker_id := public.worker_identity__internal_lock_worker_transfer_scope(
      v_peek_worker_id,
      p_acquire_advisory
    );
  end if;

  -- Confirm PENDING target(s) linked to source A (ordered newest first so if >= 2 non-loan
  -- PENDING targets somehow pointed to the same source A, at most ONE newest non-loan target
  -- confirms and we never create duplicate concurrent CONFIRMED ON episodes).
  for v_target in
    select b.entry_id, b.worker_id, b.project_id, b.first_work_date, b.assignment_kind,
           b.loan_counts_for_recruitment_kpi, b.loan_rejected_at, b.deleted_at, b.voided_at
      from public.direct_entries b
      join public.direct_entry_submissions bs
        on bs.submission_id = b.submission_id
       and bs.state = 'SUBMITTED'
     where b.transfer_source_entry_id = p_source_entry_id
       and b.intake_confirmation_status = 'PENDING'
     order by b.first_work_date desc nulls last, b.created_at desc, b.entry_id desc
     for update
  loop
    if v_target.deleted_at is null
       and v_target.voided_at is null
       and not (v_target.assignment_kind <> 'TEMPORARY_LOAN' and v_confirmed_non_loan_for_source)
       and exists (
         select 1
           from public.direct_entry_employment_status_events se
          where se.entry_id = v_target.entry_id
            and se.status = 'ON'
            and not exists (
              select 1
                from public.direct_entry_employment_status_events sup
               where sup.supersedes_event_id = se.event_id
            )
       ) then
      v_before_guc_key := 'bi.worker_edit_history_before_' || pg_catalog.replace(v_target.entry_id::text, '-', '');
      v_had_before_guc := nullif(pg_catalog.current_setting(v_before_guc_key, true), '') is not null;

      -- Skip confirming a TEMPORARY_LOAN that home PM/Admin already explicitly rejected
      if v_target.loan_rejected_at is not null then
        continue;
      end if;

      if v_target.assignment_kind = 'TEMPORARY_LOAN' then
        if not coalesce(v_target.loan_counts_for_recruitment_kpi, true) then
          v_counts_kpi := false;
        else
          v_counts_kpi := public.worker_identity__internal_loan_kpi_eligible(
            v_target.worker_id,
            v_target.project_id,
            v_target.entry_id,
            case when v_target.first_work_date <= v_today_vn then v_today_vn else v_target.first_work_date end
          );
        end if;
      else
        v_counts_kpi := true;
      end if;

      perform pg_catalog.set_config('app.worker_identity_transfer_sync', 'true', true);
      update public.direct_entries
         set intake_confirmation_status = 'CONFIRMED',
             intake_confirmed_at = case
               when v_target.first_work_date <= v_today_vn then now()
               else null
             end,
             counts_for_recruitment_kpi = v_counts_kpi,
             transfer_activation_pending = false
       where entry_id = v_target.entry_id
         and intake_confirmation_status = 'PENDING';
      perform pg_catalog.set_config('app.worker_identity_transfer_sync', '', true);

      if not v_had_before_guc then
        perform pg_catalog.set_config(v_before_guc_key, '', true);
      end if;

      if v_target.assignment_kind <> 'TEMPORARY_LOAN' then
        v_confirmed_non_loan_for_source := true;
      end if;
      v_confirmed_count := v_confirmed_count + 1;
    end if;

    update public.worker_identity_transfer_notifications n
       set channel_state = 'RESOLVED',
           resolved_at = now(),
           resolution_reason = v_reason
     where n.source_entry_id = p_source_entry_id
       and n.target_entry_id = v_target.entry_id
       and n.resolved_at is null;
  end loop;

  -- Safety sweep for any remaining open notifications referencing p_source_entry_id
  update public.worker_identity_transfer_notifications n
     set channel_state = 'RESOLVED',
         resolved_at = now(),
         resolution_reason = v_reason
   where n.source_entry_id = p_source_entry_id
     and n.resolved_at is null;

  -- Auto-resolve any OPEN AMBIGUOUS_MULTI_SOURCE_TRANSFER hold for this worker that now has
  -- zero remaining active cross-project ON episodes.
  if v_worker_id is not null then
    v_confirmed_count := v_confirmed_count
      + public.worker_identity__internal_auto_resolve_clear_transfer_holds(v_worker_id, v_reason);
  end if;

  return v_confirmed_count;
end;
$function$;

revoke all on function public.worker_identity__internal_reconcile_source_off(uuid, text, boolean)
  from public, anon, authenticated, service_role;

create or replace function public.worker_identity__internal_handle_source_voided(
  p_source_entry_id uuid
)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_today_vn date := public.direct_entry_authorization_date();
  v_peek_worker_id uuid := null;
  v_worker_id uuid := null;
  v_target record;
  v_target_worker_id uuid := null;
  v_wp_cccd text := null;
  v_source_ids uuid[] := '{}'::uuid[];
  v_hold_count integer := 0;
  v_before_guc_key text;
  v_had_before_guc boolean;
begin
  if p_source_entry_id is null then
    return 0;
  end if;

  select e.worker_id
    into v_peek_worker_id
    from public.direct_entries e
   where e.entry_id = p_source_entry_id;

  if not found then
    return 0;
  end if;

  if v_peek_worker_id is not null then
    v_worker_id := public.worker_identity__internal_lock_worker_transfer_scope(v_peek_worker_id, false);
  end if;

  update public.worker_identity_transfer_notifications n
     set channel_state = 'RESOLVED',
         resolved_at = now(),
         resolution_reason = 'SOURCE_VOIDED'
   where n.source_entry_id = p_source_entry_id
     and n.resolved_at is null;

  for v_target in
    select b.entry_id, b.worker_id, b.project_id
      from public.direct_entries b
     where b.transfer_source_entry_id = p_source_entry_id
       and b.intake_confirmation_status = 'PENDING'
       and b.deleted_at is null
       and b.voided_at is null
     order by b.entry_id asc
     for update
  loop
    v_before_guc_key := 'bi.worker_edit_history_before_' || pg_catalog.replace(v_target.entry_id::text, '-', '');
    v_had_before_guc := nullif(pg_catalog.current_setting(v_before_guc_key, true), '') is not null;

    perform pg_catalog.set_config('app.worker_identity_transfer_sync', 'true', true);
    update public.direct_entries
       set transfer_source_entry_id = null,
           intake_confirmation_status = 'PENDING',
           intake_confirmed_at = null
     where entry_id = v_target.entry_id
       and intake_confirmation_status = 'PENDING';
    perform pg_catalog.set_config('app.worker_identity_transfer_sync', '', true);

    if not v_had_before_guc then
      perform pg_catalog.set_config(v_before_guc_key, '', true);
    end if;

    v_target_worker_id := coalesce(
      public.worker_identity__internal_resolve_canonical_worker_id(coalesce(v_target.worker_id, v_peek_worker_id)),
      v_target.worker_id,
      v_peek_worker_id
    );

    if v_target_worker_id is not null then
      select case when wp.national_id_kind = 'CCCD_12' then wp.national_id_normalized else null end
        into v_wp_cccd
        from public.worker_profiles wp
       where wp.worker_id = v_target_worker_id;

      select array[p_source_entry_id] || coalesce(
               pg_catalog.array_agg(cand.entry_id order by cand.entry_id asc),
               '{}'::uuid[]
             )
        into v_source_ids
        from (
          select e.entry_id
            from public.direct_entries e
            join public.direct_entry_submissions s
              on s.submission_id = e.submission_id
           where e.worker_id = v_target_worker_id
             and e.entry_id <> v_target.entry_id
             and e.entry_id <> p_source_entry_id
             and s.state = 'SUBMITTED'
             and e.deleted_at is null
             and e.voided_at is null
             and e.first_work_date <= v_today_vn
             and e.project_id is distinct from v_target.project_id
             and coalesce((
               select ev.status
                 from public.direct_entry_employment_status_events ev
                where ev.entry_id = e.entry_id
                  and ev.effective_date <= v_today_vn
                  and not exists (
                    select 1
                      from public.direct_entry_employment_status_events sup
                     where sup.supersedes_event_id = ev.event_id
                  )
                order by ev.effective_date desc, ev.version desc
                limit 1
             ), 'UNCONFIRMED') = 'ON'
        ) cand;

      insert into public.worker_identity_review_holds (
        national_id_normalized,
        hold_status,
        hold_reason,
        source_entry_ids,
        worker_id,
        target_entry_id
      ) values (
        v_wp_cccd,
        'OPEN',
        'SOURCE_ENTRY_VOIDED',
        v_source_ids,
        v_target_worker_id,
        v_target.entry_id
      )
      on conflict (target_entry_id)
        where hold_status = 'OPEN'
          and hold_reason in ('AMBIGUOUS_MULTI_SOURCE_TRANSFER', 'SOURCE_ENTRY_VOIDED')
          and target_entry_id is not null
      do update
        set hold_reason = 'SOURCE_ENTRY_VOIDED',
            source_entry_ids = excluded.source_entry_ids,
            national_id_normalized = coalesce(excluded.national_id_normalized, public.worker_identity_review_holds.national_id_normalized);

      v_hold_count := v_hold_count + 1;
    end if;
  end loop;

  -- If voiding an unlinked duplicate blocking episode cleared an AMBIGUOUS_MULTI_SOURCE_TRANSFER
  -- hold (never SOURCE_ENTRY_VOIDED), auto-confirm that cleared transfer hold immediately.
  if v_worker_id is not null then
    perform public.worker_identity__internal_auto_resolve_clear_transfer_holds(v_worker_id, 'SOURCE_VOIDED');
  end if;

  return v_hold_count;
end;
$function$;

revoke all on function public.worker_identity__internal_handle_source_voided(uuid)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2c. Keep hold OPEN when ASSIGN_SOURCE reminds a still-ON QLDA (only close
--     once target actually confirms or is voided); re-light unread bell on re-remind.
-- ---------------------------------------------------------------------------
create or replace function public.worker_identity_assign_review_hold_source(
  p_actor_app_user_id uuid,
  p_hold_id uuid,
  p_source_entry_id uuid,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth_subject uuid;
  v_note text := nullif(pg_catalog.btrim(coalesce(p_note, '')), '');
  v_stored_note text;
  v_today_vn date := public.direct_entry_authorization_date();
  v_peek record;
  v_lock_cccd text := null;
  v_canonical_worker_id uuid := null;
  v_hold public.worker_identity_review_holds%rowtype;
  v_target public.direct_entries%rowtype;
  v_target_sub_state text := null;
  v_target_had_on boolean := false;
  v_source record;
  v_source_canonical_worker_id uuid := null;
  v_source_status text := null;
  v_remaining_active_on integer := 0;
  v_target_confirmed boolean := false;
  v_notified_count integer := 0;
  v_reminded_count integer := 0;
  v_before_guc_key text;
  v_had_before_guc boolean;
begin
  v_auth_subject := public.worker_identity__internal_assert_review_hold_ops(p_actor_app_user_id);

  if p_hold_id is null then
    raise exception 'REVIEW_HOLD_ID_REQUIRED' using errcode = '22023';
  end if;

  if p_source_entry_id is null then
    raise exception 'REVIEW_HOLD_SOURCE_INVALID' using errcode = '22023';
  end if;

  if v_note is not null and (pg_catalog.length(v_note) > 1000 or v_note ~ '[[:cntrl:]]') then
    raise exception 'REVIEW_HOLD_NOTE_INVALID' using errcode = '22023';
  end if;

  select h.national_id_normalized, h.worker_id
    into v_peek
    from public.worker_identity_review_holds h
   where h.hold_id = p_hold_id;

  if not found then
    raise exception 'REVIEW_HOLD_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_peek.worker_id is not null then
    v_canonical_worker_id := coalesce(
      public.worker_identity__internal_resolve_canonical_worker_id(v_peek.worker_id),
      v_peek.worker_id
    );
  end if;

  v_lock_cccd := v_peek.national_id_normalized;
  if v_lock_cccd is null and v_canonical_worker_id is not null then
    select case when wp.national_id_kind = 'CCCD_12' then wp.national_id_normalized else null end
      into v_lock_cccd
      from public.worker_profiles wp
     where wp.worker_id = v_canonical_worker_id;
  end if;

  -- Strict global lock order: advisory -> worker_profiles -> direct_entries ASC -> review_holds
  if v_lock_cccd is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('worker_cccd:' || v_lock_cccd, 0)
    );
    perform public.worker_identity__internal_lock_cccds(array[v_lock_cccd]);
  elsif v_canonical_worker_id is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('worker_identity_profile:' || v_canonical_worker_id::text, 0)
    );
  end if;

  if v_canonical_worker_id is not null then
    perform 1
      from public.worker_profiles wp
     where wp.worker_id = v_canonical_worker_id
     for update;

    perform 1
      from public.direct_entries e
     where e.worker_id = v_canonical_worker_id
     order by e.entry_id asc
     for update;
  end if;

  select h.*
    into v_hold
    from public.worker_identity_review_holds h
   where h.hold_id = p_hold_id
   for update;

  if not found then
    raise exception 'REVIEW_HOLD_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_hold.hold_status <> 'OPEN' then
    raise exception 'REVIEW_HOLD_ALREADY_RESOLVED' using errcode = 'PT409';
  end if;

  if v_hold.hold_reason not in ('AMBIGUOUS_MULTI_SOURCE_TRANSFER', 'SOURCE_ENTRY_VOIDED')
     or v_hold.target_entry_id is null
     or v_canonical_worker_id is null then
    raise exception 'REVIEW_HOLD_RESOLUTION_INVALID' using errcode = '22023';
  end if;

  select e.*
    into v_target
    from public.direct_entries e
   where e.entry_id = v_hold.target_entry_id;

  if not found
     or v_target.deleted_at is not null
     or v_target.voided_at is not null
     or v_target.intake_confirmation_status <> 'PENDING' then
    raise exception 'REVIEW_HOLD_RESOLUTION_INVALID' using errcode = '22023';
  end if;

  select s.state
    into v_target_sub_state
    from public.direct_entry_submissions s
   where s.submission_id = v_target.submission_id;

  if v_target_sub_state is distinct from 'SUBMITTED' then
    raise exception 'REVIEW_HOLD_RESOLUTION_INVALID' using errcode = '22023';
  end if;

  select e.entry_id,
         e.worker_id,
         e.project_id,
         e.deleted_at,
         e.voided_at,
         e.transfer_source_entry_id,
         s.state as submission_state
    into v_source
    from public.direct_entries e
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
   where e.entry_id = p_source_entry_id;

  if not found
     or v_source.deleted_at is not null
     or v_source.voided_at is not null
     or v_source.submission_state is distinct from 'SUBMITTED'
     or v_source.worker_id is null
     or v_source.entry_id = v_target.entry_id
     or v_source.project_id is not distinct from v_target.project_id then
    raise exception 'REVIEW_HOLD_SOURCE_INVALID' using errcode = '22023';
  end if;

  v_source_canonical_worker_id := coalesce(
    public.worker_identity__internal_resolve_canonical_worker_id(v_source.worker_id),
    v_source.worker_id
  );
  if v_source_canonical_worker_id is distinct from v_canonical_worker_id then
    raise exception 'REVIEW_HOLD_SOURCE_INVALID' using errcode = '22023';
  end if;

  select coalesce((
           select ev.status
             from public.direct_entry_employment_status_events ev
            where ev.entry_id = v_source.entry_id
              and ev.effective_date <= v_today_vn
              and not exists (
                select 1
                  from public.direct_entry_employment_status_events sup
                 where sup.supersedes_event_id = ev.event_id
              )
            order by ev.effective_date desc, ev.version desc
            limit 1
         ), 'UNCONFIRMED')
    into v_source_status;

  if v_source_status not in ('ON', 'OFF') then
    raise exception 'REVIEW_HOLD_SOURCE_INVALID' using errcode = '22023';
  end if;

  -- Reject any length-2..N transfer dependency cycle atomically before mutating entry/hold/notifications.
  if public.worker_identity__internal_would_create_transfer_cycle(v_target.entry_id, v_source.entry_id) then
    raise exception 'REVIEW_HOLD_SOURCE_CYCLE' using errcode = 'PT409';
  end if;

  -- Prevent picking an old OFF source to bypass another still-active cross-project ON source.
  v_remaining_active_on := public.worker_identity__internal_count_active_cross_project_on(
    v_canonical_worker_id,
    v_target.entry_id,
    v_target.project_id,
    v_today_vn
  );

  if v_source_status = 'OFF' and v_remaining_active_on > 0 then
    raise exception 'REVIEW_HOLD_SOURCE_STILL_ACTIVE' using errcode = 'PT409';
  end if;

  select exists (
           select 1
             from public.direct_entry_employment_status_events ev
            where ev.entry_id = v_target.entry_id
              and ev.status = 'ON'
              and ev.effective_date <= v_today_vn
              and not exists (
                select 1
                  from public.direct_entry_employment_status_events sup
                 where sup.supersedes_event_id = ev.event_id
              )
         )
    into v_target_had_on;

  v_before_guc_key := 'bi.worker_edit_history_before_' || pg_catalog.replace(v_target.entry_id::text, '-', '');
  v_had_before_guc := nullif(pg_catalog.current_setting(v_before_guc_key, true), '') is not null;

  if v_source_status = 'OFF'
     and v_target.first_work_date <= v_today_vn
     and v_target_had_on then
    perform pg_catalog.set_config('app.worker_identity_transfer_sync', 'true', true);
    update public.direct_entries
       set transfer_source_entry_id = v_source.entry_id,
           intake_confirmation_status = 'CONFIRMED',
           intake_confirmed_at = now(),
           transfer_activation_pending = false
     where entry_id = v_target.entry_id
     returning * into v_target;
    perform pg_catalog.set_config('app.worker_identity_transfer_sync', '', true);
    if not v_had_before_guc then
      perform pg_catalog.set_config(v_before_guc_key, '', true);
    end if;

    update public.worker_identity_transfer_notifications n
       set channel_state = 'RESOLVED',
           resolved_at = now(),
           resolution_reason = 'HOLD_SOURCE_ASSIGNED_CONFIRMED'
     where n.target_entry_id = v_target.entry_id
       and n.resolved_at is null;

    v_target_confirmed := true;
    v_notified_count := 0;
  else
    perform pg_catalog.set_config('app.worker_identity_transfer_sync', 'true', true);
    update public.direct_entries
       set transfer_source_entry_id = v_source.entry_id,
           intake_confirmation_status = 'PENDING',
           intake_confirmed_at = null,
           transfer_activation_pending = false
     where entry_id = v_target.entry_id
     returning * into v_target;
    perform pg_catalog.set_config('app.worker_identity_transfer_sync', '', true);
    if not v_had_before_guc then
      perform pg_catalog.set_config(v_before_guc_key, '', true);
    end if;

    update public.worker_identity_transfer_notifications n
       set channel_state = 'RESOLVED',
           resolved_at = now(),
           resolution_reason = 'SOURCE_CHANGED'
     where n.target_entry_id = v_target.entry_id
       and n.source_entry_id is distinct from v_source.entry_id
       and n.resolved_at is null;

    if v_source_status = 'ON' then
      v_notified_count := public.worker_identity__internal_sync_transfer_notifications(
        v_source.entry_id,
        v_target.entry_id
      );
      if v_notified_count = 0 then
        update public.worker_identity_transfer_notifications n
           set read_at = null,
               channel_state = 'OUTBOX_PENDING',
               next_attempt_at = now(),
               updated_at = now()
         where n.source_entry_id = v_source.entry_id
           and n.target_entry_id = v_target.entry_id
           and n.resolved_at is null;
        get diagnostics v_reminded_count = row_count;
        v_notified_count := greatest(v_notified_count, v_reminded_count);
      end if;
    end if;
    v_target_confirmed := false;
  end if;

  v_stored_note := case
    when v_note is not null then '[ASSIGN_SOURCE] ' || v_note
    else '[ASSIGN_SOURCE]'
  end;

  if v_target_confirmed then
    update public.worker_identity_review_holds
       set hold_status = 'RESOLVED',
           resolved_by_user_id = p_actor_app_user_id,
           resolved_at = now(),
           resolution_note = v_stored_note,
           resolved_worker_id = coalesce(resolved_worker_id, v_canonical_worker_id)
     where hold_id = v_hold.hold_id
     returning * into v_hold;
  else
    -- Keep hold OPEN while target is still PENDING so BoD / Ops continue seeing it
    -- until the old QLDA marks OFF (or BoD offboards directly / cancels target).
    perform pg_catalog.set_config('app.worker_identity_resolving_hold', 'true', true);
    update public.worker_identity_review_holds
       set hold_status = 'OPEN',
           resolved_by_user_id = null,
           resolved_at = null,
           resolution_note = v_stored_note,
           resolved_worker_id = coalesce(resolved_worker_id, v_canonical_worker_id),
           updated_at = now()
     where hold_id = v_hold.hold_id
     returning * into v_hold;
    perform pg_catalog.set_config('app.worker_identity_resolving_hold', '', true);
  end if;

  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref,
    scope_kind, outcome, reason_id, changed_fields
  ) values (
    v_auth_subject,
    p_actor_app_user_id,
    'worker_identity_assign_review_hold_source',
    'entry_admin',
    v_hold.hold_id::text,
    'all',
    'APPLIED',
    null,
    case when v_target_confirmed
      then array['review_hold_source_assigned', 'intake_confirmation_confirmed']
      else array['review_hold_source_assigned']
    end
  );

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'hold_id', v_hold.hold_id,
    'hold_status', v_hold.hold_status,
    'hold_reason', v_hold.hold_reason,
    'resolution', 'ASSIGN_SOURCE',
    'resolution_note', v_hold.resolution_note,
    'resolved_by_user_id', v_hold.resolved_by_user_id,
    'resolved_at', case
      when v_hold.resolved_at is not null
        then pg_catalog.to_char(v_hold.resolved_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      else null
    end,
    'target_entry_id', v_hold.target_entry_id,
    'target_entry_confirmed', v_target_confirmed,
    'target_intake_confirmation_status', v_target.intake_confirmation_status,
    'target_intake_confirmed_at', case
      when v_target.intake_confirmed_at is not null
        then pg_catalog.to_char(v_target.intake_confirmed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      else null
    end,
    'assigned_source_entry_id', v_source.entry_id,
    'source_current_status', v_source_status,
    'notifications_enqueued_count', v_notified_count
  );
end;
$function$;

revoke all on function public.worker_identity_assign_review_hold_source(uuid, uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_assign_review_hold_source(uuid, uuid, uuid, text)
  to service_role;

-- ---------------------------------------------------------------------------
-- 3. Enrich worker_identity_list_review_holds_paged with operator context
-- ---------------------------------------------------------------------------
create or replace function public.worker_identity_list_review_holds_paged(
  p_actor_app_user_id uuid,
  p_status text default 'OPEN',
  p_limit integer default 50,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_status text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_status, 'OPEN')));
  v_limit integer := greatest(1, least(100, coalesce(p_limit, 50)));
  v_offset integer := coalesce(p_offset, 0);
  v_today_vn date := public.direct_entry_authorization_date();
  v_total_count integer := 0;
  v_items jsonb := '[]'::jsonb;
begin
  perform public.worker_identity__internal_assert_review_hold_ops(p_actor_app_user_id);

  if v_status not in ('OPEN', 'RESOLVED', 'ALL') then
    raise exception 'REVIEW_HOLD_QUERY_INVALID' using errcode = '22023';
  end if;
  if v_offset < 0 then
    raise exception 'REVIEW_HOLD_QUERY_INVALID' using errcode = '22023';
  end if;

  select count(*)::integer
    into v_total_count
    from public.worker_identity_review_holds h
   where v_status = 'ALL' or h.hold_status = v_status;

  with matched as (
    select h.hold_id,
           h.hold_status,
           h.hold_reason,
           h.national_id_normalized,
           h.worker_id,
           coalesce(
             public.worker_identity__internal_resolve_canonical_worker_id(coalesce(h.worker_id, te.worker_id)),
             h.worker_id,
             te.worker_id
           ) as canonical_worker_id,
           wp.worker_code,
           wp.display_name as worker_display_name,
           existing_wp.worker_id as existing_canonical_worker_id,
           existing_wp.worker_code as existing_canonical_worker_code,
           h.target_entry_id,
           te.submission_id as target_submission_id,
           te.employee_code as target_employee_code,
           te.project_id as target_project_id,
           tp.display_name as target_project_name,
           te.intake_confirmation_status as target_intake_confirmation_status,
           te.transfer_source_entry_id as target_transfer_source_entry_id,
           te.deleted_at as target_deleted_at,
           te.voided_at as target_voided_at,
           te.first_work_date as target_first_work_date,
           tcu.display_name as target_created_by_display_name,
           trec.display_name as target_recruiter_display_name,
           tsub.state as target_submission_state,
           h.source_entry_ids,
           h.source_reconciliation_ids,
           h.resolved_worker_id,
           h.resolved_by_user_id,
           ru.display_name as resolved_by_display_name,
           h.resolved_at,
           h.resolution_note,
           h.created_at,
           h.updated_at
      from public.worker_identity_review_holds h
      left join public.direct_entries te
        on te.entry_id = h.target_entry_id
      left join public.direct_entry_submissions tsub
        on tsub.submission_id = te.submission_id
      left join public.worker_profiles wp
        on wp.worker_id = coalesce(h.worker_id, h.resolved_worker_id, te.worker_id)
      left join public.worker_profiles existing_wp
        on h.national_id_normalized is not null
       and existing_wp.national_id_kind = 'CCCD_12'
       and existing_wp.national_id_normalized = h.national_id_normalized
       and existing_wp.merged_into_worker_id is null
      left join public.direct_entry_projects tp
        on tp.project_id = te.project_id
      left join public.direct_entry_app_users tcu
        on tcu.app_user_id = te.created_by_user_id
      left join public.recruiters trec
        on trec.recruiter_id = te.recruiter_id
      left join public.direct_entry_app_users ru
        on ru.app_user_id = h.resolved_by_user_id
     where v_status = 'ALL' or h.hold_status = v_status
     order by
       case when h.hold_status = 'OPEN' then 0 else 1 end asc,
       h.created_at desc,
       h.hold_id desc
     limit v_limit
    offset v_offset
  ),
  with_proposal as (
    select m.*,
           case
             when coalesce(pg_catalog.cardinality(m.source_entry_ids), 0) > 0
               then public.worker_identity__internal_propose_profile_fields(m.source_entry_ids)
             else pg_catalog.jsonb_build_object(
               'proposed_fields', '{}'::jsonb,
               'field_provenance', '{}'::jsonb,
               'entry_field_candidates', '{}'::jsonb
             )
           end as proposal_doc
      from matched m
  ),
  enriched as (
    select m.*,
           case
             when m.hold_reason in ('AMBIGUOUS_MULTI_SOURCE_TRANSFER', 'SOURCE_ENTRY_VOIDED')
              and m.canonical_worker_id is not null
             then (
               select count(*)::integer
                 from public.worker_identity_review_holds oh
                where oh.hold_status = 'OPEN'
                  and oh.hold_id <> m.hold_id
                  and oh.hold_reason in ('AMBIGUOUS_MULTI_SOURCE_TRANSFER', 'SOURCE_ENTRY_VOIDED')
                  and oh.worker_id = m.canonical_worker_id
             )
             else 0
           end as other_open_holds_for_worker_count,
           case
             when m.hold_reason in ('AMBIGUOUS_MULTI_SOURCE_TRANSFER', 'SOURCE_ENTRY_VOIDED')
              and m.target_entry_id is not null
              and m.canonical_worker_id is not null
              and m.target_project_id is not null
             then public.worker_identity__internal_count_active_cross_project_on(
               m.canonical_worker_id,
               m.target_entry_id,
               m.target_project_id,
               v_today_vn
             )
             else 0
           end as active_cross_project_on_count,
           (
             m.hold_status = 'OPEN'
             and m.hold_reason in ('AMBIGUOUS_MULTI_SOURCE_TRANSFER', 'SOURCE_ENTRY_VOIDED')
             and m.target_entry_id is not null
             and m.target_deleted_at is null
             and m.target_voided_at is null
             and m.target_submission_state = 'SUBMITTED'
             and m.target_intake_confirmation_status = 'PENDING'
             and m.target_first_work_date is not null
             and m.target_first_work_date <= v_today_vn
             and exists (
               select 1
                 from public.direct_entry_employment_status_events ev
                where ev.entry_id = m.target_entry_id
                  and ev.status = 'ON'
                  and ev.effective_date <= v_today_vn
                  and not exists (
                    select 1
                      from public.direct_entry_employment_status_events sup
                     where sup.supersedes_event_id = ev.event_id
                  )
             )
           ) as target_eligible_to_confirm,
           coalesce(src_agg.source_entries, '[]'::jsonb) as source_entries,
           coalesce(src_agg.active_source_on_count, 0) as active_source_on_count,
           coalesce(src_agg.off_source_count, 0) as off_source_count,
           coalesce(src_agg.unconfirmed_source_count, 0) as unconfirmed_source_count
      from with_proposal m
      left join lateral (
        select pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object(
                   'entry_id', srow.entry_id,
                   'entry_version', srow.entry_version,
                   'submission_id', srow.submission_id,
                   'employee_code', srow.employee_code,
                   'project_id', srow.project_id,
                   'project_name', srow.project_name,
                   'first_work_date', pg_catalog.to_char(srow.first_work_date, 'YYYY-MM-DD'),
                   'leave_date', case
                     when srow.latest_status = 'OFF' and srow.latest_effective_date is not null
                       then pg_catalog.to_char(srow.latest_effective_date, 'YYYY-MM-DD')
                     else null
                   end,
                   'intake_confirmation_status', srow.intake_confirmation_status,
                   'created_by_display_name', srow.created_by_display_name,
                   'recruiter_display_name', srow.recruiter_display_name,
                   'created_at', pg_catalog.to_char(srow.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
                   'latest_status', srow.latest_status,
                   'voided', srow.voided,
                   'would_create_cycle', case
                     when m.target_entry_id is not null
                       then public.worker_identity__internal_would_create_transfer_cycle(m.target_entry_id, srow.entry_id)
                     else false
                   end,
                   'worker_id', srow.worker_id,
                   'display_name', srow.display_name,
                   'date_of_birth', srow.date_of_birth,
                   'gender', srow.gender,
                   'phone', srow.phone,
                   'address', srow.address,
                   'national_id_issued_at', srow.national_id_issued_at,
                   'national_id_issued_place', srow.national_id_issued_place,
                   'field_candidates', coalesce(m.proposal_doc->'entry_field_candidates'->(srow.entry_id::text), '{}'::jsonb)
                 )
                 order by
                   srow.voided asc,
                   case when srow.latest_status = 'ON' then 0 else 1 end asc,
                   srow.first_work_date desc,
                   srow.entry_id asc
               ) as source_entries,
               count(*) filter (where not srow.voided and srow.latest_status = 'ON')::integer as active_source_on_count,
               count(*) filter (where not srow.voided and srow.latest_status = 'OFF')::integer as off_source_count,
               count(*) filter (where not srow.voided and srow.latest_status = 'UNCONFIRMED')::integer as unconfirmed_source_count
          from (
            select distinct on (se.entry_id)
                   se.entry_id,
                   se.version as entry_version,
                   se.submission_id,
                   se.employee_code,
                   se.project_id,
                   sp.display_name as project_name,
                   se.first_work_date,
                   se.intake_confirmation_status,
                   scu.display_name as created_by_display_name,
                   srec.display_name as recruiter_display_name,
                   se.created_at,
                   se.worker_id,
                   nullif(pg_catalog.btrim(coalesce(se.worker_details->>'display_name', '')), '') as display_name,
                   case
                     when se.worker_details->'date_of_birth'->>'state' = 'provided'
                       then nullif(pg_catalog.btrim(coalesce(se.worker_details->'date_of_birth'->>'value', '')), '')
                     else null
                   end as date_of_birth,
                   case
                     when se.worker_details->'gender'->>'state' = 'provided'
                       then nullif(pg_catalog.btrim(coalesce(se.worker_details->'gender'->>'value', '')), '')
                     else null
                   end as gender,
                   case
                     when se.worker_details->'phone'->>'state' = 'provided'
                       then nullif(pg_catalog.btrim(coalesce(se.worker_details->'phone'->>'value', '')), '')
                     else null
                   end as phone,
                   case
                     when se.worker_details->'address'->>'state' = 'provided'
                       then nullif(pg_catalog.btrim(coalesce(se.worker_details->'address'->>'value', '')), '')
                     else null
                   end as address,
                   case
                     when se.worker_details->'national_id_issued_at'->>'state' = 'provided'
                       then nullif(pg_catalog.btrim(coalesce(se.worker_details->'national_id_issued_at'->>'value', '')), '')
                     else null
                   end as national_id_issued_at,
                   case
                     when se.worker_details->'national_id_issued_place'->>'state' = 'provided'
                       then nullif(pg_catalog.btrim(coalesce(se.worker_details->'national_id_issued_place'->>'value', '')), '')
                     else null
                   end as national_id_issued_place,
                   coalesce(s_ev.status, 'UNCONFIRMED') as latest_status,
                   s_ev.effective_date as latest_effective_date,
                   (se.voided_at is not null or se.deleted_at is not null) as voided
              from public.direct_entries se
              join public.direct_entry_projects sp
                on sp.project_id = se.project_id
              left join public.direct_entry_submissions ssub
                on ssub.submission_id = se.submission_id
              left join public.direct_entry_app_users scu
                on scu.app_user_id = se.created_by_user_id
              left join public.recruiters srec
                on srec.recruiter_id = se.recruiter_id
              left join lateral (
                select ev.status, ev.effective_date
                  from public.direct_entry_employment_status_events ev
                 where ev.entry_id = se.entry_id
                   and ev.effective_date <= v_today_vn
                   and not exists (
                     select 1
                       from public.direct_entry_employment_status_events sup
                      where sup.supersedes_event_id = ev.event_id
                   )
                 order by ev.effective_date desc, ev.version desc
                 limit 1
              ) s_ev on true
             where se.entry_id = any(coalesce(m.source_entry_ids, '{}'::uuid[]))
                or (
                  m.hold_reason in ('AMBIGUOUS_MULTI_SOURCE_TRANSFER', 'SOURCE_ENTRY_VOIDED')
                  and m.canonical_worker_id is not null
                  and m.target_entry_id is not null
                  and se.worker_id = m.canonical_worker_id
                  and se.entry_id <> m.target_entry_id
                  and se.project_id is distinct from m.target_project_id
                  and ssub.state = 'SUBMITTED'
                  and se.deleted_at is null
                  and se.voided_at is null
                  and se.first_work_date <= v_today_vn
                  and coalesce(s_ev.status, 'UNCONFIRMED') = 'ON'
                )
             order by se.entry_id asc
          ) srow
      ) src_agg on true
  )
  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'hold_id', e.hold_id,
               'hold_status', e.hold_status,
               'hold_reason', e.hold_reason,
               'national_id', e.national_id_normalized,
               'national_id_masked', public.worker_identity__internal_mask_cccd(e.national_id_normalized),
               'cccd_ref', public.worker_identity__internal_cccd_ref(e.national_id_normalized),
               'worker_id', e.worker_id,
               'worker_code', e.worker_code,
               'worker_display_name', e.worker_display_name,
               'existing_canonical_worker_id', e.existing_canonical_worker_id,
               'existing_canonical_worker_code', e.existing_canonical_worker_code,
               'target_entry_id', e.target_entry_id,
               'target_submission_id', e.target_submission_id,
               'target_employee_code', e.target_employee_code,
               'target_project_id', e.target_project_id,
               'target_project_name', e.target_project_name,
               'target_first_work_date', case
                 when e.target_first_work_date is not null
                   then pg_catalog.to_char(e.target_first_work_date, 'YYYY-MM-DD')
                 else null
               end,
               'target_created_by_display_name', e.target_created_by_display_name,
               'target_recruiter_display_name', e.target_recruiter_display_name,
               'target_intake_confirmation_status', e.target_intake_confirmation_status,
               'target_transfer_source_entry_id', e.target_transfer_source_entry_id,
               'other_open_holds_for_worker_count', e.other_open_holds_for_worker_count,
               'source_entry_ids', pg_catalog.to_jsonb(e.source_entry_ids),
               'source_entries', e.source_entries,
               'proposed_fields', coalesce(e.proposal_doc->'proposed_fields', '{}'::jsonb),
               'proposed_field_provenance', coalesce(e.proposal_doc->'field_provenance', '{}'::jsonb),
               'active_source_on_count', e.active_source_on_count,
               'off_source_count', e.off_source_count,
               'unconfirmed_source_count', e.unconfirmed_source_count,
               'active_cross_project_on_count', e.active_cross_project_on_count,
               'can_confirm_target_now', (e.target_eligible_to_confirm and e.active_cross_project_on_count = 0),
               'source_reconciliation_ids', pg_catalog.to_jsonb(e.source_reconciliation_ids),
               'resolved_worker_id', e.resolved_worker_id,
               'resolved_by_user_id', e.resolved_by_user_id,
               'resolved_by_display_name', e.resolved_by_display_name,
               'resolved_at', case
                 when e.resolved_at is not null
                   then pg_catalog.to_char(e.resolved_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
                 else null
               end,
               'resolution_note', e.resolution_note,
               'created_at', pg_catalog.to_char(e.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
               'updated_at', pg_catalog.to_char(e.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
             )
             order by
               case when e.hold_status = 'OPEN' then 0 else 1 end asc,
               e.created_at desc,
               e.hold_id desc
           ),
           '[]'::jsonb
         )
    into v_items
    from enriched e;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'total_count', v_total_count,
    'limit', v_limit,
    'offset', v_offset,
    'items', v_items
  );
end;
$function$;

revoke all on function public.worker_identity_list_review_holds_paged(uuid, text, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_list_review_holds_paged(uuid, text, integer, integer)
  to service_role;

-- ---------------------------------------------------------------------------
-- 4. Idempotent historical cleanup + clear AMBIGUOUS transfer hold auto-sweep
-- ---------------------------------------------------------------------------
do $do$
declare
  v_today_vn date := public.direct_entry_authorization_date();
  v_reason_id uuid := null;
  v_reason_text constant text :=
    '[AUTO_OFF_LEGACY_DUPLICATE_ON] Tự động đóng đợt làm việc cũ trùng lịch sử, giữ lại đợt mới nhất.';
  v_worker_rec record;
  v_old record;
  v_next_version integer;
  v_off_date date;
  v_before_guc_key text;
  v_had_before_guc boolean;
  v_hold_worker record;
begin
  -- 4a. Auto-OFF older CONFIRMED ON episodes for workers with >= 2 concurrent CONFIRMED ON
  --     non-loan episodes (legacy overlap), preserving strictly the single latest CONFIRMED ON
  --     episode (ordered by first_work_date desc, created_at desc, entry_id desc).
  for v_worker_rec in
    with active_confirmed as (
      select coalesce(
               public.worker_identity__internal_resolve_canonical_worker_id(e.worker_id),
               e.worker_id
             ) as canonical_worker_id,
             e.entry_id,
             e.first_work_date,
             e.created_at
        from public.direct_entries e
        join public.direct_entry_submissions s
          on s.submission_id = e.submission_id
         and s.state = 'SUBMITTED'
       where e.deleted_at is null
         and e.voided_at is null
         and e.worker_id is not null
         and e.assignment_kind <> 'TEMPORARY_LOAN'
         and e.intake_confirmation_status = 'CONFIRMED'
         and coalesce((
           select ev.status
             from public.direct_entry_employment_status_events ev
            where ev.entry_id = e.entry_id
              and ev.effective_date <= v_today_vn
              and not exists (
                select 1
                  from public.direct_entry_employment_status_events sup
                 where sup.supersedes_event_id = ev.event_id
              )
            order by ev.effective_date desc, ev.version desc
            limit 1
         ), 'UNCONFIRMED') = 'ON'
    )
    select ac.canonical_worker_id
      from active_confirmed ac
     group by ac.canonical_worker_id
    having count(*) >= 2
     order by ac.canonical_worker_id asc
  loop
    perform public.worker_identity__internal_lock_worker_transfer_scope(v_worker_rec.canonical_worker_id, false);

    for v_old in
      with ranked as (
        select e.entry_id,
               e.first_work_date,
               e.created_at,
               e.created_by_user_id,
               s_ev.effective_date as latest_effective_date,
               row_number() over (
                 order by e.first_work_date desc, e.created_at desc, e.entry_id desc
               ) as rn,
               first_value(e.first_work_date) over (
                 order by e.first_work_date desc, e.created_at desc, e.entry_id desc
               ) as kept_first_work_date
          from public.direct_entries e
          join public.direct_entry_submissions s
            on s.submission_id = e.submission_id
           and s.state = 'SUBMITTED'
          join lateral (
            select ev.status, ev.effective_date
              from public.direct_entry_employment_status_events ev
             where ev.entry_id = e.entry_id
               and not exists (
                 select 1
                   from public.direct_entry_employment_status_events sup
                  where sup.supersedes_event_id = ev.event_id
               )
             order by ev.version desc
             limit 1
          ) s_ev on true
         where e.deleted_at is null
           and e.voided_at is null
           and coalesce(
                 public.worker_identity__internal_resolve_canonical_worker_id(e.worker_id),
                 e.worker_id
               ) = v_worker_rec.canonical_worker_id
           and e.assignment_kind <> 'TEMPORARY_LOAN'
           and e.intake_confirmation_status = 'CONFIRMED'
           and s_ev.status = 'ON'
           and s_ev.effective_date <= v_today_vn
      )
      select r.entry_id,
             r.first_work_date,
             r.created_by_user_id,
             r.latest_effective_date,
             r.kept_first_work_date
        from ranked r
       where r.rn > 1
       order by r.first_work_date asc, r.entry_id asc
    loop
      if v_old.created_by_user_id is null then
        continue;
      end if;

      if v_reason_id is null then
        insert into public.direct_entry_restricted_reasons (actor_user_id, reason_text)
        values (v_old.created_by_user_id, v_reason_text)
        returning reason_id into v_reason_id;
      end if;

      select coalesce(max(ev.version), 0) + 1
        into v_next_version
        from public.direct_entry_employment_status_events ev
       where ev.entry_id = v_old.entry_id;

      v_off_date := least(
        v_today_vn,
        greatest(
          v_old.first_work_date,
          v_old.latest_effective_date,
          least(v_today_vn, v_old.kept_first_work_date - 1)
        )
      );

      v_before_guc_key := 'bi.worker_edit_history_before_' || pg_catalog.replace(v_old.entry_id::text, '-', '');
      v_had_before_guc := nullif(pg_catalog.current_setting(v_before_guc_key, true), '') is not null;

      insert into public.direct_entry_employment_status_events (
        entry_id,
        status,
        effective_date,
        leave_date,
        leave_reason_text,
        version,
        actor_user_id,
        reason_id,
        supersedes_event_id
      ) values (
        v_old.entry_id,
        'OFF',
        v_off_date,
        v_off_date,
        v_reason_text,
        v_next_version,
        v_old.created_by_user_id,
        v_reason_id,
        null
      );

      if not v_had_before_guc then
        perform pg_catalog.set_config(v_before_guc_key, '', true);
      end if;
    end loop;
  end loop;

  -- 4b. Re-open any previously RESOLVED ASSIGN_SOURCE / AUTO_ASSIGNED_SOLE_ACTIVE_SOURCE
  --     transfer holds whose target entry is STILL PENDING (old QLDA has not marked OFF yet),
  --     so operators & BoD keep full visibility until offboarded or cancelled.
  perform pg_catalog.set_config('app.worker_identity_resolving_hold', 'true', true);
  update public.worker_identity_review_holds h
     set hold_status = 'OPEN',
         resolved_at = null,
         resolved_by_user_id = null,
         updated_at = now()
    from public.direct_entries te
    join public.direct_entry_submissions ts
      on ts.submission_id = te.submission_id
     and ts.state = 'SUBMITTED'
   where h.target_entry_id = te.entry_id
     and h.hold_status = 'RESOLVED'
     and h.hold_reason = 'AMBIGUOUS_MULTI_SOURCE_TRANSFER'
     and te.deleted_at is null
     and te.voided_at is null
     and te.intake_confirmation_status = 'PENDING'
     and (
       h.resolution_note like '[AUTO_ASSIGNED_SOLE_ACTIVE_SOURCE]%'
       or h.resolution_note like '[ASSIGN_SOURCE]%'
     )
     and not exists (
       select 1
         from public.worker_identity_review_holds h2
        where h2.target_entry_id = h.target_entry_id
          and h2.hold_status = 'OPEN'
          and h2.hold_reason in ('AMBIGUOUS_MULTI_SOURCE_TRANSFER', 'SOURCE_ENTRY_VOIDED')
     );
  perform pg_catalog.set_config('app.worker_identity_resolving_hold', '', true);

  -- 4c. Sweep all remaining OPEN AMBIGUOUS_MULTI_SOURCE_TRANSFER holds and auto-resolve any
  --     whose blocking cross-project ON count is already 0 (or auto-remind if sole active source).
  for v_hold_worker in
    select distinct
           coalesce(
             public.worker_identity__internal_resolve_canonical_worker_id(coalesce(h.worker_id, te.worker_id)),
             h.worker_id,
             te.worker_id
           ) as canonical_worker_id
      from public.worker_identity_review_holds h
      left join public.direct_entries te
        on te.entry_id = h.target_entry_id
     where h.hold_status = 'OPEN'
       and h.hold_reason = 'AMBIGUOUS_MULTI_SOURCE_TRANSFER'
       and coalesce(h.worker_id, te.worker_id) is not null
     order by 1 asc
  loop
    perform public.worker_identity__internal_lock_worker_transfer_scope(v_hold_worker.canonical_worker_id, false);
    perform public.worker_identity__internal_auto_resolve_clear_transfer_holds(
      v_hold_worker.canonical_worker_id,
      'MIGRATION_375_AUTO_SWEEP'
    );
  end loop;
end;
$do$;

-- Worker Identity PR #87 Round-2 Review Fixes (Additive Migration)
--
-- Addresses 2 T0 PostgreSQL transfer edge cases without modifying any prior migration:
--   1. Preserve PENDING whenever an OPEN transfer review hold
--      (AMBIGUOUS_MULTI_SOURCE_TRANSFER or SOURCE_ENTRY_VOIDED) exists on target entry,
--      preventing direct_entry_privileged_edit (first_work_date/project_id) or
--      worker_identity_activate_due_transfers from auto-confirming or silently relinking.
--   2. Full recursive source-chain cycle detection (WITH RECURSIVE, depth < 100, visited[])
--      in worker_identity_assign_review_hold_source (raising PT409 REVIEW_HOLD_SOURCE_CYCLE
--      atomically before any UPDATE/hold close/PM notify), defensively in
--      worker_identity__internal_evaluate_transfer_on_start, and projected as
--      source_entries[].would_create_cycle in worker_identity_list_review_holds.

begin;

-- ---------------------------------------------------------------------------
-- 1. Recursive transfer source-chain cycle detector (internal, revoked from ALL)
-- ---------------------------------------------------------------------------
create or replace function public.worker_identity__internal_would_create_transfer_cycle(
  p_target_entry_id uuid,
  p_source_entry_id uuid
)
returns boolean
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_would_cycle boolean := false;
begin
  if p_target_entry_id is null or p_source_entry_id is null then
    return false;
  end if;

  if p_target_entry_id = p_source_entry_id then
    return true;
  end if;

  with recursive chain(curr_id, next_id, depth, visited) as (
    select e.entry_id,
           e.transfer_source_entry_id,
           1,
           array[e.entry_id]
      from public.direct_entries e
     where e.entry_id = p_source_entry_id
    union all
    select e.entry_id,
           e.transfer_source_entry_id,
           c.depth + 1,
           c.visited || e.entry_id
      from chain c
      join public.direct_entries e
        on e.entry_id = c.next_id
     where c.next_id is not null
       and c.next_id <> p_target_entry_id
       and c.depth < 100
       and not (c.next_id = any(c.visited))
  )
  select exists (
           select 1
             from chain
            where next_id = p_target_entry_id
         )
    into v_would_cycle;

  return coalesce(v_would_cycle, false);
end;
$function$;

revoke all on function public.worker_identity__internal_would_create_transfer_cycle(uuid, uuid)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Fix 1: Preserve PENDING while an OPEN transfer review hold exists &
--    defensive recursive cycle check on single-source linking
-- ---------------------------------------------------------------------------
create or replace function public.worker_identity__internal_evaluate_transfer_on_start(
  p_entry_id uuid,
  p_as_of_date date default null,
  p_acquire_advisory boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_today_vn date := coalesce(p_as_of_date, public.direct_entry_authorization_date());
  v_peek_worker_id uuid;
  v_worker_id uuid;
  v_entry public.direct_entries%rowtype;
  v_sub_state text;
  v_target_latest_status text;
  v_has_open_transfer_hold boolean := false;
  v_want_activation_pending boolean := false;
  v_source_ids uuid[] := '{}'::uuid[];
  v_source_count integer := 0;
  v_single_source record;
  v_wp_cccd text := null;
  v_hold_id uuid := null;
  v_notified_count integer := 0;
  v_before_guc_key text;
  v_had_before_guc boolean;
begin
  if p_entry_id is null then
    return pg_catalog.jsonb_build_object('outcome', 'SKIPPED');
  end if;

  select e.worker_id
    into v_peek_worker_id
    from public.direct_entries e
   where e.entry_id = p_entry_id;

  if not found or v_peek_worker_id is null then
    return pg_catalog.jsonb_build_object('outcome', 'SKIPPED');
  end if;

  v_worker_id := public.worker_identity__internal_lock_worker_transfer_scope(
    v_peek_worker_id,
    p_acquire_advisory
  );
  if v_worker_id is null then
    return pg_catalog.jsonb_build_object('outcome', 'SKIPPED');
  end if;

  select e.*
    into v_entry
    from public.direct_entries e
   where e.entry_id = p_entry_id;

  if not found
     or v_entry.worker_id is null
     or v_entry.deleted_at is not null
     or v_entry.voided_at is not null then
    return pg_catalog.jsonb_build_object('outcome', 'SKIPPED');
  end if;

  select s.state
    into v_sub_state
    from public.direct_entry_submissions s
   where s.submission_id = v_entry.submission_id;

  if v_sub_state is distinct from 'SUBMITTED' then
    return pg_catalog.jsonb_build_object('outcome', 'SKIPPED');
  end if;

  select ev.status
    into v_target_latest_status
    from public.direct_entry_employment_status_events ev
   where ev.entry_id = v_entry.entry_id
     and not exists (
       select 1
         from public.direct_entry_employment_status_events sup
        where sup.supersedes_event_id = ev.event_id
     )
   order by ev.effective_date desc, ev.version desc
   limit 1;

  if v_target_latest_status is distinct from 'ON' then
    return pg_catalog.jsonb_build_object('outcome', 'SKIPPED_NOT_ON');
  end if;

  v_before_guc_key := 'bi.worker_edit_history_before_' || pg_catalog.replace(v_entry.entry_id::text, '-', '');
  v_had_before_guc := nullif(pg_catalog.current_setting(v_before_guc_key, true), '') is not null;

  -- Never auto-confirm, defer-as-confirmed, or silently relink while an OPEN transfer review hold awaits Ops decision.
  select exists (
           select 1
             from public.worker_identity_review_holds h
            where h.target_entry_id = v_entry.entry_id
              and h.hold_status = 'OPEN'
              and h.hold_reason in ('AMBIGUOUS_MULTI_SOURCE_TRANSFER', 'SOURCE_ENTRY_VOIDED')
         )
    into v_has_open_transfer_hold;

  if v_has_open_transfer_hold then
    v_want_activation_pending := (v_entry.first_work_date > v_today_vn);
    if v_entry.intake_confirmation_status is distinct from 'PENDING'
       or v_entry.intake_confirmed_at is not null
       or v_entry.transfer_activation_pending is distinct from v_want_activation_pending then
      perform pg_catalog.set_config('app.worker_identity_transfer_sync', 'true', true);
      update public.direct_entries
         set intake_confirmation_status = 'PENDING',
             intake_confirmed_at = null,
             transfer_activation_pending = v_want_activation_pending
       where entry_id = v_entry.entry_id;
      perform pg_catalog.set_config('app.worker_identity_transfer_sync', '', true);
      if not v_had_before_guc then
        perform pg_catalog.set_config(v_before_guc_key, '', true);
      end if;
    end if;

    return pg_catalog.jsonb_build_object(
      'outcome', 'HELD_OPEN_REVIEW_HOLD',
      'notifications_enqueued_count', 0
    );
  end if;

  if v_entry.first_work_date > v_today_vn then
    if v_entry.transfer_activation_pending is distinct from true
       or v_entry.intake_confirmation_status is distinct from 'CONFIRMED'
       or v_entry.transfer_source_entry_id is not null
       or v_entry.intake_confirmed_at is not null then
      perform pg_catalog.set_config('app.worker_identity_transfer_sync', 'true', true);
      update public.direct_entries
         set transfer_activation_pending = true,
             intake_confirmation_status = 'CONFIRMED',
             transfer_source_entry_id = null,
             intake_confirmed_at = null
       where entry_id = v_entry.entry_id;
      perform pg_catalog.set_config('app.worker_identity_transfer_sync', '', true);
      if not v_had_before_guc then
        perform pg_catalog.set_config(v_before_guc_key, '', true);
      end if;
    end if;

    update public.worker_identity_transfer_notifications n
       set channel_state = 'RESOLVED',
           resolved_at = now(),
           resolution_reason = 'TARGET_DEFERRED'
     where n.target_entry_id = v_entry.entry_id
       and n.resolved_at is null;

    return pg_catalog.jsonb_build_object(
      'outcome', 'DEFERRED_FUTURE',
      'notifications_enqueued_count', 0
    );
  end if;

  select coalesce(pg_catalog.array_agg(cand.entry_id order by cand.entry_id asc), '{}'::uuid[]),
         count(*)::integer
    into v_source_ids, v_source_count
    from (
      select e.entry_id
        from public.direct_entries e
        join public.direct_entry_submissions s
          on s.submission_id = e.submission_id
       where e.worker_id = v_worker_id
         and e.entry_id <> v_entry.entry_id
         and s.state = 'SUBMITTED'
         and e.deleted_at is null
         and e.voided_at is null
         and e.first_work_date <= v_today_vn
         and e.project_id is distinct from v_entry.project_id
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

  if v_source_count = 0 then
    if v_entry.transfer_activation_pending is distinct from false
       or v_entry.intake_confirmation_status is distinct from 'CONFIRMED'
       or (v_entry.intake_confirmation_status = 'PENDING' and v_entry.transfer_source_entry_id is not null) then
      perform pg_catalog.set_config('app.worker_identity_transfer_sync', 'true', true);
      update public.direct_entries
         set transfer_activation_pending = false,
             intake_confirmation_status = 'CONFIRMED',
             transfer_source_entry_id = case
               when intake_confirmation_status = 'CONFIRMED' and intake_confirmed_at is not null
                 then transfer_source_entry_id
               else null
             end,
             intake_confirmed_at = case
               when intake_confirmation_status = 'CONFIRMED' and intake_confirmed_at is not null
                 then intake_confirmed_at
               else null
             end
       where entry_id = v_entry.entry_id;
      perform pg_catalog.set_config('app.worker_identity_transfer_sync', '', true);
      if not v_had_before_guc then
        perform pg_catalog.set_config(v_before_guc_key, '', true);
      end if;
    end if;

    update public.worker_identity_transfer_notifications n
       set channel_state = 'RESOLVED',
           resolved_at = now(),
           resolution_reason = 'SOURCE_CLEARED'
     where n.target_entry_id = v_entry.entry_id
       and n.resolved_at is null;

    return pg_catalog.jsonb_build_object(
      'outcome', 'CONFIRMED',
      'notifications_enqueued_count', 0
    );
  end if;

  if v_source_count = 1 then
    select e.entry_id,
           e.intake_confirmation_status,
           e.transfer_source_entry_id,
           e.submission_id,
           e.transfer_activation_pending
      into v_single_source
      from public.direct_entries e
     where e.entry_id = v_source_ids[1];

    if v_single_source.intake_confirmation_status <> 'PENDING'
       and v_single_source.submission_id is distinct from v_entry.submission_id
       and not coalesce(v_single_source.transfer_activation_pending, false)
       and not public.worker_identity__internal_would_create_transfer_cycle(
         v_entry.entry_id,
         v_single_source.entry_id
       ) then
      if v_entry.transfer_activation_pending is distinct from false
         or v_entry.intake_confirmation_status is distinct from 'PENDING'
         or v_entry.transfer_source_entry_id is distinct from v_single_source.entry_id
         or v_entry.intake_confirmed_at is not null then
        perform pg_catalog.set_config('app.worker_identity_transfer_sync', 'true', true);
        update public.direct_entries
           set transfer_activation_pending = false,
               intake_confirmation_status = 'PENDING',
               transfer_source_entry_id = v_single_source.entry_id,
               intake_confirmed_at = null
         where entry_id = v_entry.entry_id;
        perform pg_catalog.set_config('app.worker_identity_transfer_sync', '', true);
        if not v_had_before_guc then
          perform pg_catalog.set_config(v_before_guc_key, '', true);
        end if;
      end if;

      update public.worker_identity_transfer_notifications n
         set channel_state = 'RESOLVED',
             resolved_at = now(),
             resolution_reason = 'SOURCE_CHANGED'
       where n.target_entry_id = v_entry.entry_id
         and n.source_entry_id is distinct from v_single_source.entry_id
         and n.resolved_at is null;

      v_notified_count := public.worker_identity__internal_sync_transfer_notifications(
        v_single_source.entry_id,
        v_entry.entry_id
      );

      return pg_catalog.jsonb_build_object(
        'outcome', 'PENDING_TRANSFER',
        'source_entry_id', v_single_source.entry_id,
        'notifications_enqueued_count', v_notified_count
      );
    end if;
  end if;

  if v_entry.transfer_activation_pending is distinct from false
     or v_entry.intake_confirmation_status is distinct from 'PENDING'
     or v_entry.transfer_source_entry_id is not null
     or v_entry.intake_confirmed_at is not null then
    perform pg_catalog.set_config('app.worker_identity_transfer_sync', 'true', true);
    update public.direct_entries
       set transfer_activation_pending = false,
           intake_confirmation_status = 'PENDING',
           transfer_source_entry_id = null,
           intake_confirmed_at = null
     where entry_id = v_entry.entry_id;
    perform pg_catalog.set_config('app.worker_identity_transfer_sync', '', true);
    if not v_had_before_guc then
      perform pg_catalog.set_config(v_before_guc_key, '', true);
    end if;
  end if;

  update public.worker_identity_transfer_notifications n
     set channel_state = 'RESOLVED',
         resolved_at = now(),
         resolution_reason = 'AMBIGUOUS_HOLD'
   where n.target_entry_id = v_entry.entry_id
     and n.resolved_at is null;

  select case when wp.national_id_kind = 'CCCD_12' then wp.national_id_normalized else null end
    into v_wp_cccd
    from public.worker_profiles wp
   where wp.worker_id = v_worker_id;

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
    'AMBIGUOUS_MULTI_SOURCE_TRANSFER',
    v_source_ids,
    v_worker_id,
    v_entry.entry_id
  )
  on conflict (target_entry_id)
    where hold_status = 'OPEN'
      and hold_reason in ('AMBIGUOUS_MULTI_SOURCE_TRANSFER', 'SOURCE_ENTRY_VOIDED')
      and target_entry_id is not null
  do update
    set hold_reason = 'AMBIGUOUS_MULTI_SOURCE_TRANSFER',
        source_entry_ids = excluded.source_entry_ids,
        national_id_normalized = coalesce(excluded.national_id_normalized, public.worker_identity_review_holds.national_id_normalized)
  returning hold_id into v_hold_id;

  return pg_catalog.jsonb_build_object(
    'outcome', 'AMBIGUOUS_HOLD',
    'hold_id', v_hold_id,
    'source_entry_ids', pg_catalog.to_jsonb(v_source_ids),
    'notifications_enqueued_count', 0
  );
end;
$function$;

revoke all on function public.worker_identity__internal_evaluate_transfer_on_start(uuid, date, boolean)
  from public, anon, authenticated, service_role;

-- Count HELD_OPEN_REVIEW_HOLD under ambiguous_hold_count (never confirmed_count).
create or replace function public.worker_identity_activate_due_transfers(
  p_as_of_date date default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_as_of_date date := coalesce(p_as_of_date, public.direct_entry_authorization_date());
  v_due_worker_ids uuid[] := '{}'::uuid[];
  v_due_cccds text[] := '{}'::text[];
  v_cccd text;
  v_null_wp_id uuid;
  v_locked_worker_ids uuid[] := '{}'::uuid[];
  v_due record;
  v_still_pending boolean;
  v_eval jsonb;
  v_processed_count integer := 0;
  v_pending_transfer_count integer := 0;
  v_confirmed_count integer := 0;
  v_ambiguous_hold_count integer := 0;
  v_notifications_enqueued_count integer := 0;
begin
  select coalesce(pg_catalog.array_agg(distinct d.canon_worker_id order by d.canon_worker_id asc), '{}'::uuid[])
    into v_due_worker_ids
    from (
      select public.worker_identity__internal_resolve_canonical_worker_id(e.worker_id) as canon_worker_id
        from public.direct_entries e
        join public.direct_entry_submissions s
          on s.submission_id = e.submission_id
       where e.transfer_activation_pending = true
         and e.deleted_at is null
         and e.voided_at is null
         and e.worker_id is not null
         and s.state = 'SUBMITTED'
         and e.first_work_date <= v_as_of_date
    ) d
   where d.canon_worker_id is not null;

  if pg_catalog.cardinality(v_due_worker_ids) > 0 then
    select coalesce(pg_catalog.array_agg(c.cccd order by c.cccd collate "C" asc), '{}'::text[])
      into v_due_cccds
      from (
        select distinct wp.national_id_normalized as cccd
          from public.worker_profiles wp
         where wp.worker_id = any(v_due_worker_ids)
           and wp.national_id_kind = 'CCCD_12'
           and wp.national_id_normalized is not null
      ) c;

    foreach v_cccd in array v_due_cccds loop
      perform pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended('worker_cccd:' || v_cccd, 0)
      );
    end loop;

    perform public.worker_identity__internal_lock_cccds(v_due_cccds);

    for v_null_wp_id in
      select wp.worker_id
        from public.worker_profiles wp
       where wp.worker_id = any(v_due_worker_ids)
         and (wp.national_id_kind is distinct from 'CCCD_12' or wp.national_id_normalized is null)
       order by wp.worker_id asc
    loop
      perform pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended('worker_identity_profile:' || v_null_wp_id::text, 0)
      );
    end loop;

    select coalesce(pg_catalog.array_agg(locked.worker_id order by locked.worker_id asc), '{}'::uuid[])
      into v_locked_worker_ids
      from (
        select wp.worker_id, wp.national_id_kind, wp.national_id_normalized
          from public.worker_profiles wp
         where wp.worker_id = any(v_due_worker_ids)
         order by wp.worker_id asc
         for update
      ) locked
     where locked.national_id_kind is distinct from 'CCCD_12'
        or locked.national_id_normalized is null
        or locked.national_id_normalized = any(v_due_cccds);

    if pg_catalog.cardinality(v_locked_worker_ids) > 0 then
      perform 1
        from public.direct_entries e
       where e.worker_id = any(v_locked_worker_ids)
       order by e.entry_id asc
       for update;
    end if;
  end if;

  for v_due in
    select e.entry_id, e.worker_id
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
     where e.transfer_activation_pending = true
       and e.deleted_at is null
       and e.voided_at is null
       and s.state = 'SUBMITTED'
       and e.first_work_date <= v_as_of_date
       and e.worker_id is not null
       and public.worker_identity__internal_resolve_canonical_worker_id(e.worker_id) = any(v_locked_worker_ids)
     order by e.worker_id asc, e.first_work_date asc, e.entry_id asc
  loop
    select e.transfer_activation_pending
      into v_still_pending
      from public.direct_entries e
     where e.entry_id = v_due.entry_id
       and e.deleted_at is null
       and e.voided_at is null;

    if not coalesce(v_still_pending, false) then
      continue;
    end if;

    perform public.worker_identity__internal_auto_link_worker_account_entry(v_due.entry_id);
    v_eval := public.worker_identity__internal_evaluate_transfer_on_start(v_due.entry_id, v_as_of_date, false);
    v_processed_count := v_processed_count + 1;

    if v_eval->>'outcome' = 'PENDING_TRANSFER' then
      v_pending_transfer_count := v_pending_transfer_count + 1;
      v_notifications_enqueued_count := v_notifications_enqueued_count + coalesce((v_eval->>'notifications_enqueued_count')::integer, 0);
    elsif v_eval->>'outcome' = 'CONFIRMED' then
      v_confirmed_count := v_confirmed_count + 1;
    elsif v_eval->>'outcome' in ('AMBIGUOUS_HOLD', 'HELD_OPEN_REVIEW_HOLD') then
      v_ambiguous_hold_count := v_ambiguous_hold_count + 1;
    end if;
  end loop;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'as_of_date', pg_catalog.to_char(v_as_of_date, 'YYYY-MM-DD'),
    'processed_count', v_processed_count,
    'pending_transfer_count', v_pending_transfer_count,
    'confirmed_count', v_confirmed_count,
    'ambiguous_hold_count', v_ambiguous_hold_count,
    'notifications_enqueued_count', v_notifications_enqueued_count
  );
end;
$function$;

revoke all on function public.worker_identity_activate_due_transfers(date)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_activate_due_transfers(date)
  to service_role;

-- ---------------------------------------------------------------------------
-- 3. Fix 2: Full cycle guard in assign_review_hold_source & would_create_cycle
--    projection in list_review_holds
-- ---------------------------------------------------------------------------
create or replace function public.worker_identity_list_review_holds(
  p_actor_app_user_id uuid,
  p_status text default 'OPEN',
  p_limit integer default 50
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_status text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_status, 'OPEN')));
  v_limit integer := coalesce(p_limit, 50);
  v_today_vn date := public.direct_entry_authorization_date();
  v_items jsonb := '[]'::jsonb;
begin
  perform public.worker_identity__internal_assert_review_hold_ops(p_actor_app_user_id);

  if v_status not in ('OPEN', 'RESOLVED', 'ALL') then
    raise exception 'REVIEW_HOLD_QUERY_INVALID' using errcode = '22023';
  end if;
  if v_limit < 1 or v_limit > 100 then
    raise exception 'REVIEW_HOLD_QUERY_INVALID' using errcode = '22023';
  end if;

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
           h.target_entry_id,
           te.employee_code as target_employee_code,
           te.project_id as target_project_id,
           tp.display_name as target_project_name,
           te.intake_confirmation_status as target_intake_confirmation_status,
           te.deleted_at as target_deleted_at,
           te.voided_at as target_voided_at,
           te.first_work_date as target_first_work_date,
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
      left join public.direct_entry_projects tp
        on tp.project_id = te.project_id
      left join public.direct_entry_app_users ru
        on ru.app_user_id = h.resolved_by_user_id
     where v_status = 'ALL' or h.hold_status = v_status
     order by
       case when h.hold_status = 'OPEN' then 0 else 1 end asc,
       h.created_at desc,
       h.hold_id desc
     limit v_limit
  ),
  enriched as (
    select m.*,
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
           coalesce(
             (
               select pg_catalog.jsonb_agg(
                        pg_catalog.jsonb_build_object(
                          'entry_id', srow.entry_id,
                          'employee_code', srow.employee_code,
                          'project_id', srow.project_id,
                          'project_name', srow.project_name,
                          'first_work_date', pg_catalog.to_char(srow.first_work_date, 'YYYY-MM-DD'),
                          'latest_status', srow.latest_status,
                          'voided', srow.voided,
                          'would_create_cycle', case
                            when m.target_entry_id is not null
                              then public.worker_identity__internal_would_create_transfer_cycle(m.target_entry_id, srow.entry_id)
                            else false
                          end
                        )
                        order by
                          srow.voided asc,
                          case when srow.latest_status = 'ON' then 0 else 1 end asc,
                          srow.first_work_date desc,
                          srow.entry_id asc
                      )
                 from (
                   select distinct on (se.entry_id)
                          se.entry_id,
                          se.employee_code,
                          se.project_id,
                          sp.display_name as project_name,
                          se.first_work_date,
                          coalesce((
                            select ev.status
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
                          ), 'UNCONFIRMED') as latest_status,
                          (se.voided_at is not null or se.deleted_at is not null) as voided
                     from public.direct_entries se
                     join public.direct_entry_projects sp
                       on sp.project_id = se.project_id
                     left join public.direct_entry_submissions ssub
                       on ssub.submission_id = se.submission_id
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
                         and coalesce((
                           select ev.status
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
                         ), 'UNCONFIRMED') = 'ON'
                       )
                    order by se.entry_id asc
                 ) srow
             ),
             '[]'::jsonb
           ) as source_entries
      from matched m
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
               'target_entry_id', e.target_entry_id,
               'target_employee_code', e.target_employee_code,
               'target_project_id', e.target_project_id,
               'target_project_name', e.target_project_name,
               'target_intake_confirmation_status', e.target_intake_confirmation_status,
               'source_entry_ids', pg_catalog.to_jsonb(e.source_entry_ids),
               'source_entries', e.source_entries,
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
    'items', v_items
  );
end;
$function$;

revoke all on function public.worker_identity_list_review_holds(uuid, text, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_list_review_holds(uuid, text, integer)
  to service_role;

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
  v_target_confirmed boolean := false;
  v_notified_count integer := 0;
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
    end if;
    v_target_confirmed := false;
  end if;

  v_stored_note := case
    when v_note is not null then '[ASSIGN_SOURCE] ' || v_note
    else '[ASSIGN_SOURCE]'
  end;

  update public.worker_identity_review_holds
     set hold_status = 'RESOLVED',
         resolved_by_user_id = p_actor_app_user_id,
         resolved_at = now(),
         resolution_note = v_stored_note,
         resolved_worker_id = coalesce(resolved_worker_id, v_canonical_worker_id)
   where hold_id = v_hold.hold_id
   returning * into v_hold;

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
-- 4. Part D: Owner Alignment & Fail-Closed SECURITY DEFINER / ACL Postcheck
-- ---------------------------------------------------------------------------
do $align_and_verify_worker_identity_pr87_r2$
declare
  v_service_rpcs text[] := array[
    'public.worker_identity_activate_due_transfers(date)',
    'public.worker_identity_list_review_holds(uuid, text, integer)',
    'public.worker_identity_assign_review_hold_source(uuid, uuid, uuid, text)'
  ];
  v_internal_secdef_fns text[] := array[
    'public.worker_identity__internal_would_create_transfer_cycle(uuid, uuid)',
    'public.worker_identity__internal_evaluate_transfer_on_start(uuid, date, boolean)'
  ];
  v_unique_fn_names text[] := array[
    'worker_identity_activate_due_transfers',
    'worker_identity_list_review_holds',
    'worker_identity_assign_review_hold_source',
    'worker_identity__internal_would_create_transfer_cycle',
    'worker_identity__internal_evaluate_transfer_on_start'
  ];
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
    raise exception 'Worker Identity PR #87 R2 postcheck failed: base owner missing or lacks BYPASSRLS'
      using errcode = '55000';
  end if;

  v_can_set_owner := pg_catalog.pg_has_role(current_user, v_base_owner_oid, 'SET');

  foreach v_fn_name in array v_unique_fn_names loop
    select count(*)::integer
      into v_overload_count
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname = v_fn_name;

    if v_overload_count <> 1 then
      raise exception 'Worker Identity PR #87 R2 postcheck failed: expected exactly 1 overload for %, got %', v_fn_name, v_overload_count
        using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_service_rpcs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Worker Identity PR #87 R2 postcheck failed: missing service RPC %', v_sig using errcode = '55000';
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
      raise exception 'Worker Identity PR #87 R2 postcheck failed: definer/search_path/BYPASSRLS invalid on %', v_sig using errcode = '55000';
    end if;

    if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'Worker Identity PR #87 R2 postcheck failed: RPC ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_internal_secdef_fns loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Worker Identity PR #87 R2 postcheck failed: missing internal fn %', v_sig using errcode = '55000';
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
      raise exception 'Worker Identity PR #87 R2 postcheck failed: internal definer/search_path/BYPASSRLS invalid on %', v_sig using errcode = '55000';
    end if;

    if pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE') then
      raise exception 'Worker Identity PR #87 R2 postcheck failed: internal ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;
end
$align_and_verify_worker_identity_pr87_r2$;

commit;

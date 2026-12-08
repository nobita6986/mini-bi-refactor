-- =============================================================================
-- PR #87 UAT Hotfix: Review Holds Pagination & Legacy Merge, Transfer Hold
-- Edge-Case Guard, Vietnamese Accent-Insensitive Fuzzy Search & Pre-Pagination
-- Zero-Episode Filter.
--
-- Strictly additive single-transaction migration (0 edits to prior migrations,
-- 0 DROP FUNCTION, 0 duplicate overloads):
--   1. public.worker_identity_fold_vietnamese(text) — pure-SQL IMMUTABLE
--      Vietnamese accent folding (zero extensions, LC_CTYPE='C' safe).
--   2. public.worker_identity_list_review_holds_paged(uuid, text, integer, integer)
--      — paginated holds with exact total_count, per-episode personal fields,
--      and non-voided source status counts (active_source_on_count / off / unconfirmed).
--   3. public.worker_identity__trg_direct_entry_transfer() — skip transfer
--      re-evaluation when app.worker_identity_skip_transfer_eval = 'true' during
--      historical legacy reconciliation linking.
--   4. public.worker_identity_reconcile_legacy_hold(...) — atomic legacy hold
--      merge creating/updating 1 canonical NLD- profile, attaching selected
--      legacy episodes + hrp- aliases + worker_profile_revisions + auto-link,
--      and resolving the hold only after all writes succeed.
--   5. public.worker_identity_resolve_review_hold(uuid, uuid, text, text, boolean)
--      — reject bare MERGED on LEGACY_IDENTITY_CONFLICT / LEGACY_MISSING_DOB so
--      legacy merges must run through worker_identity_reconcile_legacy_hold.
--   6. public.worker_identity_assign_review_hold_source(uuid, uuid, uuid, text)
--      — block picking an OFF source while another cross-project ON source is
--      still active (PT409 REVIEW_HOLD_SOURCE_STILL_ACTIVE).
--   7. public.worker_identity_search_profiles_v2(...) — accent-insensitive
--      token search, pre-pagination p_only_unattached filter, and per-worker
--      active_episode_count / off_episode_count.
--   8. Part D owner alignment & fail-closed SECURITY DEFINER / ACL postcheck.
-- =============================================================================

begin;

-- ---------------------------------------------------------------------------
-- 1. Pure-SQL IMMUTABLE Vietnamese accent folder (zero extensions, C-locale safe)
-- ---------------------------------------------------------------------------
create or replace function public.worker_identity_fold_vietnamese(p_input text)
returns text
language sql
immutable
set search_path = pg_catalog
as $function$
  select pg_catalog.btrim(
    pg_catalog.regexp_replace(
      pg_catalog.lower(
        pg_catalog.translate(
          pg_catalog.regexp_replace(
            normalize(coalesce(p_input, ''), NFD),
            U&'[\0300-\036F]',
            '',
            'g'
          ),
          U&'\0110\0111',
          'dd'
        ) collate "und-x-icu"
      ),
      '\s+',
      ' ',
      'g'
    )
  );
$function$;

revoke all on function public.worker_identity_fold_vietnamese(text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_fold_vietnamese(text)
  to service_role;

-- ---------------------------------------------------------------------------
-- 2. Paginated Review Holds with Total Count & Enriched Legacy Episode Details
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
    offset v_offset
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
           coalesce(src_agg.source_entries, '[]'::jsonb) as source_entries,
           coalesce(src_agg.active_source_on_count, 0) as active_source_on_count,
           coalesce(src_agg.off_source_count, 0) as off_source_count,
           coalesce(src_agg.unconfirmed_source_count, 0) as unconfirmed_source_count
      from matched m
      left join lateral (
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
                   end,
                   'worker_id', srow.worker_id,
                   'display_name', srow.display_name,
                   'date_of_birth', srow.date_of_birth,
                   'gender', srow.gender,
                   'phone', srow.phone,
                   'address', srow.address,
                   'national_id_issued_at', srow.national_id_issued_at,
                   'national_id_issued_place', srow.national_id_issued_place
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
                   se.employee_code,
                   se.project_id,
                   sp.display_name as project_name,
                   se.first_work_date,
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
               'target_entry_id', e.target_entry_id,
               'target_employee_code', e.target_employee_code,
               'target_project_id', e.target_project_id,
               'target_project_name', e.target_project_name,
               'target_intake_confirmation_status', e.target_intake_confirmation_status,
               'source_entry_ids', pg_catalog.to_jsonb(e.source_entry_ids),
               'source_entries', e.source_entries,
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
-- 3. Transfer Trigger Update: Skip Transfer Eval During Historical Legacy Link
-- ---------------------------------------------------------------------------
create or replace function public.worker_identity__trg_direct_entry_transfer()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_sub_state text;
  v_before_guc_key text;
  v_had_before_guc boolean;
begin
  if (new.voided_at is not null and old.voided_at is null)
     or (new.deleted_at is not null and old.deleted_at is null) then
    if new.transfer_activation_pending then
      v_before_guc_key := 'bi.worker_edit_history_before_' || pg_catalog.replace(new.entry_id::text, '-', '');
      v_had_before_guc := nullif(pg_catalog.current_setting(v_before_guc_key, true), '') is not null;

      perform pg_catalog.set_config('app.worker_identity_transfer_sync', 'true', true);
      update public.direct_entries
         set transfer_activation_pending = false
       where entry_id = new.entry_id
         and transfer_activation_pending = true;
      perform pg_catalog.set_config('app.worker_identity_transfer_sync', '', true);

      if not v_had_before_guc then
        perform pg_catalog.set_config(v_before_guc_key, '', true);
      end if;
    end if;

    update public.worker_identity_transfer_notifications n
       set channel_state = 'RESOLVED',
           resolved_at = now(),
           resolution_reason = 'TARGET_VOIDED'
     where n.target_entry_id = new.entry_id
       and n.resolved_at is null;

    update public.worker_identity_review_holds h
       set hold_status = 'RESOLVED',
           resolved_at = now(),
           resolution_note = 'TARGET_VOIDED'
     where h.target_entry_id = new.entry_id
       and h.hold_status = 'OPEN'
       and h.hold_reason in ('AMBIGUOUS_MULTI_SOURCE_TRANSFER', 'SOURCE_ENTRY_VOIDED');

    perform public.worker_identity__internal_handle_source_voided(new.entry_id);
    return new;
  end if;

  if new.voided_at is null
     and new.deleted_at is null
     and new.worker_id is not null
     and (
       old.worker_id is distinct from new.worker_id
       or old.first_work_date is distinct from new.first_work_date
       or old.project_id is distinct from new.project_id
     ) then
    select s.state
      into v_sub_state
      from public.direct_entry_submissions s
     where s.submission_id = new.submission_id;

    if v_sub_state = 'SUBMITTED' then
      perform public.worker_identity__internal_auto_link_worker_account_entry(new.entry_id);
      if coalesce(nullif(pg_catalog.current_setting('app.worker_identity_skip_transfer_eval', true), ''), '') <> 'true' then
        perform public.worker_identity__internal_evaluate_transfer_on_start(new.entry_id, null, false);
      end if;
    end if;
  end if;

  return new;
end;
$function$;

revoke all on function public.worker_identity__trg_direct_entry_transfer()
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Atomic Legacy Hold Reconciliation / Merge RPC
-- ---------------------------------------------------------------------------
create or replace function public.worker_identity_reconcile_legacy_hold(
  p_actor_app_user_id uuid,
  p_hold_id uuid,
  p_entry_ids uuid[],
  p_profile_mode text,
  p_existing_worker_id uuid default null,
  p_display_name text default null,
  p_date_of_birth date default null,
  p_gender text default null,
  p_phone text default null,
  p_address text default null,
  p_national_id_issued_at date default null,
  p_national_id_issued_place text default null,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth_subject uuid;
  v_profile_mode text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_profile_mode, '')));
  v_note text := nullif(pg_catalog.btrim(coalesce(p_note, '')), '');
  v_stored_note text;
  v_display_name text := nullif(
    pg_catalog.regexp_replace(
      pg_catalog.btrim(normalize(coalesce(p_display_name, ''), NFC)),
      '\s+',
      ' ',
      'g'
    ),
    ''
  );
  v_gender text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_gender, ''))), '');
  v_phone text := nullif(pg_catalog.btrim(coalesce(p_phone, '')), '');
  v_address text := nullif(pg_catalog.btrim(coalesce(p_address, '')), '');
  v_issued_place text := nullif(pg_catalog.btrim(coalesce(p_national_id_issued_place, '')), '');
  v_entry_ids uuid[];
  v_peek record;
  v_existing_cccd text := null;
  v_lock_cccds text[];
  v_cccd_iter text;
  v_hold public.worker_identity_review_holds%rowtype;
  v_wp public.worker_profiles%rowtype;
  v_target_existing_worker_id uuid := null;
  v_canonical_worker_id uuid := null;
  v_worker_code text := null;
  v_created_profile boolean := false;
  v_created_json jsonb := null;
  v_before_snapshot jsonb := null;
  v_next_display_name text;
  v_next_display_name_norm text;
  v_next_dob date;
  v_next_gender text;
  v_next_phone text;
  v_next_address text;
  v_next_issued_at date;
  v_next_issued_place text;
  v_next_identity_status text;
  v_changed_fields text[] := '{}'::text[];
  v_eid uuid;
  v_entry record;
  v_entry_cccd text;
  v_entry_canonical_worker_id uuid;
  v_alias_code text;
  v_alias_worker_id uuid;
  v_before_guc_key text;
  v_had_before_guc boolean;
  v_attached_entry_ids uuid[] := '{}'::uuid[];
  v_attached_count integer := 0;
  v_aliases_created_count integer := 0;
  v_row_count integer := 0;
begin
  v_auth_subject := public.worker_identity__internal_assert_review_hold_ops(p_actor_app_user_id);

  if p_hold_id is null then
    raise exception 'REVIEW_HOLD_ID_REQUIRED' using errcode = '22023';
  end if;

  if v_profile_mode not in ('CREATE_NEW', 'USE_EXISTING') then
    raise exception 'REVIEW_HOLD_RESOLUTION_INVALID' using errcode = '22023';
  end if;

  if (v_profile_mode = 'CREATE_NEW' and p_existing_worker_id is not null)
     or (v_profile_mode = 'USE_EXISTING' and p_existing_worker_id is null) then
    raise exception 'REVIEW_HOLD_RESOLUTION_INVALID' using errcode = '22023';
  end if;

  if p_entry_ids is null
     or pg_catalog.cardinality(p_entry_ids) = 0
     or pg_catalog.cardinality(p_entry_ids) > 100
     or exists (select 1 from pg_catalog.unnest(p_entry_ids) as u(id) where u.id is null) then
    raise exception 'REVIEW_HOLD_RESOLUTION_INVALID' using errcode = '22023';
  end if;

  select pg_catalog.array_agg(distinct u.id order by u.id asc)
    into v_entry_ids
    from pg_catalog.unnest(p_entry_ids) as u(id);

  if v_entry_ids is null or pg_catalog.cardinality(v_entry_ids) = 0 then
    raise exception 'REVIEW_HOLD_RESOLUTION_INVALID' using errcode = '22023';
  end if;

  if v_note is not null and (pg_catalog.length(v_note) > 1000 or v_note ~ '[[:cntrl:]]') then
    raise exception 'REVIEW_HOLD_NOTE_INVALID' using errcode = '22023';
  end if;

  if v_profile_mode = 'CREATE_NEW' and v_display_name is null then
    raise exception 'WORKER_DISPLAY_NAME_INVALID' using errcode = '22023';
  end if;

  if v_display_name is not null
     and (pg_catalog.char_length(v_display_name) > 256 or v_display_name ~ '[[:cntrl:]]') then
    raise exception 'WORKER_DISPLAY_NAME_INVALID' using errcode = '22023';
  end if;

  if v_gender is not null and v_gender not in ('MALE', 'FEMALE', 'OTHER') then
    raise exception 'WORKER_GENDER_INVALID' using errcode = '22023';
  end if;

  if (v_phone is not null and (pg_catalog.char_length(v_phone) > 64 or v_phone ~ '[[:cntrl:]]'))
     or (v_address is not null and (pg_catalog.char_length(v_address) > 500 or v_address ~ '[[:cntrl:]]'))
     or (v_issued_place is not null and (pg_catalog.char_length(v_issued_place) > 256 or v_issued_place ~ '[[:cntrl:]]')) then
    raise exception 'REVIEW_HOLD_RESOLUTION_INVALID' using errcode = '22023';
  end if;

  select h.national_id_normalized, h.source_entry_ids
    into v_peek
    from public.worker_identity_review_holds h
   where h.hold_id = p_hold_id;

  if not found then
    raise exception 'REVIEW_HOLD_NOT_FOUND' using errcode = 'P0002';
  end if;

  if p_existing_worker_id is not null then
    select case when wp.national_id_kind = 'CCCD_12' then wp.national_id_normalized else null end
      into v_existing_cccd
      from public.worker_profiles wp
     where wp.worker_id = p_existing_worker_id;
  end if;

  select coalesce(pg_catalog.array_agg(distinct (c collate "C") order by (c collate "C") asc), '{}'::text[])
    into v_lock_cccds
    from pg_catalog.unnest(array[v_peek.national_id_normalized, v_existing_cccd]) as t(c)
   where c is not null;

  -- Strict global lock order:
  --   1) pg_advisory_xact_lock('worker_cccd:' || c)
  --   2) worker_identity__internal_lock_cccds
  --   3) worker_profiles FOR UPDATE (worker_id ASC)
  --   4) direct_entries FOR UPDATE (entry_id ASC)
  --   5) worker_identity_review_holds FOR UPDATE
  foreach v_cccd_iter in array v_lock_cccds loop
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('worker_cccd:' || v_cccd_iter, 0)
    );
  end loop;
  perform public.worker_identity__internal_lock_cccds(v_lock_cccds);

  perform 1
    from public.worker_profiles wp
   where (v_peek.national_id_normalized is not null and wp.national_id_normalized = v_peek.national_id_normalized)
      or (p_existing_worker_id is not null and wp.worker_id = p_existing_worker_id)
   order by wp.worker_id asc
   for update;

  perform 1
    from public.direct_entries e
   where e.entry_id = any(coalesce(v_peek.source_entry_ids, '{}'::uuid[]) || v_entry_ids)
   order by e.entry_id asc
   for update;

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

  if v_hold.hold_reason not in ('LEGACY_IDENTITY_CONFLICT', 'LEGACY_MISSING_DOB')
     or v_hold.national_id_normalized is null then
    raise exception 'REVIEW_HOLD_RESOLUTION_INVALID' using errcode = '22023';
  end if;

  -- Pre-validate target profile before mutating any row
  if v_profile_mode = 'CREATE_NEW' then
    if exists (
      select 1
        from public.worker_profiles wp
       where wp.national_id_kind = 'CCCD_12'
         and wp.national_id_normalized = v_hold.national_id_normalized
         and wp.merged_into_worker_id is null
    ) then
      raise exception 'WORKER_IDENTITY_DUPLICATE_CCCD' using errcode = 'PT409';
    end if;
  else
    select wp.*
      into v_wp
      from public.worker_profiles wp
     where wp.worker_id = p_existing_worker_id
       and wp.merged_into_worker_id is null;

    if not found then
      raise exception 'WORKER_PROFILE_NOT_FOUND' using errcode = 'P0002';
    end if;

    if not (
      (v_wp.national_id_kind = 'CCCD_12' and v_wp.national_id_normalized = v_hold.national_id_normalized)
      or (
        coalesce(v_wp.national_id_kind, '') <> 'CCCD_12'
        and not exists (
          select 1
            from public.worker_profiles other_wp
           where other_wp.national_id_kind = 'CCCD_12'
             and other_wp.national_id_normalized = v_hold.national_id_normalized
             and other_wp.merged_into_worker_id is null
             and other_wp.worker_id <> v_wp.worker_id
        )
      )
    ) then
      raise exception 'WORKER_IDENTITY_DUPLICATE_CCCD' using errcode = 'PT409';
    end if;

    v_target_existing_worker_id := v_wp.worker_id;
  end if;

  -- Pre-validate every requested entry_id before mutating any row
  foreach v_eid in array v_entry_ids loop
    select e.entry_id,
           e.worker_id,
           e.employee_code,
           e.worker_details,
           e.deleted_at,
           e.voided_at,
           s.state as submission_state
      into v_entry
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
     where e.entry_id = v_eid;

    if not found
       or v_entry.deleted_at is not null
       or v_entry.voided_at is not null
       or v_entry.submission_state is distinct from 'SUBMITTED' then
      raise exception 'REVIEW_HOLD_RESOLUTION_INVALID' using errcode = '22023';
    end if;

    v_entry_cccd := case
      when v_entry.worker_details->'national_id'->>'state' = 'provided'
        then public.worker_identity_normalize_cccd_12(v_entry.worker_details->'national_id'->>'value')
      else null
    end;

    if not (
      v_eid = any(coalesce(v_hold.source_entry_ids, '{}'::uuid[]))
      or v_entry_cccd = v_hold.national_id_normalized
    ) then
      raise exception 'REVIEW_HOLD_RESOLUTION_INVALID' using errcode = '22023';
    end if;

    if v_entry.worker_id is not null then
      v_entry_canonical_worker_id := coalesce(
        public.worker_identity__internal_resolve_canonical_worker_id(v_entry.worker_id),
        v_entry.worker_id
      );
      if v_profile_mode = 'CREATE_NEW'
         or v_entry_canonical_worker_id is distinct from v_target_existing_worker_id then
        raise exception 'REVIEW_HOLD_ENTRY_ALREADY_LINKED' using errcode = 'PT409';
      end if;
    end if;

    v_alias_code := nullif(pg_catalog.lower(pg_catalog.btrim(coalesce(v_entry.employee_code, ''))), '');
    if v_alias_code is not null then
      select coalesce(
               public.worker_identity__internal_resolve_canonical_worker_id(a.worker_id),
               a.worker_id
             )
        into v_alias_worker_id
        from public.worker_code_aliases a
       where a.alias_code = v_alias_code
         and a.is_active = true;

      if found and (
        v_profile_mode = 'CREATE_NEW'
        or v_alias_worker_id is distinct from v_target_existing_worker_id
      ) then
        raise exception 'REVIEW_HOLD_ENTRY_ALREADY_LINKED' using errcode = 'PT409';
      end if;
    end if;
  end loop;

  v_stored_note := case
    when v_note is not null then '[RECONCILE_MERGE] ' || v_note
    else '[RECONCILE_MERGE]'
  end;

  -- Step 1: Create or update canonical profile while bypassing OPEN hold mutual-exclusion guard
  perform pg_catalog.set_config('app.worker_identity_resolving_hold', 'true', true);

  if v_profile_mode = 'CREATE_NEW' then
    v_created_json := public.worker_identity_create_profile_guarded(
      p_identity_status => 'VERIFIED',
      p_display_name => v_display_name,
      p_national_id => v_hold.national_id_normalized,
      p_national_id_kind => 'CCCD_12',
      p_date_of_birth => p_date_of_birth,
      p_gender => v_gender,
      p_phone => v_phone,
      p_address => v_address,
      p_national_id_issued_at => p_national_id_issued_at,
      p_national_id_issued_place => v_issued_place,
      p_profile_candidate_id => null,
      p_actor_user_id => p_actor_app_user_id,
      p_source_flow => 'RECONCILE_MERGE',
      p_reason_id => null,
      p_reason_note => v_stored_note
    );

    v_canonical_worker_id := (v_created_json->>'worker_id')::uuid;
    v_worker_code := v_created_json->>'worker_code';
    v_created_profile := true;
  else
    v_before_snapshot := pg_catalog.to_jsonb(v_wp);
    v_next_display_name := coalesce(v_display_name, v_wp.display_name);
    v_next_display_name_norm := public.worker_identity_normalize_name(v_next_display_name);
    v_next_dob := coalesce(p_date_of_birth, v_wp.date_of_birth);
    v_next_gender := coalesce(v_gender, v_wp.gender);
    v_next_phone := coalesce(v_phone, v_wp.phone);
    v_next_address := coalesce(v_address, v_wp.address);
    v_next_issued_at := coalesce(p_national_id_issued_at, v_wp.national_id_issued_at);
    v_next_issued_place := coalesce(v_issued_place, v_wp.national_id_issued_place);
    v_next_identity_status := case
      when v_wp.identity_status = 'LEGACY_UNVERIFIED' then 'VERIFIED'
      else v_wp.identity_status
    end;

    if v_next_identity_status is distinct from v_wp.identity_status then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'identity_status');
    end if;
    if v_wp.national_id_kind is distinct from 'CCCD_12' then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'national_id_kind');
    end if;
    if v_wp.national_id_normalized is distinct from v_hold.national_id_normalized then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'national_id_normalized');
    end if;
    if v_next_display_name is distinct from v_wp.display_name then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'display_name');
    end if;
    if v_next_dob is distinct from v_wp.date_of_birth then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'date_of_birth');
    end if;
    if v_next_gender is distinct from v_wp.gender then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'gender');
    end if;
    if v_next_phone is distinct from v_wp.phone then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'phone');
    end if;
    if v_next_address is distinct from v_wp.address then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'address');
    end if;
    if v_next_issued_at is distinct from v_wp.national_id_issued_at then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'national_id_issued_at');
    end if;
    if v_next_issued_place is distinct from v_wp.national_id_issued_place then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'national_id_issued_place');
    end if;

    update public.worker_profiles
       set identity_status = v_next_identity_status,
           national_id_kind = 'CCCD_12',
           national_id_normalized = v_hold.national_id_normalized,
           display_name = v_next_display_name,
           display_name_norm = v_next_display_name_norm,
           date_of_birth = v_next_dob,
           gender = v_next_gender,
           phone = v_next_phone,
           address = v_next_address,
           national_id_issued_at = v_next_issued_at,
           national_id_issued_place = v_next_issued_place,
           version = version + 1,
           updated_by_user_id = p_actor_app_user_id
     where worker_id = v_wp.worker_id
     returning * into v_wp;

    insert into public.worker_profile_revisions (
      worker_id,
      version,
      source_flow,
      actor_user_id,
      changed_fields,
      before_snapshot,
      after_snapshot,
      reason_id,
      reason_note
    ) values (
      v_wp.worker_id,
      v_wp.version,
      'RECONCILE_MERGE',
      p_actor_app_user_id,
      v_changed_fields,
      v_before_snapshot,
      pg_catalog.to_jsonb(v_wp),
      null,
      v_stored_note
    );

    v_canonical_worker_id := v_wp.worker_id;
    v_worker_code := v_wp.worker_code;
    v_created_profile := false;
  end if;

  perform pg_catalog.set_config('app.worker_identity_resolving_hold', '', true);

  -- Step 2: Attach historical legacy episodes without mutating version/updated_at
  --         and without retroactively re-evaluating cross-project transfers.
  foreach v_eid in array v_entry_ids loop
    v_before_guc_key := 'bi.worker_edit_history_before_' || pg_catalog.replace(v_eid::text, '-', '');
    v_had_before_guc := nullif(pg_catalog.current_setting(v_before_guc_key, true), '') is not null;

    perform pg_catalog.set_config('app.worker_identity_linking', 'true', true);
    perform pg_catalog.set_config('app.worker_identity_skip_transfer_eval', 'true', true);

    update public.direct_entries
       set worker_id = v_canonical_worker_id
     where entry_id = v_eid
       and worker_id is null;
    get diagnostics v_row_count = row_count;

    perform pg_catalog.set_config('app.worker_identity_linking', '', true);
    perform pg_catalog.set_config('app.worker_identity_skip_transfer_eval', '', true);
    if not v_had_before_guc then
      perform pg_catalog.set_config(v_before_guc_key, '', true);
    end if;

    if v_row_count > 0 then
      v_attached_entry_ids := pg_catalog.array_append(v_attached_entry_ids, v_eid);
      v_attached_count := v_attached_count + 1;
    end if;

    select e.employee_code
      into v_alias_code
      from public.direct_entries e
     where e.entry_id = v_eid;

    v_alias_code := nullif(pg_catalog.lower(pg_catalog.btrim(coalesce(v_alias_code, ''))), '');
    if v_alias_code is not null then
      insert into public.worker_code_aliases (
        alias_code,
        alias_kind,
        worker_id,
        entry_id,
        is_active
      ) values (
        v_alias_code,
        'LEGACY_ENTRY_CODE',
        v_canonical_worker_id,
        v_eid,
        true
      )
      on conflict (alias_code) do nothing;
      get diagnostics v_row_count = row_count;
      v_aliases_created_count := v_aliases_created_count + v_row_count;
    end if;

    perform public.worker_identity__internal_auto_link_worker_account_entry(v_eid);
  end loop;

  -- Step 3: Resolve hold ONLY after profile, episode links, aliases & auto-links succeed
  update public.worker_identity_review_holds
     set hold_status = 'RESOLVED',
         resolved_worker_id = v_canonical_worker_id,
         resolved_by_user_id = p_actor_app_user_id,
         resolved_at = now(),
         resolution_note = v_stored_note
   where hold_id = v_hold.hold_id
   returning * into v_hold;

  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref,
    scope_kind, outcome, reason_id, changed_fields
  ) values (
    v_auth_subject,
    p_actor_app_user_id,
    'worker_identity_reconcile_legacy_hold',
    'entry_admin',
    v_hold.hold_id::text,
    'all',
    'APPLIED',
    null,
    array['review_hold_reconciled', 'worker_profile_linked']
  );

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'hold_id', v_hold.hold_id,
    'hold_status', v_hold.hold_status,
    'hold_reason', v_hold.hold_reason,
    'resolution', 'RECONCILE_MERGE',
    'resolution_note', v_hold.resolution_note,
    'resolved_by_user_id', v_hold.resolved_by_user_id,
    'resolved_at', case
      when v_hold.resolved_at is not null
        then pg_catalog.to_char(v_hold.resolved_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      else null
    end,
    'worker_id', v_canonical_worker_id,
    'worker_code', v_worker_code,
    'created_profile', v_created_profile,
    'attached_entry_ids', pg_catalog.to_jsonb(v_attached_entry_ids),
    'attached_count', v_attached_count,
    'aliases_created_count', v_aliases_created_count
  );
end;
$function$;

revoke all on function public.worker_identity_reconcile_legacy_hold(
  uuid, uuid, uuid[], text, uuid, text, date, text, text, text, date, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_reconcile_legacy_hold(
  uuid, uuid, uuid[], text, uuid, text, date, text, text, text, date, text, text
) to service_role;

-- ---------------------------------------------------------------------------
-- 5. Guard on worker_identity_resolve_review_hold (exact 5-arg signature):
--    reject bare MERGED on legacy holds so merges MUST use reconcile_legacy_hold
-- ---------------------------------------------------------------------------
create or replace function public.worker_identity_resolve_review_hold(
  p_actor_app_user_id uuid,
  p_hold_id uuid,
  p_resolution text,
  p_note text default null,
  p_confirm_target_entry boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth_subject uuid;
  v_resolution text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_resolution, '')));
  v_note text := nullif(pg_catalog.btrim(coalesce(p_note, '')), '');
  v_stored_note text;
  v_today_vn date := public.direct_entry_authorization_date();
  v_peek record;
  v_lock_cccd text := null;
  v_canonical_worker_id uuid := null;
  v_hold public.worker_identity_review_holds%rowtype;
  v_is_transfer_hold boolean := false;
  v_target public.direct_entries%rowtype;
  v_has_target boolean := false;
  v_target_sub_state text := null;
  v_target_had_on boolean := false;
  v_active_cross_project_on_count integer := 0;
  v_target_confirmed boolean := false;
  v_before_guc_key text;
  v_had_before_guc boolean;
begin
  v_auth_subject := public.worker_identity__internal_assert_review_hold_ops(p_actor_app_user_id);

  if p_hold_id is null then
    raise exception 'REVIEW_HOLD_ID_REQUIRED' using errcode = '22023';
  end if;

  if v_resolution not in ('RESOLVED', 'CONFIRMED_TARGET', 'KEPT_PENDING', 'MERGED', 'DISMISSED') then
    raise exception 'REVIEW_HOLD_RESOLUTION_INVALID' using errcode = '22023';
  end if;

  if (v_resolution in ('KEPT_PENDING', 'DISMISSED') and coalesce(p_confirm_target_entry, false))
     or (v_resolution = 'CONFIRMED_TARGET' and not coalesce(p_confirm_target_entry, false)) then
    raise exception 'REVIEW_HOLD_RESOLUTION_INVALID' using errcode = '22023';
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

  -- Strict global lock order (#629) before locking hold & direct_entries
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

  -- Legacy conflict/missing-DOB merges must create/link a canonical profile atomically.
  if v_resolution = 'MERGED'
     and v_hold.hold_reason in ('LEGACY_IDENTITY_CONFLICT', 'LEGACY_MISSING_DOB') then
    raise exception 'REVIEW_HOLD_LEGACY_MERGE_REQUIRED' using errcode = '22023';
  end if;

  v_is_transfer_hold := v_hold.hold_reason in ('AMBIGUOUS_MULTI_SOURCE_TRANSFER', 'SOURCE_ENTRY_VOIDED');

  if v_hold.target_entry_id is not null then
    select e.*
      into v_target
      from public.direct_entries e
     where e.entry_id = v_hold.target_entry_id;
    v_has_target := found;
  end if;

  v_stored_note := case
    when v_note is not null then '[' || v_resolution || '] ' || v_note
    else '[' || v_resolution || ']'
  end;

  -- KEPT_PENDING: record note & audit while keeping hold strictly OPEN in the active queue.
  if v_resolution = 'KEPT_PENDING' then
    update public.worker_identity_review_holds
       set hold_status = 'OPEN',
           resolved_by_user_id = null,
           resolved_at = null,
           resolution_note = v_stored_note,
           updated_at = now()
     where hold_id = v_hold.hold_id
     returning * into v_hold;

    insert into public.direct_entry_audit_events (
      auth_subject, app_user_id, action, capability, resource_ref,
      scope_kind, outcome, reason_id, changed_fields
    ) values (
      v_auth_subject,
      p_actor_app_user_id,
      'worker_identity_resolve_review_hold',
      'entry_admin',
      v_hold.hold_id::text,
      'all',
      'APPLIED',
      null,
      array['review_hold_kept_pending']
    );

    return pg_catalog.jsonb_build_object(
      'ok', true,
      'hold_id', v_hold.hold_id,
      'hold_status', v_hold.hold_status,
      'hold_reason', v_hold.hold_reason,
      'resolution', v_resolution,
      'resolution_note', v_hold.resolution_note,
      'resolved_by_user_id', null,
      'resolved_at', null,
      'target_entry_id', v_hold.target_entry_id,
      'target_entry_confirmed', false,
      'target_intake_confirmation_status', case when v_has_target then v_target.intake_confirmation_status else null end,
      'target_intake_confirmed_at', case
        when v_has_target and v_target.intake_confirmed_at is not null
          then pg_catalog.to_char(v_target.intake_confirmed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
        else null
      end
    );
  end if;

  -- Fail-closed checks BEFORE mutating hold_status to RESOLVED
  if coalesce(p_confirm_target_entry, false) then
    if not v_is_transfer_hold or not v_has_target then
      raise exception 'REVIEW_HOLD_RESOLUTION_INVALID' using errcode = '22023';
    end if;

    v_active_cross_project_on_count := public.worker_identity__internal_count_active_cross_project_on(
      coalesce(v_canonical_worker_id, v_target.worker_id),
      v_target.entry_id,
      v_target.project_id,
      v_today_vn
    );

    if v_active_cross_project_on_count > 0 then
      raise exception 'REVIEW_HOLD_SOURCE_STILL_ACTIVE' using errcode = 'PT409';
    end if;

    if v_target.deleted_at is not null
       or v_target.voided_at is not null
       or v_target.intake_confirmation_status <> 'PENDING'
       or v_target.first_work_date > v_today_vn then
      raise exception 'REVIEW_HOLD_TRANSFER_UNRESOLVED' using errcode = 'PT409';
    end if;

    select s.state
      into v_target_sub_state
      from public.direct_entry_submissions s
     where s.submission_id = v_target.submission_id;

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

    if v_target_sub_state is distinct from 'SUBMITTED' or not v_target_had_on then
      raise exception 'REVIEW_HOLD_TRANSFER_UNRESOLVED' using errcode = 'PT409';
    end if;

    v_before_guc_key := 'bi.worker_edit_history_before_' || pg_catalog.replace(v_target.entry_id::text, '-', '');
    v_had_before_guc := nullif(pg_catalog.current_setting(v_before_guc_key, true), '') is not null;

    perform pg_catalog.set_config('app.worker_identity_transfer_sync', 'true', true);
    update public.direct_entries
       set intake_confirmation_status = 'CONFIRMED',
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
           resolution_reason = 'HOLD_RESOLVED_CONFIRMED'
     where n.target_entry_id = v_target.entry_id
       and n.resolved_at is null;

    v_target_confirmed := true;
  elsif v_is_transfer_hold
        and v_has_target
        and v_target.deleted_at is null
        and v_target.voided_at is null
        and v_target.intake_confirmation_status = 'PENDING'
        and v_target.transfer_source_entry_id is null then
    raise exception 'REVIEW_HOLD_TRANSFER_UNRESOLVED' using errcode = 'PT409';
  end if;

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
    'worker_identity_resolve_review_hold',
    'entry_admin',
    v_hold.hold_id::text,
    'all',
    'APPLIED',
    null,
    case when v_target_confirmed
      then array['review_hold_resolved', 'intake_confirmation_confirmed']
      else array['review_hold_resolved']
    end
  );

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'hold_id', v_hold.hold_id,
    'hold_status', v_hold.hold_status,
    'hold_reason', v_hold.hold_reason,
    'resolution', v_resolution,
    'resolution_note', v_hold.resolution_note,
    'resolved_by_user_id', v_hold.resolved_by_user_id,
    'resolved_at', case
      when v_hold.resolved_at is not null
        then pg_catalog.to_char(v_hold.resolved_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      else null
    end,
    'target_entry_id', v_hold.target_entry_id,
    'target_entry_confirmed', v_target_confirmed,
    'target_intake_confirmation_status', case when v_has_target then v_target.intake_confirmation_status else null end,
    'target_intake_confirmed_at', case
      when v_has_target and v_target.intake_confirmed_at is not null
        then pg_catalog.to_char(v_target.intake_confirmed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      else null
    end
  );
end;
$function$;

revoke all on function public.worker_identity_resolve_review_hold(uuid, uuid, text, text, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_resolve_review_hold(uuid, uuid, text, text, boolean)
  to service_role;

-- ---------------------------------------------------------------------------
-- 6. Fix Transfer Hold Edge Case in worker_identity_assign_review_hold_source
--    (exact 4-arg signature): block picking an OFF source while another
--    cross-project ON source is still active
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
-- 7. Search Profiles v2: Accent-Insensitive Vietnamese Token Search,
--    Pre-Pagination Zero-Episode Filter, and Active / Off Episode Counts
-- ---------------------------------------------------------------------------
create or replace function public.worker_identity_search_profiles_v2(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_query text default null,
  p_national_id text default null,
  p_code text default null,
  p_page_size integer default 20,
  p_offset integer default 0,
  p_only_unattached boolean default false,
  p_authorization_date date default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_page_size integer := coalesce(p_page_size, 20);
  v_offset integer := coalesce(p_offset, 0);
  v_only_unattached boolean := coalesce(p_only_unattached, false);
  v_today_vn date := coalesce(p_authorization_date, public.direct_entry_authorization_date());
  v_query text := nullif(pg_catalog.btrim(coalesce(p_query, '')), '');
  v_raw_nid text := nullif(pg_catalog.btrim(coalesce(p_national_id, '')), '');
  v_raw_code text := nullif(pg_catalog.btrim(coalesce(p_code, '')), '');
  v_query_digits text := null;
  v_can_intake boolean := false;
  v_filter_cccd text := null;
  v_filter_nid_kind text := null;
  v_filter_code_mode boolean := false;
  v_code_resolved jsonb := null;
  v_filter_code_worker_id uuid := null;
  v_matched_entry_id uuid := null;
  v_filter_name_folded text := null;
  v_filter_name_tokens text[] := null;
  v_matched_via text := 'LIST';
  v_total integer := 0;
  v_items jsonb := '[]'::jsonb;
begin
  if not public.worker_identity__internal_can_view_any(p_auth_subject, p_app_user_id) then
    raise exception 'WORKER_IDENTITY_ACCESS_DENIED' using errcode = '42501';
  end if;

  if v_page_size < 1 or v_page_size > 50 or v_offset < 0 or v_offset > 5000 then
    raise exception 'WORKER_SEARCH_PAGE_INVALID' using errcode = '22023';
  end if;

  if (v_query is not null and (pg_catalog.char_length(v_query) > 200 or v_query ~ '[[:cntrl:]]'))
     or (v_raw_nid is not null and (pg_catalog.char_length(v_raw_nid) > 64 or v_raw_nid ~ '[[:cntrl:]]'))
     or (v_raw_code is not null and (pg_catalog.char_length(v_raw_code) > 64 or v_raw_code ~ '[[:cntrl:]]')) then
    raise exception 'WORKER_SEARCH_QUERY_INVALID' using errcode = '22023';
  end if;

  v_can_intake := public.worker_identity__internal_can_intake(p_auth_subject, p_app_user_id);

  if v_raw_nid is not null then
    v_filter_cccd := public.worker_identity_normalize_cccd_12(v_raw_nid);
    if v_filter_cccd is null then
      raise exception 'WORKER_NATIONAL_ID_INVALID' using errcode = '22023';
    end if;
    v_filter_nid_kind := 'CCCD_12';
    v_matched_via := 'CCCD';
  end if;

  if v_raw_code is not null then
    v_filter_code_mode := true;
    v_code_resolved := public.worker_identity_resolve_code(v_raw_code);
    if coalesce((v_code_resolved->>'found')::boolean, false)
       and nullif(v_code_resolved->>'worker_id', '') is not null then
      v_filter_code_worker_id := (v_code_resolved->>'worker_id')::uuid;
      v_matched_entry_id := nullif(v_code_resolved->>'entry_id', '')::uuid;
    end if;
    v_matched_via := 'CODE';
  end if;

  if v_query is not null then
    v_query_digits := pg_catalog.regexp_replace(v_query, '[\s\-]+', '', 'g');
    if not v_filter_code_mode and (v_query ~* '^NLD-[0-9]{7,}$' or v_query ~* '^hrp-[0-9]{4}-[0-9]{6}$') then
      v_filter_code_mode := true;
      v_code_resolved := public.worker_identity_resolve_code(v_query);
      if coalesce((v_code_resolved->>'found')::boolean, false)
         and nullif(v_code_resolved->>'worker_id', '') is not null then
        v_filter_code_worker_id := (v_code_resolved->>'worker_id')::uuid;
        v_matched_entry_id := nullif(v_code_resolved->>'entry_id', '')::uuid;
      end if;
      v_matched_via := 'CODE';
    elsif v_filter_cccd is null and public.worker_identity_normalize_cccd_12(v_query) is not null then
      v_filter_cccd := public.worker_identity_normalize_cccd_12(v_query);
      v_filter_nid_kind := 'CCCD_12';
      v_matched_via := 'CCCD';
    elsif v_filter_cccd is null
          and v_query_digits ~ '^[0-9]{9}$'
          and v_query_digits <> '000000000' then
      v_filter_cccd := v_query_digits;
      v_filter_nid_kind := 'CMND_9';
      v_matched_via := 'CCCD';
    else
      v_filter_name_folded := nullif(public.worker_identity_fold_vietnamese(v_query), '');
      v_filter_name_tokens := case
        when v_filter_name_folded is not null
          then pg_catalog.regexp_split_to_array(v_filter_name_folded, '\s+')
        else array[pg_catalog.lower(v_query)]
      end;
      if v_matched_via = 'LIST' then
        v_matched_via := 'NAME';
      end if;
    end if;
  end if;

  if v_filter_code_mode and v_filter_code_worker_id is null then
    return pg_catalog.jsonb_build_object(
      'items', '[]'::jsonb,
      'total', 0,
      'page_size', v_page_size,
      'offset', v_offset
    );
  end if;

  with matched as (
    select wp.*
      from public.worker_profiles wp
     where wp.merged_into_worker_id is null
       and (
         v_filter_cccd is null
         or (wp.national_id_kind = v_filter_nid_kind and wp.national_id_normalized = v_filter_cccd)
       )
       and (v_filter_code_worker_id is null or wp.worker_id = v_filter_code_worker_id)
       and (
         v_filter_name_tokens is null
         or not exists (
           select 1
             from pg_catalog.unnest(v_filter_name_tokens) as tok(token)
            where tok.token <> ''
              and pg_catalog.strpos(public.worker_identity_fold_vietnamese(wp.display_name), tok.token) = 0
         )
       )
       and (
         not v_only_unattached
         or not exists (
           select 1
             from public.direct_entries e
            where e.worker_id = wp.worker_id
              and e.deleted_at is null
              and e.voided_at is null
         )
       )
       and public.worker_identity__internal_can_view_profile(p_auth_subject, p_app_user_id, wp.worker_id)
  ),
  counted as (
    select count(*)::integer as total from matched
  ),
  paged as (
    select m.*
      from matched m
     order by m.updated_at desc, m.worker_id desc
     limit v_page_size
    offset v_offset
  )
  select (select total from counted),
         coalesce(
           (
             select pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'worker_id', p.worker_id,
                        'worker_code', p.worker_code,
                        'identity_status', p.identity_status,
                        'display_name', p.display_name,
                        'date_of_birth', case when p.date_of_birth is null then null else pg_catalog.to_char(p.date_of_birth, 'YYYY-MM-DD') end,
                        'gender', p.gender,
                        'phone', case when v_can_intake then p.phone else null end,
                        'address', case when v_can_intake then p.address else null end,
                        'national_id_kind', p.national_id_kind,
                        'national_id_masked', public.worker_identity__internal_mask_cccd(p.national_id_normalized),
                        'national_id', case when v_can_intake then p.national_id_normalized else null end,
                        'cccd_ref', case when p.national_id_kind = 'CCCD_12' then public.worker_identity__internal_cccd_ref(p.national_id_normalized) else null end,
                        'version', p.version,
                        'cccd_locked', public.worker_identity__internal_profile_cccd_locked(p.worker_id),
                        'episode_count', coalesce(ep.episode_count, 0),
                        'active_episode_count', coalesce(ep.active_episode_count, 0),
                        'off_episode_count', coalesce(ep.off_episode_count, 0),
                        'matched_via', v_matched_via,
                        'matched_entry_id', case when v_matched_via = 'CODE' then v_matched_entry_id else null end,
                        'created_at', p.created_at,
                        'updated_at', p.updated_at
                      )
                      order by p.updated_at desc, p.worker_id desc
                    )
               from paged p
               left join lateral (
                 select count(*)::integer as episode_count,
                        count(*) filter (where est.latest_status = 'ON')::integer as active_episode_count,
                        count(*) filter (where est.latest_status = 'OFF')::integer as off_episode_count
                   from public.direct_entries e
                   left join lateral (
                     select coalesce((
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
                     ), 'UNCONFIRMED') as latest_status
                   ) est on true
                  where e.worker_id = p.worker_id
                    and e.deleted_at is null
                    and e.voided_at is null
               ) ep on true
           ),
           '[]'::jsonb
         )
    into v_total, v_items;

  return pg_catalog.jsonb_build_object(
    'items', v_items,
    'total', coalesce(v_total, 0),
    'page_size', v_page_size,
    'offset', v_offset
  );
end;
$function$;

revoke all on function public.worker_identity_search_profiles_v2(
  uuid, uuid, text, text, text, integer, integer, boolean, date
) from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_search_profiles_v2(
  uuid, uuid, text, text, text, integer, integer, boolean, date
) to service_role;

-- ---------------------------------------------------------------------------
-- 8. Part D: Owner Alignment & Fail-Closed SECURITY DEFINER / ACL Postcheck
-- ---------------------------------------------------------------------------
do $align_and_verify_worker_identity_uat_hotfix$
declare
  v_service_rpcs text[] := array[
    'public.worker_identity_list_review_holds_paged(uuid, text, integer, integer)',
    'public.worker_identity_reconcile_legacy_hold(uuid, uuid, uuid[], text, uuid, text, date, text, text, text, date, text, text)',
    'public.worker_identity_resolve_review_hold(uuid, uuid, text, text, boolean)',
    'public.worker_identity_assign_review_hold_source(uuid, uuid, uuid, text)',
    'public.worker_identity_search_profiles_v2(uuid, uuid, text, text, text, integer, integer, boolean, date)'
  ];
  v_internal_secdef_fns text[] := array[
    'public.worker_identity__trg_direct_entry_transfer()'
  ];
  v_immutable_helpers text[] := array[
    'public.worker_identity_fold_vietnamese(text)'
  ];
  v_unique_fn_names text[] := array[
    'worker_identity_fold_vietnamese',
    'worker_identity_list_review_holds_paged',
    'worker_identity_reconcile_legacy_hold',
    'worker_identity_resolve_review_hold',
    'worker_identity_assign_review_hold_source',
    'worker_identity_search_profiles_v2',
    'worker_identity__trg_direct_entry_transfer'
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
    raise exception 'Worker Identity UAT hotfix postcheck failed: base owner missing or lacks BYPASSRLS'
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
      raise exception 'Worker Identity UAT hotfix postcheck failed: expected exactly 1 overload for %, got %', v_fn_name, v_overload_count
        using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_service_rpcs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Worker Identity UAT hotfix postcheck failed: missing service RPC %', v_sig using errcode = '55000';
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
      raise exception 'Worker Identity UAT hotfix postcheck failed: definer/search_path/BYPASSRLS invalid on %', v_sig using errcode = '55000';
    end if;

    if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'Worker Identity UAT hotfix postcheck failed: RPC ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_internal_secdef_fns loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Worker Identity UAT hotfix postcheck failed: missing internal fn %', v_sig using errcode = '55000';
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
      raise exception 'Worker Identity UAT hotfix postcheck failed: internal definer/search_path/BYPASSRLS invalid on %', v_sig using errcode = '55000';
    end if;

    if pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE') then
      raise exception 'Worker Identity UAT hotfix postcheck failed: internal ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_immutable_helpers loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Worker Identity UAT hotfix postcheck failed: missing helper %', v_sig using errcode = '55000';
    end if;
    select p.proowner into v_proc_owner from pg_catalog.pg_proc p where p.oid = v_oid;
    if v_can_set_owner and v_proc_owner is distinct from v_base_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_base_owner);
    end if;
    execute pg_catalog.format('revoke all on function %s from public, anon, authenticated, service_role', v_sig);
    execute pg_catalog.format('grant execute on function %s to service_role', v_sig);

    select p.provolatile, p.proconfig
      into v_rec
      from pg_catalog.pg_proc p
     where p.oid = v_oid;

    if v_rec.provolatile <> 'i'
       or not ('search_path=pg_catalog' = any(coalesce(v_rec.proconfig, array[]::text[]))) then
      raise exception 'Worker Identity UAT hotfix postcheck failed: helper volatility/search_path invalid on %', v_sig using errcode = '55000';
    end if;

    if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'Worker Identity UAT hotfix postcheck failed: helper ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;
end
$align_and_verify_worker_identity_uat_hotfix$;

commit;

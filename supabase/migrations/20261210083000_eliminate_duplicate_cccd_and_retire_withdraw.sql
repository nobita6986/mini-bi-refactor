-- Eliminate same-project, same-first_work_date duplicate CCCD clusters on SUBMITTED
-- direct_entries, lock mobile compatibility field "can_self_withdraw" to false,
-- clean direct_entry_transition_submission_apply, and retire duplicate CCCD report /
-- self-withdraw / submission-preflight RPCs.
--
-- Scope & Invariants:
--   A. Idempotent historical duplicate cluster cleanup keyed strictly on
--      (canonical_national_id, project_id, first_work_date) for SUBMITTED,
--      non-deleted, non-voided entries. Multi-episode workers across different
--      project_id or different first_work_date are NEVER voided or merged.
--      Fails closed (PT409) if any loser carries active/non-omitted rows in
--      worker_attendance_events, worker_account_entry_links, salary_advance_requests,
--      or direct_entry_payments.
--   B. Mobile compatibility lock (#614): direct_entry_list_workers_search,
--      worker_identity_list_workers_filtered, worker_identity_get_worker_directory_by_entry,
--      and direct_entry_read_projection preserve exact signatures, ACLs, and JSON keys
--      while emitting constant 'can_self_withdraw', false without duplicate scans.
--   C. Clean direct_entry_transition_submission_apply (exact 8-param signature, 0 grants)
--      by removing direct_entry_submission_duplicate_cccd_state acknowledgement check,
--      while preserving 100% of worker_identity linking and duplicate-episode guard;
--      drop the 5 retired functions (6 signatures) with RESTRICT.
--   D. Postcheck verifying 0 remaining active duplicate clusters, all 6 retired
--      signatures absent from pg_proc, and strict owner/SECURITY DEFINER/ACL invariants.

begin;

-- ---------------------------------------------------------------------------
-- A. Idempotent Historical Cleanup of Same-(CCCD, project_id, first_work_date)
--    Duplicate Clusters on SUBMITTED Entries
-- ---------------------------------------------------------------------------
do $cleanup$
declare
  v_cluster record;
  v_entry record;
  v_loser record;
  v_transfer_target record;
  v_actor_app_user_id uuid := null;
  v_actor_auth_subject uuid := null;
  v_reason_id uuid := null;
  v_reason_text constant text := 'Tự động rút trùng CCCD lịch sử (cleanup 20261210083000)';
  v_has_crm boolean := pg_catalog.to_regclass('public.crm_conversions') is not null;
  v_has_crm_entry_id boolean := false;
  v_has_crm_candidate_entry_id boolean := false;
  v_crm_ctid tid;
  v_crm_refs bigint;
  v_total_child_refs bigint;
  v_best_child_refs bigint;
  v_best_status_rank integer;
  v_best_conf_rank integer;
  v_best_worker_rank integer;
  v_best_created_at timestamptz;
  v_winner_entry_id uuid;
  v_cluster_entry_ids uuid[];
  v_has_loser_conflict boolean;
  v_before_guc_key text;
  v_had_before_guc boolean;
begin
  if v_has_crm then
    select exists (
             select 1
               from information_schema.columns
              where table_schema = 'public'
                and table_name = 'crm_conversions'
                and column_name = 'entry_id'
           ),
           exists (
             select 1
               from information_schema.columns
              where table_schema = 'public'
                and table_name = 'crm_conversions'
                and column_name = 'candidate_entry_id'
           )
      into v_has_crm_entry_id, v_has_crm_candidate_entry_id;
  end if;

  for v_cluster in
    select public.direct_entry_canonical_national_id(e.worker_details->'national_id'->>'value') as canonical_cccd,
           e.project_id,
           e.first_work_date,
           pg_catalog.array_agg(e.entry_id order by e.entry_id asc) as entry_ids
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
     where s.state = 'SUBMITTED'
       and e.deleted_at is null
       and e.voided_at is null
       and e.worker_details->'national_id'->>'state' = 'provided'
       and public.direct_entry_canonical_national_id(e.worker_details->'national_id'->>'value') is not null
     group by 1, 2, 3
    having count(*) > 1
     order by public.direct_entry_canonical_national_id(e.worker_details->'national_id'->>'value') collate "C" asc,
              e.project_id collate "C" asc,
              e.first_work_date asc
  loop
    if v_actor_app_user_id is null then
      select u.app_user_id, u.auth_subject
        into v_actor_app_user_id, v_actor_auth_subject
        from public.direct_entry_app_users u
       where u.enabled
         and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
       order by u.authz_managed desc, u.created_at asc, u.app_user_id asc
       limit 1;

      if v_actor_app_user_id is null then
        select u.app_user_id, u.auth_subject
          into v_actor_app_user_id, v_actor_auth_subject
          from public.direct_entry_app_users u
         where not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
         order by u.created_at asc, u.app_user_id asc
         limit 1;
      end if;

      if v_actor_app_user_id is null then
        select u.app_user_id, u.auth_subject
          into v_actor_app_user_id, v_actor_auth_subject
          from public.direct_entry_app_users u
         order by u.created_at asc, u.app_user_id asc
         limit 1;
      end if;

      if v_actor_app_user_id is null or v_actor_auth_subject is null then
        raise exception 'no internal app user available for historical duplicate CCCD cleanup'
          using errcode = 'PT409';
      end if;

      select r.reason_id
        into v_reason_id
        from public.direct_entry_restricted_reasons r
       where r.actor_user_id = v_actor_app_user_id
         and r.reason_text = v_reason_text
       order by r.created_at desc, r.reason_id desc
       limit 1;

      if v_reason_id is null then
        v_reason_id := public.direct_entry_reason(v_actor_app_user_id, v_reason_text);
      end if;
    end if;

    v_winner_entry_id := null;
    v_best_child_refs := -1;
    v_best_status_rank := -1;
    v_best_conf_rank := -1;
    v_best_worker_rank := -1;
    v_best_created_at := null;
    v_cluster_entry_ids := '{}'::uuid[];

    for v_entry in
      select e.entry_id,
             e.created_at,
             (
               (select count(*)::bigint from public.worker_attendance_events wae where wae.entry_id = e.entry_id)
               + (select count(*)::bigint from public.worker_account_entry_links wael where wael.entry_id = e.entry_id and wael.link_state <> 'REVOKED')
               + (select count(*)::bigint from public.salary_advance_requests sar where sar.worker_entry_id = e.entry_id)
               + (select count(*)::bigint from public.direct_entry_payments dep where dep.entry_id = e.entry_id and dep.state <> 'omitted')
               + (select count(*)::bigint from public.direct_entries tr where tr.transfer_source_entry_id = e.entry_id and tr.deleted_at is null and tr.voided_at is null)
             ) as base_child_refs,
             coalesce((
               select case st.status
                        when 'ON' then 3
                        when 'OFF' then 2
                        when 'UNCONFIRMED' then 1
                        else 0
                      end
                 from public.direct_entry_employment_status_events st
                where st.entry_id = e.entry_id
                order by st.version desc
                limit 1
             ), 0) as status_rank,
             case when coalesce(e.intake_confirmation_status, 'CONFIRMED') = 'CONFIRMED' then 1 else 0 end as conf_rank,
             case when e.worker_id is not null then 1 else 0 end as worker_rank
        from public.direct_entries e
        join public.direct_entry_submissions s
          on s.submission_id = e.submission_id
       where e.entry_id = any(v_cluster.entry_ids)
         and s.state = 'SUBMITTED'
         and e.deleted_at is null
         and e.voided_at is null
       order by e.entry_id asc
       for update of e
    loop
      v_crm_refs := 0;
      if v_has_crm and (v_has_crm_entry_id or v_has_crm_candidate_entry_id) then
        if v_has_crm_entry_id and v_has_crm_candidate_entry_id then
          execute 'select count(*)::bigint from public.crm_conversions where entry_id = $1 or candidate_entry_id = $1'
            into v_crm_refs
            using v_entry.entry_id;
        elsif v_has_crm_entry_id then
          execute 'select count(*)::bigint from public.crm_conversions where entry_id = $1'
            into v_crm_refs
            using v_entry.entry_id;
        else
          execute 'select count(*)::bigint from public.crm_conversions where candidate_entry_id = $1'
            into v_crm_refs
            using v_entry.entry_id;
        end if;
      end if;

      v_total_child_refs := v_entry.base_child_refs + coalesce(v_crm_refs, 0);
      v_cluster_entry_ids := v_cluster_entry_ids || v_entry.entry_id;

      if v_winner_entry_id is null
         or v_total_child_refs > v_best_child_refs
         or (v_total_child_refs = v_best_child_refs and v_entry.status_rank > v_best_status_rank)
         or (v_total_child_refs = v_best_child_refs and v_entry.status_rank = v_best_status_rank and v_entry.conf_rank > v_best_conf_rank)
         or (v_total_child_refs = v_best_child_refs and v_entry.status_rank = v_best_status_rank and v_entry.conf_rank = v_best_conf_rank and v_entry.worker_rank > v_best_worker_rank)
         or (v_total_child_refs = v_best_child_refs and v_entry.status_rank = v_best_status_rank and v_entry.conf_rank = v_best_conf_rank and v_entry.worker_rank = v_best_worker_rank and v_entry.created_at < v_best_created_at)
         or (v_total_child_refs = v_best_child_refs and v_entry.status_rank = v_best_status_rank and v_entry.conf_rank = v_best_conf_rank and v_entry.worker_rank = v_best_worker_rank and v_entry.created_at = v_best_created_at and v_entry.entry_id < v_winner_entry_id) then
        v_winner_entry_id := v_entry.entry_id;
        v_best_child_refs := v_total_child_refs;
        v_best_status_rank := v_entry.status_rank;
        v_best_conf_rank := v_entry.conf_rank;
        v_best_worker_rank := v_entry.worker_rank;
        v_best_created_at := v_entry.created_at;
      end if;
    end loop;

    if coalesce(pg_catalog.array_length(v_cluster_entry_ids, 1), 0) < 2 or v_winner_entry_id is null then
      continue;
    end if;

    for v_loser in
      select e.entry_id, e.version
        from public.direct_entries e
       where e.entry_id = any(v_cluster_entry_ids)
         and e.entry_id <> v_winner_entry_id
         and e.deleted_at is null
         and e.voided_at is null
       order by e.entry_id asc
    loop
      select (
        exists (select 1 from public.worker_attendance_events wae where wae.entry_id = v_loser.entry_id)
        or exists (select 1 from public.worker_account_entry_links wael where wael.entry_id = v_loser.entry_id and wael.link_state <> 'REVOKED')
        or exists (select 1 from public.salary_advance_requests sar where sar.worker_entry_id = v_loser.entry_id)
        or exists (select 1 from public.direct_entry_payments dep where dep.entry_id = v_loser.entry_id and dep.state <> 'omitted')
      ) into v_has_loser_conflict;

      if coalesce(v_has_loser_conflict, false) then
        raise exception 'historical duplicate CCCD cluster (project %, first_work_date %) has conflicting financial or operational child rows on loser entry % (winner %)',
          v_cluster.project_id, v_cluster.first_work_date, v_loser.entry_id, v_winner_entry_id
          using errcode = 'PT409';
      end if;

      for v_transfer_target in
        select t.entry_id
          from public.direct_entries t
         where t.transfer_source_entry_id = v_loser.entry_id
         order by t.entry_id asc
         for update of t
      loop
        v_before_guc_key := 'bi.worker_edit_history_before_' || pg_catalog.replace(v_transfer_target.entry_id::text, '-', '');
        v_had_before_guc := nullif(pg_catalog.current_setting(v_before_guc_key, true), '') is not null;

        perform pg_catalog.set_config('app.worker_identity_transfer_sync', 'true', true);
        if v_transfer_target.entry_id <> v_winner_entry_id then
          update public.direct_entries
             set transfer_source_entry_id = v_winner_entry_id
           where entry_id = v_transfer_target.entry_id;
        else
          update public.direct_entries
             set transfer_source_entry_id = null
           where entry_id = v_transfer_target.entry_id;
        end if;
        perform pg_catalog.set_config('app.worker_identity_transfer_sync', '', true);

        if not v_had_before_guc then
          perform pg_catalog.set_config(v_before_guc_key, '', true);
        end if;
      end loop;

      if v_has_crm and v_has_crm_entry_id then
        for v_crm_ctid in
          execute 'select ctid from public.crm_conversions where entry_id = $1 order by ctid'
            using v_loser.entry_id
        loop
          begin
            execute 'update public.crm_conversions set entry_id = $1 where ctid = $2'
              using v_winner_entry_id, v_crm_ctid;
          exception when unique_violation then
            null;
          end;
        end loop;
      end if;

      if v_has_crm and v_has_crm_candidate_entry_id then
        for v_crm_ctid in
          execute 'select ctid from public.crm_conversions where candidate_entry_id = $1 order by ctid'
            using v_loser.entry_id
        loop
          begin
            execute 'update public.crm_conversions set candidate_entry_id = $1 where ctid = $2'
              using v_winner_entry_id, v_crm_ctid;
          exception when unique_violation then
            null;
          end;
        end loop;
      end if;

      perform public.direct_entry__internal_apply_entry_void(
        v_actor_auth_subject,
        v_actor_app_user_id,
        v_loser.entry_id,
        v_loser.version,
        v_reason_id,
        'historical_duplicate_cccd_cleanup',
        null,
        'all',
        null
      );
    end loop;
  end loop;
end
$cleanup$;

-- ---------------------------------------------------------------------------
-- B. Mobile Compatibility Lock (#614): constant "can_self_withdraw": false
-- ---------------------------------------------------------------------------

-- B1. direct_entry_read_projection (exact 3-arg signature, service_role only)
create or replace function public.direct_entry_read_projection(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_entry_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_authz_managed boolean := false;
  v_entry public.direct_entries%rowtype;
  v_sub_state text;
  v_worker_code text := null;
  v_scope text;
  v_result jsonb;
  v_pii boolean;
  v_payment boolean;
  v_documents boolean;
begin
  select * into v_entry from public.direct_entries
   where entry_id = p_entry_id and deleted_at is null;
  if not found then
    raise exception 'entry not found' using errcode = 'P0002';
  end if;
  v_scope := public.direct_entry_resolve_submission_read_scope(
    p_auth_subject, p_app_user_id, v_entry.entry_id
  );
  if v_scope is null then
    v_scope := public.direct_entry_assert_entry_access(
      p_auth_subject, p_app_user_id, 'entry_privileged_edit',
      v_entry.created_by_user_id, v_entry.team_id, v_entry.first_work_date
    );
  end if;
  if v_scope is null then
    raise exception 'entry scope/capability denied' using errcode = '42501';
  end if;

  select coalesce(u.authz_managed, false)
    into v_authz_managed
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id;

  select s.state
    into v_sub_state
    from public.direct_entry_submissions s
   where s.submission_id = v_entry.submission_id;

  if v_entry.worker_id is not null then
    select wp.worker_code
      into v_worker_code
      from public.worker_profiles wp
     where wp.worker_id = v_entry.worker_id;
  end if;

  v_pii := true;
  v_payment := true;
  if coalesce(v_authz_managed, false) then
    v_documents :=
      public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'document_view', 'ALL', null)
      or (
        public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'document_view', 'OWN', null)
        and (
          v_entry.created_by_user_id = p_app_user_id
          or v_scope in ('project', 'team', 'team_review', 'recruited')
        )
      )
      or (
        v_entry.team_id is not null
        and public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'document_view', 'CONTEXT_TEAM', v_entry.team_id::text)
      )
      or (
        v_scope = 'project'
        and public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'document_view', 'CONTEXT_PROJECT', v_entry.project_id)
      )
      or (
        v_entry.created_by_user_id = p_app_user_id
        and v_scope = 'project'
        and v_sub_state = 'DRAFT'
      );
  else
    v_documents := false;
  end if;

  if v_scope = 'project' and v_sub_state = 'SUBMITTED' then
    v_pii := true;
    v_payment := true;
  end if;

  v_result := jsonb_build_object(
    'created_at', pg_catalog.to_char(v_entry.created_at at time zone 'UTC', 'YYYY-MM-DD')
      || 'T' || pg_catalog.to_char(v_entry.created_at at time zone 'UTC', 'HH24:MI:SS.US') || 'Z',
    'created_by', (
      select jsonb_build_object(
        'display_name', coalesce(
          recruiter.display_name,
          nullif(creator.display_name, login.login_id)
        ),
        'login_id', login.login_id
      )
        from public.direct_entry_app_users creator
        left join auth.users auth_user on auth_user.id = creator.auth_subject
        cross join lateral (
          select lower(nullif(split_part(to_jsonb(auth_user)->>'email', pg_catalog.chr(64), 1), '')) as login_id
        ) login
        left join lateral (
          select r.display_name
            from public.direct_entry_app_user_recruiter_links l
            join public.recruiters r on r.recruiter_id = l.recruiter_id
           where l.app_user_id = creator.app_user_id
             and l.verified
             and l.is_current
           order by l.valid_from desc, l.link_id desc
           limit 1
        ) recruiter on true
       where creator.app_user_id = v_entry.created_by_user_id
    ),
    'entry_id', v_entry.entry_id, 'submission_id', v_entry.submission_id,
    'project_id', v_entry.project_id, 'first_work_date', v_entry.first_work_date,
    'employee_code', v_entry.employee_code,
    'worker_id', v_entry.worker_id,
    'worker_code', v_worker_code,
    'intake_confirmation_status', v_entry.intake_confirmation_status,
    'intake_confirmed_at', case
      when v_entry.intake_confirmed_at is not null
        then pg_catalog.to_char(v_entry.intake_confirmed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      else null
    end,
    'transfer_source_entry_id', v_entry.transfer_source_entry_id,
    'can_self_withdraw', false,
    'worker_details', case when v_pii then v_entry.worker_details else jsonb_build_object(
      'display_name', jsonb_build_object('present', v_entry.worker_details ? 'display_name'),
      'gender', jsonb_build_object('state', v_entry.worker_details->'gender'->>'state'),
      'date_of_birth', jsonb_build_object('state', v_entry.worker_details->'date_of_birth'->>'state'),
      'national_id', jsonb_build_object('state', v_entry.worker_details->'national_id'->>'state'),
      'national_id_issued_at', jsonb_build_object(
        'state', v_entry.worker_details->'national_id_issued_at'->>'state'
      ),
      'national_id_issued_place', jsonb_build_object(
        'state', v_entry.worker_details->'national_id_issued_place'->>'state'
      ),
      'address', jsonb_build_object('state', v_entry.worker_details->'address'->>'state'),
      'phone', jsonb_build_object('state', v_entry.worker_details->'phone'->>'state')
    ) end,
    'general_note', case when v_entry.general_note is null then null
      when v_pii then to_jsonb(v_entry.general_note)
      else jsonb_build_object('present', true) end,
    'recruiter_id', v_entry.recruiter_id, 'team_id', v_entry.team_id,
    'provider_type', v_entry.provider_type,
    'collaborator_id', v_entry.collaborator_id,
    'collaborator_display_name', (select c.display_name from public.collaborators c where c.collaborator_id = v_entry.collaborator_id),
    'labor_type', v_entry.labor_type,
    'labor_type_display', (select lt.display_name from public.direct_entry_labor_types lt
      where lt.labor_type_key = v_entry.labor_type),
    'cccd_locked', public.worker_account__internal_entry_cccd_locked(p_entry_id),
    'version', v_entry.version, 'scope_kind', v_scope,
    'payment', (
      select case when v_payment then jsonb_build_object(
        'state', p.state, 'account_number', p.account_number, 'bank_id', p.bank_id,
        'bank_name', p.bank_name, 'account_holder_name', p.account_holder_name,
        'version', p.version
      ) else jsonb_build_object(
        'state', p.state,
        'account_number', case when p.account_number is null then null
          else repeat('•', greatest(length(p.account_number) - 4, 0)) ||
            right(p.account_number, 4) end,
        'version', p.version
      ) end
        from public.direct_entry_payments p
       where p.entry_id = p_entry_id
    ),
    'employment_status', (
      select jsonb_build_object(
        'status', st.status, 'effective_date', st.effective_date, 'version', st.version
      )
        from public.direct_entry_employment_status_events st
       where st.entry_id = p_entry_id
       order by st.version desc
       limit 1
    ),
    'worker_portrait', case when v_documents then (
      select jsonb_build_object(
        'origin', case
          when current_document.document_id is not null then c.worker_portrait_origin
          when inherited_portrait.document_id is not null then inherited_portrait.resolved_origin
          else c.worker_portrait_origin
        end,
        'added_at', case
          when current_document.document_id is not null then c.worker_portrait_added_at
          when inherited_portrait.document_id is not null then inherited_portrait.resolved_added_at
          else c.worker_portrait_added_at
        end,
        'status', case
          when current_document.document_id is not null then coalesce(latest.upload_status, 'READY')
          when inherited_portrait.document_id is not null then coalesce(latest.upload_status, 'READY')
          else coalesce(latest.upload_status, 'MISSING')
        end,
        'current', case
          when current_document.document_id is not null then jsonb_build_object(
            'document_id', current_document.document_id,
            'version', current_document.version,
            'checksum_sha256', current_document.checksum_sha256,
            'mime_type', current_document.mime_type,
            'size_bytes', current_document.size_bytes
          )
          when inherited_portrait.document_id is not null then jsonb_build_object(
            'document_id', inherited_portrait.document_id,
            'version', inherited_portrait.version,
            'checksum_sha256', inherited_portrait.checksum_sha256,
            'mime_type', inherited_portrait.mime_type,
            'size_bytes', inherited_portrait.size_bytes
          )
          else null
        end
      )
        from public.direct_entry_candidates c
        left join lateral (
          select e.upload_status
            from public.direct_entry_document_versions d
            join lateral (
              select ev.upload_status
                from public.direct_entry_document_events ev
               where ev.document_id = d.document_id
               order by ev.version desc
               limit 1
            ) e on true
           where d.candidate_id = c.candidate_id
             and d.document_type = 'WORKER_PORTRAIT'
           order by d.version desc
           limit 1
        ) latest on true
        left join lateral (
          select cd.document_id, cd.version, cd.checksum_sha256, cd.mime_type, cd.size_bytes
            from public.direct_entry_current_documents cd
           where cd.candidate_id = c.candidate_id
             and cd.document_type = 'WORKER_PORTRAIT'
        ) current_document on true
        left join lateral (
          select cd.document_id,
                 cd.version,
                 cd.checksum_sha256,
                 cd.mime_type,
                 cd.size_bytes,
                 coalesce(sc.worker_portrait_origin, 'ENROLLMENT') as resolved_origin,
                 case
                   when coalesce(sc.worker_portrait_origin, 'ENROLLMENT') = 'LEGACY_ADDED'
                     then coalesce(sc.worker_portrait_added_at, cd.updated_at)
                   else null
                 end as resolved_added_at
            from public.direct_entries se
            join public.direct_entry_candidates sc
              on sc.candidate_id = se.candidate_id
            join public.direct_entry_current_documents cd
              on cd.candidate_id = se.candidate_id
             and cd.document_type = 'WORKER_PORTRAIT'
           where v_entry.worker_id is not null
             and se.worker_id = v_entry.worker_id
             and se.entry_id <> v_entry.entry_id
             and se.deleted_at is null
             and se.voided_at is null
             and cd.checksum_sha256 is not null
           order by cd.updated_at desc, se.created_at desc, cd.document_id desc
           limit 1
        ) inherited_portrait on current_document.document_id is null
       where c.candidate_id = v_entry.candidate_id
    ) else null end,
    'documents', case when v_documents then (
      with own_docs as (
        select d.document_id,
               d.document_type,
               d.version,
               d.size_bytes,
               d.mime_type,
               d.upload_status,
               d.scan_status,
               d.validation_status,
               null::uuid as inherited_from_entry_id
          from public.direct_entry_current_documents d
         where d.candidate_id = v_entry.candidate_id
           and d.document_type <> 'WORKER_PORTRAIT'
      ),
      inherited_identity_docs as (
        select distinct on (cd.document_type)
               cd.document_id,
               cd.document_type,
               cd.version,
               cd.size_bytes,
               cd.mime_type,
               cd.upload_status,
               cd.scan_status,
               cd.validation_status,
               se.entry_id as inherited_from_entry_id
          from public.direct_entries se
          join public.direct_entry_current_documents cd
            on cd.candidate_id = se.candidate_id
         where v_entry.worker_id is not null
           and se.worker_id = v_entry.worker_id
           and se.entry_id <> v_entry.entry_id
           and se.deleted_at is null
           and se.voided_at is null
           and cd.document_type in ('CCCD_FRONT', 'CCCD_BACK')
           and not exists (
             select 1 from own_docs od where od.document_type = cd.document_type
           )
         order by cd.document_type, cd.updated_at desc, se.created_at desc, cd.document_id desc
      ),
      combined as (
        select * from own_docs
        union all
        select * from inherited_identity_docs
      )
      select coalesce(jsonb_agg(
        case
          when d.inherited_from_entry_id is null then jsonb_build_object(
            'document_id', d.document_id, 'document_type', d.document_type,
            'version', d.version, 'size_bytes', d.size_bytes, 'mime_type', d.mime_type,
            'upload_status', d.upload_status, 'scan_status', d.scan_status,
            'validation_status', d.validation_status
          )
          else jsonb_build_object(
            'document_id', d.document_id, 'document_type', d.document_type,
            'version', d.version, 'size_bytes', d.size_bytes, 'mime_type', d.mime_type,
            'upload_status', d.upload_status, 'scan_status', d.scan_status,
            'validation_status', d.validation_status,
            'inherited_from_entry_id', d.inherited_from_entry_id
          )
        end
        order by d.document_type, d.version
      ), '[]'::jsonb)
        from combined d
    ) else '[]'::jsonb end
  );
  return v_result;
end;
$function$;

revoke all on function public.direct_entry_read_projection(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_read_projection(uuid, uuid, uuid)
  to service_role;

-- B2. direct_entry_list_workers_search (internal, revoked from ALL, exact 13-arg signature)
create or replace function public.direct_entry_list_workers_search(
  p_search text,
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_scope text,
  p_project_id text,
  p_recruiter_id uuid,
  p_employment_status text,
  p_cursor text,
  p_page_size integer,
  p_first_work_date_from date,
  p_first_work_date_to date,
  p_provider_type text,
  p_labor_type text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_audience jsonb;
  v_scope text;
  v_recruiter_ids uuid[];
  v_project_ids text[];
  v_view_pii boolean;
  v_view_payment boolean;
  v_is_full_admin boolean := false;
  v_team_leader_team_id uuid;
  v_page_size integer;
  v_cursor_stamp timestamptz;
  v_cursor_id uuid;
  v_scanned integer;
  v_items jsonb;
  v_next_cursor text;
  v_summary jsonb;
  v_team_id uuid;
begin
  v_audience := public.direct_entry_worker_directory_audience(
    p_auth_subject, p_app_user_id, p_scope, p_project_id
  );

  begin
    perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);
    v_is_full_admin := true;
  exception when insufficient_privilege then
    null;
  end;
  begin
    v_team_leader_team_id := public.direct_entry_assert_team_leader_current_team(
      p_auth_subject, p_app_user_id, null
    );
  exception when insufficient_privilege then
    v_team_leader_team_id := null;
  end;
  v_scope := v_audience->>'scope';
  v_team_id := nullif(v_audience->>'team_id', '')::uuid;
  v_view_pii := true;
  v_view_payment := true;
  v_recruiter_ids := case
    when pg_catalog.jsonb_array_length(v_audience->'recruiter_ids') = 0 then null
    else array(select pg_catalog.jsonb_array_elements_text(v_audience->'recruiter_ids')::uuid)
  end;
  v_project_ids := case
    when pg_catalog.jsonb_array_length(v_audience->'project_ids') = 0 then null
    else array(select pg_catalog.jsonb_array_elements_text(v_audience->'project_ids'))
  end;

  v_page_size := coalesce(p_page_size, 25);
  if v_page_size < 1 or v_page_size > 100 then
    raise exception 'invalid page size' using errcode = '22023';
  end if;
  if p_employment_status is not null
     and p_employment_status not in ('UNCONFIRMED', 'ON', 'OFF') then
    raise exception 'invalid employment status filter' using errcode = '22023';
  end if;
  p_provider_type := nullif(pg_catalog.btrim(p_provider_type), '');
  if p_provider_type is not null
     and p_provider_type not in ('hrp', 'hrp_direct', 'hrp_ctv', 'vendor') then
    raise exception 'invalid provider type filter' using errcode = '22023';
  end if;
  p_labor_type := nullif(pg_catalog.btrim(p_labor_type), '');
  if p_labor_type is not null
     and p_labor_type !~ '^[A-Z][A-Z0-9_]{0,63}$' then
    raise exception 'invalid labor type filter' using errcode = '22023';
  end if;
  if p_first_work_date_from is not null
     and p_first_work_date_to is not null
     and p_first_work_date_from > p_first_work_date_to then
    raise exception 'invalid first work date range' using errcode = '22023';
  end if;
  if p_cursor is not null then
    if p_cursor !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}Z\|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'invalid cursor' using errcode = '22023';
    end if;
    v_cursor_stamp := pg_catalog.split_part(p_cursor, '|', 1)::timestamptz;
    v_cursor_id := pg_catalog.split_part(p_cursor, '|', 2)::uuid;
  end if;

  p_search := nullif(pg_catalog.btrim(p_search), '');
  if p_search is not null and
     (pg_catalog.char_length(p_search) > 100 or p_search ~ '[[:cntrl:]]') then
    raise exception 'invalid worker search' using errcode = '22023';
  end if;

  with candidates as (
    select e.entry_id,
           e.created_at,
           e.version,
           e.project_id,
           e.team_id,
           e.created_by_user_id,
           e.first_work_date,
           e.employee_code,
           e.worker_details,
           e.recruiter_id,
           e.provider_type,
           e.collaborator_id,
           col.display_name as collaborator_display_name,
           e.labor_type,
           (select lt.display_name from public.direct_entry_labor_types lt
             where lt.labor_type_key = e.labor_type) as labor_type_display,
           s.state,
           pr.display_name as project_display,
           rc.display_name as recruiter_display,
           st.status as employment_status,
           pay.state as payment_state,
           pay.account_number,
           pay.bank_id,
           pay.account_holder_name,
           pay.version as payment_version,
           e.worker_id,
           wp.worker_code,
           e.intake_confirmation_status,
           e.intake_confirmed_at,
           e.transfer_source_entry_id
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
      join public.direct_entry_projects pr
        on pr.project_id = e.project_id
      join public.recruiters rc
        on rc.recruiter_id = e.recruiter_id
      left join public.worker_profiles wp
        on wp.worker_id = e.worker_id
      left join public.collaborators col
        on col.collaborator_id = e.collaborator_id
      left join lateral (
        select ev.status
          from public.direct_entry_employment_status_events ev
         where ev.entry_id = e.entry_id
         order by ev.version desc
         limit 1
      ) st on true
      left join public.direct_entry_payments pay
        on pay.entry_id = e.entry_id
     where e.deleted_at is null and e.voided_at is null
       and s.state = 'SUBMITTED'
       and (
         v_scope = 'all'
         or (v_scope = 'recruited' and e.recruiter_id = any(v_recruiter_ids))
         or (v_scope = 'managed' and e.project_id = any(v_project_ids))
         or (v_scope = 'team' and e.team_id = v_team_id)
       )
       and (p_project_id is null or e.project_id = p_project_id)
       and (p_recruiter_id is null or e.recruiter_id = p_recruiter_id)
       and (p_employment_status is null or st.status = p_employment_status)
       and (p_first_work_date_from is null or e.first_work_date >= p_first_work_date_from)
       and (p_first_work_date_to is null or e.first_work_date <= p_first_work_date_to)
       and (
         p_provider_type is null
         or (p_provider_type = 'hrp' and e.provider_type = 'hrp')
         or (p_provider_type = 'hrp_direct' and e.provider_type = 'hrp' and e.collaborator_id is null)
         or (p_provider_type = 'hrp_ctv' and e.provider_type = 'hrp' and e.collaborator_id is not null)
         or (p_provider_type = 'vendor' and e.provider_type = 'vendor')
       )
       and (p_labor_type is null or e.labor_type = p_labor_type)
       and (
         p_search is null
         or pg_catalog.strpos(pg_catalog.lower(coalesce(e.worker_details->>'display_name', '')), pg_catalog.lower(p_search)) > 0
         or pg_catalog.strpos(pg_catalog.lower(coalesce(e.employee_code, '')), pg_catalog.lower(p_search)) > 0
         or pg_catalog.strpos(pg_catalog.lower(coalesce(wp.worker_code, '')), pg_catalog.lower(p_search)) > 0
         or (
           e.worker_id is not null
           and exists (
             select 1
               from public.worker_code_aliases wca
              where wca.worker_id = e.worker_id
                and wca.is_active
                and pg_catalog.strpos(pg_catalog.lower(wca.alias_code), pg_catalog.lower(p_search)) > 0
           )
         )
       )
  ),
  summary as (
    select count(*)::bigint as total_workers,
           count(distinct project_id)::bigint as project_count,
           count(distinct recruiter_id)::bigint as recruiter_count
      from candidates
  ),
  page as (
    select c.*,
           pg_catalog.to_char(c.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
             || '|' || c.entry_id::text as cursor
      from candidates c
     where v_cursor_stamp is null
        or (c.created_at, c.entry_id) < (v_cursor_stamp, v_cursor_id)
     order by c.created_at desc, c.entry_id desc
     limit v_page_size + 1
  ),
  trimmed as (
    select * from page order by created_at desc, entry_id desc limit v_page_size
  )
  select
    (select count(*)::int from page),
    (
      select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'entry_id', t.entry_id,
               'entry_version', t.version,
               'submission_state', t.state,
               'employee_code', t.employee_code,
               'display_name', t.worker_details->>'display_name',
               'project_id', t.project_id,
               'project_display', t.project_display,
               'first_work_date', pg_catalog.to_char(t.first_work_date, 'YYYY-MM-DD'),
               'labor_type', t.labor_type,
               'labor_type_display', t.labor_type_display,
               'employment_status', t.employment_status,
               'recruiter_id', t.recruiter_id,
               'recruiter_display', t.recruiter_display,
               'provider_type', t.provider_type,
               'collaborator_id', t.collaborator_id,
               'collaborator_display_name', t.collaborator_display_name,
               'worker_id', t.worker_id,
               'worker_code', t.worker_code,
               'intake_confirmation_status', t.intake_confirmation_status,
               'intake_confirmed_at', case
                 when t.intake_confirmed_at is not null
                   then pg_catalog.to_char(t.intake_confirmed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
                 else null
               end,
               'transfer_source_entry_id', t.transfer_source_entry_id,
               'can_self_withdraw', false,
               'payment', case
                 when v_view_payment and t.payment_state is not null then pg_catalog.jsonb_build_object(
                   'state', t.payment_state,
                   'account_number', t.account_number,
                   'bank_id', t.bank_id,
                   'account_holder_name', t.account_holder_name,
                   'version', t.payment_version
                 )
                 else null
               end,
               'pending_request', case when pr.request_id is null then null else pg_catalog.jsonb_build_object(
                 'request_id', pr.request_id,
                 'state', 'PENDING',
                 'version', pr.version
               ) end,
               'last_decision', case when ld.state is null then null else pg_catalog.jsonb_build_object(
                 'state', ld.state,
                 'decided_at', pg_catalog.to_char(ld.decided_at at time zone 'UTC', 'YYYY-MM-DD')
                   || 'T' || pg_catalog.to_char(ld.decided_at at time zone 'UTC', 'HH24:MI:SS.US')
                   || 'Z'
               ) end,
               'is_project_manager', sw_ctx.is_pm,
               'allowed_actions', pg_catalog.jsonb_build_object(
                 'view', true,
                 'view_pii', v_view_pii,
                 'view_payment', v_view_payment,
                 'direct_edit', public.direct_entry_resolve_direct_edit_authority(
                   p_auth_subject, p_app_user_id, t.created_by_user_id, t.team_id,
                   t.project_id, v_is_full_admin, v_team_leader_team_id
                 ) is not null,
                 'propose_change', sw_ctx.is_pm,
                 'propose_change_code', case
                   when sw_ctx.is_pm then null
                   else 'NOT_PROJECT_MANAGER'
                 end
               )
             ) order by t.created_at desc, t.entry_id desc), '[]'::jsonb)
        from trimmed t
        cross join lateral (
          select coalesce(public.direct_entry_actor_is_assigned_project_manager(p_app_user_id, t.project_id), false) as is_pm
        ) sw_ctx
        left join lateral (
          select r.request_id, r.version
            from public.direct_entry_change_requests r
            join public.direct_entry_change_request_items i
              on i.request_id = r.request_id
           where i.entry_id = t.entry_id
             and r.state = 'PENDING'
           order by r.created_at desc, r.request_id desc
           limit 1
        ) pr on true
        left join lateral (
          select r.state, r.decided_at
            from public.direct_entry_change_requests r
            join public.direct_entry_change_request_items i
              on i.request_id = r.request_id
           where i.entry_id = t.entry_id
             and r.state in ('APPROVED', 'REJECTED')
           order by r.decided_at desc nulls last, r.request_id desc
           limit 1
        ) ld on true
    ),
    (
      select t.cursor from trimmed t
       order by t.created_at asc, t.entry_id asc
       limit 1
    ),
    (
      select pg_catalog.jsonb_build_object(
        'total_workers', s.total_workers,
        'project_count', s.project_count,
        'recruiter_count', s.recruiter_count
      ) from summary s
    )
  into v_scanned, v_items, v_next_cursor, v_summary;

  return pg_catalog.jsonb_build_object(
    'items', v_items,
    'scope', v_scope,
    'page_size', v_page_size,
    'has_more', v_scanned > v_page_size,
    'next_cursor', case when v_scanned > v_page_size then v_next_cursor else null end,
    'summary', v_summary,
    'authorization_date', public.direct_entry_authorization_date()
  );
end;
$function$;

revoke all on function public.direct_entry_list_workers_search(
  text, uuid, uuid, text, text, uuid, text, text, integer, date, date, text, text
) from public, anon, authenticated, service_role;

-- B3. worker_identity_list_workers_filtered (exact 16-arg signature, service_role only)
create or replace function public.worker_identity_list_workers_filtered(
  p_actor_app_user_id uuid,
  p_scope text,
  p_worker_id uuid default null,
  p_intake_confirmation_status text default null,
  p_project_id text default null,
  p_search text default null,
  p_page_size integer default 25,
  p_authorization_date date default null,
  p_recruiter_id uuid default null,
  p_employment_status text default null,
  p_cursor text default null,
  p_first_work_date_from date default null,
  p_first_work_date_to date default null,
  p_provider_type text default null,
  p_labor_type text default null,
  p_include_worker_account_state boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth_subject uuid;
  v_audience jsonb;
  v_scope text;
  v_recruiter_ids uuid[];
  v_project_ids text[];
  v_team_id uuid;
  v_is_full_admin boolean := false;
  v_can_provision boolean := false;
  v_team_leader_team_id uuid := null;
  v_page_size integer := coalesce(p_page_size, 25);
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_intake_status text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_intake_confirmation_status, ''))), '');
  v_provider_type text := nullif(pg_catalog.btrim(coalesce(p_provider_type, '')), '');
  v_labor_type text := nullif(pg_catalog.btrim(coalesce(p_labor_type, '')), '');
  v_search text := nullif(pg_catalog.btrim(coalesce(p_search, '')), '');
  v_target_worker_id uuid := null;
  v_cursor_stamp timestamptz := null;
  v_cursor_id uuid := null;
  v_scanned integer := 0;
  v_items jsonb := '[]'::jsonb;
  v_next_cursor text := null;
  v_summary jsonb := pg_catalog.jsonb_build_object('total_workers', 0, 'project_count', 0, 'recruiter_count', 0);
begin
  if p_actor_app_user_id is null then
    raise exception 'actor mapping denied' using errcode = '42501';
  end if;

  select u.auth_subject
    into v_auth_subject
    from public.direct_entry_app_users u
   where u.app_user_id = p_actor_app_user_id
     and u.enabled;

  if not found or v_auth_subject is null then
    raise exception 'actor mapping denied' using errcode = '42501';
  end if;

  v_audience := public.direct_entry_worker_directory_audience(
    v_auth_subject, p_actor_app_user_id, p_scope, v_project_id
  );
  v_scope := v_audience->>'scope';
  v_team_id := nullif(v_audience->>'team_id', '')::uuid;
  v_recruiter_ids := case
    when pg_catalog.jsonb_array_length(v_audience->'recruiter_ids') = 0 then null
    else array(select pg_catalog.jsonb_array_elements_text(v_audience->'recruiter_ids')::uuid)
  end;
  v_project_ids := case
    when pg_catalog.jsonb_array_length(v_audience->'project_ids') = 0 then null
    else array(select pg_catalog.jsonb_array_elements_text(v_audience->'project_ids'))
  end;

  if v_page_size < 1 or v_page_size > 100 then
    raise exception 'invalid page size' using errcode = '22023';
  end if;
  if v_intake_status is not null and v_intake_status not in ('PENDING', 'CONFIRMED') then
    raise exception 'invalid intake confirmation status filter' using errcode = '22023';
  end if;
  if p_employment_status is not null and p_employment_status not in ('UNCONFIRMED', 'ON', 'OFF') then
    raise exception 'invalid employment status filter' using errcode = '22023';
  end if;
  if v_provider_type is not null and v_provider_type not in ('hrp', 'hrp_direct', 'hrp_ctv', 'vendor') then
    raise exception 'invalid provider type filter' using errcode = '22023';
  end if;
  if v_labor_type is not null and v_labor_type !~ '^[A-Z][A-Z0-9_]{0,63}$' then
    raise exception 'invalid labor type filter' using errcode = '22023';
  end if;
  if p_first_work_date_from is not null
     and p_first_work_date_to is not null
     and p_first_work_date_from > p_first_work_date_to then
    raise exception 'invalid first work date range' using errcode = '22023';
  end if;
  if p_cursor is not null then
    if p_cursor !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}Z\|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'invalid cursor' using errcode = '22023';
    end if;
    v_cursor_stamp := pg_catalog.split_part(p_cursor, '|', 1)::timestamptz;
    v_cursor_id := pg_catalog.split_part(p_cursor, '|', 2)::uuid;
  end if;
  if v_search is not null then
    if pg_catalog.char_length(v_search) > 100 or v_search ~ '[[:cntrl:]]' then
      raise exception 'invalid worker search' using errcode = '22023';
    end if;
  end if;

  if p_worker_id is not null then
    v_target_worker_id := coalesce(
      public.worker_identity__internal_resolve_canonical_worker_id(p_worker_id),
      p_worker_id
    );
  end if;

  begin
    perform public.direct_entry_assert_actor_app_user_admin(v_auth_subject, p_actor_app_user_id);
    v_is_full_admin := true;
  exception when insufficient_privilege then
    v_is_full_admin := false;
  end;

  if coalesce(p_include_worker_account_state, false) then
    begin
      perform public.direct_entry_assert_actor_external_account_provisioner(v_auth_subject, p_actor_app_user_id);
      v_can_provision := true;
    exception when insufficient_privilege then
      v_can_provision := false;
    end;
  end if;

  begin
    v_team_leader_team_id := public.direct_entry_assert_team_leader_current_team(
      v_auth_subject, p_actor_app_user_id, null
    );
  exception when insufficient_privilege then
    v_team_leader_team_id := null;
  end;

  with candidates as (
    select e.entry_id,
           e.created_at,
           e.version,
           e.project_id,
           e.team_id,
           e.created_by_user_id,
           e.first_work_date,
           e.employee_code,
           e.worker_details,
           e.recruiter_id,
           e.provider_type,
           e.collaborator_id,
           col.display_name as collaborator_display_name,
           e.labor_type,
           (select lt.display_name from public.direct_entry_labor_types lt
             where lt.labor_type_key = e.labor_type) as labor_type_display,
           s.state,
           pr.display_name as project_display,
           rc.display_name as recruiter_display,
           st.status as employment_status,
           pay.state as payment_state,
           pay.account_number,
           pay.bank_id,
           pay.account_holder_name,
           pay.version as payment_version,
           e.worker_id,
           wp.worker_code,
           wp.version as worker_profile_version,
           wp.national_id_kind as wp_national_id_kind,
           wp.national_id_normalized as wp_national_id_normalized,
           e.intake_confirmation_status,
           e.intake_confirmed_at,
           e.transfer_source_entry_id
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
      join public.direct_entry_projects pr
        on pr.project_id = e.project_id
      join public.recruiters rc
        on rc.recruiter_id = e.recruiter_id
      left join public.worker_profiles wp
        on wp.worker_id = e.worker_id
      left join public.collaborators col
        on col.collaborator_id = e.collaborator_id
      left join lateral (
        select ev.status
          from public.direct_entry_employment_status_events ev
         where ev.entry_id = e.entry_id
         order by ev.version desc
         limit 1
      ) st on true
      left join public.direct_entry_payments pay
        on pay.entry_id = e.entry_id
     where e.deleted_at is null and e.voided_at is null
       and s.state = 'SUBMITTED'
       and (
         v_scope = 'all'
         or (v_scope = 'recruited' and e.recruiter_id = any(v_recruiter_ids))
         or (v_scope = 'managed' and e.project_id = any(v_project_ids))
         or (v_scope = 'team' and e.team_id = v_team_id)
       )
       and (v_target_worker_id is null or e.worker_id = v_target_worker_id)
       and (v_intake_status is null or e.intake_confirmation_status = v_intake_status)
       and (v_project_id is null or e.project_id = v_project_id)
       and (p_recruiter_id is null or e.recruiter_id = p_recruiter_id)
       and (p_employment_status is null or st.status = p_employment_status)
       and (p_first_work_date_from is null or e.first_work_date >= p_first_work_date_from)
       and (p_first_work_date_to is null or e.first_work_date <= p_first_work_date_to)
       and (
         v_provider_type is null
         or (v_provider_type = 'hrp' and e.provider_type = 'hrp')
         or (v_provider_type = 'hrp_direct' and e.provider_type = 'hrp' and e.collaborator_id is null)
         or (v_provider_type = 'hrp_ctv' and e.provider_type = 'hrp' and e.collaborator_id is not null)
         or (v_provider_type = 'vendor' and e.provider_type = 'vendor')
       )
       and (v_labor_type is null or e.labor_type = v_labor_type)
       and (
         v_search is null
         or pg_catalog.strpos(pg_catalog.lower(coalesce(e.worker_details->>'display_name', '')), pg_catalog.lower(v_search)) > 0
         or pg_catalog.strpos(pg_catalog.lower(coalesce(e.employee_code, '')), pg_catalog.lower(v_search)) > 0
         or pg_catalog.strpos(pg_catalog.lower(coalesce(wp.worker_code, '')), pg_catalog.lower(v_search)) > 0
         or (
           e.worker_id is not null
           and exists (
             select 1
               from public.worker_code_aliases wca
              where wca.worker_id = e.worker_id
                and wca.is_active
                and pg_catalog.strpos(pg_catalog.lower(wca.alias_code), pg_catalog.lower(v_search)) > 0
           )
         )
       )
  ),
  summary as (
    select count(*)::bigint as total_workers,
           count(distinct project_id)::bigint as project_count,
           count(distinct recruiter_id)::bigint as recruiter_count
      from candidates
  ),
  page as (
    select c.*,
           pg_catalog.to_char(c.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
             || '|' || c.entry_id::text as cursor
      from candidates c
     where v_cursor_stamp is null
        or (c.created_at, c.entry_id) < (v_cursor_stamp, v_cursor_id)
     order by c.created_at desc, c.entry_id desc
     limit v_page_size + 1
  ),
  trimmed as (
    select * from page order by created_at desc, entry_id desc limit v_page_size
  )
  select
    (select count(*)::int from page),
    (
      select coalesce(pg_catalog.jsonb_agg(
               (
                 pg_catalog.jsonb_build_object(
                   'entry_id', t.entry_id,
                   'entry_version', t.version,
                   'submission_state', t.state,
                   'employee_code', t.employee_code,
                   'display_name', t.worker_details->>'display_name',
                   'project_id', t.project_id,
                   'project_display', t.project_display,
                   'first_work_date', pg_catalog.to_char(t.first_work_date, 'YYYY-MM-DD'),
                   'labor_type', t.labor_type,
                   'labor_type_display', t.labor_type_display,
                   'employment_status', t.employment_status,
                   'recruiter_id', t.recruiter_id,
                   'recruiter_display', t.recruiter_display,
                   'provider_type', t.provider_type,
                   'collaborator_id', t.collaborator_id,
                   'collaborator_display_name', t.collaborator_display_name,
                   'worker_id', t.worker_id,
                   'worker_code', t.worker_code,
                   'intake_confirmation_status', t.intake_confirmation_status,
                   'intake_confirmed_at', case
                     when t.intake_confirmed_at is not null
                       then pg_catalog.to_char(t.intake_confirmed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
                     else null
                   end,
                   'transfer_source_entry_id', t.transfer_source_entry_id,
                   'can_self_withdraw', false,
                   'payment', case
                     when t.payment_state is not null then pg_catalog.jsonb_build_object(
                       'state', t.payment_state,
                       'account_number', t.account_number,
                       'bank_id', t.bank_id,
                       'account_holder_name', t.account_holder_name,
                       'version', t.payment_version
                     )
                     else null
                   end,
                   'pending_request', case when pr.request_id is null then null else pg_catalog.jsonb_build_object(
                     'request_id', pr.request_id,
                     'state', 'PENDING',
                     'version', pr.version
                   ) end,
                   'last_decision', case when ld.state is null then null else pg_catalog.jsonb_build_object(
                     'state', ld.state,
                     'decided_at', pg_catalog.to_char(ld.decided_at at time zone 'UTC', 'YYYY-MM-DD')
                       || 'T' || pg_catalog.to_char(ld.decided_at at time zone 'UTC', 'HH24:MI:SS.US')
                       || 'Z'
                   ) end,
                   'is_project_manager', sw_ctx.is_pm,
                   'allowed_actions', pg_catalog.jsonb_build_object(
                     'view', true,
                     'view_pii', true,
                     'view_payment', true,
                     'direct_edit', public.direct_entry_resolve_direct_edit_authority(
                       v_auth_subject, p_actor_app_user_id, t.created_by_user_id, t.team_id,
                       t.project_id, v_is_full_admin, v_team_leader_team_id
                     ) is not null,
                     'propose_change', sw_ctx.is_pm,
                     'propose_change_code', case
                       when sw_ctx.is_pm then null
                       else 'NOT_PROJECT_MANAGER'
                     end
                   )
                 ) || case
                   when coalesce(p_include_worker_account_state, false) then pg_catalog.jsonb_build_object(
                     'worker_profile_version', t.worker_profile_version,
                     'worker_account_linked', l.is_linked,
                     'can_reset_worker_password', (v_is_full_admin and l.is_linked),
                     'cccd_locked', l.is_linked
                   ) || case
                     when v_can_provision then pg_catalog.jsonb_build_object(
                       'worker_account_state', case
                         when c.resolved_cccd is null then 'MISSING_CCCD'
                         when wa.account_state in ('ACTIVE', 'LOCKED') then 'EXISTS'
                         else 'AVAILABLE'
                       end
                     )
                     else '{}'::jsonb
                   end
                   else '{}'::jsonb
                 end
               )
               order by t.created_at desc, t.entry_id desc
             ), '[]'::jsonb)
        from trimmed t
        cross join lateral (
          select coalesce(public.direct_entry_actor_is_assigned_project_manager(p_actor_app_user_id, t.project_id), false) as is_pm
        ) sw_ctx
        cross join lateral (
          select coalesce(
                   case
                     when t.wp_national_id_kind = 'CCCD_12'
                       then public.worker_account__internal_normalize_cccd(t.wp_national_id_normalized)
                     else null
                   end,
                   case
                     when t.worker_details->'national_id'->>'state' = 'provided'
                       then public.worker_account__internal_normalize_cccd(t.worker_details->'national_id'->>'value')
                     else null
                   end
                 ) as resolved_cccd
        ) c
        left join lateral (
          select wa_row.*
            from public.worker_accounts wa_row
           where (t.worker_id is not null and wa_row.worker_id = t.worker_id)
              or (t.worker_id is null and c.resolved_cccd is not null and wa_row.cccd_normalized = c.resolved_cccd)
              or (t.worker_id is not null and wa_row.worker_id is null and c.resolved_cccd is not null and wa_row.cccd_normalized = c.resolved_cccd)
           order by (t.worker_id is not null and wa_row.worker_id = t.worker_id) desc,
                    wa_row.created_at asc
           limit 1
        ) wa on true
        cross join lateral (
          select (
            public.worker_account__internal_entry_cccd_locked(t.entry_id)
            or (
              t.worker_id is not null
              and wa.worker_account_id is not null
              and wa.worker_id = t.worker_id
              and wa.account_state in ('ACTIVE', 'LOCKED')
            )
          ) as is_linked
        ) l
        left join lateral (
          select r.request_id, r.version
            from public.direct_entry_change_requests r
            join public.direct_entry_change_request_items i
              on i.request_id = r.request_id
           where i.entry_id = t.entry_id
             and r.state = 'PENDING'
           order by r.created_at desc, r.request_id desc
           limit 1
        ) pr on true
        left join lateral (
          select r.state, r.decided_at
            from public.direct_entry_change_requests r
            join public.direct_entry_change_request_items i
              on i.request_id = r.request_id
           where i.entry_id = t.entry_id
             and r.state in ('APPROVED', 'REJECTED')
           order by r.decided_at desc nulls last, r.request_id desc
           limit 1
        ) ld on true
    ),
    (
      select t.cursor from trimmed t
       order by t.created_at asc, t.entry_id asc
       limit 1
    ),
    (
      select pg_catalog.jsonb_build_object(
        'total_workers', s.total_workers,
        'project_count', s.project_count,
        'recruiter_count', s.recruiter_count
      ) from summary s
    )
  into v_scanned, v_items, v_next_cursor, v_summary;

  return pg_catalog.jsonb_build_object(
    'items', v_items,
    'scope', v_scope,
    'page_size', v_page_size,
    'has_more', v_scanned > v_page_size,
    'next_cursor', case when v_scanned > v_page_size then v_next_cursor else null end,
    'summary', v_summary,
    'authorization_date', coalesce(p_authorization_date, public.direct_entry_authorization_date())
  );
end;
$function$;

revoke all on function public.worker_identity_list_workers_filtered(
  uuid, text, uuid, text, text, text, integer, date, uuid, text, text, date, date, text, text, boolean
) from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_list_workers_filtered(
  uuid, text, uuid, text, text, text, integer, date, uuid, text, text, date, date, text, text, boolean
) to service_role;

-- B4. worker_identity_get_worker_directory_by_entry (exact 5-arg signature, service_role only)
create or replace function public.worker_identity_get_worker_directory_by_entry(
  p_actor_app_user_id uuid,
  p_scope text,
  p_entry_id uuid,
  p_project_id text default null,
  p_authorization_date date default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth_subject uuid;
  v_audience jsonb;
  v_scope text;
  v_team_id uuid;
  v_recruiter_ids uuid[];
  v_project_ids text[];
  v_is_full_admin boolean := false;
  v_can_provision boolean := false;
  v_team_leader_team_id uuid := null;
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_items jsonb := '[]'::jsonb;
  v_summary jsonb := pg_catalog.jsonb_build_object('total_workers', 0, 'project_count', 0, 'recruiter_count', 0);
begin
  if p_actor_app_user_id is null then
    raise exception 'actor mapping denied' using errcode = '42501';
  end if;
  if p_entry_id is null then
    raise exception 'invalid entry_id' using errcode = '22023';
  end if;

  select u.auth_subject
    into v_auth_subject
    from public.direct_entry_app_users u
   where u.app_user_id = p_actor_app_user_id
     and u.enabled;

  if not found or v_auth_subject is null then
    raise exception 'actor mapping denied' using errcode = '42501';
  end if;

  v_audience := public.direct_entry_worker_directory_audience(
    v_auth_subject, p_actor_app_user_id, p_scope, v_project_id
  );
  v_scope := v_audience->>'scope';
  v_team_id := nullif(v_audience->>'team_id', '')::uuid;
  v_recruiter_ids := case
    when pg_catalog.jsonb_array_length(v_audience->'recruiter_ids') = 0 then null
    else array(select pg_catalog.jsonb_array_elements_text(v_audience->'recruiter_ids')::uuid)
  end;
  v_project_ids := case
    when pg_catalog.jsonb_array_length(v_audience->'project_ids') = 0 then null
    else array(select pg_catalog.jsonb_array_elements_text(v_audience->'project_ids'))
  end;

  begin
    perform public.direct_entry_assert_actor_app_user_admin(v_auth_subject, p_actor_app_user_id);
    v_is_full_admin := true;
  exception when insufficient_privilege then
    v_is_full_admin := false;
  end;

  begin
    perform public.direct_entry_assert_actor_external_account_provisioner(v_auth_subject, p_actor_app_user_id);
    v_can_provision := true;
  exception when insufficient_privilege then
    v_can_provision := false;
  end;

  begin
    v_team_leader_team_id := public.direct_entry_assert_team_leader_current_team(
      v_auth_subject, p_actor_app_user_id, null
    );
  exception when insufficient_privilege then
    v_team_leader_team_id := null;
  end;

  with matched as (
    select e.entry_id,
           e.version,
           e.project_id,
           e.team_id,
           e.created_by_user_id,
           e.first_work_date,
           e.employee_code,
           e.worker_details,
           e.recruiter_id,
           e.provider_type,
           e.collaborator_id,
           col.display_name as collaborator_display_name,
           e.labor_type,
           (select lt.display_name from public.direct_entry_labor_types lt
             where lt.labor_type_key = e.labor_type) as labor_type_display,
           s.state,
           pr.display_name as project_display,
           rc.display_name as recruiter_display,
           st.status as employment_status,
           pay.state as payment_state,
           pay.account_number,
           pay.bank_id,
           pay.account_holder_name,
           pay.version as payment_version,
           e.worker_id,
           wp.worker_code,
           e.intake_confirmation_status,
           e.intake_confirmed_at,
           e.transfer_source_entry_id,
           public.worker_account__internal_entry_cccd_locked(e.entry_id) as is_linked,
           case when e.worker_details->'national_id'->>'state' = 'provided'
             then public.worker_account__internal_normalize_cccd(e.worker_details->'national_id'->>'value')
             else null
           end as normalized_cccd
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
      join public.direct_entry_projects pr
        on pr.project_id = e.project_id
      join public.recruiters rc
        on rc.recruiter_id = e.recruiter_id
      left join public.worker_profiles wp
        on wp.worker_id = e.worker_id
      left join public.collaborators col
        on col.collaborator_id = e.collaborator_id
      left join lateral (
        select ev.status
          from public.direct_entry_employment_status_events ev
         where ev.entry_id = e.entry_id
         order by ev.version desc
         limit 1
      ) st on true
      left join public.direct_entry_payments pay
        on pay.entry_id = e.entry_id
     where e.entry_id = p_entry_id
       and e.deleted_at is null
       and e.voided_at is null
       and s.state = 'SUBMITTED'
       and (
         v_scope = 'all'
         or (v_scope = 'recruited' and e.recruiter_id = any(v_recruiter_ids))
         or (v_scope = 'managed' and e.project_id = any(v_project_ids))
         or (v_scope = 'team' and e.team_id = v_team_id)
       )
       and (v_project_id is null or e.project_id = v_project_id)
     limit 1
  )
  select
    coalesce(pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'entry_id', t.entry_id,
        'entry_version', t.version,
        'submission_state', t.state,
        'employee_code', t.employee_code,
        'display_name', t.worker_details->>'display_name',
        'project_id', t.project_id,
        'project_display', t.project_display,
        'first_work_date', pg_catalog.to_char(t.first_work_date, 'YYYY-MM-DD'),
        'labor_type', t.labor_type,
        'labor_type_display', t.labor_type_display,
        'employment_status', t.employment_status,
        'recruiter_id', t.recruiter_id,
        'recruiter_display', t.recruiter_display,
        'provider_type', t.provider_type,
        'collaborator_id', t.collaborator_id,
        'collaborator_display_name', t.collaborator_display_name,
        'worker_id', t.worker_id,
        'worker_code', t.worker_code,
        'intake_confirmation_status', t.intake_confirmation_status,
        'intake_confirmed_at', case
          when t.intake_confirmed_at is not null
            then pg_catalog.to_char(t.intake_confirmed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
          else null
        end,
        'transfer_source_entry_id', t.transfer_source_entry_id,
        'can_self_withdraw', false,
        'worker_account_linked', t.is_linked,
        'can_reset_worker_password', (v_is_full_admin and t.is_linked),
        'cccd_locked', t.is_linked,
        'payment', case
          when t.payment_state is not null then pg_catalog.jsonb_build_object(
            'state', t.payment_state,
            'account_number', t.account_number,
            'bank_id', t.bank_id,
            'account_holder_name', t.account_holder_name,
            'version', t.payment_version
          )
          else null
        end,
        'pending_request', case when pr.request_id is null then null else pg_catalog.jsonb_build_object(
          'request_id', pr.request_id,
          'state', 'PENDING',
          'version', pr.version
        ) end,
        'last_decision', case when ld.state is null then null else pg_catalog.jsonb_build_object(
          'state', ld.state,
          'decided_at', pg_catalog.to_char(ld.decided_at at time zone 'UTC', 'YYYY-MM-DD')
            || 'T' || pg_catalog.to_char(ld.decided_at at time zone 'UTC', 'HH24:MI:SS.US')
            || 'Z'
        ) end,
        'is_project_manager', sw_ctx.is_pm,
        'allowed_actions', pg_catalog.jsonb_build_object(
          'view', true,
          'view_pii', true,
          'view_payment', true,
          'direct_edit', public.direct_entry_resolve_direct_edit_authority(
            v_auth_subject, p_actor_app_user_id, t.created_by_user_id, t.team_id,
            t.project_id, v_is_full_admin, v_team_leader_team_id
          ) is not null,
          'propose_change', sw_ctx.is_pm,
          'propose_change_code', case
            when sw_ctx.is_pm then null
            else 'NOT_PROJECT_MANAGER'
          end
        )
      ) || case
        when v_can_provision then pg_catalog.jsonb_build_object(
          'worker_account_state', case
            when t.normalized_cccd is null then 'MISSING_CCCD'
            when wa.account_state in ('ACTIVE', 'LOCKED') then 'EXISTS'
            else 'AVAILABLE'
          end
        )
        else '{}'::jsonb
      end
    ), '[]'::jsonb),
    pg_catalog.jsonb_build_object(
      'total_workers', count(*)::bigint,
      'project_count', count(distinct t.project_id)::bigint,
      'recruiter_count', count(distinct t.recruiter_id)::bigint
    )
    into v_items, v_summary
    from matched t
    cross join lateral (
      select coalesce(public.direct_entry_actor_is_assigned_project_manager(p_actor_app_user_id, t.project_id), false) as is_pm
    ) sw_ctx
    left join public.worker_accounts wa
      on wa.cccd_normalized = t.normalized_cccd
    left join lateral (
      select r.request_id, r.version
        from public.direct_entry_change_requests r
        join public.direct_entry_change_request_items i
          on i.request_id = r.request_id
       where i.entry_id = t.entry_id
         and r.state = 'PENDING'
       order by r.created_at desc, r.request_id desc
       limit 1
    ) pr on true
    left join lateral (
      select r.state, r.decided_at
        from public.direct_entry_change_requests r
        join public.direct_entry_change_request_items i
          on i.request_id = r.request_id
       where i.entry_id = t.entry_id
         and r.state in ('APPROVED', 'REJECTED')
       order by r.decided_at desc nulls last, r.request_id desc
       limit 1
    ) ld on true;

  return pg_catalog.jsonb_build_object(
    'items', v_items,
    'scope', v_scope,
    'page_size', 1,
    'has_more', false,
    'next_cursor', null,
    'summary', v_summary,
    'authorization_date', coalesce(p_authorization_date, public.direct_entry_authorization_date())
  );
end;
$function$;

revoke all on function public.worker_identity_get_worker_directory_by_entry(uuid, text, uuid, text, date)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_get_worker_directory_by_entry(uuid, text, uuid, text, date)
  to service_role;

-- ---------------------------------------------------------------------------
-- C. Clean direct_entry_transition_submission_apply & Drop Retired RPCs
-- ---------------------------------------------------------------------------

-- C1. Remove duplicate-CCCD acknowledgement check while preserving 100% of
--     worker_identity linking & worker_identity__internal_assert_no_duplicate_episode.
create or replace function public.direct_entry_transition_submission_apply(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_submission_id uuid,
  p_expected_version integer,
  p_target_state text,
  p_idempotency_key text,
  p_ack_fingerprint text,
  p_ack_conflict_count integer
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_authz_managed boolean := false;
  v_grants jsonb;
  v_submission public.direct_entry_submissions%rowtype;
  v_prior_result jsonb;
  v_result jsonb;
  v_request_hash text;
  v_reason_id uuid;
  v_submission_revision_id uuid;
  v_before jsonb;
  v_entry_rec record;
  v_entry_cccd text;
  v_prelocked_cccds text[] := '{}'::text[];
  v_null_wp_id uuid;
  v_inspect jsonb;
  v_linked_worker_id uuid;
  v_effective_worker_id uuid;
  v_before_guc_key text;
  v_had_before_guc boolean;
begin
  if p_idempotency_key is null or length(p_idempotency_key) not between 1 and 128 then
    raise exception 'invalid idempotency key' using errcode = '22023';
  end if;

  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  select coalesce(u.authz_managed, false)
    into v_authz_managed
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id;

  if not coalesce(v_authz_managed, false) then
    raise exception 'capability denied' using errcode = '42501';
  end if;

  v_grants := public.direct_entry_authz__internal_resolve_effective_grants(p_app_user_id);
  if not exists (
    select 1
      from pg_catalog.jsonb_to_recordset(v_grants) as g(capability text)
     where g.capability = 'submission_create'
  ) then
    raise exception 'capability denied' using errcode = '42501';
  end if;

  -- Unlocked peek + scope check BEFORE idempotency and locks
  select * into v_submission
    from public.direct_entry_submissions
   where submission_id = p_submission_id;
  if not found then
    raise exception 'submission not found' using errcode = 'P0002';
  end if;
  if v_submission.created_by_user_id <> p_app_user_id then
    raise exception 'submission scope denied' using errcode = '42501';
  end if;

  if not (
    public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'submission_create', 'OWN', null)
    or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'submission_create', 'ALL', null)
  ) then
    raise exception 'submission own scope denied' using errcode = '42501';
  end if;

  v_request_hash := encode(
    sha256(convert_to(concat_ws('|', p_submission_id::text, p_expected_version::text, p_target_state), 'UTF8')),
    'hex'
  );
  v_prior_result := public.direct_entry_idempotency_begin(
    p_app_user_id, 'submission_transition', p_idempotency_key, v_request_hash
  );
  if v_prior_result is not null then return v_prior_result; end if;

  -- Tier 2a: pre-lock all distinct normalized CCCDs across the submission BEFORE Tier 4b/4c row locks
  if p_target_state = 'SUBMITTED' and v_submission.state <> 'SUBMITTED' then
    with sub_cccds as (
      select public.worker_identity_normalize_cccd_12(e.worker_details->'national_id'->>'value') as c
        from public.direct_entries e
       where e.submission_id = p_submission_id
         and e.deleted_at is null
         and e.voided_at is null
         and e.worker_details->'national_id'->>'state' = 'provided'
      union
      select wp.national_id_normalized as c
        from public.direct_entries e
        join public.worker_profiles wp
          on wp.worker_id = public.worker_identity__internal_resolve_canonical_worker_id(e.worker_id)
       where e.submission_id = p_submission_id
         and e.deleted_at is null
         and e.voided_at is null
         and e.worker_id is not null
         and wp.national_id_kind = 'CCCD_12'
         and wp.national_id_normalized is not null
    )
    select coalesce(pg_catalog.array_agg(d.c order by d.c collate "C" asc), '{}'::text[])
      into v_prelocked_cccds
      from (
        select distinct c
          from sub_cccds
         where c is not null
      ) d;

    perform public.worker_identity__internal_lock_cccds(v_prelocked_cccds);

    -- Tier 2b: profile advisory locks for any null-CCCD canonical profiles in this submission
    for v_null_wp_id in
      select distinct wp.worker_id
        from public.direct_entries e
        join public.worker_profiles wp
          on wp.worker_id = public.worker_identity__internal_resolve_canonical_worker_id(e.worker_id)
       where e.submission_id = p_submission_id
         and e.deleted_at is null
         and e.voided_at is null
         and e.worker_id is not null
         and (wp.national_id_kind is distinct from 'CCCD_12' or wp.national_id_normalized is null)
       order by wp.worker_id asc
    loop
      perform pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended('worker_identity_profile:' || v_null_wp_id::text, 0)
      );
    end loop;
  end if;

  -- Tier 4b: lock submission
  select * into v_submission
    from public.direct_entry_submissions
   where submission_id = p_submission_id
   for update;
  if not found then
    raise exception 'submission not found' using errcode = 'P0002';
  end if;
  if v_submission.created_by_user_id <> p_app_user_id then
    raise exception 'submission scope denied' using errcode = '42501';
  end if;
  if p_expected_version is null or p_expected_version <> v_submission.version then
    raise exception 'submission version conflict' using errcode = 'PT409';
  end if;
  if p_target_state = v_submission.state then
    raise exception 'submission transition cannot be a no-op' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.direct_entries e
     where e.submission_id = p_submission_id and e.deleted_at is null
  ) then
    raise exception 'submission must contain at least one entry' using errcode = '23514';
  end if;

  if p_target_state = 'SUBMITTED' then
    -- Tier 4c: lock entries in strict ORDER BY entry_id ASC
    -- Canonical identity barrier & linking for ALL transitions to SUBMITTED
    for v_entry_rec in
      select e.entry_id, e.project_id, e.first_work_date, e.employee_code, e.worker_details, e.worker_id
        from public.direct_entries e
       where e.submission_id = p_submission_id
         and e.deleted_at is null
         and e.voided_at is null
       order by e.entry_id asc
       for update
    loop
      v_effective_worker_id := v_entry_rec.worker_id;
      v_entry_cccd := case
        when coalesce(v_entry_rec.worker_details->'national_id'->>'state', 'omitted') = 'provided'
          then public.worker_identity_normalize_cccd_12(v_entry_rec.worker_details->'national_id'->>'value')
        else null
      end;

      if v_entry_cccd is not null then
        if not (v_entry_cccd = any(v_prelocked_cccds)) then
          raise exception 'submission version conflict' using errcode = 'PT409';
        end if;

        perform public.worker_identity__internal_assert_no_duplicate_episode(
          v_effective_worker_id,
          v_entry_rec.project_id,
          v_entry_rec.first_work_date,
          v_entry_rec.entry_id,
          p_submission_id,
          v_entry_cccd
        );

        v_inspect := public.worker_identity__internal_inspect_cccd(
          v_entry_cccd,
          p_exclude_entry_id => v_entry_rec.entry_id
        );

        if v_inspect->>'status' = 'NEEDS_RECONCILIATION' then
          raise exception 'WORKER_IDENTITY_REVIEW_REQUIRED' using errcode = 'PT409';
        end if;

        if v_entry_rec.worker_id is null then
          v_linked_worker_id := null;
          if v_inspect->>'status' = 'EXISTING_PROFILE' then
            v_linked_worker_id := (v_inspect->>'worker_id')::uuid;
          elsif pg_catalog.length(pg_catalog.btrim(coalesce(v_entry_rec.worker_details->>'display_name', ''))) between 1 and 256 then
            v_linked_worker_id := public.worker_identity__internal_link_entry(
              v_entry_rec.entry_id,
              v_entry_rec.employee_code,
              v_entry_rec.worker_details,
              p_app_user_id,
              'INTAKE_CREATE',
              false
            );
          end if;

          if v_linked_worker_id is not null then
            perform public.worker_identity__internal_assert_no_duplicate_episode(
              v_linked_worker_id,
              v_entry_rec.project_id,
              v_entry_rec.first_work_date,
              v_entry_rec.entry_id,
              p_submission_id,
              v_entry_cccd
            );

            v_before_guc_key := 'bi.worker_edit_history_before_' || pg_catalog.replace(v_entry_rec.entry_id::text, '-', '');
            v_had_before_guc := nullif(pg_catalog.current_setting(v_before_guc_key, true), '') is not null;

            perform pg_catalog.set_config('app.worker_identity_linking', 'true', true);
            update public.direct_entries
               set worker_id = v_linked_worker_id
             where entry_id = v_entry_rec.entry_id
               and worker_id is null;
            perform pg_catalog.set_config('app.worker_identity_linking', '', true);

            if not v_had_before_guc then
              perform pg_catalog.set_config(v_before_guc_key, '', true);
            end if;

            perform public.worker_identity__internal_register_entry_alias(
              v_linked_worker_id, v_entry_rec.entry_id, v_entry_rec.employee_code
            );
            v_effective_worker_id := v_linked_worker_id;
          end if;
        else
          perform public.worker_identity__internal_register_entry_alias(
            v_entry_rec.worker_id, v_entry_rec.entry_id, v_entry_rec.employee_code
          );
        end if;
      end if;

      if v_effective_worker_id is not null or v_entry_cccd is not null then
        perform public.worker_identity__internal_assert_no_duplicate_episode(
          v_effective_worker_id,
          v_entry_rec.project_id,
          v_entry_rec.first_work_date,
          v_entry_rec.entry_id,
          p_submission_id,
          v_entry_cccd
        );
      end if;
    end loop;
  end if;

  v_before := jsonb_build_object(
    'state', v_submission.state, 'version', v_submission.version,
    'submitted_at', v_submission.submitted_at
  );
  update public.direct_entry_submissions
     set state = p_target_state,
         version = version + 1
   where submission_id = p_submission_id;
  v_reason_id := null;
  insert into public.direct_entry_submission_revisions (
    submission_id, version, actor_user_id, reason_id, before_snapshot, after_snapshot
  ) values (
    p_submission_id, v_submission.version + 1, p_app_user_id, v_reason_id, v_before,
    jsonb_build_object(
      'state', p_target_state, 'version', v_submission.version + 1,
      'submitted_at', case when p_target_state = 'SUBMITTED' then now() else null end
    )
  ) returning revision_id into v_submission_revision_id;
  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref,
    scope_kind, scope_team_id, outcome, reason_id, submission_revision_id, changed_fields
  ) values (
    p_auth_subject, p_app_user_id, 'submission_transition', 'submission_create',
    p_submission_id::text, 'own', null, 'APPLIED', v_reason_id,
    v_submission_revision_id,
    array['state', 'version']
  );
  v_result := jsonb_build_object(
    'submission_id', p_submission_id,
    'state', p_target_state,
    'version', v_submission.version + 1
  );
  perform public.direct_entry_idempotency_finish(
    p_app_user_id, 'submission_transition', p_idempotency_key, v_result
  );
  return v_result;
end;
$function$;

revoke all on function public.direct_entry_transition_submission_apply(
  uuid, uuid, uuid, integer, text, text, text, integer
) from public, anon, authenticated, service_role;

-- C2. Drop retired duplicate-CCCD report, self-withdraw, and submission preflight RPCs
drop function if exists public.direct_entry_duplicate_cccd_report(uuid, uuid, integer, integer) restrict;
drop function if exists public.direct_entry_duplicate_cccd_report(uuid, uuid, integer, integer, boolean) restrict;
drop function if exists public.direct_entry_self_withdraw_duplicate_cccd(uuid, uuid, uuid, integer, text, text) restrict;
drop function if exists public.direct_entry_submission_duplicate_cccd_preflight(uuid, uuid, uuid) restrict;
drop function if exists public.direct_entry_submission_duplicate_cccd_state(uuid) restrict;
drop function if exists public.direct_entry_assert_duplicate_cccd_report_actor(uuid, uuid) restrict;

-- ---------------------------------------------------------------------------
-- D. Postcheck: 0 remaining duplicate clusters, retired RPCs absent, and
--    owner / SECURITY DEFINER / search_path / ACL invariants preserved
-- ---------------------------------------------------------------------------
do $postcheck$
declare
  v_remaining_clusters integer := 0;
  v_retired_sigs text[] := array[
    'public.direct_entry_duplicate_cccd_report(uuid, uuid, integer, integer)',
    'public.direct_entry_duplicate_cccd_report(uuid, uuid, integer, integer, boolean)',
    'public.direct_entry_self_withdraw_duplicate_cccd(uuid, uuid, uuid, integer, text, text)',
    'public.direct_entry_submission_duplicate_cccd_preflight(uuid, uuid, uuid)',
    'public.direct_entry_submission_duplicate_cccd_state(uuid)',
    'public.direct_entry_assert_duplicate_cccd_report_actor(uuid, uuid)'
  ];
  v_service_rpcs text[] := array[
    'public.direct_entry_read_projection(uuid, uuid, uuid)',
    'public.worker_identity_list_workers_filtered(uuid, text, uuid, text, text, text, integer, date, uuid, text, text, date, date, text, text, boolean)',
    'public.worker_identity_get_worker_directory_by_entry(uuid, text, uuid, text, date)'
  ];
  v_internal_secdef_fns text[] := array[
    'public.direct_entry_list_workers_search(text, uuid, uuid, text, text, uuid, text, text, integer, date, date, text, text)',
    'public.direct_entry_transition_submission_apply(uuid, uuid, uuid, integer, text, text, text, integer)'
  ];
  v_sig text;
  v_oid oid;
  v_proc_owner oid;
  v_base_owner_oid oid;
  v_base_owner name;
  v_base_owner_bypassrls boolean := false;
  v_can_set_owner boolean := false;
  v_rec record;
begin
  select count(*)::integer
    into v_remaining_clusters
    from (
      select public.direct_entry_canonical_national_id(e.worker_details->'national_id'->>'value'),
             e.project_id,
             e.first_work_date
        from public.direct_entries e
        join public.direct_entry_submissions s
          on s.submission_id = e.submission_id
       where s.state = 'SUBMITTED'
         and e.deleted_at is null
         and e.voided_at is null
         and e.worker_details->'national_id'->>'state' = 'provided'
         and public.direct_entry_canonical_national_id(e.worker_details->'national_id'->>'value') is not null
       group by 1, 2, 3
      having count(*) > 1
    ) dup;

  if v_remaining_clusters <> 0 then
    raise exception 'Eliminate duplicate CCCD postcheck failed: % active duplicate cluster(s) remain', v_remaining_clusters
      using errcode = '55000';
  end if;

  foreach v_sig in array v_retired_sigs loop
    if pg_catalog.to_regprocedure(v_sig) is not null then
      raise exception 'Eliminate duplicate CCCD postcheck failed: retired routine % still exists', v_sig
        using errcode = '55000';
    end if;
  end loop;

  select c.relowner, r.rolname, (r.rolsuper or r.rolbypassrls)
    into v_base_owner_oid, v_base_owner, v_base_owner_bypassrls
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entries'::pg_catalog.regclass;

  if v_base_owner is null or v_base_owner_oid is null or not coalesce(v_base_owner_bypassrls, false) then
    raise exception 'Eliminate duplicate CCCD postcheck failed: base owner missing or lacks BYPASSRLS'
      using errcode = '55000';
  end if;

  v_can_set_owner := pg_catalog.pg_has_role(current_user, v_base_owner_oid, 'SET');

  foreach v_sig in array v_service_rpcs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Eliminate duplicate CCCD postcheck failed: missing service RPC %', v_sig using errcode = '55000';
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
      raise exception 'Eliminate duplicate CCCD postcheck failed: definer/search_path/BYPASSRLS invalid on %', v_sig using errcode = '55000';
    end if;

    if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'Eliminate duplicate CCCD postcheck failed: RPC ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_internal_secdef_fns loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Eliminate duplicate CCCD postcheck failed: missing internal fn %', v_sig using errcode = '55000';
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
      raise exception 'Eliminate duplicate CCCD postcheck failed: internal definer/search_path/BYPASSRLS invalid on %', v_sig using errcode = '55000';
    end if;

    if pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE') then
      raise exception 'Eliminate duplicate CCCD postcheck failed: internal ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;
end
$postcheck$;

commit;

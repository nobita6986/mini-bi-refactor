-- =============================================================================
-- Migration #384: Transfer Smart Off-Date, CRM Step 4 Profile Normalization &
--                 Root Worker Profile Creator Metadata
-- (append-only forward migration; zero new RPC signatures; 100% backward compat)
--   1. public.direct_entry_read_projection(uuid, uuid, uuid):
--        Adds subsequent_episode_first_work_date, subsequent_episode_project_name,
--        and suggested_off_date (= greatest(first_work_date, least(today_vn, next_first_work_date)))
--        so Web, Android & iOS auto-default transfer off-date without overlap errors.
--   2. public.worker_identity_list_transfer_notifications(uuid, boolean, integer):
--        Adds target_first_work_date on each notification item.
--   3. public.worker_identity_get_profile(uuid, uuid, uuid, boolean):
--        Adds created_by_display_name when in_scope so RootWorkerProfileDetailDialog
--        shows who created an unassigned root profile and when.
--   4. public.crm_convert_tier1_by_cccd_v1(12 args):
--        Normalizes Vietnamese gender labels (Nam/Nữ/Khác -> MALE/FEMALE/OTHER),
--        auto-falls back phone to CRM contact primary phone, appends optional
--        secondary phone to crm_contact_phones, and safely backfills blank fields
--        on existing worker_profiles when matched by CCCD.
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: direct_entry_read_projection — add subsequent episode & suggested_off_date
-- =============================================================================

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
  v_canonical_worker_id uuid := null;
  v_cccd_12 text := null;
  v_loan_home_project_name text := null;
  v_active_loan_out_project_name text := null;
  v_pending_loan_target_entry_id uuid := null;
  v_pending_loan_target_project_name text := null;
  v_subsequent_episode_first_work_date date := null;
  v_subsequent_episode_project_name text := null;
  v_suggested_off_date date := null;
  v_auth_date date := public.direct_entry_authorization_date();
  v_scope text;
  v_result jsonb;
  v_pii boolean;
  v_payment boolean;
  v_documents boolean;
  v_is_full_admin boolean := false;
  v_team_leader_team_id uuid := null;
  v_can_direct_edit boolean := false;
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

  begin
    perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);
    v_is_full_admin := true;
  exception when insufficient_privilege then
    v_is_full_admin := false;
  end;

  begin
    v_team_leader_team_id := public.direct_entry_assert_team_leader_current_team(
      p_auth_subject, p_app_user_id, null
    );
  exception when insufficient_privilege then
    v_team_leader_team_id := null;
  end;

  v_can_direct_edit := (
    v_sub_state in ('DRAFT', 'SUBMITTED')
    and v_entry.voided_at is null
    and public.direct_entry_resolve_direct_edit_authority(
      p_auth_subject,
      p_app_user_id,
      v_entry.created_by_user_id,
      v_entry.team_id,
      v_entry.project_id,
      v_is_full_admin,
      v_team_leader_team_id
    ) is not null
  );

  if v_entry.worker_id is not null then
    select wp.worker_code
      into v_worker_code
      from public.worker_profiles wp
     where wp.worker_id = v_entry.worker_id;

    v_canonical_worker_id := coalesce(
      public.worker_identity__internal_resolve_canonical_worker_id(v_entry.worker_id),
      v_entry.worker_id
    );
    select wp.national_id_normalized
      into v_cccd_12
      from public.worker_profiles wp
     where wp.worker_id = v_canonical_worker_id
       and wp.national_id_kind = 'CCCD_12'
       and wp.voided_at is null;
  end if;

  if v_cccd_12 is null
     and coalesce(v_entry.worker_details->'national_id'->>'state', 'omitted') = 'provided' then
    v_cccd_12 := public.worker_identity_normalize_cccd_12(
      v_entry.worker_details->'national_id'->>'value'
    );
  end if;

  -- Compute earliest subsequent active (ON) non-loan episode for transfer smart off-date default
  if coalesce(v_entry.assignment_kind, 'STANDARD') <> 'TEMPORARY_LOAN'
     and v_entry.voided_at is null
     and (v_canonical_worker_id is not null or v_cccd_12 is not null) then
    select e.first_work_date,
           coalesce(prj.display_name, e.project_id)
      into v_subsequent_episode_first_work_date,
           v_subsequent_episode_project_name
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
       and coalesce(e.assignment_kind, 'STANDARD') <> 'TEMPORARY_LOAN'
       and s.state in ('SUBMITTED', 'REVIEW')
       and e.entry_id <> v_entry.entry_id
       and st.status = 'ON'
       and (
         e.transfer_source_entry_id = v_entry.entry_id
         or (
           e.first_work_date >= v_entry.first_work_date
           and (
             (
               v_canonical_worker_id is not null
               and (
                 e.worker_id = v_canonical_worker_id
                 or exists (
                   select 1
                     from public.worker_profiles wp_alias
                    where wp_alias.worker_id = e.worker_id
                      and wp_alias.merged_into_worker_id = v_canonical_worker_id
                 )
               )
             )
             or (
               v_cccd_12 is not null
               and coalesce(e.worker_details->'national_id'->>'state', 'omitted') = 'provided'
               and public.worker_identity_normalize_cccd_12(e.worker_details->'national_id'->>'value') = v_cccd_12
             )
           )
         )
       )
     order by (e.transfer_source_entry_id = v_entry.entry_id) desc,
              e.first_work_date asc,
              e.entry_id asc
     limit 1;

    if v_subsequent_episode_first_work_date is not null then
      v_suggested_off_date := greatest(
        v_entry.first_work_date,
        least(v_auth_date, v_subsequent_episode_first_work_date)
      );
    end if;
  end if;

  if v_entry.loan_home_entry_id is not null then
    select hp.display_name
      into v_loan_home_project_name
      from public.direct_entries he
      join public.direct_entry_projects hp
        on hp.project_id = he.project_id
     where he.entry_id = v_entry.loan_home_entry_id;
  end if;

  select hl.active_loan_out_project_name,
         hl.pending_loan_target_entry_id,
         hl.pending_loan_target_project_name
    into v_active_loan_out_project_name,
         v_pending_loan_target_entry_id,
         v_pending_loan_target_project_name
    from public.worker_identity__internal_home_entry_loan_state(v_entry.entry_id) hl;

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
    'assignment_kind', v_entry.assignment_kind,
    'loan_home_entry_id', v_entry.loan_home_entry_id,
    'loan_home_project_name', v_loan_home_project_name,
    'counts_for_recruitment_kpi', v_entry.counts_for_recruitment_kpi,
    'active_loan_out_project_name', v_active_loan_out_project_name,
    'pending_loan_target_entry_id', v_pending_loan_target_entry_id,
    'pending_loan_target_project_name', v_pending_loan_target_project_name,
    'subsequent_episode_first_work_date', case
      when v_subsequent_episode_first_work_date is not null
        then pg_catalog.to_char(v_subsequent_episode_first_work_date, 'YYYY-MM-DD')
      else null
    end,
    'subsequent_episode_project_name', v_subsequent_episode_project_name,
    'suggested_off_date', case
      when v_suggested_off_date is not null
        then pg_catalog.to_char(v_suggested_off_date, 'YYYY-MM-DD')
      else null
    end,
    'is_borrowed_id', v_entry.is_borrowed_id,
    'borrowed_holder_full_name', case when v_entry.is_borrowed_id then v_entry.borrowed_holder_full_name else null end,
    'borrowed_holder_cccd_masked', case
      when v_entry.is_borrowed_id then public.direct_entry__internal_mask_borrowed_cccd(v_entry.borrowed_holder_cccd_normalized)
      else null
    end,
    'borrowed_holder_cccd', case
      when v_pii and v_entry.is_borrowed_id then v_entry.borrowed_holder_cccd_normalized
      else null
    end,
    'can_self_withdraw', false,
    'allowed_actions', jsonb_build_object('direct_edit', v_can_direct_edit),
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

-- =============================================================================
-- SECTION 2: worker_identity_list_transfer_notifications — add target_first_work_date
-- =============================================================================

create or replace function public.worker_identity_list_transfer_notifications(
  p_actor_app_user_id uuid,
  p_include_resolved boolean default false,
  p_limit integer default 30
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_limit integer := coalesce(p_limit, 30);
  v_unread_count integer := 0;
  v_items jsonb := '[]'::jsonb;
begin
  if p_actor_app_user_id is null
     or public.direct_entry_authz__internal_is_external_account(p_actor_app_user_id)
     or not exists (
       select 1
         from public.direct_entry_app_users u
        where u.app_user_id = p_actor_app_user_id
          and u.enabled
     ) then
    raise exception 'actor mapping denied' using errcode = '42501';
  end if;

  if v_limit < 1 or v_limit > 100 then
    raise exception 'NOTIFICATION_LIMIT_INVALID' using errcode = '22023';
  end if;

  select count(*)::integer
    into v_unread_count
    from public.worker_identity_transfer_notifications n
   where n.recipient_app_user_id = p_actor_app_user_id
     and n.resolved_at is null
     and n.read_at is null
     and n.channel_state in ('IN_APP_READY', 'OUTBOX_PENDING', 'DELIVERED', 'FAILED');

  with selected as (
    select n.*,
           coalesce(tp.display_name, n.target_project_id) as target_project_name,
           coalesce(te.loan_counts_for_recruitment_kpi, true) as loan_counts_for_recruitment_kpi,
           te.first_work_date as target_first_work_date
      from public.worker_identity_transfer_notifications n
      left join public.direct_entry_projects tp
        on tp.project_id = n.target_project_id
      left join public.direct_entries te
        on te.entry_id = n.target_entry_id
     where n.recipient_app_user_id = p_actor_app_user_id
       and (coalesce(p_include_resolved, false) or n.resolved_at is null)
     order by (n.resolved_at is not null) asc,
              (n.read_at is not null) asc,
              n.created_at desc,
              n.notification_id desc
     limit v_limit
  )
  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'notification_id', s.notification_id,
        'event_key', s.event_key,
        'worker_id', s.worker_id,
        'source_entry_id', s.source_entry_id,
        'source_project_id', s.source_project_id,
        'source_project_name', s.source_project_name,
        'target_entry_id', s.target_entry_id,
        'target_project_id', s.target_project_id,
        'target_project_name', s.target_project_name,
        'target_first_work_date', case
          when s.target_first_work_date is not null
            then pg_catalog.to_char(s.target_first_work_date, 'YYYY-MM-DD')
          else null
        end,
        'notification_kind', s.notification_kind,
        'loan_counts_for_recruitment_kpi', s.loan_counts_for_recruitment_kpi,
        'worker_display_name', s.worker_display_name,
        'action_summary', s.action_summary,
        'deep_link_path', s.deep_link_path,
        'channel_state', s.channel_state,
        'read_at', case
          when s.read_at is not null
            then pg_catalog.to_char(s.read_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
          else null
        end,
        'resolved_at', case
          when s.resolved_at is not null
            then pg_catalog.to_char(s.resolved_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
          else null
        end,
        'resolution_reason', s.resolution_reason,
        'created_at', pg_catalog.to_char(s.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      )
      order by (s.resolved_at is not null) asc,
               (s.read_at is not null) asc,
               s.created_at desc,
               s.notification_id desc
    ),
    '[]'::jsonb
  )
    into v_items
    from selected s;

  return pg_catalog.jsonb_build_object(
    'unread_count', v_unread_count,
    'items', v_items
  );
end;
$function$;

revoke all on function public.worker_identity_list_transfer_notifications(uuid, boolean, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_list_transfer_notifications(uuid, boolean, integer)
  to service_role;

-- =============================================================================
-- SECTION 3: worker_identity_get_profile — add created_by_display_name when in_scope
-- =============================================================================

create or replace function public.worker_identity_get_profile(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_worker_id uuid,
  p_include_revisions boolean default false
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_canonical_id uuid;
  v_summary jsonb;
  v_can_intake boolean := false;
  v_in_scope boolean := false;
  v_can_full_phone boolean := false;
  v_revisions jsonb := null;
  v_created_by_display_name text := null;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  if p_worker_id is null then
    raise exception 'WORKER_PROFILE_ID_REQUIRED' using errcode = '22023';
  end if;

  v_canonical_id := public.worker_identity__internal_resolve_canonical_worker_id(p_worker_id);
  if v_canonical_id is null then
    raise exception 'WORKER_PROFILE_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_can_intake := public.worker_identity__internal_can_intake(p_auth_subject, p_app_user_id);
  v_in_scope := public.worker_identity__internal_can_view_profile(p_auth_subject, p_app_user_id, v_canonical_id);
  if not (v_can_intake or v_in_scope) then
    raise exception 'WORKER_PROFILE_ACCESS_DENIED' using errcode = '42501';
  end if;

  v_can_full_phone := public.worker_identity__internal_can_view_full_phone(p_auth_subject, p_app_user_id, v_canonical_id);
  v_summary := public.worker_identity__internal_build_profile_summary(
    p_auth_subject,
    p_app_user_id,
    v_canonical_id,
    false
  );

  if v_in_scope then
    select coalesce(
             recruiter.display_name,
             nullif(pg_catalog.btrim(u.display_name), '')
           )
      into v_created_by_display_name
      from public.worker_profiles wp
      left join public.direct_entry_app_users u
        on u.app_user_id = wp.created_by_user_id
      left join lateral (
        select r.display_name
          from public.direct_entry_app_user_recruiter_links l
          join public.recruiters r on r.recruiter_id = l.recruiter_id
         where l.app_user_id = u.app_user_id
           and l.verified
           and l.is_current
         order by l.valid_from desc, l.link_id desc
         limit 1
      ) recruiter on true
     where wp.worker_id = v_canonical_id;
  else
    v_summary := v_summary || pg_catalog.jsonb_build_object(
      'national_id', null,
      'date_of_birth', null,
      'address', null,
      'national_id_issued_at', null,
      'national_id_issued_place', null,
      'episode_count', (
        select count(*)::integer
          from public.direct_entries e
         where e.worker_id = v_canonical_id
           and e.deleted_at is null
           and e.voided_at is null
      )
    );
  end if;

  if coalesce(p_include_revisions, false) then
    if v_in_scope then
      select coalesce(
               pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object(
                   'revision_id', r.revision_id,
                   'version', r.version,
                   'source_flow', r.source_flow,
                   'actor_user_id', r.actor_user_id,
                   'actor_display_name', u.display_name,
                   'changed_fields', pg_catalog.to_jsonb(r.changed_fields),
                   'before_snapshot', public.worker_identity__internal_mask_revision_snapshot(
                     r.before_snapshot,
                     not v_can_full_phone,
                     (not v_can_intake or not v_in_scope)
                   ),
                   'after_snapshot', public.worker_identity__internal_mask_revision_snapshot(
                     r.after_snapshot,
                     not v_can_full_phone,
                     (not v_can_intake or not v_in_scope)
                   ),
                   'reason_id', r.reason_id,
                   'reason_note', r.reason_note,
                   'created_at', r.created_at
                 )
                 order by r.version desc
               ),
               '[]'::jsonb
             )
        into v_revisions
        from (
          select rev.*
            from public.worker_profile_revisions rev
           where rev.worker_id = v_canonical_id
           order by rev.version desc
           limit 100
        ) r
        left join public.direct_entry_app_users u
          on u.app_user_id = r.actor_user_id;
    else
      v_revisions := '[]'::jsonb;
    end if;
  end if;

  return (v_summary - 'active_episodes') || pg_catalog.jsonb_build_object(
    'requested_worker_id', p_worker_id,
    'merged_from_worker_id', case when v_canonical_id <> p_worker_id then p_worker_id else null end,
    'created_by_display_name', v_created_by_display_name,
    'episodes', v_summary->'active_episodes',
    'revisions', v_revisions
  );
end;
$function$;

revoke all on function public.worker_identity_get_profile(uuid, uuid, uuid, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_get_profile(uuid, uuid, uuid, boolean)
  to service_role;

-- =============================================================================
-- SECTION 4: crm_convert_tier1_by_cccd_v1 — gender normalization, primary phone
--            auto-fallback, optional secondary phone persistence & safe backfill
-- =============================================================================

create or replace function public.crm_convert_tier1_by_cccd_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_care_cycle_id uuid,
  p_cccd text default null,
  p_display_name text default null,
  p_date_of_birth date default null,
  p_gender text default null,
  p_phone text default null,
  p_address text default null,
  p_target_project_id text default null,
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
  v_op text := 'CONVERT_TIER1_BY_CCCD';
  v_raw_cccd text := nullif(pg_catalog.btrim(p_cccd), '');
  v_cccd text := null;
  v_display_name text := nullif(
    pg_catalog.regexp_replace(
      pg_catalog.btrim(normalize(coalesce(p_display_name, ''), NFC)),
      '\s+',
      ' ',
      'g'
    ),
    ''
  );
  v_raw_gender text := nullif(pg_catalog.btrim(p_gender), '');
  v_gender text := null;
  v_phone text := null;
  v_contact_primary_phone text := null;
  v_effective_phone text := null;
  v_address text := nullif(pg_catalog.btrim(p_address), '');
  v_project_id text := nullif(pg_catalog.btrim(p_target_project_id), '');
  v_effective_project_id text;
  v_note text := nullif(pg_catalog.btrim(p_note), '');
  v_cycle public.crm_care_cycles%rowtype;
  v_contact public.crm_contacts%rowtype;
  v_linked_root_id uuid := null;
  v_linked_wp public.worker_profiles%rowtype;
  v_linked_has_cccd_12 boolean := false;
  v_inspect jsonb;
  v_created_profile jsonb;
  v_worker_id uuid;
  v_worker_code text;
  v_created_new_worker boolean := false;
  v_link_idem text;
  v_conversion jsonb;
  v_hash text;
  v_replayed jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  if p_care_cycle_id is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_raw_cccd is not null then
    v_cccd := public.worker_identity_normalize_cccd_12(v_raw_cccd);
    if v_cccd is null then
      raise exception 'WORKER_CCCD_12_INVALID' using errcode = '22023';
    end if;
  end if;
  if coalesce(p_display_name, '') ~ '[\x00-\x1F\x7F]'
     or (v_display_name is not null and pg_catalog.char_length(v_display_name) > 256) then
    raise exception 'WORKER_DISPLAY_NAME_INVALID' using errcode = '22023';
  end if;
  if p_phone is not null and pg_catalog.btrim(p_phone) <> '' then
    v_phone := public.crm__internal_normalize_phone(p_phone);
    if v_phone is null then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
  end if;
  if v_raw_gender is not null then
    if pg_catalog.char_length(v_raw_gender) > 32 or v_raw_gender ~ '[\x00-\x1F\x7F]' then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
    v_gender := case pg_catalog.upper(v_raw_gender)
      when 'MALE' then 'MALE'
      when 'NAM' then 'MALE'
      when 'FEMALE' then 'FEMALE'
      when 'NỮ' then 'FEMALE'
      when 'NU' then 'FEMALE'
      when 'OTHER' then 'OTHER'
      when 'KHÁC' then 'OTHER'
      when 'KHAC' then 'OTHER'
      else v_raw_gender
    end;
  end if;
  if v_address is not null and (pg_catalog.char_length(v_address) > 500 or v_address ~ '[\x00-\x1F\x7F]') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_note is not null and pg_catalog.char_length(v_note) > 1000 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_project_id is not null and not exists (select 1 from public.direct_entry_projects p where p.project_id = v_project_id) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'care_cycle_id', p_care_cycle_id,
      'cccd', v_cccd,
      'display_name', v_display_name,
      'date_of_birth', p_date_of_birth,
      'gender', v_gender,
      'phone', v_phone,
      'address', v_address,
      'target_project_id', v_project_id,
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

  v_effective_project_id := coalesce(v_project_id, v_cycle.target_project_id);
  if v_effective_project_id is null then
    raise exception 'TARGET_PROJECT_REQUIRED' using errcode = 'PT400';
  end if;

  select ct.*
    into v_contact
    from public.crm_contacts ct
   where ct.contact_id = v_cycle.contact_id;

  -- Resolve CRM contact's active primary phone as automatic default
  select cp.phone_normalized
    into v_contact_primary_phone
    from public.crm_contact_phones cp
   where cp.contact_id = v_cycle.contact_id
     and cp.active = true
   order by cp.is_primary desc, cp.created_at asc
   limit 1;

  v_effective_phone := coalesce(v_phone, v_contact_primary_phone);

  -- If user supplied an extra/alternate phone, also persist it as a secondary active phone on the CRM contact
  if v_phone is not null
     and not exists (
       select 1
         from public.crm_contact_phones cp
        where cp.contact_id = v_cycle.contact_id
          and cp.phone_normalized = v_phone
          and cp.active = true
     ) then
    insert into public.crm_contact_phones (
      contact_id, phone_normalized, is_primary, is_shared, active
    ) values (
      v_cycle.contact_id,
      v_phone,
      (v_contact_primary_phone is null),
      false,
      true
    )
    on conflict do nothing;
  end if;

  if v_contact.worker_id is not null then
    v_linked_root_id := coalesce(
      public.crm__internal_resolve_root_worker_id(v_contact.worker_id),
      v_contact.worker_id
    );
    select wp.*
      into v_linked_wp
      from public.worker_profiles wp
     where wp.worker_id = v_linked_root_id;

    v_linked_has_cccd_12 := coalesce(
      v_linked_wp.worker_id is not null
      and v_linked_wp.national_id_kind = 'CCCD_12'
      and v_linked_wp.national_id_normalized ~ '^[0-9]{12}$',
      false
    );
  end if;

  if v_cccd is null then
    if not v_linked_has_cccd_12 then
      raise exception 'WORKER_CCCD_12_INVALID' using errcode = '22023';
    end if;
    v_cccd := v_linked_wp.national_id_normalized;
    v_display_name := coalesce(v_display_name, v_linked_wp.display_name);
    v_worker_id := v_linked_wp.worker_id;
    v_worker_code := v_linked_wp.worker_code;
    v_created_new_worker := false;
  else
    if v_display_name is null and v_linked_wp.worker_id is not null then
      v_display_name := v_linked_wp.display_name;
    end if;
    if v_display_name is null then
      raise exception 'WORKER_DISPLAY_NAME_INVALID' using errcode = '22023';
    end if;

    perform pg_catalog.pg_advisory_xact_lock(
      public.worker_identity_cccd_lock_key(v_cccd)
    );

    v_inspect := public.worker_identity__internal_inspect_cccd(p_cccd_12 => v_cccd);

    if v_inspect->>'status' = 'NEEDS_RECONCILIATION' then
      raise exception 'WORKER_IDENTITY_REVIEW_REQUIRED'
        using errcode = 'PT409',
              detail = v_inspect::text;
    elsif v_inspect->>'status' = 'EXISTING_PROFILE' then
      v_worker_id := (v_inspect->>'worker_id')::uuid;
      v_worker_code := v_inspect->>'worker_code';
      v_created_new_worker := false;

      -- Safely backfill only blank fields on existing profile without overwriting verified values
      update public.worker_profiles wp
         set date_of_birth = coalesce(wp.date_of_birth, p_date_of_birth),
             gender = coalesce(wp.gender, v_gender),
             phone = coalesce(nullif(pg_catalog.btrim(wp.phone), ''), v_effective_phone),
             address = coalesce(nullif(pg_catalog.btrim(wp.address), ''), v_address),
             updated_by_user_id = p_app_user_id,
             version = wp.version + 1
       where wp.worker_id = v_worker_id
         and (
           (wp.date_of_birth is null and p_date_of_birth is not null)
           or (wp.gender is null and v_gender is not null)
           or (nullif(pg_catalog.btrim(wp.phone), '') is null and v_effective_phone is not null)
           or (nullif(pg_catalog.btrim(wp.address), '') is null and v_address is not null)
         );
    else
      begin
        v_created_profile := public.worker_identity_create_profile_guarded(
          p_identity_status => 'VERIFIED',
          p_display_name => v_display_name,
          p_national_id => v_cccd,
          p_national_id_kind => 'CCCD_12',
          p_date_of_birth => p_date_of_birth,
          p_gender => v_gender,
          p_phone => v_effective_phone,
          p_address => v_address,
          p_actor_user_id => p_app_user_id,
          p_source_flow => 'INTAKE_CREATE',
          p_reason_note => 'CRM Tier 1 CCCD conversion'
        );
        v_worker_id := (v_created_profile->>'worker_id')::uuid;
        v_worker_code := v_created_profile->>'worker_code';
        v_created_new_worker := true;
      exception
        when unique_violation then
          v_inspect := public.worker_identity__internal_inspect_cccd(p_cccd_12 => v_cccd);
          if v_inspect->>'status' <> 'EXISTING_PROFILE' then
            raise exception 'WORKER_IDENTITY_DUPLICATE_CCCD' using errcode = 'PT409';
          end if;
          v_worker_id := (v_inspect->>'worker_id')::uuid;
          v_worker_code := v_inspect->>'worker_code';
          v_created_new_worker := false;
      end;
    end if;
  end if;

  v_link_idem := 'c1_' || pg_catalog.encode(
    pg_catalog.sha256(
      pg_catalog.convert_to(v_scope || ':' || pg_catalog.btrim(p_idempotency_key), 'UTF8')
    ),
    'hex'
  );

  v_conversion := public.crm_link_tier1_worker_conversion_v1(
    p_auth_subject => p_auth_subject,
    p_app_user_id => p_app_user_id,
    p_care_cycle_id => p_care_cycle_id,
    p_worker_id => v_worker_id,
    p_target_project_id => v_effective_project_id,
    p_note => v_note,
    p_idempotency_key => v_link_idem
  );

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'conversion', v_conversion - 'replayed',
      'worker_id', v_worker_id,
      'worker_code', v_worker_code,
      'created_new_worker', v_created_new_worker
    )
  );
end;
$function$;

revoke all on function public.crm_convert_tier1_by_cccd_v1(
  uuid, uuid, uuid, text, text, date, text, text, text, text, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_convert_tier1_by_cccd_v1(
  uuid, uuid, uuid, text, text, date, text, text, text, text, text, text
) to service_role;

commit;

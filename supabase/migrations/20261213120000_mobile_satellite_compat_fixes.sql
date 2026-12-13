-- =============================================================================
-- Migration #343: Mobile & Satellite Backward Compatibility Fixes (PR #107)
--   1. [P1 #048] Add allowed_actions: { direct_edit: boolean } to
--      public.direct_entry_read_projection so mobile clients (mini-bi-ios)
--      accurately distinguish direct-edit authority from change-request flow.
--   2. [P1 #049] Allow authorized entry readers & Project Managers (QLDA)
--      holding document_view to download CCCD_FRONT / CCCD_BACK and entry
--      documents (including inherited worker CCCD documents) via
--      public.direct_entry_assert_document_download_access &
--      public.direct_entry_document_direct_context while remaining fail-closed.
--   3. [P1 #050] Evaluate direct-edit authority (team_leader / project_manager /
--      privileged_*) BEFORE the self-created SUBMITTED 'own' shortcut in
--      public.direct_entry_assert_document_upload_access so Team Leaders can
--      upload supplemental documents (with reason) on self-created entries.
--   4. [P1 #134] Normalize recorded_at (and non-null checkout_at) to 3-digit
--      millisecond UTC ISO (.MS"Z") in public.worker_attendance_list_history,
--      matching worker_attendance_record_punch and eliminating the +16m39s
--      microsecond parse offset on vieclammienbac-android vc12..vc17.
--   5. [P1 #065] Protect existing worker phone numbers from masked '***',
--      empty/null, or 3-4 digit masked-stub overwrites in
--      public.worker_identity_update_profile_intake when caller lacks full-phone
--      view permission (not v_can_view_full_phone) and current phone IS NOT NULL.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. [P1 #048] public.direct_entry_read_projection
--    Baseline: 20261211220000_worker_identity_temporary_loan_secondment.sql:2777
-- -----------------------------------------------------------------------------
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
  v_loan_home_project_name text := null;
  v_active_loan_out_project_name text := null;
  v_pending_loan_target_entry_id uuid := null;
  v_pending_loan_target_project_name text := null;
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

-- -----------------------------------------------------------------------------
-- 2. [P1 #049] public.direct_entry_assert_document_download_access &
--              public.direct_entry_document_direct_context
--    Baselines:
--      - 20261019100000_hf_duplicate_entry_void_and_directory_document_download.sql:28
--      - 20261206120000_worker_identity_phase4_web_contract_rpcs.sql:2022
-- -----------------------------------------------------------------------------
create or replace function public.direct_entry_assert_document_download_access(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_entry_id uuid,
  p_document_id uuid,
  p_entry_owner uuid,
  p_team_id uuid,
  p_resource_scope_date date
)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_scope text;
begin
  -- Preserve the original draft guard first.
  begin
    return public.direct_entry_assert_draft_access(
      p_auth_subject, p_app_user_id, p_entry_owner, p_team_id, p_resource_scope_date
    );
  exception when insufficient_privilege then
    -- Allow downloading entry documents (CCCD_FRONT, CCCD_BACK, EMPLOYMENT_CONTRACT,
    -- excluding WORKER_PORTRAIT which uses private preview) as well as inherited
    -- worker CCCD documents across non-deleted, non-voided episodes of the same worker_id
    -- when the actor holds a valid entry read scope.
    if not exists (
      select 1
        from public.direct_entries e
       where e.entry_id = p_entry_id
         and e.deleted_at is null
         and (
           exists (
             select 1
               from public.direct_entry_document_versions d
              where d.document_id = p_document_id
                and d.candidate_id = e.candidate_id
                and d.document_type <> 'WORKER_PORTRAIT'
           )
           or (
             e.worker_id is not null
             and exists (
               select 1
                 from public.direct_entry_document_versions d
                 join public.direct_entries src
                   on src.candidate_id = d.candidate_id
                where d.document_id = p_document_id
                  and d.document_type in ('CCCD_FRONT', 'CCCD_BACK')
                  and src.worker_id = e.worker_id
                  and src.entry_id <> e.entry_id
                  and src.deleted_at is null
                  and src.voided_at is null
             )
           )
         )
    ) then
      raise exception 'document download scope denied' using errcode = '42501';
    end if;

    v_scope := public.direct_entry_resolve_submission_read_scope(
      p_auth_subject, p_app_user_id, p_entry_id
    );
    if v_scope is null and p_entry_owner = p_app_user_id
       and exists (
         select 1
           from public.direct_entry_cccd_reconciliations r
          where r.entry_id = p_entry_id
       ) then
      v_scope := 'own';
    end if;
    if v_scope is null then
      begin
        v_scope := public.direct_entry_assert_entry_access(
          p_auth_subject, p_app_user_id, 'entry_privileged_edit',
          p_entry_owner, p_team_id, p_resource_scope_date
        );
      exception when insufficient_privilege then
        v_scope := null;
      end;
    end if;
    if v_scope is null then
      raise exception 'document download scope denied' using errcode = '42501';
    end if;
    return v_scope;
  end;
end;
$function$;

revoke all on function public.direct_entry_assert_document_download_access(
  uuid, uuid, uuid, uuid, uuid, uuid, date
) from public, anon, authenticated, service_role;

create or replace function public.direct_entry_document_direct_context(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_entry_id uuid,
  p_document_id uuid,
  p_purpose text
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
  v_document public.direct_entry_document_versions%rowtype;
  v_doc_is_inherited boolean := false;
  v_scope text;
  v_latest public.direct_entry_document_events%rowtype;
begin
  if p_purpose not in ('finalize', 'download', 'preview', 'cccd_preview') then
    raise exception 'invalid document context purpose' using errcode = '22023';
  end if;
  select * into v_entry from public.direct_entries
   where entry_id = p_entry_id and deleted_at is null;
  if not found then
    raise exception 'entry not found' using errcode = 'P0002';
  end if;

  if p_purpose = 'finalize' then
    perform public.direct_entry_assert_document_upload_access(
      p_auth_subject, p_app_user_id, p_entry_id
    );
  else
    -- Resolve document (own candidate first; identity-doc fallback across same worker_id non-voided non-deleted episodes)
    select * into v_document from public.direct_entry_document_versions d
     where d.document_id = p_document_id and d.candidate_id = v_entry.candidate_id;

    if not found and v_entry.worker_id is not null then
      select d.*
        into v_document
        from public.direct_entry_document_versions d
        join public.direct_entries src
          on src.candidate_id = d.candidate_id
       where d.document_id = p_document_id
         and d.document_type in ('CCCD_FRONT', 'CCCD_BACK', 'WORKER_PORTRAIT')
         and src.worker_id = v_entry.worker_id
         and src.entry_id <> v_entry.entry_id
         and src.deleted_at is null
         and src.voided_at is null
       limit 1;
      if found then
        v_doc_is_inherited := true;
      end if;
    end if;

    if p_purpose = 'download' then
      v_scope := public.direct_entry_assert_document_download_access(
        p_auth_subject, p_app_user_id, v_entry.entry_id, p_document_id, v_entry.created_by_user_id,
        v_entry.team_id, v_entry.first_work_date
      );
    elsif p_purpose = 'cccd_preview' then
      if v_document.document_id is null or v_document.document_type not in ('CCCD_FRONT', 'CCCD_BACK') then
        raise exception 'document is not a CCCD image' using errcode = 'P0002';
      end if;
      v_scope := public.direct_entry_resolve_submission_read_scope(
        p_auth_subject, p_app_user_id, v_entry.entry_id
      );
      if v_scope is null and v_entry.created_by_user_id = p_app_user_id
         and exists (
           select 1
             from public.direct_entry_cccd_reconciliations r
            where r.entry_id = v_entry.entry_id
         ) then
        v_scope := 'own';
      end if;
      if v_scope is null then
        v_scope := public.direct_entry_assert_entry_access(
          p_auth_subject, p_app_user_id, 'document_view',
          v_entry.created_by_user_id, v_entry.team_id, v_entry.first_work_date
        );
      end if;
    else
      if v_document.document_id is null then
        raise exception 'document not found' using errcode = 'P0002';
      end if;
      if v_document.document_type <> 'WORKER_PORTRAIT' then
        raise exception 'private preview is portrait-only' using errcode = 'P0002';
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
    end if;

    select coalesce(u.authz_managed, false)
      into v_authz_managed
      from public.direct_entry_app_users u
     where u.app_user_id = p_app_user_id;

    if not coalesce(v_authz_managed, false) or not (
      public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'document_view', 'ALL', null)
      or (
        (v_scope = 'own' or v_entry.created_by_user_id = p_app_user_id)
        and public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'document_view', 'OWN', null)
      )
      or (
        v_scope in ('team', 'team_review', 'all')
        and v_entry.team_id is not null
        and public.direct_entry_authz__internal_has_paired_capability(
          p_app_user_id, 'document_view', 'CONTEXT_TEAM', v_entry.team_id::text
        )
      )
      or (
        v_scope in ('team', 'team_review')
        and public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'document_view', 'OWN', null)
      )
      or (
        v_scope in ('project', 'all')
        and public.direct_entry_authz__internal_has_paired_capability(
          p_app_user_id, 'document_view', 'CONTEXT_PROJECT', v_entry.project_id
        )
      )
      or (
        v_scope = 'project'
        and public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'document_view', 'OWN', null)
      )
      or (
        v_scope = 'recruited'
        and public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'document_view', 'OWN', null)
      )
    ) then
      raise exception 'document view denied' using errcode = '42501';
    end if;
  end if;

  if p_purpose = 'finalize' then
    select * into v_document from public.direct_entry_document_versions d
     where d.document_id = p_document_id and d.candidate_id = v_entry.candidate_id;
    if not found then
      raise exception 'document not found' using errcode = 'P0002';
    end if;
  elsif v_document.document_id is null then
    raise exception 'document not found' using errcode = 'P0002';
  end if;

  select * into v_latest from public.direct_entry_document_events e
   where e.document_id = p_document_id order by e.version desc limit 1;
  if p_purpose = 'download' and v_document.document_type = 'WORKER_PORTRAIT' then
    raise exception 'portrait requires private preview' using errcode = 'P0002';
  end if;
  if p_purpose = 'preview' and (
    v_document.document_type <> 'WORKER_PORTRAIT'
    or (
      not v_doc_is_inherited
      and not exists (
        select 1 from public.direct_entry_current_documents cd
         where cd.document_id = p_document_id
           and cd.candidate_id = v_entry.candidate_id
           and cd.document_type = 'WORKER_PORTRAIT'
      )
    )
    or (
      v_doc_is_inherited
      and (
        exists (
          select 1 from public.direct_entry_current_documents own_cd
           where own_cd.candidate_id = v_entry.candidate_id
             and own_cd.document_type = 'WORKER_PORTRAIT'
        )
        or not exists (
          select 1 from public.direct_entry_current_documents cd
           where cd.document_id = p_document_id
             and cd.candidate_id = v_document.candidate_id
             and cd.document_type = 'WORKER_PORTRAIT'
        )
      )
    )
  ) then
    raise exception 'portrait is not current' using errcode = 'P0002';
  end if;
  if p_purpose in ('download', 'preview', 'cccd_preview') and not (
    v_latest.upload_status = 'READY' and v_latest.validation_status = 'VALIDATED'
    and v_latest.scan_status in ('CLEAN', 'NOT_REQUIRED')
  ) then
    raise exception 'document not eligible' using errcode = 'P0002';
  end if;
  return jsonb_build_object(
    'document_id', v_document.document_id, 'document_type', v_document.document_type,
    'version', v_document.version, 'storage_key', v_document.storage_key,
    'size_bytes', coalesce((
      select o.size_bytes from public.direct_entry_document_objects o
       where o.document_id = v_document.document_id
    ), v_document.size_bytes),
    'mime_type', v_document.mime_type,
    'checksum_sha256', (
      select o.checksum_sha256 from public.direct_entry_document_objects o
       where o.document_id = v_document.document_id
    ),
    'upload_status', v_latest.upload_status, 'scan_status', v_latest.scan_status,
    'validation_status', v_latest.validation_status, 'entry_version', v_entry.version
  );
end;
$function$;

revoke all on function public.direct_entry_document_direct_context(uuid, uuid, uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_document_direct_context(uuid, uuid, uuid, uuid, text)
  to service_role;

-- -----------------------------------------------------------------------------
-- 3. [P1 #050] public.direct_entry_assert_document_upload_access
--    Baseline: 20261127020000_wp10_7_3c_retire_legacy_grant_mirror_and_fallback.sql:5636
-- -----------------------------------------------------------------------------
create or replace function public.direct_entry_assert_document_upload_access(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_entry_id uuid
)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_authz_managed boolean := false;
  v_entry public.direct_entries%rowtype;
  v_submission_state text;
  v_draft_scope text;
  v_read_scope text;
  v_is_full_admin boolean := false;
  v_current_team_leader_team_id uuid;
  v_direct_edit_authority text;
  v_has_doc_upload_all boolean := false;
  v_has_doc_upload_own boolean := false;
  v_has_doc_upload_team boolean := false;
  v_has_doc_upload_project boolean := false;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  select coalesce(u.authz_managed, false)
    into v_authz_managed
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id;

  select * into v_entry
    from public.direct_entries e
   where e.entry_id = p_entry_id and e.deleted_at is null
   for update;
  if not found then
    raise exception 'entry not found' using errcode = 'P0002';
  end if;

  select s.state into v_submission_state
    from public.direct_entry_submissions s
   where s.submission_id = v_entry.submission_id
   for update;
  if v_submission_state is null then
    raise exception 'submission not found' using errcode = 'P0002';
  end if;

  if not coalesce(v_authz_managed, false) then
    raise exception 'capability denied' using errcode = '42501';
  end if;

  v_has_doc_upload_all :=
    public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'document_upload', 'ALL', null);
  v_has_doc_upload_own :=
    public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'document_upload', 'OWN', null);
  v_has_doc_upload_team :=
    v_entry.team_id is not null
    and public.direct_entry_authz__internal_has_paired_capability(
      p_app_user_id, 'document_upload', 'CONTEXT_TEAM', v_entry.team_id::text
    );
  v_has_doc_upload_project :=
    public.direct_entry_authz__internal_has_paired_capability(
      p_app_user_id, 'document_upload', 'CONTEXT_PROJECT', v_entry.project_id
    );

  if v_submission_state = 'DRAFT' then
    begin
      if not (v_has_doc_upload_all or v_has_doc_upload_own or v_has_doc_upload_team or v_has_doc_upload_project) then
        raise exception 'capability denied' using errcode = '42501';
      end if;
      v_draft_scope := public.direct_entry_assert_draft_access(
        p_auth_subject, p_app_user_id, v_entry.created_by_user_id,
        v_entry.team_id, v_entry.first_work_date
      );
      if (v_draft_scope = 'all' and not (v_has_doc_upload_all or (v_entry.created_by_user_id = p_app_user_id and v_has_doc_upload_own)))
         or (v_draft_scope = 'team' and not (v_has_doc_upload_all or v_has_doc_upload_team or v_has_doc_upload_own))
         or (v_draft_scope = 'own' and not (v_has_doc_upload_all or v_has_doc_upload_own or v_has_doc_upload_team)) then
        raise exception 'capability denied' using errcode = '42501';
      end if;
      return v_draft_scope;
    exception when insufficient_privilege then
      if v_entry.created_by_user_id = p_app_user_id
         and public.direct_entry_actor_can_access_project(
           p_app_user_id, v_entry.project_id
         ) then
        return 'project';
      end if;
      if v_entry.created_by_user_id = p_app_user_id then
        raise;
      end if;
    end;
  end if;

  if v_submission_state = 'REVIEW' then
    raise exception 'REVIEW submissions are read-only' using errcode = '42501';
  end if;

  if not (v_has_doc_upload_all or v_has_doc_upload_own or v_has_doc_upload_team or v_has_doc_upload_project) then
    raise exception 'capability denied' using errcode = '42501';
  end if;

  -- Evaluate direct-edit authority BEFORE the self-created SUBMITTED 'own' branch so
  -- Team Leaders and Project Managers receive 'team' / 'project' scope on their own
  -- SUBMITTED entries and can upload supplemental documents with reason.
  if v_submission_state in ('DRAFT', 'SUBMITTED') then
    begin
      perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);
      v_is_full_admin := true;
    exception when insufficient_privilege then
      null;
    end;
    begin
      v_current_team_leader_team_id := public.direct_entry_assert_team_leader_current_team(
        p_auth_subject, p_app_user_id, null
      );
    exception when insufficient_privilege then
      v_current_team_leader_team_id := null;
    end;
    v_direct_edit_authority := public.direct_entry_resolve_direct_edit_authority(
      p_auth_subject, p_app_user_id, v_entry.created_by_user_id, v_entry.team_id,
      v_entry.project_id, v_is_full_admin, v_current_team_leader_team_id
    );
    if v_direct_edit_authority is not null then
      if v_direct_edit_authority in ('admin_all', 'privileged_all') then
        if v_has_doc_upload_all then
          return 'all';
        elsif not (v_submission_state = 'SUBMITTED' and v_entry.created_by_user_id = p_app_user_id) then
          raise exception 'capability denied' using errcode = '42501';
        end if;
      elsif v_direct_edit_authority = 'team_leader' then
        if v_has_doc_upload_all or v_has_doc_upload_team or v_has_doc_upload_own then
          return 'team';
        elsif not (v_submission_state = 'SUBMITTED' and v_entry.created_by_user_id = p_app_user_id) then
          raise exception 'capability denied' using errcode = '42501';
        end if;
      elsif v_direct_edit_authority = 'privileged_team' then
        if v_has_doc_upload_all or v_has_doc_upload_team
           or (v_entry.created_by_user_id = p_app_user_id and v_has_doc_upload_own) then
          return 'team';
        elsif not (v_submission_state = 'SUBMITTED' and v_entry.created_by_user_id = p_app_user_id) then
          raise exception 'capability denied' using errcode = '42501';
        end if;
      elsif v_direct_edit_authority = 'project_manager' then
        if v_has_doc_upload_all or v_has_doc_upload_project or v_has_doc_upload_own then
          return 'project';
        elsif not (v_submission_state = 'SUBMITTED' and v_entry.created_by_user_id = p_app_user_id) then
          raise exception 'capability denied' using errcode = '42501';
        end if;
      elsif v_direct_edit_authority = 'privileged_own' then
        if public.direct_entry_actor_is_assigned_project_manager(p_app_user_id, v_entry.project_id)
           and (v_has_doc_upload_all or v_has_doc_upload_project or v_has_doc_upload_own) then
          return 'project';
        elsif v_entry.team_id is not null
              and v_entry.team_id = v_current_team_leader_team_id
              and (v_has_doc_upload_all or v_has_doc_upload_team or v_has_doc_upload_own) then
          return 'team';
        elsif v_has_doc_upload_all or v_has_doc_upload_own then
          return 'own';
        elsif not (v_submission_state = 'SUBMITTED' and v_entry.created_by_user_id = p_app_user_id) then
          raise exception 'capability denied' using errcode = '42501';
        end if;
      else
        if v_has_doc_upload_all then
          return 'all';
        elsif not (v_submission_state = 'SUBMITTED' and v_entry.created_by_user_id = p_app_user_id) then
          raise exception 'capability denied' using errcode = '42501';
        end if;
      end if;
    end if;
  end if;

  if v_submission_state = 'SUBMITTED'
     and v_entry.created_by_user_id = p_app_user_id then
    if v_has_doc_upload_all then
      return 'all';
    elsif v_has_doc_upload_own then
      return 'own';
    elsif v_has_doc_upload_team then
      return 'team';
    elsif v_has_doc_upload_project then
      return 'project';
    end if;
    raise exception 'capability denied' using errcode = '42501';
  end if;

  if v_submission_state = 'SUBMITTED'
     and exists (
       select 1
         from public.direct_entry_cccd_reconciliations r
        where r.entry_id = v_entry.entry_id
     ) then
    v_read_scope := public.direct_entry_resolve_submission_read_scope(
      p_auth_subject, p_app_user_id, v_entry.entry_id
    );
    if v_read_scope is not null then
      if (v_read_scope = 'all' and v_has_doc_upload_all)
         or (v_read_scope = 'own' and (v_has_doc_upload_all or v_has_doc_upload_own or v_has_doc_upload_team))
         or (v_read_scope in ('team', 'team_review') and (v_has_doc_upload_all or v_has_doc_upload_team or v_has_doc_upload_own))
         or (v_read_scope = 'project' and (v_has_doc_upload_all or v_has_doc_upload_project or v_has_doc_upload_own))
         or (v_read_scope = 'recruited' and (v_has_doc_upload_all or v_has_doc_upload_own)) then
        return v_read_scope;
      end if;
    end if;
  end if;

  perform public.direct_entry_assert_entry_access(
    p_auth_subject, p_app_user_id, 'entry_privileged_edit',
    v_entry.created_by_user_id, v_entry.team_id,
    v_entry.first_work_date, null
  );
  return public.direct_entry_assert_entry_access(
    p_auth_subject, p_app_user_id, 'document_upload',
    v_entry.created_by_user_id, v_entry.team_id,
    v_entry.first_work_date, null
  );
end;
$function$;

revoke all on function public.direct_entry_assert_document_upload_access(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 4. [P1 #134] public.worker_attendance_list_history
--    Baseline: 20261203160000_worker_attendance_mid_shift_transfer.sql:1161
-- -----------------------------------------------------------------------------
create or replace function public.worker_attendance_list_history(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_session_id uuid,
  p_page integer
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_wa public.worker_accounts%rowtype;
  v_now timestamptz := pg_catalog.statement_timestamp();
  v_page integer := greatest(1, least(coalesce(p_page, 1), 10000));
begin
  v_wa := public.worker_attendance__internal_assert_worker_session(p_auth_subject, p_app_user_id, p_session_id);

  return (
    with shifts as (
      select ci.event_id,
             ci.recorded_at as raw_recorded_at,
             pg_catalog.to_char(ci.recorded_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as recorded_at,
             case
               when co.recorded_at is null then null
               else pg_catalog.to_char(co.recorded_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
             end as checkout_at,
             prj.display_name as project,
             case
               when public.worker_attendance__internal_photo_expired(ci.recorded_at, v_now) then 'EXPIRED'
               when cip.photo_id is not null then 'AVAILABLE'
               else 'NONE'
             end as checkin_photo_state,
             case
               when co.event_id is null then 'NONE'
               when public.worker_attendance__internal_photo_expired(ci.recorded_at, v_now) then 'EXPIRED'
               when cop.photo_id is not null then 'AVAILABLE'
               else 'NONE'
             end as checkout_photo_state,
             co.event_id as checkout_event_id,
             case
               when co.event_id is not null then 'COMPLETED'
               when nx.event_id is not null or v_now > ci.recorded_at + interval '16 hours' then 'MISSING_CHECKOUT'
               else 'OPEN'
             end as status
      from public.worker_attendance_events ci
      join public.direct_entry_projects prj on prj.project_id = ci.project_id
      left join public.worker_attendance_events co on co.paired_checkin_id = ci.event_id
      left join public.worker_attendance_events nx on nx.auto_closed_prior_checkin_id = ci.event_id
      left join public.worker_attendance_photos cip on cip.event_id = ci.event_id
      left join public.worker_attendance_photos cop on cop.event_id = co.event_id
      where ci.worker_account_id = v_wa.worker_account_id and ci.punch_type = 'CHECK_IN'
      order by ci.recorded_at desc, ci.event_id desc
      limit 21 offset ((v_page - 1) * 20)
    ), page as (
      select event_id,
             recorded_at,
             checkout_at,
             project,
             checkin_photo_state,
             checkout_photo_state,
             checkout_event_id,
             status,
             raw_recorded_at
        from shifts
       order by raw_recorded_at desc, event_id desc
       limit 20
    )
    select pg_catalog.jsonb_build_object(
      'items', coalesce((
        select pg_catalog.jsonb_agg(
          (pg_catalog.to_jsonb(page) - 'raw_recorded_at')
          order by raw_recorded_at desc, event_id desc
        )
        from page
      ), '[]'::jsonb),
      'has_more', (select count(*) > 20 from shifts)
    )
  );
end;
$function$;

revoke all on function public.worker_attendance_list_history(uuid, uuid, uuid, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_attendance_list_history(uuid, uuid, uuid, integer)
  to service_role;

-- -----------------------------------------------------------------------------
-- 5. [P1 #065] public.worker_identity_update_profile_intake
--    Baseline: 20261211233000_pr101_hf1_mask_phone_and_home_loan_actions.sql:312
-- -----------------------------------------------------------------------------
create or replace function public.worker_identity_update_profile_intake(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_worker_id uuid,
  p_expected_version integer,
  p_patch jsonb,
  p_idempotency_key text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_key text := nullif(pg_catalog.btrim(coalesce(p_idempotency_key, '')), '');
  v_worker_id uuid;
  v_wp public.worker_profiles%rowtype;
  v_peek_nid_kind text;
  v_peek_nid_norm text;
  v_peek_merged uuid;
  v_peek_cccd text;
  v_req_nid_norm text := null;
  v_before jsonb;
  v_prior jsonb;
  v_result jsonb;
  v_patch_nid_raw text;
  v_patch_nid_norm text;
  v_next_display_name text;
  v_next_display_name_norm text;
  v_next_dob date;
  v_next_gender text;
  v_next_phone text;
  v_raw_phone text;
  v_existing_phone_digits text;
  v_incoming_phone_digits text;
  v_can_view_full_phone boolean := false;
  v_phone_preserved_masked boolean := false;
  v_next_address text;
  v_next_issued_at date;
  v_next_issued_place text;
  v_next_nid text;
  v_next_nid_kind text;
  v_inspect jsonb;
  v_changed_fields text[] := '{}'::text[];
begin
  if not public.worker_identity__internal_can_intake(p_auth_subject, p_app_user_id) then
    raise exception 'WORKER_IDENTITY_INTAKE_DENIED' using errcode = '42501';
  end if;

  if p_worker_id is null then
    raise exception 'WORKER_PROFILE_ID_REQUIRED' using errcode = '22023';
  end if;
  if p_expected_version is null or p_expected_version < 1 then
    raise exception 'VERSION_REQUIRED' using errcode = '22023';
  end if;
  if v_key is null or pg_catalog.length(v_key) > 128 then
    raise exception 'IDEMPOTENCY_KEY_INVALID' using errcode = '22023';
  end if;
  if p_patch is null or jsonb_typeof(p_patch) <> 'object' or p_patch = '{}'::jsonb then
    raise exception 'WORKER_PROFILE_PAYLOAD_INVALID' using errcode = '22023';
  end if;
  if public.direct_entry_contains_authority(p_patch) then
    raise exception 'CLIENT_AUTHORITY_FIELD_FORBIDDEN' using errcode = '22023';
  end if;
  if p_patch ?| array['worker_code', 'identity_status', 'merged_into_worker_id', 'profile_candidate_id', 'version', 'worker_id'] then
    raise exception 'WORKER_PROFILE_FIELD_FORBIDDEN' using errcode = '22023';
  end if;
  if (p_patch - array[
    'national_id', 'display_name', 'date_of_birth', 'gender',
    'phone', 'address', 'national_id_issued_at', 'national_id_issued_place'
  ]) <> '{}'::jsonb then
    raise exception 'WORKER_PROFILE_PAYLOAD_INVALID' using errcode = '22023';
  end if;

  v_worker_id := public.worker_identity__internal_resolve_canonical_worker_id(p_worker_id);
  if v_worker_id is null then
    raise exception 'WORKER_PROFILE_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_prior := public.direct_entry_idempotency_begin(
    p_app_user_id,
    'worker_identity_intake_update',
    v_key,
    public.direct_entry_payload_hash(pg_catalog.jsonb_build_object(
      'worker_id', v_worker_id,
      'expected_version', p_expected_version,
      'patch', p_patch
    ))
  );
  if v_prior is not null then
    return v_prior || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  if p_patch ? 'national_id' and jsonb_typeof(p_patch->'national_id') = 'string' then
    v_req_nid_norm := public.worker_identity_normalize_cccd_12(p_patch->>'national_id');
  end if;

  -- Unlocked peek + Tier 2a/2b advisory lock BEFORE Tier 3b row lock
  select wp.national_id_kind, wp.national_id_normalized, wp.merged_into_worker_id
    into v_peek_nid_kind, v_peek_nid_norm, v_peek_merged
    from public.worker_profiles wp
   where wp.worker_id = v_worker_id;

  if not found or v_peek_merged is not null then
    raise exception 'WORKER_PROFILE_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_peek_cccd := case when v_peek_nid_kind = 'CCCD_12' then v_peek_nid_norm else null end;
  perform public.worker_identity__internal_lock_cccds(array[v_peek_cccd, v_req_nid_norm]);
  if v_peek_cccd is null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('worker_identity_profile:' || v_worker_id::text, 0)
    );
  end if;

  select wp.*
    into v_wp
    from public.worker_profiles wp
   where wp.worker_id = v_worker_id
   for update;

  if not found or v_wp.merged_into_worker_id is not null then
    raise exception 'WORKER_PROFILE_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_wp.version <> p_expected_version
     or (case when v_wp.national_id_kind = 'CCCD_12' then v_wp.national_id_normalized else null end)
        is distinct from v_peek_cccd then
    raise exception 'VERSION_CONFLICT' using errcode = '40001';
  end if;

  v_next_nid := v_wp.national_id_normalized;
  v_next_nid_kind := v_wp.national_id_kind;

  if p_patch ? 'national_id' then
    if jsonb_typeof(p_patch->'national_id') not in ('string', 'null') then
      raise exception 'WORKER_NATIONAL_ID_INVALID' using errcode = '22023';
    end if;
    v_patch_nid_raw := case when jsonb_typeof(p_patch->'national_id') = 'string'
      then nullif(pg_catalog.btrim(p_patch->>'national_id'), '') else null end;

    if v_wp.national_id_normalized is not null then
      v_patch_nid_norm := case
        when v_wp.national_id_kind = 'CCCD_12' then public.worker_identity_normalize_cccd_12(v_patch_nid_raw)
        else nullif(pg_catalog.regexp_replace(coalesce(v_patch_nid_raw, ''), '[\s.-]+', '', 'g'), '')
      end;
      if v_patch_nid_norm is null or v_patch_nid_norm is distinct from v_wp.national_id_normalized then
        raise exception 'WORKER_CCCD_IMMUTABLE_IN_INTAKE' using errcode = '42501';
      end if;
    elsif v_patch_nid_raw is not null then
      v_patch_nid_norm := public.worker_identity_normalize_cccd_12(v_patch_nid_raw);
      if v_patch_nid_norm is null then
        raise exception 'WORKER_NATIONAL_ID_INVALID' using errcode = '22023';
      end if;
      if public.worker_identity__internal_profile_cccd_locked(v_wp.worker_id) then
        raise exception 'WORKER_CCCD_LOCKED_BY_ACCOUNT' using errcode = 'PT409';
      end if;
      -- Prevent canonical/episode CCCD drift: profiles with active episodes must use privileged edit
      if exists (
        select 1
          from public.direct_entries e
         where e.worker_id = v_wp.worker_id
           and e.deleted_at is null
           and e.voided_at is null
      ) then
        raise exception 'WORKER_CCCD_IMMUTABLE_IN_INTAKE' using errcode = '42501';
      end if;
      v_inspect := public.worker_identity__internal_inspect_cccd(v_patch_nid_norm, p_exclude_worker_id => v_wp.worker_id);
      if v_inspect->>'status' = 'NEEDS_RECONCILIATION' then
        raise exception 'WORKER_IDENTITY_REVIEW_REQUIRED' using errcode = 'PT409';
      elsif v_inspect->>'status' = 'EXISTING_PROFILE' then
        raise exception 'WORKER_IDENTITY_DUPLICATE_CCCD' using errcode = '23505';
      end if;
      v_next_nid := v_patch_nid_norm;
      v_next_nid_kind := 'CCCD_12';
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'national_id_normalized');
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'national_id_kind');
    end if;
  end if;

  v_next_display_name := v_wp.display_name;
  v_next_display_name_norm := v_wp.display_name_norm;
  if p_patch ? 'display_name' then
    if jsonb_typeof(p_patch->'display_name') <> 'string' then
      raise exception 'WORKER_DISPLAY_NAME_INVALID' using errcode = '22023';
    end if;
    v_next_display_name := pg_catalog.regexp_replace(
      pg_catalog.btrim(normalize(p_patch->>'display_name', NFC)),
      '\s+', ' ', 'g'
    );
    if pg_catalog.length(v_next_display_name) not between 1 and 256 or v_next_display_name ~ '[[:cntrl:]]' then
      raise exception 'WORKER_DISPLAY_NAME_INVALID' using errcode = '22023';
    end if;
    v_next_display_name_norm := public.worker_identity_normalize_name(v_next_display_name);
    if v_next_display_name is distinct from v_wp.display_name then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'display_name');
    end if;
  end if;

  v_next_dob := v_wp.date_of_birth;
  if p_patch ? 'date_of_birth' then
    if jsonb_typeof(p_patch->'date_of_birth') = 'null' then
      v_next_dob := null;
    elsif jsonb_typeof(p_patch->'date_of_birth') = 'string' then
      v_next_dob := public.worker_identity__internal_parse_iso_date(p_patch->>'date_of_birth', 'WORKER_DATE_OF_BIRTH_INVALID');
    else
      raise exception 'WORKER_DATE_OF_BIRTH_INVALID' using errcode = '22023';
    end if;
    if v_next_dob is distinct from v_wp.date_of_birth then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'date_of_birth');
    end if;
  end if;

  v_next_gender := v_wp.gender;
  if p_patch ? 'gender' then
    if jsonb_typeof(p_patch->'gender') = 'null' then
      v_next_gender := null;
    elsif jsonb_typeof(p_patch->'gender') = 'string' then
      v_next_gender := nullif(pg_catalog.btrim(p_patch->>'gender'), '');
      if v_next_gender is not null and v_next_gender not in ('MALE', 'FEMALE', 'OTHER') then
        raise exception 'WORKER_GENDER_INVALID' using errcode = '22023';
      end if;
    else
      raise exception 'WORKER_GENDER_INVALID' using errcode = '22023';
    end if;
    if v_next_gender is distinct from v_wp.gender then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'gender');
    end if;
  end if;

  v_can_view_full_phone := public.worker_identity__internal_can_view_full_phone(
    p_auth_subject, p_app_user_id, v_wp.worker_id
  );

  v_next_phone := v_wp.phone;
  if p_patch ? 'phone' then
    if jsonb_typeof(p_patch->'phone') not in ('string', 'null') then
      raise exception 'WORKER_PHONE_INVALID' using errcode = '22023';
    end if;

    v_raw_phone := case
      when jsonb_typeof(p_patch->'phone') = 'string'
        then nullif(pg_catalog.btrim(p_patch->>'phone'), '')
      else null
    end;

    if v_raw_phone is not null
       and (pg_catalog.length(v_raw_phone) > 64 or v_raw_phone ~ '[[:cntrl:]]') then
      raise exception 'WORKER_PHONE_INVALID' using errcode = '22023';
    end if;

    if not v_can_view_full_phone
       and nullif(pg_catalog.btrim(coalesce(v_wp.phone, '')), '') is not null then
      v_existing_phone_digits := pg_catalog.regexp_replace(v_wp.phone, '[^0-9]', '', 'g');
      v_incoming_phone_digits := pg_catalog.regexp_replace(coalesce(v_raw_phone, ''), '[^0-9]', '', 'g');

      if v_raw_phone is null
         or pg_catalog.strpos(v_raw_phone, '*') > 0 then
        v_next_phone := v_wp.phone;
        v_phone_preserved_masked := true;
      elsif v_raw_phone !~ '^\+?[0-9][0-9\s().-]*$' then
        raise exception 'WORKER_PHONE_INVALID' using errcode = '22023';
      elsif pg_catalog.length(v_incoming_phone_digits) >= 8 then
        v_next_phone := v_raw_phone;
      elsif pg_catalog.length(v_existing_phone_digits) > 0
            and pg_catalog.length(v_incoming_phone_digits) between 1 and 7
            and (
              (
                pg_catalog.length(v_incoming_phone_digits) <= 4
                and (
                  v_incoming_phone_digits = pg_catalog.left(v_existing_phone_digits, pg_catalog.length(v_incoming_phone_digits))
                  or v_incoming_phone_digits = pg_catalog.right(v_existing_phone_digits, pg_catalog.length(v_incoming_phone_digits))
                )
              )
              or v_incoming_phone_digits = (pg_catalog.left(v_existing_phone_digits, 2) || pg_catalog.right(v_existing_phone_digits, 4))
              or v_incoming_phone_digits = (pg_catalog.left(v_existing_phone_digits, 3) || pg_catalog.right(v_existing_phone_digits, 3))
              or v_incoming_phone_digits = (pg_catalog.left(v_existing_phone_digits, 3) || pg_catalog.right(v_existing_phone_digits, 4))
              or v_incoming_phone_digits = (pg_catalog.left(v_existing_phone_digits, 4) || pg_catalog.right(v_existing_phone_digits, 3))
            ) then
        v_next_phone := v_wp.phone;
        v_phone_preserved_masked := true;
      else
        raise exception 'WORKER_PHONE_INVALID' using errcode = '22023';
      end if;
    else
      if v_raw_phone is not null
         and (
           pg_catalog.strpos(v_raw_phone, '*') > 0
           or v_raw_phone !~ '^\+?[0-9][0-9\s().-]*$'
           or pg_catalog.length(pg_catalog.regexp_replace(v_raw_phone, '[^0-9]', '', 'g')) < 8
         ) then
        raise exception 'WORKER_PHONE_INVALID' using errcode = '22023';
      end if;
      v_next_phone := v_raw_phone;
    end if;

    if v_next_phone is distinct from v_wp.phone then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'phone');
    end if;
  end if;

  v_next_address := v_wp.address;
  if p_patch ? 'address' then
    if jsonb_typeof(p_patch->'address') = 'null' then
      v_next_address := null;
    elsif jsonb_typeof(p_patch->'address') = 'string' then
      v_next_address := nullif(pg_catalog.btrim(p_patch->>'address'), '');
      if v_next_address is not null and (pg_catalog.length(v_next_address) > 1024 or v_next_address ~ '[[:cntrl:]]') then
        raise exception 'WORKER_ADDRESS_INVALID' using errcode = '22023';
      end if;
    else
      raise exception 'WORKER_ADDRESS_INVALID' using errcode = '22023';
    end if;
    if v_next_address is distinct from v_wp.address then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'address');
    end if;
  end if;

  v_next_issued_at := v_wp.national_id_issued_at;
  if p_patch ? 'national_id_issued_at' then
    if jsonb_typeof(p_patch->'national_id_issued_at') = 'null' then
      v_next_issued_at := null;
    elsif jsonb_typeof(p_patch->'national_id_issued_at') = 'string' then
      v_next_issued_at := public.worker_identity__internal_parse_iso_date(p_patch->>'national_id_issued_at', 'WORKER_ISSUED_AT_INVALID');
    else
      raise exception 'WORKER_ISSUED_AT_INVALID' using errcode = '22023';
    end if;
    if v_next_issued_at is distinct from v_wp.national_id_issued_at then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'national_id_issued_at');
    end if;
  end if;

  v_next_issued_place := v_wp.national_id_issued_place;
  if p_patch ? 'national_id_issued_place' then
    if jsonb_typeof(p_patch->'national_id_issued_place') = 'null' then
      v_next_issued_place := null;
    elsif jsonb_typeof(p_patch->'national_id_issued_place') = 'string' then
      v_next_issued_place := nullif(pg_catalog.btrim(p_patch->>'national_id_issued_place'), '');
      if v_next_issued_place is not null and (pg_catalog.length(v_next_issued_place) > 256 or v_next_issued_place ~ '[[:cntrl:]]') then
        raise exception 'WORKER_ISSUED_PLACE_INVALID' using errcode = '22023';
      end if;
    else
      raise exception 'WORKER_ISSUED_PLACE_INVALID' using errcode = '22023';
    end if;
    if v_next_issued_place is distinct from v_wp.national_id_issued_place then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'national_id_issued_place');
    end if;
  end if;

  v_before := pg_catalog.to_jsonb(v_wp);

  update public.worker_profiles
     set display_name = v_next_display_name,
         display_name_norm = v_next_display_name_norm,
         date_of_birth = v_next_dob,
         gender = v_next_gender,
         phone = v_next_phone,
         address = v_next_address,
         national_id_normalized = v_next_nid,
         national_id_kind = v_next_nid_kind,
         national_id_issued_at = v_next_issued_at,
         national_id_issued_place = v_next_issued_place,
         version = version + 1,
         updated_by_user_id = p_app_user_id
   where worker_id = v_wp.worker_id
   returning * into v_wp;

  insert into public.worker_profile_revisions (
    worker_id, version, source_flow, actor_user_id, changed_fields,
    before_snapshot, after_snapshot, reason_id, reason_note
  ) values (
    v_wp.worker_id, v_wp.version, 'INTAKE_UPDATE', p_app_user_id, v_changed_fields,
    v_before, pg_catalog.to_jsonb(v_wp), null, null
  );

  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref,
    scope_kind, outcome, reason_id, changed_fields
  ) values (
    p_auth_subject, p_app_user_id, 'worker_identity_intake_update', 'entry_create',
    v_wp.worker_id::text, 'own', 'APPLIED', null,
    case when cardinality(v_changed_fields) > 0 then v_changed_fields else array['noop'] end
  );

  v_result := pg_catalog.jsonb_build_object(
    'worker_id', v_wp.worker_id,
    'version', v_wp.version,
    'changed_fields', pg_catalog.to_jsonb(v_changed_fields),
    'replayed', false,
    'profile', (
      public.worker_identity__internal_build_profile_summary(
        p_auth_subject, p_app_user_id, v_wp.worker_id, true
      )
      || case
           when (p_patch ? 'phone') and not v_phone_preserved_masked
             then pg_catalog.jsonb_build_object('phone', v_next_phone, 'phone_masked', false)
           else '{}'::jsonb
         end
    )
  );
  perform public.direct_entry_idempotency_finish(
    p_app_user_id, 'worker_identity_intake_update', v_key, v_result
  );
  return v_result;
end;
$function$;

revoke all on function public.worker_identity_update_profile_intake(uuid, uuid, uuid, integer, jsonb, text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_update_profile_intake(uuid, uuid, uuid, integer, jsonb, text)
  to service_role;

-- -----------------------------------------------------------------------------
-- Fail-closed Postcheck: BYPASSRLS owner alignment, prosecdef, search_path,
-- overload uniqueness, service_role-only EXECUTE on callable RPCs, and 0
-- EXECUTE grants on internal functions (*__internal_* and helper guards).
-- -----------------------------------------------------------------------------
do $postcheck$
declare
  v_service_rpcs text[] := array[
    'public.direct_entry_read_projection(uuid, uuid, uuid)',
    'public.direct_entry_document_direct_context(uuid, uuid, uuid, uuid, text)',
    'public.worker_attendance_list_history(uuid, uuid, uuid, integer)',
    'public.worker_identity_update_profile_intake(uuid, uuid, uuid, integer, jsonb, text)'
  ];
  v_internal_fns text[] := array[
    'public.direct_entry_assert_document_download_access(uuid, uuid, uuid, uuid, uuid, uuid, date)',
    'public.direct_entry_assert_document_upload_access(uuid, uuid, uuid)'
  ];
  v_unique_fn_names text[] := array[
    'direct_entry_read_projection',
    'direct_entry_assert_document_download_access',
    'direct_entry_document_direct_context',
    'direct_entry_assert_document_upload_access',
    'worker_attendance_list_history',
    'worker_identity_update_profile_intake'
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
  v_bad_internal_count integer := 0;
  v_def text;
begin
  select c.relowner, r.rolname, (r.rolsuper or r.rolbypassrls)
    into v_base_owner_oid, v_base_owner, v_base_owner_bypassrls
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entries'::pg_catalog.regclass;

  if v_base_owner is null or v_base_owner_oid is null or not coalesce(v_base_owner_bypassrls, false) then
    raise exception 'Migration 20261213120000 postcheck failed: base owner missing or lacks BYPASSRLS'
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
      raise exception 'Migration 20261213120000 postcheck failed: expected exactly 1 overload for %, got %', v_fn_name, v_overload_count
        using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_service_rpcs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Migration 20261213120000 postcheck failed: missing service RPC %', v_sig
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
      raise exception 'Migration 20261213120000 postcheck failed: definer/search_path/BYPASSRLS invalid on %', v_sig
        using errcode = '55000';
    end if;

    if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'Migration 20261213120000 postcheck failed: RPC ACL invalid on %', v_sig
        using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_internal_fns loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Migration 20261213120000 postcheck failed: missing internal fn %', v_sig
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
      raise exception 'Migration 20261213120000 postcheck failed: internal definer/search_path/BYPASSRLS invalid on %', v_sig
        using errcode = '55000';
    end if;

    if pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE') then
      raise exception 'Migration 20261213120000 postcheck failed: internal ACL invalid on %', v_sig
        using errcode = '55000';
    end if;
  end loop;

  -- Also verify 0 EXECUTE grants across all public.*__internal_* functions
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
    raise exception 'Migration 20261213120000 postcheck failed: % *__internal_* function(s) have unexpected EXECUTE grants', v_bad_internal_count
      using errcode = '55000';
  end if;

  -- Content sanity assertions on all 5 PR #107 compatibility fixes
  v_def := pg_catalog.pg_get_functiondef(
    'public.direct_entry_read_projection(uuid, uuid, uuid)'::pg_catalog.regprocedure
  );
  if pg_catalog.strpos(v_def, '''allowed_actions''') = 0
     or pg_catalog.strpos(v_def, '''direct_edit''') = 0 then
    raise exception 'Migration 20261213120000 postcheck failed: #048 allowed_actions.direct_edit missing in direct_entry_read_projection'
      using errcode = '55000';
  end if;

  v_def := pg_catalog.pg_get_functiondef(
    'public.direct_entry_assert_document_download_access(uuid, uuid, uuid, uuid, uuid, uuid, date)'::pg_catalog.regprocedure
  );
  if pg_catalog.strpos(v_def, 'WORKER_PORTRAIT') = 0
     or pg_catalog.strpos(v_def, 'CCCD_FRONT') = 0 then
    raise exception 'Migration 20261213120000 postcheck failed: #049 CCCD/document download check missing'
      using errcode = '55000';
  end if;

  v_def := pg_catalog.pg_get_functiondef(
    'public.worker_attendance_list_history(uuid, uuid, uuid, integer)'::pg_catalog.regprocedure
  );
  if pg_catalog.strpos(v_def, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') = 0 then
    raise exception 'Migration 20261213120000 postcheck failed: #134 .MS"Z" formatting missing in worker_attendance_list_history'
      using errcode = '55000';
  end if;

  v_def := pg_catalog.pg_get_functiondef(
    'public.worker_identity_update_profile_intake(uuid, uuid, uuid, integer, jsonb, text)'::pg_catalog.regprocedure
  );
  if pg_catalog.strpos(v_def, 'v_phone_preserved_masked') = 0 then
    raise exception 'Migration 20261213120000 postcheck failed: #065 masked phone guard missing in worker_identity_update_profile_intake'
      using errcode = '55000';
  end if;
end
$postcheck$;

commit;

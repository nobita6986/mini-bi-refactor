-- =============================================================================
-- CRM V1 Unified Pool, Stop-Care Archive & Management Streamline
-- (append-only forward migration)
--
-- Pillars:
--   1. Unified Kho Lead chung + Idempotent Set-Based Historical Offboarding
--      Backfill + Future OFF Trigger Routing (excluded keywords -> Stop-Care)
--   2. Lock Agent Self-Claim & Pool Visibility Across Leads + Inbox
--   3. Kho Ngung cham soc (Stop-Care Archive), Agent Proposal Flow, and
--      Locking CLOSED_NO_CONVERT / DNC to Manager/Admin Only
--   4. Unified Pool List (crm_list_care_cycles_v4) & Filter-Aware Weighted
--      Auto-Dispatch (crm_assign_or_claim_cycles_v3, including VENDOR)
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Schema Extensions on crm_care_cycles & crm_assignment_events
-- =============================================================================

alter table public.crm_care_cycles
  add column if not exists offboarding_partner_name text null,
  add column if not exists offboarding_last_project_id text null
    references public.direct_entry_projects(project_id) on delete set null,
  add column if not exists offboarding_last_off_date date null,
  add column if not exists offboarding_leave_reason text null,
  add column if not exists stop_care_proposed_at timestamptz null,
  add column if not exists stop_care_proposed_by_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  add column if not exists stop_care_proposed_reason_code text null,
  add column if not exists stop_care_proposed_note text null,
  add column if not exists archived_to_stop_care boolean not null default false,
  add column if not exists stop_care_at timestamptz null,
  add column if not exists stop_care_by_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  add column if not exists stop_care_reason_code text null,
  add column if not exists stop_care_note text null;

alter table public.crm_care_cycles
  drop constraint if exists crm_care_cycles_offboarding_partner_name_chk,
  drop constraint if exists crm_care_cycles_offboarding_leave_reason_chk,
  drop constraint if exists crm_care_cycles_stop_care_proposed_reason_chk,
  drop constraint if exists crm_care_cycles_stop_care_proposed_note_chk,
  drop constraint if exists crm_care_cycles_stop_care_reason_chk,
  drop constraint if exists crm_care_cycles_stop_care_note_chk,
  drop constraint if exists crm_care_cycles_archived_stop_care_closed_chk;

alter table public.crm_care_cycles
  add constraint crm_care_cycles_offboarding_partner_name_chk check (
    offboarding_partner_name is null or pg_catalog.char_length(offboarding_partner_name) <= 256
  ),
  add constraint crm_care_cycles_offboarding_leave_reason_chk check (
    offboarding_leave_reason is null or pg_catalog.char_length(offboarding_leave_reason) <= 500
  ),
  add constraint crm_care_cycles_stop_care_proposed_reason_chk check (
    stop_care_proposed_reason_code is null
    or stop_care_proposed_reason_code in (
      'UNREACHABLE_OR_WRONG_NUMBER',
      'NO_LONGER_INTERESTED',
      'HAS_STABLE_JOB',
      'DISCIPLINARY_OR_INELIGIBLE',
      'OTHER'
    )
  ),
  add constraint crm_care_cycles_stop_care_proposed_note_chk check (
    stop_care_proposed_note is null or pg_catalog.char_length(stop_care_proposed_note) <= 500
  ),
  add constraint crm_care_cycles_stop_care_reason_chk check (
    stop_care_reason_code is null
    or stop_care_reason_code in (
      'UNREACHABLE_OR_WRONG_NUMBER',
      'NO_LONGER_INTERESTED',
      'HAS_STABLE_JOB',
      'DISCIPLINARY_OR_INELIGIBLE',
      'OTHER'
    )
  ),
  add constraint crm_care_cycles_stop_care_note_chk check (
    stop_care_note is null or pg_catalog.char_length(stop_care_note) <= 500
  ),
  add constraint crm_care_cycles_archived_stop_care_closed_chk check (
    not archived_to_stop_care or queue_state = 'CLOSED'
  );

create index if not exists crm_care_cycles_queue_stop_care_created_idx
  on public.crm_care_cycles (queue_state, archived_to_stop_care, created_at desc);

create index if not exists crm_care_cycles_queue_stop_care_proposed_idx
  on public.crm_care_cycles (queue_state, stop_care_proposed_at desc)
  where stop_care_proposed_at is not null;

create index if not exists crm_care_cycles_offboarding_last_proj_date_idx
  on public.crm_care_cycles (offboarding_last_project_id, offboarding_last_off_date desc)
  where offboarding_last_project_id is not null;

alter table public.crm_assignment_events
  drop constraint if exists crm_assignment_events_kind_chk;

alter table public.crm_assignment_events
  add constraint crm_assignment_events_kind_chk check (
    event_kind in (
      'MANUAL_ASSIGN',
      'MANUAL_REASSIGN',
      'SELF_CLAIM',
      'MANUAL_CREATE',
      'INBOX_ASSIGN',
      'PRIORITY_AUTO_ASSIGN',
      'WEIGHTED_AUTO_ASSIGN',
      'RECLAIM_PRIORITY_EXPIRED',
      'RECLAIM_UNWORKED_EXPIRED',
      'RELEASE_TO_POOL',
      'PROPOSE_STOP_CARE',
      'CANCEL_STOP_CARE_PROPOSAL',
      'MOVE_TO_STOP_CARE',
      'REJECT_STOP_CARE_PROPOSAL',
      'RESTORE_FROM_STOP_CARE'
    )
  );

-- =============================================================================
-- SECTION 2: Policy Self-Claim Lock + Offboarding Metadata Sync + Historical
--            Offboarding Backfill (Set-Based, Idempotent, Zero 23505)
-- =============================================================================

alter table public.crm_policy_settings
  alter column allow_agent_self_claim_queue set default false;

update public.crm_policy_settings
   set allow_agent_self_claim_queue = false
 where policy_key = 'DEFAULT'
   and allow_agent_self_claim_queue is distinct from false;

-- 2A. Sync offboarding metadata on existing OFFBOARDING crm_care_cycles
with superseded_off as materialized (
  select distinct r.supersedes_event_id as event_id
    from public.direct_entry_employment_status_events r
   where r.supersedes_event_id is not null
),
latest_off_event as materialized (
  select distinct on (ev.entry_id)
    ev.entry_id,
    ev.effective_date as last_off_date,
    ev.leave_reason_text
  from public.direct_entry_employment_status_events ev
  left join superseded_off sup on sup.event_id = ev.event_id
  where ev.status = 'OFF'
    and sup.event_id is null
  order by ev.entry_id, ev.effective_date desc, ev.version desc, ev.event_id desc
),
latest_offboarding_source as (
  select distinct on (ls.care_cycle_id)
    ls.care_cycle_id,
    case
      when e.provider_type = 'vendor' then 'VENDOR'
      when e.provider_type = 'hrp' and e.collaborator_id is not null then 'HRP_CTV'
      else 'HRP_DIRECT'
    end as origin_kind,
    case
      when e.provider_type = 'vendor' then
        pg_catalog.left(
          nullif(pg_catalog.btrim(coalesce(vnd_entry.display_name, vnd_rpm.vendor_name, ls.raw_context->>'vendor_name')), ''),
          256
        )
      when e.provider_type = 'hrp' and e.collaborator_id is not null then
        pg_catalog.left(
          nullif(pg_catalog.btrim(coalesce(col.display_name, ls.raw_context->>'collaborator_name')), ''),
          256
        )
      else null
    end as partner_name,
    e.project_id as last_project_id,
    coalesce(
      loe.last_off_date,
      case
        when ls.raw_context->>'leave_date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
          then (ls.raw_context->>'leave_date')::date
        else null
      end
    ) as last_off_date,
    pg_catalog.left(
      nullif(pg_catalog.btrim(coalesce(loe.leave_reason_text, ls.raw_context->>'leave_reason_text')), ''),
      500
    ) as leave_reason
  from public.crm_lead_sources ls
  join public.direct_entries e
    on e.entry_id = ls.offboarding_entry_id
  left join latest_off_event loe
    on loe.entry_id = e.entry_id
  left join public.collaborators col
    on col.collaborator_id = e.collaborator_id
  left join public.vendors vnd_entry
    on e.provider_type = 'vendor'
   and vnd_entry.vendor_id = e.vendor_id
  left join lateral (
    select vnd.display_name as vendor_name
      from public.recruiter_provider_memberships rpm
      left join public.vendors vnd
        on vnd.vendor_id = rpm.vendor_id
     where e.provider_type = 'vendor'
       and rpm.recruiter_id = e.recruiter_id
       and rpm.provider_type = 'vendor'
       and rpm.is_current = true
     order by rpm.valid_from desc
     limit 1
  ) vnd_rpm on e.provider_type = 'vendor'
  where ls.offboarding_entry_id is not null
  order by ls.care_cycle_id, ls.captured_at desc, ls.lead_source_id desc
)
update public.crm_care_cycles c
   set offboarding_origin_kind = coalesce(c.offboarding_origin_kind, los.origin_kind),
       offboarding_partner_name = coalesce(c.offboarding_partner_name, los.partner_name),
       offboarding_last_project_id = coalesce(c.offboarding_last_project_id, los.last_project_id),
       offboarding_last_off_date = coalesce(c.offboarding_last_off_date, los.last_off_date),
       offboarding_leave_reason = coalesce(c.offboarding_leave_reason, los.leave_reason)
  from latest_offboarding_source los
 where c.care_cycle_id = los.care_cycle_id
   and (
     (c.offboarding_origin_kind is null and los.origin_kind is not null)
     or (c.offboarding_partner_name is null and los.partner_name is not null)
     or (c.offboarding_last_project_id is null and los.last_project_id is not null)
     or (c.offboarding_last_off_date is null and los.last_off_date is not null)
     or (c.offboarding_leave_reason is null and los.leave_reason is not null)
   );

-- 2B. Set-based idempotent backfill of ALL historical OFF workers
do $backfill$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_auth_date date := public.direct_entry_authorization_date();
  v_keywords_folded text[] := array[]::text[];
begin
  select coalesce(
    array(
      select distinct public.crm__internal_fold_vietnamese(k)
        from unnest(coalesce(p.excluded_leave_reason_keywords, array[]::text[])) as k
       where nullif(public.crm__internal_fold_vietnamese(k), '') is not null
    ),
    array[]::text[]
  )
    into v_keywords_folded
    from public.crm_policy_settings p
   where p.policy_key = 'DEFAULT';

  create temp table crm_backfill_entry_status (
    entry_id uuid primary key,
    latest_status text not null,
    last_off_event_id uuid null,
    last_off_date date null,
    leave_reason_text text null
  ) on commit drop;

  with superseded_ids as (
    select distinct r.supersedes_event_id as event_id
      from public.direct_entry_employment_status_events r
     where r.supersedes_event_id is not null
  ),
  ranked_ev as (
    select
      ev.entry_id,
      ev.status,
      pg_catalog.row_number() over (
        partition by ev.entry_id
        order by ev.effective_date desc, ev.version desc, ev.event_id desc
      ) as rn_all,
      pg_catalog.first_value(case when ev.status = 'OFF' then ev.event_id else null end) over (
        partition by ev.entry_id
        order by (ev.status = 'OFF') desc, ev.effective_date desc, ev.version desc, ev.event_id desc
      ) as last_off_event_id,
      pg_catalog.first_value(case when ev.status = 'OFF' then ev.effective_date else null end) over (
        partition by ev.entry_id
        order by (ev.status = 'OFF') desc, ev.effective_date desc, ev.version desc, ev.event_id desc
      ) as last_off_date,
      pg_catalog.first_value(case when ev.status = 'OFF' then ev.leave_reason_text else null end) over (
        partition by ev.entry_id
        order by (ev.status = 'OFF') desc, ev.effective_date desc, ev.version desc, ev.event_id desc
      ) as last_off_leave_reason
    from public.direct_entry_employment_status_events ev
    left join superseded_ids sup on sup.event_id = ev.event_id
   where ev.effective_date <= v_auth_date
     and sup.event_id is null
  )
  insert into crm_backfill_entry_status (
    entry_id, latest_status, last_off_event_id, last_off_date, leave_reason_text
  )
  select
    re.entry_id,
    re.status,
    re.last_off_event_id,
    re.last_off_date,
    re.last_off_leave_reason
  from ranked_ev re
  where re.rn_all = 1;

  analyze crm_backfill_entry_status;

  create temp table crm_backfill_stage (
    person_key text primary key,
    entry_id uuid not null,
    last_off_event_id uuid not null,
    root_worker_id uuid null,
    full_name text not null,
    full_name_norm text not null,
    full_name_folded text not null,
    phone_normalized text null,
    last_project_id text not null,
    last_project_name text null,
    last_off_date date not null,
    leave_reason_text text null,
    recruiter_id uuid not null,
    provider_type text not null,
    collaborator_id text null,
    collaborator_name text null,
    vendor_id text null,
    vendor_name text null,
    offboarding_origin_kind text not null,
    offboarding_partner_name text null,
    is_excluded boolean not null default false,
    resolved_contact_id uuid null,
    needs_new_contact boolean not null default false,
    care_cycle_id uuid null
  ) on commit drop;

  with recursive worker_chain as (
    select wp.worker_id as orig_worker_id,
           wp.worker_id as curr_worker_id,
           wp.merged_into_worker_id,
           0 as hops
      from public.worker_profiles wp
    union all
    select wc.orig_worker_id,
           wp2.worker_id,
           wp2.merged_into_worker_id,
           wc.hops + 1
      from worker_chain wc
      join public.worker_profiles wp2
        on wp2.worker_id = wc.merged_into_worker_id
     where wc.merged_into_worker_id is not null
       and wc.hops < 8
  ),
  worker_roots as (
    select distinct on (orig_worker_id)
      orig_worker_id,
      curr_worker_id as root_worker_id
    from worker_chain
    order by orig_worker_id, hops desc
  ),
  vendor_recruiter_latest as (
    select distinct on (rpm.recruiter_id)
      rpm.recruiter_id,
      rpm.vendor_id,
      vnd.display_name as vendor_name
    from public.recruiter_provider_memberships rpm
    left join public.vendors vnd on vnd.vendor_id = rpm.vendor_id
    where rpm.provider_type = 'vendor'
      and rpm.is_current = true
    order by rpm.recruiter_id, rpm.valid_from desc
  ),
  active_entries as (
    select
      e.entry_id,
      e.employee_code,
      e.project_id,
      prj.display_name as project_name,
      e.first_work_date,
      e.recruiter_id,
      e.intake_confirmation_status,
      e.transfer_activation_pending,
      e.provider_type,
      e.collaborator_id,
      col.display_name as collaborator_name,
      case when e.provider_type = 'vendor' then coalesce(e.vendor_id, vrl.vendor_id) else null end as vendor_id,
      case when e.provider_type = 'vendor' then coalesce(vnd_entry.display_name, vrl.vendor_name) else null end as vendor_name,
      case
        when e.provider_type = 'vendor' then 'VENDOR'
        when e.provider_type = 'hrp' and e.collaborator_id is not null then 'HRP_CTV'
        else 'HRP_DIRECT'
      end as offboarding_origin_kind,
      wr.root_worker_id,
      coalesce(wp.display_name, e.worker_details->>'display_name', e.employee_code) as raw_display_name,
      case
        when p_cleaned ~ '^0[0-9]{9,10}$' then p_cleaned
        else null
      end as phone_normalized,
      coalesce(
        'w:' || wr.root_worker_id::text,
        case
          when e.worker_details->'national_id'->>'state' = 'provided'
               and public.direct_entry_is_canonical_national_id(
                 public.direct_entry_canonical_national_id(e.worker_details->'national_id'->>'value')
               )
            then 'nid:' || public.direct_entry_canonical_national_id(e.worker_details->'national_id'->>'value')
          else 'e:' || e.entry_id::text
        end
      ) as person_key,
      es.latest_status,
      es.last_off_event_id,
      es.last_off_date,
      es.leave_reason_text
    from public.direct_entries e
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
     and s.state = 'SUBMITTED'
    join public.direct_entry_projects prj
      on prj.project_id = e.project_id
    left join worker_roots wr
      on wr.orig_worker_id = e.worker_id
    left join public.worker_profiles wp
      on wp.worker_id = wr.root_worker_id
    left join public.collaborators col
      on col.collaborator_id = e.collaborator_id
    left join public.vendors vnd_entry
      on e.provider_type = 'vendor'
     and vnd_entry.vendor_id = e.vendor_id
    left join vendor_recruiter_latest vrl
      on e.provider_type = 'vendor'
     and vrl.recruiter_id = e.recruiter_id
    left join crm_backfill_entry_status es
      on es.entry_id = e.entry_id
    cross join lateral (
      select coalesce(
        nullif(wp.phone, ''),
        case
          when e.worker_details->'phone'->>'state' = 'provided'
            then nullif(e.worker_details->'phone'->>'value', '')
          else null
        end
      ) as raw_phone
    ) rp
    cross join lateral (
      select case
        when rp.raw_phone is null or rp.raw_phone ~ '[\x00-\x1F\x7F]' then ''
        else pg_catalog.regexp_replace(pg_catalog.btrim(rp.raw_phone), '[\s.\-()]+', '', 'g')
      end as stripped
    ) s1
    cross join lateral (
      select case
        when s1.stripped ~ '^\+84[0-9]{8,10}$' then '0' || pg_catalog.substr(s1.stripped, 4)
        when s1.stripped ~ '^84[0-9]{8,10}$' then '0' || pg_catalog.substr(s1.stripped, 3)
        else s1.stripped
      end as p_cleaned
    ) s2
    where e.deleted_at is null
      and e.voided_at is null
  ),
  ranked_entries as (
    select
      ae.*,
      pg_catalog.bool_or(ae.latest_status = 'ON') over (partition by ae.person_key) as has_any_on,
      pg_catalog.bool_or(ae.intake_confirmation_status = 'PENDING' or ae.transfer_activation_pending = true) over (partition by ae.person_key) as has_any_pending,
      pg_catalog.bool_or(ae.latest_status = 'OFF') over (partition by ae.person_key) as has_any_off,
      pg_catalog.max(ae.last_off_date) over (partition by ae.person_key) as max_off_date,
      pg_catalog.first_value(ae.phone_normalized) over (
        partition by ae.person_key
        order by (ae.phone_normalized is not null) desc, ae.last_off_date desc nulls last, ae.first_work_date desc, ae.entry_id desc
      ) as best_phone_normalized,
      pg_catalog.row_number() over (
        partition by ae.person_key
        order by ae.last_off_date desc nulls last, ae.first_work_date desc, ae.entry_id desc
      ) as rn
    from active_entries ae
  ),
  person_pool as (
    select
      re.person_key,
      re.entry_id,
      re.last_off_event_id,
      re.root_worker_id,
      re.employee_code,
      re.raw_display_name,
      re.best_phone_normalized as phone_normalized,
      re.project_id as last_project_id,
      re.project_name as last_project_name,
      re.max_off_date as last_off_date,
      re.leave_reason_text,
      re.recruiter_id,
      re.provider_type,
      re.collaborator_id,
      re.collaborator_name,
      re.vendor_id,
      re.vendor_name,
      re.offboarding_origin_kind
    from ranked_entries re
    where re.rn = 1
      and not coalesce(re.has_any_on, false)
      and not coalesce(re.has_any_pending, false)
      and coalesce(re.has_any_off, false)
      and re.max_off_date is not null
  ),
  distinct_reasons as materialized (
    select
      r.leave_reason_text,
      exists (
        select 1
          from unnest(v_keywords_folded) as kw
         where pg_catalog.strpos(public.crm__internal_fold_vietnamese(r.leave_reason_text), kw) > 0
      ) as is_excluded
    from (
      select distinct pp.leave_reason_text
        from person_pool pp
       where pp.leave_reason_text is not null
    ) r
  ),
  sanitized as (
    select
      pp.person_key,
      pp.entry_id,
      pp.last_off_event_id,
      pp.root_worker_id,
      pp.last_project_id,
      pp.last_project_name,
      pp.last_off_date,
      pp.leave_reason_text,
      pp.recruiter_id,
      pp.provider_type,
      pp.collaborator_id,
      pp.collaborator_name,
      pp.vendor_id,
      pp.vendor_name,
      pp.offboarding_origin_kind,
      pp.phone_normalized,
      coalesce(
        nullif(
          pg_catalog.left(
            pg_catalog.btrim(
              pg_catalog.regexp_replace(
                pg_catalog.regexp_replace(coalesce(pp.raw_display_name, ''), '[\x00-\x1F\x7F]+', ' ', 'g'),
                '\s+', ' ', 'g'
              )
            ),
            160
          ),
          ''
        ),
        pp.employee_code
      ) as clean_name,
      case
        when pp.offboarding_origin_kind = 'VENDOR'
          then pg_catalog.left(nullif(pg_catalog.btrim(pp.vendor_name), ''), 256)
        when pp.offboarding_origin_kind = 'HRP_CTV'
          then pg_catalog.left(nullif(pg_catalog.btrim(pp.collaborator_name), ''), 256)
        else null
      end as partner_name,
      coalesce(dr.is_excluded, false) as is_excluded
    from person_pool pp
    left join distinct_reasons dr on dr.leave_reason_text = pp.leave_reason_text
    where pp.last_off_event_id is not null
      and not exists (
        select 1 from public.crm_lead_sources ls where ls.offboarding_entry_id = pp.entry_id
      )
      and not exists (
        select 1 from public.crm_lead_sources ls where ls.idempotency_source_key = 'offboarding_event:' || pp.last_off_event_id::text
      )
  )
  insert into crm_backfill_stage (
    person_key, entry_id, last_off_event_id, root_worker_id,
    full_name, full_name_norm, full_name_folded,
    phone_normalized, last_project_id, last_project_name,
    last_off_date, leave_reason_text, recruiter_id, provider_type,
    collaborator_id, collaborator_name, vendor_id, vendor_name,
    offboarding_origin_kind, offboarding_partner_name, is_excluded
  )
  select
    s.person_key,
    s.entry_id,
    s.last_off_event_id,
    s.root_worker_id,
    s.clean_name,
    coalesce(
      nullif(
        pg_catalog.left(
          pg_catalog.lower(pg_catalog.btrim(normalize(s.clean_name, NFC)) collate "und-x-icu"),
          200
        ),
        ''
      ),
      s.clean_name
    ),
    coalesce(
      nullif(
        pg_catalog.left(
          pg_catalog.lower(
            pg_catalog.translate(
              normalize(s.clean_name, NFC),
              'àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ'
              || 'ÀÁẠẢÃÂẦẤẬẨẪĂẰẮẶẲẴÈÉẸẺẼÊỀẾỆỂỄÌÍỊỈĨÒÓỌỎÕÔỒỐỘỔỖƠỜỚỢỞỠÙÚỤỦŨƯỪỨỰỬỮỲÝỴỶỸĐ',
              'aaaaaaaaaaaaaaaaaeeeeeeeeeeeiiiiiooooooooooooooooouuuuuuuuuuuyyyyyd'
              || 'aaaaaaaaaaaaaaaaaeeeeeeeeeeeiiiiiooooooooooooooooouuuuuuuuuuuyyyyyd'
            )
          ),
          200
        ),
        ''
      ),
      pg_catalog.lower(s.clean_name)
    ),
    s.phone_normalized,
    s.last_project_id,
    s.last_project_name,
    s.last_off_date,
    s.leave_reason_text,
    s.recruiter_id,
    s.provider_type,
    s.collaborator_id,
    s.collaborator_name,
    s.vendor_id,
    s.vendor_name,
    s.offboarding_origin_kind,
    s.partner_name,
    s.is_excluded
  from sanitized s;

  if not exists (select 1 from crm_backfill_stage) then
    return;
  end if;

  create index on crm_backfill_stage (phone_normalized) where phone_normalized is not null;
  analyze crm_backfill_stage;

  -- Step 2: Resolve existing crm_contacts (worker_id -> active unshared phone -> active shared phone + folded name)
  update crm_backfill_stage st
     set resolved_contact_id = ct.contact_id
    from public.crm_contacts ct
   where st.root_worker_id is not null
     and ct.worker_id = st.root_worker_id;

  update crm_backfill_stage st
     set resolved_contact_id = cp.contact_id
    from public.crm_contact_phones cp
   where st.resolved_contact_id is null
     and st.phone_normalized is not null
     and cp.phone_normalized = st.phone_normalized
     and cp.active = true
     and cp.is_shared_phone = false;

  update crm_backfill_stage st
     set resolved_contact_id = sub.contact_id
    from (
      select distinct on (cp.phone_normalized, ct.full_name_folded)
        cp.phone_normalized,
        ct.full_name_folded,
        ct.contact_id
      from public.crm_contact_phones cp
      join public.crm_contacts ct
        on ct.contact_id = cp.contact_id
      where cp.active = true
        and cp.is_shared_phone = true
      order by cp.phone_normalized, ct.full_name_folded, ct.created_at asc
    ) sub
   where st.resolved_contact_id is null
     and st.phone_normalized is not null
     and sub.phone_normalized = st.phone_normalized
     and sub.full_name_folded = st.full_name_folded;

  -- Step 3: Exclude contacts that already have an open cycle (or are already DNC when non-excluded)
  delete from crm_backfill_stage st
   where st.resolved_contact_id is not null
     and (
       exists (
         select 1
           from public.crm_care_cycles c
          where c.contact_id = st.resolved_contact_id
            and c.queue_state in ('QUEUED', 'ASSIGNED')
       )
       or (
         not st.is_excluded
         and exists (
           select 1
             from public.crm_contacts ct
            where ct.contact_id = st.resolved_contact_id
              and ct.do_not_contact = true
         )
       )
     );

  -- Step 4: Deduplicate per resolved existing contact (pick latest off_date)
  delete from crm_backfill_stage st
   where st.resolved_contact_id is not null
     and st.person_key not in (
       select distinct on (s2.resolved_contact_id) s2.person_key
         from crm_backfill_stage s2
        where s2.resolved_contact_id is not null
        order by s2.resolved_contact_id, s2.last_off_date desc, s2.is_excluded desc, s2.entry_id desc
     );

  -- Step 5: Allocate fresh contact_id for new contacts & care_cycle_id for all staged rows
  update crm_backfill_stage
     set needs_new_contact = (resolved_contact_id is null),
         resolved_contact_id = coalesce(resolved_contact_id, gen_random_uuid()),
         care_cycle_id = gen_random_uuid();

  -- Step 6: Insert new crm_contacts & update existing matched contacts
  insert into public.crm_contacts (
    contact_id, full_name, full_name_norm, full_name_folded,
    do_not_contact, dnc_reason, dnc_marked_at,
    worker_id, created_at, updated_at
  )
  select
    st.resolved_contact_id,
    st.full_name,
    st.full_name_norm,
    st.full_name_folded,
    st.is_excluded,
    case
      when st.is_excluded
        then pg_catalog.left('Tự động loại trừ theo lý do nghỉ: ' || coalesce(st.leave_reason_text, ''), 500)
      else null
    end,
    case when st.is_excluded then v_now else null end,
    st.root_worker_id,
    v_now,
    v_now
  from crm_backfill_stage st
  where st.needs_new_contact = true;

  update public.crm_contacts ct
     set do_not_contact = case when st.is_excluded then true else ct.do_not_contact end,
         dnc_reason = case
           when st.is_excluded
             then pg_catalog.left('Tự động loại trừ theo lý do nghỉ: ' || coalesce(st.leave_reason_text, ''), 500)
           else ct.dnc_reason
         end,
         dnc_marked_at = case
           when st.is_excluded then coalesce(ct.dnc_marked_at, v_now)
           else ct.dnc_marked_at
         end,
         worker_id = case
           when ct.worker_id is null
                and st.root_worker_id is not null
                and not exists (select 1 from public.crm_contacts o where o.worker_id = st.root_worker_id)
             then st.root_worker_id
           else ct.worker_id
         end,
         version = ct.version + 1
    from crm_backfill_stage st
   where st.needs_new_contact = false
     and ct.contact_id = st.resolved_contact_id
     and (
       st.is_excluded
       or (ct.worker_id is null and st.root_worker_id is not null)
     );

  -- Step 7: Insert crm_contact_phones safely with shared-phone detection (0 23505 collisions)
  create temp table crm_backfill_shared_phones (
    phone_normalized text primary key
  ) on commit drop;

  with all_phone_owners as (
    select cp.phone_normalized, cp.contact_id
      from public.crm_contact_phones cp
     where cp.active = true
    union
    select st.phone_normalized, st.resolved_contact_id as contact_id
      from crm_backfill_stage st
     where st.phone_normalized is not null
  )
  insert into crm_backfill_shared_phones (phone_normalized)
  select phone_normalized
    from all_phone_owners
   group by phone_normalized
  having pg_catalog.count(*) > 1;

  update public.crm_contact_phones cp
     set is_shared_phone = true
    from crm_backfill_shared_phones sp
   where cp.phone_normalized = sp.phone_normalized
     and cp.active = true
     and cp.is_shared_phone = false;

  with existing_primary as materialized (
    select distinct p.contact_id
      from public.crm_contact_phones p
     where p.active = true
       and p.is_primary = true
  ),
  staged_phones as (
    select distinct
      st.resolved_contact_id as contact_id,
      st.phone_normalized,
      (sp.phone_normalized is not null) as is_shared_phone
    from crm_backfill_stage st
    left join crm_backfill_shared_phones sp on sp.phone_normalized = st.phone_normalized
    where st.phone_normalized is not null
  )
  insert into public.crm_contact_phones (
    contact_id, phone_normalized, is_primary, is_shared_phone, active, created_at, updated_at
  )
  select
    sp.contact_id,
    sp.phone_normalized,
    (ep.contact_id is null),
    sp.is_shared_phone,
    true,
    v_now,
    v_now
  from staged_phones sp
  left join existing_primary ep on ep.contact_id = sp.contact_id
  on conflict (contact_id, phone_normalized) do update
    set active = true,
        is_shared_phone = public.crm_contact_phones.is_shared_phone or excluded.is_shared_phone;

  -- Step 8: Insert crm_care_cycles (excluded -> Kho Ngung cham soc; normal -> Kho Lead chung)
  insert into public.crm_care_cycles (
    care_cycle_id,
    contact_id,
    queue_state,
    stage,
    assigned_app_user_id,
    assigned_person_id,
    assigned_at,
    latest_source_channel,
    latest_source_at,
    target_project_id,
    target_industrial_park_id,
    offboarding_origin_kind,
    offboarding_partner_name,
    offboarding_last_project_id,
    offboarding_last_off_date,
    offboarding_leave_reason,
    archived_to_stop_care,
    closed_at,
    close_reason_code,
    close_note,
    stop_care_at,
    stop_care_by_app_user_id,
    stop_care_reason_code,
    stop_care_note,
    created_at,
    updated_at
  )
  select
    st.care_cycle_id,
    st.resolved_contact_id,
    case when st.is_excluded then 'CLOSED' else 'QUEUED' end,
    case when st.is_excluded then 'CLOSED_NO_CONVERT' else 'NEW' end,
    null,
    null,
    null,
    'OFFBOARDING',
    v_now,
    null,
    null,
    st.offboarding_origin_kind,
    st.offboarding_partner_name,
    st.last_project_id,
    st.last_off_date,
    pg_catalog.left(nullif(pg_catalog.btrim(st.leave_reason_text), ''), 500),
    st.is_excluded,
    case when st.is_excluded then v_now else null end,
    case when st.is_excluded then 'DISCIPLINARY_OR_INELIGIBLE' else null end,
    case
      when st.is_excluded
        then pg_catalog.left('Tự động loại trừ theo lý do nghỉ: ' || coalesce(st.leave_reason_text, ''), 500)
      else null
    end,
    case when st.is_excluded then v_now else null end,
    null,
    case when st.is_excluded then 'DISCIPLINARY_OR_INELIGIBLE' else null end,
    case
      when st.is_excluded
        then pg_catalog.left('Tự động loại trừ theo lý do nghỉ: ' || coalesce(st.leave_reason_text, ''), 500)
      else null
    end,
    v_now,
    v_now
  from crm_backfill_stage st;

  -- Step 9: Insert OFFBOARDING crm_lead_sources
  insert into public.crm_lead_sources (
    contact_id, care_cycle_id, source_channel, idempotency_source_key,
    offboarding_entry_id, raw_context, captured_at
  )
  select
    st.resolved_contact_id,
    st.care_cycle_id,
    'OFFBOARDING',
    'offboarding_event:' || st.last_off_event_id::text,
    st.entry_id,
    pg_catalog.jsonb_build_object(
      'trigger_source', 'HISTORICAL_OFFBOARDING_BACKFILL',
      'event_id', st.last_off_event_id,
      'entry_id', st.entry_id,
      'old_project_id', st.last_project_id,
      'previous_project_id', st.last_project_id,
      'old_project_name', st.last_project_name,
      'recruiter_id', st.recruiter_id,
      'provider_type', st.provider_type,
      'offboarding_origin_kind', st.offboarding_origin_kind,
      'leave_date', st.last_off_date,
      'leave_reason_text', st.leave_reason_text,
      'auto_stop_care_excluded', st.is_excluded
    )
    || case
         when st.collaborator_id is not null then pg_catalog.jsonb_build_object(
           'collaborator_id', st.collaborator_id,
           'collaborator_name', st.collaborator_name
         )
         else '{}'::jsonb
       end
    || case
         when st.offboarding_origin_kind = 'VENDOR' then pg_catalog.jsonb_build_object(
           'vendor_id', st.vendor_id,
           'vendor_name', st.vendor_name
         )
         else '{}'::jsonb
       end,
    v_now
  from crm_backfill_stage st
  on conflict (idempotency_source_key) do nothing;
end
$backfill$;

-- =============================================================================
-- SECTION 3: Updated Future OFF Trigger (0 grants, fail-open)
-- =============================================================================

create or replace function public.crm__internal_trg_employment_status_offboarding()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_auth_date date := public.direct_entry_authorization_date();
  v_eval_date date;
  v_rec record;
  v_policy public.crm_policy_settings%rowtype;
  v_phone text;
  v_name text;
  v_name_norm text;
  v_name_folded text;
  v_leave_reason_trimmed text;
  v_leave_reason_folded text;
  v_last_off_date date;
  v_is_excluded boolean := false;
  v_has_other_active boolean := false;
  v_has_dnc boolean := false;
  v_has_open boolean := false;
  v_has_recent_closed boolean := false;
  v_origin_kind text;
  v_partner_name text;
  v_priority_user_id uuid;
  v_weighted_user_id uuid;
  v_ingested jsonb;
  v_cycle_id uuid;
  v_cycle public.crm_care_cycles%rowtype;
  v_contact public.crm_contacts%rowtype;
  v_phone_is_shared boolean := false;
  v_dnc_reason text;
  v_idem_key text;
  v_raw_context jsonb;
begin
  if new.status is distinct from 'OFF' then
    return null;
  end if;

  select
    e.entry_id,
    e.employee_code,
    e.project_id,
    prj.display_name as project_name,
    e.recruiter_id,
    e.provider_type,
    e.collaborator_id,
    col.display_name as collaborator_name,
    case when e.provider_type = 'vendor' then coalesce(e.vendor_id, vnd_rpm.vendor_id) else null end as vendor_id,
    case when e.provider_type = 'vendor' then coalesce(vnd_entry.display_name, vnd_rpm.vendor_name) else null end as vendor_name,
    e.intake_confirmation_status,
    e.transfer_activation_pending,
    e.voided_at,
    e.deleted_at,
    s.state as submission_state,
    public.crm__internal_resolve_root_worker_id(e.worker_id) as root_worker_id,
    coalesce(wp.display_name, e.worker_details->>'display_name') as display_name,
    coalesce(
      public.crm__internal_normalize_phone(wp.phone),
      case
        when e.worker_details->'phone'->>'state' = 'provided'
          then public.crm__internal_normalize_phone(e.worker_details->'phone'->>'value')
        else null
      end
    ) as phone_normalized,
    case
      when e.worker_details->'national_id'->>'state' = 'provided'
           and public.direct_entry_is_canonical_national_id(
             public.direct_entry_canonical_national_id(e.worker_details->'national_id'->>'value')
           )
        then public.direct_entry_canonical_national_id(e.worker_details->'national_id'->>'value')
      else null
    end as national_id_norm
  into v_rec
  from public.direct_entries e
  join public.direct_entry_submissions s
    on s.submission_id = e.submission_id
  left join public.worker_profiles wp
    on wp.worker_id = public.crm__internal_resolve_root_worker_id(e.worker_id)
  left join public.direct_entry_projects prj
    on prj.project_id = e.project_id
  left join public.collaborators col
    on col.collaborator_id = e.collaborator_id
  left join public.vendors vnd_entry
    on e.provider_type = 'vendor'
   and vnd_entry.vendor_id = e.vendor_id
  left join lateral (
    select rpm.vendor_id, vnd.display_name as vendor_name
      from public.recruiter_provider_memberships rpm
      left join public.vendors vnd
        on vnd.vendor_id = rpm.vendor_id
     where e.provider_type = 'vendor'
       and rpm.recruiter_id = e.recruiter_id
       and rpm.provider_type = 'vendor'
       and rpm.is_current = true
     order by rpm.valid_from desc
     limit 1
  ) vnd_rpm on e.provider_type = 'vendor'
  where e.entry_id = new.entry_id;

  if not found
     or v_rec.submission_state <> 'SUBMITTED'
     or v_rec.voided_at is not null
     or v_rec.deleted_at is not null then
    return null;
  end if;

  v_phone := v_rec.phone_normalized;
  v_name := coalesce(
    nullif(
      pg_catalog.left(
        pg_catalog.btrim(
          pg_catalog.regexp_replace(
            pg_catalog.regexp_replace(coalesce(v_rec.display_name, ''), '[\x00-\x1F\x7F]+', ' ', 'g'),
            '\s+', ' ', 'g'
          )
        ),
        160
      ),
      ''
    ),
    v_rec.employee_code
  );
  v_name_norm := coalesce(
    nullif(pg_catalog.left(pg_catalog.btrim(public.worker_identity_normalize_name(v_name)), 200), ''),
    v_name
  );
  v_name_folded := coalesce(
    nullif(pg_catalog.left(pg_catalog.btrim(public.crm__internal_fold_vietnamese(v_name)), 200), ''),
    pg_catalog.lower(v_name)
  );

  select p.*
    into v_policy
    from public.crm_policy_settings p
   where p.policy_key = 'DEFAULT';

  if not found then
    return null;
  end if;

  v_idem_key := 'offboarding_event:' || new.event_id::text;
  if exists (
    select 1 from public.crm_lead_sources ls where ls.idempotency_source_key = v_idem_key
  ) then
    return null;
  end if;

  v_last_off_date := coalesce(new.leave_date, new.effective_date);
  v_leave_reason_trimmed := pg_catalog.left(nullif(pg_catalog.btrim(new.leave_reason_text), ''), 500);
  v_leave_reason_folded := public.crm__internal_fold_vietnamese(coalesce(new.leave_reason_text, ''));
  v_is_excluded := exists (
    select 1
      from unnest(coalesce(v_policy.excluded_leave_reason_keywords, array[]::text[])) as kw
     where nullif(public.crm__internal_fold_vietnamese(kw), '') is not null
       and pg_catalog.strpos(v_leave_reason_folded, public.crm__internal_fold_vietnamese(kw)) > 0
  );

  v_eval_date := greatest(v_auth_date, coalesce(new.effective_date, v_auth_date));

  -- Check if worker has another active ON or PENDING entry (read-only)
  with peer_entries as (
    select e2.entry_id, e2.intake_confirmation_status, e2.transfer_activation_pending
      from public.direct_entries e2
      join public.direct_entry_submissions s2
        on s2.submission_id = e2.submission_id
       and s2.state = 'SUBMITTED'
     where e2.voided_at is null
       and e2.deleted_at is null
       and (
         e2.entry_id = v_rec.entry_id
         or (v_rec.root_worker_id is not null and public.crm__internal_resolve_root_worker_id(e2.worker_id) = v_rec.root_worker_id)
         or (
           v_rec.national_id_norm is not null
           and e2.worker_details->'national_id'->>'state' = 'provided'
           and public.direct_entry_canonical_national_id(e2.worker_details->'national_id'->>'value') = v_rec.national_id_norm
         )
       )
  )
  select (
    exists (
      select 1 from peer_entries pe
       where pe.intake_confirmation_status = 'PENDING'
          or pe.transfer_activation_pending = true
    )
    or exists (
      select 1
        from peer_entries pe
        cross join lateral (
          select ev.status
            from public.direct_entry_employment_status_events ev
           where ev.entry_id = pe.entry_id
             and ev.effective_date <= v_eval_date
             and not exists (
               select 1 from public.direct_entry_employment_status_events r
                where r.supersedes_event_id = ev.event_id
             )
           order by ev.effective_date desc, ev.version desc, ev.event_id desc
           limit 1
        ) st
       where st.status = 'ON'
    )
  ) into v_has_other_active;

  if v_has_other_active then
    return null;
  end if;

  with matched_contacts as (
    select distinct ct.contact_id, ct.do_not_contact
      from public.crm_contacts ct
      left join public.crm_contact_phones cp
        on cp.contact_id = ct.contact_id
       and cp.active = true
     where (v_rec.root_worker_id is not null and ct.worker_id = v_rec.root_worker_id)
        or (v_phone is not null and cp.phone_normalized = v_phone and cp.is_shared_phone = false)
        or (v_phone is not null and cp.phone_normalized = v_phone and cp.is_shared_phone = true and ct.full_name_folded = v_name_folded)
  )
  select
    coalesce(pg_catalog.bool_or(mc.do_not_contact), false),
    exists (
      select 1
        from public.crm_care_cycles c
        join matched_contacts mc2 on mc2.contact_id = c.contact_id
       where c.queue_state in ('QUEUED', 'ASSIGNED')
    ),
    (
      v_policy.recare_cooldown_after_closed_cycle_days > 0
      and exists (
        select 1
          from public.crm_care_cycles c
          join matched_contacts mc2 on mc2.contact_id = c.contact_id
         where c.queue_state = 'CLOSED'
           and c.closed_at is not null
           and c.closed_at > v_now - pg_catalog.make_interval(days => v_policy.recare_cooldown_after_closed_cycle_days)
      )
    )
    into v_has_dnc, v_has_open, v_has_recent_closed
    from matched_contacts mc;

  v_origin_kind := case
    when v_rec.provider_type = 'vendor' then 'VENDOR'
    when v_rec.provider_type = 'hrp' and v_rec.collaborator_id is not null then 'HRP_CTV'
    else 'HRP_DIRECT'
  end;

  v_partner_name := case
    when v_origin_kind = 'VENDOR' then pg_catalog.left(nullif(pg_catalog.btrim(v_rec.vendor_name), ''), 256)
    when v_origin_kind = 'HRP_CTV' then pg_catalog.left(nullif(pg_catalog.btrim(v_rec.collaborator_name), ''), 256)
    else null
  end;

  v_raw_context := pg_catalog.jsonb_build_object(
    'trigger_source', 'OFFBOARDING_EVENT_TRIGGER',
    'event_id', new.event_id,
    'entry_id', v_rec.entry_id,
    'old_project_id', v_rec.project_id,
    'previous_project_id', v_rec.project_id,
    'old_project_name', v_rec.project_name,
    'recruiter_id', v_rec.recruiter_id,
    'provider_type', v_rec.provider_type,
    'offboarding_origin_kind', v_origin_kind,
    'leave_date', v_last_off_date,
    'leave_reason_text', new.leave_reason_text,
    'auto_stop_care_excluded', v_is_excluded
  );
  if v_rec.collaborator_id is not null then
    v_raw_context := v_raw_context || pg_catalog.jsonb_build_object(
      'collaborator_id', v_rec.collaborator_id,
      'collaborator_name', v_rec.collaborator_name
    );
  end if;
  if v_origin_kind = 'VENDOR' then
    v_raw_context := v_raw_context || pg_catalog.jsonb_build_object(
      'vendor_id', v_rec.vendor_id,
      'vendor_name', v_rec.vendor_name
    );
  end if;

  -- Excluded leave-reason keywords -> route directly into Kho Ngung cham soc (if contact has no open cycle)
  if v_is_excluded then
    if v_has_open then
      return null;
    end if;

    v_dnc_reason := pg_catalog.left(
      'Tự động loại trừ theo lý do nghỉ: ' || coalesce(new.leave_reason_text, ''),
      500
    );

    if v_phone is not null then
      perform pg_catalog.pg_advisory_xact_lock(public.crm__internal_lock_key('phone:' || v_phone));
    end if;
    if v_rec.root_worker_id is not null then
      perform pg_catalog.pg_advisory_xact_lock(public.crm__internal_lock_key('worker:' || v_rec.root_worker_id::text));
    end if;
    perform pg_catalog.pg_advisory_xact_lock(public.crm__internal_lock_key('source:' || v_idem_key));

    if exists (select 1 from public.crm_lead_sources ls where ls.idempotency_source_key = v_idem_key) then
      return null;
    end if;

    if v_rec.root_worker_id is not null then
      select ct.*
        into v_contact
        from public.crm_contacts ct
       where ct.worker_id = v_rec.root_worker_id
       for update;
    end if;

    if v_contact.contact_id is null and v_phone is not null then
      select ct.*
        into v_contact
        from public.crm_contact_phones cp
        join public.crm_contacts ct on ct.contact_id = cp.contact_id
       where cp.phone_normalized = v_phone
         and cp.active = true
         and cp.is_shared_phone = false
       limit 1
       for update of ct;

      if v_contact.contact_id is null then
        select ct.*
          into v_contact
          from public.crm_contact_phones cp
          join public.crm_contacts ct on ct.contact_id = cp.contact_id
         where cp.phone_normalized = v_phone
           and cp.active = true
           and cp.is_shared_phone = true
           and ct.full_name_folded = v_name_folded
         order by ct.created_at asc
         limit 1
         for update of ct;
      end if;
    end if;

    if v_contact.contact_id is not null then
      if exists (
        select 1
          from public.crm_care_cycles c
         where c.contact_id = v_contact.contact_id
           and c.queue_state in ('QUEUED', 'ASSIGNED')
      ) then
        return null;
      end if;

      update public.crm_contacts ct
         set do_not_contact = true,
             dnc_reason = v_dnc_reason,
             dnc_marked_at = coalesce(ct.dnc_marked_at, v_now),
             worker_id = case
               when ct.worker_id is null
                    and v_rec.root_worker_id is not null
                    and not exists (select 1 from public.crm_contacts o where o.worker_id = v_rec.root_worker_id)
                 then v_rec.root_worker_id
               else ct.worker_id
             end,
             version = ct.version + 1
       where ct.contact_id = v_contact.contact_id
       returning * into v_contact;
    else
      insert into public.crm_contacts (
        full_name, full_name_norm, full_name_folded,
        do_not_contact, dnc_reason, dnc_marked_at,
        worker_id, created_at, updated_at
      ) values (
        v_name, v_name_norm, v_name_folded,
        true, v_dnc_reason, v_now,
        v_rec.root_worker_id, v_now, v_now
      ) returning * into v_contact;
    end if;

    if v_phone is not null then
      select exists (
        select 1
          from public.crm_contact_phones cp
         where cp.phone_normalized = v_phone
           and cp.active = true
           and cp.contact_id <> v_contact.contact_id
      ) into v_phone_is_shared;

      if v_phone_is_shared then
        update public.crm_contact_phones
           set is_shared_phone = true
         where phone_normalized = v_phone
           and active = true
           and is_shared_phone = false;
      end if;

      insert into public.crm_contact_phones (
        contact_id, phone_normalized, is_primary, is_shared_phone, active
      ) values (
        v_contact.contact_id,
        v_phone,
        not exists (
          select 1 from public.crm_contact_phones p
           where p.contact_id = v_contact.contact_id and p.active = true and p.is_primary = true
        ),
        v_phone_is_shared,
        true
      )
      on conflict (contact_id, phone_normalized) do update
        set active = true,
            is_shared_phone = public.crm_contact_phones.is_shared_phone or excluded.is_shared_phone;
    end if;

    insert into public.crm_care_cycles (
      contact_id, queue_state, stage,
      latest_source_channel, latest_source_at,
      target_project_id, target_industrial_park_id,
      offboarding_origin_kind, offboarding_partner_name,
      offboarding_last_project_id, offboarding_last_off_date, offboarding_leave_reason,
      archived_to_stop_care,
      closed_at, close_reason_code, close_note,
      stop_care_at, stop_care_by_app_user_id, stop_care_reason_code, stop_care_note,
      created_at, updated_at
    ) values (
      v_contact.contact_id, 'CLOSED', 'CLOSED_NO_CONVERT',
      'OFFBOARDING', v_now,
      null, null,
      v_origin_kind, v_partner_name,
      v_rec.project_id, v_last_off_date, v_leave_reason_trimmed,
      true,
      v_now, 'DISCIPLINARY_OR_INELIGIBLE', v_dnc_reason,
      v_now, null, 'DISCIPLINARY_OR_INELIGIBLE', v_dnc_reason,
      v_now, v_now
    ) returning * into v_cycle;

    insert into public.crm_lead_sources (
      contact_id, care_cycle_id, source_channel, idempotency_source_key,
      offboarding_entry_id, raw_context, captured_at
    ) values (
      v_contact.contact_id, v_cycle.care_cycle_id, 'OFFBOARDING', v_idem_key,
      v_rec.entry_id, v_raw_context, v_now
    ) on conflict (idempotency_source_key) do nothing;

    insert into public.crm_assignment_events (
      care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
      actor_app_user_id, reason, metadata, created_at
    ) values (
      v_cycle.care_cycle_id,
      'MOVE_TO_STOP_CARE',
      null,
      null,
      null,
      v_dnc_reason,
      pg_catalog.jsonb_build_object(
        'event_id', new.event_id,
        'entry_id', v_rec.entry_id,
        'offboarding_origin_kind', v_origin_kind,
        'reason_code', 'DISCIPLINARY_OR_INELIGIBLE',
        'auto_excluded', true
      ),
      v_now
    );

    return null;
  end if;

  if v_has_dnc or v_has_open or v_has_recent_closed then
    return null;
  end if;

  -- Normal OFF flow: HRP_DIRECT / HRP_CTV (with phone) -> X1 priority recruiter; VENDOR (or no-phone) -> Kho Lead chung
  v_priority_user_id := null;
  if v_origin_kind <> 'VENDOR'
     and v_phone is not null
     and v_policy.auto_assign_offboarding_to_recruiter then
    v_priority_user_id := public.crm__internal_resolve_offboarding_priority_recruiter(v_rec.recruiter_id);
  end if;

  v_ingested := public.crm__internal_ingest_lead(
    p_source_channel => 'OFFBOARDING',
    p_idempotency_source_key => v_idem_key,
    p_full_name => v_name,
    p_phone => v_phone,
    p_offboarding_entry_id => v_rec.entry_id,
    p_worker_id => v_rec.root_worker_id,
    p_desired_project_id => null,
    p_raw_context => v_raw_context,
    p_assign_to_app_user_id => v_priority_user_id,
    p_captured_at => v_now
  );

  v_cycle_id := (v_ingested->>'care_cycle_id')::uuid;

  select c.*
    into v_cycle
    from public.crm_care_cycles c
   where c.care_cycle_id = v_cycle_id
   for update;

  if found then
    -- Always populate offboarding metadata on the cycle
    update public.crm_care_cycles c
       set offboarding_origin_kind = coalesce(c.offboarding_origin_kind, v_origin_kind),
           offboarding_partner_name = coalesce(c.offboarding_partner_name, v_partner_name),
           offboarding_last_project_id = coalesce(v_rec.project_id, c.offboarding_last_project_id),
           offboarding_last_off_date = coalesce(v_last_off_date, c.offboarding_last_off_date),
           offboarding_leave_reason = coalesce(v_leave_reason_trimmed, c.offboarding_leave_reason)
     where c.care_cycle_id = v_cycle_id
     returning * into v_cycle;

    if (v_ingested->>'dedup_outcome') in ('NEW_CONTACT_AND_CYCLE', 'REUSED_CONTACT_NEW_CYCLE') then
      if v_origin_kind = 'VENDOR' then
        update public.crm_care_cycles c
           set queue_state = 'QUEUED',
               assigned_app_user_id = null,
               assigned_person_id = null,
               assigned_at = null,
               assignment_origin = null,
               priority_reclaim_due_at = null
         where c.care_cycle_id = v_cycle_id;
      elsif v_priority_user_id is not null and v_cycle.queue_state = 'ASSIGNED' then
        update public.crm_care_cycles c
           set assignment_origin = 'PRIORITY_OFFBOARDING_RECRUITER',
               priority_reclaim_due_at = v_now + pg_catalog.make_interval(days => v_policy.recruiter_offboarding_priority_days)
         where c.care_cycle_id = v_cycle_id;

        insert into public.crm_assignment_events (
          care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
          actor_app_user_id, reason, metadata, created_at
        ) values (
          v_cycle_id,
          'PRIORITY_AUTO_ASSIGN',
          null,
          v_priority_user_id,
          null,
          'PRIORITY_OFFBOARDING_RECRUITER',
          pg_catalog.jsonb_build_object(
            'event_id', new.event_id,
            'entry_id', v_rec.entry_id,
            'recruiter_id', v_rec.recruiter_id,
            'offboarding_origin_kind', v_origin_kind,
            'priority_days', v_policy.recruiter_offboarding_priority_days
          ),
          v_now
        );
      elsif v_phone is not null and v_cycle.queue_state = 'QUEUED' and v_policy.auto_weighted_dispatch_enabled then
        v_weighted_user_id := public.crm__internal_pick_weighted_agent(
          v_cycle.previous_assigned_app_user_id, null, '{}'::jsonb
        );
        if v_weighted_user_id is not null then
          update public.crm_care_cycles c
             set queue_state = 'ASSIGNED',
                 assigned_app_user_id = v_weighted_user_id,
                 assigned_person_id = public.crm__internal_resolve_active_person_id(v_weighted_user_id),
                 assigned_at = v_now,
                 assignment_origin = 'WEIGHTED_AUTO_DISPATCH',
                 priority_reclaim_due_at = null
           where c.care_cycle_id = v_cycle_id;

          insert into public.crm_assignment_events (
            care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
            actor_app_user_id, reason, metadata, created_at
          ) values (
            v_cycle_id,
            'WEIGHTED_AUTO_ASSIGN',
            null,
            v_weighted_user_id,
            null,
            'OFFBOARDING_FALLBACK_WEIGHTED_DISPATCH',
            pg_catalog.jsonb_build_object(
              'event_id', new.event_id,
              'entry_id', v_rec.entry_id,
              'offboarding_origin_kind', v_origin_kind
            ),
            v_now
          );
        end if;
      end if;
    end if;
  end if;

  return null;
exception
  -- Fail-open guarantee: CRM trigger must NEVER break operator OFF recording
  when others then
    return null;
end;
$function$;

revoke all on function public.crm__internal_trg_employment_status_offboarding()
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 4: Policy & Actor Access Lock (Self-Claim Always Disabled for Agents)
-- =============================================================================

create or replace function public.crm_resolve_actor_access(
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
  v_user public.direct_entry_app_users%rowtype;
  v_is_full_admin boolean := false;
  v_roles text[] := array[]::text[];
  v_actor_person_id uuid := null;
  v_has_admin boolean := false;
  v_has_manager boolean := false;
  v_has_agent boolean := false;
  v_has_bod boolean := false;
  v_can_manage boolean := false;
  v_can_access boolean := false;
begin
  if p_auth_subject is null or p_app_user_id is null then
    perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
  end if;

  select u.*
    into v_user
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id
     and u.auth_subject = p_auth_subject;

  -- Spoofed or nonexistent actor mapping -> fail closed via canonical guard (42501)
  if not found then
    perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
  end if;

  -- Validly mapped but disabled or external account -> fail closed with can_access = false
  if not v_user.enabled or public.direct_entry_authz__internal_is_external_account(p_app_user_id) then
    return pg_catalog.jsonb_build_object(
      'can_access', false,
      'is_full_admin', false,
      'roles', '[]'::jsonb,
      'can_operate_leads', false,
      'can_self_claim_queue', false,
      'can_manage_crm', false,
      'can_admin_crm', false,
      'can_view_bod_analytics', false,
      'actor_person_id', null
    );
  end if;

  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  v_is_full_admin := public.crm__internal_is_full_admin(p_app_user_id);

  select coalesce(
    array(
      select distinct mr.role_code
        from public.authz_user_group_members m
        join public.authz_user_groups g
          on g.group_id = m.group_id
         and g.active = true
         and g.team_id is null
         and g.is_system_admin = false
        join public.organization_departments d
          on d.department_id = g.department_id
         and d.is_active = true
        join public.authz_user_group_module_roles mr
          on mr.group_id = g.group_id
         and mr.module_code = 'crm'
         and mr.ended_at is null
         and mr.started_at <= pg_catalog.clock_timestamp()
       where m.app_user_id = p_app_user_id
         and m.ended_at is null
         and m.started_at <= pg_catalog.clock_timestamp()
       order by mr.role_code asc
    ),
    array[]::text[]
  ) into v_roles;

  v_actor_person_id := public.crm__internal_resolve_active_person_id(p_app_user_id);

  v_has_admin := v_is_full_admin or ('CRM_ADMIN' = any(v_roles));
  v_has_manager := ('CRM_MANAGER' = any(v_roles));
  v_has_agent := ('CRM_AGENT' = any(v_roles));
  v_has_bod := ('CRM_BOD_VIEWER' = any(v_roles));
  v_can_manage := v_has_admin or v_has_manager;
  v_can_access := v_can_manage or v_has_agent or v_has_bod;

  -- Pillar 2: can_self_claim_queue is ALWAYS false when not v_can_manage
  return pg_catalog.jsonb_build_object(
    'can_access', v_can_access,
    'is_full_admin', v_is_full_admin,
    'roles', coalesce(pg_catalog.to_jsonb(v_roles), '[]'::jsonb),
    'can_operate_leads', (v_can_manage or v_has_agent),
    'can_self_claim_queue', v_can_manage,
    'can_manage_crm', v_can_manage,
    'can_admin_crm', v_has_admin,
    'can_view_bod_analytics', (v_can_manage or v_has_bod),
    'actor_person_id', v_actor_person_id
  );
end;
$function$;

revoke all on function public.crm_resolve_actor_access(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_resolve_actor_access(uuid, uuid)
  to service_role;

create or replace function public.crm_update_policy_settings_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_expected_version integer,
  p_lead_protection_window_days integer,
  p_appointment_protection_grace_days integer,
  p_handoff_auto_match_days integer,
  p_unworked_reclaim_hours integer,
  p_default_offboarding_cooldown_days integer,
  p_recare_cooldown_after_closed_cycle_days integer,
  p_excluded_leave_reason_keywords text[],
  p_allow_agent_self_claim_queue boolean,
  p_reason text default null,
  p_idempotency_key text default null,
  p_auto_assign_offboarding_to_recruiter boolean default true,
  p_recruiter_offboarding_priority_days integer default 7,
  p_auto_assign_web_lead_to_pm boolean default true,
  p_web_lead_pm_priority_days integer default 3,
  p_auto_weighted_dispatch_enabled boolean default false
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'UPDATE_POLICY';
  v_reason text := nullif(pg_catalog.btrim(p_reason), '');
  v_keywords text[];
  v_hash text;
  v_replayed jsonb;
  v_before public.crm_policy_settings%rowtype;
  v_after public.crm_policy_settings%rowtype;
  v_before_json jsonb;
  v_after_json jsonb;
begin
  perform public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'ADMIN');

  if p_expected_version is null or p_expected_version < 1
     or p_lead_protection_window_days is null or p_lead_protection_window_days not between 1 and 365
     or p_appointment_protection_grace_days is null or p_appointment_protection_grace_days not between 0 and 90
     or p_handoff_auto_match_days is null or p_handoff_auto_match_days not between 1 and 60
     or p_unworked_reclaim_hours is null or p_unworked_reclaim_hours not between 1 and 720
     or p_default_offboarding_cooldown_days is null or p_default_offboarding_cooldown_days not between 0 and 365
     or p_recare_cooldown_after_closed_cycle_days is null or p_recare_cooldown_after_closed_cycle_days not between 0 and 365
     or p_allow_agent_self_claim_queue is null
     or p_auto_assign_offboarding_to_recruiter is null
     or p_recruiter_offboarding_priority_days is null or p_recruiter_offboarding_priority_days not between 1 and 90
     or p_auto_assign_web_lead_to_pm is null
     or p_web_lead_pm_priority_days is null or p_web_lead_pm_priority_days not between 1 and 90
     or p_auto_weighted_dispatch_enabled is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if v_reason is not null and pg_catalog.char_length(v_reason) > 500 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_keywords := coalesce(
    array(
      select distinct nullif(pg_catalog.btrim(x), '')
        from unnest(coalesce(p_excluded_leave_reason_keywords, array[]::text[])) as x
       where nullif(pg_catalog.btrim(x), '') is not null
       order by 1 asc
    ),
    array[]::text[]
  );
  if coalesce(pg_catalog.array_length(v_keywords, 1), 0) > 50 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'expected_version', p_expected_version,
      'lead_protection_window_days', p_lead_protection_window_days,
      'appointment_protection_grace_days', p_appointment_protection_grace_days,
      'handoff_auto_match_days', p_handoff_auto_match_days,
      'unworked_reclaim_hours', p_unworked_reclaim_hours,
      'default_offboarding_cooldown_days', p_default_offboarding_cooldown_days,
      'recare_cooldown_after_closed_cycle_days', p_recare_cooldown_after_closed_cycle_days,
      'excluded_leave_reason_keywords', pg_catalog.to_jsonb(v_keywords),
      'allow_agent_self_claim_queue', false,
      'auto_assign_offboarding_to_recruiter', p_auto_assign_offboarding_to_recruiter,
      'recruiter_offboarding_priority_days', p_recruiter_offboarding_priority_days,
      'auto_assign_web_lead_to_pm', p_auto_assign_web_lead_to_pm,
      'web_lead_pm_priority_days', p_web_lead_pm_priority_days,
      'auto_weighted_dispatch_enabled', p_auto_weighted_dispatch_enabled,
      'reason', v_reason
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  select p.*
    into v_before
    from public.crm_policy_settings p
   where p.policy_key = 'DEFAULT'
   for update;

  if v_before.version <> p_expected_version then
    raise exception 'VERSION_CONFLICT'
      using errcode = 'PT409',
            detail = pg_catalog.jsonb_build_object('current_version', v_before.version)::text;
  end if;

  v_before_json := pg_catalog.jsonb_build_object(
    'policy_key', v_before.policy_key,
    'lead_protection_window_days', v_before.lead_protection_window_days,
    'appointment_protection_grace_days', v_before.appointment_protection_grace_days,
    'handoff_auto_match_days', v_before.handoff_auto_match_days,
    'unworked_reclaim_hours', v_before.unworked_reclaim_hours,
    'default_offboarding_cooldown_days', v_before.default_offboarding_cooldown_days,
    'recare_cooldown_after_closed_cycle_days', v_before.recare_cooldown_after_closed_cycle_days,
    'excluded_leave_reason_keywords', pg_catalog.to_jsonb(v_before.excluded_leave_reason_keywords),
    'allow_agent_self_claim_queue', v_before.allow_agent_self_claim_queue,
    'auto_assign_offboarding_to_recruiter', v_before.auto_assign_offboarding_to_recruiter,
    'recruiter_offboarding_priority_days', v_before.recruiter_offboarding_priority_days,
    'auto_assign_web_lead_to_pm', v_before.auto_assign_web_lead_to_pm,
    'web_lead_pm_priority_days', v_before.web_lead_pm_priority_days,
    'auto_weighted_dispatch_enabled', v_before.auto_weighted_dispatch_enabled,
    'version', v_before.version
  );

  -- Pillar 2: force allow_agent_self_claim_queue = false so agents can never self-claim from pool
  update public.crm_policy_settings p
     set lead_protection_window_days = p_lead_protection_window_days,
         appointment_protection_grace_days = p_appointment_protection_grace_days,
         handoff_auto_match_days = p_handoff_auto_match_days,
         unworked_reclaim_hours = p_unworked_reclaim_hours,
         default_offboarding_cooldown_days = p_default_offboarding_cooldown_days,
         recare_cooldown_after_closed_cycle_days = p_recare_cooldown_after_closed_cycle_days,
         excluded_leave_reason_keywords = v_keywords,
         allow_agent_self_claim_queue = false,
         auto_assign_offboarding_to_recruiter = p_auto_assign_offboarding_to_recruiter,
         recruiter_offboarding_priority_days = p_recruiter_offboarding_priority_days,
         auto_assign_web_lead_to_pm = p_auto_assign_web_lead_to_pm,
         web_lead_pm_priority_days = p_web_lead_pm_priority_days,
         auto_weighted_dispatch_enabled = p_auto_weighted_dispatch_enabled,
         version = p.version + 1,
         updated_by_app_user_id = p_app_user_id
   where p.policy_key = 'DEFAULT'
   returning * into v_after;

  v_after_json := pg_catalog.jsonb_build_object(
    'policy_key', v_after.policy_key,
    'lead_protection_window_days', v_after.lead_protection_window_days,
    'appointment_protection_grace_days', v_after.appointment_protection_grace_days,
    'handoff_auto_match_days', v_after.handoff_auto_match_days,
    'unworked_reclaim_hours', v_after.unworked_reclaim_hours,
    'default_offboarding_cooldown_days', v_after.default_offboarding_cooldown_days,
    'recare_cooldown_after_closed_cycle_days', v_after.recare_cooldown_after_closed_cycle_days,
    'excluded_leave_reason_keywords', pg_catalog.to_jsonb(v_after.excluded_leave_reason_keywords),
    'allow_agent_self_claim_queue', v_after.allow_agent_self_claim_queue,
    'auto_assign_offboarding_to_recruiter', v_after.auto_assign_offboarding_to_recruiter,
    'recruiter_offboarding_priority_days', v_after.recruiter_offboarding_priority_days,
    'auto_assign_web_lead_to_pm', v_after.auto_assign_web_lead_to_pm,
    'web_lead_pm_priority_days', v_after.web_lead_pm_priority_days,
    'auto_weighted_dispatch_enabled', v_after.auto_weighted_dispatch_enabled,
    'version', v_after.version,
    'updated_by_app_user_id', v_after.updated_by_app_user_id,
    'updated_at', public.crm__internal_iso_utc(v_after.updated_at)
  );

  insert into public.crm_policy_revisions (
    policy_key, version, actor_app_user_id, reason, before_snapshot, after_snapshot
  ) values (
    'DEFAULT', v_after.version, p_app_user_id, v_reason, v_before_json, v_after_json
  );

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object('policy', v_after_json)
  );
end;
$function$;

revoke all on function public.crm_update_policy_settings_v1(
  uuid, uuid, integer, integer, integer, integer, integer, integer, integer, text[], boolean, text, text, boolean, integer, boolean, integer, boolean
) from public, anon, authenticated, service_role;
grant execute on function public.crm_update_policy_settings_v1(
  uuid, uuid, integer, integer, integer, integer, integer, integer, integer, text[], boolean, text, text, boolean, integer, boolean, integer, boolean
) to service_role;

-- =============================================================================
-- SECTION 5: Care Cycle Detail & Today Workspace RPCs
-- =============================================================================

create or replace function public.crm_get_care_cycle_detail_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_care_cycle_id uuid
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
  v_auth_date date := public.direct_entry_authorization_date();
  v_mask_phone boolean;
  v_redact_vendor boolean;
  v_cycle public.crm_care_cycles%rowtype;
  v_contact public.crm_contacts%rowtype;
  v_tags jsonb := '[]'::jsonb;
  v_offboarding_partner_name text;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  if p_care_cycle_id is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  select c.*
    into v_cycle
    from public.crm_care_cycles c
   where c.care_cycle_id = p_care_cycle_id;

  if not found then
    raise exception 'CARE_CYCLE_NOT_FOUND' using errcode = 'P0002';
  end if;

  -- Pillar 2: non-managers may ONLY view cycles assigned to themselves and not archived to stop-care
  if not v_can_manage
     and (
       v_cycle.assigned_app_user_id is distinct from p_app_user_id
       or coalesce(v_cycle.archived_to_stop_care, false)
     ) then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  v_mask_phone := (not v_can_manage and v_cycle.queue_state = 'QUEUED');
  v_redact_vendor := (not v_can_manage and coalesce(v_cycle.offboarding_origin_kind = 'VENDOR', false));

  select ct.*
    into v_contact
    from public.crm_contacts ct
   where ct.contact_id = v_cycle.contact_id;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'tag_id', t.tag_id,
        'code', t.code,
        'label', t.label,
        'color_key', t.color_key,
        'stage_hint', t.stage_hint
      )
      order by t.sort_order asc, t.label asc, t.tag_id asc
    ),
    '[]'::jsonb
  )
    into v_tags
    from public.crm_care_cycle_tags cct
    join public.crm_tags t on t.tag_id = cct.tag_id
   where cct.care_cycle_id = v_cycle.care_cycle_id;

  if v_redact_vendor then
    v_offboarding_partner_name := null;
  else
    select coalesce(
      case
        when not v_can_manage and v_cycle.offboarding_origin_kind = 'VENDOR' then null
        else v_cycle.offboarding_partner_name
      end,
      (
        select case
          when not v_can_manage then ls.raw_context->>'collaborator_name'
          else coalesce(ls.raw_context->>'vendor_name', ls.raw_context->>'collaborator_name')
        end
          from public.crm_lead_sources ls
         where ls.care_cycle_id = v_cycle.care_cycle_id
           and ls.source_channel = 'OFFBOARDING'
         order by ls.captured_at desc, ls.lead_source_id desc
         limit 1
      )
    ) into v_offboarding_partner_name;
  end if;

  return pg_catalog.jsonb_build_object(
    'cycle', pg_catalog.jsonb_build_object(
      'care_cycle_id', v_cycle.care_cycle_id,
      'contact_id', v_cycle.contact_id,
      'queue_state', v_cycle.queue_state,
      'stage', v_cycle.stage,
      'phone_masked', v_mask_phone,
      'tags', v_tags,
      'assigned_app_user_id', v_cycle.assigned_app_user_id,
      'assigned_display_name', (
        select u.display_name from public.direct_entry_app_users u where u.app_user_id = v_cycle.assigned_app_user_id
      ),
      'assigned_person_id', v_cycle.assigned_person_id,
      'assigned_at', public.crm__internal_iso_utc(v_cycle.assigned_at),
      'assignment_origin', v_cycle.assignment_origin,
      'priority_reclaim_due_at', public.crm__internal_iso_utc(v_cycle.priority_reclaim_due_at),
      'previous_assigned_app_user_id', v_cycle.previous_assigned_app_user_id,
      'last_reclaim_reason', v_cycle.last_reclaim_reason,
      'reclaimed_to_pool_count', v_cycle.reclaimed_to_pool_count,
      'offboarding_origin_kind', case
        when v_redact_vendor then null
        else v_cycle.offboarding_origin_kind
      end,
      'offboarding_partner_name', case
        when v_redact_vendor then null
        else v_offboarding_partner_name
      end,
      'offboarding_last_project_id', v_cycle.offboarding_last_project_id,
      'offboarding_last_project_name', (
        select prj.display_name from public.direct_entry_projects prj where prj.project_id = v_cycle.offboarding_last_project_id
      ),
      'offboarding_last_off_date', v_cycle.offboarding_last_off_date,
      'days_since_off', case
        when v_cycle.offboarding_last_off_date is not null
          then (v_auth_date - v_cycle.offboarding_last_off_date)::integer
        else null
      end,
      'offboarding_leave_reason', v_cycle.offboarding_leave_reason,
      'stop_care_proposed_at', public.crm__internal_iso_utc(v_cycle.stop_care_proposed_at),
      'stop_care_proposed_by_app_user_id', v_cycle.stop_care_proposed_by_app_user_id,
      'stop_care_proposed_by_display_name', (
        select u.display_name from public.direct_entry_app_users u where u.app_user_id = v_cycle.stop_care_proposed_by_app_user_id
      ),
      'stop_care_proposed_reason_code', v_cycle.stop_care_proposed_reason_code,
      'stop_care_proposed_note', v_cycle.stop_care_proposed_note,
      'archived_to_stop_care', v_cycle.archived_to_stop_care,
      'stop_care_at', public.crm__internal_iso_utc(v_cycle.stop_care_at),
      'stop_care_by_app_user_id', v_cycle.stop_care_by_app_user_id,
      'stop_care_by_display_name', (
        select u.display_name from public.direct_entry_app_users u where u.app_user_id = v_cycle.stop_care_by_app_user_id
      ),
      'stop_care_reason_code', v_cycle.stop_care_reason_code,
      'stop_care_note', v_cycle.stop_care_note
    ) || pg_catalog.jsonb_build_object(
      'first_attempt_at', public.crm__internal_iso_utc(v_cycle.first_attempt_at),
      'last_attempt_at', public.crm__internal_iso_utc(v_cycle.last_attempt_at),
      'last_meaningful_touch_at', public.crm__internal_iso_utc(v_cycle.last_meaningful_touch_at),
      'last_outcome_code', v_cycle.last_outcome_code,
      'next_action_due_at', public.crm__internal_iso_utc(v_cycle.next_action_due_at),
      'latest_source_channel', v_cycle.latest_source_channel,
      'latest_source_at', public.crm__internal_iso_utc(v_cycle.latest_source_at),
      'target_project_id', v_cycle.target_project_id,
      'target_project_name', (
        select prj.display_name from public.direct_entry_projects prj where prj.project_id = v_cycle.target_project_id
      ),
      'target_industrial_park_id', v_cycle.target_industrial_park_id,
      'target_industrial_park_name', (
        select ip.display_name from public.industrial_parks ip where ip.industrial_park_id = v_cycle.target_industrial_park_id
      ),
      'target_brief_id', v_cycle.target_brief_id,
      'has_new_inbound_touch', v_cycle.has_new_inbound_touch,
      'reapplied_after_dnc', v_cycle.reapplied_after_dnc,
      'close_reason_code', v_cycle.close_reason_code,
      'close_note', v_cycle.close_note,
      'closed_at', public.crm__internal_iso_utc(v_cycle.closed_at),
      'version', v_cycle.version,
      'created_at', public.crm__internal_iso_utc(v_cycle.created_at),
      'updated_at', public.crm__internal_iso_utc(v_cycle.updated_at)
    ),
    'protection_expires_at', public.crm__internal_iso_utc(
      public.crm__internal_cycle_protection_expires_at(v_cycle.care_cycle_id)
    ),
    'contact', pg_catalog.jsonb_build_object(
      'contact_id', v_contact.contact_id,
      'full_name', v_contact.full_name,
      'birth_year', v_contact.birth_year,
      'gender', v_contact.gender,
      'desired_province_id', v_contact.desired_province_id,
      'desired_industrial_park_id', v_contact.desired_industrial_park_id,
      'desired_project_id', v_contact.desired_project_id,
      'area_text', v_contact.area_text,
      'demand_note', v_contact.demand_note,
      'do_not_contact', v_contact.do_not_contact,
      'dnc_reason', v_contact.dnc_reason,
      'dnc_marked_at', public.crm__internal_iso_utc(v_contact.dnc_marked_at),
      'worker_id', v_contact.worker_id,
      'worker_code', (select wp.worker_code from public.worker_profiles wp where wp.worker_id = v_contact.worker_id),
      'version', v_contact.version
    ),
    'phones', coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'contact_phone_id', cp.contact_phone_id,
          'phone_normalized', case
            when v_mask_phone then public.crm__internal_mask_phone(cp.phone_normalized)
            else cp.phone_normalized
          end,
          'is_primary', cp.is_primary,
          'is_shared_phone', cp.is_shared_phone,
          'active', cp.active
        )
        order by cp.is_primary desc, cp.created_at asc
      )
        from public.crm_contact_phones cp
       where cp.contact_id = v_contact.contact_id
         and cp.active = true
    ), '[]'::jsonb),
    'lead_sources', coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'lead_source_id', ls.lead_source_id,
          'source_channel', ls.source_channel,
          'campaign_id', ls.campaign_id,
          'campaign_code', cm.code,
          'campaign_name', cm.name,
          'brief_id', ls.brief_id,
          'application_id', ls.application_id,
          'offboarding_entry_id', ls.offboarding_entry_id,
          'external_ref', ls.external_ref,
          'raw_context', case
            when not v_can_manage and (
              v_redact_vendor
              or ls.raw_context->>'offboarding_origin_kind' = 'VENDOR'
              or ls.raw_context->>'provider_type' = 'vendor'
              or ls.raw_context ? 'vendor_id'
              or ls.raw_context ? 'vendor_name'
              or ls.raw_context ? 'vendor_code'
              or ls.raw_context ? 'vendor_display_name'
              or ls.raw_context ? 'offboarding_partner_name'
            ) then
              (
                case
                  when v_mask_phone then public.crm__internal_scrub_phone_context(ls.raw_context)
                  else ls.raw_context
                end
              ) - array[
                'vendor_id',
                'vendor_name',
                'vendor_code',
                'vendor_display_name',
                'provider_type',
                'offboarding_origin_kind',
                'offboarding_partner_name'
              ]
            when v_mask_phone then public.crm__internal_scrub_phone_context(ls.raw_context)
            else ls.raw_context
          end,
          'captured_at', public.crm__internal_iso_utc(ls.captured_at)
        )
        order by ls.captured_at desc, ls.lead_source_id desc
      )
        from public.crm_lead_sources ls
        left join public.crm_campaigns cm on cm.campaign_id = ls.campaign_id
       where ls.care_cycle_id = v_cycle.care_cycle_id
    ), '[]'::jsonb),
    'attempts', coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'attempt_id', atp.attempt_id,
          'actor_app_user_id', atp.actor_app_user_id,
          'actor_display_name', atp.actor_display_name,
          'channel', atp.channel,
          'direction', atp.direction,
          'outcome_code', atp.outcome_code,
          'is_meaningful_two_way', atp.is_meaningful_two_way,
          'summary_note', atp.summary_note,
          'next_action_due_at', public.crm__internal_iso_utc(atp.next_action_due_at),
          'created_at', public.crm__internal_iso_utc(atp.created_at)
        )
        order by atp.created_at desc, atp.attempt_id desc
      )
        from public.crm_contact_attempts atp
       where atp.care_cycle_id = v_cycle.care_cycle_id
    ), '[]'::jsonb),
    'appointments', coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'appointment_id', a.appointment_id,
          'appointment_kind', a.appointment_kind,
          'status', a.status,
          'scheduled_at', public.crm__internal_iso_utc(a.scheduled_at),
          'scheduled_date_vn', a.scheduled_date_vn,
          'target_project_id', a.target_project_id,
          'target_industrial_park_id', a.target_industrial_park_id,
          'handoff_phone_normalized', case
            when v_mask_phone then public.crm__internal_mask_phone(a.handoff_phone_normalized)
            else a.handoff_phone_normalized
          end,
          'note', a.note,
          'version', a.version
        )
        order by a.scheduled_at desc, a.appointment_id desc
      )
        from public.crm_appointments a
       where a.care_cycle_id = v_cycle.care_cycle_id
    ), '[]'::jsonb),
    'conversions', coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'conversion_id', cv.conversion_id,
          'marketing_owner_app_user_id', cv.marketing_owner_app_user_id,
          'marketing_owner_person_id', cv.marketing_owner_person_id,
          'match_tier', cv.match_tier,
          'status', cv.status,
          'protection_expires_at', public.crm__internal_iso_utc(cv.protection_expires_at),
          'worker_id', cv.worker_id,
          'entry_id', cv.entry_id,
          'candidate_entry_id', cv.candidate_entry_id,
          'target_project_id', cv.target_project_id,
          'match_confidence_note', cv.match_confidence_note,
          'reconcile_reason', cv.reconcile_reason,
          'reconciled_at', public.crm__internal_iso_utc(cv.reconciled_at),
          'confirmed_at', public.crm__internal_iso_utc(cv.confirmed_at),
          'version', cv.version
        )
        order by cv.created_at desc, cv.conversion_id desc
      )
        from public.crm_conversions cv
       where cv.care_cycle_id = v_cycle.care_cycle_id
    ), '[]'::jsonb)
  );
end;
$function$;

revoke all on function public.crm_get_care_cycle_detail_v1(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_get_care_cycle_detail_v1(uuid, uuid, uuid)
  to service_role;

-- Preserves Hotfix 2 managed_project_appointments & retired today_joinings = 0
create or replace function public.crm_get_today_workspace_v1(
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
  v_access jsonb;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today_vn date := (v_now at time zone 'Asia/Ho_Chi_Minh')::date;
  v_auth_date date := public.direct_entry_authorization_date();
  v_can_manage boolean;
  v_common_pool_queued integer := 0;
  v_vendor_queued integer := 0;
  v_stop_care_proposed integer := 0;
  v_stop_care_archived integer := 0;
  v_counts jsonb;
  v_due_cycles jsonb := '[]'::jsonb;
  v_today_appts jsonb := '[]'::jsonb;
  v_managed_project_ids text[] := array[]::text[];
  v_managed_project_appts jsonb := '[]'::jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  if v_can_manage then
    select
      pg_catalog.count(*) filter (where c.queue_state = 'QUEUED' and not c.archived_to_stop_care)::integer,
      pg_catalog.count(*) filter (where c.queue_state = 'QUEUED' and not c.archived_to_stop_care and c.offboarding_origin_kind = 'VENDOR')::integer,
      pg_catalog.count(*) filter (where c.queue_state = 'ASSIGNED' and not c.archived_to_stop_care and c.stop_care_proposed_at is not null)::integer,
      pg_catalog.count(*) filter (where c.archived_to_stop_care = true)::integer
      into v_common_pool_queued, v_vendor_queued, v_stop_care_proposed, v_stop_care_archived
      from public.crm_care_cycles c;
  end if;

  v_counts := pg_catalog.jsonb_build_object(
    'overdue_callbacks', (
      select pg_catalog.count(*)::integer
        from public.crm_care_cycles c
       where c.queue_state = 'ASSIGNED'
         and not c.archived_to_stop_care
         and c.assigned_app_user_id = p_app_user_id
         and c.next_action_due_at is not null
         and c.next_action_due_at < v_now
    ),
    'due_today_callbacks', (
      select pg_catalog.count(*)::integer
        from public.crm_care_cycles c
       where c.queue_state = 'ASSIGNED'
         and not c.archived_to_stop_care
         and c.assigned_app_user_id = p_app_user_id
         and c.next_action_due_at is not null
         and (c.next_action_due_at at time zone 'Asia/Ho_Chi_Minh')::date = v_today_vn
    ),
    'new_inbound_touches', (
      select pg_catalog.count(*)::integer
        from public.crm_care_cycles c
       where c.queue_state = 'ASSIGNED'
         and not c.archived_to_stop_care
         and c.assigned_app_user_id = p_app_user_id
         and c.has_new_inbound_touch = true
    ),
    'today_interviews', (
      select pg_catalog.count(*)::integer
        from public.crm_appointments a
        join public.crm_care_cycles c on c.care_cycle_id = a.care_cycle_id
       where c.queue_state = 'ASSIGNED'
         and not c.archived_to_stop_care
         and c.assigned_app_user_id = p_app_user_id
         and a.appointment_kind = 'INTERVIEW'
         and a.status = 'SCHEDULED'
         and a.scheduled_date_vn = v_today_vn
    ),
    'today_joinings', 0,
    'my_assigned_open', (
      select pg_catalog.count(*)::integer
        from public.crm_care_cycles c
       where c.queue_state = 'ASSIGNED'
         and not c.archived_to_stop_care
         and c.assigned_app_user_id = p_app_user_id
    ),
    'common_pool_queued', v_common_pool_queued,
    'queued_available', v_common_pool_queued,
    'vendor_queued_available', v_vendor_queued,
    'stop_care_proposed_count', v_stop_care_proposed,
    'stop_care_archived', v_stop_care_archived,
    'pending_reconcile', case
      when v_can_manage then (
        select pg_catalog.count(*)::integer
          from public.crm_conversions cv
         where cv.status = 'PENDING_RECONCILE'
      )
      else 0
    end
  );

  select coalesce(
    pg_catalog.jsonb_agg(sub.item order by sub.has_inbound desc, sub.due_sort asc nulls last, sub.created_at desc),
    '[]'::jsonb
  )
    into v_due_cycles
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
             where cp.contact_id = ct.contact_id and cp.active = true
             order by cp.is_primary desc, cp.created_at asc
             limit 1
          ),
          'stage', c.stage,
          'assignment_origin', c.assignment_origin,
          'priority_reclaim_due_at', public.crm__internal_iso_utc(c.priority_reclaim_due_at),
          'previous_assigned_app_user_id', c.previous_assigned_app_user_id,
          'last_reclaim_reason', c.last_reclaim_reason,
          'reclaimed_to_pool_count', c.reclaimed_to_pool_count,
          'offboarding_origin_kind', case
            when not v_can_manage and c.offboarding_origin_kind = 'VENDOR' then null
            else c.offboarding_origin_kind
          end,
          'offboarding_partner_name', case
            when not v_can_manage and c.offboarding_origin_kind = 'VENDOR' then null
            else coalesce(
              c.offboarding_partner_name,
              (
                select case
                  when not v_can_manage then ls.raw_context->>'collaborator_name'
                  else coalesce(ls.raw_context->>'vendor_name', ls.raw_context->>'collaborator_name')
                end
                  from public.crm_lead_sources ls
                 where ls.care_cycle_id = c.care_cycle_id
                   and ls.source_channel = 'OFFBOARDING'
                 order by ls.captured_at desc, ls.lead_source_id desc
                 limit 1
              )
            )
          end,
          'offboarding_last_project_id', c.offboarding_last_project_id,
          'offboarding_last_project_name', off_prj.display_name,
          'offboarding_last_off_date', c.offboarding_last_off_date,
          'offboarding_leave_reason', c.offboarding_leave_reason,
          'stop_care_proposed_at', public.crm__internal_iso_utc(c.stop_care_proposed_at),
          'stop_care_proposed_reason_code', c.stop_care_proposed_reason_code,
          'last_outcome_code', c.last_outcome_code,
          'next_action_due_at', public.crm__internal_iso_utc(c.next_action_due_at),
          'has_new_inbound_touch', c.has_new_inbound_touch,
          'reapplied_after_dnc', c.reapplied_after_dnc,
          'target_project_id', c.target_project_id,
          'target_project_name', prj.display_name,
          'version', c.version,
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
             where cct.care_cycle_id = c.care_cycle_id
          ), '[]'::jsonb)
        ) as item
      from public.crm_care_cycles c
      join public.crm_contacts ct on ct.contact_id = c.contact_id
      left join public.direct_entry_projects prj on prj.project_id = c.target_project_id
      left join public.direct_entry_projects off_prj on off_prj.project_id = c.offboarding_last_project_id
     where c.queue_state = 'ASSIGNED'
       and not c.archived_to_stop_care
       and c.assigned_app_user_id = p_app_user_id
       and (
         c.has_new_inbound_touch = true
         or c.next_action_due_at is null
         or (c.next_action_due_at at time zone 'Asia/Ho_Chi_Minh')::date <= v_today_vn
       )
     order by c.has_new_inbound_touch desc, c.next_action_due_at asc nulls last, c.created_at desc
     limit 50
    ) sub;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'appointment_id', a.appointment_id,
        'care_cycle_id', a.care_cycle_id,
        'contact_id', a.contact_id,
        'full_name', ct.full_name,
        'appointment_kind', a.appointment_kind,
        'status', a.status,
        'scheduled_at', public.crm__internal_iso_utc(a.scheduled_at),
        'scheduled_date_vn', a.scheduled_date_vn,
        'target_project_id', a.target_project_id,
        'target_project_name', prj.display_name,
        'handoff_phone_normalized', a.handoff_phone_normalized,
        'note', a.note,
        'version', a.version
      )
      order by a.scheduled_at asc, a.appointment_id asc
    ),
    '[]'::jsonb
  )
    into v_today_appts
    from public.crm_appointments a
    join public.crm_care_cycles c on c.care_cycle_id = a.care_cycle_id
    join public.crm_contacts ct on ct.contact_id = a.contact_id
    left join public.direct_entry_projects prj on prj.project_id = a.target_project_id
   where c.queue_state = 'ASSIGNED'
     and not c.archived_to_stop_care
     and c.assigned_app_user_id = p_app_user_id
     and a.status = 'SCHEDULED'
     and a.scheduled_date_vn = v_today_vn;

  -- Active projects managed by p_app_user_id for PM gate reception (Hotfix 2)
  select coalesce(
    array(
      select distinct pm_a.project_id
        from public.direct_entry_project_manager_assignments pm_a
        join public.direct_entry_app_user_recruiter_links pm_rl
          on pm_rl.recruiter_id = pm_a.manager_recruiter_id
         and pm_rl.app_user_id = p_app_user_id
         and pm_rl.is_current = true
         and pm_rl.verified = true
         and not pm_rl.suspended_by_account_disable
       where pm_a.is_current = true
         and pm_a.revoked_at is null
         and public.salary_advance__internal_is_effective_project_manager(
               p_app_user_id,
               pm_a.project_id,
               v_auth_date
             )
       order by pm_a.project_id asc
    ),
    array[]::text[]
  ) into v_managed_project_ids;

  if coalesce(pg_catalog.array_length(v_managed_project_ids, 1), 0) > 0 then
    select coalesce(
      pg_catalog.jsonb_agg(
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
          'assigned_display_name', au.display_name,
          'location_text', ip.display_name,
          'note', a.note
        )
        order by a.scheduled_at asc, a.appointment_id asc
      ),
      '[]'::jsonb
    )
      into v_managed_project_appts
      from public.crm_appointments a
      join public.crm_care_cycles c on c.care_cycle_id = a.care_cycle_id
      join public.crm_contacts ct on ct.contact_id = a.contact_id
      left join public.worker_profiles wp on wp.worker_id = ct.worker_id
      left join public.direct_entry_projects prj
        on prj.project_id = coalesce(a.target_project_id, c.target_project_id)
      left join public.direct_entry_app_users au
        on au.app_user_id = c.assigned_app_user_id
      left join public.industrial_parks ip
        on ip.industrial_park_id = coalesce(a.target_industrial_park_id, c.target_industrial_park_id)
     where c.queue_state <> 'CLOSED'
       and not c.archived_to_stop_care
       and a.appointment_kind = 'INTERVIEW'
       and a.status = 'SCHEDULED'
       and a.scheduled_date_vn between v_today_vn and (v_today_vn + 7)
       and coalesce(a.target_project_id, c.target_project_id) = any(v_managed_project_ids);
  end if;

  return pg_catalog.jsonb_build_object(
    'today_vn', v_today_vn,
    'counts', v_counts,
    'due_cycles', v_due_cycles,
    'today_appointments', v_today_appts,
    'managed_project_appointments', v_managed_project_appts
  );
end;
$function$;

revoke all on function public.crm_get_today_workspace_v1(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_get_today_workspace_v1(uuid, uuid)
  to service_role;

-- =============================================================================
-- SECTION 6: Inbox RPCs Agent Lock (MINE-Only, No Self-Claim)
-- =============================================================================

create or replace function public.crm_list_conversations_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_bucket text default null,
  p_channel_kind text default null,
  p_assigned_app_user_id uuid default null,
  p_only_sla_breached boolean default false,
  p_search text default null,
  p_page integer default 1,
  p_page_size integer default 20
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
  v_sla_cutoff timestamptz := v_now - interval '10 minutes';
  v_bucket text := nullif(pg_catalog.upper(pg_catalog.btrim(p_bucket)), '');
  v_channel_kind text := nullif(pg_catalog.upper(pg_catalog.btrim(p_channel_kind)), '');
  v_search_folded text := nullif(public.crm__internal_fold_vietnamese(p_search), '');
  v_search_digits text := nullif(pg_catalog.regexp_replace(coalesce(p_search, ''), '[^0-9]+', '', 'g'), '');
  v_page integer := coalesce(p_page, 1);
  v_page_size integer := coalesce(p_page_size, 20);
  v_offset bigint;
  v_total_count integer := 0;
  v_total_pages integer := 0;
  v_items jsonb := '[]'::jsonb;
  v_bucket_counts jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  if v_channel_kind is not null and v_channel_kind not in ('ZALO_OA', 'FACEBOOK_PAGE') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_page < 1 or v_page_size not between 1 and 100 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if v_can_manage then
    v_bucket := coalesce(v_bucket, 'ALL');
    if v_bucket not in (
      'ALL', 'NEEDS_ASSIGNMENT', 'BOT_ACTIVE', 'HUMAN_ACTIVE',
      'CAPTURED_OR_CONVERTED', 'MY_ASSIGNED', 'CLAIMABLE_QUEUE'
    ) then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
  else
    v_bucket := coalesce(v_bucket, 'MY_ASSIGNED');
    if v_bucket not in ('MY_ASSIGNED', 'CLAIMABLE_QUEUE') then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
    if p_assigned_app_user_id is not null and p_assigned_app_user_id is distinct from p_app_user_id then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
  end if;

  v_offset := (v_page::bigint - 1) * v_page_size::bigint;

  with base as (
    select
      cv.conversation_id,
      cv.channel_account_id,
      ca.channel_kind,
      ca.display_name as channel_display_name,
      ca.external_account_id,
      cv.external_user_id,
      cv.external_display_name,
      cv.external_avatar_url,
      cv.contact_id,
      ct.full_name as contact_full_name,
      ct.full_name_folded,
      ct.do_not_contact,
      coalesce(c.care_cycle_id, cv.care_cycle_id) as care_cycle_id,
      c.queue_state,
      c.stage,
      c.assigned_app_user_id,
      c.assignment_origin,
      c.priority_reclaim_due_at,
      c.previous_assigned_app_user_id,
      c.last_reclaim_reason,
      c.reclaimed_to_pool_count,
      c.target_project_id,
      coalesce(c.archived_to_stop_care, false) as archived_to_stop_care,
      cv.has_phone,
      cv.inbound_turn_count,
      cv.needs_human_attention,
      cv.handover_mode,
      case
        when cv.handover_mode = 'HUMAN_TALKING'
             and cv.human_active_until is not null
             and cv.human_active_until > v_now
          then 'HUMAN_TALKING'
        else 'BOT_ACTIVE'
      end as effective_handover_mode,
      cv.human_active_until,
      cv.window_free_until,
      cv.window_api_until,
      (cv.window_free_until is not null and cv.window_free_until > v_now) as free_window_open,
      (cv.window_api_until is not null and cv.window_api_until > v_now) as api_window_open,
      cv.unread_count,
      cv.last_customer_message_at,
      cv.last_outbound_at,
      cv.first_agent_reply_at,
      cv.waiting_agent_reply_since,
      (
        cv.waiting_agent_reply_since is not null
        and cv.waiting_agent_reply_since <= v_sla_cutoff
        and coalesce(c.queue_state, 'OPEN') <> 'CLOSED'
      ) as sla_breached,
      cv.last_message_preview,
      cv.last_message_at,
      cv.version,
      (c.care_cycle_id is not null and c.queue_state = 'ASSIGNED' and not coalesce(c.archived_to_stop_care, false)) as is_assigned_open,
      (
        c.care_cycle_id is not null
        and c.queue_state = 'ASSIGNED'
        and c.assigned_app_user_id = p_app_user_id
        and not coalesce(c.archived_to_stop_care, false)
      ) as is_assigned_to_me,
      (
        not coalesce(c.archived_to_stop_care, false)
        and not (c.care_cycle_id is not null and c.queue_state = 'ASSIGNED')
        and (c.queue_state = 'QUEUED' or cv.needs_human_attention = true)
      ) as is_needs_assignment,
      (
        not coalesce(c.archived_to_stop_care, false)
        and not (c.care_cycle_id is not null and c.queue_state = 'ASSIGNED')
        and coalesce(c.queue_state, 'NONE') <> 'CLOSED'
        and not (
          cv.handover_mode = 'HUMAN_TALKING'
          and cv.human_active_until is not null
          and cv.human_active_until > v_now
        )
      ) as is_bot_active,
      (
        (c.care_cycle_id is not null and c.queue_state = 'ASSIGNED' and not coalesce(c.archived_to_stop_care, false))
        or (
          not coalesce(c.archived_to_stop_care, false)
          and cv.handover_mode = 'HUMAN_TALKING'
          and cv.human_active_until is not null
          and cv.human_active_until > v_now
        )
      ) as is_human_active,
      (cv.has_phone = true or c.stage = 'CONVERTED') as is_captured_or_converted
    from public.crm_conversations cv
    join public.crm_channel_accounts ca
      on ca.channel_account_id = cv.channel_account_id
    join public.crm_contacts ct
      on ct.contact_id = cv.contact_id
    left join lateral (
      select c0.*
        from public.crm_care_cycles c0
       where c0.contact_id = cv.contact_id
         and (
           c0.queue_state in ('ASSIGNED', 'QUEUED')
           or c0.care_cycle_id = cv.care_cycle_id
         )
       order by (c0.queue_state in ('ASSIGNED', 'QUEUED')) desc,
                (c0.care_cycle_id = cv.care_cycle_id) desc,
                c0.created_at desc
       limit 1
    ) c on true
   where (v_channel_kind is null or ca.channel_kind = v_channel_kind)
     and (
       v_can_manage
       or (
         c.care_cycle_id is not null
         and c.assigned_app_user_id = p_app_user_id
         and not coalesce(c.archived_to_stop_care, false)
       )
     )
  ),
  filtered as (
    select
      b.*,
      (not v_can_manage and not b.is_assigned_to_me) as must_mask
    from base b
    where (
            (v_bucket = 'ALL' and v_can_manage)
            or (v_bucket = 'NEEDS_ASSIGNMENT' and v_can_manage and b.is_needs_assignment)
            or (v_bucket = 'BOT_ACTIVE' and v_can_manage and b.is_bot_active)
            or (v_bucket = 'HUMAN_ACTIVE' and v_can_manage and b.is_human_active)
            or (v_bucket = 'CAPTURED_OR_CONVERTED' and v_can_manage and b.is_captured_or_converted)
            or (v_bucket = 'MY_ASSIGNED' and b.is_assigned_to_me)
            or (v_bucket = 'CLAIMABLE_QUEUE' and v_can_manage and b.is_needs_assignment)
          )
      and (p_assigned_app_user_id is null or b.assigned_app_user_id = p_assigned_app_user_id)
      and (not coalesce(p_only_sla_breached, false) or b.sla_breached = true)
      and (
        v_search_folded is null
        or b.full_name_folded like '%' || v_search_folded || '%'
        or public.crm__internal_fold_vietnamese(b.external_display_name) like '%' || v_search_folded || '%'
        or (
          v_search_digits is not null
          and exists (
            select 1
              from public.crm_contact_phones cp
             where cp.contact_id = b.contact_id
               and cp.active = true
               and (
                 case
                   when not v_can_manage and not b.is_assigned_to_me then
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
    (
      select case
        when v_can_manage then pg_catalog.jsonb_build_object(
          'all', pg_catalog.count(*)::integer,
          'needs_assignment', pg_catalog.count(*) filter (where b.is_needs_assignment)::integer,
          'bot_active', pg_catalog.count(*) filter (where b.is_bot_active)::integer,
          'human_active', pg_catalog.count(*) filter (where b.is_human_active)::integer,
          'sla_breached', pg_catalog.count(*) filter (where b.is_human_active and b.sla_breached)::integer,
          'captured_or_converted', pg_catalog.count(*) filter (where b.is_captured_or_converted)::integer,
          'my_assigned', pg_catalog.count(*) filter (where b.is_assigned_to_me)::integer,
          'claimable_queue', pg_catalog.count(*) filter (where b.is_needs_assignment)::integer
        )
        else pg_catalog.jsonb_build_object(
          'my_assigned', pg_catalog.count(*) filter (where b.is_assigned_to_me)::integer,
          'claimable_queue', 0,
          'sla_breached', pg_catalog.count(*) filter (where b.is_assigned_to_me and b.sla_breached)::integer
        )
      end
      from base b
    ),
    (select pg_catalog.count(*)::integer from filtered),
    coalesce((
      select pg_catalog.jsonb_agg(sub.item order by sub.ord)
        from (
          select
            row_number() over (
              order by f.sla_breached desc,
                       f.needs_human_attention desc,
                       (f.unread_count > 0) desc,
                       f.last_message_at desc,
                       f.conversation_id desc
            ) as ord,
            pg_catalog.jsonb_build_object(
              'conversation_id', f.conversation_id,
              'channel_account_id', f.channel_account_id,
              'channel_kind', f.channel_kind,
              'channel_display_name', f.channel_display_name,
              'external_account_id', f.external_account_id,
              'external_user_id', f.external_user_id,
              'external_display_name', f.external_display_name,
              'external_avatar_url', f.external_avatar_url,
              'contact_id', f.contact_id,
              'contact_full_name', f.contact_full_name,
              'primary_phone', (
                select case
                  when f.must_mask then public.crm__internal_mask_phone(cp.phone_normalized)
                  else cp.phone_normalized
                end
                  from public.crm_contact_phones cp
                 where cp.contact_id = f.contact_id and cp.active = true
                 order by cp.is_primary desc, cp.created_at asc
                 limit 1
              ),
              'phone_masked', f.must_mask,
              'has_phone', f.has_phone,
              'do_not_contact', f.do_not_contact,
              'care_cycle_id', f.care_cycle_id,
              'queue_state', f.queue_state,
              'stage', f.stage,
              'assigned_app_user_id', f.assigned_app_user_id,
              'assigned_display_name', au.display_name,
              'assignment_origin', f.assignment_origin,
              'priority_reclaim_due_at', public.crm__internal_iso_utc(f.priority_reclaim_due_at),
              'previous_assigned_app_user_id', f.previous_assigned_app_user_id,
              'last_reclaim_reason', f.last_reclaim_reason,
              'reclaimed_to_pool_count', f.reclaimed_to_pool_count,
              'target_project_id', f.target_project_id,
              'target_project_name', prj.display_name,
              'inbound_turn_count', f.inbound_turn_count,
              'needs_human_attention', f.needs_human_attention,
              'handover_mode', f.handover_mode,
              'effective_handover_mode', f.effective_handover_mode,
              'human_active_until', public.crm__internal_iso_utc(f.human_active_until),
              'window_free_until', public.crm__internal_iso_utc(f.window_free_until),
              'window_api_until', public.crm__internal_iso_utc(f.window_api_until),
              'free_window_open', f.free_window_open,
              'api_window_open', f.api_window_open,
              'unread_count', f.unread_count,
              'last_customer_message_at', public.crm__internal_iso_utc(f.last_customer_message_at),
              'last_outbound_at', public.crm__internal_iso_utc(f.last_outbound_at),
              'first_agent_reply_at', public.crm__internal_iso_utc(f.first_agent_reply_at),
              'waiting_agent_reply_since', public.crm__internal_iso_utc(f.waiting_agent_reply_since),
              'sla_breached', f.sla_breached,
              'last_message_preview', case
                when f.must_mask then public.crm__internal_redact_phones_in_text(f.last_message_preview)
                else f.last_message_preview
              end,
              'last_message_at', public.crm__internal_iso_utc(f.last_message_at),
              'version', f.version,
              'tags', case
                when f.care_cycle_id is null then '[]'::jsonb
                else coalesce((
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
              end
            ) as item
          from filtered f
          left join public.direct_entry_app_users au on au.app_user_id = f.assigned_app_user_id
          left join public.direct_entry_projects prj on prj.project_id = f.target_project_id
          order by f.sla_breached desc,
                   f.needs_human_attention desc,
                   (f.unread_count > 0) desc,
                   f.last_message_at desc,
                   f.conversation_id desc
          limit v_page_size
          offset v_offset
        ) sub
    ), '[]'::jsonb)
  into v_bucket_counts, v_total_count, v_items;

  v_total_pages := case
    when v_total_count = 0 then 0
    else ((v_total_count + v_page_size - 1) / v_page_size)::integer
  end;

  return pg_catalog.jsonb_build_object(
    'bucket', v_bucket,
    'bucket_counts', v_bucket_counts,
    'items', v_items,
    'pagination', pg_catalog.jsonb_build_object(
      'page', v_page,
      'page_size', v_page_size,
      'total_count', coalesce(v_total_count, 0),
      'total_pages', coalesce(v_total_pages, 0)
    )
  );
end;
$function$;

revoke all on function public.crm_list_conversations_v1(
  uuid, uuid, text, text, uuid, boolean, text, integer, integer
) from public, anon, authenticated, service_role;
grant execute on function public.crm_list_conversations_v1(
  uuid, uuid, text, text, uuid, boolean, text, integer, integer
) to service_role;

create or replace function public.crm_get_conversation_thread_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_conversation_id uuid default null,
  p_care_cycle_id uuid default null,
  p_contact_id uuid default null,
  p_limit integer default 60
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
  v_limit integer := coalesce(p_limit, 60);
  v_conv public.crm_conversations%rowtype;
  v_conv_found boolean := false;
  v_account public.crm_channel_accounts%rowtype;
  v_cycle public.crm_care_cycles%rowtype;
  v_cycle_found boolean := false;
  v_contact public.crm_contacts%rowtype;
  v_is_assigned_open boolean := false;
  v_is_assigned_to_me boolean := false;
  v_mask boolean := false;
  v_free_open boolean := false;
  v_api_open boolean := false;
  v_human_active boolean := false;
  v_sla_breached boolean := false;
  v_messages jsonb := '[]'::jsonb;
  v_tags jsonb := '[]'::jsonb;
  v_phones jsonb := '[]'::jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  if p_conversation_id is null and p_care_cycle_id is null and p_contact_id is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_limit not between 1 and 200 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if p_conversation_id is not null then
    select cv.* into v_conv
      from public.crm_conversations cv
     where cv.conversation_id = p_conversation_id;
    if not found then
      raise exception 'CONVERSATION_NOT_FOUND' using errcode = 'P0002';
    end if;
    v_conv_found := true;

    select ct.* into v_contact
      from public.crm_contacts ct
     where ct.contact_id = v_conv.contact_id;

    select c.* into v_cycle
      from public.crm_care_cycles c
     where c.contact_id = v_conv.contact_id
       and (
         c.queue_state in ('ASSIGNED', 'QUEUED')
         or c.care_cycle_id = v_conv.care_cycle_id
       )
     order by (c.queue_state in ('ASSIGNED', 'QUEUED')) desc,
              (c.care_cycle_id = v_conv.care_cycle_id) desc,
              c.created_at desc
     limit 1;
    v_cycle_found := found;
  elsif p_care_cycle_id is not null then
    select c.* into v_cycle
      from public.crm_care_cycles c
     where c.care_cycle_id = p_care_cycle_id;
    if not found then
      raise exception 'CARE_CYCLE_NOT_FOUND' using errcode = 'P0002';
    end if;
    v_cycle_found := true;

    select ct.* into v_contact
      from public.crm_contacts ct
     where ct.contact_id = v_cycle.contact_id;

    select cv.* into v_conv
      from public.crm_conversations cv
     where cv.care_cycle_id = v_cycle.care_cycle_id
        or cv.contact_id = v_cycle.contact_id
     order by (cv.care_cycle_id = v_cycle.care_cycle_id) desc, cv.last_message_at desc, cv.conversation_id desc
     limit 1;
    v_conv_found := found;
  else
    select ct.* into v_contact
      from public.crm_contacts ct
     where ct.contact_id = p_contact_id;
    if not found then
      raise exception 'CONTACT_NOT_FOUND' using errcode = 'P0002';
    end if;

    select cv.* into v_conv
      from public.crm_conversations cv
     where cv.contact_id = v_contact.contact_id
     order by cv.last_message_at desc, cv.conversation_id desc
     limit 1;
    v_conv_found := found;

    select c.* into v_cycle
      from public.crm_care_cycles c
     where c.contact_id = v_contact.contact_id
     order by (c.queue_state in ('ASSIGNED', 'QUEUED')) desc,
              (v_conv_found and c.care_cycle_id = v_conv.care_cycle_id) desc,
              c.created_at desc
     limit 1;
    v_cycle_found := found;
  end if;

  v_is_assigned_open := (v_cycle_found and v_cycle.queue_state = 'ASSIGNED' and not coalesce(v_cycle.archived_to_stop_care, false));
  v_is_assigned_to_me := (v_cycle_found and v_cycle.assigned_app_user_id = p_app_user_id and not coalesce(v_cycle.archived_to_stop_care, false));

  -- Pillar 2: non-managers MUST only access threads whose cycle is assigned to them and not archived to stop-care
  if not v_can_manage then
    if not v_cycle_found
       or v_cycle.assigned_app_user_id is distinct from p_app_user_id
       or coalesce(v_cycle.archived_to_stop_care, false) then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
  end if;

  v_mask := (not v_can_manage and not v_is_assigned_to_me);

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'contact_phone_id', cp.contact_phone_id,
        'phone_normalized', case
          when v_mask then public.crm__internal_mask_phone(cp.phone_normalized)
          else cp.phone_normalized
        end,
        'is_primary', cp.is_primary,
        'is_shared_phone', cp.is_shared_phone,
        'active', cp.active
      )
      order by cp.is_primary desc, cp.created_at asc
    ),
    '[]'::jsonb
  )
    into v_phones
    from public.crm_contact_phones cp
   where cp.contact_id = v_contact.contact_id
     and cp.active = true;

  if v_cycle_found then
    select coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'tag_id', t.tag_id,
          'code', t.code,
          'label', t.label,
          'color_key', t.color_key,
          'stage_hint', t.stage_hint
        )
        order by t.sort_order asc, t.label asc, t.tag_id asc
      ),
      '[]'::jsonb
    )
      into v_tags
      from public.crm_care_cycle_tags cct
      join public.crm_tags t on t.tag_id = cct.tag_id
     where cct.care_cycle_id = v_cycle.care_cycle_id;
  end if;

  if v_conv_found then
    select ca.* into v_account
      from public.crm_channel_accounts ca
     where ca.channel_account_id = v_conv.channel_account_id;

    v_free_open := (v_conv.window_free_until is not null and v_conv.window_free_until > v_now);
    v_api_open := (v_conv.window_api_until is not null and v_conv.window_api_until > v_now);
    v_human_active := (
      v_conv.handover_mode = 'HUMAN_TALKING'
      and v_conv.human_active_until is not null
      and v_conv.human_active_until > v_now
    );
    v_sla_breached := (
      v_conv.waiting_agent_reply_since is not null
      and v_conv.waiting_agent_reply_since <= v_now - interval '10 minutes'
      and coalesce(case when v_cycle_found then v_cycle.queue_state else 'OPEN' end, 'OPEN') <> 'CLOSED'
    );

    select coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'message_id', m.message_id,
          'conversation_id', m.conversation_id,
          'provider_msg_id', m.provider_msg_id,
          'sender_kind', m.sender_kind,
          'sender_app_user_id', m.sender_app_user_id,
          'sender_display_name', m.sender_display_name,
          'content_type', m.content_type,
          'body_text', case
            when v_mask then public.crm__internal_redact_phones_in_text(m.body_text)
            else m.body_text
          end,
          'attachment_meta', case
            when v_mask then public.crm__internal_scrub_phone_context(m.attachment_meta)
            else m.attachment_meta
          end,
          'extracted_phone_normalized', case
            when v_mask then null
            else m.extracted_phone_normalized
          end,
          'delivery_status', m.delivery_status,
          'error_code', m.error_code,
          'created_at', public.crm__internal_iso_utc(m.created_at)
        )
        order by m.created_at asc, m.message_id asc
      ),
      '[]'::jsonb
    )
      into v_messages
      from (
        select cm.*
          from public.crm_conversation_messages cm
         where cm.conversation_id = v_conv.conversation_id
         order by cm.created_at desc, cm.message_id desc
         limit v_limit
      ) m;
  end if;

  return pg_catalog.jsonb_build_object(
    'conversation', case
      when not v_conv_found then null
      else pg_catalog.jsonb_build_object(
        'conversation_id', v_conv.conversation_id,
        'channel_account_id', v_conv.channel_account_id,
        'channel_kind', v_account.channel_kind,
        'channel_display_name', v_account.display_name,
        'external_account_id', v_account.external_account_id,
        'oa_public_url', v_account.oa_public_url,
        'has_zns_template', (v_account.zns_invite_template_id is not null),
        'external_user_id', v_conv.external_user_id,
        'external_display_name', v_conv.external_display_name,
        'external_avatar_url', v_conv.external_avatar_url,
        'contact_id', v_conv.contact_id,
        'care_cycle_id', coalesce(case when v_cycle_found then v_cycle.care_cycle_id else null end, v_conv.care_cycle_id),
        'has_phone', v_conv.has_phone,
        'inbound_turn_count', v_conv.inbound_turn_count,
        'needs_human_attention', v_conv.needs_human_attention,
        'handover_mode', v_conv.handover_mode,
        'effective_handover_mode', case when v_human_active then 'HUMAN_TALKING' else 'BOT_ACTIVE' end,
        'human_active_until', public.crm__internal_iso_utc(v_conv.human_active_until),
        'window_free_until', public.crm__internal_iso_utc(v_conv.window_free_until),
        'window_api_until', public.crm__internal_iso_utc(v_conv.window_api_until),
        'unread_count', v_conv.unread_count,
        'last_customer_message_at', public.crm__internal_iso_utc(v_conv.last_customer_message_at),
        'last_outbound_at', public.crm__internal_iso_utc(v_conv.last_outbound_at),
        'first_agent_reply_at', public.crm__internal_iso_utc(v_conv.first_agent_reply_at),
        'waiting_agent_reply_since', public.crm__internal_iso_utc(v_conv.waiting_agent_reply_since),
        'last_message_preview', case
          when v_mask then public.crm__internal_redact_phones_in_text(v_conv.last_message_preview)
          else v_conv.last_message_preview
        end,
        'last_message_at', public.crm__internal_iso_utc(v_conv.last_message_at),
        'version', v_conv.version
      )
    end,
    'messages', v_messages,
    'contact', pg_catalog.jsonb_build_object(
      'contact_id', v_contact.contact_id,
      'full_name', v_contact.full_name,
      'desired_project_id', v_contact.desired_project_id,
      'desired_industrial_park_id', v_contact.desired_industrial_park_id,
      'do_not_contact', v_contact.do_not_contact,
      'worker_id', v_contact.worker_id,
      'phones', v_phones,
      'primary_phone', case
        when pg_catalog.jsonb_array_length(v_phones) > 0 then v_phones->0->>'phone_normalized'
        else null
      end
    ),
    'cycle', case
      when not v_cycle_found then null
      else pg_catalog.jsonb_build_object(
        'care_cycle_id', v_cycle.care_cycle_id,
        'queue_state', v_cycle.queue_state,
        'stage', v_cycle.stage,
        'assigned_app_user_id', v_cycle.assigned_app_user_id,
        'assigned_display_name', (
          select u.display_name from public.direct_entry_app_users u where u.app_user_id = v_cycle.assigned_app_user_id
        ),
        'assignment_origin', v_cycle.assignment_origin,
        'priority_reclaim_due_at', public.crm__internal_iso_utc(v_cycle.priority_reclaim_due_at),
        'previous_assigned_app_user_id', v_cycle.previous_assigned_app_user_id,
        'last_reclaim_reason', v_cycle.last_reclaim_reason,
        'reclaimed_to_pool_count', v_cycle.reclaimed_to_pool_count,
        'target_project_id', v_cycle.target_project_id,
        'target_project_name', (
          select p.display_name from public.direct_entry_projects p where p.project_id = v_cycle.target_project_id
        ),
        'next_action_due_at', public.crm__internal_iso_utc(v_cycle.next_action_due_at),
        'has_new_inbound_touch', v_cycle.has_new_inbound_touch,
        'archived_to_stop_care', v_cycle.archived_to_stop_care,
        'stop_care_proposed_at', public.crm__internal_iso_utc(v_cycle.stop_care_proposed_at),
        'stop_care_proposed_reason_code', v_cycle.stop_care_proposed_reason_code,
        'version', v_cycle.version,
        'tags', v_tags
      )
    end,
    'free_window_open', v_free_open,
    'api_window_open', v_api_open,
    'human_active', v_human_active,
    'sla_breached', v_sla_breached,
    'phone_masked', v_mask
  );
end;
$function$;

revoke all on function public.crm_get_conversation_thread_v1(uuid, uuid, uuid, uuid, uuid, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_get_conversation_thread_v1(uuid, uuid, uuid, uuid, uuid, integer)
  to service_role;

create or replace function public.crm_assign_or_claim_conversation_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_action text,
  p_conversation_id uuid default null,
  p_target_app_user_id uuid default null,
  p_reason text default null,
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
  v_op text := 'ASSIGN_OR_CLAIM_CONVERSATION';
  v_action text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_action, '')));
  v_reason text := nullif(pg_catalog.btrim(p_reason), '');
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_target_user_id uuid;
  v_target_person_id uuid;
  v_target_display_name text;
  v_old_owner_id uuid := null;
  v_hash text;
  v_replayed jsonb;
  v_conv public.crm_conversations%rowtype;
  v_contact public.crm_contacts%rowtype;
  v_cycle public.crm_care_cycles%rowtype;
  v_channel_kind text;
  v_source_channel text;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  if v_action not in ('CLAIM', 'ASSIGN', 'REASSIGN') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  -- Pillar 2: CLAIM is strictly forbidden for non-managers (PT403 CRM_FORBIDDEN)
  if v_action = 'CLAIM' then
    if not v_can_manage then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
    v_target_user_id := p_app_user_id;
  else
    if not v_can_manage then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
    if p_conversation_id is null or p_target_app_user_id is null then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
    if not exists (
      select 1 from public.direct_entry_app_users u
       where u.app_user_id = p_target_app_user_id and u.enabled = true
    ) or public.direct_entry_authz__internal_is_external_account(p_target_app_user_id) then
      raise exception 'CRM_TARGET_USER_INVALID' using errcode = 'PT400';
    end if;
    v_target_user_id := p_target_app_user_id;
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'action', v_action,
      'conversation_id', p_conversation_id,
      'target_app_user_id', v_target_user_id,
      'reason', v_reason
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  v_target_person_id := public.crm__internal_resolve_active_person_id(v_target_user_id);
  select u.display_name into v_target_display_name
    from public.direct_entry_app_users u
   where u.app_user_id = v_target_user_id;

  -- Canonical lock order: (3) crm_conversations -> (4) crm_contacts -> (5) crm_care_cycles
  if v_action = 'CLAIM' then
    if p_conversation_id is not null then
      select cv.*
        into v_conv
        from public.crm_conversations cv
       where cv.conversation_id = p_conversation_id
       for update skip locked;

      if not found then
        if not exists (select 1 from public.crm_conversations x where x.conversation_id = p_conversation_id) then
          raise exception 'CONVERSATION_NOT_FOUND' using errcode = 'P0002';
        end if;
        raise exception 'CONVERSATION_ALREADY_CLAIMED' using errcode = 'PT409';
      end if;
    else
      select cv.*
        into v_conv
        from public.crm_conversations cv
       where not exists (
               select 1 from public.crm_care_cycles oc
                where oc.contact_id = cv.contact_id
                  and oc.queue_state = 'ASSIGNED'
             )
         and (
               cv.needs_human_attention = true
               or exists (
                 select 1 from public.crm_care_cycles oc
                  where oc.contact_id = cv.contact_id
                    and oc.queue_state = 'QUEUED'
                    and not oc.archived_to_stop_care
               )
             )
       order by cv.needs_human_attention desc,
                (cv.waiting_agent_reply_since is not null) desc,
                cv.waiting_agent_reply_since asc nulls last,
                cv.last_message_at asc,
                cv.conversation_id asc
       limit 1
       for update of cv skip locked;

      if not found then
        return public.crm__internal_idem_save(
          v_scope, v_op, p_idempotency_key, v_hash,
          pg_catalog.jsonb_build_object(
            'claimed', false,
            'action', v_action,
            'conversation_id', null,
            'care_cycle_id', null
          )
        );
      end if;
    end if;
  else
    select cv.*
      into v_conv
      from public.crm_conversations cv
     where cv.conversation_id = p_conversation_id
     for update;

    if not found then
      raise exception 'CONVERSATION_NOT_FOUND' using errcode = 'P0002';
    end if;
  end if;

  select ct.*
    into v_contact
    from public.crm_contacts ct
   where ct.contact_id = v_conv.contact_id
   for update;

  select ca.channel_kind
    into v_channel_kind
    from public.crm_channel_accounts ca
   where ca.channel_account_id = v_conv.channel_account_id;

  v_source_channel := case when v_channel_kind = 'ZALO_OA' then 'ZALO_OA' else 'FACEBOOK' end;

  select c.*
    into v_cycle
    from public.crm_care_cycles c
   where c.contact_id = v_conv.contact_id
     and c.queue_state in ('QUEUED', 'ASSIGNED')
   for update;

  if found then
    if v_cycle.queue_state = 'ASSIGNED'
       and v_cycle.assigned_app_user_id is distinct from v_target_user_id
       and v_action in ('CLAIM', 'ASSIGN') then
      raise exception 'CONVERSATION_ALREADY_ASSIGNED' using errcode = 'PT409';
    end if;

    v_old_owner_id := v_cycle.assigned_app_user_id;

    update public.crm_care_cycles c
       set queue_state = 'ASSIGNED',
           stage = case when c.stage = 'NEW' then 'CONTACTING' else c.stage end,
           previous_assigned_app_user_id = case
             when v_old_owner_id is not null and v_old_owner_id is distinct from v_target_user_id
               then v_old_owner_id
             else c.previous_assigned_app_user_id
           end,
           assigned_app_user_id = v_target_user_id,
           assigned_person_id = v_target_person_id,
           assigned_at = v_now,
           assignment_origin = 'INBOX_ASSIGN',
           priority_reclaim_due_at = null,
           stop_care_proposed_at = case
             when v_old_owner_id is distinct from v_target_user_id then null
             else c.stop_care_proposed_at
           end,
           stop_care_proposed_by_app_user_id = case
             when v_old_owner_id is distinct from v_target_user_id then null
             else c.stop_care_proposed_by_app_user_id
           end,
           stop_care_proposed_reason_code = case
             when v_old_owner_id is distinct from v_target_user_id then null
             else c.stop_care_proposed_reason_code
           end,
           stop_care_proposed_note = case
             when v_old_owner_id is distinct from v_target_user_id then null
             else c.stop_care_proposed_note
           end,
           version = c.version + 1
     where c.care_cycle_id = v_cycle.care_cycle_id
     returning * into v_cycle;
  else
    insert into public.crm_care_cycles (
      contact_id, queue_state, stage,
      assigned_app_user_id, assigned_person_id, assigned_at,
      assignment_origin, priority_reclaim_due_at,
      latest_source_channel, latest_source_at,
      target_project_id, target_industrial_park_id,
      has_new_inbound_touch, reapplied_after_dnc,
      created_at, updated_at
    ) values (
      v_conv.contact_id, 'ASSIGNED', 'CONTACTING',
      v_target_user_id, v_target_person_id, v_now,
      'INBOX_ASSIGN', null,
      v_source_channel, coalesce(v_conv.last_customer_message_at, v_now),
      v_contact.desired_project_id, v_contact.desired_industrial_park_id,
      (v_conv.waiting_agent_reply_since is not null), v_contact.do_not_contact,
      v_now, v_now
    ) returning * into v_cycle;

    insert into public.crm_lead_sources (
      contact_id, care_cycle_id, source_channel, idempotency_source_key,
      external_ref, raw_context, captured_at, created_by_app_user_id
    ) values (
      v_conv.contact_id,
      v_cycle.care_cycle_id,
      v_source_channel,
      'inbox_assign:' || v_conv.conversation_id::text || ':' || v_cycle.care_cycle_id::text,
      pg_catalog.left(v_conv.external_user_id, 160),
      pg_catalog.jsonb_build_object(
        'channel_account_id', v_conv.channel_account_id,
        'conversation_id', v_conv.conversation_id,
        'has_phone', v_conv.has_phone
      ),
      v_now,
      p_app_user_id
    ) on conflict (idempotency_source_key) do nothing;
  end if;

  insert into public.crm_assignment_events (
    care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
    actor_app_user_id, reason, metadata, created_at
  ) values (
    v_cycle.care_cycle_id,
    'INBOX_ASSIGN',
    v_old_owner_id,
    v_target_user_id,
    p_app_user_id,
    pg_catalog.left(v_reason, 500),
    pg_catalog.jsonb_build_object(
      'action', v_action,
      'conversation_id', v_conv.conversation_id
    ),
    v_now
  );

  update public.crm_conversations cv
     set care_cycle_id = v_cycle.care_cycle_id,
         handover_mode = 'HUMAN_TALKING',
         human_active_until = v_now + interval '15 minutes',
         needs_human_attention = false,
         version = cv.version + 1
   where cv.conversation_id = v_conv.conversation_id
   returning * into v_conv;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'claimed', true,
      'action', v_action,
      'conversation_id', v_conv.conversation_id,
      'contact_id', v_conv.contact_id,
      'care_cycle_id', v_cycle.care_cycle_id,
      'assigned_app_user_id', v_cycle.assigned_app_user_id,
      'assigned_display_name', v_target_display_name,
      'assignment_origin', v_cycle.assignment_origin,
      'priority_reclaim_due_at', public.crm__internal_iso_utc(v_cycle.priority_reclaim_due_at),
      'queue_state', v_cycle.queue_state,
      'stage', v_cycle.stage,
      'has_phone', v_conv.has_phone,
      'handover_mode', v_conv.handover_mode,
      'human_active_until', public.crm__internal_iso_utc(v_conv.human_active_until),
      'version', v_conv.version
    )
  );
end;
$function$;

revoke all on function public.crm_assign_or_claim_conversation_v1(
  uuid, uuid, text, uuid, uuid, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_assign_or_claim_conversation_v1(
  uuid, uuid, text, uuid, uuid, text, text
) to service_role;

-- =============================================================================
-- SECTION 7: Stop-Care Archive RPC (NEW) & Contact Attempt Agent Restrictions
-- =============================================================================

create or replace function public.crm_record_contact_attempt_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_care_cycle_id uuid,
  p_expected_version integer,
  p_channel text,
  p_direction text default 'OUTBOUND',
  p_outcome_code text default 'OTHER',
  p_is_meaningful_two_way boolean default false,
  p_summary_note text default null,
  p_next_action_due_at timestamptz default null,
  p_new_stage text default null,
  p_close_reason_code text default null,
  p_close_note text default null,
  p_mark_do_not_contact boolean default false,
  p_dnc_reason text default null,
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
  v_op text := 'RECORD_CONTACT_ATTEMPT';
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_channel text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_channel, '')));
  v_direction text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_direction, 'OUTBOUND')));
  v_outcome text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_outcome_code, 'OTHER')));
  v_new_stage text := nullif(pg_catalog.upper(pg_catalog.btrim(p_new_stage)), '');
  v_summary text := nullif(pg_catalog.btrim(p_summary_note), '');
  v_close_code text := nullif(pg_catalog.btrim(p_close_reason_code), '');
  v_close_note text := nullif(pg_catalog.btrim(p_close_note), '');
  v_dnc_reason text := nullif(pg_catalog.btrim(p_dnc_reason), '');
  v_mark_dnc boolean := coalesce(p_mark_do_not_contact, false) or v_outcome = 'CONNECTED_DO_NOT_CONTACT';
  v_meaningful boolean := coalesce(p_is_meaningful_two_way, false);
  v_actor_name text;
  v_cycle public.crm_care_cycles%rowtype;
  v_attempt_id uuid;
  v_next_queue_state text;
  v_next_stage text;
  v_hash text;
  v_replayed jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  if p_care_cycle_id is null or p_expected_version is null or p_expected_version < 1 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_channel not in ('CALL', 'ZALO', 'SMS', 'FACEBOOK', 'IN_PERSON', 'OTHER') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_direction not in ('OUTBOUND', 'INBOUND') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_outcome not in (
    'CONNECTED_INTERESTED', 'CONNECTED_CALLBACK', 'CONNECTED_SCHEDULED_INTERVIEW',
    'CONNECTED_NOT_INTERESTED', 'CONNECTED_DO_NOT_CONTACT',
    'NO_ANSWER', 'BUSY', 'UNREACHABLE', 'WRONG_NUMBER', 'INBOUND_MESSAGE', 'OTHER'
  ) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_new_stage is not null and v_new_stage not in ('NEW', 'CONTACTING', 'INTERVIEW_SCHEDULED', 'CLOSED_NO_CONVERT') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_summary is not null and pg_catalog.char_length(v_summary) > 2000 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_close_note is not null and pg_catalog.char_length(v_close_note) > 1000 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_dnc_reason is not null and pg_catalog.char_length(v_dnc_reason) > 500 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  -- Pillar 3: agents cannot close leads as CLOSED_NO_CONVERT or mark DNC (must propose Stop-Care instead)
  if not v_can_manage
     and (
       v_new_stage = 'CLOSED_NO_CONVERT'
       or v_mark_dnc
       or v_close_code is not null
     ) then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'care_cycle_id', p_care_cycle_id,
      'expected_version', p_expected_version,
      'channel', v_channel,
      'direction', v_direction,
      'outcome_code', v_outcome,
      'is_meaningful_two_way', v_meaningful,
      'summary_note', v_summary,
      'next_action_due_at', p_next_action_due_at,
      'new_stage', v_new_stage,
      'close_reason_code', v_close_code,
      'close_note', v_close_note,
      'mark_do_not_contact', v_mark_dnc,
      'dnc_reason', v_dnc_reason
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
  if v_cycle.queue_state = 'CLOSED' then
    raise exception 'CYCLE_ALREADY_CLOSED' using errcode = 'PT409';
  end if;
  if not v_can_manage and v_cycle.assigned_app_user_id is distinct from p_app_user_id then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;
  if v_cycle.version <> p_expected_version then
    raise exception 'VERSION_CONFLICT'
      using errcode = 'PT409',
            detail = pg_catalog.jsonb_build_object('current_version', v_cycle.version)::text;
  end if;

  select u.display_name into v_actor_name
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id;

  insert into public.crm_contact_attempts (
    care_cycle_id, contact_id, actor_app_user_id, actor_display_name,
    channel, direction, outcome_code, is_meaningful_two_way,
    summary_note, next_action_due_at, created_at
  ) values (
    v_cycle.care_cycle_id, v_cycle.contact_id, p_app_user_id, v_actor_name,
    v_channel, v_direction, v_outcome, v_meaningful,
    v_summary, p_next_action_due_at, v_now
  ) returning attempt_id into v_attempt_id;

  if v_mark_dnc then
    update public.crm_contacts ct
       set do_not_contact = true,
           dnc_reason = pg_catalog.left(coalesce(v_dnc_reason, v_summary, 'MARKED_DNC'), 500),
           dnc_marked_at = v_now,
           dnc_marked_by_app_user_id = p_app_user_id,
           version = ct.version + 1
     where ct.contact_id = v_cycle.contact_id;

    v_next_queue_state := 'CLOSED';
    v_next_stage := 'CLOSED_NO_CONVERT';
    v_close_code := coalesce(v_close_code, 'DO_NOT_CONTACT');
    v_close_note := pg_catalog.left(coalesce(v_close_note, v_dnc_reason, v_summary), 1000);
  elsif v_new_stage = 'CLOSED_NO_CONVERT' or v_close_code is not null then
    v_next_queue_state := 'CLOSED';
    v_next_stage := 'CLOSED_NO_CONVERT';
    v_close_code := coalesce(v_close_code, 'CLOSED_BY_AGENT');
  else
    v_next_queue_state := v_cycle.queue_state;
    v_next_stage := coalesce(
      v_new_stage,
      case when v_cycle.stage = 'NEW' then 'CONTACTING' else v_cycle.stage end
    );
  end if;

  update public.crm_care_cycles c
     set queue_state = v_next_queue_state,
         stage = v_next_stage,
         priority_reclaim_due_at = case
           when v_next_queue_state <> 'ASSIGNED' then null
           else c.priority_reclaim_due_at
         end,
         first_attempt_at = coalesce(c.first_attempt_at, v_now),
         last_attempt_at = v_now,
         last_meaningful_touch_at = case
           when v_meaningful then v_now
           else c.last_meaningful_touch_at
         end,
         last_outcome_code = v_outcome,
         has_new_inbound_touch = false,
         next_action_due_at = case
           when v_next_queue_state = 'CLOSED' then null
           else p_next_action_due_at
         end,
         close_reason_code = case
           when v_next_queue_state = 'CLOSED' then v_close_code
           else c.close_reason_code
         end,
         close_note = case
           when v_next_queue_state = 'CLOSED' then v_close_note
           else c.close_note
         end,
         closed_at = case
           when v_next_queue_state = 'CLOSED' then v_now
           else c.closed_at
         end,
         stop_care_proposed_at = case
           when v_next_queue_state = 'CLOSED' then null
           else c.stop_care_proposed_at
         end,
         stop_care_proposed_by_app_user_id = case
           when v_next_queue_state = 'CLOSED' then null
           else c.stop_care_proposed_by_app_user_id
         end,
         stop_care_proposed_reason_code = case
           when v_next_queue_state = 'CLOSED' then null
           else c.stop_care_proposed_reason_code
         end,
         stop_care_proposed_note = case
           when v_next_queue_state = 'CLOSED' then null
           else c.stop_care_proposed_note
         end,
         version = c.version + 1
   where c.care_cycle_id = v_cycle.care_cycle_id
   returning * into v_cycle;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'attempt_id', v_attempt_id,
      'care_cycle_id', v_cycle.care_cycle_id,
      'queue_state', v_cycle.queue_state,
      'stage', v_cycle.stage,
      'version', v_cycle.version,
      'do_not_contact', v_mark_dnc
    )
  );
end;
$function$;

revoke all on function public.crm_record_contact_attempt_v1(
  uuid, uuid, uuid, integer, text, text, text, boolean, text, timestamptz, text, text, text, boolean, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_record_contact_attempt_v1(
  uuid, uuid, uuid, integer, text, text, text, boolean, text, timestamptz, text, text, text, boolean, text, text
) to service_role;

-- NEW Public RPC #54: crm_manage_stop_care_v1 (7 args)
create or replace function public.crm_manage_stop_care_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_action text,
  p_care_cycle_ids uuid[],
  p_reason_code text default null,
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
  v_op text := 'MANAGE_STOP_CARE';
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_action text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_action, '')));
  v_reason_code text := nullif(pg_catalog.upper(pg_catalog.btrim(p_reason_code)), '');
  v_note text := nullif(pg_catalog.btrim(p_note), '');
  v_req_ids uuid[] := coalesce(
    array(
      select distinct x
        from unnest(coalesce(p_care_cycle_ids, array[]::uuid[])) as x
       where x is not null
       order by 1 asc
    ),
    array[]::uuid[]
  );
  v_req_count integer := coalesce(pg_catalog.array_length(v_req_ids, 1), 0);
  v_locked_count integer := 0;
  v_cycle public.crm_care_cycles%rowtype;
  v_eff_reason text;
  v_eff_note text;
  v_old_owner_id uuid;
  v_processed uuid[] := array[]::uuid[];
  v_skipped uuid[] := array[]::uuid[];
  v_hash text;
  v_replayed jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  if v_action not in (
    'PROPOSE_STOP_CARE',
    'CANCEL_STOP_CARE_PROPOSAL',
    'MOVE_TO_STOP_CARE',
    'REJECT_STOP_CARE_PROPOSAL',
    'RESTORE_TO_POOL'
  ) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if v_reason_code is not null and v_reason_code not in (
    'UNREACHABLE_OR_WRONG_NUMBER',
    'NO_LONGER_INTERESTED',
    'HAS_STABLE_JOB',
    'DISCIPLINARY_OR_INELIGIBLE',
    'OTHER'
  ) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if v_note is not null and pg_catalog.char_length(v_note) > 500 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if v_action = 'PROPOSE_STOP_CARE' then
    if v_req_count not between 1 and 20 or v_reason_code is null then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
  elsif v_action = 'CANCEL_STOP_CARE_PROPOSAL' then
    if v_req_count not between 1 and (case when v_can_manage then 100 else 20 end) then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
  else
    -- MOVE_TO_STOP_CARE, REJECT_STOP_CARE_PROPOSAL, RESTORE_TO_POOL -> MANAGE only
    if not v_can_manage then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
    if v_req_count not between 1 and 100 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'action', v_action,
      'care_cycle_ids', pg_catalog.to_jsonb(v_req_ids),
      'reason_code', v_reason_code,
      'note', v_note
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  -- Deadlock-free lock order: (1) sorted care_cycle_id FOR UPDATE -> (2) sorted contact_id FOR UPDATE
  select pg_catalog.count(*)::integer
    into v_locked_count
    from (
      select c.care_cycle_id
        from public.crm_care_cycles c
       where c.care_cycle_id = any(v_req_ids)
       order by c.care_cycle_id asc
       for update
    ) l;

  if v_locked_count <> v_req_count then
    raise exception 'CARE_CYCLE_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_action in ('MOVE_TO_STOP_CARE', 'RESTORE_TO_POOL') then
    perform ct.contact_id
      from public.crm_contacts ct
     where ct.contact_id in (
       select distinct c.contact_id
         from public.crm_care_cycles c
        where c.care_cycle_id = any(v_req_ids)
     )
     order by ct.contact_id asc
     for update;
  end if;

  for v_cycle in
    select c.*
      from public.crm_care_cycles c
     where c.care_cycle_id = any(v_req_ids)
     order by c.care_cycle_id asc
  loop
    if v_action = 'PROPOSE_STOP_CARE' then
      if v_cycle.assigned_app_user_id is distinct from p_app_user_id then
        raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
      end if;
      if v_cycle.queue_state <> 'ASSIGNED' or v_cycle.archived_to_stop_care then
        v_skipped := array_append(v_skipped, v_cycle.care_cycle_id);
        continue;
      end if;

      update public.crm_care_cycles c
         set stop_care_proposed_at = v_now,
             stop_care_proposed_by_app_user_id = p_app_user_id,
             stop_care_proposed_reason_code = v_reason_code,
             stop_care_proposed_note = v_note,
             version = c.version + 1
       where c.care_cycle_id = v_cycle.care_cycle_id;

      insert into public.crm_assignment_events (
        care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
        actor_app_user_id, reason, metadata, created_at
      ) values (
        v_cycle.care_cycle_id,
        'PROPOSE_STOP_CARE',
        v_cycle.assigned_app_user_id,
        v_cycle.assigned_app_user_id,
        p_app_user_id,
        pg_catalog.left(coalesce(v_note, v_reason_code), 500),
        pg_catalog.jsonb_build_object(
          'reason_code', v_reason_code,
          'note', v_note
        ),
        v_now
      );

      v_processed := array_append(v_processed, v_cycle.care_cycle_id);

    elsif v_action = 'CANCEL_STOP_CARE_PROPOSAL' then
      if not v_can_manage and v_cycle.assigned_app_user_id is distinct from p_app_user_id then
        raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
      end if;
      if v_cycle.queue_state <> 'ASSIGNED'
         or v_cycle.archived_to_stop_care
         or v_cycle.stop_care_proposed_at is null then
        v_skipped := array_append(v_skipped, v_cycle.care_cycle_id);
        continue;
      end if;

      update public.crm_care_cycles c
         set stop_care_proposed_at = null,
             stop_care_proposed_by_app_user_id = null,
             stop_care_proposed_reason_code = null,
             stop_care_proposed_note = null,
             version = c.version + 1
       where c.care_cycle_id = v_cycle.care_cycle_id;

      insert into public.crm_assignment_events (
        care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
        actor_app_user_id, reason, metadata, created_at
      ) values (
        v_cycle.care_cycle_id,
        'CANCEL_STOP_CARE_PROPOSAL',
        v_cycle.assigned_app_user_id,
        v_cycle.assigned_app_user_id,
        p_app_user_id,
        pg_catalog.left(coalesce(v_note, 'CANCEL_STOP_CARE_PROPOSAL'), 500),
        pg_catalog.jsonb_build_object(
          'previous_reason_code', v_cycle.stop_care_proposed_reason_code
        ),
        v_now
      );

      v_processed := array_append(v_processed, v_cycle.care_cycle_id);

    elsif v_action = 'MOVE_TO_STOP_CARE' then
      if v_cycle.queue_state not in ('QUEUED', 'ASSIGNED') or v_cycle.archived_to_stop_care then
        v_skipped := array_append(v_skipped, v_cycle.care_cycle_id);
        continue;
      end if;

      v_eff_reason := coalesce(v_reason_code, v_cycle.stop_care_proposed_reason_code, 'OTHER');
      v_eff_note := coalesce(v_note, v_cycle.stop_care_proposed_note);
      v_old_owner_id := v_cycle.assigned_app_user_id;

      update public.crm_care_cycles c
         set queue_state = 'CLOSED',
             stage = 'CLOSED_NO_CONVERT',
             archived_to_stop_care = true,
             previous_assigned_app_user_id = coalesce(v_old_owner_id, c.previous_assigned_app_user_id),
             assigned_app_user_id = null,
             assigned_person_id = null,
             assigned_at = null,
             assignment_origin = null,
             priority_reclaim_due_at = null,
             next_action_due_at = null,
             closed_at = v_now,
             close_reason_code = v_eff_reason,
             close_note = v_eff_note,
             stop_care_at = v_now,
             stop_care_by_app_user_id = p_app_user_id,
             stop_care_reason_code = v_eff_reason,
             stop_care_note = v_eff_note,
             stop_care_proposed_at = null,
             stop_care_proposed_by_app_user_id = null,
             stop_care_proposed_reason_code = null,
             stop_care_proposed_note = null,
             version = c.version + 1
       where c.care_cycle_id = v_cycle.care_cycle_id;

      update public.crm_contacts ct
         set do_not_contact = true,
             dnc_reason = pg_catalog.left(coalesce(v_eff_note, v_eff_reason), 500),
             dnc_marked_at = v_now,
             dnc_marked_by_app_user_id = p_app_user_id,
             version = ct.version + 1
       where ct.contact_id = v_cycle.contact_id;

      insert into public.crm_assignment_events (
        care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
        actor_app_user_id, reason, metadata, created_at
      ) values (
        v_cycle.care_cycle_id,
        'MOVE_TO_STOP_CARE',
        v_old_owner_id,
        null,
        p_app_user_id,
        pg_catalog.left(coalesce(v_eff_note, v_eff_reason), 500),
        pg_catalog.jsonb_build_object(
          'reason_code', v_eff_reason,
          'note', v_eff_note,
          'was_proposed', (v_cycle.stop_care_proposed_at is not null),
          'proposed_by_app_user_id', v_cycle.stop_care_proposed_by_app_user_id
        ),
        v_now
      );

      v_processed := array_append(v_processed, v_cycle.care_cycle_id);

    elsif v_action = 'REJECT_STOP_CARE_PROPOSAL' then
      if v_cycle.queue_state <> 'ASSIGNED'
         or v_cycle.archived_to_stop_care
         or v_cycle.stop_care_proposed_at is null then
        v_skipped := array_append(v_skipped, v_cycle.care_cycle_id);
        continue;
      end if;

      update public.crm_care_cycles c
         set stop_care_proposed_at = null,
             stop_care_proposed_by_app_user_id = null,
             stop_care_proposed_reason_code = null,
             stop_care_proposed_note = null,
             version = c.version + 1
       where c.care_cycle_id = v_cycle.care_cycle_id;

      insert into public.crm_assignment_events (
        care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
        actor_app_user_id, reason, metadata, created_at
      ) values (
        v_cycle.care_cycle_id,
        'REJECT_STOP_CARE_PROPOSAL',
        v_cycle.assigned_app_user_id,
        v_cycle.assigned_app_user_id,
        p_app_user_id,
        pg_catalog.left(coalesce(v_note, 'REJECT_STOP_CARE_PROPOSAL'), 500),
        pg_catalog.jsonb_build_object(
          'previous_reason_code', v_cycle.stop_care_proposed_reason_code,
          'proposed_by_app_user_id', v_cycle.stop_care_proposed_by_app_user_id
        ),
        v_now
      );

      v_processed := array_append(v_processed, v_cycle.care_cycle_id);

    else
      -- RESTORE_TO_POOL
      if not v_cycle.archived_to_stop_care then
        v_skipped := array_append(v_skipped, v_cycle.care_cycle_id);
        continue;
      end if;

      if exists (
        select 1
          from public.crm_care_cycles o
         where o.contact_id = v_cycle.contact_id
           and o.care_cycle_id <> v_cycle.care_cycle_id
           and o.queue_state in ('QUEUED', 'ASSIGNED')
      ) then
        v_skipped := array_append(v_skipped, v_cycle.care_cycle_id);
        continue;
      end if;

      update public.crm_care_cycles c
         set queue_state = 'QUEUED',
             stage = 'NEW',
             archived_to_stop_care = false,
             assigned_app_user_id = null,
             assigned_person_id = null,
             assigned_at = null,
             assignment_origin = null,
             priority_reclaim_due_at = null,
             closed_at = null,
             close_reason_code = null,
             close_note = null,
             stop_care_at = null,
             stop_care_by_app_user_id = null,
             stop_care_reason_code = null,
             stop_care_note = null,
             stop_care_proposed_at = null,
             stop_care_proposed_by_app_user_id = null,
             stop_care_proposed_reason_code = null,
             stop_care_proposed_note = null,
             version = c.version + 1
       where c.care_cycle_id = v_cycle.care_cycle_id;

      update public.crm_contacts ct
         set do_not_contact = false,
             dnc_reason = null,
             dnc_marked_at = null,
             dnc_marked_by_app_user_id = null,
             version = ct.version + 1
       where ct.contact_id = v_cycle.contact_id;

      insert into public.crm_assignment_events (
        care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
        actor_app_user_id, reason, metadata, created_at
      ) values (
        v_cycle.care_cycle_id,
        'RESTORE_FROM_STOP_CARE',
        null,
        null,
        p_app_user_id,
        pg_catalog.left(coalesce(v_note, 'RESTORE_TO_POOL'), 500),
        pg_catalog.jsonb_build_object(
          'previous_stop_care_reason_code', v_cycle.stop_care_reason_code
        ),
        v_now
      );

      v_processed := array_append(v_processed, v_cycle.care_cycle_id);
    end if;
  end loop;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'action', v_action,
      'processed_count', coalesce(pg_catalog.array_length(v_processed, 1), 0),
      'processed_cycle_ids', pg_catalog.to_jsonb(v_processed),
      'skipped_count', coalesce(pg_catalog.array_length(v_skipped, 1), 0),
      'skipped_cycle_ids', pg_catalog.to_jsonb(v_skipped)
    )
  );
end;
$function$;

revoke all on function public.crm_manage_stop_care_v1(
  uuid, uuid, text, uuid[], text, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_manage_stop_care_v1(
  uuid, uuid, text, uuid[], text, text, text
) to service_role;

-- =============================================================================
-- SECTION 8: Unified Pool List crm_list_care_cycles_v4 (24 args) + v3/v2/v1
-- =============================================================================

-- NEW Public RPC #55: crm_list_care_cycles_v4 (24 args)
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

  if v_queue_state is not null and v_queue_state not in ('QUEUED', 'ASSIGNED', 'CLOSED') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_stage is not null and v_stage not in ('NEW', 'CONTACTING', 'INTERVIEW_SCHEDULED', 'CONVERTED', 'CLOSED_NO_CONVERT') then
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

  -- Pillar 2 & 4: strict agent boundaries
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
      and (v_queue_state is null or c.queue_state = v_queue_state)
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
        or (c.queue_state = 'ASSIGNED' and c.next_action_due_at is not null and c.next_action_due_at < v_now)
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
              'assigned_display_name', au.display_name,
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
              'stop_care_proposed_by_display_name', sc_prop_u.display_name,
              'stop_care_proposed_reason_code', f.stop_care_proposed_reason_code,
              'stop_care_proposed_note', f.stop_care_proposed_note,
              'archived_to_stop_care', f.archived_to_stop_care,
              'stop_care_at', public.crm__internal_iso_utc(f.stop_care_at),
              'stop_care_by_app_user_id', f.stop_care_by_app_user_id,
              'stop_care_by_display_name', sc_by_u.display_name,
              'stop_care_reason_code', f.stop_care_reason_code,
              'stop_care_note', f.stop_care_note
            ) || pg_catalog.jsonb_build_object(
              'first_attempt_at', public.crm__internal_iso_utc(f.first_attempt_at),
              'last_attempt_at', public.crm__internal_iso_utc(f.last_attempt_at),
              'last_meaningful_touch_at', public.crm__internal_iso_utc(f.last_meaningful_touch_at),
              'last_outcome_code', f.last_outcome_code,
              'next_action_due_at', public.crm__internal_iso_utc(f.next_action_due_at),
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

-- Delegation wrappers: v3 / v2 / v1 -> v4 (ZERO overloads)
create or replace function public.crm_list_care_cycles_v3(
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
  p_pool_bucket text default 'GENERAL'
)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select public.crm_list_care_cycles_v4(
    p_auth_subject,
    p_app_user_id,
    p_queue_state,
    p_stage,
    p_source_channel,
    p_assigned_app_user_id,
    p_target_project_id,
    p_target_industrial_park_id,
    p_campaign_id,
    p_search,
    p_only_overdue,
    p_only_new_inbound,
    p_only_reapplied_dnc,
    p_page,
    p_page_size,
    p_tag_ids,
    p_schedule_filter,
    p_pool_bucket,
    null::text,
    null::text,
    null::integer,
    null::boolean,
    false,
    null::text
  );
$function$;

revoke all on function public.crm_list_care_cycles_v3(
  uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer, uuid[], text, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_list_care_cycles_v3(
  uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer, uuid[], text, text
) to service_role;

create or replace function public.crm_list_care_cycles_v2(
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
  p_schedule_filter text default null
)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select public.crm_list_care_cycles_v4(
    p_auth_subject,
    p_app_user_id,
    p_queue_state,
    p_stage,
    p_source_channel,
    p_assigned_app_user_id,
    p_target_project_id,
    p_target_industrial_park_id,
    p_campaign_id,
    p_search,
    p_only_overdue,
    p_only_new_inbound,
    p_only_reapplied_dnc,
    p_page,
    p_page_size,
    p_tag_ids,
    p_schedule_filter,
    'GENERAL',
    null::text,
    null::text,
    null::integer,
    null::boolean,
    false,
    null::text
  );
$function$;

revoke all on function public.crm_list_care_cycles_v2(
  uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer, uuid[], text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_list_care_cycles_v2(
  uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer, uuid[], text
) to service_role;

create or replace function public.crm_list_care_cycles_v1(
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
  p_page_size integer default 20
)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select public.crm_list_care_cycles_v4(
    p_auth_subject,
    p_app_user_id,
    p_queue_state,
    p_stage,
    p_source_channel,
    p_assigned_app_user_id,
    p_target_project_id,
    p_target_industrial_park_id,
    p_campaign_id,
    p_search,
    p_only_overdue,
    p_only_new_inbound,
    p_only_reapplied_dnc,
    p_page,
    p_page_size,
    null::uuid[],
    null::text,
    'GENERAL',
    null::text,
    null::text,
    null::integer,
    null::boolean,
    false,
    null::text
  );
$function$;

revoke all on function public.crm_list_care_cycles_v1(
  uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer
) from public, anon, authenticated, service_role;
grant execute on function public.crm_list_care_cycles_v1(
  uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer
) to service_role;

-- =============================================================================
-- SECTION 9: Filter-Aware Weighted Auto-Dispatch crm_assign_or_claim_cycles_v3
--            (16 args) + v2 / v1 Delegation
-- =============================================================================

-- NEW Public RPC #56: crm_assign_or_claim_cycles_v3 (16 args)
create or replace function public.crm_assign_or_claim_cycles_v3(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_action text,
  p_care_cycle_ids uuid[] default null,
  p_target_app_user_id uuid default null,
  p_claim_count integer default null,
  p_reason text default null,
  p_idempotency_key text default null,
  p_pool_bucket text default 'ALL',
  p_source_channel text default null,
  p_offboarding_origin_kind text default null,
  p_project_id text default null,
  p_industrial_park_id uuid default null,
  p_min_off_days integer default null,
  p_only_with_phone boolean default true,
  p_search text default null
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
  v_op text := 'ASSIGN_OR_CLAIM_CYCLES';
  v_action text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_action, '')));
  v_pool_bucket text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_pool_bucket, 'ALL')));
  v_source_channel text := nullif(pg_catalog.upper(pg_catalog.btrim(p_source_channel)), '');
  v_offboarding_origin_kind text := nullif(pg_catalog.upper(pg_catalog.btrim(p_offboarding_origin_kind)), '');
  v_project_id text := nullif(pg_catalog.btrim(p_project_id), '');
  v_only_with_phone boolean := coalesce(p_only_with_phone, true);
  v_search_folded text := nullif(public.crm__internal_fold_vietnamese(p_search), '');
  v_search_digits text := nullif(pg_catalog.regexp_replace(coalesce(p_search, ''), '[^0-9]+', '', 'g'), '');
  v_reason text := nullif(pg_catalog.btrim(p_reason), '');
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_auth_date date := public.direct_entry_authorization_date();
  v_claim_count integer := coalesce(p_claim_count, 1);
  v_dispatch_limit integer := coalesce(p_claim_count, 20);
  v_req_ids uuid[] := coalesce(
    array(select distinct x from unnest(coalesce(p_care_cycle_ids, array[]::uuid[])) as x where x is not null order by 1 asc),
    array[]::uuid[]
  );
  v_req_count integer := coalesce(pg_catalog.array_length(v_req_ids, 1), 0);
  v_target_user_id uuid;
  v_target_person_id uuid;
  v_policy public.crm_policy_settings%rowtype;
  v_cycle public.crm_care_cycles%rowtype;
  v_old_owner_id uuid;
  v_picked_user_id uuid;
  v_affected uuid[] := array[]::uuid[];
  v_skipped uuid[] := array[]::uuid[];
  v_assignments jsonb := '[]'::jsonb;
  v_dispatched_count integer := 0;
  v_locked_count integer := 0;
  v_batch_map jsonb := '{}'::jsonb;
  v_plan_cycle_ids uuid[] := array[]::uuid[];
  v_plan_user_ids uuid[] := array[]::uuid[];
  v_unassigned_ids uuid[] := array[]::uuid[];
  v_idx integer;
  v_plan_cycle_id uuid;
  v_plan_user_id uuid;
  v_reclaim_reason text;
  v_is_priority_expired boolean;
  v_hash text;
  v_replayed jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  if v_action not in ('CLAIM', 'ASSIGN', 'REASSIGN', 'RECLAIM_EXPIRED', 'RELEASE_TO_QUEUE', 'AUTO_DISPATCH_WEIGHTED') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_pool_bucket not in ('ALL', 'GENERAL', 'VENDOR_OFFBOARDING') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_source_channel is not null and v_source_channel not in ('MANUAL', 'WEB_PORTAL', 'ZALO_OA', 'FACEBOOK', 'OFFBOARDING', 'OTHER') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_offboarding_origin_kind is not null and v_offboarding_origin_kind not in ('HRP_DIRECT', 'HRP_CTV', 'VENDOR') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_min_off_days is not null and p_min_off_days not between 0 and 3650 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_reason is not null and pg_catalog.char_length(v_reason) > 500 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  -- Pillar 2: CLAIM when not v_can_manage ALWAYS raises PT403 CRM_FORBIDDEN
  if v_action = 'CLAIM' then
    if not v_can_manage then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
    if v_req_count = 0 and v_claim_count not between 1 and 20 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
    if v_req_count > 50 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
    v_target_user_id := p_app_user_id;
  elsif v_action in ('ASSIGN', 'REASSIGN') then
    if not v_can_manage then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
    if p_target_app_user_id is null or v_req_count not between 1 and 100 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
    if not exists (
      select 1 from public.direct_entry_app_users u
       where u.app_user_id = p_target_app_user_id and u.enabled = true
    ) or public.direct_entry_authz__internal_is_external_account(p_target_app_user_id) then
      raise exception 'CRM_TARGET_USER_INVALID' using errcode = 'PT400';
    end if;
    v_target_user_id := p_target_app_user_id;
  elsif v_action = 'RELEASE_TO_QUEUE' then
    if v_reason is null or pg_catalog.char_length(v_reason) < 3 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
    if v_req_count not between 1 and 50 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
  elsif v_action = 'AUTO_DISPATCH_WEIGHTED' then
    if not v_can_manage then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
    if v_req_count > 200 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
    if v_req_count = 0 and v_dispatch_limit not between 1 and 200 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
  else
    -- RECLAIM_EXPIRED
    if not v_can_manage then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'action', v_action,
      'pool_bucket', v_pool_bucket,
      'care_cycle_ids', pg_catalog.to_jsonb(v_req_ids),
      'target_app_user_id', v_target_user_id,
      'claim_count', case
        when v_action = 'AUTO_DISPATCH_WEIGHTED' then v_dispatch_limit
        else v_claim_count
      end,
      'reason', v_reason,
      'source_channel', v_source_channel,
      'offboarding_origin_kind', v_offboarding_origin_kind,
      'project_id', v_project_id,
      'industrial_park_id', p_industrial_park_id,
      'min_off_days', p_min_off_days,
      'only_with_phone', v_only_with_phone,
      'search', v_search_folded
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  if v_target_user_id is not null then
    v_target_person_id := public.crm__internal_resolve_active_person_id(v_target_user_id);
  end if;

  if v_action = 'CLAIM' then
    -- Manager/Admin self-claim only
    if v_req_count > 0 then
      for v_cycle in
        select c.*
          from public.crm_care_cycles c
         where c.care_cycle_id = any(v_req_ids)
           and c.queue_state = 'QUEUED'
           and not c.archived_to_stop_care
           and (
             v_pool_bucket = 'ALL'
             or (v_pool_bucket = 'VENDOR_OFFBOARDING' and c.offboarding_origin_kind = 'VENDOR')
             or (v_pool_bucket = 'GENERAL' and c.offboarding_origin_kind is distinct from 'VENDOR')
           )
         order by c.care_cycle_id asc
         for update skip locked
      loop
        update public.crm_care_cycles c
           set queue_state = 'ASSIGNED',
               assigned_app_user_id = v_target_user_id,
               assigned_person_id = v_target_person_id,
               assigned_at = v_now,
               assignment_origin = 'SELF_CLAIM',
               priority_reclaim_due_at = null,
               version = c.version + 1
         where c.care_cycle_id = v_cycle.care_cycle_id;

        insert into public.crm_assignment_events (
          care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
          actor_app_user_id, reason, created_at
        ) values (
          v_cycle.care_cycle_id, 'SELF_CLAIM', null, v_target_user_id,
          p_app_user_id, v_reason, v_now
        );

        v_affected := array_append(v_affected, v_cycle.care_cycle_id);
      end loop;

      v_skipped := coalesce(
        array(select x from unnest(v_req_ids) as x where not (x = any(v_affected)) order by 1 asc),
        array[]::uuid[]
      );
    else
      for v_cycle in
        select c.*
          from public.crm_care_cycles c
         where c.queue_state = 'QUEUED'
           and not c.archived_to_stop_care
           and (
             v_pool_bucket = 'ALL'
             or (v_pool_bucket = 'VENDOR_OFFBOARDING' and c.offboarding_origin_kind = 'VENDOR')
             or (v_pool_bucket = 'GENERAL' and c.offboarding_origin_kind is distinct from 'VENDOR')
           )
         order by c.reapplied_after_dnc desc,
                  c.latest_source_at asc nulls last,
                  c.created_at asc,
                  c.care_cycle_id asc
         limit v_claim_count
         for update skip locked
      loop
        update public.crm_care_cycles c
           set queue_state = 'ASSIGNED',
               assigned_app_user_id = v_target_user_id,
               assigned_person_id = v_target_person_id,
               assigned_at = v_now,
               assignment_origin = 'SELF_CLAIM',
               priority_reclaim_due_at = null,
               version = c.version + 1
         where c.care_cycle_id = v_cycle.care_cycle_id;

        insert into public.crm_assignment_events (
          care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
          actor_app_user_id, reason, created_at
        ) values (
          v_cycle.care_cycle_id, 'SELF_CLAIM', null, v_target_user_id,
          p_app_user_id, v_reason, v_now
        );

        v_affected := array_append(v_affected, v_cycle.care_cycle_id);
      end loop;
    end if;

  elsif v_action = 'ASSIGN' then
    for v_cycle in
      select c.*
        from public.crm_care_cycles c
       where c.care_cycle_id = any(v_req_ids)
         and c.queue_state = 'QUEUED'
         and not c.archived_to_stop_care
       order by c.care_cycle_id asc
       for update
    loop
      update public.crm_care_cycles c
         set queue_state = 'ASSIGNED',
             assigned_app_user_id = v_target_user_id,
             assigned_person_id = v_target_person_id,
             assigned_at = v_now,
             assignment_origin = 'MANUAL_ASSIGN',
             priority_reclaim_due_at = null,
             version = c.version + 1
       where c.care_cycle_id = v_cycle.care_cycle_id;

      insert into public.crm_assignment_events (
        care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
        actor_app_user_id, reason, created_at
      ) values (
        v_cycle.care_cycle_id, 'MANUAL_ASSIGN', null, v_target_user_id,
        p_app_user_id, v_reason, v_now
      );

      v_affected := array_append(v_affected, v_cycle.care_cycle_id);
    end loop;

    v_skipped := coalesce(
      array(select x from unnest(v_req_ids) as x where not (x = any(v_affected)) order by 1 asc),
      array[]::uuid[]
    );

  elsif v_action = 'REASSIGN' then
    for v_cycle in
      select c.*
        from public.crm_care_cycles c
       where c.care_cycle_id = any(v_req_ids)
         and c.queue_state in ('QUEUED', 'ASSIGNED')
         and not c.archived_to_stop_care
       order by c.care_cycle_id asc
       for update
    loop
      v_old_owner_id := v_cycle.assigned_app_user_id;

      update public.crm_care_cycles c
         set queue_state = 'ASSIGNED',
             previous_assigned_app_user_id = case
               when v_old_owner_id is not null and v_old_owner_id is distinct from v_target_user_id
                 then v_old_owner_id
               else c.previous_assigned_app_user_id
             end,
             assigned_app_user_id = v_target_user_id,
             assigned_person_id = v_target_person_id,
             assigned_at = v_now,
             assignment_origin = 'MANUAL_ASSIGN',
             priority_reclaim_due_at = null,
             stop_care_proposed_at = case
               when v_old_owner_id is distinct from v_target_user_id then null
               else c.stop_care_proposed_at
             end,
             stop_care_proposed_by_app_user_id = case
               when v_old_owner_id is distinct from v_target_user_id then null
               else c.stop_care_proposed_by_app_user_id
             end,
             stop_care_proposed_reason_code = case
               when v_old_owner_id is distinct from v_target_user_id then null
               else c.stop_care_proposed_reason_code
             end,
             stop_care_proposed_note = case
               when v_old_owner_id is distinct from v_target_user_id then null
               else c.stop_care_proposed_note
             end,
             version = c.version + 1
       where c.care_cycle_id = v_cycle.care_cycle_id;

      insert into public.crm_assignment_events (
        care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
        actor_app_user_id, reason, created_at
      ) values (
        v_cycle.care_cycle_id, 'MANUAL_REASSIGN', v_old_owner_id, v_target_user_id,
        p_app_user_id, v_reason, v_now
      );

      v_affected := array_append(v_affected, v_cycle.care_cycle_id);
    end loop;

    v_skipped := coalesce(
      array(select x from unnest(v_req_ids) as x where not (x = any(v_affected)) order by 1 asc),
      array[]::uuid[]
    );

  elsif v_action = 'RELEASE_TO_QUEUE' then
    select p.* into v_policy from public.crm_policy_settings p where p.policy_key = 'DEFAULT';

    select pg_catalog.count(*)::integer
      into v_locked_count
      from (
        select c.care_cycle_id
          from public.crm_care_cycles c
         where c.care_cycle_id = any(v_req_ids)
         order by c.care_cycle_id asc
         for update
      ) l;

    if v_locked_count <> v_req_count then
      raise exception 'CARE_CYCLE_NOT_FOUND' using errcode = 'P0002';
    end if;

    for v_cycle in
      select c.*
        from public.crm_care_cycles c
       where c.care_cycle_id = any(v_req_ids)
       order by c.care_cycle_id asc
    loop
      if not v_can_manage and v_cycle.assigned_app_user_id is distinct from p_app_user_id then
        raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
      end if;

      if v_cycle.queue_state <> 'ASSIGNED' or v_cycle.archived_to_stop_care then
        v_skipped := array_append(v_skipped, v_cycle.care_cycle_id);
        continue;
      end if;

      v_old_owner_id := v_cycle.assigned_app_user_id;

      update public.crm_care_cycles c
         set queue_state = 'QUEUED',
             previous_assigned_app_user_id = v_old_owner_id,
             assigned_app_user_id = null,
             assigned_person_id = null,
             assigned_at = null,
             assignment_origin = null,
             priority_reclaim_due_at = null,
             stop_care_proposed_at = null,
             stop_care_proposed_by_app_user_id = null,
             stop_care_proposed_reason_code = null,
             stop_care_proposed_note = null,
             last_reclaim_reason = v_reason,
             reclaimed_to_pool_count = c.reclaimed_to_pool_count + 1,
             version = c.version + 1
       where c.care_cycle_id = v_cycle.care_cycle_id;

      insert into public.crm_assignment_events (
        care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
        actor_app_user_id, reason, metadata, created_at
      ) values (
        v_cycle.care_cycle_id,
        'RELEASE_TO_POOL',
        v_old_owner_id,
        null,
        p_app_user_id,
        v_reason,
        pg_catalog.jsonb_build_object('previous_assignment_origin', v_cycle.assignment_origin),
        v_now
      );

      v_affected := array_append(v_affected, v_cycle.care_cycle_id);

      if v_policy.auto_weighted_dispatch_enabled
         and v_cycle.offboarding_origin_kind is distinct from 'VENDOR' then
        v_picked_user_id := public.crm__internal_pick_weighted_agent(v_old_owner_id, null, '{}'::jsonb);
        if v_picked_user_id is not null and v_picked_user_id is distinct from v_old_owner_id then
          update public.crm_care_cycles c
             set queue_state = 'ASSIGNED',
                 assigned_app_user_id = v_picked_user_id,
                 assigned_person_id = public.crm__internal_resolve_active_person_id(v_picked_user_id),
                 assigned_at = v_now,
                 assignment_origin = 'WEIGHTED_AUTO_DISPATCH',
                 priority_reclaim_due_at = null,
                 version = c.version + 1
           where c.care_cycle_id = v_cycle.care_cycle_id;

          insert into public.crm_assignment_events (
            care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
            actor_app_user_id, reason, metadata, created_at
          ) values (
            v_cycle.care_cycle_id,
            'WEIGHTED_AUTO_ASSIGN',
            null,
            v_picked_user_id,
            p_app_user_id,
            'POST_RELEASE_WEIGHTED_DISPATCH',
            pg_catalog.jsonb_build_object('excluded_previous_app_user_id', v_old_owner_id),
            v_now
          );

          v_dispatched_count := v_dispatched_count + 1;
          v_assignments := v_assignments || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object(
              'care_cycle_id', v_cycle.care_cycle_id,
              'from_app_user_id', v_old_owner_id,
              'assigned_app_user_id', v_picked_user_id
            )
          );
        end if;
      end if;
    end loop;

  elsif v_action = 'AUTO_DISPATCH_WEIGHTED' then
    -- Pillar 4: filter-aware dispatch on unified Kho Lead chung (including VENDOR when pool_bucket = 'ALL' or 'VENDOR_OFFBOARDING')
    if v_req_count > 0 then
      for v_cycle in
        select c.*
          from public.crm_care_cycles c
         where c.care_cycle_id = any(v_req_ids)
           and c.queue_state = 'QUEUED'
           and not c.archived_to_stop_care
           and (
             v_pool_bucket = 'ALL'
             or (v_pool_bucket = 'VENDOR_OFFBOARDING' and c.offboarding_origin_kind = 'VENDOR')
             or (v_pool_bucket = 'GENERAL' and c.offboarding_origin_kind is distinct from 'VENDOR')
           )
         order by c.care_cycle_id asc
         for update skip locked
      loop
        v_picked_user_id := public.crm__internal_pick_weighted_agent(
          v_cycle.previous_assigned_app_user_id, null, v_batch_map
        );
        if v_picked_user_id is null then
          v_unassigned_ids := array_append(v_unassigned_ids, v_cycle.care_cycle_id);
        else
          v_batch_map := v_batch_map || pg_catalog.jsonb_build_object(
            v_picked_user_id::text,
            coalesce((v_batch_map->>(v_picked_user_id::text))::integer, 0) + 1
          );
          v_plan_cycle_ids := array_append(v_plan_cycle_ids, v_cycle.care_cycle_id);
          v_plan_user_ids := array_append(v_plan_user_ids, v_picked_user_id);
        end if;
      end loop;
    else
      for v_cycle in
        select c.*
          from public.crm_care_cycles c
          join public.crm_contacts ct
            on ct.contact_id = c.contact_id
          left join public.worker_profiles wp
            on wp.worker_id = ct.worker_id
         where c.queue_state = 'QUEUED'
           and not c.archived_to_stop_care
           and (
             v_pool_bucket = 'ALL'
             or (v_pool_bucket = 'VENDOR_OFFBOARDING' and c.offboarding_origin_kind = 'VENDOR')
             or (v_pool_bucket = 'GENERAL' and c.offboarding_origin_kind is distinct from 'VENDOR')
           )
           and (v_source_channel is null or c.latest_source_channel = v_source_channel)
           and (v_offboarding_origin_kind is null or c.offboarding_origin_kind = v_offboarding_origin_kind)
           and (
             v_project_id is null
             or c.target_project_id = v_project_id
             or c.offboarding_last_project_id = v_project_id
           )
           and (
             p_industrial_park_id is null
             or c.target_industrial_park_id = p_industrial_park_id
             or ct.desired_industrial_park_id = p_industrial_park_id
             or (
               c.target_project_id is not null
               and exists (
                 select 1
                   from public.recruitment_project_briefs b
                  where b.project_id = c.target_project_id
                    and b.industrial_park_id = p_industrial_park_id
               )
             )
             or (
               c.offboarding_last_project_id is not null
               and exists (
                 select 1
                   from public.recruitment_project_briefs b
                  where b.project_id = c.offboarding_last_project_id
                    and b.industrial_park_id = p_industrial_park_id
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
             or (
               v_search_digits is not null
               and pg_catalog.char_length(v_search_digits) >= 3
               and exists (
                 select 1
                   from public.crm_contact_phones cp
                  where cp.contact_id = ct.contact_id
                    and cp.active = true
                    and cp.phone_normalized like '%' || v_search_digits || '%'
               )
             )
           )
         order by c.reapplied_after_dnc desc,
                  c.latest_source_at asc nulls last,
                  c.created_at asc,
                  c.care_cycle_id asc
         limit v_dispatch_limit
         for update of c skip locked
      loop
        v_picked_user_id := public.crm__internal_pick_weighted_agent(
          v_cycle.previous_assigned_app_user_id, null, v_batch_map
        );
        if v_picked_user_id is null then
          v_unassigned_ids := array_append(v_unassigned_ids, v_cycle.care_cycle_id);
        else
          v_batch_map := v_batch_map || pg_catalog.jsonb_build_object(
            v_picked_user_id::text,
            coalesce((v_batch_map->>(v_picked_user_id::text))::integer, 0) + 1
          );
          v_plan_cycle_ids := array_append(v_plan_cycle_ids, v_cycle.care_cycle_id);
          v_plan_user_ids := array_append(v_plan_user_ids, v_picked_user_id);
        end if;
      end loop;
    end if;

    for v_idx in 1..coalesce(pg_catalog.array_length(v_plan_cycle_ids, 1), 0) loop
      v_plan_cycle_id := v_plan_cycle_ids[v_idx];
      v_plan_user_id := v_plan_user_ids[v_idx];

      update public.crm_care_cycles c
         set queue_state = 'ASSIGNED',
             assigned_app_user_id = v_plan_user_id,
             assigned_person_id = public.crm__internal_resolve_active_person_id(v_plan_user_id),
             assigned_at = v_now,
             assignment_origin = 'WEIGHTED_AUTO_DISPATCH',
             priority_reclaim_due_at = null,
             version = c.version + 1
       where c.care_cycle_id = v_plan_cycle_id;

      insert into public.crm_assignment_events (
        care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
        actor_app_user_id, reason, created_at
      ) values (
        v_plan_cycle_id,
        'WEIGHTED_AUTO_ASSIGN',
        null,
        v_plan_user_id,
        p_app_user_id,
        coalesce(v_reason, 'AUTO_DISPATCH_WEIGHTED'),
        v_now
      );

      v_affected := array_append(v_affected, v_plan_cycle_id);
      v_dispatched_count := v_dispatched_count + 1;
      v_assignments := v_assignments || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'care_cycle_id', v_plan_cycle_id,
          'assigned_app_user_id', v_plan_user_id
        )
      );
    end loop;

    if v_req_count > 0 then
      v_skipped := coalesce(
        array(select x from unnest(v_req_ids) as x where not (x = any(v_affected)) order by 1 asc),
        array[]::uuid[]
      );
    else
      v_skipped := v_unassigned_ids;
    end if;

  else
    -- RECLAIM_EXPIRED
    select p.* into v_policy from public.crm_policy_settings p where p.policy_key = 'DEFAULT';

    for v_cycle in
      select c.*
        from public.crm_care_cycles c
       where c.queue_state = 'ASSIGNED'
         and not c.archived_to_stop_care
         and c.stage <> 'CONVERTED'
         and (v_req_count = 0 or c.care_cycle_id = any(v_req_ids))
         and not exists (
           select 1 from public.crm_conversions cv
            where cv.care_cycle_id = c.care_cycle_id
              and cv.status in ('CONFIRMED', 'WAITING_ENTRY')
         )
         and (
           (c.priority_reclaim_due_at is not null and c.priority_reclaim_due_at <= v_now)
           or (
             c.priority_reclaim_due_at is null
             and c.first_attempt_at is null
             and c.assigned_at + pg_catalog.make_interval(hours => v_policy.unworked_reclaim_hours) <= v_now
           )
           or (
             c.priority_reclaim_due_at is null
             and public.crm__internal_cycle_protection_expires_at(c.care_cycle_id) <= v_now
           )
         )
       order by c.care_cycle_id asc
       for update skip locked
    loop
      v_old_owner_id := v_cycle.assigned_app_user_id;
      v_is_priority_expired := (
        v_cycle.priority_reclaim_due_at is not null
        and v_cycle.priority_reclaim_due_at <= v_now
      );
      v_reclaim_reason := pg_catalog.left(
        coalesce(
          v_reason,
          case
            when v_is_priority_expired
              then 'PRIORITY_WINDOW_EXPIRED:' || coalesce(v_cycle.assignment_origin, 'PRIORITY')
            else 'UNWORKED_OR_PROTECTION_EXPIRED'
          end
        ),
        500
      );

      update public.crm_care_cycles c
         set queue_state = 'QUEUED',
             previous_assigned_app_user_id = v_old_owner_id,
             assigned_app_user_id = null,
             assigned_person_id = null,
             assigned_at = null,
             assignment_origin = null,
             priority_reclaim_due_at = null,
             stop_care_proposed_at = null,
             stop_care_proposed_by_app_user_id = null,
             stop_care_proposed_reason_code = null,
             stop_care_proposed_note = null,
             last_reclaim_reason = v_reclaim_reason,
             reclaimed_to_pool_count = c.reclaimed_to_pool_count + 1,
             version = c.version + 1
       where c.care_cycle_id = v_cycle.care_cycle_id;

      insert into public.crm_assignment_events (
        care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
        actor_app_user_id, reason, metadata, created_at
      ) values (
        v_cycle.care_cycle_id,
        case when v_is_priority_expired then 'RECLAIM_PRIORITY_EXPIRED' else 'RECLAIM_UNWORKED_EXPIRED' end,
        v_old_owner_id,
        null,
        p_app_user_id,
        v_reclaim_reason,
        pg_catalog.jsonb_build_object(
          'previous_assignment_origin', v_cycle.assignment_origin,
          'priority_reclaim_due_at', public.crm__internal_iso_utc(v_cycle.priority_reclaim_due_at)
        ),
        v_now
      );

      v_affected := array_append(v_affected, v_cycle.care_cycle_id);

      if v_is_priority_expired
         and v_policy.auto_weighted_dispatch_enabled
         and v_cycle.offboarding_origin_kind is distinct from 'VENDOR' then
        v_picked_user_id := public.crm__internal_pick_weighted_agent(v_old_owner_id, null, '{}'::jsonb);
        if v_picked_user_id is not null and v_picked_user_id is distinct from v_old_owner_id then
          update public.crm_care_cycles c
             set queue_state = 'ASSIGNED',
                 assigned_app_user_id = v_picked_user_id,
                 assigned_person_id = public.crm__internal_resolve_active_person_id(v_picked_user_id),
                 assigned_at = v_now,
                 assignment_origin = 'WEIGHTED_AUTO_DISPATCH',
                 priority_reclaim_due_at = null,
                 version = c.version + 1
           where c.care_cycle_id = v_cycle.care_cycle_id;

          insert into public.crm_assignment_events (
            care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
            actor_app_user_id, reason, metadata, created_at
          ) values (
            v_cycle.care_cycle_id,
            'WEIGHTED_AUTO_ASSIGN',
            null,
            v_picked_user_id,
            p_app_user_id,
            'POST_PRIORITY_RECLAIM_WEIGHTED_DISPATCH',
            pg_catalog.jsonb_build_object('excluded_previous_app_user_id', v_old_owner_id),
            v_now
          );

          v_dispatched_count := v_dispatched_count + 1;
          v_assignments := v_assignments || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object(
              'care_cycle_id', v_cycle.care_cycle_id,
              'from_app_user_id', v_old_owner_id,
              'assigned_app_user_id', v_picked_user_id
            )
          );
        end if;
      end if;
    end loop;

    if v_req_count > 0 then
      v_skipped := coalesce(
        array(select x from unnest(v_req_ids) as x where not (x = any(v_affected)) order by 1 asc),
        array[]::uuid[]
      );
    end if;
  end if;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'action', v_action,
      'affected_count', coalesce(pg_catalog.array_length(v_affected, 1), 0),
      'affected_cycle_ids', pg_catalog.to_jsonb(v_affected),
      'skipped_cycle_ids', pg_catalog.to_jsonb(v_skipped),
      'dispatched_count', v_dispatched_count,
      'skipped_count', coalesce(pg_catalog.array_length(v_skipped, 1), 0),
      'assignments', v_assignments
    )
  );
end;
$function$;

revoke all on function public.crm_assign_or_claim_cycles_v3(
  uuid, uuid, text, uuid[], uuid, integer, text, text, text, text, text, text, uuid, integer, boolean, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_assign_or_claim_cycles_v3(
  uuid, uuid, text, uuid[], uuid, integer, text, text, text, text, text, text, uuid, integer, boolean, text
) to service_role;

-- Delegation wrappers: v2 / v1 -> v3 (ZERO overloads)
create or replace function public.crm_assign_or_claim_cycles_v2(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_action text,
  p_care_cycle_ids uuid[] default null,
  p_target_app_user_id uuid default null,
  p_claim_count integer default null,
  p_reason text default null,
  p_idempotency_key text default null,
  p_pool_bucket text default 'GENERAL'
)
returns jsonb
language sql
volatile
security definer
set search_path = pg_catalog, public
as $function$
  select public.crm_assign_or_claim_cycles_v3(
    p_auth_subject,
    p_app_user_id,
    p_action,
    p_care_cycle_ids,
    p_target_app_user_id,
    p_claim_count,
    p_reason,
    p_idempotency_key,
    p_pool_bucket,
    null::text,
    null::text,
    null::text,
    null::uuid,
    null::integer,
    false,
    null::text
  );
$function$;

revoke all on function public.crm_assign_or_claim_cycles_v2(
  uuid, uuid, text, uuid[], uuid, integer, text, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_assign_or_claim_cycles_v2(
  uuid, uuid, text, uuid[], uuid, integer, text, text, text
) to service_role;

create or replace function public.crm_assign_or_claim_cycles_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_action text,
  p_care_cycle_ids uuid[] default null,
  p_target_app_user_id uuid default null,
  p_claim_count integer default null,
  p_reason text default null,
  p_idempotency_key text default null
)
returns jsonb
language sql
volatile
security definer
set search_path = pg_catalog, public
as $function$
  select public.crm_assign_or_claim_cycles_v3(
    p_auth_subject,
    p_app_user_id,
    p_action,
    p_care_cycle_ids,
    p_target_app_user_id,
    p_claim_count,
    p_reason,
    p_idempotency_key,
    'GENERAL',
    null::text,
    null::text,
    null::text,
    null::uuid,
    null::integer,
    false,
    null::text
  );
$function$;

revoke all on function public.crm_assign_or_claim_cycles_v1(
  uuid, uuid, text, uuid[], uuid, integer, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_assign_or_claim_cycles_v1(
  uuid, uuid, text, uuid[], uuid, integer, text, text
) to service_role;

-- Replace crm_reclaim_expired_priority_cycles_internal_v1 (same 1-arg signature, 0 overloads)
-- Clear stale stop_care_proposed_* when reclaiming expired priority cycles to Kho Lead chung
create or replace function public.crm_reclaim_expired_priority_cycles_internal_v1(
  p_limit integer default 200
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_policy public.crm_policy_settings%rowtype;
  v_cycle public.crm_care_cycles%rowtype;
  v_prev_owner_id uuid;
  v_reason text;
  v_picked_user_id uuid;
  v_reclaimed_ids uuid[] := array[]::uuid[];
  v_dispatched jsonb := '[]'::jsonb;
begin
  if p_limit is null or p_limit not between 1 and 1000 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  select p.* into v_policy from public.crm_policy_settings p where p.policy_key = 'DEFAULT';

  for v_cycle in
    select c.*
      from public.crm_care_cycles c
     where c.queue_state = 'ASSIGNED'
       and not c.archived_to_stop_care
       and c.priority_reclaim_due_at is not null
       and c.priority_reclaim_due_at <= v_now
       and c.stage <> 'CONVERTED'
       and not exists (
         select 1
           from public.crm_conversions cv
          where cv.care_cycle_id = c.care_cycle_id
            and cv.status in ('CONFIRMED', 'WAITING_ENTRY')
       )
     order by c.priority_reclaim_due_at asc, c.care_cycle_id asc
     limit p_limit
     for update skip locked
  loop
    v_prev_owner_id := v_cycle.assigned_app_user_id;
    v_reason := pg_catalog.left(
      'PRIORITY_WINDOW_EXPIRED:' || coalesce(v_cycle.assignment_origin, 'PRIORITY'),
      500
    );

    update public.crm_care_cycles c
       set queue_state = 'QUEUED',
           previous_assigned_app_user_id = v_prev_owner_id,
           assigned_app_user_id = null,
           assigned_person_id = null,
           assigned_at = null,
           assignment_origin = null,
           priority_reclaim_due_at = null,
           stop_care_proposed_at = null,
           stop_care_proposed_by_app_user_id = null,
           stop_care_proposed_reason_code = null,
           stop_care_proposed_note = null,
           last_reclaim_reason = v_reason,
           reclaimed_to_pool_count = c.reclaimed_to_pool_count + 1,
           version = c.version + 1
     where c.care_cycle_id = v_cycle.care_cycle_id;

    insert into public.crm_assignment_events (
      care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
      actor_app_user_id, reason, metadata, created_at
    ) values (
      v_cycle.care_cycle_id,
      'RECLAIM_PRIORITY_EXPIRED',
      v_prev_owner_id,
      null,
      null,
      v_reason,
      pg_catalog.jsonb_build_object(
        'previous_assignment_origin', v_cycle.assignment_origin,
        'priority_reclaim_due_at', public.crm__internal_iso_utc(v_cycle.priority_reclaim_due_at)
      ),
      v_now
    );

    v_reclaimed_ids := array_append(v_reclaimed_ids, v_cycle.care_cycle_id);

    if v_policy.auto_weighted_dispatch_enabled
       and v_cycle.offboarding_origin_kind is distinct from 'VENDOR' then
      v_picked_user_id := public.crm__internal_pick_weighted_agent(v_prev_owner_id, null, '{}'::jsonb);
      if v_picked_user_id is not null and v_picked_user_id is distinct from v_prev_owner_id then
        update public.crm_care_cycles c
           set queue_state = 'ASSIGNED',
               assigned_app_user_id = v_picked_user_id,
               assigned_person_id = public.crm__internal_resolve_active_person_id(v_picked_user_id),
               assigned_at = v_now,
               assignment_origin = 'WEIGHTED_AUTO_DISPATCH',
               priority_reclaim_due_at = null,
               version = c.version + 1
         where c.care_cycle_id = v_cycle.care_cycle_id;

        insert into public.crm_assignment_events (
          care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
          actor_app_user_id, reason, metadata, created_at
        ) values (
          v_cycle.care_cycle_id,
          'WEIGHTED_AUTO_ASSIGN',
          null,
          v_picked_user_id,
          null,
          'POST_PRIORITY_RECLAIM_WEIGHTED_DISPATCH',
          pg_catalog.jsonb_build_object('excluded_previous_app_user_id', v_prev_owner_id),
          v_now
        );

        v_dispatched := v_dispatched || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'care_cycle_id', v_cycle.care_cycle_id,
            'from_app_user_id', v_prev_owner_id,
            'assigned_app_user_id', v_picked_user_id
          )
        );
      end if;
    end if;
  end loop;

  return pg_catalog.jsonb_build_object(
    'reclaimed_count', coalesce(pg_catalog.array_length(v_reclaimed_ids, 1), 0),
    'dispatched_count', pg_catalog.jsonb_array_length(v_dispatched),
    'reclaimed_cycle_ids', pg_catalog.to_jsonb(v_reclaimed_ids),
    'assignments', v_dispatched
  );
end;
$function$;

revoke all on function public.crm_reclaim_expired_priority_cycles_internal_v1(integer)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_reclaim_expired_priority_cycles_internal_v1(integer)
  to service_role;

-- =============================================================================
-- SECTION 10: Fail-Closed Schema, Policy, Ownership, ACL & Overload $postcheck$
-- =============================================================================

do $postcheck$
declare
  v_target_owner_oid oid;
  v_target_owner name;
  v_can_set_owner boolean := false;
  v_oid oid;
  v_sig text;
  v_rec record;
  v_overload_names text;
  v_actual_public_crm_rpc_count integer;
  v_allow_self_claim boolean;
  v_col text;
  v_idx text;
  v_con text;
  v_required_columns text[] := array[
    'offboarding_partner_name',
    'offboarding_last_project_id',
    'offboarding_last_off_date',
    'offboarding_leave_reason',
    'stop_care_proposed_at',
    'stop_care_proposed_by_app_user_id',
    'stop_care_proposed_reason_code',
    'stop_care_proposed_note',
    'archived_to_stop_care',
    'stop_care_at',
    'stop_care_by_app_user_id',
    'stop_care_reason_code',
    'stop_care_note'
  ];
  v_required_indexes text[] := array[
    'crm_care_cycles_queue_stop_care_created_idx',
    'crm_care_cycles_queue_stop_care_proposed_idx',
    'crm_care_cycles_offboarding_last_proj_date_idx'
  ];
  v_required_constraints text[] := array[
    'crm_care_cycles_archived_stop_care_closed_chk',
    'crm_care_cycles_offboarding_leave_reason_chk',
    'crm_care_cycles_stop_care_proposed_reason_chk',
    'crm_care_cycles_stop_care_proposed_note_chk',
    'crm_care_cycles_stop_care_reason_chk',
    'crm_care_cycles_stop_care_note_chk'
  ];
  v_touched_public_rpcs text[] := array[
    'public.crm_resolve_actor_access(uuid, uuid)',
    'public.crm_update_policy_settings_v1(uuid, uuid, integer, integer, integer, integer, integer, integer, integer, text[], boolean, text, text, boolean, integer, boolean, integer, boolean)',
    'public.crm_get_care_cycle_detail_v1(uuid, uuid, uuid)',
    'public.crm_get_today_workspace_v1(uuid, uuid)',
    'public.crm_list_conversations_v1(uuid, uuid, text, text, uuid, boolean, text, integer, integer)',
    'public.crm_get_conversation_thread_v1(uuid, uuid, uuid, uuid, uuid, integer)',
    'public.crm_assign_or_claim_conversation_v1(uuid, uuid, text, uuid, uuid, text, text)',
    'public.crm_record_contact_attempt_v1(uuid, uuid, uuid, integer, text, text, text, boolean, text, timestamp with time zone, text, text, text, boolean, text, text)',
    'public.crm_manage_stop_care_v1(uuid, uuid, text, uuid[], text, text, text)',
    'public.crm_list_care_cycles_v4(uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer, uuid[], text, text, text, text, integer, boolean, boolean, text)',
    'public.crm_list_care_cycles_v3(uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer, uuid[], text, text)',
    'public.crm_list_care_cycles_v2(uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer, uuid[], text)',
    'public.crm_list_care_cycles_v1(uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer)',
    'public.crm_assign_or_claim_cycles_v3(uuid, uuid, text, uuid[], uuid, integer, text, text, text, text, text, text, uuid, integer, boolean, text)',
    'public.crm_assign_or_claim_cycles_v2(uuid, uuid, text, uuid[], uuid, integer, text, text, text)',
    'public.crm_assign_or_claim_cycles_v1(uuid, uuid, text, uuid[], uuid, integer, text, text)',
    'public.crm_reclaim_expired_priority_cycles_internal_v1(integer)'
  ];
begin
  select c.relowner, r.rolname
    into v_target_owner_oid, v_target_owner
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entries'::pg_catalog.regclass;

  if v_target_owner_oid is null or v_target_owner is null then
    raise exception 'CRM V1 Unified Pool postcheck failed: public.direct_entries owner missing' using errcode = '55000';
  end if;

  v_can_set_owner := pg_catalog.pg_has_role(current_user, v_target_owner_oid, 'SET');

  -- 1. Verify policy allow_agent_self_claim_queue = false
  select p.allow_agent_self_claim_queue
    into v_allow_self_claim
    from public.crm_policy_settings p
   where p.policy_key = 'DEFAULT';

  if v_allow_self_claim is distinct from false then
    raise exception 'CRM V1 Unified Pool postcheck failed: allow_agent_self_claim_queue must be false' using errcode = '55000';
  end if;

  -- 2. Verify all new columns, constraints, and indexes on crm_care_cycles & crm_assignment_events
  foreach v_col in array v_required_columns loop
    if not exists (
      select 1
        from pg_catalog.pg_attribute a
       where a.attrelid = 'public.crm_care_cycles'::pg_catalog.regclass
         and a.attname = v_col
         and a.attnum > 0
         and not a.attisdropped
    ) then
      raise exception 'CRM V1 Unified Pool postcheck failed: missing column crm_care_cycles.%', v_col using errcode = '55000';
    end if;
  end loop;

  foreach v_con in array v_required_constraints loop
    if not exists (
      select 1
        from pg_catalog.pg_constraint con
       where con.conrelid = 'public.crm_care_cycles'::pg_catalog.regclass
         and con.conname = v_con
    ) then
      raise exception 'CRM V1 Unified Pool postcheck failed: missing constraint %', v_con using errcode = '55000';
    end if;
  end loop;

  if not exists (
    select 1
      from pg_catalog.pg_constraint con
     where con.conrelid = 'public.crm_assignment_events'::pg_catalog.regclass
       and con.conname = 'crm_assignment_events_kind_chk'
       and pg_catalog.pg_get_constraintdef(con.oid) like '%PROPOSE_STOP_CARE%'
       and pg_catalog.pg_get_constraintdef(con.oid) like '%RESTORE_FROM_STOP_CARE%'
  ) then
    raise exception 'CRM V1 Unified Pool postcheck failed: crm_assignment_events_kind_chk missing stop-care kinds' using errcode = '55000';
  end if;

  foreach v_idx in array v_required_indexes loop
    if pg_catalog.to_regclass('public.' || v_idx) is null then
      raise exception 'CRM V1 Unified Pool postcheck failed: missing index %', v_idx using errcode = '55000';
    end if;
  end loop;

  -- 3. Verify ZERO PGRST203 overloads across ALL public.crm_* routines & EXACT 56 public crm_* RPCs
  select pg_catalog.string_agg(ov.proname, ', ' order by ov.proname)
    into v_overload_names
    from (
      select p.proname
        from pg_catalog.pg_proc p
        join pg_catalog.pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public'
         and p.proname like 'crm\_%' escape '\'
       group by p.proname
      having pg_catalog.count(*) > 1
    ) ov;

  if v_overload_names is not null then
    raise exception 'CRM V1 Unified Pool postcheck failed: PGRST203 overloads detected on %', v_overload_names using errcode = '55000';
  end if;

  select pg_catalog.count(*)::integer
    into v_actual_public_crm_rpc_count
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname like 'crm\_%' escape '\'
     and p.proname not like 'crm\_\_internal\_%' escape '\';

  if v_actual_public_crm_rpc_count <> 56 then
    raise exception 'CRM V1 Unified Pool postcheck failed: expected 56 public crm_* RPCs, found %',
      v_actual_public_crm_rpc_count
      using errcode = '55000';
  end if;

  -- 4. Verify all new & replaced public RPCs: owner aligned, SECURITY DEFINER, search_path, delegation intact
  foreach v_sig in array v_touched_public_rpcs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'CRM V1 Unified Pool postcheck failed: missing RPC %', v_sig using errcode = '55000';
    end if;

    select p.proowner, p.prosecdef, p.proconfig, p.proacl, p.prosrc
      into v_rec
      from pg_catalog.pg_proc p
     where p.oid = v_oid;

    if v_can_set_owner and v_rec.proowner is distinct from v_target_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_target_owner);
      select p.proowner, p.prosecdef, p.proconfig, p.proacl, p.prosrc
        into v_rec
        from pg_catalog.pg_proc p
       where p.oid = v_oid;
    end if;

    if v_can_set_owner and v_rec.proowner is distinct from v_target_owner_oid then
      raise exception 'CRM V1 Unified Pool postcheck failed: owner mismatch on %', v_sig using errcode = '55000';
    end if;

    if not coalesce(v_rec.prosecdef, false)
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[]))) then
      raise exception 'CRM V1 Unified Pool postcheck failed: SECURITY DEFINER / search_path invalid on %', v_sig using errcode = '55000';
    end if;

    if v_sig like 'public.crm_list_care_cycles_v3(%'
       or v_sig like 'public.crm_list_care_cycles_v2(%'
       or v_sig like 'public.crm_list_care_cycles_v1(%' then
      if v_rec.prosrc not like '%crm_list_care_cycles_v4(%' then
        raise exception 'CRM V1 Unified Pool postcheck failed: % must delegate to crm_list_care_cycles_v4', v_sig using errcode = '55000';
      end if;
    elsif v_sig like 'public.crm_assign_or_claim_cycles_v2(%'
       or v_sig like 'public.crm_assign_or_claim_cycles_v1(%' then
      if v_rec.prosrc not like '%crm_assign_or_claim_cycles_v3(%' then
        raise exception 'CRM V1 Unified Pool postcheck failed: % must delegate to crm_assign_or_claim_cycles_v3', v_sig using errcode = '55000';
      end if;
    elsif v_sig like 'public.crm_get_today_workspace_v1(%' then
      if v_rec.prosrc not like '%''managed_project_appointments''%'
         or v_rec.prosrc not like '%''common_pool_queued''%'
         or v_rec.prosrc not like '%''stop_care_proposed_count''%' then
        raise exception 'CRM V1 Unified Pool postcheck failed: today workspace contract invalid' using errcode = '55000';
      end if;
    elsif v_sig = 'public.crm_reclaim_expired_priority_cycles_internal_v1(integer)' then
      if v_rec.prosrc not like '%stop_care_proposed_at = null%' then
        raise exception 'CRM V1 Unified Pool postcheck failed: priority reclaim must clear stop_care_proposed_*' using errcode = '55000';
      end if;
    end if;
  end loop;

  -- 5. Verify ALL 56 public crm_* RPCs have service_role EXECUTE ONLY
  for v_rec in
    select p.oid, p.oid::pg_catalog.regprocedure::text as sig, p.proowner, p.proacl
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname like 'crm\_%' escape '\'
       and p.proname not like 'crm\_\_internal\_%' escape '\'
     order by p.oid::pg_catalog.regprocedure::text asc
  loop
    if not pg_catalog.has_function_privilege('service_role', v_rec.oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_rec.oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_rec.oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_rec.oid, 'EXECUTE')
       or exists (
         select 1
           from pg_catalog.aclexplode(coalesce(v_rec.proacl, pg_catalog.acldefault('f', v_rec.proowner))) a
          where a.grantee = 0 and a.privilege_type = 'EXECUTE'
       ) then
      raise exception 'CRM V1 Unified Pool postcheck failed: public RPC ACL invalid on %', v_rec.sig using errcode = '55000';
    end if;
  end loop;

  -- 6. Verify ALL crm__internal_* functions: owner aligned, safe search_path, ZERO execute grants
  for v_rec in
    select p.oid, p.oid::pg_catalog.regprocedure::text as sig, p.proowner, p.prosecdef, p.proconfig, p.proacl
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname like 'crm\_\_internal\_%' escape '\'
     order by p.oid::pg_catalog.regprocedure::text asc
  loop
    if v_can_set_owner and v_rec.proowner is distinct from v_target_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_rec.sig, v_target_owner);
      select p.proowner, p.proacl
        into v_rec.proowner, v_rec.proacl
        from pg_catalog.pg_proc p
       where p.oid = v_rec.oid;
    end if;

    if v_can_set_owner and v_rec.proowner is distinct from v_target_owner_oid then
      raise exception 'CRM V1 Unified Pool postcheck failed: owner mismatch on internal %', v_rec.sig using errcode = '55000';
    end if;

    if v_rec.prosecdef
       and not (
         'search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[]))
         or 'search_path=pg_catalog' = any(coalesce(v_rec.proconfig, array[]::text[]))
       ) then
      raise exception 'CRM V1 Unified Pool postcheck failed: unsafe search_path on internal %', v_rec.sig using errcode = '55000';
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
      raise exception 'CRM V1 Unified Pool postcheck failed: internal function % has non-zero EXECUTE grant', v_rec.sig using errcode = '55000';
    end if;
  end loop;
end
$postcheck$;

commit;

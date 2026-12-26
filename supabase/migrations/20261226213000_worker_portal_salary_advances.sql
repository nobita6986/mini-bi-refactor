-- =============================================================================
-- Worker Portal Salary Advance History & Evidence Photo Preview
--
-- Scope:
--   1. `public.worker_portal_list_salary_advances(uuid, uuid, text, integer, integer)`
--      - Read-only, strictly scoped to verified worker episodes linked to the
--        authenticated active worker account via `worker_account_entry_links`
--        (`link_state = 'VERIFIED'`), `direct_entries` (non-deleted/non-voided),
--        `direct_entry_submissions` (`state = 'SUBMITTED'`), and matching
--        `worker_id` when linked to a root worker profile.
--      - Excludes `WITHDRAWN` requests and NEVER exposes internal notes,
--        messages, internal user IDs/names, CCCD, portrait, or multi-worker
--        disbursement batch bills.
--      - Returns summary KPIs across ALL non-withdrawn requests for the worker,
--        distinct available months (`YYYY-MM` desc), pagination, and
--        active-cycle `evidence_photos` (`event_seq > latest retake`).
--   2. `public.worker_portal_get_salary_advance_evidence_preview_context(uuid, uuid, uuid, integer)`
--      - Verifies worker ownership, non-withdrawn request state, and active-cycle
--        evidence event matching `p_evidence_version`.
--      - Raises `'WORKER_NOT_FOUND'` (`errcode = 'P0002'`) for ANY missing or
--        non-owned request/version (zero IDOR oracle).
--      - Returns R2 metadata `{ storage_key, mime_type, size_bytes,
--        checksum_sha256, evidence_version, evidence_kind }`.
--   3. Both RPCs are `SECURITY DEFINER`, `set search_path = pg_catalog, public`,
--      and granted EXECUTE strictly to `service_role`.
-- =============================================================================

create or replace function public.worker_portal_list_salary_advances(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_month text default null,
  p_page integer default 1,
  p_page_size integer default 25
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_wa public.worker_accounts%rowtype;
  v_month text := null;
  v_page integer := coalesce(p_page, 1);
  v_page_size integer := coalesce(p_page_size, 25);
  v_current_month_vn text := pg_catalog.to_char(now() at time zone 'Asia/Ho_Chi_Minh', 'YYYY-MM');
  v_summary jsonb;
  v_available_months jsonb := '[]'::jsonb;
  v_total integer := 0;
  v_items jsonb := '[]'::jsonb;
begin
  v_wa := public.worker_account__internal_assert_worker_session(p_auth_subject, p_app_user_id);

  if p_month is not null then
    v_month := pg_catalog.btrim(p_month);
    if v_month = '' or pg_catalog.upper(v_month) = 'ALL' then
      v_month := null;
    elsif v_month !~ '^\d{4}-(0[1-9]|1[0-2])$' then
      raise exception 'WORKER_INVALID' using errcode = '22023';
    end if;
  end if;

  if v_page < 1 or v_page > 1000 then
    raise exception 'WORKER_PAGE_INVALID' using errcode = '22023';
  end if;

  if v_page_size < 1 or v_page_size > 100 then
    raise exception 'WORKER_PAGE_SIZE_INVALID' using errcode = '22023';
  end if;

  with scoped as (
    select
      r.request_id,
      r.worker_entry_id,
      e.employee_code,
      r.project_id,
      coalesce(pr.display_name, r.project_id) as project_name,
      r.requested_amount_vnd,
      coalesce(r.payment_method, 'CASH') as payment_method,
      r.request_state,
      r.evidence_review_state,
      (
        r.disbursed_at is not null
        or (r.request_state = 'APPROVED' and r.evidence_review_state = 'REVIEWED')
      ) as is_disbursed,
      r.disbursed_at,
      r.decided_at,
      r.created_at,
      pg_catalog.to_char(
        coalesce(r.disbursed_at, r.evidence_reviewed_at, r.decided_at, r.created_at)
          at time zone 'Asia/Ho_Chi_Minh',
        'YYYY-MM-DD'
      ) as effective_date
    from public.salary_advance_requests r
    join public.direct_entries e
      on e.entry_id = r.worker_entry_id
     and e.deleted_at is null
     and e.voided_at is null
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
     and s.state = 'SUBMITTED'
    join public.direct_entry_projects pr
      on pr.project_id = r.project_id
    where r.request_state <> 'WITHDRAWN'
      and (v_wa.worker_id is null or e.worker_id = v_wa.worker_id)
      and exists (
        select 1
          from public.worker_account_entry_links l
         where l.worker_account_id = v_wa.worker_account_id
           and l.entry_id = r.worker_entry_id
           and l.link_state = 'VERIFIED'
      )
  ),
  with_month as (
    select
      sc.*,
      pg_catalog.left(sc.effective_date, 7) as effective_month
    from scoped sc
  )
  select
    pg_catalog.jsonb_build_object(
      'total_count', count(*)::integer,
      'approved_count', count(*) filter (where wm.request_state = 'APPROVED')::integer,
      'approved_amount_vnd', coalesce(
        sum(wm.requested_amount_vnd) filter (where wm.request_state = 'APPROVED'),
        0
      )::bigint::text,
      'disbursed_count', count(*) filter (where wm.is_disbursed)::integer,
      'disbursed_amount_vnd', coalesce(
        sum(wm.requested_amount_vnd) filter (where wm.is_disbursed),
        0
      )::bigint::text,
      'pending_count', count(*) filter (
        where wm.request_state in ('OPEN', 'NEEDS_INFO')
      )::integer,
      'this_month_amount_vnd', coalesce(
        sum(wm.requested_amount_vnd) filter (
          where wm.request_state in ('APPROVED', 'HANDLED_EXTERNALLY')
            and wm.effective_month = v_current_month_vn
        ),
        0
      )::bigint::text
    ),
    coalesce(
      (
        select pg_catalog.jsonb_agg(m.effective_month order by m.effective_month desc)
          from (
            select distinct wm2.effective_month
              from with_month wm2
          ) m
      ),
      '[]'::jsonb
    ),
    count(*) filter (where v_month is null or wm.effective_month = v_month)::integer
    into v_summary, v_available_months, v_total
    from with_month wm;

  with scoped as (
    select
      r.request_id,
      r.worker_entry_id,
      e.employee_code,
      r.project_id,
      coalesce(pr.display_name, r.project_id) as project_name,
      r.requested_amount_vnd,
      coalesce(r.payment_method, 'CASH') as payment_method,
      r.request_state,
      r.evidence_review_state,
      (
        r.disbursed_at is not null
        or (r.request_state = 'APPROVED' and r.evidence_review_state = 'REVIEWED')
      ) as is_disbursed,
      r.disbursed_at,
      r.decided_at,
      r.created_at,
      pg_catalog.to_char(
        coalesce(r.disbursed_at, r.evidence_reviewed_at, r.decided_at, r.created_at)
          at time zone 'Asia/Ho_Chi_Minh',
        'YYYY-MM-DD'
      ) as effective_date
    from public.salary_advance_requests r
    join public.direct_entries e
      on e.entry_id = r.worker_entry_id
     and e.deleted_at is null
     and e.voided_at is null
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
     and s.state = 'SUBMITTED'
    join public.direct_entry_projects pr
      on pr.project_id = r.project_id
    where r.request_state <> 'WITHDRAWN'
      and (v_wa.worker_id is null or e.worker_id = v_wa.worker_id)
      and exists (
        select 1
          from public.worker_account_entry_links l
         where l.worker_account_id = v_wa.worker_account_id
           and l.entry_id = r.worker_entry_id
           and l.link_state = 'VERIFIED'
      )
  ),
  paged as (
    select sc.*
      from scoped sc
     where v_month is null or pg_catalog.left(sc.effective_date, 7) = v_month
     order by sc.effective_date desc, sc.created_at desc, sc.request_id asc
     limit v_page_size
     offset (v_page - 1) * v_page_size
  )
  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'request_id', p.request_id,
        'voucher_code', 'UL-' || pg_catalog.upper(
          pg_catalog.left(pg_catalog.replace(p.request_id::text, '-', ''), 8)
        ),
        'worker_entry_id', p.worker_entry_id,
        'employee_code', p.employee_code,
        'project_id', p.project_id,
        'project_name', p.project_name,
        'requested_amount_vnd', p.requested_amount_vnd::bigint::text,
        'payment_method', p.payment_method,
        'request_state', p.request_state,
        'evidence_review_state', p.evidence_review_state,
        'is_disbursed', p.is_disbursed,
        'disbursed_at', case
          when p.disbursed_at is not null
            then pg_catalog.to_char(p.disbursed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
          else null
        end,
        'decided_at', case
          when p.decided_at is not null
            then pg_catalog.to_char(p.decided_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
          else null
        end,
        'created_at', pg_catalog.to_char(p.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'effective_date', p.effective_date,
        'evidence_photos', coalesce(
          (
            select pg_catalog.jsonb_agg(
              pg_catalog.jsonb_build_object(
                'version', ev.evidence_version,
                'evidence_kind', case
                  when p.payment_method = 'BANK_TRANSFER' then 'BANK_TRANSFER_RECEIPT'
                  else 'CASH_HANDOVER_PHOTO'
                end,
                'mime_type', ev.evidence_mime_type,
                'size_bytes', ev.evidence_size_bytes,
                'uploaded_at', pg_catalog.to_char(ev.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
                'preview_url', '/api/worker/salary-advances/' || p.request_id::text || '/evidence/' || ev.evidence_version::text || '/preview'
              )
              order by ev.evidence_version asc
            )
            from public.salary_advance_events ev
            where ev.request_id = p.request_id
              and ev.event_type = 'EVIDENCE_UPLOADED'
              and ev.evidence_storage_key is not null
              and ev.evidence_version is not null
              and ev.evidence_mime_type in ('image/jpeg', 'image/png')
              and ev.event_seq > coalesce(
                (
                  select max(ret.event_seq)
                    from public.salary_advance_events ret
                   where ret.request_id = p.request_id
                     and ret.event_type = 'EVIDENCE_RETAKE_REQUESTED'
                ),
                0
              )
          ),
          '[]'::jsonb
        )
      )
      order by p.effective_date desc, p.created_at desc, p.request_id asc
    ),
    '[]'::jsonb
  )
    into v_items
    from paged p;

  return pg_catalog.jsonb_build_object(
    'worker_account_id', v_wa.worker_account_id,
    'page', v_page,
    'page_size', v_page_size,
    'total', v_total,
    'month', v_month,
    'available_months', v_available_months,
    'summary', v_summary,
    'items', v_items
  );
end;
$function$;

revoke all on function public.worker_portal_list_salary_advances(uuid, uuid, text, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_list_salary_advances(uuid, uuid, text, integer, integer)
  to service_role;

create or replace function public.worker_portal_get_salary_advance_evidence_preview_context(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_request_id uuid,
  p_evidence_version integer
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_wa public.worker_accounts%rowtype;
  v_req record;
  v_retake_seq integer := 0;
  v_ev record;
begin
  v_wa := public.worker_account__internal_assert_worker_session(p_auth_subject, p_app_user_id);

  if p_request_id is null
     or p_evidence_version is null
     or p_evidence_version < 1
     or p_evidence_version > 1000000 then
    raise exception 'WORKER_INVALID' using errcode = '22023';
  end if;

  select
    r.request_id,
    coalesce(r.payment_method, 'CASH') as payment_method
    into v_req
    from public.salary_advance_requests r
    join public.direct_entries e
      on e.entry_id = r.worker_entry_id
     and e.deleted_at is null
     and e.voided_at is null
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
     and s.state = 'SUBMITTED'
   where r.request_id = p_request_id
     and r.request_state <> 'WITHDRAWN'
     and (v_wa.worker_id is null or e.worker_id = v_wa.worker_id)
     and exists (
       select 1
         from public.worker_account_entry_links l
        where l.worker_account_id = v_wa.worker_account_id
          and l.entry_id = r.worker_entry_id
          and l.link_state = 'VERIFIED'
     );

  if not found then
    raise exception 'WORKER_NOT_FOUND' using errcode = 'P0002';
  end if;

  select coalesce(max(ev.event_seq), 0)
    into v_retake_seq
    from public.salary_advance_events ev
   where ev.request_id = v_req.request_id
     and ev.event_type = 'EVIDENCE_RETAKE_REQUESTED';

  select
    ev.evidence_storage_key,
    ev.evidence_mime_type,
    ev.evidence_size_bytes,
    ev.evidence_checksum_sha256,
    ev.evidence_version
    into v_ev
    from public.salary_advance_events ev
   where ev.request_id = v_req.request_id
     and ev.event_type = 'EVIDENCE_UPLOADED'
     and ev.evidence_version = p_evidence_version
     and ev.evidence_storage_key is not null
     and ev.evidence_mime_type in ('image/jpeg', 'image/png')
     and ev.event_seq > v_retake_seq
   limit 1;

  if not found then
    raise exception 'WORKER_NOT_FOUND' using errcode = 'P0002';
  end if;

  return pg_catalog.jsonb_build_object(
    'storage_key', v_ev.evidence_storage_key,
    'mime_type', v_ev.evidence_mime_type,
    'size_bytes', v_ev.evidence_size_bytes,
    'checksum_sha256', v_ev.evidence_checksum_sha256,
    'evidence_version', v_ev.evidence_version,
    'evidence_kind', case
      when v_req.payment_method = 'BANK_TRANSFER' then 'BANK_TRANSFER_RECEIPT'
      else 'CASH_HANDOVER_PHOTO'
    end
  );
end;
$function$;

revoke all on function public.worker_portal_get_salary_advance_evidence_preview_context(uuid, uuid, uuid, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_get_salary_advance_evidence_preview_context(uuid, uuid, uuid, integer)
  to service_role;

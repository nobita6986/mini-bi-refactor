-- =============================================================================
-- Finance v2 UAT Fixes:
--   1. `has_entries` vs `uninitialized` exact partition in `vendor_finance_list_vendors`
--      (including shared-advance movements when `can_view_shared_advance = true`).
--   2. `p_group_by` ('partner' | 'project') support in `vendor_finance_export_vendors`.
--   3. `can_manage_partner_tax_type` authority flag + `vendor_finance_update_partner_tax_type`
--      RPC allowing Full Admin, `vendor_finance_record @ ALL`, and `CASH_HOLDER_RECORD_BEHALF`
--      to update Vendor/CTV `tax_type` without requiring recruitment catalog admin rights,
--      while keeping existing voucher `tax_type_snapshot` immutable.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. Extend Idempotency & Audit Action Check Constraints
-- -----------------------------------------------------------------------------
alter table public.vendor_finance_idempotency
  drop constraint if exists vendor_finance_idempotency_action_check;

alter table public.vendor_finance_idempotency
  add constraint vendor_finance_idempotency_action_check check (
    action in (
      'APPLY_OPENING_BATCH',
      'RECORD_ENTRY',
      'REVERSE_ENTRY',
      'CREATE_RECONCILIATION',
      'RESERVE_EVIDENCE',
      'ASSIGN_PROJECT_ACCOUNTANT',
      'END_PROJECT_ACCOUNTANT',
      'SET_PROJECT_VENDOR_LINK',
      'ASSIGN_GLOBAL_ROLE',
      'END_GLOBAL_ROLE',
      'CLASSIFY_SUBLEDGER_CONTRACT_TYPE',
      'FUND_SHARED_ADVANCE',
      'RECORD_VENDOR_REFUND',
      'APPLY_SHARED_ADVANCE_OFFSET',
      'RECORD_PAYMENT_WITH_OFFSET',
      'REVERSE_SHARED_ADVANCE_MOVEMENT',
      'CREATE_ACCOUNTING_PERIOD',
      'CLOSE_ACCOUNTING_PERIOD',
      'REOPEN_ACCOUNTING_PERIOD',
      'UPDATE_PARTNER_TAX_TYPE'
    )
  );

alter table public.vendor_finance_audit_events
  drop constraint if exists vendor_finance_audit_events_action_check;

alter table public.vendor_finance_audit_events
  add constraint vendor_finance_audit_events_action_check check (
    action in (
      'OPENING_BATCH_APPLIED',
      'ENTRY_RECORDED',
      'ENTRY_REVERSED',
      'RECONCILIATION_CREATED',
      'EVIDENCE_RESERVED',
      'EVIDENCE_FINALIZED',
      'EVIDENCE_READY',
      'EVIDENCE_FAILED',
      'EVIDENCE_EXPIRED',
      'EVIDENCE_CLEANED',
      'PROJECT_ACCOUNTANT_ASSIGNED',
      'PROJECT_ACCOUNTANT_ENDED',
      'PROJECT_VENDOR_LINK_UPDATED',
      'GLOBAL_ROLE_ASSIGNED',
      'GLOBAL_ROLE_ENDED',
      'SUBLEDGER_CONTRACT_TYPE_CLASSIFIED',
      'SHARED_ADVANCE_FUNDED',
      'VENDOR_REFUND_RECORDED',
      'SHARED_ADVANCE_OFFSET_APPLIED',
      'SHARED_ADVANCE_MOVEMENT_REVERSED',
      'ACCOUNTING_PERIOD_CREATED',
      'ACCOUNTING_PERIOD_CLOSED',
      'ACCOUNTING_PERIOD_REOPENED',
      'PARTNER_TAX_TYPE_UPDATED'
    )
  );

-- -----------------------------------------------------------------------------
-- 2. Authority Resolution: Emit `can_manage_partner_tax_type`
-- -----------------------------------------------------------------------------
create or replace function public.vendor_finance__internal_resolve_authority(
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
  v_today date;
  v_full_admin boolean := false;
  v_direct_record boolean := false;
  v_direct_view boolean := false;
  v_accounting_member boolean := false;
  v_group_global_role text := null;
  v_global_role text := null;
  v_visibility_scope text := 'NONE';
  v_record_scope text := 'NONE';
  v_reconcile_scope text := 'NONE';
  v_authority_source text := 'none';
  v_assigned_project_count integer := 0;
  v_can_view_shared_advance boolean := false;
  v_can_fund_vendor_advance boolean := false;
  v_can_record_vendor_refund boolean := false;
  v_can_apply_vendor_advance boolean := false;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
  v_today := public.direct_entry_authorization_date();

  v_full_admin := public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_admin', 'ALL', null)
    and public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'recruiter_master_manage', 'ALL', null)
    and public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'team_master_manage', 'ALL', null);

  v_direct_record := public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'vendor_finance_record', 'ALL', null);
  v_direct_view := public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'vendor_finance_view', 'ALL', null);

  v_accounting_member := public.org_department__internal_has_active_membership(
    p_app_user_id,
    'ACCOUNTING',
    v_today
  );

  v_group_global_role := public.direct_entry_authz__internal_group_vfin_global_role(p_app_user_id);
  v_global_role := v_group_global_role;

  if v_accounting_member then
    select count(*)::integer
      into v_assigned_project_count
      from public.vendor_finance_project_accountants pa
      join public.direct_entry_projects p
        on p.project_id = pa.project_id
       and p.active = true
     where pa.accountant_user_id = p_app_user_id
       and pa.valid_from <= v_today
       and (pa.valid_to is null or pa.valid_to > v_today)
       and (pa.valid_to is null or pa.valid_to > pa.valid_from);
  end if;

  if v_full_admin or v_direct_record or v_direct_view or v_global_role is not null then
    v_visibility_scope := 'ALL';
  elsif v_accounting_member then
    v_visibility_scope := 'PROJECT_SCOPED';
  else
    v_visibility_scope := 'NONE';
  end if;

  if v_full_admin or v_direct_record or v_global_role = 'CASH_HOLDER_RECORD_BEHALF' then
    v_record_scope := 'ALL';
  elsif v_accounting_member then
    v_record_scope := 'ASSIGNED_PROJECTS';
  else
    v_record_scope := 'NONE';
  end if;

  if v_full_admin
     or v_direct_record
     or v_global_role in ('CASH_HOLDER', 'CASH_HOLDER_RECORD_BEHALF', 'GLOBAL_RECONCILER') then
    v_reconcile_scope := 'ALL';
  elsif v_accounting_member then
    v_reconcile_scope := 'ASSIGNED_PROJECTS';
  else
    v_reconcile_scope := 'NONE';
  end if;

  if v_full_admin then
    v_authority_source := 'full_admin';
  elsif v_global_role = 'CASH_HOLDER_RECORD_BEHALF' then
    v_authority_source := 'cash_holder_record_behalf';
  elsif v_direct_record then
    v_authority_source := 'direct_grant_record';
  elsif v_global_role = 'CASH_HOLDER' then
    v_authority_source := 'cash_holder';
  elsif v_global_role = 'GLOBAL_RECONCILER' then
    v_authority_source := 'global_reconciler';
  elsif v_global_role = 'GLOBAL_VIEWER' or v_direct_view then
    v_authority_source := 'direct_grant_view';
  elsif v_accounting_member then
    v_authority_source := 'accounting_department';
  else
    v_authority_source := 'none';
  end if;

  v_can_view_shared_advance := coalesce(
    v_visibility_scope = 'ALL'
    or (v_visibility_scope = 'PROJECT_SCOPED' and v_assigned_project_count > 0),
    false
  );

  v_can_fund_vendor_advance := coalesce(
    v_full_admin
    or v_direct_record
    or v_global_role in ('CASH_HOLDER', 'CASH_HOLDER_RECORD_BEHALF'),
    false
  );
  v_can_record_vendor_refund := v_can_fund_vendor_advance;

  v_can_apply_vendor_advance := coalesce(
    v_record_scope = 'ALL'
    or (v_record_scope = 'ASSIGNED_PROJECTS' and v_assigned_project_count > 0),
    false
  );

  return pg_catalog.jsonb_build_object(
    'allowed', (v_visibility_scope <> 'NONE'),
    'authority_source', v_authority_source,
    'visibility_scope', v_visibility_scope,
    'record_scope', v_record_scope,
    'reconcile_scope', v_reconcile_scope,
    'global_role_code', v_global_role,
    'can_view', (v_visibility_scope <> 'NONE'),
    'can_record', (v_record_scope <> 'NONE'),
    'can_reconcile', (v_reconcile_scope <> 'NONE'),
    'can_manage_project_assignments', v_full_admin,
    'can_manage_periods', (v_visibility_scope = 'ALL' and v_record_scope = 'ALL'),
    'can_manage_partner_tax_type', (v_visibility_scope = 'ALL' and v_record_scope = 'ALL'),
    'can_view_shared_advance', v_can_view_shared_advance,
    'can_fund_vendor_advance', v_can_fund_vendor_advance,
    'can_record_vendor_refund', v_can_record_vendor_refund,
    'can_apply_vendor_advance', v_can_apply_vendor_advance,
    'active_assigned_project_count', v_assigned_project_count,
    'authorization_date', v_today::text
  );
end;
$function$;
revoke all on function public.vendor_finance__internal_resolve_authority(uuid, uuid)
  from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 3. Context Options RPC: Emit `can_manage_partner_tax_type`
-- -----------------------------------------------------------------------------
create or replace function public.vendor_finance_list_actor_context_options(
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
  v_auth jsonb;
  v_today date;
  v_vis text;
  v_projects jsonb;
  v_vendors jsonb;
  v_collaborators jsonb;
  v_partners jsonb;
  v_accountants jsonb;
  v_periods jsonb;
  v_has_legacy boolean := false;
begin
  v_auth := public.vendor_finance__internal_assert_authority(p_auth_subject, p_app_user_id, 'view');
  v_today := (v_auth->>'authorization_date')::date;
  v_vis := v_auth->>'visibility_scope';

  if v_vis = 'ALL' then
    select exists (
             select 1
               from public.vendor_finance_entries e
              where e.ledger_scope = 'LEGACY_UNALLOCATED'
             union all
             select 1
               from public.vendor_finance_reconciliations r
              where r.ledger_scope = 'LEGACY_UNALLOCATED'
           )
      into v_has_legacy;
  end if;

  with visible_project_ids as (
    select p.project_id
      from public.direct_entry_projects p
     where v_vis = 'ALL'
    union
    select pa.project_id
      from public.vendor_finance_project_accountants pa
     where v_vis = 'PROJECT_SCOPED'
       and pa.accountant_user_id = p_app_user_id
       and pa.valid_from <= v_today
       and (pa.valid_to is null or pa.valid_to > v_today)
       and (pa.valid_to is null or pa.valid_to > pa.valid_from)
       and public.org_department__internal_has_active_membership(pa.accountant_user_id, 'ACCOUNTING', v_today)
    union
    select distinct e.project_id
      from public.vendor_finance_entries e
     where v_vis = 'PROJECT_SCOPED'
       and e.ledger_scope = 'PROJECT_ACCOUNTANT'
       and e.responsible_accountant_user_id = p_app_user_id
       and e.project_id is not null
    union
    select distinct r.project_id
      from public.vendor_finance_reconciliations r
     where v_vis = 'PROJECT_SCOPED'
       and r.ledger_scope = 'PROJECT_ACCOUNTANT'
       and r.responsible_accountant_user_id = p_app_user_id
       and r.project_id is not null
  )
  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'project_id', p.project_id,
               'display_name', p.display_name,
               'active', p.active,
               'active_accountant_ref', case
                 when v_vis = 'ALL' or (act_info->>'accountant_user_id')::uuid is not distinct from p_app_user_id
                   then act_info->'accountant_user_id'
                 else 'null'::jsonb
               end,
               'active_accountant_display_name', case
                 when v_vis = 'ALL' or (act_info->>'accountant_user_id')::uuid is not distinct from p_app_user_id
                   then act_info->'accountant_display_name'
                 else 'null'::jsonb
               end,
               'has_active_accountant', (
                 coalesce((act_info->>'has_assignment')::boolean, false)
                 and coalesce((act_info->>'accountant_active')::boolean, false)
               ),
               'can_record_for_project', (
                 coalesce((act_info->>'has_assignment')::boolean, false)
                 and coalesce((act_info->>'accountant_active')::boolean, false)
                 and (
                   (v_auth->>'record_scope') = 'ALL'
                   or (
                     (v_auth->>'record_scope') = 'ASSIGNED_PROJECTS'
                     and (act_info->>'accountant_user_id')::uuid is not distinct from p_app_user_id
                   )
                 )
               ),
               'can_reconcile_for_project', (
                 (v_auth->>'reconcile_scope') = 'ALL'
                 or (
                   (v_auth->>'reconcile_scope') = 'ASSIGNED_PROJECTS'
                   and coalesce((act_info->>'has_assignment')::boolean, false)
                   and coalesce((act_info->>'accountant_active')::boolean, false)
                   and (act_info->>'accountant_user_id')::uuid is not distinct from p_app_user_id
                 )
               )
             )
             order by (not p.active) asc, pg_catalog.lower(p.display_name) asc, p.project_id asc
           ),
           '[]'::jsonb
         )
    into v_projects
    from visible_project_ids vp
    join public.direct_entry_projects p on p.project_id = vp.project_id
    cross join lateral (
      select public.vendor_finance__internal_resolve_active_project_accountant(p.project_id, v_today) as act_info
    ) ai;

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'vendor_id', v.vendor_id,
               'display_name', v.display_name,
               'active', v.active,
               'tax_type', v.tax_type
             )
             order by (not v.active) asc, pg_catalog.lower(v.display_name) asc, v.vendor_id asc
           ),
           '[]'::jsonb
         )
    into v_vendors
    from public.vendors v
   where v.vendor_id <> '__system_vendor__'
     and (
       v_vis = 'ALL'
       or (v.active = true and exists (
         select 1 from public.vendor_finance_project_accountants pa
         join public.direct_entry_projects p on p.project_id = pa.project_id and p.active = true
         where pa.accountant_user_id = p_app_user_id
           and pa.valid_from <= v_today
           and (pa.valid_to is null or pa.valid_to > v_today)
           and (pa.valid_to is null or pa.valid_to > pa.valid_from)
           and public.org_department__internal_has_active_membership(pa.accountant_user_id, 'ACCOUNTING', v_today)
       ))
       or exists (select 1 from public.vendor_finance_entries e where e.partner_kind = 'VENDOR' and e.vendor_id = v.vendor_id
         and e.ledger_scope = 'PROJECT_ACCOUNTANT' and e.responsible_accountant_user_id = p_app_user_id)
       or exists (select 1 from public.vendor_finance_reconciliations r where r.partner_kind = 'VENDOR' and r.vendor_id = v.vendor_id
         and r.ledger_scope = 'PROJECT_ACCOUNTANT' and r.responsible_accountant_user_id = p_app_user_id)
     );

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'collaborator_id', c.collaborator_id,
               'display_name', c.display_name,
               'active', c.active,
               'tax_type', c.tax_type
             )
             order by (not c.active) asc, pg_catalog.lower(c.display_name) asc, c.collaborator_id asc
           ),
           '[]'::jsonb
         )
    into v_collaborators
    from public.collaborators c
   where c.collaborator_id <> '__system_vendor__'
     and (
       v_vis = 'ALL'
       or (c.active = true and exists (
         select 1 from public.vendor_finance_project_accountants pa
         join public.direct_entry_projects p on p.project_id = pa.project_id and p.active = true
         where pa.accountant_user_id = p_app_user_id
           and pa.valid_from <= v_today
           and (pa.valid_to is null or pa.valid_to > v_today)
           and (pa.valid_to is null or pa.valid_to > pa.valid_from)
           and public.org_department__internal_has_active_membership(pa.accountant_user_id, 'ACCOUNTING', v_today)
       ))
       or exists (select 1 from public.vendor_finance_entries e where e.partner_kind = 'COLLABORATOR' and e.collaborator_id = c.collaborator_id
         and e.ledger_scope = 'PROJECT_ACCOUNTANT' and e.responsible_accountant_user_id = p_app_user_id)
       or exists (select 1 from public.vendor_finance_reconciliations r where r.partner_kind = 'COLLABORATOR' and r.collaborator_id = c.collaborator_id
         and r.ledger_scope = 'PROJECT_ACCOUNTANT' and r.responsible_accountant_user_id = p_app_user_id)
     );

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'partner_kind', pt.partner_kind,
               'partner_id', pt.partner_id,
               'display_name', pt.display_name,
               'active', pt.active,
               'tax_type', pt.tax_type
             )
             order by (not pt.active) asc, pt.partner_kind asc, pg_catalog.lower(pt.display_name) asc, pt.partner_id asc
           ),
           '[]'::jsonb
         )
    into v_partners
    from (
      select 'VENDOR'::text as partner_kind,
             v.vendor_id as partner_id,
             v.display_name,
             v.active,
             v.tax_type
        from public.vendors v
       where v.vendor_id <> '__system_vendor__'
         and (
           v_vis = 'ALL'
           or (v.active = true and exists (
             select 1 from public.vendor_finance_project_accountants pa
             join public.direct_entry_projects p on p.project_id = pa.project_id and p.active = true
             where pa.accountant_user_id = p_app_user_id
               and pa.valid_from <= v_today
               and (pa.valid_to is null or pa.valid_to > v_today)
               and (pa.valid_to is null or pa.valid_to > pa.valid_from)
               and public.org_department__internal_has_active_membership(pa.accountant_user_id, 'ACCOUNTING', v_today)
           ))
           or exists (select 1 from public.vendor_finance_entries e where e.partner_kind = 'VENDOR' and e.vendor_id = v.vendor_id
             and e.ledger_scope = 'PROJECT_ACCOUNTANT' and e.responsible_accountant_user_id = p_app_user_id)
           or exists (select 1 from public.vendor_finance_reconciliations r where r.partner_kind = 'VENDOR' and r.vendor_id = v.vendor_id
             and r.ledger_scope = 'PROJECT_ACCOUNTANT' and r.responsible_accountant_user_id = p_app_user_id)
         )
      union all
      select 'COLLABORATOR'::text as partner_kind,
             c.collaborator_id as partner_id,
             c.display_name,
             c.active,
             c.tax_type
        from public.collaborators c
       where c.collaborator_id <> '__system_vendor__'
         and (
           v_vis = 'ALL'
           or (c.active = true and exists (
             select 1 from public.vendor_finance_project_accountants pa
             join public.direct_entry_projects p on p.project_id = pa.project_id and p.active = true
             where pa.accountant_user_id = p_app_user_id
               and pa.valid_from <= v_today
               and (pa.valid_to is null or pa.valid_to > v_today)
               and (pa.valid_to is null or pa.valid_to > pa.valid_from)
               and public.org_department__internal_has_active_membership(pa.accountant_user_id, 'ACCOUNTING', v_today)
           ))
           or exists (select 1 from public.vendor_finance_entries e where e.partner_kind = 'COLLABORATOR' and e.collaborator_id = c.collaborator_id
             and e.ledger_scope = 'PROJECT_ACCOUNTANT' and e.responsible_accountant_user_id = p_app_user_id)
           or exists (select 1 from public.vendor_finance_reconciliations r where r.partner_kind = 'COLLABORATOR' and r.collaborator_id = c.collaborator_id
             and r.ledger_scope = 'PROJECT_ACCOUNTANT' and r.responsible_accountant_user_id = p_app_user_id)
         )
    ) pt;

  with visible_acct_ids as (
    select p_app_user_id as app_user_id
     where v_vis = 'PROJECT_SCOPED'
    union
    select distinct pa.accountant_user_id as app_user_id
      from public.vendor_finance_project_accountants pa
     where v_vis = 'ALL'
       and (pa.valid_to is null or pa.valid_to > pa.valid_from)
    union
    select distinct e.responsible_accountant_user_id as app_user_id
      from public.vendor_finance_entries e
     where v_vis = 'ALL'
       and e.ledger_scope = 'PROJECT_ACCOUNTANT'
       and e.responsible_accountant_user_id is not null
  )
  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'accountant_ref', va.app_user_id,
               'display_name', public.vendor_finance__internal_actor_display_name(va.app_user_id)
             )
             order by pg_catalog.lower(public.vendor_finance__internal_actor_display_name(va.app_user_id)), va.app_user_id
           ),
           '[]'::jsonb
         )
    into v_accountants
    from visible_acct_ids va;

  select coalesce(
           pg_catalog.jsonb_agg(
             public.vendor_finance__internal_period_projection(per, true)
             order by per.start_date desc, per.end_date desc
           ),
           '[]'::jsonb
         )
    into v_periods
    from public.finance_accounting_periods per;

  return pg_catalog.jsonb_build_object(
    'authorization_date', v_today::text,
    'allowed_actions', pg_catalog.jsonb_build_object(
      'visibility_scope', v_vis,
      'record_scope', v_auth->>'record_scope',
      'reconcile_scope', v_auth->>'reconcile_scope',
      'can_view', true,
      'can_record', coalesce((v_auth->>'can_record')::boolean, false),
      'can_reconcile', coalesce((v_auth->>'can_reconcile')::boolean, false),
      'can_manage_project_assignments', coalesce((v_auth->>'can_manage_project_assignments')::boolean, false),
      'can_manage_periods', coalesce((v_auth->>'can_manage_periods')::boolean, false),
      'can_manage_partner_tax_type', coalesce((v_auth->>'can_manage_partner_tax_type')::boolean, false),
      'can_view_shared_advance', coalesce((v_auth->>'can_view_shared_advance')::boolean, false),
      'can_fund_vendor_advance', coalesce((v_auth->>'can_fund_vendor_advance')::boolean, false),
      'can_record_vendor_refund', coalesce((v_auth->>'can_record_vendor_refund')::boolean, false),
      'can_apply_vendor_advance', coalesce((v_auth->>'can_apply_vendor_advance')::boolean, false)
    ),
    'has_legacy_unallocated', v_has_legacy,
    'projects', v_projects,
    'vendors', v_vendors,
    'collaborators', v_collaborators,
    'partners', v_partners,
    'accountants', v_accountants,
    'periods', v_periods
  );
end;
$function$;
revoke all on function public.vendor_finance_list_actor_context_options(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.vendor_finance_list_actor_context_options(uuid, uuid)
  to service_role;

-- -----------------------------------------------------------------------------
-- 4. List Vendors: Add `has_entries` Filter + `shared_advance_movement_count`
--    + Emit `can_manage_partner_tax_type` (15-arg signature unchanged)
-- -----------------------------------------------------------------------------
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
  p_overdue_only boolean default false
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
  active_entries as (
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
           e.due_date
      from public.vendor_finance_entries e
     where e.effective_date <= v_today
       and e.entry_type <> 'REVERSAL'
       and not exists (
         select 1
           from public.vendor_finance_entries rev
          where rev.reverses_entry_id = e.entry_id
            and rev.effective_date <= v_today
       )
       and exists (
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
               and cf.due_date < v_today
           ), 0::numeric) as overdue_payable_num,
           count(*) filter (
             where cf.remaining_payable_num > 0
               and cf.due_date is not null
               and cf.due_date < v_today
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
           coalesce(lat.balance_after_minor, 0)::bigint as current_balance_minor,
           coalesce(so.overdue_payable_num, 0::numeric) as overdue_payable_num,
           coalesce(so.overdue_entry_count, 0)::integer as overdue_entry_count,
           coalesce(stats.entry_count, 0)::integer as entry_count,
           coalesce(stats.has_opening_entry, false) as has_opening_entry,
           stats.last_effective_date,
           stats.last_entry_at,
           rec.last_reconciled_as_of_date
      from filtered_subledgers fs
      join filtered_catalog fc
        on fc.partner_kind = fs.partner_kind
       and fc.partner_id = fs.partner_id
      left join public.direct_entry_projects p on p.project_id = fs.project_id
      left join subledger_overdue so
        on so.partner_kind = fs.partner_kind
       and so.partner_id = fs.partner_id
       and so.ledger_scope = fs.ledger_scope
       and so.project_id is not distinct from fs.project_id
       and so.accountant_ref is not distinct from fs.accountant_ref
       and so.contract_type = fs.contract_type
      left join lateral (
        select e.balance_after_minor
          from public.vendor_finance_entries e
         where e.partner_kind = fs.partner_kind
           and coalesce(e.vendor_id, e.collaborator_id) = fs.partner_id
           and e.ledger_scope = fs.ledger_scope
           and e.project_id is not distinct from fs.project_id
           and e.responsible_accountant_user_id is not distinct from fs.accountant_ref
           and e.contract_type = fs.contract_type
         order by e.vendor_sequence desc
         limit 1
      ) lat on true
      left join lateral (
        select count(*)::integer as entry_count,
               coalesce(bool_or(e.entry_type in ('OPENING_PAYABLE', 'OPENING_ADVANCE')), false) as has_opening_entry,
               max(e.effective_date) as last_effective_date,
               max(e.created_at) as last_entry_at
          from public.vendor_finance_entries e
         where e.partner_kind = fs.partner_kind
           and coalesce(e.vendor_id, e.collaborator_id) = fs.partner_id
           and e.ledger_scope = fs.ledger_scope
           and e.project_id is not distinct from fs.project_id
           and e.responsible_accountant_user_id is not distinct from fs.accountant_ref
           and e.contract_type = fs.contract_type
      ) stats on true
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
           coalesce(agg.payable_total_num, 0::numeric) as payable_total_num,
           coalesce(agg.advance_total_num, 0::numeric) as advance_total_num,
           coalesce(agg.overdue_payable_num, 0::numeric) as overdue_payable_num,
           coalesce(agg.overdue_entry_count, 0)::integer as overdue_entry_count,
           case
             when v_can_view_shared then coalesce(sh.balance_after_minor, 0)::bigint
             else 0::bigint
           end as shared_advance_balance_minor,
           case
             when v_can_view_shared then coalesce(sh_cnt.movement_count, 0)::integer
             else 0::integer
           end as shared_advance_movement_count,
           coalesce(agg.single_balance_minor, 0)::bigint as single_balance_minor,
           coalesce(agg.entry_count, 0)::integer as entry_count,
           coalesce(agg.has_opening_entry, false) as has_opening_entry,
           agg.last_effective_date,
           agg.last_entry_at,
           agg.last_reconciled_as_of_date,
           coalesce(agg.sub_ledgers_json, '[]'::jsonb) as sub_ledgers_json
      from visible_partners vp
      left join lateral (
        select m.balance_after_minor
          from public.vendor_finance_shared_advance_movements m
         where v_can_view_shared
           and m.partner_kind = vp.partner_kind
           and coalesce(m.vendor_id, m.collaborator_id) = vp.partner_id
         order by m.vendor_advance_sequence desc
         limit 1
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
               coalesce(sum(sr.current_balance_minor::numeric) filter (where sr.current_balance_minor > 0), 0::numeric) as payable_total_num,
               coalesce(sum((-sr.current_balance_minor::numeric)) filter (where sr.current_balance_minor < 0), 0::numeric) as advance_total_num,
               coalesce(sum(sr.overdue_payable_num), 0::numeric) as overdue_payable_num,
               coalesce(sum(sr.overdue_entry_count), 0)::integer as overdue_entry_count,
               case when count(*) = 1 then max(sr.current_balance_minor) else 0::bigint end as single_balance_minor,
               coalesce(sum(sr.entry_count), 0)::integer as entry_count,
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
                   'current_balance_minor', sr.current_balance_minor::text,
                   'balance_direction', case
                     when sr.current_balance_minor > 0 then 'PAYABLE'
                     when sr.current_balance_minor < 0 then 'ADVANCE'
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
  company_summary as (
    select coalesce((
             select sum(sr.current_balance_minor::numeric)
               from subledger_rollups sr
              where sr.current_balance_minor > 0
           ), 0::numeric) as total_payable_num,
           coalesce((
             select sum((-sr.current_balance_minor::numeric))
               from subledger_rollups sr
              where sr.current_balance_minor < 0
           ), 0::numeric) as total_advance_num,
           coalesce(sum(pr.shared_advance_balance_minor::numeric), 0::numeric) as total_shared_advance_num,
           coalesce((
             select sum(sr.current_balance_minor::numeric)
               from subledger_rollups sr
           ), 0::numeric) as net_balance_num,
           coalesce((
             select sum(sr.overdue_payable_num)
               from subledger_rollups sr
           ), 0::numeric) as total_overdue_payable_num,
           coalesce((
             select sum(sr.overdue_entry_count)
               from subledger_rollups sr
           ), 0)::integer as total_overdue_entry_count,
           count(*) filter (where pr.payable_total_num > 0)::integer as vendors_with_payable_count,
           count(*) filter (where pr.advance_total_num > 0 or pr.shared_advance_balance_minor > 0)::integer as vendors_with_advance_count,
           count(*) filter (where pr.payable_total_num > 0 or pr.advance_total_num > 0 or pr.shared_advance_balance_minor > 0)::integer as vendors_with_nonzero_balance_count,
           count(*) filter (where pr.overdue_payable_num > 0)::integer as partners_with_overdue_count,
           count(*)::integer as total_partner_count,
           count(*) filter (where pr.partner_kind = 'VENDOR')::integer as vendor_count,
           count(*) filter (where pr.partner_kind = 'COLLABORATOR')::integer as collaborator_count,
           count(*) filter (where pr.entry_count = 0 and pr.shared_advance_movement_count = 0)::integer as uninitialized_vendor_count,
           (select count(*)::integer from subledger_rollups) as active_sub_ledger_count
      from partner_rollups pr
  ),
  non_project_rollup as (
    select coalesce((select sum(pr.shared_advance_balance_minor::numeric) from partner_rollups pr), 0::numeric) as shared_advance_total_num,
           (select count(*)::integer from partner_rollups pr where pr.shared_advance_balance_minor > 0) as shared_advance_partner_count,
           coalesce((select sum(sr.current_balance_minor::numeric) from subledger_rollups sr where sr.ledger_scope = 'LEGACY_UNALLOCATED' and sr.current_balance_minor > 0), 0::numeric) as legacy_payable_num,
           coalesce((select sum((-sr.current_balance_minor::numeric)) from subledger_rollups sr where sr.ledger_scope = 'LEGACY_UNALLOCATED' and sr.current_balance_minor < 0), 0::numeric) as legacy_advance_num,
           coalesce((select sum(sr.overdue_payable_num) from subledger_rollups sr where sr.ledger_scope = 'LEGACY_UNALLOCATED'), 0::numeric) as legacy_overdue_payable_num,
           coalesce((select sum(sr.entry_count) from subledger_rollups sr where sr.ledger_scope = 'LEGACY_UNALLOCATED'), 0)::integer as legacy_entry_count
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
  project_rollups as (
    select sr.project_id,
           max(sr.project_display_name) as project_display_name,
           bool_or(sr.project_active) as project_active,
           count(distinct (sr.partner_kind || '|' || sr.partner_id))::integer as partner_count,
           count(*)::integer as sub_ledger_count,
           coalesce(sum(sr.current_balance_minor::numeric) filter (where sr.current_balance_minor > 0), 0::numeric) as payable_total_num,
           coalesce(sum((-sr.current_balance_minor::numeric)) filter (where sr.current_balance_minor < 0), 0::numeric) as advance_total_num,
           coalesce(sum(sr.overdue_payable_num), 0::numeric) as overdue_payable_num,
           coalesce(sum(sr.overdue_entry_count), 0)::integer as overdue_entry_count,
           coalesce(sum(sr.entry_count), 0)::integer as entry_count,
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
               'current_balance_minor', sr.current_balance_minor::text,
               'balance_direction', case
                 when sr.current_balance_minor > 0 then 'PAYABLE'
                 when sr.current_balance_minor < 0 then 'ADVANCE'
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
               pg_catalog.abs(sr.current_balance_minor) desc,
               sr.partner_kind asc,
               pg_catalog.lower(sr.partner_display_name) asc,
               sr.partner_id asc,
               case sr.contract_type
                 when 'SEASONAL' then 1
                 when 'OFFICIAL' then 2
                 else 3
               end asc
           ) as sub_ledgers_json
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
  )
  select pg_catalog.jsonb_build_object(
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
                          'payable_total_minor', pg_catalog.trunc(page_row.payable_total_num, 0)::text,
                          'advance_total_minor', pg_catalog.trunc(page_row.advance_total_num, 0)::text,
                          'shared_advance_balance_minor', page_row.shared_advance_balance_minor::text,
                          'overdue_payable_minor', pg_catalog.trunc(page_row.overdue_payable_num, 0)::text,
                          'overdue_entry_count', page_row.overdue_entry_count,
                          'current_balance_minor', case
                            when page_row.sub_ledger_count = 1 then page_row.single_balance_minor::text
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
                          'payable_total_minor', pg_catalog.trunc(page_row.payable_total_num, 0)::text,
                          'advance_total_minor', pg_catalog.trunc(page_row.advance_total_num, 0)::text,
                          'overdue_payable_minor', pg_catalog.trunc(page_row.overdue_payable_num, 0)::text,
                          'overdue_entry_count', page_row.overdue_entry_count,
                          'entry_count', page_row.entry_count,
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
      'overdue_only', v_overdue_only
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
revoke all on function public.vendor_finance_list_vendors(uuid, uuid, text, text, text, text, uuid, text, text, integer, integer, text, text, text, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.vendor_finance_list_vendors(uuid, uuid, text, text, text, text, uuid, text, text, integer, integer, text, text, text, boolean)
  to service_role;

-- -----------------------------------------------------------------------------
-- 5. Export Vendors: Drop 12-arg Overload & Add 13-arg With `p_group_by`
-- -----------------------------------------------------------------------------
revoke all on function public.vendor_finance_export_vendors(uuid, uuid, text, text, text, text, uuid, text, text, text, text, boolean)
  from public, anon, authenticated, service_role;
drop function if exists public.vendor_finance_export_vendors(uuid, uuid, text, text, text, text, uuid, text, text, text, text, boolean);

create or replace function public.vendor_finance_export_vendors(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_search text default null,
  p_active_filter text default 'all',
  p_balance_filter text default 'all',
  p_project_id text default null,
  p_accountant_user_id uuid default null,
  p_ledger_scope text default 'all',
  p_contract_type text default 'all',
  p_partner_kind text default 'ALL',
  p_tax_type text default 'all',
  p_overdue_only boolean default false,
  p_group_by text default 'partner'
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_group_by text := pg_catalog.lower(nullif(pg_catalog.btrim(coalesce(p_group_by, 'partner')), ''));
  v_res jsonb;
  v_cap constant integer := 10000;
  v_total integer;
  v_vendors jsonb := '[]'::jsonb;
  v_projects jsonb := '[]'::jsonb;
begin
  if v_group_by is null or v_group_by not in ('partner', 'project') then
    raise exception 'VENDOR_FINANCE_QUERY_INVALID'
      using errcode = '22023';
  end if;

  v_res := public.vendor_finance_list_vendors(
    p_auth_subject,
    p_app_user_id,
    p_search,
    p_active_filter,
    p_balance_filter,
    p_project_id,
    p_accountant_user_id,
    p_ledger_scope,
    p_contract_type,
    1,
    100,
    p_partner_kind,
    p_tax_type,
    v_group_by,
    p_overdue_only
  );
  v_total := coalesce((v_res->>'total')::integer, 0);
  if v_total > v_cap then
    raise exception 'VENDOR_FINANCE_EXPORT_ROW_CAP_EXCEEDED'
      using errcode = 'P0001';
  end if;

  if v_group_by = 'partner' then
    with page_nums as (
      select page_num
        from pg_catalog.generate_series(1, greatest(1, ((v_total + 99) / 100))) as page_num
    ),
    page_payloads as (
      select pn.page_num,
             case
               when pn.page_num = 1 then v_res
               else public.vendor_finance_list_vendors(
                 p_auth_subject,
                 p_app_user_id,
                 p_search,
                 p_active_filter,
                 p_balance_filter,
                 p_project_id,
                 p_accountant_user_id,
                 p_ledger_scope,
                 p_contract_type,
                 pn.page_num,
                 100,
                 p_partner_kind,
                 p_tax_type,
                 v_group_by,
                 p_overdue_only
               )
             end as page_json
        from page_nums pn
    ),
    collected as (
      select pp.page_num,
             t.ord,
             t.item
        from page_payloads pp,
             lateral pg_catalog.jsonb_array_elements(pp.page_json->'vendors') with ordinality as t(item, ord)
    )
    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'partner_kind', c.item->>'partner_kind',
                 'partner_id', c.item->>'partner_id',
                 'vendor_id', c.item->>'vendor_id',
                 'display_name', c.item->>'display_name',
                 'tax_type', c.item->'tax_type',
                 'active', (c.item->>'active')::boolean,
                 'sub_ledger_count', (c.item->>'sub_ledger_count')::integer,
                 'payable_total_minor', c.item->>'payable_total_minor',
                 'advance_total_minor', c.item->>'advance_total_minor',
                 'shared_advance_balance_minor', c.item->>'shared_advance_balance_minor',
                 'overdue_payable_minor', c.item->>'overdue_payable_minor',
                 'overdue_entry_count', (c.item->>'overdue_entry_count')::integer,
                 'last_effective_date', c.item->'last_effective_date'
               )
               order by c.page_num asc, c.ord asc
             ),
             '[]'::jsonb
           )
      into v_vendors
      from collected c;
  else
    with page_nums as (
      select page_num
        from pg_catalog.generate_series(1, greatest(1, ((v_total + 99) / 100))) as page_num
    ),
    page_payloads as (
      select pn.page_num,
             case
               when pn.page_num = 1 then v_res
               else public.vendor_finance_list_vendors(
                 p_auth_subject,
                 p_app_user_id,
                 p_search,
                 p_active_filter,
                 p_balance_filter,
                 p_project_id,
                 p_accountant_user_id,
                 p_ledger_scope,
                 p_contract_type,
                 pn.page_num,
                 100,
                 p_partner_kind,
                 p_tax_type,
                 v_group_by,
                 p_overdue_only
               )
             end as page_json
        from page_nums pn
    ),
    collected as (
      select pp.page_num,
             t.ord,
             t.item
        from page_payloads pp,
             lateral pg_catalog.jsonb_array_elements(pp.page_json->'projects') with ordinality as t(item, ord)
    )
    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'project_id', c.item->>'project_id',
                 'project_display_name', c.item->>'project_display_name',
                 'project_active', (c.item->>'project_active')::boolean,
                 'partner_count', (c.item->>'partner_count')::integer,
                 'sub_ledger_count', (c.item->>'sub_ledger_count')::integer,
                 'payable_total_minor', c.item->>'payable_total_minor',
                 'advance_total_minor', c.item->>'advance_total_minor',
                 'overdue_payable_minor', c.item->>'overdue_payable_minor',
                 'overdue_entry_count', (c.item->>'overdue_entry_count')::integer,
                 'entry_count', (c.item->>'entry_count')::integer,
                 'last_effective_date', c.item->'last_effective_date'
               )
               order by c.page_num asc, c.ord asc
             ),
             '[]'::jsonb
           )
      into v_projects
      from collected c;
  end if;

  return pg_catalog.jsonb_build_object(
    'authorization_date', v_res->>'authorization_date',
    'filters', v_res->'filters',
    'group_by', v_group_by,
    'row_cap', v_cap,
    'total', v_total,
    'vendors', v_vendors,
    'projects', v_projects
  );
end;
$function$;
revoke all on function public.vendor_finance_export_vendors(uuid, uuid, text, text, text, text, uuid, text, text, text, text, boolean, text)
  from public, anon, authenticated, service_role;
grant execute on function public.vendor_finance_export_vendors(uuid, uuid, text, text, text, text, uuid, text, text, text, text, boolean, text)
  to service_role;

-- -----------------------------------------------------------------------------
-- 6. Get Vendor: Emit `can_manage_partner_tax_type` (9-arg signature unchanged)
-- -----------------------------------------------------------------------------
create or replace function public.vendor_finance_get_vendor(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_vendor_id text default null,
  p_project_id text default null,
  p_accountant_user_id uuid default null,
  p_ledger_scope text default null,
  p_contract_type text default null,
  p_partner_kind text default 'VENDOR',
  p_partner_id text default null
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
  v_record_scope text;
  v_can_view_shared boolean := false;
  v_partner_kind text := public.vendor_finance__internal_normalize_partner_kind(p_partner_kind, false);
  v_partner_id text := public.vendor_finance__internal_resolve_partner_id(p_partner_id, p_vendor_id);
  v_partner_display_name text;
  v_partner_active boolean := false;
  v_partner_tax_type text := null;
  v_shared_balance bigint := 0;
  v_shared_seq bigint := 0;
  v_shared_count integer := 0;
  v_sub_ledgers jsonb := '[]'::jsonb;
  v_sel jsonb := null;
  v_sel_scope text := null;
  v_sel_project_id text := null;
  v_sel_acct_id uuid := null;
  v_sel_contract_type text := null;
  v_sel_can_record boolean := false;
  v_sel_can_reconcile boolean := false;
  v_sel_project_active boolean := false;
  v_current_balance bigint := 0;
  v_latest_seq bigint := 0;
  v_entry_count integer := 0;
  v_has_opening boolean := false;
  v_sel_overdue_minor text := '0';
  v_sel_overdue_count integer := 0;
  v_total_overdue_minor text := '0';
  v_total_overdue_count integer := 0;
  v_totals jsonb;
  v_latest_rec jsonb := null;
  v_recent_recs jsonb := '[]'::jsonb;
  v_allowed_entry_types jsonb := '[]'::jsonb;
begin
  v_auth := public.vendor_finance__internal_assert_authority(p_auth_subject, p_app_user_id, 'view');
  v_today := (v_auth->>'authorization_date')::date;
  v_vis := v_auth->>'visibility_scope';
  v_record_scope := coalesce(v_auth->>'record_scope', 'NONE');
  v_can_view_shared := coalesce((v_auth->>'can_view_shared_advance')::boolean, false);

  if p_project_id is not null and p_project_id !~ '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$' then
    raise exception 'VENDOR_FINANCE_PROJECT_INVALID'
      using errcode = '22023';
  end if;

  if p_ledger_scope is not null and p_ledger_scope not in ('PROJECT_ACCOUNTANT', 'LEGACY_UNALLOCATED') then
    raise exception 'VENDOR_FINANCE_QUERY_INVALID'
      using errcode = '22023';
  end if;

  if p_contract_type is not null and p_contract_type not in ('SEASONAL', 'OFFICIAL', 'UNCLASSIFIED') then
    raise exception 'VENDOR_FINANCE_CONTRACT_TYPE_INVALID'
      using errcode = '22023';
  end if;

  if v_vis = 'PROJECT_SCOPED' and (
    p_ledger_scope = 'LEGACY_UNALLOCATED'
    or (p_accountant_user_id is not null and p_accountant_user_id <> p_app_user_id)
  ) then
    raise exception 'VENDOR_FINANCE_PROJECT_ACCESS_DENIED'
      using errcode = '42501';
  end if;

  if v_partner_kind = 'VENDOR' then
    select v.display_name, v.active, v.tax_type
      into v_partner_display_name, v_partner_active, v_partner_tax_type
      from public.vendors v
     where v.vendor_id = v_partner_id
       and v.vendor_id <> '__system_vendor__';
  else
    select c.display_name, c.active, c.tax_type
      into v_partner_display_name, v_partner_active, v_partner_tax_type
      from public.collaborators c
     where c.collaborator_id = v_partner_id
       and c.collaborator_id <> '__system_vendor__';
  end if;

  if not found then
    raise exception 'VENDOR_FINANCE_VENDOR_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  if v_can_view_shared then
    select coalesce(lat.balance_after_minor, 0)::bigint,
           coalesce(lat.vendor_advance_sequence, 0)::bigint,
           coalesce(cnt.cnt, 0)::integer
      into v_shared_balance, v_shared_seq, v_shared_count
      from (select 1) d
      left join lateral (
        select m.balance_after_minor, m.vendor_advance_sequence
          from public.vendor_finance_shared_advance_movements m
         where m.partner_kind = v_partner_kind
           and coalesce(m.vendor_id, m.collaborator_id) = v_partner_id
         order by m.vendor_advance_sequence desc
         limit 1
      ) lat on true
      left join lateral (
        select count(*)::integer as cnt
          from public.vendor_finance_shared_advance_movements m
         where m.partner_kind = v_partner_kind
           and coalesce(m.vendor_id, m.collaborator_id) = v_partner_id
      ) cnt on true;
  end if;

  with candidate_books as (
    select 'PROJECT_ACCOUNTANT'::text as ledger_scope,
           p.project_id,
           pa.accountant_user_id as accountant_ref,
           ct.contract_type
      from public.direct_entry_projects p
      join public.vendor_finance_project_accountants pa on pa.project_id = p.project_id
       and pa.valid_from <= v_today
       and (pa.valid_to is null or pa.valid_to > v_today)
       and (pa.valid_to is null or pa.valid_to > pa.valid_from)
       and public.org_department__internal_has_active_membership(pa.accountant_user_id, 'ACCOUNTING', v_today)
      cross join (values ('SEASONAL'::text), ('OFFICIAL'::text)) as ct(contract_type)
     where p.active = true
       and v_partner_active = true
       and (
         p_project_id is not null
         or p_accountant_user_id is not null
         or p_ledger_scope = 'PROJECT_ACCOUNTANT'
         or p_contract_type in ('SEASONAL', 'OFFICIAL')
         or v_vis = 'PROJECT_SCOPED'
       )
       and (p_project_id is null or p.project_id = p_project_id)
       and (p_accountant_user_id is null or pa.accountant_user_id = p_accountant_user_id)
       and (v_vis = 'ALL' or pa.accountant_user_id = p_app_user_id)
    union
    select distinct e.ledger_scope,
           e.project_id,
           e.responsible_accountant_user_id as accountant_ref,
           e.contract_type
      from public.vendor_finance_entries e
     where e.partner_kind = v_partner_kind
       and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id
       and (v_vis = 'ALL' or (e.ledger_scope = 'PROJECT_ACCOUNTANT' and e.responsible_accountant_user_id = p_app_user_id))
    union
    select distinct r.ledger_scope,
           r.project_id,
           r.responsible_accountant_user_id as accountant_ref,
           r.contract_type
      from public.vendor_finance_reconciliations r
     where r.partner_kind = v_partner_kind
       and coalesce(r.vendor_id, r.collaborator_id) = v_partner_id
       and (v_vis = 'ALL' or (r.ledger_scope = 'PROJECT_ACCOUNTANT' and r.responsible_accountant_user_id = p_app_user_id))
  ),
  active_entries as (
    select e.*
      from public.vendor_finance_entries e
     where e.partner_kind = v_partner_kind
       and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id
       and (v_vis = 'ALL' or (e.ledger_scope = 'PROJECT_ACCOUNTANT' and e.responsible_accountant_user_id = p_app_user_id))
       and e.effective_date <= v_today
       and e.entry_type <> 'REVERSAL'
       and not exists (
         select 1
           from public.vendor_finance_entries rev
          where rev.reverses_entry_id = e.entry_id
            and rev.effective_date <= v_today
       )
  ),
  subledger_reductions as (
    select ae.ledger_scope,
           ae.project_id,
           ae.responsible_accountant_user_id as accountant_ref,
           ae.contract_type,
           coalesce(sum(ae.amount_minor::numeric) filter (where ae.balance_delta_minor < 0), 0::numeric) as total_reduction_num
      from active_entries ae
     group by ae.ledger_scope, ae.project_id, ae.responsible_accountant_user_id, ae.contract_type
  ),
  charge_fifo as (
    select ae.ledger_scope,
           ae.project_id,
           ae.responsible_accountant_user_id as accountant_ref,
           ae.contract_type,
           ae.due_date,
           (
             ae.amount_minor::numeric - greatest(
               0::numeric,
               least(
                 ae.amount_minor::numeric,
                 coalesce(sr.total_reduction_num, 0::numeric) - (
                   sum(ae.amount_minor::numeric) over (
                     partition by ae.ledger_scope, ae.project_id, ae.responsible_accountant_user_id, ae.contract_type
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
       and sr.accountant_ref is not distinct from ae.responsible_accountant_user_id
       and sr.contract_type = ae.contract_type
     where ae.balance_delta_minor > 0
  ),
  subledger_overdue as (
    select cf.ledger_scope,
           cf.project_id,
           cf.accountant_ref,
           cf.contract_type,
           coalesce(sum(cf.remaining_payable_num) filter (
             where cf.remaining_payable_num > 0 and cf.due_date is not null and cf.due_date < v_today
           ), 0::numeric) as overdue_payable_num,
           count(*) filter (
             where cf.remaining_payable_num > 0 and cf.due_date is not null and cf.due_date < v_today
           )::integer as overdue_entry_count
      from charge_fifo cf
     group by cf.ledger_scope, cf.project_id, cf.accountant_ref, cf.contract_type
  ),
  enriched as (
    select cb.ledger_scope,
           cb.project_id,
           p.display_name as project_display_name,
           coalesce(p.active, false) as project_active,
           cb.accountant_ref,
           case
             when cb.accountant_ref is null then null
             else public.vendor_finance__internal_actor_display_name(cb.accountant_ref)
           end as accountant_display_name,
           cb.contract_type,
           (
             cb.ledger_scope = 'PROJECT_ACCOUNTANT'
             and exists (
               select 1
                 from public.vendor_finance_project_accountants pa
                where pa.project_id = cb.project_id
                  and pa.accountant_user_id = cb.accountant_ref
                  and pa.valid_from <= v_today
                  and (pa.valid_to is null or pa.valid_to > v_today)
                  and (pa.valid_to is null or pa.valid_to > pa.valid_from)
                  and public.org_department__internal_has_active_membership(pa.accountant_user_id, 'ACCOUNTING', v_today)
             )
           ) as is_active_assignment,
           coalesce(lat.balance_after_minor, 0)::bigint as current_balance_minor,
           coalesce(lat.vendor_sequence, 0)::bigint as latest_sequence,
           coalesce(cnt.entry_count, 0)::integer as entry_count,
           coalesce(cnt.has_opening, false) as has_opening_entry,
           coalesce(so.overdue_payable_num, 0::numeric) as overdue_payable_num,
           coalesce(so.overdue_entry_count, 0)::integer as overdue_entry_count
      from candidate_books cb
      left join public.direct_entry_projects p on p.project_id = cb.project_id
      left join subledger_overdue so
        on so.ledger_scope = cb.ledger_scope
       and so.project_id is not distinct from cb.project_id
       and so.accountant_ref is not distinct from cb.accountant_ref
       and so.contract_type = cb.contract_type
      left join lateral (
        select e.balance_after_minor, e.vendor_sequence
          from public.vendor_finance_entries e
         where e.partner_kind = v_partner_kind
           and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id
           and e.ledger_scope = cb.ledger_scope
           and e.project_id is not distinct from cb.project_id
           and e.responsible_accountant_user_id is not distinct from cb.accountant_ref
           and e.contract_type = cb.contract_type
         order by e.vendor_sequence desc
         limit 1
      ) lat on true
      left join lateral (
        select count(*)::integer as entry_count,
               coalesce(bool_or(e.entry_type in ('OPENING_PAYABLE', 'OPENING_ADVANCE')), false) as has_opening
          from public.vendor_finance_entries e
         where e.partner_kind = v_partner_kind
           and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id
           and e.ledger_scope = cb.ledger_scope
           and e.project_id is not distinct from cb.project_id
           and e.responsible_accountant_user_id is not distinct from cb.accountant_ref
           and e.contract_type = cb.contract_type
      ) cnt on true
  )
  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'partner_kind', v_partner_kind,
               'partner_id', v_partner_id,
               'ledger_scope', en.ledger_scope,
               'project_id', en.project_id,
               'project_display_name', en.project_display_name,
               'project_active', en.project_active,
               'accountant_ref', en.accountant_ref,
               'responsible_accountant_display_name', en.accountant_display_name,
               'contract_type', en.contract_type,
               'is_active_assignment', en.is_active_assignment,
               'current_balance_minor', en.current_balance_minor::text,
               'balance_direction', case
                 when en.current_balance_minor > 0 then 'PAYABLE'
                 when en.current_balance_minor < 0 then 'ADVANCE'
                 else 'BALANCED'
               end,
               'overdue_payable_minor', pg_catalog.trunc(en.overdue_payable_num, 0)::text,
               'overdue_entry_count', en.overdue_entry_count,
               'latest_sequence', en.latest_sequence,
               'entry_count', en.entry_count,
               'has_opening_entry', en.has_opening_entry,
               'eligible_for_opening', false,
               'can_record_entry', (
                 en.ledger_scope = 'PROJECT_ACCOUNTANT'
                 and en.contract_type in ('SEASONAL', 'OFFICIAL')
                 and en.is_active_assignment
                 and (en.entry_count > 0 or (v_partner_active and en.project_active))
                 and public.vendor_finance__internal_can_actor_write_subledger(
                   v_auth, p_app_user_id, 'record', en.ledger_scope, en.project_id, en.accountant_ref
                 )
               ),
               'can_apply_vendor_advance', (
                 en.ledger_scope = 'PROJECT_ACCOUNTANT'
                 and en.contract_type in ('SEASONAL', 'OFFICIAL')
                 and en.is_active_assignment
                 and en.current_balance_minor > 0
                 and coalesce((v_auth->>'can_apply_vendor_advance')::boolean, false)
                 and public.vendor_finance__internal_can_actor_write_subledger(
                   v_auth, p_app_user_id, 'record', en.ledger_scope, en.project_id, en.accountant_ref
                 )
               ),
               'can_reconcile', (
                 en.ledger_scope = 'PROJECT_ACCOUNTANT'
                 and (
                   en.entry_count > 0
                   or (en.contract_type in ('SEASONAL', 'OFFICIAL') and v_partner_active and en.project_active and en.is_active_assignment)
                   or exists (
                     select 1
                       from public.vendor_finance_reconciliations r
                      where r.partner_kind = v_partner_kind
                        and coalesce(r.vendor_id, r.collaborator_id) = v_partner_id
                        and r.ledger_scope = en.ledger_scope
                        and r.project_id is not distinct from en.project_id
                        and r.responsible_accountant_user_id is not distinct from en.accountant_ref
                        and r.contract_type = en.contract_type
                   )
                 )
                 and public.vendor_finance__internal_can_actor_write_subledger(
                   v_auth, p_app_user_id, 'reconcile', en.ledger_scope, en.project_id, en.accountant_ref
                 )
               ),
               'can_classify_contract_type', (
                 en.ledger_scope = 'PROJECT_ACCOUNTANT'
                 and en.contract_type = 'UNCLASSIFIED'
                 and en.entry_count > 0
                 and public.vendor_finance__internal_can_actor_write_subledger(
                   v_auth, p_app_user_id, 'record', en.ledger_scope, en.project_id, en.accountant_ref
                 )
                 and not exists (
                   select 1
                     from public.vendor_finance_subledger_classifications c
                    where c.partner_kind = v_partner_kind
                      and coalesce(c.vendor_id, c.collaborator_id) = v_partner_id
                      and c.project_id = en.project_id
                      and c.responsible_accountant_user_id = en.accountant_ref
                 )
               ),
               'classification', public.vendor_finance__internal_classification_projection(
                 v_partner_id,
                 en.project_id,
                 en.accountant_ref,
                 en.contract_type,
                 v_partner_kind
               )
             )
             order by
               (en.ledger_scope <> 'PROJECT_ACCOUNTANT') asc,
               (not en.is_active_assignment) asc,
               (en.entry_count = 0) asc,
               pg_catalog.lower(coalesce(en.project_display_name, '')) asc,
               coalesce(en.project_id, '') asc,
               pg_catalog.lower(coalesce(en.accountant_display_name, '')) asc,
               case en.contract_type
                 when 'SEASONAL' then 1
                 when 'OFFICIAL' then 2
                 else 3
               end asc
           ),
           '[]'::jsonb
         ),
         pg_catalog.trunc(coalesce(sum(en.overdue_payable_num), 0::numeric), 0)::text,
         coalesce(sum(en.overdue_entry_count), 0)::integer
    into v_sub_ledgers, v_total_overdue_minor, v_total_overdue_count
    from enriched en;

  if v_vis = 'PROJECT_SCOPED' and pg_catalog.jsonb_array_length(v_sub_ledgers) = 0 then
    raise exception 'VENDOR_FINANCE_PROJECT_ACCESS_DENIED'
      using errcode = '42501';
  end if;

  if p_ledger_scope is not null
     or p_project_id is not null
     or p_accountant_user_id is not null
     or p_contract_type is not null then
    select item
      into v_sel
      from pg_catalog.jsonb_array_elements(v_sub_ledgers) as item
     where (p_ledger_scope is null or (item->>'ledger_scope') = p_ledger_scope)
       and (p_project_id is null or (item->>'project_id') = p_project_id)
       and (
         p_accountant_user_id is null
         or nullif(item->>'accountant_ref', '')::uuid = p_accountant_user_id
       )
       and (p_contract_type is null or (item->>'contract_type') = p_contract_type)
     limit 1;

    if v_sel is null then
      if v_vis = 'PROJECT_SCOPED' then
        raise exception 'VENDOR_FINANCE_PROJECT_ACCESS_DENIED'
          using errcode = '42501';
      end if;
      raise exception 'VENDOR_FINANCE_SUBLEDGER_NOT_FOUND'
        using errcode = 'P0002';
    end if;
  elsif pg_catalog.jsonb_array_length(v_sub_ledgers) > 0 then
    v_sel := v_sub_ledgers->0;
  end if;

  if v_sel is not null then
    v_sel_scope := v_sel->>'ledger_scope';
    v_sel_project_id := v_sel->>'project_id';
    v_sel_acct_id := nullif(v_sel->>'accountant_ref', '')::uuid;
    v_sel_contract_type := v_sel->>'contract_type';
    v_sel_can_record := coalesce((v_sel->>'can_record_entry')::boolean, false);
    v_sel_can_reconcile := coalesce((v_sel->>'can_reconcile')::boolean, false);
    v_sel_project_active := coalesce((v_sel->>'project_active')::boolean, false);
    v_current_balance := (v_sel->>'current_balance_minor')::bigint;
    v_latest_seq := (v_sel->>'latest_sequence')::bigint;
    v_sel_overdue_minor := coalesce(v_sel->>'overdue_payable_minor', '0');
    v_sel_overdue_count := coalesce((v_sel->>'overdue_entry_count')::integer, 0);

    with entry_rows as (
      select e.*,
             exists (
               select 1
                 from public.vendor_finance_entries rev
                where rev.reverses_entry_id = e.entry_id
             ) as is_reversed
        from public.vendor_finance_entries e
       where e.partner_kind = v_partner_kind
         and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id
         and e.ledger_scope = v_sel_scope
         and e.project_id is not distinct from v_sel_project_id
         and e.responsible_accountant_user_id is not distinct from v_sel_acct_id
         and e.contract_type = v_sel_contract_type
    )
    select count(*)::integer,
           coalesce(bool_or(er.entry_type in ('OPENING_PAYABLE', 'OPENING_ADVANCE')), false),
           pg_catalog.jsonb_build_object(
             'opening_payable_minor', pg_catalog.trunc(coalesce(sum(er.amount_minor::numeric) filter (where er.entry_type = 'OPENING_PAYABLE' and not er.is_reversed), 0::numeric), 0)::text,
             'opening_advance_minor', pg_catalog.trunc(coalesce(sum(er.amount_minor::numeric) filter (where er.entry_type = 'OPENING_ADVANCE' and not er.is_reversed), 0::numeric), 0)::text,
             'debt_recorded_minor', pg_catalog.trunc(coalesce(sum(er.amount_minor::numeric) filter (where er.entry_type = 'DEBT_RECORDED' and not er.is_reversed), 0::numeric), 0)::text,
             'payroll_recorded_minor', pg_catalog.trunc(coalesce(sum(er.amount_minor::numeric) filter (where er.entry_type = 'PAYROLL_RECORDED' and not er.is_reversed), 0::numeric), 0)::text,
             'payment_recorded_minor', pg_catalog.trunc(coalesce(sum(er.amount_minor::numeric) filter (where er.entry_type = 'PAYMENT_RECORDED' and not er.is_reversed), 0::numeric), 0)::text,
             'advance_recorded_minor', pg_catalog.trunc(coalesce(sum(er.amount_minor::numeric) filter (where er.entry_type = 'ADVANCE_RECORDED' and not er.is_reversed), 0::numeric), 0)::text,
             'advance_offset_recorded_minor', pg_catalog.trunc(coalesce(sum(er.amount_minor::numeric) filter (where er.entry_type = 'ADVANCE_OFFSET_RECORDED' and not er.is_reversed), 0::numeric), 0)::text,
             'adjustment_increase_minor', pg_catalog.trunc(coalesce(sum(er.amount_minor::numeric) filter (where er.entry_type = 'ADJUSTMENT_INCREASE' and not er.is_reversed), 0::numeric), 0)::text,
             'adjustment_decrease_minor', pg_catalog.trunc(coalesce(sum(er.amount_minor::numeric) filter (where er.entry_type = 'ADJUSTMENT_DECREASE' and not er.is_reversed), 0::numeric), 0)::text,
             'reversed_entry_count', count(*) filter (where er.entry_type = 'REVERSAL')::integer
           )
      into v_entry_count, v_has_opening, v_totals
      from entry_rows er;

    select coalesce(
             pg_catalog.jsonb_agg(
               public.vendor_finance__internal_reconciliation_projection(page_rec.rec_row, v_auth)
               order by page_rec.as_of_date desc, page_rec.created_at desc, page_rec.reconciliation_id desc
             ),
             '[]'::jsonb
           )
      into v_recent_recs
      from (
        select r as rec_row, r.as_of_date, r.created_at, r.reconciliation_id
          from public.vendor_finance_reconciliations r
         where r.partner_kind = v_partner_kind
           and coalesce(r.vendor_id, r.collaborator_id) = v_partner_id
           and r.ledger_scope = v_sel_scope
           and r.project_id is not distinct from v_sel_project_id
           and r.responsible_accountant_user_id is not distinct from v_sel_acct_id
           and r.contract_type = v_sel_contract_type
         order by r.as_of_date desc, r.created_at desc, r.reconciliation_id desc
         limit 10
      ) page_rec;

    if pg_catalog.jsonb_array_length(v_recent_recs) > 0 then
      v_latest_rec := v_recent_recs->0;
    end if;

    if not v_sel_can_record then
      v_allowed_entry_types := '[]'::jsonb;
    elsif v_partner_active and v_sel_project_active then
      v_allowed_entry_types := '["DEBT_RECORDED","PAYROLL_RECORDED","PAYMENT_RECORDED","ADJUSTMENT_INCREASE","ADJUSTMENT_DECREASE"]'::jsonb;
    else
      v_allowed_entry_types := '["PAYMENT_RECORDED","ADJUSTMENT_INCREASE","ADJUSTMENT_DECREASE"]'::jsonb;
    end if;
  else
    v_totals := pg_catalog.jsonb_build_object(
      'opening_payable_minor', '0',
      'opening_advance_minor', '0',
      'debt_recorded_minor', '0',
      'payroll_recorded_minor', '0',
      'payment_recorded_minor', '0',
      'advance_recorded_minor', '0',
      'advance_offset_recorded_minor', '0',
      'adjustment_increase_minor', '0',
      'adjustment_decrease_minor', '0',
      'reversed_entry_count', 0
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'authorization_date', v_auth->>'authorization_date',
    'allowed_actions', pg_catalog.jsonb_build_object(
      'visibility_scope', v_vis,
      'can_view', true,
      'can_record', v_sel_can_record,
      'can_reconcile', v_sel_can_reconcile,
      'can_manage_project_assignments', coalesce((v_auth->>'can_manage_project_assignments')::boolean, false),
      'can_manage_periods', coalesce((v_auth->>'can_manage_periods')::boolean, false),
      'can_manage_partner_tax_type', coalesce((v_auth->>'can_manage_partner_tax_type')::boolean, false),
      'can_view_shared_advance', v_can_view_shared,
      'can_fund_vendor_advance', coalesce((v_auth->>'can_fund_vendor_advance')::boolean, false),
      'can_record_vendor_refund', coalesce((v_auth->>'can_record_vendor_refund')::boolean, false),
      'can_apply_vendor_advance', (
        v_sel_can_record
        and coalesce((v_auth->>'can_apply_vendor_advance')::boolean, false)
      ),
      'allowed_entry_types', v_allowed_entry_types
    ),
    'selected_sub_ledger', v_sel,
    'sub_ledgers', v_sub_ledgers,
    'partner', pg_catalog.jsonb_build_object(
      'partner_kind', v_partner_kind,
      'partner_id', v_partner_id,
      'display_name', v_partner_display_name,
      'active', v_partner_active,
      'tax_type', v_partner_tax_type
    ),
    'vendor', pg_catalog.jsonb_build_object(
      'partner_kind', v_partner_kind,
      'partner_id', v_partner_id,
      'vendor_id', v_partner_id,
      'display_name', v_partner_display_name,
      'active', v_partner_active,
      'tax_type', v_partner_tax_type,
      'shared_advance_balance_minor', v_shared_balance::text,
      'shared_advance_latest_sequence', v_shared_seq,
      'shared_advance_movement_count', v_shared_count,
      'current_balance_minor', v_current_balance::text,
      'balance_direction', case
        when v_current_balance > 0 then 'PAYABLE'
        when v_current_balance < 0 then 'ADVANCE'
        else 'BALANCED'
      end,
      'overdue_payable_minor', v_sel_overdue_minor,
      'overdue_entry_count', v_sel_overdue_count,
      'total_overdue_payable_minor', v_total_overdue_minor,
      'total_overdue_entry_count', v_total_overdue_count,
      'latest_sequence', v_latest_seq,
      'entry_count', coalesce(v_entry_count, 0),
      'has_opening_entry', coalesce(v_has_opening, false),
      'eligible_for_opening', false,
      'totals', v_totals,
      'latest_reconciliation', v_latest_rec,
      'recent_reconciliations', v_recent_recs
    )
  );
end;
$function$;
revoke all on function public.vendor_finance_get_vendor(uuid, uuid, text, text, uuid, text, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.vendor_finance_get_vendor(uuid, uuid, text, text, uuid, text, text, text, text)
  to service_role;

-- -----------------------------------------------------------------------------
-- 7. Update Partner Tax Type RPC (Finance-Scoped, Preserves Historical Snapshots)
-- -----------------------------------------------------------------------------
create or replace function public.vendor_finance_update_partner_tax_type(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_partner_kind text,
  p_partner_id text,
  p_tax_type text,
  p_reason text default null,
  p_idempotency_key uuid default null,
  p_request_fingerprint text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth jsonb;
  v_authority_source text;
  v_existing_idem public.vendor_finance_idempotency%rowtype;
  v_partner_kind text;
  v_partner_id text;
  v_tax_type text;
  v_reason text := null;
  v_partner jsonb;
  v_partner_name text;
  v_partner_active boolean;
  v_prev_tax_type text;
  v_changed boolean;
  v_base_payload jsonb;
begin
  v_auth := public.vendor_finance__internal_assert_authority(p_auth_subject, p_app_user_id, 'record');
  if not (
    coalesce(v_auth->>'visibility_scope', 'NONE') = 'ALL'
    and coalesce(v_auth->>'record_scope', 'NONE') = 'ALL'
  ) then
    raise exception 'VENDOR_FINANCE_ADMIN_DENIED'
      using errcode = '42501';
  end if;

  if p_idempotency_key is null
     or p_request_fingerprint is null
     or p_request_fingerprint !~ '^[0-9a-f]{64}$' then
    raise exception 'VENDOR_FINANCE_IDEMPOTENCY_INVALID'
      using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('vfin_idem:' || p_app_user_id::text || ':' || p_idempotency_key::text, 0)
  );

  select i.*
    into v_existing_idem
    from public.vendor_finance_idempotency i
   where i.actor_user_id = p_app_user_id
     and i.idempotency_key = p_idempotency_key;

  if found then
    if v_existing_idem.action <> 'UPDATE_PARTNER_TAX_TYPE'
       or v_existing_idem.request_fingerprint <> p_request_fingerprint then
      raise exception 'VENDOR_FINANCE_IDEMPOTENCY_CONFLICT'
        using errcode = '23505';
    end if;
    return v_existing_idem.result_payload || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  v_partner_kind := public.vendor_finance__internal_normalize_partner_kind(p_partner_kind, false);
  v_partner_id := public.vendor_finance__internal_resolve_partner_id(p_partner_id, null);
  v_tax_type := public.vendor_finance__internal_normalize_tax_type(p_tax_type);

  if p_reason is not null then
    v_reason := nullif(pg_catalog.btrim(p_reason), '');
    if v_reason is not null and (
      pg_catalog.length(v_reason) > 500
      or v_reason ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
    ) then
      raise exception 'VENDOR_FINANCE_REASON_INVALID'
        using errcode = '22023';
    end if;
  end if;

  -- Canonical Lock DAG: [4]+[5] actor -> [6] partner
  v_auth := public.vendor_finance__internal_lock_actor_and_assert_authority(
    p_auth_subject,
    p_app_user_id,
    'record',
    array[]::uuid[]
  );
  if not (
    coalesce(v_auth->>'visibility_scope', 'NONE') = 'ALL'
    and coalesce(v_auth->>'record_scope', 'NONE') = 'ALL'
  ) then
    raise exception 'VENDOR_FINANCE_ADMIN_DENIED'
      using errcode = '42501';
  end if;
  v_authority_source := v_auth->>'authority_source';

  v_partner := public.vendor_finance__internal_lock_partner(v_partner_kind, v_partner_id);
  v_partner_name := v_partner->>'display_name';
  v_partner_active := coalesce((v_partner->>'active')::boolean, false);
  v_prev_tax_type := v_partner->>'tax_type';
  v_changed := (v_prev_tax_type is distinct from v_tax_type);

  if v_changed then
    if v_partner_kind = 'VENDOR' then
      update public.vendors
         set tax_type = v_tax_type,
             version = version + 1
       where vendor_id = v_partner_id;
    else
      update public.collaborators
         set tax_type = v_tax_type,
             version = version + 1
       where collaborator_id = v_partner_id;
    end if;

    insert into public.vendor_finance_audit_events (
      partner_kind,
      vendor_id,
      collaborator_id,
      actor_user_id,
      authority_source,
      action,
      reason,
      metadata,
      idempotency_key
    ) values (
      v_partner_kind,
      case when v_partner_kind = 'VENDOR' then v_partner_id else null end,
      case when v_partner_kind = 'COLLABORATOR' then v_partner_id else null end,
      p_app_user_id,
      v_authority_source,
      'PARTNER_TAX_TYPE_UPDATED',
      v_reason,
      pg_catalog.jsonb_build_object(
        'partner_kind', v_partner_kind,
        'partner_id', v_partner_id,
        'previous_tax_type', v_prev_tax_type,
        'tax_type', v_tax_type
      ),
      p_idempotency_key
    );
  end if;

  v_base_payload := pg_catalog.jsonb_build_object(
    'authorization_date', v_auth->>'authorization_date',
    'partner_kind', v_partner_kind,
    'partner_id', v_partner_id,
    'vendor_id', v_partner_id,
    'display_name', v_partner_name,
    'active', v_partner_active,
    'previous_tax_type', v_prev_tax_type,
    'tax_type', v_tax_type,
    'changed', v_changed
  );

  insert into public.vendor_finance_idempotency (
    actor_user_id,
    idempotency_key,
    action,
    request_fingerprint,
    result_payload
  ) values (
    p_app_user_id,
    p_idempotency_key,
    'UPDATE_PARTNER_TAX_TYPE',
    p_request_fingerprint,
    v_base_payload
  );

  return v_base_payload || pg_catalog.jsonb_build_object('replayed', false);
end;
$function$;
revoke all on function public.vendor_finance_update_partner_tax_type(uuid, uuid, text, text, text, text, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.vendor_finance_update_partner_tax_type(uuid, uuid, text, text, text, text, uuid, text)
  to service_role;

commit;

-- =============================================================================
-- Vendor Finance: Include partner_accounts.username as optional `account_username`
-- in `public.vendor_finance_list_actor_context_options` so searchable partner
-- comboboxes can match login identifiers (e.g. `diep.vd`) alongside name & code.
-- =============================================================================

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
               'tax_type', v.tax_type,
               'account_username', pacc.username
             )
             order by (not v.active) asc, pg_catalog.lower(v.display_name) asc, v.vendor_id asc
           ),
           '[]'::jsonb
         )
    into v_vendors
    from public.vendors v
    left join public.partner_accounts pacc
      on pacc.partner_kind = 'VENDOR'
     and pacc.vendor_id = v.vendor_id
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
               'tax_type', c.tax_type,
               'account_username', pacc.username
             )
             order by (not c.active) asc, pg_catalog.lower(c.display_name) asc, c.collaborator_id asc
           ),
           '[]'::jsonb
         )
    into v_collaborators
    from public.collaborators c
    left join public.partner_accounts pacc
      on pacc.partner_kind = 'COLLABORATOR'
     and pacc.collaborator_id = c.collaborator_id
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
               'tax_type', pt.tax_type,
               'account_username', pt.account_username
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
             v.tax_type,
             pacc.username as account_username
        from public.vendors v
        left join public.partner_accounts pacc
          on pacc.partner_kind = 'VENDOR'
         and pacc.vendor_id = v.vendor_id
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
             c.tax_type,
             pacc.username as account_username
        from public.collaborators c
        left join public.partner_accounts pacc
          on pacc.partner_kind = 'COLLABORATOR'
         and pacc.collaborator_id = c.collaborator_id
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

-- Load account button states for the same authorized, paginated directory rows.
create function public.direct_entry_list_workers_with_account_state(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_scope text,
  p_project_id text,
  p_recruiter_id uuid,
  p_employment_status text,
  p_cursor text,
  p_page_size integer,
  p_search text,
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
  v_page jsonb;
  v_items jsonb;
begin
  v_page := public.direct_entry_list_workers(
    p_auth_subject, p_app_user_id, p_scope, p_project_id, p_recruiter_id,
    p_employment_status, p_cursor, p_page_size, p_search, p_first_work_date_from,
    p_first_work_date_to, p_provider_type, p_labor_type
  );

  begin
    perform public.direct_entry_assert_actor_external_account_provisioner(p_auth_subject, p_app_user_id);
  exception when insufficient_privilege then
    return v_page;
  end;

  select coalesce(pg_catalog.jsonb_agg(
    case when e.version is distinct from (r.item->>'entry_version')::integer then r.item
      else r.item || pg_catalog.jsonb_build_object(
        'worker_account_state', case
          when c.cccd is null then 'MISSING_CCCD'
          when a.account_state in ('ACTIVE', 'LOCKED') then 'EXISTS'
          else 'AVAILABLE'
        end
      )
    end
    order by r.ordinality
  ), '[]'::jsonb)
  into v_items
  from pg_catalog.jsonb_array_elements(v_page->'items') with ordinality as r(item, ordinality)
  left join public.direct_entries e
    on e.entry_id = (r.item->>'entry_id')::uuid
   and e.deleted_at is null and e.voided_at is null
  cross join lateral (
    select case when e.worker_details->'national_id'->>'state' = 'provided'
      then public.worker_account__internal_normalize_cccd(e.worker_details->'national_id'->>'value')
    end as cccd
  ) c
  left join public.worker_accounts a on a.cccd_normalized = c.cccd;

  return pg_catalog.jsonb_set(v_page, '{items}', v_items);
end;
$function$;

revoke all on function public.direct_entry_list_workers_with_account_state(
  uuid, uuid, text, text, uuid, text, text, integer, text, date, date, text, text
) from public, anon, authenticated, service_role;

grant execute on function public.direct_entry_list_workers_with_account_state(
  uuid, uuid, text, text, uuid, text, text, integer, text, date, date, text, text
) to service_role;

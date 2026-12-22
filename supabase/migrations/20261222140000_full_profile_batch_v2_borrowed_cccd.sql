-- PR #135 (Migration #377):
--   Allow Borrowed CCCD fields (`is_borrowed_id`, `borrowed_holder_full_name`,
--   `borrowed_holder_cccd`) in `public.direct_entry_create_full_profile_batch_v2_unscoped_h03`
--   so the Grid ("Nhập hàng loạt", `worker-profile/1.2`) passes rows with `is_borrowed_id = true`
--   through to `public.direct_entry_create_full_profile_batch` instead of rejecting with
--   400 `BATCH_INVALID`.

create or replace function public.direct_entry_create_full_profile_batch_v2_unscoped_h03(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_contract_version text,
  p_rows jsonb,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_row jsonb;
  v_rows jsonb := '[]'::jsonb;
  v_codes text[] := '{}';
  v_year integer;
  v_sequence integer;
  v_counter_year integer;
  v_provider_type text;
  v_recruiter_id uuid;
  v_membership_count integer;
  v_prior jsonb;
  v_hash text;
  v_inner_key text;
  v_result jsonb;
begin
  if p_contract_version is null
     or p_contract_version not in ('worker-profile/1.1', 'worker-profile/1.2') then
    raise exception 'CONTRACT_VERSION_UNSUPPORTED' using errcode = '22023';
  end if;
  if p_idempotency_key is null
     or p_idempotency_key !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     or jsonb_typeof(p_rows) <> 'array'
     or jsonb_array_length(p_rows) not between 1 and 100 then
    raise exception 'BATCH_INVALID' using errcode = '22023';
  end if;

  for v_row in select value from jsonb_array_elements(p_rows) loop
    if jsonb_typeof(v_row) <> 'object'
       or v_row - array[
         'project_id','first_work_date','provider_type','recruiter_id','labor_type','collaborator_id',
         'display_name','worker_details','general_note','payment','employment',
         'is_borrowed_id','borrowed_holder_full_name','borrowed_holder_cccd'
       ] <> '{}'::jsonb
       or ((v_row ? 'collaborator_id') and jsonb_typeof(v_row->'collaborator_id') not in ('string','null'))
       or v_row->>'provider_type' not in ('hrp','vendor')
       or coalesce(v_row->>'first_work_date','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       or coalesce(v_row->>'recruiter_id','') !~*
         '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
      raise exception 'BATCH_INVALID' using errcode = '22023';
    end if;
    begin
      v_year := substring(v_row->>'first_work_date' from 1 for 4)::integer;
      if to_char((v_row->>'first_work_date')::date, 'YYYY-MM-DD') <>
         v_row->>'first_work_date' then
        raise exception 'invalid date';
      end if;
    exception when others then
      raise exception 'PROFILE_DATE_INVALID' using errcode = '22023';
    end;
  end loop;

  -- P2.5-HF: same per-row project authority as the inner batch, evaluated before the
  -- idempotency record and before any employee-code counter is consumed.
  select count(*)::int into v_membership_count
    from jsonb_array_elements(p_rows) as e(value)
   where public.direct_entry_create_authority(
           p_auth_subject, p_app_user_id, e.value->>'project_id',
           (e.value->>'first_work_date')::date
         ) <> 'manager';

  v_hash := public.direct_entry_payload_hash(jsonb_build_object(
    'contract_version', p_contract_version, 'rows', p_rows
  ));
  perform pg_advisory_xact_lock(
    hashtextextended(p_app_user_id::text || ':' || p_idempotency_key, 0)
  );
  v_prior := public.direct_entry_idempotency_begin(
    p_app_user_id, 'full_profile_batch_create_v2', p_idempotency_key, v_hash
  );
  if v_prior is not null then
    return v_prior || jsonb_build_object('replayed', true);
  end if;

  v_inner_key :=
    substring(md5(p_idempotency_key || ':worker-profile/1.1') from 1 for 8) || '-' ||
    substring(md5(p_idempotency_key || ':worker-profile/1.1') from 9 for 4) || '-4' ||
    substring(md5(p_idempotency_key || ':worker-profile/1.1') from 14 for 3) || '-8' ||
    substring(md5(p_idempotency_key || ':worker-profile/1.1') from 18 for 3) || '-' ||
    substring(md5(p_idempotency_key || ':worker-profile/1.1') from 21 for 12);

  for v_row in select value from jsonb_array_elements(p_rows) loop
    v_year := substring(v_row->>'first_work_date' from 1 for 4)::integer;
    v_recruiter_id := (v_row->>'recruiter_id')::uuid;
    v_provider_type := v_row->>'provider_type';
    select count(*)::integer
      into v_membership_count
      from public.recruiter_provider_memberships m
     where m.recruiter_id = v_recruiter_id
       and m.provider_type = v_provider_type
       and public.direct_entry__internal_recruiter_provider_membership_effective(m.membership_id, public.direct_entry_authorization_date());
    if v_membership_count <> 1 then
      raise exception 'RECRUITER_MEMBERSHIP_INVALID' using errcode = '22023';
    end if;
    perform public.direct_entry_resolve_entry_collaborator_id(
      case when jsonb_typeof(v_row->'collaborator_id') = 'string' then v_row->>'collaborator_id' else null end,
      v_provider_type,
      true
    );

    insert into public.direct_entry_employee_code_counters (employee_year, last_sequence)
      values (v_year, 0)
      on conflict (employee_year) do nothing;
    update public.direct_entry_employee_code_counters
       set last_sequence = last_sequence + 1
     where employee_year = v_year
       and last_sequence < 999999
     returning last_sequence into v_sequence;
    if not found then
      raise exception 'EMPLOYEE_CODE_SEQUENCE_EXHAUSTED' using errcode = '22023';
    end if;
    v_counter_year := v_year;
    v_codes := array_append(v_codes,
      'hrp-' || v_counter_year::text || '-' || lpad(v_sequence::text, 6, '0'));
    v_rows := v_rows || jsonb_build_array(
      (v_row - 'provider_type') || jsonb_build_object('employee_code', v_codes[array_length(v_codes, 1)])
    );
  end loop;

  v_result := public.direct_entry_create_full_profile_batch(
    p_auth_subject,
    p_app_user_id,
    case when p_contract_version = 'worker-profile/1.2' then 'worker-profile/1.2' else 'worker-profile/1.0' end,
    v_rows,
    v_inner_key
  );
  v_result := v_result || jsonb_build_object(
    'employee_codes', to_jsonb(v_codes),
    'replayed', false
  );
  perform public.direct_entry_idempotency_finish(
    p_app_user_id, 'full_profile_batch_create_v2', p_idempotency_key, v_result
  );
  return v_result;
end;
$function$;

revoke all on function public.direct_entry_create_full_profile_batch_v2_unscoped_h03(uuid, uuid, text, jsonb, text)
  from public, anon, authenticated, service_role;

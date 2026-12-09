-- =============================================================================
-- CRM V1 Phase 2: Tags, SQL Phone Masking & Search Oracle Hardening,
-- Operational Helper RPCs, and Additive Analytics (append-only forward migration)
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Pure-SQL Internal Masking & Context Scrubbing Helpers (0 grants)
-- =============================================================================

create or replace function public.crm__internal_mask_phone(p_phone text)
returns text
language sql
immutable
set search_path = pg_catalog
as $function$
  select case
    when p_phone is null or pg_catalog.btrim(p_phone) = '' then null
    else pg_catalog.left(pg_catalog.btrim(p_phone), 2)
      || '****'
      || pg_catalog.right(pg_catalog.btrim(p_phone), 4)
  end;
$function$;

revoke all on function public.crm__internal_mask_phone(text)
  from public, anon, authenticated, service_role;

create or replace function public.crm__internal_scrub_phone_context(p_raw jsonb)
returns jsonb
language plpgsql
immutable
set search_path = pg_catalog
as $function$
declare
  v_kind text;
  v_out jsonb;
begin
  if p_raw is null then
    return null;
  end if;

  v_kind := pg_catalog.jsonb_typeof(p_raw);
  if v_kind = 'object' then
    select coalesce(
      pg_catalog.jsonb_object_agg(
        kv.key,
        public.crm__internal_scrub_phone_context(kv.value)
      ),
      '{}'::jsonb
    )
      into v_out
      from pg_catalog.jsonb_each(p_raw) as kv(key, value)
     where pg_catalog.lower(kv.key) not in (
       'phone',
       'applicant_phone',
       'phone_normalized',
       'handoff_phone',
       'handoff_phone_normalized',
       'sdt',
       'mobile',
       'tel',
       'contact_phone'
     );
    return v_out;
  elsif v_kind = 'array' then
    select coalesce(
      pg_catalog.jsonb_agg(
        public.crm__internal_scrub_phone_context(elem) order by ord
      ),
      '[]'::jsonb
    )
      into v_out
      from pg_catalog.jsonb_array_elements(p_raw) with ordinality as a(elem, ord);
    return v_out;
  end if;

  return p_raw;
end;
$function$;

revoke all on function public.crm__internal_scrub_phone_context(jsonb)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 2: CRM Tags Tables (FORCE RLS + ZERO Table Grants + Idempotent Seed)
-- =============================================================================

create table public.crm_tags (
  tag_id uuid primary key default gen_random_uuid(),
  code text not null unique
    constraint crm_tags_code_chk check (code ~ '^[A-Z0-9][A-Z0-9_]{0,63}$'),
  label text not null
    constraint crm_tags_label_chk check (
      label = pg_catalog.btrim(label)
      and pg_catalog.char_length(label) between 1 and 80
      and label !~ '[\x00-\x1F\x7F]'
    ),
  color_key text not null
    constraint crm_tags_color_key_chk check (
      color_key in ('sky', 'teal', 'blue', 'indigo', 'amber', 'emerald', 'orange', 'rose', 'violet', 'slate')
    ),
  stage_hint text null
    constraint crm_tags_stage_hint_chk check (
      stage_hint is null
      or stage_hint in ('NEW', 'CONTACTING', 'INTERVIEW_SCHEDULED', 'WAITING_INTAKE', 'CONVERTED', 'CLOSED_NO_CONVERT')
    ),
  sort_order integer not null default 100,
  is_system_seed boolean not null default false,
  active boolean not null default true,
  version integer not null default 1
    constraint crm_tags_version_chk check (version >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index crm_tags_active_sort_idx
  on public.crm_tags (active, sort_order asc, label asc, tag_id asc);

create trigger crm_tags_set_updated_at
  before update on public.crm_tags
  for each row execute function public.set_updated_at();

create table public.crm_care_cycle_tags (
  care_cycle_id uuid not null
    references public.crm_care_cycles(care_cycle_id) on delete cascade,
  tag_id uuid not null
    references public.crm_tags(tag_id) on delete cascade,
  tagged_by_app_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  tagged_at timestamptz not null default now(),
  primary key (care_cycle_id, tag_id)
);

create index crm_care_cycle_tags_tag_cycle_idx
  on public.crm_care_cycle_tags (tag_id, care_cycle_id);

alter table public.crm_tags enable row level security;
alter table public.crm_tags force row level security;
revoke all on table public.crm_tags from public, anon, authenticated, service_role;

alter table public.crm_care_cycle_tags enable row level security;
alter table public.crm_care_cycle_tags force row level security;
revoke all on table public.crm_care_cycle_tags from public, anon, authenticated, service_role;

insert into public.crm_tags (code, label, color_key, stage_hint, sort_order, is_system_seed)
values
  ('MOI_TIEP_NHAN', 'Mới tiếp nhận', 'sky', 'NEW', 10, true),
  ('MOI_GAP', 'Mới gặp', 'teal', 'NEW', 20, true),
  ('DA_TU_VAN', 'Đã tư vấn', 'blue', 'CONTACTING', 30, true),
  ('DANG_CAN_NHAC', 'Đang cân nhắc', 'indigo', 'CONTACTING', 40, true),
  ('CHUA_DONG_Y', 'Chưa đồng ý', 'orange', 'CONTACTING', 50, true),
  ('KHONG_NGHE_MAY', 'Không nghe máy', 'slate', 'CONTACTING', 60, true),
  ('CAN_KY_TUC_XA', 'Cần ký túc xá', 'violet', null, 70, true),
  ('DA_HEN', 'Đã hẹn', 'amber', 'INTERVIEW_SCHEDULED', 80, true),
  ('DA_DONG_Y_NHAN_VIEC', 'Đã đồng ý nhận việc', 'emerald', 'WAITING_INTAKE', 90, true),
  ('TU_CHOI_CO_VIEC_KHAC', 'Từ chối / Đã có việc khác', 'rose', 'CLOSED_NO_CONVERT', 100, true)
on conflict (code) do nothing;

-- =============================================================================
-- SECTION 3: Tag RPCs (service_role EXECUTE ONLY)
-- =============================================================================

create or replace function public.crm_list_tags_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_include_inactive boolean default false
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_items jsonb := '[]'::jsonb;
begin
  perform public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'ACCESS');

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'tag_id', t.tag_id,
        'code', t.code,
        'label', t.label,
        'color_key', t.color_key,
        'stage_hint', t.stage_hint,
        'sort_order', t.sort_order,
        'is_system_seed', t.is_system_seed,
        'active', t.active,
        'version', t.version,
        'created_at', public.crm__internal_iso_utc(t.created_at),
        'updated_at', public.crm__internal_iso_utc(t.updated_at)
      )
      order by t.sort_order asc, t.label asc, t.tag_id asc
    ),
    '[]'::jsonb
  )
    into v_items
    from public.crm_tags t
   where coalesce(p_include_inactive, false) or t.active = true;

  return pg_catalog.jsonb_build_object('items', v_items);
end;
$function$;

revoke all on function public.crm_list_tags_v1(uuid, uuid, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_list_tags_v1(uuid, uuid, boolean)
  to service_role;

create or replace function public.crm_upsert_tag_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_tag_id uuid default null,
  p_expected_version integer default null,
  p_code text default null,
  p_label text default null,
  p_color_key text default 'blue',
  p_stage_hint text default null,
  p_sort_order integer default 100,
  p_active boolean default true,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'UPSERT_TAG';
  v_code text := nullif(pg_catalog.upper(pg_catalog.btrim(p_code)), '');
  v_label text := nullif(pg_catalog.btrim(p_label), '');
  v_color_key text := nullif(pg_catalog.lower(pg_catalog.btrim(coalesce(p_color_key, 'blue'))), '');
  v_stage_hint text := nullif(pg_catalog.upper(pg_catalog.btrim(p_stage_hint)), '');
  v_sort_order integer := coalesce(p_sort_order, 100);
  v_active boolean := coalesce(p_active, true);
  v_hash text;
  v_replayed jsonb;
  v_existing public.crm_tags%rowtype;
  v_saved public.crm_tags%rowtype;
begin
  perform public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'MANAGE');

  if v_color_key is null
     or v_color_key not in ('sky', 'teal', 'blue', 'indigo', 'amber', 'emerald', 'orange', 'rose', 'violet', 'slate') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_stage_hint is not null
     and v_stage_hint not in ('NEW', 'CONTACTING', 'INTERVIEW_SCHEDULED', 'WAITING_INTAKE', 'CONVERTED', 'CLOSED_NO_CONVERT') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_label is not null and (
    v_label is null
    or pg_catalog.char_length(v_label) not between 1 and 80
    or v_label ~ '[\x00-\x1F\x7F]'
  ) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_code is not null and v_code !~ '^[A-Z0-9][A-Z0-9_]{0,63}$' then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_tag_id is null and (v_code is null or v_label is null) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_tag_id is not null and (p_expected_version is null or p_expected_version < 1) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'tag_id', p_tag_id,
      'expected_version', p_expected_version,
      'code', v_code,
      'label', v_label,
      'color_key', v_color_key,
      'stage_hint', v_stage_hint,
      'sort_order', v_sort_order,
      'active', v_active
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  if p_tag_id is null then
    if exists (select 1 from public.crm_tags t where t.code = v_code) then
      raise exception 'TAG_CODE_CONFLICT' using errcode = 'PT409';
    end if;

    insert into public.crm_tags (
      code, label, color_key, stage_hint, sort_order, is_system_seed, active
    ) values (
      v_code, v_label, v_color_key, v_stage_hint, v_sort_order, false, v_active
    ) returning * into v_saved;
  else
    select t.*
      into v_existing
      from public.crm_tags t
     where t.tag_id = p_tag_id
     for update;

    if not found then
      raise exception 'TAG_NOT_FOUND' using errcode = 'P0002';
    end if;
    if v_existing.version <> p_expected_version then
      raise exception 'VERSION_CONFLICT'
        using errcode = 'PT409',
              detail = pg_catalog.jsonb_build_object('current_version', v_existing.version)::text;
    end if;

    v_code := coalesce(v_code, v_existing.code);
    v_label := coalesce(v_label, v_existing.label);

    if v_existing.is_system_seed and v_code <> v_existing.code then
      raise exception 'SYSTEM_TAG_CODE_IMMUTABLE' using errcode = 'PT400';
    end if;
    if exists (select 1 from public.crm_tags t where t.code = v_code and t.tag_id <> p_tag_id) then
      raise exception 'TAG_CODE_CONFLICT' using errcode = 'PT409';
    end if;

    update public.crm_tags t
       set code = v_code,
           label = v_label,
           color_key = v_color_key,
           stage_hint = v_stage_hint,
           sort_order = v_sort_order,
           active = v_active,
           version = t.version + 1
     where t.tag_id = p_tag_id
     returning * into v_saved;
  end if;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'tag', pg_catalog.jsonb_build_object(
        'tag_id', v_saved.tag_id,
        'code', v_saved.code,
        'label', v_saved.label,
        'color_key', v_saved.color_key,
        'stage_hint', v_saved.stage_hint,
        'sort_order', v_saved.sort_order,
        'is_system_seed', v_saved.is_system_seed,
        'active', v_saved.active,
        'version', v_saved.version,
        'created_at', public.crm__internal_iso_utc(v_saved.created_at),
        'updated_at', public.crm__internal_iso_utc(v_saved.updated_at)
      )
    )
  );
end;
$function$;

revoke all on function public.crm_upsert_tag_v1(
  uuid, uuid, uuid, integer, text, text, text, text, integer, boolean, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_upsert_tag_v1(
  uuid, uuid, uuid, integer, text, text, text, text, integer, boolean, text
) to service_role;

create or replace function public.crm_set_care_cycle_tags_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_care_cycle_ids uuid[],
  p_tag_ids uuid[],
  p_mode text default 'SET',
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
  v_op text := 'SET_CARE_CYCLE_TAGS';
  v_mode text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_mode, 'SET')));
  v_cycle_ids uuid[] := coalesce(
    array(select distinct x from unnest(coalesce(p_care_cycle_ids, array[]::uuid[])) as x where x is not null order by 1 asc),
    array[]::uuid[]
  );
  v_tag_ids uuid[] := coalesce(
    array(select distinct x from unnest(coalesce(p_tag_ids, array[]::uuid[])) as x where x is not null order by 1 asc),
    array[]::uuid[]
  );
  v_cycle_count integer := coalesce(pg_catalog.array_length(v_cycle_ids, 1), 0);
  v_tag_count integer := coalesce(pg_catalog.array_length(v_tag_ids, 1), 0);
  v_valid_tag_count integer := 0;
  v_locked_count integer := 0;
  v_has_forbidden boolean := false;
  v_hash text;
  v_replayed jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  if v_mode not in ('SET', 'ADD', 'REMOVE') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_cycle_count < 1 or v_cycle_count > 200 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_mode in ('ADD', 'REMOVE') and v_tag_count < 1 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if v_tag_count > 0 then
    select pg_catalog.count(*)::integer
      into v_valid_tag_count
      from public.crm_tags t
     where t.tag_id = any(v_tag_ids)
       and (v_mode = 'REMOVE' or t.active = true);

    if v_valid_tag_count <> v_tag_count then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'care_cycle_ids', v_cycle_ids,
      'tag_ids', v_tag_ids,
      'mode', v_mode
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  with locked as (
    select c.care_cycle_id, c.queue_state, c.assigned_app_user_id
      from public.crm_care_cycles c
     where c.care_cycle_id = any(v_cycle_ids)
     order by c.care_cycle_id asc
       for update
  )
  select
    pg_catalog.count(*)::integer,
    coalesce(
      pg_catalog.bool_or(
        l.queue_state <> 'ASSIGNED'
        or l.assigned_app_user_id is distinct from p_app_user_id
      ),
      false
    )
    into v_locked_count, v_has_forbidden
    from locked l;

  if v_locked_count <> v_cycle_count then
    raise exception 'CARE_CYCLE_NOT_FOUND' using errcode = 'P0002';
  end if;

  if not v_can_manage and v_has_forbidden then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  if v_mode = 'SET' then
    delete from public.crm_care_cycle_tags ct
     where ct.care_cycle_id = any(v_cycle_ids)
       and (v_tag_count = 0 or not (ct.tag_id = any(v_tag_ids)));

    if v_tag_count > 0 then
      insert into public.crm_care_cycle_tags (care_cycle_id, tag_id, tagged_by_app_user_id)
      select cid, tid, p_app_user_id
        from unnest(v_cycle_ids) as cid
        cross join unnest(v_tag_ids) as tid
      on conflict (care_cycle_id, tag_id) do nothing;
    end if;
  elsif v_mode = 'ADD' then
    insert into public.crm_care_cycle_tags (care_cycle_id, tag_id, tagged_by_app_user_id)
    select cid, tid, p_app_user_id
      from unnest(v_cycle_ids) as cid
      cross join unnest(v_tag_ids) as tid
    on conflict (care_cycle_id, tag_id) do nothing;
  else
    delete from public.crm_care_cycle_tags ct
     where ct.care_cycle_id = any(v_cycle_ids)
       and ct.tag_id = any(v_tag_ids);
  end if;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'updated_count', v_cycle_count,
      'care_cycle_ids', pg_catalog.to_jsonb(v_cycle_ids)
    )
  );
end;
$function$;

revoke all on function public.crm_set_care_cycle_tags_v1(
  uuid, uuid, uuid[], uuid[], text, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_set_care_cycle_tags_v1(
  uuid, uuid, uuid[], uuid[], text, text
) to service_role;

-- =============================================================================
-- SECTION 4: Care Cycle List v2 / v1 & Detail Masking + Search Oracle Hardening
-- =============================================================================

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
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_can_manage boolean;
  v_can_self_claim boolean;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today_vn date := (v_now at time zone 'Asia/Ho_Chi_Minh')::date;
  v_queue_state text := nullif(pg_catalog.upper(pg_catalog.btrim(p_queue_state)), '');
  v_stage text := nullif(pg_catalog.upper(pg_catalog.btrim(p_stage)), '');
  v_source_channel text := nullif(pg_catalog.upper(pg_catalog.btrim(p_source_channel)), '');
  v_project_id text := nullif(pg_catalog.btrim(p_target_project_id), '');
  v_schedule_filter text := nullif(pg_catalog.upper(pg_catalog.btrim(p_schedule_filter)), '');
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
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);
  v_can_self_claim := coalesce((v_access->>'can_self_claim_queue')::boolean, false);

  if v_queue_state is not null and v_queue_state not in ('QUEUED', 'ASSIGNED', 'CLOSED') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_stage is not null and v_stage not in ('NEW', 'CONTACTING', 'INTERVIEW_SCHEDULED', 'WAITING_INTAKE', 'CONVERTED', 'CLOSED_NO_CONVERT') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_source_channel is not null and v_source_channel not in ('MANUAL', 'WEB_PORTAL', 'ZALO_OA', 'FACEBOOK', 'OFFBOARDING', 'OTHER') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_schedule_filter is not null and v_schedule_filter not in ('OVERDUE', 'TODAY', 'TOMORROW', 'NEXT_7_DAYS', 'SCHEDULED', 'UNSCHEDULED', 'UNWORKED') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_page < 1 or v_page_size not between 1 and 100 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  v_offset := (v_page::bigint - 1) * v_page_size::bigint;

  with filtered as (
    select
      c.care_cycle_id,
      c.contact_id,
      c.queue_state,
      c.stage,
      c.assigned_app_user_id,
      c.assigned_person_id,
      c.assigned_at,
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
      ct.worker_id
    from public.crm_care_cycles c
    join public.crm_contacts ct
      on ct.contact_id = c.contact_id
    where (
            v_can_manage
            or c.assigned_app_user_id = p_app_user_id
            or (c.queue_state = 'QUEUED' and v_can_self_claim)
          )
      and (v_queue_state is null or c.queue_state = v_queue_state)
      and (v_stage is null or c.stage = v_stage)
      and (v_source_channel is null or c.latest_source_channel = v_source_channel)
      and (p_assigned_app_user_id is null or c.assigned_app_user_id = p_assigned_app_user_id)
      and (v_project_id is null or c.target_project_id = v_project_id)
      and (p_target_industrial_park_id is null or c.target_industrial_park_id = p_target_industrial_park_id)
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
              order by f.has_new_inbound_touch desc,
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
              'worker_code', wp.worker_code,
              'queue_state', f.queue_state,
              'stage', f.stage,
              'assigned_app_user_id', f.assigned_app_user_id,
              'assigned_display_name', au.display_name,
              'assigned_person_id', f.assigned_person_id,
              'assigned_at', public.crm__internal_iso_utc(f.assigned_at),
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
          left join public.direct_entry_projects prj on prj.project_id = f.target_project_id
          left join public.industrial_parks ip on ip.industrial_park_id = f.target_industrial_park_id
          left join public.worker_profiles wp on wp.worker_id = f.worker_id
          order by f.has_new_inbound_touch desc,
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
    )
  );
end;
$function$;

revoke all on function public.crm_list_care_cycles_v2(
  uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer, uuid[], text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_list_care_cycles_v2(
  uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer, uuid[], text
) to service_role;

-- Update crm_list_care_cycles_v1 (exact 15 params) to inherit masking, oracle hardening, tags & worker_code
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
  select public.crm_list_care_cycles_v2(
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
    null::text
  );
$function$;

revoke all on function public.crm_list_care_cycles_v1(
  uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer
) from public, anon, authenticated, service_role;
grant execute on function public.crm_list_care_cycles_v1(
  uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer
) to service_role;

-- Update crm_get_care_cycle_detail_v1 (exact 3 params) with masking + tags + phone_masked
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
  v_can_self_claim boolean;
  v_mask_phone boolean;
  v_cycle public.crm_care_cycles%rowtype;
  v_contact public.crm_contacts%rowtype;
  v_tags jsonb := '[]'::jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);
  v_can_self_claim := coalesce((v_access->>'can_self_claim_queue')::boolean, false);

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

  if not v_can_manage
     and v_cycle.assigned_app_user_id is distinct from p_app_user_id
     and not (v_cycle.queue_state = 'QUEUED' and v_can_self_claim) then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  v_mask_phone := (not v_can_manage and v_cycle.queue_state = 'QUEUED');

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

-- =============================================================================
-- SECTION 5: 3 Operational Helper RPCs (service_role EXECUTE ONLY)
-- =============================================================================

-- 1. crm_check_phone_live_v1 (0 CCCD, 0 private notes)
create or replace function public.crm_check_phone_live_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_phone text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_phone text := public.crm__internal_normalize_phone(p_phone);
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_auth_date date := public.direct_entry_authorization_date();
  v_has_crm boolean := false;
  v_is_shared boolean := false;
  v_dnc boolean := false;
  v_open_cycle public.crm_care_cycles%rowtype;
  v_open_found boolean := false;
  v_prot_expires timestamptz := null;
  v_assigned_name text := null;
  v_existing_crm jsonb := null;
  v_former_worker jsonb := null;
begin
  perform public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');

  if v_phone is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  select
    pg_catalog.count(*) > 0,
    coalesce(pg_catalog.bool_or(cp.is_shared_phone), false),
    coalesce(pg_catalog.bool_or(ct.do_not_contact), false)
    into v_has_crm, v_is_shared, v_dnc
    from public.crm_contact_phones cp
    join public.crm_contacts ct on ct.contact_id = cp.contact_id
   where cp.phone_normalized = v_phone
     and cp.active = true;

  if v_has_crm then
    select c.*
      into v_open_cycle
      from public.crm_contact_phones cp
      join public.crm_care_cycles c on c.contact_id = cp.contact_id
     where cp.phone_normalized = v_phone
       and cp.active = true
       and c.queue_state in ('QUEUED', 'ASSIGNED')
     order by (c.queue_state = 'ASSIGNED') desc, c.created_at desc
     limit 1;

    v_open_found := found;
    if v_open_found and v_open_cycle.queue_state = 'ASSIGNED' then
      v_prot_expires := public.crm__internal_cycle_protection_expires_at(v_open_cycle.care_cycle_id);
      select u.display_name
        into v_assigned_name
        from public.direct_entry_app_users u
       where u.app_user_id = v_open_cycle.assigned_app_user_id;
    end if;

    v_existing_crm := pg_catalog.jsonb_build_object(
      'exists', true,
      'is_shared_phone', v_is_shared,
      'do_not_contact', v_dnc,
      'open_queue_state', case when v_open_found then v_open_cycle.queue_state else null end,
      'is_protected', (
        v_open_found
        and v_open_cycle.queue_state = 'ASSIGNED'
        and v_prot_expires is not null
        and v_prot_expires > v_now
      ),
      'assigned_display_name', v_assigned_name,
      'protection_expires_at', public.crm__internal_iso_utc(v_prot_expires)
    );
  end if;

  with matched_entries as materialized (
    select
      e.entry_id,
      e.project_id,
      e.first_work_date,
      e.intake_confirmation_status,
      e.transfer_activation_pending,
      public.crm__internal_resolve_root_worker_id(e.worker_id) as root_worker_id,
      coalesce(wp.display_name, e.worker_details->>'display_name') as display_name,
      wp.worker_code,
      coalesce(
        'w:' || public.crm__internal_resolve_root_worker_id(e.worker_id)::text,
        case
          when e.worker_details->'national_id'->>'state' = 'provided'
               and public.direct_entry_is_canonical_national_id(
                 public.direct_entry_canonical_national_id(e.worker_details->'national_id'->>'value')
               )
            then 'nid:' || public.direct_entry_canonical_national_id(e.worker_details->'national_id'->>'value')
          else 'e:' || e.entry_id::text
        end
      ) as person_key
    from public.direct_entries e
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
     and s.state = 'SUBMITTED'
    left join public.worker_profiles wp
      on wp.worker_id = public.crm__internal_resolve_root_worker_id(e.worker_id)
   where e.deleted_at is null
     and e.voided_at is null
     and (
       public.crm__internal_normalize_phone(wp.phone) = v_phone
       or (
         e.worker_details->'phone'->>'state' = 'provided'
         and public.crm__internal_normalize_phone(e.worker_details->'phone'->>'value') = v_phone
       )
     )
  ),
  non_superseded_events as materialized (
    select ev.event_id, ev.entry_id, ev.status, ev.effective_date, ev.version
      from public.direct_entry_employment_status_events ev
     where ev.entry_id in (select me.entry_id from matched_entries me)
       and ev.effective_date <= v_auth_date
       and not exists (
         select 1 from public.direct_entry_employment_status_events r
          where r.supersedes_event_id = ev.event_id
       )
  ),
  latest_entry_status as (
    select distinct on (nse.entry_id)
      nse.entry_id,
      nse.status as latest_status
    from non_superseded_events nse
    order by nse.entry_id, nse.effective_date desc, nse.version desc, nse.event_id desc
  ),
  latest_entry_off as (
    select distinct on (nse.entry_id)
      nse.entry_id,
      nse.effective_date as last_off_date
    from non_superseded_events nse
    where nse.status = 'OFF'
    order by nse.entry_id, nse.effective_date desc, nse.version desc, nse.event_id desc
  ),
  ep as (
    select
      me.*,
      les.latest_status,
      leo.last_off_date
    from matched_entries me
    left join latest_entry_status les on les.entry_id = me.entry_id
    left join latest_entry_off leo on leo.entry_id = me.entry_id
  ),
  person_pool as (
    select
      ep.person_key,
      (pg_catalog.array_agg(ep.root_worker_id order by ep.last_off_date desc nulls last, ep.first_work_date desc, ep.entry_id desc))[1] as worker_id,
      (pg_catalog.array_agg(ep.worker_code order by ep.last_off_date desc nulls last, ep.first_work_date desc, ep.entry_id desc))[1] as worker_code,
      (pg_catalog.array_agg(ep.display_name order by ep.last_off_date desc nulls last, ep.first_work_date desc, ep.entry_id desc))[1] as display_name,
      case
        when coalesce(pg_catalog.bool_or(ep.latest_status = 'ON'), false) then 'ON'
        when coalesce(pg_catalog.bool_or(ep.intake_confirmation_status = 'PENDING' or ep.transfer_activation_pending = true), false) then 'PENDING'
        when pg_catalog.max(ep.last_off_date) is not null then 'OFF'
        else 'UNKNOWN'
      end as current_status,
      (pg_catalog.array_agg(ep.project_id order by ep.last_off_date desc nulls last, ep.first_work_date desc, ep.entry_id desc))[1] as last_project_id,
      pg_catalog.max(ep.last_off_date) as last_off_date
    from ep
    group by ep.person_key
  )
  select pg_catalog.jsonb_build_object(
    'worker_id', pp.worker_id,
    'worker_code', pp.worker_code,
    'display_name', pp.display_name,
    'current_status', pp.current_status,
    'last_project_name', prj.display_name,
    'last_off_date', pp.last_off_date,
    'days_since_off', case
      when pp.last_off_date is not null then (v_auth_date - pp.last_off_date)::integer
      else null
    end
  )
    into v_former_worker
    from person_pool pp
    left join public.direct_entry_projects prj on prj.project_id = pp.last_project_id
   order by (pp.current_status = 'OFF') desc, pp.last_off_date desc nulls last, pp.worker_code asc nulls last
   limit 1;

  if v_former_worker is null then
    select pg_catalog.jsonb_build_object(
      'worker_id', wp.worker_id,
      'worker_code', wp.worker_code,
      'display_name', wp.display_name,
      'current_status', 'NO_ENTRIES',
      'last_project_name', null,
      'last_off_date', null,
      'days_since_off', null
    )
      into v_former_worker
      from public.worker_profiles wp
     where wp.merged_into_worker_id is null
       and public.crm__internal_normalize_phone(wp.phone) = v_phone
     order by wp.created_at desc, wp.worker_id asc
     limit 1;
  end if;

  return pg_catalog.jsonb_build_object(
    'phone_normalized', v_phone,
    'existing_crm', v_existing_crm,
    'former_worker', v_former_worker
  );
end;
$function$;

revoke all on function public.crm_check_phone_live_v1(uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_check_phone_live_v1(uuid, uuid, text)
  to service_role;

-- 2. crm_convert_tier1_by_cccd_v1
create or replace function public.crm_convert_tier1_by_cccd_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_care_cycle_id uuid,
  p_cccd text,
  p_display_name text,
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
  v_cccd text := public.worker_identity_normalize_cccd_12(p_cccd);
  v_display_name text := pg_catalog.regexp_replace(
    pg_catalog.btrim(normalize(coalesce(p_display_name, ''), NFC)),
    '\s+',
    ' ',
    'g'
  );
  v_gender text := nullif(pg_catalog.btrim(p_gender), '');
  v_phone text := null;
  v_address text := nullif(pg_catalog.btrim(p_address), '');
  v_project_id text := nullif(pg_catalog.btrim(p_target_project_id), '');
  v_note text := nullif(pg_catalog.btrim(p_note), '');
  v_cycle public.crm_care_cycles%rowtype;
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
  if v_cccd is null then
    raise exception 'WORKER_CCCD_12_INVALID' using errcode = '22023';
  end if;
  if coalesce(p_display_name, '') ~ '[\x00-\x1F\x7F]'
     or pg_catalog.char_length(v_display_name) not between 1 and 256 then
    raise exception 'WORKER_DISPLAY_NAME_INVALID' using errcode = '22023';
  end if;
  if p_phone is not null and pg_catalog.btrim(p_phone) <> '' then
    v_phone := public.crm__internal_normalize_phone(p_phone);
    if v_phone is null then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
  end if;
  if v_gender is not null and (pg_catalog.char_length(v_gender) > 32 or v_gender ~ '[\x00-\x1F\x7F]') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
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

  -- Serialize concurrent CCCD lookup/create on canonical worker_identity lock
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
  else
    begin
      v_created_profile := public.worker_identity_create_profile_guarded(
        p_identity_status => 'VERIFIED',
        p_display_name => v_display_name,
        p_national_id => v_cccd,
        p_national_id_kind => 'CCCD_12',
        p_date_of_birth => p_date_of_birth,
        p_gender => v_gender,
        p_phone => v_phone,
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
    p_target_project_id => v_project_id,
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

-- 3. crm_get_reference_catalogs_v1
create or replace function public.crm_get_reference_catalogs_v1(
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
  v_can_manage boolean;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_projects jsonb := '[]'::jsonb;
  v_parks jsonb := '[]'::jsonb;
  v_provinces jsonb := '[]'::jsonb;
  v_campaigns jsonb := '[]'::jsonb;
  v_tags jsonb := '[]'::jsonb;
  v_assignees jsonb := '[]'::jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'ACCESS');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'project_id', p.project_id,
        'display_name', p.display_name
      )
      order by p.display_name asc, p.project_id asc
    ),
    '[]'::jsonb
  )
    into v_projects
    from public.direct_entry_projects p
   where p.active = true;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'province_id', pr.province_id,
        'province_code', pr.province_code,
        'display_name', pr.display_name
      )
      order by pr.display_name asc, pr.province_code asc
    ),
    '[]'::jsonb
  )
    into v_provinces
    from public.administrative_provinces pr
   where pr.active = true;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'industrial_park_id', ip.industrial_park_id,
        'industrial_park_code', ip.industrial_park_code,
        'province_id', ip.province_id,
        'province_name', pr.display_name,
        'display_name', ip.display_name
      )
      order by ip.display_name asc, ip.industrial_park_code asc
    ),
    '[]'::jsonb
  )
    into v_parks
    from public.industrial_parks ip
    join public.administrative_provinces pr on pr.province_id = ip.province_id
   where ip.active = true;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'campaign_id', cm.campaign_id,
        'code', cm.code,
        'name', cm.name,
        'channel_hint', cm.channel_hint,
        'target_project_id', cm.target_project_id,
        'target_industrial_park_id', cm.target_industrial_park_id
      )
      order by pg_catalog.lower(cm.name) asc, cm.campaign_id asc
    ),
    '[]'::jsonb
  )
    into v_campaigns
    from public.crm_campaigns cm
   where cm.active = true;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'tag_id', t.tag_id,
        'code', t.code,
        'label', t.label,
        'color_key', t.color_key,
        'stage_hint', t.stage_hint,
        'sort_order', t.sort_order,
        'is_system_seed', t.is_system_seed,
        'active', t.active
      )
      order by t.sort_order asc, t.label asc, t.tag_id asc
    ),
    '[]'::jsonb
  )
    into v_tags
    from public.crm_tags t
   where t.active = true;

  if v_can_manage then
    select coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'app_user_id', r.app_user_id,
          'display_name', r.display_name,
          'roles', pg_catalog.to_jsonb(r.roles)
        )
        order by r.display_name asc, r.app_user_id asc
      ),
      '[]'::jsonb
    )
      into v_assignees
      from (
        select
          u.app_user_id,
          u.display_name,
          pg_catalog.array_agg(distinct mr.role_code order by mr.role_code asc) as roles
        from public.direct_entry_app_users u
        join public.authz_user_group_members m
          on m.app_user_id = u.app_user_id
         and m.ended_at is null
         and m.started_at <= v_now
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
         and mr.role_code in ('CRM_AGENT', 'CRM_MANAGER', 'CRM_ADMIN')
         and mr.ended_at is null
         and mr.started_at <= v_now
       where u.enabled = true
         and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
       group by u.app_user_id, u.display_name
      ) r;
  end if;

  return pg_catalog.jsonb_build_object(
    'projects', v_projects,
    'industrial_parks', v_parks,
    'provinces', v_provinces,
    'active_campaigns', v_campaigns,
    'tags', v_tags,
    'crm_assignees', v_assignees
  );
end;
$function$;

revoke all on function public.crm_get_reference_catalogs_v1(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_get_reference_catalogs_v1(uuid, uuid)
  to service_role;

-- =============================================================================
-- SECTION 6: Additive Update to crm_get_analytics_summary_v1 (0-PII)
-- =============================================================================

create or replace function public.crm_get_analytics_summary_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_date_from date default null,
  p_date_to date default null,
  p_source_channel text default null,
  p_campaign_id uuid default null,
  p_project_id text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today_vn date := public.direct_entry_authorization_date();
  v_date_to date := coalesce(p_date_to, v_today_vn);
  v_date_from date := coalesce(p_date_from, v_date_to - 29);
  v_channel text := nullif(pg_catalog.upper(pg_catalog.btrim(p_source_channel)), '');
  v_project_id text := nullif(pg_catalog.btrim(p_project_id), '');
  v_funnel jsonb;
  v_by_channel jsonb := '[]'::jsonb;
  v_by_campaign jsonb := '[]'::jsonb;
  v_by_staff jsonb := '[]'::jsonb;
  v_by_project jsonb := '[]'::jsonb;
  v_by_tag jsonb := '[]'::jsonb;
begin
  perform public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'BOD_ANALYTICS');

  if v_date_from > v_date_to then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_channel is not null and v_channel not in ('MANUAL', 'WEB_PORTAL', 'ZALO_OA', 'FACEBOOK', 'OFFBOARDING', 'OTHER') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  with scoped_cycles as materialized (
    select
      c.care_cycle_id,
      c.queue_state,
      c.stage,
      c.assigned_app_user_id,
      c.first_attempt_at,
      c.last_meaningful_touch_at,
      c.next_action_due_at,
      c.latest_source_channel,
      c.target_project_id,
      coalesce(
        (
          select ls0.source_channel
            from public.crm_lead_sources ls0
           where ls0.care_cycle_id = c.care_cycle_id
           order by ls0.captured_at asc, ls0.lead_source_id asc
           limit 1
        ),
        c.latest_source_channel
      ) as origin_channel
    from public.crm_care_cycles c
    where (c.created_at at time zone 'Asia/Ho_Chi_Minh')::date between v_date_from and v_date_to
      and (v_channel is null or c.latest_source_channel = v_channel)
      and (v_project_id is null or c.target_project_id = v_project_id)
      and (
        p_campaign_id is null
        or exists (
          select 1 from public.crm_lead_sources ls
           where ls.care_cycle_id = c.care_cycle_id
             and ls.campaign_id = p_campaign_id
        )
      )
  ),
  confirmed_cycles as materialized (
    select distinct cv.care_cycle_id, cv.marketing_owner_app_user_id
      from public.crm_conversions cv
     where cv.status = 'CONFIRMED'
       and cv.care_cycle_id in (select sc.care_cycle_id from scoped_cycles sc)
  ),
  scoped_sources as materialized (
    select ls.lead_source_id, ls.care_cycle_id, ls.source_channel, ls.campaign_id
      from public.crm_lead_sources ls
     where ls.care_cycle_id in (select sc.care_cycle_id from scoped_cycles sc)
       and (v_channel is null or ls.source_channel = v_channel)
       and (p_campaign_id is null or ls.campaign_id = p_campaign_id)
  ),
  cycle_attempt_counts as materialized (
    select
      atp.care_cycle_id,
      pg_catalog.count(*)::integer as attempt_count
    from public.crm_contact_attempts atp
    where atp.care_cycle_id in (select sc.care_cycle_id from scoped_cycles sc)
    group by atp.care_cycle_id
  ),
  cycle_appt_counts as materialized (
    select
      a.care_cycle_id,
      pg_catalog.count(*)::integer as scheduled_count
    from public.crm_appointments a
    where a.care_cycle_id in (select sc.care_cycle_id from scoped_cycles sc)
      and a.status = 'SCHEDULED'
    group by a.care_cycle_id
  )
  select
    (
      select pg_catalog.jsonb_build_object(
        'total_cycles', pg_catalog.count(*)::integer,
        'queued_count', pg_catalog.count(*) filter (where sc.queue_state = 'QUEUED')::integer,
        'assigned_count', pg_catalog.count(*) filter (where sc.queue_state = 'ASSIGNED')::integer,
        'contacting_count', pg_catalog.count(*) filter (where sc.stage = 'CONTACTING')::integer,
        'interview_scheduled_count', pg_catalog.count(*) filter (where sc.stage = 'INTERVIEW_SCHEDULED')::integer,
        'waiting_intake_count', pg_catalog.count(*) filter (where sc.stage = 'WAITING_INTAKE')::integer,
        'converted_count', pg_catalog.count(*) filter (where sc.stage = 'CONVERTED' or cc.care_cycle_id is not null)::integer,
        'closed_no_convert_count', pg_catalog.count(*) filter (where sc.stage = 'CLOSED_NO_CONVERT')::integer,
        'pending_reconcile_count', (
          select pg_catalog.count(*)::integer
            from public.crm_conversions cv
           where cv.status = 'PENDING_RECONCILE'
             and cv.care_cycle_id in (select x.care_cycle_id from scoped_cycles x)
        ),
        'conversion_rate_pct', case
          when pg_catalog.count(*) = 0 then 0
          else pg_catalog.round(
            (pg_catalog.count(*) filter (where sc.stage = 'CONVERTED' or cc.care_cycle_id is not null))::numeric * 100.0
            / pg_catalog.count(*)::numeric,
            2
          )
        end,
        'first_contacted_count', pg_catalog.count(*) filter (where sc.first_attempt_at is not null)::integer,
        'total_attempts_count', coalesce(pg_catalog.sum(coalesce(cac.attempt_count, 0)), 0)::integer,
        'scheduled_appointments_count', coalesce(pg_catalog.sum(coalesce(cap.scheduled_count, 0)), 0)::integer,
        'overdue_open_count', pg_catalog.count(*) filter (
          where sc.queue_state = 'ASSIGNED'
            and sc.next_action_due_at is not null
            and sc.next_action_due_at < v_now
        )::integer,
        'converted_new_lead_count', pg_catalog.count(*) filter (
          where (sc.stage = 'CONVERTED' or cc.care_cycle_id is not null)
            and sc.origin_channel in ('MANUAL', 'WEB_PORTAL', 'ZALO_OA', 'FACEBOOK', 'OTHER')
        )::integer,
        'converted_recare_off_count', pg_catalog.count(*) filter (
          where (sc.stage = 'CONVERTED' or cc.care_cycle_id is not null)
            and sc.origin_channel = 'OFFBOARDING'
        )::integer
      )
      from scoped_cycles sc
      left join confirmed_cycles cc on cc.care_cycle_id = sc.care_cycle_id
      left join cycle_attempt_counts cac on cac.care_cycle_id = sc.care_cycle_id
      left join cycle_appt_counts cap on cap.care_cycle_id = sc.care_cycle_id
    ),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'source_channel', ch.source_channel,
          'lead_source_count', ch.lead_source_count,
          'cycle_count', ch.cycle_count,
          'converted_count', ch.converted_count,
          'conversion_rate_pct', case
            when ch.cycle_count = 0 then 0
            else pg_catalog.round(ch.converted_count::numeric * 100.0 / ch.cycle_count::numeric, 2)
          end
        )
        order by ch.cycle_count desc, ch.source_channel asc
      )
      from (
        select
          ss.source_channel,
          pg_catalog.count(ss.lead_source_id)::integer as lead_source_count,
          pg_catalog.count(distinct ss.care_cycle_id)::integer as cycle_count,
          pg_catalog.count(distinct cc.care_cycle_id)::integer as converted_count
        from scoped_sources ss
        left join confirmed_cycles cc on cc.care_cycle_id = ss.care_cycle_id
        group by ss.source_channel
      ) ch
    ), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'campaign_id', cp.campaign_id,
          'campaign_code', cp.code,
          'campaign_name', cp.name,
          'lead_source_count', cp.lead_source_count,
          'cycle_count', cp.cycle_count,
          'converted_count', cp.converted_count,
          'conversion_rate_pct', case
            when cp.cycle_count = 0 then 0
            else pg_catalog.round(cp.converted_count::numeric * 100.0 / cp.cycle_count::numeric, 2)
          end
        )
        order by cp.cycle_count desc, cp.code asc
      )
      from (
        select
          cm.campaign_id,
          cm.code,
          cm.name,
          pg_catalog.count(ss.lead_source_id)::integer as lead_source_count,
          pg_catalog.count(distinct ss.care_cycle_id)::integer as cycle_count,
          pg_catalog.count(distinct cc.care_cycle_id)::integer as converted_count
        from scoped_sources ss
        join public.crm_campaigns cm on cm.campaign_id = ss.campaign_id
        left join confirmed_cycles cc on cc.care_cycle_id = ss.care_cycle_id
        group by cm.campaign_id, cm.code, cm.name
      ) cp
    ), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'app_user_id', st.staff_app_user_id,
          'display_name', st.display_name,
          'assigned_cycle_count', st.assigned_cycle_count,
          'meaningful_touched_count', st.meaningful_touched_count,
          'converted_count', st.converted_count,
          'conversion_rate_pct', case
            when st.assigned_cycle_count = 0 then 0
            else pg_catalog.round(st.converted_count::numeric * 100.0 / st.assigned_cycle_count::numeric, 2)
          end,
          'first_contacted_count', st.first_contacted_count,
          'total_attempts_count', st.total_attempts_count,
          'scheduled_appointments_count', st.scheduled_appointments_count,
          'overdue_open_count', st.overdue_open_count,
          'converted_new_lead_count', st.converted_new_lead_count,
          'converted_recare_off_count', st.converted_recare_off_count
        )
        order by st.converted_count desc, st.assigned_cycle_count desc, st.display_name asc
      )
      from (
        select
          coalesce(cc.marketing_owner_app_user_id, sc.assigned_app_user_id) as staff_app_user_id,
          u.display_name,
          pg_catalog.count(distinct sc.care_cycle_id)::integer as assigned_cycle_count,
          pg_catalog.count(distinct sc.care_cycle_id) filter (where sc.last_meaningful_touch_at is not null)::integer as meaningful_touched_count,
          pg_catalog.count(distinct cc.care_cycle_id)::integer as converted_count,
          pg_catalog.count(distinct sc.care_cycle_id) filter (where sc.first_attempt_at is not null)::integer as first_contacted_count,
          coalesce(pg_catalog.sum(coalesce(cac.attempt_count, 0)), 0)::integer as total_attempts_count,
          coalesce(pg_catalog.sum(coalesce(cap.scheduled_count, 0)), 0)::integer as scheduled_appointments_count,
          pg_catalog.count(distinct sc.care_cycle_id) filter (
            where sc.queue_state = 'ASSIGNED'
              and sc.next_action_due_at is not null
              and sc.next_action_due_at < v_now
          )::integer as overdue_open_count,
          pg_catalog.count(distinct sc.care_cycle_id) filter (
            where (sc.stage = 'CONVERTED' or cc.care_cycle_id is not null)
              and sc.origin_channel in ('MANUAL', 'WEB_PORTAL', 'ZALO_OA', 'FACEBOOK', 'OTHER')
          )::integer as converted_new_lead_count,
          pg_catalog.count(distinct sc.care_cycle_id) filter (
            where (sc.stage = 'CONVERTED' or cc.care_cycle_id is not null)
              and sc.origin_channel = 'OFFBOARDING'
          )::integer as converted_recare_off_count
        from scoped_cycles sc
        left join confirmed_cycles cc on cc.care_cycle_id = sc.care_cycle_id
        left join cycle_attempt_counts cac on cac.care_cycle_id = sc.care_cycle_id
        left join cycle_appt_counts cap on cap.care_cycle_id = sc.care_cycle_id
        join public.direct_entry_app_users u
          on u.app_user_id = coalesce(cc.marketing_owner_app_user_id, sc.assigned_app_user_id)
        where coalesce(cc.marketing_owner_app_user_id, sc.assigned_app_user_id) is not null
        group by coalesce(cc.marketing_owner_app_user_id, sc.assigned_app_user_id), u.display_name
      ) st
    ), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'project_id', pr.project_id,
          'project_name', pr.display_name,
          'cycle_count', pr.cycle_count,
          'converted_count', pr.converted_count,
          'conversion_rate_pct', case
            when pr.cycle_count = 0 then 0
            else pg_catalog.round(pr.converted_count::numeric * 100.0 / pr.cycle_count::numeric, 2)
          end
        )
        order by pr.cycle_count desc, pr.project_id asc
      )
      from (
        select
          sc.target_project_id as project_id,
          coalesce(p.display_name, sc.target_project_id) as display_name,
          pg_catalog.count(distinct sc.care_cycle_id)::integer as cycle_count,
          pg_catalog.count(distinct cc.care_cycle_id)::integer as converted_count
        from scoped_cycles sc
        left join confirmed_cycles cc on cc.care_cycle_id = sc.care_cycle_id
        left join public.direct_entry_projects p on p.project_id = sc.target_project_id
        where sc.target_project_id is not null
        group by sc.target_project_id, p.display_name
      ) pr
    ), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'tag_id', tg.tag_id,
          'code', tg.code,
          'label', tg.label,
          'color_key', tg.color_key,
          'cycle_count', tg.cycle_count,
          'converted_count', tg.converted_count,
          'conversion_rate_pct', case
            when tg.cycle_count = 0 then 0
            else pg_catalog.round(tg.converted_count::numeric * 100.0 / tg.cycle_count::numeric, 2)
          end
        )
        order by tg.cycle_count desc, tg.sort_order asc, tg.code asc
      )
      from (
        select
          t.tag_id,
          t.code,
          t.label,
          t.color_key,
          t.sort_order,
          pg_catalog.count(distinct cct.care_cycle_id)::integer as cycle_count,
          pg_catalog.count(distinct sc.care_cycle_id) filter (
            where sc.stage = 'CONVERTED' or cc.care_cycle_id is not null
          )::integer as converted_count
        from public.crm_care_cycle_tags cct
        join public.crm_tags t on t.tag_id = cct.tag_id
        join scoped_cycles sc on sc.care_cycle_id = cct.care_cycle_id
        left join confirmed_cycles cc on cc.care_cycle_id = sc.care_cycle_id
        group by t.tag_id, t.code, t.label, t.color_key, t.sort_order
      ) tg
    ), '[]'::jsonb)
  into v_funnel, v_by_channel, v_by_campaign, v_by_staff, v_by_project, v_by_tag;

  return pg_catalog.jsonb_build_object(
    'date_from', v_date_from,
    'date_to', v_date_to,
    'funnel', v_funnel,
    'by_source_channel', v_by_channel,
    'by_campaign', v_by_campaign,
    'by_mkt_staff', v_by_staff,
    'by_project', v_by_project,
    'by_tag', v_by_tag
  );
end;
$function$;

revoke all on function public.crm_get_analytics_summary_v1(
  uuid, uuid, date, date, text, uuid, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_get_analytics_summary_v1(
  uuid, uuid, date, date, text, uuid, text
) to service_role;

-- Update crm_get_today_workspace_v1 (exact 2 params) to include tags on due_cycles items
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
  v_can_manage boolean;
  v_can_self_claim boolean;
  v_counts jsonb;
  v_due_cycles jsonb := '[]'::jsonb;
  v_today_appts jsonb := '[]'::jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);
  v_can_self_claim := coalesce((v_access->>'can_self_claim_queue')::boolean, false);

  v_counts := pg_catalog.jsonb_build_object(
    'overdue_callbacks', (
      select pg_catalog.count(*)::integer
        from public.crm_care_cycles c
       where c.queue_state = 'ASSIGNED'
         and c.assigned_app_user_id = p_app_user_id
         and c.next_action_due_at is not null
         and c.next_action_due_at < v_now
    ),
    'due_today_callbacks', (
      select pg_catalog.count(*)::integer
        from public.crm_care_cycles c
       where c.queue_state = 'ASSIGNED'
         and c.assigned_app_user_id = p_app_user_id
         and c.next_action_due_at is not null
         and (c.next_action_due_at at time zone 'Asia/Ho_Chi_Minh')::date = v_today_vn
    ),
    'new_inbound_touches', (
      select pg_catalog.count(*)::integer
        from public.crm_care_cycles c
       where c.queue_state = 'ASSIGNED'
         and c.assigned_app_user_id = p_app_user_id
         and c.has_new_inbound_touch = true
    ),
    'today_interviews', (
      select pg_catalog.count(*)::integer
        from public.crm_appointments a
        join public.crm_care_cycles c on c.care_cycle_id = a.care_cycle_id
       where c.queue_state = 'ASSIGNED'
         and c.assigned_app_user_id = p_app_user_id
         and a.appointment_kind = 'INTERVIEW'
         and a.status = 'SCHEDULED'
         and a.scheduled_date_vn = v_today_vn
    ),
    'today_joinings', (
      select pg_catalog.count(*)::integer
        from public.crm_appointments a
        join public.crm_care_cycles c on c.care_cycle_id = a.care_cycle_id
       where c.queue_state = 'ASSIGNED'
         and c.assigned_app_user_id = p_app_user_id
         and a.appointment_kind = 'JOINING'
         and a.status = 'SCHEDULED'
         and a.scheduled_date_vn = v_today_vn
    ),
    'my_assigned_open', (
      select pg_catalog.count(*)::integer
        from public.crm_care_cycles c
       where c.queue_state = 'ASSIGNED'
         and c.assigned_app_user_id = p_app_user_id
    ),
    'queued_available', case
      when v_can_manage or v_can_self_claim then (
        select pg_catalog.count(*)::integer
          from public.crm_care_cycles c
         where c.queue_state = 'QUEUED'
      )
      else 0
    end,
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
     where c.queue_state = 'ASSIGNED'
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
     and c.assigned_app_user_id = p_app_user_id
     and a.status = 'SCHEDULED'
     and a.scheduled_date_vn = v_today_vn;

  return pg_catalog.jsonb_build_object(
    'today_vn', v_today_vn,
    'counts', v_counts,
    'due_cycles', v_due_cycles,
    'today_appointments', v_today_appts
  );
end;
$function$;

revoke all on function public.crm_get_today_workspace_v1(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_get_today_workspace_v1(uuid, uuid)
  to service_role;

-- =============================================================================
-- SECTION 7: Fail-Closed Ownership, RLS, ACL & Self-Check `$postcheck$`
-- =============================================================================

do $postcheck$
declare
  v_all_crm_tables text[] := array[
    'crm_policy_settings',
    'crm_policy_revisions',
    'crm_filter_presets',
    'crm_contacts',
    'crm_contact_phones',
    'crm_campaigns',
    'crm_care_cycles',
    'crm_lead_sources',
    'crm_contact_attempts',
    'crm_appointments',
    'crm_conversions',
    'crm_idempotency_ledger',
    'crm_tags',
    'crm_care_cycle_tags'
  ];
  v_phase2_tables text[] := array[
    'crm_tags',
    'crm_care_cycle_tags'
  ];
  v_phase2_public_rpcs text[] := array[
    'public.crm_list_tags_v1(uuid, uuid, boolean)',
    'public.crm_upsert_tag_v1(uuid, uuid, uuid, integer, text, text, text, text, integer, boolean, text)',
    'public.crm_set_care_cycle_tags_v1(uuid, uuid, uuid[], uuid[], text, text)',
    'public.crm_list_care_cycles_v2(uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer, uuid[], text)',
    'public.crm_list_care_cycles_v1(uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer)',
    'public.crm_get_care_cycle_detail_v1(uuid, uuid, uuid)',
    'public.crm_check_phone_live_v1(uuid, uuid, text)',
    'public.crm_convert_tier1_by_cccd_v1(uuid, uuid, uuid, text, text, date, text, text, text, text, text, text)',
    'public.crm_get_reference_catalogs_v1(uuid, uuid)',
    'public.crm_get_analytics_summary_v1(uuid, uuid, date, date, text, uuid, text)',
    'public.crm_get_today_workspace_v1(uuid, uuid)'
  ];
  v_target_owner_oid oid;
  v_target_owner name;
  v_can_set_owner boolean := false;
  v_tbl text;
  v_sig text;
  v_oid oid;
  v_rec record;
  v_actual_table_count integer;
  v_actual_public_crm_rpc_count integer;
  v_seed_count integer;
  v_scrubbed jsonb;
begin
  select c.relowner, r.rolname
    into v_target_owner_oid, v_target_owner
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entries'::pg_catalog.regclass;

  if v_target_owner_oid is null or v_target_owner is null then
    raise exception 'CRM V1 Phase 2 postcheck failed: public.direct_entries owner missing' using errcode = '55000';
  end if;

  v_can_set_owner := pg_catalog.pg_has_role(current_user, v_target_owner_oid, 'SET');

  select pg_catalog.count(*)::integer
    into v_actual_table_count
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public'
     and c.relkind = 'r'
     and c.relname like 'crm\_%' escape '\';

  if v_actual_table_count <> pg_catalog.array_length(v_all_crm_tables, 1) then
    raise exception 'CRM V1 Phase 2 postcheck failed: expected % crm_* tables, found %',
      pg_catalog.array_length(v_all_crm_tables, 1), v_actual_table_count
      using errcode = '55000';
  end if;

  foreach v_tbl in array v_phase2_tables loop
    v_oid := pg_catalog.to_regclass('public.' || v_tbl);
    if v_oid is null then
      raise exception 'CRM V1 Phase 2 postcheck failed: table public.% missing', v_tbl using errcode = '55000';
    end if;

    select c.relowner, c.relrowsecurity, c.relforcerowsecurity, c.relacl
      into v_rec
      from pg_catalog.pg_class c
     where c.oid = v_oid;

    if v_can_set_owner and v_rec.relowner is distinct from v_target_owner_oid then
      execute pg_catalog.format('alter table public.%I owner to %I', v_tbl, v_target_owner);
      select c.relowner, c.relrowsecurity, c.relforcerowsecurity, c.relacl
        into v_rec
        from pg_catalog.pg_class c
       where c.oid = v_oid;
    end if;

    if v_can_set_owner and v_rec.relowner is distinct from v_target_owner_oid then
      raise exception 'CRM V1 Phase 2 postcheck failed: owner mismatch on public.%', v_tbl using errcode = '55000';
    end if;

    if not coalesce(v_rec.relrowsecurity, false) or not coalesce(v_rec.relforcerowsecurity, false) then
      raise exception 'CRM V1 Phase 2 postcheck failed: FORCE RLS missing on public.%', v_tbl using errcode = '55000';
    end if;

    if exists (
      select 1
        from pg_catalog.aclexplode(coalesce(v_rec.relacl, pg_catalog.acldefault('r', v_rec.relowner))) a
        left join pg_catalog.pg_roles r on r.oid = a.grantee
       where a.grantee = 0
          or r.rolname in ('anon', 'authenticated', 'service_role')
    ) then
      raise exception 'CRM V1 Phase 2 postcheck failed: non-zero table grants on public.%', v_tbl using errcode = '55000';
    end if;

    if exists (
      select 1 from pg_catalog.pg_policy pol where pol.polrelid = v_oid
    ) then
      raise exception 'CRM V1 Phase 2 postcheck failed: unexpected RLS policy on public.%', v_tbl using errcode = '55000';
    end if;
  end loop;

  select pg_catalog.count(*)::integer
    into v_actual_public_crm_rpc_count
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname like 'crm\_%' escape '\'
     and p.proname not like 'crm\_\_internal\_%' escape '\';

  if v_actual_public_crm_rpc_count <> 28 then
    raise exception 'CRM V1 Phase 2 postcheck failed: expected 28 public crm_* RPCs, found %',
      v_actual_public_crm_rpc_count
      using errcode = '55000';
  end if;

  foreach v_sig in array v_phase2_public_rpcs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'CRM V1 Phase 2 postcheck failed: missing RPC %', v_sig using errcode = '55000';
    end if;

    select p.proowner, p.prosecdef, p.proconfig, p.proacl
      into v_rec
      from pg_catalog.pg_proc p
     where p.oid = v_oid;

    if v_can_set_owner and v_rec.proowner is distinct from v_target_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_target_owner);
      select p.proowner, p.prosecdef, p.proconfig, p.proacl
        into v_rec
        from pg_catalog.pg_proc p
       where p.oid = v_oid;
    end if;

    if v_can_set_owner and v_rec.proowner is distinct from v_target_owner_oid then
      raise exception 'CRM V1 Phase 2 postcheck failed: owner mismatch on %', v_sig using errcode = '55000';
    end if;

    if not coalesce(v_rec.prosecdef, false)
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[]))) then
      raise exception 'CRM V1 Phase 2 postcheck failed: SECURITY DEFINER / search_path invalid on %', v_sig using errcode = '55000';
    end if;

    if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
       or exists (
         select 1
           from pg_catalog.aclexplode(coalesce(v_rec.proacl, pg_catalog.acldefault('f', v_rec.proowner))) a
          where a.grantee = 0 and a.privilege_type = 'EXECUTE'
       ) then
      raise exception 'CRM V1 Phase 2 postcheck failed: RPC ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;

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

    if v_rec.prosecdef
       and not (
         'search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[]))
         or 'search_path=pg_catalog' = any(coalesce(v_rec.proconfig, array[]::text[]))
       ) then
      raise exception 'CRM V1 Phase 2 postcheck failed: unsafe search_path on internal %', v_rec.sig using errcode = '55000';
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
      raise exception 'CRM V1 Phase 2 postcheck failed: internal function % has non-zero EXECUTE grant', v_rec.sig using errcode = '55000';
    end if;
  end loop;

  select pg_catalog.count(*)::integer
    into v_seed_count
    from public.crm_tags
   where is_system_seed = true;

  if v_seed_count < 10 then
    raise exception 'CRM V1 Phase 2 postcheck failed: expected >= 10 seeded tags, found %', v_seed_count using errcode = '55000';
  end if;

  if public.crm__internal_mask_phone('0912345678') <> '09****5678'
     or public.crm__internal_mask_phone('   ') is not null then
    raise exception 'CRM V1 Phase 2 postcheck failed: phone masker mismatch' using errcode = '55000';
  end if;

  v_scrubbed := public.crm__internal_scrub_phone_context(
    '{"phone":"0912345678","nested":{"applicant_phone":"0912345678","keep":"ok"},"sdt":"0988"}'::jsonb
  );
  if v_scrubbed ? 'phone'
     or v_scrubbed ? 'sdt'
     or (v_scrubbed->'nested') ? 'applicant_phone'
     or v_scrubbed->'nested'->>'keep' <> 'ok' then
    raise exception 'CRM V1 Phase 2 postcheck failed: phone context scrubber mismatch' using errcode = '55000';
  end if;
end
$postcheck$;

commit;

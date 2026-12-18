-- =============================================================================
-- Migration #369:
--   1. Idempotent PA2 backfill of active person-linked unassigned staff into HO
--   2. Polish Vietnamese diacritics on approval templates & workflow versions
--   3. Seed 5 common daily business approval templates + published v1 blueprints
-- =============================================================================

-- =============================================================================
-- SECTION 1: Idempotent PA2 Backfill of Active Unassigned Staff -> HO
-- =============================================================================

do $backfill_ho_unassigned_staff$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today_vn date := coalesce(
    nullif(pg_catalog.current_setting('direct_entry.test_authorization_date', true), '')::date,
    (v_now at time zone 'Asia/Ho_Chi_Minh')::date
  );
  v_ho_branch_id uuid := null;
  v_seed_actor_id uuid := null;
  v_user_id uuid;
  v_prev_valid_to date;
  v_valid_from date;
  v_hash text;
  v_idem_key uuid;
  v_row_count integer := 0;
  v_inserted_count integer := 0;
begin
  select b.branch_id
    into v_ho_branch_id
    from public.attendance_branches b
   where b.branch_kind = 'HO'
     and b.active = true
   limit 1;

  select h.configured_by_user_id
    into v_seed_actor_id
    from public.attendance_hq_location_revisions h
   order by h.effective_from desc, h.version desc
   limit 1;

  if v_seed_actor_id is null then
    select u.app_user_id
      into v_seed_actor_id
      from public.direct_entry_app_users u
     order by u.enabled desc, u.app_user_id asc
     limit 1;
  end if;

  if v_ho_branch_id is null or v_seed_actor_id is null then
    return;
  end if;

  for v_user_id in
    select u.app_user_id
      from public.direct_entry_app_users u
     where u.enabled = true
       and exists (
         select 1
           from public.organization_account_person_links apl
           join public.organization_persons op
             on op.person_id = apl.person_id
          where apl.app_user_id = u.app_user_id
            and apl.ended_at is null
       )
       and not public.partner__internal_is_partner_app_user(u.app_user_id)
       and not public.worker_account__internal_is_worker_app_user(u.app_user_id)
       and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
       and not public.attendance__internal_is_non_employee_account(u.app_user_id, v_now)
       and not public.attendance__internal_is_person_inactive_as_of(u.app_user_id, v_now)
       and not exists (
         select 1
           from public.attendance_branch_assignments a
          where a.app_user_id = u.app_user_id
            and a.valid_to is null
       )
     order by u.app_user_id asc
  loop
    select max(a.valid_to)
      into v_prev_valid_to
      from public.attendance_branch_assignments a
     where a.app_user_id = v_user_id
       and a.valid_to is not null;

    v_valid_from := greatest(
      v_today_vn - 1,
      coalesce(v_prev_valid_to + 1, v_today_vn - 1)
    );

    v_hash := pg_catalog.encode(
      pg_catalog.sha256(
        pg_catalog.convert_to('branch_360_backfill_ho_staff_v1:' || v_user_id::text, 'UTF8')
      ),
      'hex'
    );
    v_idem_key := (
      pg_catalog.substr(v_hash, 1, 8)
      || '-' || pg_catalog.substr(v_hash, 9, 4)
      || '-4' || pg_catalog.substr(v_hash, 14, 3)
      || '-8' || pg_catalog.substr(v_hash, 18, 3)
      || '-' || pg_catalog.substr(v_hash, 21, 12)
    )::uuid;

    insert into public.attendance_branch_assignments (
      app_user_id,
      branch_id,
      valid_from,
      valid_to,
      version,
      assigned_by_user_id,
      idempotency_key,
      request_fingerprint
    )
    values (
      v_user_id,
      v_ho_branch_id,
      v_valid_from,
      null,
      1,
      v_seed_actor_id,
      v_idem_key,
      v_hash
    )
    on conflict do nothing;

    get diagnostics v_row_count = row_count;
    v_inserted_count := v_inserted_count + coalesce(v_row_count, 0);
  end loop;

  if v_inserted_count > 0 then
    insert into public.branch_events (
      branch_id,
      event_kind,
      summary,
      payload_json,
      actor_user_id,
      occurred_at
    )
    values (
      v_ho_branch_id,
      'STAFF_ASSIGNED',
      'Chuyển hàng loạt ' || v_inserted_count::text || ' nhân sự đang hoạt động chưa gắn chi nhánh về Trụ sở chính (HO)',
      pg_catalog.jsonb_build_object(
        'source', 'migration_369_ho_backfill',
        'assigned_count', v_inserted_count,
        'default_valid_from', (v_today_vn - 1)::text
      ),
      v_seed_actor_id,
      v_now
    );
  end if;
end
$backfill_ho_unassigned_staff$;

-- =============================================================================
-- SECTION 2: Polish Vietnamese Diacritics & Seed 5 Common Approval Workflows
-- =============================================================================

do $fix_approval_vi_and_seed_5_templates$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_tpl_id uuid;
  v_asset_blueprint jsonb;
  v_pe_blueprint jsonb;
  v_bp jsonb;
begin
  -- 2.1 Vietnamese diacritics for ASSET_TRANSFER & ASSET_DISPOSAL templates
  update public.approval_templates
     set name = 'Luân chuyển tài sản giữa chi nhánh',
         description = 'Đề xuất điều chuyển tài sản, CCDC hoặc SIM giữa các chi nhánh và HO (không chi tiền).',
         updated_at = v_now
   where code = 'ASSET_TRANSFER'
     and (
       name = 'Luan chuyen tai san giua chi nhanh'
       or description = 'De xuat dieu chuyen tai san, CCDC hoac SIM giua cac chi nhanh va HO (khong chi tien).'
     );

  update public.approval_templates
     set name = 'Thanh lý / Báo hỏng / Báo mất tài sản',
         description = 'Đề xuất thanh lý, hủy hoặc báo mất tài sản và CCDC của chi nhánh.',
         updated_at = v_now
   where code = 'ASSET_DISPOSAL'
     and (
       name = 'Thanh ly / Bao hong / Bao mat tai san'
       or description = 'De xuat thanh ly, huy hoac bao mat tai san va CCDC cua chi nhanh.'
     );

  v_asset_blueprint := pg_catalog.jsonb_build_object(
    'form_schema', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object('key', 'asset_code', 'label', 'Mã tài sản', 'type', 'text', 'required', true),
      pg_catalog.jsonb_build_object('key', 'reason', 'label', 'Lý do đề xuất', 'type', 'textarea', 'required', true)
    ),
    'settings', pg_catalog.jsonb_build_object(
      'resubmit_mode', 'RESUME_AT_NODE',
      'allow_early_close_on_disburse', false,
      'over_budget_policy', 'NONE'
    ),
    'nodes', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'node_position', 1,
        'node_key', 'branch_manager_review',
        'title', 'Trưởng chi nhánh xác nhận',
        'node_type', 'APPROVAL',
        'consensus_mode', 'PARALLEL_ANY',
        'requires_bod_role', false,
        'allow_self_approve', false,
        'run_if_json', null,
        'assignee_spec', pg_catalog.jsonb_build_object(
          'source', 'BRANCH_MANAGER',
          'fallback_kind', 'ADMIN_FALLBACK',
          'fallback_policy', 'ADMIN_FALLBACK'
        )
      ),
      pg_catalog.jsonb_build_object(
        'node_position', 2,
        'node_key', 'bod_approval',
        'title', 'Ban Giám đốc phê duyệt',
        'node_type', 'APPROVAL',
        'consensus_mode', 'PARALLEL_ANY',
        'requires_bod_role', true,
        'allow_self_approve', false,
        'run_if_json', null,
        'assignee_spec', pg_catalog.jsonb_build_object(
          'source', 'MODULE_ROLE',
          'module_code', 'approvals',
          'role_code', 'APPROVAL_BOD_APPROVER',
          'fallback_policy', 'ADMIN_FALLBACK'
        )
      )
    )
  );

  select t.template_id
    into v_tpl_id
    from public.approval_templates t
   where t.code = 'ASSET_TRANSFER';
  if v_tpl_id is not null then
    perform public.approval__internal_validate_workflow_nodes(v_tpl_id, v_asset_blueprint, true);
    update public.approval_workflow_versions v
       set title = 'Quy trình luân chuyển tài sản v1 (2 bước)',
           blueprint_json = v_asset_blueprint,
           updated_at = v_now
     where v.template_id = v_tpl_id
       and v.title = 'Quy trinh luan chuyen tai san v1 (2 buoc)';
  end if;

  select t.template_id
    into v_tpl_id
    from public.approval_templates t
   where t.code = 'ASSET_DISPOSAL';
  if v_tpl_id is not null then
    perform public.approval__internal_validate_workflow_nodes(v_tpl_id, v_asset_blueprint, true);
    update public.approval_workflow_versions v
       set title = 'Quy trình thanh lý / báo mất tài sản v1 (2 bước)',
           blueprint_json = v_asset_blueprint,
           updated_at = v_now
     where v.template_id = v_tpl_id
       and v.title = 'Quy trinh thanh ly / bao mat tai san v1 (2 buoc)';
  end if;

  v_pe_blueprint := pg_catalog.jsonb_build_object(
    'form_schema', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object('key', 'vendor_or_payee', 'label', 'Nhà cung cấp / Người nhận', 'type', 'text', 'required', true),
      pg_catalog.jsonb_build_object('key', 'expense_category', 'label', 'Hạng mục chi', 'type', 'text', 'required', false),
      pg_catalog.jsonb_build_object('key', 'bank_info', 'label', 'Thông tin thanh toán', 'type', 'textarea', 'required', false)
    ),
    'settings', pg_catalog.jsonb_build_object(
      'resubmit_mode', 'RESUME_AT_NODE',
      'allow_early_close_on_disburse', true,
      'over_budget_policy', 'SPAWN_SUPPLEMENT_TO_BOD'
    ),
    'nodes', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'node_position', 1,
        'node_key', 'branch_manager_review',
        'title', 'Trưởng chi nhánh xác nhận',
        'node_type', 'APPROVAL',
        'consensus_mode', 'PARALLEL_ANY',
        'requires_bod_role', false,
        'allow_self_approve', false,
        'run_if_json', null,
        'assignee_spec', pg_catalog.jsonb_build_object(
          'source', 'BRANCH_MANAGER',
          'fallback_kind', 'ADMIN_FALLBACK',
          'fallback_policy', 'ADMIN_FALLBACK'
        )
      ),
      pg_catalog.jsonb_build_object(
        'node_position', 2,
        'node_key', 'bod_approval',
        'title', 'Ban Giám đốc phê duyệt chi phí',
        'node_type', 'APPROVAL',
        'consensus_mode', 'PARALLEL_ANY',
        'requires_bod_role', true,
        'allow_self_approve', false,
        'run_if_json', null,
        'assignee_spec', pg_catalog.jsonb_build_object(
          'source', 'MODULE_ROLE',
          'module_code', 'approvals',
          'role_code', 'APPROVAL_BOD_APPROVER',
          'fallback_policy', 'ADMIN_FALLBACK'
        )
      ),
      pg_catalog.jsonb_build_object(
        'node_position', 3,
        'node_key', 'finance_disburse',
        'title', 'Kế toán giải ngân chi phí',
        'node_type', 'ACTION_DISBURSE',
        'consensus_mode', 'PARALLEL_ANY',
        'requires_bod_role', false,
        'allow_self_approve', false,
        'run_if_json', null,
        'assignee_spec', pg_catalog.jsonb_build_object(
          'source', 'MODULE_ROLE',
          'module_code', 'approvals',
          'role_code', 'APPROVAL_FINANCE_REVIEWER',
          'fallback_policy', 'ADMIN_FALLBACK'
        )
      ),
      pg_catalog.jsonb_build_object(
        'node_position', 4,
        'node_key', 'submit_settlement_evidence',
        'title', 'Người đề xuất nộp hóa đơn quyết toán',
        'node_type', 'ACTION_SUBMIT_EVIDENCE',
        'consensus_mode', 'PARALLEL_ANY',
        'requires_bod_role', false,
        'allow_self_approve', true,
        'run_if_json', pg_catalog.jsonb_build_object(
          '!=', pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('var', 'early_close_on_disburse'), true)
        ),
        'assignee_spec', pg_catalog.jsonb_build_object('source', 'REQUESTER')
      ),
      pg_catalog.jsonb_build_object(
        'node_position', 5,
        'node_key', 'finance_settlement_review',
        'title', 'Kế toán đối soát quyết toán',
        'node_type', 'REVIEW',
        'consensus_mode', 'PARALLEL_ANY',
        'requires_bod_role', false,
        'allow_self_approve', false,
        'run_if_json', pg_catalog.jsonb_build_object(
          '!=', pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('var', 'early_close_on_disburse'), true)
        ),
        'assignee_spec', pg_catalog.jsonb_build_object(
          'source', 'MODULE_ROLE',
          'module_code', 'approvals',
          'role_code', 'APPROVAL_FINANCE_REVIEWER',
          'fallback_policy', 'ADMIN_FALLBACK'
        )
      )
    )
  );

  select t.template_id
    into v_tpl_id
    from public.approval_templates t
   where t.code = 'PROCUREMENT_EXPENSE';
  if v_tpl_id is not null then
    perform public.approval__internal_validate_workflow_nodes(v_tpl_id, v_pe_blueprint, true);
    update public.approval_workflow_versions v
       set title = 'Quy trình mua sắm theo Chi nhánh v2 (5 bước, không AI Precheck)',
           blueprint_json = v_pe_blueprint,
           updated_at = v_now
     where v.template_id = v_tpl_id
       and v.title = 'Quy trinh mua sam theo Chi nhanh v2 (5 buoc, khong AI Precheck)';

    update public.approval_workflow_versions v
       set title = 'Quy trình chuẩn v1 (6 bước)',
           updated_at = v_now
     where v.template_id = v_tpl_id
       and v.title = 'Quy trinh chuan v1 (6 buoc)';
  end if;

  update public.approval_workflow_versions v
     set title = 'Quy trình ứng lương v1 (4 bước)',
         updated_at = v_now
   where v.template_id = (select t.template_id from public.approval_templates t where t.code = 'STAFF_SALARY_ADVANCE')
     and v.title = 'Quy trinh ung luong v1 (4 buoc)';

  -- 2.2 Seed 5 common daily business templates
  -- (1) BUSINESS_TRIP_REQUEST
  insert into public.approval_templates (
    code, name, description, category, requires_bod_approval,
    supports_settlement, supports_project_scope, supports_branch_scope, requires_branch_scope, active
  )
  values (
    'BUSINESS_TRIP_REQUEST',
    'Đề xuất công tác & công tác phí',
    'Đề xuất lịch công tác, di chuyển và tạm ứng/chi công tác phí theo hạn mức: dưới 2 triệu quản lý trực tiếp & kế toán xử lý; từ 2 triệu trở lên Ban Giám đốc phê duyệt.',
    'OPERATIONS',
    false,
    false,
    true,
    true,
    false,
    true
  )
  on conflict (code) do nothing;

  select t.template_id into v_tpl_id from public.approval_templates t where t.code = 'BUSINESS_TRIP_REQUEST';
  if v_tpl_id is not null then
    v_bp := pg_catalog.jsonb_build_object(
      'form_schema', pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('key', 'destination', 'label', 'Địa điểm & thời gian công tác', 'type', 'text', 'required', true),
        pg_catalog.jsonb_build_object('key', 'trip_purpose', 'label', 'Mục đích công tác & dự toán chi phí', 'type', 'textarea', 'required', true)
      ),
      'settings', pg_catalog.jsonb_build_object(
        'resubmit_mode', 'RESUME_AT_NODE',
        'allow_early_close_on_disburse', false,
        'over_budget_policy', 'NONE'
      ),
      'nodes', pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'node_position', 1,
          'node_key', 'direct_manager_approve',
          'title', 'Quản lý trực tiếp duyệt lịch công tác',
          'node_type', 'APPROVAL',
          'consensus_mode', 'PARALLEL_ANY',
          'requires_bod_role', false,
          'allow_self_approve', false,
          'run_if_json', null,
          'assignee_spec', pg_catalog.jsonb_build_object(
            'source', 'DIRECT_TEAM_LEADER',
            'fallback_policy', 'ADMIN_FALLBACK'
          )
        ),
        pg_catalog.jsonb_build_object(
          'node_position', 2,
          'node_key', 'finance_check',
          'title', 'Kế toán kiểm tra dự toán công tác phí (> 0đ)',
          'node_type', 'REVIEW',
          'consensus_mode', 'PARALLEL_ANY',
          'requires_bod_role', false,
          'allow_self_approve', false,
          'run_if_json', pg_catalog.jsonb_build_object('>', pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('var', 'amount_vnd'), 0)),
          'assignee_spec', pg_catalog.jsonb_build_object(
            'source', 'MODULE_ROLE',
            'module_code', 'approvals',
            'role_code', 'APPROVAL_FINANCE_REVIEWER',
            'fallback_policy', 'ADMIN_FALLBACK'
          )
        ),
        pg_catalog.jsonb_build_object(
          'node_position', 3,
          'node_key', 'bod_over_limit',
          'title', 'Ban Giám đốc duyệt công tác phí (>= 2 triệu)',
          'node_type', 'APPROVAL',
          'consensus_mode', 'PARALLEL_ANY',
          'requires_bod_role', true,
          'allow_self_approve', false,
          'run_if_json', pg_catalog.jsonb_build_object('>=', pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('var', 'amount_vnd'), 2000000)),
          'assignee_spec', pg_catalog.jsonb_build_object(
            'source', 'MODULE_ROLE',
            'module_code', 'approvals',
            'role_code', 'APPROVAL_BOD_APPROVER',
            'fallback_policy', 'ADMIN_FALLBACK'
          )
        ),
        pg_catalog.jsonb_build_object(
          'node_position', 4,
          'node_key', 'finance_disburse',
          'title', 'Kế toán tạm ứng / chi công tác phí',
          'node_type', 'ACTION_DISBURSE',
          'consensus_mode', 'PARALLEL_ANY',
          'requires_bod_role', false,
          'allow_self_approve', false,
          'run_if_json', pg_catalog.jsonb_build_object('>', pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('var', 'amount_vnd'), 0)),
          'assignee_spec', pg_catalog.jsonb_build_object(
            'source', 'MODULE_ROLE',
            'module_code', 'approvals',
            'role_code', 'APPROVAL_FINANCE_REVIEWER',
            'fallback_policy', 'ADMIN_FALLBACK'
          )
        )
      )
    );
    perform public.approval__internal_validate_workflow_nodes(v_tpl_id, v_bp, true);
    insert into public.approval_workflow_versions (
      template_id, version_number, status, title, blueprint_json, published_at
    )
    values (
      v_tpl_id, 1, 'PUBLISHED',
      'Quy trình công tác & công tác phí hạn mức 2 triệu v1 (4 bước)',
      v_bp, v_now
    )
    on conflict (template_id, version_number) do nothing;
  end if;

  -- (2) BRANCH_RECURRING_PAYMENT
  insert into public.approval_templates (
    code, name, description, category, requires_bod_approval,
    supports_settlement, supports_project_scope, supports_branch_scope, requires_branch_scope, active
  )
  values (
    'BRANCH_RECURRING_PAYMENT',
    'Đề nghị thanh toán định kỳ chi nhánh',
    'Thanh toán các khoản chi cố định hàng tháng của chi nhánh và HO như thuê mặt bằng, điện, nước, internet, vệ sinh, dịch vụ vận hành.',
    'FINANCE_SPENDING',
    true,
    false,
    false,
    true,
    true,
    true
  )
  on conflict (code) do nothing;

  select t.template_id into v_tpl_id from public.approval_templates t where t.code = 'BRANCH_RECURRING_PAYMENT';
  if v_tpl_id is not null then
    v_bp := pg_catalog.jsonb_build_object(
      'form_schema', pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('key', 'billing_period', 'label', 'Kỳ thanh toán & loại chi phí', 'type', 'text', 'required', true),
        pg_catalog.jsonb_build_object('key', 'payee_info', 'label', 'Đơn vị thụ hưởng & thông tin chuyển khoản', 'type', 'textarea', 'required', true)
      ),
      'settings', pg_catalog.jsonb_build_object(
        'resubmit_mode', 'RESUME_AT_NODE',
        'allow_early_close_on_disburse', false,
        'over_budget_policy', 'NONE'
      ),
      'nodes', pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'node_position', 1,
          'node_key', 'branch_manager_confirm',
          'title', 'Trưởng chi nhánh xác nhận hóa đơn',
          'node_type', 'APPROVAL',
          'consensus_mode', 'PARALLEL_ANY',
          'requires_bod_role', false,
          'allow_self_approve', false,
          'run_if_json', null,
          'assignee_spec', pg_catalog.jsonb_build_object(
            'source', 'BRANCH_MANAGER',
            'fallback_kind', 'ADMIN_FALLBACK',
            'fallback_policy', 'ADMIN_FALLBACK'
          )
        ),
        pg_catalog.jsonb_build_object(
          'node_position', 2,
          'node_key', 'finance_review',
          'title', 'Kế toán kiểm tra chứng từ & hợp đồng',
          'node_type', 'REVIEW',
          'consensus_mode', 'PARALLEL_ANY',
          'requires_bod_role', false,
          'allow_self_approve', false,
          'run_if_json', null,
          'assignee_spec', pg_catalog.jsonb_build_object(
            'source', 'MODULE_ROLE',
            'module_code', 'approvals',
            'role_code', 'APPROVAL_FINANCE_REVIEWER',
            'fallback_policy', 'ADMIN_FALLBACK'
          )
        ),
        pg_catalog.jsonb_build_object(
          'node_position', 3,
          'node_key', 'bod_approval',
          'title', 'Ban Giám đốc phê duyệt thanh toán',
          'node_type', 'APPROVAL',
          'consensus_mode', 'PARALLEL_ANY',
          'requires_bod_role', true,
          'allow_self_approve', false,
          'run_if_json', null,
          'assignee_spec', pg_catalog.jsonb_build_object(
            'source', 'MODULE_ROLE',
            'module_code', 'approvals',
            'role_code', 'APPROVAL_BOD_APPROVER',
            'fallback_policy', 'ADMIN_FALLBACK'
          )
        ),
        pg_catalog.jsonb_build_object(
          'node_position', 4,
          'node_key', 'finance_disburse',
          'title', 'Kế toán chuyển khoản thanh toán',
          'node_type', 'ACTION_DISBURSE',
          'consensus_mode', 'PARALLEL_ANY',
          'requires_bod_role', false,
          'allow_self_approve', false,
          'run_if_json', null,
          'assignee_spec', pg_catalog.jsonb_build_object(
            'source', 'MODULE_ROLE',
            'module_code', 'approvals',
            'role_code', 'APPROVAL_FINANCE_REVIEWER',
            'fallback_policy', 'ADMIN_FALLBACK'
          )
        )
      )
    );
    perform public.approval__internal_validate_workflow_nodes(v_tpl_id, v_bp, true);
    insert into public.approval_workflow_versions (
      template_id, version_number, status, title, blueprint_json, published_at
    )
    values (
      v_tpl_id, 1, 'PUBLISHED',
      'Quy trình thanh toán định kỳ chi nhánh v1 (4 bước)',
      v_bp, v_now
    )
    on conflict (template_id, version_number) do nothing;
  end if;

  -- (3) ASSET_ALLOCATION_REQUEST
  insert into public.approval_templates (
    code, name, description, category, requires_bod_approval,
    supports_settlement, supports_project_scope, supports_branch_scope, requires_branch_scope, active
  )
  values (
    'ASSET_ALLOCATION_REQUEST',
    'Đề xuất cấp phát CCDC & thiết bị',
    'Đề xuất xuất kho chi nhánh/HO để cấp phát công cụ dụng cụ, thiết bị (laptop, điện thoại, SIM...) cho nhân sự sử dụng mà không cần mua mới.',
    'OPERATIONS',
    false,
    false,
    false,
    true,
    true,
    true
  )
  on conflict (code) do nothing;

  select t.template_id into v_tpl_id from public.approval_templates t where t.code = 'ASSET_ALLOCATION_REQUEST';
  if v_tpl_id is not null then
    v_bp := pg_catalog.jsonb_build_object(
      'form_schema', pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('key', 'item_requested', 'label', 'Loại CCDC / thiết bị & số lượng', 'type', 'text', 'required', true),
        pg_catalog.jsonb_build_object('key', 'recipient_and_reason', 'label', 'Người nhận & mục đích sử dụng', 'type', 'textarea', 'required', true)
      ),
      'settings', pg_catalog.jsonb_build_object(
        'resubmit_mode', 'RESUME_AT_NODE',
        'allow_early_close_on_disburse', false,
        'over_budget_policy', 'NONE'
      ),
      'nodes', pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'node_position', 1,
          'node_key', 'branch_manager_confirm',
          'title', 'Trưởng chi nhánh xác nhận cấp phát',
          'node_type', 'APPROVAL',
          'consensus_mode', 'PARALLEL_ANY',
          'requires_bod_role', false,
          'allow_self_approve', false,
          'run_if_json', null,
          'assignee_spec', pg_catalog.jsonb_build_object(
            'source', 'BRANCH_MANAGER',
            'fallback_kind', 'ADMIN_FALLBACK',
            'fallback_policy', 'ADMIN_FALLBACK'
          )
        ),
        pg_catalog.jsonb_build_object(
          'node_position', 2,
          'node_key', 'bod_approval',
          'title', 'Ban Giám đốc phê duyệt cấp phát',
          'node_type', 'APPROVAL',
          'consensus_mode', 'PARALLEL_ANY',
          'requires_bod_role', true,
          'allow_self_approve', false,
          'run_if_json', null,
          'assignee_spec', pg_catalog.jsonb_build_object(
            'source', 'MODULE_ROLE',
            'module_code', 'approvals',
            'role_code', 'APPROVAL_BOD_APPROVER',
            'fallback_policy', 'ADMIN_FALLBACK'
          )
        )
      )
    );
    perform public.approval__internal_validate_workflow_nodes(v_tpl_id, v_bp, true);
    insert into public.approval_workflow_versions (
      template_id, version_number, status, title, blueprint_json, published_at
    )
    values (
      v_tpl_id, 1, 'PUBLISHED',
      'Quy trình cấp phát CCDC & thiết bị v1 (2 bước)',
      v_bp, v_now
    )
    on conflict (template_id, version_number) do nothing;
  end if;

  -- (4) RECRUITMENT_REQUEST
  insert into public.approval_templates (
    code, name, description, category, requires_bod_approval,
    supports_settlement, supports_project_scope, supports_branch_scope, requires_branch_scope, active
  )
  values (
    'RECRUITMENT_REQUEST',
    'Đề xuất tuyển dụng nhân sự nội bộ',
    'Đề xuất tuyển mới hoặc tuyển thay thế nhân sự khối văn phòng, chi nhánh hoặc quản lý dự án.',
    'HR_POLICY',
    false,
    false,
    true,
    true,
    false,
    true
  )
  on conflict (code) do nothing;

  select t.template_id into v_tpl_id from public.approval_templates t where t.code = 'RECRUITMENT_REQUEST';
  if v_tpl_id is not null then
    v_bp := pg_catalog.jsonb_build_object(
      'form_schema', pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('key', 'position_and_qty', 'label', 'Vị trí tuyển dụng & số lượng', 'type', 'text', 'required', true),
        pg_catalog.jsonb_build_object('key', 'job_requirement', 'label', 'Yêu cầu công việc, mức lương dự kiến & ngày cần', 'type', 'textarea', 'required', true)
      ),
      'settings', pg_catalog.jsonb_build_object(
        'resubmit_mode', 'RESUME_AT_NODE',
        'allow_early_close_on_disburse', false,
        'over_budget_policy', 'NONE'
      ),
      'nodes', pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'node_position', 1,
          'node_key', 'branch_manager_confirm',
          'title', 'Trưởng chi nhánh xác nhận nhu cầu',
          'node_type', 'APPROVAL',
          'consensus_mode', 'PARALLEL_ANY',
          'requires_bod_role', false,
          'allow_self_approve', false,
          'run_if_json', null,
          'assignee_spec', pg_catalog.jsonb_build_object(
            'source', 'BRANCH_MANAGER',
            'fallback_kind', 'ADMIN_FALLBACK',
            'fallback_policy', 'ADMIN_FALLBACK'
          )
        ),
        pg_catalog.jsonb_build_object(
          'node_position', 2,
          'node_key', 'dept_head_review',
          'title', 'Trưởng phòng ban thẩm định định biên',
          'node_type', 'REVIEW',
          'consensus_mode', 'PARALLEL_ANY',
          'requires_bod_role', false,
          'allow_self_approve', false,
          'run_if_json', null,
          'assignee_spec', pg_catalog.jsonb_build_object(
            'source', 'DEPARTMENT_HEAD',
            'fallback_policy', 'ADMIN_FALLBACK'
          )
        ),
        pg_catalog.jsonb_build_object(
          'node_position', 3,
          'node_key', 'bod_approval',
          'title', 'Ban Giám đốc phê duyệt chỉ tiêu tuyển dụng',
          'node_type', 'APPROVAL',
          'consensus_mode', 'PARALLEL_ANY',
          'requires_bod_role', true,
          'allow_self_approve', false,
          'run_if_json', null,
          'assignee_spec', pg_catalog.jsonb_build_object(
            'source', 'MODULE_ROLE',
            'module_code', 'approvals',
            'role_code', 'APPROVAL_BOD_APPROVER',
            'fallback_policy', 'ADMIN_FALLBACK'
          )
        )
      )
    );
    perform public.approval__internal_validate_workflow_nodes(v_tpl_id, v_bp, true);
    insert into public.approval_workflow_versions (
      template_id, version_number, status, title, blueprint_json, published_at
    )
    values (
      v_tpl_id, 1, 'PUBLISHED',
      'Quy trình tuyển dụng nhân sự nội bộ v1 (3 bước)',
      v_bp, v_now
    )
    on conflict (template_id, version_number) do nothing;
  end if;

  -- (5) CONTRACT_SIGNING_REQUEST
  insert into public.approval_templates (
    code, name, description, category, requires_bod_approval,
    supports_settlement, supports_project_scope, supports_branch_scope, requires_branch_scope, active
  )
  values (
    'CONTRACT_SIGNING_REQUEST',
    'Trình ký hợp đồng / phụ lục / công văn',
    'Trình ký hợp đồng khách hàng, đối tác, nhà cung cấp, thuê mặt bằng, phụ lục hoặc văn bản chính thức trước khi đóng dấu phát hành.',
    'GENERAL',
    true,
    false,
    true,
    true,
    false,
    true
  )
  on conflict (code) do nothing;

  select t.template_id into v_tpl_id from public.approval_templates t where t.code = 'CONTRACT_SIGNING_REQUEST';
  if v_tpl_id is not null then
    v_bp := pg_catalog.jsonb_build_object(
      'form_schema', pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('key', 'counterparty_name', 'label', 'Tên đối tác / loại văn bản trình ký', 'type', 'text', 'required', true),
        pg_catalog.jsonb_build_object('key', 'key_terms', 'label', 'Tóm tắt điều khoản chính & thời hạn', 'type', 'textarea', 'required', true)
      ),
      'settings', pg_catalog.jsonb_build_object(
        'resubmit_mode', 'RESUME_AT_NODE',
        'allow_early_close_on_disburse', false,
        'over_budget_policy', 'NONE'
      ),
      'nodes', pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'node_position', 1,
          'node_key', 'dept_head_review',
          'title', 'Trưởng phòng ban rà soát nội dung',
          'node_type', 'REVIEW',
          'consensus_mode', 'PARALLEL_ANY',
          'requires_bod_role', false,
          'allow_self_approve', false,
          'run_if_json', null,
          'assignee_spec', pg_catalog.jsonb_build_object(
            'source', 'DEPARTMENT_HEAD',
            'fallback_policy', 'ADMIN_FALLBACK'
          )
        ),
        pg_catalog.jsonb_build_object(
          'node_position', 2,
          'node_key', 'finance_review',
          'title', 'Kế toán kiểm tra điều khoản tài chính',
          'node_type', 'REVIEW',
          'consensus_mode', 'PARALLEL_ANY',
          'requires_bod_role', false,
          'allow_self_approve', false,
          'run_if_json', null,
          'assignee_spec', pg_catalog.jsonb_build_object(
            'source', 'MODULE_ROLE',
            'module_code', 'approvals',
            'role_code', 'APPROVAL_FINANCE_REVIEWER',
            'fallback_policy', 'ADMIN_FALLBACK'
          )
        ),
        pg_catalog.jsonb_build_object(
          'node_position', 3,
          'node_key', 'bod_sign_approval',
          'title', 'Ban Giám đốc phê duyệt trình ký',
          'node_type', 'APPROVAL',
          'consensus_mode', 'PARALLEL_ANY',
          'requires_bod_role', true,
          'allow_self_approve', false,
          'run_if_json', null,
          'assignee_spec', pg_catalog.jsonb_build_object(
            'source', 'MODULE_ROLE',
            'module_code', 'approvals',
            'role_code', 'APPROVAL_BOD_APPROVER',
            'fallback_policy', 'ADMIN_FALLBACK'
          )
        )
      )
    );
    perform public.approval__internal_validate_workflow_nodes(v_tpl_id, v_bp, true);
    insert into public.approval_workflow_versions (
      template_id, version_number, status, title, blueprint_json, published_at
    )
    values (
      v_tpl_id, 1, 'PUBLISHED',
      'Quy trình trình ký hợp đồng / công văn v1 (3 bước)',
      v_bp, v_now
    )
    on conflict (template_id, version_number) do nothing;
  end if;
end
$fix_approval_vi_and_seed_5_templates$;

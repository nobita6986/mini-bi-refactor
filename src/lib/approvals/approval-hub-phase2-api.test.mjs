import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";

import { portalRoute } from "../portal/host.ts";
import {
  handleAddApprovalComment,
  handleCreateApprovalRequest,
  handleDecideApprovalTask,
  handleDeleteApprovalAttachment,
  handleDownloadApprovalAttachment,
  handleDryRunAdminApprovalVersion,
  handleGetAdminApprovalAssigneeDirectory,
  handleGetApprovalRequestDetail,
  handleListAdminApprovalVersions,
  handleListApprovalDelegations,
  handleListApprovalNotifications,
  handleListApprovalTemplates,
  handleMarkApprovalNotificationsRead,
  handlePublishAdminApprovalVersion,
  handleSubmitApprovalRequest,
  handleUpdateApprovalRequest,
  handleUploadApprovalAttachment,
  handleUpsertAdminApprovalVersion,
  handleUpsertApprovalDelegation,
  handleWithdrawApprovalRequest,
} from "./api.ts";
import {
  APPROVAL_ATTACHMENT_MAX_BYTES,
  createApprovalAttachmentStorage,
  sanitizeApprovalAttachment,
} from "./attachment-storage.ts";
import {
  approvalErrorMessage,
  approvalHttpStatusForError,
  parseApprovalInboxQuery,
  parseDecideTaskBody,
  parseUpsertDelegationBody,
  projectApprovalCountsResult,
  projectApprovalDecideTaskResult,
  projectApprovalDelegationRecord,
  projectApprovalEventEnvelope,
  projectApprovalRequestDetailResult,
  projectApprovalTemplatesResult,
  projectApprovalTemplateVersionsResult,
} from "./contract.ts";
import { dispatchApprovalTaskPush } from "./push-bridge.ts";
import { classifyApprovalError, createApprovalRepository } from "./repository.ts";
import {
  evaluateRunIfJson,
  validateRunIfJson,
  validateWorkflowNodes,
} from "./workflow-validator.ts";

const AUTH_SUBJECT = "11111111-1111-4111-8111-111111111111";
const APP_USER_ID = "22222222-2222-4222-8222-222222222222";
const TEMPLATE_ID = "33333333-3333-4333-8333-333333333333";
const VERSION_ID = "44444444-4444-4444-8444-444444444444";
const REQUEST_ID = "55555555-5555-4555-8555-555555555555";
const TASK_ID = "66666666-6666-4666-8666-666666666666";
const ATTACHMENT_ID = "77777777-7777-4777-8777-777777777777";
const DELEGATE_ID = "88888888-8888-4888-8888-888888888888";
const IDEM_KEY = "99999999-9999-4999-8999-999999999999";
const TS = "2026-12-15T06:00:00.000Z";

function makeInternalActor(overrides = {}) {
  return {
    auth_subject: AUTH_SUBJECT,
    app_user_id: APP_USER_ID,
    enabled: true,
    partner_account: null,
    worker_account: null,
    ...overrides,
  };
}

function makeRequestRecord(overrides = {}) {
  return {
    request_id: REQUEST_ID,
    request_code: "DX-2026-000001",
    template_id: TEMPLATE_ID,
    template_code: "PROCUREMENT_EXPENSE",
    template_name: "Mua sắm & Chi tiêu",
    workflow_version_id: VERSION_ID,
    status: "DRAFT",
    title: "Mua máy in văn phòng",
    summary: "Bổ sung máy in cho phòng tuyển dụng",
    requester_app_user_id: APP_USER_ID,
    requester_name: "Nguyễn Văn A",
    requester_code: "HRP0010",
    department_id: null,
    department_name: "Tuyển dụng",
    project_id: "proj-alpha",
    project_name: "Dự án Alpha",
    amount_vnd: "5000000",
    disbursed_amount_vnd: null,
    settled_amount_vnd: null,
    settlement_delta_vnd: null,
    settlement_mode: "RECEIPT_SETTLEMENT",
    early_close_on_disburse: false,
    parent_request_id: null,
    batch_submission_id: null,
    period_id: null,
    compensation_amount_vnd: null,
    current_iteration: 1,
    current_node_key: null,
    current_node_title: null,
    current_node_type: null,
    blueprint_snapshot: [],
    form_data: { settlement_mode: "RECEIPT_SETTLEMENT" },
    version: 1,
    submitted_at: null,
    completed_at: null,
    created_at: TS,
    updated_at: TS,
    ...overrides,
  };
}

function makeTaskRecord(overrides = {}) {
  return {
    task_id: TASK_ID,
    iteration_no: 1,
    node_key: "bod_approve",
    node_position: 3,
    node_title: "BoD duyệt",
    node_type: "APPROVAL",
    consensus_mode: "PARALLEL_ANY",
    status: "PENDING",
    assignee_app_user_id: APP_USER_ID,
    assignee_name: "Nguyễn Văn A",
    assignee_code: "HRP0010",
    delegated_from_app_user_id: null,
    resolved_source_kind: "MODULE_ROLE",
    skip_reason: null,
    due_at: TS,
    decided_at: null,
    decision_note: null,
    ai_verdict: null,
    ai_review_summary: null,
    ...overrides,
  };
}

function makeSampleNodes(overrides = {}) {
  return [
    {
      node_key: "finance_review",
      title: "Kế toán kiểm tra",
      node_type: "REVIEW",
      requires_bod_role: false,
      consensus_mode: "PARALLEL_ANY",
      resubmit_mode: "RESUME_AT_NODE",
      sla_hours: 24,
      assignee_policy: { source: "MODULE_ROLE", module_code: "approvals", role_code: "APPROVAL_FINANCE_REVIEWER" },
      fallback_assignee_policy: { source: "SPECIFIC_USERS", user_ids: [APP_USER_ID] },
      run_if_json: null,
    },
    {
      node_key: "bod_approve",
      title: "BoD duyệt",
      node_type: "APPROVAL",
      requires_bod_role: true,
      consensus_mode: "PARALLEL_ANY",
      resubmit_mode: "RESUME_AT_NODE",
      sla_hours: 48,
      assignee_policy: { source: "MODULE_ROLE", module_code: "approvals", role_code: "APPROVAL_BOD_APPROVER" },
      fallback_assignee_policy: null,
      run_if_json: { ">": [{ var: "amount_vnd" }, 0] },
      ...overrides.bod,
    },
    {
      node_key: "finance_disburse",
      title: "Kế toán chi tiền",
      node_type: "ACTION_DISBURSE",
      requires_bod_role: false,
      consensus_mode: "PARALLEL_ANY",
      resubmit_mode: "RESUME_AT_NODE",
      sla_hours: 24,
      assignee_policy: { source: "MODULE_ROLE", module_code: "approvals", role_code: "APPROVAL_FINANCE_REVIEWER" },
      fallback_assignee_policy: null,
      run_if_json: null,
    },
  ];
}

function sameOriginJsonReq(url, method, body, extraHeaders = {}) {
  return new Request(url, {
    method,
    headers: {
      host: "bi.hrpartner.vn",
      origin: "https://bi.hrpartner.vn",
      "content-type": "application/json",
      ...extraHeaders,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function makeDeps(repoOverrides = {}, extra = {}) {
  const pushCalls = [];
  const storageCalls = [];
  const defaultStorage = {
    available: () => true,
    environment: () => "staging",
    buildObjectKey: (reqId, attId, ext) => `staging/approvals/${reqId}/${attId}.${ext}`,
    putAttachment: async (input) => {
      storageCalls.push(["put", input.objectKey, input.mimeType, input.bytes.byteLength]);
    },
    getAttachment: async (objectKey) => {
      storageCalls.push(["get", objectKey]);
      return {
        bytes: Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n"),
        contentType: "application/pdf",
        contentLength: 37,
      };
    },
    deleteAttachment: async (objectKey) => {
      storageCalls.push(["delete", objectKey]);
    },
  };

  const repository = {
    listInbox: async () => ({
      ok: true,
      data: { total_count: 0, limit: 50, offset: 0, has_more: false, items: [] },
    }),
    getCounts: async () => ({
      ok: true,
      data: {
        action_required_total: 0,
        my_submitted_open: 0,
        monitoring_total: 0,
        by_source: {
          SALARY_ADVANCE: 0,
          LEAVE_REQUEST: 0,
          ATTENDANCE_EXPLANATION: 0,
          CRM_DISPUTE: 0,
          CHANGE_REQUEST: 0,
          WORK_REPORT: 0,
          PROCUREMENT_EXPENSE: 0,
        },
      },
    }),
    getActorAccess: async () => ({
      ok: true,
      data: {
        app_user_id: APP_USER_ID,
        display_name: "Admin",
        employee_code: "HRP0001",
        is_full_admin: true,
        is_config_admin: true,
        is_finance_reviewer: false,
        is_bod_approver: false,
        is_auditor: false,
        can_config_workflows: true,
        can_view_all_monitoring: true,
        roles: ["APPROVAL_CONFIG_ADMIN"],
      },
    }),
    listTemplates: async () => ({
      ok: true,
      data: [
        {
          template_id: TEMPLATE_ID,
          template_code: "PROCUREMENT_EXPENSE",
          name: "Mua sắm & Chi tiêu",
          description: null,
          is_spending_flow: true,
          allow_worker_requester: false,
          active_version_id: VERSION_ID,
          active_version_no: 1,
          form_schema: {},
          is_active: true,
          created_at: TS,
          updated_at: TS,
        },
      ],
    }),
    listTemplateVersions: async () => ({
      ok: true,
      data: {
        template: {
          template_id: TEMPLATE_ID,
          template_code: "PROCUREMENT_EXPENSE",
          name: "Mua sắm & Chi tiêu",
          description: null,
          is_spending_flow: true,
          allow_worker_requester: false,
          active_version_id: VERSION_ID,
          active_version_no: 1,
          form_schema: {},
          is_active: true,
          created_at: TS,
          updated_at: TS,
        },
        versions: [
          {
            version_id: VERSION_ID,
            template_id: TEMPLATE_ID,
            version_no: 1,
            title: "v1",
            status: "PUBLISHED",
            nodes_json: makeSampleNodes(),
            created_at: TS,
            updated_at: TS,
            published_at: TS,
          },
        ],
      },
    }),
    upsertDraftVersion: async (input) => ({
      ok: true,
      data: {
        version_id: input.version_id ?? VERSION_ID,
        template_id: input.template_id,
        version_no: 2,
        title: input.title,
        status: "DRAFT",
        nodes_json: input.nodes_json,
        created_at: TS,
        updated_at: TS,
        published_at: null,
      },
    }),
    publishVersion: async () => ({
      ok: true,
      data: {
        version_id: VERSION_ID,
        template_id: TEMPLATE_ID,
        version_no: 2,
        title: "v2",
        status: "PUBLISHED",
        nodes_json: makeSampleNodes(),
        created_at: TS,
        updated_at: TS,
        published_at: TS,
      },
    }),
    dryRunVersion: async () => ({
      ok: true,
      data: {
        version_id: VERSION_ID,
        template_code: "PROCUREMENT_EXPENSE",
        steps: [
          {
            node_key: "bod_approve",
            node_position: 1,
            title: "BoD duyệt",
            node_type: "APPROVAL",
            requires_bod_role: true,
            consensus_mode: "PARALLEL_ANY",
            will_run: true,
            skip_reason: null,
            assignees: [
              {
                app_user_id: DELEGATE_ID,
                display_name: "Giám đốc B",
                employee_code: "HRP0002",
                delegated_from_app_user_id: null,
                resolved_source_kind: "MODULE_ROLE",
              },
            ],
          },
        ],
      },
    }),
    listAssigneeDirectory: async () => ({
      ok: true,
      data: {
        users: [
          {
            app_user_id: APP_USER_ID,
            display_name: "Nguyễn Văn A",
            employee_code: "HRP0010",
            department_name: "Tuyển dụng",
          },
        ],
        groups: [{ group_id: DELEGATE_ID, code: "BOD", name: "Ban Giám Đốc" }],
        module_roles: [{ module_code: "approvals", role_code: "APPROVAL_BOD_APPROVER", label: "BoD" }],
      },
    }),
    createOrUpdateRequest: async (input) => ({
      ok: true,
      data: makeRequestRecord({
        title: input.title ?? "Mua máy in",
        amount_vnd: String(input.amount_vnd),
      }),
    }),
    submitRequest: async () => ({
      ok: true,
      data: {
        request: makeRequestRecord({
          status: "IN_PROGRESS",
          current_node_key: "bod_approve",
          current_node_title: "BoD duyệt",
          current_node_type: "APPROVAL",
          version: 2,
        }),
        new_task_assignee_ids: [DELEGATE_ID],
      },
    }),
    withdrawRequest: async () => ({
      ok: true,
      data: makeRequestRecord({ status: "WITHDRAWN", version: 2 }),
    }),
    getRequestDetail: async () => ({
      ok: true,
      data: {
        request: makeRequestRecord({ status: "IN_PROGRESS", version: 2 }),
        iterations: [
          {
            iteration_id: VERSION_ID,
            iteration_no: 1,
            status: "IN_PROGRESS",
            submitted_at: TS,
            completed_at: null,
            summary: null,
          },
        ],
        tasks: [makeTaskRecord()],
        events: [
          {
            event_id: TEMPLATE_ID,
            event_type: "SUBMITTED",
            actor_kind: "HUMAN",
            actor_app_user_id: APP_USER_ID,
            actor_name: "Nguyễn Văn A",
            node_key: null,
            note: null,
            payload: {},
            created_at: TS,
          },
        ],
        attachments: [
          {
            attachment_id: ATTACHMENT_ID,
            request_id: REQUEST_ID,
            task_id: null,
            attachment_kind: "QUOTATION",
            file_name: "bao-gia.pdf",
            mime_type: "application/pdf",
            byte_size: 1024,
            sha256: "a".repeat(64),
            uploaded_by_app_user_id: APP_USER_ID,
            uploaded_by_name: "Nguyễn Văn A",
            created_at: TS,
          },
        ],
        child_requests: [],
        my_pending_task: makeTaskRecord(),
        allowed_actions: ["APPROVE", "REQUEST_CHANGES", "REJECT"],
      },
    }),
    decideTask: async () => ({
      ok: true,
      data: {
        request: makeRequestRecord({ status: "COMPLETED", version: 3 }),
        task: makeTaskRecord({ status: "APPROVED", decided_at: TS }),
        child_supplement_request_id: null,
        new_task_assignee_ids: [],
      },
    }),
    addComment: async (input) => ({
      ok: true,
      data: {
        event_id: TEMPLATE_ID,
        event_type: "COMMENT",
        actor_kind: "HUMAN",
        actor_app_user_id: APP_USER_ID,
        actor_name: "Nguyễn Văn A",
        node_key: null,
        note: input.note,
        payload: {},
        created_at: TS,
      },
    }),
    registerAttachment: async (input) => ({
      ok: true,
      data: {
        attachment_id: ATTACHMENT_ID,
        request_id: input.request_id,
        task_id: input.task_id,
        attachment_kind: input.attachment_kind,
        file_name: input.file_name,
        mime_type: input.mime_type,
        storage_key: input.storage_key,
        byte_size: input.byte_size,
        sha256: input.sha256,
        uploaded_by_app_user_id: APP_USER_ID,
        uploaded_by_name: "Nguyễn Văn A",
        created_at: TS,
      },
    }),
    getAttachmentMeta: async () => ({
      ok: true,
      data: {
        attachment_id: ATTACHMENT_ID,
        request_id: REQUEST_ID,
        task_id: null,
        attachment_kind: "QUOTATION",
        file_name: "bao-gia.pdf",
        mime_type: "application/pdf",
        storage_key: `staging/approvals/${REQUEST_ID}/${ATTACHMENT_ID}.pdf`,
        byte_size: 37,
        sha256: "b".repeat(64),
        uploaded_by_app_user_id: APP_USER_ID,
        uploaded_by_name: "Nguyễn Văn A",
        created_at: TS,
      },
    }),
    deleteAttachment: async () => ({
      ok: true,
      data: {
        deleted: true,
        attachment_id: ATTACHMENT_ID,
        storage_key: `staging/approvals/${REQUEST_ID}/${ATTACHMENT_ID}.pdf`,
      },
    }),
    listDelegations: async () => ({ ok: true, data: [] }),
    upsertDelegation: async (input) => ({
      ok: true,
      data: {
        delegation_id: TEMPLATE_ID,
        delegator_app_user_id: APP_USER_ID,
        delegator_name: "Nguyễn Văn A",
        delegate_app_user_id: input.delegate_app_user_id,
        delegate_name: "Trần Thị B",
        template_code: input.template_code,
        valid_from: input.valid_from,
        valid_to: input.valid_to,
        reason: input.reason,
        is_active: input.action !== "REVOKE",
        created_at: TS,
        updated_at: TS,
      },
    }),
    listNotifications: async () => ({
      ok: true,
      data: { unread_count: 1, items: [] },
    }),
    markNotificationsRead: async () => ({
      ok: true,
      data: { unread_count: 0, marked_count: 1 },
    }),
    resolvePushTargets: async () => ({ ok: true, data: [] }),
    ...repoOverrides,
  };

  return {
    pushCalls,
    storageCalls,
    dependencies: {
      resolveSession: async () => ({
        actor: { ok: true, actor: makeInternalActor() },
        response_headers: {},
      }),
      repository,
      storage: extra.storage ?? defaultStorage,
      dispatchPush:
        extra.dispatchPush ??
        (async (input) => {
          pushCalls.push(input);
        }),
    },
  };
}

test("Workflow validator & run_if_json: BoD guardrail, operator whitelist, depth limit, and evaluation", () => {
  const valid = validateWorkflowNodes(makeSampleNodes(), { isSpendingFlow: true });
  assert.equal(valid.ok, true);

  // Missing BoD on spending flow -> APPROVAL_SPENDING_REQUIRES_BOD
  const noBod = validateWorkflowNodes(
    makeSampleNodes({ bod: { requires_bod_role: false } }),
    { isSpendingFlow: true },
  );
  assert.equal(noBod.ok, false);
  assert.equal(noBod.code, "APPROVAL_SPENDING_REQUIRES_BOD");

  // BoD placed AFTER ACTION_DISBURSE -> APPROVAL_SPENDING_REQUIRES_BOD
  const bodAfterDisburse = validateWorkflowNodes(
    [makeSampleNodes()[2], makeSampleNodes()[1]],
    { isSpendingFlow: true },
  );
  assert.equal(bodAfterDisburse.ok, false);
  assert.equal(bodAfterDisburse.code, "APPROVAL_SPENDING_REQUIRES_BOD");

  // Non-spending flow allowed without BoD
  const nonSpending = validateWorkflowNodes([makeSampleNodes()[0]], { isSpendingFlow: false });
  assert.equal(nonSpending.ok, true);

  // run_if_json whitelist & depth limit
  const goodRule = {
    and: [
      { ">": [{ var: "amount_vnd" }, 0] },
      { "==": [{ var: "settlement_mode" }, "RECEIPT_SETTLEMENT"] },
    ],
  };
  assert.equal(validateRunIfJson(goodRule).ok, true);
  assert.equal(
    evaluateRunIfJson(goodRule, { amount_vnd: 500000, settlement_mode: "RECEIPT_SETTLEMENT" }),
    true,
  );
  assert.equal(
    evaluateRunIfJson(goodRule, { amount_vnd: 0, settlement_mode: "RECEIPT_SETTLEMENT" }),
    false,
  );

  // Disallowed operator
  assert.equal(validateRunIfJson({ eval: ["1+1"] }).ok, false);

  // Depth > 8 rejected
  let deep = { "==": [{ var: "a" }, 1] };
  for (let i = 0; i < 9; i += 1) {
    deep = { not: deep };
  }
  assert.equal(validateRunIfJson(deep).ok, false);
});

test("Attachment sanitization & R2 storage: image WebP re-encode, PDF accepted, SVG/script blocked, orphan cleanup, ETag/304", async () => {
  const pngBytes = await sharp({
    create: { width: 16, height: 16, channels: 3, background: { r: 20, g: 120, b: 200 } },
  })
    .png()
    .toBuffer();

  const imgOut = await sanitizeApprovalAttachment({
    bytes: pngBytes,
    declaredMimeType: "image/png",
  });
  assert.equal(imgOut.mimeType, "image/webp");
  assert.equal(imgOut.ext, "webp");
  assert.equal(imgOut.sha256.length, 64);

  const pdfBytes = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n");
  const pdfOut = await sanitizeApprovalAttachment({
    bytes: pdfBytes,
    declaredMimeType: "application/pdf",
  });
  assert.equal(pdfOut.mimeType, "application/pdf");
  assert.equal(pdfOut.ext, "pdf");

  // Polyglot PNG + <script blocked
  const polyglot = Buffer.concat([pngBytes, Buffer.from("<script>alert(1)</script>")]);
  await assert.rejects(
    () => sanitizeApprovalAttachment({ bytes: polyglot, declaredMimeType: "image/png" }),
    (err) => err.code === "APPROVAL_ATTACHMENT_INVALID",
  );

  // SVG blocked
  await assert.rejects(
    () =>
      sanitizeApprovalAttachment({
        bytes: Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>"),
        declaredMimeType: "image/svg+xml",
      }),
    (err) => err.code === "APPROVAL_ATTACHMENT_INVALID",
  );

  // S3 orphan cleanup when DB registerAttachment fails
  const dFail = makeDeps({
    registerAttachment: async () => ({ ok: false, code: "APPROVAL_FORBIDDEN" }),
  });
  const form = new FormData();
  form.append("file", new File([pdfBytes], "hoa-don.pdf", { type: "application/pdf" }));
  form.append("attachment_kind", "SETTLEMENT_INVOICE");
  const uploadFailRes = await handleUploadApprovalAttachment(
    new Request(`https://bi.hrpartner.vn/api/approvals/requests/${REQUEST_ID}/attachments`, {
      method: "POST",
      headers: { host: "bi.hrpartner.vn", origin: "https://bi.hrpartner.vn" },
      body: form,
    }),
    REQUEST_ID,
    dFail.dependencies,
  );
  assert.equal(uploadFailRes.status, 403);
  assert.equal(dFail.storageCalls[0][0], "put");
  assert.equal(dFail.storageCalls[1][0], "delete");

  // Upload success never leaks storage_key
  const dOk = makeDeps();
  const formOk = new FormData();
  formOk.append("file", new File([pdfBytes], "bao-gia.pdf", { type: "application/pdf" }));
  const uploadOkRes = await handleUploadApprovalAttachment(
    new Request(`https://bi.hrpartner.vn/api/approvals/requests/${REQUEST_ID}/attachments`, {
      method: "POST",
      headers: { host: "bi.hrpartner.vn", origin: "https://bi.hrpartner.vn" },
      body: formOk,
    }),
    REQUEST_ID,
    dOk.dependencies,
  );
  assert.equal(uploadOkRes.status, 201);
  const uploadJson = await uploadOkRes.json();
  assert.equal(uploadJson.ok, true);
  assert.equal("storage_key" in uploadJson.data.attachment, false);

  // Download returns 200 with ETag & 304 on If-None-Match
  const downloadRes = await handleDownloadApprovalAttachment(
    new Request(
      `https://bi.hrpartner.vn/api/approvals/requests/${REQUEST_ID}/attachments/${ATTACHMENT_ID}`,
    ),
    REQUEST_ID,
    ATTACHMENT_ID,
    dOk.dependencies,
  );
  assert.equal(downloadRes.status, 200);
  assert.equal(downloadRes.headers.get("etag"), `"${"b".repeat(64)}"`);

  const notModRes = await handleDownloadApprovalAttachment(
    new Request(
      `https://bi.hrpartner.vn/api/approvals/requests/${REQUEST_ID}/attachments/${ATTACHMENT_ID}`,
      { headers: { "if-none-match": `"${"b".repeat(64)}"` } },
    ),
    REQUEST_ID,
    ATTACHMENT_ID,
    dOk.dependencies,
  );
  assert.equal(notModRes.status, 304);

  // Delete strips storage_key and removes object from S3
  const delRes = await handleDeleteApprovalAttachment(
    new Request(
      `https://bi.hrpartner.vn/api/approvals/requests/${REQUEST_ID}/attachments/${ATTACHMENT_ID}`,
      { method: "DELETE", headers: { host: "bi.hrpartner.vn", origin: "https://bi.hrpartner.vn" } },
    ),
    REQUEST_ID,
    ATTACHMENT_ID,
    dOk.dependencies,
  );
  assert.equal(delRes.status, 200);
  const delJson = await delRes.json();
  assert.equal("storage_key" in delJson.data, false);
  assert.ok(dOk.storageCalls.some((c) => c[0] === "delete"));

  // Storage factory returns unavailable when R2 env missing
  const unavail = createApprovalAttachmentStorage({});
  assert.equal(unavail.available(), false);
  assert.equal(APPROVAL_ATTACHMENT_MAX_BYTES, 15 * 1024 * 1024);
});

test("Push bridge: 0-PII scrubbing, fail-open when disabled, and dead-token deactivation", async () => {
  const deactivatedTokens = [];
  const fcmBodies = [];

  const disabledOutcome = await dispatchApprovalTaskPush(
    {
      request_id: REQUEST_ID,
      request_code: "DX-2026-000001",
      title: "Phiếu ứng lương 0987654321",
      current_node_title: "BoD duyệt",
      assignee_app_user_ids: [DELEGATE_ID],
    },
    {
      approvalRepository: {
        resolvePushTargets: async () => ({ ok: true, data: [] }),
      },
      env: { PUSH_NOTIFICATIONS_ENABLED: "false" },
    },
  );
  assert.equal(disabledOutcome.enabled, false);

  const outcome = await dispatchApprovalTaskPush(
    {
      request_id: REQUEST_ID,
      request_code: "DX-2026-000001",
      title: "Chi hộ NV 038123456789 SĐT 0987654321",
      current_node_title: "BoD duyệt",
      assignee_app_user_ids: [DELEGATE_ID],
    },
    {
      approvalRepository: {
        resolvePushTargets: async () => ({
          ok: true,
          data: [
            {
              app_user_id: DELEGATE_ID,
              platform: "android_fcm",
              device_id: "dev-1",
              push_token: "fcm-token-dead",
              apns_environment: "production",
              app_bundle_id: "com.aistudio.minibi.hrpbia",
            },
          ],
        }),
      },
      pushRepository: {
        deactivatePushTokens: async (tokens) => {
          deactivatedTokens.push(...tokens);
          return { ok: true, data: tokens.length };
        },
      },
      env: {
        PUSH_NOTIFICATIONS_ENABLED: "true",
        FCM_PROJECT_ID: "demo-proj",
        FCM_CLIENT_EMAIL: "push@demo-proj.iam.gserviceaccount.com",
        FCM_PRIVATE_KEY: (await import("node:crypto"))
          .generateKeyPairSync("rsa", { modulusLength: 2048 })
          .privateKey.export({ type: "pkcs8", format: "pem" })
          .toString(),
      },
      fetchImpl: async (url, init) => {
        if (String(url).includes("oauth2.googleapis.com")) {
          return new Response(JSON.stringify({ access_token: "tok-123", expires_in: 3600 }), {
            status: 200,
          });
        }
        fcmBodies.push(JSON.parse(String(init.body)));
        return new Response(
          JSON.stringify({ error: { details: [{ errorCode: "UNREGISTERED" }] } }),
          { status: 404 },
        );
      },
    },
  );

  assert.equal(outcome.enabled, true);
  assert.equal(outcome.attempted, 1);
  assert.equal(outcome.deactivated, 1);
  assert.deepEqual(deactivatedTokens, ["fcm-token-dead"]);
  assert.equal(fcmBodies[0].message.data.title.includes("038123456789"), false);
  assert.equal(fcmBodies[0].message.data.title.includes("0987654321"), false);
});

test("Phase 2 routes, guards, error mapping, and portal host isolation", async () => {
  // Public portal denies admin & Phase 2 endpoints
  for (const p of [
    "/admin/approvals",
    "/api/admin/approvals/assignee-directory",
    "/api/approvals/requests",
    "/api/approvals/delegations",
    "/api/approvals/notifications",
  ]) {
    assert.equal(portalRoute("hrpartner.vn", p), "deny", `public-jobs deny ${p}`);
    assert.equal(portalRoute("bi.hrpartner.vn", p), "staff", `bi staff ${p}`);
  }

  const d = makeDeps();

  // CSRF rejected
  const csrfRes = await handleCreateApprovalRequest(
    new Request("https://bi.hrpartner.vn/api/approvals/requests", {
      method: "POST",
      headers: { host: "bi.hrpartner.vn", origin: "https://evil.example", "content-type": "application/json" },
      body: JSON.stringify({ template_code: "PROCUREMENT_EXPENSE", title: "Test", amount_vnd: 1000 }),
    }),
    d.dependencies,
  );
  assert.equal(csrfRes.status, 403);
  assert.equal((await csrfRes.json()).code, "CSRF_REJECTED");

  // Disallowed client authority field in JSON body
  const authFieldRes = await handleCreateApprovalRequest(
    sameOriginJsonReq("https://bi.hrpartner.vn/api/approvals/requests", "POST", {
      template_code: "PROCUREMENT_EXPENSE",
      title: "Test",
      app_user_id: DELEGATE_ID,
    }),
    d.dependencies,
  );
  assert.equal(authFieldRes.status, 400);
  assert.equal((await authFieldRes.json()).code, "CLIENT_AUTHORITY_FIELD_FORBIDDEN");

  // Idempotency-Key header mismatch
  const idemRes = await handleSubmitApprovalRequest(
    sameOriginJsonReq(
      `https://bi.hrpartner.vn/api/approvals/requests/${REQUEST_ID}/submit`,
      "POST",
      { expected_version: 1, idempotency_key: IDEM_KEY },
      { "idempotency-key": DELEGATE_ID },
    ),
    REQUEST_ID,
    d.dependencies,
  );
  assert.equal(idemRes.status, 400);
  assert.equal((await idemRes.json()).code, "IDEMPOTENCY_KEY_MISMATCH");

  // Create, update, get detail, submit (triggers push fail-open), withdraw, comment, decide
  const createRes = await handleCreateApprovalRequest(
    sameOriginJsonReq("https://bi.hrpartner.vn/api/approvals/requests", "POST", {
      template_code: "PROCUREMENT_EXPENSE",
      title: "Mua laptop",
      amount_vnd: 18000000,
      settlement_mode: "RECEIPT_SETTLEMENT",
      idempotency_key: IDEM_KEY,
    }),
    d.dependencies,
  );
  assert.equal(createRes.status, 201);

  const patchRes = await handleUpdateApprovalRequest(
    sameOriginJsonReq(`https://bi.hrpartner.vn/api/approvals/requests/${REQUEST_ID}`, "PATCH", {
      expected_version: 1,
      title: "Mua laptop mới",
      amount_vnd: 19000000,
    }),
    REQUEST_ID,
    d.dependencies,
  );
  assert.equal(patchRes.status, 200);

  const detailRes = await handleGetApprovalRequestDetail(
    new Request(`https://bi.hrpartner.vn/api/approvals/requests/${REQUEST_ID}`),
    REQUEST_ID,
    d.dependencies,
  );
  assert.equal(detailRes.status, 200);
  const detailJson = await detailRes.json();
  assert.equal("storage_key" in detailJson.data.attachments[0], false);

  // Submit triggers push even when push dispatcher throws (fail-open)
  const dPushThrow = makeDeps(
    {},
    {
      dispatchPush: async () => {
        throw new Error("FCM down");
      },
    },
  );
  const submitRes = await handleSubmitApprovalRequest(
    sameOriginJsonReq(`https://bi.hrpartner.vn/api/approvals/requests/${REQUEST_ID}/submit`, "POST", {
      expected_version: 1,
    }),
    REQUEST_ID,
    dPushThrow.dependencies,
  );
  assert.equal(submitRes.status, 200);

  const withdrawRes = await handleWithdrawApprovalRequest(
    sameOriginJsonReq(`https://bi.hrpartner.vn/api/approvals/requests/${REQUEST_ID}/withdraw`, "POST", {
      expected_version: 2,
      note: "Nhập lại sau",
    }),
    REQUEST_ID,
    d.dependencies,
  );
  assert.equal(withdrawRes.status, 200);

  const commentRes = await handleAddApprovalComment(
    sameOriginJsonReq(`https://bi.hrpartner.vn/api/approvals/requests/${REQUEST_ID}/comments`, "POST", {
      note: "Đã kiểm tra báo giá",
    }),
    REQUEST_ID,
    d.dependencies,
  );
  assert.equal(commentRes.status, 201);

  const decideRes = await handleDecideApprovalTask(
    sameOriginJsonReq(
      `https://bi.hrpartner.vn/api/approvals/requests/${REQUEST_ID}/tasks/${TASK_ID}/decision`,
      "POST",
      {
        expected_version: 2,
        action: "DISBURSE",
        note: "Đã chuyển khoản",
        payload: {
          disbursed_amount_vnd: 18000000,
          disbursement_method: "BANK_TRANSFER",
          disbursement_reference: "UNC-001",
          early_close_on_disburse: true,
        },
      },
    ),
    REQUEST_ID,
    TASK_ID,
    d.dependencies,
  );
  assert.equal(decideRes.status, 200);

  // Reject missing note on REJECT/REQUEST_CHANGES
  assert.equal(
    parseDecideTaskBody({ expected_version: 1, action: "REJECT" }).ok,
    false,
  );

  // Templates, Delegations, Notifications, Admin Builder
  assert.equal(
    (
      await handleListApprovalTemplates(
        new Request("https://bi.hrpartner.vn/api/approvals/templates"),
        d.dependencies,
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await handleListApprovalDelegations(
        new Request("https://bi.hrpartner.vn/api/approvals/delegations"),
        d.dependencies,
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await handleUpsertApprovalDelegation(
        sameOriginJsonReq("https://bi.hrpartner.vn/api/approvals/delegations", "POST", {
          delegate_app_user_id: DELEGATE_ID,
          valid_from: "2026-12-15",
          valid_to: "2026-12-20",
          reason: "Nghỉ phép",
        }),
        d.dependencies,
      )
    ).status,
    200,
  );
  assert.equal(
    parseUpsertDelegationBody({
      delegate_app_user_id: DELEGATE_ID,
      valid_from: "2026-12-20",
      valid_to: "2026-12-15",
    }).ok,
    false,
  );
  assert.equal(
    (
      await handleListApprovalNotifications(
        new Request("https://bi.hrpartner.vn/api/approvals/notifications?limit=20"),
        d.dependencies,
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await handleMarkApprovalNotificationsRead(
        sameOriginJsonReq("https://bi.hrpartner.vn/api/approvals/notifications", "POST", {
          mark_all: true,
        }),
        d.dependencies,
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await handleListAdminApprovalVersions(
        new Request(`https://bi.hrpartner.vn/api/admin/approvals/templates/${TEMPLATE_ID}/versions`),
        TEMPLATE_ID,
        d.dependencies,
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await handleUpsertAdminApprovalVersion(
        sameOriginJsonReq(
          `https://bi.hrpartner.vn/api/admin/approvals/templates/${TEMPLATE_ID}/versions`,
          "POST",
          { title: "v2", nodes_json: makeSampleNodes() },
        ),
        TEMPLATE_ID,
        d.dependencies,
      )
    ).status,
    201,
  );
  assert.equal(
    (
      await handlePublishAdminApprovalVersion(
        new Request(
          `https://bi.hrpartner.vn/api/admin/approvals/templates/${TEMPLATE_ID}/versions/${VERSION_ID}/publish`,
          { method: "POST", headers: { host: "bi.hrpartner.vn", origin: "https://bi.hrpartner.vn" } },
        ),
        TEMPLATE_ID,
        VERSION_ID,
        d.dependencies,
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await handleDryRunAdminApprovalVersion(
        sameOriginJsonReq(
          `https://bi.hrpartner.vn/api/admin/approvals/templates/${TEMPLATE_ID}/versions/${VERSION_ID}/dry-run`,
          "POST",
          { context: { amount_vnd: 5000000 } },
        ),
        TEMPLATE_ID,
        VERSION_ID,
        d.dependencies,
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await handleGetAdminApprovalAssigneeDirectory(
        new Request("https://bi.hrpartner.vn/api/admin/approvals/assignee-directory"),
        d.dependencies,
      )
    ).status,
    200,
  );

  // Counts projector accepts Phase 2 dynamic template keys in by_source
  const projectedCounts = projectApprovalCountsResult({
    action_required_total: 3,
    my_submitted_open: 1,
    monitoring_total: 5,
    by_source: {
      SALARY_ADVANCE: 0,
      LEAVE_REQUEST: 1,
      ATTENDANCE_EXPLANATION: 0,
      CRM_DISPUTE: 0,
      CHANGE_REQUEST: 0,
      WORK_REPORT: 0,
      PROCUREMENT_EXPENSE: 2,
      STAFF_SALARY_ADVANCE: 0,
    },
  });
  assert.equal(projectedCounts?.by_source.PROCUREMENT_EXPENSE, 2);

  // Error classification for Phase 2 SQL errors
  for (const [sqlErr, expectedCode, expectedStatus] of [
    [{ code: "22023", message: "APPROVAL_SPENDING_REQUIRES_BOD" }, "APPROVAL_SPENDING_REQUIRES_BOD", 400],
    [{ code: "22023", message: "APPROVAL_NODE_UNRESOLVED" }, "APPROVAL_NODE_UNRESOLVED", 400],
    [{ code: "22023", message: "APPROVAL_DELEGATION_CYCLE" }, "APPROVAL_DELEGATION_CYCLE", 400],
    [{ code: "40001", message: "VERSION_CONFLICT" }, "VERSION_CONFLICT", 409],
    [{ code: "PT409", message: "stale row version" }, "VERSION_CONFLICT", 409],
    [{ code: "22023", message: "IDEMPOTENCY_CONFLICT" }, "IDEMPOTENCY_CONFLICT", 409],
  ]) {
    assert.equal(classifyApprovalError(sqlErr), expectedCode);
    assert.equal(approvalHttpStatusForError(expectedCode), expectedStatus);
    assert.ok(approvalErrorMessage(expectedCode).length >= 10);
    const errRepo = createApprovalRepository(async () => ({ data: null, error: sqlErr }));
    const errRes = await handlePublishAdminApprovalVersion(
      new Request(
        `https://bi.hrpartner.vn/api/admin/approvals/templates/${TEMPLATE_ID}/versions/${VERSION_ID}/publish`,
        { method: "POST", headers: { host: "bi.hrpartner.vn", origin: "https://bi.hrpartner.vn" } },
      ),
      TEMPLATE_ID,
      VERSION_ID,
      makeDeps(errRepo).dependencies,
    );
    assert.equal(errRes.status, expectedStatus);
  }
});

test("Phase 2 live SQL RPC payload compatibility: templates, versions, detail, compact decide task, delegations, custom template filter & DB blueprint serialization", async () => {
  // 1. Live SQL approval_list_templates_v1 payload (`code`, `active`, `requires_bod_approval`, `published_version`)
  const templates = projectApprovalTemplatesResult({
    templates: [
      {
        template_id: TEMPLATE_ID,
        code: "PROJECT_SMALL_EXPENSE",
        name: "Chi vận hành dự án theo hạn mức",
        description: "Khoản chi dưới 5 triệu tự bỏ qua BoD",
        category: "OPERATIONS",
        requires_bod_approval: false,
        supports_settlement: false,
        supports_project_scope: true,
        active: true,
        published_version: {
          version_id: VERSION_ID,
          version_number: 2,
          status: "PUBLISHED",
          title: "v2",
          nodes_json: [],
          blueprint_json: {
            nodes: [],
            form_schema: [{ key: "expense_purpose", type: "text", label: "Mục đích" }],
          },
          published_at: TS,
        },
        draft_version_count: 0,
        updated_at: TS,
      },
    ],
  });
  assert.ok(templates && templates.length === 1);
  assert.equal(templates[0].template_code, "PROJECT_SMALL_EXPENSE");
  assert.equal(templates[0].is_spending_flow, false);
  assert.equal(templates[0].is_active, true);
  assert.equal(templates[0].active_version_id, VERSION_ID);
  assert.equal(templates[0].active_version_no, 2);

  // 2. Live SQL approval_admin_list_versions_v1 payload (`version_number`, `assignee_spec`)
  const versionsRes = projectApprovalTemplateVersionsResult({
    template: {
      template_id: TEMPLATE_ID,
      code: "PROJECT_SMALL_EXPENSE",
      name: "Chi vận hành dự án theo hạn mức",
      description: "",
      category: "OPERATIONS",
      requires_bod_approval: false,
      supports_settlement: false,
      supports_project_scope: true,
      active: true,
    },
    versions: [
      {
        version_id: VERSION_ID,
        template_id: TEMPLATE_ID,
        version_number: 1,
        status: "PUBLISHED",
        title: "v1",
        nodes_json: [
          {
            node_position: 1,
            node_key: "pm_confirm",
            title: "QLDA xác nhận",
            node_type: "APPROVAL",
            consensus_mode: "PARALLEL_ANY",
            requires_bod_role: false,
            allow_self_approve: false,
            run_if_json: null,
            assignee_spec: { source: "PROJECT_MANAGER", fallback_policy: "ADMIN_FALLBACK" },
          },
          {
            node_position: 2,
            node_key: "bod_over_limit",
            title: "Ban Giám đốc duyệt vượt hạn mức",
            node_type: "APPROVAL",
            consensus_mode: "PARALLEL_ANY",
            requires_bod_role: true,
            allow_self_approve: false,
            run_if_json: { ">=": [{ var: "amount_vnd" }, 5000000] },
            assignee_spec: {
              source: "MODULE_ROLE",
              module_code: "approvals",
              role_code: "APPROVAL_BOD_APPROVER",
              fallback_policy: "ADMIN_FALLBACK",
            },
          },
        ],
        blueprint_json: { settings: { resubmit_mode: "RESUME_AT_NODE" }, nodes: [] },
        published_at: TS,
        created_at: TS,
        updated_at: TS,
      },
    ],
  });
  assert.ok(versionsRes && versionsRes.versions.length === 1);
  assert.equal(versionsRes.versions[0].version_no, 1);
  assert.equal(versionsRes.versions[0].nodes_json[0].assignee_policy?.source, "PROJECT_MANAGER");
  assert.equal(versionsRes.versions[0].nodes_json[1].assignee_policy?.role_code, "APPROVAL_BOD_APPROVER");

  // 3. Live SQL approval_get_request_detail_v1 payload (`form_data_json`, `iteration_number`, `trigger_kind`, `decision_comment`, `comment_text`, `payload_json`)
  const detail = projectApprovalRequestDetailResult({
    request: {
      ...makeRequestRecord({ form_data: undefined }),
      form_data_json: { reason: "Thuê xe ca đêm", settlement_mode: "NONE" },
    },
    iterations: [
      {
        iteration_id: VERSION_ID,
        iteration_number: 1,
        trigger_kind: "INITIAL_SUBMIT",
        entry_node_key: "pm_confirm",
        started_by_app_user_id: APP_USER_ID,
        snapshot_amount_vnd: "7200000",
        created_at: TS,
      },
    ],
    tasks: [
      {
        task_id: TASK_ID,
        iteration_number: 1,
        node_key: "pm_confirm",
        node_position: 1,
        node_title: "QLDA xác nhận",
        node_type: "APPROVAL",
        consensus_mode: "PARALLEL_ANY",
        status: "APPROVED",
        assignee_app_user_id: DELEGATE_ID,
        assignee_name: "QLDA A",
        assignee_code: "HRP0008",
        original_assignee_app_user_id: null,
        resolved_source_kind: "PROJECT_MANAGER",
        skip_reason: null,
        due_at: null,
        decided_at: TS,
        decision_comment: "Đồng ý",
      },
    ],
    events: [
      {
        event_id: ATTACHMENT_ID,
        iteration_number: 1,
        task_id: TASK_ID,
        event_type: "TASK_APPROVED",
        actor_app_user_id: DELEGATE_ID,
        actor_name: "QLDA A",
        node_key: "pm_confirm",
        comment_text: "Đồng ý",
        payload_json: { action: "APPROVE" },
        created_at: TS,
      },
    ],
    attachments: [],
    child_requests: [
      {
        request_id: VERSION_ID,
        request_code: "DX-2026-000099",
        title: "Bổ sung vượt mức",
        status: "IN_PROGRESS",
        amount_vnd: "500000",
        created_at: TS,
      },
    ],
    my_pending_task: {
      task_id: TASK_ID,
      node_key: "bod_over_limit",
      node_title: "BoD duyệt",
      node_type: "APPROVAL",
      consensus_mode: "PARALLEL_ANY",
      status: "PENDING",
    },
    allowed_actions: ["APPROVE", "REQUEST_CHANGES", "REJECT", "COMMENT"],
  });
  assert.ok(detail);
  assert.equal(detail.request.form_data.reason, "Thuê xe ca đêm");
  assert.equal(detail.iterations[0].iteration_no, 1);
  assert.equal(detail.tasks[0].decision_note, "Đồng ý");
  assert.equal(detail.events[0].note, "Đồng ý");
  assert.equal(detail.child_requests[0].template_code, "PROCUREMENT_EXPENSE");

  // 4. Compact SQL approval_decide_task_v1 task envelope + comment_text event + revoked delegation status
  const decided = projectApprovalDecideTaskResult({
    request: makeRequestRecord({ status: "IN_PROGRESS", current_node_key: "accountant_disburse" }),
    task: {
      task_id: TASK_ID,
      status: "APPROVED",
      decision_comment: "Đã duyệt",
      decided_by_app_user_id: APP_USER_ID,
      decided_at: TS,
    },
    child_supplement_request_id: null,
    new_task_assignee_ids: [DELEGATE_ID],
  });
  assert.ok(decided && decided.task?.status === "APPROVED" && decided.task.decision_note === "Đã duyệt");

  const commentEvent = projectApprovalEventEnvelope({
    event: {
      event_id: ATTACHMENT_ID,
      event_type: "COMMENT_ADDED",
      actor_app_user_id: APP_USER_ID,
      actor_name: "Admin",
      comment_text: "Ghi chú thực tế",
      created_at: TS,
    },
  });
  assert.ok(commentEvent && commentEvent.note === "Ghi chú thực tế");

  const revokedDel = projectApprovalDelegationRecord({
    delegation_id: ATTACHMENT_ID,
    delegator_app_user_id: APP_USER_ID,
    delegate_app_user_id: DELEGATE_ID,
    template_code: null,
    valid_from: "2026-12-15",
    valid_to: "2026-12-20",
    status: "REVOKED",
    reason: "Hủy ủy quyền",
    created_at: TS,
  });
  assert.ok(revokedDel && revokedDel.is_active === false);

  // 5. Custom template_code inbox filter + repository upsertDraftVersion DB serialization (`assignee_spec`)
  const customQuery = parseApprovalInboxQuery(
    new URL("https://bi.hrpartner.vn/api/approvals/inbox?tab=ACTION_REQUIRED&source_kind=PROJECT_SMALL_EXPENSE"),
  );
  assert.equal(customQuery.ok, true);
  if (customQuery.ok) {
    assert.equal(customQuery.value.source_kind, "PROJECT_SMALL_EXPENSE");
  }

  let capturedRpcArgs = null;
  const repo = createApprovalRepository(async (_name, args) => {
    capturedRpcArgs = args;
    return {
      data: {
        version: {
          version_id: VERSION_ID,
          template_id: TEMPLATE_ID,
          version_number: 2,
          status: "DRAFT",
          title: "Draft v2",
          nodes_json: args.p_nodes_json.nodes,
          blueprint_json: args.p_nodes_json,
          created_at: TS,
          updated_at: TS,
          published_at: null,
        },
      },
      error: null,
    };
  });
  const saved = await repo.upsertDraftVersion({
    auth_subject: AUTH_SUBJECT,
    app_user_id: APP_USER_ID,
    template_id: TEMPLATE_ID,
    version_id: null,
    title: "Draft v2",
    nodes_json: [
      ...makeSampleNodes(),
      {
        node_key: "ops_dept_review",
        title: "Phòng Vận hành xác nhận",
        node_type: "APPROVAL",
        requires_bod_role: false,
        consensus_mode: "PARALLEL_ANY",
        resubmit_mode: "RESUME_AT_NODE",
        sla_hours: 24,
        assignee_policy: {
          source: "DEPARTMENT_HEAD",
          department_code: "IT",
        },
        fallback_assignee_policy: null,
        run_if_json: null,
      },
    ],
  });
  assert.equal(saved.ok, true);
  assert.ok(capturedRpcArgs?.p_nodes_json?.nodes?.[0]?.assignee_spec?.source === "MODULE_ROLE");
  assert.equal(capturedRpcArgs?.p_nodes_json?.nodes?.[0]?.assignee_spec?.fallback_policy, "SPECIFIC_USERS");
  const lastSerializedNode = capturedRpcArgs?.p_nodes_json?.nodes?.at(-1);
  assert.equal(lastSerializedNode?.assignee_spec?.source, "DEPARTMENT_HEAD");
  assert.equal(lastSerializedNode?.assignee_spec?.department_code, "IT");
  if (saved.ok) {
    assert.equal(saved.data.nodes_json.at(-1)?.assignee_policy?.department_code, "IT");
  }

  // 6. Explicit APPROVAL_VERSION_NOT_DRAFT error classification & directory departments projection
  const notDraftRepo = createApprovalRepository(async () => ({
    data: null,
    error: { code: "22023", message: "APPROVAL_VERSION_NOT_DRAFT" },
  }));
  const pubErr = await notDraftRepo.publishVersion({
    auth_subject: AUTH_SUBJECT,
    app_user_id: APP_USER_ID,
    version_id: VERSION_ID,
  });
  assert.equal(pubErr.ok, false);
  if (!pubErr.ok) {
    assert.equal(pubErr.code, "APPROVAL_VERSION_NOT_DRAFT");
    assert.match(approvalErrorMessage(pubErr.code), /bản nháp/i);
  }

  // 7. Admin template active toggle & delete unused version error mapping
  const toggleRepo = createApprovalRepository(async (name, args) => {
    if (name === "approval_admin_set_template_active_v1") {
      return {
        data: {
          template: {
            template_id: TEMPLATE_ID,
            code: "PROCUREMENT_EXPENSE",
            name: "Đề xuất mua sắm / chi phí",
            description: "",
            requires_bod_approval: true,
            active: args.p_active,
            created_at: TS,
            updated_at: TS,
          },
        },
        error: null,
      };
    }
    if (name === "approval_admin_delete_version_v1") {
      return {
        data: { deleted: true, version_id: VERSION_ID, version_number: 4 },
        error: null,
      };
    }
    return { data: null, error: { code: "22023", message: "APPROVAL_VERSION_IN_USE" } };
  });
  const toggled = await toggleRepo.setTemplateActive?.({
    auth_subject: AUTH_SUBJECT,
    app_user_id: APP_USER_ID,
    template_id: TEMPLATE_ID,
    is_active: false,
  });
  assert.equal(toggled?.ok, true);
  if (toggled?.ok) {
    assert.equal(toggled.data.is_active, false);
  }
  const deletedVer = await toggleRepo.deleteVersion?.({
    auth_subject: AUTH_SUBJECT,
    app_user_id: APP_USER_ID,
    template_id: TEMPLATE_ID,
    version_id: VERSION_ID,
  });
  assert.equal(deletedVer?.ok, true);
  if (deletedVer?.ok) {
    assert.equal(deletedVer.data.deleted, true);
    assert.equal(deletedVer.data.version_no, 4);
  }

  const inUseRepo = createApprovalRepository(async () => ({
    data: null,
    error: { code: "22023", message: "APPROVAL_VERSION_IN_USE" },
  }));
  const inUseErr = await inUseRepo.deleteVersion?.({
    auth_subject: AUTH_SUBJECT,
    app_user_id: APP_USER_ID,
    template_id: TEMPLATE_ID,
    version_id: VERSION_ID,
  });
  assert.equal(inUseErr?.ok, false);
  if (inUseErr && !inUseErr.ok) {
    assert.equal(inUseErr.code, "APPROVAL_VERSION_IN_USE");
  }

  // 8. Custom approver groups CRUD + CUSTOM_GROUP serialization round-trip
  const customGroupId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const customGroupRepo = createApprovalRepository(async (name, args) => {
    if (name === "approval_admin_upsert_custom_group_v1") {
      return {
        data: {
          custom_group: {
            custom_group_id: args.p_custom_group_id ?? customGroupId,
            name: args.p_name,
            description: args.p_description,
            member_app_user_ids: args.p_member_app_user_ids,
            members: [
              {
                app_user_id: APP_USER_ID,
                display_name: "Vũ Thị Liên",
                employee_code: "HRP0068",
              },
            ],
            updated_at: TS,
          },
        },
        error: null,
      };
    }
    if (name === "approval_admin_delete_custom_group_v1") {
      return {
        data: { deleted: true, custom_group_id: args.p_custom_group_id },
        error: null,
      };
    }
    if (name === "approval_admin_upsert_draft_version_v1") {
      capturedRpcArgs = args;
      return {
        data: {
          version: {
            version_id: VERSION_ID,
            template_id: TEMPLATE_ID,
            version_number: 7,
            title: args.p_title,
            status: "DRAFT",
            blueprint_json: args.p_nodes_json,
            published_at: null,
            created_at: TS,
            updated_at: TS,
          },
        },
        error: null,
      };
    }
    return { data: null, error: { code: "22023", message: "APPROVAL_CUSTOM_GROUP_IN_USE" } };
  });

  const createdGroup = await customGroupRepo.upsertCustomGroup?.({
    auth_subject: AUTH_SUBJECT,
    app_user_id: APP_USER_ID,
    custom_group_id: null,
    name: "Nhóm Kế toán chi",
    description: "Phụ trách chi tiền",
    member_app_user_ids: [APP_USER_ID],
  });
  assert.equal(createdGroup?.ok, true);
  if (createdGroup?.ok) {
    assert.equal(createdGroup.data.custom_group_id, customGroupId);
    assert.equal(createdGroup.data.members[0]?.display_name, "Vũ Thị Liên");
  }

  const savedCustomNode = await customGroupRepo.upsertDraftVersion({
    auth_subject: AUTH_SUBJECT,
    app_user_id: APP_USER_ID,
    template_id: TEMPLATE_ID,
    version_id: null,
    title: "Draft Custom Group",
    nodes_json: [
      {
        node_key: "custom_accounting_step",
        title: "Kế toán giải ngân",
        node_type: "APPROVAL",
        requires_bod_role: true,
        consensus_mode: "PARALLEL_ANY",
        resubmit_mode: "RESUME_AT_NODE",
        sla_hours: null,
        assignee_policy: { source: "CUSTOM_GROUP", custom_group_id: customGroupId },
        fallback_assignee_policy: null,
        run_if_json: null,
      },
    ],
  });
  assert.equal(savedCustomNode.ok, true);
  assert.equal(capturedRpcArgs?.p_nodes_json?.nodes?.[0]?.assignee_spec?.source, "CUSTOM_GROUP");
  assert.equal(
    capturedRpcArgs?.p_nodes_json?.nodes?.[0]?.assignee_spec?.custom_group_id,
    customGroupId,
  );
  if (savedCustomNode.ok) {
    assert.equal(
      savedCustomNode.data.nodes_json[0]?.assignee_policy?.custom_group_id,
      customGroupId,
    );
  }

  const deletedGroup = await customGroupRepo.deleteCustomGroup?.({
    auth_subject: AUTH_SUBJECT,
    app_user_id: APP_USER_ID,
    custom_group_id: customGroupId,
  });
  assert.equal(deletedGroup?.ok, true);
});

import assert from "node:assert/strict";
import test from "node:test";
import ExcelJS from "exceljs";

import { portalRoute, resolvePortalProxyDecision } from "../portal/host.ts";
import {
  handleExportWorkdayPartnerXlsx,
  handleListWorkdayReconItems,
  handleReviewWorkdayReconItem,
  handleSubmitWorkdayReconciliation,
} from "./api.ts";
import { createApprovalRepository, createWorkerDisputesRepository } from "./repository.ts";
import {
  handleWorkerPortalCreateDispute,
  handleWorkerPortalGetDispute,
  handleWorkerPortalListDisputes,
  handleWorkerPortalUploadDisputeAttachment,
} from "./worker-disputes-api.ts";

const AUTH_SUBJECT = "11111111-1111-4111-8111-111111111111";
const APP_USER_ID = "22222222-2222-4222-8222-222222222222";
const WORKER_ACCOUNT_ID = "33333333-3333-4333-8333-333333333333";
const WORKER_ID = "44444444-4444-4444-8444-444444444444";
const ENTRY_ID = "55555555-5555-4555-8555-555555555555";
const PERIOD_ID = "66666666-6666-4666-8666-666666666666";
const REQUEST_ID = "77777777-7777-4777-8777-777777777777";
const ITEM_ID = "88888888-8888-4888-8888-888888888888";
const POLICY_ID = "99999999-9999-4999-8999-999999999999";
const BATCH_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ROW_ID_1 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ROW_ID_2 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const ATTACHMENT_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const ASSIGNEE_ID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const TS = "2026-12-15T07:00:00.123Z";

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

function makeWorkerActor(overrides = {}) {
  return {
    auth_subject: AUTH_SUBJECT,
    app_user_id: APP_USER_ID,
    enabled: true,
    worker_account: {
      worker_account_id: WORKER_ACCOUNT_ID,
      account_state: "ACTIVE",
      activated_at: TS,
      display_name: "Trần Công Nhân",
      cccd_masked: "***6789",
      cccd_last4: "6789",
      must_change_password: false,
      verified_episode_count: 1,
    },
    ...overrides,
  };
}

function makeRequest(overrides = {}) {
  return {
    request_id: REQUEST_ID,
    request_code: "DX-2026-000101",
    template_id: PERIOD_ID,
    template_code: "WORKDAY_RECONCILIATION",
    template_name: "Đối soát công & lương",
    workflow_version_id: PERIOD_ID,
    status: "IN_PROGRESS",
    title: "Đối soát công Dự án Alpha",
    summary: null,
    requester_app_user_id: APP_USER_ID,
    requester_name: "Tuyển dụng A",
    requester_code: "HRP0011",
    department_id: null,
    department_name: "Tuyển dụng",
    project_id: "proj-alpha",
    project_name: "Dự án Alpha",
    amount_vnd: "0",
    disbursed_amount_vnd: null,
    settled_amount_vnd: null,
    settlement_delta_vnd: null,
    settlement_mode: "NONE",
    early_close_on_disburse: false,
    parent_request_id: null,
    batch_submission_id: BATCH_ID,
    period_id: PERIOD_ID,
    compensation_amount_vnd: "0",
    current_iteration: 1,
    current_node_key: "accountant_review",
    current_node_title: "Kế toán dự án đối soát",
    current_node_type: "REVIEW",
    blueprint_snapshot: [],
    form_data: {},
    version: 1,
    submitted_at: TS,
    completed_at: null,
    created_at: TS,
    updated_at: TS,
    ...overrides,
  };
}

function makeReconItemsPayload() {
  return {
    request: makeRequest(),
    period: {
      period_id: PERIOD_ID,
      period_code: "2026-10",
      label: "Tháng 10/2026",
      default_start_date: "2026-10-01",
      default_end_date: "2026-10-31",
      status: "OPEN",
    },
    batch_status: {
      batch_id: BATCH_ID,
      revision: 1,
      status: "PUBLISHED",
      is_stale: false,
      published_at: TS,
    },
    items: [
      {
        item_id: ITEM_ID,
        request_id: REQUEST_ID,
        period_id: PERIOD_ID,
        project_id: "proj-alpha",
        project_name: "Dự án Alpha",
        worker_id: WORKER_ID,
        worker_code: "NLĐ001",
        worker_name: "Nguyễn Công Nhân",
        masked_cccd: "***6789",
        entry_id: ENTRY_ID,
        payroll_row_id: ROW_ID_1,
        policy_id: POLICY_ID,
        policy_version: 2,
        reason_code: "WORKDAY_MISMATCH",
        reason_text: "Thiếu 2 công hành chính",
        note: null,
        engine_result_json: {},
        policy_snapshot_json: {
          policy_id: POLICY_ID,
          project_id: "proj-alpha",
          labor_type: "CHINH_THUC",
          version: 2,
          effective_from: "2026-10-01",
          effective_to: null,
          cutoff_start_day: 1,
          carryover_prev_month_days: 0,
          daily_standard_rate_vnd: 300000,
          rules: [],
        },
        decision_code: "PENDING",
        compensation_amount_vnd: "0",
        decision_note: null,
        decided_by_app_user_id: null,
        decided_by_name: null,
        decided_at: null,
        is_stale: false,
        created_at: TS,
        updated_at: TS,
      },
    ],
    partner_rows_by_worker: {
      [WORKER_ID]: [
        {
          row_id: ROW_ID_1,
          batch_id: BATCH_ID,
          sheet_name: "T10",
          row_index: 5,
          company_raw: "Alpha",
          worker_name_raw: "Nguyễn Công Nhân",
          join_date: "2026-10-01",
          leave_date: null,
          prev_month_workdays: "0",
          hc_workdays: "10",
          cn_workdays: "1",
          holiday_workdays: "0",
          total_workdays: "11",
          total_hours: "88",
          recruiter_raw: "Hải HR1",
          match_tier: "CONFIRMED_MANUAL",
          match_score: "95",
          has_extracted_cccd: false,
          parse_issues: [],
          is_stale: false,
        },
        {
          row_id: ROW_ID_2,
          batch_id: BATCH_ID,
          sheet_name: "T10",
          row_index: 18,
          company_raw: "Alpha",
          worker_name_raw: "Nguyễn Công Nhân",
          join_date: "2026-10-20",
          leave_date: null,
          prev_month_workdays: "0",
          hc_workdays: "5",
          cn_workdays: "0",
          holiday_workdays: "0",
          total_workdays: "5",
          total_hours: "40",
          recruiter_raw: "Hải HR1",
          match_tier: "CONFIRMED_MANUAL",
          match_score: "92",
          has_extracted_cccd: false,
          parse_issues: [],
          is_stale: false,
        },
      ],
    },
    policy_by_item: {
      [ITEM_ID]: {
        policy_id: POLICY_ID,
        project_id: "proj-alpha",
        labor_type: "CHINH_THUC",
        version: 2,
        effective_from: "2026-10-01",
        cutoff_start_day: 1,
        carryover_prev_month_days: 0,
        daily_standard_rate_vnd: 300000,
        rules: [],
      },
    },
    bi_context_by_worker: {
      [WORKER_ID]: {
        worker_id: WORKER_ID,
        worker_code: "NLĐ001",
        full_name: "Nguyễn Công Nhân",
        episodes: [
          {
            entry_id: ENTRY_ID,
            project_id: "proj-alpha",
            assignment_kind: "PRIMARY",
            join_date: "2026-10-01",
            leave_date: null,
            status: "ON",
          },
        ],
        attendance_dates: [
          "2026-10-01",
          "2026-10-02",
          "2026-10-03",
          "2026-10-04",
          "2026-10-05",
          "2026-10-06",
          "2026-10-07",
          "2026-10-08",
          "2026-10-09",
          "2026-10-10",
          "2026-10-11",
          "2026-10-12",
          "2026-10-13",
          "2026-10-14",
          "2026-10-15",
          "2026-10-16",
          "2026-10-17",
          "2026-10-18",
        ],
      },
    },
    can_review_items: true,
    can_export_partner: true,
  };
}

function sameOriginReq(url, method, body) {
  return new Request(url, {
    method,
    headers: {
      host: "bi.hrpartner.vn",
      origin: "https://bi.hrpartner.vn",
      "content-type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

test("Phase 4A Staff Reconciliation: 3-project batch split + push, 2-col engine enrichment, COMPENSATE vs FORWARD_PARTNER, and formula-safe partner XLSX", async () => {
  const pushCalls = [];
  const reviewCalls = [];

  const repo = createApprovalRepository(async (name, args) => {
    if (name === "approval_submit_workday_reconciliation_batch_v1") {
      return {
        data: {
          batch_submission_id: BATCH_ID,
          period_id: args.p_period_id,
          requests: [
            {
              request_id: REQUEST_ID,
              request_code: "DX-2026-000101",
              project_id: "proj-alpha",
              project_name: "Alpha",
              status: "IN_PROGRESS",
              item_count: 1,
              compensation_amount_vnd: "0",
              new_task_assignee_ids: [ASSIGNEE_ID],
              items: [
                {
                  item_id: ITEM_ID,
                  project_id: "proj-alpha",
                  worker_id: WORKER_ID,
                  reason_code: "WORKDAY_MISMATCH",
                  reason_text: "Thiếu 2 công",
                },
              ],
            },
            {
              request_id: PERIOD_ID,
              request_code: "DX-2026-000102",
              project_id: "proj-beta",
              project_name: "Beta",
              status: "IN_PROGRESS",
              item_count: 1,
              compensation_amount_vnd: "0",
              new_task_assignee_ids: [],
              items: [
                {
                  item_id: ROW_ID_1,
                  project_id: "proj-beta",
                  worker_id: WORKER_ID,
                  reason_code: "WORKDAY_MISMATCH",
                  reason_text: "Thiếu 1 công",
                },
              ],
            },
            {
              request_id: ENTRY_ID,
              request_code: "DX-2026-000103",
              project_id: "proj-gamma",
              project_name: "Gamma",
              status: "IN_PROGRESS",
              item_count: 1,
              compensation_amount_vnd: "0",
              new_task_assignee_ids: [],
              items: [
                {
                  item_id: ROW_ID_2,
                  project_id: "proj-gamma",
                  worker_id: WORKER_ID,
                  reason_code: "WORKDAY_MISMATCH",
                  reason_text: "Thiếu 3 công",
                },
              ],
            },
          ],
        },
        error: null,
      };
    }
    if (name === "approval_list_workday_recon_items_v1") {
      return { data: makeReconItemsPayload(), error: null };
    }
    if (name === "approval_review_workday_recon_item_v1") {
      reviewCalls.push(args);
      return {
        data: {
          item: {
            item_id: ITEM_ID,
            request_id: REQUEST_ID,
            decision_code: args.p_decision_code,
            compensation_amount_vnd: String(args.p_compensation_amount_vnd),
            decision_note: args.p_decision_note,
            decided_by_app_user_id: APP_USER_ID,
            decided_at: TS,
            updated_at: TS,
          },
          request_compensation_amount_vnd: String(args.p_compensation_amount_vnd),
        },
        error: null,
      };
    }
    if (name === "approval_get_workday_partner_export_v1") {
      return {
        data: {
          request: makeRequest(),
          period_code: "2026-10",
          rows: [
            {
              period_code: "2026-10",
              request_code: "DX-2026-000101",
              project_name: "=HYPERLINK(\"http://evil\",\"Alpha\")",
              worker_code: "NLĐ001",
              worker_name: "+cmd|' /C calc'!A0",
              bi_join_date: "2026-10-01",
              bi_leave_date: null,
              payroll_workdays: 16,
              bi_workdays: 18,
              discrepancy_workdays: -2,
              scenario_codes: ["PAY-01"],
              decision_code: "FORWARD_PARTNER",
              decision_label: "Chuyển đối tác chi tra",
              note: "@SUM(1+1)",
            },
          ],
        },
        error: null,
      };
    }
    return { data: null, error: { message: "unexpected" } };
  });

  const deps = {
    resolveSession: async () => ({
      actor: { ok: true, actor: makeInternalActor() },
      response_headers: {},
    }),
    repository: repo,
    dispatchPush: async (input) => {
      pushCalls.push(input);
    },
  };

  // 1. Batch submit across 3 projects -> 3 split requests + push triggered
  const submitRes = await handleSubmitWorkdayReconciliation(
    sameOriginReq("https://bi.hrpartner.vn/api/approvals/workday-reconciliation", "POST", {
      period_id: PERIOD_ID,
      rows: [
        { project_id: "proj-alpha", worker_id: WORKER_ID, reason_text: "Thiếu 2 công" },
        { project_id: "proj-beta", worker_id: WORKER_ID, reason_text: "Thiếu 1 công" },
        { project_id: "proj-gamma", worker_id: WORKER_ID, reason_text: "Thiếu 3 công" },
      ],
    }),
    deps,
  );
  assert.equal(submitRes.status, 201);
  const submitJson = await submitRes.json();
  assert.equal(submitJson.data.requests.length, 3);
  assert.equal(pushCalls.length, 1);
  assert.deepEqual(pushCalls[0].assignee_app_user_ids, [ASSIGNEE_ID]);

  // 2. GET recon-items enriches with multi-row partner aggregate (11 + 5 = 16 vs BI 18 -> PAY-01)
  const listRes = await handleListWorkdayReconItems(
    new Request(`https://bi.hrpartner.vn/api/approvals/requests/${REQUEST_ID}/recon-items`),
    REQUEST_ID,
    deps,
  );
  assert.equal(listRes.status, 200);
  const listJson = await listRes.json();
  assert.equal(listJson.data.partner_rows_by_worker[WORKER_ID].length, 2);
  assert.equal(listJson.data.items[0].computed_evaluation.payroll_workdays, 16);
  assert.equal(listJson.data.items[0].computed_evaluation.bi_workdays, 18);
  assert.equal(listJson.data.items[0].computed_evaluation.discrepancy_workdays, 2);
  assert.ok(listJson.data.items[0].computed_evaluation.scenario_codes.includes("PAY-02"));
  assert.ok(listJson.data.items[0].computed_evaluation.scenario_codes.includes("PAY-03"));

  // 3. COMPENSATE = 0 rejected (400), COMPENSATE > 0 succeeds and persists engine + policy snapshot
  const badCompRes = await handleReviewWorkdayReconItem(
    sameOriginReq(
      `https://bi.hrpartner.vn/api/approvals/requests/${REQUEST_ID}/recon-items/${ITEM_ID}`,
      "PATCH",
      { decision_code: "COMPENSATE", compensation_amount_vnd: 0 },
    ),
    REQUEST_ID,
    ITEM_ID,
    deps,
  );
  assert.equal(badCompRes.status, 400);

  const compRes = await handleReviewWorkdayReconItem(
    sameOriginReq(
      `https://bi.hrpartner.vn/api/approvals/requests/${REQUEST_ID}/recon-items/${ITEM_ID}`,
      "PATCH",
      {
        decision_code: "COMPENSATE",
        compensation_amount_vnd: 600000,
        decision_note: "Chi bù 2 công thiếu",
      },
    ),
    REQUEST_ID,
    ITEM_ID,
    deps,
  );
  assert.equal(compRes.status, 200);
  const compJson = await compRes.json();
  assert.equal(compJson.data.request_compensation_amount_vnd, "600000");
  assert.equal(reviewCalls[0].p_policy_id, POLICY_ID);
  assert.equal(reviewCalls[0].p_policy_version, 2);
  assert.ok(Array.isArray(reviewCalls[0].p_engine_result_json.scenario_codes));

  const fwdRes = await handleReviewWorkdayReconItem(
    sameOriginReq(
      `https://bi.hrpartner.vn/api/approvals/requests/${REQUEST_ID}/recon-items/${ITEM_ID}`,
      "PATCH",
      {
        decision_code: "FORWARD_PARTNER",
        compensation_amount_vnd: 999999,
        decision_note: "Chuyển đối tác trả kỳ sau",
      },
    ),
    REQUEST_ID,
    ITEM_ID,
    deps,
  );
  assert.equal(fwdRes.status, 200);
  assert.equal((await fwdRes.json()).data.request_compensation_amount_vnd, "0");

  // 4. Partner XLSX export neutralizes formula triggers & enforces no-store
  const exportRes = await handleExportWorkdayPartnerXlsx(
    new Request(`https://bi.hrpartner.vn/api/approvals/requests/${REQUEST_ID}/partner-export`),
    REQUEST_ID,
    deps,
  );
  assert.equal(exportRes.status, 200);
  assert.equal(exportRes.headers.get("cache-control"), "private, no-store");
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(await exportRes.arrayBuffer()));
  const ws = wb.worksheets[0];
  const row2 = ws.getRow(2);
  assert.ok(String(row2.getCell(4).value).startsWith("'="));
  assert.ok(String(row2.getCell(6).value).startsWith("'+"));
  assert.ok(String(row2.getCell(14).value).startsWith("'@"));
});

test("Phase 4A Worker Portal Disputes: ownership, hiding unverified payroll rows, .MS\"Z\" timestamps, attachments & host.ts", async () => {
  // 1. Host isolation check
  assert.equal(
    portalRoute("hrpartner.vn", "/api/worker/disputes", { workerPortalEnabled: true }),
    "worker-disputes",
  );
  assert.equal(
    portalRoute("hrpartner.vn", `/api/worker/disputes/${REQUEST_ID}`, { workerPortalEnabled: true }),
    "worker-read",
  );
  assert.equal(
    portalRoute("hrpartner.vn", `/api/worker/disputes/${REQUEST_ID}/attachments`, {
      workerPortalEnabled: true,
    }),
    "worker-write",
  );
  assert.equal(
    resolvePortalProxyDecision({
      host: "hrpartner.vn",
      path: "/api/worker/disputes",
      method: "GET",
      preview: undefined,
      workerPortalEnabled: true,
    }).kind,
    "next",
  );
  assert.equal(
    resolvePortalProxyDecision({
      host: "hrpartner.vn",
      path: "/api/worker/disputes",
      method: "POST",
      preview: undefined,
      workerPortalEnabled: true,
    }).kind,
    "next",
  );
  assert.equal(
    resolvePortalProxyDecision({
      host: "hrpartner.vn",
      path: `/api/worker/disputes/${REQUEST_ID}/attachments`,
      method: "GET",
      preview: undefined,
      workerPortalEnabled: true,
    }).kind,
    "deny",
  );
  assert.equal(portalRoute("bi.hrpartner.vn", "/api/worker/disputes"), "deny");
  assert.equal(portalRoute("hrpartner.vn", "/api/approvals/workday-reconciliation"), "deny");

  const storageCalls = [];
  const pushCalls = [];

  const workerRepo = createWorkerDisputesRepository(async (name) => {
    if (name === "worker_portal_list_disputes_v1") {
      return {
        data: {
          worker: {
            worker_account_id: WORKER_ACCOUNT_ID,
            worker_id: WORKER_ID,
            worker_code: "NLĐ001",
            display_name: "Trần Công Nhân",
          },
          periods: [
            {
              period_id: PERIOD_ID,
              period_code: "2026-10",
              label: "Tháng 10/2026",
              default_start_date: "2026-10-01",
              default_end_date: "2026-10-31",
              status: "OPEN",
            },
          ],
          episodes: [
            {
              entry_id: ENTRY_ID,
              employee_code: "NLĐ001",
              project_id: "proj-alpha",
              project_name: "Dự án Alpha",
              assignment_kind: "PRIMARY",
              first_work_date: "2026-10-01",
              verified_payroll_rows: [
                {
                  row_id: ROW_ID_1,
                  period_id: PERIOD_ID,
                  period_code: "2026-10",
                  total_workdays: "22",
                  hc_workdays: "20",
                  cn_workdays: "2",
                  holiday_workdays: "0",
                  prev_month_workdays: "0",
                  total_hours: "176",
                  match_tier: "CONFIRMED_MANUAL",
                },
                {
                  row_id: ROW_ID_2,
                  period_id: PERIOD_ID,
                  period_code: "2026-10",
                  total_workdays: "10",
                  hc_workdays: "10",
                  cn_workdays: "0",
                  holiday_workdays: "0",
                  prev_month_workdays: "0",
                  total_hours: "80",
                  match_tier: "AMBIGUOUS",
                },
              ],
            },
          ],
          disputes: [
            {
              request_id: REQUEST_ID,
              request_code: "DX-2026-000201",
              period_id: PERIOD_ID,
              period_code: "2026-10",
              project_id: "proj-alpha",
              project_name: "Dự án Alpha",
              status: "IN_PROGRESS",
              title: "Khiếu nại thiếu 1 công chủ nhật",
              current_node_key: "qlda_review",
              current_node_title: "QLDA xác nhận thực tế",
              compensation_amount_vnd: "0",
              disbursed_amount_vnd: null,
              reason_code: "WORKDAY_DISPUTE",
              reason_text: "Thiếu 1 công CN",
              decision_code: "PENDING",
              decision_note: null,
              created_at: TS,
              updated_at: TS,
            },
          ],
        },
        error: null,
      };
    }
    if (name === "worker_portal_get_dispute_v1") {
      return {
        data: {
          dispute: {
            request_id: REQUEST_ID,
            request_code: "DX-2026-000201",
            period_id: PERIOD_ID,
            period_code: "2026-10",
            project_id: "proj-alpha",
            project_name: "Dự án Alpha",
            status: "IN_PROGRESS",
            title: "Khiếu nại thiếu 1 công chủ nhật",
            current_node_key: "qlda_review",
            current_node_title: "QLDA xác nhận thực tế",
            compensation_amount_vnd: "0",
            disbursed_amount_vnd: null,
            created_at: TS,
            updated_at: TS,
          },
          items: [
            {
              item_id: ITEM_ID,
              entry_id: ENTRY_ID,
              reason_code: "WORKDAY_DISPUTE",
              reason_text: "Thiếu 1 công CN",
              note: null,
              decision_code: "PENDING",
              compensation_amount_vnd: "0",
              decision_note: null,
              decided_at: null,
              is_stale: false,
              created_at: TS,
            },
          ],
          timeline: [
            {
              event_id: ITEM_ID,
              event_type: "SUBMITTED",
              node_key: null,
              comment_text: "Gửi khiếu nại",
              created_at: TS,
            },
          ],
          verified_payroll_rows: [
            {
              row_id: ROW_ID_1,
              total_workdays: "22",
              hc_workdays: "20",
              cn_workdays: "2",
              holiday_workdays: "0",
              prev_month_workdays: "0",
              total_hours: "176",
              match_tier: "AUTO_DETERMINISTIC",
            },
            {
              row_id: ROW_ID_2,
              total_workdays: "99",
              hc_workdays: "99",
              cn_workdays: "0",
              holiday_workdays: "0",
              prev_month_workdays: "0",
              total_hours: "792",
              match_tier: "AI_SUGGESTED",
            },
          ],
          attachments: [],
        },
        error: null,
      };
    }
    if (name === "worker_portal_create_dispute_v1") {
      return {
        data: {
          dispute: {
            request_id: REQUEST_ID,
            request_code: "DX-2026-000201",
            status: "IN_PROGRESS",
            project_id: "proj-alpha",
            period_id: PERIOD_ID,
            new_task_assignee_ids: [ASSIGNEE_ID],
            created_at: TS,
          },
          item: {
            item_id: ITEM_ID,
            decision_code: "PENDING",
          },
        },
        error: null,
      };
    }
    if (name === "worker_portal_register_dispute_attachment_v1") {
      return {
        data: {
          attachment: {
            attachment_id: ATTACHMENT_ID,
            request_id: REQUEST_ID,
            task_id: null,
            attachment_kind: "REQUEST_DOC",
            file_name: "bang-cham-cong.pdf",
            mime_type: "application/pdf",
            storage_key: `staging/approvals/${REQUEST_ID}/${ATTACHMENT_ID}.pdf`,
            byte_size: 37,
            sha256: "a".repeat(64),
            created_at: TS,
          },
        },
        error: null,
      };
    }
    return { data: null, error: { message: "unexpected" } };
  });

  const workerDeps = {
    resolveSession: async () => ({
      actor: { ok: true, actor: makeWorkerActor() },
      response_headers: {},
    }),
    repository: workerRepo,
    storage: {
      available: () => true,
      environment: () => "staging",
      buildObjectKey: (reqId, attId, ext) => `staging/approvals/${reqId}/${attId}.${ext}`,
      putAttachment: async (input) => {
        storageCalls.push(["put", input.objectKey]);
      },
      getAttachment: async () => null,
      deleteAttachment: async (key) => {
        storageCalls.push(["delete", key]);
      },
    },
    dispatchPush: async (input) => {
      pushCalls.push(input);
    },
  };

  // Disabled feature gate -> 404
  const offRes = await handleWorkerPortalListDisputes(
    new Request("https://hrpartner.vn/api/worker/disputes"),
    "false",
    workerDeps,
  );
  assert.equal(offRes.status, 404);

  // Internal HRP staff blocked from Worker Portal disputes (403 WORKER_FORBIDDEN)
  const staffRes = await handleWorkerPortalListDisputes(
    new Request("https://hrpartner.vn/api/worker/disputes"),
    "true",
    {
      ...workerDeps,
      resolveSession: async () => ({
        actor: { ok: true, actor: makeInternalActor() },
        response_headers: {},
      }),
    },
  );
  assert.equal(staffRes.status, 403);
  assert.equal((await staffRes.json()).code, "WORKER_FORBIDDEN");

  // List disputes hides AMBIGUOUS payroll row and keeps .MS"Z" timestamps
  const listRes = await handleWorkerPortalListDisputes(
    new Request("https://hrpartner.vn/api/worker/disputes"),
    "true",
    workerDeps,
  );
  assert.equal(listRes.status, 200);
  const listJson = await listRes.json();
  assert.equal(listJson.data.episodes[0].verified_payroll_rows.length, 1);
  assert.equal(listJson.data.episodes[0].verified_payroll_rows[0].match_tier, "CONFIRMED_MANUAL");
  assert.match(listJson.data.disputes[0].created_at, /\.\d{3}Z$/);

  // Get dispute detail hides AI_SUGGESTED row
  const getRes = await handleWorkerPortalGetDispute(
    new Request(`https://hrpartner.vn/api/worker/disputes/${REQUEST_ID}`),
    REQUEST_ID,
    "true",
    workerDeps,
  );
  assert.equal(getRes.status, 200);
  const getJson = await getRes.json();
  assert.equal(getJson.data.verified_payroll_rows.length, 1);
  assert.equal(getJson.data.verified_payroll_rows[0].match_tier, "AUTO_DETERMINISTIC");

  // Create dispute triggers push
  const createRes = await handleWorkerPortalCreateDispute(
    new Request("https://hrpartner.vn/api/worker/disputes", {
      method: "POST",
      headers: {
        host: "hrpartner.vn",
        origin: "https://hrpartner.vn",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        entry_id: ENTRY_ID,
        period_id: PERIOD_ID,
        reason_code: "WORKDAY_DISPUTE",
        reason_text: "Thiếu 1 công chủ nhật",
        expected_workdays: 23,
      }),
    }),
    "true",
    workerDeps,
  );
  assert.equal(createRes.status, 201);
  assert.equal(pushCalls.length, 1);

  // List disputes accepts both snake_case period_id and legacy periodId, and rejects junk keys
  const listBySnake = await handleWorkerPortalListDisputes(
    new Request(`https://hrpartner.vn/api/worker/disputes?period_id=${PERIOD_ID}`),
    "true",
    workerDeps,
  );
  assert.equal(listBySnake.status, 200);

  const listByCamel = await handleWorkerPortalListDisputes(
    new Request(`https://hrpartner.vn/api/worker/disputes?periodId=${PERIOD_ID}`),
    "true",
    workerDeps,
  );
  assert.equal(listByCamel.status, 200);

  const listInvalidQuery = await handleWorkerPortalListDisputes(
    new Request(`https://hrpartner.vn/api/worker/disputes?period_id=${PERIOD_ID}&junk=1`),
    "true",
    workerDeps,
  );
  assert.equal(listInvalidQuery.status, 400);

  // Upload attachment strips storage_key
  const pdfBytes = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n");
  const form = new FormData();
  form.append("file", new File([pdfBytes], "bang-cham-cong.pdf", { type: "application/pdf" }));
  form.append("attachment_kind", "REQUEST_DOC");
  const attRes = await handleWorkerPortalUploadDisputeAttachment(
    new Request(`https://hrpartner.vn/api/worker/disputes/${REQUEST_ID}/attachments`, {
      method: "POST",
      headers: { host: "hrpartner.vn", origin: "https://hrpartner.vn" },
      body: form,
    }),
    REQUEST_ID,
    "true",
    workerDeps,
  );
  assert.equal(attRes.status, 201);
  const attJson = await attRes.json();
  assert.equal("storage_key" in attJson.data.attachment, false);
  assert.equal(storageCalls[0][0], "put");
});

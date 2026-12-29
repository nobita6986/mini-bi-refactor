import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import {
  handleUpdateProjectPayrollSchedule,
} from "../project-hub/project-hub-api.ts";
import {
  parseUpdateProjectPayrollScheduleBody,
  parseUpdateProjectProfileBody,
  projectProjectHubDetail,
  projectProjectHubPayrollScheduleResult,
} from "../project-hub/project-hub-contract.ts";
import {
  classifyProjectHubError,
  createProjectHubRepository,
} from "../project-hub/project-hub-repository.ts";
import {
  handleWorkerPortalConfirmWorkday,
  handleWorkerPortalListWorkdayChecks,
} from "../worker-portal/api.ts";
import {
  parseWorkerPortalConfirmWorkdayBody,
  parseWorkerPortalWorkdayCheckQuery,
} from "../worker-portal/contract.ts";
import {
  classifyWorkerPortalRpcError,
  createWorkerPortalRepository,
} from "../worker-portal/repository.ts";
import {
  handleFinalizeWorkdayBatch,
  handleListWorkdayProjectCycles,
  handlePublishWorkdayBatch,
  handleRematchWorkdayBatch,
  handleUploadWorkdayBatch,
} from "./api.ts";
import {
  WORKDAY_TEMPLATE_COLUMNS,
  WORKDAY_TEMPLATE_SHEET_NAME,
} from "./contract.ts";
import {
  classifyWorkdayError,
  createWorkdayPayrollRepository,
} from "./repository.ts";

const AUTH_SUBJECT = "11111111-1111-4111-8111-111111111111";
const ACCT_APP_ID = "22222222-2222-4222-8222-222222222222";
const ADMIN_APP_ID = "22222222-2222-4222-8222-222222222229";
const WORKER_ACCOUNT_ID = "33333333-3333-4333-8333-333333333331";
const WORKER_APP_ID = "33333333-3333-4333-8333-333333333332";
const WORKER_ID = "33333333-3333-4333-8333-333333333333";
const ENTRY_ID = "33333333-3333-4333-8333-333333333334";
const PERIOD_ID = "44444444-4444-4444-8444-444444444444";
const BATCH_ID_A = "55555555-5555-4555-8555-555555555551";
const BATCH_ID_B = "55555555-5555-4555-8555-555555555552";
const ROW_ID_1 = "66666666-6666-4666-8666-666666666661";
const CYCLE_ID_1 = "77777777-7777-4777-8777-777777777771";
const CONF_ID_1 = "88888888-8888-4888-8888-888888888881";
const REV_ID_1 = "99999999-9999-4999-8999-999999999991";
const IDEM_KEY_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const TS = "2026-12-30T08:00:00.000Z";

const BI_HOST = "bi.hrpartner.vn";
const BI_ORIGIN = `https://${BI_HOST}`;
const PORTAL_HOST = "hrpartner.vn";
const PORTAL_ORIGIN = `https://${PORTAL_HOST}`;
const CANONICAL_HEADERS = WORKDAY_TEMPLATE_COLUMNS.map((c) => c.header);

async function buildXlsxBytes(rows) {
  const excel = (await import("exceljs")).default;
  const wb = new excel.Workbook();
  const ws = wb.addWorksheet(WORKDAY_TEMPLATE_SHEET_NAME);
  ws.addRow(CANONICAL_HEADERS);
  for (const r of rows) ws.addRow(r);
  return new Uint8Array(await wb.xlsx.writeBuffer());
}

function makeInternalSession(appUserId = ACCT_APP_ID) {
  return async () => ({
    actor: {
      ok: true,
      actor: {
        auth_subject: AUTH_SUBJECT,
        app_user_id: appUserId,
        enabled: true,
        partner_account: null,
        worker_account: null,
      },
    },
  });
}

function makeWorkerSession() {
  return async () => ({
    actor: {
      ok: true,
      actor: {
        auth_subject: AUTH_SUBJECT,
        app_user_id: WORKER_APP_ID,
        display_name: "Nguyễn Văn Công Nhân",
        enabled: true,
        worker_account: {
          worker_account_id: WORKER_ACCOUNT_ID,
          account_state: "ACTIVE",
          activated_at: TS,
          must_change_password: false,
          verified_episode_count: 1,
          display_name: "Nguyễn Văn Công Nhân",
          cccd_masked: "********1234",
          cccd_last4: "1234",
        },
      },
    },
  });
}

function createMemoryStorage() {
  const objects = new Map();
  return {
    objects,
    available: () => true,
    environment: () => "development",
    buildObjectKey: (periodId, batchRef, sha256) =>
      `development/workday-payroll/${periodId}/${batchRef}_${sha256.slice(0, 12)}.xlsx`,
    async putWorkbook({ objectKey, bytes, sha256 }) {
      objects.set(objectKey, { bytes, sha256 });
    },
    async deleteWorkbook(objectKey) {
      objects.delete(objectKey);
    },
  };
}

// ===========================================================================
// 1. Project Hub Payroll Schedule API & Contracts
// ===========================================================================

test("Project Hub payroll schedule contract validates ranges, T/T+1 offsets, order, and OCC", () => {
  const valid = parseUpdateProjectPayrollScheduleBody({
    expected_version: 2,
    workday_cutoff_day: 31,
    workday_check_window_days: 3,
    payroll_publish_day: 5,
    payroll_publish_month_offset: 1,
    payroll_payout_day: 10,
    payroll_payout_month_offset: 1,
    reason: "Cập nhật lịch công-lương theo hợp đồng nhà máy",
    idempotency_key: IDEM_KEY_1,
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.value.workday_cutoff_day, 31);
  assert.equal(valid.value.payroll_publish_month_offset, 1);

  // T vs T+1 order check: publish=10 T+1 > payout=5 T+1 -> rejected
  const badOrderSameOffset = parseUpdateProjectPayrollScheduleBody({
    expected_version: 2,
    workday_cutoff_day: 31,
    workday_check_window_days: 3,
    payroll_publish_day: 10,
    payroll_publish_month_offset: 1,
    payroll_payout_day: 5,
    payroll_payout_month_offset: 1,
    reason: "Test",
    idempotency_key: IDEM_KEY_1,
  });
  assert.deepEqual(badOrderSameOffset, {
    ok: false,
    code: "PROJECT_PAYROLL_SCHEDULE_ORDER_INVALID",
  });

  // Publish=25 T (offset 0) <= Payout=5 T+1 (offset 1) -> valid!
  const crossMonthValid = parseUpdateProjectPayrollScheduleBody({
    expected_version: 2,
    workday_cutoff_day: 20,
    workday_check_window_days: 3,
    payroll_publish_day: 25,
    payroll_publish_month_offset: 0,
    payroll_payout_day: 5,
    payroll_payout_month_offset: 1,
    reason: "Chốt sớm trong tháng",
    idempotency_key: IDEM_KEY_1,
  });
  assert.equal(crossMonthValid.ok, true);

  // Out of range window (> 15) and day (> 31)
  assert.deepEqual(
    parseUpdateProjectPayrollScheduleBody({
      expected_version: 1,
      workday_cutoff_day: 32,
      workday_check_window_days: 3,
      payroll_publish_day: 5,
      payroll_publish_month_offset: 1,
      payroll_payout_day: 10,
      payroll_payout_month_offset: 1,
      reason: "Test",
      idempotency_key: IDEM_KEY_1,
    }),
    { ok: false, code: "PROJECT_PAYROLL_SCHEDULE_INVALID" },
  );
  assert.deepEqual(
    parseUpdateProjectPayrollScheduleBody({
      expected_version: 1,
      workday_cutoff_day: 31,
      workday_check_window_days: 16,
      payroll_publish_day: 5,
      payroll_publish_month_offset: 1,
      payroll_payout_day: 10,
      payroll_payout_month_offset: 1,
      reason: "Test",
      idempotency_key: IDEM_KEY_1,
    }),
    { ok: false, code: "PROJECT_PAYROLL_SCHEDULE_INVALID" },
  );

  // Missing reason rejected
  assert.deepEqual(
    parseUpdateProjectPayrollScheduleBody({
      expected_version: 1,
      workday_cutoff_day: 31,
      workday_check_window_days: 3,
      payroll_publish_day: 5,
      payroll_publish_month_offset: 1,
      payroll_payout_day: 10,
      payroll_payout_month_offset: 1,
      reason: "   ",
      idempotency_key: IDEM_KEY_1,
    }),
    { ok: false, code: "PROJECT_INPUT_INVALID" },
  );

  // Profile patch also accepts schedule fields
  const patchValid = parseUpdateProjectProfileBody({
    expected_version: 2,
    patch: {
      workday_cutoff_day: 30,
      workday_check_window_days: 4,
      payroll_publish_day: 5,
      payroll_publish_month_offset: 1,
      payroll_payout_day: 10,
      payroll_payout_month_offset: 1,
    },
    reason: "Cập nhật qua profile",
    idempotency_key: IDEM_KEY_1,
  });
  assert.equal(patchValid.ok, true);
  assert.equal(patchValid.value.patch.workday_cutoff_day, 30);

  // Projector validates exact response shape
  const projected = projectProjectHubPayrollScheduleResult({
    project_id: "PRJ-A",
    version: 3,
    revision_id: REV_ID_1,
    workday_cutoff_day: 31,
    workday_check_window_days: 3,
    payroll_publish_day: 5,
    payroll_publish_month_offset: 1,
    payroll_payout_day: 10,
    payroll_payout_month_offset: 1,
    updated_at: TS,
  });
  assert.ok(projected);
  assert.equal(projected.version, 3);
  assert.equal(projected.workday_cutoff_day, 31);
});

test("PATCH /api/projects/[projectId]/payroll-schedule enforces CSRF, OCC, RBAC, and no-store", async () => {
  const rpcCalls = [];
  const repo = createProjectHubRepository(async (name, args) => {
    rpcCalls.push({ name, args });
    if (args.p_project_id === "PRJ-DENIED") {
      return {
        data: null,
        error: { code: "42501", message: "PROJECT_PAYROLL_SCHEDULE_DENIED" },
      };
    }
    if (args.p_expected_version === 99) {
      return { data: null, error: { code: "PT409", message: "VERSION_CONFLICT" } };
    }
    return {
      data: {
        project_id: args.p_project_id,
        version: args.p_expected_version + 1,
        revision_id: REV_ID_1,
        workday_cutoff_day: args.p_workday_cutoff_day,
        workday_check_window_days: args.p_workday_check_window_days,
        payroll_publish_day: args.p_payroll_publish_day,
        payroll_publish_month_offset: args.p_payroll_publish_month_offset,
        payroll_payout_day: args.p_payroll_payout_day,
        payroll_payout_month_offset: args.p_payroll_payout_month_offset,
        updated_at: TS,
      },
      error: null,
    };
  });

  const deps = { resolveSession: makeInternalSession(ACCT_APP_ID), repository: repo };
  const payload = {
    expected_version: 2,
    workday_cutoff_day: 31,
    workday_check_window_days: 3,
    payroll_publish_day: 5,
    payroll_publish_month_offset: 1,
    payroll_payout_day: 10,
    payroll_payout_month_offset: 1,
    reason: "Thiết lập lịch chốt công tháng 12",
    idempotency_key: IDEM_KEY_1,
  };

  // Cross-origin CSRF rejected
  const csrfRes = await handleUpdateProjectPayrollSchedule(
    new Request(`${BI_ORIGIN}/api/projects/PRJ-A/payroll-schedule`, {
      method: "PATCH",
      headers: {
        origin: "https://evil.example",
        host: BI_HOST,
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
    }),
    "PRJ-A",
    deps,
  );
  assert.equal(csrfRes.status, 403);
  assert.equal((await csrfRes.json()).code, "CSRF_REJECTED");

  // Happy path
  const okRes = await handleUpdateProjectPayrollSchedule(
    new Request(`${BI_ORIGIN}/api/projects/PRJ-A/payroll-schedule`, {
      method: "PATCH",
      headers: {
        origin: BI_ORIGIN,
        host: BI_HOST,
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
    }),
    "PRJ-A",
    deps,
  );
  assert.equal(okRes.status, 200);
  assert.match(okRes.headers.get("cache-control") ?? "", /no-store/i);
  const okBody = await okRes.json();
  assert.equal(okBody.ok, true);
  assert.equal(okBody.data.version, 3);
  assert.equal(okBody.data.workday_cutoff_day, 31);
  assert.equal(rpcCalls[0].name, "project_hub_update_payroll_schedule_v1");

  // RBAC denied
  const deniedRes = await handleUpdateProjectPayrollSchedule(
    new Request(`${BI_ORIGIN}/api/projects/PRJ-DENIED/payroll-schedule`, {
      method: "PATCH",
      headers: {
        origin: BI_ORIGIN,
        host: BI_HOST,
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
    }),
    "PRJ-DENIED",
    deps,
  );
  assert.equal(deniedRes.status, 403);
  assert.equal((await deniedRes.json()).code, "PROJECT_PAYROLL_SCHEDULE_DENIED");

  // OCC version conflict
  const conflictRes = await handleUpdateProjectPayrollSchedule(
    new Request(`${BI_ORIGIN}/api/projects/PRJ-A/payroll-schedule`, {
      method: "PATCH",
      headers: {
        origin: BI_ORIGIN,
        host: BI_HOST,
        "content-type": "application/json",
      },
      body: JSON.stringify({ ...payload, expected_version: 99 }),
    }),
    "PRJ-A",
    deps,
  );
  assert.equal(conflictRes.status, 409);
  assert.equal((await conflictRes.json()).code, "VERSION_CONFLICT");

  assert.equal(
    classifyProjectHubError({ code: "42501", message: "PROJECT_PAYROLL_SCHEDULE_DENIED" }),
    "PROJECT_PAYROLL_SCHEDULE_DENIED",
  );
  assert.equal(
    classifyProjectHubError({ code: "22023", message: "PROJECT_PAYROLL_SCHEDULE_ORDER_INVALID" }),
    "PROJECT_PAYROLL_SCHEDULE_ORDER_INVALID",
  );
});

test("projectProjectHubDetail projects 6 schedule fields, can_edit_payroll_schedule, and latest_payroll_cycle", () => {
  const detail = projectProjectHubDetail({
    profile: {
      project_id: "PRJ-A",
      display_name: "Dự án A",
      active: true,
      version: 3,
      lifecycle_status: "ACTIVE",
      priority_level: "NORMAL",
      customer_name: null,
      manufacturing_industry: null,
      default_province_id: null,
      default_province_code: null,
      default_province_name: null,
      default_industrial_park_id: null,
      default_industrial_park_code: null,
      default_industrial_park_name: null,
      rehire_policy: "ALLOWED",
      rehire_cooldown_days: null,
      operational_notes: null,
      workday_cutoff_day: 31,
      workday_check_window_days: 3,
      payroll_publish_day: 5,
      payroll_publish_month_offset: 1,
      payroll_payout_day: 10,
      payroll_payout_month_offset: 1,
      latest_payroll_cycle: {
        cycle_id: CYCLE_ID_1,
        period_id: PERIOD_ID,
        period_code: "2026-12",
        period_label: "Tháng 12/2026",
        cycle_status: "WORKDAY_CHECKING",
        cutoff_due_date: "2026-12-31",
        check_deadline_at: "2027-01-03T08:00:00.000Z",
        payslip_due_date: "2027-01-05",
        payout_due_date: "2027-01-10",
        workday_published_at: TS,
        workday_finalized_at: null,
        payslip_published_at: null,
        payroll_paid_at: null,
        latest_workday_batch_id: BATCH_ID_A,
        latest_payslip_batch_id: null,
      },
      location: null,
      created_at: TS,
      updated_at: TS,
    },
    permissions: {
      can_create_project: false,
      can_edit_master: false,
      can_edit_gps: false,
      can_manage_pms: false,
      can_manage_team_scopes: false,
      can_manage_accountants: false,
      can_view_workforce_stats: false,
      can_view_finance_summary: true,
      can_create_recruitment_brief: false,
      can_manage_media: false,
      can_edit_payroll_schedule: true,
    },
    organization: {
      managers: [],
      accountants: [],
      next_accountant_version: 1,
      team_scopes: [],
    },
    workforce_summary: null,
    recruitment_crm_summary: {
      published_brief_count: 0,
      withdrawn_brief_count: 0,
      total_applications_count: 0,
      unread_applications_count: 0,
      crm_funnel: {
        open_total: 0,
        new_count: 0,
        contacting_count: 0,
        interview_scheduled_count: 0,
        converted_count: 0,
        closed_no_convert_count: 0,
        waiting_entry_handoffs_count: 0,
        pending_reconcile_conversions: 0,
        active_desired_leads_count: 0,
        open_attribution_disputes_count: 0,
      },
      briefs: [],
    },
    finance_summary: {
      total_payable_minor: "0",
      total_advance_minor: "0",
      net_balance_minor: "0",
      overdue_payable_minor: "0",
      overdue_entry_count: 0,
      due_today_payable_minor: "0",
      due_today_entry_count: 0,
      open_periods: [],
      latest_payroll_cycle: {
        cycle_id: CYCLE_ID_1,
        period_id: PERIOD_ID,
        period_code: "2026-12",
        period_label: "Tháng 12/2026",
        cycle_status: "WORKDAY_CHECKING",
        cutoff_due_date: "2026-12-31",
        check_deadline_at: "2027-01-03T08:00:00.000Z",
        payslip_due_date: "2027-01-05",
        payout_due_date: "2027-01-10",
        workday_published_at: TS,
        workday_finalized_at: null,
        payslip_published_at: null,
        payroll_paid_at: null,
        latest_workday_batch_id: BATCH_ID_A,
        latest_payslip_batch_id: null,
      },
      salary_advance_summary: {
        open_count: 0,
        open_amount_vnd: "0",
        approved_count: 0,
        approved_amount_vnd: "0",
        pending_evidence_count: 0,
      },
    },
  });
  assert.ok(detail);
  assert.equal(detail.permissions.can_edit_payroll_schedule, true);
  assert.equal(detail.profile.workday_cutoff_day, 31);
  assert.equal(detail.profile.latest_payroll_cycle?.cycle_status, "WORKDAY_CHECKING");
  assert.equal(detail.finance_summary?.latest_payroll_cycle?.cycle_id, CYCLE_ID_1);
});

// ===========================================================================
// 2. Workday Payroll Project-Scoped Upload, Rematch, Cycles & Finalize
// ===========================================================================

test("PROJECT_ACCOUNTANT can upload/rematch/publish/finalize ONLY assigned scope_project_id; cross-project & company-wide blocked", async () => {
  const storage = createMemoryStorage();
  const createdCalls = [];
  const cccdHash = createHash("sha256").update("036095001111").digest("hex");

  function makeMockWorkdayRepo(mode) {
    const isAdmin = mode === "admin";
    const batches = new Map();
    batches.set(BATCH_ID_B, {
      batch_id: BATCH_ID_B,
      period_id: PERIOD_ID,
      scope_project_id: "PRJ-B",
      scope_project_name: "Dự án B",
      revision: 1,
      file_name: "b.xlsx",
      file_sha256: "b".repeat(64),
      file_size_bytes: 1200,
      schema_version: "schema_v1",
      status: "VALIDATED",
      is_stale: false,
      summary_json: { scope_project_id: "PRJ-B" },
      uploaded_by_app_user_id: ADMIN_APP_ID,
      published_by_app_user_id: null,
      published_at: null,
      rejected_by_app_user_id: null,
      rejected_at: null,
      rejection_reason: null,
      created_at: TS,
      updated_at: TS,
    });

    return {
      batches,
      async getActorAccess() {
        return {
          ok: true,
          data: {
            app_user_id: isAdmin ? ADMIN_APP_ID : ACCT_APP_ID,
            display_name: isAdmin ? "Admin" : "KT Dự án A",
            employee_code: isAdmin ? "HRP001" : "HRP010",
            is_full_admin: isAdmin,
            can_manage_payroll: isAdmin,
            can_manage_scoped_payroll: true,
            can_read_all_projects: isAdmin,
            is_project_scoped_readonly: false,
            managed_project_ids: [],
            accountant_project_ids: isAdmin ? [] : ["PRJ-A"],
            manageable_project_ids: isAdmin ? ["PRJ-A", "PRJ-B"] : ["PRJ-A"],
            recruiter_project_ids: [],
            allowed_project_ids: isAdmin ? ["PRJ-A", "PRJ-B"] : ["PRJ-A"],
          },
        };
      },
      async getMatchingContext({ project_ids }) {
        return {
          ok: true,
          data: {
            period: {
              period_id: PERIOD_ID,
              period_code: "2026-12",
              label: "Tháng 12/2026",
              default_start_date: "2026-12-01",
              default_end_date: "2026-12-31",
              status: "OPEN",
            },
            project_ids: project_ids ?? ["PRJ-A", "PRJ-B"],
            candidates: [
              {
                worker_id: WORKER_ID,
                worker_code: "NLD-001",
                full_name: "Nguyễn Văn An",
                national_id_hash: cccdHash,
                masked_cccd: "***1111",
                episodes: [
                  {
                    episode_id: ENTRY_ID,
                    project_id: "PRJ-A",
                    join_date: "2026-12-01",
                    leave_date: null,
                  },
                ],
              },
            ],
            company_aliases: [
              { normalized_alias: "nha may a", raw_alias: "Nhà máy A", project_id: "PRJ-A", active: true },
              { normalized_alias: "nha may b", raw_alias: "Nhà máy B", project_id: "PRJ-B", active: true },
            ],
            recruiter_aliases: [],
          },
        };
      },
      async createBatch(input) {
        createdCalls.push(input);
        const batch = {
          batch_id: BATCH_ID_A,
          period_id: input.period_id,
          scope_project_id: input.summary_json.scope_project_id ?? null,
          scope_project_name: input.summary_json.scope_project_id ? "Dự án A" : null,
          revision: 1,
          file_name: input.file_name,
          file_sha256: input.file_sha256,
          file_size_bytes: input.file_size_bytes,
          schema_version: "schema_v1",
          status: "VALIDATED",
          is_stale: false,
          summary_json: input.summary_json,
          uploaded_by_app_user_id: input.app_user_id,
          published_by_app_user_id: null,
          published_at: null,
          check_opened_at: null,
          check_deadline_at: null,
          workday_finalized_at: null,
          workday_finalized_by_app_user_id: null,
          rejected_by_app_user_id: null,
          rejected_at: null,
          rejection_reason: null,
          created_at: TS,
          updated_at: TS,
        };
        batches.set(batch.batch_id, batch);
        return { ok: true, data: batch };
      },
      async getBatch({ batch_id }) {
        const b = batches.get(batch_id);
        if (!b) return { ok: false, code: "WORKDAY_BATCH_NOT_FOUND" };
        return {
          ok: true,
          data: {
            batch: b,
            period: {
              period_id: PERIOD_ID,
              period_code: "2026-12",
              label: "Tháng 12/2026",
              default_start_date: "2026-12-01",
              default_end_date: "2026-12-31",
              status: "OPEN",
            },
          },
        };
      },
      async listRows() {
        return { ok: true, data: { total_count: 0, limit: 500, offset: 0, has_more: false, read_only: false, rows: [] } };
      },
      async rematchBatch({ batch_id }) {
        return { ok: true, data: batches.get(batch_id) };
      },
      async publishBatch({ batch_id }) {
        const b = batches.get(batch_id);
        const pub = { ...b, status: "PUBLISHED", published_at: TS, check_opened_at: TS, check_deadline_at: "2027-01-02T08:00:00.000Z" };
        batches.set(batch_id, pub);
        return {
          ok: true,
          data: {
            batch: pub,
            stale_batch_count: 0,
            cycle: {
              cycle_id: CYCLE_ID_1,
              period_id: PERIOD_ID,
              project_id: "PRJ-A",
              cycle_status: "WORKDAY_CHECKING",
              cutoff_due_date: "2026-12-31",
              check_deadline_at: "2027-01-02T08:00:00.000Z",
              payslip_due_date: "2027-01-05",
              payout_due_date: "2027-01-10",
              workday_published_at: TS,
              latest_workday_batch_id: batch_id,
            },
          },
        };
      },
      async finalizeWorkdayBatch({ batch_id, force_before_deadline }) {
        if (!force_before_deadline && batch_id === BATCH_ID_B) {
          return { ok: false, code: "WORKDAY_CHECK_WINDOW_ACTIVE" };
        }
        const b = batches.get(batch_id);
        const fin = { ...b, workday_finalized_at: TS, workday_finalized_by_app_user_id: ACCT_APP_ID };
        return {
          ok: true,
          data: {
            batch: fin,
            auto_confirmed_now_count: 2,
            confirmation_summary: {
              total_verified_rows: 5,
              confirmed_by_worker_count: 2,
              auto_confirmed_count: 2,
              disputed_count: 1,
              pending_count: 0,
            },
            cycle: {
              cycle_id: CYCLE_ID_1,
              period_id: PERIOD_ID,
              project_id: "PRJ-A",
              cycle_status: "WORKDAY_FINALIZED",
              cutoff_due_date: "2026-12-31",
              check_deadline_at: "2027-01-02T08:00:00.000Z",
              payslip_due_date: "2027-01-05",
              payout_due_date: "2027-01-10",
              workday_published_at: TS,
              workday_finalized_at: TS,
              latest_workday_batch_id: batch_id,
            },
          },
        };
      },
    };
  }

  const xlsxValidA = await buildXlsxBytes([
    [1, "Nhà máy A", "Nguyễn Văn An", "2026-12-01", "", 0, 26, 0, 0, 26, 208, "HR", ""],
  ]);
  const xlsxCrossProject = await buildXlsxBytes([
    [1, "Nhà máy A", "Nguyễn Văn An", "2026-12-01", "", 0, 26, 0, 0, 26, 208, "HR", ""],
    [2, "Nhà máy B", "Trần Thị Bình", "2026-12-01", "", 0, 24, 0, 0, 24, 192, "HR", ""],
  ]);

  const makeUploadReq = (bytes, scopeProjectId) => {
    const fd = new FormData();
    fd.append("period_id", PERIOD_ID);
    if (scopeProjectId !== undefined) {
      fd.append("scope_project_id", scopeProjectId);
    }
    fd.append("file", new File([bytes], "bang_cong.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
    return new Request(`${BI_ORIGIN}/api/workday-payroll/batches`, {
      method: "POST",
      headers: { origin: BI_ORIGIN, host: BI_HOST },
      body: fd,
    });
  };

  const acctRepo = makeMockWorkdayRepo("accountant");
  const acctDeps = { resolveSession: makeInternalSession(ACCT_APP_ID), repository: acctRepo, storage };

  // 1) PROJECT_ACCOUNTANT cannot upload company-wide batch (scope_project_id omitted)
  const companyDenied = await handleUploadWorkdayBatch(makeUploadReq(xlsxValidA, undefined), acctDeps);
  assert.equal(companyDenied.status, 403);
  assert.equal((await companyDenied.json()).code, "WORKDAY_FORBIDDEN");
  assert.equal(storage.objects.size, 0);

  // 2) PROJECT_ACCOUNTANT cannot upload for unassigned PRJ-B
  const otherProjDenied = await handleUploadWorkdayBatch(makeUploadReq(xlsxValidA, "PRJ-B"), acctDeps);
  assert.equal(otherProjDenied.status, 403);
  assert.equal((await otherProjDenied.json()).code, "WORKDAY_FORBIDDEN");
  assert.equal(storage.objects.size, 0);

  // 3) Cross-project row inside PRJ-A file rejected BEFORE R2 upload
  const crossRowRes = await handleUploadWorkdayBatch(makeUploadReq(xlsxCrossProject, "PRJ-A"), acctDeps);
  assert.equal(crossRowRes.status, 403);
  assert.equal((await crossRowRes.json()).code, "WORKDAY_CROSS_PROJECT_ROW_FORBIDDEN");
  assert.equal(storage.objects.size, 0);

  // 4) PROJECT_ACCOUNTANT uploads PRJ-A cleanly -> scope_project_id stored in summary_json
  const acctUploadOk = await handleUploadWorkdayBatch(makeUploadReq(xlsxValidA, "PRJ-A"), acctDeps);
  assert.equal(acctUploadOk.status, 201);
  const acctUploadJson = await acctUploadOk.json();
  assert.equal(acctUploadJson.ok, true);
  assert.equal(acctUploadJson.data.batch.scope_project_id, "PRJ-A");
  assert.equal(createdCalls[0].summary_json.scope_project_id, "PRJ-A");
  assert.equal(storage.objects.size, 1);

  // 5) PROJECT_ACCOUNTANT rematch: allowed on PRJ-A, forbidden on PRJ-B
  const rematchOwn = await handleRematchWorkdayBatch(
    new Request(`${BI_ORIGIN}/api/workday-payroll/batches/${BATCH_ID_A}/rematch`, {
      method: "POST",
      headers: { origin: BI_ORIGIN, host: BI_HOST },
    }),
    acctDeps,
    BATCH_ID_A,
  );
  assert.equal(rematchOwn.status, 200);

  const rematchOther = await handleRematchWorkdayBatch(
    new Request(`${BI_ORIGIN}/api/workday-payroll/batches/${BATCH_ID_B}/rematch`, {
      method: "POST",
      headers: { origin: BI_ORIGIN, host: BI_HOST },
    }),
    acctDeps,
    BATCH_ID_B,
  );
  assert.equal(rematchOther.status, 403);
  assert.equal((await rematchOther.json()).code, "WORKDAY_FORBIDDEN");

  // 6) Publish returns batch + cycle
  const pubRes = await handlePublishWorkdayBatch(
    new Request(`${BI_ORIGIN}/api/workday-payroll/batches/${BATCH_ID_A}/publish`, {
      method: "POST",
      headers: { origin: BI_ORIGIN, host: BI_HOST },
    }),
    acctDeps,
    BATCH_ID_A,
  );
  assert.equal(pubRes.status, 200);
  const pubJson = await pubRes.json();
  assert.equal(pubJson.data.cycle.cycle_status, "WORKDAY_CHECKING");

  // 7) Finalize workday batch (with empty body & with JSON body + 409 check window active)
  const finActiveRes = await handleFinalizeWorkdayBatch(
    new Request(`${BI_ORIGIN}/api/workday-payroll/batches/${BATCH_ID_B}/finalize`, {
      method: "POST",
      headers: { origin: BI_ORIGIN, host: BI_HOST, "content-type": "application/json" },
      body: JSON.stringify({ force_before_deadline: false }),
    }),
    acctDeps,
    BATCH_ID_B,
  );
  assert.equal(finActiveRes.status, 409);
  assert.equal((await finActiveRes.json()).code, "WORKDAY_CHECK_WINDOW_ACTIVE");

  const finOkRes = await handleFinalizeWorkdayBatch(
    new Request(`${BI_ORIGIN}/api/workday-payroll/batches/${BATCH_ID_A}/finalize`, {
      method: "POST",
      headers: { origin: BI_ORIGIN, host: BI_HOST },
    }),
    acctDeps,
    BATCH_ID_A,
  );
  assert.equal(finOkRes.status, 200);
  const finOkJson = await finOkRes.json();
  assert.equal(finOkJson.data.auto_confirmed_now_count, 2);
  assert.equal(finOkJson.data.confirmation_summary.disputed_count, 1);
  assert.equal(finOkJson.data.cycle.cycle_status, "WORKDAY_FINALIZED");

  // 8) Global Admin still uploads legacy company-wide batch (scope_project_id = null)
  const adminRepo = makeMockWorkdayRepo("admin");
  const adminDeps = { resolveSession: makeInternalSession(ADMIN_APP_ID), repository: adminRepo, storage };
  const legacyRes = await handleUploadWorkdayBatch(makeUploadReq(xlsxCrossProject, undefined), adminDeps);
  assert.equal(legacyRes.status, 201);
  assert.equal(createdCalls[1].summary_json.scope_project_id, undefined);
});

test("GET /api/workday-payroll/cycles validates query params and returns project cycle matrix", async () => {
  const rpcCalls = [];
  const repo = createWorkdayPayrollRepository(async (name, args) => {
    rpcCalls.push({ name, args });
    return {
      data: {
        period: {
          period_id: PERIOD_ID,
          period_code: "2026-12",
          label: "Tháng 12/2026",
          default_start_date: "2026-12-01",
          default_end_date: "2026-12-31",
          status: "OPEN",
        },
        cycles: [
          {
            cycle_id: CYCLE_ID_1,
            period_id: PERIOD_ID,
            project_id: "PRJ-A",
            project_name: "Dự án A",
            lifecycle_status: "ACTIVE",
            schedule: {
              workday_cutoff_day: 31,
              workday_check_window_days: 3,
              payroll_publish_day: 5,
              payroll_publish_month_offset: 1,
              payroll_payout_day: 10,
              payroll_payout_month_offset: 1,
            },
            cutoff_due_date: "2026-12-31",
            check_deadline_at: "2027-01-03T08:00:00.000Z",
            payslip_due_date: "2027-01-05",
            payout_due_date: "2027-01-10",
            assigned_accountant_user_id: ACCT_APP_ID,
            assigned_accountant_name: "KT Dự án A",
            cycle_status: "WORKDAY_CHECKING",
            workday_published_at: TS,
            workday_finalized_at: null,
            payslip_published_at: null,
            payroll_paid_at: null,
            latest_workday_batch_id: BATCH_ID_A,
            latest_workday_batch_revision: 1,
            latest_workday_batch_status: "PUBLISHED",
            latest_payslip_batch_id: null,
            confirmation_stats: {
              total_verified_rows: 10,
              confirmed_by_worker_count: 6,
              auto_confirmed_count: 0,
              disputed_count: 1,
              pending_count: 3,
            },
            milestone_statuses: {
              cutoff: "DONE_ON_TIME",
              check: "DUE_SOON",
              payslip: "UPCOMING",
              payout: "UPCOMING",
            },
            can_manage_project: true,
            can_finalize_workday: true,
          },
        ],
      },
      error: null,
    };
  });

  const deps = { resolveSession: makeInternalSession(ACCT_APP_ID), repository: repo };

  // Missing period_id -> 400
  const badQuery = await handleListWorkdayProjectCycles(
    new Request(`${BI_ORIGIN}/api/workday-payroll/cycles`),
    deps,
  );
  assert.equal(badQuery.status, 400);
  assert.equal((await badQuery.json()).code, "WORKDAY_INVALID_QUERY");

  // Unknown param -> 400
  const unknownParam = await handleListWorkdayProjectCycles(
    new Request(`${BI_ORIGIN}/api/workday-payroll/cycles?period_id=${PERIOD_ID}&foo=1`),
    deps,
  );
  assert.equal(unknownParam.status, 400);

  // Valid query with project_id filter
  const okRes = await handleListWorkdayProjectCycles(
    new Request(`${BI_ORIGIN}/api/workday-payroll/cycles?period_id=${PERIOD_ID}&project_id=PRJ-A`),
    deps,
  );
  assert.equal(okRes.status, 200);
  const okBody = await okRes.json();
  assert.equal(okBody.ok, true);
  assert.equal(okBody.data.cycles.length, 1);
  assert.equal(okBody.data.cycles[0].milestone_statuses.cutoff, "DONE_ON_TIME");
  assert.equal(rpcCalls[0].name, "workday_payroll_list_project_cycles_v1");
  assert.equal(rpcCalls[0].args.p_project_id, "PRJ-A");

  // Error classifier covers all new SQL tokens
  assert.equal(
    classifyWorkdayError({ code: "42501", message: "WORKDAY_CROSS_PROJECT_ROW_FORBIDDEN" }),
    "WORKDAY_CROSS_PROJECT_ROW_FORBIDDEN",
  );
  assert.equal(
    classifyWorkdayError({ code: "22023", message: "WORKDAY_CHECK_WINDOW_ACTIVE" }),
    "WORKDAY_CHECK_WINDOW_ACTIVE",
  );
  assert.equal(
    classifyWorkdayError({ code: "22023", message: "WORKDAY_BATCH_ALREADY_FINALIZED" }),
    "WORKDAY_BATCH_ALREADY_FINALIZED",
  );
});

// ===========================================================================
// 3. Worker Portal Workday Check & Confirm APIs (Zero-PII + CSRF + Server Session)
// ===========================================================================

test("Worker Portal GET /api/worker/workday-check & POST /api/worker/workday-check/confirm enforce session, CSRF, zero-PII & state transitions", async () => {
  const rpcCalls = [];
  const repo = createWorkerPortalRepository(async (name, args) => {
    rpcCalls.push({ name, args });
    if (name === "worker_portal_list_workday_checks_v1") {
      return {
        data: {
          worker: {
            worker_account_id: WORKER_ACCOUNT_ID,
            worker_id: WORKER_ID,
            worker_code: "NLD-001",
            display_name: "Nguyễn Văn Công Nhân",
          },
          periods: [
            {
              period_id: PERIOD_ID,
              period_code: "2026-12",
              label: "Tháng 12/2026",
              default_start_date: "2026-12-01",
              default_end_date: "2026-12-31",
              status: "OPEN",
            },
          ],
          items: [
            {
              row_id: ROW_ID_1,
              batch_id: BATCH_ID_A,
              period_id: PERIOD_ID,
              period_code: "2026-12",
              period_label: "Tháng 12/2026",
              project_id: "PRJ-A",
              project_name: "Dự án A",
              entry_id: ENTRY_ID,
              employee_code: "HRP-2026-0001",
              total_workdays: 26,
              hc_workdays: 24,
              cn_workdays: 2,
              holiday_workdays: 0,
              prev_month_workdays: 0,
              total_hours: 208,
              match_tier: "AUTO_DETERMINISTIC",
              published_at: TS,
              check_opened_at: TS,
              check_deadline_at: "2027-01-02T08:00:00.000Z",
              workday_finalized_at: null,
              check_window_days: 3,
              check_window_status: "OPEN",
              confirmation_state: null,
              confirmed_at: null,
              worker_note: null,
              dispute_request_id: null,
              dispute_request_code: null,
              dispute_status: null,
              can_confirm: true,
              can_dispute: true,
            },
          ],
        },
        error: null,
      };
    }
    if (name === "worker_portal_confirm_workday_v1") {
      if (args.p_row_id === "66666666-6666-4666-8666-666666666662") {
        return { data: null, error: { code: "22023", message: "WORKDAY_ROW_DISPUTED" } };
      }
      if (args.p_row_id === "66666666-6666-4666-8666-666666666663") {
        return { data: null, error: { code: "22023", message: "WORKDAY_CHECK_FINALIZED" } };
      }
      return {
        data: {
          confirmation: {
            confirmation_id: CONF_ID_1,
            row_id: args.p_row_id,
            period_id: PERIOD_ID,
            project_id: "PRJ-A",
            confirmation_state: "CONFIRMED_BY_WORKER",
            confirmed_at: TS,
            worker_note: args.p_worker_note,
          },
          already_confirmed: false,
        },
        error: null,
      };
    }
    return { data: null, error: { code: "P0002", message: "NOT_FOUND" } };
  });

  const deps = { resolveSession: makeWorkerSession(), repository: repo };

  // Feature flag off -> 404
  const flagOff = await handleWorkerPortalListWorkdayChecks(
    new Request(`${PORTAL_ORIGIN}/api/worker/workday-check`),
    "false",
    deps,
  );
  assert.equal(flagOff.status, 404);

  // Disallowed authority header -> 400
  const badHeader = await handleWorkerPortalListWorkdayChecks(
    new Request(`${PORTAL_ORIGIN}/api/worker/workday-check`, {
      headers: { "x-worker-account-id": WORKER_ACCOUNT_ID },
    }),
    "true",
    deps,
  );
  assert.equal(badHeader.status, 400);
  assert.equal((await badHeader.json()).code, "CLIENT_AUTHORITY_FIELD_FORBIDDEN");

  // Internal staff cannot access worker portal API -> 403
  const staffBlocked = await handleWorkerPortalListWorkdayChecks(
    new Request(`${PORTAL_ORIGIN}/api/worker/workday-check`),
    "true",
    { resolveSession: makeInternalSession(ADMIN_APP_ID), repository: repo },
  );
  assert.equal(staffBlocked.status, 403);

  // GET /api/worker/workday-check happy path + zero-PII + security headers
  const listRes = await handleWorkerPortalListWorkdayChecks(
    new Request(`${PORTAL_ORIGIN}/api/worker/workday-check?period_id=${PERIOD_ID}`),
    "true",
    deps,
  );
  assert.equal(listRes.status, 200);
  assert.equal(listRes.headers.get("cache-control"), "private, no-store");
  assert.equal(listRes.headers.get("x-content-type-options"), "nosniff");
  assert.equal(listRes.headers.get("referrer-policy"), "no-referrer");
  const listJson = await listRes.json();
  assert.equal(listJson.ok, true);
  assert.equal(listJson.items.length, 1);
  assert.equal(listJson.items[0].check_window_status, "OPEN");
  assert.equal(listJson.items[0].can_confirm, true);
  // Zero PII leaked
  const serialized = JSON.stringify(listJson);
  assert.doesNotMatch(serialized, /national_id|cccd_hash|phone/i);
  assert.equal(rpcCalls[0].args.p_auth_subject, AUTH_SUBJECT);

  // POST /api/worker/workday-check/confirm CSRF rejected
  const csrfConfirm = await handleWorkerPortalConfirmWorkday(
    new Request(`${PORTAL_ORIGIN}/api/worker/workday-check/confirm`, {
      method: "POST",
      headers: {
        origin: "https://evil.example",
        host: PORTAL_HOST,
        "content-type": "application/json",
      },
      body: JSON.stringify({ row_id: ROW_ID_1 }),
    }),
    "true",
    deps,
  );
  assert.equal(csrfConfirm.status, 403);
  assert.equal((await csrfConfirm.json()).code, "CSRF_REJECTED");

  // Forbidden authority field in body rejected
  const forbiddenBody = await handleWorkerPortalConfirmWorkday(
    new Request(`${PORTAL_ORIGIN}/api/worker/workday-check/confirm`, {
      method: "POST",
      headers: {
        origin: PORTAL_ORIGIN,
        host: PORTAL_HOST,
        "content-type": "application/json",
      },
      body: JSON.stringify({ row_id: ROW_ID_1, worker_account_id: WORKER_ACCOUNT_ID }),
    }),
    "true",
    deps,
  );
  assert.equal(forbiddenBody.status, 400);
  assert.equal((await forbiddenBody.json()).code, "CLIENT_AUTHORITY_FIELD_FORBIDDEN");

  // POST confirm happy path
  const okConfirm = await handleWorkerPortalConfirmWorkday(
    new Request(`${PORTAL_ORIGIN}/api/worker/workday-check/confirm`, {
      method: "POST",
      headers: {
        origin: PORTAL_ORIGIN,
        host: PORTAL_HOST,
        "content-type": "application/json",
      },
      body: JSON.stringify({ row_id: ROW_ID_1, worker_note: "Đã kiểm tra đủ 26 công" }),
    }),
    "true",
    deps,
  );
  assert.equal(okConfirm.status, 200);
  assert.equal(okConfirm.headers.get("cache-control"), "private, no-store");
  const okConfirmJson = await okConfirm.json();
  assert.equal(okConfirmJson.ok, true);
  assert.equal(okConfirmJson.confirmation.confirmation_state, "CONFIRMED_BY_WORKER");
  assert.equal(okConfirmJson.already_confirmed, false);

  // Disputed row -> 409 WORKDAY_ROW_DISPUTED
  const disputedRes = await handleWorkerPortalConfirmWorkday(
    new Request(`${PORTAL_ORIGIN}/api/worker/workday-check/confirm`, {
      method: "POST",
      headers: {
        origin: PORTAL_ORIGIN,
        host: PORTAL_HOST,
        "content-type": "application/json",
      },
      body: JSON.stringify({ row_id: "66666666-6666-4666-8666-666666666662" }),
    }),
    "true",
    deps,
  );
  assert.equal(disputedRes.status, 409);
  assert.equal((await disputedRes.json()).code, "WORKDAY_ROW_DISPUTED");

  // Finalized batch -> 409 WORKDAY_CHECK_FINALIZED
  const finalizedRes = await handleWorkerPortalConfirmWorkday(
    new Request(`${PORTAL_ORIGIN}/api/worker/workday-check/confirm`, {
      method: "POST",
      headers: {
        origin: PORTAL_ORIGIN,
        host: PORTAL_HOST,
        "content-type": "application/json",
      },
      body: JSON.stringify({ row_id: "66666666-6666-4666-8666-666666666663" }),
    }),
    "true",
    deps,
  );
  assert.equal(finalizedRes.status, 409);
  assert.equal((await finalizedRes.json()).code, "WORKDAY_CHECK_FINALIZED");

  // Parsers & classifier sanity
  assert.equal(
    parseWorkerPortalWorkdayCheckQuery(new URL(`${PORTAL_ORIGIN}/api/worker/workday-check?period_id=bad`)).ok,
    false,
  );
  assert.equal(
    parseWorkerPortalConfirmWorkdayBody({ row_id: ROW_ID_1, worker_note: "a".repeat(1001) }).ok,
    false,
  );
  assert.deepEqual(
    classifyWorkerPortalRpcError({ code: "22023", message: "WORKDAY_ROW_NOT_FOUND" }, { portalContext: true }),
    { code: "WORKDAY_ROW_NOT_FOUND" },
  );
});

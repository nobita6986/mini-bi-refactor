import assert from "node:assert/strict";
import test from "node:test";

import ExcelJS from "exceljs";

import {
  handleExportAccountingKpi,
  handleListAccountingKpi,
  handleLockAccountingKpi,
  handleRecomputeAccountingKpi,
} from "./api.ts";
import {
  accountingKpiGradeLabel,
  accountingKpiHttpStatusForError,
  parseAccountingKpiComputeBody,
  parseAccountingKpiListQuery,
  parseAccountingKpiLockBody,
} from "./contract.ts";
import {
  classifyAccountingKpiError,
  createAccountingKpiRepository,
} from "./repository.ts";

const AUTH_SUBJECT = "11111111-1111-4111-8111-111111111111";
const APP_USER_ID = "22222222-2222-4222-8222-222222222222";
const PA_USER_ID = "33333333-3333-4333-8333-333333333333";
const DA_USER_ID = "44444444-4444-4444-8444-444444444444";
const HOST = "bi.example.test";
const ORIGIN = `https://${HOST}`;

function makeSession(overrides = {}) {
  return {
    authenticated: true,
    actor: {
      ok: true,
      actor: {
        auth_subject: AUTH_SUBJECT,
        app_user_id: APP_USER_ID,
        enabled: true,
        partner_account: null,
        worker_account: null,
        ...overrides,
      },
    },
  };
}

function makeUnauthenticatedSession() {
  return {
    authenticated: false,
    actor: {
      ok: false,
      reason: "UNAUTHENTICATED",
    },
  };
}

function makeSameOriginPost(path, body) {
  return new Request(`${ORIGIN}${path}`, {
    method: "POST",
    headers: {
      host: HOST,
      origin: ORIGIN,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

function makeSampleListResult(overrides = {}) {
  return {
    period_code: "2026-12",
    period_id: "55555555-5555-4555-8555-555555555555",
    start_date: "2026-12-01",
    end_date: "2026-12-31",
    access: {
      app_user_id: APP_USER_ID,
      display_name: "Giám đốc Tài chính",
      can_compute: true,
      can_lock: true,
      can_view_all: true,
      view_scope: "ALL",
      is_project_accountant: false,
      is_disbursing_accountant: false,
    },
    is_locked: false,
    has_stale_snapshots: false,
    snapshots: [
      {
        snapshot_id: "66666666-6666-4666-8666-666666666661",
        period_code: "2026-12",
        period_id: "55555555-5555-4555-8555-555555555555",
        accountant_app_user_id: PA_USER_ID,
        accountant_name: "=SUM(A1:A2) Nguyễn Thị Dự Án",
        employee_code: "KT-DA-01",
        role_kind: "PROJECT_ACCOUNTANT",
        total_score: 92.5,
        metric_scores_json: {
          workday_publish_timeliness: {
            label: "Chốt & đăng bảng công đúng hạn",
            weight: 25,
            score: 25,
            on_time_count: 2,
            late_count: 0,
            missing_count: 0,
            total_count: 2,
            no_data: false,
          },
          workday_check_and_dispute_sla: {
            label: "Đóng check công & xử lý khiếu nại đúng hạn",
            weight: 20,
            score: 17.5,
            check_on_time_count: 2,
            check_late_count: 0,
            check_missing_count: 0,
            dispute_on_time_count: 3,
            dispute_total_count: 4,
            on_time_count: 5,
            total_count: 6,
            no_data: false,
          },
          payslip_publish_timeliness: {
            label: "Đăng phiếu lương đúng hạn",
            weight: 25,
            score: 25,
            on_time_count: 2,
            late_count: 0,
            missing_count: 0,
            total_count: 2,
            no_data: false,
          },
          payroll_and_advance_accuracy: {
            label: "Độ chính xác bảng lương & đối soát ứng lương",
            weight: 15,
            score: 15,
            total_rows: 100,
            error_rows: 0,
            advance_mismatch_rows: 0,
            unmatched_rows: 0,
            disputed_payslip_rows: 0,
            compensated_recon_rows: 0,
            no_data: false,
          },
          advance_approval_and_vendor_reconcile: {
            label: "Duyệt ứng lương & đối soát Vendor đúng hạn",
            weight: 15,
            score: 10,
            sla_hours: 24,
            advance_on_time_count: 4,
            advance_total_count: 6,
            vendor_reconcile_done_count: 2,
            vendor_reconcile_total_count: 3,
            no_data: false,
          },
        },
        project_breakdown_json: [
          {
            project_id: "77777777-7777-4777-8777-777777777771",
            project_name: "+CMD() Dự án Bắc Ninh",
            cycle_status: "PAID",
            cutoff_due_date: "2027-01-03",
            workday_published_at: "2027-01-03T10:00:00Z",
            workday_status: "ON_TIME",
            check_deadline_at: "2027-01-05T10:00:00Z",
            workday_finalized_at: "2027-01-05T08:00:00Z",
            check_status: "ON_TIME",
            payslip_due_date: "2027-01-08",
            payslip_published_at: "2027-01-08T09:00:00Z",
            payslip_status: "ON_TIME",
            payslip_total_rows: 100,
            payslip_error_rows: 0,
            advance_mismatch_rows: 0,
            dispute_total_count: 4,
            dispute_on_time_count: 3,
            advance_total_count: 6,
            advance_on_time_count: 4,
            vendor_reconcile_total: 3,
            vendor_reconcile_done: 2,
          },
        ],
        is_stale: false,
        is_locked: false,
        locked_at: null,
        locked_by_app_user_id: null,
        locked_by_name: null,
        lock_reason: null,
        computed_at: "2026-12-30T08:00:00Z",
        computed_by_app_user_id: APP_USER_ID,
        computed_by_name: "Giám đốc Tài chính",
        source_fingerprint: "fp-pa-01",
      },
      {
        snapshot_id: "66666666-6666-4666-8666-666666666662",
        period_code: "2026-12",
        period_id: "55555555-5555-4555-8555-555555555555",
        accountant_app_user_id: DA_USER_ID,
        accountant_name: "Trần Văn Chi Tiền",
        employee_code: "KT-CT-01",
        role_kind: "DISBURSING_ACCOUNTANT",
        total_score: 100,
        metric_scores_json: {
          payroll_payout_timeliness: {
            label: "Chi lương dự án đúng hạn",
            weight: 40,
            score: 40,
            on_time_count: 2,
            late_count: 0,
            unpaid_count: 0,
            total_count: 2,
            payment_evidence_count: 2,
            no_data: false,
          },
          salary_advance_disbursement_sla: {
            label: "Giải ngân ứng lương đúng hạn (24h, không phạt thiếu bill)",
            weight: 35,
            score: 35,
            sla_hours: 24,
            on_time_count: 8,
            late_count: 0,
            unpaid_count: 0,
            total_count: 8,
            bill_uploaded_count: 0,
            optional_bill_penalty_applied: false,
            no_data: false,
          },
          vendor_ap_tax_and_disburse_tasks: {
            label: "Chi trả Vendor AP, Thuế & phiếu chi nội bộ",
            weight: 25,
            score: 25,
            vendor_ap_on_time_count: 3,
            vendor_ap_total_count: 3,
            tax_settled_count: 1,
            tax_total_count: 1,
            disburse_task_on_time_count: 5,
            disburse_task_total_count: 5,
            no_data: false,
          },
        },
        project_breakdown_json: [
          {
            project_id: "77777777-7777-4777-8777-777777777771",
            project_name: "+CMD() Dự án Bắc Ninh",
            cycle_status: "PAID",
            payslip_published_at: "2027-01-08T09:00:00Z",
            payout_due_date: "2027-01-10",
            payroll_paid_at: "2027-01-10T07:30:00Z",
            payout_status: "ON_TIME",
            has_payment_evidence: true,
          },
        ],
        is_stale: false,
        is_locked: false,
        locked_at: null,
        locked_by_app_user_id: null,
        locked_by_name: null,
        lock_reason: null,
        computed_at: "2026-12-30T08:00:00Z",
        computed_by_app_user_id: APP_USER_ID,
        computed_by_name: "Giám đốc Tài chính",
        source_fingerprint: "fp-da-01",
      },
    ],
    ...overrides,
  };
}

function makeStubRepo(overrides = {}) {
  return {
    listSnapshots: async () => ({ ok: true, data: makeSampleListResult() }),
    computePeriod: async (input) => ({
      ok: true,
      data: {
        period_code: input.period_code,
        period_id: "55555555-5555-4555-8555-555555555555",
        start_date: `${input.period_code}-01`,
        end_date: `${input.period_code}-31`,
        snapshot_count: 2,
        is_locked: false,
        computed_at: "2026-12-30T09:00:00Z",
        snapshots: makeSampleListResult().snapshots,
      },
    }),
    setLock: async (input) => ({
      ok: true,
      data: {
        period_code: input.period_code,
        is_locked: input.locked,
        updated_count: 2,
        lock_reason: input.reason,
        locked_at: input.locked ? "2026-12-30T10:00:00Z" : null,
        snapshots: makeSampleListResult().snapshots.map((s) => ({
          ...s,
          is_locked: input.locked,
          lock_reason: input.reason,
        })),
      },
    }),
    ...overrides,
  };
}

test("contract parsers validate query, compute body, lock body, and error classification", () => {
  const fixedNow = new Date("2026-12-15T10:00:00Z");

  // Default period + ALL role filter
  const q1 = parseAccountingKpiListQuery(new URL(`${ORIGIN}/api/finance/accounting-kpi?role_kind=ALL`), fixedNow);
  assert.deepEqual(q1, { ok: true, value: { period_code: "2026-12", role_kind: null } });

  // Specific period + role
  const q2 = parseAccountingKpiListQuery(
    new URL(`${ORIGIN}/api/finance/accounting-kpi?period_code=2026-11&role_kind=project_accountant`),
    fixedNow,
  );
  assert.deepEqual(q2, {
    ok: true,
    value: { period_code: "2026-11", role_kind: "PROJECT_ACCOUNTANT" },
  });

  // Invalid period & role & extra query
  assert.deepEqual(
    parseAccountingKpiListQuery(new URL(`${ORIGIN}/api/finance/accounting-kpi?period_code=2026-13`)),
    { ok: false, code: "ACCOUNTING_KPI_INVALID_PERIOD" },
  );
  assert.deepEqual(
    parseAccountingKpiListQuery(new URL(`${ORIGIN}/api/finance/accounting-kpi?role_kind=BOSS`)),
    { ok: false, code: "ACCOUNTING_KPI_INVALID_ROLE_KIND" },
  );
  assert.deepEqual(
    parseAccountingKpiListQuery(new URL(`${ORIGIN}/api/finance/accounting-kpi?unknown=1`)),
    { ok: false, code: "ACCOUNTING_KPI_INVALID_QUERY" },
  );
  assert.deepEqual(
    parseAccountingKpiListQuery(
      new URL(`${ORIGIN}/api/finance/accounting-kpi?period_code=2026-12&period_code=2026-11`),
    ),
    { ok: false, code: "ACCOUNTING_KPI_INVALID_QUERY" },
  );

  // Compute body
  assert.deepEqual(parseAccountingKpiComputeBody({ period_code: "2026-12" }), {
    ok: true,
    value: { period_code: "2026-12", force_recompute: false },
  });
  assert.deepEqual(
    parseAccountingKpiComputeBody({ period_code: "2026-12", force_recompute: true }),
    { ok: true, value: { period_code: "2026-12", force_recompute: true } },
  );
  assert.deepEqual(
    parseAccountingKpiComputeBody({ period_code: "2026-12", force_recompute: "yes" }),
    { ok: false, code: "ACCOUNTING_KPI_INVALID_INPUT" },
  );
  assert.deepEqual(
    parseAccountingKpiComputeBody({ period_code: "2026-12", extra: 1 }),
    { ok: false, code: "ACCOUNTING_KPI_INVALID_INPUT" },
  );

  // Lock body
  assert.deepEqual(
    parseAccountingKpiLockBody({
      period_code: "2026-12",
      locked: true,
      reason: "  Chốt KPI cuối tháng 12  ",
    }),
    {
      ok: true,
      value: {
        period_code: "2026-12",
        locked: true,
        reason: "Chốt KPI cuối tháng 12",
      },
    },
  );
  assert.deepEqual(
    parseAccountingKpiLockBody({ period_code: "2026-12", locked: true, reason: "a" }),
    { ok: false, code: "ACCOUNTING_KPI_REASON_REQUIRED" },
  );
  assert.deepEqual(
    parseAccountingKpiLockBody({ period_code: "2026-12", locked: false, reason: "bad\u0000reason" }),
    { ok: false, code: "ACCOUNTING_KPI_REASON_REQUIRED" },
  );

  // Error classification & HTTP status mapping
  assert.equal(
    classifyAccountingKpiError({ message: "ACCOUNTING_KPI_PERIOD_LOCKED" }),
    "ACCOUNTING_KPI_PERIOD_LOCKED",
  );
  assert.equal(
    classifyAccountingKpiError({ code: "PT409", message: "locked" }),
    "ACCOUNTING_KPI_PERIOD_LOCKED",
  );
  assert.equal(accountingKpiHttpStatusForError("ACCOUNTING_KPI_PERIOD_LOCKED"), 409);
  assert.equal(
    classifyAccountingKpiError({ message: "ACCOUNTING_KPI_FORBIDDEN" }),
    "ACCOUNTING_KPI_FORBIDDEN",
  );
  assert.equal(
    classifyAccountingKpiError({ code: "42501", message: "permission denied" }),
    "ACCOUNTING_KPI_FORBIDDEN",
  );
  assert.equal(accountingKpiHttpStatusForError("ACCOUNTING_KPI_FORBIDDEN"), 403);
  assert.equal(
    classifyAccountingKpiError({ message: "ACCOUNTING_KPI_NOT_FOUND" }),
    "ACCOUNTING_KPI_NOT_FOUND",
  );
  assert.equal(accountingKpiHttpStatusForError("ACCOUNTING_KPI_NOT_FOUND"), 404);
  assert.equal(
    classifyAccountingKpiError({ message: "unexpected db failure" }),
    "ACCOUNTING_KPI_UNAVAILABLE",
  );
  assert.equal(accountingKpiGradeLabel(96), "Xuất sắc (A+)");
  assert.equal(accountingKpiGradeLabel(86), "Tốt (A)");
  assert.equal(accountingKpiGradeLabel(76), "Khá (B)");
  assert.equal(accountingKpiGradeLabel(60), "Đạt (C)");
  assert.equal(accountingKpiGradeLabel(45), "Cần cải thiện (D)");
});

test("createAccountingKpiRepository wires exact Migration #413 RPC names and parameters", async () => {
  const rpcCalls = [];
  const repo = createAccountingKpiRepository(async (name, args) => {
    rpcCalls.push({ name, args });
    return { data: makeSampleListResult(), error: null };
  });

  await repo.listSnapshots({
    auth_subject: AUTH_SUBJECT,
    app_user_id: APP_USER_ID,
    period_code: "2026-12",
    role_kind: "PROJECT_ACCOUNTANT",
  });
  await repo.computePeriod({
    auth_subject: AUTH_SUBJECT,
    app_user_id: APP_USER_ID,
    period_code: "2026-12",
    force_recompute: true,
  });
  await repo.setLock({
    auth_subject: AUTH_SUBJECT,
    app_user_id: APP_USER_ID,
    period_code: "2026-12",
    locked: true,
    reason: "Chốt cuối kỳ",
  });

  assert.deepEqual(rpcCalls, [
    {
      name: "accounting_kpi_list_snapshots_v1",
      args: {
        p_auth_subject: AUTH_SUBJECT,
        p_app_user_id: APP_USER_ID,
        p_period_code: "2026-12",
        p_role_kind: "PROJECT_ACCOUNTANT",
      },
    },
    {
      name: "accounting_kpi_compute_period_v1",
      args: {
        p_auth_subject: AUTH_SUBJECT,
        p_app_user_id: APP_USER_ID,
        p_period_code: "2026-12",
        p_force_recompute: true,
      },
    },
    {
      name: "accounting_kpi_set_lock_v1",
      args: {
        p_auth_subject: AUTH_SUBJECT,
        p_app_user_id: APP_USER_ID,
        p_period_code: "2026-12",
        p_locked: true,
        p_reason: "Chốt cuối kỳ",
      },
    },
  ]);
});

test("GET /api/finance/accounting-kpi enforces auth, role scope, and Owner Decision #5 (no bill penalty)", async () => {
  let receivedInput = null;
  const repo = makeStubRepo({
    listSnapshots: async (input) => {
      receivedInput = input;
      return { ok: true, data: makeSampleListResult() };
    },
  });

  // Admin/BoD happy path
  const res = await handleListAccountingKpi(
    new Request(`${ORIGIN}/api/finance/accounting-kpi?period_code=2026-12`),
    { resolveSession: async () => makeSession(), repository: repo },
  );
  assert.equal(res.status, 200);
  assert.match(res.headers.get("cache-control") ?? "", /no-store/i);
  assert.deepEqual(receivedInput, {
    auth_subject: AUTH_SUBJECT,
    app_user_id: APP_USER_ID,
    period_code: "2026-12",
    role_kind: null,
  });
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.data.access.view_scope, "ALL");
  assert.equal(body.data.snapshots.length, 2);

  // Verify Owner Decision #5 (PR #156): optional salary-advance bill uploads do NOT penalize Disbursing Accountant
  const disbursing = body.data.snapshots.find((s) => s.role_kind === "DISBURSING_ACCOUNTANT");
  assert.equal(disbursing.metric_scores_json.salary_advance_disbursement_sla.bill_uploaded_count, 0);
  assert.equal(disbursing.metric_scores_json.salary_advance_disbursement_sla.optional_bill_penalty_applied, false);
  assert.equal(disbursing.metric_scores_json.salary_advance_disbursement_sla.score, 35);

  // Accountant SELF scope
  const selfRes = await handleListAccountingKpi(
    new Request(`${ORIGIN}/api/finance/accounting-kpi?period_code=2026-12&role_kind=PROJECT_ACCOUNTANT`),
    {
      resolveSession: async () => makeSession({ app_user_id: PA_USER_ID }),
      repository: makeStubRepo({
        listSnapshots: async () => ({
          ok: true,
          data: makeSampleListResult({
            access: {
              app_user_id: PA_USER_ID,
              display_name: "Nguyễn Thị Dự Án",
              can_compute: false,
              can_lock: false,
              can_view_all: false,
              view_scope: "SELF",
              is_project_accountant: true,
              is_disbursing_accountant: false,
            },
            snapshots: [makeSampleListResult().snapshots[0]],
          }),
        }),
      }),
    },
  );
  assert.equal(selfRes.status, 200);
  const selfBody = await selfRes.json();
  assert.equal(selfBody.data.access.view_scope, "SELF");
  assert.equal(selfBody.data.snapshots.length, 1);

  // Unauthenticated -> 401
  const unauthRes = await handleListAccountingKpi(
    new Request(`${ORIGIN}/api/finance/accounting-kpi?period_code=2026-12`),
    { resolveSession: async () => makeUnauthenticatedSession(), repository: repo },
  );
  assert.equal(unauthRes.status, 401);

  // External worker blocked -> 403
  const workerRes = await handleListAccountingKpi(
    new Request(`${ORIGIN}/api/finance/accounting-kpi?period_code=2026-12`),
    {
      resolveSession: async () => makeSession({ worker_account: { worker_id: "w-1" } }),
      repository: repo,
    },
  );
  assert.equal(workerRes.status, 403);
  assert.equal((await workerRes.json()).code, "ACCOUNTING_KPI_FORBIDDEN");

  // Disallowed authority header -> 403
  const forgedHeaderRes = await handleListAccountingKpi(
    new Request(`${ORIGIN}/api/finance/accounting-kpi?period_code=2026-12`, {
      headers: { "x-app-user-id": PA_USER_ID },
    }),
    { resolveSession: async () => makeSession(), repository: repo },
  );
  assert.equal(forgedHeaderRes.status, 403);
  assert.equal((await forgedHeaderRes.json()).code, "CLIENT_AUTHORITY_FIELD_FORBIDDEN");

  // Unauthorized internal role from RPC -> 403
  const forbiddenRes = await handleListAccountingKpi(
    new Request(`${ORIGIN}/api/finance/accounting-kpi?period_code=2026-12`),
    {
      resolveSession: async () => makeSession(),
      repository: makeStubRepo({
        listSnapshots: async () => ({ ok: false, code: "ACCOUNTING_KPI_FORBIDDEN" }),
      }),
    },
  );
  assert.equal(forbiddenRes.status, 403);
  assert.equal((await forbiddenRes.json()).code, "ACCOUNTING_KPI_FORBIDDEN");
});

test("POST /api/finance/accounting-kpi/recompute enforces CSRF, JSON payload, locked period 409, and happy path", async () => {
  const calls = [];
  const repo = makeStubRepo({
    computePeriod: async (input) => {
      calls.push(input);
      return makeStubRepo().computePeriod(input);
    },
  });

  // Cross-origin CSRF rejected
  const csrfRes = await handleRecomputeAccountingKpi(
    new Request(`${ORIGIN}/api/finance/accounting-kpi/recompute`, {
      method: "POST",
      headers: {
        origin: "https://evil.example.test",
        "content-type": "application/json",
      },
      body: JSON.stringify({ period_code: "2026-12" }),
    }),
    { resolveSession: async () => makeSession(), repository: repo },
  );
  assert.equal(csrfRes.status, 403);
  assert.equal((await csrfRes.json()).code, "CSRF_REJECTED");

  // Wrong content-type -> 415
  const ctRes = await handleRecomputeAccountingKpi(
    new Request(`${ORIGIN}/api/finance/accounting-kpi/recompute`, {
      method: "POST",
      headers: { host: HOST, origin: ORIGIN, "content-type": "text/plain" },
      body: "{}",
    }),
    { resolveSession: async () => makeSession(), repository: repo },
  );
  assert.equal(ctRes.status, 415);

  // Client authority field in JSON body -> 403
  const forgedBodyRes = await handleRecomputeAccountingKpi(
    makeSameOriginPost("/api/finance/accounting-kpi/recompute", {
      period_code: "2026-12",
      app_user_id: PA_USER_ID,
    }),
    { resolveSession: async () => makeSession(), repository: repo },
  );
  assert.equal(forgedBodyRes.status, 403);
  assert.equal((await forgedBodyRes.json()).code, "CLIENT_AUTHORITY_FIELD_FORBIDDEN");

  // Locked period -> 409
  const lockedRes = await handleRecomputeAccountingKpi(
    makeSameOriginPost("/api/finance/accounting-kpi/recompute", { period_code: "2026-12" }),
    {
      resolveSession: async () => makeSession(),
      repository: makeStubRepo({
        computePeriod: async () => ({ ok: false, code: "ACCOUNTING_KPI_PERIOD_LOCKED" }),
      }),
    },
  );
  assert.equal(lockedRes.status, 409);
  assert.equal((await lockedRes.json()).code, "ACCOUNTING_KPI_PERIOD_LOCKED");

  // Happy path
  const okRes = await handleRecomputeAccountingKpi(
    makeSameOriginPost("/api/finance/accounting-kpi/recompute", {
      period_code: "2026-12",
      force_recompute: true,
    }),
    { resolveSession: async () => makeSession(), repository: repo },
  );
  assert.equal(okRes.status, 200);
  assert.match(okRes.headers.get("cache-control") ?? "", /no-store/i);
  const okBody = await okRes.json();
  assert.equal(okBody.ok, true);
  assert.equal(okBody.data.snapshot_count, 2);
  assert.deepEqual(calls, [
    {
      auth_subject: AUTH_SUBJECT,
      app_user_id: APP_USER_ID,
      period_code: "2026-12",
      force_recompute: true,
    },
  ]);
});

test("POST /api/finance/accounting-kpi/lock validates reason, 404 when empty, and locks/unlocks period", async () => {
  const calls = [];
  const repo = makeStubRepo({
    setLock: async (input) => {
      calls.push(input);
      return makeStubRepo().setLock(input);
    },
  });

  // Short reason -> 400
  const shortRes = await handleLockAccountingKpi(
    makeSameOriginPost("/api/finance/accounting-kpi/lock", {
      period_code: "2026-12",
      locked: true,
      reason: "x",
    }),
    { resolveSession: async () => makeSession(), repository: repo },
  );
  assert.equal(shortRes.status, 400);
  assert.equal((await shortRes.json()).code, "ACCOUNTING_KPI_REASON_REQUIRED");

  // No snapshots -> 404
  const notFoundRes = await handleLockAccountingKpi(
    makeSameOriginPost("/api/finance/accounting-kpi/lock", {
      period_code: "2026-12",
      locked: true,
      reason: "Khóa chốt kỳ KPI",
    }),
    {
      resolveSession: async () => makeSession(),
      repository: makeStubRepo({
        setLock: async () => ({ ok: false, code: "ACCOUNTING_KPI_NOT_FOUND" }),
      }),
    },
  );
  assert.equal(notFoundRes.status, 404);
  assert.equal((await notFoundRes.json()).code, "ACCOUNTING_KPI_NOT_FOUND");

  // Lock & Unlock happy paths
  const lockRes = await handleLockAccountingKpi(
    makeSameOriginPost("/api/finance/accounting-kpi/lock", {
      period_code: "2026-12",
      locked: true,
      reason: "Chốt bảng điểm KPI tháng 12",
    }),
    { resolveSession: async () => makeSession(), repository: repo },
  );
  assert.equal(lockRes.status, 200);
  assert.equal((await lockRes.json()).data.is_locked, true);

  const unlockRes = await handleLockAccountingKpi(
    makeSameOriginPost("/api/finance/accounting-kpi/lock", {
      period_code: "2026-12",
      locked: false,
      reason: "Mở khóa cập nhật phiếu lương bổ sung",
    }),
    { resolveSession: async () => makeSession(), repository: repo },
  );
  assert.equal(unlockRes.status, 200);
  assert.equal((await unlockRes.json()).data.is_locked, false);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].locked, true);
  assert.equal(calls[1].locked, false);
});

test("GET /api/finance/accounting-kpi/export generates white-label 3-sheet Excel with formula neutralization", async () => {
  const res = await handleExportAccountingKpi(
    new Request(`${ORIGIN}/api/finance/accounting-kpi/export?period_code=2026-12`),
    {
      resolveSession: async () => makeSession(),
      repository: makeStubRepo(),
      resolveBranding: async () => ({ brandName: "Acme Workforce" }),
    },
  );
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-disposition") ?? "", /KPI_Phong_Ke_Toan_2026-12\.xlsx/);
  assert.match(res.headers.get("cache-control") ?? "", /no-store/i);
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");

  const buffer = Buffer.from(await res.arrayBuffer());
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);

  // White-label branding verified
  assert.equal(wb.creator, "Acme Workforce BI");
  assert.deepEqual(
    wb.worksheets.map((s) => s.name),
    ["Tong_Hop_KPI_Ke_Toan", "Chi_Tiet_KT_Du_An", "Chi_Tiet_KT_Chi_Tien"],
  );

  // Formula neutralization verified across sheets
  const summarySheet = wb.getWorksheet("Tong_Hop_KPI_Ke_Toan");
  const paNameCell = String(summarySheet.getRow(5).getCell(3).value ?? "");
  assert.ok(paNameCell.startsWith("'="), `Expected neutralized formula cell, got: ${paNameCell}`);

  const paSheet = wb.getWorksheet("Chi_Tiet_KT_Du_An");
  const paProjectCell = String(paSheet.getRow(2).getCell(3).value ?? "");
  assert.ok(paProjectCell.startsWith("'+"), `Expected neutralized project name, got: ${paProjectCell}`);

  const daSheet = wb.getWorksheet("Chi_Tiet_KT_Chi_Tien");
  const daProjectCell = String(daSheet.getRow(2).getCell(3).value ?? "");
  assert.ok(daProjectCell.startsWith("'+"), `Expected neutralized project name, got: ${daProjectCell}`);
  assert.equal(daSheet.getRow(2).getCell(8).value, "Có");

  // Forbidden user cannot export
  const denied = await handleExportAccountingKpi(
    new Request(`${ORIGIN}/api/finance/accounting-kpi/export?period_code=2026-12`),
    {
      resolveSession: async () => makeSession(),
      repository: makeStubRepo({
        listSnapshots: async () => ({ ok: false, code: "ACCOUNTING_KPI_FORBIDDEN" }),
      }),
    },
  );
  assert.equal(denied.status, 403);
});

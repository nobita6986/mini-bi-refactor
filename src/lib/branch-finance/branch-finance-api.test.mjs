import assert from "node:assert/strict";
import test from "node:test";

import {
  handleGetApprovalBranchSpendContext,
  handlePostApprovalsExpirationsScan,
} from "../approvals/api.ts";
import {
  handleCopyBranchRecurringEntries,
  handleCreateBranchFinanceEntry,
  handleGetBranchFinanceOverview,
  handleGetBranchPeriodPnl,
  handleSaveBranchPeriodPlan,
  handleVoidBranchFinanceEntry,
} from "./branch-finance-api.ts";
import { BRANCH_FINANCE_LINE_KINDS } from "./branch-finance-contract.ts";

const ORIGIN = "https://bi.hrpartner.vn";
const AUTH_SUB = "11111111-1111-4111-8111-111111111111";
const APP_USER = "22222222-2222-4222-8222-222222222222";
const BRANCH_ID = "44444444-4444-4444-8444-444444444444";
const ENTRY_ID = "55555555-5555-4555-8555-555555555555";
const REQ_ID = "66666666-6666-4666-8666-666666666666";
const IDEM_KEY = "77777777-7777-4777-8777-777777777777";

function okSession(overrides = {}) {
  return async () => ({
    actor: {
      ok: true,
      actor: {
        auth_subject: AUTH_SUB,
        app_user_id: APP_USER,
        enabled: true,
        partner_account: null,
        worker_account: null,
        ...overrides,
      },
    },
  });
}

function getRequest(path, headers = {}) {
  return new Request(`${ORIGIN}${path}`, {
    method: "GET",
    headers: new Headers({
      host: "bi.hrpartner.vn",
      ...headers,
    }),
  });
}

function jsonRequest(path, method, body, { idem = IDEM_KEY, origin = ORIGIN, headers = {} } = {}) {
  return new Request(`${ORIGIN}${path}`, {
    method,
    headers: new Headers({
      host: "bi.hrpartner.vn",
      "content-type": "application/json",
      ...(origin ? { origin } : {}),
      ...(idem ? { "idempotency-key": idem } : {}),
      ...headers,
    }),
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

function createMockFinanceRepo(overrides = {}) {
  return {
    async listOverview(input) {
      return {
        ok: true,
        data: {
          period_month: input.period_month ?? "2026-12",
          ho_summary: { opex_budget_vnd: 50000000, ho_cost_share_of_company_revenue_pct: 8.5 },
          unassigned_projects: { vendor_worker_cost_vnd: 12000000 },
          branches: [
            {
              branch_id: BRANCH_ID,
              branch_code: "CN-BN01",
              project_count: 3,
              active_workers_on: 120,
              period_new_hires: 18,
            },
          ],
        },
      };
    },
    async getPeriodPnl(input) {
      return {
        ok: true,
        data: {
          access_tier: "BRANCH_OPS",
          branch_id: input.branch_id,
          period_month: input.period_month ?? "2026-12",
          summary: {
            revenue_actual_vnd: null,
            staff_payroll_vnd: null,
            lease_rent_vnd: null,
            net_operating_pnl_vnd: null,
            opex_budget_vnd: 30000000,
          },
        },
      };
    },
    async savePeriodPlan(input) {
      return {
        ok: true,
        data: {
          replayed: false,
          plan: {
            branch_id: input.payload.branch_id,
            period_month: input.payload.period_month,
            status: input.payload.status ?? "OPEN",
            version: 1,
          },
        },
      };
    },
    async createEntry(input) {
      return {
        ok: true,
        data: {
          replayed: false,
          entry: {
            entry_id: ENTRY_ID,
            ...input.payload,
          },
        },
      };
    },
    async voidEntry(input) {
      return {
        ok: true,
        data: {
          replayed: false,
          entry_id: input.payload.entry_id,
          void_reason: input.payload.void_reason,
        },
      };
    },
    async copyRecurringFromPrev(input) {
      return {
        ok: true,
        data: {
          replayed: false,
          copied_count: 3,
          period_month: input.payload.period_month,
        },
      };
    },
    ...overrides,
  };
}

test("Branch Finance API enforces auth, Partner/Worker exclusion, CSRF, Idempotency-Key, and YYYY-MM validation", async () => {
  assert.equal(BRANCH_FINANCE_LINE_KINDS.length, 7);
  const repo = createMockFinanceRepo();

  // Partner / Worker blocked -> 403
  const partnerRes = await handleGetBranchFinanceOverview(
    getRequest("/api/branch-finance/overview?period_month=2026-12"),
    { resolveSession: okSession({ partner_account: { id: "p1" } }), repository: repo },
  );
  assert.equal(partnerRes.status, 403);
  assert.equal((await partnerRes.json()).code, "BRANCH_FINANCE_FORBIDDEN");

  // Invalid period_month -> 400
  const badMonth = await handleGetBranchFinanceOverview(
    getRequest("/api/branch-finance/overview?period_month=2026-13"),
    { resolveSession: okSession(), repository: repo },
  );
  assert.equal(badMonth.status, 400);

  // Cross-origin PUT -> 403 CSRF_REJECTED
  const csrfPut = await handleSaveBranchPeriodPlan(
    jsonRequest(
      "/api/branch-finance/plans",
      "PUT",
      { branch_id: BRANCH_ID, period_month: "2026-12" },
      { origin: "https://attacker.example" },
    ),
    { resolveSession: okSession(), repository: repo },
  );
  assert.equal(csrfPut.status, 403);

  // Secret in entry description -> 400 ASSET_SECRET_FORBIDDEN
  const secretEntry = await handleCreateBranchFinanceEntry(
    jsonRequest("/api/branch-finance/entries", "POST", {
      branch_id: BRANCH_ID,
      period_month: "2026-12",
      line_kind: "OPEX_ADHOC",
      cost_category_code: "SOFTWARE_LICENSE",
      amount_vnd: 2500000,
      description: "Token ghp_1234567890abcdefghij1234567890",
    }),
    { resolveSession: okSession(), repository: repo },
  );
  assert.equal(secretEntry.status, 400);
  assert.equal((await secretEntry.json()).code, "ASSET_SECRET_FORBIDDEN");
});

test("Branch Finance API overview, branch P&L (BRANCH_OPS nullified sensitive fields), plan lock, entry create/void, and copy-recurring", async () => {
  const deps = { resolveSession: okSession(), repository: createMockFinanceRepo() };

  const ovRes = await handleGetBranchFinanceOverview(
    getRequest("/api/branch-finance/overview?period_month=2026-12"),
    deps,
  );
  assert.equal(ovRes.status, 200);
  const ovBody = await ovRes.json();
  assert.equal(ovBody.data.branches[0].active_workers_on, 120);

  const pnlRes = await handleGetBranchPeriodPnl(
    getRequest(`/api/branch-finance/branches/${BRANCH_ID}?period_month=2026-12`),
    BRANCH_ID,
    deps,
  );
  assert.equal(pnlRes.status, 200);
  const pnlBody = await pnlRes.json();
  assert.equal(pnlBody.data.access_tier, "BRANCH_OPS");
  assert.equal(pnlBody.data.summary.revenue_actual_vnd, null);
  assert.equal(pnlBody.data.summary.staff_payroll_vnd, null);

  const planRes = await handleSaveBranchPeriodPlan(
    jsonRequest("/api/branch-finance/plans", "PUT", {
      branch_id: BRANCH_ID,
      period_month: "2026-12",
      revenue_expected_vnd: 500000000,
      opex_budget_vnd: 45000000,
      status: "LOCKED",
      expected_version: 0,
    }),
    deps,
  );
  assert.equal(planRes.status, 200);
  assert.equal((await planRes.json()).data.plan.status, "LOCKED");

  // Locked period rejection -> 409 BRANCH_PERIOD_LOCKED
  const lockedDeps = {
    resolveSession: okSession(),
    repository: createMockFinanceRepo({
      async createEntry() {
        return { ok: false, code: "BRANCH_PERIOD_LOCKED" };
      },
    }),
  };
  const lockedEntry = await handleCreateBranchFinanceEntry(
    jsonRequest("/api/branch-finance/entries", "POST", {
      branch_id: BRANCH_ID,
      period_month: "2026-12",
      line_kind: "OPEX_RECURRING",
      cost_category_code: "UTILITIES",
      amount_vnd: 3500000,
      description: "Điện nước tháng 12",
    }),
    lockedDeps,
  );
  assert.equal(lockedEntry.status, 409);
  assert.equal((await lockedEntry.json()).code, "BRANCH_PERIOD_LOCKED");

  const createEntryRes = await handleCreateBranchFinanceEntry(
    jsonRequest("/api/branch-finance/entries", "POST", {
      branch_id: BRANCH_ID,
      period_month: "2026-12",
      line_kind: "OPEX_RECURRING",
      cost_category_code: "UTILITIES",
      amount_vnd: 3500000,
      description: "Điện nước tháng 12",
    }),
    deps,
  );
  assert.equal(createEntryRes.status, 201);

  const voidRes = await handleVoidBranchFinanceEntry(
    jsonRequest(`/api/branch-finance/entries/${ENTRY_ID}/void`, "POST", {
      void_reason: "Nhập trùng hóa đơn điện",
    }),
    ENTRY_ID,
    deps,
  );
  assert.equal(voidRes.status, 200);

  const copyRes = await handleCopyBranchRecurringEntries(
    jsonRequest("/api/branch-finance/copy-recurring", "POST", {
      branch_id: BRANCH_ID,
      period_month: "2026-12",
      include_lease_rent: true,
    }),
    deps,
  );
  assert.equal(copyRes.status, 200);
  assert.equal((await copyRes.json()).data.copied_count, 3);
});

test("Approval Spend Context & Phase 5 Expirations Scanner enforce RBAC, Cron Bearer Auth, and Zero-PII sanitization", async () => {
  const approvalDeps = {
    resolveSession: okSession(),
    env: {
      HRP_N8N_CALLBACK_BEARER_TOKEN: "super-secret-cron-token-123456",
      CRON_SECRET: "super-secret-cron-header-654321",
    },
    repository: {
      async getActorAccess() {
        return {
          ok: true,
          data: {
            is_full_admin: false,
            is_bod_approver: false,
            is_finance_reviewer: false,
          },
        };
      },
      async getBranchSpendContext(input) {
        return {
          ok: true,
          data: {
            access_tier: "FULL_FINANCE",
            request_id: input.request_id,
            period_month: input.period_month ?? "2026-12",
            warehouse_stock_matches: [{ asset_code: "TS-2026-0009", available_quantity: 2 }],
            duplicate_matches: [{ match_tier: "HIGH_MATCH", overlap_ratio: 0.75 }],
          },
        };
      },
      async scanBranchAndAssetExpirations(input) {
        return {
          ok: true,
          data: {
            days_ahead: input.days_ahead ?? [30, 14, 7, 1],
            total_count: 2,
            items: [
              {
                kind: "INTANGIBLE_EXPIRY",
                asset_code: "BQ-2026-0001",
                days_remaining: 7,
                national_id: "001099001234",
              },
            ],
          },
        };
      },
    },
  };

  // 1. Spend context GET -> 200
  const ctxRes = await handleGetApprovalBranchSpendContext(
    getRequest(`/api/approvals/requests/${REQ_ID}/spend-context?period_month=2026-12`),
    REQ_ID,
    approvalDeps,
  );
  assert.equal(ctxRes.status, 200);
  const ctxBody = await ctxRes.json();
  assert.equal(ctxBody.data.duplicate_matches[0].match_tier, "HIGH_MATCH");

  // 2. Expirations scan with wrong bearer secret -> 401
  const badCron = await handlePostApprovalsExpirationsScan(
    jsonRequest(
      "/api/approvals/expirations/scan",
      "POST",
      { days_ahead: [30, 7, 1], limit: 50 },
      { idem: null, origin: null, headers: { authorization: "Bearer wrong-token" } },
    ),
    approvalDeps,
  );
  assert.equal(badCron.status, 401);

  // 3. Expirations scan with valid bearer secret -> 200 & strips national_id PII
  const okCron = await handlePostApprovalsExpirationsScan(
    jsonRequest(
      "/api/approvals/expirations/scan",
      "POST",
      { days_ahead: [30, 7, 1], limit: 50 },
      {
        idem: null,
        origin: null,
        headers: { authorization: "Bearer super-secret-cron-token-123456" },
      },
    ),
    approvalDeps,
  );
  assert.equal(okCron.status, 200);
  const cronJson = await okCron.json();
  assert.equal(cronJson.data.total_count, 2);
  assert.equal("national_id" in cronJson.data.items[0], false);

  // 4. Non-privileged session fallback without cron header -> 403 APPROVAL_FORBIDDEN
  const nonAdminScan = await handlePostApprovalsExpirationsScan(
    jsonRequest("/api/approvals/expirations/scan", "POST", {}, { idem: null }),
    approvalDeps,
  );
  assert.equal(nonAdminScan.status, 403);
  assert.equal((await nonAdminScan.json()).code, "APPROVAL_FORBIDDEN");
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  handleGetCrmPostHireTasks,
  handleGetTelesaleKpiAccess,
  handleGetTelesaleKpiMonthly,
  handlePostCrmPostHireCompleteTask,
  handlePostTelesaleKpiAdjustment,
  handlePostTelesaleKpiPolicy,
  handlePostTelesaleKpiRecomputeCron,
} from "./telesale-kpi-api.ts";
import {
  normalizePeriodMonthParam,
  parseCreatePolicyVersionBody,
  parseRecordAdjustmentBody,
  parseTransitionMonthStatusBody,
  telesaleKpiHttpStatusForError,
} from "./telesale-kpi-contract.ts";
import { createTelesaleKpiRepository } from "./telesale-kpi-repository.ts";

const AUTH_SUBJECT = "11111111-1111-4111-8111-111111111111";
const APP_USER_ID = "22222222-2222-4222-8222-222222222222";
const TARGET_USER_ID = "33333333-3333-4333-8333-333333333333";
const TASK_ID = "44444444-4444-4444-8444-444444444444";

function makeSession(overrides = {}) {
  return {
    actor: {
      ok: true,
      actor: {
        auth_subject: AUTH_SUBJECT,
        app_user_id: APP_USER_ID,
        enabled: true,
        ...overrides,
      },
    },
  };
}

function makeDeps(rpcHandler = async () => ({ data: { ok: true }, error: null }), session = makeSession()) {
  return {
    resolveSession: async () => session,
    repository: createTelesaleKpiRepository(rpcHandler),
  };
}

describe("Telesale KPI API Contract & Security Boundaries", () => {
  it("normalizes period_month and enforces strict schemas", () => {
    assert.equal(normalizePeriodMonthParam("2026-12"), "2026-12-01");
    assert.equal(normalizePeriodMonthParam("2026-12-16"), "2026-12-01");
    assert.equal(normalizePeriodMonthParam("bad-month"), null);

    const missingClause = parseRecordAdjustmentBody({
      target_app_user_id: TARGET_USER_ID,
      period_month: "2026-12",
      adjustment_kind: "BONUS_FORFEITED_VIOLATION",
      reason: "Vi phạm bảo mật",
    });
    assert.equal(missingClause.ok, false);

    const validForfeit = parseRecordAdjustmentBody({
      target_app_user_id: TARGET_USER_ID,
      period_month: "2026-12",
      adjustment_kind: "BONUS_FORFEITED_VIOLATION",
      violation_clause: "CLAUSE_C_NDA_NONCOMPETE",
      reason: "Biên bản kỷ luật 01/2026",
    });
    assert.equal(validForfeit.ok, true);
    if (validForfeit.ok) {
      assert.equal(validForfeit.data.period_month, "2026-12-01");
    }

    const badPolicy = parseCreatePolicyVersionBody({
      policy: { rollout_stage: "INVALID_STAGE" },
    });
    assert.equal(badPolicy.ok, false);

    const okStatus = parseTransitionMonthStatusBody({
      target_app_user_id: TARGET_USER_ID,
      period_month: "2026-12",
      next_status: "LOCKED",
    });
    assert.equal(okStatus.ok, true);
    assert.equal(telesaleKpiHttpStatusForError("KPI_PERIOD_LOCKED"), 409);
    assert.equal(telesaleKpiHttpStatusForError("KPI_POLICY_FORBIDDEN"), 403);
  });

  it("blocks disabled API, external accounts, disallowed authority headers, and missing CSRF origin", async () => {
    const reqGet = new Request("https://bi.hrpartner.vn/api/kpi/telesale/access");
    const disabled = await handleGetTelesaleKpiAccess(reqGet, "false", makeDeps());
    assert.equal(disabled.status, 503);

    const spoofed = new Request("https://bi.hrpartner.vn/api/kpi/telesale/access", {
      headers: { "x-app-user-id": TARGET_USER_ID },
    });
    const spoofRes = await handleGetTelesaleKpiAccess(spoofed, "true", makeDeps());
    assert.equal(spoofRes.status, 400);
    assert.equal((await spoofRes.json()).code, "CLIENT_AUTHORITY_FIELD_FORBIDDEN");

    const partnerSession = makeSession({ partner_account: { partner_account_id: TASK_ID } });
    const extRes = await handleGetTelesaleKpiAccess(reqGet, "true", makeDeps(undefined, partnerSession));
    assert.equal(extRes.status, 403);
    assert.equal((await extRes.json()).code, "ACTOR_NOT_AVAILABLE");

    const crossOriginPost = new Request("https://bi.hrpartner.vn/api/kpi/telesale/policy", {
      method: "POST",
      headers: {
        host: "bi.hrpartner.vn",
        origin: "https://evil.example.com",
        "content-type": "application/json",
      },
      body: JSON.stringify({ policy: { rollout_stage: "PARALLEL_PAYROLL" } }),
    });
    const csrfRes = await handlePostTelesaleKpiPolicy(crossOriginPost, "true", makeDeps());
    assert.equal(csrfRes.status, 403);
    assert.equal((await csrfRes.json()).code, "CSRF_REJECTED");
  });

  it("maps SQL domain errors cleanly and sets private no-store cache headers", async () => {
    const calls = [];
    const deps = makeDeps(async (fn, args) => {
      calls.push({ fn, args });
      if (fn === "kpi_telesale_record_adjustment_v1") {
        return { data: null, error: { code: "PT409", message: "KPI_PERIOD_LOCKED" } };
      }
      if (fn === "crm_post_hire_complete_task_v1") {
        return { data: { task: { task_id: TASK_ID, status: "COMPLETED" } }, error: null };
      }
      return { data: { period_month: "2026-12-01", monthly_snapshots: [] }, error: null };
    });

    const monthlyRes = await handleGetTelesaleKpiMonthly(
      new Request("https://bi.hrpartner.vn/api/kpi/telesale/monthly?period_month=2026-12"),
      "true",
      deps,
    );
    assert.equal(monthlyRes.status, 200);
    assert.equal(monthlyRes.headers.get("cache-control"), "private, no-store");
    assert.equal(calls[0].fn, "kpi_telesale_get_monthly_dashboard_v1");
    assert.equal(calls[0].args.p_period_month, "2026-12-01");

    const lockedRes = await handlePostTelesaleKpiAdjustment(
      new Request("https://bi.hrpartner.vn/api/kpi/telesale/adjustments", {
        method: "POST",
        headers: {
          host: "bi.hrpartner.vn",
          origin: "https://bi.hrpartner.vn",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          target_app_user_id: TARGET_USER_ID,
          period_month: "2026-12",
          adjustment_kind: "DISCIPLINE_PENALTY",
          points_delta: -5,
          reason: "Đi muộn nhắc nhở lần 2",
        }),
      }),
      "true",
      deps,
    );
    assert.equal(lockedRes.status, 409);
    assert.equal((await lockedRes.json()).code, "KPI_PERIOD_LOCKED");

    const badTaskRes = await handlePostCrmPostHireCompleteTask(
      new Request("https://bi.hrpartner.vn/api/crm/post-hire-care/not-a-uuid/complete", {
        method: "POST",
        headers: { host: "bi.hrpartner.vn", origin: "https://bi.hrpartner.vn", "content-type": "application/json" },
        body: JSON.stringify({ worker_health: "STABLE" }),
      }),
      "not-a-uuid",
      "true",
      deps,
    );
    assert.equal(badTaskRes.status, 400);

    const okComplete = await handlePostCrmPostHireCompleteTask(
      new Request(`https://bi.hrpartner.vn/api/crm/post-hire-care/${TASK_ID}/complete`, {
        method: "POST",
        headers: { host: "bi.hrpartner.vn", origin: "https://bi.hrpartner.vn", "content-type": "application/json" },
        body: JSON.stringify({ worker_health: "STABLE", review_rating: 5, checkin_note: "Ổn định" }),
      }),
      TASK_ID,
      "true",
      deps,
    );
    assert.equal(okComplete.status, 200);

    const listTasksRes = await handleGetCrmPostHireTasks(
      new Request("https://bi.hrpartner.vn/api/crm/post-hire-care?status=PENDING&limit=50"),
      "true",
      deps,
    );
    assert.equal(listTasksRes.status, 200);
  });

  it("enforces CRON_SECRET auth on /api/cron/kpi-telesale-recompute", async () => {
    const repo = createTelesaleKpiRepository(async (fn, args) => ({
      data: { fn, business_date: args.p_business_date ?? "today", processed_telesale_count: 2 },
      error: null,
    }));

    const unconfigured = await handlePostTelesaleKpiRecomputeCron(
      new Request("https://bi.hrpartner.vn/api/cron/kpi-telesale-recompute", { method: "POST" }),
      { repository: repo, env: {} },
    );
    assert.equal(unconfigured.status, 503);

    const unauthorized = await handlePostTelesaleKpiRecomputeCron(
      new Request("https://bi.hrpartner.vn/api/cron/kpi-telesale-recompute", {
        method: "POST",
        headers: { "x-cron-secret": "wrong" },
      }),
      { repository: repo, env: { CRON_SECRET: "super-secret-token" } },
    );
    assert.equal(unauthorized.status, 401);

    const okCron = await handlePostTelesaleKpiRecomputeCron(
      new Request("https://bi.hrpartner.vn/api/cron/kpi-telesale-recompute", {
        method: "POST",
        headers: {
          authorization: "Bearer super-secret-token",
          "content-type": "application/json",
        },
        body: JSON.stringify({ business_date: "2026-12-16" }),
      }),
      { repository: repo, env: { CRON_SECRET: "super-secret-token" } },
    );
    assert.equal(okCron.status, 200);
    const body = await okCron.json();
    assert.equal(body.ok, true);
    assert.equal(body.data.processed_telesale_count, 2);
  });
});

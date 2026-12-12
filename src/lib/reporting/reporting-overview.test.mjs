import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  parseReportingOverviewQuery,
  projectReportingOverviewData,
  REPORTING_OVERVIEW_DENIED_CODE,
} from "./reporting-overview-contract.ts";
import {
  fetchReportingOverview,
  handleReportingOverviewGet,
} from "./reporting-overview-server.ts";

const AUTH_SUBJECT = "11111111-1111-4111-8111-111111111111";
const APP_USER_ID = "22222222-2222-4222-8222-222222222222";

const fixture = JSON.parse(
  readFileSync(new URL("./reporting-overview.fixture.json", import.meta.url), "utf8"),
);
const routeSource = readFileSync(
  new URL("../../app/api/reporting/overview/route.ts", import.meta.url),
  "utf8",
);

function makeActor(overrides = {}) {
  return {
    auth_subject: AUTH_SUBJECT,
    app_user_id: APP_USER_ID,
    display_name: "Overview Tester",
    enabled: true,
    capabilities: ["entry_team"],
    scopes: [{ kind: "team", reference: "team_1", valid_from: "2026-01-01", valid_to: null }],
    self_recruiter_suggestion: null,
    session: {
      provider: "supabase",
      verification: "getUser",
      authenticated_at: "2026-12-02T00:00:00.000Z",
    },
    ...overrides,
  };
}

function makeEmptyPayload() {
  return {
    meta: {
      as_of_date: "2026-12-02",
      from_date: null,
      to_date: null,
      is_period_filtered: false,
      provider: "all",
      audience_kind: "own",
      granted_scopes: ["recruited"],
    },
    kpi: {
      hired_in_period_count: 0,
      scope_counts: { all: null, team: null, managed: null, recruited: 0 },
      eligible_episode_total: 0,
      working_count: 0,
      waiting_count: 0,
      left_count: 0,
      unknown_count: 0,
      future_episode_count: 0,
      working_rate_pct: null,
      retention_7d: {
        checkpoint_days: 7,
        cohort_episode_total: 0,
        matured_count: 0,
        immature_count: 0,
        retained_count: 0,
        exited_count: 0,
        rate_pct: null,
      },
    },
    period_balance: {
      applicable: false,
      reason: "all_time",
      from_date: null,
      to_date: null,
    },
    hiring_pace: {
      total_hired: 0,
      period_days: null,
      active_days_count: 0,
      avg_daily_count: null,
      peak_daily_count: 0,
      peak_date: null,
      daily_series: [],
    },
    breakdowns: {
      by_channel: [],
      by_project: [],
      by_team: [],
      by_recruiter: [],
      by_employment: [],
    },
  };
}

test("shared fixture matches contract projector and mathematical invariants", () => {
  assert.equal(fixture.ok, true);
  const projected = projectReportingOverviewData(fixture.data);
  assert.deepEqual(projected, fixture.data);
  assert.equal(projected.kpi.scope_counts.all, null);
  assert.ok(
    (projected.kpi.scope_counts.team ?? 0) +
      (projected.kpi.scope_counts.managed ?? 0) +
      (projected.kpi.scope_counts.recruited ?? 0) >
      projected.kpi.hired_in_period_count,
    "fixture demonstrates overlapping scope counts > deduplicated hired_in_period_count",
  );
  assert.equal(
    projected.breakdowns.by_channel.reduce((sum, row) => sum + row.count, 0),
    projected.kpi.hired_in_period_count,
  );
});

test("parseReportingOverviewQuery validates dates, providers, and rejects unknown or authority params", () => {
  assert.deepEqual(parseReportingOverviewQuery(new URLSearchParams()), {
    ok: true,
    value: { from_date: null, to_date: null, provider: "all" },
  });

  assert.deepEqual(
    parseReportingOverviewQuery(new URLSearchParams("from=2026-11-01&to=2026-11-30&provider=hrp_ctv")),
    {
      ok: true,
      value: { from_date: "2026-11-01", to_date: "2026-11-30", provider: "hrp_ctv" },
    },
  );

  for (const qs of [
    "from=2026-02-30&to=2026-03-01",
    "from=2026-11-01",
    "to=2026-11-30",
    "from=2026-11-15&to=2026-11-01",
    "provider=hrp",
    "provider=__unknown__",
    "app_user_id=123",
    "auth_subject=123",
    "scope=all",
    "unknown_param=1",
    "provider=all&provider=vendor",
  ]) {
    const res = parseReportingOverviewQuery(new URLSearchParams(qs));
    assert.equal(res.ok, false, `expected invalid query for "${qs}"`);
    assert.equal(res.code, "INVALID_FILTER");
  }
});

test("projectReportingOverviewData fails closed on malformed or inconsistent payloads", () => {
  assert.equal(projectReportingOverviewData(null), null);
  assert.equal(projectReportingOverviewData([]), null);

  const extraField = structuredClone(fixture.data);
  extraField.meta.secret_debug = "leak";
  assert.equal(projectReportingOverviewData(extraField), null);

  const mismatchedBalance = structuredClone(fixture.data);
  mismatchedBalance.period_balance = {
    applicable: false,
    reason: "all_time",
    from_date: null,
    to_date: null,
  };
  assert.equal(projectReportingOverviewData(mismatchedBalance), null);

  const badRetention = structuredClone(fixture.data);
  badRetention.kpi.retention_7d.retained_count = 999;
  assert.equal(projectReportingOverviewData(badRetention), null);

  const emptyPayload = makeEmptyPayload();
  assert.deepEqual(projectReportingOverviewData(emptyPayload), emptyPayload);
});

test("route handler returns 401 when unauthenticated and 403 for partner/worker accounts without calling RPC", async () => {
  let rpcCalled = 0;

  const res401 = await handleReportingOverviewGet(
    new Request("https://bi.example.test/api/reporting/overview"),
    {
      guardSession: async () => ({
        ok: false,
        response: new Response(JSON.stringify({ ok: false, code: "UNAUTHENTICATED" }), {
          status: 401,
          headers: { "content-type": "application/json; charset=utf-8", "cache-control": "private, no-store" },
        }),
      }),
      callOverviewRpc: async () => {
        rpcCalled += 1;
        return { data: fixture.data, error: null };
      },
    },
  );
  assert.equal(res401.status, 401);
  assert.deepEqual(await res401.json(), { ok: false, code: "UNAUTHENTICATED" });

  for (const extra of [
    { partner_account: { partner_account_id: "p1", partner_kind: "VENDOR" } },
    { worker_account: { worker_account_id: "w1", account_state: "ACTIVE" } },
  ]) {
    const res403 = await handleReportingOverviewGet(
      new Request("https://bi.example.test/api/reporting/overview"),
      {
        guardSession: async () => ({ ok: true, actor: makeActor(extra) }),
        callOverviewRpc: async () => {
          rpcCalled += 1;
          return { data: fixture.data, error: null };
        },
      },
    );
    assert.equal(res403.status, 403);
    assert.deepEqual(await res403.json(), { ok: false, code: "ACTOR_NOT_AVAILABLE" });
  }
  assert.equal(rpcCalled, 0);
});

test("route handler maps 400 invalid query/22023, 403 42501, 200 empty, 200 full + no-store, and 503 sanitized", async () => {
  const resBadQuery = await handleReportingOverviewGet(
    new Request("https://bi.example.test/api/reporting/overview?scope=all"),
    {
      guardSession: async () => ({ ok: true, actor: makeActor() }),
      callOverviewRpc: async () => {
        throw new Error("should not call RPC on invalid query");
      },
    },
  );
  assert.equal(resBadQuery.status, 400);
  assert.deepEqual(await resBadQuery.json(), { ok: false, code: "INVALID_FILTER" });

  const res22023 = await fetchReportingOverview({}, makeActor(), {
    callOverviewRpc: async () => ({ data: null, error: { code: "22023", message: "raw sql detail" } }),
  });
  assert.deepEqual(res22023, { ok: false, code: "INVALID_FILTER", status: 400 });

  const resDenied = await handleReportingOverviewGet(
    new Request("https://bi.example.test/api/reporting/overview"),
    {
      guardSession: async () => ({ ok: true, actor: makeActor() }),
      callOverviewRpc: async () => ({
        data: null,
        error: { code: "42501", message: "REPORTING_OVERVIEW_DENIED" },
      }),
    },
  );
  assert.equal(resDenied.status, 403);
  assert.deepEqual(await resDenied.json(), { ok: false, code: REPORTING_OVERVIEW_DENIED_CODE });

  const emptyPayload = makeEmptyPayload();
  const resEmpty = await handleReportingOverviewGet(
    new Request("https://bi.example.test/api/reporting/overview"),
    {
      guardSession: async () => ({ ok: true, actor: makeActor() }),
      callOverviewRpc: async () => ({ data: emptyPayload, error: null }),
    },
  );
  assert.equal(resEmpty.status, 200);
  assert.match(resEmpty.headers.get("cache-control") ?? "", /no-store/);
  assert.deepEqual(await resEmpty.json(), { ok: true, data: emptyPayload });

  let capturedArgs = null;
  const resFull = await handleReportingOverviewGet(
    new Request("https://bi.example.test/api/reporting/overview?from=2026-11-01&to=2026-11-25&provider=vendor"),
    {
      guardSession: async () => ({ ok: true, actor: makeActor() }),
      callOverviewRpc: async (args) => {
        capturedArgs = args;
        return { data: fixture.data, error: null };
      },
    },
  );
  assert.equal(resFull.status, 200);
  assert.match(resFull.headers.get("cache-control") ?? "", /no-store/);
  assert.equal(resFull.headers.get("x-content-type-options"), "nosniff");
  assert.equal(resFull.headers.get("referrer-policy"), "no-referrer");
  assert.deepEqual(capturedArgs, {
    p_auth_subject: AUTH_SUBJECT,
    p_app_user_id: APP_USER_ID,
    p_from_date: "2026-11-01",
    p_to_date: "2026-11-25",
    p_provider: "vendor",
  });
  assert.deepEqual(await resFull.json(), fixture);

  const res503Transport = await handleReportingOverviewGet(
    new Request("https://bi.example.test/api/reporting/overview"),
    {
      guardSession: async () => ({ ok: true, actor: makeActor() }),
      callOverviewRpc: async () => ({
        data: null,
        error: { code: "08006", message: "pg connection failed with secret PII" },
      }),
    },
  );
  assert.equal(res503Transport.status, 503);
  const body503 = await res503Transport.json();
  assert.deepEqual(body503, { ok: false, code: "REPORTING_QUERY_FAILED" });
  assert.equal(JSON.stringify(body503).includes("PII"), false);

  const res503Malformed = await handleReportingOverviewGet(
    new Request("https://bi.example.test/api/reporting/overview"),
    {
      guardSession: async () => ({ ok: true, actor: makeActor() }),
      callOverviewRpc: async () => ({ data: { bad: true }, error: null }),
    },
  );
  assert.equal(res503Malformed.status, 503);
  assert.deepEqual(await res503Malformed.json(), { ok: false, code: "REPORTING_QUERY_FAILED" });
});

test("route.ts wires nodejs runtime, force-dynamic, guardApiSession, and matches sibling /api/reporting/* routes", () => {
  assert.match(routeSource, /export const runtime = "nodejs"/);
  assert.match(routeSource, /export const dynamic = "force-dynamic"/);
  assert.match(routeSource, /guardApiSession/);
  assert.match(routeSource, /handleReportingOverviewGet/);
  assert.doesNotMatch(routeSource, /DIRECT_ENTRY_API_ENABLED/);
  assert.doesNotMatch(routeSource, /\.from\s*\(/);
});

test("projectReportingOverviewData supports additive temporary_loan KPI counters while failing closed on invalid keys", () => {
  const withLoan = {
    ...fixture.data,
    kpi: {
      ...fixture.data.kpi,
      temporary_loan_active_count: 3,
      temporary_loan_hired_count: 2,
    },
  };
  const projected = projectReportingOverviewData(withLoan);
  assert.ok(projected);
  assert.equal(projected.kpi.temporary_loan_active_count, 3);
  assert.equal(projected.kpi.temporary_loan_hired_count, 2);

  assert.equal(
    projectReportingOverviewData({
      ...fixture.data,
      kpi: { ...fixture.data.kpi, temporary_loan_active_count: -1 },
    }),
    null,
  );
  assert.equal(
    projectReportingOverviewData({
      ...fixture.data,
      kpi: { ...fixture.data.kpi, unexpected_extra_metric: 1 },
    }),
    null,
  );
});

test("projectReportingOverviewData accepts additive Ads breakdown fields on KPI and by_channel (without ads_other_count)", () => {
  const withAds = {
    ...fixture.data,
    kpi: {
      ...fixture.data.kpi,
      hrp_direct_self_count: 10,
      hrp_direct_ads_count: 4,
      ads_zalo_oa_count: 1,
      ads_facebook_count: 3,
    },
    breakdowns: {
      ...fixture.data.breakdowns,
      by_channel: fixture.data.breakdowns.by_channel.map((ch) =>
        ch.key === "hrp_direct"
          ? {
              ...ch,
              self_count: 10,
              ads_count: 4,
              ads_zalo_oa_count: 1,
              ads_facebook_count: 3,
            }
          : ch,
      ),
    },
  };
  const projected = projectReportingOverviewData(withAds);
  assert.ok(projected);
  assert.equal(projected.kpi.hrp_direct_self_count, 10);
  assert.equal(projected.kpi.hrp_direct_ads_count, 4);
  assert.equal(projected.kpi.ads_zalo_oa_count, 1);
  assert.equal(projected.kpi.ads_facebook_count, 3);
  const directRow = projected.breakdowns.by_channel.find((c) => c.key === "hrp_direct");
  assert.equal(directRow?.self_count, 10);
  assert.equal(directRow?.ads_count, 4);
  assert.equal(directRow?.ads_zalo_oa_count, 1);
  assert.equal(directRow?.ads_facebook_count, 3);

  assert.equal(
    projectReportingOverviewData({
      ...withAds,
      kpi: { ...withAds.kpi, ads_other_count: 0 },
    }),
    null,
  );
});

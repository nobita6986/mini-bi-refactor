import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { handlePostCrmPriorityReclaimCron } from "../../../../lib/crm/crm-api.ts";
import { createCrmRepository } from "../../../../lib/crm/crm-repository.ts";

const routeSource = readFileSync(new URL("./route.ts", import.meta.url), "utf8");
const CYCLE_A = "11111111-1111-4111-8111-111111111111";
const USER_PREV = "22222222-2222-4222-8222-222222222222";
const USER_NEXT = "33333333-3333-4333-8333-333333333333";

test("cron route source enforces server-only, nodejs runtime, force-dynamic, POST-only, and zero console logging", () => {
  assert.match(routeSource, /import "server-only";/);
  assert.match(routeSource, /export const runtime = "nodejs";/);
  assert.match(routeSource, /export const dynamic = "force-dynamic";/);
  assert.match(routeSource, /export async function POST\(/);
  assert.doesNotMatch(routeSource, /export async function (GET|PUT|PATCH|DELETE)\(/);
  assert.match(routeSource, /handlePostCrmPriorityReclaimCron\(/);
  assert.doesNotMatch(routeSource, /console\./);
});

test("POST /api/cron/crm-priority-reclaim fails closed with 0 DB calls when CRON_SECRET missing or mismatched", async () => {
  let rpcCalled = 0;
  const repository = createCrmRepository(async () => {
    rpcCalled += 1;
    return {
      data: { reclaimed_count: 0, dispatched_count: 0, reclaimed_cycle_ids: [], assignments: [] },
      error: null,
    };
  });

  const unconfigured = await handlePostCrmPriorityReclaimCron(
    new Request("https://bi.local/api/cron/crm-priority-reclaim", {
      method: "POST",
      headers: { authorization: "Bearer any" },
    }),
    { repository, env: {} },
  );
  assert.equal(unconfigured.status, 503);
  assert.equal(unconfigured.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await unconfigured.json(), { ok: false, code: "CRON_NOT_CONFIGURED" });

  const blankSecret = await handlePostCrmPriorityReclaimCron(
    new Request("https://bi.local/api/cron/crm-priority-reclaim", {
      method: "POST",
      headers: { "x-cron-secret": "   " },
    }),
    { repository, env: { CRON_SECRET: "   " } },
  );
  assert.equal(blankSecret.status, 503);
  assert.deepEqual(await blankSecret.json(), { ok: false, code: "CRON_NOT_CONFIGURED" });

  for (const headers of [
    {},
    { authorization: "Bearer wrong-secret" },
    { authorization: "Basic real-secret" },
    { "x-cron-secret": "wrong-secret" },
    { authorization: "Bearer real-secret", "x-cron-secret": "wrong-secret" },
    { authorization: "Bearer wrong-secret", "x-cron-secret": "real-secret" },
  ]) {
    const unauthorized = await handlePostCrmPriorityReclaimCron(
      new Request("https://bi.local/api/cron/crm-priority-reclaim", {
        method: "POST",
        headers,
      }),
      { repository, env: { CRON_SECRET: "real-secret" } },
    );
    assert.equal(unauthorized.status, 401);
    assert.equal(unauthorized.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(await unauthorized.json(), { ok: false, code: "UNAUTHORIZED" });
  }

  assert.equal(rpcCalled, 0);
});

test("POST /api/cron/crm-priority-reclaim invokes crm_reclaim_expired_priority_cycles_internal_v1 with Bearer/x-cron-secret, validates limit, and hides DB errors", async () => {
  const calls = [];
  const sampleResult = {
    reclaimed_count: 1,
    dispatched_count: 1,
    reclaimed_cycle_ids: [CYCLE_A],
    assignments: [
      {
        care_cycle_id: CYCLE_A,
        from_app_user_id: USER_PREV,
        assigned_app_user_id: USER_NEXT,
      },
    ],
  };
  const repository = createCrmRepository(async (fn, args) => {
    calls.push({ fn, args });
    return { data: sampleResult, error: null };
  });
  const env = { CRON_SECRET: "super-secret-cron-token" };

  // Bearer auth + empty body -> default p_limit: 200
  const bearerRes = await handlePostCrmPriorityReclaimCron(
    new Request("https://bi.local/api/cron/crm-priority-reclaim", {
      method: "POST",
      headers: { authorization: "Bearer super-secret-cron-token" },
    }),
    { repository, env },
  );
  assert.equal(bearerRes.status, 200);
  assert.equal(bearerRes.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await bearerRes.json(), { ok: true, data: sampleResult });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].fn, "crm_reclaim_expired_priority_cycles_internal_v1");
  assert.deepEqual(calls[0].args, { p_limit: 200 });

  // x-cron-secret auth + explicit limit: 50
  const customRes = await handlePostCrmPriorityReclaimCron(
    new Request("https://bi.local/api/cron/crm-priority-reclaim", {
      method: "POST",
      headers: {
        "x-cron-secret": "super-secret-cron-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({ limit: 50 }),
    }),
    { repository, env },
  );
  assert.equal(customRes.status, 200);
  assert.equal(customRes.headers.get("cache-control"), "private, no-store");
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].args, { p_limit: 50 });

  // Invalid content-type -> 400 CONTENT_TYPE_INVALID
  const badCt = await handlePostCrmPriorityReclaimCron(
    new Request("https://bi.local/api/cron/crm-priority-reclaim", {
      method: "POST",
      headers: {
        authorization: "Bearer super-secret-cron-token",
        "content-type": "text/plain",
      },
      body: "{}",
    }),
    { repository, env },
  );
  assert.equal(badCt.status, 400);
  assert.deepEqual(await badCt.json(), { ok: false, code: "CONTENT_TYPE_INVALID" });

  // Invalid payloads -> 400 INVALID_CRON_PAYLOAD
  for (const payload of [
    JSON.stringify({ limit: 0 }),
    JSON.stringify({ limit: 501 }),
    JSON.stringify({ limit: 1.5 }),
    JSON.stringify({ limit: "200" }),
    JSON.stringify({ unknown: true }),
    JSON.stringify([10]),
  ]) {
    const badRes = await handlePostCrmPriorityReclaimCron(
      new Request("https://bi.local/api/cron/crm-priority-reclaim", {
        method: "POST",
        headers: {
          authorization: "Bearer super-secret-cron-token",
          "content-type": "application/json",
        },
        body: payload,
      }),
      { repository, env },
    );
    assert.equal(badRes.status, 400, payload);
    assert.deepEqual(await badRes.json(), { ok: false, code: "INVALID_CRON_PAYLOAD" });
  }

  // Oversized body -> 413 PAYLOAD_TOO_LARGE
  const tooLarge = await handlePostCrmPriorityReclaimCron(
    new Request("https://bi.local/api/cron/crm-priority-reclaim", {
      method: "POST",
      headers: {
        authorization: "Bearer super-secret-cron-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({ pad: "x".repeat(5000) }),
    }),
    { repository, env },
  );
  assert.equal(tooLarge.status, 413);
  assert.deepEqual(await tooLarge.json(), { ok: false, code: "PAYLOAD_TOO_LARGE" });

  // RPC failure -> 500 CRM_UNAVAILABLE without leaking raw DB message
  const failRepo = createCrmRepository(async () => ({
    data: null,
    error: { code: "XX000", message: "sensitive internal pg detail" },
  }));
  const failRes = await handlePostCrmPriorityReclaimCron(
    new Request("https://bi.local/api/cron/crm-priority-reclaim", {
      method: "POST",
      headers: { authorization: "Bearer super-secret-cron-token" },
    }),
    { repository: failRepo, env },
  );
  assert.equal(failRes.status, 500);
  assert.equal(failRes.headers.get("cache-control"), "private, no-store");
  const failText = await failRes.text();
  assert.deepEqual(JSON.parse(failText), { ok: false, code: "CRM_UNAVAILABLE" });
  assert.doesNotMatch(failText, /sensitive internal pg detail/);
});

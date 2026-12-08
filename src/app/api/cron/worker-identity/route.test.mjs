import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { postWorkerIdentityCron } from "../../../../lib/direct-entry/worker-identity-transfer-server.ts";

const routeSource = readFileSync(new URL("./route.ts", import.meta.url), "utf8");

test("cron route source enforces nodejs runtime, force-dynamic, POST-only, and delegates to postWorkerIdentityCron", () => {
  assert.match(routeSource, /import "server-only";/);
  assert.match(routeSource, /export const runtime = "nodejs";/);
  assert.match(routeSource, /export const dynamic = "force-dynamic";/);
  assert.match(routeSource, /export async function POST\(/);
  assert.doesNotMatch(routeSource, /export async function (GET|PUT|PATCH|DELETE)\(/);
  assert.match(routeSource, /postWorkerIdentityCron\(/);
});

test("POST /api/cron/worker-identity fails closed with zero DB calls when CRON_SECRET is unset or mismatched", async () => {
  let rpcCalled = 0;
  const rpc = async () => {
    rpcCalled += 1;
    return { data: {}, error: null };
  };

  const unconfigured = await postWorkerIdentityCron(
    new Request("https://bi.example/api/cron/worker-identity", {
      method: "POST",
      headers: { "x-cron-secret": "any" },
    }),
    { env: {}, rpc },
  );
  assert.equal(unconfigured.status, 503);
  assert.equal(unconfigured.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await unconfigured.json(), { ok: false, code: "CRON_NOT_CONFIGURED" });

  const unauthorized = await postWorkerIdentityCron(
    new Request("https://bi.example/api/cron/worker-identity", {
      method: "POST",
      headers: { "x-cron-secret": "wrong-secret" },
    }),
    { env: { CRON_SECRET: "real-secret" }, rpc },
  );
  assert.equal(unauthorized.status, 401);
  assert.equal(unauthorized.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await unauthorized.json(), { ok: false, code: "UNAUTHORIZED" });

  assert.equal(rpcCalled, 0, "denied cron requests must execute zero DB calls");
});

test("POST /api/cron/worker-identity accepts empty body or valid {as_of_date, limit} and rejects invalid body", async () => {
  const env = { CRON_SECRET: "real-secret" };
  const calls = [];
  const rpc = async (name, args) => {
    calls.push({ name, args });
    if (name === "worker_identity_activate_due_transfers") return { data: { activated_count: 2 }, error: null };
    if (name === "worker_identity_claim_notification_deliveries") return { data: { items: [] }, error: null };
    return { data: {}, error: null };
  };

  const emptyBodyRes = await postWorkerIdentityCron(
    new Request("https://bi.example/api/cron/worker-identity", {
      method: "POST",
      headers: { "x-cron-secret": "real-secret" },
    }),
    { env, rpc },
  );
  assert.equal(emptyBodyRes.status, 200);
  assert.equal(emptyBodyRes.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await emptyBodyRes.json(), {
    ok: true,
    activation: { activated_count: 2 },
    delivery: { outbound_channel: "in_app_only", claimed: 0, delivered: 0, failed: 0, in_app_only: 0 },
  });
  assert.equal(calls[0].args.p_as_of_date, null);
  assert.equal(calls[1].args.p_limit, 25);

  const withBodyRes = await postWorkerIdentityCron(
    new Request("https://bi.example/api/cron/worker-identity", {
      method: "POST",
      headers: {
        "x-cron-secret": "real-secret",
        "content-type": "application/json",
      },
      body: JSON.stringify({ as_of_date: "2026-12-06", limit: 10 }),
    }),
    { env, rpc },
  );
  assert.equal(withBodyRes.status, 200);
  assert.equal(calls[2].args.p_as_of_date, "2026-12-06");
  assert.equal(calls[3].args.p_limit, 10);

  for (const badBody of [
    JSON.stringify({ as_of_date: "2026-02-30" }),
    JSON.stringify({ limit: 0 }),
    JSON.stringify({ limit: 101 }),
    JSON.stringify({ unknown: true }),
  ]) {
    const badRes = await postWorkerIdentityCron(
      new Request("https://bi.example/api/cron/worker-identity", {
        method: "POST",
        headers: {
          "x-cron-secret": "real-secret",
          "content-type": "application/json",
        },
        body: badBody,
      }),
      { env, rpc },
    );
    assert.equal(badRes.status, 400, badBody);
    assert.deepEqual(await badRes.json(), { ok: false, code: "INVALID_CRON_PAYLOAD" });
  }
});

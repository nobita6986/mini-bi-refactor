import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { handlePostCrmChannelTokensCron } from "../../../../lib/crm/crm-inbox-api.ts";
import { createCrmInboxRepository } from "../../../../lib/crm/crm-inbox-repository.ts";
import { decryptChannelToken, encryptChannelToken } from "../../../../lib/crm/crm-token-crypto.ts";

const routeSource = readFileSync(new URL("./route.ts", import.meta.url), "utf8");
const TEST_CRYPTO_KEY = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";
const CH_OK = "11111111-1111-4111-8111-111111111111";
const CH_FAIL = "22222222-2222-4222-8222-222222222222";

test("cron route source enforces server-only, nodejs runtime, force-dynamic, POST-only, and zero console logging", () => {
  assert.match(routeSource, /import "server-only";/);
  assert.match(routeSource, /export const runtime = "nodejs";/);
  assert.match(routeSource, /export const dynamic = "force-dynamic";/);
  assert.match(routeSource, /export async function POST\(/);
  assert.doesNotMatch(routeSource, /export async function (GET|PUT|PATCH|DELETE)\(/);
  assert.match(routeSource, /handlePostCrmChannelTokensCron\(/);
  assert.doesNotMatch(routeSource, /console\./);
});

test("POST /api/cron/crm-channel-tokens fails closed with 0 DB calls when CRON_SECRET missing or mismatched", async () => {
  let rpcCalled = 0;
  const repository = createCrmInboxRepository(async () => {
    rpcCalled += 1;
    return { data: { items: [] }, error: null };
  });

  const unconfigured = await handlePostCrmChannelTokensCron(
    new Request("https://bi.local/api/cron/crm-channel-tokens", {
      method: "POST",
      headers: { authorization: "Bearer any" },
    }),
    { repository, env: {} },
  );
  assert.equal(unconfigured.status, 503);
  assert.equal(unconfigured.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await unconfigured.json(), { ok: false, code: "CRON_NOT_CONFIGURED" });

  for (const headers of [
    {},
    { authorization: "Bearer wrong-secret" },
    { "x-cron-secret": "wrong-secret" },
    { authorization: "Bearer real-secret", "x-cron-secret": "wrong-secret" },
  ]) {
    const unauthorized = await handlePostCrmChannelTokensCron(
      new Request("https://bi.local/api/cron/crm-channel-tokens", {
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

test("POST /api/cron/crm-channel-tokens refreshes expiring ZALO_OA tokens, isolates per-channel failures, and supports Bearer + x-cron-secret", async () => {
  const now = new Date("2026-12-10T10:00:00.000Z");
  const encRefreshOk = encryptChannelToken("rt_good_123", TEST_CRYPTO_KEY);
  const encRefreshFail = encryptChannelToken("rt_expired_456", TEST_CRYPTO_KEY);

  const calls = [];
  const repository = createCrmInboxRepository(async (fn, args) => {
    calls.push({ fn, args });
    if (fn === "crm_get_channel_credentials_internal_v1") {
      return {
        data: {
          items: [
            {
              channel_account_id: CH_FAIL,
              channel_kind: "ZALO_OA",
              external_account_id: "oa_fail",
              display_name: "OA Fail",
              app_id: "app_fail",
              encrypted_access_token: null,
              encrypted_refresh_token: encRefreshFail,
              active: true,
              version: 1,
            },
            {
              channel_account_id: CH_OK,
              channel_kind: "ZALO_OA",
              external_account_id: "oa_ok",
              display_name: "OA OK",
              app_id: "app_ok",
              encrypted_access_token: null,
              encrypted_refresh_token: encRefreshOk,
              active: true,
              version: 1,
            },
          ],
        },
        error: null,
      };
    }
    if (fn === "crm_update_channel_token_refresh_v1") {
      return { data: { channel_account_id: args.p_channel_account_id, version: 2 }, error: null };
    }
    throw new Error(`unexpected rpc ${fn}`);
  });

  const fakeFetch = async (_url, init) => {
    const form = new URLSearchParams(String(init.body));
    if (form.get("refresh_token") === "rt_expired_456") {
      return new Response(
        JSON.stringify({ error: -14014, error_name: "Invalid refresh token" }),
        { status: 200 },
      );
    }
    return new Response(
      JSON.stringify({
        access_token: "fresh_zalo_at_789",
        refresh_token: "fresh_zalo_rt_789",
        expires_in: "90000",
      }),
      { status: 200 },
    );
  };

  const env = {
    CRON_SECRET: "real-secret",
    ZALO_OA_SECRET_KEY: "zalo_secret_key",
    CRM_CHANNEL_TOKEN_ENCRYPTION_KEY: TEST_CRYPTO_KEY,
  };

  // Bearer auth
  const res = await handlePostCrmChannelTokensCron(
    new Request("https://bi.local/api/cron/crm-channel-tokens", {
      method: "POST",
      headers: { authorization: "Bearer real-secret" },
    }),
    { repository, env, fetchImpl: fakeFetch, now: () => now },
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await res.json(), {
    ok: true,
    data: { checked: 2, refreshed: 1, failed: 1 },
  });

  assert.equal(calls[0].fn, "crm_get_channel_credentials_internal_v1");
  assert.equal(calls[0].args.p_channel_kind, "ZALO_OA");
  assert.equal(calls[0].args.p_expiring_within_minutes, 240);

  // Failed channel persisted its error without crashing remaining channel
  const failUpdate = calls.find(
    (c) => c.fn === "crm_update_channel_token_refresh_v1" && c.args.p_channel_account_id === CH_FAIL,
  );
  assert.ok(failUpdate);
  assert.equal(failUpdate.args.p_error, "Invalid refresh token");
  assert.equal(failUpdate.args.p_encrypted_access_token, null);

  // Healthy channel re-encrypted and persisted both tokens + expiry
  const okUpdate = calls.find(
    (c) => c.fn === "crm_update_channel_token_refresh_v1" && c.args.p_channel_account_id === CH_OK,
  );
  assert.ok(okUpdate);
  assert.equal(okUpdate.args.p_error, null);
  assert.equal(
    decryptChannelToken(okUpdate.args.p_encrypted_access_token, TEST_CRYPTO_KEY),
    "fresh_zalo_at_789",
  );
  assert.equal(
    decryptChannelToken(okUpdate.args.p_encrypted_refresh_token, TEST_CRYPTO_KEY),
    "fresh_zalo_rt_789",
  );
  assert.equal(
    okUpdate.args.p_token_expires_at,
    new Date(now.getTime() + 90_000 * 1000).toISOString(),
  );

  // x-cron-secret auth + custom expiring_within_minutes + invalid body check
  const xCronRes = await handlePostCrmChannelTokensCron(
    new Request("https://bi.local/api/cron/crm-channel-tokens", {
      method: "POST",
      headers: {
        "x-cron-secret": "real-secret",
        "content-type": "application/json",
      },
      body: JSON.stringify({ expiring_within_minutes: 60 }),
    }),
    {
      repository: createCrmInboxRepository(async (_fn, args) => {
        assert.equal(args.p_expiring_within_minutes, 60);
        return { data: { items: [] }, error: null };
      }),
      env,
      fetchImpl: fakeFetch,
    },
  );
  assert.equal(xCronRes.status, 200);
  assert.deepEqual(await xCronRes.json(), {
    ok: true,
    data: { checked: 0, refreshed: 0, failed: 0 },
  });

  const badBodyRes = await handlePostCrmChannelTokensCron(
    new Request("https://bi.local/api/cron/crm-channel-tokens", {
      method: "POST",
      headers: {
        authorization: "Bearer real-secret",
        "content-type": "application/json",
      },
      body: JSON.stringify({ unknown: true }),
    }),
    { repository, env },
  );
  assert.equal(badBodyRes.status, 400);
  assert.deepEqual(await badBodyRes.json(), { ok: false, code: "INVALID_CRON_PAYLOAD" });
});

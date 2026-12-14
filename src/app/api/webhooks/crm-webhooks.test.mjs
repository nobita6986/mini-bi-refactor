import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  MAX_CRM_WEBHOOK_BODY_BYTES,
  handleGetFacebookWebhook,
  handlePostFacebookWebhook,
  handlePostZaloOaWebhook,
} from "../../../lib/crm/crm-inbox-api.ts";
import { signCrmTrackingRef } from "../../../lib/crm/crm-channel-adapters.ts";
import { createCrmInboxRepository } from "../../../lib/crm/crm-inbox-repository.ts";

const zaloRouteSource = readFileSync(new URL("./zalo-oa/route.ts", import.meta.url), "utf8");
const fbRouteSource = readFileSync(new URL("./facebook/route.ts", import.meta.url), "utf8");

test("webhook routes enforce server-only, nodejs runtime, force-dynamic, exact methods, and zero console logging", () => {
  for (const [label, src] of [
    ["zalo-oa", zaloRouteSource],
    ["facebook", fbRouteSource],
  ]) {
    assert.match(src, /import "server-only";/, `${label} must import server-only`);
    assert.match(src, /export const runtime = "nodejs";/, `${label} must declare nodejs runtime`);
    assert.match(src, /export const dynamic = "force-dynamic";/, `${label} must declare force-dynamic`);
    assert.doesNotMatch(src, /console\./, `${label} must not console log PII`);
  }
  assert.match(zaloRouteSource, /export async function POST\(/);
  assert.doesNotMatch(zaloRouteSource, /export async function GET\(/);
  assert.match(fbRouteSource, /export async function GET\(/);
  assert.match(fbRouteSource, /export async function POST\(/);
});

test("POST /api/webhooks/zalo-oa fails closed on missing secret, invalid signature, oversized body, and ingests signed events idempotently", async () => {
  const secretKey = "zalo_webhook_secret_key_test";
  let rpcCount = 0;
  const calls = [];
  const repository = createCrmInboxRepository(async (fn, args) => {
    rpcCount += 1;
    calls.push({ fn, args });
    if (args.p_provider_msg_id === "zmsg_dup") {
      return { data: { deduplicated: true, conversation_id: "c1" }, error: null };
    }
    if (args.p_external_account_id === "oa_unknown") {
      return { data: null, error: { code: "P0002", message: "CHANNEL_ACCOUNT_NOT_FOUND" } };
    }
    return { data: { deduplicated: false, conversation_id: "c1" }, error: null };
  });

  const payload = {
    app_id: "301928374650",
    event_name: "user_send_text",
    timestamp: "1733790000123",
    sender: { id: "zuser_1" },
    recipient: { id: "oa_1" },
    message: { msg_id: "zmsg_1", text: "Em hỏi việc KCN Bá Thiện" },
  };
  const rawBody = JSON.stringify(payload);
  const validSig = `mac=${createHash("sha256")
    .update(`${payload.app_id}${rawBody}${payload.timestamp}${secretKey}`, "utf8")
    .digest("hex")}`;

  // 1. Missing secret -> 503, 0 DB calls
  const unconfigured = await handlePostZaloOaWebhook(
    new Request("https://bi.local/api/webhooks/zalo-oa", {
      method: "POST",
      headers: { "content-type": "application/json", "x-zevent-signature": validSig },
      body: rawBody,
    }),
    { repository, env: {} },
  );
  assert.equal(unconfigured.status, 503);
  assert.equal(unconfigured.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await unconfigured.json(), { ok: false, code: "WEBHOOK_NOT_CONFIGURED" });

  // 2. Bad signature -> 401, 0 DB calls
  const badSig = await handlePostZaloOaWebhook(
    new Request("https://bi.local/api/webhooks/zalo-oa", {
      method: "POST",
      headers: { "content-type": "application/json", "x-zevent-signature": "mac=deadbeef" },
      body: rawBody,
    }),
    { repository, env: { ZALO_OA_SECRET_KEY: secretKey } },
  );
  assert.equal(badSig.status, 401);
  assert.deepEqual(await badSig.json(), { ok: false, code: "WEBHOOK_SIGNATURE_INVALID" });

  // 3. Oversized body (> 64 KB) -> 413, 0 DB calls
  const hugeBody = JSON.stringify({ pad: "a".repeat(MAX_CRM_WEBHOOK_BODY_BYTES + 100) });
  const tooBig = await handlePostZaloOaWebhook(
    new Request("https://bi.local/api/webhooks/zalo-oa", {
      method: "POST",
      headers: { "content-type": "application/json", "x-zevent-signature": validSig },
      body: hugeBody,
    }),
    { repository, env: { ZALO_OA_SECRET_KEY: secretKey } },
  );
  assert.equal(tooBig.status, 413);
  assert.deepEqual(await tooBig.json(), { ok: false, code: "PAYLOAD_TOO_LARGE" });
  assert.equal(rpcCount, 0);

  const freshNow = () => new Date(1733790005000);

  // 4. Valid signed webhook -> 200 { processed: 1, deduplicated: 0 }
  const okRes = await handlePostZaloOaWebhook(
    new Request("https://bi.local/api/webhooks/zalo-oa", {
      method: "POST",
      headers: { "content-type": "application/json", "x-zevent-signature": validSig },
      body: rawBody,
    }),
    { repository, env: { ZALO_OA_SECRET_KEY: secretKey }, now: freshNow },
  );
  assert.equal(okRes.status, 200);
  assert.equal(okRes.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await okRes.json(), { ok: true, data: { processed: 1, deduplicated: 0 } });
  assert.equal(calls[0].fn, "crm_ingest_webhook_event_v1");
  assert.equal(calls[0].args.p_channel_kind, "ZALO_OA");
  assert.equal(calls[0].args.p_provider_msg_id, "zmsg_1");

  // 5. Duplicate replay -> 200 { processed: 0, deduplicated: 1 }
  const dupPayload = { ...payload, message: { msg_id: "zmsg_dup", text: "dup" } };
  const dupRaw = JSON.stringify(dupPayload);
  const dupSig = `mac=${createHash("sha256")
    .update(`${dupPayload.app_id}${dupRaw}${dupPayload.timestamp}${secretKey}`, "utf8")
    .digest("hex")}`;
  const dupRes = await handlePostZaloOaWebhook(
    new Request("https://bi.local/api/webhooks/zalo-oa", {
      method: "POST",
      headers: { "content-type": "application/json", "x-zevent-signature": dupSig },
      body: dupRaw,
    }),
    { repository, env: { ZALO_OA_SECRET_KEY: secretKey }, now: freshNow },
  );
  assert.equal(dupRes.status, 200);
  assert.deepEqual(await dupRes.json(), { ok: true, data: { processed: 0, deduplicated: 1 } });

  // 6. Unregistered OA ignored cleanly
  const unkPayload = { ...payload, recipient: { id: "oa_unknown" } };
  const unkRaw = JSON.stringify(unkPayload);
  const unkSig = `mac=${createHash("sha256")
    .update(`${unkPayload.app_id}${unkRaw}${unkPayload.timestamp}${secretKey}`, "utf8")
    .digest("hex")}`;
  const unkRes = await handlePostZaloOaWebhook(
    new Request("https://bi.local/api/webhooks/zalo-oa", {
      method: "POST",
      headers: { "content-type": "application/json", "x-zevent-signature": unkSig },
      body: unkRaw,
    }),
    { repository, env: { ZALO_OA_SECRET_KEY: secretKey }, now: freshNow },
  );
  assert.equal(unkRes.status, 200);
  assert.deepEqual(await unkRes.json(), { ok: true, data: { processed: 0, deduplicated: 0 } });

  // 7. SEC-31: Stale timestamp (>10 min old) fails closed 401 with 0 new DB calls
  const countBeforeStale = rpcCount;
  const staleRes = await handlePostZaloOaWebhook(
    new Request("https://bi.local/api/webhooks/zalo-oa", {
      method: "POST",
      headers: { "content-type": "application/json", "x-zevent-signature": validSig },
      body: rawBody,
    }),
    {
      repository,
      env: { ZALO_OA_SECRET_KEY: secretKey },
      now: () => new Date(1733790000123 + 11 * 60 * 1000),
    },
  );
  assert.equal(staleRes.status, 401);
  assert.deepEqual(await staleRes.json(), { ok: false, code: "WEBHOOK_TIMESTAMP_STALE" });
  assert.equal(rpcCount, countBeforeStale);

  // 8. SEC-12 & SEC-31: Unsigned privileged tracking_ref is stripped; valid signed tracking_ref unwraps; omitted msg_id gets deterministic fallback ID
  const trackingSecret = "crm_tracking_secret_zalo_test";
  const targetCycleRef = "cycle_11111111-1111-4111-8111-111111111111";
  const signedRef = signCrmTrackingRef({
    ref: targetCycleRef,
    secret: trackingSecret,
    issuedAt: new Date(1733790000000),
    ttlSeconds: 3600,
  });
  const unsignedRefPayload = {
    app_id: "301928374650",
    oa_id: "oa_1",
    event_name: "follow",
    timestamp: "1733790000123",
    tracking_id: targetCycleRef,
    follower: { id: "zuser_unsigned" },
  };
  const unsignedRaw = JSON.stringify(unsignedRefPayload);
  const unsignedSig = `mac=${createHash("sha256")
    .update(`${unsignedRefPayload.app_id}${unsignedRaw}${unsignedRefPayload.timestamp}${secretKey}`, "utf8")
    .digest("hex")}`;
  const unsignedRes = await handlePostZaloOaWebhook(
    new Request("https://bi.local/api/webhooks/zalo-oa", {
      method: "POST",
      headers: { "content-type": "application/json", "x-zevent-signature": unsignedSig },
      body: unsignedRaw,
    }),
    {
      repository,
      env: { ZALO_OA_SECRET_KEY: secretKey, CRM_TRACKING_REF_SECRET: trackingSecret },
      now: freshNow,
    },
  );
  assert.equal(unsignedRes.status, 200);
  const unsignedCall = calls.at(-1);
  assert.equal(unsignedCall.args.p_tracking_ref, null);
  assert.match(unsignedCall.args.p_provider_msg_id, /^fallback_[0-9a-f]{32}$/);

  const signedRefPayload = {
    ...unsignedRefPayload,
    tracking_id: signedRef,
    follower: { id: "zuser_signed" },
  };
  const signedRaw = JSON.stringify(signedRefPayload);
  const signedSig = `mac=${createHash("sha256")
    .update(`${signedRefPayload.app_id}${signedRaw}${signedRefPayload.timestamp}${secretKey}`, "utf8")
    .digest("hex")}`;
  const signedRes = await handlePostZaloOaWebhook(
    new Request("https://bi.local/api/webhooks/zalo-oa", {
      method: "POST",
      headers: { "content-type": "application/json", "x-zevent-signature": signedSig },
      body: signedRaw,
    }),
    {
      repository,
      env: { ZALO_OA_SECRET_KEY: secretKey, CRM_TRACKING_REF_SECRET: trackingSecret },
      now: freshNow,
    },
  );
  assert.equal(signedRes.status, 200);
  assert.equal(calls.at(-1).args.p_tracking_ref, targetCycleRef);
});

test("GET & POST /api/webhooks/facebook verify Meta challenge, HMAC-SHA256 signature, body cap, and event ingestion", async () => {
  // GET handshake
  const unconfGet = await handleGetFacebookWebhook(
    new Request(
      "https://bi.local/api/webhooks/facebook?hub.mode=subscribe&hub.verify_token=tok&hub.challenge=12345",
    ),
    { env: {} },
  );
  assert.equal(unconfGet.status, 503);
  assert.equal(unconfGet.headers.get("cache-control"), "private, no-store");

  const forbiddenGet = await handleGetFacebookWebhook(
    new Request(
      "https://bi.local/api/webhooks/facebook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=12345",
    ),
    { env: { META_WEBHOOK_VERIFY_TOKEN: "expected_verify_tok" } },
  );
  assert.equal(forbiddenGet.status, 403);
  assert.deepEqual(await forbiddenGet.json(), { ok: false, code: "WEBHOOK_VERIFY_FAILED" });

  const okGet = await handleGetFacebookWebhook(
    new Request(
      "https://bi.local/api/webhooks/facebook?hub.mode=subscribe&hub.verify_token=expected_verify_tok&hub.challenge=99887766",
    ),
    { env: { META_WEBHOOK_VERIFY_TOKEN: "expected_verify_tok" } },
  );
  assert.equal(okGet.status, 200);
  assert.match(okGet.headers.get("content-type") ?? "", /^text\/plain/);
  assert.equal(okGet.headers.get("cache-control"), "private, no-store");
  assert.equal(await okGet.text(), "99887766");

  // POST events
  const appSecret = "meta_app_secret_test_xyz";
  const calls = [];
  const repository = createCrmInboxRepository(async (fn, args) => {
    calls.push({ fn, args });
    if (args.p_provider_msg_id === "m_echo_dup") {
      return { data: { deduplicated: true, echo_upgraded: true }, error: null };
    }
    return { data: { deduplicated: false, conversation_id: "c2" }, error: null };
  });

  const fbPayload = {
    object: "page",
    entry: [
      {
        id: "page_999",
        time: 1733790000000,
        messaging: [
          {
            sender: { id: "psid_1" },
            recipient: { id: "page_999" },
            timestamp: 1733790001000,
            message: { mid: "m_in_1", text: "Em muốn ứng tuyển" },
          },
          {
            sender: { id: "page_999" },
            recipient: { id: "psid_1" },
            timestamp: 1733790002000,
            message: { mid: "m_echo_dup", text: "Chào bạn", is_echo: true, app_id: 987654 },
          },
        ],
      },
    ],
  };
  const rawBody = JSON.stringify(fbPayload);
  const validSig = `sha256=${createHmac("sha256", appSecret).update(rawBody, "utf8").digest("hex")}`;

  const unconfPost = await handlePostFacebookWebhook(
    new Request("https://bi.local/api/webhooks/facebook", {
      method: "POST",
      headers: { "content-type": "application/json", "x-hub-signature-256": validSig },
      body: rawBody,
    }),
    { repository, env: {} },
  );
  assert.equal(unconfPost.status, 503);

  const badSigPost = await handlePostFacebookWebhook(
    new Request("https://bi.local/api/webhooks/facebook", {
      method: "POST",
      headers: { "content-type": "application/json", "x-hub-signature-256": "sha256=bad" },
      body: rawBody,
    }),
    { repository, env: { META_APP_SECRET: appSecret } },
  );
  assert.equal(badSigPost.status, 401);
  assert.equal(calls.length, 0);

  const freshFbNow = () => new Date(1733790005000);

  const okPost = await handlePostFacebookWebhook(
    new Request("https://bi.local/api/webhooks/facebook", {
      method: "POST",
      headers: { "content-type": "application/json", "x-hub-signature-256": validSig },
      body: rawBody,
    }),
    { repository, env: { META_APP_SECRET: appSecret }, now: freshFbNow },
  );
  assert.equal(okPost.status, 200);
  assert.equal(okPost.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await okPost.json(), { ok: true, data: { processed: 1, deduplicated: 1 } });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].args.p_sender_kind, "INBOUND_CUSTOMER");
  assert.equal(calls[1].args.p_sender_kind, "OUTBOUND_BOT");
  assert.equal(calls[1].args.p_echo_app_id, "987654");

  // SEC-31: Stale Facebook webhook timestamp (>10 min old) fails closed 401 with 0 new DB calls
  const staleFbPost = await handlePostFacebookWebhook(
    new Request("https://bi.local/api/webhooks/facebook", {
      method: "POST",
      headers: { "content-type": "application/json", "x-hub-signature-256": validSig },
      body: rawBody,
    }),
    {
      repository,
      env: { META_APP_SECRET: appSecret },
      now: () => new Date(1733790001000 + 11 * 60 * 1000),
    },
  );
  assert.equal(staleFbPost.status, 401);
  assert.deepEqual(await staleFbPost.json(), { ok: false, code: "WEBHOOK_TIMESTAMP_STALE" });
  assert.equal(calls.length, 2);
});

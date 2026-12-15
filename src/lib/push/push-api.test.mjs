import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { describe, it } from "node:test";

import {
  handlePostCrmInboxConversationAssign,
  handlePostCrmInboxConversationMessage,
  handlePostFacebookWebhook,
  handlePostZaloOaWebhook,
} from "../crm/crm-inbox-api.ts";
import { createCrmInboxRepository } from "../crm/crm-inbox-repository.ts";
import { encryptChannelToken } from "../crm/crm-token-crypto.ts";
import { resolvePortalProxyDecision } from "../portal/host.ts";
import {
  handleDeletePushDevice,
  handlePostCrmInboxConversationRead,
  handlePostPushDevice,
} from "./push-api.ts";
import { MAX_PUSH_JSON_BODY_BYTES } from "./push-contract.ts";
import { createPushRepository } from "./push-repository.ts";

const AUTH_SUBJECT = "11111111-1111-4111-8111-111111111111";
const APP_USER_ID = "22222222-2222-4222-8222-222222222222";
const TARGET_USER_ID = "33333333-3333-4333-8333-333333333333";
const CHANNEL_ID = "44444444-4444-4444-8444-444444444444";
const CONVERSATION_ID = "55555555-5555-4555-8555-555555555555";
const CONTACT_ID = "66666666-6666-4666-8666-666666666666";
const CYCLE_ID = "77777777-7777-4777-8777-777777777777";
const TEST_CRYPTO_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

function makeSession(overrides = {}) {
  return {
    actor: {
      ok: true,
      actor: {
        auth_subject: AUTH_SUBJECT,
        app_user_id: APP_USER_ID,
        display_name: "HRP Agent",
        enabled: true,
        capabilities: [],
        scopes: [],
        self_recruiter_suggestion: null,
        session: { provider: "supabase", verification: "getUser", authenticated_at: null },
        ...overrides,
      },
    },
  };
}

function makeReq(urlPath, options = {}) {
  const method = options.method ?? "POST";
  const headers = {
    origin: "https://bi.hrpartner.vn",
    host: "bi.hrpartner.vn",
    ...(options.body !== undefined || options.rawBody !== undefined
      ? { "content-type": "application/json" }
      : {}),
    ...(options.headers ?? {}),
  };
  for (const [k, v] of Object.entries(headers)) {
    if (v === undefined) delete headers[k];
  }
  const body =
    options.rawBody !== undefined
      ? options.rawBody
      : options.body !== undefined
        ? JSON.stringify(options.body)
        : undefined;
  return new Request(`https://bi.hrpartner.vn${urlPath}`, { method, headers, body });
}

describe("Push Devices, Read Sync API, Host Routing & CRM Webhook Hooks", () => {
  it("1. Enforces feature gate, authority headers, CSRF origin, Partner 403, 4KB cap, and strict schema on /api/push/devices", async () => {
    const rpcCalls = [];
    const repository = createPushRepository(async (fn, args) => {
      rpcCalls.push({ fn, args });
      if (fn === "push_device_upsert_v1") {
        return {
          data: {
            device_registration_id: "88888888-8888-4888-8888-888888888888",
            platform: args.p_platform,
            device_id: args.p_device_id,
            apns_environment: args.p_apns_environment,
            app_bundle_id: args.p_app_bundle_id,
            app_version: args.p_app_version,
            active: true,
            last_seen_at: "2026-12-15T04:00:00.000Z",
            updated_at: "2026-12-15T04:00:00.000Z",
          },
          error: null,
        };
      }
      if (fn === "push_device_delete_v1") {
        return {
          data: { deleted: true, deleted_count: 1, platform: args.p_platform, device_id: args.p_device_id },
          error: null,
        };
      }
      return { data: null, error: null };
    });

    const validBody = {
      platform: "android_fcm",
      device_id: "android-pixel-0001",
      push_token: "fcm_token_0123456789abcdefghijklmnopqrstuvwxyz012345",
      app_bundle_id: "vn.hrpartner.bi",
      app_version: "1.0.3",
    };

    const deps = { resolveSession: async () => makeSession(), repository };

    // Feature disabled -> 404
    const offRes = await handlePostPushDevice(makeReq("/api/push/devices", { body: validBody }), "false", deps);
    assert.equal(offRes.status, 404);

    // Authority header -> 403
    const hdrRes = await handlePostPushDevice(
      makeReq("/api/push/devices", { headers: { "x-app-user-id": APP_USER_ID }, body: validBody }),
      "true",
      deps,
    );
    assert.equal(hdrRes.status, 403);
    assert.deepEqual(await hdrRes.json(), { ok: false, code: "DISALLOWED_AUTHORITY_HEADER" });

    // Cross-origin CSRF -> 403
    const csrfRes = await handlePostPushDevice(
      makeReq("/api/push/devices", { headers: { origin: "https://evil.example" }, body: validBody }),
      "true",
      deps,
    );
    assert.equal(csrfRes.status, 403);
    assert.deepEqual(await csrfRes.json(), { ok: false, code: "CSRF_ORIGIN_MISMATCH" });

    // Partner blocked -> 403
    const partnerRes = await handlePostPushDevice(makeReq("/api/push/devices", { body: validBody }), "true", {
      ...deps,
      resolveSession: async () => makeSession({ partner_account: { vendor_id: "v1" } }),
    });
    assert.equal(partnerRes.status, 403);

    // Oversized body (> 4096 bytes) -> 413
    const bigRes = await handlePostPushDevice(
      makeReq("/api/push/devices", { rawBody: JSON.stringify({ ...validBody, padding: "x".repeat(MAX_PUSH_JSON_BODY_BYTES + 100) }) }),
      "true",
      deps,
    );
    assert.equal(bigRes.status, 413);

    // Unknown/authority field in JSON body -> 400
    const badKeyRes = await handlePostPushDevice(
      makeReq("/api/push/devices", { body: { ...validBody, app_user_id: TARGET_USER_ID } }),
      "true",
      deps,
    );
    assert.equal(badKeyRes.status, 400);

    // Valid POST upsert -> 200
    const okPost = await handlePostPushDevice(makeReq("/api/push/devices", { body: validBody }), "true", deps);
    assert.equal(okPost.status, 200);
    assert.equal(okPost.headers.get("cache-control"), "private, no-store");
    const postJson = await okPost.json();
    assert.equal(postJson.ok, true);
    assert.equal(postJson.data.platform, "android_fcm");

    // Valid DELETE via JSON body -> 200
    const delBodyRes = await handleDeletePushDevice(
      makeReq("/api/push/devices", {
        method: "DELETE",
        body: { platform: "android_fcm", device_id: "android-pixel-0001" },
      }),
      "true",
      deps,
    );
    assert.equal(delBodyRes.status, 200);
    assert.equal((await delBodyRes.json()).data.deleted, true);

    // Valid DELETE via query string -> 200
    const delQueryRes = await handleDeletePushDevice(
      makeReq("/api/push/devices?platform=ios_apns&device_id=ios-iphone-0001", { method: "DELETE" }),
      "true",
      deps,
    );
    assert.equal(delQueryRes.status, 200);
    assert.equal((await delQueryRes.json()).data.platform, "ios_apns");
    assert.equal(rpcCalls.length, 3);
  });

  it("2. Host routing allows push/read routes on BI host and denies them on Public Jobs portal host", () => {
    const baseOpts = {
      canonicalHost: "hrpartner.vn",
      preview: undefined,
      redirectHosts: "vieclammienbac.com.vn",
      biHosts: "bi.hrpartner.vn,bi.hrpvietnam.vn",
      workerPortalEnabled: true,
      partnerPortalEnabled: true,
    };
    const routes = [
      { method: "POST", path: "/api/push/devices" },
      { method: "DELETE", path: "/api/push/devices" },
      { method: "POST", path: `/api/crm/inbox/conversations/${CONVERSATION_ID}/read` },
    ];
    for (const r of routes) {
      const biDecision = resolvePortalProxyDecision({ ...baseOpts, host: "bi.hrpartner.vn", ...r });
      assert.equal(biDecision.kind, "staff", `BI host must allow ${r.method} ${r.path}`);
      const portalDecision = resolvePortalProxyDecision({ ...baseOpts, host: "hrpartner.vn", ...r });
      assert.equal(portalDecision.kind, "deny", `Portal host must deny ${r.method} ${r.path}`);
      assert.equal(portalDecision.status, 404);
    }
  });

  it("3. POST /api/crm/inbox/conversations/[id]/read updates watermark and fires fail-open crm_inbox_sync push", async () => {
    const syncEvents = [];
    const repository = createPushRepository(async (fn, args) => {
      assert.equal(fn, "crm_inbox_mark_conversation_read_v1");
      return {
        data: {
          conversation_id: args.p_conversation_id,
          read_through_at: args.p_read_through_at ?? "2026-12-15T04:05:00.000Z",
          unread_count: 0,
        },
        error: null,
      };
    });

    const res = await handlePostCrmInboxConversationRead(
      makeReq(`/api/crm/inbox/conversations/${CONVERSATION_ID}/read`, { body: {} }),
      CONVERSATION_ID,
      "true",
      {
        resolveSession: async () => makeSession(),
        repository,
        dispatchPush: async (ev) => {
          syncEvents.push(ev);
          throw new Error("simulated push outage");
        },
      },
    );
    assert.equal(res.status, 200, "push sync failure must remain fail-open");
    assert.deepEqual(await res.json(), {
      ok: true,
      data: {
        conversation_id: CONVERSATION_ID,
        read_through_at: "2026-12-15T04:05:00.000Z",
        unread_count: 0,
      },
    });
    assert.equal(syncEvents.length, 1);
    assert.equal(syncEvents[0].event_type, "crm_inbox_sync");
    assert.equal(syncEvents[0].actor_app_user_id, APP_USER_ID);
  });

  it("4. Wires fail-open push hooks into Zalo/Facebook webhooks, assign, and outbound message reply", async () => {
    const dispatched = [];
    const readSynced = [];
    const now = new Date("2026-12-15T04:10:00.000Z");

    const pushRepo = createPushRepository(async (fn, args) => {
      if (fn === "crm_inbox_mark_conversation_read_v1") {
        readSynced.push(args);
        return {
          data: {
            conversation_id: args.p_conversation_id,
            read_through_at: args.p_read_through_at ?? now.toISOString(),
            unread_count: 0,
          },
          error: null,
        };
      }
      return { data: null, error: null };
    });

    const throwingDispatch = async (ev) => {
      dispatched.push(ev);
      throw new Error("push provider down");
    };

    // A. Zalo OA webhook inbound customer -> triggers crm_inbox_message; deduplicated -> skipped
    const zaloSecret = "zalo_webhook_secret_key_test_01";
    const zaloTs = String(now.getTime());
    const zaloPayload = {
      app_id: "app_zalo_1",
      event_name: "user_send_text",
      timestamp: zaloTs,
      sender: { id: "zuser_99" },
      recipient: { id: "oa_001" },
      message: { msg_id: "zmid_1", text: "Cho em hỏi lương KCN Bắc Ninh" },
    };
    const zaloRaw = JSON.stringify(zaloPayload);
    const zaloMac = createHash("sha256").update(`app_zalo_1${zaloRaw}${zaloTs}${zaloSecret}`).digest("hex");

    let ingestCallNum = 0;
    const webhookInboxRepo = createCrmInboxRepository(async (fn) => {
      assert.equal(fn, "crm_ingest_webhook_event_v1");
      ingestCallNum += 1;
      return {
        data: {
          deduplicated: ingestCallNum === 2,
          ignored: false,
          conversation_id: CONVERSATION_ID,
          message_id: "99999999-9999-4999-8999-999999999999",
          sender_kind: "INBOUND_CUSTOMER",
        },
        error: null,
      };
    });

    const zaloRes1 = await handlePostZaloOaWebhook(
      new Request("https://bi.hrpartner.vn/api/webhooks/zalo-oa", {
        method: "POST",
        headers: { "content-type": "application/json", "x-zevent-signature": `mac=${zaloMac}` },
        body: zaloRaw,
      }),
      {
        repository: webhookInboxRepo,
        dispatchPush: throwingDispatch,
        env: { ZALO_OA_SECRET_KEY: zaloSecret },
        now: () => now,
      },
    );
    assert.equal(zaloRes1.status, 200);
    assert.equal(dispatched.length, 1);
    assert.equal(dispatched[0].event_type, "crm_inbox_message");
    assert.equal(dispatched[0].conversation_id, CONVERSATION_ID);

    // Deduplicated webhook must NOT trigger push
    const zaloRes2 = await handlePostZaloOaWebhook(
      new Request("https://bi.hrpartner.vn/api/webhooks/zalo-oa", {
        method: "POST",
        headers: { "content-type": "application/json", "x-zevent-signature": `mac=${zaloMac}` },
        body: zaloRaw,
      }),
      {
        repository: webhookInboxRepo,
        dispatchPush: throwingDispatch,
        env: { ZALO_OA_SECRET_KEY: zaloSecret },
        now: () => now,
      },
    );
    assert.equal(zaloRes2.status, 200);
    assert.equal(dispatched.length, 1, "deduplicated webhook must not trigger duplicate push");

    // B. Facebook webhook inbound customer -> triggers crm_inbox_message
    const fbSecret = "fb_app_secret_test_01";
    const fbRaw = JSON.stringify({
      object: "page",
      entry: [
        {
          id: "fb_page_1",
          time: now.getTime(),
          messaging: [
            {
              sender: { id: "psid_1" },
              recipient: { id: "fb_page_1" },
              timestamp: now.getTime(),
              message: { mid: "fb_mid_99", text: "Chào page" },
            },
          ],
        },
      ],
    });
    const fbSig = `sha256=${createHmac("sha256", fbSecret).update(fbRaw).digest("hex")}`;
    const fbWebhookRes = await handlePostFacebookWebhook(
      new Request("https://bi.hrpartner.vn/api/webhooks/facebook", {
        method: "POST",
        headers: { "content-type": "application/json", "x-hub-signature-256": fbSig },
        body: fbRaw,
      }),
      {
        repository: webhookInboxRepo,
        dispatchPush: throwingDispatch,
        env: { META_APP_SECRET: fbSecret },
        now: () => now,
      },
    );
    assert.equal(fbWebhookRes.status, 200);
    assert.equal(dispatched.length, 2);
    assert.equal(dispatched[1].event_type, "crm_inbox_message");

    // C. Assign conversation -> triggers crm_inbox_assigned
    const assignRepo = createCrmInboxRepository(async (fn) => {
      assert.equal(fn, "crm_assign_or_claim_conversation_v1");
      return {
        data: {
          claimed: true,
          action: "ASSIGN",
          conversation_id: CONVERSATION_ID,
          care_cycle_id: CYCLE_ID,
          assigned_app_user_id: TARGET_USER_ID,
        },
        error: null,
      };
    });
    const assignRes = await handlePostCrmInboxConversationAssign(
      makeReq(`/api/crm/inbox/conversations/${CONVERSATION_ID}/assign`, {
        headers: { "idempotency-key": "idem-asg-push-1" },
        body: { action: "ASSIGN", target_app_user_id: TARGET_USER_ID },
      }),
      CONVERSATION_ID,
      "true",
      {
        resolveSession: async () => makeSession(),
        repository: assignRepo,
        dispatchPush: throwingDispatch,
        now: () => now,
      },
    );
    assert.equal(assignRes.status, 200);
    assert.equal(dispatched.length, 3);
    assert.equal(dispatched[2].event_type, "crm_inbox_assigned");
    assert.equal(dispatched[2].actor_app_user_id, APP_USER_ID);

    // D. Outbound agent message -> marks conversation read AND triggers crm_inbox_sync
    const encFbToken = encryptChannelToken("fb_secret_tok", TEST_CRYPTO_KEY);
    const msgRepo = createCrmInboxRepository(async (fn) => {
      if (fn === "crm_get_conversation_thread_v1") {
        return {
          data: {
            conversation: {
              conversation_id: CONVERSATION_ID,
              channel_account_id: CHANNEL_ID,
              channel_kind: "FACEBOOK_PAGE",
              external_user_id: "psid_1",
              contact_id: CONTACT_ID,
              care_cycle_id: CYCLE_ID,
              last_customer_message_at: now.toISOString(),
            },
            cycle: { care_cycle_id: CYCLE_ID, queue_state: "ASSIGNED" },
            free_window_open: true,
            api_window_open: true,
            phone_masked: false,
          },
          error: null,
        };
      }
      if (fn === "crm_peek_idempotency_v1") return { data: { found: false }, error: null };
      if (fn === "crm_get_channel_credentials_internal_v1") {
        return {
          data: {
            items: [
              {
                channel_account_id: CHANNEL_ID,
                channel_kind: "FACEBOOK_PAGE",
                external_account_id: "fb_page_1",
                app_id: "app_1",
                encrypted_access_token: encFbToken,
                encrypted_refresh_token: null,
                active: true,
                version: 1,
              },
            ],
          },
          error: null,
        };
      }
      return {
        data: {
          message_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          conversation_id: CONVERSATION_ID,
          delivery_status: "SENT",
          created_at: now.toISOString(),
        },
        error: null,
      };
    });

    const msgRes = await handlePostCrmInboxConversationMessage(
      makeReq(`/api/crm/inbox/conversations/${CONVERSATION_ID}/messages`, {
        headers: { "idempotency-key": "idem-msg-push-1" },
        body: { body_text: "Chào bạn, bên mình đang tuyển nhé!" },
      }),
      CONVERSATION_ID,
      "true",
      {
        resolveSession: async () => makeSession(),
        repository: msgRepo,
        pushRepository: pushRepo,
        dispatchPush: throwingDispatch,
        env: { CRM_CHANNEL_TOKEN_ENCRYPTION_KEY: TEST_CRYPTO_KEY },
        now: () => now,
        fetchImpl: async () =>
          new Response(JSON.stringify({ recipient_id: "psid_1", message_id: "fb_out_1" }), { status: 200 }),
      },
    );
    assert.equal(msgRes.status, 201);
    assert.equal(readSynced.length, 1);
    assert.equal(readSynced[0].p_conversation_id, CONVERSATION_ID);
    assert.equal(dispatched.length, 4);
    assert.equal(dispatched[3].event_type, "crm_inbox_sync");

    // E. Replayed outbound agent message MUST NOT re-trigger markConversationRead or crm_inbox_sync
    const replayMsgRepo = createCrmInboxRepository(async (fn) => {
      if (fn === "crm_get_conversation_thread_v1") {
        return {
          data: {
            conversation: {
              conversation_id: CONVERSATION_ID,
              channel_account_id: CHANNEL_ID,
              channel_kind: "FACEBOOK_PAGE",
              external_user_id: "psid_1",
              contact_id: CONTACT_ID,
              care_cycle_id: CYCLE_ID,
              last_customer_message_at: now.toISOString(),
            },
            cycle: { care_cycle_id: CYCLE_ID, queue_state: "ASSIGNED" },
            free_window_open: true,
            api_window_open: true,
            phone_masked: false,
          },
          error: null,
        };
      }
      if (fn === "crm_peek_idempotency_v1") return { data: { found: false }, error: null };
      if (fn === "crm_get_channel_credentials_internal_v1") {
        return {
          data: {
            items: [
              {
                channel_account_id: CHANNEL_ID,
                channel_kind: "FACEBOOK_PAGE",
                external_account_id: "fb_page_1",
                app_id: "app_1",
                encrypted_access_token: encFbToken,
                encrypted_refresh_token: null,
                active: true,
                version: 1,
              },
            ],
          },
          error: null,
        };
      }
      return {
        data: {
          message_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          conversation_id: CONVERSATION_ID,
          delivery_status: "SENT",
          created_at: now.toISOString(),
          replayed: true,
        },
        error: null,
      };
    });
    const replayRes = await handlePostCrmInboxConversationMessage(
      makeReq(`/api/crm/inbox/conversations/${CONVERSATION_ID}/messages`, {
        headers: { "idempotency-key": "idem-msg-push-replay-1" },
        body: { body_text: "Chào bạn, bên mình đang tuyển nhé!" },
      }),
      CONVERSATION_ID,
      "true",
      {
        resolveSession: async () => makeSession(),
        repository: replayMsgRepo,
        pushRepository: pushRepo,
        dispatchPush: throwingDispatch,
        env: { CRM_CHANNEL_TOKEN_ENCRYPTION_KEY: TEST_CRYPTO_KEY },
        now: () => now,
        fetchImpl: async () =>
          new Response(JSON.stringify({ recipient_id: "psid_1", message_id: "fb_out_1" }), { status: 200 }),
      },
    );
    assert.equal(replayRes.status, 200);
    assert.equal(readSynced.length, 1, "replayed outbound message must not re-call markConversationRead");
    assert.equal(dispatched.length, 4, "replayed outbound message must not re-dispatch crm_inbox_sync");
  });
});

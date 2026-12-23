import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import {
  MAX_CRM_INBOX_JSON_BYTES,
  handleGetCrmChannels,
  handleGetCrmInboxConversationThread,
  handleGetCrmInboxConversations,
  handleGetCrmInboxQuickReplies,
  handleGetCrmInboxThreadLookup,
  handlePostCrmChannels,
  handlePostCrmInboxConversationAssign,
  handlePostCrmInboxConversationAttachPhone,
  handlePostCrmInboxConversationMessage,
  handlePostCrmInboxZnsInvite,
} from "./crm-inbox-api.ts";
import {
  createCrmInboxRepository,
  mapCrmInboxRpcError,
} from "./crm-inbox-repository.ts";
import { crmInboxHttpStatusForError } from "./crm-inbox-contract.ts";
import { decryptChannelToken, encryptChannelToken } from "./crm-token-crypto.ts";

const AUTH_SUBJECT = "11111111-1111-4111-8111-111111111111";
const APP_USER_ID = "22222222-2222-4222-8222-222222222222";
const TARGET_USER_ID = "33333333-3333-4333-8333-333333333333";
const CHANNEL_ID = "44444444-4444-4444-8444-444444444444";
const CONVERSATION_ID = "55555555-5555-4555-8555-555555555555";
const CONTACT_ID = "66666666-6666-4666-8666-666666666666";
const CYCLE_ID = "77777777-7777-4777-8777-777777777777";
const TEST_CRYPTO_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

function makeInternalSession(overrides = {}) {
  return {
    actor: {
      ok: true,
      actor: {
        auth_subject: AUTH_SUBJECT,
        app_user_id: APP_USER_ID,
        display_name: "CRM Staff",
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

function makeDeps(rpcHandler, options = {}) {
  const calls = [];
  const repository = createCrmInboxRepository(async (fn, args) => {
    calls.push({ fn, args });
    return rpcHandler(fn, args);
  });
  return {
    calls,
    dependencies: {
      resolveSession: async () => makeInternalSession(options.sessionOverrides),
      repository,
      env: options.env ?? {},
      fetchImpl: options.fetchImpl,
      now: options.now,
    },
  };
}

function makeRequest(urlPath, options = {}) {
  const method = options.method ?? "GET";
  const headers = {
    ...(method !== "GET"
      ? {
          origin: "https://bi.local",
          host: "bi.local",
          "content-type": "application/json",
          "idempotency-key": "idem-inbox-test-1",
        }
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
  return new Request(`https://bi.local${urlPath}`, { method, headers, body });
}

function makeAdminAccessData(canAdmin = true) {
  return {
    can_access: true,
    is_full_admin: false,
    roles: canAdmin ? ["CRM_ADMIN"] : ["CRM_AGENT"],
    can_operate_leads: true,
    can_self_claim_queue: true,
    can_manage_crm: canAdmin,
    can_admin_crm: canAdmin,
    can_view_bod_analytics: canAdmin,
    actor_person_id: null,
  };
}

test("CRM Inbox API enforces feature flag, authority headers, CSRF, session fail-closed, 32KB cap, and no-store", async () => {
  const { dependencies } = makeDeps(async () => ({ data: { items: [] }, error: null }));

  const disabledRes = await handleGetCrmChannels(
    makeRequest("/api/crm/channels"),
    "false",
    dependencies,
  );
  assert.equal(disabledRes.status, 404);
  assert.equal(disabledRes.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await disabledRes.json(), { ok: false, code: "NOT_FOUND" });

  const headerRes = await handleGetCrmInboxConversations(
    makeRequest("/api/crm/inbox/conversations", { headers: { "x-actor-id": APP_USER_ID } }),
    "true",
    dependencies,
  );
  assert.equal(headerRes.status, 403);
  assert.deepEqual(await headerRes.json(), { ok: false, code: "DISALLOWED_AUTHORITY_HEADER" });

  const csrfRes = await handlePostCrmChannels(
    makeRequest("/api/crm/channels", {
      method: "POST",
      headers: { origin: "https://evil.example", host: "bi.local" },
      body: {
        channel_kind: "ZALO_OA",
        external_account_id: "oa_1",
        display_name: "HRPartner OA",
        app_id: "app_1",
      },
    }),
    "true",
    dependencies,
  );
  assert.equal(csrfRes.status, 403);
  assert.deepEqual(await csrfRes.json(), { ok: false, code: "CSRF_ORIGIN_MISMATCH" });

  const unauthDeps = {
    ...dependencies,
    resolveSession: async () => ({ actor: { ok: false, reason: "UNAUTHENTICATED" } }),
  };
  const unauthRes = await handleGetCrmChannels(
    makeRequest("/api/crm/channels"),
    "true",
    unauthDeps,
  );
  assert.equal(unauthRes.status, 401);
  assert.deepEqual(await unauthRes.json(), { ok: false, code: "UNAUTHENTICATED" });

  const tooLargeRes = await handlePostCrmInboxConversationMessage(
    makeRequest(`/api/crm/inbox/conversations/${CONVERSATION_ID}/messages`, {
      method: "POST",
      rawBody: JSON.stringify({ body_text: "x".repeat(MAX_CRM_INBOX_JSON_BYTES + 100) }),
    }),
    CONVERSATION_ID,
    "true",
    dependencies,
  );
  assert.equal(tooLargeRes.status, 413);
  assert.deepEqual(await tooLargeRes.json(), { ok: false, code: "PAYLOAD_TOO_LARGE" });
});

test("POST /api/crm/channels enforces CRM_ADMIN, encrypts tokens with AES-256-GCM, returns 503 if key missing, and allows metadata-only saves without key", async () => {
  // 1. Non-admin gets 403 even without encryption key configured
  const nonAdmin = makeDeps(
    async (fn) => {
      if (fn === "crm_resolve_actor_access") return { data: makeAdminAccessData(false), error: null };
      throw new Error("should not upsert");
    },
    { env: {} },
  );
  const forbiddenRes = await handlePostCrmChannels(
    makeRequest("/api/crm/channels", {
      method: "POST",
      body: {
        channel_kind: "ZALO_OA",
        external_account_id: "oa_1",
        display_name: "HRPartner OA",
        app_id: "app_1",
        access_token: "secret_access_123",
      },
    }),
    "true",
    nonAdmin.dependencies,
  );
  assert.equal(forbiddenRes.status, 403);
  assert.deepEqual(await forbiddenRes.json(), { ok: false, code: "CRM_FORBIDDEN" });

  // 2. Admin passing plaintext token without encryption key -> 503 CRM_TOKEN_CRYPTO_NOT_CONFIGURED
  const adminNoKey = makeDeps(
    async (fn) => {
      if (fn === "crm_resolve_actor_access") return { data: makeAdminAccessData(true), error: null };
      if (fn === "crm_upsert_channel_account_v2") {
        return { data: { channel_account: { channel_account_id: CHANNEL_ID }, replayed: false }, error: null };
      }
      return { data: {}, error: null };
    },
    { env: {} },
  );
  const noKeyRes = await handlePostCrmChannels(
    makeRequest("/api/crm/channels", {
      method: "POST",
      body: {
        channel_kind: "ZALO_OA",
        external_account_id: "oa_1",
        display_name: "HRPartner OA",
        app_id: "app_1",
        access_token: "secret_access_123",
      },
    }),
    "true",
    adminNoKey.dependencies,
  );
  assert.equal(noKeyRes.status, 503);
  assert.deepEqual(await noKeyRes.json(), { ok: false, code: "CRM_TOKEN_CRYPTO_NOT_CONFIGURED" });

  // 3. Admin saving metadata without plaintext token succeeds even without encryption key
  const metaOnlyRes = await handlePostCrmChannels(
    makeRequest("/api/crm/channels", {
      method: "POST",
      body: {
        channel_account_id: CHANNEL_ID,
        expected_version: 2,
        display_name: "HRPartner OA Updated",
        oa_public_url: "https://zalo.me/123456",
      },
    }),
    "true",
    adminNoKey.dependencies,
  );
  assert.equal(metaOnlyRes.status, 200);
  const metaCall = adminNoKey.calls.find((c) => c.fn === "crm_upsert_channel_account_v2");
  assert.ok(metaCall);
  assert.equal(metaCall.args.p_encrypted_access_token, null);
  assert.equal(metaCall.args.p_encrypted_refresh_token, null);

  // 4. Admin saving with encryption key encrypts both tokens before RPC and forwards branch/routing fields
  const BRANCH_ID = "11111111-1111-4111-8111-111111111111";
  const AGENT_ID = "22222222-2222-4222-8222-222222222222";
  const adminWithKey = makeDeps(
    async (fn) => {
      if (fn === "crm_resolve_actor_access") return { data: makeAdminAccessData(true), error: null };
      if (fn === "crm_upsert_channel_account_v2") {
        return {
          data: {
            channel_account: {
              channel_account_id: CHANNEL_ID,
              channel_kind: "ZALO_OA",
              branch_id: BRANCH_ID,
              routing_mode: "CUSTOM_AGENT_POOL",
              has_access_token: true,
              has_refresh_token: true,
            },
            replayed: false,
          },
          error: null,
        };
      }
      return { data: {}, error: null };
    },
    { env: { CRM_CHANNEL_TOKEN_ENCRYPTION_KEY: TEST_CRYPTO_KEY } },
  );
  const encRes = await handlePostCrmChannels(
    makeRequest("/api/crm/channels", {
      method: "POST",
      body: {
        channel_kind: "ZALO_OA",
        external_account_id: "oa_1",
        display_name: "HRPartner OA",
        app_id: "app_1",
        access_token: "plain_access_tok",
        refresh_token: "plain_refresh_tok",
        zns_invite_template_id: "tpl_01",
        branch_id: BRANCH_ID,
        routing_mode: "CUSTOM_AGENT_POOL",
        custom_pool_user_ids: [AGENT_ID],
        route_by_project_branch: true,
        default_project_id: "PRJ-01",
      },
    }),
    "true",
    adminWithKey.dependencies,
  );
  assert.equal(encRes.status, 200);
  const encCall = adminWithKey.calls.find((c) => c.fn === "crm_upsert_channel_account_v2");
  assert.ok(encCall);
  assert.equal(encCall.args.p_branch_id, BRANCH_ID);
  assert.equal(encCall.args.p_routing_mode, "CUSTOM_AGENT_POOL");
  assert.deepEqual(encCall.args.p_custom_pool_user_ids, [AGENT_ID]);
  assert.equal(encCall.args.p_route_by_project_branch, true);
  assert.equal(encCall.args.p_default_project_id, "PRJ-01");
  assert.notEqual(encCall.args.p_encrypted_access_token, "plain_access_tok");
  assert.notEqual(encCall.args.p_encrypted_refresh_token, "plain_refresh_tok");
  assert.equal(
    decryptChannelToken(encCall.args.p_encrypted_access_token, TEST_CRYPTO_KEY),
    "plain_access_tok",
  );
  assert.equal(
    decryptChannelToken(encCall.args.p_encrypted_refresh_token, TEST_CRYPTO_KEY),
    "plain_refresh_tok",
  );
});

test("POST /api/crm/inbox/conversations/[id]/messages enforces window/authz fail-closed, sends Facebook HUMAN_AGENT tag in 24h..7d, and records FAILED on provider error", async () => {
  const now = new Date("2026-12-10T12:00:00.000Z");
  const inbound48hAgo = new Date(now.getTime() - 48 * 60 * 60 * 1000).toISOString();
  const encFbToken = encryptChannelToken("fb_page_secret_token", TEST_CRYPTO_KEY);

  // 1. Fail-closed 400 CRM_WINDOW_EXPIRED when outside 7d window -> zero provider calls
  let fetchCalled = 0;
  const expiredSetup = makeDeps(
    async (fn) => {
      if (fn === "crm_get_conversation_thread_v1") {
        return {
          data: {
            conversation: {
              conversation_id: CONVERSATION_ID,
              channel_account_id: CHANNEL_ID,
              channel_kind: "ZALO_OA",
              external_user_id: "zuser_1",
              contact_id: CONTACT_ID,
              care_cycle_id: CYCLE_ID,
              last_customer_message_at: "2026-12-01T00:00:00.000Z",
            },
            cycle: { care_cycle_id: CYCLE_ID, queue_state: "ASSIGNED" },
            free_window_open: false,
            api_window_open: false,
            phone_masked: false,
          },
          error: null,
        };
      }
      if (fn === "crm_peek_idempotency_v1") {
        return { data: { found: false }, error: null };
      }
      throw new Error(`unexpected rpc ${fn}`);
    },
    {
      fetchImpl: async () => {
        fetchCalled += 1;
        return new Response("{}", { status: 200 });
      },
      now: () => now,
    },
  );
  const expiredRes = await handlePostCrmInboxConversationMessage(
    makeRequest(`/api/crm/inbox/conversations/${CONVERSATION_ID}/messages`, {
      method: "POST",
      body: { body_text: "Chào bạn" },
    }),
    CONVERSATION_ID,
    "true",
    expiredSetup.dependencies,
  );
  assert.equal(expiredRes.status, 400);
  assert.deepEqual(await expiredRes.json(), { ok: false, code: "CRM_WINDOW_EXPIRED" });
  assert.equal(fetchCalled, 0);

  // 2. Fail-closed 403 CRM_FORBIDDEN when phone_masked (agent has not claimed) -> zero provider calls
  const maskedSetup = makeDeps(async (fn) => {
    if (fn === "crm_get_conversation_thread_v1") {
      return {
        data: {
          conversation: {
            conversation_id: CONVERSATION_ID,
            channel_account_id: CHANNEL_ID,
            channel_kind: "ZALO_OA",
            external_user_id: "zuser_1",
            contact_id: CONTACT_ID,
            care_cycle_id: CYCLE_ID,
            last_customer_message_at: inbound48hAgo,
          },
          free_window_open: true,
          api_window_open: true,
          phone_masked: true,
        },
        error: null,
      };
    }
    throw new Error(`unexpected rpc ${fn}`);
  });
  const maskedRes = await handlePostCrmInboxConversationMessage(
    makeRequest(`/api/crm/inbox/conversations/${CONVERSATION_ID}/messages`, {
      method: "POST",
      body: { body_text: "Nhắn thử" },
    }),
    CONVERSATION_ID,
    "true",
    maskedSetup.dependencies,
  );
  assert.equal(maskedRes.status, 403);
  assert.deepEqual(await maskedRes.json(), { ok: false, code: "CRM_FORBIDDEN" });

  // 3. Facebook 48h window -> decrypts token, sends HUMAN_AGENT tag, records OUTBOUND_AGENT SENT
  const fbRequests = [];
  const fbSetup = makeDeps(
    async (fn) => {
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
              last_customer_message_at: inbound48hAgo,
            },
            cycle: { care_cycle_id: CYCLE_ID, queue_state: "ASSIGNED" },
            free_window_open: false,
            api_window_open: true,
            phone_masked: false,
          },
          error: null,
        };
      }
      if (fn === "crm_peek_idempotency_v1") {
        return { data: { found: false }, error: null };
      }
      if (fn === "crm_get_channel_credentials_internal_v1") {
        return {
          data: {
            items: [
              {
                channel_account_id: CHANNEL_ID,
                channel_kind: "FACEBOOK_PAGE",
                external_account_id: "page_999",
                app_id: "fb_app_1",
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
      if (fn === "crm_record_outbound_message_v1") {
        return {
          data: {
            message_id: "88888888-8888-4888-8888-888888888888",
            conversation_id: CONVERSATION_ID,
            sender_kind: "OUTBOUND_AGENT",
            content_type: "TEXT",
            delivery_status: "SENT",
            replayed: false,
          },
          error: null,
        };
      }
      throw new Error(`unexpected rpc ${fn}`);
    },
    {
      env: { CRM_CHANNEL_TOKEN_ENCRYPTION_KEY: TEST_CRYPTO_KEY },
      now: () => now,
      fetchImpl: async (url, init) => {
        fbRequests.push({ url: String(url), init });
        return new Response(JSON.stringify({ recipient_id: "psid_1", message_id: "fb_mid_1" }), {
          status: 200,
        });
      },
    },
  );
  const fbRes = await handlePostCrmInboxConversationMessage(
    makeRequest(`/api/crm/inbox/conversations/${CONVERSATION_ID}/messages`, {
      method: "POST",
      body: { body_text: "Lịch phỏng vấn lúc 8h sáng mai nhé!" },
    }),
    CONVERSATION_ID,
    "true",
    fbSetup.dependencies,
  );
  assert.equal(fbRes.status, 201);
  const fbJson = await fbRes.json();
  assert.equal(fbJson.ok, true);
  assert.equal(fbJson.data.provider_msg_id, "fb_mid_1");
  assert.equal(fbJson.data.messaging_type, "MESSAGE_TAG");
  assert.equal(fbJson.data.tag, "HUMAN_AGENT");
  assert.equal(fbRequests.length, 1);
  assert.equal(fbRequests[0].init.headers.Authorization, "Bearer fb_page_secret_token");
  assert.deepEqual(JSON.parse(fbRequests[0].init.body), {
    recipient: { id: "psid_1" },
    messaging_type: "MESSAGE_TAG",
    tag: "HUMAN_AGENT",
    message: { text: "Lịch phỏng vấn lúc 8h sáng mai nhé!" },
  });
  const recCall = fbSetup.calls.find((c) => c.fn === "crm_record_outbound_message_v1");
  assert.equal(recCall.args.p_delivery_status, "SENT");
  assert.equal(recCall.args.p_provider_msg_id, "fb_mid_1");

  // 4. Provider error records FAILED without leaking token
  const encZaloToken = encryptChannelToken("zalo_super_secret_token", TEST_CRYPTO_KEY);
  const failSetup = makeDeps(
    async (fn) => {
      if (fn === "crm_get_conversation_thread_v1") {
        return {
          data: {
            conversation: {
              conversation_id: CONVERSATION_ID,
              channel_account_id: CHANNEL_ID,
              channel_kind: "ZALO_OA",
              external_user_id: "zuser_1",
              contact_id: CONTACT_ID,
              care_cycle_id: CYCLE_ID,
              last_customer_message_at: inbound48hAgo,
            },
            cycle: { care_cycle_id: CYCLE_ID, queue_state: "ASSIGNED" },
            free_window_open: true,
            api_window_open: true,
            phone_masked: false,
          },
          error: null,
        };
      }
      if (fn === "crm_peek_idempotency_v1") {
        return { data: { found: false }, error: null };
      }
      if (fn === "crm_get_channel_credentials_internal_v1") {
        return {
          data: {
            items: [
              {
                channel_account_id: CHANNEL_ID,
                channel_kind: "ZALO_OA",
                external_account_id: "oa_1",
                app_id: "z_app_1",
                encrypted_access_token: encZaloToken,
                encrypted_refresh_token: null,
                active: true,
                version: 1,
              },
            ],
          },
          error: null,
        };
      }
      return { data: { message_id: null, delivery_status: "FAILED" }, error: null };
    },
    {
      env: { CRM_CHANNEL_TOKEN_ENCRYPTION_KEY: TEST_CRYPTO_KEY },
      now: () => now,
      fetchImpl: async () =>
        new Response(JSON.stringify({ error: -213, message: "User not following" }), {
          status: 200,
        }),
    },
  );
  const failRes = await handlePostCrmInboxConversationMessage(
    makeRequest(`/api/crm/inbox/conversations/${CONVERSATION_ID}/messages`, {
      method: "POST",
      body: { body_text: "Chào bạn" },
    }),
    CONVERSATION_ID,
    "true",
    failSetup.dependencies,
  );
  assert.equal(failRes.status, 502);
  const failBodyText = await failRes.text();
  assert.deepEqual(JSON.parse(failBodyText), { ok: false, code: "ZALO_CS_SEND_FAILED" });
  assert.doesNotMatch(failBodyText, /zalo_super_secret_token/);
  const failedRec = failSetup.calls.find((c) => c.fn === "crm_record_outbound_message_v1");
  assert.equal(failedRec.args.p_delivery_status, "FAILED");
  assert.equal(failedRec.args.p_error_code, "ZALO_CS_SEND_FAILED");
  assert.notEqual(
    failedRec.args.p_idempotency_key,
    "idem-inbox-test-1",
    "FAILED attempt must not poison client Idempotency-Key for subsequent retry",
  );
  assert.match(failedRec.args.p_idempotency_key, /^idem-inbox-test-1:fail:[0-9a-z]+$/);
});

test("POST /api/crm/inbox/zns-invite rejects arbitrary phone not owned by contact (403, 0 fetch) and scopes FAILED idempotency keys", async () => {
  const now = new Date("2026-12-10T12:00:00.000Z");
  const encZaloToken = encryptChannelToken("zalo_zns_secret_tok", TEST_CRYPTO_KEY);
  let fetchCount = 0;

  const setup = makeDeps(
    async (fn) => {
      if (fn === "crm_get_conversation_thread_v1") {
        return {
          data: {
            conversation: null,
            messages: [],
            contact: {
              contact_id: CONTACT_ID,
              full_name: "Nguyễn Văn An",
              do_not_contact: false,
              primary_phone: "0912345678",
              phones: [
                {
                  contact_phone_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
                  phone_normalized: "0912345678",
                  is_primary: true,
                  is_shared_phone: false,
                  active: true,
                },
                {
                  contact_phone_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
                  phone_normalized: "0988777666",
                  is_primary: false,
                  is_shared_phone: false,
                  active: true,
                },
              ],
            },
            cycle: { care_cycle_id: CYCLE_ID, queue_state: "ASSIGNED", target_project_name: "KCN Bá Thiện" },
            free_window_open: false,
            api_window_open: false,
            human_active: false,
            sla_breached: false,
            phone_masked: false,
          },
          error: null,
        };
      }
      if (fn === "crm_get_channel_credentials_internal_v1") {
        return {
          data: {
            items: [
              {
                channel_account_id: CHANNEL_ID,
                channel_kind: "ZALO_OA",
                external_account_id: "oa_1",
                app_id: "app_1",
                encrypted_access_token: encZaloToken,
                encrypted_refresh_token: null,
                zns_invite_template_id: "tpl_zns_01",
                active: true,
                version: 1,
              },
            ],
          },
          error: null,
        };
      }
      if (fn === "crm_peek_idempotency_v1") {
        return { data: { found: false }, error: null };
      }
      if (fn === "crm_record_outbound_message_v1") {
        return { data: { message_id: null, delivery_status: "FAILED" }, error: null };
      }
      throw new Error(`unexpected rpc ${fn}`);
    },
    {
      env: { CRM_CHANNEL_TOKEN_ENCRYPTION_KEY: TEST_CRYPTO_KEY },
      now: () => now,
      fetchImpl: async () => {
        fetchCount += 1;
        return new Response(JSON.stringify({ error: -108, message: "Invalid phone" }), {
          status: 200,
        });
      },
    },
  );

  // 1. Arbitrary phone not belonging to contact -> 403 CRM_FORBIDDEN, 0 fetch calls
  const arbitraryRes = await handlePostCrmInboxZnsInvite(
    makeRequest("/api/crm/inbox/zns-invite", {
      method: "POST",
      body: { care_cycle_id: CYCLE_ID, phone: "0909999888" },
    }),
    "true",
    setup.dependencies,
  );
  assert.equal(arbitraryRes.status, 403);
  assert.deepEqual(await arbitraryRes.json(), { ok: false, code: "CRM_FORBIDDEN" });
  assert.equal(fetchCount, 0);

  // 2. Authorized secondary phone on contact -> attempts ZNS; on failure scopes idempotency_key with :fail:
  const secondaryFailRes = await handlePostCrmInboxZnsInvite(
    makeRequest("/api/crm/inbox/zns-invite", {
      method: "POST",
      headers: { "idempotency-key": "idem-zns-retry-1" },
      body: { care_cycle_id: CYCLE_ID, phone: "+84 988 777 666" },
    }),
    "true",
    setup.dependencies,
  );
  assert.equal(secondaryFailRes.status, 502);
  assert.deepEqual(await secondaryFailRes.json(), { ok: false, code: "ZALO_ZNS_SEND_FAILED" });
  assert.equal(fetchCount, 1);
  const failedZnsRec = setup.calls.find((c) => c.fn === "crm_record_outbound_message_v1");
  assert.ok(failedZnsRec);
  assert.equal(failedZnsRec.args.p_delivery_status, "FAILED");
  assert.notEqual(failedZnsRec.args.p_idempotency_key, "idem-zns-retry-1");
  assert.match(failedZnsRec.args.p_idempotency_key, /^idem-zns-retry-1:fail:[0-9a-z]+$/);
});

test("POST /api/crm/inbox/conversations/[id]/assign supports SKIP LOCKED next-claim, attach-phone normalizes VN phone, and ZNS invite enforces authz + mock transport", async () => {
  const { calls, dependencies } = makeDeps(
    async (fn) => {
      if (fn === "crm_assign_or_claim_conversation_v1") {
        return { data: { claimed: true, action: "CLAIM", conversation_id: CONVERSATION_ID }, error: null };
      }
      if (fn === "crm_attach_phone_to_social_contact_v1") {
        return { data: { conversation_id: CONVERSATION_ID, phone_normalized: "0912345678" }, error: null };
      }
      if (fn === "crm_get_conversation_thread_v1") {
        return {
          data: {
            conversation: null,
            messages: [],
            contact: {
              contact_id: CONTACT_ID,
              full_name: "Nguyễn Văn An",
              do_not_contact: false,
              primary_phone: "0912345678",
              phones: [],
            },
            cycle: {
              care_cycle_id: CYCLE_ID,
              queue_state: "ASSIGNED",
              target_project_name: "Dự án KCN Bá Thiện",
            },
            free_window_open: false,
            api_window_open: false,
            human_active: false,
            sla_breached: false,
            phone_masked: false,
          },
          error: null,
        };
      }
      if (fn === "crm_get_channel_credentials_internal_v1") {
        return {
          data: {
            items: [
              {
                channel_account_id: CHANNEL_ID,
                channel_kind: "ZALO_OA",
                external_account_id: "oa_1",
                app_id: "app_1",
                encrypted_access_token: null,
                encrypted_refresh_token: null,
                zns_invite_template_id: "tpl_zns_01",
                active: true,
                version: 1,
              },
            ],
          },
          error: null,
        };
      }
      if (fn === "crm_record_outbound_message_v1") {
        return {
          data: {
            message_id: null,
            attempt_id: "99999999-9999-4999-8999-999999999999",
            care_cycle_id: CYCLE_ID,
            contact_id: CONTACT_ID,
            sender_kind: "OUTBOUND_ZNS",
            content_type: "ZNS_INVITE",
            delivery_status: "SENT",
            replayed: false,
          },
          error: null,
        };
      }
      if (fn === "crm_peek_idempotency_v1") {
        return { data: { found: false }, error: null };
      }
      return { data: { items: [] }, error: null };
    },
    { env: { CRM_CHANNEL_MOCK_TRANSPORT: "true", VERCEL_ENV: "development" } },
  );

  // Next-claim passes p_conversation_id: null
  const nextClaimRes = await handlePostCrmInboxConversationAssign(
    makeRequest("/api/crm/inbox/conversations/next/assign", {
      method: "POST",
      body: { action: "CLAIM" },
    }),
    "next",
    "true",
    dependencies,
  );
  assert.equal(nextClaimRes.status, 200);
  assert.equal(calls[0].fn, "crm_assign_or_claim_conversation_v1");
  assert.equal(calls[0].args.p_conversation_id, null);
  assert.equal(calls[0].args.p_action, "CLAIM");

  // next with ASSIGN rejected
  const badNextRes = await handlePostCrmInboxConversationAssign(
    makeRequest("/api/crm/inbox/conversations/next/assign", {
      method: "POST",
      body: { action: "ASSIGN", target_app_user_id: TARGET_USER_ID },
    }),
    "next",
    "true",
    dependencies,
  );
  assert.equal(badNextRes.status, 400);

  // Attach phone normalizes +84 format
  const attachRes = await handlePostCrmInboxConversationAttachPhone(
    makeRequest(`/api/crm/inbox/conversations/${CONVERSATION_ID}/attach-phone`, {
      method: "POST",
      body: { phone: "+84 (912) 345-678", is_shared_phone: true },
    }),
    CONVERSATION_ID,
    "true",
    dependencies,
  );
  assert.equal(attachRes.status, 200);
  const attachCall = calls.find((c) => c.fn === "crm_attach_phone_to_social_contact_v1");
  assert.equal(attachCall.args.p_phone, "0912345678");
  assert.equal(attachCall.args.p_is_shared_phone, true);

  // ZNS invite resolves phone from authorized thread RPC, uses mock transport, records OUTBOUND_ZNS
  const znsRes = await handlePostCrmInboxZnsInvite(
    makeRequest("/api/crm/inbox/zns-invite", {
      method: "POST",
      body: { care_cycle_id: CYCLE_ID },
    }),
    "true",
    dependencies,
  );
  assert.equal(znsRes.status, 201);
  const znsJson = await znsRes.json();
  assert.equal(znsJson.ok, true);
  assert.equal(znsJson.data.mocked, true);
  assert.equal(znsJson.data.tracking_id, `cycle_${CYCLE_ID}`);
  assert.match(znsJson.data.provider_msg_id, /^mock_zalo_zns_/);
  const znsRec = calls.find((c) => c.fn === "crm_record_outbound_message_v1");
  assert.equal(znsRec.args.p_sender_kind, "OUTBOUND_ZNS");
  assert.equal(znsRec.args.p_content_type, "ZNS_INVITE");
  assert.equal(znsRec.args.p_delivery_status, "SENT");

  // List conversations, thread by id, thread lookup, quick-replies
  assert.equal(
    (
      await handleGetCrmInboxConversations(
        makeRequest("/api/crm/inbox/conversations?bucket=HUMAN_ACTIVE&only_sla_breached=true&page=1"),
        "true",
        dependencies,
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await handleGetCrmInboxConversationThread(
        makeRequest(`/api/crm/inbox/conversations/${CONVERSATION_ID}?limit=50`),
        CONVERSATION_ID,
        "true",
        dependencies,
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await handleGetCrmInboxThreadLookup(
        makeRequest(`/api/crm/inbox/thread?care_cycle_id=${CYCLE_ID}`),
        "true",
        dependencies,
      )
    ).status,
    200,
  );
  assert.equal(
    (await handleGetCrmInboxThreadLookup(makeRequest("/api/crm/inbox/thread"), "true", dependencies))
      .status,
    400,
  );
  assert.equal(
    (
      await handleGetCrmInboxQuickReplies(
        makeRequest("/api/crm/inbox/quick-replies?project_id=PRJ_01"),
        "true",
        dependencies,
      )
    ).status,
    200,
  );
});

test("mapCrmInboxRpcError maps Phase 3 SQL errors and inbox modules/routes contain zero console logging", () => {
  assert.equal(mapCrmInboxRpcError({ code: "P0002", message: "CHANNEL_ACCOUNT_NOT_FOUND" }), "CHANNEL_ACCOUNT_NOT_FOUND");
  assert.equal(mapCrmInboxRpcError({ code: "PT409", message: "CHANNEL_ACCOUNT_CONFLICT" }), "CHANNEL_ACCOUNT_CONFLICT");
  assert.equal(mapCrmInboxRpcError({ code: "P0002", message: "CONVERSATION_NOT_FOUND" }), "CONVERSATION_NOT_FOUND");
  assert.equal(mapCrmInboxRpcError({ code: "PT409", message: "CONVERSATION_ALREADY_CLAIMED" }), "CONVERSATION_ALREADY_CLAIMED");
  assert.equal(mapCrmInboxRpcError({ code: "PT409", message: "CONVERSATION_ALREADY_ASSIGNED" }), "CONVERSATION_ALREADY_ASSIGNED");
  assert.equal(mapCrmInboxRpcError({ code: "PT403", message: "CRM_SELF_RECLAIM_FORBIDDEN" }), "CRM_SELF_RECLAIM_FORBIDDEN");
  assert.equal(crmInboxHttpStatusForError("CRM_SELF_RECLAIM_FORBIDDEN"), 403);

  const libDir = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
  for (const file of ["crm-inbox-contract.ts", "crm-inbox-repository.ts", "crm-inbox-api.ts"]) {
    const src = readFileSync(path.join(libDir, file), "utf8");
    assert.doesNotMatch(src, /console\./, `${file} must not console log PII`);
  }

  const inboxRoutesRoot = path.resolve(libDir, "../../app/api/crm/inbox");
  const channelsRoute = path.resolve(libDir, "../../app/api/crm/channels/route.ts");
  const checkRouteFile = (full) => {
    const src = readFileSync(full, "utf8");
    assert.match(src, /import "server-only";/, `${full} must import server-only`);
    assert.match(src, /export const runtime = "nodejs";/, `${full} must declare nodejs runtime`);
    assert.match(src, /export const dynamic = "force-dynamic";/, `${full} must declare force-dynamic`);
    assert.doesNotMatch(src, /console\./, `${full} must not console log`);
  };
  checkRouteFile(channelsRoute);
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name === "route.ts") checkRouteFile(full);
    }
  };
  walk(inboxRoutesRoot);
});

test("Hạng mục 4.1: Pre-send Idempotency-Key replay check ensures /messages invokes sendChannelMessage/fetchImpl EXACTLY 1 TIME (incl. expired-window replay & >10-msg/legacy conflicts)", async () => {
  const now = new Date("2026-12-10T12:00:00.000Z");
  const inboundRecent = new Date(now.getTime() - 2 * 60 * 60 * 1000).toISOString();
  const encFbToken = encryptChannelToken("fb_secret_replay_tok", TEST_CRYPTO_KEY);
  const ledger = new Map();
  let windowOpen = true;
  let fetchCount = 0;

  const setup = makeDeps(
    async (fn, args) => {
      if (fn === "crm_get_conversation_thread_v1") {
        assert.equal(args.p_limit, 1, "thread check must stay at limit=1");
        return {
          data: {
            conversation: {
              conversation_id: args.p_conversation_id,
              channel_account_id: CHANNEL_ID,
              channel_kind: "FACEBOOK_PAGE",
              external_user_id: "psid_replay_1",
              contact_id: CONTACT_ID,
              care_cycle_id: CYCLE_ID,
              last_customer_message_at: inboundRecent,
            },
            // Empty messages simulates >10 newer messages having pushed the original message out of the thread slice.
            messages: [],
            cycle: { care_cycle_id: CYCLE_ID, queue_state: "ASSIGNED" },
            free_window_open: windowOpen,
            api_window_open: windowOpen,
            phone_masked: false,
          },
          error: null,
        };
      }
      if (fn === "crm_peek_idempotency_v1") {
        assert.equal(args.p_operation_name, "RECORD_OUTBOUND_MESSAGE");
        const hit = ledger.get(args.p_idempotency_key);
        if (!hit) return { data: { found: false }, error: null };
        return {
          data: {
            found: true,
            request_hash: hit.request_hash,
            response_payload: hit.response_payload,
            ...(hit.message_body_text !== undefined ? { message_body_text: hit.message_body_text } : {}),
          },
          error: null,
        };
      }
      if (fn === "crm_get_channel_credentials_internal_v1") {
        return {
          data: {
            items: [
              {
                channel_account_id: CHANNEL_ID,
                channel_kind: "FACEBOOK_PAGE",
                external_account_id: "page_replay",
                app_id: "fb_app_1",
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
      if (fn === "crm_record_outbound_message_v1") {
        const msgId = "88888888-8888-4888-8888-888888888888";
        const fp = args.p_attachment_meta?.pre_send_fingerprint;
        assert.equal(typeof fp, "string");
        assert.match(fp, /^[0-9a-f]{64}$/);
        const payload = {
          message_id: msgId,
          attempt_id: null,
          conversation_id: args.p_conversation_id,
          care_cycle_id: args.p_care_cycle_id,
          contact_id: args.p_contact_id,
          sender_kind: args.p_sender_kind,
          content_type: args.p_content_type,
          delivery_status: args.p_delivery_status,
          error_code: args.p_error_code,
          handover_mode: "HUMAN_TALKING",
          human_active_until: "2026-12-10T12:30:00.000000Z",
          created_at: "2026-12-10T12:00:00.000000Z",
          pre_send_fingerprint: fp,
        };
        ledger.set(args.p_idempotency_key, {
          request_hash: "sha256_stub_msg",
          response_payload: payload,
          message_body_text: args.p_body_text,
        });
        return { data: { ...payload, replayed: false }, error: null };
      }
      throw new Error(`unexpected rpc ${fn}`);
    },
    {
      env: { CRM_CHANNEL_TOKEN_ENCRYPTION_KEY: TEST_CRYPTO_KEY },
      now: () => now,
      fetchImpl: async () => {
        fetchCount += 1;
        return new Response(JSON.stringify({ recipient_id: "psid_replay_1", message_id: `fb_mid_${fetchCount}` }), {
          status: 200,
        });
      },
    },
  );

  // 1st attempt: sends once (201) and strips pre_send_fingerprint from HTTP JSON
  const firstRes = await handlePostCrmInboxConversationMessage(
    makeRequest(`/api/crm/inbox/conversations/${CONVERSATION_ID}/messages`, {
      method: "POST",
      headers: { "idempotency-key": "idem-msg-dedup-1" },
      body: { body_text: "Chào bạn, mời bạn đến phỏng vấn sáng mai" },
    }),
    CONVERSATION_ID,
    "true",
    setup.dependencies,
  );
  assert.equal(firstRes.status, 201);
  const firstJson = await firstRes.json();
  assert.equal("pre_send_fingerprint" in firstJson.data, false);
  assert.equal(fetchCount, 1);

  // 2nd identical retry AFTER 24h/7d window closed: still replays 200 replayed:true, 0 external calls, strips fingerprint!
  windowOpen = false;
  const expiredWindowRetryRes = await handlePostCrmInboxConversationMessage(
    makeRequest(`/api/crm/inbox/conversations/${CONVERSATION_ID}/messages`, {
      method: "POST",
      headers: { "idempotency-key": "idem-msg-dedup-1" },
      body: { body_text: "Chào bạn, mời bạn đến phỏng vấn sáng mai" },
    }),
    CONVERSATION_ID,
    "true",
    setup.dependencies,
  );
  assert.equal(expiredWindowRetryRes.status, 200);
  const retryJson = await expiredWindowRetryRes.json();
  assert.equal(retryJson.ok, true);
  assert.equal(retryJson.data.replayed, true);
  assert.equal(retryJson.data.message_id, "88888888-8888-4888-8888-888888888888");
  assert.equal("pre_send_fingerprint" in retryJson.data, false);
  assert.equal(fetchCount, 1, "Retry with same Idempotency-Key must invoke external provider EXACTLY 1 TIME");
  windowOpen = true;

  // 3rd request: >10 messages later (empty thread.messages) with DIFFERENT body_text -> 409 IDEMPOTENCY_CONFLICT, STILL 1 fetch!
  const diffBodyRes = await handlePostCrmInboxConversationMessage(
    makeRequest(`/api/crm/inbox/conversations/${CONVERSATION_ID}/messages`, {
      method: "POST",
      headers: { "idempotency-key": "idem-msg-dedup-1" },
      body: { body_text: "Nội dung hoàn toàn khác" },
    }),
    CONVERSATION_ID,
    "true",
    setup.dependencies,
  );
  assert.equal(diffBodyRes.status, 409);
  assert.deepEqual(await diffBodyRes.json(), { ok: false, code: "IDEMPOTENCY_CONFLICT" });
  assert.equal(fetchCount, 1);

  // 4th request: legacy pre-Phase-4 ledger row (no pre_send_fingerprint) uses peek.message_body_text for >10-msg conflict check
  ledger.set("idem-msg-legacy-1", {
    request_hash: "sha256_legacy",
    response_payload: {
      message_id: "88888888-8888-4888-8888-888888888889",
      attempt_id: null,
      conversation_id: CONVERSATION_ID,
      care_cycle_id: CYCLE_ID,
      contact_id: CONTACT_ID,
      sender_kind: "OUTBOUND_AGENT",
      content_type: "TEXT",
      delivery_status: "SENT",
      error_code: null,
      handover_mode: "HUMAN_TALKING",
      human_active_until: "2026-12-10T12:30:00.000000Z",
      created_at: "2026-12-10T12:00:00.000000Z",
    },
    message_body_text: "Tin nhắn gốc từ Phase 3",
  });
  const legacyConflictRes = await handlePostCrmInboxConversationMessage(
    makeRequest(`/api/crm/inbox/conversations/${CONVERSATION_ID}/messages`, {
      method: "POST",
      headers: { "idempotency-key": "idem-msg-legacy-1" },
      body: { body_text: "Tin nhắn bị sửa đổi" },
    }),
    CONVERSATION_ID,
    "true",
    setup.dependencies,
  );
  assert.equal(legacyConflictRes.status, 409);
  assert.deepEqual(await legacyConflictRes.json(), { ok: false, code: "IDEMPOTENCY_CONFLICT" });
  assert.equal(fetchCount, 1);

  const legacyMatchRes = await handlePostCrmInboxConversationMessage(
    makeRequest(`/api/crm/inbox/conversations/${CONVERSATION_ID}/messages`, {
      method: "POST",
      headers: { "idempotency-key": "idem-msg-legacy-1" },
      body: { body_text: "Tin nhắn gốc từ Phase 3" },
    }),
    CONVERSATION_ID,
    "true",
    setup.dependencies,
  );
  assert.equal(legacyMatchRes.status, 200);
  assert.equal((await legacyMatchRes.json()).data.replayed, true);
  assert.equal(fetchCount, 1);

  // 5th request: same key on DIFFERENT conversation -> 409 IDEMPOTENCY_CONFLICT, STILL 1 fetch call!
  const OTHER_CONV_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const diffConvRes = await handlePostCrmInboxConversationMessage(
    makeRequest(`/api/crm/inbox/conversations/${OTHER_CONV_ID}/messages`, {
      method: "POST",
      headers: { "idempotency-key": "idem-msg-dedup-1" },
      body: { body_text: "Chào bạn, mời bạn đến phỏng vấn sáng mai" },
    }),
    OTHER_CONV_ID,
    "true",
    setup.dependencies,
  );
  assert.equal(diffConvRes.status, 409);
  assert.deepEqual(await diffConvRes.json(), { ok: false, code: "IDEMPOTENCY_CONFLICT" });
  assert.equal(fetchCount, 1);
});

test("Hạng mục 4.1: Pre-send Idempotency-Key replay check ensures /zns-invite invokes sendChannelMessage/fetchImpl EXACTLY 1 TIME and rejects phone/channel/template_data/cycle conflicts with 409", async () => {
  const encZaloToken = encryptChannelToken("zalo_zns_replay_tok", TEST_CRYPTO_KEY);
  const OTHER_CYCLE_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const OTHER_CHANNEL_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const ledger = new Map();
  let fetchCount = 0;

  const setup = makeDeps(
    async (fn, args) => {
      if (fn === "crm_get_conversation_thread_v1") {
        return {
          data: {
            conversation: null,
            messages: [],
            contact: {
              contact_id: CONTACT_ID,
              full_name: "Nguyễn Văn An",
              do_not_contact: false,
              primary_phone: "0912345678",
              phones: [
                {
                  contact_phone_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
                  phone_normalized: "0912345678",
                  is_primary: true,
                  is_shared_phone: false,
                  active: true,
                },
                {
                  contact_phone_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
                  phone_normalized: "0988777666",
                  is_primary: false,
                  is_shared_phone: false,
                  active: true,
                },
              ],
            },
            cycle: {
              care_cycle_id: args.p_care_cycle_id,
              queue_state: "ASSIGNED",
              target_project_name: "KCN Bá Thiện",
            },
            free_window_open: false,
            api_window_open: false,
            human_active: false,
            sla_breached: false,
            phone_masked: false,
          },
          error: null,
        };
      }
      if (fn === "crm_peek_idempotency_v1") {
        assert.equal(args.p_operation_name, "RECORD_OUTBOUND_MESSAGE");
        const hit = ledger.get(args.p_idempotency_key);
        if (!hit) return { data: { found: false }, error: null };
        return {
          data: { found: true, request_hash: hit.request_hash, response_payload: hit.response_payload },
          error: null,
        };
      }
      if (fn === "crm_get_channel_credentials_internal_v1") {
        return {
          data: {
            items: [
              {
                channel_account_id: CHANNEL_ID,
                channel_kind: "ZALO_OA",
                external_account_id: "oa_1",
                app_id: "app_1",
                encrypted_access_token: encZaloToken,
                encrypted_refresh_token: null,
                zns_invite_template_id: "tpl_zns_01",
                active: true,
                version: 1,
              },
            ],
          },
          error: null,
        };
      }
      if (fn === "crm_record_outbound_message_v1") {
        const fp = args.p_attachment_meta?.pre_send_fingerprint;
        assert.equal(typeof fp, "string");
        assert.match(fp, /^[0-9a-f]{64}$/);
        const payload = {
          message_id: null,
          attempt_id: "99999999-9999-4999-8999-999999999999",
          conversation_id: null,
          care_cycle_id: args.p_care_cycle_id,
          contact_id: args.p_contact_id,
          sender_kind: "OUTBOUND_ZNS",
          content_type: "ZNS_INVITE",
          delivery_status: "SENT",
          error_code: null,
          handover_mode: null,
          human_active_until: null,
          created_at: "2026-12-10T12:00:00.000000Z",
          pre_send_fingerprint: fp,
        };
        ledger.set(args.p_idempotency_key, { request_hash: "sha256_stub_zns", response_payload: payload });
        return { data: { ...payload, replayed: false }, error: null };
      }
      throw new Error(`unexpected rpc ${fn}`);
    },
    {
      env: { CRM_CHANNEL_TOKEN_ENCRYPTION_KEY: TEST_CRYPTO_KEY },
      fetchImpl: async () => {
        fetchCount += 1;
        return new Response(JSON.stringify({ error: 0, message: "Success", data: { msg_id: `zns_mid_${fetchCount}` } }), {
          status: 200,
        });
      },
    },
  );

  // 1st attempt: sends ZNS once (201) and strips pre_send_fingerprint from HTTP JSON
  const firstRes = await handlePostCrmInboxZnsInvite(
    makeRequest("/api/crm/inbox/zns-invite", {
      method: "POST",
      headers: { "idempotency-key": "idem-zns-dedup-1" },
      body: {
        care_cycle_id: CYCLE_ID,
        channel_account_id: CHANNEL_ID,
        phone: "0912345678",
        template_data: { shift: "Sáng", note: "Mang CCCD" },
      },
    }),
    "true",
    setup.dependencies,
  );
  assert.equal(firstRes.status, 201);
  const firstJson = await firstRes.json();
  assert.equal("pre_send_fingerprint" in firstJson.data, false);
  assert.equal(fetchCount, 1);

  // 2nd identical retry (with reordered template_data keys): replayed -> 200, replayed: true, STILL 1 fetch call!
  const retryRes = await handlePostCrmInboxZnsInvite(
    makeRequest("/api/crm/inbox/zns-invite", {
      method: "POST",
      headers: { "idempotency-key": "idem-zns-dedup-1" },
      body: {
        care_cycle_id: CYCLE_ID,
        channel_account_id: CHANNEL_ID,
        phone: "+84 912 345 678",
        template_data: { note: "Mang CCCD", shift: "Sáng" },
      },
    }),
    "true",
    setup.dependencies,
  );
  assert.equal(retryRes.status, 200);
  const retryJson = await retryRes.json();
  assert.equal(retryJson.ok, true);
  assert.equal(retryJson.data.replayed, true);
  assert.equal(retryJson.data.attempt_id, "99999999-9999-4999-8999-999999999999");
  assert.equal("pre_send_fingerprint" in retryJson.data, false);
  assert.equal(fetchCount, 1, "Retry with same Idempotency-Key must invoke ZNS provider EXACTLY 1 TIME");

  // Conflicts: different phone, different channel_account_id, different template_data, different care_cycle_id -> all 409, STILL 1 fetch!
  for (const conflictBody of [
    {
      care_cycle_id: CYCLE_ID,
      channel_account_id: CHANNEL_ID,
      phone: "0988777666",
      template_data: { shift: "Sáng", note: "Mang CCCD" },
    },
    {
      care_cycle_id: CYCLE_ID,
      channel_account_id: OTHER_CHANNEL_ID,
      phone: "0912345678",
      template_data: { shift: "Sáng", note: "Mang CCCD" },
    },
    {
      care_cycle_id: CYCLE_ID,
      channel_account_id: CHANNEL_ID,
      phone: "0912345678",
      template_data: { shift: "Chiều", note: "Mang CCCD" },
    },
    {
      care_cycle_id: OTHER_CYCLE_ID,
      channel_account_id: CHANNEL_ID,
      phone: "0912345678",
      template_data: { shift: "Sáng", note: "Mang CCCD" },
    },
  ]) {
    const conflictRes = await handlePostCrmInboxZnsInvite(
      makeRequest("/api/crm/inbox/zns-invite", {
        method: "POST",
        headers: { "idempotency-key": "idem-zns-dedup-1" },
        body: conflictBody,
      }),
      "true",
      setup.dependencies,
    );
    assert.equal(conflictRes.status, 409, JSON.stringify(conflictBody));
    assert.deepEqual(await conflictRes.json(), { ok: false, code: "IDEMPOTENCY_CONFLICT" });
  }
  assert.equal(fetchCount, 1);
});

test("POST /api/crm/inbox/conversations/[id]/assign maps CRM_SELF_RECLAIM_FORBIDDEN cleanly to HTTP 403", async () => {
  const { dependencies } = makeDeps(async () => ({
    data: null,
    error: { code: "PT403", message: "CRM_SELF_RECLAIM_FORBIDDEN" },
  }));
  const res = await handlePostCrmInboxConversationAssign(
    makeRequest(`/api/crm/inbox/conversations/${CONVERSATION_ID}/assign`, {
      method: "POST",
      body: { action: "CLAIM" },
    }),
    CONVERSATION_ID,
    "true",
    dependencies,
  );
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), { ok: false, code: "CRM_SELF_RECLAIM_FORBIDDEN" });
});

test("SEC-03: /messages and /zns-invite deny CLOSED/POOL/missing cycles and do_not_contact contacts BEFORE any external channel call", async () => {
  const now = new Date("2026-12-10T12:00:00.000Z");
  let fetchCalled = 0;

  for (const badCycle of [
    null,
    { care_cycle_id: CYCLE_ID, queue_state: "CLOSED" },
    { care_cycle_id: CYCLE_ID, queue_state: "POOL" },
  ]) {
    const setup = makeDeps(
      async (fn) => {
        if (fn === "crm_get_conversation_thread_v1") {
          return {
            data: {
              conversation: {
                conversation_id: CONVERSATION_ID,
                channel_account_id: CHANNEL_ID,
                channel_kind: "ZALO_OA",
                external_user_id: "zuser_1",
                contact_id: CONTACT_ID,
                care_cycle_id: CYCLE_ID,
                last_customer_message_at: now.toISOString(),
              },
              contact: {
                contact_id: CONTACT_ID,
                full_name: "Nguyễn Văn An",
                do_not_contact: false,
                primary_phone: "0912345678",
                phones: [],
              },
              cycle: badCycle,
              free_window_open: true,
              api_window_open: true,
              phone_masked: false,
            },
            error: null,
          };
        }
        throw new Error(`unexpected rpc ${fn}`);
      },
      {
        fetchImpl: async () => {
          fetchCalled += 1;
          return new Response("{}", { status: 200 });
        },
        now: () => now,
      },
    );

    const msgRes = await handlePostCrmInboxConversationMessage(
      makeRequest(`/api/crm/inbox/conversations/${CONVERSATION_ID}/messages`, {
        method: "POST",
        body: { body_text: "Tin nhắn trái phép" },
      }),
      CONVERSATION_ID,
      "true",
      setup.dependencies,
    );
    assert.equal(msgRes.status, 403);
    assert.deepEqual(await msgRes.json(), { ok: false, code: "CRM_FORBIDDEN" });

    const znsRes = await handlePostCrmInboxZnsInvite(
      makeRequest("/api/crm/inbox/zns-invite", {
        method: "POST",
        body: { care_cycle_id: CYCLE_ID },
      }),
      "true",
      setup.dependencies,
    );
    assert.equal(znsRes.status, 403);
    assert.deepEqual(await znsRes.json(), { ok: false, code: "CRM_FORBIDDEN" });
  }

  // ZNS also rejects do_not_contact: true even when cycle is ASSIGNED
  const dncSetup = makeDeps(
    async (fn) => {
      if (fn === "crm_get_conversation_thread_v1") {
        return {
          data: {
            conversation: null,
            messages: [],
            contact: {
              contact_id: CONTACT_ID,
              full_name: "Nguyễn Văn DNC",
              do_not_contact: true,
              primary_phone: "0912345678",
              phones: [],
            },
            cycle: { care_cycle_id: CYCLE_ID, queue_state: "ASSIGNED" },
            free_window_open: false,
            api_window_open: false,
            phone_masked: false,
          },
          error: null,
        };
      }
      throw new Error(`unexpected rpc ${fn}`);
    },
    {
      fetchImpl: async () => {
        fetchCalled += 1;
        return new Response("{}", { status: 200 });
      },
      now: () => now,
    },
  );
  const dncRes = await handlePostCrmInboxZnsInvite(
    makeRequest("/api/crm/inbox/zns-invite", {
      method: "POST",
      body: { care_cycle_id: CYCLE_ID },
    }),
    "true",
    dncSetup.dependencies,
  );
  assert.equal(dncRes.status, 403);
  assert.deepEqual(await dncRes.json(), { ok: false, code: "CRM_FORBIDDEN" });
  assert.equal(fetchCalled, 0);
});

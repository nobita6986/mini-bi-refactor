import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import { describe, it } from "node:test";

import { scrubPushPreview } from "./push-contract.ts";
import {
  clearPushSenderCachesForTest,
  DEFAULT_APNS_BUNDLE_ID,
  DEFAULT_VIECLAM_APNS_BUNDLE_ID,
  defaultApnsHttp2Transport,
  dispatchCrmInboxPush,
  dispatchGenericPushMessages,
  resolveApnsConfig,
  resolveVieclamApnsTopic,
  signApnsJwt,
  signFcmServiceAccountJwt,
} from "./push-sender.ts";

const { privateKey: rsaPrivKey, publicKey: rsaPubKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});

const { privateKey: ecPrivKey, publicKey: ecPubKey } = generateKeyPairSync("ec", {
  namedCurve: "prime256v1",
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});

const CONV_ID = "11111111-1111-4111-8111-111111111111";
const CYCLE_ID = "22222222-2222-4222-8222-222222222222";
const MSG_ID = "33333333-3333-4333-8333-333333333333";
const USER_ID = "44444444-4444-4444-8444-444444444444";

function makeBaseEnv(overrides = {}) {
  return {
    PUSH_NOTIFICATIONS_ENABLED: "true",
    PUSH_SERVER_HOST: "bi.hrpartner.vn",
    FCM_PROJECT_ID: "hrp-bi-test-proj",
    FCM_CLIENT_EMAIL: "push-bot@hrp-bi-test-proj.iam.gserviceaccount.com",
    FCM_PRIVATE_KEY_BASE64: Buffer.from(rsaPrivKey, "utf8").toString("base64"),
    APNS_TEAM_ID: "TEAM123456",
    APNS_KEY_ID: "KEY9876543",
    APNS_BUNDLE_ID: "com.aistudio.minibi.hrpbia",
    APNS_PRIVATE_KEY_BASE64: Buffer.from(ecPrivKey, "utf8").toString("base64"),
    ...overrides,
  };
}

function makeMockRepo(targets, overrides = {}) {
  const deactivatedCalls = [];
  return {
    deactivatedCalls,
    repository: {
      upsertPushDevice: async () => ({ ok: false, code: "PUSH_UNAVAILABLE" }),
      deletePushDevice: async () => ({ ok: false, code: "PUSH_UNAVAILABLE" }),
      markConversationRead: async () => ({ ok: false, code: "PUSH_UNAVAILABLE" }),
      deactivatePushTokens: async (tokens) => {
        deactivatedCalls.push([...tokens]);
        return { ok: true, data: tokens.length };
      },
      resolveCrmInboxPushTargets: async ({ event_type }) => ({
        ok: true,
        data: {
          found: true,
          event_type,
          conversation: {
            conversation_id: CONV_ID,
            care_cycle_id: CYCLE_ID,
            channel_kind: "ZALO_OA",
            channel_display_name: "HRPartner OA",
            sender_name: "Nguyễn Văn A 0912345678",
            last_message_preview: "Em gửi số 0912.345.678 và CCCD 001200012345 ạ",
            last_message_at: "2026-12-15T04:00:00.000Z",
            queue_state: "ASSIGNED",
            assigned_app_user_id: USER_ID,
            needs_human_attention: true,
            effective_handover_mode: "HUMAN_TALKING",
            window_open: true,
          },
          targets,
        },
      }),
      ...overrides,
    },
  };
}

describe("Push Sender (FCM HTTP v1 + Direct APNs HTTP/2)", () => {
  it("1. scrubPushPreview redacts phones/CCCDs while preserving salary ranges and dates, bounded <= 120 chars", () => {
    // Salary ranges & interview timestamps MUST remain 100% intact
    assert.equal(
      scrubPushPreview("Lương 10.000.000 - 12.000.000 đ"),
      "Lương 10.000.000 - 12.000.000 đ",
    );
    assert.equal(
      scrubPushPreview("Lịch hẹn 2026-12-15 08:30"),
      "Lịch hẹn 2026-12-15 08:30",
    );

    // Phones, formatted phones, formatted CCCD-12, and 9-16+ digit strings MUST become ***
    assert.equal(scrubPushPreview("0912.345.678"), "***");
    assert.equal(scrubPushPreview("0912 345 678"), "***");
    assert.equal(scrubPushPreview("038 123 456 789"), "***");
    assert.equal(scrubPushPreview("0123456789012345"), "***");

    const scrubbed = scrubPushPreview(
      "Liên hệ 0912345678 hoặc 0912.345.678 hoặc +84 988-777-666, CCCD 001200012345 nhé!\n\tLương 10.000.000 đ",
    );
    assert.doesNotMatch(scrubbed, /\d{9,}/);
    assert.doesNotMatch(scrubbed, /0912/);
    assert.doesNotMatch(scrubbed, /988/);
    assert.doesNotMatch(scrubbed, /001200012345/);
    assert.match(scrubbed, /Lương 10\.000\.000 đ/);
    assert.match(scrubbed, /\*\*\*/);

    const longText = "Tin nhắn tư vấn tuyển dụng công nhân sản xuất tại Bắc Ninh ".repeat(5);
    const truncated = scrubPushPreview(longText);
    assert.ok(truncated.length <= 120, `expected <= 120 chars, got ${truncated.length}`);
    assert.ok(truncated.endsWith("…"));
  });

  it("2. Signs valid RS256 FCM JWT, IEEE-P1363 ES256 APNs JWT, and defaults APNS_BUNDLE_ID", () => {
    const fallbackApns = resolveApnsConfig({
      APNS_TEAM_ID: "TEAM123456",
      APNS_KEY_ID: "KEY9876543",
      APNS_PRIVATE_KEY_BASE64: Buffer.from(ecPrivKey, "utf8").toString("base64"),
    });
    assert.equal(fallbackApns?.bundleId, DEFAULT_APNS_BUNDLE_ID);
    assert.equal(DEFAULT_APNS_BUNDLE_ID, "com.aistudio.minibi.hrpbia");

    const nowMs = Date.UTC(2026, 11, 15, 4, 0, 0);
    const fcmJwt = signFcmServiceAccountJwt(
      {
        projectId: "hrp-bi-test-proj",
        clientEmail: "push-bot@hrp-bi-test-proj.iam.gserviceaccount.com",
        privateKeyPem: rsaPrivKey,
      },
      nowMs,
    );
    const [fHdr, fPay, fSig] = fcmJwt.split(".");
    assert.equal(JSON.parse(Buffer.from(fHdr, "base64url").toString("utf8")).alg, "RS256");
    assert.equal(
      verify("RSA-SHA256", Buffer.from(`${fHdr}.${fPay}`), rsaPubKey, Buffer.from(fSig, "base64url")),
      true,
      "FCM RS256 signature must verify",
    );

    const apnsJwt = signApnsJwt(
      {
        teamId: "TEAM123456",
        keyId: "KEY9876543",
        bundleId: DEFAULT_APNS_BUNDLE_ID,
        privateKeyPem: ecPrivKey,
      },
      nowMs,
    );
    const [aHdr, aPay, aSig] = apnsJwt.split(".");
    assert.deepEqual(JSON.parse(Buffer.from(aHdr, "base64url").toString("utf8")), {
      alg: "ES256",
      kid: "KEY9876543",
    });
    const rawSigBuf = Buffer.from(aSig, "base64url");
    assert.equal(rawSigBuf.byteLength, 64, "ES256 APNs signature must be 64-byte IEEE-P1363");
    assert.equal(
      verify("sha256", Buffer.from(`${aHdr}.${aPay}`), { key: ecPubKey, dsaEncoding: "ieee-p1363" }, rawSigBuf),
      true,
      "APNs ES256 signature must verify",
    );
  });

  it("3. Sends FCM data-only high-priority payload and APNs alert/silent payloads with zero PII", async () => {
    clearPushSenderCachesForTest();
    const fcmCalls = [];
    const apnsCalls = [];
    let oauthCalls = 0;

    const { repository } = makeMockRepo([
      {
        app_user_id: USER_ID,
        platform: "android_fcm",
        device_id: "android-dev-01",
        push_token: "fcm_valid_token_0123456789abcdefghijklmnopqrstuvwxyz",
        apns_environment: "production",
        unread_count: 3,
        conversation_unread_count: 2,
        can_quick_reply: true,
      },
      {
        app_user_id: USER_ID,
        platform: "ios_apns",
        device_id: "ios-dev-000001",
        push_token: "apns_valid_token_0123456789abcdefghijklmnopqrstuvwxyz",
        apns_environment: "sandbox",
        unread_count: 3,
        conversation_unread_count: 2,
        can_quick_reply: true,
      },
    ]);

    const fetchImpl = async (url, init) => {
      if (String(url).includes("oauth2.googleapis.com")) {
        oauthCalls += 1;
        return new Response(JSON.stringify({ access_token: "ya29.mock_access_token", expires_in: 3600 }), {
          status: 200,
        });
      }
      fcmCalls.push({ url: String(url), headers: init.headers, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ name: "projects/hrp-bi-test-proj/messages/1" }), { status: 200 });
    };

    const apnsTransport = async (req) => {
      apnsCalls.push({ ...req, parsedBody: JSON.parse(req.body) });
      return { status: 200, body: "" };
    };

    const env = makeBaseEnv();
    const nowMs = Date.UTC(2026, 11, 15, 4, 0, 0);

    // Alert message push
    const res1 = await dispatchCrmInboxPush(
      {
        event_type: "crm_inbox_message",
        conversation_id: CONV_ID,
        message_id: MSG_ID,
        message_preview: "Gọi em số 0912345678 CCCD 001200012345 nhé",
        sent_at: "2026-12-15T04:00:00.000Z",
      },
      { repository, env, fetchImpl, apnsTransport, now: () => nowMs },
    );

    assert.deepEqual(res1, { enabled: true, attempted: 2, sent: 2, failed: 0, deactivated: 0 });
    assert.equal(oauthCalls, 1);
    assert.equal(fcmCalls.length, 1);
    assert.equal(fcmCalls[0].body.message.notification, undefined, "FCM payload MUST be data-only");
    assert.equal(fcmCalls[0].body.message.android.priority, "HIGH");
    assert.deepEqual(Object.keys(fcmCalls[0].body.message.data).sort(), [
      "can_quick_reply",
      "care_cycle_id",
      "channel_kind",
      "conversation_id",
      "conversation_unread_count",
      "event_type",
      "message_id",
      "message_preview",
      "sender_name",
      "sent_at",
      "server_host",
      "unread_count",
    ]);
    assert.equal(fcmCalls[0].body.message.data.can_quick_reply, "true");
    assert.equal(fcmCalls[0].body.message.data.unread_count, "3");
    assert.doesNotMatch(JSON.stringify(fcmCalls[0].body), /0912345678|001200012345/);

    assert.equal(apnsCalls.length, 1);
    assert.equal(apnsCalls[0].authority, "https://api.sandbox.push.apple.com");
    assert.equal(apnsCalls[0].headers["apns-push-type"], "alert");
    assert.equal(apnsCalls[0].headers["apns-priority"], "10");
    assert.equal(apnsCalls[0].headers["apns-topic"], "com.aistudio.minibi.hrpbia");
    assert.equal(apnsCalls[0].parsedBody.aps.category, "CRM_INBOX_REPLY");
    assert.equal(apnsCalls[0].parsedBody.aps.badge, 3);
    assert.equal(apnsCalls[0].parsedBody.aps["thread-id"], CONV_ID);
    assert.doesNotMatch(JSON.stringify(apnsCalls[0].parsedBody), /0912345678|001200012345/);

    // Silent sync push reuses cached OAuth token (oauthCalls stays 1) and uses APNs background headers
    const res2 = await dispatchCrmInboxPush(
      {
        event_type: "crm_inbox_sync",
        conversation_id: CONV_ID,
        actor_app_user_id: USER_ID,
      },
      { repository, env, fetchImpl, apnsTransport, now: () => nowMs + 60_000 },
    );
    assert.equal(res2.sent, 2);
    assert.equal(oauthCalls, 1, "OAuth2 access token must be cached in RAM");
    assert.equal(apnsCalls[1].headers["apns-push-type"], "background");
    assert.equal(apnsCalls[1].headers["apns-priority"], "5");
    assert.deepEqual(apnsCalls[1].parsedBody, {
      aps: { badge: 3, "content-available": 1 },
      event_type: "crm_inbox_sync",
      conversation_id: CONV_ID,
      unread_count: 3,
    });
  });

  it("4. Auto-deactivates dead tokens on FCM UNREGISTERED and APNs 410 / BadDeviceToken, but preserves DeviceTokenNotForTopic", async () => {
    clearPushSenderCachesForTest();
    const deadFcm = "fcm_dead_token_0123456789abcdefghijklmnopqrstuvwxyz01";
    const deadApns410 = "apns_dead_410_0123456789abcdefghijklmnopqrstuvwxyz01";
    const deadApnsBad = "apns_bad_dev_0123456789abcdefghijklmnopqrstuvwxyz01";
    const wrongTopicApns = "apns_wrong_topic_0123456789abcdefghijklmnopqrstuvwxyz";

    const { repository, deactivatedCalls } = makeMockRepo([
      {
        app_user_id: USER_ID,
        platform: "android_fcm",
        device_id: "android-dead-1",
        push_token: deadFcm,
        apns_environment: "production",
        unread_count: 1,
        conversation_unread_count: 1,
        can_quick_reply: false,
      },
      {
        app_user_id: USER_ID,
        platform: "ios_apns",
        device_id: "ios-dead-410-1",
        push_token: deadApns410,
        apns_environment: "production",
        unread_count: 1,
        conversation_unread_count: 1,
        can_quick_reply: false,
      },
      {
        app_user_id: USER_ID,
        platform: "ios_apns",
        device_id: "ios-dead-bad-1",
        push_token: deadApnsBad,
        apns_environment: "production",
        unread_count: 1,
        conversation_unread_count: 1,
        can_quick_reply: false,
      },
      {
        app_user_id: USER_ID,
        platform: "ios_apns",
        device_id: "ios-wrong-topic-1",
        push_token: wrongTopicApns,
        apns_environment: "production",
        unread_count: 1,
        conversation_unread_count: 1,
        can_quick_reply: false,
      },
    ]);

    const fetchImpl = async (url) => {
      if (String(url).includes("oauth2.googleapis.com")) {
        return new Response(JSON.stringify({ access_token: "ya29.tok", expires_in: 3600 }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          error: {
            code: 404,
            status: "NOT_FOUND",
            details: [{ errorCode: "UNREGISTERED" }],
          },
        }),
        { status: 404 },
      );
    };

    const apnsTransport = async (req) => {
      if (req.path.includes(deadApns410)) {
        return { status: 410, body: JSON.stringify({ reason: "Unregistered" }) };
      }
      if (req.path.includes(wrongTopicApns)) {
        return { status: 400, body: JSON.stringify({ reason: "DeviceTokenNotForTopic" }) };
      }
      return { status: 400, body: JSON.stringify({ reason: "BadDeviceToken" }) };
    };

    const res = await dispatchCrmInboxPush(
      { event_type: "crm_inbox_assigned", conversation_id: CONV_ID },
      { repository, env: makeBaseEnv(), fetchImpl, apnsTransport },
    );

    assert.equal(res.attempted, 4);
    assert.equal(res.sent, 0);
    assert.equal(res.failed, 4);
    assert.equal(res.deactivated, 3, "DeviceTokenNotForTopic must NOT deactivate valid user token");
    assert.equal(deactivatedCalls.length, 1);
    assert.deepEqual([...deactivatedCalls[0]].sort(), [deadApnsBad, deadApns410, deadFcm].sort());
  });

  it("5. Fails open cleanly when disabled, missing keys, or transport times out", async () => {
    clearPushSenderCachesForTest();
    let repoCalled = false;
    const { repository } = makeMockRepo([], {
      resolveCrmInboxPushTargets: async () => {
        repoCalled = true;
        throw new Error("boom");
      },
    });

    // Disabled flag -> zero DB or network calls
    const offRes = await dispatchCrmInboxPush(
      { event_type: "crm_inbox_message", conversation_id: CONV_ID },
      { repository, env: { PUSH_NOTIFICATIONS_ENABLED: "false" } },
    );
    assert.deepEqual(offRes, { enabled: false, attempted: 0, sent: 0, failed: 0, deactivated: 0 });
    assert.equal(repoCalled, false);

    // Enabled but no keys -> zero DB or network calls
    const noKeysRes = await dispatchCrmInboxPush(
      { event_type: "crm_inbox_message", conversation_id: CONV_ID },
      { repository, env: { PUSH_NOTIFICATIONS_ENABLED: "true" } },
    );
    assert.deepEqual(noKeysRes, { enabled: true, attempted: 0, sent: 0, failed: 0, deactivated: 0 });
    assert.equal(repoCalled, false);

    // Network timeout -> fail-open without throwing
    const { repository: timeoutRepo } = makeMockRepo([
      {
        app_user_id: USER_ID,
        platform: "ios_apns",
        device_id: "ios-slow-0001",
        push_token: "apns_slow_token_0123456789abcdefghijklmnopqrstuvwxyz0",
        apns_environment: "production",
        unread_count: 1,
        conversation_unread_count: 1,
        can_quick_reply: true,
      },
    ]);
    const timeoutRes = await dispatchCrmInboxPush(
      { event_type: "crm_inbox_message", conversation_id: CONV_ID },
      {
        repository: timeoutRepo,
        env: makeBaseEnv({ FCM_PROJECT_ID: "", FCM_CLIENT_EMAIL: "", FCM_PRIVATE_KEY_BASE64: "" }),
        apnsTransport: async () => {
          throw new Error("APNS_TIMEOUT");
        },
        timeoutMs: 60,
      },
    );
    assert.equal(timeoutRes.enabled, true);
    assert.equal(timeoutRes.attempted, 1);
    assert.equal(timeoutRes.failed, 1);
    assert.equal(timeoutRes.sent, 0);

    // defaultApnsHttp2Transport rejects cleanly without unhandled error/crash on refused port
    await assert.rejects(
      defaultApnsHttp2Transport({
        authority: "http://127.0.0.1:1",
        path: "/3/device/test_token",
        headers: {
          authorization: "bearer x",
          "apns-topic": DEFAULT_APNS_BUNDLE_ID,
          "apns-push-type": "alert",
          "apns-priority": "10",
        },
        body: "{}",
        timeoutMs: 300,
      }),
    );
  });

  it("6. Supports multi-app apnsTopic (Vieclam vn.hrp.jobs vs BI default), rich Android data, delivery callbacks, and dead-token cleanup", async () => {
    clearPushSenderCachesForTest();
    assert.equal(resolveVieclamApnsTopic({}), DEFAULT_VIECLAM_APNS_BUNDLE_ID);
    assert.equal(DEFAULT_VIECLAM_APNS_BUNDLE_ID, "vn.hrp.jobs");
    assert.equal(
      resolveVieclamApnsTopic({ APNS_VIECLAM_BUNDLE_ID: "vn.hrp.jobs.uat" }),
      "vn.hrp.jobs.uat",
    );

    const fcmPayloads = [];
    const apnsRequests = [];
    const outcomes = [];
    const deactivated = [];

    const fetchImpl = async (url, init) => {
      if (String(url).includes("oauth2.googleapis.com")) {
        return new Response(JSON.stringify({ access_token: "ya29.vlmb_tok", expires_in: 3600 }), {
          status: 200,
        });
      }
      const parsed = JSON.parse(String(init.body));
      fcmPayloads.push(parsed);
      if (parsed.message.token.includes("dead")) {
        return new Response(
          JSON.stringify({ error: { code: 404, status: "NOT_FOUND", details: [{ errorCode: "UNREGISTERED" }] } }),
          { status: 404 },
        );
      }
      return new Response(JSON.stringify({ name: "projects/hrp-bi-test-proj/messages/99" }), { status: 200 });
    };

    const apnsTransport = async (req) => {
      apnsRequests.push({ ...req, parsedBody: JSON.parse(req.body) });
      return { status: 200, body: "" };
    };

    const res = await dispatchGenericPushMessages(
      {
        androidMessages: [
          {
            token: "fcm_vlmb_ok_0123456789abcdefghijklmnopqrstuvwxyz01",
            data: {
              event_type: "worker_campaign_promo",
              channel_id: "vlmb_promo",
              title: "Tuyển gấp 200 công nhân Bắc Ninh",
              body: "Thu nhập 12 triệu, bao ăn ở",
              image_url: "https://hrpartner.vn/api/public/project-photos/11111111-1111-4111-8111-111111111111",
              deep_link_path: "/viec-lam/cong-nhan-bac-ninh-11111111-1111-4111-8111-111111111111",
              campaign_id: CONV_ID,
            },
          },
          {
            token: "fcm_vlmb_dead_0123456789abcdefghijklmnopqrstuvwxyz",
            data: {
              event_type: "worker_campaign_promo",
              channel_id: "vlmb_promo",
              title: "Dead device",
              body: "Should deactivate",
              deep_link_path: "/viec-lam",
              campaign_id: CONV_ID,
            },
          },
        ],
        iosMessages: [
          {
            token: "apns_vlmb_0123456789abcdefghijklmnopqrstuvwxyz0123",
            apnsEnvironment: "production",
            apnsTopic: resolveVieclamApnsTopic({}),
            body: {
              aps: { alert: { title: "Job Hot", body: "Thu nhập hấp dẫn" }, sound: "default" },
              deep_link_path: "/viec-lam",
              campaign_id: CONV_ID,
            },
          },
          {
            token: "apns_bi_default_0123456789abcdefghijklmnopqrstuvwx",
            apnsEnvironment: "production",
            body: {
              aps: { alert: { title: "BI Approval", body: "Keep default bundle" }, sound: "default" },
            },
          },
        ],
      },
      {
        env: makeBaseEnv(),
        fetchImpl,
        apnsTransport,
        deactivateTokens: async (tokens) => {
          deactivated.push(...tokens);
        },
        onDeliveryOutcome: (entry) => outcomes.push(entry),
      },
    );

    assert.deepEqual(res, { enabled: true, attempted: 4, sent: 3, failed: 1, deactivated: 1 });
    assert.equal(outcomes.length, 4);
    assert.deepEqual(deactivated, ["fcm_vlmb_dead_0123456789abcdefghijklmnopqrstuvwxyz"]);

    // Verify rich Android data fields preserved intact
    assert.equal(fcmPayloads[0].message.data.channel_id, "vlmb_promo");
    assert.equal(fcmPayloads[0].message.data.campaign_id, CONV_ID);
    assert.match(fcmPayloads[0].message.data.image_url, /^https:\/\/hrpartner\.vn\/api\/public\/project-photos\//);

    // Verify multi-app APNs topic separation: Vieclam uses vn.hrp.jobs, BI keeps com.aistudio.minibi.hrpbia
    const vlmbApns = apnsRequests.find((r) => r.path.includes("apns_vlmb_"));
    const biApns = apnsRequests.find((r) => r.path.includes("apns_bi_default_"));
    assert.equal(vlmbApns.headers["apns-topic"], "vn.hrp.jobs");
    assert.equal(biApns.headers["apns-topic"], "com.aistudio.minibi.hrpbia");
  });
});

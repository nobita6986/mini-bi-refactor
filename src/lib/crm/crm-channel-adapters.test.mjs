import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { DEFAULT_ORG_MAINTENANCE_STATE } from "../maintenance/contract.ts";
import {
  evaluateProxyMaintenance,
  resolveMaintenanceScopeForPath,
} from "../maintenance/maintenance-guard.ts";
import { resolvePortalProxyDecision } from "../portal/host.ts";
import {
  buildZnsTrackingId,
  isMockTransportAllowed,
  parseFacebookWebhookPayload,
  parseZaloOaWebhookPayload,
  refreshZaloOaToken,
  resolveFacebookMessagingWindow,
  resolveVerifiedWebhookTrackingRef,
  sendChannelMessage,
  signCrmTrackingRef,
  verifyCrmTrackingRef,
  verifyMetaWebhookChallenge,
  verifyMetaWebhookSignature,
  verifyZaloOaWebhookSignature,
} from "./crm-channel-adapters.ts";

test("crm-channel-adapters enforces server-only and avoids logging secrets", () => {
  const src = readFileSync(new URL("./crm-channel-adapters.ts", import.meta.url), "utf8");
  assert.match(src, /import "server-only";/);
  assert.doesNotMatch(src, /console\.(log|info|warn|error|debug)/);
});

test("verifyZaloOaWebhookSignature verifies sha256(appId+rawBody+timestamp+secretKey) with optional mac= prefix and rejects tampering", () => {
  const appId = "301928374650";
  const rawBody = JSON.stringify({ event_name: "user_send_text", app_id: appId });
  const timestamp = "1733790000123";
  const secretKey = "zalo_oa_secret_key_test_value";
  const expectedHex = createHash("sha256")
    .update(`${appId}${rawBody}${timestamp}${secretKey}`, "utf8")
    .digest("hex");

  assert.equal(
    verifyZaloOaWebhookSignature({ appId, rawBody, timestamp, signatureHeader: expectedHex, secretKey }),
    true,
  );
  assert.equal(
    verifyZaloOaWebhookSignature({
      appId,
      rawBody,
      timestamp,
      signatureHeader: `mac=${expectedHex}`,
      secretKey,
    }),
    true,
  );
  assert.equal(
    verifyZaloOaWebhookSignature({
      appId,
      rawBody,
      timestamp,
      signatureHeader: `  MAC=${expectedHex.toUpperCase()} `,
      secretKey,
    }),
    true,
  );

  // Tampering & missing fields fail closed
  assert.equal(
    verifyZaloOaWebhookSignature({
      appId,
      rawBody: `${rawBody} `,
      timestamp,
      signatureHeader: `mac=${expectedHex}`,
      secretKey,
    }),
    false,
  );
  assert.equal(
    verifyZaloOaWebhookSignature({
      appId,
      rawBody,
      timestamp: "1733790000124",
      signatureHeader: expectedHex,
      secretKey,
    }),
    false,
  );
  assert.equal(
    verifyZaloOaWebhookSignature({
      appId,
      rawBody,
      timestamp,
      signatureHeader: "mac=short",
      secretKey,
    }),
    false,
  );
  assert.equal(
    verifyZaloOaWebhookSignature({
      appId,
      rawBody,
      timestamp,
      signatureHeader: expectedHex,
      secretKey: "",
    }),
    false,
  );
  assert.equal(
    verifyZaloOaWebhookSignature({
      appId,
      rawBody,
      timestamp,
      signatureHeader: null,
      secretKey,
    }),
    false,
  );
});

test("parseZaloOaWebhookPayload parses all 8 supported Zalo OA events into canonical ParsedWebhookEvent", () => {
  const ts = "1733790000000";
  const expectedIso = new Date(1733790000000).toISOString();

  // 1. user_send_text
  assert.deepEqual(
    parseZaloOaWebhookPayload({
      app_id: "app_1",
      event_name: "user_send_text",
      timestamp: ts,
      sender: { id: "zuser_1" },
      recipient: { id: "oa_1" },
      message: { msg_id: "zmsg_1", text: "Em muốn hỏi việc KCN Bá Thiện" },
    }),
    [
      {
        channel_kind: "ZALO_OA",
        external_account_id: "oa_1",
        external_user_id: "zuser_1",
        sender_kind: "INBOUND_CUSTOMER",
        content_type: "TEXT",
        provider_msg_id: "zmsg_1",
        body_text: "Em muốn hỏi việc KCN Bá Thiện",
        attachment_meta: {},
        external_display_name: null,
        external_avatar_url: null,
        explicit_phone: null,
        tracking_ref: null,
        echo_app_id: null,
        event_at: expectedIso,
      },
    ],
  );

  // 2. user_send_image
  const [imgEvt] = parseZaloOaWebhookPayload({
    app_id: "app_1",
    event_name: "user_send_image",
    timestamp: ts,
    sender: { id: "zuser_1" },
    recipient: { id: "oa_1" },
    message: {
      msg_id: "zmsg_2",
      attachments: [
        {
          type: "image",
          payload: {
            url: "https://s120-ava-talk.zadn.vn/img.jpg",
            thumbnail: "https://s120-ava-talk.zadn.vn/thumb.jpg",
          },
        },
      ],
    },
  });
  assert.equal(imgEvt.content_type, "IMAGE");
  assert.equal(imgEvt.sender_kind, "INBOUND_CUSTOMER");
  assert.equal(imgEvt.attachment_meta.url, "https://s120-ava-talk.zadn.vn/img.jpg");

  // 3. user_send_file
  const [fileEvt] = parseZaloOaWebhookPayload({
    app_id: "app_1",
    event_name: "user_send_file",
    timestamp: ts,
    sender: { id: "zuser_1" },
    recipient: { id: "oa_1" },
    message: {
      msg_id: "zmsg_3",
      attachments: [
        {
          type: "file",
          payload: { url: "https://files.zalo.me/cv.pdf", name: "cv.pdf", size: "20480" },
        },
      ],
    },
  });
  assert.equal(fileEvt.content_type, "FILE");
  assert.equal(fileEvt.attachment_meta.name, "cv.pdf");

  // 4. user_send_sticker
  const [stickerEvt] = parseZaloOaWebhookPayload({
    app_id: "app_1",
    event_name: "user_send_sticker",
    timestamp: ts,
    sender: { id: "zuser_1" },
    recipient: { id: "oa_1" },
    message: {
      msg_id: "zmsg_4",
      attachments: [
        {
          type: "sticker",
          payload: { id: "stk_77", url: "https://zalo-api.zadn.vn/sticker.png" },
        },
      ],
    },
  });
  assert.equal(stickerEvt.content_type, "STICKER");
  assert.equal(stickerEvt.attachment_meta.sticker_id, "stk_77");

  // 5 & 6. oa_send_text & oa_send_image (sender is OA, recipient is user, echo_app_id set)
  const [oaText] = parseZaloOaWebhookPayload({
    app_id: "app_1",
    event_name: "oa_send_text",
    timestamp: ts,
    sender: { id: "oa_1" },
    recipient: { id: "zuser_1" },
    message: { msg_id: "zmsg_5", text: "Chào bạn!" },
  });
  assert.equal(oaText.external_account_id, "oa_1");
  assert.equal(oaText.external_user_id, "zuser_1");
  assert.equal(oaText.sender_kind, "OUTBOUND_BOT");
  assert.equal(oaText.content_type, "TEXT");
  assert.equal(oaText.echo_app_id, "app_1");

  const [oaImg] = parseZaloOaWebhookPayload({
    app_id: "app_1",
    event_name: "oa_send_image",
    timestamp: ts,
    sender: { id: "oa_1" },
    recipient: { id: "zuser_1" },
    message: {
      msg_id: "zmsg_6",
      attachments: [{ type: "image", payload: { url: "https://cdn.example.com/banner.png" } }],
    },
  });
  assert.equal(oaImg.sender_kind, "OUTBOUND_BOT");
  assert.equal(oaImg.content_type, "IMAGE");
  assert.equal(oaImg.echo_app_id, "app_1");

  // 7. user_submit_info (numeric 84... phone normalized to 0...)
  const [submitEvt] = parseZaloOaWebhookPayload({
    app_id: "app_1",
    event_name: "user_submit_info",
    timestamp: ts,
    sender: { id: "zuser_1" },
    recipient: { id: "oa_1" },
    info: { name: "Nguyễn Văn An", phone: 84912345678, city: "Vĩnh Phúc" },
  });
  assert.equal(submitEvt.sender_kind, "INBOUND_CUSTOMER");
  assert.equal(submitEvt.content_type, "POSTBACK");
  assert.equal(submitEvt.external_display_name, "Nguyễn Văn An");
  assert.equal(submitEvt.explicit_phone, "0912345678");
  assert.equal(submitEvt.attachment_meta.event_name, "user_submit_info");

  // 8. follow (follower.id + oa_id + SYSTEM_EVENT)
  const [followEvt] = parseZaloOaWebhookPayload({
    app_id: "app_1",
    oa_id: "oa_1",
    event_name: "follow",
    timestamp: ts,
    source: "qr_code",
    tracking_id: "cycle_11111111-1111-4111-8111-111111111111",
    follower: { id: "zuser_9" },
  });
  assert.equal(followEvt.external_account_id, "oa_1");
  assert.equal(followEvt.external_user_id, "zuser_9");
  assert.equal(followEvt.sender_kind, "SYSTEM_EVENT");
  assert.equal(followEvt.content_type, "POSTBACK");
  assert.equal(followEvt.tracking_ref, "cycle_11111111-1111-4111-8111-111111111111");
  assert.equal(followEvt.attachment_meta.source, "qr_code");

  // Unknown event ignored cleanly
  assert.deepEqual(
    parseZaloOaWebhookPayload({ event_name: "unfollow", oa_id: "oa_1", follower: { id: "zuser_9" } }),
    [],
  );
});

test("verifyMetaWebhookChallenge and verifyMetaWebhookSignature validate Meta webhook handshake and HMAC-SHA256 signatures", () => {
  assert.deepEqual(
    verifyMetaWebhookChallenge({
      mode: "subscribe",
      verifyToken: "hrp_meta_verify_token_123",
      challenge: "987654321",
      expectedVerifyToken: "hrp_meta_verify_token_123",
    }),
    { ok: true, challenge: "987654321" },
  );

  assert.deepEqual(
    verifyMetaWebhookChallenge({
      mode: "unsubscribe",
      verifyToken: "hrp_meta_verify_token_123",
      challenge: "987654321",
      expectedVerifyToken: "hrp_meta_verify_token_123",
    }),
    { ok: false },
  );
  assert.deepEqual(
    verifyMetaWebhookChallenge({
      mode: "subscribe",
      verifyToken: "wrong_token",
      challenge: "987654321",
      expectedVerifyToken: "hrp_meta_verify_token_123",
    }),
    { ok: false },
  );
  assert.deepEqual(
    verifyMetaWebhookChallenge({
      mode: "subscribe",
      verifyToken: "",
      challenge: "987654321",
      expectedVerifyToken: "",
    }),
    { ok: false },
  );

  const rawBody = JSON.stringify({ object: "page", entry: [{ id: "page_1", messaging: [] }] });
  const appSecret = "meta_app_secret_xyz";
  const expectedSig = `sha256=${createHmac("sha256", appSecret).update(rawBody, "utf8").digest("hex")}`;

  assert.equal(
    verifyMetaWebhookSignature({ rawBody, signatureHeader: expectedSig, appSecret }),
    true,
  );
  assert.equal(
    verifyMetaWebhookSignature({ rawBody, signatureHeader: expectedSig.toUpperCase(), appSecret }),
    true,
  );
  assert.equal(
    verifyMetaWebhookSignature({
      rawBody,
      signatureHeader: expectedSig.replace(/^sha256=/, ""),
      appSecret,
    }),
    false,
  );
  assert.equal(
    verifyMetaWebhookSignature({ rawBody: `${rawBody}!`, signatureHeader: expectedSig, appSecret }),
    false,
  );
  assert.equal(
    verifyMetaWebhookSignature({ rawBody, signatureHeader: expectedSig, appSecret: "" }),
    false,
  );
});

test("parseFacebookWebhookPayload parses inbound text, image, file, sticker, echo with app_id, and postback with referral/payload", () => {
  const events = parseFacebookWebhookPayload({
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
            message: { mid: "m_text", text: "Còn tuyển công nhân không ạ?" },
          },
          {
            sender: { id: "psid_1" },
            recipient: { id: "page_999" },
            timestamp: 1733790002000,
            message: {
              mid: "m_img",
              attachments: [{ type: "image", payload: { url: "https://scontent.fbcdn.net/a.jpg" } }],
            },
          },
          {
            sender: { id: "psid_1" },
            recipient: { id: "page_999" },
            timestamp: 1733790003000,
            message: {
              mid: "m_file",
              attachments: [{ type: "file", payload: { url: "https://cdn.fbsbx.com/doc.pdf" } }],
            },
          },
          {
            sender: { id: "psid_1" },
            recipient: { id: "page_999" },
            timestamp: 1733790004000,
            message: {
              mid: "m_sticker",
              sticker_id: 369239263222822,
              attachments: [
                {
                  type: "image",
                  payload: {
                    url: "https://scontent.fbcdn.net/thumbsup.png",
                    sticker_id: 369239263222822,
                  },
                },
              ],
            },
          },
          {
            sender: { id: "page_999" },
            recipient: { id: "psid_1" },
            timestamp: 1733790005000,
            message: {
              mid: "m_echo",
              text: "Chào bạn, bên mình đang tuyển nhé",
              is_echo: true,
              app_id: 1517776481860111,
            },
          },
          {
            sender: { id: "psid_2" },
            recipient: { id: "page_999" },
            timestamp: 1733790006000,
            postback: {
              mid: "m_pb_1",
              title: "Nhận lịch phỏng vấn",
              payload: "APPLY_JOB_42",
              referral: { ref: "cycle_22222222-2222-4222-8222-222222222222", source: "SHORTLINK" },
            },
          },
          {
            sender: { id: "psid_3" },
            recipient: { id: "page_999" },
            timestamp: 1733790007000,
            postback: {
              mid: "m_pb_2",
              title: "Bắt đầu",
              payload: "GET_STARTED_CAMPAIGN_A",
            },
          },
          // Delivery receipt must be ignored
          {
            sender: { id: "psid_1" },
            recipient: { id: "page_999" },
            delivery: { mids: ["m_echo"], watermark: 1733790005500 },
          },
        ],
      },
    ],
  });

  assert.equal(events.length, 7);

  assert.equal(events[0].channel_kind, "FACEBOOK_PAGE");
  assert.equal(events[0].external_account_id, "page_999");
  assert.equal(events[0].external_user_id, "psid_1");
  assert.equal(events[0].sender_kind, "INBOUND_CUSTOMER");
  assert.equal(events[0].content_type, "TEXT");
  assert.equal(events[0].provider_msg_id, "m_text");

  assert.equal(events[1].content_type, "IMAGE");
  assert.equal(events[2].content_type, "FILE");
  assert.equal(events[3].content_type, "STICKER");
  assert.equal(events[3].attachment_meta.sticker_id, "369239263222822");

  // Echo uses recipient.id as customer PSID and preserves app_id as string
  assert.equal(events[4].sender_kind, "OUTBOUND_BOT");
  assert.equal(events[4].external_user_id, "psid_1");
  assert.equal(events[4].echo_app_id, "1517776481860111");

  // Postback prefers referral.ref over postback.payload, and falls back to postback.payload
  assert.equal(events[5].content_type, "POSTBACK");
  assert.equal(events[5].tracking_ref, "cycle_22222222-2222-4222-8222-222222222222");
  assert.equal(events[5].attachment_meta.payload, "APPLY_JOB_42");

  assert.equal(events[6].content_type, "POSTBACK");
  assert.equal(events[6].tracking_ref, "GET_STARTED_CAMPAIGN_A");
});

test("isMockTransportAllowed fails closed in production and only enables when explicitly true outside production", () => {
  assert.equal(isMockTransportAllowed({ CRM_CHANNEL_MOCK_TRANSPORT: "true" }), true);
  assert.equal(
    isMockTransportAllowed({ CRM_CHANNEL_MOCK_TRANSPORT: "true", VERCEL_ENV: "preview" }),
    true,
  );
  assert.equal(
    isMockTransportAllowed({ CRM_CHANNEL_MOCK_TRANSPORT: "true", VERCEL_ENV: "development" }),
    true,
  );
  // Fail-closed in production (both VERCEL_ENV and NODE_ENV — SEC-33)!
  assert.equal(
    isMockTransportAllowed({ CRM_CHANNEL_MOCK_TRANSPORT: "true", VERCEL_ENV: "production" }),
    false,
  );
  assert.equal(
    isMockTransportAllowed({ CRM_CHANNEL_MOCK_TRANSPORT: "true", NODE_ENV: "production" }),
    false,
  );
  assert.equal(
    isMockTransportAllowed({
      CRM_CHANNEL_MOCK_TRANSPORT: "true",
      NODE_ENV: "production",
      VERCEL_ENV: "development",
    }),
    false,
  );
  assert.equal(isMockTransportAllowed({ CRM_CHANNEL_MOCK_TRANSPORT: "false" }), false);
  assert.equal(isMockTransportAllowed({}), false);
});

test("sendChannelMessage handles Zalo CS, Zalo ZNS, and Facebook RESPONSE vs HUMAN_AGENT across real HTTP and mock transport", async () => {
  const now = new Date("2026-12-10T12:00:00.000Z");
  const within24h = new Date(now.getTime() - 6 * 60 * 60 * 1000).toISOString();
  const between24hAnd7d = new Date(now.getTime() - 48 * 60 * 60 * 1000).toISOString();
  const over7d = new Date(now.getTime() - 8 * 24 * 60 * 60 * 1000).toISOString();

  // Facebook window resolution
  assert.deepEqual(resolveFacebookMessagingWindow(within24h, now), {
    allowed: true,
    messaging_type: "RESPONSE",
  });
  assert.deepEqual(resolveFacebookMessagingWindow(between24hAnd7d, now), {
    allowed: true,
    messaging_type: "MESSAGE_TAG",
    tag: "HUMAN_AGENT",
  });
  assert.deepEqual(resolveFacebookMessagingWindow(over7d, now), {
    allowed: false,
    error_code: "CHANNEL_WINDOW_EXPIRED",
  });
  assert.deepEqual(resolveFacebookMessagingWindow(null, now), {
    allowed: false,
    error_code: "CHANNEL_WINDOW_EXPIRED",
  });

  // ZNS tracking id builder
  assert.equal(buildZnsTrackingId({ careCycleId: "abc-123" }), "cycle_abc-123");
  assert.equal(buildZnsTrackingId({ contactId: "def-456" }), "contact_def-456");
  assert.equal(buildZnsTrackingId({ trackingId: "cycle_explicit" }), "cycle_explicit");

  // 1. Real HTTP paths with injected fetchImpl
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).includes("openapi.zalo.me/v3.0/oa/message/cs")) {
      return new Response(JSON.stringify({ error: 0, message: "Success", data: { message_id: "zcs_100" } }), {
        status: 200,
      });
    }
    if (String(url).includes("business.openapi.zalo.me/message/template")) {
      return new Response(JSON.stringify({ error: 0, message: "Success", data: { msg_id: "zns_200" } }), {
        status: 200,
      });
    }
    if (String(url).includes("graph.facebook.com/v21.0/page_999/messages")) {
      return new Response(JSON.stringify({ recipient_id: "psid_1", message_id: "fb_300" }), {
        status: 200,
      });
    }
    return new Response(JSON.stringify({ error: "unexpected" }), { status: 500 });
  };

  const realEnv = { CRM_CHANNEL_MOCK_TRANSPORT: "false" };

  // Zalo CS
  const zaloCsRes = await sendChannelMessage({
    channel_kind: "ZALO_OA",
    accessToken: "zalo_at_secret",
    externalUserId: "zuser_1",
    text: "Lịch phỏng vấn ngày mai 8h",
    lastInboundAt: within24h,
    now,
    env: realEnv,
    fetchImpl: fakeFetch,
  });
  assert.deepEqual(zaloCsRes, { ok: true, provider_msg_id: "zcs_100", mocked: false });
  assert.equal(calls[0].url, "https://openapi.zalo.me/v3.0/oa/message/cs");
  assert.equal(calls[0].init.headers.access_token, "zalo_at_secret");
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    recipient: { user_id: "zuser_1" },
    message: { text: "Lịch phỏng vấn ngày mai 8h" },
  });

  // Zalo ZNS Invite
  const zaloZnsRes = await sendChannelMessage({
    channel_kind: "ZALO_OA",
    mode: "ZNS",
    accessToken: "zalo_at_secret",
    phone: "0912 345 678",
    templateId: "tpl_interview_01",
    templateData: { customer_name: "Nguyễn Văn An", job_name: "KCN Bá Thiện" },
    careCycleId: "11111111-1111-4111-8111-111111111111",
    env: realEnv,
    fetchImpl: fakeFetch,
  });
  assert.deepEqual(zaloZnsRes, {
    ok: true,
    provider_msg_id: "zns_200",
    mocked: false,
    tracking_id: "cycle_11111111-1111-4111-8111-111111111111",
  });
  assert.equal(calls[1].url, "https://business.openapi.zalo.me/message/template");
  assert.deepEqual(JSON.parse(calls[1].init.body), {
    phone: "84912345678",
    template_id: "tpl_interview_01",
    template_data: { customer_name: "Nguyễn Văn An", job_name: "KCN Bá Thiện" },
    tracking_id: "cycle_11111111-1111-4111-8111-111111111111",
  });

  // Facebook inside 24h -> RESPONSE
  const fbRespRes = await sendChannelMessage({
    channel_kind: "FACEBOOK_PAGE",
    pageId: "page_999",
    accessToken: "fb_page_secret",
    externalUserId: "psid_1",
    text: "Mời bạn đi phỏng vấn",
    lastInboundAt: within24h,
    now,
    env: realEnv,
    fetchImpl: fakeFetch,
  });
  assert.deepEqual(fbRespRes, {
    ok: true,
    provider_msg_id: "fb_300",
    mocked: false,
    messaging_type: "RESPONSE",
  });
  assert.equal(calls[2].url, "https://graph.facebook.com/v21.0/page_999/messages");
  assert.equal(calls[2].init.headers.Authorization, "Bearer fb_page_secret");
  assert.deepEqual(JSON.parse(calls[2].init.body), {
    recipient: { id: "psid_1" },
    messaging_type: "RESPONSE",
    message: { text: "Mời bạn đi phỏng vấn" },
  });

  // Facebook outside 24h and inside 7d -> automatic MESSAGE_TAG + HUMAN_AGENT
  const fbTagRes = await sendChannelMessage({
    channel_kind: "FACEBOOK_PAGE",
    pageId: "page_999",
    accessToken: "fb_page_secret",
    externalUserId: "psid_1",
    text: "Nhắc lịch phỏng vấn",
    lastInboundAt: between24hAnd7d,
    now,
    env: realEnv,
    fetchImpl: fakeFetch,
  });
  assert.deepEqual(fbTagRes, {
    ok: true,
    provider_msg_id: "fb_300",
    mocked: false,
    messaging_type: "MESSAGE_TAG",
    tag: "HUMAN_AGENT",
  });
  assert.deepEqual(JSON.parse(calls[3].init.body), {
    recipient: { id: "psid_1" },
    messaging_type: "MESSAGE_TAG",
    tag: "HUMAN_AGENT",
    message: { text: "Nhắc lịch phỏng vấn" },
  });

  // Facebook outside 7d -> fails closed without HTTP call
  const fbExpiredRes = await sendChannelMessage({
    channel_kind: "FACEBOOK_PAGE",
    pageId: "page_999",
    accessToken: "fb_page_secret",
    externalUserId: "psid_1",
    text: "Too late",
    lastInboundAt: over7d,
    now,
    env: realEnv,
    fetchImpl: fakeFetch,
  });
  assert.equal(fbExpiredRes.ok, false);
  assert.equal(fbExpiredRes.error_code, "CHANNEL_WINDOW_EXPIRED");
  assert.equal(calls.length, 4);

  // 2. Mock transport returns deterministic mock_* id without calling fetch
  let mockFetchCalled = false;
  const neverFetch = async () => {
    mockFetchCalled = true;
    throw new Error("should not call external HTTP in mock mode");
  };
  const mockEnv = { CRM_CHANNEL_MOCK_TRANSPORT: "true", VERCEL_ENV: "preview" };
  const mockRes1 = await sendChannelMessage({
    channel_kind: "FACEBOOK_PAGE",
    pageId: "page_999",
    accessToken: "unused_in_mock",
    externalUserId: "psid_1",
    text: "Hello mock",
    lastInboundAt: between24hAnd7d,
    now,
    env: mockEnv,
    fetchImpl: neverFetch,
  });
  const mockRes2 = await sendChannelMessage({
    channel_kind: "FACEBOOK_PAGE",
    pageId: "page_999",
    accessToken: "unused_in_mock",
    externalUserId: "psid_1",
    text: "Hello mock",
    lastInboundAt: between24hAnd7d,
    now,
    env: mockEnv,
    fetchImpl: neverFetch,
  });
  assert.equal(mockFetchCalled, false);
  assert.equal(mockRes1.ok, true);
  assert.equal(mockRes1.mocked, true);
  assert.match(mockRes1.provider_msg_id, /^mock_fb_[0-9a-f]{16}$/);
  assert.equal(mockRes1.provider_msg_id, mockRes2.provider_msg_id);
  assert.equal(mockRes1.messaging_type, "MESSAGE_TAG");
  assert.equal(mockRes1.tag, "HUMAN_AGENT");

  // 3. Production fails closed on mock transport flag (does not return mocked: true)
  const prodRes = await sendChannelMessage({
    channel_kind: "ZALO_OA",
    accessToken: "zalo_at_secret",
    externalUserId: "zuser_1",
    text: "Prod must hit real HTTP",
    env: { CRM_CHANNEL_MOCK_TRANSPORT: "true", VERCEL_ENV: "production" },
    fetchImpl: async () =>
      new Response(JSON.stringify({ error: -213, message: "User not following OA" }), {
        status: 200,
      }),
  });
  assert.equal(prodRes.ok, false);
  assert.equal(prodRes.mocked, false);
  assert.equal(prodRes.error_code, "ZALO_CS_SEND_FAILED");
  assert.equal(prodRes.provider_error_code, -213);

  // 4. Invalid ZNS phone fails before HTTP call
  const badPhoneRes = await sendChannelMessage({
    channel_kind: "ZALO_OA",
    mode: "ZNS",
    accessToken: "zalo_at_secret",
    phone: "12345",
    templateId: "tpl_1",
    templateData: {},
    contactId: "11111111-1111-4111-8111-111111111111",
    env: mockEnv,
    fetchImpl: neverFetch,
  });
  assert.equal(badPhoneRes.ok, false);
  assert.equal(badPhoneRes.error_code, "INVALID_PHONE");
});

test("refreshZaloOaToken refreshes token via Zalo OAuth v4 form POST and supports mock transport", async () => {
  const captured = [];
  const fakeFetch = async (url, init) => {
    captured.push({ url: String(url), init });
    return new Response(
      JSON.stringify({
        access_token: "new_zalo_access_token",
        refresh_token: "new_zalo_refresh_token",
        expires_in: "90000",
      }),
      { status: 200 },
    );
  };

  const realResult = await refreshZaloOaToken({
    appId: "app_123",
    secretKey: "zalo_secret_456",
    refreshToken: "old_refresh_token",
    env: { CRM_CHANNEL_MOCK_TRANSPORT: "false" },
    fetchImpl: fakeFetch,
  });
  assert.deepEqual(realResult, {
    ok: true,
    access_token: "new_zalo_access_token",
    refresh_token: "new_zalo_refresh_token",
    expires_in_seconds: 90000,
    refresh_expires_in_seconds: 7776000,
    error: null,
    mocked: false,
  });
  assert.equal(captured[0].url, "https://oauth.zaloapp.com/v4/oa/access_token");
  assert.equal(captured[0].init.headers["Content-Type"], "application/x-www-form-urlencoded");
  assert.equal(captured[0].init.headers.secret_key, "zalo_secret_456");
  const form = new URLSearchParams(captured[0].init.body);
  assert.equal(form.get("app_id"), "app_123");
  assert.equal(form.get("refresh_token"), "old_refresh_token");
  assert.equal(form.get("grant_type"), "refresh_token");

  // Error response from Zalo OAuth fails cleanly without leaking secretKey
  const errResult = await refreshZaloOaToken({
    appId: "app_123",
    secretKey: "zalo_secret_456",
    refreshToken: "expired_rt",
    env: { CRM_CHANNEL_MOCK_TRANSPORT: "false" },
    fetchImpl: async () =>
      new Response(JSON.stringify({ error: -14014, error_name: "Invalid refresh token" }), {
        status: 200,
      }),
  });
  assert.equal(errResult.ok, false);
  assert.equal(errResult.error, "Invalid refresh token");
  assert.doesNotMatch(errResult.error, /zalo_secret_456/);

  // Mock transport succeeds deterministically without network
  let fetchCalled = false;
  const mockResult = await refreshZaloOaToken({
    appId: "app_123",
    secretKey: "zalo_secret_456",
    refreshToken: "old_refresh_token",
    env: { CRM_CHANNEL_MOCK_TRANSPORT: "true", VERCEL_ENV: "development" },
    fetchImpl: async () => {
      fetchCalled = true;
      throw new Error("should not call fetch");
    },
  });
  assert.equal(fetchCalled, false);
  assert.equal(mockResult.ok, true);
  assert.equal(mockResult.mocked, true);
  assert.match(mockResult.access_token, /^mock_zalo_[0-9a-f]{16}_at$/);
  assert.match(mockResult.refresh_token, /^mock_zalo_[0-9a-f]{16}_rt$/);
  assert.equal(mockResult.expires_in_seconds, 90000);
});

test("maintenance guard and portal host keep /api/webhooks/zalo-oa and /api/webhooks/facebook unblocked on BI host even during maintenance mode", () => {
  const fullMaintenance = {
    ...DEFAULT_ORG_MAINTENANCE_STATE,
    biEnabled: true,
    portalEnabled: true,
    biMessage: "Đang bảo trì BI",
    portalMessage: "Đang bảo trì Portal",
  };

  for (const webhookPath of ["/api/webhooks/zalo-oa", "/api/webhooks/facebook"]) {
    assert.equal(resolveMaintenanceScopeForPath(webhookPath, "bi"), null);
    assert.equal(
      evaluateProxyMaintenance({
        pathname: webhookPath,
        hostRole: "bi",
        maintenance: fullMaintenance,
      }),
      null,
      `${webhookPath} must never be blocked by maintenance mode on BI host`,
    );

    assert.deepEqual(
      resolvePortalProxyDecision({
        host: "bi.hrpartner.vn",
        path: webhookPath,
        method: "POST",
        preview: undefined,
      }),
      { kind: "staff" },
    );

    assert.equal(
      resolvePortalProxyDecision({
        host: "hrpartner.vn",
        path: webhookPath,
        method: "POST",
        preview: undefined,
      }).kind,
      "deny",
    );
  }

  // Meta GET verification handshake also passes through on BI host
  assert.deepEqual(
    resolvePortalProxyDecision({
      host: "bi.hrpartner.vn",
      path: "/api/webhooks/facebook",
      method: "GET",
      preview: undefined,
    }),
    { kind: "staff" },
  );

  // Sanity contrast: internal /api/crm routes remain covered by BI maintenance
  assert.equal(resolveMaintenanceScopeForPath("/api/crm/inbox", "bi"), "bi");
});

test("SEC-12 & SEC-31: fallback provider_msg_id determinism, Facebook pageId path-traversal rejection, and HMAC-signed tracking_ref verification", async () => {
  // 1. Deterministic SHA-256 fallback provider_msg_id when provider omits msg_id/mid/event_id
  const zaloNoIdPayload = {
    app_id: "app_1",
    event_name: "user_send_text",
    timestamp: "1733790000000",
    sender: { id: "zuser_1" },
    recipient: { id: "oa_1" },
    message: { text: "Không có msg_id" },
  };
  const [z1] = parseZaloOaWebhookPayload(zaloNoIdPayload);
  const [z2] = parseZaloOaWebhookPayload(zaloNoIdPayload);
  assert.match(z1.provider_msg_id, /^fallback_[0-9a-f]{32}$/);
  assert.equal(z1.provider_msg_id, z2.provider_msg_id);

  const fbNoIdPayload = {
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
            message: { text: "Không có mid" },
          },
        ],
      },
    ],
  };
  const [f1] = parseFacebookWebhookPayload(fbNoIdPayload);
  const [f2] = parseFacebookWebhookPayload(fbNoIdPayload);
  assert.match(f1.provider_msg_id, /^fallback_[0-9a-f]{32}$/);
  assert.equal(f1.provider_msg_id, f2.provider_msg_id);

  // 2. Facebook pageId rejects dots / path traversal
  for (const badPageId of [".", "..", "../me", "page.999", "page/123"]) {
    let called = false;
    const res = await sendChannelMessage({
      channel_kind: "FACEBOOK_PAGE",
      pageId: badPageId,
      accessToken: "fb_tok",
      externalUserId: "psid_1",
      text: "Hello",
      env: { CRM_CHANNEL_MOCK_TRANSPORT: "false" },
      fetchImpl: async () => {
        called = true;
        return new Response("{}", { status: 200 });
      },
    });
    assert.equal(res.ok, false, `badPageId=${badPageId}`);
    assert.equal(res.error_code, "INVALID_MESSAGE_INPUT");
    assert.equal(called, false);
  }
  assert.deepEqual(
    parseFacebookWebhookPayload({
      object: "page",
      entry: [
        {
          id: "..",
          time: 1733790000000,
          messaging: [
            {
              sender: { id: "psid_1" },
              recipient: { id: ".." },
              timestamp: 1733790001000,
              message: { mid: "m1", text: "hi" },
            },
          ],
        },
      ],
    }),
    [],
  );

  // 3. HMAC-signed tracking_ref with TTL + stripping unsigned privileged refs
  const issuedAt = new Date("2026-12-14T10:00:00.000Z");
  const secret = "tracking-ref-hmac-secret-test";
  const rawCycleRef = "cycle_11111111-1111-4111-8111-111111111111";
  const signed = signCrmTrackingRef({
    ref: rawCycleRef,
    secret,
    issuedAt,
    ttlSeconds: 3600,
  });
  assert.ok(signed);
  assert.deepEqual(
    verifyCrmTrackingRef({ token: signed, secret, now: new Date("2026-12-14T10:30:00.000Z") }),
    { ok: true, ref: rawCycleRef, expiresAt: "2026-12-14T11:00:00.000Z" },
  );
  assert.deepEqual(
    verifyCrmTrackingRef({ token: signed, secret, now: new Date("2026-12-14T11:00:05.000Z") }),
    { ok: false, reason: "EXPIRED" },
  );
  assert.deepEqual(
    verifyCrmTrackingRef({
      token: `${signed.slice(0, -1)}${signed.endsWith("a") ? "b" : "a"}`,
      secret,
      now: issuedAt,
    }),
    { ok: false, reason: "INVALID_SIGNATURE" },
  );
  // Webhook helper: valid signed ref unwraps; unsigned privileged ref stripped; benign label kept
  assert.equal(
    resolveVerifiedWebhookTrackingRef(signed, {
      env: { CRM_TRACKING_REF_SECRET: secret },
      now: new Date("2026-12-14T10:30:00.000Z"),
    }),
    rawCycleRef,
  );
  assert.equal(
    resolveVerifiedWebhookTrackingRef(rawCycleRef, {
      env: { CRM_TRACKING_REF_SECRET: secret },
      now: issuedAt,
    }),
    null,
  );
  assert.equal(
    resolveVerifiedWebhookTrackingRef("contact_22222222-2222-4222-8222-222222222222", {
      env: {},
      now: issuedAt,
    }),
    null,
  );
  assert.equal(
    resolveVerifiedWebhookTrackingRef("GET_STARTED_CAMPAIGN_A", {
      env: { CRM_TRACKING_REF_SECRET: secret },
      now: issuedAt,
    }),
    "GET_STARTED_CAMPAIGN_A",
  );
});

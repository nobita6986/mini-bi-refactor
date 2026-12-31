import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { describe, it } from "node:test";

import { clearPushSenderCachesForTest } from "../push/push-sender.ts";
import {
  handleAdminCancelCampaign,
  handleAdminCreateCampaign,
  handleAdminEstimateAudience,
  handleAdminListCampaigns,
  handleAdminPublishCampaign,
  handleAdminTestSendCampaign,
  handleDeletePublicPushDevice,
  handleGetPublicNotifications,
  handleGetWorkerNotifications,
  handlePostTrackNotificationOpen,
  handlePostWorkerNotificationRead,
  handlePostWorkerNotificationsReadAll,
  handlePutPublicPushDevice,
} from "./api.ts";
import {
  isValidWorkerDeepLinkPath,
  isVietnamQuietHours,
  nextVietnamPromoSendTimeIso,
  parseCreateCampaignBody,
  parseUpsertWorkerPushDeviceBody,
} from "./contract.ts";
import {
  dispatchCampaignDeliveries,
  processDueScheduledCampaigns,
} from "./dispatcher.ts";
import {
  notifyJobApplicationUpdate,
  notifyPayslipPaid,
  notifyPayslipPublished,
  notifySalaryAdvanceUpdate,
  notifyWorkdayCheckOpened,
  notifyWorkdayDisputeReply,
  notifyWorkerComplaintReply,
  notifyWorkerReferralMilestone,
} from "./push-bridge.ts";

const { privateKey: rsaPrivKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
const { privateKey: ecPrivKey } = generateKeyPairSync("ec", {
  namedCurve: "prime256v1",
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});

const CAMPAIGN_ID = "11111111-1111-4111-8111-111111111111";
const NOTIF_ID = "22222222-2222-4222-8222-222222222222";
const AUTH_SUB = "33333333-3333-4333-8333-333333333333";
const APP_UID = "44444444-4444-4444-8444-444444444444";
const WORKER_ACCT_ID = "55555555-5555-4555-8555-555555555555";
const WORKER_ID = "66666666-6666-4666-8666-666666666666";
const COMPLAINT_ID = "77777777-7777-4777-8777-777777777777";
const REF_ID = "88888888-8888-4888-8888-888888888888";

function makePushEnv(overrides = {}) {
  return {
    PUSH_NOTIFICATIONS_ENABLED: "true",
    PUBLIC_JOBS_CANONICAL_HOST: "hrpartner.vn",
    FCM_PROJECT_ID: "hrp-vlmb-proj",
    FCM_CLIENT_EMAIL: "bot@hrp-vlmb-proj.iam.gserviceaccount.com",
    FCM_PRIVATE_KEY_BASE64: Buffer.from(rsaPrivKey, "utf8").toString("base64"),
    APNS_TEAM_ID: "TEAM123456",
    APNS_KEY_ID: "KEY1234567",
    APNS_BUNDLE_ID: "com.aistudio.minibi.hrpbia",
    APNS_VIECLAM_BUNDLE_ID: "vn.hrp.jobs",
    APNS_PRIVATE_KEY_BASE64: Buffer.from(ecPrivKey, "utf8").toString("base64"),
    ...overrides,
  };
}

function makeStaffSession() {
  return async () => ({
    actor: {
      ok: true,
      actor: {
        auth_subject: AUTH_SUB,
        app_user_id: APP_UID,
        enabled: true,
        display_name: "Admin Recruiter",
      },
    },
  });
}

function makeWorkerSession() {
  return async () => ({
    actor: {
      ok: true,
      actor: {
        auth_subject: AUTH_SUB,
        app_user_id: APP_UID,
        enabled: true,
        display_name: "Nguyễn Văn Công Nhân",
        worker_account: {
          worker_account_id: WORKER_ACCT_ID,
          cccd_masked: "0012****2345",
          cccd_last4: "2345",
          account_state: "ACTIVE",
          activated_at: "2026-12-01T00:00:00.000Z",
          must_change_password: false,
          verified_episode_count: 1,
        },
      },
    },
  });
}

function sampleCampaign(overrides = {}) {
  return {
    campaign_id: CAMPAIGN_ID,
    title: "Tuyển gấp 200 công nhân Bắc Ninh",
    body: "Thu nhập 10 - 13 triệu/tháng, đi làm ngay, hỗ trợ xe đưa đón",
    category: "HOT_JOB",
    image_url: "/api/public/project-photos/99999999-9999-4999-8999-999999999999",
    cta_label: "Xem việc ngay",
    deep_link_path: "/viec-lam/cong-nhan-dien-tu-11111111-1111-4111-8111-111111111111",
    linked_post_id: null,
    linked_post_customer_name: null,
    linked_post_slug: null,
    target_audience: { segment: "ALL" },
    status: "DRAFT",
    scheduled_at: null,
    sent_at: null,
    expires_at: null,
    target_count: 0,
    sent_count: 0,
    failed_count: 0,
    open_count: 0,
    apply_count: 0,
    ctr_percent: 0,
    idempotency_key: "campaign-idem-0001",
    created_by_app_user_id: APP_UID,
    created_by_display_name: "Admin Recruiter",
    last_error: null,
    version: 1,
    created_at: "2026-12-30T03:00:00.000Z",
    updated_at: "2026-12-30T03:00:00.000Z",
    ...overrides,
  };
}

describe("Worker App Notifications V2 — Contract, API, Dispatcher & 7 Triggers", () => {
  it("1. Enforces strict Section A3 deep-link allowlist and Vietnam quiet hours (21:30 - 07:30 GMT+7)", () => {
    for (const valid of [
      "/viec-lam",
      "/viec-lam/cong-nhan-bac-ninh-11111111-1111-4111-8111-111111111111",
      "/worker/payroll",
      "/worker/payroll?tab=check",
      "/worker/payroll?tab=payslips",
      "/worker/salary-advances",
      "/worker/complaints",
      `/worker/complaints/${COMPLAINT_ID}`,
      "/worker/referrals",
      "/worker/notifications",
    ]) {
      assert.equal(isValidWorkerDeepLinkPath(valid), true, `Expected valid deep link: ${valid}`);
    }

    for (const invalid of [
      "https://evil.example.com",
      "/jobs/legacy-slug",
      "/admin/worker-notifications",
      "/worker/payroll?tab=evil",
      "/worker/complaints/not-a-uuid",
      "/viec-lam/../admin",
      "/worker/salary-advances?extra=1",
      "",
    ]) {
      assert.equal(isValidWorkerDeepLinkPath(invalid), false, `Expected invalid deep link: ${invalid}`);
    }

    // 22:00 GMT+7 = 15:00 UTC -> quiet hours
    const vn2200 = Date.UTC(2026, 11, 30, 15, 0, 0);
    assert.equal(isVietnamQuietHours(vn2200), true);
    // Next allowed send time = 2026-12-31 07:30 GMT+7 = 2026-12-31 00:30 UTC
    assert.equal(nextVietnamPromoSendTimeIso(vn2200), "2026-12-31T00:30:00.000Z");

    // 06:45 GMT+7 = 23:45 UTC prev day -> quiet hours, same VN day 07:30 GMT+7 = 00:30 UTC
    const vn0645 = Date.UTC(2026, 11, 30, 23, 45, 0);
    assert.equal(isVietnamQuietHours(vn0645), true);
    assert.equal(nextVietnamPromoSendTimeIso(vn0645), "2026-12-31T00:30:00.000Z");

    // 10:00 GMT+7 = 03:00 UTC -> allowed daytime
    const vn1000 = Date.UTC(2026, 11, 30, 3, 0, 0);
    assert.equal(isVietnamQuietHours(vn1000), false);
    assert.equal(nextVietnamPromoSendTimeIso(vn1000), "2026-12-30T03:00:00.000Z");
  });

  it("2. Validates device upsert & campaign create payloads strictly", () => {
    const devOk = parseUpsertWorkerPushDeviceBody({
      platform: "android_fcm",
      device_id: "android-guest-001",
      push_token: "fcm_token_0123456789abcdefghijklmnopqrstuvwxyz01",
      preferred_province_code: "bn",
      opt_in_promo: true,
      opt_in_personal: false,
    });
    assert.equal(devOk.ok, true);
    assert.equal(devOk.value.preferred_province_code, "BN");

    const badDeepLink = parseCreateCampaignBody(
      {
        title: "Test campaign",
        body: "Test body",
        category: "HOT_JOB",
        deep_link_path: "https://phishing.site",
        idempotency_key: "idem-key-12345678",
      },
      null,
    );
    assert.equal(badDeepLink.ok, false);
    assert.equal(badDeepLink.code, "WORKER_NOTIF_INVALID_DEEP_LINK");
  });

  it("3. Handles Public Push Device (guest + worker + logout keep_guest), Public Feed, Track Open, and Worker Inbox APIs", async () => {
    const calls = [];
    const repo = {
      upsertDevice: async (input) => {
        calls.push(["upsertDevice", input]);
        return {
          ok: true,
          data: {
            device_registration_id: REF_ID,
            platform: input.platform,
            device_id: input.device_id,
            apns_environment: input.apns_environment,
            app_bundle_id: input.app_bundle_id,
            app_version: input.app_version,
            is_logged_in: Boolean(input.auth_subject),
            preferred_province_id: null,
            last_project_id: null,
            opt_in_promo: input.opt_in_promo ?? true,
            opt_in_personal: input.opt_in_personal ?? true,
            active: true,
            last_seen_at: "2026-12-30T03:00:00.000Z",
            updated_at: "2026-12-30T03:00:00.000Z",
          },
        };
      },
      deleteDevice: async (input) => {
        calls.push(["deleteDevice", input]);
        return { ok: true, data: { updated: true, ...input } };
      },
      listPublicFeed: async () => ({
        ok: true,
        data: { items: [{ campaign_id: CAMPAIGN_ID, title: "Job Hot" }], total: 1, limit: 20, offset: 0 },
      }),
      trackOpen: async (input) => {
        calls.push(["trackOpen", input]);
        return { ok: true, data: { campaign_id: input.campaign_id, tracked: true, open_count: 5 } };
      },
      listWorkerInbox: async (input) => {
        calls.push(["listWorkerInbox", input]);
        return {
          ok: true,
          data: {
            items: [{ notification_id: NOTIF_ID, event_type: "PAYSLIP_PAID", title: "Đã chi lương", is_read: false }],
            unread_count: 1,
            total: 1,
            limit: 20,
            offset: 0,
          },
        };
      },
      markRead: async (input) => ({
        ok: true,
        data: { notification_id: input.notification_id, read_at: "2026-12-30T04:00:00.000Z", unread_count: 0 },
      }),
      markAllRead: async () => ({
        ok: true,
        data: { marked_count: 3, unread_count: 0, read_at: "2026-12-30T04:00:00.000Z" },
      }),
    };

    // Guest PUT device
    const putGuestRes = await handlePutPublicPushDevice(
      new Request("https://hrpartner.vn/api/public/jobs/push-devices", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          platform: "ios_apns",
          device_id: "ios-guest-0001",
          push_token: "apns_guest_token_0123456789abcdefghijklmnopqrstuvwxyz",
          apns_environment: "sandbox",
          preferred_province_code: "BN",
        }),
      }),
      "true",
      { repository: repo },
    );
    assert.equal(putGuestRes.status, 200);
    const putGuestJson = await putGuestRes.json();
    assert.equal(putGuestJson.device.is_logged_in, false);

    // Logout DELETE keeps guest by default (keep_guest = true)
    const delRes = await handleDeletePublicPushDevice(
      new Request("https://hrpartner.vn/api/public/jobs/push-devices?platform=ios_apns&device_id=ios-guest-0001", {
        method: "DELETE",
      }),
      { repository: repo },
    );
    assert.equal(delRes.status, 200);
    assert.equal((await delRes.json()).device.keep_guest, true);

    // Public feed & Track open
    const feedRes = await handleGetPublicNotifications(
      new Request("https://hrpartner.vn/api/public/jobs/notifications?province_code=BN"),
      { repository: repo },
    );
    assert.equal(feedRes.status, 200);
    assert.equal((await feedRes.json()).items.length, 1);

    const openRes = await handlePostTrackNotificationOpen(
      new Request(`https://hrpartner.vn/api/public/jobs/notifications/${CAMPAIGN_ID}/track-open`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ device_id: "ios-guest-0001" }),
      }),
      CAMPAIGN_ID,
      { repository: repo },
    );
    assert.equal(openRes.status, 200);
    assert.equal((await openRes.json()).open_count, 5);

    // Worker inbox, read, read-all
    const inboxRes = await handleGetWorkerNotifications(
      new Request("https://hrpartner.vn/api/worker/notifications"),
      "true",
      { repository: repo, resolveSession: makeWorkerSession() },
    );
    assert.equal(inboxRes.status, 200);
    assert.equal((await inboxRes.json()).unread_count, 1);

    const readRes = await handlePostWorkerNotificationRead(
      new Request(`https://hrpartner.vn/api/worker/notifications/${NOTIF_ID}/read`, {
        method: "POST",
        headers: { host: "hrpartner.vn", origin: "https://hrpartner.vn" },
      }),
      NOTIF_ID,
      "true",
      { repository: repo, resolveSession: makeWorkerSession() },
    );
    assert.equal(readRes.status, 200);
    assert.equal((await readRes.json()).unread_count, 0);

    const readAllRes = await handlePostWorkerNotificationsReadAll(
      new Request("https://hrpartner.vn/api/worker/notifications/read-all", {
        method: "POST",
        headers: { host: "hrpartner.vn", origin: "https://hrpartner.vn" },
      }),
      "true",
      { repository: repo, resolveSession: makeWorkerSession() },
    );
    assert.equal(readAllRes.status, 200);
    assert.equal((await readAllRes.json()).marked_count, 3);
  });

  it("4. Handles Admin CMS APIs including quiet-hours auto-deferral on publish, estimate, test-send, and cancel", async () => {
    clearPushSenderCachesForTest();
    let publishedArgs = null;
    let backgroundDispatchedId = null;

    const repo = {
      adminListCampaigns: async () => ({
        ok: true,
        data: {
          items: [sampleCampaign()],
          summary: { total_campaigns: 1, sent_campaigns: 0, scheduled_campaigns: 0, draft_campaigns: 1, total_sent_deliveries: 0, total_opens: 0, total_applies: 0 },
          total: 1,
          limit: 20,
          offset: 0,
        },
      }),
      adminCreateCampaign: async () => ({
        ok: true,
        data: { replayed: false, campaign: sampleCampaign() },
      }),
      adminGetCampaign: async () => ({ ok: true, data: sampleCampaign() }),
      adminEstimateAudience: async () => ({
        ok: true,
        data: { total_devices: 15, android_count: 10, ios_count: 5, capped_today_count: 1, eligible_count: 14, eligible_android_count: 9, eligible_ios_count: 5 },
      }),
      adminPublishCampaign: async (input) => {
        publishedArgs = input;
        return {
          ok: true,
          data: {
            mode: input.scheduled_at ? "SCHEDULED" : "SENDING",
            enqueued_count: input.scheduled_at ? 0 : 14,
            skipped_cap_count: input.scheduled_at ? 0 : 1,
            campaign: sampleCampaign({ status: input.scheduled_at ? "SCHEDULED" : "SENDING", scheduled_at: input.scheduled_at }),
          },
        };
      },
      adminCancelCampaign: async () => ({
        ok: true,
        data: sampleCampaign({ status: "CANCELLED", version: 2 }),
      }),
      listTestDevices: async () => ({
        ok: true,
        data: {
          devices: [
            {
              device_registration_id: REF_ID,
              platform: "ios_apns",
              device_id: "admin-iphone-01",
              push_token: "apns_admin_test_0123456789abcdefghijklmnopqrstuvwxyz",
              apns_environment: "sandbox",
            },
          ],
        },
      }),
      deactivateTokens: async () => ({ ok: true, data: 0 }),
    };

    const listRes = await handleAdminListCampaigns(
      new Request("https://bi.hrpartner.vn/api/admin/worker-notifications"),
      "true",
      { repository: repo, resolveSession: makeStaffSession(), now: () => Date.UTC(2026, 11, 30, 3, 0, 0) },
    );
    assert.equal(listRes.status, 200);
    assert.equal((await listRes.json()).quiet_hours.is_active, false);

    // Publish during quiet hours (22:15 GMT+7 = 15:15 UTC) auto-defers to 07:30 GMT+7 next morning!
    const quietPubRes = await handleAdminPublishCampaign(
      new Request(`https://bi.hrpartner.vn/api/admin/worker-notifications/${CAMPAIGN_ID}/publish`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          host: "bi.hrpartner.vn",
          origin: "https://bi.hrpartner.vn",
        },
        body: JSON.stringify({ expected_version: 1 }),
      }),
      CAMPAIGN_ID,
      "true",
      {
        repository: repo,
        resolveSession: makeStaffSession(),
        now: () => Date.UTC(2026, 11, 30, 15, 15, 0),
        dispatchCampaignInBackground: (id) => {
          backgroundDispatchedId = id;
        },
      },
    );
    assert.equal(quietPubRes.status, 200);
    const quietPubJson = await quietPubRes.json();
    assert.equal(quietPubJson.quiet_hours_deferred, true);
    assert.equal(quietPubJson.mode, "SCHEDULED");
    assert.equal(publishedArgs.scheduled_at, "2026-12-31T00:30:00.000Z");
    assert.equal(backgroundDispatchedId, null);

    // Publish during daytime triggers immediate non-blocking background chunk dispatch
    const dayPubRes = await handleAdminPublishCampaign(
      new Request(`https://bi.hrpartner.vn/api/admin/worker-notifications/${CAMPAIGN_ID}/publish`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          host: "bi.hrpartner.vn",
          origin: "https://bi.hrpartner.vn",
        },
        body: JSON.stringify({ expected_version: 1 }),
      }),
      CAMPAIGN_ID,
      "true",
      {
        repository: repo,
        resolveSession: makeStaffSession(),
        now: () => Date.UTC(2026, 11, 30, 4, 0, 0),
        dispatchCampaignInBackground: (id) => {
          backgroundDispatchedId = id;
        },
      },
    );
    assert.equal(dayPubRes.status, 200);
    assert.equal((await dayPubRes.json()).mode, "SENDING");
    assert.equal(backgroundDispatchedId, CAMPAIGN_ID);

    // Test-send uses apnsTopic = vn.hrp.jobs
    const apnsCalls = [];
    const testSendRes = await handleAdminTestSendCampaign(
      new Request(`https://bi.hrpartner.vn/api/admin/worker-notifications/${CAMPAIGN_ID}/test-send`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          host: "bi.hrpartner.vn",
          origin: "https://bi.hrpartner.vn",
        },
        body: JSON.stringify({ device_id: "admin-iphone-01" }),
      }),
      CAMPAIGN_ID,
      "true",
      {
        repository: repo,
        resolveSession: makeStaffSession(),
        dispatcherDeps: {
          env: makePushEnv(),
          apnsTransport: async (req) => {
            apnsCalls.push(req);
            return { status: 200, body: "" };
          },
        },
      },
    );
    assert.equal(testSendRes.status, 200);
    assert.equal(apnsCalls.length, 1);
    assert.equal(apnsCalls[0].headers["apns-topic"], "vn.hrp.jobs");

    // Estimate & Cancel
    const estRes = await handleAdminEstimateAudience(
      new Request("https://bi.hrpartner.vn/api/admin/worker-notifications/estimate", {
        method: "POST",
        headers: { "content-type": "application/json", host: "bi.hrpartner.vn", origin: "https://bi.hrpartner.vn" },
        body: JSON.stringify({ target_audience: { segment: "ALL" } }),
      }),
      "true",
      { repository: repo, resolveSession: makeStaffSession() },
    );
    assert.equal(estRes.status, 200);
    assert.equal((await estRes.json()).estimate.eligible_count, 14);

    const cancelRes = await handleAdminCancelCampaign(
      new Request(`https://bi.hrpartner.vn/api/admin/worker-notifications/${CAMPAIGN_ID}/cancel`, {
        method: "POST",
        headers: { "content-type": "application/json", host: "bi.hrpartner.vn", origin: "https://bi.hrpartner.vn" },
        body: JSON.stringify({ expected_version: 1 }),
      }),
      CAMPAIGN_ID,
      "true",
      { repository: repo, resolveSession: makeStaffSession() },
    );
    assert.equal(cancelRes.status, 200);
    assert.equal((await cancelRes.json()).campaign.status, "CANCELLED");
  });

  it("5. Batch Dispatcher processes multi-chunk deliveries, records outcomes, and skips scheduled campaigns during quiet hours", async () => {
    clearPushSenderCachesForTest();
    let chunkCalls = 0;
    const recordedBatches = [];

    const repo = {
      claimDeliveryChunk: async () => {
        chunkCalls += 1;
        if (chunkCalls === 1) {
          return {
            ok: true,
            data: {
              campaign: sampleCampaign({ status: "SENDING" }),
              deliveries: [
                {
                  delivery_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
                  device_registration_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1",
                  platform: "android_fcm",
                  device_id: "and-dev-0001",
                  push_token: "fcm_ok_chunk1_0123456789abcdefghijklmnopqrstuvwxyz",
                  apns_environment: "production",
                },
                {
                  delivery_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
                  device_registration_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2",
                  platform: "ios_apns",
                  device_id: "ios-dev-0001",
                  push_token: "apns_dead_chunk1_0123456789abcdefghijklmnopqrstuvw",
                  apns_environment: "production",
                },
              ],
              remaining_pending: 0,
            },
          };
        }
        return { ok: true, data: { campaign: sampleCampaign(), deliveries: [], remaining_pending: 0 } };
      },
      recordDeliveryResults: async (input) => {
        recordedBatches.push(input);
        return {
          ok: true,
          data: {
            remaining_pending: 0,
            sent_count: 1,
            failed_count: 1,
            deactivated_tokens: 1,
            campaign: sampleCampaign({ status: "SENT", sent_count: 1, failed_count: 1 }),
          },
        };
      },
    };

    const summary = await dispatchCampaignDeliveries(CAMPAIGN_ID, {
      repository: repo,
      env: makePushEnv(),
      fetchImpl: async (url) => {
        if (String(url).includes("oauth2.googleapis.com")) {
          return new Response(JSON.stringify({ access_token: "ya29.batch", expires_in: 3600 }), { status: 200 });
        }
        return new Response(JSON.stringify({ name: "msg/1" }), { status: 200 });
      },
      apnsTransport: async () => ({ status: 410, body: JSON.stringify({ reason: "Unregistered" }) }),
    });

    assert.equal(summary.chunks_processed, 1);
    assert.equal(summary.sent, 1);
    assert.equal(summary.failed, 1);
    assert.equal(summary.deactivated, 1);
    assert.equal(recordedBatches[0].results[0].status, "SENT");
    assert.equal(recordedBatches[0].results[1].status, "INVALID_TOKEN");

    // Scheduled processor skips during quiet hours
    const quietCron = await processDueScheduledCampaigns({
      repository: repo,
      now: () => Date.UTC(2026, 11, 30, 15, 0, 0), // 22:00 GMT+7
    });
    assert.equal(quietCron.skipped_quiet_hours, true);
    assert.equal(quietCron.claimed_count, 0);
  });

  it("6. All 7 fail-open Auto-Push Triggers route to canonical Section A3 deep links and NEVER promise salary-advance bill photo unless attached", async () => {
    clearPushSenderCachesForTest();
    const createdBatches = [];

    const makeBridgeRepo = (contextOverrides = {}) => ({
      resolveEventRecipients: async ({ event_kind }) => ({
        ok: true,
        data: {
          recipients: [{ worker_account_id: WORKER_ACCT_ID, worker_id: WORKER_ID }],
          context: {
            project_name: "Dự án Foxconn Bắc Giang",
            period_label: "Tháng 12/2026",
            requested_amount_vnd: 2_000_000,
            complaint_code: "KN-202612-0001",
            request_code: "DIS-202612-0001",
            candidate_name: "Trần Văn B",
            customer_name: "Công ty ABC",
            public_slug: "cong-nhan-abc-11111111-1111-4111-8111-111111111111",
            has_bill: false,
            event_kind,
            ...contextOverrides,
          },
        },
      }),
      createPersonalNotifications: async (items) => {
        createdBatches.push(...items);
        return { ok: true, data: { created_count: items.length, targets: [] } };
      },
    });

    await notifyWorkdayCheckOpened({ batch_id: REF_ID }, { repository: makeBridgeRepo() });
    await notifyPayslipPublished({ payslip_batch_id: REF_ID }, { repository: makeBridgeRepo() });
    await notifyPayslipPaid({ payslip_batch_id: REF_ID }, { repository: makeBridgeRepo() });
    await notifySalaryAdvanceUpdate({ request_id: REF_ID, kind: "DISBURSED", has_bill: false }, { repository: makeBridgeRepo({ has_bill: false }) });
    await notifySalaryAdvanceUpdate({ request_id: REF_ID, kind: "DISBURSED", has_bill: true }, { repository: makeBridgeRepo({ has_bill: true }) });
    await notifyWorkerComplaintReply({ complaint_id: COMPLAINT_ID, kind: "MESSAGE" }, { repository: makeBridgeRepo() });
    await notifyWorkdayDisputeReply({ request_id: REF_ID, kind: "DECISION" }, { repository: makeBridgeRepo() });
    await notifyWorkerReferralMilestone({ ref_id: REF_ID, milestone: "ENTERED_WORK" }, { repository: makeBridgeRepo() });
    await notifyJobApplicationUpdate({ application_id: REF_ID, kind: "RECEIVED" }, { repository: makeBridgeRepo() });

    assert.equal(createdBatches.length, 9);
    assert.equal(createdBatches[0].deep_link_path, "/worker/payroll?tab=check");
    assert.equal(createdBatches[1].deep_link_path, "/worker/payroll?tab=payslips");
    assert.equal(createdBatches[2].deep_link_path, "/worker/payroll?tab=payslips");

    // Trigger #4 without bill MUST NOT mention ảnh/bill!
    assert.equal(createdBatches[3].deep_link_path, "/worker/salary-advances");
    assert.doesNotMatch(createdBatches[3].body, /ảnh|bill|chứng từ/i);

    // Trigger #4 WITH bill mentions attached bill!
    assert.equal(createdBatches[4].deep_link_path, "/worker/salary-advances");
    assert.match(createdBatches[4].body, /ảnh chứng từ/i);

    assert.equal(createdBatches[5].deep_link_path, `/worker/complaints/${COMPLAINT_ID}`);
    assert.equal(createdBatches[6].deep_link_path, "/worker/payroll?tab=check");
    assert.equal(createdBatches[7].deep_link_path, "/worker/referrals");
    assert.equal(
      createdBatches[8].deep_link_path,
      "/viec-lam/cong-nhan-abc-11111111-1111-4111-8111-111111111111",
    );

    // Fail-open guarantee when repository throws
    const failOpenRes = await notifyWorkdayCheckOpened(
      { batch_id: REF_ID },
      {
        repository: {
          resolveEventRecipients: async () => {
            throw new Error("DB down");
          },
        },
      },
    );
    assert.deepEqual(failOpenRes, { created_count: 0, attempted: 0, sent: 0, failed: 0 });
  });
});

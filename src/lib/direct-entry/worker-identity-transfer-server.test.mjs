import assert from "node:assert/strict";
import test from "node:test";

import {
  listActorTransferNotifications,
  markActorTransferNotificationRead,
  runWorkerIdentityTransferCron,
} from "./worker-identity-transfer-server.ts";

const ACTOR_ID = "92000000-0000-4000-8000-000000000001";
const RECRUITER_ID = "e1000000-0000-4000-8000-000000000001";
const WORKER_ID = "a1000000-0000-4000-8000-000000000001";
const SOURCE_ENTRY_ID = "b1000000-0000-4000-8000-000000000001";
const TARGET_ENTRY_ID = "b1000000-0000-4000-8000-000000000002";
const NOTIF_ID_1 = "d1000000-0000-4000-8000-000000000001";
const NOTIF_ID_2 = "d1000000-0000-4000-8000-000000000002";

function makeDeliveryItem(overrides = {}) {
  return {
    notification_id: NOTIF_ID_1,
    event_key: `transfer:${SOURCE_ENTRY_ID}:${TARGET_ENTRY_ID}`,
    recipient_app_user_id: ACTOR_ID,
    recipient_recruiter_id: RECRUITER_ID,
    worker_id: WORKER_ID,
    worker_display_name: "Nguyễn Văn An",
    source_entry_id: SOURCE_ENTRY_ID,
    source_project_id: "proj_a",
    source_project_name: "Dự án A",
    target_entry_id: TARGET_ENTRY_ID,
    target_project_id: "proj_b",
    action_summary: "NLĐ đã chuyển sang dự án mới; vui lòng xác nhận cho nghỉ tại Dự án A.",
    deep_link_path: `/direct-entry/workers?scope=managed&project_id=proj_a&entry_id=${SOURCE_ENTRY_ID}`,
    ...overrides,
  };
}

test("runWorkerIdentityTransferCron degrades cleanly to in_app_only when webhook URL is unset", async () => {
  const rpcCalls = [];
  let fetchCalled = 0;
  const result = await runWorkerIdentityTransferCron({
    asOfDate: "2026-12-06",
    limit: 10,
    env: {},
    fetchImpl: async () => {
      fetchCalled += 1;
      return new Response("ok", { status: 200 });
    },
    rpc: async (name, args) => {
      rpcCalls.push({ name, args });
      if (name === "worker_identity_activate_due_transfers") {
        return { data: { activated_count: 1, notifications_enqueued: 1 }, error: null };
      }
      if (name === "worker_identity_claim_notification_deliveries") {
        return { data: { items: [makeDeliveryItem()] }, error: null };
      }
      if (name === "worker_identity_complete_notification_delivery") {
        return { data: { notification_id: args.p_notification_id, channel_state: "IN_APP_READY" }, error: null };
      }
      throw new Error(`unexpected rpc ${name}`);
    },
  });

  assert.equal(fetchCalled, 0);
  assert.deepEqual(result, {
    ok: true,
    activation: { activated_count: 1, notifications_enqueued: 1 },
    delivery: {
      outbound_channel: "in_app_only",
      claimed: 1,
      delivered: 0,
      failed: 0,
      in_app_only: 1,
    },
  });
  assert.deepEqual(rpcCalls[0], {
    name: "worker_identity_activate_due_transfers",
    args: { p_as_of_date: "2026-12-06" },
  });
  assert.deepEqual(rpcCalls[1], {
    name: "worker_identity_claim_notification_deliveries",
    args: { p_limit: 10, p_worker_id: "cron" },
  });
  assert.deepEqual(rpcCalls[2], {
    name: "worker_identity_complete_notification_delivery",
    args: {
      p_notification_id: NOTIF_ID_1,
      p_success: true,
      p_external_message_id: null,
      p_error: null,
      p_in_app_only: true,
    },
  });
});

test("runWorkerIdentityTransferCron posts PII-safe webhook payload with Idempotency-Key & x-api-key, and records backoff on non-2xx/network error", async () => {
  const rpcCalls = [];
  const fetchCalls = [];
  const item1 = makeDeliveryItem({ notification_id: NOTIF_ID_1 });
  const item2 = makeDeliveryItem({
    notification_id: NOTIF_ID_2,
    event_key: `transfer:${SOURCE_ENTRY_ID}:${TARGET_ENTRY_ID}:retry`,
  });

  const result = await runWorkerIdentityTransferCron({
    env: {
      HRP_TRANSFER_NOTIFY_WEBHOOK_URL: "https://hrp.example/api/webhook/transfer-notify",
      HRP_TRANSFER_NOTIFY_API_KEY: "internal-webhook-secret",
    },
    fetchImpl: async (url, init) => {
      fetchCalls.push({ url, init });
      if (fetchCalls.length === 1) {
        return Response.json({ external_message_id: "msg-001" }, { status: 202 });
      }
      return new Response("upstream unavailable", { status: 502 });
    },
    rpc: async (name, args) => {
      rpcCalls.push({ name, args });
      if (name === "worker_identity_activate_due_transfers") {
        return { data: { activated_count: 0 }, error: null };
      }
      if (name === "worker_identity_claim_notification_deliveries") {
        return { data: { items: [item1, item2] }, error: null };
      }
      if (name === "worker_identity_complete_notification_delivery") {
        return { data: { notification_id: args.p_notification_id }, error: null };
      }
      throw new Error(`unexpected rpc ${name}`);
    },
  });

  assert.deepEqual(result, {
    ok: true,
    activation: { activated_count: 0 },
    delivery: {
      outbound_channel: "webhook",
      claimed: 2,
      delivered: 1,
      failed: 1,
      in_app_only: 0,
    },
  });

  assert.equal(fetchCalls.length, 2);
  assert.equal(fetchCalls[0].url, "https://hrp.example/api/webhook/transfer-notify");
  assert.equal(fetchCalls[0].init.method, "POST");
  assert.equal(fetchCalls[0].init.headers["Content-Type"], "application/json");
  assert.equal(
    fetchCalls[0].init.headers["Idempotency-Key"],
    `${item1.event_key}:${item1.recipient_app_user_id}`,
  );
  assert.equal(fetchCalls[0].init.headers["x-api-key"], "internal-webhook-secret");
  assert.ok(fetchCalls[0].init.signal instanceof AbortSignal);

  const sentBody = JSON.parse(fetchCalls[0].init.body);
  assert.deepEqual(Object.keys(sentBody).sort(), [
    "action_summary",
    "deep_link_path",
    "event_key",
    "recipient_app_user_id",
    "recipient_recruiter_id",
    "source_entry_id",
    "source_project_id",
    "source_project_name",
    "target_entry_id",
    "target_project_id",
    "worker_display_name",
    "worker_id",
  ]);
  assert.equal("national_id" in sentBody, false);
  assert.equal("cccd" in sentBody, false);

  assert.deepEqual(rpcCalls[2].args, {
    p_notification_id: NOTIF_ID_1,
    p_success: true,
    p_external_message_id: "msg-001",
    p_error: null,
    p_in_app_only: false,
  });
  assert.deepEqual(rpcCalls[3].args, {
    p_notification_id: NOTIF_ID_2,
    p_success: false,
    p_external_message_id: null,
    p_error: "HTTP_502",
    p_in_app_only: false,
  });
});

test("runWorkerIdentityTransferCron marks network/timeout exceptions as failed without leaking exception details", async () => {
  const completes = [];
  const result = await runWorkerIdentityTransferCron({
    env: { HRP_TRANSFER_NOTIFY_WEBHOOK_URL: "https://hrp.example/hook" },
    fetchImpl: async () => {
      const err = new Error("socket hang up secret=001095000123");
      err.name = "TimeoutError";
      throw err;
    },
    rpc: async (name, args) => {
      if (name === "worker_identity_activate_due_transfers") return { data: {}, error: null };
      if (name === "worker_identity_claim_notification_deliveries") {
        return { data: [makeDeliveryItem()], error: null };
      }
      if (name === "worker_identity_complete_notification_delivery") {
        completes.push(args);
        return { data: {}, error: null };
      }
      throw new Error(`unexpected ${name}`);
    },
  });

  assert.equal(result.delivery.failed, 1);
  assert.equal(completes.length, 1);
  assert.equal(completes[0].p_success, false);
  assert.equal(completes[0].p_error, "WEBHOOK_TIMEOUT");
  assert.equal(completes[0].p_error.includes("001095000123"), false);
});

test("runWorkerIdentityTransferCron isolates per-item completion RPC throws/errors so remaining claimed items still deliver", async () => {
  const item1 = makeDeliveryItem({ notification_id: NOTIF_ID_1 });
  const item2 = makeDeliveryItem({
    notification_id: NOTIF_ID_2,
    event_key: `transfer:${SOURCE_ENTRY_ID}:${TARGET_ENTRY_ID}:item2`,
  });
  const completes = [];
  const origError = console.error;
  console.error = () => {};
  try {
    // Webhook fails on item 1 AND its completion RPC throws; item 2 must still be fetched & delivered!
    let fetchCount = 0;
    const webhookRes = await runWorkerIdentityTransferCron({
      env: { HRP_TRANSFER_NOTIFY_WEBHOOK_URL: "https://hrp.example/hook" },
      fetchImpl: async () => {
        fetchCount += 1;
        if (fetchCount === 1) return new Response("bad gateway", { status: 502 });
        return Response.json({ id: "msg-002" }, { status: 200 });
      },
      rpc: async (name, args) => {
        if (name === "worker_identity_activate_due_transfers") return { data: {}, error: null };
        if (name === "worker_identity_claim_notification_deliveries") {
          return { data: { items: [item1, item2] }, error: null };
        }
        if (name === "worker_identity_complete_notification_delivery") {
          completes.push(args);
          if (args.p_notification_id === NOTIF_ID_1) {
            throw new Error("transient DB blip");
          }
          return { data: { ok: true }, error: null };
        }
        throw new Error(`unexpected ${name}`);
      },
    });

    assert.deepEqual(webhookRes.delivery, {
      outbound_channel: "webhook",
      claimed: 2,
      delivered: 1,
      failed: 1,
      in_app_only: 0,
    });
    assert.equal(completes.length, 2);
    assert.equal(completes[1].p_notification_id, NOTIF_ID_2);
    assert.equal(completes[1].p_success, true);
    assert.equal(completes[1].p_external_message_id, "msg-002");

    // In-app mode: completion RPC throws on item 1; item 2 must still mark in_app_only!
    const inAppRes = await runWorkerIdentityTransferCron({
      env: {},
      rpc: async (name, args) => {
        if (name === "worker_identity_activate_due_transfers") return { data: {}, error: null };
        if (name === "worker_identity_claim_notification_deliveries") {
          return { data: { items: [item1, item2] }, error: null };
        }
        if (name === "worker_identity_complete_notification_delivery") {
          if (args.p_notification_id === NOTIF_ID_1) throw new Error("transient DB blip");
          return { data: { ok: true }, error: null };
        }
        throw new Error(`unexpected ${name}`);
      },
    });
    assert.deepEqual(inAppRes.delivery, {
      outbound_channel: "in_app_only",
      claimed: 2,
      delivered: 0,
      failed: 1,
      in_app_only: 1,
    });
  } finally {
    console.error = origError;
  }
});

test("listActorTransferNotifications & markActorTransferNotificationRead call their RPCs and project strictly without raw CCCD", async () => {
  const calls = [];
  const rpc = async (name, args) => {
    calls.push({ name, args });
    if (name === "worker_identity_list_transfer_notifications") {
      return {
        data: {
          unread_count: 1,
          items: [
            {
              notification_id: NOTIF_ID_1,
              event_key: `transfer:${SOURCE_ENTRY_ID}:${TARGET_ENTRY_ID}`,
              worker_id: WORKER_ID,
              worker_display_name: "Nguyễn Văn An",
              source_entry_id: SOURCE_ENTRY_ID,
              source_project_id: "proj_a",
              source_project_name: "Dự án A",
              target_entry_id: TARGET_ENTRY_ID,
              target_project_id: "proj_b",
              action_summary: "Xác nhận cho nghỉ",
              deep_link_path: `/direct-entry/workers?scope=managed&project_id=proj_a&entry_id=${SOURCE_ENTRY_ID}`,
              channel_state: "IN_APP_READY",
              read_at: null,
              resolved_at: null,
              resolution_reason: null,
              created_at: "2026-12-06T01:00:00Z",
              national_id: "001095000123", // must be stripped by projector
            },
          ],
        },
        error: null,
      };
    }
    if (name === "worker_identity_mark_transfer_notification_read") {
      return { data: { updated_count: 1 }, error: null };
    }
    throw new Error(`unexpected ${name}`);
  };

  const listed = await listActorTransferNotifications(ACTOR_ID, {
    includeResolved: true,
    limit: 15,
    rpc,
  });
  assert.equal(listed.unread_count, 1);
  assert.equal(listed.items.length, 1);
  assert.equal("national_id" in listed.items[0], false);
  assert.deepEqual(calls[0], {
    name: "worker_identity_list_transfer_notifications",
    args: {
      p_actor_app_user_id: ACTOR_ID,
      p_include_resolved: true,
      p_limit: 15,
    },
  });

  const markedOne = await markActorTransferNotificationRead(ACTOR_ID, NOTIF_ID_1, { rpc });
  assert.deepEqual(markedOne, { updated_count: 1 });
  assert.deepEqual(calls[1], {
    name: "worker_identity_mark_transfer_notification_read",
    args: {
      p_actor_app_user_id: ACTOR_ID,
      p_notification_id: NOTIF_ID_1,
    },
  });

  const markedAll = await markActorTransferNotificationRead(ACTOR_ID, null, { rpc });
  assert.deepEqual(markedAll, { updated_count: 1 });
  assert.deepEqual(calls[2].args.p_notification_id, null);
});

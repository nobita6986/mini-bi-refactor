import assert from "node:assert/strict";
import test from "node:test";

import {
  TEMPORARY_LOAN_LEGACY_MOBILE_WARNING,
  getWorkerTransferNotifications,
  listActorTransferNotifications,
  markActorTransferNotificationRead,
  postTemporaryLoanDecision,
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
  assert.equal(fetchCalls[0].init.redirect, "error");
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

test("postTemporaryLoanDecision validates input, maps RPC errors, and projects approval + 30d dedup metadata", async () => {
  const actorSession = {
    actor: {
      ok: true,
      actor: {
        auth_subject: "91000000-0000-4000-8000-000000000001",
        app_user_id: ACTOR_ID,
        enabled: true,
      },
    },
  };
  const makeReq = (body, headers = {}) =>
    new Request(`https://bi.example.test/api/direct-entry/entries/${TARGET_ENTRY_ID}/temporary-loan/decision`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://bi.example.test",
        host: "bi.example.test",
        "idempotency-key": "loan-dec-001",
        ...headers,
      },
      body: JSON.stringify(body),
    });

  // Feature flag off -> 404
  const flagOff = await postTemporaryLoanDecision(makeReq({ decision: "APPROVE" }), TARGET_ENTRY_ID, "false", {
    resolveSession: async () => actorSession,
  });
  assert.equal(flagOff.status, 404);

  // Invalid entryId UUID -> 400
  const badUuid = await postTemporaryLoanDecision(makeReq({ decision: "APPROVE" }), "not-a-uuid", "true", {
    resolveSession: async () => actorSession,
  });
  assert.equal(badUuid.status, 400);

  // Invalid decision -> 400
  const badDecision = await postTemporaryLoanDecision(makeReq({ decision: "MAYBE" }), TARGET_ENTRY_ID, "true", {
    resolveSession: async () => actorSession,
  });
  assert.equal(badDecision.status, 400);

  // Unauthorized actor -> 401
  const unauth = await postTemporaryLoanDecision(makeReq({ decision: "APPROVE" }), TARGET_ENTRY_ID, "true", {
    resolveSession: async () => ({ actor: { ok: false, reason: "UNAUTHENTICATED" } }),
  });
  assert.equal(unauth.status, 401);

  // Happy path APPROVE with 30-day dedup suppressed flag
  let captured = null;
  const okRes = await postTemporaryLoanDecision(
    makeReq({ decision: "APPROVE", note: "Đồng ý tăng cường" }),
    TARGET_ENTRY_ID,
    "true",
    {
      resolveSession: async () => actorSession,
      rpc: async (name, args) => {
        captured = { name, args };
        return {
          data: {
            target_entry_id: TARGET_ENTRY_ID,
            home_entry_id: SOURCE_ENTRY_ID,
            home_project_name: "Dự án A",
            target_project_name: "Dự án B",
            decision: "APPROVE",
            changed: true,
            replayed: false,
            intake_confirmation_status: "CONFIRMED",
            counts_for_recruitment_kpi: false,
            duplicate_kpi_suppressed: true,
            notifications_resolved_count: 1,
          },
          error: null,
        };
      },
    },
  );
  assert.equal(okRes.status, 200);
  assert.equal(captured.name, "worker_identity_confirm_temporary_loan");
  assert.equal(captured.args.p_decision, "APPROVE");
  assert.equal(captured.args.p_note, "Đồng ý tăng cường");
  assert.equal(captured.args.p_idempotency_key, "loan-dec-001");
  const okJson = await okRes.json();
  assert.equal(okJson.ok, true);
  assert.equal(okJson.duplicate_kpi_suppressed, true);
  assert.equal(okJson.counts_for_recruitment_kpi, false);

  // Permission denied from RPC (42501) -> 403 LOAN_APPROVAL_DENIED
  const deniedRes = await postTemporaryLoanDecision(makeReq({ decision: "APPROVE" }), TARGET_ENTRY_ID, "true", {
    resolveSession: async () => actorSession,
    rpc: async () => ({ data: null, error: { code: "42501", message: "LOAN_APPROVAL_DENIED" } }),
  });
  assert.equal(deniedRes.status, 403);
  assert.equal((await deniedRes.json()).code, "LOAN_APPROVAL_DENIED");

  // Already decided conflict (PT409 LOAN_ALREADY_CONFIRMED) -> 409
  const conflictRes = await postTemporaryLoanDecision(makeReq({ decision: "REJECT" }), TARGET_ENTRY_ID, "true", {
    resolveSession: async () => actorSession,
    rpc: async () => ({ data: null, error: { code: "PT409", message: "LOAN_ALREADY_CONFIRMED" } }),
  });
  assert.equal(conflictRes.status, 409);
  assert.equal((await conflictRes.json()).code, "LOAN_ALREADY_CONFIRMED");
});

test("P1 #066: TEMPORARY_LOAN notifications include explicit legacy-mobile warning without duplicating or altering PERMANENT_TRANSFER", async () => {
  const baseLoanSummary =
    "NLĐ Nguyễn Văn An được dự án Dự án B đề nghị đi làm tăng cường (giữ nguyên biên chế tại dự án Dự án A). Vui lòng xác nhận cho tăng cường hoặc từ chối.";
  const actorSession = {
    actor: {
      ok: true,
      actor: {
        auth_subject: "91000000-0000-4000-8000-000000000001",
        app_user_id: ACTOR_ID,
        enabled: true,
      },
    },
  };

  const res = await getWorkerTransferNotifications(
    new Request("https://bi.example.test/api/direct-entry/worker-profiles/notifications"),
    "true",
    {
      resolveSession: async () => actorSession,
      rpc: async () => ({
        data: {
          unread_count: 3,
          items: [
            {
              notification_id: NOTIF_ID_1,
              event_key: `transfer:${SOURCE_ENTRY_ID}:${TARGET_ENTRY_ID}`,
              notification_kind: "TEMPORARY_LOAN",
              worker_id: WORKER_ID,
              worker_display_name: "Nguyễn Văn An",
              source_entry_id: SOURCE_ENTRY_ID,
              source_project_id: "proj_a",
              source_project_name: "Dự án A",
              target_entry_id: TARGET_ENTRY_ID,
              target_project_id: "proj_b",
              target_project_name: "Dự án B",
              action_summary: baseLoanSummary,
              deep_link_path: `/direct-entry/workers?scope=managed&project_id=proj_a&entry_id=${SOURCE_ENTRY_ID}`,
              channel_state: "IN_APP_READY",
              read_at: null,
              resolved_at: null,
              resolution_reason: null,
              created_at: "2026-12-13T01:00:00Z",
            },
            {
              notification_id: NOTIF_ID_2,
              event_key: `transfer:${SOURCE_ENTRY_ID}:${TARGET_ENTRY_ID}:already`,
              notification_kind: "TEMPORARY_LOAN",
              worker_id: WORKER_ID,
              worker_display_name: "Nguyễn Văn An",
              source_entry_id: SOURCE_ENTRY_ID,
              source_project_id: "proj_a",
              source_project_name: "Dự án A",
              target_entry_id: TARGET_ENTRY_ID,
              target_project_id: "proj_b",
              action_summary: `${baseLoanSummary} ${TEMPORARY_LOAN_LEGACY_MOBILE_WARNING}`,
              deep_link_path: `/direct-entry/workers?scope=managed&project_id=proj_a&entry_id=${SOURCE_ENTRY_ID}`,
              channel_state: "IN_APP_READY",
              read_at: null,
              resolved_at: null,
              resolution_reason: null,
              created_at: "2026-12-13T01:00:00Z",
            },
            {
              notification_id: "d1000000-0000-4000-8000-000000000003",
              event_key: `transfer:${SOURCE_ENTRY_ID}:${TARGET_ENTRY_ID}:perm`,
              notification_kind: "PERMANENT_TRANSFER",
              worker_id: WORKER_ID,
              worker_display_name: "Nguyễn Văn Bình",
              source_entry_id: SOURCE_ENTRY_ID,
              source_project_id: "proj_a",
              source_project_name: "Dự án A",
              target_entry_id: TARGET_ENTRY_ID,
              target_project_id: "proj_b",
              action_summary: "NLĐ Nguyễn Văn Bình đã chuyển sang dự án mới. Vui lòng cập nhật trạng thái Nghỉ tại dự án Dự án A.",
              deep_link_path: `/direct-entry/workers?scope=managed&project_id=proj_a&entry_id=${SOURCE_ENTRY_ID}`,
              channel_state: "IN_APP_READY",
              read_at: null,
              resolved_at: null,
              resolution_reason: null,
              created_at: "2026-12-13T01:00:00Z",
            },
          ],
        },
        error: null,
      }),
    },
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(
    body.items[0].action_summary,
    `${baseLoanSummary} ${TEMPORARY_LOAN_LEGACY_MOBILE_WARNING}`,
  );
  assert.equal(
    body.items[1].action_summary,
    `${baseLoanSummary} ${TEMPORARY_LOAN_LEGACY_MOBILE_WARNING}`,
  );
  assert.equal(
    body.items[2].action_summary.includes(TEMPORARY_LOAN_LEGACY_MOBILE_WARNING),
    false,
  );
});

test("SEC-31: transfer webhook enforces https in production, rejects embedded credentials, and sets redirect:error", async () => {
  const noopRpc = async () => ({ data: {}, error: null });

  await assert.rejects(
    runWorkerIdentityTransferCron({
      env: {
        NODE_ENV: "production",
        HRP_TRANSFER_NOTIFY_WEBHOOK_URL: "http://hrp.example/api/webhook/transfer-notify",
      },
      rpc: noopRpc,
    }),
    /WEBHOOK_URL_INVALID/,
  );

  await assert.rejects(
    runWorkerIdentityTransferCron({
      env: {
        NODE_ENV: "development",
        HRP_TRANSFER_NOTIFY_WEBHOOK_URL: "https://user:pass@hrp.example/api/webhook/transfer-notify",
      },
      rpc: noopRpc,
    }),
    /WEBHOOK_URL_INVALID/,
  );

  let capturedInit = null;
  const res = await runWorkerIdentityTransferCron({
    env: {
      NODE_ENV: "production",
      HRP_TRANSFER_NOTIFY_WEBHOOK_URL: "https://hrp.example/api/webhook/transfer-notify",
    },
    fetchImpl: async (_url, init) => {
      capturedInit = init;
      return Response.json({ id: "msg-https" }, { status: 200 });
    },
    rpc: async (name) => {
      if (name === "worker_identity_activate_due_transfers") return { data: { activated_count: 1 }, error: null };
      if (name === "worker_identity_claim_notification_deliveries") return { data: { items: [makeDeliveryItem()] }, error: null };
      if (name === "worker_identity_complete_notification_delivery") return { data: { ok: true }, error: null };
      throw new Error(`unexpected ${name}`);
    },
  });
  assert.equal(res.delivery.delivered, 1);
  assert.equal(capturedInit.redirect, "error");
});

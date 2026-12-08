import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  getWorkerTransferNotifications,
  postWorkerTransferNotificationsRead,
} from "../../../../../lib/direct-entry/worker-identity-transfer-server.ts";

const AUTH_SUB = "91000000-0000-4000-8000-000000000001";
const APP_USER_ID = "92000000-0000-4000-8000-000000000001";
const NOTIF_ID = "d1000000-0000-4000-8000-000000000001";
const WORKER_ID = "a1000000-0000-4000-8000-000000000001";
const SOURCE_ENTRY_ID = "b1000000-0000-4000-8000-000000000001";
const TARGET_ENTRY_ID = "b1000000-0000-4000-8000-000000000002";

const routeSource = readFileSync(new URL("./route.ts", import.meta.url), "utf8");

function okSession(overrides = {}) {
  return async () => ({
    actor: {
      ok: true,
      actor: {
        auth_subject: AUTH_SUB,
        app_user_id: APP_USER_ID,
        enabled: true,
        ...overrides,
      },
    },
    response_headers: {},
  });
}

test("notifications route source enforces DIRECT_ENTRY_API_ENABLED gate, nodejs runtime, and force-dynamic", () => {
  assert.match(routeSource, /import "server-only";/);
  assert.match(routeSource, /export const runtime = "nodejs";/);
  assert.match(routeSource, /export const dynamic = "force-dynamic";/);
  assert.match(routeSource, /DIRECT_ENTRY_API_ENABLED !== "true"/);
  assert.match(routeSource, /export async function GET\(/);
  assert.match(routeSource, /export async function POST\(/);
});

test("GET /api/direct-entry/worker-profiles/notifications gates flag, query, staff auth, and returns private no-store list", async () => {
  let rpcCalled = 0;
  const sampleItem = {
    notification_id: NOTIF_ID,
    event_key: `transfer:${SOURCE_ENTRY_ID}:${TARGET_ENTRY_ID}`,
    worker_id: WORKER_ID,
    worker_display_name: "Nguyễn Văn An",
    source_entry_id: SOURCE_ENTRY_ID,
    source_project_id: "proj_a",
    source_project_name: "Dự án A",
    target_entry_id: TARGET_ENTRY_ID,
    target_project_id: "proj_b",
    action_summary: "NLĐ đã sang dự án mới",
    deep_link_path: `/direct-entry/workers?scope=managed&project_id=proj_a&entry_id=${SOURCE_ENTRY_ID}`,
    channel_state: "IN_APP_READY",
    read_at: null,
    resolved_at: null,
    resolution_reason: null,
    created_at: "2026-12-06T01:00:00Z",
  };
  const rpc = async () => {
    rpcCalled += 1;
    return { data: { unread_count: 1, items: [sampleItem] }, error: null };
  };

  // Flag off -> 404
  const offRes = await getWorkerTransferNotifications(
    new Request("https://bi.example/api/direct-entry/worker-profiles/notifications"),
    undefined,
    { resolveSession: okSession(), rpc },
  );
  assert.equal(offRes.status, 404);
  assert.equal(rpcCalled, 0);

  // Unknown query param -> 400
  const badQueryRes = await getWorkerTransferNotifications(
    new Request("https://bi.example/api/direct-entry/worker-profiles/notifications?app_user_id=evil"),
    "true",
    { resolveSession: okSession(), rpc },
  );
  assert.equal(badQueryRes.status, 400);
  assert.equal(rpcCalled, 0);

  // Unauthenticated -> 401
  const unauthRes = await getWorkerTransferNotifications(
    new Request("https://bi.example/api/direct-entry/worker-profiles/notifications"),
    "true",
    {
      resolveSession: async () => ({
        actor: { ok: false, reason: "UNAUTHENTICATED" },
        response_headers: {},
      }),
      rpc,
    },
  );
  assert.equal(unauthRes.status, 401);
  assert.equal(rpcCalled, 0);

  // Partner / worker portal account -> 403 ACTOR_NOT_AVAILABLE
  const partnerRes = await getWorkerTransferNotifications(
    new Request("https://bi.example/api/direct-entry/worker-profiles/notifications"),
    "true",
    { resolveSession: okSession({ partner_account: { partner_kind: "VENDOR" } }), rpc },
  );
  assert.equal(partnerRes.status, 403);
  assert.deepEqual(await partnerRes.json(), { ok: false, code: "ACTOR_NOT_AVAILABLE" });
  assert.equal(rpcCalled, 0);

  // Authenticated staff -> 200
  const okRes = await getWorkerTransferNotifications(
    new Request("https://bi.example/api/direct-entry/worker-profiles/notifications?include_resolved=true&limit=20"),
    "true",
    { resolveSession: okSession(), rpc },
  );
  assert.equal(okRes.status, 200);
  assert.equal(okRes.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await okRes.json(), {
    ok: true,
    unread_count: 1,
    items: [sampleItem],
  });
  assert.equal(rpcCalled, 1);
});

test("POST /api/direct-entry/worker-profiles/notifications enforces same-origin CSRF, strict payload, and marks single or all read", async () => {
  const calls = [];
  const rpc = async (name, args) => {
    calls.push({ name, args });
    return { data: { updated_count: 2 }, error: null };
  };

  // Cross-origin -> 403 CSRF_REJECTED
  const csrfRes = await postWorkerTransferNotificationsRead(
    new Request("https://bi.example/api/direct-entry/worker-profiles/notifications", {
      method: "POST",
      headers: {
        origin: "https://evil.example",
        host: "bi.example",
        "content-type": "application/json",
      },
      body: JSON.stringify({ mark_all: true }),
    }),
    "true",
    { resolveSession: okSession(), rpc },
  );
  assert.equal(csrfRes.status, 403);
  assert.deepEqual(await csrfRes.json(), { ok: false, code: "CSRF_REJECTED" });
  assert.equal(calls.length, 0);

  // Client authority field forbidden -> 400
  const authFieldRes = await postWorkerTransferNotificationsRead(
    new Request("https://bi.example/api/direct-entry/worker-profiles/notifications", {
      method: "POST",
      headers: {
        origin: "https://bi.example",
        host: "bi.example",
        "content-type": "application/json",
      },
      body: JSON.stringify({ mark_all: true, app_user_id: APP_USER_ID }),
    }),
    "true",
    { resolveSession: okSession(), rpc },
  );
  assert.equal(authFieldRes.status, 400);
  assert.deepEqual(await authFieldRes.json(), { ok: false, code: "CLIENT_AUTHORITY_FIELD_FORBIDDEN" });

  // Invalid payloads -> 400
  for (const payload of [
    {},
    { mark_all: false },
    { notification_id: "not-a-uuid" },
    { notification_id: NOTIF_ID, mark_all: true },
  ]) {
    const res = await postWorkerTransferNotificationsRead(
      new Request("https://bi.example/api/direct-entry/worker-profiles/notifications", {
        method: "POST",
        headers: {
          origin: "https://bi.example",
          host: "bi.example",
          "content-type": "application/json",
        },
        body: JSON.stringify(payload),
      }),
      "true",
      { resolveSession: okSession(), rpc },
    );
    assert.equal(res.status, 400, JSON.stringify(payload));
  }

  // Mark one read
  const oneRes = await postWorkerTransferNotificationsRead(
    new Request("https://bi.example/api/direct-entry/worker-profiles/notifications", {
      method: "POST",
      headers: {
        origin: "https://bi.example",
        host: "bi.example",
        "content-type": "application/json",
      },
      body: JSON.stringify({ notification_id: NOTIF_ID }),
    }),
    "true",
    { resolveSession: okSession(), rpc },
  );
  assert.equal(oneRes.status, 200);
  assert.equal(oneRes.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await oneRes.json(), { ok: true, updated_count: 2 });
  assert.deepEqual(calls[0], {
    name: "worker_identity_mark_transfer_notification_read",
    args: {
      p_actor_app_user_id: APP_USER_ID,
      p_notification_id: NOTIF_ID,
    },
  });

  // Mark all read
  const allRes = await postWorkerTransferNotificationsRead(
    new Request("https://bi.example/api/direct-entry/worker-profiles/notifications", {
      method: "POST",
      headers: {
        origin: "https://bi.example",
        host: "bi.example",
        "content-type": "application/json",
      },
      body: JSON.stringify({ mark_all: true }),
    }),
    "true",
    { resolveSession: okSession(), rpc },
  );
  assert.equal(allRes.status, 200);
  assert.deepEqual(calls[1], {
    name: "worker_identity_mark_transfer_notification_read",
    args: {
      p_actor_app_user_id: APP_USER_ID,
      p_notification_id: null,
    },
  });
});

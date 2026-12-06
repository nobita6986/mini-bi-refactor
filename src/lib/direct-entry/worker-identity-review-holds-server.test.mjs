import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  getWorkerReviewHolds,
  postResolveWorkerReviewHold,
} from "./worker-identity-review-holds-server.ts";

const AUTH_SUB = "91000000-0000-4000-8000-000000000001";
const APP_USER_ID = "92000000-0000-4000-8000-000000000001";
const HOLD_ID = "a2000000-0000-4000-8000-000000000001";
const WORKER_ID = "a1000000-0000-4000-8000-000000000001";
const SOURCE_ENTRY_ID = "b1000000-0000-4000-8000-000000000001";
const SOURCE_ENTRY_ID_2 = "b1000000-0000-4000-8000-000000000009";
const TARGET_ENTRY_ID = "b1000000-0000-4000-8000-000000000002";

const listRouteSource = readFileSync(
  new URL("../../app/api/direct-entry/worker-profiles/review-holds/route.ts", import.meta.url),
  "utf8",
);
const resolveRouteSource = readFileSync(
  new URL("../../app/api/direct-entry/worker-profiles/review-holds/[holdId]/resolve/route.ts", import.meta.url),
  "utf8",
);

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

function makeHoldItem(overrides = {}) {
  return {
    hold_id: HOLD_ID,
    hold_status: "OPEN",
    hold_reason: "AMBIGUOUS_MULTI_SOURCE_TRANSFER",
    national_id: "001095000123",
    national_id_masked: "001******123",
    cccd_ref: "CCCD#deadbeef",
    worker_id: WORKER_ID,
    worker_code: "NLD-0000001",
    worker_display_name: "Nguyễn Văn An",
    target_entry_id: TARGET_ENTRY_ID,
    target_employee_code: "hrp-2026-000002",
    target_project_id: "proj_b",
    target_project_name: "Dự án B",
    target_intake_confirmation_status: "PENDING",
    source_entry_ids: [SOURCE_ENTRY_ID],
    source_entries: [
      {
        entry_id: SOURCE_ENTRY_ID,
        employee_code: "hrp-2026-000001",
        project_id: "proj_a",
        project_name: "Dự án A",
        first_work_date: "2026-11-01",
        latest_status: "ON",
        voided: false,
      },
    ],
    active_cross_project_on_count: 1,
    can_confirm_target_now: false,
    source_reconciliation_ids: [],
    resolved_worker_id: null,
    resolved_by_user_id: null,
    resolved_by_display_name: null,
    resolved_at: null,
    resolution_note: null,
    created_at: "2026-12-06T01:00:00Z",
    updated_at: "2026-12-06T01:00:00Z",
    ...overrides,
  };
}

test("review-holds routes enforce Next.js 16 async params, server-only, nodejs, force-dynamic, and flag gate", () => {
  assert.match(listRouteSource, /import "server-only";/);
  assert.match(listRouteSource, /export const runtime = "nodejs";/);
  assert.match(listRouteSource, /export const dynamic = "force-dynamic";/);
  assert.match(listRouteSource, /DIRECT_ENTRY_API_ENABLED !== "true"/);
  assert.match(listRouteSource, /export async function GET\(/);

  assert.match(resolveRouteSource, /import "server-only";/);
  assert.match(resolveRouteSource, /export const runtime = "nodejs";/);
  assert.match(resolveRouteSource, /export const dynamic = "force-dynamic";/);
  assert.match(resolveRouteSource, /DIRECT_ENTRY_API_ENABLED !== "true"/);
  assert.match(resolveRouteSource, /Promise<\{ holdId: string \}>/);
  assert.match(resolveRouteSource, /await context\.params/);
});

test("getWorkerReviewHolds validates gate, query params, staff auth, and projects review holds", async () => {
  const calls = [];
  const holdItem = makeHoldItem();
  const rpc = async (name, args) => {
    calls.push({ name, args });
    return { data: { ok: true, items: [holdItem] }, error: null };
  };

  assert.equal(
    (await getWorkerReviewHolds(new Request("https://bi.example/api/direct-entry/worker-profiles/review-holds"), undefined, {
      resolveSession: okSession(),
      rpc,
    })).status,
    404,
  );

  for (const badUrl of [
    "https://bi.example/api/direct-entry/worker-profiles/review-holds?status=INVALID",
    "https://bi.example/api/direct-entry/worker-profiles/review-holds?limit=0",
    "https://bi.example/api/direct-entry/worker-profiles/review-holds?limit=101",
    "https://bi.example/api/direct-entry/worker-profiles/review-holds?app_user_id=" + APP_USER_ID,
    "https://bi.example/api/direct-entry/worker-profiles/review-holds?status=OPEN&status=ALL",
  ]) {
    const res = await getWorkerReviewHolds(new Request(badUrl), "true", { resolveSession: okSession(), rpc });
    assert.equal(res.status, 400, badUrl);
  }
  assert.equal(calls.length, 0);

  // Unauth 401 & worker portal account 403
  assert.equal(
    (await getWorkerReviewHolds(new Request("https://bi.example/api/direct-entry/worker-profiles/review-holds"), "true", {
      resolveSession: async () => ({ actor: { ok: false, reason: "UNAUTHENTICATED" }, response_headers: {} }),
      rpc,
    })).status,
    401,
  );
  assert.equal(
    (await getWorkerReviewHolds(new Request("https://bi.example/api/direct-entry/worker-profiles/review-holds"), "true", {
      resolveSession: okSession({ worker_account: { worker_account_id: WORKER_ID } }),
      rpc,
    })).status,
    403,
  );

  // Happy path
  const okRes = await getWorkerReviewHolds(
    new Request("https://bi.example/api/direct-entry/worker-profiles/review-holds?status=ALL&limit=25"),
    "true",
    { resolveSession: okSession(), rpc },
  );
  assert.equal(okRes.status, 200);
  assert.equal(okRes.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await okRes.json(), { ok: true, items: [holdItem] });
  assert.deepEqual(calls, [
    {
      name: "worker_identity_list_review_holds",
      args: {
        p_actor_app_user_id: APP_USER_ID,
        p_status: "ALL",
        p_limit: 25,
      },
    },
  ]);

  // Privileged role denial from RPC -> 403 preserving WORKER_REVIEW_HOLD_ACCESS_DENIED
  const deniedRes = await getWorkerReviewHolds(
    new Request("https://bi.example/api/direct-entry/worker-profiles/review-holds"),
    "true",
    {
      resolveSession: okSession(),
      rpc: async () => ({ data: null, error: { code: "42501", message: "WORKER_REVIEW_HOLD_ACCESS_DENIED" } }),
    },
  );
  assert.equal(deniedRes.status, 403);
  assert.deepEqual(await deniedRes.json(), { ok: false, code: "WORKER_REVIEW_HOLD_ACCESS_DENIED" });
});

test("postResolveWorkerReviewHold enforces UUID, CSRF, payload validation, and calls resolve RPC", async () => {
  const calls = [];
  const resolveData = {
    ok: true,
    hold_id: HOLD_ID,
    hold_status: "RESOLVED",
    hold_reason: "AMBIGUOUS_MULTI_SOURCE_TRANSFER",
    resolution: "CONFIRMED_TARGET",
    resolution_note: "Đã xác nhận dự án mới",
    resolved_by_user_id: APP_USER_ID,
    resolved_at: "2026-12-06T02:00:00Z",
    target_entry_id: TARGET_ENTRY_ID,
    target_entry_confirmed: true,
    target_intake_confirmation_status: "CONFIRMED",
    target_intake_confirmed_at: "2026-12-06T02:00:00Z",
    assigned_source_entry_id: null,
    source_current_status: null,
  };
  const rpc = async (name, args) => {
    calls.push({ name, args });
    return { data: resolveData, error: null };
  };
  const makeReq = (body, headers = {}) =>
    new Request(`https://bi.example/api/direct-entry/worker-profiles/review-holds/${HOLD_ID}/resolve`, {
      method: "POST",
      headers: {
        origin: "https://bi.example",
        host: "bi.example",
        "content-type": "application/json",
        ...headers,
      },
      body: JSON.stringify(body),
    });

  // Invalid holdId UUID -> 400
  assert.equal(
    (await postResolveWorkerReviewHold(makeReq({ resolution: "RESOLVED" }), "not-a-uuid", "true", {
      resolveSession: okSession(),
      rpc,
    })).status,
    400,
  );
  // CSRF -> 403
  assert.equal(
    (await postResolveWorkerReviewHold(makeReq({ resolution: "RESOLVED" }, { origin: "https://evil.example" }), HOLD_ID, "true", {
      resolveSession: okSession(),
      rpc,
    })).status,
    403,
  );
  // Client authority field -> 400
  assert.equal(
    (await postResolveWorkerReviewHold(
      makeReq({ resolution: "RESOLVED", app_user_id: APP_USER_ID }),
      HOLD_ID,
      "true",
      { resolveSession: okSession(), rpc },
    )).status,
    400,
  );
  // Invalid resolution / unknown key / non-bool or contradictory confirm_target_entry -> 400
  for (const badBody of [
    { resolution: "NOPE" },
    { resolution: "RESOLVED", confirm_target_entry: "true" },
    { resolution: "RESOLVED", extra: 1 },
    { resolution: "RESOLVED", source_entry_id: SOURCE_ENTRY_ID },
    { resolution: "KEPT_PENDING", confirm_target_entry: true },
    { resolution: "DISMISSED", confirm_target_entry: true },
    { resolution: "CONFIRMED_TARGET", confirm_target_entry: false },
    { resolution: "CONFIRMED_TARGET" },
    { resolution: "ASSIGN_SOURCE" },
    { resolution: "ASSIGN_SOURCE", source_entry_id: "not-a-uuid" },
    { resolution: "ASSIGN_SOURCE", source_entry_id: SOURCE_ENTRY_ID, confirm_target_entry: true },
  ]) {
    const res = await postResolveWorkerReviewHold(makeReq(badBody), HOLD_ID, "true", {
      resolveSession: okSession(),
      rpc,
    });
    assert.equal(res.status, 400, JSON.stringify(badBody));
    assert.deepEqual(await res.json(), { ok: false, code: "WORKER_REVIEW_HOLD_PAYLOAD_INVALID" }, JSON.stringify(badBody));
  }
  assert.equal(calls.length, 0);

  // Happy path
  const okRes = await postResolveWorkerReviewHold(
    makeReq({
      resolution: "CONFIRMED_TARGET",
      note: "  Đã xác nhận dự án mới  ",
      confirm_target_entry: true,
    }),
    HOLD_ID,
    "true",
    { resolveSession: okSession(), rpc },
  );
  assert.equal(okRes.status, 200);
  assert.equal(okRes.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await okRes.json(), resolveData);
  assert.deepEqual(calls, [
    {
      name: "worker_identity_resolve_review_hold",
      args: {
        p_actor_app_user_id: APP_USER_ID,
        p_hold_id: HOLD_ID,
        p_resolution: "CONFIRMED_TARGET",
        p_note: "Đã xác nhận dự án mới",
        p_confirm_target_entry: true,
      },
    },
  ]);

  // 400, 404 & 409 error mapping
  const invalidResolutionRes = await postResolveWorkerReviewHold(makeReq({ resolution: "RESOLVED" }), HOLD_ID, "true", {
    resolveSession: okSession(),
    rpc: async () => ({ data: null, error: { code: "22023", message: "REVIEW_HOLD_RESOLUTION_INVALID" } }),
  });
  assert.equal(invalidResolutionRes.status, 400);
  assert.deepEqual(await invalidResolutionRes.json(), { ok: false, code: "WORKER_REVIEW_HOLD_PAYLOAD_INVALID" });
  assert.equal(
    (await postResolveWorkerReviewHold(makeReq({ resolution: "RESOLVED" }), HOLD_ID, "true", {
      resolveSession: okSession(),
      rpc: async () => ({ data: null, error: { code: "P0002", message: "not found" } }),
    })).status,
    404,
  );
  assert.equal(
    (await postResolveWorkerReviewHold(makeReq({ resolution: "RESOLVED" }), HOLD_ID, "true", {
      resolveSession: okSession(),
      rpc: async () => ({ data: null, error: { code: "PT409", message: "REVIEW_HOLD_ALREADY_RESOLVED" } }),
    })).status,
    409,
  );

  // Fix #1: new SQL error mappings (409 SOURCE_STILL_ACTIVE / TRANSFER_UNRESOLVED, 400 SOURCE_INVALID)
  const stillActiveRes = await postResolveWorkerReviewHold(
    makeReq({ resolution: "CONFIRMED_TARGET", confirm_target_entry: true }),
    HOLD_ID,
    "true",
    {
      resolveSession: okSession(),
      rpc: async () => ({ data: null, error: { code: "PT409", message: "REVIEW_HOLD_SOURCE_STILL_ACTIVE" } }),
    },
  );
  assert.equal(stillActiveRes.status, 409);
  assert.deepEqual(await stillActiveRes.json(), { ok: false, code: "REVIEW_HOLD_SOURCE_STILL_ACTIVE" });

  const unresolvedRes = await postResolveWorkerReviewHold(
    makeReq({ resolution: "DISMISSED", confirm_target_entry: false }),
    HOLD_ID,
    "true",
    {
      resolveSession: okSession(),
      rpc: async () => ({ data: null, error: { code: "PT409", message: "REVIEW_HOLD_TRANSFER_UNRESOLVED" } }),
    },
  );
  assert.equal(unresolvedRes.status, 409);
  assert.deepEqual(await unresolvedRes.json(), { ok: false, code: "REVIEW_HOLD_TRANSFER_UNRESOLVED" });

  const sourceInvalidRes = await postResolveWorkerReviewHold(
    makeReq({ resolution: "ASSIGN_SOURCE", source_entry_id: SOURCE_ENTRY_ID }),
    HOLD_ID,
    "true",
    {
      resolveSession: okSession(),
      rpc: async () => ({ data: null, error: { code: "22023", message: "REVIEW_HOLD_SOURCE_INVALID" } }),
    },
  );
  assert.equal(sourceInvalidRes.status, 400);
  assert.deepEqual(await sourceInvalidRes.json(), { ok: false, code: "WORKER_REVIEW_HOLD_SOURCE_INVALID" });

  // PR #87 R2: SQL PT409 REVIEW_HOLD_SOURCE_CYCLE -> HTTP 409 with exact Vietnamese message
  const cycleRes = await postResolveWorkerReviewHold(
    makeReq({ resolution: "ASSIGN_SOURCE", source_entry_id: SOURCE_ENTRY_ID }),
    HOLD_ID,
    "true",
    {
      resolveSession: okSession(),
      rpc: async () => ({ data: null, error: { code: "PT409", message: "REVIEW_HOLD_SOURCE_CYCLE" } }),
    },
  );
  assert.equal(cycleRes.status, 409);
  assert.equal(cycleRes.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await cycleRes.json(), {
    ok: false,
    code: "REVIEW_HOLD_SOURCE_CYCLE",
    message: "Không thể gắn đợt nguồn này vì sẽ tạo vòng phụ thuộc giữa các đợt chuyển dự án.",
  });
});

test("postResolveWorkerReviewHold routes ASSIGN_SOURCE to worker_identity_assign_review_hold_source and preserves OPEN status on KEPT_PENDING", async () => {
  const calls = [];
  const makeReq = (body) =>
    new Request(`https://bi.example/api/direct-entry/worker-profiles/review-holds/${HOLD_ID}/resolve`, {
      method: "POST",
      headers: {
        origin: "https://bi.example",
        host: "bi.example",
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });

  // 1. ASSIGN_SOURCE when chosen source is still ON (target stays PENDING, PM notified)
  const assignOnData = {
    ok: true,
    hold_id: HOLD_ID,
    hold_status: "RESOLVED",
    hold_reason: "AMBIGUOUS_MULTI_SOURCE_TRANSFER",
    resolution: "ASSIGN_SOURCE",
    resolution_note: "[ASSIGN_SOURCE] Gắn nguồn dự án A",
    resolved_by_user_id: APP_USER_ID,
    resolved_at: "2026-12-06T02:10:00Z",
    target_entry_id: TARGET_ENTRY_ID,
    target_entry_confirmed: false,
    target_intake_confirmation_status: "PENDING",
    target_intake_confirmed_at: null,
    assigned_source_entry_id: SOURCE_ENTRY_ID,
    source_current_status: "ON",
    notifications_enqueued_count: 1,
  };
  const assignOnRes = await postResolveWorkerReviewHold(
    makeReq({ resolution: "ASSIGN_SOURCE", source_entry_id: SOURCE_ENTRY_ID, note: "  Gắn nguồn dự án A  " }),
    HOLD_ID,
    "true",
    {
      resolveSession: okSession(),
      rpc: async (name, args) => {
        calls.push({ name, args });
        return { data: assignOnData, error: null };
      },
    },
  );
  assert.equal(assignOnRes.status, 200);
  assert.deepEqual(await assignOnRes.json(), assignOnData);
  assert.deepEqual(calls[0], {
    name: "worker_identity_assign_review_hold_source",
    args: {
      p_actor_app_user_id: APP_USER_ID,
      p_hold_id: HOLD_ID,
      p_source_entry_id: SOURCE_ENTRY_ID,
      p_note: "Gắn nguồn dự án A",
    },
  });

  // 2. ASSIGN_SOURCE when chosen source is already OFF (immediate confirmation)
  const assignOffData = {
    ok: true,
    hold_id: HOLD_ID,
    hold_status: "RESOLVED",
    hold_reason: "SOURCE_ENTRY_VOIDED",
    resolution: "ASSIGN_SOURCE",
    resolution_note: "[ASSIGN_SOURCE]",
    resolved_by_user_id: APP_USER_ID,
    resolved_at: "2026-12-06T02:12:00Z",
    target_entry_id: TARGET_ENTRY_ID,
    target_entry_confirmed: true,
    target_intake_confirmation_status: "CONFIRMED",
    target_intake_confirmed_at: "2026-12-06T02:12:00Z",
    assigned_source_entry_id: SOURCE_ENTRY_ID_2,
    source_current_status: "OFF",
    notifications_enqueued_count: 0,
  };
  const assignOffRes = await postResolveWorkerReviewHold(
    makeReq({ resolution: "ASSIGN_SOURCE", source_entry_id: SOURCE_ENTRY_ID_2 }),
    HOLD_ID,
    "true",
    {
      resolveSession: okSession(),
      rpc: async () => ({ data: assignOffData, error: null }),
    },
  );
  assert.equal(assignOffRes.status, 200);
  assert.deepEqual(await assignOffRes.json(), assignOffData);

  // 3. KEPT_PENDING keeps hold_status = OPEN with null resolved_at
  const keptPendingData = {
    ok: true,
    hold_id: HOLD_ID,
    hold_status: "OPEN",
    hold_reason: "AMBIGUOUS_MULTI_SOURCE_TRANSFER",
    resolution: "KEPT_PENDING",
    resolution_note: "[KEPT_PENDING] Chờ QLDA xác minh",
    resolved_by_user_id: null,
    resolved_at: null,
    target_entry_id: TARGET_ENTRY_ID,
    target_entry_confirmed: false,
    target_intake_confirmation_status: "PENDING",
    target_intake_confirmed_at: null,
    assigned_source_entry_id: null,
    source_current_status: null,
  };
  const keptRes = await postResolveWorkerReviewHold(
    makeReq({ resolution: "KEPT_PENDING", confirm_target_entry: false, note: "Chờ QLDA xác minh" }),
    HOLD_ID,
    "true",
    {
      resolveSession: okSession(),
      rpc: async () => ({ data: keptPendingData, error: null }),
    },
  );
  assert.equal(keptRes.status, 200);
  assert.deepEqual(await keptRes.json(), keptPendingData);

  // 4. Fail-closed on malformed list item missing source_entries / can_confirm_target_now
  const malformedListRes = await getWorkerReviewHolds(
    new Request("https://bi.example/api/direct-entry/worker-profiles/review-holds"),
    "true",
    {
      resolveSession: okSession(),
      rpc: async () => ({
        data: { ok: true, items: [{ ...makeHoldItem(), source_entries: "bad" }] },
        error: null,
      }),
    },
  );
  assert.equal(malformedListRes.status, 503);

  // 5. Optional additive would_create_cycle projection on source_entries[] (+ fail-closed on non-boolean)
  const holdWithCycleFlags = makeHoldItem({
    source_entry_ids: [SOURCE_ENTRY_ID, SOURCE_ENTRY_ID_2],
    source_entries: [
      {
        entry_id: SOURCE_ENTRY_ID,
        employee_code: "hrp-2026-000001",
        project_id: "proj_a",
        project_name: "Dự án A",
        first_work_date: "2026-11-01",
        latest_status: "ON",
        voided: false,
        would_create_cycle: true,
      },
      {
        entry_id: SOURCE_ENTRY_ID_2,
        employee_code: "hrp-2026-000009",
        project_id: "proj_c",
        project_name: "Dự án C",
        first_work_date: "2026-11-02",
        latest_status: "OFF",
        voided: false,
        would_create_cycle: false,
      },
    ],
  });
  const cycleListRes = await getWorkerReviewHolds(
    new Request("https://bi.example/api/direct-entry/worker-profiles/review-holds"),
    "true",
    {
      resolveSession: okSession(),
      rpc: async () => ({ data: { ok: true, items: [holdWithCycleFlags] }, error: null }),
    },
  );
  assert.equal(cycleListRes.status, 200);
  const cycleListBody = await cycleListRes.json();
  assert.equal(cycleListBody.items[0].source_entries[0].would_create_cycle, true);
  assert.equal(cycleListBody.items[0].source_entries[1].would_create_cycle, false);

  const malformedCycleRes = await getWorkerReviewHolds(
    new Request("https://bi.example/api/direct-entry/worker-profiles/review-holds"),
    "true",
    {
      resolveSession: okSession(),
      rpc: async () => ({
        data: {
          ok: true,
          items: [
            makeHoldItem({
              source_entries: [{ ...makeHoldItem().source_entries[0], would_create_cycle: "yes" }],
            }),
          ],
        },
        error: null,
      }),
    },
  );
  assert.equal(malformedCycleRes.status, 503);
});

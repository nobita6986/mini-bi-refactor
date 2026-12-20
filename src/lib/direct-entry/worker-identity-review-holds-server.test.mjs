import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  executeWorkerReviewHoldsAutoMerge,
  getWorkerReviewHolds,
  postResolveWorkerReviewHold,
  previewWorkerReviewHoldsAutoMerge,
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
const autoMergeRouteSource = readFileSync(
  new URL("../../app/api/direct-entry/worker-profiles/review-holds/auto-merge/route.ts", import.meta.url),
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
        display_name: "Nguyễn Văn An",
        date_of_birth: "1995-08-15",
        gender: "MALE",
        phone: "0901234567",
        address: "Hà Nội",
        national_id_issued_at: "2021-05-01",
        national_id_issued_place: "Cục CSQLHC về TTXH",
        worker_id: WORKER_ID,
      },
    ],
    active_cross_project_on_count: 1,
    active_source_on_count: 1,
    off_source_count: 0,
    unconfirmed_source_count: 0,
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

  assert.match(autoMergeRouteSource, /import "server-only";/);
  assert.match(autoMergeRouteSource, /export const runtime = "nodejs";/);
  assert.match(autoMergeRouteSource, /export const dynamic = "force-dynamic";/);
  assert.match(autoMergeRouteSource, /DIRECT_ENTRY_API_ENABLED !== "true"/);
  assert.match(autoMergeRouteSource, /export async function GET\(/);
  assert.match(autoMergeRouteSource, /export async function POST\(/);
});

test("getWorkerReviewHolds validates gate, query params (incl. offset), staff auth, and projects paginated review holds", async () => {
  const calls = [];
  const holdItem = makeHoldItem();
  const rpc = async (name, args) => {
    calls.push({ name, args });
    return {
      data: {
        ok: true,
        total_count: 243,
        limit: args.p_limit,
        offset: args.p_offset,
        items: [holdItem],
      },
      error: null,
    };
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
    "https://bi.example/api/direct-entry/worker-profiles/review-holds?offset=-1",
    "https://bi.example/api/direct-entry/worker-profiles/review-holds?offset=01",
    "https://bi.example/api/direct-entry/worker-profiles/review-holds?offset=abc",
    "https://bi.example/api/direct-entry/worker-profiles/review-holds?offset=0&offset=50",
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

  // Happy path with explicit status, limit & offset
  const okRes = await getWorkerReviewHolds(
    new Request("https://bi.example/api/direct-entry/worker-profiles/review-holds?status=ALL&limit=25&offset=50"),
    "true",
    { resolveSession: okSession(), rpc },
  );
  assert.equal(okRes.status, 200);
  assert.equal(okRes.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await okRes.json(), {
    ok: true,
    total_count: 243,
    limit: 25,
    offset: 50,
    items: [holdItem],
  });
  assert.deepEqual(calls, [
    {
      name: "worker_identity_list_review_holds_paged",
      args: {
        p_actor_app_user_id: APP_USER_ID,
        p_status: "ALL",
        p_limit: 25,
        p_offset: 50,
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

  // PR #133 additive operator context fields pass through cleanly
  const enrichedItem = makeHoldItem({
    target_first_work_date: "2026-12-16",
    target_created_by_display_name: "Nguyễn Thị Bích Thủy",
    target_recruiter_display_name: "Nguyễn Thị Bích Thủy",
    other_open_holds_for_worker_count: 1,
    source_entries: [
      {
        entry_id: SOURCE_ENTRY_ID,
        employee_code: "hrp-2026-000001",
        project_id: "proj_a",
        project_name: "Dự án A",
        first_work_date: "2026-12-16",
        leave_date: null,
        intake_confirmation_status: "CONFIRMED",
        created_by_display_name: "Nguyễn Quang Hải",
        recruiter_display_name: "Ma Văn Long",
        latest_status: "ON",
        voided: false,
      },
      {
        entry_id: SOURCE_ENTRY_ID_2,
        employee_code: "hrp-2026-000000",
        project_id: "proj_old",
        project_name: "Dự án Cũ",
        first_work_date: "2026-11-01",
        leave_date: "2026-12-15",
        intake_confirmation_status: "CONFIRMED",
        created_by_display_name: "Hoàng Văn Khánh",
        recruiter_display_name: "Hoàng Văn Khánh",
        latest_status: "OFF",
        voided: false,
      },
    ],
  });
  const enrichedRes = await getWorkerReviewHolds(
    new Request("https://bi.example/api/direct-entry/worker-profiles/review-holds?status=OPEN"),
    "true",
    {
      resolveSession: okSession(),
      rpc: async () => ({
        data: { ok: true, total_count: 1, limit: 50, offset: 0, items: [enrichedItem] },
        error: null,
      }),
    },
  );
  assert.equal(enrichedRes.status, 200);
  const enrichedJson = await enrichedRes.json();
  assert.equal(enrichedJson.items[0].target_first_work_date, "2026-12-16");
  assert.equal(enrichedJson.items[0].target_created_by_display_name, "Nguyễn Thị Bích Thủy");
  assert.equal(enrichedJson.items[0].other_open_holds_for_worker_count, 1);
  assert.equal(enrichedJson.items[0].source_entries[0].created_by_display_name, "Nguyễn Quang Hải");
  assert.equal(enrichedJson.items[0].source_entries[1].leave_date, "2026-12-15");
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

  // 4. Fail-closed on malformed list item missing source_entries / total_count
  const malformedListRes = await getWorkerReviewHolds(
    new Request("https://bi.example/api/direct-entry/worker-profiles/review-holds"),
    "true",
    {
      resolveSession: okSession(),
      rpc: async () => ({
        data: { ok: true, total_count: 1, limit: 50, offset: 0, items: [{ ...makeHoldItem(), source_entries: "bad" }] },
        error: null,
      }),
    },
  );
  assert.equal(malformedListRes.status, 503);

  const missingTotalRes = await getWorkerReviewHolds(
    new Request("https://bi.example/api/direct-entry/worker-profiles/review-holds"),
    "true",
    {
      resolveSession: okSession(),
      rpc: async () => ({
        data: { ok: true, items: [makeHoldItem()] },
        error: null,
      }),
    },
  );
  assert.equal(missingTotalRes.status, 503);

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
      rpc: async () => ({
        data: { ok: true, total_count: 1, limit: 50, offset: 0, items: [holdWithCycleFlags] },
        error: null,
      }),
    },
  );
  assert.equal(cycleListRes.status, 200);
  const cycleListBody = await cycleListRes.json();
  assert.equal(cycleListBody.total_count, 1);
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
          total_count: 1,
          limit: 50,
          offset: 0,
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

test("postResolveWorkerReviewHold supports RECONCILE_MERGE validation, RPC routing, and legacy merge error mappings", async () => {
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

  const calls = [];
  const mergeData = {
    ok: true,
    hold_id: HOLD_ID,
    hold_status: "RESOLVED",
    hold_reason: "LEGACY_IDENTITY_CONFLICT",
    resolution: "RECONCILE_MERGE",
    resolution_note: "[RECONCILE_MERGE] Đã gộp 2 hồ sơ cũ",
    resolved_by_user_id: APP_USER_ID,
    resolved_at: "2026-12-06T03:00:00Z",
    worker_id: WORKER_ID,
    worker_code: "NLD-0000123",
    created_profile: true,
    attached_entry_ids: [SOURCE_ENTRY_ID, SOURCE_ENTRY_ID_2],
    attached_count: 2,
    aliases_created_count: 2,
  };
  const rpc = async (name, args) => {
    calls.push({ name, args });
    return { data: mergeData, error: null };
  };

  // Invalid RECONCILE_MERGE payloads -> 400 before RPC
  for (const badBody of [
    { resolution: "RECONCILE_MERGE", entry_ids: [], profile_mode: "CREATE_NEW", display_name: "An" },
    { resolution: "RECONCILE_MERGE", entry_ids: [SOURCE_ENTRY_ID, SOURCE_ENTRY_ID], profile_mode: "CREATE_NEW", display_name: "An" },
    { resolution: "RECONCILE_MERGE", entry_ids: ["not-uuid"], profile_mode: "CREATE_NEW", display_name: "An" },
    { resolution: "RECONCILE_MERGE", entry_ids: [SOURCE_ENTRY_ID], profile_mode: "INVALID", display_name: "An" },
    { resolution: "RECONCILE_MERGE", entry_ids: [SOURCE_ENTRY_ID], profile_mode: "CREATE_NEW" },
    { resolution: "RECONCILE_MERGE", entry_ids: [SOURCE_ENTRY_ID], profile_mode: "CREATE_NEW", display_name: "An", existing_worker_id: WORKER_ID },
    { resolution: "RECONCILE_MERGE", entry_ids: [SOURCE_ENTRY_ID], profile_mode: "USE_EXISTING" },
    { resolution: "RECONCILE_MERGE", entry_ids: [SOURCE_ENTRY_ID], profile_mode: "CREATE_NEW", display_name: "An", date_of_birth: "2026-02-30" },
    { resolution: "RECONCILE_MERGE", entry_ids: [SOURCE_ENTRY_ID], profile_mode: "CREATE_NEW", display_name: "An", national_id_issued_at: "14/10/2021" },
    { resolution: "RECONCILE_MERGE", entry_ids: [SOURCE_ENTRY_ID], profile_mode: "CREATE_NEW", display_name: "An", gender: "UNKNOWN" },
    { resolution: "RECONCILE_MERGE", entry_ids: [SOURCE_ENTRY_ID], profile_mode: "CREATE_NEW", display_name: "An", source_entry_id: SOURCE_ENTRY_ID },
    { resolution: "RESOLVED", entry_ids: [SOURCE_ENTRY_ID] },
  ]) {
    const res = await postResolveWorkerReviewHold(makeReq(badBody), HOLD_ID, "true", {
      resolveSession: okSession(),
      rpc,
    });
    assert.equal(res.status, 400, JSON.stringify(badBody));
    assert.deepEqual(await res.json(), { ok: false, code: "WORKER_REVIEW_HOLD_PAYLOAD_INVALID" }, JSON.stringify(badBody));
  }
  assert.equal(calls.length, 0);

  // Happy path CREATE_NEW
  const createRes = await postResolveWorkerReviewHold(
    makeReq({
      resolution: "RECONCILE_MERGE",
      entry_ids: [SOURCE_ENTRY_ID, SOURCE_ENTRY_ID_2],
      profile_mode: "CREATE_NEW",
      display_name: "  Nguyễn   Văn An ",
      date_of_birth: "1995-08-15",
      gender: "MALE",
      phone: " 0901234567 ",
      address: " Hà Nội ",
      national_id_issued_at: "2021-05-01",
      national_id_issued_place: " Cục CSQLHC về TTXH ",
      note: " Đã gộp 2 hồ sơ cũ ",
    }),
    HOLD_ID,
    "true",
    { resolveSession: okSession(), rpc },
  );
  assert.equal(createRes.status, 200);
  assert.deepEqual(await createRes.json(), mergeData);
  assert.deepEqual(calls[0], {
    name: "worker_identity_reconcile_legacy_hold",
    args: {
      p_actor_app_user_id: APP_USER_ID,
      p_hold_id: HOLD_ID,
      p_entry_ids: [SOURCE_ENTRY_ID, SOURCE_ENTRY_ID_2],
      p_profile_mode: "CREATE_NEW",
      p_existing_worker_id: null,
      p_display_name: "Nguyễn Văn An",
      p_date_of_birth: "1995-08-15",
      p_gender: "MALE",
      p_phone: "0901234567",
      p_address: "Hà Nội",
      p_national_id_issued_at: "2021-05-01",
      p_national_id_issued_place: "Cục CSQLHC về TTXH",
      p_note: "Đã gộp 2 hồ sơ cũ",
    },
  });

  // Happy path USE_EXISTING
  const existingRes = await postResolveWorkerReviewHold(
    makeReq({
      resolution: "RECONCILE_MERGE",
      entry_ids: [SOURCE_ENTRY_ID],
      profile_mode: "USE_EXISTING",
      existing_worker_id: WORKER_ID,
    }),
    HOLD_ID,
    "true",
    {
      resolveSession: okSession(),
      rpc: async (name, args) => {
        calls.push({ name, args });
        return { data: { ...mergeData, created_profile: false, attached_entry_ids: [SOURCE_ENTRY_ID], attached_count: 1, aliases_created_count: 1 }, error: null };
      },
    },
  );
  assert.equal(existingRes.status, 200);
  assert.equal(calls[1].args.p_profile_mode, "USE_EXISTING");
  assert.equal(calls[1].args.p_existing_worker_id, WORKER_ID);

  // Error mappings for RECONCILE_MERGE & bare MERGED on legacy hold
  for (const [sqlError, expectedStatus, expectedCode, body] of [
    [
      { code: "PT409", message: "WORKER_IDENTITY_DUPLICATE_CCCD" },
      409,
      "WORKER_IDENTITY_DUPLICATE_CCCD",
      { resolution: "RECONCILE_MERGE", entry_ids: [SOURCE_ENTRY_ID], profile_mode: "CREATE_NEW", display_name: "An" },
    ],
    [
      { code: "PT409", message: "REVIEW_HOLD_ENTRY_ALREADY_LINKED" },
      409,
      "REVIEW_HOLD_ENTRY_ALREADY_LINKED",
      { resolution: "RECONCILE_MERGE", entry_ids: [SOURCE_ENTRY_ID], profile_mode: "CREATE_NEW", display_name: "An" },
    ],
    [
      { code: "22023", message: "REVIEW_HOLD_LEGACY_MERGE_REQUIRED" },
      400,
      "WORKER_REVIEW_HOLD_LEGACY_MERGE_REQUIRED",
      { resolution: "MERGED" },
    ],
    [
      { code: "P0002", message: "WORKER_PROFILE_NOT_FOUND" },
      404,
      "WORKER_PROFILE_NOT_FOUND",
      { resolution: "RECONCILE_MERGE", entry_ids: [SOURCE_ENTRY_ID], profile_mode: "USE_EXISTING", existing_worker_id: WORKER_ID },
    ],
  ]) {
    const errRes = await postResolveWorkerReviewHold(makeReq(body), HOLD_ID, "true", {
      resolveSession: okSession(),
      rpc: async () => ({ data: null, error: sqlError }),
    });
    assert.equal(errRes.status, expectedStatus, expectedCode);
    assert.deepEqual(await errRes.json(), { ok: false, code: expectedCode }, expectedCode);
  }
});

test("review-holds server projects existing_canonical_worker_*, partial/full RECONCILE_MERGE fields, and maps 409 REVIEW_HOLD_LEGACY_UNRESOLVED", async () => {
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

  // 1. GET /review-holds projects optional existing_canonical_worker_id / existing_canonical_worker_code
  const holdWithExistingCanonical = makeHoldItem({
    hold_reason: "LEGACY_IDENTITY_CONFLICT",
    existing_canonical_worker_id: WORKER_ID,
    existing_canonical_worker_code: "NLD-0000123",
  });
  const listRes = await getWorkerReviewHolds(
    new Request("https://bi.example/api/direct-entry/worker-profiles/review-holds"),
    "true",
    {
      resolveSession: okSession(),
      rpc: async () => ({
        data: {
          ok: true,
          total_count: 1,
          limit: 50,
          offset: 0,
          items: [holdWithExistingCanonical],
        },
        error: null,
      }),
    },
  );
  assert.equal(listRes.status, 200);
  const listBody = await listRes.json();
  assert.equal(listBody.items[0].existing_canonical_worker_id, WORKER_ID);
  assert.equal(listBody.items[0].existing_canonical_worker_code, "NLD-0000123");

  // Fail-closed on malformed existing_canonical_worker_* values
  for (const badOverrides of [
    { existing_canonical_worker_id: "not-a-uuid" },
    { existing_canonical_worker_code: "BAD-123" },
  ]) {
    const badRes = await getWorkerReviewHolds(
      new Request("https://bi.example/api/direct-entry/worker-profiles/review-holds"),
      "true",
      {
        resolveSession: okSession(),
        rpc: async () => ({
          data: {
            ok: true,
            total_count: 1,
            limit: 50,
            offset: 0,
            items: [makeHoldItem(badOverrides)],
          },
          error: null,
        }),
      },
    );
    assert.equal(badRes.status, 503, JSON.stringify(badOverrides));
  }

  // 2. Partial RECONCILE_MERGE returns hold_status: "OPEN", remaining_entry_ids, remaining_count: 1, account_links_created_count: 0
  const partialData = {
    ok: true,
    hold_id: HOLD_ID,
    hold_status: "OPEN",
    hold_reason: "LEGACY_IDENTITY_CONFLICT",
    resolution: "RECONCILE_MERGE",
    resolution_note: "[RECONCILE_PARTIAL] Đã gắn 1 đợt",
    resolved_by_user_id: null,
    resolved_at: null,
    worker_id: WORKER_ID,
    worker_code: "NLD-0000123",
    created_profile: true,
    attached_entry_ids: [SOURCE_ENTRY_ID],
    attached_count: 1,
    aliases_created_count: 1,
    remaining_entry_ids: [SOURCE_ENTRY_ID_2],
    remaining_count: 1,
    account_links_created_count: 0,
  };
  const partialRes = await postResolveWorkerReviewHold(
    makeReq({
      resolution: "RECONCILE_MERGE",
      entry_ids: [SOURCE_ENTRY_ID],
      profile_mode: "CREATE_NEW",
      display_name: "Nguyễn Văn An",
    }),
    HOLD_ID,
    "true",
    {
      resolveSession: okSession(),
      rpc: async () => ({ data: partialData, error: null }),
    },
  );
  assert.equal(partialRes.status, 200);
  assert.deepEqual(await partialRes.json(), partialData);

  // 3. Full RECONCILE_MERGE returns hold_status: "RESOLVED", remaining_count: 0, account_links_created_count: 2
  const fullData = {
    ok: true,
    hold_id: HOLD_ID,
    hold_status: "RESOLVED",
    hold_reason: "LEGACY_IDENTITY_CONFLICT",
    resolution: "RECONCILE_MERGE",
    resolution_note: "[RECONCILE_MERGE]",
    resolved_by_user_id: APP_USER_ID,
    resolved_at: "2026-12-06T03:05:00Z",
    worker_id: WORKER_ID,
    worker_code: "NLD-0000123",
    created_profile: false,
    attached_entry_ids: [SOURCE_ENTRY_ID_2],
    attached_count: 1,
    aliases_created_count: 1,
    remaining_entry_ids: [],
    remaining_count: 0,
    account_links_created_count: 2,
  };
  const fullRes = await postResolveWorkerReviewHold(
    makeReq({
      resolution: "RECONCILE_MERGE",
      entry_ids: [SOURCE_ENTRY_ID_2],
      profile_mode: "USE_EXISTING",
      existing_worker_id: WORKER_ID,
    }),
    HOLD_ID,
    "true",
    {
      resolveSession: okSession(),
      rpc: async () => ({ data: fullData, error: null }),
    },
  );
  assert.equal(fullRes.status, 200);
  assert.deepEqual(await fullRes.json(), fullData);

  // Fail-closed on malformed partial/account-link fields in RECONCILE_MERGE result
  for (const badMergeOverrides of [
    { remaining_entry_ids: ["not-a-uuid"] },
    { remaining_count: -1 },
    { account_links_created_count: "2" },
  ]) {
    const badMergeRes = await postResolveWorkerReviewHold(
      makeReq({
        resolution: "RECONCILE_MERGE",
        entry_ids: [SOURCE_ENTRY_ID_2],
        profile_mode: "USE_EXISTING",
        existing_worker_id: WORKER_ID,
      }),
      HOLD_ID,
      "true",
      {
        resolveSession: okSession(),
        rpc: async () => ({ data: { ...fullData, ...badMergeOverrides }, error: null }),
      },
    );
    assert.equal(badMergeRes.status, 503, JSON.stringify(badMergeOverrides));
  }

  // 4. SQL PT409 REVIEW_HOLD_LEGACY_UNRESOLVED -> HTTP 409 with exact Vietnamese message
  const legacyUnresolvedRes = await postResolveWorkerReviewHold(
    makeReq({ resolution: "RESOLVED", confirm_target_entry: false }),
    HOLD_ID,
    "true",
    {
      resolveSession: okSession(),
      rpc: async () => ({
        data: null,
        error: { code: "PT409", message: "REVIEW_HOLD_LEGACY_UNRESOLVED" },
      }),
    },
  );
  assert.equal(legacyUnresolvedRes.status, 409);
  assert.equal(legacyUnresolvedRes.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await legacyUnresolvedRes.json(), {
    ok: false,
    code: "REVIEW_HOLD_LEGACY_UNRESOLVED",
    message: "Không thể đóng phiếu khi vẫn còn đợt làm việc chưa gắn hồ sơ gốc (NLD-).",
  });
});

test("review-holds server projects R3 per-field merge proposals, entry field_candidates/created_at, and RECONCILE_MERGE field_provenance", async () => {
  const holdWithMergeProposal = makeHoldItem({
    hold_reason: "LEGACY_IDENTITY_CONFLICT",
    proposed_fields: {
      display_name: "Nguyễn Văn An",
      date_of_birth: "1995-05-20",
      phone: null,
    },
    proposed_field_provenance: {
      display_name: {
        source_entry_id: SOURCE_ENTRY_ID,
        source_employee_code: "hrp-2026-000101",
        chosen_at: "2026-12-06T03:00:00.000000Z",
        first_work_date: "2026-01-01",
        entry_created_at: "2026-01-01T00:00:00.000000Z",
        value: "Nguyễn Văn An",
      },
    },
    source_entries: [
      {
        entry_id: SOURCE_ENTRY_ID,
        employee_code: "hrp-2026-000101",
        project_id: "proj-a",
        project_name: "Dự án A",
        first_work_date: "2026-01-01",
        created_at: "2026-01-01T00:00:00.000000Z",
        latest_status: "OFF",
        voided: false,
        field_candidates: {
          display_name: {
            value: "Nguyễn Văn An",
            last_modified_at: "2026-12-06T03:00:00.000000Z",
            selected: true,
          },
          phone: {
            value: null,
            last_modified_at: null,
            selected: false,
          },
        },
      },
    ],
  });

  const listRes = await getWorkerReviewHolds(
    new Request("https://bi.example/api/direct-entry/worker-profiles/review-holds"),
    "true",
    {
      resolveSession: okSession(),
      rpc: async () => ({
        data: {
          ok: true,
          total_count: 1,
          limit: 50,
          offset: 0,
          items: [holdWithMergeProposal],
        },
        error: null,
      }),
    },
  );
  assert.equal(listRes.status, 200);
  const listBody = await listRes.json();
  assert.deepEqual(listBody.items[0].proposed_fields, holdWithMergeProposal.proposed_fields);
  assert.deepEqual(
    listBody.items[0].proposed_field_provenance,
    holdWithMergeProposal.proposed_field_provenance,
  );
  assert.equal(listBody.items[0].source_entries[0].created_at, "2026-01-01T00:00:00.000000Z");
  assert.equal(
    listBody.items[0].source_entries[0].field_candidates.display_name.selected,
    true,
  );

  // Malformed proposed_fields / field_candidates / field_provenance fail closed (503)
  const badListRes = await getWorkerReviewHolds(
    new Request("https://bi.example/api/direct-entry/worker-profiles/review-holds"),
    "true",
    {
      resolveSession: okSession(),
      rpc: async () => ({
        data: {
          ok: true,
          total_count: 1,
          limit: 50,
          offset: 0,
          items: [
            makeHoldItem({
              proposed_fields: { display_name: 123 },
            }),
          ],
        },
        error: null,
      }),
    },
  );
  assert.equal(badListRes.status, 503);

  const mergeWithProvenance = {
    ok: true,
    hold_id: HOLD_ID,
    hold_status: "RESOLVED",
    hold_reason: "LEGACY_IDENTITY_CONFLICT",
    resolution: "RECONCILE_MERGE",
    resolution_note: "[RECONCILE_MERGE]",
    resolved_by_user_id: APP_USER_ID,
    resolved_at: "2026-12-07T03:05:00Z",
    worker_id: WORKER_ID,
    worker_code: "NLD-0000123",
    created_profile: true,
    attached_entry_ids: [SOURCE_ENTRY_ID],
    attached_count: 1,
    aliases_created_count: 1,
    remaining_entry_ids: [],
    remaining_count: 0,
    account_links_created_count: 1,
    field_provenance: {
      display_name: {
        source_kind: "EPISODE_SELECTION",
        source_entry_id: SOURCE_ENTRY_ID,
        source_employee_code: "hrp-2026-000101",
        chosen_at: "2026-12-06T03:00:00.000000Z",
        first_work_date: "2026-01-01",
        entry_created_at: "2026-01-01T00:00:00.000000Z",
        value: "Nguyễn Văn An",
      },
      phone: { source_kind: "EMPTY", value: null },
    },
  };

  const mergeRes = await postResolveWorkerReviewHold(
    new Request(`https://bi.example/api/direct-entry/worker-profiles/review-holds/${HOLD_ID}/resolve`, {
      method: "POST",
      headers: {
        origin: "https://bi.example",
        host: "bi.example",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        resolution: "RECONCILE_MERGE",
        entry_ids: [SOURCE_ENTRY_ID],
        profile_mode: "CREATE_NEW",
        display_name: "Nguyễn Văn An",
      }),
    }),
    HOLD_ID,
    "true",
    {
      resolveSession: okSession(),
      rpc: async () => ({ data: mergeWithProvenance, error: null }),
    },
  );
  assert.equal(mergeRes.status, 200);
  assert.deepEqual(await mergeRes.json(), mergeWithProvenance);
});

test("postResolveWorkerReviewHold maps SQL PT409 REVIEW_HOLD_ACCOUNT_CONFLICT to 409 with Vietnamese message", async () => {
  const res = await postResolveWorkerReviewHold(
    new Request(`https://bi.example/api/direct-entry/worker-profiles/review-holds/${HOLD_ID}/resolve`, {
      method: "POST",
      headers: {
        origin: "https://bi.example",
        host: "bi.example",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        resolution: "RECONCILE_MERGE",
        entry_ids: [SOURCE_ENTRY_ID],
        profile_mode: "USE_EXISTING",
        existing_worker_id: WORKER_ID,
      }),
    }),
    HOLD_ID,
    "true",
    {
      resolveSession: okSession(),
      rpc: async () => ({
        data: null,
        error: { code: "PT409", message: "REVIEW_HOLD_ACCOUNT_CONFLICT" },
      }),
    },
  );
  assert.equal(res.status, 409);
  assert.equal(res.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await res.json(), {
    ok: false,
    code: "REVIEW_HOLD_ACCOUNT_CONFLICT",
    message:
      "Không thể đóng phiếu đối chiếu vì tài khoản Cổng NLĐ đang có đợt làm việc đã xác minh thuộc hồ sơ NLĐ khác.",
  });
});

test("previewWorkerReviewHoldsAutoMerge & executeWorkerReviewHoldsAutoMerge enforce guards, RPC contract, and zero-PII projection", async () => {
  const previewUrl = "https://bi.example/api/direct-entry/worker-profiles/review-holds/auto-merge";
  const calls = [];
  const samplePreviewRpc = {
    ok: true,
    dry_run: true,
    total_open_legacy_holds: 4,
    transfer_holds_untouched_count: 2,
    eligible_count: 2,
    needs_manual_count: 2,
    merged_count: 0,
    created_profiles_count: 0,
    reused_profiles_count: 0,
    attached_entries_count: 0,
    account_links_created_count: 0,
    skipped_count: 2,
    remaining_open_holds_count: 6,
    remaining_by_reason: {
      LEGACY_IDENTITY_CONFLICT: 3,
      LEGACY_MISSING_DOB: 1,
      AMBIGUOUS_MULTI_SOURCE_TRANSFER: 2,
    },
    eligible_items: [
      {
        hold_id: HOLD_ID,
        hold_reason: "LEGACY_IDENTITY_CONFLICT",
        cccd_masked: "001******123",
        cccd_ref: "CCCD#deadbeef",
        profile_mode: "CREATE_NEW",
        existing_worker_id: null,
        existing_worker_code: null,
        unlinked_entry_count: 2,
        active_entry_count: 2,
        national_id: "001095000123",
        display_name: "PII Should Strip",
      },
    ],
    merged_items: [],
    skipped_items: [
      {
        hold_id: "a2000000-0000-4000-8000-000000000002",
        hold_reason: "LEGACY_IDENTITY_CONFLICT",
        cccd_masked: "001******456",
        cccd_ref: "CCCD#cafebabe",
        reason: "ACCOUNT_LINK_CONFLICT",
        acct_reason: "ACCOUNT_HAS_OTHER_PROFILE_VERIFIED_LINK",
        phone: "0901234567",
      },
    ],
    extra_pii_leak: "001095000123",
  };

  // GET gate & query validation
  assert.equal(
    (await previewWorkerReviewHoldsAutoMerge(new Request(previewUrl), undefined, {
      resolveSession: okSession(),
    })).status,
    404,
  );
  for (const badUrl of [
    `${previewUrl}?dry_run=false`,
    `${previewUrl}?foo=bar`,
    `${previewUrl}?foo=1&foo=2`,
  ]) {
    const res = await previewWorkerReviewHoldsAutoMerge(new Request(badUrl), "true", {
      resolveSession: okSession(),
      rpc: async () => {
        throw new Error("should not call RPC");
      },
    });
    assert.equal(res.status, 400, badUrl);
    assert.deepEqual(await res.json(), { ok: false, code: "WORKER_REVIEW_HOLD_QUERY_INVALID" });
  }

  // GET auth 401 / 403 (worker account & RPC 42501)
  assert.equal(
    (await previewWorkerReviewHoldsAutoMerge(new Request(previewUrl), "true", {
      resolveSession: async () => ({ actor: { ok: false, reason: "UNAUTHENTICATED" }, response_headers: {} }),
    })).status,
    401,
  );
  assert.equal(
    (await previewWorkerReviewHoldsAutoMerge(new Request(previewUrl), "true", {
      resolveSession: okSession({ worker_account: { worker_account_id: WORKER_ID } }),
    })).status,
    403,
  );
  const previewDenied = await previewWorkerReviewHoldsAutoMerge(new Request(previewUrl), "true", {
    resolveSession: okSession(),
    rpc: async () => ({ data: null, error: { code: "42501", message: "WORKER_REVIEW_HOLD_ACCESS_DENIED" } }),
  });
  assert.equal(previewDenied.status, 403);
  assert.deepEqual(await previewDenied.json(), { ok: false, code: "WORKER_REVIEW_HOLD_ACCESS_DENIED" });

  // GET happy path + strict zero-PII projection
  const previewRes = await previewWorkerReviewHoldsAutoMerge(new Request(previewUrl), "true", {
    resolveSession: okSession(),
    rpc: async (name, args) => {
      calls.push({ name, args });
      return { data: samplePreviewRpc, error: null };
    },
  });
  assert.equal(previewRes.status, 200);
  assert.equal(previewRes.headers.get("cache-control"), "private, no-store");
  const previewJson = await previewRes.json();
  assert.equal(previewJson.eligible_count, 2);
  assert.equal(previewJson.needs_manual_count, 2);
  assert.equal(previewJson.transfer_holds_untouched_count, 2);
  assert.equal("extra_pii_leak" in previewJson, false);
  assert.equal("national_id" in previewJson.eligible_items[0], false);
  assert.equal("display_name" in previewJson.eligible_items[0], false);
  assert.equal("phone" in previewJson.skipped_items[0], false);
  assert.deepEqual(calls[0], {
    name: "worker_identity_auto_merge_legacy_holds",
    args: {
      p_actor_app_user_id: APP_USER_ID,
      p_dry_run: true,
      p_note: null,
    },
  });

  // GET fail-closed on dry_run mismatch or malformed projection -> 503
  assert.equal(
    (await previewWorkerReviewHoldsAutoMerge(new Request(previewUrl), "true", {
      resolveSession: okSession(),
      rpc: async () => ({ data: { ...samplePreviewRpc, dry_run: false }, error: null }),
    })).status,
    503,
  );

  // POST guards
  const makePostReq = (body, headers = {}, rawBody) =>
    new Request(previewUrl, {
      method: "POST",
      headers: {
        origin: "https://bi.example",
        host: "bi.example",
        ...(rawBody === undefined && body === undefined ? {} : { "content-type": "application/json" }),
        ...headers,
      },
      ...(rawBody !== undefined
        ? { body: rawBody }
        : body !== undefined
          ? { body: JSON.stringify(body) }
          : {}),
    });

  assert.equal(
    (await executeWorkerReviewHoldsAutoMerge(makePostReq({}), undefined, {
      resolveSession: okSession(),
    })).status,
    404,
  );
  assert.equal(
    (await executeWorkerReviewHoldsAutoMerge(makePostReq({}, { origin: "https://evil.example" }), "true", {
      resolveSession: okSession(),
    })).status,
    403,
  );
  assert.equal(
    (await executeWorkerReviewHoldsAutoMerge(
      makePostReq({}, { "content-type": "text/plain" }, "{}"),
      "true",
      { resolveSession: okSession() },
    )).status,
    400,
  );
  assert.equal(
    (await executeWorkerReviewHoldsAutoMerge(makePostReq({ app_user_id: APP_USER_ID }), "true", {
      resolveSession: okSession(),
    })).status,
    400,
  );
  for (const badPayload of [
    { extra: 1 },
    { note: 123 },
    { note: "x".repeat(1001) },
    { note: "line1\u0007line2" },
    ["array"],
  ]) {
    const res = await executeWorkerReviewHoldsAutoMerge(makePostReq(badPayload), "true", {
      resolveSession: okSession(),
    });
    assert.equal(res.status, 400, JSON.stringify(badPayload));
    assert.deepEqual(await res.json(), { ok: false, code: "WORKER_REVIEW_HOLD_PAYLOAD_INVALID" });
  }

  // POST unauthorized RPC 403
  const execDenied = await executeWorkerReviewHoldsAutoMerge(makePostReq({}), "true", {
    resolveSession: okSession(),
    rpc: async () => ({ data: null, error: { code: "42501", message: "WORKER_REVIEW_HOLD_ACCESS_DENIED" } }),
  });
  assert.equal(execDenied.status, 403);

  // POST happy path with empty body AND with trimmed note
  const sampleExecuteRpc = {
    ok: true,
    dry_run: false,
    total_open_legacy_holds: 4,
    transfer_holds_untouched_count: 2,
    eligible_count: 2,
    needs_manual_count: 2,
    merged_count: 2,
    created_profiles_count: 1,
    reused_profiles_count: 1,
    attached_entries_count: 4,
    account_links_created_count: 1,
    skipped_count: 2,
    remaining_open_holds_count: 4,
    remaining_by_reason: {
      LEGACY_IDENTITY_CONFLICT: 2,
      AMBIGUOUS_MULTI_SOURCE_TRANSFER: 2,
    },
    eligible_items: [],
    merged_items: [
      {
        hold_id: HOLD_ID,
        hold_reason: "LEGACY_IDENTITY_CONFLICT",
        cccd_masked: "001******123",
        cccd_ref: "CCCD#deadbeef",
        profile_mode: "CREATE_NEW",
        created_profile: true,
        worker_id: WORKER_ID,
        worker_code: "NLD-0000123",
        attached_count: 2,
        aliases_created_count: 2,
        account_links_created_count: 1,
        national_id: "001095000123",
      },
    ],
    skipped_items: [
      {
        hold_id: "a2000000-0000-4000-8000-000000000002",
        hold_reason: "LEGACY_MISSING_DOB",
        cccd_masked: "001******789",
        cccd_ref: "CCCD#11223344",
        reason: "MISSING_DISPLAY_NAME",
        acct_reason: null,
      },
    ],
  };

  const emptyPostRes = await executeWorkerReviewHoldsAutoMerge(makePostReq(undefined), "true", {
    resolveSession: okSession(),
    rpc: async (name, args) => {
      calls.push({ name, args });
      return { data: sampleExecuteRpc, error: null };
    },
  });
  assert.equal(emptyPostRes.status, 200);
  assert.equal(calls[1].args.p_dry_run, false);
  assert.equal(calls[1].args.p_note, null);

  const notePostRes = await executeWorkerReviewHoldsAutoMerge(
    makePostReq({ note: "  Gộp tự động đợt R4  " }),
    "true",
    {
      resolveSession: okSession(),
      rpc: async (name, args) => {
        calls.push({ name, args });
        return { data: sampleExecuteRpc, error: null };
      },
    },
  );
  assert.equal(notePostRes.status, 200);
  assert.equal(notePostRes.headers.get("cache-control"), "private, no-store");
  const notePostJson = await notePostRes.json();
  assert.equal(notePostJson.merged_count, 2);
  assert.equal(notePostJson.remaining_open_holds_count, 4);
  assert.equal("national_id" in notePostJson.merged_items[0], false);
  assert.equal(calls[2].args.p_dry_run, false);
  assert.equal(calls[2].args.p_note, "Gộp tự động đợt R4");
});

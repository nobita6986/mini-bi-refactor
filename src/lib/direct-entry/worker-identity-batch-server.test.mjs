import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  postWorkerProfileBatchCommit,
  postWorkerProfileBatchPreview,
} from "./worker-identity-batch-server.ts";

const AUTH_SUB = "91000000-0000-4000-8000-000000000001";
const APP_USER_ID = "92000000-0000-4000-8000-000000000001";
const WORKER_ID = "a1000000-0000-4000-8000-000000000001";
const ENTRY_ID = "b1000000-0000-4000-8000-000000000001";
const SUBMISSION_ID = "c1000000-0000-4000-8000-000000000001";
const RECRUITER_ID = "d1000000-0000-4000-8000-000000000001";

const previewRouteSource = readFileSync(
  new URL("../../app/api/direct-entry/worker-profiles/batch-preview/route.ts", import.meta.url),
  "utf8",
);
const commitRouteSource = readFileSync(
  new URL("../../app/api/direct-entry/worker-profiles/batch-commit/route.ts", import.meta.url),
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

function postJson(path, body, headers = {}) {
  return new Request(`https://bi.example${path}`, {
    method: "POST",
    headers: {
      origin: "https://bi.example",
      host: "bi.example",
      "content-type": "application/json",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

test("batch-preview and batch-commit routes enforce server-only, nodejs, force-dynamic, and feature flag", () => {
  for (const src of [previewRouteSource, commitRouteSource]) {
    assert.match(src, /import "server-only";/);
    assert.match(src, /export const runtime = "nodejs";/);
    assert.match(src, /export const dynamic = "force-dynamic";/);
    assert.match(src, /DIRECT_ENTRY_API_ENABLED !== "true"/);
    assert.match(src, /export async function POST\(/);
  }
});

test("postWorkerProfileBatchPreview enforces flag, CSRF, staff auth, and projects RPC rows", async () => {
  const calls = [];
  const previewRow = {
    row_index: 0,
    national_id_normalized: "001095000123",
    status: "CREATE_NEW",
    worker_id: null,
    worker_code: null,
    display_name: null,
    existing_entry_id: null,
    existing_employee_code: null,
    existing_visible: false,
    will_pend_confirmation: false,
    conflicting_project_name: null,
    in_batch_duplicate: false,
    reason_code: null,
  };
  const rpc = async (name, args) => {
    calls.push({ name, args });
    return { data: { ok: true, rows: [previewRow] }, error: null };
  };
  const validPayload = {
    rows: [
      {
        row_index: 0,
        national_id: "001095000123",
        project_id: "proj_alpha",
        first_work_date: "2026-12-06",
      },
    ],
  };

  assert.equal(
    (await postWorkerProfileBatchPreview(postJson("/api/direct-entry/worker-profiles/batch-preview", validPayload), undefined, {
      resolveSession: okSession(),
      rpc,
    })).status,
    404,
  );
  assert.equal(
    (await postWorkerProfileBatchPreview(
      postJson("/api/direct-entry/worker-profiles/batch-preview", validPayload, { origin: "https://evil.example" }),
      "true",
      { resolveSession: okSession(), rpc },
    )).status,
    403,
  );
  assert.equal(
    (await postWorkerProfileBatchPreview(
      postJson("/api/direct-entry/worker-profiles/batch-preview", validPayload),
      "true",
      {
        resolveSession: async () => ({ actor: { ok: false, reason: "UNAUTHENTICATED" }, response_headers: {} }),
        rpc,
      },
    )).status,
    401,
  );
  assert.equal(
    (await postWorkerProfileBatchPreview(
      postJson("/api/direct-entry/worker-profiles/batch-preview", validPayload),
      "true",
      { resolveSession: okSession({ partner_account: { partner_kind: "VENDOR" } }), rpc },
    )).status,
    403,
  );
  assert.equal(calls.length, 0);

  const okRes = await postWorkerProfileBatchPreview(
    postJson("/api/direct-entry/worker-profiles/batch-preview", validPayload),
    "true",
    { resolveSession: okSession(), rpc },
  );
  assert.equal(okRes.status, 200);
  assert.equal(okRes.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await okRes.json(), { ok: true, rows: [previewRow] });
  assert.deepEqual(calls, [
    {
      name: "worker_identity_batch_preview",
      args: {
        p_actor_app_user_id: APP_USER_ID,
        p_rows: validPayload.rows,
      },
    },
  ]);

  // Malformed RPC fails closed to 503
  const originalError = console.error;
  console.error = () => {};
  try {
    const badRes = await postWorkerProfileBatchPreview(
      postJson("/api/direct-entry/worker-profiles/batch-preview", validPayload),
      "true",
      {
        resolveSession: okSession(),
        rpc: async () => ({ data: { ok: true, rows: [] }, error: null }),
      },
    );
    assert.equal(badRes.status, 503);
  } finally {
    console.error = originalError;
  }
});

test("postWorkerProfileBatchCommit requires Idempotency-Key, invokes RPC atomically, and maps replay/conflict", async () => {
  const calls = [];
  const validPayload = {
    submission_state: "SUBMITTED",
    rows: [
      {
        row_index: 0,
        national_id: "001095000123",
        display_name: "Nguyễn Văn An",
        project_id: "proj_alpha",
        first_work_date: "2026-12-06",
        recruiter_id: RECRUITER_ID,
        labor_type: "TEMPORARY",
      },
    ],
  };
  const rpcData = {
    ok: true,
    replayed: false,
    submission_id: SUBMISSION_ID,
    state: "SUBMITTED",
    version: 1,
    items: [
      {
        row_index: 0,
        worker_id: WORKER_ID,
        worker_code: "NLD-0000001",
        entry_id: ENTRY_ID,
        employee_code: "hrp-2026-000001",
        created_profile: true,
        intake_confirmation_status: "CONFIRMED",
        transfer_source_entry_id: null,
        reconciliation_hold_id: null,
      },
    ],
  };

  // Missing Idempotency-Key -> 400 before session/RPC
  const noKeyRes = await postWorkerProfileBatchCommit(
    postJson("/api/direct-entry/worker-profiles/batch-commit", validPayload),
    "true",
    {
      resolveSession: okSession(),
      rpc: async () => {
        throw new Error("must not reach RPC");
      },
    },
  );
  assert.equal(noKeyRes.status, 400);
  assert.deepEqual(await noKeyRes.json(), { ok: false, code: "IDEMPOTENCY_KEY_INVALID" });

  // Fresh commit -> 201
  const createdRes = await postWorkerProfileBatchCommit(
    postJson("/api/direct-entry/worker-profiles/batch-commit", validPayload, { "idempotency-key": "batch-idem-1" }),
    "true",
    {
      resolveSession: okSession(),
      rpc: async (name, args) => {
        calls.push({ name, args });
        return { data: rpcData, error: null };
      },
    },
  );
  assert.equal(createdRes.status, 201);
  assert.equal(createdRes.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await createdRes.json(), rpcData);
  assert.equal(calls[0].name, "worker_identity_batch_commit");
  assert.equal(calls[0].args.p_actor_app_user_id, APP_USER_ID);
  assert.equal(calls[0].args.p_idempotency_key, "batch-idem-1");
  assert.equal(calls[0].args.p_submission_state, "SUBMITTED");

  // Replayed commit -> 200
  const replayedRes = await postWorkerProfileBatchCommit(
    postJson("/api/direct-entry/worker-profiles/batch-commit", validPayload, { "idempotency-key": "batch-idem-1" }),
    "true",
    {
      resolveSession: okSession(),
      rpc: async () => ({ data: { ...rpcData, replayed: true }, error: null }),
    },
  );
  assert.equal(replayedRes.status, 200);

  // Per-row conflict error with PostgREST DETAIL JSON -> 409 with row_index
  const conflictRes = await postWorkerProfileBatchCommit(
    postJson("/api/direct-entry/worker-profiles/batch-commit", validPayload, { "idempotency-key": "batch-idem-2" }),
    "true",
    {
      resolveSession: okSession(),
      rpc: async () => ({
        data: null,
        error: {
          code: "PT409",
          message: "WORKER_DUPLICATE_EPISODE",
          details: JSON.stringify({ row_index: 0, code: "WORKER_DUPLICATE_EPISODE" }),
        },
      }),
    },
  );
  assert.equal(conflictRes.status, 409);
  assert.deepEqual(await conflictRes.json(), {
    ok: false,
    code: "WORKER_DUPLICATE_EPISODE",
    row_index: 0,
  });

  // PT409 IDEMPOTENCY_CONFLICT -> 409
  const idemConflictRes = await postWorkerProfileBatchCommit(
    postJson("/api/direct-entry/worker-profiles/batch-commit", validPayload, { "idempotency-key": "batch-idem-1" }),
    "true",
    {
      resolveSession: okSession(),
      rpc: async () => ({
        data: null,
        error: { code: "PT409", message: "IDEMPOTENCY_CONFLICT" },
      }),
    },
  );
  assert.equal(idemConflictRes.status, 409);
  assert.deepEqual(await idemConflictRes.json(), {
    ok: false,
    code: "IDEMPOTENCY_CONFLICT",
  });
});

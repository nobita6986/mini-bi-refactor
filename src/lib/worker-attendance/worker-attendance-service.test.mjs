/**
 * Đợt 2 Worker Attendance — Storage Isolation, API Guards, Confirm Recovery & Reaper Unit Suite.
 *
 * Run: `node --conditions=react-server --test src/lib/worker-attendance/worker-attendance-service.test.mjs`
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import {
  handleWorkerAttendanceAbortIntent,
  handleWorkerAttendanceConfirmIntent,
  handleWorkerAttendanceGetContext,
  handleWorkerAttendanceReconciliationList,
  handleWorkerAttendanceReserveIntent,
  handleWorkerAttendanceSetPhotoLegalHold,
} from "./api.ts";
import {
  confirmWorkerAttendanceIntent,
  runWorkerAttendanceIntentReaper,
} from "./confirm-service.ts";
import { classifyWorkerAttendanceRpcError } from "./repository.ts";
import {
  activePhotoObjectKey,
  createWorkerAttendanceStorage,
  loadWorkerAttendanceStorageConfig,
  stagingPhotoObjectKey,
  verifyAttendancePhotoBytes,
} from "./storage.ts";

const AUTH_W = "11111111-1111-4111-8111-111111111111";
const APP_W = "22222222-2222-4222-8222-222222222222";
const WA_ID = "33333333-3333-4333-8333-333333333333";
const SESS_W = "44444444-4444-4444-8444-444444444444";
const INTENT_1 = "55555555-5555-4555-8555-555555555555";
const REQ_1 = "66666666-6666-4666-8666-666666666666";
const EVENT_1 = "77777777-7777-4777-8777-777777777777";
const PHOTO_1 = "88888888-8888-4888-8888-888888888888";
const ENTRY_1 = "99999999-9999-4999-8999-999999999999";

const SAMPLE_JPEG = Uint8Array.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff,
  0xd9,
]);
const SAMPLE_SHA = createHash("sha256").update(SAMPLE_JPEG).digest("hex");

function makeMemoryStorage() {
  const objects = new Map();
  const deletes = [];
  const copies = [];
  return {
    objects,
    deletes,
    copies,
    failDeleteKeys: new Set(),
    available: () => true,
    bucket: () => "hrp-worker-attendance-preview",
    environment: () => "preview",
    async createStagingUploadUrl(input) {
      return {
        method: "PUT",
        url: `https://s3.example/${input.storage_key}`,
        headers: {
          "content-type": input.mime_type,
          "content-length": String(input.size_bytes),
        },
        expires_at: "2026-12-01T10:05:00.000Z",
      };
    },
    async headObject(key) {
      const item = objects.get(key);
      if (!item) return { kind: "missing" };
      return {
        kind: "found",
        size_bytes: item.bytes.byteLength,
        content_type: item.mime_type,
      };
    },
    async readObject(key) {
      const item = objects.get(key);
      return item ? item.bytes : null;
    },
    async copyStagingToActive({ staging_key, active_key, mime_type }) {
      const src = objects.get(staging_key);
      if (!src) throw new Error("SRC_MISSING");
      objects.set(active_key, { bytes: src.bytes, mime_type });
      copies.push({ staging_key, active_key });
    },
    async deleteObject(key) {
      deletes.push(key);
      if (this.failDeleteKeys.has(key)) {
        throw new Error("S3_DELETE_TRANSIENT_FAILURE");
      }
      objects.delete(key);
    },
    async createActiveDownloadUrl({ storage_key }) {
      return {
        method: "GET",
        url: `https://s3.example/${storage_key}`,
        headers: {},
        expires_at: "2026-12-01T10:02:00.000Z",
      };
    },
  };
}

function workerSession(withSessionId = true) {
  return async () => ({
    ok: true,
    response_headers: {},
    actor: {
      ok: true,
      actor: {
        auth_subject: AUTH_W,
        app_user_id: APP_W,
        display_name: "Nguyễn Văn A",
        enabled: true,
        capabilities: [],
        scopes: [],
        self_recruiter_suggestion: null,
        worker_account: {
          worker_account_id: WA_ID,
          cccd_masked: "********1234",
          cccd_last4: "1234",
          account_state: "ACTIVE",
          activated_at: "2026-12-01T00:00:00Z",
          must_change_password: false,
          password_changed_at: "2026-12-01T01:00:00Z",
          verified_episode_count: 1,
        },
        ...(withSessionId ? { verified_session_id: SESS_W } : {}),
        session: {
          provider: "supabase",
          verification: "getUser",
          authenticated_at: "2026-12-01T01:00:00Z",
        },
      },
    },
  });
}

test("Storage config rejects shared document buckets and enforces staging/active key zones + magic bytes", () => {
  const baseEnv = {
    DOCUMENT_STORAGE_PROVIDER: "vpsttt",
    DOCUMENT_STORAGE_ENVIRONMENT: "preview",
    VPSTTT_STORAGE_ENDPOINT: "https://s3.vpsttt.example",
    VPSTTT_STORAGE_REGION: "ap-southeast-1",
    VPSTTT_STORAGE_ACCESS_KEY_ID: "vpsttt_key_12345",
    VPSTTT_STORAGE_SECRET_ACCESS_KEY: "secret_value_1234567890",
  };

  assert.equal(
    loadWorkerAttendanceStorageConfig({
      ...baseEnv,
      WORKER_ATTENDANCE_STORAGE_BUCKET: "hrp-bi-preview",
    }),
    null,
  );
  assert.equal(
    loadWorkerAttendanceStorageConfig({
      ...baseEnv,
      WORKER_ATTENDANCE_STORAGE_BUCKET: "hrp-bi-product",
    }),
    null,
  );
  const valid = loadWorkerAttendanceStorageConfig({
    ...baseEnv,
    WORKER_ATTENDANCE_STORAGE_BUCKET: "hrp-worker-attendance-preview",
  });
  assert.equal(valid?.bucket, "hrp-worker-attendance-preview");
  assert.equal(valid?.environment, "preview");

  const stgKey = stagingPhotoObjectKey("preview", WA_ID, REQ_1, "image/jpeg");
  const actKey = activePhotoObjectKey("preview", WA_ID, REQ_1, "image/jpeg");
  assert.match(stgKey, /^preview\/staging\//);
  assert.match(actKey, /^preview\/active\//);

  const storage = createWorkerAttendanceStorage({
    ...baseEnv,
    WORKER_ATTENDANCE_STORAGE_BUCKET: "hrp-worker-attendance-preview",
  });
  assert.equal(storage.available(), true);

  assert.equal(
    verifyAttendancePhotoBytes({
      bytes: SAMPLE_JPEG,
      mime_type: "image/jpeg",
      expected_size_bytes: SAMPLE_JPEG.byteLength,
      expected_sha256: SAMPLE_SHA,
    }).ok,
    true,
  );
  assert.deepEqual(
    verifyAttendancePhotoBytes({
      bytes: Uint8Array.from([0x25, 0x50, 0x44, 0x46]),
      mime_type: "image/jpeg",
      expected_size_bytes: 4,
    }),
    { ok: false, code: "WORKER_ATTENDANCE_PHOTO_CONTENT_INVALID" },
  );
});

test("API guards enforce 404 feature gate, 403 CSRF, 400 authority headers, 401 missing session_id, and no-store", async () => {
  const repo = {};

  const disabledRes = await handleWorkerAttendanceGetContext(
    new Request("https://app.local/api/worker/attendance/context"),
    { workerPortalEnabled: "true", workerAttendanceEnabled: "false" },
    { resolveSession: workerSession(), repository: repo },
  );
  assert.equal(disabledRes.status, 404);
  assert.equal(
    disabledRes.headers.get("cache-control"),
    "private, no-store",
  );

  const csrfRes = await handleWorkerAttendanceReserveIntent(
    new Request("https://app.local/api/worker/attendance/intents", {
      method: "POST",
      headers: {
        host: "app.local",
        origin: "https://evil.example",
        "content-type": "application/json",
      },
      body: "{}",
    }),
    { workerPortalEnabled: "true", workerAttendanceEnabled: "true" },
    { resolveSession: workerSession(), repository: repo, storage: makeMemoryStorage() },
  );
  assert.equal(csrfRes.status, 403);

  const authHeaderRes = await handleWorkerAttendanceGetContext(
    new Request("https://app.local/api/worker/attendance/context", {
      headers: { "x-worker-account-id": WA_ID },
    }),
    { workerPortalEnabled: "true", workerAttendanceEnabled: "true" },
    { resolveSession: workerSession(), repository: repo },
  );
  assert.equal(authHeaderRes.status, 400);

  const noSessRes = await handleWorkerAttendanceConfirmIntent(
    new Request(`https://app.local/api/worker/attendance/intents/${INTENT_1}/confirm`, {
      method: "POST",
      headers: {
        host: "app.local",
        origin: "https://app.local",
        "sec-fetch-site": "same-origin",
      },
    }),
    INTENT_1,
    { workerPortalEnabled: "true", workerAttendanceEnabled: "true" },
    {
      resolveSession: workerSession(false),
      repository: repo,
      storage: makeMemoryStorage(),
    },
  );
  assert.equal(noSessRes.status, 401);

  const reconDisabled = await handleWorkerAttendanceReconciliationList(
    new Request("https://app.local/api/worker-attendance/reconciliation"),
    { directEntryApiEnabled: "false", workerAttendanceEnabled: "true" },
    { resolveSession: workerSession(), repository: repo },
  );
  assert.equal(reconDisabled.status, 404);

  const abortBadId = await handleWorkerAttendanceAbortIntent(
    new Request("https://app.local/api/worker/attendance/intents/not-uuid/abort", {
      method: "POST",
      headers: {
        host: "app.local",
        origin: "https://app.local",
        "sec-fetch-site": "same-origin",
      },
    }),
    "not-uuid",
    { workerPortalEnabled: "true", workerAttendanceEnabled: "true" },
    { resolveSession: workerSession(), repository: repo },
  );
  assert.equal(abortBadId.status, 400);

  const holdBadId = await handleWorkerAttendanceSetPhotoLegalHold(
    new Request("https://app.local/api/worker-attendance/photos/not-uuid/legal-hold", {
      method: "POST",
      headers: {
        host: "app.local",
        origin: "https://app.local",
        "sec-fetch-site": "same-origin",
      },
    }),
    "not-uuid",
    { directEntryApiEnabled: "true", workerAttendanceEnabled: "true" },
    { resolveSession: workerSession(), repository: repo },
  );
  assert.equal(holdBadId.status, 400);
});

test("confirmWorkerAttendanceIntent cleans active/ copy on DB rejection (when inspect confirms unreferenced) and preserves active/ on ambiguous or confirmed DB outcome", async () => {
  const stgKey = stagingPhotoObjectKey("preview", WA_ID, REQ_1, "image/jpeg");
  const actKey = activePhotoObjectKey("preview", WA_ID, REQ_1, "image/jpeg");

  // 1) CopyObject succeeds -> DB rejects (42501 locked) -> inspect confirms unreferenced -> active/ deleted immediately
  const storage1 = makeMemoryStorage();
  storage1.objects.set(stgKey, { bytes: SAMPLE_JPEG, mime_type: "image/jpeg" });
  const res1 = await confirmWorkerAttendanceIntent({
    repository: {
      async getIntentForConfirm() {
        return {
          ok: true,
          data: {
            intent_id: INTENT_1,
            status: "RESERVED",
            photo_required: true,
            storage_bucket: "hrp-worker-attendance-preview",
            photo_storage_key: stgKey,
            committed_photo_storage_key: actKey,
            photo_sha256: SAMPLE_SHA,
            photo_size_bytes: SAMPLE_JPEG.byteLength,
            photo_mime_type: "image/jpeg",
            expires_at: "2026-12-01T10:05:00.000Z",
            confirmed_result: null,
          },
        };
      },
      async confirmIntent() {
        return {
          ok: false,
          kind: "db_rejected",
          status: 403,
          code: "WORKER_PORTAL_FORBIDDEN",
        };
      },
      async inspectIntentCommitState() {
        return {
          ok: true,
          data: {
            found: true,
            intent_id: INTENT_1,
            status: "RESERVED",
            confirmed: false,
            committed_event_id: null,
            committed_photo_id: null,
            committed_photo_referenced: false,
            safe_to_delete_active_copy: true,
            storage_bucket: "hrp-worker-attendance-preview",
            photo_storage_key: stgKey,
            committed_photo_storage_key: actKey,
            confirmed_result: null,
          },
        };
      },
    },
    storage: storage1,
    auth_subject: AUTH_W,
    app_user_id: APP_W,
    session_id: SESS_W,
    intent_id: INTENT_1,
  });
  assert.deepEqual(res1, {
    ok: false,
    kind: "db_rejected",
    status: 403,
    code: "WORKER_PORTAL_FORBIDDEN",
  });
  assert.equal(storage1.copies.length, 1);
  assert.deepEqual(storage1.deletes, [actKey]);
  assert.equal(storage1.objects.has(actKey), false);

  // 2) CopyObject succeeds -> DB response lost (ambiguous) -> inspect confirms DB DID commit -> active/ MUST NOT be deleted
  const storage2 = makeMemoryStorage();
  storage2.objects.set(stgKey, { bytes: SAMPLE_JPEG, mime_type: "image/jpeg" });
  const res2 = await confirmWorkerAttendanceIntent({
    repository: {
      async getIntentForConfirm() {
        return {
          ok: true,
          data: {
            intent_id: INTENT_1,
            status: "RESERVED",
            photo_required: true,
            storage_bucket: "hrp-worker-attendance-preview",
            photo_storage_key: stgKey,
            committed_photo_storage_key: actKey,
            photo_sha256: SAMPLE_SHA,
            photo_size_bytes: SAMPLE_JPEG.byteLength,
            photo_mime_type: "image/jpeg",
            expires_at: "2026-12-01T10:05:00.000Z",
            confirmed_result: null,
          },
        };
      },
      async confirmIntent() {
        throw new Error("socket hang up");
      },
      async inspectIntentCommitState() {
        return {
          ok: true,
          data: {
            found: true,
            intent_id: INTENT_1,
            status: "CONFIRMED",
            confirmed: true,
            committed_event_id: EVENT_1,
            committed_photo_id: PHOTO_1,
            committed_photo_referenced: true,
            safe_to_delete_active_copy: false,
            storage_bucket: "hrp-worker-attendance-preview",
            photo_storage_key: stgKey,
            committed_photo_storage_key: actKey,
            confirmed_result: null,
          },
        };
      },
    },
    storage: storage2,
    auth_subject: AUTH_W,
    app_user_id: APP_W,
    session_id: SESS_W,
    intent_id: INTENT_1,
  });
  assert.equal(res2.ok, false);
  assert.equal(res2.code, "WORKER_ATTENDANCE_COMMIT_INDETERMINATE");
  assert.equal(storage2.objects.has(actKey), true);
  assert.equal(storage2.deletes.includes(actKey), false);

  // 3) CopyObject succeeds -> inspect throws -> fail-closed: 0 deletes on active/
  const storage3 = makeMemoryStorage();
  storage3.objects.set(stgKey, { bytes: SAMPLE_JPEG, mime_type: "image/jpeg" });
  const res3 = await confirmWorkerAttendanceIntent({
    repository: {
      async getIntentForConfirm() {
        return {
          ok: true,
          data: {
            intent_id: INTENT_1,
            status: "RESERVED",
            photo_required: true,
            storage_bucket: "hrp-worker-attendance-preview",
            photo_storage_key: stgKey,
            committed_photo_storage_key: actKey,
            photo_sha256: SAMPLE_SHA,
            photo_size_bytes: SAMPLE_JPEG.byteLength,
            photo_mime_type: "image/jpeg",
            expires_at: "2026-12-01T10:05:00.000Z",
            confirmed_result: null,
          },
        };
      },
      async confirmIntent() {
        return {
          ok: false,
          kind: "ambiguous",
          status: 503,
          code: "WORKER_ATTENDANCE_COMMIT_INDETERMINATE",
        };
      },
      async inspectIntentCommitState() {
        throw new Error("PG timeout");
      },
    },
    storage: storage3,
    auth_subject: AUTH_W,
    app_user_id: APP_W,
    session_id: SESS_W,
    intent_id: INTENT_1,
  });
  assert.equal(res3.ok, false);
  assert.equal(res3.code, "WORKER_ATTENDANCE_COMMIT_INDETERMINATE");
  assert.equal(storage3.objects.has(actKey), true);
  assert.equal(storage3.deletes.length, 0);
});

test("runWorkerAttendanceIntentReaper passes active_copy_cleaned=false when S3 active/ delete throws", async () => {
  const stgKey = stagingPhotoObjectKey("preview", WA_ID, REQ_1, "image/jpeg");
  const actKey = activePhotoObjectKey("preview", WA_ID, REQ_1, "image/jpeg");
  const storage = makeMemoryStorage();
  storage.objects.set(actKey, { bytes: SAMPLE_JPEG, mime_type: "image/jpeg" });
  storage.failDeleteKeys.add(actKey);

  let recordedCompleteCall = null;
  const summary = await runWorkerAttendanceIntentReaper({
    repository: {
      async claimExpiredIntents() {
        return {
          ok: true,
          data: {
            claim_token: "claim-1",
            claimed_count: 1,
            items: [
              {
                intent_id: INTENT_1,
                worker_account_id: WA_ID,
                status: "EXPIRED",
                storage_bucket: "hrp-worker-attendance-preview",
                photo_storage_key: stgKey,
                committed_photo_storage_key: actKey,
                committed_photo_referenced: false,
                safe_to_delete_active_copy: true,
                expires_at: "2026-12-01T09:00:00.000Z",
                upload_url_expires_at: "2026-12-01T09:00:00.000Z",
                cleanup_eligible_final_at: "2026-12-01T09:05:00.000Z",
              },
            ],
          },
        };
      },
      async inspectIntentCommitState() {
        return {
          ok: true,
          data: {
            found: true,
            intent_id: INTENT_1,
            status: "EXPIRED",
            confirmed: false,
            committed_event_id: null,
            committed_photo_id: null,
            committed_photo_referenced: false,
            safe_to_delete_active_copy: true,
            storage_bucket: "hrp-worker-attendance-preview",
            photo_storage_key: stgKey,
            committed_photo_storage_key: actKey,
            confirmed_result: null,
          },
        };
      },
      async completeExpiredIntent(args) {
        recordedCompleteCall = args;
        return {
          ok: true,
          data: {
            ok: true,
            finalized: false,
            cleanup_pending: true,
            object_deleted: false,
            active_copy_cleaned: args.active_copy_cleaned,
            intent_id: INTENT_1,
            status: "EXPIRED",
            abort_reason: "TTL_EXPIRED",
            reaped_at: null,
            next_reap_after: "2026-12-01T09:06:00.000Z",
            cleanup_eligible_final_at: "2026-12-01T09:05:00.000Z",
          },
        };
      },
    },
    storage,
  });

  assert.equal(summary.claimed, 1);
  assert.equal(summary.finalized, 0);
  assert.equal(summary.deferred, 1);
  assert.equal(recordedCompleteCall?.active_copy_cleaned, false);
  assert.equal(ENTRY_1.length, 36);
  assert.equal(
    classifyWorkerAttendanceRpcError({ code: "08006", message: "connection failure" }).kind,
    "ambiguous",
  );
});

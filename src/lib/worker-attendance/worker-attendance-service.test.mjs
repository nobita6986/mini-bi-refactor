import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import {
  handleWorkerAttendanceGetContext,
  handleWorkerAttendancePhoto,
  handleWorkerAttendancePunch,
} from "./api.ts";
import {
  activePhotoObjectKey, createWorkerAttendanceStorage, loadWorkerAttendanceStorageConfig, verifyAttendancePhotoBytes,
} from "./storage.ts";

const AUTH_W = "11111111-1111-4111-8111-111111111111";
const APP_W = "22222222-2222-4222-8222-222222222222";
const WA_ID = "33333333-3333-4333-8333-333333333333";
const SESS_W = "44444444-4444-4444-8444-444444444444";
const REQ_1 = "66666666-6666-4666-8666-666666666666";
const EVENT_1 = "77777777-7777-4777-8777-777777777777";
const ENTRY_1 = "99999999-9999-4999-8999-999999999999";

const SAMPLE_JPEG = Uint8Array.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff,
  0xd9,
]);
const SAMPLE_SHA = createHash("sha256").update(SAMPLE_JPEG).digest("hex");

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

test("Storage config rejects shared document buckets and enforces active key zone + magic bytes", () => {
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

  const actKey = activePhotoObjectKey("preview", WA_ID, REQ_1, "image/jpeg");
  assert.match(actKey, /^preview\/active\//);

  const storage = createWorkerAttendanceStorage({
    ...baseEnv,
    WORKER_ATTENDANCE_STORAGE_BUCKET: "hrp-worker-attendance-preview",
  });
  assert.equal(storage.bucket(), "hrp-worker-attendance-preview");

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

test("worker-only storage isolates VPSTTT operations under the preview directory", async () => {
  const env = {
    DOCUMENT_STORAGE_PROVIDER: "cloudflare_r2",
    DOCUMENT_STORAGE_ENVIRONMENT: "production",
    WORKER_ATTENDANCE_STORAGE_ENVIRONMENT: "preview",
    WORKER_ATTENDANCE_STORAGE_BUCKET: "shared-identity-files",
    WORKER_ATTENDANCE_VPSTTT_ENDPOINT: "https://s3.vpsttt.example",
    WORKER_ATTENDANCE_VPSTTT_REGION: "ap-southeast-1",
    WORKER_ATTENDANCE_VPSTTT_ACCESS_KEY_ID: "worker_key_12345",
    WORKER_ATTENDANCE_VPSTTT_SECRET_ACCESS_KEY: "worker_secret_value_1234567890",
  };
  assert.equal(loadWorkerAttendanceStorageConfig(env)?.provider, "vpsttt");
  assert.equal(loadWorkerAttendanceStorageConfig({
    ...env,
    WORKER_ATTENDANCE_VPSTTT_SECRET_ACCESS_KEY: undefined,
    VPSTTT_STORAGE_SECRET_ACCESS_KEY: "document_secret_value_1234567890",
  }), null);
  const calls = [];
  const storage = createWorkerAttendanceStorage(env, {
    client: {
      async send(command) {
        calls.push([command.constructor.name, command.input.Bucket, command.input.Key]);
        return { ContentLength: SAMPLE_JPEG.byteLength, Body: { transformToByteArray: () => SAMPLE_JPEG } };
      },
    },
  });
  const key = activePhotoObjectKey("preview", WA_ID, REQ_1);
  await storage.putPhoto({ key, bytes: SAMPLE_JPEG, mimeType: "image/jpeg" });
  assert.deepEqual(await storage.readObject(key), SAMPLE_JPEG);
  await storage.deleteObject(key);
  await assert.rejects(storage.deleteObject(activePhotoObjectKey("production", WA_ID, REQ_1)), {
    message: "WORKER_ATTENDANCE_STORAGE_KEY_INVALID",
  });
  await assert.rejects(storage.readObject("cccd/another-document.jpg"), {
    message: "WORKER_ATTENDANCE_STORAGE_KEY_INVALID",
  });
  assert.deepEqual(calls, ["PutObjectCommand", "GetObjectCommand", "DeleteObjectCommand"].map(
    (command) => [command, "shared-identity-files", `worker-attendance/${key}`],
  ));
});

test("worker-only R2 config allows shared document bucket only in preview with explicit opt-in and preserves BI2 config", async () => {
  const baseEnv = {
    DOCUMENT_STORAGE_PROVIDER: "vpsttt",
    DOCUMENT_STORAGE_ENVIRONMENT: "production",
    VPSTTT_STORAGE_ENDPOINT: "https://s3.bi2.example",
    WORKER_ATTENDANCE_STORAGE_ENVIRONMENT: "preview",
    WORKER_ATTENDANCE_STORAGE_BUCKET: "hrp-bi-product",
    WORKER_ATTENDANCE_R2_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
    WORKER_ATTENDANCE_R2_ACCESS_KEY_ID: "workerR2Key123456",
    WORKER_ATTENDANCE_R2_SECRET_ACCESS_KEY: "workerR2SecretValue_123456",
  };

  // Rejected without explicit shared preview opt-in
  assert.equal(loadWorkerAttendanceStorageConfig(baseEnv), null);

  // Always rejected in production even with opt-in set
  assert.equal(
    loadWorkerAttendanceStorageConfig({
      ...baseEnv,
      WORKER_ATTENDANCE_STORAGE_ENVIRONMENT: "production",
      WORKER_ATTENDANCE_ALLOW_SHARED_PREVIEW_BUCKET: "true",
    }),
    null,
  );

  // Ambiguous simultaneous VPSTTT + R2 worker keys rejected
  assert.equal(
    loadWorkerAttendanceStorageConfig({
      ...baseEnv,
      WORKER_ATTENDANCE_ALLOW_SHARED_PREVIEW_BUCKET: "true",
      WORKER_ATTENDANCE_VPSTTT_ENDPOINT: "https://s3.worker.example",
    }),
    null,
  );

  // Allowed strictly in preview with explicit opt-in & dedicated R2 keys
  const previewEnv = {
    ...baseEnv,
    WORKER_ATTENDANCE_ALLOW_SHARED_PREVIEW_BUCKET: "true",
  };
  const cfg = loadWorkerAttendanceStorageConfig(previewEnv);
  assert.equal(cfg?.provider, "cloudflare_r2");
  assert.equal(cfg?.bucket, "hrp-bi-product");
  assert.equal(cfg?.environment, "preview");
  assert.equal(cfg?.endpoint, "https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com");

  const calls = [];
  const storage = createWorkerAttendanceStorage(previewEnv, {
    client: {
      async send(command) {
        calls.push([command.constructor.name, command.input.Bucket, command.input.Key]);
        return { ContentLength: SAMPLE_JPEG.byteLength, Body: { transformToByteArray: () => SAMPLE_JPEG } };
      },
    },
  });
  const key = activePhotoObjectKey("preview", WA_ID, REQ_1);
  await storage.putPhoto({ key, bytes: SAMPLE_JPEG, mimeType: "image/jpeg" });
  assert.deepEqual(await storage.readObject(key), SAMPLE_JPEG);
  await storage.deleteObject(key);
  await assert.rejects(storage.deleteObject("p1.6/real-bi2-doc.pdf"), {
    message: "WORKER_ATTENDANCE_STORAGE_KEY_INVALID",
  });
  assert.deepEqual(
    calls,
    ["PutObjectCommand", "GetObjectCommand", "DeleteObjectCommand"].map((cmd) => [
      cmd,
      "hrp-bi-product",
      `worker-attendance/${key}`,
    ]),
  );
});


const flags = { workerPortalEnabled: "true", workerAttendanceEnabled: "true" };
const bucket = "hrp-worker-attendance-preview";
const ready = { action: "VALIDATED", entry_id: ENTRY_1, project_id: "test", project_version: 1 };

function punchRequest(origin = "https://app.local") {
  const body = new FormData();
  body.set("metadata", JSON.stringify({
    client_request_id: REQ_1, punch_type: "CHECK_IN", entry_id: ENTRY_1,
    latitude: 21.02, longitude: 105.8, accuracy_meters: 10,
    gps_captured_at: "2026-12-01T10:00:00Z",
  }));
  body.set("photo", new File([SAMPLE_JPEG], "photo.jpg", { type: "image/jpeg" }));
  return new Request("https://app.local/api/worker/attendance/punch", {
    method: "POST", body, headers: { host: "app.local", origin },
  });
}

function mockStorage() {
  const objects = new Map();
  let puts = 0;
  return {
    objects, puts: () => puts,
    bucket: () => bucket, environment: () => "preview",
    async putPhoto({ key, bytes }) { puts += 1; objects.set(key, bytes); },
    async deleteObject(key) { objects.delete(key); },
  };
}

test("duplicate concurrent requests and a retry retain only the winner's photo", async () => {
  const storage = mockStorage();
  const bothPreflight = Promise.withResolvers();
  let preflights = 0;
  let winner = null;
  const repository = {
    async recordPunch(input) {
      if (winner) return { ok: true, data: { ...winner, action: "REPLAY_CONFIRMED", replayed: true } };
      if (!input.commit) {
        preflights += 1;
        if (preflights === 2) bothPreflight.resolve();
        await bothPreflight.promise;
        return { ok: true, data: ready };
      }
      assert.equal(input.expected_project_version, 1);
      assert.equal(input.photo_sha256, SAMPLE_SHA);
      winner = {
        action: "CONFIRMED", event_id: EVENT_1, recorded_at: "2026-12-01T10:00:00Z",
        punch_type: "CHECK_IN", committed_photo_storage_key: input.photo_storage_key,
      };
      return { ok: true, data: winner };
    },
  };
  const deps = { resolveSession: workerSession(), repository, storage };
  const [first, second] = await Promise.all([
    handleWorkerAttendancePunch(punchRequest(), flags, deps),
    handleWorkerAttendancePunch(punchRequest(), flags, deps),
  ]);
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal((await first.json()).event_id, EVENT_1);
  assert.equal((await second.json()).event_id, EVENT_1);
  assert.equal(storage.puts(), 2);
  assert.equal(storage.objects.size, 1);
  assert.equal(storage.objects.has(winner.committed_photo_storage_key), true);

  const retry = await handleWorkerAttendancePunch(punchRequest(), flags, deps);
  assert.equal(retry.status, 200);
  assert.equal((await retry.json()).replayed, true);
  assert.equal(storage.puts(), 2);
});

test("an ambiguous DB response retains the uploaded photo, a definite rejection cleans its own photo", async () => {
  for (const kind of ["ambiguous", "db_rejected"]) {
    const storage = mockStorage();
    const status = kind === "ambiguous" ? 503 : 403;
    const repository = {
      async recordPunch(input) {
        return input.commit
          ? { ok: false, kind, status, code: "TEST_REJECTION" }
          : { ok: true, data: ready };
      },
    };
    const result = await handleWorkerAttendancePunch(punchRequest(), flags, {
      resolveSession: workerSession(), repository, storage,
    });
    assert.equal(result.status, status);
    assert.equal(storage.objects.size, kind === "ambiguous" ? 1 : 0);
  }
});

test("expired photo returns 410 before a storage method is called", async () => {
  const storage = new Proxy({}, { get() { throw new Error("expired path touched storage"); } });
  const result = await handleWorkerAttendancePhoto(
    new Request("https://app.local/api/worker/attendance/photos/" + EVENT_1),
    EVENT_1,
    flags,
    {
      resolveSession: workerSession(),
      repository: { async getPhoto() { return { ok: true, data: { state: "EXPIRED" } }; } },
      storage,
    },
  );
  assert.equal(result.status, 410);
  assert.equal(result.headers.get("cache-control"), "private, no-store");
});

test("gates location, session, and origin before accepting a punch", async () => {
  const deps = {
    resolveSession: workerSession(),
    storage: mockStorage(),
    repository: { async recordPunch() {
      return { ok: false, kind: "db_rejected", status: 400, code: "WORKER_ATTENDANCE_OUT_OF_RADIUS" };
    } },
  };
  assert.equal((await handleWorkerAttendanceGetContext(
    new Request("https://app.local/api/worker/attendance/context"),
    { ...flags, workerAttendanceEnabled: "false" }, deps,
  )).status, 404);
  assert.equal((await handleWorkerAttendancePunch(punchRequest("https://elsewhere.invalid"), flags, deps)).status, 403);
  assert.equal((await handleWorkerAttendancePunch(punchRequest(), flags, {
    ...deps, resolveSession: workerSession(false),
  })).status, 401);
  assert.equal((await handleWorkerAttendancePunch(punchRequest(), flags, deps)).status, 400);
  assert.equal(deps.storage.puts(), 0);
});

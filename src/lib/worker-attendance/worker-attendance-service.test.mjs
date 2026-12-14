import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import sharp from "sharp";
import {
  handleWorkerAttendanceGetContext,
  handleWorkerAttendanceHistory,
  handleWorkerAttendancePhoto,
  handleWorkerAttendancePunch,
  handleWorkerAttendanceReconciliationExport,
  handleWorkerAttendanceReconciliationList,
} from "./api.ts";
import {
  WORKER_ATTENDANCE_EXPORT_COLUMNS,
  WORKER_ATTENDANCE_EXPORT_XLSX_CONTENT_TYPE,
  buildWorkerAttendanceReconciliationXlsx,
  sanitizeSpreadsheetCellText,
  workerAttendanceExportFilename,
} from "./export-xlsx.ts";
import {
  WORKER_ATTENDANCE_REPORT_EXPORT_PAGE_SIZE,
  WORKER_ATTENDANCE_REPORT_MAX_EXPORT_ROWS,
  formatWorkerShiftDateVi,
  formatWorkerShiftStatusLabel,
  formatWorkerShiftTimeVi,
} from "./reconciliation-contract.ts";
import {
  createWorkerAttendanceRepository,
  normalizeWorkerAttendanceTimestampIso,
} from "./repository.ts";
import {
  activePhotoObjectKey,
  createWorkerAttendanceStorage,
  loadWorkerAttendanceStorageConfig,
  sanitizeWorkerAttendancePhoto,
  verifyAttendancePhotoBytes,
} from "./storage.ts";

const AUTH_W = "11111111-1111-4111-8111-111111111111";
const APP_W = "22222222-2222-4222-8222-222222222222";
const WA_ID = "33333333-3333-4333-8333-333333333333";
const SESS_W = "44444444-4444-4444-8444-444444444444";
const REQ_1 = "66666666-6666-4666-8666-666666666666";
const EVENT_1 = "77777777-7777-4777-8777-777777777777";
const ENTRY_1 = "99999999-9999-4999-8999-999999999999";

const SAMPLE_JPEG = new Uint8Array(
  await sharp({
    create: { width: 32, height: 24, channels: 3, background: { r: 20, g: 120, b: 200 } },
  })
    .jpeg({ quality: 85 })
    .toBuffer(),
);
const SAMPLE_SHA = createHash("sha256").update(SAMPLE_JPEG).digest("hex");
const SANITIZED_SAMPLE = await sanitizeWorkerAttendancePhoto({
  bytes: SAMPLE_JPEG,
  mime_type: "image/jpeg",
});
assert.equal(SANITIZED_SAMPLE.ok, true);
const SANITIZED_SAMPLE_SHA = SANITIZED_SAMPLE.ok ? SANITIZED_SAMPLE.sha256 : "";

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
      assert.equal(input.photo_sha256, SANITIZED_SAMPLE_SHA);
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
  assert.equal(result.headers.get("content-security-policy"), "default-src 'none'; sandbox");
});

test("SEC-25: attendance photo re-encodes via sharp (strips EXIF/polyglots), verifies sha256 on read, and sets CSP sandbox", async () => {
  // 1. Non-decodable fake magic-bytes JPEG stub is rejected
  const fakeMagicStub = Uint8Array.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9,
  ]);
  const badRes = await sanitizeWorkerAttendancePhoto({
    bytes: fakeMagicStub,
    mime_type: "image/jpeg",
  });
  assert.deepEqual(badRes, { ok: false, code: "WORKER_ATTENDANCE_PHOTO_CONTENT_INVALID" });

  // 2. Real JPEG with EXIF + trailing polyglot bytes is decoded and re-encoded cleanly without EXIF/payload
  const jpegWithExif = await sharp({
    create: { width: 48, height: 32, channels: 3, background: { r: 200, g: 50, b: 30 } },
  })
    .withMetadata({ exif: { IFD0: { ImageDescription: "Secret Attendance EXIF" } } })
    .jpeg({ quality: 90 })
    .toBuffer();
  const polyglotJpeg = Buffer.concat([jpegWithExif, Buffer.from("<script>alert(1)</script>", "latin1")]);
  const sanitized = await sanitizeWorkerAttendancePhoto({
    bytes: polyglotJpeg,
    mime_type: "image/jpeg",
  });
  assert.equal(sanitized.ok, true);
  if (sanitized.ok) {
    const outStr = Buffer.from(sanitized.bytes).toString("latin1");
    assert.equal(outStr.includes("Secret Attendance EXIF"), false);
    assert.equal(outStr.includes("<script>"), false);
    const meta = await sharp(sanitized.bytes).metadata();
    assert.equal(meta.format, "jpeg");
    assert.equal(meta.exif, undefined);
  }

  // 3. Read verifies sha256 mismatch -> 503, and valid read returns CSP sandbox header
  const key = activePhotoObjectKey("preview", WA_ID, REQ_1, "image/jpeg");
  const storage = {
    bucket: () => bucket,
    environment: () => "preview",
    async putPhoto() {},
    async deleteObject() {},
    async readObject() {
      return SAMPLE_JPEG;
    },
  };
  const tamperedRes = await handleWorkerAttendancePhoto(
    new Request("https://app.local/api/worker/attendance/photos/" + EVENT_1),
    EVENT_1,
    flags,
    {
      resolveSession: workerSession(),
      repository: {
        async getPhoto() {
          return {
            ok: true,
            data: {
              state: "AVAILABLE",
              storage_key: key,
              storage_bucket: bucket,
              mime_type: "image/jpeg",
              sha256: "f".repeat(64),
            },
          };
        },
      },
      storage,
    },
  );
  assert.equal(tamperedRes.status, 503);

  const okPhotoRes = await handleWorkerAttendancePhoto(
    new Request("https://app.local/api/worker/attendance/photos/" + EVENT_1),
    EVENT_1,
    flags,
    {
      resolveSession: workerSession(),
      repository: {
        async getPhoto() {
          return {
            ok: true,
            data: {
              state: "AVAILABLE",
              storage_key: key,
              storage_bucket: bucket,
              mime_type: "image/jpeg",
              sha256: SAMPLE_SHA,
            },
          };
        },
      },
      storage,
    },
  );
  assert.equal(okPhotoRes.status, 200);
  assert.equal(okPhotoRes.headers.get("content-security-policy"), "default-src 'none'; sandbox");
  assert.equal(okPhotoRes.headers.get("x-content-type-options"), "nosniff");
  assert.equal(okPhotoRes.headers.get("referrer-policy"), "no-referrer");
  assert.equal(okPhotoRes.headers.get("cache-control"), "private, no-store");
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

function adminSession(overrides = {}) {
  return async () => ({
    ok: true,
    response_headers: {},
    actor: {
      ok: true,
      actor: {
        auth_subject: AUTH_W,
        app_user_id: APP_W,
        display_name: "HR Admin",
        enabled: true,
        capabilities: ["entry_admin"],
        scopes: [{ scope_kind: "all", team_id: null }],
        self_recruiter_suggestion: null,
        session: {
          provider: "supabase",
          verification: "getUser",
          authenticated_at: "2026-12-01T01:00:00Z",
        },
        ...overrides,
      },
    },
  });
}

function makeReconciliationItem(overrides = {}) {
  return {
    checkin_event_id: EVENT_1,
    checkout_event_id: "88888888-8888-4888-8888-888888888888",
    worker_account_id: WA_ID,
    entry_id: ENTRY_1,
    worker_full_name: "Nguyễn Văn A",
    employee_code_snapshot: "HRP-001",
    project_id: "prj-alpha",
    project_display_name: "Dự án Alpha",
    project_version_snapshot: 1,
    current_entry_project_id: "prj-alpha",
    current_entry_project_display_name: "Dự án Alpha",
    project_changed_mid_shift: false,
    needs_reconciliation: false,
    shift_business_date: "2026-12-01",
    checkin_at: "2026-12-01T01:05:00.000Z",
    checkout_at: "2026-12-01T10:30:00.000Z",
    checkin_distance_meters_exact: 12.4,
    checkout_distance_meters_exact: 15.2,
    shift_status: "COMPLETED",
    auto_closed: false,
    auto_closed_by_checkin_id: null,
    checkin_photo_id: null,
    checkin_photo_status: null,
    checkout_photo_id: null,
    checkout_photo_status: null,
    ...overrides,
  };
}

test("reconciliation-contract VN formatters handle same-day, overnight, missing, and status labels", () => {
  assert.equal(formatWorkerShiftDateVi("2026-12-03"), "03/12/2026");
  assert.equal(formatWorkerShiftTimeVi(null, "2026-12-01"), "—");
  assert.equal(formatWorkerShiftTimeVi("", "2026-12-01"), "—");
  // 01:05Z -> 08:05 Asia/Ho_Chi_Minh on 2026-12-01
  assert.equal(formatWorkerShiftTimeVi("2026-12-01T01:05:00.000Z", "2026-12-01"), "08:05");
  // 23:15Z on 2026-12-01 -> 06:15 on 2026-12-02 (+1 day in VN)
  assert.equal(
    formatWorkerShiftTimeVi("2026-12-01T23:15:00.000Z", "2026-12-01"),
    "06:15 (+1 ngày, 02/12)",
  );
  // 20:00Z on 2026-12-02 -> 03:00 on 2026-12-03 (+2 days vs 2026-12-01)
  assert.equal(
    formatWorkerShiftTimeVi("2026-12-02T20:00:00.000Z", "2026-12-01"),
    "03:00 (+2 ngày, 03/12)",
  );
  // Earlier calendar date than shiftBusinessDate falls back to full date
  assert.equal(
    formatWorkerShiftTimeVi("2026-11-30T10:00:00.000Z", "2026-12-01"),
    "17:00 (30/11/2026)",
  );
  assert.equal(formatWorkerShiftStatusLabel("COMPLETED"), "Đủ lượt");
  assert.equal(formatWorkerShiftStatusLabel("OPEN"), "Đang trong ca");
  assert.equal(formatWorkerShiftStatusLabel("MISSING_CHECKOUT"), "Thiếu lượt Ra");
  assert.equal(formatWorkerShiftStatusLabel("PROJECT_CHANGED_MID_SHIFT"), "Đổi dự án giữa ca");
});

test("repository calls hasReconciliationAccess and reconciliation_list_v2 with search & status", async () => {
  const rpcCalls = [];
  const repo = createWorkerAttendanceRepository(async (name, args) => {
    rpcCalls.push([name, args]);
    if (name === "worker_attendance_has_reconciliation_access") {
      return { data: true, error: null };
    }
    return {
      data: {
        actor_scope: "HR_ALL",
        scope_sources: ["ENTRY_ADMIN"],
        from_date: "2026-12-01",
        to_date: "2026-12-03",
        project_id: null,
        available_projects: [],
        summary: {
          total_shifts: 0,
          completed_count: 0,
          open_count: 0,
          missing_checkout_count: 0,
          project_changed_mid_shift_count: 0,
        },
        pagination: { page: 1, page_size: 25, total_count: 0, total_pages: 0 },
        items: [],
      },
      error: null,
    };
  });

  const accessOut = await repo.hasReconciliationAccess({
    auth_subject: AUTH_W,
    app_user_id: APP_W,
  });
  assert.deepEqual(accessOut, { ok: true, data: true });

  const listOut = await repo.listReconciliation({
    auth_subject: AUTH_W,
    app_user_id: APP_W,
    from_date: "2026-12-01",
    to_date: "2026-12-03",
    project_id: "prj-alpha",
    search: "Nguyen",
    status: "OPEN",
    page: 2,
    page_size: 50,
  });
  assert.equal(listOut.ok, true);
  assert.deepEqual(rpcCalls, [
    [
      "worker_attendance_has_reconciliation_access",
      { p_auth_subject: AUTH_W, p_app_user_id: APP_W },
    ],
    [
      "worker_attendance_reconciliation_list_v2",
      {
        p_auth_subject: AUTH_W,
        p_app_user_id: APP_W,
        p_from_date: "2026-12-01",
        p_to_date: "2026-12-03",
        p_project_id: "prj-alpha",
        p_search: "Nguyen",
        p_status: "OPEN",
        p_page: 2,
        p_page_size: 50,
        p_max_shift_hours: 16,
      },
    ],
  ]);
});

test("reconciliation list & export APIs enforce query validation, actor gates, and forward search/status", async () => {
  const adminFlags = { directEntryApiEnabled: "true", workerAttendanceEnabled: "true" };
  const calls = [];
  const deps = {
    resolveSession: adminSession(),
    repository: {
      async listReconciliation(input) {
        calls.push(input);
        return {
          ok: true,
          data: {
            actor_scope: "HR_ALL",
            scope_sources: ["ENTRY_ADMIN"],
            from_date: "2026-12-01",
            to_date: "2026-12-03",
            project_id: input.project_id,
            available_projects: [],
            summary: {
              total_shifts: 0,
              completed_count: 0,
              open_count: 0,
              missing_checkout_count: 0,
              project_changed_mid_shift_count: 0,
            },
            pagination: { page: input.page, page_size: input.page_size, total_count: 0, total_pages: 0 },
            items: [],
          },
        };
      },
    },
  };

  // Invalid date / range / search / status / pagination -> 400
  for (const url of [
    "https://app.local/api/worker-attendance/reconciliation?from_date=2026-02-30",
    "https://app.local/api/worker-attendance/reconciliation?from_date=2026-12-05&to_date=2026-12-01",
    "https://app.local/api/worker-attendance/reconciliation?status=BOGUS",
    `https://app.local/api/worker-attendance/reconciliation?search=${"a".repeat(101)}`,
    "https://app.local/api/worker-attendance/reconciliation?search=abc%00def",
    "https://app.local/api/worker-attendance/reconciliation?page=0",
    "https://app.local/api/worker-attendance/reconciliation?page_size=101",
  ]) {
    const res = await handleWorkerAttendanceReconciliationList(new Request(url), adminFlags, deps);
    assert.equal(res.status, 400, `Expected 400 for ${url}`);
  }
  assert.equal(calls.length, 0);

  // Worker / partner accounts are rejected (403)
  const workerBlocked = await handleWorkerAttendanceReconciliationExport(
    new Request("https://app.local/api/worker-attendance/reconciliation/export"),
    adminFlags,
    { ...deps, resolveSession: workerSession() },
  );
  assert.equal(workerBlocked.status, 403);

  // Valid trimmed search & status forwarded
  const okRes = await handleWorkerAttendanceReconciliationList(
    new Request("https://app.local/api/worker-attendance/reconciliation?from_date=2026-12-01&to_date=2026-12-03&search=%20%20Nguyen%20%20&status=MISSING_CHECKOUT&project_id=%20prj-1%20"),
    adminFlags,
    deps,
  );
  assert.equal(okRes.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].search, "Nguyen");
  assert.equal(calls[0].status, "MISSING_CHECKOUT");
  assert.equal(calls[0].project_id, "prj-1");
});

test("reconciliation XLSX export aggregates multiple pages, escapes formulas, formats overnight VN times, and enforces 10,000-row cap", async () => {
  const adminFlags = { directEntryApiEnabled: "true", workerAttendanceEnabled: "true" };
  const pagesCalled = [];
  const item1 = makeReconciliationItem({
    worker_full_name: "=cmd|'/c calc'!A0",
    employee_code_snapshot: "+00123",
    project_display_name: " -Dự án A",
    shift_business_date: "2026-12-01",
    checkin_at: "2026-12-01T14:30:00.000Z", // 21:30 VN same day
    checkout_at: "2026-12-01T22:15:00.000Z", // 05:15 VN next day (+1 ngày, 02/12)
    shift_status: "COMPLETED",
  });
  const item2 = makeReconciliationItem({
    checkin_event_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    worker_full_name: "@SUM(A1)",
    employee_code_snapshot: "HRP-002",
    project_display_name: "Dự án B\nLine2",
    shift_business_date: "2026-12-02",
    checkin_at: "2026-12-02T00:05:00.000Z", // 07:05 VN
    checkout_at: null,
    shift_status: "MISSING_CHECKOUT",
  });

  const exportRes = await handleWorkerAttendanceReconciliationExport(
    new Request("https://app.local/api/worker-attendance/reconciliation/export?from_date=2026-12-01&to_date=2026-12-03"),
    adminFlags,
    {
      resolveSession: adminSession(),
      repository: {
        async listReconciliation(input) {
          pagesCalled.push({ page: input.page, page_size: input.page_size });
          return {
            ok: true,
            data: {
              actor_scope: "HR_ALL",
              scope_sources: ["ENTRY_ADMIN"],
              from_date: "2026-12-01",
              to_date: "2026-12-03",
              project_id: null,
              available_projects: [],
              summary: {
                total_shifts: 2,
                completed_count: 1,
                open_count: 0,
                missing_checkout_count: 1,
                project_changed_mid_shift_count: 0,
              },
              pagination: {
                page: input.page,
                page_size: input.page_size,
                total_count: 2,
                total_pages: 2,
              },
              items: input.page === 1 ? [item1] : [item2],
            },
          };
        },
      },
    },
  );

  assert.equal(exportRes.status, 200);
  assert.equal(exportRes.headers.get("content-type"), WORKER_ATTENDANCE_EXPORT_XLSX_CONTENT_TYPE);
  assert.equal(
    exportRes.headers.get("content-disposition"),
    `attachment; filename="${workerAttendanceExportFilename("2026-12-01", "2026-12-03")}"`,
  );
  assert.deepEqual(pagesCalled, [
    { page: 1, page_size: WORKER_ATTENDANCE_REPORT_EXPORT_PAGE_SIZE },
    { page: 2, page_size: WORKER_ATTENDANCE_REPORT_EXPORT_PAGE_SIZE },
  ]);

  const excel = (await import("exceljs")).default;
  const wb = new excel.Workbook();
  await wb.xlsx.load(Buffer.from(await exportRes.arrayBuffer()));
  const ws = wb.worksheets[0];
  assert.equal(ws.rowCount, 3);
  assert.deepEqual(ws.getRow(1).values.slice(1), [...WORKER_ATTENDANCE_EXPORT_COLUMNS]);
  assert.deepEqual(ws.getRow(2).values.slice(1), [
    "1",
    "01/12/2026",
    "'+00123",
    "'=cmd|'/c calc'!A0",
    "' -Dự án A",
    "21:30",
    "05:15 (+1 ngày, 02/12)",
    "Đủ lượt",
  ]);
  assert.deepEqual(ws.getRow(3).values.slice(1), [
    "2",
    "02/12/2026",
    "HRP-002",
    "'@SUM(A1)",
    "Dự án B Line2",
    "07:05",
    "—",
    "Thiếu lượt Ra",
  ]);
  assert.equal(sanitizeSpreadsheetCellText("=1+1"), "'=1+1");
  assert.equal(buildWorkerAttendanceReconciliationXlsx.length, 1);

  // 422 row cap aborts on page 1 without fetching page 2
  const capCalls = [];
  const capRes = await handleWorkerAttendanceReconciliationExport(
    new Request("https://app.local/api/worker-attendance/reconciliation/export"),
    adminFlags,
    {
      resolveSession: adminSession(),
      repository: {
        async listReconciliation(input) {
          capCalls.push(input.page);
          return {
            ok: true,
            data: {
              actor_scope: "HR_ALL",
              scope_sources: ["ENTRY_ADMIN"],
              from_date: "2026-12-01",
              to_date: "2026-12-03",
              project_id: null,
              available_projects: [],
              summary: {
                total_shifts: WORKER_ATTENDANCE_REPORT_MAX_EXPORT_ROWS + 1,
                completed_count: 0,
                open_count: 0,
                missing_checkout_count: 0,
                project_changed_mid_shift_count: 0,
              },
              pagination: {
                page: 1,
                page_size: input.page_size,
                total_count: WORKER_ATTENDANCE_REPORT_MAX_EXPORT_ROWS + 1,
                total_pages: 101,
              },
              items: [item1],
            },
          };
        },
      },
    },
  );
  assert.equal(capRes.status, 422);
  const capBody = await capRes.json();
  assert.equal(capBody.code, "WORKER_ATTENDANCE_EXPORT_LIMIT_EXCEEDED");
  assert.deepEqual(capCalls, [1]);
});

test("reconciliation export handles single-snapshot RPC, 422 limit, and 409 fallback snapshot drift on 101-row concurrent insert", async () => {
  const adminFlags = { directEntryApiEnabled: "true", workerAttendanceEnabled: "true" };
  const rows101 = Array.from({ length: 101 }, (_, idx) =>
    makeReconciliationItem({
      checkin_event_id: `00000000-0000-4000-8000-${String(idx + 1).padStart(12, "0")}`,
      employee_code_snapshot: `HRP-${String(idx + 1).padStart(4, "0")}`,
    }),
  );

  // 1) Repository exportReconciliation maps 22023 WORKER_ATTENDANCE_EXPORT_LIMIT_EXCEEDED -> 422
  const repoWith422 = createWorkerAttendanceRepository(async () => ({
    data: null,
    error: { code: "22023", message: "WORKER_ATTENDANCE_EXPORT_LIMIT_EXCEEDED" },
  }));
  const repoOut422 = await repoWith422.exportReconciliation({
    auth_subject: AUTH_W,
    app_user_id: APP_W,
    from_date: null,
    to_date: null,
    project_id: null,
  });
  assert.deepEqual(repoOut422, {
    ok: false,
    kind: "db_rejected",
    status: 422,
    code: "WORKER_ATTENDANCE_EXPORT_LIMIT_EXCEEDED",
  });

  // 2) Single-snapshot exportReconciliation path returns 200 with all 101 unique rows + 422 guard
  let exportRpcCalls = 0;
  const singleSnapRes = await handleWorkerAttendanceReconciliationExport(
    new Request("https://app.local/api/worker-attendance/reconciliation/export"),
    adminFlags,
    {
      resolveSession: adminSession(),
      repository: {
        async exportReconciliation() {
          exportRpcCalls += 1;
          return {
            ok: true,
            data: {
              actor_scope: "HR_ALL",
              scope_sources: ["ENTRY_ADMIN"],
              from_date: "2026-12-01",
              to_date: "2026-12-03",
              total_count: 101,
              items: rows101,
            },
          };
        },
        async listReconciliation() {
          throw new Error("listReconciliation must not be called when exportReconciliation exists");
        },
      },
    },
  );
  assert.equal(singleSnapRes.status, 200);
  assert.equal(exportRpcCalls, 1);
  const excel = (await import("exceljs")).default;
  const wb101 = new excel.Workbook();
  await wb101.xlsx.load(Buffer.from(await singleSnapRes.arrayBuffer()));
  assert.equal(wb101.worksheets[0].rowCount, 102);

  const singleSnap422 = await handleWorkerAttendanceReconciliationExport(
    new Request("https://app.local/api/worker-attendance/reconciliation/export"),
    adminFlags,
    {
      resolveSession: adminSession(),
      repository: {
        async exportReconciliation() {
          return {
            ok: false,
            kind: "db_rejected",
            status: 422,
            code: "WORKER_ATTENDANCE_EXPORT_LIMIT_EXCEEDED",
          };
        },
        async listReconciliation() {
          throw new Error("listReconciliation must not be called");
        },
      },
    },
  );
  assert.equal(singleSnap422.status, 422);
  assert.equal((await singleSnap422.json()).code, "WORKER_ATTENDANCE_EXPORT_LIMIT_EXCEEDED");

  // 3) Fallback listReconciliation with 101 rows -> concurrent insert shifts page 2 -> 409 (never 200 with duplicates!)
  const pageCalls = [];
  const driftRes = await handleWorkerAttendanceReconciliationExport(
    new Request("https://app.local/api/worker-attendance/reconciliation/export"),
    adminFlags,
    {
      resolveSession: adminSession(),
      repository: {
        async listReconciliation(input) {
          pageCalls.push({ page: input.page, from_date: input.from_date, to_date: input.to_date });
          if (input.page === 1) {
            return {
              ok: true,
              data: {
                actor_scope: "HR_ALL",
                scope_sources: ["ENTRY_ADMIN"],
                from_date: "2026-11-27",
                to_date: "2026-12-03",
                project_id: null,
                available_projects: [],
                summary: {
                  total_shifts: 101,
                  completed_count: 101,
                  open_count: 0,
                  missing_checkout_count: 0,
                  project_changed_mid_shift_count: 0,
                },
                pagination: { page: 1, page_size: 100, total_count: 101, total_pages: 2 },
                items: rows101.slice(0, 100),
              },
            };
          }
          // Concurrent insert caused total_count=102 and shifted item #100 onto page 2
          return {
            ok: true,
            data: {
              actor_scope: "HR_ALL",
              scope_sources: ["ENTRY_ADMIN"],
              from_date: "2026-11-27",
              to_date: "2026-12-03",
              project_id: null,
              available_projects: [],
              summary: {
                total_shifts: 102,
                completed_count: 102,
                open_count: 0,
                missing_checkout_count: 0,
                project_changed_mid_shift_count: 0,
              },
              pagination: { page: 2, page_size: 100, total_count: 102, total_pages: 2 },
              items: [rows101[99], rows101[100]],
            },
          };
        },
      },
    },
  );
  assert.equal(driftRes.status, 409);
  assert.equal((await driftRes.json()).code, "WORKER_ATTENDANCE_EXPORT_SNAPSHOT_CHANGED");
  assert.deepEqual(pageCalls, [
    { page: 1, from_date: null, to_date: null },
    { page: 2, from_date: "2026-11-27", to_date: "2026-12-03" },
  ]);

  // Same total_count=101 but duplicate item on page 2 -> also 409
  const dupRes = await handleWorkerAttendanceReconciliationExport(
    new Request("https://app.local/api/worker-attendance/reconciliation/export"),
    adminFlags,
    {
      resolveSession: adminSession(),
      repository: {
        async listReconciliation(input) {
          return {
            ok: true,
            data: {
              actor_scope: "HR_ALL",
              scope_sources: ["ENTRY_ADMIN"],
              from_date: "2026-11-27",
              to_date: "2026-12-03",
              project_id: null,
              available_projects: [],
              summary: {
                total_shifts: 101,
                completed_count: 101,
                open_count: 0,
                missing_checkout_count: 0,
                project_changed_mid_shift_count: 0,
              },
              pagination: { page: input.page, page_size: 100, total_count: 101, total_pages: 2 },
              items: input.page === 1 ? rows101.slice(0, 100) : [rows101[99]],
            },
          };
        },
      },
    },
  );
  assert.equal(dupRes.status, 409);
  assert.equal((await dupRes.json()).code, "WORKER_ATTENDANCE_EXPORT_SNAPSHOT_CHANGED");
});

test("worker attendance history normalizes recorded_at and checkout_at to exact 3-digit millisecond UTC ISO (.SSSZ)", async () => {
  assert.equal(
    normalizeWorkerAttendanceTimestampIso("2026-12-03T01:05:00.999999Z"),
    "2026-12-03T01:05:00.999Z",
  );
  assert.equal(
    normalizeWorkerAttendanceTimestampIso("2026-12-03 08:05:00.123456+07"),
    "2026-12-03T01:05:00.123Z",
  );
  assert.equal(
    normalizeWorkerAttendanceTimestampIso("2026-12-03T01:05:00Z"),
    "2026-12-03T01:05:00.000Z",
  );

  const repo = createWorkerAttendanceRepository(async (name, args) => {
    assert.equal(name, "worker_attendance_list_history");
    assert.equal(args.p_page, 1);
    return {
      data: {
        items: [
          {
            event_id: EVENT_1,
            recorded_at: "2026-12-03T01:05:00.999999+00:00",
            checkout_at: "2026-12-03 10:30:00.045678+00",
            project: "Dự án Alpha",
            checkin_photo_state: "AVAILABLE",
            checkout_photo_state: "AVAILABLE",
            checkout_event_id: "88888888-8888-4888-8888-888888888888",
            status: "COMPLETED",
          },
          {
            event_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            recorded_at: "2026-12-03T14:00:00Z",
            checkout_at: null,
            project: "Dự án Beta",
            checkin_photo_state: "NONE",
            checkout_photo_state: "NONE",
            checkout_event_id: null,
            status: "OPEN",
          },
        ],
        has_more: false,
      },
      error: null,
    };
  });

  const historyRes = await handleWorkerAttendanceHistory(
    new Request("https://app.local/api/worker/attendance/history?page=1"),
    flags,
    { resolveSession: workerSession(), repository: repo },
  );
  assert.equal(historyRes.status, 200);
  const historyBody = await historyRes.json();
  assert.equal(historyBody.ok, true);
  assert.equal(historyBody.items[0].recorded_at, "2026-12-03T01:05:00.999Z");
  assert.equal(historyBody.items[0].checkout_at, "2026-12-03T10:30:00.045Z");
  assert.equal(historyBody.items[1].recorded_at, "2026-12-03T14:00:00.000Z");
  assert.equal(historyBody.items[1].checkout_at, null);
  for (const item of historyBody.items) {
    assert.match(item.recorded_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  }
});

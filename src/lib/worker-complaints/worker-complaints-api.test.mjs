import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import sharp from "sharp";

import {
  handleBiAddComplaintMessage,
  handleBiGetComplaint,
  handleBiGetComplaintPhoto,
  handleBiGetComplaintsAccess,
  handleBiGetComplaintsAnalytics,
  handleBiListComplaints,
  handleBiUpdateComplaint,
  handleWorkerAddComplaintMessage,
  handleWorkerAppealComplaint,
  handleWorkerCreateComplaint,
  handleWorkerGetComplaint,
  handleWorkerGetComplaintPhoto,
  handleWorkerListComplaints,
} from "./api.ts";
import {
  parseBiComplaintsAnalyticsQuery,
  parseBiComplaintsListQuery,
  parseBiUpdateComplaintBody,
  parseWorkerComplaintAppealBody,
  parseWorkerComplaintCreateFields,
} from "./contract.ts";
import {
  buildWorkerComplaintPhotoObjectKey,
  isValidWorkerComplaintPhotoKey,
  sanitizeWorkerComplaintPhoto,
} from "./storage.ts";

const WORKER_SUB = "11111111-1111-4111-8111-111111111111";
const WORKER_UID = "22222222-2222-4222-8222-222222222222";
const WORKER_ACC_ID = "33333333-3333-4333-8333-333333333333";
const STAFF_SUB = "44444444-4444-4444-8444-444444444444";
const STAFF_UID = "55555555-5555-4555-8555-555555555555";
const COMPLAINT_ID = "66666666-6666-4666-8666-666666666666";
const PHOTO_ID = "77777777-7777-4777-8777-777777777777";
const MSG_ID = "88888888-8888-4888-8888-888888888888";

function workerSession() {
  return async () => ({
    actor: {
      ok: true,
      actor: {
        auth_subject: WORKER_SUB,
        app_user_id: WORKER_UID,
        display_name: "Cong Nhan Test",
        enabled: true,
        capabilities: [],
        scopes: [],
        allowed_worker_tabs: [],
        worker_account: {
          worker_account_id: WORKER_ACC_ID,
          cccd_masked: "********0301",
          cccd_last4: "0301",
          display_name: "Cong Nhan Test",
          must_change_password: false,
          account_state: "ACTIVE",
          activated_at: "2026-12-01T00:00:00.000Z",
          verified_episode_count: 2,
        },
      },
    },
  });
}

function staffSession() {
  return async () => ({
    actor: {
      ok: true,
      actor: {
        auth_subject: STAFF_SUB,
        app_user_id: STAFF_UID,
        display_name: "HR Staff",
        enabled: true,
        capabilities: ["audit_view"],
        scopes: [],
        allowed_worker_tabs: [],
      },
    },
  });
}

function unauthSession() {
  return async () => ({
    actor: { ok: false, reason: "UNAUTHENTICATED" },
  });
}

function createMemoryStorage() {
  const objects = new Map();
  const deleted = [];
  return {
    objects,
    deleted,
    bucket: () => "hrp-docs",
    environment: () => "production",
    buildObjectKey: ({ workerAccountId, complaintId, photoId, mimeType }) =>
      buildWorkerComplaintPhotoObjectKey("production", workerAccountId, complaintId, photoId, mimeType),
    putPhoto: async ({ key, bytes }) => {
      objects.set(key, new Uint8Array(bytes));
    },
    readPhoto: async (key) => objects.get(key) ?? null,
    deletePhoto: async (key) => {
      deleted.push(key);
      objects.delete(key);
    },
  };
}

function sampleComplaintDetail(overrides = {}) {
  return {
    complaint_id: COMPLAINT_ID,
    complaint_code: "KN-202612-0001",
    category: "ATTENDANCE",
    is_confidential_to_pm: false,
    routing_tier: "PROJECT_AND_HR",
    title: "Thieu 1 ngay cong",
    description: "Toi di lam du ngay 10/12 nhung bang cong bi thieu.",
    status: "OPEN",
    entry_id: null,
    project_id: "prj_alpha",
    project_name: "Du an Alpha",
    resolution_summary: null,
    version: 1,
    created_at: "2026-12-16T05:00:00.000Z",
    updated_at: "2026-12-16T05:00:00.000Z",
    resolved_at: null,
    photos: [],
    messages: [],
    ...overrides,
  };
}

async function makeTinyPngBuffer() {
  return sharp({
    create: { width: 8, height: 8, channels: 3, background: { r: 20, g: 120, b: 220 } },
  })
    .png()
    .toBuffer();
}

async function makeJpegWithExifBuffer() {
  return sharp({
    create: { width: 12, height: 12, channels: 3, background: { r: 200, g: 40, b: 40 } },
  })
    .withMetadata({
      exif: {
        IFD0: {
          Make: "SecretPhone",
          Model: "GPS-Tracker-9000",
          ImageDescription: "Sensitive EXIF payload",
        },
      },
    })
    .jpeg({ quality: 90 })
    .toBuffer();
}

describe("Worker Complaints API & Photo Storage Security", () => {
  it("strips EXIF metadata via sharp re-encode, rejects SVG/polyglot, and validates storage keys", async () => {
    const rawJpeg = await makeJpegWithExifBuffer();
    const beforeMeta = await sharp(rawJpeg).metadata();
    assert.ok(beforeMeta.exif, "Input JPEG must contain EXIF metadata before sanitization");

    const sanitized = await sanitizeWorkerComplaintPhoto({
      bytes: new Uint8Array(rawJpeg),
      declaredMimeType: "image/jpeg",
    });
    assert.equal(sanitized.ok, true);
    assert.equal(sanitized.photo.mimeType, "image/jpeg");
    assert.equal(sanitized.photo.ext, "jpg");
    assert.equal(sanitized.photo.sizeBytes, sanitized.photo.bytes.byteLength);
    assert.equal(
      sanitized.photo.sha256,
      createHash("sha256").update(sanitized.photo.bytes).digest("hex"),
    );

    const afterMeta = await sharp(Buffer.from(sanitized.photo.bytes)).metadata();
    assert.equal(afterMeta.exif, undefined, "Sanitized JPEG must have EXIF completely stripped");

    // Valid JPEG carrying `<svg` / `<script` text inside EXIF metadata MUST NOT false-positive;
    // sharp re-encode strips the metadata cleanly.
    const jpegWithSvgInExif = await sharp({
      create: { width: 12, height: 12, channels: 3, background: { r: 60, g: 140, b: 200 } },
    })
      .withMetadata({
        exif: {
          IFD0: {
            ImageDescription: "<svg><script>not-a-polyglot</script></svg>",
          },
        },
      })
      .jpeg({ quality: 90 })
      .toBuffer();
    assert.equal(
      jpegWithSvgInExif.toString("latin1").toLowerCase().includes("<svg"),
      true,
      "Fixture JPEG must contain literal '<svg' bytes inside EXIF segment",
    );
    const sanitizedSvgExif = await sanitizeWorkerComplaintPhoto({
      bytes: new Uint8Array(jpegWithSvgInExif),
      declaredMimeType: "image/jpeg",
    });
    assert.equal(sanitizedSvgExif.ok, true, "Valid JPEG containing '<svg' in EXIF must pass without false positive");
    const strippedSvgMeta = await sharp(Buffer.from(sanitizedSvgExif.photo.bytes)).metadata();
    assert.equal(strippedSvgMeta.exif, undefined, "EXIF containing '<svg' must be stripped after re-encode");

    // Reject SVG / trailing-bytes polyglot across PNG (after IEND), JPEG (after EOI), and WebP (past RIFF size)
    const svgRes = await sanitizeWorkerComplaintPhoto({
      bytes: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
      declaredMimeType: "image/svg+xml",
    });
    assert.equal(svgRes.ok, false);
    assert.equal(svgRes.code, "WORKER_COMPLAINT_PHOTO_INVALID");

    const polyglotPng = await makeTinyPngBuffer();
    const polyglotBytes = Buffer.concat([polyglotPng, Buffer.from("<script>alert(1)</script>")]);
    const polyRes = await sanitizeWorkerComplaintPhoto({
      bytes: new Uint8Array(polyglotBytes),
      declaredMimeType: "image/png",
    });
    assert.equal(polyRes.ok, false);

    const polyglotJpegBytes = Buffer.concat([rawJpeg, Buffer.from("<!-- trailing polyglot -->")]);
    const polyJpegRes = await sanitizeWorkerComplaintPhoto({
      bytes: new Uint8Array(polyglotJpegBytes),
      declaredMimeType: "image/jpeg",
    });
    assert.equal(polyJpegRes.ok, false);

    const tinyWebp = await sharp({
      create: { width: 8, height: 8, channels: 3, background: { r: 30, g: 180, b: 90 } },
    })
      .webp({ quality: 85 })
      .toBuffer();
    const cleanWebpRes = await sanitizeWorkerComplaintPhoto({
      bytes: new Uint8Array(tinyWebp),
      declaredMimeType: "image/webp",
    });
    assert.equal(cleanWebpRes.ok, true);

    const polyglotWebpBytes = Buffer.concat([tinyWebp, Buffer.from("<script>x</script>")]);
    const polyWebpRes = await sanitizeWorkerComplaintPhoto({
      bytes: new Uint8Array(polyglotWebpBytes),
      declaredMimeType: "image/webp",
    });
    assert.equal(polyWebpRes.ok, false);

    // Key validation
    const validKey = buildWorkerComplaintPhotoObjectKey(
      "production",
      WORKER_ACC_ID,
      COMPLAINT_ID,
      PHOTO_ID,
      "image/png",
    );
    assert.equal(isValidWorkerComplaintPhotoKey(validKey), true);
    assert.equal(isValidWorkerComplaintPhotoKey("../escape/photo.png"), false);
  });

  it("enforces 4 active categories (rejects OTHER), deterministic confidentiality, optional title, and PATCH summary presence", () => {
    const pmFields = parseWorkerComplaintCreateFields({
      category: "PROJECT_MANAGER",
      title: undefined,
      description: "Mo ta chi tiet van de quan ly du an tai xuong.",
      entry_id: null,
      is_confidential_to_pm: "false",
      idempotency_key: "cmp-pm-force-000001",
      headerIdempotencyKey: null,
    });
    assert.equal(pmFields.ok, true);
    assert.equal(pmFields.value.is_confidential_to_pm, true);
    assert.equal(pmFields.value.title, null);

    // Non-PM category ALWAYS overrides is_confidential_to_pm=true -> false and ignores client title
    const attFields = parseWorkerComplaintCreateFields({
      category: "ATTENDANCE",
      title: "Tieu de gui tu client cu",
      description: "Mo ta thieu cong ngay 12/12 ca dem tai nha may.",
      entry_id: null,
      is_confidential_to_pm: "true",
      idempotency_key: "cmp-att-override-01",
      headerIdempotencyKey: null,
    });
    assert.equal(attFields.ok, true);
    assert.equal(attFields.value.is_confidential_to_pm, false);
    assert.equal(attFields.value.title, null);

    // Category OTHER is rejected on creation with 400 WORKER_COMPLAINT_INVALID_INPUT
    const otherFields = parseWorkerComplaintCreateFields({
      category: "OTHER",
      description: "Thu gui loai khieu nai OTHER phai bi chan.",
      entry_id: null,
      is_confidential_to_pm: "false",
      idempotency_key: "cmp-other-reject-01",
      headerIdempotencyKey: null,
    });
    assert.equal(otherFields.ok, false);
    assert.equal(otherFields.code, "WORKER_COMPLAINT_INVALID_INPUT");

    const omitSummary = parseBiUpdateComplaintBody(
      { expected_version: 1, status: "IN_PROGRESS" },
      "upd-omit-summary-001",
    );
    assert.equal(omitSummary.ok, true);
    assert.equal(omitSummary.value.has_resolution_summary, false);
    assert.equal(omitSummary.value.resolution_summary, null);

    const clearSummary = parseBiUpdateComplaintBody(
      { expected_version: 2, resolution_summary: null },
      "upd-clear-summary-01",
    );
    assert.equal(clearSummary.ok, true);
    assert.equal(clearSummary.value.has_resolution_summary, true);
    assert.equal(clearSummary.value.resolution_summary, null);
  });

  it("handles POST /api/worker/complaints without title, up to 10 photos, rejects 11, and cleans up orphans on DB error & replay", async () => {
    const pngBytes = await makeTinyPngBuffer();
    const storage = createMemoryStorage();
    let capturedInput = null;
    let nextOutcome = { ok: true, data: { idempotent_replay: false, complaint: sampleComplaintDetail() } };

    const repository = {
      createWorkerComplaint: async (input) => {
        capturedInput = input;
        return nextOutcome;
      },
    };

    const makeMultipartReq = (photoCount, idemKey, headers = {}) => {
      const form = new FormData();
      form.append("category", "ATTENDANCE");
      form.append("description", "Em di lam du ngay 10/12 nhung he thong chua ghi nhan.");
      for (let i = 0; i < photoCount; i += 1) {
        form.append("photos", new File([pngBytes], `ev-${i + 1}.png`, { type: "image/png" }));
      }
      return new Request("https://hrpartner.vn/api/worker/complaints", {
        method: "POST",
        headers: {
          origin: "https://hrpartner.vn",
          host: "hrpartner.vn",
          "idempotency-key": idemKey,
          ...headers,
        },
        body: form,
      });
    };

    // 1. Happy path 10 photos (omitted title & is_confidential_to_pm) -> 201 + exact keys
    const res201 = await handleWorkerCreateComplaint(
      makeMultipartReq(10, "cmp-upload-happy-001"),
      "true",
      { resolveSession: workerSession(), repository, storage },
    );
    assert.equal(res201.status, 201);
    const body201 = await res201.json();
    assert.deepEqual(Object.keys(body201).sort(), ["complaint", "idempotent_replay"]);
    assert.equal(capturedInput.title, null);
    assert.equal(capturedInput.is_confidential_to_pm, false);
    assert.equal(capturedInput.photos.length, 10);
    assert.equal(isValidWorkerComplaintPhotoKey(capturedInput.photos[0].storage_key), true);
    assert.equal(storage.objects.size, 10);

    // 2. >10 photos (11) -> 400 WORKER_COMPLAINT_TOO_MANY_PHOTOS (0 extra storage uploads)
    const resTooMany = await handleWorkerCreateComplaint(
      makeMultipartReq(11, "cmp-upload-11photos1"),
      "true",
      { resolveSession: workerSession(), repository, storage },
    );
    assert.equal(resTooMany.status, 400);
    assert.equal((await resTooMany.json()).code, "WORKER_COMPLAINT_TOO_MANY_PHOTOS");
    assert.equal(storage.objects.size, 10);

    // 3. DB error after upload -> deletes orphan uploaded objects immediately
    nextOutcome = { ok: false, code: "WORKER_COMPLAINT_ENTRY_INVALID" };
    const resDbFail = await handleWorkerCreateComplaint(
      makeMultipartReq(2, "cmp-upload-dbfail-01"),
      "true",
      { resolveSession: workerSession(), repository, storage },
    );
    assert.equal(resDbFail.status, 422);
    assert.equal((await resDbFail.json()).code, "WORKER_COMPLAINT_ENTRY_INVALID");
    assert.equal(storage.deleted.length, 2, "Orphan photos must be cleaned up on DB failure");
    assert.equal(storage.objects.size, 10);

    // 4. Idempotent replay -> 200 and cleans up newly uploaded duplicate objects
    nextOutcome = { ok: true, data: { idempotent_replay: true, complaint: sampleComplaintDetail() } };
    const resReplay = await handleWorkerCreateComplaint(
      makeMultipartReq(1, "cmp-upload-happy-001"),
      "true",
      { resolveSession: workerSession(), repository, storage },
    );
    assert.equal(resReplay.status, 200);
    assert.equal((await resReplay.json()).idempotent_replay, true);
    assert.equal(storage.deleted.length, 3, "Duplicate upload on replay must be cleaned up");

    // 5. CSRF cross-origin & disallowed authority headers rejected
    const resCsrf = await handleWorkerCreateComplaint(
      makeMultipartReq(0, "cmp-csrf-00000000001", { origin: "https://evil.example" }),
      "true",
      { resolveSession: workerSession(), repository, storage },
    );
    assert.equal(resCsrf.status, 403);
    assert.equal((await resCsrf.json()).code, "CSRF_REJECTED");

    const resHeader = await handleWorkerCreateComplaint(
      makeMultipartReq(0, "cmp-hdr-000000000001", { "x-routing-tier": "HR_BOD_ONLY" }),
      "true",
      { resolveSession: workerSession(), repository, storage },
    );
    assert.equal(resHeader.status, 400);
    assert.equal((await resHeader.json()).code, "CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  });

  it("streams verified complaint photos with strict security headers and fails closed on tampered bytes", async () => {
    const pngBytes = new Uint8Array(await makeTinyPngBuffer());
    const sha = createHash("sha256").update(pngBytes).digest("hex");
    const storage = createMemoryStorage();
    const key = storage.buildObjectKey({
      workerAccountId: WORKER_ACC_ID,
      complaintId: COMPLAINT_ID,
      photoId: PHOTO_ID,
      mimeType: "image/png",
    });
    await storage.putPhoto({ key, bytes: pngBytes, mimeType: "image/png" });

    const photoMeta = {
      photo_id: PHOTO_ID,
      complaint_id: COMPLAINT_ID,
      storage_bucket: "hrp-docs",
      storage_key: key,
      mime_type: "image/png",
      size_bytes: pngBytes.byteLength,
      sha256: sha,
    };
    const repository = {
      getWorkerComplaintPhotoMeta: async () => ({ ok: true, data: photoMeta }),
      getBiComplaintPhotoMeta: async () => ({ ok: true, data: photoMeta }),
    };

    const res = await handleWorkerGetComplaintPhoto(
      new Request(`https://hrpartner.vn/api/worker/complaints/${COMPLAINT_ID}/photos/${PHOTO_ID}`),
      COMPLAINT_ID,
      PHOTO_ID,
      "true",
      { resolveSession: workerSession(), repository, storage },
    );
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "image/png");
    assert.equal(res.headers.get("content-security-policy"), "default-src 'none'; sandbox");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.headers.get("referrer-policy"), "no-referrer");
    assert.equal(res.headers.get("cache-control"), "private, no-store");
    assert.equal(res.headers.get("vary"), "Cookie");
    assert.deepEqual(new Uint8Array(await res.arrayBuffer()), pngBytes);

    // Tamper 1 byte in object storage -> MUST fail closed with 503
    const tampered = new Uint8Array(pngBytes);
    tampered[tampered.byteLength - 1] ^= 0xff;
    storage.objects.set(key, tampered);

    const tamperedRes = await handleBiGetComplaintPhoto(
      new Request(`https://bi.hrpartner.vn/api/worker-complaints/${COMPLAINT_ID}/photos/${PHOTO_ID}`),
      COMPLAINT_ID,
      PHOTO_ID,
      "true",
      { resolveSession: staffSession(), repository, storage },
    );
    assert.equal(tamperedRes.status, 503);
    assert.equal((await tamperedRes.json()).code, "WORKER_COMPLAINT_STORAGE_UNAVAILABLE");

    // Bucket mismatch -> MUST fail closed with 503 before reading storage
    let readCalledOnMismatch = false;
    const mismatchStorage = {
      ...storage,
      readPhoto: async () => {
        readCalledOnMismatch = true;
        return pngBytes;
      },
    };
    const mismatchRepo = {
      getWorkerComplaintPhotoMeta: async () => ({
        ok: true,
        data: { ...photoMeta, storage_bucket: "wrong-bucket" },
      }),
    };
    const mismatchRes = await handleWorkerGetComplaintPhoto(
      new Request(`https://hrpartner.vn/api/worker/complaints/${COMPLAINT_ID}/photos/${PHOTO_ID}`),
      COMPLAINT_ID,
      PHOTO_ID,
      "true",
      { resolveSession: workerSession(), repository: mismatchRepo, storage: mismatchStorage },
    );
    assert.equal(mismatchRes.status, 503);
    assert.equal((await mismatchRes.json()).code, "WORKER_COMPLAINT_STORAGE_UNAVAILABLE");
    assert.equal(readCalledOnMismatch, false, "Storage must not be read when bucket mismatches");
  });

  it("enforces worker/BI isolation, closed complaint 409, OCC 409, and exact top-level wire contracts", async () => {
    const repository = {
      listWorkerComplaints: async () => ({
        ok: true,
        data: {
          worker_account_id: WORKER_ACC_ID,
          total: 0,
          limit: 20,
          offset: 0,
          counts: { total: 0, open: 0, in_progress: 0, resolved: 0, rejected: 0 },
          items: [],
          episodes: [],
        },
      }),
      getWorkerComplaint: async () => ({ ok: true, data: { complaint: sampleComplaintDetail() } }),
      addWorkerComplaintMessage: async () => ({ ok: false, code: "WORKER_COMPLAINT_CLOSED" }),
      getBiAccess: async () => ({
        ok: true,
        data: {
          can_view: true,
          can_manage: true,
          can_view_hr_bod_only: true,
          can_escalate_to_hr_bod: true,
          managed_project_ids: [],
        },
      }),
      listBiComplaints: async () => ({
        ok: true,
        data: {
          total: 0,
          limit: 30,
          offset: 0,
          counts: { total: 0, open: 0, in_progress: 0, resolved: 0, rejected: 0 },
          items: [],
          access: {
            can_view: true,
            can_manage: true,
            can_view_hr_bod_only: true,
            can_escalate_to_hr_bod: true,
            managed_project_ids: [],
          },
        },
      }),
      getBiComplaint: async () => ({ ok: false, code: "WORKER_COMPLAINT_FORBIDDEN" }),
      updateBiComplaint: async () => ({ ok: false, code: "WORKER_COMPLAINT_VERSION_CONFLICT" }),
      addBiComplaintMessage: async () => ({
        ok: true,
        data: {
          idempotent_replay: false,
          message: {
            message_id: MSG_ID,
            sender_kind: "STAFF",
            sender_app_user_id: STAFF_UID,
            sender_display_label: "Nhân sự / Ban Quản trị",
            visibility: "INTERNAL_ONLY",
            body: "Ghi chu noi bo HR",
            created_at: "2026-12-16T05:10:00.000Z",
          },
        },
      }),
    };

    // Staff account calling worker endpoint -> 403 WORKER_FORBIDDEN
    const staffOnWorker = await handleWorkerListComplaints(
      new Request("https://hrpartner.vn/api/worker/complaints"),
      "true",
      { resolveSession: staffSession(), repository },
    );
    assert.equal(staffOnWorker.status, 403);
    assert.equal((await staffOnWorker.json()).code, "WORKER_FORBIDDEN");

    // Worker account calling BI endpoint -> 403 WORKER_COMPLAINT_FORBIDDEN
    const workerOnBi = await handleBiGetComplaintsAccess(
      new Request("https://bi.hrpartner.vn/api/worker-complaints/access"),
      "true",
      { resolveSession: workerSession(), repository },
    );
    assert.equal(workerOnBi.status, 403);
    assert.equal((await workerOnBi.json()).code, "WORKER_COMPLAINT_FORBIDDEN");

    // Unauthenticated -> 401 UNAUTHENTICATED
    const unauthBi = await handleBiListComplaints(
      new Request("https://bi.hrpartner.vn/api/worker-complaints"),
      "true",
      { resolveSession: unauthSession(), repository },
    );
    assert.equal(unauthBi.status, 401);

    // Worker detail returns top-level { complaint }
    const wDetail = await handleWorkerGetComplaint(
      new Request(`https://hrpartner.vn/api/worker/complaints/${COMPLAINT_ID}`),
      COMPLAINT_ID,
      "true",
      { resolveSession: workerSession(), repository },
    );
    assert.equal(wDetail.status, 200);
    const wDetailJson = await wDetail.json();
    assert.deepEqual(Object.keys(wDetailJson), ["complaint"]);

    // Worker message on closed complaint -> 409 WORKER_COMPLAINT_CLOSED
    const closedRes = await handleWorkerAddComplaintMessage(
      new Request(`https://hrpartner.vn/api/worker/complaints/${COMPLAINT_ID}/messages`, {
        method: "POST",
        headers: {
          origin: "https://hrpartner.vn",
          host: "hrpartner.vn",
          "content-type": "application/json",
          "idempotency-key": "wmsg-closed-api-0001",
        },
        body: JSON.stringify({ body: "Gui tin nhan them" }),
      }),
      COMPLAINT_ID,
      "true",
      { resolveSession: workerSession(), repository },
    );
    assert.equal(closedRes.status, 409);
    assert.equal((await closedRes.json()).code, "WORKER_COMPLAINT_CLOSED");

    // PM forbidden on HR_BOD_ONLY -> 403 WORKER_COMPLAINT_FORBIDDEN
    const pmForbidden = await handleBiGetComplaint(
      new Request(`https://bi.hrpartner.vn/api/worker-complaints/${COMPLAINT_ID}`),
      COMPLAINT_ID,
      "true",
      { resolveSession: staffSession(), repository },
    );
    assert.equal(pmForbidden.status, 403);
    assert.equal((await pmForbidden.json()).code, "WORKER_COMPLAINT_FORBIDDEN");

    // OCC version conflict -> 409 WORKER_COMPLAINT_VERSION_CONFLICT
    const occConflict = await handleBiUpdateComplaint(
      new Request(`https://bi.hrpartner.vn/api/worker-complaints/${COMPLAINT_ID}`, {
        method: "PATCH",
        headers: {
          origin: "https://bi.hrpartner.vn",
          host: "bi.hrpartner.vn",
          "content-type": "application/json",
          "idempotency-key": "upd-occ-conflict-001",
        },
        body: JSON.stringify({ expected_version: 1, status: "RESOLVED" }),
      }),
      COMPLAINT_ID,
      "true",
      { resolveSession: staffSession(), repository },
    );
    assert.equal(occConflict.status, 409);
    assert.equal((await occConflict.json()).code, "WORKER_COMPLAINT_VERSION_CONFLICT");

    // BI add INTERNAL_ONLY message -> 201 top-level { idempotent_replay, message }
    const biMsgRes = await handleBiAddComplaintMessage(
      new Request(`https://bi.hrpartner.vn/api/worker-complaints/${COMPLAINT_ID}/messages`, {
        method: "POST",
        headers: {
          origin: "https://bi.hrpartner.vn",
          host: "bi.hrpartner.vn",
          "content-type": "application/json",
          "idempotency-key": "bi-msg-internal-0001",
        },
        body: JSON.stringify({ body: "Ghi chu noi bo HR", visibility: "INTERNAL_ONLY" }),
      }),
      COMPLAINT_ID,
      "true",
      { resolveSession: staffSession(), repository },
    );
    assert.equal(biMsgRes.status, 201);
    const biMsgJson = await biMsgRes.json();
    assert.deepEqual(Object.keys(biMsgJson).sort(), ["idempotent_replay", "message"]);
    assert.equal(biMsgJson.message.visibility, "INTERNAL_ONLY");
    assert.equal(biMsgJson.message.sender_app_user_id, STAFF_UID);
  });

  it("handles V2 Worker Appeal (201/200/409/403), BI Analytics (200/403/400), extended BI list filters & PATCH V2 governance fields", async () => {
    // 1. Parsers
    const badAppeal = parseWorkerComplaintAppealBody({ reason: "Ngan" }, "appeal-idem-0000001");
    assert.equal(badAppeal.ok, false);
    const okAppeal = parseWorkerComplaintAppealBody(
      { reason: "Toi chua hai long voi ket qua xu ly cong ca dem." },
      "appeal-idem-0000001",
    );
    assert.equal(okAppeal.ok, true);

    const okListQ = parseBiComplaintsListQuery(
      new URL(
        "https://bi.hrpartner.vn/api/worker-complaints?assignee=unassigned&appealed_only=true&quality_verdict=VALID",
      ),
    );
    assert.equal(okListQ.ok, true);
    if (okListQ.ok) {
      assert.equal(okListQ.value.assignee, "unassigned");
      assert.equal(okListQ.value.appealed_only, true);
      assert.equal(okListQ.value.quality_verdict, "VALID");
    }

    const badAnalyticsQ = parseBiComplaintsAnalyticsQuery(
      new URL("https://bi.hrpartner.vn/api/worker-complaints/analytics?from_date=2026-12-20&to_date=2026-12-01"),
    );
    assert.equal(badAnalyticsQ.ok, false);

    const okPatchV2 = parseBiUpdateComplaintBody(
      {
        expected_version: 2,
        claim_self: true,
        assigned_app_user_id: STAFF_UID,
        quality_verdict: "VALID",
        quality_verdict_note: "Da xac minh",
        target_pm_app_user_id: null,
      },
      "patch-v2-idem-000001",
    );
    assert.equal(okPatchV2.ok, true);
    if (okPatchV2.ok) {
      assert.equal(okPatchV2.value.claim_self, true);
      assert.equal(okPatchV2.value.has_assigned_app_user_id, true);
      assert.equal(okPatchV2.value.assigned_app_user_id, STAFF_UID);
      assert.equal(okPatchV2.value.quality_verdict, "VALID");
      assert.equal(okPatchV2.value.has_target_pm_app_user_id, true);
      assert.equal(okPatchV2.value.target_pm_app_user_id, null);
    }

    // 2. Appeal handler: 201 created, 200 replay, 409 not allowed
    let appealCall = 0;
    const appealRepo = {
      appealWorkerComplaint: async () => {
        appealCall += 1;
        if (appealCall === 1) {
          return {
            ok: true,
            data: {
              idempotent_replay: false,
              complaint: {
                ...sampleComplaintDetail(),
                routing_tier: "HR_BOD_ONLY",
                is_confidential_to_pm: true,
                status: "IN_PROGRESS",
                appeal_count: 1,
                can_appeal: false,
                hotline_phone: "0366 060 116",
                hotline_tel: "0366060116",
                project_managers: [],
              },
            },
          };
        }
        if (appealCall === 2) {
          return {
            ok: true,
            data: {
              idempotent_replay: true,
              complaint: {
                ...sampleComplaintDetail(),
                routing_tier: "HR_BOD_ONLY",
                is_confidential_to_pm: true,
                status: "IN_PROGRESS",
                appeal_count: 1,
                can_appeal: false,
              },
            },
          };
        }
        return { ok: false, code: "WORKER_COMPLAINT_APPEAL_NOT_ALLOWED" };
      },
      getBiComplaintsAnalytics: async () => ({
        ok: true,
        data: {
          range: { from_date: "2026-12-01", to_date: "2026-12-16" },
          summary: {
            total: 4,
            open: 1,
            in_progress: 1,
            resolved: 2,
            rejected: 0,
            hr_bod_only: 2,
            appealed: 1,
            unassigned: 1,
            verdict_valid: 2,
            verdict_partially_valid: 0,
            verdict_unfounded: 0,
            verdict_spam_duplicate: 0,
            verdict_unrated: 2,
            valid_rate_pct: 100,
            unfounded_or_spam_rate_pct: 0,
            avg_resolution_hours: 4.5,
          },
          project_matrix: [],
          pm_scorecard: [],
          worker_quality: [],
          assignable_staff: [],
        },
      }),
    };

    const mkAppealReq = () =>
      new Request(`https://hrpartner.vn/api/worker/complaints/${COMPLAINT_ID}/appeal`, {
        method: "POST",
        headers: {
          origin: "https://hrpartner.vn",
          host: "hrpartner.vn",
          "content-type": "application/json",
          "idempotency-key": "appeal-api-test-0001",
        },
        body: JSON.stringify({
          reason: "Toi chua dong y ket qua xu ly cong ca dem ngay 10/12.",
        }),
      });

    const appeal201 = await handleWorkerAppealComplaint(mkAppealReq(), COMPLAINT_ID, "true", {
      resolveSession: workerSession(),
      repository: appealRepo,
    });
    assert.equal(appeal201.status, 201);
    const appeal201Json = await appeal201.json();
    assert.equal(appeal201Json.ok, true);
    assert.equal(appeal201Json.data.idempotent_replay, false);
    assert.equal(appeal201Json.data.complaint.routing_tier, "HR_BOD_ONLY");
    assert.equal(appeal201Json.complaint.appeal_count, 1);

    const appeal200 = await handleWorkerAppealComplaint(mkAppealReq(), COMPLAINT_ID, "true", {
      resolveSession: workerSession(),
      repository: appealRepo,
    });
    assert.equal(appeal200.status, 200);
    assert.equal((await appeal200.json()).data.idempotent_replay, true);

    const appeal409 = await handleWorkerAppealComplaint(mkAppealReq(), COMPLAINT_ID, "true", {
      resolveSession: workerSession(),
      repository: appealRepo,
    });
    assert.equal(appeal409.status, 409);
    const appeal409Json = await appeal409.json();
    assert.equal(appeal409Json.ok, false);
    assert.equal(appeal409Json.code, "WORKER_COMPLAINT_APPEAL_NOT_ALLOWED");

    // 3. Analytics handler: 200 for HR/BoD, 403 for PM, 403 for worker account
    const analytics200 = await handleBiGetComplaintsAnalytics(
      new Request("https://bi.hrpartner.vn/api/worker-complaints/analytics?from_date=2026-12-01&to_date=2026-12-16"),
      "true",
      { resolveSession: staffSession(), repository: appealRepo },
    );
    assert.equal(analytics200.status, 200);
    assert.equal((await analytics200.json()).summary.valid_rate_pct, 100);

    const analytics403Pm = await handleBiGetComplaintsAnalytics(
      new Request("https://bi.hrpartner.vn/api/worker-complaints/analytics"),
      "true",
      {
        resolveSession: staffSession(),
        repository: {
          getBiComplaintsAnalytics: async () => ({ ok: false, code: "WORKER_COMPLAINT_FORBIDDEN" }),
        },
      },
    );
    assert.equal(analytics403Pm.status, 403);
    assert.equal((await analytics403Pm.json()).code, "WORKER_COMPLAINT_FORBIDDEN");

    const analytics403Worker = await handleBiGetComplaintsAnalytics(
      new Request("https://bi.hrpartner.vn/api/worker-complaints/analytics"),
      "true",
      { resolveSession: workerSession(), repository: appealRepo },
    );
    assert.equal(analytics403Worker.status, 403);
  });
});

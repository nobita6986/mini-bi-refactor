import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";

import {
  handleAssignBranchLeader,
  handleAssignBranchStaff,
  handleCreateBranch,
  handleCreateBranchWarehouse,
  handleDeleteBranchAttachment,
  handleDownloadBranchAttachment,
  handleGetBranchDetail,
  handleListBranches,
  handleRevokeBranchLeader,
  handleSetBranchProject,
  handleUnassignBranchStaff,
  handleUpdateBranch,
  handleUpdateBranchLease,
  handleUpdateBranchNotes,
  handleUpdateBranchWarehouse,
  handleUploadBranchAttachment,
} from "./branch-api.ts";
import { createBranchAttachmentStorage } from "./branch-attachment-storage.ts";
import {
  BRANCH_ERROR_CODES,
  branchErrorMessage,
  branchHttpStatusForError,
} from "./branch-contract.ts";
import { checkBranchNavAccess, createBranchRepository } from "./branch-repository.ts";

const ORIGIN = "https://bi.hrpartner.vn";
const AUTH_SUB = "11111111-1111-4111-8111-111111111111";
const APP_USER = "22222222-2222-4222-8222-222222222222";
const TARGET_USER = "33333333-3333-4333-8333-333333333333";
const BRANCH_ID = "44444444-4444-4444-8444-444444444444";
const WAREHOUSE_ID = "55555555-5555-4555-8555-555555555555";
const ASSIGN_ID = "66666666-6666-4666-8666-666666666666";
const ATTACH_ID = "77777777-7777-4777-8777-777777777777";
const IDEM_KEY = "88888888-8888-4888-8888-888888888888";

function okSession(overrides = {}) {
  return async () => ({
    actor: {
      ok: true,
      actor: {
        auth_subject: AUTH_SUB,
        app_user_id: APP_USER,
        enabled: true,
        partner_account: null,
        worker_account: null,
        ...overrides,
      },
    },
  });
}

function createMockR2Storage() {
  const objects = new Map();
  const deletedKeys = [];
  const s3Client = {
    async send(cmd) {
      const name = cmd.constructor.name;
      const input = cmd.input;
      if (name === "PutObjectCommand") {
        objects.set(input.Key, {
          bytes: new Uint8Array(input.Body),
          contentType: input.ContentType,
        });
        return {};
      }
      if (name === "GetObjectCommand") {
        const found = objects.get(input.Key);
        if (!found) {
          const err = new Error("NoSuchKey");
          err.name = "NoSuchKey";
          throw err;
        }
        return {
          ContentLength: found.bytes.byteLength,
          ContentType: found.contentType,
          Body: {
            async transformToByteArray() {
              return found.bytes;
            },
          },
        };
      }
      if (name === "DeleteObjectCommand") {
        deletedKeys.push(input.Key);
        objects.delete(input.Key);
        return {};
      }
      throw new Error(`Unexpected S3 command: ${name}`);
    },
  };

  const storage = createBranchAttachmentStorage(
    {},
    {
      client: s3Client,
      config: {
        accountId: "acc",
        accessKeyId: "ak",
        secretAccessKey: "sk",
        bucket: "hrp-test-bucket",
        endpoint: "https://acc.r2.cloudflarestorage.com",
        environment: "dev",
      },
    },
  );
  return { storage, objects, deletedKeys };
}

function jsonRequest(path, method, body, { idem = IDEM_KEY, origin = ORIGIN, headers = {} } = {}) {
  const h = new Headers({
    host: "bi.hrpartner.vn",
    "content-type": "application/json",
    ...(origin ? { origin } : {}),
    ...(idem ? { "idempotency-key": idem } : {}),
    ...headers,
  });
  return new Request(`${ORIGIN}${path}`, {
    method,
    headers: h,
    body: JSON.stringify(body),
  });
}

test("Branch 360 API: CSRF, auth, client-authority rejection, Idempotency-Key & error status mapping", async () => {
  // Verify every error code maps to a Vietnamese message and valid HTTP status
  for (const code of BRANCH_ERROR_CODES) {
    assert.ok(branchErrorMessage(code).length > 5);
    assert.ok([400, 401, 403, 404, 409, 503].includes(branchHttpStatusForError(code)));
  }

  const rpcCalls = [];
  const repository = createBranchRepository(async (name, args) => {
    rpcCalls.push({ name, args });
    if (name === "branch_check_nav_access_v1") {
      return { data: { has_branch_hub_access: true }, error: null };
    }
    if (name === "branch_list_v1") {
      return {
        data: {
          viewer: {
            tier: "EXECUTIVE",
            can_create_branch: true,
            can_view_lease: true,
            managed_branch_ids: [],
          },
          kpis: {
            total_branches: 1,
            active_branches: 1,
            total_assigned_staff: 2,
            total_linked_projects: 1,
            total_warehouses: 2,
          },
          provinces: [],
          employee_options: [],
          items: [],
        },
        error: null,
      };
    }
    if (name === "branch_upsert_v1") {
      return { data: { replayed: false, branch_id: BRANCH_ID, version: 1 }, error: null };
    }
    if (name === "branch_assign_leader_v1" || name === "branch_assign_staff_v1") {
      return { data: { replayed: false, assignment_id: ASSIGN_ID }, error: null };
    }
    if (name === "branch_update_notes_v1" || name === "branch_update_lease_v1") {
      return { data: { replayed: false, version: 2 }, error: null };
    }
    if (name === "branch_upsert_warehouse_v1") {
      return { data: { replayed: false, warehouse_id: WAREHOUSE_ID, version: 1 }, error: null };
    }
    return { data: { replayed: false }, error: null };
  });

  // checkBranchNavAccess helper
  assert.equal(
    await checkBranchNavAccess({ authSubject: AUTH_SUB, appUserId: APP_USER, repository }),
    true,
  );
  assert.equal(
    await checkBranchNavAccess({ authSubject: "not-a-uuid", appUserId: APP_USER, repository }),
    false,
  );

  // 1. Disallowed authority headers rejected with 400 CLIENT_AUTHORITY_FIELD_FORBIDDEN
  const badHeaderRes = await handleListBranches(
    new Request(`${ORIGIN}/api/branches`, {
      headers: { "x-app-user-id": APP_USER },
    }),
    { resolveSession: okSession(), repository },
  );
  assert.equal(badHeaderRes.status, 400);
  assert.deepEqual((await badHeaderRes.json()).error.code, "CLIENT_AUTHORITY_FIELD_FORBIDDEN");

  // 2. Cross-origin mutation rejected with 403 CSRF_REJECTED
  const csrfRes = await handleCreateBranch(
    jsonRequest(
      "/api/branches",
      "POST",
      { branch_code: "CN01", display_name: "Chi nhánh 1" },
      { origin: "https://evil.example.com" },
    ),
    { resolveSession: okSession(), repository },
  );
  assert.equal(csrfRes.status, 403);
  assert.equal((await csrfRes.json()).error.code, "CSRF_REJECTED");

  // 3. Unauthenticated -> 401; Disabled -> 403; Partner/Worker external -> 403
  const unauthRes = await handleListBranches(new Request(`${ORIGIN}/api/branches`), {
    resolveSession: async () => ({ actor: { ok: false, reason: "UNAUTHENTICATED" } }),
    repository,
  });
  assert.equal(unauthRes.status, 401);
  assert.equal((await unauthRes.json()).error.code, "UNAUTHENTICATED");

  const disabledRes = await handleListBranches(new Request(`${ORIGIN}/api/branches`), {
    resolveSession: okSession({ enabled: false }),
    repository,
  });
  assert.equal(disabledRes.status, 403);
  assert.equal((await disabledRes.json()).error.code, "ACTOR_NOT_AVAILABLE");

  const partnerRes = await handleListBranches(new Request(`${ORIGIN}/api/branches`), {
    resolveSession: okSession({ partner_account: { partner_id: "v1" } }),
    repository,
  });
  assert.equal(partnerRes.status, 403);
  assert.equal((await partnerRes.json()).error.code, "BRANCH_FORBIDDEN");

  // 4. Client authority payload keys rejected with 400, while target app_user_id on leaders/staff is allowed
  const authFieldRes = await handleCreateBranch(
    jsonRequest("/api/branches", "POST", {
      branch_code: "CN01",
      display_name: "Chi nhánh 1",
      capabilities: ["entry_admin"],
    }),
    { resolveSession: okSession(), repository },
  );
  assert.equal(authFieldRes.status, 400);
  assert.equal((await authFieldRes.json()).error.code, "CLIENT_AUTHORITY_FIELD_FORBIDDEN");

  // Missing Idempotency-Key -> 400 IDEMPOTENCY_KEY_INVALID; mismatch -> 400 IDEMPOTENCY_KEY_MISMATCH
  const noIdemRes = await handleCreateBranch(
    jsonRequest("/api/branches", "POST", { branch_code: "CN01", display_name: "CN 1" }, { idem: null }),
    { resolveSession: okSession(), repository },
  );
  assert.equal(noIdemRes.status, 400);
  assert.equal((await noIdemRes.json()).error.code, "IDEMPOTENCY_KEY_INVALID");

  const mismatchIdemRes = await handleCreateBranch(
    jsonRequest("/api/branches", "POST", {
      branch_code: "CN01",
      display_name: "CN 1",
      idempotency_key: BRANCH_ID,
    }),
    { resolveSession: okSession(), repository },
  );
  assert.equal(mismatchIdemRes.status, 400);
  assert.equal((await mismatchIdemRes.json()).error.code, "IDEMPOTENCY_KEY_MISMATCH");

  // 5. Happy-path CRUD routes & exact response envelopes
  const createRes = await handleCreateBranch(
    jsonRequest("/api/branches", "POST", {
      branch_code: "cn-bn01",
      display_name: "Chi nhánh Bắc Ninh",
      geofence_radius_meters: 250,
    }),
    { resolveSession: okSession(), repository },
  );
  assert.equal(createRes.status, 201);
  assert.deepEqual(await createRes.json(), {
    ok: true,
    data: { replayed: false, branch_id: BRANCH_ID, version: 1 },
  });

  const patchRes = await handleUpdateBranch(
    jsonRequest(`/api/branches/${BRANCH_ID}`, "PATCH", {
      branch_code: "CN-BN01",
      display_name: "Chi nhánh Bắc Ninh",
      lifecycle_status: "ACTIVE",
      expected_version: 1,
    }),
    BRANCH_ID,
    { resolveSession: okSession(), repository },
  );
  assert.equal(patchRes.status, 200);

  const notesRes = await handleUpdateBranchNotes(
    jsonRequest(`/api/branches/${BRANCH_ID}/notes`, "PATCH", {
      operational_notes: "Mở cửa từ 07:30",
      expected_version: 1,
    }),
    BRANCH_ID,
    { resolveSession: okSession(), repository },
  );
  assert.equal(notesRes.status, 200);
  assert.deepEqual(await notesRes.json(), { ok: true, data: { replayed: false, version: 2 } });

  const leaseRes = await handleUpdateBranchLease(
    jsonRequest(`/api/branches/${BRANCH_ID}/lease`, "PATCH", {
      landlord_name: "Chủ nhà A",
      landlord_phone: "0909000111",
      area_sqm: 150,
      monthly_rent_vnd: 30000000,
      deposit_vnd: 60000000,
      start_date: "2026-01-01",
      end_date: "2028-01-01",
      payment_day: 5,
      expected_version: 1,
    }),
    BRANCH_ID,
    { resolveSession: okSession(), repository },
  );
  assert.equal(leaseRes.status, 200);

  const leaderRes = await handleAssignBranchLeader(
    jsonRequest(`/api/branches/${BRANCH_ID}/leaders`, "POST", {
      app_user_id: TARGET_USER,
      role_kind: "MANAGER",
      valid_from: "2026-01-01",
      note: "Bổ nhiệm",
    }),
    BRANCH_ID,
    { resolveSession: okSession(), repository },
  );
  assert.equal(leaderRes.status, 201);
  assert.deepEqual(await leaderRes.json(), {
    ok: true,
    data: { replayed: false, assignment_id: ASSIGN_ID },
  });

  const revokeRes = await handleRevokeBranchLeader(
    jsonRequest(`/api/branches/${BRANCH_ID}/leaders/${ASSIGN_ID}/revoke`, "POST", {
      valid_to: "2026-12-17",
      reason: "Điều chuyển",
      expected_version: 1,
    }),
    BRANCH_ID,
    ASSIGN_ID,
    { resolveSession: okSession(), repository },
  );
  assert.equal(revokeRes.status, 200);

  const staffRes = await handleAssignBranchStaff(
    jsonRequest(`/api/branches/${BRANCH_ID}/staff`, "POST", {
      app_user_id: TARGET_USER,
      valid_from: "2026-01-01",
    }),
    BRANCH_ID,
    { resolveSession: okSession(), repository },
  );
  assert.equal(staffRes.status, 201);

  const unassignRes = await handleUnassignBranchStaff(
    jsonRequest(`/api/branches/${BRANCH_ID}/staff/${ASSIGN_ID}/unassign`, "POST", {
      expected_version: 1,
    }),
    BRANCH_ID,
    ASSIGN_ID,
    { resolveSession: okSession(), repository },
  );
  assert.equal(unassignRes.status, 200);

  const whCreateRes = await handleCreateBranchWarehouse(
    jsonRequest(`/api/branches/${BRANCH_ID}/warehouses`, "POST", {
      warehouse_code: "kho-phu-01",
      display_name: "Kho Phụ 01",
      warehouse_kind: "MIXED",
      custodian_app_user_id: TARGET_USER,
    }),
    BRANCH_ID,
    { resolveSession: okSession(), repository },
  );
  assert.equal(whCreateRes.status, 201);

  const whUpdRes = await handleUpdateBranchWarehouse(
    jsonRequest(`/api/branches/${BRANCH_ID}/warehouses/${WAREHOUSE_ID}`, "PATCH", {
      display_name: "Kho Phụ 01 Cập nhật",
      warehouse_kind: "MIXED",
      active: false,
      expected_version: 1,
    }),
    BRANCH_ID,
    WAREHOUSE_ID,
    { resolveSession: okSession(), repository },
  );
  assert.equal(whUpdRes.status, 200);

  const projRes = await handleSetBranchProject(
    jsonRequest(`/api/branches/${BRANCH_ID}/projects`, "POST", {
      project_id: "luxshare-bn",
      linked: true,
    }),
    BRANCH_ID,
    { resolveSession: okSession(), repository },
  );
  assert.equal(projRes.status, 200);

  // 6. Database error code -> HTTP status mapping (403, 404, 409)
  const errRepo = createBranchRepository(async (_name, args) => {
    if (args.p_branch_id === BRANCH_ID) {
      return { data: null, error: { code: "PT409", message: "BRANCH_VERSION_CONFLICT" } };
    }
    return { data: null, error: { code: "P0002", message: "BRANCH_NOT_FOUND" } };
  });
  const conflictHttp = await handleGetBranchDetail(
    new Request(`${ORIGIN}/api/branches/${BRANCH_ID}`),
    BRANCH_ID,
    { resolveSession: okSession(), repository: errRepo },
  );
  assert.equal(conflictHttp.status, 409);
  assert.equal((await conflictHttp.json()).error.code, "BRANCH_VERSION_CONFLICT");

  const notFoundHttp = await handleGetBranchDetail(
    new Request(`${ORIGIN}/api/branches/not-a-uuid`),
    "not-a-uuid",
    { resolveSession: okSession(), repository: errRepo },
  );
  assert.equal(notFoundHttp.status, 404);
});

test("Branch 360 API: Multipart upload (PNG -> WebP & PDF), R2 mock storage, ETag/streaming download, orphan cleanup & DELETE", async () => {
  const { storage, objects, deletedKeys } = createMockR2Storage();
  const storedAttachmentRows = new Map();

  const repository = createBranchRepository(async (name, args) => {
    if (name === "branch_create_attachment_v1") {
      if (args.p_category === "LEASE_CONTRACT") {
        return { data: null, error: { code: "42501", message: "BRANCH_FORBIDDEN" } };
      }
      const row = {
        attachment_id: args.p_attachment_id,
        category: args.p_category,
        title: args.p_title,
        file_name: args.p_file_name,
        storage_key: args.p_storage_key,
        mime_type: args.p_mime_type,
        byte_size: args.p_byte_size,
        sha256: args.p_sha256,
        uploaded_by_display_name: "Nguyễn Quản Trị",
        created_at: "2026-12-17T08:00:00.000Z",
      };
      storedAttachmentRows.set(row.attachment_id, row);
      return {
        data: {
          replayed: false,
          attachment: {
            attachment_id: row.attachment_id,
            category: row.category,
            title: row.title,
            file_name: row.file_name,
            mime_type: row.mime_type,
            byte_size: row.byte_size,
            uploaded_by_display_name: row.uploaded_by_display_name,
            created_at: row.created_at,
          },
        },
        error: null,
      };
    }
    if (name === "branch_get_attachment_access_v1") {
      const found = storedAttachmentRows.get(args.p_attachment_id);
      if (!found) {
        return { data: null, error: { code: "P0002", message: "BRANCH_ATTACHMENT_NOT_FOUND" } };
      }
      return { data: found, error: null };
    }
    if (name === "branch_delete_attachment_v1") {
      const found = storedAttachmentRows.get(args.p_attachment_id);
      if (!found) {
        return { data: null, error: { code: "P0002", message: "BRANCH_ATTACHMENT_NOT_FOUND" } };
      }
      storedAttachmentRows.delete(args.p_attachment_id);
      return { data: { replayed: false, storage_key: found.storage_key }, error: null };
    }
    return { data: null, error: { code: "55000", message: "UNEXPECTED" } };
  });

  // 1. Upload PNG -> automatically sanitized & converted to WebP in R2
  const pngBuffer = await sharp({
    create: { width: 32, height: 32, channels: 3, background: { r: 16, g: 120, b: 200 } },
  })
    .png()
    .toBuffer();

  const formOk = new FormData();
  formOk.set("category", "EXTERIOR_PHOTO");
  formOk.set("title", "Ảnh mặt tiền CN Bắc Ninh");
  formOk.set("file", new File([pngBuffer], "mat-tien.png", { type: "image/png" }));

  const uploadRes = await handleUploadBranchAttachment(
    new Request(`${ORIGIN}/api/branches/${BRANCH_ID}/attachments`, {
      method: "POST",
      headers: {
        host: "bi.hrpartner.vn",
        origin: ORIGIN,
        "idempotency-key": IDEM_KEY,
      },
      body: formOk,
    }),
    BRANCH_ID,
    { resolveSession: okSession(), repository, storage },
  );
  assert.equal(uploadRes.status, 201);
  const uploadJson = await uploadRes.json();
  assert.equal(uploadJson.ok, true);
  assert.equal(uploadJson.data.attachment.mime_type, "image/webp");
  assert.equal(objects.size, 1);
  const uploadedAttId = uploadJson.data.attachment.attachment_id;
  const expectedKey = `dev/company-attachments/branch/${BRANCH_ID}/${uploadedAttId}.webp`;
  assert.equal(objects.has(expectedKey), true);

  // 2. When DB denies LEASE_CONTRACT (403), R2 object MUST be rolled back/deleted immediately
  const validPdf = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n", "latin1");
  const formDenied = new FormData();
  formDenied.set("category", "LEASE_CONTRACT");
  formDenied.set("file", new File([validPdf], "lease.pdf", { type: "application/pdf" }));

  const deniedUploadRes = await handleUploadBranchAttachment(
    new Request(`${ORIGIN}/api/branches/${BRANCH_ID}/attachments`, {
      method: "POST",
      headers: {
        host: "bi.hrpartner.vn",
        origin: ORIGIN,
        "idempotency-key": ATTACH_ID,
      },
      body: formDenied,
    }),
    BRANCH_ID,
    { resolveSession: okSession(), repository, storage },
  );
  assert.equal(deniedUploadRes.status, 403);
  assert.equal(objects.size, 1, "Orphan R2 object must be cleaned up when DB rejects");
  assert.equal(deletedKeys.length, 1);

  // 3. Reject malicious SVG/script upload with 400 BRANCH_ATTACHMENT_INVALID
  const formEvil = new FormData();
  formEvil.set("category", "GENERAL");
  formEvil.set(
    "file",
    new File([Buffer.from("<svg><script>alert(1)</script></svg>")], "x.pdf", {
      type: "application/pdf",
    }),
  );
  const evilRes = await handleUploadBranchAttachment(
    new Request(`${ORIGIN}/api/branches/${BRANCH_ID}/attachments`, {
      method: "POST",
      headers: { host: "bi.hrpartner.vn", origin: ORIGIN, "idempotency-key": TARGET_USER },
      body: formEvil,
    }),
    BRANCH_ID,
    { resolveSession: okSession(), repository, storage },
  );
  assert.equal(evilRes.status, 400);
  assert.equal((await evilRes.json()).error.code, "BRANCH_ATTACHMENT_INVALID");

  // 4. Download binary stream + 304 Not Modified on If-None-Match
  const downloadRes = await handleDownloadBranchAttachment(
    new Request(`${ORIGIN}/api/branches/${BRANCH_ID}/attachments/${uploadedAttId}`),
    BRANCH_ID,
    uploadedAttId,
    { resolveSession: okSession(), repository, storage },
  );
  assert.equal(downloadRes.status, 200);
  assert.equal(downloadRes.headers.get("content-type"), "image/webp");
  assert.equal(downloadRes.headers.get("x-content-type-options"), "nosniff");
  const etag = downloadRes.headers.get("etag");
  assert.ok(etag && etag.startsWith('"'));
  const downloadedBytes = new Uint8Array(await downloadRes.arrayBuffer());
  assert.equal(downloadedBytes.byteLength, uploadJson.data.attachment.byte_size);

  const notModifiedRes = await handleDownloadBranchAttachment(
    new Request(`${ORIGIN}/api/branches/${BRANCH_ID}/attachments/${uploadedAttId}`, {
      headers: { "if-none-match": etag },
    }),
    BRANCH_ID,
    uploadedAttId,
    { resolveSession: okSession(), repository, storage },
  );
  assert.equal(notModifiedRes.status, 304);

  // 5. DELETE soft-deletes in DB and deletes object from R2
  const delRes = await handleDeleteBranchAttachment(
    new Request(`${ORIGIN}/api/branches/${BRANCH_ID}/attachments/${uploadedAttId}`, {
      method: "DELETE",
      headers: { host: "bi.hrpartner.vn", origin: ORIGIN, "idempotency-key": WAREHOUSE_ID },
    }),
    BRANCH_ID,
    uploadedAttId,
    { resolveSession: okSession(), repository, storage },
  );
  assert.equal(delRes.status, 200);
  assert.deepEqual(await delRes.json(), { ok: true, data: { replayed: false } });
  assert.equal(objects.has(expectedKey), false);
});

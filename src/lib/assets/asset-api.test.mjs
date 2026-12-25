import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";

import { createBranchAttachmentStorage } from "../branches/branch-attachment-storage.ts";
import { mutateAccount } from "../direct-entry/app-user-access-api.ts";
import { updatePersonAdmin } from "../organization/person-api.ts";
import {
  handleAcknowledgeAssetHolding,
  handleAssignAsset,
  handleBulkVerifyStocktake,
  handleCreateAsset,
  handleDeleteAssetAttachment,
  handleDownloadAssetAttachment,
  handleGetAssetDetail,
  handleIntakeAssetFromApproval,
  handleListActiveHoldings,
  handleListAssetAttachments,
  handleListAssetNotifications,
  handleListAssets,
  handleListPendingAssetIntakes,
  handleListPersonAssetHoldings,
  handleMarkAssetNotificationsRead,
  handleMutateAssetLifecycle,
  handleReturnAssetHolding,
  handleUpdateAsset,
  handleUploadAssetAttachment,
  handleVerifyAssetStocktake,
} from "./asset-api.ts";
import {
  COST_CATEGORY_CODES,
  PROCUREMENT_ITEM_KINDS,
  containsForbiddenAssetSecret,
  parseUpsertAssetBody,
} from "./asset-contract.ts";

const ORIGIN = "https://bi.hrpartner.vn";
const AUTH_SUB = "11111111-1111-4111-8111-111111111111";
const APP_USER = "22222222-2222-4222-8222-222222222222";
const PERSON_ID = "33333333-3333-4333-8333-333333333333";
const BRANCH_ID = "44444444-4444-4444-8444-444444444444";
const WAREHOUSE_ID = "55555555-5555-4555-8555-555555555555";
const ASSET_ID = "66666666-6666-4666-8666-666666666666";
const HOLDING_ID = "77777777-7777-4777-8777-777777777777";
const ATTACH_ID = "88888888-8888-4888-8888-888888888888";
const REQ_ID = "99999999-9999-4999-8999-999999999999";
const IDEM_KEY = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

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
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

function getRequest(path, headers = {}) {
  return new Request(`${ORIGIN}${path}`, {
    method: "GET",
    headers: new Headers({
      host: "bi.hrpartner.vn",
      ...headers,
    }),
  });
}

function createMockRepo(overrides = {}) {
  return {
    async getAccess() {
      return { ok: true, data: { can_view_company: true, can_manage_company: true } };
    },
    async listAssets(input) {
      return { ok: true, data: { items: [], total_count: 0, filter_echo: input.filter } };
    },
    async getAssetDetail(input) {
      return {
        ok: true,
        data: {
          asset: {
            asset_id: ASSET_ID,
            asset_code: "TS-2026-0001",
            ref_echo: input.asset_ref,
          },
          holdings: [],
          events: [],
          attachments: [],
        },
      };
    },
    async upsertAsset(input) {
      return {
        ok: true,
        data: {
          replayed: false,
          asset: { asset_id: ASSET_ID, asset_code: "TS-2026-0001", ...input.payload },
        },
      };
    },
    async listPendingIntakes(input) {
      return { ok: true, data: { branch_id: input.branch_id, items: [] } };
    },
    async intakeFromApproval(input) {
      return {
        ok: true,
        data: {
          replayed: false,
          asset: { asset_id: ASSET_ID, asset_code: "TS-2026-0002" },
          holding: input.payload.assign_to_person_id
            ? { holding_id: HOLDING_ID, holder_person_id: input.payload.assign_to_person_id }
            : null,
        },
      };
    },
    async assignToPerson(input) {
      return {
        ok: true,
        data: {
          replayed: false,
          holding: { holding_id: HOLDING_ID, holder_person_id: input.payload.holder_person_id },
        },
      };
    },
    async acknowledgeHolding(input) {
      return {
        ok: true,
        data: {
          replayed: false,
          holding: { holding_id: input.holding_id, version: input.expected_version + 1 },
        },
      };
    },
    async returnHolding(input) {
      return {
        ok: true,
        data: {
          replayed: false,
          holding: {
            holding_id: input.payload.holding_id,
            return_condition: input.payload.return_condition,
          },
        },
      };
    },
    async mutateLifecycle(input) {
      return {
        ok: true,
        data: {
          replayed: false,
          action: input.payload.action,
        },
      };
    },
    async verifyStocktake(input) {
      return {
        ok: true,
        data: {
          replayed: false,
          asset_id: input.asset_id,
          note: input.note,
        },
      };
    },
    async listPersonHoldings(input) {
      return {
        ok: true,
        data: {
          person_id: input.person_id ?? PERSON_ID,
          active_count: 1,
          holdings: [{ holding_id: HOLDING_ID, asset_code: "TS-2026-0001" }],
        },
      };
    },
    async listAttachments() {
      return { ok: true, data: { items: [] } };
    },
    async createAttachment(input) {
      return {
        ok: true,
        data: {
          replayed: false,
          attachment: {
            attachment_id: input.attachment_id,
            storage_key: input.storage_key,
            sha256: input.sha256,
            mime_type: input.mime_type,
          },
        },
      };
    },
    async getAttachmentAccess() {
      return { ok: false, code: "ASSET_ATTACHMENT_NOT_FOUND" };
    },
    async deleteAttachment() {
      return { ok: true, data: { replayed: false, storage_key: "dev/assets/key.webp" } };
    },
    async enforceOffboardingGuard() {
      return { ok: true, data: { allowed: true, unreturned_count: 0, holdings: [] } };
    },
    ...overrides,
  };
}

test("Asset contract locks 17 COST_CATEGORY_CODES, 3 PROCUREMENT_ITEM_KINDS, and blocks raw secrets with ASSET_SECRET_FORBIDDEN", () => {
  assert.equal(COST_CATEGORY_CODES.length, 17);
  assert.deepEqual(PROCUREMENT_ITEM_KINDS, [
    "PHYSICAL_ASSET",
    "INTANGIBLE_ASSET",
    "CONSUMABLE_OR_SERVICE",
  ]);

  const forbiddenSamples = [
    "-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA...",
    "token: ghp_1234567890abcdefghij1234567890",
    "apiKey=sk-proj-1234567890abcdefghij123456",
    "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlMTIzNDU2",
  ];
  for (const sample of forbiddenSamples) {
    assert.equal(containsForbiddenAssetSecret(sample), true, `Must detect secret in: ${sample}`);
    const parsed = parseUpsertAssetBody(
      {
        branch_id: BRANCH_ID,
        warehouse_id: WAREHOUSE_ID,
        asset_class: "INTANGIBLE",
        tracking_mode: "SERIALIZED",
        cost_category_code: "SOFTWARE_LICENSE",
        display_name: "GitHub Enterprise",
        credential_vault_ref: sample,
      },
      { isUpdate: false },
    );
    assert.deepEqual(parsed, { ok: false, code: "ASSET_SECRET_FORBIDDEN" });
  }

  const safeVaultRef = parseUpsertAssetBody(
    {
      branch_id: BRANCH_ID,
      warehouse_id: WAREHOUSE_ID,
      asset_class: "INTANGIBLE",
      tracking_mode: "SERIALIZED",
      cost_category_code: "DOMAIN_HOSTING",
      display_name: "Tên miền hrpartner.vn",
      credential_vault_ref: "Vault: Bitwarden/HO-Infra/hrpartner-vn",
    },
    { isUpdate: false },
  );
  assert.equal(safeVaultRef.ok, true);
});

test("Asset API enforces authentication, Partner/Worker block, CSRF, authority-header rejection, and Idempotency-Key", async () => {
  const repo = createMockRepo();

  // 1. Unauthenticated -> 401
  const unauthRes = await handleListAssets(getRequest("/api/assets"), {
    resolveSession: async () => ({ actor: { ok: false, reason: "UNAUTHENTICATED" } }),
    repository: repo,
  });
  assert.equal(unauthRes.status, 401);

  // 2. Partner & Worker accounts -> 403 ASSET_FORBIDDEN
  for (const ext of [
    { partner_account: { partner_id: "p1" } },
    { worker_account: { worker_account_id: "w1" } },
  ]) {
    const extRes = await handleListAssets(getRequest("/api/assets"), {
      resolveSession: okSession(ext),
      repository: repo,
    });
    assert.equal(extRes.status, 403);
    const body = await extRes.json();
    assert.equal(body.code, "ASSET_FORBIDDEN");
  }

  // 3. Disallowed authority header -> 400
  const authHeaderRes = await handleListAssets(
    getRequest("/api/assets", { "x-app-user-id": APP_USER }),
    { resolveSession: okSession(), repository: repo },
  );
  assert.equal(authHeaderRes.status, 400);

  // 4. Cross-origin POST -> 403 CSRF_REJECTED
  const csrfRes = await handleCreateAsset(
    jsonRequest("/api/assets", "POST", { display_name: "Laptop" }, { origin: "https://evil.example" }),
    { resolveSession: okSession(), repository: repo },
  );
  assert.equal(csrfRes.status, 403);
  assert.equal((await csrfRes.json()).code, "CSRF_REJECTED");

  // 5. Missing Idempotency-Key -> 400 IDEMPOTENCY_KEY_REQUIRED
  const noIdemRes = await handleCreateAsset(
    jsonRequest("/api/assets", "POST", { display_name: "Laptop" }, { idem: null }),
    { resolveSession: okSession(), repository: repo },
  );
  assert.equal(noIdemRes.status, 400);
  assert.equal((await noIdemRes.json()).code, "IDEMPOTENCY_KEY_REQUIRED");
});

test("Asset API list, create, pending-intakes, 1-step intake-from-approval, QR asset_code detail/stocktake, custody & lifecycle handlers", async () => {
  const deps = { resolveSession: okSession(), repository: createMockRepo() };

  // List MY_HOLDINGS
  const listRes = await handleListAssets(
    getRequest(`/api/assets?scope=MY_HOLDINGS&branch_id=${BRANCH_ID}&q=Sharp`),
    deps,
  );
  assert.equal(listRes.status, 200);
  const listBody = await listRes.json();
  assert.equal(listBody.data.filter_echo.scope, "MY_HOLDINGS");
  assert.equal(listBody.data.filter_echo.branch_id, BRANCH_ID);

  // Create Asset -> 201
  const createRes = await handleCreateAsset(
    jsonRequest("/api/assets", "POST", {
      branch_id: BRANCH_ID,
      warehouse_id: WAREHOUSE_ID,
      asset_class: "PHYSICAL",
      tracking_mode: "BULK",
      cost_category_code: "UNIFORM_PPE",
      display_name: "Áo đồng phục HRP",
      total_quantity: 50,
    }),
    deps,
  );
  assert.equal(createRes.status, 201);

  // Pending intakes + 1-step intake with immediate handover -> 201
  const pendingRes = await handleListPendingAssetIntakes(
    getRequest(`/api/assets/pending-intakes?branch_id=${BRANCH_ID}`),
    deps,
  );
  assert.equal(pendingRes.status, 200);

  const intakeRes = await handleIntakeAssetFromApproval(
    jsonRequest("/api/assets/intake-from-approval", "POST", {
      request_id: REQ_ID,
      line_index: 0,
      warehouse_id: WAREHOUSE_ID,
      tracking_mode: "SERIALIZED",
      quantity: 1,
      cost_category_code: "IT_HARDWARE",
      display_name: "Laptop ThinkPad L14",
      assign_to_person_id: PERSON_ID,
      assigned_quantity: 1,
    }),
    deps,
  );
  assert.equal(intakeRes.status, 201);
  const intakeJson = await intakeRes.json();
  assert.equal(intakeJson.data.holding.holder_person_id, PERSON_ID);

  // Detail & Stocktake by QR asset_code ("TS-2026-0001")
  const qrDetail = await handleGetAssetDetail(
    getRequest("/api/assets/TS-2026-0001"),
    "TS-2026-0001",
    deps,
  );
  assert.equal(qrDetail.status, 200);
  assert.equal((await qrDetail.json()).data.asset.ref_echo, "TS-2026-0001");

  const stocktakeRes = await handleVerifyAssetStocktake(
    jsonRequest("/api/assets/TS-2026-0001/stocktake", "POST", { note: "Đã quét QR tại kho BN" }),
    "TS-2026-0001",
    deps,
  );
  assert.equal(stocktakeRes.status, 200);
  const stocktakeJson = await stocktakeRes.json();
  assert.equal(stocktakeJson.data.asset_id, ASSET_ID);

  // Update, Assign, Acknowledge, Return, Lifecycle, Person Holdings
  const updRes = await handleUpdateAsset(
    jsonRequest("/api/assets/TS-2026-0001", "PATCH", {
      branch_id: BRANCH_ID,
      warehouse_id: WAREHOUSE_ID,
      asset_class: "PHYSICAL",
      tracking_mode: "SERIALIZED",
      cost_category_code: "IT_HARDWARE",
      display_name: "Laptop ThinkPad L14 Gen 4",
      expected_version: 1,
    }),
    "TS-2026-0001",
    deps,
  );
  assert.equal(updRes.status, 200);

  const assignRes = await handleAssignAsset(
    jsonRequest(`/api/assets/${ASSET_ID}/assign`, "POST", {
      holder_person_id: PERSON_ID,
      assigned_quantity: 1,
      expected_version: 2,
    }),
    ASSET_ID,
    deps,
  );
  assert.equal(assignRes.status, 201);

  const assignBadVerRes = await handleAssignAsset(
    jsonRequest(`/api/assets/${ASSET_ID}/assign`, "POST", {
      holder_person_id: PERSON_ID,
      assigned_quantity: 1,
      expected_version: 0,
    }),
    ASSET_ID,
    deps,
  );
  assert.equal(assignBadVerRes.status, 400);

  const ackRes = await handleAcknowledgeAssetHolding(
    jsonRequest(`/api/assets/${ASSET_ID}/acknowledge`, "POST", {
      holding_id: HOLDING_ID,
      expected_version: 1,
    }),
    ASSET_ID,
    deps,
  );
  assert.equal(ackRes.status, 200);

  const retRes = await handleReturnAssetHolding(
    jsonRequest(`/api/assets/${ASSET_ID}/return`, "POST", {
      holding_id: HOLDING_ID,
      return_condition: "GOOD",
      returned_to_warehouse_id: WAREHOUSE_ID,
      expected_version: 2,
    }),
    ASSET_ID,
    deps,
  );
  assert.equal(retRes.status, 200);

  const lifeRes = await handleMutateAssetLifecycle(
    jsonRequest(`/api/assets/${ASSET_ID}/lifecycle`, "POST", {
      action: "CHANGE_STATUS",
      status: "MAINTENANCE",
      expected_version: 3,
    }),
    ASSET_ID,
    deps,
  );
  assert.equal(lifeRes.status, 200);

  const ownHoldings = await handleListPersonAssetHoldings(
    getRequest("/api/assets/person-holdings"),
    deps,
  );
  assert.equal(ownHoldings.status, 200);
  assert.equal((await ownHoldings.json()).data.active_count, 1);
});

test("Asset Attachments upload sanitizes PNG -> WebP in R2, supports ETag 304, and deletes object on removal", async () => {
  const { storage, objects, deletedKeys } = createMockR2Storage();
  let storedMeta = null;

  const repo = createMockRepo({
    async createAttachment(input) {
      storedMeta = input;
      return {
        ok: true,
        data: {
          replayed: false,
          attachment: {
            attachment_id: input.attachment_id,
            file_name: input.file_name,
            mime_type: input.mime_type,
            sha256: input.sha256,
            storage_key: input.storage_key,
          },
        },
      };
    },
    async getAttachmentAccess() {
      return {
        ok: true,
        data: {
          attachment_id: storedMeta.attachment_id,
          file_name: storedMeta.file_name,
          mime_type: storedMeta.mime_type,
          byte_size: storedMeta.byte_size,
          sha256: storedMeta.sha256,
          storage_key: storedMeta.storage_key,
        },
      };
    },
    async deleteAttachment() {
      return {
        ok: true,
        data: {
          replayed: false,
          storage_key: storedMeta.storage_key,
        },
      };
    },
  });

  const deps = { resolveSession: okSession(), repository: repo, storage };
  const pngBytes = await sharp({
    create: { width: 32, height: 32, channels: 3, background: { r: 16, g: 120, b: 80 } },
  })
    .png()
    .toBuffer();

  const fd = new FormData();
  fd.set("category", "STOCKTAKE_PHOTO");
  fd.set("title", "Ảnh kiểm kê QR");
  fd.set("file", new File([pngBytes], "stocktake.png", { type: "image/png" }));

  const uploadReq = new Request(`${ORIGIN}/api/assets/TS-2026-0001/attachments`, {
    method: "POST",
    headers: new Headers({
      host: "bi.hrpartner.vn",
      origin: ORIGIN,
      "idempotency-key": IDEM_KEY,
    }),
    body: fd,
  });

  const upRes = await handleUploadAssetAttachment(uploadReq, "TS-2026-0001", deps);
  assert.equal(upRes.status, 201);
  assert.equal(objects.size, 1);
  assert.match(
    storedMeta.storage_key,
    /^dev\/company-attachments\/asset\/66666666-6666-4666-8666-666666666666\/[0-9a-f-]+\.webp$/,
  );

  const listAtt = await handleListAssetAttachments(
    getRequest(`/api/assets/${ASSET_ID}/attachments`),
    ASSET_ID,
    deps,
  );
  assert.equal(listAtt.status, 200);

  // Download 200 + ETag 304
  const dl200 = await handleDownloadAssetAttachment(
    getRequest(`/api/assets/${ASSET_ID}/attachments/${ATTACH_ID}`),
    ASSET_ID,
    ATTACH_ID,
    deps,
  );
  assert.equal(dl200.status, 200);
  const etag = dl200.headers.get("etag");
  assert.ok(etag);

  const dl304 = await handleDownloadAssetAttachment(
    getRequest(`/api/assets/${ASSET_ID}/attachments/${ATTACH_ID}`, { "if-none-match": etag }),
    ASSET_ID,
    ATTACH_ID,
    deps,
  );
  assert.equal(dl304.status, 304);

  // Delete cleans up R2 object
  const delReq = new Request(`${ORIGIN}/api/assets/${ASSET_ID}/attachments/${ATTACH_ID}`, {
    method: "DELETE",
    headers: new Headers({
      host: "bi.hrpartner.vn",
      origin: ORIGIN,
      "idempotency-key": IDEM_KEY,
    }),
  });
  const delRes = await handleDeleteAssetAttachment(delReq, ASSET_ID, ATTACH_ID, deps);
  assert.equal(delRes.status, 200);
  assert.deepEqual(deletedKeys, [storedMeta.storage_key]);
});

test("Phase 5 Offboarding Asset Guard returns 409 PERSON_HAS_UNRETURNED_ASSETS on person INACTIVE & account disable unless override reason >= 5 chars", async () => {
  const adminSession = okSession({
    capabilities: ["entry_admin", "recruiter_master_manage", "team_master_manage"],
    scopes: [{ kind: "all" }],
    effective_grants: [
      { capability: "entry_admin", scope_kind: "ALL", scope_id: null, source_type: "LEGACY_BRIDGE" },
      { capability: "recruiter_master_manage", scope_kind: "ALL", scope_id: null, source_type: "LEGACY_BRIDGE" },
      { capability: "team_master_manage", scope_kind: "ALL", scope_id: null, source_type: "LEGACY_BRIDGE" },
    ],
  });

  let personRepoCalled = false;
  const mockPersonDeps = {
    resolveSession: adminSession,
    repository: {
      async updatePerson() {
        personRepoCalled = true;
        return { ok: true, data: { person: { person_id: PERSON_ID, status: "INACTIVE" }, replayed: false } };
      },
    },
    async enforceOffboardingAssetGuard(input) {
      if (!input.override_reason) {
        return {
          ok: true,
          allowed: false,
          unreturned_count: 2,
          holdings: [{ holding_id: HOLDING_ID, asset_code: "TS-2026-0001", display_name: "Laptop" }],
        };
      }
      return { ok: true, allowed: true, unreturned_count: 0, holdings: [] };
    },
  };

  // 1. Person status -> INACTIVE without override -> 409 PERSON_HAS_UNRETURNED_ASSETS
  const blockedPersonRes = await updatePersonAdmin(
    jsonRequest(`/api/admin/organization/persons/${PERSON_ID}`, "PATCH", {
      employee_code: "HRP001",
      full_name: "Nguyễn Văn A",
      joined_on: "2025-01-01",
      status: "INACTIVE",
      expected_person_version: 1,
      reason: "Nghỉ việc cuối tháng",
      idempotency_key: IDEM_KEY,
    }),
    PERSON_ID,
    "true",
    mockPersonDeps,
  );
  assert.equal(blockedPersonRes.status, 409);
  const blockedPersonJson = await blockedPersonRes.json();
  assert.equal(blockedPersonJson.code, "PERSON_HAS_UNRETURNED_ASSETS");
  assert.equal(blockedPersonJson.unreturned_count, 2);
  assert.equal(blockedPersonJson.holdings.length, 1);
  assert.equal(personRepoCalled, false);

  // 2. Person status -> INACTIVE with offboarding_asset_override_reason -> 200
  const overridePersonRes = await updatePersonAdmin(
    jsonRequest(`/api/admin/organization/persons/${PERSON_ID}`, "PATCH", {
      employee_code: "HRP001",
      full_name: "Nguyễn Văn A",
      joined_on: "2025-01-01",
      status: "INACTIVE",
      expected_person_version: 1,
      reason: "Nghỉ việc cuối tháng",
      idempotency_key: IDEM_KEY,
      offboarding_asset_override_reason: "Khấu trừ kỳ lương cuối T12/2026",
    }),
    PERSON_ID,
    "true",
    mockPersonDeps,
  );
  assert.equal(overridePersonRes.status, 200);
  assert.equal(personRepoCalled, true);

  // 3. Account disable without override -> 409 PERSON_HAS_UNRETURNED_ASSETS
  let accountDisabledCalled = false;
  const mockAccountDeps = {
    resolveSession: adminSession,
    repository: {
      async disableAccount() {
        accountDisabledCalled = true;
        return { ok: true, data: { account: { app_user_id: APP_USER, enabled: false }, replayed: false } };
      },
      async enableAccount() {
        return { ok: true, data: {} };
      },
    },
    async enforceOffboardingAssetGuard(input) {
      if (!input.override_reason) {
        return {
          ok: true,
          allowed: false,
          unreturned_count: 1,
          holdings: [{ holding_id: HOLDING_ID, asset_code: "BQ-2026-0005" }],
        };
      }
      return { ok: true, allowed: true, unreturned_count: 0, holdings: [] };
    },
  };

  const blockedAccRes = await mutateAccount(
    jsonRequest(`/api/admin/access/accounts/${APP_USER}/disable`, "POST", {
      expected_version: 1,
      reason: "Khóa tài khoản nghỉ việc",
      idempotency_key: IDEM_KEY,
    }),
    APP_USER,
    "disable",
    "true",
    mockAccountDeps,
  );
  assert.equal(blockedAccRes.status, 409);
  assert.equal((await blockedAccRes.json()).code, "PERSON_HAS_UNRETURNED_ASSETS");
  assert.equal(accountDisabledCalled, false);

  const overrideAccRes = await mutateAccount(
    jsonRequest(`/api/admin/access/accounts/${APP_USER}/disable`, "POST", {
      expected_version: 1,
      reason: "Khóa tài khoản nghỉ việc",
      idempotency_key: IDEM_KEY,
      offboarding_asset_override_reason: "Đã lập biên bản bàn giao kho",
    }),
    APP_USER,
    "disable",
    "true",
    mockAccountDeps,
  );
  assert.equal(overrideAccRes.status, 200);
  assert.equal(accountDisabledCalled, true);
});

test("Migration #386 APIs: active holdings list, bulk stocktake, notifications read/mark-read, and bidirectional handover push dispatch", async () => {
  const pushedEvents = [];
  const RECIPIENT_USER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const ASSIGNER_USER = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const NOTIF_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

  const repo = {
    ...createMockRepo(),
    async assignToPerson(input) {
      return {
        ok: true,
        data: {
          replayed: false,
          holding_id: HOLDING_ID,
          recipient_app_user_id: RECIPIENT_USER,
          asset: {
            asset_id: ASSET_ID,
            asset_code: "TS-2026-0055",
            display_name: "Laptop Dell Latitude 5440",
          },
          holding: { holding_id: HOLDING_ID, holder_person_id: input.payload.holder_person_id },
        },
      };
    },
    async acknowledgeHolding(input) {
      return {
        ok: true,
        data: {
          replayed: false,
          holding_id: input.holding_id,
          version: input.expected_version + 1,
          assigned_by_user_id: ASSIGNER_USER,
          asset_id: ASSET_ID,
          asset_code: "TS-2026-0055",
          asset_display_name: "Laptop Dell Latitude 5440",
          holder_display_name: "Nguyễn Văn A",
        },
      };
    },
    async listActiveHoldings(input) {
      return {
        ok: true,
        data: {
          summary: { active_holdings_count: 1, unacknowledged_count: 1 },
          items: [{ holding_id: HOLDING_ID, asset_code: "TS-2026-0055" }],
          total: 1,
          filter_echo: input.filter,
        },
      };
    },
    async bulkVerifyStocktake(input) {
      return {
        ok: true,
        data: {
          replayed: false,
          verified_count: input.asset_ids.length,
          verified_asset_ids: input.asset_ids,
        },
      };
    },
    async listNotifications(input) {
      return {
        ok: true,
        data: {
          unread_count: 1,
          limit_echo: input.limit,
          items: [
            {
              notification_id: NOTIF_ID,
              asset_id: ASSET_ID,
              holding_id: HOLDING_ID,
              notification_type: "ASSET_HANDOVER_PENDING",
              title: "Bàn giao tài sản cần xác nhận: TS-2026-0055",
              body: "Laptop Dell Latitude 5440 (SL: 1)",
              deep_link_path: "/assets?tab=my-holdings",
              is_read: false,
              read_at: null,
              created_at: "2026-12-25T06:00:00.000Z",
            },
          ],
        },
      };
    },
    async markNotificationsRead(input) {
      return {
        ok: true,
        data: { unread_count: 0, marked_count: input.mark_all ? 2 : 1 },
      };
    },
  };

  const deps = {
    resolveSession: okSession(),
    repository: repo,
    async dispatchPush(evt) {
      pushedEvents.push(evt);
    },
  };

  // 1. Assign triggers push to recipient
  const assignRes = await handleAssignAsset(
    jsonRequest(`/api/assets/${ASSET_ID}/assign`, "POST", {
      holder_person_id: PERSON_ID,
      assigned_quantity: 1,
    }),
    ASSET_ID,
    deps,
  );
  assert.equal(assignRes.status, 201);
  assert.equal(pushedEvents.length, 1);
  assert.equal(pushedEvents[0].event_type, "asset_handover_pending");
  assert.equal(pushedEvents[0].recipient_app_user_id, RECIPIENT_USER);

  // 2. Acknowledge triggers reverse push to assigner
  const ackRes = await handleAcknowledgeAssetHolding(
    jsonRequest(`/api/assets/${ASSET_ID}/acknowledge`, "POST", {
      holding_id: HOLDING_ID,
      expected_version: 1,
    }),
    ASSET_ID,
    deps,
  );
  assert.equal(ackRes.status, 200);
  assert.equal(pushedEvents.length, 2);
  assert.equal(pushedEvents[1].event_type, "asset_handover_acknowledged");
  assert.equal(pushedEvents[1].recipient_app_user_id, ASSIGNER_USER);

  // 3. Active holdings list with ack_state & holder filter
  const holdingsRes = await handleListActiveHoldings(
    getRequest(`/api/assets/holdings?branch_id=${BRANCH_ID}&ack_state=PENDING&q=Dell`),
    deps,
  );
  assert.equal(holdingsRes.status, 200);
  const holdingsJson = await holdingsRes.json();
  assert.equal(holdingsJson.data.filter_echo.ack_state, "PENDING");
  assert.equal(holdingsJson.data.items.length, 1);

  // 4. Bulk stocktake verifies unique UUID array & blocks secrets
  const secretBulk = await handleBulkVerifyStocktake(
    jsonRequest("/api/assets/stocktake/bulk", "POST", {
      asset_ids: [ASSET_ID],
      note: "sk-1234567890123456789012345",
    }),
    deps,
  );
  assert.equal(secretBulk.status, 400);
  assert.equal((await secretBulk.json()).code, "ASSET_SECRET_FORBIDDEN");

  const okBulk = await handleBulkVerifyStocktake(
    jsonRequest("/api/assets/stocktake/bulk", "POST", {
      asset_ids: [ASSET_ID, ASSET_ID],
      note: "Kiểm kê định kỳ kho BN",
    }),
    deps,
  );
  assert.equal(okBulk.status, 200);
  assert.equal((await okBulk.json()).data.verified_count, 1);

  // 5. Asset notifications GET & POST mark read
  const notifListRes = await handleListAssetNotifications(
    getRequest("/api/assets/notifications?limit=20"),
    deps,
  );
  assert.equal(notifListRes.status, 200);
  assert.equal((await notifListRes.json()).data.unread_count, 1);

  const notifMarkRes = await handleMarkAssetNotificationsRead(
    jsonRequest("/api/assets/notifications", "POST", { notification_id: NOTIF_ID }, { idem: null }),
    deps,
  );
  assert.equal(notifMarkRes.status, 200);
  assert.equal((await notifMarkRes.json()).data.marked_count, 1);
});

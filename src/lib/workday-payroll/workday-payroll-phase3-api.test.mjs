import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import {
  handleConfirmWorkdayRowMatch,
  handleCreateWorkdayPolicyVersion,
  handleDownloadWorkdayTemplate,
  handleListWorkdayBatches,
  handleListWorkdayRows,
  handlePublishWorkdayBatch,
  handleRejectWorkdayBatch,
  handleRematchWorkdayBatch,
  handleSearchWorkdayWorkers,
  handleUploadWorkdayBatch,
  handleUpsertCompanyAlias,
  handleUpsertRecruiterAlias,
  handleUpsertWorkdayPeriod,
} from "./api.ts";
import {
  WORKDAY_TEMPLATE_COLUMNS,
  WORKDAY_TEMPLATE_FILENAME,
  WORKDAY_TEMPLATE_SHEET_NAME,
} from "./contract.ts";
import {
  createR2WorkdayPayrollStorage,
  WorkdayStorageError,
} from "./r2-storage.ts";
import { classifyWorkdayError, createWorkdayPayrollRepository } from "./repository.ts";

const AUTH_SUBJECT = "11111111-1111-4111-8111-111111111111";
const MANAGER_APP_ID = "22222222-2222-4222-8222-222222222222";
const QLDA_APP_ID = "33333333-3333-4333-8333-333333333333";
const PERIOD_ID = "44444444-4444-4444-8444-444444444444";
const BATCH_ID_1 = "55555555-5555-4555-8555-555555555551";
const BATCH_ID_2 = "55555555-5555-4555-8555-555555555552";
const ROW_ID_1 = "66666666-6666-4666-8666-666666666661";
const WORKER_ID_1 = "77777777-7777-4777-8777-777777777771";
const RECRUITER_APP_ID = "88888888-8888-4888-8888-888888888881";

const HOST = "bi.example.test";
const ORIGIN = `https://${HOST}`;
const CANONICAL_HEADERS = WORKDAY_TEMPLATE_COLUMNS.map((c) => c.header);

function makeSession(appUserId = MANAGER_APP_ID, extras = {}) {
  return async () => ({
    actor: {
      ok: true,
      actor: {
        auth_subject: AUTH_SUBJECT,
        app_user_id: appUserId,
        enabled: true,
        partner_account: null,
        worker_account: null,
        ...extras,
      },
    },
  });
}

function makeJsonRequest(path, method, body, headers = {}) {
  return new Request(`${ORIGIN}${path}`, {
    method,
    headers: {
      origin: ORIGIN,
      host: HOST,
      "content-type": "application/json",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

async function buildXlsxBytes(rows) {
  const excel = (await import("exceljs")).default;
  const wb = new excel.Workbook();
  const ws = wb.addWorksheet(WORKDAY_TEMPLATE_SHEET_NAME);
  ws.addRow(CANONICAL_HEADERS);
  for (const r of rows) ws.addRow(r);
  return new Uint8Array(await wb.xlsx.writeBuffer());
}

function createMemoryStorage() {
  const objects = new Map();
  return {
    objects,
    available: () => true,
    environment: () => "development",
    buildObjectKey: (periodId, batchRef, sha256) =>
      `development/workday-payroll/${periodId}/${batchRef}_${sha256.slice(0, 12)}.xlsx`,
    async putWorkbook({ objectKey, bytes, sha256 }) {
      objects.set(objectKey, { bytes, sha256 });
    },
    async deleteWorkbook(objectKey) {
      objects.delete(objectKey);
    },
  };
}

function createMockRepo(actorMode = "manager", sharedStore = null) {
  const isManager = actorMode === "manager";
  const batches = sharedStore?.batches ?? new Map();
  const rowsByBatch = sharedStore?.rowsByBatch ?? new Map();
  const companyAliases = [
    {
      alias_id: "aa000000-0000-4000-8000-000000000001",
      normalized_alias: "glitter",
      raw_alias: "Glitter",
      project_id: "PRJ-OWN",
      active: true,
    },
  ];
  const recruiterAliases = [
    {
      alias_id: "bb000000-0000-4000-8000-000000000001",
      normalized_alias: "hai hr1",
      raw_alias: "Hải HR1",
      app_user_id: RECRUITER_APP_ID,
      recruiter_id: "rec-1",
      pool_code: null,
      active: true,
    },
  ];
  const fakeCccdHash = createHash("sha256").update("036095001111").digest("hex");

  return {
    batches,
    rowsByBatch,
    async getActorAccess() {
      return {
        ok: true,
        data: {
          app_user_id: isManager ? MANAGER_APP_ID : QLDA_APP_ID,
          display_name: isManager ? "Payroll Manager" : "QLDA Own",
          employee_code: isManager ? "HRP001" : "HRP002",
          is_full_admin: isManager,
          can_manage_payroll: isManager,
          can_read_all_projects: isManager,
          is_project_scoped_readonly: !isManager,
          managed_project_ids: isManager ? [] : ["PRJ-OWN"],
          accountant_project_ids: [],
          recruiter_project_ids: [],
          allowed_project_ids: isManager ? ["PRJ-OWN", "PRJ-OTHER"] : ["PRJ-OWN"],
        },
      };
    },
    async listPeriods() {
      return { ok: true, data: [] };
    },
    async upsertPeriod(input) {
      if (!isManager) return { ok: false, code: "WORKDAY_FORBIDDEN" };
      return {
        ok: true,
        data: {
          period_id: PERIOD_ID,
          period_code: input.period_code ?? "2026-10",
          label: input.label ?? "Tháng 10/2026",
          default_start_date: input.default_start_date ?? "2026-10-01",
          default_end_date: input.default_end_date ?? "2026-10-31",
          status: input.status ?? "OPEN",
        },
      };
    },
    async listCompanyAliases() {
      return { ok: true, data: companyAliases };
    },
    async upsertCompanyAlias(input) {
      if (!isManager) return { ok: false, code: "WORKDAY_FORBIDDEN" };
      const alias = {
        alias_id: "aa000000-0000-4000-8000-000000000002",
        normalized_alias: input.raw_alias.toLowerCase(),
        raw_alias: input.raw_alias,
        project_id: input.project_id,
        active: true,
      };
      companyAliases.push(alias);
      return { ok: true, data: alias };
    },
    async deleteCompanyAlias() {
      return isManager ? { ok: true, data: { deleted: true, alias_id: "x" } } : { ok: false, code: "WORKDAY_FORBIDDEN" };
    },
    async listRecruiterAliases() {
      return { ok: true, data: recruiterAliases };
    },
    async upsertRecruiterAlias(input) {
      if (!isManager) return { ok: false, code: "WORKDAY_FORBIDDEN" };
      return {
        ok: true,
        data: {
          alias_id: "bb000000-0000-4000-8000-000000000002",
          normalized_alias: input.raw_alias.toLowerCase(),
          raw_alias: input.raw_alias,
          app_user_id: input.target_app_user_id ?? null,
          pool_code: input.pool_code ?? null,
          active: true,
        },
      };
    },
    async deleteRecruiterAlias() {
      return isManager ? { ok: true, data: { deleted: true, alias_id: "x" } } : { ok: false, code: "WORKDAY_FORBIDDEN" };
    },
    async listPolicies() {
      return { ok: true, data: [] };
    },
    async createPolicyVersion(input) {
      if (!isManager) return { ok: false, code: "WORKDAY_FORBIDDEN" };
      return {
        ok: true,
        data: {
          policy_id: "pol-1",
          project_id: input.project_id,
          labor_type: input.labor_type,
          version: 1,
          effective_from: input.effective_from,
          effective_to: input.effective_to ?? null,
          cutoff_start_day: input.cutoff_start_day ?? 1,
          carryover_prev_month_days: input.carryover_prev_month_days ?? 0,
          daily_standard_rate_vnd: input.daily_standard_rate_vnd ?? null,
          rules: input.rules,
        },
      };
    },
    async listBatches() {
      return { ok: true, data: Array.from(batches.values()) };
    },
    async getBatch({ batch_id }) {
      const b = batches.get(batch_id);
      if (!b) return { ok: false, code: "WORKDAY_BATCH_NOT_FOUND" };
      return {
        ok: true,
        data: {
          batch: b,
          period: {
            period_id: PERIOD_ID,
            period_code: "2026-10",
            label: "T10",
            default_start_date: "2026-10-01",
            default_end_date: "2026-10-31",
            status: "OPEN",
          },
        },
      };
    },
    async createBatch(input) {
      if (!isManager) return { ok: false, code: "WORKDAY_FORBIDDEN" };
      const rev = batches.size + 1;
      const batchId = rev === 1 ? BATCH_ID_1 : BATCH_ID_2;
      const batch = {
        batch_id: batchId,
        period_id: input.period_id,
        revision: rev,
        file_name: input.file_name,
        file_sha256: input.file_sha256,
        r2_object_key: input.r2_object_key, // intentionally included to test API strips it!
        file_size_bytes: input.file_size_bytes,
        schema_version: "schema_v1",
        status: "NEEDS_REVIEW",
        is_stale: false,
        summary_json: input.summary_json,
        uploaded_by_app_user_id: MANAGER_APP_ID,
        published_by_app_user_id: null,
        published_at: null,
        rejected_by_app_user_id: null,
        rejected_at: null,
        rejection_reason: null,
        created_at: "2026-12-15T10:00:00.000Z",
        updated_at: "2026-12-15T10:00:00.000Z",
      };
      batches.set(batchId, batch);
      rowsByBatch.set(
        batchId,
        input.rows.map((r, idx) => ({
          row_id: idx === 0 ? ROW_ID_1 : `66666666-6666-4666-8666-66666666666${idx + 1}`,
          batch_id: batchId,
          period_id: input.period_id,
          sheet_name: r.sheet_name,
          row_index: r.row_index,
          company_raw: r.company_raw,
          project_id: r.project_id,
          project_name: r.project_id === "PRJ-OWN" ? "Glitter" : null,
          worker_name_raw: r.worker_name_raw,
          worker_name_norm: r.worker_name_norm,
          factory_worker_code_raw: r.factory_worker_code_raw,
          has_extracted_cccd: Boolean(r.extracted_cccd_hash),
          extracted_cccd_hash: r.extracted_cccd_hash, // intentionally present to test API strips it!
          join_date: r.join_date,
          leave_date: r.leave_date,
          recruiter_raw: r.recruiter_raw,
          resolved_recruiter_user_id: r.resolved_recruiter_user_id,
          resolved_recruiter_name: null,
          recruiter_pool_code: r.recruiter_pool_code,
          prev_month_workdays: r.prev_month_workdays,
          hc_workdays: r.hc_workdays,
          cn_workdays: r.cn_workdays,
          holiday_workdays: r.holiday_workdays,
          total_workdays: r.total_workdays,
          total_hours: r.total_hours,
          note_raw: r.note_raw,
          resolved_worker_id: r.resolved_worker_id,
          resolved_worker_code: r.resolved_worker_id ? "NLD-001" : null,
          resolved_worker_name: r.resolved_worker_id ? "Nguyễn Văn An" : null,
          match_tier: r.match_tier,
          match_score: r.match_score,
          match_candidates_json: r.match_candidates_json,
          ai_match_candidates: [],
          has_duplicate_name_in_project: false,
          parse_issues: r.parse_issues,
          is_stale: false,
          confirmed_by_app_user_id: null,
          confirmed_at: null,
          metrics: r.metrics,
          created_at: "2026-12-15T10:00:00.000Z",
          updated_at: "2026-12-15T10:00:00.000Z",
        })),
      );
      return { ok: true, data: batch };
    },
    async rematchBatch({ batch_id, row_updates }) {
      if (!isManager) return { ok: false, code: "WORKDAY_FORBIDDEN" };
      const b = batches.get(batch_id);
      const list = rowsByBatch.get(batch_id) ?? [];
      for (const upd of row_updates) {
        const target = list.find((r) => r.row_index === upd.row_index);
        if (target && target.match_tier !== "CONFIRMED_MANUAL") {
          target.resolved_worker_id = upd.resolved_worker_id;
          target.match_tier = upd.match_tier;
          target.match_score = upd.match_score;
        }
      }
      return { ok: true, data: b };
    },
    async publishBatch({ batch_id }) {
      if (!isManager) return { ok: false, code: "WORKDAY_FORBIDDEN" };
      let staleCount = 0;
      for (const [id, b] of batches.entries()) {
        if (id !== batch_id && b.status === "PUBLISHED") {
          b.is_stale = true;
          staleCount += 1;
        }
      }
      const target = batches.get(batch_id);
      target.status = "PUBLISHED";
      target.is_stale = false;
      return { ok: true, data: { batch: target, stale_batch_count: staleCount } };
    },
    async rejectBatch({ batch_id, reason }) {
      if (!isManager) return { ok: false, code: "WORKDAY_FORBIDDEN" };
      const b = batches.get(batch_id);
      b.status = "REJECTED";
      b.rejection_reason = reason;
      return { ok: true, data: b };
    },
    async getMatchingContext() {
      return {
        ok: true,
        data: {
          period: {
            period_id: PERIOD_ID,
            period_code: "2026-10",
            label: "T10",
            default_start_date: "2026-10-01",
            default_end_date: "2026-10-31",
            status: "OPEN",
          },
          project_ids: ["PRJ-OWN", "PRJ-OTHER"],
          candidates: [
            {
              worker_id: WORKER_ID_1,
              worker_code: "NLD-001",
              full_name: "Nguyễn Văn An",
              national_id_hash: fakeCccdHash,
              masked_cccd: "***1111",
              episodes: [
                {
                  episode_id: "ep-1",
                  project_id: "PRJ-OWN",
                  join_date: "2026-10-01",
                  leave_date: null,
                  recruiter_user_id: RECRUITER_APP_ID,
                },
              ],
              attendance_dates: ["2026-10-01", "2026-10-02"],
            },
          ],
          company_aliases: companyAliases,
          recruiter_aliases: recruiterAliases,
        },
      };
    },
    async listRows({ batch_id, project_id }) {
      if (!isManager && project_id && project_id !== "PRJ-OWN") {
        return { ok: false, code: "WORKDAY_FORBIDDEN" };
      }
      const rows = (rowsByBatch.get(batch_id) ?? []).filter((r) =>
        isManager ? !project_id || r.project_id === project_id : r.project_id === "PRJ-OWN",
      );
      return {
        ok: true,
        data: {
          total_count: rows.length,
          limit: 100,
          offset: 0,
          has_more: false,
          read_only: !isManager,
          rows,
        },
      };
    },
    async confirmRowMatch({ row_id, worker_id }) {
      if (!isManager) return { ok: false, code: "WORKDAY_FORBIDDEN" };
      return {
        ok: true,
        data: {
          row: { row_id, resolved_worker_id: worker_id, match_tier: "CONFIRMED_MANUAL" },
          batch: batches.get(BATCH_ID_1),
        },
      };
    },
    async searchWorkers({ project_id }) {
      if (!isManager && project_id !== "PRJ-OWN") {
        return { ok: false, code: "WORKDAY_FORBIDDEN" };
      }
      return {
        ok: true,
        data: {
          project_id,
          workers: [
            {
              worker_id: WORKER_ID_1,
              worker_code: "NLD-001",
              full_name: "Nguyễn Văn An",
              entry_id: "99999999-9999-4999-8999-999999999999",
              assignment_kind: "PRIMARY",
              join_date: "2026-10-01",
              leave_date: null,
            },
          ],
        },
      };
    },
  };
}

test("repository error classification maps WORKDAY_* SQL errors & storage fails closed when unconfigured", () => {
  assert.equal(classifyWorkdayError({ code: "42501", message: "WORKDAY_FORBIDDEN" }), "WORKDAY_FORBIDDEN");
  assert.equal(classifyWorkdayError({ code: "55000", message: "WORKDAY_POLICY_IMMUTABLE" }), "WORKDAY_POLICY_IMMUTABLE");
  assert.equal(classifyWorkdayError({ code: "22023", message: "WORKDAY_PERIOD_CLOSED" }), "WORKDAY_PERIOD_CLOSED");
  assert.equal(classifyWorkdayError({ code: "22023", message: "WORKDAY_INVALID_POLICY" }), "WORKDAY_INVALID_POLICY");

  const unconfiguredStorage = createR2WorkdayPayrollStorage({ config: null });
  assert.equal(unconfiguredStorage.available(), false);
  assert.throws(() => unconfiguredStorage.buildObjectKey(PERIOD_ID, BATCH_ID_1, "a".repeat(64)), WorkdayStorageError);
});

test("API template download returns 13-col schema_v1 headers and blocks disallowed authority headers / external accounts", async () => {
  const repo = createMockRepo("manager");
  const res = await handleDownloadWorkdayTemplate(
    new Request(`${ORIGIN}/api/workday-payroll/template`),
    { resolveSession: makeSession(), repository: repo },
  );
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-disposition") ?? "", new RegExp(WORKDAY_TEMPLATE_FILENAME));
  const bytes = new Uint8Array(await res.arrayBuffer());
  assert.ok(bytes.byteLength > 1000);

  const deniedHeader = await handleListWorkdayBatches(
    new Request(`${ORIGIN}/api/workday-payroll/batches`, {
      headers: { "x-app-user-id": MANAGER_APP_ID },
    }),
    { resolveSession: makeSession(), repository: repo },
  );
  assert.equal(deniedHeader.status, 403);

  const deniedPartner = await handleListWorkdayBatches(
    new Request(`${ORIGIN}/api/workday-payroll/batches`),
    { resolveSession: makeSession(MANAGER_APP_ID, { partner_account: { partner_id: "p1" } }), repository: repo },
  );
  assert.equal(deniedPartner.status, 403);
});

test("API upload parses PA 1A >450h warning, uploads to R2, runs Tier-1 match, strips r2_object_key/cccd_hash, rematches & publishes stale revisions", async () => {
  const repo = createMockRepo("manager");
  const storage = createMemoryStorage();
  const deps = { resolveSession: makeSession(MANAGER_APP_ID), repository: repo, storage };

  // Build dirty Excel with PA 1A (=217*3 -> 651h), embedded 12-digit CCCD, and 1 unmapped company
  const xlsxBytes = await buildXlsxBytes([
    [1, "Glitter", "Nguyễn Văn An (036095001111)", "01/10/2026", "ON", 0, 22, 0, 0, 22, { formula: "217*3", result: 651 }, "Hải HR1", "x3"],
    [2, "CongTyMoi-New", "Trần Thị B", "02/10/2026", "ON", 0, 20, 0, 0, 20, 160, "HR", ""],
  ]);

  const form = new FormData();
  form.set("period_id", PERIOD_ID);
  form.set("file", new File([xlsxBytes], "thoi_vu_t10.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));

  const uploadRes = await handleUploadWorkdayBatch(
    new Request(`${ORIGIN}/api/workday-payroll/batches`, {
      method: "POST",
      headers: { origin: ORIGIN, host: HOST },
      body: form,
    }),
    deps,
  );
  assert.equal(uploadRes.status, 201);
  const uploadJson = await uploadRes.json();
  assert.equal(uploadJson.ok, true);
  assert.equal("r2_object_key" in uploadJson.data.batch, false, "Must NEVER expose r2_object_key");
  assert.equal(uploadJson.data.preview.issue_counts.HOURS_FORMULA_MULTIPLIER, 1);
  assert.equal(uploadJson.data.preview.issue_counts.HOURS_ANOMALY_OVER_450, 1);
  assert.equal(uploadJson.data.preview.unmapped_companies.length, 1);
  assert.equal(storage.objects.size, 1);
  assert.equal(JSON.stringify(uploadJson).includes("036095001111"), false, "Must NEVER leak raw CCCD");

  // List rows verifies extracted_cccd_hash stripped & Tier-1 matched row 1
  const rowsRes = await handleListWorkdayRows(
    new Request(`${ORIGIN}/api/workday-payroll/rows?batch_id=${BATCH_ID_1}`),
    deps,
  );
  assert.equal(rowsRes.status, 200);
  const rowsJson = await rowsRes.json();
  assert.equal(rowsJson.data.rows.length, 2);
  assert.equal("extracted_cccd_hash" in rowsJson.data.rows[0], false, "Must NEVER expose extracted_cccd_hash");
  assert.equal(rowsJson.data.rows[0].match_tier, "AUTO_DETERMINISTIC");
  assert.equal(rowsJson.data.rows[0].resolved_worker_id, WORKER_ID_1);

  // Rematch + Publish rev 1, then upload rev 2 & publish -> rev 1 becomes stale
  const rematchRes = await handleRematchWorkdayBatch(
    new Request(`${ORIGIN}/api/workday-payroll/batches/${BATCH_ID_1}/rematch`, {
      method: "POST",
      headers: { origin: ORIGIN, host: HOST },
    }),
    deps,
    BATCH_ID_1,
  );
  assert.equal(rematchRes.status, 200);

  const pub1 = await handlePublishWorkdayBatch(
    new Request(`${ORIGIN}/api/workday-payroll/batches/${BATCH_ID_1}/publish`, {
      method: "POST",
      headers: { origin: ORIGIN, host: HOST },
    }),
    deps,
    BATCH_ID_1,
  );
  assert.equal(pub1.status, 200);
  assert.equal((await pub1.json()).data.batch.status, "PUBLISHED");

  // Upload rev 2 & publish -> rev 1 marked stale
  const form2 = new FormData();
  form2.set("period_id", PERIOD_ID);
  form2.set("file", new File([xlsxBytes], "thoi_vu_t10_v2.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  const up2 = await handleUploadWorkdayBatch(
    new Request(`${ORIGIN}/api/workday-payroll/batches`, {
      method: "POST",
      headers: { origin: ORIGIN, host: HOST },
      body: form2,
    }),
    deps,
  );
  assert.equal(up2.status, 201);
  const pub2 = await handlePublishWorkdayBatch(
    new Request(`${ORIGIN}/api/workday-payroll/batches/${BATCH_ID_2}/publish`, {
      method: "POST",
      headers: { origin: ORIGIN, host: HOST },
    }),
    deps,
    BATCH_ID_2,
  );
  assert.equal(pub2.status, 200);
  assert.equal((await pub2.json()).data.stale_batch_count, 1);
  assert.equal(repo.batches.get(BATCH_ID_1).is_stale, true);

  // Reject invalid policy operator -> 400 WORKDAY_INVALID_POLICY
  const badPolicy = await handleCreateWorkdayPolicyVersion(
    makeJsonRequest("/api/workday-payroll/policies", "POST", {
      project_id: "PRJ-OWN",
      labor_type: "TEMPORARY",
      effective_from: "2026-10-01",
      rules: [{ rule_code: "R1", label: "Bad", metric: "total_workdays", operator: "==", threshold: 7 }],
    }),
    deps,
  );
  assert.equal(badPolicy.status, 400);

  // Confirm manual match & reject batch validation
  const confirmRes = await handleConfirmWorkdayRowMatch(
    makeJsonRequest(`/api/workday-payroll/rows/${ROW_ID_1}/confirm-match`, "POST", {
      worker_id: WORKER_ID_1,
    }),
    deps,
    ROW_ID_1,
  );
  assert.equal(confirmRes.status, 200);

  const rejectEmpty = await handleRejectWorkdayBatch(
    makeJsonRequest(`/api/workday-payroll/batches/${BATCH_ID_2}/reject`, "POST", { reason: "  " }),
    deps,
    BATCH_ID_2,
  );
  assert.equal(rejectEmpty.status, 400);
});

test("RBAC: QLDA/Recruiter read-only succeeds on own project and gets 403 on write or out-of-scope project", async () => {
  const managerRepo = createMockRepo("manager");
  const storage = createMemoryStorage();
  const xlsxBytes = await buildXlsxBytes([
    [1, "Glitter", "Nguyễn Văn An", "01/10/2026", "ON", 0, 22, 0, 0, 22, 176, "Hải HR1", ""],
  ]);
  const form = new FormData();
  form.set("period_id", PERIOD_ID);
  form.set("file", new File([xlsxBytes], "t10.xlsx"));
  await handleUploadWorkdayBatch(
    new Request(`${ORIGIN}/api/workday-payroll/batches`, {
      method: "POST",
      headers: { origin: ORIGIN, host: HOST },
      body: form,
    }),
    { resolveSession: makeSession(MANAGER_APP_ID), repository: managerRepo, storage },
  );

  // Now query as read-only QLDA sharing same batch/rows store
  const qldaRepo = createMockRepo("qlda", {
    batches: managerRepo.batches,
    rowsByBatch: managerRepo.rowsByBatch,
  });
  const qldaDeps = { resolveSession: makeSession(QLDA_APP_ID), repository: qldaRepo, storage };

  // Allowed: own project read
  const ownRows = await handleListWorkdayRows(
    new Request(`${ORIGIN}/api/workday-payroll/rows?batch_id=${BATCH_ID_1}&project_id=PRJ-OWN`),
    qldaDeps,
  );
  assert.equal(ownRows.status, 200);
  const ownJson = await ownRows.json();
  assert.equal(ownJson.data.read_only, true);
  assert.equal(ownJson.data.rows.length, 1);

  // Forbidden: out-of-scope project read -> 403
  const otherRows = await handleListWorkdayRows(
    new Request(`${ORIGIN}/api/workday-payroll/rows?batch_id=${BATCH_ID_1}&project_id=PRJ-OTHER`),
    qldaDeps,
  );
  assert.equal(otherRows.status, 403);

  // Forbidden: upload, publish, alias, period, confirm-match -> 403
  const uploadForm = new FormData();
  uploadForm.set("period_id", PERIOD_ID);
  uploadForm.set("file", new File([xlsxBytes], "t10.xlsx"));
  const qldaUpload = await handleUploadWorkdayBatch(
    new Request(`${ORIGIN}/api/workday-payroll/batches`, {
      method: "POST",
      headers: { origin: ORIGIN, host: HOST },
      body: uploadForm,
    }),
    qldaDeps,
  );
  assert.equal(qldaUpload.status, 403);

  const qldaPeriod = await handleUpsertWorkdayPeriod(
    makeJsonRequest("/api/workday-payroll/periods", "POST", {
      period_code: "2026-11",
      label: "T11",
      default_start_date: "2026-11-01",
      default_end_date: "2026-11-30",
    }),
    qldaDeps,
  );
  assert.equal(qldaPeriod.status, 403);

  const qldaAlias = await handleUpsertCompanyAlias(
    makeJsonRequest("/api/workday-payroll/company-aliases", "POST", {
      raw_alias: "Test",
      project_id: "PRJ-OWN",
    }),
    qldaDeps,
  );
  assert.equal(qldaAlias.status, 403);

  const qldaRecAlias = await handleUpsertRecruiterAlias(
    makeJsonRequest("/api/workday-payroll/recruiter-aliases", "POST", {
      raw_alias: "HR",
      pool_code: "SYSTEM_POOL",
    }),
    qldaDeps,
  );
  assert.equal(qldaRecAlias.status, 403);

  const qldaConfirm = await handleConfirmWorkdayRowMatch(
    makeJsonRequest(`/api/workday-payroll/rows/${ROW_ID_1}/confirm-match`, "POST", {
      worker_id: WORKER_ID_1,
    }),
    qldaDeps,
    ROW_ID_1,
  );
  assert.equal(qldaConfirm.status, 403);

  const searchOwn = await handleSearchWorkdayWorkers(
    new Request(`${ORIGIN}/api/workday-payroll/workers?projectId=PRJ-OWN&search=An`),
    qldaDeps,
  );
  assert.equal(searchOwn.status, 200);
  assert.equal((await searchOwn.json()).data.workers.length, 1);

  const searchOther = await handleSearchWorkdayWorkers(
    new Request(`${ORIGIN}/api/workday-payroll/workers?projectId=PRJ-OTHER`),
    qldaDeps,
  );
  assert.equal(searchOther.status, 403);
});

test("createWorkdayPayrollRepository maps RPC responses cleanly", async () => {
  const repo = createWorkdayPayrollRepository(async (name) => {
    if (name === "workday_payroll_list_periods_v1") {
      return { data: { periods: [{ period_id: PERIOD_ID, period_code: "2026-10" }] }, error: null };
    }
    return { data: null, error: { code: "42501", message: "WORKDAY_FORBIDDEN" } };
  });
  const ok = await repo.listPeriods({ auth_subject: AUTH_SUBJECT, app_user_id: MANAGER_APP_ID });
  assert.equal(ok.ok, true);
  assert.equal(ok.data.length, 1);

  const denied = await repo.publishBatch({
    auth_subject: AUTH_SUBJECT,
    app_user_id: QLDA_APP_ID,
    batch_id: BATCH_ID_1,
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, "WORKDAY_FORBIDDEN");
});

test("Rematch preserves AUTO_DETERMINISTIC rows matched via embedded CCCD", async () => {
  const repo = createMockRepo("manager");
  const origGetContext = repo.getMatchingContext.bind(repo);
  const worker2Id = "77777777-7777-4777-8777-777777777772";
  const cccdHash2 = createHash("sha256").update("036095002222").digest("hex");
  repo.getMatchingContext = async () => {
    const base = await origGetContext();
    base.data.candidates[0].attendance_dates = [];
    base.data.candidates[0].episodes[0].recruiter_user_id = null;
    base.data.candidates.push({
      worker_id: worker2Id,
      worker_code: "NLD-002",
      full_name: "Nguyễn Văn An",
      national_id_hash: cccdHash2,
      masked_cccd: "***2222",
      episodes: [
        {
          episode_id: "ep-2",
          project_id: "PRJ-OWN",
          join_date: "2026-10-01",
          leave_date: null,
          recruiter_user_id: null,
        },
      ],
      attendance_dates: [],
    });
    return base;
  };

  const storage = createMemoryStorage();
  const deps = { resolveSession: makeSession(MANAGER_APP_ID), repository: repo, storage };
  const xlsxBytes = await buildXlsxBytes([
    [1, "Glitter", "Nguyễn Văn An (036095001111)", "01/10/2026", "ON", 0, 22, 0, 0, 22, 176, "Hải HR1", ""],
    [2, "CongTyMoi-New", "Trần Thị B", "02/10/2026", "ON", 0, 20, 0, 0, 20, 160, "HR", ""],
  ]);

  const form = new FormData();
  form.set("period_id", PERIOD_ID);
  form.set("file", new File([xlsxBytes], "cccd_rematch.xlsx"));
  const upRes = await handleUploadWorkdayBatch(
    new Request(`${ORIGIN}/api/workday-payroll/batches`, {
      method: "POST",
      headers: { origin: ORIGIN, host: HOST },
      body: form,
    }),
    deps,
  );
  assert.equal(upRes.status, 201);

  const initialRows = repo.rowsByBatch.get(BATCH_ID_1);
  assert.equal(initialRows[0].match_tier, "AUTO_DETERMINISTIC");
  assert.equal(initialRows[0].resolved_worker_id, WORKER_ID_1);

  const rematchRes = await handleRematchWorkdayBatch(
    new Request(`${ORIGIN}/api/workday-payroll/batches/${BATCH_ID_1}/rematch`, {
      method: "POST",
      headers: { origin: ORIGIN, host: HOST },
    }),
    deps,
    BATCH_ID_1,
  );
  assert.equal(rematchRes.status, 200);

  const afterRows = repo.rowsByBatch.get(BATCH_ID_1);
  assert.equal(afterRows[0].match_tier, "AUTO_DETERMINISTIC");
  assert.equal(afterRows[0].resolved_worker_id, WORKER_ID_1);
});

import assert from "node:assert/strict";
import test from "node:test";
import ExcelJS from "exceljs";

import {
  handleGetVendorFinanceEntriesBatchTemplate,
  handlePostPreviewVendorFinanceEntriesBatch,
  handlePostRecordVendorFinanceEntriesBatch,
} from "./vendor-finance-api.ts";
import { computeRecordEntriesBatchFingerprint } from "./vendor-finance-contract.ts";

const HOST = "bi.local";
const ORIGIN = `https://${HOST}`;
const SAME_ORIGIN_POST_HEADERS = Object.freeze({
  host: HOST,
  origin: ORIGIN,
  "sec-fetch-site": "same-origin",
  "content-type": "application/json",
});

const AUTH_ID = "10000000-0000-4000-8000-000000000011";
const APP_ID = "20000000-0000-4000-8000-000000000011";
const IDEM_1 = "70000000-0000-4000-8000-000000000011";
const BATCH_ID = "50000000-0000-4000-8000-000000000011";
const PERIOD_11 = "80000000-0000-4000-8000-000000000011";

function actorSession({ canRecord = true } = {}) {
  return async () => ({
    ok: true,
    actor: {
      ok: true,
      actor: {
        auth_subject: AUTH_ID,
        app_user_id: APP_ID,
        enabled: true,
        display_name: "Kế toán Hanbo",
        capabilities: canRecord ? ["vendor_finance_record"] : ["vendor_finance_view"],
        scopes: [{ kind: "all" }],
      },
    },
  });
}

function makeSampleItem(overrides = {}) {
  return {
    row_number: 5,
    partner_kind: "VENDOR",
    partner_id: "V_TUAN_A",
    project_id: "PRJ_HANBO",
    period_id: PERIOD_11,
    contract_type: "SEASONAL",
    entry_type: "DEBT_RECORDED",
    amount_minor: "13478516",
    effective_date: "2026-12-11",
    due_date: null,
    reference_document_no: null,
    reason: "Công nợ VD Tuấn Đạt tháng 11.2026",
    ...overrides,
  };
}

function createStubRepository(custom = {}) {
  return {
    async getActorAccess() {
      return {
        ok: true,
        data: {
          authorization_date: "2026-12-11",
          visibility_scope: "ALL",
          record_scope: "ALL",
          reconcile_scope: "ALL",
          authority_source: "DIRECT_CAPABILITY",
          can_view: true,
          can_record: true,
          can_reconcile: true,
          can_manage_project_assignments: false,
          can_view_shared_advance: true,
          can_fund_vendor_advance: true,
          can_record_vendor_refund: true,
          can_apply_vendor_advance: true,
        },
      };
    },
    async listContextOptions() {
      return {
        ok: true,
        data: {
          authorization_date: "2026-12-11",
          allowed_actions: {
            visibility_scope: "ALL",
            record_scope: "ALL",
            reconcile_scope: "ALL",
            can_view: true,
            can_record: true,
            can_reconcile: true,
            can_manage_project_assignments: false,
            can_view_shared_advance: true,
            can_fund_vendor_advance: true,
            can_record_vendor_refund: true,
            can_apply_vendor_advance: true,
          },
          has_legacy_unallocated: false,
          projects: [
            { project_id: "PRJ_HANBO", display_name: "Công Ty Tnhh Hanbo Enc Vina", active: true },
          ],
          vendors: [
            { vendor_id: "V_TUAN_A", display_name: "Đặng Anh Tuấn", active: true, tax_type: "VAT" },
          ],
          collaborators: [
            { collaborator_id: "CTV_01", display_name: "Cộng Tác Viên A", active: true, tax_type: "TNCN" },
          ],
          accountants: [],
          periods: [
            {
              period_id: PERIOD_11,
              period_code: "2026-11",
              label: "Tháng 11/2026",
              start_date: "2026-11-01",
              end_date: "2026-11-30",
              status: "OPEN",
              version: 1,
              closed_at: null,
              reopened_at: null,
              last_action_reason: null,
            },
          ],
        },
      };
    },
    async previewEntriesBatch(input) {
      return {
        ok: true,
        data: {
          total_rows: input.items.length,
          valid_rows: input.items.length,
          invalid_rows: 0,
          can_commit: true,
          total_positive_minor: input.items[0].amount_minor,
          total_negative_minor: "0",
          net_delta_minor: input.items[0].amount_minor,
          rows: [
            {
              row_index: 0,
              row_number: 5,
              valid: true,
              error_code: null,
              error_message: null,
              partner_kind: "VENDOR",
              partner_id: "V_TUAN_A",
              partner_display_name: "Đặng Anh Tuấn",
              project_id: "PRJ_HANBO",
              project_display_name: "Công Ty Tnhh Hanbo Enc Vina",
              period_id: PERIOD_11,
              period_code: "2026-11",
              period_label: "Tháng 11/2026",
              responsible_accountant_user_id: APP_ID,
              responsible_accountant_display_name: "Kế toán Hanbo",
              contract_type: "SEASONAL",
              entry_type: "DEBT_RECORDED",
              amount_minor: input.items[0].amount_minor,
              effective_date: "2026-12-11",
              due_date: null,
              reference_document_no: null,
              reason: input.items[0].reason,
              balance_before_minor: "0",
              balance_delta_minor: input.items[0].amount_minor,
              balance_after_minor: input.items[0].amount_minor,
              projected_sequence: 1,
              existing_subledger: false,
            },
          ],
          errors: [],
        },
      };
    },
    async recordEntriesBatch() {
      return {
        ok: true,
        data: {
          batch_id: BATCH_ID,
          entry_count: 1,
          total_positive_minor: "13478516",
          total_negative_minor: "0",
          net_delta_minor: "13478516",
          entries: [],
          replayed: false,
        },
      };
    },
    ...custom,
  };
}

test("POST /entries/batch/preview returns 200 preview and enforces CSRF, authz, and forbidden computed fields", async () => {
  const csrfReq = new Request("https://bi.local/api/vendor-finance/entries/batch/preview", {
    method: "POST",
    headers: { host: HOST, origin: "https://evil.example", "content-type": "application/json" },
    body: JSON.stringify({ items: [makeSampleItem()] }),
  });
  const csrfRes = await handlePostPreviewVendorFinanceEntriesBatch(csrfReq, "true", {
    resolveSession: actorSession(),
    repository: createStubRepository(),
  });
  assert.equal(csrfRes.status, 403);

  const deniedRes = await handlePostPreviewVendorFinanceEntriesBatch(
    new Request("https://bi.local/api/vendor-finance/entries/batch/preview", {
      method: "POST",
      headers: SAME_ORIGIN_POST_HEADERS,
      body: JSON.stringify({ items: [makeSampleItem()] }),
    }),
    "true",
    {
      resolveSession: actorSession({ canRecord: false }),
      repository: createStubRepository({
        getActorAccess: async () => ({
          ok: true,
          data: {
            authorization_date: "2026-12-11",
            visibility_scope: "ALL",
            record_scope: "NONE",
            reconcile_scope: "NONE",
            authority_source: "DIRECT_CAPABILITY",
            can_view: true,
            can_record: false,
            can_reconcile: false,
            can_manage_project_assignments: false,
            can_view_shared_advance: false,
            can_fund_vendor_advance: false,
            can_record_vendor_refund: false,
            can_apply_vendor_advance: false,
          },
        }),
      }),
    },
  );
  assert.equal(deniedRes.status, 403);

  const forbiddenFieldRes = await handlePostPreviewVendorFinanceEntriesBatch(
    new Request("https://bi.local/api/vendor-finance/entries/batch/preview", {
      method: "POST",
      headers: SAME_ORIGIN_POST_HEADERS,
      body: JSON.stringify({
        items: [{ ...makeSampleItem(), balance_after_minor: "999" }],
      }),
    }),
    "true",
    {
      resolveSession: actorSession(),
      repository: createStubRepository(),
    },
  );
  assert.equal(forbiddenFieldRes.status, 400);

  const okRes = await handlePostPreviewVendorFinanceEntriesBatch(
    new Request("https://bi.local/api/vendor-finance/entries/batch/preview", {
      method: "POST",
      headers: SAME_ORIGIN_POST_HEADERS,
      body: JSON.stringify({ items: [makeSampleItem()] }),
    }),
    "true",
    {
      resolveSession: actorSession(),
      repository: createStubRepository(),
    },
  );
  assert.equal(okRes.status, 200);
  const okBody = await okRes.json();
  assert.equal(okBody.ok, true);
  assert.equal(okBody.data.can_commit, true);
  assert.equal(okBody.data.total_positive_minor, "13478516");
});

test("POST /entries/batch handles 201 commit, 200 replay, 409 idempotency conflict, and 400 item limit", async () => {
  const item = makeSampleItem();
  const batchReason = "Nhập công nợ Hanbo T11";
  const expectedFp = computeRecordEntriesBatchFingerprint({
    batch_reason: batchReason,
    items: [item],
  });
  let observedFingerprint = null;

  const commitRes = await handlePostRecordVendorFinanceEntriesBatch(
    new Request("https://bi.local/api/vendor-finance/entries/batch", {
      method: "POST",
      headers: {
        ...SAME_ORIGIN_POST_HEADERS,
        "idempotency-key": IDEM_1,
      },
      body: JSON.stringify({
        items: [item],
        batch_reason: batchReason,
        idempotency_key: IDEM_1,
      }),
    }),
    "true",
    {
      resolveSession: actorSession(),
      repository: createStubRepository({
        recordEntriesBatch: async (input) => {
          observedFingerprint = input.request_fingerprint;
          return {
            ok: true,
            data: {
              batch_id: BATCH_ID,
              entry_count: 1,
              total_positive_minor: "13478516",
              total_negative_minor: "0",
              net_delta_minor: "13478516",
              entries: [],
              replayed: false,
            },
          };
        },
      }),
    },
  );
  assert.equal(commitRes.status, 201);
  assert.equal(observedFingerprint, expectedFp);

  const replayRes = await handlePostRecordVendorFinanceEntriesBatch(
    new Request("https://bi.local/api/vendor-finance/entries/batch", {
      method: "POST",
      headers: {
        ...SAME_ORIGIN_POST_HEADERS,
        "idempotency-key": IDEM_1,
      },
      body: JSON.stringify({
        items: [item],
        batch_reason: batchReason,
        idempotency_key: IDEM_1,
      }),
    }),
    "true",
    {
      resolveSession: actorSession(),
      repository: createStubRepository({
        recordEntriesBatch: async () => ({
          ok: true,
          data: {
            batch_id: BATCH_ID,
            entry_count: 1,
            total_positive_minor: "13478516",
            total_negative_minor: "0",
            net_delta_minor: "13478516",
            entries: [],
            replayed: true,
          },
        }),
      }),
    },
  );
  assert.equal(replayRes.status, 200);

  const conflictRes = await handlePostRecordVendorFinanceEntriesBatch(
    new Request("https://bi.local/api/vendor-finance/entries/batch", {
      method: "POST",
      headers: {
        ...SAME_ORIGIN_POST_HEADERS,
        "idempotency-key": IDEM_1,
      },
      body: JSON.stringify({
        items: [item],
        batch_reason: batchReason,
        idempotency_key: IDEM_1,
      }),
    }),
    "true",
    {
      resolveSession: actorSession(),
      repository: createStubRepository({
        recordEntriesBatch: async () => ({
          ok: false,
          code: "VENDOR_FINANCE_IDEMPOTENCY_CONFLICT",
        }),
      }),
    },
  );
  assert.equal(conflictRes.status, 409);

  const tooManyItems = Array.from({ length: 501 }, (_, idx) =>
    makeSampleItem({ row_number: idx + 5 }),
  );
  const limitRes = await handlePostRecordVendorFinanceEntriesBatch(
    new Request("https://bi.local/api/vendor-finance/entries/batch", {
      method: "POST",
      headers: {
        ...SAME_ORIGIN_POST_HEADERS,
        "idempotency-key": IDEM_1,
      },
      body: JSON.stringify({
        items: tooManyItems,
        batch_reason: batchReason,
        idempotency_key: IDEM_1,
      }),
    }),
    "true",
    {
      resolveSession: actorSession(),
      repository: createStubRepository(),
    },
  );
  assert.equal(limitRes.status, 400);
});

test("GET /entries/batch/template returns a valid 2-sheet xlsx workbook populated from live context", async () => {
  const req = new Request("https://bi.local/api/vendor-finance/entries/batch/template", {
    method: "GET",
  });
  const res = await handleGetVendorFinanceEntriesBatchTemplate(req, "true", {
    resolveSession: actorSession(),
    repository: createStubRepository(),
  });
  assert.equal(res.status, 200);
  assert.ok(
    res.headers.get("content-type")?.includes("spreadsheetml.sheet"),
    "template response must be xlsx",
  );
  assert.equal(res.headers.get("cache-control"), "private, no-store");

  const bytes = await res.arrayBuffer();
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(bytes);
  const refSheet = wb.getWorksheet("Danh_Muc_Tham_Chieu");
  assert.ok(refSheet);
  assert.equal(refSheet.getCell("D2").value, "PRJ_HANBO");
  assert.equal(refSheet.getCell("H2").value, "Đặng Anh Tuấn");
  assert.equal(refSheet.getCell("I2").value, "CTV_01");
  assert.equal(refSheet.getCell("K2").value, "2026-11");
  assert.equal(refSheet.getCell("L2").value, "Tháng 11/2026");

  const mainSheet = wb.getWorksheet("Nhap_Cong_No");
  assert.ok(mainSheet);
  assert.equal(mainSheet.getCell("E2").value, "Kỳ công nợ mặc định:");
  assert.equal(mainSheet.getCell("F2").value ?? "", "");
  assert.equal(mainSheet.getCell("G4").value, "Ngày thực hiện giao dịch");
  assert.equal(mainSheet.getCell("M4").value, "Kỳ công nợ");
});

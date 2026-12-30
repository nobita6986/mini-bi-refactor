import assert from "node:assert/strict";
import test from "node:test";

import {
  handleWorkerPortalConfirmPayslip,
  handleWorkerPortalListPayslips,
} from "../worker-portal/api.ts";
import {
  parseWorkerPortalConfirmPayslipBody,
  projectWorkerPortalConfirmPayslipResult,
} from "../worker-portal/contract.ts";
import {
  classifyWorkerPortalRpcError,
  createWorkerPortalRepository,
} from "../worker-portal/repository.ts";
import {
  handleDownloadPayslipTemplate,
  handleGetPayslipBatch,
  handleGetPayslipFrame,
  handleListPayslipBatches,
  handleMarkPayslipBatchPaid,
  handlePreviewPayslipEvidence,
  handlePublishPayslipBatch,
  handleRejectPayslipBatch,
  handleUploadPayslipBatch,
} from "./payslip-api.ts";
import {
  buildProjectPayslipTemplateXlsx,
  parseProjectPayslipWorkbook,
  PAYSLIP_TEMPLATE_COLUMNS,
  PAYSLIP_TEMPLATE_SHEET_NAME,
} from "./payslip-template-xlsx.ts";
import {
  classifyWorkdayError,
  createWorkdayPayrollRepository,
} from "./repository.ts";

const AUTH_SUBJECT = "11111111-1111-4111-8111-111111111111";
const PA_APP_ID = "22222222-2222-4222-8222-222222222221";
const DISB_APP_ID = "22222222-2222-4222-8222-222222222222";
const WORKER_ACCOUNT_ID = "33333333-3333-4333-8333-333333333331";
const WORKER_APP_ID = "33333333-3333-4333-8333-333333333332";
const WORKER_ID = "33333333-3333-4333-8333-333333333333";
const ENTRY_ID = "33333333-3333-4333-8333-333333333334";
const PERIOD_ID = "44444444-4444-4444-8444-444444444444";
const WD_BATCH_ID = "55555555-5555-4555-8555-555555555551";
const WD_ROW_ID = "55555555-5555-4555-8555-555555555552";
const PS_BATCH_ID = "66666666-6666-4666-8666-666666666661";
const PS_ROW_ID = "66666666-6666-4666-8666-666666666662";
const CYCLE_ID = "77777777-7777-4777-8777-777777777771";
const CONF_ID = "88888888-8888-4888-8888-888888888881";
const DISPUTE_ID = "99999999-9999-4999-8999-999999999991";
const TS = "2026-12-30T09:00:00.000Z";

const BI_HOST = "bi.hrpartner.vn";
const BI_ORIGIN = `https://${BI_HOST}`;
const PORTAL_HOST = "hrpartner.vn";
const PORTAL_ORIGIN = `https://${PORTAL_HOST}`;

function makeInternalSession(appUserId = PA_APP_ID) {
  return async () => ({
    actor: {
      ok: true,
      actor: {
        auth_subject: AUTH_SUBJECT,
        app_user_id: appUserId,
        enabled: true,
        partner_account: null,
        worker_account: null,
      },
    },
  });
}

function makeWorkerSession() {
  return async () => ({
    actor: {
      ok: true,
      actor: {
        auth_subject: AUTH_SUBJECT,
        app_user_id: WORKER_APP_ID,
        display_name: "Nguyễn Văn An",
        enabled: true,
        worker_account: {
          worker_account_id: WORKER_ACCOUNT_ID,
          account_state: "ACTIVE",
          activated_at: TS,
          must_change_password: false,
          verified_episode_count: 1,
          display_name: "Nguyễn Văn An",
          cccd_masked: "********1234",
          cccd_last4: "1234",
        },
      },
    },
  });
}

function createMemoryStorage() {
  const objects = new Map();
  return {
    objects,
    available: () => true,
    environment: () => "development",
    buildObjectKey: (periodId, batchRef, sha256) =>
      `development/workday-payroll/${periodId}/${batchRef}_${sha256.slice(0, 12)}.xlsx`,
    buildPayslipEvidenceKey: (payslipBatchId, uploadId, ext) =>
      `development/workday-payroll/payslip-evidence/${payslipBatchId}/${uploadId}.${ext}`,
    async putWorkbook({ objectKey, bytes, sha256 }) {
      objects.set(objectKey, { bytes, sha256, contentType: "application/xlsx" });
    },
    async deleteWorkbook(objectKey) {
      objects.delete(objectKey);
    },
    async putObject({ objectKey, bytes, contentType, sha256 }) {
      objects.set(objectKey, { bytes, contentType, sha256 });
    },
    async getObjectBounded(objectKey, maxBytes) {
      const entry = objects.get(objectKey);
      if (!entry || entry.bytes.byteLength > maxBytes) return null;
      return entry.bytes;
    },
  };
}

async function buildPayslipXlsx(dataRows) {
  const excel = (await import("exceljs")).default;
  const wb = new excel.Workbook();
  const ws = wb.addWorksheet(PAYSLIP_TEMPLATE_SHEET_NAME);
  ws.addRow(PAYSLIP_TEMPLATE_COLUMNS.map((c) => c.header));
  for (const r of dataRows) ws.addRow(r);
  return new Uint8Array(await wb.xlsx.writeBuffer());
}

// ===========================================================================
// 1. Payslip Template Export & Parser (White-label + Round-trip)
// ===========================================================================

test("buildProjectPayslipTemplateXlsx & parseProjectPayslipWorkbook preserve advances, compute defaults, and use white-label branding", async () => {
  const bytes = await buildProjectPayslipTemplateXlsx(
    {
      period_code: "2026-12",
      period_label: "Tháng 12/2026",
      project_id: "PRJ-A",
      project_name: "Nhà máy A",
      rows: [
        {
          worker_id: WORKER_ID,
          worker_code: "NLD-001",
          worker_name: "Nguyễn Văn An",
          employee_code: "EMP-001",
          total_workdays: 26,
          system_advance_deduction_vnd: 2000000,
          system_advance_disbursed_vnd: 1500000,
          system_advance_approved_unpaid_vnd: 500000,
        },
      ],
    },
    { brandName: "Acme Workforce" },
  );

  const excel = (await import("exceljs")).default;
  const wb = new excel.Workbook();
  await wb.xlsx.load(Buffer.from(bytes));
  assert.equal(wb.creator, "Acme Workforce BI");

  const parsed = await parseProjectPayslipWorkbook(bytes);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0].worker_code, "NLD-001");
  assert.equal(parsed.rows[0].total_workdays, 26);
  assert.equal(parsed.rows[0].imported_advance_deduction_vnd, 2000000);

  // Auto-computed gross & net when omitted
  const customXlsx = await buildPayslipXlsx([
    [1, "NLD-001", "Nguyễn Văn An", 26, "6,000,000", "1,500,000", "500,000", "", 2000000, "", "1,800,000", "200,000", "", "Lệch ứng lương"],
  ]);
  const parsedCustom = await parseProjectPayslipWorkbook(customXlsx);
  assert.equal(parsedCustom.ok, true);
  assert.equal(parsedCustom.rows[0].gross_income_vnd, 8000000);
  assert.equal(parsedCustom.rows[0].imported_advance_deduction_vnd, 1800000);
  assert.equal(parsedCustom.rows[0].net_pay_vnd, 6000000);

  // Negative base salary rejected
  const badXlsx = await buildPayslipXlsx([
    [1, "NLD-001", "Nguyễn Văn An", 26, -1000, 0, 0, 0, 0, "", 0, 0, 0, ""],
  ]);
  const parsedBad = await parseProjectPayslipWorkbook(badXlsx);
  assert.equal(parsedBad.ok, false);
});

// ===========================================================================
// 2. Payslip CRUD, Advance Diff, Publish, Reject, Strict #405 Mark-Paid & UNC
// ===========================================================================

test("Payslip APIs enforce PA project scope, advance reconciliation, strict #405 disburser mark-paid, and sandboxed UNC preview", async () => {
  const storage = createMemoryStorage();
  const state = {
    batchStatus: "DRAFT",
    evidenceKey: null,
    evidenceMime: null,
    evidenceFileName: null,
    evidenceByteSize: null,
    evidenceSha: null,
  };

  function makeRepo(role) {
    const isDisburser = role === "disburser";
    const isPA = role === "pa";
    return createWorkdayPayrollRepository(async (name, args) => {
      if (name === "workday_payroll_get_actor_access_v1") {
        return {
          data: {
            app_user_id: isDisburser ? DISB_APP_ID : PA_APP_ID,
            display_name: isDisburser ? "Kế toán chi tiền" : "Kế toán dự án A",
            employee_code: isDisburser ? "KT-CHI" : "KT-DA",
            is_full_admin: false,
            can_manage_payroll: false,
            can_manage_scoped_payroll: isPA,
            can_read_all_projects: isDisburser,
            is_project_scoped_readonly: false,
            is_disbursing_accountant: isDisburser,
            has_active_disbursers: true,
            can_disburse_payslip: isDisburser,
            managed_project_ids: [],
            accountant_project_ids: isPA ? ["PRJ-A"] : [],
            manageable_project_ids: isPA ? ["PRJ-A"] : [],
            disbursable_project_ids: isDisburser ? ["PRJ-A", "PRJ-B"] : [],
            allowed_project_ids: isPA ? ["PRJ-A"] : ["PRJ-A", "PRJ-B"],
          },
          error: null,
        };
      }
      if (name === "workday_payroll_get_payslip_frame_v1") {
        if (!isPA || args.p_project_id !== "PRJ-A") {
          return { data: null, error: { code: "42501", message: "WORKDAY_FORBIDDEN" } };
        }
        return {
          data: {
            period: {
              period_id: PERIOD_ID,
              period_code: "2026-12",
              label: "Tháng 12/2026",
              default_start_date: "2026-12-01",
              default_end_date: "2026-12-31",
              status: "OPEN",
            },
            project: { project_id: "PRJ-A", display_name: "Dự án A" },
            source_workday_batch_id: WD_BATCH_ID,
            workday_finalized_at: TS,
            rows: [
              {
                row_index: 1,
                source_workday_row_id: WD_ROW_ID,
                worker_id: WORKER_ID,
                worker_code: "NLD-001",
                employee_code: "EMP-001",
                full_name: "Nguyễn Văn An",
                total_workdays: 26,
                hc_workdays: 24,
                cn_workdays: 2,
                holiday_workdays: 0,
                prev_month_workdays: 0,
                total_hours: 208,
                confirmation_state: "CONFIRMED_BY_WORKER",
                system_advance_deduction_vnd: "2000000",
                system_advance_disbursed_vnd: "1500000",
                system_advance_approved_unpaid_vnd: "500000",
                approved_advance_count: 2,
              },
            ],
          },
          error: null,
        };
      }
      if (name === "workday_payroll_create_payslip_batch_v1") {
        const firstRow = args.p_rows[0];
        assert.equal(firstRow.resolved_worker_id, WORKER_ID);
        assert.equal(firstRow.source_workday_row_id, WD_ROW_ID);
        const diff = Number(firstRow.imported_advance_deduction_vnd) - 2000000;
        state.batchStatus = diff === 0 ? "VALIDATED" : "DRAFT";
        return {
          data: {
            batch: {
              payslip_batch_id: PS_BATCH_ID,
              period_id: PERIOD_ID,
              project_id: "PRJ-A",
              project_name: "Dự án A",
              revision: 1,
              source_workday_batch_id: WD_BATCH_ID,
              status: state.batchStatus,
              is_stale: false,
              file_name: args.p_file_name,
              file_sha256: args.p_file_sha256,
              file_size_bytes: args.p_file_size_bytes,
              r2_object_key: args.p_r2_object_key,
              summary_json: {
                total_rows: 1,
                matched_worker_count: 1,
                unmatched_worker_count: 0,
                advance_mismatch_count: diff === 0 ? 0 : 1,
                unpaid_advance_warning_count: 1,
                total_gross_vnd: String(firstRow.gross_income_vnd),
                total_system_advance_vnd: "2000000",
                total_imported_advance_vnd: String(firstRow.imported_advance_deduction_vnd),
                total_other_deduction_vnd: String(firstRow.other_deduction_vnd),
                total_net_pay_vnd: String(firstRow.net_pay_vnd),
              },
              uploaded_by_app_user_id: PA_APP_ID,
              uploaded_by_name: "Kế toán dự án A",
              published_by_app_user_id: null,
              published_by_name: null,
              published_at: null,
              paid_by_app_user_id: null,
              paid_by_name: null,
              paid_at: null,
              has_payment_evidence: false,
              payment_evidence_file_name: null,
              payment_evidence_mime_type: null,
              payment_evidence_byte_size: null,
              payment_evidence_r2_key: "secret/key",
              payment_note: null,
              rejected_by_app_user_id: null,
              rejected_at: null,
              rejection_reason: null,
              can_publish: true,
              can_reject: true,
              can_mark_paid: false,
              created_at: TS,
              updated_at: TS,
            },
            rows: [
              {
                payslip_row_id: PS_ROW_ID,
                payslip_batch_id: PS_BATCH_ID,
                period_id: PERIOD_ID,
                project_id: "PRJ-A",
                row_index: 1,
                source_workday_row_id: WD_ROW_ID,
                resolved_worker_id: WORKER_ID,
                resolved_worker_code: "NLD-001",
                resolved_worker_name: "Nguyễn Văn An",
                worker_code_raw: "NLD-001",
                employee_code_raw: "EMP-001",
                worker_name_raw: "Nguyễn Văn An",
                total_workdays: 26,
                base_salary_vnd: "6000000",
                overtime_salary_vnd: "1500000",
                allowance_bonus_vnd: "500000",
                gross_income_vnd: "8000000",
                system_advance_deduction_vnd: "2000000",
                system_advance_disbursed_vnd: "1500000",
                system_advance_approved_unpaid_vnd: "500000",
                imported_advance_deduction_vnd: String(firstRow.imported_advance_deduction_vnd),
                advance_reconcile_diff_vnd: String(diff),
                other_deduction_vnd: "200000",
                net_pay_vnd: "6000000",
                payment_status: "UNPAID",
                note_raw: null,
                is_stale: false,
                confirmation_state: null,
                worker_confirmed_at: null,
                dispute_request_id: null,
              },
            ],
          },
          error: null,
        };
      }
      if (name === "workday_payroll_list_payslip_batches_v1") {
        return {
          data: {
            batches: [
              {
                payslip_batch_id: PS_BATCH_ID,
                period_id: PERIOD_ID,
                project_id: "PRJ-A",
                project_name: "Dự án A",
                revision: 1,
                source_workday_batch_id: WD_BATCH_ID,
                status: state.batchStatus,
                is_stale: false,
                file_name: "payslip.xlsx",
                file_sha256: "a".repeat(64),
                file_size_bytes: 1200,
                r2_object_key: "secret/xlsx",
                summary_json: { total_rows: 1 },
                uploaded_by_app_user_id: PA_APP_ID,
                uploaded_by_name: "KT A",
                published_by_app_user_id: null,
                published_by_name: null,
                published_at: null,
                paid_by_app_user_id: null,
                paid_by_name: null,
                paid_at: null,
                has_payment_evidence: Boolean(state.evidenceKey),
                payment_evidence_file_name: state.evidenceFileName,
                payment_evidence_mime_type: state.evidenceMime,
                payment_evidence_byte_size: state.evidenceByteSize,
                payment_evidence_r2_key: state.evidenceKey,
                payment_note: null,
                rejected_by_app_user_id: null,
                rejected_at: null,
                rejection_reason: null,
                can_publish: isPA && state.batchStatus === "DRAFT",
                can_reject: isPA && state.batchStatus === "DRAFT",
                can_mark_paid: isDisburser && state.batchStatus === "PUBLISHED",
                created_at: TS,
                updated_at: TS,
              },
            ],
          },
          error: null,
        };
      }
      if (name === "workday_payroll_get_payslip_batch_v1") {
        return {
          data: {
            batch: {
              payslip_batch_id: PS_BATCH_ID,
              period_id: PERIOD_ID,
              project_id: "PRJ-A",
              project_name: "Dự án A",
              revision: 1,
              source_workday_batch_id: WD_BATCH_ID,
              status: state.batchStatus,
              is_stale: false,
              file_name: "payslip.xlsx",
              file_sha256: "a".repeat(64),
              file_size_bytes: 1200,
              r2_object_key: "secret/xlsx",
              summary_json: { total_rows: 1 },
              uploaded_by_app_user_id: PA_APP_ID,
              uploaded_by_name: "KT A",
              published_by_app_user_id: PA_APP_ID,
              published_by_name: "KT A",
              published_at: state.batchStatus === "PUBLISHED" || state.batchStatus === "PAID" ? TS : null,
              paid_by_app_user_id: state.batchStatus === "PAID" ? DISB_APP_ID : null,
              paid_by_name: state.batchStatus === "PAID" ? "KT Chi" : null,
              paid_at: state.batchStatus === "PAID" ? TS : null,
              has_payment_evidence: Boolean(state.evidenceKey),
              payment_evidence_file_name: state.evidenceFileName,
              payment_evidence_mime_type: state.evidenceMime,
              payment_evidence_byte_size: state.evidenceByteSize,
              payment_evidence_r2_key: state.evidenceKey,
              payment_note: null,
              rejected_by_app_user_id: null,
              rejected_at: null,
              rejection_reason: null,
              can_publish: isPA && state.batchStatus === "DRAFT",
              can_reject: isPA && state.batchStatus === "DRAFT",
              can_mark_paid: isDisburser && state.batchStatus === "PUBLISHED",
              created_at: TS,
              updated_at: TS,
            },
            period: {
              period_id: PERIOD_ID,
              period_code: "2026-12",
              label: "Tháng 12/2026",
              default_start_date: "2026-12-01",
              default_end_date: "2026-12-31",
              status: "OPEN",
            },
            rows: [],
          },
          error: null,
        };
      }
      if (name === "workday_payroll_publish_payslip_batch_v1") {
        if (!isPA) return { data: null, error: { code: "42501", message: "WORKDAY_FORBIDDEN" } };
        state.batchStatus = "PUBLISHED";
        return {
          data: {
            batch: {
              payslip_batch_id: PS_BATCH_ID,
              period_id: PERIOD_ID,
              project_id: "PRJ-A",
              project_name: "Dự án A",
              revision: 1,
              source_workday_batch_id: WD_BATCH_ID,
              status: "PUBLISHED",
              is_stale: false,
              file_name: "payslip.xlsx",
              file_sha256: "a".repeat(64),
              file_size_bytes: 1200,
              summary_json: { total_rows: 1 },
              uploaded_by_app_user_id: PA_APP_ID,
              uploaded_by_name: "KT A",
              published_by_app_user_id: PA_APP_ID,
              published_by_name: "KT A",
              published_at: TS,
              paid_by_app_user_id: null,
              paid_by_name: null,
              paid_at: null,
              has_payment_evidence: false,
              payment_evidence_file_name: null,
              payment_evidence_mime_type: null,
              payment_evidence_byte_size: null,
              payment_note: null,
              rejected_by_app_user_id: null,
              rejected_at: null,
              rejection_reason: null,
              can_publish: false,
              can_reject: false,
              can_mark_paid: false,
              created_at: TS,
              updated_at: TS,
            },
            stale_batch_count: 0,
            cycle: {
              cycle_id: CYCLE_ID,
              period_id: PERIOD_ID,
              project_id: "PRJ-A",
              cycle_status: "PAYSLIP_PUBLISHED",
              payslip_published_at: TS,
              payroll_paid_at: null,
              latest_payslip_batch_id: PS_BATCH_ID,
            },
          },
          error: null,
        };
      }
      if (name === "workday_payroll_reject_payslip_batch_v1") {
        return {
          data: {
            batch: {
              payslip_batch_id: PS_BATCH_ID,
              period_id: PERIOD_ID,
              project_id: "PRJ-A",
              project_name: "Dự án A",
              revision: 1,
              source_workday_batch_id: WD_BATCH_ID,
              status: "REJECTED",
              is_stale: false,
              file_name: "payslip.xlsx",
              file_sha256: "a".repeat(64),
              file_size_bytes: 1200,
              summary_json: {},
              uploaded_by_app_user_id: PA_APP_ID,
              uploaded_by_name: "KT A",
              published_by_app_user_id: null,
              published_by_name: null,
              published_at: null,
              paid_by_app_user_id: null,
              paid_by_name: null,
              paid_at: null,
              has_payment_evidence: false,
              payment_evidence_file_name: null,
              payment_evidence_mime_type: null,
              payment_evidence_byte_size: null,
              payment_note: null,
              rejected_by_app_user_id: PA_APP_ID,
              rejected_at: TS,
              rejection_reason: args.p_reason,
              can_publish: false,
              can_reject: false,
              can_mark_paid: false,
              created_at: TS,
              updated_at: TS,
            },
          },
          error: null,
        };
      }
      if (name === "workday_payroll_mark_payslip_batch_paid_v1") {
        if (!isDisburser) {
          return { data: null, error: { code: "42501", message: "WORKDAY_DISBURSE_FORBIDDEN" } };
        }
        state.batchStatus = "PAID";
        state.evidenceKey = args.p_payment_evidence_r2_key;
        state.evidenceMime = args.p_payment_evidence_mime_type;
        state.evidenceFileName = args.p_payment_evidence_file_name;
        state.evidenceByteSize = args.p_payment_evidence_byte_size;
        state.evidenceSha = args.p_payment_evidence_sha256;
        return {
          data: {
            batch: {
              payslip_batch_id: PS_BATCH_ID,
              period_id: PERIOD_ID,
              project_id: "PRJ-A",
              project_name: "Dự án A",
              revision: 1,
              source_workday_batch_id: WD_BATCH_ID,
              status: "PAID",
              is_stale: false,
              file_name: "payslip.xlsx",
              file_sha256: "a".repeat(64),
              file_size_bytes: 1200,
              summary_json: {},
              uploaded_by_app_user_id: PA_APP_ID,
              uploaded_by_name: "KT A",
              published_by_app_user_id: PA_APP_ID,
              published_by_name: "KT A",
              published_at: TS,
              paid_by_app_user_id: DISB_APP_ID,
              paid_by_name: "Kế toán chi tiền",
              paid_at: TS,
              has_payment_evidence: Boolean(state.evidenceKey),
              payment_evidence_file_name: state.evidenceFileName,
              payment_evidence_mime_type: state.evidenceMime,
              payment_evidence_byte_size: state.evidenceByteSize,
              payment_evidence_r2_key: state.evidenceKey,
              payment_note: args.p_payment_note,
              rejected_by_app_user_id: null,
              rejected_at: null,
              rejection_reason: null,
              can_publish: false,
              can_reject: false,
              can_mark_paid: false,
              created_at: TS,
              updated_at: TS,
            },
            paid_row_count: 1,
            cycle: {
              cycle_id: CYCLE_ID,
              period_id: PERIOD_ID,
              project_id: "PRJ-A",
              cycle_status: "PAID",
              payslip_published_at: TS,
              payroll_paid_at: TS,
              latest_payslip_batch_id: PS_BATCH_ID,
            },
          },
          error: null,
        };
      }
      if (name === "workday_payroll_get_payslip_evidence_context_v1") {
        return {
          data: {
            payslip_batch_id: PS_BATCH_ID,
            storage_key: state.evidenceKey,
            file_name: state.evidenceFileName,
            mime_type: state.evidenceMime,
            byte_size: state.evidenceByteSize,
            sha256: state.evidenceSha,
          },
          error: null,
        };
      }
      return { data: null, error: { code: "22023", message: "UNKNOWN_RPC" } };
    });
  }

  const paDeps = {
    resolveSession: makeInternalSession(PA_APP_ID),
    repository: makeRepo("pa"),
    storage,
    resolveBranding: async () => ({ brandName: "Brand Test" }),
  };
  const disbDeps = {
    resolveSession: makeInternalSession(DISB_APP_ID),
    repository: makeRepo("disburser"),
    storage,
  };

  // 1) Download template + JSON frame
  const tplRes = await handleDownloadPayslipTemplate(
    new Request(`${BI_ORIGIN}/api/workday-payroll/payslips/template?period_id=${PERIOD_ID}&project_id=PRJ-A`),
    paDeps,
  );
  assert.equal(tplRes.status, 200);
  assert.match(tplRes.headers.get("content-disposition") ?? "", /payroll_payslip_frame_PRJ-A_2026-12\.xlsx/);

  const frameRes = await handleGetPayslipFrame(
    new Request(`${BI_ORIGIN}/api/workday-payroll/payslips/frame?period_id=${PERIOD_ID}&project_id=PRJ-A`),
    paDeps,
  );
  assert.equal(frameRes.status, 200);
  assert.equal((await frameRes.json()).data.rows[0].system_advance_deduction_vnd, "2000000");

  // 2) PA blocked on unassigned PRJ-B BEFORE touching R2
  const xlsxBytes = await buildPayslipXlsx([
    [1, "NLD-001", "Nguyễn Văn An", 26, 6000000, 1500000, 500000, 8000000, 2000000, "", 1800000, 200000, 6000000, ""],
  ]);
  const makeUploadReq = (projectId) => {
    const fd = new FormData();
    fd.append("period_id", PERIOD_ID);
    fd.append("project_id", projectId);
    fd.append("file", new File([xlsxBytes], "bang_luong.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
    return new Request(`${BI_ORIGIN}/api/workday-payroll/payslips`, {
      method: "POST",
      headers: { origin: BI_ORIGIN, host: BI_HOST },
      body: fd,
    });
  };
  const crossProj = await handleUploadPayslipBatch(makeUploadReq("PRJ-B"), paDeps);
  assert.equal(crossProj.status, 403);
  assert.equal(storage.objects.size, 0);

  // 3) PA uploads PRJ-A -> advance diff = -200000 flagged, r2 keys stripped
  const uploadRes = await handleUploadPayslipBatch(makeUploadReq("PRJ-A"), paDeps);
  assert.equal(uploadRes.status, 201);
  const uploadJson = await uploadRes.json();
  assert.equal(uploadJson.data.batch.status, "DRAFT");
  assert.equal(uploadJson.data.batch.summary_json.advance_mismatch_count, 1);
  assert.equal(uploadJson.data.rows[0].advance_reconcile_diff_vnd, "-200000");
  assert.equal("r2_object_key" in uploadJson.data.batch, false);
  assert.equal("payment_evidence_r2_key" in uploadJson.data.batch, false);

  // List & detail strip storage keys
  const listRes = await handleListPayslipBatches(
    new Request(`${BI_ORIGIN}/api/workday-payroll/payslips?period_id=${PERIOD_ID}&project_id=PRJ-A`),
    paDeps,
  );
  assert.equal(listRes.status, 200);
  assert.equal("r2_object_key" in (await listRes.json()).data.batches[0], false);

  const detailRes = await handleGetPayslipBatch(
    new Request(`${BI_ORIGIN}/api/workday-payroll/payslips/${PS_BATCH_ID}`),
    paDeps,
    PS_BATCH_ID,
  );
  assert.equal(detailRes.status, 200);

  // Reject works with valid reason
  const rejRes = await handleRejectPayslipBatch(
    new Request(`${BI_ORIGIN}/api/workday-payroll/payslips/${PS_BATCH_ID}/reject`, {
      method: "POST",
      headers: { origin: BI_ORIGIN, host: BI_HOST, "content-type": "application/json" },
      body: JSON.stringify({ reason: "Sai số ứng lương" }),
    }),
    paDeps,
    PS_BATCH_ID,
  );
  assert.equal(rejRes.status, 200);
  assert.equal((await rejRes.json()).data.batch.status, "REJECTED");

  // 4) PA publishes payslip -> PAYSLIP_PUBLISHED
  const pubRes = await handlePublishPayslipBatch(
    new Request(`${BI_ORIGIN}/api/workday-payroll/payslips/${PS_BATCH_ID}/publish`, {
      method: "POST",
      headers: { origin: BI_ORIGIN, host: BI_HOST },
    }),
    paDeps,
    PS_BATCH_ID,
  );
  assert.equal(pubRes.status, 200);
  assert.equal((await pubRes.json()).data.cycle.cycle_status, "PAYSLIP_PUBLISHED");

  // 5) STRICT #405: PA CANNOT mark PAID when active disburser exists -> 403 WORKDAY_DISBURSE_FORBIDDEN
  const paPaidDenied = await handleMarkPayslipBatchPaid(
    new Request(`${BI_ORIGIN}/api/workday-payroll/payslips/${PS_BATCH_ID}/mark-paid`, {
      method: "POST",
      headers: { origin: BI_ORIGIN, host: BI_HOST, "content-type": "application/json" },
      body: JSON.stringify({ payment_note: "PA trying to disburse" }),
    }),
    paDeps,
    PS_BATCH_ID,
  );
  assert.equal(paPaidDenied.status, 403);
  assert.equal((await paPaidDenied.json()).code, "WORKDAY_DISBURSE_FORBIDDEN");

  // 6) Disburser uploading spoofed non-PDF/image UNC rejected BEFORE R2 write
  const badFd = new FormData();
  badFd.append("file", new File([new TextEncoder().encode("<html><script>alert(1)</script></html>")], "unc.pdf", { type: "application/pdf" }));
  const spoofedRes = await handleMarkPayslipBatchPaid(
    new Request(`${BI_ORIGIN}/api/workday-payroll/payslips/${PS_BATCH_ID}/mark-paid`, {
      method: "POST",
      headers: { origin: BI_ORIGIN, host: BI_HOST },
      body: badFd,
    }),
    disbDeps,
    PS_BATCH_ID,
  );
  assert.equal(spoofedRes.status, 400);
  assert.equal((await spoofedRes.json()).code, "WORKDAY_EVIDENCE_INVALID");

  // 7) Disburser marks PAID with valid PDF UNC -> PAID + sandboxed evidence preview
  const pdfBytes = new TextEncoder().encode("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n");
  const okFd = new FormData();
  okFd.append("payment_note", "Đã chuyển khoản UNC #2026-12");
  okFd.append("file", new File([pdfBytes], "UNC_T12.pdf", { type: "application/pdf" }));
  const paidOk = await handleMarkPayslipBatchPaid(
    new Request(`${BI_ORIGIN}/api/workday-payroll/payslips/${PS_BATCH_ID}/mark-paid`, {
      method: "POST",
      headers: { origin: BI_ORIGIN, host: BI_HOST },
      body: okFd,
    }),
    disbDeps,
    PS_BATCH_ID,
  );
  assert.equal(paidOk.status, 200);
  const paidJson = await paidOk.json();
  assert.equal(paidJson.data.batch.status, "PAID");
  assert.equal(paidJson.data.batch.has_payment_evidence, true);
  assert.equal(paidJson.data.cycle.cycle_status, "PAID");
  assert.equal("payment_evidence_r2_key" in paidJson.data.batch, false);

  const previewRes = await handlePreviewPayslipEvidence(
    new Request(`${BI_ORIGIN}/api/workday-payroll/payslips/${PS_BATCH_ID}/evidence`),
    disbDeps,
    PS_BATCH_ID,
  );
  assert.equal(previewRes.status, 200);
  assert.equal(previewRes.headers.get("content-type"), "application/pdf");
  assert.equal(previewRes.headers.get("content-security-policy"), "default-src 'none'; sandbox");
  assert.equal(previewRes.headers.get("x-content-type-options"), "nosniff");

  // Classifier checks
  assert.equal(
    classifyWorkdayError({ code: "42501", message: "WORKDAY_DISBURSE_FORBIDDEN" }),
    "WORKDAY_DISBURSE_FORBIDDEN",
  );
  assert.equal(
    classifyWorkdayError({ code: "22023", message: "WORKDAY_PAYSLIP_ALREADY_PAID" }),
    "WORKDAY_PAYSLIP_ALREADY_PAID",
  );
});

// ===========================================================================
// 3. Worker Portal Payslips List & Confirm/Dispute (Zero-PII + CSRF)
// ===========================================================================

test("Worker Portal GET /api/worker/payslips & POST /api/worker/payslips/[rowId]/confirm enforce zero-PII, CSRF, and strip assignee IDs", async () => {
  const repo = createWorkerPortalRepository(async (name, args) => {
    if (name === "worker_portal_list_payslips_v1") {
      return {
        data: {
          worker: {
            worker_account_id: WORKER_ACCOUNT_ID,
            worker_id: WORKER_ID,
            worker_code: "NLD-001",
            display_name: "Nguyễn Văn An",
          },
          periods: [
            {
              period_id: PERIOD_ID,
              period_code: "2026-12",
              label: "Tháng 12/2026",
              default_start_date: "2026-12-01",
              default_end_date: "2026-12-31",
              status: "OPEN",
            },
          ],
          items: [
            {
              payslip_row_id: PS_ROW_ID,
              payslip_batch_id: PS_BATCH_ID,
              period_id: PERIOD_ID,
              period_code: "2026-12",
              period_label: "Tháng 12/2026",
              project_id: "PRJ-A",
              project_name: "Dự án A",
              entry_id: ENTRY_ID,
              employee_code: "EMP-001",
              total_workdays: 26,
              base_salary_vnd: "6000000",
              overtime_salary_vnd: "1500000",
              allowance_bonus_vnd: "500000",
              gross_income_vnd: "8000000",
              advance_deduction_vnd: "2000000",
              system_advance_deduction_vnd: "2000000",
              other_deduction_vnd: "200000",
              net_pay_vnd: "5800000",
              payment_status: "PAID",
              published_at: TS,
              paid_at: TS,
              confirmation_state: null,
              confirmed_at: null,
              worker_note: null,
              dispute_request_id: null,
              dispute_request_code: null,
              dispute_status: null,
              can_confirm: true,
              can_dispute: true,
            },
          ],
        },
        error: null,
      };
    }
    if (name === "worker_portal_confirm_payslip_v1") {
      if (args.p_payslip_row_id === "66666666-6666-4666-8666-666666666669") {
        return { data: null, error: { code: "22023", message: "WORKDAY_PAYSLIP_ROW_DISPUTED" } };
      }
      if (args.p_action === "DISPUTE") {
        return {
          data: {
            confirmation: {
              confirmation_id: CONF_ID,
              payslip_row_id: args.p_payslip_row_id,
              period_id: PERIOD_ID,
              project_id: "PRJ-A",
              confirmation_state: "DISPUTED",
              confirmed_at: TS,
              dispute_request_id: DISPUTE_ID,
              worker_note: args.p_worker_note,
            },
            already_confirmed: false,
            dispute: {
              request_id: DISPUTE_ID,
              request_code: "DX-2026-000123",
              status: "IN_PROGRESS",
              project_id: "PRJ-A",
              period_id: PERIOD_ID,
              new_task_assignee_ids: [PA_APP_ID],
              created_at: TS,
            },
          },
          error: null,
        };
      }
      return {
        data: {
          confirmation: {
            confirmation_id: CONF_ID,
            payslip_row_id: args.p_payslip_row_id,
            period_id: PERIOD_ID,
            project_id: "PRJ-A",
            confirmation_state: "CONFIRMED_BY_WORKER",
            confirmed_at: TS,
            dispute_request_id: null,
            worker_note: args.p_worker_note,
          },
          already_confirmed: false,
          dispute: null,
        },
        error: null,
      };
    }
    return { data: null, error: { code: "P0002", message: "NOT_FOUND" } };
  });

  const deps = { resolveSession: makeWorkerSession(), repository: repo };

  // Feature flag off -> 404
  const flagOff = await handleWorkerPortalListPayslips(
    new Request(`${PORTAL_ORIGIN}/api/worker/payslips`),
    "false",
    deps,
  );
  assert.equal(flagOff.status, 404);

  // GET /api/worker/payslips happy path + zero-PII
  const listRes = await handleWorkerPortalListPayslips(
    new Request(`${PORTAL_ORIGIN}/api/worker/payslips?period_id=${PERIOD_ID}`),
    "true",
    deps,
  );
  assert.equal(listRes.status, 200);
  assert.equal(listRes.headers.get("cache-control"), "private, no-store");
  const listJson = await listRes.json();
  assert.equal(listJson.ok, true);
  assert.equal(listJson.items.length, 1);
  assert.equal(listJson.items[0].net_pay_vnd, "5800000");
  assert.equal(listJson.items[0].advance_deduction_vnd, "2000000");
  assert.doesNotMatch(JSON.stringify(listJson), /note_raw|r2_object_key|payment_evidence_r2_key|national_id/i);

  // POST confirm CSRF rejected
  const csrfFail = await handleWorkerPortalConfirmPayslip(
    new Request(`${PORTAL_ORIGIN}/api/worker/payslips/${PS_ROW_ID}/confirm`, {
      method: "POST",
      headers: { origin: "https://evil.example", host: PORTAL_HOST },
    }),
    PS_ROW_ID,
    "true",
    deps,
  );
  assert.equal(csrfFail.status, 403);

  // POST confirm (empty body defaults to action=CONFIRM)
  const confirmOk = await handleWorkerPortalConfirmPayslip(
    new Request(`${PORTAL_ORIGIN}/api/worker/payslips/${PS_ROW_ID}/confirm`, {
      method: "POST",
      headers: { origin: PORTAL_ORIGIN, host: PORTAL_HOST },
    }),
    PS_ROW_ID,
    "true",
    deps,
  );
  assert.equal(confirmOk.status, 200);
  const confirmJson = await confirmOk.json();
  assert.equal(confirmJson.confirmation.confirmation_state, "CONFIRMED_BY_WORKER");

  // POST dispute strips internal new_task_assignee_ids!
  const disputeOk = await handleWorkerPortalConfirmPayslip(
    new Request(`${PORTAL_ORIGIN}/api/worker/payslips/${PS_ROW_ID}/confirm`, {
      method: "POST",
      headers: {
        origin: PORTAL_ORIGIN,
        host: PORTAL_HOST,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        action: "DISPUTE",
        reason_text: "Thiếu 500k phụ cấp chuyên cần",
      }),
    }),
    PS_ROW_ID,
    "true",
    deps,
  );
  assert.equal(disputeOk.status, 200);
  const disputeJson = await disputeOk.json();
  assert.equal(disputeJson.confirmation.confirmation_state, "DISPUTED");
  assert.equal(disputeJson.dispute.request_code, "DX-2026-000123");
  assert.equal("new_task_assignee_ids" in disputeJson.dispute, false);

  // Confirm on disputed row -> 409 WORKDAY_PAYSLIP_ROW_DISPUTED
  const disputedErr = await handleWorkerPortalConfirmPayslip(
    new Request(`${PORTAL_ORIGIN}/api/worker/payslips/66666666-6666-4666-8666-666666666669/confirm`, {
      method: "POST",
      headers: { origin: PORTAL_ORIGIN, host: PORTAL_HOST },
    }),
    "66666666-6666-4666-8666-666666666669",
    "true",
    deps,
  );
  assert.equal(disputedErr.status, 409);
  assert.equal((await disputedErr.json()).code, "WORKDAY_PAYSLIP_ROW_DISPUTED");

  // Contract & classifier sanity
  assert.equal(parseWorkerPortalConfirmPayslipBody({ action: "DISPUTE", reason_text: "x" }).ok, false);
  assert.equal(projectWorkerPortalConfirmPayslipResult({ bad: true }), null);
  assert.deepEqual(
    classifyWorkerPortalRpcError({ code: "22023", message: "WORKDAY_PAYSLIP_ROW_NOT_FOUND" }, { portalContext: true }),
    { code: "WORKDAY_PAYSLIP_ROW_NOT_FOUND" },
  );
});
